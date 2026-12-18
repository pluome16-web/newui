// TW5 实机夹具:自建一个一次性租户 + 3 个后台操作员 + 程序化会话,只连 betting_test。
// 用法(经 run-with-test-env 注入库址,库址从主树 .env 按键名取,不落盘、不打印):
//   tsx fixture.ts up <输出文件>   建夹具(先 down 一遍);审批闸默认关着(租户配置里没有 approvals)
//   tsx fixture.ts gate on|off|partial|none 直接写租户配置:开 / 关审批闸(各类人数 1)/ 开着但「调整用户余额」是 0(单人操作条亮警示)/ 删掉 approvals 这一段
//   tsx fixture.ts rows <n>         给 A / B 各造 n 条「待审」的调整余额申请(看版面首屏用)
//   tsx fixture.ts mix             造「页签总条数 ≠ 角标」的场景(闸要先 gate on):A 提交 5 张(2 张没人批 · 2 张 B 已批过一次还差人 · 1 张执行中),B 提交 2 张没人批
//   tsx fixture.ts down             按租户 / 前缀清干净并回查残留(含「任何带 tenantId 列的表」的全表扫描)
// A / B = 同一个角色(审批 + 管理租户设置 + 调整余额),C = 没有任何审批权限的角色。
// 不涉及密码:会话程序化签发(口径照抄 src/lib/adminSession.ts);邮箱全小写;都设了 twoFactorEnabled。
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

const url = process.env.DATABASE_URL ?? '';
if (!/\/betting_test(\?|$)/.test(url)) {
  console.error('拒绝运行:DATABASE_URL 不是 betting_test');
  process.exit(2);
}
const prisma = new PrismaClient();
const PREFIX = 'tw5fx-';
const SLUG = 'tw5fx-probe';

async function residue(tenantId: string | null): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  out.operators = await prisma.operator.count({ where: { email: { startsWith: PREFIX } } });
  out.roles = await prisma.adminRole.count({ where: { name: { startsWith: PREFIX } } });
  out.sessions = await prisma.operatorSession.count({ where: { operator: { email: { startsWith: PREFIX } } } });
  out.tenants = await prisma.tenant.count({ where: { slug: SLUG } });
  if (tenantId) {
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
    await prisma.approvalRequest.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.auditLog.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
  }
  await prisma.operatorSession.deleteMany({ where: { operatorId: { in: opIds } } });
  await prisma.operatorLoginEvent.deleteMany({ where: { operatorId: { in: opIds } } });
  await prisma.operator.deleteMany({ where: { email: { startsWith: PREFIX } } });
  await prisma.adminRole.deleteMany({ where: { name: { startsWith: PREFIX } } });
  if (tenant) await prisma.tenant.delete({ where: { id: tenant.id } });
  const left = await residue(tenant?.id ?? null);
  console.log('清理后残留', JSON.stringify(left));
  if (Object.values(left).some((n) => n > 0)) process.exit(1);
}

async function up(outFile: string): Promise<void> {
  await down();
  const tenant = await prisma.tenant.create({ data: { slug: SLUG, name: 'tw5fx 探针租户' } });
  const reviewer = await prisma.adminRole.create({ data: { tenantId: tenant.id, name: `${PREFIX}审批员`, permissions: ['approvals.review', 'settings.manage', 'users.adjust'] } });
  const plain = await prisma.adminRole.create({ data: { tenantId: tenant.id, name: `${PREFIX}无审批权`, permissions: ['audit.view'] } });
  const specs = [
    { key: 'A', roleId: reviewer.id }, { key: 'B', roleId: reviewer.id }, { key: 'C', roleId: plain.id },
  ];
  const tokens: Record<string, string> = {};
  const emails: Record<string, string> = {};
  const ids: Record<string, string> = {};
  for (const s of specs) {
    const email = `${PREFIX}${s.key}@fixture.test`.toLowerCase();
    const op = await prisma.operator.create({
      data: { email, passwordHash: 'x', tenantId: tenant.id, isSuper: false, roleId: s.roleId, twoFactorEnabled: true, mustChangePassword: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({
      data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 3 * 3_600_000) },
    });
    tokens[s.key] = token; emails[s.key] = email; ids[s.key] = op.id;
  }
  await prisma.user.create({ data: { tenantId: tenant.id, username: `${PREFIX}player`, passwordHash: 'x' } });
  writeFileSync(outFile, JSON.stringify({ tokens, emails, ids, tenantId: tenant.id }), { mode: 0o600 });
  console.log('夹具已建:', Object.keys(tokens).join(', '));
}

async function gate(mode: string): Promise<void> {
  const tenant = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (!tenant) throw new Error('夹具租户不存在,先 up');
  const cfg = (tenant.config ?? {}) as Record<string, unknown>;
  if (mode === 'none') delete cfg.approvals;
  else if (mode === 'partial') cfg.approvals = { enabled: true, required: { 'user.adjust': 0, 'control.relax': 1, 'withdrawal.approve': 1 } };
  else cfg.approvals = { enabled: mode === 'on', required: { 'user.adjust': 1, 'control.relax': 1, 'withdrawal.approve': 1 } };
  await prisma.tenant.update({ where: { id: tenant.id }, data: { config: cfg as object } });
  console.log('审批闸配置已写:', mode);
}

async function rows(n: number): Promise<void> {
  const tenant = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (!tenant) throw new Error('夹具租户不存在,先 up');
  const ops = await prisma.operator.findMany({ where: { tenantId: tenant.id, email: { in: [`${PREFIX}a@fixture.test`, `${PREFIX}b@fixture.test`] } } });
  const player = await prisma.user.findFirstOrThrow({ where: { tenantId: tenant.id } });
  let k = 0;
  for (const op of ops) {
    for (let i = 0; i < n; i += 1) {
      k += 1;
      const targetId = `tw5-target-${k}`;
      const payload = { userId: player.id, username: player.username, currency: 'USD', amount: '1.00', opRef: `tw5-op-${k}`, reason: `TW5 版面 #${k}` };
      await prisma.approvalRequest.create({
        data: {
          tenantId: tenant.id, actionKey: 'user.adjust', dedupeKey: `id:${targetId}`, activeDedupeKey: `id:${targetId}`,
          payload, payloadHash: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
          targetType: 'User', targetId, requestedBy: op.id, requestedByLabel: op.email, requiredCount: 1,
          createdAt: new Date(Date.now() - k * 60_000),
        },
      });
    }
  }
  console.log(`已造 ${k} 条待审`);
}

async function mix(): Promise<void> {
  const tenant = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (!tenant) throw new Error('夹具租户不存在,先 up');
  const a = await prisma.operator.findFirstOrThrow({ where: { tenantId: tenant.id, email: `${PREFIX}a@fixture.test` } });
  const b = await prisma.operator.findFirstOrThrow({ where: { tenantId: tenant.id, email: `${PREFIX}b@fixture.test` } });
  const player = await prisma.user.findFirstOrThrow({ where: { tenantId: tenant.id } });
  let k = 0;
  const make = async (by: { id: string; email: string }, status: 'PENDING' | 'EXECUTING', approvedBy: string[], requiredCount: number) => {
    k += 1;
    const targetId = `tw5-mix-${k}`;
    const payload = { userId: player.id, username: player.username, currency: 'USD', amount: '1.00', opRef: `tw5-mix-op-${k}`, reason: `TW5 角标 #${k}` };
    await prisma.approvalRequest.create({
      data: {
        tenantId: tenant.id, actionKey: 'user.adjust', dedupeKey: `id:${targetId}`, activeDedupeKey: `id:${targetId}`,
        payload, payloadHash: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
        targetType: 'User', targetId, requestedBy: by.id, requestedByLabel: by.email, approvedBy, requiredCount, status,
        executingAt: status === 'EXECUTING' ? new Date() : null, createdAt: new Date(Date.now() - k * 60_000),
      },
    });
  };
  for (let i = 0; i < 2; i += 1) await make(a, 'PENDING', [], 1);
  for (let i = 0; i < 2; i += 1) await make(a, 'PENDING', [b.id], 2);
  await make(a, 'EXECUTING', [b.id], 1);
  for (let i = 0; i < 2; i += 1) await make(b, 'PENDING', [], 1);
  console.log(`已造 ${k} 条(A 提交 5:2 没人批 / 2 B 批过还差人 / 1 执行中;B 提交 2)`);
}

const [mode, arg] = process.argv.slice(2);
(mode === 'up' ? up(arg) : mode === 'gate' ? gate(arg) : mode === 'rows' ? rows(Number(arg)) : mode === 'mix' ? mix() : down())
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
