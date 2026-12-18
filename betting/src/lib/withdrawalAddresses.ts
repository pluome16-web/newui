import 'server-only';
import { DomainError } from './domainError';
import { prisma } from './prisma';
// **取值层直接读纯层,不经 `withdrawals.withdrawalConfig`**(2026-09-20 T53)。
// `withdrawalConfig(t)` 本来就只是 `parseWithdrawalConfig(t.config)`,而绕一圈会让
// `withdrawals.ts ⇄ withdrawalAddresses.ts` 成环(提现闸这一批要反向 import 这里的两个函数)。
import { parseWithdrawalConfig } from './withdrawalConfigSpec';
import { addressKey, addressCoolingState, addressCoolingLabel, AUTO_RECORDED_ADDRESS_LABEL } from './withdrawalCooldownSpec';
import { familyOf, type AddressFamily } from './networks';
import { findBlockedAddress } from './blockedWithdrawalAddresses';
import { normalizeAddress, BLOCKED_ADDRESS_PLAYER_MESSAGE } from './blockedAddressSpec';
import { tenantTzOffsetMin } from './tenant';
import type { Prisma, Tenant } from '@prisma/client';

// Player withdrawal address book + whitelist enforcement. Addresses are keyed by
// family (an EVM address is valid across all EVM chains; Tron for Tron). When the
// tenant enables whitelistOnly, a withdrawal's toAddress must be one of the player's
// bound addresses for that family.
//
// ⚠️ **冷静期已不在这个文件里**(2026-09-20 T53):它与白名单脱钩了,判定搬进
// `withdrawals.assertWithdrawalLimits`(拦提现的判定只许加在一处)。这里只剩
// 「成员资格」与两个**取数**函数(已认可的地址集合 / 自动记入),口径在
// `withdrawalCooldownSpec.ts`。别把判定搬回来。

export class AddressError extends DomainError {}

// Validate + normalize by family (mirrors the withdraw route's per-family check).
// **算法只有一份,在 `blockedAddressSpec.normalizeAddress`**(2026-09-21 T51)——黑名单的写入与比对
// 也走它,这里只把结果翻译成本模块的 `AddressError`。不许在这里再写一遍 `ethers.getAddress`:
// 两份算法迟早分叉,而分叉的表现是「运营拉黑了,玩家换个大小写照样绑得进去、提得出去」。
export function normalizeByFamily(family: AddressFamily, address: string): string {
  const n = normalizeAddress(family, address);
  if (!n.ok) throw new AddressError(n.message);
  return n.address;
}

export async function listAddresses(tenantId: string, userId: string) {
  return prisma.withdrawalAddress.findMany({
    where: { tenantId, userId },
    select: { id: true, family: true, address: true, label: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  });
}

// ── 冷静期要的两件取数(2026-09-20 T53)────────────────────────────────────────
// 判定在 `withdrawalCooldownSpec`(纯层),这里只负责**从库里把事实取出来**。
// 两个消费方共用:提现闸 `assertWithdrawalLimits`、地址簿列表接口。

/**
 * 「用过这个地址」算数的提现状态。**失败 / 取消 / 驳回不算** ——
 * 与日限额那段的状态集合同一个口径(资金已在建单时冻结,只有退回的才不算)。
 */
export const ACKNOWLEDGED_WITHDRAWAL_STATUSES = ['PENDING', 'PROCESSING', 'COMPLETED'] as const;

/**
 * 该玩家**已认可**的收款地址键集合(在未失败 / 未取消 / 未驳回的提现里用过)。
 *
 * **一次查出来,不逐行查**:地址簿列表要判每一行,逐行查是 N 次往返。
 * 查询按 `addresses` 收窄(提现闸传一个、列表传地址簿全部),所以行数由地址簿大小封顶,
 * 不会随玩家的提现笔数长。
 *
 * ⚠️ 键走 `addressKey`(EVM 不分大小写),而 SQL 的 `in` 是精确匹配 ——
 * 今天两侧都经 `ethers.getAddress` / `normalizeTronAddress` 规范化,所以对得上。
 * 哪天有别的写入口不规范化,漏的表现是「明明提过却又被当成新地址」。
 */
export async function acknowledgedAddressKeys(args: {
  tenantId: string; userId: string; addresses: string[];
  client?: Prisma.TransactionClient;
}): Promise<Set<string>> {
  const keys = new Set<string>();
  if (args.addresses.length === 0) return keys;
  const db = args.client ?? prisma;
  const rows = await db.transaction.findMany({
    where: {
      tenantId: args.tenantId, userId: args.userId, type: 'WITHDRAWAL',
      status: { in: [...ACKNOWLEDGED_WITHDRAWAL_STATUSES] },
      toAddress: { in: args.addresses },
      network: { not: null },
    },
    select: { toAddress: true, network: true },
    distinct: ['toAddress', 'network'],
  });
  for (const r of rows) {
    if (!r.toAddress || !r.network) continue;
    keys.add(addressKey(familyOf(r.network), r.toAddress));
  }
  return keys;
}

/** 单个地址:已认可就放行。与上面同一个查询口径,不另写 where。 */
export async function isAddressAcknowledged(args: {
  tenantId: string; userId: string; family: AddressFamily; address: string;
  client?: Prisma.TransactionClient;
}): Promise<boolean> {
  const keys = await acknowledgedAddressKeys({
    tenantId: args.tenantId, userId: args.userId, addresses: [args.address], client: args.client,
  });
  return keys.has(addressKey(args.family, args.address));
}

/**
 * 首次提现到一个没用过的新地址时,把它**记进地址簿**并返回那一行的 `createdAt`
 * —— 冷静期从「第一次提到它那一刻」起算,而库里没有别的字段承接这个时刻。
 *
 * 三条口径,少一条就会静默:
 * ① **只用 base `prisma`,绝不收事务 client** —— 写在提现事务里的话,后面任何回滚
 *    (余额不足 / 事务内日限额复检失败 / 死锁重试)都会把这个时刻一并抹掉,
 *    表现是冷静期每次重新起算、零报错;
 * ② **幂等靠唯一键 + `skipDuplicates`**,不用 `create()` + 捕获唯一冲突 ——
 *    并发提交同一个新地址只得一行,且不会把异常扔给玩家;
 * ③ **返回的是库里那一行的真实 `createdAt`**,不是调用方的 `now`:并发时这一行可能是
 *    对方刚写的,拿 `now` 算会让两个请求报出不同的开放时刻。
 */
export async function recordFirstWithdrawalAddress(args: {
  tenantId: string; userId: string; family: AddressFamily; address: string;
}): Promise<Date> {
  await prisma.withdrawalAddress.createMany({
    data: [{
      tenantId: args.tenantId, userId: args.userId, family: args.family,
      address: args.address, label: AUTO_RECORDED_ADDRESS_LABEL,
    }],
    skipDuplicates: true,
  });
  const row = await prisma.withdrawalAddress.findUnique({
    where: { tenantId_userId_family_address: { tenantId: args.tenantId, userId: args.userId, family: args.family, address: args.address } },
    select: { createdAt: true },
  });
  // 写完读不回来说明这一行根本没落地(或被并发删掉)—— 没有起算点就不许放行。
  if (!row) throw new AddressError('收款地址没能记入地址簿');
  return row.createdAt;
}

/** 地址簿列表的一行:原始字段 + 冷静期状态(服务端按租户时区算好)。 */
export interface AddressBookRow {
  id: string; family: string; address: string; label: string | null; createdAt: Date;
  /** 仍在冷静期内(未认可且没到开放时刻)—— 自动记入的与手动绑定的一视同仁。 */
  cooling: boolean;
  /** 「冷静期中,将于 X 可用」;不在冷静期为 null。**服务端格式化**,与拒绝话术同一个函数。 */
  coolingLabel: string | null;
}

/**
 * 玩家的地址簿 + 每行的冷静期状态。
 *
 * 「已认可」**一次查出来**(`acknowledgedAddressKeys` 传整份地址),不逐行查;
 * 时刻**服务端格式化**(租户时区),玩家端不自己算 —— 客户端算的话会与拒绝话术漂。
 */
export async function listAddressBook(tenant: Tenant, userId: string): Promise<AddressBookRow[]> {
  const rows = await listAddresses(tenant.id, userId);
  const cfg = parseWithdrawalConfig(tenant.config);
  const acked = await acknowledgedAddressKeys({
    tenantId: tenant.id, userId, addresses: rows.map((r) => r.address),
  });
  const now = new Date();
  const tz = tenantTzOffsetMin(tenant);
  return rows.map((r) => {
    const st = addressCoolingState({
      cooldownHours: cfg.addressCooldownHours,
      acknowledged: acked.has(addressKey(r.family, r.address)),
      createdAt: r.createdAt, now,
    });
    return { ...r, cooling: st.cooling, coolingLabel: st.openAt ? addressCoolingLabel(st.openAt, tz) : null };
  });
}

/**
 * 这个地址是不是**本租户的内部充值地址**(2026-09-03 审查 G3/G4,用户拍板立堵)。
 *
 * ── 它堵的资损环 ─────────────────────────────────────────────────────────
 * 提现提交与地址簿此前都不拦「收款地址 = 本站充值地址」,而入账逻辑按
 * 「打进充值地址的转账」认钱、不看是谁发的 —— 于是:提现 $100 到自己的充值地址
 * → 金库打款 → 扫链把这笔当充值再入账 $100 → 玩家余额复原、平台白付手续费,
 * **且入账会触发充值奖励**(首充/复充活动挂在入账事件上)→ 循环提现 = 无限薅奖励。
 * 按**本租户全部**充值地址拦(不只本人的):提到别人的充值地址同样会变成
 * 「给那个玩家充值 + 触发他的奖励」。
 *
 * 集合 = `DepositAddress`(已分配的) ∪ **两个家族的 0 号校验地址**(ADR-44:
 * 0 号兼作第一个玩家的充值地址 —— 它在被分配**之前**不在表里,漏了它,
 * 把 0 号登记成国库(G4)= 归集变成给未来第一个玩家充值)。
 * EVM 比较不分大小写(库里是 checksum 形态),TRON base58 精确。
 */
export async function internalDepositAddressReason(
  tenantId: string, family: AddressFamily, normalizedAddress: string,
): Promise<string | null> {
  const hit = await prisma.depositAddress.findFirst({
    where: {
      tenantId, family,
      address: family === 'EVM' ? { equals: normalizedAddress, mode: 'insensitive' } : normalizedAddress,
    },
    select: { id: true },
  });
  if (hit) return '这是本站的充值地址,不能用作收款地址(转进去会被当成一笔新充值)';
  const t = await prisma.tenant.findUnique({ where: { id: tenantId } });
  const cfg = ((t?.config as Record<string, unknown>)?.custody ?? {}) as { evm?: { address0?: string }; tron?: { address0?: string } };
  const addr0 = family === 'EVM' ? cfg.evm?.address0 : cfg.tron?.address0;
  if (addr0 && (family === 'EVM' ? addr0.toLowerCase() === normalizedAddress.toLowerCase() : addr0 === normalizedAddress)) {
    return '这是本站的 0 号派生地址(未来玩家的充值地址),不能用作收款地址';
  }
  return null;
}

export async function addAddress(args: {
  tenantId: string; userId: string; family: AddressFamily; address: string; label?: string | null;
}) {
  const address = normalizeByFamily(args.family, args.address);
  // 充值地址不许进地址簿(G3):绑定和提交两道门都拦 —— 只拦提交的话,
  // 绑定成功给了玩家「这个地址可用」的确认,拒绝出现在最后一步体验最差。
  const internal = await internalDepositAddressReason(args.tenantId, args.family, address);
  if (internal) throw new AddressError(internal);
  // 收款地址黑名单(2026-09-21 T51,PRD §3.2 第二道门):与上面那道同形、同位置 ——
  // 只拦提交的话,绑定成功给了玩家「这个地址可用」的确认,拒绝出现在最后一步体验最差。
  // 话术不透露「黑名单」三个字;提现闸(`withdrawals.assertWithdrawalLimits`)是第一道,共用同一句。
  if (await findBlockedAddress({ tenantId: args.tenantId, family: args.family, address })) {
    throw new AddressError(BLOCKED_ADDRESS_PLAYER_MESSAGE);
  }
  const label = (args.label ?? '').trim().slice(0, 40) || null;
  try {
    return await prisma.withdrawalAddress.create({
      data: { tenantId: args.tenantId, userId: args.userId, family: args.family, address, label },
      select: { id: true, family: true, address: true, label: true, createdAt: true },
    });
  } catch (e) {
    // Unique (tenantId,userId,family,address) → already bound.
    if (e && typeof e === 'object' && 'code' in e && (e as { code?: string }).code === 'P2002') {
      throw new AddressError('该地址已在地址簿中');
    }
    throw e;
  }
}

export async function removeAddress(tenantId: string, userId: string, id: string): Promise<boolean> {
  // Scope by tenant+user so a player can only delete their own.
  const res = await prisma.withdrawalAddress.deleteMany({ where: { id, tenantId, userId } });
  return res.count > 0;
}

/**
 * 白名单**成员资格**。放行返回 null,拒绝返回给玩家看的原因。
 * 租户没开 `whitelistOnly` 时整条不判(返回 null)。
 *
 * ⚠️ **这个函数在全仓只有一个调用点**(`api/wallet/withdraw/route.ts`)。
 * 2026-09-20 T53 把里面的冷静期那一段搬走了 —— **搬的是那一段,不是这个调用**:
 * 照「冷静期不在这儿了所以删掉调用」做,会让**白名单整条消失**(开了白名单的租户,
 * 玩家能提到任何地址),而 typecheck 与单测一条都不会红。
 * 守卫 `test/withdrawalAddressCooldown.test.ts` 钉着这个调用还在。
 */
export async function assertWithdrawableTo(
  tenant: Tenant, userId: string, family: AddressFamily, normalizedAddress: string,
): Promise<string | null> {
  const cfg = parseWithdrawalConfig(tenant.config);
  if (!cfg.whitelistOnly) return null;
  const bound = await prisma.withdrawalAddress.findUnique({
    where: { tenantId_userId_family_address: { tenantId: tenant.id, userId, family, address: normalizedAddress } },
    select: { id: true },
  });
  if (!bound) return '该地址不在你的提现白名单中,请先在地址簿绑定';
  return null;
}
