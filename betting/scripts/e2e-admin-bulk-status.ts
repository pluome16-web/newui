// 后台批量封禁 / 解封 · 服务层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-09-06-tenant-user-list.md` §3.6 / §8。
//
// ── 这里验的,源码守卫全都证明不了 ────────────────────────────────────────
// 守卫能证明「查询里写了 tenantId」「跳过了已是目标状态的人」;只有真跑一遍才能证明
// **跑完之后世界是对的**:
//   ① 他租的玩家真的一根汗毛都没动(守卫只看得见 where 里有那个词,看不见结果);
//   ② 幂等:同一批投两次,第二次一个人都不改、**也不多写一条审计**;
//   ③ 审计逐人落、且用的是与单个封禁**同一个 action 名** —— 审计页按 targetId 查
//      "这个人被谁封过"时,那段历史才连得起来;
//   ④ 解封是封禁的**逆操作**,一键回到原状(这是"不走审批"这个决定成立的前提)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-admin-bulk-status.ts
import { prisma } from '../src/lib/prisma';
import { hashPassword } from '../src/lib/auth';
import { bulkSetUserStatus } from '../src/lib/adminUserBulk';
import { fixtureTenant } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const TAG = 'e2e-bulkstatus';
const ACTOR = 'ops@e2e.test';

async function mkUser(tenantId: string, suffix: string, status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') {
  return prisma.user.create({
    data: {
      tenantId,
      username: `${TAG}-${suffix}-${Date.now()}-${Math.floor(process.hrtime()[1] % 9999)}`,
      displayName: TAG, passwordHash: await hashPassword('Pass12345678'), status,
    },
  });
}

const statusOf = async (id: string) =>
  (await prisma.user.findUnique({ where: { id }, select: { status: true } }))?.status;
const auditCount = (targetId: string, action: string) =>
  prisma.auditLog.count({ where: { targetId, action } });

async function main() {
  const T = await fixtureTenant();
  // 跨租户对照:**自建、跑完删掉**。共享租户里造数据的脚本必须自己收尾,
  // 否则下一轮的红会出现在别人身上(纪律:共享夹具 = 只有我在用,是错的)。
  const other = await prisma.tenant.create({
    data: { slug: `e2e-bulk-other-${Date.now()}`, name: '跨租户对照' },
  });

  // 三个本租户玩家:两个正常、一个**本来就是封禁**(用来验"跳过")
  const a = await mkUser(T.id, 'a');
  const b = await mkUser(T.id, 'b');
  const c = await mkUser(T.id, 'c', 'SUSPENDED');
  // 一个他租玩家 —— 它的 id 会被混进请求里
  const foreign = await mkUser(other.id, 'foreign');

  // ── ① 批量封禁:本租户的动、他租的不动、已封的跳过 ──────────────────────
  const r1 = await bulkSetUserStatus({
    tenantId: T.id, userIds: [a.id, b.id, c.id, foreign.id], ban: true, actorLabel: ACTOR,
  });
  check('① 改动了 2 人(a/b),跳过 1 人(c 本来就封着)',
    r1.changed === 2 && r1.skipped === 1, `changed=${r1.changed} skipped=${r1.skipped}`);
  check('① a 已封禁', (await statusOf(a.id)) === 'SUSPENDED');
  check('① b 已封禁', (await statusOf(b.id)) === 'SUSPENDED');
  // **他租那个人一根汗毛都没动** —— 这是本脚本存在的首要理由。
  // 注意它连"报错"都不该有:越权尝试被静默跳过,报错本身就是一个探测器。
  check('① **他租玩家没被动**(混进 userIds 也不行)',
    (await statusOf(foreign.id)) === 'ACTIVE', `实际 ${await statusOf(foreign.id)}`);
  check('① 他租玩家没有审计行', (await auditCount(foreign.id, 'user.ban')) === 0);

  // ── ② 审计:逐人一条,且用的是与单个封禁同一个 action 名 ────────────────
  check('② a 有一条 user.ban 审计', (await auditCount(a.id, 'user.ban')) === 1);
  check('② b 有一条 user.ban 审计', (await auditCount(b.id, 'user.ban')) === 1);
  // 被跳过的人**不写审计** —— 写了的话他的历史里会多一条"什么也没发生"
  check('② 被跳过的 c 没有新审计', (await auditCount(c.id, 'user.ban')) === 0);
  const row = await prisma.auditLog.findFirst({ where: { targetId: a.id, action: 'user.ban' } });
  check('② 审计标了 bulk,查得出这是批量操作',
    (row?.metadata as { bulk?: boolean } | null)?.bulk === true);

  // ── ③ 幂等:同一批再投一次,一个人都不改、也不多写审计 ──────────────────
  const r2 = await bulkSetUserStatus({
    tenantId: T.id, userIds: [a.id, b.id, c.id, foreign.id], ban: true, actorLabel: ACTOR,
  });
  check('③ 重投:changed=0,三人全部落进"本来就是这个状态"',
    r2.changed === 0 && r2.skipped === 3, `changed=${r2.changed} skipped=${r2.skipped}`);
  check('③ 重投**没有多写审计**', (await auditCount(a.id, 'user.ban')) === 1);

  // ── ④ 解封是逆操作:一键回到原状 ────────────────────────────────────────
  // 这条是"不走审批"这个决定成立的前提 —— 封错了能立刻解开,所以不需要事前审批。
  const r3 = await bulkSetUserStatus({
    tenantId: T.id, userIds: [a.id, b.id, c.id], ban: false, actorLabel: ACTOR,
  });
  check('④ 解封改动 3 人', r3.changed === 3, `changed=${r3.changed}`);
  check('④ a 回到正常', (await statusOf(a.id)) === 'ACTIVE');
  check('④ c 也被解开了(它进来时就是封禁的)', (await statusOf(c.id)) === 'ACTIVE');
  check('④ 解封写的是 user.unban', (await auditCount(a.id, 'user.unban')) === 1);

  // ── ⑤ 空集合不炸、不写任何东西 ──────────────────────────────────────────
  const r4 = await bulkSetUserStatus({ tenantId: T.id, userIds: [], ban: true, actorLabel: ACTOR });
  check('⑤ 空 userIds:changed=0 skipped=0,不抛错', r4.changed === 0 && r4.skipped === 0);

  // ── 收尾:挂在「跑完」上而不是「跑绿」上 ────────────────────────────────
  // 挂在绿上的话,一次失败就把整批夹具永久留在共享租户里,而下一轮的红出现在别人身上。
  const mine = [a.id, b.id, c.id, foreign.id];
  await prisma.auditLog.deleteMany({ where: { targetId: { in: mine } } });
  await prisma.user.deleteMany({ where: { id: { in: mine } } });
  await prisma.tenant.deleteMany({ where: { id: other.id } });

  console.log(failed ? '\n✗ 有断言未通过' : '\n✓ 全部通过');
  process.exit(failed);
}

main().catch(async (e) => {
  console.error(e);
  // 异常出口也要收尾 —— 见上面那段说明
  await prisma.user.deleteMany({ where: { username: { startsWith: TAG } } }).catch(() => {});
  process.exit(1);
});
