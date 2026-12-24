// 站内信的显示口径(纯函数)。旧站消息页与新版 `/v2/messages` 共用这一份。

/** 「来自」显示谁:平台发的一律写「平台」,本站运营发的写发信人的署名。 */
export function senderText(n: { senderType: string; senderLabel: string }): string {
  return n.senderType === 'PLATFORM' ? '平台' : n.senderLabel;
}

/** 把这几封(或全部)显示成已读。标记接口成功后先改画面,不等重取回来。 */
export function withRead<T extends { id: string; read: boolean }>(items: readonly T[], ids: readonly string[] | 'all'): T[] {
  return items.map((n) => (ids === 'all' || ids.includes(n.id) ? { ...n, read: true } : n));
}
