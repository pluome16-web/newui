/**
 * 推广返佣 / 返水总开关的「关闭记录」与按天结算的切窗口径。**纯函数,无 IO**。
 * PRD `docs/prd/2026-09-17-switch-off-no-backfill.md`。
 *
 * ── 为什么有这个文件 ──────────────────────────────────────────────────────
 * 两个按天结算的任务(`referral-daily` / `rebate-daily`)原来只在**跑的那一刻**看开关,
 * 且每次往前补 3 天。于是关闭当天的投注,只要 3 天内重新打开就被补发 ——
 * 而后台与客服知识库都对外说「关闭期间不产生」(关卡验收 R-1,两边都在 betting_test 实测复现)。
 * 「跑的那一刻开没开」回答不了「那一天开没开」,所以要记下开关**什么时候**关、什么时候开。
 *
 * ── 三条口径(PO 2026-09-17 全 A)──────────────────────────────────────────
 * ① 记录只由配置唯一写入口 `updateTenantConfigInTx` 在锁内写(`nextSwitchOffLog`);
 * ② 结算一天时只算**开着的时段**(`openSegments`),一天里关几个小时就切掉那几个小时;
 * ③ 往前补结按「有开着时段的日子」数够 N 天(`backfillDateKeys`),整天关着的不占名额 ——
 *    否则关得久一点,关之前开着但还没结的那天就永远轮不到。
 *
 * **推广与返水只有这一份判定**。各写一遍的形态是「返水不补、推广补」,两处代码单看都对。
 */
import { rebateDayWindowUtc, rebatePrevDateKey } from './rebate';
import { rebateEnabledOf } from './rebateVenueSpec';
import { referralEnabledFromConfig } from './referralConfig';

export type SwitchKey = 'referral' | 'rebate';
export const SWITCH_KEYS: readonly SwitchKey[] = ['referral', 'rebate'];

/** 配置顶层的系统键。**不进任何 zod**:接口传进来会被剥掉,且写入口会覆盖回自己算的值。 */
export const SWITCH_OFF_LOG_KEY = 'switchOffLog';

/** 落库形态:ISO 时刻。`from = null` = 不知道从什么时候开始关的;`to = null` = 现在还关着。 */
export interface OffWindowRaw { from: string | null; to: string | null }

/** 解析后:毫秒;无穷早 / 无穷晚用 ±Infinity。区间半开 `[from, to)`,与注单查询 `gte/lt` 同向。 */
export interface OffSpan { from: number; to: number }

/** 补结最远往回看几天;记录也只留这么久(再早的记录没有任何结算会读)。 */
export const SWITCH_LOOKBACK_DAYS = 62;
const DAY_MS = 86_400_000;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 两个开关此刻的状态,与 `referralEnabled` / `rebateEnabledOf` 同一判定(未配 = 开)。 */
export function switchStatesOf(config: unknown): Record<SwitchKey, boolean> {
  return { referral: referralEnabledFromConfig(config), rebate: rebateEnabledOf(config) };
}

export type ParsedOffLog = { ok: true; spans: OffSpan[] } | { ok: false; reason: string };

function parseTime(v: unknown, nullAs: number): number | null {
  if (v === null) return nullAs;
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/**
 * 某个开关的关闭区间。格式损坏 → `ok:false`,**调用方不许自己猜**(PRD §3.4):
 * 结算整租户跳过并亮黄灯,「今日已打」返回取不到。
 *
 * 开关此刻是关的、而记录里没有「还关着」的那一条(存量:本单上线前就关着)→
 * 追加一条无穷早到无穷晚,即「一直关着」(Q5-A,倒向不发)。
 */
export function offSpansOf(config: unknown, key: SwitchKey): ParsedOffLog {
  const cfg = isObj(config) ? config : {};
  const log = cfg[SWITCH_OFF_LOG_KEY];
  let raw: unknown[] = [];
  if (log !== undefined) {
    if (!isObj(log)) return { ok: false, reason: `${SWITCH_OFF_LOG_KEY} 不是对象` };
    const arr = log[key];
    if (arr !== undefined) {
      if (!Array.isArray(arr)) return { ok: false, reason: `${SWITCH_OFF_LOG_KEY}.${key} 不是数组` };
      raw = arr;
    }
  }
  const spans: OffSpan[] = [];
  for (const [i, w] of raw.entries()) {
    if (!isObj(w)) return { ok: false, reason: `${SWITCH_OFF_LOG_KEY}.${key}[${i}] 不是对象` };
    const from = parseTime(w.from, -Infinity);
    const to = parseTime(w.to, Infinity);
    if (from === null || to === null || from > to) {
      return { ok: false, reason: `${SWITCH_OFF_LOG_KEY}.${key}[${i}] 时刻无效` };
    }
    spans.push({ from, to });
  }
  if (!switchStatesOf(cfg)[key] && !spans.some((s) => s.to === Infinity)) {
    spans.push({ from: -Infinity, to: Infinity });
  }
  return { ok: true, spans };
}

/**
 * 写入口用:给出这次保存之后应该落库的记录。`before*` 取自**锁内、调用方修改之前**。
 *
 * 返回 `undefined` = 这次保存不动记录(原样回写 `beforeLog`,调用方自己塞进来的值作废)。
 * 某个开关的旧记录损坏而这次又翻了面:那一条整条换成「在此刻之前一律当关着」——
 * 旧记录已经说不清哪几天开着,倒向不发(与 `offSpansOf` 的损坏处理同向)。
 */
export function nextSwitchOffLog(
  beforeLog: unknown,
  before: Record<SwitchKey, boolean>,
  after: Record<SwitchKey, boolean>,
  now: Date,
): Record<SwitchKey, OffWindowRaw[]> | undefined {
  const flipped = SWITCH_KEYS.filter((k) => before[k] !== after[k]);
  if (flipped.length === 0) return undefined;
  const at = now.toISOString();
  const keepAfter = now.getTime() - SWITCH_LOOKBACK_DAYS * DAY_MS;
  // 整个记录不是对象(被手改坏)= 两个开关的记录都说不清。
  const topCorrupt = beforeLog !== undefined && beforeLog !== null && !isObj(beforeLog);
  const base = isObj(beforeLog) ? beforeLog : {};
  const out = {} as Record<SwitchKey, OffWindowRaw[]>;
  for (const k of SWITCH_KEYS) {
    const parsed = offSpansOf({ [SWITCH_OFF_LOG_KEY]: { [k]: base[k] } }, k);
    let list: OffWindowRaw[] = parsed.ok && Array.isArray(base[k])
      ? (base[k] as OffWindowRaw[]).map((w) => ({ from: w.from, to: w.to }))
      : [];
    const corrupt = topCorrupt || !parsed.ok;
    if (before[k] !== after[k]) {
      if (!after[k]) {
        // 开 → 关
        list = corrupt ? [{ from: null, to: null }] : [...list, { from: at, to: null }];
      } else {
        // 关 → 开:收口「还关着」的那一条;没有(存量 / 损坏)就补一条「此刻之前一律关着」。
        const open = corrupt ? -1 : list.findIndex((w) => w.to === null);
        if (open >= 0) list[open] = { ...list[open], to: at };
        else list = corrupt ? [{ from: null, to: at }] : [...list, { from: null, to: at }];
      }
    } else if (corrupt) {
      // 没翻面的那个开关记录坏了:原样留着(结算会读到损坏并亮黄灯),不替运营改写。
      // 整个记录坏了时没有「原样」可留 —— 这次必须写成对象,那一条按「此刻之前一律关着」写。
      out[k] = topCorrupt ? [{ from: null, to: after[k] ? at : null }] : (base[k] as OffWindowRaw[]);
      continue;
    }
    out[k] = list.filter((w) => w.to === null || Date.parse(w.to) >= keepAfter);
  }
  return out;
}

/**
 * 一天里**开着的时段**:`[dayStart, dayEnd)` 先与 `[since, ∞)` 求交,再减掉所有关闭区间。
 * 返回升序、互不重叠的半开区间;空数组 = 这一天一秒都没开(或整天早于起算时刻)。
 */
export function openSegments(dayStart: Date, dayEnd: Date, since: Date | null, spans: readonly OffSpan[]): Array<[Date, Date]> {
  const start = Math.max(dayStart.getTime(), since ? since.getTime() : -Infinity);
  const end = dayEnd.getTime();
  if (start >= end) return [];
  let segs: Array<[number, number]> = [[start, end]];
  for (const s of spans) {
    const next: Array<[number, number]> = [];
    for (const [a, b] of segs) {
      if (s.to <= a || s.from >= b) { next.push([a, b]); continue; }
      if (s.from > a) next.push([a, s.from]);
      if (s.to < b) next.push([s.to, b]);
    }
    segs = next;
    if (segs.length === 0) break;
  }
  return segs.map(([a, b]) => [new Date(a), new Date(b)]);
}

/**
 * 这一轮要结哪几天:从「昨天」往前,**有开着时段**的日子计入,凑够 `want` 天为止。
 * 整天关着的日子跳过、不占名额;最多往回看 `SWITCH_LOOKBACK_DAYS` 天;
 * 整天早于起算时刻就停(再往前不可能有要结的)。
 */
export function backfillDateKeys(a: {
  yesterdayKey: string; tzOffsetMin: number; since: Date | null; spans: readonly OffSpan[]; want: number;
}): string[] {
  const keys: string[] = [];
  let k = a.yesterdayKey;
  for (let i = 0; i < SWITCH_LOOKBACK_DAYS && keys.length < a.want; i++) {
    const [ds, de] = rebateDayWindowUtc(k, a.tzOffsetMin);
    if (a.since && de.getTime() <= a.since.getTime()) break;
    if (openSegments(ds, de, a.since, a.spans).length > 0) keys.push(k);
    k = rebatePrevDateKey(k);
  }
  return keys;
}
