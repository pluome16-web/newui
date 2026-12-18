/**
 * AI 客服业务数据接口的**形状层** —— 我方数据 → 协议白名单字段的唯一转换口。
 *
 * PRD `docs/prd/2026-08-10-support-data-api.md` §3.1/§3.3。协议由 ai-support 定义并
 * **已冻结**(对方 PRD 标注「此后只增不删不改义」),所以本文件的产出类型就是对外契约。
 *
 * ── 为什么单独一层(与 `supportAttrs.ts` 同一分层纪律)──────────────────────────
 * **纯函数,不 import prisma,不读时钟。** 状态映射与金额/时间格式是这个功能里
 * 唯一"能把话说错"的地方 —— 提现明明还在链上确认,说成"已到账",玩家就会去查钱包
 * 然后来投诉。这类错误 typecheck 看不见、E2E 也未必覆盖到那一档,只有逐档单测钉得住。
 * 把它们放进纯层 = 每一档都能被断言。
 *
 * ── 白名单是**产出类型**,不是过滤器 ──────────────────────────────────────────
 * 与 `supportAttrs.ts` 同一手法:下面四个 Row 类型里根本没有 email / phone /
 * 充值地址 / 提现目标地址 / 链上哈希 / 支付密码相关字段,调用方**传不进去**。
 * 靠"记得过滤"是守不住的,靠类型才守得住。
 */

import type { PromoState } from './promoStates';
import { groupProviderRounds, type ProviderTxnLike } from './providerRoundsSpec';
import { closesRound, foldPendingRounds, type PendingTxnLike } from './pendingRoundsSpec';
import { roundStatusKey, type RoundStatusKey, PROVIDER_SETTLED_LABEL } from './adminRoundSpec';
// 2026-09-15,D-272:三方局的「已结算 · 平局」改叫「已结算」,单一事实源在 adminRoundSpec —— 原样再导出,
// 免得下一个消费方(客服 / 报表)各写一份判据去猜「已结算」这三个字从哪来的。
export { PROVIDER_SETTLED_LABEL } from './adminRoundSpec';
import { providerRoundKey, type ProviderRoundKeyInput } from './providerCapabilities';
import { formatRoundNo } from './roundNoSpec';
import {
  LOTTERY_BET_STATUSES, LOTTERY_BET_STATUS_LABEL, LOTTERY_BET_VIEW_KEYS,
  lotteryBetStatusLabel, lotteryBetViewWhere, type LotteryBetStatus,
} from './lotteryBetStatus';

/** 协议要求:金额一律**字符串**(避免 JSON 浮点),时间一律 ISO 8601 UTC。 */
export interface SupportBalance {
  currency: string;
  available: string;
  /** 在途提现(已冻结)。没有在途时给 "0.00" 而不是省略 —— 见 `buildBalance` 注释。 */
  frozen?: string;
}

export interface SupportDepositRow {
  id: string;
  amount: string;
  currency: string;
  status: string;
  channel?: string;
  createdAt: string;
}

export interface SupportWithdrawalRow {
  id: string;
  amount: string;
  currency: string;
  status: string;
  reason?: string;
  createdAt: string;
}

export interface SupportOrderRow {
  id: string;
  product?: string;
  amount: string;
  currency: string;
  status: string;
  createdAt: string;
  settledAt?: string;
  payout?: string;
  /**
   * 注单号,**展示形态**(`260908-1234567890`,D-108)—— AI 会原样念给玩家,玩家拿它回来查。
   * 查不到号的行**不给这个键**(与 `settledAt` 同一种可选写法),不许回退成别的 id。
   * 需求变更依据:PRD `2026-09-08-round-number-and-status` §3.5;对方允许追加字段的依据见 `SUPPORT_DECLARED_FIELDS`。
   */
  roundNo?: string;
}

// ── 2026-08-13 扩六类:奖金 / 返水 / 返佣 / VIP / 签到 / 活动 ────────────────
/**
 * 六类的字段集同样**由协议白名单决定**,与上面四类同一纪律:白名单是**产出类型**,
 * 不是过滤器。少写的字段是**有意省略**,不是遗漏 —— 逐条写明理由,免得下一个人"补全"回来:
 *
 * | 省略的字段 | 为什么 |
 * |---|---|
 * | `rebates.claimedAt` | `RebateSettlement` 只有 `claimedCents` 累计,**没有领取时刻**。编一个 `updatedAt` 上去等于告诉玩家一个假时间 |
 * | `vip.periodEnd` | 我方 VIP 是**终身等级**,没有"本周期结束"这个概念(不像有些平台按月降级)。给一个值就是凭空造出一条规则 |
 * | `campaigns.joinedAt` | 我方活动**没有"参加"这个动作**(符合条件自动命中),不存在参加时刻。2026-08-13 用户拍板省略 |
 */
export interface SupportBonusRow {
  id: string;
  amount: string;
  currency: string;
  status: string;
  /** 需打码流水(该笔奖金 × 倍数)。 */
  wagerRequired: string;
  /** 已完成打码流水。玩家问「还差多少」时 AI 用这两个数相减。 */
  wagerDone: string;
  expireAt: string;
  createdAt: string;
}

/** 一天一行(用户 2026-08-13 拍板:按天聚合,不按分组逐行 —— 玩家问的是"昨天返了多少")。 */
export interface SupportRebateRow {
  /** 租户时区的自然日 `YYYY-MM-DD`(= `RebateSettlement.dateKey`)。 */
  period: string;
  amount: string;
  currency: string;
  status: string;
}

/**
 * 一层一行(用户 2026-08-13 拍板);`period` 恒为 `all`(终身累计)——
 * 我方返佣没有周期概念。取值与理由见 `REFERRAL_PERIOD`。
 * 勘误:本行原写「`period` 恒为「累计」」,那个中文值 2026-08-15 已改成机器口径 `all`。
 */
export interface SupportReferralRow {
  level: number;
  /** **该层的下线人数**(推广树),不是"产生过佣金的人数" —— 见 `REFERRAL_INVITEE_NOTE`。 */
  inviteeCount: number;
  commission: string;
  currency: string;
  period: string;
}

/**
 * `inviteeCount` 的口径:**按推广树逐层数人**(一级 = 我直接邀的,二级 = 他们邀的,以此类推)。
 *
 * 另一种写法是"该层产生过佣金的下线人数"(从 `ReferralEarning.level` 数 distinct refereeId),
 * 查询更便宜 —— **但一级那个数会与玩家推广页对不上**:页面显示的是
 * `User.count({ referredById })`,也就是所有直接下线,含还没投注、还没产生佣金的。
 * 同一个词在两个地方是两个数字,**比没有这个数更糟**(玩家会拿去质问客服,而两边都"对")。
 * 所以按树数:一级与页面**逐字节相同**,二级以上页面本来就没有,不存在第二个口径。
 */
export const REFERRAL_INVITEE_NOTE = '按推广树逐层计数;一级与玩家推广页的「已邀请」同源';

export interface SupportVip {
  level: number;
  /** 经验值。单位与玩家 VIP 页同源:**加权打码美元**(分 ÷ 100 向下取整),不是分。 */
  xp: number;
  /** 距下一级还差多少经验。已满级时**整个字段省略**(不是 0 —— 0 会被读成"马上就升")。 */
  xpToNext?: number;
}

export interface SupportCheckin {
  /**
   * 今天签了没,**只出 `"true"` / `"false"`**(2026-08-15 口径,见 `checkinTodayClaimed`)。
   * 勘误:本行原写「人话字符串不是布尔」—— 那是 08-12~08-14 的旧口径,已反转。
   */
  todayClaimed: string;
  streakDays: number;
  nextReward: string;
}

export interface SupportCampaignRow {
  name: string;
  /** 仅**挑战类 / 返现类**有;其余活动没有"进度"这回事,整字段省略。 */
  progress?: string;
  /** 仅**挑战类**有(达成线)。返现类没有目标,省略 —— 给一个会被读成"返到这个数就封顶"。 */
  target?: string;
  rewardStatus: string;
}

/**
 * 协议钳制 **≤10**。对方也钳,我方**再钳一次** —— 不信任对方的钳制是入站接口的常识。
 *
 * ── 为什么是 10 而不是 11(2026-08-10 用户拍板,别再改回去)──────────────────
 * 对方后来改成**请求 11 条**:多要一条用来判断"还有没有更早的记录",
 * 拿到 11 条就在结果里注明「以上是最近 10 条,不是全部」。
 * 我方钳在 10,这个注明就永远不出现。
 *
 * **仍然维持 10**,理由是协议:他们冻结的协议原文写的就是「≤10」,
 * 我方照协议实现没有错;改成 11 属于**协议变更**,应当走协议版本、
 * 由他们在对接清单里写成显式要求,而不是假设每个接入方都不钳。
 *
 * 接受的后果(明写,不是遗漏):玩家有 11 笔以上记录时,AI 会列出最近 10 条、
 * **不声称这是全部**(对方提示词 v5 的「绝不把条数说成总数」不依赖这一条,照常生效),
 * 但也不会提示还有更早的。是少说一句,不是说错一句。
 *
 * **2026-08-11 对方定版:`limit` 就是 10,双方不再变动。** 那场「10 还是 11」到此结束
 * (对方撤回了要 11 条的想法)。原先这里那句「哪天写进协议版本,再回来放到 11」
 * **已作废,别再照着它去改** —— 留着一句永远不会兑现的承诺,下一个人会去等它。
 * 玩家问更早的记录,要走的是**加时间范围查询**(PRD §8 已记为已知边界),
 * 不是把这个数字往上抬:抬到 11 也只是把"看不见的分界线"挪了一格。
 */
export const MAX_ROWS = 10;
export const DEFAULT_ROWS = 5;

export function clampLimit(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_ROWS;
  if (n < 1) return 1;
  return n > MAX_ROWS ? MAX_ROWS : n;
}

/** 时间:ISO 8601 UTC。协议冻结口径,不给本地时区 —— 时区差异已在 PRD §8 记为已知边界。 */
export function isoUtc(d: Date): string {
  return d.toISOString();
}

/**
 * 金额:USD 分 → `"100.50"`。**恒两位小数**,不做千分位、不带货币符号 ——
 * 那些是展示层的事,协议要的是可解析的数值字符串。
 */
export function usdAmount(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const int = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${int}.${frac}`;
}

// ── 充值状态 ────────────────────────────────────────────────────────────────
/**
 * 源是 `DepositOrder` 而**不是** `Transaction`(PRD §3.3 ② 的 P0 改正)。
 * `Transaction` 行只在入账那一刻(CREDITED)才创建,而玩家最常问的
 *「我充的钱怎么还没到」对应的恰恰是 `CONFIRMING` —— 用 Transaction 做源,
 * 这种单查不到,AI 会说"你没有充值记录",比不接数据还糟。
 *
 * 六态**全覆盖**:`DepositOrderStatus` 的每一个取值都在这。加新枚举而这里没跟上时,
 * `supportDataShape.test.ts` 的全覆盖守卫会红 —— 否则表现是 AI 对着新状态说一句默认的错话。
 */
export const DEPOSIT_STATUS_LABEL: Readonly<Record<string, string>> = {
  CREATED: '待支付',
  CONFIRMING: '链上确认中',
  CREDITED: '已到账',
  EXPIRED: '已过期',
  FAILED: '失败',
  REVERSED: '已冲正',
};

export function depositStatusLabel(status: string): string {
  return DEPOSIT_STATUS_LABEL[status] ?? '状态未知';
}

// ── 提现状态(两个维度合并)──────────────────────────────────────────────────
/**
 * **这是本功能最容易制造客诉的一格。**
 *
 * 一笔 `status=COMPLETED` 但 `payoutStatus=SENT` 的单子,钱**还在链上确认、没进玩家钱包**。
 * 只读 `status` 的话 AI 会告诉玩家"已完成",而他打开钱包什么都没有 —— 于是他更慌,
 * 客服还得再解释一轮。所以这里必须两个字段一起看。
 *
 * 与**玩家钱包页**的口径对齐(`WalletClient.tsx` 的状态胶囊:审核中/打款中/已完成/已退回):
 * AI 比页面更细(把"打款中"拆成等待打款与链上确认中)是细化不是矛盾;
 * 唯 CANCELLED 一档页面叫「已退回」,所以 AI 的话里把"已拒绝"和"已退回"两头都说到,
 * 玩家对照页面才不会以为是两件事。
 */
export function withdrawalStatusLabel(status: string, payoutStatus: string): string {
  // 打款失败优先于一切:钱没出去,且需要人工介入,这句必须盖过其他描述。
  if (payoutStatus === 'FAILED') return '打款失败，请联系客服';
  if (status === 'CANCELLED') return '已拒绝，金额已退回';
  if (status === 'FAILED') return '已失败，金额已退回';
  if (status === 'PENDING') return '审核中';
  if (payoutStatus === 'SENT') return '已打款，链上确认中';
  if (status === 'PROCESSING') return '已通过，等待打款';
  if (status === 'COMPLETED') return '已到账';
  return '状态未知';
}

// ── 投注状态(三个来源,三套判法)────────────────────────────────────────────
/**
 * 三张表的状态模型**根本不同**,不能用一张表套(PRD §3.3 ④):
 *  · `GameRound`      → `RoundStatus = SETTLED | VOID`(只有两态,自研游戏即时结算)
 *  · 三方             → **没有状态列**:我方 `ProviderTransaction` 按局折叠后,用后台注单页那组纯函数判
 *                       (2026-09-10 T09 · D-111,见 `foldSupportProviderRounds`)
 *  · `LotteryBet`     → `LotteryBetStatus` 六态
 * 按"三张表都有状态枚举"去实现会直接读到 undefined。
 */
/**
 * 赢还是输,判据是**派彩与下注比大小**,不是「派彩大于 0」。
 *
 * 派彩含本金:Plinko 下注 10.00 派彩 3.00 是 0.3 倍,玩家实际亏 7.00。
 * 按「派彩 > 0」判会把它说成「赢」—— 2026-08-10 生产实机撞到:AI 把玩家连亏的
 * 三把 Plinko 全报成赢,而玩家账户是少的。这类错误没有任何报错,只有玩家会来吵。
 *
 * 倍率小于 1 在 Plinko / 老虎机这类游戏里是**常态而非边缘情况**,所以三个分支
 * 都要有;写成两分支的话,「打平」会被归进输,退回本金的单子显示成亏。
 *
 * **先例早就在仓库里**:首页实时投注跑马灯的 `src/app/api/feed/route.ts` 一直写的是
 * `payoutAmount > betAmount`。这个缺陷的根因不是判断难,是写新代码时没去找同一口径的
 * 既有写法、自己另发明了一个 —— 数同类的反面教材,留在这里给下一个人看。
 */
export function settledOutcomeLabel(betCents: bigint, payoutCents: bigint): string {
  if (payoutCents > betCents) return '已结算 · 赢';
  if (payoutCents === betCents) return '已结算 · 平局';
  return '已结算 · 输';
}

export function roundStatusLabel(status: string, betCents: bigint, payoutCents: bigint): string {
  if (status === 'VOID') return '已作废';
  if (status === 'SETTLED') return settledOutcomeLabel(betCents, payoutCents);
  return '状态未知';
}

/**
 * 三方一局的状态词(2026-09-10,战役「注单编号与状态」T09,裁决 D-111)。
 *
 * **判据不在这里**:一局是「待结算 / 赢 / 平 / 输 / 已退款」由后台游戏注单页用的**同一组纯函数**判
 * (`pendingRoundsSpec` 判还在不在等下文 → `adminRoundSpec.roundStatusKey` 出状态键),见
 * `foldSupportProviderRounds`。本表只把状态键翻成给玩家看的那句话,**逐字等于后台 `STATUS_TAGS`
 * 画出来的那句** —— 客服在后台看到的和 AI 客服对玩家说的必须是同一句话,两处各写一份必漂
 * (`test/supportProviderRounds.test.ts` 逐键钉住)。
 *
 * ⚠️ **`ROUND_DRAW` 不逐字等于 `STATUS_TAGS.ROUND_DRAW.text`**(2026-09-15,D-272)——那句
 * 「已结算 · 平局」是自研局的说法。三方局没有和局标记,这里直接给 `PROVIDER_SETTLED_LABEL`
 * (= 后台按来源分流之后,三方局在页面上实际显示的那句),不是"逐字等于注册表",而是
 * "逐字等于三方局在后台实际画出来的那句"——`roundTagText('provider', k)` 才是两边共同的真值。
 *
 * 勘误(2026-09-10 T09):这里原来是一个按对方拉单表的结算时间判结没结的函数(对方注单每天拉一次、
 * 滞后 ≤1 天),于是同一局 AI 客服与后台可能说两种状态。D-111 PO 定整个换源到我方账本,那个函数随之删除,
 * 它的测试随改 —— **这是需求变更,不是为了让守卫变绿**。
 *
 * ⚠️ 别顺手把别处的「进行中」一起改:`CAMPAIGN_STATUS_LABEL.running` 说的是
 * **营销活动还在进行**,与注单结没结算无关(D-110 ② 同理:六合彩的「待开奖」也不并)。
 */
/** 三方注单「还没有下文」那一档给玩家看的词。与后台 `STATUS_TAGS.ROUND_PENDING` 逐字相同。 */
export const PROVIDER_PENDING_LABEL = '待结算';
/** 三方一局退还了本金 / 回滚过。与后台 `STATUS_TAGS.ROUND_REFUNDED` 逐字相同。 */
export const PROVIDER_REFUNDED_LABEL = '已退款';

/** 三方一局会落到的状态键 —— `roundStatusKey` 的 provider 分支产不出「已作废」(那是自研 `RoundStatus.VOID`)。 */
export type ProviderRoundStatusKey = Exclude<RoundStatusKey, 'ROUND_VOID'>;

/** 状态键 → 玩家看的词。类型是 `Record`:后台状态键加一档而这里没跟上 → **编译不过**。 */
export const PROVIDER_ROUND_STATUS_LABEL: Readonly<Record<ProviderRoundStatusKey, string>> = {
  ROUND_WIN: settledOutcomeLabel(10n, 20n),
  // D-272:三方没有和局标记,派彩=投注只说「已结算」,不说「平局」——与自研局的 settledOutcomeLabel 分道。
  ROUND_DRAW: PROVIDER_SETTLED_LABEL,
  ROUND_LOSE: settledOutcomeLabel(10n, 5n),
  ROUND_PENDING: PROVIDER_PENDING_LABEL,
  ROUND_REFUNDED: PROVIDER_REFUNDED_LABEL,
};

export function providerRoundStatusLabel(key: RoundStatusKey): string {
  // 走不到:三方的局判不出作废。真走到了给兜底词,不许把自研的「已作废」安到三方头上。
  if (key === 'ROUND_VOID') return '状态未知';
  return PROVIDER_ROUND_STATUS_LABEL[key];
}

/**
 * 六合彩注单:**文案不在这里写**,与玩家「我的投注」、后台注单页同取 `lotteryBetStatus` 那一份(T10)。
 * 冲正与作废在注单上是同一个值 `VOIDED`,要看**期次状态**才分得开 —— 所以第二个参数必须传(取不到传 `null`):
 * 冲正说「整期冲正 · 已撤销」,**不说退款**(原来中了奖的人派彩被收回,说退款他会以为还有钱要到)。
 */
export const LOTTERY_STATUS_LABEL: Readonly<Record<string, string>> = LOTTERY_BET_STATUS_LABEL;

export function lotteryStatusLabel(status: string, drawStatus: string | null): string {
  return lotteryBetStatusLabel(status, drawStatus);
}

/**
 * 六合彩注单:**这些注单状态下,给 AI 的派彩一律是 0**(2026-09-14 战役「六合彩修复」T29 · D-233 O-1)。
 *
 * `VOIDED` 覆盖两件事:期次作废退款(注单 `PENDING → VOIDED`,本来就没派彩)与整期冲正
 * (注单 `WON/LOST/DRAWN → VOIDED`,**`payoutCents` 原值留在行上**,而那笔派彩已经被收回)。
 * 原样给出去的话,AI 看着「整期冲正 · 已撤销」旁边的 `payout` 就会说「你赢了」—— 钱已经没了。
 * 按**状态值**判,不按状态文案:文案会改,值不会。期次状态不用看,作废与冲正在这里是同一个结论。
 *
 * `CANCELED`(撤单)**不在集合里,因为它的派彩结构上恒为 0**:只有 `PENDING` 能撤(`cancelBet` 锁行条件),
 * 下注时不写 `payoutCents`(默认 0),结算只改 `PENDING` 的行,冲正只改 `WON/LOST/DRAWN` 的行。
 *
 * ⚠️ 置 0 与知识库 §8.3 的例外句**是一对**:只置 0 的话,AI 按「派彩 < 下注 → 输」把作废 / 冲正说成输了。
 * 后台注单页的派彩列**刻意不跟着改**(PO 定:运营要看原值)。
 */
export const LOTTERY_PAYOUT_ZEROED_STATUSES: readonly string[] = ['VOIDED'];

export function lotterySupportPayoutCents(betStatus: string, payoutCents: bigint): bigint {
  return LOTTERY_PAYOUT_ZEROED_STATUSES.includes(betStatus) ? 0n : payoutCents;
}

// ── 奖金状态 ────────────────────────────────────────────────────────────────
/**
 * **文案与玩家自己看到的那一份逐字相同**(`src/app/(promo)/vip/shared.tsx` 的 `rewardStatusView`)。
 *
 * 这不是洁癖:玩家一边看着奖金中心写「已转可提现」,一边问 AI 而 AI 说「已完成」,
 * 他会以为是两笔钱、两件事。同一状态在两个地方两个说法,客服要多解释一轮 ——
 * 而这一轮本来就是这个功能要省掉的。
 *
 * `ACTIVE` 那档页面还会带一个 `$3/$10` 的进度,这里**不带** —— 协议给了
 * `wagerRequired` / `wagerDone` 两个独立字段,把数字塞进状态词里反而让 AI 拿它去做筛选。
 *
 * 四态**全覆盖**:`BonusGrantStatus` 的每个取值都在这,守卫逐值比对。
 */
export const BONUS_STATUS_LABEL: Readonly<Record<string, string>> = {
  ACTIVE: '打码中',
  COMPLETED: '已转可提现',
  EXPIRED: '已过期作废',
  CANCELLED: '已取消',
};

export function bonusStatusLabel(status: string): string {
  return BONUS_STATUS_LABEL[status] ?? '状态未知';
}

// ── 返水状态(按天聚合出来的,不是列上的枚举)────────────────────────────────
/**
 * 返水没有状态列 —— 一天的状态由**当天已计提 vs 已领取**算出来。三档,判据是钱:
 *
 * · `claimed >= rebate` → 已领取(领取制下 claimed 只会等于不会超,`>=` 是防御)
 * · `claimed > 0`       → 部分已领取(玩家领过一次之后当天又产生了新的返水,常态)
 * · 否则                → 未领取
 *
 * **这一档不进能力声明的 `statusValues`**,因为它反解不成数据库谓词:
 * 状态是两个 `SUM` 比大小的结果,Prisma 的 `having` 表达不了。声明了 = 红线二那个错
 *(AI 拿「未领取」来筛 → 我方筛不了 → 要么原样回全部、要么回空,两条都是确定的错误结论)。
 * 所以返水这一类**只声明 `dateRange`**,状态只出现在**行里**、不出现在筛选面上。
 */
export function rebateStatusLabel(rebateCents: bigint, claimedCents: bigint): string {
  if (claimedCents >= rebateCents) return '已领取';
  if (claimedCents > 0n) return '部分已领取';
  return '未领取';
}

// ── 活动状态 ────────────────────────────────────────────────────────────────
/**
 * `PromoState` → 玩家话。**没有「已结束」** —— 已结束的活动根本不进玩家列表
 *(`promoPlayer.ts` 的产品决定:点不动的卡只会挤占能参加的活动),所以也不该出现在这里。
 *
 * ⚠️ **类型是 `Record<PromoState, string>`,不是 `Record<string, string>`** ——
 * 少一档会**编译报错**。2026-09-13 报名制自审(第 10 条)之前它是后者 + 一个
 * `?? '状态未知'` 兜底,于是每加一档状态这里都静默漏掉,而**漏掉的表现是
 * AI 客服对着玩家说「状态未知」**:接口正常、数据正常、typecheck 与单测全绿。
 * 当场数同类抓到两档存量漏的(`outside` / `full`,批 3 加的),一并补上。
 * **别改回 `Record<string, …>`,那个兜底是这个缺陷唯一的藏身处。**
 */
export const CAMPAIGN_STATUS_LABEL: Readonly<Record<PromoState, string>> = {
  available: '可参加',
  running: '进行中',
  participated: '已达参加上限',
  // ⬇️ 批 3 加这两档状态时漏了,补于 2026-09-13(在此之前客服对它们答「状态未知」)
  outside: '当前不在参与时段',
  full: '名额已满',
  // ⬇️ 报名制(2026-09-13):要玩家自己在活动页点「参与活动」才开始算
  enrollable: '可报名(需在活动页点「参与活动」)',
  // ⬇️ 申请制 / 人工审核(批 3,2026-09-18)
  applicable: '可申请(需在活动页点「申请领取」)',
  reviewing: '已申请,正在人工审核',
};

export function campaignStatusLabel(state: string): string {
  // 兜底保留:`state` 进来时是 `string`(调用方从库里取的原始值),
  // 真出现表外的值说明数据比代码新 —— 那时说「状态未知」好过崩掉。
  // 但**表本身必须是全量的**,见上面的类型说明。
  return CAMPAIGN_STATUS_LABEL[state as PromoState] ?? '状态未知';
}

/**
 * 签到:今天签了没 —— **只出 `"true"` / `"false"` 两个值**。
 *
 * ── 口径变更的完整时间线(别再改错归因,已经错过一次)────────────────────
 * ① 2026-08-12 我方提议给人话串(`docs/archive/reply-to-ai-support-type-declaration.md` §2⑤),
 *    理由是「免得模型把 `false` 转述成英文或当成缺失」;
 * ② 同日对方**明确采纳**并写进回执(`ai-support/docs/reply-to-betting-saas-type-declaration.md`:
 *    「`bool` 那档采纳你们的口径:直接给人话字符串」)—— 至此它是**双方确认过的口径**;
 * ③ 2026-08-14 对方改主意,要求改回 `"true"` / `"false"`;
 * ④ 2026-08-15 对方补上了理由:他们那侧已给 `bool` 加了渲染,模型现在看到的是
 *    「今日已签:是」、**永远看不到裸 `false`** —— ① 的顾虑被结构消掉了。
 *    剩下的只有一个新问题:**中文短语在英文会话里会原样漏出去**。
 *
 * 勘误(2026-08-15):本注释 08-14 那一版写着「人话串是我方提的,对方从未要求过」——
 * **那句话是错的**,漏掉了上面第 ② 步。错因是查证时**只读了我方发出的那一份文档,
 * 没读对方的回执** —— 双向约定只看半边,得出的"从未要求过"必然站不住。
 *
 * 入参是 `canClaim`(还能不能领),与返回值**语义相反**,别顺手写成透传。
 */
/**
 * 返佣行的周期标识。**`period` 是机器口径,不是给人看的文案**
 * (ai-support 2026-08-15 把它从自由文本提升成了独立字段类型):
 * 接受 `all` / `2026-W33` / `2026-08-14` / `2026-08` 四种,展示文案由对方按会话语言渲染
 * (`all` → 中文会话「累计」· 英文会话「All time」)。
 *
 * 我方返佣**没有周期概念** —— 佣金是逐笔计提的终身累计值,玩家推广页显示的也是它,
 * 所以这里恒填 `all`。切成周/月会让 AI 说「本周 $8」而玩家页写着「累计 $120」。
 *
 * 勘误(2026-08-15):原来填的是中文「累计」。与签到那格是同一个问题 ——
 * **英文会话的玩家会看到一句中文**。判据统一成:凡是对方要渲染的字段,我方给机器口径。
 */
export const REFERRAL_PERIOD = 'all';

/** 对方接受的 `period` 写法。填别的会被原样显示给玩家,等于漏出我方的内部措辞。 */
export const SUPPORT_PERIOD_PATTERNS: readonly RegExp[] = [
  /^all$/,                 // 终身累计
  /^\d{4}-W\d{2}$/,        // ISO 周
  /^\d{4}-\d{2}-\d{2}$/,   // 自然日
  /^\d{4}-\d{2}$/,         // 自然月
];

/** `period` 是不是对方认得的写法。认不出来的会被原样显示,所以守卫钉住实际取值。 */
export function isSupportPeriod(s: string): boolean {
  return SUPPORT_PERIOD_PATTERNS.some((re) => re.test(s));
}

export function checkinTodayClaimed(canClaim: boolean): string {
  return canClaim ? 'false' : 'true';
}

// ── 余额 ────────────────────────────────────────────────────────────────────
/**
 * **两个数必须都给。**
 *
 * 我们的提现是「申请即冻结」(ADR-13):提现单一建,钱就已经从 USER 账户扣走了。
 * 所以 `available` 天然不含在途提现 —— 只给它的话,玩家提现后一问余额,
 * 看到的是个"莫名变少"的数字,AI 答完他更慌。给了 `frozen`,AI 才能说
 *「可用 300,另有 500 在提现处理中」。
 *
 * `frozen` 为 0 时**照样输出 "0.00"** 而不是省略:协议里它是可选字段,省略与 0
 * 在对方 prompt 里是两种语义(「不知道」vs「确实没有」),明确说 0 更不容易被编。
 */
export function buildBalance(availableCents: bigint, frozenCents: bigint, currency: string): SupportBalance {
  return {
    currency,
    available: usdAmount(availableCents),
    frozen: usdAmount(frozenCents),
  };
}

// ── 三源合并 ────────────────────────────────────────────────────────────────
/**
 * 投注记录分散在三张表,而玩家不知道也不关心这个区别 —— 他问"我昨天玩的那局",
 * 三个来源都得能查到。各表取 `limit` 条后在内存里归并,再截前 `limit` 条。
 * `limit ≤ 10` 所以最多 30 行进内存,不需要 SQL union。
 *
 * 排序键用 `createdAt` 的**毫秒数**:直接比 Date 对象在 TS 里要绕类型,
 * 且不同来源的时间字段名不同(betTime / createdAt),统一成一个数值最省心。
 *
 * **同毫秒时按 `id` 降序兜底(档三补)** —— 必须与键集游标的次级序完全一致。
 * 不一致的后果很具体:游标说「比 (t, id) 更早的」,而合并这边把同毫秒的另一行排在了前面,
 * 那一行**两页都不出现**(上一页在它后面截断,下一页被游标排除)。
 * 秒级时间戳 + 批量导入的注单里,同毫秒并不罕见。
 */
export function mergeByTimeDesc<T extends { createdAt: string; id: string }>(groups: T[][], limit: number): T[] {
  return groups
    .flat()
    .sort((a, b) => (Date.parse(b.createdAt) - Date.parse(a.createdAt)) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(0, limit);
}

// ═══════════════════════════════════════════════════════════════════════════
// 筛选 · 翻页 · 状态反解(档三:能力声明与筛选,PRD 2026-08-12)
//
// ── 这一段解决的是「答不上」变「答错」的风险 ────────────────────────────────
// 对方的红线二:AI 把 `status` 发过来、我方没实现、原样回最近 10 条,AI 当成筛选结果 →
// 告诉玩家「你没有被拒绝的提现」**而其实有**。这比答不上严重得多:
// 答不上只是没帮上忙,这是给出一个**确定的错误结论**。
//
// 所以本段的核心不是「支持筛选」,是**筛选必须真的筛**:
// 状态一律反解成数据库谓词**下推 SQL**,不许「先取 N 条再在内存里滤」——
// 后者在超过一页的历史上会重现上面那句错话(目标状态的单子都在更早的记录里)。
// ═══════════════════════════════════════════════════════════════════════════

export interface SupportFilters {
  /** 精确单号。**必须与 userId 一起用**(红线一:玩家可能报出别人的单号)。 */
  id?: string;
  /** 状态原文,必须完全匹配我方 `STATUS_VALUES` 里的值。 */
  status?: string;
  /** ISO 8601 UTC,闭区间。 */
  dateFrom?: string;
  dateTo?: string;
  /** 键集游标(见 `encodeCursor`)。 */
  cursor?: string;
}

/** ISO 8601 形状 —— 只认得出形状,不校验日历合法性(`new Date` 会兜住)。 */
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

function isoOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string' || !ISO_RE.test(raw)) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? raw : null;
}

/**
 * 解析入站 `filters`。**认不出来的一律丢掉,不报错** ——
 * 对方只会发我们声明过的维度,发来别的说明协议在漂,静默忽略比 400 更稳
 * (400 会让整轮对话失败,而玩家的问题本身没问题)。
 */
export function parseFilters(raw: unknown): SupportFilters {
  if (!raw || typeof raw !== 'object') return {};
  const o = raw as Record<string, unknown>;
  const out: SupportFilters = {};
  if (typeof o.id === 'string' && o.id.trim()) out.id = o.id.trim();
  if (typeof o.status === 'string' && o.status.trim()) out.status = o.status.trim();
  const from = isoOrNull(o.dateFrom);
  const to = isoOrNull(o.dateTo);
  if (from) out.dateFrom = from;
  if (to) out.dateTo = to;
  if (typeof o.cursor === 'string' && o.cursor.trim()) out.cursor = o.cursor.trim();
  return out;
}

// ── 游标(键集,不是 offset)────────────────────────────────────────────────
/**
 * **键集游标**:`(时间, id)` 的组合,不是「跳过多少条」。
 *
 * offset 游标在「翻页期间又有新记录」时会**漏记录**(新行插到前面,第二页整体后移
 * 一格,被挤过界那条谁也看不到);键集游标不会 —— 它问的是「比这条更早的」,
 * 与总数无关。对方参考实现给的是 offset,那是玩具实现;我方按真实数据实现。
 *
 * 时间用毫秒数而不是 ISO 串:跨三张表合并时字段名不同(betTime / createdAt),
 * 统一成数值最省心,且不受序列化格式影响。
 */
export interface SupportCursor {
  /** 该行时间的毫秒数。 */
  at: number;
  /** 同毫秒时的次级排序键。 */
  id: string;
}

export function encodeCursor(c: SupportCursor): string {
  return Buffer.from(JSON.stringify({ at: c.at, id: c.id }), 'utf8').toString('base64url');
}

/**
 * **坏游标当作没有游标,不抛。** 游标是我们自己上一页发出去的,坏掉只可能是
 * 传输截断或对方改写 —— 这时候「从头给一页」比「整个请求 500」对玩家更好。
 */
export function decodeCursor(raw: unknown): SupportCursor | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const o = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Record<string, unknown>;
    const at = typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : null;
    const id = typeof o.id === 'string' && o.id ? o.id : null;
    return at !== null && id !== null ? { at, id } : null;
  } catch {
    return null;
  }
}

/** `a` 在键集序里是否严格早于 `b`(时间降序、同毫秒按 id 降序 —— 与 `mergeByTimeDesc` 及服务层的 where 同一口径)。 */
export function keysetBefore(a: SupportCursor, b: SupportCursor): boolean {
  return a.at < b.at || (a.at === b.at && a.id < b.id);
}

// ═══════════════════════════════════════════════════════════════════════════
// 三方注单:我方账本按局折叠(2026-09-10,战役「注单编号与状态」T09,裁决 D-111)
//
// 原来读的是对方每天拉回来的注单表、拿对方的结算时间判结没结 —— 滞后 ≤1 天,
// 同一局 AI 客服与后台游戏注单页可能说两种状态。现在读**这个玩家自己**的
// `ProviderTransaction`,按局折叠,状态由后台同一组纯函数判:
//   · 局的键只经 `providerRoundKey`(不许手拼 —— 两款游戏同局号会并成一局,金额是两局之和);
//   · 金额 / 退款标记 = `groupProviderRounds`(后台 SQL 折叠的内存对照,`e2e-rounds-fold` 逐局比过);
//   · 还在不在等下文 = `foldPendingRounds`(平台悬单表 / 后台「待结算」共用的那一个,
//     含各供应商的结算信号与 D-115「预定结算时刻为空 = 不再等」);
//   · 状态键 = `roundStatusKey`,玩家看的词 = `PROVIDER_ROUND_STATUS_LABEL`(与后台 `STATUS_TAGS` 逐字相同)。
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 一局的**锚**是它第一笔下注。只认这一种流水类型:与后台 SQL 的 `first_bet_at`
 * (`t.type = 'BET'`)和 `groupProviderRounds` 的投注合计同一口径。服务层的扫描查询也用它,
 * 两处各写一个字面值的话,漂了不会有任何东西红。
 */
export const ANCHOR_TXN_TYPE = 'BET';

/** 折叠要读的那几列 —— 形状与 `ProviderTransaction` 的 Prisma 行一致(少选一列就编译不过)。 */
export interface SupportProviderTxn extends PendingTxnLike, ProviderTxnLike {
  id: string;
}

export interface SupportProviderRound {
  /** `providerRoundKey`:同玩家同游戏同局号才相等。 */
  key: string;
  provider: string;
  gameCode: string | null;
  /** 这一局**第一笔下注**的 `ProviderTransaction.id` —— 对外的行 id,也是翻页的锚(D-133 ③)。 */
  anchorId: string;
  /** 第一笔下注的时刻 —— 对外的 `createdAt`,也是翻页的锚。 */
  firstBetAt: Date;
  currency: string;
  /** 这一局下注合计(分)。 */
  betCents: bigint;
  /** 这一局入账合计(分):派彩 + 退还本金 − 收回派彩,与后台注单页的「派彩」同一个数。 */
  payoutCents: bigint;
  statusKey: RoundStatusKey;
  /**
   * 结算那一刻(只展示,不参与判定)。口径:
   *  · 还在等下文 → 无(`null`);
   *  · 有下文 → 这一局**最后一笔下文**的落库时刻(派彩 / 退款 / 收回 / 完结锚 —— 多笔派彩的局以最后一笔为准);
   *  · 没有下文却已不再等(cryptogame 输局天然一行都不产生)→ 对方给的**预定结算时刻**,
   *    那正是它从「待结算」变成「已结算 · 输」的那一刻(D-112);
   *  · 连预定结算时刻也没有(D-115 那一档)→ 无。**不编一个时刻** —— 编一个 `createdAt`
   *    上去等于告诉玩家一个假时间(与返水 `claimedAt` 省略同一条理由)。
   */
  settledAt: Date | null;
}

/** `foldPendingRounds` 的「等够久了吗」那道闸在这里不要(那是悬单表的事):给无穷远,只留「还在等吗」。 */
const NO_CUTOFF = new Date(8.64e15);

const rowKey = (t: { createdAt: Date; id: string }): SupportCursor => ({ at: t.createdAt.getTime(), id: t.id });

/**
 * 把一批流水折成局。**只出有下注的局**(纯入账 / 旁挂调整自成的「局」不是一笔注单 ——
 * 对外的 id 与时间都锚在第一笔下注上,没有下注就没有锚)。输入顺序不影响结果。
 * 输出按锚降序(第一笔下注时刻降序,同毫秒按 id 降序),与翻页游标同一个序。
 */
export function foldSupportProviderRounds(txns: readonly SupportProviderTxn[], now: Date): SupportProviderRound[] {
  const money = new Map(groupProviderRounds(txns, Infinity).map((g) => [g.key, g]));
  const awaiting = new Set(
    foldPendingRounds(txns, { cutoff: NO_CUTOFF, now, limit: Infinity }).map((p) => p.key),
  );

  interface Acc { anchor: SupportProviderTxn | null; lastCloseAt: Date | null; settleAt: Date | null }
  const acc = new Map<string, Acc>();
  for (const t of txns) {
    const key = providerRoundKey(t);
    let a = acc.get(key);
    if (!a) { a = { anchor: null, lastCloseAt: null, settleAt: null }; acc.set(key, a); }
    if (t.type === ANCHOR_TXN_TYPE) {
      if (a.anchor === null || keysetBefore(rowKey(t), rowKey(a.anchor))) a.anchor = t;
    }
    // 「算不算下文」只问 `closesRound`(与判还在不在等的是同一个判据,T08 · D-286),不在这里另列类型。
    // **不能写成上面那条的 else 分支**:BetNSettle 的下注行既是锚也是收尾 —— 输局只有这一行,
    // 放进 else 的话它的「结算时刻」永远取不到,玩家问「什么时候结的」只能得到「没有」。
    if (closesRound(t)) {
      if (a.lastCloseAt === null || t.createdAt > a.lastCloseAt) a.lastCloseAt = t.createdAt;
    }
    if (t.roundSettleTime && (a.settleAt === null || t.roundSettleTime > a.settleAt)) a.settleAt = t.roundSettleTime;
  }

  const out: SupportProviderRound[] = [];
  for (const [key, a] of acc) {
    const m = money.get(key);
    if (!a.anchor || !m) continue;
    const isAwaiting = awaiting.has(key);
    out.push({
      key, provider: m.provider, gameCode: m.gameCode, anchorId: a.anchor.id, firstBetAt: a.anchor.createdAt,
      currency: m.currency, betCents: m.bet, payoutCents: m.payout,
      statusKey: roundStatusKey({
        source: 'provider', refunded: m.refunded, awaiting: isAwaiting, betCents: m.bet, payoutCents: m.payout,
      }),
      settledAt: isAwaiting ? null : (a.lastCloseAt ?? a.settleAt),
    });
  }
  return out.sort((x, y) => (keysetBefore(anchorKey(x), anchorKey(y)) ? 1 : -1));
}

/** 一局在翻页序里的位置 = 它的锚(第一笔下注)。 */
export function anchorKey(r: SupportProviderRound): SupportCursor {
  return { at: r.firstBetAt.getTime(), id: r.anchorId };
}

// ── 三方注单的扫描与翻页 ─────────────────────────────────────────────────────
/**
 * **翻页按局,锚在第一笔下注**(派单 §2 A「一局的流水可能跨两页」)。
 *
 * 扫的是这个玩家的**下注流水**,按 (时刻, id) 降序一批一批往下翻;每批把这些下注所在各局的
 * 全部流水取回来折叠,**只认领「锚正好在这一批里」的局**:
 *  · 同一局更晚的下注先被扫到时,它不是锚 → 跳过,等扫到第一笔下注那一批再出 —— 所以
 *    一局的流水跨了两页,这一局也**只出现一次**;
 *  · 游标落在锚上(对外的 (createdAt, id) 就是第一笔下注的时刻与 id),下一页从锚往更早扫 ——
 *    锚更早的局一定还没出过,所以**也不会被跳过**。
 * 反过来的写法(按最后一笔流水排序、或扫到一局的任意一笔就出)会让跨页的局要么两页各出一次、
 * 要么游标越过别的局把它们跳掉 —— 两种都不报错,只是 AI 说「你就这几笔」。
 *
 * **先筛后取**:状态筛选在折叠之后、凑数之前做,凑满 `want` 局才停(红线二)。
 *
 * **查询量有上限**:每批 `SUPPORT_SCAN_BATCH` 笔下注,最多 `SUPPORT_SCAN_MAX_BATCHES` 批。
 * 按罕见状态筛一个重度玩家的全部历史时,翻到上限还没凑够就停下,把「停在哪」(`frontier`)
 * 交给调用方 —— 调用方据此告诉 AI「还有更早的」并给出从那里接着翻的游标(`pageAboveFrontier`)。
 * **不许悄悄截断**:截断之后回一个「没有」,就是红线二原文那句错话。
 */
export const SUPPORT_SCAN_BATCH = 200;
export const SUPPORT_SCAN_MAX_BATCHES = 25;

/** 扫描用的下注行:能算出局键 + 锚的那几列。 */
export interface SupportBetAnchorRow extends ProviderRoundKeyInput {
  id: string;
  createdAt: Date;
}

export interface SupportRoundScanDeps {
  /** 这个玩家的下注流水:严格早于 `before`(键集)、落在筛选时间窗内、新的在前,最多 `take` 条。 */
  fetchBets(before: SupportCursor | null, take: number): Promise<SupportBetAnchorRow[]>;
  /** 这些下注所在各局的**全部**流水(不受时间窗限制 —— 只算窗内那几笔的话金额会少一截)。 */
  fetchRoundRows(bets: readonly SupportBetAnchorRow[]): Promise<SupportProviderTxn[]>;
}

export interface SupportRoundScanOpts {
  /** 要凑多少局(= limit + 1,多一局用来判断还有没有下一页)。 */
  want: number;
  now: Date;
  /** 状态筛选;`null` = 不筛。 */
  statusKey: ProviderRoundStatusKey | null;
  /** 上一页的游标;`null` = 从最新开始。 */
  cursor: SupportCursor | null;
  batch?: number;
  maxBatches?: number;
}

export interface SupportRoundScanResult {
  /** 按锚降序,至多 `want` 局。 */
  rounds: SupportProviderRound[];
  /** 翻到上限还没凑够时停在哪(最后看过的那笔下注);`null` = 凑够了,或者已经翻到底。 */
  frontier: SupportCursor | null;
}

export async function scanSupportProviderRounds(
  deps: SupportRoundScanDeps, o: SupportRoundScanOpts,
): Promise<SupportRoundScanResult> {
  const batch = o.batch ?? SUPPORT_SCAN_BATCH;
  const maxBatches = o.maxBatches ?? SUPPORT_SCAN_MAX_BATCHES;
  const out: SupportProviderRound[] = [];
  let before = o.cursor;
  for (let i = 0; i < maxBatches; i++) {
    const bets = await deps.fetchBets(before, batch);
    if (bets.length === 0) return { rounds: out, frontier: null };
    const anchors = new Set(bets.map((b) => b.id));
    for (const r of foldSupportProviderRounds(await deps.fetchRoundRows(bets), o.now)) {
      if (!anchors.has(r.anchorId)) continue; // 锚不在这一批:要么更早(以后再出),要么更新(已经出过)
      if (o.statusKey && r.statusKey !== o.statusKey) continue;
      out.push(r);
      if (out.length >= o.want) return { rounds: out, frontier: null };
    }
    before = rowKey(bets[bets.length - 1]);
    if (bets.length < batch) return { rounds: out, frontier: null };
  }
  return { rounds: out, frontier: before };
}

/** 按单号查到的那笔下注 → 它所在的那一局(不要求它就是锚:玩家报的是这一局的哪一笔都行)。 */
export function supportRoundOfBet(
  rows: readonly SupportProviderTxn[], bet: ProviderRoundKeyInput, now: Date,
): SupportProviderRound | null {
  const key = providerRoundKey(bet);
  return foldSupportProviderRounds(rows, now).find((r) => r.key === key) ?? null;
}

/**
 * 单号精确查那条路径上的其余筛选(状态 / 时间窗 / 游标)—— 与扫描路径同一口径:
 * 时间窗与游标都落在**锚**上(第一笔下注),与对外的 `createdAt` 一致;时间窗是闭区间(同服务层的 gte / lte)。
 */
export function supportRoundPasses(
  r: SupportProviderRound,
  f: { statusKey: ProviderRoundStatusKey | null; from: Date | null; to: Date | null; cursor: SupportCursor | null },
): boolean {
  if (f.statusKey && r.statusKey !== f.statusKey) return false;
  if (f.from && r.firstBetAt < f.from) return false;
  if (f.to && r.firstBetAt > f.to) return false;
  if (f.cursor && !keysetBefore(anchorKey(r), f.cursor)) return false;
  return true;
}

/**
 * 一局 → 对外那一行。字段集就是 `SupportOrderRow`(对方平台在读,只增不删不改义)。
 * `roundNo` 是这一局的注单号(按 `r.key` 查回的原始 16 位);没有就不给那个键。
 */
export function supportOrderRowOfRound(
  r: SupportProviderRound, productName: string | undefined, roundNo?: string,
): SupportOrderRow {
  return {
    id: r.anchorId,
    // 查不到游戏名就回退游戏码,再不行回退供应商名 —— 不显示空白。
    product: productName ?? (r.gameCode || r.provider),
    amount: usdAmount(r.betCents),
    currency: r.currency,
    status: providerRoundStatusLabel(r.statusKey),
    createdAt: isoUtc(r.firstBetAt),
    ...(r.settledAt ? { settledAt: isoUtc(r.settledAt) } : {}),
    payout: usdAmount(r.payoutCents),
    ...roundNoField(roundNo),
  };
}

// ── 注单号(2026-09-11,战役「注单编号与状态」T08,PRD §3.5)─────────────────────
/**
 * 订单行的注单号那个键:有号 → 展示形态(带分隔符,D-108 —— AI 会原样念给玩家);没号 → **不给这个键**。
 * 三条线(自研 / 三方 / 六合彩)都经它出,不许各写一份 —— 各写的形态是某条线给了裸 16 位、
 * 或者没号时给了空串,AI 把空串念成「你的注单号是」。
 */
export function roundNoField(no: string | null | undefined): { roundNo?: string } {
  return no ? { roundNo: formatRoundNo(no) } : {};
}

/**
 * `providerRoundKey` 的**拆分**:注单号反查出三方的锚之后,拿它缩小「这一局第一笔下注」的查询。
 *
 * 前三段(供应商名 / cuid / 平台游戏码)都不含 `|`,局号在最后一段 —— 所以按前三个 `|` 切,
 * 对方局号里就算带 `|` 也切不错(与 `providerRoundKey` 文件头同一条理由)。
 * 最后一段是 `roundRef ?? txRef`,拆不出是哪一个,调用方两个都要试;游戏码段 `''` 可能是 NULL 也可能是空串。
 * **认不认一局仍以 `providerRoundKey` 为准**:调用方取回下注之后要再算一遍锚、逐字相等才算 —— 拆分只用来缩小查询。
 */
export function providerRoundKeyParts(
  key: string,
): { provider: string; userId: string; gameCode: string; ref: string } | null {
  const a = key.indexOf('|');
  const b = a < 0 ? -1 : key.indexOf('|', a + 1);
  const c = b < 0 ? -1 : key.indexOf('|', b + 1);
  if (c < 0) return null;
  return { provider: key.slice(0, a), userId: key.slice(a + 1, b), gameCode: key.slice(b + 1, c), ref: key.slice(c + 1) };
}

/**
 * 三方扫描停在 `frontier`(翻到上限还没凑够)时的合并翻页。
 *
 * 比 `frontier` 更早的行**这一页一律不给** —— 包括另外两个来源的:三方那边比它更早的局还没看过,
 * 这时把一笔更早的自研局放进这一页,下一页的游标就会越过那些没看过的三方局,它们永远出不来。
 * 所以这一页只给「比 frontier 新」的行,`hasMore` 恒为真:放得下 = 游标给 frontier(从三方停下的地方接着翻),
 * 放不下 = 游标给这一页最后一行。**这一页可能是空的**(一大段历史里一局都没对上筛选)——
 * 空页 + `hasMore` + 游标,说的是「这一段没有,更早的还没看」,不是「没有」。
 */
export function pageAboveFrontier<T extends { createdAt: string; id: string }>(
  groups: T[][], limit: number, frontier: SupportCursor,
): { rows: T[]; hasMore: true; nextCursor: string } {
  const above = mergeByTimeDesc(groups, Infinity)
    .filter((r) => keysetBefore(frontier, { at: Date.parse(r.createdAt), id: r.id }));
  const rows = above.slice(0, limit);
  const last = rows[rows.length - 1];
  const next = above.length > limit && last ? { at: Date.parse(last.createdAt), id: last.id } : frontier;
  return { rows, hasMore: true, nextCursor: encodeCursor(next) };
}
/**
 * **枚举取值表。与 Prisma 的枚举保持一致由守卫钉住**(`supportDataShape.test.ts`
 * 逐值比对 `@prisma/client` 的枚举)—— 纯层不 import prisma(那会把 server-only
 * 拖进来,整个测试文件在 tsx 下会中止,纪律 ②ᶜ),所以这里是本地副本 + 守卫对拍。
 */
export const TX_STATUSES = ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
// STALLED(2026-09-03 payout-reliability):内部判死档。标签链不单独认它 —— 落到
// 「已通过,等待打款」,与玩家页「打款中」同口径(S12:玩家不需要知道内部重试)。
// DISPUTED(2026-09-11 payout-disputed):打款存疑·待核实,同样是内部档 —— status 仍是 PROCESSING,
// 标签链落到「已通过,等待打款」;玩家不需要知道内部核对。
export const PAYOUT_STATUSES = ['NONE', 'QUEUED', 'SENT', 'CONFIRMED', 'FAILED', 'STALLED', 'DISPUTED'] as const;
export const LOTTERY_STATUSES = LOTTERY_BET_STATUSES;
export const BONUS_STATUSES = ['ACTIVE', 'COMPLETED', 'EXPIRED', 'CANCELLED'] as const;

/** 兜底文案。**不进能力声明** —— 它不是玩家会拿来筛的状态,声明了只会让 AI 拿它去查。 */
export const UNKNOWN_STATUS = '状态未知';

/**
 * 我方对外声明的状态原文,**从 label 函数推导而来,不是手抄的第二份清单**。
 *
 * 手抄的代价很具体:改了 label 而声明没改 → AI 拿着旧词去筛 → 查回空 →
 * 如实说「没有」→ **与红线二同一个错**。所以这里逐一枚举真实取值组合、
 * 调真正的 label 函数、去重。加一个枚举值,这张表自动跟着变。
 *
 * ⚠️ 对方上限:**每类 ≤20 个、每个 ≤24 字,超了整类丢弃、不截断、不报错**。
 *
 * 勘误(2026-08-12):原文写「每类 ≤12 个」并说 `orders` 的 11 个「贴着上限、只剩一格」。
 * 我方把这个约束提给对方后,他们复核确认 **12 是当初拍的保守值、不是技术约束**,
 * 已放宽到 20 —— 所以我方不必为了腾位置去合并玩家分得清的状态词
 * (「和局退款」与「期次作废退款」对玩家是两回事)。
 *
 * **但放宽不等于越多越好**(对方回执原话):枚举越长,模型选错的概率越高。
 * 所以守卫的软上限设在 16 而不是 20 —— 真逼近那条线时,该做的是回头问一句
 * **「这些状态玩家分得清吗」**,而不是继续加。
 */
function distinct(values: string[]): string[] {
  return [...new Set(values)].filter((v) => v !== UNKNOWN_STATUS);
}

export const STATUS_VALUES: Readonly<Record<'deposits' | 'withdrawals' | 'orders' | 'bonuses', readonly string[]>> = {
  deposits: distinct(Object.values(DEPOSIT_STATUS_LABEL)),
  withdrawals: distinct(
    TX_STATUSES.flatMap((s) => PAYOUT_STATUSES.map((p) => withdrawalStatusLabel(s, p))),
  ),
  orders: distinct([
    // 自研:两态 × 三种结果
    roundStatusLabel('VOID', 0n, 0n),
    settledOutcomeLabel(10n, 20n), settledOutcomeLabel(10n, 10n), settledOutcomeLabel(10n, 5n),
    // 三方:状态键表的全部取值(赢/平/输与自研同源,去重后不增项;多出「待结算」「已退款」两档)
    ...Object.values(PROVIDER_ROUND_STATUS_LABEL),
    // 彩票:注单六态 + 从「作废」里按期次状态分出来的冲正,共七档(T10)
    ...LOTTERY_BET_VIEW_KEYS.map((k) => LOTTERY_BET_STATUS_LABEL[k]),
  ]),
  bonuses: distinct(BONUS_STATUSES.map((s) => bonusStatusLabel(s))),
};

/**
 * **`statusValues` 的键集 = 声明支持 `status` 筛选的类型集**,由 `SUPPORT_TYPE_FILTERS` 推出来。
 *
 * 两个方向都要:多声明(有枚举、筛不了)= 红线二那个错;少声明(能筛、没给词)=
 * 模型自己造词(`failed` / `FAILED` / `失败`)、查回空、如实说「没有」—— **同一个错**。
 * 守卫按这个等式断言,所以 `rebates` 有状态**行字段**却没有状态**枚举**是有意的,不是遗漏。
 */
export const STATUS_FILTERABLE_TYPES = Object.keys(STATUS_VALUES) as SupportListType[];

/**
 * 状态枚举的两条上限。守卫按它断言。
 *
 * · `maxPerType` / `maxChars` = **对方的硬上限**(2026-08-12 回执确认放宽到 20)。
 *   超了对方**整类丢弃、不截断、不报错** —— 表现是那一类筛选永远无效且零信号。
 * · `softPerType` = **我方自己给自己设的线**,比硬上限低 4 格。
 *   它挡的不是对方的闸,是**枚举变长之后模型选错的概率**:碰到它时该做的是
 *   回头合并玩家分不清的档,而不是把这个数字调大。
 */
export const STATUS_VALUE_LIMITS = { maxPerType: 20, softPerType: 16, maxChars: 24 } as const;

/** 奖金:label ↔ `BonusGrantStatus` 一一对应,与充值同一手法。 */
export function bonusStatusWhere(label: string): { status: string } | null {
  const hit = Object.entries(BONUS_STATUS_LABEL).find(([, v]) => v === label);
  return hit ? { status: hit[0] } : null;
}

/** 充值:label ↔ `DepositOrderStatus` 一一对应,直接反查。 */
export function depositStatusWhere(label: string): { status: string } | null {
  const hit = Object.entries(DEPOSIT_STATUS_LABEL).find(([, v]) => v === label);
  return hit ? { status: hit[0] } : null;
}

/**
 * 提现:label 由 `status × payoutStatus` 的**优先级链**决定,所以反解 =
 * 「该分支的条件」∧「排除所有更高优先级的分支」。
 *
 * 手写这七条条件很容易漏掉排除项(漏了的表现是「已到账」把「已打款,链上确认中」
 * 的单子也捞进来 —— 钱还在链上而 AI 说已到账,正是本文件开头那格最怕的客诉)。
 * 所以**不手写**:枚举全部组合,把 label 等于目标的那些组合收集起来,
 * 直接用 `OR` 列出。组合只有 5×5=25 种,列出来比推导更不容易错,
 * 而且 label 函数改了它自动跟着改。
 */
export function withdrawalStatusWhere(label: string): { OR: { status: string; payoutStatus: string }[] } | null {
  const combos: { status: string; payoutStatus: string }[] = [];
  for (const s of TX_STATUSES) {
    for (const p of PAYOUT_STATUSES) {
      if (withdrawalStatusLabel(s, p) === label) combos.push({ status: s, payoutStatus: p });
    }
  }
  return combos.length > 0 ? { OR: combos } : null;
}

/** 结算结果三档 —— 需要**列对列比较**(派彩 vs 注额),由服务层翻成 Prisma 字段引用。 */
export type OutcomeCmp = 'win' | 'draw' | 'lose';

/**
 * 投注:三个来源状态模型根本不同(自研两态 / 三方按局折叠后判状态键 / 彩票六态),
 * 所以反解出的是一个**描述子**,由服务层各自翻成本表的条件。
 *
 * 纯层**不产出 Prisma 对象**:赢/输/平局要用字段引用(`prisma.gameRound.fields.betAmount`),
 * 那是 client 实例上的运行时值,拿进来就把 prisma 拖进纯层了。
 * 纯层管**语义**(哪个词对应哪种条件),服务层管**方言**。
 *
 * 某一档为 `null` = 这个来源不可能有这个状态(如彩票没有「已作废」、自研没有「待开奖」),
 * 服务层据此**整源跳过**,而不是查出来再滤。
 *
 * 三方那一档(2026-09-10 T09 · D-111)是**状态键**:要在按局折叠**之后**才判得出(一局的
 * 下注与派彩是好几行流水),落不成一条 where。服务层折完一批局就按它筛、筛满才停 ——
 * 仍然是「先筛后取」,不是「取 N 局回来再滤」(后者会重现红线二那句错话)。
 * 反解**从状态键表倒查**,不手写:词表改了这里自动跟着变。
 */
export interface OrderStatusPredicate {
  rounds: { status: 'VOID' } | { status: 'SETTLED'; outcome: OutcomeCmp } | null;
  provider: { statusKey: ProviderRoundStatusKey } | null;
  /** `drawReversed`:`true` 期次须是冲正态 · `false` 须不是 · `null` 不看期次(口径在 `lotteryBetViewWhere`)。 */
  lottery: { status: LotteryBetStatus; drawReversed: boolean | null } | null;
}

const OUTCOME_OF: Readonly<Record<string, OutcomeCmp>> = {
  [settledOutcomeLabel(10n, 20n)]: 'win',
  [settledOutcomeLabel(10n, 10n)]: 'draw',
  [settledOutcomeLabel(10n, 5n)]: 'lose',
};

function providerKeyOfLabel(label: string): ProviderRoundStatusKey | null {
  const hit = (Object.entries(PROVIDER_ROUND_STATUS_LABEL) as [ProviderRoundStatusKey, string][])
    .find(([, v]) => v === label);
  return hit ? hit[0] : null;
}

export function orderStatusPredicate(label: string): OrderStatusPredicate | null {
  const outcome = OUTCOME_OF[label];
  const rounds: OrderStatusPredicate['rounds'] = outcome
    ? { status: 'SETTLED', outcome }
    : label === roundStatusLabel('VOID', 0n, 0n) ? { status: 'VOID' } : null;
  const providerKey = providerKeyOfLabel(label);
  const lot = LOTTERY_BET_VIEW_KEYS.find((k) => LOTTERY_BET_STATUS_LABEL[k] === label);
  if (!rounds && !providerKey && !lot) return null;
  return {
    rounds,
    provider: providerKey ? { statusKey: providerKey } : null,
    lottery: lot ? lotteryBetViewWhere(lot) : null,
  };
}

// ── 入口清单(能力声明的 entries)───────────────────────────────────────────
/**
 * AI 回答下方那个可点按钮的候选。**对方每次只挑一个**放出去。
 *
 * ── 为什么这里只有 path,origin 由服务层拼 ────────────────────────────────
 * 对方会逐条过三道闸:**origin 必须在已登记域名内 · 必须 https · 不能是内网地址**,
 * 不合规**整条丢弃且不报错**。所以 origin 取错的表现是「按钮从来不出现」——
 * 最难查的一类。定的方案(用户 2026-08-12 拍板甲案):用**本次请求到达我方的 Host**,
 * 那是对方自己填的接口地址,按构造必然在他们的白名单里。
 *
 * ── path 不从导航表取(定稿前二审的勘误)────────────────────────────────
 * PRD 初稿写「从 `MEMBER_NAV` 取」,实核发现 7 条里有 3 条**不在导航表里**:
 * 充值页/提现页是余额卡上的按钮,活动页是顶层页面。导航表管不全,
 * 所以守卫钉的是**「这个 path 对应的 page.tsx 真实存在」**(页面删了/搬了即红),
 * 与导航表有交集的 4 条另做一致性对拍。
 */
export interface SupportEntry {
  key: string;
  label: string;
  path: string;
}

export const SUPPORT_ENTRIES: readonly SupportEntry[] = [
  { key: 'deposit', label: '去充值', path: '/wallet/deposit' },
  { key: 'withdraw', label: '去提现', path: '/wallet/withdraw' },
  { key: 'records', label: '交易记录', path: '/wallet' },
  { key: 'addresses', label: '收款地址', path: '/wallet/addresses' },
  { key: 'security', label: '安全中心', path: '/account/security' },
  { key: 'referral', label: '推广返佣', path: '/referral' },
  { key: 'promotions', label: '活动', path: '/promotions' },
  // ── 2026-08-13 随六类新查询补的四个入口 ──────────────────────────────────
  // **不补 = 新查询有答案没去处**:AI 说完「你有 $12.30 返水还没领」,
  // 底下那个按钮只能从旧的 7 条里挑一个不相干的(或者一个都不放)。
  // 「答得上但点不到」是本项目「点不到的能力等于不存在」的另一半。
  { key: 'bonus', label: '奖金中心', path: '/bonus' },
  { key: 'rebate', label: '返水中心', path: '/rebate' },
  { key: 'vip', label: 'VIP 俱乐部', path: '/vip' },
  { key: 'checkin', label: '每日签到', path: '/checkin' },
];

// ── 筛选面:**按类型声明,不是全局一张清单**(2026-08-13)────────────────────
/**
 * 改动前 `filters` 是一个全局数组,含义是「所有类型都支持这三维」。四类的时候这句话是真的;
 * 扩到十类之后**它开始说谎** —— 返水按天聚合(状态是两个 SUM 比大小,`having` 表达不了)、
 * 返佣按层级聚合(压根没有单号与时间)、活动是内存里算出来的列表。
 *
 * 而说谎的后果正是对方红线二那一条:AI 把 `status` 发过来 → 我方筛不了 →
 * 无论是「原样回全部」还是「回空」,AI 都会给出一个**确定的错误结论**。
 *
 * 所以判定收成这张表:**一个类型支持哪几维,只在这里写一次**。
 * 三个消费方全部从它派生,不许再各写一份:
 *   ① 能力声明 `types[].filters`(告诉对方别发)
 *   ② 服务层的 fail-closed 闸(对方还是发了 → 空列表,不是"原样回全部")
 *   ③ `statusValues` 的键集(只有声明支持 status 的类型才配有状态枚举)
 */
export type SupportListType =
  | 'deposits' | 'withdrawals' | 'orders'
  | 'bonuses' | 'rebates' | 'referrals' | 'campaigns';
/** 单对象类:没有 rows,筛选与翻页对它们**没有语义**(协议同此口径)。 */
export type SupportObjectType = 'balance' | 'vip' | 'checkin';
export type SupportQueryType = SupportListType | SupportObjectType;

export type SupportFilterDim = 'dateRange' | 'status' | 'id';

export const SUPPORT_TYPE_FILTERS: Readonly<Record<SupportListType, readonly SupportFilterDim[]>> = {
  deposits: ['dateRange', 'status', 'id'],
  withdrawals: ['dateRange', 'status', 'id'],
  orders: ['dateRange', 'status', 'id'],
  /** 奖金:`BonusGrant` 有单号、有状态列、有 `createdAt` —— 三维都能真下推 SQL。 */
  bonuses: ['dateRange', 'status', 'id'],
  /**
   * 返水:**只有时间**。
   * · `id` —— 一行是"某一天的合计",没有单号可言(玩家也不会拿返水单号来问);
   * · `status` —— 见 `rebateStatusLabel` 的注释:它是两个 SUM 比大小的结果。
   */
  rebates: ['dateRange'],
  /**
   * 返佣:**一维都没有**。一行 = 一个层级的终身累计,`period` 恒为「累计」——
   * 时间范围对它无意义(筛了就不是"累计"了),更没有单号与状态。
   */
  referrals: [],
  /** 活动:列表是按当前时刻从规则算出来的,没有历史行可筛。 */
  campaigns: [],
};

export const SUPPORT_LIST_TYPES = Object.keys(SUPPORT_TYPE_FILTERS) as SupportListType[];

/** 全局 `filters` = 各类型的**并集**(留给只读顶层声明的老解析)。手抄第二份必然漂。 */
export const SUPPORT_FILTER_DIMS: readonly SupportFilterDim[] =
  (['dateRange', 'status', 'id'] as const).filter((d) =>
    SUPPORT_LIST_TYPES.some((t) => SUPPORT_TYPE_FILTERS[t].includes(d)));

/** 这次请求实际用到了哪几维(`cursor` 是翻页不是筛选,不在此列)。 */
export function filterDimsUsed(f: SupportFilters): SupportFilterDim[] {
  const out: SupportFilterDim[] = [];
  if (f.dateFrom || f.dateTo) out.push('dateRange');
  if (f.status) out.push('status');
  if (f.id) out.push('id');
  return out;
}

/**
 * **fail-closed 闸**:对方发来了这个类型不支持的维度 → 返回那一维的名字,服务层据此回空列表。
 *
 * 为什么是空列表而不是"忽略这一维、照常返回":
 * 后者正是红线二原文那个最坏形态 —— 把没筛过的最近 10 条**当成筛选结果**呈现给玩家。
 * 两条路都会让 AI 说错话,但"回空"至少没有把一批不相干的记录**说成是**筛选结果;
 * 而且它与本文件既有的「状态反解不出来 → 空列表」是同一条路径(数同类),不是新发明的第二种处置。
 *
 * 正常情况下这个函数永远返回 null:我方在 `types[].filters` 里已经声明过了,对方不会发。
 * 它挡的是**声明没被读到**的那个窗口(红线三:上线了没人回后台点「测试连接」)。
 */
export function unsupportedFilterDim(type: SupportListType, f: SupportFilters): SupportFilterDim | null {
  const allowed = SUPPORT_TYPE_FILTERS[type];
  return filterDimsUsed(f).find((d) => !allowed.includes(d)) ?? null;
}

export interface SupportCapabilities {
  filters: readonly string[];
  paging: boolean;
  statusValues: Readonly<Record<string, readonly string[]>>;
  entries: { key: string; label: string; url: string }[];
  /**
   * 逐类型声明(对方 ADR-48 §7.5)。这十类**都是对方的预置类型**,所以只写
   * `key` + `filters`:`label` / `shape` / `triggers` 一律省略 = 沿用预置值
   * (对方 §2② 明确「部分声明合法,不触发任何丢弃」)。
   * `fields` 同样省略 —— **唯一例外是 `SUPPORT_DECLARED_FIELDS` 里登记的追加字段**(2026-09-11 起 `orders.roundNo`)。
   *
   * **逐条都写,不只写"与全局不同的那几条"** —— 只写差异的话,下一个人加类型时
   * 会以为"不写就等于全支持",而那正是红线二。全写一遍的成本是零。
   */
  types: { key: SupportListType; filters: readonly SupportFilterDim[]; fields?: readonly SupportDeclaredField[] }[];
}

/** 追加字段的声明形态(对方 `typeSpec.parseFields` 只读 `key` / `label` / `type`;`type` 省略 = `text`)。 */
export interface SupportDeclaredField {
  key: string;
  label: { zh: string; en: string };
}

/**
 * **预置类型上我方追加的字段**(2026-09-11,战役「注单编号与状态」T08,PRD §3.5 需求变更)。
 *
 * 对方协议允许这么做,原文依据(ai-support 仓库):
 *  · ADR-48 §二「`key` 重名按字段级合并,预置字段不可删只可改中文名」;
 *  · PRD `2026-08-13-custom-data-types` §3.1 合并语义第 2、3 条 —— 与预置同名 = 字段级合并,
 *    「只加字段的最小写法」`{ key, fields:[…] }` 合法,其余键省略 = 沿用预置值;
 *  · 字段上限 `typeSpec.MAX_FIELDS_PER_TYPE = 10`,**超了整类的字段声明被丢弃、退回预置**(不截断)。
 *
 * **必须声明,不能只往响应里加键**:对方按「预置 + 声明」的字段清单逐键取值,
 * 清单外的键**静默丢弃**(`dataApi.pickFields`)—— 只加键不声明 = AI 永远看不见它,且两边零报错。
 * 反过来,声明写进了 ping 也只在租户**回后台点一次「测试连接」**那一刻生效(对方不轮询,交接文档 §2 ⑥之二)。
 */
export const SUPPORT_DECLARED_FIELDS: Readonly<Partial<Record<SupportListType, readonly SupportDeclaredField[]>>> = {
  orders: [{ key: 'roundNo', label: { zh: '注单号', en: 'Bet No.' } }],
};

/** 对方每类字段上限(ai-support `typeSpec.MAX_FIELDS_PER_TYPE`)。守卫按它断言「预置 + 追加」不超。 */
export const PEER_MAX_FIELDS_PER_TYPE = 10;

/**
 * 组装能力声明。`origin` 由服务层从本次请求的 Host 拼出来(甲方案)。
 *
 * **先实现再声明**(红线二):这个函数里列出的每一样,上面都必须已经有真的实现 ——
 * 顺序反了会让 AI 给出「你没有被拒绝的提现」这种确定的错误结论。
 * `supportDataApi.test.ts` 钉住「声明的每个状态值都反解得出谓词」。
 */
export function buildCapabilities(origin: string): SupportCapabilities {
  const base = origin.replace(/\/+$/, '');
  return {
    filters: SUPPORT_FILTER_DIMS,
    paging: true,
    statusValues: STATUS_VALUES,
    entries: SUPPORT_ENTRIES.map((e) => ({ key: e.key, label: e.label, url: `${base}${e.path}` })),
    types: SUPPORT_LIST_TYPES.map((key) => {
      const fields = SUPPORT_DECLARED_FIELDS[key];
      return { key, filters: SUPPORT_TYPE_FILTERS[key], ...(fields ? { fields } : {}) };
    }),
  };
}

/**
 * 响应体的**键白名单**。守卫按它断言"响应对象的键集合恰好等于协议规定" ——
 * 钉黑名单的话,以后谁往里加一个 `email` 照样绿。
 */
export const SUPPORT_DATA_KEYS = {
  balance: ['currency', 'available', 'frozen'],
  deposit: ['id', 'amount', 'currency', 'status', 'channel', 'createdAt'],
  withdrawal: ['id', 'amount', 'currency', 'status', 'reason', 'createdAt'],
  // `roundNo` 是 2026-09-11 追加的(PRD §3.5,需求变更);声明见 `SUPPORT_DECLARED_FIELDS`,少声明 = 对方静默丢弃。
  order: ['id', 'product', 'amount', 'currency', 'status', 'createdAt', 'settledAt', 'payout', 'roundNo'],
  // ── 2026-08-13 扩六类。省略的字段与理由见文件上方六个接口的表格。 ──
  bonus: ['id', 'amount', 'currency', 'status', 'wagerRequired', 'wagerDone', 'expireAt', 'createdAt'],
  rebate: ['period', 'amount', 'currency', 'status'],
  referral: ['level', 'inviteeCount', 'commission', 'currency', 'period'],
  vip: ['level', 'xp', 'xpToNext'],
  checkin: ['todayClaimed', 'streakDays', 'nextReward'],
  campaign: ['name', 'progress', 'target', 'rewardStatus'],
} as const;
