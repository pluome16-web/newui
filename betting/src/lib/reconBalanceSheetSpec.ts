/**
 * **准调节表(D22 资产端账实相符 / D23 通道余额调节表)· 判定纯层**(T15 第②段,战役「对账优化」)。
 * 无 IO、不带 `server-only`。IO 层在 `reconBalanceSheet.ts`,本文件只放「怎么拼键、怎么定方向、怎么判」。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §4.8 · D22 / D23 · §1.4 截止时刻;任务卡
 * `docs/campaigns/2026-09-02-对账优化/task-15-准调节表.md` §1(D-599 代定 · D-600 PO 定期初口径 C)。
 *
 * ── 调节式(本表的写法:调节项一律记到「我方」一侧)──────────────────────────────────
 *   我方应有余额 + Σ(方向 × 调节项) [+ 期初未解释差额] = 调节后我方余额 ⇔ 对方余额
 * 方向只有三种:`+` 加到我方、`-` 从我方扣、`note` 只作附注列不入式。**每一类调节项的方向只在下面
 * {@link DIRECTION_TABLE} 登记一次**(卡 §1 第 6 条「唯一一份」),IO 层与页面都读它,不在别处写正负号。
 *
 * ── 「准」版的对方余额,以及由此推出的方向(承重,写在这里免得下一个人照 PRD 字面把符号改回去)────────
 * 加密对方余额 = 国库地址实读 + 充值地址段取 D04 的「应有额」(D-599 Q2:全地址实读在 10 万日活下不可行)。
 * 充值地址段是**由我方充值单与归集记录推出来的**,所以:
 *   对方 − 我方 = 国库实读 − Σ归集(非 MISMATCH)+ Σ已扣款出款 − Σ落在国库地址上的入账
 * 充值单在两边相互抵掉 —— **准版只看得见国库这一侧的出入**。于是:
 *   · 「在途出」(已扣款未上链)的方向是 `+`:我方应有余额已按「扣款」扣掉,链上钱还在国库里。PRD §4.8 式子里写
 *     「− 在途出」,那是把它记在对方一侧的写法(对方余额 − 在途出 = 我方),两种写法数学上等价;本表统一记在我方一侧。
 *   · 充值地址一侧的差错(D01 对方有我方无 / 我方有对方无 / 金额不符 / 重组、D03 归集反向、充值地址上已确认待入账)
 *     在准版里**两边一起被抵掉**,记 `note`(列出来、可点开、不入式);把它们入式反而会造出假的不平。
 *     等正式版(T21 清算科目 + 充值地址真实读数)再改成入式 —— 改的只是下表里对应那几行。
 *
 * ── 口径 ───────────────────────────────────────────────────────────────────────
 * · **金额取不到的入式项 → 整张表「核不了」,不当 0**(卡 §1 第 6 条);附注项取不到金额只计数,不影响结论。
 * · **方向没登记的差错细类 → 核不了**(fail-closed):以后新增细类不会被静默当成附注放过。
 * · **容差**从规则登记表读(`reconRuleOf('D22' | 'D23').toleranceMinor`,PRD 容差表 D23 = 0)。
 * · **期初口径 C**(PO 定,D-600):加密通道第一次**算得出**的那一天,「对方 − 调节后我方」记成常驻项
 *   「期初未解释差额」(写进 `openingMinor`),那一天按定义是平的;之后每天读回同一个值进式、不再变。
 *   法币一律链式(期初 = 上一张快照),没有这一项。
 */
import { DomainError } from './domainError';
import { reconRuleOf } from './reconRuleRegistry';
import { anchorTokenContract } from './sweepVerifySpec';
import type { ChainTxRead } from './payoutDisputeSpec';

/** 纯层内部不变量被破坏(调用方传了认不出的输入)。继承 `DomainError` 只为不撞裸抛错基线锁。 */
export class BalanceSheetSpecError extends DomainError {}

// ── 通道键(schema 注释登记的两族命名,拼 / 拆只许走这里)─────────────────────────────

export type ChainFamily = 'EVM' | 'TRON';

export type ChannelRef =
  | { family: 'crypto'; network: string; contract: string }
  | { family: 'fiat'; channel: string };

/** `crypto:<网络>:<合约>`,合约按链族归一化(EVM 小写、TRON 原样)—— 与归集 / 取数层同一个 `anchorTokenContract`。 */
export function cryptoChannelKey(network: string, contract: string, chainFamily: ChainFamily): string {
  if (!/^[A-Z][A-Z0-9_]*$/.test(network)) throw new BalanceSheetSpecError(`网络名不合法:${network}`);
  if (!contract || contract.includes(':')) throw new BalanceSheetSpecError(`合约不合法:${contract}`);
  return `crypto:${network}:${anchorTokenContract(contract, chainFamily)}`;
}

/** `fiat:<通道>`,通道 = `ChannelBalanceSnapshot.channel` 原样。 */
export function fiatChannelKey(channel: string): string {
  if (!channel || channel.includes(':')) throw new BalanceSheetSpecError(`通道名不合法:${channel}`);
  return `fiat:${channel}`;
}

export function parseChannelKey(key: string): ChannelRef | null {
  const parts = key.split(':');
  if (parts[0] === 'crypto' && parts.length === 3 && /^[A-Z][A-Z0-9_]*$/.test(parts[1]) && parts[2]) {
    return { family: 'crypto', network: parts[1], contract: parts[2] };
  }
  if (parts[0] === 'fiat' && parts.length === 2 && parts[1]) return { family: 'fiat', channel: parts[1] };
  return null;
}

/** 这张表挂在哪个维度下:加密 = D22(资产端账实相符),法币 = D23(通道余额调节表)。两者都登记了 `recon_unbalanced`。 */
export function sheetDimensionOf(channelKey: string): 'D22' | 'D23' {
  const ref = parseChannelKey(channelKey);
  if (!ref) throw new BalanceSheetSpecError(`认不出的通道键:${channelKey}`);
  return ref.family === 'crypto' ? 'D22' : 'D23';
}

// ── `recon_unbalanced` 去重键:每通道每日一张(卡 §1 第 8 条)─────────────────────────────

export function reconUnbalancedDedupeKey(channelKey: string, windowDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(windowDate)) throw new BalanceSheetSpecError(`窗口日格式不对:${windowDate}`);
  return `${sheetDimensionOf(channelKey)}:recon_unbalanced:${channelKey}:${windowDate}`;
}

export function parseReconUnbalancedDedupeKey(dedupeKey: string): { dimension: 'D22' | 'D23'; channelKey: string; windowDate: string } | null {
  const m = /^(D22|D23):recon_unbalanced:(.+):(\d{4}-\d{2}-\d{2})$/.exec(dedupeKey);
  if (!m || !parseChannelKey(m[2])) return null;
  return { dimension: m[1] as 'D22' | 'D23', channelKey: m[2], windowDate: m[3] };
}

/** 数据源健康表里本表那一行的键(核不了 → 记一次非 ok,不许静默)。 */
export function sheetSourceKey(channelKey: string): string {
  return `sheet:${channelKey}`;
}

// ── 方向表(唯一一份)────────────────────────────────────────────────────────────────

export type SheetDirection = '+' | '-' | 'note';

/** 差错单的金额取自哪里。快照路径取不到 / 解析不了 = 金额未知(入式项 → 整表核不了)。 */
export type AmountSource = 'diffMinor' | 'oursSnapshot.netBaseUnits' | 'theirsSnapshot.valueBaseUnits';

export interface DirectionRule {
  label: string;
  direction: SheetDirection;
  /** 只对差错单细类有意义。 */
  amountFrom?: AmountSource;
  /** 差额单位与本表单位不同就当金额未知(法币 D05 / D08 可能记的是美元分)。 */
  unitMustMatch?: boolean;
  /** 已由另一类调节项计入(不在差错单那一段重复计)。 */
  coveredBy?: string;
  /** 为什么是这个方向(附注项写为什么不入式)。 */
  why: string;
}

const DEPOSIT_SIDE_NOTE = '充值地址段由我方充值单与归集记录推出(准版),这一侧的差异两边一起抵掉,入式反而会造出假的不平;正式版改读实际余额后再入式';

/**
 * **方向表 —— 唯一一份**。键:非差错单的调节项用自己的代码;差错单用 `exc:<维度>:<细类>`
 * (`exc:*:<细类>` = 任何维度下的这个细类)。表里没有的差错单组合 → 该表核不了(见 {@link directionRuleOfException})。
 */
export const DIRECTION_TABLE: Readonly<Record<string, DirectionRule>> = {
  // ── 非差错单调节项 ──
  opening: { label: '期初未解释差额', direction: '+', why: 'PO 定口径 C(D-600):起算日「对方 − 调节后我方」记为常驻项,之后读回同一个值' },
  in_transit_in_treasury: { label: '在途入 · 已确认待入账(已到国库)', direction: '+', why: '钱已在国库(对方余额里有),我方还没入账' },
  in_transit_in_unidentified: { label: '在途入 · 不明来款(未挂账)', direction: '+', why: '钱已转进国库、对不上归集,我方没有记录(T12a 汇总)' },
  in_transit_in_unidentified_parked: { label: '在途入 · 不明来款(挂账中)', direction: '+', why: '同上,挂账单单列(T12a 汇总)' },
  in_transit_out: { label: '在途出 · 已扣款未上链', direction: '+', why: '我方应有余额已按扣款扣掉,截止时链上还没转出(PRD 式子把它记在对方一侧写成「−」,等价)' },
  sweep_in_transit: { label: '归集已记未上链', direction: '-', why: '充值地址段已按归集记录扣掉,截止时国库还没收到' },
  unrecovered: { label: '已确认不追回(累计)', direction: '+', why: '金额已按原单细类方向折成带符号的数(见差错单各行),关单后差额仍在链上 / 通道里' },
  fiat_withdrawal_pending: { label: '法币出金 · 待生效登记', direction: '-', why: '钱已从商户余额提走,登记还没批(T10e);批了之后在我方变化量里扣' },
  deposit_side_pending: { label: '充值地址上已确认待入账', direction: 'note', why: DEPOSIT_SIDE_NOTE },
  unattributed_records: { label: '归不到代币的单据', direction: 'note', why: '单据缺代币合约且本链多币,算不进任何一个通道(两边同时缺,不影响结论)' },
  unknown_channel: { label: '未知通道差错', direction: 'note', why: '差错单解析不出属于哪个通道(卡 §1 第 7 条:单列,不入式)' },
  covered_by_in_transit: { label: '出款差错单(已在「在途出」计入)', direction: 'note', why: '这笔提现已按「已扣款未上链」加回,差错单再入式就算了两次' },
  unregistered_kind: { label: '方向未登记的差错细类', direction: '+', why: '方向表里没有这个细类 → 金额按未知处理,整张表核不了(fail-closed,不猜正负)' },

  // ── 差错单(加密)──
  'exc:D01:unidentified_inflow': { label: '不明来款', direction: '+', amountFrom: 'diffMinor', coveredBy: 'in_transit_in_unidentified', why: '由「在途入 · 不明来款」计入(T12a 汇总),差错单这一段不重复计' },
  'exc:D01:ours_missing': { label: '充值 · 对方有我方无', direction: 'note', why: DEPOSIT_SIDE_NOTE },
  'exc:D01:theirs_missing': { label: '充值 · 我方有对方无', direction: 'note', why: DEPOSIT_SIDE_NOTE },
  'exc:D01:amount_diff': { label: '充值 · 金额不符', direction: 'note', why: DEPOSIT_SIDE_NOTE },
  'exc:D01:field_diff': { label: '充值 · 字段不符', direction: 'note', why: DEPOSIT_SIDE_NOTE },
  'exc:D01:status_diff': { label: '充值 · 状态不符', direction: 'note', why: DEPOSIT_SIDE_NOTE },
  'exc:D01:wrong_token': { label: '错币 / 错链', direction: 'note', why: '不是本通道的币,不影响本通道余额' },
  'exc:D01:reorg': { label: '充值 · 重组撤销', direction: 'note', why: DEPOSIT_SIDE_NOTE },
  'exc:D02:theirs_missing': { label: '出款 · 我方有对方无', direction: '+', amountFrom: 'oursSnapshot.netBaseUnits', why: '我方已按出款扣掉,链上没有这笔转出 → 钱还在国库' },
  'exc:D02:reorg': { label: '出款 · 重组撤销', direction: '+', amountFrom: 'oursSnapshot.netBaseUnits', why: '同上:转出被重组撤销,钱回到国库' },
  'exc:D02:amount_diff': { label: '出款 · 金额不符', direction: '+', amountFrom: 'diffMinor', why: 'diffMinor = 我方净额 − 链上实转(cryptoRecon D02);链上少转 → 国库多' },
  'exc:D02:field_diff': { label: '出款 · 字段不符', direction: 'note', why: '钱按金额转出去了,只是收款方 / 代币字段对不上,不影响本通道余额' },
  'exc:D02:unregistered_outflow': { label: '国库去向不明的转出', direction: '-', amountFrom: 'theirsSnapshot.valueBaseUnits', why: '国库转出、配不上任何提现 → 国库少了这笔' },
  'exc:D03:theirs_missing': { label: '归集验真没过', direction: 'note', why: '验真没过的归集不扣(与 D04 共用判据),国库也没收到,两边一致' },
  'exc:D03:unregistered_outflow': { label: '充值地址去向不明的转出', direction: 'note', why: DEPOSIT_SIDE_NOTE },
  'exc:D03:field_diff': { label: '归集 · 字段不符', direction: 'note', why: DEPOSIT_SIDE_NOTE },
  'exc:D04:token_frozen': { label: '被发行方冻结', direction: 'note', why: '钱还在地址上(实读照常),只是转不出去;只作附注(卡 §1 第 6 条),资产单列归偿付(T13)' },
  'exc:D20:ledger_link_missing': { label: '单据↔凭证断链', direction: 'note', why: '单据与账本凭证之间的问题,不改变通道里的钱' },

  // ── 差错单(法币;符号约定:D05 / D06 的 diffMinor = 我方 − 对方,D08 正数 = 平台亏)──
  'exc:D05:ours_missing': { label: '法币 · 对方有我方无', direction: '-', amountFrom: 'diffMinor', unitMustMatch: true, why: 'diffMinor = −对方实付(fiatReconSpec),对方收了钱我方没入账 → 商户余额多' },
  'exc:D05:theirs_missing': { label: '法币 · 我方有对方无', direction: '-', amountFrom: 'diffMinor', unitMustMatch: true, why: '我方已入账对方没有;建单时通常不写差额 → 金额未知则整表核不了' },
  'exc:D05:amount_diff': { label: '法币 · 金额不符', direction: '-', amountFrom: 'diffMinor', unitMustMatch: true, why: 'diffMinor = 我方 − 对方' },
  'exc:D05:status_diff': { label: '法币 · 状态不符', direction: 'note', why: '一方仍在处理中,钱没有落定' },
  'exc:D05:field_diff': { label: '法币 · 字段不符', direction: 'note', why: '单号 / 币种字段对不上,不改变余额' },
  'exc:D06:balance_up': { label: '余额异常上升', direction: '-', amountFrom: 'diffMinor', unitMustMatch: true, why: 'diffMinor = 我方变化量 − 对方变化量(fiatBalanceSpec)' },
  'exc:D06:balance_down': { label: '余额异常下降', direction: '-', amountFrom: 'diffMinor', unitMustMatch: true, why: 'diffMinor = 我方变化量 − 对方变化量(fiatBalanceSpec)' },
  'exc:D21:fee_diff': { label: '费率不符', direction: 'note', why: '我方变化量用的是通道实扣手续费,费率不符不改变余额' },
  'exc:D08:suspense': { label: '流水挂账', direction: '-', amountFrom: 'diffMinor', unitMustMatch: true, why: 'D08 正数 = 平台亏(D-599 ③)' },
  'exc:D08:awaiting_credit': { label: '流水待到账', direction: '-', amountFrom: 'diffMinor', unitMustMatch: true, why: 'D08 正数 = 平台亏(D-599 ③)' },
  'exc:D08:double_claim': { label: '流水重复认领', direction: '-', amountFrom: 'diffMinor', unitMustMatch: true, why: 'D08 正数 = 平台亏(D-599 ③)' },
  'exc:D08:amount_diff': { label: '流水金额不符', direction: '-', amountFrom: 'diffMinor', unitMustMatch: true, why: 'D08 正数 = 平台亏(D-599 ③);记的是美元分,与通道币种不同则金额未知' },
  'exc:D08:unidentified_inflow': { label: '流水不明来款', direction: '-', amountFrom: 'diffMinor', unitMustMatch: true, why: 'D08 正数 = 平台亏(D-599 ③)' },
  'exc:*:player_claim_unverified': { label: '玩家申诉待核', direction: 'note', why: '还没核实,核实后转成具体细类再入式' },
};

export function directionRuleOf(itemKind: string): DirectionRule {
  const r = DIRECTION_TABLE[itemKind];
  if (!r) throw new BalanceSheetSpecError(`方向表里没有调节项「${itemKind}」`);
  return r;
}

/** 差错单的方向;表里没有 → `null`(调用方判整张表核不了,不猜)。 */
export function directionRuleOfException(dimension: string, kind: string): { key: string; rule: DirectionRule } | null {
  const exact = `exc:${dimension}:${kind}`;
  if (DIRECTION_TABLE[exact]) return { key: exact, rule: DIRECTION_TABLE[exact] };
  const any = `exc:*:${kind}`;
  if (DIRECTION_TABLE[any]) return { key: any, rule: DIRECTION_TABLE[any] };
  return null;
}

export function directionSign(d: SheetDirection): 1n | -1n | 0n {
  return d === '+' ? 1n : d === '-' ? -1n : 0n;
}

// ── 差错单:归哪个通道(卡 §1 第 7 条)───────────────────────────────────────────────

/** 与通道无关的维度(账本自洽 / 调节表自己 / 营销 …):不进任何一张表。 */
const NOT_CHANNEL_DIMENSIONS = new Set(['D15', 'D16', 'D17', 'D18', 'D19', 'D22', 'D23', 'D24', 'D25']);
const CRYPTO_DIMENSIONS = new Set(['D01', 'D02', 'D03', 'D04']);
const FIAT_DIMENSIONS = new Set(['D05', 'D06', 'D08', 'D21']);

export interface ExceptionRowForSheet {
  id: string;
  dimension: string;
  kind: string;
  dedupeKey: string;
  windowDay: string | null;
  orderId: string | null;
  withdrawalId: string | null;
  oursSnapshot: unknown;
  theirsSnapshot: unknown;
  diffMinor: bigint | null;
  diffUnit: string | null;
  unrecoveredMinor: bigint | null;
}

export interface AttributionLookups {
  /** 提现单(D02 提现类联查 `Transaction`):网络 + 出款代币合约。 */
  withdrawals: ReadonlyMap<string, { network: string | null; payoutTokenContract: string | null }>;
  /** 订单(D05 / D20 / D21):加密的网络 + 代币合约,法币的通道。 */
  orders: ReadonlyMap<string, { method: string; network: string | null; tokenContract: string | null; channel: string }>;
  /** 网络 → 链族 + 本链登记的代币合约;网络认不出 → `null`。 */
  networkInfo: (network: string) => { family: ChainFamily; contracts: readonly string[] } | null;
}

export type Attribution =
  | { kind: 'channel'; channelKey: string }
  | { kind: 'unknown'; reason: string }
  | { kind: 'not_channel' };

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
}
function strOf(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

/** 去重键里的网络段(`D01:<细类>:<网络>:…` / `D02:…` / `D03:…` / `D04:token_frozen:<网络>:…`);不是网络(如 `order` / `withdrawal`)→ `null`。 */
export function networkFromDedupeKey(dedupeKey: string): string | null {
  const parts = dedupeKey.split(':');
  const seg = parts[2];
  return seg && /^[A-Z][A-Z0-9_]*$/.test(seg) ? seg : null;
}

function cryptoAttribution(network: string | null, contractHint: string | null, lk: AttributionLookups, what: string): Attribution {
  if (!network) return { kind: 'unknown', reason: `${what}:解析不出网络` };
  const info = lk.networkInfo(network);
  if (!info) return { kind: 'unknown', reason: `${what}:网络 ${network} 不在链登记表里` };
  let contract: string | null = null;
  if (contractHint) {
    const want = anchorTokenContract(contractHint, info.family);
    contract = info.contracts.find((c) => anchorTokenContract(c, info.family) === want) ?? null;
    if (!contract) return { kind: 'unknown', reason: `${what}:代币合约不在 ${network} 登记表里` };
  } else if (info.contracts.length === 1) {
    contract = info.contracts[0];
  } else {
    return { kind: 'unknown', reason: `${what}:解析不出是 ${network} 上哪个代币` };
  }
  return { kind: 'channel', channelKey: cryptoChannelKey(network, contract, info.family) };
}

/**
 * 一张差错单归哪个通道。纯层按细类解析 `dedupeKey` / 快照,提现 / 订单类用调用方联查好的 {@link AttributionLookups};
 * 解析不出 → `unknown`(计入「未知通道」一项并单列,不加列)。
 */
export function attributeException(row: ExceptionRowForSheet, lk: AttributionLookups): Attribution {
  if (NOT_CHANNEL_DIMENSIONS.has(row.dimension)) return { kind: 'not_channel' };
  const ours = obj(row.oursSnapshot);
  const theirs = obj(row.theirsSnapshot);
  const what = `差错单 ${row.id}`;

  const viaOrder = (): Attribution => {
    const o = row.orderId ? lk.orders.get(row.orderId) : undefined;
    if (!o) return { kind: 'unknown', reason: `${what}:关联订单查不到` };
    if (o.method === 'FIAT') return { kind: 'channel', channelKey: fiatChannelKey(o.channel) };
    return cryptoAttribution(o.network, o.tokenContract, lk, what);
  };
  const viaWithdrawal = (): Attribution => {
    const w = row.withdrawalId ? lk.withdrawals.get(row.withdrawalId) : undefined;
    if (!w) return { kind: 'unknown', reason: `${what}:关联提现单查不到` };
    return cryptoAttribution(w.network, w.payoutTokenContract, lk, what);
  };

  if (row.dimension === 'D20') {
    if (row.withdrawalId) return viaWithdrawal();
    if (row.orderId) return viaOrder();
    return { kind: 'unknown', reason: `${what}:没有关联单据` };
  }
  if (CRYPTO_DIMENSIONS.has(row.dimension)) {
    if (row.withdrawalId && row.dimension === 'D02') {
      const w = lk.withdrawals.get(row.withdrawalId);
      if (w) return cryptoAttribution(w.network, w.payoutTokenContract, lk, what);
    }
    if (row.orderId && row.dimension === 'D01') {
      const o = lk.orders.get(row.orderId);
      if (o) return cryptoAttribution(o.network, o.tokenContract, lk, what);
    }
    const network = strOf(theirs.network) ?? strOf(ours.network) ?? networkFromDedupeKey(row.dedupeKey);
    const contract = strOf(theirs.tokenContract) ?? strOf(theirs.tokenContractKey) ?? strOf(ours.tokenContract)
      ?? (row.dimension === 'D04' ? row.dedupeKey.split(':')[4] ?? null : null);
    return cryptoAttribution(network, contract, lk, what);
  }
  if (FIAT_DIMENSIONS.has(row.dimension)) {
    if (row.dimension === 'D06') {
      const ch = row.dedupeKey.split(':')[2];
      return ch ? { kind: 'channel', channelKey: fiatChannelKey(ch) } : { kind: 'unknown', reason: `${what}:去重键里没有通道` };
    }
    if (row.dimension === 'D08') {
      const ch = strOf(theirs.channel);
      return ch ? { kind: 'channel', channelKey: fiatChannelKey(ch) } : { kind: 'unknown', reason: `${what}:快照里没有通道` };
    }
    return viaOrder();
  }
  // 维度不按 D 码收窄的细类(如玩家申诉):能从关联单据解析就归,否则未知。
  if (row.withdrawalId) return viaWithdrawal();
  if (row.orderId) return viaOrder();
  return { kind: 'unknown', reason: `${what}:维度 ${row.dimension} 解析不出通道` };
}

// ── 差错单金额 ───────────────────────────────────────────────────────────────────

function bigintOf(v: unknown): bigint | null {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isInteger(v)) return BigInt(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return BigInt(v.trim());
  return null;
}

/** 一张差错单按方向表取金额(不带方向);取不到 / 单位对不上 → `null`(金额未知)。 */
export function exceptionAmount(row: Pick<ExceptionRowForSheet, 'diffMinor' | 'diffUnit' | 'oursSnapshot' | 'theirsSnapshot'>, rule: DirectionRule, sheetUnit: string): bigint | null {
  switch (rule.amountFrom) {
    case 'diffMinor':
      if (row.diffMinor === null) return null;
      if (rule.unitMustMatch && row.diffUnit !== null && row.diffUnit !== sheetUnit) return null;
      return row.diffMinor;
    case 'oursSnapshot.netBaseUnits':
      return bigintOf(obj(row.oursSnapshot).netBaseUnits);
    case 'theirsSnapshot.valueBaseUnits':
      return bigintOf(obj(row.theirsSnapshot).valueBaseUnits);
    default:
      return null;
  }
}

/**
 * 「已确认不追回」一张单折成带符号的数:`unrecoveredMinor` 就是关单那一刻的 `diffMinor`(`reconExceptions` 关单写入),
 * 所以只对**金额取自 diffMinor 的入式细类**按同一方向折算;其余(附注细类 / 金额取自快照的细类)返回 `null` = 不入式。
 */
export function unrecoveredContribution(row: Pick<ExceptionRowForSheet, 'dimension' | 'kind' | 'unrecoveredMinor' | 'diffUnit'>, sheetUnit: string): bigint | null {
  if (row.unrecoveredMinor === null) return null;
  const found = directionRuleOfException(row.dimension, row.kind);
  if (!found || found.rule.direction === 'note' || found.rule.amountFrom !== 'diffMinor') return null;
  if (found.rule.unitMustMatch && row.diffUnit !== null && row.diffUnit !== sheetUnit) return null;
  return directionSign(found.rule.direction) * row.unrecoveredMinor;
}

// ── 在途判定(按交易哈希查截止时是否已上链)──────────────────────────────────────────

export type Inclusion = 'included' | 'not_included' | 'unknown';

/**
 * 一笔已广播的转账在截止时刻是否已经反映在对方余额里。
 * · EVM:余额读的是「最新块 − 确认数」那一块(与 D04 同一个钉块),所以**确认数 ≥ 本链确认数**才算已在那一块里;
 * · TRON:余额读的是此刻,已进块即算;
 * · 查不了 → `unknown`(调用方记金额未知 → 整表核不了,不猜);没进块 / 回滚 → `not_included`。
 */
export function inclusionAtCutoff(family: ChainFamily, read: ChainTxRead, requiredConfirmations: number): Inclusion {
  if (read.kind === 'unknown') return 'unknown';
  if (read.kind === 'not_mined' || read.kind === 'reverted') return 'not_included';
  if (family === 'TRON') return 'included';
  return read.confirmations >= requiredConfirmations ? 'included' : 'not_included';
}

/** 已扣款的出款状态(在途出的来源;`NONE` 不是链上出款、`FAILED` 已退款)。 */
export const DEBITED_PAYOUT_STATUSES = ['QUEUED', 'SENT', 'CONFIRMED', 'STALLED', 'DISPUTED'] as const;
export type DebitedPayoutStatus = (typeof DEBITED_PAYOUT_STATUSES)[number];

/**
 * 出款在截止时的「上链」分类:`CONFIRMED` 已确认上链;`SENT` 要按哈希查;`QUEUED` / `STALLED`(广播前失败)/
 * `DISPUTED`(自己的付款尚未核实)一律算未上链 —— 若 DISPUTED 其实付了,那笔转出会被 D02 判「去向不明」入式抵掉。
 */
export function payoutChainPhase(status: DebitedPayoutStatus): 'on_chain' | 'check' | 'off_chain' {
  if (status === 'CONFIRMED') return 'on_chain';
  if (status === 'SENT') return 'check';
  return 'off_chain';
}

/** 归集在截止时的「到国库」分类:`VERIFIED` 已验真;`PENDING` 要按哈希查(`MISMATCH` 不计,见 D04 共用判据)。 */
export function sweepChainPhase(status: string): 'on_chain' | 'check' {
  return status === 'VERIFIED' ? 'on_chain' : 'check';
}

// ── 调节项与判定 ─────────────────────────────────────────────────────────────────

export type SheetRefType = 'exception' | 'withdrawal' | 'order' | 'sweep' | 'merchant_withdrawal' | 'sheet';
export interface SheetRef { type: SheetRefType; id: string }

export interface SheetItem {
  /** 方向表的键(非差错单的调节项代码,或 `exc:<维度>:<细类>`)。 */
  kind: string;
  direction: SheetDirection;
  /** 合计(不带方向;`unrecovered` 是已按原单方向折好的带符号数)。 */
  amountMinor: bigint;
  count: number;
  /** 其中金额取不到的张数 —— 入式项 > 0 → 整张表核不了,不当 0。 */
  unknownAmountCount: number;
  refs: SheetRef[];
}

/** 每项最多带多少条引用(页面拼深链用;超出只计数,不丢金额)。 */
export const SHEET_ITEM_REF_CAP = 200;

/** 调节项累加器:同一细类的多张单据合成一项。 */
export class SheetItemsBuilder {
  private readonly byKind = new Map<string, SheetItem>();
  add(kind: string, amount: bigint | null, ref: SheetRef | null, directionOverride?: SheetDirection): void {
    const rule = directionRuleOf(kind);
    let it = this.byKind.get(kind);
    if (!it) {
      it = { kind, direction: directionOverride ?? rule.direction, amountMinor: 0n, count: 0, unknownAmountCount: 0, refs: [] };
      this.byKind.set(kind, it);
    }
    it.count++;
    if (amount === null) it.unknownAmountCount++; else it.amountMinor += amount;
    if (ref && it.refs.length < SHEET_ITEM_REF_CAP) it.refs.push(ref);
  }
  /** 累加一个已算好的汇总(T12a 汇总 / 合计类)。 */
  addTotal(kind: string, amount: bigint, count: number, unknownAmountCount: number, refs: readonly SheetRef[]): void {
    if (count === 0) return;
    const rule = directionRuleOf(kind);
    let it = this.byKind.get(kind);
    if (!it) {
      it = { kind, direction: rule.direction, amountMinor: 0n, count: 0, unknownAmountCount: 0, refs: [] };
      this.byKind.set(kind, it);
    }
    it.amountMinor += amount;
    it.count += count;
    it.unknownAmountCount += unknownAmountCount;
    for (const r of refs) if (it.refs.length < SHEET_ITEM_REF_CAP) it.refs.push(r);
  }
  build(): SheetItem[] {
    return [...this.byKind.values()].sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  }
}

export type SheetOutcome = 'BALANCED' | 'UNBALANCED' | 'UNRESOLVABLE';

export interface SheetJudgeInput {
  channelKey: string;
  oursMinor: bigint | null;
  /** 我方取不到时的原因。 */
  oursUnknownReason?: string | null;
  theirsMinor: bigint | null;
  theirsUnknownReason?: string | null;
  items: readonly SheetItem[];
  /**
   * 期初(仅加密,口径 C):`undefined` = 不适用(法币链式);`null` = 这个通道还没有起算日(本次算得出就成为起算日);
   * bigint = 起算日那一行的 `openingMinor`,读回来进式。
   */
  anchorOpening?: bigint | null;
}

export interface SheetJudgement {
  outcome: SheetOutcome;
  /** 最终写进 `itemsJson` 的调节项(含期初那一项)。 */
  items: SheetItem[];
  /** 调节后我方余额;核不了 = `null`。 */
  adjustedMinor: bigint | null;
  /** 对方 − 调节后我方;核不了 = `null`。 */
  diffMinor: bigint | null;
  /** 本次成为起算日时要写进 `openingMinor` 的值;否则 `null`。 */
  openingToWrite: bigint | null;
  unresolvedReason: string | null;
}

/** 判定:三态(平 / 不平 / 核不了),期初口径 C。 */
export function judgeSheet(input: SheetJudgeInput): SheetJudgement {
  const dimension = sheetDimensionOf(input.channelKey);
  const isCrypto = dimension === 'D22';
  if (isCrypto && input.anchorOpening === undefined) throw new BalanceSheetSpecError('加密通道必须给出期初(null = 还没有起算日)');
  if (!isCrypto && input.anchorOpening !== undefined) throw new BalanceSheetSpecError('法币通道链式,没有期初项');

  const items = [...input.items];
  const reasons: string[] = [];
  if (input.oursMinor === null) reasons.push(input.oursUnknownReason || '我方应有余额取不到');
  if (input.theirsMinor === null) reasons.push(input.theirsUnknownReason || '对方余额取不到');
  for (const it of items) {
    if (it.direction !== 'note' && it.unknownAmountCount > 0) {
      reasons.push(`「${directionRuleOf(it.kind).label}」有 ${it.unknownAmountCount} 张金额取不到`);
    }
  }
  if (typeof input.anchorOpening === 'bigint') {
    items.push({ kind: 'opening', direction: '+', amountMinor: input.anchorOpening, count: 1, unknownAmountCount: 0, refs: [] });
  }
  if (reasons.length > 0 || input.oursMinor === null || input.theirsMinor === null) {
    return { outcome: 'UNRESOLVABLE', items, adjustedMinor: null, diffMinor: null, openingToWrite: null, unresolvedReason: reasons.join(';') };
  }
  let adjusted = input.oursMinor;
  for (const it of items) adjusted += directionSign(it.direction) * it.amountMinor;
  let openingToWrite: bigint | null = null;
  if (isCrypto && input.anchorOpening === null) {
    openingToWrite = input.theirsMinor - adjusted;
    items.push({ kind: 'opening', direction: '+', amountMinor: openingToWrite, count: 1, unknownAmountCount: 0, refs: [] });
    adjusted += openingToWrite;
  }
  const diff = input.theirsMinor - adjusted;
  const tolerance = reconRuleOf(dimension).toleranceMinor;
  const abs = diff < 0n ? -diff : diff;
  return {
    outcome: abs <= tolerance ? 'BALANCED' : 'UNBALANCED',
    items, adjustedMinor: adjusted, diffMinor: diff, openingToWrite, unresolvedReason: null,
  };
}

/** `itemsJson` 的落库形状(schema 注释约定):金额十进制字符串,不含地址与 key。 */
export function itemsToJson(items: readonly SheetItem[]): Array<{ kind: string; label: string; direction: SheetDirection; amountMinor: string; count: number; unknownAmountCount: number; refs: SheetRef[] }> {
  return items.map((it) => ({
    kind: it.kind, label: directionRuleOf(it.kind).label, direction: it.direction,
    amountMinor: it.amountMinor.toString(), count: it.count, unknownAmountCount: it.unknownAmountCount, refs: it.refs,
  }));
}

// ── 调度:哪天该算 ──────────────────────────────────────────────────────────────────

/** 加密:与 D04 同一个窗口(租户日界 + 1 小时之后算前一天)。 */
export const CRYPTO_SHEET_LAG_MS = 25 * 60 * 60 * 1000;
/**
 * 加密:当天的 D04 结论还没出时最多等多久(自窗口日结束起算)。等不到就照算,覆盖说明附最近一次 D04 结论
 * 并写明是哪一天的 —— 不因 D04 缺一轮让调节表整天缺席。
 */
export const CRYPTO_SHEET_WAIT_D04_MS = 12 * 60 * 60 * 1000;
