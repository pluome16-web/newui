// Distributed self-host — instance provisioning (one-shot). Seeds THIS instance's
// single tenant + its tenant super-admin operator, then prints the onboarding
// checklist (license issuance curl for the platform side). Idempotent: re-running
// updates the operator password, never duplicates the tenant.
//
//   npm run instance:setup -- <tenant-slug> <tenant-name> <admin-email> <admin-password>
// Env: DATABASE_URL (this instance's DB); DEPLOYMENT_MODE=instance expected.

import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { readFileSync } from 'node:fs';

try {
  for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* rely on shell */ }

const [slug, name, email, password] = process.argv.slice(2);
if (!slug || !name || !email || !password) {
  console.error('用法: npm run instance:setup -- <tenant-slug> <tenant-name> <admin-email> <admin-password>');
  process.exit(1);
}

const prisma = new PrismaClient();
try {
  const existingOthers = await prisma.tenant.count({ where: { slug: { not: slug } } });
  if (existingOthers > 0) {
    console.error(`⚠️ 本库已有其它租户(${existingOthers} 个)——分布式实例应为「一实例一租户」,请确认 DATABASE_URL 指向本实例专属库。`);
    process.exit(1);
  }
  const tenant = await prisma.tenant.upsert({
    where: { slug },
    update: { name },
    create: { slug, name },
  });
  const pw = await bcrypt.hash(password, 10);
  await prisma.operator.upsert({
    where: { email },
    update: { passwordHash: pw, isSuper: true, status: 'ACTIVE', tenantId: tenant.id },
    create: { email, passwordHash: pw, name: '租户超级管理员', isSuper: true, tenantId: tenant.id },
  });

  console.log('\n✅ 实例已初始化(一实例一租户)');
  console.log(`   租户: ${name} (slug=${slug})`);
  console.log(`   后台: <本实例域名>/admin/login  账号 ${email}`);
  console.log('\n—— 接入中心还需(平台侧执行,用中心专属 CENTRAL_ADMIN_SECRET,勿下发给实例)——');
  console.log(`1. 签发 license(在中心侧执行):`);
  console.log(`   curl -X POST $CENTER_URL/api/central/license -H "x-central-admin-secret: $CENTRAL_ADMIN_SECRET" \\`);
  console.log(`     -H "content-type: application/json" -d '{"action":"issue","instanceId":"<INSTANCE_ID>","tenantSlug":"${slug}","days":365}'`);
  console.log('2. 把返回 token 填入本实例 .env 的 LICENSE_KEY(实例用它作为向中心上报的身份凭证);确认 DEPLOYMENT_MODE=instance、CENTER_URL、INSTANCE_ID、CENTRAL_LICENSE_PUBLIC_KEY 已配(实例不再需要 REPORT_INGEST_SECRET)');
  console.log('3. 已运营才接入的实例:先推初始快照 → curl -X POST -H "x-watch-secret: $WATCH_TICK_SECRET" <本实例>/api/internal/snapshot');
  console.log('4. 常驻:npm run worker + npm run report:worker(+ 可选 payout:signer)');
  console.log('5. 导入 IP 地理数据集:npm run geoip:import(约 70 万行,一次几十秒)');
  console.log('   不导入不会报错,但玩家归属地对所有人恒为空 —— 后台看不到市场、按国家圈人圈不到人、');
  console.log('   画像的「市场分层」因子即使配了也不参与打分。数据集月度更新,过期会静默错判,建议每月重跑一次。');
  console.log('   部署指南页有这一项的实时自检(已导入多少条 / 多久没更新)。');
  console.log('6. 把时钟钉成 UTC(ADR-42 批二)—— **这一步需要重连才生效,漏了不会报错**:');
  console.log(`     psql "$DATABASE_URL" -c "ALTER DATABASE <本实例库名> SET timezone TO 'UTC';"`);
  console.log('   然后重启应用与常驻进程。进程侧的 TZ=UTC 已写在 ecosystem.config.js 与 .env.example 里,');
  console.log('   不走 pm2 的启动方式要自己带上。日历口径已全部改由租户时区决定,所以漏了不影响算账 ——');
  console.log('   它挡的是「以后新写的按本地时间取日期的代码跟着机器漂」。后台「服务状况」页有这两项的自检。\n');
} finally {
  await prisma.$disconnect();
}
