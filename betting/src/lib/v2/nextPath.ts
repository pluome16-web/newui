// /v2 登录后回跳地址的判定(T02 · PRD §3.2「未登录访问需登录的页面 → 跳 /v2/login;登录成功回到来源页」)。
// 纯函数、无 IO,服务端组件与浏览器都能调。
//
// `next` 来自地址栏(`/v2/login?next=…`),谁都能改 —— 不判就是开放跳转:钓鱼链接带上
// `next=https://evil.example`,玩家在我们的登录页输完密码,被送到对方的假页面上。
// 口径:**只接受以 `/v2` 开头的站内路径**(`/v2` 本身、`/v2/…`、`/v2?…`、`/v2#…`),其余一律回 `/v2`。
// 前缀按「整段」判:`/v2x`、`/v2025` 不是 `/v2`(与 `isPlayerUiV2Path` 同一个坑)。
// 再拒掉路径里的 `.` / `..` 段(含 `%2e` 编码)—— 否则 `/v2/../promotions` 过了前缀、实际落到旧站。

/** 回跳地址判不过时的去处。 */
export const V2_HOME = '/v2';

/** 前缀判断:等于 `/v2`,或 `/v2` 后面紧跟 `/`、`?`、`#`。 */
function hasV2Prefix(raw: string): boolean {
  return raw === V2_HOME || /^\/v2[/?#]/.test(raw);
}

/** 路径部分(`?` `#` 之前)有没有 `.` / `..` 段;解不开的编码也当有。 */
function hasDotSegment(raw: string): boolean {
  const path = raw.split(/[?#]/, 1)[0];
  for (const seg of path.split('/')) {
    let s: string;
    try {
      s = decodeURIComponent(seg);
    } catch {
      return true;
    }
    if (s === '.' || s === '..') return true;
  }
  return false;
}

/** 把任意输入收成一个安全的 `/v2` 站内地址;判不过一律 `/v2`。 */
export function safeV2Next(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return V2_HOME;
  // 反斜杠与控制字符 / 空白直接拒(浏览器会把 `\` 当 `/`,把制表换行吞掉)。
  if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) return V2_HOME;
  if (!hasV2Prefix(raw)) return V2_HOME;
  if (hasDotSegment(raw)) return V2_HOME;
  return raw;
}

/** 本站停用后,已登录的玩家仍打得开的 /v2 页(D-778)。首页是公开页;其余与各页自己的登录闸一致(测试钉着)。 */
export const V2_SUSPENDED_PAGES: readonly string[] = [V2_HOME, `${V2_HOME}/me`, `${V2_HOME}/funds`, `${V2_HOME}/withdraw`, `${V2_HOME}/addresses`, `${V2_HOME}/security`];

/** 停用站点上已登录的玩家到了登录页该送去哪:仍开放的页照去;别的(充值、投注记录 …)去资金明细,否则会在两页之间来回跳。 */
export function v2SuspendedNext(next: unknown): string {
  const to = safeV2Next(next);
  return V2_SUSPENDED_PAGES.includes(to.split(/[?#]/, 1)[0]) ? to : `${V2_HOME}/funds`;
}

/** 需登录的入口未登录时去哪:`/v2/login?next=<判过的原地址>`。 */
export function v2LoginHref(next: unknown): string {
  return `${V2_HOME}/login?next=${encodeURIComponent(safeV2Next(next))}`;
}
