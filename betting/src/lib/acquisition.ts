import 'server-only';
import { prisma } from './prisma';
import { lookupCountry } from './geoip';
import {
  MAX_TOUCHES_PER_VISITOR, TOUCH_RETENTION_DAYS,
  isDuplicate, type Touch,
} from './acquisitionSpec';

// 获客来源采集的**写入层**(PRD 2026-08-02-acquisition-capture)。
//
// 判定在 `acquisitionSpec.ts`(纯函数、能在 edge 跑);这里是碰库的那一半。
// 分开的理由不是洁癖:middleware 跑在 edge runtime,**连不上 Prisma** ——
// 把两者写在一个文件里,middleware 一 import 就会在线上炸,而本地 node runtime 可能不炸。

/** 被丢弃的采集,按原因分桶计数。**没有这个计数,「表里没数据」分不清是没人来还是被闸掉了。** */
export const ACQ_DROP_KEYS = {
  /** 同一 IP 高频写入被限流(清 cookie 换新访客的刷表手法只能在这里挡) */
  rateLimited: 'acq:drop:ratelimited',
  /** 注册时取 last-touch 失败(库抖动 / 有 bug)—— 注册照常成功,但不许静默 */
  lookupFailed: 'acq:drop:lookup',
} as const;

/**
 * 计数 +1。**用原子 SQL,不是「读出来加一再写回去」** —— 后者在并发下会丢计数,
 * 而这个数字存在的唯一意义就是「有没有在掉东西」,少算等于白装。
 */
export async function bumpAcqDrop(key: string): Promise<void> {
  try {
    await prisma.$executeRaw`
      INSERT INTO "SystemState" ("key", "value", "updatedAt") VALUES (${key}, '1', now())
      ON CONFLICT ("key") DO UPDATE
        SET "value" = ((("SystemState"."value")::bigint) + 1)::text, "updatedAt" = now()
    `;
  } catch {
    // 计数失败绝不能影响主流程 —— 它是诊断信息,不是业务事实
  }
}

export async function readAcqDrop(key: string): Promise<number> {
  const row = await prisma.systemState.findUnique({ where: { key }, select: { value: true } });
  const n = Number(row?.value);
  return Number.isFinite(n) ? n : 0;
}

export interface RecordTouchInput {
  tenantId: string;
  visitorId: string;
  touch: Touch;
  /** 只用来查一次国家,**查完即弃,绝不落库**(PRD §3.4 红线) */
  ip: string | null;
}

export type RecordTouchResult = 'created' | 'duplicate';

/**
 * 记一次来源接触。返回 `duplicate` 表示窗口内同一来源已记过 —— 不是错误。
 *
 * 顺序是有意的:**先去重再查 GeoIP**。刷新页面产生的重复占绝大多数,
 * 让它们各查一次 IP 库,等于把一次低频操作变成高频操作。
 */
export async function recordTouch(input: RecordTouchInput): Promise<RecordTouchResult> {
  const { tenantId, visitorId, touch } = input;

  const prev = await prisma.acquisitionTouch.findFirst({
    where: { tenantId, visitorId },
    orderBy: { createdAt: 'desc' },
  });
  if (prev && isDuplicate({ ...prev, createdAt: prev.createdAt }, touch, new Date())) return 'duplicate';

  const country = await lookupCountry(input.ip);

  await prisma.acquisitionTouch.create({
    data: { tenantId, visitorId, ...touch, country },
  });

  await capVisitorTouches(tenantId, visitorId);
  return 'created';
}

/**
 * 每访客上限:超了丢最老的。
 *
 * **注意它挡不住什么**:清掉 cookie 就是一个全新访客,这道闸一条都拦不到 ——
 * 那由写入路由的 IP 限流兜。两道闸缺一不可,别把其中一道当成全部。
 */
async function capVisitorTouches(tenantId: string, visitorId: string): Promise<void> {
  const overflow = await prisma.acquisitionTouch.findMany({
    where: { tenantId, visitorId },
    orderBy: { createdAt: 'desc' },
    skip: MAX_TOUCHES_PER_VISITOR,
    select: { id: true },
  });
  if (overflow.length === 0) return;
  await prisma.acquisitionTouch.deleteMany({ where: { tenantId, id: { in: overflow.map((r) => r.id) } } });
}

/** 注册时物化用:该访客在**本租户**下的最后一次来源。没有就是 null(直接访问来的)。 */
export async function lastTouchFor(tenantId: string, visitorId: string) {
  return prisma.acquisitionTouch.findFirst({
    where: { tenantId, visitorId },
    orderBy: { createdAt: 'desc' },
  });
}

/** 180 天清理,挂既有归档 job(不新建常驻进程)。标识与数据同寿命,两边一起到期。 */
export async function pruneAcquisitionTouches(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - TOUCH_RETENTION_DAYS * 86_400_000);
  const { count } = await prisma.acquisitionTouch.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return count;
}

export interface AcqHealth {
  /** 最近 7 天采到多少条 */
  recent7d: number;
  /** 最后一条距今多少小时(从没采到过 = null) */
  lastAgeHours: number | null;
  /** 被限流丢弃的累计条数。**租户视角为 null** —— 它是全实例口径,不是某个租户的数 */
  droppedRateLimited: number | null;
  /** 注册时取来源失败的累计次数。同上 */
  droppedLookup: number | null;
}

/**
 * 健康出口(部署指南页那一行)。**这不是报表** —— 不分渠道、不算转化,
 * 只回答一个运维问题:**它还活着吗**。
 *
 * 为什么必须有:本批交付后运营看不到任何新东西,而**静默停采与「本来就没人带 UTM 来」
 * 长得一模一样**。没有这一行的话,零永远不会引起注意。
 */
export async function acquisitionHealth(opts: { tenantId?: string | null; now?: Date } = {}): Promise<AcqHealth> {
  const now = opts.now ?? new Date();
  const isPlatform = opts.tenantId == null;
  // 租户后台只看自己的数(多租户铁律);平台后台看全量。
  const scope = isPlatform ? {} : { tenantId: opts.tenantId as string };
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const [recent7d, last, droppedRateLimited, droppedLookup] = await Promise.all([
    prisma.acquisitionTouch.count({ where: { ...scope, createdAt: { gte: since } } }),
    prisma.acquisitionTouch.findFirst({ where: scope, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    isPlatform ? readAcqDrop(ACQ_DROP_KEYS.rateLimited) : Promise.resolve(null),
    isPlatform ? readAcqDrop(ACQ_DROP_KEYS.lookupFailed) : Promise.resolve(null),
  ]);
  return {
    recent7d,
    lastAgeHours: last ? Math.max(0, Math.floor((now.getTime() - last.createdAt.getTime()) / 3_600_000)) : null,
    droppedRateLimited,
    droppedLookup,
  };
}
