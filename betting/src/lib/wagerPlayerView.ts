import 'server-only';
import type { Tenant } from '@prisma/client';
import { getBonusSummary } from './bonus';
import { venueOfGame } from './venues';
import { wagerContribOf, wagerScopeV2Of } from './wagerVenueSpec';
import { tagGrantOf, wagerTagOf } from './wagerScopeView';

// 打码范围的**玩家读侧**(PRD `2026-09-07-rebate-venue-split` §3.6;战役 T10)。
//
// 分工与 `vipView` / `rebatePlayerView` 同一套:**说法全在纯层 `wagerScopeView.ts`**
// (无 IO、有行为断言),本文件只做一件事 —— 把名字与快照查出来喂给它。
// 说法不许在这里重写一遍。
//
// ── 这个文件回答玩家的一句话(2026-09-11 起;奖金中心那句「这笔奖金要在哪儿打码」随打码范围删了)──
//   `gameWagerTag`    —— 「我现在打的这款算几成」(游戏页)
//
// ⚠️ 两句话必须来自**同一份判定**:`gameWagerTag` 调的就是 `recordWagering` 用的那个
// `wagerContribOf`(2026-09-09 T03 起,此前调的是它下面那层 `resolveWagerBpsV2`),
// 不另算一遍。另算的形态是「页面写 50%、进度按 0% 走」,而两处代码单看都对。
//
// ⚠️ **勘误(2026-09-09,战役 T03 收口)**:本段原写「本文件这一半还读着奖金上那份冻结快照」。
// **已经不读了** —— 两个函数现在都按 `wagerContribSourceOf` 分档,`liveConfig` 那一档喂的是
// **租户当前配置**(PRD `2026-09-09-wagering-live-config` §3.3c)。判据一句话:
// **玩家看到的那句话,与他下一笔注实际会怎么算,必须一致。**
//
// 🔴 分档判据**不在本文件**,在推进侧那个 `wagerContribSourceOf`。这里另写一个
// `scope == null` 的形态是:两处各自都对,合起来对玩家说了假话(那正是本单来收口的东西)。

/**
 * 游戏页的打码标签 —— 「打码 50%」/「不计打码」,**没有进行中奖金时回 null**(PRD §3.6)。
 *
 * 不显示的理由:那一刻这个数对玩家没有任何信息量(没有奖金要打),而游戏头的标签位很挤。
 *
 * ── 取哪一笔 ──────────────────────────────────────────────────────────────
 * 走 `getBonusSummary` + `tagGrantOf`,即**奖金中心排在最前、正在打码的那一笔**
 * (PRD 审查 #11)。刻意读奖金中心那个函数本身、不另查一遍 grants:
 * 另查的形态是两处排序悄悄分叉,玩家在游戏页看到的比例属于另一笔奖金,
 * 而两处代码单看都对。附带一致的副作用:`getBonusSummary` 会先把到期奖金作废,
 * 所以拿到的第一笔必然是真正在推进的那一笔。
 *
 * ── 三态 venueKey ─────────────────────────────────────────────────────────
 * 与 `games/engine.ts` 逐字同形(数同类):行 key / `null`(已解析,未归属 → 0%)/
 * `undefined`(查库失败 → 这一维让开,按 100%)。**别写成 `.catch(() => undefined)`
 * 再 `?.key ?? null`** —— 那会把一次查库失败折成 `null`,变成 fail-closed,
 * 于是一次抖动就让玩家看到「不计打码」。
 */
export async function gameWagerTag(
  tenant: Tenant,
  gameCode: string,
  kind: 'inhouse' | 'provider',
  user?: { id: string } | null,
): Promise<string | null> {
  if (!user) return null;
  const summary = await getBonusSummary(tenant.id, user.id).catch(() => null);
  const grant = summary ? tagGrantOf(summary.active) : undefined;
  if (!grant) return null;

  // ⚠️ 这里原来还查一次 `gamePlaneKeys`(五层定价键)—— 它**只喂 v1 旧解析器**,
  // 而那个解析器已随 2026-09-09 T01 删除。留着就是每次打开游戏页白查一次库。
  let venueKey: string | null | undefined;
  try { venueKey = (await venueOfGame(tenant.id, gameCode, kind))?.key ?? null; } catch { venueKey = undefined; }

  // 🔴 **直接调推进侧那个函数**(`bonus.recordWagering` 用的就是它),不在这里另写一遍分支。
  // 另写的形态是「页面写 50%、进度按 0% 走」,而两处代码单看都对。
  // `tenant` 是整行,`config` 因此必然取得到 —— 零额外查库,也走不到「配置取不到」那一档。
  const { bps } = wagerContribOf({
    grantScope: grant.scope,
    config: wagerScopeV2Of(tenant.config),
    gameCode,
    venueKey,
  });
  return wagerTagOf(bps);
}
