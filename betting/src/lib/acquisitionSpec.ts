// 获客来源采集的**判定层**(PRD 2026-08-02-acquisition-capture)。
//
// **纯函数、零 IO、不挂 `server-only`** —— 三条理由缺一不可:
//   ① 它要在 **middleware(edge runtime)** 里跑,那里连不上数据库、也没有 Node API;
//   ② 挂了 `server-only` 单测就 import 不进来,判定进不了测试 = 改坏了不会红(②ˣ);
//   ③ 判定是这批唯一「错了不报错、只是采到错东西」的地方,必须能喂真实形状进去跑。

import { isAdminSurface } from './adminSides';

export const VISITOR_COOKIE = 'bs_av';
/**
 * **本次访问**标识(事件仓一期,2026-08-04)。与上面的匿名标识是一对:
 *   · `VISITOR_COOKIE` = **谁**(跨访问,180 天)
 *   · `VISIT_COOKIE`   = **哪一次访问**(会话 cookie,关掉浏览器即失效)
 *
 * 放在同一处、共用同一个随机串生成器,是因为它们是同一件事的两面:
 * middleware 在**零 IO** 的前提下给来访者种的匿名标识。分两个文件写必然漂。
 *
 * **一次访问 = 一个浏览器会话**(不是标签页 —— cookie 是浏览器级的,
 * 做不到标签页级;PRD v1 曾写「标签页」而实现用 cookie,自相矛盾,v2 已改)。
 * 已知边界,接受并写明:浏览器「恢复上次会话」会让它跨重启存活,
 * 于是个别访问会横跨数天。界面口径因此说「≈ 一次打开浏览器的使用」,不承诺精确。
 *
 * 同样 `httpOnly` —— 玩家端 JS 没有任何用途读它,读得到只是白多一个 XSS 面
 * (与匿名标识同一条理由)。所以服务端一律从 cookie 读,**不从请求体收**:
 * 前端传值等于把同一个量做出两个来源,而其中一个还是可伪造的。
 */
export const VISIT_COOKIE = 'bs_vis';
/** 一次性短命 cookie:middleware 判到来源后塞进去,写入路由消费完立刻清掉。
 *  **不用 header** —— 广告落地常带重定向,重定向后 header 会丢,而 cookie 活得下来。 */
export const PENDING_COOKIE = 'bs_acq';

export const VISITOR_MAX_AGE_DAYS = 180;
export const PENDING_MAX_AGE_SEC = 60;
/** touch 行保留期。**与匿名标识同寿命** —— 两者对不齐就会出现
 *  「标识还认得这个人、但他的历史已被删光」,表现是归因静默取到空。 */
export const TOUCH_RETENTION_DAYS = 180;

/** 同一访客、同一来源组合,窗口内只算一次。不去重的话「来过几次」会被刷新次数污染。 */
export const DEDUPE_WINDOW_MS = 30 * 60_000;
/** 每访客上限。注意它挡不住「清 cookie 换新访客」—— 那由写入侧的 IP 限流兜(PRD §3.6)。 */
export const MAX_TOUCHES_PER_VISITOR = 50;

export const MAX_UTM_LEN = 200;
export const MAX_REF_LEN = 64;
export const MAX_PATH_LEN = 300;

/** 只带 `?ref=` 时的渠道位取值。去掉付费广告后,推广员导流是当前唯一真实获客渠道。 */
export const REFERRAL_CHANNEL = 'referral';

/**
 * **代理归属回落**窗口(2026-08-05 用户定:30 天,行业惯例)。
 *
 * 解决的问题:玩家点了推广链接 `?ref=CODE`,当时没注册;隔天自己打开首页注册 ——
 * 注册请求里没有 `ref`,于是 `referredById` 为空,**这个推广员白带了一个人**,
 * 而报表里那条 touch 明明记着他来过。分佣依据与渠道效果两条线各记各的,谁都不去看对方。
 *
 * 回落只在**注册请求本身没带推广码**时才发生 —— 显式带的永远优先,
 * 因为那是玩家此刻正在使用的那条链接,比历史更近。
 *
 * **不回填存量玩家**(同日用户定):已注册的人改归属 = 改分佣依据,
 * 而分佣已经按旧归属算过、发过钱了。只对今后新注册生效。
 */
export const REFERRAL_FALLBACK_DAYS = 30;

export interface ReferralTouch {
  utmSource: string | null;
  utmCampaign: string | null;
  /** 2026-08-08 起独立记的推广码。此列之前的历史 touch 是 null,走 utmCampaign 回退。 */
  refCode?: string | null;
  createdAt: Date;
}

/**
 * 从「注册前最后一次来源」里取回推广码。取不到返回 null。
 *
 * 三道判据,每一道都对应一种「取到了但不该用」:
 *  ① 这条 touch 必须真的带过推广码 —— 要么独立列 `refCode` 有值(2026-08-08 起),
 *     要么它是纯 ref 链接(`utmSource === 'referral'`,推广码在活动位里)。
 *     **旧边界已解除**(2026-08-08 勘误):此前同时带 UTM 的推广链接推广码会被丢掉,
 *     那种链接回落不了 —— 现在 `refCode` 独立成列,渠道位仍按 UTM 优先,两不牺牲。
 *  ② 活动位非空 —— 空串是 URL 拼接事故,认成推广码会去查一个叫「空」的代理。
 *  ③ 在 30 天窗口内 —— 半年前点过一次链接不该决定今天的分佣归属。
 *
 * 时间比较**只判上界**:touch 的时间戳来自我方数据库(`@default(now())`),
 * 不是玩家可控输入;为几毫秒的时钟偏差加一道下界闸,只会造出「刚点完链接就注册反而回落不了」
 * 这种边界缺陷(行为特征那批的 d90 窗口刚栽过同型的一次)。
 */
export function referralCodeFromTouch(t: ReferralTouch | null | undefined, now: Date): string | null {
  if (!t) return null;
  // 新列优先;取不到再退回「纯 ref 链接把推广码放在活动位」那套(此列之前的历史数据)。
  const code = cleanValue(t.refCode, MAX_REF_LEN)
    ?? (t.utmSource === REFERRAL_CHANNEL ? cleanValue(t.utmCampaign, MAX_REF_LEN) : null);
  if (!code) return null;
  if (now.getTime() - t.createdAt.getTime() > REFERRAL_FALLBACK_DAYS * 86_400_000) return null;
  return code;
}

export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] as const;

export interface Touch {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  /** 链接里的 `?ref=`,与渠道位无关地记一份。见 `detectTouch` 里那段注释。 */
  refCode: string | null;
  utmTerm: string | null;
  utmContent: string | null;
  referrerHost: string | null;
  landingPath: string;
}

export interface DetectInput {
  /** 落地路径(已剥 query),如 `/games/dice` */
  pathname: string;
  /** 原始 query 串或已解析的 params */
  search: string | URLSearchParams;
  /** `referer` 头原文 */
  referrer: string | null | undefined;
  /** 本站域名(判「站内导航」用) */
  selfHost: string;
}

/**
 * 后台不是获客面 —— 运营自己点后台不该被记成一次访问。
 *
 * 2026-08-13 起判据收进 `adminSides.isAdminSurface`(后台从一个前缀变成两个)。
 * 这里保留这个名字是因为它已被调用点与测试引用;**实现只留一份**,
 * 漏掉新的一侧的表现是「平台运营点自己的后台被记成获客流量」,污染渠道效果报表 ——
 * 不报错、不难看,只是报表里悄悄多出一批自己人的"访问"。
 */
export function isAdminPath(pathname: string): boolean {
  return isAdminSurface(pathname);
}

/** 清洗单个取值:trim、去掉控制字符、截断。**空串一律当作没有** ——
 *  `?utm_source=` 是常见的 URL 拼接事故,认成「有来源」会凭空造出一个叫「空」的渠道,
 *  而且它会覆盖掉之前那次真实的推广来源。 */
export function cleanValue(v: string | null | undefined, max: number): string | null {
  if (typeof v !== 'string') return null;
  // 控制字符用 \u 转义写,**不要写字面字符** —— 它们在编辑器与传输里会被吃掉,
  // 变成一个看起来正常、实际什么都不匹配的正则(写这行时刚踩过一次)。
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!s) return null;
  return s.slice(0, max);
}

/**
 * referrer → **域名**。站内导航与畸形值都返回 null。
 *
 * 只留域名是红线(PRD §3.4):「从 t.me 来的」是渠道,`t.me/xxx/123` 是行为轨迹 ——
 * 后者我们明确不采。
 */
export function referrerHostOf(referrer: string | null | undefined, selfHost: string): string | null {
  if (!referrer) return null;
  let host: string;
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    return null; // 畸形 referer 头:不猜,当没有
  }
  if (!host) return null;
  const self = (selfHost || '').split(':')[0].toLowerCase();
  if (host === self) return null; // 站内导航不是新来源
  return host.slice(0, MAX_UTM_LEN);
}

/**
 * 这次访问算不算一次「来源接触」。返回 null = 不记。
 *
 * **直接访问必须返回 null**(无 UTM、无 ref、无外部 referrer)。用户选的是 last-touch,
 * 如果直接访问也算一次,那么玩家看完推广链接、隔天自己打开首页再注册,来源就会被覆盖成
 * 「直接」—— 推广白做了却看不出来。业内把这条叫 last **non-direct** touch。
 */
export function detectTouch(input: DetectInput): Touch | null {
  if (isAdminPath(input.pathname)) return null;

  const params = typeof input.search === 'string'
    ? new URLSearchParams(input.search.startsWith('?') ? input.search.slice(1) : input.search)
    : input.search;

  const utmSource = cleanValue(params.get('utm_source'), MAX_UTM_LEN);
  const utmMedium = cleanValue(params.get('utm_medium'), MAX_UTM_LEN);
  const utmCampaign = cleanValue(params.get('utm_campaign'), MAX_UTM_LEN);
  const utmTerm = cleanValue(params.get('utm_term'), MAX_UTM_LEN);
  const utmContent = cleanValue(params.get('utm_content'), MAX_UTM_LEN);
  const ref = cleanValue(params.get('ref'), MAX_REF_LEN);
  const referrerHost = referrerHostOf(input.referrer, input.selfHost);

  const hasUtm = !!(utmSource || utmMedium || utmCampaign || utmTerm || utmContent);
  if (!hasUtm && !ref && !referrerHost) return null; // 直接访问 / 站内导航

  // **UTM 优先于 ref**:运营显式打了渠道标记时,那是更具体的意图。
  // 只带 ref 时才把渠道位填成 'referral'、把推广码放进活动位 ——
  // 推广链接通常只带 `?ref=CODE`,不这么做的话主渠道一条都记不到。
  const source = hasUtm ? utmSource : (ref ? REFERRAL_CHANNEL : null);
  const campaign = hasUtm ? utmCampaign : ref;

  return {
    utmSource: source,
    utmMedium: hasUtm ? utmMedium : null,
    utmCampaign: campaign,
    utmTerm: hasUtm ? utmTerm : null,
    utmContent: hasUtm ? utmContent : null,
    // **ref 无条件独立记一份**(2026-08-08)。上面的「UTM 优先」只决定渠道位怎么填,
    // 不该顺带把推广码丢掉 —— 丢了的后果是代理带来的人回落不到他名下。
    refCode: ref,
    referrerHost,
    landingPath: (input.pathname || '/').slice(0, MAX_PATH_LEN),
  };
}

/** 去重指纹:同一访客窗口内产出同一指纹 = 同一次触达(刷新 / 前进后退)。
 *  **落地路径不进指纹** —— 同一条推广链接落到不同页仍是同一次触达。 */
export function touchFingerprint(t: Touch): string {
  // `refCode` **必须进指纹**(2026-08-08 随独立列一起补):同一渠道下换了个代理
  // (`?utm_source=tg&ref=A` → `?utm_source=tg&ref=B`)是**两次不同的触达**,
  // 归属该给后来那位。漏掉它会被当成重复触达丢弃,症状与「推广码没存下来」一样 ——
  // 代理白带一个人,而报表看不出任何异常。
  return [t.utmSource, t.utmMedium, t.utmCampaign, t.utmTerm, t.utmContent, t.refCode, t.referrerHost]
    .map((v) => v ?? '')
    .join('|');
}

/** 访问标识的形状判定:32 位十六进制。
 *  读侧要校验 —— cookie 是客户端可改的,原样落库等于让人往事件行里写任意串。
 *  形状不对 → 当作没有(null),**不报错**:埋点失败永远不该影响玩家的请求。 */
export function isValidVisitId(v: string | undefined | null): v is string {
  return typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
}

export function isDuplicate(prev: Touch & { createdAt: Date }, next: Touch, now: Date): boolean {
  if (touchFingerprint(prev) !== touchFingerprint(next)) return false;
  return now.getTime() - prev.createdAt.getTime() < DEDUPE_WINDOW_MS;
}

/** 随机匿名标识。**不含任何可识别信息** —— 它只是一个不透明的随机串。
 *  访问标识(`VISIT_COOKIE`)共用它:同样是 32 位十六进制随机串,没有第二种口径。 */
export function newVisitorId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes); // edge 与 node 都有 globalThis.crypto
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 短命 cookie 的载荷编解码。
 *
 * **用 base64url,不用 `encodeURIComponent`。** 后者写出来的值里全是 `%`,而
 * cookie 的写侧(`res.cookies.set`)本来就会再编一次、读侧再解一次 ——
 * 于是「能不能读回来」取决于框架编解码的次数**恰好**对得上。实测第一版就是双重编码
 * (`%7B` 变成 `%257B`),而它在 middleware 单测里才现形:整条链路端到端跑通与否,
 * 完全押在一个没人写下来的约定上。base64url 的字符集不含任何需要转义的字符,
 * 编几次都是它自己,这类问题从根上消失。
 *
 * **解码失败返回 null,不抛** —— 它是玩家浏览器传上来的,当不可信输入处理;
 * 一条采集数据坏掉的代价远小于让页面 500。
 */
export function encodePending(t: Touch): string {
  const bytes = new TextEncoder().encode(JSON.stringify(t));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodePending(raw: string | undefined): Touch | null {
  if (!raw) return null;
  try {
    const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const o = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (typeof o?.landingPath !== 'string') return null;
    const pick = (k: string, max: number) => cleanValue(o[k] as string | null, max);
    const t: Touch = {
      utmSource: pick('utmSource', MAX_UTM_LEN),
      utmMedium: pick('utmMedium', MAX_UTM_LEN),
      utmCampaign: pick('utmCampaign', MAX_UTM_LEN),
      utmTerm: pick('utmTerm', MAX_UTM_LEN),
      utmContent: pick('utmContent', MAX_UTM_LEN),
      // 待归因 cookie 里同样要带推广码 —— 漏在这里的话,「跨会话回落」那条路上
      // 推广码又丢了一次,而症状与采集侧丢失一模一样(代理白带一个人)。
      refCode: pick('refCode', MAX_REF_LEN),
      referrerHost: pick('referrerHost', MAX_UTM_LEN),
      landingPath: (o.landingPath as string).slice(0, MAX_PATH_LEN),
    };
    // 全空的载荷没有意义(而且会被误当成一次「直接访问」的 touch 记下来)
    if (!t.utmSource && !t.utmCampaign && !t.refCode && !t.referrerHost) return null;
    return t;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 渠道效果报表的**口径层**(PRD 2026-08-03-channel-report)。
//
// 与上面的采集判定同住一个文件,理由相同:**零依赖纯函数**,单测能喂真实形状进去跑。
// 报表这一层的每一条都是「错了不报错、只是给出一个看起来合理的错结论」——
// 而错结论会变成砍预算这类真实决策,所以每条都必须能被单独判红。
// ─────────────────────────────────────────────────────────────────────────────

/** 有来源、但采不到渠道名时的桶名。运营看到它就知道该去把推广链接的 UTM 补全。 */
export const NO_CHANNEL_NAME = '(有来源·无渠道名)';

/**
 * 渠道键:**三级回退**。
 *
 * 为什么不能直接用 `acqSource`(审查发现①,实测):采集层有三种「有来源但没渠道名」的形态 ——
 * 从外站点进来(渠道名空、只有域名)· 只带 `utm_medium` · 只带 `utm_campaign`。
 * 直接 `GROUP BY acqSource` 会让它们和「直接访问」一起掉进同一个 null 桶,
 * **「从 t.me 点进来的」这一整类会从报表上消失** —— 不报错、不缺数,人就是不见了。
 *
 * 返回 null = 这个人没有任何来源(直接访问 / 未采集),不属于任何渠道行。
 */
export function channelKeyOf(u: {
  acqSource?: string | null; acqReferrerHost?: string | null; acqAt?: Date | null;
}): string | null {
  if (u.acqSource) return u.acqSource;
  if (u.acqReferrerHost) return u.acqReferrerHost;
  return u.acqAt ? NO_CHANNEL_NAME : null;
}

export type AcqClass = 'named' | 'direct' | 'unknown';

/**
 * 一个玩家属于哪一类来源。
 *
 * `capturedSince` = **本租户库里最早的一条 `acqAt`**,不是写死常量(审查发现⑦)。
 * 写死的话,某个 9 月才部署的自托管实例会把它的全部存量玩家误标成「直接访问」——
 * 而那是一个看起来完全正常的错误结论。传 null(一条采集都没有)→ 全部算「未采集」。
 *
 * **「直接访问」与「未采集」必须分开**:前者是结论(他真的是自己找上门的),
 * 后者是数据缺失(那时候还没开始采)。混成一格会凭空造出一个巨大的假渠道。
 */
export function classifyAcquisition(
  u: { acqAt?: Date | null; createdAt: Date },
  capturedSince: Date | null,
): AcqClass {
  if (u.acqAt) return 'named';
  if (!capturedSince) return 'unknown';
  // 边界:注册时刻**恰好等于**起始时刻算「直接访问」—— 那一刻采集已经在跑了
  return u.createdAt.getTime() >= capturedSince.getTime() ? 'direct' : 'unknown';
}

/**
 * 访问 → 注册转化率(0–1)。分母为 0 → **null**,不是 0 也不是 NaN。
 *
 * **不做 100% 上限截断**(审查发现⑤):分子分母是两个不同的人群 ——
 * 一个人 8/1 访问、8/5 注册,窗口选 8/3–8/10 时注册算得到而访问算不到,
 * 于是这个比率**可以超过 100%**。截断会把口径问题藏起来;
 * 让它显示 120%,人才会去读旁边那句「这列看趋势,不是精确转化率」。
 */
export function conversionRate(registrations: number, visits: number): number | null {
  if (!Number.isFinite(visits) || visits <= 0) return null;
  return registrations / visits;
}

/**
 * 这个时间窗里的**访问数**可信吗?
 *
 * touch 行只留 180 天而 `User.acq*` 永久 —— 超保留期的区间,访问数被清理掉了
 * 而注册人数还在,**转化率会虚高到离谱且看起来完全正常**。
 * 不可信时前端显示「—」,而不是显示一个算得出来但是错的数字。
 */
export function touchDataTrustworthy(windowDays: number): boolean {
  return windowDays > 0 && windowDays <= TOUCH_RETENTION_DAYS;
}

/**
 * 后端指标(首充率 / 人均净存款)的成熟期。
 *
 * cohort 口径的必然陷阱(审查发现③):「最近 7 天注册的人」首充率一定低于
 * 「最近 90 天注册的人」—— 不是渠道差,是他们**还没来得及充**。
 * 运营切时间窗横向比,会得出与事实相反的结论。
 * 口径与漏斗的「7 日回访只统计注册满 7 天的人」同一个数,别各写各的。
 */
export const MATURITY_DAYS = 7;

/** 注册满 `MATURITY_DAYS` 才计入后端指标。前端指标(注册数/访问数)不设成熟期,它们当天就是终值。 */
export function isMature(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() >= MATURITY_DAYS * 86_400_000;
}

/** 低于这个注册人数,「人均」类指标是噪声(审查发现⑥):2 个人的人均 $500 会稳居榜首。 */
export const SMALL_SAMPLE_MIN = 10;

export function isSmallSample(registrations: number): boolean {
  return registrations < SMALL_SAMPLE_MIN;
}

/** 触发「疑似采集已停」警示的两个条件。 */
export const SUSPECT_NO_SOURCE_RATIO = 0.9;
export const SUSPECT_MIN_REGISTRATIONS = 10;

/**
 * 窗口内新注册里没有来源的占比是否高到**可疑**(审查发现⑩)。
 *
 * 这是本报表最危险的一种失效:采集若静默停掉,新注册的人来源全空 → 全落进「直接访问」行 →
 * 报表告诉运营「推广一个人都没带来」,**而它看起来完全正常**,运营据此砍掉推广预算。
 *
 * 采集批的健康出口在**部署指南页**,而看报表的人不会去看运维页 ——
 * 所以健康信号必须**也出现在消费数据的地方**(数同类)。
 *
 * 与「存量未采集占比高」是**两件事**:那条讲历史存量(已知事实),
 * 这条讲**有没有故障**。两条判据、两句文案,不许合并。
 *
 * **入参必须排除历史存量**:传「采集期之后注册却没来源的人数」与「采集期之后的注册总数」。
 * 一度想改成「数所有没来源的人」以覆盖「采集从未工作过」,当场撤回 ——
 * 上线初期存量占绝大多数,那样会让一个工作正常的系统天天报警,
 * 而**开箱即误报的警报,三天后就没人看了**。
 *
 * 已知盲区(有意保留):库里一条 `acqAt` 都没有时本判据恒为 false。
 * 新部署还没人带来源进站是完全正常的,分不出「冷启动」与「一开始就坏了」——
 * 那一侧由部署指南页的健康出口负责,两条信号各管一段。
 */
export function suspectCaptureStopped(noSourceCount: number, newRegistrations: number): boolean {
  if (newRegistrations < SUSPECT_MIN_REGISTRATIONS) return false;
  return noSourceCount / newRegistrations >= SUSPECT_NO_SOURCE_RATIO;
}
