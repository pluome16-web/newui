import type { DepositNetwork } from '@prisma/client';
import { NETWORK_SPECS } from './networkSpec';
import { formatBaseUnits } from './fundsMath';
import type { EvidenceScanPlanRecord } from './chainEvidenceSpec';
import { latestRunPerWindowTrigger, type RunRowKey } from './reconRunsViewSpec';

/**
 * **加密渠道对账页 · 充值 / 提现 / 归集 / 地址余额与冻结四个页签的读侧口径 · 纯层**(T9a,战役「对账优化」,台账 D-569)。
 * 无 IO、不带 `server-only`:接口(`/api/admin/reconciliation/crypto/runs`)、IO 层 `cryptoReconRunsView.ts`、页面与 E2E 读同一份。
 *
 * 取最新一行 / 标签态 / 覆盖率 / 起止校验 / 轮次中文**不在这里**,在通用层 `reconRunsViewSpec.ts`(与法币页同一份)。
 * 这里只有加密自己的:维度与网络白名单 · `ReconRun.dimension` 拼法 · 差错单归哪条链 · D04 四个数的含义。
 */

/** 四个页签各读一个维度前缀:D01 充值勾对 · D02 出款核对 · D03 归集核对 · D04 地址余额筛查与冻结检查。 */
export const CRYPTO_RUN_DIMENSIONS = ['D01', 'D02', 'D03', 'D04'] as const;
export type CryptoRunDimension = typeof CRYPTO_RUN_DIMENSIONS[number];

export function isCryptoRunDimension(x: unknown): x is CryptoRunDimension {
  return typeof x === 'string' && (CRYPTO_RUN_DIMENSIONS as readonly string[]).includes(x);
}

/**
 * 网络白名单 = 链注册表(`networkSpec.NETWORK_SPECS`,扫链 / 部署指南同一份)里的网络 —— 不另写一份清单,
 * 注册表加一条链这里自动认。
 */
export const CRYPTO_RUN_NETWORKS = Object.keys(NETWORK_SPECS) as DepositNetwork[];

export function isCryptoRunNetwork(x: unknown): x is DepositNetwork {
  return typeof x === 'string' && (CRYPTO_RUN_NETWORKS as readonly string[]).includes(x);
}

/** 网络选择的一项(服务端页面算好交给客户端;放纯层是因为客户端组件不许 import 带 `server-only` 的 IO 层)。 */
export interface CryptoNetworkOption {
  network: DepositNetwork;
  label: string;
  /** 本租户此刻启用(能收币)的链;`false` = 已停用 / 没启用,但库里有它的历史结论,仍可查。 */
  enabled: boolean;
}

/** 网络 → 页面上的链名(注册表里的 `label`)。 */
export function cryptoNetworkLabel(network: string): string {
  return isCryptoRunNetwork(network) ? NETWORK_SPECS[network].label : network;
}

/**
 * `ReconRun` / `ReconCircuitBreak` 的维度串 `<前缀>:<网络>` —— 与判定写入处同一拼法
 * (`cryptoRecon.ts` 的 `` `D01:${network}` `` / D02 / D03,`cryptoBalanceScreen.ts` 的 `` `D04:${network}` ``)。
 */
export function cryptoRunDimension(dimension: CryptoRunDimension, network: DepositNetwork): string {
  return `${dimension}:${network}`;
}

/**
 * 这个页签要数哪几个维度的差错单(`ReconException.dimension` 是纯前缀,不带链)。D01 / D02 那一轮的四个数里含
 * D20 账本闭合(D01 查已入账订单、D02 查已确认提现各有没有对应分录),建的单记在 D20 名下,所以一并数 ——
 * 与法币逐笔复核页签把 D20 并进 D05 同一口径。
 */
export function cryptoExceptionDimensionsOf(dimension: CryptoRunDimension): string[] {
  switch (dimension) {
    case 'D01': return ['D01', 'D20'];
    case 'D02': return ['D02', 'D20'];
    case 'D03': return ['D03'];
    case 'D04': return ['D04'];
  }
}

/**
 * 一张差错单归哪条链。差错单本身不存链,链只在去重键里(`cryptoReconSpec` / `cryptoBalanceScreenSpec` 的拼法):
 * - 链上事实:`<维度>:<细类>:<网络>:<txHash>:<logIndex>`(D01 / D02 / D03)· `D04:token_frozen:<网络>:<地址>:<合约>` → 直接取网络;
 * - 我方单据:`D01:<细类>:order:<订单id>` · `D20:ledger_link_missing:order:<订单id>` → 按订单回查网络;
 *   `D02:<细类>:withdrawal:<提现id>` · `D20:ledger_link_missing:withdrawal:<提现id>` → 按提现回查网络。
 * 认不出 = `null`(不猜归哪条链,调用方不计入任何一条链)。
 */
export type ExceptionChainRef =
  | { kind: 'network'; network: DepositNetwork }
  | { kind: 'order'; id: string }
  | { kind: 'withdrawal'; id: string };

export function exceptionChainRef(dedupeKey: string): ExceptionChainRef | null {
  const parts = dedupeKey.split(':');
  if (parts.length < 4) return null;
  const third = parts[2];
  const rest = parts.slice(3).join(':');
  if (isCryptoRunNetwork(third)) return { kind: 'network', network: third };
  if (third === 'order' && rest) return { kind: 'order', id: rest };
  if (third === 'withdrawal' && rest) return { kind: 'withdrawal', id: rest };
  return null;
}

/**
 * D20 的单跟哪个页签走:订单的(充值入账没有分录)归 D01,提现的(确认出款没有冻结凭证)归 D02。
 * 其余维度的单只在自己的页签。
 */
export function exceptionBelongsToTab(tab: CryptoRunDimension, exceptionDimension: string, ref: ExceptionChainRef | null): boolean {
  if (exceptionDimension !== 'D20') return exceptionDimension === tab;
  if (tab === 'D01') return ref?.kind === 'order';
  if (tab === 'D02') return ref?.kind === 'withdrawal';
  return false;
}

/**
 * 四个计数列的表头。D01–D03 沿用通用四词(页面取状态词登记表,这里 `null`);**D04 四个数的含义不同**
 * (`cryptoBalanceScreenSpec.screenTally`):一致 = 余额核对一致的项 + 冻结查询未拉黑的项;不一致 = 被发行方冻结;
 * 待判 = 余额对不上、归为覆盖存疑(不建单);核不了 = 取余额 / 冻结查询失败或预算用完没轮到。列头照含义写,
 * 不许沿用「一致 / 不一致」原词(D-569 第 3 条)。
 */
export interface CountLabels { consistent: string; mismatch: string; unresolvable: string; pending: string }

export const D04_COUNT_LABELS: CountLabels = {
  consistent: '无异常', mismatch: '被冻结', unresolvable: '核不了', pending: '覆盖存疑',
};

/** 表头悬停的说明(只 D04 有):逐个说清四个数各数的是什么。 */
export const D04_COUNT_HINTS: CountLabels = {
  consistent: '余额一致且未冻结:余额核对一致的地址 × 代币,加上冻结查询未拉黑的地址 × 代币(两项检查各算一次)',
  mismatch: '被发行方冻结(拉黑)的地址 × 代币 —— 每一项都建一张严重差错单',
  unresolvable: '取余额 / 冻结查询失败,或本轮读取预算用完没轮到 —— 不当 0,下一轮接着读',
  pending: '实读余额与应有余额对不上,归为覆盖存疑:只记观测、不建单(应有余额的口径有盲区)',
};

export function cryptoRunCountLabels(dimension: CryptoRunDimension): CountLabels | null {
  return dimension === 'D04' ? D04_COUNT_LABELS : null;
}

// ══════════════════════════════════════════════════════════════════════════════════════════════
// 取数范围(T9b,D-570 / D-572):每一行结论旁边显示「这条链这一天这一轮链上取数扫了多少地址、截掉几个」。
// 取数范围只落在 `CHAIN:<网络>` 那一行 `ReconRun.scanPlan`(写入形状 `chainEvidenceSpec.EvidenceScanPlanRecord`);
// D01–D04 行不复制,读侧按 (窗口日, 轮次) 关联同一格**最新**的那一行 `CHAIN`。文案与「截掉 > 0 不绿」只在这里判,页面只调用。
// ══════════════════════════════════════════════════════════════════════════════════════════════

/** 一个 (窗口日, 轮次) 格子的键 —— 与 `reconRunsViewSpec.latestRunPerWindowTrigger` / `openCircuitKeys` 同一拼法。 */
export function runCellKey(windowDate: string, trigger: string): string {
  return `${windowDate}|${trigger}`;
}

/** 同格多行 `CHAIN` 取数行只留最新那一行(与结论行同一排序:`finishedAt` 最晚,相同再比 `id`)。 */
export function latestChainRunByCell<T extends RunRowKey>(rows: readonly T[]): Map<string, T> {
  return new Map(latestRunPerWindowTrigger(rows).map(({ latest }) => [runCellKey(latest.windowDate, latest.trigger), latest]));
}

/**
 * 一行结论的取数范围四态:
 * - `no_chain_run`:同一窗口日同一轮次没有链上取数行(例如这一轮次只有判定没有重新取数);
 * - `unrecorded`:有取数行但 `scanPlan` 为空 —— 本功能上线前的轮次,或这一轮没走到选址(节点未追上 / 地址集不完整);
 *   **不许当成 0 或全扫**(D-572 第 3 条);
 * - `unreadable`:存了但形状认不出(版本不对 / 字段缺),不猜;
 * - `recorded`:照存的数显示。
 */
export type ScanRange =
  | { kind: 'no_chain_run' }
  | { kind: 'unrecorded'; chainRunId: string }
  | { kind: 'unreadable'; chainRunId: string }
  | { kind: 'recorded'; chainRunId: string; plan: EvidenceScanPlanRecord };

const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** 库里的 `scanPlan` → 落库形状;认不出 = `null`(调用方显示「无法解读」)。只认 `version: 1`。 */
export function parseScanPlanRecord(x: unknown): EvidenceScanPlanRecord | null {
  if (!isObj(x) || x.version !== 1 || (x.mode !== 'FULL' && x.mode !== 'SELECTED')) return null;
  if (!isCount(x.planned) || !isCount(x.fullSet) || !isCount(x.truncated) || x.truncated > x.planned) return null;
  let counts: EvidenceScanPlanRecord['counts'] = null;
  if (x.counts !== null) {
    const c = x.counts;
    if (!isObj(c) || !isCount(c.treasury) || !isCount(c.active) || !isCount(c.creditedRotation) || !isCount(c.neverCreditedRotation)) return null;
    counts = { treasury: c.treasury, active: c.active, creditedRotation: c.creditedRotation, neverCreditedRotation: c.neverCreditedRotation };
  }
  const cap = x.capacity;
  if (!isObj(cap) || !isCount(cap.capacity) || typeof cap.injected !== 'boolean' || !isCount(cap.requestsPerAddress)
    || !isCount(cap.sameSourceBudget) || !isCount(cap.thirdPartyBudget) || !isCount(cap.thirdPartyGapMs)) return null;
  return {
    version: 1, mode: x.mode, planned: x.planned, fullSet: x.fullSet, truncated: x.truncated, counts,
    capacity: {
      capacity: cap.capacity, injected: cap.injected, requestsPerAddress: cap.requestsPerAddress,
      sameSourceBudget: cap.sameSourceBudget, thirdPartyBudget: cap.thirdPartyBudget, thirdPartyGapMs: cap.thirdPartyGapMs,
    },
  };
}

export function scanRangeOf(chainRun: { id: string; scanPlan: unknown } | null | undefined): ScanRange {
  if (!chainRun) return { kind: 'no_chain_run' };
  if (chainRun.scanPlan === null || chainRun.scanPlan === undefined) return { kind: 'unrecorded', chainRunId: chainRun.id };
  const plan = parseScanPlanRecord(chainRun.scanPlan);
  return plan ? { kind: 'recorded', chainRunId: chainRun.id, plan } : { kind: 'unreadable', chainRunId: chainRun.id };
}

const n = (v: number) => v.toLocaleString('en-US');

/** 格里那一行字:`全扫 120 个` / `选址 200 / 计划 1,340(截掉 1,140)` / `未记录` / `无法解读` / `—`。 */
export function scanRangeText(r: ScanRange): string {
  switch (r.kind) {
    case 'no_chain_run': return '—';
    case 'unrecorded': return '未记录';
    case 'unreadable': return '无法解读';
    case 'recorded': {
      const p = r.plan;
      if (p.mode === 'FULL') return `全扫 ${n(p.planned)} 个`;
      return p.truncated > 0 ? `选址 ${n(p.planned - p.truncated)} / 计划 ${n(p.planned)}(截掉 ${n(p.truncated)})` : `选址 ${n(p.planned)} 个`;
    }
  }
}

/**
 * 显示色调。**没有一档是绿色**:截掉 > 0 → `warn`(有地址应扫未扫,与「非一致不绿」同一精神);记录了、没截掉 → `normal`(普通文字);
 * 未记录 / 无法解读 / 没有取数行 → `muted`(灰,不是结论)。
 */
export type ScanRangeTone = 'normal' | 'warn' | 'muted';

export function scanRangeTone(r: ScanRange): ScanRangeTone {
  if (r.kind !== 'recorded') return 'muted';
  return r.plan.truncated > 0 ? 'warn' : 'normal';
}

/** 悬停明细(逐行):模式 · 全集 / 计划 / 实排 / 截掉 · 各档个数 · 本轮容量与它的来源数值。 */
export function scanRangeHint(r: ScanRange): string[] {
  switch (r.kind) {
    case 'no_chain_run': return ['这条链这一天这一轮次没有链上取数行(这一轮只做了判定,取数用的是别的轮次)'];
    case 'unrecorded': return ['这一轮取数没有记录取数范围:本功能上线前的轮次,或这一轮没走到选址(节点未追上 / 地址集不完整,原因见取数那一轮的说明)。不代表没截断。'];
    case 'unreadable': return ['取数范围的记录格式认不出(版本不对或字段缺失),不猜 —— 请联系技术排查'];
    case 'recorded': {
      const p = r.plan;
      const c = p.capacity;
      const lines = [
        p.mode === 'FULL' ? '全扫:全集装得下一轮容量,全部扫' : '选址:全集装不下一轮容量,按「金库 > 当天有动账 > 入过账轮转 > 没入过账轮转」排,超出的从尾部截掉',
        `全集 ${n(p.fullSet)} 个 · 计划 ${n(p.planned)} 个 · 实排 ${n(p.planned - p.truncated)} 个 · 截掉 ${n(p.truncated)} 个(截掉的计「应扫未扫」,覆盖率如实 < 100%)`,
      ];
      if (p.counts) lines.push(`各档:金库 ${n(p.counts.treasury)} · 当天有动账 ${n(p.counts.active)} · 入过账轮转 ${n(p.counts.creditedRotation)} · 没入过账轮转 ${n(p.counts.neverCreditedRotation)}`);
      lines.push(c.injected
        ? `本轮容量 ${n(c.capacity)} 个地址(测试注入,不是由预算算出来的)`
        : `本轮容量 ${n(c.capacity)} 个地址 = min(同源预算 ${n(c.sameSourceBudget)}, 第三方预算 ${n(c.thirdPartyBudget)}) ÷ 每个地址 ${n(c.requestsPerAddress)} 次请求`);
      lines.push(`第三方两次请求最小间隔 ${n(c.thirdPartyGapMs)} 毫秒`);
      return lines;
    }
  }
}

/**
 * 「取数范围」列头的悬停说明。D04 不用这份计划取数(它自己按「真收到过钱的地址 + 国库」读余额),所以 D04 页签写明
 * 「这是同一天链上逐笔取数的范围,不是余额筛查读了哪些地址」——D-572 第 1 条让四个页签都显示同一份,但含义要说清。
 */
export function scanRangeHeaderHint(dimension: CryptoRunDimension): string {
  const base = '这一天这一轮次链上逐笔取数扫了多少地址:全扫 = 全集都扫了;选址 = 地址太多一轮扫不完,按优先级挑、截掉的计应扫未扫。';
  return dimension === 'D04'
    ? `${base}注意:地址余额筛查不按这份计划读,它读的是「真收到过钱的充值地址 + 国库」,读了多少看覆盖率列;这一列只给同一天链上取数的范围作对照。`
    : `${base}本页签的判定用的就是这一轮取到的链上事实。`;
}

// ══════════════════════════════════════════════════════════════════════════════════════════════
// 地址余额与冻结页签的展开明细(T9b,D-572 第 4 / 5 条):某 (网络, 窗口日) 的覆盖存疑地址 × 代币 + 被冻结地址 × 代币。
// 覆盖存疑读 `ReconObservation`(维度 `D04:<网络>`,D04 只对余额对不上的项写观测);被冻结读本租户该链**未关闭**的
// `token_frozen` 差错单(一张单 = 一个地址 × 代币;不按窗口日筛 —— 冻结是「此刻」的状态,页面写明)。
// ══════════════════════════════════════════════════════════════════════════════════════════════

export const D04_ITEM_SECTIONS = ['doubt', 'frozen'] as const;
export type D04ItemSection = typeof D04_ITEM_SECTIONS[number];
export const D04_ITEMS_DEFAULT_PAGE_SIZE = 20;
export const D04_ITEMS_MAX_PAGE_SIZE = 100;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const POS_INT_RE = /^[1-9][0-9]{0,6}$/;

export type D04ItemsQuery =
  | { ok: true; network: DepositNetwork; windowDate: string; section: D04ItemSection; page: number; pageSize: number }
  | { ok: false; error: string };

/** 明细接口的查询参数(网络白名单 · 窗口日格式 · 两个分区 · 页码与每页条数上限)。不给页码 = 第 1 页。 */
export function parseD04ItemsQuery(q: { network?: string | null; windowDate?: string | null; section?: string | null; page?: string | null; pageSize?: string | null }): D04ItemsQuery {
  const network = q.network ?? '';
  if (!isCryptoRunNetwork(network)) return { ok: false, error: `没有「${network}」这条链` };
  const windowDate = q.windowDate ?? '';
  if (!DAY_RE.test(windowDate)) return { ok: false, error: '窗口日格式应为 YYYY-MM-DD' };
  const section = q.section ?? '';
  if (!(D04_ITEM_SECTIONS as readonly string[]).includes(section)) return { ok: false, error: `分区只能是 ${D04_ITEM_SECTIONS.join(' / ')}` };
  const page = q.page ? (POS_INT_RE.test(q.page) ? Number(q.page) : NaN) : 1;
  const pageSize = q.pageSize ? (POS_INT_RE.test(q.pageSize) ? Number(q.pageSize) : NaN) : D04_ITEMS_DEFAULT_PAGE_SIZE;
  if (!Number.isFinite(page)) return { ok: false, error: '页码应为正整数' };
  if (!Number.isFinite(pageSize) || pageSize > D04_ITEMS_MAX_PAGE_SIZE) return { ok: false, error: `每页条数应为 1–${D04_ITEMS_MAX_PAGE_SIZE}` };
  return { ok: true, network, windowDate, section: section as D04ItemSection, page, pageSize };
}

/** 同一地址 × 代币在一个窗口里可能被观测多次(复核轮重读,内容带读取时刻所以每次一行):只留最新那条,按事实键排序。 */
export function latestObservationPerFact<T extends { id: string; factKey: string; observedAt: Date }>(rows: readonly T[]): T[] {
  const by = new Map<string, T>();
  for (const r of rows) {
    const cur = by.get(r.factKey);
    if (!cur || r.observedAt.getTime() > cur.observedAt.getTime() || (r.observedAt.getTime() === cur.observedAt.getTime() && r.id > cur.id)) by.set(r.factKey, r);
  }
  return [...by.values()].sort((a, b) => (a.factKey < b.factKey ? -1 : a.factKey > b.factKey ? 1 : 0));
}

const strOrNull = (x: unknown): string | null => (typeof x === 'string' && x.length > 0 ? x : null);
const baseUnitsOrNull = (x: unknown): bigint | null => (typeof x === 'string' && /^-?[0-9]+$/.test(x) ? BigInt(x) : null);

/** 代币最小单位 → 人看的数(换算只用 `fundsMath.formatBaseUnits` 那一份,负数带号);精度未知 → 原样最小单位 + 「(最小单位)」。 */
export function tokenAmountText(baseUnits: bigint | null, decimals: number | null): string | null {
  if (baseUnits === null) return null;
  if (decimals === null) return `${baseUnits.toString()}(最小单位)`;
  return baseUnits < 0n ? `-${formatBaseUnits(-baseUnits, decimals)}` : formatBaseUnits(baseUnits, decimals);
}

export interface D04DoubtItem {
  observationId: string;
  factKey: string;
  address: string | null;
  tokenContract: string | null;
  symbol: string | null;
  /** 实读 / 应有 / 差额(实读 − 应有)的人看数;原始最小单位另给,页面悬停与 E2E 对库用。 */
  actual: string | null;
  expected: string | null;
  diff: string | null;
  actualBaseUnits: string | null;
  expectedBaseUnits: string | null;
  diffBaseUnits: string | null;
  readAt: string | null;
  observedAt: Date;
}

/** 一条 D04 覆盖存疑观测 → 明细行(字段取自 `cryptoBalanceScreen.ts` 写观测时的 `raw`;缺字段给 `null`,不补 0)。 */
export function d04DoubtItemOf(obs: { id: string; factKey: string; observedAt: Date; raw: unknown }, decimalsOf: (contract: string) => number | null): D04DoubtItem {
  const raw = isObj(obs.raw) ? obs.raw : {};
  const contract = strOrNull(raw.tokenContract);
  const dec = contract ? decimalsOf(contract) : null;
  const actual = baseUnitsOrNull(raw.actualBaseUnits);
  const expected = baseUnitsOrNull(raw.expectedBaseUnits);
  const diff = baseUnitsOrNull(raw.diffBaseUnits);
  return {
    observationId: obs.id, factKey: obs.factKey, address: strOrNull(raw.address), tokenContract: contract, symbol: strOrNull(raw.symbol),
    actual: tokenAmountText(actual, dec), expected: tokenAmountText(expected, dec), diff: tokenAmountText(diff, dec),
    actualBaseUnits: actual?.toString() ?? null, expectedBaseUnits: expected?.toString() ?? null, diffBaseUnits: diff?.toString() ?? null,
    readAt: strOrNull(raw.readAt), observedAt: obs.observedAt,
  };
}

export interface D04FrozenItem {
  exceptionId: string;
  status: string;
  /** 这张单记在哪个窗口日(首次建单那天,复现不改);「去差错台」带它。 */
  windowDay: string | null;
  role: string | null;
  address: string | null;
  tokenContract: string | null;
  symbol: string | null;
  /** 冻结金额(人看数)与美分;拿不到余额的(国库补读失败)为 `null`,不写 0。 */
  frozenAmount: string | null;
  frozenBaseUnits: string | null;
  frozenUsdCents: string | null;
  createdAt: Date;
}

/** 一张未关闭的 `token_frozen` 单 → 明细行(字段取自 `cryptoBalanceScreen.openFrozenException` 写的 `theirsSnapshot`)。 */
export function d04FrozenItemOf(
  ex: { id: string; status: string; windowDay: string | null; theirsSnapshot: unknown; createdAt: Date },
  decimalsOf: (contract: string) => number | null,
): D04FrozenItem {
  const s = isObj(ex.theirsSnapshot) ? ex.theirsSnapshot : {};
  const contract = strOrNull(s.tokenContract);
  const frozen = baseUnitsOrNull(s.frozenBalanceBaseUnits);
  const cents = baseUnitsOrNull(s.frozenBalanceUsdCents);
  return {
    exceptionId: ex.id, status: ex.status, windowDay: ex.windowDay, role: strOrNull(s.role), address: strOrNull(s.address),
    tokenContract: contract, symbol: strOrNull(s.symbol),
    frozenAmount: tokenAmountText(frozen, contract ? decimalsOf(contract) : null),
    frozenBaseUnits: frozen?.toString() ?? null, frozenUsdCents: cents?.toString() ?? null, createdAt: ex.createdAt,
  };
}

/** 本链 `token_frozen` 单的去重键前缀(`cryptoBalanceScreenSpec.tokenFrozenDedupeKey` 同一拼法;尾部冒号防 `ARBITRUM` 吃进 `ARBITRUM_SEPOLIA`)。 */
export function frozenDedupeKeyPrefix(network: DepositNetwork): string {
  return `D04:token_frozen:${network}:`;
}
