/**
 * 六合彩期次「这一刻能做什么」的**唯一一张表**(纯层:无 IO、无 `server-only`,可直接喂数据跑)。
 *
 * ── 为什么要有这一层(2026-09-11 战役「六合彩修复」T02,PRD 2026-09-11-lottery-fixes §3.2.6)──
 * 「哪个状态能干什么」此前散在四处各写一遍:期次管理页的按钮、开奖管理页的按钮、
 * `lottery.ts` 每个入口自己的 if、`cronDegraded.ts` 里那句告诉运营「去录号或作废」的补救文案。
 * 四份各自都对不出错,错在**它们会各自漂移** —— 2026-09-11 盘点撞到的正是这个形态:
 * 服务状况页教运营「去后台录号**或作废**」,而封盘之后作废按钮根本不存在,那句话指着一个不存在的出口。
 *
 * 所以三个消费方都读这一张表:两页按钮 · 服务层每个动作入口的前置判断 · 降级文案。
 *
 * ── 这里为什么还放文案模板 ──
 * 作废 / 冲正发给玩家的站内信正文是**按金额分档**的(净额为 0 那一档不许说「本金已退回」——
 * 那一次并没有钱动)。判定钱数与措辞的函数长在带 `server-only` 的 `lottery.ts` 里就等于零单测
 * (`.claude/rules/change-discipline.md` ②ᶜ),所以与动作表一起收在这个纯文件里。
 */
import { fromMinorUnits } from './money';

/** 期次状态(与 `prisma` 的 `LotteryDrawStatus` 逐字一致;这里不 import 生成物,纯层不依赖 client)。 */
export type DrawStatus =
  | 'DRAFT' | 'SCHEDULED' | 'OPEN' | 'CLOSED' | 'ENTERED' | 'SETTLING' | 'SETTLED' | 'VOIDED' | 'REVERSED';

/** 动作名与后台接口 `POST /api/admin/lottery/draws/[id]` 的 `action` 枚举逐字一致(接线靠这个)。 */
export type DrawAction =
  | 'setOdds' | 'publish' | 'close' | 'reschedule'
  | 'void' | 'voidRequest' | 'voidWithdraw' | 'voidReject' | 'voidConfirm'
  | 'enter' | 'review' | 'reject';

export type LotteryPermission = 'lottery.manage' | 'lottery.enter' | 'lottery.review';

export interface DrawActionSpec {
  action: DrawAction;
  /** 干这件事要哪把钥匙。 */
  permission: LotteryPermission;
  /**
   * 要不要「另一个人」:
   * `none` = 一个人就能做;`notRequester` = 不能是作废申请的发起人;`notEnterer` = 不能是录入人(既有的四眼原则)。
   */
  secondPerson: 'none' | 'notRequester' | 'notEnterer';
  /**
   * 这条动作把玩家冻着的钱**引向**哪里:
   * `refund` = 退回本金(作废这条路)· `payout` = 按开奖结果派彩(结算那条路)· `null` = 只推进流程,钱不动。
   * ⚠️ `voidRequest` 标 `refund` 是有意的:它本身不动钱,但它是那条路的入口 ——
   * 「这个状态有没有出口」判的就是**够不够得着**,不是「这一步就把钱放出来」。
   */
  unlocks: 'refund' | 'payout' | null;
  /** 运营在哪一页做这件事(降级文案要说得出入口的名字,不指方位)。 */
  page: '期次管理' | '开奖管理';
  /** 人话名字,按钮与文案共用一份。 */
  label: string;
}

export interface DrawActionCtx {
  /** 本期有没有一个待确认的作废申请(T15 起 = 有一张未结的 `lottery.void` 审批单)。 */
  voidPending: boolean;
}

const SPECS: Record<DrawAction, Omit<DrawActionSpec, 'action'>> = {
  setOdds: { permission: 'lottery.manage', secondPerson: 'none', unlocks: null, page: '期次管理', label: '改本期赔率' },
  publish: { permission: 'lottery.manage', secondPerson: 'none', unlocks: null, page: '期次管理', label: '确认赔率并开盘' },
  close: { permission: 'lottery.manage', secondPerson: 'none', unlocks: null, page: '期次管理', label: '立即封盘' },
  // 改排期(官方延期 / 排错)。每个状态能改哪几项在 `lotteryRescheduleSpec.rescheduleFields`(PRD 2026-09-24 §3.1)。
  // 已封盘期给新截止时间 = 重开投注,钱不动(玩家之后的下注 / 撤单走各自的既有路径),所以 unlocks 为 null。
  reschedule: { permission: 'lottery.manage', secondPerson: 'none', unlocks: null, page: '期次管理', label: '修改期次' },
  void: { permission: 'lottery.manage', secondPerson: 'none', unlocks: 'refund', page: '期次管理', label: '作废' },
  voidRequest: { permission: 'lottery.manage', secondPerson: 'none', unlocks: 'refund', page: '期次管理', label: '申请作废' },
  // ⚠️ 撤回是 `notRequester` 的**反面**:只有发起人本人撤得回自己那条申请。
  // 表里不为它单开一个取值 —— 只此一处,加一个取值会让另外两处判定各多一个分支;
  // 服务层那一处显式判「撤回人 = 发起人」,页面按钮也照此判。
  voidWithdraw: { permission: 'lottery.manage', secondPerson: 'notRequester', unlocks: null, page: '期次管理', label: '撤回作废申请' },
  // 勘误(2026-09-20,T15):驳回从 `none` 改成 `notRequester` —— 并入审批引擎之后,
  // 提交人**不能再驳回自己的申请**(引擎的驳回排除提交人),他要收回申请只能用「撤回」(PO 按 D-326 Q5 定)。
  voidReject: { permission: 'lottery.review', secondPerson: 'notRequester', unlocks: null, page: '开奖管理', label: '驳回作废申请' },
  voidConfirm: { permission: 'lottery.review', secondPerson: 'notRequester', unlocks: 'refund', page: '开奖管理', label: '确认作废' },
  enter: { permission: 'lottery.enter', secondPerson: 'none', unlocks: null, page: '开奖管理', label: '录入开奖号码' },
  review: { permission: 'lottery.review', secondPerson: 'notEnterer', unlocks: 'payout', page: '开奖管理', label: '审核通过' },
  reject: { permission: 'lottery.review', secondPerson: 'none', unlocks: null, page: '开奖管理', label: '驳回号码(退回重录)' },
};

/**
 * 「本期有没有一个**待确认**的作废申请」—— 三个消费方共用这一份判定,别各判各的。
 *
 * 入参是「有没有一张未结的申请」(T15 起是未结的 `lottery.void` 审批单的 id;此前是期次表上的
 * `voidRequestedBy` 那一列)。**光看有没有申请是不够的**:期次可能已经走到「已作废」,而那张单
 * 在极短的窗口里还是 `EXECUTING`。只判申请的话,作废完的行会一直标着「作废待确认」。
 */
export function isVoidPending(status: DrawStatus, pendingRequestRef: string | null | undefined): boolean {
  return !!pendingRequestRef && (status === 'CLOSED' || status === 'ENTERED');
}

/** 这一刻允许的动作(按状态 + 有没有待确认作废申请)。 */
export function drawActions(status: DrawStatus, ctx: DrawActionCtx): DrawActionSpec[] {
  const out: DrawAction[] = [];
  const pending = ctx.voidPending;
  switch (status) {
    case 'DRAFT':
    case 'SCHEDULED':
      out.push('setOdds', 'publish', 'reschedule', 'void');
      break;
    case 'OPEN':
      out.push('setOdds', 'close', 'reschedule', 'void');
      break;
    case 'CLOSED':
      // 录号照常(申请挂着也能录 —— 万一官方最后开了奖,驳回申请就能继续走结算)。
      out.push('enter');
      // 改期(官方延期)只在**没挂作废申请**时给:一边申请作废一边改期,两个意图互相矛盾(PRD 2026-09-24 §3.1)。
      if (pending) out.push('voidWithdraw', 'voidReject', 'voidConfirm');
      else out.push('reschedule', 'voidRequest');
      break;
    case 'ENTERED':
      // **挂起期间不许审核通过**:一边申请作废一边结算,两个动作的意图互相矛盾(PRD §3.2.3)。
      // 驳回号码照常 —— 它只是把号码退回重录,不动钱。
      out.push('reject');
      if (pending) out.push('voidWithdraw', 'voidReject', 'voidConfirm');
      else out.push('review', 'voidRequest');
      break;
    // SETTLING:结算中,由 `lottery-tick` 续跑自动完成,不等人动手。
    // SETTLED:已开奖,无可做操作(整期冲正入口已下线,2026-09-22)。
    // VOIDED / REVERSED:终态。
    case 'SETTLING':
    case 'SETTLED':
    case 'VOIDED':
    case 'REVERSED':
      break;
  }
  return out.map((action) => ({ action, ...SPECS[action] }));
}

/** 这一刻能不能做这件事。 */
export function canDrawAction(status: DrawStatus, action: DrawAction, ctx: DrawActionCtx): boolean {
  return drawActions(status, ctx).some((a) => a.action === action);
}

/**
 * 不能做的时候,给一句**说得出原因**的人话(服务层拿它抛 `LotteryError`,按钮拿它当 tooltip)。
 * 能做的时候返回 null。
 */
export function explainDrawAction(status: DrawStatus, action: DrawAction, ctx: DrawActionCtx): string | null {
  if (canDrawAction(status, action, ctx)) return null;
  const st = STATUS_LABEL[status] ?? status;
  if (action === 'review' && status === 'ENTERED' && ctx.voidPending) {
    return '本期有待确认的作废申请,审核已暂停 —— 请先由审核人确认或驳回该申请';
  }
  if ((action === 'voidWithdraw' || action === 'voidReject' || action === 'voidConfirm') && !ctx.voidPending) {
    return '本期没有待确认的作废申请';
  }
  if (action === 'voidRequest' && ctx.voidPending) return '本期已有一个待确认的作废申请';
  if (action === 'reschedule' && status === 'CLOSED' && ctx.voidPending) {
    return '本期有待确认的作废申请,不能修改期次 —— 请先撤回或驳回该申请';
  }
  if (action === 'voidRequest') return `期次当前是「${st}」,只有已封盘(待录入)与已录号(待审核)的期次才能申请作废`;
  if (action === 'void') return `期次当前是「${st}」,只有草稿 / 待开盘 / 投注中的期次可以直接作废(已封盘 / 已录号请走「申请作废」)`;
  return `期次当前是「${st}」,此时不能${SPECS[action].label}`;
}

/** 状态的人话名(与后台状态标签同一套文案,页面从这里取,别再抄一份)。 */
export const STATUS_LABEL: Record<DrawStatus, string> = {
  DRAFT: '草稿·待确认赔率', SCHEDULED: '待开盘(排队)', OPEN: '投注中', CLOSED: '待录入',
  ENTERED: '待审核', SETTLING: '结算中', SETTLED: '已开奖', VOIDED: '已作废', REVERSED: '已冲正',
};

/**
 * **等人动手**才能往前走的未结算状态。
 * `SETTLING` 不在里面:它由 `lottery-tick` 续跑自动完成(崩溃恢复标记),不需要人。
 */
export const AWAITING_HUMAN: DrawStatus[] = ['DRAFT', 'SCHEDULED', 'OPEN', 'CLOSED', 'ENTERED'];

/**
 * 这个状态下,把玩家冻着的钱**退回去**的那条路(可能是空的 —— 守卫盯的就是它不许为空)。
 *
 * ⚠️ 判「有没有出口」**只认退款,不认派彩**:派彩要外部开奖结果,官方延期 / 取消时那条路
 * 根本走不通 —— 而那正是本单的起因(封盘 28 天、$40 冻着,后台没有任何按钮)。
 */
export function refundExits(status: DrawStatus, ctx: DrawActionCtx): DrawActionSpec[] {
  return drawActions(status, ctx).filter((a) => a.unlocks === 'refund');
}

/**
 * 「封盘超过 2 小时还没录开奖号」这条降级的**补救动作文案**,从上面那张表算出来。
 * 写死一句话的代价已经付过一次:删了作废按钮,那句话还在教运营去作废。
 */
export function staleClosedRemedy(): string {
  const exits = drawActions('CLOSED', { voidPending: false });
  const enter = exits.find((a) => a.action === 'enter');
  const refund = exits.find((a) => a.unlocks === 'refund');
  const parts: string[] = [];
  if (enter) parts.push(`到「${enter.page}」${enter.label}`);
  if (refund) parts.push(refundRemedyPart(refund));
  return parts.join(',或');
}

/** 退款那条出口的半句话 —— 两条降级(封盘待录 / 已录号待审)共用,别各写一份。 */
function refundRemedyPart(refund: DrawActionSpec): string {
  const second = refund.action === 'voidRequest' ? '(需另一名审核人确认)' : '';
  return `到「${refund.page}」${refund.label}${second}`;
}

/**
 * 「录完开奖号超过 2 小时还没审核通过」这条降级的补救动作文案(T04,2026-09-13),同样从表里算。
 *
 * **与 `staleClosedRemedy` 分开写,不合并**:两态能做的事不同 —— 待录入要的是「录号」,
 * 待审核要的是「审核」。合成一句的话,运营会拿着录号的指引去一期已经录过号的期次上找按钮。
 * 「不能是录号人本人」由表里 `review` 的 `secondPerson` 推出来,不在这里写死。
 */
export function staleEnteredRemedy(): string {
  const exits = drawActions('ENTERED', { voidPending: false });
  const review = exits.find((a) => a.action === 'review');
  const refund = exits.find((a) => a.unlocks === 'refund');
  const parts: string[] = [];
  if (review) {
    const second = review.secondPerson === 'notEnterer' ? '(不能是录号人本人)' : '';
    parts.push(`到「${review.page}」${review.label}${second}`);
  }
  if (refund) parts.push(refundRemedyPart(refund));
  return parts.join(',或');
}

/**
 * 「开奖审核所需人数」按现在的人手凑不凑得齐(T04)。凑得齐返回 null,凑不齐返回一句给运营的提示。
 *
 * 口径:`reviewerHolders` = 本租户持有审核权限的启用账号数。录号人不能审核自己录的那一期
 * (表里 `review` 是 `notEnterer`),所以**按最坏情况**(录号的人自己也有审核权)一期最多 N − 1 人能审。
 * 分两档说,不把话说过头:
 *   · 配的人数比有审核权的总人数还多 → 不管谁录号,每一期都凑不齐;
 *   · 恰好等于总人数 → 只有「录号的人自己也有审核权」时才凑不齐。
 *
 * **只提示不拦**(派单 T04 定):人手可能马上就补上;拦住保存会让运营连同一页的别的设置都存不了。
 * 期次建出来时就把当时的人数快照进去了(`createDraw`),所以这里说「只影响之后新建的期次」。
 */
export function reviewersShortfall(required: number, reviewerHolders: number): string | null {
  const excludesEnterer = SPECS.review.secondPerson === 'notEnterer';
  const worstCase = Math.max(0, reviewerHolders - (excludesEnterer ? 1 : 0));
  if (required <= worstCase) return null;
  const who = reviewerHolders === 0
    ? '本站目前没有任何启用中的操作员有「开奖审核」权限'
    : `本站有「开奖审核」权限的启用中操作员共 ${reviewerHolders} 人`;
  const consequence = required > reviewerHolders
    ? `按现在配的 ${required} 人,每一期都会卡在「待审核」`
    : `而录号人不能审核自己录的期次 —— 录号的人自己也有审核权时,那一期最多只有 ${worstCase} 人能审,按现在配的 ${required} 人就会卡在「待审核」`;
  return `设置已保存,但审核人数可能凑不齐:${who},${consequence},玩家的投注款会一直冻着。`
    + '请给更多操作员分配「开奖审核」权限,或调低人数(只影响之后新建的期次)。';
}

/**
 * 整期冲正时「场馆归属没查到」的那一句提示(T04)。0 次返回 null —— 每次都说一句的话,真有事的那次没人看。
 * 冲正是运营在后台手动点的,不走定时任务,所以这件事说在冲正结果里,不进服务状况页。
 */
export function reverseVenueNote(venueResolveErrors: number): string | null {
  if (venueResolveErrors <= 0) return null;
  return `注意:冲正时有 ${venueResolveErrors} 个玩法的场馆归属没查到(查库失败),这部分 VIP 经验按 100% 系数回退 —— `
    + '对应场馆配的系数不是 100% 时,参与本期的玩家经验会被多退或少退,请核对他们的 VIP 经验。';
}

// ── 玩家站内信文案(作废 / 整期冲正)────────────────────────────────────────
// 两者走同一个发送函数、同一个发件人名,模板收在这里一处。金额一律走 `money.ts`,与中奖信同一写法。

/** 玩家端那个查注单的弹层就叫「我的投注」(`LotteryPlay.tsx`);后台菜单名「六合彩注单」玩家看不到。 */
export const PLAYER_BETS_ENTRY = '六合彩页的「我的投注」';

export const VOID_SENDER = '六合彩作废';
export const REVERSE_SENDER = '六合彩冲正';

/** 作废:每个被退款的玩家一条。原因是运营写的原文,原样发出(PO 定 Q-A1 = B)。 */
export function voidPlayerNotice(args: { issue: string; reason: string; refundCents: bigint; currency: string }) {
  return {
    title: `${args.issue} 期已作废 · 投注本金已退回`,
    body: `第 ${args.issue} 期已作废,原因:${args.reason}。您在本期的投注本金 $${fromMinorUnits(args.refundCents, args.currency)} 已全额退回,详情见${PLAYER_BETS_ENTRY}。`,
  };
}

/**
 * 整期冲正的玩家通知文案(纯函数)。**入口(`reverseSettledDraw`)已于 2026-09-22 随
 * 「六合彩冲正」功能下线**,这个函数保留是因为它仍被现有单测直接验证(未在本轮改动范围内);
 * 没有生产调用点,新代码不要再接它。
 *
 * **按金额出文案,不按「赢家 / 输家」分** —— 同一个人可能中奖、未中、和局的注都有(审核 R-5)。
 *
 * ⚠️ `netCents` = **本金合计 − 派彩合计**,也就是**账本原来记给玩家的那个数**。
 * 方向很容易想反:冲正是**撤销这一期**,所以原来赢了钱的人余额**减少**、原来输了的人本金**退回**、
 * 只押和局的人不动。2026-09-12 第一版就把它写成了「派彩 − 本金」,单测与实现按同一个错误理解写、
 * 40 条守卫全绿,是 E2E 拿真实账本数字对照才照出来的(change-discipline「守卫与被验对象同源」)。
 */
export function reversePlayerNotice(args: {
  issue: string; betCents: bigint; payoutCents: bigint; netCents: bigint; currency: string;
}) {
  const { issue, betCents, payoutCents, netCents, currency } = args;
  const usd = (v: bigint) => `$${fromMinorUnits(v < 0n ? -v : v, currency)}`;
  // 净额为 0:**这一次并没有钱动**(比如只押了和局,结算时本金就已经退回来了)。
  // 这一档绝不能写「本金已退回」——那句话会让玩家以为刚刚有一笔钱进账。
  // ⚠️ 这一句**不许再说一遍「已整期冲正」** —— `body` 开头已经说过了(2026-09-12 包 A 验收 F-4:
  // 实际发出去的正文是「…第 X 期已整期冲正(开奖结果有误)…均已撤销,本期已整期冲正,您的余额…」)。
  const tail = netCents === 0n
    ? '您的余额不受影响。'
    : netCents > 0n
      ? `余额增加 ${usd(netCents)}。`
      : `余额减少 ${usd(netCents)}。如余额变为负数,之后的充值会先抵扣。`;
  return {
    title: `${issue} 期已整期冲正`,
    body: `第 ${issue} 期已整期冲正(开奖结果有误)。本期您的投注 ${usd(betCents)}、派彩 ${usd(payoutCents)}(含和局退回的本金)均已撤销,${tail}详情见${PLAYER_BETS_ENTRY}。`,
  };
}

/** 作废原因:去空白后非空、≤200 字。返回规范化后的原文;不合格返回 null。 */
export const VOID_REASON_MAX = 200;
export function normalizeVoidReason(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > VOID_REASON_MAX) return null;
  return s;
}
