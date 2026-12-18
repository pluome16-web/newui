import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { churnRisk } from './churnRisk';
import { profileConfigOf } from './profileConfig';
import { lifecycleOf, scoreValueAxis, type LifecycleKey, type ValueBand } from './profileEngine';
import { allMetricRefs, loadMetricValues, loadProfileContext, metricRefsOf } from './profileMetrics';
import { serializeMetrics, writeSnapshots, utcDay, type SnapshotRow } from './profileSnapshot';
import type { MetricKey, MetricWindow } from './profileMetricDefs';

// 用户画像 · 物化刷新(照 refreshRiskBands 模式:分批扫描 + 只写变化行 + oldestAge 监控)。
// 物化的只有高频读的三个量:valueScore / valueBand / lifecycle(列表筛选 + 营销快照);
// 活跃/奖金健康/资金黏性三轴抽屉实时算,不在此。
// 部署后必须先跑一轮(scripts/profile-backfill.ts)—— 存量用户顶着列默认值时全是错档。

/** 刷新一个租户。**只写 (score, band, lifecycle) 任一真实变化的行** —— User 表在捕获链上,
 *  写放大 = 自托管 OutboxEvent 洪水;变化行数天然正比于真实活跃,首轮回填除外(全量,一次性)。 */
function dedupeRefs(refs: Array<{ metric: MetricKey; window: MetricWindow }>) {
  const seen = new Set<string>();
  return refs.filter((r) => { const k = `${r.metric}:${r.window}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** 指标值 → number | null。`noData` 是**没数据**,不是 0 —— 当 0 用会把新人算成最危险。 */
function numOf(v: unknown): number | null {
  if (!v || (typeof v === 'object' && 'noData' in (v as object))) return null;
  const raw = (v as { v?: bigint | number }).v;
  if (raw == null) return null;
  return typeof raw === 'bigint' ? Number(raw) : raw;
}

export async function refreshProfiles(
  tenant: Tenant, opts: { batchSize?: number; now?: Date } = {},
): Promise<{ scanned: number; changed: number; snapshotRows: number; snapshotErrors: number; invalidConfig: boolean }> {
  const batchSize = opts.batchSize ?? 500;
  const now = opts.now ?? new Date();
  const { config, invalid } = profileConfigOf(tenant);
  // 物化列只需要价值轴的指标,但**快照要存全量组合**(见 profileSnapshot 文件头:
  // 只存配置引用到的,特征集合会随配置漂移,历史行之间就不可比了)。取并集一次算完。
  const refs = dedupeRefs([...metricRefsOf(config, ['value']), ...allMetricRefs()]);
  let cursor: string | undefined;
  let scanned = 0, changed = 0, snapshotRows = 0, snapshotErrors = 0;

  for (;;) {
    const batch = await prisma.user.findMany({
      where: { tenantId: tenant.id },
      select: { id: true, valueScore: true, valueBand: true, lifecycle: true, churnScore: true },
      orderBy: { id: 'asc' },
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (batch.length === 0) break;
    scanned += batch.length;
    cursor = batch[batch.length - 1].id;

    const ids = batch.map((u) => u.id);
    const [ctxBy, valuesBy] = await Promise.all([
      loadProfileContext(tenant.id, ids, config, now),
      loadMetricValues(tenant.id, ids, refs, config, now),
    ]);

    const upd: { id: string; score: number | null; band: ValueBand; lifecycle: LifecycleKey; churn: number | null }[] = [];
    const snaps: SnapshotRow[] = [];
    for (const u of batch) {
      const ctx = ctxBy.get(u.id);
      if (!ctx) continue;
      const values = valuesBy.get(u.id) ?? new Map();
      const axis = scoreValueAxis(config, (m, w) => values.get(`${m}:${w}`), ctx);
      const band = axis.band ?? 'none';
      const lifecycle = lifecycleOf(config.lifecycle, ctx);
      // **快照对每个算得出来的用户都记**,与「物化列只写变化行」是两件事:
      // 物化列是当前状态(变了才需要写),快照是**历史**(没变也是那一天的事实)。
      // 写不写由 writeSnapshots 按「与当日已有行是否相同」判定,不看物化列变没变。
      snaps.push({
        userId: u.id, valueScore: axis.score, valueBand: band, lifecycle,
        axes: { value: axis.score },
        metrics: serializeMetrics((key) => values.get(key) as never),
      });
      // 流失分(2026-08-03):**输入全部已经在手上**(ctx + values 就是上面那两个批量查询的
      // 产物),所以这里不新增任何一次查询 —— 只是把 360 抽屉现算的那件事顺手存下来。
      // 口径与抽屉**同一个函数**:抽屉实时算、这里物化,两者允许有最多 6h 的时间差,
      // 但同一份输入必须得同一个值(判据落在纯函数上,不比较两个不同时刻算出来的数)。
      const churn = churnRisk({
        recencyDays: ctx.daysSinceLastBet,
        activeDays30: ctx.activeDays30,
        activeDaysPrev: ctx.activeDaysPrev,
        activeDaysRecent: ctx.activeDaysRecent,
        tenureDays: ctx.tenureDays,
        balanceRatioBps: numOf(values.get('balanceRatio:lifetime')),
        withdrawCount90: numOf(values.get('withdrawCount:d90')),
      }).score;

      // **churn 必须进变化判据**:漏掉它的话,一个档位没变、只有流失分变了的玩家会被跳过,
      // 分数从此不再更新且**没有任何信号** —— 与 valueBandAt 那条「时间戳从此不再刷新、
      // 监控被这几行永久顶高」同型。
      //
      // ⚠️ 代价先说清:`recencyDays` 每天 +1,于是绝大多数人的流失分**每轮都在变**,
      // 「只写变化行」这个优化因此基本失效,summary 里的 `changed` 会从「少数」跳到
      // 接近 `scanned`。**这是预期,不是故障**。不用「变化超过 N 分才算变」去压写入量:
      // 那会让分数在阈值内永远不更新而零信号,正是本项目反复吃亏的形态。
      if (axis.score === u.valueScore && band === u.valueBand && lifecycle === u.lifecycle && churn === u.churnScore) continue;
      upd.push({ id: u.id, score: axis.score, band, lifecycle, churn });
    }

    // 快照写在物化列之外、且**不参与那个事务** —— 它是分析用的派生数据,
    // 失败不该回滚玩家档位(档位是营销/风控在线读的东西,优先级高一档)。
    // 失败**计数而不是静默吞掉**:`.catch(() => 0)` 会让"快照一行没写"看起来完全正常,
    // 而这正是本项目最忌讳的形态(自审查时确实撞上了:raw 时区把行写偏,返回值却是 2)。
    try {
      snapshotRows += await writeSnapshots(tenant.id, utcDay(now), snaps);
    } catch {
      snapshotErrors += 1; // 派生数据,不阻断档位刷新;但必须在 summary 里看得见
    }

    if (upd.length > 0) {
      // 单条 VALUES 批量 UPDATE(逐行 update × 500 在首轮回填会拖垮任务)。
      // score 用 -1 传 NULL(unnest 不带 null int),NULLIF 还原。
      // **时间戳刻意不走 raw**:raw 参数 Date 在 timestamp(3) 列上存本地钟面、读回被当 UTC,
      // 实测差出 +8h(oldestBandChangeAgeHours 变负);Prisma updateMany 的时区序列化才是对的。
      // 两条语句包成**一个事务**:值与时间戳要么一起落、要么都不落。拆开的话,崩在中间会
      // 留下"档位已更新、时间戳还是旧的"的行 —— 下一轮按值相等跳过它,时间戳从此不再刷新,
      // oldestBandChangeAgeHours 被这几行永久顶高(假告警;若时间戳为 null 则反向:监控数不到它)。
      await prisma.$transaction([
        prisma.$executeRaw`
          UPDATE "User" u SET
            "valueScore" = NULLIF(v.score, -1),
            "valueBand" = v.band,
            "lifecycle" = v.lifecycle,
            "churnScore" = NULLIF(v.churn, -1)
          FROM (
            SELECT * FROM unnest(
              ${upd.map((r) => r.id)}::text[],
              ${upd.map((r) => r.score ?? -1)}::int[],
              ${upd.map((r) => r.band)}::text[],
              ${upd.map((r) => r.lifecycle)}::text[],
              ${upd.map((r) => r.churn ?? -1)}::int[]
            ) AS t(id, score, band, lifecycle, churn)
          ) v
          WHERE u.id = v.id AND u."tenantId" = ${tenant.id}`,
        prisma.user.updateMany({
          where: { tenantId: tenant.id, id: { in: upd.map((r) => r.id) } },
          data: { valueBandAt: now, lifecycleAt: now, churnScoreAt: now },
        }),
      ]);
      changed += upd.length;
    }
    if (batch.length < batchSize) break;
  }
  return { scanned, changed, snapshotRows, snapshotErrors, invalidConfig: invalid };
}

/** 配置预演:用**给定配置**试算全租户档位/状态分布,**不写库**。
 *  配置页「保存前预演」用它展示 S:12→45 的对照(PRD §3.3 ③:调参会即时改变营销人群,
 *  爆炸半径必须先可见再落库)。与 refreshProfiles 共用同一求值路径 —— 预演即真值。 */
export async function previewDistribution(
  tenant: Tenant, config: import('./profileConfig').ProfileConfig, opts: { batchSize?: number; now?: Date } = {},
): Promise<{ valueBands: Record<string, number>; lifecycles: Record<string, number>; scanned: number }> {
  const batchSize = opts.batchSize ?? 500;
  const now = opts.now ?? new Date();
  const refs = metricRefsOf(config, ['value']);
  const valueBands: Record<string, number> = {};
  const lifecycles: Record<string, number> = {};
  let cursor: string | undefined;
  let scanned = 0;

  for (;;) {
    const batch = await prisma.user.findMany({
      where: { tenantId: tenant.id },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (batch.length === 0) break;
    scanned += batch.length;
    cursor = batch[batch.length - 1].id;
    const ids = batch.map((u) => u.id);
    const [ctxBy, valuesBy] = await Promise.all([
      loadProfileContext(tenant.id, ids, config, now),
      loadMetricValues(tenant.id, ids, refs, config, now),
    ]);
    for (const id of ids) {
      const ctx = ctxBy.get(id);
      if (!ctx) continue;
      const values = valuesBy.get(id) ?? new Map();
      const axis = scoreValueAxis(config, (m, w) => values.get(`${m}:${w}`), ctx);
      const band = axis.band ?? 'none';
      const lc = lifecycleOf(config.lifecycle, ctx);
      valueBands[band] = (valueBands[band] ?? 0) + 1;
      lifecycles[lc] = (lifecycles[lc] ?? 0) + 1;
    }
    if (batch.length < batchSize) break;
  }
  return { valueBands, lifecycles, scanned };
}

/** 全租户刷新(scheduler job)。逐租户串行:维护任务不与在线路径抢连接。 */
export async function refreshProfilesAll(now = new Date()): Promise<{
  tenants: number; scanned: number; changed: number; snapshotRows: number; snapshotErrors: number; invalidConfigs: number; oldestBandChangeAgeHours: number;
}> {
  const tenants = await prisma.tenant.findMany({ where: { status: 'ACTIVE' } });
  let scanned = 0, changed = 0, snapshotRows = 0, snapshotErrors = 0, invalidConfigs = 0;
  for (const t of tenants) {
    const r = await refreshProfiles(t, { now });
    scanned += r.scanned; changed += r.changed; snapshotRows += r.snapshotRows; snapshotErrors += r.snapshotErrors;
    if (r.invalidConfig) invalidConfigs += 1; // 坏配置回退默认在跑 —— 必须可见,不许静默
  }
  // ⚠️ **勘误(2026-08-26):这个数不是「刷新掉队」的信号,别拿它当告警判据。**
  // 时间戳只在**档位真的变了**时才写(未变的行 `continue`,避免写放大与捕获事件),
  // 所以一个档位长期稳定的玩家,他的时间戳永远停在最后一次变化 —— 这个数
  // **随时间无限增长,与刷新健不健康无关**。据它报黄会得到一行"永远黄着的卡",
  // 而本项目明文禁止那种(一页里有一行永远黄的,整页就没人看了)。
  // **真正的掉队信号已经有了**:任务表按 `cronSpec.classifyCron` 的间隔判「延迟」。
  // 本字段保留的意义只剩一个:回填/排查时看一眼"最老的一次档位变更有多久"。
  const oldest = await prisma.user.findFirst({ where: { valueBandAt: { not: null } }, orderBy: { valueBandAt: 'asc' }, select: { valueBandAt: true } });
  const oldestBandChangeAgeHours = oldest?.valueBandAt ? Math.round((now.getTime() - oldest.valueBandAt.getTime()) / 3_600_000) : 0;
  return { tenants: tenants.length, scanned, changed, snapshotRows, snapshotErrors, invalidConfigs, oldestBandChangeAgeHours };
}
