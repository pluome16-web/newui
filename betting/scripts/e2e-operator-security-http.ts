// 操作员账号安全四件 · HTTP 层 E2E(betting_test 专用)。
// 战役「风控与审计整改」批 3 · T36(PRD `docs/prd/2026-09-20-operator-account-security.md`)。
//
// ── 它验什么(纯判定在 `test/operatorSecuritySpec.test.ts`,接线在 `test/operatorSecurityWiring.test.ts`;
//    这里验「接上之后世界对不对」—— 真发 HTTP、真读库)──────────────────────────────────
//   ① 锁号:连错 5 次 → **恰好一条** `admin.login_locked` 审计、本人与同租户持「管理操作员」者各一条站内信
//      (别的租户的人 / 无权限者 / 停用者收不到);第 6 次起(锁定期内)不再产生任何新记录;
//      **三个调用点**(登录密码错 · 登录动态码错 · 改密码旧密码错)各走一遍;平台操作员只有审计。
//   ② 陌生设备:换设备 / 换国家 → 本人与同租户管理员收到提醒;同设备同国家不提醒;首次登录(无基线)不提醒;
//      超每日上限 → 照落行不通知;租户关着「登录提醒」→ 照判照落行不通知;平台操作员 → 不落行不通知;
//      有存量会话的老账号第一次登录不被判成新设备(冷启动种子)。
//   ③ 超管强制两步验证:未开 2FA 的超管 → 除账号安全页外全部页面被弹回(平台侧同样);绑定后放行;
//      非超管不受影响;超管对 `2fa/disable` 被拒(非超管照常能关);先改密后绑 2FA。
//   ④ 替人重置:清三列 · 会话全删 · 审计带原因 · 目标收到通知;非超管不能重置超管;不能重置自己;跨组织被拒;
//      原因为空被拒;对未开 2FA 的目标提示且不写审计;并发重置只写一条;被重置的超管下次登录被重新强制。
//
// ⚠️ **前置断言(纪律「前置断言 = 夹具足够」)**:测试库的 `GeoIpRange` 只有寥寥几行。② 的「换国家」只有真解析出
// 两个不同的国家才有意义,否则地理维度按 fail-open 整个不参与,断言「没提醒」会照样绿而绿的理由与要验的东西无关。
// 另外**实例必须信任转发头**(起实例时带 `TRUSTED_PROXY=1`),否则服务端取不到我们发的 IP,国家全是 null ——
// 所以先真登录一次、读会话上的 IP 核对。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空、`TRUSTED_PROXY=1`:
//   PLATFORM_ADMIN_HOST= TRUSTED_PROXY=1 npx next dev -p 3171
//   BASE_URL=http://localhost:3171 npx tsx scripts/e2e-operator-security-http.ts
// 收尾:建的租户 / 操作员 / 会话 / 审计 / 通知一律删净(清理挂在「跑完」上,成功与异常两条出口都走)。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { hashPassword } from '../src/lib/auth';
import { updateTenantConfig } from '../src/lib/tenant';
import { lookupCountry } from '../src/lib/geoip';
import { recordOperatorLogin } from '../src/lib/operatorLoginAlert';
import { generateSecret, totpNow, verifyTotpStep } from '../src/lib/totp';
import { FORCE_BIND_NOTICE, RESET_NOT_ENABLED, RESET_REASON_REQUIRED, SUPER_DISABLE_REJECT } from '../src/lib/operatorSecuritySpec';
import { runE2E, trackTenant, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3171';
const COOKIE = 'bs_admin_session';
const PASSWORD = 'Pass12345678';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

const UA_CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.6613.120 Safari/537.36';
const UA_SAFARI_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const UA_FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0';

let failed = 0;
function check(label: string, cond: unknown, detail = ''): void {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  failed += 1;
  console.error(`  ✗ ${label}${detail ? ` —— ${detail}` : ''}`);
}

interface Resp { status: number; body: Record<string, unknown>; setCookie: string | null }
async function call(path: string, body: unknown, o: { token?: string; ip?: string; ua?: string; method?: string } = {}): Promise<Resp> {
  const r = await fetch(`${BASE}${path}`, {
    method: o.method ?? 'POST',
    headers: {
      'content-type': 'application/json',
      ...(o.token ? { cookie: `${COOKIE}=${o.token}` } : {}),
      ...(o.ip ? { 'x-forwarded-for': o.ip } : {}),
      ...(o.ua ? { 'user-agent': o.ua } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  let parsed: Record<string, unknown>;
  try { parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {}; } catch { parsed = { error: `非 JSON 响应:${text.slice(0, 200)}` }; }
  return { status: r.status, body: parsed, setCookie: r.headers.get('set-cookie') };
}
const errOf = (r: Resp) => String(r.body.error ?? '');
const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;

/** 后台页(服务端渲染)。`redirect: 'manual'` —— 我们要看的是它有没有被弹走、弹去哪。 */
async function page(path: string, token: string): Promise<{ status: number; location: string | null; html: string }> {
  const r = await fetch(`${BASE}${path}`, { redirect: 'manual', headers: { cookie: `${COOKIE}=${token}` } });
  const html = await r.text();
  let location = r.headers.get('location');
  if (!location) {
    // 页面流式输出时 Next 可能把 redirect 写进 200 的正文里(digest / meta refresh),两种形态都认
    const m = html.match(/NEXT_REDIRECT;(?:replace|push);([^;"]+);/) ?? html.match(/http-equiv="refresh" content="\d+;url=([^"]+)"/);
    if (m) location = m[1];
  }
  return { status: r.status, location: location ? location.replace(/^https?:\/\/[^/]+/, '') : null, html };
}
const RAN_SHELL = (html: string) => html.includes('ant-pro');

const tokenFromSetCookie = (sc: string | null) => sc?.match(new RegExp(`${COOKIE}=([^;]+)`))?.[1] ?? null;

async function main() {
  // 开发实例偶尔在重新编译时短暂拒连:重试几次再判「连不上」(不是放宽判据 —— 最终仍连不上照样失败)
  let ping: Response | null = null;
  for (let i = 0; i < 6 && !ping; i++) {
    ping = await fetch(BASE).catch(() => null);
    if (!ping) await new Promise((r) => setTimeout(r, 5_000));
  }
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空、TRUSTED_PROXY=1)`);

  const stamp = Date.now();
  let seq = 0;

  // ══ ⓪ 地理前置断言 ══════════════════════════════════════════════════════════
  console.log('⓪ 前置:地理夹具能产出两个不同国家');
  const geo = await prisma.$queryRaw<{ country: string; startHex: string; endHex: string }[]>`
    SELECT "country", "startHex", "endHex" FROM "GeoIpRange" WHERE "family" = 4 ORDER BY "startHex"`;
  /** 段内一个随机 IP(避开边界)。同一国家每次取不同的 IP,登录限流按 IP 分桶,重跑不会撞。 */
  const ipIn = (row: { startHex: string; endHex: string }): string => {
    const lo = parseInt(row.startHex, 16);
    const span = Math.min(parseInt(row.endHex, 16) - lo - 2, 200);
    const v = lo + 1 + Math.floor(Math.random() * Math.max(span, 1));
    return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join('.');
  };
  const byCountry = new Map<string, typeof geo[number]>();
  for (const g of geo) if (!byCountry.has(g.country)) byCountry.set(g.country, g);
  const [rowA, rowB] = [...byCountry.values()];
  if (!rowA || !rowB) {
    throw new Error('前置失败:测试库 GeoIpRange 里不足两个国家,地理维度无法验证。跑 `npx tsx scripts/geoip-import.ts` 导入数据集。');
  }
  const ipA = () => ipIn(rowA);
  const ipB = () => ipIn(rowB);
  const [cA, cB] = [await lookupCountry(ipA()), await lookupCountry(ipB())];
  check('夹具:两段 IP 真的解析出两个不同的非空国家', !!cA && !!cB && cA !== cB, `${cA} / ${cB}`);
  if (!cA || !cB || cA === cB) throw new Error('前置失败:地理夹具产不出两个不同国家,② 的断言会空转而全绿');
  /**
   * 随机私网 IP,给**不需要地理**的场景用(锁号 / 强制 / 重置)。
   * 两条要点(2026-09-20 证伪时撞到第二条):① 测试库的地理夹具把 198.51.100.x 之类的文档段也登记成了某个国家,所以别拿它当「解析不出国家」用;
   * ② 登录限流按 IP 分桶(8 次 / 5 分钟)且**跨脚本运行持续**:锁号场景在同一个 IP 上连错 5 次,IP 空间只有 250 个的话,
   * 两轮间隔几分钟就有可观的概率撞进同一个桶、被限流挡成 429,「恰好一条审计」于是偶发得 0 —— 一个偶发红比恒红更糟。
   * 取 10.x.y.z(约 1600 万种),撞桶概率可以忽略。
   */
  const r255 = () => Math.floor(Math.random() * 256);
  const ipPlain = () => `10.${r255()}.${r255()}.${1 + Math.floor(Math.random() * 254)}`;
  const maskIp = (ip: string) => `${ip.split('.').slice(0, 3).join('.')}.*`;

  // ══ 夹具 ══════════════════════════════════════════════════════════════════
  const tenantA = await prisma.tenant.create({ data: { slug: `e2e-t36-${stamp}-a`, name: 'T36 操作员安全 A' } });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t36-${stamp}-b`, name: 'T36 操作员安全 B' } });
  trackTenant(tenantB.id);
  const platformOpIds: string[] = [];
  onCleanup('平台操作员', async () => {
    if (platformOpIds.length === 0) return;
    // 平台操作员没有租户,审计行也是 tenantId = null:先按目标 id 找出**自己造的那几行**,再按行 id 删,不清全表
    const rows = await prisma.auditLog.findMany({ where: { targetId: { in: platformOpIds } }, select: { id: true } });
    await prisma.auditLog.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
    await prisma.operator.deleteMany({ where: { id: { in: platformOpIds } } });
  });

  const passHash = await hashPassword(PASSWORD);
  const mkRole = (tenantId: string, perms: string[], tag: string) =>
    prisma.adminRole.create({ data: { tenantId, name: `t36-${tag}-${stamp}-${++seq}`, permissions: perms } });
  interface Op { id: string; email: string; token: string; tenantId: string | null }
  async function mkOp(o: {
    tenantId: string | null; tag: string; roleId?: string | null; isSuper?: boolean; twoFactor?: boolean;
    mustChangePassword?: boolean; status?: 'ACTIVE' | 'SUSPENDED';
  }): Promise<Op & { secret: string | null }> {
    const secret = o.twoFactor ? generateSecret() : null;
    const email = `t36-${o.tag}-${stamp}-${++seq}@e2e.local`;
    const op = await prisma.operator.create({
      data: {
        tenantId: o.tenantId, email, passwordHash: passHash, name: `T36 ${o.tag}`, roleId: o.roleId ?? null,
        isSuper: o.isSuper ?? false, status: o.status ?? 'ACTIVE', mustChangePassword: o.mustChangePassword ?? false,
        ...(o.twoFactor ? { twoFactorEnabled: true, twoFactorSecret: secret } : {}),
      },
    });
    if (o.tenantId === null) platformOpIds.push(op.id);
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { id: op.id, email, token, tenantId: o.tenantId, secret };
  }
  const wrongToken = (secret: string) => {
    for (let n = 0; n < 1000; n++) {
      const c = String(n).padStart(6, '0');
      if (verifyTotpStep(secret, c) === null) return c;
    }
    throw new Error('构造不出一个无效动态码');
  };

  const mgrRoleA = await mkRole(tenantA.id, ['operators.manage'], 'mgr');
  const plainRoleA = await mkRole(tenantA.id, ['users.view'], 'plain');
  const mgrRoleB = await mkRole(tenantB.id, ['operators.manage'], 'mgrB');

  const mgr1 = await mkOp({ tenantId: tenantA.id, tag: 'mgr1', roleId: mgrRoleA.id });
  const mgr2 = await mkOp({ tenantId: tenantA.id, tag: 'mgr2-super', isSuper: true, twoFactor: true }); // 租户超管(开了 2FA,不触发强制)
  const mgrSuspended = await mkOp({ tenantId: tenantA.id, tag: 'mgr-suspended', roleId: mgrRoleA.id, status: 'SUSPENDED' });
  const plainA = await mkOp({ tenantId: tenantA.id, tag: 'plain', roleId: plainRoleA.id });
  const mgrB = await mkOp({ tenantId: tenantB.id, tag: 'mgr-other-tenant', roleId: mgrRoleB.id });

  /** 一个操作员在其租户内收到的、正文里带指定账号邮箱的站内信。 */
  const inbox = (tenantId: string, operatorId: string, aboutEmail?: string) =>
    prisma.notification.findMany({
      where: { tenantId, audience: 'OPERATOR', targetUserId: operatorId },
      orderBy: { createdAt: 'asc' },
    }).then((rows) => aboutEmail ? rows.filter((n) => n.body.includes(aboutEmail)) : rows);
  const lockAudits = (targetId: string) =>
    prisma.auditLog.findMany({ where: { action: 'admin.login_locked', targetId }, orderBy: { createdAt: 'asc' } });

  const login = (email: string, o: { password?: string; side?: 'tenant' | 'platform'; token?: string; ip?: string; ua?: string } = {}) =>
    call('/api/admin/auth/login', { email, password: o.password ?? PASSWORD, side: o.side ?? 'tenant', ...(o.token ? { token: o.token } : {}) }, { ip: o.ip, ua: o.ua });

  // ══ ⓪′ 实例信任转发头(否则国家维度全是 null,② 的断言空转)════════════════════════
  console.log('⓪′ 前置:实例信任转发头(登录后会话上的 IP = 我们发的 IP)');
  {
    const probe = await mkOp({ tenantId: tenantA.id, tag: 'probe', roleId: plainRoleA.id });
    const sent = ipPlain();
    const r = await login(probe.email, { ip: sent });
    check('探针登录成功', r.status === 200, `status=${r.status} ${errOf(r)}`);
    const sess = await prisma.operatorSession.findMany({ where: { operatorId: probe.id }, orderBy: { createdAt: 'desc' }, take: 1 });
    if (sess[0]?.ip !== sent) {
      throw new Error(`前置失败:实例没有信任转发头(会话 IP=${sess[0]?.ip ?? 'null'},发的是 ${sent})—— 起实例时要带 TRUSTED_PROXY=1`);
    }
    check('会话上的 IP 等于发出的 IP', true);
  }

  // ══ ① 锁号 ════════════════════════════════════════════════════════════════
  console.log('① 锁号:登录密码错 × 5');
  const victim = await mkOp({ tenantId: tenantA.id, tag: 'victim', roleId: plainRoleA.id });
  {
    const ip = ipPlain();
    for (let i = 1; i <= 4; i++) {
      const r = await login(victim.email, { password: 'wrong-password', ip });
      check(`第 ${i} 次密码错 → 401`, r.status === 401, `status=${r.status}`);
    }
    check('前 4 次不产生锁号审计', (await lockAudits(victim.id)).length === 0);
    const fifth = await login(victim.email, { password: 'wrong-password', ip });
    check('第 5 次密码错 → 401(响应口径不变:仍是「账号或密码错误」)', fifth.status === 401 && errOf(fifth) === '账号或密码错误', `status=${fifth.status} ${errOf(fifth)}`);

    const audits = await lockAudits(victim.id);
    check('①-a 恰好一条 admin.login_locked 审计', audits.length === 1, `实际 ${audits.length}`);
    const a = audits[0];
    const meta = (a?.metadata ?? {}) as Record<string, unknown>;
    const row = await prisma.operator.findUniqueOrThrow({ where: { id: victim.id }, select: { lockedUntil: true } });
    check('审计 metadata:via = login_password', meta.via === 'login_password', JSON.stringify(meta));
    check('审计 metadata:until = 库里落下的解锁时刻', !!row.lockedUntil && meta.until === row.lockedUntil.toISOString(), JSON.stringify(meta));
    check('审计 metadata:ip = 请求来源', meta.ip === ip, JSON.stringify(meta));
    check('审计归在该操作员的租户名下 · targetType = operator', a?.tenantId === tenantA.id && a?.targetType === 'operator');

    // 站内信:本人 + 同租户持 operators.manage 的在职者;别的租户 / 无权限 / 停用者收不到
    for (const [who, op] of [['本人', victim], ['管理员(角色含 operators.manage)', mgr1], ['租户超管', mgr2]] as const) {
      const n = await inbox(tenantA.id, op.id, victim.email);
      check(`${who}收到恰好一条锁号站内信`, n.length === 1 && n[0].title === '后台账号已被临时锁定', `实际 ${n.length}`);
      if (n[0]) {
        check(`  ${who}那条:写明账号 / 原因 / 脱敏 IP,不带 markdown`,
          n[0].body.includes(victim.email) && n[0].body.includes('连续输错登录密码') && n[0].body.includes(maskIp(ip)) && !/\*\*|`/.test(n[0].body), n[0].body);
      }
    }
    for (const [who, op, tid] of [['无权限的同租户操作员', plainA, tenantA.id], ['已停用的管理员', mgrSuspended, tenantA.id], ['别的租户的管理员', mgrB, tenantB.id]] as const) {
      const n = await inbox(tid, op.id);
      check(`${who}一条都收不到`, n.length === 0, `实际 ${n.length}`);
    }

    // 第 6 次起:锁定期内,不再产生任何新记录(带上正确密码也一样被 429 挡在最前面)
    const beforeNotices = (await inbox(tenantA.id, mgr1.id, victim.email)).length;
    const sixth = await login(victim.email, { password: 'wrong-password', ip });
    const seventh = await login(victim.email, { password: PASSWORD, ip });
    check('第 6 次(错)/第 7 次(对)锁定期内都被 429 挡下', sixth.status === 429 && seventh.status === 429, `${sixth.status}/${seventh.status}`);
    check('①-b 锁定期内:审计仍恰好一条', (await lockAudits(victim.id)).length === 1);
    check('①-b 锁定期内:管理员没有新通知', (await inbox(tenantA.id, mgr1.id, victim.email)).length === beforeNotices);
  }

  console.log('① 锁号:登录动态码错 × 5');
  {
    const totpOp = await mkOp({ tenantId: tenantA.id, tag: 'totp', roleId: plainRoleA.id, twoFactor: true });
    const ip = ipPlain();
    const bad = wrongToken(totpOp.secret!);
    for (let i = 1; i <= 5; i++) {
      const r = await login(totpOp.email, { token: bad, ip });
      check(`第 ${i} 次动态码错 → 401「动态码错误」`, r.status === 401 && errOf(r) === '动态码错误', `status=${r.status} ${errOf(r)}`);
    }
    const audits = await lockAudits(totpOp.id);
    check('①-c 恰好一条审计,via = login_totp', audits.length === 1 && ((audits[0].metadata ?? {}) as Record<string, unknown>).via === 'login_totp', `实际 ${audits.length}`);
    for (const [who, op] of [['本人', totpOp], ['管理员', mgr1], ['租户超管', mgr2]] as const) {
      const n = await inbox(tenantA.id, op.id, totpOp.email);
      check(`${who}收到一条,原因写「动态码」`, n.length === 1 && n[0].body.includes('连续输错两步验证动态码'), `实际 ${n.length}`);
    }
  }

  console.log('① 锁号:改密码时旧密码错 × 5');
  {
    const cpOp = await mkOp({ tenantId: tenantA.id, tag: 'chpwd', roleId: plainRoleA.id });
    const ip = ipPlain();
    for (let i = 1; i <= 5; i++) {
      const r = await call('/api/admin/auth/change-password', { currentPassword: 'wrong-current', newPassword: 'NewPass12345678' }, { token: cpOp.token, ip });
      check(`第 ${i} 次旧密码错 → 401`, r.status === 401, `status=${r.status} ${errOf(r)}`);
    }
    const audits = await lockAudits(cpOp.id);
    check('①-d 恰好一条审计,via = change_password', audits.length === 1 && ((audits[0].metadata ?? {}) as Record<string, unknown>).via === 'change_password', `实际 ${audits.length}`);
    for (const [who, op] of [['本人', cpOp], ['管理员', mgr1], ['租户超管', mgr2]] as const) {
      const n = await inbox(tenantA.id, op.id, cpOp.email);
      check(`${who}收到一条,原因写「改密码」`, n.length === 1 && n[0].body.includes('连续输错改密码时的当前密码'), `实际 ${n.length}`);
    }
    const sixth = await call('/api/admin/auth/change-password', { currentPassword: 'wrong-current', newPassword: 'NewPass12345678' }, { token: cpOp.token, ip });
    check('锁定期内再试 → 429,不产生新记录', sixth.status === 429 && (await lockAudits(cpOp.id)).length === 1);
  }

  console.log('① 锁号:平台操作员只有审计、没有通知');
  {
    const pOp = await mkOp({ tenantId: null, tag: 'platform-victim' });
    const ip = ipPlain();
    for (let i = 1; i <= 5; i++) await login(pOp.email, { password: 'wrong-password', side: 'platform', ip });
    const audits = await lockAudits(pOp.id);
    check('①-e 平台操作员:恰好一条审计,租户为 null', audits.length === 1 && audits[0].tenantId === null, `实际 ${audits.length}`);
    const notices = await prisma.notification.count({ where: { audience: 'OPERATOR', targetUserId: pOp.id } });
    check('①-e 平台操作员:没有任何站内信(通知表要求租户非空,PRD §10)', notices === 0, `实际 ${notices}`);
  }

  // ══ ② 陌生设备提醒 ═════════════════════════════════════════════════════════
  console.log('② 陌生设备:默认配置');
  const events = (operatorId: string) => prisma.operatorLoginEvent.findMany({ where: { operatorId }, orderBy: { createdAt: 'asc' } });
  const devOp = await mkOp({ tenantId: tenantA.id, tag: 'dev', roleId: plainRoleA.id });
  {
    const ipA1 = ipA();
    const r1 = await login(devOp.email, { ip: ipA1, ua: UA_CHROME_WIN });
    check('第 1 次登录成功', r1.status === 200, `status=${r1.status} ${errOf(r1)}`);
    let ev = await events(devOp.id);
    check('②-a 首次登录(无基线):落了一行,不提醒', ev.length === 1 && !ev[0].newDevice && !ev[0].newCountry && ev[0].notifiedAt === null, JSON.stringify(ev));
    check('  落行内容:国家 = 解析结果、设备标签、脱敏 IP;不存原始 IP / UA(表里根本没有那两列)',
      ev[0].country === cA && ev[0].deviceLabel === 'Chrome · Windows' && ev[0].ipMasked === `${ipA1.split('.').slice(0, 3).join('.')}.*`, JSON.stringify(ev[0]));
    check('  首次登录后没有任何人收到提醒', (await inbox(tenantA.id, devOp.id, devOp.email)).length === 0
      && (await inbox(tenantA.id, mgr1.id, devOp.email)).length === 0);

    await login(devOp.email, { ip: ipA(), ua: UA_CHROME_WIN });
    ev = await events(devOp.id);
    check('②-b 同设备同国家(换了个 IP):不提醒', ev.length === 2 && !ev[1].newDevice && !ev[1].newCountry && ev[1].notifiedAt === null);

    await login(devOp.email, { ip: ipA(), ua: UA_SAFARI_IOS });
    ev = await events(devOp.id);
    check('②-c 换设备:落行标 newDevice、已通知', ev.length === 3 && ev[2].newDevice && !ev[2].newCountry && ev[2].notifiedAt !== null, JSON.stringify(ev[2]));
    for (const [who, op] of [['本人', devOp], ['管理员', mgr1], ['租户超管', mgr2]] as const) {
      const n = await inbox(tenantA.id, op.id, devOp.email);
      check(`  ${who}收到「新设备登录提醒」`, n.length === 1 && n[0].title === '后台账号新设备登录提醒'
        && n[0].body.includes('Safari · iOS') && n[0].body.includes('(首次)') && !/\*\*|`/.test(n[0].body), `实际 ${n.length} ${n[0]?.title}`);
    }
    for (const [who, op, tid] of [['无权限的同租户操作员', plainA, tenantA.id], ['已停用的管理员', mgrSuspended, tenantA.id], ['别的租户的管理员', mgrB, tenantB.id]] as const) {
      check(`  ${who}收不到`, (await inbox(tid, op.id, devOp.email)).length === 0);
    }

    await login(devOp.email, { ip: ipB(), ua: UA_CHROME_WIN });
    ev = await events(devOp.id);
    check('②-d 换国家:落行标 newCountry、country = B 国、已通知', ev.length === 4 && ev[3].newCountry && !ev[3].newDevice && ev[3].country === cB && ev[3].notifiedAt !== null, JSON.stringify(ev[3]));
    check('  管理员又收到一条「异地登录提醒」', (await inbox(tenantA.id, mgr1.id, devOp.email)).some((n) => n.title === '后台账号异地登录提醒'));

    const before = (await inbox(tenantA.id, mgr1.id, devOp.email)).length;
    await login(devOp.email, { ip: ipA(), ua: UA_CHROME_WIN });
    ev = await events(devOp.id);
    check('②-e 回到已知的设备 + 已知的国家:不提醒', ev.length === 5 && !ev[4].newDevice && !ev[4].newCountry && (await inbox(tenantA.id, mgr1.id, devOp.email)).length === before);
  }

  console.log('② 陌生设备:每日条数上限(租户 maxPerDay = 1)');
  {
    await updateTenantConfig(tenantA.id, (cfg) => { cfg.loginAlert = { enabled: true, maxPerDay: 1 }; });
    const q = await mkOp({ tenantId: tenantA.id, tag: 'quota', roleId: plainRoleA.id });
    await login(q.email, { ip: ipA(), ua: UA_CHROME_WIN });
    await login(q.email, { ip: ipA(), ua: UA_SAFARI_IOS });
    await login(q.email, { ip: ipA(), ua: UA_FIREFOX_LINUX });
    const ev = await events(q.id);
    check('②-f 第一条提醒发出,超上限的第二条只落行不通知', ev.length === 3 && ev[1].notifiedAt !== null && ev[2].newDevice && ev[2].notifiedAt === null, JSON.stringify(ev.map((e) => [e.newDevice, !!e.notifiedAt])));
    check('  本人只收到一条', (await inbox(tenantA.id, q.id, q.email)).length === 1);
  }

  console.log('② 陌生设备:租户关闭「登录提醒」→ 照判、照落行,只是不通知');
  {
    await updateTenantConfig(tenantA.id, (cfg) => { cfg.loginAlert = { enabled: false }; });
    const off = await mkOp({ tenantId: tenantA.id, tag: 'off', roleId: plainRoleA.id });
    await login(off.email, { ip: ipA(), ua: UA_CHROME_WIN });
    await login(off.email, { ip: ipA(), ua: UA_SAFARI_IOS });
    const ev = await events(off.id);
    check('②-g 总开关关着:陌生设备那一行照样落、标 newDevice,notifiedAt 为空', ev.length === 2 && ev[1].newDevice && ev[1].notifiedAt === null, JSON.stringify(ev));
    check('  没有任何人收到通知', (await inbox(tenantA.id, off.id, off.email)).length === 0 && (await inbox(tenantA.id, mgr1.id, off.email)).length === 0);
    await updateTenantConfig(tenantA.id, (cfg) => { delete cfg.loginAlert; });
  }

  console.log('② 陌生设备:冷启动种子与平台操作员');
  {
    // 有存量会话的老账号:它已经在别的设备上登录着 —— 第一次被判定时,手上这些设备都是「已知」
    const seedOp = await mkOp({ tenantId: tenantA.id, tag: 'seed', roleId: plainRoleA.id });
    await prisma.operatorSession.create({ data: { operatorId: seedOp.id, tokenHash: sha256(`seed-${stamp}`), expiresAt: new Date(Date.now() + 3_600_000), userAgent: UA_SAFARI_IOS } });
    await login(seedOp.email, { ip: ipA(), ua: UA_CHROME_WIN });
    const ev = await events(seedOp.id);
    check('②-h 老账号第一次被判定:不被判成新设备(种子来自当前有效会话)', ev.length === 1 && !ev[0].newDevice && ev[0].notifiedAt === null, JSON.stringify(ev));
    // 注:种子**只在冷启动那一次**用(基线为空时);第一行落库之后基线就是「本表的行」,存量会话那台设备
    // 不在其中 —— 玩家侧 `recordLogin` 逐字如此,这里不断言这一点(那是既有语义,不是本单要钉的)。

    const pLogin = await mkOp({ tenantId: null, tag: 'platform-login' });
    const r = await login(pLogin.email, { side: 'platform', ip: ipA(), ua: UA_CHROME_WIN });
    check('平台操作员登录成功', r.status === 200, `status=${r.status} ${errOf(r)}`);
    check('②-i 平台操作员:不落 OperatorLoginEvent 行', (await events(pLogin.id)).length === 0);
    check('②-i 平台操作员:不通知', (await prisma.notification.count({ where: { audience: 'OPERATOR', targetUserId: pLogin.id } })) === 0);
    // 路由把提醒里的异常吞了(best-effort,不挡登录),所以「平台操作员没落行」单靠上面两条 HTTP 断言**分不出**
    // 「函数提前返回」与「函数在 tenantId = null 上抛了异常被路由吞掉」—— 拆掉那行早退,行为上一模一样
    // (2026-09-20 证伪 F3 时 E2E 仍全绿)。所以在进程内直调服务函数、断言**返回值**是 skipped 且**没抛**。
    const direct = await recordOperatorLogin({
      operator: { id: pLogin.id, tenantId: null, email: pLogin.email }, ip: ipA(), userAgent: UA_CHROME_WIN,
    }).catch((e: unknown) => ({ kind: `抛了异常:${e instanceof Error ? e.message.slice(0, 80) : String(e)}` }));
    check('②-i 平台操作员:服务函数直接返回 skipped(不是抛异常被路由吞掉)', direct.kind === 'skipped', JSON.stringify(direct));
    check('  直调之后仍然没有行', (await events(pLogin.id)).length === 0);
  }

  // ══ ③ 超管强制两步验证 ═════════════════════════════════════════════════════
  console.log('③ 强制两步验证:租户超管');
  {
    const sup = await mkOp({ tenantId: tenantA.id, tag: 'sup-no2fa', isSuper: true });
    const home = await page('/admin', sup.token);
    check('③-a 超管未开 2FA:访问后台首页被弹到账号安全页', home.location === '/admin/security', `status=${home.status} location=${home.location}`);
    for (const p of ['/admin/users', '/admin/config', '/admin/operators']) {
      const r = await page(p, sup.token);
      check(`  ${p} 同样被弹回`, r.location === '/admin/security', `location=${r.location}`);
    }
    const sec = await page('/admin/security', sup.token);
    check('  账号安全页本身放行(不循环重定向)', sec.status === 200 && sec.location === null, `status=${sec.status} location=${sec.location}`);
    check('  账号安全页页头写明原因', sec.html.includes(FORCE_BIND_NOTICE));
    check('  强制态下不渲染外壳(侧边栏一挂上,强制就成了建议)', !RAN_SHELL(sec.html));
    const logout = await call('/api/admin/auth/logout', undefined, { token: sup.token });
    check('  退出登录(接口)不受页面闸影响', logout.status === 200, `status=${logout.status}`);
  }
  {
    // 走真实登录 → 强制 → 走真实的 setup / enable → 放行
    const sup = await mkOp({ tenantId: tenantA.id, tag: 'sup-bind', isSuper: true });
    const lr = await login(sup.email, { ip: ipPlain() });
    const tok = tokenFromSetCookie(lr.setCookie);
    check('超管走真实登录接口登录(不需要动态码:还没开)', lr.status === 200 && !!tok, `status=${lr.status}`);
    if (!tok) throw new Error('拿不到登录会话 cookie');
    check('登录后访问后台首页仍被弹回账号安全页', (await page('/admin', tok)).location === '/admin/security');
    const setup = await call('/api/admin/2fa/setup', undefined, { token: tok });
    const secret = String(dataOf(setup).secret ?? '');
    check('自助 setup 拿到密钥', setup.status === 200 && secret.length > 10, `status=${setup.status}`);
    const enable = await call('/api/admin/2fa/enable', { token: totpNow(secret) }, { token: tok, ip: ipPlain() });
    check('③-b 绑定成功', enable.status === 200, `status=${enable.status} ${errOf(enable)}`);
    const after = await page('/admin', tok);
    check('③-b 绑定后放行:后台首页 200、渲染了外壳、不再被弹', after.status === 200 && after.location === null && RAN_SHELL(after.html), `status=${after.status} location=${after.location}`);

  }
  {
    // 超管对 disable 被拒。**夹具直接造成「2FA 已开、还没用过任何动态码」**:此刻一个有效动态码本可以把它关掉 ——
    // 没有那道拒绝的话,这一步会成功(200);有拒绝才是 403。拒绝不是被「动态码已使用 / 码错」之类别的原因挡下的。
    const supOn = await mkOp({ tenantId: tenantA.id, tag: 'sup-2fa-on', isSuper: true, twoFactor: true });
    const dis = await call('/api/admin/2fa/disable', { token: totpNow(supOn.secret!) }, { token: supOn.token, ip: ipPlain() });
    check('③-d 超管关两步验证被拒 → 403,话术说清出口(带着有效动态码也一样)', dis.status === 403 && errOf(dis) === SUPER_DISABLE_REJECT, `status=${dis.status} ${errOf(dis)}`);
    const still = await prisma.operator.findUniqueOrThrow({ where: { id: supOn.id }, select: { twoFactorEnabled: true, twoFactorSecret: true } });
    check('  被拒之后 2FA 仍然开着、密钥没动', still.twoFactorEnabled && still.twoFactorSecret === supOn.secret);
  }
  {
    // 非超管:不受强制;关闭行为不变
    const normal = await mkOp({ tenantId: tenantA.id, tag: 'normal-2fa', roleId: plainRoleA.id, twoFactor: true });
    const home = await page('/admin', normal.token);
    check('③-c 非超管:后台首页照常渲染,不被弹', home.status === 200 && home.location === null, `status=${home.status} location=${home.location}`);
    const noFactor = await mkOp({ tenantId: tenantA.id, tag: 'normal-no2fa', roleId: plainRoleA.id });
    const home2 = await page('/admin', noFactor.token);
    check('③-c 非超管没开 2FA 也不被弹', home2.status === 200 && home2.location === null, `location=${home2.location}`);
    const dis = await call('/api/admin/2fa/disable', { token: totpNow(normal.secret!) }, { token: normal.token, ip: ipPlain() });
    check('③-c 非超管关闭 2FA 行为不变(仍能关)', dis.status === 200, `status=${dis.status} ${errOf(dis)}`);
  }
  {
    // 顺序:先改密、后绑 2FA
    const both = await mkOp({ tenantId: tenantA.id, tag: 'sup-both', isSuper: true, mustChangePassword: true });
    const r1 = await page('/admin', both.token);
    check('③-e 既要改密又要绑 2FA:先被弹去改密页(不是账号安全页)', r1.location === '/admin/change-password', `location=${r1.location}`);
    const r2 = await page('/admin/security', both.token);
    check('③-e 强制改密期间账号安全页也进不去(先改密)', r2.location === '/admin/change-password', `location=${r2.location}`);
    const r3 = await page('/admin/change-password', both.token);
    check('  改密页本身放行', r3.status === 200 && r3.location === null);
    const ch = await call('/api/admin/auth/change-password', { currentPassword: PASSWORD, newPassword: 'NewPass12345678' }, { token: both.token, ip: ipPlain() });
    check('  改密成功', ch.status === 200, `status=${ch.status} ${errOf(ch)}`);
    const r4 = await page('/admin', both.token);
    check('③-e 改完密再看:这才轮到强制绑 2FA', r4.location === '/admin/security', `location=${r4.location}`);
  }

  console.log('③ 强制两步验证:平台超管');
  {
    const psup = await mkOp({ tenantId: null, tag: 'platform-super-no2fa', isSuper: true });
    const home = await page('/platform', psup.token);
    check('③-f 平台超管未开 2FA:平台后台首页被弹到 /platform/security', home.location === '/platform/security', `status=${home.status} location=${home.location}`);
    const sec = await page('/platform/security', psup.token);
    check('  平台账号安全页放行、页头写明原因、不渲染外壳', sec.status === 200 && sec.location === null && sec.html.includes(FORCE_BIND_NOTICE) && !RAN_SHELL(sec.html));
  }

  // ══ ④ 替人重置两步验证 ═════════════════════════════════════════════════════
  console.log('④ 替人重置两步验证:租户侧');
  const actor = await mkOp({ tenantId: tenantA.id, tag: 'actor', roleId: mgrRoleA.id });
  const actorSuper = await mkOp({ tenantId: tenantA.id, tag: 'actor-super', isSuper: true, twoFactor: true });
  const noPerm = await mkOp({ tenantId: tenantA.id, tag: 'noperm', roleId: plainRoleA.id });
  const reset = (who: { token: string }, targetId: string, reason?: unknown) =>
    call(`/api/admin/operators/${targetId}/reset-2fa`, reason === undefined ? {} : { reason }, { token: who.token });
  const resetAudits = (targetId: string) => prisma.auditLog.findMany({ where: { action: 'operator.2fa_reset', targetId } });
  const opState = (id: string) => prisma.operator.findUniqueOrThrow({ where: { id }, select: { twoFactorEnabled: true, twoFactorSecret: true, lastTotpStep: true } });
  const sessionCount = (operatorId: string) => prisma.operatorSession.count({ where: { operatorId } });
  {
    const tgt = await mkOp({ tenantId: tenantA.id, tag: 'tgt', roleId: plainRoleA.id, twoFactor: true });
    await prisma.operator.update({ where: { id: tgt.id }, data: { lastTotpStep: 12345 } });
    await prisma.operatorSession.create({ data: { operatorId: tgt.id, tokenHash: sha256(`tgt2-${stamp}`), expiresAt: new Date(Date.now() + 3_600_000) } });
    check('前提:目标有 2 个会话、2FA 开着', (await sessionCount(tgt.id)) === 2 && (await opState(tgt.id)).twoFactorEnabled);

    const r = await reset(actor, tgt.id, '  本人手机丢失,已电话核实  ');
    check('④-a 有权限者替同组织操作员重置 → 200', r.status === 200 && dataOf(r).reset === true, `status=${r.status} ${errOf(r)}`);
    const st = await opState(tgt.id);
    check('  三列全清(开关 / 密钥 / 已用步长)', !st.twoFactorEnabled && st.twoFactorSecret === null && st.lastTotpStep === null, JSON.stringify(st));
    check('  该操作员的会话全部删除', (await sessionCount(tgt.id)) === 0);
    const audits = await resetAudits(tgt.id);
    const meta = (audits[0]?.metadata ?? {}) as Record<string, unknown>;
    check('  恰好一条 operator.2fa_reset 审计,带原因(已 trim)/ 被重置者邮箱 / wasSuper',
      audits.length === 1 && meta.reason === '本人手机丢失,已电话核实' && meta.email === tgt.email && meta.wasSuper === false, JSON.stringify(meta));
    check('  审计的操作人 = 发起者,归在租户名下', audits[0]?.actorLabel === actor.email && audits[0]?.tenantId === tenantA.id);
    const notice = await inbox(tenantA.id, tgt.id);
    check('  被重置的本人收到通知,正文带原因、不带 markdown', notice.length === 1 && notice[0].title === '你的两步验证已被重置'
      && notice[0].body.includes('本人手机丢失,已电话核实') && !/\*\*|`/.test(notice[0].body), `实际 ${notice.length}`);
    check('  别人没有被通知(重置通知只给本人)', (await inbox(tenantA.id, mgr1.id, tgt.email)).length === 0);

    const again = await reset(actor, tgt.id, '再点一次');
    check('④-b 对已经没开 2FA 的目标再重置 → 明确提示,不算成功', again.status === 400 && errOf(again) === RESET_NOT_ENABLED, `status=${again.status} ${errOf(again)}`);
    check('  不写第二条审计、不发第二条通知', (await resetAudits(tgt.id)).length === 1 && (await inbox(tenantA.id, tgt.id)).length === 1);
  }
  {
    const t2 = await mkOp({ tenantId: tenantA.id, tag: 'tgt-reason', roleId: plainRoleA.id, twoFactor: true });
    for (const reason of [undefined, '', '   ', '\n\t']) {
      const r = await reset(actor, t2.id, reason);
      check(`④-c 原因 ${JSON.stringify(reason ?? '(没传)')} → 400「${RESET_REASON_REQUIRED}」`, r.status === 400 && errOf(r) === RESET_REASON_REQUIRED, `status=${r.status} ${errOf(r)}`);
    }
    const st = await opState(t2.id);
    check('  被拒的请求什么都没动:2FA 仍开着、会话还在、没有审计', st.twoFactorEnabled && (await sessionCount(t2.id)) === 1 && (await resetAudits(t2.id)).length === 0);

    const np = await reset(noPerm, t2.id, '试试');
    check('④-d 没有 operators.manage 的人 → 403', np.status === 403, `status=${np.status} ${errOf(np)}`);
    check('  也什么都没动', (await opState(t2.id)).twoFactorEnabled);
    const missing = await reset(actor, `no-such-${stamp}`, '试试');
    check('目标不存在 → 404', missing.status === 404, `status=${missing.status}`);
  }
  {
    const tSuper = await mkOp({ tenantId: tenantA.id, tag: 'tgt-super', isSuper: true, twoFactor: true });
    const nonSuper = await reset(actor, tSuper.id, '想重置超管');
    check('④-e 非超管不能重置超管 → 403', nonSuper.status === 403, `status=${nonSuper.status} ${errOf(nonSuper)}`);
    check('  超管的 2FA 没被动', (await opState(tSuper.id)).twoFactorEnabled && (await resetAudits(tSuper.id)).length === 0);

    const self = await reset(actor, actor.id, '重置我自己');
    check('④-f 不能重置自己 → 400', self.status === 400 && /不能重置自己/.test(errOf(self)), `status=${self.status} ${errOf(self)}`);
    const selfSuper = await reset(actorSuper, actorSuper.id, '超管重置自己');
    check('  超管也不能重置自己(他连自己关都关不了,所以才需要另一个人)', selfSuper.status === 400 && (await opState(actorSuper.id)).twoFactorEnabled);

    const uTarget = await mkOp({ tenantId: tenantB.id, tag: 'tgt-other-tenant', roleId: mgrRoleB.id, twoFactor: true });
    const cross = await reset(actor, uTarget.id, '跨租户');
    check('④-g 跨租户 → 403「无权操作」,对方 2FA 没动', cross.status === 403 && errOf(cross) === '无权操作' && (await opState(uTarget.id)).twoFactorEnabled, `status=${cross.status} ${errOf(cross)}`);
    const pTarget = await mkOp({ tenantId: null, tag: 'platform-tgt', twoFactor: true });
    const toPlatform = await reset(actor, pTarget.id, '租户管理员想动平台账号');
    check('④-g 租户管理员不能动平台账号 → 403,平台账号 2FA 没动', toPlatform.status === 403 && (await opState(pTarget.id)).twoFactorEnabled);

    // 超管可以重置超管;被重置的超管下次登录会被重新强制
    await prisma.operatorSession.create({ data: { operatorId: tSuper.id, tokenHash: sha256(`tsuper2-${stamp}`), expiresAt: new Date(Date.now() + 3_600_000) } });
    const ok = await reset(actorSuper, tSuper.id, '超管手机丢失');
    check('④-h 超管可以重置另一位超管 → 200', ok.status === 200, `status=${ok.status} ${errOf(ok)}`);
    const a = await resetAudits(tSuper.id);
    check('  审计 wasSuper = true;会话全删;本人收到「重新登录后需要先绑定」的通知',
      a.length === 1 && ((a[0].metadata ?? {}) as Record<string, unknown>).wasSuper === true && (await sessionCount(tSuper.id)) === 0
      && (await inbox(tenantA.id, tSuper.id)).some((n) => n.body.includes('重新登录后需要先绑定新的两步验证')));
    const lr = await login(tSuper.email, { ip: ipPlain() });
    const tok = tokenFromSetCookie(lr.setCookie);
    check('  被重置的超管用密码即可登录(2FA 已清空,不再要动态码)', lr.status === 200 && !!tok, `status=${lr.status} ${errOf(lr)}`);
    if (tok) {
      const home = await page('/admin', tok);
      check('④-h 重置不是绕过强制的通道:他一登录又被弹去重新绑定', home.location === '/admin/security', `location=${home.location}`);
    }
  }
  {
    // 并发:两个人同时重置同一个目标,只有先到的那个落审计 / 通知
    const t3 = await mkOp({ tenantId: tenantA.id, tag: 'tgt-race', roleId: plainRoleA.id, twoFactor: true });
    const [r1, r2] = await Promise.all([reset(actor, t3.id, '并发 A'), reset(actorSuper, t3.id, '并发 B')]);
    const codes = [r1.status, r2.status].sort();
    check('④-i 并发重置:一个 200、一个 400(后到的发现已经没开了)', codes[0] === 200 && codes[1] === 400, `${r1.status}/${r2.status}`);
    check('  审计与通知各只有一条', (await resetAudits(t3.id)).length === 1 && (await inbox(tenantA.id, t3.id)).length === 1);
  }

  console.log('④ 替人重置两步验证:平台侧');
  {
    const pSuper = await mkOp({ tenantId: null, tag: 'platform-super', isSuper: true, twoFactor: true });
    const pTgt = await mkOp({ tenantId: null, tag: 'platform-tgt2', twoFactor: true });
    const r = await reset(pSuper, pTgt.id, '平台运营手机丢失');
    check('④-j 平台超管替平台账号重置 → 200', r.status === 200, `status=${r.status} ${errOf(r)}`);
    const a = await resetAudits(pTgt.id);
    check('  审计归在平台(租户为 null)、没有站内信(平台操作员只有审计)', a.length === 1 && a[0].tenantId === null
      && (await prisma.notification.count({ where: { audience: 'OPERATOR', targetUserId: pTgt.id } })) === 0);
    // 租户管理员(有 operators.manage)对平台账号:已在 ④-g 验过;平台账号对租户账号:
    const tenantTarget = await mkOp({ tenantId: tenantA.id, tag: 'tgt-from-platform', roleId: plainRoleA.id, twoFactor: true });
    const cross = await reset(pSuper, tenantTarget.id, '平台想动租户账号');
    check('④-j 平台账号不能重置租户账号 → 403「无权操作」', cross.status === 403 && errOf(cross) === '无权操作' && (await opState(tenantTarget.id)).twoFactorEnabled);
  }

  console.log('④ 回归:PATCH 三道闸改走共用判定后,话术与状态码一字不变');
  {
    const sup = await mkOp({ tenantId: tenantA.id, tag: 'patch-super', isSuper: true, twoFactor: true });
    const other = await mkOp({ tenantId: tenantB.id, tag: 'patch-other', roleId: mgrRoleB.id });
    const patch = (who: { token: string }, id: string) => call(`/api/admin/operators/${id}`, { name: 'x' }, { token: who.token, method: 'PATCH' });
    const p1 = await patch(actor, sup.id);
    check('PATCH 非超管改超管 → 403「无权修改超级管理员」', p1.status === 403 && errOf(p1) === '无权修改超级管理员', `${p1.status} ${errOf(p1)}`);
    const p2 = await patch(actor, actor.id);
    check('PATCH 改自己 → 400「不能修改自己的账号(请联系其他管理员)」', p2.status === 400 && errOf(p2) === '不能修改自己的账号(请联系其他管理员)', `${p2.status} ${errOf(p2)}`);
    const p3 = await patch(actor, other.id);
    check('PATCH 跨租户 → 403「无权操作」', p3.status === 403 && errOf(p3) === '无权操作', `${p3.status} ${errOf(p3)}`);
  }

  // 站内信 / 审计文案没有 markdown 记号:抽查本轮产生的全部通知
  const allNotices = await prisma.notification.findMany({ where: { tenantId: { in: [tenantA.id, tenantB.id] }, audience: 'OPERATOR' } });
  check('本轮产生的全部操作员站内信都不带 markdown 记号', allNotices.length > 10 && allNotices.every((n) => !/\*\*|`/.test(n.title + n.body)), `共 ${allNotices.length} 条`);

  if (failed > 0) throw new Error(`${failed} 条断言失败`);
  console.log('\n全部通过');
}

runE2E(main, '操作员账号安全 HTTP E2E');
