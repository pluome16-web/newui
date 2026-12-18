/**
 * 盘中敞口看板的**计算口径**(纯函数,无 IO、无 server-only —— 单测直接喂注单跑)。
 * PRD `docs/prd/2026-09-17-lottery-exposure-by-family.md`。
 *
 * 三个玩法族(归属只从 `lotteryRules.PLAYS[].family` 取,这里不许手写玩法 code 集合):
 *   特码族:只看特码 → 49 个特码逐个假设,精确;
 *   正码族:只看 6 个正码 → 「6 个互异号码放进正一…正六」的指派问题,精确;
 *   组合族:看多个号同时开出 → 不算最坏情况,只给排行。
 * 净额 = 族注额 − 该结果下族赔付,**只在族内算、不跨族相加**,**不扣返水 / 返佣**(PO 2026-09-17 定)。
 * 金额一律 BigInt 分。
 */
import {
  judgeBet, describeBet, PLAYS, PLAY_BY_CODE, PLAY_FAMILY_LABEL,
  type Mappings, type PlayFamily,
} from './lotteryRules';

export interface ExposureBet {
  userId: string;
  play: string;
  option: string;
  oddsMilli: number;
  amountCents: bigint;
  detail: Record<string, unknown>;
  createdAt: Date;
}

// ── 预警阈值(固定常量,不做后台配置 —— PRD §3.6 / §10)──────────────────────
export const CAP_NEAR_FULL_BPS = 8000; // 已接注额 ≥ 上限 80%(与旧表格标红同一口径)
export const CONCENTRATION_BPS = 5000; // 单一玩家占该项注额 ≥ 50%
export const SURGE_SHARE_BPS = 5000; // 最近窗口注额 ≥ 该项总注额 50%
export const SURGE_WINDOW_MS = 10 * 60_000; // 最近 10 分钟
export const SURGE_MIN_AGE_MS = 30 * 60_000; // 本期首注距今 ≥ 30 分钟才判突增(刚开盘时全部注单都是「最近」)
export const COMBO_TOP_N = 20;
export const WORST_SPECIAL_N = 6;

const FAMILIES: PlayFamily[] = ['special', 'normal', 'combo'];
const PLAY_ORDER = new Map(PLAYS.map((p, i) => [p.code, i]));

/** 玩法所属族。认不出的玩法归组合族(不算最坏情况,但注额照计,族注额之和仍等于总注额)。 */
export function familyOf(play: string): PlayFamily {
  return PLAY_BY_CODE.get(play)?.family ?? 'combo';
}

const payout = (amountCents: bigint, oddsMilli: number) => (amountCents * BigInt(Math.max(0, Math.floor(oddsMilli)))) / 1000n;

/** 某注可能拿到的最高赔付。三中二取中三档(注单 `oddsMilli` 是中二档,默认低约 20 倍);缺 odds3 的旧注单回退注单赔率。 */
export function maxPayoutCents(b: Pick<ExposureBet, 'play' | 'option' | 'oddsMilli' | 'amountCents' | 'detail'>): bigint {
  let odds = b.oddsMilli;
  if (b.play === 'lianma' && b.option.startsWith('3OF2:')) {
    const o3 = Number(b.detail?.odds3);
    if (Number.isFinite(o3) && o3 > 0) odds = o3;
  }
  return payout(b.amountCents, odds);
}

/** 按玩法目录顺序、再按选项升序 —— 所有排序的并列兜底,保证翻页不重复不漏项。 */
function byPlayOption(a: { play: string; option: string }, b: { play: string; option: string }): number {
  const pa = PLAY_ORDER.get(a.play) ?? 999; const pb = PLAY_ORDER.get(b.play) ?? 999;
  if (pa !== pb) return pa - pb;
  if (a.play !== b.play) return a.play < b.play ? -1 : 1;
  return a.option < b.option ? -1 : a.option > b.option ? 1 : 0;
}
const desc = (x: bigint, y: bigint) => (x > y ? -1 : x < y ? 1 : 0);

// ── 期次选择(PRD §3.1)───────────────────────────────────────────────────
export interface DrawCandidate { id: string; status: string; closeAt: Date }

/** 可选期次(在售 + 已封盘待开奖)按 closeAt 升序。 */
export function selectableDraws<T extends DrawCandidate>(draws: T[]): T[] {
  return draws.filter((d) => d.status === 'OPEN' || d.status === 'CLOSED')
    .sort((a, b) => a.closeAt.getTime() - b.closeAt.getTime() || (a.id < b.id ? -1 : 1));
}

/** 默认期次:在售期优先(多期并存取 closeAt 最早);无在售取 closeAt **最早**的已封盘待开奖期。 */
export function defaultExposureDrawId(draws: DrawCandidate[]): string | null {
  const s = selectableDraws(draws);
  return (s.find((d) => d.status === 'OPEN') ?? s.find((d) => d.status === 'CLOSED'))?.id ?? null;
}

/** 选中期次不可看时给运营的话(已录号 / 作废 / 不存在)。可看返回 null。 */
export function exposureUnavailableMessage(status: string | null): string | null {
  if (status === 'OPEN' || status === 'CLOSED') return null;
  switch (status) {
    case 'ENTERED': case 'SETTLING': case 'SETTLED': return '本期已录入开奖号码,敞口不再显示';
    case 'VOIDED': return '本期已作废,敞口不再显示';
    case 'REVERSED': return '本期已整期冲正,敞口不再显示';
    case 'DRAFT': case 'SCHEDULED': return '本期还没开盘,没有敞口';
    default: return '找不到这一期,敞口不再显示';
  }
}

// ── 特码族 ────────────────────────────────────────────────────────────────
export interface HeatRow { special: number; payoutCents: bigint; netCents: bigint }

export interface SpecialFamily {
  stakeCents: bigint;
  heat: HeatRow[]; // 全族,01..49
  byPlay: Array<{ play: string; label: string; stakeCents: bigint; heat: HeatRow[] }>;
  worst: HeatRow | null; // 族注额为 0 时 null
  worstNumbers: HeatRow[]; // 净额升序前 6
}

export function specialFamily(bets: ExposureBet[], m: Mappings): SpecialFamily {
  const sb = bets.filter((b) => familyOf(b.play) === 'special');
  const plays = [...new Set(sb.map((b) => b.play))].sort((a, b) => (PLAY_ORDER.get(a) ?? 999) - (PLAY_ORDER.get(b) ?? 999));
  const stakeOf = new Map<string, bigint>();
  for (const b of sb) stakeOf.set(b.play, (stakeOf.get(b.play) ?? 0n) + b.amountCents);
  const stake = [...stakeOf.values()].reduce((s, v) => s + v, 0n);

  // 先按 (玩法, 选项, 注单赔率) 分组,再对每组判 49 次 —— 判定次数从「49 × 注数」降到「49 × 组数」
  // (特码族不同选项只有一百来个;5 万注实测这一段从 776ms 起,占看板耗时约三分之二)。
  // **逐分不变**:每注赔付 = floor(注额 × 赔率 / 1000) 仍按注单逐注算好再求和(先求和再取整会差零头);
  // 同组的注单判定结果完全相同,因为特码族判定只看选项、中奖赔率就是注单赔率。万一判定返回了
  // 别的赔率(三中二那种),退回逐注按判定赔率算,不靠这个假设吃饭。
  type Group = { play: string; option: string; oddsMilli: number; detail: Record<string, unknown>; stake: bigint; wonPayout: bigint; bets: ExposureBet[] };
  const groups = new Map<string, Group>();
  for (const b of sb) {
    const k = `${b.play}|${b.option}|${b.oddsMilli}`;
    let g = groups.get(k);
    if (!g) { g = { play: b.play, option: b.option, oddsMilli: b.oddsMilli, detail: b.detail, stake: 0n, wonPayout: 0n, bets: [] }; groups.set(k, g); }
    g.stake += b.amountCents;
    g.wonPayout += payout(b.amountCents, b.oddsMilli);
    g.bets.push(b);
  }
  const perPlay = new Map(plays.map((p) => [p, Array.from({ length: 49 }, () => 0n)]));
  for (let n = 1; n <= 49; n++) {
    for (const g of groups.values()) {
      const j = judgeBet({ play: g.play, option: g.option, oddsMilli: g.oddsMilli, detail: g.detail }, { normals: [], special: n }, m);
      const cell = perPlay.get(g.play)!;
      if (j.outcome === 'WON') {
        cell[n - 1] += j.oddsMilli === g.oddsMilli ? g.wonPayout : g.bets.reduce((s, b) => s + payout(b.amountCents, j.oddsMilli), 0n);
      } else if (j.outcome === 'DRAWN') cell[n - 1] += g.stake; // 和局退本金,庄家该注净 0
    }
  }
  const heat: HeatRow[] = [];
  for (let n = 1; n <= 49; n++) {
    let p = 0n;
    for (const play of plays) p += perPlay.get(play)![n - 1];
    heat.push({ special: n, payoutCents: p, netCents: stake - p });
  }
  const byPlay = plays.map((play) => {
    const st = stakeOf.get(play)!;
    return {
      play, label: PLAY_BY_CODE.get(play)?.label ?? play, stakeCents: st,
      heat: perPlay.get(play)!.map((p, i) => ({ special: i + 1, payoutCents: p, netCents: st - p })),
    };
  });
  const worstNumbers = [...heat].sort((a, b) => (a.netCents < b.netCents ? -1 : a.netCents > b.netCents ? 1 : a.special - b.special));
  return {
    stakeCents: stake, heat, byPlay,
    worst: stake > 0n ? worstNumbers[0] : null,
    worstNumbers: stake > 0n ? worstNumbers.slice(0, WORST_SPECIAL_N) : [],
  };
}

// ── 正码族 ────────────────────────────────────────────────────────────────
/**
 * 6 行(正一…正六)× 49 号的指派:6 个互异号码,使 Σ weights[i][n] 最大;并列取号码序列字典序最小。
 * `weights[i][n-1]` = 号码 n 放在第 i 位时的赔付。
 *
 * 为什么只在每一位的前 6 名里搜也是精确的:若最优解在第 i 位用了不在前 6 名的 x,
 * 前 6 名里至多 5 个被其它位占用,必有一个未用的 y 且 w(y) ≥ w(x);严格大于则与最优矛盾,
 * 相等时 y 排名靠前意味着 y < x(前 6 名按赔付降序、号码升序取),换上 y 总和不变而字典序更小。
 * 所以字典序最小的最优解一定落在候选集里,6^6 = 46656 片叶子封顶。
 */
export function worstAssignment(weights: bigint[][]): { payoutCents: bigint; numbers: number[] } {
  const cands = weights.map((row) => row.map((w, i) => ({ n: i + 1, w }))
    .sort((a, b) => desc(a.w, b.w) || a.n - b.n).slice(0, 6));
  let best: { sum: bigint; nums: number[] } | null = null;
  const pick: number[] = [];
  const used = new Set<number>();
  const rec = (i: number, sum: bigint) => {
    if (i === weights.length) {
      if (!best || sum > best.sum || (sum === best.sum && lexLess(pick, best.nums))) best = { sum, nums: [...pick] };
      return;
    }
    for (const c of cands[i]) {
      if (used.has(c.n)) continue;
      used.add(c.n); pick.push(c.n);
      rec(i + 1, sum + c.w);
      pick.pop(); used.delete(c.n);
    }
  };
  rec(0, 0n);
  const b = best as { sum: bigint; nums: number[] } | null;
  return { payoutCents: b?.sum ?? 0n, numbers: b?.nums ?? [] };
}
function lexLess(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

export interface NormalFamily {
  stakeCents: bigint;
  zhengma: bigint[]; // Z(n):号码 n 开在任一正码位要赔多少,下标 n-1
  zhengmate: bigint[][]; // P(i, n):正 i+1 开出 n 要赔多少
  worst: { payoutCents: bigint; netCents: bigint; numbers: number[]; hits: NormalHit[] } | null; // 族注额为 0 时 null
}

/**
 * 最坏开法里**真的要赔钱**的那几位。其余位是字典序补位的号,赔付为 0 ——
 * 页面只列这几位:把补位号一起列出来(实机 2026-09-17:「05 01 18 02 23 49」里的 02 一分不赔)
 * 会被读成六个号都危险。
 */
export interface NormalHit { position: number; number: number; zhengmaCents: bigint; zhengmateCents: bigint }
export function normalHits(numbers: number[], Z: bigint[], P: bigint[][]): NormalHit[] {
  const out: NormalHit[] = [];
  numbers.forEach((n, i) => {
    const z = Z[n - 1] ?? 0n; const p = P[i]?.[n - 1] ?? 0n;
    if (z > 0n || p > 0n) out.push({ position: i + 1, number: n, zhengmaCents: z, zhengmateCents: p });
  });
  return out;
}

export function normalFamily(bets: ExposureBet[]): NormalFamily {
  const Z = Array.from({ length: 49 }, () => 0n);
  const P = Array.from({ length: 6 }, () => Array.from({ length: 49 }, () => 0n));
  let stake = 0n;
  for (const b of bets) {
    if (familyOf(b.play) !== 'normal') continue;
    stake += b.amountCents;
    if (b.play === 'zhengma') {
      const n = parseInt(b.option, 10);
      if (n >= 1 && n <= 49) Z[n - 1] += payout(b.amountCents, b.oddsMilli);
    } else if (b.play === 'zhengmate') {
      const [pos, num] = b.option.split(':');
      const i = parseInt(pos?.slice(1) ?? '', 10) - 1; const n = parseInt(num ?? '', 10);
      if (i >= 0 && i < 6 && n >= 1 && n <= 49) P[i][n - 1] += payout(b.amountCents, b.oddsMilli);
    }
  }
  if (stake === 0n) return { stakeCents: 0n, zhengma: Z, zhengmate: P, worst: null };
  const w = P.map((row) => row.map((p, k) => p + Z[k]));
  const a = worstAssignment(w);
  return { stakeCents: stake, zhengma: Z, zhengmate: P, worst: { payoutCents: a.payoutCents, netCents: stake - a.payoutCents, numbers: a.numbers, hits: normalHits(a.numbers, Z, P) } };
}

// ── 投注项聚合 ────────────────────────────────────────────────────────────
export interface OptionRow {
  play: string;
  playLabel: string;
  family: PlayFamily;
  option: string;
  optionLabel: string;
  stakeCents: bigint;
  maxPayoutCents: bigint;
  capCents: bigint; // 0 = 不限
  capUsedBps: number;
  bettors: number;
  topUserId: string;
  topUserStakeCents: bigint;
  recentStakeCents: bigint; // 最近 SURGE_WINDOW_MS 内
}

export function aggregateOptions(bets: ExposureBet[], caps: Record<string, { maxOptionCents?: unknown } | undefined>, now: Date): OptionRow[] {
  const since = now.getTime() - SURGE_WINDOW_MS;
  const map = new Map<string, { row: OptionRow; users: Map<string, bigint> }>();
  for (const b of bets) {
    const k = `${b.play}|${b.option}`;
    let e = map.get(k);
    if (!e) {
      const cap = BigInt(Math.max(0, Math.floor(Number(caps[b.play]?.maxOptionCents ?? 0) || 0)));
      e = {
        row: {
          play: b.play, playLabel: PLAY_BY_CODE.get(b.play)?.label ?? b.play, family: familyOf(b.play),
          option: b.option, optionLabel: describeBet(b.play, b.option),
          stakeCents: 0n, maxPayoutCents: 0n, capCents: cap, capUsedBps: 0,
          bettors: 0, topUserId: '', topUserStakeCents: 0n, recentStakeCents: 0n,
        },
        users: new Map(),
      };
      map.set(k, e);
    }
    e.row.stakeCents += b.amountCents;
    e.row.maxPayoutCents += maxPayoutCents(b);
    if (b.createdAt.getTime() >= since) e.row.recentStakeCents += b.amountCents;
    e.users.set(b.userId, (e.users.get(b.userId) ?? 0n) + b.amountCents);
  }
  const rows: OptionRow[] = [];
  for (const { row, users } of map.values()) {
    row.bettors = users.size;
    for (const [uid, amt] of [...users].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (amt > row.topUserStakeCents) { row.topUserStakeCents = amt; row.topUserId = uid; }
    }
    row.capUsedBps = row.capCents > 0n ? Number((row.stakeCents * 10000n) / row.capCents) : 0;
    rows.push(row);
  }
  return rows.sort((a, b) => desc(a.maxPayoutCents, b.maxPayoutCents) || byPlayOption(a, b));
}

// ── 全部投注项:筛选 / 搜索 / 排序 / 分页(服务端)────────────────────────
export type OptionSort = 'maxPayout' | 'stake';
export interface OptionQuery { family?: string; play?: string; q?: string; sort?: OptionSort; page: number; pageSize: number }

export function queryOptions(rows: OptionRow[], q: OptionQuery): { total: number; rows: OptionRow[] } {
  const kw = (q.q ?? '').trim().toLowerCase();
  const filtered = rows.filter((r) =>
    (!q.family || r.family === q.family)
    && (!q.play || r.play === q.play)
    && (!kw || r.optionLabel.toLowerCase().includes(kw) || r.option.toLowerCase().includes(kw)));
  const key = (r: OptionRow) => (q.sort === 'stake' ? r.stakeCents : r.maxPayoutCents);
  filtered.sort((a, b) => desc(key(a), key(b)) || byPlayOption(a, b));
  const size = Math.max(1, Math.min(100, Math.floor(q.pageSize)));
  const page = Math.max(1, Math.floor(q.page));
  return { total: filtered.length, rows: filtered.slice((page - 1) * size, page * size) };
}

// ── 预警(PRD §3.6)───────────────────────────────────────────────────────
export type AlertKind = 'capNearFull' | 'concentrated' | 'surge';
export interface ExposureAlert {
  play: string; playLabel: string; option: string; optionLabel: string;
  kinds: AlertKind[];
  maxPayoutCents: bigint; stakeCents: bigint;
  capCents: bigint; capUsedBps: number; capRemainCents: bigint;
  topUserId: string; topShareBps: number;
  recentStakeCents: bigint;
}

/** 重大项:该项最高赔付 ≥ 本期总注额 —— 只要这一项中了,本期整体就亏钱(还没算其它项的赔付)。 */
export const isMajorItem = (r: Pick<OptionRow, 'maxPayoutCents'>, totalStakeCents: bigint) =>
  totalStakeCents > 0n && r.maxPayoutCents >= totalStakeCents;

export function exposureAlerts(args: {
  rows: OptionRow[]; totalStakeCents: bigint; drawStatus: string; firstBetAt: Date | null; now: Date;
}): ExposureAlert[] {
  const { rows, totalStakeCents, drawStatus, firstBetAt, now } = args;
  const surgeOpen = drawStatus === 'OPEN' && !!firstBetAt && now.getTime() - firstBetAt.getTime() >= SURGE_MIN_AGE_MS;
  const out: ExposureAlert[] = [];
  for (const r of rows) {
    const kinds: AlertKind[] = [];
    const major = isMajorItem(r, totalStakeCents);
    if (r.capCents > 0n && r.stakeCents * 10000n >= r.capCents * BigInt(CAP_NEAR_FULL_BPS)) kinds.push('capNearFull');
    if (major && r.stakeCents > 0n && r.topUserStakeCents * 10000n >= r.stakeCents * BigInt(CONCENTRATION_BPS)) kinds.push('concentrated');
    if (surgeOpen && major && r.recentStakeCents > 0n && r.recentStakeCents * 10000n >= r.stakeCents * BigInt(SURGE_SHARE_BPS)) kinds.push('surge');
    if (kinds.length === 0) continue;
    out.push({
      play: r.play, playLabel: r.playLabel, option: r.option, optionLabel: r.optionLabel, kinds,
      maxPayoutCents: r.maxPayoutCents, stakeCents: r.stakeCents,
      capCents: r.capCents, capUsedBps: r.capUsedBps, capRemainCents: r.capCents > r.stakeCents ? r.capCents - r.stakeCents : 0n,
      topUserId: r.topUserId, topShareBps: r.stakeCents > 0n ? Number((r.topUserStakeCents * 10000n) / r.stakeCents) : 0,
      recentStakeCents: r.recentStakeCents,
    });
  }
  return out.sort((a, b) => desc(a.maxPayoutCents, b.maxPayoutCents) || byPlayOption(a, b));
}

// ── 族概览(PRD §3.5 第 3 块)──────────────────────────────────────────────
export interface FamilySummary {
  family: PlayFamily;
  label: string;
  stakeCents: bigint;
  shareBps: number;
  worstPayoutCents: bigint | null; // 组合族恒 null(不计算)
  worstNetCents: bigint | null;
  worstSpecial: number | null; // 特码族
  worstNormals: NormalHit[] | null; // 正码族:只列真的要赔钱的那几位
  topItem: OptionRow | null; // 最高赔付最大的一项
  topCapItem: OptionRow | null; // 上限使用最高的一项(只看配了上限的)
}

export function familySummaries(args: { rows: OptionRow[]; totalStakeCents: bigint; special: SpecialFamily; normal: NormalFamily }): FamilySummary[] {
  const { rows, totalStakeCents, special, normal } = args;
  return FAMILIES.map((family) => {
    const fr = rows.filter((r) => r.family === family); // rows 已按最高赔付降序 + 玩法选项兜底
    const stake = fr.reduce((s, r) => s + r.stakeCents, 0n);
    const capped = fr.filter((r) => r.capCents > 0n).sort((a, b) => b.capUsedBps - a.capUsedBps || byPlayOption(a, b));
    const base = {
      family, label: PLAY_FAMILY_LABEL[family], stakeCents: stake,
      shareBps: totalStakeCents > 0n ? Number((stake * 10000n) / totalStakeCents) : 0,
      topItem: fr[0] ?? null, topCapItem: capped[0] ?? null,
    };
    if (family === 'special') {
      return { ...base, worstPayoutCents: special.worst?.payoutCents ?? null, worstNetCents: special.worst?.netCents ?? null, worstSpecial: special.worst?.special ?? null, worstNormals: null };
    }
    if (family === 'normal') {
      return { ...base, worstPayoutCents: normal.worst?.payoutCents ?? null, worstNetCents: normal.worst?.netCents ?? null, worstSpecial: null, worstNormals: normal.worst?.hits ?? null };
    }
    return { ...base, worstPayoutCents: null, worstNetCents: null, worstSpecial: null, worstNormals: null };
  });
}

/** 组合族最危险组合排行。 */
export function comboTop(rows: OptionRow[], n = COMBO_TOP_N): { count: number; top: OptionRow[] } {
  const cr = rows.filter((r) => r.family === 'combo');
  return { count: cr.length, top: cr.slice(0, n) };
}
