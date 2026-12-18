import type { Tenant } from '@prisma/client';
import { SGPAY_FIAT_ADAPTER } from './fiatAdapters/sgpay';

/**
 * **法币通道适配器 · 接口与通用事实形状**(T10a,战役「对账优化」)。纯类型 + 纯数据,无 IO、
 * 不带 `server-only` —— 判定纯层 `fiatReconSpec.ts`、IO 层 `fiatRecon.ts`、自愈判据都读这一份。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.7 实施约束 1:**判定层不许出现通道专有字段**
 * (单号格式、实付 / 手续费藏在订单 metadata 的哪里、日切时区)。这些都由适配器把「我方一张法币单」与
 * 「对方一次查单结果」翻成下面的 {@link FiatChannelFact},判定层只比通用字段 —— 下一个法币通道
 * 接进来时只写一个适配器,判定层一行不改(D-518 第1条)。
 *
 * 适配器分两半:
 * · **翻译**(本文件的 {@link FiatChannelAdapter},纯):我方单 → 事实、对方原始响应 → 事实、日切;
 * · **查单**(IO,`fiatAdapters/<通道>Query.ts`,带 `server-only`):按我方单号发一次查询,
 *   原样返回对方响应交给翻译那一半。分开是为了翻译能被 `tsx --test` 直接跑(纪律 ②ᶜ)。
 */

/** 一笔单在某一方账上的通用状态。`not_found` = 对方查无此单(我方单从没送达对方)。 */
export type FiatFactStatus = 'succeeded' | 'failed' | 'pending' | 'not_found';

/** 适配器翻出来的通用事实。金额一律 BigInt 最小单位(分);取不到 = `null`(不是 0)。 */
export interface FiatChannelFact {
  /** 通道编码(= `DepositOrder.channel`)。 */
  channel: string;
  /** 对方单号(已去掉我方加的命名空间,如商户号前缀);取不到 = `null`。 */
  providerNo: string | null;
  status: FiatFactStatus;
  /** 实付(最小单位);没有实付记录 = `null`。 */
  paidMinor: bigint | null;
  /** 手续费(最小单位);没有记录 = `null`。 */
  feeMinor: bigint | null;
  /** 币种码(如 `CNY`)。 */
  currency: string;
  /** 这个通道的日切:相对 UTC 的分钟偏移(UTC+8 = 480)。窗口按它切,不按租户时区。 */
  dayCutTz: number;
  /**
   * 子通道编码(T10d,D21):我方单下单时走的是哪条子通道(如支付宝 / 微信)。只有**我方事实**带;
   * 取不到 = `null`。判定层只拿它写进差错快照给运营看,不按它分支。
   */
  subChannel?: string | null;
  /**
   * 下单那一刻的**合同价快照**(T10d,D21):费率万分点 + 每笔固定费(最小单位)。只有**我方事实**带;
   * 没有快照(本功能上线前的老单 / 下单时该子通道没配合同费率)= `null` → 费率核对判「核不了」。
   * 复核只读这份快照,**不读当前配置**(改费率后复核老单不会按新价误报)。
   */
  contractFee?: ContractFeeTerms | null;
}

/** 合同价:实付 × `rateBps` ÷ 10000 + `fixedMinor`(判定口径在 `fiatFeeSpec.ts`)。金额一律 BigInt 最小单位。 */
export interface ContractFeeTerms {
  rateBps: bigint;
  fixedMinor: bigint;
}

/**
 * 对方一次查单被翻译之后的结果。`ok: false` = **核不了**(查询失败、状态认不出、响应缺字段),
 * `reason` 给运营看,`rawStatus` 留对方的原文(认不出的状态必须原样记下,不许默认当成功或失败)。
 */
export type TheirFactResult =
  | { ok: true; fact: FiatChannelFact }
  | { ok: false; reason: string; rawStatus?: string };

/** IO 层交给翻译那一半的「我方一张单」(只列翻译用得到的列,不带整行)。 */
export interface OurFiatOrderRow {
  id: string;
  channel: string;
  status: string;
  externalId: string | null;
  requestedAmount: string;
  requestedCurrency: string;
  metadata: unknown;
}

/** 一次查单的原始响应(通道原样,IO 层不解释)。`transportError` = 请求没发成 / 超时 / 非 2xx。 */
export type RawChannelQuery =
  | { transportError: string }
  | { response: { code: number; message: string; data?: Record<string, unknown> } };

export interface FiatChannelAdapter {
  /** 通道编码(= `DepositOrder.channel`)。 */
  readonly channel: string;
  /** 日切(相对 UTC 的分钟偏移)—— 本通道全部窗口的唯一来源。 */
  readonly dayCutOffsetMin: number;
  /** 这个通道的币种。 */
  readonly currency: string;
  /**
   * 我方单 → 通用事实。`fallbackPaid` 是 IO 层从本单入账凭证里读出的来源金额(元字符串),
   * 只在通道侧没留下实付记录时兜底用(见各适配器的说明)。
   */
  ourFact(order: OurFiatOrderRow, extra?: { fallbackPaid?: string | null }): FiatChannelFact;
  /**
   * 对方一次查单的原始响应 → 通用事实(或「核不了」+ 原因)。`expectedKey` = 这次查的我方单号:
   * 对方返回的单号与它不一致时判核不了(不拿别的单的结果冒充这一张)。
   */
  theirFact(raw: RawChannelQuery, expectedKey?: string): TheirFactResult;
  /** 反查用的我方单号(发给对方的那个键)。 */
  queryKey(order: OurFiatOrderRow): string;
  /**
   * 一次查单响应 → 落库存证的形状(`ReconObservation.raw`):去掉签名这类「本次派生、不是事实」
   * 的字段,其余原样。存证读回来时整包当 `{ response }` 再交给 {@link theirFact},所以不许改结构。
   */
  evidenceOf(response: { code: number; message: string; data?: Record<string, unknown> }): { code: number; message: string; data?: Record<string, unknown> };
  /**
   * 对方一次余额查询的原始响应 → 商户余额(T10c,D06)。**可选**:没有余额接口的通道不实现,
   * 余额粗核定时任务按能力声明跳过它。翻不出来(对方拒绝 / 缺字段 / 格式不对)→ `transportError`
   * 带原因,不许当成 0。`raw` = 落库存证的形状(规则同 {@link evidenceOf})。
   */
  balanceOf?(raw: RawChannelQuery): ChannelBalanceResult;
}

/**
 * 一次余额查询翻译之后的结果(T10c,D06)。`balanceMinor` 一律最小单位;失败 = `transportError`
 * (请求没发成、对方拒绝、响应缺字段都走这一格 —— 对余额粗核来说它们是同一件事:这一刻拍不到快照)。
 */
export type ChannelBalanceResult =
  | { balanceMinor: bigint; currency: string; raw: Record<string, unknown> }
  | { transportError: string };

/** 查单那一半(IO,带 `server-only` 的实现放在 `fiatAdapters/<通道>Query.ts`)。 */
export interface FiatChannelQuery {
  readonly channel: string;
  /** 按我方单号发一次查询,对方响应原样返回;请求没发成 / 凭据取不到 → `transportError`。 */
  query(tenant: Tenant, queryKey: string): Promise<RawChannelQuery>;
  /**
   * 查一次商户余额(T10c,D06)并经适配器 {@link FiatChannelAdapter.balanceOf} 翻好返回。**可选**:
   * 没有余额接口的通道不实现。与查单共用同一道按商户号的间隔闸(低优先级)。
   */
  queryBalance?(tenant: Tenant): Promise<ChannelBalanceResult>;
}

// ── 已接入的法币通道适配器(登记表)────────────────────────────────────────────
// 新法币通道:写一个适配器、在这里登记一行、在 `reconChannelCapability.ts` 的法币能力表填一行
// (PRD §2.7「新法币代收通道」),判定层与调度层不改。
export const FIAT_CHANNEL_ADAPTERS: readonly FiatChannelAdapter[] = [SGPAY_FIAT_ADAPTER];

/** 按通道编码取适配器;没接入的通道返回 `null`(调用方按「未接入对账」处理,不当成一致)。 */
export function fiatAdapterOf(channel: string): FiatChannelAdapter | null {
  return FIAT_CHANNEL_ADAPTERS.find((a) => a.channel === channel) ?? null;
}
