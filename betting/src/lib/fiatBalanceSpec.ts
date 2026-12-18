import { reconRuleOf } from './reconRuleRegistry';
import { tenantDayStr } from './reconEvidenceSpec';
import { dayWindowBounds } from './chainEvidenceSpec';

/**
 * **法币通道商户余额粗核(D06)· 判定纯层**(T10c,战役「对账优化」)。无 IO、不带 `server-only`。
 * IO 层 `fiatBalanceRecon.ts` 只把这里的结论落库,窗口 / 容差 / 边界合并 / 核不了原因**只在这里一份**。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §1.4 截止时刻口径 · §3.6 D06 · §3.0.4 容差 · 台账 D-532。
 *
 * ── 判定层不认识任何具体通道(PRD §2.7 实施约束 1,承重)──────────────────────────
 * 与 `fiatReconSpec.ts` 同一条守卫(`test/fiatReconSpecChannelNeutral.test.ts` 扫描面含本文件):
 * 本文件不许出现任何具体通道的名字与它专有的 metadata 键。余额取哪个字段、单位怎么换、日切几点,
 * 全部由通道适配器翻好交进来。
 *
 * ── 口径(D-532)────────────────────────────────────────────────────────────
 * · **快照**:每个 (租户, 通道) 每个通道日一张,在通道日界 + 等待窗口(规则登记表 D06 的
 *   `candidateWindowMs`,30 分钟)之后才拍;当天没拍成就一直试到当天结束,过了当天 = 这天缺快照
 *   (余额接口只给「此刻」,过去某一刻的余额补不回来)。
 * · **窗口 D** = (D 日快照时刻, D+1 日快照时刻]:对方变化量 = 后一张余额 − 前一张;我方变化量 =
 *   `creditedAt` 落在这段时间里的入账单 Σ(实付 − 手续费);**按快照时刻切,不按日界切**(§1.4)。
 * · **容差** = 窗口内笔数 × 规则登记表 D06 的 `toleranceMinor`(1 分;手续费逐笔取整误差上界)。
 * · **差额** = 我方变化量 − 对方变化量(与 D05 同一符号口径:正 = 我方账上多 → 对方余额少了 →
 *   `balance_down`;负 = 对方余额多出来 → `balance_up`)。
 * · **已生效商户出金**(T10e,台账 D-562):我方变化量 = 入账净额 − 窗口内**已生效**(审批通过)的商户出金登记合计;
 *   判定那一刻还没批的不算。**容差不因出金变化**(仍按入账笔数)。边界合并时两段的出金一并累加(`addOurs`)。
 * · **边界漂移推迟一天**:窗口 N 超容差先不下结论(待下一窗口);N+1 的快照出来后把 N 与 N+1 合并
 *   重判 —— 合并后在容差内 → 两个窗口都判「边界合并一致」;合并后仍超 → 为 N 按自己的数建单,
 *   N+1 按自己的数继续走同一规则;N+1 缺快照或核不了 → N 按自己的数建单(不能无限等)。
 * · **核不了**:任一端缺快照(不跨缺口合并计算)· 窗口里有实付或手续费未知的入账单(不猜)。
 */

/** 回看多少个窗口(天):调度停了几天,恢复后这个范围内还没下结论的窗口照样补判。 */
export const D06_LOOKBACK_DAYS = 8;

export type BalanceKind = 'balance_up' | 'balance_down';

/** `ReconRun` 的维度拼法:`D06:<通道>`(与 `D05:<通道>` 同一惯例)。 */
export function d06RunDimension(channel: string): string {
  return `D06:${channel}`;
}

/** 差错单去重键:每个 (细类, 通道, 窗口) 一张。窗口 = 前一张快照的通道日。 */
export function d06DedupeKey(kind: BalanceKind, channel: string, windowDate: string): string {
  return `D06:${kind}:${channel}:${windowDate}`;
}

/** 来源健康表的数据源键:`<通道>:balance`(schema 注释里的形状)。 */
export function balanceSourceKey(channel: string): string {
  return `${channel}:balance`;
}

// ── 通道日 ─────────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;

/** 一个时刻落在哪个通道日(按适配器给的日切,不按租户时区)。 */
export function channelDayOf(at: Date, dayCutOffsetMin: number): string {
  return tenantDayStr(at, dayCutOffsetMin);
}

/** 通道日加减 n 天。 */
export function addChannelDays(day: string, n: number, dayCutOffsetMin: number): string {
  const { start } = dayWindowBounds(day, dayCutOffsetMin);
  // 中午取日,避开日界本身的舍入。
  return tenantDayStr(new Date(start.getTime() + n * DAY_MS + 12 * 60 * 60 * 1000), dayCutOffsetMin);
}

/**
 * 此刻该拍哪一天的快照:当前通道日的日界 + 等待窗口(规则登记表 D06)已过 → 返回当前通道日;
 * 还没过 → `null`(不查)。只会返回「今天」—— 过去的日子补不回来(余额接口只给此刻)。
 */
export function snapshotDueDay(now: Date, dayCutOffsetMin: number): string | null {
  const today = channelDayOf(now, dayCutOffsetMin);
  const dueAt = dayWindowBounds(today, dayCutOffsetMin).start.getTime() + reconRuleOf('D06').candidateWindowMs;
  return now.getTime() >= dueAt ? today : null;
}

/** 要判的窗口:今天之前 {@link D06_LOOKBACK_DAYS} 天到昨天(升序)。窗口 D 要等 D+1 的快照,今天的窗口还没有终点。 */
export function lookbackWindowDates(now: Date, dayCutOffsetMin: number): string[] {
  const today = channelDayOf(now, dayCutOffsetMin);
  const out: string[] = [];
  for (let back = D06_LOOKBACK_DAYS; back >= 1; back--) out.push(addChannelDays(today, -back, dayCutOffsetMin));
  return out;
}

// ── 快照 ───────────────────────────────────────────────────────────────────────

export interface SnapshotPoint {
  snapshotDate: string;
  takenAt: Date;
  balanceMinor: bigint;
}

/**
 * 每个通道日取一张快照:同一天有多张(并发写穿了应用层幂等这种边界)时取**最早**的那张 ——
 * 确定性地选,重跑不会换一张来算。
 */
export function dailySnapshots<T extends SnapshotPoint>(rows: readonly T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of rows) {
    const cur = out.get(r.snapshotDate);
    if (!cur || r.takenAt.getTime() < cur.takenAt.getTime()) out.set(r.snapshotDate, r);
  }
  return out;
}

// ── 我方变化量 ─────────────────────────────────────────────────────────────────

export interface WindowOurs {
  /** 窗口里入账的单数(容差按它算)。 */
  count: number;
  /** Σ(实付 − 手续费),只含两者都已知的单。 */
  netMinor: bigint;
  paidMinor: bigint;
  feeMinor: bigint;
  /** 实付未知的单数(> 0 → 核不了)。 */
  paidUnknownCount: number;
  /** 手续费未知的单数(> 0 → 核不了,不猜)。 */
  feeUnknownCount: number;
  /**
   * 窗口内**已生效**的商户出金登记合计(T10e)。纯层 `sumOurs` 只算入账单、不填它(缺省 = 0);
   * IO 层 `fiatBalanceRecon.windowOurs` 读登记表填上。判定时从我方变化量里扣掉。
   */
  merchantWithdrawnMinor?: bigint;
}

/**
 * {@link sumOurs} 的完整返回:D06 读 {@link WindowOurs} 那几格(净额只算两项都已知的单);
 * **法币日汇总(D07,T11c)**另读「各自已知」两格 —— 一张单实付已知、手续费未知,实付照样进实付合计,
 * 手续费不进、只进未知计数。D06 判定不读这两格(窗口里有任一项未知就核不了,不存在「部分合计」)。
 */
export interface OursTotals extends WindowOurs {
  /** Σ实付,只要这张单实付已知就计入(不看手续费)。 */
  paidKnownMinor: bigint;
  /** Σ手续费,只要这张单手续费已知就计入(不看实付)。 */
  feeKnownMinor: bigint;
}

/** 窗口里逐单的实付 / 手续费(适配器翻好的,取不到 = `null`)→ 合计。 */
export function sumOurs(items: readonly { paidMinor: bigint | null; feeMinor: bigint | null }[]): OursTotals {
  const acc: OursTotals = {
    count: 0, netMinor: 0n, paidMinor: 0n, feeMinor: 0n, paidUnknownCount: 0, feeUnknownCount: 0, paidKnownMinor: 0n, feeKnownMinor: 0n,
  };
  for (const it of items) {
    acc.count++;
    if (it.paidMinor === null) acc.paidUnknownCount++; else acc.paidKnownMinor += it.paidMinor;
    if (it.feeMinor === null) acc.feeUnknownCount++; else acc.feeKnownMinor += it.feeMinor;
    if (it.paidMinor === null || it.feeMinor === null) continue;
    acc.paidMinor += it.paidMinor;
    acc.feeMinor += it.feeMinor;
    acc.netMinor += it.paidMinor - it.feeMinor;
  }
  return acc;
}

/** 两段 {@link sumOurs} 的结果相加(日汇总按游标分批取数、逐批累加用,T11c)。 */
export function addOursTotals(a: OursTotals, b: OursTotals): OursTotals {
  return { ...addOurs(a, b), paidKnownMinor: a.paidKnownMinor + b.paidKnownMinor, feeKnownMinor: a.feeKnownMinor + b.feeKnownMinor };
}

function addOurs(a: WindowOurs, b: WindowOurs): WindowOurs {
  return {
    count: a.count + b.count, netMinor: a.netMinor + b.netMinor, paidMinor: a.paidMinor + b.paidMinor,
    feeMinor: a.feeMinor + b.feeMinor, paidUnknownCount: a.paidUnknownCount + b.paidUnknownCount,
    feeUnknownCount: a.feeUnknownCount + b.feeUnknownCount,
    merchantWithdrawnMinor: (a.merchantWithdrawnMinor ?? 0n) + (b.merchantWithdrawnMinor ?? 0n),
  };
}

/** 容差 = 笔数 × 每笔容差(规则登记表 D06,`toleranceScale: 'per_item'`)。 */
export function balanceToleranceMinor(count: number): bigint {
  const rule = reconRuleOf('D06');
  return rule.toleranceScale === 'per_item' ? rule.toleranceMinor * BigInt(count) : rule.toleranceMinor;
}

// ── 单个窗口的判定 ────────────────────────────────────────────────────────────

export interface WindowFigures {
  /** 对方变化量 = 后一张余额 − 前一张。 */
  theirsDeltaMinor: bigint;
  oursNetMinor: bigint;
  count: number;
  toleranceMinor: bigint;
  /** 我方 − 对方(我方 = 入账净额 − 已生效商户出金)。 */
  diffMinor: bigint;
  /** 窗口内已生效的商户出金登记合计(T10e;没有 = 0)。页面「已登记出金」列显示它。 */
  merchantWithdrawnMinor: bigint;
}

export type BalanceWindowJudge =
  | ({ outcome: 'consistent' } & WindowFigures)
  | ({ outcome: 'over'; kind: BalanceKind } & WindowFigures)
  | { outcome: 'unresolvable'; reason: string };

/** 一段 (prev 快照, next 快照] 的判定。 */
export function judgeBalanceWindow(prev: SnapshotPoint, next: SnapshotPoint, ours: WindowOurs): BalanceWindowJudge {
  if (ours.paidUnknownCount > 0) return { outcome: 'unresolvable', reason: `${ours.paidUnknownCount} 笔入账单实付未知` };
  if (ours.feeUnknownCount > 0) return { outcome: 'unresolvable', reason: `${ours.feeUnknownCount} 笔入账单手续费未知` };
  const theirsDeltaMinor = next.balanceMinor - prev.balanceMinor;
  const merchantWithdrawnMinor = ours.merchantWithdrawnMinor ?? 0n;
  const diffMinor = (ours.netMinor - merchantWithdrawnMinor) - theirsDeltaMinor;
  const toleranceMinor = balanceToleranceMinor(ours.count);
  const fig: WindowFigures = { theirsDeltaMinor, oursNetMinor: ours.netMinor, count: ours.count, toleranceMinor, diffMinor, merchantWithdrawnMinor };
  const abs = diffMinor < 0n ? -diffMinor : diffMinor;
  if (abs <= toleranceMinor) return { outcome: 'consistent', ...fig };
  return { outcome: 'over', kind: diffMinor < 0n ? 'balance_up' : 'balance_down', ...fig };
}

// ── 一段回看范围内全部窗口的结论(含边界合并)────────────────────────────────────

export type BalanceWindowVerdict =
  /** 这个窗口的终点快照还没到时候拍(今天的快照当天都还能拍)—— 什么都不写。 */
  | { status: 'not_due' }
  /** 早于这个 (租户, 通道) 的第一张快照 —— 粗核还没开始,什么都不写。 */
  | { status: 'not_started' }
  | { status: 'consistent'; judge: Extract<BalanceWindowJudge, { outcome: 'consistent' }> }
  | {
    status: 'boundary_consistent';
    /** 与哪个窗口合并的。 */
    mergedWith: string;
    /** 本窗口自己的数(可能超容差 —— 合并后才一致)。 */
    own: Extract<BalanceWindowJudge, { outcome: 'consistent' | 'over' }>;
    merged: Extract<BalanceWindowJudge, { outcome: 'consistent' }>;
  }
  | {
    status: 'mismatch';
    /** 本窗口自己的数(建单差额取这里)。 */
    own: Extract<BalanceWindowJudge, { outcome: 'over' }>;
    /** 与下一窗口合并重判的结果;没合并成(下一窗口缺快照 / 核不了)= `null`。 */
    merged: Extract<BalanceWindowJudge, { outcome: 'over' }> | null;
    /** 没合并成的原因(给运营看);合并过 = `null`。 */
    noMergeReason: string | null;
  }
  | { status: 'unresolvable'; reason: string }
  /** 超容差、等下一窗口快照出来合并重判。 */
  | { status: 'pending_next'; own: Extract<BalanceWindowJudge, { outcome: 'over' }> };

export interface ResolveBalanceWindowsInput {
  /** 要判的窗口(升序,见 {@link lookbackWindowDates})。 */
  windowDates: readonly string[];
  /** 今天(通道日)。今天及以后的快照「还没到时候」,今天以前没有的 = 缺。 */
  today: string;
  /** 这个 (租户, 通道) 有史以来第一张快照的通道日;一张都没有 = `null`。 */
  firstSnapshotDate: string | null;
  /** 每个通道日一张(见 {@link dailySnapshots})。 */
  snapshots: ReadonlyMap<string, SnapshotPoint>;
  /** 两端快照都在的窗口的我方合计(IO 层按两张快照的 takenAt 取数)。 */
  oursByWindow: ReadonlyMap<string, WindowOurs>;
  dayCutOffsetMin: number;
}

type SideState = { kind: 'present'; snap: SnapshotPoint } | { kind: 'missing' } | { kind: 'not_yet' };

/**
 * 回看范围内每个窗口的结论。按时间顺序走一遍:窗口 N 超容差 → 看 N+1 能不能合并;
 * 合并一致的 N+1 被「吸收」,不再单独判。**纯函数,重跑结果不变**(快照只追加、每天取最早一张,
 * 窗口的入账单由两张快照的时刻唯一确定)。
 */
export function resolveBalanceWindows(input: ResolveBalanceWindowsInput): Map<string, BalanceWindowVerdict> {
  const { today, snapshots, oursByWindow, dayCutOffsetMin } = input;
  const side = (day: string): SideState => {
    const snap = snapshots.get(day);
    if (snap) return { kind: 'present', snap };
    return day < today ? { kind: 'missing' } : { kind: 'not_yet' };
  };
  const next = (day: string) => addChannelDays(day, 1, dayCutOffsetMin);

  /** 一个窗口自己的数:缺快照 / 还没到 / 核不了 / 有数。 */
  const ownOf = (d: string):
    | { k: 'not_yet' } | { k: 'unresolvable'; reason: string }
    | { k: 'judged'; judge: Extract<BalanceWindowJudge, { outcome: 'consistent' | 'over' }>; prev: SnapshotPoint; next: SnapshotPoint; ours: WindowOurs } => {
    const a = side(d);
    const b = side(next(d));
    if (a.kind !== 'present') return { k: 'unresolvable', reason: `缺 ${d} 的余额快照` };
    if (b.kind === 'not_yet') return { k: 'not_yet' };
    if (b.kind === 'missing') return { k: 'unresolvable', reason: `缺 ${next(d)} 的余额快照` };
    const ours = oursByWindow.get(d);
    if (!ours) return { k: 'unresolvable', reason: '这个窗口的我方入账没有取到' };
    const j = judgeBalanceWindow(a.snap, b.snap, ours);
    if (j.outcome === 'unresolvable') return { k: 'unresolvable', reason: j.reason };
    return { k: 'judged', judge: j, prev: a.snap, next: b.snap, ours };
  };

  const out = new Map<string, BalanceWindowVerdict>();
  for (const d of input.windowDates) {
    if (out.has(d)) continue; // 已被前一个窗口合并吸收
    if (!input.firstSnapshotDate || d < input.firstSnapshotDate) { out.set(d, { status: 'not_started' }); continue; }
    const own = ownOf(d);
    if (own.k === 'not_yet') { out.set(d, { status: 'not_due' }); continue; }
    if (own.k === 'unresolvable') { out.set(d, { status: 'unresolvable', reason: own.reason }); continue; }
    if (own.judge.outcome === 'consistent') { out.set(d, { status: 'consistent', judge: own.judge }); continue; }

    const over = own.judge;
    const d1 = next(d);
    const nb = ownOf(d1);
    if (nb.k === 'not_yet') { out.set(d, { status: 'pending_next', own: over }); continue; }
    if (nb.k === 'unresolvable') {
      out.set(d, { status: 'mismatch', own: over, merged: null, noMergeReason: `下一窗口 ${d1} 核不了(${nb.reason}),按本窗口自身的数建单` });
      continue;
    }
    const merged = judgeBalanceWindow(own.prev, nb.next, addOurs(own.ours, nb.ours));
    if (merged.outcome === 'consistent') {
      out.set(d, { status: 'boundary_consistent', mergedWith: d1, own: over, merged });
      out.set(d1, { status: 'boundary_consistent', mergedWith: d, own: nb.judge, merged });
      continue;
    }
    // 合并后仍超(不会是 unresolvable:两段各自都已判出数)。N+1 按自己的数在下一轮循环里继续走同一规则。
    out.set(d, { status: 'mismatch', own: over, merged: merged.outcome === 'over' ? merged : null, noMergeReason: null });
  }
  return out;
}

/** 这个结论算不算「终局」(写过就不再重判):只有「待下一窗口」不是,`not_due` / `not_started` 不写结论行。 */
export function isFinalVerdict(v: BalanceWindowVerdict): boolean {
  return v.status === 'consistent' || v.status === 'boundary_consistent' || v.status === 'mismatch' || v.status === 'unresolvable';
}
