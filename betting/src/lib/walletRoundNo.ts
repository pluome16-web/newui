import 'server-only';
import type { Prisma } from '@prisma/client';
import { isValidRoundNo } from './roundNoSpec';
import { lotteryAnchorKey } from './roundNo';
import { roundNosByAnchor } from './roundNoLookup';
import { providerRoundKey } from './providerCapabilities';

/**
 * 玩家钱包流水「编号」那一格,每一行显示什么(战役「注单编号与状态」T07,PRD §3.5 ·
 * 裁决 D-131 / D-134 / D-135)。
 *
 * ── 为什么要有它 ──────────────────────────────────────────────────────────────
 * 那一格原来直接显示分录的 `reference`。自研老行的 `reference` 是 `{游戏}:{内部用户 id}:{nonce}`,
 * 六合彩按期汇总的派彩行是 `lottery-win:{期次 id}:{内部用户 id}` —— **内部用户 id 就这样印在了
 * 玩家界面上**(PRD §3.3 第 4 条),而且两者都不是玩家能拿去问客服的号。
 * 现在:游戏行显示注单号;六合彩汇总行显示期号;充值 / 提现行照旧显示订单号;**账本一行不改**。
 *
 * ── 三条口径 ────────────────────────────────────────────────────────────────
 * ① **查号只经共用查号层**(`roundNosByAnchor`,D-131),锚只经既有函数算
 *    (`providerRoundKey` / `lotteryAnchorKey`)—— 本文件不拼锚。各写一份的形态是
 *    「后台一个号、玩家看到另一个号」,而两边各自看都对。
 * ② **一页的查询次数固定,不随行数增长**:每条线各一次批量查,最多 8 次
 *    (自研老局 1 · 三方交易 2 · 六合彩撤单 1 · 期次 1 · 查号 3),哪条线一行都没有就一次都不查。
 *    逐行查的形态是一页 20 行 = 20 次往返,而它在夹具只有三五行时看不出来。
 * ③ **每一次查都带租户 + 玩家**(期次是租户级数据,只带租户)。锚都从这个玩家**自己的行**里取,
 *    所以登记表那一次(只按租户,查号层的签名)拿到的也只会是他自己的号。
 *    自研老局那一次最承重:`(游戏, nonce)` 在不同玩家之间天天撞,少了玩家条件就会
 *    把别人那一局的号显示成他的。
 *
 * ⚠️ **三方不从流水的 metadata 拼锚**(D-134 ①):派彩 / 退款行拿不到下注的交易号、孤儿退款没有局号、
 *    EliteHubz 无锚调账连游戏都可能缺,而且 metadata 里根本没有 userId。改为按分录 id 对回三方交易表;
 *    那一笔**回指了原注**(`referenceTxRef`)就从原注那一行算局键 —— 与发号那一侧(`cgWin` 补号)同一个做法,
 *    因为派彩自己的局号可能缺席。
 */

/** 那一格是哪一种编号。**充值 / 提现单号绝不叫「注单号」**,前端按它给每一格配名字。 */
export type WalletRefKind =
  | 'withdrawal' // 提现单号
  | 'deposit' // 充值单号
  | 'round' // 注单号(16 位纯数字;展示走 formatRoundNo)
  | 'issue' // 六合彩按「期 × 玩家」汇总的派彩行:期号(D-135)
  | 'unassigned' // 看得出是游戏行,但这一局没有号 → 「编号未分配」
  | 'other'; // 其余(奖励 / 调整 / 返佣……):与改动前一样,显示分录上的关联号

export interface WalletRef {
  kind: WalletRefKind;
  value: string | null;
}

/** 解析要用到的一行流水(`getUserLedgerHistory` 的一项)。 */
export interface WalletRefRow {
  /** 流水行 id(posting)。结果按它索引。 */
  id: string;
  journalEntryId: string;
  createdAt: Date;
  type: string;
  reference: string | null;
  metadata: Record<string, unknown>;
  withdrawalId: string | null;
  depositOrderId: string | null;
}

/** 解析只读这几张表 —— 类型收窄到它们,单测可以喂一个会数次数的内存假库。 */
export type WalletRefDb = Pick<
  Prisma.TransactionClient,
  'gameRound' | 'providerTransaction' | 'lotteryBet' | 'lotteryDraw' | 'roundNo'
>;

/** 一行属于哪条线、按什么去找号(纯判定,无 IO)。 */
export type WalletRowClass =
  | { line: 'withdrawal'; value: string }
  | { line: 'deposit'; value: string }
  /** 自研新行:`reference` 本身就是这一局的注单号(T07 起 engine 直接写号)。 */
  | { line: 'inhouse'; roundNo: string }
  /** 自研老行:`reference` 还是旧串,按 (游戏, nonce) + 当前玩家找回那一局。 */
  | { line: 'inhouse-legacy'; game: string; nonce: number }
  | { line: 'provider' }
  | { line: 'lottery-group'; groupId: string }
  | { line: 'lottery-cancel'; betId: string }
  | { line: 'lottery-issue'; drawId: string; issue: string | null }
  /** 认得出是游戏行、却认不出锚(reference 缺段)。宁可「编号未分配」,也不回退显示那串旧值。 */
  | { line: 'game-unknown' }
  | { line: 'other'; value: string | null };

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/**
 * 六合彩那几种 reference 的前缀是 `lottery.ts` 写死的,**同时是幂等键**(PRD §3.5:不动),
 * 所以按前缀认是稳定的。汇总行的第三段是内部用户 id —— 只取期次 id,绝不透出整串。
 */
const LOTTERY_BET = 'lottery:';
const LOTTERY_CANCEL = 'lottery-cancel:';
const LOTTERY_AGG_RE = /^lottery-(?:win|draw|void|reverse):([^:]+):/;

export function classifyWalletRow(row: WalletRefRow): WalletRowClass {
  if (row.withdrawalId) return { line: 'withdrawal', value: row.withdrawalId };
  if (row.depositOrderId) return { line: 'deposit', value: row.depositOrderId };
  const ref = row.reference ?? '';
  const md = row.metadata ?? {};

  if (ref.startsWith(LOTTERY_BET)) {
    const groupId = ref.slice(LOTTERY_BET.length).split(':')[1];
    return groupId ? { line: 'lottery-group', groupId } : { line: 'game-unknown' };
  }
  if (ref.startsWith(LOTTERY_CANCEL)) {
    const betId = ref.slice(LOTTERY_CANCEL.length);
    return betId ? { line: 'lottery-cancel', betId } : { line: 'game-unknown' };
  }
  const agg = LOTTERY_AGG_RE.exec(ref);
  if (agg) return { line: 'lottery-issue', drawId: agg[1], issue: str(md.issue) };

  // 三方:写侧恒写 `metadata.provider`;更早的 PP 行只有带冒号的游戏码。锚一律按分录 id 对回三方交易表。
  const game = str(md.game);
  if (str(md.provider) || (game && game.includes(':'))) return { line: 'provider' };

  if ((row.type === 'BET' || row.type === 'PAYOUT') && game && typeof md.nonce === 'number') {
    if (isValidRoundNo(ref)) return { line: 'inhouse', roundNo: ref };
    return { line: 'inhouse-legacy', game, nonce: md.nonce };
  }
  return { line: 'other', value: row.reference };
}

const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

/**
 * **给一页流水一次解析出每一行的编号**。返回 `流水行 id → 编号`,每一行都有结果。
 * 口径见文件头;查不到号的游戏行给 `unassigned`,**不许回退成 reference**。
 */
export async function resolveWalletRefs(
  db: WalletRefDb,
  scope: { tenantId: string; userId: string },
  rows: readonly WalletRefRow[],
): Promise<Map<string, WalletRef>> {
  const { tenantId, userId } = scope;
  if (!tenantId || !userId) throw new TypeError('resolveWalletRefs: 缺租户或玩家作用域 —— 流水里的号只能是这个玩家自己的');

  const cls = rows.map((r) => ({ row: r, c: classifyWalletRow(r) }));
  const pick = <L extends WalletRowClass['line']>(line: L) =>
    cls.filter((x): x is { row: WalletRefRow; c: Extract<WalletRowClass, { line: L }> } => x.c.line === line);

  // ① 自研老行 → 这个玩家的 GameRound。种子轮换会把 nonce 清零,所以同一个 (游戏, nonce)
  //    在同一个玩家身上也可能有多局 —— 取与这一行时刻最近的那局(下注与建局同一个事务,相差毫秒)。
  const legacy = pick('inhouse-legacy');
  const legacyRoundOf = new Map<string, string>();
  if (legacy.length) {
    const rounds = await db.gameRound.findMany({
      where: {
        tenantId, userId,
        game: { in: uniq(legacy.map((x) => x.c.game)) },
        nonce: { in: uniq(legacy.map((x) => x.c.nonce)) },
      },
      select: { id: true, game: true, nonce: true, createdAt: true },
    });
    for (const { row, c } of legacy) {
      let best: { id: string; gap: number } | null = null;
      for (const g of rounds) {
        if (g.game !== c.game || g.nonce !== c.nonce) continue;
        const gap = Math.abs(g.createdAt.getTime() - row.createdAt.getTime());
        if (!best || gap < best.gap) best = { id: g.id, gap };
      }
      if (best) legacyRoundOf.set(row.id, best.id);
    }
  }

  // ② 三方 → 三方交易表(按分录 id)→ 局键;回指了原注就从原注那一行算(D-134 ①)。
  const prov = pick('provider');
  const provKeyOf = new Map<string, string>();
  if (prov.length) {
    const txs = await db.providerTransaction.findMany({
      where: { tenantId, userId, journalEntryId: { in: uniq(prov.map((x) => x.row.journalEntryId)) } },
      select: {
        provider: true, userId: true, gameCode: true, roundRef: true, txRef: true,
        referenceTxRef: true, refundsTxRef: true, journalEntryId: true,
      },
      orderBy: { createdAt: 'asc' },
    });
    const txOf = new Map<string, (typeof txs)[number]>();
    for (const t of txs) if (t.journalEntryId && !txOf.has(t.journalEntryId)) txOf.set(t.journalEntryId, t);
    const pointer = (t: (typeof txs)[number]) => t.referenceTxRef ?? t.refundsTxRef;
    const pointers = uniq(txs.map(pointer).filter((p): p is string => !!p));
    const origins = pointers.length
      ? await db.providerTransaction.findMany({
        where: { tenantId, userId, txRef: { in: pointers } },
        select: { provider: true, userId: true, gameCode: true, roundRef: true, txRef: true },
      })
      : [];
    const originOf = new Map(origins.map((o) => [`${o.provider}|${o.txRef}`, o]));
    for (const { row } of prov) {
      const t = txOf.get(row.journalEntryId);
      if (!t) continue;
      const p = pointer(t);
      const base = (p && originOf.get(`${t.provider}|${p}`)) || t;
      provKeyOf.set(row.id, providerRoundKey(base));
    }
  }

  // ③ 六合彩撤单 → 那一注(同租户同玩家)→ 组锚(无组的老注一注一个锚)。
  const cancels = pick('lottery-cancel');
  const cancelAnchorOf = new Map<string, string>();
  if (cancels.length) {
    const bets = await db.lotteryBet.findMany({
      where: { tenantId, userId, id: { in: uniq(cancels.map((x) => x.c.betId)) } },
      select: { id: true, groupId: true },
    });
    for (const b of bets) cancelAnchorOf.set(b.id, lotteryAnchorKey({ groupId: b.groupId, id: b.id }));
  }

  // ④ 六合彩汇总行:期号写侧就放在 metadata 里;缺了才按期次 id 补查(期次是租户级,只带租户)。
  const aggs = pick('lottery-issue');
  const issueOfDraw = new Map<string, string>();
  const needDraws = uniq(aggs.filter((x) => !x.c.issue).map((x) => x.c.drawId));
  if (needDraws.length) {
    const draws = await db.lotteryDraw.findMany({
      where: { tenantId, id: { in: needDraws } },
      select: { id: true, issue: true },
    });
    for (const d of draws) issueOfDraw.set(d.id, d.issue);
  }

  // ⑤ 查号:每条线一次,经共用查号层(D-131)。某条线一个锚都没有时它不发查询。
  const lotteryAnchors = [
    ...pick('lottery-group').map((x) => lotteryAnchorKey({ groupId: x.c.groupId })),
    ...cancelAnchorOf.values(),
  ];
  const [inhouseNos, providerNos, lotteryNos] = [
    await roundNosByAnchor(db, tenantId, 'INHOUSE', [...legacyRoundOf.values()]),
    await roundNosByAnchor(db, tenantId, 'PROVIDER', [...provKeyOf.values()]),
    await roundNosByAnchor(db, tenantId, 'LOTTERY', lotteryAnchors),
  ];

  // ⑥ 拼结果:每一行都有一格。
  const round = (no: string | undefined): WalletRef => (no ? { kind: 'round', value: no } : { kind: 'unassigned', value: null });
  const out = new Map<string, WalletRef>();
  for (const { row, c } of cls) {
    switch (c.line) {
      case 'withdrawal': out.set(row.id, { kind: 'withdrawal', value: c.value }); break;
      case 'deposit': out.set(row.id, { kind: 'deposit', value: c.value }); break;
      case 'inhouse': out.set(row.id, { kind: 'round', value: c.roundNo }); break;
      case 'inhouse-legacy': {
        const id = legacyRoundOf.get(row.id);
        out.set(row.id, round(id ? inhouseNos.get(id) : undefined));
        break;
      }
      case 'provider': {
        const key = provKeyOf.get(row.id);
        out.set(row.id, round(key ? providerNos.get(key) : undefined));
        break;
      }
      case 'lottery-group': out.set(row.id, round(lotteryNos.get(lotteryAnchorKey({ groupId: c.groupId })))); break;
      case 'lottery-cancel': {
        const a = cancelAnchorOf.get(c.betId);
        out.set(row.id, round(a ? lotteryNos.get(a) : undefined));
        break;
      }
      case 'lottery-issue': {
        const issue = c.issue ?? issueOfDraw.get(c.drawId) ?? null;
        out.set(row.id, issue ? { kind: 'issue', value: issue } : { kind: 'unassigned', value: null });
        break;
      }
      case 'game-unknown': out.set(row.id, { kind: 'unassigned', value: null }); break;
      case 'other': out.set(row.id, { kind: 'other', value: c.value }); break;
    }
  }
  return out;
}
