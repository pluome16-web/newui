import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVENT_TYPES, isVisitScoped, type EventType } from '../src/lib/eventTypes';
import { VISIT_COOKIE, VISITOR_COOKIE, isValidVisitId, newVisitorId } from '../src/lib/acquisitionSpec';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 源码断言前先滤注释 —— 注释里必然写着被断言的那个词(纪律 ②′)。 */
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
}).join('\n');

// 访问维度(事件仓一期,PRD `2026-08-04-event-warehouse.md` 批 A)。
//
// 这一批最容易出错的**不是功能,是口径**:给一个后台任务发出来的事件编一个访问 ID,
// 数据看起来完全正常,而「一次访问干了什么」从此永久掺假 —— 且不可回填、不可发现。
// 所以口径本身要是会红的东西。

test('**恰好这 8 型可以带访问标识** —— 多一型少一型都要有人显式决定', () => {
  const scoped = (Object.keys(EVENT_TYPES) as EventType[]).filter(isVisitScoped).sort();
  // `wallet.bound`(批 4,2026-09-19)入列:绑定收款地址是**玩家自己在页面上点的动作**,
  // 判据就是本文件开头那一句 —— 它发生在玩家的一次访问里。
  // ⚠️ 补漏补回来的那条**同样不带访问标识**(`emitForBackfill` 根本不传 visitId),
  // 与既有几型一致:补漏是后台进程,不属于任何一次访问。
  assert.deepEqual(scoped, [
    'deposit.initiated', 'page.viewed', 'session.heartbeat',
    'user.login', 'user.logout', 'user.registered', 'wallet.bound', 'withdraw.requested',
  ], '访问标识的适用面变了 —— 这是产品口径,不是实现细节,改它要过 PRD');
});

test('**异步/系统事件一律不许带访问标识**(它们不属于任何一次访问)', () => {
  // 到账由链上确认触发、三方结算由供应商回调触发、发奖由执行器触发 ——
  // 全都不在玩家的一次访问里。给它们编一个访问 ID 是编造。
  for (const t of ['deposit.credited', 'round.settled', 'bonus.granted', 'rebate.settled'] as EventType[]) {
    assert.equal(isVisitScoped(t), false, `${t} 被标成了访问内事件 —— 它由后台进程触发,没有访问可言`);
  }
  // 自研 bet.settled 确实发生在玩家请求里,但三方同名事件没有访问 ——
  // 标了会造出「一半的注有访问、一半没有」,比统一没有更容易误导。有意不标。
  assert.equal(isVisitScoped('bet.settled'), false,
    'bet.settled 被标了 —— 三方的注拿不到访问,标它会产出一半一半的数据(PRD 有意排除)');
});

test('落库以**注册表**为准,不以调用方为准', () => {
  const src = code(read('src/lib/analyticsEvents.ts'));
  assert.match(src, /isVisitScoped\(type\)\s*\?\s*\(visitId \?\? null\)\s*:\s*null/,
    '判定不在 insert 这一处 —— 放给调用点决定,迟早有人给后台事件编一个访问 ID');
  assert.match(src, /visitId: visit/, 'visitId 没落进 create');
});

test('访问标识的形状判定:认得出真值,认不出的当没有(不报错)', () => {
  assert.equal(isValidVisitId(newVisitorId()), true, '自己生成的串自己都不认 —— 生成与校验漂了');
  assert.equal(isValidVisitId(undefined), false);
  assert.equal(isValidVisitId(''), false);
  assert.equal(isValidVisitId('abc'), false);
  assert.equal(isValidVisitId('X'.repeat(32)), false, '非十六进制被放行 —— cookie 是客户端可改的,等于让人往事件行里写任意串');
  assert.equal(isValidVisitId('a'.repeat(31)), false);
  assert.equal(isValidVisitId('a'.repeat(33)), false);
});

test('**访问 cookie 是会话级的** —— 带上 maxAge 它就不再是「一次访问」', () => {
  const src = code(read('src/middleware.ts'));
  const at = src.indexOf(`res.cookies.set(VISIT_COOKIE`);
  assert.ok(at > 0, '守卫扫错了:middleware 里没找到种访问 cookie 的地方');
  const block = src.slice(at, src.indexOf('}', src.indexOf('{', at)) + 1);

  assert.doesNotMatch(block, /maxAge/,
    '访问 cookie 设了 maxAge —— 它就变成了「固定时长的窗口」而不是「一次浏览器会话」,'
    + '关掉浏览器再开会被算成同一次访问');
  assert.match(block, /httpOnly: true/,
    '访问 cookie 不是 httpOnly —— 玩家端 JS 没有任何用途读它,读得到只是白多一个 XSS 面');
  // **只在缺失时种**:每次续期会让「一次访问」变成滑动窗口,那就不是一次访问了。
  const guard = src.slice(Math.max(0, at - 200), at);
  assert.match(guard, /if \(!req\.cookies\.get\(VISIT_COOKIE\)\?\.value\)/,
    '没有「只在缺失时种」的闸 —— 每个请求都重种的话,访问 ID 每次都变,聚合出来全是一次一访问');
});

test('两个匿名标识不许撞名(一个是「谁」,一个是「哪一次访问」)', () => {
  assert.notEqual(VISIT_COOKIE, VISITOR_COOKIE, '访问标识与匿名访客标识用了同一个 cookie 名 —— 互相覆盖');
});

test('**七个 emit 点都真的把访问标识传进去了**(纯函数守卫不覆盖接线,纪律 ②⁗)', () => {
  const routes = [
    'src/app/api/track/route.ts',            // page.viewed + session.heartbeat
    'src/app/api/auth/login/route.ts',
    'src/app/api/auth/logout/route.ts',
    'src/app/api/auth/register/route.ts',
    'src/app/api/wallet/deposit/route.ts',   // 加密 + mock 法币 + sgpay 三处
    'src/app/api/wallet/withdraw/route.ts',
  ];
  let wired = 0;
  for (const f of routes) {
    const src = code(read(f));
    assert.match(src, /from '@\/lib\/visit'/, `${f} 没引访问标识读取器`);
    const hits = src.match(/visitId: currentVisitId\(\)/g) ?? [];
    assert.ok(hits.length > 0, `${f} 引了但没用 —— 该路由的事件会永远没有访问标识,且零报错`);
    wired += hits.length;
  }
  // 前置断言:track 两型 ×2、deposit 三处(加密 / mock 法币 / sgpay,2026-09-02 加),共 9 处。
  assert.equal(wired, 9, `接线数是 ${wired},预期 9 —— 少了的那个路由会静默丢访问维度`);
});

test('存量行与异步事件的 null 是**设计**,schema 里要写明白', () => {
  const schema = read('prisma/schema.prisma');
  // **切到行首的 `}`,不是第一个 `}`** —— `@default("{}")` 里就有一个,
  // 按第一个切的话切片停在 payload 那行,`visitId` 根本不在扫描面里
  // (2026-08-04 实测:守卫第一版就这么写的,红在自己的解析上 —— 前置断言的价值)。
  const from = schema.indexOf('model AnalyticsEvent');
  const seg = schema.slice(from, from + schema.slice(from).indexOf('\n}'));
  assert.match(seg, /visitId\s+String\?/, 'visitId 列没了');
  assert.match(seg, /@@index\(\[tenantId, visitId\]\)/, '缺索引 —— 按访问聚合会全表扫');
  assert.match(seg, /不回填|不属于任何一次访问/,
    'null 的两种含义没写在列注释里 —— 下一个人看到大片 null 会以为是缺陷,然后去「修」它');
});
