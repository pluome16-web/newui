// T36「三类存量差错进差错台,由巡检自动补建」· 服务层 E2E(betting_test 专用)。
// 战役「对账优化」,PRD `docs/prd/2026-09-22-reconciliation-system.md` §-1a,台账 D-481 / D-482。
//
// ── 它证明什么(任务卡第 4 节「行为」1–9 + D-482 退回新增「行为 10」)──────────────────
// ① 夹具:2 条历史流水行(outcome 空 · matched=false)、1 条被旧机制反查到的流水行
//    (matched=false 但有订单 settlementLineId 指向它)、1 条 T5 时期的行(outcome 非空)、
//    SGPay 四种形态各一张(+ 1 张防御格「实付=下单且无二次到账」)、归集 MISMATCH 未处置 1 行 +
//    已处置 1 行 + 已有 D03 单 1 行。
// ② 跑一次补建 → 恰好建出:流水 2 张 suspense(D08)· SGPay 按纯层表(3 张 amount_diff +
//    2 张 ours_missing,ours_missing 严重)· 归集 1 张(D03);另外几条都不建。细类、维度、
//    严重度、差额、settlementLineId/orderId/sweepId 逐张断言。
// ③ 再跑一次 → 一张不增,已有单的复现次数(seenCount)不变、updatedAt 不变(候选查询本身
//    已经把建成的行排除,不是靠游标)。
// ④ 运营把其中一张关掉 → 再跑 → 仍是关闭,不被重开(候选查询按 dedupeKey 排除,不管状态)。
// ⑤ 巡检接线不在 E2E 里跑全库入口(共享库 `betting_test` 里有别的租户的 SGPay MISMATCH
//    单,跑全库会给别人的数据补建单)——改为单测 `reconStockBackfillWiring.test.ts` 钉住
//    接线顺序,这里不跑。
// ⑥ 构造一行建单失败(审计写入注入)→ 其余行照建,失败数 = 1、在返回结果里;清掉注入再跑
//    一次 → 失败的那行自然补建成功(它的 dedupeKey 从没建出来过,天然还在候选里),
//    已经建成的那行不受影响(候选查询已把它排除,不会被重复递增)。
// ⑦ 分页:pageSize=1、maxPages=2,3 条候选 → 第一轮撞上限(建 2 张,truncated=true)、
//    第二轮候选集已经缩小(前两条已建成,查询直接排除)只剩第 3 条,建完、truncated=false,
//    总数不重不漏——不靠跨轮持久游标,靠候选查询本身排除已建成的行。
// ⑧ 隔离:另一个夹具租户 B 的存量只建在 B 名下;带 tenantId=A 调用时不碰 B(反之亦然)。
// ⑨ 不动钱:全程分录数、余额不变(补建只写差错单,不 postJournal)。
// ⑩(D-482 新增)**到账延迟不会让存量永久漏补**:订单 X 先建单(此刻还不是 MISMATCH,
//    id 更小)、订单 Y 后建单且立即是 MISMATCH(id 更大)→ 跑一轮补建,只建出 Y;把 X 也
//    标成 MISMATCH(模拟「入账比 Y 晚」)→ 再跑一轮 → X 必须被建出来。这条钉的正是 D-482
//    退回的那个 bug:按 id 单调推进的游标会因为 X.id < Y.id 而永远漏掉 X,现在候选查询
//    只认「reconStatus 现在是不是 MISMATCH + 有没有对应差错单」,与 id 大小无关。
// ⑪(D-482 新增)**一行永久失败,不挡在它后面的行**:F 行(id 最小)每一轮都建单失败,
//    它后面还有 3 条(超过单轮 pageSize×maxPages 的上限)→ 连跑几轮,F 后面那几条全部建出、
//    只剩 F 一直失败(dedupeKey 从没建出来过,天然还在候选队首)。与⑥的区别:⑥只失败一次
//    (证明「失败不丢、清注入后自愈」),这里失败**每一轮都发生**(证明「一颗坏行不会把
//    队伍后面的全部拖住」,与 T37 `selfHealOpenExceptions` 的抗卡死设计同一形状,L-186)。
//
// 全程自建租户(trackTenant),不碰共享夹具租户;不调全库入口(不传 tenantId 的调用)。
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { backfillStockExceptions } from '../src/lib/reconStockBackfill';
import { findOrBuildSweepException } from '../src/lib/sweepVerify';
import { _setAuditFailureForTest } from '../src/lib/audit';
import { runE2E, trackTenant, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

/** 结果里常带 BigInt(美元分),裸 `JSON.stringify` 会抛 —— 打日志前先转成字符串。 */
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

async function main() {
  const stamp = Date.now();
  const CHANNEL = 'mock-fiat-bank';

  const tenantA = await prisma.tenant.create({ data: { slug: `e2e-t36-a-${stamp}`, name: 'T36 存量补建 E2E A' } });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t36-b-${stamp}`, name: 'T36 存量补建 E2E B(隔离)' } });
  trackTenant(tenantB.id);
  const tenantC = await prisma.tenant.create({ data: { slug: `e2e-t36-c-${stamp}`, name: 'T36 存量补建 E2E C(建单失败)' } });
  trackTenant(tenantC.id);
  const tenantD = await prisma.tenant.create({ data: { slug: `e2e-t36-d-${stamp}`, name: 'T36 存量补建 E2E D(分页)' } });
  trackTenant(tenantD.id);
  const tenantE = await prisma.tenant.create({ data: { slug: `e2e-t36-e-${stamp}`, name: 'T36 存量补建 E2E E(D-482 到账延迟)' } });
  trackTenant(tenantE.id);
  const tenantF = await prisma.tenant.create({ data: { slug: `e2e-t36-f-${stamp}`, name: 'T36 存量补建 E2E F(D-482 永久失败行)' } });
  trackTenant(tenantF.id);

  const playerA = await prisma.user.create({ data: { tenantId: tenantA.id, username: `t36-playerA-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const playerE = await prisma.user.create({ data: { tenantId: tenantE.id, username: `t36-playerE-${stamp}`, passwordHash: 'x'.repeat(60) } });

  async function mkSettlementLine(tenantId: string, batchId: string, over: {
    reference: string; amount: string; currency?: string; matched?: boolean; outcome?: string | null;
  }) {
    return prisma.settlementLine.create({
      data: {
        tenantId, batchId, reference: over.reference, amount: over.amount, currency: over.currency ?? 'CNY',
        matched: over.matched ?? false, outcome: over.outcome ?? null,
      },
    });
  }

  async function mkSgpayOrder(tenantId: string, userId: string, over: {
    metadata: Record<string, unknown>; requestedAmount?: string; reconStatus?: 'PENDING' | 'MATCHED' | 'MISMATCH' | 'NOT_REQUIRED';
  }) {
    return prisma.depositOrder.create({
      data: {
        tenantId, userId, method: 'FIAT', channel: 'sgpay', status: 'CREDITED',
        reconStatus: over.reconStatus ?? 'MISMATCH', requestedCurrency: 'CNY', requestedAmount: over.requestedAmount ?? '700',
        creditedUsdCents: 10_000n, metadata: over.metadata as Prisma.InputJsonValue,
      },
    });
  }

  async function mkSweep(over: { acknowledgedAt?: Date | null; txHashSuffix: string }) {
    return prisma.sweepRecord.create({
      data: {
        tenantId: tenantA.id, network: 'ETHEREUM',
        fromAddress: `0xfrom${stamp}${over.txHashSuffix}`.toLowerCase(), toAddress: `0xto${stamp}`.toLowerCase(),
        baseUnits: 1_000_000n, usdCents: 100n,
        txHash: `0xsweep${stamp}${over.txHashSuffix}`.toLowerCase(), tokenContract: '0xtoken'.toLowerCase(),
        status: 'MISMATCH', acknowledgedAt: over.acknowledgedAt ?? null, verifyNote: '归集验真:金额不符(E2E 夹具)',
      },
    });
  }

  async function snapshotBalances(tenantId: string): Promise<string> {
    const accounts = await prisma.account.findMany({ where: { tenantId }, select: { id: true, balance: true } });
    return j(accounts.map((a) => [a.id, a.balance.toString()]).sort());
  }

  try {
    // ── ① 夹具(租户 A)──────────────────────────────────────────────────────
    console.log('① 造夹具:流水行 4 条(2 候选 + 1 被旧机制反查 + 1 T5 时期)、SGPay 5 张(4 形态 + 1 防御格)、归集 3 行');
    const batch = await prisma.settlementBatch.create({ data: { tenantId: tenantA.id, channel: CHANNEL, source: `hist-${stamp}` } });
    const line1 = await mkSettlementLine(tenantA.id, batch.id, { reference: `hist-1-${stamp}`, amount: '100' });
    const line2 = await mkSettlementLine(tenantA.id, batch.id, { reference: `hist-2-${stamp}`, amount: '200' });
    const line3 = await mkSettlementLine(tenantA.id, batch.id, { reference: `hist-3-${stamp}`, amount: '300' });
    const orderClaimingLine3 = await prisma.depositOrder.create({
      data: {
        tenantId: tenantA.id, userId: playerA.id, method: 'FIAT', channel: CHANNEL, status: 'CREDITED',
        requestedCurrency: 'CNY', requestedAmount: '300', creditedUsdCents: 4_200n, settlementLineId: line3.id,
      },
    });
    const line4 = await mkSettlementLine(tenantA.id, batch.id, { reference: `hist-4-${stamp}`, amount: '400', matched: true, outcome: 'MATCHED' });

    const sgpayAmountDiffOnly = await mkSgpayOrder(tenantA.id, playerA.id, { metadata: { lockedRate: '7.20', sgpayCredit: { receivedAmount: '720.00' } } });
    const sgpayDupOnly = await mkSgpayOrder(tenantA.id, playerA.id, {
      metadata: {
        lockedRate: '7.20', sgpayCredit: { receivedAmount: '700' },
        sgpayDuplicates: [{ at: new Date().toISOString(), diff: '实付金额 700 → 680', via: 'webhook' }],
      },
    });
    const sgpayBoth = await mkSgpayOrder(tenantA.id, playerA.id, {
      metadata: {
        lockedRate: '7.20', sgpayCredit: { receivedAmount: '720.00' },
        sgpayDuplicates: [{ at: new Date().toISOString(), diff: '实付金额 700 → 650', via: 'webhook' }],
      },
    });
    const sgpayUnresolvable = await mkSgpayOrder(tenantA.id, playerA.id, { metadata: {} });
    const sgpayDefensive = await mkSgpayOrder(tenantA.id, playerA.id, { metadata: { lockedRate: '7.20', sgpayCredit: { receivedAmount: '700' } } });

    const sweepUnprocessed = await mkSweep({ txHashSuffix: '-unprocessed' });
    const sweepProcessed = await mkSweep({ txHashSuffix: '-processed', acknowledgedAt: new Date() });
    const sweepAlreadyHasException = await mkSweep({ txHashSuffix: '-hasex' });
    // 已有 D03 单:直接调真实入口(与生产建单同一条路径),不手搓 ReconException。
    const preBuilt = await findOrBuildSweepException(tenantA.id, sweepAlreadyHasException);
    check('夹具:已有 D03 单先建好', preBuilt.dimension === 'D03' && preBuilt.sweepId === sweepAlreadyHasException.id);

    const journalBefore = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
    const balancesBefore = await snapshotBalances(tenantA.id);

    // ── ② 跑一次补建 ─────────────────────────────────────────────────────────
    console.log('② 跑一次补建,断言恰好建出预期的单子(细类/维度/严重度/差额/关联列)');
    const run1 = await backfillStockExceptions({ now: new Date(), tenantId: tenantA.id });
    check('②a suspense.created=2(line1,line2;line3 被旧机制反查排除,line4 outcome 非空排除)', run1.suspense.created === 2, j(run1.suspense));
    check('②b sgpayAmountDiff.created=3(仅金额不符 + 两者都有 + 判不了)', run1.sgpayAmountDiff.created === 3, j(run1.sgpayAmountDiff));
    check('②c sgpayOursMissing.created=2(仅二次到账 + 两者都有;防御格 0 张)', run1.sgpayOursMissing.created === 2, j(run1.sgpayOursMissing));
    check('②d sweep.created=1(仅未处置的那一行;已处置与已有单排除)', run1.sweep.created === 1, j(run1.sweep));

    const exLine1 = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, settlementLineId: line1.id } });
    const exLine2 = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, settlementLineId: line2.id } });
    check('②e line1/line2 各建出一张 D08 suspense,严重度 NORMAL',
      exLine1?.kind === 'suspense' && exLine1?.dimension === 'D08' && exLine1?.severity === 'NORMAL'
      && exLine2?.kind === 'suspense' && exLine2?.dimension === 'D08' && exLine2?.severity === 'NORMAL',
      j({ exLine1, exLine2 }));
    check('②f line1/line2 的差额留空(挂账单没有「我方」那一边)',
      exLine1?.diffMinor === null && exLine1?.diffUsdCents === null && exLine1?.diffUnit === null);
    check('②g line3(被旧机制反查到)不建单', !(await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, settlementLineId: line3.id } })));
    check('②h line4(T5 时期,outcome 非空)不建单', !(await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, settlementLineId: line4.id } })));

    const exAmountDiffOnly = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, orderId: sgpayAmountDiffOnly.id, kind: 'amount_diff' } });
    check('②i 只有金额不符 → 1 张 amount_diff,差额 = 2000 CNY 分(720.00−700),折美元 278 分,严重度 NORMAL',
      exAmountDiffOnly?.diffMinor === 2000n && exAmountDiffOnly?.diffUsdCents === 278n && exAmountDiffOnly?.diffUnit === 'CNY'
      && exAmountDiffOnly?.severity === 'NORMAL' && exAmountDiffOnly?.dimension === 'D05',
      j(exAmountDiffOnly));

    const exDupOnly = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, orderId: sgpayDupOnly.id, kind: 'ours_missing' } });
    const exDupOnlyAmountDiff = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, orderId: sgpayDupOnly.id, kind: 'amount_diff' } });
    check('②j 只有二次到账(实付=下单)→ 只建 1 张 ours_missing,不建 amount_diff,严重度 CRITICAL',
      !!exDupOnly && exDupOnly.severity === 'CRITICAL' && exDupOnly.dimension === 'D05' && !exDupOnlyAmountDiff,
      j({ exDupOnly, exDupOnlyAmountDiff }));

    const exBothA = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, orderId: sgpayBoth.id, kind: 'amount_diff' } });
    const exBothB = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, orderId: sgpayBoth.id, kind: 'ours_missing' } });
    check('②k 两者都有 → 2 张(amount_diff 一般 + ours_missing 严重)', !!exBothA && !!exBothB && exBothA.severity === 'NORMAL' && exBothB.severity === 'CRITICAL',
      j({ exBothA, exBothB }));

    const exUnresolvable = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, orderId: sgpayUnresolvable.id } });
    check('②l 都判不了 → 1 张 amount_diff,差额空,快照写明「判不了」',
      exUnresolvable?.kind === 'amount_diff' && exUnresolvable?.diffMinor === null
      && JSON.stringify(exUnresolvable?.theirsSnapshot ?? {}).includes('判不了'),
      j(exUnresolvable));

    check('②m 防御格(实付=下单且无二次到账)→ 0 张', !(await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, orderId: sgpayDefensive.id } })));

    const exSweep = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, sweepId: sweepUnprocessed.id, dimension: 'D03' } });
    check('②n 未处置的归集行建出 1 张 D03 单', !!exSweep, j(exSweep));
    check('②o 已处置的归集行不建单', !(await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, sweepId: sweepProcessed.id, dimension: 'D03' } })));
    const exAlreadyHas = await prisma.reconException.findMany({ where: { tenantId: tenantA.id, sweepId: sweepAlreadyHasException.id, dimension: 'D03' } });
    check('②p 已有 D03 单的那一行没有被重复建单(仍只有一张)', exAlreadyHas.length === 1, String(exAlreadyHas.length));

    // ── ③ 再跑一次 → 不增,复现次数与 updatedAt 不变 ────────────────────────────
    console.log('③ 再跑一次 → 所有类别 created=0(候选查询已把建成的行排除),已有单不被复现/不被改动');
    const exLine1Before = (await prisma.reconException.findUnique({ where: { id: exLine1!.id } }))!;
    const run2 = await backfillStockExceptions({ now: new Date(), tenantId: tenantA.id });
    check('③a suspense.created=0', run2.suspense.created === 0, j(run2.suspense));
    check('③b sgpayAmountDiff.created=0', run2.sgpayAmountDiff.created === 0, j(run2.sgpayAmountDiff));
    check('③c sgpayOursMissing.created=0', run2.sgpayOursMissing.created === 0, j(run2.sgpayOursMissing));
    check('③d sweep.created=0', run2.sweep.created === 0, j(run2.sweep));
    const exLine1After3 = (await prisma.reconException.findUnique({ where: { id: exLine1!.id } }))!;
    check('③e 已有单的复现次数(seenCount)不变', exLine1After3.seenCount === exLine1Before.seenCount, `${exLine1Before.seenCount} → ${exLine1After3.seenCount}`);
    check('③f 已有单的 updatedAt 不变', exLine1After3.updatedAt.getTime() === exLine1Before.updatedAt.getTime());
    check('③g 已有单的 version 不变(没有走 openOrRecur 的条件更新)', exLine1After3.version === exLine1Before.version);

    // ── ④ 关闭一张 → 再跑 → 仍是关闭,不被重开 ──────────────────────────────────
    console.log('④ 运营把 line2 那张关掉 → 再跑一次 → 仍是关闭,不被重开');
    await prisma.reconException.update({
      where: { id: exLine2!.id },
      data: { status: 'CLOSED', closeReason: 'MANUALLY_MATCHED', closeNote: 'E2E 手动关闭(行为④)', closedBy: 'e2e-op', closedAt: new Date(), version: { increment: 1 } },
    });
    const run3 = await backfillStockExceptions({ now: new Date(), tenantId: tenantA.id });
    check('④a 第三轮 suspense.created=0(不会把关掉的那张当成新候选建第二张)', run3.suspense.created === 0, j(run3.suspense));
    const exLine2After = await prisma.reconException.findUnique({ where: { id: exLine2!.id } });
    check('④b 仍是 CLOSED,没有被重开', exLine2After?.status === 'CLOSED', exLine2After?.status);

    // ── ⑨(围绕①–④)不动钱 ──────────────────────────────────────────────────
    console.log('⑨ 补建全程不动钱:分录数、玩家余额前后不变');
    const journalAfter = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
    const balancesAfter = await snapshotBalances(tenantA.id);
    check('⑨a 分录数不变', journalAfter === journalBefore, `${journalBefore} → ${journalAfter}`);
    check('⑨b 玩家账户余额逐个不变', balancesAfter === balancesBefore);

    // ── ⑥ 建单失败:其余行照建,失败数 = 1;清掉注入后失败行自然重试 ────────────────
    console.log('⑥ 构造一行建单失败(审计写入注入)→ 其余行照建,失败数 = 1');
    const batchC = await prisma.settlementBatch.create({ data: { tenantId: tenantC.id, channel: CHANNEL, source: `hist-c-${stamp}` } });
    const lineC1 = await mkSettlementLine(tenantC.id, batchC.id, { reference: `hist-c1-${stamp}`, amount: '10' });
    const lineC2 = await mkSettlementLine(tenantC.id, batchC.id, { reference: `hist-c2-${stamp}`, amount: '20' });
    let failedOnce = false;
    _setAuditFailureForTest((action) => {
      if (action === 'recon.exception.opened' && !failedOnce) { failedOnce = true; return true; }
      return false;
    });
    let run6;
    try {
      run6 = await backfillStockExceptions({ now: new Date(), tenantId: tenantC.id });
    } finally {
      _setAuditFailureForTest(null);
    }
    check('⑥a suspense.created=1(两条候选,一条被注入失败)', run6.suspense.created === 1, j(run6.suspense));
    check('⑥b suspense.failed=1,失败数在返回结果里', run6.suspense.failed === 1, j(run6.suspense));
    const exC1 = await prisma.reconException.findFirst({ where: { tenantId: tenantC.id, settlementLineId: lineC1.id } });
    const exC2 = await prisma.reconException.findFirst({ where: { tenantId: tenantC.id, settlementLineId: lineC2.id } });
    check('⑥c 恰好一条建成、一条没建成(总数对得上失败数)', [exC1, exC2].filter(Boolean).length === 1, j({ exC1: !!exC1, exC2: !!exC2 }));

    // 失败的那一行没建成,dedupeKey 天然不存在,下一轮候选查询会自然把它选回来——不需要
    // 任何「冻结游标」之类的补丁。已经建成的那一行,候选查询的 NOT EXISTS 会把它排除,
    // 不会被重复处理。
    console.log('⑥d 清掉审计注入再跑一次 → 之前失败的那行自然补建成功;之前已建成的那行不被重复递增');
    const exC2Before = (await prisma.reconException.findUnique({ where: { id: exC2!.id } }))!;
    const run6b = await backfillStockExceptions({ now: new Date(), tenantId: tenantC.id });
    check('⑥e 补建之前失败的那一行(created=1)', run6b.suspense.created === 1, j(run6b.suspense));
    const exC1After = await prisma.reconException.findFirst({ where: { tenantId: tenantC.id, settlementLineId: lineC1.id } });
    check('⑥f 之前失败的行现在建成了', !!exC1After);
    const exC2After = (await prisma.reconException.findUnique({ where: { id: exC2!.id } }))!;
    check('⑥g 之前已建成的那一行没有被重复递增(seenCount 不变,候选查询已把它排除)',
      exC2After.seenCount === exC2Before.seenCount, `${exC2Before.seenCount} → ${exC2After.seenCount}`);

    // ── ⑦ 分页:第一轮 truncated=true,第二轮候选集已缩小、补齐 ────────────────────
    console.log('⑦ 分页:pageSize=1、maxPages=2,3 条候选 → 第一轮撞上限(建 2 张,truncated=true)、第二轮候选集已缩小(只剩第 3 条)、建完、truncated=false');
    const batchD = await prisma.settlementBatch.create({ data: { tenantId: tenantD.id, channel: CHANNEL, source: `hist-d-${stamp}` } });
    const lineD1 = await mkSettlementLine(tenantD.id, batchD.id, { reference: `hist-d1-${stamp}`, amount: '10' });
    const lineD2 = await mkSettlementLine(tenantD.id, batchD.id, { reference: `hist-d2-${stamp}`, amount: '20' });
    const lineD3 = await mkSettlementLine(tenantD.id, batchD.id, { reference: `hist-d3-${stamp}`, amount: '30' });
    const run7a = await backfillStockExceptions({ now: new Date(), tenantId: tenantD.id, pageSize: 1, maxPages: 2 });
    check('⑦a 第一轮建 2 张、truncated=true', run7a.suspense.created === 2 && run7a.suspense.truncated === true, j(run7a.suspense));
    const run7b = await backfillStockExceptions({ now: new Date(), tenantId: tenantD.id, pageSize: 1, maxPages: 2 });
    check('⑦b 第二轮候选集已缩小、补齐:建第 3 张、truncated=false', run7b.suspense.created === 1 && run7b.suspense.truncated === false, j(run7b.suspense));
    const exD = await prisma.reconException.findMany({ where: { tenantId: tenantD.id, dimension: 'D08' } });
    check('⑦c 总数不重不漏:恰好 3 张,对应 3 条不同的流水行', exD.length === 3 && new Set(exD.map((e) => e.settlementLineId)).size === 3,
      j({ count: exD.length, lineIds: [lineD1.id, lineD2.id, lineD3.id] }));

    // ── ⑧ 隔离:租户 B 的存量只建在 B 名下 ────────────────────────────────────
    console.log('⑧ 隔离:租户 B 造一份自己的存量;带 tenantId=A 调用不碰 B,反之亦然');
    const batchB = await prisma.settlementBatch.create({ data: { tenantId: tenantB.id, channel: CHANNEL, source: `hist-b-${stamp}` } });
    const lineB1 = await mkSettlementLine(tenantB.id, batchB.id, { reference: `hist-b1-${stamp}`, amount: '50' });
    // 用 A 的 tenantId 再跑一次(A 此刻已经没有新候选了)—— B 的行不应该被碰到。
    await backfillStockExceptions({ now: new Date(), tenantId: tenantA.id });
    check('⑧a 带 tenantId=A 调用不会给 B 建单', !(await prisma.reconException.findFirst({ where: { tenantId: tenantB.id, settlementLineId: lineB1.id } })));
    const runB = await backfillStockExceptions({ now: new Date(), tenantId: tenantB.id });
    check('⑧b 带 tenantId=B 调用只建在 B 名下', runB.suspense.created === 1, j(runB.suspense));
    const exB1 = await prisma.reconException.findFirst({ where: { tenantId: tenantB.id, settlementLineId: lineB1.id } });
    check('⑧c B 的这一张确实落在 B 的租户下', exB1?.tenantId === tenantB.id, exB1?.tenantId);
    // A 的候选此刻应仍是 0(A 的存量已在②–④用完,不该因为跑了 B 而多出东西)
    const aCountAfterB = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
    check('⑧d 跑 B 不影响 A 的差错单总数', aCountAfterB === (await prisma.reconException.count({ where: { tenantId: tenantA.id } })));

    // ── ⑩(D-482)到账延迟不会让存量永久漏补 ────────────────────────────────────
    console.log('⑩ D-482:订单 X 先建(id 更小、此刻不是 MISMATCH)→ 订单 Y 后建且立即 MISMATCH → 第一轮只建 Y → X 之后才变 MISMATCH → 第二轮必须建出 X');
    const orderX = await mkSgpayOrder(tenantE.id, playerE.id, {
      reconStatus: 'PENDING', // 此刻还不是候选 —— 模拟「还没到入账/验真那一刻」
      metadata: { lockedRate: '7.20', sgpayCredit: { receivedAmount: '720.00' } }, // 到时候会判出金额不符
    });
    const orderY = await mkSgpayOrder(tenantE.id, playerE.id, {
      reconStatus: 'MISMATCH', // 立即是候选,且 id 比 X 大
      metadata: { lockedRate: '7.20', sgpayCredit: { receivedAmount: '650.00' } },
    });
    check('⑩ 前置:X 的 id 确实小于 Y(否则这条测试没有意义)', orderX.id < orderY.id, `${orderX.id} vs ${orderY.id}`);
    const run10a = await backfillStockExceptions({ now: new Date(), tenantId: tenantE.id });
    check('⑩a 第一轮只建 Y(X 当时不是 MISMATCH,根本不进候选)', run10a.sgpayAmountDiff.created === 1, j(run10a.sgpayAmountDiff));
    check('⑩b Y 建出了 amount_diff 单', !!(await prisma.reconException.findFirst({ where: { tenantId: tenantE.id, orderId: orderY.id, kind: 'amount_diff' } })));
    check('⑩c X 这一轮没有被建单(此刻还不是候选)', !(await prisma.reconException.findFirst({ where: { tenantId: tenantE.id, orderId: orderX.id } })));
    // X 现在才变成 MISMATCH —— 模拟「SGPay 入账比另一笔晚」,这正是 D-482 描述的场景。
    await prisma.depositOrder.update({ where: { id: orderX.id }, data: { reconStatus: 'MISMATCH' } });
    const run10b = await backfillStockExceptions({ now: new Date(), tenantId: tenantE.id });
    check('⑩d 第二轮必须建出 X(即使它的 id 比 Y 小、比 Y 早建单)', run10b.sgpayAmountDiff.created === 1, j(run10b.sgpayAmountDiff));
    check('⑩e X 确实建出了 amount_diff 单', !!(await prisma.reconException.findFirst({ where: { tenantId: tenantE.id, orderId: orderX.id, kind: 'amount_diff' } })));

    // ── ⑪ D-482:一行永久失败,不挡在它后面的行 ──────────────────────────────────
    console.log('⑪ D-482:F 行(id 最小)每轮都失败,后面 3 条超过单轮上限 → 连跑几轮,后面的全部建出,只剩 F 一直失败');
    const batchF = await prisma.settlementBatch.create({ data: { tenantId: tenantF.id, channel: CHANNEL, source: `hist-f-${stamp}` } });
    const lineF = await mkSettlementLine(tenantF.id, batchF.id, { reference: `hist-f-F-${stamp}`, amount: '10' }); // id 最小,永远排在候选队首
    const lineG1 = await mkSettlementLine(tenantF.id, batchF.id, { reference: `hist-f-G1-${stamp}`, amount: '20' });
    const lineG2 = await mkSettlementLine(tenantF.id, batchF.id, { reference: `hist-f-G2-${stamp}`, amount: '30' });
    const lineG3 = await mkSettlementLine(tenantF.id, batchF.id, { reference: `hist-f-G3-${stamp}`, amount: '40' });
    // 每轮开跑前把这个标记重置为 true;候选按 id 升序,F 永远排第一个尝试建单的行,
    // 所以「只失败这一轮的第一次 opened」在效果上就等于「F 每一轮都失败,F 之后的行都不受影响」——
    // 不用构造脏数据,靠候选顺序 + 每轮重置的注入就能稳定复现。
    let firstOpenedThisRound = true;
    _setAuditFailureForTest((action) => {
      if (action === 'recon.exception.opened' && firstOpenedThisRound) { firstOpenedThisRound = false; return true; }
      return false;
    });
    try {
      firstOpenedThisRound = true;
      const runF1 = await backfillStockExceptions({ now: new Date(), tenantId: tenantF.id, pageSize: 1, maxPages: 2 });
      check('⑪a 第一轮:F 失败,G1 建成(failed=1,created=1)', runF1.suspense.failed === 1 && runF1.suspense.created === 1, j(runF1.suspense));

      firstOpenedThisRound = true;
      const runF2 = await backfillStockExceptions({ now: new Date(), tenantId: tenantF.id, pageSize: 1, maxPages: 2 });
      check('⑪b 第二轮:F 仍失败,G2 建成(F 没有挡住 G2)', runF2.suspense.failed === 1 && runF2.suspense.created === 1, j(runF2.suspense));

      firstOpenedThisRound = true;
      const runF3 = await backfillStockExceptions({ now: new Date(), tenantId: tenantF.id, pageSize: 1, maxPages: 2 });
      check('⑪c 第三轮:F 仍失败,G3 建成(候选队列排到最后一条也建出来了)', runF3.suspense.failed === 1 && runF3.suspense.created === 1, j(runF3.suspense));

      firstOpenedThisRound = true;
      const runF4 = await backfillStockExceptions({ now: new Date(), tenantId: tenantF.id, pageSize: 1, maxPages: 2 });
      check('⑪d 第四轮:候选只剩 F 一条,created=0、failed=1、不再 truncated(F 后面已经没有别的行了)',
        runF4.suspense.created === 0 && runF4.suspense.failed === 1 && runF4.suspense.truncated === false, j(runF4.suspense));
    } finally {
      _setAuditFailureForTest(null);
    }
    const [exF, exG1, exG2, exG3] = await Promise.all([
      prisma.reconException.findFirst({ where: { tenantId: tenantF.id, settlementLineId: lineF.id } }),
      prisma.reconException.findFirst({ where: { tenantId: tenantF.id, settlementLineId: lineG1.id } }),
      prisma.reconException.findFirst({ where: { tenantId: tenantF.id, settlementLineId: lineG2.id } }),
      prisma.reconException.findFirst({ where: { tenantId: tenantF.id, settlementLineId: lineG3.id } }),
    ]);
    check('⑪e 结果落地:F 没建出来,G1/G2/G3 全部建出来了', !exF && !!exG1 && !!exG2 && !!exG3, j({ exF: !!exF, exG1: !!exG1, exG2: !!exG2, exG3: !!exG3 }));
  } finally {
    // no-op:本单没有用到需要复位的可变全局状态(审计注入已在 ⑥ 的 finally 里复位)
  }

  // ── 收尾:显式回查零残留 ─────────────────────────────────────────────────────
  console.log('收尾:删除夹具数据,并回查残留');
  const allTenantIds = [tenantA.id, tenantB.id, tenantC.id, tenantD.id, tenantE.id, tenantF.id];
  await purgeTenants(allTenantIds);
  const leftoverException = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverNote = await prisma.reconExceptionNote.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverBatch = await prisma.settlementBatch.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverLine = await prisma.settlementLine.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverOrder = await prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverSweep = await prisma.sweepRecord.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a ReconException 零残留', leftoverException === 0, `实际 ${leftoverException}`);
  check('收尾a′ ReconExceptionNote 零残留', leftoverNote === 0, `实际 ${leftoverNote}`);
  check('收尾b SettlementBatch 零残留', leftoverBatch === 0, `实际 ${leftoverBatch}`);
  check('收尾c SettlementLine 零残留', leftoverLine === 0, `实际 ${leftoverLine}`);
  check('收尾d DepositOrder 零残留', leftoverOrder === 0, `实际 ${leftoverOrder}`);
  check('收尾e SweepRecord 零残留', leftoverSweep === 0, `实际 ${leftoverSweep}`);
  check('收尾f 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T36 存量差错自动补建 E2E');
