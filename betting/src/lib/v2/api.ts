// /v2 浏览器侧的接口客户端(T02)。**只包现有接口,不另造认证**(PRD §0)。
// 客户端组件可直接 import:本文件只用 `fetch`,不引任何带 IO 的服务端层(`test/clientBundleSafety.test.ts` 管)。
//
// 约定:
// · 失败语义原样透出 `{ ok:false, status, message }` —— message 就是接口返回的那句(如 401「账号或密码错误」、
//   428「需要两步验证动态码」、429 限流 / 锁定),页面照着显示,不改写、不猜。
// · **不重试**(PRD §3.4 幂等:沿用接口既有限流,前端不重试提交)。网络断了返回 status 0。
// · 金额只以接口给的字符串(最小单位)透出,展示换算走 `@/lib/money`,不许 parseFloat。

export type V2Result<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

/** 网络不通 / 响应不是 JSON 时给玩家看的话(接口没机会说话的情形)。 */
export const V2_NETWORK_ERROR = '网络异常,请稍后再试';

/**
 * 唯一的请求函数。`accept` 是可选的形状闸:接口回了 `ok:true` 但 `data` 不是调用方要的形状时,
 * 按失败返回(状态码照实,话术同网络错误)—— 页面不会拿到一个半空的对象。
 */
async function call<T>(method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown, accept?: (data: unknown) => boolean): Promise<V2Result<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, message: V2_NETWORK_ERROR };
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const rec = json && typeof json === 'object' ? (json as Record<string, unknown>) : null;
  if (res.ok && rec && rec.ok === true && (!accept || accept(rec.data))) return { ok: true, data: rec.data as T };
  const message = rec && typeof rec.error === 'string' && rec.error ? rec.error : V2_NETWORK_ERROR;
  return { ok: false, status: res.status, message };
}

/** `POST /api/auth/login`。动态码与备用恢复码是**两个字段**(见该路由接收处说明),只填其一。 */
export type V2LoginInput = { username: string; password: string; token?: string; recoveryCode?: string };
export function v2Login(input: V2LoginInput) {
  return call<Record<string, unknown>>('POST', '/api/auth/login', input);
}

/** `POST /api/auth/register`。验证码图取自 `GET /api/captcha`(见 `V2_CAPTCHA_URL`)。 */
export type V2RegisterInput = {
  username: string;
  password: string;
  confirmPassword: string;
  captcha: string;
  telegram?: string;
  email?: string;
  ref?: string;
  refPrefilled?: boolean;
};
export function v2Register(input: V2RegisterInput) {
  return call<Record<string, unknown>>('POST', '/api/auth/register', input);
}

/** 验证码图地址。刷新时在 `useEffect` / 点击里拼一个计数器参数,别在首渲染拼时间戳(水合安全)。 */
export const V2_CAPTCHA_URL = '/api/captcha';

/**
 * `POST /api/auth/logout`。发请求**之前**先切断客服身份(T03,口径同旧站 `lib/playerLogout.ts`,理由见那里):
 * 不切的话,下一个在同一台设备上登录的人接着用上一个人的客服会话。客服没加载或它自己抛错,都不挡退出。
 */
export function v2Logout() {
  try {
    (window as unknown as { AiSupport?: { logout?: () => void } }).AiSupport?.logout?.();
  } catch {
    // 不挡退出
  }
  return call<{ loggedOut: boolean }>('POST', '/api/auth/logout');
}

/** `GET /api/account/profile`(只列 /v2 用得到的字段)。 */
export type V2Profile = { id: string; username: string; displayName: string | null; avatarUrl: string | null; telegram: string | null };
export function v2Profile() {
  return call<V2Profile>('GET', '/api/account/profile');
}

/** `GET /api/wallet`。`balance` 是最小单位的整数字符串,`display` 是接口已换算好的展示串。 */
export type V2Wallet = { currency: string; balance: string; display: string; pendingWithdrawal: string };
export function v2Wallet() {
  return call<V2Wallet>('GET', '/api/wallet');
}

/** `GET /api/notifications`。 */
export type V2Notifications = {
  unread: number;
  items: Array<{ id: string; title: string; body: string; senderType: string; senderLabel: string; createdAt: string; read: boolean }>;
};
export function v2Notifications() {
  return call<V2Notifications>('GET', '/api/notifications');
}

// ── 页面单收编进来的三个接口(T02c;原先散在页面目录里各写一份 fetch)─────────────

/** `GET /api/feed?big=1` 里 /v2 用得到的字段(金额是 `fromMinorUnits` 出来的小数串,展示走 `@/lib/money`)。 */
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
/** 近期大奖(首页「近期获奖」)。`feed` 不是数组按失败返回。 */
export function v2BigWinsFeed() {
  return call<{ feed: V2FeedItem[] }>('GET', '/api/feed?big=1', undefined, (d) => Array.isArray((d as { feed?: unknown } | null)?.feed));
}

/** `GET /api/auth/referral-code/prefill`:注册时会回落绑上的那个推广码(没有则 `code` 为空 / 缺省)。 */
export function v2ReferralPrefill() {
  return call<{ code?: unknown }>('GET', '/api/auth/referral-code/prefill');
}

/** `GET /api/games/browse` 的查询参数(大厅翻页 / 厂商筛选 / 搜索)。 */
export type V2BrowseQuery = { hall?: string | null; sub?: string | null; q?: string | null; offset?: number; limit?: number };
/** 大厅接口地址:空参数不拼,`offset` / `limit` 为 0 也不拼(接口自有默认)。 */
export function v2BrowseUrl(p: V2BrowseQuery): string {
  const sp = new URLSearchParams();
  if (p.hall) sp.set('hall', p.hall);
  if (p.sub) sp.set('sub', p.sub);
  if (p.q) sp.set('q', p.q);
  if (p.offset) sp.set('offset', String(p.offset));
  if (p.limit) sp.set('limit', String(p.limit));
  const qs = sp.toString();
  return qs ? `/api/games/browse?${qs}` : '/api/games/browse';
}
/** 接口原样的一页(条目字段由页面收成自己的形状)。`data` 不是对象按失败返回。 */
export type V2BrowseRaw = { items?: unknown[]; total?: number; nextOffset?: number | null };
export function v2GamesBrowse(p: V2BrowseQuery) {
  return call<V2BrowseRaw>('GET', v2BrowseUrl(p), undefined, (d) => Boolean(d) && typeof d === 'object');
}

// ── 第二批(战役 2026-12-24-v2-features)──────────────────────────────────────
// 条目 / 数据的类型由页面给(`T`),这里不引 `src/lib` 下的类型 —— 本文件的守卫不许它依赖 `./v2` 之外的 lib。

/** `GET /api/wallet/history`:`type` 空串 = 全部。 */
export function v2WalletHistory<T>(p: { type: string; limit: number; offset: number }) {
  const sp = new URLSearchParams({ limit: String(p.limit), offset: String(p.offset) });
  if (p.type) sp.set('type', p.type);
  return call<{ items: T[]; total: number }>('GET', `/api/wallet/history?${sp.toString()}`, undefined, (d) => {
    const x = d as { items?: unknown; total?: unknown } | null;
    return Array.isArray(x?.items) && typeof x?.total === 'number';
  });
}

/** `GET /api/account/stats`:近 7 天 / 近 30 天 / 累计。 */
export function v2AccountStats<T>(period: string) {
  return call<T>('GET', `/api/account/stats?period=${encodeURIComponent(period)}`, undefined, (d) => Array.isArray((d as { series?: unknown } | null)?.series));
}

/** `GET /api/account/bets`:一页 20 条;`cursor` 用上一页给的 `next`,第一页传 null。 */
export function v2AccountBets<T>(p: { type: string; status: string; days: string; cursor: string | null }) {
  const sp = new URLSearchParams({ type: p.type, status: p.status, days: p.days });
  if (p.cursor) sp.set('cursor', p.cursor);
  return call<T>('GET', `/api/account/bets?${sp.toString()}`, undefined, (d) => {
    const x = d as { items?: unknown; next?: unknown } | null;
    return Array.isArray(x?.items) && (x?.next === null || typeof x?.next === 'string');
  });
}

/** `POST /api/notifications`:标为已读(一条或全部),回剩下的未读数。 */
export function v2MarkRead(what: string | 'all') {
  return call<{ unread: number }>('POST', '/api/notifications', what === 'all' ? { all: true } : { ids: [what] },
    (d) => typeof (d as { unread?: unknown } | null)?.unread === 'number');
}

/** `GET /api/announcements`:本站已发布的公告,置顶在前。 */
export type V2Announcement = { id: string; title: string; body: string; pinned: boolean; createdAt: string };
export function v2Announcements() {
  return call<{ announcements: V2Announcement[] }>('GET', '/api/announcements', undefined, (d) => Array.isArray((d as { announcements?: unknown } | null)?.announcements));
}

/** 安全中心的接口(`/api/account/<name>`:改密码、支付密码、两步验证、邮箱、设备、登录记录)。流程在 `lib/accountSecurityFlow.ts`。 */
export function v2Security<T>(method: 'GET' | 'POST', name: string, body?: object) {
  return call<T>(method, `/api/account/${name}`, body);
}

const isAmount = (v: unknown): v is string => typeof v === 'string' && /^-?\d+$/.test(v);
/** `GET /api/vip`:等级、经验、各等级权益(`enabled: false` = 本站没开 VIP)。形状由页面给(旧站 `(promo)/vip/shared`)。 */
export function v2VipView<T>() {
  return call<T>('GET', '/api/vip', undefined, (d) => {
    const x = d as { enabled?: unknown; tiers?: unknown } | null;
    return x?.enabled === false || Array.isArray(x?.tiers); // 没开 VIP 时接口不给等级表
  });
}
/** `GET /api/vip/rewards`:礼金发放记录。 */
export function v2VipRewards<T>() {
  return call<T>('GET', '/api/vip/rewards', undefined, (d) => Array.isArray((d as { rewardRecords?: unknown } | null)?.rewardRecords));
}
/** `GET /api/vip/rebate/claim`:返水总览 + 领取记录。 */
export function v2RebateOverview<T>() {
  return call<T>('GET', '/api/vip/rebate/claim', undefined, (d) => {
    const x = d as Record<string, unknown> | null;
    return Array.isArray(x?.claimRecords) && ['totalCents', 'claimedCents', 'claimableCents', 'minClaimCents', 'yesterdayRebateCents'].every((k) => isAmount(x?.[k]));
  });
}
/** `POST /api/vip/rebate/claim`:领取全部可领返水。**发钱动作,不许重试**(流程见 `claimFlow.ts`)。 */
export function v2RebateClaim() {
  return call<{ amountCents: string }>('POST', '/api/vip/rebate/claim', undefined, (d) => isAmount((d as { amountCents?: unknown } | null)?.amountCents));
}
/** `GET /api/account/referrals`:推广总览。形状由页面给(旧站 `(member)/referral/referralView`)。 */
export function v2ReferralView<T>() {
  return call<T>('GET', '/api/account/referrals', undefined, (d) => typeof (d as { programState?: unknown } | null)?.programState === 'string');
}
/** `GET /api/account/referrals/list`:下级名单 / 每日佣金,每页 50,游标由接口给。 */
export function v2ReferralList<T>(kind: 'invitees' | 'earnings', cursor: string | null) {
  const sp = new URLSearchParams({ kind });
  if (cursor) sp.set('cursor', cursor);
  return call<{ items: T[]; nextCursor: string | null }>('GET', `/api/account/referrals/list?${sp.toString()}`, undefined, (d) => Array.isArray((d as { items?: unknown } | null)?.items));
}
/** `POST /api/account/referrals/claim`:领取全部可领佣金。空列表 = 这一次没有领到(另一台设备先领走了)。**不许重试**。 */
export function v2ReferralClaim() {
  return call<{ claimed: { currency: string; amount: string }[] }>('POST', '/api/account/referrals/claim', undefined, (d) => Array.isArray((d as { claimed?: unknown } | null)?.claimed));
}
/** `GET /api/wallet/deposit`:本站开着的链与法币通道。形状由页面给(`components/wallet/depositFlow.ts`)。 */
export function v2DepositCatalog<T>() {
  return call<T>('GET', '/api/wallet/deposit', undefined, (d) => {
    const x = d as { networks?: unknown; sgpayChannels?: unknown } | null;
    return Array.isArray(x?.networks) && Array.isArray(x?.sgpayChannels);
  });
}
/** `POST /api/wallet/deposit`:取某条链的地址 / 法币下单 / 重试。**不许自动重试**。 */
export function v2DepositIssue<T>(body: object) {
  return call<T>('POST', '/api/wallet/deposit', body, (d) => {
    const x = d as { address?: unknown; creditedTokens?: unknown; orderId?: unknown } | null;
    return (typeof x?.address === 'string' && Array.isArray(x?.creditedTokens)) || typeof x?.orderId === 'string';
  });
}
/** `POST /api/wallet/deposit/rescan`:从链上重新核对自己这个地址。 */
export function v2DepositRescan<T>(body: object) {
  return call<T>('POST', '/api/wallet/deposit/rescan', body);
}
/** `GET /api/wallet/deposits`:自己最近的充值单。 */
export function v2DepositOrders<T>() {
  return call<T>('GET', '/api/wallet/deposits?limit=10', undefined, (d) => Array.isArray((d as { orders?: unknown } | null)?.orders));
}

/** `GET /api/wallet/withdraw`:能提到哪几条链、本站规则、设没设支付密码。 */
export function v2WithdrawCatalog<T>() {
  return call<T>('GET', '/api/wallet/withdraw', undefined, (d) => Array.isArray((d as { networks?: unknown } | null)?.networks));
}
/** `POST /api/wallet/withdraw`:提交提款。**不许自动重试**;流程与幂等钥匙在 `components/wallet/withdrawFlow.ts`。 */
export function v2WithdrawSubmit<T>(body: object) {
  return call<T>('POST', '/api/wallet/withdraw', body, (d) => {
    const x = d as Record<string, unknown> | null;
    return ['transactionId', 'status', 'usd', 'net', 'payoutAmount', 'payoutCurrency', 'toAddress'].every((k) => typeof x?.[k] === 'string');
  });
}

/** `/api/wallet/addresses`:收款地址的列(GET)、加(POST)、删(DELETE)。数据层与流程在 `components/wallet/addressBook*.ts`。 */
export function v2Addresses<T>(method: 'GET' | 'POST' | 'DELETE', body?: object) {
  return call<T>(method, '/api/wallet/addresses', body, method === 'GET' ? (d) => Array.isArray((d as { addresses?: unknown } | null)?.addresses) : undefined);
}
