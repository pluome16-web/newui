/**
 * 六合彩注单:**状态说法的唯一一份** + **「这注现在能不能撤」的唯一判定**(纯层:无 IO、无 `server-only`)。
 *
 * ── 为什么要收成一份(2026-09-13 战役「六合彩修复」T10 · 盘点 #10 #18)──
 * 同一张注单原来有四张表各说各的:玩家「我的投注」写「已作废」、AI 客服说「期次作废退款」、
 * 后台注单页借了通用状态键显示成**「已过期」**;玩家说「我撤单了」,后台叫「已取消」。
 * 四份单看都没错,错在玩家、运营、客服拿着三个词说同一张单。现在四处都从这里取:
 * 玩家接口 `api/lottery/bets` · 玩家页状态筛选 · 后台注单页(`STATUS_TAGS` 的 `LOTTERY_*` 档)· AI 客服 `supportDataShape`。
 *
 * ⚠️ **不并进后台通用词表**(D-110 ②):「和局退款」≠ 通用的「平局」、「待开奖」≠「待结算」。
 * 后台只借注册表的**颜色**,文案从这里取。
 *
 * ── 冲正为什么单独一档,凭什么分得出来 ──
 * 作废与冲正写到注单上是**同一个值** `VOIDED`,注单行本身分不出来。区分依据是**期次状态**:
 * · 作废 = 期次抢占为 `VOIDED`,注单 `PENDING → VOIDED`,本金退回;
 * · 冲正 = 期次 `SETTLED → REVERSED`,注单 `WON/LOST/DRAWN → VOIDED`,投注与派彩一起撤销。
 * 两者互斥:作废只从「结算之前」的状态进、终态 `VOIDED`;冲正只从 `SETTLED` 进、终态 `REVERSED`
 * (`lotteryDrawActions` 那张动作表写死,`test/lotteryBetStatus.test.ts` 按表钉住)。
 * 所以「注单 VOIDED + 期次 REVERSED」恰好就是冲正,不需要改 schema。
 * 冲正**不说「退款」**:原来中了奖的人派彩被收回,说退款会让他以为还有一笔钱要到。
 * 措辞跟 T02 冲正站内信走(「投注、派彩均已撤销」)。
 */

/** 注单状态(与 prisma `LotteryBetStatus` 逐字一致;纯层不 import 生成物,`supportDataCaps` 守卫逐值对拍 schema)。 */
export const LOTTERY_BET_STATUSES = ['PENDING', 'WON', 'LOST', 'DRAWN', 'CANCELED', 'VOIDED'] as const;
export type LotteryBetStatus = (typeof LOTTERY_BET_STATUSES)[number];

/** 给人看的状态档 = 注单状态 + 从「VOIDED」里分出来的冲正。顺序即玩家页 / 后台筛选下拉的顺序。 */
export const LOTTERY_BET_VIEW_KEYS = [...LOTTERY_BET_STATUSES, 'REVERSED'] as const;
export type LotteryBetViewKey = (typeof LOTTERY_BET_VIEW_KEYS)[number];

export const LOTTERY_BET_STATUS_LABEL: Readonly<Record<LotteryBetViewKey, string>> = {
  PENDING: '待开奖',
  WON: '已中奖',
  LOST: '未中奖',
  DRAWN: '和局退款',
  CANCELED: '已撤单',
  VOIDED: '期次作废退款',
  REVERSED: '整期冲正 · 已撤销',
};

/** 认不出来时的兜底词(与 `supportDataShape.UNKNOWN_STATUS` 逐字相同)。 */
export const LOTTERY_BET_UNKNOWN_LABEL = '状态未知';

function isBetStatus(s: string): s is LotteryBetStatus {
  return (LOTTERY_BET_STATUSES as readonly string[]).includes(s);
}

/**
 * 注单状态 + 所属期次状态 → 给人看的档。认不出注单状态 = `null`。
 * **期次状态必须传**(取不到就传 `null`)—— 做成可选参数的话,忘了传的调用方会把冲正说成作废退款,且零报错。
 */
export function lotteryBetViewKey(betStatus: string, drawStatus: string | null | undefined): LotteryBetViewKey | null {
  if (!isBetStatus(betStatus)) return null;
  if (betStatus === 'VOIDED' && drawStatus === 'REVERSED') return 'REVERSED';
  return betStatus;
}

export function lotteryBetStatusLabel(betStatus: string, drawStatus: string | null | undefined): string {
  const key = lotteryBetViewKey(betStatus, drawStatus);
  return key ? LOTTERY_BET_STATUS_LABEL[key] : LOTTERY_BET_UNKNOWN_LABEL;
}

export function isLotteryBetViewKey(s: string): s is LotteryBetViewKey {
  return (LOTTERY_BET_VIEW_KEYS as readonly string[]).includes(s);
}

/**
 * 按「给人看的档」筛注单时落库要满足什么。`drawReversed`:`true` = 期次必须是冲正态 ·
 * `false` = 期次必须**不是**冲正态 · `null` = 不看期次。服务层各自翻成自己的 where(纯层不产 Prisma 对象)。
 */
export function lotteryBetViewWhere(key: LotteryBetViewKey): { status: LotteryBetStatus; drawReversed: boolean | null } {
  if (key === 'REVERSED') return { status: 'VOIDED', drawReversed: true };
  if (key === 'VOIDED') return { status: 'VOIDED', drawReversed: false };
  return { status: key, drawReversed: null };
}

/**
 * **这注现在能不能撤** —— 撤单接口(`lottery.cancelBet`)与玩家接口的 `canCancel` 按钮都调它。
 * 三条同时满足:注单待开奖 · 期次投注中 · 还没到截止时间。
 *
 * 原来按钮只看前两条:截止时间过了、封盘任务还没来的那一小段里,按钮在、点了被服务端拒。
 * `now` 由调用方传(一次请求一个此刻),截止时刻当下即视为已截止(与服务端原来的 `closeAt <= now` 拒绝同口径)。
 */
export function canCancelLotteryBet(
  a: { betStatus: string; drawStatus: string | null | undefined; closeAt: Date | string | null | undefined },
  now: Date,
): boolean {
  if (a.betStatus !== 'PENDING' || a.drawStatus !== 'OPEN' || !a.closeAt) return false;
  return new Date(a.closeAt).getTime() > now.getTime();
}
