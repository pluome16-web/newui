import 'server-only';
import { prisma } from './prisma';
import { cgReconPost } from '@/integrations/cryptogame/client';
import { CRYPTOGAME_PROVIDER, ELITEHUBZ_PROVIDER } from './providerGames';
import { providerRoundKey } from './providerCapabilities';
import { ehExpectedBetTxRef } from './elitehubzReconcileSpec';
import { roundNosByAnchor } from './roundNoLookup';
import { SETTLE_TZ_OFFSET_MIN } from './cryptogameSettlement';
import { rebateDateKey, rebateDayWindowUtc } from './rebate';
import { pullPlan } from './providerPullCursorSpec';

// 三方注单明细的拉取与落库(PRD `2026-08-03-cryptogame-order-ingest.md`)。
//
// ── 为什么要有这一层 ──────────────────────────────────────────────────────
// 我方对 cryptogame 厅的留存数据此前**只有金额与局号**:玩家投了多少、赢了多少,
// 但不知道他押的是什么。于是画像里没有三方玩法偏好、客服面对争议只能转述金额。
//
// **2026-08-03 勘误了一处长期误解**:文档曾写「卡在游戏方不回传」——不成立。
// 对方 `recon/orders` 一直返回订单级 betType/betValue/odds/payout/result,
// 我方 7 月底做小钢珠逐球对账时**实际调用过**(109 球 ↔ 29 笔扣款,按 betTxnId 分组金额全平)。
// 缺的不是契约,是我方没接。本文件就是补这一课。
//
// ── 红线:本表不进任何发放判定 ────────────────────────────────────────────
// 落了 betAmount / payout,但发放、返水、打码、风控闸一律不许读它 ——
// 它是每天批量事后拉回的**对方账**,与我方实时账本不在同一条一致性链路上。
// 拿它发钱 = 把对方的批处理延迟变成我方的资损面。守卫钉住。

/** 单次翻页上限。与 `pullTheirTransactions` 同值(对方 recon 家族的既有约定)。 */
const PAGE_LIMIT = 1000;
/** 翻页护栏。与既有拉取同值,防对方游标坏死循环。 */
const MAX_PAGES = 200;

/**
 * 注单保留期(天)。
 *
 * **比行为埋点(90 天)长一倍**,理由是它的用途不同:注单明细是**客服争议的证据**,
 * 而争议往往滞后于发生。90 天会让证据先于争议消失 —— 那时人还在,单子没了。
 */
export const ORDER_RETENTION_DAYS = 180;

export function orderRetentionDays(): number {
  const n = Number(process.env.CRYPTOGAME_ORDER_RETENTION_DAYS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : ORDER_RETENTION_DAYS;
}

/**
 * 对方 `recon/transactions` 里**一笔交易**的形状(每日常态的数据源)。
 *
 * ── 为什么是 transactions 而不是 orders(2026-09-05,任务 T01)────────────────
 * 对方第十五轮答复(见 r16 第 6 条)定死了分工:`recon/orders` **只支持按局号
 * (gameCode + roundId)查**,不支持日期区间、没有分页,定位是「人工按局排查」;
 * 每日常态全量要走 `recon/transactions`(from/to + 游标翻页 + 单页上限 1000),
 * 且**逐笔含订单级 `betType`/`betValue`/`odds`/`payout`/`result`**。
 * 本文件此前仍在打 `orders` 且不带 gameCode,对方回「未知游戏码: null」——
 * 服务状况页那盏红灯就是这么来的(真故障,不是误报)。
 *
 * 基础字段与 `cryptogameRecon.ts` 的 `TheirTx` 同源(transactionId / type / amount /
 * status / playerId / gameCode / roundId / settleDate);`referenceTransactionId` + `txTime`
 * 是 WIN/ROLLBACK 回指原 BET 的那两个字段(r7 §③)。**全部按可空处理**:r1 Q12 记录了
 * 四款游戏的 betType/betValue 曾为空,而「补齐的字段是否也出现在 transactions」
 * 是 r16 第六节新增的一问、**至今没有答复** —— 按非空写会让那四款直接抛错。
 */
export interface TheirTxn {
  transactionId?: string;
  type?: string;
  amount?: string | number;
  status?: string;
  playerId?: string;
  gameCode?: string;
  roundId?: string;
  referenceTransactionId?: string;
  txTime?: string | number;
  settleDate?: string;
  // ── 订单级(r16 第 6 条:transactions 逐笔含订单级字段)──
  orderId?: string;
  betType?: string;
  betValue?: string;
  odds?: string | number;
  payout?: string | number;
  result?: string;
  betTime?: string | number;
  settleTime?: string | number;
}

/** 映射之后、落库之前的一注。金额已是 USD 分(BigInt);`null` 表示对方没给/给的认不出。 */
export interface MappedOrder {
  orderId: string;
  betTxnId: string;
  winTxnId: string | null;
  playerId: string | null;
  roundId: string;
  gameCode: string;
  betType: string | null;
  betValue: string | null;
  result: string | null;
  betAmount: bigint | null;
  payout: bigint | null;
  odds: string | null;
  betTime: Date | null;
  settleTime: Date | null;
}

export interface OrdersFromTransactions {
  orders: MappedOrder[];
  /**
   * 押注字段(betType / betValue)**缺席**的注数。
   *
   * **不算失败、也不许静默**:对方那四款游戏的押注字段曾为空(r1 Q12),而「补齐后是否也
   * 出现在 transactions」对方还没答(r16 §六)。缺席时落 `null`、这里计数,由
   * `cronDegraded.ts` 亮**黄灯** —— 这是「为了不中断整轮而吞掉的局部失败」,
   * 必须回到人看得见的地方(纪律:「没抛异常」≠ 一切正常)。
   */
  missingBetFields: number;
  /** 不是 BET 的交易(WIN / ROLLBACK)—— 它们不是注,只用来回指;这里只是留个数 */
  nonBet: number;
}

/**
 * 十进制金额串 → USD 分。对方金额是「≤2 位小数的十进制字符串」(Q21,契约探针 ② 在核);
 * 超出两位**向下取整**(与 `toUsdCents` 同一条口径)。认不出的返回 `null`,由调用方计入 malformed
 * —— **不返回 0n**:0 是一个合法金额,把「认不出」写成 0 是静默失真。
 */
export function decimalToCents(v: unknown): bigint | null {
  if (v == null) return null;
  const str = typeof v === 'number' ? String(v) : String(v).trim();
  const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(str);
  if (!m) return null;
  const [, sign, int, frac = ''] = m;
  const cents = BigInt(int) * 100n + BigInt((frac + '00').slice(0, 2));
  return sign === '-' ? -cents : cents;
}

const trimOrNull = (v: unknown): string | null => {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
};

/**
 * 把一个时间窗里的交易流水映射成「注」(**纯函数,无 IO**,单测直接喂 r16 的响应形状)。
 *
 * 口径:
 * - **一笔 BET = 一注**。WIN / ROLLBACK 不是注,只按 `referenceTransactionId` 回指:
 *   第一笔回指的 WIN 填 `winTxnId`;`settleTime` 对方没给时退回用那笔 WIN 的 `txTime`。
 * - `orderId` 取对方的 `orderId`;**没给时用 BET 交易号** —— 这是幂等锚的键
 *   (`@@unique([provider, orderId])`),而在对方不另给单号时,BET 交易号就是这一注的身份。
 *   ⚠️ 一笔 BET 合并多注(小钢珠 109 球 ↔ 29 笔扣款)时对方在 transactions 里怎么给,
 *   r16 没写;联调拉到真实数据后**先看这一点**,再决定要不要拆行。
 * - `payout` 取订单级 `payout`;对方没给时**不用 WIN 金额去凑** —— 那是编造。
 * - `betType` / `betValue` / `result` **原样透传**,缺席落 `null` 并计入 `missingBetFields`。
 * - 只映射 `status` 为 CONFIRMED(或未给)的 BET;PENDING / FAILED 不是成局的注。
 */
export function ordersFromTransactions(items: TheirTxn[]): OrdersFromTransactions {
  const out: OrdersFromTransactions = { orders: [], missingBetFields: 0, nonBet: 0 };
  const winByRef = new Map<string, TheirTxn>();
  for (const t of items) {
    if (t.type === 'WIN') {
      const ref = trimOrNull(t.referenceTransactionId);
      if (ref && !winByRef.has(ref)) winByRef.set(ref, t);
    }
  }
  for (const t of items) {
    if (t.type !== 'BET') { out.nonBet++; continue; }
    if (t.status && t.status !== 'CONFIRMED') continue;
    const betTxnId = trimOrNull(t.transactionId);
    if (!betTxnId) { out.orders.push(malformedOrder(t)); continue; }
    const win = winByRef.get(betTxnId) ?? null;
    const betType = trimOrNull(t.betType);
    const betValue = trimOrNull(t.betValue);
    if (betType === null || betValue === null) out.missingBetFields++;
    out.orders.push({
      orderId: trimOrNull(t.orderId) ?? betTxnId,
      betTxnId,
      winTxnId: win ? trimOrNull(win.transactionId) : null,
      playerId: trimOrNull(t.playerId),
      roundId: trimOrNull(t.roundId) ?? '',
      gameCode: trimOrNull(t.gameCode) ?? '',
      betType,
      betValue,
      result: trimOrNull(t.result),
      betAmount: decimalToCents(t.amount),
      payout: decimalToCents(t.payout),
      odds: t.odds == null ? null : String(t.odds),
      betTime: toDate(t.betTime ?? t.txTime),
      settleTime: toDate(t.settleTime) ?? (win ? toDate(win.txTime) : null),
    });
  }
  return out;
}

/** 连交易号都没有的 BET:留一行全空的壳,让 `ingestOrders` 按既有的 malformed 口径计数并丢弃。 */
function malformedOrder(t: TheirTxn): MappedOrder {
  return {
    orderId: '', betTxnId: '', winTxnId: null, playerId: trimOrNull(t.playerId),
    roundId: '', gameCode: '', betType: null, betValue: null, result: null,
    betAmount: null, payout: null, odds: null, betTime: null, settleTime: null,
  };
}

/** 页间自我节流(r16 §二向对方承诺:串行翻页、页间 200–500ms)。 */
const PAGE_PAUSE_MS = 300;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * 游标翻页拉一个时间窗的交易流水(每日常态的数据源)。
 *
 * 打的是 `/provider/recon/transactions`(from/to + cursor + limit ≤ 1000 + 显式 `status`),
 * 与 `cryptogameRecon.pullTheirTransactions` 同一个接口、同一种翻页;**显式传 status** 的理由
 * 也相同:对方缺省值哪天再变,我方口径不跟着变。
 *
 * 勘误留痕(2026-08-09 → 2026-09-05):此前这里打的是 `recon/orders` 且不带 gameCode ——
 * 对方第十五轮答复已确认那个接口**只支持按局号查、无日期区间、无分页**,每日常态必须走
 * `recon/transactions`;服务状况页那盏「注单拉取失败(未知游戏码: null)」的红灯就是这个错。
 * 当时登记的前置(「四款补齐的 betType/betValue 在 transactions 里是否同样返回」)对方至今
 * 没答,所以**不再等它**:缺席的押注字段落 `null` 并计数亮黄灯(见 `OrdersFromTransactions`),
 * 联调拉到真实数据那天自然会知道答案。
 */
export async function pullTheirOrders(fromMs: number, toMs: number): Promise<TheirTxn[]> {
  const all: TheirTxn[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data: { items?: TheirTxn[]; nextCursor?: string | null; hasMore?: boolean } = await cgReconPost(
      '/provider/recon/transactions',
      { from: fromMs, to: toMs, cursor, limit: PAGE_LIMIT, status: 'CONFIRMED' },
    );
    all.push(...(data.items ?? []));
    if (!data.nextCursor) return all;
    cursor = data.nextCursor;
    await pause(PAGE_PAUSE_MS);
  }
  throw new Error('cryptogame recon/transactions: 翻页超过 200 页,疑似游标异常');
}

const toDate = (v: unknown): Date | null => {
  if (v == null) return null;
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};
/**
 * 归日:**必须与结算层同一把尺子(UTC+8,游戏方的商务时区)**。
 *
 * 2026-08-07 盘点查出:这里原来按 **UTC 零点**切日,而结算层是 UTC+8 ——
 * 差 8 小时。后果是 UTC+8 每天 00:00–08:00 的注单被归到前一天,
 * 客服按结算日查「这个玩家那天押了什么」会拿到错的一批,而金额侧完全正常、
 * 没有任何报错。所以这里**不许自己算日界**,直接复用结算层的窗口函数。
 */
const dayOf = (d: Date) => {
  const [start] = rebateDayWindowUtc(rebateDateKey(d, SETTLE_TZ_OFFSET_MIN), SETTLE_TZ_OFFSET_MIN);
  return start;
};

export interface OrderIngestSummary {
  /** 对方返回的条数 */
  fetched: number;
  /** 真正落库的条数(已去重) */
  stored: number;
  /** 认不出玩家、被丢弃的条数。**必须出现在 summary 里** —— 静默丢弃是最坏形态 */
  unknownPlayer: number;
  /** 缺 orderId / betTxnId 这类必需字段而丢弃的条数 */
  malformed: number;
  /** 归日**没能**用我方 roundSettleTime 口径、退回用对方 settleTime 的条数(见下) */
  dayFallback: number;
  /**
   * 押注字段(betType / betValue)缺席的注数。**> 0 亮黄灯**(`cronDegraded.ts`),不算失败:
   * 对方那四款游戏的押注字段曾为空、补齐后是否也在 transactions 里对方未答(r16 §六)。
   * 这个数一直不为零 = 对方没给,该去催函;为零 = r16 那一问自然闭环。
   */
  missingBetFields: number;
  window: { from: string; to: string };
}

/**
 * 拉一个时间窗的注单并落库。
 *
 * ── 归日口径 ──────────────────────────────────────────────────────────────
 * `settleDate` **优先取我方 `ProviderTransaction.roundSettleTime` 的归日**(定版口径 A),
 * 靠 `betTxnId` 关联。这样注单与我方扣款流水按同一个日期归属,两张表才对得起来。
 * 关联不上时退回用对方 `settleTime` 的日期,**并计入 `dayFallback`** ——
 * 退回本身可以接受(对方注单可能先于我方回调到达),但它不许是静默的:
 * 这个数一直不为零,说明关联键出了问题,而不是"偶尔慢一拍"。
 */
export async function ingestOrders(fromMs: number, toMs: number): Promise<OrderIngestSummary> {
  const summary: OrderIngestSummary = {
    fetched: 0, stored: 0, unknownPlayer: 0, malformed: 0, dayFallback: 0, missingBetFields: 0,
    window: { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() },
  };

  const txns = await pullTheirOrders(fromMs, toMs);
  const mapped = ordersFromTransactions(txns);
  // `fetched` 数的是**注**(BET),不是交易条数 —— WIN/ROLLBACK 不是注,数进去会让
  // 「拉到 300 条、落库 100 条」看起来像丢了三分之二。
  summary.fetched = mapped.orders.length;
  summary.missingBetFields = mapped.missingBetFields;
  const raw = mapped.orders;
  if (!raw.length) return summary;

  // 一次性取回玩家与我方扣款流水,避免逐行查(一天可能几万条)。
  const playerIds = [...new Set(raw.map((o) => o.playerId).filter((v): v is string => !!v))];
  const betTxnIds = [...new Set(raw.map((o) => o.betTxnId).filter((v): v is string => !!v))];
  const [users, ourTxs] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: playerIds } }, select: { id: true, tenantId: true } }),
    prisma.providerTransaction.findMany({
      where: { provider: CRYPTOGAME_PROVIDER, txRef: { in: betTxnIds } },
      select: { txRef: true, roundSettleTime: true },
    }),
  ]);
  const tenantOf = new Map(users.map((u) => [u.id, u.tenantId]));
  const settleTimeOf = new Map(ourTxs.map((t) => [t.txRef, t.roundSettleTime]));

  const rows = [];
  for (const o of raw) {
    if (!o.orderId || !o.betTxnId || !o.betTime || o.betAmount === null) { summary.malformed++; continue; }

    // 租户从玩家行反查 —— **不信对方传来的任何租户标识**(多租户隔离铁律:
    // 作用域只信会话或我方自己的数据)。查无此人 = 丢弃,不落无主行。
    const tenantId = o.playerId ? tenantOf.get(o.playerId) : undefined;
    if (!tenantId || !o.playerId) { summary.unknownPlayer++; continue; }

    const ourSettle = settleTimeOf.get(o.betTxnId);
    let settleDate: Date;
    if (ourSettle) {
      settleDate = dayOf(ourSettle);
    } else {
      settleDate = dayOf(o.settleTime ?? o.betTime);
      summary.dayFallback++;
    }

    rows.push({
      provider: CRYPTOGAME_PROVIDER,
      tenantId,
      userId: o.playerId,
      orderId: o.orderId,
      roundRef: o.roundId,
      gameCode: o.gameCode,
      betTxnId: o.betTxnId,
      winTxnId: o.winTxnId,
      // **原样透传**:取值集合尚未从对方拿到(r14 Q3),认不出的一律照存,
      // 不丢弃、不猜含义映射 —— 丢弃是静默失真,猜错是编造。
      betType: o.betType,
      betValue: o.betValue,
      result: o.result,
      betAmount: o.betAmount,
      // 对方没给订单级 payout 时落 0:列非空,而**不拿 WIN 金额去凑**(那是编造)。
      payout: o.payout ?? 0n,
      odds: o.odds,
      betTime: o.betTime,
      settleTime: o.settleTime,
      settleDate,
    });
  }

  if (rows.length) {
    // 幂等锚 = (provider, orderId) 唯一键 + skipDuplicates。同一天重跑不长第二行。
    // **不用 create + catch P2002**:批量插入里逐条捕获唯一冲突会把事务整体 ABORT(ADR-21 约束 1)。
    const r = await prisma.providerBetOrder.createMany({ data: rows, skipDuplicates: true });
    summary.stored = r.count;
  }
  return summary;
}

/** 补拉游标在 `SystemState` 里的键(T02,盘点 #13)。导出给 E2E 做进门快照、出门放回。 */
export const CG_ORDER_PULL_CURSOR_KEY = 'cryptogame:orderPull:cursor';

export interface OrderCatchUpSummary extends OrderIngestSummary {
  /** 本轮成功拉完的日子(结算时区日历,升序)。 */
  days: string[];
  /** 超过补拉窗口、本轮不再拉的天数与首尾(见 `providerPullCursorSpec`)。**> 0 亮黄**。 */
  missedDayCount: number;
  missedFrom: string | null;
  missedTo: string | null;
  /**
   * 拉到一半失败的那一天与原因。**不抛**:前面拉成的日子游标已推过,整轮计数照样进 summary;
   * 判据读的是同一个 `ingest.error`(与调度器那层 `.catch` 包装出来的形状一致,都亮黄)。
   */
  error?: string;
}

/**
 * 定时任务的入口:**按游标补拉到昨天为止**(T02,盘点 #13)。
 *
 * 名字沿用 —— 它原来只拉前一日,常驻进程停两天再恢复,中间的日子永久缺第二份账、完全静默。
 * 现在从「上次成功拉到的那一天」之后拉到昨天,一轮最多补 7 天,更早的日子进 `missedDayCount` 亮黄;
 * 昨天总是重拉一次(与改造前行为一致)。每一天仍按结算层那把尺子切窗(`dayOf` 的注释),
 * 重跑同一天靠 `(provider, orderId)` 唯一键 + `skipDuplicates` 幂等。
 */
export async function ingestYesterday(now = new Date()): Promise<OrderCatchUpSummary> {
  const yesterday = rebateDateKey(new Date(dayOf(now).getTime() - 1), SETTLE_TZ_OFFSET_MIN);
  const cursorRow = await prisma.systemState.findUnique({ where: { key: CG_ORDER_PULL_CURSOR_KEY } });
  const plan = pullPlan(cursorRow?.value ?? null, yesterday);
  const [firstStart] = rebateDayWindowUtc(plan.days[0], SETTLE_TZ_OFFSET_MIN);
  const [, lastEnd] = rebateDayWindowUtc(plan.days[plan.days.length - 1], SETTLE_TZ_OFFSET_MIN);
  const out: OrderCatchUpSummary = {
    fetched: 0, stored: 0, unknownPlayer: 0, malformed: 0, dayFallback: 0, missingBetFields: 0,
    window: { from: firstStart.toISOString(), to: lastEnd.toISOString() },
    days: [], missedDayCount: plan.missedDayCount, missedFrom: plan.missedFrom, missedTo: plan.missedTo,
  };
  for (const day of plan.days) {
    const [start, end] = rebateDayWindowUtc(day, SETTLE_TZ_OFFSET_MIN);
    let one: OrderIngestSummary;
    try {
      one = await ingestOrders(start.getTime(), end.getTime());
    } catch (e) {
      out.error = `${day}:${e instanceof Error ? e.message : String(e)}`;
      break;
    }
    out.fetched += one.fetched;
    out.stored += one.stored;
    out.unknownPlayer += one.unknownPlayer;
    out.malformed += one.malformed;
    out.dayFallback += one.dayFallback;
    out.missingBetFields += one.missingBetFields;
    out.days.push(day);
    // 每成功拉完一天就推一次游标:中途失败时,已拉成的日子不会在下一轮被当成「超期」。
    await prisma.systemState.upsert({
      where: { key: CG_ORDER_PULL_CURSOR_KEY }, update: { value: day }, create: { key: CG_ORDER_PULL_CURSOR_KEY, value: day },
    });
  }
  return out;
}

/**
 * 超保留期的注单清理。
 *
 * 与拉取**同批交付** —— 「不做完归档不算交付」(投递记录刚因为漏了这条补过一次:
 * 保留策略只写在注释里、没有任何代码在执行)。
 */
export async function pruneOrders(now = new Date()): Promise<{ deleted: number; cutoff: string }> {
  const cutoff = dayOf(new Date(now.getTime() - orderRetentionDays() * 86_400_000));
  const r = await prisma.providerBetOrder.deleteMany({
    where: { provider: CRYPTOGAME_PROVIDER, settleDate: { lt: cutoff } },
  });
  return { deleted: r.count, cutoff: cutoff.toISOString() };
}

// ── 读侧 ──────────────────────────────────────────────────────────────────

export interface OrderRow {
  orderId: string; roundRef: string; gameCode: string;
  betType: string | null; betValue: string | null; result: string | null;
  betAmount: string; payout: string; odds: string | null;
  betTime: string; settleTime: string | null;
  /** 我方那一局的注单号(16 位,未格式化;T06)。经我方下注记录对号,对不上 = `null`。 */
  roundNo: string | null;
}

/**
 * 对方注单 → 我方那一笔 BET 流水的 `txRef`(两张表唯一的连接键)。
 *
 * - cryptogame:对方交易号**就是**我方 txRef(上面拉取落库时按 `betTxnIds` 回查归日,同一条连接键)。
 * - EliteHubz:我方 txRef 是**拼过的超集** `{厂商}:{局号}:{交易号}:{Type}`,只能经勾对那一侧的
 *   `ehExpectedBetTxRef` 还原 —— 直接相等会**全部对不上**,而它不报错。
 * - 其余供应商:原样当 txRef。对不上就是「编号未分配」,不猜。
 */
export function ourBetTxRefOf(o: { provider: string; gameCode: string; orderId: string; betTxnId: string }): string | null {
  if (!o.betTxnId) return null;
  if (o.provider === ELITEHUBZ_PROVIDER) return ehExpectedBetTxRef(o.gameCode, o.orderId, o.betTxnId);
  return o.betTxnId;
}

/**
 * 一批对方注单 → 我方那一局的注单号(T06,裁决 D-133)。返回 `对方注单行 id → 号`。
 *
 * **只经我方下注记录对号**:① 按连接键找到我方那一笔 BET(`ProviderTransaction`)
 * ② 用那一行算锚(`providerRoundKey`,与下注发号同一个函数)③ 经查号层查号。
 * 固定两次查询,不随条数增长。
 *
 * ⚠️ **不许直接拿 `ProviderBetOrder` 自己的字段拼锚**:它的 `gameCode` 是对方的原始码
 * (`xxx` / `JILI_Fx`),我方流水存的是平台码(`cg:xxx` / `eh:JILI_Fx`),局号也未必同一种写法 ——
 * 拼出来的锚永远查不到号,整列「编号未分配」而零报错(`scripts/e2e-roundno-admin.ts` ⓕ 钉着)。
 */
async function roundNosOfOrders(
  tenantId: string, userId: string,
  orders: ReadonlyArray<{ id: string; provider: string; gameCode: string; orderId: string; betTxnId: string }>,
): Promise<Map<string, string>> {
  const linkOf = new Map<string, string>();
  const txRefsByProvider = new Map<string, string[]>();
  for (const o of orders) {
    const txRef = ourBetTxRefOf(o);
    if (!txRef) continue;
    linkOf.set(o.id, `${o.provider}|${txRef}`);
    txRefsByProvider.set(o.provider, [...(txRefsByProvider.get(o.provider) ?? []), txRef]);
  }
  if (linkOf.size === 0) return new Map();
  const bets = await prisma.providerTransaction.findMany({
    where: {
      tenantId, userId, type: 'BET',
      OR: [...txRefsByProvider].map(([provider, txRefs]) => ({ provider, txRef: { in: txRefs } })),
    },
    select: { provider: true, userId: true, gameCode: true, roundRef: true, txRef: true },
  });
  const anchorOf = new Map(bets.map((b) => [`${b.provider}|${b.txRef}`, providerRoundKey(b)]));
  const nos = await roundNosByAnchor(prisma, tenantId, 'PROVIDER', [...anchorOf.values()]);
  const out = new Map<string, string>();
  for (const [orderRowId, link] of linkOf) {
    const anchor = anchorOf.get(link);
    const no = anchor ? nos.get(anchor) : undefined;
    if (no) out.set(orderRowId, no);
  }
  return out;
}

/** 某玩家的注单明细(客服用)。租户 + 玩家双重作用域。 */
export async function ordersForUser(
  tenantId: string, userId: string, opts: { roundRef?: string; take?: number } = {},
): Promise<OrderRow[]> {
  const rows = await prisma.providerBetOrder.findMany({
    where: { tenantId, userId, ...(opts.roundRef ? { roundRef: opts.roundRef } : {}) },
    orderBy: { betTime: 'desc' },
    take: Math.min(opts.take ?? 200, 500),
  });
  const noOf = await roundNosOfOrders(tenantId, userId, rows);
  return rows.map((r) => ({
    orderId: r.orderId, roundRef: r.roundRef, gameCode: r.gameCode,
    betType: r.betType, betValue: r.betValue, result: r.result,
    betAmount: r.betAmount.toString(), payout: r.payout.toString(), odds: r.odds,
    betTime: r.betTime.toISOString(), settleTime: r.settleTime?.toISOString() ?? null,
    roundNo: noOf.get(r.id) ?? null,
  }));
}

// **这里原本还有一个 `providerGamePreference`(按 gameCode 聚合的三方玩法偏好),
// 2026-08-03 实现时删掉了** —— 写完才核到 `profile360.preferenceTop3` 已经在做同一件事
// (走 `ProviderTransaction` 按 `provider·gameCode` 聚合,三方本来就覆盖到了)。
// 留着就是同一个信息在 360 抽屉里出现两次,而且两处口径不同(注数 vs 打码量)——
// 「同一个入口不要在一屏里出现两次,更糟的是两处列得不一样」。
//
// 真正缺的是**玩法(betType)级**的偏好,那一层要等对方给出取值集合(r14 Q3)才好做,
// 已按用户 2026-08-03 的决定推迟:先做粗的,不卡进度。

/**
 * 玩法明细的覆盖面 —— **必须显示在界面上**。
 *
 * 这张表(`ProviderBetOrder`)只有两家在写:cryptogame(本文件 `ingestYesterday`,任务 `cryptogame-order-pull`)
 * 与 EliteHubz(`elitehubzOrders.ts`,任务 `elitehubz-betdata-pull`),都是每天拉回前一天的;
 * EliteHubz 那家落库时不含押注内容(`betType` / `betValue` 恒空)。自研与六合彩不进这张表。
 * 不标明的话,运营看到一个只玩自研、或今天才玩的玩家这里为空,会以为数据坏了。
 * (同类教训:漏斗「下过注」必须同时看三种源,只看自研会让只玩三方的玩家整批显示为流失。)
 */
export const ORDER_COVERAGE_NOTE = '本页只覆盖 cryptogame、EliteHubz 两家三方厅的注单(每天拉回前一天的;EliteHubz 的单子不含押注内容),没有记录不代表该玩家没玩过';
