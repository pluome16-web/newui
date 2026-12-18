import 'server-only';
import { ethers } from 'ethers';
import type { DepositNetwork, Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { treasuryAddressSet, tenantRpcUrl, liveNetworks, tenantTronApiKey, sweepAlertUsd } from './custody';
import { fundedDepositTargets } from './fundedAddresses';
import {
  verifyPendingSweeps, backfillSweeps, countUnackedMismatches,
  defaultSweepReceiptFetcher, defaultSweepChainScanner,
  type SweepReceiptFetcher, type SweepChainScanner,
} from './sweepVerify';
import { writeDailyChainSnapshot } from './sweepByChain';
import type { ChainScanDetail } from './sweepByChainSpec';
import { networkConfig, familyOf } from './networks';
import { usdCentsFromBaseUnits, payoutBaseUnits } from './fundsMath';
import { tronToHex20 } from './tronRead';
import { tronThrottle } from './tronRate';
import {
  solvencyVerdict, summarizeSolvency, totalLiabilityCents, fiatDepositFacts, frozenKey, frozenTargetsFrom,
  solvencyNoticeDecision, solvencyNoticeMessage, SOLVENCY_NOTICE_SENDER,
  type TenantSolvencyFacts, type SolvencyVerdict, type FrozenAssetLine, type SolvencyNoticeFacts,
  type SolvencyNoticeKind, type SolvencyConclusion,
} from './solvencySpec';
import { reportCondition } from './opsAlert';
import { listPermissionHolders } from './permissionHolders';
import { sendToOperator } from './notifications';
import type { OpsAlert } from './opsAlertSpec';
import { ACCOUNT_CURRENCY } from './money';
import { UNCLOSED_RECON_EXCEPTION_STATUSES } from './reconExceptionSpec';
import { payoutFundsShortfall, PAYOUT_FEE_CAP } from './payoutRetrySpec';
import { FROZEN_WITHDRAWAL_STATUSES } from './withdrawNotice';
import { DomainError } from './domainError';

/**
 * 偿付能力核对的**执行层**(判据在 `solvencySpec.ts`,无 IO、可测)。批五(2026-08-25)。
 *
 * 资产口径 = **国库地址**(签名器自报 ∪ 租户登记)**∪ 真入过账的充值地址**
 * 在各启用网络上的稳定币余额,**减去被发行方冻结的那部分**(2026-09-28 D-570 ③,单列「冻结资产」)。
 * 负债口径与四种结论见 `solvencySpec.ts` 文件头(PRD reconciliation-system §3.15)。
 *
 * ── 为什么充值地址从"不算"改成"算"(2026-09-01 盘点 F4)────────────────────
 * 原来刻意不算,理由是"地址数与玩家数同阶,十万个地址逐轮查余额会打爆节点配额",
 * 并声称漏算它是**保守方向**。但那个保守带来了一个更坏的后果:
 * **租户只要不归集,资产就接近 0、负债是真的 → 永远判为资不抵债**,而且没有容差。
 * 那正是本项目自己写过的最坏形态 ——「一页里有一行永远红的,整页就没人看了」,
 * 真的资不抵债发生时会被当成常见的那一条红。
 *
 * 配额问题用**缩小扫描面**解决,而不是放弃这一半:只查**真的收到过钱**的地址
 * (`DepositOrder.status = CREDITED` 用过的那些)—— 那是**实际充值者**的量级,
 * 比注册用户小一个数量级,而从没入过账的地址本来也不会有余额。
 * 频率同时从每小时改成**每天一次**(见 `scheduler.ts`)。
 *
 * 副产品:这一遍拿到的充值地址余额合计**就是「还没归集的钱」**(盘点 F6 的上半),
 * 一并带出去给对账页显示。
 *
 * 取数函数**可注入**:E2E 用桩把"链上有多少钱"变成可控事实 —— 真实取数打外网,
 * 在测试里既慢又不可断言。
 */

export type BalanceFetcher = (args: {
  network: DepositNetwork;
  tokenContract: string;
  address: string;
  rpcUrl: string | null;
  tronApiKey: string | null;
  /**
   * **可选:按指定块读**(T8d 地址余额筛查 D04 用,战役「对账优化」)。不传 = 读最新块,
   * 偿付那一轮与出款资金预警都不传,行为逐字不变。只对 EVM 有意义(`eth_call` 带块号);
   * TRON 的常量调用不能指定块,传了就抛错 —— 调用方必须自己按「读取时刻 − 缓冲」对齐时点,
   * 不能以为自己读到的是某个块的余额。
   */
  blockTag?: number;
}) => Promise<bigint>; // token base units

const ERC20_BALANCE_OF = '0x70a08231'; // balanceOf(address)

/** TRON 被要求按块读(见 `BalanceFetcher.blockTag`)。继承 `DomainError` 只为不撞裸抛错基线锁。 */
class BalanceAtBlockUnsupportedError extends DomainError {}

async function evmBalance(rpcUrl: string, tokenContract: string, address: string, blockTag?: number): Promise<bigint> {
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const data = ERC20_BALANCE_OF + address.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  // 不传块号时请求对象与改前逐字一致(不多出一个 `blockTag: undefined` 键)。
  const ret = await provider.call(blockTag === undefined ? { to: tokenContract, data } : { to: tokenContract, data, blockTag });
  return BigInt(ret === '0x' ? 0 : ret);
}

/** 默认取数:EVM 走 eth_call balanceOf;TRON 走 TronGrid 常量调用。 */
export const defaultBalanceFetcher: BalanceFetcher = async ({ network, tokenContract, address, rpcUrl, tronApiKey, blockTag }) => {
  const family = familyOf(network);
  if (family === 'EVM') {
    if (!rpcUrl) throw new Error(`网络 ${network} 无 RPC`);
    return evmBalance(rpcUrl, tokenContract, address, blockTag);
  }
  if (blockTag !== undefined) throw new BalanceAtBlockUnsupportedError(`网络 ${network} 的余额读不能指定块号(TronGrid 常量调用只读最新状态)`);
  // TRON:triggerconstantcontract 的 balanceOf
  const cfg = networkConfig(network);
  const base = cfg.rpcUrl || rpcUrl;
  if (!base) throw new Error(`网络 ${network} 无 TronGrid 端点`);
  const hex20 = tronToHex20(address);
  const contract41 = (() => { const h = tronToHex20(tokenContract); return h ? '41' + h : null; })();
  if (!hex20 || !contract41) throw new Error(`Tron 地址/合约无法解码`);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (tronApiKey) headers['TRON-PRO-API-KEY'] = tronApiKey;
  // **过限流闸**(2026-09-02 第二轮盘点 #4)。扫链那边早就过了,这边一直没过 ——
  // 公共 TronGrid 是 allowed_rps(1),而这里是「地址 × 币种」的背靠背循环,
  // 撞 429 之后这条链整条不计入,核对结果长期是「本轮没查到」。
  // 闸是进程内共享的那一个,不另写一份(各写一份等于没有节流)。
  await tronThrottle();
  const res = await fetch(`${base}/wallet/triggerconstantcontract`, {
    method: 'POST', headers, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      owner_address: '41' + hex20, // 任意有效 owner 即可,常量调用不签名
      contract_address: contract41,
      function_selector: 'balanceOf(address)',
      parameter: hex20.padStart(64, '0'),
    }),
  });
  if (!res.ok) throw new Error(`TronGrid HTTP ${res.status}`);
  const j = (await res.json()) as { constant_result?: string[] };
  const hex = j.constant_result?.[0];
  if (typeof hex !== 'string') throw new Error('TronGrid 返回无 constant_result');
  return BigInt('0x' + (hex || '0'));
};

/**
 * 一个租户欠玩家多少钱,拆成四块 + 一块或有负债(2026-08-31 盘点 #8;2026-09-28 PRD §3.15 / D-570 扩成四块)。
 *
 * **这是负债口径的唯一取数点** —— 偿付能力核对与对账页那张「欠玩家」统计卡
 * 都调它。各查各的话,同一个页面上两个「负债」会对不上,而两处代码单看都对。
 *
 * 全部按租户**聚合**(aggregate / 一条 SQL 出一个数),不逐行拉、不截断 —— 玩家量级上来也是常数行。
 * 单位全是 USD 分:玩家余额 / 返佣 / 奖金是结算币(`ACCOUNT_CURRENCY`)账户的最小单位,
 * 返水计数器 `RebateSettlement.*Cents` 本来就是 USD 分(返佣与奖金显式按结算币过滤,别的币种不混进来)。
 */
export async function tenantLiabilityParts(tenantId: string): Promise<{
  playerBalanceCents: bigint; pendingWithdrawalCents: bigint;
  pendingReferralCents: bigint; pendingRebateCents: bigint;
  totalCents: bigint; lockedBonusCents: bigint;
}> {
  const [bal, wd, ref, rebate, bonus] = await Promise.all([
    prisma.account.aggregate({ where: { tenantId, type: 'USER' }, _sum: { balance: true } }),
    // 「已扣未付」的口径与钱包页那张卡同源,不再造第二份。
    prisma.transaction.aggregate({
      where: { tenantId, type: 'WITHDRAWAL', status: { in: [...FROZEN_WITHDRAWAL_STATUSES] } },
      _sum: { amount: true },
    }),
    // 待领返佣:**只取正数余额**(D-570 ①)。个人负值 = 撤单冲回了已领走的佣金、欠着平台,
    // 那是他自己的欠款,不许拿来抵别的推广人的负债 —— 与 `referrals.getReferralPending` 同一判据。
    prisma.account.aggregate({
      where: { tenantId, type: 'REFERRAL', currency: ACCOUNT_CURRENCY, balance: { gt: 0n } },
      _sum: { balance: true },
    }),
    // 待领返水:不在账本,在计数器表。**先按玩家合计、再夹到 0**(与 `rebateClaim.rebateOverview` 同一判据):
    // 某一行冲正后「已领 > 计提」是那个玩家欠着,只抵他自己后来的计提,不抵别人。
    // 门槛以下的也算(D-570 ①)。一条 SQL 出一个数,不把每个玩家拉回来。
    prisma.$queryRaw<{ cents: bigint | null }[]>`
      SELECT COALESCE(SUM(GREATEST(per_user.net, 0)), 0)::bigint AS cents FROM (
        SELECT SUM("rebateCents" - "claimedCents") AS net FROM "RebateSettlement"
        WHERE "tenantId" = ${tenantId} GROUP BY "userId"
      ) AS per_user`,
    // 或有负债:锁定奖金(有条件才兑付,单列、不参与判定)。
    prisma.account.aggregate({
      where: { tenantId, type: 'BONUS', currency: ACCOUNT_CURRENCY },
      _sum: { balance: true },
    }),
  ]);
  const parts = {
    playerBalanceCents: bal._sum.balance ?? 0n,
    pendingWithdrawalCents: wd._sum.amount ?? 0n,
    pendingReferralCents: ref._sum.balance ?? 0n,
    pendingRebateCents: rebate[0]?.cents ?? 0n,
  };
  return { ...parts, totalCents: totalLiabilityCents(parts), lockedBonusCents: bonus._sum.balance ?? 0n };
}

/**
 * 法币入账事实(D-570 ②):「有没有过法币入账」+「法币累计净入金」。
 * 按状态分组聚合,判据在纯层 `fiatDepositFacts`。
 */
export async function tenantFiatDepositFacts(tenantId: string): Promise<{ hasFiatDeposits: boolean; fiatNetDepositCents: bigint }> {
  const rows = await prisma.depositOrder.groupBy({
    by: ['status'],
    where: { tenantId, method: 'FIAT', status: { in: ['CREDITED', 'REVERSED'] } },
    _count: { _all: true }, _sum: { creditedUsdCents: true },
  });
  return fiatDepositFacts(rows.map((r) => ({ status: r.status, count: r._count._all, creditedUsdCents: r._sum.creditedUsdCents ?? 0n })));
}

/**
 * 本租户被冻结的(链, 地址, 代币)—— 来自**未关闭**的 `token_frozen` 差错单(D-570 ③)。
 * 金额不从单上取(那是开单那一刻的旧数),由偿付那一轮当场读到的链上余额决定。
 */
export async function tenantFrozenTargets(tenantId: string): Promise<Set<string>> {
  const rows = await prisma.reconException.findMany({
    where: { tenantId, kind: 'token_frozen', status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] } },
    select: { theirsSnapshot: true },
  });
  return frozenTargetsFrom(rows.map((r) => r.theirsSnapshot));
}

// 「真的收到过钱的充值地址 × 网络」从 2026-09-02 起走共用件 `fundedAddresses.ts`
// (归集盘点 #6):它与归集清单接口此前各写一份同样的查询,连 distinct 少一维的
// 缺陷都各带一份 —— 收成一处后第三处写不出来。判据说明也在那边。

/** 单租户核对。取数失败绝不当 0(spec 口径)。返回值多带 `sweepScan`(地址级明细,按链快照的数据源)。 */
export async function checkTenantSolvency(
  tenant: Tenant,
  fetchBalance: BalanceFetcher,
): Promise<TenantSolvencyFacts & SolvencyVerdict & { sweepScan: ChainScanDetail[] }> {
  const sweepScan: ChainScanDetail[] = [];
  const addrs = treasuryAddressSet(tenant);
  const liab = await tenantLiabilityParts(tenant.id);
  const fiat = await tenantFiatDepositFacts(tenant.id);
  const frozenTargets = await tenantFrozenTargets(tenant.id);
  // **真入过账的充值地址**(2026-09-01 盘点 F4):扫描面按「实际充值者」收,
  // 不是按注册用户数 —— 从没入过账的地址本来也不会有余额,查它纯属浪费配额。
  const fundedRows = await fundedDepositTargets(tenant.id);
  const funded = {
    evm: [...new Set(fundedRows.filter((r) => familyOf(r.network) === 'EVM').map((r) => r.address))],
    tron: [...new Set(fundedRows.filter((r) => familyOf(r.network) === 'TRON').map((r) => r.address))],
  };

  const facts: TenantSolvencyFacts = {
    tenantId: tenant.id, slug: tenant.slug,
    assetsCents: null, frozenCents: null, frozenLines: [],
    liabilitiesCents: liab.totalCents, playerBalanceCents: liab.playerBalanceCents, pendingWithdrawalCents: liab.pendingWithdrawalCents,
    pendingReferralCents: liab.pendingReferralCents, pendingRebateCents: liab.pendingRebateCents, lockedBonusCents: liab.lockedBonusCents,
    hasFiatDeposits: fiat.hasFiatDeposits, fiatNetDepositCents: fiat.fiatNetDepositCents,
    addressesChecked: 0, fetchFailures: 0, unsweptCents: null, failedNetworks: [],
    noKnownAddresses: addrs.evm.length === 0 && addrs.tron.length === 0,
  };
  if (!facts.noKnownAddresses) {
    // ── 取数按链隔离(2026-09-02 第二轮盘点 #4)──────────────────────────────
    // 原来是一个大循环 + 一个全局 `fetchFailures`:任何一条链的任何一次超时,
    // 都会让**整个租户**本轮不下结论。规模上来之后那等于核对长期停摆
    // (而且是"天天报同一条"的停摆,最后会被人关掉)。
    //
    // 现在每条链自己成一档:成功的链的余额照进合计,失败的链**整条不计入**并把
    // 链名记下来。判定层据此把 `assetsCents` 当**下界**用(见 solvencySpec)。
    // ⚠️ 一条链内部只要有一个地址失败,**这条链整条不计入** —— 半条链的和是个
    // 比"没有"更危险的数:它看起来是个具体金额,而它少算了多少没人知道。
    let assets = 0n;
    let unswept = 0n;
    let frozen = 0n;
    const frozenLines: FrozenAssetLine[] = [];
    // **已停用但曾经收过钱的链也要算**(2026-09-02 归集盘点,用户翻案拍板):
    // 此前只扫 liveNetworks —— 租户关掉一条链,该链上已收的钱就从资产与「待归集」
    // 同时消失(钱还在链上,监控面上蒸发)。关链是「暂停收钱」,不是「弃管存量」。
    const scanNetworks = [...new Set<DepositNetwork>([
      ...liveNetworks(tenant),
      ...fundedRows.map((r) => r.network),
    ])];
    const liveSet = new Set(liveNetworks(tenant));
    for (const network of scanNetworks) {
      const cfg = networkConfig(network);
      const family = familyOf(network);
      const treasury = family === 'EVM' ? addrs.evm : addrs.tron;
      const deposits = family === 'EVM' ? funded.evm : funded.tron;
      // 国库地址与充值地址**分开记**:合计都进资产,但充值地址那一份同时是
      // 「还没归集的钱」——运营要的是这个数(F6 上半)。
      // 去重:国库地址理论上不会同时是充值地址,但真重了也只算一次。
      const seen = new Set(treasury.map((a) => a.toLowerCase()));
      const rpcUrl = tenantRpcUrl(tenant, network) ?? cfg.rpcUrl ?? null;
      const tronApiKey = tenantTronApiKey(tenant);
      let chainAssets = 0n;
      let chainUnswept = 0n;
      let chainFrozen = 0n;
      const chainFrozenLines: FrozenAssetLine[] = [];
      let chainFailures = 0;
      // 地址级明细顺带收集(PRD sweep-ops-page S1):按链待归集快照的数据源就是这一轮,
      // 不另扫一遍链 —— 「哪个地址有多少」这一层原来算完就丢了。
      const detail: ChainScanDetail = { network, failed: false, disabled: !liveSet.has(network), addresses: [] };
      for (const address of [...treasury, ...deposits.filter((a) => !seen.has(a.toLowerCase()))]) {
        const isDeposit = !seen.has(address.toLowerCase());
        facts.addressesChecked += 1;
        try {
          // **一个地址上的每个币都要查**(2026-09-01 多代币):只查一个的话资产被低估,
          // 而资产低估的方向恰恰是「假的资不抵债」—— 那正是 F4 刚修掉的那个形态。
          //
          // **国库地址与充值地址都逐币记**(2026-09-28 D-570 ③):冻结是按(地址, 代币)定的,
          // 原来只有充值地址记了逐币明细,国库地址上的冻结就扣不掉。命中冻结目标的那个币
          // 本轮读到多少就挪多少进「冻结资产」,不进可用资产;每个读数只判一次,
          // 所以同一(地址, 代币)开了几张单都只扣一次。
          let cents = 0n;
          let addrFrozen = 0n;
          const addrFrozenLines: FrozenAssetLine[] = [];
          const tokens: Array<{ symbol: string; cents: bigint }> = [];
          for (const tk of cfg.tokens) {
            const base = await fetchBalance({
              network, tokenContract: tk.contract, address, rpcUrl, tronApiKey,
            });
            const c = usdCentsFromBaseUnits(base, tk.decimals);
            cents += c;
            if (c > 0n) tokens.push({ symbol: tk.symbol, cents: c });
            if (frozenTargets.has(frozenKey(network, address, tk.contract))) {
              addrFrozen += c;
              addrFrozenLines.push({ network, address, tokenContract: tk.contract, symbol: tk.symbol, cents: c });
            }
          }
          chainAssets += cents - addrFrozen;
          chainFrozen += addrFrozen;
          chainFrozenLines.push(...addrFrozenLines);
          if (isDeposit) {
            chainUnswept += cents;
            if (cents > 0n) detail.addresses.push({ address, cents, tokens });
          }
        } catch {
          chainFailures += 1;
        }
      }
      if (chainFailures > 0) {
        facts.fetchFailures += chainFailures;
        facts.failedNetworks.push(cfg.label);
        // 半条链的和比"没有"更危险 —— 快照同口径:整条标失败、保留旧数(没查到 ≠ 0)
        sweepScan.push({ network, failed: true, failReason: `本轮 ${chainFailures} 个地址没查到`, disabled: detail.disabled, addresses: [] });
      } else {
        assets += chainAssets;
        unswept += chainUnswept;
        frozen += chainFrozen;
        frozenLines.push(...chainFrozenLines);
        sweepScan.push(detail);
      }
    }
    // 查到多少算多少 —— 但**失败绝不当 0**:哪几条链没查到记在 `failedNetworks` 里,
    // 判定层拿它决定这个数是"完整值"还是"下界"。
    facts.assetsCents = assets;
    facts.unsweptCents = unswept;
    facts.frozenCents = frozen;
    facts.frozenLines = frozenLines;
  }
  const verdict = solvencyVerdict(facts);
  return { ...facts, ...verdict, sweepScan };
}

export type NativeBalanceFetcher = (args: {
  network: DepositNetwork; address: string; rpcUrl: string | null; tronApiKey: string | null;
}) => Promise<bigint>; // 原生币最小单位(wei / sun)

/** 默认原生币取数:EVM eth_getBalance;TRON getaccount.balance。 */
export const defaultNativeBalanceFetcher: NativeBalanceFetcher = async ({ network, address, rpcUrl, tronApiKey }) => {
  const family = familyOf(network);
  if (family === 'EVM') {
    if (!rpcUrl) throw new Error(`网络 ${network} 无 RPC`);
    return new ethers.JsonRpcProvider(rpcUrl).getBalance(address);
  }
  const cfg = networkConfig(network);
  const base = cfg.rpcUrl || rpcUrl;
  if (!base) throw new Error(`网络 ${network} 无 TronGrid 端点`);
  const hex20 = tronToHex20(address);
  if (!hex20) throw new Error('Tron 地址无法解码');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (tronApiKey) headers['TRON-PRO-API-KEY'] = tronApiKey;
  await tronThrottle();
  const res = await fetch(`${base}/wallet/getaccount`, {
    method: 'POST', headers, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ address: '41' + hex20, visible: false }),
  });
  if (!res.ok) throw new Error(`TronGrid HTTP ${res.status}`);
  const j = (await res.json()) as { balance?: number };
  return BigInt(j.balance ?? 0);
};

/**
 * 金库出款资金前瞻核对(PRD payout-reliability §3.5 预警层)。
 * 口径:**只算 QUEUED**(S5,SENT 已广播不再占余额);原生币按「笔数 × 单笔手续费上限」,
 * 出款币按「应付净额合计」,判定在 `payoutRetrySpec.payoutFundsShortfall`(纯层)。
 * 取数失败的链**不下结论**(既不报也不清 —— 与偿付核对同一条铁律:没查到 ≠ 0)。
 */
export async function checkPayoutFunds(
  tenant: Tenant,
  fetchBalance: BalanceFetcher,
  fetchNative: NativeBalanceFetcher,
): Promise<{ shortfalls: string[]; checkedNetworks: number; failedNetworks: number }> {
  const queued = await prisma.transaction.findMany({
    where: { tenantId: tenant.id, type: 'WITHDRAWAL', payoutStatus: 'QUEUED', network: { not: null } },
    select: { network: true, amount: true, metadata: true, payoutTokenContract: true },
  });
  const shortfalls: string[] = [];
  let checkedNetworks = 0;
  let failedNetworks = 0;
  if (queued.length === 0) return { shortfalls, checkedNetworks, failedNetworks };
  const addrs = treasuryAddressSet(tenant);
  // 按(网络 × 出款币合约)聚需求 —— 同一条链上不同币各比各的。
  const byNet = new Map<DepositNetwork, { count: number; byContract: Map<string, bigint> }>();
  for (const q of queued) {
    if (!q.network || !q.payoutTokenContract) continue; // 历史行(未钉币)不参与预警,已有 noteMissingPinnedToken 留痕
    const meta = (q.metadata as Record<string, unknown>) ?? {};
    const netCents = meta.netCents ? BigInt(meta.netCents as string) : q.amount;
    const cfg = networkConfig(q.network);
    const tk = cfg.tokens.find((t) => t.contract.toLowerCase() === q.payoutTokenContract!.toLowerCase());
    if (!tk) continue;
    const baseUnits = payoutBaseUnits(netCents, tk.decimals); // 与派单同一换算,不再手拼
    const g = byNet.get(q.network) ?? { count: 0, byContract: new Map<string, bigint>() };
    g.count += 1;
    g.byContract.set(q.payoutTokenContract, (g.byContract.get(q.payoutTokenContract) ?? 0n) + baseUnits);
    byNet.set(q.network, g);
  }
  for (const [network, demand] of byNet) {
    const family = familyOf(network);
    const treasury = family === 'EVM' ? addrs.evm : addrs.tron;
    if (treasury.length === 0) { shortfalls.push(`${network}:有 ${demand.count} 笔待打款但没有已知金库地址(签名器没在跑或国库未登记)`); continue; }
    const rpcUrl = tenantRpcUrl(tenant, network) ?? networkConfig(network).rpcUrl ?? null;
    const tronApiKey = tenantTronApiKey(tenant);
    try {
      let native = 0n;
      for (const a of treasury) native += await fetchNative({ network, address: a, rpcUrl, tronApiKey });
      for (const [contract, needBase] of demand.byContract) {
        let token = 0n;
        for (const a of treasury) token += await fetchBalance({ network, tokenContract: contract, address: a, rpcUrl, tronApiKey });
        const lack = payoutFundsShortfall({
          family, queuedCount: demand.count, queuedNetBaseUnits: needBase,
          nativeBalance: native, tokenBalance: token,
        });
        if (lack) shortfalls.push(`${network}:${lack}`);
      }
      checkedNetworks += 1;
    } catch {
      failedNetworks += 1; // 没查到不下结论
    }
  }
  return { shortfalls, checkedNetworks, failedNetworks };
}

/**
 * 写本轮快照,**同一个事务里**取回写之前的旧值(2026-09-28 T13b:结论变化才给租户运营发信,比较要用旧值)。
 *
 * 为什么不是「先 findUnique 再 upsert」:两轮并发(调度器租约过期后撞上一轮还没跑完的)时,两边会读到
 * 同一个旧值、各发一遍信。这里先占位(`ON CONFLICT DO NOTHING`)再 `FOR UPDATE` 读旧值再覆盖 ——
 * 后到的那一轮会等前一轮提交,读到的「旧值」就是前一轮刚写的新值,结论相同 → 不发。**只发一次的保证是这把行锁。**
 * 占位的空串只在本事务内可见,提交前已被覆盖。写失败返回 `written: false`:调用方**不发信**
 * (快照没写进去,下一轮还会拿同一个旧值比,那时再发;先发的话下一轮会再发一遍)。
 */
async function swapSolvencySnapshot(key: string, payload: string): Promise<{ written: true; prev: string | null } | { written: false }> {
  try {
    const prev = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO "SystemState" ("key", "value", "updatedAt") VALUES (${key}, '', now()) ON CONFLICT ("key") DO NOTHING`;
      const rows = await tx.$queryRaw<{ value: string }[]>`SELECT "value" FROM "SystemState" WHERE "key" = ${key} FOR UPDATE`;
      await tx.$executeRaw`UPDATE "SystemState" SET "value" = ${payload}, "updatedAt" = now() WHERE "key" = ${key}`;
      return rows[0]?.value ?? '';
    });
    return { written: true, prev: prev === '' ? null : prev };
  } catch {
    return { written: false };
  }
}

/** 发信函数的形状(= `notifications.sendToOperator`)。只为 E2E 注入一次失败而可替换。 */
export type SolvencyNoticeSender = (args: { tenantId: string; operatorId: string; senderLabel: string; title: string; body: string }) => Promise<unknown>;

/**
 * 给本租户持 `recon.manage` 的运营逐人发一条偿付结论变化的站内信(先例 `cryptoBalanceScreen` 批量熔断)。
 * 逐人 try/catch:一个人发不出去不打断其余人,也不打断下一个租户;**失败条数交给调用方计进 summary**
 * (`cronDegraded` 据此变黄)。**失败不重发**:下一轮结论不变就不会再发 —— 已知取舍(D-579),写在 flows。
 * 取收件人名单本身失败时,这一租户记 1 条失败(不知道该发几条,至少让黄灯亮)。
 */
async function notifySolvencyChange(
  tenantId: string, kind: SolvencyNoticeKind, prev: SolvencyConclusion | null, facts: SolvencyNoticeFacts, send: SolvencyNoticeSender,
): Promise<{ sent: number; failed: number; recipients: number; firstError: string | null }> {
  let holders: Array<{ id: string }>;
  try {
    holders = await listPermissionHolders(tenantId, 'recon.manage');
  } catch (e) {
    return { sent: 0, failed: 1, recipients: 0, firstError: `取收件人失败:${e instanceof Error ? e.message : String(e)}` };
  }
  const msg = solvencyNoticeMessage(kind, prev, facts);
  let sent = 0;
  let failed = 0;
  let firstError: string | null = null;
  for (const h of holders) {
    try {
      await send({ tenantId, operatorId: h.id, senderLabel: SOLVENCY_NOTICE_SENDER, title: msg.title, body: msg.body });
      sent += 1;
    } catch (e) {
      failed += 1;
      firstError ??= e instanceof Error ? e.message : String(e);
      console.error(`[solvency-notice] 租户 ${tenantId} 运营 ${h.id} 站内信没发出去(不重发):`, firstError);
    }
  }
  return { sent, failed, recipients: holders.length, firstError };
}

/**
 * 全租户一轮。结果写 SystemState(`solvency:<tenantId>`,对账页读),
 * 资不抵债走告警通道(critical,恢复自动清)。
 * 结论与上一轮不同时给本租户对账运营发站内信(T13b,判定在 `solvencySpec.solvencyNoticeDecision`)。
 */
export async function runSolvencyCheck(
  fetchBalance: BalanceFetcher = defaultBalanceFetcher,
  // 归集验真/补录的取数面同样可注入(E2E 用桩,与 fetchBalance 同一理由)。
  fetchSweepReceipt: SweepReceiptFetcher = defaultSweepReceiptFetcher,
  sweepScanner: SweepChainScanner = defaultSweepChainScanner,
  fetchNative: NativeBalanceFetcher = defaultNativeBalanceFetcher,
  /**
   * **只 E2E 用**(与 `chainEvidence.runChainEvidenceSweep` 同名同用途):`onlyTenantIds` 只跑这几个租户
   * (共享测试库上不许替别的会话的租户写 `solvency:` / 归集快照,L-189);`reportConditionFn` 让 E2E
   * 看得见「资不抵债」那条告警条件。调度器不传,行为不变。
   */
  opts: {
    onlyTenantIds?: string[]; reportConditionFn?: (alert: OpsAlert, failing: boolean) => Promise<unknown>;
    /** **只 E2E 用**:替换发信函数(注入一次发送失败)。调度器不传 = `sendToOperator`。 */
    sendNoticeFn?: SolvencyNoticeSender;
  } = {},
) {
  const tenants = await prisma.tenant.findMany({
    where: { status: 'ACTIVE', ...(opts.onlyTenantIds ? { id: { in: opts.onlyTenantIds } } : {}) },
  });
  const report = opts.reportConditionFn ?? reportCondition;
  const verdicts: SolvencyVerdict[] = [];
  const sweepSummary = { verified: 0, mismatched: 0, backfilled: 0, scanFailures: 0, errors: 0 };
  const sendNotice = opts.sendNoticeFn ?? sendToOperator;
  // 站内信计数(T13b)。`noticesFailed > 0` → `cronDegraded` 的 solvency-check 变黄(发信失败不重发,只能靠这里被看见)。
  const notices = { noticesSent: 0, noticesFailed: 0, noticeTenantsNoRecipient: 0, noticeFirstError: null as string | null };
  for (const t of tenants) {
    const r = await checkTenantSolvency(t, fetchBalance);
    verdicts.push({ level: r.level, unverifiedReason: r.unverifiedReason, detail: r.detail });
    // 快照多存分项(2026-09-28 D-570):负债四块 + 或有负债 + 冻结资产(合计与明细)+ 法币净入金。
    // `assetsCents` 是**可用资产**(已扣冻结);级别只有 ok / insolvent / unverified 三个,核不了的原因在 `unverifiedReason`。
    const payload = JSON.stringify({
      at: new Date().toISOString(), level: r.level, unverifiedReason: r.unverifiedReason, detail: r.detail,
      assetsCents: r.assetsCents?.toString() ?? null, liabilitiesCents: r.liabilitiesCents.toString(),
      playerBalanceCents: r.playerBalanceCents.toString(),
      pendingWithdrawalCents: r.pendingWithdrawalCents.toString(),
      pendingReferralCents: r.pendingReferralCents.toString(),
      pendingRebateCents: r.pendingRebateCents.toString(),
      lockedBonusCents: r.lockedBonusCents.toString(),
      frozenCents: r.frozenCents?.toString() ?? null,
      frozenLines: r.frozenLines.map((l) => ({ ...l, cents: l.cents.toString() })),
      fiatNetDepositCents: r.fiatNetDepositCents.toString(),
      hasFiatDeposits: r.hasFiatDeposits,
      // 「还没归集的钱」——对账页单独显示一格(盘点 F6 上半)。
      unsweptCents: r.unsweptCents?.toString() ?? null,
      addressesChecked: r.addressesChecked,
      // 哪几条链没查到(2026-09-02 #4)。带出来页面才说得清「这个资产数是完整值还是下界」——
      // 不带的话,partial 的金额和完整的金额在页面上长得一模一样。
      failedNetworks: r.failedNetworks,
    });
    // 先写本轮快照,同一事务里取回写之前的旧值;写失败不打断下一个租户,也不发信(见 swapSolvencySnapshot)。
    const snap = await swapSolvencySnapshot(`solvency:${t.id}`, payload);
    if (snap.written) {
      const prevSnapshot = (() => {
        try { return snap.prev ? JSON.parse(snap.prev) as { level?: unknown; unverifiedReason?: unknown } : null; } catch { return null; }
      })();
      const decision = solvencyNoticeDecision(prevSnapshot, r);
      if (decision) {
        const n = await notifySolvencyChange(t.id, decision.kind, decision.prev, r, sendNotice);
        notices.noticesSent += n.sent;
        notices.noticesFailed += n.failed;
        if (n.recipients === 0 && n.failed === 0) notices.noticeTenantsNoRecipient += 1;
        notices.noticeFirstError ??= n.firstError;
      }
    }
    // 按链待归集快照(PRD sweep-ops-page S1):这一轮逐地址查过的数顺带落盘,
    // 成为全站「待归集」的唯一展示源(新页 / 对账页 / 平台列都读它)。
    await writeDailyChainSnapshot(t.id, r.sweepScan, new Date().toISOString())
      .catch(() => { /* 快照写失败只影响展示,不打断核对轮;旧快照仍在 */ });
    await report(
      {
        key: `solvency:${t.slug}`, severity: 'critical',
        title: `租户 ${t.slug} 链上资产不足以覆盖玩家负债`, detail: r.detail,
      },
      r.level === 'insolvent',
    ).catch(() => {});
    // 待归集超阈值提醒(2026-09-02 归集盘点 #9):归集是租户手动跑的工具,没有心跳 ——
    // 「忘了跑」唯一的痕迹就是这个数一直涨。阈值三态见 `custody.sweepAlertUsd`
    // (不配 = 平台默认 $1000,0 = 关闭);恢复(归完了/低于阈值)自动清。
    // ⚠️ 本轮没查到(unsweptCents 为 null)时**不动告警**:既不误报也不误清 ——
    // 拿「没查到」当「没钱了」去清告警,和拿它当 0 去报,是同一个错误的两个方向。
    if (r.unsweptCents !== null) {
      const thresholdUsd = sweepAlertUsd(t);
      // 阈值关成 0 也要**照常调**(failing=false):否则「先响后关阈值」会留一条永远清不掉的告警。
      const firing = thresholdUsd > 0 && r.unsweptCents >= BigInt(thresholdUsd) * 100n;
      await reportCondition(
        {
          key: `sweep-backlog:${t.slug}`, severity: 'warn',
          title: `租户 ${t.slug} 待归集资金已超 $${thresholdUsd}`,
          detail: `还有 $${(r.unsweptCents / 100n).toString()} 散在玩家充值地址上没有归集进国库 —— 按链明细见后台「资金归集」页;归集在租户机器上跑 npm run sweep:signer(加 --apply 才真的广播)。`,
        },
        firing,
      ).catch(() => {});
    }
    // ── 金库出款资金前瞻预警(PRD payout-reliability §3.5)────────────────────
    // 手续费/出款币耗尽是小时级故障,即时层由签名器预检 + STALLED 链路承载(S4);
    // 这里是每日一次的前瞻核对:队列的钱明天还发不发得出去。
    try {
      const pf = await checkPayoutFunds(t, fetchBalance, fetchNative);
      // 取数全失败(checked=0 且 failed>0)不动告警 —— 没查到 ≠ 没钱。
      if (pf.checkedNetworks > 0 || pf.shortfalls.length > 0 || (pf.failedNetworks === 0)) {
        await reportCondition(
          {
            key: `payout-funds:${t.slug}`, severity: 'warn',
            title: `租户 ${t.slug} 金库余额不够付完待打款队列`,
            detail: `${pf.shortfalls.join(';')} —— 出款前请向金库补币(缺原生币付不了手续费,缺出款币付不了本金);补足前签名器预检会拦下并计次。`,
          },
          pf.shortfalls.length > 0,
        ).catch(() => {});
      }
    } catch { /* 预警失败不打断核对轮 */ }

    // ── 归集回报的链上验真 + 补录(PRD 2026-09-02-sweep-chain-verify)────────────
    // 挂在这一轮而不另起任务:同租户同链的 RPC 上下文就在手边。
    // 单租户失败不拖垮整轮;失败**留了痕**(PENDING 行不消 → 对账页「N 笔待验真」
    // 一直显示,补录游标停在断点),不是静默失败。
    try {
      const v = await verifyPendingSweeps(t, fetchSweepReceipt);
      const b = await backfillSweeps(t, sweepScanner);
      sweepSummary.verified += v.verified;
      sweepSummary.mismatched += v.mismatched;
      sweepSummary.backfilled += b.backfilled;
      sweepSummary.scanFailures += v.skipped + b.failures;
    } catch (e) {
      sweepSummary.errors += 1;
      console.error(`[sweep-verify] 租户 ${t.slug} 本轮失败:`, e instanceof Error ? e.message : e);
    }
    // 验真失败(MISMATCH)不会自愈 —— 告警亮到运营在对账页「已核实,知悉」为止(R3)。
    // 不挂在「本轮新增」上:挂新增的话,响过一次没人看就永远安静了。
    const unacked = await countUnackedMismatches(t.id).catch(() => 0);
    await reportCondition(
      {
        key: `sweep-verify:${t.slug}`, severity: 'warn',
        title: `租户 ${t.slug} 有归集回报与链上对不上`,
        detail: `${unacked} 笔归集回报未通过链上验真(金额/收款方与链上不符,或链上没有这笔交易)—— 去「资金归集」页逐笔核对处置;若签名器密钥可能泄露,先换密钥。`,
      },
      unacked > 0,
    ).catch(() => {});
  }
  return { tenants: tenants.length, sweep: sweepSummary, ...summarizeSolvency(verdicts), ...notices };
}
