import { adminScope } from '@/lib/adminScope';
import { operatorPermissions } from '@/lib/adminSession';
import { jsonOk } from '@/lib/api';
import { lotteryTodo } from '@/lib/lotteryTodo';
import { TENANT_MENUS, canSeeMenu } from '@/lib/permissions';

// 顶栏待办条 / 侧栏角标专用的轻量读口(2026-09-11 T05 · D-153 / D-168)。
//
// **口径 = 首页「待你处理」那两项的口径**:直接调 `lotteryTodo`,不在这里另写 where ——
// 顶栏与首页对不上,比少一处提示更糟(admin-design「待办条只取数、不算口径」)。
//
// **一个读口返回两项**(不拆成两个):两项来自同一次查询、必须是同一时刻的事实,
// 拆开就是两次往返 + 两个定时器,还会出现「顶栏这一项刷了、那一项没刷」。
//
// 权限按**菜单那两项**裁,两项各自一套(`canSeeMenu`,D-165)——
// 「待录号 / 待审核」三种六合彩权限任一(= 开奖管理页的准入),「无在售期」只给 `lottery.manage`
// (= 期次管理,建期在那一页)。**不在这里自己写「perm 或 anyPerms」**:判定只有 `canSeeMenu` 一份。
// 前端也按同一份菜单表判 `show`,两层说的是同一件事 —— 不该看的人既看不到那一项,也拿不到那个数。
const seeMenu = (path: string, permissions: string[]) => {
  const m = TENANT_MENUS.find((x) => x.path === path);
  return !!m && canSeeMenu(m, permissions);
};

export async function GET() {
  try {
    const { operator, tenantFilter } = await adminScope(undefined, { tenantOnly: true });
    const tenantId = tenantFilter.tenantId;
    if (!tenantId) return jsonOk({ pending: 0, noLive: 0, drafts: 0 });
    const perms = operatorPermissions(operator);
    const todo = await lotteryTodo(tenantId);
    const canBoard = seeMenu('/admin/lottery', perms);
    const canDraws = seeMenu('/admin/lottery-draws', perms);
    return jsonOk({
      pending: canBoard ? todo.pendingCount : 0,
      noLive: canDraws && todo.noLiveDraw ? 1 : 0,
      drafts: canDraws ? todo.draftCount : 0,
    });
  } catch {
    // 角标不该让任何页面 500 —— 无权限 / 平台侧访问 / 取不到,都当 0。
    return jsonOk({ pending: 0, noLive: 0, drafts: 0 });
  }
}
