/**
 * 后台「游戏注单」页的**口径纯层**(无 IO、无 `server-only`)。
 *
 * PRD `docs/prd/2026-09-07-rounds-columns-drawer.md`。这一层管三件"能把话说错"的事:
 * 一局是赢是输、净盈亏是多少、筛选参数怎么解;都能被逐条断言。
 *
 * ⚠️ **不许 import prisma / server-only**:`adminRoundList.ts` 顶着 prisma,
 * 判定留在那里就只能 grep 源码(纪律 ②ˣ:grep 证明得了符号出现过,证明不了它此刻指什么)。
 * 承重函数长在带 `server-only` 的文件里 = 零单测且不报错(纪律 ②ᶜ)。
 */
import { siteDate } from './siteTime';
import { ACCOUNT_CURRENCY, isSupportedCurrency } from './money';
import { formatRoundNo } from './roundNoSpec';

/** 默认时间窗:最近 7 天(含今天)。**三处共用这一个常量** —— 接口、查询表单预填、首屏直出。 */
export const ROUNDS_DEFAULT_DAYS = 7;

/**
 * 注单导出 CSV 单次的硬上限。
 *
 * **不是性能调优,是防误操作**:没有上限时,运营把时间窗拉成「全部」就会把整张
 * `ProviderTransaction`(本库增长最快的表之一)折叠进内存。上限撞到时**要明说**,
 * 不许静默截断 —— 静默截断的形态是「导出来只有一部分,而看的人以为那就是全部」。
 * (2026-09-15 T04 从 `adminRoundExport` 搬来:页面要在客户端读它,那个文件客户端引不动。)
 */
export const ROUNDS_EXPORT_MAX = 20000;

/**
 * 命中数超过上限时**拒绝导出**的那句话;不超返回 `null`(2026-09-15 T04 · 盘点 #4)。
 *
 * 原来的形态是「静默截断」,而且截得比上限还狠:导出经列表的分页解析,超过 100 就回落成 20,
 * 运营导出 54 局拿到 20 行、审计照记「导出成功」。现在导出不经分页解析(`listAdminRounds`
 * 的 `exportMax` 那一支),命中数超过上限就一行都不出,告诉运营收窄筛选。
 * 页面上的导出按钮与服务端拒绝读的是**同一句话** —— 页面按列表的命中数先置灰,接口照样再判一次。
 */
export function exportRefusal(total: number, max: number): string | null {
  if (total <= max) return null;
  return `本次筛选命中 ${total} 局,超过单次导出上限 ${max} 局,没有生成文件。请收窄时间或其他筛选条件后再导出。`;
}

/**
 * 查询表单预填 / 首屏直出用的默认日期区间(**租户时区**的本地日期串)。
 *
 * 为什么要有默认:不给的话第一屏要对全表算总数,而这张表是全库增长最快的之一。
 * 为什么是"串"不是时刻:传给后端的一律是 `YYYY-MM-DD`,由后端按租户时区换算(ADR-42)。
 * 在前端换成 ISO 是错的 —— 那按浏览器时区算,运营在别的时区打开就看到偏移的数据。
 */
export function defaultRoundsRange(now: Date, tzOffsetMin: number): { from: string; to: string } {
  const to = siteDate(now, tzOffsetMin);
  const from = siteDate(new Date(now.getTime() - (ROUNDS_DEFAULT_DAYS - 1) * 86_400_000), tzOffsetMin);
  return { from, to };
}

// ── 注单状态 ────────────────────────────────────────────────────────────────
/**
 * 一局的状态键。文案与颜色在 `components/admin` 的 `STATUS_TAGS`(全后台同状态同色同文案)。
 *
 * **赢/平/输的判据是「派彩 vs 投注」,不是「派彩 > 0」。** 派彩含本金:Plinko 下注 10.00
 * 派彩 3.00 是 0.3 倍,玩家实际亏 7.00。按「派彩 > 0」判会说成赢 —— 2026-08-10 生产实机
 * 撞到过(AI 客服把玩家连亏三把全报成赢,而账户是少的),口径的唯一定义在
 * `supportDataShape.settledOutcomeLabel`,那边给玩家看的文案与这里的标签**逐字相同**
 * (`test/adminRoundSpec.test.ts` 钉住 —— 两处各写一份文案必漂,而漂了没有任何东西会红)。
 */
export type RoundStatusKey =
  | 'ROUND_WIN' | 'ROUND_DRAW' | 'ROUND_LOSE' | 'ROUND_VOID' | 'ROUND_REFUNDED'
  /**
   * **还没有下文**(2026-09-08,战役「注单编号与状态」T02,裁决 G/D-105)。
   *
   * 加它之前,一局三方注单的派彩没到 = 派彩 0 < 投注 → 按赢输判**显示成「已结算 · 输」**。
   * 「输了」与「对方还没给下文」这一页分不出来,而客服正照着它跟玩家说话。
   *
   * ⚠️ **只有三方有这一档**:自研局是同一个事务里下注 + 结算,不存在「还没有下文」。
   * 判据不在这里 —— 在 `pendingRoundsSpec.awaitingSettlement`,与平台悬单表**共用一个谓词**
   * (两处各拼一遍的话漂了不会有任何东西红)。本层只负责把那个布尔翻成状态键。
   */
  | 'ROUND_PENDING';

export interface RoundOutcomeInput {
  source: 'inhouse' | 'provider';
  /** 自研局的 `RoundStatus`(SETTLED | VOID);三方没有这一列,传 undefined。 */
  status?: string | null;
  /** 三方局是否发生过退还本金 / 回滚;自研没有这个概念。 */
  refunded?: boolean;
  /**
   * 三方局**还在等下文吗**(`pendingRoundsSpec.awaitingSettlement` 的结果)。
   * 自研局不传 —— 它没有这一档。
   *
   * ⚠️ 收**布尔**而不是收原始输入,是为了让 SQL 那条路也能喂进来:三方注单页
   * 走裸 SQL 聚合(`providerRoundsSql`),算不动 JS 谓词。两条路算出来的必须是同一个值,
   * `test/adminRoundSpec.test.ts` 拿同一批行形状喂两侧对账。
   */
  awaiting?: boolean;
  betCents: bigint;
  payoutCents: bigint;
}

export function roundStatusKey(r: RoundOutcomeInput): RoundStatusKey {
  // 顺序承重:作废与退款**排在赢输前面** —— 一笔全额退款的局 payout == bet,
  // 按赢输判会显示成「平局」,而它根本没成局。
  if (r.source === 'inhouse' && r.status === 'VOID') return 'ROUND_VOID';
  if (r.source === 'provider' && r.refunded) return 'ROUND_REFUNDED';
  // 「还没有下文」排在赢输**前面**:没到的派彩是 0,按赢输判必然落进「输」——
  // 那正是这一档要消灭的那句错话。(有退款/派彩的局 `awaiting` 本来就是 false,
  // 所以它排在退款之后不影响结果,顺序按「先看有没有结论」读下来更顺。)
  if (r.source === 'provider' && r.awaiting) return 'ROUND_PENDING';
  if (r.payoutCents > r.betCents) return 'ROUND_WIN';
  if (r.payoutCents === r.betCents) return 'ROUND_DRAW';
  return 'ROUND_LOSE';
}

/** 净盈亏(站在玩家一侧):派彩 − 投注。正数 = 玩家赢。 */
export function netCents(betCents: bigint, payoutCents: bigint): bigint {
  return payoutCents - betCents;
}

/**
 * 状态列上**实际画出来的那个标签**的键(`STATUS_TAGS` 的键)。
 *
 * 比 `RoundStatusKey` 多一档 `ROUND_PENDING_OVERDUE`:它**不是**一局的状态(那一局的状态仍是
 * 「待结算」),是「待结算」久到该有人查时的黄色变体(裁决 G)。所以它不进 `RoundStatusKey` ——
 * 进了的话 `roundStatusKey` 就得知道阈值与此刻,而状态判定本来与时钟无关。
 */
export type RoundTagKey = RoundStatusKey | 'ROUND_PENDING_OVERDUE';

/** 状态列画哪个标签。表格渲染与筛选口径都从这里取 —— 两处各写一遍的话,标签与筛选会对不上。 */
export function roundTagKey(statusKey: RoundStatusKey, pendingOverdue: boolean): RoundTagKey {
  return statusKey === 'ROUND_PENDING' && pendingOverdue ? 'ROUND_PENDING_OVERDUE' : statusKey;
}

/**
 * 注单状态标签的**文案本体**(2026-09-15,战役「三方游戏修复」T04 · 盘点 #9)。
 *
 * 原来这几句话只写在 `components/admin` 的 `STATUS_TAGS` 里 —— 那是 `'use client'` 模块,
 * 服务端的导出接口 import 它拿到的是客户端引用代理,不是这张表。于是 CSV 的「状态」列
 * 只能输出英文键 `ROUND_LOSE`。现在文案住在这个纯层,**`STATUS_TAGS` 的 `ROUND_*` 各项
 * 直接读这里**(颜色仍在那边),导出也读这里 —— 页面状态列与 CSV 是同一句话,只有一份。
 *
 * 类型是 `Record<RoundTagKey, …>`:状态键加一档而这里没跟上 → **编译不过**。
 * ⚠️ 赢 / 平 / 输 / 待结算 / 已退款与 AI 客服对玩家说的那句**逐字相同**(`supportDataShape`),
 * `test/adminRoundSpec.test.ts` ② 与 `test/supportProviderRounds.test.ts` B1 逐档钉着。
 */
export const ROUND_TAG_TEXT: Readonly<Record<RoundTagKey, string>> = {
  ROUND_WIN: '已结算 · 赢',
  ROUND_DRAW: '已结算 · 平局',
  ROUND_LOSE: '已结算 · 输',
  ROUND_VOID: '已作废',
  ROUND_REFUNDED: '已退款',
  ROUND_PENDING: '待结算',
  ROUND_PENDING_OVERDUE: '待结算 · 超时',
};

/**
 * 三方局派彩恰好等于投注时,**不说「平局」,说「已结算」**(2026-09-15,指挥官裁定 D-272,
 * 战役「三方游戏修复」T04 续)。
 *
 * T04 开工取证:cryptogame 与 EliteHubz 两家协议**都没有和局 / tie / push 一类标记**——
 * 今天的「平局」是拿「派彩 = 投注」猜出来的。D-247 已定「三方无对方标记时不许判和局」,
 * 只改这里(纯层的判据)不够 —— `ROUND_TAG_TEXT` 是自研与三方**共用**的一张 `Record`,
 * 一个键装不下两种文案。继续用同一句「已结算 · 平局」会造出「同一件事两套说法」
 * (合入清单第六条明确要拦的形态):后台按 D-247 该说「已结算」,AI 客服若还读旧值就说「平局」,
 * 玩家两边听到的不一样。
 *
 * 自研局的 `payout === bet` 是同一笔事务里下注 + 结算算出来的真实规则(退回本金确有其事),
 * **不受影响**,继续显示「已结算 · 平局」。
 */
export const PROVIDER_SETTLED_LABEL = '已结算';

/**
 * 状态标签**给谁看要分来源**(2026-09-15,D-272)。**不新增状态档**——`RoundTagKey` /
 * `STATUS_TAGS` / `ROUND_TAG_TEXT` 的形状都不变,颜色仍取 `ROUND_DRAW` 那一档的颜色,
 * 只在这个函数里按来源换文案。**三处消费方都必须调它,不许各判一次**:
 * 注单页状态列(`RoundsTable`)· CSV 导出(`adminRoundExport`)·
 * AI 客服 `supportDataShape.PROVIDER_ROUND_STATUS_LABEL`(那张表本就三方专属,
 * 直接把 `ROUND_DRAW` 那一项的值换成这个函数在 `'provider'` 下的产出,不必再调用它)。
 * 各判一次的形态是「玩家一边听 AI 说已结算、一边在后台/导出看到平局」,同一局两处说法不同。
 */
export function roundTagText(source: 'inhouse' | 'provider', tagKey: RoundTagKey): string {
  if (tagKey === 'ROUND_DRAW' && source === 'provider') return PROVIDER_SETTLED_LABEL;
  return ROUND_TAG_TEXT[tagKey];
}

/**
 * 状态筛选的取值。`''` = 不筛。
 *
 * **取值就是标签键**(2026-09-10,裁决 D-116):运营在状态列上看到什么标签,就能筛出什么标签。
 * 所以「待结算」与「待结算 · 超时」是**两档互斥**的筛选 —— 选「待结算」只出蓝的(还在等、未超时),
 * 选「待结算 · 超时」只出黄的(还在等、已超时),两者并集 = 全部还在等的局。
 * 类型用 `RoundTagKey` 而不是另起一组字面值:筛选值与标签键同一组词,就不会有「能筛不能看」或反过来。
 */
export type RoundStatusFilter = '' | RoundTagKey;

const STATUS_FILTER_VALUES: readonly RoundTagKey[] = [
  'ROUND_WIN', 'ROUND_DRAW', 'ROUND_LOSE', 'ROUND_VOID', 'ROUND_REFUNDED', 'ROUND_PENDING', 'ROUND_PENDING_OVERDUE',
];

export function isRoundStatusFilter(v: string): v is RoundTagKey {
  return (STATUS_FILTER_VALUES as readonly string[]).includes(v);
}

/**
 * 状态筛选对**自研 / 三方**的适用面。
 *
 * 「已作废」只有自研有(`RoundStatus.VOID`),「已退款」只有三方有(退还本金 / 回滚)——
 * 选了其中一个,另一源要**整源跳过**而不是拿它去筛。不跳的话另一源会按赢输判定
 * 漏进来一批完全不该出现的行,而两边代码单看都对。
 */
export function statusAppliesTo(f: RoundStatusFilter, source: 'inhouse' | 'provider'): boolean {
  if (f === '') return true;
  if (f === 'ROUND_VOID') return source === 'inhouse';
  if (f === 'ROUND_REFUNDED') return source === 'provider';
  // 「待结算」同理只有三方有 —— 自研局在同一个事务里下注 + 结算,不存在还没有下文。
  // 不整源跳过的话,筛「待结算」会把一批自研局按赢输判漏进来,而两边代码单看都对。
  if (f === 'ROUND_PENDING') return source === 'provider';
  // 「待结算 · 超时」是同一档的黄色变体,适用面跟着「待结算」走(D-116)。
  if (f === 'ROUND_PENDING_OVERDUE') return source === 'provider';
  return true;
}

/**
 * 这一局**等得已经该有人去查了吗**(2026-09-08,裁决 G)。
 *
 * 「待结算」与「久到该有人查」是两件事,**不合成一个样子**:合了之后正常在途的
 * 和真出事的长得一样,而一页里只要有一行永远黄着,整页就没人看了。
 * 所以「待结算」是状态档(蓝),超时只是在它上面**额外标黄**。
 *
 * 阈值直接用既有的那个(平台级 `pendingRoundHours`,PO 2026-09-05 拍板不给租户覆盖),
 * **不新开一个配置项** —— 两个阈值各配一半比一个更糟。
 *
 * @param firstBetAt 这一局**最早**那笔下注的时刻(不是最后活动时刻:先押的那笔卡得最久)
 */
export function pendingOverdue(firstBetAt: Date | null, now: Date, pendingRoundHours: number): boolean {
  return pendingOverdueAt(firstBetAt, pendingOverdueCutoff(now, pendingRoundHours));
}

/**
 * **「到点了吗」的边界只在这里比一次**(2026-09-15 T04 · D-121):`firstBetAt <= cutoff` 算超时。
 *
 * 原来有两份:注单页 `pendingOverdue` 用 `>=`(刚好到点算超时),平台悬单表的折叠用
 * `firstBetAt < cutoff`(刚好到点**不**算)—— 差一毫秒,同一局在两个页面上结论相反。
 * 现在注单页(`pendingOverdue`)、SQL 版(`overdueExpr` 的 `<=`)、悬单表折叠
 * (`pendingRoundsSpec.foldPendingRounds`)都落到这一个比较上。
 */
export function pendingOverdueAt(firstBetAt: Date | null, cutoff: Date): boolean {
  if (!firstBetAt) return false;
  return firstBetAt.getTime() <= cutoff.getTime();
}

/**
 * `pendingOverdue` 换成「一个时刻」的写法,给 SQL 侧用:
 * **`pendingOverdue(t, now, h)` ⟺ `t <= pendingOverdueCutoff(now, h)`**(刚好等于阈值算超时)。
 *
 * 为什么要有它:「待结算 · 超时」要能单独筛(D-116),筛选只能在 SQL 里做,
 * 而 SQL 比的是时间列。边界若在两侧各写一遍(一边 `>=` 一边 `>`),刚好卡在阈值上的局
 * 会在列表里显示成黄的、却筛不出来 —— 所以阈值怎么变成时刻只许有这一处,
 * `test/adminRoundSpec.test.ts` 在边界两侧逐毫秒钉住它与 `pendingOverdue` 等价,
 * `scripts/e2e-rounds-fold.ts` 再拿真库在阈值 ±1 分钟处对账。
 */
export function pendingOverdueCutoff(now: Date, pendingRoundHours: number): Date {
  return new Date(now.getTime() - pendingRoundHours * 3_600_000);
}

// ── 玩家列 ──────────────────────────────────────────────────────────────────
/**
 * 玩家编号未回填时的占位文案。**不许整行塌掉** —— 后台规范:一格里元素的数量不许随数据变,
 * 那是「整页看着乱」的头号根因(行高逐行不同,眼睛找不到稳定的行节奏)。
 * 文案与用户列表那一处相同。
 */
export const PLAYER_NO_UNASSIGNED = '编号未分配';

/**
 * 三方局关联不到用户时的文案。改之前这里回落成 `userId`(一串 cuid),
 * 运营看不懂那是什么,只会当成数据坏了。
 */
export const PLAYER_UNKNOWN = '(查不到该玩家)';

// ── 注单号(战役「注单编号与状态」T06)────────────────────────────────────────
/**
 * 这一局没有注单号时的占位(PRD §4 I)。与玩家编号的占位**同一句话** —— 运营在一页里
 * 看到两处「编号未分配」,说的是同一类事(这个编号还没发给它)。
 *
 * 三个露出面(后台注单页 · 六合彩注单页 · 360 抽屉)共用这一个常量。
 */
export const ROUND_NO_UNASSIGNED = '编号未分配';

/**
 * 注单号那一格**显示什么**:有号 → 带分隔符(D-108);没号 → 占位。
 *
 * ⚠️ **没号时绝不回退显示别的 id**(本地局 id / 对方局号)—— 那会让运营把一个 25 位 cuid
 * 当注单号抄给客服,客服按号查不到,而页面看起来一切正常。对方局号在详情抽屉里,单独一行、写明口径。
 */
export function roundNoText(no: string | null | undefined): string {
  return no ? formatRoundNo(no) : ROUND_NO_UNASSIGNED;
}

/**
 * 「注单号 / 局号」那个框**要查什么**(D-133)。
 *
 * - `ref`:按对方局号 / 本地局 id 精确查(改版前的行为)。输入不像注单号、**或者像但这个租户里
 *   没有这个号**,都落在这一档 —— 对方的局号也可能恰好是 16 位数字,把它当成「查无此号」挡掉
 *   就是能力消失(D-133 ①)。
 * - `inhouse` / `provider`:注单号反查到了那一局,只查那一局。三方的锚是 `providerRoundKey`,
 *   而列表行键就是 `provider:<那个键>`,所以拆锚与拆行键是同一个函数(`parseRoundKey`)。
 * - `elsewhere`:号是真的,但属于别的线(六合彩)——这一页没有它,结果必须是空,**不许回落成"不筛"**。
 */
export type RoundSearch =
  | { kind: 'none' }
  | { kind: 'ref'; ref: string }
  | { kind: 'inhouse'; id: string }
  | { kind: 'provider'; round: { provider: string; userId: string; gameCode: string; roundId: string } }
  | { kind: 'elsewhere' };

/** @param hit 查号层 `anchorOfRoundNo` 的结果;输入不像注单号时调用方传 `null`。 */
export function roundSearchOf(input: string, hit: { source: string; anchorKey: string } | null): RoundSearch {
  const q = input.trim();
  if (!q) return { kind: 'none' };
  if (!hit) return { kind: 'ref', ref: q };
  if (hit.source === 'INHOUSE') return { kind: 'inhouse', id: hit.anchorKey };
  if (hit.source === 'PROVIDER') {
    const p = parseRoundKey(`provider:${hit.anchorKey}`);
    if (p && p.source === 'provider') {
      return { kind: 'provider', round: { provider: p.provider, userId: p.userId, gameCode: p.gameCode, roundId: p.roundId } };
    }
  }
  return { kind: 'elsewhere' };
}

// ── 筛选参数 ────────────────────────────────────────────────────────────────
export interface RoundsQuery {
  /** 一级分类 id;`''` = 不筛。 */
  category: string;
  /** 合并轴(厂商 / 自建二级)的控件取值;`''` 或 `'all'` = 不筛。拆分走 `vendorAxisApply`。 */
  vendorAxis: string;
  /** 游戏名或代码,模糊。 */
  game: string;
  /** 用户名或玩家编号,文本。 */
  user: string;
  /** 注单号(带不带分隔符都行)或对方局号 / 本地局 id,精确。怎么查见 `roundSearchOf`。 */
  roundId: string;
  status: RoundStatusFilter;
  from: string | null;
  to: string | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 解析筛选参数。**认不出来的一律当「没筛」,不是报错也不是筛空** ——
 * 静默筛空的表现是运营分不出"没有这种数据"和"参数坏了"(与 `parseFundsPage` 同一条口径)。
 */
export function parseRoundsQuery(get: (key: string) => string | null | undefined): RoundsQuery {
  const text = (k: string) => (get(k) ?? '').trim();
  const day = (k: string) => { const v = text(k); return DAY.test(v) ? v : null; };
  const status = text('status');
  const axis = text('vendorAxis');
  return {
    category: text('category'),
    vendorAxis: axis === 'all' ? '' : axis,
    game: text('game'),
    user: text('user'),
    roundId: text('roundId'),
    status: isRoundStatusFilter(status) ? status : '',
    from: day('from'),
    to: day('to'),
  };
}

/** 把解析好的筛选塞回查询串(客户端用)。**空值不塞** —— 后端对认不出的值一律当"没筛"。 */
export function applyRoundsQuery(params: URLSearchParams, q: RoundsQuery): URLSearchParams {
  if (q.category) params.set('category', q.category);
  if (q.vendorAxis) params.set('vendorAxis', q.vendorAxis);
  if (q.game) params.set('game', q.game);
  if (q.user) params.set('user', q.user);
  if (q.roundId) params.set('roundId', q.roundId);
  if (q.status) params.set('status', q.status);
  return params;
}

export const EMPTY_ROUNDS_QUERY: RoundsQuery = {
  category: '', vendorAxis: '', game: '', user: '', roundId: '', status: '', from: null, to: null,
};

// ── 行键 ────────────────────────────────────────────────────────────────────
/**
 * 列表行键 → 详情要查什么。
 *
 * 自研:`inhouse:<GameRound.id>`。
 * 三方:`provider:<providerRoundKey>`,而键 = `provider|userId|gameCode??''|roundRef??txRef`。
 *
 * ⚠️ **按前三个分隔符切,最后一段整体当局号** —— `providerRoundKey` 的注释写明前三段
 * (供应商名 / cuid / 平台游戏码)都不含 `|`,而**对方的局号可能带 `|`**。
 * 用 `split('|')` 取第 4 段的话,带分隔符的局号会被从中间截断,查出来是空的。
 */
export type ParsedRoundKey =
  | { source: 'inhouse'; id: string }
  | { source: 'provider'; provider: string; userId: string; gameCode: string; roundId: string }
  | null;

export function parseRoundKey(key: string): ParsedRoundKey {
  if (key.startsWith('inhouse:')) {
    const id = key.slice('inhouse:'.length);
    return id ? { source: 'inhouse', id } : null;
  }
  if (!key.startsWith('provider:')) return null;
  const rest = key.slice('provider:'.length);
  const i1 = rest.indexOf('|');
  if (i1 < 0) return null;
  const i2 = rest.indexOf('|', i1 + 1);
  if (i2 < 0) return null;
  const i3 = rest.indexOf('|', i2 + 1);
  if (i3 < 0) return null;
  const provider = rest.slice(0, i1);
  const userId = rest.slice(i1 + 1, i2);
  const gameCode = rest.slice(i2 + 1, i3);
  const roundId = rest.slice(i3 + 1);
  if (!provider || !userId || !roundId) return null;
  return { source: 'provider', provider, userId, gameCode, roundId };
}

/**
 * 注单行上记的币种 → **展示用的币种**。
 *
 * ── 为什么需要这一层(2026-09-13 实撞,整页白屏)──────────────────────────
 * 注单行的 `currency` 记的是**供应商侧的结算币种**:`ProviderTransaction.currency` 写的是
 * 各家在平台后台配的那个 currency(cryptogame 配 USD、EliteHubz staging 配 MYR),
 * 而同一行的 `amount` 记的是**已经记进我方账本的那个数**(结算币最小单位,见
 * 各家 `integrations/<供应商>/wallet.ts` 里 `postJournal` 的 posting 与 `providerTransaction.create`
 * 用的是同一个 `amount`)。两者拼在一起是一个**不成立的金额**。
 *
 * 展示层拿这个币种去查小数位时,`currencyMeta('MYR')` 抛 `Unsupported currency` ——
 * 而它抛在服务端组件里,后果是 `/admin/rounds` **整页 500**:EliteHubz 第一笔真注单
 * 落库那一刻起这一页就死了,且会一直死到那笔注单滑出所选时间窗。
 *
 * ── 口径:本平台只有一种结算币种,供应商侧与它 1:1(PO 2026-09-13 拍板)──────
 * 所以认不出的币种一律回落成结算币种 —— 金额按它的刻度算、也按它标注。
 * **回落只救认不出的那一档**:认得出的原样留着,免得把本来就对的行改写掉。
 *
 * ⚠️ **绝不把 `money.ts` 的 `currencyMeta` 改成 fail-soft。** 那个函数在充提与账本路径上
 * 同样被调用(全仓 114 处),那些地方「认不出就抛」是**对的**(fail-closed)——
 * 把核心改软等于拿一个展示问题去换资金路径上的静默错误。修在展示这一侧。
 *
 * ⚠️ **更坏的一种形态本条没有覆盖**:如果某家供应商配的币种恰好**在**我们表里、
 * 但小数位不同(日元 0 位),这里会原样放行,而金额会**静默显示错 100 倍**、零报错。
 * 今天不会发生(只有一种结算币种),接第二种计价货币那天要回来重审这一条。
 */
export function roundDisplayCurrency(recorded: string | null | undefined): string {
  return recorded && isSupportedCurrency(recorded) ? recorded : ACCOUNT_CURRENCY;
}
