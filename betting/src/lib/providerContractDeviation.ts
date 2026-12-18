import 'server-only';
import { recordProviderSignal, readProviderSignalStates } from './providerSignal';
import {
  contractDeviationStateKey, contractDeviationAlert,
  type ContractDeviationReason,
} from './providerContractDeviationSpec';
import type { SignalCountState } from './providerSignalSpec';

/**
 * 「游戏方回调与文档写法不一致、我方已按兼容口径照常处理」的**唯一记录点**
 * (2026-09-15,战役「三方游戏修复」T01 · D-258)。计数与节流告警走中性出口 `providerSignal`。
 *
 * ⚠️ 只在**已经照常处理**的分支上调用(兼容口径命中之后)。它不参与任何放行 / 拒收判定;
 * 记不下来绝不抛 —— 那会把一笔已经照常受理的回调变成 500。
 */
export function recordContractDeviation(
  provider: string, reason: ContractDeviationReason,
  ctx: { action: string; roundRef?: string | null; txId?: string | null },
): Promise<void> {
  return recordProviderSignal({
    stateKey: contractDeviationStateKey(provider),
    countKey: reason,
    alert: (state) => contractDeviationAlert(provider, reason, state, ctx),
    logTag: 'providerContractDeviation',
  });
}

/** 各家计数一次读回(平台服务状况页那一行用)。 */
export async function readContractDeviationStates(providers: string[]): Promise<Record<string, SignalCountState | null>> {
  const m = await readProviderSignalStates(providers.map(contractDeviationStateKey));
  return Object.fromEntries(providers.map((p) => [p, m.get(contractDeviationStateKey(p)) ?? null]));
}
