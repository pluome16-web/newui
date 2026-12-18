import type { DepositNetwork } from '@prisma/client';
import { ALL_NETWORK_SPECS } from './networkSpec';
import { SGPAY_FIAT_ADAPTER } from './fiatAdapters/sgpay';

/**
 * **通道对账能力声明**(战役「对账优化」T7a,PRD `docs/prd/2026-09-22-reconciliation-system.md`
 * §2.0.1)。纯数据 + 类型,无 IO,无 `server-only` —— 取数定时任务、以后的健康/通道页、
 * `docs:sync` 都读同一份,不许各自另抄一遍能力矩阵。
 *
 * **真实读者**(§2.7 实施约束 2):取数定时任务只对 `detailEnumeration && evidenceImpl ===
 * 'SAME_SOURCE'` 的网络跑。没实现的网络不跑,并在任务结果里列为「未接入对账」——
 * **不许**当成「无异常」(那是「跑了没出错」与「压根没跑」两件事,后者不告诉任何人)。
 *
 * **守卫**(§2.7 约束 2「没填声明的对象不许启用对账」):`Record<DepositNetwork, …>` 这个
 * 类型本身就是判据 —— TypeScript 要求字面量把枚举的每个成员都填全,新增一条
 * `DepositNetwork` 而漏填这里会直接编译不过(`npm run typecheck` 红),不需要另外一条
 * 运行时守卫才能"发现"。`test/reconChannelCapability.test.ts` 另外钉一条运行时事实
 * (与 `ALL_NETWORK_SPECS` 的键集合一致),防的是"这份 Record 之外还有第二份手抄清单"
 * 那一类漂移,不是防漏填 —— 漏填这件事编译期已经挡死了。
 */

/** 本期取数实现状态。`SAME_SOURCE` = 同源核对已实现(本卡 TRON);`NOT_IMPLEMENTED` = 未接入对账。 */
export type EvidenceImplStatus = 'SAME_SOURCE' | 'NOT_IMPLEMENTED';

/**
 * **第三方独立取数是否已实现**(战役「对账优化」T7b,D-523 第 8 条)。与上面的
 * `EvidenceImplStatus` 是两条不同的轴——`evidenceImpl` 答的是"这条链有没有接入对账"
 * (同源即可),`thirdPartyImpl` 答的是"除了同源,这条链有没有一个真正独立的第二数据源"。
 * `IMPLEMENTED` = 取数层能选用第三方(选源与回落:TRON 见 `chainEvidence.ts`,EVM 见 `chainEvidenceEvm.ts`);
 * `NOT_IMPLEMENTED` = 只有同源,不管租户填没填 key 都不会被选用。
 */
export type ThirdPartyImplStatus = 'IMPLEMENTED' | 'NOT_IMPLEMENTED';

export interface ChannelCapability {
  network: DepositNetwork;
  /** 逐笔查询:能不能按单笔交易号/哈希查一笔的状态。 */
  perTxQuery: boolean;
  /** 账单 / 明细下载(明细枚举):能不能按地址/时间枚举一段区间内的全部转账。 */
  detailEnumeration: boolean;
  /** 余额查询:能不能查某个地址此刻(或指定块)的余额。 */
  balanceQuery: boolean;
  /** 推送回调:对方会不会主动推事件过来。链上通道恒为 false(我们是被动查询方)。 */
  pushCallback: boolean;
  /** 退款 / 拒付通知:对方有没有这类通知。链上通道恒为 false(链上转账没有"拒付"概念)。 */
  refundNotice: boolean;
  /** 日切口径。链上按区块/时间戳,没有银行式的"日切时区"概念,固定为 null。 */
  dayCutoff: null;
  /** 本期取数实现状态 —— 见文件头「真实读者」。 */
  evidenceImpl: EvidenceImplStatus;
  /** 第三方独立取数是否已实现(T7b)。 */
  thirdPartyImpl: ThirdPartyImplStatus;
}

/**
 * TRON 主网与 Nile 测试网、Ethereum、Arbitrum One、Arbitrum Sepolia(测试网)**都**标
 * `SAME_SOURCE`(2026-09-27 T7e:同源取数扩到 EVM 家族——`ChainEvidenceEvm.ts` 实现了
 * `eth_getLogs` 按区块区间 + 地址 topic 过滤的同源取数)。测试网(NILE / ARBITRUM_SEPOLIA)
 * 各自都要标 `SAME_SOURCE`——E2E 需要能在测试网上跑,它们必须有一行真实声明,
 * 不能只在测试代码里临时伪造。
 */
export const CHANNEL_CAPABILITIES: Record<DepositNetwork, ChannelCapability> = {
  TRON: {
    network: 'TRON', perTxQuery: true, detailEnumeration: true, balanceQuery: true,
    pushCallback: false, refundNotice: false, dayCutoff: null, evidenceImpl: 'SAME_SOURCE',
    thirdPartyImpl: 'IMPLEMENTED', // T7b:TronScan
  },
  NILE: {
    network: 'NILE', perTxQuery: true, detailEnumeration: true, balanceQuery: true,
    pushCallback: false, refundNotice: false, dayCutoff: null, evidenceImpl: 'SAME_SOURCE',
    // 测试网也标已实现——E2E 需要能在 NILE 上跑第三方选源与回落,不能只在测试代码里临时伪造
    // (与同源 `evidenceImpl` 同一条纪律,见文件头「真实读者」)。
    thirdPartyImpl: 'IMPLEMENTED',
  },
  ETHEREUM: {
    network: 'ETHEREUM', perTxQuery: true, detailEnumeration: true, balanceQuery: true,
    pushCallback: false, refundNotice: false, dayCutoff: null, evidenceImpl: 'SAME_SOURCE',
    thirdPartyImpl: 'IMPLEMENTED', // T7b 第②段:Etherscan V2(chainid 1)
  },
  ARBITRUM: {
    network: 'ARBITRUM', perTxQuery: true, detailEnumeration: true, balanceQuery: true,
    pushCallback: false, refundNotice: false, dayCutoff: null, evidenceImpl: 'SAME_SOURCE',
    thirdPartyImpl: 'IMPLEMENTED', // T7b 第②段:Etherscan V2(chainid 42161)
  },
  ARBITRUM_SEPOLIA: {
    network: 'ARBITRUM_SEPOLIA', perTxQuery: true, detailEnumeration: true, balanceQuery: true,
    pushCallback: false, refundNotice: false, dayCutoff: null, evidenceImpl: 'SAME_SOURCE',
    // 测试网:Etherscan V2 支持 chainid 421614,免费档可用(`docs.etherscan.io/supported-chains`
    // 该行 Free Tier = Yes;主网实测取到链头,见 verify/t7b/字段实测-seg2.log §1)——D-523 第 8 条「支持就实现」。
    thirdPartyImpl: 'IMPLEMENTED',
  },
};

/** 这条网络此刻能不能被取数定时任务跑(见文件头「真实读者」)。 */
export function evidenceReady(network: DepositNetwork): boolean {
  const c = CHANNEL_CAPABILITIES[network];
  return c.detailEnumeration && c.evidenceImpl === 'SAME_SOURCE';
}

/** 这条网络此刻能不能被取数层选用第三方数据源(T7b 选源判据的一半,另一半是解不解得出 key)。 */
export function thirdPartyReady(network: DepositNetwork): boolean {
  return CHANNEL_CAPABILITIES[network].thirdPartyImpl === 'IMPLEMENTED';
}

/** 全部主网(`isTestnet === false`)的能力声明 —— §2.7 约束 2 要求的扫描面,供守卫核对。 */
export const MAINNET_CAPABILITIES: ChannelCapability[] = ALL_NETWORK_SPECS
  .filter((s) => !s.isTestnet)
  .map((s) => CHANNEL_CAPABILITIES[s.network]);

// ── 法币通道能力声明(T10a,战役「对账优化」,PRD §2.0.1 SGPay 一列)──────────────────
//
// **为什么并列一张表,不把上面那张扩成「链 + 法币」两类键**:上面那张的完备性判据是
// `Record<DepositNetwork, …>` 这个类型本身(漏填一条链编译不过);把法币通道塞进同一个 Record
// 要么把键类型放宽成 `string`(完备性判据就没了),要么给 `DepositNetwork` 加假成员。两类通道的
// 能力项也不同:链上没有「推送回调 / 限频 / 日切时区」,法币有;链上有「明细枚举 + 同源实现状态」
// 这一对,法币(SGPay)没有账单接口。所以并列一张,键 = 法币通道编码(`DepositOrder.channel`),
// 完备性由守卫 `test/fiatReconSpecChannelNeutral.test.ts` 钉:**已登记的适配器与这张表的键集合一致**
// (有适配器没声明 / 有声明没适配器,都红)。
//
// **日切不在这里另写一份**:取自适配器(`dayCutOffsetMin`),单一来源。

/** 本期法币通道复核实现状态:`PER_TX_RECHECK` = 逐笔多次复核已实现(D05);`NOT_IMPLEMENTED` = 未接入对账。 */
export type FiatReconImplStatus = 'PER_TX_RECHECK' | 'NOT_IMPLEMENTED';

/**
 * 本期法币通道余额粗核实现状态(T10c,D06):`SNAPSHOT_COARSE` = 每日余额快照 + 两张快照之间粗核
 * 已实现;`NOT_IMPLEMENTED` = 没有。与上面的 `reconImpl` 是两条轴(逐笔复核 vs 余额粗核)。
 */
export type FiatBalanceReconImplStatus = 'SNAPSHOT_COARSE' | 'NOT_IMPLEMENTED';

/**
 * 本期法币通道费率核对实现状态(T10d,D21):`PER_TX_CONTRACT_FEE` = 逐笔按下单时的合同价快照核实扣手续费
 * 已实现(挂在 D05 同一轮);`NOT_IMPLEMENTED` = 没有。第三条轴,与逐笔复核 / 余额粗核各自独立。
 */
export type FiatFeeReconImplStatus = 'PER_TX_CONTRACT_FEE' | 'NOT_IMPLEMENTED';

export interface FiatChannelCapability {
  channel: string;
  /** 逐笔查询:能不能按单号查一笔的状态。 */
  perTxQuery: boolean;
  /** 逐笔查询的限频(同一商户号两次请求最小间隔,毫秒);没有限频 = `null`。 */
  perTxQueryMinIntervalMs: number | null;
  /** 账单 / 明细下载。SGPay 没有(移交单前提 1:只能后台手工导出)。 */
  detailEnumeration: boolean;
  /** 余额查询。 */
  balanceQuery: boolean;
  /** 推送回调。 */
  pushCallback: boolean;
  /** 退款 / 拒付通知(PRD 表:未见)。 */
  refundNotice: boolean;
  /** 日切:相对 UTC 的分钟偏移(取自适配器)。 */
  dayCutoffOffsetMin: number;
  reconImpl: FiatReconImplStatus;
  /** 余额粗核(D06)实现状态 —— 定时任务 `fiat-recon-d06` 只跑「余额查询 ✅ 且已实现」的通道。 */
  balanceReconImpl: FiatBalanceReconImplStatus;
  /** 费率核对(D21)实现状态 —— D05 那一轮只对「逐笔复核已实现且这里已实现」的通道跑 D21 段(`fiatFeeReconReady`)。 */
  feeReconImpl: FiatFeeReconImplStatus;
}

export const FIAT_CHANNEL_CAPABILITIES: Readonly<Record<string, FiatChannelCapability>> = {
  [SGPAY_FIAT_ADAPTER.channel]: {
    channel: SGPAY_FIAT_ADAPTER.channel,
    perTxQuery: true,
    perTxQueryMinIntervalMs: 2_000,
    detailEnumeration: false,
    balanceQuery: true,
    pushCallback: true,
    refundNotice: false,
    dayCutoffOffsetMin: SGPAY_FIAT_ADAPTER.dayCutOffsetMin,
    reconImpl: 'PER_TX_RECHECK',
    balanceReconImpl: 'SNAPSHOT_COARSE',
    feeReconImpl: 'PER_TX_CONTRACT_FEE',
  },
};

/** 这个法币通道此刻能不能被逐笔复核定时任务跑:声明了、能逐笔查、实现状态是已实现。没声明 = 不跑(不当成一致)。 */
export function fiatRecheckReady(channel: string): boolean {
  const c = FIAT_CHANNEL_CAPABILITIES[channel];
  return !!c && c.perTxQuery && c.reconImpl === 'PER_TX_RECHECK';
}

/** 这个法币通道此刻能不能跑 D21 费率核对:能被逐笔复核、且费率核对已实现。没声明 = 不跑(不当成一致)。 */
export function fiatFeeReconReady(channel: string): boolean {
  const c = FIAT_CHANNEL_CAPABILITIES[channel];
  return fiatRecheckReady(channel) && !!c && c.feeReconImpl === 'PER_TX_CONTRACT_FEE';
}

/** 这个法币通道此刻能不能被余额粗核定时任务跑:声明了、能查余额、实现状态是已实现。没声明 = 不跑(不当成一致)。 */
export function fiatBalanceReconReady(channel: string): boolean {
  const c = FIAT_CHANNEL_CAPABILITIES[channel];
  return !!c && c.balanceQuery && c.balanceReconImpl === 'SNAPSHOT_COARSE';
}
