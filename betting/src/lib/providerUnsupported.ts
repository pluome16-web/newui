import 'server-only';
import { recordProviderSignal, readProviderSignalStates } from './providerSignal';
import {
  unsupportedStateKey, verbLabel,
  unsupportedAlertKey, unsupportedAlertTitle, unsupportedAlertDetail,
  type UnsupportedState,
} from './providerUnsupportedSpec';

/**
 * 「游戏方打来了我方没有实现的动词」的**唯一记录点**(供应商接入面 task-09,盘点 #5)。
 *
 * 各家钱包回调路由的拒收分支全部经这里。各写一遍的形态就是盘点抓到的那个:
 * EliteHubz 写了一行 `console.log`(Fly 上不留),cryptogame 与 PP **连日志都没有** ——
 * 几家的「拒收」在页面上完全不可见,而这恰恰是接入面缺口最早显形的地方。
 *
 * ── 三条口径 ────────────────────────────────────────────────────────────────
 * ① **绝不把异常抛回调用方。** 调用点在钱包回调的请求路径上 —— 记不下来这件事,
 *    不该把一个本该返回「906 不支持」的回调变成 500。
 * ② **告警走 `opsAlert` 现成的节流,不自己写第二套。** 节流锚是「供应商 + 动词」(`unsupportedAlertKey`)。
 * ③ **不实现任何被拒的动词。** 记录 ≠ 受理。本函数**只在拒绝已经决定之后**被调用。
 *
 * 2026-09-15(T01 · D-258 ⑥):读 → 加一 → 写 → 告警这一串收进中性出口 `providerSignal`
 * (「回调被拒」「契约偏离」共用同一份),上面三条口径由那里承担;这里只剩本类的键与文案。
 *
 * ⚠️ **调用位置的硬约束**:只能放在**已经决定要拒**的那条分支里,且必然在幂等短路之后 ——
 * 未实现动词从来不会被受理,所以不存在「已受理的注重投被拒」那种分叉。**绝不许**把它变成一道前置检查。
 */
/**
 * `who`:聚合商回调里「是哪家游戏商、哪款游戏」(对方请求体原样传进来,在口径层收窄)。
 * 厂商进计数键(下架按游戏商下,PO 2026-10-07);游戏只进告警正文 —— 进计数键的话键集随游戏数膨胀。
 */
export async function recordUnsupported(
  provider: string, action: string, type?: number | null,
  who?: { vendor?: unknown; gameCode?: unknown },
): Promise<void> {
  const verb = verbLabel(action, type, who?.vendor);
  await recordProviderSignal({
    stateKey: unsupportedStateKey(provider),
    countKey: verb,
    alert: (next) => ({
      key: unsupportedAlertKey(provider, verb),
      severity: 'warn',
      title: unsupportedAlertTitle(provider, verb),
      detail: unsupportedAlertDetail(provider, verb, next, who?.gameCode),
      href: '/admin/services',
    }),
    logTag: 'providerUnsupported',
  });
}

/**
 * 各家的计数一次读回(服务状况页那一行用)。
 * 键集由调用方给(来自 `UNSUPPORTED_SINKS`)—— 这里不自己枚举供应商,免得与登记表漂成两份。
 */
export async function readUnsupportedStates(providers: string[]): Promise<Record<string, UnsupportedState | null>> {
  const m = await readProviderSignalStates(providers.map(unsupportedStateKey));
  return Object.fromEntries(providers.map((p) => [p, m.get(unsupportedStateKey(p)) ?? null]));
}
