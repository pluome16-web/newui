import 'server-only';
// 场馆利润空间的**取数料**(服务端):每行场馆的自动值、列得清的成员、行价、行内逐游戏例外。
// 判定本身在纯层 `venueMarginSpec`,这里只负责把它要的东西查出来。
// PRD `docs/prd/2026-09-17-venue-margin.md` §5。
//
// ⚠️ **不对全目录逐款查归属。** 生效值总览页那样做是因为它本来就要列每一款;
//    返水规则页首屏与租户配置接口只需要两小批:
//    ① 自研游戏与彩种(几款)—— 决定「全自研」的厂商行里到底收着哪几款;
//    ② 系数表里被单独配过的游戏(通常几十款)—— 决定「这一行里最高的系数」。
//    三方厂商行、自建分类行的成员列不清 → `members = null` → 不自动取值(由运营填),方向收紧。
import { getGameDef, GAMES } from '@/games/registry';
import { LOTTERIES } from './lotteryCodes';
import { venueOfGame, type VenueRecord } from './venues';
import { turnoverCoefOf, venueRowCoefBps } from './turnoverCoef';
import { INHOUSE_VENDOR, venueGameKey } from './venueSpec';
import { autoMarginBps, isValidMarginBps, type VenueMarginFacts } from './venueMarginSpec';

export type { VenueMarginFacts };

const edgeOf = (code: string): number | undefined => getGameDef(code)?.edgeBps;

export async function venueMarginFacts(
  tenantId: string,
  venues: readonly VenueRecord[],
  config: unknown,
): Promise<Record<string, VenueMarginFacts>> {
  const inhouseCodes = [...GAMES.map((g) => g.code), ...LOTTERIES.map((l) => l.code)];
  const inhouseSet = new Set(inhouseCodes.map(venueGameKey));

  // ① 自研与彩种各落哪一行(平台伪厂商行的成员靠它列)。查不到归属的当作不在任何行。
  const inhouseByVenue = new Map<string, string[]>();
  await Promise.all(inhouseCodes.map(async (code) => {
    const v = await venueOfGame(tenantId, code, 'inhouse').catch(() => null);
    if (!v) return;
    inhouseByVenue.set(v.key, [...(inhouseByVenue.get(v.key) ?? []), code]);
  }));

  // ② 系数表里被单独配过的游戏各落哪一行。
  const coef = turnoverCoefOf(config);
  const exceptionsByVenue = new Map<string, { gameCode: string; bps: number }[]>();
  await Promise.all(Object.entries(coef.byGame).map(async ([code, raw]) => {
    const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : null;
    if (n === null) return;
    const bps = Math.max(0, Math.min(10_000, n));
    const kind = inhouseSet.has(venueGameKey(code)) ? 'inhouse' : 'provider';
    const v = await venueOfGame(tenantId, code, kind).catch(() => null);
    if (!v) return;
    exceptionsByVenue.set(v.key, [...(exceptionsByVenue.get(v.key) ?? []), { gameCode: code, bps }]);
  }));

  const out: Record<string, VenueMarginFacts> = {};
  for (const v of venues) {
    let members: string[] | null = null;
    if (v.rule === 'game' && v.gameCode) members = [v.gameCode];
    else if (v.rule === 'games') members = [...(v.gameCodes ?? [])];
    else if (v.rule === 'vendor' && v.vendorKey === INHOUSE_VENDOR) members = inhouseByVenue.get(v.key) ?? [];
    const auto = autoMarginBps(members, edgeOf);
    out[v.key] = {
      autoBps: isValidMarginBps(auto) ? auto : null,
      members,
      rowCoefBps: venueRowCoefBps(coef, v.key),
      exceptions: exceptionsByVenue.get(v.key) ?? [],
    };
  }
  return out;
}
