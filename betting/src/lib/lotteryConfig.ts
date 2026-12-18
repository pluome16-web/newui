// 香港六合彩 · 配置(默认赔率/限额表 + 解析,PRD 附录 A)
//
// 纯模块(无 prisma / server-only):后台配置表单、种子、服务层共享同一份默认与解析逻辑。
// 配置持久在 LotteryConfig 表(见 lottery.ts 的 loadLotteryConfig);本文件负责:
//   · 生成系统默认(运营上线前必逐项核定,标 * 者为市场参考值)
//   · 把一张注单映射到它的赔率键 + 结算前的赔率快照(oddsSnapshotForBet)
// 赔率毫值 = ×1000(含本金);限额以 cents 数字存 JSON,读取时 BigInt 化(同 risk/withdrawal 惯例)。

import { z } from 'zod';
import {
  NUMBER_OPTIONS, LIANGMIAN_OPTIONS, TOUWEI_OPTIONS, BANBO_OPTIONS, WUXING_KEYS, ZODIAC_RING,
  lianComboOdds, numbersOfZodiac, DEFAULT_WUXING_HORSE, ZODIAC_LABEL, type Zodiac,
} from './lotteryRules';
import { tenantDayKey } from './cashbackPeriods';
import { DomainError } from './domainError';

export interface PlayConfig {
  enabled: boolean;
  odds: Record<string, number>; // optionKey/oddsKey → 毫值
  minCents: number;
  maxCents: number;
  maxOptionCents: number; // 单选项接单上限(每期每选项全租户累计注额,庄家单边敞口封顶);0=不限
}

// ── 玩法配置的请求校验:全仓只有这一份(2026-09-11,盘点 #1)────────────────
// 配置接口(`api/admin/lottery` 的 PUT)与期次接口(`draws/[id]` 的 setOdds / publish)**都引用它**,
// 各自不许再手写。原来两处各写一份,期次那份漏了 `maxOptionCents`,而 zod 默认剥掉未声明的键 ——
// 「确认赔率并开盘」「改本期赔率」那一下本期上限被静默丢掉,每一期实际都不封顶,零报错。
// 键集与上面的 `PlayConfig` 一一对应,`test/lotteryPlaySchema.test.ts` 两个方向钉住。
// 本文件被后台客户端组件直接 import:这里只许用 zod 这类前后端通用的依赖。
export const playConfigSchema = z.object({
  enabled: z.boolean(),
  odds: z.record(z.number().int().min(0)),
  minCents: z.number().int().min(0),
  maxCents: z.number().int().min(0),
  // 请求里可以缺:期次接口缺时沿用本期快照(`resolveDrawOptionCaps`),不读成「不限」。
  maxOptionCents: z.number().int().min(0).optional(),
});
export const playsSchema = z.record(playConfigSchema);
export type PlaysInput = z.infer<typeof playsSchema>;
// 一年的生肖/五行映射:startAt 为该年映射生效起点(ISO 瞬间,农历年边界)。
export interface YearMapping {
  startAt: string;
  zodiacYear: string;
  wuxing: Record<string, number[]>;
}
export interface LotteryConfigShape {
  enabled: boolean;
  plays: Record<string, PlayConfig>;
  zodiacYear: string;
  wuxing: Record<string, number[]>;
  yearMappings: YearMapping[];
  reviewersRequired: number;
  maxSelections: number;
}

const uniform = (keys: readonly string[], milli: number): Record<string, number> =>
  Object.fromEntries(keys.map((k) => [k, milli]));

// 每玩法默认赔率键 → 毫值。
function defaultOdds(play: string, zodiacYear: string): Record<string, number> {
  switch (play) {
    case 'tema':
      return uniform(NUMBER_OPTIONS, 48995);
    case 'zhengma':
      return uniform(NUMBER_OPTIONS, 8000);
    case 'zhengmate': {
      // 6 位置 × 49 号。某一位开出所投号的概率 1/49 → 47.5 倍的理论派彩率 96.9%
      // (与特肖 / 头尾同档;原 79 倍是 161%,2026-09-17 PO 定。算法见 lotteryTheoreticalRtp)
      const o: Record<string, number> = {};
      for (let p = 1; p <= 6; p++) for (const n of NUMBER_OPTIONS) o[`P${p}:${n}`] = 47500;
      return o;
    }
    case 'liangmian': {
      const o: Record<string, number> = {};
      for (const k of LIANGMIAN_OPTIONS) o[k] = 1990;
      for (const k of ['BIG_ODD', 'BIG_EVEN', 'SMALL_ODD', 'SMALL_EVEN']) o[k] = 3990;
      return o;
    }
    case 'texiao': {
      const o: Record<string, number> = {};
      for (const z of ZODIAC_RING) o[z] = 11800;
      o[zodiacYear] = 9500; // 当年肖号码多,赔率独立配低
      return o;
    }
    case 'touwei': {
      const o: Record<string, number> = {};
      for (const k of TOUWEI_OPTIONS) o[k] = k.startsWith('H') ? 4750 : 9500;
      return o;
    }
    case 'wuxing':
      // 按马年默认五行表各元素的号码数定价(火 12 · 金木 10 · 水 9 · 土 8),理论派彩率各约 97%
      // (原全项 4.75:火 116%、土 78%;2026-09-17 PO 定)。五行号码表逐年变,**系统不随年自动折算** ——
      // 换年后号码数变了由运营在模板 / 本期赔率里自己改(PO 定:赔率是运营配的事)。
      return { GOLD: 4750, WOOD: 4750, WATER: 5280, FIRE: 3960, EARTH: 5940 };
    case 'sebo':
      return { RED: 2750, BLUE: 2950, GREEN: 2950 };
    case 'banbo': {
      const base: Record<string, number> = {
        RED_BIG: 6500, RED_SMALL: 4700, BLUE_BIG: 5000, BLUE_SMALL: 6500, GREEN_BIG: 5950, GREEN_SMALL: 6500,
      };
      for (const k of BANBO_OPTIONS) if (!(k in base)) base[k] = 3800; // 单双档市场参考
      return base;
    }
    case 'lianma':
      return { '2ALL': 55000, '3OF2_2': 7500, '3OF2_3': 150000, '3ALL': 700000, TE2: 27500 };
    case 'lianxiao': {
      // 逐选项:每档 × 12 肖。N 个肖须全部在 7 个开奖号里出现;本命肖 5 个号(含 49)更易中,单列一档。
      // 两档各按理论派彩率约 97% 定(原 2.6/7/18/45/110 + 本命打 85 折,一~四连肖 122%~147%;
      // 2026-09-17 PO 定)。组合赔率取成员最低值,所以含本命肖的组合自动落在本命那一档。
      const base: Record<number, number> = { 1: 2050, 2: 4720, 3: 12050, 4: 35240, 5: 124990 };
      const benming: Record<number, number> = { 1: 1750, 2: 3990, 3: 10100, 4: 29280, 5: 102750 };
      const o: Record<string, number> = {};
      for (let n = 1; n <= 5; n++) for (const z of ZODIAC_RING) {
        o[`LX${n}:${z}`] = z === zodiacYear ? benming[n] : base[n];
      }
      return o;
    }
    case 'lianwei': {
      // 逐选项:每档 × 10 尾。1~9 尾各 5 个号;0 尾只有 10/20/30/40 四个号更难中,单列一档配高。
      // 两档各按理论派彩率约 97% 定(原 2.6/7/18/45/110、0 尾 3.6/9/24/60/150,144%~259%;2026-09-17 PO 定)。
      // 组合取成员最低值:含 0 尾的多尾组合按普通尾那一档赔,派彩率低于 97%(沿用 min 口径,用户早先拍板)。
      const base: Record<number, number> = { 1: 1750, 2: 3380, 3: 7120, 4: 16840, 5: 47100 };
      const zero: Record<number, number> = { 1: 2050, 2: 3990, 3: 8480, 4: 20240, 5: 57210 };
      const o: Record<string, number> = {};
      for (let n = 1; n <= 5; n++) for (let d = 0; d <= 9; d++) {
        o[`LW${n}:${d}`] = d === 0 ? zero[n] : base[n];
      }
      return o;
    }
    default:
      return {};
  }
}

/** 默认彩种代码。**事实源只有这一份** —— `lottery.ts` 与配置锁写入口都取它。 */
export const DEFAULT_LOTTERY_CODE = 'hk6';

/**
 * 可改本期赔率的状态:草稿 / 待开盘 / 投注中。封盘后不可改 —— 注单已定,且已下注单的赔率
 * 在下注瞬间就快照进注单,改配置不影响它们,徒增误操作风险。
 *
 * 搬到纯层是因为 T13c 的「放松管控」执行器也要判它(批准时期次若已封盘,**这一项作废并写明**),
 * 而执行器不该为了一个常量去引整个 `lottery.ts`。
 */
export const ODDS_EDITABLE_STATUSES = ['DRAFT', 'SCHEDULED', 'OPEN'] as const;

export const PLAY_LIST = [
  'tema', 'liangmian', 'texiao', 'touwei', 'wuxing', 'sebo', 'banbo',
  'zhengma', 'zhengmate', 'lianma', 'lianxiao', 'lianwei',
];

// 系统默认配置(enabled=false;种子会开启 demo 租户)。
export function defaultLotteryConfig(zodiacYear = 'HORSE', wuxing?: Record<string, number[]>): LotteryConfigShape {
  const plays: Record<string, PlayConfig> = {};
  for (const p of PLAY_LIST) {
    plays[p] = { enabled: true, odds: defaultOdds(p, zodiacYear), minCents: 100, maxCents: 100_000, maxOptionCents: 0 };
  }
  return {
    enabled: false,
    plays,
    zodiacYear,
    wuxing: wuxing ?? DEFAULT_WUXING_HORSE,
    yearMappings: [],
    reviewersRequired: 1,
    maxSelections: 10,
  };
}

// ── 本命肖赔率跟着本期生肖年走(2026-09-12 PRD lottery-benming-odds · 战役「六合彩修复」T18)──
//
// 默认赔率里有两处给「本命肖」(当年生肖,5 个号码含 49)专门压低:特肖 9.5(其余 11.8)、
// 连肖五档打 85 折。模板按**基准年** `LotteryConfigShape.zodiacYear` 编,建期时原样拷进本期 ——
// 跨了春节,本期已是新的生肖年,打折的却还是旧年那个生肖:玩家押新年肖按 11.8 赔(庄家稳亏),
// 旧年肖被白白压低,而零报错。所以建期时按本期生肖年把本命肖那一档**对调**过来。
//
// 「本命肖那一档住在哪几个键上」按玩法登记在这张表里。
// ⚠️ **哪些玩法随年变,不由这张表说了算**:`test/lotteryBenmingOdds.test.ts` 用 `defaultOdds`
// 在两个年份下的差异**算出**那一批(逐玩法、逐键),与这里实际对调的逐个比 ——
// 新加一个带本命肖折扣的玩法(或连肖加一档)而忘了在这里登记,守卫当场红并点名。
/** 对调拒绝(数据坏了的那一档)。业务错,消息要透给运营,不许变成一句「服务器错误」。 */
export class LotteryOddsError extends DomainError {}

const BENMING_KEYS: Record<string, (zodiac: string) => string[]> = {
  texiao: (z) => [z],
  lianxiao: (z) => [1, 2, 3, 4, 5].map((n) => `LX${n}:${z}`),
};

/**
 * 模板赔率(基准年 `baseYear` 编)→ 本期赔率(本期生肖年 `drawYear`)。纯函数,不改入参。
 *
 * - `drawYear === baseYear`:原样返回;
 * - 否则:登记的每个玩法里,`baseYear` 那几格与 `drawYear` 那几格**逐格互换**;
 *   其余生肖格、其余玩法、限额、开关一律不动。
 *
 * 用**互换**不用「按本期年重套默认值」(PRD §3.2):运营可能调过本命肖或别的肖的赔率,
 * 互换保住的是「本命肖那一档是多少、非本命肖那一档是多少」这个意图,不把运营的配置冲回默认。
 *
 * ⚠️ 两个年份必须是合法生肖:本期年来自 `normalizeYearMappings`(已校验),基准年没有后台入口 ——
 * 真出现非法值说明数据坏了,直接抛错,不许把赔率挪进一个不存在的键里再静默建期。
 */
export function swapBenmingOdds(
  plays: Record<string, PlayConfig>, baseYear: string, drawYear: string,
): Record<string, PlayConfig> {
  if (drawYear === baseYear) return plays;
  for (const y of [baseYear, drawYear]) {
    if (!(ZODIAC_RING as readonly string[]).includes(y)) {
      throw new LotteryOddsError(`本期赔率没法按生肖年对调本命肖:「${y}」不是合法生肖 —— 请联系技术核对六合彩配置的生肖年,本期未建`);
    }
  }
  const out: Record<string, PlayConfig> = { ...plays };
  for (const [play, keysOf] of Object.entries(BENMING_KEYS)) {
    const p = plays[play];
    if (!p) continue;
    const odds = { ...p.odds };
    const from = keysOf(baseYear);
    const to = keysOf(drawYear);
    from.forEach((a, i) => {
      const b = to[i];
      const va = p.odds[a];
      const vb = p.odds[b];
      if (vb === undefined) delete odds[a]; else odds[a] = vb;
      if (va === undefined) delete odds[b]; else odds[b] = va;
    });
    out[play] = { ...p, odds };
  }
  return out;
}

/**
 * **demo / 测试夹具用的年映射**(本年 + 下一年各一条,都锚在 1 月 1 日的香港零点)。
 *
 * 为什么需要它:建期从 2026-09-12(T21)起是 fail-closed 的 —— 那一年没配生肖 / 五行映射就拒建。
 * 而 `defaultLotteryConfig()` 给的是**空的** `yearMappings`,所以不配的话**一期也建不出来**。
 * 种子(开箱能用)与四个建期 E2E 用的是**同一份**,别各写一份。
 *
 * ⚠️ **这是 demo 数据,不是「系统会自动帮运营配好」**:生产租户必须自己在「六合彩配置」页
 * 逐年配真实的春节日期与五行号码。没配就建不了期,那是**设计内的 fail-closed**,不是缺陷。
 *
 * 为什么连**下一年**也给一条:① 闸二按公历年判(开奖年 > 最后一条年界所在年 → 拒建),
 * 只给本年的话,12 月 31 日跑 E2E 时 `closeAt = 现在 + 10 分钟` 会跨进次年、整批红,
 * 而那与被测的东西毫无关系(夹具里凡是从 `Date.now()` 派生出互相有约束的日期,
 * 都要问一句「今天是年末时这组约束还成立吗」);② demo 环境跨年后还能继续建期。
 *
 * 五行一律用系统默认那一套(`DEFAULT_WUXING_HORSE`)—— 改之前 `yearMappings` 为空时
 * 建期快照的就是它,这样 demo 与既有 E2E 的行为逐字节不变。
 */
export function demoYearMappings(now = new Date()): YearMapping[] {
  const y = Number(lotteryDayOf(now).slice(0, 4));
  const idx = ZODIAC_RING.indexOf('HORSE');
  return [
    { startAt: yearBoundaryStartAt(`${y}-01-01`), zodiacYear: ZODIAC_RING[idx], wuxing: DEFAULT_WUXING_HORSE },
    { startAt: yearBoundaryStartAt(`${y + 1}-01-01`), zodiacYear: ZODIAC_RING[(idx + 1) % ZODIAC_RING.length], wuxing: DEFAULT_WUXING_HORSE },
  ];
}

// 规范化按年映射:过滤非法项、按 startAt 升序。zodiacYear 必须是合法生肖,startAt 必须能解析。
export function normalizeYearMappings(raw: unknown): YearMapping[] {
  if (!Array.isArray(raw)) return [];
  const out: YearMapping[] = [];
  for (const item of raw) {
    const m = item as Partial<YearMapping>;
    if (!m || typeof m.startAt !== 'string') continue;
    if (isNaN(new Date(m.startAt).getTime())) continue;
    if (!(ZODIAC_RING as readonly string[]).includes(m.zodiacYear ?? '')) continue;
    const wuxing: Record<string, number[]> = {};
    for (const k of WUXING_KEYS) {
      const arr = (m.wuxing as Record<string, unknown> | undefined)?.[k];
      wuxing[k] = Array.isArray(arr) ? arr.filter((n): n is number => typeof n === 'number' && n >= 1 && n <= 49) : [];
    }
    out.push({ startAt: new Date(m.startAt).toISOString(), zodiacYear: m.zodiacYear!, wuxing });
  }
  return out.sort((a, b) => a.startAt.localeCompare(b.startAt));
}

// ── 开奖日期与生肖年 ──────────────────────────────────────────────────────
//
// **日历日一律按彩种所在地时区(香港 / UTC+8)算,不是租户时区**
// (2026-09-12 T21,PRD 2026-09-12-lottery-draw-date §3.1a)。
//
// 香港六合彩的开奖日是**香港那边的**日历日,与租户开在哪个时区无关;运营配的年界
// (`YearMapping.startAt`)存的也是 UTC+8 语境的时刻,两者必须用同一把尺子。
// ⚠️ **别改成读 `tenantTzOffsetMin`** —— 别处(报表、返水、限领周期)都在用租户时区,
// 顺手「统一」过来的代价很具体:某租户时区配成 UTC−5 时,香港初一凌晨开的那一期按租户时区
// 会落在**除夕** → 判成上一个生肖年 → 本命肖赔率、家野肖全错,而两边代码单看都对。
export const LOTTERY_DAY_TZ_OFFSET_MIN = 480;

/** 时刻 → 彩种所在地(UTC+8)的日历日 `YYYY-MM-DD`。日历日算法复用 `cashbackPeriods`,只固定偏移。 */
export function lotteryDayOf(at: Date): string {
  return tenantDayKey(at, LOTTERY_DAY_TZ_OFFSET_MIN);
}

/** 开奖日期的格式:`YYYY-MM-DD`(字符串键,不是时刻)。 */
export function isDrawDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; // 2026-02-31 这种要拒掉
}

/**
 * 读侧兜底(T21 过渡期):存量期次的 `drawDate` 可能还是 null(回填前 / 回填漏网),
 * 这时回退到「该期 `closeAt` 按 UTC+8 那一天」—— 与回填脚本用的是同一条算法。
 *
 * ⚠️ **新建路径不许依赖它**:建期必须显式带开奖日期(`createDraw` 的入参无默认值)。
 * 少了这一条,存量期次在玩家端那一栏会**显示空白且不报任何错**(审核件 R-3)。
 */
export function drawDateOrFallback(drawDate: string | null | undefined, closeAt: Date): string {
  return isDrawDate(drawDate) ? drawDate : lotteryDayOf(closeAt);
}

/**
 * 年界的**写入**口径:一个日历日 → 落库的 `startAt`(该日 UTC+8 的 00:00)。
 *
 * 与 `lotteryDayOf` 互为反函数,两个方向**只有这一对函数**(Q-8 · PRD §3.1b)。
 * ⚠️ 配置页原来是 `DatePicker showTime` + `d.toISOString()` —— 落库的是**运营浏览器本地时区**
 * 解释出的瞬间:UTC+9 的机器上选「2027-02-07 00:00」会存成 `2027-02-06T15:00Z`,
 * 折成 UTC+8 得 02-06,**年界差一天**,而这与 §3.1a 用来否掉「按租户时区」的是同一条理由,
 * 只是换了个位置发生。所以年界现在**只选日期**,由这个函数统一解释成时刻。
 *
 * 为什么仍然存时刻而不是存 `YYYY-MM-DD`:`YearMapping.startAt` 是既有字段,
 * 存量行、zod、`normalizeYearMappings` 都按 ISO 瞬间写着 —— 换类型要连带改四处,
 * 而**「只有一个写入口 + 只有一个读出口」这条性质与存什么类型无关**。
 */
export function yearBoundaryStartAt(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - LOTTERY_DAY_TZ_OFFSET_MIN * 60_000).toISOString();
}

/** 年界的**读出**口径:落库的 `startAt` → 它代表的那个日历日(UTC+8)。 */
export function yearBoundaryDay(m: YearMapping): string {
  return lotteryDayOf(new Date(m.startAt));
}

/**
 * 内部单源:按**日历日**取生效的那条年映射 —— 每条年界折成 UTC+8 日历日,与 `day` 做
 * 字符串比较,取 `≤` 中最大的一条(`yearMappings` 已按 startAt 升序)。
 *
 * 折成日历日再比、不比时刻,是本单的核心口径:年界是**那一天**,不是那一刻。
 * 宽容版与严格版共用这一段 —— 生肖年的判定全仓只有这一处。
 */
/** 解析生肖年只需要年映射这一格 —— 收窄到它,后台页面自己那份 `Config` 类型才喂得进来
 *  (那份的 `plays` 形状略有不同,而这里根本不看 plays)。**判定仍然只有这一份**。 */
export type YearMappingSource = Pick<LotteryConfigShape, 'yearMappings'>;

function pickYearMapping(cfg: YearMappingSource, day: string): YearMapping | null {
  let picked: YearMapping | null = null;
  for (const m of cfg.yearMappings) if (yearBoundaryDay(m) <= day) picked = m;
  return picked;
}

/** 那一年配了映射、但五行五个键全是空 → 建期回退系统默认五行并提示运营(Q-3 = A)。 */
function wuxingEmpty(wuxing: Record<string, number[]>): boolean {
  return WUXING_KEYS.every((k) => (wuxing[k]?.length ?? 0) === 0);
}

/**
 * 严格版的结论。**拒绝的那四档各自带一句话**,由这里产出、建期 / 建期表单 / 历史开奖导入**共用同一句** ——
 * 各写各的话,运营会看到「页面说没配、提交后报另一套说法」。
 */
export type YearMappingCheck =
  | { ok: true; zodiacYear: string; wuxing: Record<string, number[]>; wuxingFallback: boolean }
  | { ok: false; reason: 'unconfigured' | 'beforeAll' | 'yearAhead' | 'gapYear'; message: string };

/** 一个农历年最长 385 天(闰月年 13 个月 × 30 天封顶的实际上限)。相邻两条年界相隔超过它 = 中间必然缺了一条年界。 */
export const YEAR_MAPPING_MAX_SPAN_DAYS = 385;

/**
 * 一个农历年最短 353 天(农历年只有 353 / 354 / 355 / 383 / 384 / 385 六种长度)。
 * 年界当天为第 0 天,离年界不到 353 天(第 0 ~ 352 天)的日子**一定还在那一年**;第 353 天起就可能是下一年的初一。
 * (2026-09-14 补充 PRD year-mapping-gap,取代 D-223「超过 385 天才拒」—— 那条判据漏掉缺年那一年的头约 30 天。)
 */
export const YEAR_MAPPING_MIN_SPAN_DAYS = 353;

/** 年界那一天到开奖日期(或到下一条年界)相隔几天(两个都是 UTC+8 日历日 `YYYY-MM-DD`)。纯算术,闸三与保存校验的唯一口径。 */
export function yearMappingSpanDays(boundaryDay: string, drawDate: string): number {
  return Math.round((Date.parse(`${drawDate}T00:00:00Z`) - Date.parse(`${boundaryDay}T00:00:00Z`)) / 86_400_000);
}

/**
 * **相邻两条年界的间隔是否合法** —— 建期 / 历史导入(`requireYearMapping` 闸三)与保存配置(`yearMappingsSaveCheck`)
 * **共用这一份**,别各写一个 353 / 385。
 * - `missingYear`:超过 385 天,两条之间一定缺了至少一年;
 * - `tooClose`:不到 353 天,两条离得太近(日期填错,或同一年配了两条);
 * - `ok`:353–385 天。
 */
export type YearMappingSpanKind = 'ok' | 'missingYear' | 'tooClose';
export function classifyYearMappingSpan(days: number): YearMappingSpanKind {
  if (days > YEAR_MAPPING_MAX_SPAN_DAYS) return 'missingYear';
  if (days < YEAR_MAPPING_MIN_SPAN_DAYS) return 'tooClose';
  return 'ok';
}

const zodiacLabelOf = (z: string) => ZODIAC_LABEL[z as Zodiac] ?? z;

/**
 * 保存六合彩配置时的年界间隔校验(补充 PRD year-mapping-gap §3.2)。纯函数,`saveLotteryConfig` 调它、不合格就整份拒存。
 *
 * **只在本次提交带了 `yearMappings` 时校验**:「默认赔率模板」页保存只带 `plays`,若一律校验,
 * 已存着缺年配置的租户连改赔率模板都会被拒(与审核人数提示「只在这次提交带了人数时算」同一个先例)。
 * 规范化(过滤、排序)之后逐对查相邻间隔,话术点名第一对不合格的。
 */
export function yearMappingsSaveCheck(patch: { yearMappings?: unknown }): { ok: true } | { ok: false; message: string } {
  if (patch.yearMappings === undefined) return { ok: true };
  const ms = normalizeYearMappings(patch.yearMappings);
  for (let i = 1; i < ms.length; i++) {
    const aDay = yearBoundaryDay(ms[i - 1]);
    const bDay = yearBoundaryDay(ms[i]);
    const days = yearMappingSpanDays(aDay, bDay);
    const kind = classifyYearMappingSpan(days);
    if (kind === 'ok') continue;
    return {
      ok: false,
      message: `「${aDay} 起的${zodiacLabelOf(ms[i - 1].zodiacYear)}年」与「${bDay} 起的${zodiacLabelOf(ms[i].zodiacYear)}年」相隔 ${days} 天,一个农历年只有 ${YEAR_MAPPING_MIN_SPAN_DAYS}–${YEAR_MAPPING_MAX_SPAN_DAYS} 天 —— ${kind === 'missingYear' ? '中间缺了一年,请补上' : '两条离得太近,请核对日期'}`,
    };
  }
  return { ok: true };
}

/**
 * **严格版**(建期专用,fail-closed):按开奖日期取映射,取不到就说清是哪一档、去哪补。
 *
 * 今天的宽容行为(早于所有已配年 → 退到最早一年;一年都没配 → 硬默认马年)对建期是真缺陷:
 * 整期的生肖、家野肖、本命肖赔率全错,而**零信号**。
 *
 * ── 两道闸,缺一道就还是静默(Q-7 · PRD §3.3)────────────────────────────────
 * **闸一 · 早于所有年界 / 一条都没配** —— 原来就写了的那一档。
 * **闸二 · 漏配下一年** —— `YearMapping` **只有起始日期、没有终点**,而上面取的是
 *   「年界 ≤ 开奖日 中最新的一条」:运营配到 2027 为止时,建 **2028** 年的期会
 *   **静默套用 2027 的映射**,整期生肖 / 家野肖 / 本命肖赔率全错。闸一拦不到它
 *   —— 它是「晚于」不是「早于」。所以按**公历年**判:开奖日期所在公历年 > 最后一条
 *   年界所在公历年,就拒建。
 *   ⚠️ 这一档有一个确定性的副作用,**PO 已知情并接受**:每年元旦起、只要还没配下一年的映射,
 *   建期就会被拒 —— 即使还没到春节、旧映射语义上仍够用。这是刻意选的 fail-closed。
 *   ⚠️ **不许改成「跨一个公历年也放行」**(`> Ylast + 1` 才拒)来缓解:那会让
 *   「2028 年春节之后仍未配 2028」放行,恰好落回静默套错年 —— 那正是本闸要消灭的形态。
 * **闸三 · 中间漏配一年**(2026-09-13 晚 D-223,T15 返修 §8.3;**判据 2026-09-14 由补充 PRD year-mapping-gap 取代**)
 *   —— 闸一闸二都只看两端:配了 2026、2028 漏配 2027 时,2027 年的日期取到的是 2026 那条
 *   (「≤ 开奖日 中最新的一条」),两道闸都放行 → 整期生肖 / 本命肖赔率静默套错一年。
 *   判据:所取年界 P 之后还有下一条 N,**P→N 超过 385 天**(中间一定缺年),**且开奖日期离 P 不少于 353 天**
 *   (一个农历年最短 353 天,第 353 天起就可能进了下一年)→ 拒;没有 N 时维持「离 P 超过 385 天才拒」。
 *   ⚠️ 勘误(2026-09-14):D-223 原判据是「所取年界到开奖日期超过 385 天」,缺年那一年的头约 30 天
 *   (离 P 353~385 天)判不出来,收口关卡 G-1 实测 2027-02-06 / 03-09 照样建成马年。
 *   间隔口径与保存配置的校验共用 `classifyYearMappingSpan`。
 *   ⚠️ 这一档**建期与历史开奖导入同时生效**(两边调的都是本函数),别给导入另写一份。
 *
 * `beforeAll` 那档的提示**不按公历年点名**(D-223):年界配在春节时,「2027-01-20 早于 2027-02-06」
 * 按公历年会叫运营去补「2027 年」—— 而 2027 年那条已经配了,缺的是起点更早的那一条。
 *
 * ⚠️ **只有建期这条路严格** —— 配置页展示「当前生效的生肖年」与玩家侧快照缺格时的回退
 * 不能因为运营没配就 500,它们继续走下面的宽容版。别把宽容行为一并改掉。
 *
 * `wuxingFallback = true` 表示这一年的五行没填、用了系统默认 —— 建期不拦(Q-3 = A),
 * 但要变成一条**运营看得见**的警示(不是 `console.warn`)。
 */
export function requireYearMapping(cfg: YearMappingSource, drawDate: string): YearMappingCheck {
  const year = drawDate.slice(0, 4);
  const ms = cfg.yearMappings;
  if (ms.length === 0) {
    return { ok: false, reason: 'unconfigured', message: `「六合彩配置」页一条生肖 / 五行年映射都没有 —— 请先补 ${year} 年的映射再建期` };
  }
  // 闸二先判:它的话更有指导性(「已配到哪年」),而 pickYearMapping 对这一档会返回最后一条。
  const lastYear = yearBoundaryDay(ms[ms.length - 1]).slice(0, 4);
  if (year > lastYear) {
    return {
      ok: false, reason: 'yearAhead',
      message: `${year} 年的生肖 / 五行映射还没配(目前只配到 ${lastYear} 年)—— 请先去「六合彩配置」页补一条 ${year} 年的年界,否则本期会套用 ${lastYear} 年的生肖与五行`,
    };
  }
  const picked = pickYearMapping(cfg, drawDate);
  if (!picked) {
    return {
      ok: false, reason: 'beforeAll',
      message: `本期开奖日期 ${drawDate} 早于已配的最早一条年界(${yearBoundaryDay(ms[0])})—— 请在「六合彩配置」页补一条起点早于 ${drawDate} 的年界`,
    };
  }
  const pickedDay = yearBoundaryDay(picked);
  const span = yearMappingSpanDays(pickedDay, drawDate);
  const label = zodiacLabelOf(picked.zodiacYear);
  // 闸三:有下一条年界 N 时,看 P→N 这一对的间隔(不看 P→开奖日期)—— 缺年那一年的头约 30 天
  // 离 P 只有 353~385 天,按「离 P 超过 385 天」判不出来(G-1)。
  const next = ms.find((m) => yearBoundaryDay(m) > drawDate);
  if (next) {
    const nextDay = yearBoundaryDay(next);
    const between = yearMappingSpanDays(pickedDay, nextDay);
    if (classifyYearMappingSpan(between) === 'missingYear' && span >= YEAR_MAPPING_MIN_SPAN_DAYS) {
      const nextLabel = zodiacLabelOf(next.zodiacYear);
      return {
        ok: false, reason: 'gapYear',
        message: `开奖日期 ${drawDate} 落在「${pickedDay} 起的${label}年」与「${nextDay} 起的${nextLabel}年」之间,两条年界相隔 ${between} 天,中间缺了一年 —— 请先在「六合彩配置」页补上缺的那一年,否则本期会套用${label}年的生肖与五行`,
      };
    }
  } else if (span > YEAR_MAPPING_MAX_SPAN_DAYS) {
    // 没有下一条(P 是最后一条):维持原规则。同一公历年内跨度到不了 385 天,实际由闸二先拦,这里是兜底。
    return {
      ok: false, reason: 'gapYear',
      message: `开奖日期 ${drawDate} 之前缺一条年界,请在「六合彩配置」页补上(已配的最近一条是 ${pickedDay} 起的${label}年,距开奖日期 ${span} 天,超过一个农历年最长的 ${YEAR_MAPPING_MAX_SPAN_DAYS} 天,否则本期会套用${label}年的生肖与五行)`,
    };
  }
  const fallback = wuxingEmpty(picked.wuxing);
  return { ok: true, zodiacYear: picked.zodiacYear, wuxing: fallback ? DEFAULT_WUXING_HORSE : picked.wuxing, wuxingFallback: fallback };
}

/**
 * **宽容版 · 按日历日**:取不到就退到最早一年;一条都没配 → 系统硬默认(马年)。
 * 两个调用点手上都**没有期次**:配置页展示「当前生效的生肖年」· 玩家侧期次快照缺格时的回退。
 * 建期不走这里(它要 fail-closed,见 `requireYearMapping`)。
 */
export function resolveYearMappingByDay(cfg: YearMappingSource, day: string): { zodiacYear: string; wuxing: Record<string, number[]> } {
  const ms = cfg.yearMappings;
  if (ms.length === 0) return { zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE };
  const use = pickYearMapping(cfg, day) ?? ms[0]; // 早于所有已配年 → 最早一年
  return { zodiacYear: use.zodiacYear, wuxing: use.wuxing };
}

// **宽容版 · 按时刻**(签名保留,审核 R-2:两个调用点手上只有「现在」这个时刻)。
// 时刻先折成 UTC+8 日历日,再走上面那一份 —— 判定仍然只有一处。
export function resolveYearMapping(cfg: YearMappingSource, at: Date): { zodiacYear: string; wuxing: Record<string, number[]> } {
  return resolveYearMappingByDay(cfg, lotteryDayOf(at));
}

// 把 DB 存的(可能部分/旧)配置与默认合并,产出规范化 cfg。
export function normalizeConfig(raw: Partial<LotteryConfigShape> | null | undefined): LotteryConfigShape {
  const base = defaultLotteryConfig((raw?.zodiacYear as string) || 'HORSE', raw?.wuxing);
  if (!raw) return base;
  const plays: Record<string, PlayConfig> = {};
  for (const p of PLAY_LIST) {
    const r = raw.plays?.[p];
    plays[p] = {
      enabled: r?.enabled ?? base.plays[p].enabled,
      odds: { ...base.plays[p].odds, ...(r?.odds ?? {}) },
      minCents: r?.minCents ?? base.plays[p].minCents,
      maxCents: r?.maxCents ?? base.plays[p].maxCents,
      maxOptionCents: r?.maxOptionCents ?? base.plays[p].maxOptionCents,
    };
  }
  return {
    enabled: raw.enabled ?? base.enabled,
    plays,
    zodiacYear: raw.zodiacYear ?? base.zodiacYear,
    wuxing: raw.wuxing ?? base.wuxing,
    yearMappings: normalizeYearMappings(raw.yearMappings),
    reviewersRequired: raw.reviewersRequired ?? base.reviewersRequired,
    maxSelections: raw.maxSelections ?? base.maxSelections,
  };
}

export function playEnabled(cfg: LotteryConfigShape, play: string): boolean {
  return cfg.enabled && (cfg.plays[play]?.enabled ?? false);
}
export function playLimits(cfg: LotteryConfigShape, play: string): { minCents: bigint; maxCents: bigint } {
  const p = cfg.plays[play];
  return { minCents: BigInt(p?.minCents ?? 0), maxCents: BigInt(p?.maxCents ?? 0) };
}
export function odds(cfg: LotteryConfigShape, play: string, key: string): number {
  return cfg.plays[play]?.odds?.[key] ?? 0;
}

// 一注下单时的赔率快照。返回 { oddsMilli, detail },结算时 judgeBet 复用(三中二用 detail 双档)。
export function oddsSnapshotForBet(
  cfg: LotteryConfigShape, play: string, option: string,
): { oddsMilli: number; detail: Record<string, unknown> } {
  switch (play) {
    case 'tema':
    case 'zhengma':
      return { oddsMilli: odds(cfg, play, option), detail: {} };
    case 'liangmian':
    case 'texiao':
    case 'touwei':
    case 'wuxing':
    case 'sebo':
    case 'banbo':
    case 'zhengmate':
      return { oddsMilli: odds(cfg, play, option), detail: {} };
    case 'lianma': {
      const [sub] = option.split(':');
      if (sub === '3OF2') {
        const odds2 = odds(cfg, play, '3OF2_2');
        const odds3 = odds(cfg, play, '3OF2_3');
        return { oddsMilli: odds2, detail: { odds2, odds3 } };
      }
      return { oddsMilli: odds(cfg, play, sub), detail: {} };
    }
    case 'lianxiao': {
      // 组合赔率 = 成员肖赔率的最低值(旧快照无逐肖键时 lianOdds 回退档位键)。
      const n = parseInt(option.match(/^LX(\d)/)?.[1] ?? '0', 10);
      const members = option.split(':')[1]?.split('+') ?? [];
      return { oddsMilli: lianComboOdds(cfg.plays[play]?.odds ?? {}, 'LX', n, members), detail: {} };
    }
    case 'lianwei': {
      // 组合赔率 = 成员尾赔率的最低值(0 尾默认高配,组合含 0 时不抬高整注——用户拍板 min 口径)。
      const n = parseInt(option.match(/^LW(\d)/)?.[1] ?? '0', 10);
      const members = option.split(':')[1]?.split('+') ?? [];
      return { oddsMilli: lianComboOdds(cfg.plays[play]?.odds ?? {}, 'LW', n, members), detail: {} };
    }
    default:
      return { oddsMilli: 0, detail: {} };
  }
}

// 生肖号码集(后台展示当年映射用)。
export function zodiacNumbers(zodiacYear: string): Record<Zodiac, number[]> {
  const out = {} as Record<Zodiac, number[]>;
  for (const z of ZODIAC_RING) out[z] = numbersOfZodiac(z, zodiacYear);
  return out;
}

// ── 开盘前校验(建期 → 确认赔率 → 开盘) ──────────────────────────────────
// 建期只**预填**默认模板,运营可改;开盘时必须过这道校验,防止带着漏配的赔率就开卖。
// 校验的键集合 = 默认表的键集合(唯一事实源),所以新增玩法/档位不会漏校验。
export function requiredOddsKeys(play: string, zodiacYear: string): string[] {
  return Object.keys(defaultOdds(play, zodiacYear));
}

export interface DrawIssue { play: string; message: string }

export function validateDrawPlays(
  plays: Record<string, PlayConfig> | undefined | null, zodiacYear: string,
): DrawIssue[] {
  const issues: DrawIssue[] = [];
  const p = plays ?? {};
  const enabled = PLAY_LIST.filter((k) => p[k]?.enabled);
  if (enabled.length === 0) return [{ play: '', message: '本期没有启用任何玩法' }];

  for (const play of enabled) {
    const cfg = p[play];
    const missing = requiredOddsKeys(play, zodiacYear).filter((k) => !(Number(cfg.odds?.[k]) > 0));
    if (missing.length > 0) {
      const head = missing.slice(0, 5).join('、');
      issues.push({ play, message: `${missing.length} 个投注项未配赔率(${head}${missing.length > 5 ? ' 等' : ''})` });
    }
    const min = Number(cfg.minCents); const max = Number(cfg.maxCents);
    if (!(min > 0)) issues.push({ play, message: '单注下限必须大于 0' });
    if (!(max > 0)) issues.push({ play, message: '单注上限必须大于 0' });
    else if (min > max) issues.push({ play, message: '单注下限大于上限' });
  }
  return issues;
}

// ── 改本期赔率:每个玩法的单选项上限落什么值(纯函数,`setDrawOdds` 入库前调它)──────
// 两条规则,都站在「不在卖到一半时改变封顶」那一边:
//  ① 请求里某个玩法**缺** `maxOptionCents` → 沿用本期快照原值,**不落成 0**(0 = 不限;
//     「缺键 = 不限」正是盘点 #1 的形状)。快照里也没有 → 仍然不写,与改之前一样不封顶。
//  ② 期次**投注中**、而快照里这个玩法**本来就没有**上限(= 发布前被旧接口剥掉的存量期)→
//     忽略请求里的值,保持不封顶直到封盘。后台「本期赔率」弹窗不显示上限,却会把配置里当前的值
//     一起提交 —— 不挡的话,运营改一次赔率,这一期就在卖到一半时开始拒注,而运营不知道自己改了上限
//     (PO 2026-09-11 选 A;决定 1「存量不补回:中途封顶会拒掉玩家接下来的注」)。
//     草稿 / 排队期还没有注单,照请求写入。
// 其余字段原样取请求里的值(整份替换本期赔率,与改之前相同)。
export function resolveDrawOptionCaps(requested: PlaysInput, snapshot: unknown, status: string): PlaysInput {
  const snap = (snapshot && typeof snapshot === 'object' ? snapshot : {}) as Record<string, { maxOptionCents?: unknown } | undefined>;
  const out: PlaysInput = {};
  for (const [play, cfg] of Object.entries(requested)) {
    const { maxOptionCents: asked, ...rest } = cfg;
    const prev = snap[play]?.maxOptionCents;
    const cap = typeof prev !== 'number'
      ? (status === 'OPEN' ? undefined : asked)   // 快照里没有:投注中 → ②;还没开卖 → 照请求
      : (asked ?? prev);                          // 快照里有:请求缺 → ①
    out[play] = cap === undefined ? rest : { ...rest, maxOptionCents: cap };
  }
  return out;
}
