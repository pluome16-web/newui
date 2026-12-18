// 获客来源采集端到端(HTTP 层)。betting_test 专用。
//
// 前置:另起一个指向 betting_test 的实例;运行:
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 npx tsx scripts/e2e-acquisition.ts
//
// **为什么必须走 HTTP**:这条链路有三段跑在三个不同的地方 ——
// middleware(edge,判定 + 种 cookie)→ 玩家端 beacon → 写入路由(node,落库)。
// 服务层测试把中间那两跳全跳过了,而这批最容易翻车的正是那两跳:
// cookie 的编解码、重定向后来源还在不在、租户到底按什么解析出来的。
//
// 与 middleware 单测的分工:那份钉「判定与 cookie 的形状」,这份钉「整条链路真的通」。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { createChallenge, CAPTCHA_COOKIE } from '../src/lib/captcha';
import { ACQ_DROP_KEYS, pruneAcquisitionTouches, readAcqDrop, recordTouch } from '../src/lib/acquisition';
import { MAX_TOUCHES_PER_VISITOR, PENDING_COOKIE, TOUCH_RETENTION_DAYS, VISITOR_COOKIE } from '../src/lib/acquisitionSpec';
import { fixtureTenant } from './e2eFixture';
import { postWithHost, uniqueHost } from './e2eHostRequest';
import { assertTestDb } from './assertTestDb';
import { runE2E, onCleanup, trackTenant, purgeUsers } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';

// ── 依赖 Host 的请求(`/api/acq` 与三处 `/api/auth/register`)用**本次运行独有的域名**,不改绑 `localhost` ──
//
// 这两个接口都按**请求 Host** 定租户(`resolveTenant`:先查 TenantDomain,查不到回落 DEFAULT_TENANT_SLUG)。
// 旧写法把 `localhost`(种子库里绑着种子租户)改绑到夹具租户后立刻发请求,而被测服务是另一个进程,
// 它的租户缓存(版本号 2 秒 / 快照 10 秒)不会因这次写而失效 —— 头几秒里请求仍落在旧租户,
// 表现是整轮回归里偶发红、单独跑必绿。原理与修法见 `scripts/e2eHostRequest.ts` 文件头(与 e2e-track 同一处竞速)。
// 靠会话 / 靠 URL 页面的请求(`visit` 的页面 GET)不依赖 Host 定租户,保持原样 —— 尤其 ⑤ 的站内跳转判定
// 拿 `referer` 对的就是默认 Host,换了会把「站内」判成「外部」。
const ACQ_HOST_PREFIX = 'e2e-acq-';
const ACQ_HOST = uniqueHost(ACQ_HOST_PREFIX);
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

/** 一个极简 cookie 罐,模拟浏览器:middleware 种什么、下次就带什么。 */
class Jar {
  private m = new Map<string, string>();
  absorb(res: Response) { this.absorbRaw(res.headers.getSetCookie()); }
  /** 吸收一组 Set-Cookie 原文(`fetch` 的 Response 与 `node:http` 的响应共用这一个口径)。 */
  absorbRaw(setCookies: string[]) {
    for (const raw of setCookies) {
      const [pair] = raw.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      const value = pair.slice(i + 1);
      if (/Max-Age=0\b/i.test(raw) || value === '') this.m.delete(name);
      else this.m.set(name, value);
    }
  }
  get header() { return [...this.m].map(([k, v]) => `${k}=${v}`).join('; '); }
  get(name: string) { return this.m.get(name); }
  clear() { this.m.clear(); }
}

/** 「打开一个页面」:发请求 + 吸收 cookie。**不自动跟随重定向** —— 重定向本身是被测对象。 */
async function visit(jar: Jar, path: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE}${path}`, {
    redirect: 'manual',
    headers: { ...(jar.header ? { Cookie: jar.header } : {}), ...headers },
  });
  jar.absorb(res);
  return res;
}

/** 玩家端 beacon 那一发。
 *
 * **必须带上一个客户端 IP 头**(2026-08-31 补):`ipRateLimit` 在取不到 IP 时
 * **按设计跳过这道闸**(见 `rateLimit.ts` 与 `authHardening.test.ts` 的说明 ——
 * 回落成共享桶会变成"全站每 5 分钟只允许 10 次登录"那种自伤式全局锁)。
 * 而本地 fetch 不经反代、既没有 XFF 也没有 `x-real-ip`,于是每访客上限根本不参与,
 * 下面那条"清 cookie 换访客也绕不过上限"的断言就永远拦不到东西。
 * 带上 `x-real-ip` 是**如实模拟真实客户端**(生产上反代必然给得出 IP),
 * 不是为了让断言通过而放水。 */
const E2E_CLIENT_IP = '198.51.100.42'; // RFC 5737 文档段,不会撞真实流量
async function beacon(jar: Jar) {
  const res = await postWithHost(BASE, ACQ_HOST, '/api/acq', { Cookie: jar.header, 'x-real-ip': E2E_CLIENT_IP }, '');
  jar.absorbRaw(res.setCookies);
  let body: { data?: { ok?: boolean; result?: string; reason?: string } } | null = null;
  try { body = JSON.parse(res.text); } catch { /* 非 JSON:落到下面的空对象,断言会点名 */ }
  return { status: res.status, ...(body?.data ?? {}) };
}

/** 注册(按 Host 定租户,所以走独有域名)。返回 `{ status, text }`。 */
const register = (headers: Record<string, string>, body: unknown) =>
  postWithHost(BASE, ACQ_HOST, '/api/auth/register', { 'Content-Type': 'application/json', ...headers }, JSON.stringify(body));

const touchesOf = (tenantId: string, visitorId: string) =>
  prisma.acquisitionTouch.findMany({ where: { tenantId, visitorId }, orderBy: { createdAt: 'asc' } });

async function main() {

  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const tenant = await fixtureTenant();

  // 本脚本在**共享夹具租户**里造的东西 —— 开头 / 跑完 / 异常出口**三处共用这一份口径**。
  // 此前只在开头清:自己反复跑是干净的,留下的那几个 ACTIVE 玩家却会顶进**别人**的
  // 人群断言(`e2e-profile` 那次四条连红就是这么来的,而本脚本自己全绿)。
  const resetOwnRows = async () => {
    await prisma.rateWindow.deleteMany({ where: { key: { startsWith: 'acq:' } } });
    await prisma.acquisitionTouch.deleteMany({ where: { visitorId: { startsWith: 'e2e_' } } });
    await purgeUsers((await prisma.user.findMany({
      where: { tenantId: tenant.id, username: { startsWith: 'e2e_acq_' } }, select: { id: true },
    })).map((u) => u.id));
    // 只删**自己这一条**独有域名(带租户)。此前是 `deleteMany({ host: 'localhost' })` ——
    // 会把种子租户的 `localhost` 绑定一并删掉,而别的脚本 / 别人起的实例在用它。
    await prisma.tenantDomain.deleteMany({ where: { tenantId: tenant.id, host: ACQ_HOST } });
  };
  // 上一轮若在中途崩掉(被杀、断电),它绑的独有域名没机会删 —— 开头先清一次
  //(只清本脚本前缀 + 本租户,不碰任何别人的绑定;收尾只删自己这一条,见 `resetOwnRows`)。
  await prisma.tenantDomain.deleteMany({ where: { tenantId: tenant.id, host: { startsWith: ACQ_HOST_PREFIX } } });
  // 反复跑要能从干净状态开始:限流是**持久**的(RateWindow),上一轮打满了这一轮全被挡。
  await resetOwnRows();
  onCleanup('获客 E2E 在共享夹具租户里造的行', resetOwnRows);

  // 把本次运行独有的域名绑到夹具租户 —— 写入路由与注册都按 Host 解析租户(与 e2e-track 同一手法)。
  // 先登记清理、后绑定:绑定之后的任何异常出口都会走 `resetOwnRows` 删掉它。
  await prisma.tenantDomain.create({ data: { host: ACQ_HOST, tenantId: tenant.id } });

  console.log('① 带 UTM 进站 → 一行,字段齐全');
  const jar = new Jar();
  await visit(jar, '/?utm_source=tg&utm_medium=post&utm_campaign=aug&utm_term=k&utm_content=c');
  const visitorId = jar.get(VISITOR_COOKIE);
  assert.ok(visitorId, '没有种匿名标识');
  assert.ok(jar.get(PENDING_COOKIE), 'middleware 没有把来源传下来');
  assert.equal((await beacon(jar)).result, 'created');
  {
    const rows = await touchesOf(tenant.id, visitorId);
    // 这是全脚本第一处依赖 Host 的断言:0 行 = 写入落在了别的租户(Host 没解析到夹具租户),不是采集逻辑坏了。
    assert.equal(rows.length, 1, `夹具租户里应有 1 行来源,实际 ${rows.length} —— 多半是 Host(${ACQ_HOST})没解析到夹具租户(服务端租户缓存),先查这个`);
    const r = rows[0];
    assert.equal(r.utmSource, 'tg'); assert.equal(r.utmMedium, 'post');
    assert.equal(r.utmCampaign, 'aug'); assert.equal(r.utmTerm, 'k'); assert.equal(r.utmContent, 'c');
    assert.equal(r.landingPath, '/');
    ok('五件套 + 落地路径都对');
  }
  // 一次性 cookie 必须被消费掉,否则 60 秒内每次导航都会重跑一遍写入路径、白吃限流额度
  assert.equal(jar.get(PENDING_COOKIE), undefined, '写入后短命 cookie 没被清掉');
  ok('短命 cookie 用完即清');

  console.log('② 直接访问 → 零行(last non-direct)');
  {
    const before = (await touchesOf(tenant.id, visitorId)).length;
    await visit(jar, '/games');
    const b = await beacon(jar);
    assert.equal(b.ok, false); assert.equal(b.reason, 'no-pending');
    assert.equal((await touchesOf(tenant.id, visitorId)).length, before, '直接访问被记成了一次来源');
    ok('直接访问不记行,且写入路由零数据库写');
  }

  console.log('③ 30 分钟内同一来源去重 / 换来源记新行');
  {
    await visit(jar, '/?utm_source=tg&utm_medium=post&utm_campaign=aug&utm_term=k&utm_content=c');
    assert.equal((await beacon(jar)).result, 'duplicate', '同一来源刷新被记成了新触达');
    assert.equal((await touchesOf(tenant.id, visitorId)).length, 1);
    await visit(jar, '/?utm_source=fb');
    assert.equal((await beacon(jar)).result, 'created', '换了来源却被去重误伤');
    assert.equal((await touchesOf(tenant.id, visitorId)).length, 2);
    ok('刷新只算一次;换来源算新触达');
  }

  console.log('④ **重定向之后来源不丢**(短命 cookie 存在的唯一理由)');
  {
    const j2 = new Jar();
    const res = await visit(j2, '/wallet/deposit?utm_source=redir_ad&utm_campaign=landing');
    assert.ok(res.status >= 300 && res.status < 400, `期望重定向,拿到 ${res.status} —— 用例失去意义,换一个会跳转的地址`);
    const loc = res.headers.get('location')!;
    assert.ok(!loc.includes('utm_source'), `重定向目标仍带着 UTM(${loc}),这条用例就证明不了什么了`);
    assert.ok(j2.get(PENDING_COOKIE), '重定向响应上没有来源 cookie —— 广告落地页的来源会全丢');
    await visit(j2, new URL(loc, BASE).pathname); // 跟随跳转,此时 URL 上已经没有 UTM 了
    assert.equal((await beacon(j2)).result, 'created');
    const r = (await touchesOf(tenant.id, j2.get(VISITOR_COOKIE)!))[0];
    assert.equal(r.utmSource, 'redir_ad');
    assert.equal(r.landingPath, '/wallet/deposit', '记的应该是重定向前那个落地页');
    ok('经一次重定向仍记到原始来源');
  }

  console.log('⑤ 后台路径 / 站内导航不记');
  {
    const j3 = new Jar();
    await visit(j3, '/admin/users?utm_source=tg');
    assert.equal(j3.get(VISITOR_COOKIE), undefined, '后台访问也种了标识');
    assert.equal(j3.get(PENDING_COOKIE), undefined, '后台访问被记成了获客');
    const j4 = new Jar();
    await visit(j4, '/games', { referer: `${BASE}/` });
    assert.equal(j4.get(PENDING_COOKIE), undefined, '站内跳转被当成了外部来源');
    ok('后台与站内导航都不记');
  }

  console.log('⑥ 注册物化的是**最后一次**,且推广归属不受影响');
  {
    const uname = 'e2e_acq_last';
    const cap = await createChallenge();
    const jr = new Jar();
    await visit(jr, '/?utm_source=first_touch'); await beacon(jr);
    await visit(jr, '/?utm_source=last_touch&utm_campaign=final'); await beacon(jr);
    const res = await register(
      { Cookie: `${jr.header}; ${CAPTCHA_COOKIE}=${cap.id}` },
      { username: uname, password: 'Passw0rd!x', confirmPassword: 'Passw0rd!x', captcha: cap.code },
    );
    assert.equal(res.status, 200, `注册失败:${res.text}`);
    const u = (await prisma.user.findFirst({ where: { tenantId: tenant.id, username: uname } }))!;
    assert.equal(u.acqSource, 'last_touch', '物化的不是最后一次');
    assert.equal(u.acqCampaign, 'final');
    assert.ok(u.acqAt, '没有记下来源时间');
    ok('last-touch 物化正确');

    // 注册之后再带 UTM 来 —— 获客归属是「注册前最后一次」,注册后的访问不该改它
    await visit(jr, '/?utm_source=after_signup'); await beacon(jr);
    const again = (await prisma.user.findUnique({ where: { id: u.id } }))!;
    assert.equal(again.acqSource, 'last_touch', '注册后的访问改写了获客归属');
    ok('注册后不再更新');
  }

  console.log('⑦ 没有来源的人注册 → 字段为空(**空 ≠「直接」**)');
  {
    const uname = 'e2e_acq_direct';
    const cap = await createChallenge();
    const jd = new Jar();
    await visit(jd, '/'); // 直接访问,只拿到匿名标识
    const res = await register(
      { Cookie: `${jd.header}; ${CAPTCHA_COOKIE}=${cap.id}` },
      { username: uname, password: 'Passw0rd!x', confirmPassword: 'Passw0rd!x', captcha: cap.code },
    );
    assert.equal(res.status, 200, `注册失败:${res.text}`);
    const u = (await prisma.user.findFirst({ where: { tenantId: tenant.id, username: uname } }))!;
    assert.equal(u.acqSource, null); assert.equal(u.acqCampaign, null); assert.equal(u.acqAt, null);
    assert.notEqual(u.acqSource, 'direct', '把「没采到」写成了「直接」——报表就再也分不开这两件事');
    ok('直接来的人来源字段是空,不是「direct」字样');
  }

  console.log('⑧ 跨租户隔离:A 的 touch 不会被 B 的注册取走');
  {
    const other = await prisma.tenant.create({
      data: { slug: `e2e-acq-${Date.now()}`, name: 'E2E 获客隔离', status: 'ACTIVE' },
    });
    trackTenant(other.id);
    const shared = `e2e_shared_${Date.now()}`;
    await recordTouch({ tenantId: other.id, visitorId: shared, ip: null, touch: {
      utmSource: 'other_tenant', utmMedium: null, utmCampaign: null, utmTerm: null,
      utmContent: null, refCode: null, referrerHost: null, landingPath: '/',
    } });
    const uname = 'e2e_acq_iso';
    const cap = await createChallenge();
    const res = await register(
      { Cookie: `${VISITOR_COOKIE}=${shared}; ${CAPTCHA_COOKIE}=${cap.id}` },
      { username: uname, password: 'Passw0rd!x', confirmPassword: 'Passw0rd!x', captcha: cap.code },
    );
    assert.equal(res.status, 200, `注册失败:${res.text}`);
    const u = (await prisma.user.findFirst({ where: { tenantId: tenant.id, username: uname } }))!;
    assert.equal(u.acqSource, null, '把另一个租户的来源取过来了 —— 渠道数据跨品牌串了');
    await prisma.acquisitionTouch.deleteMany({ where: { tenantId: other.id } });
    await prisma.tenant.delete({ where: { id: other.id } });
    ok('同一个浏览器在两个品牌下的来源互不串');
  }

  console.log('⑨ 每访客上限 50:第 51 条进来后仍是 50,且丢的是最老的');
  {
    const v = `e2e_cap_${Date.now()}`;
    for (let i = 0; i < MAX_TOUCHES_PER_VISITOR + 1; i++) {
      await recordTouch({ tenantId: tenant.id, visitorId: v, ip: null, touch: {
        utmSource: `s${i}`, utmMedium: null, utmCampaign: null, utmTerm: null,
        utmContent: null, refCode: null, referrerHost: null, landingPath: '/',
      } });
    }
    const rows = await touchesOf(tenant.id, v);
    assert.equal(rows.length, MAX_TOUCHES_PER_VISITOR, `上限没生效,现在有 ${rows.length} 行`);
    assert.equal(rows.some((r) => r.utmSource === 's0'), false, '丢的不是最老的那条');
    assert.equal(rows.some((r) => r.utmSource === `s${MAX_TOUCHES_PER_VISITOR}`), true, '最新的一条没进来');
    await prisma.acquisitionTouch.deleteMany({ where: { visitorId: v } });
    ok('上限裁剪从最老的开始');
  }

  console.log('⑩ 隐私:表里搜不到 IP / UA / 完整 URL');
  {
    const rows = await prisma.acquisitionTouch.findMany({ take: 200 });
    const blob = JSON.stringify(rows);
    for (const bad of ['127.0.0.1', '::1', 'Mozilla', 'http://', 'https://']) {
      assert.ok(!blob.includes(bad), `touch 表里出现了 ${bad}`);
    }
    ok('只留了域名与路径');
  }

  console.log('⑪ 180 天清理');
  {
    const v = `e2e_old_${Date.now()}`;
    await prisma.acquisitionTouch.create({ data: {
      tenantId: tenant.id, visitorId: v, landingPath: '/', utmSource: 'ancient',
      createdAt: new Date(Date.now() - (TOUCH_RETENTION_DAYS + 1) * 86_400_000),
    } });
    const fresh = await prisma.acquisitionTouch.count();
    const removed = await pruneAcquisitionTouches();
    assert.ok(removed >= 1, '过期行没有被清掉 —— 表会一直涨,且标识与数据寿命错位');
    assert.equal(await prisma.acquisitionTouch.count(), fresh - removed);
    assert.equal(await prisma.acquisitionTouch.count({ where: { visitorId: v } }), 0);
    ok('超保留期的行被清理,未过期的不受影响');
  }

  console.log('⑫ **清 cookie 也刷不爆**:同一 IP 高频写入被挡,且丢弃有计数');
  {
    // 放最后跑:限流桶是按 IP 的持久窗口,打满之后这一分钟内后续写入全被挡。
    const before = await readAcqDrop(ACQ_DROP_KEYS.rateLimited);
    let blocked = 0;
    for (let i = 0; i < 45; i++) {
      const jx = new Jar(); // 每轮换一个全新访客 —— 正是「清 cookie」那个手法
      await visit(jx, `/?utm_source=flood${i}`);
      const b = await beacon(jx);
      if (b.reason === 'rate-limited') blocked++;
    }
    assert.ok(blocked > 0, '造了 45 个新访客一条都没被挡 —— 每访客上限对这个手法完全无效');
    const after = await readAcqDrop(ACQ_DROP_KEYS.rateLimited);
    assert.equal(after - before, blocked, `丢弃计数对不上(挡了 ${blocked} 条,计数只加了 ${after - before})`);
    ok(`挡下 ${blocked} 条,且每一条都有计数`);
  }

  console.log(`\n✅ 获客来源采集 E2E 全绿(${passed} 项)`);
}

runE2E(main, '获客来源采集 E2E');
