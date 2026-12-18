// 链上独立取数 · 超预算时的选址 · 服务层 E2E(betting_test 专用)。T7c,战役「对账优化」(D-539 · D-555)。
// 任务卡:docs/campaigns/2026-09-02-对账优化/task-07c-独立取数超预算时的选址.md
//
// ── 改的是什么 ────────────────────────────────────────────────────────────────
// 取数层原来「入过账的地址天天全扫」:地址一多,一轮预算扫不完 → 覆盖 < 100% → 整个窗口「核不了」,
// D01/D02/D03 整轮继承、不做勾对。改成两种模式按地址数自动切:
//   · 装得下(现行全集 ≤ 一轮容量)—— 与改前逐字相同;
//   · 装不下 —— 计划 = 金库 ∪ 当天有动账 ∪ 入过账的按 derivationIndex%7 轮到今天那组 ∪ 从没入过账的轮到今天那组,
//     仍超容量按这个优先级截断;应扫数 = 计划大小。
//
// ── 载体 ──────────────────────────────────────────────────────────────────────
// 本地 TronGrid 桩(NILE)与本地 EVM JSON-RPC 桩(ARBITRUM_SEPOLIA),**按真实入参返回**:
//   TronGrid `/v1/accounts/{地址}/transactions/trc20` 按 地址(收或付)· 合约 · 时间窗 过滤;
//   EVM `eth_getLogs` 按 合约 · topics(收 = topic2、付 = topic1)· 块区间 过滤。
// 桩记下每个请求的**真实入参**(地址 / topics),断言读的是这份记录,不是写死的清单。
// 链登记表在模块加载时读 env,所以先起桩、再 `import()` 业务模块。
// 容量用 `scanCapacity` 测试注入(生产由预算常量推出);主树 `.env` 里的第三方 / 节点 key 摘掉、收尾还原(不打印)。
//
// ── 覆盖(任务卡 §2 第 4 条 ①–⑧)──────────────────────────────────────────────
//   ① 测量工具:容量 3,金库 1 · 当天有充值 1 · 入过账没动账 6(idx 0–5)· 从没入过账 2 →
//      桩收到的地址 = 金库 + 当天那个 + 入过账里轮到今天那组,逐一相等;应扫 = 3、覆盖 100% 判取全
//   ② 同样的数据、容量用生产默认 → 计划 = 改前的全集(金库 + 6 个入过账的),应扫 7
//   ③ 容量 1 → 只扫金库,其余计应扫未扫,「核不了(覆盖 33%)」且原因写明选址
//   ④ 可复现:定时轮后、窗口止之后把一个从没入过账的地址入账 → T+1 复核的计划(桩收到的地址 + 应扫)不变
//   ⑤ 当天归集源地址算动账;当天出款(收款方恰好是本租户另一个充值地址)不额外加地址
//   ⑥ TRON base58 原样进计划(不转小写);EVM 充值单小写、归集记录校验和大小写 → 归一后只扫一次
//   ⑦ 跨租户:租户 Y 的充值单 / 归集记录即便写着 X 的地址,也不进 X 的计划
//   ⑧ 不动钱:夹具租户零分录;取数不建单
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ethers } from 'ethers';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant, purgeTenants, countTenantRows, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}
const sameSet = (a: Iterable<string>, b: Iterable<string>) => {
  const x = [...new Set(a)].sort(); const y = [...new Set(b)].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

const NILE = 'NILE' as const;
const ARB_SEPOLIA = 'ARBITRUM_SEPOLIA' as const;
const DAY = 86_400_000;
const HOUR = 3_600_000;

// ── 合法格式的 TRON 地址(base58check,0x41 前缀 + 20 随机字节)——大小写混写,⑥ 要用 ─────────
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
function b58(buf: Buffer): string {
  let n = BigInt(`0x${buf.toString('hex')}`);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = `1${s}`; else break; }
  return s;
}
function tronAddr(): string {
  const payload = Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(20)]);
  return b58(Buffer.concat([payload, sha256(sha256(payload)).subarray(0, 4)]));
}
const evmAddrLower = () => `0x${crypto.randomBytes(20).toString('hex')}`;
const mkTx = () => crypto.randomBytes(32).toString('hex');

/** 反解:从 `baseISODate` 起找一个 `windowDate`,使它的 `dayIndex % 7 === targetGroup`(tz=0;dayIndex 按窗口止算)。 */
function dateForGroup(baseISODate: string, targetGroup: number): string {
  const base = new Date(`${baseISODate}T00:00:00Z`);
  const dayIndex0 = (base.getTime() + DAY) / DAY;
  const delta = (((targetGroup - (dayIndex0 % 7)) % 7) + 7) % 7;
  return new Date(base.getTime() + delta * DAY).toISOString().slice(0, 10);
}

// ══════════════════════════════════════════════════════════════════════════════
// TronGrid 桩
// ══════════════════════════════════════════════════════════════════════════════
interface TronFact { txid: string; idx: number; from: string; to: string; value: bigint; ts: number }
const tronChain: TronFact[] = [];
let tronHeadMs = 0;
let tronContract = '';
/** 每个列表请求的真实入参(路径里的地址原样,不解码大小写)。 */
const tronLog: { addr: string; contract: string | null }[] = [];

function startTronGridStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        const m = (req.url ?? '').match(/^\/v1\/accounts\/([^/]+)\/transactions\/trc20\?(.*)$/);
        if (!m) { res.statusCode = 404; res.end('{}'); return; }
        const addr = decodeURIComponent(m[1]);
        const qs = new URLSearchParams(m[2]);
        tronLog.push({ addr, contract: qs.get('contract_address') });
        const min = Number(qs.get('min_timestamp')); const max = Number(qs.get('max_timestamp'));
        const rows = tronChain.filter((f) => (f.from === addr || f.to === addr)
          && qs.get('contract_address') === tronContract && f.ts >= min && f.ts <= max);
        res.end(JSON.stringify({
          data: rows.map((f) => ({ transaction_id: f.txid, event_index: f.idx, from: f.from, to: f.to, value: f.value.toString(), block_timestamp: f.ts })),
          meta: {},
        }));
        return;
      }
      req.on('data', () => {});
      req.on('end', () => {
        if ((req.url ?? '').startsWith('/wallet/getnowblock')) {
          res.end(JSON.stringify({ block_header: { raw_data: { number: 1, timestamp: tronHeadMs } } }));
          return;
        }
        res.statusCode = 404; res.end('{}');
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// EVM JSON-RPC 桩(1 小时一块,与 e2e-chain-evidence-evm.ts 同一手法)
// ══════════════════════════════════════════════════════════════════════════════
const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');
const BLOCK_SEC = 3600;
const hex = (n: number | bigint) => '0x' + BigInt(n).toString(16);
const pad = (addr: string) => '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
interface EvmRow { contract: string; from: string; to: string; value: bigint; blockNumber: number; txHash: string; logIndex: number }
const evmRows: EvmRow[] = [];
let evmHead = 0;
/** 每个 getLogs 的真实入参。 */
const evmLog: { topics: (string | string[] | null)[]; fromBlock: number; toBlock: number }[] = [];

function topicMatch(logTopics: string[], want: (string | string[] | null | undefined)[]): boolean {
  for (let i = 0; i < want.length; i++) {
    const w = want[i];
    if (w === null || w === undefined) continue;
    if (!(Array.isArray(w) ? w : [w]).map((x) => x.toLowerCase()).includes((logTopics[i] ?? '').toLowerCase())) return false;
  }
  return true;
}
async function evmRpc(r: { method: string; params?: unknown[] }): Promise<unknown> {
  const p = (r.params ?? []) as unknown[];
  switch (r.method) {
    case 'eth_chainId': return '0x66eee';
    case 'eth_blockNumber': return hex(evmHead);
    case 'eth_getBlockByNumber': {
      const n = Number(BigInt(p[0] as string));
      return { number: hex(n), timestamp: hex(n * BLOCK_SEC), hash: '0x' + n.toString(16).padStart(64, '0') };
    }
    case 'eth_getLogs': {
      const f = p[0] as { fromBlock: string; toBlock: string; topics: (string | string[] | null)[]; address: string | string[] };
      const from = Number(BigInt(f.fromBlock)); const to = Number(BigInt(f.toBlock));
      evmLog.push({ topics: f.topics, fromBlock: from, toBlock: to });
      const contracts = new Set((Array.isArray(f.address) ? f.address : [f.address]).map((a) => a.toLowerCase()));
      return evmRows
        .filter((row) => contracts.has(row.contract.toLowerCase()) && row.blockNumber >= from && row.blockNumber <= to
          && topicMatch([TRANSFER_TOPIC, pad(row.from), pad(row.to)], f.topics))
        .map((row) => ({
          address: row.contract, topics: [TRANSFER_TOPIC, pad(row.from), pad(row.to)],
          data: '0x' + row.value.toString(16).padStart(64, '0'),
          blockNumber: hex(row.blockNumber), blockHash: '0x' + row.blockNumber.toString(16).padStart(64, '0'),
          transactionHash: row.txHash, transactionIndex: '0x0', logIndex: hex(row.logIndex), removed: false,
        }));
    }
    default: throw new Error(`桩不认识 ${r.method}`);
  }
}
function startEvmStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', async () => {
        const parsed = JSON.parse(body) as { method: string; params?: unknown[]; id: unknown } | { method: string; params?: unknown[]; id: unknown }[];
        const one = async (r: { method: string; params?: unknown[]; id: unknown }) => {
          try { return { jsonrpc: '2.0', id: r.id, result: await evmRpc(r) }; }
          catch (e) { return { jsonrpc: '2.0', id: r.id, error: { code: -32000, message: (e as Error).message } }; }
        };
        res.end(JSON.stringify(Array.isArray(parsed) ? await Promise.all(parsed.map(one)) : await one(parsed)));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

async function main() {
  const grid = await startTronGridStub();
  onCleanup('本地 TronGrid 桩', async () => grid.close());
  const rpc = await startEvmStub();
  onCleanup('本地 EVM JSON-RPC 桩', async () => rpc.close());
  process.env.TRONGRID_URL_NILE = grid.url; // 必须在 import 业务模块之前(env 在模块加载时被读)
  process.env.RPC_URL_ARBSEPOLIA = rpc.url;

  const { networkConfig } = await import('../src/lib/networks');
  const { runChainEvidenceForTenantNetwork } = await import('../src/lib/chainEvidence');
  const { runEvmChainEvidenceForTenantNetwork } = await import('../src/lib/chainEvidenceEvm');
  const { dayWindowBounds, FULLY_SYNCED_BUFFER_MS, dimensionOf } = await import('../src/lib/chainEvidenceSpec');

  // 同源场景不许被主树 `.env` 里的第三方 / 节点 key 改道,也不许 key 进本地桩的请求头。摘掉(不打印),收尾还原。
  for (const k of ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY']) {
    const v = process.env[k];
    delete process.env[k];
    onCleanup(`还原 ${k}(不打印)`, async () => { if (v !== undefined) process.env[k] = v; });
  }

  const nile = networkConfig(NILE);
  const arb = networkConfig(ARB_SEPOLIA);
  check('前置:NILE 走本地桩', nile.rpcUrl === grid.url, nile.rpcUrl);
  check('前置:ARBITRUM_SEPOLIA 走本地桩', arb.rpcUrl === rpc.url, arb.rpcUrl);
  check('前置:NILE 恰好 1 个代币(每地址 1 次请求,桩日志按地址计数才成立)', nile.tokens.length === 1, String(nile.tokens.length));
  if (failed) { process.exitCode = 1; return; }
  tronContract = nile.tokens[0].contract;
  const ARB_CONTRACT = arb.tokens[0].contract;

  const stamp = Date.now().toString(36);
  const allTenantIds: string[] = [];
  const W = dateForGroup('2025-03-01', 3); // 今天轮到第 3 组
  const { start, end } = dayWindowBounds(W, 0);
  tronHeadMs = end.getTime() + FULLY_SYNCED_BUFFER_MS;
  const dimNile = dimensionOf(NILE);

  // ── 桩自检:按真实入参过滤(喂错承重入参必须查不到)──────────────────────────
  {
    const a = tronAddr();
    tronChain.push({ txid: `selfcheck-${stamp}`, idx: 0, from: 'TSelf', to: a, value: 1n, ts: start.getTime() + HOUR });
    const q = (addr: string, contract: string) => fetch(`${grid.url}/v1/accounts/${addr}/transactions/trc20?contract_address=${contract}&min_timestamp=${start.getTime()}&max_timestamp=${end.getTime() - 1}`).then((r) => r.json() as Promise<{ data: unknown[] }>);
    const right = await q(a, tronContract);
    const wrongAddr = await q(tronAddr(), tronContract);
    const wrongContract = await q(a, 'TWrongContract');
    check('桩自检(TronGrid):对的地址+合约查得到 1 行;换地址 / 换合约都查不到', right.data.length === 1 && wrongAddr.data.length === 0 && wrongContract.data.length === 0,
      j([right.data.length, wrongAddr.data.length, wrongContract.data.length]));
    tronLog.length = 0;
  }

  // ── 夹具工具 ─────────────────────────────────────────────────────────────────
  const mkTronTenant = async (tag: string, treasury: string) => {
    const t = await prisma.tenant.create({
      data: {
        slug: `t7c-e2e-${stamp}-${tag}`, name: `T7c scan plan ${tag}`, status: 'ACTIVE',
        config: { custody: { enabled: [NILE], tron: { verified: true }, treasury: { tron: [treasury] } }, timezone: 0 },
      },
    });
    trackTenant(t.id); allTenantIds.push(t.id);
    return t;
  };
  const addAddr = (tenantId: string, family: 'TRON' | 'EVM', address: string, idx: number) =>
    prisma.depositAddress.create({ data: { tenantId, userId: `${address}-usr`, family, address, derivationIndex: idx, watchUntil: null, createdAt: new Date(start.getTime() - 30 * DAY) } });
  const creditBefore = (tenantId: string, network: 'NILE' | 'ARBITRUM_SEPOLIA', address: string) =>
    prisma.depositOrder.create({ data: {
      tenantId, userId: `${address}-usr`, method: 'CRYPTO', channel: 'mock-crypto', status: 'CREDITED',
      requestedCurrency: 'USDT', requestedAmount: '1', creditedUsdCents: 100n, address, network,
      createdAt: new Date(start.getTime() - 10 * DAY), creditedAt: new Date(start.getTime() - 10 * DAY),
    } });
  const orderInWindow = (tenantId: string, network: 'NILE' | 'ARBITRUM_SEPOLIA', address: string) =>
    prisma.depositOrder.create({ data: {
      tenantId, userId: `${address}-usr`, method: 'CRYPTO', channel: 'mock-crypto', status: 'CREATED',
      requestedCurrency: 'USDT', requestedAmount: '1', address, network, createdAt: new Date(start.getTime() + 2 * HOUR),
    } });
  const sweepInWindow = (tenantId: string, network: 'NILE' | 'ARBITRUM_SEPOLIA', from: string, to: string) =>
    prisma.sweepRecord.create({ data: {
      tenantId, network, fromAddress: from, toAddress: to, baseUnits: 1_000_000n, usdCents: 100n, txHash: mkTx(),
      tokenContract: network === 'NILE' ? tronContract : ARB_CONTRACT.toLowerCase(), createdAt: new Date(start.getTime() + 3 * HOUR),
    } });
  /** 一轮 TRON 取数;返回桩在这一轮收到的地址清单(原样)。 */
  const runTron = async (tenantId: string, trigger: 'MANUAL' | 'SCHEDULED' | 'RECHECK_T1', scanCapacity?: number) => {
    const row = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const from = tronLog.length;
    const opts = scanCapacity === undefined ? { trigger } : { trigger, scanCapacity };
    const r = await runChainEvidenceForTenantNetwork(row, NILE, W, opts);
    return { r, addrs: tronLog.slice(from).map((x) => x.addr) };
  };
  const latestRunOf = (tenantId: string, dimension: string) =>
    prisma.reconRun.findFirst({ where: { tenantId, dimension, windowDate: W }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });

  // ══════════════════════════════════════════════════════════════════════════
  // 主租户 M:金库 1 · 入过账没动账 6(idx 0–5)· 当天有充值 1(idx 6)· 从没入过账 2(idx 7、8)
  // 今天轮到第 3 组 → 入过账里轮到今天的是 idx 3;idx 6/7/8 分属第 6/0/1 组,都不在今天。
  // ══════════════════════════════════════════════════════════════════════════
  const TM = tronAddr();
  const M = await mkTronTenant('m', TM);
  const mAddr = Array.from({ length: 9 }, () => tronAddr());
  for (let i = 0; i < 9; i++) await addAddr(M.id, 'TRON', mAddr[i], i);
  for (let i = 0; i <= 5; i++) await creditBefore(M.id, NILE, mAddr[i]);
  await orderInWindow(M.id, NILE, mAddr[6]);
  // 链上事实:当天那个地址收一笔(计划里有它 → 应当观测到);入过账的 idx 0 也收一笔(不在今天那组 → 选址时不该扫到)
  const txActive = mkTx(); const txIdx0 = mkTx();
  tronChain.push({ txid: txActive, idx: 0, from: 'TPayerA', to: mAddr[6], value: 5_000_000n, ts: start.getTime() + 2 * HOUR });
  tronChain.push({ txid: txIdx0, idx: 0, from: 'TPayerB', to: mAddr[0], value: 7_000_000n, ts: start.getTime() + 4 * HOUR });

  // ── ① 测量工具:容量 3 ───────────────────────────────────────────────────────
  const planM = [TM, mAddr[6], mAddr[3]];
  const c1 = await runTron(M.id, 'MANUAL', 3);
  check('① 桩收到的地址 = 金库 + 当天有充值的 + 入过账里轮到今天那组(逐一相等)', sameSet(c1.addrs, planM) && c1.addrs.length === planM.length,
    `收到 ${c1.addrs.length} 个:${j(c1.addrs.map((a) => planM.indexOf(a) >= 0 ? `plan#${planM.indexOf(a)}` : `idx${mAddr.indexOf(a)}`))}`);
  const run1 = await latestRunOf(M.id, dimNile);
  check('① ReconRun 应扫 = 计划大小 3、实扫 3', run1?.expectedCount === 3 && run1?.scannedCount === 3, j(run1 && [run1.expectedCount, run1.scannedCount]));
  check('① 覆盖 100% → 取全了(无「核不了」原因)', c1.r.status === 'complete' && run1?.unresolvableCount === 0 && run1?.unresolvableReason === null, j([c1.r.status, run1?.unresolvableReason]));
  const scanPlan1 = (c1.r as { scanPlan?: { mode: string; planned: number; fullSet: number; truncated: number } }).scanPlan;
  check('① 结果写明本轮是「选址」、计划 3 / 全集 7、截掉 0', scanPlan1?.mode === 'SELECTED' && scanPlan1.planned === 3 && scanPlan1.fullSet === 7 && scanPlan1.truncated === 0, j(scanPlan1));
  const obsActive = await prisma.reconObservation.count({ where: { tenantId: M.id, dimension: dimNile, windowDate: W, factKey: `${txActive}:0` } });
  const obsIdx0 = await prisma.reconObservation.count({ where: { tenantId: M.id, dimension: dimNile, windowDate: W, factKey: `${txIdx0}:0` } });
  check('① 当天那个地址的转账被观测到;不在计划里的 idx 0 那笔没有(桩按地址过滤)', obsActive === 1 && obsIdx0 === 0, j([obsActive, obsIdx0]));

  // ── ② 容量用生产默认(装得下)→ 与改前逐字相同的全集 ─────────────────────────
  const legacyM = [TM, ...mAddr.slice(0, 6)]; // 改前:金库 ∪ 入过账的(idx 0–5)∪ 从没入过账里轮到今天的(idx 7/8 都不在第 3 组 → 无);idx 6 未入账、不在第 3 组
  const c2 = await runTron(M.id, 'MANUAL');
  check('② 桩收到的地址 = 改前的全集(金库 + 6 个入过账的)', sameSet(c2.addrs, legacyM) && c2.addrs.length === legacyM.length,
    `收到 ${c2.addrs.length} 个:${j(c2.addrs.map((a) => (a === TM ? 'T' : `idx${mAddr.indexOf(a)}`)))}`);
  const run2 = await latestRunOf(M.id, dimNile);
  check('② ReconRun 应扫 = 实扫 = 7,取全了', run2?.expectedCount === 7 && run2?.scannedCount === 7 && c2.r.status === 'complete', j(run2 && [run2.expectedCount, run2.scannedCount, c2.r.status]));
  const obsIdx0After2 = await prisma.reconObservation.count({ where: { tenantId: M.id, dimension: dimNile, windowDate: W, factKey: `${txIdx0}:0` } });
  check('② 全扫时 idx 0 那笔也被观测到', obsIdx0After2 === 1, String(obsIdx0After2));

  // ── ③ 容量 1 → 只扫金库,其余计应扫未扫 ─────────────────────────────────────
  const c3 = await runTron(M.id, 'MANUAL', 1);
  check('③ 桩只收到金库一个地址', c3.addrs.length === 1 && c3.addrs[0] === TM, j(c3.addrs.map((a) => (a === TM ? 'T' : `idx${mAddr.indexOf(a)}`))));
  const run3 = await latestRunOf(M.id, dimNile);
  check('③ 应扫 3(计划)、实扫 1', run3?.expectedCount === 3 && run3?.scannedCount === 1, j(run3 && [run3.expectedCount, run3.scannedCount]));
  check('③ 核不了,原因如实写覆盖 33% 并写明选址与截掉数', c3.r.status === 'unresolvable' && !!run3?.unresolvableReason
    && run3.unresolvableReason.includes('覆盖 33%') && run3.unresolvableReason.includes('选址') && run3.unresolvableReason.includes('截掉 2'), run3?.unresolvableReason ?? 'null');

  // ══════════════════════════════════════════════════════════════════════════
  // ④ 可复现:租户 R,idx 0–17,今天第 3 组 → 轮到 idx 3 / 10 / 17。
  // ══════════════════════════════════════════════════════════════════════════
  // 设计:第 3 组里放三个地址 idx 3(入过账)· idx 10(从没入过账)· idx 17(从没入过账),容量 3。
  //   定时轮计划 = [金库, idx3 | idx10, idx17],保留前 3 = {金库, idx3, idx10},截掉 idx17。
  //   窗口止之后把 idx 17 入账:按首次入账时间截 → 仍是从没入过账 → 计划不变;
  //   若错按「此刻」→ idx17 升进入过账档,排到 idx10 前 → 保留 {金库, idx3, idx17},桩收到的地址变了。
  const TR = tronAddr();
  const R = await mkTronTenant('r', TR);
  const rAddr = Array.from({ length: 18 }, () => tronAddr());
  for (let i = 0; i < 18; i++) await addAddr(R.id, 'TRON', rAddr[i], i);
  await creditBefore(R.id, NILE, rAddr[3]);
  const planR = [TR, rAddr[3], rAddr[10]];
  const c4a = await runTron(R.id, 'SCHEDULED', 3);
  check('④ 定时轮:桩收到 金库 + idx3(入过账)+ idx10(从没入过账,idx 更小)', sameSet(c4a.addrs, planR) && c4a.addrs.length === 3,
    j(c4a.addrs.map((a) => (a === TR ? 'T' : `idx${rAddr.indexOf(a)}`))));
  const run4a = await latestRunOf(R.id, dimNile);
  check('④ 定时轮:应扫 4(计划)、实扫 3、核不了(覆盖 75%)', run4a?.expectedCount === 4 && run4a?.scannedCount === 3 && !!run4a?.unresolvableReason?.includes('覆盖 75%'), j(run4a && [run4a.expectedCount, run4a.scannedCount, run4a.unresolvableReason]));
  // 窗口止之后才入账(createdAt / creditedAt 都是此刻)
  await prisma.depositOrder.create({ data: {
    tenantId: R.id, userId: `${rAddr[17]}-usr`, method: 'CRYPTO', channel: 'mock-crypto', status: 'CREDITED',
    requestedCurrency: 'USDT', requestedAmount: '1', creditedUsdCents: 100n, address: rAddr[17], network: NILE, creditedAt: new Date(),
  } });
  const c4b = await runTron(R.id, 'RECHECK_T1', 3);
  check('④ T+1 复核:桩收到的地址与定时轮逐一相同', sameSet(c4b.addrs, c4a.addrs) && c4b.addrs.length === c4a.addrs.length,
    j(c4b.addrs.map((a) => (a === TR ? 'T' : `idx${rAddr.indexOf(a)}`))));
  const run4b = await latestRunOf(R.id, dimNile);
  check('④ T+1 复核:应扫 / 实扫 / 原因与定时轮相同', run4b?.trigger === 'RECHECK_T1' && run4b.expectedCount === run4a?.expectedCount
    && run4b.scannedCount === run4a?.scannedCount && run4b.unresolvableReason === run4a?.unresolvableReason, j(run4b && [run4b.trigger, run4b.expectedCount, run4b.scannedCount, run4b.unresolvableReason]));

  // ══════════════════════════════════════════════════════════════════════════
  // ⑤ 租户 S:与 M 同形,但 idx 6 当天没有充值、只有一条归集记录(源地址 = idx 6);
  //    另有一笔当天出款,收款方恰好是本租户的 idx 7(从没入过账、不在今天那组)→ 不许因此进计划。
  // ══════════════════════════════════════════════════════════════════════════
  const TS = tronAddr();
  const S = await mkTronTenant('s', TS);
  const sAddr = Array.from({ length: 9 }, () => tronAddr());
  for (let i = 0; i < 9; i++) await addAddr(S.id, 'TRON', sAddr[i], i);
  for (let i = 0; i <= 5; i++) await creditBefore(S.id, NILE, sAddr[i]);
  await sweepInWindow(S.id, NILE, sAddr[6], TS);
  const sUser = await prisma.user.create({ data: { tenantId: S.id, username: `t7c-s-${stamp}`, passwordHash: 'x'.repeat(60) } });
  await prisma.transaction.create({ data: {
    tenantId: S.id, userId: sUser.id, type: 'WITHDRAWAL', status: 'COMPLETED', currency: 'USD', amount: 100n,
    network: NILE, toAddress: sAddr[7], txHash: mkTx(), payoutStatus: 'CONFIRMED', createdAt: new Date(start.getTime() + 5 * HOUR),
  } });
  const planS = [TS, sAddr[6], sAddr[3]];
  const c5 = await runTron(S.id, 'MANUAL', 3);
  check('⑤ 当天归集源地址算动账:桩收到 金库 + 归集源 idx6 + idx3', sameSet(c5.addrs, planS) && c5.addrs.length === 3,
    j(c5.addrs.map((a) => (a === TS ? 'T' : `idx${sAddr.indexOf(a)}`))));
  check('⑤ 当天出款的收款方(idx7)不额外进计划', !c5.addrs.includes(sAddr[7]), j(c5.addrs.map((a) => (a === TS ? 'T' : `idx${sAddr.indexOf(a)}`))));

  // ══════════════════════════════════════════════════════════════════════════
  // ⑥a TRON 大小写:租户 C,idx 6 当天有归集(源地址原样),另有一张当天充值单写的是它的**全小写**变体
  //     (TRON base58 区分大小写,小写变体是另一个不存在的地址)→ 计划里是原样的那个,桩收到原样字符串、不收小写。
  // ══════════════════════════════════════════════════════════════════════════
  const TC = tronAddr();
  const C = await mkTronTenant('c', TC);
  const cAddr = Array.from({ length: 9 }, () => tronAddr());
  for (let i = 0; i < 9; i++) await addAddr(C.id, 'TRON', cAddr[i], i);
  for (let i = 0; i <= 5; i++) await creditBefore(C.id, NILE, cAddr[i]);
  await sweepInWindow(C.id, NILE, cAddr[6], TC);
  await orderInWindow(C.id, NILE, cAddr[6].toLowerCase());
  const c6 = await runTron(C.id, 'MANUAL', 3);
  check('⑥a 前置:该地址确实大小写混写(否则这条测不出东西)', cAddr[6] !== cAddr[6].toLowerCase(), cAddr[6].slice(0, 6));
  check('⑥a TRON 地址原样进计划:桩收到的是原样字符串', c6.addrs.includes(cAddr[6]), j(c6.addrs.map((a) => (a === TC ? 'T' : cAddr.indexOf(a)))));
  check('⑥a 没有任何请求用它的小写变体', !c6.addrs.includes(cAddr[6].toLowerCase()), String(c6.addrs.includes(cAddr[6].toLowerCase())));
  check('⑥a 计划 = 金库 + idx6 + idx3,各一次', sameSet(c6.addrs, [TC, cAddr[6], cAddr[3]]) && c6.addrs.length === 3, String(c6.addrs.length));

  // ══════════════════════════════════════════════════════════════════════════
  // ⑥b EVM 大小写:租户 E(ARBITRUM_SEPOLIA),充值地址库里存小写;idx0 当天有充值单(小写)+ 归集记录(校验和大小写)
  //     → 归一后只算一个;idx 1–7 入过账,今天第 0 组 → 轮到 idx 7(idx 0 已在动账档)。容量 3。
  // ══════════════════════════════════════════════════════════════════════════
  const WE = dateForGroup('2025-03-01', 0);
  const { start: sE, end: eE } = dayWindowBounds(WE, 0);
  const TE = ethers.getAddress(evmAddrLower());
  const E = await prisma.tenant.create({ data: {
    slug: `t7c-e2e-${stamp}-e`, name: 'T7c scan plan e', status: 'ACTIVE',
    config: { custody: { enabled: [ARB_SEPOLIA], treasury: { evm: [TE] } }, timezone: 0 },
  } });
  trackTenant(E.id); allTenantIds.push(E.id);
  const eAddr = Array.from({ length: 8 }, () => evmAddrLower());
  for (let i = 0; i < 8; i++) {
    await prisma.depositAddress.create({ data: { tenantId: E.id, userId: `${eAddr[i]}-usr`, family: 'EVM', address: eAddr[i], derivationIndex: i, watchUntil: null, createdAt: new Date(sE.getTime() - 30 * DAY) } });
  }
  for (let i = 1; i <= 7; i++) {
    await prisma.depositOrder.create({ data: {
      tenantId: E.id, userId: `${eAddr[i]}-usr`, method: 'CRYPTO', channel: 'mock-crypto', status: 'CREDITED',
      requestedCurrency: 'USDC', requestedAmount: '1', creditedUsdCents: 100n, address: eAddr[i], network: ARB_SEPOLIA,
      createdAt: new Date(sE.getTime() - 10 * DAY), creditedAt: new Date(sE.getTime() - 10 * DAY),
    } });
  }
  await prisma.depositOrder.create({ data: {
    tenantId: E.id, userId: `${eAddr[0]}-usr`, method: 'CRYPTO', channel: 'mock-crypto', status: 'CREATED',
    requestedCurrency: 'USDC', requestedAmount: '1', address: eAddr[0], network: ARB_SEPOLIA, createdAt: new Date(sE.getTime() + 2 * HOUR),
  } });
  await prisma.sweepRecord.create({ data: {
    tenantId: E.id, network: ARB_SEPOLIA, fromAddress: ethers.getAddress(eAddr[0]), toAddress: TE, baseUnits: 1n, usdCents: 1n,
    txHash: `0x${mkTx()}`, tokenContract: ARB_CONTRACT.toLowerCase(), createdAt: new Date(sE.getTime() + 3 * HOUR),
  } });
  const weBlock = Math.ceil(Math.floor(eE.getTime() / 1000) / BLOCK_SEC) - 1;
  evmHead = weBlock + 2; // 确认数恰好 3、链头时间恰好 = 窗口止 + 1 小时
  const txE = `0x${mkTx()}`;
  evmRows.push({ contract: ARB_CONTRACT, from: ethers.getAddress(evmAddrLower()), to: ethers.getAddress(eAddr[0]), value: 3_000_000n, blockNumber: Math.ceil(Math.floor(sE.getTime() / 1000) / BLOCK_SEC) + 2, txHash: txE, logIndex: 0 });
  const eRow = await prisma.tenant.findUniqueOrThrow({ where: { id: E.id } });
  const evmFrom = evmLog.length;
  const r6b = await runEvmChainEvidenceForTenantNetwork(eRow, ARB_SEPOLIA, WE, { trigger: 'MANUAL', scanCapacity: 3 });
  const toDirTopics = evmLog.slice(evmFrom).filter((r) => r.topics[1] == null && r.topics[2] != null)
    .flatMap((r) => (Array.isArray(r.topics[2]) ? r.topics[2] : [r.topics[2] as string]).map((t) => t.toLowerCase()));
  const wantE = [pad(TE), pad(eAddr[0]), pad(eAddr[7])];
  check('⑥b EVM:收方向 topic 清单 = 金库 + idx0 + idx7,idx0 只出现一次(大小写归一后去重)',
    sameSet(toDirTopics, wantE) && toDirTopics.length === wantE.length && toDirTopics.filter((t) => t === pad(eAddr[0])).length === 1,
    `收到 ${toDirTopics.length} 个 topic`);
  const runE = await prisma.reconRun.findFirst({ where: { tenantId: E.id, dimension: dimensionOf(ARB_SEPOLIA), windowDate: WE }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });
  check('⑥b EVM:应扫 3、实扫 3、取全了', runE?.expectedCount === 3 && runE?.scannedCount === 3 && r6b.status === 'complete', j(runE && [runE.expectedCount, runE.scannedCount, r6b.status, r6b.reason]));
  // T9b:EVM 收尾同样把计划摘要落进 `CHAIN:<网络>` 行的 scanPlan(与结果里带的是同一份;测试注入容量如实标 injected)
  const spE = runE?.scanPlan as { mode?: string; planned?: number; truncated?: number; capacity?: { capacity?: number; injected?: boolean } } | null | undefined;
  check('⑥b EVM:取数行 scanPlan 已写,与结果里的计划摘要一致(容量 3、测试注入)', !!spE && spE.mode === r6b.scanPlan?.mode && spE.planned === r6b.scanPlan?.planned
    && spE.truncated === r6b.scanPlan?.truncated && spE.capacity?.capacity === 3 && spE.capacity?.injected === true, j(spE));
  const obsE = await prisma.reconObservation.count({ where: { tenantId: E.id, windowDate: WE, factKey: `${txE}:0` } });
  check('⑥b EVM:idx0 收到的那笔被观测到(桩按 topic 过滤)', obsE === 1, String(obsE));

  // ══════════════════════════════════════════════════════════════════════════
  // ⑦ 跨租户:租户 X 与 M 同形但 idx 6 没有动账;租户 Y 的当天充值单写 X 的 idx7、归集记录源地址写 X 的 idx8
  //    → X 的计划只有 金库 + idx3,Y 的数据一个都不许进来。
  // ══════════════════════════════════════════════════════════════════════════
  const TX = tronAddr();
  const X = await mkTronTenant('x', TX);
  const xAddr = Array.from({ length: 9 }, () => tronAddr());
  for (let i = 0; i < 9; i++) await addAddr(X.id, 'TRON', xAddr[i], i);
  for (let i = 0; i <= 5; i++) await creditBefore(X.id, NILE, xAddr[i]);
  const TY = tronAddr();
  const Y = await mkTronTenant('y', TY);
  await orderInWindow(Y.id, NILE, xAddr[7]);
  await sweepInWindow(Y.id, NILE, xAddr[8], TY);
  const c7 = await runTron(X.id, 'MANUAL', 3);
  check('⑦ 租户 Y 写着 X 地址的充值单 / 归集记录不进 X 的计划:桩只收到 金库 + idx3',
    sameSet(c7.addrs, [TX, xAddr[3]]) && c7.addrs.length === 2, j(c7.addrs.map((a) => (a === TX ? 'T' : `idx${xAddr.indexOf(a)}`))));
  const run7 = await latestRunOf(X.id, dimNile);
  check('⑦ X 应扫 2、实扫 2', run7?.expectedCount === 2 && run7?.scannedCount === 2, j(run7 && [run7.expectedCount, run7.scannedCount]));
  const obsY = await prisma.reconObservation.count({ where: { tenantId: Y.id } });
  check('⑦ Y 名下零观测(没人替它跑)', obsY === 0, String(obsY));

  // ── ⑧ 不动钱 ─────────────────────────────────────────────────────────────────
  const [journals, postings, orders] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId: { in: allTenantIds } } }),
    prisma.posting.count({ where: { journalEntry: { tenantId: { in: allTenantIds } } } }),
    prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } }),
  ]);
  // 夹具自己建的充值单:M 7 · R 2 · S 6 · C 7 · E 8 · X 6 · Y 1 = 37
  check('⑧ 夹具租户零分录;充值单只有夹具自己建的 37 张(取数不建单)', journals === 0 && postings === 0 && orders === 37, j([journals, postings, orders]));

  // ── 收尾:删夹具并回查 ───────────────────────────────────────────────────────
  await purgeTenants(allTenantIds);
  const left = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
  const leftTenants = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  console.log(`收尾回查:夹具租户 ${allTenantIds.length} 个,残留表 ${left.length} 张,残留租户 ${leftTenants} 个`);
  check('收尾:夹具租户名下每张表都是 0 行', left.length === 0, j(left));
  check('收尾:夹具租户本身也删干净了', leftTenants === 0, String(leftTenants));

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T7c 链上独立取数选址 E2E');
