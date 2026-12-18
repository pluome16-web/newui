import { Prisma } from '@prisma/client';

// 事件投递的扇出判定(战役「六合彩结算吞吐」T03 · PRD `2026-09-17-lottery-settle-throughput` §3.2)。
// **纯层**:无 IO、不挂 `server-only`,单测直接 import。
//
// ── 它解决什么 ────────────────────────────────────────────────────────────
// 六合彩每张注单结算都发一条 `bet.settled`(载荷 `result.drawId` 存在,下称「彩票逐注事件」)。
// 扇出原来只看事件类型:订阅了 `bet.settled` 的每个订阅者各写一行投递。而 `rebate-accrual`
// 收到彩票逐注事件是直接跳过的(六合彩返水按期在 `lottery.settled` 里算)—— 一期 5 万注就往
// 全站共用的投递队列里塞 5 万行白跑的任务,排在全站实时返水与投注类活动前面。
// 现在订阅者注册时**声明**收不收彩票逐注事件(`Subscriber.lotteryPerBet`),扇出按声明判定。
//
// ── 四处出口只调这里(少一处就是静默失效,守卫逐处各钉一条)─────────────────
//   写入端     `analyticsEvents.insert`          → fanOutTargets
//   补发写入端 `analyticsEvents.emitForBackfill` → fanOutTargets
//   补漏端     `promoBackfill.dispatchBackfillSweep`  → fanOutExclusionSql(**在 SQL 里**排除)
//   深回填     `promoBackfill.backfillSubscriberFrom` → fanOutExclusionSql
// 补漏必须在 SQL 里排除,不能查出来再在内存里过滤:补漏每轮每个(类型 × 订阅者)只取 500 行、
// 游标照样前进 —— 内存过滤的话,大期次的彩票逐注事件会永久占满这 500 个名额,真正漏投的
// 事件被挤掉、从此补不回来,而且零报错。
//
// ── 「彩票逐注事件」的判定全仓只有这一份 ─────────────────────────────────────
// TS(`isLotteryPerBetEvent`)与 SQL(`LOTTERY_PER_BET_SQL`)从同一组常量生成,
// 同一组样例(`FAN_OUT_SAMPLES`)同时喂 TS 单测与 betting_test 真库(`scripts/e2e-backfill.ts`)。
// 口径:`bet.settled` 且 `payload.result` 是对象、其 `drawId` 是**非空字符串**。
// 取窄不取宽(比「真值」窄):判错成彩票 = 声明不收的订阅者**少收**一行(对 rebate-accrual 就是
// 少计一笔返水,静默);判错成非彩票 = 多写一行、订阅者自己再跳过(无害)。两个方向代价不对称。

/** 彩票逐注事件所属的事件类型。 */
export const LOTTERY_PER_BET_EVENT = 'bet.settled';
const RESULT_KEY = 'result';
const DRAW_ID_KEY = 'drawId';

/** 订阅者对彩票逐注事件的声明:收 / 不收。 */
export type LotteryPerBetStance = 'receive' | 'skip';
export const LOTTERY_PER_BET_STANCES: readonly LotteryPerBetStance[] = ['receive', 'skip'];

/** 判定只用到订阅者的这三样;`promoDispatch.Subscriber` 结构上满足它。 */
export interface FanOutSubscriber {
  name: string;
  events: readonly string[];
  lotteryPerBet?: LotteryPerBetStance;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** 这条事件是不是彩票逐注事件。 */
export function isLotteryPerBetEvent(type: string, payload: unknown): boolean {
  if (type !== LOTTERY_PER_BET_EVENT || !isPlainObject(payload)) return false;
  const result = payload[RESULT_KEY];
  if (!isPlainObject(result)) return false;
  const drawId = result[DRAW_ID_KEY];
  return typeof drawId === 'string' && drawId !== '';
}

/**
 * 同一判定的 SQL 形态,**表别名固定为 `e`**(`"AnalyticsEvent" e`)。结果严格是 true / false:
 * `COALESCE(…, false)` 不能省 —— 缺 `drawId` 时 `jsonb_typeof` 返回 NULL,
 * 不收口的话 `NOT (NULL)` 仍是 NULL,那一行会被 WHERE 一起滤掉,
 * 于是「不是彩票逐注事件」的普通注单也补不回来(样例「result 里没有 drawId」钉着这一条)。
 */
export const LOTTERY_PER_BET_SQL: Prisma.Sql = Prisma.sql`(e.type = ${LOTTERY_PER_BET_EVENT} AND COALESCE(
  jsonb_typeof(e.payload -> ${RESULT_KEY}::text -> ${DRAW_ID_KEY}::text) = 'string'
  AND (e.payload -> ${RESULT_KEY}::text ->> ${DRAW_ID_KEY}::text) <> '', false))`;

/**
 * 注册时的声明校验:订阅了 `bet.settled` 的必须显式声明,不许靠默认值糊过去。
 * 返回 null = 合格;否则返回点名订阅者的报错文案。
 */
export function lotteryPerBetDeclarationError(sub: FanOutSubscriber): string | null {
  if (!sub.events.includes(LOTTERY_PER_BET_EVENT)) return null;
  if (sub.lotteryPerBet !== undefined && LOTTERY_PER_BET_STANCES.includes(sub.lotteryPerBet)) return null;
  return `订阅者 ${sub.name} 订阅了 ${LOTTERY_PER_BET_EVENT},必须声明 lotteryPerBet('receive' 收 / 'skip' 不收)`
    + ' —— 六合彩一期几万张注单各发一条,不声明就不知道该不该给它写投递行';
}

/**
 * 这个订阅者该不该收这条事件。
 * 声明缺失(只可能来自绕过注册闸的测试后门 `_registerUnsafeForTest`)按「收」处理:
 * 多写一行由订阅者自己跳过,少写一行是静默少发。
 */
export function receives(sub: FanOutSubscriber, type: string, payload: unknown): boolean {
  if (!sub.events.includes(type)) return false;
  if (sub.lotteryPerBet === 'skip' && isLotteryPerBetEvent(type, payload)) return false;
  return true;
}

/** 写入端:给定事件类型与载荷,返回应写投递行的订阅者。 */
export function fanOutTargets<S extends FanOutSubscriber>(type: string, payload: unknown, subs: readonly S[]): S[] {
  return subs.filter((s) => receives(s, type, payload));
}

/**
 * 补漏端 / 深回填:拼在「查缺投递行」SQL 的 WHERE 末尾(别名 `e`)。
 * 声明不收的订阅者 → ` AND NOT <彩票逐注判定>`;其余 → 空片段。
 */
export function fanOutExclusionSql(sub: FanOutSubscriber): Prisma.Sql {
  return sub.lotteryPerBet === 'skip' ? Prisma.sql` AND NOT ${LOTTERY_PER_BET_SQL}` : Prisma.empty;
}

/**
 * 守卫样例:同一组载荷同时喂 TS 单测(`test/dispatchFanOutSpec.test.ts`)与 betting_test 真库查询
 * (`scripts/e2e-backfill.ts`),两边逐条结论必须等于 `lotteryPerBet`。改判定口径时先改这里。
 */
export const FAN_OUT_SAMPLES: ReadonlyArray<{ label: string; type: string; payload: unknown; lotteryPerBet: boolean }> = [
  { label: '彩票逐注', type: 'bet.settled', payload: { game: 'hk6:tema', kind: 'inhouse', result: { drawId: 'draw-1', issue: '2026-076', play: 'tema', option: '07', outcome: 'WON' }, roundId: 'lb-1' }, lotteryPerBet: true },
  { label: '非彩票 bet.settled(自研)', type: 'bet.settled', payload: { game: 'dice', kind: 'inhouse', result: { roll: 42 }, roundId: 'gr-1' }, lotteryPerBet: false },
  { label: 'round.settled 带 drawId 也不算', type: 'round.settled', payload: { kind: 'provider', result: { drawId: 'draw-1' } }, lotteryPerBet: false },
  { label: 'lottery.settled(整期事件)', type: 'lottery.settled', payload: { lotteryCode: 'hk6', drawId: 'draw-1', betCount: 3 }, lotteryPerBet: false },
  { label: 'result 为 null', type: 'bet.settled', payload: { game: 'dice', kind: 'inhouse', result: null }, lotteryPerBet: false },
  { label: 'result 里没有 drawId', type: 'bet.settled', payload: { game: 'limbo', kind: 'inhouse', result: { multiplier: 1.98 } }, lotteryPerBet: false },
  { label: '载荷里没有 result', type: 'bet.settled', payload: { game: 'dice', kind: 'inhouse' }, lotteryPerBet: false },
  { label: 'drawId 在载荷顶层而不在 result 里', type: 'bet.settled', payload: { game: 'dice', drawId: 'draw-1', result: {} }, lotteryPerBet: false },
  { label: 'drawId 是空串', type: 'bet.settled', payload: { game: 'hk6:tema', result: { drawId: '' } }, lotteryPerBet: false },
  { label: 'drawId 是 JSON null', type: 'bet.settled', payload: { game: 'hk6:tema', result: { drawId: null } }, lotteryPerBet: false },
  { label: 'drawId 是数字', type: 'bet.settled', payload: { game: 'hk6:tema', result: { drawId: 7 } }, lotteryPerBet: false },
  { label: 'result 是数组', type: 'bet.settled', payload: { game: 'dice', result: [{ drawId: 'draw-1' }] }, lotteryPerBet: false },
  { label: 'result 是字符串', type: 'bet.settled', payload: { game: 'dice', result: 'drawId' }, lotteryPerBet: false },
];
