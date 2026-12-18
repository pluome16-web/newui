// Banner 改版实机验收夹具(betting_test 专用)。造 3 条 banner + 打印玩家 cookie。
// 配方见 docs/operations.md「后台页面的实机验收」。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { hashPassword } from '../src/lib/auth';
import { PERMISSIONS } from '../src/lib/permissions';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = 'fx-banner';

/** 造一张纯色 PNG(1×1 放大即可 —— 验的是排版不是画质),直接进 GameImage。 */
function pngOf(hex: string): Buffer {
  // 最小合法 PNG:1×1,颜色由 IDAT 决定。用现成的 base64 模板按颜色替换太脆,
  // 改成生成 8×8 纯色 PNG 的最简实现(zlib 存储块)。
  const [r, g, b] = [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6)].map((h) => parseInt(h, 16));
  const W = 8, H = 8;
  const raw = Buffer.concat(
    Array.from({ length: H }, () => Buffer.concat([Buffer.from([0]), ...Array.from({ length: W }, () => Buffer.from([r, g, b]))])),
  );
  const zlib = require('node:zlib') as typeof import('node:zlib');
  const idat = zlib.deflateSync(raw);
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8bit, truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0)),
  ]);
}
function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}

async function main() {

  const slug = `${TAG}-${Date.now()}`;
  const tenant = await prisma.tenant.create({
    data: { slug, name: 'Banner 验收站', defaultCurrency: 'USD', config: { brandName: '验收站', timezone: 480 } },
  });
  await prisma.tenantDomain.upsert({
    where: { host: 'localhost:3001' },
    update: { tenantId: tenant.id },
    create: { tenantId: tenant.id, host: 'localhost:3001' },
  });

  const role = await prisma.adminRole.create({
    data: { tenantId: tenant.id, name: '验收角色', permissions: PERMISSIONS.map((p) => p.key) },
  });
  const op = await prisma.operator.create({
    data: {
      tenantId: tenant.id, name: '验收员', email: `${TAG}-${Date.now()}@example.com`,
      passwordHash: await hashPassword('unused'), roleId: role.id, isSuper: true,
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

  const player = await prisma.user.create({
    data: {
      tenantId: tenant.id, username: `${TAG}-player`, displayName: '验收玩家',
      passwordHash: await hashPassword('unused'),
    },
  });
  const playerToken = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({
    data: {
      userId: player.id,
      tokenHash: crypto.createHash('sha256').update(playerToken).digest('hex'),
      userAgent: 'acceptance', ip: '127.0.0.1',
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });

  // 三条 banner,颜色区分开 —— 切换时肉眼能看出换帧了
  const colors = [['E11D48', '7C3AED'], ['059669', '0891B2'], ['D97706', 'DB2777']];
  for (let i = 0; i < colors.length; i++) {
    const [light, dark] = colors[i];
    const mk = async (hex: string) => (await prisma.gameImage.create({
      data: { mimeType: 'image/png', data: pngOf(hex) },
    })).id;
    await prisma.banner.create({
      data: {
        tenantId: tenant.id, sortOrder: i, enabled: true,
        ctaHref: i === 0 ? '/vip' : null,
        imageDeskLightId: await mk(light),
        imageDeskDarkId: await mk(dark),
        imageMobLightId: await mk(light),
        imageMobDarkId: await mk(dark),
      },
    });
  }

  console.log(JSON.stringify({
    slug,
    adminCookie: `bs_admin_session=${adminToken}`,
    playerCookie: `bs_session=${playerToken}`,
    banners: await prisma.banner.count({ where: { tenantId: tenant.id } }),
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
