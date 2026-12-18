import 'server-only';
import { DomainError } from './domainError';
import { Prisma } from '@prisma/client';

export class BetGateError extends DomainError {}

// Account-status gate for the bet path, shared by self-built games (games/engine.ts)
// and third-party provider games (integrations/*/wallet.ts).
//
// Must run INSIDE the bet transaction: getCurrentUser() / provider-token checks
// read status before the tx opens, so a risk-triggered freeze landing mid-request
// would otherwise still let the bet through (TOCTOU).
export async function assertUserActive(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { status: true } });
  if (!user) throw new BetGateError('用户不存在');
  if (user.status !== 'ACTIVE') throw new BetGateError('账户不可用');
}
