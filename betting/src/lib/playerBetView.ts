// 玩家「投注记录」(`/v2/bets`)怎么显示的**唯一口径**(纯模块,无 IO、无 server-only;单测 `test/playerBets.test.ts`)。
// 状态词、派彩、折叠不在这里 —— 那些与 AI 客服同一份(`betRecords.ts` → `supportDataShape.ts`),这里只管玩家页多出来的:
// 筛选项、盈亏、供应商给的投注内容怎么变成安全的短文字、翻到扫描上限时列表里那条「还没查完」。

import { DETAIL_RETENTION_DAYS } from './detailRetention';
import { toMinorUnits, fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { linesLine, matchKind, oddsLine, type RoundInfoLeg } from './roundInfoSpec';

/** 一页多少条。 */
export const BETS_PAGE_SIZE = 20;

// ── 筛选(`v` 原样进接口参数)──────────────────────────────────────────────────

export const BET_TYPES = [
  { v: 'all', l: '全部' }, { v: 'inhouse', l: '原创游戏' }, { v: 'provider', l: '第三方游戏' },
  { v: 'lottery', l: '六合彩' }, { v: 'minigame', l: '小游戏' },
] as const;
export type BetTypeKey = (typeof BET_TYPES)[number]['v'];

/** 一档对着哪几个状态词由服务端定(`playerBets.ts` 的 `STATUS_PREDICATES`),单测钉着「每个状态词恰好归一档」。 */
export const BET_STATUSES = [
  { v: 'all', l: '全部状态' }, { v: 'pending', l: '待结算' }, { v: 'win', l: '赢' }, { v: 'lose', l: '输' },
  { v: 'even', l: '不输不赢' }, { v: 'refund', l: '退款/作废' },
] as const;
export type BetStatusKey = (typeof BET_STATUSES)[number]['v'];
export type BetGroup = Exclude<BetStatusKey, 'all'>;

/** 最长一档 = 明细保留期;数字只从常量来。 */
export const BET_PERIODS = [
  { v: '7', l: '近 7 天' }, { v: '30', l: '近 30 天' }, { v: String(DETAIL_RETENTION_DAYS), l: `近 ${DETAIL_RETENTION_DAYS} 天` },
] as const;
export const BET_PERIOD_DEFAULT = String(DETAIL_RETENTION_DAYS);

export const BETS_RETENTION_NOTE = `这里只保留最近约 ${DETAIL_RETENTION_DAYS} 天的投注记录，更早的查不到。`;

/** 参数 → 表里的键;不在表里 → null(接口据此 400,不悄悄当成「全部」)。 */
export function pickKey<K extends string>(items: ReadonlyArray<{ v: K }>, raw: string | null, fallback: K): K | null {
  if (raw === null || raw === '') return fallback;
  return items.find((x) => x.v === raw)?.v ?? null;
}

// ── 一行 ──────────────────────────────────────────────────────────────────────

/** `GET /api/account/bets` 的一行。金额是美元小数串。 */
export interface PlayerBetItem {
  /** 只当列表键用,不给玩家看。 */
  id: string;
  game: string;
  /** 厂商,没有就是分类。 */
  maker: string;
  /** 带分隔符的注单号;没分配 → null。 */
  roundNo: string | null;
  amount: string;
  payout: string;
  /** 盈亏 = 派彩 − 投注额;还没结算、或本金已原路退回而派彩记 0 → null(写成负数是假话)。 */
  profit: string | null;
  status: string;
  group: BetGroup | null;
  createdAt: string;
  /** 投注内容,一行一条;没有 → 空数组。 */
  content: string[];
}

/** 接口的一页。`scannedTo`:翻到一次能查的上限时停在的时刻 —— 这一页可能不满甚至是空的,而更早的还没看。 */
export interface PlayerBetsPage { items: PlayerBetItem[]; next: string | null; scannedTo: string | null }

export function profitOf(amount: string, payout: string, group: BetGroup | null, payoutZeroedOnRefund: boolean): string | null {
  if (group === null || group === 'pending') return null;
  if (group === 'refund' && payoutZeroedOnRefund) return null;
  return fromMinorUnits(toMinorUnits(payout, ACCOUNT_CURRENCY) - toMinorUnits(amount, ACCOUNT_CURRENCY), ACCOUNT_CURRENCY);
}

// ── 投注内容(供应商给的是外部文字:只当纯文字,限长)─────────────────────────────

export const CONTENT_MAX_CHARS = 80;
export const CONTENT_MAX_LINES = 10;

/** 外部文字 → 一行安全的短文字:去掉控制符、零宽符与改变书写方向的符号,空白并成一个,超长截断。空 → null。 */
export function plainText(raw: string | null | undefined, max = CONTENT_MAX_CHARS): string | null {
  const s = (raw ?? '').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s;
}

/** 太多注时只列前几条,并说清一共几注。 */
export function capLines(lines: readonly string[]): string[] {
  return lines.length > CONTENT_MAX_LINES ? [...lines.slice(0, CONTENT_MAX_LINES), `等 ${lines.length} 注`] : [...lines];
}

/** 供应商随下注传来的一注(对阵 · 玩法 · 选项 · 赔率 / 每线注额)。对局画面链接不显示。 */
export function legLine(leg: RoundInfoLeg): string | null {
  const odds = oddsLine(leg);
  return plainText([
    matchKind(leg) === 'text' ? leg.match : null, leg.betType, leg.selection, linesLine(leg), odds ? `赔率 ${odds}` : null,
  ].filter(Boolean).join(' · '));
}

/** 供应商注单里的一注(押注类型 · 内容 · 赔率,原样)。 */
export function orderLine(o: { betType: string | null; betValue: string | null; odds: string | null }): string | null {
  if (!o.betType && !o.betValue) return null;
  return plainText([o.betType, o.betValue, o.odds ? `赔率 ${o.odds}` : null].filter(Boolean).join(' · '));
}

const COIN: ReadonlyMap<unknown, string> = new Map([['heads', '正面'], ['tails', '反面']]);
const RISK: ReadonlyMap<unknown, string> = new Map([['low', '低'], ['medium', '中'], ['high', '高']]);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 自研游戏玩家选了什么。认不出的一律空(不猜)。 */
export function inhouseContent(game: string, params: unknown): string[] {
  const p = asObj(params);
  const target = num(p.target);
  if (game === 'dice' && target !== null && (p.direction === 'over' || p.direction === 'under')) return [`点数${p.direction === 'over' ? '大于' : '小于'} ${target}`];
  if (game === 'limbo' && target !== null) return [`目标倍数 ${target}`];
  const side = COIN.get(p.side), risk = RISK.get(p.risk), rows = num(p.rows);
  if (game === 'coinflip' && side) return [side];
  if (game === 'plinko' && rows !== null && risk) return [`${rows} 行 · ${risk}风险`];
  return [];
}

// ── 列表里那条「还没查完」───────────────────────────────────────────────────────

/**
 * 三方注单一次只翻得到有限的量(`SUPPORT_SCAN_MAX_BATCHES`),按状态筛时可能翻完一段一条都没对上。
 * 这时把「查到哪了」作为一条**占位条目**跟在这一页后面:它跟着列表状态走,快速切筛选时不会串到别的筛选上。
 */
export interface BetScanMark { id: string; scannedTo: string }
export type BetListItem = PlayerBetItem | BetScanMark;
export const isScanMark = (x: BetListItem): x is BetScanMark => 'scannedTo' in x;

export function listPageOf(d: PlayerBetsPage): { items: BetListItem[]; next: string | null } {
  return { items: d.scannedTo && d.next ? [...d.items, { id: `scan-${d.next}`, scannedTo: d.scannedTo }] : d.items, next: d.next };
}

/** 页面该画什么:真正的记录 + 末尾是不是停在「还没查完」。「没有记录」只在一条都没有**而且**后面也没有了时才说。 */
export function betListView(items: readonly BetListItem[], hasMore: boolean): { bets: PlayerBetItem[]; scannedTo: string | null; empty: boolean } {
  const bets = items.filter((x): x is PlayerBetItem => !isScanMark(x));
  const last = items[items.length - 1];
  return { bets, scannedTo: hasMore && last && isScanMark(last) ? last.scannedTo : null, empty: bets.length === 0 && !hasMore };
}
