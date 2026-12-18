import type { ContractFeeTerms, FiatChannelFact, TheirFactResult } from './fiatChannelAdapter';
import type { FiatJudgeOutcome } from './fiatReconSpec';
import { reconRuleOf } from './reconRuleRegistry';

/**
 * **法币通道费率核对(D21)· 判定纯层**(T10d,战役「对账优化」;台账 D-538)。无 IO、不带 `server-only`。
 * IO 层 `fiatRecon.ts` 在 D05 同一轮里对已查过的单调这里的结论落库,不许各自另判一遍。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` 维度表 D21:我方 = 通道实扣手续费,
 * 对方 = 合同费率 × 实付;逐笔,容差 1 分,四舍五入(§3.0.4);`fee_diff` 一般、不自愈。
 *
 * ── 与 D05 的手续费比较是两件事 ────────────────────────────────────────────────────
 * D05 比「我方入账时记的手续费 vs 对方事后查单返回的手续费」—— 测的是**回执有没有被改或记错**;
 * 本文件比「通道实扣的手续费 vs 合同说好的价」—— 测的是**通道有没有按合同扣费**。
 * 同一张单本轮 D05 已判手续费不一致时,本维度跳过(不让一张单同时出两张单,运营先处理回执那张)。
 *
 * ── 判定层不认识任何具体通道(PRD §2.7 实施约束 1,承重)──────────────────────────
 * 子通道编码与合同价快照在订单元数据里的哪个键,由通道适配器翻成通用字段
 * (`FiatChannelFact.subChannel` / `.contractFee`)再交进来;守卫
 * `test/fiatReconSpecChannelNeutral.test.ts` 把本文件列在扫描面里。
 */

/** 本维度建的差错单 dedupeKey 前缀:`D21:fee_diff:order:<订单 id>`(一张单一张,复现走 `openOrRecur` 的复现)。 */
export const D21_DEDUPE_PREFIX = 'D21:fee_diff:order:';

export function d21DedupeKey(orderId: string): string {
  return `${D21_DEDUPE_PREFIX}${orderId}`;
}

/** `ReconRun` / `ReconCircuitBreak` 的维度拼法:`D21:<通道>`(与 `D05:<通道>` 同一惯例)。 */
export function d21RunDimension(channel: string): string {
  return `D21:${channel}`;
}

/** 费率的分母:万分点。 */
const BPS_DENOMINATOR = 10_000n;

/**
 * 非负整数除法,按登记表的取整方式取到整数。今天只有「四舍五入(半分进位)」一种。
 * 参数都非负(实付、费率、固定费都 ≥ 0,由配置校验与快照读侧保证),所以不用处理负数的舍入方向。
 */
function roundDiv(num: bigint, den: bigint, rounding: 'half_up'): bigint {
  switch (rounding) {
    case 'half_up': return (num * 2n + den) / (den * 2n);
  }
}

/**
 * 合同费(最小单位)= 实付 × `rateBps` ÷ 10000(按 D21 登记的取整方式取到分)+ 每笔固定费。全程 BigInt。
 * 取整方式从规则登记表读(`reconRuleOf('D21').rounding`),不在这里另写。
 */
export function contractFeeMinor(paidMinor: bigint, terms: ContractFeeTerms): bigint {
  const rounding = reconRuleOf('D21').rounding ?? 'half_up';
  return roundDiv(paidMinor * terms.rateBps, BPS_DENOMINATOR, rounding) + terms.fixedMinor;
}

/** 本维度的容差(最小单位):从登记表读。 */
export function d21ToleranceMinor(): bigint {
  return reconRuleOf('D21').toleranceMinor;
}

/** 本轮 D05 是不是已经判了这张单「手续费不符」(是 → D21 本轮跳过)。 */
export function d05JudgedFeeMismatch(v: FiatJudgeOutcome | undefined): boolean {
  return !!v && v.outcome === 'mismatch' && v.field === 'fee';
}

/** 实扣手续费取自哪一方。 */
export type FeeSource = 'theirs' | 'ours';

const SOURCE_WORD: Record<FeeSource, string> = { theirs: '对方查单', ours: '我方入账记录' };

export type ContractFeeOutcome =
  /** 不是已入账的单(失败 / 过期没有扣费),不参与本维度。 */
  | { outcome: 'not_applicable' }
  /** 本轮 D05 已判手续费不符,本维度跳过。 */
  | { outcome: 'skipped'; reason: string }
  | { outcome: 'unresolvable'; reason: string }
  | { outcome: 'consistent'; contractMinor: bigint; chargedMinor: bigint; paidMinor: bigint; source: FeeSource }
  | {
    outcome: 'mismatch'; kind: 'fee_diff';
    contractMinor: bigint; chargedMinor: bigint; paidMinor: bigint; source: FeeSource;
    /** **实扣 − 合同价**(我方 − 对方,与 PRD 维度表同一方向):正 = 通道多扣,负 = 通道少扣。 */
    diffMinor: bigint;
    detail: string;
  };

/** 取「实扣手续费 + 它对应的实付」:优先对方查单,拿不到用我方入账时记下的;两边都没有 = `null`。 */
function chargedFeeOf(ours: FiatChannelFact, theirs: TheirFactResult | undefined): { fee: bigint; paid: bigint | null; source: FeeSource } | null {
  const t = theirs && theirs.ok && theirs.fact.status === 'succeeded' ? theirs.fact : null;
  if (t && t.feeMinor !== null) return { fee: t.feeMinor, paid: t.paidMinor ?? ours.paidMinor, source: 'theirs' };
  if (ours.feeMinor !== null) return { fee: ours.feeMinor, paid: ours.paidMinor ?? t?.paidMinor ?? null, source: 'ours' };
  return null;
}

function pctText(rateBps: bigint): string {
  return `${rateBps / 100n}.${(rateBps % 100n).toString().padStart(2, '0')}%`;
}

/**
 * 一张单的费率核对。
 *
 * - 我方不是已入账 → 不参与(`not_applicable`);
 * - 本轮 D05 已判这张单手续费不符 → 跳过(`skipped`),只留 D05 那一张;
 * - 没有合同价快照 → 核不了(不读当前配置顶替,见文件头);
 * - 实扣手续费:优先本轮对方查单给的,拿不到用我方入账时记下的;两边都没有(运营「确认到账」路径)→ 核不了;
 * - 实付与实扣手续费**取同一方**(通道按它收到的实付扣费);那一方没有实付时用另一方的;都没有 → 核不了;
 * - |实扣 − 合同价| > 容差(1 分)→ `fee_diff`;否则一致。
 *
 * **不依赖 D05 的判定走向**:D05 在实付不一致时提前返回,本函数照样按自己的逻辑判。
 */
export function judgeContractFee(input: {
  ours: FiatChannelFact;
  theirs: TheirFactResult | undefined;
  d05FeeMismatch: boolean;
}): ContractFeeOutcome {
  const { ours, theirs } = input;
  if (ours.status !== 'succeeded') return { outcome: 'not_applicable' };
  if (input.d05FeeMismatch) {
    return { outcome: 'skipped', reason: '本轮逐笔复核已判这张单手续费不符(回执不一致),费率核对跳过,先处理那一张' };
  }
  const terms = ours.contractFee ?? null;
  if (!terms) return { outcome: 'unresolvable', reason: '无合同价快照(下单时该子通道没配合同费率,或是合同费率上线前的老单)' };
  const charged = chargedFeeOf(ours, theirs);
  if (!charged) return { outcome: 'unresolvable', reason: '对方查单与我方入账都没有手续费记录,无法核费率' };
  if (charged.paid === null) return { outcome: 'unresolvable', reason: '没有实付金额,无法按合同价算手续费' };

  const contractMinor = contractFeeMinor(charged.paid, terms);
  const diffMinor = charged.fee - contractMinor;
  const abs = diffMinor < 0n ? -diffMinor : diffMinor;
  const base = { contractMinor, chargedMinor: charged.fee, paidMinor: charged.paid, source: charged.source };
  if (abs <= d21ToleranceMinor()) return { outcome: 'consistent', ...base };
  const sub = ours.subChannel ? `子通道 ${ours.subChannel} · ` : '';
  return {
    outcome: 'mismatch', kind: 'fee_diff', ...base, diffMinor,
    detail: `${sub}实扣手续费 ${charged.fee.toString()} 分(取自${SOURCE_WORD[charged.source]}),`
      + `按合同价应为 ${contractMinor.toString()} 分(实付 ${charged.paid.toString()} 分 × ${pctText(terms.rateBps)} + 每笔 ${terms.fixedMinor.toString()} 分),`
      + `${diffMinor > 0n ? '多扣' : '少扣'} ${abs.toString()} 分`,
  };
}
