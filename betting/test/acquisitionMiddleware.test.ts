import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { PENDING_COOKIE, VISITOR_COOKIE, VISITOR_MAX_AGE_DAYS, decodePending } from '../src/lib/acquisitionSpec';
// ↓ 这一行必须排在 middleware 之前:它设的 env 在 middleware 模块顶层就被求值(见该文件注释)
import { BLOCKED } from './acqEnv';
import { middleware } from '../src/middleware';

// middleware 的**行为**守卫 —— 喂真实请求进去跑,而不是 grep 源码。
//
// 为什么非这样不可(change-discipline ②ˣ):这一层原来只有文本守卫,断言
// 「451 出现在 `res.cookies.set(VISITOR_COOKIE` 之前」。实测把种标识挪到地理封锁前面,
// **守卫照样全绿** —— 它钉的是「那一句写法」的位置,而换个变量名就不是那一句了。
// grep 能证明某个符号出现过,永远证明不了它此刻做的是什么。
//
// 换成跑真请求之后,第一次运行就抓到一个真缺陷:短命 cookie 的载荷被**编码了两次**
// (`%7B` 变成 `%257B`),能不能读回来押在框架编解码次数恰好对上 —— 已改 base64url。

const REQ = (url: string, headers: Record<string, string> = {}) =>
  new NextRequest(url, { headers: { host: 'play.test', ...headers } });
const setCookies = (r: { headers: Headers }) => r.headers.getSetCookie();
const cookieNamed = (r: { headers: Headers }, name: string) =>
  setCookies(r).find((c) => c.startsWith(`${name}=`)) ?? null;
const valueOf = (raw: string) => raw.slice(raw.indexOf('=') + 1, raw.indexOf(';'));

test('带 UTM 进站 → 种匿名标识 + 塞来源;来源能原样解回来', () => {
  const r = middleware(REQ('https://play.test/games?utm_source=tg&utm_campaign=aug'));
  assert.equal(r.status, 200);
  assert.ok(cookieNamed(r, VISITOR_COOKIE), '没有种匿名标识');
  const pending = cookieNamed(r, PENDING_COOKIE);
  assert.ok(pending, '判到了来源却没往下传 —— 写入路由什么都收不到');

  // **这条是双重编码那个缺陷的守卫**:cookie 两侧各编解一次,载荷必须对编码免疫。
  const t = decodePending(valueOf(pending));
  assert.ok(t, `载荷解不回来(很可能被编码了两次):${valueOf(pending)}`);
  assert.equal(t.utmSource, 'tg');
  assert.equal(t.utmCampaign, 'aug');
  assert.equal(t.landingPath, '/games');
});

test('**被地理封锁的访客一个 cookie 都不种** —— 进不了站的人不是获客', () => {
  const r = middleware(REQ('https://play.test/?utm_source=tg', { 'cf-ipcountry': BLOCKED }));
  assert.equal(r.status, 451);
  assert.deepEqual(setCookies(r), [], '451 的响应上带了 cookie —— 采集跑到了地理闸前面');
});

test('直接访问只种标识、不记来源(last non-direct:否则隔天自己打开首页会覆盖掉推广来源)', () => {
  const r = middleware(REQ('https://play.test/'));
  assert.ok(cookieNamed(r, VISITOR_COOKIE));
  assert.equal(cookieNamed(r, PENDING_COOKIE), null, '直接访问被记成了一次来源接触');
});

test('站内导航不记来源', () => {
  const r = middleware(REQ('https://play.test/games', { referer: 'https://play.test/' }));
  assert.equal(cookieNamed(r, PENDING_COOKIE), null);
});

test('外站点进来 → 记一次,只留域名', () => {
  const r = middleware(REQ('https://play.test/', { referer: 'https://t.me/chan/123?x=1' }));
  const t = decodePending(valueOf(cookieNamed(r, PENDING_COOKIE)!));
  assert.equal(t!.referrerHost, 't.me');
});

test('后台路径既不种标识也不记来源 —— 运营点自己的后台不是获客', () => {
  const r = middleware(REQ('https://play.test/admin/users?utm_source=tg'));
  assert.equal(r.status, 200);
  assert.deepEqual(setCookies(r), []);
});

test('**标识不续期**:已有标识的访客再来,不重发 —— 续期会让标识活得比数据久', () => {
  const req = REQ('https://play.test/?utm_source=tg');
  req.cookies.set(VISITOR_COOKIE, 'existing-visitor-id');
  const r = middleware(req);
  assert.equal(cookieNamed(r, VISITOR_COOKIE), null, '重发了标识 —— 有效期被顺延,数据 180 天后删了它还活着');
  assert.ok(cookieNamed(r, PENDING_COOKIE), '来源仍然要记');
});

test('标识 cookie 的属性:httpOnly + SameSite=Lax + 180 天', () => {
  const c = cookieNamed(middleware(REQ('https://play.test/')), VISITOR_COOKIE)!;
  assert.match(c, /HttpOnly/i, '玩家端 JS 没有用途读它,读得到只是白多一个 XSS 面');
  assert.match(c, /SameSite=lax/i, '必须扛得住从外站跳过来的跨站导航,否则第一跳就丢来源');
  assert.match(c, new RegExp(`Max-Age=${VISITOR_MAX_AGE_DAYS * 86_400}\\b`), '有效期不是 180 天');
});

test('短命 cookie 只活 60 秒 —— 它是一次性的,不该在浏览器里留着', () => {
  const c = cookieNamed(middleware(REQ('https://play.test/?ref=ABC')), PENDING_COOKIE)!;
  assert.match(c, /Max-Age=60\b/);
  assert.match(c, /HttpOnly/i);
});

test('x-pathname 透传没被改动带坏(根布局靠它区分后台外壳)', () => {
  const r = middleware(REQ('https://play.test/games?utm_source=tg'));
  assert.equal(r.headers.get('x-middleware-override-headers')?.includes('x-pathname'), true);
});
