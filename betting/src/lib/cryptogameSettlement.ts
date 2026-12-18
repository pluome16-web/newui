import 'server-only';
import { prisma } from './prisma';
import { CRYPTOGAME_PROVIDER } from './providerGames';
import { cgReconPost } from '@/integrations/cryptogame/client';
import {
  settleCalendar, rollbackInDayWindow, mulBpHalfUp,
  bucketDayRows as coreBucketDayRows, aggregateProviderDay,
  recentSettleDays, sweepDays, overdueUnfrozenDays,
  type DailyAggregate, type DayRow, type TenantDayRow,
} from './providerSettlementCore';
import { providerHealthView } from './cryptogameHealth';
import { toMinorUnits, ACCOUNT_CURRENCY } from './money';
import type { ProviderStatementDiff } from '@prisma/client';

// 游戏方**商业结算**层(PRD 2026-07-28-cryptogame-v1 §3B)。
//
// 回答的问题:**这个月我们该付游戏方多少钱、和对方算的是否一致。**
// 逐笔勾对在 `cryptogameRecon.ts`(本模块复用它,不重写);这一层是在其上加
// 「按结算日汇总 → 拉对方日对账单存档 → 差异判定 → 月度应付 → 后台报表」。
//
// ## 三条写死的口径
//
// ① **归日基准 = `ProviderTransaction.roundSettleTime`,按 UTC+8 取自然日**(对方 v1.1 §10 口径 A)。
//    不按我方落库时间、不按对方回执时间。双方据**同一个值**各自归日,结果一致、无跨侧分歧。
//    日界固定 UTC+8 —— 这是平台↔游戏方的商务时区,**与玩家属哪个租户无关**,
//    别误用 `tenantTzOffsetMin`。
// ② **零资金动作**:全程只读账本与流水做聚合。公司间打款线下进行,不产生任何账本分录。
// ③ **对外一张总账,对内可拆到租户**(2026-08-06 勘误 —— 原文说「无租户维度」并指向
//    `cryptogameRecon.tenantSplit`,那个函数因口径与账单差四处已退役)。
//    平台↔游戏方仍是一张总账;**成本分摊**(这笔钱哪个租户占多少)由本模块的
//    `tenantAllocForPeriod` 提供,与日/月账单**同源同口径**(`aggregateDay` 同一次遍历产出),
//    所以各租户之和 = 总额是结构性成立的。
//    ⚠️ 与 `platformReports.monthlySettlement`(平台**向租户收**多少)是**两笔账**:
//    这里是成本侧(进价),那里是收入侧(计费地基,账本口径 · UTC 月 · 全部游戏)。
//    **绝不合并计算**,界面上也必须写明,否则运营拿两个「租户 GGR」一比必然对不上而两个都对。

/** 与游戏方约定的结算日切时区(UTC+8)。见口径①:这不是租户时区。 */
export const SETTLE_TZ_OFFSET_MIN = 480;

/**
 * 日单回看天数。对方 D+2 定版,7 天留足「定版后我方还在补推」的重拉余量。
 * ⚠️ 每小时跑一轮、每轮 7 次外呼 + 7 次日聚合。要往上调之前先量一次单日聚合的耗时 ——
 * 它是**全表按 provider 扫两个窗口**,量级跟着注单表长(纪律「搬运 = 未审视」)。
 */
const CG_LOOKBACK_DAYS = 7;

/** 对方承诺的定版宽限天数:D 日单在 `D+2 00:05`(UTC+8)由对方定时任务统一定版。 */
const CG_FREEZE_GRACE_DAYS = 2;

/**
 * cryptogame 的结算日历(UTC+8)。**本文件里所有归日换算只经它** ——
 * 日历是 `providerSettlementCore` 的参数,不是常量:EliteHubz 走 GMT+0,
 * 写死任何一把尺子都会让另一家每天首尾两批注单错日,而金额侧完全正常、一句报错都没有。
 */
const CG_CAL = settleCalendar(SETTLE_TZ_OFFSET_MIN);

/** 孤儿退款行的 txRef 前缀(`cryptogameRecon.sweepOrphanBets` 落行时用)。 */
const ORPHAN_PREFIX = 'orphan:';

export function settleDateOf(at: Date): string {
  return CG_CAL.dayKeyOf(at);
}

/** `YYYY-MM-DD` ± n 天。UTC+8 无夏令时,固定 86400s 一天;**不新写时区代码**(PRD §0.1⑥)。 */
function shiftDay(dateKey: string, days: number): string {
  return CG_CAL.shiftDay(dateKey, days);
}

/**
 * 这笔回滚是否仍计入原结算日 D(判据搬进 `providerSettlementCore.rollbackInDayWindow`,
 * 窗口由本家日历给)。边界与两条判据的说明见那里。
 *
 * @param roundSettleTime 原 BET 那一局的结算时刻(决定 D 是哪天)
 * @param landedAt        回滚到达我方的时刻(我方落库时刻,口径差异见 PRD §6)
 */
export function rollbackBelongsToDay(roundSettleTime: Date, landedAt: Date): boolean {
  return rollbackInDayWindow(CG_CAL, roundSettleTime, landedAt);
}

/** 超窗回滚归属的月份(`YYYY-MM`)。**按落库当月**,无论晚到多少天 —— v1.4 借此闭合「双月都不算」的缝。 */
export function lateRollbackPeriod(landedAt: Date): string {
  return CG_CAL.periodOf(landedAt);
}

/**
 * 回滚金额 → 对**应付额**的影响。
 *
 * **返回负数**,与对方 `adjustments` 同号(v1.4 §8.6:`adjustments = −Σ(回滚金额 × 分成率)`)。
 * 符号搞反不会报错,只会让比对差额**翻倍**,所以单测直接钉符号。
 *
 * 注意区分两个数:`amount` 是回滚金额本身(给运营看钱去哪了),
 * 本函数返回的才是**应付影响**(拿去和对方对)。初稿把两者搞混过。
 */
export function payableImpactOf(amountCents: bigint, revShareBp: number): bigint {
  if (!Number.isInteger(revShareBp) || revShareBp < 0) {
    throw new Error(`分成率非法(基点): ${revShareBp}`);
  }
  const abs = amountCents < 0n ? -amountCents : amountCents;
  return -mulBpHalfUp(abs, revShareBp);
}

// ── 日汇总:类型与判定全在通用层,本文件只把 cryptogame 的三个口径喂进去 ──────────
// (① 日历 UTC+8 ② 孤儿前缀 `orphan:` ③ 回滚归属窗口)
// 类型原样再导出:既有引用点(报表读侧、单测、分摊层)一个字不用改。
export type { DailyAggregate, TenantDayRow, DayRow, TenantDayBucket } from './providerSettlementCore';

/**
 * 一日四桶的分流判定。**判定本体在 `providerSettlementCore.bucketDayRows`**
 * (四桶为什么必须一次遍历、调用方的查询为什么要取并集、孤儿为什么最先判 —— 都写在那里)。
 *
 * 这里只补上 cryptogame 自己的两个口径:孤儿前缀与回滚归属窗口。
 * **不给通用层默认值**是有意的:默认值会让新接的那一家静默用上 UTC+8 的日界。
 */
export function bucketDayRows(
  rows: DayRow[],
  opts: { windowStart: Date; windowEnd: Date; orphanPrefix?: string },
) {
  return coreBucketDayRows(rows, {
    windowStart: opts.windowStart,
    windowEnd: opts.windowEnd,
    orphanPrefix: opts.orphanPrefix ?? ORPHAN_PREFIX,
    rollbackInDay: rollbackBelongsToDay,
  });
}

/** 我方某个结算日的汇总(取数与租户名快照在通用层;这里只定「哪一家、哪把尺子」)。 */
export async function aggregateDay(settleDate: string): Promise<DailyAggregate> {
  return aggregateProviderDay({
    provider: CRYPTOGAME_PROVIDER,
    settleDate,
    calendar: CG_CAL,
    orphanPrefix: ORPHAN_PREFIX,
  });
}


/** 对方金额一律字符串,按**数值等价**解析(同钱包侧口径:去尾零、≤2 位小数;绝不截断)。 */
function theirCents(v: unknown): bigint {
  const s = String(v ?? '0').trim();
  const m = /^-?(\d+)(?:\.(\d{1,8}))?$/.exec(s);
  if (!m) throw new Error(`对方金额无法解析: ${s}`);
  const neg = s.startsWith('-');
  const frac = m[2] ?? '';
  if (frac.length > 2 && /[1-9]/.test(frac.slice(2))) throw new Error(`对方金额精度超出我方账本(2 位): ${s}`);
  const cents = toMinorUnits(`${m[1]}.${frac.slice(0, 2).padEnd(2, '0')}`, ACCOUNT_CURRENCY);
  return neg ? -cents : cents;
}

/** "0.15" / "15%" → 基点(1500)。**不用浮点存**;原值留在 raw 里。 */
function toBp(v: unknown): number | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const pct = s.endsWith('%');
  const n = Number(pct ? s.slice(0, -1) : s);
  if (!Number.isFinite(n)) return null;
  return Math.round(pct ? n * 100 : n * 10000);
}

interface TheirDaily {
  statementId?: string; version?: number; frozen?: boolean; generatedAt?: string | number;
  currency?: string; byGame?: unknown;
  total?: { turnover?: unknown; payout?: unknown; rollback?: unknown; ggr?: unknown; revShareRate?: unknown; providerShare?: unknown };
}

export interface PullDayResult {
  settleDate: string;
  diffFlag: ProviderStatementDiff;
  pulled: boolean; // 是否成功拉到对方单(false = 只算了我方侧)
  note?: string;
}

/**
 * 拉取 + 存档某日对账单,并(重)算我方侧快照与差异判定。
 *
 * **幂等**:`(provider, settleDate)` 唯一,重复执行零新行。
 * **冻结恒定性**:过去日 `frozen=true` 时,同一 `version` 的内容必须与已存档一致;
 * 不一致 = 对方违反冻结承诺 → 标 `UNRESOLVABLE`、**保留原存档不覆盖**、旧值进 raw 留证。
 * 这是将来签核纠纷的核心证据链,**绝不做成「以最新为准」**。
 */
export async function pullAndReconcileDay(settleDate: string): Promise<PullDayResult> {
  const ours = await aggregateDay(settleDate);
  const existing = await prisma.providerDailyStatement.findUnique({
    where: { provider_settleDate: { provider: CRYPTOGAME_PROVIDER, settleDate } },
  });

  let their: TheirDaily | null = null;
  let pullErr: string | undefined;
  try {
    their = await cgReconPost<TheirDaily>('/provider/recon/daily-statement', { settleDate });
  } catch (e) {
    // 拉不到对方单 → 只更新我方侧快照,不作核对结论(下轮重试)。**不半写**。
    pullErr = e instanceof Error ? e.message : String(e);
  }

  const oursCols = {
    oursTurnoverCents: ours.turnoverCents,
    oursPayoutCents: ours.payoutCents,
    oursGgrCents: ours.ggrCents,
    oursBetCount: ours.betCount,
    oursPlayerCount: ours.playerCount,
    orphanRefundCents: ours.orphanRefundCents,
    orphanRefundCount: ours.orphanRefundCount,
    unattributedCents: ours.unattributedCents,
    unattributedCount: ours.unattributedCount,
    lateRollbackCents: ours.lateRollbackCents,
    lateRollbackCount: ours.lateRollbackCount,
    // 分租户四桶(成本分摊)。**与上面的总额同源、同一次遍历产出** —— 每轮重算时一起刷新,
    // 与「我方侧每轮重算」同一理由(补推/孤儿退款/晚到回调会改变已存档日的账)。
    byTenant: ours.byTenant as unknown as object,
  };

  if (!their) {
    // 我方侧照常重算并落库(见 §3B.6:已存档行每轮重算,补推/孤儿退款会改变旧日的账)
    //
    // **拉不到对方单时绝不落 CLEAN**(2026-07-29 盘点抓出):原实现 `existing?.diffFlag ?? 'CLEAN'`
    // 让「从未拉到对方单」的日子在后台显示绿色「相符」—— 而真相是根本没核对过。
    // 生产上已有活证据:07-21 那行 pulledAt 为空、对方侧字段全 0、标着 CLEAN,且已滑出
    // 7 天回看窗口永不重拉,会以绿灯形态永远留在 30 天报表里。
    // 现在:已有结论的保留原结论(那是**真**核对过的),从未拉到过的落 UNCHECKED。
    const keep = existing?.pulledAt ? existing.diffFlag : 'UNCHECKED';
    await prisma.providerDailyStatement.upsert({
      where: { provider_settleDate: { provider: CRYPTOGAME_PROVIDER, settleDate } },
      update: { ...oursCols, diffFlag: keep },
      create: { provider: CRYPTOGAME_PROVIDER, settleDate, ...oursCols, diffFlag: 'UNCHECKED' },
    });
    return { settleDate, diffFlag: keep, pulled: false, note: pullErr };
  }

  const t = their.total ?? {};
  const theirCols = {
    statementId: their.statementId ?? null,
    version: their.version ?? 1,
    frozen: their.frozen ?? false,
    generatedAt: their.generatedAt ? new Date(Number(their.generatedAt) || Date.parse(String(their.generatedAt))) : null,
    currency: their.currency ?? ACCOUNT_CURRENCY,
    theirTurnoverCents: theirCents(t.turnover),
    theirPayoutCents: theirCents(t.payout),
    theirRollbackCents: theirCents(t.rollback ?? 0),
    theirGgrCents: theirCents(t.ggr),
    providerShareCents: theirCents(t.providerShare ?? 0),
    revShareBp: toBp(t.revShareRate),
    byGame: (their.byGame ?? null) as never,
  };

  // ── 冻结恒定性校验 ──
  // 只有「同一 version 的内容变了」才算违约。拉到**更高 version** 是对方的正常修正版,
  // 主行更新为最新、旧版追加进 raw 版本数组,报表标「有修正版」—— 与违约是两回事。
  const tampered = isTampered(existing, theirCols);

  if (tampered && existing) {
    // **不覆盖对方侧任何字段** —— 存档即证据。只标红 + 把新拉到的值追加进 raw 留证。
    // **违约次数只加不减**:对方把数字改回去时 diffFlag 会重算成 CLEAN,
    // 而「这天被动过手脚」必须留在页面上,否则只有翻 raw 的 JSON 才知道(2026-08-07)。
    const prevRaw = (existing.raw as Record<string, unknown> | null) ?? {};
    const conflicts = Array.isArray(prevRaw.conflicts) ? (prevRaw.conflicts as unknown[]) : [];
    await prisma.providerDailyStatement.update({
      where: { id: existing.id },
      data: {
        ...oursCols,
        diffFlag: 'UNRESOLVABLE',
        tamperCount: { increment: 1 },
        raw: { ...prevRaw, conflicts: [...conflicts, { at: new Date().toISOString(), payload: their as never }] } as never,
      },
    });
    return { settleDate, diffFlag: 'UNRESOLVABLE', pulled: true, note: '对方违反冻结承诺:同版本号内容变化,原存档已保留' };
  }

  // ── 差异判定(汇总层,按数值比较三值)──
  const diffFlag: ProviderStatementDiff =
    (ours.turnoverCents === theirCols.theirTurnoverCents
      && ours.payoutCents === theirCols.theirPayoutCents
      && ours.ggrCents === theirCols.theirGgrCents) ? 'CLEAN' : 'DIFF';

  // 修正版:旧版原样存进 raw 的版本数组(证据不丢)
  const prevRaw = (existing?.raw as Record<string, unknown> | null) ?? {};
  const versions = Array.isArray(prevRaw.versions) ? (prevRaw.versions as unknown[]) : [];
  const isNewerVersion = !!existing && theirCols.version > existing.version;
  const raw = {
    ...prevRaw,
    latest: their as never,
    versions: isNewerVersion ? [...versions, { version: existing.version, statementId: existing.statementId }] : versions,
  } as never;

  await prisma.providerDailyStatement.upsert({
    where: { provider_settleDate: { provider: CRYPTOGAME_PROVIDER, settleDate } },
    update: { ...oursCols, ...theirCols, diffFlag, pulledAt: new Date(), raw },
    create: { provider: CRYPTOGAME_PROVIDER, settleDate, ...oursCols, ...theirCols, diffFlag, pulledAt: new Date(), raw },
  });

  return { settleDate, diffFlag, pulled: true };
}

// ══════════════════════════════════════════════════════════════════════════
// 超窗回滚清单 + 逐笔比对(v1.4 §8.6 `adjustmentItems`)
// ══════════════════════════════════════════════════════════════════════════

export interface LateRollbackItem {
  /** 对方交易号(= 我方 `txRef`),逐笔勾对的唯一键。 */
  transactionId: string;
  /** 原局所属结算日(对方同名字段)。 */
  originalSettleDate: string;
  gameCode: string | null;
  /** 回滚金额本身(正数,给运营看钱去哪了)。 */
  amountCents: bigint;
  /** 原局那天存档的分成率。**可空** —— 那天没拉到对方单就没有费率。 */
  revShareBp: number | null;
  /** 对应付额的影响(负数)。**费率缺失时为 null,绝不用默认值补**(PRD §0.1③)。 */
  payableImpactCents: bigint | null;
  /** 这笔回滚属于哪个租户(成本分摊要把月度调整额拆到租户,2026-08-06 加)。 */
  tenantId: string;
}

/** `YYYY-MM` → 下一个自然月。纯字符串运算,不经 Date 以免踩时区。 */
function nextPeriod(period: string): string {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** 该月的自然日数(用于判「日单覆盖是否完整」)。 */
function daysInPeriod(period: string): number {
  const start = Date.parse(`${period}-01T00:00:00Z`);
  const end = Date.parse(`${nextPeriod(period)}-01T00:00:00Z`);
  return Math.round((end - start) / 86400000);
}

/**
 * 本月**落库**的超窗回滚逐笔清单。
 *
 * 归集口径 = **落库当月**(v1.4 §8.5),无论原局是多久以前的 —— 对方借此闭合了
 * 「原局那月已冻结、落库那月又不算」的双月缝隙。
 */
export async function lateRollbacksForPeriod(period: string): Promise<LateRollbackItem[]> {
  const [start] = CG_CAL.dayWindowUtc(`${period}-01`);
  const [end] = CG_CAL.dayWindowUtc(`${nextPeriod(period)}-01`);

  const rows = await prisma.providerTransaction.findMany({
    where: {
      provider: CRYPTOGAME_PROVIDER,
      type: 'REFUND',
      createdAt: { gte: start, lt: end },
      roundSettleTime: { not: null },
      NOT: { txRef: { startsWith: ORPHAN_PREFIX } },
    },
    select: { txRef: true, gameCode: true, amount: true, roundSettleTime: true, createdAt: true, tenantId: true },
  });

  const late = rows.filter((r) => !rollbackBelongsToDay(r.roundSettleTime!, r.createdAt));
  if (late.length === 0) return [];

  // 费率取**原局那天**存档的值(PRD §0.1①:与 originalSettleDate 同源,语义更自洽;
  // 该口径已登记为待对方确认 —— 费率变更前不会暴露,一变就是永久差异)。
  const dates = [...new Set(late.map((r) => settleDateOf(r.roundSettleTime!)))];
  const stmts = await prisma.providerDailyStatement.findMany({
    where: { provider: CRYPTOGAME_PROVIDER, settleDate: { in: dates } },
    select: { settleDate: true, revShareBp: true },
  });
  const bpOf = new Map(stmts.map((s) => [s.settleDate, s.revShareBp]));

  return late.map((r) => {
    const originalSettleDate = settleDateOf(r.roundSettleTime!);
    const revShareBp = bpOf.get(originalSettleDate) ?? null;
    return {
      transactionId: r.txRef,
      originalSettleDate,
      gameCode: r.gameCode,
      amountCents: r.amount,
      revShareBp,
      payableImpactCents: revShareBp === null ? null : payableImpactOf(r.amount, revShareBp),
      tenantId: r.tenantId,
    };
  });
}

export interface AdjustmentMatch {
  matched: number;
  /** 交易号对上但内容不符 —— 最需要人看的一类。 */
  mismatched: { transactionId: string; reason: string }[];
  /** 我方判为超窗、对方月单里却没有。 */
  onlyOurs: string[];
  /** 对方月单里有、我方没判出来的 `LATE_ROLLBACK`。 */
  onlyTheirs: string[];
  /** 对方的人工纠错项(v1.4 §8.7:以我方签核为前置)。不参与自动比对,单独列出待人工核。 */
  manualCorrections: number;
  /** 对方给了拆项但类型不认识 —— 不当成"没有",显式计数。 */
  unknownTypes: number;
}

/**
 * 我方超窗回滚清单 ↔ 对方 `adjustmentItems` 逐笔勾对(纯函数,可单测)。
 *
 * **匹配判据:交易号相同,且金额 + 分成影响 + 原结算日三者全等。**
 * 只对金额不对分成影响 = 双方对「adjustments 到底是什么」的理解不一致 ——
 * 初稿就栽在这(把回滚金额当成了应付影响),所以这一项必须独立判、独立报。
 */
export function matchAdjustments(ours: LateRollbackItem[], theirItems: unknown): AdjustmentMatch {
  const out: AdjustmentMatch = {
    matched: 0, mismatched: [], onlyOurs: [], onlyTheirs: [], manualCorrections: 0, unknownTypes: 0,
  };
  const list = Array.isArray(theirItems) ? (theirItems as Record<string, unknown>[]) : [];
  const theirLate = new Map<string, Record<string, unknown>>();

  for (const it of list) {
    const type = String(it?.type ?? '');
    if (type === 'MANUAL_CORRECTION') { out.manualCorrections++; continue; }
    if (type !== 'LATE_ROLLBACK') { out.unknownTypes++; continue; }
    const id = String(it?.transactionId ?? '');
    if (id) theirLate.set(id, it);
  }

  for (const o of ours) {
    const t = theirLate.get(o.transactionId);
    if (!t) { out.onlyOurs.push(o.transactionId); continue; }
    theirLate.delete(o.transactionId);

    const reasons: string[] = [];
    if (theirCents(t.amount) !== o.amountCents) {
      reasons.push(`金额 我方${o.amountCents} vs 对方${theirCents(t.amount)}`);
    }
    if (o.payableImpactCents === null) {
      reasons.push('我方缺该日分成率,无法算应付影响');
    } else if (theirCents(t.payableImpact) !== o.payableImpactCents) {
      reasons.push(`应付影响 我方${o.payableImpactCents} vs 对方${theirCents(t.payableImpact)}`);
    }
    if (String(t.originalSettleDate ?? '') !== o.originalSettleDate) {
      reasons.push(`原结算日 我方${o.originalSettleDate} vs 对方${String(t.originalSettleDate ?? '')}`);
    }

    if (reasons.length) out.mismatched.push({ transactionId: o.transactionId, reason: reasons.join('; ') });
    else out.matched++;
  }

  out.onlyTheirs = [...theirLate.keys()];
  return out;
}

export interface TheirMonthly {
  period?: string; byGame?: unknown; dailyStatements?: unknown;
  // **`adjustments` / `payable` 与 `total` 平级,不在 `total` 里**(2026-07-29 联调实测报文):
  //   { total:{ …, providerShare:"0.15" }, adjustments:"0.00", payable:"0.15" }
  // 原实现只读 `total.*`,取不到时回落到 `providerShare + 0` —— 调整额为 0 时结果**碰巧正确**,
  // 对方一旦挂上非零调整,我方应付额就静默少算那一笔。保留 total.* 作为次选,防对方改嵌套。
  adjustments?: unknown; payable?: unknown;
  total?: { providerShare?: unknown; adjustments?: unknown; payable?: unknown };
  /** v1.4 §8.6:定版冻结标记与状态原值(`DRAFT`=当月实时可变 / `FINAL`=定版冻结,付款凭据)。 */
  frozen?: unknown; status?: unknown;
  /** v1.4 §8.6 逐笔拆项:`{type,transactionId,referenceTransactionId,gameCode,originalSettleDate,amount,txTime,payableImpact}`。 */
  adjustmentItems?: unknown;
}

/** 我方独立复算的结果。**`shareCents` 为 null 表示「不足以复算」,不是「算出来是 0」。** */
export interface OurRecompute {
  shareCents: bigint | null;
  adjustmentCents: bigint;
  payableCents: bigint | null;
  coveredDays: number;
  periodDays: number;
  missingRateDays: number;
  /** 为什么算不出来(可为空 = 算得出来)。直接给运营看,不要让人猜。 */
  insufficientReason?: string;
}

/**
 * 我方**独立**复算某月应付额(第二信源)。
 *
 * ```
 * 应付 = Σ(我方各日 GGR × 该日存档费率) + Σ(本月超窗回滚的分成影响)
 *        ↑ 我方自己算的流水与派彩          ↑ 上面 lateRollbacksForPeriod
 * ```
 *
 * 旧做法是「Σ 对方日单的 providerShare」—— 两个数都来自对方,**根本不是第二信源**,
 * 只能验出对方单内部自洽。
 *
 * **两条硬规则:宁可不给数,也不给假数(PRD §0.1③④)**
 *  ① 日单覆盖不全 → 返回 null。生产上那个 $16.50 的假红灯就是拿 9 天的和去比全月。
 *  ② 有日子缺分成率 → 同样返回 null,并计数。
 *     (PRD ③ 原写「跳过并标注」,实现时收严为「也不出数」—— 跳过几天算出来的和
 *      仍然是个偏小的数,拿它去比对照样是假红灯/假绿灯,与 ④ 同一个道理。)
 */
export async function recomputeMonth(period: string): Promise<OurRecompute> {
  const days = await prisma.providerDailyStatement.findMany({
    where: { provider: CRYPTOGAME_PROVIDER, settleDate: { startsWith: period } },
    select: { settleDate: true, oursGgrCents: true, revShareBp: true, pulledAt: true },
  });

  const periodDays = daysInPeriod(period);
  const covered = days.filter((d) => d.pulledAt !== null);
  const missingRate = covered.filter((d) => d.revShareBp === null);

  const items = await lateRollbacksForPeriod(period);
  const adjustmentCents = items.reduce((s, i) => s + (i.payableImpactCents ?? 0n), 0n);

  const base = {
    adjustmentCents,
    coveredDays: covered.length,
    periodDays,
    missingRateDays: missingRate.length,
  };

  if (covered.length < periodDays) {
    return { ...base, shareCents: null, payableCents: null,
      insufficientReason: `已核对 ${covered.length}/${periodDays} 天,不足以复算` };
  }
  if (missingRate.length > 0) {
    return { ...base, shareCents: null, payableCents: null,
      insufficientReason: `有 ${missingRate.length} 天缺分成率,不足以复算` };
  }
  if (items.some((i) => i.payableImpactCents === null)) {
    return { ...base, shareCents: null, payableCents: null,
      insufficientReason: '有超窗回滚缺原局当日分成率,不足以复算' };
  }

  const share = covered.reduce(
    (s, d) => s + mulBpHalfUp(d.oursGgrCents, d.revShareBp!), 0n,
  );
  return { ...base, shareCents: share, payableCents: share + adjustmentCents };
}

/** 月单三值解析(纯函数,可单测)。**顶层优先、`total.*` 次之、都没有才回落到算式**
 *  —— 位置口径与踩坑记录见 `TheirMonthly` 注释。三值都进账(payable 是平台↔游戏方的应付额),
 *  所以这里不许"取不到就当 0"地静默降级:取不到 payable 才允许用算式补,取不到调整额则确实是 0。 */
export function monthlyTotals(their: TheirMonthly): { providerShare: bigint; adjustments: bigint; payable: bigint } {
  const t = their.total ?? {};
  const providerShare = theirCents(t.providerShare ?? 0);
  const rawAdj = their.adjustments ?? t.adjustments;
  const rawPayable = their.payable ?? t.payable;
  const adjustments = theirCents(rawAdj ?? 0);
  const payable = rawPayable !== undefined ? theirCents(rawPayable) : providerShare + adjustments;
  return { providerShare, adjustments, payable };
}

/**
 * 拉取 + 存档月度结算单,并用**我方存档的当月日单**独立复算一遍。
 * 已 CONFIRMED/PAID 的月份不再覆盖(线下已核对过的结论不许被一次自动拉取推翻)。
 */
export async function pullMonthlySettlement(period: string, opts?: {
  /**
   * 拉对方月单失败时的回调(T02,盘点 #20)。本函数对这种失败仍然返回 null、不抛(别的调用方靠这个形状),
   * 而「拉不到」与「已定版不再覆盖」都是 null —— 调度那一路要分得清,就经这个回调把前者报出去。
   */
  onFetchError?: (e: unknown) => void;
}): Promise<{
  period: string;
  payableCents: bigint;
  /** 我方独立复算的应付。**null = 不足以复算**,见 `insufficientReason`。 */
  ourPayableCents: bigint | null;
  /** 对方 − 我方。**null 时表示没复算,不是没差异**。 */
  drift: bigint | null;
  insufficientReason?: string;
  adjustmentMatch: AdjustmentMatch;
} | null> {
  const existing = await prisma.providerSettlement.findUnique({
    where: { provider_period: { provider: CRYPTOGAME_PROVIDER, period } },
  });
  if (existing && existing.status !== 'DRAFT') return null;

  let their: TheirMonthly;
  try {
    their = await cgReconPost<TheirMonthly>('/provider/recon/settlement', { period });
  } catch (e) {
    opts?.onFetchError?.(e);
    return null; // 拉不到 → 下轮重试,不半写
  }

  const { providerShare, adjustments, payable } = monthlyTotals(their);

  // ── 我方**独立**复算(第二信源)+ 逐笔勾对 ──
  // 旧实现是 Σ 对方日单的 providerShare —— 两个数都来自对方,验不出对方算错。
  const ours = await recomputeMonth(period);
  const items = await lateRollbacksForPeriod(period);
  const match = matchAdjustments(items, their.adjustmentItems);

  const cols = {
    payableCents: payable, providerShareCents: providerShare, adjustmentsCents: adjustments,
    recomputedShareCents: ours.shareCents,   // null = 不足以复算(**不是 0**)
    ourAdjustmentCents: ours.adjustmentCents,
    ourPayableCents: ours.payableCents,
    recomputeMeta: {
      coveredDays: ours.coveredDays, periodDays: ours.periodDays,
      missingRateDays: ours.missingRateDays, insufficientReason: ours.insufficientReason ?? null,
      lateRollbackCount: items.length,
      adjustmentMatch: { ...match, mismatched: match.mismatched.slice(0, 50) },
    } as never,
    byGame: (their.byGame ?? null) as never,
    theirFrozen: their.frozen === true,
    theirStatus: typeof their.status === 'string' ? their.status : null,
    dailyStatementIds: (their.dailyStatements ?? null) as never,
    pulledAt: new Date(),
    raw: their as never,
  };

  await prisma.providerSettlement.upsert({
    where: { provider_period: { provider: CRYPTOGAME_PROVIDER, period } },
    update: cols,
    create: { provider: CRYPTOGAME_PROVIDER, period, ...cols },
  });

  return {
    period,
    payableCents: payable,
    ourPayableCents: ours.payableCents,
    // **算不出来时 drift 为 null,绝不落成 0** —— 0 会在后台显示成绿色「相符」,
    // 而真相是根本没复算(生产上那个 $16.50 假红灯的镜像形态)。
    drift: ours.payableCents === null ? null : payable - ours.payableCents,
    insufficientReason: ours.insufficientReason,
    adjustmentMatch: match,
  };
}

export interface SweepResult {
  scanned: number; pulled: number; diff: number; unresolvable: number; failed: number; periodsPulled: number;
  /** 月单拉取失败的月数(本月 + 上月最多 2)。**> 0 亮黄**(T02,盘点 #20;原来 `catch {}` 吞掉)。 */
  periodsFailed: number;
  periodsFirstError: string | null;
}

/** `YYYY-MM-DD` → 上一个自然月的 `YYYY-MM`。纯字符串运算,不经 Date 以免踩时区。 */
function prevPeriodOf(settleDate: string): string {
  const y = Number(settleDate.slice(0, 4));
  const m = Number(settleDate.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/**
 * 月单拉取:**本月 + 上月**各一次。
 *
 * 为什么并入日单同一个 job(PRD §3B.6 早已这么承诺,2026-07-29 盘点发现一直没接线):
 * `pullMonthlySettlement` 此前**零生产调用点**,只有 E2E 在调 → `ProviderSettlement` 表恒 0 行
 * → 后台「月度结算单」卡永远空、应付额/我方复算/状态标记整条链在生产一次都没跑过,
 * 而 CHANGELOG 已宣告该块交付。典型的「页面在、按钮在、没人拉数据」。
 *
 * 为什么带上月:月初几天上月单仍在定型(对方日单 D+2 才冻结),只拉本月会让上月永远停在
 * 最后一次拉取的中间态。已 CONFIRMED/PAID 的月份由 `pullMonthlySettlement` 自己挡住不覆盖。
 */
export async function sweepSettlementPeriods(now: Date): Promise<{ pulled: number; failed: number; firstError: string | null }> {
  const today = settleDateOf(now);
  const periods = [today.slice(0, 7), prevPeriodOf(today)];
  let pulled = 0;
  let failed = 0;
  let firstError: string | null = null;
  for (const p of periods) {
    // 单个月失败不影响另一个月,也不打断日单结果;下轮补。**但要计数**(T02,盘点 #20):
    // 原来这里 `catch {}`,而且拉不到对方月单时 `pullMonthlySettlement` 自己就返回 null ——
    // 月度结算单停在中间态,服务状况页恒绿。两种失败(拉不到 / 复算抛错)都进同一个计数。
    const errs: unknown[] = [];
    try {
      if (await pullMonthlySettlement(p, { onFetchError: (e) => { errs.push(e); } })) pulled++;
    } catch (e) {
      errs.push(e);
    }
    if (errs.length > 0) {
      failed++;
      if (firstError === null) firstError = `${p}:${errs[0] instanceof Error ? errs[0].message : String(errs[0])}`;
    }
  }
  return { pulled, failed, firstError };
}

/**
 * 调度入口:补齐回看窗口内**应已有对账单**的日子,并重算已存档行的我方侧快照。
 *
 * 为什么每轮都要重算已存档的日子:对方单冻结后**我方的账仍会变**(补推 / 孤儿退款 /
 * 晚到回调都落在"已核对完"的那天)。首拉定格会让当时标 clean 的日子在补推后**仍显示绿灯**
 * —— 绿灯骗人比红灯误报糟得多,因为没有任何信号让人去查。
 */
export async function sweepDailyStatements(opts?: { lookbackDays?: number; now?: Date }): Promise<SweepResult> {
  const now = opts?.now ?? new Date();
  // 日序与「单日失败不打断整轮」都在通用层;这里只给本家的日历与回看天数。
  // 只回看**已经结束**的日子 —— 当天还没过完,对方也不会给(未来日对方返 1008)。
  const days = recentSettleDays(CG_CAL, now, opts?.lookbackDays ?? CG_LOOKBACK_DAYS);
  const swept = await sweepDays(days, (d) => pullAndReconcileDay(d));
  const res: SweepResult = {
    scanned: swept.scanned, pulled: swept.pulled, failed: swept.failed,
    diff: swept.byFlag.DIFF ?? 0, unresolvable: swept.byFlag.UNRESOLVABLE ?? 0,
    periodsPulled: 0, periodsFailed: 0, periodsFirstError: null,
  };
  // 月单与日单同 job(PRD §3B.6)。放在日单之后:月单的「我方复算」累加的正是本轮刚存档的日单。
  const periods = await sweepSettlementPeriods(now);
  res.periodsPulled = periods.pulled;
  res.periodsFailed = periods.failed;
  res.periodsFirstError = periods.firstError;
  return res;
}

/** 报表读侧:近 N 天日单 + 最近两个月的结算单 + 拉取健康度。 */
export async function settlementOverview(days = 30) {
  const since = settleDateOf(new Date(Date.now() - days * 86_400_000));
  const [daily, monthly] = await Promise.all([
    prisma.providerDailyStatement.findMany({
      where: { provider: CRYPTOGAME_PROVIDER, settleDate: { gte: since } },
      orderBy: { settleDate: 'desc' },
    }),
    prisma.providerSettlement.findMany({
      where: { provider: CRYPTOGAME_PROVIDER },
      orderBy: { period: 'desc' },
      take: 6,
    }),
  ]);
  const lastPulled = daily.filter((d) => d.pulledAt).map((d) => d.pulledAt!).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  // 「拉取中断 N 天」:静默失败是最坏形态,这个数字要在报表顶部亮出来。
  const staleDays = lastPulled ? Math.floor((Date.now() - lastPulled.getTime()) / 86_400_000) : null;

  // ── 「该定版却还没定版」的日子(2026-07-30 加)──────────────────────────────
  // 对方 2026-07-30 起改为**定时任务**在 `D+2 00:05`(UTC+8)为 D 日统一定版。
  // 所以到了 D+2,该日就**应该**是 frozen;仍是 false = 对方那个任务没跑成。
  // 为什么必须单独亮出来:未定版的单只是**中间态**,拿它比出来的「相符」是暂时的 ——
  // 而报表上它和真正的「已定版且相符」长得一模一样(都是绿色)。
  // 靠每小时重拉能自愈,但**运营此刻看到的那个绿灯是假的**,签了字就晚了;
  // 若对方任务一直坏着,该日会带着这个假绿灯滑出 7 天回看窗口,从此零信号。
  const overdue = overdueUnfrozen(daily, new Date());
  const health = await providerHealthView();
  const attention = settlementAttention({ staleDays, overdueUnfrozen: overdue, daily, monthly }, new Date());
  return { daily, monthly, lastPulledAt: lastPulled, staleDays, overdueUnfrozen: overdue, health, attention };
}

/** 已过 `D+2`(对方定版时点)却仍未冻结的日子。纯函数,便于边界单测。 */
export function overdueUnfrozen(
  rows: { settleDate: string; frozen: boolean; pulledAt: Date | null }[],
  now: Date,
): string[] {
  // 对方承诺 D 在 D+2 00:05(UTC+8)定版 —— 「+2」是**这一家的**承诺,所以是入参;
  // 写死在通用层的话,承诺 D+1 定版的下一家会晚一天才被催,而那天正是该催它的那天。
  return overdueUnfrozenDays(CG_CAL, rows, now, CG_FREEZE_GRACE_DAYS);
}

// ══════════════════════════════════════════════════════════════════════════
// 分租户成本分摊(PRD 2026-08-06-provider-tenant-share)
//
// 回答的问题:**这个月付给游戏方的这笔钱,该由哪个租户分摊多少。**
//
// ⚠️ 这是**成本侧**,不是收入侧:
//   • 本表 = 平台**为各租户付给游戏方**多少(进价)
//   • `platformReports.monthlySettlement` = 平台**向租户收**多少(计费地基,账本口径)
//   两者是两笔账,口径也不同(账本 vs 三方交易表 · UTC 月 vs UTC+8 日界 · 全部游戏 vs 只 cryptogame)。
//   **绝不合并计算**,界面上也必须把这句话写出来 —— 否则运营拿两个「租户 GGR」一比必然对不上,
//   而两个都对。
// ══════════════════════════════════════════════════════════════════════════

export interface TenantAllocRow {
  tenantId: string;
  /** **当时的**名字(取自日单里的快照,不是当前名)。 */
  name: string;
  slug: string;
  ggrCents: bigint;
  /** 分摊额 = Σ_日(当日该租户 GGR × 当日费率) + Σ(该租户超窗回滚的应付影响)。**可为负**。 */
  allocCents: bigint;
}

export interface TenantAllocResult {
  period: string;
  tenants: TenantAllocRow[];
  /** 各租户分摊额之和。 */
  allocSumCents: bigint;
  /** 月账单我方应付合计。null = 不足以复算(覆盖不全/缺费率)。 */
  periodTotalPayableCents: bigint | null;
  /**
   * 舍入差 = 总额 − Σ各租户 − 缺口日成本。**显式列示,绝不摊给某个租户凑平**:
   * 每个租户的数字都要能被独立复算出来;塞给谁都会让他的数带一个说不清来源的尾数。
   *
   * ⚠️ **必须先扣掉 `gapCostCents` 再叫「舍入差」**(2026-08-06 实机撞到):
   * 缺口日的 GGR 进了月账单总额、却拆不到任何租户,残差里天然含着它 ——
   * 直接把 `总额 − Σ各租户` 标成「舍入差」,一个几百美元的窟窿就顶着
   * 「可以忽略」四个字挂在表尾。实测缺口日 GGR $5,000 时,这一行显示 $750.00。
   * 缺口日缺费率(成本算不出来)时,这里一律 null —— 拆不开就不许叫舍入差。
   */
  roundingDiffCents: bigint | null;
  /**
   * 缺口日的成本合计 = Σ(缺口日 GGR × 当日费率)。它在月账单总额里,但不属于任何租户。
   * null = 某个缺口日连费率都没有,算不出来(此时 `roundingDiffCents` 也为 null)。
   */
  gapCostCents: bigint | null;
  /** 用了哪几天的哪几个费率 —— 复算的依据,进快照。 */
  ratesUsed: { settleDate: string; revShareBp: number }[];
  /**
   * **拆不到租户的日子**(`byTenant` 为 null = 本功能上线前存档的日单)。
   * 它们的 GGR **不进上面任何一项**,单独列出来。
   * **绝不当 0 混进舍入差** —— 那会让一个几百美元的窟窿伪装成几分钱的舍入差,
   * 而舍入差那一行正是运营被教育「可以忽略」的地方。
   */
  gapDays: { settleDate: string; oursGgrCents: bigint; costCents: bigint | null }[];
  /** 算不出总额时的原因(直接给运营看,不让人猜)。 */
  insufficientReason?: string;
}

/**
 * 某月的分租户成本分摊。
 *
 * ── 口径(与月账单逐项对齐)────────────────────────────────────────────────
 *   租户 T 分摊 = Σ_日(当日 T 的 GGR × **当日**费率) + Σ(T 的超窗回滚应付影响)
 *
 * 费率**按日取**(不同日可能不同),所以必须逐日逐租户算完再求和 ——
 * 不能先把租户的 GGR 加总再乘一个率。
 *
 * ── ⚠️ 双重计数的口子(PRD v4 专门堵的)────────────────────────────────────
 * 同一笔超窗回滚**在两处都有租户维度**:日汇总 `byTenant` 里的 `lateRollbackCents` 桶,
 * 和 `lateRollbacksForPeriod` 的清单。上式第二项**只从清单来**,
 * **绝不能再加日汇总那个桶**,否则金额直接翻倍。
 * 日汇总那个桶的唯一用途是**展示与核对**(让人看到"这天有多少超窗回滚、属于谁")。
 */
/** `computeTenantAlloc` 的输入:一天的分租户数据 + 当日费率。 */
export interface AllocDayInput {
  settleDate: string;
  oursGgrCents: bigint;
  revShareBp: number | null;
  pulled: boolean;
  /** null = 该日在本功能上线前存档,**拆不到租户**(缺口,见 §3.7)。 */
  tenants: TenantDayRow[] | null;
}

/**
 * **月度分摊的计算(纯函数,无 IO)。**
 *
 * 抽出来的理由与 `bucketDayRows` 相同:这是钱的口径,必须能喂数据直接跑断言 ——
 * 而 `tenantAllocForPeriod` 要查三张表,单测碰不到。
 *
 * ⚠️ **超窗回滚只从 `lateRollbacks` 来**(PRD v4 专门堵的双重计数口子):
 * 同一笔回滚在日汇总的 `lateRollbackCents` 桶里也有租户维度,**绝不能再加一遍**,
 * 否则金额直接翻倍。那个桶只用于展示与核对。
 */
export function computeTenantAlloc(
  period: string,
  days: AllocDayInput[],
  lateRollbacks: Pick<LateRollbackItem, 'tenantId' | 'payableImpactCents'>[],
  recompute: Pick<OurRecompute, 'payableCents' | 'insufficientReason'>,
): TenantAllocResult {
  const acc = new Map<string, { name: string; slug: string; ggr: bigint; alloc: bigint }>();
  const bump = (r: { tenantId: string; name: string; slug: string }) => {
    let v = acc.get(r.tenantId);
    if (!v) { v = { name: r.name, slug: r.slug, ggr: 0n, alloc: 0n }; acc.set(r.tenantId, v); }
    v.name = r.name; v.slug = r.slug; // 取最后见到的那份(日期升序 → 当月最新快照)
    return v;
  };

  const ratesUsed: { settleDate: string; revShareBp: number }[] = [];
  const gapDays: { settleDate: string; oursGgrCents: bigint; costCents: bigint | null }[] = [];
  // 缺口日的成本合计。它在月账单总额里、却拆不到任何租户 —— **必须从残差里先扣掉**,
  // 否则表尾那行「舍入差」会把窟窿裹进去(见 `roundingDiffCents` 的注释)。
  let gapCost: bigint | null = 0n;

  for (const d of days) {
    // 缺口:拆不到租户。**单列,绝不当 0 混进舍入差**(那会让窟窿伪装成几分钱)。
    if (d.tenants === null) {
      if (d.pulled) {
        const cost = d.revShareBp == null ? null : mulBpHalfUp(d.oursGgrCents, d.revShareBp);
        gapDays.push({ settleDate: d.settleDate, oursGgrCents: d.oursGgrCents, costCents: cost });
        if (cost === null) gapCost = null;
        else if (gapCost !== null) gapCost += cost;
      }
      continue;
    }
    if (d.revShareBp != null) ratesUsed.push({ settleDate: d.settleDate, revShareBp: d.revShareBp });
    for (const t of d.tenants) {
      const v = bump(t);
      const ggr = BigInt(t.ggrCents);
      v.ggr += ggr;
      // 缺费率的日子:GGR 照常累计(要看),但分摊额算不出来 —— 不用默认率补(PRD §0.1③)。
      if (d.revShareBp != null) v.alloc += mulBpHalfUp(ggr, d.revShareBp);
    }
  }

  for (const it of lateRollbacks) {
    if (it.payableImpactCents == null) continue;
    const v = acc.get(it.tenantId) ?? bump({ tenantId: it.tenantId, name: it.tenantId, slug: it.tenantId });
    v.alloc += it.payableImpactCents;
  }

  const tenants: TenantAllocRow[] = [...acc.entries()]
    .map(([tenantId, v]) => ({ tenantId, name: v.name, slug: v.slug, ggrCents: v.ggr, allocCents: v.alloc }))
    .sort((a, b) => (b.ggrCents > a.ggrCents ? 1 : b.ggrCents < a.ggrCents ? -1 : 0));
  const allocSum = tenants.reduce((s, t) => s + t.allocCents, 0n);

  return {
    period, tenants, allocSumCents: allocSum,
    periodTotalPayableCents: recompute.payableCents,
    roundingDiffCents:
      recompute.payableCents === null || gapCost === null
        ? null
        : recompute.payableCents - allocSum - gapCost,
    gapCostCents: gapCost,
    ratesUsed, gapDays,
    ...(recompute.insufficientReason ? { insufficientReason: recompute.insufficientReason } : {}),
  };
}

/** `isTampered` 的比对面。**改这个类型就是改「什么算动手脚」** —— 加字段要连守卫一起加。 */
export interface FrozenCols {
  version: number;
  frozen: boolean;
  statementId: string | null;
  generatedAt: Date | null;
  revShareBp: number | null;
  theirGgrCents: bigint;
  theirTurnoverCents: bigint;
  theirPayoutCents: bigint;
  providerShareCents: bigint;
}

/**
 * **冻结恒定性判定(纯函数,无 IO)**:对方是不是改了一份已冻结的过去日单?
 *
 * 只有「**同一个版本号**、而内容变了」才算违约 —— 拉到更高版本是对方的正常修正版。
 *
 * ⚠️ 「内容」**必须含费率**(2026-08-07 盘点查出的缺口):原来只比四个金额,
 * 对方把 15% 改成 18% 而金额不动就判「没违约」,然后存档费率被静默覆盖、
 * 差异标志还是绿的。费率是月度复算的乘数 —— 改它等于改我方对这个月应付多少的判断。
 * 另外三个(冻结标志/单号/出单时刻)是「这是同一份单」的身份证明,同理。
 *
 * 抽成纯函数的理由见纪律 ②ˣ:判定口径留在取数流程里就只能 grep 源码,
 * 而 grep 证明不了它此刻比的是哪几个字段。
 */
export function isTampered(existing: FrozenCols | null | undefined, incoming: FrozenCols): boolean {
  if (!existing || !existing.frozen) return false;
  if (existing.version !== incoming.version) return false;
  return existing.theirGgrCents !== incoming.theirGgrCents
    || existing.theirTurnoverCents !== incoming.theirTurnoverCents
    || existing.theirPayoutCents !== incoming.theirPayoutCents
    || existing.providerShareCents !== incoming.providerShareCents
    || existing.revShareBp !== incoming.revShareBp
    || existing.frozen !== incoming.frozen
    || existing.statementId !== incoming.statementId
    || (existing.generatedAt?.getTime() ?? null) !== (incoming.generatedAt?.getTime() ?? null);
}

/** 某月的分租户成本分摊(取数 + 调纯函数)。口径与判据见 `computeTenantAlloc`。 */
export async function tenantAllocForPeriod(period: string): Promise<TenantAllocResult> {
  const rows = await prisma.providerDailyStatement.findMany({
    where: { provider: CRYPTOGAME_PROVIDER, settleDate: { startsWith: period } },
    select: { settleDate: true, oursGgrCents: true, revShareBp: true, pulledAt: true, byTenant: true },
    orderBy: { settleDate: 'asc' },
  });
  const days: AllocDayInput[] = rows.map((d) => {
    const bt = d.byTenant as unknown as { tenants?: TenantDayRow[] } | null;
    return {
      settleDate: d.settleDate,
      oursGgrCents: d.oursGgrCents,
      revShareBp: d.revShareBp,
      pulled: d.pulledAt !== null,
      tenants: bt && Array.isArray(bt.tenants) ? bt.tenants : null,
    };
  });
  return computeTenantAlloc(period, days, await lateRollbacksForPeriod(period), await recomputeMonth(period));
}

/** 月单状态标记(结算层唯一的写操作)。状态**只能前进**;审计留痕由调用方(路由)写。 */
/**
 * 冻结快照的形状(PRD §3.4 定死)。**它是凭据 —— 里面存了什么决定了以后能证明什么**,
 * 所以不许即兴发挥:`ratesUsed` 是复算的依据,`gapDays` 是「哪几天拆不到租户」的留痕。
 */
function snapshotOf(a: TenantAllocResult) {
  return {
    computedAt: new Date().toISOString(),
    period: a.period,
    allocSumCents: a.allocSumCents.toString(),
    periodTotalPayableCents: a.periodTotalPayableCents?.toString() ?? null,
    roundingDiffCents: a.roundingDiffCents?.toString() ?? null,
    gapCostCents: a.gapCostCents?.toString() ?? null,
    tenants: a.tenants.map((t) => ({
      tenantId: t.tenantId, name: t.name, slug: t.slug,
      ggrCents: t.ggrCents.toString(), allocCents: t.allocCents.toString(),
    })),
    ratesUsed: a.ratesUsed,
    gapDays: a.gapDays.map((g) => ({
      settleDate: g.settleDate,
      oursGgrCents: g.oursGgrCents.toString(),
      costCents: g.costCents?.toString() ?? null,
    })),
  };
}

/** `snapshotOf` 的**逆运算**(纯函数,无 IO)。认不出来就返回 null —— 绝不半懂半猜地还原凭据。 */
export function allocFromSnapshot(raw: unknown): (TenantAllocResult & { frozenAt: string }) | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const big = (v: unknown): bigint | null => (typeof v === 'string' && /^-?\d+$/.test(v) ? BigInt(v) : null);
  const tenants = Array.isArray(r.tenants) ? r.tenants : null;
  if (!tenants || typeof r.period !== 'string' || typeof r.computedAt !== 'string') return null;
  const rows: TenantAllocRow[] = [];
  for (const t of tenants as Record<string, unknown>[]) {
    const ggr = big(t.ggrCents); const alloc = big(t.allocCents);
    if (ggr === null || alloc === null || typeof t.tenantId !== 'string') return null;
    rows.push({ tenantId: t.tenantId, name: String(t.name ?? t.tenantId), slug: String(t.slug ?? t.tenantId), ggrCents: ggr, allocCents: alloc });
  }
  // 合计:老快照没存这一项时**由各租户求和补出来**,而不是给 0 —— 给 0 会让表尾凭空对不平。
  const sum = big(r.allocSumCents) ?? rows.reduce((a, t) => a + t.allocCents, 0n);
  return {
    period: r.period,
    tenants: rows,
    allocSumCents: sum,
    periodTotalPayableCents: big(r.periodTotalPayableCents),
    roundingDiffCents: big(r.roundingDiffCents),
    gapCostCents: big(r.gapCostCents),
    ratesUsed: Array.isArray(r.ratesUsed) ? (r.ratesUsed as TenantAllocResult['ratesUsed']) : [],
    gapDays: (Array.isArray(r.gapDays) ? r.gapDays : []).map((g) => {
      const o = g as Record<string, unknown>;
      return { settleDate: String(o.settleDate), oursGgrCents: big(o.oursGgrCents) ?? 0n, costCents: big(o.costCents) };
    }),
    frozenAt: r.computedAt,
  };
}

/**
 * **页面/导出唯一该调的入口**:已签核的月份读冻结快照,草稿月才实时算。
 *
 * 为什么必须在服务层做这个分支、而不是留给路由:2026-08-07 盘点查出快照
 * **写了却没有任何读取方** —— schema 注释白纸黑字写着「此后页面读它」,
 * 而页面一直在实时重算,签过字的数仍会自己变。收进一个入口 + 一条守卫钉住,
 * 才不会下次又只写不读(纪律:配置入口与读它的代码同批交付)。
 */
export async function allocForPeriod(period: string): Promise<TenantAllocResult & { frozen: boolean; frozenAt?: string }> {
  const row = await prisma.providerSettlement.findUnique({
    where: { provider_period: { provider: CRYPTOGAME_PROVIDER, period } },
    select: { status: true, tenantAllocSnapshot: true },
  });
  if (row && row.status !== 'DRAFT') {
    const snap = allocFromSnapshot(row.tenantAllocSnapshot);
    if (snap) return { ...snap, frozen: true };
    // 已签核却没有可用快照(本功能上线前签的月份):**照实说「这是实时算的」**,
    // 不假装冻结过 —— 凭据的价值全在「它是不是真的定格了」。
  }
  return { ...(await tenantAllocForPeriod(period)), frozen: false };
}

/**
 * **人工处置一天的差异/违约**(2026-08-07)。落三个字段:谁核的、什么时候、备注。
 * 不改 `diffFlag` —— 差异是事实,「已核实」是对这个事实的处置,两者不能互相抹掉。
 */
export async function resolveDailyStatement(settleDate: string, by: string, note: string) {
  const row = await prisma.providerDailyStatement.findUnique({
    where: { provider_settleDate: { provider: CRYPTOGAME_PROVIDER, settleDate } },
    select: { id: true },
  });
  if (!row) throw new Error(`${settleDate} 尚无日单记录`);
  await prisma.providerDailyStatement.update({
    where: { id: row.id },
    data: { resolvedAt: new Date(), resolvedBy: by, resolveNote: note },
  });
  return { settleDate };
}

/**
 * **手动重拉某一天**(2026-08-07)。
 *
 * 为什么必须有:每小时的任务固定只回看 7 天。对方接口挂 8 天,那些日子会永远停在
 * 「没核对过」,而月度复算要求覆盖全月 —— 于是**那个月永远签不了核**,且没有任何手段补救。
 */
export async function repullDay(settleDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(settleDate)) throw new Error('日期格式应为 yyyy-MM-dd');
  return pullAndReconcileDay(settleDate);
}

/** 争议标志的合法流转。**RESOLVED 之后不回 NONE** —— 「曾有争议」是要留下的事实。 */
export function disputeTransitionOk(from: string, to: string): boolean {
  if (to === 'NONE') return false; // 只进不退:清除争议要用 RESOLVED,不是抹掉
  if (from === to) return false;
  return ['OPEN', 'HOLD', 'RESOLVED'].includes(to);
}

/** 设置月单的争议标志(旁挂,不动 status)。原因必填 —— 事后追责只能问它。 */
export async function setSettlementDispute(period: string, to: 'OPEN' | 'HOLD' | 'RESOLVED', reason: string, by: string) {
  const row = await prisma.providerSettlement.findUnique({
    where: { provider_period: { provider: CRYPTOGAME_PROVIDER, period } },
    select: { id: true, disputeState: true },
  });
  if (!row) throw new Error('该月结算单尚未拉取');
  if (!disputeTransitionOk(row.disputeState, to)) {
    throw new Error(`争议标志不能从 ${row.disputeState} 改为 ${to}`);
  }
  await prisma.providerSettlement.update({
    where: { id: row.id },
    data: {
      disputeState: to, disputeReason: reason, disputeBy: by,
      ...(to === 'RESOLVED' ? { disputeResolvedAt: new Date() } : { disputeAt: new Date() }),
    },
  });
  return { period, from: row.disputeState, to };
}

/**
 * **待办计数(纯函数,无 IO)** —— 菜单角标读它。
 *
 * 为什么要有角标:这一页的所有信号(拉取滞后 / 对方超期未定版 / 冻结违约 / 草稿挂太久)
 * 全都只画在页面顶部,而**没有人有理由主动打开这一页**。
 * 审批待办那一处的注释早就写着「没有角标的待办列表等于没有待办」,这里是同一个道理。
 */
export function settlementAttention(o: {
  staleDays: number | null;
  overdueUnfrozen: string[];
  daily: { diffFlag: string; tamperCount: number; resolvedAt: Date | null }[];
  monthly: { status: string; confirmedAt: Date | null; disputeState: string }[];
}, now: Date): number {
  let n = 0;
  if ((o.staleDays ?? 0) >= 2) n += 1;                       // 拉取中断
  n += o.overdueUnfrozen.length;                             // 对方该定版没定版
  // 未处置的违约/差异:处置过的不再计数,否则角标永远亮着、整页又没人看了
  n += o.daily.filter((d) => (d.diffFlag === 'UNRESOLVABLE' || d.tamperCount > 0) && !d.resolvedAt).length;
  // 已签核但挂了超过 15 天还没付款(账期靠人记,不提醒就会忘)
  n += o.monthly.filter((m) => m.status === 'CONFIRMED' && m.confirmedAt
    && now.getTime() - m.confirmedAt.getTime() > 15 * 86_400_000).length;
  n += o.monthly.filter((m) => m.disputeState === 'OPEN' || m.disputeState === 'HOLD').length;
  return n;
}

export async function markSettlementStatus(
  period: string,
  next: 'CONFIRMED' | 'PAID',
  voucherRef?: string,
  extra?: { paidAmountCents?: bigint; confirmNote?: string },
): Promise<{ from: string; to: string; gapDays: number; tenantCount: number }> {
  const row = await prisma.providerSettlement.findUnique({
    where: { provider_period: { provider: CRYPTOGAME_PROVIDER, period } },
  });
  if (!row) throw new Error('该月结算单尚未拉取,无法标记');
  // ── **未定版不许签核**(对方 v1.4 §8.6,2026-07-30 接入)──────────────────────
  // 对方月单在定版前(`DRAFT`)**每次请求都实时重算、不落库** —— 签一个还会变的数;
  // 而我方一旦标记非 DRAFT 就不再拉取(见 `pullMonthlySettlement` 开头),
  // 等于**把一个中间态永久定格成签核结论**。对方定版时点:次月 2 日 00:05(UTC+8)。
  if (!row.theirFrozen) {
    throw new Error(
      `游戏方尚未对 ${period} 出具定版账单(当前 ${row.theirStatus ?? '未知'}),不能签核。`
      + '对方于次月 2 日 00:05(UTC+8)定版,定版前的数字每次查询都可能变化。',
    );
  }
  // ── **我方算不出应付额时不许签核**(2026-08-06 成本分摊批)──────────────────
  // 与上面那道闸**完全同构**:签一个算不出来的数,和签一个还会变的数一样糟。
  // 缺这道闸时可能出现:对方定版了 → 允许签核 → 我方是 null → **冻结一个空快照**。
  // 只拦 DRAFT→CONFIRMED 那一步;PAID 是执行动作,此时应付额早已定。
  let alloc: TenantAllocResult | null = null;
  if (next === 'CONFIRMED') {
    alloc = await tenantAllocForPeriod(period);
    if (alloc.periodTotalPayableCents === null) {
      throw new Error(
        `我方尚未复算出 ${period} 的应付额,不能签核:${alloc.insufficientReason ?? '原因未知'}。`
        + '补齐缺失的日单/费率后会自动重算。',
      );
    }
  }

  // ── **暂缓付款挡住「标记已打款」**(2026-08-07 用户拍板的争议标志)────────────
  // 争议本身是旁挂标志、不进状态机;但 HOLD 这一档必须有牙齿,否则它就只是个装饰。
  // 只挡 PAID:签核(核对完毕)与付不付款是两件事,有争议照样可以先把账核清楚。
  if (next === 'PAID' && row.disputeState === 'HOLD') {
    throw new Error(`${period} 已被标记「暂缓付款」(${row.disputeReason ?? '未填原因'}),要打款请先解除暂缓。`);
  }

  const order = { DRAFT: 0, CONFIRMED: 1, PAID: 2 } as const;
  if (order[next] <= order[row.status]) {
    // 只能前进 —— 结算凭据不许被回退抹掉
    throw new Error(`状态只能前进:当前 ${row.status},不能改为 ${next}`);
  }
  await prisma.providerSettlement.update({
    where: { id: row.id },
    data: {
      status: next,
      voucherRef: voucherRef ?? row.voucherRef,
      ...(next === 'CONFIRMED'
        ? { confirmedAt: new Date(), tenantAllocSnapshot: snapshotOf(alloc!), confirmNote: extra?.confirmNote ?? row.confirmNote }
        : {}),
      // **实付金额单独存,绝不假设「实付 = 应付」** —— 汇款手续费、汇率、少付多付都要能记。
      ...(next === 'PAID' ? { paidAt: new Date(), paidAmountCents: extra?.paidAmountCents ?? null } : {}),
    },
  });
  // 返回缺口天数给调用方(路由)写进审计 —— 签核是签字动作,事后要能证明「签的就是这一份」。
  return { from: row.status, to: next, gapDays: alloc?.gapDays.length ?? 0, tenantCount: alloc?.tenants.length ?? 0 };
}
