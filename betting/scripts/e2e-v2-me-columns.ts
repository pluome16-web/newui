// /v2「我的 · 数据概览」两列 E2E(betting_test 专用;PRD `docs/prd/2026-12-21-v2-me-two-columns.md` §4 / §8;任务 X16)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-v2-me-columns.ts
//   (回归聚合器 `npm run test:rewards` 的服务层阶段会自动跑;不起实例 —— 直调读函数 `playerRewardCredits`。页面在实机里看。)
//
// 钉的是四件事:
//   ① 归列:每一类入账经**真实写入函数**造一笔,断言落在哪一列、金额多少(R1–R13b + 充值 / 派彩 / 提现退回 / 管理员加钱 / 三方促销);
//   ② 不数两次:先计提后领取的佣金只算领取那一次;锁定奖金「发放 → 打满转可用」只在转可用那一刻算一次;
//      周期返现现金的占位 `BonusGrant` 不导致重算;
//   ③ 跨租户:两个租户同形数据(含同用户名玩家)各看各的;读函数换成另一家的租户,该玩家两列为 0;
//   ④ 时区日界:+480 / 0 / −300 三种租户偏移,本地 23:59:59 与 00:00:00 两侧 —— **在 UTC 会话与非 UTC 会话(Asia/Kuala_Lumpur)
//      各跑一遍**(读函数是裸 SQL,UTC 会话抓不到漏写 `AT TIME ZONE 'UTC'` 的 8 小时偏移;非 UTC 那一遍由本脚本起一个子进程跑)。
//
// ── 用了 L1 原语而不是领域入口的几处(写入的就是那一条原语;领域入口的发放链路各有自己的 E2E)──────────────
// · R8 推广里程碑:领域入口要「有效邀请」(下线累计充值 + 按天有效投注 + 新规则起算),这里照 `referrals.ts awardMilestonesFor`
//   的同一组参数直接调 `creditCash.grant` / `grantLockedBonus`;
// · R4 进度 / 挑战达标现金:照 `promoExecutor.ts` 进度那一支的同一组参数调 `creditCash.grant(reason: 'promo_cash')`;
// · R12 三方促销加钱:照 `elitehubz/wallet.ts ehUnanchoredCall` 的分录 + `ProviderTransaction(CREDIT)` 同形写行;
// · R13a / R13b:已停写的存量 reason,只能 `postJournal` 造(PRD §4 原文如此)。
//
// ── 夹具 ────────────────────────────────────────────────────────────────────
// 自建租户(slug 前缀 `x16-me-`),一类入账一个玩家(互不干扰,一眼看出哪类归错);跑完全删 —— 挂在「跑完」上,不挂在「跑绿」上,
// 删后按前缀回查残留。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { Prisma, Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { playerRewardCredits } from '../src/lib/playerRewardCredits';
import { v2MePeriodWindow, V2_ME_PERIODS, type V2MePeriod } from '../src/components/v2/pages/me/meView';
import { claimRebate } from '../src/lib/rebateClaim';
import { claimReferral } from '../src/lib/referrals';
import { accrueClaimable, creditCash, grantLockedBonus, keys } from '../src/lib/rewards';
import { scopeBudget } from '../src/lib/rewardScopes';
import { claimCheckin } from '../src/lib/checkin';
import { grantVipReward } from '../src/lib/vipRewards';
import { recordWagering, cancelGrant, expireUserBonuses } from '../src/lib/bonus';
import { adjustUserBalance } from '../src/lib/adminAdjust';
import { contentHashOf, parseRuleSpec, budgetRefFor } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { grantByRuleInvocation } from '../src/lib/promoInvocationExecutor';
import { grantSweepAward } from '../src/lib/promoGrantCore';
import { capsFromLimits } from '../src/lib/promoCapSpec';
import { createDepositOrder, creditFiatDeposit } from '../src/lib/deposits';
import { playGame } from '../src/games/engine';
import { requestWithdrawal, rejectWithdrawal } from '../src/lib/withdrawals';
import { memberMoneyTotals } from '../src/lib/memberMoneyTotals';
import { previousPeriodTz, tenantDayKey } from '../src/lib/cashbackPeriods';
import { tenantTzOffsetMin } from '../src/lib/tenant';
import type { DispatchEvent } from '../src/lib/promoDispatch';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const SLUG = 'x16-me-';
const TAG = Date.now().toString(36);
const CENTS = (d: number) => BigInt(Math.round(d * 100));
const created: string[] = [];
let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };

type Cols = { rebates: Record<V2MePeriod, bigint>; promos: Record<V2MePeriod, bigint> };

const windowsAt = (now: Date, off: number) =>
  Object.fromEntries(V2_ME_PERIODS.map((p) => [p, v2MePeriodWindow(p, now, off)])) as Record<V2MePeriod, { gte: Date; lt: Date }>;

/** 读函数的结果(三期窗口按租户时区、同一个 now —— 与页面同一取法)。 */
async function colsOf(tenant: Tenant, userId: string, now = new Date()): Promise<Cols> {
  return playerRewardCredits(tenant, userId, windowsAt(now, tenantTzOffsetMin(tenant)));
}

/** 「今天造的数据三期都一样」:断言两列三期各等于给定值。 */
function expectCols(c: Cols, rebates: bigint, promos: bigint, what: string) {
  for (const p of V2_ME_PERIODS) {
    assert.equal(c.rebates[p], rebates, `${what}:返水返佣 · ${p} 应为 ${rebates},实际 ${c.rebates[p]}`);
    assert.equal(c.promos[p], promos, `${what}:彩金优惠 · ${p} 应为 ${promos},实际 ${c.promos[p]}`);
  }
}

async function mkTenant(tag: string, config: Record<string, unknown>) {
  const t = await prisma.tenant.create({ data: { slug: `${SLUG}${tag}-${TAG}`, name: `X16 我的两列 E2E ${tag}`, config: config as never } });
  created.push(t.id);
  return t;
}

let userSeq = 0;
async function mkUser(t: Tenant, name?: string) {
  userSeq += 1;
  return prisma.user.create({ data: { tenantId: t.id, username: name ?? `x16-${userSeq}-${TAG}`, passwordHash: 'x'.repeat(60) } });
}

async function journal(tenantId: string, userId: string, cents: bigint, metadata: Prisma.InputJsonObject) {
  return prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    return postJournal(tx, {
      repeatable: 'e2e-v2-me-columns 测试夹具:造存量分录 / 起始资金,脚本要能反复重跑',
      tenantId, type: 'ADJUSTMENT', reference: `x16:${TAG}`, metadata,
      postings: [{ account: ext, amount: -cents }, { account: u, amount: cents }],
    });
  });
}

const CASH_EVENT_SPEC = (cents: string) => ({
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: cents }, params: {} }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
});
const INV_SPEC = (action: 'creditCash' | 'grantLockedBonus', cents: string) => ({
  trigger: { kind: 'invocation' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [action === 'creditCash'
    ? { type: 'creditCash', amount: { kind: 'fixed', amountCents: cents }, params: {} }
    : { type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: cents }, params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
});
const SWEEP_CASH_SPEC = {
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '100000' }, params: {} }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
};

async function mkRule(t: Tenant, spec: object, triggerKind: 'EVENT' | 'INVOCATION' | 'SWEEP', name: string) {
  const rule = await prisma.promoRule.create({
    data: {
      tenantId: t.id, spec: spec as never, triggerKind, version: 1, contentHash: contentHashOf(spec), source: 'OPERATOR',
      status: 'ACTIVE', priority: 100, minEventVersion: 1, sourceCampaignId: null, displayName: name, visible: false,
    },
  });
  await prisma.rewardBudget.create({ data: { tenantId: t.id, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: 10_000_000n, grantedCents: 0n } });
  return rule;
}

// ── 时区日界(UTC 会话 + 非 UTC 会话各一遍)──────────────────────────────────────

/** 租户本地钟面 → UTC 时刻。 */
const localAt = (ymdhms: string, off: number) => new Date(Date.parse(`${ymdhms}Z`) - off * 60_000);
/** 某时刻在偏移 off 下的本地日期(往前 back 天)`YYYY-MM-DD`。 */
const localDay = (now: Date, off: number, back: number) => new Date(now.getTime() + off * 60_000 - back * 86_400_000).toISOString().slice(0, 10);

type TzFixture = { tenantId: string; userId: string; off: number };

/**
 * 每个偏移一个租户一个玩家、四笔 `rebate_claim`,入账时刻钉在本地日界两侧:
 * 前天 0 点前一秒(只进近 7 天)1 · 前天 0 点整(进近 3 天)10 · 昨天 23:59:59(进近 3 天、不进今日)100 · 今天 0 点整(进今日)1000。
 */
async function mkTzFixtures(now: Date): Promise<TzFixture[]> {
  const out: TzFixture[] = [];
  for (const off of [480, 0, -300]) {
    const t = await mkTenant(`tz${off}`, { timezone: off });
    const u = await mkUser(t);
    const marks: Array<[string, bigint]> = [
      [`${localDay(now, off, 3)}T23:59:59`, 1n],
      [`${localDay(now, off, 2)}T00:00:00`, 10n],
      [`${localDay(now, off, 1)}T23:59:59`, 100n],
      [`${localDay(now, off, 0)}T00:00:00`, 1000n],
    ];
    for (const [local, cents] of marks) {
      const e = await journal(t.id, u.id, cents, { reason: 'rebate_claim', x16: 'tz' });
      // 类型化写入:Prisma 按 UTC 落无时区列(与会话时区无关),所以夹具时刻本身不受下面那一遍的会话时区影响。
      await prisma.posting.updateMany({ where: { journalEntryId: e.id }, data: { createdAt: localAt(local, off) } });
    }
    out.push({ tenantId: t.id, userId: u.id, off });
  }
  return out;
}

async function checkTz(fx: TzFixture[], now: Date, session: string) {
  for (const f of fx) {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: f.tenantId } });
    assert.equal(tenantTzOffsetMin(tenant), f.off, '前置:夹具租户的时区偏移没写进去');
    const c = await colsOf(tenant, f.userId, now);
    assert.deepEqual(
      { 今日: c.rebates.今日, 近3天: c.rebates.近3天, 近7天: c.rebates.近7天 },
      { 今日: 1000n, 近3天: 1110n, 近7天: 1111n },
      `时区日界(会话 ${session},租户偏移 ${f.off}):本地 23:59:59 / 00:00:00 两侧归错了期(读函数的时间边界是否漏了 ::timestamptz AT TIME ZONE 'UTC'?)`,
    );
  }
  ok(`④ 时区日界(会话 ${session}):+480 / 0 / −300 三种偏移,本地 23:59:59 不进今日、00:00:00 进今日;近 3 天左界同理`);
}

const TZ_CHILD_FLAG = '--x16-tz-child';

/** 子进程:同一组夹具,在非 UTC 会话(Asia/Kuala_Lumpur)里再读一遍。 */
async function tzChild() {
  const [tz] = await prisma.$queryRaw<{ TimeZone: string }[]>`SHOW TimeZone`;
  assert.notEqual(tz?.TimeZone, 'UTC', '前置失败:子进程的数据库会话时区仍是 UTC,这一遍抓不到 8 小时偏移');
  // 夹具与此刻经命令行参数传入(不用自定义环境变量:代码读的 env 都要登记,见 test/deploymentConfig.test.ts)
  const fx = JSON.parse(process.argv[3] ?? '[]') as TzFixture[];
  assert.equal(fx.length, 3, '前置失败:子进程没拿到三个时区夹具');
  await checkTz(fx, new Date(process.argv[4] ?? ''), tz.TimeZone);
}

function runTzChild(fx: TzFixture[], now: Date) {
  const url = new URL(process.env.DATABASE_URL ?? '');
  url.searchParams.set('options', '-c TimeZone=Asia/Kuala_Lumpur');
  const r = spawnSync('npx', ['tsx', __filename, TZ_CHILD_FLAG, JSON.stringify(fx), now.toISOString()], {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: url.toString() },
  });
  assert.equal(r.status, 0, '④ 非 UTC 会话那一遍红了(见上方子进程输出)');
  passed++;
}

// ── 主流程 ───────────────────────────────────────────────────────────────────

async function run() {
  const CONFIG = {
    timezone: 480,
    checkinEnabled: true,
    checkinSchedule: [3, 3, 3, 3, 3, 3, 3],
    vip: { rewards: { weekly: { wagerX: 0 }, monthly: { wagerX: 3 } } },
  };
  const tA = await mkTenant('a', CONFIG);
  const tB = await mkTenant('b', { ...CONFIG, timezone: 0 });
  const A = await prisma.tenant.findUniqueOrThrow({ where: { id: tA.id } });
  const B = await prisma.tenant.findUniqueOrThrow({ where: { id: tB.id } });
  const today = tenantDayKey(new Date(), tenantTzOffsetMin(A));
  const rs = (userId: string) => ({ tenantId: A.id, userId, dateKey: today, groupName: 'X16', mode: 'daily' });

  // R1 返水领取
  const u1 = await mkUser(A, `x16-same-${TAG}`);
  await prisma.rebateSettlement.create({ data: { ...rs(u1.id), groupKey: 'x16-a', rebateCents: CENTS(25) } });
  assert.equal((await claimRebate(A, u1.id)).amountCents, CENTS(25), '前置:返水没领出来');
  expectCols(await colsOf(A, u1.id), CENTS(25), 0n, 'R1 返水领取');
  ok('① R1 返水领取 claimRebate → 返水返佣 +25,彩金优惠不变');

  // R1′ 有欠款行:领取额 = 净额
  const u2 = await mkUser(A);
  await prisma.rebateSettlement.create({ data: { ...rs(u2.id), groupKey: 'x16-debt', rebateCents: CENTS(10), claimedCents: CENTS(13) } });
  await prisma.rebateSettlement.create({ data: { ...rs(u2.id), groupKey: 'x16-new', rebateCents: CENTS(20) } });
  assert.equal((await claimRebate(A, u2.id)).amountCents, CENTS(17), '前置:欠款没被抵掉(领取额应为 20 − 3)');
  expectCols(await colsOf(A, u2.id), CENTS(17), 0n, 'R1′ 返水领取抵欠款');
  ok('① R1′ 返水领取抵欠款 → 返水返佣只加净额 17');

  // R17 → R2 佣金先计提后领取
  const u3 = await mkUser(A);
  await prisma.$transaction((tx) => accrueClaimable(tx, {
    tenantId: A.id, userId: u3.id, amountCents: CENTS(12), reason: 'referral_commission', account: 'REFERRAL',
    idempotencyKey: `x16:refacc:${u3.id}`, budgetRef: scopeBudget('mech:referral'), sourceType: 'referral_commission',
  }));
  expectCols(await colsOf(A, u3.id), 0n, 0n, 'R17 佣金计提(落 REFERRAL)');
  const claimed = await claimReferral(A, u3.id);
  assert.deepEqual(claimed, [{ currency: 'USD', amount: CENTS(12) }], '前置:佣金没领出来');
  expectCols(await colsOf(A, u3.id), CENTS(12), 0n, 'R2 佣金领取');
  ok('① R2 推广佣金领取 claimReferral → 返水返佣 +12;同期的计提(R17)不加 —— ② 先计提再领取只算一次');

  // R8 推广里程碑:现金档进返水返佣,锁定档两列都不变
  const u4 = await mkUser(A);
  await prisma.$transaction((tx) => creditCash.grant(tx, {
    tenantId: A.id, userId: u4.id, amountCents: CENTS(5), reason: 'referral_milestone', idempotencyKey: keys.milestone(u4.id, 1),
    budgetRef: scopeBudget('mech:referral_milestone'), sourceType: 'referral_milestone', journalMeta: { threshold: 1 }, sourceMeta: { threshold: 1 },
  }));
  await prisma.$transaction((tx) => grantLockedBonus(tx, {
    tenantId: A.id, userId: u4.id, amountCents: CENTS(6), reason: 'bonus_grant', idempotencyKey: keys.milestone(u4.id, 3),
    budgetRef: scopeBudget('mech:referral_milestone'), sourceType: 'referral_milestone', sourceRef: 'milestone:3',
    campaignId: null, maxConvertCents: null, wageringRequiredCents: CENTS(60), expiryDays: 30,
  }));
  expectCols(await colsOf(A, u4.id), CENTS(5), 0n, 'R8 推广里程碑');
  ok('① R8 推广里程碑现金档 → 返水返佣 +5;锁定档(落 BONUS)两列都不变');

  // R13a 停写的旧返水(存量分录)
  const u5 = await mkUser(A);
  await journal(A.id, u5.id, CENTS(1), { reason: 'rebate' });
  await journal(A.id, u5.id, CENTS(2), { reason: 'rakeback' });
  await journal(A.id, u5.id, CENTS(3), { reason: 'rakeback_claim' });
  expectCols(await colsOf(A, u5.id), CENTS(6), 0n, 'R13a 旧返水');
  ok('① R13a 存量 rebate / rakeback / rakeback_claim → 返水返佣 +6');

  // R3 事件触发活动现金(真执行器)
  const u6 = await mkUser(A);
  await mkRule(A, CASH_EVENT_SPEC('700'), 'EVENT', 'X16 充值送现金');
  const ev: DispatchEvent = { id: `x16-ev-${TAG}`, tenantId: A.id, userId: u6.id, type: 'deposit.credited', version: 2, occurredAt: new Date(), payload: { orderId: `x16-ord-${TAG}`, usdCents: '20000', depositIndex: 1 } };
  const sum = emptyExecSummary();
  await runExecutorForEvent(ev, sum);
  assert.equal(sum.granted, 1, `前置:事件活动现金没发出来(${JSON.stringify(sum)})`);
  expectCols(await colsOf(A, u6.id), 0n, CENTS(7), 'R3 事件活动现金');
  ok('① R3 事件触发活动现金(runExecutorForEvent,promo_cash)→ 彩金优惠 +7');

  // R4 进度 / 挑战达标现金(promoExecutor 进度那一支写的同一条原语)
  const u7 = await mkUser(A);
  await prisma.$transaction((tx) => creditCash.grant(tx, {
    tenantId: A.id, userId: u7.id, amountCents: CENTS(8), reason: 'promo_cash', idempotencyKey: `x16:progress:${u7.id}`,
    budgetRef: scopeBudget('mech:checkin'), sourceType: 'promo',
  }));
  expectCols(await colsOf(A, u7.id), 0n, CENTS(8), 'R4 进度达标现金');
  ok('① R4 进度 / 挑战达标现金(promo_cash)→ 彩金优惠 +8');

  // R5 运营手动发放:现金档进彩金优惠,锁定档两列都不变(真入口 grantByRuleInvocation)
  const u8 = await mkUser(A);
  const invCash = await mkRule(A, INV_SPEC('creditCash', '900'), 'INVOCATION', 'X16 手动现金');
  const invLock = await mkRule(A, INV_SPEC('grantLockedBonus', '1000'), 'INVOCATION', 'X16 手动锁定');
  await grantByRuleInvocation(A.id, invCash.id, u8.username, `x16-op-cash-${TAG}`);
  await grantByRuleInvocation(A.id, invLock.id, u8.username, `x16-op-lock-${TAG}`);
  assert.equal(await prisma.bonusGrant.count({ where: { tenantId: A.id, userId: u8.id, status: 'ACTIVE' } }), 1, '前置:锁定档手动发放没建出锁定奖金');
  expectCols(await colsOf(A, u8.id), 0n, CENTS(9), 'R5 手动发放');
  ok('① R5 运营手动发放现金档(bonus_grant 进 USER)→ 彩金优惠 +9;同 reason 锁定档(进 BONUS)两列都不变');

  // R6 签到(真入口)
  const u9 = await mkUser(A);
  const ck = await claimCheckin(u9.id, A.id, A.config);
  assert.equal(ck.amount, '3.00', `前置:签到额不是夹具配的 $3(${ck.amount})`);
  expectCols(await colsOf(A, u9.id), 0n, CENTS(3), 'R6 签到');
  ok('① R6 签到 claimCheckin → 彩金优惠 +3');

  // R7 VIP 礼金:免打码进彩金优惠,需打码发放当时两列都不变(真入口 grantVipReward)
  const u10 = await mkUser(A);
  assert.equal(await grantVipReward(A, { userId: u10.id, type: 'WEEKLY', periodKey: `x16-w-${TAG}`, tierLevel: 1, amountCents: CENTS(11) }), true, '前置:免打码周礼金没发出来');
  assert.equal(await grantVipReward(A, { userId: u10.id, type: 'MONTHLY', periodKey: `x16-m-${TAG}`, tierLevel: 1, amountCents: CENTS(12) }), true, '前置:需打码月礼金没发出来');
  expectCols(await colsOf(A, u10.id), 0n, CENTS(11), 'R7 VIP 礼金');
  ok('① R7 VIP 免打码礼金 → 彩金优惠 +11;需打码礼金(进 BONUS)发放当时两列都不变');

  // R9 亏损返现现金(定时结算与申请审批两个入口都汇到 grantSweepAward;各发一期)—— 占位 BonusGrant 不导致重算
  const u11 = await mkUser(A);
  const sweep = await mkRule(A, SWEEP_CASH_SPEC, 'SWEEP', 'X16 周返现');
  const parsed = parseRuleSpec(sweep.spec);
  assert.ok(parsed.ok, '前置:返现规则 spec 解析失败');
  // 两期 = 上一周与再上一周,键由产品自己的函数算(不手写格式)
  const lastWeek = previousPeriodTz('WEEKLY', new Date(), tenantTzOffsetMin(A));
  const weekBefore = previousPeriodTz('WEEKLY', lastWeek.start, tenantTzOffsetMin(A));
  assert.notEqual(lastWeek.key, weekBefore.key, '前置:两期的周期键相同,第二期会被当成重放');
  for (const [periodKey, cents] of [[weekBefore.key, CENTS(13)], [lastWeek.key, CENTS(14)]] as const) {
    const r = await grantSweepAward({
      tenantId: A.id, tenant: A, rule: sweep, spec: parsed.spec, action: parsed.spec.actions[0], userId: u11.id,
      amountCents: cents, basisCents: cents * 10n, sourceRef: `${periodKey}:${u11.id}`, periodKey, occurredAt: new Date(),
      riskBand: null, caps: capsFromLimits(parsed.spec.limits), offsetMin: tenantTzOffsetMin(A), budgetRef: budgetRefFor(parsed.spec, { id: sweep.id }),
    });
    assert.ok(r?.granted, `前置:返现 ${periodKey} 没发出来`);
  }
  const ph = await prisma.bonusGrant.aggregate({ _sum: { convertedCents: true }, _count: true, where: { tenantId: A.id, userId: u11.id, sourceType: 'cashback', status: 'COMPLETED' } });
  assert.equal(ph._count, 2, '前置:两期返现没各写一条占位 BonusGrant(R9 只算一次这条就不承重)');
  assert.equal(ph._sum.convertedCents, CENTS(27), '前置:占位 BonusGrant 的 convertedCents 不是全额');
  expectCols(await colsOf(A, u11.id), 0n, CENTS(27), 'R9 亏损返现(若算了两次会是 54)');
  ok('① R9 亏损返现现金两期(grantSweepAward,定时 / 审批同一入口)→ 彩金优惠 +27,只算一次(占位 BonusGrant COMPLETED 不重算)');

  // R10 锁定奖金打满转可用:只在转可用那一刻算一次,带 maxConvert 只算封顶额
  const u12 = await mkUser(A);
  await journal(A.id, u12.id, CENTS(100), { reason: 'admin_adjust', opReason: 'X16 起始资金' });
  await prisma.$transaction((tx) => grantLockedBonus(tx, {
    tenantId: A.id, userId: u12.id, amountCents: CENTS(30), reason: 'bonus_grant', idempotencyKey: `x16:lock:${u12.id}`,
    budgetRef: scopeBudget('mech:checkin'), sourceType: 'promo', sourceRef: 'x16', campaignId: null,
    maxConvertCents: CENTS(20), wageringRequiredCents: CENTS(10), expiryDays: 7,
  }));
  expectCols(await colsOf(A, u12.id), 0n, 0n, 'R10 锁定奖金发放当时');
  await prisma.$transaction((tx) => recordWagering(tx, { tenantId: A.id, userId: u12.id, amountCents: CENTS(10), refKey: `x16:w1:${TAG}`, gameCode: 'dice', venueKey: undefined, wagerConfig: undefined }));
  const g12 = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: A.id, userId: u12.id } });
  assert.equal(g12.status, 'COMPLETED', '前置:打满之后锁定奖金没转可用');
  assert.equal(g12.convertedCents, CENTS(20), '前置:转可用额不是封顶额 20');
  expectCols(await colsOf(A, u12.id), 0n, CENTS(20), 'R10 转可用');
  await prisma.$transaction((tx) => recordWagering(tx, { tenantId: A.id, userId: u12.id, amountCents: CENTS(10), refKey: `x16:w2:${TAG}`, gameCode: 'dice', venueKey: undefined, wagerConfig: undefined }));
  expectCols(await colsOf(A, u12.id), 0n, CENTS(20), 'R10 转可用之后再打码');
  ok('① R10 锁定奖金打满转可用 → 彩金优惠 +20(maxConvert 封顶额,不是 30);② 发放时 0、转可用时一次、之后不再加');

  const u12b = await mkUser(A);
  const u12c = await mkUser(A);
  for (const u of [u12b, u12c]) {
    await prisma.$transaction((tx) => grantLockedBonus(tx, {
      tenantId: A.id, userId: u.id, amountCents: CENTS(15), reason: 'bonus_grant', idempotencyKey: `x16:lock:${u.id}`,
      budgetRef: scopeBudget('mech:checkin'), sourceType: 'promo', sourceRef: 'x16', campaignId: null,
      maxConvertCents: null, wageringRequiredCents: CENTS(45), expiryDays: 7,
    }));
  }
  await prisma.bonusGrant.updateMany({ where: { tenantId: A.id, userId: u12b.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  await expireUserBonuses(A.id, u12b.id);
  const g12c = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: A.id, userId: u12c.id } });
  await cancelGrant(A.id, g12c.id, { reason: 'X16 E2E 撤销', actorLabel: 'x16-e2e' });
  assert.equal((await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: A.id, userId: u12b.id } })).status, 'EXPIRED', '前置:过期没生效');
  assert.equal((await prisma.bonusGrant.findFirstOrThrow({ where: { id: g12c.id } })).status, 'CANCELLED', '前置:撤销没生效');
  expectCols(await colsOf(A, u12b.id), 0n, 0n, 'R10 锁定奖金过期');
  expectCols(await colsOf(A, u12c.id), 0n, 0n, 'R10 锁定奖金撤销');
  ok('① R10 过期 / 撤销的锁定奖金(BONUS → EXTERNAL)→ 两列都不变');

  // R11 管理员加钱(真入口)
  const u13 = await mkUser(A);
  const adj = await adjustUserBalance({ tenantId: A.id, userId: u13.id, currency: 'USD', amount: '50', opRef: `x16-adj-${TAG}`, reason: 'X16 E2E 加钱', actorLabel: 'x16-e2e' });
  assert.equal(adj.minor, CENTS(50), '前置:管理员加钱没成功');
  expectCols(await colsOf(A, u13.id), 0n, 0n, 'R11 管理员加钱');
  ok('① R11 管理员加钱 adjustUserBalance → 两列都不变');

  // R12 三方促销直接加钱:两列都不算,实际盈亏照旧包含它
  const u14 = await mkUser(A);
  const w14 = v2MePeriodWindow('今日', new Date(), tenantTzOffsetMin(A));
  const net0 = (await memberMoneyTotals(A, u14.id, w14)).netCents;
  await prisma.$transaction(async (tx) => {
    const userAcc = await getOrCreateAccount(tx, { tenantId: A.id, type: 'USER', currency: 'USD', userId: u14.id });
    const houseAcc = await getOrCreateAccount(tx, { tenantId: A.id, type: 'HOUSE', currency: 'USD' });
    const txRef = `x16-promowin-${TAG}`;
    const entry = await postJournal(tx, {
      tenantId: A.id, type: 'ADJUSTMENT', reference: txRef, idempotencyKey: `wallet:x16-e2e:${txRef}`,
      metadata: { provider: 'x16-e2e', direction: 'credit', startBalance: '0', endBalance: String(CENTS(16)) },
      postings: [{ account: houseAcc, amount: -CENTS(16) }, { account: userAcc, amount: CENTS(16) }],
    });
    await tx.providerTransaction.create({ data: { provider: 'x16-e2e', tenantId: A.id, userId: u14.id, type: 'CREDIT', txRef, amount: CENTS(16), currency: 'USD', journalEntryId: entry.id } });
  });
  expectCols(await colsOf(A, u14.id), 0n, 0n, 'R12 三方促销加钱');
  const net1 = (await memberMoneyTotals(A, u14.id, v2MePeriodWindow('今日', new Date(), tenantTzOffsetMin(A)))).netCents;
  assert.equal(net1 - net0, CENTS(16), '实际盈亏没有包含三方促销加钱(D-712 ⑦:它留在实际盈亏里)');
  ok('① R12 三方促销加钱(ProviderTransaction CREDIT)→ 两列都不变,实际盈亏照旧 +16');

  // R13b 停写的旧「每日奖励」
  const u15 = await mkUser(A);
  await journal(A.id, u15.id, CENTS(4), { reason: 'daily_bonus' });
  expectCols(await colsOf(A, u15.id), 0n, CENTS(4), 'R13b 旧每日奖励');
  ok('① R13b 存量 daily_bonus → 彩金优惠 +4(指挥官已定,随签到)');

  // 充值 / 游戏派彩 / 提现退回:两列都不变。放在 B 租户:A 租户上开过「充值送现金」规则,真充值会触发它
  //(首轮实跑撞到过 —— 那 $7 是对的,只是会把这条的「两列都不变」搅浑;把规则改 DRAFT 也没挡住,疑执行器有规则缓存)。
  const u16 = await mkUser(B);
  const { order } = await createDepositOrder({ tenantId: B.id, userId: u16.id, currency: 'CNY', amount: '100' });
  await creditFiatDeposit({ orderId: order.id, tenantId: B.id });
  for (let i = 0; i < 5; i++) {
    await playGame({ gameCode: 'dice', userId: u16.id, tenantId: B.id, currency: 'USD', betAmount: CENTS(1), params: { target: 5, direction: 'over' }, tenant: B });
  }
  await requestWithdrawal({ tenantId: B.id, userId: u16.id, usdAmount: CENTS(2), payoutCurrency: 'USDT', payoutAmount: '2', rate: 1 });
  const wd = await prisma.transaction.findFirstOrThrow({ where: { tenantId: B.id, userId: u16.id, type: 'WITHDRAWAL' } });
  await rejectWithdrawal({ transactionId: wd.id, tenantId: B.id, actorLabel: 'x16-e2e', isPlatform: false, reason: 'X16 E2E 退回' });
  const acc16 = await prisma.account.findFirstOrThrow({ where: { tenantId: B.id, userId: u16.id, type: 'USER' } });
  const pos = await prisma.posting.groupBy({ by: ['journalEntryId'], where: { accountId: acc16.id, amount: { gt: 0 } } });
  assert.ok(pos.length >= 3, `前置:充值 / 派彩 / 退回的正向分录太少(${pos.length}),这条不承重`);
  const payouts = await prisma.gameRound.count({ where: { tenantId: B.id, userId: u16.id, payoutAmount: { gt: 0 } } });
  assert.ok(payouts >= 1, '前置:五局里一局派彩都没有(target 5 over 应几乎必中)');
  expectCols(await colsOf(B, u16.id), 0n, 0n, '充值 / 派彩 / 提现退回');
  ok('① 充值(creditFiatDeposit)/ 游戏派彩(playGame)/ 提现退回(rejectWithdrawal)→ 两列都不变');

  // 没有 USER 账户 → 全 0
  const u17 = await mkUser(A);
  expectCols(await colsOf(A, u17.id), 0n, 0n, '从没动过钱的玩家');
  ok('从没动过钱(没有 USER 账户)→ 两列各期全 0');

  // ③ 跨租户:B 租户造同形数据(同用户名、返水领取 31)
  const ub = await mkUser(B, `x16-same-${TAG}`);
  await prisma.rebateSettlement.create({ data: { tenantId: B.id, userId: ub.id, dateKey: tenantDayKey(new Date(), tenantTzOffsetMin(B)), groupName: 'X16', mode: 'daily', groupKey: 'x16-b', rebateCents: CENTS(31) } });
  assert.equal((await claimRebate(B, ub.id)).amountCents, CENTS(31), '前置:B 租户返水没领出来');
  expectCols(await colsOf(A, u1.id), CENTS(25), 0n, '跨租户:A 租户的玩家');
  expectCols(await colsOf(B, ub.id), CENTS(31), 0n, '跨租户:B 租户的同名玩家');
  expectCols(await colsOf(B, u1.id), 0n, 0n, '跨租户:拿 B 租户去读 A 租户玩家');
  expectCols(await colsOf(A, ub.id), 0n, 0n, '跨租户:拿 A 租户去读 B 租户玩家');
  ok('③ 跨租户:两个租户同形数据(同用户名)各看各的;读函数换成另一家的租户 → 该玩家两列为 0');

  // ④ 时区日界:UTC 会话一遍 + 子进程非 UTC 会话一遍
  const now = new Date();
  const fx = await mkTzFixtures(now);
  const [sess] = await prisma.$queryRaw<{ TimeZone: string }[]>`SHOW TimeZone`;
  await checkTz(fx, now, sess?.TimeZone ?? '?');
  runTzChild(fx, now);
}

async function cleanup(tenantId: string) {
  const users = (await prisma.user.findMany({ where: { tenantId }, select: { id: true } })).map((u) => u.id);
  const del = async (name: string, fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) { throw new Error(`清理 ${name} 失败:${e instanceof Error ? e.message.split('\n')[0] : String(e)}`); }
  };
  await del('roundNo', () => prisma.roundNo.deleteMany({ where: { tenantId } }));
  await del('gameRound', () => prisma.gameRound.deleteMany({ where: { tenantId } }));
  await del('seedState', () => prisma.seedState.deleteMany({ where: { userId: { in: users } } }));
  await del('wagerEntry', () => prisma.wagerEntry.deleteMany({ where: { tenantId } }));
  await del('promoWithdrawalHold', () => prisma.promoWithdrawalHold.deleteMany({ where: { tenantId } }));
  await del('bonusGrant', () => prisma.bonusGrant.deleteMany({ where: { tenantId } }));
  await del('vipReward', () => prisma.vipReward.deleteMany({ where: { tenantId } }));
  await del('checkinClaim', () => prisma.checkinClaim.deleteMany({ where: { tenantId } }));
  await del('rebateSettlement', () => prisma.rebateSettlement.deleteMany({ where: { tenantId } }));
  await del('rewardGrant', () => prisma.rewardGrant.deleteMany({ where: { tenantId } }));
  await del('rewardBudget', () => prisma.rewardBudget.deleteMany({ where: { tenantId } }));
  await del('eventDispatch', () => prisma.eventDispatch.deleteMany({ where: { tenantId } }));
  await del('analyticsEvent', () => prisma.analyticsEvent.deleteMany({ where: { tenantId } }));
  await del('providerTransaction', () => prisma.providerTransaction.deleteMany({ where: { tenantId } }));
  await del('transaction', () => prisma.transaction.deleteMany({ where: { tenantId } }));
  await del('depositOrder', () => prisma.depositOrder.deleteMany({ where: { tenantId } }));
  await del('riskFlag', () => prisma.riskFlag.deleteMany({ where: { tenantId } }));
  await del('notification', () => prisma.notification.deleteMany({ where: { tenantId } }));
  await del('auditLog', () => prisma.auditLog.deleteMany({ where: { tenantId } }));
  await del('posting', () => prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } }));
  await del('journalEntry', () => prisma.journalEntry.deleteMany({ where: { tenantId } }));
  await del('account', () => prisma.account.deleteMany({ where: { tenantId } }));
  await del('promoRule', () => prisma.promoRule.deleteMany({ where: { tenantId } }));
  await del('user', () => prisma.user.deleteMany({ where: { tenantId } }));
  await del('tenant', () => prisma.tenant.delete({ where: { id: tenantId } }));
}

async function main() {
  if (process.argv[2] === TZ_CHILD_FLAG) {
    await tzChild();
    return;
  }
  // 充值那段用 `createDepositOrder` 造法币单;模拟法币通道默认关,显式打开。
  process.env.ENABLE_MOCK_FIAT = '1';
  try {
    await run();
  } finally {
    const leftovers: string[] = [];
    for (const id of created) {
      try { await cleanup(id); } catch (e) { leftovers.push(`${id}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    const rest = await prisma.tenant.count({ where: { slug: { startsWith: `${SLUG}` }, name: { startsWith: 'X16 我的两列 E2E' } } });
    if (leftovers.length || rest) console.error(`  ⚠️ 夹具没清干净(残留租户 ${rest}):\n    ${leftovers.join('\n    ')}`);
    else console.log(`  夹具已清理:本轮 ${created.length} 个租户已删,按前缀 ${SLUG} 回查残留 0`);
  }
  console.log(`✅ /v2 我的两列 E2E 通过(${passed} 组断言)`);
}

main()
  .catch((e) => { console.error('❌ /v2 我的两列 E2E 失败:', e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
