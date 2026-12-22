// L3 SWEEP 真实发放执行器 E2E(#215)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-sweep-executor.ts
//
// 它是返现类的**唯一**真发路径(退役批次2后),失效方式全是资损:
//   · 历史锚失守               → legacy 历史已付的一期被重发
//   · 预算档 fail-closed 失守  → 声明自有预算却没配 = 静默无限额
//   · CANARY / SHADOW 也发     → 未审批/灰度状态漏发钱

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { previousPeriodTz, periodBoundsOfKey } from '../src/lib/cashbackPeriods';
import { windowFromDays } from '../src/lib/promoWindowDays';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import type { DispatchEvent } from '../src/lib/promoDispatch';

/** 夹具租户没配时区 → `reportTzOf` 回落 480,与执行器实际用的值一致。
 *  **两处必须同值** —— 夹具按一个时区造数据、执行器按另一个切窗口的话,
 *  用例会红在一个与被测逻辑无关的地方(而排查方向会先指向发放代码)。 */
const FIXTURE_TZ = 480;
import { netLossPopulation } from '../src/lib/cashback';
import { runSweepExecutorForTenant, emptySweepExecSummary } from '../src/lib/promoSweepExecutor';
import { applySelf, submitApplicationApproval, ensureApplication } from '../src/lib/promoApplications';
import { approveRequest, requireApproval } from '../src/lib/approvals';
import { purgeTenants, countTenantRows } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

const SWEEP_SPEC = (campaignId: string, cash: boolean) => ({
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [cash
    ? { type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '1000000' }, params: {} }
    : { type: 'grantLockedBonus', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '1000000' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } }],
  // ⚠️ **周期结算不许设 `limits.perUser`**(2026-09-18 批 1,PO 方案②)。
  // 这个夹具以前写着 `perUser: { max: 1 }` —— 而本执行器**从来没读过它**
  // (`promoSweepExecutor` 里这个词一次都没出现,`dryRunSweep` 也不过这道闸),
  // 一期一人一次靠的是 `sourceRef = periodKey:userId`。也就是说那一行是**装饰**,
  // 正是新闸要消灭的那种「配了没人读」。zod 现在会拒,所以这里删掉。
  // **别顺手加回来** —— 加回来这个脚本会整个红在「发出一笔」上(0 !== 1),
  // 因为 spec 过不了 `parseRuleSpec`,规则被记成 invalidRules 而不是发放。
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
});

async function cleanup(tenantId: string) {
  // X21b(验收 O-2):`AnalyticsEvent` 没有外键,漏了它租户照样删得掉,每跑一次静默留 2 条孤儿行。
  // 下面 finally 里的回查按 schema 枚举,这张清单再漏一张表就会红。
  await prisma.eventDispatch.deleteMany({ where: { tenantId } }); // 删事件行就要同删投递行(test/schedulerSplit.test.ts)
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.campaign.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

/** 建租户 + 一个净亏 50000 的玩家 + CASHBACK 活动 + ACTIVE 的 SWEEP 规则 + 配好规则预算。 */
async function fixture(tag: string, live: boolean, cash: boolean, budgetCents: bigint | null) {
  const t = await prisma.tenant.create({ data: { slug: `swx-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'SweepExec', config: {} } });
  created.push(t.id);
  const loser = await prisma.user.create({ data: { tenantId: t.id, username: `l-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
  // 时间戳由被测窗口推导,不写死偏移(#219:锚到自然周后固定偏移会随星期几掉出窗口)
  const inWindow = new Date(previousPeriodTz('WEEKLY', new Date(), FIXTURE_TZ).start.getTime() + 12 * 3_600_000);
  await prisma.gameRound.create({ data: { tenantId: t.id, userId: loser.id, game: 'dice', currency: 'USD', betAmount: 60_000n, payoutAmount: 10_000n, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {}, createdAt: inWindow } });
  const camp = await prisma.campaign.create({ data: { tenantId: t.id, createdBy: 'e2e', name: '周返现', trigger: 'CASHBACK', status: 'ACTIVE', bonusAmountCents: 0n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS', cashbackPercent: 10, cashbackPeriod: 'WEEKLY', payoutMode: cash ? 'CASH' : 'BONUS', budgetCents: 1_000_000n } });
  const spec = SWEEP_SPEC(camp.id, cash);
  const hash = contentHashOf(spec);
  const rule = await prisma.promoRule.create({ data: { tenantId: t.id, spec, triggerKind: 'SWEEP', version: 1, contentHash: hash, source: 'MIGRATION', status: 'ACTIVE', priority: 100, minEventVersion: 1, sourceCampaignId: camp.id, displayName: '周返现规则', visible: false } });
  // 规则档预算(fail-closed):budgetCents=null 表示显式无限额(已配置)。
  await prisma.rewardBudget.upsert({ where: { tenantId_scopeKey_currency: { tenantId: t.id, scopeKey: `promo:${rule.id}`, currency: 'USD' } }, create: { tenantId: t.id, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents, grantedCents: 0n }, update: { budgetCents } });
  return { t, loser, camp, rule };
}

// ── ⑦ 申请制时间窗(X17b · PRD `2026-12-21-promo-application-window.md`)的夹具 ────────────────
// 一个租户、两名玩家(「昨天」各净亏 50000)、两名租户超管(提交人 / 批准人,审批闸禁自批)、四条申请制规则
// (DAILY 净亏返现 10%,`review.selfApply`),唯一差别是时间窗:
//   IN   窗口内(截止 30 天后)
//   EDGE 截止 = 「昨天」那一期的终点(此刻已过截止,但那一期在窗口内 —— PO Q3a = B 照发)
//   OUT  窗口外(截止 3 天前,「昨天」那一期整期在截止之后)
//   PRE  开始前(明天才开始)
const appTenants: string[] = [];
const APP_TZ = 480; // 夹具租户不配时区 → reportTzOf 回落 480(与上面 FIXTURE_TZ 同理)
const appSpec = (window: { startsAt: string | null; endsAt: string | null }) => ({
  trigger: { kind: 'sweep', population: 'netLoss', period: 'DAILY' },
  window,
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '1000000' }, params: {} }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
  review: { selfApply: true },
});

async function appWindowFixture(now: Date) {
  const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const t = await prisma.tenant.create({ data: { slug: `swx-appwin-${tag}`, name: 'AppWindow', config: {} } });
  appTenants.push(t.id);
  const y = previousPeriodTz('DAILY', now, APP_TZ); // 「昨天」那一期 —— 报价按 now 算的就是它
  const inYesterday = new Date(y.start.getTime() + 12 * 3_600_000);
  const players = [];
  for (const n of ['p1', 'p2']) {
    const u = await prisma.user.create({ data: { tenantId: t.id, username: `aw-${n}-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
    await prisma.gameRound.create({ data: { tenantId: t.id, userId: u.id, game: 'dice', currency: 'USD', betAmount: 60_000n, payoutAmount: 10_000n, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {}, createdAt: inYesterday } });
    players.push(u);
  }
  const mkOp = (n: string) => prisma.operator.create({
    data: { tenantId: t.id, email: `aw-${n}-${tag}@x.local`, passwordHash: 'x', isSuper: true, status: 'ACTIVE' },
  });
  const submitter = await mkOp('sub');
  const approver = await mkOp('apr');
  const DAY = 86_400_000;
  const windows = {
    IN: { startsAt: new Date(now.getTime() - 60 * DAY).toISOString(), endsAt: new Date(now.getTime() + 30 * DAY).toISOString() },
    EDGE: { startsAt: new Date(now.getTime() - 60 * DAY).toISOString(), endsAt: y.end.toISOString() },
    OUT: { startsAt: new Date(now.getTime() - 60 * DAY).toISOString(), endsAt: new Date(now.getTime() - 3 * DAY).toISOString() },
    PRE: { startsAt: new Date(now.getTime() + DAY).toISOString(), endsAt: new Date(now.getTime() + 30 * DAY).toISOString() },
  } as const;
  const rules = {} as Record<keyof typeof windows, { id: string; version: number; contentHash: string }>;
  for (const [k, w] of Object.entries(windows) as [keyof typeof windows, { startsAt: string; endsAt: string }][]) {
    const spec = appSpec(w);
    const r = await prisma.promoRule.create({ data: { tenantId: t.id, spec, triggerKind: 'SWEEP', version: 1, contentHash: contentHashOf(spec), source: 'MIGRATION', status: 'ACTIVE', priority: 100, minEventVersion: 1, displayName: `申请制-${k}`, visible: true } });
    await prisma.rewardBudget.create({ data: { tenantId: t.id, scopeKey: `promo:${r.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n } });
    rules[k] = { id: r.id, version: r.version, contentHash: r.contentHash };
  }
  return { t, y, players, submitter, approver, rules, windows };
}

const who = (op: { id: string; email: string }) => ({ operatorId: op.id, operatorLabel: op.email });
async function refusal(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); }
}
const dayOf = (iso: string) => new Date(new Date(iso).getTime() + APP_TZ * 60_000).toISOString().slice(0, 10);

// ── ⑧ X21 · 活动起止按租户时区存 + 周期结算只发整期在活动内(PRD `2026-12-22-promo-window-tenant-days.md` §4 第 3–6 条)──
// 存值一律经 `windowFromDays`(积木台的同一个函数)得出,不在夹具里手写偏移。
// 每个探测一个租户:租户时区按 `config.timezone` 设(+480 / 0;对拍段再加 −300 / +330),一名玩家
// 在被探测那一期的期初后 1 分钟、期末前 1 分钟各亏 10000 → 发就是 2000(10%)。
// 结论先**全部收集**再统一断言:红的时候一次看见所有红档(证伪 / 改前跑红的日志要能逐档点名)。
const X21_DAY = 86_400_000;
const x21Spec = (period: string, window: { startsAt: string | null; endsAt: string | null }, review = false) => ({
  trigger: { kind: 'sweep', population: 'netLoss', period },
  window,
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '1000000' }, params: {} }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
  ...(review ? { review: { selfApply: true } } : {}),
});

async function x21Tenant(tz: number, tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `swx-x21-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'X21', config: { timezone: tz } },
  });
  appTenants.push(t.id); // 与 ⑦ 同一个收尾:按租户整删 + 回查
  return t;
}
async function x21Player(tenantId: string, n: string) {
  return prisma.user.create({ data: { tenantId, username: `x21-${n}-${tenantId.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
}
/** 那一期期初后 1 分钟、期末前 1 分钟各亏 10000(两笔都在期内,第一笔紧贴期初 —— 「期初前的亏损也算」时它会被算进去)。 */
async function x21Loss(tenantId: string, userId: string, p: { start: Date; end: Date }) {
  for (const [i, at] of [new Date(p.start.getTime() + 60_000), new Date(p.end.getTime() - 60_000)].entries()) {
    await prisma.gameRound.create({ data: { tenantId, userId, game: 'dice', currency: 'USD', betAmount: 10_000n, payoutAmount: 0n, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: i + 1, result: {}, createdAt: at } });
  }
}
async function x21Rule(tenantId: string, spec: Prisma.InputJsonObject, name: string, triggerKind: 'SWEEP' | 'EVENT' = 'SWEEP') {
  const r = await prisma.promoRule.create({ data: { tenantId, spec, triggerKind, version: 1, contentHash: contentHashOf(spec), source: 'MIGRATION', status: 'ACTIVE', priority: 100, minEventVersion: triggerKind === 'EVENT' ? 2 : 1, displayName: name, visible: true } });
  await prisma.rewardBudget.create({ data: { tenantId, scopeKey: `promo:${r.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n } });
  return r;
}

type X21Probe = {
  label: string; tz: number; period: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  window: { startsAt: string | null; endsAt: string | null };
  probeKey: string; expect: boolean;
};

/** 定时结算真库探测:在「被探测那一期终点 + 1 小时」跑一次 `runSweepExecutorForTenant`,看发没发、发多少。 */
async function x21SweepProbe(c: X21Probe): Promise<string | null> {
  const t = await x21Tenant(c.tz, 'sw');
  const u = await x21Player(t.id, 'p');
  const p = periodBoundsOfKey(c.probeKey, c.tz);
  if (!p) return `${c.label}:夹具自检失败 —— 认不出期键 ${c.probeKey}`;
  await x21Loss(t.id, u.id, p);
  const rule = await x21Rule(t.id, x21Spec(c.period, c.window), c.label);
  const now = new Date(p.end.getTime() + 3_600_000);
  const key = previousPeriodTz(c.period, now, c.tz).key;
  if (key !== c.probeKey) return `${c.label}:夹具自检失败 —— 结算时刻取到的期是 ${key},不是 ${c.probeKey}`;
  const sw = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, sw);
  const grants = await prisma.rewardGrant.findMany({ where: { tenantId: t.id, ruleId: rule.id }, select: { amountCents: true } });
  const paid = grants.reduce((a, g) => a + g.amountCents, 0n);
  const outside = (sw as { outsideWindow?: number }).outsideWindow;
  const line = `${c.label} | tz=${c.tz} | ${c.probeKey} | 起 ${c.window.startsAt ?? '不限'} 止 ${c.window.endsAt ?? '不限'} | 应${c.expect ? '发' : '不发'} | 真库 granted=${sw.granted} 笔数=${grants.length} 金额=${paid} outsideWindow=${outside}`;
  console.log(`    ${line}`);
  if (c.expect && !(sw.granted === 1 && grants.length === 1 && paid === 2_000n)) return `应发却没发(或金额不是 2000):${line}`;
  if (!c.expect && (sw.granted !== 0 || grants.length !== 0)) return `应不发却发了:${line}`;
  // 跳过要留一个数(PRD §3.5):因时间窗跳过 → outsideWindow = 1;发了 → 0。
  if (outside !== (c.expect ? 0 : 1)) return `汇总计数 outsideWindow 不对(应 ${c.expect ? 0 : 1}):${line}`;
  return null;
}

async function x21Section(now: Date) {
  // ── ⑧-a 结束一侧(§4 第 3 条)+ 开始一侧(§4 第 4 条):定时结算真库 ──────────────────────────
  const probes: X21Probe[] = [];
  for (const tz of [480, 0]) {
    const w = (startDay: string | null, endDay: string | null) => windowFromDays({ startDay, endDay }, tz);
    // 结束一侧:「运营以为的最后一期」= 以所选结束日为最后一天的那一期 → 发;它的下一期 → 不发。
    probes.push(
      { label: '结束·日·最后一天', tz, period: 'DAILY', window: w('2026-12-09', '2026-12-31'), probeKey: 'D:2026-12-31', expect: true },
      { label: '结束·日·次日', tz, period: 'DAILY', window: w('2026-12-09', '2026-12-31'), probeKey: 'D:2027-01-01', expect: false },
      { label: '结束·周·最后一周(止于周日)', tz, period: 'WEEKLY', window: w('2026-12-07', '2026-12-27'), probeKey: 'W:2026-12-21~2026-12-27', expect: true },
      { label: '结束·周·下一周', tz, period: 'WEEKLY', window: w('2026-12-07', '2026-12-27'), probeKey: 'W:2026-12-28~2027-01-03', expect: false },
      // 止于周四:跨截止那一周整周在活动外 → 不发(题一 A 的已知形状,PRD §-1 Q3a / X18 §6)
      { label: '结束·周·跨截止那一周(止于周四)', tz, period: 'WEEKLY', window: w('2026-12-07', '2026-12-31'), probeKey: 'W:2026-12-28~2027-01-03', expect: false },
      { label: '结束·月·起止同月(12/01–12/31)', tz, period: 'MONTHLY', window: w('2026-12-01', '2026-12-31'), probeKey: 'M:2026-12', expect: true },
      { label: '结束·月·下一月', tz, period: 'MONTHLY', window: w('2026-12-01', '2026-12-31'), probeKey: 'M:2027-01', expect: false },
    );
    // 开始一侧:只发整期都在活动内的周期(题二 A)。
    probes.push(
      { label: '开始·周·周三开始的那一周', tz, period: 'WEEKLY', window: w('2026-12-09', null), probeKey: 'W:2026-12-07~2026-12-13', expect: false },
      { label: '开始·周·周三开始的下一周', tz, period: 'WEEKLY', window: w('2026-12-09', null), probeKey: 'W:2026-12-14~2026-12-20', expect: true },
      { label: '开始·周·周一开始的第一周', tz, period: 'WEEKLY', window: w('2026-12-07', null), probeKey: 'W:2026-12-07~2026-12-13', expect: true },
      { label: '开始·日·开始日前一天', tz, period: 'DAILY', window: w('2026-12-09', null), probeKey: 'D:2026-12-08', expect: false },
      { label: '开始·日·开始日', tz, period: 'DAILY', window: w('2026-12-09', null), probeKey: 'D:2026-12-09', expect: true },
      { label: '开始·月·9 日开始的那一月', tz, period: 'MONTHLY', window: w('2026-12-09', null), probeKey: 'M:2026-12', expect: false },
      { label: '开始·月·下一月', tz, period: 'MONTHLY', window: w('2026-12-09', null), probeKey: 'M:2027-01', expect: true },
    );
    // 边界:起点恰等于那一期期初 → 发;晚 1ms → 不发(按期起点判,`startsAt > 起点` 才算未开始)。
    const d9 = periodBoundsOfKey('D:2026-12-09', tz)!;
    probes.push(
      { label: '开始·边界·起点恰为期初', tz, period: 'DAILY', window: { startsAt: d9.start.toISOString(), endsAt: null }, probeKey: 'D:2026-12-09', expect: true },
      { label: '开始·边界·起点晚期初 1ms', tz, period: 'DAILY', window: { startsAt: new Date(d9.start.getTime() + 1).toISOString(), endsAt: null }, probeKey: 'D:2026-12-09', expect: false },
    );
  }
  console.log('  ⑧-a 定时结算真库探测(结束一侧 / 开始一侧):');
  const sweepBad: string[] = [];
  for (const c of probes) { const bad = await x21SweepProbe(c); if (bad) sweepBad.push(bad); }
  const expIn = probes.filter((c) => c.expect).length;
  assert.ok(expIn >= 8 && probes.length - expIn >= 8, `探测没有区分度:应发 ${expIn} · 应不发 ${probes.length - expIn}`);
  assert.deepEqual(sweepBad, [], `定时结算首尾两期与 PRD §4 第 3 / 4 条不符(${sweepBad.length} 档):\n${sweepBad.join('\n')}`);
  ok(`X21 · 定时结算真库 ${probes.length} 档(+480 / 0):最后一期发、下一期不发;跨开始那一期不发、整期在内的第一期发;起点恰为期初发、晚 1ms 不发;跳过计 outsideWindow`);

  // ── ⑧-b 事件类(§4 第 6 条):充值送在结束日 23:59 的充值发、次日 00:00:00.001 的不发 ─────────────
  const eventBad: string[] = [];
  for (const tz of [480, 0]) {
    const t = await x21Tenant(tz, 'ev');
    const u = await x21Player(t.id, 'e');
    const win = windowFromDays({ startDay: '2026-12-09', endDay: '2026-12-31' }, tz);
    const spec = {
      trigger: { kind: 'event', event: 'deposit.credited' },
      window: { startsAt: win.startsAt, endsAt: win.endsAt },
      conditions: [],
      actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '1000000' }, params: {} }],
      limits: {},
      budgetRef: { kind: 'rule', mode: 'strict' },
    };
    const rule = await x21Rule(t.id, spec, '充值送', 'EVENT');
    _clearPromoRuleCacheForTest();
    const endsAt = new Date(win.endsAt!).getTime();
    const startsAt = new Date(win.startsAt!).getTime();
    const cases: Array<[string, number, boolean]> = [
      ['结束日 23:59', endsAt - 60_000, true],
      ['次日 00:00:00.001', endsAt + 1, false],
      ['开始日 00:00', startsAt, true],
      ['开始日前一刻(23:59:59.999)', startsAt - 1, false],
    ];
    for (const [i, [label, at, expect]] of cases.entries()) {
      const ev: DispatchEvent = {
        id: `ev-x21-${t.id.slice(-8)}-${i}`, tenantId: t.id, userId: u.id, type: 'deposit.credited', version: 2,
        payload: { orderId: `x21-${t.id.slice(-8)}-${i}`, usdCents: '20000', depositIndex: i + 1, method: 'fiat' },
        occurredAt: new Date(at),
      };
      const before = await prisma.rewardGrant.count({ where: { tenantId: t.id, ruleId: rule.id } });
      const s = emptyExecSummary();
      await runExecutorForEvent(ev, s);
      const after = await prisma.rewardGrant.count({ where: { tenantId: t.id, ruleId: rule.id } });
      const line = `事件类 | tz=${tz} | ${label} ${new Date(at).toISOString()} | 应${expect ? '发' : '不发'} | 真库 新增 RewardGrant=${after - before}`;
      console.log(`    ${line}`);
      if ((after - before) !== (expect ? 1 : 0)) eventBad.push(line);
    }
  }
  assert.deepEqual(eventBad, [], `事件类首尾与 PRD §4 第 6 条不符:\n${eventBad.join('\n')}`);
  ok('X21 · 事件类(+480 / 0):结束日 23:59 发、次日 00:00:00.001 不发;开始日 00:00 发、前 1ms 不发');

  // ── ⑧-c 两条路一致(§4 第 5 条):申请四入口 vs 定时结算,4 种租户时区 × 日 / 周 / 月 × 起止各档 ─────────
  // 申请这条路的入口按「此刻」取上一期(`applySelf` 内部 new Date()),所以这一段用真实的此刻;
  // 夹具日期全部从同一个周期对象派生,跑前跑后各核一次期键没有跨过期界。
  const parityBad: string[] = [];
  let parityIn = 0; let parityOut = 0;
  for (const tz of [480, 0, -300, 330]) {
    const t = await x21Tenant(tz, 'par');
    const [pa, pb, pc, pd] = [await x21Player(t.id, 'a'), await x21Player(t.id, 'b'), await x21Player(t.id, 'c'), await x21Player(t.id, 'd')];
    const mkOp = (n: string) => prisma.operator.create({ data: { tenantId: t.id, email: `x21-${n}-${t.id.slice(-8)}@x.local`, passwordHash: 'x', isSuper: true, status: 'ACTIVE' } });
    const submitter = await mkOp('sub'); const approver = await mkOp('apr');
    type Case = { label: string; period: 'DAILY' | 'WEEKLY' | 'MONTHLY'; key: string; window: { startsAt: string | null; endsAt: string | null }; expect: boolean; rule?: { id: string; version: number; contentHash: string } };
    const cases: Case[] = [];
    for (const period of ['DAILY', 'WEEKLY', 'MONTHLY'] as const) {
      const p = previousPeriodTz(period, now, tz);
      for (const pl of [pa, pb, pc, pd]) await x21Loss(t.id, pl.id, p);
      const S = p.start.getTime(); const E = p.end.getTime();
      const iso = (ms: number) => new Date(ms).toISOString();
      for (const [lab, ms] of [['S−1d', S - X21_DAY], ['S−1ms', S - 1], ['S', S], ['S+1ms', S + 1], ['E−1ms', E - 1], ['E', E], ['E+1ms', E + 1]] as const) {
        cases.push({ label: `起=${lab}`, period, key: p.key, window: { startsAt: iso(ms), endsAt: null }, expect: ms <= S });
      }
      for (const [lab, ms] of [['E−1d', E - X21_DAY], ['E−1ms', E - 1], ['E', E], ['E+1ms', E + 1], ['E+1d', E + X21_DAY]] as const) {
        cases.push({ label: `止=${lab}`, period, key: p.key, window: { startsAt: null, endsAt: iso(ms) }, expect: ms >= E });
      }
      // 积木台存法:选「期初那天 – 期末前一天」→ 整期在内;开始日晚一天 → 不在。
      const firstDay = new Date(S + tz * 60_000).toISOString().slice(0, 10);
      const lastDay = new Date(E - 1 + tz * 60_000).toISOString().slice(0, 10);
      const nextDay = new Date(S + X21_DAY + tz * 60_000).toISOString().slice(0, 10);
      cases.push({ label: '积木台·整期', period, key: p.key, window: windowFromDays({ startDay: firstDay, endDay: lastDay }, tz), expect: true });
      cases.push({ label: '积木台·开始晚一天', period, key: p.key, window: windowFromDays({ startDay: nextDay, endDay: lastDay }, tz), expect: false });
    }
    for (const c of cases) {
      const r = await x21Rule(t.id, x21Spec(c.period, c.window, true), `对拍-${c.period}-${c.label}`);
      c.rule = { id: r.id, version: r.version, contentHash: r.contentHash };
    }
    for (const c of cases) {
      const rule = c.rule!;
      // ① 报价 + 玩家申请(applySelf 经 selfApplyQuote)
      const applyMsg = await refusal(() => applySelf({ tenantId: t.id, userId: pa.id, ruleId: rule.id }));
      // ② 提交审批(存量 PENDING 单)
      const pend = await ensureApplication({ tenantId: t.id, rule, userId: pb.id, origin: 'PLAYER', sourceRef: `${c.key}:${pb.id}`, periodKey: c.key, amountCents: 1_000n, basisCents: 10_000n });
      const submitMsg = await refusal(() => submitApplicationApproval({ tenantId: t.id, applicationId: pend.id, ...who(submitter) }));
      // ③ 审批执行(存量 SUBMITTED 单 → 批准)
      const sub = await ensureApplication({ tenantId: t.id, rule, userId: pc.id, origin: 'PLAYER', sourceRef: `${c.key}:${pc.id}`, periodKey: c.key, amountCents: 1_000n, basisCents: 10_000n });
      const req = await requireApproval({
        tenantId: t.id, actionKey: 'promo.applicationApprove', targetId: sub.id, targetFingerprint: rule.contentHash,
        payload: { applicationId: sub.id, ruleName: c.label, username: pc.username, periodKey: c.key, amountCents: '1000' },
        ...who(submitter),
      });
      await prisma.promoApplication.updateMany({ where: { id: sub.id, status: 'PENDING' }, data: { status: 'SUBMITTED', approvalRequestId: req!.id } });
      const dec = await approveRequest({ tenantId: t.id, requestId: req!.id, ...who(approver) });
      (c as Case & { got?: Record<string, unknown> }).got = { apply: applyMsg, submit: submitMsg, exec: dec.status, execReason: (dec as { failReason?: string }).failReason ?? null };
    }
    // ④ 定时结算(pd 没有任何申请单 → 在窗口内就代建一张 SYSTEM 单)
    const sw = emptySweepExecSummary();
    await runSweepExecutorForTenant(t.id, now, sw);
    for (const c of cases) {
      const got = (c as Case & { got: { apply: string | null; submit: string | null; exec: string; execReason: string | null } }).got;
      const sys = await prisma.promoApplication.count({ where: { tenantId: t.id, ruleId: c.rule!.id, userId: pd.id, origin: 'SYSTEM' } });
      const verdicts = { 申请: got.apply === null, 提交审批: got.submit === null, 审批执行: got.exec === 'APPROVED', 定时结算: sys === 1 };
      const line = `对拍 | tz=${tz} | ${c.period} ${c.key} | ${c.label} | 应${c.expect ? '在' : '不在'} | ${Object.entries(verdicts).map(([k, v]) => `${k}=${v ? '在' : '不在'}`).join(' ')}`
        + (got.apply ? ` | 玩家文案=${got.apply}` : '') + (got.execReason ? ` | 运营文案=${got.execReason}` : '');
      console.log(`    ${line}`);
      if (Object.values(verdicts).some((v) => v !== c.expect)) parityBad.push(line);
      if (c.expect) parityIn += 1; else parityOut += 1;
    }
    // 资金:这个租户的分录借贷相抵
    const sum = await prisma.posting.aggregate({ where: { journalEntry: { tenantId: t.id } }, _sum: { amount: true } });
    assert.equal(sum._sum.amount ?? 0n, 0n, `对拍租户 tz=${tz} 分录借贷不相抵`);
  }
  for (const period of ['DAILY', 'WEEKLY', 'MONTHLY'] as const) {
    for (const tz of [480, 0, -300, 330]) {
      assert.equal(previousPeriodTz(period, new Date(), tz).key, previousPeriodTz(period, now, tz).key,
        `夹具自检:跑的过程中跨过了期界(${period} tz=${tz}),这一轮结论不可信 —— 重跑`);
    }
  }
  assert.ok(parityIn >= 20 && parityOut >= 20, `对拍没有区分度:在 ${parityIn} · 不在 ${parityOut}`);
  assert.deepEqual(parityBad, [], `申请四入口与定时结算结论不一致,或与「只发整期在活动内」不符(${parityBad.length} 档):\n${parityBad.join('\n')}`);
  ok(`X21 · 两条路一致:申请 / 提交审批 / 审批执行 / 定时结算 在 4 时区 × 日周月 × ${parityIn + parityOut} 档上 0 不一致(在 ${parityIn} · 不在 ${parityOut}),分录相抵`);
}

async function main() {
  try {
    const now = new Date();

    // ── ①(退役批次2)租户开关已删除:执行器对任何租户无条件跑 —— 新真相是
    //    「无 ACTIVE SWEEP 规则的租户天然 no-op」,不是"开关拦住"。
    const off = await fixture('off', false, true, null);
    await prisma.promoRule.deleteMany({ where: { tenantId: off.t.id } }); // 抽掉规则
    const sOff = emptySweepExecSummary();
    await runSweepExecutorForTenant(off.t.id, now, sOff);
    assert.equal(sOff.granted, 0, '无规则租户零发放(no-op 判据在规则集,不再是开关)');
    assert.equal(sOff.rules, 0, '规则计数为 0(确实是因为没规则,不是别的原因静默)');
    ok('无规则租户 no-op:退役后发放判据 = 是否有 ACTIVE 规则(开关已删)');

    // ── ② 切换后真发(CASH):金额、账本、锚 ─────────────────────────────────
    const on = await fixture('cash', true, true, null);
    const batch = await netLossPopulation(on.t.id, 'WEEKLY', now);
    assert.equal(batch.candidates.length, 1, '前置:净亏玩家进人群');
    const s2 = emptySweepExecSummary();
    await runSweepExecutorForTenant(on.t.id, now, s2);
    assert.equal(s2.granted, 1, '发出一笔');
    const rg = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: on.t.id, ruleId: on.rule.id } });
    assert.equal(rg.amountCents, 5_000n, '净亏 50000 × 10% = 5000');
    assert.equal(rg.idempotencyKey, `promo:${on.rule.id}:${batch.periodKey}:${on.loser.id}`, '幂等键 = promo:{ruleId}:{periodKey}:{userId}');
    const postSum = await prisma.posting.aggregate({ where: { journalEntry: { tenantId: on.t.id } }, _sum: { amount: true } });
    assert.equal(postSum._sum.amount ?? 0n, 0n, '账本借贷相抵');
    ok('切换后真发(CASH):金额正确 · 幂等键含 periodKey · 账本和=0');

    // ── ③ **锚与 settleCashback 逐字同构** → 切换窗口跨路径幂等 ─────────────────
    // 造一条 settleCashback 会写的 BonusGrant(campaignId, sourceRef),再跑执行器 → 必须跳过。
    const cross = await fixture('cross', true, false, null); // BONUS 档
    const cb = await netLossPopulation(cross.t.id, 'WEEKLY', now);
    await prisma.bonusGrant.create({ data: {
      tenantId: cross.t.id, userId: cross.loser.id, campaignId: cross.camp.id, currency: 'USD',
      amountCents: 5_000n, wageringRequiredCents: 15_000n, status: 'COMPLETED',
      sourceType: 'cashback', sourceRef: `${cb.periodKey}:${cross.loser.id}`, expiresAt: new Date(Date.now() + 864e5),
    } });
    const s3 = emptySweepExecSummary();
    await runSweepExecutorForTenant(cross.t.id, now, s3);
    assert.equal(s3.granted, 0, '本期已由 settleCashback 发过 → 执行器不重发');
    assert.equal(s3.deduped, 1, '组级幂等命中');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: cross.t.id } }), 0, '零新增发放');
    ok('**锚跨路径同构**:settleCashback 已发的一期,执行器不重发(切换窗口不双发)');

    // ── ④ 重跑幂等:同一期跑两次不重发 ─────────────────────────────────────
    const s4 = emptySweepExecSummary();
    await runSweepExecutorForTenant(on.t.id, now, s4);
    assert.equal(s4.granted, 0, '同期重跑零新增');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: on.t.id, ruleId: on.rule.id } }), 1, '仍只有一笔');
    ok('重跑幂等:同周期不重发(锚稳定 = periodKey 稳定)');

    // ── ⑤ 预算档 fail-closed:未配置 = 停发且计数 ─────────────────────────────
    const nb = await fixture('nobudget', true, true, null);
    await prisma.rewardBudget.deleteMany({ where: { tenantId: nb.t.id } }); // 删掉预算行 = 未配置
    const s5 = emptySweepExecSummary();
    await runSweepExecutorForTenant(nb.t.id, now, s5);
    assert.equal(s5.granted, 0, '规则声明自有预算却没配 → 一分不发');
    assert.equal(s5.budgetUnconfigured, 1, '**必须计数**(静默停发是 P0-2 的形态)');
    ok('预算档 fail-closed:未配置=停发且可见(不静默无限额)');

    // ── ⑥ 只认 ACTIVE:草稿/暂停/已结束一律不发 ──────────────────────────────
    // 逐个状态过一遍,而不是只测一个 —— 「只认 ACTIVE」若退化成「只排除某一个状态」,
    // 单状态断言仍然绿,而运营把规则暂停后钱照发。
    for (const st of ['DRAFT', 'PAUSED', 'ENDED'] as const) {
      const sh = await fixture(`st-${st.toLowerCase()}`, true, true, null);
      await prisma.promoRule.update({ where: { id: sh.rule.id }, data: { status: st } });
      const s6 = emptySweepExecSummary();
      await runSweepExecutorForTenant(sh.t.id, now, s6);
      assert.equal(s6.granted, 0, `${st} 状态不得发钱`);
      assert.equal(s6.rules, 0, `${st} 连规则都不该进(只扫 ACTIVE)`);
    }
    ok('状态面:只认 ACTIVE(草稿/已暂停/已结束都不发 —— 暂停是止血落点,必须真的止住)');

    // ── ⑥ 人群门槛 minBasisCents(退役批次1:承接旧 CASHBACK 的 minLossCents)────────
    // 语义必须逐字对齐旧路径 settleCashback:`netLoss < minLossCents → continue`(≥ 才发)。
    // 夹具净亏 50000。三个点:门槛 50001 → 不发;门槛 50000(= 基数,边界)→ 发;
    // 边界点最要紧 —— 旧路径用 `<` 跳过,若新实现写成 `<=` 就是"恰好达标的人拿不到钱",
    // 金额级静默差异,diff 报表退役后没有第二道防线。
    const mb = await fixture('minbasis', true, true, null);
    const specHigh = { ...SWEEP_SPEC(mb.camp.id, true), trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY', minBasisCents: '50001' } };
    await prisma.promoRule.update({ where: { id: mb.rule.id }, data: { spec: specHigh, contentHash: contentHashOf(specHigh) } });
    const sHigh = emptySweepExecSummary();
    await runSweepExecutorForTenant(mb.t.id, now, sHigh);
    assert.equal(sHigh.granted, 0, '基数 50000 < 门槛 50001 → 不发(人群门槛在真发路径生效)');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: mb.t.id } }), 0, '零 RewardGrant');

    const specEq = { ...SWEEP_SPEC(mb.camp.id, true), trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY', minBasisCents: '50000' } };
    await prisma.promoRule.update({ where: { id: mb.rule.id }, data: { spec: specEq, contentHash: contentHashOf(specEq) } });
    const sEq = emptySweepExecSummary();
    await runSweepExecutorForTenant(mb.t.id, now, sEq);
    assert.equal(sEq.granted, 1, '基数 50000 = 门槛 50000 → 发(旧路径是 `< 才跳过`,边界属于放行侧)');
    // 单一实现守卫:人群门槛必须经 applyMinBasis(#235 同型;影子已随批次3退役,只剩执行器一处)
    const swxSrc = await readFile(new URL('../src/lib/promoSweepExecutor.ts', import.meta.url), 'utf8');
    assert.ok(swxSrc.includes('applyMinBasis(batch.candidates'), 'sweep 执行器的人群门槛必须走 applyMinBasis(单一实现)');
    ok('**minBasisCents 人群门槛**:低于不发 · 等于放行(边界=旧路径语义)· 单一实现');

    // ── ⑦ 申请制时间窗(X17b):四个入口按「被申请的那一期」判,与定时结算同一句 ─────────────
    // 走真实链路 applySelf → submitApplicationApproval → approveRequest(→ executeApprovedApplication)。
    const aw = await appWindowFixture(now);
    const [p1, p2] = aw.players;
    const grantsOf = (ruleId: string) => prisma.rewardGrant.count({ where: { tenantId: aw.t.id, ruleId } });
    const appOf = (ruleId: string, userId: string) => prisma.promoApplication.findFirstOrThrow({
      where: { tenantId: aw.t.id, ruleId, userId }, orderBy: { createdAt: 'desc' },
    });

    // ⑦-a 窗口内 / 截止 = 那一期终点:申请 → 提交 → 批准 → 真发,金额逐分 = 10% 净亏
    for (const k of ['IN', 'EDGE'] as const) {
      const r = await applySelf({ tenantId: aw.t.id, userId: p1.id, ruleId: aw.rules[k].id });
      assert.equal(r.created, true, `${k}:窗口内申请应落单`);
      assert.equal(r.amountCents, 5_000n, `${k}:净亏 50000 × 10% = 5000(与改前逐分相同)`);
      const sub = await submitApplicationApproval({ tenantId: aw.t.id, applicationId: r.applicationId, ...who(aw.submitter) });
      assert.equal(sub.requiredCount, 1, `${k}:提交审批照常受理`);
      const app = await appOf(aw.rules[k].id, p1.id);
      assert.equal(app.status, 'SUBMITTED');
      const dec = await approveRequest({ tenantId: aw.t.id, requestId: app.approvalRequestId!, ...who(aw.approver) });
      assert.equal(dec.status, 'APPROVED', `${k}:批准执行应发放:${JSON.stringify(dec)}`);
      assert.equal(await grantsOf(aw.rules[k].id), 1, `${k}:一笔 RewardGrant`);
      assert.equal((await appOf(aw.rules[k].id, p1.id)).status, 'APPROVED');
    }
    assert.ok(new Date(aw.windows.EDGE.endsAt) < now, '夹具自检:EDGE 此刻已过截止(按「此刻」判就会拒 —— 这里放行证明口径是「那一期」)');
    ok('申请制 · 窗口内 + 截止恰为那一期终点:申请 → 提交 → 批准 → 发放 5000(口径 = 被申请的那一期,截止那一毫秒算期内)');

    // ⑦-b 窗口外 / 开始前:玩家申请被拒,且不落申请单
    for (const [k, text] of [['OUT', '活动已结束,不能再申请'], ['PRE', '活动尚未开始,不能申请']] as const) {
      const msg = await refusal(() => applySelf({ tenantId: aw.t.id, userId: p1.id, ruleId: aw.rules[k].id }));
      assert.equal(msg, text, `${k}:玩家申请应被拒并给玩家文案`);
      assert.equal(await prisma.promoApplication.count({ where: { tenantId: aw.t.id, ruleId: aw.rules[k].id } }), 0, `${k}:被拒的申请不许落单`);
    }
    ok('申请制 · 窗口外 / 开始前:玩家申请被拒(「活动已结束,不能再申请」/「活动尚未开始,不能申请」),零申请单');

    // ⑦-c 存量在途(修复前已建的单):提交审批被拒、申请单仍 PENDING;已提交的执行失败、零发放、原因写回两处
    const periodKey = aw.y.key;
    const opText = {
      OUT: `活动已于 ${dayOf(aw.windows.OUT.endsAt)} 结束,这一期(${periodKey.slice(2)})不在活动时间内,不发放`,
      PRE: `活动于 ${dayOf(aw.windows.PRE.startsAt)} 开始,这一期(${periodKey.slice(2)})在活动开始之前,不在活动时间内,不发放`,
    };
    for (const k of ['OUT', 'PRE'] as const) {
      // PENDING 存量:提交审批被拒
      const pend = await ensureApplication({
        tenantId: aw.t.id, rule: aw.rules[k], userId: p2.id, origin: 'PLAYER',
        sourceRef: `${periodKey}:${p2.id}`, periodKey, amountCents: 5_000n, basisCents: 50_000n,
      });
      const subMsg = await refusal(() => submitApplicationApproval({ tenantId: aw.t.id, applicationId: pend.id, ...who(aw.submitter) }));
      assert.equal(subMsg, opText[k], `${k}:提交审批应被拒并给运营文案`);
      assert.equal((await appOf(aw.rules[k].id, p2.id)).status, 'PENDING', `${k}:提交被拒后申请单仍 PENDING`);
      assert.equal(await prisma.approvalRequest.count({ where: { tenantId: aw.t.id, targetId: pend.id } }), 0, `${k}:没有送进审批闸`);

      // SUBMITTED 存量(修复前已提交的单:照修复前的 submitApplicationApproval 那两步落库)→ 批准 → 执行失败
      const sub = await ensureApplication({
        tenantId: aw.t.id, rule: aw.rules[k], userId: p1.id, origin: 'PLAYER',
        sourceRef: `${periodKey}:${p1.id}`, periodKey, amountCents: 5_000n, basisCents: 50_000n,
      });
      const req = await requireApproval({
        tenantId: aw.t.id, actionKey: 'promo.applicationApprove', targetId: sub.id, targetFingerprint: aw.rules[k].contentHash,
        payload: { applicationId: sub.id, ruleName: `申请制-${k}`, username: p1.username, periodKey, amountCents: '5000' },
        ...who(aw.submitter),
      });
      assert.ok(req, '前置:审批闸受理');
      await prisma.promoApplication.updateMany({ where: { id: sub.id, status: 'PENDING' }, data: { status: 'SUBMITTED', approvalRequestId: req!.id } });
      const dec = await approveRequest({ tenantId: aw.t.id, requestId: req!.id, ...who(aw.approver) });
      assert.equal(dec.status, 'FAILED', `${k}:审批执行应失败:${JSON.stringify(dec)}`);
      assert.equal((dec as { failReason?: string }).failReason, opText[k], `${k}:审批单失败原因应为运营文案`);
      const app = await appOf(aw.rules[k].id, p1.id);
      assert.equal(app.status, 'FAILED', `${k}:申请单落 FAILED`);
      assert.equal(app.failReason, opText[k], `${k}:申请单失败原因 = 运营文案`);
      const ar = await prisma.approvalRequest.findFirstOrThrow({ where: { tenantId: aw.t.id, id: req!.id } });
      assert.equal(ar.status, 'FAILED');
      assert.equal(await grantsOf(aw.rules[k].id), 0, `${k}:零 RewardGrant`);
    }
    // 资金:整租户只有 IN / EDGE 两笔 5000,分录相抵;p2 一分没拿
    const sum = await prisma.posting.aggregate({ where: { journalEntry: { tenantId: aw.t.id } }, _sum: { amount: true } });
    assert.equal(sum._sum.amount ?? 0n, 0n, '分录借贷相抵');
    const bal = async (userId: string) => (await prisma.account.findFirst({ where: { tenantId: aw.t.id, type: 'USER', userId, currency: 'USD' } }))?.balance ?? 0n;
    assert.equal(await bal(p1.id), 10_000n, 'p1 只拿到窗口内两笔(IN + EDGE)');
    assert.equal(await bal(p2.id), 0n, 'p2 零入账');
    ok('申请制 · 存量在途:窗口外 / 开始前提交审批被拒(单仍 PENDING、零审批单);已提交的执行失败(申请单 + 审批单 FAILED、原因 = 运营文案、零发放、分录相抵)');

    // ⑦-d 对拍:同一租户跑定时结算 —— 它对 OUT / PRE 整条跳过、对 IN / EDGE 照常(代建申请单),与申请这条路结论一致
    const before = await prisma.promoApplication.count({ where: { tenantId: aw.t.id, origin: 'SYSTEM' } });
    assert.equal(before, 0, '前置:还没有系统代建的单');
    const sw = emptySweepExecSummary();
    await runSweepExecutorForTenant(aw.t.id, now, sw);
    const sysOf = (ruleId: string) => prisma.promoApplication.count({ where: { tenantId: aw.t.id, ruleId, origin: 'SYSTEM' } });
    assert.equal(await sysOf(aw.rules.OUT.id), 0, '定时结算对窗口外那条不代建');
    assert.equal(await sysOf(aw.rules.PRE.id), 0, '定时结算对开始前那条不代建');
    assert.ok((await sysOf(aw.rules.IN.id)) >= 1, `定时结算对窗口内那条照常代建:${JSON.stringify(sw)}`);
    assert.ok((await sysOf(aw.rules.EDGE.id)) >= 1, `定时结算对截止 = 那一期终点那条照常代建(与申请这条路同一句):${JSON.stringify(sw)}`);
    assert.equal(sw.granted, 0, '要审核的规则定时结算不直接发钱');
    ok('申请制 · 对拍:定时结算与申请这条路对四条规则的结论一致(IN / EDGE 在窗口内,OUT / PRE 不在)');

    await x21Section(now);

    console.log(`\n✅ L3 SWEEP 发放执行器 E2E 通过(${passed} 组断言)\n`);
  } finally {
    // 收尾挂在「跑完」上,断言失败也走这里:①–⑥ 逐个清,⑦ / ⑧ 按租户整删,然后**两批一起**回查
    // (原来只回查 ⑦ / ⑧,①–⑥ 漏删的行看不见)。
    for (const id of created) await cleanup(id);
    await purgeTenants(appTenants);
    const all = [...created, ...appTenants];
    const left = (await countTenantRows(all)).filter((r) => r.count > 0);
    const tenantsLeft = await prisma.tenant.count({ where: { id: { in: all } } });
    console.log(`  夹具清理回查(${all.length} 个租户):残留表 ${left.length} 张 · 租户行 ${tenantsLeft}`);
    if (left.length > 0 || tenantsLeft > 0) throw new Error(`夹具残留:${JSON.stringify(left)} · 租户行 ${tenantsLeft}`);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
