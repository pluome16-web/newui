import type { User } from '@prisma/client';
import { withdrawCooldownText } from './withdrawCooldown';

// 提现表单上方那条「密码重置冷静期」提示。原样从 `withdraw/page.tsx` 搬出来(2026-09-23,PRD pc-nfgg-desktop):
// 电脑端钱包两栏并排,`/wallet/deposit` 右栏也渲染提现表单,那一栏同样要先把冷静期说给玩家听。
// 搬出来是为了**两页同一份**,不是改口径。说什么、什么时候说在 `withdrawCooldown.ts`(新版 `/v2/withdraw` 也用它),这里只有外观。
export async function WithdrawCooldownNotice({ user }: { user: Pick<User, 'tenantId' | 'passwordResetAt'> }) {
  const cooldownNotice = await withdrawCooldownText(user);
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
