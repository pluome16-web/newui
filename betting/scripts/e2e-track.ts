// 行为埋点接口 `/api/track` 端到端(HTTP 层)。betting_test 专用。
//
// 前置:另起一个指向 betting_test 的实例;运行:
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 npx tsx scripts/e2e-track.ts
//
// 为什么必须走 HTTP:这是**全站唯一一个由浏览器直接写事件表**的口子。
// 纯函数测试能钉住路径归一化,钉不住「匿名到底进不进得来」「租户是不是真的
// 从会话取的」—— 而这两条错了,一个是无鉴权写库面,一个是跨租户串数据。
//
// 会话程序化签发(与玩家页验收同一手法):按 session.ts 的口径插一行 Session,
// token 的 sha256 入库,token 当 cookie 用,全程不涉及密码。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { createChallenge, CAPTCHA_COOKIE } from '../src/lib/captcha';
import { fixtureTenant, fixtureUser } from './e2eFixture';
import { postWithHost, uniqueHost } from './e2eHostRequest';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const COOKIE = 'bs_session';
// 注册用例要建一个真用户。名字固定 + 每轮开头清理,保证可反复跑
// (随机名跑一次留一个,几十轮之后种子库里全是垃圾账号)。
const newbie = 'e2e_track_newbie';
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * 轮询等一个**后置埋点**落库。
 *
 * 为什么需要它:注册/登出的埋点是 fire-and-forget(不 await、`.catch` 吞)——
 * 这是**有意的**,埋点绝不能挡住登录登出。代价是 HTTP 响应返回时那行还没写进去,
 * 「发完请求立刻数事件」是在和竞态赛跑(实测:注册那条时快时慢地过,登出那条稳定为 0)。
 *
 * 不用固定 sleep:sleep 短了偶发红、长了白等,而且一旦真的漏发了,固定 sleep 也要等满。
 * 轮询是「有就立刻走,没有才等满」。
 */
async function waitFor<T>(what: string, fn: () => Promise<T | null>, ms = 3000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`等了 ${ms}ms 仍然没有${what} —— 多半是真的没发`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

// ── 注册那一段要让「Host → 租户」成立,靠**本次运行独有的域名**,而不是改绑 `localhost` ──
//
// `/api/track` 的租户来自**会话**,而注册来自**请求 Host**(`resolveTenant`:先查 TenantDomain,
// 查不到回落 DEFAULT_TENANT_SLUG)。所以注册那一段必须让 Host 对上夹具租户。
//
// **为什么不再改绑 `localhost`(2026-09-21,战役「风控与审计整改」TTR)**:被测服务是**另一个进程**,
// 它的租户缓存(`tenantCache` → `versionedCache`:版本号 2 秒读一次、快照 10 秒 TTL)不会因为
// 本进程的一次写而立刻失效。整轮回归里这一步之前的好几步都请求过 `localhost:<端口>`,服务端早已
// 把 `localhost → 种子租户`(或回落租户)缓存住;改绑之后的头 2 秒里注册仍被解析到旧租户 ——
// **注册返回 200、用户却落在别的租户**。表现是整轮里偶发红、单独在全新服务上必绿,所以不是产品缺陷
//(缓存 2 秒 / 10 秒失效是设计内的),是**测试载体把「服务端缓存什么时候看到我的写」按成了 0**。
//
// 修法是让这个问题**不可能发生**,而不是 sleep 碰运气:绑一个此前**没有任何人请求过**的域名,
// 服务端缓存里既没有它的旧值、也没有负结果,第一次请求就走库、命中新绑定。
const TRACK_HOST_PREFIX = 'e2e-track-';

async function post(body: unknown, token?: string) {
  const r = await fetch(`${BASE}/api/track`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Cookie: `${COOKIE}=${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) as { ok?: boolean; data?: { ok?: boolean; reason?: string } } | null };
}

async function main() {
  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const tenant = await fixtureTenant();
  const alice = await fixtureUser('alice');

  // 上一轮若在中途崩掉(被杀、断电),它绑的独有域名没机会删 —— 开头先清一次(只清本脚本前缀 + 本租户,不碰任何别人的绑定)。
  await prisma.tenantDomain.deleteMany({ where: { tenantId: tenant.id, host: { startsWith: TRACK_HOST_PREFIX } } });

  // 上一轮若在中途崩掉,残留账号会让本轮注册撞 409 —— 开头先清一次。
  const leftover = await prisma.user.findFirst({ where: { tenantId: tenant.id, username: newbie }, select: { id: true } });
  if (leftover) {
    const evIds = (await prisma.analyticsEvent.findMany({ where: { userId: leftover.id }, select: { id: true } })).map((e) => e.id);
    await prisma.eventDispatch.deleteMany({ where: { eventId: { in: evIds } } });
    await prisma.analyticsEvent.deleteMany({ where: { userId: leftover.id } });
    await prisma.session.deleteMany({ where: { userId: leftover.id } });
    await prisma.user.delete({ where: { id: leftover.id } }).catch(() => {});
  }

  const token = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { userId: alice.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  const since = new Date();
  // 注册那一段绑的独有域名;声明在 try 外面,`finally` 才够得着(绑之前就红了则为 null)。
  let boundHost: string | null = null;

  try {
    // ① 匿名一律拒 —— 这条红了 = 对外开了个无鉴权写库面
    const anon = await post({ type: 'page.viewed', path: '/vip' });
    assert.equal(anon.status, 401, `匿名应 401,实际 ${anon.status}`);
    ok('匿名请求被拒(401)');

    // ② 白名单外的 type 一律拒 —— 放开就能从浏览器伪造资金类事件
    const bad = await post({ type: 'bonus.granted', path: '/vip' }, token);
    assert.equal(bad.status, 400, `非白名单 type 应 400,实际 ${bad.status}`);
    const beforeFake = await prisma.analyticsEvent.count({ where: { tenantId: tenant.id, type: 'bonus.granted', occurredAt: { gte: since } } });
    assert.equal(beforeFake, 0, '伪造的资金类事件竟然落库了');
    ok('白名单外 type 被拒且零落库');

    // ③ 正常上报 + **query 被剥离**(PII 不进事件表)
    const r3 = await post({ type: 'page.viewed', path: '/games/dice?token=SECRET&ref=INVITE' }, token);
    assert.equal(r3.status, 200, `正常上报应 200,实际 ${r3.status}`);
    const pv = await prisma.analyticsEvent.findFirst({
      where: { tenantId: tenant.id, userId: alice.id, type: 'page.viewed', occurredAt: { gte: since } },
      orderBy: { occurredAt: 'desc' },
    });
    const path = (pv?.payload as { path?: string } | null)?.path;
    assert.equal(path, '/games/:game', `路径应模板化,实际 ${path}`);
    assert.ok(!JSON.stringify(pv?.payload).includes('SECRET'), 'query 里的敏感值进了事件表');
    ok('路径模板化落库,query 与其中的值都没进表');

    // ④ 租户来自会话,而不是请求体
    assert.equal(pv?.tenantId, tenant.id);
    const spoof = await post({ type: 'page.viewed', path: '/vip', tenantId: 'other-tenant' } as unknown, token);
    assert.equal(spoof.status, 400, 'body 带未知字段应被 .strict() 拒掉');
    ok('租户只认会话;请求体带 tenantId 直接被拒');

    // ⑤ 白名单外路径:200 但不落库(对玩家不是错误,但也不降级成 /other)
    const r5 = await post({ type: 'page.viewed', path: '/admin/users' }, token);
    assert.equal(r5.status, 200);
    assert.equal(r5.json?.data?.ok, false, '白名单外应返回 ok:false');
    const admin = await prisma.analyticsEvent.count({
      where: { tenantId: tenant.id, type: 'page.viewed', occurredAt: { gte: since }, payload: { path: ['path'], equals: '/admin/users' } },
    });
    assert.equal(admin, 0, '白名单外路径竟然落库了');
    ok('白名单外路径不落库,也不降级成杂项桶');

    // ⑥ 心跳:落库 **且带时间闸**。
    //   闸按固定时间窗去重,所以这条断言天然依赖"当前窗口有没有被用掉" ——
    //   先清掉本用户的窗口行,把它变成确定性用例(第一次实测就是被自己的探测
    //   撞红的:12 次手工心跳吃掉了窗口,E2E 随后报「应落 1 行实际 0」)。
    // **先等到一个新窗口的开头再开始**(2026-08-03 补,实测被撞红)。
    //
    // 心跳闸用的是**挂钟对齐的固定窗**(`floor(now / 5min) * 5min`)—— 这是产品的正确设计:
    // 它让「心跳数 × 间隔」天然被真实时间钉住。但它也意味着:下面这段「发 1 次 + 再刷 5 次,
    // 断言只落 1 行」的用例,**只要跨过窗口边界就必然失败** —— 后面几次落进新窗、被放行。
    // 于是这条用例的成败取决于**它恰好在 5 分钟里的哪一秒跑**,与代码无关。
    //
    // 这与 `change-discipline.md` 里记着的那条同型:夹具从 `Date.now()` 派生出
    // **两个以上互相有约束的时刻**时,要问一句「边界上还成立吗」——不成立就别让它随时钟漂。
    const HB_WINDOW_MS = 5 * 60_000;
    const leftInWindow = HB_WINDOW_MS - (Date.now() % HB_WINDOW_MS);
    if (leftInWindow < 20_000) {
      // 剩不到 20 秒就等到下一个窗口开头 —— 整段用例因此总是跑在窗口的前段。
      await new Promise((r) => setTimeout(r, leftInWindow + 500));
    }
    await prisma.rateWindow.deleteMany({ where: { key: `track:hb:${alice.id}` } });
    const r6 = await post({ type: 'session.heartbeat' }, token);
    assert.equal(r6.status, 200);
    const hb = await prisma.analyticsEvent.count({ where: { tenantId: tenant.id, userId: alice.id, type: 'session.heartbeat', occurredAt: { gte: since } } });
    assert.equal(hb, 1, `心跳应落 1 行,实际 ${hb}`);
    ok('心跳落库');

    // ⑦ **同一窗口内再刷不落库** —— 在线时长 = 心跳数 × 间隔,没有这道闸的话
    //    玩家连发 12 次就是「在线 60 分钟」而实际 2 秒(批 3 自审查实测)。
    const winBefore = Math.floor(Date.now() / HB_WINDOW_MS);
    for (let i = 0; i < 5; i++) await post({ type: 'session.heartbeat' }, token);
    // **自检:整段必须落在同一个心跳窗里**。跨窗时下面那条断言必然失败,
    // 而它的文案说的是「在线时长可被玩家自己灌」—— 那会把排查方向直接指向产品代码。
    // 先在这里把真正的原因说出来(纪律:自检的价值是让失败自己说出根因)。
    assert.equal(Math.floor(Date.now() / HB_WINDOW_MS), winBefore,
      '这一段跨过了心跳窗边界 —— 是夹具的时序问题,不是产品缺陷;重跑即可');
    const hb2 = await prisma.analyticsEvent.count({ where: { tenantId: tenant.id, userId: alice.id, type: 'session.heartbeat', occurredAt: { gte: since } } });
    assert.equal(hb2, 1, `同窗口再刷 5 次仍应只有 1 行,实际 ${hb2} —— 在线时长可被玩家自己灌`
      + `(若恰好为 2,先看这一段是不是跨了心跳窗边界:窗口剩余 ${Math.round((5*60_000 - Date.now() % (5*60_000))/1000)} 秒)`);
    ok('心跳时间闸生效:同窗口重复上报不落库');

    // ⑧ 注册埋点(2026-08-02 小补)。**漏斗的起点** —— 此前注册路由零埋点零审计,
    //    于是注册转化率、新手留存这类问题连分母都没有。
    //    走真 HTTP 是必须的:验证码消费、会话签发、referredById 解析都在路由里,
    //    直调服务层测不到"注册这条路走完之后到底有没有那条事件"。
    //    **注册是全脚本唯一依赖 Host 的请求**(上面 ①–⑦ 与下面 ⑨ 的租户都来自会话)。
    //    Host 用本次运行独有的域名(见文件上方 `TRACK_HOST_PREFIX` 那段);用例结束删掉。
    boundHost = uniqueHost(TRACK_HOST_PREFIX);
    await prisma.tenantDomain.create({ data: { host: boundHost, tenantId: tenant.id } });
    await prisma.rateWindow.deleteMany({ where: { key: { startsWith: 'register:' } } });
    const cap = await createChallenge();
    const rr = await postWithHost(
      BASE, boundHost,
      '/api/auth/register',
      { 'Content-Type': 'application/json', Cookie: `${CAPTCHA_COOKIE}=${cap.id}` },
      JSON.stringify({ username: newbie, password: 'e2e-passw0rd', confirmPassword: 'e2e-passw0rd', captcha: cap.code }),
    );
    // 失败时把服务端给的原因带出来 —— 只报「400 !== 200」的话,排查方向从一开始就是瞎的
    // (register 路由有 5 条不同的 400/409 出口:zod / 验证码 / 重名 / 限流 / 租户解析)。
    assert.equal(rr.status, 200, `注册应 200,实际 ${rr.status};服务端说:${rr.text}`);
    // 上面绑了 Host,所以新用户必须落在这个租户 —— 顺带钉住「注册的租户来自 Host」。
    const created = await prisma.user.findFirst({ where: { tenantId: tenant.id, username: newbie } });
    assert.ok(created, '注册返回 200 但没落到 Host 对应的租户');
    const reg = await waitFor('注册埋点(user.registered)', () => prisma.analyticsEvent.findFirst({
      where: { tenantId: tenant.id, userId: created!.id, type: 'user.registered' },
    }));
    assert.deepEqual(reg.payload, { referred: false }, `注册事件 payload 走形:${JSON.stringify(reg.payload)}`);
    ok('注册落一条 user.registered,且只带布尔不带邀请码原文');

    // ⑨ 登出埋点。**顺序敏感**:路由必须先取人再销毁会话 —— 反了就永远拿不到是谁,
    //    表现是"登出事件恒为 0"而接口一直返回成功。放在最后跑,因为它会作废 token。
    const lo = await fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: { Cookie: `${COOKIE}=${token}` } });
    assert.equal(lo.status, 200, `登出应 200,实际 ${lo.status}`);
    await waitFor('登出埋点(user.logout)—— 等满仍没有,多半是路由先销毁会话再取人',
      () => prisma.analyticsEvent.findFirst({
        where: { tenantId: tenant.id, userId: alice.id, type: 'user.logout', occurredAt: { gte: since } },
      }));
    const out = await prisma.analyticsEvent.count({
      where: { tenantId: tenant.id, userId: alice.id, type: 'user.logout', occurredAt: { gte: since } },
    });
    assert.equal(out, 1, `登出应恰好 1 行,实际 ${out}`);
    ok('登出落一条 user.logout(取人在销毁会话之前)');

    console.log(`\n✅ /api/track E2E 通过(${passed} 项)`);
  } finally {
    const nb = await prisma.user.findFirst({ where: { tenantId: tenant.id, username: newbie }, select: { id: true } });
    if (nb) {
      await prisma.analyticsEvent.deleteMany({ where: { userId: nb.id } });
      await prisma.session.deleteMany({ where: { userId: nb.id } });
      await prisma.riskFlag.deleteMany({ where: { userId: nb.id } }).catch(() => {});
      await prisma.user.delete({ where: { id: nb.id } }).catch(() => {});
    }
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: tenant.id, userId: alice.id, type: 'user.logout', occurredAt: { gte: since } } });
    await prisma.captchaChallenge.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() + 10 * 60_000) } } });
    // 只删**自己那一条**独有域名。此前这里是 `deleteMany({ host: 'localhost' })` —— 会把种子租户
    // 的 `localhost` 绑定一并删掉,而别的脚本 / 别人起的实例在用它。
    if (boundHost) await prisma.tenantDomain.deleteMany({ where: { tenantId: tenant.id, host: boundHost } });
    await prisma.session.deleteMany({ where: { tokenHash: sha256(token) } });
    await prisma.rateWindow.deleteMany({ where: { key: `track:hb:${alice.id}` } });
    await prisma.analyticsEvent.deleteMany({
      where: { tenantId: tenant.id, userId: alice.id, type: { in: ['page.viewed', 'session.heartbeat'] }, occurredAt: { gte: since } },
    });
  }
}

main().catch((e) => { console.error('✗', e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
