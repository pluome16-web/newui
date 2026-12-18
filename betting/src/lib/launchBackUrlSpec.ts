import { isLoopbackHost } from './adminSiteUrl';

/**
 * 三方游戏「返回地址」的判定层(2026-09-15 战役「三方游戏修复」T03,盘点 #21,裁决 D-251)。
 * 纯函数、无 IO、无 server-only。
 *
 * ── 为什么不再读 `APP_URL` ────────────────────────────────────────────────
 * 单部署多品牌:`APP_URL` 是整台服务器一个值,而玩家是从**自己那个品牌的域名**进来的。
 * 传部署变量的话,玩家在游戏里点返回会落到另一个品牌的站点上 —— 会话 cookie 按域名走,
 * 到那边就是未登录状态。
 *
 * ── 为什么必须核归属 ──────────────────────────────────────────────────────
 * Host 请求头是**玩家可控**的。不核就直接拼进返回地址,等于一个开放跳转:
 * 构造一个 Host 就能让游戏把玩家送到任意站点。所以只认**这个租户自己登记过的域名**
 * (`TenantDomain`,一个租户可以挂多个,没有「主域名」标记 —— 玩家当下所在的那个才是对的)。
 *
 * 另外两处同样玩家可控、同样要收口:
 *  · 端口段:`brand.com:443@evil.com` 的主机名部分确实是 `brand.com`,拼出来却会去 evil.com
 *    (`@` 之前被当成用户信息)。所以 Host 整体必须是「主机名 + 可选纯数字端口」;
 *  · 协议:`x-forwarded-proto` 也来自请求,只收 http / https,其余按域名回退。
 *
 * 任一条不满足 → 回落 `APP_URL`(与改前行为一致,不会比现在更差)。
 */

const HOST_RE = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;

/**
 * 从 Host 请求头取出**用来查归属的主机名**。形状不合法(含 `@`、`/`、空白、非数字端口…)返回 null ——
 * 调用方拿到 null 就不去查库,直接回落。
 */
export function launchHostnameOf(reqHost: string | null | undefined): string | null {
  const h = (reqHost ?? '').trim().toLowerCase();
  if (!h || !HOST_RE.test(h)) return null;
  return h.split(':')[0];
}

export interface ProviderBackUrlInput {
  /** 本次请求的 Host 头原值。 */
  reqHost: string | null | undefined;
  /** 本次请求的 `x-forwarded-proto` 原值。 */
  forwardedProto: string | null | undefined;
  /** 这个主机名在 `TenantDomain` 里属于哪个租户;查不到为 null。 */
  hostOwnerTenantId: string | null;
  /** 发起启动的玩家所属租户(会话里的,不是请求参数)。 */
  tenantId: string;
  /** 部署变量 `APP_URL`,回落用。 */
  appUrl: string | undefined;
  /** 站内路径,如 `/games`。 */
  path: string;
}

export function providerBackUrl(i: ProviderBackUrlInput): string {
  const fallback = `${(i.appUrl ?? 'http://localhost:3000').replace(/\/$/, '')}${i.path}`;
  const hostname = launchHostnameOf(i.reqHost);
  if (!hostname) return fallback;
  if (!i.hostOwnerTenantId || i.hostOwnerTenantId !== i.tenantId) return fallback;
  const host = (i.reqHost ?? '').trim().toLowerCase();
  const port = host.includes(':') ? host.slice(host.indexOf(':')) : '';
  const fwd = (i.forwardedProto ?? '').split(',')[0].trim().toLowerCase();
  const proto = fwd === 'http' || fwd === 'https' ? fwd : isLoopbackHost(hostname) ? 'http' : 'https';
  return `${proto}://${hostname}${port}${i.path}`;
}
