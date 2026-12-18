/**
 * 「快照读数」展示原语的判据层(纯函数,无 IO)。给后台任何"多久前刷新过一次"的
 * 只读数字用:对账页的 EXTERNAL 净头寸快照、偿付能力核对、账本自洽核对,
 * 以及平台偿付页的「最后核对」列(T17,PRD §5.4)。
 *
 * ── 为什么要判「已过期」(盘点 #4)─────────────────────────────────────────
 * 这些数字此前只显示**时刻**(`20:26:53`),不显示日期、也不判断新不新鲜 ——
 * 调度停了两天,页面读起来仍像今天刚核过。这里的判据是**超过 2 个运行周期**未刷新:
 * 一个周期内的滞后是正常延迟(上一轮还没到点),两个周期还没刷新就该有人去看了。
 *
 * ── 措辞与风控案件页的「N 分钟前」刻意各写一份,不共用 ────────────────────
 * 见 `riskDetailSpec.riskAgoText` 文件头同一条理由:场景不同(那边说的是案件从建立到
 * 最近一次命中,这里说的是数据快照的新鲜度),将来各自的边界值可能分别调整,
 * 共用会让两边互相牵制。
 */

/** 距今多久的人话:刚刚 / N 分钟前 / N 小时前 / N 天前。 */
export function snapshotAgoText(elapsedMs: number): string {
  if (elapsedMs < 60_000) return '刚刚';
  if (elapsedMs < 3_600_000) return `${Math.floor(elapsedMs / 60_000)} 分钟前`;
  if (elapsedMs < 86_400_000) return `${Math.floor(elapsedMs / 3_600_000)} 小时前`;
  return `${Math.floor(elapsedMs / 86_400_000)} 天前`;
}

/** 超过 2 个运行周期未刷新 = 已过期。 */
export function isSnapshotStale(elapsedMs: number, periodMs: number): boolean {
  return elapsedMs > periodMs * 2;
}
