import { requireUser } from '@/lib/auth';
import { getRuleDoc } from '@/lib/lotteryRuleDoc';
import { jsonOk, handleError } from '@/lib/api';

// 玩家端 · 六合彩玩法规则原文(2026-09-13 战役「六合彩修复」T16,PRD §3.2.4)。
// **点开「玩法规则」时才取** —— 进页面的首屏接口只带一个 `hasRules` 布尔,不下发最多 20KB 的原文。
// 租户取自会话(不收参数):A 租户的玩家读不到 B 的规则。没配 = `content: null`(弹层画空态)。
export async function GET() {
  try {
    const user = await requireUser();
    const doc = await getRuleDoc(user.tenantId);
    return jsonOk({ content: doc?.content ?? null });
  } catch (e) {
    return handleError(e);
  }
}
