import { adminScope } from '@/lib/adminScope';
import { jsonOk, handleError } from '@/lib/api';
import { settlementOverview } from '@/lib/cryptogameSettlement';

// 游戏方结算的**待办计数**(菜单角标)。判定在 `settlementAttention`(纯函数),
// 这里只负责取数 —— 角标与页面必须同源,各算一遍的话「角标说有 3 条、点进去看不到」
// 比没有角标更糟(个人中心角标那条纪律的同一形态)。
export async function GET() {
  try {
    const { isPlatform } = await adminScope('reports.view');
    if (!isPlatform) return jsonOk({ count: 0 });
    const o = await settlementOverview();
    return jsonOk({ count: o.attention });
  } catch (e) {
    return handleError(e);
  }
}
