// 链上独立取数 · TRON 同源 · 服务层 E2E(战役「对账优化」T7a,betting_test 专用)。
// PRD:docs/prd/2026-09-22-reconciliation-system.md §2.0.4 · §2.2.1 · §2.2.2 · §2.2.3
//
// ── 载体 ──────────────────────────────────────────────────────────────────
// 与 `e2e-deposit-scan-lag.ts` 同一个做法:起**本地 HTTP 桩**(127.0.0.1)模拟 TronGrid
// 的 `/v1/accounts/{addr}/transactions/trc20` 与 `/wallet/getnowblock`,链登记表在
// **模块加载时**读 env(`TRONGRID_URL_NILE`)——所以先起桩、再 `import()` 业务模块。
// 走**测试网 NILE**(不是主网 TRON):独立性与本地桩两条互不冲突,又让「E2E 要能在测试网上跑」
// (任务卡第 2 节)这条判据落地——`NILE` 在 `reconChannelCapability.ts` 里是一条真实声明,
// 不是只在测试代码里临时伪造的。
//
// ── 「今天轮到谁」怎么摆平(轮转集按 `derivationIndex % 7` 分组)────────────────
// `derivationIndexContinuity` 要求一个租户 × 链族下的 `derivationIndex` 集合从 0 连续 ——
// 所以本脚本给每个租户的地址按 0,1,2,… **递增**分配,不倒着凑;要某个地址在某一轮"轮到",
// 就用 `dateForGroup()` 反解出一个 `windowDate`,让 `dayIndex % 7` 恰好等于它的
// `derivationIndex % 7`,而不是反过来凑 `derivationIndex`(那会破坏连续性)。
//
// ── 覆盖(对应任务卡第 4 节「行为」1-11)───────────────────────────────────────
//   ① 冷地址上的一笔转账进了 ReconObservation,字段逐项对,ReconRun 覆盖率对
//   ② 同一窗口再跑一次(经 runChainEvidenceSweep)→ 存证不增行、ReconRun 不重跑
//   ③ 内容变了、以补跑方式直调取数函数 → 新写一行,旧行不动
//   ④ 某地址第二页返回错误 → 「核不了(地址 X 翻页未完)」,健康表记失败
//   ⑤ 链头落后于窗口终点+缓冲 → 「核不了(节点未追上)」,不写"已取全"的结论
//   ⑥ derivationIndex 缺一个 → 「核不了(地址集不完整)」
//   ⑦ 请求预算调小 → 覆盖率 < 100%,原因带覆盖百分比
//   ⑧ 能力声明:临时标 NILE 未实现 → 任务不跑它,出现在「未接入对账」
//   ⑨ 不经扫链:ChainCursor / ChainScanStatus / DepositOrder 数量不变
//   ⑩ 不动钱:Posting / JournalEntry 数量不变
//   ⑪ 隔离:租户 B 的地址不出现在 A 的存证里
//   ⑫(D-489 新增)必扫集读 DepositOrder:有 CREDITED 订单、本层从没观测过、今天也没
//      轮到轮转的地址 → 这一轮必须被扫到(证明必扫集不再靠"轮转排到才扫"这条循环路径)
//   ①b(D-491 新增)国库地址与充值地址各有一笔**付出**的转账(from = 该地址)→ 两笔都
//      进了 ReconObservation,raw.from/raw.to 与桩一致(证明"收付两向都要取"真的接上了,
//      不是只测过"收"方向)
//   ①c(D-491 新增)桩记录每个请求的查询串,断言没有任何一个带 only_to/only_from,且国库
//      地址确实被请求过(证明"国库地址要扫"与"不许 only_to"这两条红线真的有测试锁住 ——
//      D-491:指挥官复证发现去掉 `toScan` 里的国库地址、或加上 `only_to=true`,E2E 之前
//      仍然全绿,L-190 同一形态)
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const NILE = 'NILE' as const;

/** 反解:从 `baseISODate` 起找一个 `windowDate`,使它的 `dayIndex % 7 === targetGroup`(tz=0)。 */
function dateForGroup(baseISODate: string, targetGroup: number): string {
  const base = new Date(`${baseISODate}T00:00:00Z`);
  const base0 = base.getTime() + 86_400_000; // = dayWindowBounds(base, 0).end 的毫秒值(tz=0 时两者算法一致)
  const dayIndex0 = base0 / 86_400_000;
  const delta = (((targetGroup - (dayIndex0 % 7)) % 7) + 7) % 7;
  return new Date(base.getTime() + delta * 86_400_000).toISOString().slice(0, 10);
}

// ── 桩的可控状态 ─────────────────────────────────────────────────────────────
interface TronRow { transaction_id: string; value: string; from?: string; to?: string; block_timestamp: number; event_index?: number }
const rows: Record<string, TronRow[]> = {};
/** 命中这个地址的第 2 页请求返回 HTTP 500(模拟"第二页翻不动")。 */
let failSecondPageFor: string | null = null;
let headMs = 0;
let requestCount = 0;
/** ①c(D-491):每个 `/transactions/trc20` 请求的地址与原始查询串,收尾断言"没有任何一个带
 *  only_to/only_from"、"国库地址确实被请求过"用——记的是**原始 querystring**,不是解析后的
 *  `URLSearchParams`,免得断言本身也绕开了"这个参数字面出现没出现"这个问题。 */
const requestLog: { addr: string; qs: string }[] = [];

function startStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      requestCount++;
      if (req.method === 'GET') {
        const m = (req.url ?? '').match(/^\/v1\/accounts\/([^/]+)\/transactions\/trc20\?(.*)$/);
        if (!m) { res.statusCode = 404; res.end('{}'); return; }
        const addr = decodeURIComponent(m[1]);
        requestLog.push({ addr, qs: m[2] });
        const qs = new URLSearchParams(m[2]);
        const hasFingerprint = qs.has('fingerprint');
        if (failSecondPageFor === addr && hasFingerprint) { res.statusCode = 500; res.end('{"Error":"stub: page 2 down"}'); return; }
        const all = rows[addr] ?? [];
        const pageRows = hasFingerprint ? all.slice(200) : all.slice(0, 200);
        const more = !hasFingerprint && all.length > 200;
        res.end(JSON.stringify({ data: pageRows, meta: more ? { fingerprint: `${addr}:p2` } : {} }));
        return;
      }
      // POST /wallet/getnowblock
      req.on('data', () => {});
      req.on('end', () => {
        res.end(JSON.stringify({ block_header: { raw_data: { number: 999_999, timestamp: headMs } } }));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

async function main() {
  const stub = await startStub();
  const { onCleanup } = await import('./e2eCleanup');
  onCleanup('本地 TronGrid 桩', async () => stub.close());
  process.env.TRONGRID_URL_NILE = stub.url; // 必须在 import 业务模块之前(env 在模块加载时被读)

  const { networkConfig } = await import('../src/lib/networks');
  const {
    runChainEvidenceForTenantNetwork, runChainEvidenceSweep, chainEvidenceRequestBudget,
  } = await import('../src/lib/chainEvidence');
  const { dayWindowBounds, FULLY_SYNCED_BUFFER_MS, dimensionOf, sourceKeyOf } = await import('../src/lib/chainEvidenceSpec');
  const { CHANNEL_CAPABILITIES } = await import('../src/lib/reconChannelCapability');
  const { treasuryAddressSet } = await import('../src/lib/custody');
  // **本文件测的是同源**(2026-09-27 T7b 第②段补):`custody.ts` 经 `tenant.ts` 间接触发 Next 的 `@next/env`,
  // 会把主树 `.env` 里 PO 填的平台第三方 key(`TRONSCAN_API_KEY`)装进本进程——不摘掉的话夹具租户会按
  // 「平台 key」选用第三方,要么把同源断言测成第三方的结果,要么拿真实 key 去打真实 TronScan。
  // 摘掉(不打印),收尾还原;第三方路径由 `e2e-chain-evidence-thirdparty*.ts` 专门测。
  const realPlatformThirdPartyKey = process.env.TRONSCAN_API_KEY;
  delete process.env.TRONSCAN_API_KEY;
  onCleanup('还原平台 TronScan key(不打印)', async () => {
    if (realPlatformThirdPartyKey !== undefined) process.env.TRONSCAN_API_KEY = realPlatformThirdPartyKey;
  });

  const nileCfg = networkConfig(NILE);
  check('前置:Nile 走的是本地桩地址(env 在 import 前注入)', nileCfg.rpcUrl === stub.url, nileCfg.rpcUrl);
  check('前置:Nile 有代币合约', nileCfg.tokens.length > 0);
  check('前置:CHAIN_EVIDENCE_REQUEST_BUDGET 有默认值', chainEvidenceRequestBudget() > 0); // T7d:预算改为现读 env,常量换成读取函数
  if (failed) { process.exitCode = 1; return; }

  const dim = dimensionOf(NILE);
  const sourceKey = sourceKeyOf(NILE);
  const slug = `cet-e2e-${Date.now().toString(36)}`;
  const TREASURY = `TTreasury${slug}`.slice(0, 34);

  // ── 夹具租户 A(主场景)──────────────────────────────────────────────────────
  const T = await prisma.tenant.create({
    data: {
      slug, name: 'Chain Evidence TRON E2E', status: 'ACTIVE',
      config: { custody: { enabled: [NILE], tron: { verified: true }, treasury: { tron: [TREASURY] } }, timezone: 0 },
    },
  });
  trackTenant(T.id);
  const tenantARow = await prisma.tenant.findUniqueOrThrow({ where: { id: T.id } });
  check('前置:国库地址写进了 custody', treasuryAddressSet(tenantARow).tron.includes(TREASURY), JSON.stringify(treasuryAddressSet(tenantARow)));

  let aIdx = 0;
  const addAddrA = async (address: string): Promise<number> => {
    const idx = aIdx++;
    await prisma.depositAddress.create({ data: { tenantId: T.id, userId: `${address}-usr`, family: 'TRON', address, derivationIndex: idx, watchUntil: null } });
    return idx;
  };

  // ── ①②③:同一批地址、同一个窗口 ─────────────────────────────────────────────
  const ADDR_HOT = `TAddrHot${slug}`.slice(0, 34);
  const ADDR_COLD_WITH_DEPOSIT = `TAddrColdDep${slug}`.slice(0, 34); // "扫链程序看不到的那种"
  const ADDR_COLD_EMPTY = `TAddrColdEmpty${slug}`.slice(0, 34);
  await addAddrA(ADDR_HOT); // idx 0
  const idxColdDep = await addAddrA(ADDR_COLD_WITH_DEPOSIT); // idx 1
  await addAddrA(ADDR_COLD_EMPTY); // idx 2

  const windowDate1 = dateForGroup('2026-01-01', idxColdDep % 7);
  const { start: s1, end: e1 } = dayWindowBounds(windowDate1, 0);
  rows[ADDR_COLD_WITH_DEPOSIT] = [{ transaction_id: `tx-${slug}-1`, value: '1000000', from: 'TSomePayer00000000000000000000000', to: ADDR_COLD_WITH_DEPOSIT, block_timestamp: s1.getTime() + 60_000, event_index: 0 }];
  headMs = e1.getTime() + FULLY_SYNCED_BUFFER_MS; // 默认"刚好取全"

  const r1 = await runChainEvidenceForTenantNetwork(tenantARow, NILE, windowDate1, { trigger: 'MANUAL' });
  check('①状态:取全了', r1.status === 'complete', JSON.stringify(r1));
  check('①写了 1 条新观测', r1.written === 1, String(r1.written));
  const obs1 = await prisma.reconObservation.findMany({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1 } });
  check('①ReconObservation 恰好 1 行', obs1.length === 1, String(obs1.length));
  check('①factKey 用了"交易号:事件序号"(TronGrid 这条给了 event_index)', obs1[0]?.factKey === `tx-${slug}-1:0`, obs1[0]?.factKey);
  check('①sourceKind 是 SAME_SOURCE', obs1[0]?.sourceKind === 'SAME_SOURCE');
  check('①raw 原样存了对方那一条', (obs1[0]?.raw as { transaction_id?: string })?.transaction_id === `tx-${slug}-1`);
  check('①windowDate 归到了正确的日期', obs1[0]?.windowDate === windowDate1);
  const run1 = await prisma.reconRun.findFirst({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1 }, orderBy: { finishedAt: 'desc' } });
  check('①ReconRun 覆盖率:应扫=实扫,且都 > 0', run1?.expectedCount === run1?.scannedCount && (run1?.expectedCount ?? 0) > 0, JSON.stringify(run1 && { expected: run1.expectedCount, scanned: run1.scannedCount }));
  check('①ReconRun 一致/不一致计数按 D-486②填 0(取数层不下结论)', run1?.consistentCount === 0 && run1?.mismatchCount === 0);

  // ── ② 同一窗口再跑一次(经调度器)→ 存证不增行、ReconRun 不重跑 ────────────────
  const sweepNow2 = new Date(e1.getTime() + FULLY_SYNCED_BUFFER_MS + 1); // windowDate = "昨天" = windowDate1
  await runChainEvidenceSweep(sweepNow2, { onlyTenantIds: [T.id] }); // L-189:共享库里别的租户不该被这次桩扫到
  const runsAfterSweep = await prisma.reconRun.count({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1 } });
  const obsAfterSweep = await prisma.reconObservation.count({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1 } });
  check('②调度器幂等:已有 ReconRun 的窗口不重跑', runsAfterSweep === 1, `runs=${runsAfterSweep}`);
  check('②调度器幂等:存证不增行', obsAfterSweep === 1, `obs=${obsAfterSweep}`);

  // ── ③ 以补跑方式调用(直调取数函数,不走调度器幂等)→ 新写一行,旧行不动 ───────
  rows[ADDR_COLD_WITH_DEPOSIT][0] = { ...rows[ADDR_COLD_WITH_DEPOSIT][0], value: '2000000' }; // 内容变了(金额)
  const r3 = await runChainEvidenceForTenantNetwork(tenantARow, NILE, windowDate1, { trigger: 'MANUAL' });
  check('③补跑成功', r3.status === 'complete', JSON.stringify(r3));
  const obsAfter3 = await prisma.reconObservation.findMany({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1, factKey: `tx-${slug}-1:0` }, orderBy: { observedAt: 'asc' } });
  check('③新写一行(同一 factKey 内容变了 → 两条内容指纹不同的记录)', obsAfter3.length === 2, String(obsAfter3.length));
  check('③旧行不动(第一行金额仍是原值)', (obsAfter3[0]?.raw as { value?: string })?.value === '1000000');
  check('③新行是新值', (obsAfter3[1]?.raw as { value?: string })?.value === '2000000');
  const runsAfter3 = await prisma.reconRun.count({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1 } });
  check('③补跑又写了一行新的 ReconRun(补跑不做幂等短路)', runsAfter3 === 2, `runs=${runsAfter3}`);

  // ── ④ 某地址第二页返回错误 → 核不了(地址 X 翻页未完),健康表记失败 ───────────
  // **单独起一个只有这一个地址的租户**——`ReconSourceHealth` 是 (租户,sourceKey) 一行的
  // "最后提交者赢"快照(`reconEvidence.ts` 头部说明),同一轮里如果还扫了别的地址,
  // 后处理的地址会把这行覆盖掉,断言会读到错的那次。单地址租户从结构上避免这个问题。
  const T4 = await prisma.tenant.create({ data: { slug: `${slug}-p2fail`, name: 'Chain Evidence Page2 Fail', status: 'ACTIVE', config: { custody: { enabled: [NILE], tron: { verified: true } }, timezone: 0 } } });
  trackTenant(T4.id);
  const ADDR4 = `TAddrPage2Fail${slug}`.slice(0, 34);
  await prisma.depositAddress.create({ data: { tenantId: T4.id, userId: `${ADDR4}-usr`, family: 'TRON', address: ADDR4, derivationIndex: 0, watchUntil: null } });
  const tenant4Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T4.id } });
  const windowDate4 = dateForGroup('2026-01-01', 0);
  const { start: s4, end: e4 } = dayWindowBounds(windowDate4, 0);
  rows[ADDR4] = Array.from({ length: 201 }, (_, i) => ({
    transaction_id: `tx4-${i}`, value: '1', from: 'F', to: ADDR4, block_timestamp: s4.getTime() + 1000, event_index: i,
  })); // 201 行:第 1 页(200 条)+ 第 2 页(1 条,但被 failSecondPageFor 拦下)
  failSecondPageFor = ADDR4;
  headMs = e4.getTime() + FULLY_SYNCED_BUFFER_MS;
  const r4 = await runChainEvidenceForTenantNetwork(tenant4Row, NILE, windowDate4, { trigger: 'MANUAL' });
  check('④核不了', r4.status === 'unresolvable', JSON.stringify(r4));
  check('④原因点名地址翻页未完', !!r4.reason && r4.reason.includes('翻页未完') && r4.reason.includes(ADDR4), r4.reason);
  const health4 = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: T4.id, sourceKey } } });
  check('④ReconSourceHealth 记了失败', health4?.outcome === 'partial', health4?.outcome);
  const daily4 = await prisma.reconSourceDaily.findMany({ where: { tenantId: T4.id, sourceKey } });
  const attemptsTotal = daily4.reduce((s, d) => s + d.attempts, 0);
  check('④ReconSourceDaily 失败计数 +1(attempts 累加)', attemptsTotal >= 1, String(attemptsTotal));
  failSecondPageFor = null;

  // ── ⑤ 链头落后于窗口终点+缓冲 → 核不了(节点未追上),不写"已取全"的结论 ────────
  const T5 = await prisma.tenant.create({ data: { slug: `${slug}-laghead`, name: 'Chain Evidence Lag Head', status: 'ACTIVE', config: { custody: { enabled: [NILE], tron: { verified: true } }, timezone: 0 } } });
  trackTenant(T5.id);
  const ADDR5 = `TAddrLagHead${slug}`.slice(0, 34);
  await prisma.depositAddress.create({ data: { tenantId: T5.id, userId: `${ADDR5}-usr`, family: 'TRON', address: ADDR5, derivationIndex: 0, watchUntil: null } });
  const tenant5Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T5.id } });
  const windowDate5 = dateForGroup('2026-01-01', 0);
  const { end: e5 } = dayWindowBounds(windowDate5, 0);
  rows[ADDR5] = [];
  headMs = e5.getTime() + FULLY_SYNCED_BUFFER_MS - 1000; // 差 1 秒
  const r5 = await runChainEvidenceForTenantNetwork(tenant5Row, NILE, windowDate5, { trigger: 'MANUAL' });
  check('⑤核不了', r5.status === 'unresolvable', JSON.stringify(r5));
  check('⑤原因是"节点未追上"', r5.reason === '节点未追上', r5.reason);
  const run5 = await prisma.reconRun.findFirst({ where: { tenantId: T5.id, dimension: dim, windowDate: windowDate5 } });
  check('⑤没有写一行"取全了"的结论(unresolvableReason 非空)', !!run5?.unresolvableReason, run5?.unresolvableReason ?? 'null');

  // ── ⑥ derivationIndex 缺一个 → 核不了(地址集不完整)(单独起一个租户,不受①-⑤影响)──
  const T6 = await prisma.tenant.create({ data: { slug: `${slug}-gap`, name: 'Chain Evidence Gap', status: 'ACTIVE', config: { custody: { enabled: [NILE], tron: { verified: true } }, timezone: 0 } } });
  trackTenant(T6.id);
  const ADDR6A = `TAddrGapA${slug}`.slice(0, 34);
  const ADDR6B = `TAddrGapB${slug}`.slice(0, 34);
  await prisma.depositAddress.create({ data: { tenantId: T6.id, userId: `${ADDR6A}-usr`, family: 'TRON', address: ADDR6A, derivationIndex: 0, watchUntil: null } });
  await prisma.depositAddress.create({ data: { tenantId: T6.id, userId: `${ADDR6B}-usr`, family: 'TRON', address: ADDR6B, derivationIndex: 2, watchUntil: null } }); // 缺 1
  const tenant6Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T6.id } });
  const r6 = await runChainEvidenceForTenantNetwork(tenant6Row, NILE, '2026-02-01', { trigger: 'MANUAL' });
  check('⑥核不了', r6.status === 'unresolvable', JSON.stringify(r6));
  check('⑥原因是"地址集不完整"', !!r6.reason && r6.reason.includes('地址集不完整'), r6.reason);

  // ── ⑦ 请求预算调小 → 覆盖率 < 100%,原因带覆盖百分比(单独起一个租户)───────────
  const T7 = await prisma.tenant.create({ data: { slug: `${slug}-budget`, name: 'Chain Evidence Budget', status: 'ACTIVE', config: { custody: { enabled: [NILE], tron: { verified: true } }, timezone: 0 } } });
  trackTenant(T7.id);
  const T7addrs = Array.from({ length: 3 }, (_, i) => `TAddrBudget${i}${slug}`.slice(0, 34));
  for (const a of T7addrs) {
    await prisma.depositAddress.create({ data: { tenantId: T7.id, userId: `${a}-usr`, family: 'TRON', address: a, derivationIndex: 0, watchUntil: null } }); // 全部落在第 0 组,连续性只有 {0},合法
    rows[a] = [];
  }
  const tenant7Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T7.id } });
  const windowDate7 = dateForGroup('2026-01-01', 0);
  const { end: e7 } = dayWindowBounds(windowDate7, 0);
  headMs = e7.getTime() + FULLY_SYNCED_BUFFER_MS;
  const r7 = await runChainEvidenceForTenantNetwork(tenant7Row, NILE, windowDate7, { trigger: 'MANUAL', requestBudget: 1 }); // 3 个地址,预算只够 1 次请求
  check('⑦核不了', r7.status === 'unresolvable', JSON.stringify(r7));
  check('⑦覆盖率 < 100%', r7.scanned < r7.expected, `${r7.scanned}/${r7.expected}`);
  check('⑦原因带覆盖百分比', !!r7.reason && /覆盖 \d+%/.test(r7.reason), r7.reason);

  // ── ⑧ 能力声明:把 NILE 临时标成"未实现" → 任务不跑它,出现在"未接入对账"列表里 ──
  const originalImpl = CHANNEL_CAPABILITIES.NILE.evidenceImpl;
  (CHANNEL_CAPABILITIES.NILE as { evidenceImpl: string }).evidenceImpl = 'NOT_IMPLEMENTED';
  const windowDate8 = dateForGroup('2026-01-01', 5);
  const now8 = Date.parse(`${windowDate8}T00:00:00Z`) + 86_400_000 + FULLY_SYNCED_BUFFER_MS + 1;
  const sweep8 = await runChainEvidenceSweep(new Date(now8), { onlyTenantIds: [T.id] }); // 同上,只扫本用例的夹具租户
  check('⑧NILE 出现在"未接入对账"列表', sweep8.notWiredNetworks.includes('NILE'), JSON.stringify(sweep8.notWiredNetworks));
  check('⑧本轮 entries 里没有任何 NILE 网络的记录(任务没跑它)', !sweep8.entries.some((e) => e.network === 'NILE'), JSON.stringify(sweep8.entries.map((e) => e.network)));
  (CHANNEL_CAPABILITIES.NILE as { evidenceImpl: string }).evidenceImpl = originalImpl;

  // ── ⑨ 不经扫链:ChainCursor / ChainScanStatus / DepositOrder 数量不变 ─────────
  const [cursorBefore, statusBefore, orderBefore] = await Promise.all([
    prisma.chainCursor.count({ where: { tenantId: T.id } }),
    prisma.chainScanStatus.count({ where: { tenantId: T.id } }),
    prisma.depositOrder.count({ where: { tenantId: T.id } }),
  ]);
  const windowDate9 = dateForGroup('2026-01-01', (aIdx) % 7); // 随便一个新窗口,不要求命中任何地址
  const { end: e9 } = dayWindowBounds(windowDate9, 0);
  headMs = e9.getTime() + FULLY_SYNCED_BUFFER_MS;
  await runChainEvidenceForTenantNetwork(tenantARow, NILE, windowDate9, { trigger: 'MANUAL' }); // 结果不重要,只看三张表有没有被碰
  const [cursorAfter, statusAfter, orderAfter] = await Promise.all([
    prisma.chainCursor.count({ where: { tenantId: T.id } }),
    prisma.chainScanStatus.count({ where: { tenantId: T.id } }),
    prisma.depositOrder.count({ where: { tenantId: T.id } }),
  ]);
  check('⑨ChainCursor 数量不变(不经扫链)', cursorBefore === cursorAfter, `${cursorBefore}→${cursorAfter}`);
  check('⑨ChainScanStatus 数量不变', statusBefore === statusAfter, `${statusBefore}→${statusAfter}`);
  check('⑨DepositOrder 数量不变(从不建单)', orderBefore === orderAfter && orderAfter === 0, `${orderBefore}→${orderAfter}`);

  // ── ⑩ 不动钱:Posting / JournalEntry 数量不变 ────────────────────────────────
  const [postingCount, journalCount] = await Promise.all([
    prisma.posting.count({ where: { journalEntry: { tenantId: T.id } } }),
    prisma.journalEntry.count({ where: { tenantId: T.id } }),
  ]);
  check('⑩没有任何分录(从不 postJournal)', postingCount === 0 && journalCount === 0, `postings=${postingCount} journals=${journalCount}`);

  // ── ⑪ 隔离:租户 B 的地址不出现在 A 的存证里 ─────────────────────────────────
  const T2 = await prisma.tenant.create({
    data: {
      slug: `${slug}-b`, name: 'Chain Evidence TRON E2E (isolation)', status: 'ACTIVE',
      config: { custody: { enabled: [NILE], tron: { verified: true } }, timezone: 0 },
    },
  });
  trackTenant(T2.id);
  const tenantBRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T2.id } });
  const ADDR_B = `TAddrTenantB${slug}`.slice(0, 34);
  await prisma.depositAddress.create({ data: { tenantId: T2.id, userId: `${ADDR_B}-usr`, family: 'TRON', address: ADDR_B, derivationIndex: 0, watchUntil: null } });
  const windowDate11 = dateForGroup('2026-01-01', 0); // 对齐 B 的 idx0;A 用同一天也无所谓,断言与"谁今天轮到"无关
  const { start: s11, end: e11 } = dayWindowBounds(windowDate11, 0);
  rows[ADDR_B] = [{ transaction_id: `txB-${slug}`, value: '500000', from: 'FB', to: ADDR_B, block_timestamp: s11.getTime() + 1000, event_index: 0 }];
  headMs = e11.getTime() + FULLY_SYNCED_BUFFER_MS;
  const r11 = await runChainEvidenceForTenantNetwork(tenantARow, NILE, windowDate11, { trigger: 'MANUAL' });
  check('⑪租户 A 这一轮没有观测到租户 B 的那笔(A 的地址集里根本没有 B 的地址)', r11.written === 0, JSON.stringify(r11));
  const obsB = await prisma.reconObservation.count({ where: { tenantId: T2.id } });
  check('⑪租户 B 的存证仍是 0(没人替它跑过)', obsB === 0, String(obsB));
  const rB = await runChainEvidenceForTenantNetwork(tenantBRow, NILE, windowDate11, { trigger: 'MANUAL' });
  check('⑪对租户 B 显式调用 → 它自己的那笔进了它自己的存证', rB.written === 1, JSON.stringify(rB));
  const obsAforTenantB = await prisma.reconObservation.count({ where: { tenantId: T.id, dimension: dim, factKey: `txB-${slug}:0` } });
  check('⑪租户 B 的观测没有串到租户 A 名下', obsAforTenantB === 0, String(obsAforTenantB));

  // ── ⑫(D-489)必扫集读 DepositOrder:有 CREDITED 订单、本层从没观测过、今天也没轮到
  //    轮转的地址 → 这一轮必须被扫到 ─────────────────────────────────────────────
  const T12 = await prisma.tenant.create({ data: { slug: `${slug}-credited`, name: 'Chain Evidence Credited Order', status: 'ACTIVE', config: { custody: { enabled: [NILE], tron: { verified: true } }, timezone: 0 } } });
  trackTenant(T12.id);
  const ADDR12 = `TAddrCredited${slug}`.slice(0, 34);
  await prisma.depositAddress.create({ data: { tenantId: T12.id, userId: `${ADDR12}-usr`, family: 'TRON', address: ADDR12, derivationIndex: 0, watchUntil: null } });
  await prisma.depositOrder.create({
    data: {
      tenantId: T12.id, userId: `${ADDR12}-usr`, method: 'CRYPTO', channel: 'mock-crypto',
      status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: '1', creditedUsdCents: 100n,
      address: ADDR12, network: NILE,
    },
  });
  const tenant12Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T12.id } });
  // idx0 的轮转组是 0;选一个"今天轮到组 3"的窗口,让 idx0 **不在**今天的轮转集里 ——
  // 唯一能把它拉进必扫集的只剩「有 CREDITED 订单」这一项。
  const windowDate12 = dateForGroup('2026-01-01', 3);
  const { start: s12, end: e12 } = dayWindowBounds(windowDate12, 0);
  rows[ADDR12] = [{ transaction_id: `tx12-${slug}`, value: '9000000', from: 'F12', to: ADDR12, block_timestamp: s12.getTime() + 1000, event_index: 0 }];
  headMs = e12.getTime() + FULLY_SYNCED_BUFFER_MS;
  const r12 = await runChainEvidenceForTenantNetwork(tenant12Row, NILE, windowDate12, { trigger: 'MANUAL' });
  check('⑫状态:取全了(有订单的地址被必扫集捞了进来,不是"今天没扫、也没关系")', r12.status === 'complete', JSON.stringify(r12));
  check('⑫应扫=实扫=1(唯一地址,且不在今天的轮转组里)', r12.expected === 1 && r12.scanned === 1, JSON.stringify(r12));
  const obs12 = await prisma.reconObservation.findFirst({ where: { tenantId: T12.id, dimension: dim, factKey: `tx12-${slug}:0` } });
  check('⑫这笔转账真的被观测到了(不是"expected 凑巧等于 1"的巧合)', !!obs12, String(!!obs12));

  // ── ①b(D-491)国库地址与充值地址各有一笔**付出**的转账(from = 该地址)→ 两笔都进了
  //    ReconObservation,raw.from/raw.to 与桩一致(任务卡行为 1 要求"收、付两向转账各几笔",
  //    此前 E2E 全程只有一笔"收"方向,没有任何"付"方向的桩数据,这条红线没有测试锁住)───
  const TREASURY13 = `TTreasuryPay${slug}`.slice(0, 34);
  const ADDR13 = `TAddrPayout${slug}`.slice(0, 34);
  const EXTERNAL13 = `TExternalSink${slug}`.slice(0, 34);
  const T13 = await prisma.tenant.create({
    data: {
      slug: `${slug}-payout`, name: 'Chain Evidence Payout Direction', status: 'ACTIVE',
      config: { custody: { enabled: [NILE], tron: { verified: true }, treasury: { tron: [TREASURY13] } }, timezone: 0 },
    },
  });
  trackTenant(T13.id);
  await prisma.depositAddress.create({ data: { tenantId: T13.id, userId: `${ADDR13}-usr`, family: 'TRON', address: ADDR13, derivationIndex: 0, watchUntil: null } });
  const tenant13Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T13.id } });
  check('①b前置:国库地址写进了 custody', treasuryAddressSet(tenant13Row).tron.includes(TREASURY13), JSON.stringify(treasuryAddressSet(tenant13Row)));
  // idx0 的轮转组是 0,选一个"今天轮到组 0"的窗口,让 ADDR13 一定在今天的轮转集里
  // (只是为了让 ADDR13 被扫到,与本行为要验的"付出方向"本身无关)。
  const windowDate13 = dateForGroup('2026-01-01', 0);
  const { start: s13, end: e13 } = dayWindowBounds(windowDate13, 0);
  rows[TREASURY13] = [{ transaction_id: `tx13-treasury-${slug}`, value: '7000000', from: TREASURY13, to: EXTERNAL13, block_timestamp: s13.getTime() + 1000, event_index: 0 }];
  rows[ADDR13] = [{ transaction_id: `tx13-addr-${slug}`, value: '3000000', from: ADDR13, to: EXTERNAL13, block_timestamp: s13.getTime() + 2000, event_index: 0 }];
  headMs = e13.getTime() + FULLY_SYNCED_BUFFER_MS;
  const r13 = await runChainEvidenceForTenantNetwork(tenant13Row, NILE, windowDate13, { trigger: 'MANUAL' });
  check('①b状态:取全了', r13.status === 'complete', JSON.stringify(r13));
  const obsTreasuryOut = await prisma.reconObservation.findFirst({ where: { tenantId: T13.id, dimension: dim, factKey: `tx13-treasury-${slug}:0` } });
  const obsAddrOut = await prisma.reconObservation.findFirst({ where: { tenantId: T13.id, dimension: dim, factKey: `tx13-addr-${slug}:0` } });
  check(
    '①b国库地址的付出转账进了 ReconObservation,raw.from/raw.to 与桩一致',
    (obsTreasuryOut?.raw as { from?: string; to?: string } | null)?.from === TREASURY13
      && (obsTreasuryOut?.raw as { from?: string; to?: string } | null)?.to === EXTERNAL13,
    JSON.stringify(obsTreasuryOut?.raw),
  );
  check(
    '①b充值地址的付出转账进了 ReconObservation,raw.from/raw.to 与桩一致',
    (obsAddrOut?.raw as { from?: string; to?: string } | null)?.from === ADDR13
      && (obsAddrOut?.raw as { from?: string; to?: string } | null)?.to === EXTERNAL13,
    JSON.stringify(obsAddrOut?.raw),
  );

  // ── ①c(D-491)取数请求不带 only_to/only_from,且国库地址确实被请求过 ──────────────
  const badRequests = requestLog.filter((r) => /[?&](only_to|only_from)=/.test(r.qs));
  check('①c全程没有任何请求带 only_to / only_from(收付两向都要取,D-486 ⑤)', badRequests.length === 0, JSON.stringify(badRequests));
  check('①c国库地址确实被请求过(不是"国库地址干脆没被扫、所以自然没带 only_to")', requestLog.some((r) => r.addr === TREASURY13), JSON.stringify([...new Set(requestLog.map((r) => r.addr))]));

  console.log(`桩收到 ${requestCount} 次请求`);
  if (failed) process.exitCode = 1;
}

runE2E(main, '链上独立取数 · TRON 同源');
