// 异地 / 新设备登录提醒 · 服务层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-08-06-login-alert.md`。
//
// ── 这里验的,源码守卫全都证明不了 ────────────────────────────────────────
// 守卫能证明「两条登录路都调了 recordLogin、顺序也对」;只有真跑一遍才能证明
// **跑完之后世界是对的**:
//   ① 冷启动真的不提醒(上线当天全站不发信 —— 这是本批第一风险);
//   ② 换网络不算、换国家算 —— 而这一条**只有真的解析出两个不同国家**才验得了;
//   ③ 降噪闸真的拦得住,而且拦下之后**行照样落**;
//   ④ 邮件的三个条件真的各自生效,少一条就静默跳过而不是报错;
//   ⑤ 清理任务按**各租户自己的**保留期删。
//
// 邮件不连真 SMTP —— 用可替换的发送出口把信收在内存里(与密码找回批同一套口子)。
import { prisma } from '../src/lib/prisma';
import { hashPassword } from '../src/lib/auth';
import { setMailTransport, setMailConfig, type OutgoingMail } from '../src/lib/mailer';
import { recordLogin, listLoginEvents, cleanupLoginEvents } from '../src/lib/loginAlert';
import { lookupCountry } from '../src/lib/geoip';
import { updateTenantConfig } from '../src/lib/tenant';
import { deviceIdentity } from '../src/lib/loginDeviceSpec';
import type { Tenant } from '@prisma/client';
import { fixtureTenant } from './e2eFixture';
import { assertTestDb } from './assertTestDb';
import { runE2E, onCleanup, trackTenant, purgeUsers } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const TAG = 'e2e-loginalert';
const INBOX: OutgoingMail[] = [];

/**
 * 等 fire-and-forget 的发信落定(2026-08-31,与 e2e-password-reset / e2e-account-security 同一个)。
 * 登录提醒也是 `void sendMail(...)`(发信失败不该连累登录本身)。
 * 判据是**静止**而不是"睡够多久":连续 quietMs 没有新邮件才算落定。
 */
async function settle(quietMs = 200, maxMs = 3_000): Promise<void> {
  const t0 = Date.now();
  let seen = INBOX.length;
  let lastChange = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 25));
    if (INBOX.length !== seen) { seen = INBOX.length; lastChange = Date.now(); }
    else if (Date.now() - lastChange >= quietMs) return;
    if (Date.now() - t0 >= maxMs) return;
  }
}

const UA_CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.6613.120 Safari/537.36';
const UA_SAFARI_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

async function mkUser(tenantId: string, suffix: string, extra: Record<string, unknown> = {}) {
  return prisma.user.create({
    data: {
      tenantId, username: `${TAG}-${suffix}-${Date.now()}-${Math.floor(process.hrtime()[1] % 9999)}`,
      displayName: TAG, passwordHash: await hashPassword('Pass12345678'),
      ...extra,
    },
  });
}

/** 某人最近一条登录记录 */
async function lastEvent(userId: string) {
  return prisma.loginEvent.findFirst({ where: { userId }, orderBy: { createdAt: 'desc' } });
}
async function eventCount(userId: string) {
  return prisma.loginEvent.count({ where: { userId } });
}

/**
 * 从 `GeoIpRange` 现查一个真的能解析出国家的 IPv4。
 *
 * **不许写死 IP** —— 测试库的地理数据是历次导入攒下来的,写死的地址在别的机器上
 * 大概率落在段外,于是解析出 null、地理维度整个不参与判定,
 * 而断言「没提醒」会**照样绿** —— 绿的理由与要验的东西完全无关。
 */
async function ipForCountry(country: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ startHex: string }[]>`
    SELECT "startHex" FROM "GeoIpRange" WHERE "family" = 4 AND "country" = ${country} LIMIT 1
  `;
  const hex = rows[0]?.startHex;
  if (!hex) return null;
  const n = parseInt(hex, 16);
  // 段起点 +1,避开边界
  const v = n + 1;
  return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join('.');
}

async function main() {

  // ── ⓪ 地理前置断言 ────────────────────────────────────────────────────
  //
  // **这一段不是热身,是这条 E2E 能不能算数的前提。**
  // 测试库的 `GeoIpRange` 是手工夹具(实测只有 5 行 5 国),而随手编的 IP
  // 几乎必然落在段外 → `lookupCountry` 返回 null → 按 fail-open 地理维度不参与判定
  // → 「换国家要提醒」「换网络不提醒」两组用例**全绿而零覆盖**。
  // 所以先真解析一次:拿不到两个不同的非空国家就**直接失败并说清原因**,
  // 而不是继续往下跑然后报一片绿。
  const countries = await prisma.$queryRaw<{ country: string }[]>`
    SELECT DISTINCT "country" FROM "GeoIpRange" WHERE "family" = 4 ORDER BY "country" LIMIT 2
  `;
  // 前置失败一律**抛**,不 `process.exit`:走 runE2E 的异常出口(先清理再退出码 1)。
  // 这几处今天排在任何清理登记之前,exit 也漏不掉什么;但守卫按「runE2E 用户里不许有 exit」钉,
  // 不按「这一处碰巧在登记之前」钉 —— 后者在有人往前挪一行登记时会静默失效。
  if (countries.length < 2) {
    throw new Error('前置失败:测试库 GeoIpRange 里不足两个国家,地理维度无法验证。\n'
      + '  跑 `npx tsx scripts/geoip-import.ts` 导入数据集,或先跑 npm run seed。');
  }
  const [cA, cB] = [countries[0].country, countries[1].country];
  const ipA = await ipForCountry(cA);
  const ipB = await ipForCountry(cB);
  const rA = await lookupCountry(ipA);
  const rB = await lookupCountry(ipB);
  if (!rA || !rB || rA === rB) {
    throw new Error(`前置失败:两个夹具 IP 解析不出两个不同国家(${ipA}→${rA} / ${ipB}→${rB})。\n`
      + '  地理维度的全部用例都会空转,拒绝在这种状态下报绿。');
  }
  check('⓪ 地理夹具可用:两个 IP 解析出两个不同国家', true, `${ipA}→${rA} · ${ipB}→${rB}`);

  const restore = setMailTransport(async (_cfg, mail) => { INBOX.push(mail); });

  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const tenant0 = await fixtureTenant();
  if (!tenant0) throw new Error('测试库里一个租户都没有,先跑 npm run seed');
  // **跨租户用例必须自建第二个租户,不许借库里碰巧有的那个**(2026-08-26 复评改)。
  // 原写法 `findFirst({ id: { not: X } })` 借的是别的 E2E 留下的租户:借不到就跳过,
  // 而跳过那一支**照样打勾**(`check(..., true)`)—— 于是隔离红线的用例
  // 在清过库的机器上恒绿而实际一次都没跑。与「借六合彩留下的 alice」同一个坑。
  const other = await prisma.tenant.create({ data: { slug: `e2e-la-other-${Date.now()}`, name: '跨租户对照' } });
  trackTenant(other.id);

  // 打开提醒 + 上限 3 条(显式写,不依赖默认值 —— 默认值改了这条 E2E 不该跟着变含义)
  await updateTenantConfig(tenant0.id, (cfg) => {
    cfg.loginAlert = { enabled: true, maxPerDay: 3, knownWindowDays: 90, retentionDays: 180 };
  });
  const T = (await prisma.tenant.findUnique({ where: { id: tenant0.id } }))! as Tenant;
  console.log(`夹具租户 = ${T.slug}`);

  // ⚠️ 本脚本在**共享夹具租户**里建 9 个玩家,而清理**从来没写过** —— 2026-09-12 查到
  // 库里攒了 504 个(56 轮 × 9)。`change-discipline.md` 那条教训写着本脚本「已补开头 +
  // 跑完 + 异常出口三处收尾」,而提交史(`ae9497cc`)显示当时只加了 `displayName: TAG`
  // 这个标记,收尾一处都没写 —— **把一句没验证过的话写进登记,等于给它上了锁**。
  // 现在按那个标记清,并挂在**两条出口**上。
  const purgeOwnPlayers = async () => purgeUsers(
    (await prisma.user.findMany({ where: { tenantId: T.id, displayName: TAG }, select: { id: true } })).map((u) => u.id),
  );
  await purgeOwnPlayers();               // 上一轮中断 / 历史残留留下的
  onCleanup('登录提醒 E2E 在共享夹具租户里建的玩家', purgeOwnPlayers);

  // ── ① 冷启动:老玩家手上这台设备不提醒 ────────────────────────────────
  const u1 = await mkUser(T.id, 'cold');
  // 造一条"上线前就有的"会话 —— 这就是种子的来源
  await prisma.session.create({
    data: {
      userId: u1.id, tokenHash: `${TAG}-s-${Date.now()}`,
      userAgent: UA_CHROME_WIN, ip: ipA,
      expiresAt: new Date(Date.now() + 864e5),
    },
  });
  const r1 = await recordLogin({ tenant: T, userId: u1.id, ip: ipA, userAgent: UA_CHROME_WIN, host: 'demo.local' });
  check('① 老玩家上线后第一次登录:静默建基线,不提醒', r1.kind === 'known' || r1.kind === 'baseline', `kind=${r1.kind}`);
  check('① 冷启动也**落了一行**(没有行的话下次还是冷启动)', (await eventCount(u1.id)) === 1);
  check('① 冷启动那行 notifiedAt 为空', (await lastEvent(u1.id))!.notifiedAt === null);

  // ── ② 同一设备换网络(IP 段变、国家不变)→ 不提醒 ────────────────────
  const ipA2 = await ipForCountry(cA); // 同国另一个地址即可;这里取同段+1,国家必然相同
  const r2 = await recordLogin({ tenant: T, userId: u1.id, ip: ipA2, userAgent: UA_CHROME_WIN, host: 'demo.local' });
  check('② **换网络不算新设备**(IP 段进指纹的话这里会误报)', r2.kind === 'known' && !r2.notified, `kind=${r2.kind}`);

  // ── ③ 浏览器小版本升级 → 不提醒 ──────────────────────────────────────
  const uaBumped = UA_CHROME_WIN.replace('128.0.6613.120', '128.0.6778.86');
  check('③ 小版本升级后指纹不变(否则全站每周被提醒一轮)',
    deviceIdentity(uaBumped).hash === deviceIdentity(UA_CHROME_WIN).hash);
  const r3 = await recordLogin({ tenant: T, userId: u1.id, ip: ipA, userAgent: uaBumped, host: 'demo.local' });
  check('③ 小版本升级不提醒', !r3.notified && r3.kind === 'known');

  // ── ④ 换设备 → 提醒,且只标新设备 ────────────────────────────────────
  const before4 = INBOX.length;
  const notes4 = await prisma.notification.count({ where: { targetUserId: u1.id } });
  const r4 = await recordLogin({ tenant: T, userId: u1.id, ip: ipA, userAgent: UA_SAFARI_IOS, host: 'demo.local' });
  check('④ 换设备要提醒,且**只**标新设备(地点没变)',
    r4.kind === 'alert' && r4.newDevice && !r4.newCountry && r4.notified, JSON.stringify(r4));
  check('④ 站内信真的发出去了',
    (await prisma.notification.count({ where: { targetUserId: u1.id } })) === notes4 + 1);
  await settle();
  check('④ 没配 SMTP 时不发邮件、也不算失败', INBOX.length === before4);

  const ev4 = await lastEvent(u1.id);
  check('④ 落行标记与判定一致,且 notifiedAt 非空',
    ev4!.newDevice && !ev4!.newCountry && ev4!.notifiedAt !== null);
  check('④ **完整 IP 没落库**,只存脱敏', !!ev4!.ipMasked && ev4!.ipMasked!.includes('*') && ev4!.ipMasked !== ipA,
    ev4!.ipMasked ?? '');

  // ── ⑤ 换国家(同设备)→ 提醒,只标新地点 ─────────────────────────────
  const u2 = await mkUser(T.id, 'geo');
  await recordLogin({ tenant: T, userId: u2.id, ip: ipA, userAgent: UA_CHROME_WIN, baselineOnly: true });
  // ── ⑤′ **注册基线那一行要在库里认得出来**(2026-09-19,积木台批 4)────────────
  //
  // `user.login` 的 anti-join 补漏把这张表当源表。基线行不标出来的话,每个新注册玩家
  // 都会被补出一条 `user.login` 事件:①「当日首次登录送」对刚注册的人也发,
  // 而实时路径不发(两条路给出不同结果);② 行为分析里「注册后再登录」那一档变成 100%,
  // 而它正是用来看新玩家回没回来的。**两件事都零报错。**
  //
  // 这一条钉在真库上,是因为「注册那一路写了 `baseline: true`」只有写进去才算数 ——
  // 源码里那个字面量存在、而 Prisma 调用没带上它,两者在 diff 里长得一样。
  {
    const baseRow = await prisma.loginEvent.findFirstOrThrow({ where: { userId: u2.id } });
    check('⑤′ 注册基线那一行标着 baseline —— 否则补漏会把「注册」补成一次「登录」',
      baseRow.baseline === true, JSON.stringify({ baseline: baseRow.baseline }));
  }
  const r5 = await recordLogin({ tenant: T, userId: u2.id, ip: ipB, userAgent: UA_CHROME_WIN, host: 'demo.local' });
  // 反方向同样要钉:**真登录那一行不许被标成基线** —— 标了的话补漏对它视而不见,
  // 而那正是补漏存在的理由(emit 丢了没人补)。两个方向各一条,不合并。
  {
    const realRow = await prisma.loginEvent.findFirstOrThrow({
      where: { userId: u2.id }, orderBy: { createdAt: 'desc' },
    });
    check('⑤″ 真登录那一行不许标成基线 —— 标了的话它丢了事件也补不回来',
      realRow.baseline === false, JSON.stringify({ baseline: realRow.baseline }));
  }
  check('⑤ 换国家要提醒,且**只**标新地点(设备没变)',
    r5.kind === 'alert' && !r5.newDevice && r5.newCountry, JSON.stringify(r5));

  // ── ⑥ 两者都变 → **只发一条**,两个标记都在 ──────────────────────────
  const u3 = await mkUser(T.id, 'both');
  await recordLogin({ tenant: T, userId: u3.id, ip: ipA, userAgent: UA_CHROME_WIN, baselineOnly: true });
  const n6 = await prisma.notification.count({ where: { targetUserId: u3.id } });
  const r6 = await recordLogin({ tenant: T, userId: u3.id, ip: ipB, userAgent: UA_SAFARI_IOS, host: 'demo.local' });
  check('⑥ 设备与地点都变:两个标记都在', r6.newDevice && r6.newCountry);
  check('⑥ **只发一条**,不是两条',
    (await prisma.notification.count({ where: { targetUserId: u3.id } })) === n6 + 1);

  // ── ⑦ 地理解析不出来 → 地点维度不参与,不误报 ────────────────────────
  const u4 = await mkUser(T.id, 'nogeo');
  await recordLogin({ tenant: T, userId: u4.id, ip: ipA, userAgent: UA_CHROME_WIN, baselineOnly: true });
  const r7 = await recordLogin({ tenant: T, userId: u4.id, ip: '10.0.0.7', userAgent: UA_CHROME_WIN, host: 'demo.local' });
  check('⑦ 私网 IP 解析不出国家 → 不误报「新地点」', !r7.newCountry && !r7.notified, JSON.stringify(r7));

  // ── ⑧ 降噪闸:第 4 条不发,但行照落 ──────────────────────────────────
  const u5 = await mkUser(T.id, 'quota');
  await recordLogin({ tenant: T, userId: u5.id, ip: ipA, userAgent: UA_CHROME_WIN, baselineOnly: true });
  const uas = [
    'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0) Chrome/121.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0) Chrome/122.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0) Chrome/123.0.0.0 Safari/537.36',
  ];
  const outs = [];
  for (const ua of uas) outs.push(await recordLogin({ tenant: T, userId: u5.id, ip: ipA, userAgent: ua, host: 'demo.local' }));
  check('⑧ 前 3 条发得出', outs.slice(0, 3).every((o) => o.notified), outs.map((o) => o.notified).join(','));
  check('⑧ **第 4 条不发**(滚动 24 小时上限 3)', outs[3].notified === false, outs[3].reason ?? '');
  check('⑧ 被拦下的那次**行照样落**(事后追查靠它)', (await eventCount(u5.id)) === 5);
  check('⑧ 被拦下的行 notifiedAt 为空', (await lastEvent(u5.id))!.notifiedAt === null);

  // ── ⑨ 租户关掉开关 → 不发信,行照落 ─────────────────────────────────
  await updateTenantConfig(T.id, (cfg) => {
    cfg.loginAlert = { ...(cfg.loginAlert as object), enabled: false };
  });
  const Toff = (await prisma.tenant.findUnique({ where: { id: T.id } }))! as Tenant;
  const u6 = await mkUser(T.id, 'off');
  await recordLogin({ tenant: Toff, userId: u6.id, ip: ipA, userAgent: UA_CHROME_WIN, baselineOnly: true });
  const n9 = await prisma.notification.count({ where: { targetUserId: u6.id } });
  const r9 = await recordLogin({ tenant: Toff, userId: u6.id, ip: ipB, userAgent: UA_SAFARI_IOS, host: 'demo.local' });
  check('⑨ 关了开关不发信', r9.notified === false, r9.reason ?? '');
  check('⑨ 关了开关也不发站内信',
    (await prisma.notification.count({ where: { targetUserId: u6.id } })) === n9);
  check('⑨ **行照样落**(关了提醒不等于不记录)', (await eventCount(u6.id)) === 2);
  await updateTenantConfig(T.id, (cfg) => {
    cfg.loginAlert = { ...(cfg.loginAlert as object), enabled: true };
  });

  // ── ⑩ 邮件三条件 ────────────────────────────────────────────────────
  await setMailConfig(T.id, {
    host: 'smtp.example.com', port: 587, secure: false,
    from: 'noreply@example.com', fromName: 'E2E', user: 'u', pass: 'p',
  });
  const Tmail = (await prisma.tenant.findUnique({ where: { id: T.id } }))! as Tenant;

  // (a) 填了邮箱但没验证 → 不发邮件,且站内信里带绑邮箱引导
  const u7 = await mkUser(T.id, 'unverified', { email: `${TAG}-uv-${Date.now()}@example.com` });
  await recordLogin({ tenant: Tmail, userId: u7.id, ip: ipA, userAgent: UA_CHROME_WIN, baselineOnly: true });
  await settle();
  INBOX.length = 0;
  await recordLogin({ tenant: Tmail, userId: u7.id, ip: ipB, userAgent: UA_SAFARI_IOS, host: 'demo.local' });
  await settle();
  check('⑩a 邮箱填了但没验证 → **不发邮件**(与密码找回同一口径)', INBOX.length === 0);
  const note7 = await prisma.notification.findFirst({ where: { targetUserId: u7.id }, orderBy: { createdAt: 'desc' } });
  check('⑩a 站内信里带「去绑邮箱」引导(这是唯一能提高覆盖率的东西)',
    (note7?.body ?? '').includes('绑定并验证一个邮箱'));

  // (b) 已验证邮箱 → 发邮件,且正文不含 IP / 完整 UA
  const u8 = await mkUser(T.id, 'verified', {
    email: `${TAG}-v-${Date.now()}@example.com`, emailVerifiedAt: new Date(),
  });
  await recordLogin({ tenant: Tmail, userId: u8.id, ip: ipA, userAgent: UA_CHROME_WIN, baselineOnly: true });
  await settle();
  INBOX.length = 0;
  await recordLogin({ tenant: Tmail, userId: u8.id, ip: ipB, userAgent: UA_SAFARI_IOS, host: 'demo.local' });
  await settle();
  check('⑩b 已验证邮箱 → 发出邮件(带外通道)', INBOX.length === 1, INBOX[0]?.subject ?? '');
  const mail = INBOX[0];
  check('⑩b 邮件正文**不含 IP**', !!mail && !/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(mail.text));
  check('⑩b 邮件正文**不含完整 UA**', !!mail && !/Mozilla|AppleWebKit/.test(mail.text));
  check('⑩b 邮件链接用**请求的 Host**(多租户红线)',
    !!mail && mail.text.includes('demo.local'), (mail?.text ?? '').slice(-60));
  check('⑩b 已绑邮箱的人**不再**被劝去绑', !!mail && !mail.text.includes('绑定并验证一个邮箱'));

  // (c) 邮件出口炸掉 → 站内信照发,判定不抛
  const boom = setMailTransport(async () => { throw new Error('SMTP 挂了'); });
  const u9 = await mkUser(T.id, 'mailboom', {
    email: `${TAG}-b-${Date.now()}@example.com`, emailVerifiedAt: new Date(),
  });
  await recordLogin({ tenant: Tmail, userId: u9.id, ip: ipA, userAgent: UA_CHROME_WIN, baselineOnly: true });
  let threw = false;
  let r10c;
  try {
    r10c = await recordLogin({ tenant: Tmail, userId: u9.id, ip: ipB, userAgent: UA_SAFARI_IOS, host: 'demo.local' });
  } catch { threw = true; }
  check('⑩c 邮件出口抛异常时判定**不抛**(绝不能挡住登录)', !threw);
  check('⑩c 邮件炸了站内信照发', (await prisma.notification.count({ where: { targetUserId: u9.id } })) === 1);
  check('⑩c 且仍算"提醒送达"(站内信成功即可)', r10c?.notified === true);
  boom();
  setMailTransport(async (_cfg, m) => { INBOX.push(m); });

  // ── ⑪ 读侧:双作用域 + 玩家看不到 IP ────────────────────────────────
  const mine = await listLoginEvents({ tenantId: T.id, userId: u1.id, withIp: false });
  check('⑪ 玩家读得到自己的记录', mine.length >= 4, `${mine.length} 条`);
  // **两个键名都不许出现**:2026-09-06 把这个字段从 `ipMasked` 改名成 `ip`(它现在装的是
  // 完整 IP)。只钉新名字的话,哪天有人把旧名字加回来,玩家侧会静默多出一列 IP。
  check('⑪ **玩家侧不返回 IP**(两种键名都不许有)', mine.every((e) => !('ip' in e) && !('ipMasked' in e)));
  const adminView = await listLoginEvents({ tenantId: T.id, userId: u1.id, withIp: true });
  check('⑪ 后台侧多一列 IP', adminView.some((e) => typeof e.ip === 'string'));
  // **后台拿到的是完整 IP,不是脱敏值**(2026-09-06 PO 拍板改的口径)。
  // 判据写成「等于那个原始 IP」而不是「不含 `*`」—— 后者在 IP 恰好没被脱敏成星号时会假绿。
  check('⑪ 后台侧拿到的是**完整** IP,不是 `x.x.x.*`',
    adminView.some((e) => e.ip === ipA), `实拿 ${JSON.stringify(adminView.slice(0, 3).map((e) => e.ip))} / 期望含 ${ipA}`);
  const cross = await listLoginEvents({ tenantId: other.id, userId: u1.id, withIp: true });
  check('⑪ **跨租户读不到**(A 的玩家在 B 的作用域下为空)', cross.length === 0, `实拿 ${cross.length} 条`);

  // ── ⑫ 清理任务按各租户自己的保留期删 ────────────────────────────────
  await updateTenantConfig(T.id, (cfg) => {
    cfg.loginAlert = { ...(cfg.loginAlert as object), retentionDays: 30 };
  });
  const old = await prisma.loginEvent.create({
    data: {
      tenantId: T.id, userId: u1.id, deviceHash: 'old', deviceLabel: '旧记录',
      createdAt: new Date(Date.now() - 60 * 86_400_000),
    },
  });
  const keep = await prisma.loginEvent.create({
    data: {
      tenantId: T.id, userId: u1.id, deviceHash: 'recent', deviceLabel: '近期',
      createdAt: new Date(Date.now() - 10 * 86_400_000),
    },
  });
  await cleanupLoginEvents(new Date());
  check('⑫ 超保留期的行被删', (await prisma.loginEvent.findUnique({ where: { id: old.id } })) === null);
  check('⑫ 保留期内的行**不动**', (await prisma.loginEvent.findUnique({ where: { id: keep.id } })) !== null);

  restore();
  // 对照租户与那 9 个玩家的清理都已登记,由 runE2E 在**成功与异常两条出口**各清一次。
  // **只设退出码、正常返回,不许在这里 `process.exit`** —— 否则 runE2E 的成功分支轮不到,
  // 正常跑完就留下这 9 个玩家、对照租户与改过的租户配置(2026-09-13 实测)。
  console.log(failed ? '\n✗ 有断言未通过' : '\n✓ 全部通过');
  process.exitCode = failed;
}

runE2E(main, '登录提醒 E2E');
