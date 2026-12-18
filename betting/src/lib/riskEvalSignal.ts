import 'server-only';
import { recordProviderSignal, readProviderSignalStates } from './providerSignal';
import {
  riskEvalStateKey, riskEvalAlertKey, riskEvalAlertTitle, riskEvalAlertDetail, riskEvalErrorSummary,
  RISK_EVAL_STAGE_LABEL, type RiskEvalStage, type RiskEvalState,
} from './riskEvalSignalSpec';

/**
 * 「风控判定在请求路径上出错了」的**唯一记录点**(2026-09-18,战役「风控与审计整改」T07 · 盘点 #15)。
 *
 * 下注(自研 / 六合彩 / 两家三方)、大额中奖、充值入账、退单这些调用点的出错分支**只调它**
 * (守卫 `test/riskEvalSignal.test.ts` 按登记表逐个钉);提现接口在「写入失败条数 > 0」时也记一次。
 *
 * 读 → 加一 → 写 → 节流告警这一串在中性出口 `providerSignal`(与供应商三类共用),口径由那里承担:
 * **绝不把异常抛回调用方** —— 下注、派彩、入账照常,记不下来也只在日志留一行;
 * 告警走 `opsAlert` 节流,锚 = 租户 + 环节(同一件事 6 小时提醒一次,不是每笔都打)。
 *
 * 这里额外打一行 `console.error`:计数只说「坏了几次」,**坏在哪**要看这一行的错误原文。
 * 原来那些空 `catch` 连这一行都没有。
 */
export async function noteRiskEvalFailure(stage: RiskEvalStage, tenantId: string, err: unknown): Promise<void> {
  try {
    console.error(`[riskEvalFailure] 风控判定出错 tenant=${tenantId} stage=${stage}(${RISK_EVAL_STAGE_LABEL[stage]}):`, riskEvalErrorSummary(err));
  } catch { /* 日志本身不许反噬调用方 */ }
  await recordProviderSignal({
    stateKey: riskEvalStateKey(tenantId),
    countKey: stage,
    alert: (next) => ({
      key: riskEvalAlertKey(tenantId, stage),
      severity: 'warn',
      title: riskEvalAlertTitle(stage),
      detail: riskEvalAlertDetail(tenantId, stage, next, err),
      href: '/admin/services',
    }),
    logTag: 'riskEvalFailure',
  });
}

/**
 * 一批租户的计数一次读回(服务状况页那一行用)。键集由调用方给 ——
 * 租户视图只传**会话里的**本租户,平台视图传全部租户;这里不自己枚举租户。
 */
export async function readRiskEvalStates(tenantIds: string[]): Promise<Record<string, RiskEvalState | null>> {
  const m = await readProviderSignalStates(tenantIds.map(riskEvalStateKey));
  return Object.fromEntries(tenantIds.map((id) => [id, m.get(riskEvalStateKey(id)) ?? null]));
}
