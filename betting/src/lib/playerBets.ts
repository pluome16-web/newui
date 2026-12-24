import 'server-only';
import type { Tenant } from '@prisma/client';
import { knownProviderLabel } from '@/app/games/providers';
import { LUCKYWHEEL_CODE, wheelPaytable } from '@/games/minigames/luckywheel';
import { CHOHAN_CODE } from '@/games/minigames/chohan';
import { getGameDef } from '@/games/registry';
import { prisma } from './prisma';
import { queryOrders, type BetSource, type BetStatusPredicate } from './betRecords';
import { retentionCutoff } from './detailRetention';
import { describeBet, formatOddsMilli, PLAY_BY_CODE } from './lotteryRules';
import { minigameMeta } from './minigameConfig';
import { statsPlan } from './playerStatsPeriods';
import {
  BET_PERIODS, BETS_PAGE_SIZE, capLines, inhouseContent, legLine, orderLine, plainText, profitOf,
  type BetGroup, type BetStatusKey, type BetTypeKey, type PlayerBetItem, type PlayerBetsPage,
} from './playerBetView';
import { providerRoundKey } from './providerCapabilities';
import { readStoredRoundInfo } from './roundInfoSpec';
import { ANCHOR_TXN_TYPE, decodeCursor, isoUtc, orderStatusPredicate, type SupportOrderRow } from './supportDataShape';
import { tenantTzOffsetMin } from './tenant';

/**
 * 玩家自己的投注记录(`GET /api/account/bets` → `/v2/bets`)。**只读**。
 *
 * 金额、派彩、状态、注单号、折叠与翻页全部来自 `betRecords.queryOrders`(与 AI 客服同一个函数);
 * 这里只多做两件事:把玩家的筛选翻成它认的条件,给这一页的行补上玩家看得懂的名字与投注内容。
 * 补充用的每条查询都再带一遍 (tenantId, userId)。
 */

/** 分类名(没有厂商名时显示它)。供应商的内部名(网关)与游戏码不给玩家看。 */
const SOURCE_LABEL: Readonly<Record<BetSource, string>> = { inhouse: '原创游戏', provider: '第三方游戏', lottery: '彩票', minigame: '小游戏' };
/** 聚合网关的内部名:它不是厂商,不能当厂商名显示。 */
const GATEWAY = 'elitehubz';

const outcome = (o: 'win' | 'draw' | 'lose') => ({ status: 'SETTLED' as const, outcome: o });
/** 玩家的状态档 → 各来源要满足什么。`null` = 那个来源不可能有这一档,整表跳过。 */
export const STATUS_PREDICATES: Readonly<Record<BetGroup, BetStatusPredicate>> = {
  pending: { rounds: null, provider: { statusKey: 'ROUND_PENDING' }, lottery: { status: 'PENDING', drawReversed: null } },
  win: { rounds: outcome('win'), provider: { statusKey: 'ROUND_WIN' }, lottery: { status: 'WON', drawReversed: null } },
  lose: { rounds: outcome('lose'), provider: { statusKey: 'ROUND_LOSE' }, lottery: { status: 'LOST', drawReversed: null } },
  even: { rounds: outcome('draw'), provider: { statusKey: 'ROUND_DRAW' }, lottery: { status: 'DRAWN', drawReversed: null } },
  refund: { rounds: { status: 'VOID' }, provider: { statusKey: 'ROUND_REFUNDED' }, lottery: { status: { in: ['VOIDED', 'CANCELED'] }, drawReversed: null } },
};

/** 一个状态词属于哪一档:拿共用的反解(`orderStatusPredicate`)去对上面那张表,不另写词表。对不上 → null。 */
export function betGroupOf(label: string): BetGroup | null {
  const p = orderStatusPredicate(label);
  if (!p) return null;
  for (const [group, g] of Object.entries(STATUS_PREDICATES) as [BetGroup, BetStatusPredicate][]) {
    if (p.rounds && g.rounds && JSON.stringify(p.rounds) === JSON.stringify(g.rounds)) return group;
    if (p.provider && p.provider.statusKey === g.provider?.statusKey) return group;
    const s = g.lottery?.status;
    if (p.lottery && s && (typeof s === 'string' ? s === p.lottery.status : s.in.includes(p.lottery.status))) return group;
  }
  return null;
}

/** 时间窗起点。近 7 / 30 天与「盈亏报表」同一套(租户时区的自然日,含今天);最长一档 = 明细保留线。 */
export function betsFrom(days: string, now: Date, tzOffsetMin: number): Date {
  if (days === '7') return statsPlan('7d', now, tzOffsetMin).seriesStart;
  if (days === '30') return statsPlan('30d', now, tzOffsetMin).seriesStart;
  return retentionCutoff(now);
}

/** 游标只认我们自己发出去的形状。坏了不能「从头给一页」—— 玩家点加载更多会看到重复的第一页。 */
export function validBetsCursor(raw: string): boolean {
  const c = decodeCursor(raw);
  return !!c && Number.isInteger(c.at) && Math.abs(c.at) <= 8.64e15 && /^[\w-]{1,64}$/.test(c.id);
}

export interface PlayerBetsQuery { type: BetTypeKey; status: BetStatusKey; days: (typeof BET_PERIODS)[number]['v']; cursor: string | null }

export async function playerBets(tenant: Tenant, userId: string, q: PlayerBetsQuery, now = new Date()): Promise<PlayerBetsPage> {
  const sources: readonly BetSource[] = q.type === 'all' ? ['inhouse', 'provider', 'lottery', 'minigame'] : [q.type];
  const { body, sourceOf, scannedTo } = await queryOrders(tenant.id, userId, BETS_PAGE_SIZE, {
    dateFrom: isoUtc(betsFrom(q.days, now, tenantTzOffsetMin(tenant))),
    ...(q.cursor ? { cursor: q.cursor } : {}),
  }, { sources, pred: q.status === 'all' ? null : STATUS_PREDICATES[q.status] });

  const idsOf = (s: BetSource) => body.rows.filter((r) => sourceOf.get(r.id) === s).map((r) => r.id);
  const extra = new Map((await Promise.all([
    inhouseExtra(tenant.id, userId, idsOf('inhouse')),
    providerExtra(tenant.id, userId, idsOf('provider')),
    lotteryExtra(tenant.id, userId, idsOf('lottery')),
    minigameExtra(tenant.id, userId, idsOf('minigame')),
  ])).flat());
  // 这一页已经满了、只是停在自己最后一行时,不用提「查到哪了」—— 下一页从最后一行接着翻。
  const next = body.nextCursor ? decodeCursor(body.nextCursor) : null;
  const capped = !!scannedTo && next?.at === scannedTo.at && next.id === scannedTo.id;
  return {
    items: body.rows.map((r) => itemOf(r, sourceOf.get(r.id)!, extra.get(r.id))),
    next: body.nextCursor ?? null,
    scannedTo: capped ? isoUtc(new Date(scannedTo.at)) : null,
  };
}

interface Extra { game: string | null; maker?: string | null; content: string[] }
type ExtraEntry = [string, Extra];

function itemOf(r: SupportOrderRow, source: BetSource, x: Extra | undefined): PlayerBetItem {
  const group = betGroupOf(r.status);
  const payout = r.payout ?? '0.00';
  return {
    id: r.id,
    // `r.product` 不用:它查不到名字时回退成游戏码 / 供应商名,那是给客服看的。
    game: x?.game ?? SOURCE_LABEL[source],
    maker: x?.maker ?? SOURCE_LABEL[source],
    roundNo: r.roundNo ?? null,
    amount: r.amount,
    payout,
    // 三方退款的本金记在派彩里,照减;自研作废与六合彩作废 / 冲正 / 撤单的派彩恒 0,本金是另外退的。
    profit: profitOf(r.amount, payout, group, source !== 'provider'),
    status: r.status,
    group,
    createdAt: r.createdAt,
    content: capLines(x?.content ?? []),
  };
}

async function inhouseExtra(tenantId: string, userId: string, ids: string[]): Promise<ExtraEntry[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.gameRound.findMany({ where: { id: { in: ids }, tenantId, userId }, select: { id: true, game: true, params: true } });
  return rows.map((r) => [r.id, { game: getGameDef(r.game)?.name ?? null, content: inhouseContent(r.game, r.params) }]);
}

async function lotteryExtra(tenantId: string, userId: string, ids: string[]): Promise<ExtraEntry[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.lotteryBet.findMany({
    where: { id: { in: ids }, tenantId, userId }, select: { id: true, drawId: true, play: true, option: true, oddsMilli: true },
  });
  const draws = await prisma.lotteryDraw.findMany({ where: { tenantId, id: { in: [...new Set(rows.map((r) => r.drawId))] } }, select: { id: true, issue: true } });
  const issue = new Map(draws.map((d) => [d.id, d.issue]));
  return rows.map((r) => {
    const play = PLAY_BY_CODE.get(r.play)?.label;
    const no = issue.get(r.drawId);
    return [r.id, {
      game: play ? `六合彩 · ${play}` : '六合彩',
      content: play ? [`${no ? `第 ${no} 期 · ` : ''}${describeBet(r.play, r.option)} · 赔率 ${formatOddsMilli(r.oddsMilli)}`] : [],
    }];
  });
}

async function minigameExtra(tenantId: string, userId: string, ids: string[]): Promise<ExtraEntry[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.miniGameRound.findMany({ where: { id: { in: ids }, tenantId, userId }, select: { id: true, game: true, params: true } });
  return rows.map((r) => [r.id, { game: minigameMeta(r.game)?.name ?? null, content: minigameContent(r.game, r.params) }]);
}

/** 小游戏玩家选了什么。档位名从奖金表来。 */
export function minigameContent(game: string, params: unknown): string[] {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
  if (game === CHOHAN_CODE) return p.side === 'odd' ? ['押单'] : p.side === 'even' ? ['押双'] : [];
  if (game !== LUCKYWHEEL_CODE) return [];
  const tier = Object.values(wheelPaytable().tiers).find((t) => t.id === p.tier)?.name;
  return tier ? [typeof p.times === 'number' ? `${tier} · ${p.times} 抽` : tier] : [];
}

async function providerExtra(tenantId: string, userId: string, ids: string[]): Promise<ExtraEntry[]> {
  if (ids.length === 0) return [];
  const key = { provider: true, userId: true, gameCode: true, roundRef: true, txRef: true } as const;
  const anchors = await prisma.providerTransaction.findMany({ where: { id: { in: ids }, tenantId, userId }, select: { id: true, ...key } });
  const refs = [...new Set(anchors.map((a) => a.roundRef ?? a.txRef))];
  const codes = [...new Set(anchors.map((a) => a.gameCode).filter((c): c is string => !!c))];
  const [games, bets] = await Promise.all([
    prisma.providerGame.findMany({ where: { code: { in: codes } }, select: { code: true, name: true, provider: true, vendorCode: true, vendorName: true } }),
    // 一局可以分几次押:这一局的每一笔下注都列出来(归局仍以 `providerRoundKey` 为准)。
    prisma.providerTransaction.findMany({
      where: { tenantId, userId, type: ANCHOR_TXN_TYPE, OR: [{ roundRef: { in: refs } }, { roundRef: null, txRef: { in: refs } }] },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { ...key, roundInfo: true },
    }),
  ]);
  // 供应商拉单表**只取押注内容**(玩法 / 内容 / 赔率);它的金额、结果、结算时间一概不读(D-111)。
  const orders = await prisma.providerBetOrder.findMany({
    where: { tenantId, userId, provider: { in: [...new Set(bets.map((b) => b.provider))] }, betTxnId: { in: bets.map((b) => b.txRef) } },
    select: { provider: true, betTxnId: true, betType: true, betValue: true, odds: true },
  });
  const orderOf = new Map(orders.map((o) => [`${o.provider}|${o.betTxnId}`, o]));
  const gameOf = new Map(games.map((g) => [g.code, g]));
  const lines = new Map<string, string[]>();
  for (const b of bets) {
    const legs = (readStoredRoundInfo(b.roundInfo) ?? []).map(legLine).filter((l): l is string => !!l);
    const o = orderOf.get(`${b.provider}|${b.txRef}`);
    const own = legs.length > 0 ? legs : [o ? orderLine(o) : null].filter((l): l is string => !!l);
    const k = providerRoundKey(b);
    lines.set(k, [...(lines.get(k) ?? []), ...own]);
  }
  return anchors.map((a) => {
    const g = a.gameCode ? gameOf.get(a.gameCode) : undefined;
    return [a.id, { game: plainText(g?.name), maker: g ? vendorLabel(g) : null, content: lines.get(providerRoundKey(a)) ?? [] }];
  });
}

/** 厂商名:与大厅同一份显示名,没登记用目录里的厂商名;网关的内部名不算。都没有 → null(显示分类)。 */
export function vendorLabel(g: { provider: string; vendorCode: string | null; vendorName: string | null }): string | null {
  const key = g.vendorCode ?? g.provider;
  return (key === GATEWAY ? null : knownProviderLabel(key)) ?? plainText(g.vendorName);
}
