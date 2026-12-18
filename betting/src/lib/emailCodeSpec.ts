import crypto from 'node:crypto';

/**
 * 邮箱验证**码**的口径(2026-08-30 用户拍板:从「点链接」改成「输验证码」)。无 IO。
 *
 * ── 为什么改成验证码 ──────────────────────────────────────────────────────
 * 链接式要玩家切到邮箱 App 点开、再切回来,移动端尤其别扭。
 * 而且这一批同时把换绑改成**双向验证**(先证明你是本人,再确认新地址能收信),
 * 两段各发一次链接会让流程变成"两次切 App"。
 *
 * ── 与链接式的关键差别:6 位数字是**可以硬试的** ──────────────────────────
 * 链接令牌是 32 字节随机,猜不动;6 位码只有 100 万种。所以三道闸缺一不可:
 *   ① TTL 10 分钟 ② 同一段最多试 5 次(超了整条作废,必须重发) ③ 重发节流 60 秒。
 * 少了 ②,一个不限次的 6 位码在几分钟内就能被试穿。
 */

/** 验证码有效期。10 分钟:够玩家切过去抄一遍,又短到硬试不完。 */
export const EMAIL_CODE_TTL_MS = 10 * 60_000;

/** 同一段最多试几次。到了就整条作废,要重新发码。 */
export const EMAIL_CODE_MAX_ATTEMPTS = 5;

/** 两次发码之间至少隔多久。也挡住"借我方服务器发垃圾邮件"。 */
export const EMAIL_CODE_RESEND_MS = 60_000;

/**
 * 两段式换绑的段名。
 *
 * · `identity` —— 码发给**旧**邮箱,用来证明"你是这个账号原来那个邮箱的主人";
 * · `bind`     —— 码发给**新**邮箱,用来确认"这个新地址真的能收信"。
 *
 * ⚠️ **`bind` 行的存在本身就代表第一步已经过了**。两段之间的状态不另设列:
 * 第一步通过之前不许创建 `bind` 行,于是"库里有一条未用未过期的 bind 行"
 * 就等价于"这个人刚证明过自己是本人"。玩家关掉页面再回来也能接着走。
 */
export const EMAIL_CODE_KINDS = ['identity', 'bind'] as const;
export type EmailCodeKind = (typeof EMAIL_CODE_KINDS)[number];

/** 6 位数字。首位可以是 0 —— 它是输入框里的字符串,不是数字。 */
export function generateEmailCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

export const EMAIL_CODE_RE = /^\d{6}$/;

/**
 * `sha256(userId + ':' + kind + ':' + 码)`。
 *
 * **必须掺 userId**:`EmailVerifyToken.tokenHash` 上有唯一约束,而 6 位码只有 100 万种 ——
 * 两个玩家同时拿到 `123456` 会直接撞约束,表现是**第二个人拿不到码,而且报一个看不懂的错**。
 * 掺 `kind` 是同一理由的延伸:同一个人的两段可能同时活着。
 *
 * 这一列不需要「按 hash 反查是谁」(那是重置令牌的用法,它必须靠 hash 定位),
 * 所以掺进去没有任何代价。
 */
export function hashEmailCode(userId: string, kind: EmailCodeKind, code: string): string {
  return crypto.createHash('sha256').update(`${userId}:${kind}:${code.trim()}`).digest('hex');
}

export type CodeVerdict =
  | { ok: true }
  | { ok: false; reason: 'missing' | 'expired' | 'used' | 'exhausted' | 'mismatch'; message: string };

/**
 * 一条码行能不能用。**判定与「码对不对」分开** —— 先回答"这一段还活着吗",
 * 再回答"你输的对不对"。合在一起写的话,过期与输错会给出同一句话,
 * 玩家会一直重试一个已经死掉的码。
 */
export function emailCodeVerdict(
  row: { expiresAt: Date; usedAt: Date | null; attempts: number } | null,
  now: Date,
): CodeVerdict {
  if (!row) return { ok: false, reason: 'missing', message: '请先获取验证码' };
  if (row.usedAt) return { ok: false, reason: 'used', message: '这个验证码已经用过了,请重新获取' };
  if (row.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, reason: 'expired', message: '验证码已过期,请重新获取' };
  }
  if (row.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
    return { ok: false, reason: 'exhausted', message: `验证码已连续错误 ${EMAIL_CODE_MAX_ATTEMPTS} 次,请重新获取` };
  }
  return { ok: true };
}

/** 还能不能再发一次(节流)。`lastSentAt` 为 null = 从来没发过。 */
export function canResend(lastSentAt: Date | null | undefined, now: Date): { ok: boolean; waitMs: number } {
  if (!lastSentAt) return { ok: true, waitMs: 0 };
  const waitMs = lastSentAt.getTime() + EMAIL_CODE_RESEND_MS - now.getTime();
  return waitMs <= 0 ? { ok: true, waitMs: 0 } : { ok: false, waitMs };
}
