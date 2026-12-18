// AI 客服接入 + 系统配置拆 Tab 的实机验收夹具(betting_test 专用)。
//
// 验的是**只有肉眼能看见的那一层**:
//   · `/admin/support` 新页存不存在、菜单里点不点得到、未配齐时那条警示说得对不对;
//   · `/admin/config` 四个 Tab 的顺序与命名、每个 Tab 里真的是它该有的那块;
//   · 「风险与额度」里四道资金闸齐不齐,以及「留空 ≠ 填 0」那句话说清楚了没有。
//
// 单测只能证明组件被 import 了,证明不了它在页面上长成什么样(纪律:渲染 = 不看也知道)。
// 配方见 docs/operations.md「后台页面的实机验收」。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = 'fx-support';

async function main() {

  // 这两页都是租户专属(页面自带 `side: 'tenant'` 闸)—— **必须用租户操作员**,平台超管会被重定向走。
  const slug = `${TAG}-${Date.now()}`;
  const tenant = await prisma.tenant.create({
    data: { slug, name: '客服验收租户', defaultCurrency: 'USDT', config: {} },
  });

  const role = await prisma.adminRole.create({
    data: { tenantId: tenant.id, name: `${TAG}-role`, permissions: ['settings.manage'] },
  });
  const op = await prisma.operator.create({
    data: {
      tenantId: tenant.id, email: `${slug}@example.com`, name: '验收员',
      passwordHash: 'x'.repeat(60), roleId: role.id, isSuper: true,
    },
  });

  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: {
      operatorId: op.id,
      tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });

  console.log('租户 slug :', slug);
  console.log('租户 id   :', tenant.id);
  console.log('cookie    : bs_admin_session=' + token);
  console.log('');
  console.log('清理:npx tsx scripts/fixtures-support-config-browser.ts --clean ' + slug);
}

async function clean(slug: string) {
  const t = await prisma.tenant.findUnique({ where: { slug } });
  if (!t) { console.log('没有这个租户,跳过'); return; }
  const ops = await prisma.operator.findMany({ where: { tenantId: t.id }, select: { id: true } });
  // OperatorSession 没有 tenant 关系,**删租户不会级联**,必须显式先删(配方里点名的坑)。
  await prisma.operatorSession.deleteMany({ where: { operatorId: { in: ops.map((o) => o.id) } } });
  await prisma.operator.deleteMany({ where: { tenantId: t.id } });
  await prisma.adminRole.deleteMany({ where: { tenantId: t.id } });
  await prisma.tenant.delete({ where: { id: t.id } });
  console.log('已清理', slug);
}

const args = process.argv.slice(2);
(args[0] === '--clean' ? clean(args[1]) : main())
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
