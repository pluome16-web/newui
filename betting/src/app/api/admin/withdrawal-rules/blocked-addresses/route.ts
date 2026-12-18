import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { addBlockedAddress, removeBlockedAddress, listBlockedAddresses } from '@/lib/blockedWithdrawalAddresses';
import { jsonOk, handleError, jsonError } from '@/lib/api';

// 收款地址黑名单的增删(2026-09-21,T51;PRD `2026-09-20-withdrawal-address-controls` §3.2)。
//
// **挂在「提现规则」页的接口体系下**:权限沿用那一页的 `settings.manage`,**仅租户侧**(`tenantOnly` ——
// 平台操作员 `tenantId === null` 会被拒,判据是 `tenantId` 不是 `isSuper`)。
// 租户只信会话里操作员的 `tenantId`,**绝不读请求体里的租户**。
//
// 这里没有任何判定 —— 原因必填 / 网络识别 / 规范化 / 重复添加 / 留痕都在 `blockedWithdrawalAddresses`
// (与提现闸、绑定门同一份口径)。移除**不走放松审批**(PO 选:黑名单是表里的行,不是配置叶子,
// 放松闸够不着;控制只在留痕)。

const addSchema = z.object({
  address: z.string().trim().min(1, '请填写要拉黑的收款地址').max(120),
  // 原因由服务层 `validateBlockReason` 判(纯空白也拒),这里只兜「不是字符串」。
  reason: z.string().max(2000).optional(),
  // 网络由地址格式识别;识别不了时页面要求运营手选,才会带这个字段。
  family: z.enum(['EVM', 'TRON']).optional(),
});

export async function GET() {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    return jsonOk({ items: await listBlockedAddresses(operator.tenantId!) });
  } catch (e) {
    return handleError(e);
  }
}

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    const parsed = addSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const added = await addBlockedAddress({
      tenantId: operator.tenantId!, operatorId: operator.id, actorLabel: operator.email,
      address: parsed.data.address, reason: parsed.data.reason, family: parsed.data.family ?? null,
    });
    return jsonOk({ added, items: await listBlockedAddresses(operator.tenantId!) });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    const id = new URL(req.url).searchParams.get('id') ?? '';
    if (!id) return jsonError('缺少要移除的条目');
    await removeBlockedAddress({ tenantId: operator.tenantId!, id, operatorId: operator.id, actorLabel: operator.email });
    return jsonOk({ items: await listBlockedAddresses(operator.tenantId!) });
  } catch (e) {
    return handleError(e);
  }
}
