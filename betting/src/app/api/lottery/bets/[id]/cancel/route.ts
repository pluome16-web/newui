import { requireUser } from '@/lib/auth';
import { cancelBet } from '@/lib/lottery';
import { jsonOk, handleError } from '@/lib/api';

// 封盘前撤单,全额退款。tenant+user 双作用域在服务层复检。
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  try {
    const user = await requireUser();
    const res = await cancelBet(user.tenantId, user.id, params.id);
    return jsonOk({ refundCents: res.refundCents });
  } catch (e) {
    return handleError(e);
  }
}
