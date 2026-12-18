import 'server-only';
import { prisma } from './prisma';
import { hasPermission, isTenantSuper } from './adminSession';

/**
 * 本租户**此刻**持有某项后台权限的操作员人数(只数启用中的账号)。
 *
 * 判定「谁有这把钥匙」**直接复用 `hasPermission`**(页面准入与接口鉴权用的同一个),
 * 不在这里按角色权限数组另判一遍 —— 另判的形态是漏掉租户超管(他的角色数组里未必列着这个键,
 * 却能审核),算出来的人数比真实少,提示就会误报。
 *
 * 作用域只有本租户:六合彩的后台接口都是 `tenantOnly`,平台侧操作员审不了租户的期次,不该算进来。
 */
export async function countPermissionHolders(tenantId: string, key: string): Promise<number> {
  const ops = await prisma.operator.findMany({
    where: { tenantId, status: 'ACTIVE' },
    include: { role: true },
  });
  return ops.filter((op) => hasPermission(op, key)).length;
}

/**
 * 本租户**此刻**持有某项后台权限的操作员**名单**(id + 展示用邮箱)。
 *
 * 与 `countPermissionHolders` 判据完全同源(同一次查询、同一个 `hasPermission` 过滤),
 * 只是把计数换成名单 —— 站内信要**发给谁**,不能只知道有几个人(T3 差错台升级告警用它;
 * `hasPermission` 已经把租户超管算进来了,**不必再另查一遍「租户超管」并列**,
 * 否则超管会收到两条重复站内信)。
 */
export async function listPermissionHolders(tenantId: string, key: string): Promise<Array<{ id: string; email: string }>> {
  const ops = await prisma.operator.findMany({
    where: { tenantId, status: 'ACTIVE' },
    include: { role: true },
  });
  return ops.filter((op) => hasPermission(op, key)).map((op) => ({ id: op.id, email: op.email }));
}

/**
 * 本租户**此刻**的租户超管名单(T3 差错台的「一般单」升级只发给认领人与租户超管,
 * 比 `listPermissionHolders` 更窄 —— 后者会把全体 `recon.manage` 持有人都算进来)。
 * 判据与 `isTenantSuper` 同源(角色名或 `isSuper` 位,任一命中),不手写第二份。
 */
export async function listTenantSupers(tenantId: string): Promise<Array<{ id: string; email: string }>> {
  const ops = await prisma.operator.findMany({
    where: { tenantId, status: 'ACTIVE' },
    include: { role: true },
  });
  return ops.filter((op) => isTenantSuper(op)).map((op) => ({ id: op.id, email: op.email }));
}
