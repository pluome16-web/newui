import { z } from 'zod';
import { cookies } from 'next/headers';
import { requireTenant } from '@/lib/tenant';
import { verifyChallenge, CAPTCHA_COOKIE } from '@/lib/captcha';
import { ipRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { recoverByCredential } from '@/lib/passwordReset';

// 凭现成的第二凭证找回:两步验证动态码 / 支付密码。
//
// 这两条是给「没绑邮箱」的玩家的自助退路 —— 系统里现成的东西,零外部依赖。
// **失败一律同一句话**(判定在 `passwordReset.recoverByCredential` 里):
// 不区分「没这个用户名」「没开两步验证」「码错了」,否则接口会告诉攻击者
// 哪些账号是软柿子。
//
// 成功后直接把令牌回给前端,由它带去 `/reset-password` 设新密码 ——
// 与邮箱那条路在**同一张令牌表、同一个终点**汇合。

const schema = z.object({
  username: z.string().min(1).max(64),
  kind: z.enum(['totp', 'paymentPin']),
  code: z.string().min(1).max(32),
  // **两条凭证路径都要图形验证码**(第五轮复审补:初稿只写了支付密码那条)。
  // 少了它,TOTP 那条就是一个可以脚本化爆破 6 位数字的接口。
  captcha: z.string().min(1, '请输入验证码').max(16),
});

export async function POST(req: Request) {
  try {
    const tenant = await requireTenant();
    const rl = await ipRateLimit(req, `recover-cred`, 10, 10 * 60_000);
    if (!rl.ok) return jsonError('操作过于频繁,请稍后再试', 429);

    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);

    const challengeId = cookies().get(CAPTCHA_COOKIE)?.value;
    if (!challengeId || !(await verifyChallenge(challengeId, parsed.data.captcha))) {
      return jsonError('验证码错误', 400);
    }
    cookies().delete(CAPTCHA_COOKIE);

    const r = await recoverByCredential({
      tenant, username: parsed.data.username, kind: parsed.data.kind, code: parsed.data.code,
    });
    // **状态码也要一致**:成功 200 / 失败 401。失败分支不许出现 404,
    // 那等于用状态码说出了「没这个人」。
    if (!r.ok) return jsonError(r.message, 401);
    return jsonOk({ token: r.token });
  } catch (e) {
    return handleError(e);
  }
}
