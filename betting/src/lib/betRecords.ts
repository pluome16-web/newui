import 'server-only';
import { prisma } from './prisma';
import { getGameDef } from '@/games/registry';
import { minigameMeta } from './minigameConfig';
import {
  isoUtc, usdAmount, mergeByTimeDesc, roundStatusLabel, settledOutcomeLabel, lotteryStatusLabel, lotterySupportPayoutCents,
  scanSupportProviderRounds, supportRoundOfBet, supportRoundPasses, supportOrderRowOfRound,
  pageAboveFrontier, ANCHOR_TXN_TYPE, roundNoField, providerRoundKeyParts,
  encodeCursor, decodeCursor, orderStatusPredicate,
  type SupportBetAnchorRow, type SupportProviderRound, type ProviderRoundStatusKey, type OrderStatusPredicate,
  type SupportFilters, type SupportCursor, type OutcomeCmp, type SupportOrderRow,
} from './supportDataShape';
import { anchorOfRoundNo, roundNosByAnchor, lotteryBetWhereOfAnchor, type RoundNoAnchorRef } from './roundNoLookup';
import type { LotteryBetStatus } from './lotteryBetStatus';
import { lotteryAnchorKey } from './roundNo';
import { looksLikeRoundNo } from './roundNoSpec';
import { providerRoundKey } from './providerCapabilities';

/**
 * 注单合并查询 —— **AI 客服(`supportDataApi`)与玩家页 `/v2/bets`(`playerBets`)共用的唯一一份读函数**
 * (2026-12-24,战役 v2-features T02;D-768)。从 `supportDataApi.ts` 原样搬来,口径函数在纯层 `supportDataShape.ts`。
 *
 * 为什么只能有一份:两边各写一遍的话,玩家在页面上看到「已结算 · 赢 $12」,转头问 AI 得到另一个数,而两处代码单看都对。
 * 折叠、状态词、派彩置 0、翻页(含三方翻到扫描上限那一档)都在这里,**改这里 = 同时改两边**。
 *
 * **只读**(守卫 `test/supportDataApi.test.ts` 与 supportDataApi.ts 一起扫);每条查询自带 (tenantId, userId)。
 */

/** 列表类响应体。`nextCursor` 只在还有更早记录时给 —— 不给的话 AI 只知道「不全」却取不到。 */
export interface SupportListBody<T> {
  rows: T[];
  hasMore: boolean;
  nextCursor?: string;
}

export type BetSource = 'inhouse' | 'provider' | 'lottery' | 'minigame';
/** AI 客服查的来源(三个,不含小游戏)。 */
const SUPPORT_BET_SOURCES: readonly BetSource[] = ['inhouse', 'provider', 'lottery'];

/** 状态谓词。比 `OrderStatusPredicate` 宽一处:玩家页的一档可以对着六合彩的几个状态(「退款 / 作废」)。 */
export interface BetStatusPredicate extends Omit<OrderStatusPredicate, 'lottery'> {
  lottery: { status: LotteryBetStatus | { in: LotteryBetStatus[] }; drawReversed: boolean | null } | null;
}

export interface BetQueryOpts {
  sources?: readonly BetSource[];
  /** 现成的状态谓词;给了就不看 `f.status`。`null` / 不给 = 按 `f.status` 反解。 */
  pred?: BetStatusPredicate | null;
}

export interface BetQueryResult {
  body: SupportListBody<SupportOrderRow>;
  /** 行 id → 来源。 */
  sourceOf: ReadonlyMap<string, BetSource>;
  /** 三方翻到扫描上限时停在哪(这一页可能不满、甚至是空的,而更早的还没看);没碰到上限就没有这个键。 */
  scannedTo?: SupportCursor;
}

// ── 筛选与翻页的公共零件(`supportDataApi` 的充值 / 提现 / 奖金也用)──────────────

/**
 * 时间范围 + 键集游标,拼成一段 where。**列名是参数**:时间列各表可能不同(当初三方读的
 * 那张拉单表是 `betTime`),写死 `createdAt` 的话那种表会静默不翻页(条件加不上去,
 * 每次都从头给同一页,而 `hasMore` 还是 true,AI 会一直翻下去)。
 */
export function timeAndCursorWhere(
  col: string,
  f: SupportFilters,
  cur: SupportCursor | null,
): Record<string, unknown> {
  const and: Record<string, unknown>[] = [];
  const range: Record<string, Date> = {};
  if (f.dateFrom) range.gte = new Date(f.dateFrom);
  if (f.dateTo) range.lte = new Date(f.dateTo);
  if (Object.keys(range).length > 0) and.push({ [col]: range });
  if (cur) {
    // 键集:严格早于游标那一行。同一毫秒的多行用 id 做次级序,不然会漏或重。
    and.push({
      OR: [
        { [col]: { lt: new Date(cur.at) } },
        { [col]: new Date(cur.at), id: { lt: cur.id } },
      ],
    });
  }
  return and.length > 0 ? { AND: and } : {};
}

/**
 * 多取一条判断「还有没有更早的」。**不是** `count()` —— 那是第二次全表扫,
 * 而我们只需要一个布尔。
 */
export function sliceWithMore<T>(rows: T[], limit: number): { page: T[]; hasMore: boolean } {
  return { page: rows.slice(0, limit), hasMore: rows.length > limit };
}

/** 用行本身产出下一页游标(`hasMore` 为假时不给)。 */
export function cursorOf(rows: { createdAt: string; id: string }[], hasMore: boolean): string | undefined {
  const last = rows[rows.length - 1];
  return hasMore && last ? encodeCursor({ at: Date.parse(last.createdAt), id: last.id }) : undefined;
}

/** 结算结果三档 → Prisma **字段引用**(列对列比较)。仓库首次使用,单测真跑一次钉住。 */
function outcomeWhere(
  cmp: OutcomeCmp,
  payoutField: 'payoutAmount',
  betRef: unknown,
): Record<string, unknown> {
  if (cmp === 'win') return { [payoutField]: { gt: betRef } };
  if (cmp === 'draw') return { [payoutField]: { equals: betRef } };
  return { [payoutField]: { lt: betRef } };
}

/** 扫描 / 单号查要的下注列(算得出局键 + 锚)。 */
const BET_ANCHOR_SELECT = {
  id: true, createdAt: true, provider: true, userId: true, gameCode: true, roundRef: true, txRef: true,
} as const;

/**
 * 三方注单(2026-09-10,战役「注单编号与状态」T09,裁决 D-111):读**这个玩家自己**的
 * `ProviderTransaction`,按局折叠,状态由后台游戏注单页同一组纯函数判 —— 判定、翻页、
 * 状态筛选的口径都在纯层(`foldSupportProviderRounds` / `scanSupportProviderRounds`),这里只接 IO。
 *
 * 查询量:每条查询都带 (tenantId, userId),走 `[tenantId, userId]` 索引,**只扫这一个玩家**;
 * 每批 200 笔下注 + 这批局的全部流水,最多翻 25 批,翻不完把「停在哪」交回去(不许悄悄截断)。
 */
async function queryProviderRounds(
  tenantId: string, userId: string, want: number, f: SupportFilters, cur: SupportCursor | null,
  statusKey: ProviderRoundStatusKey | null, now: Date, byRoundNo: RoundNoAnchorRef | null,
): Promise<{ rows: SupportOrderRow[]; frontier: SupportCursor | null }> {
  const roundRows = (bets: readonly SupportBetAnchorRow[]) => {
    const refs = [...new Set(bets.map((b) => b.roundRef ?? b.txRef))];
    return prisma.providerTransaction.findMany({
      // 按局号取这些局的**全部**流水,不加时间窗:一局的下注在窗内、派彩在窗外时,
      // 只算窗内那几笔金额会少一截而没有任何提示。多取到的别局行在折叠里按局键各归各,不会被认领。
      where: { tenantId, userId, OR: [{ roundRef: { in: refs } }, { roundRef: null, txRef: { in: refs } }] },
      select: {
        id: true, tenantId: true, provider: true, userId: true, gameCode: true, roundRef: true, txRef: true,
        type: true, amount: true, currency: true, journalEntryId: true, createdAt: true, roundSettleTime: true,
      },
    });
  };

  let rounds: SupportProviderRound[];
  let frontier: SupportCursor | null = null;
  if (f.id) {
    // **红线一**:单号精确查仍在 (tenantId, userId) 名下 —— 玩家完全可能报出别人的单号。
    // 原 id(T09 新 id / 换源前的旧 id)照样认;报的是注单号、且号落在三方这条线上时,再按锚认一次。
    const bet = await findScopedBet(tenantId, userId, f.id)
      ?? (byRoundNo?.source === 'PROVIDER' ? await betOfProviderAnchor(tenantId, userId, byRoundNo.anchorKey) : null);
    const round = bet ? supportRoundOfBet(await roundRows([bet]), bet, now) : null;
    const pass = round && supportRoundPasses(round, {
      statusKey,
      from: f.dateFrom ? new Date(f.dateFrom) : null,
      to: f.dateTo ? new Date(f.dateTo) : null,
      cursor: cur,
    });
    rounds = round && pass ? [round] : [];
  } else {
    ({ rounds, frontier } = await scanSupportProviderRounds({
      fetchBets: (before, take) => prisma.providerTransaction.findMany({
        where: { tenantId, userId, type: ANCHOR_TXN_TYPE, ...timeAndCursorWhere('createdAt', f, before) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take,
        select: BET_ANCHOR_SELECT,
      }),
      fetchRoundRows: roundRows,
    }, { want, now, statusKey, cursor: cur }));
  }

  // 游戏名:流水上存的是平台码(`cg:xxx` / `eh:xxx`),与 `ProviderGame.code` 同一种写法。
  // 查不到(目录里已删的游戏 / 老行没有游戏码)由纯层回退成游戏码或供应商名,不显示空白。
  const codes = [...new Set(rounds.map((r) => r.gameCode).filter((c): c is string => !!c))];
  const names = new Map<string, string>();
  if (codes.length > 0) {
    const games = await prisma.providerGame.findMany({
      where: { code: { in: codes } }, select: { code: true, name: true },
    });
    for (const g of games) names.set(g.code, g.name);
  }
  // 注单号:这一页的局**一次**查回(锚 = 折叠键,就是 `providerRoundKey`,与发号同一个函数)。
  const providerNos = await roundNosByAnchor(prisma, tenantId, 'PROVIDER', rounds.map((r) => r.key));
  return {
    rows: rounds.map((r) => supportOrderRowOfRound(r, r.gameCode ? names.get(r.gameCode) : undefined, providerNos.get(r.key))),
    frontier,
  };
}

/**
 * `filters.id` → 这一局的某一笔下注,**只在这个玩家自己名下认**(红线一)。
 * 新 id = 这一局第一笔下注的 `ProviderTransaction.id`(换源后对外给的就是它)。
 */
async function findScopedBet(tenantId: string, userId: string, id: string): Promise<SupportBetAnchorRow | null> {
  const own = await prisma.providerTransaction.findFirst({
    where: { id, tenantId, userId, type: ANCHOR_TXN_TYPE }, select: BET_ANCHOR_SELECT,
  });
  return own ?? legacyBetOrderBet(tenantId, userId, id);
}

/**
 * **旧 id 兼容一版**(D-133 ③):换源之前三方行的 id 是对方拉单表 `ProviderBetOrder.id`,
 * 对方平台可能缓存着、玩家可能报过。经 `betTxnId` 找到我方那笔下注 → 它所在的那一局。
 * 拉单表在 AI 客服里**只剩这一个用途**:判结没结与赢输一概不读它。
 * **哪一版之后去掉,由 PO 定**(去掉时连同 `test/supportProviderRounds.test.ts` 那条旧 id 守卫一起删)。
 */
async function legacyBetOrderBet(tenantId: string, userId: string, id: string): Promise<SupportBetAnchorRow | null> {
  const old = await prisma.providerBetOrder.findFirst({
    where: { id, tenantId, userId }, select: { provider: true, betTxnId: true },
  });
  if (!old) return null;
  return prisma.providerTransaction.findFirst({
    where: { tenantId, userId, provider: old.provider, txRef: old.betTxnId, type: ANCHOR_TXN_TYPE },
    select: BET_ANCHOR_SELECT,
  });
}

/**
 * 注单号 → 三方那一局的第一笔下注(2026-09-11,战役「注单编号与状态」T08)。
 *
 * 锚是 `providerRoundKey(...)`,四段里第二段就是**这一局是谁的**。号全平台唯一、查号层按号反查只带租户,
 * 所以同租户别的玩家的号会反查出别人的锚 —— **先核锚里的玩家就是当前玩家**,再在这个玩家名下按其余三段取下注。
 * 取回来用 `providerRoundKey` 再算一遍、逐字等于锚才认:拆分(`providerRoundKeyParts`)只用来缩小查询,认不认以原函数为准。
 */
async function betOfProviderAnchor(tenantId: string, userId: string, anchorKey: string): Promise<SupportBetAnchorRow | null> {
  const p = providerRoundKeyParts(anchorKey);
  if (!p || p.userId !== userId) return null;
  const bet = await prisma.providerTransaction.findFirst({
    where: {
      tenantId, userId, provider: p.provider, type: ANCHOR_TXN_TYPE,
      AND: [
        { OR: [{ roundRef: p.ref }, { roundRef: null, txRef: p.ref }] },
        // 键里游戏码段为空 = 库里是 NULL 或空串(`providerRoundKey` 把 NULL 写成 '')。
        p.gameCode === '' ? { OR: [{ gameCode: null }, { gameCode: '' }] } : { gameCode: p.gameCode },
      ],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: BET_ANCHOR_SELECT,
  });
  return bet && providerRoundKey(bet) === anchorKey ? bet : null;
}

/**
 * 小游戏(幸运转盘 / 猜单双)的局。**只有玩家页要**(D-768:AI 客服那边不加),所以由调用方的 `sources` 决定查不查。
 * 开局即结算,没有待结算 / 作废;状态词与自研同一个函数出。
 */
async function queryMiniGameRounds(
  tenantId: string, userId: string, take: number, f: SupportFilters, cur: SupportCursor | null, outcome: OutcomeCmp | null,
): Promise<SupportOrderRow[]> {
  const rows = await prisma.miniGameRound.findMany({
    where: {
      tenantId, userId,
      ...(outcome ? outcomeWhere(outcome, 'payoutAmount', prisma.miniGameRound.fields.betAmount) : {}),
      ...timeAndCursorWhere('createdAt', f, cur),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
    select: { id: true, game: true, betAmount: true, payoutAmount: true, currency: true, createdAt: true },
  });
  const nos = await roundNosByAnchor(prisma, tenantId, 'MINIGAME', rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id,
    product: minigameMeta(r.game)?.name ?? r.game,
    amount: usdAmount(r.betAmount),
    currency: r.currency,
    status: settledOutcomeLabel(r.betAmount, r.payoutAmount),
    createdAt: isoUtc(r.createdAt),
    payout: usdAmount(r.payoutAmount),
    ...roundNoField(nos.get(r.id)),
  }));
}

/**
 * 投注记录来自**几个来源**(自研 / 三方 / 六合彩,玩家页另加小游戏)。玩家不知道也不关心这个区别,
 * 所以每个来源各取 limit+1 条(三方是 limit+1 **局**)后在内存里归并。limit ≤ 20 → 最多 84 行,不需要 SQL union。
 *
 * AI 客服不传 `opts`(= 原来的三个来源、按 `f.status` 反解状态),返回体逐字节不变;玩家页传来源与现成的谓词。
 * `sourceOf` 是**带外**的一张「行 id → 来源」,不进 `body` —— 塞进行里的话 AI 客服的返回就多出一个键。
 */
export async function queryOrders(
  tenantId: string, userId: string, limit: number, f: SupportFilters, opts: BetQueryOpts = {},
): Promise<BetQueryResult> {
  const pred: BetStatusPredicate | null = opts.pred ?? (f.status ? orderStatusPredicate(f.status) : null);
  if (f.status && !pred) return { body: { rows: [], hasMore: false }, sourceOf: new Map() };
  const from = (s: BetSource) => (opts.sources ?? SUPPORT_BET_SOURCES).includes(s);

  const cur = decodeCursor(f.cursor);
  // `filters.id`(2026-09-11 T08,PRD §3.5):**原 id 照样认**(自研 / 六合彩的主键、三方 T09 新 id 与旧 id —— 原 id 保留一版,
  // 以免对方平台断);输入像注单号时**再多认一条路**:查号层按号反查锚(只在本租户里查,只认完整 16 位,号的一部分不认)
  // → 按来源落到那一笔。**号属于谁在落到那一笔时核**:三张表各自带 (tenantId, userId);三方另外先比锚里的玩家段
  // (`betOfProviderAnchor`)—— 同租户别的玩家报来的号,反查得出锚,落不到他名下的任何一笔。
  const byRoundNo = f.id && looksLikeRoundNo(f.id) ? await anchorOfRoundNo(prisma, tenantId, f.id) : null;
  const inhouseIdWhere = f.id
    ? { id: { in: [f.id, ...(byRoundNo?.source === 'INHOUSE' ? [byRoundNo.anchorKey] : [])] } }
    : {};
  const lotteryIdWhere = f.id
    ? { OR: [{ id: f.id }, ...(byRoundNo?.source === 'LOTTERY' ? [lotteryBetWhereOfAnchor(byRoundNo.anchorKey)] : [])] }
    : {};
  // 三张表**各自**带 (tenantId, userId) —— 合并发生在内存里,不能靠某一张表的作用域兜住其余两张。
  const scope = { tenantId, userId };
  const take = limit + 1;
  // 三方「还在等下文吗」按此刻判;一次请求只取一次时钟,整页同一个此刻。
  const now = new Date();

  /**
   * 某一档为 `null` = 这张表不可能有这个状态(彩票没有「已作废」、自研没有「待开奖」)——
   * **整表跳过**,而不是查出来再滤。查出来再滤会占掉 `take` 的名额,
   * 让真正有结果的那张表少给几行(表现是「明明有 5 笔中奖却只列 2 笔」)。
   */
  // 六合彩按「期次作废退款 / 整期冲正」筛时要看期次状态(T10):两者在注单上都是 VOIDED,只有期次分得开。
  // 冲正的期次本来就少(纠错才会有),按租户取一次 id 清单再落成 `drawId in / notIn`。
  let lotteryDrawWhere: { drawId?: { in: string[] } | { notIn: string[] } } = {};
  if (from('lottery') && pred?.lottery && pred.lottery.drawReversed !== null) {
    const reversed = (await prisma.lotteryDraw.findMany({ where: { tenantId, status: 'REVERSED' }, select: { id: true } })).map((d) => d.id);
    lotteryDrawWhere = { drawId: pred.lottery.drawReversed ? { in: reversed } : { notIn: reversed } };
  }

  const [rounds, provider, lotteryBets, fromMiniGames] = await Promise.all([
    !from('inhouse') || (pred && !pred.rounds) ? [] : prisma.gameRound.findMany({
      where: {
        ...scope, ...inhouseIdWhere,
        ...(pred?.rounds ? {
          status: pred.rounds.status,
          ...('outcome' in pred.rounds
            ? outcomeWhere(pred.rounds.outcome, 'payoutAmount', prisma.gameRound.fields.betAmount)
            : {}),
        } : {}),
        ...timeAndCursorWhere('createdAt', f, cur),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      select: { id: true, game: true, betAmount: true, payoutAmount: true, currency: true, status: true, createdAt: true },
    }),
    // 三方:按局折叠后才判得出状态,落不成一条 where —— 见 `queryProviderRounds`。
    !from('provider') || (pred && !pred.provider)
      ? { rows: [] as SupportOrderRow[], frontier: null }
      : queryProviderRounds(scope.tenantId, scope.userId, take, f, cur, pred?.provider?.statusKey ?? null, now, byRoundNo),
    !from('lottery') || (pred && !pred.lottery) ? [] : prisma.lotteryBet.findMany({
      where: {
        ...scope, ...lotteryIdWhere,
        ...(pred?.lottery ? { status: pred.lottery.status } : {}),
        ...lotteryDrawWhere,
        ...timeAndCursorWhere('createdAt', f, cur),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      select: { id: true, groupId: true, drawId: true, play: true, amountCents: true, payoutCents: true, currency: true, status: true, createdAt: true, settledAt: true },
    }),
    // 小游戏没有「已作废」「待结算」:状态筛选落不到输赢平就整表跳过(与上面三个来源同一条规矩)。
    !from('minigame') || (pred && !(pred.rounds && 'outcome' in pred.rounds))
      ? []
      : queryMiniGameRounds(tenantId, userId, take, f, cur, pred?.rounds && 'outcome' in pred.rounds ? pred.rounds.outcome : null),
  ]);

  // 注单号:每条线这一页**一次**查回(次数不随行数变;某条线一行都没有时一次都不查)。
  // 锚只经既有函数:自研 = `GameRound.id` · 六合彩 = `lotteryAnchorKey`(三方在 `queryProviderRounds` 里,锚 = 折叠键)。
  const inhouseNos = await roundNosByAnchor(prisma, tenantId, 'INHOUSE', rounds.map((r) => r.id));
  const lotteryNos = await roundNosByAnchor(prisma, tenantId, 'LOTTERY', lotteryBets.map((b) => lotteryAnchorKey(b)));
  // 期次状态:冲正与作废只有它分得开(T10)。这一页一次查回,某条线一行都没有时不查。
  const lotteryDrawIds = [...new Set(lotteryBets.map((b) => b.drawId))];
  const lotteryDrawStatus = new Map(
    (lotteryDrawIds.length > 0
      ? await prisma.lotteryDraw.findMany({ where: { tenantId, id: { in: lotteryDrawIds } }, select: { id: true, status: true } })
      : []
    ).map((d) => [d.id, d.status as string]),
  );

  const fromRounds: SupportOrderRow[] = rounds.map((r) => ({
    id: r.id,
    product: getGameDef(r.game)?.name ?? r.game,
    amount: usdAmount(r.betAmount),
    currency: r.currency,
    status: roundStatusLabel(r.status, r.betAmount, r.payoutAmount),
    createdAt: isoUtc(r.createdAt),
    payout: usdAmount(r.payoutAmount),
    ...roundNoField(inhouseNos.get(r.id)),
  }));

  const fromLottery: SupportOrderRow[] = lotteryBets.map((b) => ({
    id: b.id,
    product: `六合彩 · ${b.play}`,
    amount: usdAmount(b.amountCents),
    currency: b.currency,
    status: lotteryStatusLabel(b.status, lotteryDrawStatus.get(b.drawId) ?? null),
    createdAt: isoUtc(b.createdAt),
    ...(b.settledAt ? { settledAt: isoUtc(b.settledAt) } : {}),
    // 作废 / 冲正的注单派彩给 0(T29):冲正行上还留着被收回的原派彩。状态集合只在形状层一份。
    payout: usdAmount(lotterySupportPayoutCents(b.status, b.payoutCents)),
    ...roundNoField(lotteryNos.get(lotteryAnchorKey(b))),
  }));

  const sourceOf = new Map<string, BetSource>([
    ...fromRounds.map((r) => [r.id, 'inhouse'] as const), ...provider.rows.map((r) => [r.id, 'provider'] as const),
    ...fromLottery.map((r) => [r.id, 'lottery'] as const), ...fromMiniGames.map((r) => [r.id, 'minigame'] as const),
  ]);

  // 三方翻到扫描上限还没凑够:这一页只给比它停下处更新的行,并从那里接着翻(理由见 `pageAboveFrontier`)。
  if (provider.frontier) {
    return { body: pageAboveFrontier([fromRounds, provider.rows, fromLottery, fromMiniGames], limit, provider.frontier), sourceOf, scannedTo: provider.frontier };
  }

  // 各来源取 limit+1 → 合并排序 → 取前 limit。任一源还有更早的,合并集就 > limit。
  const merged = mergeByTimeDesc([fromRounds, provider.rows, fromLottery, fromMiniGames], limit + 1);
  const { page, hasMore } = sliceWithMore(merged, limit);
  return { body: { rows: page, hasMore, ...(cursorOf(page, hasMore) ? { nextCursor: cursorOf(page, hasMore)! } : {}) }, sourceOf };
}
