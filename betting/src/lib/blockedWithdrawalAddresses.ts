import 'server-only';
import { DomainError } from './domainError';
import { prisma } from './prisma';
import { writeAudit, writeRejectionAudit } from './audit';
import type { AddressFamily } from './networkSpec';
import {
  normalizeAddress, detectAddressFamily, validateBlockReason,
  BLOCKED_ADDRESS_DUPLICATE_MESSAGE, BLOCK_AUDIT_ACTION,
} from './blockedAddressSpec';
import type { Prisma } from '@prisma/client';

// 收款地址黑名单的读写(2026-09-21,T51;PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.2)。
//
// **每租户各一份,不跨租户共享**:这个文件里每一条查询都带 `tenantId`,来源只有两个 ——
// 玩家侧的闸拿的是认证后的 `tenant.id`,后台增删拿的是 `adminScope` 给的操作员租户,
// 绝不从请求体里取。
//
// **在表里 = 被拉黑,删行 = 移除**。表上没有到期列、没有状态列(schema 行内注释写了为什么),
// 所以「有没有这一行」就是全部判据。
//
// 口径(规范化 · 话术 · 原因校验)全在纯层 `blockedAddressSpec`,这里只做取数与写行。
// **规范化只有 `normalizeAddress` 一个函数**:下面每一个入口(查 / 加 / 删)都先经它,
// 所以调用方传进来的是大小写不同的同一个地址也认得出来。

export class BlockedAddressError extends DomainError {}

export interface BlockedAddressRow {
  id: string;
  family: string;
  address: string;
  reason: string;
  /** 加黑名单的操作员 id(表上不建外键,见 schema 注释)。 */
  createdById: string;
  /** 操作员的展示名(邮箱);操作员已被删除时为 null,页面写「已删除的操作员」。 */
  createdByLabel: string | null;
  createdAt: Date;
}

/**
 * 这个地址在本租户的黑名单里吗?命中返回那一行,没命中返回 null。
 *
 * **入口自己规范化**:提现闸传进来的地址虽然路由已经规范化过一遍,这里仍然再走一次 ——
 * 幂等,而且让「谁调它都比得上」成为这个函数自己的性质,不靠每个调用方记得先归一化。
 * 规范化失败(格式不对的地址)= 表里不可能有这一行(写入也经同一个函数),按没命中返回 ——
 * 格式错误的地址由各入口自己的格式校验拒绝,那不是黑名单的事。
 *
 * `client` 给提现事务内的权威复检用(读同一个快照);不传走全局连接。
 */
export async function findBlockedAddress(args: {
  tenantId: string; family: AddressFamily; address: string; client?: Prisma.TransactionClient;
}): Promise<{ id: string; reason: string } | null> {
  const n = normalizeAddress(args.family, args.address);
  if (!n.ok) return null;
  const db = args.client ?? prisma;
  return db.blockedWithdrawalAddress.findUnique({
    where: { tenantId_family_address: { tenantId: args.tenantId, family: args.family, address: n.address } },
    select: { id: true, reason: true },
  });
}

/** 后台列表:本租户全部黑名单行(新的在前)+ 操作员展示名。读侧只有这一份(页面首屏与接口共用)。 */
export async function listBlockedAddresses(tenantId: string): Promise<BlockedAddressRow[]> {
  const rows = await prisma.blockedWithdrawalAddress.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, family: true, address: true, reason: true, createdById: true, createdAt: true },
  });
  if (rows.length === 0) return [];
  // 操作员表也按租户收窄:`createdById` 是不建外键的松引用,只信本租户的操作员。
  const ops = await prisma.operator.findMany({
    where: { tenantId, id: { in: [...new Set(rows.map((r) => r.createdById))] } },
    select: { id: true, email: true },
  });
  const label = new Map(ops.map((o) => [o.id, o.email]));
  return rows.map((r) => ({ ...r, createdByLabel: label.get(r.createdById) ?? null }));
}

/**
 * 加一个地址进黑名单。
 *
 * ── 三条口径 ──────────────────────────────────────────────────────────────
 * ① **原因必填**(纯空白也拒),服务端判;
 * ② **网络**:调用方给了 `family` 就按它校验,没给就由地址格式识别,识别不了要求手选;
 * ③ **重复添加不报 500、不产生第二行**:用 `createMany({ skipDuplicates })` 幂等写,
 *    `count === 0` 就是「已经在了」,给一句人话(`BlockedAddressError`)。
 *    **不用 `create()` + 捕获唯一冲突** —— 事务内的唯一冲突会把整个事务置为 aborted。
 *
 * 审计与写行**同一个事务**(`writeAudit(…, tx)`):资金闸的变更留痕写不进去,这一行就不该生效。
 */
export async function addBlockedAddress(args: {
  tenantId: string; operatorId: string; actorLabel: string;
  address: string; reason: unknown; family?: AddressFamily | null;
}): Promise<{ id: string; family: AddressFamily; address: string }> {
  const r = validateBlockReason(args.reason);
  if (!r.ok) throw new BlockedAddressError(r.message);
  const family = args.family ?? detectAddressFamily(args.address);
  if (!family) throw new BlockedAddressError('识别不出这是哪条链的地址,请手动选择网络后再添加');
  const n = normalizeAddress(family, args.address);
  if (!n.ok) throw new BlockedAddressError(n.message);

  return prisma.$transaction(async (tx) => {
    const created = await tx.blockedWithdrawalAddress.createMany({
      data: [{
        tenantId: args.tenantId, family, address: n.address, reason: r.reason, createdById: args.operatorId,
      }],
      skipDuplicates: true,
    });
    if (created.count === 0) throw new BlockedAddressError(BLOCKED_ADDRESS_DUPLICATE_MESSAGE);
    const row = await tx.blockedWithdrawalAddress.findUnique({
      where: { tenantId_family_address: { tenantId: args.tenantId, family, address: n.address } },
      select: { id: true },
    });
    if (!row) throw new BlockedAddressError('黑名单写入后读不回来,请重试');
    await writeAudit({
      tenantId: args.tenantId, actorLabel: args.actorLabel, action: BLOCK_AUDIT_ACTION.add,
      targetType: 'blocked_withdrawal_address', targetId: row.id,
      metadata: { family, address: n.address, reason: r.reason, operatorId: args.operatorId, operator: args.actorLabel },
      tx,
    });
    return { id: row.id, family, address: n.address };
  });
}

/**
 * 把一行从黑名单里移除(**删行**)。不走放松审批(PO 选:黑名单是表里的行,不是配置叶子,
 * 放松闸够不着;控制只在留痕),所以留痕不许丢 —— 与删行**同一个事务**。
 *
 * 行必须属于本租户:`deleteMany({ where: { id, tenantId } })` 一句带上租户条件,
 * 传进来别家租户的 id 时 `count === 0`,按「不存在」处理,不透露它属于谁。
 */
export async function removeBlockedAddress(args: {
  tenantId: string; id: string; operatorId: string; actorLabel: string;
}): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const row = await tx.blockedWithdrawalAddress.findFirst({
      where: { id: args.id, tenantId: args.tenantId },
      select: { id: true, family: true, address: true, reason: true },
    });
    if (!row) throw new BlockedAddressError('这一条已经不在黑名单里了');
    const del = await tx.blockedWithdrawalAddress.deleteMany({ where: { id: row.id, tenantId: args.tenantId } });
    if (del.count === 0) throw new BlockedAddressError('这一条已经不在黑名单里了');
    await writeAudit({
      tenantId: args.tenantId, actorLabel: args.actorLabel, action: BLOCK_AUDIT_ACTION.remove,
      targetType: 'blocked_withdrawal_address', targetId: row.id,
      metadata: { family: row.family, address: row.address, reason: row.reason, operatorId: args.operatorId, operator: args.actorLabel },
      tx,
    });
  });
}

/**
 * 被拦截的提现尝试留一条被拒审计 `withdrawal.address_block.rejected`(带玩家与地址),
 * 运营能在审计页查到「谁试图提到黑名单地址」。**尽力而为、不抛**(`writeRejectionAudit` 自己吞失败):
 * 拒绝本身已经成立,审计写不进去不该把「该收款地址暂时无法使用」变成 500。
 * **不落风控标记**(PO 选,PRD §10)。
 */
export async function auditBlockedWithdrawalAttempt(args: {
  tenantId: string; userId: string; family: AddressFamily; address: string; blockId: string;
}): Promise<void> {
  let username: string | null = null;
  try {
    const u = await prisma.user.findFirst({ where: { id: args.userId, tenantId: args.tenantId }, select: { username: true } });
    username = u?.username ?? null;
  } catch { /* 取不到展示名不影响留痕:metadata 里有 userId */ }
  await writeRejectionAudit({
    tenantId: args.tenantId, actorLabel: username ?? args.userId,
    action: BLOCK_AUDIT_ACTION.attempt, targetType: 'user', targetId: args.userId,
    reason: '收款地址在本租户黑名单中',
    metadata: { userId: args.userId, family: args.family, address: args.address, blockId: args.blockId },
  });
}
