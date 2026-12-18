// 「这笔注算多少流水」的**唯一口径**(纯层:无 IO,所以能真跑单测)。
// PRD `2026-09-07-rebate-venue-split` §3.1 / §4;PRD `2026-09-08-turnover-coef-by-venue`
// §3.1 / §3.2 / §3.3(战役「系数按场馆定价」T01)。
//
// ── 这个文件回答一件事:一笔注的**有效投注**是多少 ──────────────────────────
// 返水、奖金打码进度、VIP 成长值此前各有一套「算不算流水」的口径,对不上账。
// 新做法:每款游戏一个**有效投注系数**(0–100%),三个消费方**都**乘它,
// 系数 0 = 该游戏整个不算流水。系数只在这里定义一次。
//
// ── 2026-09-09 起:**场馆行价 + 逐游戏例外**两层 ────────────────────────────
// 原来只能逐款游戏配。真正要修的不是「配不动」,是**聚合商每批带进来几百款新游戏
// 一律拿默认 100%,而同场馆的老游戏是 50%** —— 同一批游戏算法不一致,而没有任何
// 东西会响。逐游戏存例外的设计对增量天生失效。
//
// ⚠️ **这个文件不许 import `games.ts` / `gameCategories.ts` / `prisma`。**
//    理由是**那几个模块的引用链上有 `prisma`** —— 拉进来这一层就不再是纯的,
//    断言从此要连着数据库跑(慢、不确定、还要造夹具),而纯层的全部价值就是
//    「喂数据形状跑一遍」。
//    (**不是**「import 会让测试文件整个中止」:那条机制说的是 npm 上真的 `server-only`
//     包会无条件抛错,而本仓库 2026-08-05 起把它 vendor 成了空实现并提交进仓库,
//     干净检出上也是空实现 —— 那条危险目前是消掉的,别照抄它当理由。)
//
// ⚠️ **归属解析不在这里**。这一层只**收**一个已经解析好的 `venueKey`
//    (`venueSpec.venueOf` / `venueOfGame` 是唯一那份实现)。绝不在系数这一侧
//    再写一遍「这款游戏属于哪一行」—— 两份判定必漂,而漂了之后后台预览的系数
//    就不是计提真正用的那个。
import { venueGameKey } from './venueSpec';

/** 100% = 一分不打折。系数的单位是**万分比**,与 `gamePlane` 的 bps 一致。 */
export const COEF_FULL_BPS = 10_000;

/**
 * 存储形状(PRD `2026-09-08-turnover-coef-by-venue` §3.1,D-1):
 *
 * ```
 * Tenant.config.turnoverCoef = {
 *   byVenue: { [venueKey]:  bps },   // 场馆行价,只存非 100% 的行
 *   byGame:  { [gameCode]:  bps },   // 逐游戏例外,只存非"行价"的款
 * }
 * ```
 *
 * 两层都**只存例外**:缺 key = 往下一层走。`byGame` 的键是**游戏目录里的那个码**
 * (六合彩按彩种归并,见 `coefBpsOf`);`byVenue` 的键是场馆行的 `key`。
 *
 * 值声明成 `unknown` 而不是 `number`:这一块住在 jsonb 里,谁都可能往里写
 * (修数据脚本、旧版本、手改),类型断言在这一层不作数 —— 容错在 `coefValueOf`。
 */
export interface TurnoverCoefMap {
  byVenue: Record<string, unknown>;
  byGame: Record<string, unknown>;
}

/**
 * 取系数时**必须**说清这款游戏归哪一行。用**必填属性**(值可以是 `undefined`)
 * 而不是可选参数:漏传的形态是那一处静默按「没有场馆」算(恒 100%)且**不报错**,
 * 而这里决定的是发多少钱。写成必填属性,漏了编译不过。
 */
export interface CoefScope {
  /** 见 `coefBpsOf` 里的三态表 —— `null` 与 `undefined` **语义完全不同**,别合并。 */
  venueKey: string | null | undefined;
}

const EMPTY_COEF: TurnoverCoefMap = { byVenue: {}, byGame: {} };

/** 是不是一张"子表"。`typeof null === 'object'` 与数组都要挡掉,否则判别式会误判。 */
function isCoefSubMap(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 把库里那块 unknown 归一成两层形状。**旧平表原样读成 `{ byGame: <平表> }`** ——
 * 语义完全等价(旧数据本来就全是逐游戏例外),所以本需求**零迁移**。
 *
 * 🔴 **这条兼容读是整个改动最承重的一行。** 丢掉它 = 存量租户配过的系数
 * **全部静默回落 100%**,而后台看着一切正常(返水少发、打码推得飞快、经验多涨)。
 * `test/turnoverCoef.test.ts` ⑩ 逐位钉住它,拆掉必红。
 *
 * **判别式靠形状,不靠版本号**:旧平表的值**全是数字**,所以 `byVenue` / `byGame`
 * 在旧数据里要么不存在、要么是数字,**永远不可能是对象**。
 *
 * ⚠️ **不许改成 `v: 2` 这类版本键**:平表里一个叫 `v` 的游戏码会让 `raw.v` 是数字,
 * 判定当场歧义;而"对象 vs 数字"这条永远分得开。
 */
export function normalizeCoefMap(raw: unknown): TurnoverCoefMap {
  if (!isCoefSubMap(raw)) return EMPTY_COEF;
  const nested = isCoefSubMap(raw.byVenue) || isCoefSubMap(raw.byGame);
  if (!nested) return { byVenue: {}, byGame: raw }; // 旧平表 = 全是逐游戏例外
  return {
    byVenue: isCoefSubMap(raw.byVenue) ? raw.byVenue : {},
    byGame: isCoefSubMap(raw.byGame) ? raw.byGame : {},
  };
}

/**
 * 从 `Tenant.config` 里把这一块取出来。**收 unknown**:库里那一列是 jsonb,
 * 谁都可能往里写(修数据脚本、旧版本、手改),类型断言在这一层不作数。
 */
export function turnoverCoefOf(config: unknown): TurnoverCoefMap {
  const cfg = (config as Record<string, unknown> | null) ?? {};
  return normalizeCoefMap(cfg.turnoverCoef);
}

/**
 * 一格的取值:**是数就夹住返回,不是数就返回 `null` 表示"当作没配、继续往下"**。
 *
 * 两条容错口径,分开的理由不一样,别合并(**两层各判一次**):
 * ① **是个数但越界** → 夹进 [0, 10000]。数是有人**故意**填的,夹住保留意图的方向
 *    (填 -1 想表达"不算",夹成 0;填 20000 想表达"翻倍",夹成 100% —— PRD 只允许
 *    0–100%,不做加成,那是活动的事)。
 * ② **压根不是个数**(null / 空串 / 乱码 / 对象)→ **当作没配**(返 `null`,由调用方
 *    继续往下一层)。乱码不是意图,把它当成 0 的后果是那款游戏**静默地一分返水都不发**,
 *    而后台看着一切正常(2026-07-25 那个"启用 = 保证零发放"的形态)。
 *    写入口(`api/admin/turnover-coef` 的 zod)已经把非整数挡在外面,所以这一档
 *    只会由绕过接口的写入产生 —— 那种情况下"当作没配"是唯一不会静默扣钱的选择。
 */
function coefValueOf(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const n = Math.floor(raw);
  if (n < 0) return 0;
  if (n > COEF_FULL_BPS) return COEF_FULL_BPS;
  return n;
}

/**
 * 这款游戏的系数(万分比)。**解析顺序:逐游戏例外 > 场馆行价 > 100%**(PRD §3.2,D-2)。
 *
 * 例外优先于行价 ——「例外」的定义就是这一款不跟着行走。
 *
 * **`venueKey` 是三态,三档语义各不相同,合并任意两档都会出事**(PRD §3.3,D-3):
 *
 * | `venueKey` | 取什么 | 为什么 |
 * |---|---|---|
 * | `string`    | 例外 → 行价 → 100% | 正常路径 |
 * | `null`      | **0** | **已解析,归不到任何场馆**。与返水、打码**同向 fail-closed**:未归属 = 这批游戏整体摘出经济规则(不返水、打码 0%、经验也不涨) |
 * | `undefined` | **100%** | **没解析出来**(调用方没查 / 查库失败)。那是一次**临时故障**,不是一个配置状态 —— 按 0 算的话,一次数据库抖动就让那一段时间的经验**永久不涨**(流水已过、退不回来),故障恢复后没有任何东西会回来补,后台也不留一个信号 |
 *
 * ⚠️ **一句 `if (!venueKey) return 0` 就能把后两档合并掉,而合并之后测试多半还是绿的**
 * (正常路径不受影响)。所以三档在这里**各占一个分支、各有一条断言**
 * (`test/turnoverCoef.test.ts` ⑫,并做过合并式证伪)。写法照既有的打码解析器
 * `wagerVenueSpec.resolveWagerBpsV2` —— 它已经把同样三档分开处理过。
 *
 * `null` 那一档**排在例外之前**:未归属是「这批游戏整体摘出经济规则」,不是「按哪个价」,
 * 所以一款挂着例外的游戏一旦未归属,同样是 0(与 `resolveWagerBpsV2` 里
 * `venueKey === null` 压过非零 coef 的形状一致)。
 *
 * **六合彩按彩种归并**(`hk6:tema` → `hk6`):计提拿到的是**玩法计量码**,
 * 而游戏目录里只有彩种码 `hk6`(`lotteryCodes.ts` 顶部:玩法码不入目录)。
 * 不归并的话运营在目录页给六合彩配的系数**永远读不到** —— 字段在、开关在、没人读,
 * 后台显示正常而计提一分不打折。归并判定复用 `venueSpec.venueGameKey`,
 * **不许在这里另写一个 `indexOf(':')`**(两份判定必漂)。
 * 行价那一层不用归并 —— `venueKey` 本来就是场馆行的 key,不是游戏码。
 */
export function coefBpsOf(map: TurnoverCoefMap, gameCode: string, scope: CoefScope): number {
  // ⓪ 未归属(**已解析,归不到任何场馆**)→ fail-closed。
  if (scope.venueKey === null) return 0;
  // ① 逐游戏例外。
  const own = coefValueOf(map.byGame[venueGameKey(gameCode)]);
  if (own !== null) return own;
  // ② 没解析出来 —— 场馆这一维**让开**(fail-open),不是当成未归属。
  if (scope.venueKey === undefined) return COEF_FULL_BPS;
  // ③ 它所属场馆行的行价。
  const row = coefValueOf(map.byVenue[scope.venueKey]);
  if (row !== null) return row;
  // ④ 默认。
  return COEF_FULL_BPS;
}

/**
 * 某一行场馆的**行价**(没配 = 100%)。不看逐游戏例外 —— 要「这一行里最高的系数」的调用方
 * 自己把行内的例外合进来(`venueMarginSpec.effectiveCoefBps`)。容错口径与 `coefBpsOf` 同一个 `coefValueOf`。
 */
export function venueRowCoefBps(map: TurnoverCoefMap, venueKey: string): number {
  return coefValueOf(map.byVenue[venueKey]) ?? COEF_FULL_BPS;
}

/**
 * 有效投注 = 原始注额 × 系数。**BigInt 向下取整,零浮点**(金额铁律)。
 *
 * 向下取整的方向是有意的:取整误差归平台,不归玩家的对面 ——
 * 与 `computeRebate` 同向,两处一起看时不会出现"返水比有效投注还多"的怪数。
 */
export function effectiveTurnoverCents(betCents: bigint, coefBps: number): bigint {
  if (coefBps >= COEF_FULL_BPS) return betCents; // 最常见的一档:一次乘除都不做
  if (coefBps <= 0) return 0n;
  return (betCents * BigInt(coefBps)) / BigInt(COEF_FULL_BPS);
}

/** 一步到位:配置 + 游戏码 + 归属 + 原始注额 → 有效投注。三个消费方都该调这一个。 */
export function effectiveTurnoverOf(
  config: unknown,
  gameCode: string,
  betCents: bigint,
  scope: CoefScope,
): bigint {
  return effectiveTurnoverCents(betCents, coefBpsOf(turnoverCoefOf(config), gameCode, scope));
}

// ── 写入侧 ─────────────────────────────────────────────────────────────────

/**
 * 后台改系数时提交的**整个请求体**(`api/admin/turnover-coef` 的 PUT)。
 *
 * ⚠️ **这两份类型是那条 zod 的事实源**,`test/turnoverCoef.test.ts` ⑩ 逐键钉着:
 * `z.object()` 默认**剥掉未声明的键、不报错不警告** —— 加了字段没加 zod 的形态是
 * 运营改了、界面显示改了、值被静默丢弃(2026-08-06 提现三键实撞两道防盗提币的闸)。
 * 加字段时两处一起改,别只改一处。
 *
 * ⚠️ **判别式 `scope` 写在请求里,不由服务端猜**(2026-09-09,战役 T03;
 * 照 `api/admin/games/bulk` 那条,它的文件头写着为什么:靠「有没有传 gameCodes」
 * 来推断是不行的 ——「都没传」和「传了空」在 JSON 里分不出来)。
 * 两种写入改的是**同一个配置键的两半**(`byVenue` / `byGame`),意图分不清的代价
 * 是运营配行价的动作被当成配例外,而两边看起来都保存成功了。
 */
export interface CoefWriteVenueBody {
  /** 判别式:改**场馆行价**(场馆页那一列)。 */
  scope: 'venue';
  /** 场馆行的 `key`(`RebateVenue.key`),不是一级类别、也不是游戏码。 */
  venueKey: string;
  /** 万分比,0–10000 的整数。 */
  bps: number;
}

/** 同上,改的是**逐游戏例外**那一半(场馆页下方的例外板块)。 */
export interface CoefWriteGameBody {
  /** 判别式:改**逐游戏例外**。 */
  scope: 'game';
  /** 游戏目录里的码(六合彩传彩种码 `hk6`,不是玩法码)。 */
  gameCode: string;
  /** 万分比,0–10000 的整数。 */
  bps: number;
}

export type CoefWriteBody = CoefWriteVenueBody | CoefWriteGameBody;

export type CoefWriteError = 'not_integer' | 'out_of_range';

/** 一次改一款游戏的系数(后台目录页那一列就是这个动作)。 */
export function validateCoefBps(bps: unknown): CoefWriteError | null {
  if (typeof bps !== 'number' || !Number.isInteger(bps)) return 'not_integer';
  if (bps < 0 || bps > COEF_FULL_BPS) return 'out_of_range';
  return null;
}

/**
 * 把一次修改并进现有的 map,**并把等于 100% 的键删掉**(只存例外)。
 *
 * 删而不是存 10000:存着的话「共 N 款 · 例外 M 款」会把改回 100% 的那几款
 * 一直算成例外,运营看到的例外数只增不减 —— 而那个数正是这一列存在的意义。
 * 纯函数返回新对象,**不改入参**(调用方在 `updateTenantConfig` 的锁内回调里整块赋回)。
 *
 * ⚠️ 两个写入口**各只改自己那一半子键**(`byGame` / `byVenue`),不许整块替换 ——
 * 场馆页的两块(行价那一列 / 下方例外板块)住在同一个 `turnoverCoef` 键里,
 * 整块提交的话后保存的一块会把另一块打回旧值,而两处代码单看都对(PRD §7 风险⑤)。
 */
export function withGameCoef(map: TurnoverCoefMap, gameCode: string, bps: number): TurnoverCoefMap {
  const key = venueGameKey(gameCode);
  const byGame: Record<string, unknown> = { ...map.byGame };
  if (bps >= COEF_FULL_BPS) delete byGame[key];
  else byGame[key] = bps;
  return { byVenue: { ...map.byVenue }, byGame };
}

/** 同上,改的是**场馆行价**那一半。100% 的行同样是删键(见 `withGameCoef` 的理由)。 */
export function withVenueCoef(map: TurnoverCoefMap, venueKey: string, bps: number): TurnoverCoefMap {
  const byVenue: Record<string, unknown> = { ...map.byVenue };
  if (bps >= COEF_FULL_BPS) delete byVenue[venueKey];
  else byVenue[venueKey] = bps;
  return { byVenue, byGame: { ...map.byGame } };
}

/**
 * 例外条数(≠100% 的**游戏**数)。后台那句「共 N 款 · 例外 M 款」的 M 由它算。
 *
 * ⚠️ 只数 `byGame`。改形状之前它遍历的是整张平表,新形状下照旧写法会把
 * `byVenue` / `byGame` 两个**结构键**当成游戏码数进去 —— 运营会去找一款不存在的例外。
 * 行价有几行是另一个数(场馆列表自己有),不混进这个 M。
 */
export function coefExceptionCount(map: TurnoverCoefMap): number {
  let n = 0;
  for (const k of Object.keys(map.byGame)) {
    const v = coefValueOf(map.byGame[k]);
    if (v !== null && v !== COEF_FULL_BPS) n++;
  }
  return n;
}

/**
 * 两层都空。写回 `Tenant.config` 之前用它判「有没有东西要写」——
 * 新形状下 `Object.keys(map).length` **恒等于 2**,照旧写法会把一份空配置也写进库。
 */
export function coefIsEmpty(map: TurnoverCoefMap): boolean {
  return Object.keys(map.byVenue).length === 0 && Object.keys(map.byGame).length === 0;
}
