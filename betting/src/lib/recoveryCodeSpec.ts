import crypto from 'node:crypto';

/**
 * 两步验证**备用恢复码**的口径(生成 / 哈希 / 形态判定)。无 IO,可直接喂数据跑。
 *
 * ── 它解决的问题(2026-08-30 用户模块盘点 ②)────────────────────────────────
 * 在它之前,玩家丢了验证器就**永久进不去**:没有恢复码 · 后台没有解除玩家 2FA 的入口 ·
 * 四条找回路径成功后都明确**不解除** 2FA(那一条本身是对的,否则重置密码就成了绕过 2FA 的后门)。
 * 三件事各自成立,合起来是一扇出不去的门。
 *
 * 同一个洞还有攻击面的一半:开启 2FA 此前只要一个会话、不要密码 —— 会话被盗者
 * 可以给受害者的账号绑上自己的验证器,受害者从此进不去。所以这一批同时给开关加了密码。
 *
 * ── 它**不是**第五条找回密码的路 ────────────────────────────────────────────
 * 只有两个用途:登录时代替 TOTP · 关闭 2FA 时代替 TOTP。
 * 它不产出重置令牌 —— 那条线只归 `passwordReset.applyReset`,不许在这里开第二个出口。
 */

/** 一次发几个。10 个是通行做法:够用几年,又不至于长到没人愿意保存。 */
export const RECOVERY_CODE_COUNT = 10;

/** 剩几个时开始提醒重新生成。 */
export const RECOVERY_CODE_LOW = 2;

/**
 * 字符集与长度沿用客服一次性码(`newAgentCode`):32 个**无歧义**字符,去掉了
 * `0/O`、`1/I/L` 这些抄错就废的形状。10 位 ≈ 50 bit —— 猜中的概率远低于任何现实攻击的收益。
 */
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RECOVERY_CODE_LEN = 10;

/** 形态判定。只认大写 —— 展示与比对都在同一个大小写上,免得「看着一样却对不上」。 */
export const RECOVERY_CODE_RE = new RegExp(`^[${CHARS}]{${RECOVERY_CODE_LEN}}$`);

export function isValidRecoveryCodeShape(raw: string): boolean {
  return RECOVERY_CODE_RE.test(normalizeRecoveryCode(raw));
}

/**
 * 归一化玩家输入。玩家会从记事本里连着空格/换行一起粘,也会小写打字。
 * **不做任何字符替换**(比如把 0 当成 O)—— 那类"贴心"会让两个不同的码归一成同一个。
 */
export function normalizeRecoveryCode(raw: string | null | undefined): string {
  return (raw ?? '').replace(/[\s-]/g, '').toUpperCase();
}

/**
 * 存 sha256,**不用 bcrypt**。
 *
 * 理由要留在这里,否则下一个人会照着密码那套改成 bcrypt:恢复码是**系统生成的高熵随机串**,
 * 不是人选的口令 —— 慢哈希防的是字典攻击,而这里没有字典可查。
 * 附带一个很实际的好处:能按 hash 直接查到那一行,不必把玩家输入的码去逐个比对 10 个 bcrypt
 * (那会给登录路径加上近一秒)。
 *
 * **掺 `userId`**:`codeHash` 上有唯一约束,而两个玩家理论上可能拿到同一个码;
 * 掺了之后天然不撞,而且一个人的码 hash 也不会等于另一个人的。
 */
export function hashRecoveryCode(userId: string, code: string): string {
  return crypto.createHash('sha256').update(`${userId}:${normalizeRecoveryCode(code)}`).digest('hex');
}

/** 生成一批新码的**明文**。明文只在这一次出现,之后库里只有 sha256。 */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const out: string[] = [];
  while (out.length < count) {
    let s = '';
    for (let i = 0; i < RECOVERY_CODE_LEN; i++) s += CHARS[crypto.randomInt(0, CHARS.length)];
    // 同一批里去重:重复的码会撞唯一约束,而那一整批都会落库失败。
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/** 剩余数量该不该提醒重新生成。0 也算 —— 那时它已经完全不是退路了。 */
export function recoveryCodesLow(remaining: number): boolean {
  return remaining <= RECOVERY_CODE_LOW;
}
