/**
 * 「风控判定在请求路径上出错了」的口径层(纯函数、无 IO、无 `server-only`,单测直接喂数据跑)。
 *
 * 2026-09-18,战役「风控与审计整改」T07 · 盘点 `audit-2026-09-18-风控与审计` #15。
 *
 * ── 这一层为什么存在 ──────────────────────────────────────────────────────
 * 风控判定挂在下注、派彩、充值入账、退单的请求路径上,每一处外面都包着空的 `catch`:
 * 判定出错绝不能打断玩家的下注 / 入账,这一半是对的;而另一半 —— **不留痕** —— 让
 * 「风控某一环坏了」与「玩家都很守规矩」在后台长得一模一样(都是零告警、服务状况全绿)。
 * 这里把出错按**租户 × 环节**计数,服务状况页据此亮黄。
 *
 * ── 与既有件共用什么、刻意不同什么(合入清单第 6 条)────────────────────────
 * · **共用**:计数的形状与累加(`providerSignalSpec.applySignalCount` / `parseSignalCountState`)·
 *   24 小时窗口判黄与说明列句式(`windowedSignalVerdict`)· 写入与节流告警出口(`providerSignal.recordProviderSignal`)。
 *   计数口径与「游戏方回调被拒」完全一致:累计次数永不清零,**标黄只看最近一次在不在窗口里**。
 * · **刻意不同**:存储键按**租户**分(`risk-eval-failure:<tenantId>`),计数键是环节;
 *   页面上租户视图只读本租户那一个键,平台视图读全部租户 —— 供应商那三类是平台级的,这一类是租户的事。
 * · **收敛条件**:批 2 的「未判信号」(T25)把出错做成逐笔的结构化记录之后,本行改读那张表,这里的计数退休。
 */

import type { CronStatus } from './cronSpec';
import { windowedSignalVerdict, type SignalCountState } from './providerSignalSpec';
import { riskTypeLabel } from './riskTypeLabels';

// ── 环节 ────────────────────────────────────────────────────────────────────

export type RiskEvalStage = 'bet' | 'big_win' | 'deposit' | 'chargeback' | 'withdrawal_write';

/** 人话。**不写 markdown**(服务状况页与告警通道都不解析它)。 */
export const RISK_EVAL_STAGE_LABEL: Record<RiskEvalStage, string> = {
  bet: '下注',
  // 与风控类型「大额中奖」是同一件事,名字从登记表取,不抄第二份(`test/riskTypeLabels.test.ts`)
  big_win: riskTypeLabel('big_win'),
  deposit: '充值',
  chargeback: '退单',
  withdrawal_write: '提现写入失败',
};

/** 每个环节坏了意味着什么(进告警正文)。说得出「漏掉的是哪一类告警」,运营才知道该补看什么。 */
export const RISK_EVAL_STAGE_HINT: Record<RiskEvalStage, string> = {
  bet: '大额投注、高频投注这两类告警在出错期间不会产生,下注本身照常成功',
  big_win: '大额中奖(庄家敞口预警)在出错期间不会产生,派彩本身照常到账',
  deposit: '大额充值、短时多笔充值这类告警在出错期间不会产生,充值本身照常入账',
  chargeback: '退单相关告警在出错期间不会产生,退单冲正本身照常完成',
  withdrawal_write: '提现风控已经判出要人工审核,但标记或告警没写进去 —— 该笔已按兜底原因留在待审核,请到提现审核页核对',
};

// ── 计数状态(存 `SystemState[risk-eval-failure:<tenantId>]`)─────────────────────

export function riskEvalStateKey(tenantId: string): string {
  return `risk-eval-failure:${tenantId}`;
}

/** 计数形状与供应商三类共用一份;`byVerb` 的键在这里是环节。 */
export type RiskEvalState = SignalCountState;

// ── 服务状况页那一行(租户视图 + 平台视图)────────────────────────────────────

export const RISK_EVAL_SERVICE_KEY = 'riskEvalFailure';

/** 与供应商那几行同一个时间尺度:运营看相邻几行时用的是同一把尺子。 */
export const RISK_EVAL_WINDOW_MS = 24 * 3_600_000;

/** 这一行自带的标签词。**说明列必须以这个词开头**(守卫钉)。 */
export const RISK_EVAL_ROW_LABEL = {
  none: '判定正常',
  hit: '判定出错',
} as const;

export interface RiskEvalVerdict {
  status: CronStatus;
  label: string;
  detail: string;
}

/**
 * 两态,没有第三态:近 24h 出过错 → 黄;没有 → 绿(「从来没有」与「有过但已过去」说明列分得开)。
 * **不许出 down**:判定出错时业务照常,不是「某个进程停了」,套上「停止」会让运营去找一个不存在的进程。
 *
 * `byTenant` 的键是**页面上怎么称呼这个租户**(租户视图给「本站」,平台视图给租户标识)——
 * 这里不认识租户,只负责按窗口判、按环节说。
 */
export function riskEvalVerdict(input: { byTenant: Record<string, RiskEvalState | null>; now: number }): RiskEvalVerdict {
  return windowedSignalVerdict({
    byProvider: input.byTenant,
    now: input.now,
    windowMs: RISK_EVAL_WINDOW_MS,
    labels: RISK_EVAL_ROW_LABEL,
    keyLabel: (k) => (RISK_EVAL_STAGE_LABEL as Record<string, string>)[k] ?? k,
    hitTail: '这几个环节的风控判定出过错,出错期间对应的风控告警不会产生(业务本身照常);零告警不代表没有可疑行为,请查服务端日志里「风控判定出错」那几行',
    neverText: '下注、大额中奖、充值、退单、提现写入这几个环节的风控判定都没有出过错',
  });
}

// ── 告警(走 opsAlert 现成的节流,不自己写第二套)──────────────────────────────

/**
 * 节流锚 = **租户 + 环节**:判定一坏往往是每笔都坏,同一件事按 warn 档 6 小时提醒一次;
 * 换一个环节算另一件事,不会被上一条吃掉。
 */
export function riskEvalAlertKey(tenantId: string, stage: RiskEvalStage): string {
  return `risk.eval_failure.${tenantId}.${stage}`;
}

export function riskEvalAlertTitle(stage: RiskEvalStage): string {
  return `风控判定出错:${RISK_EVAL_STAGE_LABEL[stage]}`;
}

/** 错误摘要只取首行、截断 —— 堆栈与长报文不进告警通道。 */
export function riskEvalErrorSummary(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const first = raw.split('\n')[0] ?? '';
  return first.length > 200 ? `${first.slice(0, 200)}…` : first;
}

/** 告警正文。**不放玩家数据**:只有租户、环节、累计次数与错误摘要。 */
export function riskEvalAlertDetail(tenantId: string, stage: RiskEvalStage, state: RiskEvalState, err: unknown): string {
  return `租户 ${tenantId} 的风控判定在「${RISK_EVAL_STAGE_LABEL[stage]}」环节出错:${riskEvalErrorSummary(err) || '(无错误信息)'}。`
    + `${RISK_EVAL_STAGE_HINT[stage]}。该环节累计 ${state.byVerb[stage] ?? 1} 次,这个租户累计 ${state.total} 次。`
    + '详情见后台「服务状况」页的「风控判定」那一行。';
}
