import 'server-only';
import { prisma } from './prisma';
import { encryptSecret, decryptSecret } from './secretBox';
import { checkMailHost } from './outboundUrl';
// 写配置统一走它(行锁内读改写);缓存失效也由它承担
import { updateTenantConfig } from './tenant';
import { writeAudit } from './audit';
import type { Tenant } from '@prisma/client';

// 全站**唯一**的外发邮件出口(2026-08-05,密码重置批)。
//
// ── 三条不许绕过的约定 ────────────────────────────────────────────────────
// ① **所有外发邮件只走 `sendMail`。** 第二个出口出现的那天,失败计数、审计、
//    出站主机闸就各漏一半 —— 而漏的那一半没有任何报错。
// ② **只有租户自带,平台不提供默认**(用户 2026-08-05 拍板 C,与大模型凭据同口径)。
//    平台不承担发信成本,也不为租户的送达率负责。
// ③ **「租户没配」是常态,不是故障。** 用返回值表达,不抛异常 ——
//    抛的话每个调用方都要写一个 try/catch,而漏写的那个会把一次正常的
//    「本站没开通邮箱找回」变成 500。
//
// ── 配置为什么是五个字段而不是一条 URL ────────────────────────────────────
// `smtp://user:pass@host:587` 这种写法会把凭据带进日志、错误信息与异常上报 ——
// 既有的出站地址闸 `checkOutboundUrl` **明确拒绝** URL 里带账号密码,理由就是这个。
// 而 SMTP URL 的标准形态恰恰是把凭据放在 URL 里。用 URL 等于违背我们自己刚定过的判据。
// 拆成字段既避开这个问题,也让配置面能逐项校验、逐项提示。

export interface MailConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  /** true = 隐式 TLS(465);false = STARTTLS(587) */
  secure: boolean;
  from: string;
  fromName: string;
}

export type MailFailureKind = 'not-configured' | 'bad-host' | 'send-failed';

export type MailResult =
  | { ok: true }
  // **没配 = 常态**:调用方据此决定「这条路不可用」,而不是报错
  | { ok: false; reason: MailFailureKind; message: string };

interface StoredMail {
  host?: string; port?: number; secure?: boolean;
  /** 密文(secretBox) */
  user?: string; pass?: string;
  from?: string; fromName?: string;
}

function stored(tenant: Pick<Tenant, 'config'>): StoredMail {
  const cfg = (tenant.config as Record<string, unknown> | null) ?? {};
  return ((cfg.mail as StoredMail | undefined) ?? {});
}

/**
 * 租户配齐了没有。**判据是「发得出信所必需的每一项都在」** ——
 * 少 `from` 也算没配:SMTP 连得上但没有发件人,信一样发不出去,
 * 而那种失败会以「发信失败数 +1」的形式出现,看起来像服务商的问题。
 */
export function isMailReady(tenant: Pick<Tenant, 'config'>): boolean {
  const m = stored(tenant);
  return !!(m.host && m.port && m.user && m.pass && m.from);
}

/** 读出完整配置(含解密后的凭据)。没配齐返回 null。**只在服务端调用。** */
export function mailConfig(tenant: Pick<Tenant, 'config'>): MailConfig | null {
  const m = stored(tenant);
  if (!isMailReady(tenant)) return null;
  return {
    host: m.host!,
    port: m.port!,
    secure: m.secure === true,
    user: decryptSecret(m.user!),
    pass: decryptSecret(m.pass!),
    from: m.from!,
    fromName: m.fromName || '',
  };
}

/** 给后台看的脱敏视图 —— 凭据不出服务器,只回「配没配」。 */
export function mailConfigView(tenant: Pick<Tenant, 'config'>) {
  const m = stored(tenant);
  return {
    configured: isMailReady(tenant),
    host: m.host ?? '',
    port: m.port ?? 587,
    secure: m.secure === true,
    userSet: !!m.user,
    passSet: !!m.pass,
    from: m.from ?? '',
    fromName: m.fromName ?? '',
  };
}

export interface MailConfigInput {
  host: string; port: number; secure: boolean;
  from: string; fromName?: string;
  /** 留空 = 保持原值(改配置时不必重输密码) */
  user?: string; pass?: string;
}

/**
 * 写入租户邮件配置。
 *
 * **出站主机闸**:与托管 RPC、大模型 base URL 同一类问题 —— 租户填一个地址、
 * 我方服务器拿它去连。填内网地址就把我们变成了他的内网探针。
 * 判定共用 `outboundUrl.checkPublicHost`(SMTP 只能用它的一半,协议闸对不上,
 * 详见那边的说明)。
 */
export async function setMailConfig(tenantId: string, input: MailConfigInput): Promise<void> {
  const host = (input.host ?? '').trim();
  const v = checkMailHost(host);
  if (!v.ok) throw new Error(`邮件服务器地址被拒绝:${v.reason}`);
  const port = Math.floor(Number(input.port));
  if (!Number.isFinite(port) || port < 1 || port > 65535) throw new Error('端口不合法(常见值:587 = STARTTLS,465 = SSL)');
  const from = (input.from ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) throw new Error('发件人邮箱格式不对');

  // **读改写整段在行锁内**(2026-09-01 盘点 #2)。上面那些校验(主机名闸、端口、
  // 发件人格式)不依赖当前 config,留在锁外缩短持锁时间。
  //
  // ⚠️ `prev` **必须是锁内读到的值** —— 「留空 = 保持原值」这条规则整个建立在它上面。
  // 拿锁外快照的话,并发下会把别人刚设的账号密码**写回旧值**,而页面显示保存成功、
  // 表现是「配了但一直发不出去」。
  await updateTenantConfig(tenantId, (cfg) => {
    const prev = (cfg.mail as StoredMail | undefined) ?? ({} as StoredMail);
    const next: StoredMail = {
      host, port, secure: !!input.secure, from, fromName: (input.fromName ?? '').trim(),
      // 留空 = 保持原值。**不许把空字符串加密存进去** —— 那会让 `isMailReady` 仍然为真,
      // 而实际认证失败,表现成「配了但一直发不出去」。
      user: input.user?.trim() ? encryptSecret(input.user.trim()) : prev.user,
      pass: input.pass?.trim() ? encryptSecret(input.pass.trim()) : prev.pass,
    };
    cfg.mail = next;
  });
}

// ── 发送出口 ───────────────────────────────────────────────────────────────

export interface OutgoingMail {
  to: string;
  subject: string;
  /** 纯文本。**这一批只做纯文本中文信**,富文本/多语言是明确的非目标。 */
  text: string;
}

/**
 * 真正把信交给 SMTP 的那一层,**可替换**。
 *
 * ── 为什么要留这个口子(第六轮复审补)────────────────────────────────────
 * 回归里不能连真 SMTP。没有这个口子的话,「实机走一遍邮件」只能靠人肉点,
 * **这条链路以后每次改都没人验** —— 而它是四条恢复路径里唯一有外部依赖的一条。
 * 测试态把 transport 换成落内存的实现,E2E 直接从那里取链接续走。
 *
 * 生产态用 nodemailer(项目现有依赖里没有任何 SMTP 客户端,这是本批唯一新依赖;
 * 自己写 SMTP 协议不现实,它是这一层事实上的标准件)。
 */
export type MailTransport = (cfg: MailConfig, mail: OutgoingMail) => Promise<void>;

let transport: MailTransport | null = null;

/** 测试/E2E 用:换掉发送实现。返回一个还原函数。 */
export function setMailTransport(t: MailTransport | null): () => void {
  const prev = transport;
  transport = t;
  return () => { transport = prev; };
}

async function nodemailerTransport(cfg: MailConfig, mail: OutgoingMail): Promise<void> {
  // 动态引入:没配邮件的部署不该在启动时就为它付出加载代价,
  // 而自托管实例同样要装这个包(不存在「中心装、实例不用装」的分叉)。
  const { createTransport } = await import('nodemailer');
  const t = createTransport({
    host: cfg.host, port: cfg.port, secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
  });
  await t.sendMail({
    from: cfg.fromName ? `"${cfg.fromName}" <${cfg.from}>` : cfg.from,
    to: mail.to, subject: mail.subject, text: mail.text,
  });
}

/**
 * 发一封信。**全站唯一出口。**
 *
 * 失败**不吞**:写审计 + 计数,部署指南页的健康出口显示「最近 24h 发信失败数」。
 * 吞掉的话,玩家点了「发送重置邮件」、界面说已发出、而信一封都没出去 ——
 * 零报错、零信号,只有玩家找上客服时才会发现。
 */
export async function sendMail(tenant: Tenant, mail: OutgoingMail): Promise<MailResult> {
  const cfg = mailConfig(tenant);
  if (!cfg) {
    return { ok: false, reason: 'not-configured', message: '本站尚未开通邮件服务' };
  }
  try {
    await (transport ?? nodemailerTransport)(cfg, mail);
    return { ok: true };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    // **收件人不进审计详情**:审计是给运营看的,而「谁在找回密码」本身是敏感信息。
    // 出问题要查的是「发不出去」这件事和它的原因,不是发给了谁。
    await writeAudit({
      tenantId: tenant.id, action: 'mail.send.failed', targetType: 'tenant', targetId: tenant.id,
      metadata: { subject: mail.subject, error: detail.slice(0, 500) },
    }).catch(() => {});
    return { ok: false, reason: 'send-failed', message: '邮件发送失败,请稍后再试或联系客服' };
  }
}

/** 最近 24 小时发信失败数。部署指南页的健康出口读它。 */
export async function recentMailFailures(tenantId: string, now = new Date()): Promise<number> {
  return prisma.auditLog.count({
    where: { tenantId, action: 'mail.send.failed', createdAt: { gte: new Date(now.getTime() - 24 * 3_600_000) } },
  });
}

// ── 邮件里的链接落在哪个域名 ───────────────────────────────────────────────

/**
 * 用**本次请求的 Host** 拼一条绝对地址。
 *
 * ── 为什么不是取 `tenant.domains[0]`,也不是读环境变量(第六轮复审定)──────
 * 租户是**按请求 Host 路由**的,且一个租户可以有多个域名。取错域名的后果不是难看:
 * 玩家点开链接会落到**别的租户**的站点上,那里查不到这个令牌 ——
 * 表现是「链接失效」,而且零线索(两边的日志各自都正常)。
 *
 * 本次请求的 Host 已经过 `resolveTenant()` 解析成这个租户,**天然属于他**;
 * 而且它就是玩家此刻正在用的那个域名 —— 点回来的体验也是连贯的。
 *
 * `x-forwarded-proto` 缺失时回退 https:反向代理后面拿不到协议是常态,
 * 而把生产链接拼成 http 会让点击者吃一次浏览器警告。本地开发用 localhost 判 http。
 */
export function absoluteUrl(host: string | null | undefined, path: string): string {
  const h = (host ?? '').trim();
  if (!h) throw new Error('拼绝对地址时拿不到 Host —— 邮件里的链接会指向空域名');
  const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(h);
  const proto = isLocal ? 'http' : 'https';
  return `${proto}://${h}${path.startsWith('/') ? path : `/${path}`}`;
}
