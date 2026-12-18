import 'server-only';
import type { Tenant } from '@prisma/client';
import type { ChannelBalanceResult, FiatChannelQuery, RawChannelQuery } from '../fiatChannelAdapter';
import { sgpayRuntime } from '../fiatPay';
import { sgpayQueryDeposit, sgpayQueryBalance, SgpayHttpError, type SgpayResponse } from '../sgpay';
import { SGPAY_FIAT_ADAPTER, sgpayBalanceOf } from './sgpay';

/**
 * **SGPay 法币通道适配器 · 查单那一半**(T10a,战役「对账优化」)。`server-only`。
 *
 * 只做一件事:按我方单号发一次 `/api/v3/deposits/query`,把对方响应原样交回(翻译在 `sgpay.ts`)。
 * **优先级 `low`**:查单接口与到账兜底轮询、运营反查共用同一个按商户号的间隔闸(`sgpay.ts`
 * 请求层,≥ 2 秒),轮询是防玩家漏入账的资金链路,复核让路(任务卡 §1 第4条)。
 * 凭据取不到(租户关了 SGPay / 密文坏)→ 当作「请求没发成」交回,判定层记核不了,不当成一致。
 * 不打印请求头 / 密钥(日志纪律同 `sgpay.ts` 头注)。
 *
 * **查余额**(T10c,D06):同一道闸、同样 `low`;响应交给翻译那一半的 `balanceOf`(读 `balance`,
 * 不读 `available_balance`,理由见 `sgpay.ts` 适配器头注)。
 */

type SgpayRt = NonNullable<ReturnType<typeof sgpayRuntime>>;

/** 取凭据 → 发一次请求 → 原样交回;凭据取不到 / 请求没发成都翻成 `transportError`。 */
async function send(tenant: Tenant, fire: (rt: SgpayRt) => Promise<SgpayResponse>): Promise<RawChannelQuery> {
  let rt: ReturnType<typeof sgpayRuntime>;
  try {
    rt = sgpayRuntime(tenant);
  } catch {
    return { transportError: '通道凭据解不开' };
  }
  if (!rt) return { transportError: '通道未启用或凭据不全' };
  try {
    return { response: await fire(rt) };
  } catch (e) {
    if (e instanceof SgpayHttpError) return { transportError: String(e.reason) };
    return { transportError: 'unknown' };
  }
}
export const SGPAY_FIAT_QUERY: FiatChannelQuery = {
  channel: SGPAY_FIAT_ADAPTER.channel,
  query(tenant: Tenant, queryKey: string): Promise<RawChannelQuery> {
    return send(tenant, (rt) => sgpayQueryDeposit(rt, queryKey, { priority: 'low' }));
  },
  async queryBalance(tenant: Tenant): Promise<ChannelBalanceResult> {
    return sgpayBalanceOf(await send(tenant, (rt) => sgpayQueryBalance(rt, { priority: 'low' })));
  },
};
