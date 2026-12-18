import { prisma } from './prisma';
import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

// 进程内缓存 + 跨实例失效通道的**通用机件**(批六第二段 §3.3,2026-08-25)。
// 形状照抄 `promoRuleCache`(它先趟出了这条路),抽出来是因为本批要再造两个同形的面
// (租户行 / 游戏目录),各抄一遍必然漂(promoRuleCache 本身不动 —— 它多了截断计数等
// 专有逻辑,硬套进通用件反而两边都难读)。
//
// ── 失效模型(与 promoRuleCache 完全一致)────────────────────────────────────
// · 正常失效走 SystemState 版本号:写侧 bump → 其它实例在下一次版本读时重载。
//   版本读自身带极短 TTL(2s),否则每次 get 都要一次 SystemState 查询,省下的又还回去。
// · **绝对 TTL(10s)是硬兜底**:bump 是独立写,丢了(写侧漏调 / DB 抖动)版本号不动,
//   只按版本比对快照就永不过期。有绝对 TTL 后,即使一个写侧从没接 bump,
//   staleness 上界也是 10s —— 这正是 PRD「运营改配置 ≤10 秒全实例生效」的保证来源。
//   推论:**漏接一个 bump 调用点不是缺陷,只是那条写路径退化到 10s 生效**;
//   bump 的价值是让主要后台写路径做到秒级。
//
// ── 为什么不用 React cache()(会炸,别试)───────────────────────────────────
// React `cache` 只存在于 server 条件导出;本仓库 E2E 用 tsx/CJS 直接 import 服务层,
// 取到 undefined —— 2026-08-08 实测 19 个测试文件在 import 阶段整个中止而 typecheck 全绿。
//
// ── 多实例下的正确性 ─────────────────────────────────────────────────────────
// 每实例各有一份 Map,互不共享 —— 这对「全实例相同、低频变更」的数据(租户行/目录)
// 是等效的;需要跨实例共享**可变状态**的场景(nonce)已由 §3.1 用 Postgres 解决。

const VERSION_TTL_MS = 2_000;
const SNAPSHOT_TTL_MS = 10_000;

interface Entry<T> { version: string; value: T; at: number }

export interface VersionedCache<T> {
  get(key: string): Promise<T>;
  /** 写侧调用:让所有实例在 ≤2s(版本 TTL)内重载;本进程立即失效。 */
  bump(): Promise<void>;
  /** 事务内 bump:与业务写同事务,要么都成要么都不成。提交后调 invalidateLocal()。 */
  bumpInTx(tx: Tx): Promise<void>;
  invalidateLocal(): void;
  /** 测试后门:清空本进程快照(生产路径不调用)。 */
  _clearForTest(): void;
}

export interface CacheFaceStats {
  name: string; hits: number; misses: number; entries: number;
  /** 这个面每分钟被读多少次(自进程启动)。判「命中率低」之前必须先看它 —— 见下。 */
  readsPerMinute: number;
}

/**
 * **判命中率之前的流量门槛**(2026-08-31 由一次实机截图反推)。
 *
 * 命中率低有两种完全不同的原因,而它们在数字上长得一样:
 *  ① 缓存没起作用(键太散 / 失效太频繁)—— 该报;
 *  ② **读的间隔比快照 TTL 还长** —— 每次都是冷读,必然低,而这**完全正常**:
 *     闲置或低流量的实例就该是这样,报了也没有任何可做的动作。
 *
 * 2026-08-31 实测:同一套缓存,密集读 200 轮命中率 **100%**;而生产(演示期,几乎没有流量)
 * 显示 categoryMaps 0%、gameCatalog 25%,于是那张卡一直黄着 ——
 * 而本项目明写「一页里只要有一行永远黄的,整页就没人看了」。
 *
 * 门槛由 TTL 推出来,不是拍的:快照 10 秒过期,平均每 2 秒被读一次(=30 次/分)时,
 * 一个 TTL 窗口里才有约 5 次读,命中率才开始有意义。低于它就只报数字、不下结论。
 */
export const HIT_RATE_MIN_RPM = 30;

// 所有面登记在此,服务状况页据此渲染命中率水位 —— PRD:「只有当水位说进程内缓存
// 不够时才引 Redis」,所以水位必须从第一天就在,不是等出了问题再补。
const FACES: Array<{ name: string; stats: () => CacheFaceStats }> = [];
export function cacheFaceStats(): CacheFaceStats[] {
  return FACES.map((f) => f.stats());
}

const WRITE_ACTIONS = new Set([
  'create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany',
]);

/**
 * 结构性失效:监听 Prisma 对指定模型的**任何写操作**,写完自动 bump。
 * 手工在写侧接 bump 的问题是调用点会漏(目录类写侧有 8 个路由 + 2 个同步任务,
 * E2E 还会绕过路由直写库)—— 漏一个就是 10s 生效窗口。装在中间件层后,
 * 「写了但没失效」在结构上不可能超过 TTL,新写的代码也天然被覆盖。
 *
 * 已知取舍:交互事务内的写会在**提交前**触发 bump(中间件包的是单个操作)。
 * 极端时序下别的实例可能"带着新版本号读到旧数据",停留上界 = 快照 TTL(10s)。
 * 事务型写侧(mutateTenantConfig)保留提交后的手工 bump 精确兜住这一段。
 */
export function invalidateOnWrite(models: string[], bump: () => Promise<void>): void {
  // dev 热重载会重复执行模块顶层代码,而 prisma client 经 globalThis 复用 ——
  // 不去重的话中间件逐次叠加,每次写被 bump N 次。按模型清单在全局记一次。
  const g = globalThis as { __vcWatchKeys?: Set<string> };
  g.__vcWatchKeys ??= new Set();
  const dedupeKey = models.join(',');
  if (g.__vcWatchKeys.has(dedupeKey)) return;
  g.__vcWatchKeys.add(dedupeKey);
  const watch = new Set(models);
  prisma.$use(async (params, next) => {
    const result = await next(params);
    if (params.model && watch.has(params.model) && WRITE_ACTIONS.has(params.action)) {
      await bump().catch(() => { /* 失效写挂了不该打断业务写;TTL 兜底 */ });
    }
    return result;
  });
}

function nextVersionValue(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function makeVersionedCache<T>(opts: {
  /** 面的名字,进服务状况页(如 'tenant' / 'catalog')。 */
  name: string;
  /** SystemState 版本键(如 'cache:tenant:version')。 */
  versionKey: string;
  /** 按 key 真加载。**key 必须自带租户标识**(隔离规则;守卫钉住调用面)。 */
  load: (key: string) => Promise<T>;
  snapshotTtlMs?: number;
}): VersionedCache<T> {
  const snapshotTtl = opts.snapshotTtlMs ?? SNAPSHOT_TTL_MS;
  const cache = new Map<string, Entry<T>>();
  let versionCache: { value: string; at: number } | null = null;
  let hits = 0;
  let misses = 0;

  async function currentVersion(): Promise<string> {
    const now = Date.now();
    if (versionCache && now - versionCache.at < VERSION_TTL_MS) return versionCache.value;
    try {
      const row = await prisma.systemState.findUnique({ where: { key: opts.versionKey }, select: { value: true } });
      const value = row?.value ?? 'v0';
      versionCache = { value, at: now };
      return value;
    } catch {
      // 版本读挂了不该把整条读路径打死 —— 返回一个必然 miss 的值,退化成直读。
      return `err-${now}`;
    }
  }

  const startedAt = Date.now();
  FACES.push({
    name: opts.name,
    stats: () => {
      const mins = Math.max((Date.now() - startedAt) / 60_000, 1 / 60); // 至少按 1 秒算,避免除零
      return { name: opts.name, hits, misses, entries: cache.size, readsPerMinute: Math.round((hits + misses) / mins) };
    },
  });

  return {
    async get(key: string): Promise<T> {
      const version = await currentVersion();
      const hit = cache.get(key);
      if (hit && hit.version === version && Date.now() - hit.at < snapshotTtl) {
        hits += 1;
        return hit.value;
      }
      misses += 1;
      const value = await opts.load(key);
      cache.set(key, { version, value, at: Date.now() });
      return value;
    },
    async bump(): Promise<void> {
      const v = nextVersionValue();
      await prisma.systemState.upsert({ where: { key: opts.versionKey }, create: { key: opts.versionKey, value: v }, update: { value: v } });
      versionCache = null;
    },
    async bumpInTx(tx: Tx): Promise<void> {
      const v = nextVersionValue();
      await tx.systemState.upsert({ where: { key: opts.versionKey }, create: { key: opts.versionKey, value: v }, update: { value: v } });
    },
    invalidateLocal(): void {
      versionCache = null;
    },
    _clearForTest(): void {
      cache.clear();
      versionCache = null;
      hits = 0;
      misses = 0;
    },
  };
}
