import 'server-only';
import { DomainError } from './domainError';
import { prisma } from './prisma';
import { EVENT_TYPES, assertSubscribable, type EventType } from './eventTypes';
import { lotteryPerBetDeclarationError, type LotteryPerBetStance } from './dispatchFanOutSpec';

// L2 dispatch 服务(阶段 1 P4 / ADR-23)。零游标:emit 时同事务 fan-out
// EventDispatch(pending),本模块只做「读 pending → 调订阅者 → 标 done」。
//
// 三条铁律(改前先读 ADR-23 与 §3.3b④):
// 1. **投递发生在标 done 之前** —— 崩溃行留在 pending 下轮重试(至少一次);
//    重复投递由订阅者自带的幂等锚兜住,所以**无锚不许注册**(registerSubscriber 闸)。
// 2. **订阅者间独立 try/catch 独立超时,失败不传染**(复刻 play/route.ts 五个独立
//    try/catch 的隔离契约)。**超时 = 放弃等待,不是取消** —— 被放弃的 handler 仍会
//    在后台把事务提交,故超时按可重试失败计,重试撞锚短路,这正是锚存在的又一理由。
// 3. **immediate 只是延迟优化,batch 扫 pending 才是投递保证**(spike ④ 实测:
//    二者赛跑最坏=重复投递非丢失)。immediate 失败不重试不计数,静默交还给 batch。

export interface DispatchEvent {
  id: string;
  tenantId: string;
  userId: string | null;
  type: EventType;
  version: number;
  payload: unknown;
  /** **权威业务时间**(§3.3b⑤):订阅者一切窗口/资格判定用它,不用 new Date() ——
   *  回填昨天的事件必须记进昨天的窗口。P7 把它接进各订阅者签名(asOf)。 */
  occurredAt: Date;
}

export interface Subscriber {
  /** EventDispatch.subscriber 键。改名 = 改身份 → 旧 pending 行变"无主"进重试,别随意改。 */
  name: string;
  /** 一个订阅者可订阅**多个事件类型**(如返佣要同时听三源的 round 级事件),
   *  但**身份只有 name 一个** —— EventDispatch.subscriber 存的是它,
   *  故 (eventId, subscriber) 仍唯一,handler 内按 ev.type 分派。 */
  events: EventType[];
  /** immediate:emit 方 post-commit 直调(低频,如 deposit.credited);batch:只等扫描(高频)。 */
  mode: 'immediate' | 'batch';
  /** 幂等锚**说明**(人读的,注册时非空校验)—— 真正的锚在订阅者自己的域表里。 */
  anchor: string;
  /** 超时后放弃等待(不取消),按可重试失败计。 */
  timeoutMs: number;
  /** 收不收「彩票逐注事件」(`bet.settled` 且载荷 `result.drawId` 存在;判定见 `dispatchFanOutSpec`)。
   *  **订阅了 `bet.settled` 的必须显式声明**,注册闸会拦;没订阅的不必写。
   *  类型上是可选,只因为绕过注册闸的测试后门(`_registerUnsafeForTest`)还在造不声明的假订阅者 ——
   *  生产注册走 `registerSubscriber`,不声明就抛。扇出、补漏、深回填三处都按它判(PRD 2026-09-17 §3.2)。 */
  lotteryPerBet?: LotteryPerBetStance;
  handler: (ev: DispatchEvent) => Promise<void>;
}

const REGISTRY = new Map<string, Subscriber>();

/** 注册订阅者。两道闸都是 ADR-21/23 的硬约束,不是形式检查。 */
export function registerSubscriber(sub: Subscriber): void {
  if (sub.events.length === 0) throw new Error(`订阅者 ${sub.name} 未声明事件类型`);
  for (const e of sub.events) assertSubscribable(e); // telemetry/neverTrigger 不许挂 —— 可丢地基上不盖发钱逻辑
  if (!sub.anchor.trim()) throw new Error(`订阅者 ${sub.name} 未声明幂等锚 —— 无锚不许注册(ADR-21 约束 2)`);
  if (!(sub.timeoutMs > 0)) throw new Error(`订阅者 ${sub.name} 须声明超时`);
  const lotteryErr = lotteryPerBetDeclarationError(sub);
  if (lotteryErr) throw new Error(lotteryErr);
  if (REGISTRY.has(sub.name)) throw new Error(`订阅者重名:${sub.name}`);
  REGISTRY.set(sub.name, sub);
}

/** 已注册的全部订阅者。读者:守卫(逐个核对幂等锚,见 `subscriberAnchors.test.ts`)·
 *  写入端扇出(`analyticsEvents` 把它交给 `dispatchFanOutSpec.fanOutTargets` 按事件类型 + 载荷判定)。 */
export function listSubscribers(): Subscriber[] {
  return [...REGISTRY.values()];
}

/** 订阅了该 type 的订阅者名单(补漏端逐个订阅者查缺投递行用)。
 *  **写入端不许用它扇出** —— 它只看类型,不看载荷;扇出一律走 `dispatchFanOutSpec.fanOutTargets`。 */
export function subscribersFor(type: EventType): Subscriber[] {
  return [...REGISTRY.values()].filter((s) => s.events.includes(type));
}

/** 仅测试用。 */
export function _clearRegistryForTest(): void { REGISTRY.clear(); }

/** 仅测试用:**绕过 tier 闸**注册假订阅者。存在的理由:tier 升档要等 P6b,而 fan-out /
 *  投递机制必须在升档前被真实执行过(未跑过的分支=藏 P0 的地方,campaign 预算的教训)。
 *  生产代码 grep 断言只有 e2e 脚本引用它。 */
export function _registerUnsafeForTest(sub: Subscriber): void {
  if (!sub.anchor.trim()) throw new Error(`订阅者 ${sub.name} 未声明幂等锚`);
  REGISTRY.set(sub.name, sub);
}

const MAX_ATTEMPTS = 5;

class DispatchTimeout extends DomainError {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new DispatchTimeout(`超时 ${ms}ms(放弃等待,handler 可能仍在后台完成)`)), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

type RowOutcome = 'done' | 'retry' | 'failed' | 'skipped';

/** 投递一行。registry 参数化:生产用全局注册表;测试注入假订阅者(注册闸不为测试开洞)。 */
async function deliverRow(
  row: { id: string; eventId: string; subscriber: string; attempts: number },
  registry: Map<string, Subscriber>,
): Promise<RowOutcome> {
  // **行认领**(审查 P1-14):原子 `pending → processing`,抢到才处理。
  // 此前 deliverRow 不锁行、标 done 也无 CAS,而 `dispatchImmediate` 不受 scheduler.claim()
  // 保护 —— immediate 与 batch(或深回填与批扫)会**同时跑同一行的 handler**。下游锚能兜住
  // 重复发放,但 bookkeeping 会打架:一个标 done、另一个 fail 标 failed,把成功的行显示成
  // 失败(或反之),污染服务状况页。认领让「谁处理这一行」变成一次原子竞争,只有赢家跑 handler。
  const claimed = await prisma.eventDispatch.updateMany({
    where: { id: row.id, status: 'pending' },
    data: { status: 'processing' },
  });
  if (claimed.count === 0) return 'skipped'; // 已被并发的 worker 认领 —— 让出,不重复跑 handler

  const fail = async (msg: string): Promise<RowOutcome> => {
    const terminal = row.attempts + 1 >= MAX_ATTEMPTS;
    // ── **写回必须 CAS,且 attempts 必须 increment**(审查 #233)────────────────
    // 认领是原子的,写回此前不是:`where` 只有 id、`attempts` 用 findMany 时的内存快照。
    // 于是 reclaim 把行还给别人之后,原持有者的写回会**覆盖新持有者的结果**:
    //   T0     进程 A 认领 → 整进程冻结(容器 suspend / 长 GC —— reclaim 存在就是为了这个)
    //   T0+5m  reclaim 把行放回 pending → 进程 B 认领、跑完、标 done(attempts=1)
    //   T0+6m  A 解冻,withTimeout 的 timer 触发 → fail() 把**已完成**的行写回 pending
    // 结果:已完成的行被复活,而 attempts 每次都被重置成"旧快照+1" —— MAX_ATTEMPTS 的
    // 收敛闸永远够不到,可无限循环。资金侧安全(六个订阅者的锚都挡得住重复),
    // 烂的是 bookkeeping:服务状况页的 failedTotal 与真相无关。
    // 加 `status:'processing'` 条件 = 只有仍持有这一行时才写得回去;`increment` 让计数不丢。
    await prisma.eventDispatch.updateMany({
      where: { id: row.id, status: 'processing' },
      data: { attempts: { increment: 1 }, lastError: msg.slice(0, 500), status: terminal ? 'failed' : 'pending' },
    }).catch(() => {});
    return terminal ? 'failed' : 'retry';
  };

  const sub = registry.get(row.subscriber);
  if (!sub) return fail('订阅者未注册(部署间隙或已下线)'); // 可重试:滚动发布间隙;持续缺席 → failed 可见

  const ev = await prisma.analyticsEvent.findUnique({ where: { id: row.eventId } });
  if (!ev) return fail('事件行不存在(违反 ADR-18 只追加,须人工排查)');
  if (!(ev.type in EVENT_TYPES)) return fail(`未知事件类型 ${ev.type}`);

  try {
    await withTimeout(sub.handler({
      id: ev.id, tenantId: ev.tenantId, userId: ev.userId,
      type: ev.type as EventType, version: ev.version, payload: ev.payload, occurredAt: ev.occurredAt,
    }), sub.timeoutMs);
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  // 成功写回同样 CAS(见 fail 的说明):被 reclaim 转手后不得再把行标成 done。
  const wrote = await prisma.eventDispatch.updateMany({
    where: { id: row.id, status: 'processing' },
    data: { status: 'done', attempts: { increment: 1 }, lastError: null },
  });
  // 写不回去 = 这一行在我们跑 handler 期间被 reclaim 转给了别人。handler 已经执行过了
  // (幂等锚保证不会重复发钱),但这一轮的结果不该记在我们头上 —— 记 skipped 而非 done。
  if (wrote.count === 0) return 'skipped';
  return 'done';
}

/** 崩溃恢复:认领后进程挂掉会把行卡在 `processing`。超过阈值(远大于 handler 超时 15s)
 *  即判孤儿,放回 pending 重投。阈值取 5min:宽松到不会误抢正在跑的行。 */
const PROCESSING_STALE_MS = 5 * 60_000;
async function reclaimStaleProcessing(onlyTenantId?: string): Promise<number> {
  const stale = new Date(Date.now() - PROCESSING_STALE_MS);
  // 两条分支各写一条完整查询,不用「有参数才展开 tenantId」—— 那种写法让租户守卫把**生产那条**
  // (全平台、已登记在 crossTenantSweeps)也看成已收敛,登记项被判成死条目。
  const r = await (onlyTenantId
    ? prisma.eventDispatch.updateMany({ where: { tenantId: onlyTenantId, status: 'processing', updatedAt: { lt: stale } }, data: { status: 'pending' } })
    : prisma.eventDispatch.updateMany({ where: { status: 'processing', updatedAt: { lt: stale } }, data: { status: 'pending' } })
  ).catch(() => ({ count: 0 }));
  return r.count;
}

export interface DispatchSummary { scanned: number; done: number; retry: number; failed: number; skipped: number; reclaimed: number; failedTotal: number; legacyPending: number }

/**
 * 待投递队列里**版本低于当前注册表**的事件条数(阶段 2a A2 / 勘误 B.8 的留痕)。
 *
 * 它回答的是一个具体问题:**消费方里的「老版本兼容回退」还能不能删?**
 * 例:`deposit.credited` v2 起 `depositIndex` 必填,而 `campaigns.ts` 仍留着「事件没带
 * 名次就现算」的回退 —— 那条回退正是 P0-3 的缺陷形态,只是为存量 v1 事件保留的。
 *
 * v2 上线后不再产生 v1 事件,但 **`backfillSubscriberFrom` 深回填会把老 v1 事件重新
 * 排进 pending** —— 那正是回退被真实执行的时刻,也正是本计数会跳起来的时刻。
 * 它持续为 0,才说明删回退是安全的;非 0 时删 = 静默按错名次发钱。
 */
async function countLegacyPending(): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ type: string; version: number; n: bigint }>>`
    SELECT e.type, e.version, COUNT(*)::bigint AS n
    FROM "EventDispatch" d JOIN "AnalyticsEvent" e ON e.id = d."eventId"
    WHERE d.status = 'pending' GROUP BY e.type, e.version`;
  let n = 0;
  for (const r of rows) {
    const spec = EVENT_TYPES[r.type as EventType] as { version: number } | undefined;
    if (spec && r.version < spec.version) n += Number(r.n);
  }
  return n;
}

/**
 * 批模式:扫 pending 逐行投递。**单赢家由 scheduler claim() 保证**,本函数自身不加锁 ——
 * 万一并发(如 immediate 与 batch 赛跑)最坏也只是重复投递(spike ④),锚兜住。
 * 逐行独立 try/catch:一行失败/超时绝不阻塞其余(§3.3b④)。
 *
 * `onlyTenantId` **只给 E2E 用,生产调用点不传**(2026-09-18,L-141)。`betting_test` 是多个会话
 * 同时在用的共享库:不圈租户的话,E2E 这一轮会把别人的 pending 行拿去投给自己进程里的假订阅者
 * (撞「订阅者未注册」→ 计一次失败,满 5 次变 failed),而且只能靠开头清空全表来保证
 * 「恰好 N 行」—— 那正是把别人压测数据清掉的那一行。圈了租户,回收与扫描都只碰这个租户的行。
 */
export async function dispatchPendingBatch(
  limit = 200,
  registry: Map<string, Subscriber> = REGISTRY,
  onlyTenantId?: string,
): Promise<DispatchSummary> {
  // 先回收孤儿 processing 行(上一轮认领后崩溃的),再扫 pending。
  const reclaimed = await reclaimStaleProcessing(onlyTenantId);
  // 两条分支各写一条完整查询,理由同 reclaimStaleProcessing
  const pending = onlyTenantId
    ? await prisma.eventDispatch.findMany({ where: { tenantId: onlyTenantId, status: 'pending' }, orderBy: { createdAt: 'asc' }, take: limit })
    : await prisma.eventDispatch.findMany({ where: { status: 'pending' }, orderBy: { createdAt: 'asc' }, take: limit });
  const s: DispatchSummary = { scanned: pending.length, done: 0, retry: 0, failed: 0, skipped: 0, reclaimed, failedTotal: 0, legacyPending: 0 };
  for (const row of pending) {
    try { s[await deliverRow(row, registry)]++; } catch { s.retry++; /* deliverRow 自身抛错也不传染 */ }
  }
  // failed 存量可见性:进 job summary → SystemState → 服务状况页(>0 就该有人看)
  s.failedTotal = await prisma.eventDispatch.count({ where: { status: 'failed' } }).catch(() => -1);
  s.legacyPending = await countLegacyPending().catch(() => -1);
  return s;
}

/**
 * immediate 模式:emit 方 **post-commit** 对单个事件直调(只投 mode='immediate' 的订阅者;
 * batch 订阅者留给扫描,负载可预期)。失败静默 —— batch 扫 pending 是唯一保证,
 * 这里连重试都不做,免得把"优化"演化成第二条可靠性路径。调用方不 await 也可以。
 */
export async function dispatchImmediate(eventId: string, registry: Map<string, Subscriber> = REGISTRY): Promise<void> {
  try {
    const rows = await prisma.eventDispatch.findMany({ where: { eventId, status: 'pending' } });
    for (const row of rows) {
      if (registry.get(row.subscriber)?.mode !== 'immediate') continue;
      try { await deliverRow(row, registry); } catch { /* 交还 batch */ }
    }
  } catch { /* 交还 batch */ }
}


// ── 投递行清理(2026-08-03 盘点补)──────────────────────────────────────────
/**
 * 删掉早已处理完的投递行。
 *
 * ── 为什么现在才有 ────────────────────────────────────────────────────────
 * schema 里那条索引注释写着「done 靠 createdAt 归档」——**这条策略只存在于注释里**,
 * 全仓没有任何代码在删它。而这张表的写入频率与投注量同阶(每条事件 × 订阅者数),
 * 是全库增长最快的一处。这正是行为埋点那批立下「不做完归档不算交付」的原因,
 * 而投递行自己漏掉了。
 *
 * ── 只删终态,绝不碰在途 ──────────────────────────────────────────────────
 * `pending` / `processing` 一律不动:删一条待投递的行 = **静默丢掉一次发放**。
 * `failed` 留得比 `done` 久:它是「这笔没发出去」的唯一记录,人还要查。
 */
export const DISPATCH_DONE_RETENTION_DAYS = 30;
export const DISPATCH_FAILED_RETENTION_DAYS = 180;

function retentionOf(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export interface DispatchCleanupSummary {
  done: number;
  failed: number;
  /** 跑完还剩多少超期行 —— 见下方 `backlog` 的赋值处(2026-09-02 盘点 #5)。 */
  backlog: number;
}

export async function cleanupDispatchRows(now = new Date()): Promise<DispatchCleanupSummary> {
  const doneDays = retentionOf(process.env.DISPATCH_RETENTION_DAYS, DISPATCH_DONE_RETENTION_DAYS);
  const failedDays = retentionOf(process.env.DISPATCH_FAILED_RETENTION_DAYS, DISPATCH_FAILED_RETENTION_DAYS);
  const doneCut = new Date(now.getTime() - doneDays * 86_400_000);
  const failedCut = new Date(now.getTime() - failedDays * 86_400_000);

  // 分两条删,状态写死在 where 里 —— 用一个变量拼状态集合的话,
  // 将来有人加一个新状态就可能被顺手带进删除面(而它可能是在途的)。
  const done = await prisma.eventDispatch.deleteMany({ where: { status: 'done', createdAt: { lt: doneCut } } });
  const failed = await prisma.eventDispatch.deleteMany({ where: { status: 'failed', createdAt: { lt: failedCut } } });
  // **跑完还剩多少超期行**(2026-09-02 盘点 #5)。与归档同一条判据:
  // 「什么都没删」既可能是"已经干净了",也可能是"删不动了",没有这个数就分不出来。
  const backlog = await prisma.eventDispatch.count({
    where: { OR: [
      { status: 'done', createdAt: { lt: doneCut } },
      { status: 'failed', createdAt: { lt: failedCut } },
    ] },
  });
  return { done: done.count, failed: failed.count, backlog };
}
