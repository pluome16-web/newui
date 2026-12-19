// /v2 登录 / 注册页的**纯判定**(P1):提交前的本地检查、请求体、接口结果 → 下一步。纯函数、无 IO,
// 客户端组件与单测共用(`test/v2Auth.test.ts`)。
//
// 口径来源(不在这里另立):
// · 账号 / 密码 / 验证码规则 = 注册接口的 zod(`src/app/api/auth/register/route.ts`);这里的数字与提示句与它逐字一致,
//   单测读那份 zod 对账。提前在本地拦一次,是为了不把一次性验证码白白耗掉(旧注册框同一做法)。
// · 出错文案 = 接口返回的 message 原文(`src/lib/v2/api.ts`),不改写、不猜;设计稿那句固定的「用户名或密码错误」不采。
// · 两步验证:接口回 428 → 补输入框,再提交同一接口;动态码与备用恢复码**两个字段**,不靠输入形状猜。
// · 成功后的去处只经 `safeV2Next`(只认 `/v2` 开头的站内路径),不许放宽。

import { safeV2Next } from '@/lib/v2/nextPath';
import type { V2LoginInput, V2RegisterInput, V2Result } from '@/lib/v2/api';
import { normalizeReferralCodeInput } from '@/lib/referralCodeSpec';

/** 注册规则(与注册接口 zod 一致;提示句同字)。 */
export const V2_USERNAME_MIN = 3;
export const V2_USERNAME_MAX = 20;
export const V2_PASSWORD_MIN = 8;
export const V2_PASSWORD_MAX = 128;
export const V2_USERNAME_RE = /^[a-zA-Z0-9_]+$/;

export const V2_AUTH_TEXT = {
  usernameShort: '账号至少 3 位',
  usernameLong: '账号最多 20 位',
  usernameChars: '账号只能含字母、数字、下划线',
  passwordShort: '密码至少 8 位',
  passwordLong: '密码过长',
  mismatch: '两次密码不一致',
  captcha: '请输入验证码',
  terms: '请先勾选同意相关条款和隐私政策',
  /** 登录缺账号或密码:与登录接口解析失败时的那句一致。 */
  loginEmpty: '请输入账号和密码',
  twoFactorEmpty: '请输入动态码或备用恢复码',
  twoFactorBoth: '动态码与备用恢复码填一个即可',
  /** 注册框占位(把接口规则写成中文)。 */
  usernameHint: '3–20 位字母、数字或下划线',
  passwordHint: '至少 8 位',
} as const;

/** 登录 / 注册成功、或关闭登录层之后去哪:一律过 `safeV2Next`(站外、非 /v2 一律回 /v2)。 */
export function v2AfterAuthHref(next: unknown): string {
  return safeV2Next(next);
}

export type V2LoginFields = {
  username: string;
  password: string;
  /** 已收到 428、页面补出了两步验证输入框。 */
  needTwoFactor: boolean;
  token: string;
  recoveryCode: string;
};

/** 登录请求体;本地检查不过返回 `{ problem }`(不发请求)。 */
export function v2LoginRequest(f: V2LoginFields): { body: V2LoginInput } | { problem: string } {
  if (!f.username || !f.password) return { problem: V2_AUTH_TEXT.loginEmpty };
  const body: V2LoginInput = { username: f.username, password: f.password };
  if (!f.needTwoFactor) return { body };
  const token = f.token.trim();
  const recoveryCode = f.recoveryCode.trim();
  if (token && recoveryCode) return { problem: V2_AUTH_TEXT.twoFactorBoth };
  if (!token && !recoveryCode) return { problem: V2_AUTH_TEXT.twoFactorEmpty };
  if (token) body.token = token;
  else body.recoveryCode = recoveryCode;
  return { body };
}

export type V2AuthStep =
  | { kind: 'go'; href: string }
  | { kind: 'twoFactor'; message: string }
  | { kind: 'error'; message: string };

/** 登录接口结果 → 下一步。428 = 要两步验证;其余失败原样显示接口 message。 */
export function v2LoginStep(res: V2Result<unknown>, next: unknown): V2AuthStep {
  if (res.ok) return { kind: 'go', href: v2AfterAuthHref(next) };
  if (res.status === 428) return { kind: 'twoFactor', message: res.message };
  return { kind: 'error', message: res.message };
}

export type V2RegisterFields = {
  username: string;
  password: string;
  confirmPassword: string;
  telegram: string;
  captcha: string;
  ref: string;
  /** 邀请码是按推广来源自动预填的、玩家没改过(只影响埋点口径,见注册接口)。 */
  refPrefilled: boolean;
  agreed: boolean;
};

/** 注册本地检查:返回第一条不合规的中文提示;全过返回 null。顺序同接口 zod(字段声明顺序)。 */
export function v2RegisterProblem(f: V2RegisterFields): string | null {
  if (f.username.length < V2_USERNAME_MIN) return V2_AUTH_TEXT.usernameShort;
  if (f.username.length > V2_USERNAME_MAX) return V2_AUTH_TEXT.usernameLong;
  if (!V2_USERNAME_RE.test(f.username)) return V2_AUTH_TEXT.usernameChars;
  if (f.password.length < V2_PASSWORD_MIN) return V2_AUTH_TEXT.passwordShort;
  if (f.password.length > V2_PASSWORD_MAX) return V2_AUTH_TEXT.passwordLong;
  if (f.password !== f.confirmPassword) return V2_AUTH_TEXT.mismatch;
  if (!f.captcha.trim()) return V2_AUTH_TEXT.captcha;
  if (!f.agreed) return V2_AUTH_TEXT.terms;
  return null;
}

/** 注册请求体(先过 `v2RegisterProblem`)。选填项空着就不带;`refPrefilled` 只在带了码时才带。 */
export function v2RegisterBody(f: V2RegisterFields): V2RegisterInput {
  const body: V2RegisterInput = {
    username: f.username,
    password: f.password,
    confirmPassword: f.confirmPassword,
    captcha: f.captcha.trim(),
  };
  const telegram = f.telegram.trim();
  if (telegram) body.telegram = telegram;
  const ref = normalizeReferralCodeInput(f.ref);
  if (ref) {
    body.ref = ref;
    if (f.refPrefilled) body.refPrefilled = true;
  }
  return body;
}

/** 注册接口结果 → 下一步。注册接口成功即建会话,所以与登录同一个去处。 */
export function v2RegisterStep(res: V2Result<unknown>, next: unknown): V2AuthStep {
  if (res.ok) return { kind: 'go', href: v2AfterAuthHref(next) };
  return { kind: 'error', message: res.message };
}
