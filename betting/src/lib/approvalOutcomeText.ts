// 审批单「结果说明」那一格的**人话**:`ApprovalRequest.executedMeta`(执行器返回、整个落库的对象)→ 一句话。
//
// 纯层:无 IO、无 `server-only`、不引 prisma。服务端在拼审批列表行时调它(与「内容」那一格的 `action.summary` 同一处),
// 页面只渲染算好的这句话 —— **绝不把 `executedMeta` 原样 `JSON.stringify` 摆给人看**(走查 #45:已批准的放松管控单
// 显示成 `{"paths":["withdrawal.addressCooldownHours"],"cancelledApprovals":0}`)。
//
// ── 为什么按「动作键 + 形状」两样一起认 ─────────────────────────────────────────────
// `executedMeta` 的形状是**各动作的 `execute` 自己返回的**(`approvalActions.ts`),没有统一契约:
// `{ status }` 在提现放行、启用活动、人工入账里都出现,含义各不相同。所以先按动作键分派,再在动作内按字段认;
// 认不出来的(已下线动作留在历史单里 · 形状被改过 · 字段类型不对)一律回落成「已执行」 ——
// **回落是句人话,不是 JSON**。字段只按「类型对不对」取,不信任落库内容的形状(它是 jsonb,谁写的都可能)。
//
// ── 不写进结果说明的东西 ────────────────────────────────────────────────────────
// · 六合彩作废的「如果照常结算庄家盈亏」(`profitIfSettledCents` / `profitNote`)—— 那是给运营复盘的,进审计,不进这一格;
// · 文案不写 markdown 记号、不写方位词(`test/noMarkdownLiterals.test.ts` 扫字面量)。

import { weakenedPathLabel } from './controlRelaxSpec';
import { closeReasonEntryOf, isRegisteredCloseReason } from './reconExceptionSpec';

/** 回落句:认不出形状 / 没有可说的信息时显示它。 */
export const OUTCOME_FALLBACK = '已执行';

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : null);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []);

/** 放松管控单的路径名字:优先取**申请内容里存的那一项名字**(六合彩的名字带期号,路径里只有 drawId),没有再翻登记表。 */
function relaxLabels(paths: readonly string[], payload: unknown): string[] {
  const items = isRec(payload) && Array.isArray(payload.items) ? payload.items : [];
  const byPath = new Map<string, string>();
  for (const it of items) {
    if (isRec(it) && typeof it.path === 'string' && typeof it.label === 'string' && it.label !== '') byPath.set(it.path, it.label);
  }
  return paths.map((p) => byPath.get(p) ?? weakenedPathLabel(p));
}

/** 已入账 / 已完成一类状态词 → 人话;认不出的返回 null(由调用方回落,不把原词摆出来)。 */
function depositStatusText(status: unknown): string | null {
  const s = str(status)?.toLowerCase();
  if (s === 'credited') return '已入账';
  if (s === 'confirming') return '已记录,等待链上确认';
  if (s === 'skipped') return '已跳过,这笔无需入账';
  return null;
}

const OUTCOME: Readonly<Record<string, (m: Rec, payload: unknown) => string | null>> = {
  // `{ status }` 是提现单放行后的状态词(不同出款方式落点不同),说「已放行」就够了,不把状态词原样摆出来。
  'withdrawal.approve': (m) => (str(m.status) !== null ? '已放行' : null),

  'user.adjust': (m) => {
    if (m.duplicated === true) return '这笔调整此前已执行过,没有重复调整';
    const amt = str(m.adjusted);
    const cur = str(m.currency);
    return amt !== null ? `已调整余额 ${amt}${cur !== null ? ` ${cur}` : ''}` : null;
  },

  'deposit.manualCredit': (m) => {
    // 结算导入:`{ batchId, total, matched, unmatched, rejected, rejectedLines }`
    const total = count(m.total);
    if (total !== null) {
      const parts = [`共 ${total} 行`];
      const matched = count(m.matched);
      const unmatched = count(m.unmatched);
      const rejected = count(m.rejected);
      if (matched !== null) parts.push(`入账 ${matched} 行`);
      if (unmatched !== null && unmatched > 0) parts.push(`未匹配到订单 ${unmatched} 行`);
      if (rejected !== null && rejected > 0) parts.push(`被拒绝 ${rejected} 行`);
      return `已处理结算导入:${parts.join(',')}`;
    }
    // 确认到账 / 手工补记:`{ status, orderId }`
    return depositStatusText(m.status);
  },

  'promo.activate': (m) => {
    const version = count(m.version);
    const cleared = count(m.progressCleared);
    // `{ status, version, progressCleared }`:三样都认不出 = 不是这一类的形状,回落
    if (version === null && cleared === null && str(m.status) === null) return null;
    const parts = [version !== null ? `已启用,规则版本 ${version}` : '已启用'];
    if (cleared !== null && cleared > 0) parts.push(`${cleared} 位玩家的活动进度被清零`);
    return parts.join(',');
  },

  'control.relax': (m, payload) => {
    const paths = strList(m.paths);
    const voided = Array.isArray(m.voided) ? m.voided.length : 0;
    const cancelled = count(m.cancelledApprovals);
    // 没有 paths 也没有 voided:不是这一类的形状
    if (!Array.isArray(m.paths) && voided === 0) return null;
    const names = relaxLabels(paths, payload);
    const parts: string[] = [];
    if (names.length > 0) parts.push(`已生效:${names.join('、')}`);
    else if (voided > 0) parts.push('没有改动生效');
    else parts.push('已执行,没有需要改动的项');
    if (voided > 0) parts.push(`${voided} 项因期次已封盘作废`);
    if (cancelled !== null && cancelled > 0) parts.push(`同时撤销了 ${cancelled} 张在途申请`);
    return parts.join(';');
  },

  'lottery.void': (m) => {
    const issue = str(m.issue);
    const refunded = count(m.refunded);
    if (issue === null && refunded === null) return null;
    const parts = [issue !== null ? `已作废第 ${issue} 期` : '已作废本期'];
    if (refunded !== null) parts.push(`退回 ${refunded} 张注单的本金`);
    const notified = count(m.notified);
    if (notified !== null) parts.push(`已通知 ${notified} 位玩家`);
    const failed = count(m.notifyFailed);
    if (failed !== null && failed > 0) parts.push(`${failed} 位玩家通知失败`);
    return parts.join(',');
  },

  'promo.applicationApprove': (m) => {
    if (m.deduped === true) return '此前已发放过,没有重复发放';
    return m.granted === true ? '已发放' : null;
  },

  // `{ status, closeReason }`(`applyReviewedClose` 的返回值)—— 复核通过后差错单的落地状态与原因码。
  'recon.exceptionClose': (m) => {
    const status = str(m.status);
    const reasonCode = str(m.closeReason);
    if (status === null && reasonCode === null) return null;
    const label = reasonCode !== null && isRegisteredCloseReason(reasonCode) ? closeReasonEntryOf(reasonCode).label : null;
    if (status === 'CLOSED') return label !== null ? `已按「${label}」关闭差错单` : '已关闭差错单';
    return status !== null ? `差错单状态:${status}` : null;
  },

  // `{ status, orderId, closed, recovered, closeError? }`(`inflowClaimRun.executeInflowClaim` 的结果,T12a)。
  'recon.inflowClaim': (m) => {
    if (str(m.status) !== 'credited') return null;
    const order = str(m.orderId);
    const head = m.recovered === true ? '此前已入账给玩家,本次补关差错单' : '已入账给玩家';
    const ref = order !== null ? `(订单 ${order})` : '';
    if (m.closed === true) return `${head}${ref},差错单已按「已补入账」关闭`;
    return `${head}${ref},但差错单关单失败,请到差错单时间线查看原因后重试`;
  },

  // `{ status, externalRef, amountMinor, currency }`(`merchantWithdrawals.confirmRegistration` 的结果)。
  'recon.merchantWithdrawalRegister': (m) => {
    const ref = str(m.externalRef);
    if (str(m.status) !== 'CONFIRMED') return null;
    return ref !== null ? `登记已生效(出金单号 ${ref}),余额粗核判定时从差额里扣除` : '登记已生效,余额粗核判定时从差额里扣除';
  },
};

/**
 * 审批单结果说明。**没有落库内容(`executedMeta` 为 null / undefined)返回 null**(页面占位「—」);
 * 有内容一律返回一句话 —— 认不出的形状是 `OUTCOME_FALLBACK`,**任何情况下都不含 JSON 原文**。
 *
 * @param payload 申请内容(只有放松管控单用它取每一项的名字)。
 */
export function approvalOutcomeText(actionKey: string, executedMeta: unknown, payload?: unknown): string | null {
  if (executedMeta === null || executedMeta === undefined) return null;
  const render = Object.prototype.hasOwnProperty.call(OUTCOME, actionKey) ? OUTCOME[actionKey] : undefined;
  if (!render || !isRec(executedMeta)) return OUTCOME_FALLBACK;
  const text = render(executedMeta, payload);
  return text !== null && text !== '' ? text : OUTCOME_FALLBACK;
}
