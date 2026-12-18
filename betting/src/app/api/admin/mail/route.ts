import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { mailConfigView, setMailConfig, sendMail, recentMailFailures, isMailReady } from '@/lib/mailer';
import { writeAudit } from '@/lib/audit';

// 租户的邮件服务配置(2026-08-05,密码找回批)。
//
// **只有租户自带,平台不提供默认**(用户拍板 C,与大模型凭据同口径)——
// 所以这个路由是 `tenantOnly`,平台账号没有配置它的路径,也没有一份平台级兜底配置。
//
// **读侧永不返回凭据**:`mailConfigView` 只给「已配置 / 未配置」。

async function viewFor(tenantId: string) {
  const tenant = await tenantById(tenantId);
  if (!tenant) throw new Error('租户不存在');
  return {
    ...mailConfigView(tenant),
    // **发信失败数要看得见**。吞掉失败的话,玩家点了「发送重置邮件」、界面说已发出、
    // 而信一封都没出去 —— 零报错、零信号,只有玩家找上客服时才发现。
    failures24h: await recentMailFailures(tenantId),
  };
}

export async function GET() {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    return jsonOk(await viewFor(operator.tenantId!));
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('save'),
    host: z.string().max(200),
    port: z.number().int().min(1).max(65535),
    secure: z.boolean(),
    from: z.string().max(254),
    fromName: z.string().max(80).optional(),
    // 留空 = 保持原值(改端口不必重输密码)。
    user: z.string().max(200).optional(),
    pass: z.string().max(400).optional(),
  }),
  // 自检:真的发一封给自己。**没有它的话,「配好了」只是一种感觉** ——
  // 而验证这件事的真正时刻是玩家忘记密码那一刻,那时才发现配错就太晚了。
  z.object({ action: z.literal('test'), to: z.string().max(254) }),
]);

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const body = parsed.data;
    const tenantId = operator.tenantId!;

    if (body.action === 'test') {
      const tenant = await tenantById(tenantId);
      if (!tenant) return jsonError('租户不存在', 400);
      if (!isMailReady(tenant)) return jsonError('请先填写并保存完整的邮件配置(服务器、端口、账号、密码、发件人)', 400);
      const r = await sendMail(tenant, {
        to: body.to.trim(),
        subject: `${tenant.name} · 邮件服务自检`,
        text: '这是一封自检邮件。收到它说明你的 SMTP 配置可用,玩家能收到验证信与密码重置信了。',
      });
      if (!r.ok) return jsonError(`发送失败:${r.message}`, 400);
      return jsonOk({ sent: true, message: '已发出。收不到的话先看垃圾邮件箱 —— 发件域名没做 SPF/DKIM 时很容易被判垃圾。' });
    }

    await setMailConfig(tenantId, body);
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'mail.config.saved', targetType: 'tenant', targetId: tenantId,
      // **凭据不进审计**。审计要回答的是「谁在什么时候改了配置」,不是配置的值。
      metadata: { host: body.host, port: body.port, secure: body.secure, from: body.from },
    });
    return jsonOk(await viewFor(tenantId));
  } catch (e) {
    if (e instanceof Error && e.message.includes('被拒绝')) return jsonError(e.message, 400);
    if (e instanceof Error && (e.message.includes('端口') || e.message.includes('格式'))) return jsonError(e.message, 400);
    return handleError(e);
  }
}
