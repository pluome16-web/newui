import { PLAY_LIST, type PlayConfig } from './lotteryConfig';
import { PLAY_BY_CODE, LIANMA_ODDS_ITEMS, describeBet, formatOddsMilli } from './lotteryRules';
import { fmtValue, sortAndCapChanges, type ConfigChange, type Direction } from './configAudit';
import type { WeakenedItem } from './controlWeakening';

// 六合彩赔率 / 限额的**放松判定与人话渲染**(战役「风控与审计整改」T13c,PRD
// `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3「六合彩这两类不在租户配置里」段)。
// **纯函数、无 IO、无 `server-only`** —— 判定要能喂真实的 `plays` 形状跑一遍,不能靠 grep 源码证明(纪律 ②ˣ)。
//
// ── 为什么它不在 `controlWeakening.ts` 里 ────────────────────────────────────────
// 那个文件判的是 **`tenant.config`** 的叶子(资金闸 / 风控规则 / 审批配置),口径单源是 `configAudit.GATES`,
// 而 GATES 的前提是「一条路径 = 租户配置里的一个叶子」(`leafOf` / `writeLeaf` 都靠它)。
// 六合彩的赔率与限额**不在租户配置里** —— 模板在 `LotteryConfig.plays`、本期在 `LotteryDraw.plays`,
// 是两张表两行 JSON,路径要带自己的前缀,执行时还要在**各自那一行的锁内**比对改前值。
//
// ── 什么算放松(PRD 原文,别自己加)────────────────────────────────────────────
//   · 任一玩法的任一选项**赔率调高**;
//   · **单注上限 `maxCents`** 调高,或改成不限(`0`);
//   · **单选项上限 `maxOptionCents`** 调高,或改成不限(`0`)。
// `enabled` 打开、`minCents` 调低 **不算** —— PRD 没写,这里也不加(加了就是在替 PO 做产品决定)。
//
// ── `0` 的含义:以代码为准 ───────────────────────────────────────────────────────
// 两个上限都是「**0 = 不限**」:下注闸写的是 `if (maxCents > 0n && …)` 与 `if (maxOptionCents > 0n)`
// (`lottery.ts#placeBets`),配置页那两列的表头也写着「0=不限」。所以比较时把 0 / 缺失 / 非正数
// 一律当**无穷大**(与 `configAudit` 里上限类的 `cap()` 同一口径),「$1000 → 0」是调高不是调低。
//
// ── 路径形状 ────────────────────────────────────────────────────────────────────
//   模板:`lottery.config.<玩法>.odds.<选项>` / `.maxCents` / `.maxOptionCents`
//   本期:`lottery.draw.<drawId>.<玩法>.odds.<选项>` / …
// **本期用 `drawId` 不用期号**(任务单授权自选,理由三条):① 期号是运营自己输的自由文本,
// 里面**可能有点**,而路径按 `.` 分段,一个点就会把它切成两段、写进一个不存在的嵌套层且不报错;
// ② 执行器要拿它直接 `SELECT … FOR UPDATE` 锁那一行,主键最直接,期号还得带上彩种才唯一;
// ③ 期号是**可读性**需求,已经放进 `label`(「六合彩 第 20260919001 期 · 特码 · 赔率 01」)——
// 审批页摘要读的就是 `label`,运营看到的仍然是期号。

/** 本次改的是模板还是某一期。`issue` 只用于**人话展示**(路径里存的是 `drawId`)。 */
export type LotteryRelaxScope =
  | { kind: 'config' }
  | { kind: 'draw'; drawId: string; issue: string };

export const LOTTERY_CONFIG_PREFIX = 'lottery.config.';
export const LOTTERY_DRAW_PREFIX = 'lottery.draw.';

/**
 * 一个玩法里每个叶子的放松方向。**类型由 `PlayConfig` 映射出来** ——
 * `PlayConfig` 加一个字段而这里没登记,编译不过。`null` = 这一维不算放松(要写明理由)。
 */
export type PlayLeafDirections = { [K in keyof PlayConfig]: Direction | null };

/** 十二个玩法共用的那一套方向(今天每个玩法语义相同,但下面**逐个登记**:新玩法要有人看一眼)。 */
const STANDARD: PlayLeafDirections = {
  // 打开一个玩法 = 多一条收钱路径,方向上像「放松」,但 PRD 这一段没写它 —— 不自己加。
  enabled: null,
  // 赔率调高 = 庄家赔得更多 = 敞口放大。
  odds: 'up',
  // 单注下限调低同样没写 —— 不加。
  minCents: null,
  // 两个上限:调高、或改成 0(不限)都算放松。
  maxCents: 'up',
  maxOptionCents: 'up',
};

/**
 * 玩法 → 方向表。**逐个登记,不用 `PLAY_LIST.map` 派生** —— 派生出来的表永远「不缺项」,
 * 守卫就恒真了(纪律「守卫与被验对象同源」)。`test/lotteryRelaxSpec.test.ts` 两个方向钉:
 * `PLAY_LIST` 里的玩法都要在这里、这里的键也都要在 `PLAY_LIST` 里。
 */
const PLAY_DIRECTIONS: Record<string, PlayLeafDirections> = {
  tema: STANDARD,
  liangmian: STANDARD,
  texiao: STANDARD,
  touwei: STANDARD,
  wuxing: STANDARD,
  sebo: STANDARD,
  banbo: STANDARD,
  zhengma: STANDARD,
  zhengmate: STANDARD,
  lianma: STANDARD,
  lianxiao: STANDARD,
  lianwei: STANDARD,
};

/** 供守卫用:登记了方向的玩法清单。 */
export const LOTTERY_DIRECTION_PLAYS: readonly string[] = Object.keys(PLAY_DIRECTIONS);
/** 供守卫用:玩法清单的事实源(别在守卫里手抄十二个名字)。 */
export const LOTTERY_PLAYS: readonly string[] = PLAY_LIST;

/** 一个玩法的方向表。没登记的玩法**按标准那一套判**(fail-closed:宁可多标一条),红由守卫来红。 */
export function playDirections(play: string): PlayLeafDirections {
  return PLAY_DIRECTIONS[play] ?? STANDARD;
}

type PlaysLike = Record<string, Partial<PlayConfig> | undefined>;

function playsOf(v: unknown): PlaysLike {
  return (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as PlaysLike;
}

/** 赔率的有效值:缺键 / 非数字 / 非正数 = **0**(与 `lotteryConfig.odds()` 的兜底一致 —— 没配就是不赔)。 */
export function oddsEff(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 上限的有效值:`0` / 缺失 / 非正数 = **不限**(`Infinity`),与下注闸那两道 `> 0n` 判据同一口径。 */
export function capEff(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : Infinity;
}

/** 玩法中文名。 */
export function playLabel(play: string): string {
  return PLAY_BY_CODE.get(play)?.label ?? play;
}

/**
 * 赔率键的人话名。**连码走 `LIANMA_ODDS_ITEMS`,其余走 `describeBet`** ——
 * 后者是注单描述用的那一份,全站只此一处;连码的赔率键(`2ALL` / `3OF2_2` …)与注单的 option
 * 形状不同(注单是 `2ALL:03+07`),照喂会渲染成「二全中 undefined」。
 */
export function oddsKeyLabel(play: string, key: string): string {
  if (play === 'lianma') return LIANMA_ODDS_ITEMS.find((i) => i.key === key)?.label ?? `连码 ${key}`;
  return describeBet(play, key);
}

/** 一条相对路径(`<玩法>.odds.<选项>` / `<玩法>.maxCents` …)的人话名(不含 scope 前缀)。 */
export function playsLeafLabel(rel: string): string {
  const segs = rel.split('.');
  const play = segs[0] ?? '';
  if (segs[1] === 'odds') {
    // `describeBet` 出来的名字自带玩法名(「特码 01」),而这一行前面已经写了一次玩法名 ——
    // 直接拼会读成「特码 · 赔率 特码 01」。**去掉重复那一截**(实机 2026-09-19 照到的)。
    const full = oddsKeyLabel(play, segs.slice(2).join('.'));
    const p = playLabel(play);
    const option = full.startsWith(`${p} `) ? full.slice(p.length + 1) : full;
    return `${p} · 赔率 ${option}`;
  }
  if (segs[1] === 'maxCents') return `${playLabel(play)} · 单注上限`;
  if (segs[1] === 'maxOptionCents') return `${playLabel(play)} · 单选项接单上限`;
  if (segs[1] === 'minCents') return `${playLabel(play)} · 单注下限`;
  if (segs[1] === 'enabled') return `${playLabel(play)} · 开放`;
  return rel;
}

/** scope 的人话前缀。**本期写期号,不写 drawId** —— 审批人看到的必须是他认得的那个号。 */
export function scopeLabel(scope: LotteryRelaxScope): string {
  return scope.kind === 'config' ? '六合彩模板' : `六合彩 第 ${scope.issue} 期`;
}

/** 相对路径 → 完整路径(带前缀)。 */
export function lotteryPathOf(scope: LotteryRelaxScope, rel: string): string {
  return scope.kind === 'config' ? `${LOTTERY_CONFIG_PREFIX}${rel}` : `${LOTTERY_DRAW_PREFIX}${scope.drawId}.${rel}`;
}

/** 完整路径的人话名(**只拿得到路径**时用 —— 告警条那一处;本期只剩 drawId,显示它的短号)。 */
export function lotteryPathLabel(path: string): string {
  if (path.startsWith(LOTTERY_CONFIG_PREFIX)) return `六合彩模板 · ${playsLeafLabel(path.slice(LOTTERY_CONFIG_PREFIX.length))}`;
  if (path.startsWith(LOTTERY_DRAW_PREFIX)) {
    const rest = path.slice(LOTTERY_DRAW_PREFIX.length);
    const i = rest.indexOf('.');
    if (i < 0) return path;
    return `六合彩本期(${rest.slice(0, i).slice(-6)}) · ${playsLeafLabel(rest.slice(i + 1))}`;
  }
  return path;
}

/** 赔率毫值 → 人话(`8000` → `1:8`)。**绝不把 8000 直接摆给运营看**(任务单 §6)。 */
export function fmtOdds(v: unknown): string {
  const n = oddsEff(v);
  return n === 0 ? '不赔' : `1:${formatOddsMilli(n)}`;
}

/** 上限 → 人话(`0` / 缺失 → 「不限」;其余按美元分)。 */
export function fmtCap(v: unknown, path: string): string {
  return capEff(v) === Infinity ? '不限' : fmtValue(Number(v), 'usdCents', path);
}

/** 一条相对路径的值怎么展示。 */
export function fmtPlaysLeaf(rel: string, v: unknown, path: string): string {
  const kind = rel.split('.')[1];
  if (kind === 'odds') return fmtOdds(v);
  if (kind === 'maxCents' || kind === 'maxOptionCents' || kind === 'minCents') return fmtCap(v, path);
  return fmtValue(v, 'raw', path);
}

/**
 * 把两份 plays 里出现过的所有相对叶子路径枚举出来。
 *
 * ⚠️ **赔率键按两边并集**:新加一个赔率键(改前没有 = 有效值 0 = 不赔)等于从「不赔」变成「赔 N 倍」,
 * 那是放松里最狠的一档;只遍历改前的键会把它整个漏掉。
 */
export function playsLeafPaths(before: unknown, after: unknown): string[] {
  const b = playsOf(before);
  const a = playsOf(after);
  const out: string[] = [];
  for (const play of [...new Set([...Object.keys(b), ...Object.keys(a)])].sort()) {
    const keys = [...new Set([...Object.keys(b[play]?.odds ?? {}), ...Object.keys(a[play]?.odds ?? {})])].sort();
    for (const k of keys) out.push(`${play}.odds.${k}`);
    for (const leaf of ['enabled', 'minCents', 'maxCents', 'maxOptionCents']) out.push(`${play}.${leaf}`);
  }
  return out;
}

function rawAtPlays(plays: unknown, rel: string): unknown {
  let cur: unknown = plays;
  for (const seg of rel.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** 改前 → 改后,这一份 plays 里放松了哪几项。 */
export function lotteryPlaysWeakenings(before: unknown, after: unknown, scope: LotteryRelaxScope): WeakenedItem[] {
  const items: WeakenedItem[] = [];
  const prefix = scopeLabel(scope);
  for (const rel of playsLeafPaths(before, after)) {
    const kind = rel.split('.')[1];
    const dirs = playDirections(rel.split('.')[0]);
    const dir = kind === 'odds' ? dirs.odds
      : kind === 'maxCents' ? dirs.maxCents
        : kind === 'maxOptionCents' ? dirs.maxOptionCents
          : kind === 'minCents' ? dirs.minCents : dirs.enabled;
    if (!dir) continue; // 这一维不算放松(`enabled` / `minCents`)
    const rawBefore = rawAtPlays(before, rel);
    const rawAfter = rawAtPlays(after, rel);
    const effBefore = kind === 'odds' ? oddsEff(rawBefore) : capEff(rawBefore);
    const effAfter = kind === 'odds' ? oddsEff(rawAfter) : capEff(rawAfter);
    if (!(dir === 'up' && effAfter > effBefore)) continue;
    const path = lotteryPathOf(scope, rel);
    const from = fmtPlaysLeaf(rel, rawBefore, path);
    const to = fmtPlaysLeaf(rel, rawAfter, path);
    items.push({
      path,
      label: `${prefix} · ${playsLeafLabel(rel)}`,
      dir,
      before: rawBefore,
      after: rawAfter,
      from,
      to,
      why: kind === 'odds'
        ? `赔率调高:${from} → ${to}`
        : effAfter === Infinity ? `上限被取消(不限):${from} → ${to}` : `上限调高:${from} → ${to}`,
    });
  }
  return items.sort((x, y) => x.path.localeCompare(y.path));
}

/**
 * 改前 / 改后两份 plays 的叶子级差异 → 审计条目(与 `diffTenantConfig` 同一套脱敏 / 截断 / 排序纪律,
 * 截断口径共用 `sortAndCapChanges`,不另抄一个 40)。
 *
 * 改之前 `lottery.saveConfig` 只记 `{ enabled }`、`lottery.setDrawOdds` 连 metadata 都没有 ——
 * 于是「谁把特码赔率从 1:48 调到 1:98」在审计里查不到,而那是庄家敞口里最贵的一格(PRD §3.3「改前改后」)。
 */
export function diffLotteryPlays(
  before: unknown,
  after: unknown,
  scope: LotteryRelaxScope,
  weakened: readonly Pick<WeakenedItem, 'path'>[] = [],
): ConfigChange[] {
  const weakenedPaths = new Set(weakened.map((w) => w.path));
  const prefix = scopeLabel(scope);
  const changes: ConfigChange[] = [];
  for (const rel of playsLeafPaths(before, after)) {
    const rawBefore = rawAtPlays(before, rel);
    const rawAfter = rawAtPlays(after, rel);
    if (rawBefore === rawAfter) continue;
    if (JSON.stringify(rawBefore ?? null) === JSON.stringify(rawAfter ?? null)) continue;
    const path = lotteryPathOf(scope, rel);
    changes.push({
      path,
      label: `${prefix} · ${playsLeafLabel(rel)}`,
      from: fmtPlaysLeaf(rel, rawBefore, path),
      to: fmtPlaysLeaf(rel, rawAfter, path),
      // 赔率与上限**就是**资金闸(它决定庄家赔多少、接多少注):审计的截断优先级按闸走。
      gate: true,
      weakened: weakenedPaths.has(path),
    });
  }
  return sortAndCapChanges(changes);
}
