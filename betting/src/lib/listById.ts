// 按 id 拼接列表的两个纯函数(2026-12-24 从旧「交易记录」页 `(member)/wallet/WalletClient.tsx` 搬来,行为不变)。
// 旧页与 /v2 的列表(`src/lib/v2/loader.ts`)共用这一份;单测在 `test/walletHistoryList.test.ts`。

/**
 * 轮询刷新时,把「最新一页」并回**已经滚出来的那串**记录:
 * 同 id 的用新的覆盖(打款中 → 已到账),没见过的插到最前面。
 * 直接整段替换的话,玩家滑到第 5 屏时会被弹回第 1 屏 —— 这正是无限滚动最容易做错的地方。
 */
export function mergeById<T extends { id: string }>(prev: T[], incoming: T[]): T[] {
  const fresh = new Map(incoming.map((i) => [i.id, i]));
  const seen = new Set(prev.map((p) => p.id));
  return [
    ...incoming.filter((i) => !seen.has(i.id)),
    ...prev.map((p) => fresh.get(p.id) ?? p),
  ];
}

/** 加载更多:把下一页接到尾巴上,顺手去重(轮询与加载更多可能取到同一批)。 */
export function appendById<T extends { id: string }>(prev: T[], next: T[]): T[] {
  const seen = new Set(prev.map((p) => p.id));
  return [...prev, ...next.filter((n) => !seen.has(n.id))];
}
