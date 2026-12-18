// 实机验收夹具(betting_test 专用)。造好数据 + 打印可直接用的两个 cookie。
// 配方见 `docs/operations.md`「后台页面的实机验收(测试实例 + 程序化会话)」。
//
// 全程不涉及密码:随机 token → 存 sha256 → 浏览器里设 cookie(与 Playwright 的
// storageState 同一手法)。**算子权限要按页面实际需要配全** —— 只给一半会被 pageGuard
// 重定向,而那看起来很像缺陷。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { hashPassword } from '../src/lib/auth';
import { recordLogin } from '../src/lib/loginAlert';
import { PERMISSIONS } from '../src/lib/permissions';
import type { Tenant } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = 'fx-loginalert';
const UA_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.6613.120 Safari/537.36';
const UA_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const UA_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36';

async function ipIn(country: string) {
  const r = await prisma.$queryRaw<{ startHex: string }[]>`
    SELECT "startHex" FROM "GeoIpRange" WHERE "family" = 4 AND "country" = ${country} LIMIT 1`;
  if (!r[0]) return null;
  const v = parseInt(r[0].startHex, 16) + 1;
  return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join('.');
}

async function main() {

  const slug = `${TAG}-${Date.now()}`;
  const tenant = await prisma.tenant.create({
    data: {
      slug, name: '登录提醒验收站', defaultCurrency: 'USD',
      config: {
        brandName: '验收站', timezone: 480,
        loginAlert: { enabled: true, maxPerDay: 3, knownWindowDays: 90, retentionDays: 180 },
        withdrawal: { autoApprove: true, whitelistOnly: false, addressCooldownHours: 0, resetCooldownHours: 24 },
      },
    },
  }) as Tenant;
  // `localhost:3001` 可能被历次夹具占着 —— upsert 指向本次租户(测试库,残留租户无人使用)
  await prisma.tenantDomain.upsert({
    where: { host: 'localhost:3001' },
    update: { tenantId: tenant.id },
    create: { tenantId: tenant.id, host: 'localhost:3001' },
  });

  // ── 算子:配全本次要看的页面所需的权限 ─────────────────────────────────
  const role = await prisma.adminRole.create({
    data: { tenantId: tenant.id, name: '验收角色', permissions: PERMISSIONS.map((p) => p.key) },
  });
  const op = await prisma.operator.create({
    data: {
      tenantId: tenant.id, name: '验收员', email: `${TAG}-op-${Date.now()}@example.com`,
      passwordHash: await hashPassword('unused-not-a-login-path'),
      roleId: role.id, isSuper: true,
    },
  });
  const adminToken = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: {
      operatorId: op.id,
      tokenHash: crypto.createHash('sha256').update(adminToken).digest('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });

  // ── 玩家:造出四种登录记录,让两段弹层都有内容 ─────────────────────────
  const player = await prisma.user.create({
    data: {
      tenantId: tenant.id, username: `${TAG}-player`, displayName: '验收玩家',
      passwordHash: await hashPassword('unused-not-a-login-path'),
      email: `${TAG}@example.com`, // 有邮箱但**未验证** → 站内信里应出现绑邮箱引导
    },
  });
  const playerToken = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({
    data: {
      userId: player.id,
      tokenHash: crypto.createHash('sha256').update(playerToken).digest('hex'),
      userAgent: UA_WIN, ip: '127.0.0.1',
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  // 再造一条"另一台在线设备",让上段有可下线的行
  await prisma.session.create({
    data: {
      userId: player.id, tokenHash: crypto.randomBytes(32).toString('hex'),
      userAgent: UA_MAC, ip: '203.0.113.9',
      expiresAt: new Date(Date.now() + 864e5),
    },
  });

  const ipA = await ipIn('CN');
  const ipB = await ipIn('AU');
  // ① 基线(不提醒)② 换设备(新设备)③ 换国家(新地点)④ 两者都变
  await recordLogin({ tenant, userId: player.id, ip: ipA, userAgent: UA_WIN, baselineOnly: true });
  await recordLogin({ tenant, userId: player.id, ip: ipA, userAgent: UA_IOS, host: 'localhost:3001' });
  await recordLogin({ tenant, userId: player.id, ip: ipB, userAgent: UA_WIN, host: 'localhost:3001' });
  await recordLogin({ tenant, userId: player.id, ip: ipB, userAgent: UA_MAC, host: 'localhost:3001' });

  console.log(JSON.stringify({
    tenantId: tenant.id, slug,
    playerId: player.id, playerUsername: player.username,
    adminCookie: `bs_admin_session=${adminToken}`,
    playerCookie: `bs_session=${playerToken}`,
    ipA, ipB,
    events: await prisma.loginEvent.count({ where: { userId: player.id } }),
    notified: await prisma.loginEvent.count({ where: { userId: player.id, notifiedAt: { not: null } } }),
    notifications: await prisma.notification.count({ where: { targetUserId: player.id } }),
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
