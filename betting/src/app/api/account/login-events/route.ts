import { requireUserEvenIfSiteSuspended } from '@/lib/auth';
import { listLoginEvents } from '@/lib/loginAlert';
import { jsonOk, handleError } from '@/lib/api';

// 玩家自己的登录历史(异地/新设备提醒批,2026-08-06)。
//
// 与隔壁 `/api/account/sessions` 是两件事,别合并:
// 那个管的是**当前还在线的会话**(可下线),这个是**历史**(只读)。
// 界面上它们同在一个弹层里,数据源却必须分开 —— 会话行会过期消失,
// 而「上周有人从俄罗斯登录过」这条事实要留得住。
//
// **不给 IP**:玩家看国家 + 设备标签就够判断「是不是我」,
// 脱敏 IP 只在后台用户抽屉里给运营看(`withIp: true`)。
export async function GET() {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    // 双作用域由 listLoginEvents 内部保证(tenantId + userId),这里两个都给足
    const events = await listLoginEvents({
      tenantId: user.tenantId, userId: user.id, limit: 20, withIp: false,
    });
    return jsonOk({ events });
  } catch (e) {
    return handleError(e);
  }
}
