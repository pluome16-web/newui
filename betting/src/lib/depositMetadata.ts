import 'server-only';
import { Prisma, type DepositOrder } from '@prisma/client';
import { prisma } from './prisma';

/**
 * `DepositOrder.metadata` 的**唯一写入口**(FP-06,2026-09-04)。
 *
 * 那一格是整包 jsonb,住着建单表单、锁定牌价、退避时间、以及回调写进来的入账证据
 * `sgpayCredit`。此前每个写入点都是「调用前读一次 → HTTP 往返 → 整包盖回去」——
 * 往返期间(下单 10s / 查询 5s)回调若先到账,它刚写进去的 `sgpayCredit` 会被这次
 * 回写**整包抹掉**。丢的是对账证据(实付/手续费/付款人/单号/回调快照),
 * 而状态、余额、账本全对 —— **失败形态完全静默**。
 *
 * 形状照 `updateTenantConfig`:**收回调,锁内读**。只把写搬进锁内是不够的 ——
 * 调用方在锁外读出旧值、改一格、再把整包传进来,同一顶层键内部照样互相覆盖。
 *
 * `extra` 给同一次更新里要一起写的标量列(如 `externalId` / `status`)——
 * 分两次写会让「表单有了但 externalId 还没写上」成为一个可观察的中间态。
 */
export async function patchDepositMetadata(
  orderId: string,
  mutate: (meta: Record<string, unknown>) => void,
  extra?: Prisma.DepositOrderUpdateInput,
): Promise<DepositOrder> {
  return prisma.$transaction(async (tx) => {
    // 先锁后读 —— 顺序不能换,否则这个函数自己就是个丢更新。
    await tx.$queryRaw`SELECT id FROM "DepositOrder" WHERE id = ${orderId} FOR UPDATE`;
    const row = await tx.depositOrder.findUniqueOrThrow({ where: { id: orderId }, select: { metadata: true } });
    const meta = { ...((row.metadata as Record<string, unknown> | null) ?? {}) };
    mutate(meta);
    return tx.depositOrder.update({
      where: { id: orderId },
      data: { ...(extra ?? {}), metadata: meta as Prisma.InputJsonValue },
    });
  });
}
