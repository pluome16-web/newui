import type { PromoRuleStatus } from '@prisma/client';
import { DomainError } from './domainError';

// PromoRule 的**状态机**。四态,运营语言:草稿 / 生效中 / 已暂停 / 已结束。
//
// ── 2026-07-24:从六态砍到四态 ──────────────────────────────────────────────
// 删掉的两个都是**空转状态**,不是简化掉了功能:
//   · SHADOW(影子)—— 它的执行体(只算不发 + 对账报表)随双轨退役删除后,唯一剩下的
//     用途是"四眼审批的前置态";审批也删了,它就什么都不做了。留着只会让运营在后台
//     看到一个既不发钱、也说不清在干什么的状态。
//   · CANARY(灰度)—— 从未实现按 User.tags 命中的执行分支。放开它等于制造一个
//     "看起来生效、实际一分钱不发"的静默态,正是这套流程一路在防的东西。
//
// ── 唯一不可逆的一档:ENDED ─────────────────────────────────────────────────
// **规则只能置 ENDED,不可物理删除** —— 已发出的 RewardGrant 要能回溯规则名与内容指纹。
// 删了规则行,历史发放就变成一笔无主的钱。

/** 实装的转移。导出是为了让后台动作表能被断言对齐(`e2e-promo-operability`):
 *  状态机放开一档而 UI 忘了跟,是「能力存在但运营点不到」这一类缺陷的成因。 */
export const ALLOWED: ReadonlyArray<readonly [PromoRuleStatus, PromoRuleStatus]> = [
  ['DRAFT', 'ACTIVE'], // 配好即可上线(研发期决定:不走双人复核)
  ['DRAFT', 'ENDED'], // 废弃草稿
  ['ACTIVE', 'PAUSED'], ['PAUSED', 'ACTIVE'], // 暂停是止血落点(≤10s 全实例生效)
  ['PAUSED', 'DRAFT'], // **暂停后的逃生口**:要改配置就退回草稿改(PAUSED 本身不可编辑)
  ['ACTIVE', 'ENDED'], ['PAUSED', 'ENDED'],
];

export class PromoLifecycleError extends DomainError {}

export function canTransition(from: PromoRuleStatus, to: PromoRuleStatus): boolean {
  return ALLOWED.some(([f, t]) => f === from && t === to);
}

/** 转移闸。非法转移一律抛错 —— 静默忽略会让"点了没反应"变成运营的猜谜游戏。 */
export function assertTransition(from: PromoRuleStatus, to: PromoRuleStatus): void {
  if (canTransition(from, to)) return;
  throw new PromoLifecycleError(`非法状态转移:${from} → ${to}`);
}

/** 规则是否处于"可发真钱"的状态。 */
export function isLiveStatus(s: PromoRuleStatus): boolean {
  return s === 'ACTIVE';
}
