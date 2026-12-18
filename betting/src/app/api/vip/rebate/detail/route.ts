import { requireUser } from '@/lib/auth';
import { jsonOk, handleError } from '@/lib/api';
import { decodeRebateCursor } from '@/lib/rebateDetailSpec';
import { rebateDetailFeed, resolveRebateVenueKey } from '@/lib/rebateDetailFeed';

// 返水明细的**游标分页**读侧(手机端 `/rebate/detail`,PRD `2026-09-12-rebate-detail-page.md`)。
// 桌面端那一页仍走 `/api/vip/rewards`(一次最近 300 条)—— 两套取数、一份口径,见 PRD §12。
//
// tenant + user 双作用域,只读。查询参数两个,**都要能扛住被玩家手改**:
//   · `cursor` 解不出来 → 当没传、回落第一批(既不许 500,也不许当成"到底了");
//   · `venue`  不是这个玩家有过返水的场馆 → 回落「全部」,并在响应里回报实际生效值。
export async function GET(req: Request) {
  try {
    const user = await requireUser();
    const q = new URL(req.url).searchParams;
    const venueKey = await resolveRebateVenueKey(user.tenantId, user.id, q.get('venue'));
    const feed = await rebateDetailFeed({
      tenantId: user.tenantId,
      userId: user.id,
      cursor: decodeRebateCursor(q.get('cursor')),
      venueKey,
    });
    return jsonOk(feed);
  } catch (e) {
    return handleError(e);
  }
}
