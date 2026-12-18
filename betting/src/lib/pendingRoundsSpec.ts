/**
 * **悬单**(有下注、没有下文的三方局)的判定层 —— 纯模块:无 IO、无 prisma、无 `server-only`。
 *
 * PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.4(PO 拍板 P-4「只做人工作废」、
 * Q3「阈值 24 小时,平台级不给租户覆盖」)。
 *
 * ── 悬单是从**我方账本这一侧**看的,不是从对方那一侧 ────────────────────────
 * 结算页已经有一档「陈年未对上」(T14),那一档回答的是**「对方认不认这笔账」** ——
 * 它拿我方的局去比对方给的注单明细,差异来自两份账。
 * 本层回答的是另一件事:**「我方这一注有没有下文」** —— 只看我方 `ProviderTransaction`:
 * 有 `BET`,而这一局既没派彩、也没退款、也没完结。两者在同一局上可以同时成立,
 * 也可以各自单独成立(对方那边可能压根没有这一局,也可能有而一直是 Ongoing),
 * **所以不能合成一个查询** —— 合了之后「对方没给注单」会把「我方这一注悬着」盖掉。
 *
 * ── 为什么类型集合不许在这里手写 ────────────────────────────────────────────
 * 本战役已经为「新增一个 `ProviderTransaction.type` 字面值而某个消费方没跟上」
 * 单开过两张任务单(`task-20` / `task-21`),后果一律是**账目全对而某个口径静默算错**。
 * 所以这里**一个类型字面值数组都不写**,改成两层:
 *
 * ① 登记表里的每个值都要在 `ROLE_OF` 里表态 —— 它是 `Record<ProviderTxnType, …>`,
 *    **少一个键编译不过**(与 `reverseRoundEffects` 的「四样逐样表态」同一形状);
 * ② 登记表里**没有**的字面值(如 EliteHubz `/complete` 落的完结锚 `COMPLETE`)
 *    一律当成「这一局有下文」。方向是安全的那一边:**不知道就别说它悬着** ——
 *    把一个其实已经结清的局报成悬单,运营点一下作废就是二次退款。
 *
 * ⚠️ ②不是偷懒,是刻意的:`COMPLETE` 这个字面值今天**确实不在** `PROVIDER_TXN_TYPES` 里
 * (它不参与净额,`providerTxnNet` 那张表只收进桶的值),而它正是「局已完结」的锚。
 * 在这里点名 `'COMPLETE'` 等于把它抄成第二份;走「未登记 = 有下文」这条,
 * 它与将来任何一个新写侧字面值都自动被认成下文。
 *
 * ── 「同局」的键只有一处 ────────────────────────────────────────────────────
 * 分组一律用 `providerRoundKey`(`providerCapabilities.ts`)。**绝不按 `roundRef` 分组** ——
 * cryptogame 与 EliteHubz 的局号都只是场次号、跨游戏跨玩家会撞号(那张能力表的
 * `compositeRoundRef` 就是为此存在),按裸局号分组会把两个玩家的两局并成一条,
 * 而合并之后的那一条**金额是两个人的和** —— 作废它就是照着一个错的数退钱。
 */

import { EH_BETNSETTLE_TYPE, EH_BETNSETTLE_WIN_SUFFIX, ehVendorSegment, isBetNSettleTxRef } from './elitehubzReconcileSpec';
import { PROVIDER_CAPS, capsOf, providerRoundKey, type ProviderRoundKeyInput, settlementSignalOf } from './providerCapabilities';
import { pendingOverdueAt, pendingOverdueCutoff } from './adminRoundSpec';
import { PROVIDER_TXN_TYPES, type ProviderTxnType } from './providerTxnNet';

/** 这一行在「这一局有没有下文」这个问题上算什么。 */
export type PendingRole =
  /** 玩家押出去的钱 —— 它让这一局成为候选。 */
  | 'stake'
  /** 这一局有下文了(派彩 / 退还本金 / 收回派彩 / 完结锚)。 */
  | 'closes'
  /** 与「这一局结没结」无关的旁挂调整(对方不经下注直接改余额)。 */
  | 'openEnded';

/**
 * **登记表里每个值逐个表态。少一个键编译不过。**
 *
 * `ADJUST` / `CREDIT` 是对方**不经下注直接改余额**的两个方向(`/wallet` Type 15/16、
 * `/promowin`、`/refund` Type 8)。它们会挂在某一局的 `roundRef` 上,但**不结清那一局** ——
 * 记成 `closes` 的话,对方给玩家发一笔促销金就会让同一局里悬着的那笔本金从报表上消失。
 */
const ROLE_OF: Record<ProviderTxnType, PendingRole> = {
  BET: 'stake',
  WIN: 'closes',
  REFUND: 'closes',
  WINBACK: 'closes',
  ADJUST: 'openEnded',
  CREDIT: 'openEnded',
};

/**
 * 某个 `ProviderTransaction.type` 的角色。
 *
 * **未登记的字面值一律 `closes`** —— 见文件头②。今天走到这一档的是 EliteHubz 的完结锚
 * `COMPLETE`;将来任何新写侧字面值也会自动落进这一档,而不是被当成「什么都没发生」。
 */
export function pendingRoleOf(type: string): PendingRole {
  return (ROLE_OF as Record<string, PendingRole | undefined>)[type] ?? 'closes';
}

// ── 「这一局有没有下文」的唯一判据(2026-09-18,T08 · D-286)──────────────────────

/**
 * 这一行**自己就把这一局结清了**吗 —— 今天只有 EliteHubz 的 BetNSettle(Type 19)。
 *
 * 对方一次回调同时下注与派彩,钱包**强制** `CompleteRound=true`(`ehBetNSettle` 里不是 true 就拒收),
 * 所以这种局一回调就完结了。派彩为 0(输了)时我方只落**一行 BET**,没有任何收尾行 ——
 * 只看行类型的话它永远「没有下文」:注单页恒为「待结算」,满阈值进平台悬单、挂着「作废退回」,
 * 运营一点就把玩家已经输掉的本金退回去(2026-09-18 PO 走查实测)。
 *
 * 判据**只复用** `isBetNSettleTxRef`,不另写一个正则 —— 补计任务早就用它排除 BetNSettle 局,
 * 两处各认一遍的形态就是本单要收掉的那种「同一件事两套口径」。
 * 不看供应商:别家的锚以 `:19` 结尾时会被认成已完结,那是「不知道就别说它悬着」那一侧
 * (文件头②),而补计任务今天就是这个口径(`betting_test` 实测别家 0 行,见 `verify/t08/恒定量.md`)。
 */
export function settlesOwnRound(t: { txRef: string }): boolean {
  return isBetNSettleTxRef(t.txRef);
}

/**
 * **这一行算不算这一局的「下文」** —— 全仓唯一判据(D-286)。
 *
 * = 类型是下文(`pendingRoleOf === 'closes'`:派彩 / 退还本金 / 收回 / 完结锚 / 任何未登记字面值)
 * **或者**它自己就结清了这一局(`settlesOwnRound`,BetNSettle 的下注行)。
 *
 * 消费方:平台悬单折叠 · AI 客服取数(经 `foldPendingRounds`)· 注单抽屉(`roundHasClosing`)·
 * 缺口面板的迟到派彩 · 补计任务。**注单页 SQL 是它的第二份实现**(`providerRoundsSql` 的 `hasClosing`,
 * 裸 SQL 聚合算不动 JS 谓词),两份由 `closingTxRefSqlPattern` 连起来,并由
 * `scripts/e2e-eh-betnsettle.ts` ⑬ 拿真钱包落的行喂两侧逐局对账。
 * 只看 `pendingRoleOf` 判下文的写法**不许再出现** —— 那会漏掉 BetNSettle 输局。
 */
export function closesRound(t: { type: string; txRef: string }): boolean {
  return pendingRoleOf(t.type) === 'closes' || settlesOwnRound(t);
}

/** 这一局的行里有没有下文(`closesRound` 的整局版)。 */
export function roundHasClosing(rows: readonly { type: string; txRef: string }[]): boolean {
  return rows.some(closesRound);
}

/**
 * `settlesOwnRound` 的 **SQL 版**(Postgres `~` 正则),给注单页 `hasClosing` 用。
 *
 * 由 `isBetNSettleTxRef` 所用的两个常量拼出,不在 SQL 里手写 `19`。它与 `isBetNSettleTxRef`
 * 等价(`includes(':19')` 被尾段正则蕴含),`test/pendingRoundsSpec.test.ts` 拿一批锚逐个比对两边,
 * 真库那一半在 `e2e-eh-betnsettle` ⑬。`#` 在两种正则方言里都不是元字符。
 */
export function closingTxRefSqlPattern(): string {
  return `:${EH_BETNSETTLE_TYPE}(${EH_BETNSETTLE_WIN_SUFFIX})?$`;
}

/**
 * 登记表里的每个值都表过态了吗。
 *
 * 编译期已经由 `Record<ProviderTxnType, …>` 保证,但那件事**单测看不见** ——
 * 守卫要能真的跑一遍(纪律 ②ˣ:grep 证明不了谓词此刻返回什么)。
 * 返回没表态的那些值,空数组 = 全齐。
 */
export function unregisteredTxnTypes(): string[] {
  return PROVIDER_TXN_TYPES.filter((k) => !(k.type in ROLE_OF)).map((k) => k.type);
}

/**
 * **不算「下文」的那些类型**(`stake` 与 `openEnded`),从 `ROLE_OF` 派生。
 *
 * 给 SQL 侧用。SQL 里必须写成 `bool_or(type NOT IN (本名单))` 才等价于本层的
 * `pendingRoleOf` —— 因为本层的规则是「**未登记的字面值一律算下文**」(见文件头②),
 * 而 `NOT IN` 恰好让任何没列出来的值(EliteHubz 的完结锚 `COMPLETE`、将来任何新字面值)
 * 自动算成下文。**反过来写 `IN (closes 名单)` 就漏掉了它们** —— 那批局会永远显示「待结算」。
 */
export function nonClosingTxnTypes(): string[] {
  return Object.entries(ROLE_OF)
    .filter(([, role]) => role !== 'closes')
    .map(([type]) => type)
    .sort();
}

/**
 * **算「押了钱」的那些类型**(`stake`),从 `ROLE_OF` 派生(2026-09-15 T04 · 盘点 #15)。
 *
 * 给 SQL 侧的「这一局有没有下注」用 —— 与本层 `foldPendingRounds` 的 `betCount > 0` 同一条判据。
 * SQL 版原来不要求有下注,EliteHubz 带局号的纯钱包动作(`/wallet` / `/promowin`)于是在注单页
 * **永久「待结算」**,而悬单表(本层)早就不列它们 —— 同一局两处说法不同。
 */
export function stakeTxnTypes(): string[] {
  return Object.entries(ROLE_OF)
    .filter(([, role]) => role === 'stake')
    .map(([type]) => type)
    .sort();
}

// ── 存量行缺游戏码:折叠前补齐(2026-09-15 T04 · 盘点 #33)──────────────────────

/** 「同一局」在游戏码之外的那三段 + 局号。只在局号非空时才有意义(没有局号就没有「同局」可言)。 */
const roundScope = (t: PendingTxnLike) => `${t.provider}|${t.tenantId}|${t.userId}|${t.roundRef}`;

/** 每个「供应商 + 租户 + 玩家 + 局号」下,**下注行**上出现过的游戏码。 */
function stakeGameCodesByRound(txns: readonly PendingTxnLike[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const t of txns) {
    if (t.roundRef === null || !t.gameCode || pendingRoleOf(t.type) !== 'stake') continue;
    const k = roundScope(t);
    const set = out.get(k) ?? new Set<string>();
    set.add(t.gameCode);
    out.set(k, set);
  }
  return out;
}

/**
 * 游戏码为空的行,取**同一局**(同供应商 + 租户 + 玩家 + 局号)下注行上的游戏码补上。
 *
 * ── 为什么要补 ─────────────────────────────────────────────────────────────
 * 折叠键 `providerRoundKey` 含游戏码。已退役的直连 PP 当年派彩行**没写游戏码**,
 * 于是派彩与下注折不到一局:下注那一局「没有任何下文」→ 被判悬单、挂着「作废退回」,
 * 而它其实早已结清 —— 运营点一下就是把本金再退一遍(本机 10 局 $415,挂 52 天)。
 *
 * **只在「这一局只有一款游戏下过注」时补**。同一局号下两款游戏都有下注时对不上是哪一款,
 * 不补(见 `foldPendingRounds` 里那条下文怎么算)。补的是**展示与判定用的副本**,不改库。
 */
export function fillMissingRoundGameCodes<T extends PendingTxnLike>(txns: readonly T[]): T[] {
  const codes = stakeGameCodesByRound(txns);
  return txns.map((t) => {
    if (t.gameCode || t.roundRef === null) return t;
    const set = codes.get(roundScope(t));
    return set && set.size === 1 ? { ...t, gameCode: [...set][0] } : t;
  });
}

// ── 已退役供应商(2026-09-15 T04 · 盘点 #33)─────────────────────────────────

/**
 * 这家供应商**已经不在当前接入名单里**了吗。判据 = 不在能力表 `PROVIDER_CAPS` 里
 * (那张表是「现在接了哪几家」的唯一登记;直连 PP 于 2026-09-04 退役后只剩 `LEGACY_CAP` 回落档,不在表里)。
 * 缺供应商名一律当退役 —— 认不出是哪家的局,更不该让人一键退钱。
 */
export function isRetiredProvider(provider: string | null | undefined): boolean {
  return !provider || !Object.prototype.hasOwnProperty.call(PROVIDER_CAPS, provider);
}

/** 作废出口对已退役供应商的拒绝文案;在册供应商返回 `null`。 */
export function retiredProviderVoidRefusal(provider: string | null | undefined): string | null {
  if (!isRetiredProvider(provider)) return null;
  return `已退役供应商的局不走作废(${provider || '未知供应商'} 已不在当前接入名单里)。`
    + '这类局按当年的流水早已结算,再作废就是把本金重复退一遍;确需处理请联系技术核对流水后走人工调额。';
}

// ── 阈值与扫描上限 ───────────────────────────────────────────────────────────

/**
 * 只看最近这么多天内**开出**的局。
 *
 * 天花板要明写(与 `providerRoundGapSpec` 的 `GAP_ROUND_CAP` 同一条纪律):这条路子是
 * 「把窗口内的流水搬进内存再按局折叠」,所以窗口与行数都有上限。窗口之外的悬单
 * **不在这张表里** —— 页面必须把这句话写出来,否则运营会把「表里没有」读成「没有悬单」。
 */
export const PENDING_WINDOW_DAYS = 90;

/** 单租户单次扫描的行数上限。超了 **不出半截数**,由界面说明原因。 */
export const PENDING_ROW_CAP = 50_000;

/** 一页最多列多少条悬单(按悬得最久的排)。 */
export const PENDING_LIST_CAP = 500;

// ── 作废锚 ───────────────────────────────────────────────────────────────────

/**
 * 人工作废落的 `ProviderTransaction.txRef`(PRD §3.4:`manual:{局锚}:VOID`)。
 *
 * 局锚就是 `providerRoundKey` 那个串 —— 它已经含 provider / 玩家 / 游戏 / 局号四段,
 * 所以同一局在 `@@unique([provider, txRef])` 下**只可能作废一次**:重复点击、
 * 并发两个标签页各点一次,第二次撞唯一约束,不会退两遍钱。
 *
 * 一局有多笔 BET 时,第 0 条腿拿规范锚、其余带 `#n` 后缀 —— 与 `ehApplyPlan` 逐腿落行
 * 同一形状(合成一行就再也分不出各冲了谁)。
 */
export const VOID_TXREF_PREFIX = 'manual:';
export const VOID_TXREF_SUFFIX = ':VOID';

export function voidTxRef(roundKey: string, leg = 0): string {
  const base = `${VOID_TXREF_PREFIX}${roundKey}${VOID_TXREF_SUFFIX}`;
  return leg === 0 ? base : `${base}#${leg}`;
}

/** 这一行是不是人工作废落的。 */
export function isVoidTxRef(txRef: string): boolean {
  return txRef.startsWith(VOID_TXREF_PREFIX)
    && (txRef.endsWith(VOID_TXREF_SUFFIX) || txRef.includes(`${VOID_TXREF_SUFFIX}#`));
}

// ── 输入 / 输出 ──────────────────────────────────────────────────────────────

/** `ProviderTransaction` 里折叠时会读到的那几列(形状与 Prisma 行一致,少传就编译不过)。 */
export interface PendingTxnLike extends ProviderRoundKeyInput {
  tenantId: string;
  /** 取值集合见 `providerTxnNet.PROVIDER_TXN_TYPES`;未登记的值见 `pendingRoleOf`。 */
  type: string;
  amount: bigint;
  currency: string;
  createdAt: Date;
  /**
   * 对方下发的**预定结算时刻**(cryptogame `/bet.roundSettleTime`;EliteHubz 没有 → null)。
   *
   * `settlementSignal: 'payoutOnly'` 那一档靠它判「还在等 vs 已经输了」,见 `awaitingSettlement`。
   * **可空是常态**,不是异常:对方漏发、本列上线前的历史行都是 null(schema 注释「未归日」那一档)。
   */
  roundSettleTime: Date | null;
}

export interface AwaitingInput {
  /**
   * 厂牌码(聚合商下才有;`elitehubzReconcileSpec.ehVendorSegment` 从游戏码算)。
   *
   * **不传 = 按整家的档位判**,不是报错 —— 这个值可能取不到(老行、直连供应商),
   * 取不到时回落是安全的那一侧(见 `settlementSignalOf`)。
   * ⚠️ **传了才有用**:漏传的形态是这家厂牌的输局继续显示「待结算」,而别处已经改对了,
   * 于是同一局在两个页面上说法不同(2026-09-14 刚为这个形态修过一次)。
   */
  vendorCode?: string | null;
  /** 供应商名,用来取 `settlementSignal`。 */
  provider: string;
  /** 这一局有没有下文行(`closesRound`:派彩 / 退款 / 收回 / 完结锚 / 任何未登记字面值 / BetNSettle 下注行)。 */
  hasClosing: boolean;
  /** 这一局的预定结算时刻,没有就是 null。 */
  roundSettleTime: Date | null;
  now: Date;
}

/**
 * **这一局还在等下文吗**(2026-09-08,D-105)。后台注单页的「待结算」档与平台悬单表
 * **共用这一个谓词** —— 两处各拼一遍的话,漂了不会有任何东西红。
 *
 * ── 为什么不能只看「有没有下文」 ────────────────────────────────────────────
 * 原来的判据就是「有 BET、没有 closes」。它对 EliteHubz 成立(那家不发钱也落完结锚),
 * 对 cryptogame **完全不成立**:那家的结算信号只走派彩路径,**输局天然一行都不产生**。
 * 照原样接线的结果是每一笔输局都显示「待结算」、阈值后标黄 —— 不是修好了 bug,是把它翻了个面。
 *
 * ── `payoutOnly` 那一档为什么用「预定结算时刻」 ─────────────────────────────
 * 既然沉默不代表还在跑,就得有别的东西告诉我们「什么时候该有下文」。对方在 `/bet` 里
 * 给了这个时刻,所以:**没到 = 还在跑(待结算)· 到了还没派彩 = 它就是输了**(D-112 已接受)。
 *
 * ⚠️ **`roundSettleTime` 为 null 时判「不再等」**,理由有两条,别改成「继续等」:
 * ① 本模块的失败方向从文件头起就是「**不知道就别说它悬着**」—— 把一个其实已经结清的局
 *    报成悬单,运营点一下作废就是二次退款(那是真金);
 * ② 反过来判「继续等」会让这家**每一笔 null 行的输局**永久停在「待结算」,
 *    而 null 是常态(对方漏发 + 历史行),等于把 D-105 要修的 bug 原样留给一个子集。
 * 代价写明:对方真丢派彩、且那一局又恰好没有预定结算时刻时,它不会出现在悬单表里 ——
 * 这正是 D-112 接受的那一档,走「结算缺口」面板 + 人工调额。
 */
export function awaitingSettlement(i: AwaitingInput): boolean {
  if (i.hasClosing) return false;
  // 厂牌级覆盖优先,查不到回落整家(2026-09-14:聚合商下逐厂牌行为不同,PRD §3.1)
  if (settlementSignalOf(i.provider, i.vendorCode) === 'explicit') return true;
  return i.roundSettleTime !== null && i.now < i.roundSettleTime;
}

export interface PendingRound {
  /** 行键 = `providerRoundKey`。同玩家同游戏同局号才相等。 */
  key: string;
  provider: string;
  tenantId: string;
  userId: string;
  gameCode: string | null;
  /** 对方的局号,可能为 null(对方没下发)。**定位这一局时要与 `roundId` 分开传** ——
   *  行键在 `roundRef` 为 null 时回落到 `txRef`,两者混成一个串就再也分不出该按哪一列查。 */
  roundRef: string | null;
  /** 展示与对供应商侧单号用的局号(`roundRef ?? txRef`)。**不是**行键。 */
  roundId: string;
  currency: string;
  /** 这一局押出去的合计(分,正数)。 */
  betCents: bigint;
  /** 这一局有几笔下注。 */
  betCount: number;
  /** 最早那一笔下注的时刻 —— 「悬了多久」按它算(不是最晚那笔:先押的那笔卡得最久)。 */
  firstBetAt: Date;
  /** 悬了多少小时(向下取整)。 */
  pendingHours: number;
  /** 这一局全部下注行的 `txRef`,作废时逐条冲抵。 */
  betTxRefs: string[];
}

export interface PendingFoldInput {
  /** 早于这个时刻的下注才算悬单(= `now − pendingRoundHours`)。 */
  cutoff: Date;
  /** 算「悬了多久」用的当前时刻。 */
  now: Date;
  /** 最多列多少条。 */
  limit?: number;
}

/**
 * 把逐笔流水折叠成悬单。
 *
 * 判据(三条**同时**成立):
 * ① 这一局有至少一笔 `stake` 行(玩家真的押了钱);
 * ② 这一局**没有任何**下文行(`closesRound`:派彩 / 退还本金 / 收回派彩 / 完结锚 / 任何未登记字面值 /
 *    BetNSettle 的下注行 —— 它一回调就完结,D-286);
 * ③ 最早那一笔下注早于 `cutoff`。
 *
 * 输入顺序不影响结果。输出按**悬得最久的在前**排 —— 那几条是玩家等得最久的。
 */
export function foldPendingRounds(
  txns: readonly PendingTxnLike[],
  input: PendingFoldInput,
): PendingRound[] {
  interface Acc extends PendingRound { closed: boolean; settleAt: Date | null }
  const groups = new Map<string, Acc>();
  // 缺游戏码的行先补码再入折叠键(见 `fillMissingRoundGameCodes`)。
  const codes = stakeGameCodesByRound(txns);
  /** 补不上(同局号下有两款以上游戏下过注)的「下文」行:它结清的是这几局里的哪一局认不出来。 */
  const ambiguousClosers: Array<{ t: PendingTxnLike; candidates: Set<string> }> = [];

  for (const raw of txns) {
    const candidates = !raw.gameCode && raw.roundRef !== null ? codes.get(roundScope(raw)) : undefined;
    const t = candidates && candidates.size === 1 ? { ...raw, gameCode: [...candidates][0] } : raw;
    if (candidates && candidates.size > 1 && closesRound(t)) ambiguousClosers.push({ t, candidates });
    const key = providerRoundKey(t);
    let g = groups.get(key);
    if (!g) {
      g = {
        key, provider: t.provider, tenantId: t.tenantId, userId: t.userId, gameCode: t.gameCode,
        roundRef: t.roundRef, roundId: t.roundRef ?? t.txRef, currency: t.currency,
        betCents: 0n, betCount: 0, firstBetAt: t.createdAt, pendingHours: 0, betTxRefs: [],
        closed: false, settleAt: null,
      };
      groups.set(key, g);
    }
    // 同一局各行的预定结算时刻应当相同;真出现不同时取**最晚**的那个 ——
    // 宁可多等一会儿再判「输」,也不要把还在跑的局说成已经输了。
    // 在 role 分支**之前**收:这样它与输入顺序无关(纪律:折叠结果不许依赖行的先后)。
    if (t.roundSettleTime && (g.settleAt === null || t.roundSettleTime > g.settleAt)) {
      g.settleAt = t.roundSettleTime;
    }
    // 「算不算下文」只问 `closesRound`(D-286):BetNSettle 的下注行**既是下注也是收尾** ——
    // 所以不能像原来那样「是下文就 continue」,它还要照常计进下注合计与下注笔数。
    if (closesRound(t)) g.closed = true;
    const role = pendingRoleOf(t.type);
    if (role !== 'stake') continue; // 下文行 / openEnded 旁挂调整:都不算下注
    if (g.betCount === 0 || t.createdAt < g.firstBetAt) g.firstBetAt = t.createdAt;
    g.betCents += t.amount;
    g.betCount += 1;
    g.betTxRefs.push(t.txRef);
  }

  // 认不出归属的下文**对每个候选局都算**:方向与文件头②一致 —— 不知道就别说它悬着
  //(说错成悬单,运营点作废就是二次退款;少报的那一局下一轮勾对仍然看得见)。
  for (const { t, candidates } of ambiguousClosers) {
    for (const code of candidates) {
      const g = groups.get(providerRoundKey({ ...t, gameCode: code }));
      if (g) g.closed = true;
    }
  }

  const hourMs = 3_600_000;
  return [...groups.values()]
    // `!g.closed` 已并进 `awaitingSettlement`(它第一句就是「有下文 → 不等了」)。
    // `cutoff` 留在外面:谓词回答「还在等吗」,cutoff 回答「等到该有人来看了吗」——
    // 两件事,合成一条的话注单页的「待结算」也会被 24 小时闸掉。
    .filter((g) => g.betCount > 0
      // 厂牌码在这里算一次,**三个消费方(平台悬单表 / AI 客服 / 注单抽屉)一次到位** ——
      // 各自在调用点算一遍的形态是「某一处漏传,那一处继续说待结算」,而那正是
      // 2026-09-14 修过的那个缺陷(同一局在两处说法不同)。切法单源 `ehVendorSegment`。
      && awaitingSettlement({
        provider: g.provider,
        vendorCode: ehVendorSegment((g.gameCode ?? '').replace(/^[^:]*:/, '')),
        hasClosing: g.closed, roundSettleTime: g.settleAt, now: input.now,
      })
      // 边界与注单页「待结算 · 超时」**同一个比较**(D-121:原来这里写 `<`,注单页是 `>=`,差一毫秒)
      && pendingOverdueAt(g.firstBetAt, input.cutoff))
    .map((g) => ({
      key: g.key, provider: g.provider, tenantId: g.tenantId, userId: g.userId, gameCode: g.gameCode,
      roundRef: g.roundRef, roundId: g.roundId, currency: g.currency,
      betCents: g.betCents, betCount: g.betCount, firstBetAt: g.firstBetAt,
      pendingHours: Math.max(0, Math.floor((input.now.getTime() - g.firstBetAt.getTime()) / hourMs)),
      // 逐笔冲抵的顺序要稳定,否则同一局两次作废写出的 `#n` 后缀会对不上同一行。
      betTxRefs: [...g.betTxRefs].sort(),
    }))
    .sort((a, b) => a.firstBetAt.getTime() - b.firstBetAt.getTime())
    .slice(0, input.limit ?? PENDING_LIST_CAP);
}

/**
 * **平台悬单表**要列的局 = 折叠结果去掉已退役供应商(2026-09-15 T04 · 盘点 #33)。
 *
 * 过滤在折叠**之前**做(先截断再过滤会让表里少行)。不并进 `foldPendingRounds` 本身:
 * 那个谓词还喂着 AI 客服与注单抽屉的「还在等吗」,退役供应商的局在那两处怎么说不归本单改。
 */
export function pendingTableRounds(txns: readonly PendingTxnLike[], input: PendingFoldInput): PendingRound[] {
  return foldPendingRounds(txns.filter((t) => !isRetiredProvider(t.provider)), input);
}

/**
 * **作废之后对方又动了这一局**(PRD §3.4 最后一条)。
 *
 * 我方作废等于对这一局下了结论并把本金退了。对方后来再发派彩 / 退款 / 完结,
 * 就是两边对同一局的结论分叉了 —— 这件事**必须有人看得见**,不能只留在流水里。
 *
 * ── 判据不看谁先落库(N2,2026-09-15 T01b 返修,验收报告 §5.6)────────────────
 * 原判据是「在作废之后还落了别的行(`createdAt` 严格晚于作废行)」。作废检查在事务**外**读、
 * 不加锁,而与它并发的派彩事务提交时机各不相同:一种交错是「派彩事务先插入这一行(未提交)→
 * 作废检查看不到它、复检通过 → 作废插入并提交 → 派彩事务提交」,此时派彩行的 `createdAt`
 * **早于**作废行(先插入的先分配时间戳)—— 双付已经发生,而这张表按「严格晚于」一行都不出,
 * 验收报告 §5.6 纯函数实跑「命中 0 行」实证过这个空窗。
 *
 * 改成:**这一局除了作废自己那几条腿之外,还有没有别的入账类活动**——
 * 押出去的本金(`pendingRoleOf` 的 `stake` 角色)不算,它就是被作废退掉的那笔;
 * 作废自己写的 `REFUND` 腿(`isVoidTxRef`)不算;**其余任何角色**(`closes`:派彩 / 收回 /
 * 完结锚,`openEnded`:旁挂调整 CREDIT / ADJUST)一旦出现,就是「对方又动了这一局」——
 * 不看它落库的先后,只看它存不存在。`createdAt` 只留着算 `voidedAt`(展示与排序用,
 * 不参与「算不算」这一步)。
 *
 * 两条既有行为不变:没作废过的局不进这张表(`voids.length === 0` 直接跳过);
 * 作废之后一直没有任何别的行的局也不进(`others.length === 0` 跳过)。
 */
export function foldVoidedThenTouched(txns: readonly PendingTxnLike[]): Array<{
  key: string; provider: string; tenantId: string; userId: string; roundId: string;
  voidedAt: Date; laterTypes: string[];
}> {
  const groups = new Map<string, PendingTxnLike[]>();
  // 与 `foldPendingRounds` 同一个补码口径 —— 两处折叠键不一致的话,作废与「之后又动了」会对不上同一局。
  for (const t of fillMissingRoundGameCodes(txns)) {
    const key = providerRoundKey(t);
    const arr = groups.get(key);
    if (arr) arr.push(t); else groups.set(key, [t]);
  }
  const out: ReturnType<typeof foldVoidedThenTouched> = [];
  for (const [key, rows] of groups) {
    const voids = rows.filter((r) => isVoidTxRef(r.txRef));
    if (voids.length === 0) continue;
    // BetNSettle 的下注行虽是 `stake` 角色,却自带派彩与完结(`settlesOwnRound`)——作废之后它若还落了库,
    // 同样是「对方又结了一次」,要报出来(钱包本该拒收它;这里守的是拒收失手的那一次)。
    const others = rows.filter((r) => !isVoidTxRef(r.txRef) && (pendingRoleOf(r.type) !== 'stake' || settlesOwnRound(r)));
    if (others.length === 0) continue;
    // 展示排序用的「作废时刻」—— 不参与上面那步「算不算」的判定。
    const voidedAt = voids.reduce((m, r) => (r.createdAt < m ? r.createdAt : m), voids[0].createdAt);
    const head = rows[0];
    out.push({
      key, provider: head.provider, tenantId: head.tenantId, userId: head.userId,
      roundId: head.roundRef ?? head.txRef,
      voidedAt,
      laterTypes: [...new Set(others.map((r) => r.type))].sort(),
    });
  }
  return out.sort((a, b) => b.voidedAt.getTime() - a.voidedAt.getTime());
}

/**
 * `now − hours`。写成函数是为了让「阈值怎么变成时刻」这件事也有一条断言。
 * **换算只有一处**:直接用注单页那一个(D-121,2026-09-15 T04 收成一份)。
 */
export function pendingCutoff(now: Date, pendingRoundHours: number): Date {
  return pendingOverdueCutoff(now, pendingRoundHours);
}

/** 窗口起点(只看最近 `PENDING_WINDOW_DAYS` 天内的流水)。 */
export function pendingWindowFrom(now: Date): Date {
  return new Date(now.getTime() - PENDING_WINDOW_DAYS * 86_400_000);
}
