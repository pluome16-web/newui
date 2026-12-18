// 「跑完了但没干成事」实机验收夹具(betting_test 专用)。
//
// 验的是**只有肉眼能看见的那一层**:黄灯长什么样、那句话运营看不看得懂、
// 「延迟」与「没干成」两种黄能不能分开、告警条有没有告诉人下一步该做什么。
// 单测只能证明谓词返回了非 null,证明不了那句话到了页面上是否成立(纪律:渲染 = 不看也知道)。
//
// 配方见 docs/operations.md「后台页面的实机验收」。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { EPOCH_ALERT_KEY } from '../src/lib/cryptogameRecon';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = 'fx-cron';

/** 直接写 `SystemState['cron:<key>']`,模拟调度器跑完一轮之后的落库形态。 */
async function putCron(key: string, value: unknown, ranMinutesAgo: number) {
  const k = `cron:${key}`;
  const updatedAt = new Date(Date.now() - ranMinutesAgo * 60_000);
  const data = { key: k, value: typeof value === 'string' ? value : JSON.stringify(value), updatedAt };
  await prisma.systemState.upsert({ where: { key: k }, update: data, create: data });
}

async function main() {

  // 平台级操作员(tenantId=null + isSuper):定时任务列表是平台视图,租户管理员看不到它
  const role = await prisma.adminRole.findFirst({ where: { tenantId: null, name: `${TAG}-role` } })
    ?? await prisma.adminRole.create({ data: { tenantId: null, name: `${TAG}-role`, permissions: [] } });
  const op = await prisma.operator.create({
    data: {
      tenantId: null, email: `${TAG}-${Date.now()}@example.com`, name: '验收员',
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

  // ── 四种状态各造一条,**摆在同一页上对比** ────────────────────────────────
  // 分开看每一种都"像那么回事";要看出的是它们并排时能不能一眼分辨。

  // ① 降级:对方接口挂了(本批的主角)
  await putCron('cryptogame-order-pull', {
    ok: true, ranAt: new Date().toISOString(),
    summary: { ingest: { error: 'connect ETIMEDOUT 10.0.0.5:443' }, pruned: { deleted: 4 } },
    degraded: '注单拉取失败(connect ETIMEDOUT 10.0.0.5:443)',
  }, 30);

  // ② 降级:钱没发到人手上(营销侧同类,证明这不是三方独有的毛病)
  await putCron('promo-sweep-settle', {
    ok: true, ranAt: new Date().toISOString(),
    summary: { failed: 2, tenantErrors: 0, budgetUnconfigured: 1, firstError: 'u_abc: budget row missing' },
    degraded: '2 人该拿返现没拿到(不会自动补),首例:u_abc: budget row missing;1 条规则没配预算 → 停发中',
  }, 5);

  // ③ 延迟:另一种黄灯 —— 它会自愈,不该和上面两条长得一样。
  //    **要落在 overdue 与 dead 之间**:1 小时的任务 → 逾期 121 分钟起、停止 361 分钟起,取 150。
  //    第一版拿 15 秒的 `promo-dispatch` 配 80 分钟,直接冲过了 dead(2.5 分钟)判成「停止」,
  //    于是这一格的对比根本没造出来 —— 夹具错了而页面看起来「也挺合理」,正是最难发现的那种。
  await putCron('rebate-daily', { ok: true, ranAt: new Date().toISOString(), summary: { settled: 0 } }, 150);

  // ④ 正常:对照组。没有它就看不出黄灯是不是"每一行都黄"
  await putCron('login-event-cleanup', { ok: true, ranAt: new Date().toISOString(), summary: { deleted: 0 } }, 60);

  // ── 纪元告警:结算页顶部的第四条告警条(此前写进库就没人读)──────────────
  const epochValue = `ep-2026a -> ep-2026b @ ${new Date().toISOString()}`;
  await prisma.systemState.upsert({
    where: { key: EPOCH_ALERT_KEY },
    update: { value: epochValue }, create: { key: EPOCH_ALERT_KEY, value: epochValue },
  });

  console.log(JSON.stringify({
    adminCookie: `bs_admin_session=${token}`,
    看这两页: [
      'http://localhost:3001/admin/services  → 定时任务表:两条「跑完了但没干成」+ 一条「延迟」+ 一条「正常」',
      'http://localhost:3001/admin/provider-settlement  → 顶部第四条告警:对方账本已重置',
    ],
    判据: [
      '① 两种黄灯的文案能不能一眼分开(「跑完了但没干成:…」 vs 「延迟:…」)',
      '② 说明列有没有被截断到看不出原因(它是 ellipsis 列,要 hover 才展开)',
      '③ 纪元告警有没有说清「下一步该做什么」,而不只是报告发生了什么',
      '④ 正常那一行仍然是绿的 —— 不是所有行都黄了',
    ],
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
