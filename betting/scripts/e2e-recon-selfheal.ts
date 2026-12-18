// 系统自愈 · 服务层 E2E(betting_test 专用)。T37「待到账自愈」,战役「对账优化」。
//
// ── 它证明什么(T37 任务卡第 4 节「行为」1–10)────────────────────────────────────
// ① 待到账单 → 订单随后入账(用真实「确认到账」入口 `submitManualDeposit`,不绕账本)、
//    金额相等 → 跑一轮巡检 → 单子变「已自愈」,时间线有「系统重核一致」,审计有
//    `recon.exception.autocleared`;摘要 `selfHealed` 计入。
// ② 订单入账金额与流水不等 → 跑一轮 → 单子仍未关;时间线一条「自愈受阻:…」;
//    再跑一轮不重复写;摘要 `selfHealBlocked` 计入。
// ③ 订单仍未入账 → 跑一轮 → 单子不变、没有新笔记。
// ④ 挂账(`suspense`)、差额(`amount_diff`)单子 → 巡检不碰(状态、版本、笔记数前后一致)。
// ⑤ 处于待复核(`PENDING_REVIEW`)的待到账单 → 不碰。
// ⑥ 同一轮里自愈掉的单子,不出现在这一轮发出的升级/日汇总通知计数里 —— 断该单自己的
//    `notifiedAt`(全轮唯一会给 NORMAL/OPEN 单打上这个水位的是「一般单每日汇总」步骤)
//    在跑完整轮 `runReconExceptionEscalationSweep` 后仍为空。
// ⑦ 隔离:A 租户的待到账单,把订单号指向 B 租户的一张已入账订单(构造快照)→ blocked
//    (查不到本租户订单),B 的订单不被读成 A 的、不被动过。
// ⑧ 不动钱:巡检前后分录数、玩家余额、订单状态与 `creditedUsdCents` 完全不变(逐字段比,
//    分别围绕①自愈成功与②受阻两种路径各测一次)。
// ⑨ 单张出错不拖垮整轮:构造一张换算会抛错的单子(流水行与订单币种都改成没有静态汇率的
//    波动币 BTC,`usdRate` fail-closed 抛错、且没被 `gatherAwaitingCreditFacts` 内层
//    try/catch 挡住),同一轮里另一张健康的单子照常自愈。
// ⑩ 守卫:新文件 `reconExceptionSelfHealSpec.ts` 在 `test/reconExceptionImportGuard.test.ts`
//    的扫描面内(该文件用 `repoFiles(/^src\/lib\/reconException.*\.ts$/)` 动态取集合,不用
//    额外接线;运行 `npm test` 时 #6200 那条「不许 import 记账执行层」已覆盖它,见 PR 说明)。
// ⑪(返修一轮)取单游标分页:独立租户 C 里造 5 张待到账单——最早两张故意受阻(永远关不掉,
//    排在队首)、第三张仍未入账、最新两张金额对上(排在靠后的页)。用 `pageSize: 2` 跑一轮
//    (5 张候选、每页 2 张 → 要翻 3 页),断言最新两张真的被自愈了——不是被小页大小挡在
//    后面没扫到。这正是「按 firstSeenAt 升序 + 硬 take」旧写法会失败的场景:旧写法下
//    pageSize=2 只读第一页(两张受阻单),新单子永远排不到。
// ⑫(T8a 第③段)D01 `ours_missing`/`theirs_missing` 自愈判据,独立租户 D、真实加密充值夹具:
//    · ours_missing:链上有观测、我方没订单(用真实 D01 建单循环建单,与 `e2e-crypto-recon-d01.ts`
//      ②同一手法)→ 先判 not_yet(订单还没出现)→ 造一笔真实匹配的入账(`creditCryptoTransfer`,
//      D20 账本闭合天然对上)→ 判 heal;另一张同样先建单,再直接构造一笔"入账但没走账本"的
//      CREDITED 订单(与 `e2e-crypto-recon-d01.ts` ④ 同一手法)→ 判 blocked(D20 没闭合)。
//    · theirs_missing:我方有已入账订单、这一轮窗口链上没看到(同样用真实 D01 建单循环建单)→
//      对同一张单依次注入三种点查桩(`lookupFailed` → not_yet;`found 但不等额` → blocked;
//      `found 且等额` → heal),走一遍完整的状态机(`selfHealOpenExceptions` 新增的可选
//      `pointQuery` 注入口,与 `runD01ForTenantNetwork` 的 `opts.pointQuery` 同一注入口径)。
//    · D03 `theirs_missing` 不许被这份判据误愈:直接 `openOrRecur` 造一张 dimension='D03' 的
//      `theirs_missing`(与 sweepVerify.ts 建单同一维度),指向一笔真实存在、点查桩本该判"等额"
//      的订单——若判据按细类而不按维度过滤,这张单会被错误地自愈;断言它巍然不动
//      (`NEVER_SELF_HEAL_DIMENSIONS` 的证伪见 `test/reconExceptionSelfHealSpec.test.ts`,
//      这里补的是"接线接到了"这一层,不是纯层判定本身)。
//
// 全程自建租户(trackTenant),不碰共享夹具租户。self-heal 的入口按任务卡要求,行为①–⑤/⑦–⑨/⑪⑫
// 都用 `selfHealOpenExceptions({ now, tenantId })` 按夹具租户调用(避免 `betting_test` 共享库
// 上处理到别的会话夹具里的单子);只有行为⑥断言「不出现在通知计数里」需要跑整轮
// `runReconExceptionEscalationSweep`(全库,不传 tenantId)。
import { prisma } from '../src/lib/prisma';
import { importSettlementStatement } from '../src/lib/reconStatementImport';
import { openOrRecur } from '../src/lib/reconExceptions';
import { submitManualDeposit } from '../src/lib/manualDeposit';
import { selfHealOpenExceptions, runReconExceptionEscalationSweep } from '../src/lib/reconExceptionEscalate';
import { runD01ForTenantNetwork, type PointQuery } from '../src/lib/cryptoRecon';
import { recordRun, recordObservation } from '../src/lib/reconEvidence';
import { tenantDayStr } from '../src/lib/reconEvidenceSpec';
import { dimensionOf as chainDimensionOf } from '../src/lib/chainEvidenceSpec';
import { networkConfig } from '../src/lib/networks';
import { creditCryptoTransfer } from '../src/lib/deposits';
import { usdCentsFromBaseUnits } from '../src/lib/fundsMath';
import { runE2E, trackTenant, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

/** `ManualRunResult` 等结果里常带 BigInt(美元分),裸 `JSON.stringify` 会抛 —— 打日志前先转成字符串。 */
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

// ⑫ 用的加密充值常量,与 `e2e-crypto-recon-d01.ts` 同一网络(有稳定币静态汇率、测试环境常用)。
const D01_NETWORK = 'ARBITRUM_SEPOLIA' as const;
const D01_CHAIN_DIM = chainDimensionOf(D01_NETWORK);
const D01_TOKEN = networkConfig(D01_NETWORK).tokens[0];
const D01_CFG = networkConfig(D01_NETWORK);

/** ⑫ 用的 EVM 观测原始形状,与 `chainEvidenceEvm.ts` 写进 `ReconObservation.raw` 的字段一致
 *  (与 `e2e-crypto-recon-d01.ts` 的 `evmRaw` 同一形状,这里独立声明一份避免跨脚本依赖)。 */
function d01EvmRaw(args: { txHash: string; logIndex: number; from: string; to: string; baseUnits: bigint }) {
  return { transactionHash: args.txHash, logIndex: args.logIndex, from: args.from, to: args.to, value: args.baseUnits.toString(), token: D01_TOKEN.symbol };
}

async function main() {
  const stamp = Date.now();
  const CHANNEL = 'mock-fiat-bank';

  const tenantA = await prisma.tenant.create({ data: { slug: `e2e-t37-a-${stamp}`, name: 'T37 Self-Heal E2E A' } });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t37-b-${stamp}`, name: 'T37 Self-Heal E2E B' } });
  trackTenant(tenantB.id);
  // 行为⑪(取单分页)用的第三个独立租户——提前声明是为了让它在 try/finally 之外的收尾段也可见。
  const tenantC = await prisma.tenant.create({ data: { slug: `e2e-t37-c-${stamp}`, name: 'T37 Self-Heal E2E C(分页)' } });
  trackTenant(tenantC.id);
  // 行为⑫(D01 ours_missing/theirs_missing 自愈)用的第四个独立租户,需要开通加密充值——
  // 与前三个纯法币租户分开,避免互相干扰、也避免 D01 建单循环扫到别的行为造的夹具。
  const tenantD = await prisma.tenant.create({
    data: {
      slug: `e2e-t37-d-${stamp}`, name: 'T37 Self-Heal E2E D(D01 加密)', status: 'ACTIVE',
      config: { timezone: 0, custody: { enabled: [D01_NETWORK], evm: { verified: true } } },
    },
  });
  trackTenant(tenantD.id);

  const operatorA = await prisma.operator.create({
    data: { tenantId: tenantA.id, email: `t37-opA-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
  });
  const playerA = await prisma.user.create({ data: { tenantId: tenantA.id, username: `t37-playerA-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const playerB = await prisma.user.create({ data: { tenantId: tenantB.id, username: `t37-playerB-${stamp}`, passwordHash: 'x'.repeat(60) } });

  const actor = { tenantId: tenantA.id, operatorId: operatorA.id, actorLabel: 'opA' };

  async function mkOrder(over: {
    status?: 'CREATED' | 'CONFIRMING' | 'CREDITED' | 'EXPIRED' | 'FAILED' | 'REVERSED';
    currency?: string; amount?: string; creditedUsdCents?: bigint; tenantId?: string; userId?: string;
  }) {
    const status = over.status ?? 'CREATED';
    const currency = over.currency ?? 'CNY';
    const amount = over.amount ?? '100';
    return prisma.depositOrder.create({
      data: {
        tenantId: over.tenantId ?? tenantA.id, userId: over.userId ?? playerA.id, method: 'FIAT',
        channel: CHANNEL, status, requestedCurrency: currency, requestedAmount: amount,
        creditedUsdCents: over.creditedUsdCents ?? (status === 'CREDITED' ? BigInt(Math.round(Number(amount) * (currency === 'CNY' ? 14 : 100))) : 0n),
      },
    });
  }

  /** 用 T5 的导入产出一张待到账(AWAITING_CREDIT)差错单——引用订单自己的 id,得到真实的
   *  `theirsSnapshot.lines` 格式,不手搓快照。`ctx` 默认租户 A,行为⑪(独立租户 C)传自己的。 */
  async function mkAwaitingCredit(
    order: { id: string }, ref: string, amount: string, currency = 'CNY',
    ctx: { tenantId: string; operatorId: string } = { tenantId: tenantA.id, operatorId: operatorA.id },
  ) {
    const out = await importSettlementStatement(
      { tenantId: ctx.tenantId, operatorId: ctx.operatorId, actorLabel: 'opE2E' },
      { channel: CHANNEL, fileSource: `bank-${stamp}-${ref}`, lines: [{ reference: order.id, amount, currency }] },
    );
    check(`夹具:${ref} 产出一张待到账单`, out.counts.AWAITING_CREDIT === 1, j(out.counts));
    const ex = await prisma.reconException.findFirst({ where: { tenantId: ctx.tenantId, orderId: order.id, kind: 'awaiting_credit' } });
    if (!ex) throw new Error(`夹具建待到账单失败:${ref}`);
    return ex;
  }

  /** 挂账(SUSPENSE)差错单——外部项引用一个不存在的订单号(与 e2e-recon-match.ts 的 mkSuspense 同形)。 */
  async function mkSuspense(ref: string, amount: string, currency = 'CNY') {
    const out = await importSettlementStatement(
      { tenantId: tenantA.id, operatorId: operatorA.id, actorLabel: 'opA' },
      { channel: CHANNEL, fileSource: `bank-${stamp}-${ref}`, lines: [{ reference: ref, amount, currency }] },
    );
    check(`夹具:${ref} 产出一张挂账单`, out.counts.SUSPENSE === 1, j(out.counts));
    const ex = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D08', kind: 'suspense', dedupeKey: { contains: ref } } });
    if (!ex) throw new Error(`夹具建挂账单失败:${ref}`);
    return ex;
  }

  /** 金额不符(AMOUNT_MISMATCH)差错单——订单已入账,流水金额与入账金额不同。 */
  async function mkAmountDiff(ref: string, orderAmount: string, statementAmount: string, currency = 'CNY') {
    const order = await mkOrder({ amount: orderAmount, currency, status: 'CREDITED' });
    const out = await importSettlementStatement(
      { tenantId: tenantA.id, operatorId: operatorA.id, actorLabel: 'opA' },
      { channel: CHANNEL, fileSource: `bank-${stamp}-${ref}`, lines: [{ reference: order.id, amount: statementAmount, currency }] },
    );
    check(`夹具:${ref} 产出一张金额不符单`, out.counts.AMOUNT_MISMATCH === 1, j(out.counts));
    const ex = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, orderId: order.id, kind: 'amount_diff' } });
    if (!ex) throw new Error(`夹具建金额不符单失败:${ref}`);
    return ex;
  }

  async function snapshotBalances(tenantId: string): Promise<string> {
    const accounts = await prisma.account.findMany({ where: { tenantId, userId: { not: null } }, select: { id: true, balance: true } });
    return j(accounts.map((a) => [a.id, a.balance.toString()]).sort());
  }

  try {
    // ── ① 金额相等 → 真实入账 → 一轮巡检 → 自愈 ────────────────────────────────
    console.log('① 待到账 → 真实入账(金额相等)→ 一轮巡检 → 自动自愈');
    const order1 = await mkOrder({ amount: '100', currency: 'CNY' });
    const ex1 = await mkAwaitingCredit(order1, `selfheal-1-${stamp}`, '100', 'CNY');
    const credit1 = await submitManualDeposit(actor, { kind: 'confirm', orderId: order1.id, reason: 'E2E 确认到账(行为①)' });
    check('①a 真实入账成功(闸关着,直接执行)', credit1.pending === false, j(credit1));

    const journalBefore1 = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
    const balancesBefore1 = await snapshotBalances(tenantA.id);
    const orderBefore1 = await prisma.depositOrder.findUnique({ where: { id: order1.id }, select: { status: true, creditedUsdCents: true } });

    const heal1 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id });
    check('①b 摘要 healed=1(租户内只有这一张待到账单)', heal1.healed === 1, j(heal1));

    const ex1After = await prisma.reconException.findUnique({ where: { id: ex1.id } });
    check('①c 单子已自愈(AUTO_CLEARED)', ex1After?.status === 'AUTO_CLEARED', ex1After?.status);
    const note1 = await prisma.reconExceptionNote.findFirst({ where: { tenantId: tenantA.id, exceptionId: ex1.id, body: '系统重核一致,自动自愈' } });
    check('①d 时间线有「系统重核一致」', !!note1);
    const audit1 = await prisma.auditLog.count({ where: { tenantId: tenantA.id, action: 'recon.exception.autocleared', targetId: ex1.id } });
    check('①e 审计有 recon.exception.autocleared', audit1 >= 1, String(audit1));

    const journalAfter1 = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
    const balancesAfter1 = await snapshotBalances(tenantA.id);
    const orderAfter1 = await prisma.depositOrder.findUnique({ where: { id: order1.id }, select: { status: true, creditedUsdCents: true } });
    check('⑧a(围绕①)巡检本身不动钱:分录数不变', journalAfter1 === journalBefore1, `${journalBefore1} → ${journalAfter1}`);
    check('⑧b(围绕①)巡检本身不动钱:玩家账户余额逐个不变', balancesAfter1 === balancesBefore1);
    check('⑧c(围绕①)巡检本身不动钱:订单状态与 creditedUsdCents 不变',
      orderAfter1?.status === orderBefore1?.status && orderAfter1?.creditedUsdCents === orderBefore1?.creditedUsdCents);

    // ── ② 金额不等 → 受阻,笔记幂等 ──────────────────────────────────────────
    console.log('② 入账金额与流水不等 → 受阻,笔记幂等(再跑一轮不重复写)');
    const order2 = await mkOrder({ amount: '100', currency: 'CNY' });
    const ex2 = await mkAwaitingCredit(order2, `selfheal-2-${stamp}`, '100', 'CNY');
    const credit2 = await submitManualDeposit(actor, { kind: 'confirm', orderId: order2.id, reason: 'E2E 确认到账(行为②,金额不等)', receivedAmount: '80' });
    check('②a 真实入账成功', credit2.pending === false, j(credit2));

    const journalBefore2 = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
    const balancesBefore2 = await snapshotBalances(tenantA.id);
    const orderBefore2 = await prisma.depositOrder.findUnique({ where: { id: order2.id }, select: { status: true, creditedUsdCents: true } });

    const heal2a = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id });
    check('②b 摘要 blocked=1', heal2a.blocked === 1, j(heal2a));
    const ex2AfterA = await prisma.reconException.findUnique({ where: { id: ex2.id } });
    check('②c 单子仍未关(受阻不是自愈)', ex2AfterA?.status === 'OPEN' || ex2AfterA?.status === 'CLAIMED', ex2AfterA?.status);
    const notes2AfterA = await prisma.reconExceptionNote.findMany({ where: { tenantId: tenantA.id, exceptionId: ex2.id, body: { startsWith: '自愈受阻:' } } });
    check('②d 写了一条「自愈受阻」笔记', notes2AfterA.length === 1, String(notes2AfterA.length));
    check('②e 原因写明两边数(我方 1120 / 对方 1400)', /1120/.test(notes2AfterA[0]?.body ?? '') && /1400/.test(notes2AfterA[0]?.body ?? ''), notes2AfterA[0]?.body);

    // 第二轮:单子仍判「受阻」(摘要 blocked 仍计 1——它反映"这一轮判定为受阻的张数",
    // 不是"新写的笔记数"),但笔记不重复写(下面 ②g 单独验)。
    const heal2b = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id });
    check('②f 第二轮仍判受阻(摘要 blocked=1,判定本身没变)', heal2b.blocked === 1, j(heal2b));
    const notes2AfterB = await prisma.reconExceptionNote.findMany({ where: { tenantId: tenantA.id, exceptionId: ex2.id, body: { startsWith: '自愈受阻:' } } });
    check('②g 再跑一轮不重复写(原因不变)', notes2AfterB.length === 1, String(notes2AfterB.length));

    const journalAfter2 = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
    const balancesAfter2 = await snapshotBalances(tenantA.id);
    const orderAfter2 = await prisma.depositOrder.findUnique({ where: { id: order2.id }, select: { status: true, creditedUsdCents: true } });
    check('⑧d(围绕②)受阻同样不动钱:分录数在两轮巡检前后不变', journalAfter2 === journalBefore2, `${journalBefore2} → ${journalAfter2}`);
    check('⑧e(围绕②)受阻同样不动钱:玩家账户余额逐个不变', balancesAfter2 === balancesBefore2);
    check('⑧f(围绕②)受阻同样不动钱:订单状态与 creditedUsdCents 不变',
      orderAfter2?.status === orderBefore2?.status && orderAfter2?.creditedUsdCents === orderBefore2?.creditedUsdCents);

    // ── ③ 订单仍未入账 → 不变 ────────────────────────────────────────────────
    console.log('③ 订单仍未入账 → 巡检不动它,没有新笔记');
    const order3 = await mkOrder({ amount: '100', currency: 'CNY' }); // 仍是 CREATED
    const ex3 = await mkAwaitingCredit(order3, `selfheal-3-${stamp}`, '100', 'CNY');
    // 注意:租户里此刻还挂着②那张一直受阻的单(它状态仍是 OPEN,还会被这一轮扫到、
    // 继续判「受阻」),所以这里只断言 healed=0(没有任何单子在这一轮被新自愈)——
    // 不断言 blocked 的具体值,ex3 自己有没有被动过由下面 ③b/③c 逐字段核实。
    const heal3 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id });
    check('③a 摘要 healed=0(没有任何单子在这一轮被自愈)', heal3.healed === 0, j(heal3));
    const ex3After = await prisma.reconException.findUnique({ where: { id: ex3.id } });
    check('③b 状态 / 版本号不变', ex3After?.status === ex3.status && ex3After?.version === ex3.version,
      j({ before: [ex3.status, ex3.version], after: [ex3After?.status, ex3After?.version] }));
    const notes3 = await prisma.reconExceptionNote.count({ where: { tenantId: tenantA.id, exceptionId: ex3.id } });
    check('③c 没有新增笔记(仍只有「建单」那一条)', notes3 === 1, String(notes3));

    // ── ④ 挂账 / 差额单:巡检不碰 ─────────────────────────────────────────────
    console.log('④ 挂账(suspense)/ 差额(amount_diff)单子 → 巡检不碰');
    const exSuspense = await mkSuspense(`selfheal-4a-${stamp}`, '100', 'CNY');
    const exAmountDiff = await mkAmountDiff(`selfheal-4b-${stamp}`, '100', '50', 'CNY');
    const notesBefore4a = await prisma.reconExceptionNote.count({ where: { exceptionId: exSuspense.id } });
    const notesBefore4b = await prisma.reconExceptionNote.count({ where: { exceptionId: exAmountDiff.id } });
    await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id });
    const exSuspenseAfter = await prisma.reconException.findUnique({ where: { id: exSuspense.id } });
    const exAmountDiffAfter = await prisma.reconException.findUnique({ where: { id: exAmountDiff.id } });
    const notesAfter4a = await prisma.reconExceptionNote.count({ where: { exceptionId: exSuspense.id } });
    const notesAfter4b = await prisma.reconExceptionNote.count({ where: { exceptionId: exAmountDiff.id } });
    check('④a 挂账单状态/版本/笔记数不变',
      exSuspenseAfter?.status === exSuspense.status && exSuspenseAfter?.version === exSuspense.version && notesAfter4a === notesBefore4a,
      j({ before: [exSuspense.status, exSuspense.version, notesBefore4a], after: [exSuspenseAfter?.status, exSuspenseAfter?.version, notesAfter4a] }));
    check('④b 金额不符单状态/版本/笔记数不变',
      exAmountDiffAfter?.status === exAmountDiff.status && exAmountDiffAfter?.version === exAmountDiff.version && notesAfter4b === notesBefore4b,
      j({ before: [exAmountDiff.status, exAmountDiff.version, notesBefore4b], after: [exAmountDiffAfter?.status, exAmountDiffAfter?.version, notesAfter4b] }));

    // ── ⑤ 待复核的待到账单 → 不碰 ────────────────────────────────────────────
    console.log('⑤ 处于待复核(PENDING_REVIEW)的待到账单 → 巡检不碰');
    const order5 = await mkOrder({ amount: '100', currency: 'CNY' });
    const ex5 = await mkAwaitingCredit(order5, `selfheal-5-${stamp}`, '100', 'CNY');
    await prisma.reconException.update({ where: { id: ex5.id }, data: { status: 'PENDING_REVIEW' } });
    const ex5Before = (await prisma.reconException.findUnique({ where: { id: ex5.id } }))!;
    await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id });
    const ex5After = await prisma.reconException.findUnique({ where: { id: ex5.id } });
    check('⑤a 仍是待复核,版本不变', ex5After?.status === 'PENDING_REVIEW' && ex5After?.version === ex5Before.version,
      j({ before: ex5Before.version, after: ex5After?.version }));

    // ── ⑥ 同一轮自愈的单子不出现在这一轮的升级/日汇总通知计数里(要跑整轮)─────────
    console.log('⑥ 同一轮里自愈掉的单子,不出现在这一轮的升级/日汇总通知里(整轮巡检)');
    const order6 = await mkOrder({ amount: '100', currency: 'CNY' });
    const ex6 = await mkAwaitingCredit(order6, `selfheal-6-${stamp}`, '100', 'CNY');
    const credit6 = await submitManualDeposit(actor, { kind: 'confirm', orderId: order6.id, reason: 'E2E 确认到账(行为⑥)' });
    check('⑥a 真实入账成功', credit6.pending === false, j(credit6));
    check('⑥b 自愈前 notifiedAt 为空', (await prisma.reconException.findUnique({ where: { id: ex6.id } }))?.notifiedAt === null);

    const summary6 = await runReconExceptionEscalationSweep(new Date());
    check('⑥c 全库巡检里 selfHealed 至少 1(本单也在其中,`betting_test` 共享库可能还有别的会话在跑)', summary6.selfHealed >= 1, j(summary6));
    const ex6After = await prisma.reconException.findUnique({ where: { id: ex6.id } });
    check('⑥d 本单已自愈', ex6After?.status === 'AUTO_CLEARED', ex6After?.status);
    check('⑥e 本单的 notifiedAt 仍为空 —— 没被同一轮的「一般单每日汇总」步骤认领过', ex6After?.notifiedAt === null, String(ex6After?.notifiedAt));

    // ── ⑦ 隔离:A 的待到账单指向 B 的订单 ─────────────────────────────────────
    console.log('⑦ 隔离:A 的待到账单把订单号指向 B 的订单 → blocked(查不到本租户订单),B 的订单不被读成 A 的');
    const orderInB7 = await mkOrder({ amount: '100', currency: 'CNY', status: 'CREDITED', tenantId: tenantB.id, userId: playerB.id });
    const r7 = await openOrRecur({
      tenantId: tenantA.id, source: 'SYSTEM', dimension: 'D08', kind: 'awaiting_credit',
      dedupeKey: `D08:awaiting_credit:cross-${stamp}`, orderId: orderInB7.id,
      oursSnapshot: null, theirsSnapshot: { lines: [{ reference: 'x', lineId: 'nonexistent' }] },
      actor: null, actorLabel: '系统',
    });
    const ex7 = r7.exception;
    const heal7 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id });
    check('⑦a 摘要 blocked ≥ 1(本单计入)', heal7.blocked >= 1, j(heal7));
    const ex7After = await prisma.reconException.findUnique({ where: { id: ex7.id } });
    check('⑦b 单子仍未关(受阻,不是自愈)', ex7After?.status === 'OPEN', ex7After?.status);
    const note7 = await prisma.reconExceptionNote.findFirst({ where: { tenantId: tenantA.id, exceptionId: ex7.id, body: { startsWith: '自愈受阻:' } } });
    check('⑦c 受阻原因是「查不到本租户订单」', !!note7 && /不存在或不属于本租户/.test(note7.body), note7?.body);
    const orderInBAfter = await prisma.depositOrder.findUnique({ where: { id: orderInB7.id } });
    check('⑦d B 租户的订单没有被动过(状态/入账金额不变,没有被读成 A 的)',
      orderInBAfter?.status === 'CREDITED' && orderInBAfter?.creditedUsdCents === orderInB7.creditedUsdCents);

    // ── ⑨ 单张出错不拖垮整轮 ─────────────────────────────────────────────────
    console.log('⑨ 单张出错不拖垮整轮:构造一张换算会抛错的单子,同一轮里另一张健康的单子照常自愈');
    const orderErr = await mkOrder({ amount: '10', currency: 'CNY' });
    const exErr = await mkAwaitingCredit(orderErr, `selfheal-9-err-${stamp}`, '10', 'CNY');
    const linesErr = (exErr.theirsSnapshot as { lines: { lineId: string }[] }).lines;
    // 构造快照损坏:流水行与订单的币种都改成「没有静态汇率」的波动币(BTC)——两边一致能绕过
    // 「币种不同」的护栏,真正走到 fiatCreditUsd 才因 usdRate('BTC') fail-closed 抛错
    // (ADR-29,src/lib/CLAUDE.md「已知陷阱」:波动币没有默认汇率,取不到直接抛错不静默兜底;
    // 这条抛错没被 gatherAwaitingCreditFacts 里那层 try/catch 挡住 —— 那层只包住换算合计的
    // toMinorUnits,不包住 fiatCreditUsd 本身)。
    await prisma.settlementLine.update({ where: { id: linesErr[0].lineId }, data: { currency: 'BTC', amount: '0.001' } });
    await prisma.depositOrder.update({ where: { id: orderErr.id }, data: { status: 'CREDITED', creditedUsdCents: 100n, requestedCurrency: 'BTC' } });

    const orderGood9 = await mkOrder({ amount: '100', currency: 'CNY' });
    const exGood9 = await mkAwaitingCredit(orderGood9, `selfheal-9-good-${stamp}`, '100', 'CNY');
    const credit9 = await submitManualDeposit(actor, { kind: 'confirm', orderId: orderGood9.id, reason: 'E2E 确认到账(行为⑨对照组)' });
    check('⑨a 对照组真实入账成功', credit9.pending === false, j(credit9));

    const heal9 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id });
    check('⑨b 整轮没有抛出(函数正常返回,数字类型合理)', typeof heal9.healed === 'number' && typeof heal9.blocked === 'number', j(heal9));
    const exErrAfter = await prisma.reconException.findUnique({ where: { id: exErr.id } });
    check('⑨c 出错的那张单没被动过(仍是 OPEN)', exErrAfter?.status === 'OPEN', exErrAfter?.status);
    const notesErrAfter = await prisma.reconExceptionNote.count({ where: { tenantId: tenantA.id, exceptionId: exErr.id } });
    check('⑨d 出错的那张单没有新增笔记(仍只有「建单」那一条)', notesErrAfter === 1, String(notesErrAfter));
    const exGood9After = await prisma.reconException.findUnique({ where: { id: exGood9.id } });
    check('⑨e 同一轮里的另一张单照常自愈', exGood9After?.status === 'AUTO_CLEARED', exGood9After?.status);

    // ── ⑪ 取单游标分页:pageSize 小于候选数,靠后的页也要被处理到(返修一轮)────────
    console.log('⑪ 取单游标分页:pageSize=2、候选 5 张时,排在后面页的新单子照样被自愈');
    const operatorC = await prisma.operator.create({
      data: { tenantId: tenantC.id, email: `t37-opC-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
    });
    const playerC = await prisma.user.create({ data: { tenantId: tenantC.id, username: `t37-playerC-${stamp}`, passwordHash: 'x'.repeat(60) } });
    const actorC = { tenantId: tenantC.id, operatorId: operatorC.id, actorLabel: 'opC' };
    const ctxC = { tenantId: tenantC.id, operatorId: operatorC.id };

    // 最早两张(id 靠前,排在队首):入账金额与流水故意不等 → 永远受阻,关不掉。
    const orderOld1 = await mkOrder({ amount: '100', currency: 'CNY', tenantId: tenantC.id, userId: playerC.id });
    const exOld1 = await mkAwaitingCredit(orderOld1, `selfheal-11-old1-${stamp}`, '100', 'CNY', ctxC);
    await submitManualDeposit(actorC, { kind: 'confirm', orderId: orderOld1.id, reason: 'E2E 分页夹具(行为⑪,故意不等)', receivedAmount: '80' });
    const orderOld2 = await mkOrder({ amount: '100', currency: 'CNY', tenantId: tenantC.id, userId: playerC.id });
    const exOld2 = await mkAwaitingCredit(orderOld2, `selfheal-11-old2-${stamp}`, '100', 'CNY', ctxC);
    await submitManualDeposit(actorC, { kind: 'confirm', orderId: orderOld2.id, reason: 'E2E 分页夹具(行为⑪,故意不等)', receivedAmount: '80' });
    // 第三张:仍未入账 → not_yet,巡检不该碰它。
    const orderNotYet = await mkOrder({ amount: '100', currency: 'CNY', tenantId: tenantC.id, userId: playerC.id });
    const exNotYet = await mkAwaitingCredit(orderNotYet, `selfheal-11-notyet-${stamp}`, '100', 'CNY', ctxC);
    // 最新两张(id 靠后,排在第 2/3 页):金额对上 → 应该自愈。
    const orderNew1 = await mkOrder({ amount: '100', currency: 'CNY', tenantId: tenantC.id, userId: playerC.id });
    const exNew1 = await mkAwaitingCredit(orderNew1, `selfheal-11-new1-${stamp}`, '100', 'CNY', ctxC);
    await submitManualDeposit(actorC, { kind: 'confirm', orderId: orderNew1.id, reason: 'E2E 分页夹具(行为⑪,金额相等)' });
    const orderNew2 = await mkOrder({ amount: '100', currency: 'CNY', tenantId: tenantC.id, userId: playerC.id });
    const exNew2 = await mkAwaitingCredit(orderNew2, `selfheal-11-new2-${stamp}`, '100', 'CNY', ctxC);
    await submitManualDeposit(actorC, { kind: 'confirm', orderId: orderNew2.id, reason: 'E2E 分页夹具(行为⑪,金额相等)' });

    const heal11 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantC.id, pageSize: 2 });
    check('⑪a pageSize=2、5 张候选一轮扫完:healed=2(最新两张)', heal11.healed === 2, j(heal11));
    check('⑪b 同一轮 blocked=2(最早两张)', heal11.blocked === 2, j(heal11));
    check('⑪c 本轮没有撞分页硬上限', heal11.truncated === false, j(heal11));
    const exNew1After = await prisma.reconException.findUnique({ where: { id: exNew1.id } });
    const exNew2After = await prisma.reconException.findUnique({ where: { id: exNew2.id } });
    check('⑪d 排在第 2/3 页的新单子真的被自愈了(没被小 pageSize 挡在后面没扫到)',
      exNew1After?.status === 'AUTO_CLEARED' && exNew2After?.status === 'AUTO_CLEARED',
      j({ new1: exNew1After?.status, new2: exNew2After?.status }));
    const exOld1After = await prisma.reconException.findUnique({ where: { id: exOld1.id } });
    const exOld2After = await prisma.reconException.findUnique({ where: { id: exOld2.id } });
    check('⑪e 队首那两张受阻单没被误关', exOld1After?.status === 'OPEN' && exOld2After?.status === 'OPEN',
      j({ old1: exOld1After?.status, old2: exOld2After?.status }));
    const exNotYetAfter = await prisma.reconException.findUnique({ where: { id: exNotYet.id } });
    check('⑪f 未入账那张仍不变', exNotYetAfter?.status === 'OPEN' && exNotYetAfter?.version === exNotYet.version);

    // ── ⑫ D01 `ours_missing`/`theirs_missing` 自愈(T8a 第③段)──────────────────
    console.log('⑫ D01 ours_missing/theirs_missing 自愈判据(独立租户 D,真实加密充值夹具)');
    const playerD = await prisma.user.create({ data: { tenantId: tenantD.id, username: `t37-playerD-${stamp}`, passwordHash: 'x'.repeat(60) } });
    const depositAddrD = `0xdep${stamp}d`.toLowerCase();
    await prisma.depositAddress.create({ data: { tenantId: tenantD.id, userId: playerD.id, family: 'EVM', address: depositAddrD } });
    const windowD = tenantDayStr(new Date(), 0);
    await recordRun({
      tenantId: tenantD.id, dimension: D01_CHAIN_DIM, windowDate: windowD, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
      consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: new Date(), finishedAt: new Date(),
    });
    const mkTxD = (tag: string) => `0x${tag}${stamp}${Math.floor(Math.random() * 1e9).toString(16)}`.toLowerCase().padEnd(66, '0').slice(0, 66);
    const noPointQuery: PointQuery = async () => ({ lookupFailed: true }); // 建单阶段不该被点查到

    // ⑫a ours_missing → heal:链上有、我方没订单(用真实 D01 建单循环建出来)→ 订单还没出现时
    //    not_yet → 造一笔真实匹配的入账(D20 天然闭合)→ heal。
    const txOmHeal = mkTxD('omheal');
    await recordObservation({
      tenantId: tenantD.id, dimension: D01_CHAIN_DIM, windowDate: windowD, sourceKind: 'SAME_SOURCE',
      factKey: `${txOmHeal}:0`, raw: d01EvmRaw({ txHash: txOmHeal, logIndex: 0, from: '0xplayer', to: depositAddrD, baseUnits: 5_000_000n }),
    });
    const rOmHeal = await runD01ForTenantNetwork(tenantD, D01_NETWORK, windowD, { pointQuery: noPointQuery });
    check('⑫a 前置:ours_missing 建单成功', rOmHeal.builtExceptions >= 1, j(rOmHeal));
    const exOmHeal = await prisma.reconException.findFirst({ where: { tenantId: tenantD.id, dimension: 'D01', kind: 'ours_missing', chainRef: txOmHeal } });
    if (!exOmHeal) throw new Error('⑫a 夹具建单失败');
    const healOm1 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantD.id });
    check('⑫a1 订单还没出现 → not_yet(摘要里 healed/blocked 都不计入这张)', healOm1.healed === 0 && healOm1.blocked === 0, j(healOm1));
    const exOmHealMid = await prisma.reconException.findUnique({ where: { id: exOmHeal.id } });
    check('⑫a1′ 单子状态不变', exOmHealMid?.status === 'OPEN' && exOmHealMid?.version === exOmHeal.version);
    const orderOmHeal = await creditCryptoTransfer({
      network: D01_NETWORK, token: D01_TOKEN, txHash: txOmHeal, logIndex: 0, toAddress: depositAddrD,
      baseUnits: 5_000_000n, confirmations: D01_CFG.confirmations,
    });
    check('⑫a2 前置:迟到的订单已通过 creditCryptoTransfer 入账', orderOmHeal.status === 'credited', j(orderOmHeal));
    const healOm2 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantD.id });
    check('⑫a3 订单出现且 D20 天然闭合 → heal', healOm2.healed >= 1, j(healOm2));
    const exOmHealAfter = await prisma.reconException.findUnique({ where: { id: exOmHeal.id } });
    check('⑫a3′ 单子已自愈(AUTO_CLEARED)', exOmHealAfter?.status === 'AUTO_CLEARED', exOmHealAfter?.status);

    // ⑫b ours_missing → blocked:订单出现且已入账,但没有走账本(D20 没闭合,构造异常同
    //    `e2e-crypto-recon-d01.ts` ④手法)→ 不自愈。
    const txOmBlocked = mkTxD('omblocked');
    await recordObservation({
      tenantId: tenantD.id, dimension: D01_CHAIN_DIM, windowDate: windowD, sourceKind: 'SAME_SOURCE',
      factKey: `${txOmBlocked}:0`, raw: d01EvmRaw({ txHash: txOmBlocked, logIndex: 0, from: '0xplayer', to: depositAddrD, baseUnits: 6_000_000n }),
    });
    const rOmBlocked = await runD01ForTenantNetwork(tenantD, D01_NETWORK, windowD, { pointQuery: noPointQuery });
    check('⑫b 前置:ours_missing 建单成功', rOmBlocked.builtExceptions >= 1, j(rOmBlocked));
    const exOmBlocked = await prisma.reconException.findFirst({ where: { tenantId: tenantD.id, dimension: 'D01', kind: 'ours_missing', chainRef: txOmBlocked } });
    if (!exOmBlocked) throw new Error('⑫b 夹具建单失败');
    await prisma.depositOrder.create({
      data: {
        tenantId: tenantD.id, userId: playerD.id, method: 'CRYPTO', channel: D01_NETWORK.toLowerCase(),
        externalId: `${txOmBlocked}:0`, status: 'CREDITED', address: depositAddrD, network: D01_NETWORK,
        tokenContract: D01_TOKEN.contract, txHash: txOmBlocked, logIndex: 0, receivedBaseUnits: 6_000_000n,
        requestedCurrency: D01_TOKEN.symbol, requestedAmount: '6', confirmations: D01_CFG.confirmations,
        creditedUsdCents: usdCentsFromBaseUnits(6_000_000n, D01_TOKEN.decimals),
      },
    });
    const healOm3 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantD.id });
    check('⑫b1 订单已出现且已入账,但 D20 没闭合 → blocked', healOm3.blocked >= 1, j(healOm3));
    const exOmBlockedAfter = await prisma.reconException.findUnique({ where: { id: exOmBlocked.id } });
    check('⑫b1′ 单子仍未关(受阻)', exOmBlockedAfter?.status === 'OPEN', exOmBlockedAfter?.status);
    const noteOmBlocked = await prisma.reconExceptionNote.findFirst({
      where: { tenantId: tenantD.id, exceptionId: exOmBlocked.id, body: { startsWith: '自愈受阻:' } },
    });
    check('⑫b1″ 受阻原因是账本闭合没对上', !!noteOmBlocked && /账本闭合.*还没对上/.test(noteOmBlocked.body), noteOmBlocked?.body);

    // ⑫c theirs_missing:我方有已入账订单、这一轮窗口链上没看到(用真实 D01 建单循环建单)——
    //    对同一张单依次注入三种点查桩,走一遍完整状态机。
    const txTm = mkTxD('tm');
    const orderTm = await creditCryptoTransfer({
      network: D01_NETWORK, token: D01_TOKEN, txHash: txTm, logIndex: 0, toAddress: depositAddrD,
      baseUnits: 7_000_000n, confirmations: D01_CFG.confirmations,
    });
    check('⑫c 前置:订单已入账(链上这一轮窗口没有对应观测)', orderTm.status === 'credited', j(orderTm));
    const rTmBuild = await runD01ForTenantNetwork(tenantD, D01_NETWORK, windowD, { pointQuery: async () => ({ found: false }) });
    check('⑫c 前置:theirs_missing 建单成功', rTmBuild.builtExceptions >= 1, j(rTmBuild));
    const exTm = await prisma.reconException.findFirst({ where: { tenantId: tenantD.id, dimension: 'D01', kind: 'theirs_missing', orderId: orderTm.orderId ?? undefined } });
    if (!exTm) throw new Error('⑫c 夹具建单失败');

    // 注:这一步 tenantD 名下还有 ⑫b 留下的 exOmBlocked(仍 OPEN,受阻单每轮都会被重新判一次
    // 受阻、计入 `blocked`)——所以这里不断言聚合 `blocked===0`,只断言这张单本身(`exTm`)
    // 没被计成 heal、状态原样不动,受阻的贡献来自另一张单。
    const healTm1 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantD.id, pointQuery: async () => ({ lookupFailed: true }) });
    check('⑫c1 点查桩「查不了」→ not_yet(不计入 healed)', healTm1.healed === 0, j(healTm1));
    const exTmAfter1 = await prisma.reconException.findUnique({ where: { id: exTm.id } });
    check('⑫c1′ 单子状态不变', exTmAfter1?.status === 'OPEN' && exTmAfter1?.version === exTm.version);

    const healTm2 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantD.id, pointQuery: async () => ({ found: true, equalAmount: false }) });
    check('⑫c2 点查桩「点到但金额不等」→ blocked', healTm2.blocked >= 1, j(healTm2));
    const exTmAfter2 = await prisma.reconException.findUnique({ where: { id: exTm.id } });
    check('⑫c2′ 单子仍未关(受阻)', exTmAfter2?.status === 'OPEN', exTmAfter2?.status);
    const noteTm = await prisma.reconExceptionNote.findFirst({
      where: { tenantId: tenantD.id, exceptionId: exTm.id, body: { startsWith: '自愈受阻:' } }, orderBy: { createdAt: 'desc' },
    });
    check('⑫c2″ 受阻原因是金额不一致', !!noteTm && /金额与订单不一致/.test(noteTm.body), noteTm?.body);

    const healTm3 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantD.id, pointQuery: async () => ({ found: true, equalAmount: true }) });
    check('⑫c3 点查桩「点到且等额」→ heal', healTm3.healed >= 1, j(healTm3));
    const exTmAfter3 = await prisma.reconException.findUnique({ where: { id: exTm.id } });
    check('⑫c3′ 单子已自愈(AUTO_CLEARED)', exTmAfter3?.status === 'AUTO_CLEARED', exTmAfter3?.status);

    // ⑫d D03 `theirs_missing` 不许被这份判据误愈(与 sweepVerify.ts 建单同一维度)——直接
    //    `openOrRecur` 造一张,指向一笔"点查桩本该判等额"的真实订单;判据必须按维度过滤,
    //    不能整个细类一起放开(`NEVER_SELF_HEAL_DIMENSIONS`,证伪见纯层单测)。
    const txD03 = mkTxD('d03');
    const orderD03 = await creditCryptoTransfer({
      network: D01_NETWORK, token: D01_TOKEN, txHash: txD03, logIndex: 0, toAddress: depositAddrD,
      baseUnits: 8_000_000n, confirmations: D01_CFG.confirmations,
    });
    check('⑫d 前置:订单已入账', orderD03.status === 'credited', j(orderD03));
    const rD03 = await openOrRecur({
      tenantId: tenantD.id, source: 'SYSTEM', dimension: 'D03', kind: 'theirs_missing',
      dedupeKey: `D03:theirs_missing:${txD03}`, orderId: orderD03.orderId, oursSnapshot: {}, theirsSnapshot: {},
      actor: null, actorLabel: '系统(D03 归集核对,E2E 夹具)',
    });
    const exD03 = rD03.exception;
    // 点查桩对这笔交易本该判"等额"(若维度过滤失效,会被错误地判 heal)——同一个 pointQuery
    // 函数里对 ⑫c 那笔仍答"没点过"(不该在这一步被误调,虽然 ⑫c 已经关了不会再被扫到)。
    const healD03 = await selfHealOpenExceptions({
      now: new Date(), tenantId: tenantD.id, pointQuery: async () => ({ found: true, equalAmount: true }),
    });
    check('⑫d1 D03 的 theirs_missing 不计入 healed(维度过滤生效)', healD03.healed === 0, j(healD03));
    const exD03After = await prisma.reconException.findUnique({ where: { id: exD03.id } });
    check('⑫d1′ D03 单子仍是 OPEN,没被误愈', exD03After?.status === 'OPEN', exD03After?.status);
  } finally {
    // no-op:本单没有用到审计失败注入,不需要复位
  }

  // ── 收尾:显式回查零残留 ─────────────────────────────────────────────────────
  console.log('收尾:删除夹具数据并回查残留');
  const allTenantIds = [tenantA.id, tenantB.id, tenantC.id, tenantD.id];
  await purgeTenants(allTenantIds);
  const leftoverException = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverNote = await prisma.reconExceptionNote.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverBatch = await prisma.settlementBatch.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverLine = await prisma.settlementLine.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverOrder = await prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverObs = await prisma.reconObservation.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverRun = await prisma.reconRun.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverAddr = await prisma.depositAddress.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a ReconException 零残留', leftoverException === 0, `实际 ${leftoverException}`);
  check('收尾b ReconExceptionNote 零残留', leftoverNote === 0, `实际 ${leftoverNote}`);
  check('收尾c SettlementBatch 零残留', leftoverBatch === 0, `实际 ${leftoverBatch}`);
  check('收尾d SettlementLine 零残留', leftoverLine === 0, `实际 ${leftoverLine}`);
  check('收尾e DepositOrder 零残留', leftoverOrder === 0, `实际 ${leftoverOrder}`);
  check('收尾g(⑫)ReconObservation 零残留', leftoverObs === 0, `实际 ${leftoverObs}`);
  check('收尾h(⑫)ReconRun 零残留', leftoverRun === 0, `实际 ${leftoverRun}`);
  check('收尾i(⑫)DepositAddress 零残留', leftoverAddr === 0, `实际 ${leftoverAddr}`);
  check('收尾f 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T37 系统自愈 E2E');
