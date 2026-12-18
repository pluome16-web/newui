import 'server-only';
import { prisma } from './prisma';
import { METRIC_KEYS, METRIC_META, type MetricKey, type MetricWindow } from './profileMetricDefs';

// 画像每日快照(地基批 4 · 特征库的离线层)。
//
// ── 为什么要存原始指标值,而不是只存最终档位 ──────────────────────────────
// 档位(S/A/B/C)是**当前产品对这些数的一种用法**,不是数本身。只存档位的话:
// ① 训练素材只剩几个衍生数字,信息在聚合那一步就丢了;
// ② 权重一改,历史档位之间不再可比 —— 昨天的 A 和今天的 A 不是同一件事。
// 所以快照存的是**原始值**,档位只是顺带记下来的一个当时结论。
//
// ── noData 必须是 null,绝不能是 0 ────────────────────────────────────────
// 「没充过值」和「充了 0 元」是两回事;「从没下过注」和「距上次下注 0 天」正好相反。
// 混成一个数字之后,谁也分不出来,而模型会把它当事实学进去 ——
// 这是训练数据最典型的一种污染,且**事后无法还原**(数字已经写死在历史行里)。

/** 指标口径版本。**任何指标算法/口径变更必须 bump** —— 不 bump 的话,同一列数字
 *  在时间轴上换了含义而没有任何标记,后来的人无从分辨。与 promptVersion 同一条纪律。 */
export const METRICS_VERSION = 1;

/** 快照里 metrics 的键 = `metric:window`,覆盖注册表声明的**全部**组合(不是配置引用到的那些)
 *  —— 只存"当前配置用到的",等于让特征集合随配置漂移,历史行之间不可比。 */
export function snapshotMetricKeys(): string[] {
  const out: string[] = [];
  for (const k of METRIC_KEYS) for (const w of METRIC_META[k].windows) out.push(`${k}:${w}`);
  return out;
}

export type RawMetricValue = { v: bigint | number | string } | { noData: true } | undefined;

/**
 * 把一个用户的指标值表序列化成快照 JSON(**纯函数**,可单测)。
 * - 金额是 BigInt → 存十进制字符串(JSON 没有 BigInt,ADR-18 同款口径);
 * - 缺失/无数据 → **显式 null**,而不是省略键也不是 0。
 *   省略键同样不行:读侧分不出「这一版没有这个指标」和「这个人没有数据」。
 */
export function serializeMetrics(get: (key: string) => RawMetricValue): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {};
  for (const key of snapshotMetricKeys()) {
    const val = get(key);
    if (!val || 'noData' in val) { out[key] = null; continue; }
    out[key] = typeof val.v === 'bigint' ? val.v.toString() : val.v;
  }
  return out;
}

/** 全部指标都没有数据的用户**不写快照行** —— 否则每天给每个僵尸账号写一行全 null。 */
export function hasAnyData(metrics: Record<string, string | number | null>): boolean {
  return Object.values(metrics).some((v) => v !== null);
}

export const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export interface SnapshotRow {
  userId: string;
  valueScore: number | null;
  valueBand: string | null;
  lifecycle: string | null;
  axes: Record<string, unknown>;
  metrics: Record<string, string | number | null>;
}

/**
 * 写入当日快照。**当日已有行且内容未变则跳过** —— 刷新是每 6 小时一轮 × 全量用户,
 * 无差别 upsert 是纯写放大(与物化列「只写变化行」同一条纪律)。
 * 返回实际写入的行数,供 job summary 显示。
 */
export async function writeSnapshots(tenantId: string, day: Date, rows: SnapshotRow[]): Promise<number> {
  const withData = rows.filter((r) => hasAnyData(r.metrics));
  if (withData.length === 0) return 0;

  const existing = await prisma.profileSnapshot.findMany({
    where: { tenantId, day, userId: { in: withData.map((r) => r.userId) } },
    select: { userId: true, valueScore: true, valueBand: true, lifecycle: true, metrics: true, metricsVersion: true },
  });
  const prev = new Map(existing.map((e) => [e.userId, e]));

  // **键排序后再比**:Postgres 的 jsonb 会按「键长 + 字典序」重排键,读回来的顺序
  // 与写进去的不一样 —— 直接 JSON.stringify 对比**永远不相等**,于是「未变则跳过」
  // 变成「每轮全量重写」,正是它要防的那件事(本仓库在营销 spec 上踩过同一个坑,
  // 当时的表现是运营核对迁移产物时键序乱掉)。E2E 第一次跑就是这么红的。
  const canon = (v: unknown) => JSON.stringify(v, Object.keys((v ?? {}) as object).sort());

  // **批量写,不逐行 upsert**(2026-08-02 自审查修):同一个刷新文件里就写着
  // 「逐行 update × 500 在首轮回填会拖垮任务」,而我第一版把快照写成了每人一次
  // upsert —— 全量用户 × 每 6 小时一轮,正是那条教训针对的形态。
  //
  // **但也不能用 $executeRaw**:第一次改批量时用了 raw,结果行"写成功"却查不到 ——
  // raw 参数里的 Date 在 timestamp 列上存的是本地钟面、读回被当 UTC,day 整体偏了 8 小时。
  // 这个坑 `profileRefresh.ts` 的注释里明写着(物化列的时间戳刻意不走 raw),我照样踩了。
  // 所以用 Prisma 的批量 API:先删这批人当天的行,再 createMany —— 两条语句,
  // 时区序列化由 Prisma 负责,且同事务保证不会出现"删了没写回"。
  const todo = withData.filter((r) => {
    const p = prev.get(r.userId);
    return !(p
      && p.metricsVersion === METRICS_VERSION
      && p.valueScore === r.valueScore && p.valueBand === r.valueBand && p.lifecycle === r.lifecycle
      && canon(p.metrics) === canon(r.metrics));
  });
  if (todo.length === 0) return 0;

  await prisma.$transaction([
    prisma.profileSnapshot.deleteMany({ where: { tenantId, day, userId: { in: todo.map((r) => r.userId) } } }),
    prisma.profileSnapshot.createMany({
      data: todo.map((r) => ({
        tenantId, userId: r.userId, day,
        valueScore: r.valueScore, valueBand: r.valueBand, lifecycle: r.lifecycle,
        axes: r.axes as object, metrics: r.metrics as object, metricsVersion: METRICS_VERSION,
      })),
    }),
  ]);
  const written = todo.length;
  return written;
}

/** 某个玩家近 N 天的档位变点(360 抽屉的「档位历史」)。同档连续的日子折成一段。 */
export async function bandHistory(tenantId: string, userId: string, days = 90): Promise<Array<{ day: string; band: string | null; score: number | null }>> {
  const from = utcDay(new Date(Date.now() - days * 86_400_000));
  const rows = await prisma.profileSnapshot.findMany({
    where: { tenantId, userId, day: { gte: from } },
    orderBy: { day: 'asc' },
    select: { day: true, valueBand: true, valueScore: true },
  });
  const out: Array<{ day: string; band: string | null; score: number | null }> = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    // 只保留**变点**:连续同档的日子折成一段,否则 90 天就是 90 行噪音
    if (last && last.band === r.valueBand) continue;
    out.push({ day: r.day.toISOString().slice(0, 10), band: r.valueBand, score: r.valueScore });
  }
  return out;
}

// 「档位迁移矩阵」(期初 band → 期末 band)**本批不做**,理由不是没时间:
// 它要有意义至少需要两个相隔一段时间的快照日,而快照从今天才开始攒 ——
// 今天做出来,每个租户看到的都是一张空表。一个恒为空的报表比没有报表更糟:
// 运营会以为「没人迁移」。等快照攒够(≥30 天)再做,那时它一打开就有内容。
// 记在这里而不是任务列表里,是因为读到这个文件的人才是会去做它的人。
