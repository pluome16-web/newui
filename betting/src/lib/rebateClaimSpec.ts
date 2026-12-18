// 返水领取的**判定口径**(纯层:无 IO、无 server-only,所以能真跑单测)。
//
// 抽出来的理由是它错过一次:原判据写的是 `claimable >= min`,而门槛**可以配成 0**
// —— `0 >= 0` 为真,于是一个可领取 $0 的玩家看到一个亮着的「领取到余额」按钮,
// 点下去必然报错(2026-09-04 审计 #11)。这类边界 grep 源码永远证明不了:
// `>=` 这个符号在改坏前后长得一模一样,只有喂真实数据形状跑一遍才看得出来。
//
// ⚠️ 这只是**能不能点**的判定。真正的资损防线在 `rebateClaim.claimRebate` 的
// advisory lock + 锁内复检里,那一层不因为本函数返回 true 而放松。

/** 玩家现在能不能领:既要过门槛,又要真的有钱可领(门槛 0 时后者是唯一的闸)。 */
export function canClaimRebate(claimableCents: bigint, minClaimCents: bigint): boolean {
  return claimableCents > 0n && claimableCents >= minClaimCents;
}
