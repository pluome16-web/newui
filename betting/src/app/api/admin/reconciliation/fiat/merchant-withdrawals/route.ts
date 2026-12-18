import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { toMinorUnits, isSupportedCurrency } from '@/lib/money';
import { validateRegistration, NOTE_MAX, EXTERNAL_REF_MAX } from '@/lib/merchantWithdrawalSpec';
import { expectedCurrencyFor, listRegistrations } from '@/lib/merchantWithdrawals';
import { registerMerchantWithdrawal } from '@/lib/merchantWithdrawalRegister';

/**
 * 「法币渠道对账 → 余额粗核」页签的**商户出金登记**(T10e 第②段,战役「对账优化」)。
 *
 * `POST` 提交一笔登记(金额按展示单位传,如 `"500.00"`,服务端经 `money.ts` 换成最小单位)→ 插一行待批登记
 * 并提交审批(`recon.merchantWithdrawalRegister`,固定开启,另一人批准后才生效)。返回 `pending: true`
 * (与全站提交点「已提交审批」的约定一致)。
 * `GET ?channel=<通道>&page=&pageSize=` 本租户本通道的登记列表(按出金时刻倒序,分页)。
 *
 * 两者都要 `recon.manage`;租户只取会话(`tenantOnly: true`),不信传参。
 */

const postSchema = z.object({
  channel: z.string({ required_error: '请选择通道' }).min(1, '请选择通道'),
  amount: z.string({ required_error: '请填写出金金额', invalid_type_error: '出金金额请按文本传(如 "500.00")' }).min(1, '请填写出金金额'),
  currency: z.string({ required_error: '请填写币种' }).min(1, '请填写币种'),
  withdrawnAt: z.string({ required_error: '请填写出金时刻' }).min(1, '请填写出金时刻'),
  externalRef: z.string({ required_error: '请填写通道侧的出金单号' }).max(EXTERNAL_REF_MAX, `出金单号最长 ${EXTERNAL_REF_MAX} 个字符`),
  note: z.string().max(NOTE_MAX, `备注最长 ${NOTE_MAX} 个字`).nullable().optional(),
});

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const parsed = postSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const b = parsed.data;

    if (!isSupportedCurrency(b.currency)) return jsonError(`不认识的币种 ${b.currency}`);
    let amountMinor: bigint;
    try {
      amountMinor = toMinorUnits(b.amount, b.currency);
    } catch {
      return jsonError(`金额「${b.amount}」格式不对(只写数字,小数位不超过该币种的精度)`);
    }
    const expectedCurrency = await expectedCurrencyFor(tenantId, b.channel);
    const check = validateRegistration({
      amountMinor, currency: b.currency, expectedCurrency, withdrawnAt: new Date(b.withdrawnAt),
      externalRef: b.externalRef, note: b.note ?? null, now: new Date(),
    });
    if (!check.ok) return jsonError(check.error);

    const r = await registerMerchantWithdrawal({
      tenantId, channel: b.channel, ...check.value, operatorId: operator.id, operatorLabel: operator.email,
    });
    return jsonOk({
      pending: true,
      registrationId: r.registration.id,
      approvalId: r.approval.id,
      approverHint: r.approval.approverHint,
    });
  } catch (e) {
    return handleError(e);
  }
}

export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    const channel = sp.get('channel') ?? '';
    if (!channel) return jsonError('请选择通道');
    const data = await listRegistrations({
      tenantId: operator.tenantId!, channel, page: Number(sp.get('page') ?? '1'), pageSize: Number(sp.get('pageSize') ?? '20'),
    });
    return jsonOk(data);
  } catch (e) {
    return handleError(e);
  }
}
