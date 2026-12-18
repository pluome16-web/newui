import { pageGuard } from '@/lib/adminSession';
import { GamePlaneForm } from './GamePlaneForm';

// 「生效值总览」(2026-09-08 战役 T12 起是只读的 —— 五层继承链上最后一个旋钮
// 「经验比例」随 PRD D-3 取消,成长值改按有效投注系数算)。
//
// ⚠️ **这里曾经把内置分类当「分组轴」传下去**。编辑面没了之后就不需要了 ——
// 但那条纪律仍然成立、只是换了落点:分组轴由服务端从 `BUILTIN_CATEGORIES` 导出,
// **不许在客户端手抄一份**(2026-08-28 实撞:手抄的那版漏了「捕鱼」与「加密指数」两组,
// 而那两组因此永远选不到、只能吃默认率,且完全静默)。现在还按这条做的是
// 「返水规则」与「打码贡献」两页的场馆轴。
export default async function GamePlanePage() {
  await pageGuard('settings.manage', { tenantOnly: true });
  return <GamePlaneForm />;
}
