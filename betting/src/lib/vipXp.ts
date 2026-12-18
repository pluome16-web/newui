import 'server-only';
import type { Prisma, Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { vipEnabled, getVipTiers, vipLevelForXp } from './vipConfig';
import { xpForBet } from './gamePlane';
import type { CoefScope } from './turnoverCoef';
import { grantLevelUpRewards } from './vipRewards';
import { AnalyticsEvents } from './analyticsEvents';

type Tx = Prisma.TransactionClient;

// VIP experience accrual + level materialization. XP accrues only while VIP is
// enabled (see PRD §3.2: "经验从开启之日起计算" — no accrual during the off period,
// where the game plane isn't configured). The level is materialized only-up.

// XP a bet earns for this tenant (0 when VIP off or the game's XP ratio is 0).
//
// ⚠️ **2026-09-08(战役 T13)起不再收 `keys`。** 经验改按**有效投注系数**算(PRD D-3,
// T12):`xpForBet` 只看「注额 × 该游戏的系数」,与返水、打码共用同一个底数,五层继承链上
// 的「经验比例」旋钮整个取消。T12 当时把参数留在签名上(只让它没人读),T13 把它删掉 ——
// 留一个没人读的参数,下一个人会以为「分组还能配经验」,照着传一份 key 进来、以为配置生效了。
//
// ⚠️ **勘误(2026-09-09,战役「打码实时读配置」T02)**:本段原写「四个下注入口仍然要
// `gamePlaneKeys`,那是给 `bonus.recordWagering` 解析**存量 v1 打码快照**用的」——
// **已不成立**。v1 五层解析器随 T01 删除、`recordWagering` 的 `keys` 参数随 T02 删除,
// 四个下注入口那四次 `gamePlaneKeys` 查库因此**一起删掉了**(顺带消掉六合彩结算的 N+1)。
// `gamePlaneKeys` 本体仍在,但下注路径上**一个调用点都没有了**:现在读它的是
// 「生效值总览」接口与存量物化脚本(清单见 `venues.ts` 头部)。
//
// ⚠️ **2026-09-09(战役「系数按场馆定价」T02)起收第四个参数 `scope`。** 系数改成
// 「场馆行价 + 逐游戏例外」两层,取值要先知道这款游戏归哪一行 —— 而那是一次查库,
// 这个函数是同步的,所以归属由**调用方**解析好传进来。三态语义见 `gamePlane.xpForBet`
// 的注释:`null`(已解析、归不到)→ 0;`undefined`(没解析出来 / 查库失败)→ 100%。
// **只调经验、不记打码的那几条路径原来一次归属都不查,现在要自己查一次**(仍是
// best-effort:放在资金事务之外,查库失败落 `undefined` 而不是打断退款)。
//
// 历史留痕(别当成现行口径):2026-07-25 曾查出「一个机制接线接了三分之二」——
// 返水与打码都解析了分组、只有经验漏了,于是后台那一页(历经三次改名,
// 「游戏打码返水规则」「打码与经验」「经验比例」三个旧名都已退役,现名「生效值总览」)
// 里的分组层对经验恒不生效。那个缺陷当年修了,今天则是**整个旋钮都不在了**。
export function vipXpDelta(
  tenant: Tenant | null | undefined, gameCode: string, betCents: bigint, scope: CoefScope,
): bigint {
  if (!tenant || !vipEnabled(tenant)) return 0n;
  return xpForBet(tenant, gameCode, betCents, scope);
}

// In the settlement transaction: add XP to the player, atomic with the bet.
export async function addVipXpInTx(tx: Tx, userId: string, delta: bigint): Promise<void> {
  if (delta <= 0n) return;
  await tx.user.update({ where: { id: userId }, data: { vipXp: { increment: delta } } });
}

/** 退款/回滚时回退经验(BON-M1)。
 *
 *  **不要拿 `addVipXpInTx` 传负值** —— 它开头就有 `delta <= 0n` 直接 return,负值会被
 *  静默吞掉:接线看起来接上了、实际一分不扣、零报错。这类「接了但不生效」的形态,
 *  typecheck 与单测都看不见,只有专门的用例才抓得到(`test/wagerReversal.test.ts` 钉住)。
 *
 *  下限 0:与 `lottery.ts` 整期冲正的 `GREATEST(0, "vipXp" - x)` 同一写法 —— 经验不许为负。
 *  等级只升不降(`materializeVipLevel` 的既有口径),所以这里只退经验、不回调等级。 */
export async function reverseVipXpInTx(tx: Tx, userId: string, delta: bigint): Promise<void> {
  if (delta <= 0n) return;
  await tx.$executeRaw`UPDATE "User" SET "vipXp" = GREATEST(0, "vipXp" - ${delta}) WHERE "id" = ${userId}`;
}

// Post-commit best-effort: raise vipLevel if accumulated XP crossed thresholds.
// Only-up + concurrency-safe (conditional updateMany where vipLevel < target).
// Emits vip.levelup. Level-up GIFTS are P3 (which will iterate (old, target]).
export async function materializeVipLevel(tenant: Tenant, userId: string): Promise<void> {
  if (!vipEnabled(tenant)) return;
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { vipXp: true, vipLevel: true } });
  if (!u) return;
  const target = vipLevelForXp(u.vipXp, getVipTiers(tenant));
  if (target <= u.vipLevel) return;
  const res = await prisma.user.updateMany({ where: { id: userId, vipLevel: { lt: target } }, data: { vipLevel: target } });
  if (res.count > 0) {
    // Emits the reached level. A concurrent bet that jumps further can win the race
    // and skip an intermediate level's event (level still ends correct; accepted —
    // level-up GIFTS below iterate (old, target] guarded by VipReward's unique key, so
    // no gift is lost by a missed analytics event).
    await AnalyticsEvents.vipLevelUp(prisma, { tenantId: tenant.id, userId, level: target, xpCents: u.vipXp }).catch(() => {});
    // 逐级补发升级礼金 (u.vipLevel, target]. Idempotent per level — a concurrent bet that
    // also raised the level will re-grant the same periodKey and get a P2002 no-op.
    await grantLevelUpRewards(tenant, userId, u.vipLevel, target).catch(() => {});
  }
}
