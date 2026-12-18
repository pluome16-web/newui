// 打码贡献**按场馆定价**的取值口径(纯层:无 IO、无 `server-only`,所以能真跑单测)。
// PRD `2026-09-07-rebate-venue-split` §3.4;战役 T09。
//
// ── 这个文件回答一件事:这一笔注,按几成推进奖金的打码进度 ────────────────────
// 打码贡献是**风控的闸**,不是福利:百家乐同押庄闲几乎无风险就能洗完 15 倍打码,
// 所以要能把那类玩法压到 50% 甚至 0。它此前和 VIP 经验那个旋钮挤在同一页、共用一条
// 五层运行时继承链;现在行是**场馆**(与返水同一张表),一款游戏恰好落一行。
//
// ── 🔴 默认方向与返水**相反**,这是本文件最要紧的一句话 ──────────────────────
//
// |                      | 场馆行**没定过价**   | 游戏**归不到任何场馆** |
// |----------------------|---------------------|----------------------|
// | 返水(`rebateVenueSpec`) | **不计提**(不发钱)   | 不返水                |
// | 打码(本文件)          | **100%**(照常推进)   | **0%**(PRD D-11 c)   |
//
// 两者都是「安全方向」,只是安全的含义相反:**返水的安全是不发钱,打码的安全是照常推进**。
// 把「没定过价」也当成 0% 的后果是**每一笔新发的奖金都永远打不完码** ——
// 玩家的钱锁死在奖金里,而后台每一页都正常、账目全对、零报错。
// T09 交付时 `wager.byVenue` 是**空的**(物化是 T11),所以那一刻整站都走这一档:
// 写反一个默认值 = 全体玩家的奖金当场卡死。`test/wagerVenueSpec.test.ts` 第一条钉住它。
//
// 「归不到任何场馆 = 0%」则是 PRD D-11 c 显式选的 fail-closed:未归属是一个**看得见**
// 的状态(「生效值总览」页标红),不是静默兜底。
//
// ⚠️ **这个文件不许 import `prisma` / `gameCategories.ts` / `gamePlane.ts`。**
//    前两个的引用链上有 `prisma`,拉进来这一层就不再是纯的(断言要连着数据库跑);
//    `gamePlane.ts` 是 C 阶段要退役的东西(T13 已退掉发放侧那部分,只剩存量两支),从这里指过去等于把新地基钉在
//    一根准备拆掉的柱子上(与 `rebateVenueSpec` 文件头同一条)。
import { venueGameKey } from './venueSpec';
import { COEF_FULL_BPS, coefBpsOf, coefIsEmpty, normalizeCoefMap, turnoverCoefOf, type TurnoverCoefMap } from './turnoverCoef';

/** 100% = 一分不打折。单位是万分比,与返水费率、有效投注系数一致。 */
export const WAGER_FULL_BPS = 10_000;

/**
 * `Tenant.config.wager` 的形状。
 *
 * ⚠️ **这份类型是写入路由那条 zod 的事实源**,`test/wagerVenueSpec.test.ts` 逐键钉着:
 * `z.object()` 默认**剥掉未声明的键、不报错不警告** —— 加了字段没加 zod 的形态是
 * 运营改了、界面显示改了、值被静默丢弃(2026-08-06 提现三键实撞两道防盗提币的闸)。
 */
export interface WagerBlock {
  /** `byVenue[场馆key] = bps`。**缺 key = 100%**(见文件头的默认方向表)。 */
  byVenue?: Record<string, number>;
  /** 打码排除名单:算流水、返水照返,但**打码进度不推**(PRD §3.4,与返水那份分开)。 */
  excluded?: string[];
}

/** 逐键守卫用的键清单 —— 加字段时这里、`WagerBlock`、zod 三处一起改。 */
export const WAGER_BLOCK_KEYS = ['byVenue', 'excluded'] as const;

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * 从 `Tenant.config` 里把这一块取出来。**收 unknown**:库里那一列是 jsonb,
 * 谁都可能往里写(修数据脚本、旧版本、手改),类型断言在这一层不作数。
 */
export function wagerBlockOf(config: unknown): WagerBlock {
  const cfg = isObj(config) ? config : {};
  return isObj(cfg.wager) ? (cfg.wager as WagerBlock) : {};
}

/**
 * 这一行场馆的打码贡献(万分比)。**没定过价 = 100%**(文件头那张表的左下格)。
 *
 * 两条容错口径,分开的理由不一样,别合并(与 `turnoverCoef.coefBpsOf` 同一套):
 * ① **是个数但越界** → 夹进 [0, 10000],保留运营的意图方向;
 * ② **压根不是个数**(null / 空串 / 乱码 / 对象)→ **当作没定价,回 100%**。
 *    乱码不是意图,把它当成 0 的后果是那一行的游戏**静默地永远打不完码**。
 */
export function venueWagerBps(block: WagerBlock, venueKey: string): number {
  const raw: unknown = block.byVenue?.[venueKey];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return WAGER_FULL_BPS;
  const n = Math.floor(raw);
  if (n < 0) return 0;
  if (n > WAGER_FULL_BPS) return WAGER_FULL_BPS;
  return n;
}

/**
 * 这款游戏在不在**打码**排除名单里(与返水那份是两份,各管各的)。
 *
 * 语义:**算流水、返水照返、打码进度不推**。高返还率的老虎机可以照常返水,
 * 但不许拿它洗奖金流水 —— 这正是两份名单必须分开的理由。
 *
 * **六合彩按彩种归并**(`hk6:tema` → `hk6`):推进时拿到的是玩法计量码,而运营在
 * 目录里看到的、名单里选的是彩种码。不归并的话名单选了也永远不命中(假配置面的标准形态)。
 * 归并判定复用 `venueSpec.venueGameKey`,**不许在这里另写一个 `indexOf(':')`**。
 */
export function isWagerExcluded(block: WagerBlock, gameCode: string): boolean {
  const list = block.excluded;
  if (!Array.isArray(list) || list.length === 0) return false;
  const merged = venueGameKey(gameCode);
  return list.some((c) => typeof c === 'string' && venueGameKey(c) === merged);
}

/** 定过价的行数(≠100% 的场馆数)。后台那句「共 N 行 · 已定价 M 行」由它算。 */
export function pricedVenueCount(block: WagerBlock): number {
  const m = block.byVenue;
  if (!isObj(m)) return 0;
  let n = 0;
  for (const k of Object.keys(m)) if (venueWagerBps(block, k) !== WAGER_FULL_BPS) n++;
  return n;
}

// ── 发放时冻结的快照(v2)────────────────────────────────────────────────────

/**
 * 一笔奖金**发放时冻结**的打码范围,新形状(PRD §3.4)。
 *
 * ⚠️ **`v` 这个字段就是版本判据本身**,不许改名、不许省 —— 写入侧(五个发放点)仍然
 * 逐笔冻结这份快照(PRD `2026-09-09-wagering-live-config` §3.5:**停读不停写**)。
 *
 * ⚠️ **勘误(2026-09-09,战役「打码实时读配置」T01)**:本段原写「`bonus.ts` 靠它分流到
 * 旧解析器 —— 旧解析器一行不动,已发出去的奖金口径原样不变」。**推进侧已经不读这份快照了**:
 * 它现在读**租户当前配置**,快照只剩一个用途 —— **是不是 `null`**(`null` = 活动选了
 * 「全部游戏」,恒 100%;非 `null` = 跟随配置)。见 `wagerContribOf`。
 * 五层旧解析器已随本单删除(PO 拍板「不管老格式」),v1 形状的存量快照因此也走当前配置。
 *
 * **这份快照里的价目从此没有消费方**,留着是「这笔奖金发放时规则长什么样」的历史记录。
 */
export interface WagerScopeV2 {
  v: 2;
  /** 场馆价目:`{场馆key: bps}`。**缺 key = 100%**(与 `venueWagerBps` 同一档)。 */
  venues?: Record<string, number>;
  /** 打码排除名单(游戏码)。 */
  excluded?: string[];
  /**
   * 有效投注系数,与返水共用同一个底数。**形状与 `Tenant.config.turnoverCoef` 完全一致**
   * (`{ byVenue, byGame }`),解析走**同一个** `normalizeCoefMap` + `coefBpsOf`。
   *
   * ⚠️ **不许为快照另写一套判别**(PRD `2026-09-08-turnover-coef-by-venue` §7 风险①):
   * 存量 v2 快照的 `coef` 是**旧平表**(`{游戏码: bps}`),而新形状若另起一套,
   * 两者在 JSON 里长得一模一样(都是 `Record<string, ...>`)—— 拿错一份去解析
   * 不会报错,只会让在途奖金的打码进度算错,玩家侧的表现是"打码怎么都推不完"。
   * 兼容读把旧平表读成「全是逐游戏例外」,逐位等价。
   */
  coef?: TurnoverCoefMap | Record<string, number>;
}

export function isWagerScopeV2(scope: unknown): scope is WagerScopeV2 {
  return isObj(scope) && scope.v === 2;
}

/** 从 `Tenant.config` 装配一份 v2 快照。**恒返回对象,不返回 null**(见下方注释)。 */
export function wagerScopeV2Of(config: unknown): WagerScopeV2 {
  const block = wagerBlockOf(config);
  const out: WagerScopeV2 = { v: 2 };
  // ⚠️ **哪怕三样都空也要落这份快照**,不许"没配就不落"。
  // 空快照与"没有快照"在 v2 下语义完全不同:没有快照 = 全游戏 100%(旧行为),
  // 空快照 = 按场馆算(未归属仍是 0%)。省掉它等于让新规则对没配过的租户静默不生效。
  if (isObj(block.byVenue) && Object.keys(block.byVenue).length) out.venues = { ...block.byVenue };
  if (Array.isArray(block.excluded) && block.excluded.length) out.excluded = [...block.excluded];
  const coef: TurnoverCoefMap = turnoverCoefOf(config);
  // 冻结**两层**(行价 + 例外)。`coefIsEmpty` 而不是 `Object.keys(coef).length` ——
  // 新形状下顶层恒有 `byVenue` / `byGame` 两个键,照旧写法会把空配置也冻进每一笔奖金。
  if (!coefIsEmpty(coef)) out.coef = { byVenue: { ...coef.byVenue }, byGame: { ...coef.byGame } };
  return out;
}

/**
 * 一笔注对某个 v2 奖金的打码贡献(万分比)。**解析顺序:系数 → 排除名单 → 场馆**(PRD §3.4)。
 *
 * `venueKey` 是**三态**,别把后两个合并:
 *  · `string`    —— 归到了这一行,取这一行的价(没定过价 = 100%);
 *  · `null`      —— **已解析,归不到任何场馆** → 0%(PRD D-11 c,fail-closed);
 *  · `undefined` —— **没解析出来**(调用方没查 / 查库失败)→ 场馆这一维**让开**,按 100%。
 *
 * 第三档为什么 fail-open:那是一次**临时故障**,不是一个配置状态。按 0% 算的话,
 * 一次抖动就让那一笔注的打码永久不推进(流水已写、退不回来),而故障恢复后没有任何
 * 东西会回来补 —— 与「未归属」不同,它在后台一个信号都不会留下。既有的 `planeKeys`
 * 也是这么处理的(`catch { planeKeys = undefined }`,注释原文「best-effort → 默认贡献」)。
 * 漏传的形态由**类型**挡住:`recordWagering` 的 `venueKey` 是必填属性(可以是 undefined,
 * 但必须写出来),漏了编译不过。
 *
 * 系数与场馆是**相乘**的:系数回答「这笔注算多少流水」,场馆回答「这些流水按几成推进打码」。
 * 向下取整,方向与 `effectiveTurnoverCents` / `computeRebate` 一致(误差归平台)。
 */
export function resolveWagerBpsV2(
  scope: WagerScopeV2,
  gameCode: string,
  venueKey: string | null | undefined,
): number {
  // ① 系数:0 = 这款游戏整个不算流水,后面两步就没有意义了。
  // `normalizeCoefMap` 让**存量平表快照**与新的两层快照走同一条兼容读(见 `WagerScopeV2.coef`)。
  //
  // **`venueKey` 原样传下去**(2026-09-09 战役 T04 接线):系数这一层与下面第 ③ 步读的是
  // **同一个** `venueKey`,三态语义也完全一致(见本函数上方那张表)—— 所以这里不许再判一次,
  // 更不许写成 `venueKey ?? undefined`:那会把「已解析、归不到任何场馆」(null)悄悄
  // 降级成「没解析出来」(undefined),未归属的游戏于是拿回 100% 系数,而第 ③ 步照样返回 0,
  // 两个数一起看仍然是 0 —— **合并掉的那一档在这个函数的返回值上完全看不出来**,
  // 直到有人把系数这一层单独拿去别处用。
  const coefBps = coefBpsOf(normalizeCoefMap(scope.coef), gameCode, { venueKey });
  if (coefBps <= 0) return 0;
  // ② 打码排除名单:算流水、返水照返,但打码不推。
  if (isWagerExcluded({ excluded: scope.excluded }, gameCode)) return 0;
  // ③ 场馆贡献。
  if (venueKey === null) return 0;              // 未归属 —— fail-closed
  const venueBps = venueKey === undefined
    ? WAGER_FULL_BPS                            // 没解析出来 —— 这一维让开
    : venueWagerBps({ byVenue: scope.venues }, venueKey);
  if (venueBps <= 0) return 0;
  if (coefBps >= COEF_FULL_BPS) return venueBps; // 最常见的一档:一次乘除都不做
  return Math.floor((coefBps * venueBps) / COEF_FULL_BPS);
}

// ── 一笔奖金这一刻按几成推进(三档取数)────────────────────────────────────────

/**
 * 这一笔的贡献比例**是从哪儿来的**。三档在返回值上一模一样(都可能是 100%),
 * **只有这个标签能把它们分开** —— 合并掉就再也分不出「活动承诺全游戏」与「配置取不到」
 * (PRD `2026-09-09-wagering-live-config` §3.3d)。
 *
 *  · `grantAllGames`     —— 那笔奖金的快照是 `null`:**有意的**,活动里选了「全部游戏」;
 *  · `liveConfig`        —— 其余一律:读租户**当前**配置(本战役改的就是这一档的取数时机);
 *  · `configUnavailable` —— 调用方拿不到配置(租户为 null / 查库失败)→ **故障兜底**。
 */
export type WagerContribSource = 'grantAllGames' | 'liveConfig' | 'configUnavailable';

/**
 * **这笔奖金这一刻归哪一份规则管** —— 推进侧与玩家展示侧共用的**唯一**判据
 * (PRD `2026-09-09-wagering-live-config` §3.3c,战役 T03)。
 *
 * 抽出来是因为它有**两个**消费方:`wagerContribOf`(算进度)与
 * `wagerScopeView.describeWagerScope`(画给玩家看)。两边各写一遍 `grantScope == null`
 * 的形态是**玩家看到的规则与实际推进不符**,而两处代码单看都对 —— 那正是本单要收口的东西。
 * ⚠️ 勘误(2026-09-11):「画给玩家看」那个消费方随奖金中心「打码范围」一起删了(PO 定,PRD
 * `2026-09-11-venue-name-vendor-only` §3.4)。判定仍由推进侧与游戏页标签经 `wagerContribOf` 共用这一份。
 *
 * 顺序承重:`null` 排在 `config === undefined` 之前。反过来的话,一次配置抖动会把
 * 「活动承诺全游戏」这一档报成「故障兜底」,而两者的 bps 恰好相同、结果上分不出来。
 */
export function wagerContribSourceOf(
  grantScope: unknown,
  config: WagerScopeV2 | undefined,
): WagerContribSource {
  if (grantScope == null) return 'grantAllGames';
  if (config === undefined) return 'configUnavailable';
  return 'liveConfig';
}

/**
 * 一笔注对**某一笔奖金**的打码贡献(万分比)+ 它是哪一档来的。
 *
 * ── 🔴 `null` 不是「没配置」,是活动里选了「全部游戏」 ──────────────────────────
 * schema 注释原文:`null = all games at 100%`。它由 `promoWagerScope('ALL_GAMES')` 落下,
 * 是运营在活动里**显式选的档**。**一刀切读配置**会让这些奖金当场被套上打码排除名单与
 * 场馆比例 —— 玩家的奖金变难打,**而那是他接受时看到的条件**(PRD §3.3b)。
 * 所以这一档排在最前:**config 有没有取到都不看**,恒 100%。
 *
 * ⚠️ `null` 还有第二种来源:**发放时漏传**(`vipRewards.ts` 那条注释把它写成缺陷)。
 * 两者在库里分不开,本函数**不区分**,与今天一致(PRD §3.3b′,不是回归)。
 * 要根治得在发放侧显式存一个「全游戏」标记 —— 已进 roadmap,不在这条链上修。
 *
 * ── 为什么「配置取不到」也回 100%,却必须与前两档分开 ────────────────────────
 * 那是一次**临时故障**,不是一个配置状态:按 0 算的话一次抖动就让那一段时间的打码
 * **永久不推进**(流水已写、退不回来),而故障恢复后没有任何东西回来补 ——
 * 与 `resolveWagerBpsV2` 里 `venueKey === undefined` 那一档同一条理由。
 * 调用方拿到 `configUnavailable` **必须留一条信号**(见 `bonus.recordWagering`):
 * 三档在返回值上不可分,信号是唯一能把它们分开的东西。
 *
 * ⚠️ **绝不许把这次计算提到「逐笔奖金」的循环外面**:同一个玩家的一次下注,循环里会
 * 同时有 `null` 快照(恒 100%)与其余(读配置)两种来源。提出去算一次会把 `null` 那一档
 * 吃掉 —— 一笔「全游戏 100%」的奖金开始被排除名单卡住,**不报错**(PRD §3.3c′)。
 */
export function wagerContribOf(a: {
  /** `BonusGrant.wageringGameScope` **原样**(jsonb,可能是任何形状)。这里只判 null / 非 null。 */
  grantScope: unknown;
  /** 租户**当前**的打码配置,由调用方在打开下注事务之前解析好;`undefined` = 取不到。 */
  config: WagerScopeV2 | undefined;
  gameCode: string;
  /** 三态,语义见 `resolveWagerBpsV2`(行 key / `null` 未归属 / `undefined` 没解析出来)。 */
  venueKey: string | null | undefined;
}): { bps: number; source: WagerContribSource } {
  // 分档判定**只有 `wagerContribSourceOf` 一处**(见它的文件内说明):玩家展示侧读的是
  // 同一个函数,所以「画出来的那句话」与「下一笔注怎么算」结构上不可能分叉。
  const source = wagerContribSourceOf(a.grantScope, a.config);
  if (source !== 'liveConfig') return { bps: WAGER_FULL_BPS, source };
  return { bps: resolveWagerBpsV2(a.config as WagerScopeV2, a.gameCode, a.venueKey), source };
}

// ── 表单侧(% ↔ bps)────────────────────────────────────────────────────────
//
// 抽在这里而不是留在 `'use client'` 的页面文件里,理由与 `rebateRulesFormSpec` 同一条:
// 留在那边等于**零覆盖**(测试文件 import 一个 antd 组件跑不起来),而这里有一条
// 决定钱的规则 ——「100% 的行不落库」。

/** 价目表 → 表单(**百分比**)。列出的每一行都要有值:没定过价的显示 100。 */
export function bpsFormFromBlock(block: WagerBlock, venueKeys: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of venueKeys) out[k] = venueWagerBps(block, k) / 100;
  return out;
}

/**
 * 表单 → 价目表,**并把等于 100% 的行删掉**(只存例外,与 `turnoverCoef.withCoef` 同一口径)。
 *
 * 删而不是存 10000 有两个理由:
 * ① 页脚「共 N 行 · 已定价 M 行」里的 M 才减得下来 —— 存着的话改回 100% 的行会被
 *    一直算成例外,运营看到的数只增不减;
 * ② 战役裁决 D-26:自动建出来的厂商行**不写显式值**,「运营还没设」与「运营决定设成 X」
 *    要分得开。而对打码来说两者的**取值**恰好相同(都是 100%),所以删掉零风险。
 */
export function bpsFormToConfig(form: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, pct] of Object.entries(form)) {
    const bps = Math.round(Math.max(0, Math.min(100, Number(pct) || 0)) * 100);
    if (bps !== WAGER_FULL_BPS) out[k] = bps;
  }
  return out;
}
