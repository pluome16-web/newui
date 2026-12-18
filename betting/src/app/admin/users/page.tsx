import { pageGuard, hasPermission } from '@/lib/adminSession';
import { loadAdjustLimits } from '@/lib/adjustLimits';
import { listAdminUsers } from '@/lib/adminUserList';
import { tenantFilterOf } from '@/lib/adminScope';
import { UsersManager } from './UsersManager';

export default async function UsersPage() {
  const op = await pageGuard('users.view', { tenantOnly: true });
  // 「调整余额」与「封禁」已拆成两个权限(2026-07-27):按钮按前者显隐。
  // 服务端算一次传下去 —— 客户端组件拿不到会话,自己判等于没判。
  // ⚠️ 这只是**体验**:接口层独立校验同一个权限,少了它才是漏洞(前端藏按钮不是护栏)。
  const canAdjust = hasPermission(op, 'users.adjust');
  // 打标签走 users.manage(标签影响圈人发钱)。同理只是体验:接口层独立校验 ——
  // 写死成 true 的话,只读运营会看见一个点了必然 403 的编辑框(界面承诺了做不到的事)。
  const canManage = hasPermission(op, 'users.manage');
  // 用户详情里「查看账变」按「查看交易」显隐(会员账变页的权限,PRD 2026-10-03 §3.1)。同理只是体验,接口层独立校验。
  const canViewLedger = hasPermission(op, 'transactions.view');
  // 单笔上限同时给两处用:提示文案、以及「大额需输入用户名确认」的门槛(门槛=上限的一半)。
  const { maxPerTxCents } = await loadAdjustLimits(op.tenantId!);
  // ── 首屏数据服务端直出(2026-08-27)────────────────────────────────────────
  // 此前这一页是「服务端出空壳 → 浏览器挂载 → useEffect 打 /api/admin/users → 才出内容」,
  // 也就是**两次串行往返**。现在第一屏跟着页面一起下来,客户端首次不再发请求;
  // 搜索 / 筛选 / 刷新仍然走接口(那是用户主动触发的,本来就该拿最新的)。
  // 读侧是**同一份实现**(`lib/adminUserList`),页面与接口都调它 ——
  // 抄两份的失败形态是「首屏」和「翻页后」口径不一样,而两处代码单看都对。
  const initial = await listAdminUsers({ tenantFilter: tenantFilterOf(op), operatorTenantId: op.tenantId });
  return (
    <UsersManager
      canAdjust={canAdjust} canManage={canManage} canViewLedger={canViewLedger}
      maxPerTxCents={maxPerTxCents.toString()}
      initialUsers={initial.users}
      // **总数要跟首屏一起下来**:不传的话翻页器第一屏显示「共 0 条」且只有一页,
      // 运营看不出后面还有人 —— 与改造前那个封顶 100 的翻页器是同一种误导。
      initialTotal={initial.total}
    />
  );
}
