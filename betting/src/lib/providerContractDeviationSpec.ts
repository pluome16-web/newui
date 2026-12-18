/**
 * 游戏供应商回调**与对接文档写法不一致、我方按兼容口径照常处理**的口径层
 * (纯函数、无 IO、无 `server-only`,单测直接喂数据跑)。
 *
 * 2026-09-15,战役「三方游戏修复」T01 · 裁决 D-258(EliteHubz 对接文档 v1.20.2 契约对照,
 * `docs/inventory/audit-2026-09-15-EliteHubz契约对照.md` §5 PO 拍板:**有歧义处只计数,不硬拒**)。
 *
 * ── 与另外两类是三件事,别合并成一行 ─────────────────────────────────────
 * · 未实现动词 = 对方在用我方**没实现**的能力,我方**拒**了;
 * · 回调被拒 = 对方**没进得了门**(鉴权 / 通道层),我方**拒**了;
 * · 契约偏离 = 对方进了门、我方**照常处理了**,但它的写法与文档对不上 —— 处置是整理进去函问清楚,
 *   问清之后再决定收紧还是放宽。混进前两行的话,运营会以为钱没进,而钱其实已经照常处理了。
 */

import type { OpsAlert } from './opsAlertSpec';
import { windowedSignalVerdict, type SignalCountState, type SignalVerdict } from './providerSignalSpec';

export type ContractDeviationReason =
  | 'reopen_type_15'
  | 'sign_alt_encoding'
  | 'win_without_bet'
  | 'complete_without_bet'
  | 'resettle_multiple_prior_wins';

/** 人话。**不写 markdown**。 */
export const CONTRACT_DEVIATION_LABEL: Record<ContractDeviationReason, string> = {
  reopen_type_15: '重开局 Type 写成 15(文档参数表写 18)',
  sign_alt_encoding: '验签按第二种编码才对上(空格编成加号)',
  win_without_bet: '派彩所在的局没有下注',
  complete_without_bet: '结算完成所在的局没有下注',
  resettle_multiple_prior_wins: '重新结算时局内有多笔未收回的派彩',
};

/** 我方这次是怎么处理的 + 要去函问什么。 */
export const CONTRACT_DEVIATION_HINT: Record<ContractDeviationReason, string> = {
  reopen_type_15: '已按重开局照常受理(文档 1867 行参数表是 18、1905 行示例是 15)。请在去函里确认对方实际发哪个值,确认后再收紧',
  sign_alt_encoding: '已照常受理。对方的签名是按「空格编加号、编码感叹号引号括号星号」算的(文档附录 C# / Go / PHP 样例的口径),与 JS 样例不同。请在去函里向对方要带空格的签名向量',
  win_without_bet: '已照常入账(文档没写派彩必须有下注)。请核对这一局对方为什么没有先发扣款,确认是免费旋转一类的合法形态,还是对方漏发',
  complete_without_bet: '已照常处理(文档没写完结必须有下注)。请核对这一局对方为什么没有先发扣款',
  resettle_multiple_prior_wins: '已按「只收回最后一笔派彩」处理。文档「退回前次派彩」没说是最后一笔还是全部,若对方指全部,玩家这一局会多拿。请在去函里确认口径',
};

export interface ContractDeviationSink {
  /** 这一家会出现的偏离原因。守卫按它逐条断言「代码里真的会记这一种」。 */
  reasons: readonly ContractDeviationReason[];
}

/** 键以字面量写、零 import 供应商常量(与另外两类的登记表同一先例)。 */
export const CONTRACT_DEVIATION_SINKS: Record<string, ContractDeviationSink> = {
  elitehubz: {
    reasons: ['reopen_type_15', 'sign_alt_encoding', 'win_without_bet', 'complete_without_bet', 'resettle_multiple_prior_wins'],
  },
};

export function contractDeviationStateKey(provider: string): string {
  return `${provider}:contract-deviation`;
}

// ── 服务状况页那一行(只在平台视图)──────────────────────────────────────────

export const CONTRACT_DEVIATION_SERVICE_KEY = 'providerContractDeviation';
export const CONTRACT_DEVIATION_WINDOW_MS = 24 * 3_600_000;
export const CONTRACT_DEVIATION_ROW_LABEL = { none: '无偏离', hit: '契约偏离' } as const;

export function contractDeviationVerdict(input: { byProvider: Record<string, SignalCountState | null>; now: number }): SignalVerdict {
  return windowedSignalVerdict({
    byProvider: input.byProvider,
    now: input.now,
    windowMs: CONTRACT_DEVIATION_WINDOW_MS,
    labels: CONTRACT_DEVIATION_ROW_LABEL,
    keyLabel: (k) => (CONTRACT_DEVIATION_LABEL as Record<string, string>)[k] ?? k,
    hitTail: '对方回调的写法与对接文档不一致,我方已按兼容口径照常处理(没有拒收、钱照常进出);请把这些写法整理进下一轮去函,确认后再定收紧还是放宽',
    neverText: '各家游戏方的回调写法都与对接文档一致',
  });
}

// ── 告警 ──────────────────────────────────────────────────────────────────────

export function contractDeviationAlert(
  provider: string, reason: ContractDeviationReason, state: SignalCountState,
  ctx: { action: string; roundRef?: string | null; txId?: string | null },
): OpsAlert {
  const where = [ctx.roundRef ? `局号 ${ctx.roundRef}` : '', ctx.txId ? `交易号 ${ctx.txId}` : ''].filter(Boolean).join(' ');
  return {
    key: `provider.contract_deviation.${provider}.${reason}`,
    severity: 'warn',
    title: `${provider} 回调与文档不一致:${CONTRACT_DEVIATION_LABEL[reason]}`,
    // 只放平台级事实(供应商 / 原因 / 动作 / 对方的局号交易号)—— 不带租户与玩家。
    detail: `游戏方 ${provider} 的回调(${ctx.action || '?'}${where ? `,${where}` : ''})与对接文档写法不一致:${CONTRACT_DEVIATION_LABEL[reason]}。`
      + `${CONTRACT_DEVIATION_HINT[reason]}。该原因累计 ${state.byVerb[reason] ?? 1} 次,这一家累计 ${state.total} 次。`
      + '详情见平台后台「服务状况」页的「游戏方契约偏离」那一行。',
    href: '/platform/services',
  };
}
