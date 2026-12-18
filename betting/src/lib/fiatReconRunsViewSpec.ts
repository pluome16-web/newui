import {
  RUNS_MAX_SPAN_DAYS, RUNS_DEFAULT_SPAN_DAYS, RUN_TRIGGER_LABEL,
  resolveRunsRange, reconRunState, reconRunCoverage, type RunsRange, type ReconRunState,
} from './reconRunsViewSpec';

/**
 * **法币渠道对账页 · 逐笔复核 / 余额粗核 / 费率核对三个页签的读侧口径 · 纯层**(T11b,战役「对账优化」,台账 D-550)。
 * 无 IO、不带 `server-only`:接口(`/api/admin/reconciliation/fiat/runs`)、IO 层 `fiatReconRunsView.ts`、
 * 页面与 E2E 读同一份。
 *
 * ── 与通道无关的一半已抽到 `reconRunsViewSpec.ts`(T9a,D-569 第 4 条)───────────────────
 * 取最新一行 · 标签态 · 覆盖率 · 起止校验 · 日期加减 · 轮次中文 —— 加密渠道对账页读同一份。这里只留
 * **法币自己的维度白名单**,其余原名重新导出(调用方与 `test/fiatReconRunsViewSpec.test.ts` 不用改 import)。
 *
 * 这里**不做判定**:一致 / 不符 / 核不了 / 待判四个数是 D05 / D06 / D21 那一轮自己落进 `ReconRun` 的。
 */

/** 三个页签各读一个维度前缀;`ReconRun.dimension` = `<前缀>:<通道>`。白名单之外一律 400。 */
export const FIAT_RUN_DIMENSIONS = ['D05', 'D06', 'D21'] as const;
export type FiatRunDimension = typeof FIAT_RUN_DIMENSIONS[number];

export function isFiatRunDimension(x: unknown): x is FiatRunDimension {
  return typeof x === 'string' && (FIAT_RUN_DIMENSIONS as readonly string[]).includes(x);
}

// ── 以下全部是通用层的原名重新导出(行为不变)──────────────────────────────────────────
export { addDays, latestRunPerWindowTrigger, type RunRowKey } from './reconRunsViewSpec';
/** 一次最多查多少个窗口日(含两端)。 */
export const FIAT_RUNS_MAX_SPAN_DAYS = RUNS_MAX_SPAN_DAYS;
/** 不给日期时默认最近多少个窗口日(含今天)。 */
export const FIAT_RUNS_DEFAULT_SPAN_DAYS = RUNS_DEFAULT_SPAN_DAYS;
export type FiatRunsRange = RunsRange;
/** 法币页签的「今天」按通道日切(见 `fiat/runs/route.ts`)。 */
export const resolveFiatRunsRange = resolveRunsRange;
/** 轮次中文:与 `fiatRecon.ts` 写进差错单快照的那一句是**同一个对象**(D-561 收掉手抄)。 */
export const FIAT_RUN_TRIGGER_LABEL = RUN_TRIGGER_LABEL;
export type FiatRunState = ReconRunState;
export const fiatRunState = reconRunState;
export const fiatRunCoverage = reconRunCoverage;
