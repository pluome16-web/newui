// 人工配对 · 服务层 E2E(betting_test 专用)。T34「人工配对」,战役「对账优化」。
//
// ── 它证明什么(T34 任务卡第 4 节「行为」1–8)────────────────────────────────────
// ① 挂账单 → 配上一张已入账订单、金额相等 → 写一条人工配对,单子仍是待处理/处理中 →
//    用「已人工配对」关单成功(金额低于门槛时一人即可)。
// ② 金额不等 → 写配对 + 另开一张 amount_diff(快照 _matchId 指向配对)→ 原单可用
//    「已人工配对」关;差额单独立存在。
// ③ 累计配对金额 ≥ 差错复核门槛 → 关单进待复核(生成审批单);另一人批准后关单;
//    审批期间若凭据被破坏(构造),执行时重核失败、不关单。
// ④ 拒绝:订单未入账 · 订单属于别的租户 · 订单已被配过 · 差错单细类不适用 · 差错单已关。
//    每种原因可读、写 .rejected 审计,不写配对、不开差额单。
// ⑤ 同一张单连点两次配对同一订单 → 第二次被拒(订单已被配过),累计金额不重复计算。
// ⑥ 不动钱:配对与关单前后,分录数、玩家余额、订单状态与 creditedUsdCents 完全不变
//    (E2E 前后快照逐字段比)。
// ⑦ 隔离:A 租户的差错单配不到 B 租户的订单;A 租户操作员调 B 租户差错单的配对接口 → 拒绝。
// ⑧ 守卫:新文件在禁 import 扫描面内(贴证据,见收尾一段)。
// ⑨ 并发(返修①,T34 退回返修):两张不同的挂账单同时配同一张订单,只有一个成功,配对表
//    这张订单恰好 1 条,没有多开差额单——事务外的快速失败查询管不住这种竞态,靠事务内
//    按订单维度的 pg_advisory_xact_lock 串行化 + 锁内重查(见证伪 5)。
//
// 另外证明测量工具本身是对的(任务卡「先证明测量工具是对的」):
// · 合计相等 / 合计不等但有差额单 / 合计不等且无差额单,各一条(经 closeException 的
//   checkEvidence 间接验证服务层查询,纯层判据本身在 test/reconExceptionSpec.test.ts 已逐格断言);
// · 累计取值:同单两次配对累加、跨单同一外部项累加、两者取大,各一条;
// · 门槛边界(等于门槛要复核 / 低一分不要)在纯层测试已覆盖,这里只验证服务层真的把
//   累计值算对并接上 needsReview。
//
// 全程自建租户(trackTenant),不碰共享夹具租户。
import { prisma } from '../src/lib/prisma';
import { importSettlementStatement } from '../src/lib/reconStatementImport';
import { createManualMatch, ReconMatchError } from '../src/lib/reconExceptionMatch';
import { closeException, ReconExceptionReviewRequiredError } from '../src/lib/reconExceptions';
import { closeWithReview } from '../src/lib/reconCloseReview';
import { approveRequest } from '../src/lib/approvals';
import { updateTenantConfig } from '../src/lib/tenant';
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

  const tenantA = await prisma.tenant.create({ data: { slug: `e2e-t34-a-${stamp}`, name: 'T34 Manual Match E2E A' } });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t34-b-${stamp}`, name: 'T34 Manual Match E2E B' } });
  trackTenant(tenantB.id);

  const operatorA = await prisma.operator.create({
    data: { tenantId: tenantA.id, email: `t34-opA-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
  });
  const playerA = await prisma.user.create({ data: { tenantId: tenantA.id, username: `t34-playerA-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const playerB = await prisma.user.create({ data: { tenantId: tenantB.id, username: `t34-playerB-${stamp}`, passwordHash: 'x'.repeat(60) } });

  const act = (tenantId: string) => ({ tenantId, actor: operatorA.id, actorLabel: 'opA' });

  async function mkOrder(over: {
    status?: 'CREATED' | 'CONFIRMING' | 'CREDITED' | 'EXPIRED' | 'FAILED' | 'REVERSED';
    method?: 'FIAT' | 'CRYPTO'; currency?: string; amount?: string; creditedUsdCents?: bigint;
    tenantId?: string; userId?: string;
  }) {
    const status = over.status ?? 'CREDITED';
    const method = over.method ?? 'FIAT';
    const currency = over.currency ?? 'CNY';
    const amount = over.amount ?? '100';
    return prisma.depositOrder.create({
      data: {
        tenantId: over.tenantId ?? tenantA.id, userId: over.userId ?? playerA.id, method,
        channel: method === 'FIAT' ? CHANNEL : 'mock-crypto', status,
        requestedCurrency: currency, requestedAmount: amount,
        creditedUsdCents: over.creditedUsdCents ?? (status === 'CREDITED' ? BigInt(Math.round(Number(amount) * (currency === 'CNY' ? 14 : 100))) : 0n),
      },
    });
  }

  /** 用 T5 的导入产出一张挂账(SUSPENSE)差错单——外部项引用一个不存在的订单号,得到真实的
   *  `theirsSnapshot.lines` 格式,不手搓快照。 */
  async function mkSuspense(ref: string, amount: string, currency = 'CNY') {
    const out = await importSettlementStatement(
      { tenantId: tenantA.id, operatorId: operatorA.id, actorLabel: 'opA' },
      { channel: CHANNEL, fileSource: `bank-${stamp}-${ref}`, lines: [{ reference: ref, amount, currency }] },
    );
    check(`夹具:${ref} 产出一张挂账单`, out.counts.SUSPENSE === 1, JSON.stringify(out.counts));
    const ex = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D08', kind: 'suspense', dedupeKey: { contains: ref } } });
    if (!ex) throw new Error(`夹具建挂账单失败:${ref}`);
    return ex;
  }

  try {
    // ── ① 金额相等 → 写配对 → 关单成功(一人即可)──────────────────────────────
    console.log('① 金额相等 → 写配对 → 已人工配对关单成功');
    const order1 = await mkOrder({ amount: '100', currency: 'CNY' }); // 1400 分
    const ex1 = await mkSuspense(`nomatch-1-${stamp}`, '100', 'CNY'); // 换算同样是 1400 分

    const journalBefore = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
    const accountsBefore = await prisma.account.findMany({ where: { tenantId: tenantA.id, userId: { not: null } }, select: { id: true, balance: true } });
    const orderBefore = await prisma.depositOrder.findUnique({ where: { id: order1.id }, select: { status: true, creditedUsdCents: true } });

    const r1 = await createManualMatch({ ...act(tenantA.id), exceptionId: ex1.id, orderId: order1.id });
    check('①a 两边相等', r1.equal === true && r1.diffExceptionId === null, JSON.stringify({ equal: r1.equal, diff: r1.diffExceptionId }));
    check('①b 我方/对方金额都是 1400 分', r1.oursAmountMinor === 1400n && r1.theirsAmountMinor === 1400n, `${r1.oursAmountMinor}/${r1.theirsAmountMinor}`);
    const matchRow1 = await prisma.reconMatch.findUnique({ where: { id: r1.matchId } });
    check('①c ReconMatch 写对:by=MANUAL,shape=ONE_TO_ONE,exceptionId 指回原单', matchRow1?.by === 'MANUAL' && matchRow1?.shape === 'ONE_TO_ONE' && matchRow1?.exceptionId === ex1.id);
    const ex1AfterMatch = await prisma.reconException.findUnique({ where: { id: ex1.id } });
    check('①d 差错单仍是待处理(还没关)', ex1AfterMatch?.status === 'OPEN' || ex1AfterMatch?.status === 'CLAIMED', ex1AfterMatch?.status);

    const closed1 = await closeException({ tenantId: tenantA.id, exceptionId: ex1.id, reason: 'MANUALLY_MATCHED', note: '人工配对', actor: operatorA.id, actorLabel: 'opA' });
    check('①e 「已人工配对」关单成功(金额低于门槛,一人即可)', closed1.status === 'CLOSED', closed1.status);

    const journalAfter = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
    const accountsAfter = await prisma.account.findMany({ where: { tenantId: tenantA.id, userId: { not: null } }, select: { id: true, balance: true } });
    const orderAfter = await prisma.depositOrder.findUnique({ where: { id: order1.id }, select: { status: true, creditedUsdCents: true } });
    check('⑥a 分录数配对+关单前后一字不变', journalAfter === journalBefore, `${journalBefore} → ${journalAfter}`);
    check('⑥b 玩家账户余额逐个不变', JSON.stringify(accountsBefore.map((a) => [a.id, a.balance.toString()]).sort()) === JSON.stringify(accountsAfter.map((a) => [a.id, a.balance.toString()]).sort()));
    check('⑥c 订单状态与 creditedUsdCents 不变', orderAfter?.status === orderBefore?.status && orderAfter?.creditedUsdCents === orderBefore?.creditedUsdCents);

    // ── ② 金额不等 → 写配对 + 另开 amount_diff,原单仍可用「已人工配对」关 ───────────
    console.log('② 金额不等 → 配对 + 差额单,原单可关,差额单独立存在');
    const order2 = await mkOrder({ amount: '100', currency: 'CNY' }); // 1400 分
    const ex2 = await mkSuspense(`nomatch-2-${stamp}`, '50', 'CNY'); // 换算 700 分,少 700

    const r2 = await createManualMatch({ ...act(tenantA.id), exceptionId: ex2.id, orderId: order2.id });
    check('②a 两边不等', r2.equal === false && typeof r2.diffExceptionId === 'string',
      JSON.stringify({ equal: r2.equal, diffExceptionId: r2.diffExceptionId, ours: r2.oursAmountMinor.toString(), theirs: r2.theirsAmountMinor.toString() }));
    const diffEx = await prisma.reconException.findUnique({ where: { id: r2.diffExceptionId! } });
    check('②b 差额单 kind=amount_diff,维度与原单相同', diffEx?.kind === 'amount_diff' && diffEx?.dimension === ex2.dimension);
    check('②c 差额 = 我方(1400) − 对方(700) = 700(正=平台多出)', diffEx?.diffUsdCents === 700n, String(diffEx?.diffUsdCents));
    check('②d 差额单快照带 _matchId / _fromExceptionId', (diffEx?.oursSnapshot as Record<string, unknown>)?._matchId === r2.matchId
      && (diffEx?.oursSnapshot as Record<string, unknown>)?._fromExceptionId === ex2.id);
    const closed2 = await closeException({ tenantId: tenantA.id, exceptionId: ex2.id, reason: 'MANUALLY_MATCHED', note: '部分匹配也关', actor: operatorA.id, actorLabel: 'opA' });
    check('②e 原单不等也能用「已人工配对」关(因为不等的配对已挂差额单)', closed2.status === 'CLOSED', closed2.status);
    const diffExAfter = await prisma.reconException.findUnique({ where: { id: r2.diffExceptionId! } });
    check('②f 差额单本身没有被跟着关闭,独立存在', diffExAfter?.status === 'OPEN' || diffExAfter?.status === 'CLAIMED', diffExAfter?.status);

    // ── ③ 累计配对金额 ≥ 门槛 → 复核;审批期间凭据被破坏 → 执行重核失败、不关单 ─────
    console.log('③ 累计配对金额 ≥ 门槛 → 复核;审批期间凭据被破坏 → 重核失败不关单');
    await updateTenantConfig(tenantA.id, (cfg) => { cfg.recon = { reviewThresholdUsd: 5 }; }); // 门槛降到 $5(500 分),便于用小额数字触发

    // ③′ 同单两次配对累加:同一张差错单被配对两次。第一次配一张 creditedUsdCents 与挂账单
    // 换算金额一致的订单(相等,不触发②的差额单分支,避免搅乱本段要验的累计值);第二次
    // 再配另一张同样相等的订单——同一张差错单下累计 4200+4200=8400,已超门槛(500)。
    const theirsForCum = 4200n; // '300' CNY × 14 分/元 = 4200 分(与 fiatCreditUsd 静态汇率一致)
    const orderC1 = await mkOrder({ amount: '300', currency: 'CNY' });
    await prisma.depositOrder.update({ where: { id: orderC1.id }, data: { creditedUsdCents: theirsForCum } });
    const orderC2 = await mkOrder({ amount: '300', currency: 'CNY' });
    await prisma.depositOrder.update({ where: { id: orderC2.id }, data: { creditedUsdCents: theirsForCum } });
    const exCumSame = await mkSuspense(`nomatch-cum-same-${stamp}`, '300', 'CNY'); // 换算同样是 4200 分

    const rc1 = await createManualMatch({ ...act(tenantA.id), exceptionId: exCumSame.id, orderId: orderC1.id });
    check('③′a 第一次配对相等(theirsAmountMinor 4200)', rc1.equal === true && rc1.theirsAmountMinor === theirsForCum, rc1.theirsAmountMinor.toString());
    const rc2 = await createManualMatch({ ...act(tenantA.id), exceptionId: exCumSame.id, orderId: orderC2.id });
    check('③′b 第二次配对同样相等(同一张差错单下第二条配对)', rc2.equal === true);
    const failCumSame = await thrown(() => closeException({ tenantId: tenantA.id, exceptionId: exCumSame.id, reason: 'MANUALLY_MATCHED', note: '核一下', actor: operatorA.id, actorLabel: 'opA' }));
    check('③′c 同单两次配对累加(4200+4200=8400)≥ 门槛(500)→ 需要复核', failCumSame instanceof ReconExceptionReviewRequiredError, failCumSame?.message);

    // ③″ 跨单同一外部项累加,且两者取大:构造两张不同差错单的 ReconMatch 共享同一个 lineId。
    const exCumA = await mkSuspense(`nomatch-cum-cross-a-${stamp}`, '10', 'CNY'); // 140 分,金额很小,自身累计远低于门槛
    const orderCumA = await mkOrder({ amount: '10', currency: 'CNY' });
    await prisma.depositOrder.update({ where: { id: orderCumA.id }, data: { creditedUsdCents: 140n } });
    const rcA = await createManualMatch({ ...act(tenantA.id), exceptionId: exCumA.id, orderId: orderCumA.id });
    check('③″a 小额自身配对(140 分)远低于门槛', rcA.equal === true && rcA.theirsAmountMinor === 140n);
    const failSelfOnly = await thrown(() => closeException({ tenantId: tenantA.id, exceptionId: exCumA.id, reason: 'MANUALLY_MATCHED', note: '核一下', actor: operatorA.id, actorLabel: 'opA' }));
    check('③″b 只看自身累计(140)< 门槛(500)→ 一人即可关闭', failSelfOnly === null, failSelfOnly?.message);
    // 上面这一关已经把 exCumA 关掉了——现在人为在库里插一条「跨单同一外部项」的配对,伪造出
    // 另一张差错单下、引用同一个 lineId 的人工配对(真实业务不会这样产生,这里只为验证
    // matchedCumulativeUsdCentsAbs 的「跨单同一外部项累加 + 两者取大」这条纯查询逻辑)。
    const matchRowA = await prisma.reconMatch.findUnique({ where: { id: rcA.matchId } });
    const sharedLineId = (matchRowA?.externalRefs as unknown as string[])[0];
    const exCumB = await mkSuspense(`nomatch-cum-cross-b-${stamp}`, '20', 'CNY'); // 280 分,自身也不够门槛
    const orderCumB = await mkOrder({ amount: '20', currency: 'CNY' });
    await prisma.depositOrder.update({ where: { id: orderCumB.id }, data: { creditedUsdCents: 280n } });
    const rcB = await createManualMatch({ ...act(tenantA.id), exceptionId: exCumB.id, orderId: orderCumB.id });
    check('③″c 第二张差错单的自身配对(280 分)同样远低于门槛', rcB.equal === true && rcB.theirsAmountMinor === 280n);
    // 把 exCumB 那条配对的 externalRefs 改成与 exCumA 共享同一个 lineId(模拟同一个外部项
    // 被两张不同差错单各配了一次)——sum(140,280)=420,仍 < 500,再插一条把它推过门槛。
    await prisma.reconMatch.update({ where: { id: rcB.matchId }, data: { externalRefs: [sharedLineId] } });
    const exCumC = await mkSuspense(`nomatch-cum-cross-c-${stamp}`, '30', 'CNY'); // 420 分
    const orderCumC = await mkOrder({ amount: '30', currency: 'CNY' });
    await prisma.depositOrder.update({ where: { id: orderCumC.id }, data: { creditedUsdCents: 420n } });
    const rcC = await createManualMatch({ ...act(tenantA.id), exceptionId: exCumC.id, orderId: orderCumC.id });
    await prisma.reconMatch.update({ where: { id: rcC.matchId }, data: { externalRefs: [sharedLineId] } });
    // 此刻:exCumB 自身累计(仅它名下的配对)= 280(单条);跨单同一外部项 lineId 的累计
    // = 140(exCumA,已关闭但配对记录还在)+ 280(exCumB) + 420(exCumC) = 840 ≥ 500。
    const failCross = await thrown(() => closeException({ tenantId: tenantA.id, exceptionId: exCumB.id, reason: 'MANUALLY_MATCHED', note: '核一下', actor: operatorA.id, actorLabel: 'opA' }));
    check('③″d 自身累计(280)< 门槛,但跨单同一外部项累计(840)≥ 门槛,两者取大 → 需要复核',
      failCross instanceof ReconExceptionReviewRequiredError, failCross?.message);

    // ③‴ 走完整复核闸:提交 → 批准 → 关闭;另起一单验证「审批期间凭据被破坏 → 执行重核失败、不关单」。
    const opA2 = await prisma.operator.create({ data: { tenantId: tenantA.id, email: `t34-opA2-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' } });
    const submitOk = await closeWithReview({ tenantId: tenantA.id, exceptionId: exCumSame.id, reason: 'MANUALLY_MATCHED', note: '提交复核', actor: operatorA.id, actorLabel: 'opA' });
    check('③‴a 提交后进入待复核(closedDirectly=false)', submitOk.closedDirectly === false && submitOk.exception.status === 'PENDING_REVIEW');
    const decideOk = await approveRequest({ tenantId: tenantA.id, requestId: submitOk.exception.reviewApprovalId!, operatorId: opA2.id, operatorLabel: 'opA2' });
    check('③‴b 另一人批准 → 执行成功', decideOk.status === 'APPROVED', JSON.stringify(decideOk));
    const exCumSameAfter = await prisma.reconException.findUnique({ where: { id: exCumSame.id } });
    check('③‴c 批准后单子已关闭', exCumSameAfter?.status === 'CLOSED', exCumSameAfter?.status);

    // 审批期间凭据被破坏:再造一张需要复核的单,提交后把其中一条配对改成不等(且不挂差额单)。
    const exBreak = await mkSuspense(`nomatch-break-${stamp}`, '300', 'CNY'); // 4200 分
    const orderBreak = await mkOrder({ amount: '300', currency: 'CNY' });
    await prisma.depositOrder.update({ where: { id: orderBreak.id }, data: { creditedUsdCents: 4200n } });
    const rBreak = await createManualMatch({ ...act(tenantA.id), exceptionId: exBreak.id, orderId: orderBreak.id });
    check('③⁗a 配对相等(4200 分,已超门槛 500)', rBreak.equal === true);
    const submitBreak = await closeWithReview({ tenantId: tenantA.id, exceptionId: exBreak.id, reason: 'MANUALLY_MATCHED', note: '提交复核', actor: operatorA.id, actorLabel: 'opA' });
    check('③⁗b 提交进入待复核', submitBreak.closedDirectly === false && submitBreak.exception.status === 'PENDING_REVIEW');
    // 构造凭据被破坏:直接改配对记录,让它不再相等,且不给它配一张差额单。
    await prisma.reconMatch.update({ where: { id: rBreak.matchId }, data: { theirsAmountMinor: 1n } });
    const decideBreak = await approveRequest({ tenantId: tenantA.id, requestId: submitBreak.exception.reviewApprovalId!, operatorId: opA2.id, operatorLabel: 'opA2' });
    check('③⁗c 执行时重核凭据失败 → 审批落 FAILED', decideBreak.status === 'FAILED', JSON.stringify(decideBreak));
    const exBreakAfter = await prisma.reconException.findUnique({ where: { id: exBreak.id } });
    check('③⁗d 单子没有被关闭,仍是待复核', exBreakAfter?.status === 'PENDING_REVIEW', exBreakAfter?.status);
    // 恢复,避免污染后面的门槛还原判断(不影响清理,反正跑完整体删租户)。
    await prisma.reconMatch.update({ where: { id: rBreak.matchId }, data: { theirsAmountMinor: 4200n } });

    await updateTenantConfig(tenantA.id, (cfg) => { delete cfg.recon; }); // 还原默认门槛,别影响后面用例

    // ── ④ 六类拒绝 ────────────────────────────────────────────────────────────
    // 先把全部夹具(挂账单、订单、「已关」那一张的合法配对+关闭)造齐,再量「拒绝前后
    // 配对数/差错单数不变」——夹具本身的建单/配对是合法业务,不能算进「拒绝有没有副作用」。
    console.log('④ 拒绝:未入账 · 别的租户 · 已被配过 · 细类不适用 · 已关 · 币种不同');
    const exNotCredited = await mkSuspense(`nomatch-4a-${stamp}`, '100', 'CNY');
    const orderNotCredited = await mkOrder({ amount: '100', currency: 'CNY', status: 'CREATED' });
    const exWrongTenant = await mkSuspense(`nomatch-4b-${stamp}`, '100', 'CNY');
    const orderInB = await mkOrder({ amount: '100', currency: 'CNY', tenantId: tenantB.id, userId: playerB.id });
    const exAlreadyUsed = await mkSuspense(`nomatch-4c-${stamp}`, '100', 'CNY');
    const orderAwaiting = await mkOrder({ amount: '100', currency: 'CNY', status: 'CREATED' });
    const outAwaiting = await importSettlementStatement(
      { tenantId: tenantA.id, operatorId: operatorA.id, actorLabel: 'opA' },
      { channel: CHANNEL, fileSource: `bank-${stamp}-4d`, lines: [{ reference: orderAwaiting.id, amount: '100', currency: 'CNY' }] },
    );
    check('夹具:awaiting_credit 一条', outAwaiting.counts.AWAITING_CREDIT === 1, JSON.stringify(outAwaiting.counts));
    const exAwaiting = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, orderId: orderAwaiting.id, kind: 'awaiting_credit' } });
    const orderForKindTest = await mkOrder({ amount: '100', currency: 'CNY' });
    const exClosed = await mkSuspense(`nomatch-4e-${stamp}`, '100', 'CNY');
    const orderForClosedTest1 = await mkOrder({ amount: '100', currency: 'CNY' });
    await createManualMatch({ ...act(tenantA.id), exceptionId: exClosed.id, orderId: orderForClosedTest1.id }); // 合法配对(夹具)
    await closeException({ tenantId: tenantA.id, exceptionId: exClosed.id, reason: 'MANUALLY_MATCHED', note: '先关掉', actor: operatorA.id, actorLabel: 'opA' });
    const orderForClosedTest2 = await mkOrder({ amount: '100', currency: 'CNY' });
    const exCurrencyMismatch = await mkSuspense(`nomatch-4f-${stamp}`, '100', 'CNY');
    const orderUsd = await mkOrder({ amount: '20', currency: 'USD' });

    // 夹具造完,量一次「此刻」的配对数/差错单数——下面六次都是纯拒绝,一次都不该再变。
    const matchCountBefore4 = await prisma.reconMatch.count({ where: { tenantId: tenantA.id } });
    const exCountBefore4 = await prisma.reconException.count({ where: { tenantId: tenantA.id } });

    const fail4a = await thrown(() => createManualMatch({ ...act(tenantA.id), exceptionId: exNotCredited.id, orderId: orderNotCredited.id }));
    check('④a 订单未入账 → 拒绝', fail4a instanceof ReconMatchError && /还没有入账/.test(fail4a.message), fail4a?.message);

    const fail4b = await thrown(() => createManualMatch({ ...act(tenantA.id), exceptionId: exWrongTenant.id, orderId: orderInB.id }));
    check('④b 订单属于别的租户 → 拒绝', fail4b instanceof ReconMatchError && /不存在或不属于本租户/.test(fail4b.message), fail4b?.message);

    // 订单已被配过(用①里已经配过的 order1)
    const fail4c = await thrown(() => createManualMatch({ ...act(tenantA.id), exceptionId: exAlreadyUsed.id, orderId: order1.id }));
    check('④c 订单已被配过 → 拒绝', fail4c instanceof ReconMatchError && /已经被配对过/.test(fail4c.message), fail4c?.message);

    // 细类不适用(AWAITING_CREDIT 不在 MANUALLY_MATCHED 的 appliesToKinds 里)
    const fail4d = await thrown(() => createManualMatch({ ...act(tenantA.id), exceptionId: exAwaiting!.id, orderId: orderForKindTest.id }));
    check('④d 细类不适用「已人工配对」→ 拒绝', fail4d instanceof ReconMatchError && /不适用「已人工配对」/.test(fail4d.message), fail4d?.message);

    // 差错单已关(状态不是待处理/处理中)
    const fail4e = await thrown(() => createManualMatch({ ...act(tenantA.id), exceptionId: exClosed.id, orderId: orderForClosedTest2.id }));
    check('④e 差错单已关(不是待处理/处理中)→ 拒绝', fail4e instanceof ReconMatchError && /不是待处理\/处理中/.test(fail4e.message), fail4e?.message);

    // 币种不同一律拒绝
    const fail4f = await thrown(() => createManualMatch({ ...act(tenantA.id), exceptionId: exCurrencyMismatch.id, orderId: orderUsd.id }));
    check('④f 币种不同 → 拒绝', fail4f instanceof ReconMatchError && /币种不同一律拒绝/.test(fail4f.message), fail4f?.message);

    // 每种拒绝都不写配对、不开差额单
    const matchCountAfter4 = await prisma.reconMatch.count({ where: { tenantId: tenantA.id } });
    const exCountAfter4 = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
    check('④g 六种拒绝都没有写配对', matchCountAfter4 === matchCountBefore4, `${matchCountBefore4} → ${matchCountAfter4}`);
    check('④h 六种拒绝都没有开新的差错单', exCountAfter4 === exCountBefore4, `${exCountBefore4} → ${exCountAfter4}`);
    const rejectedAudits = await prisma.auditLog.count({ where: { tenantId: tenantA.id, action: 'recon.exception.match.rejected' } });
    check('④i 每次拒绝都写了 .rejected 审计(至少 6 条)', rejectedAudits >= 6, String(rejectedAudits));

    // ── ⑤ 重复配对同一订单:第二次被拒,累计不重复计算 ──────────────────────────
    console.log('⑤ 同一张单连点两次配对同一订单 → 第二次被拒');
    const ex5 = await mkSuspense(`nomatch-5-${stamp}`, '100', 'CNY');
    const order5 = await mkOrder({ amount: '100', currency: 'CNY' });
    const r5a = await createManualMatch({ ...act(tenantA.id), exceptionId: ex5.id, orderId: order5.id });
    check('⑤a 第一次配对成功', r5a.equal === true);
    const fail5b = await thrown(() => createManualMatch({ ...act(tenantA.id), exceptionId: ex5.id, orderId: order5.id }));
    check('⑤b 第二次(同一张单、同一订单)被拒', fail5b instanceof ReconMatchError && /已经被配对过/.test(fail5b.message), fail5b?.message);
    const matchesForEx5 = await prisma.reconMatch.count({ where: { tenantId: tenantA.id, exceptionId: ex5.id } });
    check('⑤c 只有一条配对记录,累计没有被算两遍', matchesForEx5 === 1, String(matchesForEx5));

    // ── ⑨ 并发:两张不同的挂账单同时配同一张订单 → 只有一个成功(返修①,并发竞态)────
    // 事务外的 `alreadyMatched` 只是快速失败,管不住两个请求同时通过检查窗口;
    // 靠事务内按订单维度的 advisory 锁串行化 + 锁内重查,断言恰好一个成功、订单只被配一次、
    // 没有多开差额单(两边金额故意相等,diffExceptionId 该恒为 null)。
    console.log('⑨ 并发下同一订单只能被配一次(pg_advisory_xact_lock 串行化)');
    const ex9a = await mkSuspense(`nomatch-9a-${stamp}`, '100', 'CNY');
    const ex9b = await mkSuspense(`nomatch-9b-${stamp}`, '100', 'CNY');
    const order9 = await mkOrder({ amount: '100', currency: 'CNY' });
    const [r9a, r9b] = await Promise.allSettled([
      createManualMatch({ ...act(tenantA.id), exceptionId: ex9a.id, orderId: order9.id }),
      createManualMatch({ ...act(tenantA.id), exceptionId: ex9b.id, orderId: order9.id }),
    ]);
    const succeeded9 = [r9a, r9b].filter((r) => r.status === 'fulfilled');
    const rejected9 = [r9a, r9b].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    check('⑨a 并发两次配同一订单,恰好一个成功', succeeded9.length === 1, JSON.stringify([r9a.status, r9b.status]));
    check(
      '⑨b 另一个被拒,原因是订单已被配过',
      rejected9.length === 1 && rejected9[0].reason instanceof ReconMatchError && /已经被配对过/.test(rejected9[0].reason.message),
      rejected9[0] ? String(rejected9[0].reason?.message) : '(没有任何一个被拒)',
    );
    const matchesForOrder9 = await prisma.reconMatch.count({ where: { tenantId: tenantA.id, oursRefs: { array_contains: [order9.id] } } });
    check('⑨c 配对表里这张订单只有 1 条(不是 0,也不是 2)', matchesForOrder9 === 1, String(matchesForOrder9));
    const diffExForOrder9 = await prisma.reconException.count({ where: { tenantId: tenantA.id, kind: 'amount_diff', orderId: order9.id } });
    check('⑨d 两边金额相等,没有被多开差额单', diffExForOrder9 === 0, String(diffExForOrder9));

    // ── ⑦ 隔离 ────────────────────────────────────────────────────────────────
    console.log('⑦ 隔离:A 的差错单配不到 B 的订单;A 调 B 租户差错单的配对接口 → 拒绝');
    const ex7 = await mkSuspense(`nomatch-7-${stamp}`, '100', 'CNY');
    const fail7a = await thrown(() => createManualMatch({ ...act(tenantA.id), exceptionId: ex7.id, orderId: orderInB.id }));
    check('⑦a A 租户的差错单配不到 B 租户的订单', fail7a instanceof ReconMatchError && /不存在或不属于本租户/.test(fail7a.message), fail7a?.message);
    const fail7b = await thrown(() => createManualMatch({ tenantId: tenantB.id, exceptionId: ex7.id, orderId: order5.id, actor: operatorA.id, actorLabel: 'opA(误用 B 租户调用)' }));
    check('⑦b 用 B 租户的 scope 调 A 租户的差错单 → 拒绝(查不到)', fail7b instanceof ReconMatchError && /不存在或不属于本租户/.test(fail7b.message), fail7b?.message);
  } finally {
    // no-op:本单没有用到审计失败注入,不需要复位
  }

  // ── 收尾:显式回查零残留 ─────────────────────────────────────────────────────
  console.log('收尾:删除夹具数据并回查残留');
  const allTenantIds = [tenantA.id, tenantB.id];
  await purgeTenants(allTenantIds);
  const leftoverMatch = await prisma.reconMatch.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverException = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverBatch = await prisma.settlementBatch.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverLine = await prisma.settlementLine.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverOrder = await prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a ReconMatch 零残留', leftoverMatch === 0, `实际 ${leftoverMatch}`);
  check('收尾b ReconException 零残留', leftoverException === 0, `实际 ${leftoverException}`);
  check('收尾c SettlementBatch 零残留', leftoverBatch === 0, `实际 ${leftoverBatch}`);
  check('收尾d SettlementLine 零残留', leftoverLine === 0, `实际 ${leftoverLine}`);
  check('收尾e DepositOrder 零残留', leftoverOrder === 0, `实际 ${leftoverOrder}`);
  check('收尾f 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T34 人工配对 E2E');
