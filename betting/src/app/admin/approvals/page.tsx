import { pageGuard } from '@/lib/adminSession';
import { APPROVAL_ACTIONS, ALWAYS_ON_ACTION_KEYS } from '@/lib/approvalSpec';
import { ApprovalsClient } from './ApprovalsClient';

// 审批待办。**只属于租户后台** —— 平台不参与租户的审批(2026-08-02 用户拍板)。
// 不挂权限键:任何租户操作员都该看得到「有什么等我处理」,具体能不能批由客户端与接口复检。
export default async function ApprovalsPage() {
  await pageGuard(undefined, { side: 'tenant' });
  // 页头「支持哪几类」从注册表来(2026-09-18 T03):手写的那句停在四类,而注册表是六类。
  // 固定开启的那几类(不读总开关、始终要第二人批)同样从注册表来(T41):空态说明「总开关关着 ≠ 全部直接执行」。
  const alwaysOnLabels = APPROVAL_ACTIONS.filter((a) => (ALWAYS_ON_ACTION_KEYS as readonly string[]).includes(a.key)).map((a) => a.label);
  return <ApprovalsClient actionLabels={APPROVAL_ACTIONS.map((a) => a.label)} alwaysOnLabels={alwaysOnLabels} />;
}
