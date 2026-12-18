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

async function call<T>(method: 'GET' | 'POST', url: string, body?: unknown): Promise<V2Result<T>> {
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
  if (res.ok && rec && rec.ok === true) return { ok: true, data: rec.data as T };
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

/** `POST /api/auth/logout`。 */
export function v2Logout() {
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
  items: Array<{ id: string; title: string; body: string; senderLabel: string; createdAt: string; read: boolean }>;
};
export function v2Notifications() {
  return call<V2Notifications>('GET', '/api/notifications');
}
