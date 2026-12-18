/**
 * 平台「风控健康度」的判定口径(2026-09-21,战役「风控与审计整改」T43,决定 8:
 * 平台看不看租户风控 → **只看健康度**;风控接口收成租户专属)。无 IO、客户端安全、有单测。
 *
 * 平台只需要知道「某租户的风控没人处理」,不需要知道具体案件 —— 所以这里的输入
 * 只有**计数**(按租户 × 严重度的未结数、按租户的超时数),不含玩家 / 类型 / 详情。
 *
 * ── 口径(PO 可改;刻意写成具名常量、不做成配置项)────────────────────────────
 * · **未结** = `status = 'OPEN'`;**未结高危** = 未结且严重度 `HIGH`。
 * · **超时** = 未结案件里「等待时间 > 24 小时」的条数,**不区分严重度**。
 *   等待时间 = `now − createdAt`(与风控告警页「待处理按等待最久在前」同一口径,不看 `lastHitAt`)。
 *   阈值边界:恰好 24 小时**不算**超时(`>`,不是 `>=`);判定收在 `isRiskCaseTimedOut` 一处,
 *   读侧用 `riskTimeoutCutoff` 让数据库按 `createdAt < 截止时刻` 数,两者是同一条不等式的两个写法。
 * · 决定 7 明确「先不催,只进顶栏待办」:超时**只在平台健康度里显示计数**,
 *   不催办、不通知、不触发服务状况页的黄灯降级(否则一页里永远黄着一行,真信号被埋)。
 */

/** 未结案件超过这么久没人处理,算「超时」。 */
export const RISK_TIMEOUT_HOURS = 24;
export const RISK_TIMEOUT_MS = RISK_TIMEOUT_HOURS * 3_600_000;

/** 调度器里「风控巡检」的任务键。健康度那一块的「巡检状态」直接取服务状况页那一行,不另写判定。 */
export const RISK_SWEEP_JOB_KEY = 'risk-sweep';

/**
 * 这条未结案件是否已超时。`>` 不是 `>=`:恰好 24 小时还没超。
 * 读侧不逐条调它(那要把案件全读出来),而是用 `riskTimeoutCutoff` 让数据库按 `createdAt < 截止时刻` 数 ——
 * `test/riskHealthSpec.test.ts` 用同一批边界值把两种写法对拍。
 */
export function isRiskCaseTimedOut(createdAtMs: number, nowMs: number): boolean {
  return nowMs - createdAtMs > RISK_TIMEOUT_MS;
}

/** 库里要数的「超时」案件的 `createdAt` 上界(不含):`createdAt < 这个时刻` ⇔ 等待时间 > 阈值。 */
export function riskTimeoutCutoff(nowMs: number): Date {
  return new Date(nowMs - RISK_TIMEOUT_MS);
}

/** 「未结」的状态值。读侧的 `where` 与下面 `buildRiskHealth` 的过滤共用这一个,各写一遍的形态是「库里筛了、纯层没筛(或反过来)」。 */
export const RISK_OPEN_STATUS = 'OPEN' as const;

/** 读侧一次聚合的原始形状:按租户 × 严重度 × 状态的案件数。 */
export interface OpenBySeverityRow { tenantId: string; severity: string; status: string; count: number }
/** 读侧另一次聚合:按租户 × 状态的「等待超过阈值」案件数。 */
export interface TimedOutRow { tenantId: string; status: string; count: number }
export interface TenantNameRow { id: string; name: string; slug: string }

export interface RiskHealthRow {
  tenantId: string; slug: string; name: string;
  /** 未结案件总数(任意严重度)。让「未结高危 0 · 超时 0」的行看得出为什么在表里。 */
  open: number;
  /** 未结且高危。 */
  openHigh: number;
  /** 未结里等待超过阈值的条数(任意严重度)。 */
  timedOut: number;
}

export interface RiskHealthOverview {
  /** 只含有未结案件的租户;按「未结高危降序、超时降序」,再按名字稳定排序。 */
  rows: RiskHealthRow[];
  total: { open: number; openHigh: number; timedOut: number };
  timeoutHours: number;
}

/**
 * 把两次聚合结果拼成展示用的一张表。
 * · 只列「有未结案件」的租户(其余不占行);
 * · 租户名查不到(刚被删 / 聚合与名单之间的时间差)时不丢行,名字退回 id —— 丢行等于把一个没人处理的案件藏起来;
 * · 排序:未结高危 ↓、超时 ↓、名字 ↑(结果稳定,同数的行不会每次刷新互换位置)。
 */
export function buildRiskHealth(
  bySeverity: OpenBySeverityRow[],
  timedOut: TimedOutRow[],
  tenants: TenantNameRow[],
): RiskHealthOverview {
  const tenantBy = new Map(tenants.map((t) => [t.id, t]));
  const acc = new Map<string, { open: number; openHigh: number; timedOut: number }>();
  const slot = (id: string) => {
    let s = acc.get(id);
    if (!s) { s = { open: 0, openHigh: 0, timedOut: 0 }; acc.set(id, s); }
    return s;
  };
  // **只数未结**:读侧的 `where` 已经筛过一遍,这里再按状态过滤是让「已处理的不算」这条口径
  // 落在有单测的纯层里 —— 只靠库里的 where,别人改了那句就没有任何东西会红。
  for (const r of bySeverity) {
    if (r.status !== RISK_OPEN_STATUS) continue;
    const s = slot(r.tenantId);
    s.open += r.count;
    if (r.severity === 'HIGH') s.openHigh += r.count;
  }
  for (const r of timedOut) {
    if (r.status !== RISK_OPEN_STATUS) continue;
    slot(r.tenantId).timedOut += r.count;
  }

  const rows: RiskHealthRow[] = [];
  for (const [tenantId, s] of acc) {
    if (s.open <= 0) continue;
    const t = tenantBy.get(tenantId);
    rows.push({ tenantId, slug: t?.slug ?? tenantId, name: t?.name ?? tenantId, ...s });
  }
  rows.sort((a, b) => b.openHigh - a.openHigh || b.timedOut - a.timedOut || a.name.localeCompare(b.name, 'zh-Hans-CN') || a.tenantId.localeCompare(b.tenantId));
  return {
    rows,
    total: rows.reduce((t, r) => ({ open: t.open + r.open, openHigh: t.openHigh + r.openHigh, timedOut: t.timedOut + r.timedOut }), { open: 0, openHigh: 0, timedOut: 0 }),
    timeoutHours: RISK_TIMEOUT_HOURS,
  };
}
