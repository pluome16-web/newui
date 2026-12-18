import 'server-only';
import { recordProviderSignal, readProviderSignalStates } from './providerSignal';
import {
  inboundRejectStateKey, inboundRejectAlertKey, inboundRejectAlertTitle, inboundRejectAlertDetail,
  type InboundRejectReason, type InboundRejectState,
} from './providerInboundRejectSpec';

/**
 * 「游戏方的钱包回调在进门之前就被拒了」的**唯一记录点**(2026-09-15,战役「三方游戏修复」T01 · 盘点 #14)。
 *
 * 两家回调路由里,鉴权 / 通道层的**每一条**拒绝分支都经这里(守卫 `test/providerInboundReject.test.ts`
 * 逐分支钉)。EliteHubz 的批量两段地址经兜底入口原样交给单段入口,同一份拒绝分支,自然覆盖。
 *
 * 读 → 加一 → 写 → 节流告警这一串在中性出口 `providerSignal`(三类共用,D-258 ⑥),口径由那里承担:
 * **绝不把异常抛回调用方**(记不下来也不许把拒绝变成 500)· 告警走 `opsAlert` 节流,锚 = 供应商 + 原因 ·
 * 只在拒绝已经决定之后调用。
 */
export async function recordInboundReject(
  provider: string, reason: InboundRejectReason, ctx: { action: string; ip: string | null },
): Promise<void> {
  await recordProviderSignal({
    stateKey: inboundRejectStateKey(provider),
    countKey: reason,
    alert: (next) => ({
      key: inboundRejectAlertKey(provider, reason),
      severity: 'warn',
      title: inboundRejectAlertTitle(provider, reason),
      detail: inboundRejectAlertDetail(provider, reason, next, ctx),
      href: '/platform/services',
    }),
    logTag: 'providerInboundReject',
  });
}

/** 各家计数一次读回(平台服务状况页那一行用)。键集由调用方给(来自 `INBOUND_REJECT_SINKS`)。 */
export async function readInboundRejectStates(providers: string[]): Promise<Record<string, InboundRejectState | null>> {
  const m = await readProviderSignalStates(providers.map(inboundRejectStateKey));
  return Object.fromEntries(providers.map((p) => [p, m.get(inboundRejectStateKey(p)) ?? null]));
}
