// 结算导入(流水文件核对)· 服务层 E2E(betting_test 专用)。T5 第②段,战役「对账优化」。
//
// ── 它证明什么(T5 任务卡第 4 节「行为」1–7)──────────────────────────────────
// ① 上传一批 → 逐行出五种结果;账本分录数 / 所有玩家余额 / 所有订单的状态与
//    `creditedUsdCents` 导入前后完全不变(逐字段比对,不是「大致差不多」)。
// ② 对不上的行各开一张 D08 差错单,挂 `settlementLineId`;同一份流水再传一次 →
//    各单复现计数 +1,不开新单。
// ③ MATCHED 的行写 `ReconMatch(by: SYSTEM)`,多对一时 shape 为多对一,金额两边相等。
// ④ 建单失败(注入 `recon.exception.opened` 审计失败)→ 整批回滚:批次、行、配对、
//    差错单都不落库。
// ⑤ SGPay 单参与匹配,但仍然只读(它的 `reconStatus` 不被改写)。
// ⑥ 在途审批单(payload `source: 'settlement_import'`)执行 → 业务拒绝、写
//    `.rejected` 审计、不入账。
// ⑦ 隔离:A 租户的流水行不会匹配到 B 租户的订单;A 租户看不到 B 租户的批次
//   (服务层按 tenantId 过滤,GET 路由的租户过滤属另一层,这里验证服务层本身)。
//
// 全程自建租户(`trackTenant`),不碰共享夹具租户。
import { prisma } from '../src/lib/prisma';
import { _setAuditFailureForTest, AuditInjectedFailure } from '../src/lib/audit';
import { importSettlementStatement } from '../src/lib/reconStatementImport';
import { runManualDeposit, ManualDepositError, type ManualRunCtx } from '../src/lib/manualDepositRun';
import type { ManualDepositPayload } from '../src/lib/manualDepositSpec';
import { runE2E, trackTenant, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

async function thrown(fn: () => Promise<unknown>): Promise<Error | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e : new Error(String(e)); }
}

async function main() {
  const stamp = Date.now();
  const CHANNEL = 'mock-fiat-bank';

  const tenantA = await prisma.tenant.create({ data: { slug: `e2e-t5-a-${stamp}`, name: 'T5 Recon Statement E2E A' } });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t5-b-${stamp}`, name: 'T5 Recon Statement E2E B' } });
  trackTenant(tenantB.id);

  const operatorA = await prisma.operator.create({
    data: { tenantId: tenantA.id, email: `t5-opA-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
  });
  const playerA = await prisma.user.create({
    data: { tenantId: tenantA.id, username: `t5-playerA-${stamp}`, passwordHash: 'x'.repeat(60) },
  });
  const playerB = await prisma.user.create({
    data: { tenantId: tenantB.id, username: `t5-playerB-${stamp}`, passwordHash: 'x'.repeat(60) },
  });

  const importCtx = (tenantId: string) => ({ tenantId, operatorId: operatorA.id, actorLabel: 'opA' });

  // ── 订单夹具(法币,CNY 100 ⇒ 静态汇率 0.14 ⇒ 已入账 1400 分)──────────────────
  async function mkOrder(over: { status: 'CREATED' | 'CONFIRMING' | 'CREDITED' | 'EXPIRED' | 'FAILED' | 'REVERSED'; channel?: string; creditedUsdCents?: bigint; reconStatus?: 'NOT_REQUIRED' | 'PENDING' | 'MATCHED' | 'MISMATCH'; tenantId?: string; userId?: string }) {
    return prisma.depositOrder.create({
      data: {
        tenantId: over.tenantId ?? tenantA.id, userId: over.userId ?? playerA.id, method: 'FIAT',
        channel: over.channel ?? CHANNEL, status: over.status,
        requestedCurrency: 'CNY', requestedAmount: '100',
        creditedUsdCents: over.creditedUsdCents ?? (over.status === 'CREDITED' ? 1400n : 0n),
        reconStatus: over.reconStatus ?? 'NOT_REQUIRED',
      },
    });
  }

  try {
    // ── ① 逐行五种结果 + 账本/余额/订单三样导入前后完全不变 ──────────────────────
    console.log('① 逐行五种结果 · 导入前后账本/余额/订单三样不变');
    const oMatched = await mkOrder({ status: 'CREDITED' });
    const oMismatch = await mkOrder({ status: 'CREDITED' });
    const oAwaiting = await mkOrder({ status: 'CREATED' });
    const oSuspenseFailed = await mkOrder({ status: 'FAILED' });

    const journalBefore = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
    const accountsBefore = await prisma.account.findMany({ where: { tenantId: tenantA.id, userId: { not: null } }, select: { id: true, balance: true } });
    const ordersBefore = await prisma.depositOrder.findMany({
      where: { id: { in: [oMatched.id, oMismatch.id, oAwaiting.id, oSuspenseFailed.id] } },
      select: { id: true, status: true, creditedUsdCents: true },
    });

    const out1 = await importSettlementStatement(importCtx(tenantA.id), {
      channel: CHANNEL, fileSource: `bank-${stamp}-1`,
      lines: [
        { reference: oMatched.id, amount: '100', currency: 'CNY' }, // MATCHED
        { reference: oMismatch.id, amount: '50', currency: 'CNY' }, // AMOUNT_MISMATCH
        { reference: oAwaiting.id, amount: '100', currency: 'CNY' }, // AWAITING_CREDIT
        { reference: oSuspenseFailed.id, amount: '100', currency: 'CNY' }, // SUSPENSE(状态)
        { reference: `no-such-order-${stamp}`, amount: '100', currency: 'CNY' }, // SUSPENSE(找不到)
      ],
    });
    check('①a 五行分别出五种结果', out1.total === 5
      && out1.counts.MATCHED === 1 && out1.counts.AMOUNT_MISMATCH === 1 && out1.counts.AWAITING_CREDIT === 1
      && out1.counts.SUSPENSE === 2 && out1.counts.DOUBLE_CLAIM === 0,
      JSON.stringify(out1.counts));

    const journalAfter = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
    const accountsAfter = await prisma.account.findMany({ where: { tenantId: tenantA.id, userId: { not: null } }, select: { id: true, balance: true } });
    const ordersAfter = await prisma.depositOrder.findMany({
      where: { id: { in: [oMatched.id, oMismatch.id, oAwaiting.id, oSuspenseFailed.id] } },
      select: { id: true, status: true, creditedUsdCents: true },
    });
    check('①b 账本分录数导入前后一字不变', journalAfter === journalBefore, `${journalBefore} → ${journalAfter}`);
    check('①c 玩家账户余额逐个不变', JSON.stringify(accountsBefore.map((a) => [a.id, a.balance.toString()]).sort())
      === JSON.stringify(accountsAfter.map((a) => [a.id, a.balance.toString()]).sort()));
    check('①d 订单状态与 creditedUsdCents 逐个不变', JSON.stringify(ordersBefore.map((o) => [o.id, o.status, o.creditedUsdCents.toString()]).sort())
      === JSON.stringify(ordersAfter.map((o) => [o.id, o.status, o.creditedUsdCents.toString()]).sort()));

    // ── ② 差错单建单 + 复现计数(同一份流水再传一次)──────────────────────────────
    // ⚠️ 只重传 AWAITING_CREDIT / SUSPENSE 这三行,不重传 oMismatch 那一行(AMOUNT_MISMATCH)——
    // `claimedOrderIds` 按「更早批次 MATCHED **或 AMOUNT_MISMATCH** 认领」算(见 reconStatementImport.ts),
    // oMismatch 的行在①里已经落库成 AMOUNT_MISMATCH,第二次再传它按规范就该判 DOUBLE_CLAIM
    // 而不是复现同一张 amount_diff 单 —— 那是另一种正确行为(见 ③′),不是本段要测的「同一份
    // 流水复现」。这里只验证「不会造成认领冲突的两种结果」确实按 dedupeKey 纯复现。
    console.log('② 差错单建单 · 复现计数 +1 不开新单');
    const exBefore = await prisma.reconException.findMany({ where: { tenantId: tenantA.id, dimension: 'D08' } });
    check('②a 四条对不上的行各开一张差错单(4 个不同 kind 或 dedupeKey)', exBefore.length === 4, `实得 ${exBefore.length}`);
    const withSettlementLine = exBefore.filter((e) => e.settlementLineId !== null);
    check('②b 每张差错单都挂着 settlementLineId', withSettlementLine.length === exBefore.length);
    const seenCountsBefore = new Map(exBefore.map((e) => [e.id, e.seenCount]));
    const mismatchExceptionId = exBefore.find((e) => e.orderId === oMismatch.id)?.id;

    const out2 = await importSettlementStatement(importCtx(tenantA.id), {
      channel: CHANNEL, fileSource: `bank-${stamp}-1`, // 同一批文件名,内容也相同(reference 集合一致,除 oMismatch 那行,理由见上)
      lines: [
        { reference: oAwaiting.id, amount: '100', currency: 'CNY' },
        { reference: oSuspenseFailed.id, amount: '100', currency: 'CNY' },
        { reference: `no-such-order-${stamp}`, amount: '100', currency: 'CNY' },
      ],
    });
    const exAfter = await prisma.reconException.findMany({ where: { tenantId: tenantA.id, dimension: 'D08' } });
    check('②c 再传一次同样的流水,不开新单(总数不变)', exAfter.length === exBefore.length, `${exBefore.length} → ${exAfter.length}`);
    const touchedIds = new Set([
      ...[oAwaiting.id, oSuspenseFailed.id].map((orderId) => exBefore.find((e) => e.orderId === orderId)?.id),
      exBefore.find((e) => e.orderId === null)?.id,
    ]);
    const recurredOk = exAfter.filter((e) => touchedIds.has(e.id))
      .every((e) => (seenCountsBefore.get(e.id) ?? -1) + 1 === e.seenCount);
    check('②d 重传的三张单 seenCount 都 +1', recurredOk, JSON.stringify(exAfter.map((e) => [e.id, seenCountsBefore.get(e.id), e.seenCount])));
    const mismatchAfter = exAfter.find((e) => e.id === mismatchExceptionId);
    check('②e 没重传的 oMismatch 那张单原样不动(seenCount 仍是 1)', mismatchAfter?.seenCount === 1, String(mismatchAfter?.seenCount));
    check('②f out2 的结果计数与重传的三行一致', out2.counts.AWAITING_CREDIT === 1 && out2.counts.SUSPENSE === 2, JSON.stringify(out2.counts));

    // ── ③ ReconMatch:多对一,金额两边相等 ────────────────────────────────────────
    console.log('③ ReconMatch:多对一 · 金额两边相等');
    const oMulti = await mkOrder({ status: 'CREDITED' }); // 已入账 1400 分
    const out3 = await importSettlementStatement(importCtx(tenantA.id), {
      channel: CHANNEL, fileSource: `bank-${stamp}-3`,
      lines: [
        { reference: oMulti.id, amount: '60', currency: 'CNY' },
        { reference: oMulti.id, amount: '40', currency: 'CNY' }, // 60+40=100 ⇒ 1400 分,与 oMulti 已入账相等
      ],
    });
    check('③a 两行都判 MATCHED', out3.lines.every((l) => l.outcome === 'MATCHED'), JSON.stringify(out3.lines));
    const matches = await prisma.reconMatch.findMany({ where: { tenantId: tenantA.id, oursRefs: { array_contains: [oMulti.id] } } });
    check('③b 恰好一条 ReconMatch,shape = MANY_TO_ONE,by = SYSTEM', matches.length === 1 && matches[0].shape === 'MANY_TO_ONE' && matches[0].by === 'SYSTEM',
      JSON.stringify(matches.map((m) => ({ id: m.id, shape: m.shape, by: m.by, oursAmountMinor: m.oursAmountMinor.toString(), theirsAmountMinor: m.theirsAmountMinor.toString() }))));
    check('③c 两边金额相等(oursAmountMinor = theirsAmountMinor = 已入账美元分)',
      matches[0]?.oursAmountMinor === 1400n && matches[0]?.theirsAmountMinor === 1400n,
      `${matches[0]?.oursAmountMinor} / ${matches[0]?.theirsAmountMinor}`);
    const extRefs = matches[0]?.externalRefs as unknown as string[];
    check('③d externalRefs 带两行的 reference(都是 oMulti.id)', Array.isArray(extRefs) && extRefs.length === 2);

    // ── 跨批次重复认领(用 ③ 已认领的 oMulti 再传一行)────────────────────────────
    console.log('③′ 跨批次重复认领(DOUBLE_CLAIM)');
    const out3b = await importSettlementStatement(importCtx(tenantA.id), {
      channel: CHANNEL, fileSource: `bank-${stamp}-3b`,
      lines: [{ reference: oMulti.id, amount: '100', currency: 'CNY' }],
    });
    check('③′a 已被更早批次认领的订单 → DOUBLE_CLAIM', out3b.lines[0]?.outcome === 'DOUBLE_CLAIM', JSON.stringify(out3b.lines));

    // ── ④ 建单失败 → 整批回滚 ────────────────────────────────────────────────────
    console.log('④ 建单失败(注入审计写入失败)→ 整批回滚');
    const oRollbackMatch = await mkOrder({ status: 'CREDITED' });
    const batchCountBefore = await prisma.settlementBatch.count({ where: { tenantId: tenantA.id } });
    const lineCountBefore = await prisma.settlementLine.count({ where: { tenantId: tenantA.id } });
    const matchCountBefore = await prisma.reconMatch.count({ where: { tenantId: tenantA.id } });
    const exCountBefore = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
    const orderBeforeRollback = await prisma.depositOrder.findUnique({ where: { id: oRollbackMatch.id }, select: { status: true, creditedUsdCents: true } });

    _setAuditFailureForTest((a) => a === 'recon.exception.opened');
    const rollbackErr = await thrown(() => importSettlementStatement(importCtx(tenantA.id), {
      channel: CHANNEL, fileSource: `bank-${stamp}-4`,
      lines: [
        { reference: oRollbackMatch.id, amount: '100', currency: 'CNY' }, // 本该 MATCHED(写 ReconMatch)
        { reference: `no-such-order-rollback-${stamp}`, amount: '1', currency: 'CNY' }, // 本该 SUSPENSE(触发 openOrRecur → 注入失败)
      ],
    }));
    _setAuditFailureForTest(null);
    check('④a 建单失败时 importSettlementStatement 抛错', rollbackErr instanceof AuditInjectedFailure, rollbackErr?.message);

    const batchCountAfter = await prisma.settlementBatch.count({ where: { tenantId: tenantA.id } });
    const lineCountAfter = await prisma.settlementLine.count({ where: { tenantId: tenantA.id } });
    const matchCountAfter = await prisma.reconMatch.count({ where: { tenantId: tenantA.id } });
    const exCountAfter = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
    const orderAfterRollback = await prisma.depositOrder.findUnique({ where: { id: oRollbackMatch.id }, select: { status: true, creditedUsdCents: true } });
    check('④b 批次没有落库(数量不变)', batchCountAfter === batchCountBefore, `${batchCountBefore} → ${batchCountAfter}`);
    check('④c 行没有落库(数量不变)', lineCountAfter === lineCountBefore, `${lineCountBefore} → ${lineCountAfter}`);
    check('④d ReconMatch 没有落库(那一半本该 MATCHED 的也跟着回滚)', matchCountAfter === matchCountBefore, `${matchCountBefore} → ${matchCountAfter}`);
    check('④e 差错单没有落库(数量不变)', exCountAfter === exCountBefore, `${exCountBefore} → ${exCountAfter}`);
    check('④f 订单本身完全没动', orderAfterRollback?.status === orderBeforeRollback?.status
      && orderAfterRollback?.creditedUsdCents === orderBeforeRollback?.creditedUsdCents);

    // ── ④′ 两组差错各自触发一次 openOrRecur,只让第二次失败 ──────────────────────────
    // ④ 那组只有一个差错组,injectedFailure 第一次调用就抛,openOrRecur 自己的事务(若真的没传 tx)
    // 从未提交过——单组场景测不出"建单与批次不同事务"这件事本身。这里造两个不同 dedupeKey 的
    // SUSPENSE 行,只让第二次 recon.exception.opened 失败:如果 openOrRecur 真的没有和批次共用
    // 事务,第一组会在自己的事务里提交成功、不会跟着外层一起回滚。
    console.log('④′ 两个差错组,只让第二个建单失败 → 第一个必须跟着一起回滚(同事务证据)');
    const exCountBefore2 = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
    let openCalls = 0;
    _setAuditFailureForTest((a) => a === 'recon.exception.opened' && ++openCalls === 2);
    const rollbackErr2 = await thrown(() => importSettlementStatement(importCtx(tenantA.id), {
      channel: CHANNEL, fileSource: `bank-${stamp}-4b`,
      lines: [
        { reference: `no-such-order-rollback2a-${stamp}`, amount: '2', currency: 'CNY' }, // 差错组 #1,本该建单成功
        { reference: `no-such-order-rollback2b-${stamp}`, amount: '3', currency: 'CNY' }, // 差错组 #2,注入失败
      ],
    }));
    _setAuditFailureForTest(null);
    check('④′a 第二组建单失败时 importSettlementStatement 抛错', rollbackErr2 instanceof AuditInjectedFailure, rollbackErr2?.message);
    check('④′b 确实触发了两次 recon.exception.opened(不是被短路成一次)', openCalls === 2, String(openCalls));
    const exCountAfter2 = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
    check('④′c 第一组的差错单没有单独残留(整批含第一组一起回滚)', exCountAfter2 === exCountBefore2, `${exCountBefore2} → ${exCountAfter2}`);

    // ── ⑤ SGPay 单参与匹配,但仍然只读 ────────────────────────────────────────────
    console.log('⑤ SGPay 单参与匹配,reconStatus 不被改写');
    const oSgpay = await mkOrder({ status: 'CREDITED', channel: 'sgpay', reconStatus: 'PENDING' });
    const out5 = await importSettlementStatement(importCtx(tenantA.id), {
      channel: 'sgpay-statement', fileSource: `sgpay-${stamp}`,
      lines: [{ reference: oSgpay.id, amount: '100', currency: 'CNY' }],
    });
    check('⑤a SGPay 单同样能被匹配到(结算导入的键是全部法币订单,含 SGPay)', out5.lines[0]?.matchedOrderId === oSgpay.id, JSON.stringify(out5.lines));
    const sgpayAfter = await prisma.depositOrder.findUnique({ where: { id: oSgpay.id }, select: { reconStatus: true } });
    check('⑤b reconStatus 没有被结算导入改写,仍是导入前的值', sgpayAfter?.reconStatus === 'PENDING', sgpayAfter?.reconStatus);

    // ── ⑥ 在途审批单执行 → 业务拒绝,不入账 ──────────────────────────────────────
    console.log('⑥ 在途 settlement_import 审批单执行 → 业务拒绝,写 .rejected,不入账');
    const ctx: ManualRunCtx = { tenantId: tenantA.id, actorLabel: 'opA(在途单执行)' };
    const staleP: ManualDepositPayload = {
      source: 'settlement_import', channel: CHANNEL, fileSource: `stale-${stamp}`, reason: '改造前提交的在途审批单',
      lines: [{ reference: oMatched.id, amount: '100', currency: 'CNY' }],
    };
    const auditBefore = await prisma.auditLog.count({ where: { tenantId: tenantA.id, action: 'settlement.import.rejected' } });
    const staleErr = await thrown(() => runManualDeposit(ctx, staleP));
    check('⑥a 执行在途 settlement_import 单一律拒绝', staleErr instanceof ManualDepositError, staleErr?.message);
    check('⑥b 拒绝话术说明「已改为只读核对,本审批不再入账」', /只读核对/.test(staleErr?.message ?? '') && /不再入账/.test(staleErr?.message ?? ''));
    const auditAfter = await prisma.auditLog.count({ where: { tenantId: tenantA.id, action: 'settlement.import.rejected' } });
    check('⑥c 写了一条 settlement.import.rejected 审计', auditAfter === auditBefore + 1, `${auditBefore} → ${auditAfter}`);
    const orderUntouched = await prisma.depositOrder.findUnique({ where: { id: oMatched.id }, select: { status: true, creditedUsdCents: true } });
    check('⑥d 涉及的订单完全没被动过(不入账)', orderUntouched?.status === 'CREDITED' && orderUntouched?.creditedUsdCents === 1400n);

    // ── ⑦ 隔离:A 的流水行不会匹配到 B 的订单;服务层按 tenantId 过滤批次 ──────────
    console.log('⑦ 隔离:跨租户订单不参与匹配,批次各归各租户');
    const oB = await mkOrder({ status: 'CREDITED', tenantId: tenantB.id, userId: playerB.id });
    const out7 = await importSettlementStatement(importCtx(tenantA.id), {
      channel: CHANNEL, fileSource: `bank-${stamp}-7`,
      lines: [{ reference: oB.id, amount: '100', currency: 'CNY' }], // 引用的是 B 租户的订单 id
    });
    check('⑦a A 租户的流水行匹配不到 B 租户的订单(判 SUSPENSE·未找到)', out7.lines[0]?.outcome === 'SUSPENSE' && out7.lines[0]?.matchedOrderId === null, JSON.stringify(out7.lines));
    const batchesOfA = await prisma.settlementBatch.findMany({ where: { tenantId: tenantA.id } });
    const batchesOfB = await prisma.settlementBatch.findMany({ where: { tenantId: tenantB.id } });
    check('⑦b B 租户看不到 A 租户产生的任何批次(B 从未导入过,批次数为 0)', batchesOfB.length === 0, `实得 ${batchesOfB.length}`);
    check('⑦c A 租户自己的批次都确实挂在 A 名下', batchesOfA.every((b) => b.tenantId === tenantA.id));
  } finally {
    _setAuditFailureForTest(null);
  }

  // ── 显式回查残留为 0 ─────────────────────────────────────────────────────────
  console.log('收尾:删除夹具数据并回查残留');
  const allTenantIds = [tenantA.id, tenantB.id];
  await purgeTenants(allTenantIds);
  const leftoverBatch = await prisma.settlementBatch.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverLine = await prisma.settlementLine.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverMatch = await prisma.reconMatch.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverException = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverOrder = await prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a SettlementBatch 零残留', leftoverBatch === 0, `实际 ${leftoverBatch}`);
  check('收尾b SettlementLine 零残留', leftoverLine === 0, `实际 ${leftoverLine}`);
  check('收尾c ReconMatch 零残留', leftoverMatch === 0, `实际 ${leftoverMatch}`);
  check('收尾d ReconException 零残留', leftoverException === 0, `实际 ${leftoverException}`);
  check('收尾e DepositOrder 零残留', leftoverOrder === 0, `实际 ${leftoverOrder}`);
  check('收尾f 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T5 结算导入(流水文件核对)E2E');
