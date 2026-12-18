// 链上独立取数 · EVM 同源 · 服务层 E2E(战役「对账优化」T7e,betting_test 专用)。
// PRD:docs/prd/2026-09-22-reconciliation-system.md §2.0.4 · §2.2.1 · §2.2.2 · §2.2.4 · §2.2.5
// 任务卡:docs/campaigns/2026-09-02-对账优化/task-07e-以太坊与Arbitrum同源取数.md
//
// ── 载体 ──────────────────────────────────────────────────────────────────
// 与 `e2e-chain-evidence-tron.ts` / `e2e-deposit-scan-lag.ts` 同一个做法:起**本地 JSON-RPC
// 桩**(127.0.0.1)模拟 `eth_chainId` / `eth_blockNumber` / `eth_getBlockByNumber` /
// `eth_getLogs`,链登记表在**模块加载时**读 env(`RPC_URL_ARBSEPOLIA`)——所以先起桩、再
// `import()` 业务模块。走**测试网 ARBITRUM_SEPOLIA**(任务卡第 4 节「行为」明确指定),不是
// 主网 ARBITRUM ——与 T7a 用 NILE 同一个理由:通道能力声明里它必须有一行真实声明。
//
// ── 桩的「区块时钟」──────────────────────────────────────────────────────────
// 真实 Arbitrum 一天约 34.56 万块,直接套用会让每个测试用例都要在桩里走几十次切片请求。
// 桩改用 1 小时一块(`BLOCK_INTERVAL_SEC`)——不影响被测代码半个字节(它从 `eth_getBlockByNumber`
// 拿到的时间戳二分找块,不关心"块间隔"这件事本身),但让一天只有 24 个块,切片/确认数的算术
// 全部落在两位数以内,人工可核对。
//
// ── 覆盖(对应任务卡第 4 节「行为」1-13)──────────────────────────────────────
//   ① 冷地址上的一笔转账进 ReconObservation,字段逐项对;ReconRun 覆盖率对
//   ② 同一窗口再跑一次(经 runChainEvidenceSweep)→ 存证不增行、ReconRun 不重跑
//   ③ 内容变了、以补跑方式直调取数函数 → 新写一行,旧行不动
//   ②b 请求形状锁住:收付两向都查过、国库地址出现在某组 topic 里、每组地址数 ≤ 200、
//      区块区间落在窗口换算出的范围内
//   ④ 桩对大区间报错 → 自动对半切后取全;
//   ④b 对 1 块区间也报错 → 「核不了」并写明原因
//   ⑤ 窗口终点块确认数不够 → 「核不了(节点未追上(确认数不足))」
//   ⑥ derivationIndex 缺一个 → 「核不了(地址集不完整)」
//   ⑦ 请求预算调小 → 覆盖率 < 100%,原因带百分比
//   ⑧ 能力声明改为未实现之后,定时任务跑不到它,出现在"未接入对账"
//   ⑨ 不经扫链:ChainCursor / ChainScanStatus / DepositOrder 数量不变
//   ⑩ 不动钱:Posting / JournalEntry 数量不变
//   ⑪ 隔离:租户 B 的地址不出现在 A 的存证与请求里
//   ⑫ 国库地址与充值地址各有一笔**付出**的转账(from = 该地址)→ 两笔都进了 ReconObservation
//   ⑬ Arbitrum 两种切法在同一桩数据上产出等价的存证(条数与内容一致)
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { ethers } from 'ethers';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const ARB_SEPOLIA = 'ARBITRUM_SEPOLIA' as const;
const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');
const BLOCK_INTERVAL_SEC = 3600; // 桩的假块间隔:1 小时一块 → 一天 24 块,算术好核对
const hex = (n: number | bigint) => '0x' + BigInt(n).toString(16);
const pad = (addr: string) => '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');

let addrCounter = 0;
function genAddr(): string {
  addrCounter++;
  return ethers.getAddress('0x' + addrCounter.toString(16).padStart(40, '0'));
}

/** 反解:从 `baseISODate` 起找一个 `windowDate`,使它的 `dayIndex % 7 === targetGroup`(tz=0)。 */
function dateForGroup(baseISODate: string, targetGroup: number): string {
  const base = new Date(`${baseISODate}T00:00:00Z`);
  const base0 = base.getTime() + 86_400_000;
  const dayIndex0 = base0 / 86_400_000;
  const delta = (((targetGroup - (dayIndex0 % 7)) % 7) + 7) % 7;
  return new Date(base.getTime() + delta * 86_400_000).toISOString().slice(0, 10);
}

interface Row { contract: string; from: string; to: string; value: bigint; blockNumber: number; txHash: string; logIndex: number }
const ROWS: Row[] = [];
let HEAD = 0;
/**
 * 个别块的时间戳覆盖(默认线性时钟 `n*BLOCK_INTERVAL_SEC` 不够用的场景)。
 * 用于⑤:构造"确认数不够,但墙钟缓冲已经够了"这个**只有确认数判据能拦住**的场景——
 * 线性时钟下 `windowEndBlock+1` 的时间戳恒等于窗口终点本身(二分找块的定义决定的,
 * 与块间隔无关),缓冲判据永远不可能先满足;这里让某个具体块的时间戳跳变,制造两个
 * 判据的真实分歧,而不是巧合地两条都红。
 */
const tsOverride: Record<number, number> = {};
let failNextNGetLogs = 0;
let alwaysFailGetLogs = false;
const requestLog: { fromBlock: number; toBlock: number; topics: unknown[]; address: unknown }[] = [];
let requestCount = 0;

function matchesTopics(logTopics: string[], filterTopics: (string | string[] | null | undefined)[]): boolean {
  for (let i = 0; i < filterTopics.length; i++) {
    const want = filterTopics[i];
    if (want === null || want === undefined) continue;
    const wants = (Array.isArray(want) ? want : [want]).map((w) => w.toLowerCase());
    if (!wants.includes((logTopics[i] ?? '').toLowerCase())) return false;
  }
  return true;
}

function buildLog(r: Row) {
  return {
    address: r.contract,
    topics: [TRANSFER_TOPIC, pad(r.from), pad(r.to)],
    data: '0x' + r.value.toString(16).padStart(64, '0'),
    blockNumber: hex(r.blockNumber),
    blockHash: '0x' + r.blockNumber.toString(16).padStart(64, '0'),
    transactionHash: r.txHash,
    transactionIndex: '0x0',
    logIndex: hex(r.logIndex),
    removed: false,
  };
}

async function handleRpc(r: { method: string; params?: unknown[] }): Promise<unknown> {
  const p = (r.params ?? []) as unknown[];
  switch (r.method) {
    case 'eth_chainId': return '0x66eee'; // 421614(Arbitrum Sepolia 真实 chainId)
    case 'eth_blockNumber': return hex(HEAD);
    case 'eth_getBlockByNumber': {
      const n = Number(BigInt(p[0] as string));
      const ts = tsOverride[n] ?? n * BLOCK_INTERVAL_SEC;
      return { number: hex(n), timestamp: hex(ts), hash: '0x' + n.toString(16).padStart(64, '0') };
    }
    case 'eth_getLogs': {
      requestCount++;
      const f = p[0] as { fromBlock: string; toBlock: string; topics: (string | string[] | null)[]; address: string | string[] };
      const from = Number(BigInt(f.fromBlock));
      const to = Number(BigInt(f.toBlock));
      requestLog.push({ fromBlock: from, toBlock: to, topics: f.topics, address: f.address });
      if (alwaysFailGetLogs) throw new Error('stub: getLogs down (permanent)');
      if (failNextNGetLogs > 0) { failNextNGetLogs--; throw new Error('stub: getLogs down (scripted)'); }
      const addrSet = new Set((Array.isArray(f.address) ? f.address : [f.address]).map((a) => a.toLowerCase()));
      return ROWS
        .filter((row) => addrSet.has(row.contract.toLowerCase()) && row.blockNumber >= from && row.blockNumber <= to
          && matchesTopics([TRANSFER_TOPIC, pad(row.from), pad(row.to)], f.topics))
        .map(buildLog);
    }
    default: throw new Error(`桩不认识 ${r.method}`);
  }
}

function startStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', async () => {
        const parsed = JSON.parse(body) as { method: string; params?: unknown[]; id: unknown } | { method: string; params?: unknown[]; id: unknown }[];
        const one = async (r: { method: string; params?: unknown[]; id: unknown }) => {
          try { return { jsonrpc: '2.0', id: r.id, result: await handleRpc(r) }; }
          catch (e) { return { jsonrpc: '2.0', id: r.id, error: { code: -32000, message: (e as Error).message } }; }
        };
        const out = Array.isArray(parsed) ? await Promise.all(parsed.map(one)) : await one(parsed);
        res.end(JSON.stringify(out));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

async function main() {
  const stub = await startStub();
  const { onCleanup } = await import('./e2eCleanup');
  onCleanup('本地 EVM JSON-RPC 桩', async () => stub.close());
  process.env.RPC_URL_ARBSEPOLIA = stub.url; // 必须在 import 业务模块之前(env 在模块加载时被读)

  const { networkConfig } = await import('../src/lib/networks');
  const { runEvmChainEvidenceForTenantNetwork } = await import('../src/lib/chainEvidenceEvm');
  const { runChainEvidenceSweep } = await import('../src/lib/chainEvidence');
  const { dayWindowBounds, dimensionOf } = await import('../src/lib/chainEvidenceSpec');
  const { CHANNEL_CAPABILITIES } = await import('../src/lib/reconChannelCapability');
  const { treasuryAddressSet } = await import('../src/lib/custody');
  // **本文件测的是同源**(2026-09-27 T7b 第②段补):`custody.ts` 经 `tenant.ts` 间接触发 Next 的 `@next/env`,
  // 会把主树 `.env` 里 PO 填的平台第三方 key(`ETHERSCAN_API_KEY`)装进本进程——不摘掉的话夹具租户会按
  // 「平台 key」选用第三方,要么把同源断言测成第三方的结果,要么拿真实 key 去打真实 Etherscan。
  // 摘掉(不打印),收尾还原;第三方路径由 `e2e-chain-evidence-thirdparty*.ts` 专门测。
  const realPlatformThirdPartyKey = process.env.ETHERSCAN_API_KEY;
  delete process.env.ETHERSCAN_API_KEY;
  onCleanup('还原平台 Etherscan key(不打印)', async () => {
    if (realPlatformThirdPartyKey !== undefined) process.env.ETHERSCAN_API_KEY = realPlatformThirdPartyKey;
  });

  const cfg = networkConfig(ARB_SEPOLIA);
  check('前置:Arbitrum Sepolia 走的是本地桩地址(env 在 import 前注入)', cfg.rpcUrl === stub.url, cfg.rpcUrl);
  check('前置:Arbitrum Sepolia 有代币合约(USDC)', cfg.tokens.length > 0);
  check('前置:确认数是 3(networkSpec 登记值)', cfg.confirmations === 3, String(cfg.confirmations));
  if (failed) { process.exitCode = 1; return; }
  const CONTRACT = cfg.tokens[0].contract;
  const dim = dimensionOf(ARB_SEPOLIA);

  function windowBlocks(windowDate: string) {
    const { start, end } = dayWindowBounds(windowDate, 0);
    const startSec = Math.floor(start.getTime() / 1000);
    const endSec = Math.floor(end.getTime() / 1000);
    const windowStartBlock = Math.ceil(startSec / BLOCK_INTERVAL_SEC);
    const windowEndBlock = Math.ceil(endSec / BLOCK_INTERVAL_SEC) - 1;
    return { windowStartBlock, windowEndBlock, startSec, endSec };
  }

  const slug = `cee-e2e-${Date.now().toString(36)}`;

  // ══════════════════════════════════════════════════════════════════════
  // ①②③:主场景 —— 冷地址一笔转账、调度器幂等、直调补跑
  // ══════════════════════════════════════════════════════════════════════
  const TREASURY = genAddr();
  const T = await prisma.tenant.create({
    data: {
      slug, name: 'Chain Evidence EVM E2E', status: 'ACTIVE',
      config: { custody: { enabled: [ARB_SEPOLIA], treasury: { evm: [TREASURY] } }, timezone: 0 },
    },
  });
  trackTenant(T.id);
  const tenantARow = await prisma.tenant.findUniqueOrThrow({ where: { id: T.id } });
  check('前置:国库地址写进了 custody', treasuryAddressSet(tenantARow).evm.map((a) => a.toLowerCase()).includes(TREASURY.toLowerCase()), JSON.stringify(treasuryAddressSet(tenantARow)));

  let aIdx = 0;
  const addAddrA = async (address: string): Promise<number> => {
    const idx = aIdx++;
    await prisma.depositAddress.create({ data: { tenantId: T.id, userId: `${address}-usr`, family: 'EVM', address, derivationIndex: idx, watchUntil: null } });
    return idx;
  };
  const ADDR_HOT = genAddr();
  const ADDR_COLD_WITH_DEPOSIT = genAddr();
  const ADDR_COLD_EMPTY = genAddr();
  await addAddrA(ADDR_HOT); // idx0
  const idxColdDep = await addAddrA(ADDR_COLD_WITH_DEPOSIT); // idx1
  await addAddrA(ADDR_COLD_EMPTY); // idx2

  const windowDate1 = dateForGroup('2026-01-01', idxColdDep % 7);
  const { windowStartBlock: ws1, windowEndBlock: we1 } = windowBlocks(windowDate1);
  const TX1 = '0x' + '11'.repeat(32);
  ROWS.push({ contract: CONTRACT, from: 'F', to: ADDR_COLD_WITH_DEPOSIT, value: 1_000_000n, blockNumber: ws1 + 1, txHash: TX1, logIndex: 0 });
  HEAD = we1 + 2; // 确认数 = HEAD - we1 + 1 = 3,恰好满足

  const reqBefore1 = requestLog.length;
  const r1 = await runEvmChainEvidenceForTenantNetwork(tenantARow, ARB_SEPOLIA, windowDate1, { trigger: 'MANUAL' });
  check('①状态:取全了', r1.status === 'complete', JSON.stringify(r1));
  check('①写了 1 条新观测', r1.written === 1, String(r1.written));
  const obs1 = await prisma.reconObservation.findMany({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1 } });
  check('①ReconObservation 恰好 1 行', obs1.length === 1, String(obs1.length));
  check('①factKey 用了"哈希:logIndex"', obs1[0]?.factKey === `${TX1}:0`, obs1[0]?.factKey);
  check('①sourceKind 是 SAME_SOURCE', obs1[0]?.sourceKind === 'SAME_SOURCE');
  check('①raw 原样存了对方那一条(to/from/value/token)', (() => {
    const raw = obs1[0]?.raw as { to?: string; from?: string; value?: string; token?: string } | null;
    return raw?.to?.toLowerCase() === ADDR_COLD_WITH_DEPOSIT.toLowerCase() && raw?.value === '1000000' && raw?.token === cfg.tokens[0].symbol;
  })(), JSON.stringify(obs1[0]?.raw));
  check('①windowDate 归到了正确的日期', obs1[0]?.windowDate === windowDate1);
  const run1 = await prisma.reconRun.findFirst({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1 }, orderBy: { finishedAt: 'desc' } });
  check('①ReconRun 覆盖率:应扫=实扫,且都 > 0', run1?.expectedCount === run1?.scannedCount && (run1?.expectedCount ?? 0) > 0, JSON.stringify(run1 && { expected: run1.expectedCount, scanned: run1.scannedCount }));
  check('①ReconRun 一致/不一致计数按 D-486②填 0(取数层不下结论)', run1?.consistentCount === 0 && run1?.mismatchCount === 0);

  // ── 请求形状锁住(任务卡「行为」2)──────────────────────────────────────────
  const reqs1 = requestLog.slice(reqBefore1);
  const hasToDir = reqs1.some((r) => r.topics[1] == null && r.topics[2] != null);
  const hasFromDir = reqs1.some((r) => r.topics[1] != null && r.topics[2] == null);
  check('②b收、付两种 topic 位置都查过', hasToDir && hasFromDir, JSON.stringify(reqs1.map((r) => r.topics)));
  const treasuryTopic = pad(TREASURY);
  const treasuryQueried = reqs1.some((r) => {
    const flat = ([r.topics[1], r.topics[2]].flat().filter(Boolean) as string[]).map((t) => t.toLowerCase());
    return flat.includes(treasuryTopic);
  });
  check('②b国库地址出现在某组 topic 里', treasuryQueried, JSON.stringify(reqs1.map((r) => r.topics)));
  const allGroupsSmall = reqs1.every((r) => {
    const t1 = Array.isArray(r.topics[1]) ? (r.topics[1] as string[]).length : 0;
    const t2 = Array.isArray(r.topics[2]) ? (r.topics[2] as string[]).length : 0;
    return Math.max(t1, t2) <= 200;
  });
  check('②b每组地址数 ≤ 200', allGroupsSmall);
  const rangeWithinWindow = reqs1.every((r) => r.fromBlock >= ws1 && r.toBlock <= we1);
  check('②b区块区间落在窗口换算出的范围内', rangeWithinWindow, JSON.stringify(reqs1.map((r) => [r.fromBlock, r.toBlock])));

  // ── ② 同一窗口再跑一次(经调度器)→ 存证不增行、ReconRun 不重跑 ────────────────
  const { end: e1 } = dayWindowBounds(windowDate1, 0);
  const sweepNow2 = new Date(e1.getTime() + 3_600_000 + 1);
  await runChainEvidenceSweep(sweepNow2, { onlyTenantIds: [T.id] }); // L-189:共享库里别的租户不该被这次桩扫到
  const runsAfterSweep = await prisma.reconRun.count({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1 } });
  const obsAfterSweep = await prisma.reconObservation.count({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1 } });
  check('②调度器幂等:已有 ReconRun 的窗口不重跑', runsAfterSweep === 1, `runs=${runsAfterSweep}`);
  check('②调度器幂等:存证不增行', obsAfterSweep === 1, `obs=${obsAfterSweep}`);

  // ── ③ 以补跑方式调用(直调取数函数,不走调度器幂等)→ 新写一行,旧行不动 ───────
  ROWS[0] = { ...ROWS[0], value: 2_000_000n }; // 内容变了(金额),factKey 不变(同一笔交易)
  const r3 = await runEvmChainEvidenceForTenantNetwork(tenantARow, ARB_SEPOLIA, windowDate1, { trigger: 'MANUAL' });
  check('③补跑成功', r3.status === 'complete', JSON.stringify(r3));
  const obsAfter3 = await prisma.reconObservation.findMany({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1, factKey: `${TX1}:0` }, orderBy: { observedAt: 'asc' } });
  check('③新写一行(同一 factKey 内容变了 → 两条内容指纹不同的记录)', obsAfter3.length === 2, String(obsAfter3.length));
  check('③旧行不动(第一行金额仍是原值)', (obsAfter3[0]?.raw as { value?: string })?.value === '1000000');
  check('③新行是新值', (obsAfter3[1]?.raw as { value?: string })?.value === '2000000');
  const runsAfter3 = await prisma.reconRun.count({ where: { tenantId: T.id, dimension: dim, windowDate: windowDate1 } });
  check('③补跑又写了一行新的 ReconRun(补跑不做幂等短路)', runsAfter3 === 2, `runs=${runsAfter3}`);

  // ══════════════════════════════════════════════════════════════════════
  // ④ 切片:桩对大区间报错 → 自动对半切后取全
  // ══════════════════════════════════════════════════════════════════════
  const T4 = await prisma.tenant.create({ data: { slug: `${slug}-slice-ok`, name: 'Chain Evidence EVM Slice OK', status: 'ACTIVE', config: { custody: { enabled: [ARB_SEPOLIA] }, timezone: 0 } } });
  trackTenant(T4.id);
  const ADDR4 = genAddr();
  await prisma.depositAddress.create({ data: { tenantId: T4.id, userId: `${ADDR4}-usr`, family: 'EVM', address: ADDR4, derivationIndex: 0, watchUntil: null } });
  const tenant4Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T4.id } });
  const windowDate4 = dateForGroup('2026-02-01', 0); // 单地址 idx0,需落在轮转组 0 那天才会被扫到
  const { windowStartBlock: ws4, windowEndBlock: we4 } = windowBlocks(windowDate4);
  const TX4 = '0x' + '44'.repeat(32);
  ROWS.push({ contract: CONTRACT, from: 'F4', to: ADDR4, value: 5n, blockNumber: ws4 + 1, txHash: TX4, logIndex: 0 });
  HEAD = we4 + 2;
  failNextNGetLogs = 3; // 前 3 次请求(无论方向)都报错,逼对半切到能成功的段大小
  const r4 = await runEvmChainEvidenceForTenantNetwork(tenant4Row, ARB_SEPOLIA, windowDate4, { trigger: 'MANUAL' });
  check('④对半切后取全了', r4.status === 'complete', JSON.stringify(r4));
  check('④转账还是被观测到了(不是切丢了数据)', r4.written === 1, String(r4.written));
  failNextNGetLogs = 0;

  // ── ④b 对 1 块区间也报错 → 「核不了」并写明原因 ──────────────────────────────
  const T4b = await prisma.tenant.create({ data: { slug: `${slug}-slice-fail`, name: 'Chain Evidence EVM Slice Fail', status: 'ACTIVE', config: { custody: { enabled: [ARB_SEPOLIA] }, timezone: 0 } } });
  trackTenant(T4b.id);
  const ADDR4B = genAddr();
  await prisma.depositAddress.create({ data: { tenantId: T4b.id, userId: `${ADDR4B}-usr`, family: 'EVM', address: ADDR4B, derivationIndex: 0, watchUntil: null } });
  const tenant4bRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T4b.id } });
  const windowDate4b = dateForGroup('2026-02-10', 0);
  const { windowEndBlock: we4b } = windowBlocks(windowDate4b);
  HEAD = we4b + 2;
  alwaysFailGetLogs = true;
  const r4b = await runEvmChainEvidenceForTenantNetwork(tenant4bRow, ARB_SEPOLIA, windowDate4b, { trigger: 'MANUAL' });
  alwaysFailGetLogs = false;
  check('④b核不了', r4b.status === 'unresolvable', JSON.stringify(r4b));
  check('④b原因点名"核不了"(区间过大或结果过多)', !!r4b.reason && r4b.reason.includes('核不了'), r4b.reason);

  // ══════════════════════════════════════════════════════════════════════
  // ⑤ 窗口终点块确认数不够 → 核不了(节点未追上(确认数不足))
  // ══════════════════════════════════════════════════════════════════════
  const T5 = await prisma.tenant.create({ data: { slug: `${slug}-conf`, name: 'Chain Evidence EVM Confirmations', status: 'ACTIVE', config: { custody: { enabled: [ARB_SEPOLIA] }, timezone: 0 } } });
  trackTenant(T5.id);
  const ADDR5 = genAddr();
  await prisma.depositAddress.create({ data: { tenantId: T5.id, userId: `${ADDR5}-usr`, family: 'EVM', address: ADDR5, derivationIndex: 0, watchUntil: null } });
  const tenant5Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T5.id } });
  const windowDate5 = dateForGroup('2026-02-19', 0);
  const { windowEndBlock: we5, endSec: endSec5 } = windowBlocks(windowDate5);
  // **线性时钟下这两条判据永远同时红,不能证明是确认数这一条单独在拦**:`windowEndBlock+1`
  // 的时间戳按二分找块的定义恒等于窗口终点本身(与块间隔无关),墙钟缓冲判据永远不可能
  // 先满足。所以让 `windowEndBlock+1` 这一个块的时间戳单独跳到"缓冲已经够了"那一侧,
  // 制造两个判据真实分歧——缓冲够了、确认数仍不够(2 < 3),只有确认数判据能拦住这一格。
  HEAD = we5 + 1; // 确认数 = HEAD - we5 + 1 = 2 < 3(所需)
  tsOverride[HEAD] = endSec5 + 3_600 + 10; // 缓冲(1 小时)已经够了
  const r5 = await runEvmChainEvidenceForTenantNetwork(tenant5Row, ARB_SEPOLIA, windowDate5, { trigger: 'MANUAL' });
  delete tsOverride[HEAD];
  check('⑤核不了', r5.status === 'unresolvable', JSON.stringify(r5));
  check('⑤原因是"节点未追上(确认数不足)"', r5.reason === '节点未追上(确认数不足)', r5.reason);

  // ══════════════════════════════════════════════════════════════════════
  // ⑥ derivationIndex 缺一个 → 核不了(地址集不完整)
  // ══════════════════════════════════════════════════════════════════════
  const T6 = await prisma.tenant.create({ data: { slug: `${slug}-gap`, name: 'Chain Evidence EVM Gap', status: 'ACTIVE', config: { custody: { enabled: [ARB_SEPOLIA] }, timezone: 0 } } });
  trackTenant(T6.id);
  const ADDR6A = genAddr(); const ADDR6B = genAddr();
  await prisma.depositAddress.create({ data: { tenantId: T6.id, userId: `${ADDR6A}-usr`, family: 'EVM', address: ADDR6A, derivationIndex: 0, watchUntil: null } });
  await prisma.depositAddress.create({ data: { tenantId: T6.id, userId: `${ADDR6B}-usr`, family: 'EVM', address: ADDR6B, derivationIndex: 2, watchUntil: null } }); // 缺 1
  const tenant6Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T6.id } });
  const r6 = await runEvmChainEvidenceForTenantNetwork(tenant6Row, ARB_SEPOLIA, '2026-03-01', { trigger: 'MANUAL' }); // ⑥ 地址集不完整在算轮转之前就早退,日期不受组约束
  check('⑥核不了', r6.status === 'unresolvable', JSON.stringify(r6));
  check('⑥原因是"地址集不完整"', !!r6.reason && r6.reason.includes('地址集不完整'), r6.reason);

  // ══════════════════════════════════════════════════════════════════════
  // ⑦ 请求预算调小 → 覆盖率 < 100%,原因带百分比
  // ══════════════════════════════════════════════════════════════════════
  const T7 = await prisma.tenant.create({ data: { slug: `${slug}-budget`, name: 'Chain Evidence EVM Budget', status: 'ACTIVE', config: { custody: { enabled: [ARB_SEPOLIA] }, timezone: 0 } } });
  trackTenant(T7.id);
  const ADDR7 = genAddr();
  await prisma.depositAddress.create({ data: { tenantId: T7.id, userId: `${ADDR7}-usr`, family: 'EVM', address: ADDR7, derivationIndex: 0, watchUntil: null } });
  const tenant7Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T7.id } });
  const windowDate7 = dateForGroup('2026-03-09', 0);
  const { windowEndBlock: we7 } = windowBlocks(windowDate7);
  HEAD = we7 + 2;
  const r7 = await runEvmChainEvidenceForTenantNetwork(tenant7Row, ARB_SEPOLIA, windowDate7, { trigger: 'MANUAL', requestBudget: 1 }); // 1 个地址,两个方向,预算只够 1 次请求
  check('⑦核不了', r7.status === 'unresolvable', JSON.stringify(r7));
  check('⑦覆盖率 < 100%', r7.scanned < r7.expected, `${r7.scanned}/${r7.expected}`);
  check('⑦原因带覆盖百分比', !!r7.reason && /覆盖 \d+%/.test(r7.reason), r7.reason);

  // ══════════════════════════════════════════════════════════════════════
  // ⑧ 能力声明:把 ARBITRUM_SEPOLIA 临时标成"未实现" → 任务不跑它,出现在"未接入对账"
  // ══════════════════════════════════════════════════════════════════════
  const originalImpl = CHANNEL_CAPABILITIES.ARBITRUM_SEPOLIA.evidenceImpl;
  (CHANNEL_CAPABILITIES.ARBITRUM_SEPOLIA as { evidenceImpl: string }).evidenceImpl = 'NOT_IMPLEMENTED';
  const now8 = Date.now() + 400 * 86_400_000; // 随便一个远未来时刻,只看 notWiredNetworks
  const sweep8 = await runChainEvidenceSweep(new Date(now8), { onlyTenantIds: [T.id] });
  check('⑧ARBITRUM_SEPOLIA 出现在"未接入对账"列表', sweep8.notWiredNetworks.includes('ARBITRUM_SEPOLIA'), JSON.stringify(sweep8.notWiredNetworks));
  check('⑧本轮 entries 里没有任何 ARBITRUM_SEPOLIA 网络的记录(任务没跑它)', !sweep8.entries.some((e) => e.network === 'ARBITRUM_SEPOLIA'), JSON.stringify(sweep8.entries.map((e) => e.network)));
  (CHANNEL_CAPABILITIES.ARBITRUM_SEPOLIA as { evidenceImpl: string }).evidenceImpl = originalImpl;

  // ══════════════════════════════════════════════════════════════════════
  // ⑨⑩ 不经扫链 · 不动钱
  // ══════════════════════════════════════════════════════════════════════
  const [cursorBefore, statusBefore, orderBefore] = await Promise.all([
    prisma.chainCursor.count({ where: { tenantId: T.id } }),
    prisma.chainScanStatus.count({ where: { tenantId: T.id } }),
    prisma.depositOrder.count({ where: { tenantId: T.id } }),
  ]);
  const windowDate9 = dateForGroup('2026-01-01', (aIdx) % 7);
  const { windowEndBlock: we9 } = windowBlocks(windowDate9);
  HEAD = we9 + 2;
  await runEvmChainEvidenceForTenantNetwork(tenantARow, ARB_SEPOLIA, windowDate9, { trigger: 'MANUAL' });
  const [cursorAfter, statusAfter, orderAfter] = await Promise.all([
    prisma.chainCursor.count({ where: { tenantId: T.id } }),
    prisma.chainScanStatus.count({ where: { tenantId: T.id } }),
    prisma.depositOrder.count({ where: { tenantId: T.id } }),
  ]);
  check('⑨ChainCursor 数量不变(不经扫链)', cursorBefore === cursorAfter, `${cursorBefore}→${cursorAfter}`);
  check('⑨ChainScanStatus 数量不变', statusBefore === statusAfter, `${statusBefore}→${statusAfter}`);
  check('⑨DepositOrder 数量不变(从不建单)', orderBefore === orderAfter && orderAfter === 0, `${orderBefore}→${orderAfter}`);

  const [postingCount, journalCount] = await Promise.all([
    prisma.posting.count({ where: { journalEntry: { tenantId: T.id } } }),
    prisma.journalEntry.count({ where: { tenantId: T.id } }),
  ]);
  check('⑩没有任何分录(从不 postJournal)', postingCount === 0 && journalCount === 0, `postings=${postingCount} journals=${journalCount}`);

  // ══════════════════════════════════════════════════════════════════════
  // ⑪ 隔离:租户 B 的地址不出现在 A 的存证与请求里
  // ══════════════════════════════════════════════════════════════════════
  const T2 = await prisma.tenant.create({
    data: { slug: `${slug}-b`, name: 'Chain Evidence EVM E2E (isolation)', status: 'ACTIVE', config: { custody: { enabled: [ARB_SEPOLIA] }, timezone: 0 } },
  });
  trackTenant(T2.id);
  const tenantBRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T2.id } });
  const ADDR_B = genAddr();
  await prisma.depositAddress.create({ data: { tenantId: T2.id, userId: `${ADDR_B}-usr`, family: 'EVM', address: ADDR_B, derivationIndex: 0, watchUntil: null } });
  const windowDate11 = dateForGroup('2026-03-18', 0); // ADDR_B 是 idx0,需落在轮转组 0
  const { windowStartBlock: ws11, windowEndBlock: we11 } = windowBlocks(windowDate11);
  const TXB = '0x' + 'bb'.repeat(32);
  ROWS.push({ contract: CONTRACT, from: 'FB', to: ADDR_B, value: 500_000n, blockNumber: ws11 + 1, txHash: TXB, logIndex: 0 });
  HEAD = we11 + 2;
  const r11 = await runEvmChainEvidenceForTenantNetwork(tenantARow, ARB_SEPOLIA, windowDate11, { trigger: 'MANUAL' });
  check('⑪租户 A 这一轮没有观测到租户 B 的那笔(A 的地址集里根本没有 B 的地址)', r11.written === 0, JSON.stringify(r11));
  const obsB = await prisma.reconObservation.count({ where: { tenantId: T2.id } });
  check('⑪租户 B 的存证仍是 0(没人替它跑过)', obsB === 0, String(obsB));
  const rB = await runEvmChainEvidenceForTenantNetwork(tenantBRow, ARB_SEPOLIA, windowDate11, { trigger: 'MANUAL' });
  check('⑪对租户 B 显式调用 → 它自己的那笔进了它自己的存证', rB.written === 1, JSON.stringify(rB));
  const obsAforTenantB = await prisma.reconObservation.count({ where: { tenantId: T.id, dimension: dim, factKey: `${TXB}:0` } });
  check('⑪租户 B 的观测没有串到租户 A 名下', obsAforTenantB === 0, String(obsAforTenantB));

  // ══════════════════════════════════════════════════════════════════════
  // ⑫ 国库地址与充值地址各有一笔**付出**的转账(from = 该地址)
  // ══════════════════════════════════════════════════════════════════════
  const TREASURY13 = genAddr();
  const ADDR13 = genAddr();
  const EXTERNAL13 = genAddr();
  const T13 = await prisma.tenant.create({
    data: { slug: `${slug}-payout`, name: 'Chain Evidence EVM Payout Direction', status: 'ACTIVE', config: { custody: { enabled: [ARB_SEPOLIA], treasury: { evm: [TREASURY13] } }, timezone: 0 } },
  });
  trackTenant(T13.id);
  await prisma.depositAddress.create({ data: { tenantId: T13.id, userId: `${ADDR13}-usr`, family: 'EVM', address: ADDR13, derivationIndex: 0, watchUntil: null } });
  const tenant13Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T13.id } });
  check('⑫前置:国库地址写进了 custody', treasuryAddressSet(tenant13Row).evm.map((a) => a.toLowerCase()).includes(TREASURY13.toLowerCase()), JSON.stringify(treasuryAddressSet(tenant13Row)));
  const windowDate13 = dateForGroup('2026-03-27', 0); // ADDR13 是 idx0,需落在轮转组 0(TREASURY13 不受轮转影响)
  const { windowStartBlock: ws13, windowEndBlock: we13 } = windowBlocks(windowDate13);
  const TX13T = '0x' + '13'.repeat(31) + '01';
  const TX13A = '0x' + '13'.repeat(31) + '02';
  ROWS.push({ contract: CONTRACT, from: TREASURY13, to: EXTERNAL13, value: 7_000_000n, blockNumber: ws13 + 1, txHash: TX13T, logIndex: 0 });
  ROWS.push({ contract: CONTRACT, from: ADDR13, to: EXTERNAL13, value: 3_000_000n, blockNumber: ws13 + 2, txHash: TX13A, logIndex: 0 });
  HEAD = we13 + 2;
  const r13 = await runEvmChainEvidenceForTenantNetwork(tenant13Row, ARB_SEPOLIA, windowDate13, { trigger: 'MANUAL' });
  check('⑫状态:取全了', r13.status === 'complete', JSON.stringify(r13));
  const obsTreasuryOut = await prisma.reconObservation.findFirst({ where: { tenantId: T13.id, dimension: dim, factKey: `${TX13T}:0` } });
  const obsAddrOut = await prisma.reconObservation.findFirst({ where: { tenantId: T13.id, dimension: dim, factKey: `${TX13A}:0` } });
  check('⑫国库地址的付出转账进了 ReconObservation,raw.from/raw.to 与桩一致', (() => {
    const raw = obsTreasuryOut?.raw as { from?: string; to?: string } | null;
    return raw?.from?.toLowerCase() === TREASURY13.toLowerCase() && raw?.to?.toLowerCase() === EXTERNAL13.toLowerCase();
  })(), JSON.stringify(obsTreasuryOut?.raw));
  check('⑫充值地址的付出转账进了 ReconObservation,raw.from/raw.to 与桩一致', (() => {
    const raw = obsAddrOut?.raw as { from?: string; to?: string } | null;
    return raw?.from?.toLowerCase() === ADDR13.toLowerCase() && raw?.to?.toLowerCase() === EXTERNAL13.toLowerCase();
  })(), JSON.stringify(obsAddrOut?.raw));

  // ══════════════════════════════════════════════════════════════════════
  // ⑬ Arbitrum 两种切法在同一桩数据上产出等价的存证(D-494⑤)
  // ══════════════════════════════════════════════════════════════════════
  const windowDate14 = '2026-04-01';
  const { windowStartBlock: ws14, windowEndBlock: we14 } = windowBlocks(windowDate14);
  HEAD = we14 + 2;

  const S1_ADDR = genAddr();
  const S1_COUNTERPARTY_IN = genAddr();
  const S1_COUNTERPARTY_OUT = genAddr();
  const T_S1 = await prisma.tenant.create({ data: { slug: `${slug}-strat-topic`, name: 'Chain Evidence EVM Strategy Topic', status: 'ACTIVE', config: { custody: { enabled: [ARB_SEPOLIA] }, timezone: 0 } } });
  trackTenant(T_S1.id);
  await prisma.depositAddress.create({ data: { tenantId: T_S1.id, userId: `${S1_ADDR}-usr`, family: 'EVM', address: S1_ADDR, derivationIndex: 0, watchUntil: null } });
  const tenantS1Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T_S1.id } });
  const TX_S1_IN = '0x' + '51'.repeat(31) + 'aa';
  const TX_S1_OUT = '0x' + '51'.repeat(31) + 'bb';
  ROWS.push({ contract: CONTRACT, from: S1_COUNTERPARTY_IN, to: S1_ADDR, value: 42n, blockNumber: ws14 + 1, txHash: TX_S1_IN, logIndex: 0 });
  ROWS.push({ contract: CONTRACT, from: S1_ADDR, to: S1_COUNTERPARTY_OUT, value: 7n, blockNumber: ws14 + 2, txHash: TX_S1_OUT, logIndex: 0 });

  delete process.env.ARBITRUM_SLICE_STRATEGY; // 未设置 → 走默认 ADDRESS_TOPIC_FILTER
  const rStrat1 = await runEvmChainEvidenceForTenantNetwork(tenantS1Row, ARB_SEPOLIA, windowDate14, { trigger: 'MANUAL' });
  check('⑬地址 topic 过滤策略:取全了', rStrat1.status === 'complete', JSON.stringify(rStrat1));
  check('⑬地址 topic 过滤策略:两笔(收+付)都写了', rStrat1.written === 2, String(rStrat1.written));

  const S2_ADDR = genAddr();
  const S2_COUNTERPARTY_IN = genAddr();
  const S2_COUNTERPARTY_OUT = genAddr();
  const T_S2 = await prisma.tenant.create({ data: { slug: `${slug}-strat-full`, name: 'Chain Evidence EVM Strategy Full Scan', status: 'ACTIVE', config: { custody: { enabled: [ARB_SEPOLIA] }, timezone: 0 } } });
  trackTenant(T_S2.id);
  await prisma.depositAddress.create({ data: { tenantId: T_S2.id, userId: `${S2_ADDR}-usr`, family: 'EVM', address: S2_ADDR, derivationIndex: 0, watchUntil: null } });
  const tenantS2Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T_S2.id } });
  const TX_S2_IN = '0x' + '52'.repeat(31) + 'aa';
  const TX_S2_OUT = '0x' + '52'.repeat(31) + 'bb';
  ROWS.push({ contract: CONTRACT, from: S2_COUNTERPARTY_IN, to: S2_ADDR, value: 42n, blockNumber: ws14 + 1, txHash: TX_S2_IN, logIndex: 0 });
  ROWS.push({ contract: CONTRACT, from: S2_ADDR, to: S2_COUNTERPARTY_OUT, value: 7n, blockNumber: ws14 + 2, txHash: TX_S2_OUT, logIndex: 0 });

  process.env.ARBITRUM_SLICE_STRATEGY = 'FULL_CONTRACT_SCAN';
  const rStrat2 = await runEvmChainEvidenceForTenantNetwork(tenantS2Row, ARB_SEPOLIA, windowDate14, { trigger: 'MANUAL' });
  delete process.env.ARBITRUM_SLICE_STRATEGY;
  check('⑬全量合约扫描策略:取全了', rStrat2.status === 'complete', JSON.stringify(rStrat2));
  check('⑬全量合约扫描策略:两笔(收+付)都写了(与地址 topic 过滤策略条数一致)', rStrat2.written === rStrat1.written, `${rStrat2.written} vs ${rStrat1.written}`);
  const obsS1 = await prisma.reconObservation.findMany({ where: { tenantId: T_S1.id, dimension: dim, windowDate: windowDate14 } });
  const obsS2 = await prisma.reconObservation.findMany({ where: { tenantId: T_S2.id, dimension: dim, windowDate: windowDate14 } });
  const valuesS1 = obsS1.map((o) => (o.raw as { value?: string }).value).sort();
  const valuesS2 = obsS2.map((o) => (o.raw as { value?: string }).value).sort();
  check('⑬两种切法各自观测到的金额集合一致(内容等价,不只是条数凑巧一样)', JSON.stringify(valuesS1) === JSON.stringify(valuesS2), `${JSON.stringify(valuesS1)} vs ${JSON.stringify(valuesS2)}`);

  console.log(`桩收到 ${requestCount} 次 eth_getLogs 请求`);
  if (failed) process.exitCode = 1;
}

runE2E(main, '链上独立取数 · EVM 同源');
