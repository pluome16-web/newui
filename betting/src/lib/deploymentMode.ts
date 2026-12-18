/**
 * 部署模式的**唯一判定**(纯函数,无 IO)。
 *
 * 两种模式:中心托管(默认)= 平台一套多品牌;自建 = 租户自己一台、平台只收对账数据。
 *
 * ── 为什么三方游戏在自建模式下必须整条关掉 ────────────────────────────────
 * 与游戏方签约的是**平台**、凭据在平台手上、回调也打到平台服务器。租户自建的那一套
 * 用不了这份合约,所以它根本不该有三方游戏。
 *
 * ⚠️ 2026-08-07 盘点查出:这道闸原来**只加在入站回调上**(对方打进来的方向),
 * 而出站方向(目录 → 大厅 → 启动)一处都没封 —— 玩家照样看得见、点得进去,
 * 直到下注那一刻才失败。「看起来可用、掏钱那步才断」是最坏的形态。
 */
export function isInstanceMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DEPLOYMENT_MODE === 'instance';
}

/** 当前部署形态下,三方游戏是否可用。**目录/大厅/启动/回调四处共用这一个判定。** */
export function providerGamesAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return !isInstanceMode(env);
}
