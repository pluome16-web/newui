import { z } from 'zod';
import { cookies } from 'next/headers';
import { requireTenant } from '@/lib/tenant';
import { verifyChallenge, CAPTCHA_COOKIE } from '@/lib/captcha';
import { persistentRateLimit, ipRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { requestEmailReset } from '@/lib/passwordReset';
import { UNIFORM_FORGOT_ANSWER, normalizeEmail } from '@/lib/passwordResetSpec';

// 邮箱找回:发一封重置邮件。
//
// **这个接口的回答永远一样**,不论邮箱存不存在、验没验证、租户配没配邮件。
// 区分开来的话它就是一台账号枚举器:配上撞库表能筛出本站的真实用户名单。
// 判定与文案都在 `passwordResetSpec`,这里只负责限流、验证码与转交。

const schema = z.object({
  email: z.string().max(254),
  captcha: z.string().min(1, '请输入验证码').max(16),
  // 从哪一版页面发起。**不校验形状**:乱值不报错、不改回答,由 `resetPagePath` 按旧站处理。
  from: z.unknown().optional(),
});

export async function POST(req: Request) {
  try {
    const tenant = await requireTenant();

    // 两道限流:**同 IP** 挡住扫描,**同邮箱** 挡住拿一个人的邮箱刷屏
    //(收件人被垃圾邮件淹没同样是一种伤害,而且是我们替攻击者发的)。
    const ipRl = await ipRateLimit(req, `forgot-ip`, 5, 10 * 60_000);
    if (!ipRl.ok) return jsonError('操作过于频繁,请稍后再试', 429);

    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);

    const challengeId = cookies().get(CAPTCHA_COOKIE)?.value;
    if (!challengeId || !(await verifyChallenge(challengeId, parsed.data.captcha))) {
      return jsonError('验证码错误', 400);
    }
    cookies().delete(CAPTCHA_COOKIE);

    // 邮箱维度的限流键**用归一化后的值**:大小写不同的写法要落到同一个桶里,
    // 否则改一下大小写就能绕开(`A@x.com` / `a@x.com` 是同一个信箱)。
    const email = normalizeEmail(parsed.data.email);
    if (email) {
      const mailRl = await persistentRateLimit(`forgot-mail:${tenant.id}:${email}`, 3, 10 * 60_000);
      // **超频也返回同一句** —— 回「你太频繁了」等于确认这个邮箱存在过请求,
      // 而不超频的陌生邮箱会拿到另一句。两句话不同,枚举器就又活了。
      if (!mailRl.ok) return jsonOk({ message: UNIFORM_FORGOT_ANSWER });
    }

    // 链接域名 = **本次请求的 Host**(它已经过 resolveTenant,天然属于这个租户)。
    // 取 domains[0] 或环境变量的话,多域名租户的玩家会被送到另一个域名下,
    // 那里查不到令牌 —— 表现成「链接失效」且零线索。
    const r = await requestEmailReset({
      tenant,
      rawEmail: parsed.data.email,
      host: req.headers.get('host'),
      from: parsed.data.from,
    });
    return jsonOk({ message: r.answer });
  } catch (e) {
    return handleError(e);
  }
}
