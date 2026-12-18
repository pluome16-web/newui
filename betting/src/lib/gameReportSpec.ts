// 「游戏报表」的口径(纯模块:无 IO、无 server-only,可直接单测;页面、接口、导出共用这一份)。
// PRD 2026-10-05-game-report §3.2。
//
// 输入是已经按「下注日 × 子游戏」聚好的投注 / 派彩 / 笔数,按「组 × 天」聚好的返水与佣金,
// 以及去重人数;这里只做三件事:把返水与佣金按当天投注额摊到子游戏、逐款算场馆费、拼出组与合计。
// 取数在 `gameReport.ts`。

/** 默认看最近几天(含今天)。 */
export const GAME_REPORT_DEFAULT_DAYS = 7;
/** 一次最多看几天。再长就不是「看一眼」而是「导出全年」,那是另一件事。 */
export const GAME_REPORT_MAX_DAYS = 92;

/** 组的种类(PRD §3.1 / §3.2「对不上当前场馆的成本」)。 */
export type GameReportGroupKind =
  | 'venue' //          当前启用的场馆
  | 'disabledVenue' //  已停用的场馆:只剩记在它名下的成本(它的游戏按当前配置落进「未归属」)
  | 'deletedVenue' //   已删除的场馆:用成本记录里的快照名
  | 'unassigned' //     没归进任何场馆的游戏
  | 'minigame' //       营销小游戏:按设计不进场馆
  | 'legacy'; //        场馆拆分之前的旧口径返水 / 佣金

export interface GameReportGroupInfo {
  id: string;
  kind: GameReportGroupKind;
  name: string;
  /** 场馆费率(万分比);null = 未填。只有 `venue` 一种会用到。 */
  feeRateBps: number | null;
}

/** 一个子游戏一天的投注(已按下注日归好)。 */
export interface GameDayStat {
  day: string;
  /** 子游戏键(带来源前缀,见 `gameReport.ts`) */
  key: string;
  bets: number;
  stakeCents: bigint;
  payoutCents: bigint;
}

/** 一个组一天的成本。 */
export interface GroupDayCost {
  groupId: string;
  day: string;
  rebateCents: bigint;
  commissionCents: bigint;
}

export interface GameReportInput {
  /** 子游戏 → 它归哪一组、叫什么 */
  games: ReadonlyMap<string, { groupId: string; name: string }>;
  groups: ReadonlyMap<string, GameReportGroupInfo>;
  stats: readonly GameDayStat[];
  costs: readonly GroupDayCost[];
  /** 去重人数:按子游戏、按组、全站 */
  users: { byGame: ReadonlyMap<string, number>; byGroup: ReadonlyMap<string, number>; total: number };
}

export interface GameReportLine {
  id: string;
  name: string;
  users: number;
  bets: number;
  stakeCents: bigint;
  payoutCents: bigint;
  /** 平台输赢 = 投注额 − 派彩 */
  ggrCents: bigint;
  /** RTP(万分比)= 派彩 ÷ 投注额;投注额 ≤ 0 时为 null */
  rtpBps: number | null;
  /** 场馆费;**null = 所在场馆未填费率**(按 0 计入净收益) */
  feeCents: bigint | null;
  rebateCents: bigint;
  commissionCents: bigint;
  /** 净收益 = 平台输赢 − 场馆费 − 返水 − 推广佣金 */
  netCents: bigint;
  /** 抽佣率(万分比)= 净收益 ÷ 投注额;投注额 ≤ 0 时为 null */
  takeRateBps: number | null;
  /** 这一行(或它下面)有没有「未填费率」的场馆在里面 */
  feeMissing: boolean;
}

export interface GameReportGroupLine extends GameReportLine {
  kind: GameReportGroupKind;
  feeRateBps: number | null;
  children: GameReportLine[];
}

export interface GameReportResult {
  total: GameReportLine;
  groups: GameReportGroupLine[];
}

/** 「(未能摊到子游戏)」那一行的 id 后缀与名字 —— 页面与导出同一个词。 */
export const UNALLOCATED_SUFFIX = ':unallocated';
export const UNALLOCATED_NAME = '(未能摊到子游戏)';

/** 万分比:a ÷ b × 10000,向零取整;b ≤ 0 时 null。 */
export function ratioBps(a: bigint, b: bigint): number | null {
  if (b <= 0n) return null;
  return Number((a * 10000n) / b);
}

/** 场馆费 = 平台输赢 × 费率(万分比),**向零取整**到分;平台输了钱时为负。null 费率 → null(未填)。 */
export function venueFeeCents(ggrCents: bigint, feeRateBps: number | null): bigint | null {
  if (feeRateBps == null) return null;
  return (ggrCents * BigInt(feeRateBps)) / 10000n;
}

/**
 * 把一笔钱按权重摊开(PRD §3.2「摊分取整」):每份向零取整,**余数给权重最大的那一份**
 * (并列时取键排序靠前的),保证各份之和恰好等于原额。只按正权重摊;没有正权重返回 null(摊不了)。
 */
export function allocateByWeight(amount: bigint, weights: ReadonlyArray<{ key: string; weight: bigint }>): Map<string, bigint> | null {
  const positive = weights.filter((w) => w.weight > 0n);
  if (positive.length === 0) return null;
  const sum = positive.reduce((a, w) => a + w.weight, 0n);
  const out = new Map<string, bigint>();
  let given = 0n;
  for (const w of positive) {
    const share = (amount * w.weight) / sum;
    out.set(w.key, share);
    given += share;
  }
  const biggest = [...positive].sort((x, y) => (y.weight > x.weight ? 1 : y.weight < x.weight ? -1 : x.key.localeCompare(y.key)))[0];
  out.set(biggest.key, (out.get(biggest.key) ?? 0n) + (amount - given));
  return out;
}

function emptyLine(id: string, name: string): GameReportLine {
  return {
    id, name, users: 0, bets: 0, stakeCents: 0n, payoutCents: 0n, ggrCents: 0n, rtpBps: null,
    feeCents: null, rebateCents: 0n, commissionCents: 0n, netCents: 0n, takeRateBps: null, feeMissing: false,
  };
}

/** 由已累好的投注 / 派彩 / 场馆费 / 成本算出派生列(输赢、RTP、净收益、抽佣率)。 */
function finish(line: GameReportLine): GameReportLine {
  const ggrCents = line.stakeCents - line.payoutCents;
  const netCents = ggrCents - (line.feeCents ?? 0n) - line.rebateCents - line.commissionCents;
  return {
    ...line,
    ggrCents,
    rtpBps: ratioBps(line.payoutCents, line.stakeCents),
    netCents,
    takeRateBps: ratioBps(netCents, line.stakeCents),
  };
}

const byStakeDesc = (a: GameReportLine, b: GameReportLine) =>
  (b.stakeCents > a.stakeCents ? 1 : b.stakeCents < a.stakeCents ? -1 : a.name.localeCompare(b.name));

/** 组的排列:有投注的按投注额从高到低;只有成本的(停用 / 删除 / 旧口径)排在后面,旧口径最后。 */
const GROUP_KIND_ORDER: Record<GameReportGroupKind, number> = {
  venue: 0, unassigned: 0, minigame: 0, disabledVenue: 1, deletedVenue: 1, legacy: 2,
};

/** 拼出整张表。**场馆一行 = 它下面各行之和;全站合计 = 各组之和**(人数例外:取去重数)。 */
export function buildGameReport(input: GameReportInput): GameReportResult {
  // ── 子游戏:累投注 ─────────────────────────────────────────────────────────
  const lines = new Map<string, GameReportLine>();
  const stakeByGroupDay = new Map<string, Array<{ key: string; weight: bigint }>>();
  for (const s of input.stats) {
    const g = input.games.get(s.key);
    if (!g) continue; // 取数侧保证每个出现过的键都有归属;认不出的键不进表(不会发生,发生了也不该凭空造组)
    const line = lines.get(s.key) ?? emptyLine(s.key, g.name);
    line.bets += s.bets;
    line.stakeCents += s.stakeCents;
    line.payoutCents += s.payoutCents;
    lines.set(s.key, line);
    const gd = `${g.groupId}\u0000${s.day}`;
    const list = stakeByGroupDay.get(gd) ?? [];
    const hit = list.find((x) => x.key === s.key);
    if (hit) hit.weight += s.stakeCents; else list.push({ key: s.key, weight: s.stakeCents });
    stakeByGroupDay.set(gd, list);
  }

  // ── 场馆费:逐款算(向零取整),组 = 求和 ────────────────────────────────────
  for (const [key, line] of lines) {
    const group = input.groups.get(input.games.get(key)!.groupId);
    if (group?.kind === 'venue') {
      line.feeCents = venueFeeCents(line.stakeCents - line.payoutCents, group.feeRateBps);
      line.feeMissing = group.feeRateBps == null;
    } else {
      line.feeCents = 0n; // 未归属 / 小游戏没有场馆,也就没有场馆费 —— 这不是「未填」
    }
  }

  // ── 返水与佣金:按「组 × 天」的投注额占比摊;摊不了的挂「(未能摊到子游戏)」────────
  const unallocated = new Map<string, GameReportLine>();
  const putUnallocated = (groupId: string, rebate: bigint, commission: bigint) => {
    const id = `${groupId}${UNALLOCATED_SUFFIX}`;
    const line = unallocated.get(groupId) ?? { ...emptyLine(id, UNALLOCATED_NAME), feeCents: 0n };
    line.rebateCents += rebate;
    line.commissionCents += commission;
    unallocated.set(groupId, line);
  };
  for (const c of input.costs) {
    const weights = stakeByGroupDay.get(`${c.groupId}\u0000${c.day}`) ?? [];
    const rebate = allocateByWeight(c.rebateCents, weights);
    const commission = allocateByWeight(c.commissionCents, weights);
    if (!rebate || !commission) { putUnallocated(c.groupId, c.rebateCents, c.commissionCents); continue; }
    for (const [key, v] of rebate) lines.get(key)!.rebateCents += v;
    for (const [key, v] of commission) lines.get(key)!.commissionCents += v;
  }

  // ── 组:各行之和 ─────────────────────────────────────────────────────────────
  const groups: GameReportGroupLine[] = [];
  for (const info of input.groups.values()) {
    const children = [...lines.entries()]
      .filter(([key]) => input.games.get(key)!.groupId === info.id)
      .map(([key, l]) => finish({ ...l, users: input.users.byGame.get(key) ?? 0 }))
      .sort(byStakeDesc);
    const un = unallocated.get(info.id);
    if (un) children.push(finish(un));
    if (children.length === 0) continue;
    const sum = emptyLine(info.id, info.name);
    sum.users = input.users.byGroup.get(info.id) ?? 0;
    let feeAny = false;
    for (const ch of children) {
      sum.bets += ch.bets;
      sum.stakeCents += ch.stakeCents;
      sum.payoutCents += ch.payoutCents;
      if (ch.feeCents != null) { sum.feeCents = (sum.feeCents ?? 0n) + ch.feeCents; feeAny = true; }
      sum.rebateCents += ch.rebateCents;
      sum.commissionCents += ch.commissionCents;
      if (ch.feeMissing) sum.feeMissing = true;
    }
    if (!feeAny) sum.feeCents = null;
    groups.push({ ...finish(sum), kind: info.kind, feeRateBps: info.feeRateBps, children });
  }
  groups.sort((a, b) => (GROUP_KIND_ORDER[a.kind] - GROUP_KIND_ORDER[b.kind]) || byStakeDesc(a, b));

  // ── 全站合计:各组之和 ───────────────────────────────────────────────────────
  const total = emptyLine('total', '全站合计');
  total.users = input.users.total;
  total.feeCents = 0n;
  for (const g of groups) {
    total.bets += g.bets;
    total.stakeCents += g.stakeCents;
    total.payoutCents += g.payoutCents;
    total.feeCents += g.feeCents ?? 0n;
    total.rebateCents += g.rebateCents;
    total.commissionCents += g.commissionCents;
    if (g.feeMissing) total.feeMissing = true;
  }
  return { total: finish(total), groups };
}

// ── 日期范围 ─────────────────────────────────────────────────────────────────

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayIndex = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const dayOf = (i: number) => new Date(i * 86_400_000).toISOString().slice(0, 10);

/**
 * 解析页面传来的 `from` / `to`(站点时区的 `YYYY-MM-DD`,含两端)。
 * 都没传 = 最近 `GAME_REPORT_DEFAULT_DAYS` 天(含今天);格式错、结束早于开始、超过上限都拒绝并说清原因。
 */
export function parseGameReportRange(from: string | null | undefined, to: string | null | undefined, todayKey: string):
  { ok: true; from: string; to: string } | { ok: false; error: string } {
  if (!from && !to) {
    return { ok: true, from: dayOf(dayIndex(todayKey) - (GAME_REPORT_DEFAULT_DAYS - 1)), to: todayKey };
  }
  if (!from || !to || !DAY.test(from) || !DAY.test(to) || Number.isNaN(dayIndex(from)) || Number.isNaN(dayIndex(to))) {
    return { ok: false, error: '日期格式不对,请重新选择开始和结束日期' };
  }
  if (dayIndex(to) < dayIndex(from)) return { ok: false, error: '结束日期早于开始日期' };
  if (dayIndex(to) - dayIndex(from) + 1 > GAME_REPORT_MAX_DAYS) {
    return { ok: false, error: `一次最多看 ${GAME_REPORT_MAX_DAYS} 天,请缩小日期范围` };
  }
  return { ok: true, from, to };
}

/** 万分比 → 「96.34%」(两位小数;null → 「—」)。 */
export function bpsPercent(bps: number | null): string {
  if (bps == null) return '—';
  const sign = bps < 0 ? '-' : '';
  const abs = Math.abs(bps);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}%`;
}
