import 'server-only';
import { prisma } from './prisma';
import type { FiatChannelAdapter } from './fiatChannelAdapter';
import { journalSourceAmounts } from './fiatRecon';
import { fiatWindowBounds } from './fiatReconSpec';
import {
  fiatDailyDays, emptyFiatDailyAcc, summarizeFiatDailyBatch, mergeFiatDailyAcc, fiatDailyRowOf,
  type FiatDailyAcc, type FiatDailyRow,
} from './fiatDailySummarySpec';

/**
 * **法币通道日汇总(D07「每日」那一半)· 取数层**(T11c,战役「对账优化」,台账 D-560)。`server-only`,**只读**。
 *
 * 读时聚合:每次打开页签按天现算,**不挂定时任务、不写 `ReconRun`**(D07 不做判定,没有结论可记)。
 * 口径全在纯层 `fiatDailySummarySpec.ts`;这里只负责「哪几张单属于这一天」与「把单交给适配器翻译」:
 * · 一天 = 适配器日切下的一个通道日(`fiatWindowBounds`,与逐笔复核 / 余额粗核同一个日切来源),
 *   `creditedAt` ∈ [日界, 次日日界);
 * · 对象 = 本租户、本通道、`CREDITED` 或 `REVERSED`(冲正单保留 `creditedAt`,按入账日算进当天,D-557 A);
 * · 翻译照 D06 取数(`fiatBalanceRecon.windowOurs`)同一个做法:状态一律按「已入账」交给 `adapter.ourFact`,
 *   通道侧没留实付记录的单(运营「确认到账」)实付回落到入账凭证的来源金额(`fiatRecon.journalSourceAmounts`,
 *   D05 / D06 同一个函数),手续费没有来源 → 未知。
 *
 * **分批**:逐天查,每天内按 `id` 游标每批 {@link DAILY_BATCH} 张一直翻到尽头(登记在 `test/scaleGuard.test.ts`
 * 的游标分批表),不一次把 31 天的订单全拉进内存;每批只留累计值与封顶的订单号。
 * **租户**:每条查询都带 `tenantId`(调用方只从会话取,不信传参)。
 */

const DAILY_BATCH = 500;

export interface FiatDailyView {
  channel: string;
  /** 实付 / 手续费的币种(通道币种)。入账美元一律美分。 */
  currency: string;
  /** 通道日切(相对 UTC 的分钟偏移),页面说明用。 */
  dayCutOffsetMin: number;
  from: string;
  to: string;
  /** 降序,区间内每一天一行(没有入账的日子也有一行,全是 0)。 */
  rows: FiatDailyRow[];
}

/** 一个通道日里的一批(按 `id` 游标,每批 {@link DAILY_BATCH} 张)。 */
function dayBatch(tenantId: string, adapter: FiatChannelAdapter, start: Date, end: Date, cursor: string | null) {
  return prisma.depositOrder.findMany({
    where: {
      tenantId, method: 'FIAT', channel: adapter.channel,
      status: { in: ['CREDITED', 'REVERSED'] }, creditedAt: { gte: start, lt: end },
    },
    orderBy: { id: 'asc' },
    take: DAILY_BATCH,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: {
      id: true, channel: true, status: true, reconStatus: true, externalId: true,
      requestedAmount: true, requestedCurrency: true, metadata: true, creditedUsdCents: true,
    },
  });
}

/** 一个通道日的累计:游标分批取完为止。 */
async function dayAcc(tenantId: string, adapter: FiatChannelAdapter, day: string): Promise<FiatDailyAcc> {
  const { start, end } = fiatWindowBounds(day, adapter.dayCutOffsetMin);
  let acc = emptyFiatDailyAcc();
  let cursor: string | null = null;
  for (;;) {
    const batch = await dayBatch(tenantId, adapter, start, end, cursor);
    if (batch.length === 0) break;
    const fallback = await journalSourceAmounts(tenantId, batch.map((o) => o.id));
    acc = mergeFiatDailyAcc(acc, summarizeFiatDailyBatch(batch.map((o) => {
      const fact = adapter.ourFact({ ...o, status: 'CREDITED' }, { fallbackPaid: fallback.get(o.id) ?? null });
      return {
        orderId: o.id, paidMinor: fact.paidMinor, feeMinor: fact.feeMinor, creditedUsdCents: o.creditedUsdCents,
        mismatch: o.reconStatus === 'MISMATCH', reversed: o.status === 'REVERSED',
      };
    })));
    if (batch.length < DAILY_BATCH) break;
    cursor = batch[batch.length - 1].id;
  }
  return acc;
}

/** 区间内每个通道日一行(降序)。起止由调用方先经 `resolveFiatDailyRange` 校验。 */
export async function fiatDailySummaryView(
  tenantId: string, p: { adapter: FiatChannelAdapter; from: string; to: string },
): Promise<FiatDailyView> {
  const rows: FiatDailyRow[] = [];
  for (const day of fiatDailyDays(p.from, p.to)) rows.push(fiatDailyRowOf(day, await dayAcc(tenantId, p.adapter, day)));
  return { channel: p.adapter.channel, currency: p.adapter.currency, dayCutOffsetMin: p.adapter.dayCutOffsetMin, from: p.from, to: p.to, rows };
}
