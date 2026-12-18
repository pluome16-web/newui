import 'server-only';
import { createHmac, randomUUID } from 'node:crypto';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { encryptSecret, decryptSecret } from './secretBox';
import { checkPublicHost } from './outboundUrl';
import { ACCOUNT_CURRENCY } from './money';
import { getUserBalance } from './ledger';
import { supportAttrs, type SupportAttrs } from './supportAttrs';

/**
 * AI 客服接入(ai-support)—— 配置读写 + 身份凭条签发。
 * PRD `docs/prd/2026-08-10-ai-support-integration-stage1.md`,红线例外见 ADR-38。
 *
 * **betting-saas 不存任何客服会话数据。** 这个文件的全部职责是:
 * 把租户配的四项参数管起来,并在玩家点客服时签一张**一次性、5 分钟**的身份凭条。
 * 对话、留言、工单都在 ai-support 那边(独立仓库、独立数据库,ADR-02)。
 */

/** 凭条有效期。ai-support 默认 10min、上限 1h;我方取更短的一档 —— 前端每次进页现取,没有缓存需求。 */
export const SUPPORT_TOKEN_TTL_MS = 5 * 60_000;

/** ai-support 对 `userId` 的硬上限:超长它判畸形直接拒(不截断 —— 截断会把两个人折叠成一个)。 */
export const MAX_SUPPORT_USER_ID_LEN = 128;

/** 租户配置的形态(存 `Tenant.config.supportIntegration`)。`secret` 加密后存 `secretEncrypted`。 */
export interface SupportConfigView {
  enabled: boolean;
  /** 客服系统地址,如 `https://support.example.com`(不带路径) */
  origin: string;
  /** ai-support 的租户 **slug** —— 给 widget 的 `data-tenant` */
  slug: string;
  /** ai-support 的租户 **id** —— 写进凭条 payload 的 `tenantId` */
  supportTenantId: string;
  /** 密钥永不回显,只报「配没配」 */
  secretConfigured: boolean;
}

/** 服务端内部用的完整目标(含明文密钥)。**绝不进任何响应体。** */
export interface SupportTarget {
  origin: string;
  slug: string;
  supportTenantId: string;
  secret: string;
}

function rawConfig(tenant: Tenant | null): Record<string, unknown> {
  const cfg = tenant?.config as Record<string, unknown> | null;
  const v = cfg?.supportIntegration;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** 给配置页读的视图。**不含密钥**,也不判断是否配齐 —— 那由 `supportConfigView` 的调用方按需组合。 */
export function supportConfigView(tenant: Tenant | null): SupportConfigView {
  const r = rawConfig(tenant);
  return {
    enabled: r.enabled === true,
    origin: str(r.origin),
    slug: str(r.slug),
    supportTenantId: str(r.supportTenantId),
    secretConfigured: str(r.secretEncrypted).length > 0,
  };
}

/**
 * 客服接入是否**真的能用**。
 *
 * 判据是「四项配齐 **且** 开关打开」,不是「开关打开」—— 少任何一项的表现都是
 * widget 出得来但认不了人,或者干脆报错。**半开状态一律当成未开通**,
 * 玩家端零注入,而不是给一个点了没反应的悬浮球。
 */
export function isSupportEnabled(tenant: Tenant | null): boolean {
  const v = supportConfigView(tenant);
  return v.enabled && !!v.origin && !!v.slug && !!v.supportTenantId && v.secretConfigured;
}

/**
 * 玩家端注入需要的**公开**参数(没有密钥)。未开通返回 null —— 调用方据此决定
 * 「一个字都不输出」,不要输出空 script 或注释。
 */
export function supportWidgetParams(tenant: Tenant | null): { origin: string; slug: string } | null {
  if (!isSupportEnabled(tenant)) return null;
  const v = supportConfigView(tenant);
  return { origin: v.origin, slug: v.slug };
}

/** 服务端签凭条用的目标(解密密钥)。未开通返回 null。 */
export function resolveSupportTarget(tenant: Tenant | null): SupportTarget | null {
  if (!isSupportEnabled(tenant)) return null;
  const r = rawConfig(tenant);
  return {
    origin: str(r.origin),
    slug: str(r.slug),
    supportTenantId: str(r.supportTenantId),
    secret: decryptSecret(str(r.secretEncrypted)),
  };
}

/**
 * 客服系统地址的判定。**刻意不复用 `checkOutboundUrl`**,理由要写清楚,
 * 否则下一个人会以为这里漏用了既有的闸(那条判定在 `outboundUrl.ts`,SMTP 那次
 * 已经踩过「声称复用而实际做不到」这个坑,这次先把差异写下来):
 *
 * - `checkOutboundUrl` 管的是**我方服务器主动去请求**的地址 —— 它防 SSRF,
 *   所以必须拒回环与内网。
 * - 这里的地址是**浏览器**去加载 `widget.js` 的来源,我方服务器一次都不请求它。
 *   风险面因此不是 SSRF,而是「往玩家页面里注入一个第三方脚本」——
 *   要求 https 是为了防中间人改写这个脚本。
 * - 而回环地址**必须放行**:研发期 ai-support 就跑在 `http://localhost:3210`,
 *   拒掉它等于本机根本联调不了(betting-saas 本地也是跑生产构建,靠 NODE_ENV 分不开)。
 *
 * 另外只收 origin(协议 + 主机 + 端口),带路径/查询/末尾斜杠一律拒 ——
 * 我们要在它后面拼 `/widget.js`,带路径就会拼出 `https://x/a/widget.js` 这种谁也没预期的地址。
 */
export function checkSupportOrigin(raw: string): { ok: boolean; reason?: string } {
  const s = (raw ?? '').trim();
  if (!s) return { ok: false, reason: '客服系统地址为空' };

  let u: URL;
  try { u = new URL(s); } catch { return { ok: false, reason: '不是合法的地址,要带 https:// 开头' }; }

  if (u.username || u.password) {
    return { ok: false, reason: '地址里不允许带账号密码(会随日志和错误信息漏出去)' };
  }
  if (u.pathname !== '/' || u.search || u.hash) {
    return { ok: false, reason: '这里只填到域名和端口(如 https://support.example.com),不要带后面的路径' };
  }
  if (s.endsWith('/')) {
    return { ok: false, reason: '末尾不要带斜杠(如 https://support.example.com)' };
  }

  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';

  if (u.protocol === 'http:') {
    return loopback
      ? { ok: true }
      : { ok: false, reason: '只允许 https(本机联调时可以用 http://localhost 或 http://127.0.0.1)' };
  }
  if (u.protocol !== 'https:') {
    return { ok: false, reason: `只允许 https,收到 ${u.protocol.replace(':', '') || '(空)'}` };
  }
  // https 分支复用「主机公网性」那一半;回环走 https 也放行(自签证书的本地环境)。
  return loopback ? { ok: true } : checkPublicHost(host);
}

/** 写侧的抛错版本;配置面把 message 原样显示给运营。 */
export function assertSupportOrigin(raw: string): void {
  const v = checkSupportOrigin(raw);
  if (!v.ok) throw new Error(`客服系统地址被拒绝:${v.reason}`);
}

// ── 凭条签发 ────────────────────────────────────────────────────────────────

export interface SupportTokenPayload {
  tenantId: string;
  userId: string;
  name?: string;
  attrs?: SupportAttrs;
  /** epoch ms */
  exp: number;
  /** 一次性使用标识;ai-support 侧消费它防重放 */
  jti: string;
}

/**
 * 按 ai-support 的口径签一张身份凭条。
 *
 * 格式:`base64url(JSON payload) + "." + hex(HMAC_SHA256(secret, base64url串))`
 * —— **对 base64 串整体签名**,不是字段拼接。字段拼接有歧义(`a|bc` 与 `ab|c` 同串),
 * 这是 ai-support 那边修正过一次的口径,我方照它写。
 *
 * **这份实现与 ai-support 的 `signEndUserToken` 是两个仓库里的两份代码**(ADR-02
 * 禁止共享库表与代码)。它们唯一的对拍点是 `test/supportToken.test.ts` 里的
 * **固定测试向量** —— 对面改了口径而我们不知道时,只有那条会红。
 */
export function signSupportToken(secret: string, payload: SupportTokenPayload): string {
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(b64).digest('hex');
  return `${b64}.${sig}`;
}

/** 组 payload(纯):把 `now` 与 `jti` 作为参数是为了让测试能钉住整串输出。 */
export function buildSupportTokenPayload(args: {
  supportTenantId: string;
  userId: string;
  name?: string | null;
  attrs?: SupportAttrs;
  now: number;
  jti: string;
  ttlMs?: number;
}): SupportTokenPayload {
  const name = (args.name ?? '').trim();
  const payload: SupportTokenPayload = {
    tenantId: args.supportTenantId,
    userId: args.userId,
    ...(name ? { name } : {}),
    ...(args.attrs && Object.keys(args.attrs).length > 0 ? { attrs: args.attrs } : {}),
    exp: args.now + (args.ttlMs ?? SUPPORT_TOKEN_TTL_MS),
    jti: args.jti,
  };
  return payload;
}

// ── 取数 ────────────────────────────────────────────────────────────────────

/**
 * 取一个玩家的客服身份字段。
 *
 * **出站字段一律经 `supportAttrs()` 构建**(ADR-38 的主闸),这里只负责把
 * 原始行喂给它 —— 不许在这个函数里手拼 attrs 对象。
 */
export async function loadSupportAttrs(
  user: { id: string; tenantId: string; vipLevel: number; createdAt: Date },
  now: Date = new Date(),
): Promise<SupportAttrs> {
  const [balance, lastDeposit, pending, paying] = await Promise.all([
    getUserBalance(user.id, user.tenantId, ACCOUNT_CURRENCY),
    prisma.transaction.findFirst({
      where: { tenantId: user.tenantId, userId: user.id, type: 'DEPOSIT' },
      orderBy: { createdAt: 'desc' },
      select: { status: true, createdAt: true },
    }),
    prisma.transaction.count({
      where: { tenantId: user.tenantId, userId: user.id, type: 'WITHDRAWAL', status: 'PENDING' },
    }),
    prisma.transaction.count({
      where: { tenantId: user.tenantId, userId: user.id, type: 'WITHDRAWAL', status: 'PROCESSING' },
    }),
  ]);

  return supportAttrs(
    {
      vipLevel: user.vipLevel,
      createdAt: user.createdAt,
      usdBalanceCents: balance,
      lastDeposit,
      pendingWithdrawCount: pending,
      payingWithdrawCount: paying,
    },
    now,
  );
}

/**
 * 玩家点客服时签一张凭条。未开通返回 null(路由据此回 404)。
 *
 * 显示名取 `displayName ?? username` —— **这是 ADR-38 的第二项显式例外**,
 * 且是自由文本(玩家自己填的)。不要把它塞进 `supportAttrs`:
 * 那个构建器管的是白名单字段,这一项是例外,混在一起就分不清了。
 */
export async function issueSupportToken(
  tenant: Tenant | null,
  user: { id: string; tenantId: string; username: string; displayName: string | null; vipLevel: number; createdAt: Date },
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: number } | null> {
  const target = resolveSupportTarget(tenant);
  if (!target) return null;
  if (user.id.length > MAX_SUPPORT_USER_ID_LEN) return null; // cuid 远不到,兜底防将来换 ID 形态

  const attrs = await loadSupportAttrs(user, now);
  const payload = buildSupportTokenPayload({
    supportTenantId: target.supportTenantId,
    userId: user.id,
    name: user.displayName || user.username,
    attrs,
    now: now.getTime(),
    jti: randomUUID(),
  });
  return { token: signSupportToken(target.secret, payload), expiresAt: payload.exp };
}

// ── 配置写入 ────────────────────────────────────────────────────────────────

export interface SupportConfigPatch {
  enabled?: boolean;
  origin?: string;
  slug?: string;
  supportTenantId?: string;
  /** 明文密钥;空串 = 不改(**不是**清空)。清空要用 `clearSecret`。 */
  secret?: string;
  clearSecret?: boolean;
}

/**
 * 写入配置块。**必须走 `updateTenantConfig`**(锁内读改写)——
 * `Tenant.config` 是整包 jsonb 且有多个互不知情的写者,事务外读改写会丢更新。
 *
 * 密钥 write-only:传空串表示保持原值,不是清空 —— 表单每次提交都会带一个空的
 * 密码框,当成清空的话运营改一次「开关」就把密钥抹了。
 */
export function applySupportConfigPatch(cfg: Record<string, unknown>, patch: SupportConfigPatch): void {
  const cur = { ...((cfg.supportIntegration as Record<string, unknown> | undefined) ?? {}) };

  if (patch.origin !== undefined) {
    const s = patch.origin.trim();
    if (s) assertSupportOrigin(s);
    cur.origin = s;
  }
  if (patch.slug !== undefined) cur.slug = patch.slug.trim();
  if (patch.supportTenantId !== undefined) cur.supportTenantId = patch.supportTenantId.trim();
  if (patch.clearSecret) {
    cur.secretEncrypted = '';
  } else if (patch.secret !== undefined && patch.secret.trim()) {
    cur.secretEncrypted = encryptSecret(patch.secret.trim());
  }
  if (patch.enabled !== undefined) cur.enabled = patch.enabled === true;

  cfg.supportIntegration = cur;
}
