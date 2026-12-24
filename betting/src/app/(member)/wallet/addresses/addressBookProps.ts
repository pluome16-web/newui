import 'server-only';
import type { User } from '@prisma/client';
import { tenantById } from '@/lib/tenant';
import { withdrawalConfig } from '@/lib/withdrawals';

/** 收款地址页要的本站规则与「设没设支付密码」。旧站这一页与新版 `/v2/addresses` 共用这一份取法。 */
export async function addressBookProps(user: Pick<User, 'tenantId' | 'paymentPasswordHash'>) {
  const wd = withdrawalConfig(await tenantById(user.tenantId));
  return {
    whitelistOnly: wd.whitelistOnly,
    cooldownHours: wd.addressCooldownHours,
    requirePaymentPassword: wd.requirePaymentPassword,
    paymentPasswordSet: !!user.paymentPasswordHash,
  };
}
