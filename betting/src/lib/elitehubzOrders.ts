import 'server-only';
import { prisma } from './prisma';
import { ELITEHUBZ_PROVIDER } from './providerGames';
import { ehToCents } from '@/integrations/elitehubz/spec';
import { ehFetchBetData, ehDateKeyUtc, type EhBetRound, type BetdataBase } from '@/integrations/elitehubz/betdata';
import { orderRetentionDays } from './cryptogameOrders';
import { runEhReconcile, type EhReconcileSummary } from './elitehubzReconcile';
import { pullPlan } from './providerPullCursorSpec';
import { parseEhDate } from './elitehubzBetdataSpec';

// EliteHubz **第二份账**:每天把对方的注单拉回来落库并冻结(T12,PRD §3.7 B1)。
//
// ── 为什么要有它 ────────────────────────────────────────────────────────────
// 在此之前 EliteHubz **只有我方一份账**:对方多扣一笔、漏派一笔,我方账面全平、零信号 ——
// 盘点附录把这一条明写为资损口。cryptogame 早就有这条链(`cryptogameOrders.ts`),这家一行没有。
// 本文件只管**把数据拉回来并冻结**;逐笔勾对是 T13,日汇总与结算页是 T14。
//
// ── 红线:本表不进任何发放判定(与 cryptogame 同)────────────────────────────
// 落了 betAmount / payout,但发放、返水、打码、风控闸一律不许读它 —— 它是每天批量事后
// 拉回的**对方账**,与我方实时账本不在同一条一致性链路上。拿它发钱 = 把对方的批处理延迟
// 变成我方的资损面。
//
// ── 「拉到即冻结」的边界(本单替产品做的一个判断,写在这里让下一个人能反驳)────────
// 冻结的语义是**发现对方改了已经结清的历史**。所以只有**终态局**(Complete / Cancel)才冻结:
// 已冻结的局再拉到不同金额 → **不覆盖** + `tamperCount`。
// **非终态局(Ongoing,以及认不出的状态)落库但不冻结**,后续拉到新值就更新。
// 两头都不能省:
//  · 若把 Ongoing 也冻结 —— 拉前一日时对方还没结的局是常态,它一结束就变成一条
//    「对方篡改」的假警报,而一页里有一行永远亮着的警报,整页就没人看了;
//  · 若干脆不落 Ongoing —— 这一天只拉一次,那些局**永远进不了第二份账**,
//    T13 的勾对会把它们报成「我方有对方没有」,同样是假警报,而且是静默缺数据。
// 认不出的状态一律归**非终态**(可更新),这是 fail-safe 的方向:宁可晚一点冻结,
// 也不要给一个我方不认识的状态盖上「历史已定」的章。

/** 对方 `Status` 里我方认得的**终态**(小写比对)。其余一律当非终态,可被后续拉取更新。 */
const TERMINAL_STATUS = new Set(['complete', 'cancel', 'cancelled', 'canceled']);

export function isTerminalStatus(status: string | null | undefined): boolean {
  return TERMINAL_STATUS.has((status ?? '').trim().toLowerCase());
}

/** 对方 Type 表里的「下注」(与无缝钱包 `ehDeduct` 同一张表:1 = Bet)。 */
const BET_TYPE = 1;

/** 映射之后、落库之前的一局。金额已是 USD 分(BigInt)。 */
export interface MappedEhRound {
  orderId: string;
  roundRef: string;
  playerCode: string | null;
  gameCode: string;
  /** 局内首笔 Bet 的 `TransactionId`;一笔带交易号的都没有时是空串(计入 `missingBetTxn`)。 */
  betTxnId: string;
  winTxnId: string | null;
  /** 对方 `Status` 原样透传(不猜含义、不做映射)。 */
  result: string | null;
  terminal: boolean;
  betAmount: bigint;
  /** `Win + JackpotWin`。 */
  payout: bigint;
  /** 促销赠额,**不并进 payout**(见 `EhRoundMapping.giftCents` 的说明)。 */
  giftCents: bigint;
  betTime: Date | null;
  settleTime: Date | null;
  /** P-10 尾差合计(万分位)。四位小数折分时的舍入残差,非零要能被看见。 */
  residualTenThousandths: number;
}

export interface EhRoundMapping {
  rounds: MappedEhRound[];
  /** 缺 `GameRoundId`、或金额认不出 —— **不落行**,计数(静默丢弃是最坏形态)。 */
  malformed: number;
  /** 局内一笔带交易号的交易都没有 —— 仍落行(局级金额才是第二份账的主体),但 `betTxnId` 是空串。 */
  missingBetTxn: number;
  /**
   * 促销赠额合计(分)。**没有落库的地方**:`ProviderBetOrder` 没有 metadata 列,
   * 而本单不许改 schema。所以 `Gift` 与逐笔 `Transactions` 只在这里汇总进 summary,
   * 单局的赠额与逐笔明细**这一批不留档**(取舍写在 CHANGELOG,T13/T14 要用时再补列)。
   */
  giftCents: bigint;
  /**
   * `Date` / `SettleDate` **有值但认不出**的局数(T02 · D-259 K-07)。两种格式(ISO / 日月年 12 小时制)
   * 都不是时计入。这一局照旧按能认出的那个字段归日,两个都认不出就按 malformed 丢弃 ——
   * 但无论哪种都会出现在这里,**进黄灯**,不静默。
   */
  unparsedDates: number;
}

const trimOrNull = (v: unknown): string | null => {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
};

/**
 * 对方日期 → `Date`。**只走 `parseEhDate`**(T02 · D-259 K-07):原来这里是 `new Date(String(v))`,
 * 而对方返回的是 `22/8/2025 4:24:55 PM +00:00` —— 日 > 12 解析失败整局被丢,`5/8/2025` 月日对调。
 */
const toDate = (v: unknown): Date | null => parseEhDate(v);
/** 有值(非空)但认不出。 */
const unparsed = (v: unknown): boolean => v != null && String(v).trim() !== '' && parseEhDate(v) === null;

/**
 * 对方金额 → 分。**只走 `ehToCents`**(四位小数、四舍五入、超四位拒绝),
 * 金额路径上不许出现 `Number(` / `parseFloat`(金额铁律:BigInt 最小单位,禁浮点)。
 * 缺席 = `0n`(局级 `Win` / `JackpotWin` / `Gift` 对方不给时就是没有);认不出 = `null`,
 * 由调用方计入 malformed —— **不返回 0n**:0 是合法金额,把「认不出」写成 0 是静默失真。
 */
function amountCents(v: unknown): { cents: bigint; residual: number } | null {
  if (v == null || v === '') return { cents: 0n, residual: 0 };
  try {
    const r = ehToCents(String(v).trim());
    return { cents: r.cents, residual: r.residualTenThousandths };
  } catch {
    return null;
  }
}

/**
 * 对方 Bet Data 的一页数据 → 我方注单行(**纯函数,无 IO**,单测直接喂对方的响应形状)。
 *
 * 口径:
 * - **一条 = 一局**(对方 Bet Data 的粒度就是局),`orderId = roundRef = GameRoundId`;
 * - `betTxnId` 取**局内首笔 Bet(Type=1)的 `TransactionId`**;对方没给 `Type` 时退回用
 *   第一笔有交易号的交易 —— 那一层字段我方手上只有名字、没有样例,写死 Type 会让整批落空;
 * - `payout = Win + JackpotWin`;`Gift`(促销赠额)**不并进 payout**,并进去会让「对方派了多少」
 *   与我方账本的派彩流水对不上,而对不上的原因看不出来;
 * - `betTime` 取局 `Date`,`settleTime` / 归日取对方 `SettleDate`(P-11:GMT+0 + 对方 SettleDate);
 * - `result` 原样透传对方 `Status`,不做映射。
 */
export function mapEhRounds(items: EhBetRound[]): EhRoundMapping {
  const out: EhRoundMapping = { rounds: [], malformed: 0, missingBetTxn: 0, giftCents: 0n, unparsedDates: 0 };
  for (const r of items) {
    const roundId = trimOrNull(r.GameRoundId);
    if (!roundId) { out.malformed++; continue; }
    if (unparsed(r.Date) || unparsed(r.SettleDate)) out.unparsedDates++;

    const bet = amountCents(r.Bet);
    const win = amountCents(r.Win);
    const jackpot = amountCents(r.JackpotWin);
    const gift = amountCents(r.Gift);
    if (!bet || !win || !jackpot || !gift) { out.malformed++; continue; }

    const txns = Array.isArray(r.Transactions) ? r.Transactions : [];
    const withId = txns.filter((t) => trimOrNull(t.TransactionId));
    const betTxn = withId.find((t) => Number.parseInt(String(t.Type ?? ''), 10) === BET_TYPE) ?? withId[0] ?? null;
    if (!betTxn) out.missingBetTxn++;

    out.giftCents += gift.cents;
    out.rounds.push({
      orderId: roundId,
      roundRef: roundId,
      playerCode: trimOrNull(r.PlayerCode),
      gameCode: trimOrNull(r.GameCode) ?? '',
      betTxnId: betTxn ? (trimOrNull(betTxn.TransactionId) ?? '') : '',
      winTxnId: null,
      result: trimOrNull(r.Status),
      terminal: isTerminalStatus(r.Status),
      betAmount: bet.cents,
      payout: win.cents + jackpot.cents,
      giftCents: gift.cents,
      betTime: toDate(r.Date) ?? toDate(r.SettleDate),
      settleTime: toDate(r.SettleDate),
      residualTenThousandths: bet.residual + win.residual + jackpot.residual + gift.residual,
    });
  }
  return out;
}

/** 归日:**GMT+0 自然日**(P-11)。对方 `SettleDate` 没给时退回用局时间,并计入 `dayFallback`。 */
export function ehSettleDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export interface EhOrderIngestSummary {
  /** 对方返回的局数 */
  fetched: number;
  /** 翻了几页 */
  pages: number;
  /** 新落库的局数 */
  stored: number;
  /** 非终态局被后续一轮更新的局数(不是篡改,见文件头) */
  updated: number;
  /**
   * `PlayerCode` 认不出我方玩家、被丢弃的局数。**必须出现在 summary 里** ——
   * 静默丢弃是最坏形态。非零 = 对方账上有一批我方认不出主人的局,要人去查。
   */
  unknownPlayer: number;
  /** 缺 `GameRoundId` / 金额认不出而丢弃的局数 */
  malformed: number;
  /** 局内一笔带交易号的都没有(仍落行,但连不回我方流水) */
  missingBetTxn: number;
  /** **已冻结的局再拉到不同金额** —— 不覆盖,只计数。非零 = 对方改了已结清的历史 */
  tamperCount: number;
  /** 非终态(Ongoing / 认不出的状态)局数 —— 落库但不冻结,下一轮可更新。**正常值可以非零** */
  nonTerminal: number;
  /** 对方没给 `SettleDate`、归日退回用局时间的局数 */
  dayFallback: number;
  /** `Date` / `SettleDate` 有值但两种格式都认不出的局数(K-07)。**> 0 亮黄**,见 `cronDegraded` */
  unparsedDates: number;
  /** P-10 尾差合计(万分位)。四位小数折分的残差,非零要能被看见 */
  residualTenThousandths: number;
  /** 促销赠额合计(分)。本批没有落库的列,只进 summary(见 `EhRoundMapping.giftCents`) */
  giftCents: string;
  /** 这次用的基地址与它来自哪个字段 —— 排「拉不到」时的第一件事 */
  base: { url: string; field: BetdataBase['field'] };
  window: { from: string; to: string };
}

function emptySummary(from: string, to: string, base: BetdataBase): EhOrderIngestSummary {
  return {
    fetched: 0, pages: 0, stored: 0, updated: 0, unknownPlayer: 0, malformed: 0, missingBetTxn: 0,
    tamperCount: 0, nonTerminal: 0, dayFallback: 0, unparsedDates: 0, residualTenThousandths: 0, giftCents: '0',
    base: { url: base.url, field: base.field }, window: { from, to },
  };
}

/**
 * 「这些局我方已经落过没有」—— 冻结判定要拿库里那一行的**旧金额**做比对,所以必须先读。
 *
 * **按对方注单号查,不带租户条件**:注单号是供应商侧的全局键,对方一次返回的一天里混着
 * 全部租户的局;先按租户切就查不到该查的行。这是跨租户全局任务,已登记 `crossTenantSweeps.ts`。
 * 抽成具名函数是为了让那条登记指得住 —— 埋在 `ingestEhOrders` 里的话,守卫会把它归到
 * 上一行那个临时变量名下,而变量改个名登记就静默失效。
 */
async function existingEhOrders(orderIds: string[]) {
  return prisma.providerBetOrder.findMany({
    where: { provider: ELITEHUBZ_PROVIDER, orderId: { in: orderIds } },
    select: { id: true, orderId: true, betAmount: true, payout: true, result: true },
  });
}

/**
 * 拉一个 GMT+0 日期区间(含首尾)的注单并落库。
 *
 * 幂等 + 冻结的实现:
 * - 新局 → 插入;
 * - 已存在且**库里那行是终态** → 金额相同就什么都不做(幂等),金额不同就**不覆盖**、`tamperCount++`;
 * - 已存在但库里那行是**非终态** → 用新值更新(局结束了,不是篡改),`updated++`。
 *
 * 逐行 upsert 而不是 `createMany({skipDuplicates})`:后者拿不到「已存在的那行是什么」,
 * 而冻结判定恰恰需要它。一天的局数量级与 cryptogame 同阶,逐行可接受。
 */
export async function ingestEhOrders(startDate: string, endDate: string): Promise<EhOrderIngestSummary> {
  const fetched = await ehFetchBetData(startDate, endDate);
  const summary = emptySummary(startDate, endDate, fetched.base);
  summary.pages = fetched.pages;

  const mapped = mapEhRounds(fetched.rounds);
  summary.fetched = mapped.rounds.length + mapped.malformed;
  summary.malformed = mapped.malformed;
  summary.missingBetTxn = mapped.missingBetTxn;
  summary.unparsedDates = mapped.unparsedDates;
  summary.giftCents = mapped.giftCents.toString();
  for (const r of mapped.rounds) summary.residualTenThousandths += r.residualTenThousandths;
  if (!mapped.rounds.length) return summary;

  // 租户从玩家行反查 —— **不信对方传来的任何租户标识**(隔离铁律:作用域只信会话或我方自己的数据)。
  // 一次性取回,避免逐行查(一天可能几万局)。跨租户:这是全平台定时任务,已登记 crossTenantSweeps。
  const playerCodes = [...new Set(mapped.rounds.map((r) => r.playerCode).filter((v): v is string => !!v))];
  const users = await prisma.user.findMany({
    where: { id: { in: playerCodes } },
    select: { id: true, tenantId: true },
  });
  const tenantOf = new Map(users.map((u) => [u.id, u.tenantId]));

  const priorOf = new Map((await existingEhOrders(mapped.rounds.map((r) => r.orderId))).map((e) => [e.orderId, e]));
  /** 冻结违约按**那一局自己的归日**归属,不按拉取窗口的起点 —— 拉一个跨天区间时,
   *  全记在 startDate 上会让运营翻错的那一天。key = `yyyy-MM-dd`(GMT+0,P-11)。 */
  const tamperByDay = new Map<string, number>();

  for (const r of mapped.rounds) {
    const tenantId = r.playerCode ? tenantOf.get(r.playerCode) : undefined;
    if (!tenantId || !r.playerCode) { summary.unknownPlayer++; continue; }

    const settleBase = r.settleTime ?? r.betTime;
    if (!r.settleTime) summary.dayFallback++;
    if (!settleBase) { summary.malformed++; continue; }
    const settleDate = ehSettleDay(settleBase);
    if (!r.terminal) summary.nonTerminal++;

    const prior = priorOf.get(r.orderId);
    if (prior) {
      const sameAmount = prior.betAmount === r.betAmount && prior.payout === r.payout;
      if (isTerminalStatus(prior.result)) {
        // **冻结**:库里那行已是终态。金额一样 = 幂等重跑,什么都不做;
        // 金额不同 = 对方改了已结清的历史 → 不覆盖、计数(证据留在库里的那一行)。
        if (!sameAmount) {
          summary.tamperCount++;
          const key = ehDateKeyUtc(settleDate);
          tamperByDay.set(key, (tamperByDay.get(key) ?? 0) + 1);
        }
        continue;
      }
      // 库里那行还是非终态:这一轮拿到的是它的后续状态,更新它 —— 不是篡改。
      await prisma.providerBetOrder.update({
        where: { id: prior.id },
        data: {
          betAmount: r.betAmount, payout: r.payout, result: r.result,
          betTxnId: r.betTxnId, gameCode: r.gameCode,
          settleTime: r.settleTime, settleDate,
        },
      });
      summary.updated++;
      continue;
    }

    // 幂等锚 = `@@unique([provider, orderId])`。两个进程同时跑时后到的那个撞唯一约束,
    // 当成「别人已经落了同一条」处理 —— **不当失败**(与 cryptogame 的 skipDuplicates 同义)。
    try {
      await prisma.providerBetOrder.create({
        data: {
          provider: ELITEHUBZ_PROVIDER, tenantId, userId: r.playerCode,
          orderId: r.orderId, roundRef: r.roundRef, gameCode: r.gameCode,
          betTxnId: r.betTxnId, winTxnId: r.winTxnId,
          betType: null, betValue: null, result: r.result,
          betAmount: r.betAmount, payout: r.payout, odds: null,
          betTime: r.betTime ?? settleBase, settleTime: r.settleTime, settleDate,
        },
      });
      summary.stored++;
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
  }

  for (const [day, delta] of tamperByDay) await recordTamper(day, delta);
  return summary;
}

/**
 * 把这一轮发现的冻结违约累加进**那一局归属日**的 `ProviderDailyStatement.tamperCount`(PRD §3.7 B1)。
 *
 * **只写这一列**:日汇总(我方侧金额、`diffFlag`)是 T14 的事,那一轮会重算并填满这一行。
 * 先建一行只带 tamperCount 的骨架是有意的 —— 「这天被动过手脚」是必须留在页面上的事实,
 * 而它不该等到日汇总上线才开始记(schema 注释也写着:红旗自愈时绝不清零)。
 */
async function recordTamper(settleDate: string, delta: number): Promise<void> {
  await prisma.providerDailyStatement.upsert({
    where: { provider_settleDate: { provider: ELITEHUBZ_PROVIDER, settleDate } },
    create: { provider: ELITEHUBZ_PROVIDER, settleDate, tamperCount: delta },
    update: { tamperCount: { increment: delta } },
  });
}

/** 补拉游标在 `SystemState` 里的键(T02,盘点 #13)。导出给 E2E 做进门快照、出门放回。 */
export const EH_BETDATA_PULL_CURSOR_KEY = 'elitehubz:betdataPull:cursor';

export interface EhCatchUpSummary extends EhOrderIngestSummary {
  /** 本轮成功拉完的日子(GMT+0,升序)。 */
  days: string[];
  /**
   * 超过补拉窗口、本轮不再拉的天数与首尾。**> 0 亮黄**:这几天没有第二份账,也不会再被逐笔勾对
   * (勾对只回看 3 天)。近几天「未核对」照旧不黄(见 `cronDegraded` 那条判据)。
   */
  missedDayCount: number;
  missedFrom: string | null;
  missedTo: string | null;
}

function mergeEhSummaries(a: EhOrderIngestSummary, b: EhOrderIngestSummary): EhOrderIngestSummary {
  return {
    fetched: a.fetched + b.fetched, pages: a.pages + b.pages, stored: a.stored + b.stored, updated: a.updated + b.updated,
    unknownPlayer: a.unknownPlayer + b.unknownPlayer, malformed: a.malformed + b.malformed,
    missingBetTxn: a.missingBetTxn + b.missingBetTxn, tamperCount: a.tamperCount + b.tamperCount,
    nonTerminal: a.nonTerminal + b.nonTerminal, dayFallback: a.dayFallback + b.dayFallback,
    unparsedDates: a.unparsedDates + b.unparsedDates,
    residualTenThousandths: a.residualTenThousandths + b.residualTenThousandths,
    giftCents: (BigInt(a.giftCents) + BigInt(b.giftCents)).toString(),
    base: b.base, window: { from: a.window.from, to: b.window.to },
  };
}

/**
 * 定时任务的入口:**按游标补拉到昨天为止**(GMT+0 自然日,P-11;T02,盘点 #13)。
 *
 * 名字沿用 —— 它原来只拉前一日,常驻进程停两天再恢复,中间的日子永久缺第二份账。
 * 现在从「上次成功拉到的那一天」之后逐日拉到昨天,一轮最多补 7 天,更早的进 `missedDayCount` 亮黄;
 * 昨天总是重拉一次(与改造前行为一致,重跑靠唯一键 + 冻结判定幂等)。
 * **某一天拉挂了照旧抛出去**(红灯,判据写在 `runEhBetdataPull`);之前拉成的日子游标已推过。
 */
export async function ingestEhYesterday(now = new Date()): Promise<EhCatchUpSummary> {
  const yesterday = ehDateKeyUtc(new Date(now.getTime() - 86_400_000));
  const cursorRow = await prisma.systemState.findUnique({ where: { key: EH_BETDATA_PULL_CURSOR_KEY } });
  const plan = pullPlan(cursorRow?.value ?? null, yesterday);
  let agg: EhOrderIngestSummary | null = null;
  const days: string[] = [];
  for (const day of plan.days) {
    const one = await ingestEhOrders(day, day);
    agg = agg ? mergeEhSummaries(agg, one) : one;
    days.push(day);
    await prisma.systemState.upsert({
      where: { key: EH_BETDATA_PULL_CURSOR_KEY }, update: { value: day }, create: { key: EH_BETDATA_PULL_CURSOR_KEY, value: day },
    });
  }
  const base = agg as EhOrderIngestSummary; // plan.days 至少一天(昨天),走到这里 agg 必然有值
  return {
    ...base,
    window: { from: plan.days[0], to: plan.days[plan.days.length - 1] },
    days, missedDayCount: plan.missedDayCount, missedFrom: plan.missedFrom, missedTo: plan.missedTo,
  };
}

/**
 * 超保留期的注单清理。保留天数**与 cryptogame 同一个配置**(`orderRetentionDays`)——
 * 两家的用途相同(客服争议的证据),各存一份只会漂开。
 */
export async function pruneEhOrders(now = new Date()): Promise<{ deleted: number; cutoff: string }> {
  const cutoff = ehSettleDay(new Date(now.getTime() - orderRetentionDays() * 86_400_000));
  const r = await prisma.providerBetOrder.deleteMany({
    where: { provider: ELITEHUBZ_PROVIDER, settleDate: { lt: cutoff } },
  });
  return { deleted: r.count, cutoff: cutoff.toISOString() };
}

export interface EhBetdataPullResult {
  ingest: EhCatchUpSummary | null;
  pruned: { deleted: number; cutoff: string } | { error: string };
  /**
   * 逐笔勾对(T13)。**并进这条任务、不新开一条**:新开一条只是多一个会被漏跑的东西,
   * 而且勾对的输入正是上一步刚拉回来的那批注单 —— 拉完就对,中间没有第三方状态。
   * 拉取挂了照样对(前几天的两份账没变),只是**那一天的 `pulledDay` 传 null** ——
   * 于是它落 `UNCHECKED` 而不是绿灯。
   */
  reconcile: EhReconcileSummary | { error: string };
}

/**
 * 调度任务 `elitehubz-betdata-pull` 的任务体。
 *
 * **两段各自 catch(一段挂了另一段照跑),但拉取失败最后要抛出去。**
 * 这是本单最容易做假的一处,判据写在这里:
 * - `cryptogame-order-pull` 当年就是「两段各自 catch → 外层恒记 `ok: true` → 服务状况页恒绿」,
 *   对方接口挂一个月,注单表一条不涨,零信号。**不许再犯**;
 * - 但「拉取挂了就连保留期清理一起停」也是错的(表会悄悄涨)。
 * 所以:先各自 catch 把两段都跑完,**再把拉取的错抛出去** —— 调度器据此写 `ok: false`(红灯),
 * 而清理那一段已经跑过了。清理自己失败只标黄(它不影响任何账),由 `DEGRADED_OF` 接。
 */
export async function runEhBetdataPull(now = new Date()): Promise<EhBetdataPullResult> {
  let ingest: EhCatchUpSummary | null = null;
  let ingestError: unknown = null;
  try {
    ingest = await ingestEhYesterday(now);
  } catch (e) {
    ingestError = e;
  }
  const pruned = await pruneEhOrders(now).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
  // 勾对**排在拉取的错抛出去之前** —— 拉挂了前几天的账仍然该对(它们的数据没变),
  // 而这一轮该拉的那一天会因为 `pulledDay: null` 落 UNCHECKED,不会被说成「相符」。
  // 勾对自己失败只标黄(见 DEGRADED_OF):红灯这一档留给「拉不到对方单」,
  // 两件事混进同一个信号里的话,红灯亮起时看不出该去查哪一头。
  const pulledDay = ingestError ? null : ehDateKeyUtc(new Date(now.getTime() - 86_400_000));
  const reconcile = await runEhReconcile(now, { pulledDay })
    .catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
  if (ingestError) {
    const msg = ingestError instanceof Error ? ingestError.message : String(ingestError);
    throw new Error(`EliteHubz 注单拉取失败:${msg}(保留期清理已照常跑完)`);
  }
  return { ingest, pruned, reconcile };
}
