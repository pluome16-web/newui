import { z } from 'zod';
import { toUsdCents } from './rates';
import { cnyToCents, fiatCentsToUsdCents, SGPAY_CHANNEL } from './sgpaySpec';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';

/**
 * 「人工入账」的**口径层**(纯:零 IO、零 server-only,单测直接喂真实数据形状跑)。
 * 战役「风控与审计整改」批 1 · T11,PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.1。
 *
 * 人工入账 = 由**人的输入**决定入账金额、而链上 / 通道没有凭据在验的入口。这里放的都是
 * 「决定钱数 / 决定放不放行」的判定,服务层(`manualDepositRun.ts`)与审批摘要共用同一份:
 *   · 法币 / 加密订单「本笔入账美元分」的换算(**上限判定与入账用同一个函数**);
 *   · 状态闸(哪些状态的单子才许人工入账);
 *   · 链上哈希的规整;
 *   · 审批单的 payload 形状与摘要。
 */

// ── 来源 ────────────────────────────────────────────────────────────────────
/**
 * 走审批闸、受上限管的人工来源。SGPay 反查不在其中(金额来自通道,不是人)。
 * `unidentified_claim`(T12a,不明来款认领给玩家):金额 / 代币 / 哈希全部取自差错单的链上快照,运营只选玩家;
 * 它走自己的审批动作 `recon.inflowClaim`(提交权限是对账管理),**不**并进 `deposit.manualCredit` 的 payload。
 */
export const MANUAL_DEPOSIT_SOURCES = ['fiat_confirm', 'crypto_confirm', 'settlement_import', 'manual', 'unidentified_claim'] as const;
export type ManualDepositSource = (typeof MANUAL_DEPOSIT_SOURCES)[number];

// ── 「本笔入账美元分」——上限判定与入账共用 ─────────────────────────────────────
export interface FiatOrderForCredit {
  channel: string;
  requestedAmount: string;
  requestedCurrency: string;
  metadata: unknown;
}

export type FiatCreditCalc =
  | { ok: true; usdCents: bigint; sgpayMismatch: boolean; creditAmount: string; creditCurrency: string }
  | { ok: false; message: string };

/**
 * 法币单「按实到金额入账,是多少美元分」。
 *
 * **`creditFiatDeposit` 与人工入账入口的上限判定共用这一个函数** —— 各算一遍的形态是
 * 「上限按 A 口径判、入账按 B 口径入」:运营看到 $900 放行,实际入了 $1,400。
 * 口径原样取自入账函数(2026-09-19 抽出,一字未改):
 *  · sgpay 单:换算用**订单锁定牌价**,绝不回退静态汇率;必带实付金额(fail-closed);实付≠下单额标 MISMATCH;
 *  · 其它法币单:实到金额(不给 = 下单金额)× 静态汇率;
 *  · 金额 ≤ 0 一律拒。
 * ⚠️ 非 sgpay 分支里 `toUsdCents` 遇到非法金额 / 没有汇率的币种会**抛错**(与抽出前一致,不在这里吞):
 * 自动路径的行为不变,调用方想把它当业务拒绝就自己 catch。
 */
export function fiatCreditUsd(
  order: FiatOrderForCredit,
  received: { amount?: string; currency?: string },
): FiatCreditCalc {
  const creditCurrency = received.currency || order.requestedCurrency;
  const creditAmount = received.amount ?? order.requestedAmount;
  let usdCents: bigint;
  let sgpayMismatch = false;
  if (order.channel === SGPAY_CHANNEL) {
    if (received.amount === undefined) return { ok: false, message: '通道未给实付金额,拒绝入账(fail-closed)' };
    const lockedRate = String((order.metadata as Record<string, unknown> | null)?.lockedRate ?? '');
    let receivedCents: bigint;
    try {
      receivedCents = cnyToCents(received.amount);
      usdCents = fiatCentsToUsdCents(receivedCents, lockedRate); // lockedRate 非法在这里抛
    } catch {
      return { ok: false, message: '订单缺少锁定牌价或实付金额非法,拒绝入账(fail-closed,不回退静态汇率)' };
    }
    try {
      sgpayMismatch = receivedCents !== cnyToCents(order.requestedAmount);
    } catch {
      sgpayMismatch = true; // 下单额都解析不了,更该标出来
    }
  } else {
    usdCents = toUsdCents(creditAmount, creditCurrency);
  }
  if (usdCents <= 0n) return { ok: false, message: '金额无效' };
  return { ok: true, usdCents, sgpayMismatch, creditAmount, creditCurrency };
}

/** 加密单确认到账「是多少美元分」:到账金额(不给 = 下单金额)× 该币种汇率。`confirmCryptoDeposit` 与上限判定共用。 */
export function cryptoOrderUsd(
  order: { requestedAmount: string; requestedCurrency: string },
  amount?: string,
): { ok: true; usdCents: bigint; human: string } | { ok: false; message: string } {
  const human = amount ?? order.requestedAmount;
  const usdCents = toUsdCents(human, order.requestedCurrency);
  if (usdCents <= 0n) return { ok: false, message: '到账金额无效' };
  return { ok: true, usdCents, human };
}

// ── 状态闸 ──────────────────────────────────────────────────────────────────
/** 确认到账 / 结算导入:只许「待付款 / 确认中」。 */
export const MANUAL_CONFIRM_STATUSES = ['CREATED', 'CONFIRMING'] as const;
/** SGPay 反查:多一档「已过期」—— 玩家在过期后才付款、回调也没到的残余窗口,正是它存在的理由。 */
export const SGPAY_REQUERY_STATUSES = ['CREATED', 'CONFIRMING', 'EXPIRED'] as const;

const STATUS_WORDS: Record<string, string> = {
  CREATED: '待付款', CONFIRMING: '确认中', CREDITED: '已入账', EXPIRED: '已过期', FAILED: '已失败', REVERSED: '已冲正',
};

/**
 * 这张单此刻的状态允不允许人工入账。返回 null = 放行;否则是**给运营看的拒绝原因**(说清为什么、下一步)。
 * 已失败 / 已过期 / 已冲正的单子此前能被入账(前两种)或报 500(冲正):判据只有一处,四种人工来源共用。
 */
export function statusRefusal(status: string | null | undefined, allowed: readonly string[]): string | null {
  if (status && allowed.includes(status)) return null;
  if (status === 'CREDITED') return '订单已加值'; // 文案沿用改造前那一句(后台 / E2E 都认它)
  const word = status ? (STATUS_WORDS[status] ?? status) : '不存在';
  const okWords = allowed.map((s) => STATUS_WORDS[s] ?? s).join(' / ');
  const next = status === 'REVERSED'
    ? '这笔充值已被冲正,如需重新入账请让玩家重新充值'
    : status === 'FAILED' || status === 'EXPIRED'
      ? '玩家没有付款成功;如确有到账,请让玩家重新下单,或走「手工补记」按链上哈希补记'
      : '请刷新后核对订单当前状态';
  return `订单状态为「${word}」,不能人工入账(只有 ${okWords} 的订单可以)。${next}`;
}

// ── 链上哈希 ────────────────────────────────────────────────────────────────
/** 规整:去空白 + 转小写(EVM / TRON 的交易哈希都是十六进制,大小写不改变含义;不规整的话同一笔转账换个大小写就能再入一次)。 */
export function normalizeTxHash(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

/** 判重时要查的写法(原样 + 小写):库里既有的历史行可能带大写。 */
export function txHashVariants(hash: string): string[] {
  const h = (hash ?? '').trim();
  return [...new Set([h, h.toLowerCase()])].filter(Boolean);
}

export const MIN_TX_HASH_LEN = 4;

/**
 * 判重命中之后给运营的话。**同租户内用过的可以说是哪一笔;别的租户用过的一个字不透**
 * (租户 id / 订单号 / 名称都不出现)—— 跨租户查询只返回「用过 / 没用过」。
 */
export function txHashUsedMessage(used: { id: string; tenantId: string }, actorTenantId: string): string {
  return used.tenantId === actorTenantId
    ? `该交易哈希已入过账(订单 ${used.id})—— 同一笔链上转账只能入账一次`
    : '该交易哈希已在平台上入过账 —— 同一笔链上转账只能入账一次,不能重复入账';
}

// ── 上限的话术 ──────────────────────────────────────────────────────────────
export function overLimitMessage(usdCents: bigint, maxPerTxCents: bigint, what = '人工入账'): string {
  return `单笔${what}不得超过 ${fromMinorUnits(maxPerTxCents, ACCOUNT_CURRENCY)} USD(本次 ${fromMinorUnits(usdCents, ACCOUNT_CURRENCY)})。`
    + '上限在「资金限额」页(/admin/limits)的「人工入账单笔上限」调整;填 0 = 不限';
}

// ── 审批单 payload ──────────────────────────────────────────────────────────
// 动作 key 仍是 `deposit.manualCredit`(不改名 —— 在途单子保持可执行)。**旧 payload(无 `source`)一律视为手工补记。**
// 展示用的快照字段(username / amount / currency)只给审批人看,执行器一律现算、不信它。
const confirmBase = {
  orderId: z.string(),
  reason: z.string(),
  username: z.string().optional(),
  amount: z.string().optional(),
  currency: z.string().optional(),
};

export const manualDepositPayloadSchema = z.union([
  z.object({ source: z.literal('fiat_confirm'), ...confirmBase, receivedAmount: z.string().optional() }),
  z.object({ source: z.literal('crypto_confirm'), ...confirmBase, txHash: z.string() }),
  z.object({
    source: z.literal('settlement_import'),
    channel: z.string(), fileSource: z.string(), reason: z.string(),
    lines: z.array(z.object({ reference: z.string(), amount: z.string(), currency: z.string() })).min(1),
  }),
  // 手工补记:`source` 可缺(旧 payload)。字段与改造前逐个一致。
  z.object({
    source: z.literal('manual').optional(),
    network: z.string(), txHash: z.string(), toAddress: z.string(), amount: z.string(),
    logIndex: z.number().int().min(0), reason: z.string(),
  }),
]);
export type ManualDepositPayload = z.infer<typeof manualDepositPayloadSchema>;

/** payload → 来源(旧 payload 无 source = 手工补记)。 */
export function sourceOf(p: ManualDepositPayload): ManualDepositSource {
  return p.source ?? 'manual';
}

/** 审批摘要:审批人只看这一句就要能判断「补多少、给谁、哪笔单 / 哪个哈希、为什么」。 */
export function manualDepositSummary(raw: unknown): { text: string; href?: string } {
  const p = raw as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  const src = (typeof p.source === 'string' ? p.source : 'manual') as ManualDepositSource;
  const reason = `原因:${s(p.reason)}`;
  switch (src) {
    case 'fiat_confirm': {
      const got = s(p.receivedAmount) ? `实到 ${s(p.receivedAmount)}` : '按下单金额';
      return {
        text: `确认到账(法币)· ${s(p.username) || '玩家'} · 订单 ${s(p.orderId)} · 下单 ${s(p.amount)} ${s(p.currency)} · ${got} · ${reason}`,
        href: '/admin/deposits',
      };
    }
    case 'crypto_confirm':
      return {
        text: `确认到账(加密)· ${s(p.username) || '玩家'} · 订单 ${s(p.orderId)} · ${s(p.amount)} ${s(p.currency)} · 交易 ${s(p.txHash)} · ${reason}`,
        href: '/admin/deposits',
      };
    case 'settlement_import': {
      const n = Array.isArray(p.lines) ? p.lines.length : 0;
      // 结算导入的入口 T11a 起在「法币渠道对账 → 流水文件核对」(T18 改指;旧路径已改放对账总览)。
      return { text: `结算导入 · ${s(p.channel)} / ${s(p.fileSource)} · 共 ${n} 行 · ${reason}`, href: '/admin/reconciliation/fiat?tab=statement' };
    }
    default:
      // 手工补记(含旧 payload):文案与改造前一致。
      return {
        text: `手工补记 ${s(p.amount)}(${s(p.network)})到 ${s(p.toAddress)} · 交易 ${s(p.txHash)} · ${reason}`,
        href: '/admin/deposits',
      };
  }
}

// ── 不明来款认领(T12a,战役「对账优化」,D-586)──────────────────────────────────
// 审批动作 `recon.inflowClaim` 的 payload。**执行器只信 `exceptionId` / `userId` / `reason`**:金额、代币、哈希一律在执行那一刻
// 从差错单快照现取;下面几项快照只给审批人看,并在执行时与快照现值比一次(变了 → 申请作废,「批的是内容」)。
export const inflowClaimPayloadSchema = z.object({
  exceptionId: z.string().min(1),
  userId: z.string().min(1),
  reason: z.string(),
  // 展示用快照(审批人看的那一份;执行时与差错单现值比对,见 `reconExceptionInflowSpec.inflowClaimSnapshotChanged`)。
  username: z.string().optional(),
  playerNo: z.string().nullable().optional(),
  network: z.string().optional(),
  txHash: z.string().optional(),
  tokenSymbol: z.string().optional(),
  baseUnits: z.string().optional(),
  amount: z.string().optional(),
  usdCents: z.string().optional(),
  /** 提交时是否超过人工入账单笔上限(超了 = 不读总开关、强制审批)。只给审批人看,不参与执行判定。 */
  overLimit: z.boolean().optional(),
});
export type InflowClaimPayload = z.infer<typeof inflowClaimPayloadSchema>;

/** 审批摘要:给谁、多少、哪笔链上转账、为什么;超上限的单写明「超过单笔上限,强制审批」。 */
export function inflowClaimSummary(raw: unknown): { text: string; href?: string } {
  const p = (raw ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  const who = s(p.username) ? `${s(p.username)}${s(p.playerNo) ? `(编号 ${s(p.playerNo)})` : ''}` : '玩家';
  const usd = /^\d+$/.test(s(p.usdCents)) ? `(约 ${fromMinorUnits(BigInt(s(p.usdCents)), ACCOUNT_CURRENCY)} USD)` : '';
  const over = p.overLimit === true ? ' · 超过人工入账单笔上限,强制审批' : '';
  return {
    text: `不明来款认领给 ${who} · ${s(p.amount)} ${s(p.tokenSymbol)}${usd} · 链 ${s(p.network)} · 交易 ${s(p.txHash)} · 原因:${s(p.reason)}${over}`,
    href: '/admin/reconciliation/exceptions',
  };
}
