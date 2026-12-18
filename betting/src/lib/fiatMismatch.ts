import 'server-only';
import { prisma } from './prisma';
import { writeAudit } from './audit';
import { openOrRecur } from './reconExceptions';
import { reconExceptionKind } from './reconExceptionSpec';
import { patchDepositMetadata } from './depositMetadata';
import { sgpayBackfillPlan, type SgpayBackfillOrder, type SgpayBackfillItem } from './reconStockBackfillSpec';
import { SGPAY_CHANNEL, type DepositArrivalVia } from './sgpaySpec';

/**
 * 法币「金额不符」的**唯一出口**(T10b,战役「对账优化」;台账 D-540,PRD §3.7「`MISMATCH` 打标、告警、建单只经一个函数」)。
 *
 * ── 它收拢的是哪三半 ──────────────────────────────────────────────────────
 * 改前,一张 SGPay 单被打成「金额不符」(`DepositOrder.reconStatus`)的地方有两处,各做一半:
 *   · W1 入账实付≠下单额(`deposits.creditFiatDeposit` 资金事务内)—— **只打标**,不审计、不建单;
 *   · W2 同一张单二次到账(`fiatAlerts.noteDuplicateSgpayArrival`)—— 打标 + 审计 + 站内信,**打标那次写被吞错**;
 *   · 建差错单只在 10 分钟巡检的存量补建里(`reconStockBackfill.ts`)—— 于是金额不符最快 10 分钟后才进差错台。
 * 现在三件事(打标 · 审计 · 建单)都只经本文件:
 *   · {@link mismatchColumns}:事务内那一半,只返回「要写的列」。W1 在资金事务里用它写列 ——
 *     **资金事务里只写列,不建单、不发信**:差错单写失败会让入账回滚,而 `withTxRetry` 会重试整笔。
 *   · {@link raiseFiatMismatch}:事务外那一半 —— 幂等打标(W2 用)+ 审计 + 建单。W1 在入账事务**提交之后**调。
 *   · {@link openFiatMismatchExceptions}:建单内核,当场建单与巡检补建**调同一个**(去重键只有一份来源:
 *     `reconStockBackfillSpec.sgpayBackfillPlan` 里的 `sgpayAmountDiffDedupeKey` / `sgpayOursMissingDedupeKey`)。
 *
 * ── 三条口径(D-540,指挥官代定,PO 可推翻)──────────────────────────────
 * ① **维度仍记 D05,键沿用 `D05:amount_diff:order:<id>` / `D05:ours_missing:order:<id>`** —— `ours_missing`
 *    只适用 D01/D05(`openOrRecur` 会抛错),自愈判据对 D07 没有分支,换前缀会让存量单全部重复建一遍。
 * ② **本文件不发站内信**:W2 原有的站内信(`fiatAlerts.ts`,发租户全体运营)与差错台自己的推送都照旧,
 *    再发一条 = 同一件事发三遍。严重度也不变:金额不符一般(进每日汇总)· 二次到账严重(即时推送)。
 * ③ **绝不抛回调用方**:W1 调它的时候钱已经入了,它失败不许让入账返回失败。失败的信号是一条审计
 *    `sgpay.mismatch.raiseFailed`(照 `fiatAlerts.markFiatCreditRejected` 的先例:按订单号查得到)
 *    + 服务端日志一行;差错单本身由下一轮巡检补建兜底(候选查询按「已标金额不符 + 还没有这张单」选,
 *    建失败的那张天然还在候选里)。
 *
 * **红线**:只写差错单 / 订单标记 / 审计,绝不 `postJournal`(对账体系不写分录);本文件不许(哪怕间接)
 * import `deposits.ts` 等记账执行层(`test/reconExceptionImportGuard.test.ts` 把本文件列进了扫描面)。
 */

/**
 * 「金额不符」要写的列 —— **全仓唯一**产生 `reconStatus: 'MISMATCH'` 写入值的地方
 * (守卫 `test/fiatMismatchSingleExit.test.ts`:这个写入字面量只许出现在本文件)。
 * 纯函数、零 IO:W1 在资金事务里用它,事务里不许多出别的事。
 */
export function mismatchColumns(): { reconStatus: 'MISMATCH' } {
  return { reconStatus: 'MISMATCH' };
}

/** 建单内核吃的订单形状:补建候选行与当场建单重读的订单行都长这样。 */
export interface FiatMismatchOrder extends SgpayBackfillOrder {
  tenantId: string;
}

export interface FiatMismatchItemOutcome {
  kind: SgpayBackfillItem['kind'];
  dedupeKey: string;
  /** created = 本次建出;skipped = 已有单(任何状态,含已关闭 / 已自愈)或并发里别人先建了;failed = 建单抛错。 */
  outcome: 'created' | 'skipped' | 'failed';
  error?: string;
}

/** 快照里给运营排查用的 SGPay 通道侧字段(单号 / 实付 / 锁定牌价 / 二次到账痕迹)。 */
function sgpayTheirsFields(metadata: unknown): {
  providerNo: string | null; receivedAmount: string | null; lockedRate: string | null; sgpayDuplicates: unknown[];
} {
  const meta = (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) ? metadata as Record<string, unknown> : {};
  const credit = (meta.sgpayCredit && typeof meta.sgpayCredit === 'object') ? meta.sgpayCredit as Record<string, unknown> : {};
  return {
    providerNo: typeof credit.providerNo === 'string' ? credit.providerNo : null,
    receivedAmount: typeof credit.receivedAmount === 'string' ? credit.receivedAmount : null,
    lockedRate: typeof meta.lockedRate === 'string' ? meta.lockedRate : null,
    sgpayDuplicates: Array.isArray(meta.sgpayDuplicates) ? meta.sgpayDuplicates : [],
  };
}

/** 错误原文的最后一行(Prisma 的报错前面是调用栈与源码片段,原因在最后一行),截到 300 字进审计。 */
function errText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return (raw.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? raw).slice(0, 300);
}

/**
 * **建单内核**:一张已标金额不符的 SGPay 单,按纯层 `sgpayBackfillPlan` 的 0/1/2 张计划建差错单。
 * 当场建单(`raiseFiatMismatch`)与巡检补建(`reconStockBackfill.backfillSgpay`)都调它 ——
 * 键、维度、细类、差额、快照只有这一份,不许两边各拼一次。
 *
 * **已有单(任何状态)就跳过,不调 `openOrRecur`**:`openOrRecur` 对已有单会加复现次数、证据变了还会重开关闭的单,
 * 而「同一张单又被入账点 / 巡检看见一次」不是新证据。并发里两路同时建同一张:建单抛错后再查一次,单已在就按跳过算。
 * 单张失败不影响另一张;不抛。
 */
export async function openFiatMismatchExceptions(order: FiatMismatchOrder, actorLabel: string): Promise<FiatMismatchItemOutcome[]> {
  const out: FiatMismatchItemOutcome[] = [];
  for (const item of sgpayBackfillPlan(order)) {
    const base = { kind: item.kind, dedupeKey: item.dedupeKey };
    try {
      const existing = await prisma.reconException.findUnique({
        where: { tenantId_dedupeKey: { tenantId: order.tenantId, dedupeKey: item.dedupeKey } },
        select: { id: true },
      });
      if (existing) { out.push({ ...base, outcome: 'skipped' }); continue; }
      const r = await openOrRecur({
        tenantId: order.tenantId, source: 'SYSTEM', dimension: 'D05', kind: reconExceptionKind(item.kind), dedupeKey: item.dedupeKey,
        oursSnapshot: {
          orderId: order.id, requestedAmount: order.requestedAmount, requestedCurrency: order.requestedCurrency,
          ...mismatchColumns(),
        },
        theirsSnapshot: {
          ...sgpayTheirsFields(order.metadata),
          ...(item.note ? { _note: item.note } : {}),
        },
        diffMinor: item.diffMinor, diffUsdCents: item.diffUsdCents, diffUnit: item.diffUnit,
        orderId: order.id,
        actor: null, actorLabel,
      });
      out.push({ ...base, outcome: r.created ? 'created' : 'skipped' });
    } catch (e) {
      // 建单抛错后**再查一次这张单在不在**:并发里另一路(入账当场 / 巡检补建)刚建成同一个键时,
      // 这一路会撞 `(tenantId, dedupeKey)` 唯一约束 —— 单子其实已经有了,按跳过算,不报失败;
      // 查不到才是真没建成(那张单的键仍不存在,下一轮巡检会把它选出来重建)。
      const nowThere = await prisma.reconException.findUnique({
        where: { tenantId_dedupeKey: { tenantId: order.tenantId, dedupeKey: item.dedupeKey } },
        select: { id: true },
      }).catch(() => null);
      out.push(nowThere ? { ...base, outcome: 'skipped' } : { ...base, outcome: 'failed', error: errText(e) });
    }
  }
  return out;
}

export type RaiseFiatMismatchInput =
  /** W1:本次调用完成了入账、实付≠下单额(资金事务已提交,列已由 `mismatchColumns` 写好)。 */
  | { tenantId: string; orderId: string; reason: 'amount'; via: DepositArrivalVia }
  /** W2:已入账的单又收到一笔不同的到账(`diff` 是 `sgpaySpec.arrivalDiff` 给出的人话差异)。 */
  | { tenantId: string; orderId: string; reason: 'duplicate'; via: DepositArrivalVia; diff: string };

export interface RaiseFiatMismatchResult {
  /** 打标(W2)与建单都做成了。false 时已留失败信号(审计 `sgpay.mismatch.raiseFailed`)。 */
  ok: boolean;
  /** 失败停在哪一步:load = 订单查不到 / 不是 SGPay 单;mark = 打标写失败;exception = 有差错单没建成。 */
  failedStage?: 'load' | 'mark' | 'exception';
  items: FiatMismatchItemOutcome[];
}

/** 当场建单那一路的操作者标签(巡检补建是「系统 · 存量补建」)—— 差错单时间线上分得出是谁建的。 */
export const FIAT_MISMATCH_SPOT_ACTOR = '系统 · 入账当场建单';

/**
 * 事务外那一半:**幂等打标(W2)+ 审计 + 建单**。绝不抛(见文件头口径 ③)。
 *
 * 租户作用域:订单按 `(id, tenantId)` 读,查不到就不建 —— 租户 A 的调用碰不到租户 B 的单;
 * 建出来的差错单挂在订单自己的租户下,键的唯一约束是 `(tenantId, dedupeKey)`。
 */
export async function raiseFiatMismatch(input: RaiseFiatMismatchInput): Promise<RaiseFiatMismatchResult> {
  const fail = async (stage: 'load' | 'mark' | 'exception', error: string, items: FiatMismatchItemOutcome[] = []): Promise<RaiseFiatMismatchResult> => {
    console.error(`[fiatMismatch] 金额不符出口失败(${stage})tenant=${input.tenantId} order=${input.orderId} reason=${input.reason}:${error}`);
    await writeAudit({
      tenantId: input.tenantId, actorLabel: 'sgpay', action: 'sgpay.mismatch.raiseFailed',
      targetType: 'depositOrder', targetId: input.orderId,
      metadata: {
        reason: input.reason, via: input.via, stage, error,
        items: items.map((i) => ({ kind: i.kind, outcome: i.outcome, ...(i.error ? { error: i.error } : {}) })),
      },
    }).catch((e) => console.error(`[fiatMismatch] 失败信号(审计)也没写进去 order=${input.orderId}:`, errText(e)));
    return { ok: false, failedStage: stage, items };
  };

  try {
    const loaded = await prisma.depositOrder.findFirst({
      where: { id: input.orderId, tenantId: input.tenantId },
      select: { id: true, tenantId: true, channel: true, requestedAmount: true, requestedCurrency: true, metadata: true },
    });
    if (!loaded) return await fail('load', '订单不存在或不属于该租户');
    if (loaded.channel !== SGPAY_CHANNEL) return await fail('load', `不是 SGPay 单(channel=${loaded.channel})`);

    let order: FiatMismatchOrder = loaded;
    if (input.reason === 'duplicate') {
      // 二次到账痕迹与打标**同一次锁内读改写**(`patchDepositMetadata` 的 extra):分两次写会出现
      // 「痕迹有了、标记没打」的中间态 —— 而巡检只认已打标的单,那张单就永远不会被补建。
      const at = new Date().toISOString();
      try {
        const patched = await patchDepositMetadata(
          loaded.id,
          (meta) => {
            const prev = Array.isArray(meta.sgpayDuplicates) ? (meta.sgpayDuplicates as unknown[]) : [];
            // 只留最近 10 条:这一格是 jsonb,无上限地追加会让一张被反复打的单撑爆整行。
            meta.sgpayDuplicates = [...prev, { at, diff: input.diff, via: input.via }].slice(-10);
          },
          // 差额单后台已有「对账状态 = 金额不符」这一档筛选 —— 复用它,运营不用学新东西。
          mismatchColumns(),
        );
        order = { ...loaded, metadata: patched.metadata };
      } catch (e) {
        return await fail('mark', `二次到账打标写失败:${errText(e)}`);
      }
    }

    await writeAudit({
      tenantId: input.tenantId, actorLabel: 'sgpay',
      action: input.reason === 'amount' ? 'sgpay.credit.amountMismatch' : 'sgpay.callback.duplicateArrival',
      targetType: 'depositOrder', targetId: input.orderId,
      metadata: input.reason === 'amount'
        ? { via: input.via, requestedAmount: loaded.requestedAmount, receivedAmount: sgpayTheirsFields(loaded.metadata).receivedAmount }
        : { diff: input.diff, via: input.via },
    }).catch((e) => console.error(`[fiatMismatch] 审计写入失败 order=${input.orderId}:`, errText(e)));

    const items = await openFiatMismatchExceptions(order, FIAT_MISMATCH_SPOT_ACTOR);
    const bad = items.filter((i) => i.outcome === 'failed');
    if (bad.length > 0) return await fail('exception', bad.map((i) => `${i.kind}:${i.error ?? '?'}`).join(';'), items);
    return { ok: true, items };
  } catch (e) {
    return fail('load', errText(e));
  }
}
