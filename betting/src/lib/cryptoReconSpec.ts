import { DomainError } from './domainError';
import { usdCentsFromBaseUnits, payoutBaseUnits } from './fundsMath';
import { tenantDayStr } from './reconEvidenceSpec';
import { dayWindowBounds, FULLY_SYNCED_BUFFER_MS } from './chainEvidenceSpec';
// 轮次中文全仓只此一份(D-561);「复核发现 / 历史回补发现」由它拼出,不另抄文案。
import { RUN_TRIGGER_LABEL } from './reconRunsViewSpec';

/**
 * 加密充值链上勾对(D01)与三方闭合(D20)· 判定纯层(T8a 第②段,战役「对账优化」)。
 * 无 IO、不带 `server-only` —— IO 层 `cryptoRecon.ts` 只把这里的结论落库,不许各自另判一遍
 * (与 `ledgerSpec.ts` / `chainEvidenceSpec.ts` 同一条纪律)。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.1(D01)· §3.9(批量熔断)。
 * 任务卡 `docs/campaigns/2026-09-02-对账优化/task-08a-充值勾对与批量熔断.md` §1–§2 第②段。
 *
 * ── 本卡范围(D-502/D-486)───────────────────────────────────────────────────
 * 只判**转入充值地址**(D01 逐笔对单)与**转入国库/出款地址且未被归集记录认领**
 * (`unidentified_inflow`,不明来款);充值地址/国库地址的**转出**留给 T8b(D02/D03)。
 *
 * ── ⚠️ 一处对既有取数层输出格式的假设(自曝,指挥官可核实)────────────────────
 * `ReconObservation.raw` 是 T7a/T7e 取数层原样存的第三方响应(`chainEvidence.ts` /
 * `chainEvidenceEvm.ts`),TS 类型声明里没有固定"这笔转账是哪个代币"这一字段
 * (TRON 侧的 `TronTransferRow` 接口没声明它;EVM 侧的 `EvmTransferRaw.token` 有,
 * 是代币符号字符串)。本文件按 TronGrid TRC20 交易历史接口的实际响应形状
 * (`token_info: { symbol, address, decimals }`)读取 TRON 侧的代币信息 —— **这是一个
 * 未在既有取数层代码里验证过的假设**;取不到时不当场判定,归入"核不了"而不是静默
 * 当作字段不符或跳过(见 `normalizeTokenHint` 与 IO 层的用法)。
 */

export class CryptoReconSpecError extends DomainError {}

// ── 常量(§3.9,上线后按实测改)────────────────────────────────────────────────

/** 批量熔断门槛:本轮准备新建的差错单张数(复现的不算)超过它就熔断。 */
export const CIRCUIT_BREAKER_THRESHOLD = 100;

/** 折合不足 1 美分的转账算灰尘,不建单、不计不一致,只计"已忽略"。 */
export function isDustUsdCentsAbs(usdCentsAbs: bigint): boolean {
  return usdCentsAbs < 1n;
}

/** 按代币最小单位换算 USD 分(向下取整),复用充值口径同一份纯函数(`fundsMath.ts`)。 */
export function usdCentsOfTransfer(valueBaseUnits: bigint, decimals: number): bigint {
  return usdCentsFromBaseUnits(valueBaseUnits, decimals);
}

// ── 观测分类(充值地址转入 / 国库转入 / 其余,D-486 ③)───────────────────────────

export type InflowClass = 'DEPOSIT_ADDRESS' | 'TREASURY_INFLOW' | 'OTHER';

/** 一笔归一化之后的链上转账事实(地址/txHash 大小写由 IO 层统一归一化后再传入)。 */
export interface ChainTransferFact {
  factKey: string;
  txHash: string;
  /** 事件日志位;TRON 侧没有 `event_index` 时为 `null`(退化事实,只能走退化键匹配)。 */
  logIndex: number | null;
  from: string;
  to: string;
  valueBaseUnits: bigint;
}

/**
 * 按地址集分类。**判据只看 `to`**——`from` 不参与分类(转出留给 T8b),
 * 一笔转账同时命中两个集合(充值地址收到"国库"性质的钱,理论上不该发生)时,
 * 充值地址优先,因为它有更具体的处置路径(逐笔对单)。
 */
export function classifyTransfer(
  fact: ChainTransferFact,
  addressSets: { depositAddresses: ReadonlySet<string>; treasuryAddresses: ReadonlySet<string> },
): InflowClass {
  if (addressSets.depositAddresses.has(fact.to)) return 'DEPOSIT_ADDRESS';
  if (addressSets.treasuryAddresses.has(fact.to)) return 'TREASURY_INFLOW';
  return 'OTHER';
}

// ── 清单外代币(T8g,PO 2026-09-29 D-616:不做错币识别,「用户转错了就转错了,系统不用管」)──────
//
// 「清单外代币」= 转进本平台地址的币,不是本平台在这条链上登记收的(别的合约、同名假币、空投币)。
// 对账里**直接跳过**:D01 不对单、不计「核不了」、不建单、不计熔断门槛;客服代建单点查到只有这种币 → 不建单。

export type TokenListing = 'listed' | 'outside' | 'unknown';

/**
 * 这笔转账的合约是不是这条链登记收的币 —— **按合约地址比,不按符号**(同名假 USDT 也是清单外)。
 * **唯一一份判据**:D01 勾对(`cryptoRecon.ts`)与客服代建单(`reconExceptionSupportClaimSpec.judgeCryptoClaim`)都调它。
 *
 * · `contract` 取不到(空)→ `unknown`:不知道是什么币 ≠ 转错了币,调用方按原路处理(D01 记「核不了」),不许当清单外跳过;
 * · 合约写法认不出(`keyOf` 返回 `null`)→ `outside`:登记的合约都认得出,认不出的一定不在清单里;
 * · `keyOf` 由调用方给,清单与这笔转账**过同一个归一**(IO 层用 `payoutChainCheck.addrKey`:EVM 小写去 0x、TRON 转 hex20;
 *   传进来的已是归一后的键时给恒等函数)。
 */
export function tokenListingOf(
  contract: string | null | undefined, listedContracts: readonly string[], keyOf: (contract: string) => string | null,
): TokenListing {
  if (!contract) return 'unknown';
  const k = keyOf(contract);
  if (k === null) return 'outside';
  return listedContracts.some((c) => keyOf(c) === k) ? 'listed' : 'outside';
}

/**
 * 这笔观测转的是哪个合约(T8g 起;T8h-1 从 `cryptoRecon.ts` 挪进纯层,**行为不变**,T8h-2 客服代建单复用):
 * TRON = `token_info.address`(同源 / 第三方都带);EVM 清单内的行取数层只写符号(由登记表按合约反查得来),
 * IO 层归一时已按符号回查登记表拿回合约(`tokenContract`);清单外的行取数层把**合约地址**写在 `token` 里
 * (`chainEvidenceEtherscan.ts`),即这里的 `tokenSymbol`。两样都拿不到 → `null`(判据给 `unknown`,按原路记「核不了」,
 * 不当清单外跳过)。**判清单外必须用它**,不许用 D02/D03 的 `tokenContractKey`——EVM 清单外那一行后者是 `null`。
 */
export function observedContractOf(fact: { tokenContract: string | null; tokenSymbol: string | null }, family: 'TRON' | 'EVM'): string | null {
  if (fact.tokenContract) return fact.tokenContract;
  if (family === 'EVM' && fact.tokenSymbol && /^0x[0-9a-fA-F]{40}$/.test(fact.tokenSymbol)) return fact.tokenSymbol;
  return null;
}

// ── 观测没有事件序号时的唯一匹配(T8h-1,D-621 / D-623)──────────────────────────────
//
// 真实 TronGrid / TronScan 的 TRC20 转账行**没有事件序号**(`verify/t07a/实测记录.md:66`),观测的 `logIndex` 恒为 null;
// 我方充值单的序号是入账写入点记的 0(`event_index ?? 0`),出款的序号是日志数组下标 —— 两边永远对不上序号。
// 这时按「交易号 + 收款地址 + 代币合约」三键唯一匹配(防重组闸 `deposits.ts:743-746` 同一思路),**不再要求我方单序号为 null**,
// 配上之后再比金额。**D01 对单 · D02 出款配对 · 自愈回查(`reconExceptionEscalate.gatherOursMissingFacts`)三处共用这一份**。
// 观测带序号(EVM)时三处都不走这里,行为不变。不做的两件事(卡第 1 节):逐笔反查事件序号 · 把我方单序号改成 null。

/** 无序号匹配里观测一侧的键(IO 层已归一:`to` 与我方单地址同一口径、`contractKey` 与我方单合约同一口径)。 */
export interface NoIndexFactKey {
  factKey: string;
  txHash: string;
  to: string;
  contractKey: string | null;
  valueBaseUnits: bigint;
}

/** 我方单据一侧的键。`amount` 只用来在「一张单只配一次」时挑谁配上(金额相等的优先)。 */
export interface OurTransferKey {
  txHash: string | null;
  address: string | null;
  contractKey: string | null;
  amount: bigint | null;
}

export type NoIndexMatch<T> =
  | { kind: 'none' }
  | { kind: 'unique'; item: T }
  /** 三键命中 > 1 张我方单 —— 调用方判「退化键多命中」。 */
  | { kind: 'ambiguous' }
  /** 唯一那张我方单被同交易、同地址、同合约的另一笔观测配走了(一张单只配一次)—— 调用方按「没配上」处理。 */
  | { kind: 'taken'; item: T; byFactKey: string };

/** 三键都相等才算同一笔;合约任一侧取不到 → 不算(不猜)。 */
function sameTransferKey(f: Pick<NoIndexFactKey, 'txHash' | 'to' | 'contractKey'>, k: OurTransferKey): boolean {
  return k.txHash === f.txHash && k.address === f.to && k.contractKey !== null && k.contractKey === f.contractKey;
}

/**
 * **唯一一份**无序号匹配。`peers` = 本轮(同一窗口)全部会进对单的无序号观测(含不含自己都行):同一交易、同一收款地址、
 * 同一合约的观测若不止一条而我方只有一张单(TRON 入账幂等键是「交易号:0」,同一交易的第二笔会被入账层吞掉 —— T8i 摸底),
 * **这张单只配给其中一条**:金额与单相等的优先,再按事实键字典序;其余的给 `taken`,由调用方按「我方漏单」处理
 * (那正是被吞的那笔钱,对账是目前唯一能把它暴露出来的地方,指挥官 T8h-1 补充)。挑选只看入参、与处理顺序无关,
 * 每条观测各自调用得到互补的结论。
 */
export function matchByTxAddressContract<T>(
  fact: NoIndexFactKey,
  peers: readonly NoIndexFactKey[],
  candidates: readonly T[],
  keyOf: (c: T) => OurTransferKey,
): NoIndexMatch<T> {
  const hits = candidates.filter((c) => sameTransferKey(fact, keyOf(c)));
  if (hits.length === 0) return { kind: 'none' };
  if (hits.length > 1) return { kind: 'ambiguous' };
  const item = hits[0];
  const amount = keyOf(item).amount;
  const rivals = peers.filter((p) => p.factKey !== fact.factKey && p.txHash === fact.txHash && p.to === fact.to && p.contractKey === fact.contractKey);
  const eq = (p: NoIndexFactKey) => amount !== null && p.valueBaseUnits === amount;
  let winner = fact;
  for (const p of rivals) {
    if (eq(p) !== eq(winner) ? eq(p) : p.factKey < winner.factKey) winner = p;
  }
  if (winner.factKey !== fact.factKey) return { kind: 'taken', item, byFactKey: winner.factKey };
  return { kind: 'unique', item };
}

// ── 逐笔对单(§3.1 第 4 条:主键 + 人工入账退化键,唯一命中才算)────────────────

export type OurOrderStatusForMatch = 'CREATED' | 'CONFIRMING' | 'CREDITED' | 'EXPIRED' | 'FAILED' | 'REVERSED';

/** 我方候选订单的判定输入(地址/txHash 已由 IO 层归一化)。 */
export interface OurOrderFact {
  id: string;
  status: OurOrderStatusForMatch;
  txHash: string | null;
  logIndex: number | null;
  address: string | null;
  /** 入账时记下的代币合约,经 `addrKey` 归一(T8h-1,无序号匹配的第三个键);取不到为 `null`。 */
  tokenContractKey: string | null;
  receivedBaseUnits: bigint | null;
  /** `deposits.ts` 「低于最小额留痕」单(`metadata.skipped === 'below_min'`)——算一致,不建单。判据只有 {@link isBelowMinPlaceholder} 一份。 */
  belowMinPlaceholder: boolean;
}

/**
 * 「低于最小额留痕」单的判据(D01 对单用它填 `belowMinPlaceholder`;T41 起客服代建点查也用这一份,
 * 同一笔在勾对里算「一致、不建单」,代建时就回「低于最低充值额,按规则不入账」、不建单 —— 两处口径一致)。
 * 写入点 `deposits.ts`:`metadata = { skipped: 'below_min', minUsdCents, receivedUsdCents }`。
 */
export function isBelowMinPlaceholder(metadata: unknown): boolean {
  return !!metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    && (metadata as Record<string, unknown>).skipped === 'below_min';
}

/** 我方充值单 → 无序号匹配的键。D01 对单与自愈回查共用(T8h-1)。 */
export function ourOrderMatchKey(o: OurOrderFact): OurTransferKey {
  return { txHash: o.txHash, address: o.address, contractKey: o.tokenContractKey, amount: o.receivedBaseUnits };
}

export type ObservationMatchVerdict =
  | { outcome: 'dust' }
  | { outcome: 'consistent'; orderId: string }
  | { outcome: 'pending'; orderId: string }
  | { outcome: 'exception'; kind: 'ours_missing' }
  | { outcome: 'exception'; kind: 'amount_diff'; orderId: string }
  | { outcome: 'exception'; kind: 'field_diff'; orderId: string | null; detail: string };

/**
 * 一条"充值地址转入"观测,对照我方候选订单集合(已由 IO 层限定在同地址 / 同网络 /
 * 窗口 + 2 小时缓冲内)判定。**匹配优先级**:
 * · 观测带序号(EVM):① 主键(txHash+logIndex,唯一)② 退化键(txHash+地址+金额,仅比对 `logIndex === null` 的
 *   人工入账单,唯一命中才算,多命中 = `field_diff`「退化键多命中」)—— T8h-1 一字未改;
 * · 观测无序号(TRON,T8h-1):按「交易号 + 收款地址 + 代币合约」唯一匹配({@link matchByTxAddressContract},
 *   不要求我方单序号为 null),多命中 = 「退化键多命中」;单被同交易的另一笔配走 = 没配上(`ours_missing`);
 *   配上之后照常比金额(不符 → `amount_diff`)。`noIndex.peers` 是本窗口全部会进对单的无序号观测。
 */
export function matchObservationAgainstOrders(
  fact: ChainTransferFact,
  usdCentsAbs: bigint,
  candidateOrders: readonly OurOrderFact[],
  noIndex: { contractKey: string | null; peers: readonly NoIndexFactKey[] },
): ObservationMatchVerdict {
  if (isDustUsdCentsAbs(usdCentsAbs)) return { outcome: 'dust' };

  let matched: OurOrderFact | null = null;
  if (fact.logIndex !== null) {
    matched = candidateOrders.find((o) => o.txHash === fact.txHash && o.logIndex === fact.logIndex) ?? null;
    if (!matched) {
      const degenerate = candidateOrders.filter(
        (o) => o.logIndex === null && o.txHash === fact.txHash && o.address === fact.to && o.receivedBaseUnits === fact.valueBaseUnits,
      );
      if (degenerate.length === 1) matched = degenerate[0];
      else if (degenerate.length > 1) {
        return { outcome: 'exception', kind: 'field_diff', orderId: null, detail: '退化键多命中' };
      }
    }
  } else {
    const m = matchByTxAddressContract(
      { factKey: fact.factKey, txHash: fact.txHash, to: fact.to, contractKey: noIndex.contractKey, valueBaseUnits: fact.valueBaseUnits },
      noIndex.peers, candidateOrders, ourOrderMatchKey,
    );
    if (m.kind === 'ambiguous') return { outcome: 'exception', kind: 'field_diff', orderId: null, detail: '退化键多命中' };
    if (m.kind === 'unique') matched = m.item;
  }

  if (!matched) return { outcome: 'exception', kind: 'ours_missing' };
  if (matched.belowMinPlaceholder) return { outcome: 'consistent', orderId: matched.id }; // 低于最小额留痕算一致
  if (matched.status === 'CONFIRMING') return { outcome: 'pending', orderId: matched.id };
  if (matched.address !== fact.to) {
    return { outcome: 'exception', kind: 'field_diff', orderId: matched.id, detail: '地址不符' };
  }
  if (matched.receivedBaseUnits !== fact.valueBaseUnits) {
    return { outcome: 'exception', kind: 'amount_diff', orderId: matched.id };
  }
  return { outcome: 'consistent', orderId: matched.id };
}

// ── 我方有、链上无(§3.1 第 5 条:先按哈希点查一次)──────────────────────────────

export type PointQueryVerdict =
  | { found: true; equalAmount: boolean }
  | { found: false }
  | { lookupFailed: true };

export type UnmatchedOrderVerdict =
  | { outcome: 'consistent' }
  | { outcome: 'pending' }
  | { outcome: 'exception'; kind: 'theirs_missing' }
  | { outcome: 'unresolvable' };

/**
 * 一张"我方有、窗口内观测里没找到"的订单:`CONFIRMING` → 待判,不建单;
 * 其余状态按点查结果判 —— 点查到且相等 → 一致(落在相邻窗口);
 * 点查不到或不等 → `theirs_missing`;点查失败 → 核不了,不建单。
 */
export function verdictForUnmatchedOrder(status: OurOrderStatusForMatch, pq: PointQueryVerdict): UnmatchedOrderVerdict {
  if (status === 'CONFIRMING') return { outcome: 'pending' };
  if ('lookupFailed' in pq) return { outcome: 'unresolvable' };
  if (pq.found && pq.equalAmount) return { outcome: 'consistent' };
  return { outcome: 'exception', kind: 'theirs_missing' };
}

// ── 三方闭合(D20,§3.1 第 6 条)────────────────────────────────────────────────

export interface LedgerLinkFact {
  /**
   * 按**全部已知幂等键格式**(见 `cryptoRecon.ts` D20 段落头注释的入账路径表)精确查到的凭证条数。
   * 加密充值有两条入账路,各自的幂等键格式不同,必须两个都查、不许只查一个,也不许按金额+时间模糊找。
   */
  matchedEntryCount: number;
  /** 恰好命中 1 条时,那条凭证 `USER+` 腿的金额(USD 分);0 条或 >1 条时判不到唯一,记 `null`。 */
  journalAmountUsdCents: bigint | null;
  creditedUsdCents: bigint;
}

export type LedgerLinkVerdict =
  | { outcome: 'consistent' }
  /**
   * `reason` 区分三种「断链」成因,写进建单的 `theirsSnapshot` 供运营看:
   * `no_journal` = 一条凭证都没查到;`amount_mismatch` = 查到恰好 1 条但金额对不上;
   * `multiple_matches` = 查到 >1 条(两条入账路都留了痕,同一张单被记了两次凭证)。
   * 三者**都算 D20 断链**、维持 `ledger_link_missing` 这一细类与 CRITICAL 严重度不降级 ——
   * `multiple_matches` 不当作 `field_diff`(NORMAL)处理:它意味着同一张充值单可能被
   * 两条入账路各记了一次凭证(双重入账风险),触发紧急程度不比「零凭证」低,不该被自动降级。
   */
  | { outcome: 'exception'; kind: 'ledger_link_missing'; reason: 'no_journal' | 'amount_mismatch' | 'multiple_matches' };

export function verdictForLedgerLink(fact: LedgerLinkFact): LedgerLinkVerdict {
  if (fact.matchedEntryCount === 0) return { outcome: 'exception', kind: 'ledger_link_missing', reason: 'no_journal' };
  if (fact.matchedEntryCount > 1) return { outcome: 'exception', kind: 'ledger_link_missing', reason: 'multiple_matches' };
  if (fact.journalAmountUsdCents !== fact.creditedUsdCents) return { outcome: 'exception', kind: 'ledger_link_missing', reason: 'amount_mismatch' };
  return { outcome: 'consistent' };
}

// ── 不明来款(§3.1 第 3 条:国库/出款地址收到、且未被归集记录认领的外部转入)────────

export type TreasuryInflowVerdict = { outcome: 'consistent' } | { outcome: 'exception'; kind: 'unidentified_inflow' };

export function verdictForTreasuryInflow(hasMatchingSweepRecord: boolean): TreasuryInflowVerdict {
  return hasMatchingSweepRecord ? { outcome: 'consistent' } : { outcome: 'exception', kind: 'unidentified_inflow' };
}

/**
 * 不明来款单上的**金额**(T12a,D-583:此前建单不写金额,空差额被当成 0,一个人就能「确认无需处理」关掉一笔真钱)。
 *  · `diffMinor` = 链上转入的代币最小单位,**正数 = 平台多出**(与差额符号约定一致);
 *  · `diffUnit` = 这笔转账自己的代币(不是这条链的出款币);
 *  · `diffUsdCents` = 与 D01 充值地址那一支**同一个换算函数**(`usdCentsOfTransfer`);代币精度取不到 → 留空并写原因,
 *    **绝不写 0**(写 0 = 「确认不追回」「按金额升严重」全部按 0 算,正是这张卡要堵的口子)。
 */
export function unidentifiedInflowDiff(fact: { valueBaseUnits: bigint; decimals: number | null; tokenSymbol: string | null }): {
  diffMinor: bigint; diffUsdCents: bigint | null; diffUnit: string | null; usdUnavailableReason: string | null;
} {
  const usd = fact.decimals !== null ? usdCentsOfTransfer(fact.valueBaseUnits, fact.decimals) : null;
  return {
    diffMinor: fact.valueBaseUnits,
    diffUsdCents: usd,
    diffUnit: fact.tokenSymbol,
    usdUnavailableReason: usd === null ? '代币精度取不到(清单外代币或取数层没给代币信息),美元金额换算不了' : null,
  };
}

/**
 * 存量**已关闭**、当初建单没写金额的不明来款单:这一轮补上金额之后**不许因此重开**(T12a 任务卡第 1 节第 2 条)。
 * 判据只看「已关闭 / 已自愈 且 差额为空」—— 差额为空只可能是 T12a 之前建的单;关掉它的人当时看到的就是那张没金额的单,
 * 重开要人来决定(差错台「重开」),不由补数据的这一轮替人决定。
 */
export function keepClosedStockInflowClosed(prior: { status: string; diffMinor: bigint | null } | null): boolean {
  return !!prior && (prior.status === 'CLOSED' || prior.status === 'AUTO_CLEARED') && prior.diffMinor === null;
}

// ── dedupeKey(§1 第 7 条)──────────────────────────────────────────────────────

/**
 * `D01:<细类>:<网络>:<txHash>:<logIndex>`(链上事实缺 logIndex 时退化用 `factKey` 兜底,
 * 保持"同一件事只开一张"不变);人工入账单(退化键匹配到的订单)改按
 * `D01:<细类>:order:<订单id>`;D20 固定 `D20:ledger_link_missing:order:<订单id>`;
 * 不明来款 `D01:unidentified_inflow:<网络>:<txHash>:<logIndex>`。
 */
export function d01DedupeKeyForChainFact(kind: string, network: string, fact: Pick<ChainTransferFact, 'txHash' | 'logIndex' | 'factKey'>): string {
  const idx = fact.logIndex !== null ? String(fact.logIndex) : fact.factKey;
  return `D01:${kind}:${network}:${fact.txHash}:${idx}`;
}

export function d01DedupeKeyForOrder(kind: string, orderId: string): string {
  return `D01:${kind}:order:${orderId}`;
}

export function d20DedupeKeyForOrder(orderId: string): string {
  return `D20:ledger_link_missing:order:${orderId}`;
}

// ── 本轮结论四数 + 覆盖率,批量熔断(§1 第 2/9 条,§3.9)─────────────────────────

export interface RoundTally {
  consistentCount: number;
  mismatchCount: number;
  unresolvableCount: number;
  pendingCount: number;
  expectedCount: number;
  scannedCount: number;
}

export interface CircuitBreakerInput {
  /** 本轮准备新建的差错单张数——`openOrRecur` 会判为"复现"的(已存在同 `dedupeKey` 的行)不算。 */
  newExceptionCandidateCount: number;
  threshold: number;
  /** 该 (租户,维度,窗口) 是否已有一条未处理(`OPEN`)的熔断记录。 */
  hasOpenBreak: boolean;
  /** 该窗口最近一条熔断记录是否已被运营"放行"(第③段功能,本段恒为 `false`)。 */
  releasedForThisWindow: boolean;
}

export type CircuitBreakerVerdict =
  | { breaker: false }
  /** `isNewBreach = true` 时 IO 层才需要写新记录 + 发告警(`hasOpenBreak` 为 false 的那一刻)。 */
  | { breaker: true; isNewBreach: boolean };

/** §3.9 判定口径:放行 → 不看门槛;已有未处理熔断 → 继续核不了但不重复告警;否则按候选数比门槛。 */
export function circuitBreakerVerdict(input: CircuitBreakerInput): CircuitBreakerVerdict {
  if (input.releasedForThisWindow) return { breaker: false };
  if (input.hasOpenBreak) return { breaker: true, isNewBreach: false };
  if (input.newExceptionCandidateCount > input.threshold) return { breaker: true, isNewBreach: true };
  return { breaker: false };
}

/**
 * 熔断时整轮结论改写:一张都不建、四个数清零改成"全核不了",原因写明候选张数
 * (已有未处理熔断时不必重复候选数,写"待运营处理")。未熔断则原样返回传入的四数。
 */
export function roundTallyUnderBreaker(
  normalTally: RoundTally,
  breaker: CircuitBreakerVerdict,
  candidateCount: number,
): { tally: RoundTally; unresolvableReason: string | null } {
  if (!breaker.breaker) return { tally: normalTally, unresolvableReason: null };
  const reason = breaker.isNewBreach
    ? `核不了(疑似数据源批量异常,候选 ${candidateCount} 张)`
    : '核不了(疑似批量异常,待运营处理)';
  return {
    tally: {
      consistentCount: 0, mismatchCount: 0, pendingCount: 0,
      unresolvableCount: Math.max(1, normalTally.expectedCount),
      expectedCount: normalTally.expectedCount, scannedCount: normalTally.scannedCount,
    },
    unresolvableReason: reason,
  };
}

/**
 * ════════════════════════════════════════════════════════════════════════════
 * D02(加密出款正反向核对)· D03(归集反向核对)判定纯层(T8b,战役「对账优化」)。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.2(D02)· §3.3(D03)。
 * 任务卡 `docs/campaigns/2026-09-02-对账优化/task-08b-出款与归集反向核对.md` §1(D-513)。
 *
 * ── 与上面 D01 的关系(合入清单第 6 条:哪一半共用、哪一半刻意不同)───────────────
 * **共用**:观测事实形状 `ChainTransferFact`、灰尘判据、USD 换算、批量熔断判据
 * (`circuitBreakerVerdict`/`roundTallyUnderBreaker`/`CIRCUIT_BREAKER_THRESHOLD`)、
 * D20 账本闭合判据(`verdictForLedgerLink`——D02 的提现↔凭证核对直接复用这一份,
 * 不再写第二份判定;IO 层各自查各自的幂等键)。
 * **刻意不同**:① 地址归一化——D01 的 `classifyTransfer`/`normalizeAddress` 走
 * `cryptoRecon.ts` 自己的一套(EVM 小写、TRON 原样 base58);D02/D03 的地址比较
 * 一律走 `payoutChainCheck.addrKey`(EVM 40 位十六进制不带 0x、TRON 转 hex20),
 * 与 `withdrawals.ts`/`payoutWatcher.ts` 判断"是不是本租户金库地址"用的是同一个
 * 归一化口径(D-513 第2条明文)。两套归一化不会互相污染:D01 的地址集合只在
 * `cryptoRecon.ts` 里 D01 自己的函数间传递,D02/D03 的地址集合(`treasuryKeys`/
 * `depositAddresses` 的 addrKey 版本)只在本文件与 D02/D03 的 IO 函数间传递,
 * 从未混用同一个 `Set`。② 判据的方向——D01 只看 `to`(转入),D02/D03 只看 `from`
 * (转出),转出观测本就是 D01 的 `classifyTransfer` 判成 `OTHER` 之后被 D01 丢弃的
 * 那一部分,两边互不相交。**收敛条件**:两套地址归一化短期内不合并——`addrKey`
 * 是出款/存疑核对那条线在用、`normalizeAddress` 是充值核对那条线在用,各自的
 * 消费方不同,合并需要一次专门评审两条线全部调用点,不在本卡范围。
 */

// ── 转出分类(§1 第3/6条:判据只看 from——与 D01 的 classifyTransfer 对称,那边只看 to)──

export type OutflowClass = 'TREASURY_OUTFLOW' | 'DEPOSIT_OUTFLOW' | 'OTHER';

/**
 * 按地址集分类一笔"转出"观测。`fact.from`/`addressSets` 必须已经过**同一套**归一化
 * (D02/D03 走 `payoutChainCheck.addrKey`,IO 层负责,纯层不管归一化本身)。
 * 国库优先(理论上一个地址不该同时是国库与充值地址;若真的发生,D02 的严重度判定
 * 排在更前面处理,与 D01"充值地址优先"对称,理由各自写在各自的判据里)。
 */
export function classifyOutflow(
  fact: Pick<ChainTransferFact, 'from'>,
  addressSets: { depositAddresses: ReadonlySet<string>; treasuryAddresses: ReadonlySet<string> },
): OutflowClass {
  if (addressSets.treasuryAddresses.has(fact.from)) return 'TREASURY_OUTFLOW';
  if (addressSets.depositAddresses.has(fact.from)) return 'DEPOSIT_OUTFLOW';
  return 'OTHER';
}

// ── D02 正反向共用的提现匹配(§1 第3/5条:"与正向共用同一份匹配函数,不写第二份")───

export type OurWithdrawalStatusForMatch = 'SENT' | 'CONFIRMED';

/** 我方候选提现的判定输入(地址/代币合约已由 IO 层经 `addrKey` 归一化)。 */
/**
 * 一笔提现的**出款净额**(代币最小单位)。净额口径与 `withdrawals.ts:806-807` 逐字节一致
 * (`metadata.netCents` 优先,没有则 `amount`),换算只用 `fundsMath.payoutBaseUnits` 这一个纯函数。
 * 出款代币精度取不到(2026-09-02 之前的历史行)→ `null`,调用方按「核不了」处理,不回落到全局配置。
 *
 * **D02(`cryptoRecon.ts`)与准调节表(T15,`reconBalanceSheet.ts` 的我方应有余额)共用这一个函数**,
 * 两边的「已上链出款净额」不各算一份(卡 §1 第 4 条「与 D02 同口径」)。
 */
export function withdrawalNetBaseUnits(t: { amount: bigint; metadata: unknown; payoutTokenDecimals: number | null }): bigint | null {
  if (t.payoutTokenDecimals == null) return null;
  const meta = (t.metadata && typeof t.metadata === 'object' && !Array.isArray(t.metadata) ? t.metadata : {}) as { netCents?: string };
  const netCents = meta.netCents ? BigInt(meta.netCents) : t.amount;
  return payoutBaseUnits(netCents, t.payoutTokenDecimals);
}

export interface OurWithdrawalFact {
  id: string;
  status: OurWithdrawalStatusForMatch;
  txHash: string | null;
  /** 从 `payoutLogRef` 解析;还没被 `confirmPayout` 写入(仍是 SENT)时为 `null`。 */
  logIndex: number | null;
  toAddress: string | null;
  tokenContract: string | null;
  netBaseUnits: bigint | null;
}

export interface PayoutOutflowPairing {
  /** 配对成功(链上转出观测 ↔ 我方提现),交给 `compareWithdrawalToOutflow` 逐条比对。 */
  paired: { fact: ChainTransferFact; withdrawal: OurWithdrawalFact }[];
  /** 观测里有、找不到对应我方提现——D02 反向候选(内部划转 / 未登记转出)。 */
  unmatchedFacts: ChainTransferFact[];
  /** 我方有(SENT/CONFIRMED)、本窗口观测里找不到对应转出——D02 正向候选,交给点查。 */
  unmatchedWithdrawals: OurWithdrawalFact[];
  /** 退化键(txHash+收款地址)多命中,找不出唯一对应的提现单——反向的 field_diff。 */
  ambiguousFacts: { fact: ChainTransferFact; detail: string }[];
}

/**
 * D02 正反向共用的唯一匹配函数(D-513 第3/5条明文"共用同一份，不写第二份")。
 * 一次把"国库转出"观测集合与我方 SENT/CONFIRMED 提现集合配对:
 * · 观测带序号(EVM):有 `payoutLogRef`(`logIndex` 非空,已被 `confirmPayout` 写入)的按 (txHash, logIndex) 精确配;
 *   没有的(仍 SENT)按 (txHash, 收款地址) 退化配,唯一命中才算,多命中记入 `ambiguousFacts`
 *   (与 D01 的 `matchObservationAgainstOrders` 同一条纪律)—— T8h-1 一字未改;
 * · 观测无序号(TRON,T8h-1):不管提现有没有 `payoutLogRef`,一律按「交易号 + 收款地址 + 代币合约」唯一匹配
 *   ({@link matchByTxAddressContract},与 D01 / 自愈回查同一份),一张提现只配给一条观测(金额相等的优先),
 *   多命中记入 `ambiguousFacts`。
 */
export function pairOutflowFactsWithWithdrawals(
  facts: readonly (ChainTransferFact & { tokenContractKey: string | null })[],
  withdrawals: readonly OurWithdrawalFact[],
): PayoutOutflowPairing {
  const usedWithdrawalIds = new Set<string>();
  const paired: PayoutOutflowPairing['paired'] = [];
  const unmatchedFacts: ChainTransferFact[] = [];
  const ambiguousFacts: PayoutOutflowPairing['ambiguousFacts'] = [];
  const noIndexKeyOf = (f: ChainTransferFact & { tokenContractKey: string | null }): NoIndexFactKey => ({
    factKey: f.factKey, txHash: f.txHash, to: f.to, contractKey: f.tokenContractKey, valueBaseUnits: f.valueBaseUnits,
  });
  const noIndexPeers = facts.filter((f) => f.logIndex === null).map(noIndexKeyOf);
  const withdrawalKey = (w: OurWithdrawalFact): OurTransferKey => ({ txHash: w.txHash, address: w.toAddress, contractKey: w.tokenContract, amount: w.netBaseUnits });
  for (const fact of facts) {
    let matched: OurWithdrawalFact | null = null;
    if (fact.logIndex !== null) {
      matched = withdrawals.find((w) => w.txHash === fact.txHash && w.logIndex === fact.logIndex) ?? null;
      if (!matched) {
        const degenerate = withdrawals.filter((w) => w.logIndex === null && w.txHash === fact.txHash && w.toAddress === fact.to);
        if (degenerate.length === 1) matched = degenerate[0];
        else if (degenerate.length > 1) { ambiguousFacts.push({ fact, detail: '退化键多命中' }); continue; }
      }
    } else {
      const m = matchByTxAddressContract(noIndexKeyOf(fact), noIndexPeers, withdrawals, withdrawalKey);
      if (m.kind === 'ambiguous') { ambiguousFacts.push({ fact, detail: '退化键多命中' }); continue; }
      if (m.kind === 'unique') matched = m.item;
    }
    if (matched) { paired.push({ fact, withdrawal: matched }); usedWithdrawalIds.add(matched.id); }
    else unmatchedFacts.push(fact);
  }
  const unmatchedWithdrawals = withdrawals.filter((w) => !usedWithdrawalIds.has(w.id));
  return { paired, unmatchedFacts, unmatchedWithdrawals, ambiguousFacts };
}

export type WithdrawalCompareVerdict =
  | { outcome: 'consistent' }
  | { outcome: 'exception'; kind: 'amount_diff' }
  | { outcome: 'exception'; kind: 'field_diff'; detail: string };

/** 配对成功之后的字段比对(§1 第3条"比"那一句):收款地址 · 代币合约 · 净额原始单位,容差 0。 */
export function compareWithdrawalToOutflow(
  wd: OurWithdrawalFact, fact: Pick<ChainTransferFact, 'to' | 'valueBaseUnits'>, factTokenContract: string | null,
): WithdrawalCompareVerdict {
  if (wd.toAddress !== null && wd.toAddress !== fact.to) return { outcome: 'exception', kind: 'field_diff', detail: '收款地址不符' };
  if (wd.tokenContract !== null && factTokenContract !== null && wd.tokenContract !== factTokenContract) {
    return { outcome: 'exception', kind: 'field_diff', detail: '代币合约不符' };
  }
  if (wd.netBaseUnits !== null && wd.netBaseUnits !== fact.valueBaseUnits) return { outcome: 'exception', kind: 'amount_diff' };
  return { outcome: 'consistent' };
}

// ── D02 正向:我方有、本窗口观测没有 → 点查(§1 第3条,与 D01 的 verdictForUnmatchedOrder 同构)──

export type UnmatchedWithdrawalVerdict =
  | { outcome: 'consistent' }
  | { outcome: 'exception'; kind: 'theirs_missing' }
  | { outcome: 'unresolvable' };

/**
 * 一张"我方有(SENT/CONFIRMED)、本窗口观测里没找到对应转出"的提现:点查到且相等 → 一致;
 * 点查不到或不等 → `theirs_missing`;点查失败 → 核不了,不建单。**DISPUTED 单不传进来
 * 这个函数**——IO 层在建候选集合时就把它们分流成"核不了、不比"(§1 第3条明文),
 * 不会走到这里。
 */
export function verdictForUnmatchedWithdrawal(pq: PointQueryVerdict): UnmatchedWithdrawalVerdict {
  if ('lookupFailed' in pq) return { outcome: 'unresolvable' };
  if (pq.found && pq.equalAmount) return { outcome: 'consistent' };
  return { outcome: 'exception', kind: 'theirs_missing' };
}

// ── D02 反向:观测有、我方提现里配不上 → 内部划转 / T12 占位 / 未登记转出(§1 第5条)──────

export type OutflowReverseVerdict =
  | { outcome: 'consistent' }
  /** 「已审批的不明来款退回」(PRD §3.2 第三种出路,归 T12)。**T12 接入后在此认领**——
   *  这条分支现在恒不命中(下面 `t12ApprovedRefund` 参数恒传 `false`),留一个明确的
   *  判定位置与注释,免得下一个人在别处新开一个"退回"分支(合入清单第6条:两套并存)。 */
  | { outcome: 't12_pending_placeholder' }
  | { outcome: 'exception'; kind: 'unregistered_outflow' };

/**
 * 一笔"国库转出"观测,配不上任何我方提现时的归类(§1 第5条):收款方也是本租户国库地址
 * (内部划转)→ 一致;否则先过 T12 占位分支(现在恒不命中);再否则 → `unregistered_outflow`
 * (严重)。
 */
export function verdictForTreasuryOutflowUnmatched(
  isInternalTransfer: boolean,
  t12ApprovedRefund: boolean,
): OutflowReverseVerdict {
  if (isInternalTransfer) return { outcome: 'consistent' };
  if (t12ApprovedRefund) return { outcome: 't12_pending_placeholder' };
  return { outcome: 'exception', kind: 'unregistered_outflow' };
}

// ── D03 反向:充值地址转出(§1 第6条)──────────────────────────────────────────

export type DepositOutflowVerdict =
  | { outcome: 'consistent' }
  /** 没有 `SweepRecord`——等归集补录(`sweepVerify.ts` 的职责),不建单。 */
  | { outcome: 'pending' }
  | { outcome: 'exception'; kind: 'unregistered_outflow' };

/**
 * 一笔"充值地址转出"观测:收款方是本租户国库地址 → 查 `SweepRecord`(有则一致,
 * 没有则待判、不建单——补录是 `sweepVerify.ts` 的职责,本卡不写第二份补录);
 * 收款方不是本租户已登记地址 → `unregistered_outflow`。
 */
export function verdictForDepositOutflow(isTreasuryDestination: boolean, hasSweepRecord: boolean): DepositOutflowVerdict {
  if (!isTreasuryDestination) return { outcome: 'exception', kind: 'unregistered_outflow' };
  return hasSweepRecord ? { outcome: 'consistent' } : { outcome: 'pending' };
}

// ── dedupeKey(§1 第9条)────────────────────────────────────────────────────────

export function d02DedupeKeyForChainFact(kind: string, network: string, fact: Pick<ChainTransferFact, 'txHash' | 'logIndex' | 'factKey'>): string {
  const idx = fact.logIndex !== null ? String(fact.logIndex) : fact.factKey;
  return `D02:${kind}:${network}:${fact.txHash}:${idx}`;
}

export function d02DedupeKeyForWithdrawal(kind: string, withdrawalId: string): string {
  return `D02:${kind}:withdrawal:${withdrawalId}`;
}

export function d03DedupeKeyForChainFact(kind: string, network: string, fact: Pick<ChainTransferFact, 'txHash' | 'logIndex' | 'factKey'>): string {
  const idx = fact.logIndex !== null ? String(fact.logIndex) : fact.factKey;
  return `D03:${kind}:${network}:${fact.txHash}:${idx}`;
}

export function d20DedupeKeyForWithdrawal(withdrawalId: string): string {
  return `D20:ledger_link_missing:withdrawal:${withdrawalId}`;
}

// ══ T8c:T+1 / T+7 复核 · 链重组撤销 · 「复核发现」(战役「对账优化」,D-514)═════════════════
//
// 任务卡 `docs/campaigns/2026-09-02-对账优化/task-08c-复核与重组.md` §1。PRD §2.0.3(D01 / D02 链上
// T+1 · T+7,后一次覆盖前一次;由一致变不一致 → 新建差错单并标「复核发现」)· §3.1(重组撤销,严重)。
//
// ── 与 D05(`fiatReconSpec.dueRecheckWindows`)的关系(合入清单第 6 条:两套并存)────────────
// **共用的口径**:「调度停了几天,恢复后补扫回看范围内到期未复核的窗口,不是只看前 1 天 / 前 7 天」
// 与「回看 8 天」两条,两边数字相同、语义相同。**刻意不同的一半**:D05 的时点登记在
// `reconRuleRegistry.ts` 的 `recheck` 字段、窗口按通道适配器的日切、到期 = 那天日界 + 1 小时;
// 加密这边窗口按**租户时区**(同 T8a 的调度判断),到期 = 窗口终点 + n 天 + 1 小时
// (取数层「取全了」的同一条缓冲 `FULLY_SYNCED_BUFFER_MS`,由调用方传入)—— 把它塞进登记表那个
// 字段会让「日界 + candidateWindowMs(D01 是 2 小时,那是我方订单的候选缓冲)」冒充到期时刻,
// 两个数的意思不同。**收敛条件**:再出现第三个有多次复核的维度时,把「到期窗口枚举」抽成一个带
// (时点表, 日切, 到期缓冲) 三个参数的纯函数,两边都改调它。

/** 加密勾对的两个复核轮次。 */
export type CryptoRecheckTrigger = 'RECHECK_T1' | 'RECHECK_T7';

/** 复核时点(D-514 ①):窗口 D 在第 1 天与第 7 天各复核一次。 */
export const CRYPTO_RECHECK_AFTER: readonly { readonly trigger: CryptoRecheckTrigger; readonly days: number }[] = [
  { trigger: 'RECHECK_T1', days: 1 },
  { trigger: 'RECHECK_T7', days: 7 },
];

/** 到期超过这么多天还没复核的不再补(D-514 ①,与 D05 同一个数)。 */
export const CRYPTO_RECHECK_LOOKBACK_DAYS = 8;

export interface DueCryptoRecheckWindow {
  windowDate: string;
  trigger: CryptoRecheckTrigger;
  dueAt: Date;
}

export function isCryptoRecheckTrigger(t: string | null | undefined): t is CryptoRecheckTrigger {
  return t === 'RECHECK_T1' || t === 'RECHECK_T7';
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 复核到期缓冲 = 取数层「取全了」的同一条缓冲 `chainEvidenceSpec.FULLY_SYNCED_BUFFER_MS`(1 小时)。
 * 调度器(`cryptoRecon.runCryptoReconSweep`)把它传给 {@link dueCryptoRecheckWindows},回补轮判 T+7
 * ({@link judgeTriggerOf})直接用它 —— 两处同一个数(T9c r2,合入清单第 6 条)。
 */
export const CRYPTO_RECHECK_BUFFER_MS = FULLY_SYNCED_BUFFER_MS;

/**
 * 窗口 D 的 T+n 复核**到期时刻** = D 的日界终点(按租户时区)+ n 天 + `bufferMs`。**唯一一份**:
 * 自动复核的到期枚举 {@link dueCryptoRecheckWindows} 与回补轮「是否已到 T+7」{@link judgeTriggerOf} 都算它。
 */
export function recheckDueAt(windowDate: string, days: number, tzOffsetMin: number, bufferMs: number): Date {
  return new Date(dayWindowBounds(windowDate, tzOffsetMin).end.getTime() + days * DAY_MS + bufferMs);
}

/**
 * 此刻已到期、且到期不超过 {@link CRYPTO_RECHECK_LOOKBACK_DAYS} 天的全部 (窗口, 复核轮次),按到期升序。
 * 窗口 D 的 T+n 到期时刻见 {@link recheckDueAt}。**不看库**——哪些已经跑过由 IO 层按
 * (租户, 维度, 窗口, trigger) 查 `ReconRun` 决定。定时任务停了几天,恢复后回看范围内的都会列出来。
 */
export function dueCryptoRecheckWindows(now: Date, tzOffsetMin: number, bufferMs: number): DueCryptoRecheckWindow[] {
  const today = tenantDayStr(now, tzOffsetMin);
  const todayStart = dayWindowBounds(today, tzOffsetMin).start.getTime();
  const out: DueCryptoRecheckWindow[] = [];
  for (const { trigger, days } of CRYPTO_RECHECK_AFTER) {
    for (let back = 1; back <= days + CRYPTO_RECHECK_LOOKBACK_DAYS + 1; back++) {
      // 中午取日,避开日界本身的舍入(与 `fiatReconSpec.addDays` 同一手法)。
      const windowDate = tenantDayStr(new Date(todayStart - back * DAY_MS + 12 * 60 * 60 * 1000), tzOffsetMin);
      const dueAt = recheckDueAt(windowDate, days, tzOffsetMin, bufferMs);
      const age = now.getTime() - dueAt.getTime();
      if (age < 0 || age >= CRYPTO_RECHECK_LOOKBACK_DAYS * DAY_MS) continue;
      out.push({ windowDate, trigger, dueAt });
    }
  }
  return out.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.windowDate.localeCompare(b.windowDate));
}

/**
 * 复核轮只认本轮取数层实际取到的事实(D-514 ②)。`seenFactKeys` 不传 = 定时首轮 / 人工重跑,
 * 照旧用该窗口全部观测(行为不变);传了 = 只留事实键在集合里的观测。
 * **为什么不能读全部**:观测表「内容不变不写新行」,一笔从链上消失的交易旧观测仍在库里,
 * 读全部会把它当成还在,重组永远抓不到。
 */
export function observationsSeenThisRound<T extends { factKey: string }>(observations: readonly T[], seenFactKeys: readonly string[] | undefined): T[] {
  if (!seenFactKeys) return [...observations];
  const seen = new Set(seenFactKeys);
  return observations.filter((o) => seen.has(o.factKey));
}

/** 重组撤销只在 T+7 判(PRD §3.1 原文;T+1 还不足以断定重组,同情形仍按 `theirs_missing`)。 */
export function reorgJudgedOn(trigger: string): boolean {
  return trigger === 'RECHECK_T7';
}

export type RecheckUnmatchedVerdict =
  | { outcome: 'consistent' }
  | { outcome: 'pending' }
  | { outcome: 'unresolvable' }
  | { outcome: 'exception'; kind: 'theirs_missing' | 'reorg' };

/**
 * 已入账 / 已确认的那一笔,本轮复核没取到它的链上事实 → 按哈希点查后的判定(D-514 ③):
 * 交易不存在(或回执失败 —— 失败交易没有日志,点查同样落到「不存在」)→ `reorg`;
 * 点查到且相等 → 一致(可能只是这次翻页窗口边界);点查失败 → 核不了;
 * 点查到但金额不等 → 不是「消失」,仍按 `theirs_missing`(与定时轮同一判法)。
 */
function reorgVerdictOf(pq: PointQueryVerdict): RecheckUnmatchedVerdict {
  if ('lookupFailed' in pq) return { outcome: 'unresolvable' };
  if (pq.found && pq.equalAmount) return { outcome: 'consistent' };
  if (!pq.found) return { outcome: 'exception', kind: 'reorg' };
  return { outcome: 'exception', kind: 'theirs_missing' };
}

/**
 * D01「我方有、本轮观测里没有」的判定,带轮次:只有 T+7 且订单已 `CREDITED` 才走重组判定;
 * 其余一律交给 T8a 原有的 {@link verdictForUnmatchedOrder}(一字不改)。
 */
export function verdictForUnmatchedOrderInRound(status: OurOrderStatusForMatch, pq: PointQueryVerdict, trigger: string): RecheckUnmatchedVerdict {
  if (reorgJudgedOn(trigger) && status === 'CREDITED') return reorgVerdictOf(pq);
  return verdictForUnmatchedOrder(status, pq);
}

/**
 * D02「我方有、本轮观测里没有」的判定,带轮次:只有 T+7 且提现已 `CONFIRMED` 才走重组判定;
 * `SENT` 与其余轮次一律交给 T8b 原有的 {@link verdictForUnmatchedWithdrawal}(一字不改)。
 */
export function verdictForUnmatchedWithdrawalInRound(status: OurWithdrawalStatusForMatch, pq: PointQueryVerdict, trigger: string): RecheckUnmatchedVerdict {
  if (reorgJudgedOn(trigger) && status === 'CONFIRMED') return reorgVerdictOf(pq);
  return verdictForUnmatchedWithdrawal(pq);
}

/** T+7 仍没有归集记录时写进快照的说明(PRD §3.3「有登记无记录 → 不一致(一般,补录)」)。 */
export const D03_SWEEP_RECORD_MISSING_DETAIL = '归集记录缺失,补录未捕回';

export type DepositOutflowRoundVerdict =
  | DepositOutflowVerdict
  | { outcome: 'exception'; kind: 'field_diff'; detail: string };

/**
 * D03「充值地址转到本租户国库、暂无 `SweepRecord`」(T8b 的「等归集补录」待判)带轮次:
 * T+7 仍无记录 → `field_diff`(一般);T+1 与定时轮仍按待判(D-514 ⑥)。其余交给 {@link verdictForDepositOutflow}。
 */
export function verdictForDepositOutflowInRound(isTreasuryDestination: boolean, hasSweepRecord: boolean, trigger: string): DepositOutflowRoundVerdict {
  const base = verdictForDepositOutflow(isTreasuryDestination, hasSweepRecord);
  if (base.outcome === 'pending' && trigger === 'RECHECK_T7') {
    return { outcome: 'exception', kind: 'field_diff', detail: D03_SWEEP_RECORD_MISSING_DETAIL };
  }
  return base;
}

/**
 * 「复核发现 / 历史回补发现」标记(D-514 ④ · T9c D-580 第 6 条):复核轮与回补轮**新建**的差错单在
 * `theirsSnapshot` 里加这两个键、`actorLabel` 换成该轮口径;复现的旧单不打标(调用方只对新建候选调用)。
 * 定时轮 / 人工重跑返回 `null`。`detectedByLabel` 是给差错台抽屉快照区直接显示的人话(抽屉按键值原样展示,
 * 不改页面),由轮次中文 `RUN_TRIGGER_LABEL` + 「发现」拼出:T+1 复核发现 / T+7 复核发现 / 历史回补发现。
 * 法币 D05 的同一标记(`fiatRecon.ts`)也读 `RUN_TRIGGER_LABEL`,两边轮次中文同源。
 */
export function recheckDiscoveryMark(trigger: string): { detectedBy: CryptoReconRoundTrigger; detectedByLabel: string; actorLabel: string } | null {
  if (!isCryptoReconRoundTrigger(trigger)) return null;
  const label = `${RUN_TRIGGER_LABEL[trigger]}发现`;
  return { detectedBy: trigger, detectedByLabel: label, actorLabel: `系统(${label})` };
}

/**
 * 这一轮判定该看哪些熔断记录(D-514 ⑧ · T9c D-580 第 8 条):复核轮与回补轮只看**同一轮次**的记录 ——
 * 定时轮那条已放行的记录不该让 T+1 复核 / 回补跳过门槛,反过来它们的 OPEN 记录也不该把别的轮次卡住;
 * 定时轮与人工重跑(`MANUAL`,只由定时轮熔断的放行 / 重跑产生)共用一组,与 T8a 原行为一致。
 * D04(`cryptoBalanceScreen.ts`)也调它,只会传 `SCHEDULED` / `MANUAL`,结果不变。
 */
export function circuitBreakTriggersFor(trigger: string): ('SCHEDULED' | 'MANUAL' | CryptoReconRoundTrigger)[] {
  if (isCryptoReconRoundTrigger(trigger)) return [trigger];
  return ['SCHEDULED', 'MANUAL'];
}

// ══ T9c:历史回补轮(BACKFILL)的判法(战役「对账优化」,D-580 · D-581)════════════════════════
//
// 任务卡 `docs/campaigns/2026-09-02-对账优化/task-09c-历史回补.md` 第 1 节第 6–8 条。回补轮走的是与复核轮
// **同一条路**(`cryptoRecon.runCryptoRecheckRound`:取数层按本轮次重新取一遍 → 勾对只认本轮取到的事实),
// 差别只有三处:差错单标「历史回补发现」(见上 `recheckDiscoveryMark`)· 熔断自成一组(见上
// `circuitBreakTriggersFor`)· **判法看这个窗口的 T+7 复核是否已到期**(下面 `judgeTriggerOf`)。

/** 取数与勾对在同一次调用里做、勾对只认本轮取到的事实的轮次:T+1 / T+7 复核 + 历史回补。 */
export type CryptoReconRoundTrigger = CryptoRecheckTrigger | 'BACKFILL';

export function isCryptoReconRoundTrigger(t: string | null | undefined): t is CryptoReconRoundTrigger {
  return isCryptoRecheckTrigger(t) || t === 'BACKFILL';
}

/**
 * 这个轮次的勾对**必须**带本轮取数层取到的事实键(`seenFactKeys`)。回补轮若读全窗口观测,
 * 一笔早已从链上消失的交易会凭旧观测冒充「本轮还看得到」—— 回补正是为了把那几天重新看一遍,
 * 读旧观测等于没补(D-580 第 6 条)。复核轮历来由 `runCryptoRecheckRound` 传,此处不收紧它们
 * (E2E 与熔断旧路径有直调复核轮不带集合的,收紧会改变既有行为,不在本卡范围)。
 */
export function roundRequiresSeenFactKeys(trigger: string): boolean {
  return trigger === 'BACKFILL';
}

/** T+7 复核的天数,从复核时点表 {@link CRYPTO_RECHECK_AFTER} 取,不另写 7。 */
const T7_DAYS = CRYPTO_RECHECK_AFTER.find((r) => r.trigger === 'RECHECK_T7')!.days;

/**
 * **判定用的轮次**(只喂给 `verdictFor*InRound` 这几个按轮次分派的判定函数;结论行 / 熔断记录 / 差错单标记
 * 仍写真实轮次)。非回补轮原样返回 —— 定时轮与复核轮的判法一字不变、与窗口多老无关。
 * 回补轮:此刻 ≥ 该窗口**自动 T+7 复核的到期时刻**({@link recheckDueAt},T+7 天数与缓冲都与
 * {@link dueCryptoRecheckWindows} 同源)→ 按 `RECHECK_T7` 判(已入账 / 已确认却在链上不见了 → 重组;
 * 归集记录仍缺 → 字段不符);否则按 `SCHEDULED` 判(同样情形 → theirs_missing / 待判)。
 * 不这样做的话,回补一个老窗口时「等归集补录」会永远待判、重组永远判不出来(D-580 第 7 条);
 * 用同一个到期时刻,回补就不会比自动 T+7 早一步下「重组 / 字段不符」的结论(T9c r2)。
 * **唯一来源**:`reorgJudgedOn` / `verdictForDepositOutflowInRound` 本身不认识 `BACKFILL`,一字未改。
 */
export function judgeTriggerOf(trigger: string, windowDate: string, now: Date, tzOffsetMin: number): string {
  if (trigger !== 'BACKFILL') return trigger;
  return now.getTime() >= recheckDueAt(windowDate, T7_DAYS, tzOffsetMin, CRYPTO_RECHECK_BUFFER_MS).getTime() ? 'RECHECK_T7' : 'SCHEDULED';
}

/** 重组单快照 `detail` 的开头:说清是哪一轮判的(T+7 复核 / 历史回补)。只在判定轮次为 T+7 时用得到。 */
export function reorgDetailLead(trigger: string): string {
  return trigger === 'BACKFILL' ? '历史回补(已过 T+7 复核时点)' : 'T+7 复核';
}
