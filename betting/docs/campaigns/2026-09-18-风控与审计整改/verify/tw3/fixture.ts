// TW3 实机夹具:自建一个一次性租户 + 4 个后台操作员 + 程序化会话,只连 betting_test。
// 用法(经 run-with-test-env.mjs 注入库址):
//   tsx fixture.ts up <token 输出文件>   建夹具(先 down 一遍)
//   tsx fixture.ts bulk <n>              给租户再塞 n 条「平台发给全体运营」的通知(测超过 50 条未读)
//   tsx fixture.ts risk <n>              给租户造 n 条待处理风控告警(顶栏「风控待处理」用)
//   tsx fixture.ts down                  按租户 / 前缀清干净并回查残留(含「任何带 tenantId 列的表」的全表扫描)
// 不涉及密码:会话程序化签发(口径照抄 src/lib/adminSession.ts)。passwordHash 是占位串,
// 所以「连错密码」的锁号实验里每一次尝试都必然是错的。
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

const url = process.env.DATABASE_URL ?? '';
if (!/\/betting_test(\?|$)/.test(url)) {
  console.error('拒绝运行:DATABASE_URL 不是 betting_test');
  process.exit(2);
}
const prisma = new PrismaClient();
const PREFIX = 'tw3fx-';
const SLUG = 'tw3fx-probe';

async function residue(tenantId: string | null): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  out.operators = await prisma.operator.count({ where: { email: { startsWith: PREFIX } } });
  out.roles = await prisma.adminRole.count({ where: { name: { startsWith: PREFIX } } });
  out.sessions = await prisma.operatorSession.count({ where: { operator: { email: { startsWith: PREFIX } } } });
  out.tenants = await prisma.tenant.count({ where: { slug: SLUG } });
  if (tenantId) {
    // 任何带 tenantId 列的表里,属于这个租户的行(通知 / 审计 / 风控告警 / 玩家 / 埋点 / 上报队列……)
    const cols = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
      `SELECT c.table_name FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
        WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' AND t.table_type = 'BASE TABLE'`,
    );
    for (const { table_name } of cols) {
      const rows = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*)::bigint AS n FROM "${table_name}" WHERE "tenantId" = $1`, tenantId);
      const n = Number(rows[0]?.n ?? 0);
      if (n > 0) out[`tenantId@${table_name}`] = n;
    }
  }
  return out;
}

async function down(): Promise<void> {
  const tenant = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  const ops = await prisma.operator.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } });
  const opIds = ops.map((o) => o.id);
  if (tenant) {
    await prisma.notificationRead.deleteMany({ where: { readerId: { in: opIds } } });
    await prisma.notification.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.riskFlag.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.auditLog.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
  }
  await prisma.operatorSession.deleteMany({ where: { operatorId: { in: opIds } } });
  await prisma.operatorLoginEvent.deleteMany({ where: { operatorId: { in: opIds } } });
  await prisma.operator.deleteMany({ where: { email: { startsWith: PREFIX } } });
  await prisma.adminRole.deleteMany({ where: { name: { startsWith: PREFIX } } });
  if (tenant) await prisma.tenant.delete({ where: { id: tenant.id } });
  const left = await residue(tenant?.id ?? null);
  const dirty = Object.entries(left).filter(([, n]) => n > 0);
  console.log('清理后残留', JSON.stringify(left));
  if (dirty.length) process.exit(1);
}

async function up(outFile: string): Promise<void> {
  await down();
  const tenant = await prisma.tenant.create({ data: { slug: SLUG, name: 'tw3fx 探针租户' } });
  const opsRole = await prisma.adminRole.create({ data: { tenantId: tenant.id, name: `${PREFIX}权限与审计`, permissions: ['operators.manage', 'audit.view'] } });
  const noKeysRole = await prisma.adminRole.create({ data: { tenantId: tenant.id, name: `${PREFIX}无权限键`, permissions: [] } });
  const specs = [
    { key: 'tenantSuper', tenantId: tenant.id, isSuper: true, roleId: null as string | null, twoFactorEnabled: true },
    { key: 'tenantOps', tenantId: tenant.id, isSuper: false, roleId: opsRole.id, twoFactorEnabled: false },
    { key: 'tenantNoKeys', tenantId: tenant.id, isSuper: false, roleId: noKeysRole.id, twoFactorEnabled: false },
    { key: 'platformSuper', tenantId: null as string | null, isSuper: true, roleId: null as string | null, twoFactorEnabled: true },
  ];
  const tokens: Record<string, string> = {};
  const emails: Record<string, string> = {};
  for (const s of specs) {
    // 邮箱**必须全小写**:登录接口会把输入规范化成小写再查,存了大写的账号永远登不进(锁号实验会拿到「查无此人」)。
    const email = `${PREFIX}${s.key}@fixture.test`.toLowerCase();
    const op = await prisma.operator.create({
      data: { email, passwordHash: 'x', tenantId: s.tenantId, isSuper: s.isSuper, roleId: s.roleId, twoFactorEnabled: s.twoFactorEnabled, mustChangePassword: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({
      data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 3 * 3_600_000) },
    });
    tokens[s.key] = token;
    emails[s.key] = email;
  }
  // 平台发给全体运营的两条通知(与 `sendToTenantOperators` 同形)
  for (const [title, body] of [['平台维护通知', '本周六 02:00 – 03:00 平台维护,期间后台可能短暂不可用。'], ['新版本提示', '后台新增「我的通知」入口。']] as const) {
    await prisma.notification.create({ data: { tenantId: tenant.id, audience: 'OPERATORS', senderType: 'PLATFORM', senderLabel: '平台', title, body } });
  }
  writeFileSync(outFile, JSON.stringify({ tokens, emails, tenantId: tenant.id }), { mode: 0o600 });
  console.log('夹具已建:', Object.keys(tokens).join(', '));
}

async function bulk(n: number): Promise<void> {
  const tenant = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (!tenant) throw new Error('夹具租户不存在,先 up');
  await prisma.notification.createMany({
    data: Array.from({ length: n }, (_, i) => ({ tenantId: tenant.id, audience: 'OPERATORS', senderType: 'PLATFORM', senderLabel: '平台', title: `批量通知 ${i + 1}`, body: '用于验证超过 50 条未读时角标与「全部已读」是同一个口径。' })),
  });
  console.log(`已加 ${n} 条`);
}

async function risk(n: number): Promise<void> {
  const tenant = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (!tenant) throw new Error('夹具租户不存在,先 up');
  const player = await prisma.user.create({ data: { tenantId: tenant.id, username: `${PREFIX}p1`, passwordHash: 'x' } });
  await prisma.riskFlag.createMany({ data: Array.from({ length: n }, () => ({ tenantId: tenant.id, userId: player.id, type: 'large_bet', severity: 'LOW' as const })) });
  console.log(`已造 ${n} 条待处理风控告警`);
}

const [mode, arg] = process.argv.slice(2);
(mode === 'up' ? up(arg) : mode === 'bulk' ? bulk(Number(arg)) : mode === 'risk' ? risk(Number(arg)) : down())
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
