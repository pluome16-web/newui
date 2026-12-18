// 对账数据接入层 · 证据读写层 服务层 E2E(betting_test 专用)。T6ab 第②段,战役「对账优化」。
//
// ── 它证明什么(T6ab 任务卡第 4 节「第②段·行为」1–6,外加指挥官第②段派单追加的并发段)──
// ① recordObservation:同一事实同内容写两次 → 1 行;内容变了再写 → 2 行,旧行一字不变。
// ② recordRun / latestRun / runHistory:同一窗口写三轮结论 → 3 行;latestRun 返回最后一轮;
//    runHistory 按时间给出三行。
// ③ recordSourceAttempt:成功、失败交替 → 最新状态(outcome/lastAttemptAt)与当天计数(attempts/
//    successes)正确,lastOkAt 只在成功时才更新;事务中途失败(构造)→ ReconSourceHealth 与
//    ReconSourceDaily 两表都不写入。
// ③′ 并发(指挥官派单追加):同一个数据源同时调用 N 次,当天 attempts 恰好等于 N —— 证明
//    `ReconSourceDaily` 用的是数据库原子自增,不是"应用层读出来 +1 再写回"。
// ④ 隔离:租户 A 的读法读不到 B 的任何一行,六张表各一格。
// ⑤ 规则登记表:D08 候选时间窗改一个值(运行时注入)→ `matchStatementLines` 的候选范围跟着变;
//    附注:本单只改了"从哪读窗口值",没改判定逻辑本身,`e2e-recon-statement.ts` /
//    `e2e-recon-match.ts` 两份既有 E2E 收尾会实跑一遍,证明行为一字不变。
// ⑥ 不动钱:全程 `JournalEntry` 计数与 `Account` 余额,前后完全不变(本单从不触碰记账执行层)。
//
// 全程自建租户(trackTenant),不碰共享夹具租户。
import { prisma } from '../src/lib/prisma';
import {
  recordObservation, observationHistory,
  recordRun, latestRun, runHistory,
  recordBalanceSnapshot,
  recordSourceAttempt, currentSourceHealthVerdict,
} from '../src/lib/reconEvidence';
import { matchStatementLines, type StatementLineInput, type StatementOrderInput } from '../src/lib/reconStatementSpec';
import { RECON_RULE_REGISTRY } from '../src/lib/reconRuleRegistry';
import { stableHash } from '../src/lib/stableJson';
import { runE2E, trackTenant, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

async function main() {
  const stamp = Date.now();
  const tenantA = await prisma.tenant.create({ data: { slug: `e2e-t06ab-a-${stamp}`, name: 'T6ab Evidence E2E A' } });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t06ab-b-${stamp}`, name: 'T6ab Evidence E2E B' } });
  trackTenant(tenantB.id);

  const journalBefore = await prisma.journalEntry.count({ where: { tenantId: { in: [tenantA.id, tenantB.id] } } });
  const accountsBefore = await prisma.account.findMany({ where: { tenantId: { in: [tenantA.id, tenantB.id] } }, select: { id: true, balance: true } });

  // ── ① recordObservation:幂等 + 内容变了写新行 ───────────────────────────
  console.log('① recordObservation:同内容写两次 → 1 行;内容变了再写 → 2 行,旧行不变');
  const dim = 'D01';
  const window = '2026-09-26';
  const factKey = `tx:${stamp}:0`;
  const raw1 = { txHash: `0xabc${stamp}`, amount: '100', logIndex: 0 };

  const r1a = await recordObservation({ tenantId: tenantA.id, dimension: dim, windowDate: window, sourceKind: 'THIRD_PARTY', factKey, raw: raw1 });
  check('①a 第一次写入是新行', r1a.wasNew === true);

  // 同内容,但 JSON 键顺序不同 —— 指纹必须算作同一份。
  const r1b = await recordObservation({
    tenantId: tenantA.id, dimension: dim, windowDate: window, sourceKind: 'THIRD_PARTY', factKey,
    raw: { logIndex: 0, amount: '100', txHash: `0xabc${stamp}` },
  });
  check('①b 同内容(键顺序不同)第二次写入 → 跳过,不是新行,指纹相同', r1b.wasNew === false && r1b.id === r1a.id && r1b.contentHash === r1a.contentHash, JSON.stringify(r1b));

  const rowsAfterSame = await observationHistory(tenantA.id, dim, factKey);
  check('①c 此刻只有 1 行', rowsAfterSame.length === 1, String(rowsAfterSame.length));

  const raw2 = { txHash: `0xabc${stamp}`, amount: '200', logIndex: 0 }; // 内容变了(金额不同)
  const r1c = await recordObservation({ tenantId: tenantA.id, dimension: dim, windowDate: window, sourceKind: 'THIRD_PARTY', factKey, raw: raw2 });
  check('①d 内容变了(金额不同)→ 新行,指纹不同', r1c.wasNew === true && r1c.id !== r1a.id && r1c.contentHash !== r1a.contentHash);

  const rowsAfterChanged = await observationHistory(tenantA.id, dim, factKey);
  check('①e 现在有 2 行', rowsAfterChanged.length === 2, String(rowsAfterChanged.length));
  const oldRow = rowsAfterChanged.find((r) => r.id === r1a.id);
  // 按内容指纹比较,不按 JSON.stringify 的键序比较 —— Postgres jsonb 不保证保留写入时的键序,
  // 直接比字符串会把"存储层重排了键序"误判成"内容被改了"(与 raw1 语义完全相同却断言失败)。
  check('①f 旧行一字不变(raw 仍是改前的内容,按内容指纹比对)', !!oldRow && stableHash(oldRow.raw) === stableHash(raw1), JSON.stringify(oldRow?.raw));

  // ── ② recordRun / latestRun / runHistory ────────────────────────────────
  console.log('② 同一窗口写三轮结论 → 3 行;latestRun 取最后一轮;runHistory 按时间给三行');
  const runWindow = '2026-09-26';
  const base = Date.parse('2026-09-26T01:00:00.000Z');
  const mkRunInput = (offsetMin: number, trigger: 'SCHEDULED' | 'RECHECK_T1' | 'RECHECK_T7', counts: [number, number, number, number]) => ({
    tenantId: tenantA.id, dimension: 'D05', windowDate: runWindow, trigger,
    consistentCount: counts[0], mismatchCount: counts[1], unresolvableCount: counts[2], pendingCount: counts[3],
    startedAt: new Date(base + offsetMin * 60_000), finishedAt: new Date(base + offsetMin * 60_000 + 1000),
  });
  const run1 = await recordRun(mkRunInput(0, 'SCHEDULED', [10, 1, 0, 2]));
  const run2 = await recordRun(mkRunInput(10, 'RECHECK_T1', [11, 0, 0, 1]));
  const run3 = await recordRun(mkRunInput(20, 'RECHECK_T7', [12, 0, 0, 0]));

  const history = await runHistory(tenantA.id, 'D05', runWindow);
  check('②a 三轮结论写出 3 行', history.length === 3, String(history.length));
  check('②b runHistory 按时间给出三行,顺序正确', history.map((r) => r.id).join(',') === [run1.id, run2.id, run3.id].join(','), history.map((r) => r.trigger).join(','));

  const latest = await latestRun(tenantA.id, 'D05', runWindow);
  check('②c latestRun 返回最后一轮(RECHECK_T7)', latest?.id === run3.id, latest?.trigger);

  // ── ③ recordSourceAttempt:成功失败交替 + 事务中途失败两表不变 ────────────
  console.log('③ recordSourceAttempt:成功失败交替 → 最新状态与当天计数正确;事务中途失败 → 两表不变');
  const sourceKey = `TEST:${stamp}`;
  const fixedNow = new Date('2026-09-26T03:00:00.000Z'); // 固定"此刻",避免临近日界翻页导致断言脆弱
  await recordSourceAttempt({ tenantId: tenantA.id, sourceKey, outcome: 'ok', now: fixedNow });
  await recordSourceAttempt({ tenantId: tenantA.id, sourceKey, outcome: 'error', detail: '超时', now: new Date(fixedNow.getTime() + 1000) });

  const { health: healthAfterAlt } = await currentSourceHealthVerdict(tenantA.id, sourceKey, new Date(fixedNow.getTime() + 2000));
  check('③a 最新 outcome 是最后一次(error)', healthAfterAlt?.outcome === 'error', healthAfterAlt?.outcome);
  check('③b lastAttemptAt 是最后一次调用的时间', healthAfterAlt?.lastAttemptAt.getTime() === fixedNow.getTime() + 1000);
  check('③c lastOkAt 仍保留第一次成功的时间(失败那次没有覆盖它)', healthAfterAlt?.lastOkAt?.getTime() === fixedNow.getTime());

  const dailyRow = await prisma.reconSourceDaily.findUnique({
    where: { tenantId_sourceKey_day: { tenantId: tenantA.id, sourceKey, day: '2026-09-26' } },
  });
  check('③d 当天计数:2 次尝试、1 次成功', dailyRow?.attempts === 2 && dailyRow?.successes === 1, JSON.stringify(dailyRow));

  // 事务中途失败:调用 recordSourceAttempt 的 tx 变体,在外层事务里紧接着抛错、整体回滚。
  const sourceKeyAbort = `TEST-ABORT:${stamp}`;
  let abortedAsExpected = false;
  try {
    await prisma.$transaction(async (tx) => {
      await recordSourceAttempt({ tenantId: tenantA.id, sourceKey: sourceKeyAbort, outcome: 'ok', now: fixedNow, tx });
      throw new Error('forced-abort-for-test');
    });
  } catch (e) {
    abortedAsExpected = e instanceof Error && e.message === 'forced-abort-for-test';
  }
  check('③e 构造的事务中途失败确实抛出预期错误(证明真的走了自定义 tx)', abortedAsExpected);
  const healthAfterAbort = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: tenantA.id, sourceKey: sourceKeyAbort } } });
  const dailyCountAfterAbort = await prisma.reconSourceDaily.count({ where: { tenantId: tenantA.id, sourceKey: sourceKeyAbort } });
  check('③f 事务中途失败 → ReconSourceHealth 没有写入', healthAfterAbort === null);
  check('③g 事务中途失败 → ReconSourceDaily 没有写入', dailyCountAfterAbort === 0, String(dailyCountAfterAbort));

  // ── ③′ 并发:同一数据源同时调用 N 次,当天 attempts 恰好等于 N ─────────────
  console.log('③′ 并发:同一数据源同时调用 N 次,attempts 恰好等于 N(原子自增,不丢更新)');
  const concurrentKey = `CONCURRENT:${stamp}`;
  const N = 20;
  const concurrentNow = new Date('2026-09-26T04:00:00.000Z');
  const outcomes = Array.from({ length: N }, (_, i) => (i % 3 === 0 ? 'error' : 'ok'));
  await Promise.all(outcomes.map((outcome) => recordSourceAttempt({ tenantId: tenantA.id, sourceKey: concurrentKey, outcome, now: concurrentNow })));
  const concurrentDaily = await prisma.reconSourceDaily.findUnique({
    where: { tenantId_sourceKey_day: { tenantId: tenantA.id, sourceKey: concurrentKey, day: '2026-09-26' } },
  });
  const expectedOk = outcomes.filter((o) => o === 'ok').length;
  check(`③′a 并发 ${N} 次调用后 attempts 恰好等于 ${N}(不丢更新)`, concurrentDaily?.attempts === N, String(concurrentDaily?.attempts));
  check(`③′b successes 恰好等于其中 'ok' 的次数(${expectedOk})`, concurrentDaily?.successes === expectedOk, String(concurrentDaily?.successes));

  // ── ④ 隔离:租户 A 的读法读不到 B 的任何一行,六张表各一格 ─────────────────
  console.log('④ 隔离:租户 A 的读法读不到 B 的任何一行(六张表各一格)');
  const bFactKey = `tenantB-only:${stamp}`;
  await recordObservation({ tenantId: tenantB.id, dimension: dim, windowDate: window, sourceKind: 'THIRD_PARTY', factKey: bFactKey, raw: { note: 'b-only' } });
  await recordRun({
    tenantId: tenantB.id, dimension: 'D06', windowDate: runWindow, trigger: 'SCHEDULED', // D06 只有 B 用,与 A 的 D05 区分开
    consistentCount: 1, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: new Date(), finishedAt: new Date(),
  });
  const bChannel = `b-only-channel:${stamp}`;
  await recordBalanceSnapshot({ tenantId: tenantB.id, channel: bChannel, snapshotDate: window, balanceMinor: 999n, currency: 'USD', raw: {} });
  const isoSourceKey = `ISO-B-ONLY:${stamp}`; // 与③/③′的 key 不同,避免 A 名下已有同 key 的行干扰判断
  await recordSourceAttempt({ tenantId: tenantB.id, sourceKey: isoSourceKey, outcome: 'ok', now: fixedNow });
  const bfJobA = await prisma.reconBackfillJob.create({ data: { tenantId: tenantA.id, dimension: 'D01', fromDate: '2026-09-01', toDate: '2026-09-02', requestedBy: 'op-a' } });
  const bfJobB = await prisma.reconBackfillJob.create({ data: { tenantId: tenantB.id, dimension: 'D01', fromDate: '2026-09-01', toDate: '2026-09-02', requestedBy: 'op-b-only' } });

  const obsFromA = await observationHistory(tenantA.id, dim, bFactKey);
  check('④a ReconObservation:A 的读法读不到 B 的行', obsFromA.length === 0, String(obsFromA.length));

  const runsFromA = await runHistory(tenantA.id, 'D06', runWindow);
  check('④b ReconRun:A 的读法读不到 B 的行', runsFromA.length === 0, String(runsFromA.length));

  const snapshotsFromA = await prisma.channelBalanceSnapshot.count({ where: { tenantId: tenantA.id, channel: bChannel } });
  check('④c ChannelBalanceSnapshot:A 的读法读不到 B 的行', snapshotsFromA === 0, String(snapshotsFromA));

  const { health: healthFromA } = await currentSourceHealthVerdict(tenantA.id, isoSourceKey, fixedNow);
  check('④d ReconSourceHealth:A 的读法读不到 B 的行', healthFromA === null, JSON.stringify(healthFromA));

  const dailyFromA = await prisma.reconSourceDaily.count({ where: { tenantId: tenantA.id, sourceKey: isoSourceKey } });
  check('④e ReconSourceDaily:A 的读法读不到 B 的行', dailyFromA === 0, String(dailyFromA));

  const backfillFromA = await prisma.reconBackfillJob.findMany({ where: { tenantId: tenantA.id, requestedBy: 'op-b-only' } });
  check('④f ReconBackfillJob:A 的读法读不到 B 的行(T6c 建 CRUD 前,先证明 schema 的 tenantId 索引本身工作正确)', backfillFromA.length === 0, String(backfillFromA.length));
  check('④g(夹具自检)A、B 各自的 ReconBackfillJob 确实都写进去了', bfJobA.tenantId === tenantA.id && bfJobB.tenantId === tenantB.id);

  // ── ⑤ 规则登记表:D08 候选时间窗改一个值 → 候选范围跟着变 ──────────────────
  console.log('⑤ 规则登记表:D08 候选时间窗改一个值 → matchStatementLines 的候选范围跟着变');
  const candidateOrder: StatementOrderInput = {
    id: 'order-candidate', payerRef: null, status: 'CREATED', requestedAmount: '100', requestedCurrency: 'CNY',
    metadata: {}, channel: 'mock-fiat-bank', createdAt: new Date('2026-09-26T00:00:00.000Z'), creditedUsdCents: 0n,
  };
  const lineOccurredAt = new Date('2026-09-26T00:20:00.000Z'); // 与订单相差 20 分钟
  const lineInput: StatementLineInput = { id: 'L0', reference: '', amount: '100', currency: 'CNY', occurredAt: lineOccurredAt };

  const before5 = matchStatementLines({ lines: [lineInput], channel: 'mock-fiat-bank', orders: [candidateOrder], claimedOrderIds: new Set() });
  check('⑤a 默认窗口(30 分钟)下,相差 20 分钟的订单在候选范围内', before5[0]?.candidates?.unique === true && before5[0]?.candidates?.orderIds[0] === 'order-candidate', JSON.stringify(before5[0]?.candidates));

  const originalWindowMs = RECON_RULE_REGISTRY.D08.candidateWindowMs;
  (RECON_RULE_REGISTRY.D08 as unknown as { candidateWindowMs: number }).candidateWindowMs = 10 * 60 * 1000; // 注入:改成 10 分钟
  try {
    const after5 = matchStatementLines({ lines: [lineInput], channel: 'mock-fiat-bank', orders: [candidateOrder], claimedOrderIds: new Set() });
    check('⑤b 窗口改成 10 分钟后,相差 20 分钟的订单不再在候选范围内(候选范围跟着注入的值变了)', after5[0]?.candidates?.unique === false && after5[0]?.candidates?.orderIds.length === 0, JSON.stringify(after5[0]?.candidates));
  } finally {
    (RECON_RULE_REGISTRY.D08 as unknown as { candidateWindowMs: number }).candidateWindowMs = originalWindowMs;
  }
  const restored5 = matchStatementLines({ lines: [lineInput], channel: 'mock-fiat-bank', orders: [candidateOrder], claimedOrderIds: new Set() });
  check('⑤c 还原窗口后,候选范围恢复', restored5[0]?.candidates?.unique === true);

  // ── ⑥ 不动钱 ──────────────────────────────────────────────────────────────
  console.log('⑥ 不动钱:全程分录数与余额不变');
  const journalAfter = await prisma.journalEntry.count({ where: { tenantId: { in: [tenantA.id, tenantB.id] } } });
  const accountsAfter = await prisma.account.findMany({ where: { tenantId: { in: [tenantA.id, tenantB.id] } }, select: { id: true, balance: true } });
  check('⑥a 分录数全程为 0(本单从不触碰记账执行层)', journalBefore === 0 && journalAfter === 0, `${journalBefore} → ${journalAfter}`);
  check('⑥b 账户数与余额逐个不变', JSON.stringify(accountsBefore.map((a) => [a.id, a.balance.toString()]).sort())
    === JSON.stringify(accountsAfter.map((a) => [a.id, a.balance.toString()]).sort()));

  // ── 收尾:显式回查零残留 ─────────────────────────────────────────────────────
  console.log('收尾:删除夹具数据并回查残留');
  const allTenantIds = [tenantA.id, tenantB.id];
  await purgeTenants(allTenantIds);
  const leftoverObs = await prisma.reconObservation.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverRun = await prisma.reconRun.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverSnapshot = await prisma.channelBalanceSnapshot.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverHealth = await prisma.reconSourceHealth.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverDaily = await prisma.reconSourceDaily.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverBackfill = await prisma.reconBackfillJob.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a ReconObservation 零残留', leftoverObs === 0, `实际 ${leftoverObs}`);
  check('收尾b ReconRun 零残留', leftoverRun === 0, `实际 ${leftoverRun}`);
  check('收尾c ChannelBalanceSnapshot 零残留', leftoverSnapshot === 0, `实际 ${leftoverSnapshot}`);
  check('收尾d ReconSourceHealth 零残留', leftoverHealth === 0, `实际 ${leftoverHealth}`);
  check('收尾e ReconSourceDaily 零残留', leftoverDaily === 0, `实际 ${leftoverDaily}`);
  check('收尾f ReconBackfillJob 零残留', leftoverBackfill === 0, `实际 ${leftoverBackfill}`);
  check('收尾g 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T6ab 数据接入层证据读写层 E2E');
