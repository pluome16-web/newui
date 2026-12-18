import 'server-only';
import type {
  Prisma, ReconObservation, ReconRun, ChannelBalanceSnapshot, ReconSourceHealth,
} from '@prisma/client';
import { prisma } from './prisma';
import { stableHash } from './stableJson';
import { reportTzOf } from './reportTz';
import { tenantDayStr, sourceHealthVerdict, type SourceHealthVerdict } from './reconEvidenceSpec';
import type { ReconSourceKind, ReconRunTrigger } from '@prisma/client';

/**
 * 对账数据接入层 · 证据读写层(T6ab 第②段,战役「对账优化」)。`server-only`,只读写六张表
 * (`ReconObservation` / `ReconRun` / `ChannelBalanceSnapshot` / `ReconSourceHealth` /
 * `ReconSourceDaily`;`ReconBackfillJob` 的读写在 `reconBackfill.ts`,T9c),**不 import 记账执行层**
 * (`test/reconExceptionImportGuard.test.ts` 的扫描面已扩到本文件)。
 *
 * 判定口径全部来自纯层 `reconEvidenceSpec.ts`;本文件只负责查数据、把结论落库。
 *
 * ── 并发写同一行会不会丢更新(指挥官第②段派单里点名要回答)────────────────────
 * · `ReconSourceDaily`(当天计数):`upsert` 的 `update` 分支用 `{ increment: 1 }`,
 *   这是 Postgres 在 `UPDATE ... SET attempts = attempts + 1` 这条 SQL 语句内部原子完成的,
 *   不是"应用层读出来 +1 再写回"——并发的多个事务会被唯一索引串行化,**不会丢更新**,
 *   N 次并发调用之后 `attempts` 恒等于 N(见 `scripts/e2e-recon-evidence.ts` 的并发段与配套证伪)。
 * · `ReconSourceHealth`(此刻状态):`upsert` 写入的每一列**都只由本次调用的入参决定**,
 *   不读旧值再改(唯一例外是失败时刻意不碰 `lastOkAt`——Prisma 的 `update` 对象里
 *   不写这个键,是列级别的"跳过",不是"读出来原样写回",同样不构成竞态)。所以它是
 *   **纯粹的"最后提交者赢"**:并发下最终落库的是最后一个提交的事务写的值,不保证
 *   "按调用方的墙钟顺序"覆盖(即某次调用发生得晚、但它所在的事务先提交,会被后提交的
 *   早一次调用覆盖)。这在这里可以接受,理由三条:
 *   ① 这张表记的是"此刻"运行时状态(schema 头部注释),不是业务事实,没有任何资金判定读它;
 *   ② 同一个 `sourceKey` 正常只由一个串行的扫描/轮询任务写,真正并发调用同一
 *      `sourceKey` 是"手动重试撞上定时任务"这类边界场景,不是常态;
 *   ③ 它会被下一次尝试自动纠正(健康状态持续刷新),不存在"错一次就永久卡住"的后果。
 */

export interface RecordObservationInput {
  tenantId: string;
  dimension: string;
  /** `YYYY-MM-DD`,租户日界,调用方算好传入(不同维度的适配器知道自己在拉哪个窗口)。 */
  windowDate: string;
  sourceKind: ReconSourceKind;
  factKey: string;
  raw: unknown;
  /** 可选,外部事务(用法同 `reconExceptions.openOrRecur` 的 `tx` 参数)。 */
  tx?: Prisma.TransactionClient;
}

export interface RecordObservationResult {
  id: string;
  /** 这次调用是不是真的插了一行新的(同一事实同内容的重复调用 = `false`)。 */
  wasNew: boolean;
  contentHash: string;
}

/**
 * 按 `(tenantId, dimension, factKey, contentHash)` 幂等写入:同一事实、内容不变 → 跳过
 * (返回已存在的那一行,一字不动);内容变了(哈希不同)→ 插入新行,旧行不受影响。
 *
 * **用 `upsert`,不用「create + 捕获唯一冲突」**——后者在 Postgres 里踩坑:一条语句在事务内
 * 失败后,整个事务被标记为 aborted,后续语句(哪怕只是同一个 `catch` 块里的一次读)会报
 * `25P02 current transaction is aborted`,除非先 ROLLBACK。`upsert` 是单条原子 SQL
 * (`INSERT … ON CONFLICT … DO UPDATE`),不会把事务拖进这个状态,`update` 给空对象
 * (已实测:两次调用返回同一个 `id`,不产生任何字段变化)——**不更新任何字段**,
 * 保证"旧行一字不动"。
 */
export async function recordObservation(input: RecordObservationInput): Promise<RecordObservationResult> {
  const contentHash = stableHash(input.raw);
  const key = {
    tenantId: input.tenantId, dimension: input.dimension, factKey: input.factKey, contentHash,
  };
  const run = async (tx: Prisma.TransactionClient): Promise<RecordObservationResult> => {
    const existing = await tx.reconObservation.findUnique({ where: { tenantId_dimension_factKey_contentHash: key } });
    const row = await tx.reconObservation.upsert({
      where: { tenantId_dimension_factKey_contentHash: key },
      create: { ...key, windowDate: input.windowDate, sourceKind: input.sourceKind, raw: input.raw as Prisma.InputJsonValue },
      update: {},
    });
    return { id: row.id, wasNew: !existing, contentHash };
  };
  return input.tx ? run(input.tx) : prisma.$transaction(run);
}

/** 按事实键取某一件事的全部历史观测(按时间正序,追溯"对方的说法怎么变过")。 */
export async function observationHistory(tenantId: string, dimension: string, factKey: string): Promise<ReconObservation[]> {
  return prisma.reconObservation.findMany({
    where: { tenantId, dimension, factKey },
    orderBy: { observedAt: 'asc' },
  });
}

export interface RecordRunInput {
  tenantId: string;
  dimension: string;
  windowDate: string;
  trigger: ReconRunTrigger;
  sourceKind?: ReconSourceKind | null;
  consistentCount: number;
  mismatchCount: number;
  unresolvableCount: number;
  pendingCount: number;
  expectedCount?: number | null;
  scannedCount?: number | null;
  unresolvableReason?: string | null;
  error?: string | null;
  /**
   * 链上取数的取数范围(T9b):**只有 `CHAIN:<网络>` 取数行传**(`chainEvidence*.ts` 收尾那一处),形状 =
   * `chainEvidenceSpec.EvidenceScanPlanRecord`;其余维度不传 = 库里留空。只存数值,不许含任何 key。
   */
  scanPlan?: object | null;
  startedAt: Date;
  finishedAt: Date;
  tx?: Prisma.TransactionClient;
}

/** 一轮核对结束时写一行结论。**只追加**——不查重、不覆盖,每次调用都是一行新的。 */
export async function recordRun(input: RecordRunInput): Promise<{ id: string }> {
  const run = (tx: Prisma.TransactionClient) => tx.reconRun.create({
    data: {
      tenantId: input.tenantId, dimension: input.dimension, windowDate: input.windowDate,
      trigger: input.trigger, sourceKind: input.sourceKind ?? null,
      consistentCount: input.consistentCount, mismatchCount: input.mismatchCount,
      unresolvableCount: input.unresolvableCount, pendingCount: input.pendingCount,
      expectedCount: input.expectedCount ?? null, scannedCount: input.scannedCount ?? null,
      unresolvableReason: input.unresolvableReason ?? null, error: input.error ?? null,
      ...(input.scanPlan ? { scanPlan: input.scanPlan as Prisma.InputJsonValue } : {}),
      startedAt: input.startedAt, finishedAt: input.finishedAt,
    },
  });
  const created = input.tx ? await run(input.tx) : await prisma.$transaction(run);
  return { id: created.id };
}

/** 当前结论 = 同一 `(tenantId, dimension, windowDate)` 下 `finishedAt` 最新的一行,相同再按 `id`。 */
export async function latestRun(tenantId: string, dimension: string, windowDate: string): Promise<ReconRun | null> {
  const rows = await prisma.reconRun.findMany({
    where: { tenantId, dimension, windowDate },
    orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
    take: 1,
  });
  return rows[0] ?? null;
}

/**
 * 当前结论 = 同一 `(tenantId, dimension)` 下(**不限窗口**)`finishedAt` 最新的一行,相同再按 `id`。
 * 给资金托管页「最近一轮实际数据源」用(T7b)——那句话问的是"最近一次真的跑过、结果是什么",
 * 与 `latestRun` 问的是"某一天这个窗口的结论"不是一回事,所以另开一个函数,不改 `latestRun` 的语义。
 */
export async function latestRunAnyWindow(tenantId: string, dimension: string): Promise<ReconRun | null> {
  const rows = await prisma.reconRun.findMany({
    where: { tenantId, dimension },
    orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
    take: 1,
  });
  return rows[0] ?? null;
}

/** 按时间正序列出这个窗口的全部历史轮次。 */
export async function runHistory(tenantId: string, dimension: string, windowDate: string): Promise<ReconRun[]> {
  return prisma.reconRun.findMany({
    where: { tenantId, dimension, windowDate },
    orderBy: [{ finishedAt: 'asc' }, { id: 'asc' }],
  });
}

export interface RecordBalanceSnapshotInput {
  tenantId: string;
  channel: string;
  snapshotDate: string;
  balanceMinor: bigint;
  currency: string;
  raw: unknown;
  /**
   * 对方余额对应的时刻(T10c 起可选):D06 按两张快照的时刻之间取我方入账(§1.4 截止时刻口径),
   * 所以这一列必须是「余额取到的那一刻」。不传 = 写库时刻(列默认值,原行为)。
   */
  takenAt?: Date;
  tx?: Prisma.TransactionClient;
}

/** 拍一次通道余额快照。**只追加**——每次调用都是一行新的,不覆盖、不去重。 */
export async function recordBalanceSnapshot(input: RecordBalanceSnapshotInput): Promise<{ id: string }> {
  const run = (tx: Prisma.TransactionClient) => tx.channelBalanceSnapshot.create({
    data: {
      tenantId: input.tenantId, channel: input.channel, snapshotDate: input.snapshotDate,
      balanceMinor: input.balanceMinor, currency: input.currency, raw: input.raw as Prisma.InputJsonValue,
      ...(input.takenAt ? { takenAt: input.takenAt } : {}),
    },
  });
  const created = input.tx ? await run(input.tx) : await prisma.$transaction(run);
  return { id: created.id };
}

/** 按时间正序列出这个通道的全部快照。 */
export async function balanceSnapshots(tenantId: string, channel: string): Promise<ChannelBalanceSnapshot[]> {
  return prisma.channelBalanceSnapshot.findMany({
    where: { tenantId, channel },
    orderBy: { takenAt: 'asc' },
  });
}

/**
 * 这个通道 `snapshotDate ≥ fromDate` 的快照(按时间正序)。D06 粗核只看回看范围内的窗口,不必每小时
 * 把全部历史读一遍(T10c)。`snapshotDate` 是 `YYYY-MM-DD`,字符串比较即日期比较。
 */
export async function balanceSnapshotsFrom(tenantId: string, channel: string, fromDate: string): Promise<ChannelBalanceSnapshot[]> {
  return prisma.channelBalanceSnapshot.findMany({
    where: { tenantId, channel, snapshotDate: { gte: fromDate } },
    orderBy: { takenAt: 'asc' },
  });
}

/** 这个通道有史以来第一张快照的归属日;一张都没有 = `null`(T10c:早于它的窗口不算「缺快照」)。 */
export async function firstBalanceSnapshotDate(tenantId: string, channel: string): Promise<string | null> {
  const row = await prisma.channelBalanceSnapshot.findFirst({
    where: { tenantId, channel },
    orderBy: [{ takenAt: 'asc' }, { id: 'asc' }],
    select: { snapshotDate: true },
  });
  return row?.snapshotDate ?? null;
}

export interface RecordSourceAttemptFacts {
  detail?: string | null;
  indexedUpTo?: string | null;
  quotaUsed?: number | null;
  quotaLimit?: number | null;
}

export interface RecordSourceAttemptInput extends RecordSourceAttemptFacts {
  tenantId: string;
  sourceKey: string;
  outcome: string;
  /** 测试专用:注入"此刻"。生产调用方不传,取真实的 `new Date()`。 */
  now?: Date;
  tx?: Prisma.TransactionClient;
}

/**
 * 记一次数据源尝试:同一事务里更新 `ReconSourceHealth`(覆盖写,记"此刻")并给
 * `ReconSourceDaily` 当天的计数原子 +1(见文件头「并发写同一行会不会丢更新」)。
 */
export async function recordSourceAttempt(input: RecordSourceAttemptInput): Promise<void> {
  const now = input.now ?? new Date();
  const tzOffsetMin = await reportTzOf(input.tenantId);
  const day = tenantDayStr(now, tzOffsetMin);
  const detail = input.detail ? input.detail.slice(0, 500) : null;
  const indexedUpTo = input.indexedUpTo ?? null;
  const quotaUsed = input.quotaUsed ?? null;
  const quotaLimit = input.quotaLimit ?? null;
  const ok = input.outcome === 'ok';

  const run = async (tx: Prisma.TransactionClient) => {
    await tx.reconSourceHealth.upsert({
      where: { tenantId_sourceKey: { tenantId: input.tenantId, sourceKey: input.sourceKey } },
      create: {
        tenantId: input.tenantId, sourceKey: input.sourceKey,
        lastAttemptAt: now, outcome: input.outcome, lastOkAt: ok ? now : null,
        detail, indexedUpTo, quotaUsed, quotaLimit,
      },
      update: {
        lastAttemptAt: now, outcome: input.outcome, detail, indexedUpTo, quotaUsed, quotaLimit,
        ...(ok ? { lastOkAt: now } : {}),
      },
    });
    await tx.reconSourceDaily.upsert({
      where: { tenantId_sourceKey_day: { tenantId: input.tenantId, sourceKey: input.sourceKey, day } },
      create: { tenantId: input.tenantId, sourceKey: input.sourceKey, day, attempts: 1, successes: ok ? 1 : 0 },
      update: { attempts: { increment: 1 }, ...(ok ? { successes: { increment: 1 } } : {}) },
    });
  };
  if (input.tx) { await run(input.tx); return; }
  await prisma.$transaction(run);
}

/**
 * 组装 `ReconSourceHealth` + 最近 7 天的 `ReconSourceDaily`,交给纯层 `sourceHealthVerdict`
 * 判定。给以后的健康页(T6c)与巡检任务用,避免各自重复组装"最近 7 天"这一段查询。
 * `recent`(T18 第②段加)= 判定用的**同一批**日计数的合计,给对账总览数据源块展示「7 日成功率」——
 * 页面上的百分比与黄灯读同一批行,不另取一次「最近 7 天」。
 */
export async function currentSourceHealthVerdict(
  tenantId: string, sourceKey: string, now: Date = new Date(),
): Promise<{ health: ReconSourceHealth | null; verdict: SourceHealthVerdict; recent: { attempts: number; successes: number } }> {
  const tzOffsetMin = await reportTzOf(tenantId);
  const todayStr = tenantDayStr(now, tzOffsetMin);
  const sinceStr = tenantDayStr(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000), tzOffsetMin);
  const [health, dailyRows] = await Promise.all([
    prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId, sourceKey } } }),
    prisma.reconSourceDaily.findMany({ where: { tenantId, sourceKey, day: { gte: sinceStr, lte: todayStr } } }),
  ]);
  const verdict = sourceHealthVerdict({
    lastAttemptAt: health?.lastAttemptAt ?? null,
    lastOkAt: health?.lastOkAt ?? null,
    recentDaily: dailyRows.map((d) => ({ attempts: d.attempts, successes: d.successes })),
    quotaUsed: health?.quotaUsed ?? null, quotaLimit: health?.quotaLimit ?? null,
    now,
  });
  const recent = dailyRows.reduce((s, d) => ({ attempts: s.attempts + d.attempts, successes: s.successes + d.successes }), { attempts: 0, successes: 0 });
  return { health, verdict, recent };
}
