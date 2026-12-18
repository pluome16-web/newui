// 自托管上报捕获:主键不叫 `id` 的表,事件与快照能不能按真实主键落地(2026-09-10)。
//
// ── 为什么要一个真库 ─────────────────────────────────────────────────────────
// 捕获发生在 Postgres 触发器里(`reporting.ts` 的 `outbox_capture`),业务代码看不见,
// 单测也跑不到它。之前的写法一律读 `id` 这一列当主键,于是主键叫别的名字的表
// (`RoundNo.no` · `GameCatalogImage.gameCode` · `RateWindow(key, windowStart)` …;
//  `RateWindow` 2026-09-14 起不再上报,这里改为钉「它不产生事件」+ 直接验复合主键编码)
// 每条事件的主键都是空串 —— 中心按主键折叠时整张表压成一行,首次快照整张跳过。
// 零报错,因为触发器照常写事件、快照照常返回。只有把事件真的折叠一遍才看得见。
//
// ── 为什么是一个**临时库**,而不是 betting_test ─────────────────────────────
// 触发器装在库上、按表挂,装进共享的 betting_test 会让所有会话的 E2E 每次写库都多写
// 一行 OutboxEvent(且表名/行数断言会漂)。所以本脚本:以 betting_test 为跳板
// `CREATE DATABASE` 一个 `capture_pk_tmp_<pid>`,按当前 schema 建全表,在里面装触发器、
// 造数据、断言,**跑完(含失败/异常)一律 `DROP DATABASE`**。betting_test 本身一个字节不动。
//
// ── 判据写在行为上,不写在编码上 ─────────────────────────────────────────────
// 不断言主键「长什么样」(单列/复合怎么拼是实现细节),只断言三件与编码无关的事:
//   ① 折叠后的行数 == 表里的真实行数(压成一行 = 红);
//   ② 同一行的 update 事件与 create 事件主键相同,delete 能删掉它(主键稳定);
//   ③ 快照的主键集合 == 折叠出来的主键集合(中心要能把两边对上)。
// 外加 `id` 表作对照组:它的主键必须还是 id 本身 —— 中心库里已有的事件不许被改义。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { installCaptureTriggers, listBusinessTables, reconstructTable, snapshotTableRows } from '../src/lib/reporting';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)—— 本脚本只拿它当建临时库的跳板,不在它上面装任何东西。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.DATABASE_URL ?? '';
const TMP = `capture_pk_tmp_${process.pid}`;
const tmpUrl = (() => { const u = new URL(BASE); u.pathname = `/${TMP}`; return u.toString(); })();

/** 每张「主键不叫 id」且被捕获的表各一份夹具。新增这类表而这里没有夹具 → 前置断言红。 */
const FIXTURES: Record<string, { seed: string[]; mutate: string[] }> = {
  RoundNo: {
    seed: [
      `INSERT INTO "RoundNo"(no,"tenantId",source,"anchorKey","userId") VALUES
         ('0000000000000001','t1','INHOUSE','a1','u1'),
         ('0000000000000002','t1','PROVIDER','a2','u1'),
         ('0000000000000003','t1','LOTTERY','a3','u2')`,
    ],
    mutate: [
      `UPDATE "RoundNo" SET "userId"='u9' WHERE no='0000000000000002'`,
      `DELETE FROM "RoundNo" WHERE no='0000000000000003'`,
    ],
  },
  GameCatalogImage: {
    seed: [
      `INSERT INTO "GameImage"(id,data,"mimeType") VALUES ('img1','\\x00','image/png'),('img2','\\x00','image/png'),('img3','\\x00','image/png')`,
      `INSERT INTO "GameCatalogImage"("gameCode","imageId","updatedAt") VALUES ('g1','img1',now()),('g2','img2',now()),('g3','img3',now())`,
    ],
    mutate: [
      `UPDATE "GameCatalogImage" SET "sourceUrl"='https://x/y?v=2' WHERE "gameCode"='g2'`,
      `DELETE FROM "GameCatalogImage" WHERE "gameCode"='g3'`,
    ],
  },
  GameCatalogCategory: {
    seed: [
      `INSERT INTO "GameCategory"(id,label,"updatedAt") VALUES ('cat1','老虎机',now()),('cat2','真人',now())`,
      `INSERT INTO "GameCatalogCategory"("gameCode","categoryId","updatedAt") VALUES ('g1','cat1',now()),('g2','cat1',now()),('g3','cat2',now())`,
    ],
    mutate: [
      `UPDATE "GameCatalogCategory" SET "categoryId"='cat2' WHERE "gameCode"='g2'`,
      `DELETE FROM "GameCatalogCategory" WHERE "gameCode"='g3'`,
    ],
  },
};
/** 对照组:主键就叫 id 的表,编码必须保持原样(中心库里已有的事件不许被改义)。 */
const CONTROL = 'GameCategory';

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const r = spawnSync(cmd, args, { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} 失败(退出码 ${r.status}):${(r.stderr || '').slice(-800)}`);
  return r.stdout;
}

async function main(): Promise<number> {
  assert.match(TMP, /^capture_pk_tmp_\d+$/);
  const admin = new PrismaClient({ datasourceUrl: BASE });
  const scratch = mkdtempSync(join(tmpdir(), 'capture-pk-'));
  let db: PrismaClient | null = null;
  const failures: string[] = [];
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${TMP}"`);
    // 按**当前 schema** 生成全表 DDL(不连任何库、不重写 Prisma 客户端),再灌进临时库。
    const ddl = run('npx', ['prisma', 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', 'prisma/schema.prisma', '--script']);
    const ddlFile = join(scratch, 'schema.sql');
    writeFileSync(ddlFile, ddl);
    run('npx', ['prisma', 'db', 'execute', '--file', ddlFile, '--schema', 'prisma/schema.prisma'], { ...process.env, DATABASE_URL: tmpUrl });

    db = new PrismaClient({ datasourceUrl: tmpUrl });
    await installCaptureTriggers(db);

    // 前置断言:被捕获、且主键不是单列 id 的表,**每一张**都要有夹具 —— 否则下面的断言对它空转。
    const captured = await listBusinessTables(db);
    const pkRows = await db.$queryRaw<{ t: string; cols: string[] }[]>`
      SELECT c.relname AS t, array_agg(a.attname::text ORDER BY k.ord) AS cols
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord) ON true
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
      WHERE i.indisprimary
      GROUP BY c.relname`;
    const pkOf = new Map(pkRows.map((r) => [r.t, r.cols]));
    assert.ok(captured.length > 50, `临时库里只列出 ${captured.length} 张被捕获的表 —— 建表失败?`);
    const noIdCaptured = captured.filter((t) => (pkOf.get(t) ?? []).join(',') !== 'id').sort();
    console.log(`被捕获的表 ${captured.length} 张,其中主键不是 id 的:${noIdCaptured.join(', ')}`);
    assert.deepEqual(noIdCaptured, Object.keys(FIXTURES).sort(),
      '「被捕获且主键不叫 id」的表与本脚本的夹具对不上 —— 新增的这类表要在 FIXTURES 里补一份,否则它没有任何覆盖');

    for (const f of Object.values(FIXTURES)) for (const s of f.seed) await db.$executeRawUnsafe(s);
    for (const f of Object.values(FIXTURES)) for (const s of f.mutate) await db.$executeRawUnsafe(s);

    const check = (ok: boolean, msg: string) => { if (!ok) failures.push(msg); };
    for (const table of Object.keys(FIXTURES)) {
      const live = Number((await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${table}"`))[0].n);
      const events = await db.outboxEvent.findMany({ where: { table }, orderBy: { seq: 'asc' }, select: { pk: true, op: true } });
      const folded = await reconstructTable(db, table);
      const foldedPks = new Set<string>();
      {
        const state = new Map<string, true>();
        for (const e of events) { if (e.op === 'delete') state.delete(e.pk); else state.set(e.pk, true); }
        for (const k of state.keys()) foldedPks.add(k);
      }
      const snap = await snapshotTableRows(db, table);
      const snapPks = new Set(snap.map((r) => r.pk));
      const emptyPk = events.filter((e) => e.pk === '').length;
      console.log(`  ${table.padEnd(20)} 表内 ${live} 行 · 事件 ${events.length} 条(空主键 ${emptyPk})· 折叠后 ${folded.length} 行 · 快照 ${snap.length} 行`);

      check(emptyPk === 0, `${table}:${emptyPk}/${events.length} 条事件主键是空串`);
      check(folded.length === live, `${table}:折叠后 ${folded.length} 行,表里 ${live} 行 —— 中心按主键折叠会把不同的行压在一起`);
      check(snap.length === live, `${table}:首次快照 ${snap.length} 行,表里 ${live} 行 —— 快照把行跳过了`);
      check(snap.length === snapPks.size, `${table}:快照里有重复主键(${snap.length} 行 / ${snapPks.size} 个主键)`);
      check([...snapPks].every((k) => foldedPks.has(k)) && snapPks.size === foldedPks.size,
        `${table}:快照主键与事件主键对不上 —— 中心无法把基线与后续事件接起来`);
      // 同一行的 update 与 create 主键必须相同:取每个 update 事件,它的主键必须先以 create 出现过。
      const created = new Set(events.filter((e) => e.op === 'create').map((e) => e.pk));
      const updates = events.filter((e) => e.op === 'update');
      check(updates.length > 0 && updates.every((e) => created.has(e.pk)), `${table}:update 事件的主键没有对应的 create —— 主键不稳定`);
      const deletes = events.filter((e) => e.op === 'delete');
      check(deletes.length > 0 && deletes.every((e) => e.pk !== '' && !foldedPks.has(e.pk)), `${table}:delete 事件没能删掉对应的行`);
    }

    // 排除组:RateWindow(2026-09-14 PO 定不上报)。两件事分开钉:
    //   ① 它写多少次都**不产生任何上报事件**(排除名单真的生效到触发器上);
    //   ② 它是现存唯一的复合主键业务表 —— 移出上报后,复合主键的编码规则没有被捕获的表再用到,
    //      所以直接调同一个编码函数:3 行必须编出 3 个互不相同、非空的键(拼错会撞成同一个)。
    await db.$executeRawUnsafe(`INSERT INTO "RateWindow"(key,"windowStart",count) VALUES
         ('login:1.2.3.4','2026-09-10T00:00:00Z',1),
         ('login:1.2.3.4','2026-09-10T00:01:00Z',1),
         ('register:5.6.7.8','2026-09-10T00:00:00Z',1)`);
    await db.$executeRawUnsafe(`UPDATE "RateWindow" SET count=count+1 WHERE key='login:1.2.3.4'`);
    await db.$executeRawUnsafe(`DELETE FROM "RateWindow" WHERE key='register:5.6.7.8'`);
    const rwEvents = await db.outboxEvent.count({ where: { table: 'RateWindow' } });
    console.log(`  ${'RateWindow(排除)'.padEnd(20)} 插入 3 行 · 改 2 行 · 删 1 行 · 上报事件 ${rwEvents} 条`);
    check(rwEvents === 0, `RateWindow:已登记为不上报,却产生了 ${rwEvents} 条上报事件 —— 排除名单没有生效到触发器上`);
    await db.$executeRawUnsafe(`INSERT INTO "RateWindow"(key,"windowStart",count) VALUES ('register:5.6.7.8','2026-09-10T00:00:00Z',1)`);
    const rwKeys = await db.$queryRawUnsafe<{ pk: string | null }[]>(
      `SELECT outbox_pk(to_jsonb(t), outbox_pk_cols('"RateWindow"'::regclass)) AS pk FROM "RateWindow" t`);
    const rwDistinct = new Set(rwKeys.map((r) => r.pk ?? ''));
    console.log(`  ${'复合主键编码'.padEnd(20)} ${rwKeys.length} 行 → ${rwDistinct.size} 个不同的键`);
    check(rwKeys.length === 3 && rwDistinct.size === 3 && !rwDistinct.has(''),
      `复合主键编码:RateWindow 的 ${rwKeys.length} 行编出 ${rwDistinct.size} 个键(含空键 ${rwDistinct.has('')})—— 不同的行被编成了同一个键`);

    // 对照组:id 表的主键仍然就是 id 本身。
    const ctl = await db.outboxEvent.findMany({ where: { table: CONTROL, op: 'create' }, select: { pk: true } });
    const ctlIds = (await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM "${CONTROL}"`)).map((r) => r.id).sort();
    check(ctl.map((e) => e.pk).sort().join(',') === ctlIds.join(','), `${CONTROL}(对照组):事件主键不再等于 id —— 中心库里已有的事件会被改义`);
    const ctlSnap = (await snapshotTableRows(db, CONTROL)).map((r) => r.pk).sort();
    check(ctlSnap.join(',') === ctlIds.join(','), `${CONTROL}(对照组):快照主键不再等于 id`);
  } finally {
    if (db) await db.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${TMP}" WITH (FORCE)`).catch((e) => console.error(`⚠️ 临时库 ${TMP} 没删掉,请手动 DROP:`, e));
    await admin.$disconnect();
    rmSync(scratch, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error(`\n✗ ${failures.length} 条失败:\n  - ${failures.join('\n  - ')}`);
    return 1;
  }
  console.log('\n✓ 主键不叫 id 的被捕获表:事件主键稳定、折叠行数与表一致、快照与事件对得上;id 表编码不变');
  return 0;
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
