import 'server-only';
import { prisma } from './prisma';
import { sendToTenantUsers } from './notifications';
import { sendMail, isMailReady } from './mailer';
import { tenantById } from './tenant';

/**
 * 安全事件通知的**唯一出口**(2026-08-30,用户模块盘点 ④)。
 *
 * ── 改之前是什么样 ────────────────────────────────────────────────────────
 * 改登录密码 / 改支付密码 / 开启 2FA / 关闭 2FA —— **四件事一件都不通知玩家**。
 * 顺着查还发现:密码重置成功后只有「客服协助」那一条发站内信,
 * 邮箱 / 两步验证 / 支付密码那三条一声不响;异地登录提醒**只走邮件**。
 * 而邮箱是选填的、还要租户配了邮件服务 —— 没配的租户里,任何人对某个账号做了什么,
 * 那个玩家永远不会知道。
 *
 * ── 两条通道,各有各的职责 ────────────────────────────────────────────────
 * · **站内信:全量发,不依赖租户配了什么。** 它保证"至少有记录,玩家登录后看得见"。
 * · **邮件:锦上添花。** 只在邮箱已验证且租户配了邮件时加发。
 *   它才是真正的**实时**告警 —— 账号被接管时玩家可能已经被踢下线了,站内信当时看不到。
 *
 * **Telegram 不做**:`User.telegram` 从未验证过归属(ADR-43),
 * 往一个没验证的号发「这个账号刚改了密码」,等于把安全事件告诉一个可能不是本人的人。
 *
 * ── 为什么必须是一个出口 ──────────────────────────────────────────────────
 * 这类东西最容易漏:每个动作各写一遍,加第五个动作时必然忘一个,
 * 而漏掉的表现是**什么都不发生**。所以收成一处 + 一条守卫钉住
 * 「`SECURITY_NOTICES` 里每个 kind 都有真实落点」(`test/securityNotice.test.ts`)。
 */

export type SecurityNoticeKind =
  | 'password_changed'
  | 'payment_pw_set'
  | 'payment_pw_changed'
  | '2fa_enabled'
  | '2fa_disabled'
  | 'recovery_codes_regenerated'
  | 'recovery_code_used'
  | 'email_bound'
  | 'email_changed'
  | 'password_reset_completed'
  | 'sessions_revoked_all';

interface NoticeDef {
  title: string;
  /** 正文。`${x}` 由调用方按 `vars` 填。**不是 markdown** —— 玩家端会原样显示星号。 */
  body: (v: Record<string, string>) => string;
  /**
   * 要不要也发邮件。
   * `false` = 只发站内信 —— 用于玩家**自己刚做完、当场就看得见结果**的动作,
   * 再发邮件是噪音(一键下线是标本:被踢的设备下一秒自己就知道了)。
   */
  mail: boolean;
}

/**
 * 清单。**新增安全动作时必须在这里登记**,守卫会检查每个 kind 都有真实落点。
 * 少登记一条的表现是那件事悄悄不通知了,而没有任何东西会红。
 */
export const SECURITY_NOTICES: Record<SecurityNoticeKind, NoticeDef> = {
  password_changed: {
    title: '你的登录密码已修改',
    body: () => '你的登录密码刚刚被修改,其他设备上的登录已全部退出。如果这不是你本人的操作,请立即联系客服。',
    mail: true,
  },
  payment_pw_set: {
    title: '你已设置支付密码',
    body: () => '你的账号刚刚设置了支付密码,以后提现需要它来授权。如果这不是你本人的操作,请立即联系客服。',
    mail: true,
  },
  payment_pw_changed: {
    title: '你的支付密码已修改',
    body: () => '你的支付密码刚刚被修改。如果这不是你本人的操作,请立即联系客服 —— 支付密码可以授权提现。',
    mail: true,
  },
  '2fa_enabled': {
    title: '已开启两步验证',
    body: () => '你的账号刚刚开启了两步验证,下次登录需要验证器里的动态码。'
      + '请确认你已经保存好备用恢复码 —— 验证器丢失时,那是你自己能用的唯一出路。'
      + '如果这不是你本人的操作,请立即联系客服。',
    mail: true,
  },
  '2fa_disabled': {
    title: '已关闭两步验证',
    body: () => '你的账号刚刚关闭了两步验证,备用恢复码已一并失效。如果这不是你本人的操作,请立即联系客服。',
    mail: true,
  },
  recovery_codes_regenerated: {
    title: '备用恢复码已重新生成',
    body: () => '你刚刚重新生成了两步验证的备用恢复码,旧的一批已全部作废。如果这不是你本人的操作,请立即联系客服。',
    mail: true,
  },
  recovery_code_used: {
    title: '有人用备用恢复码登录了你的账号',
    body: (v) => `刚刚有一次登录用的是备用恢复码,你还剩 ${v.remaining ?? '?'} 个。`
      + '如果这不是你本人的操作,请立即修改密码并联系客服。',
    mail: true,
  },
  email_bound: {
    title: '你已绑定邮箱',
    body: (v) => `你的账号已绑定并验证邮箱 ${v.email ?? ''},以后可以用它自助找回密码。`,
    mail: true,
  },
  email_changed: {
    title: '你的绑定邮箱已更换',
    body: (v) => `你的绑定邮箱已更换为 ${v.email ?? ''},旧邮箱不再能用于找回密码。`
      + '如果这不是你本人的操作,请立即联系客服。',
    mail: true,
  },
  password_reset_completed: {
    title: '你的登录密码已重置',
    body: () => '你的登录密码刚刚通过找回流程完成重置,所有设备上的登录已退出。'
      + '为保护账户,重置后一段时间内暂时不能提现。如果这不是你本人的操作,请立即联系客服。',
    mail: true,
  },
  sessions_revoked_all: {
    title: '已退出其他所有设备',
    body: (v) => `你刚刚退出了其他 ${v.count ?? ''} 台设备上的登录。`,
    mail: false, // 玩家自己刚点的,被踢的设备下一秒就知道了
  },
};

/**
 * 发一条安全事件通知。**失败不阻塞主流程** —— 改密码本身已经成功了,
 * 通知发不出去不该让接口报错(与登录提醒同一处理)。
 */
export async function securityNotice(
  kind: SecurityNoticeKind,
  ctx: { tenantId: string; userId: string; vars?: Record<string, string> },
): Promise<void> {
  const def = SECURITY_NOTICES[kind];
  const body = def.body(ctx.vars ?? {});

  // ① 站内信:全量,不依赖任何租户配置。
  await sendToTenantUsers({
    tenantId: ctx.tenantId, senderLabel: '安全中心',
    title: def.title, body, targetUserId: ctx.userId,
  }).catch(() => { /* 通知失败不影响主流程 */ });

  if (!def.mail) return;

  // ② 邮件:只在这个人真的收得到时才发。
  const [user, tenant] = await Promise.all([
    prisma.user.findUnique({ where: { id: ctx.userId }, select: { email: true, emailVerifiedAt: true } }),
    tenantById(ctx.tenantId),
  ]);
  if (!user?.email || !user.emailVerifiedAt || !tenant || !isMailReady(tenant)) return;
  void sendMail(tenant, {
    to: user.email,
    subject: `${tenant.name} · ${def.title}`,
    text: [`你好,`, ``, body].join('\n'),
  }).catch(() => { /* 同上 */ });
}
