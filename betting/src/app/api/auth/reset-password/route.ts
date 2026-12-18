import { z } from 'zod';
import { requireTenant } from '@/lib/tenant';
import { ipRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { completeReset } from '@/lib/passwordReset';
import { RESET_VIA_LABEL, resetCooldownNotice } from '@/lib/passwordResetSpec';
import { parseWithdrawalConfig } from '@/lib/withdrawalConfigSpec';

// 提交新密码。**四条恢复路径唯一的终点。**
//
// 令牌可能来自:邮件链接里的 token、两步验证/支付密码换来的 token、
// 或客服口头/聊天窗给的一次性码 —— 对这个接口来说它们是同一个东西,
// 因为它们本来就在同一张表里。分开做四个接口的话,「成功之后要做哪四件事」
// 就会有四份实现,而漏掉其中一步的那条路是静默的。

const schema = z.object({
  // 客服那条路玩家是**手输**的,大小写/空格都可能带进来。
  // 归一化放在这里而不是 spec 里:它是输入清洗,不是判定口径。
  token: z.string().min(6).max(200),
  password: z.string().min(8, '密码至少 8 位').max(128, '密码过长'),
  confirmPassword: z.string().max(128),
}).refine((d) => d.password === d.confirmPassword, { message: '两次密码不一致', path: ['confirmPassword'] });

export async function POST(req: Request) {
  try {
    const tenant = await requireTenant();
    // 限流挡的是**拿一堆随机串来撞令牌**。令牌本身是 32 字节随机,
    // 撞不出来;但没有限流的话,这个接口会成为一个免费的算力消耗入口。
    const rl = await ipRateLimit(req, `reset-pw`, 10, 10 * 60_000);
    if (!rl.ok) return jsonError('操作过于频繁,请稍后再试', 429);

    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);

    const r = await completeReset({
      tenantId: tenant.id,
      // 客服码是无歧义大写字母数字,手输时容易带空格或小写。
      // 邮件链接里的 token 是 base64url(**大小写敏感**),所以只能去空格,不能改大小写 ——
      // 两种都归一化成大写的话,邮件那条路会全部失效。
      rawToken: parsed.data.token.trim(),
      newPassword: parsed.data.password,
    });
    if (!r.ok) return jsonError(r.message, 400);

    return jsonOk({
      message: '密码已重置,请用新密码登录。',
      via: r.via,
      viaLabel: RESET_VIA_LABEL[r.via],
      // 玩家端据此提示冷静期。**在这里说,而不是等他去提现才被拒** ——
      // 事后才说等于没说(与 §3.5「提现页提前显示」同一条口径)。
      // 时长取租户「提现规则」的设置(2026-10-07:原写死 24 小时);关闭时为 null,玩家端不显示这一句。
      cooldownNotice: resetCooldownNotice(parseWithdrawalConfig(tenant.config).resetCooldownHours),
    });
  } catch (e) {
    return handleError(e);
  }
}

/**
 * 客服那条路是**手输码**,玩家会先在页面上试一次「这个码对不对」。
 * 不给一个只校验、不改密码的入口的话,他只能连着密码一起提交,
 * 输错码时新密码也白填一次。
 *
 * **回答与 POST 的失败分支同一套话术**(都来自 `tokenVerdict`),
 * 不许在这里另写一句 —— 两处话术不同,玩家会以为是两种不同的错误。
 */
export async function GET(req: Request) {
  try {
    const tenant = await requireTenant();
    const rl = await ipRateLimit(req, `reset-probe`, 20, 10 * 60_000);
    if (!rl.ok) return jsonError('操作过于频繁,请稍后再试', 429);

    const token = new URL(req.url).searchParams.get('token')?.trim() ?? '';
    if (!token) return jsonError('缺少重置码', 400);

    // 复用同一条判定链,但**不落地**:传一个空密码进去会被 zod 之前就挡住,
    // 所以这里只查令牌本身。判定口径与 completeReset 共用 `tokenVerdict`。
    const { peekResetToken } = await import('@/lib/passwordReset');
    const v = await peekResetToken(tenant.id, token);
    if (!v.ok) return jsonError(v.message, 400);
    return jsonOk({ via: v.via, viaLabel: RESET_VIA_LABEL[v.via] });
  } catch (e) {
    return handleError(e);
  }
}
