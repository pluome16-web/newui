import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACTIVITY_SOURCES, activityExistsSql, funnelGroupSql, isRefereeActive,
  assembleReferralFunnel, type FunnelGroupRow,
} from '../src/lib/referralFunnelSpec';

// 返佣转化漏斗的口径守卫(2026-09-05,盘点 #13 下推改造)。
//
// 改造本身只动「怎么算」:原来把全租户被推荐用户 `findMany` 进内存再做超大 `IN`,
// 现在按推广人聚合下推数据库。**四个数字一个都不许变** —— 所以这里钉的是口径,不是实现。
//
// ⚠️ 这个文件**不 import `referrals.ts`**:那边顶上有 `server-only`,import 会让整个
// 测试文件在加载阶段中止、覆盖归零,而汇总只报 fail 数看不出来(纪律 ②ᶜ)。
// 口径因此住在无 IO 的 `referralFunnelSpec.ts` 里,这里真跑它。

// ── ① 装配层:喂真实数据形状,断言四个数字 ──────────────────────────────────
test('漏斗四个数字:按推广人分组求和 = 去重计数', () => {
  // 形状取自真实夹具(betting_test 上跑过的那组):r1 有 6 个下线,其中 2 个充过值、
  // 3 个投过注(一个只玩六合彩);r2 有 1 个什么都没干的下线。
  const groups: FunnelGroupRow[] = [
    { referrer: 'r1', invited: 6, deposited: 2, active: 3 },
    { referrer: 'r2', invited: 1, deposited: 0, active: 0 },
  ];
  const out = assembleReferralFunnel({
    groups,
    commissionedReferees: 2,
    commissionByReferrer: new Map([['r1', 12845n]]),
    nameByReferrer: new Map([['r1', 'alice'], ['r2', 'bob']]),
    pendingByReferrer: new Map([['r1', 777n]]),
  });

  assert.deepEqual(out.overall, { invited: 7, deposited: 2, active: 3, commissioned: 2 });
  assert.deepEqual(out.perReferrer, [
    { referrer: 'alice', invited: 6, deposited: 2, active: 3, totalCommission: '128.45', pending: '7.77', totalCommissionCents: '12845', pendingCents: '777' },
    { referrer: 'bob', invited: 1, deposited: 0, active: 0, totalCommission: '0.00', pending: '0.00', totalCommissionCents: '0', pendingCents: '0' },
  ]);
});

test('总数只能来自分组求和 —— 每个被推荐人只有一个推广人,分组是一次划分', () => {
  const groups: FunnelGroupRow[] = [
    { referrer: 'a', invited: 3, deposited: 1, active: 2 },
    { referrer: 'b', invited: 5, deposited: 5, active: 0 },
    { referrer: 'c', invited: 1, deposited: 0, active: 1 },
  ];
  const out = assembleReferralFunnel({
    groups, commissionedReferees: 0,
    commissionByReferrer: new Map(), nameByReferrer: new Map(), pendingByReferrer: new Map(),
  });
  assert.equal(out.overall.invited, 9);
  assert.equal(out.overall.deposited, 6);
  assert.equal(out.overall.active, 3);
});

test('推广人取不到用户名时回落成 id;没佣金/没待结算显示 0.00', () => {
  const out = assembleReferralFunnel({
    groups: [{ referrer: 'usr_xyz', invited: 1, deposited: 0, active: 0 }],
    commissionedReferees: 0,
    commissionByReferrer: new Map(), nameByReferrer: new Map(), pendingByReferrer: new Map(),
  });
  assert.equal(out.perReferrer[0].referrer, 'usr_xyz');
  assert.equal(out.perReferrer[0].totalCommission, '0.00');
  assert.equal(out.perReferrer[0].pending, '0.00');
});

test('明细按邀请数降序', () => {
  const out = assembleReferralFunnel({
    groups: [
      { referrer: 'a', invited: 1, deposited: 0, active: 0 },
      { referrer: 'b', invited: 9, deposited: 0, active: 0 },
      { referrer: 'c', invited: 4, deposited: 0, active: 0 },
    ],
    commissionedReferees: 0,
    commissionByReferrer: new Map(), nameByReferrer: new Map(), pendingByReferrer: new Map(),
  });
  assert.deepEqual(out.perReferrer.map((p) => p.invited), [9, 4, 1]);
});

// ── ② 「活跃」是三源并集 —— 逐源各钉一条,不合并 ──────────────────────────
//
// 少一源的形态是**纯彩票玩家显示成「没投过注」**(H7 修过一次)。
// 合并成「任一源命中即通过」的话,删掉其中一源照样绿(纪律 ②⁷)。
test('活跃:只玩过自研游戏的人算活跃', () => {
  assert.equal(isRefereeActive({ round: true }), true);
});
test('活跃:只在三方厅下过注的人算活跃', () => {
  assert.equal(isRefereeActive({ provider: true }), true);
});
test('活跃:**只玩过六合彩**的人算活跃', () => {
  assert.equal(isRefereeActive({ lottery: true }),
    true, '纯彩票玩家会在漏斗里显示成「没投过注」—— H7 修过一次的形态');
});
test('活跃:三样都没干过的人不算活跃', () => {
  assert.equal(isRefereeActive({}), false);
});

// ── ③ SQL 与内存判定同源,而断言用**另一套事实**(逐字写死三张表)──────────
//
// 两边都从 `ACTIVITY_SOURCES` 派生 —— 所以拿它去断言等于自证(守卫与被验对象同源,
// 错误会对称抵消)。这里把三张表名逐字写死:去掉任何一源,这条当场红。
test('活跃的 SQL 恰好覆盖三张表,一张都不许少', () => {
  const sql = activityExistsSql('u');
  for (const table of ['"GameRound"', '"ProviderTransaction"', '"LotteryBet"']) {
    assert.ok(sql.includes(`FROM ${table} x`),
      `活跃判定的 SQL 里没有 ${table} —— 少一源不报错,表现是那一类玩家显示成「没投过注」`);
  }
  assert.equal((sql.match(/EXISTS \(/g) ?? []).length, 3,
    '活跃来源不是三个 —— 三源并集是 H7 定下的口径,增删要走产品决定');
  assert.ok(sql.includes(`x."type" = 'BET'`),
    '三方那一源没有限定 BET —— 只有派彩(WIN)的人会被算成「投过注」');
  assert.equal(ACTIVITY_SOURCES.length, 3);
});

test('裸 SQL 不被 tenantScopeGuard 扫到 —— 每个 EXISTS 自己带租户条件', () => {
  const sql = activityExistsSql('u');
  const exists = sql.split('EXISTS (').slice(1);
  assert.equal(exists.length, 3, '前置:没切出三个 EXISTS,下面的断言会空转');
  for (const [i, frag] of exists.entries()) {
    assert.ok(frag.includes('x."tenantId" = u."tenantId"'),
      `第 ${i + 1} 个活跃来源的 where 里没有租户条件 —— 裸 SQL 不被 tenantScopeGuard 扫到,只有这条看着它`);
  }
});

test('漏斗主查询:租户条件是参数、只数有推广人的、按推广人分组', () => {
  const sql = funnelGroupSql();
  assert.ok(sql.includes('u."tenantId" = $1'), '主查询没有按租户过滤');
  assert.ok(sql.includes('u."referredById" IS NOT NULL'), '主查询没有把「没有推广人的用户」排除掉');
  assert.ok(/GROUP BY u\."referredById"/.test(sql), '主查询没有按推广人聚合 —— 那就还是全量进内存');
  assert.ok(sql.includes(`d."status" = 'CREDITED'`), '「已充值」的口径不是 CREDITED');
  assert.ok(sql.includes('d."tenantId" = u."tenantId"'), '充值那一源的 where 里没有租户条件');
  // 参数只有 $1:多一个占位符意味着调用点要多传一个值,而 `$queryRawUnsafe` 少传不报错、
  // 只会在数据库那边炸 —— 钉住它,别让下一个人加参数时漏在调用点。
  assert.equal([...sql.matchAll(/\$\d+/g)].map((m) => m[0]).join(','), '$1');
});

// ── ④ 全量进内存那一步真的没了 ────────────────────────────────────────────
test('referralFunnel 不再把全租户被推荐用户拉进内存', () => {
  const src = readFileSync('src/lib/referrals.ts', 'utf8');
  assert.ok(src.includes('export async function referralFunnel'), '前置:没找到 referralFunnel,下面全是空转');
  assert.ok(src.includes('funnelGroupSql()'),
    'referralFunnel 没有用下推的聚合查询 —— 口径层白写了,SQL 又回到各写一遍');
  assert.ok(!/findMany\(\{\s*\n?\s*where: \{ tenantId, referredById: \{ not: null \} \}/.test(src),
    '又出现了「把全租户被推荐用户 findMany 进内存」—— 10 万日活时第一步就是十万行');
});
