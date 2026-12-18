// 打码的**玩家可见文案**(纯层:无 IO、无 `server-only`,所以断言能真跑)。
// 现在只剩游戏页那一块:`wagerTagOf`(「打码 50% / 不计打码」)、`tagGrantOf`(取哪一笔奖金),
// 以及 `localGameName`(不查库就认得的游戏名;返水明细的游戏名 `gameNames.loadGameNames` 也用它)。
//
// ⚠️ 2026-09-11:奖金中心每笔奖金下面那块「打码范围」(`describeWagerScope*` 与它的兜底文案)
// 随 PO 决定删除(PRD `2026-09-11-venue-name-vendor-only` §3.4)。打码推进规则一个字没改。
//
// **查不到名字时绝不许把游戏码显示给玩家**(`docs/roadmap.md` P-13 那条缺陷的形态):
// `localGameName` 认不出的码回 `undefined`,不回码本身。
import { rateBpsPct } from './playerRewardsSpec';
import { LOTTERIES } from './lotteryCodes';
import { gameLabel } from './promoPlayerTerms';

/**
 * **不查库就知道名字**的那些游戏码:自研四款 + 六合彩彩种。查不到回 `undefined`
 * (**绝不回码本身** —— 那是 `gameLabel` 的兜底行为,原样透出去就是 P-13 那条缺陷)。
 *
 * ⚠️ **彩种那一档是实机撞出来的**(2026-09-08):打码排除名单里存的是**玩法计量码**
 * (`hk6:tema`),`venueGameKey` 把它归并成**彩种码**(`hk6`)—— 而 `gameLabel` 的
 * 名字表 `CHALLENGE_ALL_GAMES` 里只有玩法码,没有彩种码。于是归并之后反而查不到名字,
 * 六合彩被显示成「已下架的游戏」。**那不是漏名字,是对玩家说了一句假话**:
 * 六合彩好好地在架上,而页面告诉他这款下架了。
 * 单测抓不到(它喂的是自己编的名字表),只有把页面打开才看得见。
 */
export function localGameName(code: string): string | undefined {
  const lot = LOTTERIES.find((l) => l.code === code);
  if (lot) return lot.name;
  const n = gameLabel(code);
  return n === code ? undefined : n;
}

/**
 * 游戏页的打码标签。**只吃一个数** —— 结构上不可能漏出游戏码或场馆编号。
 *
 * 0 那一档单独说「不计打码」而不是「打码 0%」:后者读起来像一个比例,
 * 玩家会以为多打一点总能推进一点。
 */
export function wagerTagOf(bps: number): string {
  return bps <= 0 ? '不计打码' : `打码 ${rateBpsPct(bps)}`;
}

/**
 * 玩家同时持有多笔进行中奖金时,游戏页标签取哪一笔 —— **奖金中心排在最前、
 * 正在打码的那一笔**(PRD §3.4 / 审查 #11)。
 *
 * 传进来的必须是 `getBonusSummary().active`:那个数组已经按发放时间升序排好
 * (与 `recordWagering` 的 FIFO 推进顺序、与奖金中心的「进行中 / 排队中」是同一条),
 * 且已到期的那些在取数时就被 `expireUserBonuses` 摘掉了。
 *
 * **写成一个有断言的函数、而不是页面里一个 `[0]`,是有意的**:这条口径写错不会红,
 * 而玩家在游戏页看到的会是另一笔奖金的比例 —— 他照着打,进度却不涨。
 */
export function tagGrantOf<T>(active: readonly T[]): T | undefined {
  return active[0];
}
