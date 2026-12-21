// /v2 首页「近期获奖」的取数与展示换算(P2)。客户端可直接 import:只引 `@/lib/v2/api` 与 `@/lib/money`。
//
// 来源只有一个:现有的近期大奖接口(请求收在 `src/lib/v2/api.ts` 的 `v2BigWinsFeed`,T02c)—— 租户按请求 Host 定、
// 玩家名在接口里已打码成「前两字 + ***」、按租户配置的大奖倍数过滤。本文件**不另算任何口径**:
// 不重新过滤倍数、不重新打码、不推算接口没给的数(如盈亏);只把接口给的小数串换成展示串。
// 接口只覆盖自研游戏的对局(`GameRound`),三方游戏的大奖不在里面(见 closing-diff-P2.md)。

import { formatUsd } from '@/lib/money';
import { v2BigWinsFeed, type V2FeedItem } from '@/lib/v2/api';
import { v2PlayLoginHref } from '@/components/v2/pages/games/hallMap';

/** 接口 `feed` 数组里本页用得到的字段(形状定义在 api.ts,这里转出,原有 import 不变)。 */
export type { V2FeedItem };

/** 一张获奖卡要显示的东西 —— 全是展示串,组件不再拼符号。 */
export type V2AwardCard = {
  id: string;
  /** 游戏码(接口 `gameCode`,自研游戏的 code):点卡进这款游戏用(6②B · D-712)。 */
  code: string;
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
    code: f.gameCode,
    game: f.game,
    player: f.player,
    amount: formatUsd(f.payout),
    bet: formatUsd(f.bet),
    multiplier: formatMultiplier(f.multiplier),
  }));
}

// ── 点获奖卡(§7 Q11 6②B · D-712)────────────────────────────────────────────
// 直接进那款游戏,规则与大厅点游戏卡相同:访客先去登录、登录后回来进游戏;已登录直接进。
// **地址只有大厅那一份** `v2PlayLoginHref`(`/v2/login?next=/v2/games/<类>?play=<code>`),不另拼:
//   · 访客:登录页登录成功后回 `next` → 大厅服务端按 `?play=` 只在本租户目录里查这款(`v2PlayHref`)→ 重定向到目录给的 `href`;
//   · 已登录:登录页服务端见已登录直接回 `next`(`(auth)/login/page.tsx`)→ 同上进游戏。首页没有目录(接口只给游戏码),
//     拿不到大厅已登录时用的那份 `href`,所以两种身份都走这一条;查不到 / 维护中 → 照常停在下面这个大厅(与大厅回跳同一兜底)。
/** 回跳落在哪个大厅:获奖只收自研游戏,`/v2` 七类里没有自研厅;取改前点卡去的「电子」,查不到这款时停在这里。 */
export const V2_AWARD_HALL = 'slots';

/** 点获奖卡去哪(访客、已登录同一个地址,见上)。 */
export function v2AwardHref(code: string): string {
  return v2PlayLoginHref(V2_AWARD_HALL, code);
}

/** 获奖卡的 `data-action`:`award/<游戏码>`(首页 `HomePage` 注册处理;外壳公共分派不认它 → 交给页面)。 */
export function v2AwardAction(card: Pick<V2AwardCard, 'code'>): string {
  return `award/${encodeURIComponent(card.code)}`;
}

/** 获奖块的三种状态:还没取到(首渲染)/ 取到了(可能是空列表)/ 取失败。 */
export type V2AwardsState = { kind: 'loading' } | { kind: 'ready'; cards: V2AwardCard[] } | { kind: 'failed' };

// 勘误(§7 Q11 6①B · D-712):原先空列表 / 取失败各显示一句(「暂无近期获奖」「近期获奖加载失败,请稍后再试」,closing-diff-P2 #4)。
// PO 定「有数据才出现」,两端取数前 / 空列表 / 取失败都整块不画,那两句话随之删除(`failed` 状态仍保留,只是不画)。

/** 浏览器侧取一次近期大奖(api.ts `v2BigWinsFeed`)。失败不重试、不抛,返回 `failed`。 */
export async function fetchAwards(): Promise<V2AwardsState> {
  try {
    const r = await v2BigWinsFeed();
    if (!r.ok) return { kind: 'failed' };
    return { kind: 'ready', cards: toAwardCards(r.data.feed) };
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
