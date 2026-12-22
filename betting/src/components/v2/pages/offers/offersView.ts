// /v2 优惠页(P4)的展示口径 —— 纯函数、无 IO、无 server-only(页面服务端调,单测直接跑)。
//
// 取数只有一处:服务端页面调旧活动页同一个读侧 `listPlayerPromotions`(D-661),这里只把它给的字段
// 换成卡片要显示的话。**本文件不算任何活动口径**:状态、分类、结束时刻都原样来自 `PlayerPromotion`。

import type { PromoState } from '@/lib/promoStates';
import { SG_TZ_OFFSET_MIN, sgDateTime, sgDay, sgEndShownAt } from '@/lib/singaporeTime';

/**
 * 状态词:**沿用旧活动页的中文**(`src/app/(promo)/promotions/PromotionsClient.tsx` 的 `STATE_BADGE`,
 * 那张表没有导出、旧站文件本单不碰,所以抄一份;`test/v2Offers.test.ts` 逐项与旧文件对拍,旧表改字这里会红)。
 * 写成 `Record<PromoState, …>`:状态清单加一档时这里编译报错,不会静默少一档。
 */
export const V2_OFFER_STATE_TEXT: Record<PromoState, string> = {
  enrollable: '可报名',
  applicable: '可申请',
  reviewing: '审核中',
  available: '可参与',
  running: '进行中',
  participated: '已参与',
  outside: '未到参与时段',
  full: '名额已满',
};

/**
 * 倒计时与结束时刻一律按**新加坡时区(UTC+8)**(PO D-673 ⑤)。算术只有一份,在 `@/lib/singaporeTime`
 * (X15 抽出,旧活动页 `/promotions` 同用);这里的导出名留着给现有调用方,值与行为不变。
 */
export const V2_OFFER_TZ_OFFSET_MIN = SG_TZ_OFFSET_MIN;
export const V2_OFFER_TZ_NAME = '新加坡时间';

/** 活动没有结束时刻时那一句(旧活动页 `windowLabel` 同一句)。 */
export const V2_OFFER_NO_END = '长期有效';

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 「2026/04/23 23:59」—— 一个时刻在新加坡时区的日期与时分(转调共用 `sgDateTime`)。 */
export function v2OfferSgTime(at: Date): string {
  return sgDateTime(at);
}

/** 卡片上那一行:有结束时刻 →「截止 2026/04/23 23:59」;没有 →「长期有效」。
 *  结束一侧一律经 `sgEndShownAt`(减 1ms,X21 §3.4):存的是「结束日次日 00:00」,显示回结束日。 */
export function v2OfferEndText(endsAt: Date | null): string {
  return endsAt ? `截止 ${v2OfferSgTime(sgEndShownAt(endsAt))}` : V2_OFFER_NO_END;
}

/** 读屏与悬停提示用的整句(卡片一行放不下时区说明,放在这里)。 */
export function v2OfferEndLabel(endsAt: Date | null): string {
  return endsAt ? `截止 ${v2OfferSgTime(sgEndShownAt(endsAt))}(${V2_OFFER_TZ_NAME})` : V2_OFFER_NO_END;
}

/** 「2026/04/23」—— 一个时刻在新加坡时区落在哪一天(转调共用 `sgDay`,与旧活动页同一份切日口径)。 */
export function v2OfferSgDay(at: Date): string {
  return sgDay(at);
}

/**
 * 卡片时间行(§7 Q11 8①B · D-712):照设计稿显示**起止日期**「2026/03/23-2026/04/23」(新加坡时区切日,只到日)。
 * 设计稿每张卡都有起止;活动可能缺一头,按现有写法类推(X13 选定):
 *   · 有起有止 →「2026/03/23-2026/04/23」;
 *   · 有起无止 →「2026/03/23-长期有效」(右半用现有「长期有效」那一句);
 *   · 无起有止 →「截止 2026/04/23 23:59」(**沿用改前写法**:左半没有真实的起点可写,不编「即日起」—— 那会把活动说成今天才开始);
 *   · 都没有 →「长期有效」。
 */
export function v2OfferWindowText(startsAt: Date | null, endsAt: Date | null): string {
  if (!startsAt) return v2OfferEndText(endsAt);
  return `${v2OfferSgDay(startsAt)}-${endsAt ? v2OfferSgDay(sgEndShownAt(endsAt)) : V2_OFFER_NO_END}`;
}

/** 时间行的悬停 / 读屏整句:起止精确到分,时区只写在这里(卡面放不下)。 */
export function v2OfferWindowLabel(startsAt: Date | null, endsAt: Date | null): string {
  if (!startsAt) return v2OfferEndLabel(endsAt);
  return `${v2OfferSgTime(startsAt)} 至 ${endsAt ? v2OfferSgTime(sgEndShownAt(endsAt)) : V2_OFFER_NO_END}(${V2_OFFER_TZ_NAME})`;
}

export type V2Countdown = { d: number; h: number; m: number };

/** 剩余毫秒 → 天 / 时 / 分(照设计稿演示脚本 `pcTimeLeft`:不足一分钟按一分钟算,到点后全 0)。 */
export function v2Countdown(remainingMs: number): V2Countdown {
  const m = Math.max(0, Math.ceil(remainingMs / 60_000));
  return { d: Math.floor(m / 1440), h: Math.floor(m / 60) % 24, m: m % 60 };
}

export const v2Pad2 = pad2;

/** 服务端页面喂进来的活动(`PlayerPromotion` 里本页用得到的几项)。 */
export type V2OfferSource = {
  id: string;
  name: string;
  description: string | null;
  state: PromoState;
  categoryKeys: string[];
  /** ISO 时刻;即 `spec.window.startsAt`(与 `endsAt` 同源,`PlayerPromotion.startsAt`)。省略 / null = 没配开始时刻。 */
  startsAt?: string | null;
  /** ISO 时刻;即 `spec.window.endsAt`。报名一直开到它(见 closing-diff-P4)。 */
  endsAt: string | null;
};

/** 客户端组件拿到的卡片(全部可序列化;时间相关的话都由服务端按新加坡时区算好)。 */
export type V2OfferCard = {
  id: string;
  name: string;
  description: string | null;
  stateText: string;
  categoryKeys: string[];
  /** 卡面时间行(8①B 起是起止日期,见 `v2OfferWindowText`;字段名沿用改前)。 */
  endText: string;
  /** 时间行的悬停 / 读屏整句(含时区,见 `v2OfferWindowLabel`)。 */
  endLabel: string;
  /** 结束时刻(毫秒);没有结束时刻 = null → 不显示倒计时。 */
  endsAtMs: number | null;
  /** 服务端渲染那一刻的剩余毫秒(首渲染用它,浏览器挂载后再按秒走)。 */
  remainingMs: number | null;
};

export function v2OfferCards(promos: readonly V2OfferSource[], now: Date): V2OfferCard[] {
  return promos.map((p) => {
    const ends = p.endsAt ? new Date(p.endsAt) : null;
    const endsAtMs = ends && Number.isFinite(ends.getTime()) ? ends.getTime() : null;
    const end = endsAtMs === null ? null : new Date(endsAtMs);
    const startMs = p.startsAt ? new Date(p.startsAt).getTime() : NaN;
    const start = Number.isFinite(startMs) ? new Date(startMs) : null; // 坏时刻当没配,不显示 NaN
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      stateText: V2_OFFER_STATE_TEXT[p.state],
      categoryKeys: [...p.categoryKeys],
      endText: v2OfferWindowText(start, end),
      endLabel: v2OfferWindowLabel(start, end),
      endsAtMs,
      remainingMs: endsAtMs === null ? null : Math.max(0, endsAtMs - now.getTime()),
    };
  });
}

// ── 分类筛选 ────────────────────────────────────────────────────────────────
//
// 设计稿四项:全部活动 · 平台优惠 · 电子 · 真人。对应平台的活动分类(`PlayerPromotion.categoryKeys`):
//   全部活动 = 不筛;平台优惠 = 没绑分类的(旧活动页叫「综合」);电子 = `egame`;真人 = `live`。
// 名称:前两项用设计稿的字;分类项用**租户自己的分类名**(与旧活动页同一取法 `loadCategoryMaps`),取不到才用设计稿的字。
// 设计稿之外、但租户真有活动的分类(体育 / 捕鱼 …)按租户分类顺序追加在后面 —— 不追加的话这些活动只能在「全部活动」里看到。

export const V2_OFFER_FILTER_ALL = 'all';
export const V2_OFFER_FILTER_GENERAL = 'general';
const DESIGN_CATEGORIES: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'egame', label: '电子' },
  { key: 'live', label: '真人' },
];

export type V2OfferFilter = { key: string; label: string };

export function v2OfferFilters(
  promos: ReadonlyArray<{ categoryKeys: readonly string[] }>,
  categories: ReadonlyArray<{ key: string; label: string }>,
): V2OfferFilter[] {
  const labelOf = new Map(categories.map((c) => [c.key, c.label]));
  const out: V2OfferFilter[] = [
    { key: V2_OFFER_FILTER_ALL, label: '全部活动' },
    { key: V2_OFFER_FILTER_GENERAL, label: '平台优惠' },
    ...DESIGN_CATEGORIES.map((c) => ({ key: c.key, label: labelOf.get(c.key) || c.label })),
  ];
  const used = new Set(promos.flatMap((p) => p.categoryKeys));
  for (const c of categories) {
    if (!used.has(c.key) || out.some((f) => f.key === c.key) || !c.label) continue;
    out.push({ key: c.key, label: c.label });
  }
  return out;
}

export function v2OfferInFilter(card: { categoryKeys: readonly string[] }, filter: string): boolean {
  if (filter === V2_OFFER_FILTER_ALL) return true;
  if (filter === V2_OFFER_FILTER_GENERAL) return card.categoryKeys.length === 0;
  return card.categoryKeys.includes(filter);
}
