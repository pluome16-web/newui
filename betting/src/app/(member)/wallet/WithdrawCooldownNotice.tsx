import type { User } from '@prisma/client';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { withdrawalConfig } from '@/lib/withdrawals';
import { cooldownVerdict, cooldownMessageWithHours } from '@/lib/passwordResetSpec';

// 提现表单上方那条「密码重置冷静期」提示。原样从 `withdraw/page.tsx` 搬出来(2026-09-23,PRD pc-nfgg-desktop):
// 电脑端钱包两栏并排,`/wallet/deposit` 右栏也渲染提现表单,那一栏同样要先把冷静期说给玩家听。
// 搬出来是为了**两页同一份**,不是改口径 —— 判定仍然只调 `cooldownVerdict`,文案仍由服务端拼好。
//
// **密码重置冷静期要提前显示**(2026-08-05)。真正的闸在 `assertWithdrawalLimits` 里,
// 这里只是把同一个判定的结果先说给玩家听 —— 不让他填完金额、选完网络才被拒。
// 判定共用 `cooldownVerdict`,**不在这里重算**:两处各算一遍的话,
// 页面说「还有 3 小时」而闸说「还有 5 小时」,两边各自看都对。
export async function WithdrawCooldownNotice({ user }: { user: Pick<User, 'tenantId' | 'passwordResetAt'> }) {
  const tenant = await tenantById(user.tenantId);
  const cfg = tenant ? withdrawalConfig(tenant) : null;
  const cd = cfg ? cooldownVerdict(user.passwordResetAt, cfg.resetCooldownHours, new Date()) : null;
  const cooldownNotice = cd?.blocked && cd.openAt && tenant && cfg
    ? cooldownMessageWithHours(cd.openAt, tenantTzOffsetMin(tenant), cfg.resetCooldownHours)
    : null;
  if (!cooldownNotice) return null;
  return (
    <div className="nfgg-wallet-cooldown mb-4 rounded-2xl px-4 py-3 text-xs leading-relaxed"
      style={{
        background: 'color-mix(in srgb, var(--au-down) 12%, transparent)',
        border: '1px solid color-mix(in srgb, var(--au-down) 35%, transparent)',
        color: 'var(--au-ink)',
      }}>
      {cooldownNotice}
    </div>
  );
}
