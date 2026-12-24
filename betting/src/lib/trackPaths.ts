// 玩家端页面浏览埋点的**路径归一化 + 白名单**(地基批 3)· 纯判定,可单测。
//
// ── 为什么这件事必须白名单,不能"存原样" ──────────────────────────────────
// 页面地址是**用户可控输入**,而这条链路的终点是一张只追加、永不修改的事件表。
// 原样存的后果不是"多点噪音",是**把 PII 永久写进日志**:query 里会出现邀请码、
// 订单号、搜索词;路径段里会出现用户名、地址、交易哈希。等发现时已经无法收回
// (ADR-18:AnalyticsEvent 只追加,绝不 update/delete)。
//
// 所以口径是**先归一化成模板、再对模板做白名单**,而不是"过滤掉危险字符":
// 黑名单式过滤永远漏,白名单漏的只是一个统计维度。
//
// ── 与"少一个页面就少一个特征"的取舍 ──────────────────────────────────────
// 白名单外的路径**直接丢**(返回 null),不降级成 `/other` —— 降级看起来更"完整",
// 实际上是把「新上的页面没登记」和「玩家真的去了个杂项页」混成一个桶,
// 而后者根本不存在。宁可缺一个维度,也不要一个含义不明的维度。

// ── 这张表必须与真实路由绑住,不能是手抄的 ────────────────────────────────────
// 2026-08-02 实测:初版三条写的是**根本不存在的地址** —— `/messages`(真实是
// `/notifications`)、`/bonuses`(真实是 `/bonus`)、`/transactions`(交易记录页
// 就是 `/wallet`)。后果不是"少一个维度",是**站内信页与奖金中心页的浏览量永久为 0**,
// 而三条幽灵条目还在表里,看起来像"配过了"。
//
// 这类缺陷单看每一行都写得对(格式对、位置对、名字像那么回事),错在它与另一处事实
// (app router 的目录结构)对不上 —— 没有任何东西逼这两处一致,漂移就是必然。
// 所以修法不是把三行改对,是让**漏登记与写错名字都会红**:
// `test/trackPaths.test.ts` 扫 `src/app` 的页面文件树逐条对照本表与下面的豁免表。

/** 允许上报的页面模板。**新增玩家页要顺手加一行**,否则那页的浏览量恒为 0。 */
export const TRACK_PATHS = [
  '/',
  '/games',
  '/games/:game',
  '/games/category/:cat',
  '/games/launch/:code',
  '/games/provider/:provider',
  '/lottery/:code',
  // 营销小游戏(2026-09-19):两款游戏页(入口是优惠中心的两个一级标签,列表页已删)
  '/minigames/:code',
  '/promotions',
  '/vip',
  '/rebate',
  '/rebate/detail',
  '/tasks',
  '/records',
  '/savings',
  '/credit',
  '/referral',
  '/wallet',
  '/wallet/deposit',
  '/wallet/withdraw',
  '/wallet/addresses',
  '/account',
  '/account/profile',
  '/account/security',
  '/notifications',
  '/bonus',
  '/checkin',
] as const;

export type TrackPath = (typeof TRACK_PATHS)[number];

/**
 * **有意不埋**的玩家页,连同理由。存在的意义是让守卫能区分「想清楚了不埋」与「忘了登记」——
 * 只有白名单一张表的话,两者长得一模一样,而后者才是缺陷。
 *
 * 新增玩家页时只有两条路:进 `TRACK_PATHS`,或进这里并写明为什么。
 */
export const NOT_TRACKED: Record<string, string> = {
  '/login': '匿名页:/api/track 拒未登录请求,埋了也一条收不到',
  '/register': '匿名页:同上。注册这件事由 user.registered 事件在服务端记,不靠页面浏览',
  // ── 密码找回三页(2026-08-05)。**有意不埋,而且不只是因为匿名** ──────────
  // 这三页的访问本身就是敏感信息:一条「谁在什么时候丢过账号」的记录。
  // 这一批的全部意义正是不让这类信息多一个落点,所以连页面浏览量都不留。
  // 需要知道这套机制是死是活的话,看 `password.reset.requested/completed`
  // 两型埋点 —— 它们只带「走的哪条路」,不带任何身份标识。
  '/forgot-password': '匿名页 + 访问本身敏感:漏斗看 password.reset.* 两型事件,不靠页面浏览',
  '/reset-password': '匿名页 + 地址里带一次性令牌:埋了等于把令牌抄进埋点表',
  // 新版玩家前端(PRD 2026-12-19-new-ui-v2-integration §11 F,PO 定首批不接埋点)。后续 /v2 子页也逐个登记在这里或进白名单。
  '/v2': '新版玩家前端首批不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/login': '新版玩家前端登录页(P1):同 /v2,首批不接埋点;登录这件事由 user.login 事件在服务端记,不靠页面浏览',
  '/v2/register': '新版玩家前端注册页(P1):同 /v2,首批不接埋点;注册由 user.registered 事件在服务端记,不靠页面浏览',
  '/v2/games': '新版玩家前端游戏大厅首批不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/games/:x': '新版玩家前端游戏大厅各分类页首批不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/offers': '新版玩家前端优惠页(P4):同 /v2,首批不接埋点(PO 定,PRD 2026-12-19 §11 F);报名 / 申请跳旧优惠页办理,不在这页发生',
  '/v2/me': '新版玩家前端个人中心(P4):同 /v2,首批不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/funds': '新版玩家前端资金明细(v2-features T01):同 /v2,不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/report': '新版玩家前端盈亏报表(v2-features T01):同 /v2,不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/bets': '新版玩家前端投注记录(v2-features T02):同 /v2,不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/messages': '新版玩家前端消息与公告(v2-features T03):同 /v2,不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/vip': '新版玩家前端VIP 特权(v2-features T05):同 /v2,不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/agency': '新版玩家前端代理(v2-features T05):同 /v2,不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/forgot-password': '新版玩家前端找回密码(v2-features T03):理由同 /forgot-password —— 匿名页 + 访问本身敏感',
  '/v2/reset-password': '新版玩家前端重设密码(v2-features T03):理由同 /reset-password —— 匿名页 + 地址里带一次性令牌,埋了等于把令牌抄进埋点表',
  '/v2/addresses': '新版玩家前端钱包管理(v2-features T06):同 /v2,不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/deposit': '新版玩家前端充值(v2-features T07):同 /v2,不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/withdraw': '新版玩家前端提款(v2-features T08):同 /v2,不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  '/v2/security': '新版玩家前端安全中心(v2-features T04):同 /v2,不接埋点(PO 定,PRD 2026-12-19 §11 F);它没有旧外壳里的 TrackBeacon,登记进白名单也收不到',
  // '/verify-email' 已于 2026-08-30 随「链接式邮箱验证」整条退役(改成 6 位验证码),
  // 页面与接口都不存在了。**勘误保留在这里**,免得下一个人以为是漏配的。
};

const ALLOWED = new Set<string>(TRACK_PATHS);

/** 动态段的模板化规则:第 N 段换成 `:name`。顺序即匹配优先级(长的在前)。 */
const DYNAMIC: Array<{ prefix: string[]; template: string }> = [
  { prefix: ['games', 'category'], template: '/games/category/:cat' },
  { prefix: ['games', 'launch'], template: '/games/launch/:code' },
  { prefix: ['games', 'provider'], template: '/games/provider/:provider' },
  { prefix: ['games'], template: '/games/:game' },
  { prefix: ['lottery'], template: '/lottery/:code' },
  { prefix: ['minigames'], template: '/minigames/:code' },
];

/**
 * 把客户端报上来的地址归一化成白名单里的模板;不在白名单里返回 null(调用方拒绝)。
 *
 * 处理顺序是有讲究的:**先砍 query/hash,再看路径** —— 反过来的话
 * `/account?token=xxx` 会先被当成 `/account` 通过、再把整串存下去。
 */
export function normalizeTrackPath(raw: unknown): TrackPath | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) return null;
  // 只收站内相对路径:`//evil.com` 与 `https://…` 都不是本站页面,收了就是在替别人记账
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;

  // ① 砍掉 query 与 hash(PII 最常见的藏身处)
  const path = raw.split('?')[0].split('#')[0];
  // ② 去掉尾斜杠(`/vip/` 与 `/vip` 是同一页,分成两行会让统计对不上)
  const trimmed = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  if (ALLOWED.has(trimmed)) return trimmed as TrackPath;

  // ③ 动态段模板化
  const segs = trimmed.split('/').filter(Boolean);
  for (const d of DYNAMIC) {
    if (segs.length === d.prefix.length + 1 && d.prefix.every((p, i) => segs[i] === p)) {
      return ALLOWED.has(d.template) ? (d.template as TrackPath) : null;
    }
  }
  return null;
}
