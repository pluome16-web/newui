import 'server-only';
import type { User } from '@prisma/client';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { withdrawalConfig } from '@/lib/withdrawals';
import { cooldownVerdict, cooldownMessageWithHours } from '@/lib/passwordResetSpec';

/**
 * 「密码重置冷静期」此刻要对这个玩家说的那句话;不在冷静期 → null。旧站提现表单上方的提示条与新版 `/v2/withdraw` 共用这一份取法。
 *
 * **密码重置冷静期要提前显示**(2026-08-05)。真正的闸在 `assertWithdrawalLimits` 里,
 * 这里只是把同一个判定的结果先说给玩家听 —— 不让他填完金额、选完网络才被拒。
 * 判定共用 `cooldownVerdict`,**不在这里重算**:两处各算一遍的话,
 * 页面说「还有 3 小时」而闸说「还有 5 小时」,两边各自看都对。
 */
export async function withdrawCooldownText(user: Pick<User, 'tenantId' | 'passwordResetAt'>): Promise<string | null> {
  const tenant = await tenantById(user.tenantId);
  if (!tenant) return null;
  const hours = withdrawalConfig(tenant).resetCooldownHours;
  const cd = cooldownVerdict(user.passwordResetAt, hours, new Date());
  return cd.blocked && cd.openAt ? cooldownMessageWithHours(cd.openAt, tenantTzOffsetMin(tenant), hours) : null;
}
