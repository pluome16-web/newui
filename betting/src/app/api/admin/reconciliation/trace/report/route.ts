import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { reportMissingDeposit } from '@/lib/reconExceptionSupportClaim';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * 客服代玩家报「充值没到账」(T19b,战役「对账优化」,PRD §4.5 客服侧)。`POST`,
 * 权限 **`deposits.reportMissing`**(PO 定 B,D-606;不认 `deposits.view` —— 能看不等于能建单);
 * 租户只信会话(`tenantOnly`),请求体里不收任何租户参数。
 * 当场点查一次(8 秒)→ 按结论建单 / 并进已有未关闭单 / 已入账或币种不是本平台收的不建单(T8g),返回结论与「对玩家说」那一句。
 * **只建单、不入账、不改订单。** 限频(每名操作员每小时 30 张)在服务层。
 */
const common = {
  player: z.string().trim().min(1, '请填写玩家(用户名或玩家 id)').max(120),
  claimedAmount: z.string().trim().max(40).optional().nullable(),
  note: z.string().trim().max(500, '备注最多 500 字').optional().nullable(),
};
const schema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('crypto'), network: z.string().min(1, '请选择链'), txHash: z.string().trim().min(1, '请填写交易哈希').max(100), ...common }),
  z.object({ method: z.literal('fiat'), orderRef: z.string().trim().min(1, '请填写订单号').max(128), ...common }),
]);

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('deposits.reportMissing', { tenantOnly: true });
    let body: unknown;
    try { body = await req.json(); } catch { return jsonError('请求体不是合法的 JSON'); }
    const parsed = schema.safeParse(body);
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const result = await reportMissingDeposit({
      tenantId: operator.tenantId!, operatorId: operator.id, operatorLabel: operator.email, input: parsed.data,
    });
    return jsonOk(result);
  } catch (e) {
    return handleError(e);
  }
}
