// 密码重置的**纯判定层**(2026-08-05,PRD `docs/prd/2026-08-05-password-reset.md`)。
// **无 IO,可单测。** 服务层与路由只负责取数与落库,判据全在这里。
//
// ── 为什么口径要抽出来 ────────────────────────────────────────────────────
// 这一批有四条恢复路径(邮箱 / 两步验证 / 支付密码 / 客服协助),它们成功之后的动作
// **必须完全一致**;而「令牌还有效吗」「冷静期还剩多久」这两个判断会在
// 服务层、接口层、玩家端提示、后台展示**四处**被问到。
// 各写一遍的结果是四份会各自漂移的答案 —— 而漂移的形态是静默的:
// 玩家端说「还有 3 小时」,提现闸说「还有 5 小时」,两边各自看都对。
//
// 判据机械:凡是「判定口径」,守卫必须是**喂真实数据形状进去跑一遍**,不能 grep 源码
// (纪律 ②ˣ)。所以这里全部是纯函数,`test/passwordReset.test.ts` 逐条喂边界值。

import { formatTenantMoment } from './tenantTime';

/** 令牌存活时长。邮箱链接与客服一次性码**共用同一个值** —— 两条路一样短命。 */
export const RESET_TOKEN_TTL_MS = 30 * 60_000;
// `EMAIL_VERIFY_TTL_MS` 已随链接式邮箱验证退役(2026-08-30)—— 现在的口径是
// `emailCodeSpec.EMAIL_CODE_TTL_MS`(10 分钟)。留着一个零引用的 24 小时常量,
// 下一个人会以为邮箱验证还有一天的窗口。

/**
 * 走的哪条路。**它不决定冷静期**(四条统一 24h,2026-08-05 用户第四轮拍板)——
 * 留着是为了审计、埋点与玩家提示文案能说清是哪条路。
 *
 * 前三条是玩家自助,`agent` 是客服协助(唯一没有技术性身份证明的一条)。
 */
export const RESET_VIA = ['email', 'totp', 'paymentPin', 'agent'] as const;
export type ResetVia = (typeof RESET_VIA)[number];

export function isResetVia(v: unknown): v is ResetVia {
  return typeof v === 'string' && (RESET_VIA as readonly string[]).includes(v);
}

/** 给玩家看的路径名。后台与玩家端共用,不许各写各的。 */
export const RESET_VIA_LABEL: Record<ResetVia, string> = {
  email: '邮箱链接',
  totp: '两步验证',
  paymentPin: '支付密码',
  agent: '客服协助',
};

// ── 枚举安全:三条「查无此人」路径的统一回答 ───────────────────────────────
//
// 找回接口**不许**泄漏「这个邮箱/用户名存不存在」。泄漏的后果不是隐私瑕疵:
// 它是一台账号枚举器,配上撞库表就能筛出这个站点的真实用户名单。
//
// 所以三种情况回答**完全一致**:① 账号不存在 ② 账号存在但邮箱没验证
// ③ 账号存在、邮箱已验证(真发了信)。**耗时也要一致** —— 见 `passwordReset.ts`
// 里那段「不管命不命中都跑一遍等价开销」。

/** 邮箱那条路的统一回答。命中与否都返回它。 */
export const UNIFORM_FORGOT_ANSWER = '如果该邮箱已绑定账号,我们已发出一封重置邮件,请查收(含垃圾邮件箱)。';

/**
 * 凭证那两条路(两步验证 / 支付密码)的统一失败回答。
 *
 * **不许分成「用户名不存在」和「验证码错误」两句** —— 那等于把用户名是否存在告诉对方。
 * 也不许分成「你没开两步验证」—— 那是在给攻击者标注哪些账号是软柿子
 * (第五轮复审据此砍掉了「找回页只显示可用路径」那条设计)。
 *
 * 出路指向客服,但**只说「帮你确认设置过哪种」,不说「协助找回」**:客服协助重置 2026-09-22 已下线(D-409),
 * 客服给不出重置码,也不能代为改密码 —— 能做的只是核实身份后告诉他该走哪一条。
 */
export const UNIFORM_CREDENTIAL_FAIL = '账号或验证信息不正确。如果你不确定设置过哪种方式,可以联系客服帮你确认。';

// ── 令牌有效性 ─────────────────────────────────────────────────────────────

export interface TokenRow {
  expiresAt: Date;
  usedAt: Date | null;
}

export type TokenReason = 'ok' | 'notFound' | 'used' | 'expired' | 'accountInactive';

export interface TokenVerdict {
  ok: boolean;
  reason: TokenReason;
  /** 给玩家看的话。**每种失败要说得出「接下来怎么办」**,不是一句「无效」。 */
  message: string;
}

const TOKEN_MESSAGES: Record<TokenReason, string> = {
  ok: '',
  notFound: '这个重置链接无效。可能是链接不完整,或者你之后又申请过一次(新的会让旧的立即失效)。请重新申请。',
  used: '这个重置链接已经用过了。每个链接只能用一次,请重新申请。',
  expired: '这个重置链接已过期(有效期 30 分钟)。请重新申请一个。',
  accountInactive: '该账号当前不可用,无法自助重置密码。请联系客服。',
};

/**
 * 令牌能不能用。三条:存在 · 没用过 · 没过期;外加账号仍然可用。
 *
 * **`now` 必须由调用方传** —— 判据不许锚在「此刻」上,否则单测没法喂边界
 * (纪律:凡是周期/时限类的量,问一句「同一份输入在明天跑,结果会变吗」)。
 */
export function tokenVerdict(
  row: TokenRow | null | undefined,
  userStatus: string | null | undefined,
  now: Date,
): TokenVerdict {
  const of = (reason: TokenReason): TokenVerdict => ({ ok: reason === 'ok', reason, message: TOKEN_MESSAGES[reason] });
  if (!row) return of('notFound');
  if (row.usedAt) return of('used');
  // **过期判定用 `<=`**:恰好到期的那一毫秒算过期。宁可严一毫秒,也不要留一个
  // 「刚好等于」的缝 —— 那条缝没有任何产品价值,却要在每次读代码时重新想一遍。
  if (row.expiresAt.getTime() <= now.getTime()) return of('expired');
  if (userStatus !== 'ACTIVE') return of('accountInactive');
  return of('ok');
}

// ── 提现冷静期 ─────────────────────────────────────────────────────────────

/**
 * 默认冷静期。**四条路径共用这一个值**(2026-08-05 用户第四轮拍板统一 24 小时,
 * 取消了按证据强度分级)。租户可在提现规则里改;0 = 关闭。
 *
 * 中间稿曾按证据强度分两档(邮箱/TOTP 24h,支付密码/客服 72h)——**勘误**:
 * 已被推翻。别看到 `passwordResetVia` 就以为它还在决定时长。
 */
export const RESET_COOLDOWN_HOURS_DEFAULT = 24;

export interface CooldownVerdict {
  /** 现在能不能提现 */
  blocked: boolean;
  /** 冷静期结束时刻;没在冷静期内则为 null */
  openAt: Date | null;
  remainingMs: number;
}

/**
 * 距上次**重置**密码不足冷静期 → 拦提现。
 *
 * 只有重置触发;玩家在安全中心用旧密码正常改密码**不写** `passwordResetAt`,
 * 因此不触发(他本来就在账户里,没有身份存疑的问题)。
 */
export function cooldownVerdict(
  passwordResetAt: Date | null | undefined,
  cooldownHours: number,
  now: Date,
): CooldownVerdict {
  const none: CooldownVerdict = { blocked: false, openAt: null, remainingMs: 0 };
  if (!passwordResetAt) return none;
  // 0 或负数 = 关闭。**负数也当关闭**:配置面理论上拦得住,但一个负数走到这里
  // 会让 openAt 落在过去、blocked 恒 false —— 与关闭同义,不如显式写出来。
  if (!Number.isFinite(cooldownHours) || cooldownHours <= 0) return none;
  const openAt = new Date(passwordResetAt.getTime() + cooldownHours * 3_600_000);
  const remainingMs = openAt.getTime() - now.getTime();
  if (remainingMs <= 0) return none;
  return { blocked: true, openAt, remainingMs };
}

/**
 * 拒绝提现时给玩家的话。**必须带具体开放时刻** —— 「暂时不能提现」这种说法
 * 会让玩家反复试、反复找客服,而他真正想知道的只有「什么时候可以」。
 *
 * `tzOffsetMin` 取自 `tenantTzOffsetMin(tenant)`:显示的是**玩家那边的时间**,
 * 拿服务器时区去说「今晚 8 点」对跨时区的玩家是错的。
 */
export function cooldownMessage(openAt: Date, tzOffsetMin: number): string {
  // 时刻的写法走 `tenantTime` 的唯一实现 —— 登录提醒(2026-08-06)也要写同一种时刻,
  // 各写一遍的结果是同一个时刻在两条消息里差几小时,而两处单看都"对"。
  return `为保护账户安全,密码重置后 ${RESET_COOLDOWN_HOURS_DEFAULT} 小时内暂不能提现,将于 ${formatTenantMoment(openAt, tzOffsetMin)} 开放。`;
}

/**
 * 同上,但用真实的冷静期时长(租户改过默认值时,文案里的数字要跟着变)。
 * 分成两个函数是因为玩家端有一处只拿得到 `openAt`(服务端已算好),
 * 而提现闸拿得到完整配置 —— **不许在任一处重算口径**。
 */
export function cooldownMessageWithHours(openAt: Date, tzOffsetMin: number, hours: number): string {
  return cooldownMessage(openAt, tzOffsetMin).replace(
    `${RESET_COOLDOWN_HOURS_DEFAULT} 小时内`,
    `${hours} 小时内`,
  );
}

/**
 * 重置**之前 / 刚成功时**提前告诉玩家的那一句(重置页两处、重置成功提示、重置邮件,2026-10-07)。
 * 时长取租户「提现规则」里的设置 —— 此前四处都写死「24 小时」,运营一改设置,玩家看到的就与实际不符。
 * **关闭(0)时返回 null**:这时重置后本来就能马上提现,再说「暂时不能提现」是反话;调用方不渲染这一句。
 * 拒绝提现那一刻的话术是另一个函数(`cooldownMessageWithHours`,要带开放时刻),别合并。
 */
export function resetCooldownNotice(hours: number): string | null {
  if (!Number.isFinite(hours) || hours <= 0) return null;
  return `为保护账户安全,密码重置后 ${hours} 小时内暂时不能提现。`;
}

// ── 邮箱归一化 ─────────────────────────────────────────────────────────────

/**
 * 邮箱统一小写去空白。**写入与查询必须都过它**,否则 `A@x.com` 和 `a@x.com`
 * 会变成两个账号的两个「唯一」邮箱,而重置时不知道该发给谁。
 *
 * 只做大小写与空白,**不做别名归一化**(gmail 的 `a.b+c@` 与 `ab@` 其实同一个信箱)——
 * 那属于服务商特定规则,做了会让「我明明填的是这个邮箱」变成一个说不清的支持工单。
 */
export function normalizeEmail(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return null;
  // 极简形态校验:有且仅有一个 @,两侧非空,域名里有点。
  // 不用正则大全 —— 真正的判据是「那封验证信收不收得到」,格式校验只挡明显的手滑。
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return null;
  if (s.length > 254) return null;
  return s;
}

// ── 脱敏 ───────────────────────────────────────────────────────────────────

/** 邮箱脱敏:`ab…@example.com`。域名保留(客服要问的是「你用的是哪家邮箱」)。 */
export function maskEmail(email: string | null | undefined): string | null {
  const s = normalizeEmail(email);
  if (!s) return null;
  const [local, domain] = s.split('@');
  const head = local.slice(0, Math.min(2, local.length));
  return `${head}${local.length > 2 ? '…' : ''}@${domain}`;
}
