import 'server-only';
import { prisma } from './prisma';
import { venueGameKey } from './venueSpec';
import { localGameName } from './wagerScopeView';

/**
 * 游戏码 → 玩家看的游戏名(返水明细实时行,2026-09-11 PRD `2026-09-11-venue-name-vendor-only` §3.3)。
 *
 * **取法只有这一份**。它原来长在 `wagerPlayerView` 里给奖金中心「打码范围」用,那一块删掉后挪到这里:
 *   · 自研游戏 + 六合彩彩种:纯层 `localGameName`(六合彩玩法码先经 `venueGameKey` 并成彩种码 ——
 *     不并的话 `hk6:tema` 查不到名字,六合彩会被说成「查不到」而它好好地在架上);
 *   · 认不出的(三方游戏):查平台级目录 `ProviderGame`(`code @unique`,没有 `tenantId` 列)。
 *
 * **查不到就不给**(Map 里没有这个键),**绝不回码本身** —— 调用方回落到场馆名。
 * 回码本身就是 `docs/roadmap.md` P-13 那条缺陷的形态(页面上出现 `EH_xxx_1234`)。
 * 查目录失败只让三方那一档查不到,不整页失败(这一页的主体是钱)。
 */
export async function loadGameNames(codes: Iterable<string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const missing = new Map<string, string[]>(); // 目录里的码 → 调用方传进来的原始码
  for (const raw of new Set(codes)) {
    if (!raw) continue;
    const key = venueGameKey(raw);
    const local = localGameName(key);
    if (local) { out.set(raw, local); continue; }
    const list = missing.get(key) ?? [];
    list.push(raw);
    missing.set(key, list);
  }
  if (missing.size > 0) {
    const rows = await prisma.providerGame
      .findMany({ where: { code: { in: [...missing.keys()] } }, select: { code: true, name: true } })
      .catch(() => [] as Array<{ code: string; name: string }>);
    for (const r of rows) {
      if (!r.name || r.name === r.code) continue; // 名字就是码本身 = 查不到
      for (const raw of missing.get(r.code) ?? []) out.set(raw, r.name);
    }
  }
  return out;
}
