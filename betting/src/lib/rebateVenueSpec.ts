// 返水**按场馆定价**的取值口径(纯层:无 IO、无 `server-only`,所以能真跑单测)。
// PRD `2026-09-07-rebate-venue-split` §3.3 / §4;战役 T04。
//
// ── 这个文件回答四件事 ──────────────────────────────────────────────────────
//   ① 这个租户还返不返水(总开关,与 VIP 总开关脱钩,PRD D-1);
//   ② 这一行场馆按什么价、什么时候结(矩阵 / 阶梯 · 实时 / 日结);
//   ③ 这款游戏在不在返水排除名单里;
//   ④ 这个等级的日封顶是多少(存储已从 `vip.tiers[].dailyRebateCapCents` 搬来,PRD D-10)。
//
// 费率的**算术**仍然全在 `rebate.ts`(`rebateRateBps` / `computeRebate` / `applyDailyCap`),
// PRD §0 定它一行不改。本文件只负责「喂哪一份配置给它」。
//
// ⚠️ **没有运行时兜底,也不许加。** 旧模型的五层继承链(逐游戏 → 自建二级 → 厂商 →
//    一级 → 默认)留空往上找,而默认层「留空 = 100%」在 2026-07-25 误配过一次,
//    失败形态是**看起来一切正常、钱按错的档发出去**。新模型里:
//      · 游戏归不到场馆 → 不计提(判定在 `venueSpec.venueOf`,那里返回 null);
//      · 场馆没有定过价 → 不计提(见 `venueRateConfig` 的注释,那**不是**费率兜底);
//      · 场馆定过价但填的是 0 → 计提一行、返水 0(「每格真值」里的 0 是真值)。
//    后两者的区别只有一处看得见:定过价的行会在返水规则页上显示出来,并且
//    玩家的「今日已打」会算上它 —— 那正是阶梯定档要用的底数。
//
// ⚠️ **这个文件不许 import `prisma` / `gameCategories.ts` / `gamePlane.ts`。**
//    前两个的引用链上有 `prisma`,拉进来这一层就不再是纯的(断言要连着数据库跑);
//    `gamePlane.ts` 则是 C 阶段要整份退役的东西,从这里指过去等于把新地基
//    钉在一根准备拆掉的柱子上。喂给 `rebateRateBps` 的形状因此**在本文件另立一份**
//    (`VenueRateConfig`),靠结构类型对上 —— 两边字段一样,不需要共享声明。
import { DEFAULT_VIP_TIERS } from './vipConfig';
import { venueGameKey } from './venueSpec';

export type RebatePricing = 'matrix' | 'tiered';
export type RebateSettleMode = 'realtime' | 'daily';

/** 一档阶梯:当日该场馆有效投注达到 `minCents` 时,**全额**按 `bps` 返(不分段)。 */
export interface RebateTier { minCents: number; bps: number }

/**
 * 喂给 `rebate.rebateRateBps` 的一份配置。字段与 `gamePlane.RebateConfig` 一致,
 * 但**刻意不 import 那个类型**(见文件头第二条 ⚠️)。
 */
export interface VenueRateConfig {
  mode: RebateSettleMode;
  pricing: RebatePricing;
  matrix?: Record<string, number>;
  tiers?: RebateTier[];
}

/**
 * `Tenant.config.rebate` 的形状。
 *
 * ⚠️ **这份类型是 `api/admin/tenant` 那条 zod 的事实源**,`test/rebateVenueSpec.test.ts`
 * 逐键钉着:`z.object()` 默认**剥掉未声明的键、不报错不警告** —— 加了字段没加 zod 的形态是
 * 运营改了、界面显示改了、值被静默丢弃(2026-08-06 提现三键实撞两道防盗提币的闸)。
 */
export interface RebateBlock {
  /** 返水总开关(PRD D-1)。**未配 = 开**,与 `checkinEnabled` / `referralEnabled` 同一惯例。 */
  enabled?: boolean;
  /** 定价模式**全站二选一**(PRD §3.3)。未配 = 矩阵。 */
  mode?: RebatePricing;
  /** 矩阵:`matrix[场馆key][等级] = bps`。 */
  matrix?: Record<string, Record<string, number>>;
  /** 阶梯:`tiers[场馆key] = [{minCents,bps}…]`,每行自己的门槛与档数。 */
  tiers?: Record<string, RebateTier[]>;
  /** 结算方式按场馆行配(PRD 审查 #6)。未配 = 日结。 */
  settleMode?: Record<string, RebateSettleMode>;
  /** 日封顶,下标 = VIP 等级,单位分。**0 = 不限**(与 `applyDailyCap` 同口径)。 */
  dailyCapByLevel?: number[];
  /** 返水排除名单:算流水、但不参与返水(PRD D-7,与打码那份分开)。 */
  excluded?: string[];
  /**
   * 场馆**利润空间**(万分比):平台每收 $1 原始注额、扣掉场馆费之后期望留下多少。
   * **只存运营填过的非自动行**;留空 = 不存键 = 未填;填 0 就存 0(真值)。
   * 全是自研游戏的行由代码自动取庄家优势,不存这里。口径见 `venueMarginSpec`
   * (PRD `2026-09-17-venue-margin`,ADR-52)。
   */
  venueMarginBps?: Record<string, number>;
}

/** 逐键守卫用的键清单 —— 加字段时这里、`RebateBlock`、zod 三处一起改。 */
export const REBATE_BLOCK_KEYS = [
  'enabled', 'mode', 'matrix', 'tiers', 'settleMode', 'dailyCapByLevel', 'excluded',
  'venueMarginBps',
] as const;

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * 从 `Tenant.config` 里把这一块取出来。**收 unknown**:库里那一列是 jsonb,
 * 谁都可能往里写(修数据脚本、旧版本、手改),类型断言在这一层不作数。
 */
export function rebateBlockOf(config: unknown): RebateBlock {
  const cfg = isObj(config) ? config : {};
  return isObj(cfg.rebate) ? (cfg.rebate as RebateBlock) : {};
}

/**
 * 还返不返水(PRD D-1)。**未配 = 开**,存量租户零回填。
 *
 * ⚠️ 它**不再看 VIP 总开关**:VIP 关掉时返水照常计提(D-1 明写「不再连带停返水」)。
 * 等级仍取 `User.vipLevel` —— VIP 关着时那个值不再变动,所以矩阵取的是**冻结等级**那一列。
 * 关闭返水的语义是「停止新计提」,**不是没收**:已计提的照常显示与领取
 * (`api/vip/rebate/claim` 早就是这个语义,见那里的文件头)。
 */
export function rebateEnabledOf(config: unknown): boolean {
  const v = rebateBlockOf(config).enabled;
  return typeof v === 'boolean' ? v : true;
}

/** 全站定价模式。未配 = 矩阵。 */
export function rebatePricingOf(block: RebateBlock): RebatePricing {
  return block.mode === 'tiered' ? 'tiered' : 'matrix';
}

/**
 * 这一行场馆什么时候结。未配 = **日结**(PRD 审查 #6)。
 *
 * ⚠️ **阶梯模式下恒为日结**(PRD D-5):阶梯要等一天打完才知道落哪档,实时结算下
 * 「当日该场馆有效投注」永远是这一笔的额度,算出来的档几乎恒为最低档 —— 那不是限制,
 * 是**静默算错**。所以这里把它按死在一处,而不是指望每个调用点自己记得。
 * 存着的 `realtime` 不删:切回矩阵时它要原样生效(「另一套数据保留不生效」同一条)。
 */
export function venueSettleMode(block: RebateBlock, venueKey: string): RebateSettleMode {
  if (rebatePricingOf(block) === 'tiered') return 'daily';
  return block.settleMode?.[venueKey] === 'realtime' ? 'realtime' : 'daily';
}

/**
 * 这一行场馆当前的费率配置;**没定过价返回 null = 不计提**。
 *
 * ⚠️ **这不是费率兜底,是「这一行还没进价目表」。** 区别在方向:
 * 兜底会给一个**编出来的费率**去发钱(旧默认层的形态),而这里是**一分不发、一行不建**,
 * 与「未归属」同向 —— fail-closed,且在返水规则页上看得见(那一行的格子是空的)。
 *
 * 为什么必须有这一档:T02 的自动建行会给每个 (厂商, 一级) 建出场馆行,而**建行不写费率**。
 * 没有这一档的话,那 5 个从来没配过返水的租户会在切换当天开始为每一笔注建计提行
 * (返水 0),凭空多出一条热路径与一堆 0 行,而 PRD §4 要求它们「与切换前逐位相同」。
 * 物化(T06)会把每一格填成显式的数,那之后这一档正常情况下不再命中。
 *
 * 填了但全是 0 **不算没定价**:0 是「每格真值」里的真值,那一行照常计提、返水 0,
 * 玩家的「今日已打」也照常算上它(阶梯定档要用它当底数)。
 */
export function venueRateConfig(block: RebateBlock, venueKey: string): VenueRateConfig | null {
  const pricing = rebatePricingOf(block);
  const mode = venueSettleMode(block, venueKey);
  if (pricing === 'tiered') {
    const tiers = block.tiers?.[venueKey];
    if (!Array.isArray(tiers) || tiers.length === 0) return null;
    return { mode, pricing, tiers };
  }
  const matrix = block.matrix?.[venueKey];
  if (!isObj(matrix) || Object.keys(matrix).length === 0) return null;
  return { mode, pricing, matrix: matrix as Record<string, number> };
}

/**
 * 这款游戏在不在返水排除名单里。**算流水(打码与成长照推),但不参与返水**(PRD D-7)。
 *
 * 「不参与返水」= 整个不计提:不进桶、不记 `turnoverCents`、不建计提行。
 * 只把费率按 0 算是不够的 —— 阶梯模式下它的流水会把玩家顶进更高一档,
 * 于是一款「不返水」的游戏反而**抬高了别的游戏的返水**,而那正是排除名单要防的。
 *
 * **六合彩按彩种归并**(`hk6:tema` → `hk6`):计提拿到的是玩法计量码,而运营在目录里
 * 看到的、排除名单里选的是彩种码。不归并的话名单选了也永远不命中(假配置面的标准形态)。
 * 归并判定复用 `venueSpec.venueGameKey`,**不许在这里另写一个 `indexOf(':')`**。
 */
export function isRebateExcluded(block: RebateBlock, gameCode: string): boolean {
  const list = block.excluded;
  if (!Array.isArray(list) || list.length === 0) return false;
  const merged = venueGameKey(gameCode);
  return list.some((c) => typeof c === 'string' && venueGameKey(c) === merged);
}

/**
 * 这个等级的日封顶(分)。**0 = 不限**,与 `rebate.applyDailyCap` 同口径。
 *
 * 存储 2026-09-07 从 `vip.tiers[].dailyRebateCapCents` 搬到这里(PRD D-10):值留在
 * `vip.tiers` 数组里而编辑入口在返水页的话,返水页每次保存都要整包提交 `tiers`,
 * 而接口对数组**不浅合并** —— 会把 VIP 页刚改的等级表整个打回去。
 *
 * **没配这一档 → 取平台默认表**(`DEFAULT_VIP_TIERS`),不是「不限」:
 * ① 「不限」是 fail-open,一个没人配过的租户会突然没有封顶,而封顶正是防刷的那道闸;
 * ② 这与今天的行为逐位相同 —— 今天没配 `vip.tiers` 的租户走的就是 `DEFAULT_VIP_TIERS`
 *    (`vipConfig.getVipTiers` 的回退),所以新建租户切换前后拿到的是同一个数。
 *
 * ⚠️ **刻意不回退到该租户自己的 `vip.tiers`。** 那样写会让 T06 的物化对照报告
 * 恒为零差异 —— 报告要验的正是「值有没有被复制过来」,而回退会替它把答案补上,
 * 于是那道硬闸(PRD §7:日封顶差异为零才许切换)变成一句永远为真的话。
 */
export function dailyCapCentsFor(block: RebateBlock, level: number): bigint {
  const arr = block.dailyCapByLevel;
  if (Array.isArray(arr)) {
    const raw = arr[level];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return BigInt(Math.floor(raw));
  }
  const t = DEFAULT_VIP_TIERS.find((x) => x.level === level)
    ?? DEFAULT_VIP_TIERS[DEFAULT_VIP_TIERS.length - 1];
  return t?.dailyRebateCapCents ?? 0n;
}

/**
 * 阶梯模式**保存前**必须拦下的那些行:配着实时结算的场馆。
 *
 * ⚠️ 勘误(2026-09-10,T104):本条原写「矩阵 → 阶梯**切换前**必须拦下」(PRD 审查 #5)。
 * PO 2026-09-10 拍板 A+C:**切换自由、保存时拦** —— 切换只改表单、配置一个字都不动,
 * 真正会改变玩家体验的动作是**保存**。现在的三个消费方:返水规则页 `save()`(不发请求、列出行名)·
 * 同一页阶梯视图的橙色标记与 Alert · tenant PUT 接口(绕过页面同样 400)。**判定只有这一份。**
 *
 * 为什么要拦而不是静默改:阶梯只支持日结(见 `venueSettleMode`),所以存进去之后
 * 这些行会从「下注即到账」变成「次日结算」—— 那是玩家能感觉到的变化。
 * 静默存的形态是运营改了一个下拉,而客服第二天开始接到「我的返水怎么不到账了」。
 *
 * 返回的是**场馆 key 列表**,调用方负责翻成展示名 —— 拒绝文案要说得出是哪几行。
 */
export function realtimeVenuesBlockingTiered(block: RebateBlock, liveVenueKeys: readonly string[]): string[] {
  const sm = block.settleMode;
  if (!isObj(sm)) return [];
  // ⚠️ **只列当前真实存在的行**(2026-09-08 PO 实机撞到)。
  //
  // 这个清单是从 `settleMode` 的**键**读出来的,而那份配置里会留下**孤儿键** ——
  // 场馆行被删掉之后,它在四块费率配置里的键不会跟着消失。实撞的形态:
  // 运营点「按打码阶梯」,弹窗列出 `m:game:plinko` 说它还配着实时结算,
  // **而页面上根本没有这一行** —— 运营无从下手,那个模式从此切不过去。
  //
  // 判据与 `wagerScopeView` 那条「查不到名字就绝不把编号显示给玩家」同源:
  // **界面上出现的每一个场馆编号,都必须是这一页列得出来的行**。
  // 写侧的孤儿键清理是另一半(`venues.clearOrphanVenueRates`),但读侧不能指望它 ——
  // 手工删行、修数据脚本、并发,都会在两次清理之间留下孤儿。
  const live = new Set(liveVenueKeys);
  return Object.entries(sm)
    .filter(([k, v]) => v === 'realtime' && live.has(k))
    .map(([k]) => k)
    .sort();
}
