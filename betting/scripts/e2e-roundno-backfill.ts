// 注单号存量回填 E2E(betting_test 专用;战役「注单编号与状态」T04,裁决 D-124 / D-128 ⑤ / D-129)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-roundno-backfill.ts
//   (回归聚合器 `npm run test:rewards` 的服务层阶段自动跑;不需要起实例。)
//
// ── 夹具 ────────────────────────────────────────────────────────────────────
// 自建三个租户:A 主场景(东八区)· B 验租户隔离(UTC)· C 验与线上并发。直接建业务行、不经下注链路,
// 所以它们都是「上线前的老注」、一个号都没有;另用 T03 的发号函数先给其中几局发号,充当
// 「下注时已发 / 派彩时已补」的号(B7)。跑完删掉 —— 挂在「跑完」上,不挂在「跑绿」上。
//
// ── 为什么命令行那几段真的起子进程 ─────────────────────────────────────────
// 「默认只报数」长在参数解析上,进程内直调 `runRoundNoBackfill({ write: false })` 证明不了它
// (证伪 F3 改的正是默认值)。所以 B1 / B4 / B5 / B9 / B10 都跑 CLI;
// 并发那一段(B8)进程内直调 —— 要和一个开着的事务精确交错,子进程的启动时间对不齐。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { RoundNoSource } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { ensureRoundNo, ensureProviderRoundNo, ensureProviderRoundNoForBet, lotteryAnchorKey } from '../src/lib/roundNo';
import { isValidRoundNo } from '../src/lib/roundNoSpec';
import { siteDate } from '../src/lib/siteTime';
import { reportTzOf } from '../src/lib/reportTz';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { runRoundNoBackfill } from './roundno-backfill';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = `rnbf${Date.now().toString(36)}`;
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PROVIDER = 'e2e-rnbf';
const GAME = 'e2e_rnbf_game';
const DAY = 86_400_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };
const created: string[] = [];

/** 号的前 6 位 = 这一刻在给定时区下的日期。 */
const ymd = (siteDay: string) => `${siteDay.slice(2, 4)}${siteDay.slice(5, 7)}${siteDay.slice(8, 10)}`;
const prefixOf = (at: Date, tz: number) => ymd(siteDate(at, tz));

/** UTC 3 月 7 日 17:30 —— 东八区已是 3 月 8 日。三条线的「跨日」老注都落在这一刻(日期钉死,不随日历漂)。 */
const X = new Date('2026-03-07T17:30:00.000Z');
const D1 = new Date(X.getTime() + DAY);
const D2 = new Date(X.getTime() + 2 * DAY);

// ── 夹具 ────────────────────────────────────────────────────────────────────

async function mkTenant(tag: string, timezone: number) {
  const t = await prisma.tenant.create({
    data: { slug: `rnbf-e2e-${tag}-${TAG}`, name: `注单号回填 E2E ${tag}`, config: { timezone } },
  });
  created.push(t.id);
  return t;
}

const mkUser = (tenantId: string, name: string) =>
  prisma.user.create({ data: { tenantId, username: `${name}-${TAG}`, passwordHash: 'x'.repeat(60) } });

let nonce = 0;
const mkRound = (tenantId: string, userId: string, createdAt: Date) => prisma.gameRound.create({
  data: {
    tenantId, userId, game: 'dice', currency: 'USD', betAmount: 100n,
    serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: nonce++, createdAt,
  },
});

const mkPtx = (tenantId: string, userId: string, o: { type: string; roundRef: string | null; txRef: string; at: Date }) =>
  prisma.providerTransaction.create({
    data: {
      provider: PROVIDER, tenantId, userId, type: o.type, gameCode: GAME, roundRef: o.roundRef,
      txRef: `${o.txRef}-${TAG}`, amount: 100n, currency: 'USD', createdAt: o.at,
    },
  });

const mkDraw = (tenantId: string) =>
  prisma.lotteryDraw.create({ data: { tenantId, issue: `RNBF-${TAG}`, closeAt: new Date(Date.now() + DAY) } });

const mkBet = (tenantId: string, userId: string, drawId: string, groupId: string | null, createdAt: Date) =>
  prisma.lotteryBet.create({
    data: { tenantId, userId, drawId, play: 'tema', option: '07', oddsMilli: 48_000, amountCents: 100n, groupId, createdAt },
  });

async function cleanup(tenantId: string) {
  await prisma.roundNo.deleteMany({ where: { tenantId } });
  await prisma.lotteryBet.deleteMany({ where: { tenantId } });
  await prisma.lotteryDraw.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.providerTransaction.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

// ── 小工具 ──────────────────────────────────────────────────────────────────

function cli(args: string[]): { out: string; status: number } {
  const r = spawnSync('npx', ['tsx', 'scripts/roundno-backfill.ts', ...args], {
    cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 180_000,
  });
  return { out: `${r.stdout ?? ''}${r.stderr ?? ''}`, status: r.status ?? -1 };
}

const tail = (out: string) => out.trim().split('\n').slice(-8).join('\n    ');

type Label = '自研' | '三方' | '六合彩';
interface Tier { total: number; numbered: number; pending: number }
const TIER_RE = /^\s+(自研|三方|六合彩)\s+总局数 (\d+) · 已有号 (\d+) · 待补 (\d+)/gm;

/** 取输出里**第一份**报数(写之前那一份)。 */
function firstReport(out: string): Record<Label, Tier> {
  const got = [...out.matchAll(TIER_RE)].slice(0, 3);
  assert.equal(got.length, 3, `报数里没找到三条线的「总局数 / 已有号 / 待补」—— 输出:\n    ${tail(out)}`);
  const r = {} as Record<Label, Tier>;
  for (const m of got) r[m[1] as Label] = { total: Number(m[2]), numbered: Number(m[3]), pending: Number(m[4]) };
  return r;
}

/** 本批进度行:`[线] 租户 slug · 已处理 a/b · 本批补号 n`。 */
function progressLines(out: string, label: Label, slug: string) {
  const re = new RegExp(`\\[${label}\\] 租户 ${slug} · 已处理 (\\d+)/(\\d+) · 本批补号 (\\d+)`, 'g');
  return [...out.matchAll(re)].map((m) => ({ done: Number(m[1]), total: Number(m[2]), got: Number(m[3]) }));
}

const regCount = (tenantId: string, source?: RoundNoSource) =>
  prisma.roundNo.count({ where: { tenantId, ...(source ? { source } : {}) } });

const noOf = async (tenantId: string, source: RoundNoSource, anchorKey: string) =>
  (await prisma.roundNo.findUnique({ where: { tenantId_source_anchorKey: { tenantId, source, anchorKey } } }))?.no ?? null;

/**
 * **另写的独立 SQL**:数三条线的局数与待补数。锚在这里按 SQL 手拼 —— 它是**测量工具**,
 * 故意与脚本(TS 里经 providerRoundKey / lotteryAnchorKey 算锚)用不同的原理数同一件事;
 * 两边对得上才说明脚本报的数可信(纪律:守卫与被验对象不能同源)。
 */
async function sqlCounts(tenantId: string) {
  const [ih] = await prisma.$queryRaw<Array<{ rounds: number; pending: number }>>`
    SELECT count(*)::int AS rounds,
           count(*) FILTER (WHERE NOT EXISTS (
             SELECT 1 FROM "RoundNo" r
             WHERE r."tenantId" = g."tenantId" AND r.source = 'INHOUSE' AND r."anchorKey" = g.id))::int AS pending
    FROM "GameRound" g WHERE g."tenantId" = ${tenantId}`;
  const [pv] = await prisma.$queryRaw<Array<{ rounds: number; pending: number; pendingBets: number }>>`
    WITH bet AS (
      SELECT p.provider || '|' || p."userId" || '|' || COALESCE(p."gameCode", '') || '|' || COALESCE(p."roundRef", p."txRef") AS anchor
      FROM "ProviderTransaction" p WHERE p."tenantId" = ${tenantId} AND p.type = 'BET'
    ), f AS (
      SELECT anchor, EXISTS (
        SELECT 1 FROM "RoundNo" r WHERE r."tenantId" = ${tenantId} AND r.source = 'PROVIDER' AND r."anchorKey" = bet.anchor) AS has
      FROM bet
    )
    SELECT count(DISTINCT anchor)::int AS rounds,
           count(DISTINCT anchor) FILTER (WHERE NOT has)::int AS pending,
           count(*) FILTER (WHERE NOT has)::int AS "pendingBets"
    FROM f`;
  const [lt] = await prisma.$queryRaw<Array<{ rounds: number; pending: number; legacyPending: number; groupPending: number }>>`
    WITH b AS (
      SELECT CASE WHEN COALESCE(l."groupId", '') = '' THEN 'bet:' || l.id ELSE l."groupId" END AS anchor,
             COALESCE(l."groupId", '') = '' AS legacy
      FROM "LotteryBet" l WHERE l."tenantId" = ${tenantId}
    ), f AS (
      SELECT anchor, legacy, EXISTS (
        SELECT 1 FROM "RoundNo" r WHERE r."tenantId" = ${tenantId} AND r.source = 'LOTTERY' AND r."anchorKey" = b.anchor) AS has
      FROM b
    )
    SELECT count(DISTINCT anchor)::int AS rounds,
           count(DISTINCT anchor) FILTER (WHERE NOT has)::int AS pending,
           count(*) FILTER (WHERE NOT has AND legacy)::int AS "legacyPending",
           count(DISTINCT anchor) FILTER (WHERE NOT has AND NOT legacy)::int AS "groupPending"
    FROM f`;
  return { ih, pv, lt };
}

/** 脚本报的待补与独立 SQL 对不上时,先说清差在哪;说不清 = 工具不可信。 */
function explain(label: Label, script: number, s: Awaited<ReturnType<typeof sqlCounts>>): string {
  if (label === '三方' && script === s.pv.pendingBets && s.pv.pendingBets !== s.pv.pending) {
    return `脚本数的是下注笔数(${s.pv.pendingBets} 笔)而不是局数(${s.pv.pending} 局)—— 同一局多笔下注只算一局,按局补不按笔补`;
  }
  if (label === '六合彩' && s.lt.legacyPending > 1 && script === s.lt.groupPending + 1) {
    return `无 groupId 的老注有 ${s.lt.legacyPending} 注,脚本把它们并成了 1 个锚 —— D-129 要一注一个号`;
  }
  return '说不清差在哪 = 测量工具不可信,别往下做';
}

// ── 场景 ────────────────────────────────────────────────────────────────────

async function run() {
  const A = await mkTenant('a', 480);
  const B = await mkTenant('b', 0);
  const C = await mkTenant('c', 480);
  const tzA = await reportTzOf(A.id);
  const tzB = await reportTzOf(B.id);
  assert.equal(tzA, 480);
  assert.equal(tzB, 0);
  // 夹具自检:这一刻在两个时区下必须真的跨日,否则 B3 那几条「日期段按租户时区」断言没有区分度。
  assert.notEqual(prefixOf(X, 480), prefixOf(X, 0), '夹具自检:X 在东八区与 UTC 下是同一天,B3 测不出任何东西');

  // ── 租户 A:三条线的老注 + 各一局「已经有号」的 ────────────────────────────
  const uA = await mkUser(A.id, 'a1');
  const uA2 = await mkUser(A.id, 'a2');
  // 自研:4 局(3 局老注 + 1 局已有号)
  const r1 = await mkRound(A.id, uA.id, X);
  await mkRound(A.id, uA.id, D1);
  await mkRound(A.id, uA2.id, D2);
  const rHas = await mkRound(A.id, uA2.id, D1);
  const preInhouse = await ensureRoundNo(prisma, {
    tenantId: A.id, source: 'INHOUSE', anchorKey: rHas.id, userId: uA2.id, at: rHas.createdAt, tzOffsetMin: tzA,
  });

  // 三方:5 笔 BET / 3 局有下注(P1 一局 3 笔,且**先建的那一笔不是最早的那一笔**)· P3 只有入账/调整 · P4 已有号。
  // 建的顺序故意交错,让 --batch 2 时 P1 的三笔落在不同批。
  const P1 = `P1-${TAG}`;
  const P3 = `P3-${TAG}`;
  const P4 = `P4-${TAG}`;
  await mkPtx(A.id, uA.id, { type: 'BET', roundRef: P1, txRef: 'P1B2', at: D1 });
  const p2 = await mkPtx(A.id, uA.id, { type: 'BET', roundRef: null, txRef: 'P2B', at: D1 });
  await mkPtx(A.id, uA.id, { type: 'BET', roundRef: P1, txRef: 'P1B1', at: X });
  const p4 = await mkPtx(A.id, uA2.id, { type: 'BET', roundRef: P4, txRef: 'P4B', at: D1 });
  const p3 = await mkPtx(A.id, uA.id, { type: 'CREDIT', roundRef: P3, txRef: 'P3C', at: D1 });
  await mkPtx(A.id, uA.id, { type: 'ADJUST', roundRef: P3, txRef: 'P3A', at: D1 });
  await mkPtx(A.id, uA.id, { type: 'CREDIT', roundRef: P1, txRef: 'P1W', at: D2 });
  const p1b3 = await mkPtx(A.id, uA.id, { type: 'BET', roundRef: P1, txRef: 'P1B3', at: D2 });
  const preProvider = await ensureProviderRoundNoForBet(prisma, { ...p4, gameCode: GAME }, tzA);
  const keyP1 = providerRoundKey({ provider: PROVIDER, userId: uA.id, gameCode: GAME, roundRef: P1, txRef: p1b3.txRef });
  const keyP2 = providerRoundKey(p2);
  const keyP3 = providerRoundKey(p3);
  const keyP4 = providerRoundKey(p4);

  // 六合彩:6 注 / 4 局 —— G1 一组两注(后建的那注更早)· L1、L2 没有 groupId(一注一号)· G2 一组两注已有号。
  const drawA = await mkDraw(A.id);
  const G1 = randomUUID();
  const G2 = randomUUID();
  await mkBet(A.id, uA.id, drawA.id, G1, D1);
  const l1 = await mkBet(A.id, uA.id, drawA.id, null, X);
  await mkBet(A.id, uA.id, drawA.id, G1, X);
  const l2 = await mkBet(A.id, uA2.id, drawA.id, null, D1);
  await mkBet(A.id, uA2.id, drawA.id, G2, D1);
  await mkBet(A.id, uA2.id, drawA.id, G2, D1);
  const preLottery = await ensureRoundNo(prisma, {
    tenantId: A.id, source: 'LOTTERY', anchorKey: lotteryAnchorKey({ groupId: G2 }), userId: uA2.id, at: D1, tzOffsetMin: tzA,
  });

  // ── 租户 B:与 A 同一个 groupId(B9)+ 一局自研老注 ─────────────────────────
  const uB = await mkUser(B.id, 'b1');
  const drawB = await mkDraw(B.id);
  await mkBet(B.id, uB.id, drawB.id, G1, X);
  await mkRound(B.id, uB.id, X);

  // ── B1 只报数不写 ─────────────────────────────────────────────────────────
  {
    const sql = await sqlCounts(A.id);
    const regBefore = await regCount(A.id);
    const run1 = cli(['--tenant', A.id]);
    assert.equal(await regCount(A.id), regBefore,
      `B1 默认运行(不带 --write)写了库:RoundNo 行数 ${regBefore} → ${await regCount(A.id)} —— 「默认只报数」没了`);
    assert.equal(run1.status, 0, `B1 只报数运行失败(退出码 ${run1.status}):\n    ${tail(run1.out)}`);
    assert.match(run1.out, /只报数/, 'B1 输出没说明这是只报数');
    const rep = firstReport(run1.out);
    const want: Record<Label, { sql: number; fixture: number; numbered: number }> = {
      自研: { sql: sql.ih.pending, fixture: 3, numbered: 1 },
      三方: { sql: sql.pv.pending, fixture: 2, numbered: 1 },
      六合彩: { sql: sql.lt.pending, fixture: 3, numbered: 1 },
    };
    for (const label of ['自研', '三方', '六合彩'] as const) {
      const w = want[label];
      assert.equal(w.sql, w.fixture, `B1 ${label}:独立 SQL 数出待补 ${w.sql},夹具造的是 ${w.fixture} —— 测量工具自己先错了`);
      assert.equal(rep[label].pending, w.sql,
        `B1 ${label}待补:脚本 ${rep[label].pending} / 独立 SQL ${w.sql} —— ${explain(label, rep[label].pending, sql)}`);
      assert.equal(rep[label].numbered, w.numbered, `B1 ${label}已有号:脚本 ${rep[label].numbered},应为 ${w.numbered}`);
    }
    assert.equal(rep['自研'].total, sql.ih.rounds, 'B1 自研总局数与独立 SQL 不一致');
    assert.equal(rep['三方'].total, sql.pv.rounds, 'B1 三方总局数与独立 SQL 不一致(三方报的是局数,不是笔数)');
    assert.equal(rep['六合彩'].total, sql.lt.rounds, 'B1 六合彩总局数与独立 SQL 不一致');
    assert.match(run1.out, /下注 5 笔/, 'B1 三方的源行应报 5 笔下注(与 3 局对照着看)');
    ok(`B1 只报数:三条线待补 3 / 2 / 3 与独立 SQL、夹具三方一致;三方报局数(3 局 / 5 笔);RoundNo 行数不变`);
  }

  // ── B5 中断续跑(先 --max 2 停在半路)─────────────────────────────────────
  const regStart = await regCount(A.id);
  {
    const run2 = cli(['--write', '--tenant', A.id, '--max', '2']);
    assert.equal(run2.status, 0, `B5 --max 运行失败(退出码 ${run2.status}):\n    ${tail(run2.out)}`);
    assert.equal(await regCount(A.id), regStart + 2, `B5 --max 2 应恰好补 2 个号,实际 ${await regCount(A.id) - regStart}`);
    assert.match(run2.out, /按 --max 2 中止/, 'B5 输出没说明是按 --max 主动停下的');
  }
  // 续跑:批大小设成 2(B10),从头扫、只补剩下的。
  const run3 = cli(['--write', '--tenant', A.id, '--batch', '2']);

  // ── B6 口径(先看口径,再看退出码 —— 按笔补的话复核也会红,但那条报错说不清是哪一项)──
  {
    const pv = await regCount(A.id, 'PROVIDER');
    assert.equal(pv, 3,
      `B6 三方按局补:5 笔下注、3 局(P1 一局 3 笔)→ 应恰好 3 个号,实际 ${pv} —— 同一局多笔下注只能有一个号`);
    assert.ok(await noOf(A.id, 'PROVIDER', keyP1), 'B6 三方:P1 这一局(3 笔下注)没拿到按局的号');
    assert.ok(await noOf(A.id, 'PROVIDER', keyP2), 'B6 三方:没有局号的那一笔(锚按交易号)没拿到号');
    assert.equal(await noOf(A.id, 'PROVIDER', keyP3), null, 'B6 三方:只有入账 / 调整、没有下注的局拿到了号 —— D-124');
    const n1 = await noOf(A.id, 'LOTTERY', lotteryAnchorKey(l1));
    const n2 = await noOf(A.id, 'LOTTERY', lotteryAnchorKey(l2));
    assert.ok(n1 && n2 && n1 !== n2,
      `B6 六合彩:没有 groupId 的两注应各有一个号(锚 bet:<注单 id>),实际 ${n1} / ${n2} —— D-129 一注一个号`);
    assert.ok(await noOf(A.id, 'LOTTERY', G1), 'B6 六合彩:G1 这一组没拿到号');
    assert.equal(await regCount(A.id, 'LOTTERY'), 4, `B6 六合彩:6 注 / 4 局 → 应恰好 4 个号(一组一个号),实际 ${await regCount(A.id, 'LOTTERY')}`);
    ok('B6 口径:三方同一局多笔下注一个号、无下注的局不补;六合彩一组一个号、无 groupId 的老注一注一个号');
  }

  // ── B3 日期段 = 这一局第一笔下注那一刻的租户时区日 ─────────────────────────
  {
    const want = prefixOf(X, tzA);
    const ih = await noOf(A.id, 'INHOUSE', r1.id);
    assert.equal(ih?.slice(0, 6), want, `B3 自研:号 ${ih} 的前 6 位应为 ${want}(下注那一刻的租户时区日)`);
    const pv = await noOf(A.id, 'PROVIDER', keyP1);
    assert.equal(pv?.slice(0, 6), want,
      `B3 三方:号 ${pv} 的前 6 位应为 ${want} —— P1 第一笔下注在 X(不是先建的那一笔,也不是「现在」)`);
    const lt = await noOf(A.id, 'LOTTERY', G1);
    assert.equal(lt?.slice(0, 6), want, `B3 六合彩组:号 ${lt} 的前 6 位应为 ${want}(组内最早一注)`);
    const lg = await noOf(A.id, 'LOTTERY', lotteryAnchorKey(l1));
    assert.equal(lg?.slice(0, 6), want, `B3 六合彩无组老注:号 ${lg} 的前 6 位应为 ${want}`);
    ok(`B3 日期段:三条线跨日那一刻都落在租户时区日 ${want}(UTC 是 ${prefixOf(X, 0)})`);
  }

  // ── B7 已有号不动 ─────────────────────────────────────────────────────────
  {
    assert.equal(await noOf(A.id, 'INHOUSE', rHas.id), preInhouse, 'B7 自研:下注时已发的号被改了');
    assert.equal(await noOf(A.id, 'PROVIDER', keyP4), preProvider, 'B7 三方:下注时已发的号被改了');
    assert.equal(await noOf(A.id, 'LOTTERY', G2), preLottery, 'B7 六合彩:下注时已发的号被改了');
    ok('B7 已有号不动:三条线原有的号回填后原样');
  }

  // ── B2 补齐 · B5 续跑补完 · B10 分批 ─────────────────────────────────────
  {
    assert.equal(run3.status, 0, `B2 续跑(--write --batch 2)失败(退出码 ${run3.status}):\n    ${tail(run3.out)}`);
    assert.match(run3.out, /✅ 复核:三条线待补全部为 0/, `B2 复核没过:\n    ${tail(run3.out)}`);
    const all = await prisma.roundNo.findMany({ where: { tenantId: A.id }, select: { no: true } });
    assert.ok(all.every((r) => isValidRoundNo(r.no)), 'B2 有号形态不合法');
    const sql = await sqlCounts(A.id);
    assert.deepEqual([sql.ih.pending, sql.pv.pending, sql.lt.pending], [0, 0, 0], 'B2 独立 SQL 数出仍有待补');
    ok(`B2 --write 补齐:${all.length} 个号全部合法,脚本复核与独立 SQL 待补均为 0`);

    assert.equal(all.length, sql.ih.rounds + sql.pv.rounds + sql.lt.rounds,
      `B5 中断续跑:总号数 ${all.length} ≠ 局数 ${sql.ih.rounds + sql.pv.rounds + sql.lt.rounds}`);
    assert.equal(new Set(all.map((r) => r.no)).size, all.length, 'B5 有重复的号');
    ok(`B5 中断续跑:--max 2 停下后再跑补完剩余;总号数 = 局数 = ${all.length},无重复`);

    for (const [label, rows] of [['自研', 4], ['三方', 5], ['六合彩', 6]] as const) {
      const ps = progressLines(run3.out, label, A.slug);
      assert.equal(ps.length, Math.ceil(rows / 2),
        `B10 ${label}:${rows} 行、每批 2 行应分 ${Math.ceil(rows / 2)} 批(每批一行进度),实际 ${ps.length} 行 —— 游标没有前进或没分批`);
      assert.deepEqual(ps.map((p) => p.done), ps.map((_, i) => Math.min(rows, (i + 1) * 2)), `B10 ${label}:「已处理」没有逐批前进`);
      assert.equal(ps[ps.length - 1].total, rows, `B10 ${label}:进度里的总数不对`);
    }
    ok('B10 分批:批大小 2 时三条线各分 2 / 3 / 3 批,每批一行进度,「已处理」逐批前进到总数');
  }

  // ── B4 幂等 ──────────────────────────────────────────────────────────────
  {
    const before = await regCount(A.id);
    const run4 = cli(['--write', '--tenant', A.id]);
    assert.equal(run4.status, 0, `B4 再跑失败:\n    ${tail(run4.out)}`);
    assert.equal(await regCount(A.id), before, `B4 再跑一次 --write 新增了 ${await regCount(A.id) - before} 个号`);
    assert.match(run4.out, /合计待补 0/, 'B4 再跑时报数应为待补 0');
    ok('B4 幂等:再跑一次 --write,零新增');
  }

  // ── B9 租户 ──────────────────────────────────────────────────────────────
  {
    assert.equal(await regCount(B.id), 0, 'B9 只跑 --tenant A,却动了租户 B 的号');
    const sqlB = await sqlCounts(B.id);
    assert.deepEqual([sqlB.ih.pending, sqlB.lt.pending], [1, 1], 'B9 租户 B 的老注应该还没号');
    const runB = cli(['--write', '--tenant', B.id]);
    assert.equal(runB.status, 0, `B9 跑租户 B 失败:\n    ${tail(runB.out)}`);
    const a = await noOf(A.id, 'LOTTERY', G1);
    const b = await noOf(B.id, 'LOTTERY', G1);
    assert.ok(a && b && a !== b, `B9 两个租户同一个 groupId 应各自一个号,实际 A=${a} B=${b}`);
    assert.equal(b?.slice(0, 6), prefixOf(X, tzB), 'B9 租户 B(UTC)的号日期段应按它自己的时区');
    assert.equal(await prisma.roundNo.count({ where: { anchorKey: G1, tenantId: { in: [A.id, B.id] } } }), 2);
    ok('B9 租户:--tenant A 只动 A;同一个锚在两个租户各自一个号,日期段按各自时区');
  }

  // ── B8 与线上并发:同一个锚两边同时发,只有一个号 ─────────────────────────
  {
    const uC = await mkUser(C.id, 'c1');
    const xr = await mkRound(C.id, uC.id, X);
    const yb = await mkPtx(C.id, uC.id, { type: 'BET', roundRef: `Y-${TAG}`, txRef: 'YB', at: X });
    const tzC = await reportTzOf(C.id);
    let onlineX = '';
    let onlineY: string | null = null;
    // 线上先插、晚提交:回填到这一局时,唯一索引上等它提交,再按锚读回赢家的号。
    const online1 = prisma.$transaction(async (tx) => {
      onlineX = await ensureRoundNo(tx, {
        tenantId: C.id, source: 'INHOUSE', anchorKey: xr.id, userId: uC.id, at: xr.createdAt, tzOffsetMin: tzC,
      });
      await tx.$queryRaw`SELECT 1 FROM pg_sleep(1.5)`;
    });
    const online2 = prisma.$transaction(async (tx) => {
      onlineY = await ensureProviderRoundNo(tx, { ...yb, gameCode: GAME }, tzC);
      await tx.$queryRaw`SELECT 1 FROM pg_sleep(3)`;
    });
    await sleep(300);
    const logs: string[] = [];
    const [, , res] = await Promise.all([
      online1, online2,
      runRoundNoBackfill({ write: true, batch: 500, tenantId: C.id, max: null }, (s) => logs.push(s)),
    ]);
    const ih = res.before.find((r) => r.source === 'INHOUSE');
    const pv = res.before.find((r) => r.source === 'PROVIDER');
    assert.deepEqual([ih?.pending, pv?.pending], [1, 1],
      '并发没对上:回填报数时线上那两笔已经提交了,这一段没测到并发(调大 pg_sleep 再跑)');
    assert.equal(await prisma.roundNo.count({ where: { tenantId: C.id, source: 'INHOUSE', anchorKey: xr.id } }), 1,
      'B8 自研:回填与线上同一个锚各发了一个号');
    assert.equal(await noOf(C.id, 'INHOUSE', xr.id), onlineX, 'B8 自研:登记表里的号不是线上那一个');
    const keyY = providerRoundKey({ ...yb, gameCode: GAME });
    assert.equal(await prisma.roundNo.count({ where: { tenantId: C.id, source: 'PROVIDER', anchorKey: keyY } }), 1,
      'B8 三方:回填与线上同一个锚各发了一个号');
    assert.equal(await noOf(C.id, 'PROVIDER', keyY), onlineY, 'B8 三方:登记表里的号不是线上那一个');
    assert.equal(res.shortfall.length, 0, `B8 复核没过:\n    ${logs.slice(-5).join('\n    ')}`);

    // 放开跑:20 局老注,回填与线上逐局同时发,谁先谁后不定。
    const vs: Array<{ id: string; createdAt: Date }> = [];
    for (let i = 0; i < 20; i++) vs.push(await mkRound(C.id, uC.id, D1));
    const [res2, ...online] = await Promise.all([
      runRoundNoBackfill({ write: true, batch: 7, tenantId: C.id, max: null }, () => {}),
      ...vs.map((v) => ensureRoundNo(prisma, {
        tenantId: C.id, source: 'INHOUSE', anchorKey: v.id, userId: uC.id, at: v.createdAt, tzOffsetMin: tzC,
      })),
    ]);
    for (let i = 0; i < vs.length; i++) {
      const rows = await prisma.roundNo.findMany({ where: { tenantId: C.id, source: 'INHOUSE', anchorKey: vs[i].id } });
      assert.equal(rows.length, 1, `B8 放开跑:第 ${i + 1} 局有 ${rows.length} 个号`);
      assert.equal(rows[0].no, online[i], `B8 放开跑:第 ${i + 1} 局线上拿到的号与登记表里的不一致`);
    }
    assert.equal(res2.shortfall.length, 0, 'B8 放开跑:复核没过');
    ok('B8 并发:线上先插晚提交时回填读回同一个号(自研 / 三方各一);放开跑 20 局逐局只有一个号');
  }
}

async function main() {
  try {
    await run();
  } finally {
    const leftovers: string[] = [];
    for (const id of created) {
      try { await cleanup(id); } catch (e) { leftovers.push(`${id}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`); }
    }
    if (leftovers.length) console.error(`  ⚠️ 夹具没清干净:\n    ${leftovers.join('\n    ')}`);
  }
  console.log(`✅ 注单号存量回填 E2E 通过(${passed} 组断言)`);
}

main()
  .catch((e) => { console.error('❌ 注单号存量回填 E2E 失败:', e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
