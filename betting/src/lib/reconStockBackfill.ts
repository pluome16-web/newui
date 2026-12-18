import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { findOrBuildSweepException } from './sweepVerify';
import { openOrRecur } from './reconExceptions';
import { reconExceptionKind } from './reconExceptionSpec';
import {
  suspenseDedupeKey, SGPAY_AMOUNT_DIFF_DEDUPE_PREFIX, SGPAY_OURS_MISSING_DEDUPE_PREFIX,
} from './reconStockBackfillSpec';
import { openFiatMismatchExceptions } from './fiatMismatch';

/**
 * T36「三类存量差错进差错单,由巡检自动补建」· 服务层(战役「对账优化」,`server-only`)。
 *
 * 三类存量事实此前不在差错台上(任务卡第 1 节):
 * · 历史结算行(`SettlementLine.outcome IS NULL AND matched=false`,「导入即入账」时期);
 * · SGPay 单(`DepositOrder.reconStatus='MISMATCH'`)。**T10b 起入账当场就建单**(`fiatMismatch.raiseFiatMismatch`),
 *   这里降为兜底:当场建单失败 / 进程在入账提交后崩了 / T10b 之前的存量单。建单调的是同一个内核
 *   `fiatMismatch.openFiatMismatchExceptions`(键、维度、细类、差额只有一份);
 * · 归集验真失败(`SweepRecord.status='MISMATCH' AND acknowledgedAt IS NULL`,T35 之前的存量行)。
 *
 * D-481(指挥官代定,PO 可推翻):**不写一次性脚本,挂在现有「对账差错台升级与告警」巡检
 * (每 10 分钟,`reconExceptionEscalate.ts`)里自动补建**——SGPay 那一类在 T10 之前会持续
 * 新增,一次性脚本跑完第二天就又不全;巡检自动补建没有「人必须记得去跑一次」的步骤,
 * 也就没有漏跑静默失效的形态。入口 {@link backfillStockExceptions} 不传 `tenantId` = 全库
 * (巡检调用);传了 = 只处理该租户(E2E 用,避免共享库 `betting_test` 上处理到别的会话
 * 夹具里的单子)。
 *
 * **D-482(指挥官退回重做,2026-09-26):候选查询直接排除「已有单」的行,不用跨轮持久
 * 游标**——最初(T36 第一版)按 id 单调推进的持久游标(`SystemState`)看起来能解决
 * 「候选超过单轮上限就永远补不完」,但有一个更致命的漏洞:`DepositOrder.id` /
 * `SweepRecord.id` 是**建单时**定的,而 `reconStatus='MISMATCH'` / `status='MISMATCH'`
 * 是**之后**才写上的(SGPay 在入账时、归集在验真时)。按 id 单调推进的游标一旦越过某个
 * id,那个 id 对应的行**即使之后才变成 MISMATCH**,也永远不会再被扫到——生产上 SGPay
 * 单从建单到入账隔几分钟是常态,这不是小概率事件,而巡检是全库跑、游标按全库 id 推进,
 * 只要别的租户有单子被扫过去就会触发。
 *
 * 现在的做法与 T37 的 `selfHealOpenExceptions` 同一手法:**候选查询本身**排除「已经建过
 * 单」的行(三类各自的写法见下面三个函数),候选集随着补建**自然缩小**——这与 T37 靠
 * `status` 离开候选范围是同一原理,不必再持久化游标。`cursor` 只活在**这一次调用**里,
 * 每次调用重新从 `undefined` 开始翻页。**失败的那一行不做任何特殊处理**:它没建成单,
 * 所以它的 dedupeKey 仍然不存在,下一轮(甚至本轮内的下一页,只要游标还没翻过去)查询会
 * 自然把它再选出来——不需要「冻结游标」这类补丁。
 *
 * Prisma 的关系查询表达不出「跨表按拼接出来的 dedupeKey 判断存在」,三类候选查询都用
 * `$queryRaw`(`NOT EXISTS` 子查询判「这行有没有对应的差错单」),SGPay 那一类同一条语句
 * 里再叠一层「还差哪一类」的粗筛(精确的 0/1/2 张判断留给纯层 `sgpayBackfillPlan`,SQL
 * 只需要「至少还缺一张」这个粗粒度条件,宁可多选中几行、由纯层判 0 张,不在 SQL 里
 * 重新实现金额比较)。裸 SQL 登记见 `scripts/rawSqlTenantScopes.mjs`(`scheduled-sweep`
 * 档,与 `ledgerAudit.ts` 系列同源:巡检全库跑,但建出来的每一张差错单都带着**它自己
 * 源行的** `tenantId`,不是调用方传入的 `opts.tenantId`,不会有一个租户看到另一个租户
 * 的单)。
 *
 * **已有单(任何状态,含已关闭、已自愈)就跳过,不调 `openOrRecur`**(任务卡第 2 节明文):
 * 候选查询的 `NOT EXISTS` 判的是 `(tenantId, dedupeKey)` 这个真实存在的复合唯一键——
 * 唯一约束保证同一个 key 在任何状态下只会有一行,`NOT EXISTS` 天然就是「不管什么状态,
 * 只要有一行就排除」,不必在应用层再判一次状态。归集(D03)那一类直接复用 T35 现成的
 * `findOrBuildSweepException`——它内部就是同一种「先查有没有,有就直接返回,不调
 * `openOrRecur`」写法,不必再自己判一遍。
 *
 * **建单失败**:单行失败只记失败数与日志,不中断其余行(任务卡第 2 节明文)。失败的那
 * 一行因为没建成、dedupeKey 仍不存在,天然会在下一轮巡检里重新出现在候选查询结果里,
 * 不需要任何额外机制保证重试;同一轮内游标照常翻页,不会卡在失败行上。
 *
 * **红线**:补建只写差错单,绝不 `postJournal`(ADR-20,`.claude/rules/money-and-ledger.md`
 * 「对账体系不写分录」)——本文件与它在 `src/lib/` 内的 import 闭包同样不许到达记账执行层
 * (`test/reconExceptionImportGuard.test.ts` 的扫描面已把 `reconStockBackfill*.ts` 显式加进去)。
 */

const DEFAULT_PAGE_SIZE = 500;
const MAX_PAGES = 20;

interface BackfillOpts { tenantId?: string; pageSize: number; maxPages: number }

export interface BackfillCategoryResult {
  created: number;
  skipped: number;
  failed: number;
  /** 本类撞到分页硬上限(候选还没扫完这一轮),下一轮巡检从头再扫——候选集已经缩小
   *  (已建成的不会再被选出来),所以「下一轮」总能继续往前推进,不需要持久游标。 */
  truncated: boolean;
  /**
   * SGPay 专用(D-482 新增):候选查询是「至少还缺一张」的粗筛,命中但纯层判定 0 张
   * 应建的行数——典型形状是「有二次到账痕迹、但当前实付恰好等于下单金额」(只需要建
   * `ours_missing`,`amount_diff` 那一格永远不会满足),这类行的 `amount_diff` 那一侧
   * 会一直满足粗筛的「缺一张」条件、每轮都进候选,但纯层每次都判 0 张,不会真的建重。
   * 计数只用来在回报里让这类"看似一直在候选里"的行可见、可解释,不代表异常。
   */
  phantomRescans?: number;
}

export interface StockBackfillSummary {
  /** D08 挂账(历史结算行,导入即入账时期)。 */
  suspense: BackfillCategoryResult;
  /** D05 金额不符(SGPay 实付 ≠ 下单)。 */
  sgpayAmountDiff: BackfillCategoryResult;
  /** D05 对方有我方无(SGPay 二次到账)。 */
  sgpayOursMissing: BackfillCategoryResult;
  /** D03 归集验真 MISMATCH(T35 之前的存量行)。 */
  sweep: BackfillCategoryResult;
}

function emptyCategory(): BackfillCategoryResult {
  return { created: 0, skipped: 0, failed: 0, truncated: false };
}

function emptySummary(): StockBackfillSummary {
  return {
    suspense: emptyCategory(), sgpayAmountDiff: emptyCategory(),
    sgpayOursMissing: emptyCategory(), sweep: emptyCategory(),
  };
}

// ── ① 历史结算行 → D08 挂账 ──────────────────────────────────────────────────

interface SuspenseRow { id: string; tenantId: string; batchId: string; reference: string | null; amount: string; currency: string }

async function backfillSuspense(
  result: BackfillCategoryResult, opts: BackfillOpts,
): Promise<void> {
  let cursor: string | undefined;
  let page = 0;
  while (true) {
    page++;
    // 候选:outcome/matched 圈定「导入即入账时期遗留」→ D-462 反查排除已被旧机制认领的行
    // (`DepositOrder.settlementLineId` 指向它)→ 排除已经建过 D08 单的行(任何状态)。
    const lines = await prisma.$queryRaw<SuspenseRow[]>(Prisma.sql`
      SELECT sl.id, sl."tenantId", sl."batchId", sl.reference, sl.amount, sl.currency
      FROM "SettlementLine" sl
      WHERE sl.outcome IS NULL AND sl.matched = false
        ${opts.tenantId ? Prisma.sql`AND sl."tenantId" = ${opts.tenantId}` : Prisma.empty}
        ${cursor ? Prisma.sql`AND sl.id > ${cursor}` : Prisma.empty}
        AND NOT EXISTS (
          SELECT 1 FROM "DepositOrder" d
          WHERE d."settlementLineId" = sl.id AND d."tenantId" = sl."tenantId"
        )
        AND NOT EXISTS (
          SELECT 1 FROM "ReconException" re
          WHERE re."tenantId" = sl."tenantId" AND re."dedupeKey" = ${'D08:suspense:line:'} || sl.id
        )
      ORDER BY sl.id ASC
      LIMIT ${opts.pageSize}
    `);
    if (lines.length === 0) break;

    const batchIds = [...new Set(lines.map((l) => l.batchId))];
    const batches = await prisma.settlementBatch.findMany({
      where: { id: { in: batchIds }, ...(opts.tenantId ? { tenantId: opts.tenantId } : {}) },
      select: { id: true, channel: true, source: true },
    });
    const batchById = new Map(batches.map((b) => [b.id, b]));

    for (const line of lines) {
      const dedupeKey = suspenseDedupeKey(line.id);
      try {
        const batch = batchById.get(line.batchId);
        await openOrRecur({
          tenantId: line.tenantId, source: 'SYSTEM', dimension: 'D08', kind: reconExceptionKind('suspense'), dedupeKey,
          oursSnapshot: null,
          theirsSnapshot: {
            batchId: line.batchId, channel: batch?.channel ?? null, source: batch?.source ?? null,
            lines: [{ reference: line.reference, lineId: line.id, amount: line.amount, currency: line.currency }],
          },
          diffMinor: null, diffUsdCents: null, diffUnit: null,
          settlementLineId: line.id, orderId: null,
          actor: null, actorLabel: '系统 · 存量补建',
        });
        result.created++;
      } catch (e) {
        result.failed++;
        console.error(`[recon-stock-backfill] 流水行建单失败,行 ${line.id}(下一轮巡检会重试):`, e instanceof Error ? e.message : e);
      }
    }

    cursor = lines[lines.length - 1].id;
    if (lines.length < opts.pageSize) break;
    if (page >= opts.maxPages) {
      result.truncated = true;
      console.warn(`[recon-stock-backfill] 流水行补建撞到分页硬上限(${opts.maxPages} 页 × ${opts.pageSize}/页),下一轮巡检从候选队首继续(候选集已缩小)`);
      break;
    }
  }
}

// ── ② SGPay MISMATCH 单 → D05 金额不符 / 对方有我方无 ──────────────────────────

interface SgpayRow { id: string; tenantId: string; requestedAmount: string; requestedCurrency: string; channel: string; metadata: unknown }

async function backfillSgpay(
  amountDiff: BackfillCategoryResult, oursMissing: BackfillCategoryResult, opts: BackfillOpts,
): Promise<void> {
  let cursor: string | undefined;
  let page = 0;
  while (true) {
    page++;
    // 候选是「至少还缺一张」的粗筛(精确 0/1/2 张判断留给纯层 `sgpayBackfillPlan`):
    // 缺 amount_diff 单,或者(有二次到账痕迹 且 缺 ours_missing 单)。
    // 文件头「phantomRescans」注释解释了这条粗筛为什么会让极少数行每轮都重新进候选。
    const orders = await prisma.$queryRaw<SgpayRow[]>(Prisma.sql`
      SELECT o.id, o."tenantId", o."requestedAmount", o."requestedCurrency", o.channel, o.metadata
      FROM "DepositOrder" o
      WHERE o.method = 'FIAT' AND o.channel = 'sgpay' AND o."reconStatus" = 'MISMATCH'
        ${opts.tenantId ? Prisma.sql`AND o."tenantId" = ${opts.tenantId}` : Prisma.empty}
        ${cursor ? Prisma.sql`AND o.id > ${cursor}` : Prisma.empty}
        AND (
          NOT EXISTS (
            SELECT 1 FROM "ReconException" re
            WHERE re."tenantId" = o."tenantId" AND re."dedupeKey" = ${SGPAY_AMOUNT_DIFF_DEDUPE_PREFIX} || o.id
          )
          OR (
            jsonb_typeof(o.metadata->'sgpayDuplicates') = 'array'
            AND jsonb_array_length(o.metadata->'sgpayDuplicates') > 0
            AND NOT EXISTS (
              SELECT 1 FROM "ReconException" re
              WHERE re."tenantId" = o."tenantId" AND re."dedupeKey" = ${SGPAY_OURS_MISSING_DEDUPE_PREFIX} || o.id
            )
          )
        )
      ORDER BY o.id ASC
      LIMIT ${opts.pageSize}
    `);
    if (orders.length === 0) break;

    for (const order of orders) {
      // 建单走唯一出口的内核(T10b):与入账当场建单**同一个函数** —— 键、维度、细类、差额、快照只有一份。
      const items = await openFiatMismatchExceptions({
        id: order.id, tenantId: order.tenantId, requestedAmount: order.requestedAmount,
        requestedCurrency: order.requestedCurrency, channel: order.channel, metadata: order.metadata,
      }, '系统 · 存量补建');
      if (items.length === 0) {
        // 粗筛选中了、纯层判 0 张——典型是「实付 = 下单,只是有二次到账痕迹」那类,
        // 见文件头 `phantomRescans` 注释。不算失败,单独计数。
        amountDiff.phantomRescans = (amountDiff.phantomRescans ?? 0) + 1;
        continue;
      }
      for (const item of items) {
        const bucket = item.kind === 'amount_diff' ? amountDiff : oursMissing;
        if (item.outcome === 'created') bucket.created++;
        else if (item.outcome === 'skipped') bucket.skipped++;
        else {
          bucket.failed++;
          console.error(`[recon-stock-backfill] SGPay 单建 ${item.kind} 失败,订单 ${order.id}(下一轮巡检会重试):`, item.error);
        }
      }
    }

    cursor = orders[orders.length - 1].id;
    if (orders.length < opts.pageSize) break;
    if (page >= opts.maxPages) {
      amountDiff.truncated = true; oursMissing.truncated = true;
      console.warn(`[recon-stock-backfill] SGPay 补建撞到分页硬上限(${opts.maxPages} 页 × ${opts.pageSize}/页),下一轮巡检从候选队首继续(候选集已缩小)`);
      break;
    }
  }
}

// ── ③ 归集验真 MISMATCH 存量行 → D03(直接复用 T35 现成的 findOrBuildSweepException)──

interface SweepRow {
  id: string; tenantId: string; fromAddress: string; toAddress: string;
  tokenContract: string; baseUnits: bigint; txHash: string; verifyNote: string | null;
}

async function backfillSweep(
  result: BackfillCategoryResult, opts: BackfillOpts,
): Promise<void> {
  let cursor: string | undefined;
  let page = 0;
  while (true) {
    page++;
    const rows = await prisma.$queryRaw<SweepRow[]>(Prisma.sql`
      SELECT r.id, r."tenantId", r."fromAddress", r."toAddress", r."tokenContract", r."baseUnits", r."txHash", r."verifyNote"
      FROM "SweepRecord" r
      WHERE r.status = 'MISMATCH' AND r."acknowledgedAt" IS NULL
        ${opts.tenantId ? Prisma.sql`AND r."tenantId" = ${opts.tenantId}` : Prisma.empty}
        ${cursor ? Prisma.sql`AND r.id > ${cursor}` : Prisma.empty}
        AND NOT EXISTS (
          SELECT 1 FROM "ReconException" re
          WHERE re."tenantId" = r."tenantId" AND re."sweepId" = r.id AND re."dimension" = 'D03'
        )
      ORDER BY r.id ASC
      LIMIT ${opts.pageSize}
    `);
    if (rows.length === 0) break;

    for (const row of rows) {
      try {
        // 候选查询已经排除了「已有 D03 单」的行,这里不必再查一遍——
        // `findOrBuildSweepException` 自己也会先查一次(T35 既有实现,不改），
        // 双重保险不算错,只是这里不需要额外区分 created/skipped。
        await findOrBuildSweepException(row.tenantId, row);
        result.created++;
      } catch (e) {
        result.failed++;
        console.error(`[recon-stock-backfill] 归集行建单失败,行 ${row.id}(下一轮巡检会重试):`, e instanceof Error ? e.message : e);
      }
    }

    cursor = rows[rows.length - 1].id;
    if (rows.length < opts.pageSize) break;
    if (page >= opts.maxPages) {
      result.truncated = true;
      console.warn(`[recon-stock-backfill] 归集补建撞到分页硬上限(${opts.maxPages} 页 × ${opts.pageSize}/页),下一轮巡检从候选队首继续(候选集已缩小)`);
      break;
    }
  }
}

// ── 入口 ──────────────────────────────────────────────────────────────────────

/**
 * 三类存量差错补建。不传 `tenantId` = 全库(巡检调用,`reconExceptionEscalate.ts` 每 10 分钟
 * 一轮);传了 = 只处理该租户(E2E 用)。`now` 保留给调用方与 `runReconExceptionEscalationSweep`
 * 同一签名习惯(与 `selfHealOpenExceptions` 同形),本函数内部不需要它算任何东西——
 * 三类候选条件都不依赖「此刻是什么时候」。`pageSize`/`maxPages` 均可注入(默认 500/20,
 * 与 `selfHealOpenExceptions` 同一对默认值),E2E 用小值构造「一轮撞上限、下一轮接着补」
 * 而不用真的造出成千上万行——候选集会随补建自然缩小(见文件头说明),不需要跨轮持久
 * 游标就能保证「下一轮」总能继续往前推进。
 */
export async function backfillStockExceptions(
  p: { now: Date; tenantId?: string; pageSize?: number; maxPages?: number },
): Promise<StockBackfillSummary> {
  const summary = emptySummary();
  const opts: BackfillOpts = { tenantId: p.tenantId, pageSize: p.pageSize ?? DEFAULT_PAGE_SIZE, maxPages: p.maxPages ?? MAX_PAGES };
  await backfillSuspense(summary.suspense, opts);
  await backfillSgpay(summary.sgpayAmountDiff, summary.sgpayOursMissing, opts);
  await backfillSweep(summary.sweep, opts);
  return summary;
}
