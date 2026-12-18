import 'server-only';
import { prisma } from './prisma';
import type { Prisma } from '@prisma/client';

/**
 * 异常明细列表只展示最早 N 条 —— **截断是有意的**(运营先看最早卡住的那几笔),
 * 错的从来不是这个上限,是拿数组长度当笔数。真实笔数走 `countStuckQueued`。
 */
export const STUCK_LIST_TAKE = 30;

/**
 * 退避中不报(`payoutRetryAt` 在未来)。⚠️ 必须写成 `OR [null, lte now]`:上一版
 * `NOT { payoutRetryAt: { gt: now } }` 在 SQL 里是 `NOT (col > $1)`,`NULL > $1` 为 NULL、
 * NOT NULL 仍是 NULL → **retryAt 为空的 STALLED 单整条被排除**,而那正是最需要人看的一档。
 * 三值逻辑的坑,grep 源码看不出来,只有喂数据才看得出来(行为断言在 `scripts/e2e-payout-probe.ts` ⑤)。
 */
function notBackingOff(now: Date): Prisma.TransactionWhereInput {
  return { OR: [{ payoutRetryAt: null }, { payoutRetryAt: { lte: now } }] };
}

function stuckQueuedScope(tenantFilter: { tenantId?: string }): Prisma.TransactionWhereInput {
  return { ...tenantFilter, type: 'WITHDRAWAL' as const, payoutStatus: { in: ['QUEUED', 'STALLED'] } };
}

/**
 * 对账页「卡在待打款」异常线的判定(验收 D6 阻塞;计时锚 2026-09-26 T27b 改 —— D-488 PO 选 A)。
 * 口径:QUEUED/STALLED、**不在退避中**,且「卡了多久」按 —— 有 `payoutFirstClaimedAt`(首次被
 * 签名器领取的时刻,领取之后永不再变)就按它算;从没被领过的单,它是空,退回 `updatedAt`
 * (没人领过就没人写过,`updatedAt` 不会被刷新)。
 * ⚠️ 改之前统一按 `updatedAt` 算:签名器领了单迟迟不回报,TTL 到期后被重新认领时会刷新
 * `updatedAt`,于是这条报警在单子真正卡住时反而**归零**(T27a 实证)。
 */
export function stuckQueuedWhere(tenantFilter: { tenantId?: string }, olderThan: Date, now: Date): Prisma.TransactionWhereInput {
  return {
    ...stuckQueuedScope(tenantFilter),
    AND: [
      { OR: [{ payoutFirstClaimedAt: { lt: olderThan } }, { payoutFirstClaimedAt: null, updatedAt: { lt: olderThan } }] },
      notBackingOff(now),
    ],
  };
}

const STUCK_QUEUED_SELECT = {
  id: true, amount: true, network: true, toAddress: true, updatedAt: true,
  payoutFirstClaimedAt: true, payoutStatus: true, payoutRetryAt: true,
} as const;

/**
 * 列表按**同一个起算时刻**排序,最早卡住的在前(2026-09-26 T27b 第 3 条:判定用首次领取、
 * 页面却显示 `updatedAt`,是两套并存)。Prisma 排不出「COALESCE(firstClaimed, updatedAt) 升序」
 * 这种跨列计算列,所以拆两路各取最早 `STUCK_LIST_TAKE` 条再在内存里按锚合并——
 * 这仍然正确:每一路自己的字段序**恰好就是**它那个子集在统一锚下的顺序(有首次领取的锚就是
 * 它、没有的锚就是 `updatedAt`),所以两路各自最早的 N 条,合并起来就是全体最早的 N 条。
 *
 * ⚠️(D-496,2026-09-27 指挥官退回重做)两路的判定条件**必须派生自 `stuckQueuedWhere`**,
 * 不许各自手写一份等价条件 —— `countStuckQueued` 用的正是 `stuckQueuedWhere`,手写第二份
 * 只是"今天恰好等价",下一个人改时长判定(比如把 `lt` 改成 `lte`)只会改到 `stuckQueuedWhere`
 * 那一处,列表却仍按旧条件取,变成"页面说 N 笔、列表按另一套条件"——合入清单第 6 条「两套并存」。
 * 时长判定因此**只在 `stuckQueuedWhere` 里出现一次**,这里只加一个纯粹用来分路由的条件
 * (是否有首次领取时刻),不重复判"多久算卡住"。
 */
export async function findStuckQueued(tenantFilter: { tenantId?: string }, olderThan: Date, now = new Date()) {
  // 变量名必须叫 `scope`(不是 `scoped`):`test/tenantScopeGuard.test.ts` 的源码守卫按
  // `\bscope\b` 整词匹配识别"这个 where 带租户作用域",`scoped` 不命中整词边界会被判成
  // 未作用域裸查询而红——不是绕过守卫,`stuckQueuedWhere` 内部确实经 `stuckQueuedScope`
  // 带了 `tenantFilter`,改名只是让守卫认得出这一点。
  const scope = stuckQueuedWhere(tenantFilter, olderThan, now);
  const [claimed, neverClaimed] = await Promise.all([
    prisma.transaction.findMany({
      where: { AND: [scope, { payoutFirstClaimedAt: { not: null } }] },
      take: STUCK_LIST_TAKE, orderBy: { payoutFirstClaimedAt: 'asc' }, select: STUCK_QUEUED_SELECT,
    }),
    prisma.transaction.findMany({
      where: { AND: [scope, { payoutFirstClaimedAt: null }] },
      take: STUCK_LIST_TAKE, orderBy: { updatedAt: 'asc' }, select: STUCK_QUEUED_SELECT,
    }),
  ]);
  const anchorMs = (t: { payoutFirstClaimedAt: Date | null; updatedAt: Date }) => (t.payoutFirstClaimedAt ?? t.updatedAt).getTime();
  return [...claimed, ...neverClaimed].sort((a, b) => anchorMs(a) - anchorMs(b)).slice(0, STUCK_LIST_TAKE);
}

/**
 * 卡单的**真实笔数**,与 `findStuckQueued` 共用同一个 `stuckQueuedWhere`。
 *
 * 页面上那句「N 笔出款卡在『待打款』」此前取的是列表数组长度,而列表写死 `take: 30` ——
 * 真卡住 500 笔时页面白纸黑字写「30 笔」,而那是**已经从玩家账上扣掉、还没打到链上的钱**,
 * 运营正是靠这个数判断严不严重。
 *
 * ⚠️ 调用方必须把**同一个 `now`** 传给列表与计数:各自默认取 `new Date()` 的话,
 * `payoutRetryAt <= now` 这道闸在两次调用之间有一个极窄的窗口差,表现是计数与列表对不上,
 * 而两边代码单看都对。
 */
export async function countStuckQueued(tenantFilter: { tenantId?: string }, olderThan: Date, now = new Date()) {
  return prisma.transaction.count({ where: stuckQueuedWhere(tenantFilter, olderThan, now) });
}

/**
 * 对账页「已广播未确认」异常线的判定(PRD 2026-09-11 payout-disputed §3.7)。
 * 口径:广播后超过 `olderThan` 仍未确认的 SENT,**或**打款存疑的单(DISPUTED,不看时长 —— 它不会自己好)。
 *
 * ⚠️ 时长按 `updatedAt` 算,前提是出款监听**不会每轮刷新它**:诊断话「内容没变就不写库」
 * (`payoutWatcher.noteCheckIssue`)。改之前监听每 15 秒写一次,越是查出了问题的单子
 * 越算不满 30 分钟,于是这条线恒为 0 —— 本机那笔挂错哈希的 $33 在这里九天没出现过。
 */
export function stuckSentWhere(tenantFilter: { tenantId?: string }, olderThan: Date): Prisma.TransactionWhereInput {
  return {
    ...tenantFilter,
    type: 'WITHDRAWAL' as const,
    OR: [{ payoutStatus: 'SENT', updatedAt: { lt: olderThan } }, { payoutStatus: 'DISPUTED' }],
  };
}

export async function findStuckSent(tenantFilter: { tenantId?: string }, olderThan: Date) {
  return prisma.transaction.findMany({
    where: stuckSentWhere(tenantFilter, olderThan),
    take: STUCK_LIST_TAKE, orderBy: { updatedAt: 'asc' },
    select: { id: true, amount: true, network: true, txHash: true, updatedAt: true, metadata: true, payoutStatus: true },
  });
}

/** 真实笔数,与 `findStuckSent` 共用同一个 `stuckSentWhere`(同一个 `olderThan`)。 */
export async function countStuckSent(tenantFilter: { tenantId?: string }, olderThan: Date) {
  return prisma.transaction.count({ where: stuckSentWhere(tenantFilter, olderThan) });
}
