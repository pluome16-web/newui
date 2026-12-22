// 玩家侧读侧解析器 E2E(2c C6)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-player.ts
//
// 读侧的失效方式不是资损,是**误导**:玩家看到的活动与实际会发钱的活动漂移。
//   · 未切换租户读了 PromoRule → 空页面(活动"消失")
//   · 已切换租户读了 Campaign  → 展示被冻结的活动,充值后按规则发,金额对不上展示
//   · 首页角标与列表判定不一致 → 角标 3 个点进去 1 个
//   · 返现估算与 sweep 用不同公式 → 展示 $32 结算 $28,玩家投诉
// 所以核心断言全是**一致性**:同租户翻开关前后、列表与角标之间、估算与 sweep 公式之间。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import type { Prisma } from '@prisma/client';
import { contentHashOf, amountFor, parseRuleSpec } from '../src/lib/promoRules';
import { selfApplyQuote } from '../src/lib/promoApplications';
import { listPlayerPromotions, countPlayerPromotions, promoRuleNamesForGrants, type PlayerPromotion } from '../src/lib/promoPlayer';
import { windowFromDays } from '../src/lib/promoWindowDays';
import { runSweepExecutorForTenant, emptySweepExecSummary } from '../src/lib/promoSweepExecutor';
import { createPromoRule } from '../src/lib/promoRuleAdmin';
import { CONDITION_FIELD_META } from '../src/lib/specFieldMeta';
import { purgeTenants, countTenantRows } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

const DEPOSIT_SPEC = {
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 1 } },
  budgetRef: { kind: 'rule', mode: 'strict' },
};
const SWEEP_SPEC = {
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '5000' }, params: {} }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
};

async function cleanup(tenantId: string) {
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.campaign.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

// ── ⑩ X21b · 「预计返现」按真实结算期算,不发的那一期不报数 ─────────────────────────────────
// 对拍:同一条活动、同一个玩家,逐日走完整个生命周期,**页面报不报数 ⇔ 那一期结算发不发**;
// 报数那几期,期末最后一毫秒的预计金额 = 下一期第一刻结算的实发金额。
//
// ⚠️ 时间线**整体放在真实今天的同一侧**(这里全在过去):发放按真实时钟入账(`createdAt = now()`),
// 时间线若跨过真实今天,净亏口径会把刚发的奖金扣掉,造成假不一致(X21 验收踩过)。放过去而不放将来 ——
// 将来的日期总有一天会变成今天。
// 应发期数由人手列,不经被测函数推导(2025-12-01 = 周一)。
const DAY = 86_400_000;
const parityTenants: string[] = [];
const midnight = (day: string, tz: number) => Date.parse(`${day}T00:00:00.000Z`) - tz * 60_000;
const daysFrom = (first: string, n: number) =>
  Array.from({ length: n }, (_, i) => new Date(Date.parse(`${first}T00:00:00.000Z`) + i * DAY).toISOString().slice(0, 10));

const NOTE_END = '活动会在本期结束前截止,本期不参与结算。';
const NOTE_SHORT = '活动时间不足一个完整结算周期,本期不参与结算。';
const noteFrom = (day: string) => `本期在活动开始前就已起算,不参与结算;从 ${day} 起累计。`;

type Period = 'DAILY' | 'WEEKLY' | 'MONTHLY';
/** `notes`:人手列的「这一天页面该说哪一句」抽样(租户墙钟日期 → 整句;null = 照常报数、没有那句话)。 */
const PARITY_CASES: ReadonlyArray<{ name: string; period: Period; start: string; end: string; paid: string[]; notes: Record<string, string | null> }> = [
  { name: '日 12/10–12/31', period: 'DAILY', start: '2025-12-10', end: '2025-12-31', paid: daysFrom('2025-12-10', 22).map((d) => `D:${d}`), notes: { '2025-12-10': null, '2025-12-31': null } },
  { name: '日 只一天 12/15', period: 'DAILY', start: '2025-12-15', end: '2025-12-15', paid: ['D:2025-12-15'], notes: { '2025-12-15': null } },
  { name: '周 周三 12/10–周三 12/31', period: 'WEEKLY', start: '2025-12-10', end: '2025-12-31', paid: ['W:2025-12-15~2025-12-21', 'W:2025-12-22~2025-12-28'],
    notes: { '2025-12-10': noteFrom('2025/12/15'), '2025-12-14': noteFrom('2025/12/15'), '2025-12-15': null, '2025-12-28': null, '2025-12-29': NOTE_END, '2025-12-31': NOTE_END } },
  { name: '周 周一 12/08–周日 12/28', period: 'WEEKLY', start: '2025-12-08', end: '2025-12-28', paid: ['W:2025-12-08~2025-12-14', 'W:2025-12-15~2025-12-21', 'W:2025-12-22~2025-12-28'], notes: { '2025-12-08': null, '2025-12-28': null } },
  { name: '周 周二 12/16–周五 12/26(不足一整周)', period: 'WEEKLY', start: '2025-12-16', end: '2025-12-26', paid: [], notes: { '2025-12-16': NOTE_SHORT, '2025-12-21': NOTE_SHORT, '2025-12-22': NOTE_END } },
  { name: '周 周二 12/16–周四 12/18(两头都在同一周)', period: 'WEEKLY', start: '2025-12-16', end: '2025-12-18', paid: [], notes: { '2025-12-16': NOTE_SHORT, '2025-12-18': NOTE_SHORT } },
  { name: '月 12/10–2/20', period: 'MONTHLY', start: '2025-12-10', end: '2026-02-20', paid: ['M:2026-01'],
    notes: { '2025-12-10': noteFrom('2026/01/01'), '2025-12-31': noteFrom('2026/01/01'), '2026-01-01': null, '2026-01-31': null, '2026-02-01': NOTE_END } },
  { name: '月 1/01–1/31', period: 'MONTHLY', start: '2026-01-01', end: '2026-01-31', paid: ['M:2026-01'], notes: { '2026-01-01': null, '2026-01-31': null } },
  { name: '月 12/10–1/20(不足一整月)', period: 'MONTHLY', start: '2025-12-10', end: '2026-01-20', paid: [], notes: { '2025-12-31': NOTE_SHORT, '2026-01-01': NOTE_END } },
];

/** 这一天属于哪一期(人手写的日历算术,不经 `cashbackPeriods`)。 */
function keyOfDay(period: Period, day: string): string {
  if (period === 'DAILY') return `D:${day}`;
  if (period === 'MONTHLY') return `M:${day.slice(0, 7)}`;
  const at = Date.parse(`${day}T00:00:00.000Z`);
  const monday = at - ((new Date(at).getUTCDay() + 6) % 7) * DAY;
  return `W:${new Date(monday).toISOString().slice(0, 10)}~${new Date(monday + 6 * DAY).toISOString().slice(0, 10)}`;
}

const cashbackSpec = (period: Period, window: { startsAt: string | null; endsAt: string | null }, extra: { optIn?: boolean; minBasisCents?: string; fixedCents?: string } = {}) => ({
  trigger: { kind: 'sweep', population: 'netLoss', period, ...(extra.minBasisCents ? { minBasisCents: extra.minBasisCents } : {}) }, window, conditions: [],
  actions: [{ type: 'creditCash', amount: extra.fixedCents ? { kind: 'fixed', amountCents: extra.fixedCents } : { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '100000000' }, params: {} }],
  limits: {}, budgetRef: { kind: 'rule', mode: 'strict' }, ...(extra.optIn ? { optIn: {} } : {}),
});

async function parityTenant(tz: number, tag: string) {
  const t = await prisma.tenant.create({ data: { slug: `pp-x21b-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'X21b', config: { timezone: tz } } });
  parityTenants.push(t.id);
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `x21b-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
  return { t, u };
}
async function parityRule(tenantId: string, name: string, spec: ReturnType<typeof cashbackSpec>) {
  const r = await prisma.promoRule.create({
    data: {
      tenantId, spec, triggerKind: 'SWEEP', version: 1, contentHash: contentHashOf(spec), source: 'OPERATOR',
      status: 'ACTIVE', priority: 100, minEventVersion: 1, displayName: name, visible: true,
    },
  });
  await prisma.rewardBudget.create({ data: { tenantId, scopeKey: `promo:${r.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n } });
  return r;
}
const lossRow = (tenantId: string, userId: string, cents: bigint, at: number, nonce: number) => ({
  tenantId, userId, game: 'dice', currency: 'USD', betAmount: cents, payoutAmount: 0n,
  serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce, result: {}, createdAt: new Date(at),
});

async function lifecycleParity(tz: number): Promise<{ bad: string[]; shown: number; hidden: number; amounts: number }> {
  const { t, u } = await parityTenant(tz, 'life');
  const days = daysFrom('2025-11-20', 106); // 2025-11-20 → 2026-03-05
  assert.ok(midnight(days[days.length - 1], tz) + 2 * DAY < Date.now(), '夹具自检:时间线必须整体早于真实今天(见上方说明)');
  // 每天期初那一毫秒、期末倒数第二毫秒各亏一笔,金额逐天不同(取错几天、取错边界,数都会变)。
  await prisma.gameRound.createMany({
    data: days.flatMap((d, i) => [0, DAY - 2].map((off, j) =>
      lossRow(t.id, u.id, BigInt(1_000 + i * 10 + j * 100_000), midnight(d, tz) + off, i * 2 + j))),
  });
  const rules = [];
  for (const c of PARITY_CASES) {
    const spec = cashbackSpec(c.period, windowFromDays({ startDay: c.start, endDay: c.end }, tz));
    rules.push({ c, id: (await parityRule(t.id, c.name, spec)).id });
  }

  const bad: string[] = [];
  // 每条活动、每一期:页面在期内各时刻是否报数 / 期末那一刻报的金额
  const seen = new Map<string, { reported: Set<boolean>; last: string | null }>();
  for (const d of days) {
    const at0 = midnight(d, tz);
    // 下一期第一刻(= 今天 00:00:00.000)结算,跑两遍:幂等
    for (let i = 0; i < 2; i++) await runSweepExecutorForTenant(t.id, new Date(at0), emptySweepExecSummary());
    for (const [label, at] of [['期初', at0], ['正午', at0 + DAY / 2], ['期末', at0 + DAY - 1]] as const) {
      const [mine, guest] = await Promise.all([
        listPlayerPromotions(t.id, u.id, new Date(at)), listPlayerPromotions(t.id, null, new Date(at)),
      ]);
      for (const { c, id } of rules) {
        const card: PlayerPromotion | undefined = mine.find((p) => p.id === id);
        const guestCard = guest.find((p) => p.id === id);
        const where = `tz=${tz} | ${c.name} | ${d} ${label}`;
        const k = `${id}|${keyOfDay(c.period, d)}`;
        const s = seen.get(k) ?? { reported: new Set<boolean>(), last: null };
        s.reported.add(card?.progress != null);
        s.last = card?.progress?.estimatedCents ?? null;
        seen.set(k, s);
        // 卡在跑:报数与那句说明恰好二选一(不许两样都有,也不许两样都没有)
        if (card?.state === 'running' && (card.progress != null) === (card.stateNote != null)) {
          bad.push(`${where}:报数=${card.progress != null} 说明=${card.stateNote}(两者应恰有其一)`);
        }
        if (guestCard?.progress != null) bad.push(`${where}:没登录却有个人进度`);
        if ((guestCard?.stateNote ?? null) !== (card?.stateNote ?? null)) bad.push(`${where}:没登录看到的说明与登录后不同:${guestCard?.stateNote} / ${card?.stateNote}`);
        if (d in c.notes && (card === undefined || card.stateNote !== c.notes[d])) {
          bad.push(`${where}:说明应为「${c.notes[d]}」,实得「${card === undefined ? '(没有这张卡)' : card.stateNote}」`);
        }
      }
    }
  }

  let shown = 0; let hidden = 0; let amounts = 0;
  const verdictBad: string[] = []; // 「报不报 ⇔ 发不发」与金额这一组,明细排在最前
  for (const { c, id } of rules) {
    const grants = await prisma.rewardGrant.findMany({ where: { tenantId: t.id, ruleId: id }, select: { idempotencyKey: true, amountCents: true } });
    const paid = new Map(grants.map((g) => [/[DWM]:[0-9~-]+/.exec(g.idempotencyKey)?.[0] ?? g.idempotencyKey, g.amountCents]));
    if ([...paid.keys()].sort().join() !== [...c.paid].sort().join()) verdictBad.push(`tz=${tz} | ${c.name}:实发的期与人手列的不同:实 ${[...paid.keys()].sort().join()} / 应 ${c.paid.join()}`);
    // 时间线最后一天所在的那一期还没结算,不比
    const open = keyOfDay(c.period, days[days.length - 1]);
    for (const key of new Set(days.map((d) => keyOfDay(c.period, d)))) {
      if (key === open) continue;
      const s = seen.get(`${id}|${key}`)!;
      const amount = paid.get(key);
      if (amount === undefined) {
        hidden += 1;
        if (s.reported.has(true)) verdictBad.push(`tz=${tz} | ${c.name} | ${key}:这一期不发,页面却报了预计返现`);
      } else {
        shown += 1;
        if (s.reported.has(false)) verdictBad.push(`tz=${tz} | ${c.name} | ${key}:这一期会发 ${amount},页面有时没报数`);
        if (s.last === amount.toString()) amounts += 1;
        else verdictBad.push(`tz=${tz} | ${c.name} | ${key}:期末最后一刻预计 ${s.last} ≠ 实发 ${amount}`);
      }
    }
  }
  return { bad: [...verdictBad, ...bad], shown, hidden, amounts };
}

/** 验收原例(REVIEW-X21 B-1):周二开始的周返现、已亏 $1,000。 */
async function reviewCaseReplay(): Promise<string[]> {
  const tz = 480;
  const { t, u } = await parityTenant(tz, 'b1');
  const rule = await parityRule(t.id, '周返现(周二起)', cashbackSpec('WEEKLY', windowFromDays({ startDay: '2026-01-06', endDay: null }, tz)));
  await prisma.gameRound.create({ data: lossRow(t.id, u.id, 100_000n, midnight('2026-01-07', tz) + DAY / 2, 1) });
  const cardAt = async (at: number) => (await listPlayerPromotions(t.id, u.id, new Date(at))).find((p) => p.id === rule.id)!;
  const bad: string[] = [];
  const thu = await cardAt(midnight('2026-01-08', tz) + DAY / 2);
  if (thu.progress !== null) bad.push(`第一周(不发)仍报「预计返现 ${thu.progress.estimatedCents} 分」`);
  if (thu.stateNote !== noteFrom('2026/01/12')) bad.push(`第一周的说明不对:${thu.stateNote}`);
  const monday = midnight('2026-01-12', tz);
  const sum = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, new Date(monday), sum);
  if (sum.granted !== 0 || sum.outsideWindow !== 1) bad.push(`夹具自检:第一周应不发(granted=${sum.granted} outsideWindow=${sum.outsideWindow})`);
  const mon = await cardAt(monday + 3_600_000);
  if (mon.progress?.basisCents !== '0' || mon.progress?.estimatedCents !== '0') bad.push(`首个会发的那周的周一、没有新亏损,应报 0 / 0,实得 ${mon.progress?.basisCents} / ${mon.progress?.estimatedCents}`);
  if (mon.stateNote !== null) bad.push(`首个会发的那周不该有说明:${mon.stateNote}`);
  return bad;
}

// ── D-748:期中报名 / 参与门槛 / 固定金额,同一套对拍 ─────────────────────────────────────────────────
// 判据:**报的预计金额 > 0 ⇔ 那一期结算会发**(除 1/20 那笔赢钱外只有亏损,每一期的基数一旦为正就不会再回到 0 或门槛以下,所以期内任一时刻都成立)。
// 每周亏损是人手定的(2025-12-01 = 周一),让「恰好等于门槛」「差一分」各占一周:
//   12/01 周 30000 · 12/08 周 100000(最后一分落在周日倒数第二毫秒)· 12/15 周 99999 · 12/22 周 250000 · 12/29 周 0
//   · 1/05 周 500000 · 1/12 周 0 · 1/19 周 −4900(只有一笔赢钱)。12 月合计 479999,1 月合计 495100。
const D748_LOSSES: ReadonlyArray<[string, number, bigint]> = [
  ['2025-12-03', DAY / 4, 30_000n],
  ['2025-12-08', 0, 40_000n], ['2025-12-10', DAY / 4, 59_999n], ['2025-12-14', DAY - 2, 1n],
  ['2025-12-16', DAY / 4, 99_999n], ['2025-12-24', DAY / 4, 250_000n], ['2026-01-06', DAY / 4, 500_000n], ['2026-01-20', DAY / 4, -4_900n],
];
const LATE_LAST = '你在本期开始后才参与,活动截止前没有下一个完整周期,不参与结算。';
const lateFrom = (day: string) => `你在本期开始后才参与,本期不参与结算;从 ${day} 起累计。`;
const noteMin = (usd: string) => `本期净亏满 ${usd} 才参与结算。`;
/** `enroll`:[租户墙钟日期, 当天第几毫秒](省略 = 不要求报名);`notes` 键:`日期 期初|正午|期末`。 */
const D748_CASES: ReadonlyArray<{ name: string; period: Period; start?: string; end?: string; enroll?: [string, number]; min?: string; fixed?: string; paid: string[]; notes: Record<string, string | null> }> = [
  { name: '周 · 周三正午报名', period: 'WEEKLY', enroll: ['2025-12-10', DAY / 2], paid: ['W:2025-12-15~2025-12-21', 'W:2025-12-22~2025-12-28', 'W:2026-01-05~2026-01-11'],
    notes: { '2025-12-10 期初': null, '2025-12-10 正午': lateFrom('2025/12/15'), '2025-12-14 期末': lateFrom('2025/12/15'), '2025-12-15 期初': null } },
  { name: '周 · 周一零点整报名(反方向)', period: 'WEEKLY', enroll: ['2025-12-08', 0], paid: ['W:2025-12-08~2025-12-14', 'W:2025-12-15~2025-12-21', 'W:2025-12-22~2025-12-28', 'W:2026-01-05~2026-01-11'],
    notes: { '2025-12-08 期初': null, '2025-12-14 期末': null } },
  { name: '周 · 周一零点过 1 毫秒报名', period: 'WEEKLY', enroll: ['2025-12-08', 1], paid: ['W:2025-12-15~2025-12-21', 'W:2025-12-22~2025-12-28', 'W:2026-01-05~2026-01-11'],
    notes: { '2025-12-08 正午': lateFrom('2025/12/15') } },
  { name: '周 · 期中报名且活动 12/18 截止', period: 'WEEKLY', end: '2025-12-18', enroll: ['2025-12-10', DAY / 2], paid: [],
    notes: { '2025-12-10 正午': LATE_LAST, '2025-12-14 期末': LATE_LAST, '2025-12-15 期初': NOTE_END } },
  { name: '周 · 活动周二开始、周三报名', period: 'WEEKLY', start: '2025-12-09', enroll: ['2025-12-10', DAY / 2], paid: ['W:2025-12-15~2025-12-21', 'W:2025-12-22~2025-12-28', 'W:2026-01-05~2026-01-11'],
    notes: { '2025-12-10 正午': noteFrom('2025/12/15'), '2025-12-15 期初': null } },
  { name: '日 · 当天正午报名', period: 'DAILY', enroll: ['2025-12-10', DAY / 2], paid: ['D:2025-12-16', 'D:2025-12-24', 'D:2026-01-06'],
    notes: { '2025-12-10 正午': lateFrom('2025/12/11'), '2025-12-11 期初': null } },
  { name: '日 · 当天零点整报名(反方向)', period: 'DAILY', enroll: ['2025-12-10', 0], paid: ['D:2025-12-10', 'D:2025-12-16', 'D:2025-12-24', 'D:2026-01-06'], notes: { '2025-12-10 期末': null } },
  { name: '月 · 月中报名', period: 'MONTHLY', enroll: ['2025-12-10', DAY / 2], paid: ['M:2026-01'], notes: { '2025-12-31 期末': lateFrom('2026/01/01'), '2026-01-01 期初': null } },
  { name: '月 · 1 日零点整报名(反方向)', period: 'MONTHLY', enroll: ['2025-12-01', 0], paid: ['M:2025-12', 'M:2026-01'], notes: { '2025-12-31 期末': null } },
  { name: '周 · 门槛 $1,000(含恰好等于、差一分)', period: 'WEEKLY', min: '100000', paid: ['W:2025-12-08~2025-12-14', 'W:2025-12-22~2025-12-28', 'W:2026-01-05~2026-01-11'],
    notes: { '2025-12-14 正午': noteMin('$1,000.00'), '2025-12-14 期末': null, '2025-12-15 期初': noteMin('$1,000.00'), '2025-12-21 期末': noteMin('$1,000.00'), '2025-12-24 期末': null, '2026-01-04 期末': noteMin('$1,000.00') } },
  { name: '日 · 门槛 $400(12/08 恰好等于)', period: 'DAILY', min: '40000', paid: ['D:2025-12-08', 'D:2025-12-10', 'D:2025-12-16', 'D:2025-12-24', 'D:2026-01-06'],
    notes: { '2025-12-03 期末': noteMin('$400.00'), '2025-12-08 期初': noteMin('$400.00'), '2025-12-08 期末': null, '2025-12-14 期末': noteMin('$400.00') } },
  { name: '月 · 门槛恰好等于 12 月合计(反方向)', period: 'MONTHLY', min: '479999', paid: ['M:2025-12', 'M:2026-01'], notes: { '2025-12-31 期末': null } },
  { name: '月 · 门槛比 12 月合计多一分', period: 'MONTHLY', min: '480000', paid: ['M:2026-01'], notes: { '2025-12-31 期末': noteMin('$4,800.00') } },
  { name: '周 · 期中报名 + 门槛', period: 'WEEKLY', enroll: ['2025-12-10', DAY / 2], min: '100000', paid: ['W:2025-12-22~2025-12-28', 'W:2026-01-05~2026-01-11'],
    notes: { '2025-12-14 期末': lateFrom('2025/12/15'), '2025-12-21 期末': noteMin('$1,000.00'), '2025-12-24 期末': null } },
  { name: '日 · 固定 $5(没亏 / 赢钱那天不发;12/14 只亏 1 分照发)', period: 'DAILY', fixed: '500', paid: ['D:2025-12-03', 'D:2025-12-08', 'D:2025-12-10', 'D:2025-12-14', 'D:2025-12-16', 'D:2025-12-24', 'D:2026-01-06'],
    notes: { '2025-12-02 期末': null, '2025-12-14 期末': null, '2026-01-20 期末': null } },
  { name: '周 · 固定 $5', period: 'WEEKLY', fixed: '500', paid: ['W:2025-12-01~2025-12-07', 'W:2025-12-08~2025-12-14', 'W:2025-12-15~2025-12-21', 'W:2025-12-22~2025-12-28', 'W:2026-01-05~2026-01-11'],
    notes: { '2025-12-29 期末': null, '2026-01-20 期末': null } },
  { name: '日 · 固定 $5 + 门槛 $400', period: 'DAILY', fixed: '500', min: '40000', paid: ['D:2025-12-08', 'D:2025-12-10', 'D:2025-12-16', 'D:2025-12-24', 'D:2026-01-06'],
    notes: { '2025-12-02 期末': noteMin('$400.00'), '2025-12-03 期末': noteMin('$400.00'), '2025-12-08 期末': null } },
];

async function eligibilityParity(tz: number): Promise<{ bad: string[]; paid: number; unpaid: number }> {
  const { t, u } = await parityTenant(tz, 'elig');
  const days = daysFrom('2025-12-01', 63); // → 2026-02-01(周日):月结的 1 月在这天期初结
  assert.ok(midnight(days[days.length - 1], tz) + 2 * DAY < Date.now(), '夹具自检:时间线必须整体早于真实今天');
  await prisma.gameRound.createMany({ data: D748_LOSSES.map(([d, off, cents], i) => (cents > 0n
    ? lossRow(t.id, u.id, cents, midnight(d, tz) + off, i)
    : { ...lossRow(t.id, u.id, 100n, midnight(d, tz) + off, i), payoutAmount: 100n - cents })) });
  const rules: Array<{ c: (typeof D748_CASES)[number]; id: string; enrolled: boolean }> = [];
  for (const c of D748_CASES) {
    const spec = cashbackSpec(c.period, windowFromDays({ startDay: c.start ?? null, endDay: c.end ?? null }, tz), { optIn: c.enroll !== undefined, minBasisCents: c.min, fixedCents: c.fixed });
    rules.push({ c, id: (await parityRule(t.id, c.name, spec)).id, enrolled: false });
  }
  const bad: string[] = [];
  const seen = new Map<string, { positive: string | null; last: string | null }>();
  for (const d of days) {
    const at0 = midnight(d, tz);
    for (let i = 0; i < 2; i++) await runSweepExecutorForTenant(t.id, new Date(at0), emptySweepExecSummary());
    for (const [label, at] of [['期初', at0], ['正午', at0 + DAY / 2], ['期末', at0 + DAY - 1]] as const) {
      // 报名行按时间线到点才写(先写的话,报名前那几天的页面看到的就是未来的事)
      for (const r of rules) {
        if (r.enrolled || !r.c.enroll) continue;
        const enrolledAt = midnight(r.c.enroll[0], tz) + r.c.enroll[1];
        if (enrolledAt > at) continue;
        await prisma.promoEnrollment.create({ data: { tenantId: t.id, ruleId: r.id, userId: u.id, enrolledAt: new Date(enrolledAt) } });
        r.enrolled = true;
      }
      const [mine, guest] = await Promise.all([listPlayerPromotions(t.id, u.id, new Date(at)), listPlayerPromotions(t.id, null, new Date(at))]);
      for (const { c, id, enrolled } of rules) {
        const card = mine.find((p) => p.id === id);
        const guestCard = guest.find((p) => p.id === id);
        const where = `tz=${tz} | ${c.name} | ${d} ${label}`;
        const k = `${id}|${keyOfDay(c.period, d)}`;
        const s = seen.get(k) ?? { positive: null, last: null };
        const est = card?.progress?.estimatedCents ?? null;
        if (est !== null && BigInt(est) > 0n) s.positive ??= `${label} ${d} 报 ${est}`;
        s.last = est;
        seen.set(k, s);
        const note = card?.stateNote ?? null;
        if (c.enroll && !enrolled && card && card.state !== 'outside' && (card.state !== 'enrollable' || card.progress != null || note != null)) bad.push(`${where}:还没报名,却是 ${card.state} / 报数=${card.progress != null} / 说明=${note}`);
        if (card?.state === 'running') {
          // 门槛那句只跟「有累计、预计 0」一起出现;其余说明一律不带数
          const isMin = note?.startsWith('本期净亏满') ?? false;
          if (isMin ? est !== '0' : (card.progress != null) === (note != null)) bad.push(`${where}:预计=${est} 与说明=${note} 对不上`);
        }
        // 个人的两句不许漏给没登录的人
        if (guestCard?.progress != null || /你在本期|净亏满/.test(guestCard?.stateNote ?? '')) bad.push(`${where}:没登录却看到个人状态:${guestCard?.stateNote}`);
        const key = `${d} ${label}`;
        if (key in c.notes && (card === undefined || note !== c.notes[key])) bad.push(`${where}:说明应为「${c.notes[key]}」,实得「${card === undefined ? '(没有这张卡)' : note}」`);
      }
    }
  }
  let paidN = 0; let unpaid = 0;
  const verdictBad: string[] = [];
  for (const { c, id } of rules) {
    const grants = await prisma.rewardGrant.findMany({ where: { tenantId: t.id, ruleId: id }, select: { idempotencyKey: true, amountCents: true } });
    const paid = new Map(grants.map((g) => [/[DWM]:[0-9~-]+/.exec(g.idempotencyKey)?.[0] ?? g.idempotencyKey, g.amountCents]));
    if ([...paid.keys()].sort().join() !== [...c.paid].sort().join()) verdictBad.push(`tz=${tz} | ${c.name}:实发的期与人手列的不同:实 ${[...paid.keys()].sort().join()} / 应 ${c.paid.join()}`);
    const open = keyOfDay(c.period, days[days.length - 1]);
    for (const key of new Set(days.map((d) => keyOfDay(c.period, d)))) {
      if (key === open) continue; // 时间线最后一天所在的那一期还没结算
      const s = seen.get(`${id}|${key}`)!;
      const amount = paid.get(key);
      if (amount === undefined) {
        unpaid += 1;
        if (s.positive !== null) verdictBad.push(`tz=${tz} | ${c.name} | ${key}:这一期不发,页面却报了预计返现(${s.positive})`);
      } else {
        paidN += 1;
        if (s.last !== amount.toString()) verdictBad.push(`tz=${tz} | ${c.name} | ${key}:期末最后一刻预计 ${s.last} ≠ 实发 ${amount}`);
      }
    }
  }
  return { bad: [...verdictBad, ...bad], paid: paidN, unpaid };
}

async function d748Section() {
  const bad: string[] = [];
  let paid = 0; let unpaid = 0;
  for (const tz of [480, 0]) {
    const r = await eligibilityParity(tz);
    bad.push(...r.bad); paid += r.paid; unpaid += r.unpaid;
  }
  console.log(`    对拍(报名 / 门槛 / 固定金额):会发的期 ${paid} · 不发的期 ${unpaid} · 不一致 ${bad.length}`);
  for (const b of bad.slice(0, 60)) console.log(`    ✗ ${b}`);
  assert.equal(bad.length, 0, `报名 / 门槛 / 固定金额对拍不一致 ${bad.length} 处(明细见上)`);
  assert.equal(paid, 2 * D748_CASES.reduce((n, c) => n + c.paid.length, 0), '会发的期数与人手列的不同');
  assert.ok(unpaid >= 60, `不发的期太少,对拍没有区分度:${unpaid}`);
  ok(`D-748 · 对拍:预计金额 > 0 ⇔ 结算会发,期中报名 / 参与门槛 / 固定金额 × +480 / 0 共 ${paid + unpaid} 期 0 不一致(含期初整点报名、恰好等于门槛、固定金额只亏 1 分)`);
}

async function x21bSection() {
  const replay = await reviewCaseReplay();
  for (const b of replay) console.log(`    ✗ 原例 | ${b}`);
  const bad: string[] = [];
  let shown = 0; let hidden = 0; let amounts = 0;
  for (const tz of [480, 0]) {
    const r = await lifecycleParity(tz);
    bad.push(...r.bad); shown += r.shown; hidden += r.hidden; amounts += r.amounts;
  }
  console.log(`    对拍:会发的期 ${shown}(期末金额相等 ${amounts})· 不发的期 ${hidden} · 不一致 ${bad.length}`);
  for (const b of bad.slice(0, 40)) console.log(`    ✗ ${b}`);
  assert.deepEqual(replay, [], '验收原例重放不符');
  assert.equal(bad.length, 0, `页面报数与结算不一致 ${bad.length} 处(明细见上)`);
  // 区分度:两个方向都要有,不许靠「一律不报数」或「一律报数」过关。每时区:日 23 + 周 5 + 月 2 = 30 期会发。
  assert.equal(shown, 60, '会发的期数与人手列的不同');
  assert.ok(hidden >= 60, `不发的期太少,对拍没有区分度:${hidden}`);
  ok('X21b · 验收原例:周二开始的周返现,第一周不报数 + 说明从哪天起;首个会发的周一从 0 起算');
  ok(`X21b · 对拍:页面报不报数 ⇔ 结算发不发,日 / 周 / 月 × +480 / 0 共 ${shown + hidden} 期 0 不一致,${amounts} 期期末预计 = 实发`);
}

// ── X23 · 玩家条件(D-750 / D-752)──────────────────────────────────────────────────────────────────
// ① 可写明的条件:「预计金额 > 0 ⇔ 那一期结算会发」。每条活动自己一个租户(别的活动发的钱会改余额),
//    三个玩家:符合 / 恰好在边界 / 不符合;应不应发由人手列。夹具让条件在看页面到结算之间不变。
// ② 不透露的条件:符合与不符合的两个玩家,累计与动作完全相同 → 拿到的活动数据逐字节相同。
interface CondFacts { vip?: number; streak?: number; registeredAt?: number; balance?: bigint; wagering?: boolean; depositedAt?: number; loginAt?: number; withdrawals?: Array<[at: number, status: 'COMPLETED' | 'PENDING' | 'CANCELLED']> }
interface CondCase { field: string; op: string; value: unknown; users: Array<[label: string, facts: CondFacts, paid: boolean]> }

/** 注册时刻:让「看页面到结算」整段里注册天数满足 / 不满足不变。`s` = 期初,`e` = 期末(排他)。 */
const conditionCases = (s: number, e: number): CondCase[] => [
  { field: 'vipLevel', op: 'gte', value: 3, users: [['VIP 4', { vip: 4 }, true], ['恰好 VIP 3', { vip: 3 }, true], ['VIP 2', { vip: 2 }, false]] },
  { field: 'vipLevel', op: 'lte', value: 3, users: [['VIP 0', { vip: 0 }, true], ['恰好 VIP 3', { vip: 3 }, true], ['VIP 4', { vip: 4 }, false]] },
  { field: 'vipLevel', op: 'eq', value: 3, users: [['VIP 3', { vip: 3 }, true], ['VIP 4', { vip: 4 }, false], ['VIP 2', { vip: 2 }, false]] },
  { field: 'vipLevel', op: 'ne', value: 0, users: [['VIP 1', { vip: 1 }, true], ['VIP 5', { vip: 5 }, true], ['VIP 0', { vip: 0 }, false]] },
  { field: 'daysSinceRegister', op: 'gte', value: 30, users: [['注册很久', { registeredAt: s - 200 * DAY }, true], ['期初恰好满 30 天', { registeredAt: s - 30 * DAY }, true], ['期末才注册', { registeredAt: e - DAY }, false]] },
  { field: 'daysSinceRegister', op: 'lte', value: 40, users: [['期初注册', { registeredAt: s }, true], ['期末恰好第 40 天', { registeredAt: e - 40 * DAY }, true], ['期初已满 41 天', { registeredAt: s - 41 * DAY }, false]] },
  { field: 'checkinStreak', op: 'gte', value: 7, users: [['签到 9 天', { streak: 9 }, true], ['恰好 7 天', { streak: 7 }, true], ['6 天', { streak: 6 }, false]] },
  { field: 'balanceCents', op: 'lte', value: 500, users: [['没有账户行', {}, true], ['恰好 $5.00', { balance: 500n }, true], ['$5.01', { balance: 501n }, false]] },
  { field: 'balanceCents', op: 'gte', value: 500, users: [['$9.00', { balance: 900n }, true], ['恰好 $5.00', { balance: 500n }, true], ['$4.99', { balance: 499n }, false]] },
  { field: 'hasWithdrawnInWindow', op: 'eq', value: false, users: [['没提过', {}, true], ['上一期最后一毫秒提的 + 本期被驳回一笔', { withdrawals: [[s - 1, 'COMPLETED'], [s + 5, 'CANCELLED']] }, true], ['期初整点提的', { withdrawals: [[s, 'PENDING']] }, false]] },
  { field: 'hasWithdrawnInWindow', op: 'eq', value: true, users: [['期初整点提的', { withdrawals: [[s, 'COMPLETED']] }, true], ['没提过', {}, false], ['上一期最后一毫秒提的', { withdrawals: [[s - 1, 'COMPLETED']] }, false]] },
  { field: 'hasOpenWagering', op: 'eq', value: false, users: [['没有', {}, true], ['有一笔正在打码', { wagering: true }, false]] },
  { field: 'hasOpenWagering', op: 'eq', value: true, users: [['有一笔正在打码', { wagering: true }, true], ['没有', {}, false]] },
  { field: 'depositedEver', op: 'eq', value: true, users: [['充过', { depositedAt: s - 90 * DAY }, true], ['没充过', {}, false]] },
  { field: 'depositedEver', op: 'eq', value: false, users: [['没充过', {}, true], ['充过', { depositedAt: s - 90 * DAY }, false]] },
];
// 定时结算的批量取数不给「距上次充值 / 登录天数」→ 谁都不发。X23 时这两组在上表里钉着「页面跟着报 $0.00」;
// X24(D-754)起这种活动存不进去,改由 `sinceLastSection` 断言。
const sinceLastCases = (s: number): CondCase[] => [
  { field: 'daysSinceLastDeposit', op: 'gte', value: 15, users: [['充过、很久没充', { depositedAt: s - 90 * DAY }, false], ['没充过', {}, false]] },
  { field: 'daysSinceLastLogin', op: 'gte', value: 15, users: [['登录过、很久没来', { loginAt: s - 90 * DAY }, false], ['没登录过', {}, false]] },
];
const CONDITION_NOTE = '你目前不符合参与条件,见上方「参与条件」。';
const WITHHELD_LINE = '本活动只面向部分玩家,是否符合以实际发放为准。';

async function condUser(tenantId: string, name: string, f: CondFacts, extra: Record<string, unknown> = {}) {
  const u = await prisma.user.create({ data: {
    tenantId, username: `x23-${name}-${tenantId.slice(-6)}`, passwordHash: 'x'.repeat(60), vipLevel: f.vip ?? 0, checkinStreak: f.streak ?? 0,
    createdAt: new Date(f.registeredAt ?? Date.parse('2025-01-01T00:00:00.000Z')), ...extra,
  } });
  if (f.balance !== undefined) await prisma.account.create({ data: { tenantId, userId: u.id, type: 'USER', currency: 'USD', balance: f.balance, ownerKey: u.id } });
  if (f.wagering) await prisma.bonusGrant.create({ data: { tenantId, userId: u.id, amountCents: 100n, wageringRequiredCents: 300n, expiresAt: new Date('2099-01-01') } });
  if (f.depositedAt) await prisma.depositOrder.create({ data: { tenantId, userId: u.id, method: 'CRYPTO', channel: 'x23', status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: '1', creditedUsdCents: 100n, creditedAt: new Date(f.depositedAt), createdAt: new Date(f.depositedAt) } });
  if (f.loginAt) await prisma.loginEvent.create({ data: { tenantId, userId: u.id, deviceHash: 'x', deviceLabel: 'x', createdAt: new Date(f.loginAt) } });
  for (const [at, status] of f.withdrawals ?? []) await prisma.transaction.create({ data: { tenantId, userId: u.id, type: 'WITHDRAWAL', status, currency: 'USD', amount: 100n, createdAt: new Date(at) } });
  return u;
}
/** 任意触发的活动行(`parityRule` 只收周返现那一种)。 */
async function anyRule(tenantId: string, name: string, spec: Record<string, unknown>, kind: 'EVENT' | 'SWEEP') {
  assert.ok(parseRuleSpec(spec).ok, `夹具 spec 过不了校验:${name} ${JSON.stringify(parseRuleSpec(spec))}`);
  const r = await prisma.promoRule.create({ data: {
    tenantId, spec: spec as Prisma.InputJsonValue, triggerKind: kind, version: 1, contentHash: contentHashOf(spec), source: 'OPERATOR',
    status: 'ACTIVE', priority: 100, minEventVersion: 1, displayName: name, visible: true,
  } });
  await prisma.rewardBudget.create({ data: { tenantId, scopeKey: `promo:${r.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n } });
  return r;
}
const withConditions = (spec: Record<string, unknown>, conditions: unknown[]) => ({ ...spec, conditions });
const FULL = { startsAt: null, endsAt: null };

async function conditionParity(tz: number, period: Period): Promise<{ bad: string[]; paid: number; unpaid: number }> {
  const [first, next] = period === 'DAILY' ? ['2025-12-10', '2025-12-11'] : period === 'MONTHLY' ? ['2025-12-01', '2026-01-01'] : ['2025-12-08', '2025-12-15'];
  const s = midnight(first, tz); const e = midnight(next, tz);
  const bad: string[] = []; let paidN = 0; let unpaid = 0;
  for (const c of conditionCases(s, e)) {
    const { t } = await parityTenant(tz, 'cond');
    const rule = await parityRule(t.id, '带条件的返现', withConditions(cashbackSpec(period, FULL), [{ field: `player.${c.field}`, op: c.op, value: c.value }]) as ReturnType<typeof cashbackSpec>);
    const users = [];
    for (const [label, facts, paid] of c.users) {
      const u = await condUser(t.id, String(users.length), facts);
      await prisma.gameRound.create({ data: lossRow(t.id, u.id, 100_000n, s, 1) });
      users.push({ label, paid, id: u.id });
    }
    const pages = new Map<string, Array<PlayerPromotion | undefined>>();
    for (const at of [s + 60_000, (s + e) / 2, e - 1]) {
      const guest = (await listPlayerPromotions(t.id, null, new Date(at))).find((p) => p.id === rule.id);
      if (!guest || guest.stateNote !== null || guest.progress !== null) bad.push(`${c.field} ${c.op}:没登录却看到个人状态 ${guest?.stateNote}`);
      for (const u of users) {
        const card = (await listPlayerPromotions(t.id, u.id, new Date(at))).find((p) => p.id === rule.id);
        pages.set(u.id, [...(pages.get(u.id) ?? []), card]);
      }
    }
    for (let i = 0; i < 2; i++) await runSweepExecutorForTenant(t.id, new Date(e), emptySweepExecSummary());
    for (const u of users) {
      const where = `tz=${tz} ${period} | ${c.field} ${c.op} ${String(c.value)} | ${u.label}`;
      const grants = await prisma.rewardGrant.findMany({ where: { tenantId: t.id, ruleId: rule.id, userId: u.id }, select: { amountCents: true } });
      if ((grants.length === 1) !== u.paid) bad.push(`${where}:夹具自检 —— 应${u.paid ? '' : '不'}发,实发 ${grants.length} 笔`);
      if (grants.length > 0) paidN += 1; else unpaid += 1;
      for (const card of pages.get(u.id)!) {
        const est = card?.progress?.estimatedCents ?? null;
        const want = grants.length > 0 ? grants[0].amountCents.toString() : '0';
        if (card?.state !== 'running') bad.push(`${where}:状态变成了 ${card?.state}`);
        if (card?.progress?.basisCents !== '100000') bad.push(`${where}:累计应照常报 100000,实得 ${card?.progress?.basisCents}`);
        if (est !== want) bad.push(`${where}:预计 ${est} ≠ 实发 ${want}`);
        if ((card?.stateNote ?? null) !== (grants.length > 0 ? null : CONDITION_NOTE)) bad.push(`${where}:说明不对「${card?.stateNote}」`);
      }
    }
  }
  return { bad, paid: paidN, unpaid };
}

/** ② 不透露:两个玩家只差那一档。返回不一致清单 + 结算侧实发(证明夹具里这两个人真的不同)。 */
async function withheldParity(): Promise<{ bad: string[]; cards: number }> {
  const tz = 480; const s = midnight('2025-12-08', tz); const e = midnight('2025-12-15', tz);
  const WITHHELD: Array<[field: string, op: string, value: unknown]> = [
    ['valueBand', 'in', ['S', 'A']], ['lifecycle', 'eq', 'declining'], ['churnScore', 'gte', 70], ['tags', 'eq', 'x23-secret'], ['country', 'in', ['SG']], ['status', 'eq', 'ACTIVE'],
  ];
  const { t } = await parityTenant(tz, 'withheld');
  const match = await condUser(t.id, 'in', { vip: 3 }, { valueBand: 'S', lifecycle: 'declining', churnScore: 90, tags: ['x23-secret'], country: 'SG', status: 'ACTIVE' });
  const other = await condUser(t.id, 'out', { vip: 3 }, { valueBand: 'C', lifecycle: 'growing', churnScore: 5, tags: [], country: 'CN', status: 'SUSPENDED' });
  const sweepIds: string[] = [];
  const names: string[] = [];
  for (const [f, op, value] of WITHHELD) {
    const cond = { field: `player.${f}`, op, value };
    const week = cashbackSpec('WEEKLY', FULL);
    const add = async (label: string, spec: Record<string, unknown>, conds: unknown[], kind: 'EVENT' | 'SWEEP') => { names.push(`${f}:${label}`); return anyRule(t.id, `活动 ${names.length}`, withConditions(spec, conds), kind); };
    sweepIds.push((await add('周返现', week, [cond], 'SWEEP')).id);
    await add('周返现 + 门槛', cashbackSpec('WEEKLY', FULL, { minBasisCents: '100001' }), [cond], 'SWEEP');
    await add('周返现 + VIP 9', week, [cond, { field: 'player.vipLevel', op: 'gte', value: 9 }], 'SWEEP');
    await add('净存款', { ...week, trigger: { kind: 'sweep', population: 'netDeposit', period: 'WEEKLY' } }, [cond], 'SWEEP');
    await add('充值', DEPOSIT_SPEC, [cond], 'EVENT');
    const chal = await add('挑战', { ...DEPOSIT_SPEC, trigger: { kind: 'event', event: 'bet.settled' }, window: { startsAt: '2025-01-01T00:00:00.000Z', endsAt: null }, progress: { kind: 'winStreak', target: 3 }, limits: { perUser: { max: 1 } },
      actions: [{ ...DEPOSIT_SPEC.actions[0], amount: { kind: 'fixed', amountCents: '500' } }] }, [{ field: 'event.game', op: 'eq', value: 'dice' }, cond], 'EVENT');
    // 引擎只给符合条件的人推进度(promoExecutor.runProgressRules),所以只有 match 有这一行
    await prisma.promoProgress.create({ data: { tenantId: t.id, ruleId: chal.id, userId: match.id, count: 2 } });
  }
  for (const u of [match, other]) await prisma.gameRound.create({ data: lossRow(t.id, u.id, 100_000n, s + DAY, 1) });
  const bad: string[] = []; let cards = 0;
  for (const at of [s, s + 2 * DAY, e - 1]) {
    const [a, b] = [await listPlayerPromotions(t.id, match.id, new Date(at)), await listPlayerPromotions(t.id, other.id, new Date(at))];
    if (a.length !== names.length) bad.push(`夹具自检:应有 ${names.length} 张卡,实得 ${a.length}`);
    for (const [i, card] of a.entries()) {
      cards += 1;
      const label = names[Number(card.name.slice(3)) - 1];
      const twin = JSON.stringify(b[i]);
      if (JSON.stringify(card) !== twin) bad.push(`${label}:符合与不符合的人看到的不同\n        ${JSON.stringify({ n: card.stateNote, p: card.progress })} / ${JSON.stringify({ n: b[i]?.stateNote, p: b[i]?.progress })}`);
      if (card.progress !== null) bad.push(`${label}:带不透露的条件却给了个人数字`);
      if (card.terms.eventTerms.filter((x) => x === WITHHELD_LINE).length !== 1) bad.push(`${label}:笼统那句应恰好一次`);
      if (/x23-secret|declining|价值|生命周期|流失|标签|国家|账号状态/.test(twin + JSON.stringify(card))) bad.push(`${label}:返回里出现了不透露的名字或取值`);
      if (label.endsWith('VIP 9') !== (card.stateNote === CONDITION_NOTE)) bad.push(`${label}:可写明的那条判得不对「${card.stateNote}」`);
    }
  }
  // 夹具有区分度:同一期结算,每条返现都只发给 match
  await runSweepExecutorForTenant(t.id, new Date(e), emptySweepExecSummary());
  for (const [i, id] of sweepIds.entries()) {
    const got = (await prisma.rewardGrant.findMany({ where: { tenantId: t.id, ruleId: id }, select: { userId: true } })).map((g) => g.userId);
    if (got.join() !== match.id) bad.push(`夹具自检:${WITHHELD[i][0]} 应只发给符合的人,实发 ${got.length} 笔`);
  }
  return { bad, cards };
}

/** ③ 四种状态、说明的先后、申请制的窗口。 */
async function conditionStates(): Promise<string[]> {
  const tz = 480; const s = midnight('2025-12-08', tz); const now = s + 3 * DAY;
  const { t } = await parityTenant(tz, 'states');
  const lo = await condUser(t.id, 'lo', { vip: 0, withdrawals: [[s - 3 * DAY, 'COMPLETED']] });
  const hi = await condUser(t.id, 'hi', { vip: 3, withdrawals: [[s + DAY, 'COMPLETED']] });
  for (const u of [lo, hi]) await prisma.gameRound.create({ data: lossRow(t.id, u.id, 50_000n, s, 1) });
  for (const u of [lo, hi]) await prisma.gameRound.create({ data: lossRow(t.id, u.id, 50_000n, s - 2 * DAY, 2) });
  const vip = { field: 'player.vipLevel', op: 'gte', value: 3 };
  const mk = (name: string, spec: Record<string, unknown>, conds: unknown[], kind: 'EVENT' | 'SWEEP') => anyRule(t.id, name, withConditions(spec, conds), kind);
  await mk('充值', DEPOSIT_SPEC, [vip], 'EVENT');
  await mk('充值 · 没提条件', DEPOSIT_SPEC, [], 'EVENT');
  await mk('要报名', cashbackSpec('WEEKLY', FULL, { optIn: true }), [vip], 'SWEEP');
  await mk('周二开始', cashbackSpec('WEEKLY', windowFromDays({ startDay: '2025-12-09', endDay: null }, tz)), [vip], 'SWEEP');
  await mk('有门槛', cashbackSpec('WEEKLY', FULL, { minBasisCents: '100000' }), [vip], 'SWEEP');
  const late = await mk('期中报名', cashbackSpec('WEEKLY', FULL, { optIn: true }), [vip], 'SWEEP');
  for (const u of [lo, hi]) await prisma.promoEnrollment.create({ data: { tenantId: t.id, ruleId: late.id, userId: u.id, enrolledAt: new Date(s + DAY) } });
  // 申请的是**上一期**:lo 上一期提过款(点申请会被拒),hi 是本期提的(申请得到)
  const apply = await mk('申请制 · 没提过款', { ...cashbackSpec('WEEKLY', FULL), review: { selfApply: true } }, [{ field: 'player.hasWithdrawnInWindow', op: 'eq', value: false }], 'SWEEP');
  const WANT: Record<string, [state: string, lo: string | null, hi: string | null]> = {
    充值: ['available', CONDITION_NOTE, null], '充值 · 没提条件': ['available', null, null], 要报名: ['enrollable', CONDITION_NOTE, null],
    周二开始: ['running', noteFrom('2025/12/15'), noteFrom('2025/12/15')], 有门槛: ['running', CONDITION_NOTE, noteMin('$1,000.00')],
    期中报名: ['running', lateFrom('2025/12/15'), lateFrom('2025/12/15')], '申请制 · 没提过款': ['applicable', CONDITION_NOTE, null],
  };
  const bad: string[] = [];
  for (const [who, u, i] of [['不符合', lo, 1], ['符合', hi, 2]] as const) {
    const list = await listPlayerPromotions(t.id, u.id, new Date(now));
    for (const [name, want] of Object.entries(WANT)) {
      const card = list.find((p) => p.name === name);
      if (card?.state !== want[0]) bad.push(`${name} | ${who}:状态应为 ${want[0]},实得 ${card?.state}`);
      if ((card?.stateNote ?? null) !== want[i]) bad.push(`${name} | ${who}:说明应为「${want[i]}」,实得「${card?.stateNote}」`);
    }
    const spec = parseRuleSpec(apply.spec);
    assert.ok(spec.ok);
    const quote = await selfApplyQuote({ tenantId: t.id, userId: u.id, rule: apply, spec: spec.spec, now: new Date(now) });
    if ((quote.blockReason !== null) !== (who === '不符合')) bad.push(`申请制 | ${who}:页面说明与现在点申请的结果对不上(${quote.blockReason})`);
  }
  return bad;
}

/** X24:带这两个天数的周期返现存不进去;绕过保存直接写进库的,玩家页不列出来、结算跳过并计 invalidRules、一分不发。 */
async function sinceLastSection() {
  const bad: string[] = [];
  let rejected = 0; let skipped = 0;
  for (const tz of [480, 0]) for (const period of ['DAILY', 'WEEKLY', 'MONTHLY'] as const) {
    const [first, next] = period === 'DAILY' ? ['2025-12-10', '2025-12-11'] : period === 'MONTHLY' ? ['2025-12-01', '2026-01-01'] : ['2025-12-08', '2025-12-15'];
    const s = midnight(first, tz); const e = midnight(next, tz);
    for (const c of sinceLastCases(s)) {
      const where = `tz=${tz} ${period} | ${c.field}`;
      const { t } = await parityTenant(tz, 'since');
      const spec = withConditions(cashbackSpec(period, FULL), [{ field: `player.${c.field}`, op: c.op, value: c.value }]);
      const why = await createPromoRule(t.id, { displayName: '存不进去', spec }).then(() => null, (err: Error) => err.message);
      const rows = await prisma.promoRule.count({ where: { tenantId: t.id } });
      if (!why?.includes(`「${CONDITION_FIELD_META[`player.${c.field}`].label}」`) || rows !== 0) bad.push(`${where}:应被拒且不落行,实得 ${why ?? '保存成功'} · ${rows} 行`);
      else rejected += 1;
      // 对照:同一个租户、同一批玩家,不带条件的那条照常列出来、照常发
      const plain = await parityRule(t.id, '不带条件的返现', cashbackSpec(period, FULL));
      const legacy = await parityRule(t.id, '旧的坏活动', spec as ReturnType<typeof cashbackSpec>);
      const users = [];
      for (const [i, [label, facts]] of c.users.entries()) {
        const u = await condUser(t.id, String(i), facts);
        await prisma.gameRound.create({ data: lossRow(t.id, u.id, 100_000n, s, 1) });
        users.push({ label, id: u.id });
      }
      for (const u of [...users, { label: '没登录', id: null }]) {
        const names = (await listPlayerPromotions(t.id, u.id, new Date((s + e) / 2))).map((p) => p.name);
        if (names.join() !== '不带条件的返现') bad.push(`${where} | ${u.label}:玩家页应只有不带条件的那条,实得 ${names.join('、')}`);
      }
      const sum = emptySweepExecSummary();
      await runSweepExecutorForTenant(t.id, new Date(e), sum);
      if (sum.invalidRules !== 1) bad.push(`${where}:坏活动应计 1 次 invalidRules,实得 ${sum.invalidRules}`);
      for (const u of users) {
        const paid = (ruleId: string) => prisma.rewardGrant.count({ where: { tenantId: t.id, ruleId, userId: u.id } });
        const got = [await paid(plain.id), await paid(legacy.id)];
        if (got.join() !== '1,0') bad.push(`${where} | ${u.label}:[对照, 坏活动] 应发 1,0 笔,实得 ${got}`); else skipped += 1;
      }
    }
  }
  for (const b of bad.slice(0, 40)) console.log(`    ✗ 天数条件 | ${b}`);
  assert.equal(bad.length, 0, `「距上次充值 / 登录天数」配在周期结算上不符 ${bad.length} 处(明细见上)`);
  assert.equal(rejected, 12); assert.equal(skipped, 24);
  ok(`X24 · 周期返现 + 「距上次充值 / 登录天数」:日 / 周 / 月 × +480 / 0 共 ${rejected} 次保存都被拒、不落行;直写库的 ${skipped} 人期页面不列、结算一分不发(对照照发)`);
}

async function x23Section() {
  const bad: string[] = [];
  let paid = 0; let unpaid = 0;
  for (const tz of [480, 0]) for (const period of ['DAILY', 'WEEKLY', 'MONTHLY'] as const) {
    const r = await conditionParity(tz, period);
    bad.push(...r.bad); paid += r.paid; unpaid += r.unpaid;
  }
  console.log(`    对拍(可写明的玩家条件):会发 ${paid} · 不发 ${unpaid} · 不一致 ${bad.length}`);
  const hid = await withheldParity();
  console.log(`    对拍(不透露的玩家条件):比了 ${hid.cards} 对卡 · 不一致 ${hid.bad.length}`);
  const states = await conditionStates();
  for (const b of bad.slice(0, 40)) console.log(`    ✗ ${b}`);
  for (const b of hid.bad.slice(0, 40)) console.log(`    ✗ 不透露 | ${b}`);
  for (const b of states) console.log(`    ✗ 状态 | ${b}`);
  assert.equal(bad.length + hid.bad.length + states.length, 0, `玩家条件对拍不一致:可写明 ${bad.length} · 不透露 ${hid.bad.length} · 状态 ${states.length}(明细见上)`);
  // 区分度:两个方向都要有
  const want = conditionCases(0, DAY).flatMap((c) => c.users.map((u) => u[2]));
  assert.equal(paid, 6 * want.filter(Boolean).length); assert.equal(unpaid, 6 * want.filter((x) => !x).length);
  ok(`X23 · 可写明的玩家条件:预计金额 > 0 ⇔ 结算会发,日 / 周 / 月 × +480 / 0 共 ${paid + unpaid} 人期 0 不一致(含恰好在边界)`);
  ok(`X23 · 不透露的玩家条件:符合与不符合的人拿到的活动数据逐字节相同(${hid.cards} 对),都没有个人数字`);
  ok('X23 · 「目前不符合」在四种状态下都说、状态不变;先后 = 活动时间 → 期中报名 → 条件 → 门槛;申请制与现在点申请的结果一致');
}

async function main() {
  try {
    const t = await prisma.tenant.create({ data: { slug: `pp-${Date.now()}`, name: 'Player E2E' } });
    created.push(t.id);
    const u = await prisma.user.create({ data: { tenantId: t.id, username: `pp-${Date.now()}`, passwordHash: 'x'.repeat(60) } });

    // 旧侧夹具:充值活动(首充,每人一次)+ 返现活动 + 已结束活动
    const campDep = await prisma.campaign.create({
      data: {
        tenantId: t.id, createdBy: 'e2e', name: '首充 50% 送', trigger: 'DEPOSIT', status: 'ACTIVE',
        bonusAmountCents: 0n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS',
        depositScope: 'ACCOUNT_FIRST', rewardMode: 'PERCENT', matchPercent: 50, maxBonusCents: 100_000n,
      },
    });
    const campCb = await prisma.campaign.create({
      data: {
        tenantId: t.id, createdBy: 'e2e', name: '周亏损返现', trigger: 'CASHBACK', status: 'ACTIVE',
        bonusAmountCents: 0n, wageringMultiplier: 1, expiryDays: 7, wageringBasis: 'BONUS',
        cashbackPercent: 10, cashbackPeriod: 'WEEKLY', payoutMode: 'CASH', maxBonusCents: 5_000n,
      },
    });
    await prisma.campaign.create({
      data: {
        tenantId: t.id, createdBy: 'e2e', name: '春节活动', trigger: 'DEPOSIT', status: 'ENDED',
        bonusAmountCents: 0n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS', matchPercent: 20,
      },
    });
    // MANUAL 活动**不该**出现在玩家列表(无参与动作)
    await prisma.campaign.create({
      data: {
        tenantId: t.id, createdBy: 'e2e', name: '内部补偿', trigger: 'MANUAL', status: 'ACTIVE',
        bonusAmountCents: 1_000n, wageringMultiplier: 1, expiryDays: 7, wageringBasis: 'BONUS', budgetCents: 10_000n,
      },
    });
    // 净亏夹具:本期(本周)内亏 30000(bet 40000, payout 10000)。
    // 时刻取「此刻」而不是「一天前」:X21b 起基数按本结算期(本周一起)算,周一跑时「一天前」落在上一期。
    await prisma.gameRound.create({
      data: {
        tenantId: t.id, userId: u.id, game: 'dice', currency: 'USD', betAmount: 40_000n, payoutAmount: 10_000n,
        serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {},
        createdAt: new Date(),
      },
    });

    // (退役批次2)旧侧 Campaign 读面 ①-④ 已删除 —— 玩家读侧唯一来源是 PromoRule。

    // ── ① 规则读面:visible 过滤 + 估算公式与执行器同源 ──────────────────────
    const ruleDep = await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec: DEPOSIT_SPEC, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(DEPOSIT_SPEC),
        source: 'MIGRATION', status: 'ACTIVE', priority: 100, minEventVersion: 2,
        sourceCampaignId: campDep.id, displayName: '首充 50% 送(规则)', visible: true,
      },
    });
    await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec: SWEEP_SPEC, triggerKind: 'SWEEP', version: 1, contentHash: contentHashOf(SWEEP_SPEC),
        source: 'MIGRATION', status: 'ACTIVE', priority: 90, minEventVersion: 1,
        sourceCampaignId: campCb.id, displayName: '周亏损返现(规则)', visible: true,
      },
    });
    // 一条 ACTIVE 但 visible=false 的规则:**不该**出现在玩家列表
    await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec: SWEEP_SPEC, triggerKind: 'SWEEP', version: 1, contentHash: `x${contentHashOf(SWEEP_SPEC)}`,
        source: 'OPERATOR', status: 'ACTIVE', priority: 80, minEventVersion: 1,
        displayName: '内部测试规则', visible: false,
      },
    });

    const l3 = await listPlayerPromotions(t.id, u.id);
    assert.equal(l3.length, 2, '玩家读侧 = PromoRule:2 条 visible 规则(invisible 不出现,Campaign 不再是读源)');
    assert.ok(l3.every((p) => p.name.endsWith('(规则)')), '名字来自规则 displayName —— 证明读的是新侧');
    const ruleCb = l3.find((p) => p.kind === 'cashback')!;
    // **估算公式与 sweep 影子/执行同一个 amountFor** —— 三方等价靠共用函数
    const expected = amountFor(SWEEP_SPEC.actions[0].amount as never, { basisCents: 30_000n, depositIndex: 1 });
    assert.equal(ruleCb.progress!.estimatedCents, expected.toString(),
      `新侧估算必须逐分等于 amountFor(实得 ${ruleCb.progress!.estimatedCents} vs ${expected})`);
    assert.equal(ruleCb.progress!.estimatedCents, '3000', '30000 × 10% = 3000');
    ok('**规则读面**:visible 过滤 + 估算与 sweep 执行器同公式(单一读源)');

    // ── ⑥ 新侧已参与:RewardGrant 计数达 perUser.max ────────────────────────
    await prisma.rewardGrant.create({
      data: {
        tenantId: t.id, userId: u.id, idempotencyKey: `promo:${ruleDep.id}:pp-ord-9`, primitive: 'grantLockedBonus',
        amountCents: 5_000n, sourceType: 'promo', ruleId: ruleDep.id, ruleVersion: 1,
        sourceMeta: { orderId: 'pp-ord-9', ruleId: ruleDep.id },
      },
    });
    const l4 = await listPlayerPromotions(t.id, u.id);
    assert.equal(l4.find((p) => p.id === ruleDep.id)!.state, 'participated', 'RewardGrant 计数 ≥ perUser.max → 已参与');
    ok('新侧已参与:按 RewardGrant(ruleId) 计数,与执行器同一事实源');

    // ── ⑦ 奖金来源显示规则名(纯新建规则,campaignId=null 的那种)────────────
    const names = await promoRuleNamesForGrants(t.id, u.id, [
      { sourceType: 'promo', sourceRef: 'pp-ord-9' },
      { sourceType: 'deposit', sourceRef: 'pp-ord-1' }, // 非 promo 的不该被碰
    ]);
    assert.equal(names.get('pp-ord-9'), '首充 50% 送(规则)',
      '**promo grant 反查规则名** —— 此前回落 campaignName,纯新建规则会显示空');
    assert.equal(names.has('pp-ord-1'), false, '非 promo 来源不受影响');
    ok('奖金来源:sourceType=promo 经 RewardGrant.sourceMeta.orderId 反查规则 displayName');

    // ── ladder 条款显形(#230):前N笔递减的**单笔上限**必须进玩家条款 ────────────
    // 不显示的话玩家按无上限预期充大额,实发被 cap 截断 = 客诉;而金额引擎照常正确,
    // 只有读侧漏字段 —— 四层测试全绿也抓不到,只能靠条款断言钉住。
    const LADDER_SPEC = {
      trigger: { kind: 'event', event: 'deposit.credited' },
      window: { startsAt: null, endsAt: null },
      conditions: [],
      actions: [{
        type: 'grantLockedBonus',
        amount: { kind: 'ladder', byIndex: 'event.depositIndex', percents: [50, 30, 20], capCents: '88800' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
      }],
      limits: {},
      budgetRef: { kind: 'rule', mode: 'strict' },
    };
    await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec: LADDER_SPEC, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(LADDER_SPEC),
        source: 'OPERATOR', status: 'ACTIVE', priority: 70, minEventVersion: 2,
        displayName: '前N笔递减(规则)', visible: true,
      },
    });
    const lLadder = await listPlayerPromotions(t.id, u.id);
    const ladderPromo = lLadder.find((p2) => p2.name === '前N笔递减(规则)')!;
    assert.ok(ladderPromo, 'ladder 规则要出现在玩家列表');
    assert.deepEqual(ladderPromo.terms.ladderPercents, [50, 30, 20], '各笔比例逐档下发');
    assert.equal(ladderPromo.terms.maxBonusCents, '88800', '**ladder 的单笔上限必须显形**(#230:此前恒 null,玩家看不到 cap)');
    ok('**ladder 条款显形(#230)**:前N笔比例 + 单笔上限都进玩家条款');

    // ── ⑨ 已结束的活动**不出现在玩家页**(2026-07-25 产品决定)────────────────
    // 原设计给已结束的活动留了一张灰卡「可回溯」。玩家侧没有回溯需求 —— 一张点不动、
    // 参加不了的卡只会挤占真正能参加的活动。**两个来源都要滤**:
    //   · status = ENDED               运营显式结束
    //   · spec.window.endsAt 已过期     时间到了但状态还没切(没有任何进程会自动切)
    // 后者才是常态,只判 status 会让上周就该下架的活动继续挂着 —— 而它此刻连钱都不发了
    // (执行器按 window 判)。展示面与发放面必须同一个判据。
    const tEnd = await prisma.tenant.create({ data: { slug: `pp-end-${Date.now()}`, name: 'Ended E2E' } });
    created.push(tEnd.id);
    const uEnd = await prisma.user.create({
      data: { tenantId: tEnd.id, username: `u-${tEnd.id.slice(-8)}`, passwordHash: 'x'.repeat(60) },
    });
    const mkRule = async (name: string, status: 'ACTIVE' | 'ENDED', endsAt: string | null) => {
      const spec = { ...DEPOSIT_SPEC, window: { startsAt: null, endsAt } };
      return prisma.promoRule.create({
        data: {
          tenantId: tEnd.id, spec, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(spec) + name,
          source: 'OPERATOR', status, priority: 100, minEventVersion: 2, displayName: name, visible: true,
        },
      });
    };
    await mkRule('还在跑的活动', 'ACTIVE', null);
    await mkRule('运营点了结束', 'ENDED', null);
    await mkRule('时间窗过期了但状态还是生效中', 'ACTIVE', '2020-01-01T00:00:00.000Z');
    const listEnd = await listPlayerPromotions(tEnd.id, uEnd.id);
    assert.deepEqual(listEnd.map((p) => p.name), ['还在跑的活动'],
      '玩家页只出还在跑的活动:ENDED 与「窗口过期但状态没切」都必须滤掉');
    assert.ok(!listEnd.some((p) => (p.state as string) === 'ended'),
      '不该再有 ended 这个状态 —— 已结束的活动根本不进列表,而不是进来了再灰显');
    ok('已结束不进玩家页:status=ENDED 与 window 过期两个来源都滤');

    await x21bSection();
    await d748Section();
    await x23Section();
    await sinceLastSection();

    console.log(`\n✅ 玩家侧读侧解析器 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
    // ⑩ 的夹具走过真发路径(账本 / AnalyticsEvent 等都有行):按租户整删并回查,断言失败也走这里
    await purgeTenants(parityTenants);
    const left = (await countTenantRows(parityTenants)).filter((r) => r.count > 0);
    const tenantsLeft = await prisma.tenant.count({ where: { id: { in: parityTenants } } });
    console.log(`  ⑩ 夹具清理回查:残留表 ${left.length} 张 · 租户行 ${tenantsLeft}`);
    if (left.length > 0 || tenantsLeft > 0) throw new Error(`⑩ 夹具残留:${JSON.stringify(left)} · 租户行 ${tenantsLeft}`);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
