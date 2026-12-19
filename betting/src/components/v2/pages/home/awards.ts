// /v2 首页「近期获奖」的取数与展示换算(P2)。客户端可直接 import:只用 `fetch` 与 `@/lib/money`。
//
// 来源只有一个:现有接口 `GET /api/feed?big=1`(`src/app/api/feed/route.ts`)—— 租户按请求 Host 定、
// 玩家名在接口里已打码成「前两字 + ***」、按租户配置的大奖倍数过滤。本文件**不另算任何口径**:
// 不重新过滤倍数、不重新打码、不推算接口没给的数(如盈亏);只把接口给的小数串换成展示串。
// 接口只覆盖自研游戏的对局(`GameRound`),三方游戏的大奖不在里面(见 closing-diff-P2.md)。
//
// `src/lib/v2/api.ts` 没有包这个接口(T02 只包了认证 / 资料 / 钱包 / 站内信);这里按它同一个结果约定
// (`{ ok, data } | { ok:false, status, message }`、不重试)写一份,由补丁单收进 `api.ts`。

import { formatUsd } from '@/lib/money';

/** 接口 `feed` 数组里本页用得到的字段(金额是 `fromMinorUnits` 出来的小数串)。 */
export type V2FeedItem = {
  id: string;
  game: string;
  gameCode: string;
  player: string;
  currency: string;
  bet: string;
  payout: string;
  multiplier: number;
};

/** 一张获奖卡要显示的东西 —— 全是展示串,组件不再拼符号。 */
export type V2AwardCard = {
  id: string;
  game: string;
  player: string;
  /** 获奖金额(派彩),`$` 与千分位由 `money.ts` 出。 */
  amount: string;
  /** 投注金额(宽屏「投注金额」那一格)。 */
  bet: string;
  /** 倍数(宽屏「倍数」那一格),如 `124X`。 */
  multiplier: string;
};

/** 倍数的展示:最多两位小数、去掉末尾的 0,后缀 `X`(设计稿 `124X`)。倍数不是金额,不走 money.ts。 */
export function formatMultiplier(m: number): string {
  if (!Number.isFinite(m) || m <= 0) return '—';
  return `${Number(m.toFixed(2))}X`;
}

/** 接口条目 → 获奖卡。金额一律 `formatUsd`(喂小数串那个入口;PO D-673 ⑤:货币一律 `$`)。 */
export function toAwardCards(feed: readonly V2FeedItem[]): V2AwardCard[] {
  return feed.map((f) => ({
    id: f.id,
    game: f.game,
    player: f.player,
    amount: formatUsd(f.payout),
    bet: formatUsd(f.bet),
    multiplier: formatMultiplier(f.multiplier),
  }));
}

/** 获奖块的三种状态:还没取到(首渲染)/ 取到了(可能是空列表)/ 取失败。 */
export type V2AwardsState = { kind: 'loading' } | { kind: 'ready'; cards: V2AwardCard[] } | { kind: 'failed' };

/** 空列表与取失败时显示的那句话(首渲染不显示任何一句)。 */
export const AWARDS_EMPTY_TEXT = '暂无近期获奖';
export const AWARDS_FAILED_TEXT = '近期获奖加载失败,请稍后再试';

/** 浏览器侧取一次 `/api/feed?big=1`。失败不重试、不抛,返回 `failed`。 */
export async function fetchAwards(): Promise<V2AwardsState> {
  try {
    const res = await fetch('/api/feed?big=1', { credentials: 'same-origin', cache: 'no-store' });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: { feed?: unknown } } | null;
    const feed = json?.ok === true && Array.isArray(json.data?.feed) ? (json.data.feed as V2FeedItem[]) : null;
    if (!res.ok || !feed) return { kind: 'failed' };
    return { kind: 'ready', cards: toAwardCards(feed) };
  } catch {
    return { kind: 'failed' };
  }
}

/** 消息入口的读屏名称(设计稿:「消息，1 条未读」/ 全部已读时只叫「消息」)。 */
export function unreadLabel(unread: number): string {
  return unread > 0 ? `消息，${unread} 条未读` : '消息';
}

/** 角标上的数字:超过 99 显示 `99+`(角标只有 24 设计像素宽)。 */
export function unreadBadgeText(unread: number): string {
  return unread > 99 ? '99+' : String(unread);
}
