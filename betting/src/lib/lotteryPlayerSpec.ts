// 六合彩 · 玩家首屏数据的组装口径(`GET /api/lottery/draws` 的响应体)。
//
// 纯模块(无 prisma / server-only):接口只负责取数,**这里决定玩家看到的生肖 / 五行是哪一年的**。
// 抽出来是为了让守卫能喂真实数据形状跑一遍,而不是 grep 源码(改动纪律 ②ˣ)。
//
// 口径(盘点 2026-09-11 六合彩 #5 · 战役 T07):
//   · 生肖 / 五行一律取**期次快照** `LotteryDraw.mappings` —— 结算判定读的就是它(lottery.ts 结算那一步),
//     玩家看到的号码必须与结算判定同一份;
//   · 没有当前期 → 按「现在」那一天解析年份映射(与建期同一段判定 `resolveYearMappingByDay`);
//   · 历史每一期带**它自己的**生肖年;快照里缺这个键的老期按**那一期自己的开奖日期**解析
//     (开奖日期为空的存量期才退到它的 `closeAt` 那一天),**不许回退成当前期的年份**
//     (跨年后旧期的生肖标签会整体错位);
//     ⚠️ 这里原来直接把 `closeAt` 这个**时刻**喂给解析函数,而建期已经改成按开奖日期 ——
//     两边不同源的表现是「同一期在玩家页与结算判定上分属两个生肖年」,且**代码不会报任何错**。
//     守卫钉住「回退不许再直接用 closeAt」。
//   · 配置顶层的 `zodiacYear` / `wuxing` 是已经没人维护的单值旧字段,本模块**一处都不读**
//     (春节换年后它就不再等于任何一期的真实映射)。
//   · 每一期的**开奖日期**取 `LotteryDraw.drawDate`(2026-09-12 T21;存量为空时退到该期 closeAt
//     按 UTC+8 那一天),**原样显示不按玩家所在时区再换算** —— 换算会让同一期在不同地方显示成不同的日子。
// `recent[].zodiacYear` 也是给「历史开奖导入」留的口:导入的期次直接填这一格,玩家页不用再改;
// `recent[].drawDate` 同理,而且它是 T15 把导入历史与真实期次**合并成一个列表**时的合并键。

import { resolveYearMappingByDay, requireYearMapping, zodiacNumbers, drawDateOrFallback, lotteryDayOf, type LotteryConfigShape, type PlayConfig } from './lotteryConfig';
import { WUXING_KEYS, ZODIAC_RING } from './lotteryRules';
import { settledDayCovers } from './lotteryHistorySpec';

/** 当前展示期(取自 `currentDraw`,字段与 `LotteryDraw` 同名)。 */
export interface PlayerDrawRow {
  id: string;
  issue: string;
  drawDate: string | null;
  closeAt: Date;
  plays: unknown;
  mappings: unknown;
}

/** 近期已结算期(取自 `recentSettled`)。
 *  `closeAt` 与 `settledAt` **两个时刻都保留**:前者仍是投注权威判据、也是 `drawDate` 为空时的
 *  兜底来源,后者仍是同一天多期时的次级排序键(审核 R-8)。 */
export interface PlayerSettledRow {
  issue: string;
  drawDate: string | null;
  closeAt: Date;
  drawNumbers: number[];
  specialNumber: number | null;
  settledAt: Date | null;
  mappings: unknown;
}

export interface PlayerYearMapping {
  zodiacYear: string;
  wuxing: Record<string, number[]>;
}

export interface PlayerRecentDraw {
  issue: string;
  normals: number[];
  special: number | null;
  settledAt: Date | null;
  /** 这一期的**开奖日期**(`YYYY-MM-DD`,彩种所在地 UTC+8 的日历日),**原样显示不再换算**。
   *  存量期次(回填前 / 回填漏网)走 `drawDateOrFallback` 退到「该期 closeAt 那一天」——
   *  少了这条兜底,那一栏会**显示空白且不报任何错**。 */
  drawDate: string;
  /** 这一期**自己的**生肖年(快照 → 该期 closeAt 解析),必填。 */
  zodiacYear: string;
  /** 这一期**自己那一年**的五行号码表(2026-09-14,号码下面显示「生肖/五行」)。
   *  正式期次与生肖年同一个来源(`mappingOfDraw`:快照 → 该期开奖日期解析);
   *  null = 这一期拿不到五行,玩家页占位「—」。 */
  wuxing: Record<string, number[]> | null;
}

export interface PlayerDrawsPayload {
  enabled: true;
  lotteryCode: string;
  config: {
    plays: Record<string, PlayConfig>;
    zodiacYear: string;
    wuxing: Record<string, number[]>;
    zodiacNumbers: Record<string, number[]>;
    maxSelections: number;
  };
  currentDraw: { id: string; issue: string; closeAt: Date; drawDate: string } | null;
  /** 排队等开盘的下一期(没有 = null;草稿期不算)。玩家页据此分「即将开盘」与「暂无下期」。 */
  nextDraw: { issue: string; openAt: Date | null; drawDate: string } | null;
  pendingResult: { issue: string } | null;
  recent: PlayerRecentDraw[];
  /** 本租户配没配玩法规则(T16)。只是那一行在不在,**不带原文** —— 原文点开「玩法规则」时另取。false = 入口不渲染。 */
  hasRules: boolean;
}

const isZodiac = (v: unknown): v is string => typeof v === 'string' && (ZODIAC_RING as readonly string[]).includes(v);

function snapshotWuxing(v: unknown): Record<string, number[]> | null {
  if (!v || typeof v !== 'object') return null;
  const src = v as Record<string, unknown>;
  const out: Record<string, number[]> = {};
  for (const k of WUXING_KEYS) {
    const arr = src[k];
    if (!Array.isArray(arr)) return null; // 缺一个五行键就不认这份快照的五行,整体按时刻解析
    out[k] = arr.filter((n): n is number => typeof n === 'number');
  }
  return out;
}

/**
 * 一期的映射:快照里有就用快照,缺哪一格就按**这一期自己的开奖日期**解析哪一格。
 *
 * `day` 是一个 `YYYY-MM-DD`(UTC+8 日历日),由调用方给 —— 有期次时是该期的开奖日期
 * (存量为空才退到它的 `closeAt` 那一天,走 `drawDateOrFallback`),没有期次时是「今天」。
 * ⚠️ **不许把 `closeAt` 直接传进来**:建期解析的是开奖日期,这里跟着才同源。
 */
export function mappingOfDraw(cfg: LotteryConfigShape, mappings: unknown, day: string): PlayerYearMapping {
  const snap = (mappings && typeof mappings === 'object' ? mappings : {}) as { zodiacYear?: unknown; wuxing?: unknown };
  const year = isZodiac(snap.zodiacYear) ? snap.zodiacYear : null;
  const wuxing = snapshotWuxing(snap.wuxing);
  if (year && wuxing) return { zodiacYear: year, wuxing };
  const resolved = resolveYearMappingByDay(cfg, day);
  return { zodiacYear: year ?? resolved.zodiacYear, wuxing: wuxing ?? resolved.wuxing };
}

/** 历史 / 近期开奖:每一期带自己的生肖年。 */
export function playerRecentDraws(cfg: LotteryConfigShape, recent: PlayerSettledRow[]): PlayerRecentDraw[] {
  return recent.map((d) => {
    const day = drawDateOrFallback(d.drawDate, d.closeAt);
    // 生肖年与五行取**同一次**解析的结果 —— 分两次取的话,两样可能落在不同的年份上。
    const m = mappingOfDraw(cfg, d.mappings, day);
    return {
      issue: d.issue,
      normals: d.drawNumbers,
      special: d.specialNumber,
      settledAt: d.settledAt,
      drawDate: day,
      zodiacYear: m.zodiacYear,
      wuxing: m.wuxing,
    };
  });
}

/** 导入的历史开奖(取自 `lotteryHistory.historyForPlayer`)。生肖年是导入 / 改日期那一刻按运营年份映射算好的快照(不回算)。 */
export interface PlayerImportedRow {
  issue: string;
  drawDate: string;
  drawNumbers: number[];
  specialNumber: number;
  zodiacYear: string;
  /** 这一行那一年的五行号码表,由 `importedRowWuxing` 现算后填进来;不填 = 显示「—」。 */
  wuxing?: Record<string, number[]> | null;
}

/**
 * 导入历史行的五行:**现算,不存**(2026-09-14 PO 选 A)。导入表只快照了生肖年,
 * 五行按这一行的开奖日期、用运营**此刻**配置的年份映射查(与建期同一个严格版 `requireYearMapping`)。
 *
 * 三种情况给 null(玩家页显示「—」),**不拿别的表顶上**:
 *  ① 那一年在配置里查不到(年界被删 / 缺年)—— 宽容版会退到最早一年,标出来是另一年的五行;
 *  ② 那一年的五行没填(`wuxingFallback`)—— 回退的是马年默认表,别的年份用它就是错的;
 *  ③ **算出来的生肖年与这一行快照的生肖年不同** —— 运营导入之后改过年界。生肖是存死的、五行是现算的,
 *     两者对不上时显示出来就是「这一年的生肖 + 另一年的五行」,宁可不显示。
 * 接受的代价(PO 已知):运营改了某一年的五行号码,已导入行的五行跟着变,而生肖不变。
 */
export function importedRowWuxing(cfg: LotteryConfigShape, row: Pick<PlayerImportedRow, 'drawDate' | 'zodiacYear'>): Record<string, number[]> | null {
  const m = requireYearMapping(cfg, row.drawDate);
  if (!m.ok || m.wuxingFallback || m.zodiacYear !== row.zodiacYear) return null;
  return m.wuxing;
}

/** 玩家端近期开奖最多几期(D-161)。 */
export const PLAYER_RECENT_LIMIT = 30;

/**
 * 近期开奖 = 已结算正式期次 ∪ 导入历史(2026-09-13 T15,PRD §3.1.4 及其勘误 D-218)。
 *
 * 四条口径:
 *  ① **按开奖日期判重,同一天以已结算正式期次为准**,导入那条不显示 —— 判定调 `settledDayCovers`,
 *     与导入判重、后台「已被真实期次覆盖」同一个函数。按日期不按期号:租户建期的期号(`2026-090`)
 *     与官方写法(`26/090`)常常不同,按期号判会让同一期号码出现两遍;
 *  ② `real` 只装 **SETTLED** 期次(接口喂的是 `recentSettled`)—— 作废 / 冲正那天没有真实期次,导入那条照常显示;
 *  ③ **正式期次之间的先后一个不动**(它们已经按「开奖日期倒序、同日按结算时刻」排好),导入行按日期插进去 ——
 *     用双指针归并而不是整体重排,重排会把存量期(开奖日期为空、退到 closeAt 那天)的相对顺序改掉;
 *  ④ 导入行 `settledAt` 为空、`zodiacYear` 直接用快照 —— 导入那一刻按运营年份映射算好的,
 *     这里**不按当前配置重算**(与正式期次读 `mappings` 快照同一处理,D-222)。
 *
 * 只看 `real` 里的日期够不够判重:`real` 是最近 30 期,导入行若与更早的某期同一天,它排在这 30 期之后、
 * 被 `limit` 截掉,本来就不会显示。
 * 没有导入历史时原样返回 `real`(不改既有行为)。
 */
export function mergeRecentWithHistory(
  real: PlayerRecentDraw[], imported: readonly PlayerImportedRow[], limit = PLAYER_RECENT_LIMIT,
): PlayerRecentDraw[] {
  if (imported.length === 0) return real;
  const realDays = new Set(real.map((r) => r.drawDate));
  const extra: PlayerRecentDraw[] = imported
    .filter((h) => !settledDayCovers(h.drawDate, realDays))
    .sort((a, b) => b.drawDate.localeCompare(a.drawDate))
    .map((h) => ({ issue: h.issue, normals: h.drawNumbers, special: h.specialNumber, settledAt: null, drawDate: h.drawDate, zodiacYear: h.zodiacYear, wuxing: h.wuxing ?? null }));
  const out: PlayerRecentDraw[] = [];
  let i = 0;
  let j = 0;
  while (out.length < limit && (i < real.length || j < extra.length)) {
    if (j >= extra.length || (i < real.length && real[i].drawDate >= extra[j].drawDate)) out.push(real[i++]);
    else out.push(extra[j++]);
  }
  return out;
}

/** 玩家首屏响应体。`now` 由接口传入(只在没有当前期时用来解析年份)。 */
export function playerDrawsPayload(args: {
  cfg: LotteryConfigShape;
  draw: PlayerDrawRow | null;
  /** 排队等开盘的下一期(`nextScheduledDraw`)。不传 = 没有。 */
  next?: (PlayerDrawRow & { openAt: Date | null }) | null;
  recent: PlayerSettledRow[];
  pendingPrev: { issue: string } | null;
  now: Date;
  lotteryCode?: string;
  /** 导入的历史开奖(T15)。不传 = 没有,近期开奖与改之前逐位相同。 */
  imported?: readonly PlayerImportedRow[];
  /** 配没配玩法规则(T16)。不传 = 没配。 */
  hasRules?: boolean;
}): PlayerDrawsPayload {
  const { cfg, draw, recent, pendingPrev, now } = args;
  const next = args.next ?? null;
  // 赔率/限额/生肖展示读**本期快照**(每期绑定赔率);没有当前期但下一期已排好时读**下一期的快照**
  // (2026-09-17 PO 2A:玩家看到的是开盘后真实的赔率,不是模板);两者都没有才回退模板。
  const shown = draw ?? next;
  const drawPlays = shown?.plays && typeof shown.plays === 'object' && Object.keys(shown.plays).length > 0
    ? (shown.plays as Record<string, PlayConfig>) : cfg.plays;
  const m = shown
    ? mappingOfDraw(cfg, shown.mappings, drawDateOrFallback(shown.drawDate, shown.closeAt))
    : mappingOfDraw(cfg, null, lotteryDayOf(now));
  return {
    enabled: true,
    lotteryCode: args.lotteryCode ?? 'hk6',
    config: {
      plays: drawPlays,
      zodiacYear: m.zodiacYear,
      wuxing: m.wuxing,
      zodiacNumbers: zodiacNumbers(m.zodiacYear),
      maxSelections: cfg.maxSelections,
    },
    currentDraw: draw ? { id: draw.id, issue: draw.issue, closeAt: draw.closeAt, drawDate: drawDateOrFallback(draw.drawDate, draw.closeAt) } : null,
    nextDraw: next ? { issue: next.issue, openAt: next.openAt, drawDate: drawDateOrFallback(next.drawDate, next.closeAt) } : null,
    pendingResult: pendingPrev ? { issue: pendingPrev.issue } : null,
    recent: mergeRecentWithHistory(
      playerRecentDraws(cfg, recent),
      (args.imported ?? []).map((h) => ({ ...h, wuxing: importedRowWuxing(cfg, h) })),
    ),
    hasRules: args.hasRules === true,
  };
}
