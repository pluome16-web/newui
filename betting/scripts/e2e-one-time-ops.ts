// 一次性运维动作探针 · E2E(自建一次性库,跑完删)。
// PRD `docs/prd/2026-09-13-one-time-ops-watch.md` §4 / §8;探针 `src/lib/oneTimeOps.ts`。
//
// ── 这里验的,单测证明不了 ─────────────────────────────────────────────────
// 单测喂的是「探针结果」,证明判定口径对;这里证明**探针本身问的库是对的**:
//   ① 新库只黄真的欠着的那一条(出款代币的部分索引,Prisma 建不出),其余 14 条为 0;
//   ② 每条:造出「没做」的形态 → 探针 > 0 → 跑对应脚本(或照交接文档那段 SQL)→ 探针归零。
//      **第 ② 步的「归零」是探针与脚本口径一致的唯一机器保证** —— 探针照抄脚本条件,抄漂了就在这里红;
//   ③ 一条探针查不了 → 那一条「判不了」,其余照常判(不许整轮塌掉,也不许当成 0)。
//
// ── 为什么自建一次性库,不用共享的 betting_test ────────────────────────────
// 三条建索引的探针要删 / 建真索引;`pp-retire-cleanup.ts` 与 `merge-legacy-categories-2026-09-13.ts`
// 按全库生效、没有租户参数 —— 在共享库上跑会删掉别的会话的夹具。库名含 `betting_test`,
// 测试库闸与各脚本自己的写入闸都放行;成功与异常两条出口都 DROP。
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const ROOT = join(__dirname, '..');
const BASE_URL = process.env.DATABASE_URL ?? '';
const DB_NAME = `betting_test_oneops_${Date.now()}`;
const OPS_URL = (() => { const u = new URL(BASE_URL); u.pathname = `/${DB_NAME}`; return u.toString(); })();
const admin = new PrismaClient({ datasources: { db: { url: BASE_URL } } });

type Probe = typeof import('../src/lib/oneTimeOps').probeOneTimeOps;
type Db = typeof import('../src/lib/prisma').prisma;
let db: Db | null = null;
let created = false;

const say = (s: string) => console.log(s);

function sh(label: string, cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { cwd: ROOT, env: { ...process.env, DATABASE_URL: OPS_URL }, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  assert.equal(r.status, 0, `${label} 退出码 ${r.status}(预期 0)。输出末尾:\n${out.slice(-2000)}`);
  return out;
}
const runScript = (file: string, ...args: string[]) => sh(`scripts/${file} ${args.join(' ')}`, 'npx', ['tsx', `scripts/${file}`, ...args]);

async function pendingOf(probe: Probe, key: string) {
  const r = (await probe()).find((x) => x.key === key);
  assert.ok(r, `探针结果里没有 ${key} —— 接线漏了`);
  return r;
}

async function expectPending(probe: Probe, key: string, label: string, tenantSlug?: string) {
  const r = await pendingOf(probe, key);
  assert.ok(r.pending !== null, `${key}:${label} —— 探针查不了(${r.error})`);
  assert.ok(r.pending > 0, `${key}:${label} —— 造出了没做的形态,探针却说做完了(pending=${r.pending})`);
  if (tenantSlug) assert.ok((r.tenants ?? []).includes(tenantSlug), `${key}:提醒里没有点名租户 ${tenantSlug}(实际 ${JSON.stringify(r.tenants)})`);
  return r;
}

async function expectDone(probe: Probe, key: string, label: string) {
  const r = await pendingOf(probe, key);
  assert.equal(r.pending, 0, `${key}:${label} —— 做完了探针还说没做完(pending=${r.pending},error=${r.error ?? '无'})。探针条件与脚本条件漂了?`);
}

const mx = (base: number) => Object.fromEntries([...Array(10)].map((_, i) => [String(i), base * (i + 1)]));

async function main() {
  say(`━━ 建一次性库 ${DB_NAME}`);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${DB_NAME}"`);
  created = true;
  sh('prisma db push', 'npx', ['prisma', 'db', 'push', '--skip-generate']);

  // 探针与 prisma 单例在**库建好、环境变量换好之后**才加载 —— 先加载的话它连的是共享测试库。
  process.env.DATABASE_URL = OPS_URL;
  const { prisma } = await import('../src/lib/prisma');
  db = prisma;
  const { probeOneTimeOps: probe } = await import('../src/lib/oneTimeOps');
  const { ONE_TIME_OPS, oneTimeOpsVerdict, oneTimeOpsNotices } = await import('../src/lib/oneTimeOpsSpec');
  const sql = (s: string) => prisma.$executeRawUnsafe(s);

  // ── ① 新库只黄真的欠着的那一条 ─────────────────────────────────────────────
  {
    const rs = await probe();
    assert.equal(rs.length, ONE_TIME_OPS.length, '探针条数与登记表不一致');
    assert.deepEqual(rs.filter((r) => r.pending === null).map((r) => `${r.key}:${r.error}`), [], '新库上有探针查不了');
    assert.deepEqual(rs.filter((r) => (r.pending ?? 0) > 0).map((r) => r.key), ['idx-chaintoken-payout'],
      '新库上黄的不止「出款代币部分索引」那一条 —— 正常库会常亮');
    say('✓ ① 新库只黄 idx-chaintoken-payout');
    await sql('CREATE UNIQUE INDEX IF NOT EXISTS "ChainToken_one_payout_per_network" ON "ChainToken" ("network") WHERE "isPayout"');
    await expectDone(probe, 'idx-chaintoken-payout', '照交接文档建完部分索引');
    say('✓ idx-chaintoken-payout:建完归零');
  }

  const t = await prisma.tenant.create({ data: { slug: 'oneops-e2e', name: '一次性动作 E2E', config: {} } });

  // ── ② 逐条:造没做 → > 0 → 做 → 0 ──────────────────────────────────────────

  // 活动:只数生效中 / 已暂停;已结束的不数(不可修改,数进去就是消不掉的提醒)
  {
    const base = { tenantId: t.id, triggerKind: 'EVENT' as const, contentHash: 'e2e', priority: 1 };
    const live = await prisma.promoRule.create({ data: { ...base, status: 'ACTIVE', displayName: '多动作 · 生效中', spec: { actions: [{ kind: 'a' }, { kind: 'b' }] } } });
    await prisma.promoRule.create({ data: { ...base, status: 'ENDED', displayName: '多动作 · 已结束', spec: { actions: [{ kind: 'a' }, { kind: 'b' }] } } });
    const r = await expectPending(probe, 'multi-action-rules', '一条生效中的多动作活动', 'oneops-e2e');
    assert.equal(r.pending, 1, `已结束的多动作活动被数进去了(pending=${r.pending})`);
    await prisma.promoRule.update({ where: { id: live.id }, data: { spec: { actions: [{ kind: 'a' }] } } });
    await expectDone(probe, 'multi-action-rules', '改成单个奖励');
    say('✓ multi-action-rules');
  }

  // 六合彩开奖日期
  {
    await prisma.lotteryDraw.create({ data: { tenantId: t.id, issue: '2026001', closeAt: new Date('2026-03-01T12:00:00Z') } });
    // 租户已删、行还留着(betting_test 实机撞到):提醒里合并成一句,不列内部 id
    await prisma.lotteryDraw.create({ data: { tenantId: 'oneops-gone-tenant', issue: '2026001', closeAt: new Date('2026-03-01T12:00:00Z') } });
    const r = await expectPending(probe, 'lottery-drawdate', '一期缺开奖日期', 'oneops-e2e');
    assert.ok((r.tenants ?? []).includes('已删除的租户 ×1'), `已删除租户的行没合并成一句:${JSON.stringify(r.tenants)}`);
    assert.ok(!(r.tenants ?? []).includes('oneops-gone-tenant'), '提醒里直接列出了内部 id');
    runScript('lottery-drawdate-backfill.ts', '--apply');
    await expectDone(probe, 'lottery-drawdate', '跑回填');
    say('✓ lottery-drawdate');
  }

  // 六合彩年界
  {
    await prisma.lotteryConfig.create({
      data: { tenantId: t.id, yearMappings: [{ startAt: '2026-02-16T15:00:00.000Z', zodiacYear: 'HORSE', wuxing: {} }] },
    });
    await expectPending(probe, 'lottery-yearboundary', '一条年界不是香港零点', 'oneops-e2e');
    runScript('lottery-yearboundary-migrate.ts', '--apply');
    await expectDone(probe, 'lottery-yearboundary', '跑折算');
    say('✓ lottery-yearboundary');
  }

  // 场馆表 gameCode 唯一约束 / 玩家编号唯一约束
  for (const [key, drop, create] of [
    ['idx-rebatevenue-gamecode', 'DROP INDEX "RebateVenue_tenantId_gameCode_key"',
      'CREATE UNIQUE INDEX IF NOT EXISTS "RebateVenue_tenantId_gameCode_key" ON "RebateVenue"("tenantId","gameCode")'],
    ['idx-user-playerno', 'DROP INDEX "User_playerNo_key"',
      'CREATE UNIQUE INDEX IF NOT EXISTS "User_playerNo_key" ON "User"("playerNo")'],
  ] as const) {
    await sql(drop);
    await expectPending(probe, key, '删掉约束');
    await sql(create);
    await expectDone(probe, key, '照交接文档建回');
    say(`✓ ${key}`);
  }

  // 老玩家没有编号(直接建行不经注册流程 = 天然没编号)
  const user = await prisma.user.create({ data: { tenantId: t.id, username: 'oneops_u1', passwordHash: 'x' } });
  {
    await expectPending(probe, 'playerno-backfill', '一个玩家没编号', 'oneops-e2e');
    runScript('playerno-backfill.ts');
    await expectDone(probe, 'playerno-backfill', '跑回填');
    say('✓ playerno-backfill');
  }

  // 在途提现缺出款代币;已结单缺字段不数
  {
    const wd = { tenantId: t.id, userId: user.id, type: 'WITHDRAWAL' as const, currency: 'USDT', amount: 100n, network: 'ETHEREUM' as const, metadata: { payoutCurrency: 'USDT' } };
    await prisma.transaction.create({ data: { ...wd, payoutStatus: 'QUEUED' } });
    await prisma.transaction.create({ data: { ...wd, payoutStatus: 'CONFIRMED', status: 'COMPLETED' } });
    const r = await expectPending(probe, 'payout-token-backfill', '一笔在途单缺字段', 'oneops-e2e');
    assert.equal(r.pending, 1, `已结单被数进去了(pending=${r.pending})`);
    runScript('payout-token-backfill.ts', '--write');
    await expectDone(probe, 'payout-token-backfill', '跑回填');
    say('✓ payout-token-backfill');
  }

  // 账户归属键:约束没建 + 列还可空,两项都算
  {
    await sql('DROP INDEX "Account_tenantId_type_currency_ownerKey_key"');
    await sql('ALTER TABLE "Account" ALTER COLUMN "ownerKey" DROP NOT NULL');
    const r = await expectPending(probe, 'idx-account-ownerkey', '删约束 + 放开非空');
    assert.equal(r.pending, 2, `两项应各算一次(pending=${r.pending})`);
    await sql(`UPDATE "Account" SET "ownerKey" = COALESCE("userId", '@system') WHERE "ownerKey" IS NULL`);
    await sql('ALTER TABLE "Account" ALTER COLUMN "ownerKey" SET NOT NULL');
    await sql('CREATE UNIQUE INDEX IF NOT EXISTS "Account_tenantId_type_currency_ownerKey_key" ON "Account"("tenantId", "type", "currency", "ownerKey")');
    await expectDone(probe, 'idx-account-ownerkey', '照交接文档那三句做完');
    say('✓ idx-account-ownerkey');
  }

  // 老自研注单没有注单号
  {
    await prisma.gameRound.create({
      data: { tenantId: t.id, userId: user.id, game: 'dice', currency: 'USD', betAmount: 100n, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1 },
    });
    const r = await expectPending(probe, 'roundno-backfill', '一局自研注单没号', 'oneops-e2e');
    assert.equal(r.atLeast, true, '这条只查「有没有」,提醒应写「至少」');
    runScript('roundno-backfill.ts', '--write');
    await expectDone(probe, 'roundno-backfill', '跑回填');
    say('✓ roundno-backfill');
  }

  // Tron 归集合约被转成小写;登记表里没有的币不数(脚本不修)
  {
    const { networkConfig } = await import('../src/lib/networks');
    const usdt = networkConfig('TRON').tokens.find((x) => x.symbol === 'USDT');
    assert.ok(usdt, '夹具不足:链登记表里 TRON 没有 USDT —— 这一条验不了,不是探针没问题');
    const rec = { tenantId: t.id, network: 'TRON' as const, fromAddress: 'Tfrom', toAddress: 'Tto', baseUnits: 1n, usdCents: 1n };
    await prisma.sweepRecord.create({ data: { ...rec, txHash: 'e2e-tx-1', tokenContract: usdt.contract.toLowerCase() } });
    await prisma.sweepRecord.create({ data: { ...rec, txHash: 'e2e-tx-2', tokenContract: 'tnotinregistry' } });
    const r = await expectPending(probe, 'sweep-token-contract', '一条合约写法被转小写', 'oneops-e2e');
    assert.equal(r.pending, 1, `登记表里没有的币被数进去了(pending=${r.pending})`);
    runScript('sweep-token-contract-backfill.ts', '--write');
    await expectDone(probe, 'sweep-token-contract', '跑回填');
    say('✓ sweep-token-contract');
  }

  // ── 分类合并 → 物化 这条链:先把两条都造出来,验「先做」;再按顺序做 ─────────────
  const m = await prisma.tenant.create({
    data: { slug: 'oneops-e2e-m', name: '一次性动作 E2E · 未物化', config: { gamePlane: { default: { rebate: { mode: 'daily', pricing: 'matrix', matrix: mx(10) } } } } },
  });
  await prisma.providerGame.create({ data: { provider: 'pragmatic', code: 'pp:oneops-e2e', externalCode: 'oneops-e2e', name: '已退役 PP 夹具' } });
  await prisma.tenantGame.create({ data: { tenantId: t.id, gameCode: 'pp:oneops-e2e' } });
  await prisma.systemState.create({ data: { key: 'ppDemo.adminOn', value: '1' } });
  await prisma.gameCategory.create({ data: { key: 'crash', label: '快开', tenantId: null } });
  {
    await expectPending(probe, 'pp-retire-cleanup', '目录行 + 上架行 + 演示厅开关', 'oneops-e2e');
    await expectPending(probe, 'merge-legacy-categories', '旧分类 crash 还在');
    await expectPending(probe, 'materialize-venues', '一个租户只有旧结构返水价目', 'oneops-e2e-m');
    const notices = oneTimeOpsNotices(await probe());
    const mat = notices.find((n) => n.key === 'oneTimeOps.materialize-venues');
    assert.ok(mat && /先做:旧一级分类/.test(mat.detail), `物化提醒没写「先做」:${mat?.detail}`);
    assert.ok(/oneops-e2e-m/.test(mat.detail), '物化提醒没点名租户');

    runScript('pp-retire-cleanup.ts', '--apply');
    await expectDone(probe, 'pp-retire-cleanup', '跑退役清理');
    say('✓ pp-retire-cleanup');
    runScript('merge-legacy-categories-2026-09-13.ts', '--apply');
    await expectDone(probe, 'merge-legacy-categories', '跑分类合并');
    say('✓ merge-legacy-categories');
    runScript('materialize-venues.ts', '--apply', '--tenant', m.slug, '--out', join(tmpdir(), `${DB_NAME}-物化报告.md`));
    await expectDone(probe, 'materialize-venues', '跑物化');
    say('✓ materialize-venues');
  }

  // 旧返佣订阅者 `referral-commission` 已删除(2026-09-17),上线前排队的投递行要清掉。
  {
    await prisma.eventDispatch.createMany({
      data: [
        { tenantId: t.id, eventId: 'oneops-e2e-ev-1', subscriber: 'referral-commission', status: 'pending' },
        { tenantId: t.id, eventId: 'oneops-e2e-ev-2', subscriber: 'referral-commission', status: 'failed', attempts: 10 },
      ],
    });
    await expectPending(probe, 'retire-referral-commission-dispatch', '旧返佣订阅者有待投 / 失败的投递行', 'oneops-e2e');
    runScript('retire-referral-commission-dispatch.ts', '--write');
    await expectDone(probe, 'retire-referral-commission-dispatch', '跑清理');
    say('✓ retire-referral-commission-dispatch');
  }

  // 老玩家的推广码还是旧格式(第 149 行直接建的那个玩家:库默认值是 cuid,不是 10 位新格式)。
  // 放在最后一步:之后不再建玩家,「全部归零」那一段才不会被新建的旧格式码顶红。
  {
    await expectPending(probe, 'referralcode-backfill', '一个玩家的推广码是旧格式', 'oneops-e2e');
    runScript('referralcode-backfill.ts', '--write');
    await expectDone(probe, 'referralcode-backfill', '跑换码');
    say('✓ referralcode-backfill');
  }

  // 做完这一轮,全部 16 条为 0
  {
    const rs = await probe();
    assert.deepEqual(rs.filter((r) => r.pending !== 0).map((r) => `${r.key}=${r.pending}`), [], '全部做完之后还有没归零的');
    assert.deepEqual(oneTimeOpsNotices(rs), [], '全部做完之后页面还有提醒');
    say('✓ 全部做完 → 零提醒');
  }

  // ── ③ 一条查不了:那一条判不了,其余照常判 ───────────────────────────────────
  {
    await sql('ALTER TABLE "SweepRecord" RENAME TO "SweepRecord_oneops_hidden"');
    await prisma.lotteryDraw.create({ data: { tenantId: t.id, issue: '2026002', closeAt: new Date('2026-03-02T12:00:00Z') } });
    try {
      const rs = await probe();
      const sweep = rs.find((r) => r.key === 'sweep-token-contract');
      assert.equal(sweep?.pending, null, `表不在了,探针却给出了数(${sweep?.pending})—— 查不了被当成了结论`);
      assert.ok(sweep?.error, '判不了却没有带错误原因');
      assert.ok((rs.find((r) => r.key === 'lottery-drawdate')?.pending ?? 0) > 0, '一条查不了把别的条目也带塌了');
      const v = oneTimeOpsVerdict(rs);
      assert.deepEqual(v.unknown, ['sweep-token-contract']);
      assert.ok(oneTimeOpsNotices(rs).some((n) => n.key === 'oneTimeOps.sweep-token-contract' && /判不了/.test(n.title)), '页面上没有「判不了」那一条');
      say('✓ ③ 一条查不了 → 那一条判不了,其余照常');
    } finally {
      await sql('ALTER TABLE "SweepRecord_oneops_hidden" RENAME TO "SweepRecord"');
    }
  }

  say('\n✅ 一次性运维动作探针 E2E 全部通过');
}

async function dropDb() {
  try { await db?.$disconnect(); } catch { /* 断开失败不影响删库(FORCE 会踢掉残留连接) */ }
  if (created) {
    try {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
      say(`━━ 已删一次性库 ${DB_NAME}`);
    } catch (e) {
      console.error(`⚠️ 一次性库删不掉,请手工删:${DB_NAME} —— ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  await admin.$disconnect();
}

async function run() {
  try {
    await main();
  } finally {
    await dropDb();
  }
}

run().then(
  () => process.exit(0),
  (e) => { console.error('❌ 一次性运维动作探针 E2E 失败:', e); process.exit(1); },
);
