/**
 * 后台六合彩「期次列表」的取数口径(纯模块,无 IO)。战役「六合彩修复」T09(2026-09-13)。
 *
 * ── 为什么要有这一层 ────────────────────────────────────────────────────
 * `GET /api/admin/lottery` 原来一律给「最近 100 期」,四个消费方各自从里面挑:
 * 期次管理翻这 100 期、开奖管理从里面筛待办、注单页拿它做期号下拉、配置页只要配置却也拉一遍。
 * 开张一年多的租户,第 101 期以后在**三处同时消失**:看不到、冲正点不到、老注单查不了期号 ——
 * 而且开奖管理里一期很早就封盘、一直没录号的期次,也会从待办表里消失。
 *
 * 现在由调用方**显式说要哪一份**(`view`):
 *   · 不带 / `page` —— 期次管理的一页(`page` / `pageSize`,口径与资金列表同一个解析器);
 *   · `review`      —— 开奖管理的待办:待录号 / 待审核 / 结算中的**全部**期次;
 *   · `issues`      —— 注单页期号下拉的搜索(`q`),不给全量;
 *   · `config`      —— 配置页只要配置,不碰期次。
 * **认不出来的 view 是错误,不回落成第一页** —— 拼错一个字的调用方静默拿到 20 期,
 * 正是本单要消灭的「看起来正常、其实截断」。
 */
import { parseFundsPage, type FundsPage } from './fundsListSpec';
import { LOTTERY_PENDING_STATUSES } from './lotteryTodoSpec';

/**
 * 开奖管理待办表装的状态:待录号 / 待审核(与顶栏待办条同一份 `LOTTERY_PENDING_STATUSES`)+ 结算中。
 * 结算中也留在表里的理由见 `LotteryClient.tsx` 的 `ReviewTab`(T03:不让那一行凭空消失)。
 */
export const REVIEW_QUEUE_STATUSES = [...LOTTERY_PENDING_STATUSES, 'SETTLING'] as const;
export type ReviewQueueStatus = (typeof REVIEW_QUEUE_STATUSES)[number];

export function isReviewQueueStatus(status: string): status is ReviewQueueStatus {
  return (REVIEW_QUEUE_STATUSES as readonly string[]).includes(status);
}

/**
 * 期号搜索一次最多列几期。这是**搜索结果的条数**,不是「够得着哪些期」的上限:
 * 打全期号时精确命中那一期一定排第一(`mergeIssueHits`),所以任何一期都选得到。
 */
export const DRAW_ISSUE_SEARCH_LIMIT = 20;

/** 期号搜索词的长度上限(期号形如 `2026-076`,64 足够;再长只是拿来打库的)。 */
export const DRAW_ISSUE_QUERY_MAX = 64;

export type DrawListQuery =
  /** `hideVoided` = 期次管理页「隐藏已作废」开关(PO 2026-09-24 选它替代物理删除;只筛选,不删数据)。 */
  | { view: 'page'; page: FundsPage; hideVoided: boolean }
  | { view: 'review' }
  | { view: 'issues'; q: string }
  | { view: 'config' }
  | { view: 'invalid'; raw: string };

export function parseDrawListQuery(sp: URLSearchParams): DrawListQuery {
  const v = sp.get('view');
  if (v === null || v === '' || v === 'page') {
    return { view: 'page', page: parseFundsPage(sp.get('page'), sp.get('pageSize')), hideVoided: sp.get('hideVoided') === '1' };
  }
  if (v === 'review') return { view: 'review' };
  if (v === 'issues') return { view: 'issues', q: (sp.get('q') ?? '').trim().slice(0, DRAW_ISSUE_QUERY_MAX) };
  if (v === 'config') return { view: 'config' };
  return { view: 'invalid', raw: v.slice(0, DRAW_ISSUE_QUERY_MAX) };
}

/**
 * 期号搜索结果:**精确命中的那一期排第一**,其余按原顺序、去重,截到上限。
 * 只取模糊匹配的前 N 条的话,打全了期号的那一期可能恰好排在第 N+1 位而被挤掉
 * (期号 `1` 能模糊匹配几十期)—— 运营打全了期号还选不到,只会以为没有这一期。
 */
export function mergeIssueHits<T extends { id: string }>(exact: T | null, hits: readonly T[], limit = DRAW_ISSUE_SEARCH_LIMIT): T[] {
  const rest = exact ? hits.filter((h) => h.id !== exact.id) : [...hits];
  return (exact ? [exact, ...rest] : rest).slice(0, limit);
}
