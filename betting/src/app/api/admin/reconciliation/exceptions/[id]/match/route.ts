import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { createManualMatch } from '@/lib/reconExceptionMatch';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * 人工配对(T34,战役「对账优化」)。运营把差错单的外部项(T5 落库的 `theirsSnapshot.lines`)
 * 配上我方一张已入账订单。**只登记,不动钱**——不写分录、不改余额、不改订单(见
 * `createManualMatch` 文件头)。两边相等只写配对;不等则同时另开一张差额单,响应里带它的 id。
 *
 * 配对本身不需要复核(复核门槛判的是**关单**那一刻的累计配对金额,见
 * `reconExceptions.closeException`);配好后运营再走 `../close` 用「已人工配对」关单。
 */
const schema = z.object({ orderId: z.string().min(1) });

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '请选择要配对的订单');
    const result = await createManualMatch({
      tenantId: operator.tenantId!, exceptionId: params.id, orderId: parsed.data.orderId,
      actor: operator.id, actorLabel: operator.email,
    });
    return jsonOk(result);
  } catch (e) {
    return handleError(e);
  }
}
