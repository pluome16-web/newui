import 'server-only';
import type { DepositNetwork } from '@prisma/client';
import { getOrCreateDepositAddress } from './deposits';
import { rescanOwnAddress, type RescanResult } from './depositRescan';
import { tenantById } from './tenant';

// 给玩家发加密充值地址 + **地址由冷变热时自动回溯补查一次**
// (PRD docs/prd/2026-09-13-deposit-scan-idle-cursor-and-lag.md §3.1b,PO 2026-09-13 定)。
//
// ── 为什么要补查 ──────────────────────────────────────────────────────────
// 扫链只看热地址,而且空闲期游标会跟上链头(同一份 PRD §3.1)。于是玩家往**冷地址**转的钱,
// 等他下次打开充值页时,游标早已越过那一段 —— 不补查就只能靠他自己点「已转账但没到账?」。
//
// ── 为什么单开一个文件 ──────────────────────────────────────────────────────
// ① `depositRescan` 引用 `deposits.creditCryptoTransfer`,把这段写进 `deposits.ts` 会成环;
// ② 写在接口里的话,E2E 只能分别测「取地址」和「补查」两个零件,测不到「接上了」。
//
// 补查与玩家按钮是**同一个函数**:归属校验、按链出块间隔算回看深度、入账幂等锚一道不绕。
// 触发次数由「冷→热」那次条件更新限住(每地址每个监听窗口至多一次),不占按钮的限流额度。

export async function issueCryptoDepositAddress(args: {
  tenantId: string; userId: string; network: DepositNetwork;
}): Promise<{
  address: string;
  /** 非 null = 这次把冷地址改热了,补查已在跑。接口不等它;E2E `await` 它。 */
  autoRescan: Promise<RescanResult[]> | null;
}> {
  const issued = await getOrCreateDepositAddress(args);
  if (!issued.warmedFromCold) return { address: issued.address, autoRescan: null };
  const tenant = await tenantById(args.tenantId);
  if (!tenant) return { address: issued.address, autoRescan: null };
  const autoRescan = rescanOwnAddress({ tenant, userId: args.userId, address: issued.address, family: issued.family });
  return { address: issued.address, autoRescan };
}
