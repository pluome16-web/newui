import 'server-only';
import { prisma } from './prisma';
import type { SignerAuthFail, SignerAuthFailReason } from './signerAuthSpec';

/**
 * 「签名器认证失败」的**存取层**(判定口径在 `signerAuthSpec.ts`)。
 *
 * 存进 `SystemState` 的一行,与偿付能力、账本自检同一套 —— 运行时状态不该占业务表。
 * key = `signer-auth-fail:<tenantId>`。
 */

const keyOf = (tenantId: string) => `signer-auth-fail:${tenantId}`;

/**
 * 记一次失败。**只在 slug 已经解析到真实租户时才调** ——
 * 否则随便谁猜一个 slug 就能往库里造行(接口本身有限流,但那只封顶频率,不封顶行数)。
 *
 * 写失败不冒泡:这是一条**诊断信息**,它自己出问题不该把 401 变成 500。
 */
export async function noteSignerAuthFailure(tenantId: string, reason: SignerAuthFailReason): Promise<void> {
  try {
    const prev = await readSignerAuthFailure(tenantId);
    const payload: SignerAuthFail = {
      at: new Date().toISOString(),
      // 连续次数:同一个原因才累加。原因变了(比如后台刚配上密钥、从没配变成不匹配)
      // 就重新计数 —— 否则那个数字读起来像「同一个问题失败了 N 次」,而其实换问题了。
      count: prev && prev.reason === reason ? prev.count + 1 : 1,
      reason,
    };
    const value = JSON.stringify(payload);
    await prisma.systemState.upsert({
      where: { key: keyOf(tenantId) },
      create: { key: keyOf(tenantId), value },
      update: { value },
    });
  } catch { /* 诊断信息记不下来,不该影响认证本身的返回 */ }
}

/**
 * 认证成功时清掉。**这一步是硬性的** ——
 * 不清就会变成「一行永远红」,而一页里只要有一行永远亮着,整页就没人看了
 * (`cronDegraded` 那一轮已经付过学费)。
 */
export async function clearSignerAuthFailure(tenantId: string): Promise<void> {
  try {
    await prisma.systemState.deleteMany({ where: { key: keyOf(tenantId) } });
  } catch { /* 同上 */ }
}

export async function readSignerAuthFailure(tenantId: string): Promise<SignerAuthFail | null> {
  try {
    const row = await prisma.systemState.findUnique({ where: { key: keyOf(tenantId) } });
    if (!row?.value) return null;
    const v = JSON.parse(row.value) as Partial<SignerAuthFail>;
    if (!v.at || !v.reason) return null;
    return { at: v.at, count: Number(v.count ?? 1), reason: v.reason };
  } catch {
    // 记录坏了当**没有失败**,而不是当有 —— 报一个编出来的故障比不报更糟。
    return null;
  }
}
