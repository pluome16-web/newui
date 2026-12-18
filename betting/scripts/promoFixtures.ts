import { compileGraph, defaultValues, emptyGlobals, type Block, type BlockValue, type Globals, type RuleGraph } from '../src/lib/promoBlocks';
import { parseRuleSpec } from '../src/lib/promoRules';

// E2E 用的**活动配置工厂**(2026-09-11:模板层随积木台退役,这里接替它在测试里的角色)。
//
// ── 为什么不手写 spec ────────────────────────────────────────────────────
// 手写的话,测的是一份**运营永远配不出来的形状** —— 而运营配得出来的形状由积木台决定。
// 所以这里一律**走真正的编译器**(`compileGraph`):积木图 → 配置,与运营点保存那一刻
// 走的是同一段代码。哪天积木层与 DSL 漂了,这些工厂当场炸,而不是让 E2E 在一份
// 早已不可能出现的配置上继续全绿。
//
// 每个工厂产出之前都过一遍 `parseRuleSpec` —— 造得出来但过不了闸的配置,
// 拿去跑 E2E 只会把「产品缺陷」与「夹具写错」混在一起。

const blk = (type: string, values: Record<string, BlockValue> = {}): Block =>
  ({ id: `${type}-${Math.random().toString(36).slice(2, 8)}`, type, values: { ...defaultValues(type), ...values }, state: 'filled', guessed: [] });

// **底取 `emptyGlobals()`,不手抄一份** —— 手抄的那份在底栏加字段时不会红,
// 只会让夹具与真实默认值悄悄分叉。
const globals = (p: Partial<Globals> = {}): Globals => ({ ...emptyGlobals(), ...p });

function build(graph: RuleGraph, label: string): unknown {
  const spec = compileGraph(graph);
  const parsed = parseRuleSpec(spec);
  if (!parsed.ok) throw new Error(`夹具「${label}」产出的配置过不了 DSL 校验:${parsed.issues.join(';')}`);
  return spec;
}

const LOCKED = {
  wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES',
  expiryDays: 7, maxConvertCents: null,
} as const;

export interface WindowOpt { startsAt?: string | null; endsAt?: string | null }

/** 充值按比例送(封顶)。`firstOnly` = 只认账户第 1 笔充值。 */
export function depositPercentSpec(o: {
  percent?: number; capCents?: string; minDepositCents?: number | null;
  firstOnly?: boolean; perUserMax?: number | null; perUserPeriod?: Globals['perUserPeriod'];
  wageringBasis?: 'BONUS' | 'DEPOSIT' | 'DEPOSIT_PLUS_BONUS'; wageringMultiplier?: number;
  maxConvertCents?: string | null;
} & WindowOpt = {}): unknown {
  const blocks: Block[] = [blk('trigger.deposit')];
  if (o.firstOnly) blocks.push(blk('cond:event.depositIndex', { op: 'eq', value: 1 }));
  if (o.minDepositCents != null && o.minDepositCents > 0) {
    blocks.push(blk('cond:event.usdCents', { op: 'gte', value: o.minDepositCents }));
  }
  blocks.push(blk('reward.bonus', {
    ...LOCKED,
    ...(o.wageringBasis ? { wageringBasis: o.wageringBasis } : {}),
    ...(o.wageringMultiplier ? { wageringMultiplier: o.wageringMultiplier } : {}),
    ...(o.maxConvertCents !== undefined ? { maxConvertCents: o.maxConvertCents } : {}),
    formula: 'percentOf', percent: o.percent ?? 50, capCents: o.capCents ?? '10000',
  }));
  return build({
    blocks,
    globals: globals({
      startsAt: o.startsAt ?? null, endsAt: o.endsAt ?? null,
      perUserMax: o.perUserMax === undefined ? (o.firstOnly ? 1 : null) : o.perUserMax,
      perUserPeriod: o.perUserPeriod ?? null,
    }),
  }, '充值按比例');
}

/** 充值按金额分档送。 */
export function depositTieredSpec(o: {
  tiers?: Array<{ minCents: number; bonusCents: number }>; firstOnly?: boolean; perUserMax?: number | null;
} & WindowOpt = {}): unknown {
  const blocks: Block[] = [blk('trigger.deposit')];
  if (o.firstOnly) blocks.push(blk('cond:event.depositIndex', { op: 'eq', value: 1 }));
  blocks.push(blk('reward.bonus', {
    ...LOCKED, formula: 'tiered',
    tiers: o.tiers ?? [{ minCents: 10000, bonusCents: 1000 }, { minCents: 50000, bonusCents: 6000 }],
  }));
  return build({
    blocks,
    globals: globals({
      startsAt: o.startsAt ?? null, endsAt: o.endsAt ?? null,
      perUserMax: o.perUserMax === undefined ? (o.firstOnly ? 1 : null) : o.perUserMax,
    }),
  }, '充值分档');
}

/** 前 N 笔充值递减送。 */
export function depositLadderSpec(o: {
  percents?: number[]; capCents?: string | null; perUserMax?: number | null;
} & WindowOpt = {}): unknown {
  return build({
    blocks: [
      blk('trigger.deposit'),
      blk('reward.bonus', {
        ...LOCKED, formula: 'ladder',
        percents: o.percents ?? [50, 30, 20],
        capCents: o.capCents === undefined ? '10000' : (o.capCents ?? ''),
      }),
    ],
    globals: globals({ startsAt: o.startsAt ?? null, endsAt: o.endsAt ?? null, perUserMax: o.perUserMax ?? null }),
  }, '充值递减');
}

/** 亏损返现(周期结算)。`cash: true` = 免打码现金,`false` = 锁定奖金。 */
export function cashbackSpec(o: {
  cash?: boolean; percent?: number; capCents?: string; period?: 'DAILY' | 'WEEKLY'; minBasisCents?: string;
} & WindowOpt = {}): unknown {
  const reward = o.cash === false
    ? blk('reward.bonus', { ...LOCKED, formula: 'percentOf', percent: o.percent ?? 10, capCents: o.capCents ?? '10000' })
    : blk('reward.cash', { formula: 'percentOf', percent: o.percent ?? 10, capCents: o.capCents ?? '10000' });
  return build({
    blocks: [
      blk('trigger.sweep', { period: o.period ?? 'WEEKLY', minBasisCents: o.minBasisCents ?? '' }),
      reward,
    ],
    globals: globals({ startsAt: o.startsAt ?? null, endsAt: o.endsAt ?? null }),
  }, '亏损返现');
}

/** 手动发放(固定金额锁定奖金)。 */
export function manualSpec(o: { amountCents?: string; oncePerUser?: boolean } & WindowOpt = {}): unknown {
  return build({
    blocks: [blk('trigger.manual'), blk('reward.bonus', { ...LOCKED, formula: 'fixed', amountCents: o.amountCents ?? '1000' })],
    globals: globals({
      startsAt: o.startsAt ?? null, endsAt: o.endsAt ?? null,
      perUserMax: o.oncePerUser ? 1 : null,
    }),
  }, '手动发放');
}

/** 限时投注加奖(每注结算触发)。**必须有起点与限领**,这是 DSL 的硬闸。 */
export function betSpec(o: {
  games?: string[]; winOnly?: boolean; minBetCents?: number; percent?: number; capCents?: string;
  perUserMax?: number; perUserPeriod?: Globals['perUserPeriod']; startsAt?: string; endsAt?: string | null;
} = {}): unknown {
  const blocks: Block[] = [blk('trigger.bet')];
  if (o.games?.length) blocks.push(blk('cond:event.game', { op: 'in', value: o.games }));
  if (o.winOnly !== false) blocks.push(blk('cond:event.win', { op: 'eq', value: true }));
  if (o.minBetCents) blocks.push(blk('cond:event.betUsdCents', { op: 'gte', value: o.minBetCents }));
  blocks.push(blk('reward.bonus', {
    ...LOCKED, wageringMultiplier: 1, formula: 'percentOf',
    percent: o.percent ?? 5, capCents: o.capCents ?? '2000',
  }));
  return build({
    blocks,
    globals: globals({
      startsAt: o.startsAt ?? new Date(Date.now() - 86_400_000).toISOString(),
      endsAt: o.endsAt ?? null,
      perUserMax: o.perUserMax ?? 5, perUserPeriod: o.perUserPeriod ?? 'day',
    }),
  }, '限时投注加奖');
}

/** 游戏挑战(带进度)。`kind` 见 `PROGRESS_KINDS`。 */
export function challengeSpec(o: {
  kind: 'winStreak' | 'loseStreak' | 'activeDays' | 'periodSum' | 'milestone';
  games?: string[]; target?: number; amountCents?: string; minBetCents?: number;
  period?: 'day' | 'week' | 'month'; basis?: 'count' | 'amount';
  perUserMax?: number; perUserPeriod?: Globals['perUserPeriod']; startsAt?: string; endsAt?: string | null;
}): unknown {
  const blocks: Block[] = [blk('trigger.bet')];
  if (o.games?.length) blocks.push(blk('cond:event.game', { op: 'in', value: o.games }));
  // 连输安慰奖必须有最低单注 —— 否则一分钱注连输就能白拿(DSL 硬闸)。
  if (o.minBetCents || o.kind === 'loseStreak') {
    blocks.push(blk('cond:event.betUsdCents', { op: 'gte', value: o.minBetCents ?? 100 }));
  }
  blocks.push(blk(`task:${o.kind}`, {
    target: o.target ?? (o.kind === 'periodSum' ? 10000 : 3),
    ...(o.kind === 'periodSum' ? { period: o.period ?? 'week', basis: o.basis ?? 'amount' } : {}),
  }));
  blocks.push(blk('reward.bonus', { ...LOCKED, wageringMultiplier: 1, formula: 'fixed', amountCents: o.amountCents ?? '2000' }));
  return build({
    blocks,
    globals: globals({
      startsAt: o.startsAt ?? '2020-01-01T00:00:00.000Z',
      endsAt: o.endsAt ?? null,
      perUserMax: o.perUserMax ?? 1, perUserPeriod: o.perUserPeriod ?? 'lifetime',
    }),
  }, `游戏挑战 ${o.kind}`);
}

/**
 * 「运营从积木台能配出来的那一组代表性活动」。
 *
 * 替代了旧的 `Object.entries(TEMPLATES)` 遍历:那时遍历的是**模板注册表**,
 * 现在遍历的是**这组代表形状** —— 它们覆盖四种触发 × 四种金额公式 × 两种发放动作。
 * 少一种形状就是「这类活动没人验过能不能存进去」,所以加积木时要回来加一行。
 */
export const REPRESENTATIVE_SPECS: ReadonlyArray<{ label: string; spec: () => unknown }> = [
  { label: '首充按比例', spec: () => depositPercentSpec({ firstOnly: true }) },
  { label: '每笔充值按比例', spec: () => depositPercentSpec() },
  { label: '首充分档', spec: () => depositTieredSpec({ firstOnly: true }) },
  { label: '每笔充值分档', spec: () => depositTieredSpec() },
  { label: '前 N 笔递减', spec: () => depositLadderSpec() },
  { label: '亏损返现(现金)', spec: () => cashbackSpec({ cash: true }) },
  { label: '亏损返现(锁定奖金)', spec: () => cashbackSpec({ cash: false }) },
  { label: '限时投注加奖', spec: () => betSpec() },
  { label: '连赢挑战', spec: () => challengeSpec({ kind: 'winStreak', games: ['dice'] }) },
  { label: '连输安慰', spec: () => challengeSpec({ kind: 'loseStreak', games: ['dice'] }) },
  { label: '连续活跃天', spec: () => challengeSpec({ kind: 'activeDays' }) },
  { label: '周期累计', spec: () => challengeSpec({ kind: 'periodSum' }) },
  { label: '里程碑', spec: () => challengeSpec({ kind: 'milestone' }) },
  { label: '手动发放', spec: () => manualSpec() },
];
