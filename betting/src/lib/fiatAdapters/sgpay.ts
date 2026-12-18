import type { ChannelBalanceResult, ContractFeeTerms, FiatChannelAdapter, FiatChannelFact, OurFiatOrderRow, RawChannelQuery, TheirFactResult } from '../fiatChannelAdapter';
import { SGPAY_CHANNEL, recordedArrival, sgpayStatusOf, readContractFees } from '../sgpaySpec';
import { toMinorUnits } from '../money';

/**
 * **SGPay 法币通道适配器 · 翻译那一半**(T10a,战役「对账优化」)。纯函数,无 IO、不带 `server-only`。
 * 查单那一半(按商户号过间隔闸、低优先级)在 `sgpayQuery.ts`。
 *
 * SGPay 专有的东西**只在这里出现**(PRD §2.7 实施约束 1;判定纯层 `fiatReconSpec.ts` 有守卫钉着
 * 不许出现这些字样):
 * · 单号格式:我方 `DepositOrder.externalId = <mid>:<no>`(`deposits.ts` 建单处,mid 做命名空间,
 *   因为 `(channel, externalId)` 唯一约束是全局的);对方查单返回的 `data.no` 是裸 `no`;
 * · 实付 / 手续费位置:我方入账时写进 `metadata.sgpayCredit`(`receivedAmount` / `fee`;早期单只有
 *   `snapshot.actual_amount`,回落规则沿用 `sgpaySpec.recordedArrival`,不另写一份);
 * · 对方状态三态 `inprogress / succeeded / failed`(README §4)+ `10117` = 订单不存在;
 * · 日切 UTC+8(PRD §2.0.1 能力声明);
 * · **子通道与合同价快照(T10d,D21)**:子通道编码在 `metadata.gateway`,下单那一刻的合同费率快照在
 *   `metadata.contractFee = { rateBps, fixedMinor }`(`deposits.createSgpayOrder` 写);翻成通用字段
 *   `subChannel` / `contractFee` 交给费率核对纯层 `fiatFeeSpec.ts`,那边不认识这两个键。
 *
 * ⚠️ **未实测**(自曝):查单响应里 `fee` 的单位按文档示例(`"4.50"`,元)解析;真实接口是元还是分
 * 没有在主网 / 联调环境核过。两边都按同一种写法解析(我方存的就是对方回调 / 查单时给的原文),
 * 所以单位错了也不会让「一致」变成「不一致」,但换算出来的分值会整体差 100 倍 —— 上线前拿一张真单核。
 *
 * **余额(T10c,D06)**:读余额接口返回的 `data.balance`(商户总余额),**不用** `available_balance`
 * (可用余额随结算冻结变化,与入账不同步)。⚠️ 两条**未实测**的已知风险(写进 integrations):
 * ① 单位按文档示例当「元」解析(与上面手续费同一条);② 文档没说 `balance` 是付款即入还是结算
 * (如 T+1)才入 —— 本实现按「付款即入」;若实际是结算才入,每个粗核窗口都会差约一整天的入账,
 * D06 会每天报严重单,首跑时先核这一条。
 */

const SGPAY_DAY_CUT_OFFSET_MIN = 8 * 60;
const SGPAY_CURRENCY = 'CNY';
/** SGPay 查单业务码:订单不存在(我方单从没送达对方,见 `sgpayPoll.ts` 同名分支的说明)。 */
const SGPAY_CODE_NOT_FOUND = 10117;
const SGPAY_CODE_OK = 200;

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}

/** 元字符串 → 分;缺值或格式不合法 = `null`(不是 0,也不抛)。 */
function minorOf(v: unknown): bigint | null {
  const s = str(v);
  if (s === null) return null;
  try {
    return toMinorUnits(s, SGPAY_CURRENCY);
  } catch {
    return null;
  }
}

function recordOf(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

/**
 * 订单元数据里的合同价快照 → 通用形状。缺失 / 形状不对 = `null`(核不了,不猜)。
 * 校验复用配置读侧那一份(`readContractFees`),不另写一遍合法性判据。
 */
function contractFeeOf(meta: Record<string, unknown>): ContractFeeTerms | null {
  const one = readContractFees({ snapshot: meta.contractFee }).snapshot;
  return one ? { rateBps: BigInt(one.rateBps), fixedMinor: BigInt(one.fixedMinor) } : null;
}

/** 我方订单状态 → 通用状态。过期未付与失败同属「没收到钱」一档(复核对象只含这两类终态与已入账)。 */
function ourStatusOf(status: string): FiatChannelFact['status'] {
  if (status === 'CREDITED') return 'succeeded';
  if (status === 'CREATED' || status === 'CONFIRMING') return 'pending';
  return 'failed'; // FAILED / EXPIRED / REVERSED
}

/** `<mid>:<no>` → `no`;没有冒号就原样(防御,正常不会出现)。 */
function noFromExternalId(externalId: string | null): string | null {
  if (!externalId) return null;
  const i = externalId.indexOf(':');
  const no = i === -1 ? externalId : externalId.slice(i + 1);
  return no ? no : null;
}

/** 响应 → 落库存证形状:签名是本次响应派生出来的,不是事实;快照一律剔掉(与轮询 / 回调快照同一做法)。 */
function evidenceOfResponse(response: { code: number; message: string; data?: Record<string, unknown> }): { code: number; message: string; data?: Record<string, unknown> } {
  if (!response.data) return { code: response.code, message: response.message };
  const data: Record<string, unknown> = { ...response.data };
  delete data.sign;
  return { code: response.code, message: response.message, data };
}

/**
 * 余额查询响应 → 商户余额(T10c,D06)。读 `data.balance`(总余额),不读 `available_balance`;
 * 对方拒绝 / 缺字段 / 格式不对 → `transportError` 带原因(不当成 0)。
 */
export function sgpayBalanceOf(raw: RawChannelQuery): ChannelBalanceResult {
  if ('transportError' in raw) return { transportError: `余额查询请求失败(${raw.transportError})` };
  const res = raw.response;
  if (res.code !== SGPAY_CODE_OK) return { transportError: `余额查询被对方拒绝(${res.code} ${res.message})` };
  if (!res.data) return { transportError: '余额查询成功但对方没有返回数据' };
  const balanceMinor = minorOf(res.data.balance);
  if (balanceMinor === null) return { transportError: '对方余额响应里没有可解析的 balance 字段' };
  return { balanceMinor, currency: SGPAY_CURRENCY, raw: evidenceOfResponse(res) };
}

export const SGPAY_FIAT_ADAPTER: FiatChannelAdapter = {
  channel: SGPAY_CHANNEL,
  dayCutOffsetMin: SGPAY_DAY_CUT_OFFSET_MIN,
  currency: SGPAY_CURRENCY,

  queryKey(order: OurFiatOrderRow): string {
    return order.id; // 反查按我方 order_no(= DepositOrder.id),与兜底轮询同一个键
  },

  ourFact(order: OurFiatOrderRow, extra?: { fallbackPaid?: string | null }): FiatChannelFact {
    const meta = recordOf(order.metadata);
    const credit = recordOf(meta.sgpayCredit);
    const status = ourStatusOf(order.status);
    const arrival = recordedArrival(meta);
    // 实付只对已入账单有意义。通道侧没留下实付记录的已入账单(运营「确认到账」那条路不带
    // 通道回执,`creditFiatDeposit` 只在带 gatewayMeta 时才写 sgpayCredit)回落到入账凭证里
    // 记的来源金额(= 那次入账实际按多少元折算的)。
    const paidMinor = status === 'succeeded'
      ? (minorOf(arrival?.receivedAmount) ?? minorOf(extra?.fallbackPaid))
      : null;
    return {
      channel: SGPAY_CHANNEL,
      providerNo: noFromExternalId(order.externalId) ?? str(credit.providerNo),
      status,
      paidMinor,
      feeMinor: status === 'succeeded' ? minorOf(credit.fee) : null,
      currency: SGPAY_CURRENCY,
      dayCutTz: SGPAY_DAY_CUT_OFFSET_MIN,
      subChannel: str(meta.gateway),
      contractFee: contractFeeOf(meta),
    };
  },

  evidenceOf: evidenceOfResponse,

  balanceOf: sgpayBalanceOf,

  theirFact(raw: RawChannelQuery, expectedKey?: string): TheirFactResult {
    if ('transportError' in raw) return { ok: false, reason: `查单请求失败(${raw.transportError})` };
    const res = raw.response;
    if (res.code === SGPAY_CODE_NOT_FOUND) {
      return {
        ok: true,
        fact: { channel: SGPAY_CHANNEL, providerNo: null, status: 'not_found', paidMinor: null, feeMinor: null, currency: SGPAY_CURRENCY, dayCutTz: SGPAY_DAY_CUT_OFFSET_MIN },
      };
    }
    if (res.code !== SGPAY_CODE_OK) return { ok: false, reason: `查单被对方拒绝(${res.code} ${res.message})` };
    if (!res.data) return { ok: false, reason: '查单成功但对方没有返回订单数据' };
    const d = res.data;
    const orderNo = str(d.order_no);
    if (expectedKey && orderNo && orderNo !== expectedKey) {
      return { ok: false, reason: `对方返回的订单号(${orderNo})与查询的不一致` };
    }
    const st = sgpayStatusOf(d.status);
    if (st === null) {
      const rawStatus = str(d.status) ?? '(空)';
      return { ok: false, reason: `对方返回了认不出的订单状态「${rawStatus}」`, rawStatus };
    }
    const status: FiatChannelFact['status'] = st === 'succeeded' ? 'succeeded' : st === 'failed' ? 'failed' : 'pending';
    return {
      ok: true,
      fact: {
        channel: SGPAY_CHANNEL,
        providerNo: str(d.no),
        status,
        paidMinor: status === 'succeeded' ? minorOf(d.actual_amount) : null,
        feeMinor: status === 'succeeded' ? minorOf(d.fee) : null,
        currency: SGPAY_CURRENCY,
        dayCutTz: SGPAY_DAY_CUT_OFFSET_MIN,
      },
    };
  },
};
