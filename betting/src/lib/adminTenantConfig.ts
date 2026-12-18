import 'server-only';
import { prisma } from './prisma';
import { configWithoutCustody } from './custody';
import { DomainError } from './domainError';

/**
 * 租户基础信息 + 配置的**读侧**。2026-08-27 从 `api/admin/tenant/route.ts` 的 GET 里
 * 原样搬出来 —— **七个配置表单页共用同一个接口**(签到、VIP、风控规则、返佣设置、
 * 奖励预算、提现规则、奖金发放),它们都要服务端直出首屏,而服务端组件不能
 * HTTP 调自己的接口。**只有一份实现**。
 *
 * ⚠️ **托管配置(私钥/xpub)由 `configWithoutCustody` 剥掉** —— 这条口径跟着一起搬,
 * 别在别处再拼一份 config 视图:漏剥一次就是把密钥发到浏览器。
 */
export class TenantNotFoundError extends DomainError {
  constructor() {
    super('租户不存在');
    this.name = 'TenantNotFoundError';
  }
}

export async function adminTenantConfigView(tenantId: string) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) throw new TenantNotFoundError();
  return {
    id: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    defaultCurrency: tenant.defaultCurrency,
    config: configWithoutCustody(tenant.config),
    // 结算时区不在这里返回额外的治理字段:它已经不能改了(2026-08-14 用户拍板),
    // 页面只读回显 `config.timezone` 即可。
  };
}
