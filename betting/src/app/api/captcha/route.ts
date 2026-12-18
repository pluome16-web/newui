import { cookies } from 'next/headers';
import { createChallenge, CAPTCHA_COOKIE } from '@/lib/captcha';
import { cookieSecure } from '@/lib/cookieSecurity';

// 每次请求都要新出一张验证码(见下方 no-store),绝不可被静态预渲染 ——
// 否则 `next build` 会在构建期执行本处理函数(createChallenge 会查库),
// 而构建期没有 DATABASE_URL,整个 build 失败。captcha 本就该 force-dynamic。
export const dynamic = 'force-dynamic';

// Returns a fresh captcha image and stores only the opaque one-time challengeId in a
// cookie; the answer hash lives server-side (see captcha.ts, M1).
export async function GET() {
  const { id, svg, code } = await createChallenge();
  cookies().set(CAPTCHA_COOKIE, id, {
    httpOnly: true,
    sameSite: 'lax',
    // 与会话/访客 cookie 共用同一份判据(2026-08-18 数同类第三次补漏)。
    // 这里原来写的是 `NODE_ENV === 'production'` —— 正是 cookieSecurity.ts 当初被建出来
    // 取代的那个旧判据。会话那两处最早改了,访客三处 08-17 才补,**验证码这张又漏了**,
    // 因为它单独长在一个路由文件里、不在前两次的检索面内。
    //
    // 演示站转明文 http 后的表现:出图时种下的 `bs_captcha` 被浏览器直接丢弃(明文页面
    // 不保存 Secure cookie),提交注册时服务端拿不到那道题的编号 → **恒报「验证码错误」**,
    // 玩家换多少张都没用。而 https 入口与本地开发一切正常 —— 同一份代码只有明文站会废。
    secure: cookieSecure(),
    path: '/',
    maxAge: 300,
  });
  const headers: Record<string, string> = {
    'content-type': 'image/svg+xml',
    'cache-control': 'no-store',
  };
  // Test-only hook (explicit opt-in flag; never set in production): expose the
  // code for automated E2E so it can solve the captcha.
  if (process.env.CAPTCHA_DEBUG === '1') {
    headers['x-captcha-code'] = code;
  }
  return new Response(svg, { headers });
}
