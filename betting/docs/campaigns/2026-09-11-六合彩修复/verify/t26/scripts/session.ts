// T26 实机夹具:在 betting_test **自建一个租户**(不碰共享的 test1),租户时区 UTC+8(config.timezone = 480),
// 造若干笔「打款存疑·待核实」的提现单(每笔挂在一个独立玩家名下,玩家名 = t26-<标签>,页面上按它找行),
// 再铸一个租户超管 + 程序化会话(不涉及密码)。
//
// 用法(DATABASE_URL 必须是 betting_test):
//   npx tsx session.ts --mk <标签...>   建租户(若无)+ 为每个标签造一笔存疑单 + 输出会话 token
//   npx tsx session.ts --show           只读:夹具租户里每笔提现的 状态 / 人工标记已付的证明原值
//   npx tsx session.ts --clean          整租户删掉(不级联的表先按租户 id 删)
// 仓库内相对路径:本文件在 tsconfig 的 `**/*.ts` 扫描面里,绝对路径换个检出位置 tsc 就红
import crypto from 'node:crypto';
import { prisma } from '../../../../../../src/lib/prisma';

const SLUG = 't26-verify-2026-09-13';
const EMAIL = 't26-verify-2026-09-13@e2e.local';

async function clean() {
  const t = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (!t) { console.log('没有夹具租户,无事可做'); return; }
  console.log(`夹具租户 id = ${t.id}`);
  const where = { tenantId: t.id };
  const counts = {
    audit: (await prisma.auditLog.deleteMany({ where })).count,
    analytics: (await prisma.analyticsEvent.deleteMany({ where })).count,
    notification: (await prisma.notification.deleteMany({ where })).count,
    dispatch: (await prisma.eventDispatch.deleteMany({ where })).count,
    riskFlag: (await prisma.riskFlag.deleteMany({ where })).count,
    tx: (await prisma.transaction.deleteMany({ where })).count,
    user: (await prisma.user.deleteMany({ where })).count,
    operator: (await prisma.operator.deleteMany({ where })).count,
  };
  await prisma.tenant.delete({ where: { id: t.id } });
  const left = await prisma.tenant.count({ where: { slug: SLUG } });
  console.log(JSON.stringify({ deleted: counts, tenantLeft: left }));
}

async function main() {
  if (!/betting_test/.test(process.env.DATABASE_URL || '')) throw new Error('只许连 betting_test');
  if (process.argv.includes('--clean')) return clean();
  if (process.argv.includes('--show')) {
    const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: SLUG } });
    const rows = await prisma.transaction.findMany({
      where: { tenantId: t.id, type: 'WITHDRAWAL' }, orderBy: { createdAt: 'asc' },
      select: { status: true, payoutStatus: true, metadata: true, user: { select: { username: true } } },
    });
    console.log(JSON.stringify({ tenantTz: (t.config as { timezone?: number }).timezone, rows: rows.map((r) => ({
      user: r.user.username, status: r.status, payoutStatus: r.payoutStatus,
      manualPayout: (r.metadata as Record<string, unknown>)?.manualPayout ?? null,
    })) }, null, 2));
    return;
  }
  const i = process.argv.indexOf('--mk');
  const labels = i >= 0 ? process.argv.slice(i + 1).filter((x) => !x.startsWith('--')) : [];
  const tenant = await prisma.tenant.upsert({
    where: { slug: SLUG }, update: { config: { timezone: 480 } },
    create: { slug: SLUG, name: 'T26 验收租户', config: { timezone: 480 } },
  });
  let n = 0;
  for (const label of labels) {
    const user = await prisma.user.create({ data: { tenantId: tenant.id, username: `t26-${label}`, passwordHash: 'x'.repeat(60) } });
    const hash = `0x${crypto.randomBytes(32).toString('hex')}`;
    await prisma.transaction.create({ data: {
      tenantId: tenant.id, userId: user.id, type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: 3300n,
      network: 'ARBITRUM_SEPOLIA', toAddress: '0x000000000000000000000000000000000000dEaD',
      payoutTokenContract: '0x75faf114eafb1bdbe2f0316df893fd58ce46aa4d', payoutTokenDecimals: 6,
      metadata: { netCents: '3300', feeCents: '0' }, payoutStatus: 'DISPUTED', txHash: hash,
    } as never });
    n++;
  }
  const op = await prisma.operator.upsert({
    where: { email: EMAIL }, update: {},
    create: { email: EMAIL, tenantId: tenant.id, isSuper: true, passwordHash: 'x-not-a-login', name: 'T26 验收' },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 6 * 3_600_000) },
  });
  console.log(JSON.stringify({ tenantId: tenant.id, made: n, token }));
}
main().catch(async (e) => { console.error(e); await clean().catch(() => {}); process.exitCode = 1; }).finally(() => prisma.$disconnect());
