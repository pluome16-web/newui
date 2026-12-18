import { NextResponse } from 'next/server';
import { geoVerdict, parseBlockedCountries, isApiPath } from '@/lib/geoGate';
import { cookieSecure } from '@/lib/cookieSecurity';
import type { NextRequest } from 'next/server';
import {
  PENDING_COOKIE, PENDING_MAX_AGE_SEC, VISIT_COOKIE, VISITOR_COOKIE, VISITOR_MAX_AGE_DAYS,
  detectTouch, encodePending, isAdminPath, newVisitorId,
} from '@/lib/acquisitionSpec';

// Geo-blocking placeholder. Compliance requires blocking restricted jurisdictions.
// In production, derive the country from a CDN header (e.g. Cloudflare's
// `cf-ipcountry` or Vercel's `x-vercel-ip-country`) and block as needed.
const BLOCKED_COUNTRIES = parseBlockedCountries(process.env.BLOCKED_COUNTRIES);
const GEO_STRICT = process.env.GEO_BLOCK_STRICT === '1';

// ── 这个文件跑在 **edge runtime**,两条红线 ────────────────────────────────
// ① **不许 import Prisma**(以及任何 `server-only` 模块)—— edge 连不上数据库,
//    而**本地 node runtime 可能不炸**:典型的「本地好好的、线上全挂」。
// ② **不许 `await fetch`** —— 那等于给每个页面请求加一次网络往返;不 await 又可能
//    在响应返回后被回收、请求根本没发出去(静默丢数据)。两个都不能接受。
// 所以这里只做三件零 IO 的事:判定 · 种匿名标识 · 把来源塞进一次性短命 cookie。
// 真正写库的是玩家端 beacon → `/api/acq`(PRD 2026-08-02-acquisition-capture §3.8)。

export function middleware(req: NextRequest) {
  // ── 地理闸 ────────────────────────────────────────────────────────────────
  // **必须排在采集之前**:进不了站的人不是获客,给他种标识只是白留一份没用的追踪。
  // 判定全在 `geoGate.ts` 的纯函数里 —— 这里只负责取头和执行,不放任何判断分支。
  // 2026-08-07 起**接口面也过这道闸**(此前 matcher 显式排除 `/api`,
  // 于是受限辖区的人打不开页面、却能直接调接口下注提现)。
  const verdict = geoVerdict({
    pathname: req.nextUrl.pathname,
    country: req.headers.get('x-vercel-ip-country') || req.headers.get('cf-ipcountry') || '',
    blocked: BLOCKED_COUNTRIES,
    strict: GEO_STRICT,
  });
  if (verdict.action === 'block') {
    return new NextResponse('Service not available in your region.', { status: 451 });
  }

  // 接口请求到此为止:下面整段是给**页面浏览**用的获客采集,
  // 每个接口请求都跑一遍会把「一次访问」稀释成「一次请求」,归因口径直接失真。
  if (isApiPath(req.nextUrl.pathname)) return NextResponse.next();
  // Expose the pathname to server components so the root layout can skip the
  // player chrome for the admin backoffice (separate surface).
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-pathname', req.nextUrl.pathname);
  const res = NextResponse.next({ request: { headers: requestHeaders } });

  // 后台不是获客面 —— 运营自己点后台,既不种标识也不记来源。
  if (isAdminPath(req.nextUrl.pathname)) return res;

  // 与会话 cookie 共用同一份判据(2026-08-17 数同类补漏):这里原来写的是
  // `NODE_ENV === 'production'`,正是 cookieSecurity.ts 当初被建出来取代的那个旧判据 ——
  // 会话那两处改了,访客/访问/归因这三个 cookie 漏了。演示站转明文 http 后当场现形:
  // 三个 cookie 被浏览器全部丢弃,而**没有任何报错** —— 每次请求都算新访客(UV 虚高)、
  // 更贵的是 `bs_acq` 待定归因也丢,推广链接带来的注册认不回推荐人,代理的佣金凭空少掉。
  const secure = cookieSecure();

  // 匿名标识:**只在缺失时种,不续期**。续期会让它的含义变成「最后一次访问后 180 天」,
  // 而 touch 行是按写入时间清理的 —— 两者对不齐就会出现「标识还认得这个人、
  // 但他的历史已被删光」,表现是归因静默取到空。
  if (!req.cookies.get(VISITOR_COOKIE)?.value) {
    res.cookies.set(VISITOR_COOKIE, newVisitorId(), {
      httpOnly: true, // 玩家端 JS 没有任何用途读它,读得到只是白多一个 XSS 面
      sameSite: 'lax', // 必须扛得住从外站跳过来的跨站导航,否则第一跳就丢来源
      secure,
      path: '/',
      maxAge: VISITOR_MAX_AGE_DAYS * 86_400,
    });
  }

  // 本次访问标识(事件仓一期):**不设 maxAge = 会话 cookie**,关掉浏览器即失效 ——
  // 这正是「一次访问」的定义,由浏览器替我们维护生命周期,服务端零状态。
  // 与上面的匿名标识一样**只在缺失时种**:每次续期会让「一次访问」变成「最后一次请求起算」,
  // 那就不再是一次访问,而是一个滑动窗口。
  if (!req.cookies.get(VISIT_COOKIE)?.value) {
    res.cookies.set(VISIT_COOKIE, newVisitorId(), {
      httpOnly: true, sameSite: 'lax', secure, path: '/',
    });
  }

  const touch = detectTouch({
    pathname: req.nextUrl.pathname,
    search: req.nextUrl.searchParams,
    referrer: req.headers.get('referer'),
    selfHost: req.headers.get('host') || req.nextUrl.host,
  });
  if (touch) {
    // 用 cookie 而**不是 header** 传给页面:广告落地常带重定向,重定向后 header 会丢,
    // 而 cookie 活得下来 —— middleware 是唯一见得到重定向**之前**那个 URL 的地方,
    // 这一段丢了就再也补不回来。
    res.cookies.set(PENDING_COOKIE, encodePending(touch), {
      httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: PENDING_MAX_AGE_SEC,
    });
  }

  return res;
}

export const config = {
  // 静态资源不过闸;**接口面要过**(2026-08-07:此前这里排除了 `api`,
  // 结果是受限辖区打不开页面却调得动接口)。哪些接口豁免由 `GEO_EXEMPT_PREFIXES` 决定 ——
  // 判定收在纯函数里,守卫才能喂真数据两个方向都验。
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
