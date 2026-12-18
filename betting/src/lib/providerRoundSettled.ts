import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { emitForBackfill } from './analyticsEvents';
import { eventRoundRef, gameExtOf } from './providerCapabilities';
import { providerRoundTotals } from './providerRoundTotals';
import { ACCOUNT_CURRENCY } from './money';

type Client = Prisma.TransactionClient | typeof prisma;

export type ProviderRoundSettledSource = 'realtime' | 'backfill' | 'lossAccrual';

export interface EmitProviderRoundSettledInput {
  provider: string;
  tenantId: string;
  userId: string;
  /** 平台游戏码(带前缀,如 `eh:JILI_SuperAce` / `cg:sanguo`)。 */
  gameCode: string;
  /** 落库用的裸局号——`ProviderTransaction.roundRef` 那一列存的值,不是事件里的复合键。 */
  rawRoundRef: string;
  /** 触发这次发事件的那一笔交易号(诊断/去重辅助)。补计路径传该局最后一笔 BET 的 txRef。 */
  txRef: string;
  source: ProviderRoundSettledSource;
  /**
   * 事件归属的业务时刻。**实时路径不传**(落 `new Date()`,与此前 `insert()` 的默认行为一致);
   * 补漏 / 补计路径必须传源行 / 到期的业务时刻,不能用「现在」——那会让事件排进错误的时间窗
   * (与 `emitForBackfill` 的存在理由同一条:回填昨天的事件必须归昨天)。
   */
  occurredAt?: Date;
}

/**
 * **三方整局结算事件的唯一发射出口**(PRD `docs/prd/2026-09-15-provider-loss-accrual.md` §3.1,
 * 修盘点 #1 的根:补漏、实时、补计三条路径此前各自手拼 payload,锚与局号构造一旦漂开,
 * 同一局会按不同的锚被返佣 / 活动各重复计一次)。
 *
 * **全仓不许再手拼 `round.settled` 的 payload**——`test/providerRoundSettledSingleSource.test.ts`
 * 扫全仓钉住;三处现有调用方已改调这里:
 *   · EliteHubz `emitRoundSettled`(`src/integrations/elitehubz/wallet.ts`,五个调用点共用它)
 *   · cryptogame `cgWin` 内联发射(`src/integrations/cryptogame/wallet.ts`)
 *   · 补漏 `promoBackfill.sweepRoundSettled`
 *   · 补计任务(`src/lib/lossAccrual.ts`)
 *
 * ── 聚合口径统一走 `providerTxnNet`(实现在 `providerRoundTotals`,和局退本认定共用)──────────────────────────────────────────
 * 投注 = Σ BET − Σ REFUND(夹到 0),派彩 = Σ WIN − Σ WINBACK + Σ CREDIT − Σ ADJUST ——
 * 与返佣订阅者重算、补漏此前的口径同一处定义,**不要另写一套聚合**。
 *
 * ⚠️ **实时路径的聚合口径因此改变**(修正方向):原来 EliteHubz / cryptogame 实时事件
 * 是 BET 与 WIN 的**原始和**,现在扣掉 REFUND / WINBACK ——撤掉的注/收回的彩本就不该
 * 算进这一局的投注 / 派彩。已取证(T06 §2 A)`betTotalCents` / `winTotalCents` 除
 * `promoEventInput.ts` 按新口径读取自身外,没有任何活动规则条件依赖这两个字段的
 * 原始合计,接受这个方向的改变(PRD §10 已登记)。
 *
 * ── 局号只经 `eventRoundRef` ──────────────────────────────────────────────
 * 落库的 `ProviderTransaction.roundRef` 是裸局号;事件里的 `roundRef` 是
 * `eventRoundRef(provider, gameExt, rawRoundRef)` 算出的复合键(cryptogame/EliteHubz
 * 都是 `compositeRoundRef: true`)。两者混用是本单要修的那个「锚不一致」缺陷的根源,
 * 所以这个函数**只对外暴露 `rawRoundRef` 这一个入参**,复合键的拼法收在这里一处。
 */
export async function emitProviderRoundSettled(tx: Client, input: EmitProviderRoundSettledInput): Promise<void> {
  const { provider, tenantId, userId, gameCode, rawRoundRef, txRef, source, occurredAt } = input;
  const totals = await providerRoundTotals(tx, { provider, tenantId, userId, gameCode, rawRoundRef });
  const ext = gameExtOf(provider, gameCode);
  await emitForBackfill(tx, {
    tenantId, userId, type: 'round.settled',
    occurredAt: occurredAt ?? new Date(),
    payload: {
      kind: 'provider', provider, game: gameCode,
      roundRef: eventRoundRef(provider, ext, rawRoundRef), txRef,
      betTotalCents: totals.betTotalCents.toString(),
      winTotalCents: totals.winTotalCents.toString(),
      currency: ACCOUNT_CURRENCY,
      source,
      // 保留旧字段兼容(eventTypes.ts bump 准则):不新增语义,只在「来自补漏」时沿用旧写法,
      // 没有任何消费方读它(grep 过),纯粹是历史 payload 形状的延续。
      ...(source === 'backfill' ? { backfill: true as const } : {}),
    },
  });
}
