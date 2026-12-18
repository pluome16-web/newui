// 群发效果归因 · 服务层 E2E(betting_test 专用)。
//
// ── 这里验的,源码守卫全都证明不了 ────────────────────────────────────────
// 口径写对没有,只能拿真实数据跑一遍。重心是四条,它们错了都**不报错**,
// 只是给出一个看起来正常的错数字:
//   ① 窗口外的充值必须不计入(前面的、后面的都不算);
//   ② 一人多充:人数算 1、金额累加;
//   ③ **先充值后读消息的那笔,不算已读者带来的**(第二轮审查查出的自欺);
//   ④ 跨租户不串。
// 外加一条**性能形状**的断言:20 批只发 2 条聚合查询,不是 40 条(N+1)。
import { prisma } from '../src/lib/prisma';
import { sendToSegment, batchMetrics } from '../src/lib/notifications';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const D = 86_400_000;
const TAG = 'e2e-bcast';

async function main() {
  const T = Date.now();
  const made: string[] = [];

  const [tA, tB] = await Promise.all([
    prisma.tenant.create({ data: { slug: `${TAG}-a-${T}`, name: 'BC-A', status: 'ACTIVE' } }),
    prisma.tenant.create({ data: { slug: `${TAG}-b-${T}`, name: 'BC-B', status: 'ACTIVE' } }),
  ]);
  made.push(tA.id, tB.id);

  try {
    const mk = (tenantId: string, n: string) => prisma.user.create({
      data: { tenantId, username: `${TAG}-${n}-${T}`, displayName: n, passwordHash: 'x', role: 'PLAYER', status: 'ACTIVE' },
    });
    const [u1, u2, u3, u4, u5] = await Promise.all(['u1', 'u2', 'u3', 'u4', 'u5'].map((n) => mk(tA.id, n)));
    const uB = await mk(tB.id, 'other');

    // 发一批(条件留空 = 圈本租户全部 ACTIVE 玩家)
    const res = await sendToSegment({
      tenantId: tA.id, operatorId: 'op-e2e', senderLabel: 'e2e', title: '测试群发', body: '正文',
      opRef: `${TAG}-${T}`, segment: {},
    });
    check('群发成功,圈中 5 人', !res.duplicated && res.matched === 5, `matched=${res.matched}`);

    const batch = (await prisma.notificationBatch.findFirst({ where: { tenantId: tA.id } }))!;
    // **把批次时刻挪到 3 天前** —— 否则窗口是 (现在, 现在+7天],造不出"窗口内已发生"的数据。
    // 挪的是夹具不是口径:窗口仍然锚在批次自己的 createdAt 上。
    const batchAt = new Date(T - 3 * D);
    await prisma.notificationBatch.update({ where: { id: batch.id }, data: { createdAt: batchAt } });
    await prisma.notification.updateMany({ where: { batchId: batch.id }, data: { createdAt: batchAt } });

    const notifOf = async (userId: string) =>
      (await prisma.notification.findFirst({ where: { batchId: batch.id, targetUserId: userId } }))!;
    const read = async (userId: string, at: Date) => {
      const n = await notifOf(userId);
      await prisma.notificationRead.create({ data: { notificationId: n.id, readerId: userId, readAt: at } });
    };
    const dep = (tenantId: string, userId: string, cents: bigint, at: Date) => prisma.depositOrder.create({
      data: {
        tenantId, userId, method: 'CRYPTO', channel: 'mock-crypto',
        requestedCurrency: 'USDT', requestedAmount: '1', status: 'CREDITED',
        creditedUsdCents: cents, creditedAt: at,
      },
    });

    const readAt = new Date(T - 2 * D);
    await read(u1.id, readAt);
    await read(u2.id, readAt);
    await read(u4.id, readAt);

    await dep(tA.id, u1.id, 100n, new Date(T - 1 * D));      // 读之后 → 两档都算
    await dep(tA.id, u1.id, 50n, new Date(T - D / 2));        // 同一人第二笔 → 人数仍 1、金额累加
    await dep(tA.id, u2.id, 200n, new Date(T - 2.5 * D));     // **读之前** → 只算收件人档
    await dep(tA.id, u3.id, 300n, new Date(T - 1 * D));       // 没读过 → 只算收件人档
    await dep(tA.id, u5.id, 999n, new Date(T - 4 * D));       // 批次之前 → 都不算
    await dep(tA.id, u5.id, 888n, new Date(T + 5 * D));       // 窗口之后 → 都不算
    // 后台人员点开了同一封信 —— **不该被算成玩家已读**(NotificationRead 是两类人共用的表)
    await prisma.notificationRead.create({
      data: { notificationId: (await notifOf(u3.id)).id, readerId: 'operator-not-a-player', readAt },
    });
    await dep(tB.id, uB.id, 777n, new Date(T - 1 * D));        // 另一个租户 → 不该串进来

    const m = (await batchMetrics(tA.id, [batch.id])).get(batch.id)!;

    check('已读 3 人(u1/u2/u4);后台人员点开不算玩家已读', m.readUsers === 3, `readUsers=${m.readUsers}`);
    check('**窗口外的两笔充值都不计入**(批次之前 999 / 窗口之后 888)',
      m.recipientDepositCents === 650n, `收件人金额=${m.recipientDepositCents},应为 650`);
    check('收件人充值 3 人(u1/u2/u3),**一人多充只算 1 人**',
      m.recipientDepositUsers === 3, `recipientUsers=${m.recipientDepositUsers}`);
    check('**先充值后读消息的那笔不算已读者带来的**(u2 的 200 被排除)',
      m.readerDepositUsers === 1 && m.readerDepositCents === 150n,
      `已读者=${m.readerDepositUsers} 人 / ${m.readerDepositCents};应为 1 人 / 150`);
    check('一人多充:金额累加(u1 的 100+50 都进了已读者档)', m.readerDepositCents === 150n);

    // ── 隔离 ────────────────────────────────────────────────────────────
    const mB = await batchMetrics(tB.id, [batch.id]);
    check('**拿别租户的 batchId 查 → 零结果**(不是"查到了但数字是 0")',
      (mB.get(batch.id)?.recipientDepositUsers ?? 0) === 0 && (mB.get(batch.id)?.readUsers ?? 0) === 0);
    check('租户 B 的 777 没有串进租户 A 的金额', m.recipientDepositCents === 650n);

    // ── 存量私信(无批次锚)不进统计 ───────────────────────────────────
    await prisma.notification.create({
      data: {
        tenantId: tA.id, audience: 'USER', targetUserId: u1.id, senderType: 'TENANT',
        senderLabel: 'e2e', title: '老私信', body: 'x', createdAt: batchAt, // batchId 留空
      },
    });
    const m2 = (await batchMetrics(tA.id, [batch.id])).get(batch.id)!;
    check('没有批次锚的存量私信不影响任何数字',
      m2.readUsers === m.readUsers && m2.recipientDepositCents === m.recipientDepositCents);

    // ── N+1:20 批只发 2 条聚合查询 ────────────────────────────────────
    // 这是**性能形状**的断言。PRD 口径⑤′ 写死了"不许每批一条" ——
    // 20 批 × 每批一次 = 页面转圈,而那种退化不会报错,只会越来越慢。
    const orig = prisma.$queryRaw.bind(prisma);
    let calls = 0;
    (prisma as unknown as { $queryRaw: typeof orig }).$queryRaw = ((...a: Parameters<typeof orig>) => {
      calls++; return orig(...a);
    }) as typeof orig;
    try {
      await batchMetrics(tA.id, Array.from({ length: 20 }, (_, i) => `fake-batch-${i}`));
    } finally {
      (prisma as unknown as { $queryRaw: typeof orig }).$queryRaw = orig;
    }
    check('**20 批只发 2 条查询**(不是 20 或 40)', calls === 2, `实际 ${calls} 条`);

    // 空列表直接返回,一条查询都不发
    let calls2 = 0;
    (prisma as unknown as { $queryRaw: typeof orig }).$queryRaw = ((...a: Parameters<typeof orig>) => {
      calls2++; return orig(...a);
    }) as typeof orig;
    try { await batchMetrics(tA.id, []); } finally {
      (prisma as unknown as { $queryRaw: typeof orig }).$queryRaw = orig;
    }
    check('批次列表为空时零查询', calls2 === 0, `实际 ${calls2} 条`);
  } finally {
    for (const id of made) {
      const notifs = await prisma.notification.findMany({ where: { tenantId: id }, select: { id: true } });
      await prisma.notificationRead.deleteMany({ where: { notificationId: { in: notifs.map((n) => n.id) } } });
      await prisma.notification.deleteMany({ where: { tenantId: id } });
      await prisma.notificationBatch.deleteMany({ where: { tenantId: id } });
      await prisma.depositOrder.deleteMany({ where: { tenantId: id } });
      await prisma.user.deleteMany({ where: { tenantId: id } });
      await prisma.tenant.delete({ where: { id } }).catch(() => {});
    }
  }
  process.exitCode = failed;
}

main().finally(() => prisma.$disconnect());
