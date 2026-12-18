// 链上独立取数 · 第三方请求间隔与预算可配置 · 服务层 E2E(betting_test 专用)。T7d,战役「对账优化」(D-557)。
// 任务卡:docs/campaigns/2026-09-02-对账优化/task-07d-第三方限速可配置与套餐说明.md
//
// ── 改的是什么 ────────────────────────────────────────────────────────────────
// · Etherscan 每 key 最小间隔(原写死 400ms)、TronScan 全进程最小间隔(原写死 1200ms)改成 env
//   `ETHERSCAN_MIN_GAP_MS` / `TRONSCAN_MIN_GAP_MS`,不配 = 原值;
// · 四个预算 + 两个间隔统一在 `chainEvidenceRateConfig.ts` 读取校验:填错回落默认、sweep 发一条平台告警
//   (改前填 `abc` 得 NaN,预算闸形同虚设)。
//
// ── 载体 ──────────────────────────────────────────────────────────────────────
// 本地 Etherscan 桩 · 本地 TronScan 桩 · 本地 EVM JSON-RPC 桩(ARBITRUM_SEPOLIA,1 小时一块),**按真实入参返回**,
// 桩记下每个请求的**到达时刻**与入参(key 只记哈希前 8 位);间隔断言读的是桩的到达时刻,不读配置值。
// 第三方 key 全部脚本现造(不打印);主树 `.env` 里的第三方 / 节点 key 与六个限速 env 摘掉、收尾还原(不打印)。
//
// ── 覆盖(任务卡 §2 第 3 条 ①–④)──────────────────────────────────────────────
//   ① 测量工具:Etherscan 设 50ms → 相邻到达间隔 ≥ 50ms(减 10ms 到达抖动)且中位数 < 300ms;不设 → 中位数 ≥ 400ms;
//      填 `abc` → 回落 400(中位数 ≥ 400ms)。TronScan 设 100ms vs 不设(≥ 1200ms)。
//   ② 预算填 `abc` → sweep 回落 400(一轮容量恰为 200 个 EVM 地址:200 个装得下、201 个装不下)· 告警恰好 1 条;
//      配置正常时不告警(只发「恢复」那一路)。
//   ③ 容量跟着预算走:201 个地址,默认预算 → 选址;只调大同源预算 → 仍选址(取两份较小者);两份都调到 402 → 全扫。
//   ④ 不动钱、不建差错单。
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { performance } from 'node:perf_hooks';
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
const j = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
const sha8 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);
const fakeKey = () => `t7d-fake-${crypto.randomBytes(12).toString('hex')}`;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? NaN : s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const diffs = (ts: number[]) => ts.slice(1).map((t, i) => t - ts[i]);
const r1 = (x: number) => Math.round(x * 10) / 10;
/**
 * 到达抖动容差。节流闸约束的是**发出**时刻(`lastCallAt` 之后才 `fetch`),桩量的是**到达**时刻:
 * 前一次请求在客户端多耽搁几毫秒(建连 / 事件循环忙)而后一次没有,相邻到达间隔就会比发出间隔小这几毫秒。
 * 首版取 2ms(只算时钟粒度),第 1 遍实跑 TronScan 设 100ms 量出最小 97.7ms 而红(日志留档),改为 10ms;
 * 这只放宽「最小值」那一条,判「设了是否真变快 / 不设是否仍慢」的中位数断言不受影响。
 */
const CLOCK_TOLERANCE_MS = 10;
/** 中位数只容时钟粒度(毫秒取整 + 定时器可能提前 ≤ 1ms):抖动在中位数上抵消,不放宽。 */
const MEDIAN_TOLERANCE_MS = 2;

const ARB_SEPOLIA = 'ARBITRUM_SEPOLIA' as const;
const NILE = 'NILE' as const;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');
const hex = (n: number | bigint) => '0x' + BigInt(n).toString(16);
const pad = (addr: string) => '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const evmAddrLower = () => `0x${crypto.randomBytes(20).toString('hex')}`;

// ── 合法格式的 TRON 地址(base58check)────────────────────────────────────────
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
function tronAddr(): string {
  const payload = Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(20)]);
  const buf = Buffer.concat([payload, sha256(sha256(payload)).subarray(0, 4)]);
  let n = BigInt(`0x${buf.toString('hex')}`);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  return s;
}

// ══════════════════════════════════════════════════════════════════════════════
// Etherscan 桩:按 chainid · topic0 · 地址 topic(收 = topic2、付 = topic1)· 块区间 · apikey 过滤
// ══════════════════════════════════════════════════════════════════════════════
interface EsRow { chainId: number; from: string; to: string; value: bigint; blockNumber: number; txHash: string; logIndex: number; contract: string }
const esRows: EsRow[] = [];
let esValidKeys = new Set<string>();
const esLog: { at: number; keyHash8: string | null; chainid: string; dir: 'in' | 'out' | '?' }[] = [];
function startEtherscanStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const at = performance.now(); // 到达时刻:进请求处理函数的第一行就记
      res.setHeader('content-type', 'application/json');
      const q = new URL(req.url ?? '/', 'http://stub').searchParams;
      const apikey = q.get('apikey');
      const dir = q.get('topic2') ? 'in' : q.get('topic1') ? 'out' : '?';
      esLog.push({ at, keyHash8: apikey ? sha8(apikey) : null, chainid: q.get('chainid') ?? '', dir });
      if (!apikey || !esValidKeys.has(apikey)) { res.end(JSON.stringify({ status: '0', message: 'NOTOK', result: 'Invalid API Key (#err2)' })); return; }
      if (q.get('module') !== 'logs' || q.get('action') !== 'getLogs') { res.end(JSON.stringify({ status: '0', message: 'NOTOK', result: 'stub: 只实现了 logs/getLogs' })); return; }
      const chainId = Number(q.get('chainid'));
      const fromBlock = Number(q.get('fromBlock')); const toBlock = Number(q.get('toBlock'));
      const addrTopic = (q.get('topic2') ?? q.get('topic1') ?? '').toLowerCase();
      const topic0 = (q.get('topic0') ?? '').toLowerCase();
      const rows = esRows.filter((r) => r.chainId === chainId && r.blockNumber >= fromBlock && r.blockNumber <= toBlock
        && topic0 === TRANSFER_TOPIC.toLowerCase() && (dir === 'in' ? pad(r.to) === addrTopic : dir === 'out' ? pad(r.from) === addrTopic : false));
      if (rows.length === 0) { res.end(JSON.stringify({ status: '0', message: 'No records found', result: [] })); return; }
      res.end(JSON.stringify({
        status: '1', message: 'OK',
        result: rows.map((r) => ({
          address: r.contract.toLowerCase(), topics: [TRANSFER_TOPIC, pad(r.from), pad(r.to)], data: '0x' + r.value.toString(16).padStart(64, '0'),
          blockNumber: hex(r.blockNumber), logIndex: r.logIndex === 0 ? '0x' : hex(r.logIndex), transactionHash: r.txHash,
        })),
      }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// TronScan 桩:按 relatedAddress(收或付)· 时间窗 · `TRON-PRO-API-KEY` 请求头过滤
// ══════════════════════════════════════════════════════════════════════════════
interface TsRow { txid: string; from: string; to: string; contract: string; value: string; ts: number }
const tsRows: TsRow[] = [];
let tsValidKeys = new Set<string>();
const tsLog: { at: number; keyHash8: string | null; addr: string }[] = [];
function startTronScanStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const at = performance.now();
      res.setHeader('content-type', 'application/json');
      const m = (req.url ?? '').match(/^\/token_trc20\/transfers\?(.*)$/);
      const key = (req.headers['tron-pro-api-key'] as string | undefined) ?? null;
      const qs = new URLSearchParams(m ? m[1] : '');
      const addr = qs.get('relatedAddress') ?? '';
      tsLog.push({ at, keyHash8: key ? sha8(key) : null, addr });
      if (!m) { res.statusCode = 404; res.end('{}'); return; }
      if (!key || !tsValidKeys.has(key)) { res.statusCode = 401; res.end('{"Error":"stub: invalid key"}'); return; }
      const lo = Number(qs.get('start_timestamp')); const hi = Number(qs.get('end_timestamp'));
      const rows = tsRows.filter((r) => (r.from === addr || r.to === addr) && r.ts >= lo && r.ts <= hi);
      res.end(JSON.stringify({
        token_transfers: rows.map((r) => ({
          transaction_id: r.txid, from_address: r.from, to_address: r.to, contract_address: r.contract, quant: r.value,
          block_ts: r.ts, event_type: 'Transfer', contractRet: 'SUCCESS', tokenInfo: { tokenAbbr: 'USDT', tokenName: 'Tether USD', tokenDecimal: 6 },
        })),
      }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// EVM JSON-RPC 桩(1 小时一块,与 e2e-chain-evidence-scan-plan.ts 同一手法)
// ══════════════════════════════════════════════════════════════════════════════
const BLOCK_SEC = 3600;
let evmHead = 0;
const evmLog: { topics: (string | string[] | null)[] }[] = [];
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
      const f = p[0] as { topics: (string | string[] | null)[] };
      evmLog.push({ topics: f.topics });
      return []; // ②③ 只看选址计划与告警,链上没有转账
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
        const one = async (x: { method: string; params?: unknown[]; id: unknown }) => {
          try { return { jsonrpc: '2.0', id: x.id, result: await evmRpc(x) }; }
          catch (e) { return { jsonrpc: '2.0', id: x.id, error: { code: -32000, message: (e as Error).message } }; }
        };
        res.end(JSON.stringify(Array.isArray(parsed) ? await Promise.all(parsed.map(one)) : await one(parsed)));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

const RATE_KEYS = [
  'CHAIN_EVIDENCE_REQUEST_BUDGET', 'CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET',
  'EVM_CHAIN_EVIDENCE_REQUEST_BUDGET', 'EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET',
  'ETHERSCAN_MIN_GAP_MS', 'TRONSCAN_MIN_GAP_MS',
] as const;
function setEnv(k: string, v: string | undefined) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }

async function main() {
  const es = await startEtherscanStub();
  onCleanup('本地 Etherscan 桩', async () => es.close());
  const ts = await startTronScanStub();
  onCleanup('本地 TronScan 桩', async () => ts.close());
  const rpc = await startEvmStub();
  onCleanup('本地 EVM JSON-RPC 桩', async () => rpc.close());
  process.env.RPC_URL_ARBSEPOLIA = rpc.url; // 必须在 import 业务模块之前(链登记表在模块加载时读 env)
  process.env.ETHERSCAN_API_BASE = es.url;
  process.env.TRONSCAN_API_BASE_NILE = ts.url;

  const { networkConfig } = await import('../src/lib/networks');
  const { runChainEvidenceSweep } = await import('../src/lib/chainEvidence');
  const { runEvmChainEvidenceForTenantNetwork } = await import('../src/lib/chainEvidenceEvm');
  const { fetchEtherscanTransfersForAddress } = await import('../src/lib/chainEvidenceEtherscan');
  const { fetchTronScanTransfersForAddress } = await import('../src/lib/chainEvidenceTronScan');
  const { _resetTronScanThrottleForTest } = await import('../src/lib/tronScanRate');
  const { dayWindowBounds, FULLY_SYNCED_BUFFER_MS } = await import('../src/lib/chainEvidenceSpec');
  const { RATE_CONFIG_ALERT_KEY } = await import('../src/lib/chainEvidenceRateConfig');
  type OpsAlert = import('../src/lib/opsAlertSpec').OpsAlert;

  // `custody.ts` 经 `tenant.ts` 触发 `@next/env`,会把主树 `.env` 装进本进程。第三方 / 节点 key 与六个限速 env
  // 一律摘掉(不打印),收尾还原 —— 本用例的「不设」必须真的是不设,也不许真实 key 进本地桩。
  for (const k of ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY', ...RATE_KEYS]) {
    const v = process.env[k];
    delete process.env[k];
    onCleanup(`还原 ${k}(不打印)`, async () => { if (v !== undefined) process.env[k] = v; else delete process.env[k]; });
  }

  const arb = networkConfig(ARB_SEPOLIA);
  const nile = networkConfig(NILE);
  check('前置:ARBITRUM_SEPOLIA 同源走本地桩', arb.rpcUrl === rpc.url, arb.rpcUrl);
  check('前置:ARBITRUM_SEPOLIA 恰好 1 个代币(容量 = 预算 ÷ 2 的算术才成立)', arb.tokens.length === 1, String(arb.tokens.length));
  check('前置:NILE 有代币', nile.tokens.length > 0);
  if (failed) { process.exitCode = 1; return; }
  const ARB_CHAIN_ID = 421614;

  // ── 桩自检:喂错承重入参必须查不到 ─────────────────────────────────────────────
  {
    const k = fakeKey(); esValidKeys = new Set([k]);
    const to = evmAddrLower();
    esRows.push({ chainId: ARB_CHAIN_ID, from: evmAddrLower(), to, value: 7n, blockNumber: 150, txHash: `0x${crypto.randomBytes(32).toString('hex')}`, logIndex: 0, contract: arb.tokens[0].contract });
    const q = (key: string, chainid: number, addr: string, from = 100, toB = 200) => fetch(`${es.url}?${new URLSearchParams({
      chainid: String(chainid), module: 'logs', action: 'getLogs', fromBlock: String(from), toBlock: String(toB),
      topic0: TRANSFER_TOPIC, topic2: pad(addr), topic0_2_opr: 'and', page: '1', offset: '1000', apikey: key,
    })}`).then((r) => r.json() as Promise<{ status: string; result: unknown }>);
    const right = await q(k, ARB_CHAIN_ID, to);
    const wrongKey = await q(fakeKey(), ARB_CHAIN_ID, to);
    const wrongChain = await q(k, 1, to);
    const wrongAddr = await q(k, ARB_CHAIN_ID, evmAddrLower());
    const wrongRange = await q(k, ARB_CHAIN_ID, to, 151, 200);
    check('桩自检(Etherscan):对的 key / chainid / 地址 / 块区间查得到 1 行;换任何一个都查不到',
      right.status === '1' && Array.isArray(right.result) && right.result.length === 1
      && wrongKey.status === '0' && !Array.isArray(wrongKey.result)
      && [wrongChain, wrongAddr, wrongRange].every((x) => Array.isArray(x.result) && x.result.length === 0),
      j([right.status, wrongKey.status, [wrongChain, wrongAddr, wrongRange].map((x) => (Array.isArray(x.result) ? x.result.length : x.result))]));
    esRows.length = 0;

    const tk = fakeKey(); tsValidKeys = new Set([tk]);
    const ta = tronAddr();
    tsRows.push({ txid: crypto.randomBytes(32).toString('hex'), from: tronAddr(), to: ta, contract: nile.tokens[0].contract, value: '1', ts: 5_000 });
    const tq = (key: string, addr: string, lo = 0, hi = 10_000) => fetch(`${ts.url}/token_trc20/transfers?limit=50&start=0&relatedAddress=${addr}&start_timestamp=${lo}&end_timestamp=${hi}`, { headers: { 'TRON-PRO-API-KEY': key } })
      .then(async (r) => ({ status: r.status, n: r.ok ? ((await r.json()) as { token_transfers: unknown[] }).token_transfers.length : -1 }));
    const tRight = await tq(tk, ta); const tWrongKey = await tq(fakeKey(), ta); const tWrongAddr = await tq(tk, tronAddr()); const tWrongWin = await tq(tk, ta, 6_000, 10_000);
    check('桩自检(TronScan):对的 key / 地址 / 时间窗查得到 1 行;换 key 401、换地址或时间窗 0 行',
      tRight.n === 1 && tWrongKey.status === 401 && tWrongAddr.n === 0 && tWrongWin.n === 0, j([tRight, tWrongKey, tWrongAddr, tWrongWin]));
    tsRows.length = 0;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ① 测量工具:间隔由桩记下的**到达时刻**算
  // ══════════════════════════════════════════════════════════════════════════
  /** 用一把新 key(Etherscan 按 key 节流,新 key 不受前一段影响)打 `addrCount` 个地址 × 收付两向;返回相邻到达间隔。 */
  const measureEtherscan = async (gapEnv: string | undefined, addrCount: number) => {
    setEnv('ETHERSCAN_MIN_GAP_MS', gapEnv);
    const key = fakeKey(); esValidKeys = new Set([key]);
    const from = esLog.length;
    const statuses: string[] = [];
    for (let i = 0; i < addrCount; i++) {
      const r = await fetchEtherscanTransfersForAddress(ARB_SEPOLIA, key, evmAddrLower(), arb.tokens, 100, 200, { remaining: 100 });
      statuses.push(r.status);
    }
    const mine = esLog.slice(from).filter((x) => x.keyHash8 === sha8(key));
    setEnv('ETHERSCAN_MIN_GAP_MS', undefined);
    return { gaps: diffs(mine.map((x) => x.at)), requests: mine.length, statuses };
  };
  const measureTronScan = async (gapEnv: string | undefined, addrCount: number) => {
    setEnv('TRONSCAN_MIN_GAP_MS', gapEnv);
    _resetTronScanThrottleForTest();
    const key = fakeKey(); tsValidKeys = new Set([key]);
    const from = tsLog.length;
    const drained: boolean[] = [];
    for (let i = 0; i < addrCount; i++) {
      const r = await fetchTronScanTransfersForAddress(NILE, key, tronAddr(), nile.tokens, 0, 10_000, { remaining: 100 });
      drained.push(r.drained);
    }
    const mine = tsLog.slice(from).filter((x) => x.keyHash8 === sha8(key));
    setEnv('TRONSCAN_MIN_GAP_MS', undefined);
    return { gaps: diffs(mine.map((x) => x.at)), requests: mine.length, drained };
  };

  const e50 = await measureEtherscan('50', 5);
  check('①a 前置:Etherscan 设 50ms 这段 10 次请求都到了桩、每个地址都翻到底', e50.requests === 10 && e50.statuses.every((s) => s === 'ok'), j([e50.requests, e50.statuses]));
  check(`①a Etherscan 设 50ms:相邻到达间隔最小值 ≥ 50ms(减 ${CLOCK_TOLERANCE_MS}ms 到达抖动)`, Math.min(...e50.gaps) >= 50 - CLOCK_TOLERANCE_MS, `min=${r1(Math.min(...e50.gaps))}ms`);
  check('①a Etherscan 设 50ms:中位数 < 300ms(明显小于默认 400ms)', median(e50.gaps) < 300, `median=${r1(median(e50.gaps))}ms`);
  const eDef = await measureEtherscan(undefined, 4);
  check('①b 前置:Etherscan 不设这段 8 次请求都到了桩', eDef.requests === 8 && eDef.statuses.every((s) => s === 'ok'), j([eDef.requests, eDef.statuses]));
  check(`①b Etherscan 不设:中位数 ≥ 400ms(减 ${MEDIAN_TOLERANCE_MS}ms 时钟粒度)—— 量得出差别`, median(eDef.gaps) >= 400 - MEDIAN_TOLERANCE_MS, `median=${r1(median(eDef.gaps))}ms min=${r1(Math.min(...eDef.gaps))}ms`);
  const eBad = await measureEtherscan('abc', 3);
  check(`①c Etherscan 填 abc:回落 400,中位数 ≥ 400ms(改前写法会得 NaN、完全不节流)`, eBad.requests === 6 && median(eBad.gaps) >= 400 - MEDIAN_TOLERANCE_MS, `median=${r1(median(eBad.gaps))}ms n=${eBad.requests}`);

  const t100 = await measureTronScan('100', 6);
  check('①d 前置:TronScan 设 100ms 这段 6 次请求都到了桩、每个地址都翻到底', t100.requests === 6 && t100.drained.every(Boolean), j([t100.requests, t100.drained]));
  check(`①d TronScan 设 100ms:相邻到达间隔最小值 ≥ 100ms(减 ${CLOCK_TOLERANCE_MS}ms 到达抖动)`, Math.min(...t100.gaps) >= 100 - CLOCK_TOLERANCE_MS, `min=${r1(Math.min(...t100.gaps))}ms`);
  check('①d TronScan 设 100ms:中位数 < 600ms(明显小于默认 1200ms)', median(t100.gaps) < 600, `median=${r1(median(t100.gaps))}ms`);
  const tDef = await measureTronScan(undefined, 4);
  check(`①e TronScan 不设:中位数 ≥ 1200ms(减 ${MEDIAN_TOLERANCE_MS}ms 时钟粒度)—— 量得出差别`, tDef.requests === 4 && median(tDef.gaps) >= 1200 - MEDIAN_TOLERANCE_MS, `median=${r1(median(tDef.gaps))}ms n=${tDef.requests}`);

  // ══════════════════════════════════════════════════════════════════════════
  // ②③ 预算:EVM 夹具租户 P(ARBITRUM_SEPOLIA),金库 1 + 入过账的充值地址 N 个 → 全集 = N + 1
  // ══════════════════════════════════════════════════════════════════════════
  const stamp = Date.now().toString(36);
  const allTenantIds: string[] = [];
  const W = '2025-05-14';
  const { start, end } = dayWindowBounds(W, 0);
  const weBlock = Math.ceil(Math.floor(end.getTime() / 1000) / BLOCK_SEC) - 1;
  evmHead = weBlock + 2;
  const TE = ethers.getAddress(evmAddrLower());
  const P = await prisma.tenant.create({ data: {
    slug: `t7d-e2e-${stamp}-p`, name: 'T7d rate config p', status: 'ACTIVE',
    config: { custody: { enabled: [ARB_SEPOLIA], evm: { verified: true }, treasury: { evm: [TE] } }, timezone: 0 },
  } });
  trackTenant(P.id); allTenantIds.push(P.id);
  const pAddr: string[] = [];
  const addCredited = async (n: number) => {
    const rows = Array.from({ length: n }, () => evmAddrLower());
    const base = pAddr.length;
    await prisma.depositAddress.createMany({ data: rows.map((a, i) => ({
      tenantId: P.id, userId: `${a}-usr`, family: 'EVM' as const, address: a, derivationIndex: base + i, watchUntil: null, createdAt: new Date(start.getTime() - 30 * DAY),
    })) });
    await prisma.depositOrder.createMany({ data: rows.map((a) => ({
      tenantId: P.id, userId: `${a}-usr`, method: 'CRYPTO' as const, channel: 'mock-crypto', status: 'CREDITED' as const,
      requestedCurrency: 'USDC', requestedAmount: '1', creditedUsdCents: 100n, address: a, network: ARB_SEPOLIA,
      createdAt: new Date(start.getTime() - 10 * DAY), creditedAt: new Date(start.getTime() - 10 * DAY),
    })) });
    pAddr.push(...rows);
  };
  await addCredited(199); // 全集 200 = 默认预算 400 ÷ 每地址 2 次 → 恰好装得下

  const alerts: { alert: OpsAlert; failing: boolean }[] = [];
  const collector = async (alert: OpsAlert, failing: boolean) => { alerts.push({ alert, failing }); };
  const sweepNow = new Date(end.getTime() + FULLY_SYNCED_BUFFER_MS + 60_000);

  // ── ② 预算填 abc → 回落 400 + 告警恰好 1 条 ───────────────────────────────────
  setEnv('EVM_CHAIN_EVIDENCE_REQUEST_BUDGET', 'abc');
  const sw = await runChainEvidenceSweep(sweepNow, { onlyTenantIds: [P.id], reportConditionFn: collector });
  const eP = sw.entries.filter((e) => e.tenantId === P.id);
  check('② 前置:sweep 只跑了夹具租户 P 的 ARBITRUM_SEPOLIA 一条(onlyTenantIds 生效)', sw.entries.length === 1 && eP.length === 1 && eP[0].network === ARB_SEPOLIA && eP[0].windowDate === W,
    j(sw.entries.map((e) => [e.tenantId === P.id ? 'P' : 'other', e.network, e.windowDate, e.status])));
  check('② 预算填 abc:这一轮容量按 400 算 —— 全集 200 个地址装得下、全扫、取全了', eP[0]?.scanPlan?.mode === 'FULL' && eP[0].scanPlan.fullSet === 200 && eP[0].scanned === 200 && eP[0].status === 'complete',
    j(eP[0] && [eP[0].scanPlan, eP[0].scanned, eP[0].status, eP[0].reason]));
  const firing = alerts.filter((a) => a.failing);
  check('② 告警恰好 1 条,key 固定、明细点名填错的变量并写明按默认 400 运行', firing.length === 1 && firing[0].alert.key === RATE_CONFIG_ALERT_KEY
    && firing[0].alert.detail.includes('EVM_CHAIN_EVIDENCE_REQUEST_BUDGET') && firing[0].alert.detail.includes('默认 400'),
    j(firing.map((a) => [a.alert.key, a.alert.severity, a.alert.detail.slice(0, 80)])));
  check('② 告警不回显填的原值', !firing.some((a) => a.alert.detail.includes('abc')), '');
  // 边界另一侧:多 1 个地址(全集 201)仍填 abc → 装不下,切选址 —— 证明回落的恰是 400,不是更大的值
  await addCredited(1);
  const pRow = await prisma.tenant.findUniqueOrThrow({ where: { id: P.id } });
  const r201abc = await runEvmChainEvidenceForTenantNetwork(pRow, ARB_SEPOLIA, W, { trigger: 'MANUAL' });
  check('② 同样填 abc、全集 201 → 装不下,改选址(容量恰为 400 ÷ 2 = 200)', r201abc.scanPlan?.mode === 'SELECTED' && r201abc.scanPlan.fullSet === 201, j(r201abc.scanPlan));
  setEnv('EVM_CHAIN_EVIDENCE_REQUEST_BUDGET', undefined);
  alerts.length = 0;
  await runChainEvidenceSweep(sweepNow, { onlyTenantIds: [P.id], reportConditionFn: collector });
  check('② 配置正常时不告警:只走「恢复」那一路(同一个 key),告警 0 条', alerts.length === 1 && !alerts[0].failing && alerts[0].alert.key === RATE_CONFIG_ALERT_KEY,
    j(alerts.map((a) => [a.alert.key, a.failing])));

  // ── ③ 容量跟着预算走:全集 201 ────────────────────────────────────────────────
  const planOf = async () => (await runEvmChainEvidenceForTenantNetwork(pRow, ARB_SEPOLIA, W, { trigger: 'MANUAL' }));
  const r3a = await planOf();
  check('③ 默认预算(400)→ 全集 201 装不下,选址', r3a.scanPlan?.mode === 'SELECTED' && r3a.scanPlan.fullSet === 201, j(r3a.scanPlan));
  setEnv('EVM_CHAIN_EVIDENCE_REQUEST_BUDGET', '402');
  const r3b = await planOf();
  check('③ 只调大同源预算到 402(第三方仍 400)→ 仍选址(容量取两份较小者)', r3b.scanPlan?.mode === 'SELECTED' && r3b.scanPlan.fullSet === 201, j(r3b.scanPlan));
  setEnv('EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET', '402');
  const r3c = await planOf();
  check('③ 两份预算都调到 402 → 装得下,从选址变回全扫,应扫 = 全集 201、取全了', r3c.scanPlan?.mode === 'FULL' && r3c.scanPlan.fullSet === 201 && r3c.scanPlan.planned === 201
    && r3c.status === 'complete' && r3c.scanned === 201, j([r3c.scanPlan, r3c.status, r3c.scanned, r3c.reason]));
  const runC = await prisma.reconRun.findFirst({ where: { tenantId: P.id, windowDate: W }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });
  check('③ 读库:最新一行 ReconRun 应扫 = 实扫 = 201、无「核不了」原因', runC?.expectedCount === 201 && runC?.scannedCount === 201 && runC?.unresolvableReason === null,
    j(runC && [runC.expectedCount, runC.scannedCount, runC.unresolvableReason]));
  setEnv('EVM_CHAIN_EVIDENCE_REQUEST_BUDGET', undefined);
  setEnv('EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET', undefined);

  // ── ④ 不动钱、不建差错单 ─────────────────────────────────────────────────────
  const [journals, postings, orders, exceptions] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId: { in: allTenantIds } } }),
    prisma.posting.count({ where: { journalEntry: { tenantId: { in: allTenantIds } } } }),
    prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } }),
    prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } }),
  ]);
  check('④ 夹具租户零分录、零差错单;充值单只有夹具自己建的 200 张', journals === 0 && postings === 0 && exceptions === 0 && orders === 200, j([journals, postings, exceptions, orders]));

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

runE2E(main, 'T7d 链上独立取数限速可配置 E2E');
