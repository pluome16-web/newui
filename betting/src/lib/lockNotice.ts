// 「账号被临时锁住」时,接口拒绝说的那句话 —— **玩家侧与后台侧共用的纯层叶子**(无 IO、零依赖、客户端安全)。
// 战役「风控与审计整改」TW6(走查 #12 的同形处收口;PO 2026-09-21 D-391 定「后台玩家两侧都改」)。
//
// ── 为什么单独成一个叶子 ────────────────────────────────────────────────────
// TW4 只改了后台操作员登录一处,话术写在 `operatorSecuritySpec`(后台的判定口径)里 ——
// 玩家路由不该为了一句话去引后台的判定文件,反过来后台也不该有第二份。所以口径抽到这里,
// `operatorSecuritySpec` 的 `lockedRetryText` / `LOGIN_LOCKED_FALLBACK` 改成从这里转出(行为不变)。
//
// 注意别和 `operatorSecuritySpec.lockNotice`(锁号**之后**给其他管理员发的站内信)混:那个是「已经锁了,通知谁」,
// 这里是「正在锁着,对撞门的人说什么」。
//
// ── 口径(只有这一份)────────────────────────────────────────────────────────
// · 说「约 N 分钟后可再试」,N **只从「解锁时刻 − 此刻」算**(向上取整、至少 1 分钟),话术里**不许另写一个时长数字** ——
//   锁多久的常量只有 `auth.ts` 的 `LOGIN_LOCK_MS` / `PAYMENT_LOCK_MS` 各一份,这里再抄一遍,改常量时两处必然漂;
// · 解锁时刻空 / 已过 / 正好到 → 回落成**该处原来的那句**(`head` + 「,请稍后再试」),不编造一个数;
// · 前半句(`head`)按各处原有的说法传入,常用的三种放在下面的 `LOCK_HEAD`,路由不各自手写。
// 只改说了什么:**锁不锁、锁多久、谁被拒**都不在这里,判定仍是各路由里的 `isLocked(...)`。
//
// 文案不写 markdown 记号、不写方位词(`test/noMarkdownLiterals.test.ts` 扫字面量)。

/** 三种前半句(即各处原来的说法,回落句就是它们加上「,请稍后再试」)。 */
export const LOCK_HEAD = {
  /** 登录密码连错:玩家登录、后台登录。 */
  login: '登录失败次数过多,账户已临时锁定',
  /** 要输登录密码的敏感操作(改密码、开关两步验证、改支付密码……)。 */
  password: '密码错误次数过多,账户已临时锁定',
  /** 支付密码连错(提现、绑定 / 删除收款地址)。 */
  payment: '支付密码错误次数过多,已临时锁定',
} as const;

/** 后台登录被锁时**没有解锁时刻可算**的回落句(也是这句话原来的全部内容)。 */
export const LOGIN_LOCKED_FALLBACK = `${LOCK_HEAD.login},请稍后再试`;

/**
 * 锁定期内的拒绝话术:`head` + 「,约 N 分钟后可再试」。
 * 解锁时刻空 / 已过 → `head` + 「,请稍后再试」(与该处改前逐字相同)。
 */
export function lockedRetryMessage(head: string, lockedUntil: Date | null | undefined, now: Date): string {
  if (!lockedUntil) return `${head},请稍后再试`;
  const ms = lockedUntil.getTime() - now.getTime();
  if (!(ms > 0)) return `${head},请稍后再试`;
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  return `${head},约 ${minutes} 分钟后可再试`;
}

/** 后台登录被锁时的话(`lockedRetryMessage` 套上登录那一句前半句)。TW4 起的旧名,`operatorSecuritySpec` 转出它。 */
export function lockedRetryText(lockedUntil: Date | null | undefined, now: Date): string {
  return lockedRetryMessage(LOCK_HEAD.login, lockedUntil, now);
}
