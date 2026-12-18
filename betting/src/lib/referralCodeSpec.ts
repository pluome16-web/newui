/**
 * 推广码(邀请码)的**生成、校验与输入口径**(纯函数,无 IO,客户端与服务端共用)。
 *
 * ── 为什么要改(2026-09-11 PO 拍板)──────────────────────────────────────────
 * 推广码原来是数据库默认值 `cuid()`:25 位小写随机串(`cmscxlij00000o7a2k1txc1ea`)。
 * 那种码只能靠链接带进来 —— 代理在聊天群里发码、玩家照着手输,几乎不可能输对。
 * 现在注册框可以手填邀请码,码本身就必须**能念、能抄、能手输**。
 *
 * ── 三条口径(PO 当日逐条定)──────────────────────────────────────────────────
 * ① **10 位,数字 + 大写字母**,且每个码**同时含数字与字母**(「组合」两个字的字面意思);
 * ② **去掉易混字符 0 / O / 1 / I**,只用 32 个字符 —— 口头报码、手输时不会把 0 看成 O。
 *    10 位共约 1.1×10^15 种,撞码可忽略;真撞了由数据库唯一约束当裁判、换一个重试;
 * ③ **存量全部换成新格式**,旧链接失效(PO 知情拍板)。换码走 `referralCode.ensureReferralCode`,
 *    注册、回填脚本、推广页懒更新共用同一套。
 *
 * 输入一律先过 `normalizeReferralCodeInput`(去空白与连字符、转大写)再判 —— 玩家手输小写、
 * 从聊天里复制带空格,都应当认得出来。**判定只有这一份**:注册接口、实时校验接口、
 * 注册框各自再写一遍的形态是「框里说有效、提交时被拒」。
 */

export const REFERRAL_CODE_LEN = 10;

/** 数字档:去掉 0 与 1。 */
export const REFERRAL_CODE_DIGITS = '23456789';
/** 字母档:去掉 O 与 I。 */
export const REFERRAL_CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
/** 全部可用字符(32 个)。 */
export const REFERRAL_CODE_ALPHABET = REFERRAL_CODE_DIGITS + REFERRAL_CODE_LETTERS;

const FORMAT_RE = new RegExp(`^[${REFERRAL_CODE_ALPHABET}]{${REFERRAL_CODE_LEN}}$`);

/** 格式合法 = 10 位、只含可用字符、数字与字母都至少一个。 */
export function isValidReferralCode(v: string | null | undefined): boolean {
  if (typeof v !== 'string' || !FORMAT_RE.test(v)) return false;
  return /[2-9]/.test(v) && /[A-Z]/.test(v);
}

/** 玩家输入的规范化:去掉空白与连字符、转大写。空值得到空串。 */
export function normalizeReferralCodeInput(raw: string | null | undefined): string {
  return (raw ?? '').replace(/[\s-]/g, '').toUpperCase();
}

function clampIndex(i: number, n: number): number {
  // `randIndex` 违反契约(返回 n 或负数)时越界的字符是 undefined,拼出来的码短一位 —— 静默错。
  return Math.min(n - 1, Math.max(0, Math.floor(i)));
}

/**
 * 从一个随机源生成一个推广码。
 *
 * `randIndex(n)` 传进来而不是在函数里调 `crypto` —— 这样它是纯函数、能喂确定值跑单测
 * (与 `playerNoSpec.playerNoFrom` 同一条规矩)。生产调用方传 `crypto.randomInt`
 * (见 `referralCodeGen.ts`),**不要用 `Math.random`**:码可预测 = 可枚举推广人。
 *
 * @param randIndex 返回 [0, n) 的整数
 */
export function referralCodeFrom(randIndex: (n: number) => number): string {
  const pick = (set: string) => set[clampIndex(randIndex(set.length), set.length)];
  const chars = Array.from({ length: REFERRAL_CODE_LEN }, () => pick(REFERRAL_CODE_ALPHABET));
  // 缺哪一类就把一个随机位换成那一类。两类不可能同时缺(10 位里至少有一类),
  // 换掉一位之后另一类仍至少剩 9 个,所以换完一定两类都有。
  if (!chars.some((c) => REFERRAL_CODE_DIGITS.includes(c))) {
    chars[clampIndex(randIndex(REFERRAL_CODE_LEN), REFERRAL_CODE_LEN)] = pick(REFERRAL_CODE_DIGITS);
  } else if (!chars.some((c) => REFERRAL_CODE_LETTERS.includes(c))) {
    chars[clampIndex(randIndex(REFERRAL_CODE_LEN), REFERRAL_CODE_LEN)] = pick(REFERRAL_CODE_LETTERS);
  }
  return chars.join('');
}

// ── 注册框的输入状态(纯判定,注册框与守卫共用)─────────────────────────────

/**
 * 注册框里那个邀请码输入框此刻处于哪一档。
 *
 * - `empty`     没填 —— 可以注册(之后仍走 30 天推广来源回落,ADR-33)
 * - `typing`    还没敲满 10 位 —— 不急着报错,但**不许提交**(提交了服务端会拒)
 * - `malformed` 格式不对(敲满了,或是链接带进来的旧格式码)
 * - `checking`  格式对,正在向服务端核「本站有没有这个推广人」
 * - `valid`     服务端确认有这个推广人
 * - `invalid`   服务端确认**没有** —— PO 2026-09-11 定「拦住,提示改正」
 * - `unknown`   核对请求本身失败(网络 / 限流)—— 放行,注册时服务端还会再核一次
 */
export type ReferralCodeInputState =
  | 'empty' | 'typing' | 'malformed' | 'checking' | 'valid' | 'invalid' | 'unknown';

/** 只看输入本身能判到哪一档;返回 `needsCheck` 表示格式对、要去问服务端。 */
export function referralCodeLocalState(code: string, fromLink: boolean): ReferralCodeInputState | 'needsCheck' {
  if (!code) return 'empty';
  if (isValidReferralCode(code)) return 'needsCheck';
  // 链接带进来的码不存在「还在输入」这回事 —— 格式不对就是不对(多半是旧格式的链接)。
  return code.length >= REFERRAL_CODE_LEN || fromLink ? 'malformed' : 'typing';
}

/** 这一档允不允许点「注册」。 */
export function referralCodeSubmittable(state: ReferralCodeInputState): boolean {
  return state === 'empty' || state === 'valid' || state === 'unknown';
}

// 两句都**不许写成「清空 = 不绑上级」**(PO 2026-09-14 定 A):清空之后,近期点过推广链接的玩家
// 仍会按来源回落绑到那位推广人名下(ADR-33)。这里只说「清空这一栏也能继续注册」。
export const REFERRAL_CODE_INVALID_MSG = '邀请码不存在,请核对后重填,或清空这一栏';
export const REFERRAL_CODE_MALFORMED_MSG = `邀请码是 ${REFERRAL_CODE_LEN} 位数字和大写字母,请核对,或清空这一栏`;

/** 输入框下方那一行提示。`tone` 决定颜色:好 = 涨色,坏 = 跌色,其余 = 次要文字色。 */
export function referralCodeHint(state: ReferralCodeInputState): { text: string; tone: 'good' | 'bad' | 'muted' } {
  switch (state) {
    case 'empty': return { text: '没有邀请码可以不填', tone: 'muted' };
    case 'typing': return { text: `邀请码是 ${REFERRAL_CODE_LEN} 位数字和大写字母`, tone: 'muted' };
    case 'malformed': return { text: REFERRAL_CODE_MALFORMED_MSG, tone: 'bad' };
    case 'checking': return { text: '正在核对邀请码…', tone: 'muted' };
    case 'valid': return { text: '邀请码有效', tone: 'good' };
    case 'invalid': return { text: REFERRAL_CODE_INVALID_MSG, tone: 'bad' };
    case 'unknown': return { text: '暂时核对不了,注册时会再核一次', tone: 'muted' };
  }
}
