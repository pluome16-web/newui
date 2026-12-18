import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { readSummary, generateSummary, summaryFailureText } from '@/lib/profileSummary';

// 画像摘要(2026-08-02)。**两个动作,两把钥匙。**
//
// ── 为什么读和写要分开两个权限 ────────────────────────────────────────────
// 360 抽屉本身的闸是 `users.view` —— 一把**很宽**的钥匙,客服、运营助理通常都有。
// 而「生成摘要」是**花租户钱的动作**:每点一次就是一次真实的大模型调用。
// 两件事共用一把钥匙的话,任何能看用户列表的人都能刷租户的额度。
//
// 所以:**看已有的摘要用 `users.view`(不花钱),生成用 `users.manage`(花钱)。**
// 与本项目「能封号 ≠ 能发钱」(`users.manage` 与 `users.adjust` 分开)是同一条。

/** 读缓存。没有就返回 null —— 界面据此显示「还没生成过」而不是报错。 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    const tenant = await tenantById(operator.tenantId ?? '');
    if (!tenant) return jsonError('租户不存在');
    return jsonOk({ summary: await readSummary(tenant, params.id) });
  } catch (e) {
    return handleError(e);
  }
}

/** 生成(命中缓存则不花钱)。 */
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.manage', { tenantOnly: true });
    const tenant = await tenantById(operator.tenantId ?? '');
    if (!tenant) return jsonError('租户不存在');

    const r = await generateSummary(tenant, params.id);
    if (!r.ok) {
      // **失败原因原样透出**,不合并成"生成失败" —— 「没配供应商」和「余额不足」
      // 是两件完全不同的事,合并了运营就无从下手。
      return jsonOk({ summary: null, failure: { kind: r.failure.kind, message: summaryFailureText(r.failure) } });
    }
    return jsonOk({ summary: r.data, failure: null });
  } catch (e) {
    return handleError(e);
  }
}
