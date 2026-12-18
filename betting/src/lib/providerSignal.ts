import 'server-only';
import { prisma } from './prisma';
import { fireAlert } from './opsAlert';
import type { OpsAlert } from './opsAlertSpec';
import { applySignalCount, parseSignalCountState, type SignalCountState } from './providerSignalSpec';

/**
 * 供应商信号的**唯一写入 / 读回出口**(2026-09-15,战役「三方游戏修复」T01 · D-258 ⑥)。
 *
 * 「未实现动词」「回调被拒」「契约偏离」三类都经这里:`SystemState` 计数 + `opsAlert` 节流告警。
 * 各类自己的记录函数只负责「键叫什么、告警怎么写」,不再各写一遍读 → 加一 → 写 → 告警。
 *
 * ── 三条口径(原样继承自 `providerUnsupported` 的第一版)────────────────────
 * ① **绝不把异常抛回调用方。** 调用点都在游戏方回调的请求路径上 —— 记不下来这件事,
 *    不该把一个本该回业务码的回调变成 500。失败只在服务端日志留一行。
 * ② **告警走 `opsAlert` 现成的节流,不自己写第二套**;节流锚由调用方给(每类按「供应商 + 计数键」)。
 *    这里的计数是「发生过几次」这个信号本身(页面要显示它),不参与节流判定。
 * ③ **只在事情已经发生之后调用**,不参与任何放行 / 拒收判定。
 *
 * ⚠️ 接受的风险:读 → 加一 → 写不是原子的,同一瞬间大量并发时次数会少记(信号仍在:至少记一次、告警照发)。
 */
export async function recordProviderSignal(args: {
  /** `SystemState` 里这一家这一类的键。 */
  stateKey: string;
  /** 计数键(动词 / 拒绝原因 / 偏离原因)。 */
  countKey: string;
  /** 写库之后再拼告警:正文要报累计次数,那个数只有写完才准。 */
  alert: (state: SignalCountState) => OpsAlert;
  /** 记不下来时日志里那一行的前缀。 */
  logTag: string;
}): Promise<void> {
  try {
    const row = await prisma.systemState.findUnique({ where: { key: args.stateKey }, select: { value: true } });
    const next = applySignalCount(parseSignalCountState(row?.value), args.countKey, new Date());
    const value = JSON.stringify(next);
    await prisma.systemState.upsert({ where: { key: args.stateKey }, update: { value }, create: { key: args.stateKey, value } });
    await fireAlert(args.alert(next));
  } catch (e) {
    console.error(`[${args.logTag}] 记录失败 key=${args.stateKey} count=${args.countKey}:`, e instanceof Error ? e.message : e);
  }
}

/** 一批键一次读回。读不到库时整批按「从来没发生过」返回(页面照常出行,不因此报错)。 */
export async function readProviderSignalStates(stateKeys: string[]): Promise<Map<string, SignalCountState | null>> {
  const rows = await prisma.systemState.findMany({
    where: { key: { in: stateKeys } },
    select: { key: true, value: true },
  }).catch(() => []);
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  return new Map(stateKeys.map((k) => [k, parseSignalCountState(byKey.get(k))]));
}
