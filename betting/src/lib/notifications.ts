import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { fireAlert } from './opsAlert';
import { ATTRIBUTION_WINDOW_SQL } from './broadcastAttribution';
import { buildSegmentWhere, segmentJson, type Segment } from './segmentSpec';

// In-app notifications (站内信) + announcements (公告). All per-tenant isolated.
//   audience OPERATORS  platform -> a tenant's operators (read in backoffice)
//   audience OPERATOR   system   -> one operator of this tenant (targetUserId = Operator.id)
//   audience USERS      tenant   -> all of its players (broadcast)
//   audience USER       tenant   -> one player
// Read state lives in NotificationRead (one row per reader), so broadcasts need
// no per-user fan-out. readerId is a User.id or Operator.id (both unique cuids).
//
// ⚠️ **`OPERATOR` 与 `USER` 共用 `targetUserId` 这一列**(它没有外键,是一个纯字符串,
// 2026-09-20 T14 加这一档时刻意不改 schema)。所以**两侧的读取必须各自把 audience 钉死**:
// 玩家收件箱只读 `USERS` / `USER`,后台收件箱只读 `OPERATORS` / `OPERATOR` ——
// 少钉一边的形态是「操作员 id 恰好等于某个玩家 id」时串收件箱,而两边代码单看都对。
// 隔离两个方向各有一条守卫钉着(`test/approvalOutcome.test.ts`)。

export interface NotificationItem {
  id: string;
  title: string;
  body: string;
  senderType: string;
  senderLabel: string;
  createdAt: Date;
  read: boolean;
}

// --- sending ---------------------------------------------------------------

// Platform -> a tenant's operators.
export async function sendToTenantOperators(args: {
  tenantId: string; senderLabel: string; title: string; body: string;
}) {
  return prisma.notification.create({
    data: { tenantId: args.tenantId, audience: 'OPERATORS', senderType: 'PLATFORM', senderLabel: args.senderLabel, title: args.title, body: args.body },
  });
}

/**
 * 系统 → **本租户的某一个操作员**(2026-09-20 T14,PRD §3.4 第 3 条)。
 *
 * 此前仓库里没有这条通道:能发给运营的只有 `sendToTenantOperators`(整个租户的运营都看得到),
 * 而审批失败 / 过期 / 中断这三种结局要通知的是**提交人本人** —— 群发给全体运营的话,
 * 别人的调额被拒也会落进每个人的收件箱,几天之后这一类就没人看了,真信号被淹掉。
 *
 * 操作员 id 放 `targetUserId`(该列无外键、是纯字符串),**不改 schema**。
 */
export async function sendToOperator(args: {
  tenantId: string; operatorId: string; senderLabel: string; title: string; body: string;
}) {
  return prisma.notification.create({
    data: {
      tenantId: args.tenantId,
      audience: 'OPERATOR',
      targetUserId: args.operatorId,
      senderType: 'SYSTEM', senderLabel: args.senderLabel, title: args.title, body: args.body,
    },
  });
}

// Tenant -> its users (all, or a single targetUserId).
export async function sendToTenantUsers(args: {
  tenantId: string; senderLabel: string; title: string; body: string; targetUserId?: string;
}) {
  return prisma.notification.create({
    data: {
      tenantId: args.tenantId,
      audience: args.targetUserId ? 'USER' : 'USERS',
      targetUserId: args.targetUserId ?? null,
      senderType: 'TENANT', senderLabel: args.senderLabel, title: args.title, body: args.body,
    },
  });
}

/** 按画像圈人群发(PRD 2026-07-29 §3.6)。快照圈人 → 逐人定向行(玩家读路径零改动)+ 批次锚。
 *
 *  组合语义:维内多选 = OR,维间 = AND,某维空数组 = 该维不限。
 *  两道不可关的剔除:`status='ACTIVE'`(封禁/冻结不发)与 **`riskBand != 'high'`** ——
 *  合规红线从发钱层延伸到触达层:高风险玩家连促销消息也不定向(引擎硬闸的姊妹条款)。
 *  提交幂等:`(tenantId, opRef)` 唯一约束,重复提交/双击撞锚 → 返回 duplicated,不重发。 */
/** 圈人条件。**只有这一份** —— 走审批时提交侧要给审批人一个预估人数,
 *  另写一份 where 的话预估与实发会静默漂移(而两个数字都"看起来正常")。
 *
 *  维度清单在 `segmentSpec.ts`,与营销活动的玩家条件字段共用同一份
 *  (2026-08-05 合流:此前站内信只有价值档 + 生命周期,营销有九个)。 */
export function segmentWhere(tenantId: string, seg: Segment, now: Date = new Date()) {
  return buildSegmentWhere(tenantId, seg, now);
}

/** 提交审批时的**预估**人数。真实圈中人数以执行时快照为准(挂起期间人群会变)。 */
export function countSegment(tenantId: string, seg: Segment): Promise<number> {
  return prisma.user.count({ where: segmentWhere(tenantId, seg) });
}

export async function sendToSegment(args: {
  tenantId: string; operatorId: string; senderLabel: string; title: string; body: string;
  opRef: string; segment: Segment;
}): Promise<{ duplicated: boolean; matched: number }> {
  const users = await prisma.user.findMany({
    where: segmentWhere(args.tenantId, args.segment),
    select: { id: true },
  });

  const t0 = Date.now();
  try {
    // **显式超时**(2026-07-29 审查 P2):Prisma 交互事务默认 5s,而这里的写入量正比于圈中人数。
    // 默认值下,租户长到几千人时全量群发会开始整批超时回滚 —— 失败是响亮的(不会半发),
    // 但会在业务长大后毫无预兆地出现。给 120s 是**为当前规模买时间,不是解决方案**:
    // 到几万人级别应改为「批次落库 + 后台任务分片发信」(逐片可续跑),而不是继续加大超时。
    await prisma.$transaction(async (tx) => {
      // 批次锚先落 —— 撞唯一约束即重复提交,整个事务回滚,零封信发出。
      // **必须接住返回值**(2026-08-02 效果归因):`batch.id` 要写进每一条私信,
      // 否则批次与它发出的信之间没有任何关联,「这一批的已读率」永远算不出来。
      const batch = await tx.notificationBatch.create({
        data: {
          tenantId: args.tenantId, opRef: args.opRef, operatorId: args.operatorId, senderLabel: args.senderLabel,
          title: args.title, matchedCount: users.length,
          // 条件快照按维度键落库。2026-08-05 之前的批次是旧的复数键形状,
          // 读侧 `normalizeSegment` 认两种 —— 历史记录不改写。
          conditions: segmentJson(args.segment),
        },
      });
      // 逐人定向行(audience=USER):玩家收件箱按既有读路径可见,分块防单语句过大。
      // **batchId 与批次锚同事务写入** —— 撞幂等约束时一起回滚,不会留下"有信没批次"的孤儿。
      for (let i = 0; i < users.length; i += 1000) {
        await tx.notification.createMany({
          data: users.slice(i, i + 1000).map((u) => ({
            tenantId: args.tenantId, audience: 'USER', targetUserId: u.id,
            senderType: 'TENANT', senderLabel: args.senderLabel, title: args.title, body: args.body,
            batchId: batch.id,
          })),
        });
      }
    }, { timeout: 120_000, maxWait: 10_000 });
    // **变慢了要自己喊**(批六,2026-08-25 架构复评)。上面那段注释写着「120s 是为
    // 当前规模买时间,不是解决方案;到几万人级别应改为批次落库 + 分片发信」——
    // 而"什么时候到了那个级别"此前没有任何东西在看,只能靠人记得。
    //
    // 这条事务**全程占着一条连接**(交互事务的固有代价),池子是有限的:
    // 一次几十秒的群发在高峰期就是从资金路径手里抢走一条连接。所以判据不是
    // "有没有报错"(不会报,它会成功),是"它已经跑到多久了"。
    // 阈值 20 秒 ≈ 超时预算的六分之一:留足改造的提前量,而不是等它开始整批回滚。
    const heldMs = Date.now() - t0;
    if (heldMs > 20_000) {
      await fireAlert({
        key: 'notify-long-tx',
        severity: 'warn',
        title: '群发通知的事务已经跑得很久',
        detail: `一次群发占用事务 ${Math.round(heldMs / 1000)} 秒(圈中 ${users.length} 人)`
          + ' —— 交互事务全程占一条连接,高峰期会与资金路径抢连接。'
          + '该改成「批次落库 + 后台分片发信」了(见本函数注释)',
      }).catch(() => { /* 告警发不出去不该影响已经成功的群发 */ });
    }
  } catch (e) {
    if (typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002') {
      return { duplicated: true, matched: 0 };
    }
    throw e;
  }
  return { duplicated: false, matched: users.length };
}

/** 群发批次历史(群发页展示;效果归因以此为锚)。 */
export async function listSegmentBatches(tenantId: string, limit = 20) {
  return prisma.notificationBatch.findMany({
    where: { tenantId }, orderBy: { createdAt: 'desc' }, take: limit,
    select: { id: true, title: true, conditions: true, matchedCount: true, senderLabel: true, createdAt: true },
  });
}

// ── 效果归因(2026-08-02)──────────────────────────────────────────────────
//
// **两条聚合查询,不是每批一条。** PRD 口径⑤′ 写死了这一点:
// 20 批 × 每批一次查询 = 页面转圈。每批自己的 7 天窗口**在 SQL 的连接条件里算清楚**,
// 不在应用层循环 —— 窗口锚在各自的 `b."createdAt"` 上,天然不会互相污染。
//
// ⚠️ 两处 join 条件看着啰嗦,但每一条都在防一个具体的错:
//   · `r."readerId" = n."targetUserId"` —— `NotificationRead` 是玩家与操作员**共用**的表
//     (readerId 可能是操作员 id)。不加这条,后台人员点开消息也会被算成"玩家已读"。
//   · 已读也限 7 天窗 —— 与充值窗同宽,否则一批标着「已结束」而已读率明天还在涨。
//   · `d."creditedAt" > r."readAt"` —— 先充值、后读消息的那笔不算已读者带来的。

export interface BatchMetrics {
  batchId: string;
  readUsers: number;
  recipientDepositUsers: number;
  recipientDepositCents: bigint;
  readerDepositUsers: number;
  readerDepositCents: bigint;
}

/**
 * 一次算完给定批次的归因指标。**必须带 tenantId** —— 批次 id 来自调用方,
 * 不校验租户的话,拿到别租户的 batchId 就能读到他们的经营数据。
 */
export async function batchMetrics(tenantId: string, batchIds: string[]): Promise<Map<string, BatchMetrics>> {
  const out = new Map<string, BatchMetrics>();
  if (batchIds.length === 0) return out;
  const ids = Prisma.join(batchIds);
  const base = (id: string): BatchMetrics => ({
    batchId: id, readUsers: 0,
    recipientDepositUsers: 0, recipientDepositCents: 0n,
    readerDepositUsers: 0, readerDepositCents: 0n,
  });
  for (const id of batchIds) out.set(id, base(id));

  // ① 已读:窗口内、且读的人就是收信人本人
  const reads = await prisma.$queryRaw<Array<{ bid: string; reads: number }>>`
    SELECT n."batchId" AS bid, COUNT(DISTINCT r."readerId")::int AS reads
    FROM "Notification" n
    JOIN "NotificationBatch" b ON b.id = n."batchId"
    JOIN "NotificationRead" r
      ON r."notificationId" = n.id
     AND r."readerId" = n."targetUserId"
     AND r."readAt" >  b."createdAt"
     AND r."readAt" <= b."createdAt" + ${ATTRIBUTION_WINDOW_SQL}::interval
    WHERE n."batchId" IN (${ids}) AND b."tenantId" = ${tenantId}
    GROUP BY 1`;
  for (const r of reads) { const m = out.get(r.bid); if (m) m.readUsers = r.reads; }

  // ② 充值:两档一次查完(收件人整体 / 已读者)。
  //    已读那一侧走 LEFT JOIN —— 用 INNER 的话没读过的人整行消失,收件人档也跟着少算。
  const deps = await prisma.$queryRaw<Array<{
    bid: string; rcp_users: number; rcp_cents: bigint; rdr_users: number; rdr_cents: bigint;
  }>>`
    SELECT b.id AS bid,
      COUNT(DISTINCT d."userId")::int AS rcp_users,
      COALESCE(SUM(d."creditedUsdCents"), 0) AS rcp_cents,
      COUNT(DISTINCT d."userId") FILTER (WHERE r."readAt" IS NOT NULL AND d."creditedAt" > r."readAt")::int AS rdr_users,
      COALESCE(SUM(d."creditedUsdCents") FILTER (WHERE r."readAt" IS NOT NULL AND d."creditedAt" > r."readAt"), 0) AS rdr_cents
    FROM "NotificationBatch" b
    JOIN "Notification" n ON n."batchId" = b.id
    LEFT JOIN "NotificationRead" r
      ON r."notificationId" = n.id
     AND r."readerId" = n."targetUserId"
     AND r."readAt" >  b."createdAt"
     AND r."readAt" <= b."createdAt" + ${ATTRIBUTION_WINDOW_SQL}::interval
    JOIN "DepositOrder" d
      ON d."userId" = n."targetUserId"
     AND d."tenantId" = b."tenantId"
     AND d.status = 'CREDITED'
     AND d."creditedAt" >  b."createdAt"
     AND d."creditedAt" <= b."createdAt" + ${ATTRIBUTION_WINDOW_SQL}::interval
    WHERE b.id IN (${ids}) AND b."tenantId" = ${tenantId}
    GROUP BY 1`;
  for (const d of deps) {
    const m = out.get(d.bid);
    if (!m) continue;
    m.recipientDepositUsers = d.rcp_users;
    m.recipientDepositCents = BigInt(d.rcp_cents);
    m.readerDepositUsers = d.rdr_users;
    m.readerDepositCents = BigInt(d.rdr_cents);
  }
  return out;
}

// --- reading ---------------------------------------------------------------

async function decorate(notifs: { id: string; title: string; body: string; senderType: string; senderLabel: string; createdAt: Date }[], readerId: string): Promise<NotificationItem[]> {
  if (notifs.length === 0) return [];
  const reads = await prisma.notificationRead.findMany({
    where: { readerId, notificationId: { in: notifs.map((n) => n.id) } },
    select: { notificationId: true },
  });
  const readSet = new Set(reads.map((r) => r.notificationId));
  return notifs.map((n) => ({ ...n, read: readSet.has(n.id) }));
}

// A player's inbox: tenant broadcasts (USERS) + messages addressed to them (USER).
export async function listForUser(tenantId: string, userId: string, limit = 50): Promise<{ items: NotificationItem[]; unread: number }> {
  const notifs = await prisma.notification.findMany({
    where: { tenantId, OR: [{ audience: 'USERS' }, { audience: 'USER', targetUserId: userId }] },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
  const items = await decorate(notifs, userId);
  return { items, unread: items.filter((i) => !i.read).length };
}

/**
 * 后台收件箱的**受众条件**(可见范围里除租户之外的那一半),列表与未读数**共用这一份**:
 * 平台发给全体运营的(`OPERATORS`)∪ 发给这一个操作员的(`OPERATOR` 且 targetUserId = 本人)。
 * **`targetUserId` 必须与 audience 一起判** —— 只判 targetUserId 的话,别人的定向信会漏给全体。
 * 租户条件**不放进这里**:作用域要写在每个查询点上(multi-tenant-isolation),看得见才有人核。
 * 两处各写一遍的形态是「角标说 3、页面里只有 2 条未读」(TW3 · 顶栏 / 头像角标与「我的通知」页同源)。
 */
export function operatorInboxAudience(operatorId: string) {
  return { OR: [{ audience: 'OPERATORS' }, { audience: 'OPERATOR', targetUserId: operatorId }] };
}

/** 「他自己读过的那些」的排除条件。`NotificationRead` 没有租户列,以 `readerId`(操作员 id,全局唯一 cuid)为界。 */
async function notReadBy(readerId: string): Promise<{ id?: { notIn: string[] } }> {
  const reads = await prisma.notificationRead.findMany({ where: { readerId }, select: { notificationId: true } });
  return reads.length > 0 ? { id: { notIn: reads.map((r) => r.notificationId) } } : {};
}

/**
 * 一个操作员的未读条数 = 可见范围内、他还没读过的条数。**只数不取行**(顶栏每 60 秒问一次)。
 * 可见范围的租户 / 受众条件写在这次 `count` 上,与 `listForOperator` 同一份受众条件。
 */
export async function countUnreadForOperator(tenantId: string, operatorId: string): Promise<number> {
  return prisma.notification.count({
    where: { tenantId, ...operatorInboxAudience(operatorId), ...(await notReadBy(operatorId)) },
  });
}

// An operator's inbox: platform notifications to this tenant's operators (OPERATORS)
// + messages addressed to this one operator (OPERATOR + targetUserId = 本人).
// `unread` 是**全部**可见通知里的未读数(不只是这 `limit` 条里的),与顶栏 / 头像角标同一个函数。
export async function listForOperator(tenantId: string, operatorId: string, limit = 50): Promise<{ items: NotificationItem[]; unread: number }> {
  const notifs = await prisma.notification.findMany({
    where: { tenantId, ...operatorInboxAudience(operatorId) },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
  const items = await decorate(notifs, operatorId);
  return { items, unread: await countUnreadForOperator(tenantId, operatorId) };
}

// 「全部已读」:标掉**全部**可见的未读(不只是列表里露出来的那 50 条)——
// 未读数是全量口径,只标露出来的话,超过 50 条未读的收件箱会「点了全部已读、角标还挂着」。
export async function markAllReadForOperator(tenantId: string, operatorId: string): Promise<void> {
  const unread = await prisma.notification.findMany({
    where: { tenantId, ...operatorInboxAudience(operatorId), ...(await notReadBy(operatorId)) },
    select: { id: true },
  });
  await markRead(operatorId, unread.map((n) => n.id));
}

// Mark one notification, or all currently-visible ones, read for a reader.
export async function markRead(readerId: string, notificationIds: string[]) {
  if (notificationIds.length === 0) return;
  await prisma.notificationRead.createMany({
    data: notificationIds.map((notificationId) => ({ notificationId, readerId })),
    skipDuplicates: true,
  });
}

// --- announcements (公告) --------------------------------------------------

export async function listPublishedAnnouncements(tenantId: string, limit = 50) {
  return prisma.announcement.findMany({
    where: { tenantId, published: true },
    orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
    take: limit,
  });
}
