import { APPROVAL_EXPIRY_MS, MIN_APPROVERS_TO_ENABLE } from './approvalSpec';
import { isApplicationInFlight, type PromoApplicationStatusKey } from './promoApplicationStates';

/**
 * 活动发放申请 · 纯判据层(批 3,PRD `docs/prd/2026-09-18-promo-p0-coverage.md` §3.3C)
 *
 * **无 IO** —— 判据要能喂真实时刻跑一遍,而不是 grep 源码(纪律 ②ˣ)。
 * 这一层回答四个问题:
 *   ① 这条活动的钱要不要人点过才发?② 玩家能不能自己发起申请?
 *   ③ 一张在途的单子**此刻**还算不算在途?④ 这个租户配得成「要审核」吗?
 *
 * **方向一律是收紧**:要审核而查不到已批准的单 = 不发。
 */

/** 规则里有没有声明「发放前须人工审核」。**有这个块就是要审核**,块是空的也算。 */
export function requiresReview(spec: { review?: { selfApply?: boolean } } | null | undefined): boolean {
  return !!spec?.review;
}

/**
 * 玩家能不能自己在活动页点「申请」(= 申请制,参与方式第三态)。
 *
 * ⚠️ **不许写成 `!!spec?.review?.selfApply` 之外的形状**:`review` 存在而 `selfApply`
 * 不为 true 时,这条活动是**系统发起**的(周期结算算出名单)—— 玩家页上不该出现申请按钮,
 * 出现了就是一颗点下去必然被拒的按钮。
 */
export function allowsSelfApply(spec: { review?: { selfApply?: boolean } } | null | undefined): boolean {
  return spec?.review?.selfApply === true;
}

/**
 * 待审多久作废。**沿用审批闸那一份,不另起一个常量**(PRD §3.3C:「沿用审批闸的 7 天
 * 惰性判定,不加 cron」)。各写一个数的形态是「申请 7 天作废、而它派生出的审批请求 5 天过期」,
 * 两边都对不上,运营只看到「这笔怎么没了」。
 */
export const APPLICATION_EXPIRY_MS = APPROVAL_EXPIRY_MS;

/**
 * 一张在途的单子**在读取这一刻**是否已经不算在途了。返回 null = 仍在途。
 *
 * **惰性判定,不加 cron**(既有决策,`approvalSpec.APPROVAL_EXPIRY_MS` 的注释原文:
 * 「定时任务是『人必须记得部署的一步』,漏了的形态一律静默;惰性判定天然漏不掉」)。
 *
 * ⚠️ **超时 = 作废,不是顺延、不是自动放行**(PO 2026-09-18 选 H)。顺延会让「这一期的钱」
 * 出现在另一期的名单里,对账说不清;自动放行等于审核形同虚设。
 */
export function applicationStaleVerdict(
  row: { status: string; createdAt: Date },
  now: Date,
): { status: 'EXPIRED'; failReason: string } | null {
  // **只判 PENDING**:已经点了「批准发放」的单(SUBMITTED)由审批闸自己那套过期判定接管,
  // 两边各判一次的形态是同一笔被两个口径同时落终态,而它们写的原因不一样。
  if (row.status !== 'PENDING') return null;
  if (now.getTime() - row.createdAt.getTime() <= APPLICATION_EXPIRY_MS) return null;
  return { status: 'EXPIRED', failReason: '超过 7 天无人审核,已作废(不顺延、不自动发放)' };
}

/**
 * 防锁死:本租户配得成「要审核」吗?
 *
 * ⚠️ **阈值是 2,不是 0**(PRD §3.3C 明写):闸①禁自批,所以只有 1 名审核人的租户
 * **同样批不动** —— 他提交的没人能批。照抄审批闸的 `MIN_APPROVERS_TO_ENABLE`,不另立一个数。
 *
 * **要在「运营按下保存 / 启用」那一刻拒绝**,不是等到发放时静默跳过 —— 后者没有任何信号
 * 回到人(2026-07-25 营销预算那次的原教训:「启用」成了一个保证零发放的动作)。
 */
export function canRequireReview(approverCount: number): { ok: boolean; reason?: string } {
  if (approverCount >= MIN_APPROVERS_TO_ENABLE) return { ok: true };
  return {
    ok: false,
    reason: `「发放前人工审核」需要本租户至少 ${MIN_APPROVERS_TO_ENABLE} 名持「审批待办」权限的在职操作员(当前 ${approverCount} 名)—— 审批闸不允许批准自己提交的申请,只有 1 个人时这些钱永远批不出去。请先在 操作员管理 里添加或授权`,
  };
}

/**
 * 玩家在活动页上能不能点「申请」。**给的是拒绝原因,不是一个布尔** ——
 * 按钮灰掉而不说为什么,玩家唯一能做的就是反复点(与「拒绝要说得出还差多少」同一条判据)。
 *
 * `inFlightStatus` = 他在这条活动这一期已有的那张单的状态(没有 = null)。
 */
export function selfApplyBlockReason(a: {
  allowsSelfApply: boolean;
  loggedIn: boolean;
  inFlightStatus: PromoApplicationStatusKey | null;
  amountCents: bigint;
}): string | null {
  if (!a.allowsSelfApply) return '这个活动不需要申请';
  if (!a.loggedIn) return '请先登录';
  if (a.inFlightStatus && isApplicationInFlight(a.inFlightStatus)) return '你这一期的申请正在审核中';
  if (a.inFlightStatus === 'APPROVED') return '这一期的奖励已经发给你了';
  // **算出来是 0 就不许申请** —— 让他提一张必然被拒的单,是把「条件不满足」翻译成
  // 「运营拒绝了你」,而后者会变成客诉。
  if (a.amountCents <= 0n) return '你这一期还没有可申请的金额';
  return null;
}

export { APPLY_CTA_TEXT, APPLY_CANCEL_CTA_TEXT } from './promoApplicationStates';

/**
 * 玩家卡片上那句说明。与 `OPT_IN_TERM_TEXT` 同一处理:玩家页与后台预览共用一句,
 * 各写一遍的形态是运营在后台看到的条款与玩家看到的不是同一句话。
 */
export const REVIEW_TERM_TEXT = '这个活动的奖励要经人工审核后才发放,审核通过前不会到账';
export const SELF_APPLY_TERM_TEXT = '需要你点「申请领取」,并经人工审核通过后才发放';
