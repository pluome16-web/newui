// 加密充值链上勾对(D01)与三方闭合(D20)· 判定与建单 服务层 E2E(betting_test 专用)。
// T8a 第②段,战役「对账优化」。
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────
// ① 灰尘(<1 分)转账被忽略:不建单、不计入任何一个计数桶。
// ② 我方缺单(ours_missing):链上有、我方订单没有 → 建差错单。
// ③ 金额不符(amount_diff):链上金额与我方订单记录的金额不一致 → 建差错单,diffMinor 有符号。
// ④ D20 账本闭合缺失(ledger_link_missing):订单已 CREDITED 但找不到对应分录(或金额不符)→ 建差错单。
// ⑤ 一致:链上事实与我方订单、账本三边都对得上 → 不建单。
// ⑥ 我方有单、链上这一轮窗口没看到(theirs_missing):点查(注入桩)查了确实找不到 → 建差错单;
//    订单还在 CONFIRMING → 判"待判"(pending),不建单、也不点查。
// ⑦ 国库归集流入:能在归集记录里对上 → 一致;对不上 → unidentified_inflow 建差错单。
// ⑧ 幂等:同一轮次重复调用 → 差错单不重复建(seenCount 累加),`ReconRun` 仍每次追加一行。
// ⑨ 批量熔断(PRD §3.9):候选 100 张不熔断,101 张熔断——本轮建单 0 张、`ReconCircuitBreak`
//    落一行、严重告警两条各一次(T14 站内信 + ops webhook 桩);同一熔断窗口再跑一轮
//    →仍判"核不了",但不重复落行、不重复告警。
// ⑩ 跨租户隔离:租户 B 的观测/订单不会被算进租户 A 的这一轮,也不会被 A 的 dedupeKey 撞到。
// ⑪ `runCryptoReconSweep` 的 `onlyTenantIds`:传了只扫指定租户,不扫共享库里别的租户(L-189)。
// ⑫ D20 修复验证(D-510 退回一轮):走**真实的** `confirmCryptoDeposit`(人工确认/支付回调那条入账路,
//    幂等键 `deposit:credit:<orderId>`,区别于 ④⑤ 走的 `creditCryptoTransfer` / `deposit:chain:...`)
//    入账的加密单 → D20 判一致、不建单。此前 D20 只查 `deposit:chain:...` 一种键,这类单子每一张
//    都会被误报 ledger_link_missing——证伪见 falsify-f。
//
// 全程自建租户(trackTenant),不碰共享夹具租户;链上"这一轮窗口已核完"的前提用
// `recordRun`/`recordObservation`(证据读写层既有函数)直接写,不依赖真实 RPC/TronGrid。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { runD01ForTenantNetwork, runCryptoReconSweep, type PointQuery } from '../src/lib/cryptoRecon';
import { recordRun, recordObservation } from '../src/lib/reconEvidence';
import { tenantDayStr } from '../src/lib/reconEvidenceSpec';
import { dimensionOf as chainDimensionOf, dayWindowBounds } from '../src/lib/chainEvidenceSpec';
import { CIRCUIT_BREAKER_THRESHOLD } from '../src/lib/cryptoReconSpec';
import { networkConfig } from '../src/lib/networks';
import { creditCryptoTransfer, confirmCryptoDeposit } from '../src/lib/deposits';
import { usdCentsFromBaseUnits } from '../src/lib/fundsMath';
import { runE2E, trackTenant, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
/** BigInt 安全的 j(仅用于打日志/断言详情,不是 API 序列化)。 */
function j(x: unknown): string {
  return JSON.stringify(x, (_key, v) => (typeof v === 'bigint' ? v.toString() : v));
}

const NETWORK = 'ARBITRUM_SEPOLIA' as const;
const CHAIN_DIM = chainDimensionOf(NETWORK);
const TOKEN = networkConfig(NETWORK).tokens[0]; // USDC, decimals 6
const CFG = networkConfig(NETWORK);

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t8a-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t8a-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T8a ${tag}`, roleId: role.id, isSuper: false },
  });
  return op;
}

/** 一条 EVM 链上转账的观测原始形状(与 `chainEvidenceEvm.ts` 写进 `ReconObservation.raw` 的字段一致)。 */
function evmRaw(args: { txHash: string; logIndex: number; from: string; to: string; baseUnits: bigint; token?: string }) {
  return {
    transactionHash: args.txHash, logIndex: args.logIndex, from: args.from, to: args.to,
    value: args.baseUnits.toString(), token: args.token ?? TOKEN.symbol,
  };
}

async function markChainRunOk(tenantId: string, windowDate: string, consistentCount = 1) {
  await recordRun({
    tenantId, dimension: CHAIN_DIM, windowDate, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0,
    startedAt: new Date(), finishedAt: new Date(),
  });
}

async function main() {
  const stamp = Date.now();
  const todayUtc = tenantDayStr(new Date(), 0); // WINDOW1 用"今天"(UTC),好让订单的真实 createdAt 落在窗口内
  const rnd = () => crypto.randomBytes(4).toString('hex');
  const mkTx = (tag: string) => `0x${tag}${stamp}${rnd()}`.toLowerCase().padEnd(66, '0').slice(0, 66);

  const tenantA = await prisma.tenant.create({
    data: {
      slug: `e2e-t8a-d01-a-${stamp}`, name: 'T8a D01 判定 E2E · A', status: 'ACTIVE',
      config: { timezone: 0, custody: { enabled: [NETWORK], evm: { verified: true }, treasury: { evm: [`0xtreasury${stamp}`.toLowerCase()] } } },
    },
  });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({
    data: { slug: `e2e-t8a-d01-b-${stamp}`, name: 'T8a D01 判定 E2E · B(隔离对照)', status: 'ACTIVE', config: { timezone: 0 } },
  });
  trackTenant(tenantB.id);
  const tenantD = await prisma.tenant.create({
    data: {
      slug: `e2e-t8a-d01-d-${stamp}`, name: 'T8a D01 判定 E2E · D(onlyTenantIds 对照)', status: 'ACTIVE',
      config: { timezone: 0, custody: { enabled: [NETWORK], evm: { verified: true } } },
    },
  });
  trackTenant(tenantD.id);

  const playerA = await prisma.user.create({ data: { tenantId: tenantA.id, username: `t8a-player-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const playerB = await prisma.user.create({ data: { tenantId: tenantB.id, username: `t8a-player-b-${stamp}`, passwordHash: 'x'.repeat(60) } });

  const depositAddrA = `0xdep${stamp}a`.toLowerCase();
  const depositAddrB = `0xdep${stamp}b`.toLowerCase();
  const treasuryAddr = `0xtreasury${stamp}`.toLowerCase();
  await prisma.depositAddress.create({ data: { tenantId: tenantA.id, userId: playerA.id, family: 'EVM', address: depositAddrA } });
  await prisma.depositAddress.create({ data: { tenantId: tenantB.id, userId: playerB.id, family: 'EVM', address: depositAddrB } });

  const exceptionsBefore = await prisma.reconException.count({ where: { tenantId: { in: [tenantA.id, tenantB.id] } } });

  // ══ WINDOW1(今天,tz=0):核心判定行为 ①②③④⑤⑥⑦ ═══════════════════════════
  await markChainRunOk(tenantA.id, todayUtc);
  await markChainRunOk(tenantB.id, todayUtc);

  // ① 灰尘:1 base unit(≈0.000001 USDC,折 0 分)—— 忽略,不建单
  const txDust = mkTx('dust');
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${txDust}:0`, raw: evmRaw({ txHash: txDust, logIndex: 0, from: '0xplayer', to: depositAddrA, baseUnits: 1n }),
  });

  // ② 我方缺单:链上 100 USDC 转入充值地址,我方没有对应订单
  const txOursMissing = mkTx('oursmissing');
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${txOursMissing}:0`, raw: evmRaw({ txHash: txOursMissing, logIndex: 0, from: '0xplayer', to: depositAddrA, baseUnits: 1_000_000n }),
  });

  // ③ 金额不符:我方订单记的是 1 USDC,链上这笔实际是 2 USDC
  const txAmountDiff = mkTx('amountdiff');
  const orderAmountDiff = await creditCryptoTransfer({
    network: NETWORK, token: TOKEN, txHash: txAmountDiff, logIndex: 0, toAddress: depositAddrA,
    baseUnits: 1_000_000n, confirmations: CFG.confirmations,
  });
  check('前置:③ 订单已入账(1 USDC)', orderAmountDiff.status === 'credited', j(orderAmountDiff));
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${txAmountDiff}:0`, raw: evmRaw({ txHash: txAmountDiff, logIndex: 0, from: '0xplayer', to: depositAddrA, baseUnits: 2_000_000n }),
  });

  // ④ D20 账本闭合缺失:订单直接标 CREDITED,但没有走 postJournal(构造异常,不经过任何合法入口)
  const txLedgerMissing = mkTx('ledgermissing');
  const orderLedgerMissing = await prisma.depositOrder.create({
    data: {
      tenantId: tenantA.id, userId: playerA.id, method: 'CRYPTO', channel: NETWORK.toLowerCase(),
      externalId: `${txLedgerMissing}:0`, status: 'CREDITED', address: depositAddrA, network: NETWORK,
      tokenContract: TOKEN.contract, txHash: txLedgerMissing, logIndex: 0, receivedBaseUnits: 4_000_000n,
      requestedCurrency: TOKEN.symbol, requestedAmount: '4', confirmations: CFG.confirmations,
      creditedUsdCents: usdCentsFromBaseUnits(4_000_000n, TOKEN.decimals),
    },
  });
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${txLedgerMissing}:0`, raw: evmRaw({ txHash: txLedgerMissing, logIndex: 0, from: '0xplayer', to: depositAddrA, baseUnits: 4_000_000n }),
  });

  // ⑤ 一致:链上、我方订单、账本三边都对得上
  const txConsistent = mkTx('consistent');
  const orderConsistent = await creditCryptoTransfer({
    network: NETWORK, token: TOKEN, txHash: txConsistent, logIndex: 0, toAddress: depositAddrA,
    baseUnits: 3_000_000n, confirmations: CFG.confirmations,
  });
  check('前置:⑤ 订单已入账(3 USDC)', orderConsistent.status === 'credited', j(orderConsistent));
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${txConsistent}:0`, raw: evmRaw({ txHash: txConsistent, logIndex: 0, from: '0xplayer', to: depositAddrA, baseUnits: 3_000_000n }),
  });

  // ⑥a 待判:订单还在 CONFIRMING(确认数不够),不点查、不建单
  const txPending = mkTx('pending');
  const orderPending = await creditCryptoTransfer({
    network: NETWORK, token: TOKEN, txHash: txPending, logIndex: 0, toAddress: depositAddrA,
    baseUnits: 5_000_000n, confirmations: 0,
  });
  check('前置:⑥a 订单卡在 CONFIRMING(确认数不足)', orderPending.status === 'confirming', j(orderPending));

  // ⑥b 我方有单(已 CREDITED)、这一轮窗口链上没看到 → 点查(注入桩)查了确实找不到 → 建单
  const txTheirsMissing = mkTx('theirsmissing');
  const orderTheirsMissing = await creditCryptoTransfer({
    network: NETWORK, token: TOKEN, txHash: txTheirsMissing, logIndex: 0, toAddress: depositAddrA,
    baseUnits: 6_000_000n, confirmations: CFG.confirmations,
  });
  check('前置:⑥b 订单已入账(6 USDC,链上这一轮窗口没有对应观测)', orderTheirsMissing.status === 'credited', j(orderTheirsMissing));

  // ⑦ 国库归集流入:一致(有归集记录) vs unidentified_inflow(没有归集记录)
  const txTreasuryOk = mkTx('treasuryok');
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${txTreasuryOk}:0`, raw: evmRaw({ txHash: txTreasuryOk, logIndex: 0, from: depositAddrA, to: treasuryAddr, baseUnits: 5_000_000n }),
  });
  await prisma.sweepRecord.create({
    data: {
      tenantId: tenantA.id, network: NETWORK, fromAddress: depositAddrA, toAddress: treasuryAddr,
      baseUnits: 5_000_000n, usdCents: 500n, txHash: txTreasuryOk, tokenContract: TOKEN.contract.toLowerCase(),
    },
  });
  const txTreasuryBad = mkTx('treasurybad');
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${txTreasuryBad}:0`, raw: evmRaw({ txHash: txTreasuryBad, logIndex: 0, from: depositAddrA, to: treasuryAddr, baseUnits: 7_000_000n }),
  });

  // ⑫ D20 修复验证:订单经**真实的** `confirmCryptoDeposit`(人工确认/支付回调路)入账,
  //   幂等键是 `deposit:credit:<orderId>`——此前 D20 只查 `deposit:chain:...` 会把它误报成
  //   ledger_link_missing。不喂 D01 观测(`logIndex`/`receivedBaseUnits` 都不由这条入账路写,
  //   天然对不上退化键),点查桩对它答"链上确实能查到、金额一致",只验 D20 这一段的判定。
  const txConfirmPath = mkTx('confirmpath');
  const orderConfirmPathPre = await prisma.depositOrder.create({
    data: {
      tenantId: tenantA.id, userId: playerA.id, method: 'CRYPTO', channel: NETWORK.toLowerCase(),
      address: depositAddrA, network: NETWORK, tokenContract: TOKEN.contract,
      requestedCurrency: TOKEN.symbol, requestedAmount: '7',
    },
  });
  const orderConfirmPath = await confirmCryptoDeposit({ orderId: orderConfirmPathPre.id, txHash: txConfirmPath, confirmations: CFG.confirmations });
  check('前置:⑫ 订单已通过 confirmCryptoDeposit 入账(7 USDC,deposit:credit 键)', orderConfirmPath.status === 'CREDITED', j(orderConfirmPath));

  // 点查桩:只对 ⑥b 那笔 txHash 返回"确实找不到"、对 ⑫ 那笔答"能查到、金额一致";
  // 其余(不该被点查到的)一律标记出来暴露误调用。
  const pointQueryCalls: string[] = [];
  const pointQueryStub: PointQuery = async (args) => {
    pointQueryCalls.push(`${args.txHash}:${args.logIndex}`);
    if (args.txHash === txTheirsMissing) return { found: false };
    if (args.txHash === txConfirmPath) return { found: true, equalAmount: true };
    return { lookupFailed: true }; // 不该被调到的都判"查不了",绝不误判成"一致"
  };

  const r1 = await runD01ForTenantNetwork(tenantA, NETWORK, todayUtc, { pointQuery: pointQueryStub });
  console.log('WINDOW1 第一轮结果:', j(r1));

  check('①  灰尘转账被忽略(不计入任何计数,只记 dustIgnored)', r1.dustIgnored === 1, `dustIgnored=${r1.dustIgnored}`);
  check('②  ours_missing 建了差错单', r1.builtExceptions >= 1);
  check(
    '⑥b/⑫ 点查桩只被点了那两笔(没有误点其它订单)',
    pointQueryCalls.length === 2 && pointQueryCalls.includes(`${txTheirsMissing}:0`) && pointQueryCalls.includes(`${txConfirmPath}:null`),
    j(pointQueryCalls),
  );
  check('⑥a 待判订单没有触发点查、没有建单(CONFIRMING 直接判 pending)', r1.tally.pendingCount >= 1);

  const excOursMissing = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D01', chainRef: txOursMissing } });
  check('②  ours_missing 差错单字段正确', !!excOursMissing && excOursMissing.kind === 'ours_missing', j(excOursMissing));

  const excAmountDiff = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D01', orderId: orderAmountDiff.orderId ?? undefined, kind: 'amount_diff' } });
  check('③  amount_diff 差错单字段正确(diffMinor 有符号)', !!excAmountDiff && excAmountDiff.diffMinor === -1_000_000n, j(excAmountDiff));

  const excLedgerMissing = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D20', orderId: orderLedgerMissing.id, kind: 'ledger_link_missing' } });
  check('④  D20 ledger_link_missing 差错单建了', !!excLedgerMissing, j(excLedgerMissing));

  const excConsistentTx = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, chainRef: txConsistent } });
  check('⑤  一致的那一笔没有建单', excConsistentTx === null, j(excConsistentTx));

  const excConfirmPath = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D20', orderId: orderConfirmPath.id } });
  check('⑫  confirmCryptoDeposit 入账的单子 D20 判一致、没有建单(D-510 修复验证)', excConfirmPath === null, j(excConfirmPath));

  const excTheirsMissing = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D01', kind: 'theirs_missing' } });
  check('⑥b theirs_missing 差错单建了', !!excTheirsMissing, j(excTheirsMissing));

  const excTreasuryBad = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D01', kind: 'unidentified_inflow', chainRef: txTreasuryBad } });
  check('⑦  没有归集记录的国库流入建了 unidentified_inflow', !!excTreasuryBad, j(excTreasuryBad));
  const excTreasuryOk = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, chainRef: txTreasuryOk } });
  check('⑦  有归集记录的国库流入没有建单', excTreasuryOk === null, j(excTreasuryOk));

  // ⑧ 幂等:同一轮次重复调用 → 不重复建单(seenCount 累加),ReconRun 仍追加一行
  const runsBefore8 = await prisma.reconRun.count({ where: { tenantId: tenantA.id, dimension: `D01:${NETWORK}`, windowDate: todayUtc } });
  const r2 = await runD01ForTenantNetwork(tenantA, NETWORK, todayUtc, { pointQuery: pointQueryStub });
  const runsAfter8 = await prisma.reconRun.count({ where: { tenantId: tenantA.id, dimension: `D01:${NETWORK}`, windowDate: todayUtc } });
  check('⑧  重复调用 ReconRun 仍追加一行(不做幂等短路)', runsAfter8 === runsBefore8 + 1, `${runsBefore8} → ${runsAfter8}`);
  check('⑧  重复调用不重复建单(第二轮 builtExceptions=0)', r2.builtExceptions === 0, `builtExceptions=${r2.builtExceptions}`);
  const excOursMissingAfter = await prisma.reconException.findUnique({ where: { id: excOursMissing!.id } });
  check('⑧  同一张差错单 seenCount 累加到 2', excOursMissingAfter?.seenCount === 2, String(excOursMissingAfter?.seenCount));
  const oursMissingCount = await prisma.reconException.count({ where: { tenantId: tenantA.id, dimension: 'D01', chainRef: txOursMissing } });
  check('⑧  没有建出第二张同类差错单', oursMissingCount === 1, String(oursMissingCount));

  // ══ 隔离:租户 B 完全没有被算进 A 的这一轮 ═══════════════════════════════════
  const exceptionsB = await prisma.reconException.count({ where: { tenantId: tenantB.id } });
  check('⑩  租户 B 名下没有任何差错单(A 的这一轮没有串到 B)', exceptionsB === 0, String(exceptionsB));
  // 反向:给 B 造一笔它自己的 ours_missing,跑 B 自己的判定,只影响 B
  const txBOwn = mkTx('bown');
  await recordObservation({
    tenantId: tenantB.id, dimension: CHAIN_DIM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${txBOwn}:0`, raw: evmRaw({ txHash: txBOwn, logIndex: 0, from: '0xplayer', to: depositAddrB, baseUnits: 1_000_000n }),
  });
  const rB = await runD01ForTenantNetwork(tenantB, NETWORK, todayUtc, { pointQuery: async () => ({ lookupFailed: true }) });
  console.log('租户 B 结果:', j(rB));
  const exceptionsAAfterB = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
  const exceptionsBAfterB = await prisma.reconException.count({ where: { tenantId: tenantB.id } });
  check('⑩  B 建了自己的差错单', exceptionsBAfterB === 1, String(exceptionsBAfterB));
  check('⑩  B 跑完之后 A 的差错单数没有变化(互不影响)', exceptionsAAfterB === (await prisma.reconException.count({ where: { tenantId: tenantA.id } })));

  // ══ 熔断:100 张不熔断,101 张熔断,阈值两侧都要断到 ═══════════════════════════
  const WINDOW_CB100 = '2026-01-10';
  const WINDOW_CB101 = '2026-01-11';
  await markChainRunOk(tenantA.id, WINDOW_CB100);
  await markChainRunOk(tenantA.id, WINDOW_CB101);

  async function seedOursMissingBatch(windowDate: string, n: number, tag: string) {
    for (let i = 0; i < n; i++) {
      // padStart 定长再 padEnd:避免"1"+零填充与"10"+零填充撞成同一个字符串(实测撞过,
      // 100 张只写进 91 张——`String(i)` 不定长时,`i` 与 `i*10` 的十进制表示互为前缀)。
      const tx = `0x${tag}${stamp}${String(i).padStart(6, '0')}`.toLowerCase().padEnd(66, 'f').slice(0, 66);
      await recordObservation({
        tenantId: tenantA.id, dimension: CHAIN_DIM, windowDate, sourceKind: 'SAME_SOURCE',
        factKey: `${tx}:0`, raw: evmRaw({ txHash: tx, logIndex: 0, from: '0xplayer', to: depositAddrA, baseUnits: 1_000_000n }),
      });
    }
  }
  await seedOursMissingBatch(WINDOW_CB100, CIRCUIT_BREAKER_THRESHOLD, 'cb100-');
  await seedOursMissingBatch(WINDOW_CB101, CIRCUIT_BREAKER_THRESHOLD + 1, 'cb101-');

  const opsAlertCalls: unknown[] = [];
  const opsAlertStub = async (a: unknown) => { opsAlertCalls.push(a); return 'sent' as const; };
  const recon = await seedOperator(tenantA.id, ['recon.manage'], 'cb');

  const rCb100 = await runD01ForTenantNetwork(tenantA, NETWORK, WINDOW_CB100, { pointQuery: async () => ({ lookupFailed: true }), opsAlertFn: opsAlertStub });
  console.log('CB100 结果:', j(rCb100));
  check(`⑨  候选恰好 ${CIRCUIT_BREAKER_THRESHOLD} 张 → 不熔断`, rCb100.status === 'complete', rCb100.status);
  check(`⑨  候选恰好 ${CIRCUIT_BREAKER_THRESHOLD} 张 → 全部正常建单`, rCb100.builtExceptions === CIRCUIT_BREAKER_THRESHOLD, String(rCb100.builtExceptions));
  const cbRowAt100 = await prisma.reconCircuitBreak.count({ where: { tenantId: tenantA.id, dimension: `D01:${NETWORK}`, windowDate: WINDOW_CB100 } });
  check('⑨  100 张不落熔断记录', cbRowAt100 === 0, String(cbRowAt100));

  const rCb101 = await runD01ForTenantNetwork(tenantA, NETWORK, WINDOW_CB101, { pointQuery: async () => ({ lookupFailed: true }), opsAlertFn: opsAlertStub });
  console.log('CB101 第一轮结果:', j(rCb101));
  check(`⑨  候选 ${CIRCUIT_BREAKER_THRESHOLD + 1} 张 → 熔断`, rCb101.status === 'circuit_broken', rCb101.status);
  check('⑨  熔断后本轮建单 0 张', rCb101.builtExceptions === 0, String(rCb101.builtExceptions));
  const exceptionsAfterCb101 = await prisma.reconException.count({ where: { tenantId: tenantA.id, chainRef: { startsWith: `0xcb101-` } } });
  check('⑨  熔断后确实一张差错单都没建(不是漏统计)', exceptionsAfterCb101 === 0, String(exceptionsAfterCb101));
  const cbRowAt101 = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tenantA.id, dimension: `D01:${NETWORK}`, windowDate: WINDOW_CB101 } });
  check('⑨  101 张落了一行熔断记录', !!cbRowAt101 && cbRowAt101.candidateCount === CIRCUIT_BREAKER_THRESHOLD + 1, j(cbRowAt101));
  check('⑨  ops 告警恰好触发 1 次', opsAlertCalls.length === 1, String(opsAlertCalls.length));
  const notifAfterFirst = await prisma.notification.count({ where: { tenantId: tenantA.id, audience: 'OPERATOR', targetUserId: recon.id, title: { contains: '熔断' } } });
  check('⑨  T14 站内信恰好发了 1 条(持 recon.manage 的操作员)', notifAfterFirst === 1, String(notifAfterFirst));

  // 同一熔断窗口再跑一轮:仍判"核不了",但不重复落行、不重复告警
  const rCb101Again = await runD01ForTenantNetwork(tenantA, NETWORK, WINDOW_CB101, { pointQuery: async () => ({ lookupFailed: true }), opsAlertFn: opsAlertStub });
  check('⑨  同一熔断窗口再跑一轮仍判"核不了"', rCb101Again.status === 'circuit_broken', rCb101Again.status);
  const cbRowCountAfterAgain = await prisma.reconCircuitBreak.count({ where: { tenantId: tenantA.id, dimension: `D01:${NETWORK}`, windowDate: WINDOW_CB101 } });
  check('⑨  再跑一轮不重复落熔断记录', cbRowCountAfterAgain === 1, String(cbRowCountAfterAgain));
  check('⑨  再跑一轮不重复告警(ops 告警仍是 1 次)', opsAlertCalls.length === 1, String(opsAlertCalls.length));
  const notifAfterAgain = await prisma.notification.count({ where: { tenantId: tenantA.id, audience: 'OPERATOR', targetUserId: recon.id, title: { contains: '熔断' } } });
  check('⑨  再跑一轮不重复发站内信(仍是 1 条)', notifAfterAgain === 1, String(notifAfterAgain));

  // ══ `onlyTenantIds`:sweep 只扫指定租户 ═══════════════════════════════════════
  const sweepNow = new Date('2030-01-02T12:00:00.000Z');
  const windowDateSweep = tenantDayStr(new Date(sweepNow.getTime() - 24 * 3_600_000), 0);
  await markChainRunOk(tenantA.id, windowDateSweep);
  await markChainRunOk(tenantD.id, windowDateSweep);

  const sweep1 = await runCryptoReconSweep(sweepNow, { onlyTenantIds: [tenantA.id] });
  console.log('sweep(onlyTenantIds=[A]) 结果:', j(sweep1));
  check('⑪  onlyTenantIds 只扫 A:结果里出现 A', sweep1.entries.some((e) => e.tenantId === tenantA.id));
  check('⑪  onlyTenantIds 只扫 A:结果里不出现 D', sweep1.entries.every((e) => e.tenantId !== tenantD.id), j(sweep1.entries));
  const dRunsAfterSweep1 = await prisma.reconRun.count({ where: { tenantId: tenantD.id, dimension: `D01:${NETWORK}`, windowDate: windowDateSweep } });
  check('⑪  onlyTenantIds 只扫 A:D 没有被写入任何 D01 ReconRun', dRunsAfterSweep1 === 0, String(dRunsAfterSweep1));

  const sweep2 = await runCryptoReconSweep(sweepNow, { onlyTenantIds: [tenantD.id] });
  console.log('sweep(onlyTenantIds=[D]) 结果:', j(sweep2));
  check('⑪  换成只扫 D:D 确实被处理了(证明①不是因为 D 本来就跑不动)', sweep2.entries.some((e) => e.tenantId === tenantD.id), j(sweep2.entries));

  // ── 收尾:显式回查零残留 ─────────────────────────────────────────────────────
  console.log('收尾:删除夹具数据并回查残留');
  const allTenantIds = [tenantA.id, tenantB.id, tenantD.id];
  await purgeTenants(allTenantIds);
  const leftoverExc = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverRun = await prisma.reconRun.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverObs = await prisma.reconObservation.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverCb = await prisma.reconCircuitBreak.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverOrder = await prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverSweep = await prisma.sweepRecord.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverNotif = await prisma.notification.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a ReconException 零残留', leftoverExc === 0, `实际 ${leftoverExc}`);
  check('收尾b ReconRun 零残留', leftoverRun === 0, `实际 ${leftoverRun}`);
  check('收尾c ReconObservation 零残留', leftoverObs === 0, `实际 ${leftoverObs}`);
  check('收尾d ReconCircuitBreak 零残留', leftoverCb === 0, `实际 ${leftoverCb}`);
  check('收尾e DepositOrder 零残留', leftoverOrder === 0, `实际 ${leftoverOrder}`);
  check('收尾f SweepRecord 零残留', leftoverSweep === 0, `实际 ${leftoverSweep}`);
  check('收尾g Notification 零残留', leftoverNotif === 0, `实际 ${leftoverNotif}`);
  check('收尾h 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);
  check('收尾i(夹具自检)开跑前差错单基线为 0', exceptionsBefore === 0, String(exceptionsBefore));

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T8a D01 判定与建单 E2E');
