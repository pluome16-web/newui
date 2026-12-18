import 'server-only';
import { prisma } from './prisma';
import { PROVIDER_CAPS, eventRoundRef, gameExtOf } from './providerCapabilities';
import { providerLimitsFor } from './providerLimits';
import { isVoidTxRef, roundHasClosing, settlesOwnRound } from './pendingRoundsSpec';
import { vendorSegmentOfPlatformCode } from './elitehubzReconcileSpec';
import { emitProviderRoundSettled } from './providerRoundSettled';
import {
  lossAccrualVerdict, isLossAccrualBacklog, LOSS_ACCRUAL_WINDOW_DAYS,
  type LossAccrualCandidate, type LossAccrualContext,
} from './lossAccrualSpec';

/**
 * **三方输局补计的执行件**(server-only)。判定全在 `lossAccrualSpec.ts`,这里只做
 * IO:取候选、查已发过的事件、按判定发事件、写上线水位。
 *
 * PRD `docs/prd/2026-09-15-provider-loss-accrual.md` §3.3。调度登记见 `scheduler.ts`
 * 的 `provider-loss-accrual` 任务(10 分钟一轮)。
 *
 * ── 跨租户(登记于 `crossTenantSweeps.ts`)────────────────────────────────
 * 候选按 `ProviderTransaction` 全平台扫描——一局该不该补计与租户无关,补计本身
 * 是「这一局到期了没人来结算」的事实判断;结果(返佣 / 活动)仍然逐笔落在各自租户,
 * 不会出现在别的租户页面上。
 *
 * ── 上线水位:首跑只钉水位、不出候选 ────────────────────────────────────
 * 与 `promoBackfill.windowFor` 同一形状:第一次跑时任务还没有 `SystemState` 行,
 * 若直接拿"现在"当水位去比对候选,会把**全部历史到期局一次性补发**——PO ④ 明确
 * 只补上线之后到期的局。所以首跑写水位、直接返回,下一轮才开始出候选。
 */

const SINCE_KEY = 'provider-loss-accrual:since';
/** 单轮上限,与补漏同为 500(§3.3)。 */
const BATCH_CAP = 500;
/** 候选扫描的粗上限(数据层查询用,不是最终写入数)——超大租户/长窗口下防止一次拖回太多行。 */
const SCAN_CAP = 20_000;

async function readSince(): Promise<Date | null> {
  const row = await prisma.systemState.findUnique({ where: { key: SINCE_KEY } });
  const t = row?.value ? Date.parse(row.value) : NaN;
  return Number.isFinite(t) ? new Date(t) : null;
}

async function writeSince(at: Date): Promise<void> {
  await prisma.systemState.upsert({
    where: { key: SINCE_KEY },
    create: { key: SINCE_KEY, value: at.toISOString() },
    update: { value: at.toISOString() },
  });
}

interface CandidateRow {
  provider: string; tenantId: string; userId: string; gameCode: string | null; roundRef: string;
  firstBetAt: Date; roundSettleTime: Date | null; netBetCents: bigint;
  txRefs: string[]; types: string[];
}

/**
 * 候选局(跨租户,登记于 `src/lib/crossTenantSweeps.ts`)。
 *
 * 只扫在册供应商(`PROVIDER_CAPS` 的键)——判定①(`settlementSignalOf === 'payoutOnly'`)
 * 在纯层重判,这里不按厂牌预筛,避免「SQL 侧筛选口径」与「判定层口径」两处各写一遍。
 */
async function candidateRoundsSince(since: Date): Promise<CandidateRow[]> {
  const windowFrom = new Date(Math.max(since.getTime(), Date.now() - LOSS_ACCRUAL_WINDOW_DAYS * 86_400_000));
  const providers = Object.keys(PROVIDER_CAPS);
  return prisma.$queryRaw<CandidateRow[]>`
    SELECT t.provider, t."tenantId", t."userId", t."gameCode", t."roundRef",
      MIN(t."createdAt") FILTER (WHERE t.type = 'BET') AS "firstBetAt",
      MAX(t."roundSettleTime") AS "roundSettleTime",
      (COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'BET'), 0)
        - COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'REFUND'), 0))::bigint AS "netBetCents",
      array_agg(t."txRef" ORDER BY t."createdAt" ASC) AS "txRefs",
      array_agg(t.type ORDER BY t."createdAt" ASC) AS "types"
    FROM "ProviderTransaction" t
    WHERE t.provider = ANY(${providers}) AND t."roundRef" IS NOT NULL
      AND t."createdAt" >= ${windowFrom}::timestamptz AT TIME ZONE 'UTC'
    GROUP BY t.provider, t."tenantId", t."userId", t."gameCode", t."roundRef"
    HAVING COUNT(*) FILTER (WHERE t.type = 'BET') > 0
    ORDER BY MIN(t."createdAt") FILTER (WHERE t.type = 'BET') ASC
    LIMIT ${SCAN_CAP}`;
}

/**
 * 这批候选局涉及的租户里,已经发出过的**整局结算事件**——**按 provider+roundRef 判,
 * 不按 txRef**(见 `lossAccrualSpec.ts` 文件头⚠️)。返回集合按 `tenantId|provider|roundRef`
 * (`roundRef` 是事件里的复合键形态)键出,调用方按同样的键去查有没有命中。
 */
async function settledRoundKeys(rows: readonly CandidateRow[]): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  const tenantIds = [...new Set(rows.map((r) => r.tenantId))];
  const events = await prisma.analyticsEvent.findMany({
    where: { tenantId: { in: tenantIds }, type: 'round.settled' },
    select: { tenantId: true, payload: true },
  });
  const set = new Set<string>();
  for (const e of events) {
    const p = e.payload as Record<string, unknown>;
    const provider = typeof p.provider === 'string' ? p.provider : null;
    const roundRef = typeof p.roundRef === 'string' ? p.roundRef : null;
    if (!provider || !roundRef) continue; // 遗留事件缺 provider——这批候选局本就在册,不会与它撞
    set.add(`${e.tenantId}|${provider}|${roundRef}`);
  }
  return set;
}

/** 局内**最后一笔**(最晚落库的)`BET` 行的 `txRef`——补发事件用(§3.3:补计的 `txRef`
 *  取该局最后一笔 BET 的 txRef)。`txRefs`/`types` 两个数组按 `createdAt` 升序平行排列。 */
function lastBetTxRefOf(row: CandidateRow): string {
  for (let i = row.txRefs.length - 1; i >= 0; i--) {
    if (row.types[i] === 'BET') return row.txRefs[i];
  }
  return row.txRefs[row.txRefs.length - 1]; // 理论上不会走到(HAVING 已保证至少一笔 BET)
}

export interface LossAccrualSummary {
  /** 首轮跑水位钉定,本轮不出候选。 */
  bootstrapped: boolean;
  accrued: number;
  /** 还没到期(条件⑤未满足)——常态,每轮都会有,不是异常。 */
  skippedAwaiting: number;
  /** 其余判定不通过的局数,按原因分类(非 payout-only 厂牌 / 撤光 / BetNSettle / 已有下文 /
   *  作废 / 上线前到期)——给排查用,**不是**降级判据(该表里的原因都是设计内的「不该补」)。 */
  skipped: Record<string, number>;
  /** 到期超过补计容忍时长仍未补上(不论是本轮排队没排到,还是发射失败)——正常轮次恒为 0。 */
  backlog: number;
  failed: number;
  firstError: string | null;
}

export async function runLossAccrualSweep(now = new Date()): Promise<LossAccrualSummary> {
  const since = await readSince();
  if (!since) {
    await writeSince(now);
    return { bootstrapped: true, accrued: 0, skippedAwaiting: 0, skipped: {}, backlog: 0, failed: 0, firstError: null };
  }

  const eventRoundRefOf = (provider: string, gameCode: string | null, rawRoundRef: string) =>
    eventRoundRef(provider, gameExtOf(provider, gameCode ?? ''), rawRoundRef);

  const rows = await candidateRoundsSince(since);
  const settled = await settledRoundKeys(rows);

  // 每个供应商各自的悬单判定小时数——平台级、不按租户覆盖(`pendingRoundHours` 同源)。
  const pendingHoursByProvider = new Map<string, number>();
  for (const provider of new Set(rows.map((r) => r.provider))) {
    pendingHoursByProvider.set(provider, (await providerLimitsFor(null, provider)).pendingRoundHours);
  }

  const summary: LossAccrualSummary = {
    bootstrapped: false, accrued: 0, skippedAwaiting: 0, skipped: {}, backlog: 0, failed: 0, firstError: null,
  };
  let processed = 0;

  for (const row of rows) {
    const vendorCode = vendorSegmentOfPlatformCode(row.gameCode);
    // 两条都问 `pendingRoundsSpec`(T08 · D-286):「有没有下文」与悬单 / 注单 / 抽屉 / AI 客服同一个判据,
    // 「是不是 BetNSettle 局」与那个判据里认 BetNSettle 的那一半是同一个函数 —— 不再各自 import 一遍。
    // BetNSettle 局因此两条都命中;判定层先判它(原因桶 `bet-n-settle`),结论与改前相同。
    const hasClosingRow = roundHasClosing(row.types.map((type, i) => ({ type, txRef: row.txRefs[i] })));
    const isBetNSettle = row.txRefs.some((txRef) => settlesOwnRound({ txRef }));
    const isVoided = row.txRefs.some(isVoidTxRef);
    const hasSettledEvent = settled.has(`${row.tenantId}|${row.provider}|${eventRoundRefOf(row.provider, row.gameCode, row.roundRef)}`);
    const netBetCents = row.netBetCents > 0n ? row.netBetCents : 0n;

    const candidate: LossAccrualCandidate = {
      provider: row.provider, vendorCode, netBetCents, hasClosingRow, hasSettledEvent,
      isBetNSettle, isVoided, roundSettleTime: row.roundSettleTime, firstBetAt: row.firstBetAt,
    };
    const ctx: LossAccrualContext = {
      now, pendingRoundHours: pendingHoursByProvider.get(row.provider) ?? 24, since,
    };
    const verdict = lossAccrualVerdict(candidate, ctx);

    if (!verdict.accrue) {
      if (verdict.reason === 'not-yet-due') summary.skippedAwaiting += 1;
      else summary.skipped[verdict.reason!] = (summary.skipped[verdict.reason!] ?? 0) + 1;
      continue;
    }

    // 到期但本轮已经排到 500 条上限——留给下一轮;超过容忍时长仍排不上号才算积压。
    if (processed >= BATCH_CAP) {
      if (isLossAccrualBacklog(verdict.dueAt, now)) summary.backlog += 1;
      continue;
    }

    try {
      await emitProviderRoundSettled(prisma, {
        provider: row.provider, tenantId: row.tenantId, userId: row.userId,
        gameCode: row.gameCode ?? '', rawRoundRef: row.roundRef, txRef: lastBetTxRefOf(row),
        source: 'lossAccrual', occurredAt: verdict.dueAt,
      });
      summary.accrued += 1;
      processed += 1;
    } catch (e) {
      summary.failed += 1;
      summary.firstError ??= e instanceof Error ? e.message : String(e);
      // 发射失败 = 这一局这一轮没补上,事件没写出去、候选下一轮还在——同样是积压信号。
      if (isLossAccrualBacklog(verdict.dueAt, now)) summary.backlog += 1;
      console.error('[lossAccrual] 补计事件发射失败', row.provider, row.tenantId, row.roundRef, e);
    }
  }

  return summary;
}
