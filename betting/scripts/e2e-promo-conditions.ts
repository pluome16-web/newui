// **DSL 声明面 ↔ 执行面对齐** E2E(#220 / #221)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-conditions.ts
//
// 这一类缺陷的形态是:**运营写得出、四眼审得过、UI 显示得清清楚楚,执行器当它不存在**。
// 两个方向都错,而且都静默:
//   · 超发 —— SWEEP/INVOCATION 根本不求值 conditions → 「只给 VIP≥3」的规则对谁都发;
//   · 少发 —— EVENT 侧不填 ctx.player → 带 player 条件的规则永不命中,skip 原因还是普通的
//     condition-unmet,不进异常计数;而**影子同样不填**,于是两侧一致地不发,diff 结构性抓不到。
// 所以本脚本的核心断言不是"某个函数返回什么",而是:**声明了的东西必须真的生效,
// 且影子与执行器必须给出同一个答案**。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { runSweepExecutorForTenant, emptySweepExecSummary } from '../src/lib/promoSweepExecutor';
import { grantByRuleInvocation } from '../src/lib/promoInvocationExecutor';
import { createPromoRule, savePromoRuleSpec } from '../src/lib/promoRuleAdmin';
import { purgeTenants, countTenantRows } from './e2eCleanup';
import { previousPeriodTz } from '../src/lib/cashbackPeriods';

/** 夹具租户没配时区 → `reportTzOf` 回落 480,与执行器实际用的值一致。
 *  **两处必须同值** —— 夹具按一个时区造数据、执行器按另一个切窗口的话,
 *  用例会红在一个与被测逻辑无关的地方(而排查方向会先指向发放代码)。 */
const FIXTURE_TZ = 480;
import type { DispatchEvent } from '../src/lib/promoDispatch';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

/** VIP≥3 才命中的充值规则。 */
const EVENT_SPEC = (vipMin: number) => ({
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [{ field: 'player.vipLevel', op: 'gte', value: vipMin }],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
});

const SWEEP_SPEC = (vipMin: number) => ({
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [{ field: 'player.vipLevel', op: 'gte', value: vipMin }],
  actions: [{
    type: 'creditCash',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '100000' },
    params: {},
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
});

const INV_SPEC = (opts: { vipMin?: number; perUserMax?: number; endsAt?: string | null }) => ({
  trigger: { kind: 'invocation' },
  window: { startsAt: null, endsAt: opts.endsAt ?? null },
  conditions: opts.vipMin != null ? [{ field: 'player.vipLevel', op: 'gte', value: opts.vipMin }] : [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '5000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { ...(opts.perUserMax != null ? { perUser: { max: opts.perUserMax } } : {}) },
  budgetRef: { kind: 'rule', mode: 'strict' },
});

async function cleanup(tenantId: string) {
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.campaign.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `cond-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'Cond', config: {} },
  });
  created.push(t.id);
  return t;
}

async function mkRule(
  tenantId: string, spec: object, kind: 'EVENT' | 'SWEEP' | 'INVOCATION', status: 'ACTIVE' | 'DRAFT',
  // **投注事件至今是 v1**(`eventTypes.bet.settled`),而充值是 v2。原来这里按 `kind` 二分
  // 写死成 `EVENT → 2`,于是任何挂在投注上的规则都会被「事件版本低于规则要求」直接跳过 ——
  // 而那条 skip 与「条件不满足」在断言上长得一模一样(都是 granted:0)。批 3 加投注侧
  // 条件时当场撞到,所以开成可传。
  opts: { priority?: number; minEventVersion?: number } = {},
) {
  const hash = contentHashOf(spec);
  const rule = await prisma.promoRule.create({
    data: {
      tenantId, spec, triggerKind: kind, version: 1, contentHash: hash, source: 'OPERATOR',
      status, priority: opts.priority ?? 100,
      minEventVersion: opts.minEventVersion ?? (kind === 'EVENT' ? 2 : 1), sourceCampaignId: null,
      displayName: `规则-${kind}`, visible: false,
    },
  });
  await prisma.rewardBudget.create({
    data: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: 10_000_000n, grantedCents: 0n },
  });
  return rule;
}

/** 只认某一种充值币种的规则(批 3)。其余与 EVENT_SPEC 同形,好让「发没发」只由币种决定。 */
const CURRENCY_SPEC = (currency: string) => ({
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [{ field: 'event.currency', op: 'eq', value: currency }],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '1000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 9 } },
  budgetRef: { kind: 'rule', mode: 'strict' },
});

/** 只认某个分类 / 场馆的投注规则(批 3)。投注触发的两道硬闸(限领 + 开始时间)要满足。 */
const BET_SCOPE_SPEC = (field: string, value: string) => ({
  trigger: { kind: 'event', event: 'bet.settled' },
  window: { startsAt: new Date(Date.now() - 86_400_000).toISOString(), endsAt: null },
  conditions: [{ field, op: 'eq', value }],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '1000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 9 } },
  budgetRef: { kind: 'rule', mode: 'strict' },
});

/** 带币种的充值事件(`currency` 省略 = 模拟批 3 之前的老事件)。 */
const depositEv = (tenantId: string, userId: string, orderId: string, currency?: string): DispatchEvent => ({
  id: `ev-${orderId}-${Math.random().toString(36).slice(2)}`, tenantId, userId,
  type: 'deposit.credited', version: 2, occurredAt: new Date(),
  payload: { orderId, usdCents: '20000', depositIndex: 1, method: 'crypto', ...(currency ? { currency } : {}) },
});

/** 自研骰子的一注结算事件。 */
const betEv = (tenantId: string, userId: string, roundId: string): DispatchEvent => ({
  id: `ev-${roundId}-${Math.random().toString(36).slice(2)}`, tenantId, userId,
  type: 'bet.settled', version: 1, occurredAt: new Date(),
  // 形状照 `e2e-promo-bet-trigger` 那一份(自研厅逐注结算的真实载荷)。
  payload: {
    roundId, game: 'dice', kind: 'inhouse', currency: 'USD',
    betCents: '2000', payoutCents: '4000', win: true, multiplier: 2, result: { roll: 42 },
  },
});

const evOf = (tenantId: string, userId: string, orderId: string): DispatchEvent => ({
  id: `ev-${orderId}-${Math.random().toString(36).slice(2)}`, tenantId, userId,
  type: 'deposit.credited', version: 2, occurredAt: new Date(),
  payload: { orderId, usdCents: '20000', depositIndex: 1 },
});

// ── ⑦ X24(D-754):「距上次充值 / 登录天数」算不对的搭配 —— 保存时拒,已在库里的不发 ─────────────
// 下表人手写(照任务卡),不从实现推。A = 存不进去;B = 必须照常存得进去(不许误伤)。
const sinceTenants: string[] = [];
const TRIGGERS: Record<string, Record<string, unknown>> = {
  充值到账: { kind: 'event', event: 'deposit.credited' }, 当日首次登录: { kind: 'event', event: 'user.login' }, 注册: { kind: 'event', event: 'user.registered' },
  周期结算: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' }, 每注结算: { kind: 'event', event: 'bet.settled' }, 每局结算: { kind: 'event', event: 'round.settled' },
  绑定地址: { kind: 'event', event: 'wallet.bound' }, 手动发放: { kind: 'invocation' },
};
const SINCE_LABEL = { daysSinceLastDeposit: '距上次充值天数', daysSinceLastLogin: '距上次登录天数' } as const;
type SinceField = keyof typeof SINCE_LABEL;
const SINCE_REJECTED: ReadonlyArray<[trigger: string, field: SinceField]> = [
  ['充值到账', 'daysSinceLastDeposit'], ['当日首次登录', 'daysSinceLastLogin'], ['注册', 'daysSinceLastDeposit'], ['注册', 'daysSinceLastLogin'],
  ['周期结算', 'daysSinceLastDeposit'], ['周期结算', 'daysSinceLastLogin'],
];
const SINCE_SPEC = (trigger: string, conditions: unknown[]) => ({
  trigger: TRIGGERS[trigger], window: { startsAt: '2025-01-01T00:00:00.000Z', endsAt: null }, conditions,
  actions: [{ type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '1000' }, params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } }],
  limits: trigger === '周期结算' ? {} : { perUser: { max: 9 } }, budgetRef: { kind: 'rule', mode: 'strict' },
});

async function sinceTenant(tag: string) {
  const t = await prisma.tenant.create({ data: { slug: `cond-x24-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'Cond X24', config: {} } });
  sinceTenants.push(t.id);
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `x24-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
  return { t, u };
}

/** 真实保存函数(新建 + 改草稿):拒绝的不落行、原因点名;允许的真的落行。 */
async function sinceSaveSection(): Promise<string[]> {
  const bad: string[] = [];
  const { t } = await sinceTenant('save');
  const draft = await createPromoRule(t.id, { displayName: '草稿', spec: SINCE_SPEC('每注结算', []) });
  const rows = () => prisma.promoRule.count({ where: { tenantId: t.id } });
  const attempt = async (fn: () => Promise<unknown>): Promise<string | null> => { try { await fn(); return null; } catch (e) { return (e as Error).message; } };
  for (const trigger of Object.keys(TRIGGERS)) for (const field of Object.keys(SINCE_LABEL) as SinceField[]) for (const op of ['gte', 'lte', 'eq']) {
    const where = `${trigger} × ${SINCE_LABEL[field]} × ${op}`;
    const reject = SINCE_REJECTED.some(([a, b]) => a === trigger && b === field);
    const spec = SINCE_SPEC(trigger, [{ field: `player.${field}`, op, value: 3 }]);
    const n = await rows();
    const created = await attempt(() => createPromoRule(t.id, { displayName: where, spec }));
    const added = (await rows()) - n;
    if (reject) {
      if (created === null || added !== 0) bad.push(`${where}:新建应被拒,实得 ${created ?? '保存成功'}、多了 ${added} 行`);
      else if (!created.includes(`「${SINCE_LABEL[field]}」`)) bad.push(`${where}:没点名原因 ${created}`);
      const before = await prisma.promoRule.findUniqueOrThrow({ where: { id: draft.id } });
      const edited = await attempt(() => savePromoRuleSpec(t.id, draft.id, spec, {}));
      const after = await prisma.promoRule.findUniqueOrThrow({ where: { id: draft.id } });
      if (edited === null || !edited.includes(`「${SINCE_LABEL[field]}」`)) bad.push(`${where}:改草稿应被拒,实得 ${edited ?? '保存成功'}`);
      if (after.contentHash !== before.contentHash || after.version !== before.version) bad.push(`${where}:被拒了草稿却变了`);
    } else if (created !== null || added !== 1) bad.push(`${where}:应存得进去,实得 ${created}、多了 ${added} 行`);
  }
  return bad;
}

/** 绕过保存、直接写进库的坏活动:执行器跳过、计 invalidRules、一分不发。 */
async function sinceLegacySection(): Promise<string[]> {
  const bad: string[] = [];
  const now = Date.now();
  // 事件触发那两种。条件都是「≤ 3 天」:取到的是本次自己(0 天)→ 改前会发。对照组同一个人同一件事、不带条件,必须发得出来。
  const deposit = async (tenantId: string, userId: string): Promise<DispatchEvent> => {
    const o = await prisma.depositOrder.create({ data: { tenantId, userId, method: 'CRYPTO', channel: 'x24', status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: '200', creditedUsdCents: 20_000n, creditedAt: new Date(now) } });
    return evOf(tenantId, userId, o.id);
  };
  const login = async (tenantId: string, userId: string): Promise<DispatchEvent> => {
    await prisma.loginEvent.create({ data: { tenantId, userId, deviceHash: 'x', deviceLabel: 'x', createdAt: new Date(now) } });
    return { id: `ev-x24-login-${userId}`, tenantId, userId, type: 'user.login', version: 1, occurredAt: new Date(now), payload: { twoFactor: false } };
  };
  for (const [trigger, field, who, fire] of [
    ['充值到账', 'daysSinceLastDeposit', '从没充过、刚充第一笔', deposit], ['当日首次登录', 'daysSinceLastLogin', '从没登录过、刚登录第一次', login],
  ] as const) for (const withCondition of [false, true]) {
    const { t, u } = await sinceTenant('legacy');
    await mkRule(t.id, SINCE_SPEC(trigger, withCondition ? [{ field: `player.${field}`, op: 'lte', value: 3 }] : []), 'EVENT', 'ACTIVE', { minEventVersion: 1 });
    const s = emptyExecSummary();
    await runExecutorForEvent(await fire(t.id, u.id), s);
    const rows = await prisma.rewardGrant.count({ where: { tenantId: t.id } });
    const want = withCondition ? [0, 1, 0] : [1, 0, 1];
    if ([s.granted, s.invalidRules, rows].join() !== want.join()) bad.push(`${trigger} × ${SINCE_LABEL[field]} ≤ 3(${who})${withCondition ? '' : ' · 对照:不带条件'}:[发放, invalidRules, 发放行] 应为 ${want},实得 ${[s.granted, s.invalidRules, rows]}`);
  }
  // 周期结算:改前是「算进候选、谁都不满足」,改后是整条活动停下来并计 invalidRules(看得见)。
  const { t, u } = await sinceTenant('legacy-sweep');
  const win = previousPeriodTz('WEEKLY', new Date(), FIXTURE_TZ);
  await prisma.gameRound.create({ data: { tenantId: t.id, userId: u.id, game: 'dice', currency: 'USD', betAmount: 60_000n, payoutAmount: 0n, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {}, createdAt: new Date(win.start.getTime() + 12 * 3_600_000) } });
  await mkRule(t.id, SINCE_SPEC('周期结算', []), 'SWEEP', 'ACTIVE');
  for (const field of Object.keys(SINCE_LABEL)) await mkRule(t.id, SINCE_SPEC('周期结算', [{ field: `player.${field}`, op: 'gte', value: 15 }]), 'SWEEP', 'ACTIVE');
  const sw = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, new Date(), sw);
  if (sw.granted !== 1 || sw.invalidRules !== 2) bad.push(`周期结算:对照那条应发 1 笔、两条坏活动应计 invalidRules 2,实得 发放 ${sw.granted} · invalidRules ${sw.invalidRules}`);
  return bad;
}

async function sinceSection() {
  const save = await sinceSaveSection();
  const legacy = await sinceLegacySection();
  for (const b of save) console.log(`    ✗ 保存 | ${b}`);
  for (const b of legacy) console.log(`    ✗ 旧活动 | ${b}`);
  assert.equal(save.length + legacy.length, 0, `X24 不符:保存 ${save.length} 处 · 旧活动 ${legacy.length} 处(明细见上)`);
  ok('X24:「距上次充值 / 登录天数」6 种算不对的搭配 × 3 种比较方式,新建与改草稿都被拒、不落行、点名原因;其余 10 种照常存得进去');
  ok('X24:绕过保存写进库的坏活动 —— 充值 / 登录(≤ 3 天)与周期结算都跳过、计 invalidRules、一分不发;不带条件的对照照发');
}

async function main() {
  try {
    // ── ① EVENT:player 条件真的生效(达标发、不达标不发)────────────────────
    // 修复前:ctx.player 从不填 → 两个用户都不发,而 skip 原因只是普通的 condition-unmet。
    const t1 = await mkTenant('event');
    const vip5 = await prisma.user.create({ data: { tenantId: t1.id, username: `vip5-${t1.id.slice(-6)}`, passwordHash: 'x'.repeat(60), vipLevel: 5 } });
    const vip0 = await prisma.user.create({ data: { tenantId: t1.id, username: `vip0-${t1.id.slice(-6)}`, passwordHash: 'x'.repeat(60), vipLevel: 0 } });
    const r1 = await mkRule(t1.id, EVENT_SPEC(3), 'EVENT', 'ACTIVE');

    const sHit = emptyExecSummary();
    await runExecutorForEvent(evOf(t1.id, vip5.id, 'o-hit'), sHit);
    assert.equal(sHit.granted, 1, 'VIP5 满足 vipLevel>=3 → 必须发(修复前恒不发)');

    const sMiss = emptyExecSummary();
    await runExecutorForEvent(evOf(t1.id, vip0.id, 'o-miss'), sMiss);
    assert.equal(sMiss.granted, 0, 'VIP0 不满足 → 不发');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t1.id, ruleId: r1.id } }), 1, '只有达标那位拿到');
    ok('EVENT:player.vipLevel 条件真的参与判定(达标发 / 不达标不发)');

    // (退役批次3)② 影子↔执行器同判 已删除 —— 影子随双轨终结,等价性判据不复存在;
    // conditions 的行为面由 ①(执行器)直接钉住。

    // ── ③ SWEEP:conditions 求值 + conditionUnmet 计数 ─────────────────────────
    // 修复前:sweep 执行器根本不看 conditions → 「只给 VIP≥3 返现」会给全体净亏人群发钱。
    const t3 = await mkTenant('sweep');
    const w5 = await prisma.user.create({ data: { tenantId: t3.id, username: `w5-${t3.id.slice(-6)}`, passwordHash: 'x'.repeat(60), vipLevel: 5 } });
    const w0 = await prisma.user.create({ data: { tenantId: t3.id, username: `w0-${t3.id.slice(-6)}`, passwordHash: 'x'.repeat(60), vipLevel: 0 } });
    const win = previousPeriodTz('WEEKLY', new Date(), FIXTURE_TZ);
    const inWindow = new Date(win.start.getTime() + 12 * 3_600_000);
    for (const u of [w5, w0]) {
      await prisma.gameRound.create({
        data: {
          tenantId: t3.id, userId: u.id, game: 'dice', currency: 'USD', betAmount: 60_000n, payoutAmount: 10_000n,
          serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {}, createdAt: inWindow,
        },
      });
    }
    await mkRule(t3.id, SWEEP_SPEC(3), 'SWEEP', 'ACTIVE');
    const sw = emptySweepExecSummary();
    await runSweepExecutorForTenant(t3.id, new Date(), sw);
    assert.equal(sw.candidates, 2, '前提:两人都进了净亏人群');
    assert.equal(sw.granted, 1, '只有 VIP5 该拿到返现(修复前两人都拿)');
    assert.equal(sw.conditionUnmet, 1, '被条件挡下的要单独计数(与"没进人群"分开)');
    const paid = await prisma.rewardGrant.findMany({ where: { tenantId: t3.id }, select: { userId: true } });
    assert.deepEqual(paid.map((p) => p.userId), [w5.id], '拿到钱的必须正好是达标那位');
    ok('SWEEP:conditions 真的求值(照 spec 发,不再对全体人群超发)');

    // ── ④ INVOCATION:conditions / perUser / 时间窗 三道闸 ─────────────────────
    const t4 = await mkTenant('invocation');
    const i5 = await prisma.user.create({ data: { tenantId: t4.id, username: `i5-${t4.id.slice(-6)}`, passwordHash: 'x'.repeat(60), vipLevel: 5 } });
    const i0 = await prisma.user.create({ data: { tenantId: t4.id, username: `i0-${t4.id.slice(-6)}`, passwordHash: 'x'.repeat(60), vipLevel: 0 } });

    const rCond = await mkRule(t4.id, INV_SPEC({ vipMin: 3 }), 'INVOCATION', 'ACTIVE');
    await assert.rejects(() => grantByRuleInvocation(t4.id, rCond.id, i0.username), /不满足规则条件/, 'VIP0 必须被条件挡下');
    const okRes = await grantByRuleInvocation(t4.id, rCond.id, i5.username, 'op-1');
    assert.equal(okRes.granted, true, 'VIP5 满足条件 → 正常发');
    ok('INVOCATION:conditions 求值(不满足即拒)');

    const rLimit = await mkRule(t4.id, INV_SPEC({ perUserMax: 1 }), 'INVOCATION', 'ACTIVE');
    await grantByRuleInvocation(t4.id, rLimit.id, i5.username, 'lim-1');
    await assert.rejects(
      () => grantByRuleInvocation(t4.id, rLimit.id, i5.username, 'lim-2'),
      /每人限领上限/, '声明了 perUser.max=1 就必须兑现(不同 opRef 也不行)',
    );
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t4.id, ruleId: rLimit.id } }), 1, '只发出一笔');
    ok('INVOCATION:limits.perUser 真的生效(DSL 承诺被兑现)');

    const rExpired = await mkRule(t4.id, INV_SPEC({ endsAt: new Date(Date.now() - 30 * 86_400_000).toISOString() }), 'INVOCATION', 'ACTIVE');
    await assert.rejects(() => grantByRuleInvocation(t4.id, rExpired.id, i5.username), /已结束/, '时间窗已过的规则不得再发');
    ok('INVOCATION:活动时间窗校验(与旧 grantManualBonus 的 campaignGrantable 对齐)');

    // ── ⑥ 批 3 的三个新维度:充值币种 / 游戏分类 / 游戏场馆 ────────────────────
    // 单测(`test/promoGameScope.test.ts`)喂的是手捏的 ctx,证明的是**判定**对。
    // 这一组证明的是另一件事:**执行器真的把这三个值解析出来并喂进了求值**
    // (纪律 ②⁗:判定写对了、接线没接,故障形态一模一样 —— 活动永远判不满足、静默不发)。
    //
    // ⚠️ **每组自己一个租户,而且规则必须在第一次开火之前全部建完**,两条都承重:
    //  · 充值活动是**全局互斥**的(按 priority 逐条试、发出一笔即停)—— 一个租户里同时
    //    放着「该命中的」与「不该命中的」两条规则时,后者的零发放可能只是因为前者先发了,
    //    断言拿它当证据是假的(纪律 ②‴:用例根本没走到要验的那一行);
    //  · 规则按租户缓存,建完再建第二条的话第二条要到下次失效才可见。
    {
      // ⑥a 充值币种。**两笔充值,只有币种不同** —— 其它条件全同,所以发没发只能是它决定的。
      const t6 = await mkTenant('cur');
      const u6 = await prisma.user.create({
        data: { tenantId: t6.id, username: `cur-${t6.id.slice(-6)}`, passwordHash: 'x'.repeat(60) },
      });
      await mkRule(t6.id, CURRENCY_SPEC('USDT'), 'EVENT', 'ACTIVE');

      const sUsdt = emptyExecSummary();
      await runExecutorForEvent(depositEv(t6.id, u6.id, 'cur-hit', 'USDT'), sUsdt);
      assert.equal(sUsdt.granted, 1, '限 USDT 的活动对 USDT 充值没发 —— 币种没被带进事件或没被求值');
      const sCny = emptyExecSummary();
      await runExecutorForEvent(depositEv(t6.id, u6.id, 'cur-miss', 'CNY'), sCny);
      assert.equal(sCny.granted, 0, '限 USDT 的活动对人民币充值也发了 —— 条件形同虚设');
      // **老事件缺这个键**(additive optional):方向必须是收紧,不是放行。
      const sLegacy = emptyExecSummary();
      await runExecutorForEvent(depositEv(t6.id, u6.id, 'cur-legacy', undefined), sLegacy);
      assert.equal(sLegacy.granted, 0, '不带币种的老事件命中了币种条件 —— 补漏回来的历史充值会被误判');
      ok('批3:充值币种真的参与判定(命中 / 不命中 / 老事件缺键都按收紧处理)');
    }

    {
      // ⑥b 游戏分类(命中方向)。**先读出这款游戏真实解析到哪个分类,再拿它配规则** ——
      // 把分类 key 写死在夹具里的话,内置分类改一次这条用例就红在一个与被测逻辑无关的地方。
      const t7 = await mkTenant('cat');
      const u7 = await prisma.user.create({
        data: { tenantId: t7.id, username: `cat-${t7.id.slice(-6)}`, passwordHash: 'x'.repeat(60) },
      });
      const { gameScopeOf } = await import('../src/lib/venues');
      const scope = await gameScopeOf(t7.id, 'dice', 'inhouse');
      assert.ok(scope.categoryKey, '前置:自研骰子解析不出一级分类 —— 夹具不足,下面这条会空转');
      // **投注事件至今是 v1**,规则的 minEventVersion 要跟着给 1;给 2 的话执行器直接跳过,
      // 而那条 skip 与「条件不满足」在断言上长得一模一样(都是 granted:0)。
      await mkRule(t7.id, BET_SCOPE_SPEC('event.category', scope.categoryKey!), 'EVENT', 'ACTIVE', { minEventVersion: 1 });

      const sCat = emptyExecSummary();
      await runExecutorForEvent(betEv(t7.id, u7.id, 'cat-hit'), sCat);
      assert.equal(sCat.granted, 1, `限「${scope.categoryKey}」分类的活动对骰子没发 —— 执行器没解析分类`);
      ok('批3:游戏分类真的参与判定(按真实解析值命中)');
    }

    {
      // ⑥c 不命中方向:一个不存在的分类 + 一个谁也归不上的场馆。**同一个租户放两条**是安全的,
      // 因为两条都不该发 —— 不存在「前一条先发了所以后一条没机会」这种掩盖。
      const t8 = await mkTenant('scope-miss');
      const u8 = await prisma.user.create({
        data: { tenantId: t8.id, username: `sm-${t8.id.slice(-6)}`, passwordHash: 'x'.repeat(60) },
      });
      const { gameScopeOf } = await import('../src/lib/venues');
      // 新租户一行场馆都没有 → 这款游戏未归属。**这一条是下面那条断言的前提**:
      // 不先确认它,「没发」可能只是因为场馆恰好匹配不上某一行(纪律 ②⁶)。
      assert.equal((await gameScopeOf(t8.id, 'dice', 'inhouse')).venueKey, null,
        '前置:新租户不该有场馆行(有的话下面验的就不是 fail-closed)');

      const rCatMiss = await mkRule(t8.id, BET_SCOPE_SPEC('event.category', 'no-such-category'), 'EVENT', 'ACTIVE', { minEventVersion: 1, priority: 50 });
      const rVenue = await mkRule(t8.id, BET_SCOPE_SPEC('event.venue', 'venue-anything'), 'EVENT', 'ACTIVE', { minEventVersion: 1, priority: 60 });

      await runExecutorForEvent(betEv(t8.id, u8.id, 'scope-miss'), emptyExecSummary());
      assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t8.id, ruleId: rCatMiss.id } }), 0,
        '限一个不存在的分类,活动照样发了 —— 分类条件没生效');
      assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t8.id, ruleId: rVenue.id } }), 0,
        '未归属的游戏命中了场馆条件 —— 那是 fail-open,活动会覆盖它本不该覆盖的游戏');
      ok('批3:分类 / 场馆都 fail-closed(归不上 = 不发,不是随便算一个)');
    }

    await sinceSection();

    // ── ⑤ 负向源码守卫:四个执行面都必须经同一个 player 上下文提供者 ────────────
    // 各写一份必然漂移,而漂移的方向没人看得见(影子与执行器不一致 = diff 判据失效)。
    const { readFile } = await import('node:fs/promises');
    const files = ['promoExecutor', 'promoSweepExecutor', 'promoInvocationExecutor'];
    for (const f of files) {
      const src = await readFile(new URL(`../src/lib/${f}.ts`, import.meta.url), 'utf8');
      assert.ok(/from '\.\/promoPlayerContext'/.test(src), `${f} 必须经 promoPlayerContext 取 player 上下文`);
    }
    ok(`单一取值面:${files.length} 个执行面都经 promoPlayerContext(不许各写一份)`);

    console.log(`\n✅ DSL 声明面↔执行面对齐 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
    // 上面那份手写清单漏了没有外键的表(`AnalyticsEvent` 每跑一次留十来条孤儿行):按 schema 枚举再清一遍并回查。
    await purgeTenants([...created, ...sinceTenants]);
    const left = (await countTenantRows([...created, ...sinceTenants])).filter((r) => r.count > 0);
    const tenantsLeft = await prisma.tenant.count({ where: { id: { in: [...created, ...sinceTenants] } } });
    console.log(`  夹具清理回查:残留表 ${left.length} 张 · 租户行 ${tenantsLeft}`);
    if (left.length > 0 || tenantsLeft > 0) throw new Error(`夹具残留:${JSON.stringify(left)} · 租户行 ${tenantsLeft}`);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
