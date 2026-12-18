// 「三方游戏里余额不足」信号的**判定口径**(无 IO;读写在 `lowBalanceSignal.ts`)。
//
// ── 这是什么(task-02,2026-09-05)────────────────────────────────────────────
// 三方游戏跑在跨源 iframe 里,画面里的「余额不足」由游戏自己画,我方页面收不到任何信号;
// 全屏态下连头部的「充值」按钮都看不见 —— 那一刻玩家零入口。
// 但**钱包被拒的那一笔本身就是最准的信号**:两家钱包 deduct 判定余额不足并抛错之前落一条,
// `/api/wallet` 把它回给**本人**,`GameWallet` 轮询到新信号就退全屏 + 弹充值。
//
// 三条口径,改之前先读:
//  ① **新鲜度 60 秒**:超过就不算「刚刚」—— 玩家 5 分钟前被拒过、现在刷新页面,不该再弹。
//  ② **同一玩家 60 秒内只算一次**:游戏会在余额不足后连续重试 deduct,一秒内可能来好几笔;
//     每笔都刷新 `at` 的话玩家会被弹窗连环轰炸,且关掉又弹。所以窗口内的重复**不覆盖**首次。
//  ③ **谁能看见由 (租户, 玩家) 双键决定**:信号里带 tenantId/userId,读侧必须两样都对上才回;
//     `SystemState` 是平台级表、没有租户列,作用域只能长在键与载荷上 —— 这就是 `visibleTo` 存在的理由。
//
// 为什么不用进程内 Map(派单给了两个选项):生产是多实例(Fly),写信号的是钱包回调那台,
// 读信号的是玩家轮询打到的那台,两台不一定是同一台 —— 进程内的话**多实例下永远不弹且零报错**。
// 落库一条 upsert,一次被拒最多一写,量与被拒次数同阶。

export const LOW_BALANCE_FRESH_MS = 60_000;

export interface LowBalanceSignal {
  tenantId: string;
  userId: string;
  /** 哪家钱包拒的(排障用;T08 负余额限玩也会调,provider 由调用方给) */
  provider: string;
  /** 被拒时刻,epoch ms */
  at: number;
}

/** `SystemState.key`。键里就带双作用域 —— 读侧按键取,天然拿不到别人的。 */
export function lowBalanceKey(tenantId: string, userId: string): string {
  return `lowbal:${tenantId}:${userId}`;
}

export function serializeSignal(s: LowBalanceSignal): string {
  return JSON.stringify(s);
}

/** 解析失败(旧形状/坏行)一律 null —— 读侧把它当「没有信号」,不抛。 */
export function parseSignal(raw: string | null | undefined): LowBalanceSignal | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<LowBalanceSignal>;
    if (typeof v.tenantId !== 'string' || typeof v.userId !== 'string' || typeof v.provider !== 'string') return null;
    if (typeof v.at !== 'number' || !Number.isFinite(v.at)) return null;
    return { tenantId: v.tenantId, userId: v.userId, provider: v.provider, at: v.at };
  } catch {
    return null;
  }
}

/** 口径 ①:`at` 在 (now − 60s, now] 之内才算「刚刚」。未来时刻(时钟漂)不算。 */
export function isFresh(at: number, now: number): boolean {
  return at <= now && now - at <= LOW_BALANCE_FRESH_MS;
}

/**
 * 口径 ②:已有一条**仍新鲜**的信号时,不再写。返回 true = 该写。
 * 「新鲜」用的是同一个 `isFresh`:61 秒后的下一次被拒会重新落一条(新的 `at`),玩家会再弹一次 —— 那是对的,他又撞上了。
 */
export function shouldRecord(prev: LowBalanceSignal | null, now: number): boolean {
  return prev === null || !isFresh(prev.at, now);
}

/**
 * 口径 ③:这条信号能不能给这个看的人。**两个键都要对上**;任一不对 → null。
 * 返回值是 ISO 串(给接口用),不新鲜也返回 null —— 接口层不必再判一次时间。
 */
export function visibleTo(
  sig: LowBalanceSignal | null,
  viewer: { tenantId: string; userId: string },
  now: number,
): string | null {
  if (!sig) return null;
  if (sig.tenantId !== viewer.tenantId || sig.userId !== viewer.userId) return null;
  if (!isFresh(sig.at, now)) return null;
  return new Date(sig.at).toISOString();
}

/**
 * 客户端判定:轮询拿到的 `lowBalanceAt` 是不是**没见过的新信号**。
 * `lastSeen` 是上一次处理过的值(含首屏基线)—— 同一条信号只弹一次,关掉弹窗后再轮询到同一个值不再弹。
 */
export function isNewSignal(lastSeen: string | null, incoming: string | null | undefined): incoming is string {
  return typeof incoming === 'string' && incoming.length > 0 && incoming !== lastSeen;
}
