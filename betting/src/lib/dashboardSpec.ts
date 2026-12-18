/**
 * 租户概览页的**口径纯层**(2026-08-11)。无 IO、无 `server-only` ——
 * 后者会让 import 它的测试文件整个中止(纪律 ②ᶜ),而这里全是决定页面显示什么数字的判定。
 *
 * 设计稿:`docs/prototypes/2026-08-11-tenant-dashboard.html`(v5,用户 5 轮评审定稿)。
 *
 * ── 这一层回答三个问题 ────────────────────────────────────────────────────
 * ① **「今天」和「昨天同时段」各是哪段时间**(按租户时区,不按服务器时区);
 * ② **环比怎么算**,分母为 0 时说什么;
 * ③ **图表纵轴的刻度**取多少。
 */

import { tzDayStartUtc } from './reportWindow';

// ── ① 时间窗口 ──────────────────────────────────────────────────────────────

export interface Window { from: Date; to: Date }

/**
 * 租户时区里「今天 00:00」对应的 UTC 时刻。
 *
 * 做法是把 UTC 时刻平移到租户本地,截断到日,再平移回去。**不能用服务器时区**:
 * 服务器在 UTC 而租户默认 UTC+8 时,北京时间凌晨 1 点会被算成前一天,
 * 于是「今日 GGR」在每天早上 8 点之前显示的是昨天的数 —— 而且不会报错。
 *
 * **实现在 `reportWindow.tzDayStartUtc`,这里只是转发** —— 2026-08-11 报表也统一到
 * 同一把尺子之后,「租户时区的日界」在库里只许有一份实现(数同类)。
 */
export function tenantDayStart(now: Date, tzOffsetMin: number): Date {
  return tzDayStartUtc(now, tzOffsetMin);
}

/**
 * 「今天到现在」与「昨天同一钟点为止」两个窗口。
 *
 * **环比必须比同时段**(2026-08-11 用户拍板)。拿「今天半天」比「昨天全天」的话,
 * 白天看环比永远是跌的 —— 那不是业务信号,是口径造出来的假象,
 * 而运营会据此在中午做决策。与纪律里「周期键必须锚在日历边界」是同一条的另一面:
 * **两个被比较的窗口,长度必须由同一个规则决定。**
 */
export function todayVsYesterday(now: Date, tzOffsetMin: number): { today: Window; yesterday: Window } {
  const t0 = tenantDayStart(now, tzOffsetMin);
  const elapsedMs = now.getTime() - t0.getTime();
  const y0 = new Date(t0.getTime() - 86_400_000);
  return {
    today: { from: t0, to: now },
    yesterday: { from: y0, to: new Date(y0.getTime() + elapsedMs) },
  };
}

/**
 * 租户时区里的 `HH:mm`。动态流的时刻、页头的「截至 14:32」都用它。
 *
 * **不能用 `fmtDateTime`** —— 那一族读的是**服务器**本地时区,而这一页所有「今日」
 * 都是按租户时区切的:两者混用时,页头写着「截至 14:32」而动态流第一条是 06:21,
 * 看起来像数据延迟了 8 小时。
 */
export function hhmmInTz(at: Date, tzOffsetMin: number): string {
  const s = new Date(at.getTime() + tzOffsetMin * 60_000);
  return `${String(s.getUTCHours()).padStart(2, '0')}:${String(s.getUTCMinutes()).padStart(2, '0')}`;
}

/** 时区标签 `UTC+8` / `UTC-5:30`。写在页头,否则运营无从判断这些数是按谁的一天切的。 */
export function tzLabel(tzOffsetMin: number): string {
  const sign = tzOffsetMin < 0 ? '-' : '+';
  const abs = Math.abs(tzOffsetMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

// ── ② 环比 ─────────────────────────────────────────────────────────────────

export type DeltaTone = 'up' | 'down' | 'flat';
export interface Delta {
  /** 页面上那句话。已经是人话,组件直接渲染,不再二次拼接。 */
  text: string;
  /** 颜色档。**语义色由调用方决定是否使用** —— 提现变多不是坏事,那一格恒 flat。 */
  tone: DeltaTone;
}

/**
 * 百分比环比。**分母为 0 时不算百分比** —— 昨天 0、今天 100,算出来是 ∞ 或 100%,
 * 两个都是假的;直接说「昨天同时段无数据」才是事实。
 *
 * `neutral=true` 时恒返回 flat 灰:用于「提现」这类**多了不代表好**的指标。
 */
export function pctDelta(today: number, yesterday: number, opts: { neutral?: boolean } = {}): Delta {
  if (yesterday === 0) {
    if (today === 0) return { text: '与昨天同时段持平', tone: 'flat' };
    return { text: '昨天同时段无数据', tone: 'flat' };
  }
  const pct = Math.round(((today - yesterday) / Math.abs(yesterday)) * 100);
  const arrow = pct > 0 ? '▲' : pct < 0 ? '▼' : '—';
  const tone: DeltaTone = opts.neutral || pct === 0 ? 'flat' : pct > 0 ? 'up' : 'down';
  return { text: `${arrow} ${Math.abs(pct)}%`, tone };
}

/** 计数类环比(笔数/人数):差值比百分比好懂 —— 「多 2 笔」比「多 50%」有用。 */
export function countDelta(today: number, yesterday: number, unit: string, opts: { neutral?: boolean } = {}): Delta {
  const d = today - yesterday;
  if (d === 0) return { text: '与昨天同时段持平', tone: 'flat' };
  const arrow = d > 0 ? '▲' : '▼';
  const tone: DeltaTone = opts.neutral ? 'flat' : d > 0 ? 'up' : 'down';
  return { text: `${arrow} ${Math.abs(d)} ${unit}`, tone };
}

/**
 * 玩家名脱敏 `pl***88`。概览页是**开着放在办公桌上的一页**,不该把完整账号铺在上面;
 * 要看是谁,点进去(每一行都是链接)。
 *
 * 短名字不做「留头留尾」—— 3 个字符的名字留头留尾等于没脱敏。
 */
export function maskName(name: string): string {
  const s = (name ?? '').trim();
  if (s.length <= 2) return '**';
  if (s.length <= 5) return `${s.slice(0, 1)}***`;
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

// ── ③ 图表纵轴 ─────────────────────────────────────────────────────────────

/**
 * 纵轴刻度:把「最大值 ÷ 格数」向上取到一个好看的步长(1/2/2.5/5/10 × 10^n)。
 * 不取整的话轴标签会长成 `$1,283.57` 这种 —— 坐标轴的作用是**让人估量级**,
 * 精确值归悬停浮窗。
 *
 * 全为 0 时返回步长 1,避免除零把整条线画到 NaN(空数据下页面会整片空白且无报错)。
 */
export function niceStep(rawMax: number, grids = 4): number {
  const target = rawMax / grids;
  if (!Number.isFinite(target) || target <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(target)));
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (m * pow >= target) return m * pow;
  }
  return 10 * pow;
}

// ── ④ 待办排序 ─────────────────────────────────────────────────────────────

/** 待办项。`count === 0` 的**不渲染** —— 一排 0 会让真正要处理的那条淹掉。 */
export interface TodoItem {
  key: string;
  label: string;
  /** 一句上下文:等了多久 / 合计多少 / 具体是哪几类。没有它,一个数字说明不了紧急度。 */
  hint: string;
  count: number;
  href: string;
  /** hot=钱在等人 · warm=风控 · cool=流程。颜色跟紧急度,不跟数值大小。 */
  tone: 'hot' | 'warm' | 'cool';
}

/**
 * 待办排序:**按「钱在等人」→「风控」→「流程」**,同档按登记顺序。
 * 不按数量排 —— 9 条风控告警排在 1 笔卡住的提现前面,会让运营先去点最不急的那个。
 */
const TONE_RANK: Record<TodoItem['tone'], number> = { hot: 0, warm: 1, cool: 2 };
export function orderTodos(items: TodoItem[]): TodoItem[] {
  return items
    .filter((t) => t.count > 0)
    .map((t, i) => ({ t, i }))
    .sort((a, b) => TONE_RANK[a.t.tone] - TONE_RANK[b.t.tone] || a.i - b.i)
    .map((x) => x.t);
}

// ── ⑤ 页面的出口形状 ───────────────────────────────────────────────────────
//
// **为什么这几个 interface 长在这里,而不是长在取数层。**
// 概览页是客户端组件(要悬停浮窗),它必须 import 这些类型;而取数层 `tenantDashboard.ts`
// 顶上有 `import 'server-only'`,它的引用闭包一路连到 prisma。TypeScript 的
// `import type` 在类型检查里是会被擦掉的,但 `test/clientBundleSafety.test.ts`
// 按**引用闭包**走,不认这个区别 —— 而它不认是**对的**:一次生产停机就是
// 「客户端组件的闭包里混进 node: 模块」换来的,守卫宁可严也不能漏。
// 所以按既有先例(圈人维度清单)把形状放进这个零依赖叶子模块。
//
// 附带一条:**金额跨边界一律是字符串分**(组件用 `fmtUsd` 渲染)。BigInt 过不了
// RSC 边界,而转成 `number` 会在大额上悄悄丢精度 —— 只有图表坐标例外,那不是账。

export interface StatCell {
  /** 金额分,字符串。 */
  cents: string;
  delta: Delta;
}
export interface FeedItem {
  kind: 'win' | 'dep' | 'first' | 'reg';
  /** 已脱敏的玩家名;汇总行为 null。 */
  who: string | null;
  text: string;
  /** 金额分,字符串;没有金额(注册汇总)为 null。 */
  cents: string | null;
  /** 租户时区的 `HH:mm`;汇总行显示「汇总」。 */
  at: string;
}
export interface TopRow {
  userId: string;
  who: string;
  /** 第二行:主玩品类 · 价值档。 */
  note: string;
  /** 玩家净额分(正 = 玩家赢、我们付;负 = 玩家输、我们赚)。 */
  netCents: string;
  playerWon: boolean;
}
export interface HealthItem { tone: 'ok' | 'na' | 'warn'; name: string; text: string }
export interface Series { name: string; color: string; data: number[]; fill?: boolean }
export interface Chart { days: string[]; series: Series[] }

export interface TenantDashboard {
  tzText: string;
  asOf: string;
  onlineCount: number;
  ggr: StatCell & { marketingCents: string; marginCents: string };
  deposit: StatCell & { count: number };
  withdrawal: StatCell & { count: number };
  netDeposit: StatCell;
  active: { players: number; bets: number; delta: Delta };
  exposure: { pendingPayoutCents: string; lotteryOpenCents: string };
  todos: TodoItem[];
  feed: FeedItem[];
  top: TopRow[];
  health: HealthItem[];
  ggrChart: Chart;
  fundChart: Chart;
}
