/**
 * 「这个租户的玩家站地址」—— **纯函数,服务端与客户端算出的东西必须一模一样**。
 *
 * ── 为什么要有它(2026-08-27 回归修复)────────────────────────────────────────
 * 原来这段逻辑写在 `TenantManager` 里,长这样:
 *
 *     if (typeof window === 'undefined') return `//${host}`;
 *     return `${window.location.protocol}//${host}${port ? `:${port}` : ''}`;
 *
 * 在「租户列表由客户端拉」的年代它从不在服务端跑,所以没人发现问题。
 * 把首屏改成服务端直出之后,它第一次在 SSR 里执行 —— 服务端拿不到 `window`,
 * 返回 `//3.localhost`;客户端返回 `http://3.localhost:3007`。**两边不同 = 水合失败**,
 * React 丢掉服务端 HTML 整棵重画,dev 下直接弹红框。
 *
 * 判据推广:**任何「服务端与浏览器必然取到不同值」的表达式都不能进渲染路径**
 * (`window` / `Date.now()` / `Math.random()`)。玩家端规范里早写着这条,
 * 后台此前没踩上只是因为后台的表格从来不在服务端渲染 —— 那个前提刚刚被改掉了。
 *
 * 所以这里不再问「我在哪一侧」,而是把协议和端口**当数据传进来**:
 * 服务端从本次请求的 Host / `x-forwarded-proto` 算一次,客户端拿到同一份 props,
 * 两边由构造保证相同。
 */
export interface SiteOrigin {
  /** 'http' | 'https' */
  proto: string;
  /** 带冒号的端口,如 ':3007';生产上是空串 */
  port: string;
}

/** `*.localhost` 与 127.0.0.1 走 http —— `.localhost` 是保留给回环的顶级域。 */
export function isLoopbackHost(host: string): boolean {
  const h = host.split(':')[0].toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '::1';
}

/**
 * 从后台**本次请求**的 Host 与 `x-forwarded-proto` 推出站点来源。
 * 只在服务端组件里调(它的入参就是请求头),结果当 props 传给客户端。
 *
 * `x-forwarded-proto` 缺失时:回环域名回退 http,其余回退 https ——
 * 反向代理后面拿不到协议是常态,而把生产链接拼成 http 会让点击者吃一次浏览器警告。
 */
export function siteOriginOf(reqHost: string | null, forwardedProto: string | null): SiteOrigin {
  const host = (reqHost ?? '').trim();
  const i = host.indexOf(':');
  const port = i >= 0 ? host.slice(i) : '';
  const proto = (forwardedProto?.split(',')[0].trim())
    || (isLoopbackHost(host) ? 'http' : 'https');
  return { proto, port };
}

/** 拼出某个租户绑定域名对应的玩家站地址。**纯函数**,两侧共用。 */
export function playerSiteUrl(tenantHost: string, origin: SiteOrigin): string {
  return `${origin.proto}://${tenantHost}${origin.port}`;
}
