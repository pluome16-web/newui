import type { ChainTxRead } from './payoutDisputeSpec';
import type { FiatChannelFact, TheirFactResult } from './fiatChannelAdapter';
import { TX_HASH_SHAPE, isValidTxHash, formatBaseUnits, type TxHashFamily } from './fundsMath';
import { txHashVariants } from './manualDepositSpec';
import {
  d01DedupeKeyForChainFact, tokenListingOf, observedContractOf, matchByTxAddressContract, ourOrderMatchKey,
  type NoIndexFactKey, type OurOrderFact,
} from './cryptoReconSpec';
import { d05RecheckDedupeKey } from './fiatReconSpec';
import { formatUsdCents, toMinorUnits } from './money';

/**
 * **客服代玩家建单 · 判定纯层**(战役「对账优化」T19b,PRD §4.5 客服侧 · 台账 D-597 / D-606)。
 * 无 IO、不带 `server-only`;服务层 `reconExceptionSupportClaim.ts` 取完事实交给这里判,自己不重判。
 *
 * 装五件事:
 * ① 结论表 {@link SUPPORT_CLAIM_CONCLUSIONS}(**唯一一份**):结论 → 建什么单 · 对玩家那句话 · 要不要后台重试;
 * ② 两个判定函数:加密按哈希({@link judgeCryptoClaim})、法币按订单({@link judgeFiatClaim});
 * ③ 结论 ① 建「与系统同形态」的严重单 —— 去重键**调系统那两个构造函数**(`d01DedupeKeyForChainFact` /
 *    `d05RecheckDedupeKey`),不自己拼;快照键名与系统建单处逐字一致(见两个 builder 的注释);
 * ④ `player_claim_unverified` 单的去重键前缀 {@link SUPPORT_CLAIM_DEDUPE_PREFIX} 与快照读写 —— 自愈判据只认这个前缀;
 * ⑤ 后台重试的节奏:{@link supportClaimRetryStep}(72 小时截止 · 两次点查最小间隔 · 每轮预算)。
 *
 * **绝不入账、不改订单**:本文件只产出「结论」与「建单要写什么」。
 */

// ── 常量(PO / 指挥官定的数,只在这里一份)────────────────────────────────────────

/** 同步点查一律包的超时(D-597:链上读没有超时、SGPay 排队没有截止)。超时 = 点查失败(④)。 */
export const SUPPORT_CLAIM_POINT_QUERY_TIMEOUT_MS = 8_000;
/** 每名操作员每小时最多代建几张(D-597)。 */
export const SUPPORT_CLAIM_RATE_LIMIT_PER_HOUR = 30;
/** 后台重试截止:建单后 72 小时(卡第 1 节第 6 条)。 */
export const SUPPORT_CLAIM_RETRY_WINDOW_MS = 72 * 3_600_000;
/**
 * 同一张单两次后台点查的最小间隔。自愈巡检每 10 分钟一轮,不设间隔 = 一张单 72 小时里点查 432 次;
 * 它同时是轮转的承重件:本轮点查过的单记下时刻,下一轮让位给还没轮到的单(见 {@link SUPPORT_CLAIM_RETRY_BUDGET_PER_ROUND})。
 */
export const SUPPORT_CLAIM_RETRY_MIN_INTERVAL_MS = 30 * 60_000;
/** 每一轮自愈巡检最多发起几次后台点查(全库合计)。用完的这一轮剩下的单不查,下一轮接着查。 */
export const SUPPORT_CLAIM_RETRY_BUDGET_PER_ROUND = 50;
/** 本卡建的 `player_claim_unverified` 单的去重键前缀 —— 自愈判据只认它(没有前缀的一律挡住)。 */
export const SUPPORT_CLAIM_DEDUPE_PREFIX = 'SUPPORT:claim:';
/** 停止重试那条系统笔记的原文(写一次;是否已写过按这句判)。 */
export const SUPPORT_CLAIM_RETRY_STOPPED_NOTE = '自动重试已停止,请人工核(建单已满 72 小时,核不了 / 还没确认的结论不再自动点查)';
/** 快照里存客服建单记录的保留键。 */
export const SUPPORT_CLAIM_SNAPSHOT_KEY = 'supportClaim';

// ── ① 结论表 ────────────────────────────────────────────────────────────────

export type SupportClaimConclusion =
  | 'credited'           // ⓪ 我方已入账
  | 'confirmed_missing'  // ① 链上 / 通道确认成功、是该玩家的,我方未入账
  | 'address_mismatch'   // ② 查到了,收款方不是该玩家(加密:不是他的充值地址;法币:不是他的单)
  | 'amount_mismatch'    // ② 查到了,金额与玩家说的不符
  | 'unconfirmed'        // ② 查到了,还没确认(链上确认数不够 / 通道还在处理)
  | 'wrong_token'        // 查到了,打到他的充值地址,但币种不是这条链上本平台收的币 → **不建单**(T8g,PO D-616)
  | 'below_min'          // 查到了,打到他的充值地址,但金额低于最低充值额、已按规则留痕不入账 → **不建单**(T41,与 D01 勾对同一口径)
  | 'not_found'          // ③ 查不到
  | 'lookup_failed';     // ④ 点查本身失败(超时 / 报错 / 限频)

export interface SupportClaimConclusionEntry {
  /** 卡上表格的行号(⓪①②③④),给页面与笔记用。 */
  group: '⓪' | '①' | '②' | '③' | '④';
  /** 给客服看的结论(一句话)。 */
  label: string;
  /** **对玩家说**(页面原样给客服)。③ 与 ④ 必须不同(PRD 641 行 ④)。 */
  playerReply: string;
  /**
   * 建什么单:`none` 不建 · `system` 与系统同形态的严重单 · `player_claim` 玩家申诉待核(一般)。
   * `none` 有三种:⓪ 已入账(`credited`)· 币种不是本平台收的(`wrong_token`,T8g:「转错了就转错了,系统不用管」)·
   * 低于最低充值额(`below_min`,T41:D01 勾对把这笔判「一致、不建单」,代建与它同一口径)。
   */
  ticket: 'none' | 'system' | 'player_claim';
  /** 后台要不要重试点查(只有「核不了」「还没确认」)。 */
  retryable: boolean;
}

export const SUPPORT_CLAIM_CONCLUSIONS: Readonly<Record<SupportClaimConclusion, SupportClaimConclusionEntry>> = {
  credited: {
    group: '⓪', label: '我方已入账', ticket: 'none', retryable: false,
    playerReply: '这笔已入账,请在充值记录里查看',
  },
  confirmed_missing: {
    group: '①', label: '链上 / 通道已确认成功、收款方是该玩家,我方还没入账', ticket: 'system', retryable: false,
    playerReply: '已确认收到,正在为您处理',
  },
  address_mismatch: {
    group: '②', label: '查到了,但收款方不是该玩家(不是他的充值地址 / 不是他的订单)', ticket: 'player_claim', retryable: false,
    playerReply: '查到了这笔交易,但收款方不是您账户的充值地址或订单,请核对后再联系我们',
  },
  amount_mismatch: {
    group: '②', label: '查到了,但金额与玩家说的不符', ticket: 'player_claim', retryable: false,
    playerReply: '查到了这笔交易,但到账金额与您说的不一致,请核对金额后再联系我们',
  },
  unconfirmed: {
    group: '②', label: '查到了,但还没确认', ticket: 'player_claim', retryable: true,
    playerReply: '这笔交易还在确认中,确认完成后会自动到账,请稍候',
  },
  // T8g(PO 2026-09-29 D-616:不做错币识别):不建单,对玩家说的话与充值页「转错币无法找回」同义。
  // 判据(按合约,不按符号)与 D01 勾对共用 `cryptoReconSpec.tokenListingOf`。
  wrong_token: {
    group: '②', label: '查到了,打到了该玩家的充值地址,但币种不是本平台在这条链上收的币(不建单)', ticket: 'none', retryable: false,
    playerReply: '这笔转的币本平台不收,无法入账,也无法找回',
  },
  // T41(走查前修复第 5 条,口径指挥官定):这笔在入账时已按「低于最低充值额」留痕、不入账(`deposits.ts` 写
  // `metadata.skipped = 'below_min'`);D01 勾对对它判「一致、不建单」(`cryptoReconSpec.isBelowMinPlaceholder`,同一份判据)。
  // 此前代建点查只拿已入账单比,判成 ①「已确认收到,正在为您处理」并开严重单 —— 会把运营引去人工入账、绕过最低额。
  // 对玩家**不承诺退回或补入**;说明里给客服这笔的金额与当时的最低额。
  below_min: {
    group: '②', label: '低于最低充值额,按规则不入账', ticket: 'none', retryable: false,
    playerReply: '查到这笔转账,但金额低于最低充值额,按规则不入账',
  },
  not_found: {
    group: '③', label: '查不到', ticket: 'player_claim', retryable: false,
    playerReply: '未查到该笔交易,请核对哈希 / 订单号',
  },
  lookup_failed: {
    group: '④', label: '核不了(点查失败)', ticket: 'player_claim', retryable: true,
    playerReply: '已收到您的反馈,正在核实',
  },
};

export function isSupportClaimConclusion(v: unknown): v is SupportClaimConclusion {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(SUPPORT_CLAIM_CONCLUSIONS, v);
}

/**
 * 并进一张**已有**的未关闭单时(没点查),对玩家说什么:
 * 本卡建的单 → 它记着的结论那一句;系统的 `ours_missing`(① 同形态)→ ① 那一句;其余 → ④ 那一句(「正在核实」)。
 */
export function playerReplyForExisting(kind: string, storedConclusion: SupportClaimConclusion | null): string {
  if (storedConclusion) return SUPPORT_CLAIM_CONCLUSIONS[storedConclusion].playerReply;
  if (kind === 'ours_missing') return SUPPORT_CLAIM_CONCLUSIONS.confirmed_missing.playerReply;
  return SUPPORT_CLAIM_CONCLUSIONS.lookup_failed.playerReply;
}

/**
 * 加密:同一笔哈希上已有的未关闭单,并不并(T8h-2 (d),PO 定 A,D-623)。**不点查**(守 D-597),只看单上快照记着的合约:
 * 快照是链上事实形状(D01 观测归一后的 `tokenContract` / `tokenSymbol`,EVM 清单外那一行合约只在 `tokenSymbol`)→
 * 合约取法与判据**只用 T8h-1 / T8g 那一份**(`observedContractOf` + `tokenListingOf`),不在这里另写。
 *
 * · 按建单先后挑第一张「不是清单外」的单并进(清单内 · 取不到合约的 —— 如本卡自己建的申诉单 —— 都算,照旧并);
 * · 全部都是清单外(T8g 之前留下的「我方漏单」误报单)→ `not_accepted`:不并入、不关那张旧单、不加笔记,
 *   回「这笔转的币本平台不收」;
 * · 一张都没有 → `none`(往下点查、建单)。
 *
 * `keyOf` 与 `listedContracts` 由 IO 层给(合约归一用 `payoutChainCheck.addrKey`,与 D01 / 点查同一口径)。
 */
export type ExistingClaimDecision<T> = { action: 'none' } | { action: 'merge'; row: T } | { action: 'not_accepted' };

export function decideExistingForClaim<T extends { theirsSnapshot: unknown }>(
  rows: readonly T[], family: 'TRON' | 'EVM', listedContracts: readonly string[], keyOf: (contract: string) => string | null,
): ExistingClaimDecision<T> {
  if (rows.length === 0) return { action: 'none' };
  for (const row of rows) {
    if (existingSnapshotListing(row.theirsSnapshot, family, listedContracts, keyOf) !== 'outside') return { action: 'merge', row };
  }
  return { action: 'not_accepted' };
}

function existingSnapshotListing(
  snap: unknown, family: 'TRON' | 'EVM', listedContracts: readonly string[], keyOf: (contract: string) => string | null,
): 'listed' | 'outside' | 'unknown' {
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) return 'unknown';
  const s = snap as Record<string, unknown>;
  const contract = observedContractOf({
    tokenContract: typeof s.tokenContract === 'string' ? s.tokenContract : null,
    tokenSymbol: typeof s.tokenSymbol === 'string' ? s.tokenSymbol : null,
  }, family);
  return tokenListingOf(contract, listedContracts, keyOf);
}

/** 已有单是清单外误报单时,给客服看的结论与说明(不并入、不关;没有点查,所以不借结论表里「查到了……」那一句)。 */
export const NOT_ACCEPTED_EXISTING_LABEL = '同一笔已有未关闭的差错单,单上记着的币种本平台不收(没有点查,不建单)';
export const NOT_ACCEPTED_EXISTING_DETAIL = '同一笔上已有未关闭的差错单,单上记着的币种不是本平台在这条链上收的币:不并入、不关那张单,也不另建';

// ── 输入归一 ────────────────────────────────────────────────────────────────

/**
 * 交易哈希归一:与 D01 建单同一口径(`cryptoRecon.normalizeObservation` 把链上哈希一律转小写),
 * 否则算出来的去重键与系统的对不上。EVM 补 `0x`、TRON 去 `0x`(TRON 哈希不带前缀)。不合法 → `null`。
 */
export function normalizeClaimTxHash(raw: string, family: TxHashFamily): string | null {
  let h = (raw ?? '').trim().toLowerCase();
  if (family === 'EVM' && /^[0-9a-f]{64}$/.test(h)) h = `0x${h}`;
  if (family === 'TRON' && /^0x[0-9a-f]{64}$/.test(h)) h = h.slice(2);
  return isValidTxHash(h, family) ? h : null;
}

export function txHashShapeHint(family: TxHashFamily): string {
  return TX_HASH_SHAPE[family].hint;
}

/** 查「已有未关闭单」用的哈希写法:归一后的 + 客服原样贴进来的(库里有的行可能带大写,与资金追踪同一个 `txHashVariants`)。 */
export function claimHashLookupVariants(normalized: string, raw: string): string[] {
  return [...new Set([...txHashVariants(normalized), ...txHashVariants(raw)])];
}

/** 玩家说的金额(十进制字符串)→ 代币最小单位;格式不对或小数位超过代币精度 → `null`(按「对不上」处理)。 */
export function claimedAmountToBaseUnits(raw: string, decimals: number): bigint | null {
  const s = (raw ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [intPart, frac = ''] = s.split('.');
  if (frac.length > decimals) return null;
  return BigInt(`${intPart}${frac.padEnd(decimals, '0')}`.replace(/^0+(?=\d)/, '') || '0');
}

/** 法币:玩家说的金额(元)→ 通道币种最小单位;不合法 → `null`。 */
export function claimedFiatMinor(raw: string, currency: string): bigint | null {
  try { return toMinorUnits((raw ?? '').trim(), currency); } catch { return null; }
}

// ── ② 判定:加密 ─────────────────────────────────────────────────────────────

/** 一笔转账(已由 IO 层把地址 / 合约归一成 `payoutChainCheck.addrKey` 的口径)。 */
export interface ClaimChainTransfer { logIndex: number; from: string; to: string; token: string; baseUnits: bigint }

export interface ClaimTokenInfo { symbol: string; decimals: number; contract: string }

export interface CryptoClaimFacts {
  /** 链上读的结果(`readPayoutTx` 原样;超时由 IO 层翻成 `unknown`)。 */
  read: ChainTxRead;
  /** 该玩家在这条链族上的充值地址(`addrKey` 归一)。 */
  playerAddressKeys: ReadonlySet<string>;
  /** 这条链上本平台收的币(`addrKey(合约)` → 币信息)。 */
  tokens: ReadonlyMap<string, ClaimTokenInfo>;
  /** 这条链入账要的确认数(`networkConfig().confirmations`)。 */
  requiredConfirmations: number;
  /** 点查结果里**已被我方入账**的那几笔转账的序号(本租户任何玩家的已入账单;由 {@link creditedTransfersOf} 算)。 */
  creditedLogIndexes: ReadonlySet<number>;
  /**
   * 点查结果里**已按「低于最低充值额」留痕**的那几笔转账(T41):序号 → 留痕单上记的「当时最低额 / 这笔折美元」(美分字符串,
   * 取不到为 `null`)。留痕单的判据是 `cryptoReconSpec.isBelowMinPlaceholder`(D01 那一份),转账与留痕单的配对用
   * {@link creditedTransfersOf} 同一个匹配;都由 IO 层算好传进来。没传 = 空(老调用方行为不变)。
   */
  belowMinTransfers?: ReadonlyMap<number, BelowMinTrace>;
  /** 玩家说的金额(代币单位的十进制字符串);没填 = 不比金额。 */
  claimedAmount: string | null;
}

export interface MatchedClaimTransfer extends ClaimChainTransfer { symbol: string; decimals: number; contract: string }

/** 低于最低额留痕单上记着的两个数(`deposits.ts` 写入点:`metadata.minUsdCents` / `metadata.receivedUsdCents`,美分字符串)。 */
export interface BelowMinTrace { minUsdCents: string | null; receivedUsdCents: string | null }

/** 从留痕单 `metadata` 取那两个数(形状不对就 `null`,不猜)。 */
export function belowMinTraceOf(metadata: unknown): BelowMinTrace {
  const m = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {};
  const cents = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? v : null);
  return { minUsdCents: cents(m.minUsdCents), receivedUsdCents: cents(m.receivedUsdCents) };
}

/** 给客服看的说明:这笔多少、当时最低额多少(卡第 1 节第 5 条「客服界面同时看到这笔的金额与当时的最低额」)。 */
export function belowMinDetail(t: MatchedClaimTransfer, trace: BelowMinTrace): string {
  const amount = `${formatBaseUnits(t.baseUnits, t.decimals)} ${t.symbol}`;
  const usd = trace.receivedUsdCents !== null ? `(折 ${formatUsdCents(trace.receivedUsdCents)})` : '';
  const min = trace.minUsdCents !== null ? `当时的最低充值额 ${formatUsdCents(trace.minUsdCents)}` : '最低充值额(留痕单上没记当时的数)';
  return `链上查到 ${amount}${usd} 打到该玩家充值地址,低于${min},已按规则留痕、不入账;不建差错单`;
}

/**
 * 点查到的这几笔转账里,哪几笔**我方已入账**(T8h-2 (b) 连带,D-622):返回「转账序号 → 已入账单 id」。
 *
 * · EVM:点查序号就是日志序号,与我方单记的序号同一口径 → 按序号比(行为与改前一致;没记序号的人工入账单不参与);
 * · TRON:我方单记的是入账写入点的 `event_index ?? 0`,点查给的是回执日志数组下标 —— 两边不是同一个数,**不许按序号比**。
 *   改按 T8h-1 那一份无序号唯一匹配 `cryptoReconSpec.matchByTxAddressContract`(交易号 + 收款地址 + 代币合约,
 *   我方单一侧的键用同一份 `ourOrderMatchKey`),同一交易同地址同合约的其余转账作竞争者(一张单只配一次);
 *   唯一命中才算已入账,多命中 / 被别的那笔配走 → 不算(与 D01 同口径,不猜)。
 *
 * 入参由 IO 层归一到同一口径:`transfers` 的 `to` / `token` 与 `orders` 的 `address` / `tokenContractKey` 都是
 * `payoutChainCheck.addrKey` 的写法(EVM 小写去 0x、TRON hex20),`txHash` 与 `orders[].txHash` 都是小写。
 */
export function creditedTransfersOf(
  family: 'TRON' | 'EVM', txHash: string, transfers: readonly ClaimChainTransfer[], orders: readonly OurOrderFact[],
): Map<number, string> {
  const out = new Map<number, string>();
  if (family === 'EVM') {
    for (const t of transfers) {
      const o = orders.find((x) => x.logIndex !== null && x.logIndex === t.logIndex);
      if (o) out.set(t.logIndex, o.id);
    }
    return out;
  }
  const keyOf = (t: ClaimChainTransfer): NoIndexFactKey => ({
    factKey: `${txHash}#${t.logIndex}`, txHash, to: t.to, contractKey: t.token, valueBaseUnits: t.baseUnits,
  });
  const peers = transfers.map(keyOf);
  for (const t of transfers) {
    const m = matchByTxAddressContract(keyOf(t), peers, orders, ourOrderMatchKey);
    if (m.kind === 'unique') out.set(t.logIndex, m.item.id);
  }
  return out;
}

/**
 * ④「核不了」给客服看的说明(人话,页面与接口原样返回);节点 / 通道的原始报错只进差错单系统笔记给运营看
 * (`techDetail`,截到 {@link TECH_DETAIL_MAX} 字)—— 实机里 ethers 的原始报错直接露给客服,看不懂也没法对玩家说。
 */
export const LOOKUP_FAILED_DETAIL_CHAIN = '链上节点没有响应或返回了错误,已记为「核不了」,系统会自动重查';
export const LOOKUP_FAILED_DETAIL_FIAT = '支付通道没有响应或返回了错误,已记为「核不了」,系统会自动重查';
export const TECH_DETAIL_MAX = 200;
export function clipTechDetail(raw: string): string {
  const one = raw.replace(/\s+/g, ' ').trim();
  return one.length > TECH_DETAIL_MAX ? `${one.slice(0, TECH_DETAIL_MAX)}…` : one;
}

export type CryptoClaimJudgement =
  | { conclusion: 'lookup_failed'; detail: string; techDetail: string }
  | { conclusion: 'not_found' | 'address_mismatch' | 'wrong_token' | 'amount_mismatch'; detail: string }
  | { conclusion: 'credited' | 'unconfirmed' | 'confirmed_missing' | 'below_min'; detail: string; transfer: MatchedClaimTransfer };

/**
 * 按哈希点查的结论。顺序:读失败 → ④;没进块 / 执行失败 → ③;交易里没有打到该玩家充值地址的转账 → ②地址;
 * 打到了但全都不是本平台在这条链上收的币 → 币种不对(不建单,T8g);玩家说了金额且没有一笔相等 → ②金额;
 * 剩下的转账都已被我方入账 → ⓪;没入账的都已按「低于最低充值额」留痕 → 低于最低额(不建单,T41);
 * 否则取序号最小的那笔(没入账、也没留痕)的:确认数不够 → ②还没确认,够了 → ①。
 */
export function judgeCryptoClaim(f: CryptoClaimFacts): CryptoClaimJudgement {
  const r = f.read;
  if (r.kind === 'unknown') return { conclusion: 'lookup_failed', detail: LOOKUP_FAILED_DETAIL_CHAIN, techDetail: clipTechDetail(r.why) };
  if (r.kind === 'not_mined') return { conclusion: 'not_found', detail: '链上查不到这笔交易(节点返回没有这笔 / 还没进块)' };
  if (r.kind === 'reverted') return { conclusion: 'not_found', detail: '链上这笔交易执行失败(回滚),没有转出任何钱' };
  const toPlayer = r.transfers.filter((t) => f.playerAddressKeys.has(t.to));
  if (toPlayer.length === 0) {
    return { conclusion: 'address_mismatch', detail: `交易里有 ${r.transfers.length} 笔代币转账,没有一笔打到该玩家在这条链上的充值地址` };
  }
  // 币种判据与 D01 同一份(`tokenListingOf`,按合约);`t.token` 与 `f.tokens` 的键都已是 `addrKey` 归一后的写法 → 恒等归一。
  const listedKeys = [...f.tokens.keys()];
  const known: MatchedClaimTransfer[] = toPlayer.flatMap((t) => {
    const tok = tokenListingOf(t.token, listedKeys, (k) => k) === 'listed' ? f.tokens.get(t.token) : undefined;
    return tok ? [{ ...t, symbol: tok.symbol, decimals: tok.decimals, contract: tok.contract }] : [];
  });
  if (known.length === 0) {
    return { conclusion: 'wrong_token', detail: `打到该玩家充值地址的 ${toPlayer.length} 笔转账,币种都不是本平台在这条链上收的币` };
  }
  let candidates = known;
  if (f.claimedAmount !== null && f.claimedAmount.trim() !== '') {
    const claimed = f.claimedAmount.trim();
    candidates = known.filter((t) => claimedAmountToBaseUnits(claimed, t.decimals) === t.baseUnits);
    if (candidates.length === 0) {
      const actual = known.map((t) => `${formatBaseUnits(t.baseUnits, t.decimals)} ${t.symbol}`).join('、');
      return { conclusion: 'amount_mismatch', detail: `玩家说 ${claimed},链上打到他充值地址的是 ${actual}` };
    }
  }
  const notCredited = candidates.filter((t) => !f.creditedLogIndexes.has(t.logIndex)).sort((a, b) => a.logIndex - b.logIndex);
  if (notCredited.length === 0) {
    const t = [...candidates].sort((a, b) => a.logIndex - b.logIndex)[0];
    return { conclusion: 'credited', detail: '这笔转账我方已入账', transfer: t };
  }
  const belowMin = f.belowMinTransfers ?? new Map<number, BelowMinTrace>();
  const pending = notCredited.filter((t) => !belowMin.has(t.logIndex));
  if (pending.length === 0) {
    const t = notCredited[0];
    return { conclusion: 'below_min', detail: belowMinDetail(t, belowMin.get(t.logIndex)!), transfer: t };
  }
  const t = pending[0];
  const amount = `${formatBaseUnits(t.baseUnits, t.decimals)} ${t.symbol}`;
  if (r.confirmations < f.requiredConfirmations) {
    return { conclusion: 'unconfirmed', detail: `链上查到 ${amount} 打到该玩家充值地址,确认数 ${r.confirmations} / ${f.requiredConfirmations},还没确认够`, transfer: t };
  }
  return { conclusion: 'confirmed_missing', detail: `链上已确认 ${amount} 打到该玩家充值地址(日志序号 ${t.logIndex}),我方没有入账`, transfer: t };
}

// ── ② 判定:法币 ─────────────────────────────────────────────────────────────

export interface FiatClaimFacts {
  /** 按订单号(我方单号 / 通道单号)在本租户查到的法币单;查不到 = `null`。 */
  order: { belongsToPlayer: boolean; status: string } | null;
  /** 通道查单翻译后的结果;没查(订单查不到 / 不是他的 / 已入账)= `null`。 */
  theirs: TheirFactResult | null;
  /** 玩家说的金额(元);没填 = `null`。 */
  claimedAmount: string | null;
}

export type FiatClaimJudgement = { conclusion: SupportClaimConclusion; detail: string; fact?: FiatChannelFact; techDetail?: string };

/** 给客服看的订单状态词(实机 1440 下原样露出了 `EXPIRED`)。 */
const ORDER_STATUS_WORD: Readonly<Record<string, string>> = {
  CREATED: '待付款', CONFIRMING: '确认中', CREDITED: '已入账', EXPIRED: '已过期', FAILED: '已失败', REVERSED: '已冲正',
};

/** 法币按订单:订单查不到 → ③;不是该玩家的 → ②;已入账 → ⓪;查单失败 → ④;通道查无 / 未成功 → ③;处理中 → ②还没确认;成功 → 比金额 → ①。 */
export function judgeFiatClaim(f: FiatClaimFacts): FiatClaimJudgement {
  if (!f.order) return { conclusion: 'not_found', detail: '本租户查不到这个订单号(我方单号 / 通道单号都对不上)' };
  if (!f.order.belongsToPlayer) return { conclusion: 'address_mismatch', detail: '这张订单不是该玩家的' };
  if (f.order.status === 'CREDITED') return { conclusion: 'credited', detail: '这张订单我方已入账' };
  if (!f.theirs) return { conclusion: 'lookup_failed', detail: LOOKUP_FAILED_DETAIL_FIAT, techDetail: '没有向通道查单' };
  if (!f.theirs.ok) return { conclusion: 'lookup_failed', detail: LOOKUP_FAILED_DETAIL_FIAT, techDetail: clipTechDetail(f.theirs.reason) };
  const t = f.theirs.fact;
  if (t.status === 'not_found') return { conclusion: 'not_found', detail: '通道查无此单(玩家没有付款成功)', fact: t };
  if (t.status === 'failed') return { conclusion: 'not_found', detail: '通道显示这张单没有付款成功', fact: t };
  if (t.status === 'pending') return { conclusion: 'unconfirmed', detail: '通道显示这张单还在处理中', fact: t };
  if (f.claimedAmount !== null && f.claimedAmount.trim() !== '' && t.paidMinor !== null) {
    const claimed = claimedFiatMinor(f.claimedAmount, t.currency);
    if (claimed !== t.paidMinor) {
      return { conclusion: 'amount_mismatch', detail: `玩家说 ${f.claimedAmount.trim()} ${t.currency},通道实付 ${t.paidMinor.toString()} 分`, fact: t };
    }
  }
  return { conclusion: 'confirmed_missing', detail: `通道显示已付款成功,我方订单「${ORDER_STATUS_WORD[f.order.status] ?? f.order.status}」没有入账`, fact: t };
}

// ── ③ 结论 ①:与系统同形态的严重单 ────────────────────────────────────────────

/**
 * D01 `ours_missing` 的建单入参 —— 与 `cryptoRecon.runD01ForTenantNetwork` 建这一类单同形:
 * 去重键 = **`d01DedupeKeyForChainFact('ours_missing', 网络, 事实)`**(同一个构造函数);
 * `oursSnapshot: {}`、`theirsSnapshot` = 链上事实(键名与 D01 观测归一后的 `NormalizedFact` 逐字一致:
 * `factKey · txHash · logIndex · from · to · valueBaseUnits · tokenSymbol · tokenContract · decimals`);
 * `chainRef` = 哈希。系统随后跑 D01 撞同一笔 → 同一个键 → `openOrRecur` 只加计数,仍是一张单。
 *
 * `from` / `to` 由 IO 层按 D01 的地址写法给(EVM `0x` 小写、TRON base58);金额写成十进制字符串(与存库后读回的形状一致)。
 *
 * **TRON(T8h-2 (b) 连带)**:真实 TronGrid / TronScan 的观测没有事件序号,D01 这一类单的事实是
 * `logIndex: null` + 取数层复合事实键(`chainEvidence.tronFactKey`,「交易号:币:付:收:额」),去重键由它退化而来。
 * 点查给的序号是回执日志下标,拿它拼键会与 D01 对不上 → 同一笔转账两张单。所以 TRON 由 IO 层用**同一个**
 * `tronFactKey` 算好传进 `noIndexFactKey`:快照写 `logIndex: null` 与这把键,去重键与 D01 逐字相同、自愈回查也走
 * T8h-1 的无序号匹配(`orderIdForNoIndexSnapshot`)。EVM 不传,行为不变。
 */
export function d01OursMissingInput(args: {
  network: string; txHash: string; transfer: MatchedClaimTransfer; fromDisplay: string; toDisplay: string;
  /** TRON:取数层复合事实键(见上)。传了 = 无序号事实。 */
  noIndexFactKey?: string;
}): { dedupeKey: string; oursSnapshot: Record<string, never>; theirsSnapshot: Record<string, unknown>; chainRef: string } {
  const { network, txHash, transfer: t } = args;
  const fact = args.noIndexFactKey !== undefined
    ? { factKey: args.noIndexFactKey, txHash, logIndex: null }
    : { factKey: `${txHash}:${t.logIndex}`, txHash, logIndex: t.logIndex };
  return {
    dedupeKey: d01DedupeKeyForChainFact('ours_missing', network, fact),
    oursSnapshot: {},
    theirsSnapshot: {
      ...fact, from: args.fromDisplay, to: args.toDisplay, valueBaseUnits: t.baseUnits.toString(),
      tokenSymbol: t.symbol, tokenContract: t.contract, decimals: t.decimals,
    },
    chainRef: txHash,
  };
}

/** 客服代建时写进 D05 快照的「是谁发现的」(系统写的是复核轮次)。 */
export const SUPPORT_DETECTED_BY = 'SUPPORT';
export const SUPPORT_DETECTED_BY_LABEL = '客服代玩家反馈';

function big(v: bigint | null): string | null {
  return v === null ? null : v.toString();
}

/**
 * D05 `ours_missing` 的建单入参 —— 与 `fiatRecon.runD05ForTenantChannel` 建这一类单同形:
 * 去重键 = **`d05RecheckDedupeKey('ours_missing', 订单 id)`**(`D05:recheck:` 前缀 → 走 D05 复核那一类现成的自愈判据);
 * 快照键名逐字一致(我方 `orderStatus · status · providerNo · paidMinor · feeMinor · currency`;
 * 对方 `status · providerNo · paidMinor · feeMinor · currency · field · detail · detectedBy · detectedByLabel`);
 * 差额 = −对方实付(负 = 平台损失,与判定纯层 `judgeFiatOrder` 的 `ours_missing` 同一符号)。
 */
export function d05OursMissingInput(args: {
  orderId: string; orderStatus: string; ours: FiatChannelFact; theirs: FiatChannelFact; detail: string;
}): {
  dedupeKey: string; orderId: string; oursSnapshot: Record<string, unknown>; theirsSnapshot: Record<string, unknown>;
  diffMinor?: bigint; diffUnit?: string;
} {
  const { ours, theirs } = args;
  return {
    dedupeKey: d05RecheckDedupeKey('ours_missing', args.orderId),
    orderId: args.orderId,
    oursSnapshot: { orderStatus: args.orderStatus, status: ours.status, providerNo: ours.providerNo, paidMinor: big(ours.paidMinor), feeMinor: big(ours.feeMinor), currency: ours.currency },
    theirsSnapshot: {
      status: theirs.status, providerNo: theirs.providerNo, paidMinor: big(theirs.paidMinor), feeMinor: big(theirs.feeMinor), currency: theirs.currency,
      field: 'status', detail: args.detail, detectedBy: SUPPORT_DETECTED_BY, detectedByLabel: SUPPORT_DETECTED_BY_LABEL,
    },
    ...(theirs.paidMinor !== null ? { diffMinor: -theirs.paidMinor, diffUnit: ours.currency } : {}),
  };
}

// ── ④ `player_claim_unverified`:去重键与快照 ──────────────────────────────────

export type SupportClaimMethod = 'crypto' | 'fiat';

/** 加密:`SUPPORT:claim:crypto:<网络>:<归一哈希>`;法币:查到订单按 `…:fiat:order:<id>`,查不到按客服填的单号 `…:fiat:ref:<单号>`。 */
export function supportClaimDedupeKey(
  a: { method: 'crypto'; network: string; txHash: string } | { method: 'fiat'; orderId: string | null; orderRef: string },
): string {
  if (a.method === 'crypto') return `${SUPPORT_CLAIM_DEDUPE_PREFIX}crypto:${a.network}:${a.txHash}`;
  return a.orderId ? `${SUPPORT_CLAIM_DEDUPE_PREFIX}fiat:order:${a.orderId}` : `${SUPPORT_CLAIM_DEDUPE_PREFIX}fiat:ref:${a.orderRef}`;
}

/** 建单记录(存进 `oursSnapshot.supportClaim`)。时刻一律 ISO 字符串。 */
export interface SupportClaimRecord {
  v: 1;
  method: SupportClaimMethod;
  network: string | null;
  txHash: string | null;
  orderRef: string | null;
  orderId: string | null;
  playerId: string;
  claimedAmount: string | null;
  note: string | null;
  reportedById: string;
  reportedAt: string;
  conclusion: SupportClaimConclusion;
  detail: string;
  /** 点查过几次(含建单那一次)。 */
  attempts: number;
  lastCheckedAt: string;
}

export function supportClaimSnapshots(rec: SupportClaimRecord): { oursSnapshot: Record<string, unknown>; theirsSnapshot: Record<string, unknown> } {
  return {
    oursSnapshot: { [SUPPORT_CLAIM_SNAPSHOT_KEY]: rec },
    theirsSnapshot: { conclusion: rec.conclusion, conclusionLabel: SUPPORT_CLAIM_CONCLUSIONS[rec.conclusion].label, detail: rec.detail, checkedAt: rec.lastCheckedAt },
  };
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** 从差错单 `oursSnapshot` 读回建单记录;形状不对 → `null`(不猜)。 */
export function parseSupportClaimRecord(oursSnapshot: unknown): SupportClaimRecord | null {
  if (!oursSnapshot || typeof oursSnapshot !== 'object' || Array.isArray(oursSnapshot)) return null;
  const r = (oursSnapshot as Record<string, unknown>)[SUPPORT_CLAIM_SNAPSHOT_KEY];
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const o = r as Record<string, unknown>;
  if (o.v !== 1 || (o.method !== 'crypto' && o.method !== 'fiat')) return null;
  if (!isSupportClaimConclusion(o.conclusion)) return null;
  const playerId = str(o.playerId); const reportedAt = str(o.reportedAt); const lastCheckedAt = str(o.lastCheckedAt);
  if (!playerId || !reportedAt || !lastCheckedAt || typeof o.attempts !== 'number') return null;
  if (o.method === 'crypto' && (!str(o.network) || !str(o.txHash))) return null;
  if (o.method === 'fiat' && !str(o.orderRef)) return null;
  return {
    v: 1, method: o.method, network: str(o.network), txHash: str(o.txHash), orderRef: str(o.orderRef), orderId: str(o.orderId),
    playerId, claimedAmount: str(o.claimedAmount), note: str(o.note), reportedById: str(o.reportedById) ?? '',
    reportedAt, conclusion: o.conclusion, detail: str(o.detail) ?? '', attempts: o.attempts, lastCheckedAt,
  };
}

// ── ⑤ 后台重试节奏 ───────────────────────────────────────────────────────────

export type SupportClaimRetryStep = 'none' | 'wait' | 'stop' | 'query';

/**
 * 这一轮对这张单做什么:
 * · 结论不是「核不了」「还没确认」→ `none`(不重试、不自动关,留给运营);
 * · 建单满 72 小时 → 还没写过停止笔记就 `stop`(写一条、不点查),写过了 `none`;
 * · 距上次点查不到最小间隔 → `wait`;否则 `query`(由调用方再扣每轮预算)。
 */
export function supportClaimRetryStep(a: {
  conclusion: SupportClaimConclusion; firstSeenAt: Date; lastCheckedAt: Date | null; now: Date; stopNoted: boolean;
}): SupportClaimRetryStep {
  if (!SUPPORT_CLAIM_CONCLUSIONS[a.conclusion].retryable) return 'none';
  if (a.now.getTime() - a.firstSeenAt.getTime() >= SUPPORT_CLAIM_RETRY_WINDOW_MS) return a.stopNoted ? 'none' : 'stop';
  if (a.lastCheckedAt && a.now.getTime() - a.lastCheckedAt.getTime() < SUPPORT_CLAIM_RETRY_MIN_INTERVAL_MS) return 'wait';
  return 'query';
}

/** 重试后结论变了的那条系统笔记。 */
export function supportClaimRecheckNote(from: SupportClaimConclusion, to: SupportClaimConclusion, detail: string, techDetail?: string | null): string {
  return `后台重新点查:结论「${SUPPORT_CLAIM_CONCLUSIONS[from].label}」→「${SUPPORT_CLAIM_CONCLUSIONS[to].label}」(${detail})${techDetail ? ` 原始报错(给运营):${techDetail}` : ''}`;
}

/**
 * 后台重查结论落到「不建单」一类(今天只有「币种不收」,T8h-2 (c))的那条系统笔记:本单随之自愈关闭。
 * 与建单时直接回「不收」同一口径(T8g,D-616「转错了就转错了,系统不用管」):不走审批、不通知。
 */
export function supportClaimNotAcceptedHealNote(from: SupportClaimConclusion, to: SupportClaimConclusion, detail: string): string {
  return `后台重新点查:结论「${SUPPORT_CLAIM_CONCLUSIONS[from].label}」→「${SUPPORT_CLAIM_CONCLUSIONS[to].label}」(${detail})。这一类结论不建单,本单随之自愈关闭`;
}

/** 客服代玩家反馈的那条系统笔记(建单与并进都写)。 */
export function supportClaimReportNote(a: {
  operatorLabel: string; at: Date; conclusion: SupportClaimConclusion | null; detail: string | null; note: string | null; merged: boolean;
  /** 节点 / 通道原始报错(只进笔记,给运营)。 */
  techDetail?: string | null;
}): string {
  const head = `客服代玩家反馈:${a.operatorLabel} ${a.at.toISOString()}`;
  const what = a.merged
    ? '(同一笔已有未关闭的差错单,并进这张,没有另建)'
    : a.conclusion ? `(当场点查结论:${SUPPORT_CLAIM_CONCLUSIONS[a.conclusion].label}${a.detail ? ` —— ${a.detail}` : ''})` : '';
  return `${head}${what}${a.techDetail ? ` 原始报错(给运营):${a.techDetail}` : ''}${a.note ? ` 备注:${a.note}` : ''}`;
}
