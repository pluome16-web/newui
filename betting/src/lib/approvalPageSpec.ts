// 审批页的两条纯口径 —— **零依赖叶子模块**(什么都不引,服务端与客户端组件都能直接 import)。
//
// 战役「风控与审计整改」TW5(2026-09-21,PO 裁定 D-391)。两件事放在同一个文件,是因为它们都是
// 「审批页上『看到什么、填成什么』」的口径,而且都必须**只有一份**:
//
// ── ① 「待我审」的筛选条件(`inboxWhereOf`)──────────────────────────────────
// 列表页签(`listApprovals` 的 inbox)调它;侧栏角标 / 顶栏「待我审批」/ 租户首页「待你处理」(`pendingCountFor`)
// 调的是在它基础上再收窄的 `actionableInboxWhereOf`。两处各写一份的形态是「角标说 2、页签里只有 1 条」。
// 页签口径(`inboxWhereOf`):本租户 · 在途(待审 + 执行中)· 我批得了的那几类 · **不是我自己提交的**。
//  · 自己提交的单不在「待我审」里(只在「我提交的」与「历史」里);
//  · 批准接口对「批准自己提交的单」的拒绝仍在(`approvalGate` 闸①),这里只是列表不再列它;
//  · 我批过、还在等别人的单仍在列表里(灰态「您已批准过」),执行中的单也在(灰态,批不了)。
// 角标口径(`actionableInboxWhereOf`)= 页签口径**再收窄**两步:只要待审、且我没批过 —— 也就是「我真能动手批的」。
//  角标只数这些,否则「我批不了的单」也挂着数字,待办角标变成噪音。
//  **不变量:角标数 = 该操作员「待我审」页签里 `canApprove === true` 的行数**(页签总条数 ≥ 角标);
//  收窄那一步长在这里、只多加那两个条件,`pendingCountFor` 不许另写第二份。
//
// ── ② 打开审批闸总开关时给「需要几人批准」补默认人数(`defaultsOnGateToggle`)────────
// 闸关着时,接口回给页面的是**生效值**(总开关关着 = 各类 0),于是运营只把开关拨到「开」、不逐类改数就保存,
// 存进去的就是「闸开着、各类都是 0 人」—— 闸形同虚设,页面只亮警示不阻止。
// 补的只是**表单里的值**(运营看得见、可以再改回 0);保存仍走原接口与原判定,服务端不偷偷把 0 改成 1
// (那会让「这一类不需要审批」这个显式选择无法表达)。「固定开启」的几类不受影响(它们不读总开关,下限本来就是 1)。

/** 「待我审」的筛选条件(Prisma `ApprovalRequestWhereInput` 的一个子集,结构上可直接赋给它)。 */
export interface InboxWhere {
  tenantId: string;
  status: { in: ('PENDING' | 'EXECUTING')[] };
  actionKey: { in: string[] };
  NOT: { requestedBy: string };
}

/** 「待我审」页签的条件(角标的条件由它收窄而来)。`allowedActionKeys` = 这个操作员批得了的动作(`approvableActionKeys` 的结果)。 */
export function inboxWhereOf(tenantId: string, operatorId: string, allowedActionKeys: readonly string[]): InboxWhere {
  return {
    tenantId,
    status: { in: ['PENDING', 'EXECUTING'] },
    actionKey: { in: [...allowedActionKeys] },
    NOT: { requestedBy: operatorId },
  };
}

/** 角标的筛选条件(Prisma `ApprovalRequestWhereInput` 的一个子集):页签条件 + 只要待审 + 我没批过。 */
export interface ActionableInboxWhere extends Omit<InboxWhere, 'status' | 'NOT'> {
  status: 'PENDING';
  NOT: [{ requestedBy: string }, { approvedBy: { has: string } }];
}

/**
 * 「我真能动手批的」= 页签条件(`inboxWhereOf`)再收窄:status 只要 PENDING(不含执行中)、且我没批过。
 * 侧栏角标 / 顶栏「待我审批」/ 租户首页「待你处理」(`pendingCountFor`)只调它。
 */
export function actionableInboxWhereOf(tenantId: string, operatorId: string, allowedActionKeys: readonly string[]): ActionableInboxWhere {
  const inbox = inboxWhereOf(tenantId, operatorId, allowedActionKeys);
  return { ...inbox, status: 'PENDING', NOT: [inbox.NOT, { approvedBy: { has: operatorId } }] };
}

/**
 * 默认的「需要几人批准」。**必须等于 `approvalSpec.DEFAULT_REQUIRED_APPROVERS`**
 * (那个文件带 `node:crypto`,客户端引不进来,所以这里落一份;`test/approvalPageSpec.test.ts` 钉着两处相等)。
 */
export const GATE_DEFAULT_REQUIRED = 1;

export interface GateActionView {
  key: string;
  /** 固定开启:不读总开关、下限 1,不参与补默认。 */
  alwaysOn: boolean;
}

/**
 * 总开关被拨动的那一刻,表单里的人数该怎么变。
 *
 * 只在「**关 → 开**」补:把非固定开启、且当前值为 0 的类别补成 `GATE_DEFAULT_REQUIRED`;
 * 已经是 1 或更大的不动;固定开启的不动;开 → 关不补;没变(开 → 开、关 → 关)不补。
 * 返回新的人数表与补了几类(`filled`,0 = 一类都没补,页面据此决定要不要说明)。
 * **只在拨动那一刻调一次** —— 运营随后把某类显式改回 0,保存时值保持 0,不会被反复补回。
 */
export function defaultsOnGateToggle(input: {
  wasEnabled: boolean;
  nowEnabled: boolean;
  required: Record<string, number>;
  actions: readonly GateActionView[];
}): { required: Record<string, number>; filled: number } {
  const { wasEnabled, nowEnabled, required, actions } = input;
  if (wasEnabled || !nowEnabled) return { required, filled: 0 };
  const next = { ...required };
  let filled = 0;
  for (const a of actions) {
    if (a.alwaysOn) continue;
    if (next[a.key] === 0) {
      next[a.key] = GATE_DEFAULT_REQUIRED;
      filled += 1;
    }
  }
  return { required: filled > 0 ? next : required, filled };
}
