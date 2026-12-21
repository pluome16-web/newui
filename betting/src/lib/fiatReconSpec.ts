import type { FiatChannelFact, TheirFactResult } from './fiatChannelAdapter';
import { reconRuleOf } from './reconRuleRegistry';
import { tenantDayStr } from './reconEvidenceSpec';
import { dayWindowBounds } from './chainEvidenceSpec';

/**
 * **法币逐笔复核(D05)· 判定纯层**(T10a,战役「对账优化」)。无 IO、不带 `server-only`。
 * IO 层 `fiatRecon.ts` 只把这里的结论落库,不许各自另判一遍。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.5 · §2.0.3 · §3.0.4(容差 0,分精确)。
 *
 * ── 判定层不认识任何具体通道(PRD §2.7 实施约束 1,承重)──────────────────────────
 * 本文件**只** import 通用事实形状(`fiatChannelAdapter.ts` 的类型),单号格式、实付 / 手续费在
 * 订单 metadata 里的位置、日切时区全部由通道适配器翻译好再交进来。守卫
 * `test/fiatReconSpecChannelNeutral.test.ts` 钉着:本文件不许出现任何具体通道的名字与它专有的
 * metadata 键(大小写不敏感)。下一个法币通道接进来时,本文件一行不改。
 */

// ── 常量(独立常量,不借轮询的)────────────────────────────────────────────────

/**
 * 每轮复核最多发多少次查单(每小时一轮)。对方限频 ≥ 2 秒 / 商户号,600 次 ≈ 占满 20 分钟;
 * 用完即停,没查的计「核不了(覆盖 N%)」,下一轮接着查(没查过的优先,见 {@link pickQueryBatch})。
 */
export const FIAT_RECON_QUERY_BUDGET_PER_ROUND = 600;
/** 同一租户同一通道连续这么多次查单失败,本轮不再查它(对方整体不可用时别把整轮预算与时间耗在超时上)。 */
export const FIAT_RECON_MAX_CONSECUTIVE_FAILURES = 5;
/** 一轮复核的墙钟上限:到点不再发新查单(调度租约 60 分钟,轮询优先占闸时复核可能排很久)。 */
export const FIAT_RECON_ROUND_DEADLINE_MS = 40 * 60 * 1000;

/**
 * 这一轮还能不能继续发查单:**只按真实耗时判**(建议单 ⑥ · X7)。入参两个时刻都必须是真实墙钟
 * (`Date.now()`),**不许**传调用方注入的业务时刻 `now` —— 后者决定查哪些窗口、按哪天归属,可以是过去;
 * 拿它起算截止,注入过去时刻的一轮会在第一张单就「到点」,一张不查也不报错(X5 分诊 §3)。
 * 真实耗时 < 上限 → 继续;≥ 上限 → 停(与原先 `Date.now() >= deadlineAt` 同一个边界)。
 */
export function fiatRoundWithinTimeLimit(realStartedAtMs: number, realNowMs: number, limitMs = FIAT_RECON_ROUND_DEADLINE_MS): boolean {
  return realNowMs - realStartedAtMs < limitMs;
}

/** 本维度复核建的差错单 dedupeKey 前缀。**与存量补建(T36)的 `D05:<细类>:order:` 刻意不同**,
 *  自愈按这个前缀区分来源(存量补建单的「对方有我方无」是二次到账,含义不同,不许一起自愈)。 */
export const D05_RECHECK_DEDUPE_PREFIX = 'D05:recheck:';

export type FiatReconKind = 'ours_missing' | 'theirs_missing' | 'amount_diff' | 'status_diff' | 'field_diff';

export function d05RecheckDedupeKey(kind: FiatReconKind, orderId: string): string {
  return `${D05_RECHECK_DEDUPE_PREFIX}${kind}:order:${orderId}`;
}

/** `ReconRun` / `ReconCircuitBreak` 的维度拼法:`D05:<通道>`(与 `D01:<网络>` 同一惯例)。 */
export function d05RunDimension(channel: string): string {
  return `D05:${channel}`;
}

/** 查单结果存证(`ReconObservation`)的维度拼法:`FIAT:<通道>`(与 `CHAIN:<网络>` 同一惯例)。 */
export function fiatObservationDimension(channel: string): string {
  return `FIAT:${channel}`;
}

/** 一次复核查单的事实键:同一张单在 T+1 / T+7 / 月末各存一份,互不覆盖。 */
export function fiatObservationFactKey(orderId: string, trigger: string): string {
  return `order:${orderId}:${trigger}`;
}

/** 某张单全部复核查单存证的事实键前缀(取「最近一次对方说法」用)。 */
export function fiatObservationFactKeyPrefix(orderId: string): string {
  return `order:${orderId}:`;
}

// ── 判定(PRD §3.5)─────────────────────────────────────────────────────────────

export type FiatJudgeOutcome =
  | { outcome: 'consistent' }
  /** 双方都还在处理中(防御格:复核对象只含终态单,正常不会出现)。 */
  | { outcome: 'pending' }
  | { outcome: 'unresolvable'; reason: string }
  | {
    outcome: 'mismatch'; kind: FiatReconKind;
    /** 哪一项不等:给运营看的快照里指明是实付还是手续费。 */
    field: 'status' | 'paid' | 'fee' | 'providerNo' | 'currency' | 'providerNoCollision';
    detail: string;
    /** 金额类差额(最小单位):**我方记的 − 对方说的**(正 = 平台多出,负 = 平台损失,与 D01 同一符号口径)。 */
    diffMinor?: bigint;
  };

const STATUS_WORD: Record<FiatChannelFact['status'], string> = {
  succeeded: '已成功', failed: '未成功(失败 / 过期)', pending: '处理中', not_found: '查无此单',
};

/**
 * 一张单的复核判定。`ours` 由适配器从我方单翻出,`theirs` 由适配器从对方查单响应翻出。
 * `providerNoCollision` = 对方这次给的单号在本窗口里同时对应我方多张单(IO 层用
 * {@link providerNoCollisions} 算好传入)。容差 0。
 *
 * - 对方核不了(查询失败 / 状态认不出 / 单号对不上)→ 核不了,不建单;
 * - 单号多命中 → `field_diff`(退化键多命中,优先于其它比较);
 * - 我方已入账:对方成功 → 比单号 · 币种 · 实付 · 手续费;对方未成功 / 查无此单 / 仍处理中 → `theirs_missing`;
 * - 我方失败 / 过期:对方成功 → `ours_missing`;对方失败 / 查无此单 → 一致;对方仍处理中 → `status_diff`;
 * - 我方仍处理中(防御格):对方也处理中 → 待判;其余 → `status_diff`。
 */
export function judgeFiatOrder(
  ours: FiatChannelFact, theirs: TheirFactResult, opts: { providerNoCollision?: boolean } = {},
): FiatJudgeOutcome {
  if (!theirs.ok) return { outcome: 'unresolvable', reason: theirs.reason };
  const t = theirs.fact;

  if (opts.providerNoCollision) {
    return {
      outcome: 'mismatch', kind: 'field_diff', field: 'providerNoCollision',
      detail: `退化键多命中:对方单号 ${t.providerNo ?? '(空)'} 在本窗口对应我方多张单(若为二次到账,已由到账时的二次到账告警处理)`,
    };
  }

  if (ours.status === 'succeeded') {
    if (t.status !== 'succeeded') {
      return {
        outcome: 'mismatch', kind: 'theirs_missing', field: 'status',
        detail: `我方已入账,对方${STATUS_WORD[t.status]}`,
      };
    }
    if (ours.providerNo && t.providerNo && ours.providerNo !== t.providerNo) {
      return { outcome: 'mismatch', kind: 'field_diff', field: 'providerNo', detail: `对方单号不符:我方 ${ours.providerNo},对方 ${t.providerNo}` };
    }
    if (ours.currency !== t.currency) {
      return { outcome: 'mismatch', kind: 'field_diff', field: 'currency', detail: `币种不符:我方 ${ours.currency},对方 ${t.currency}` };
    }
    if (ours.paidMinor === null) return { outcome: 'unresolvable', reason: '我方没有这张单的实付记录,无法比对金额' };
    if (t.paidMinor === null) return { outcome: 'unresolvable', reason: '对方查单结果里没有实付金额' };
    if (ours.paidMinor !== t.paidMinor) {
      return {
        outcome: 'mismatch', kind: 'amount_diff', field: 'paid',
        detail: `实付不符:我方 ${ours.paidMinor.toString()} 分,对方 ${t.paidMinor.toString()} 分`,
        diffMinor: ours.paidMinor - t.paidMinor,
      };
    }
    // 手续费只在两边都有记录时比:我方没记(那条入账路径不带通道回执)不是差额,是没有可比的东西。
    if (ours.feeMinor !== null && t.feeMinor !== null && ours.feeMinor !== t.feeMinor) {
      return {
        outcome: 'mismatch', kind: 'amount_diff', field: 'fee',
        detail: `手续费不符:我方 ${ours.feeMinor.toString()} 分,对方 ${t.feeMinor.toString()} 分`,
        diffMinor: ours.feeMinor - t.feeMinor,
      };
    }
    return { outcome: 'consistent' };
  }

  if (ours.status === 'failed' || ours.status === 'not_found') {
    if (t.status === 'succeeded') {
      return {
        outcome: 'mismatch', kind: 'ours_missing', field: 'status',
        detail: '我方未入账(失败 / 过期),对方显示已成功 —— 玩家可能付了钱没到账',
        ...(t.paidMinor !== null ? { diffMinor: -t.paidMinor } : {}),
      };
    }
    if (t.status === 'failed' || t.status === 'not_found') return { outcome: 'consistent' };
    return { outcome: 'mismatch', kind: 'status_diff', field: 'status', detail: '我方已结束(失败 / 过期),对方仍在处理中' };
  }

  // ours.status === 'pending'(防御格)
  if (t.status === 'pending') return { outcome: 'pending' };
  return { outcome: 'mismatch', kind: 'status_diff', field: 'status', detail: `我方仍在处理中,对方${STATUS_WORD[t.status]}` };
}

/**
 * 退化键多命中:同一个对方单号对应我方多张单。输入 = 本窗口每张单「我方记的单号」与「对方这次
 * 给的单号」(两边都算,取不到的跳过)。返回命中多张单的那些单 id。
 */
export function providerNoCollisions(entries: readonly { orderId: string; providerNos: readonly (string | null)[] }[]): Set<string> {
  const owners = new Map<string, Set<string>>();
  for (const e of entries) {
    for (const no of e.providerNos) {
      if (!no) continue;
      const set = owners.get(no) ?? new Set<string>();
      set.add(e.orderId);
      owners.set(no, set);
    }
  }
  const hit = new Set<string>();
  for (const set of owners.values()) {
    if (set.size > 1) for (const id of set) hit.add(id);
  }
  return hit;
}

// ── 复核窗口与到期(PRD §2.0.3;时点从规则登记表读,日切从适配器读)──────────────────

export type FiatRecheckTrigger = 'RECHECK_T1' | 'RECHECK_T7' | 'MONTH_END';

/**
 * D05 一轮可以是哪几种轮次:三个复核时点 + 历史回补(T9c,D-580 第 6 条)。回补不进到期枚举
 * (`dueRecheckWindows` 只出三个复核时点),由回补执行器按运营选的日期逐天调用。
 */
export type FiatReconRoundTrigger = FiatRecheckTrigger | 'BACKFILL';

export function isFiatReconRoundTrigger(t: string | null | undefined): t is FiatReconRoundTrigger {
  return t === 'RECHECK_T1' || t === 'RECHECK_T7' || t === 'MONTH_END' || t === 'BACKFILL';
}

/**
 * 这一轮要不要不复用本轮次的查单存证、预算内全部重新查一遍。熔断「重跑」显式要求时是;**历史回补一律是**
 * (D-580 第 6 条:回补就是为了看通道事后有没有改单,复用上次回补存下的结果等于没补)。复核轮不显式要求时照旧复用。
 */
export function fiatForceRequery(trigger: string, requested: boolean | undefined): boolean {
  return requested === true || trigger === 'BACKFILL';
}

export interface DueRecheckWindow {
  windowDate: string;
  trigger: FiatRecheckTrigger;
  dueAt: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function addDays(windowDate: string, days: number, dayCutOffsetMin: number): string {
  const { start } = dayWindowBounds(windowDate, dayCutOffsetMin);
  // 中午取日,避开日界本身的舍入(start + 12h 必然落在同一个日切日里)。
  return tenantDayStr(new Date(start.getTime() + days * DAY_MS + 12 * 60 * 60 * 1000), dayCutOffsetMin);
}

/** 窗口(按通道日切)的起止 —— IO 层取「这个窗口里进入终态的单」用这一份,不自己再切。 */
export function fiatWindowBounds(windowDate: string, dayCutOffsetMin: number): { start: Date; end: Date } {
  return dayWindowBounds(windowDate, dayCutOffsetMin);
}

/** 一个时刻落在哪个窗口(按通道日切)。 */
export function fiatWindowOf(at: Date, dayCutOffsetMin: number): string {
  return tenantDayStr(at, dayCutOffsetMin);
}

/**
 * 此刻到期、且到期不超过回看天数的全部 (窗口, trigger),按到期时刻升序(积压先进先出)。
 * - T+n:窗口 D 在 D+n 那天的日界 + 等待窗口后到期;
 * - 月末:次月 1 日日界 + 等待窗口后到期,候选 = 上月最后 N 天的窗口(「还没过 T+7」的过滤要看库,
 *   在 IO 层做 —— 已有完整 T+7 结论的窗口跳过)。
 * 调度停了几天,恢复后回看范围内到期未复核的窗口照样会被补上(不是只看「前 1 天」「前 7 天」)。
 */
export function dueRecheckWindows(now: Date, dayCutOffsetMin: number): DueRecheckWindow[] {
  const rule = reconRuleOf('D05');
  const recheck = rule.recheck;
  if (!recheck) return [];
  const settleMs = rule.candidateWindowMs;
  const lookbackMs = recheck.lookbackDays * DAY_MS;
  const today = fiatWindowOf(now, dayCutOffsetMin);
  const out: DueRecheckWindow[] = [];

  for (const { trigger, days } of recheck.after) {
    // 到期日 = 窗口 + days;回看范围内的到期日 = today − lookbackDays … today。
    for (let back = 0; back <= recheck.lookbackDays; back++) {
      const dueDay = addDays(today, -back, dayCutOffsetMin);
      const dueAt = new Date(fiatWindowBounds(dueDay, dayCutOffsetMin).start.getTime() + settleMs);
      const age = now.getTime() - dueAt.getTime();
      if (age < 0 || age >= lookbackMs) continue;
      out.push({ windowDate: addDays(dueDay, -days, dayCutOffsetMin), trigger, dueAt });
    }
  }

  for (const w of monthEndCandidateWindows(now, dayCutOffsetMin)) out.push(w);

  return out.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.windowDate.localeCompare(b.windowDate));
}

/**
 * 月末补跑的候选窗口:次月 1 日日界 + 等待窗口后到期、到期不超过回看天数时,返回上月最后
 * `monthEndTailDays` 天的窗口。**不是整月重查**(2 秒限频下整月重查不可承受,任务卡 §1 第3条)。
 */
export function monthEndCandidateWindows(now: Date, dayCutOffsetMin: number): DueRecheckWindow[] {
  const rule = reconRuleOf('D05');
  const recheck = rule.recheck;
  if (!recheck || recheck.monthEndTailDays <= 0) return [];
  const today = fiatWindowOf(now, dayCutOffsetMin);
  const firstOfMonth = `${today.slice(0, 8)}01`;
  const dueAt = new Date(fiatWindowBounds(firstOfMonth, dayCutOffsetMin).start.getTime() + rule.candidateWindowMs);
  const age = now.getTime() - dueAt.getTime();
  if (age < 0 || age >= recheck.lookbackDays * DAY_MS) return [];
  const out: DueRecheckWindow[] = [];
  for (let k = 1; k <= recheck.monthEndTailDays; k++) {
    out.push({ windowDate: addDays(firstOfMonth, -k, dayCutOffsetMin), trigger: 'MONTH_END', dueAt });
  }
  return out;
}

// ── 本轮查哪些(预算 + 轮转)──────────────────────────────────────────────────────

/**
 * 从「这一轮还需要查单的单」里挑出本轮要查的那一批。**没查过的永远排在前面**:本 trigger 已经有
 * 查单存证的单直接复用存证判定,不再占预算 —— 所以上一轮查过的那批这一轮天然不会再被查,
 * 下一轮从还没查的接着查(任务卡自查第②条:不许每次都从同一批开始)。
 * 需要查的那批里再按 `rotation` 轮转起点:查询失败(没留下存证)的单会一直留在待查集合里,
 * 固定从头开始的话,一批持续失败的单会每轮都排在最前面把预算吃掉,后面的永远轮不到。
 */
export function pickQueryBatch<T>(needQuery: readonly T[], budget: number, rotation: number): { picked: T[]; deferred: T[] } {
  if (needQuery.length === 0 || budget <= 0) return { picked: [], deferred: [...needQuery] };
  const n = needQuery.length;
  const start = ((rotation % n) + n) % n;
  const rotated = [...needQuery.slice(start), ...needQuery.slice(0, start)];
  return { picked: rotated.slice(0, budget), deferred: rotated.slice(budget) };
}

/** 本轮的轮转偏移:按小时推进(无状态,不写任何无租户的全局行,L-170)。 */
export function roundRotation(now: Date): number {
  return Math.floor(now.getTime() / (60 * 60 * 1000));
}

/** 覆盖率(整数百分比,向下取整);应核 0 张时记 100。 */
export function coveragePercent(covered: number, expected: number): number {
  if (expected <= 0) return 100;
  return Math.floor((covered * 100) / expected);
}
