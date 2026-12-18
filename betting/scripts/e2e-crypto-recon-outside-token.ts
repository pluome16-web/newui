// 清单外代币一律忽略 · 服务层 E2E(战役「对账优化」T8g,PO D-616:「用户转错了就转错了,系统不用管」)。
// 只连 betting_test;自建租户。**第三方取数全用本地桩**:TronScan / Etherscan / TronGrid(只给链头)/ EVM JSON-RPC
// 四个 HTTP 桩都**按请求里的真实入参**(地址 · 合约 · 链 · 时间窗 · 翻页)过滤返回,不看入参一律回成功的桩不许出现。
// 观测由**真实取数函数**(`runChainEvidenceForTenantNetwork` / `runEvmChainEvidenceForTenantNetwork`,第三方模式)写进库,
// 再跑真实 D01;客服代建单走真实只读件 `readPayoutTx` → 本地 JSON-RPC 桩。
//
// 单独手跑:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-crypto-recon-outside-token.ts
//
// ── 它证明什么(任务卡第 3 节 ①–⑧)──────────────────────────────────────────────────
// 〇 测量工具:四个桩喂错地址 / 错合约 / 错链 / 错时间窗 / 错哈希都查不到。
// ① TRON 充值地址收到清单外代币 → 不建任何单(尤其不建 ours_missing);同一轮的清单内转账照常判定;run 摘要忽略笔数 = 1。
// ② EVM 充值地址收到清单外代币 → 这一轮**不是**核不了;清单内那笔照常对上、D20 照常一致。
// ③ 国库收到清单外代币 → 不建 unidentified_inflow;同一轮清单内的不明来款照常建。
// ④ 同名假币(符号 USDT、合约不同)→ 忽略;真 USDT 照常进对单(没有我方订单 → 照常建 ours_missing)。
// ⑤ 一轮 150 笔清单外代币(含 10 笔零值)→ 不熔断、不核不了、一张单都不建、没有熔断记录;忽略笔数 = 150。
// ⑥ 客服代建单:报一笔清单外代币 → 不建单、返回固定话术;报真币未入账 → 照旧建严重单(回归)。
// ⑦ 隔离:另一个租户的清单外 / 清单内观测不进本租户这一轮(计数、单都不串)。
// ⑧ 不动钱:分录数、账户余额、订单状态前后逐一不变。
// ⑨ run 摘要:定时任务真实路径 `runCryptoReconSweep`(onlyTenantIds)的摘要里带上这一轮的忽略笔数。
// L-209:业务模块 import 完之后摘平台第三方 key、拦截一切非本地请求(fetch + http/https),末尾断言 0 次。
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ethers } from 'ethers';
import type { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant, purgeTenants, countTenantRows, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}
const sha8 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);
const rndHex = (n: number) => crypto.randomBytes(n).toString('hex');

/** 卡第 1 节第 5 条的固定话术(与充值页现有提示同义)。 */
const FIXED_REPLY = '这笔转的币本平台不收,无法入账,也无法找回';

const NILE = 'NILE' as const;
const ARB = 'ARBITRUM_SEPOLIA' as const;
const ARB_CHAIN_ID = 421614;
const BLOCK_SEC = 3600;

/** 一个合法的 TRON base58 地址(带校验和)——清单外合约与充值 / 国库地址都用真形状,不拿假字符串糊弄归一化。 */
function tronAddr(): string {
  const payload = Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(20)]);
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
  return ethers.encodeBase58(Buffer.concat([payload, sha(sha(payload)).subarray(0, 4)]));
}
const evmAddr = () => ethers.Wallet.createRandom().address.toLowerCase();
const evmHash = () => `0x${rndHex(32)}`;

// ════ 桩 ①:TronGrid(同源;第三方模式下只用它的链头时间)════════════════════════════
let headMs = 0;
const gridRows: { address: string; contract: string; row: Record<string, unknown> }[] = [];
function startTronGridStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        const u = new URL(req.url ?? '/', 'http://stub');
        const m = u.pathname.match(/^\/v1\/accounts\/([^/]+)\/transactions\/trc20$/);
        if (!m) { res.statusCode = 404; res.end('{}'); return; }
        const addr = decodeURIComponent(m[1]);
        const contract = u.searchParams.get('contract_address');
        const rows = gridRows.filter((r) => r.address === addr && r.contract === contract).map((r) => r.row);
        res.end(JSON.stringify({ data: rows, meta: {} }));
        return;
      }
      req.on('data', () => {});
      req.on('end', () => {
        if (req.url !== '/wallet/getnowblock') { res.statusCode = 404; res.end('{}'); return; }
        res.end(JSON.stringify({ block_header: { raw_data: { number: 999_999, timestamp: headMs } } }));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

// ════ 桩 ②:TronScan(第三方;按 relatedAddress · 时间窗 · start/limit 翻页返回)═══════════════════
interface ScanRow {
  transaction_id: string; from_address: string; to_address: string; contract_address: string;
  quant: string; block_ts: number; event_type: 'Transfer'; contractRet: 'SUCCESS';
  tokenInfo: { tokenAbbr: string; tokenName: string; tokenDecimal: number };
}
const scanRows: ScanRow[] = [];
const scanLog: { addr: string; keyHash8: string | null }[] = [];
function startTronScanStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const u = new URL(req.url ?? '/', 'http://stub');
      if (u.pathname !== '/token_trc20/transfers') { res.statusCode = 404; res.end('{}'); return; }
      const q = u.searchParams;
      const addr = q.get('relatedAddress') ?? '';
      const key = (req.headers['tron-pro-api-key'] as string | undefined) ?? null;
      scanLog.push({ addr, keyHash8: key ? sha8(key) : null }); // 只记哈希前 8 位
      const t0 = Number(q.get('start_timestamp'));
      const t1 = Number(q.get('end_timestamp'));
      const start = Number(q.get('start') ?? '0');
      const limit = Number(q.get('limit') ?? '50');
      const hit = scanRows
        .filter((r) => (r.from_address === addr || r.to_address === addr) && r.block_ts >= t0 && r.block_ts <= t1)
        .sort((a, b) => a.block_ts - b.block_ts || a.transaction_id.localeCompare(b.transaction_id));
      res.end(JSON.stringify({ token_transfers: hit.slice(start, start + limit) }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

// ════ 桩 ③④:EVM(JSON-RPC 按路径分链 /ARB · /ETH;Etherscan V2 按 chainid · 地址 topic · 块区间)═══════
const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');
const hexN = (n: number | bigint) => `0x${BigInt(n).toString(16)}`;
const pad = (addr: string) => `0x${addr.toLowerCase().replace(/^0x/, '').padStart(64, '0')}`;
const word = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}`;
const blockHash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
interface EvmRow { chainId: number; contract: string; from: string; to: string; value: bigint; blockNumber: number; txHash: string; logIndex: number }
const evmRows: EvmRow[] = [];
let evmHead = 0;
const CHAIN_OF_PATH: Record<string, number> = { ARB: ARB_CHAIN_ID, ETH: 1 };
const receiptCalls: string[] = [];
function logOf(r: EvmRow) {
  return {
    address: r.contract, topics: [TRANSFER_TOPIC, pad(r.from), pad(r.to)], data: word(r.value),
    blockNumber: hexN(r.blockNumber), blockHash: blockHash(r.blockNumber), transactionHash: r.txHash,
    transactionIndex: '0x0', logIndex: hexN(r.logIndex), removed: false,
  };
}
function rpcResult(chainId: number, method: string, p: unknown[]): unknown {
  switch (method) {
    case 'eth_chainId': return hexN(chainId);
    case 'eth_blockNumber': return hexN(evmHead);
    case 'eth_getBlockByNumber': {
      const n = Number(BigInt(p[0] as string));
      return { number: hexN(n), timestamp: hexN(n * BLOCK_SEC), hash: blockHash(n) };
    }
    case 'eth_getLogs': {
      const f = p[0] as { fromBlock: string; toBlock: string; address: string | string[] };
      const from = Number(BigInt(f.fromBlock));
      const to = Number(BigInt(f.toBlock));
      const addrs = new Set((Array.isArray(f.address) ? f.address : [f.address]).map((a) => a.toLowerCase()));
      return evmRows.filter((r) => r.chainId === chainId && addrs.has(r.contract.toLowerCase()) && r.blockNumber >= from && r.blockNumber <= to).map(logOf);
    }
    case 'eth_getTransactionReceipt': {
      const hash = String(p[0]).toLowerCase();
      receiptCalls.push(`${chainId}:${hash}`);
      const logs = evmRows.filter((r) => r.chainId === chainId && r.txHash === hash);
      if (logs.length === 0) return null; // 这条链上没有这笔 = 查不到
      const b = logs[0].blockNumber;
      return {
        transactionHash: hash, blockHash: blockHash(b), blockNumber: hexN(b), transactionIndex: '0x0',
        from: logs[0].from, to: logs[0].contract, contractAddress: null, gasUsed: '0xc350', cumulativeGasUsed: '0xc350',
        effectiveGasPrice: '0x3b9aca00', logsBloom: `0x${'00'.repeat(256)}`, status: '0x1', type: '0x2',
        logs: logs.map(logOf),
      };
    }
    default: throw new Error(`桩不认识 ${method}`);
  }
}
function startRpcStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const chainId = CHAIN_OF_PATH[(req.url ?? '').replace(/^\//, '').split('/')[0]];
        res.setHeader('content-type', 'application/json');
        if (!chainId) { res.statusCode = 404; res.end('{}'); return; }
        const parsed = JSON.parse(body || '{}') as { method: string; params?: unknown[]; id: unknown } | { method: string; params?: unknown[]; id: unknown }[];
        const one = (r: { method: string; params?: unknown[]; id: unknown }) => {
          try { return { jsonrpc: '2.0', id: r.id, result: rpcResult(chainId, r.method, r.params ?? []) }; }
          catch (e) { return { jsonrpc: '2.0', id: r.id, error: { code: -32601, message: (e as Error).message } }; }
        };
        res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(one) : one(parsed)));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}
const esLog: { chainid: string; keyHash8: string | null }[] = [];
function startEtherscanStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const q = new URL(req.url ?? '/', 'http://stub').searchParams;
      const apikey = q.get('apikey');
      esLog.push({ chainid: q.get('chainid') ?? '', keyHash8: apikey ? sha8(apikey) : null });
      if (q.get('module') !== 'logs' || q.get('action') !== 'getLogs' || q.get('page') !== '1') {
        res.end(JSON.stringify({ status: '0', message: 'NOTOK', result: 'stub: 只实现了 logs/getLogs 第 1 页' })); return;
      }
      const chainId = Number(q.get('chainid'));
      const fromBlock = Number(q.get('fromBlock'));
      const toBlock = Number(q.get('toBlock'));
      const inTopic = (q.get('topic2') ?? '').toLowerCase();
      const outTopic = (q.get('topic1') ?? '').toLowerCase();
      const offset = Number(q.get('offset') ?? '1000');
      const hit = evmRows
        .filter((r) => r.chainId === chainId && r.blockNumber >= fromBlock && r.blockNumber <= toBlock
          && (q.get('topic0') ?? '').toLowerCase() === TRANSFER_TOPIC
          && (inTopic ? pad(r.to) === inTopic : outTopic ? pad(r.from) === outTopic : false))
        .sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
      if (hit.length === 0) { res.end(JSON.stringify({ status: '0', message: 'No records found', result: [] })); return; }
      res.end(JSON.stringify({
        status: '1', message: 'OK',
        result: hit.slice(0, offset).map((r) => ({
          address: r.contract.toLowerCase(), topics: [TRANSFER_TOPIC, pad(r.from), pad(r.to)], data: word(r.value),
          blockNumber: hexN(r.blockNumber), blockHash: blockHash(r.blockNumber), timeStamp: hexN(r.blockNumber * BLOCK_SEC),
          gasPrice: '0x1', gasUsed: '0x1', logIndex: r.logIndex === 0 ? '0x' : hexN(r.logIndex), transactionHash: r.txHash, transactionIndex: '0x',
        })),
      }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

async function moneySnapshot(tenantIds: string[]): Promise<string> {
  const [journals, accounts, orders] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId: { in: tenantIds } } }),
    prisma.account.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
    prisma.depositOrder.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true, status: true }, orderBy: { id: 'asc' } }),
  ]);
  return j({ journals, accounts, orders });
}

async function main() {
  const grid = await startTronGridStub();
  const scan = await startTronScanStub();
  const rpc = await startRpcStub();
  const es = await startEtherscanStub();
  onCleanup('本地桩(TronGrid / TronScan / JSON-RPC / Etherscan)', async () => { grid.close(); scan.close(); rpc.close(); es.close(); });
  // 链登记表与各取数件的 base URL 在**模块加载时**读 env —— 先起桩、设 env,再 import 业务模块。
  process.env.TRONGRID_URL_NILE = grid.url;
  process.env.TRONSCAN_API_BASE_NILE = scan.url;
  process.env.RPC_URL_ARBSEPOLIA = `${rpc.url}/ARB`;
  process.env.ETHERSCAN_API_BASE = es.url;

  const { networkConfig } = await import('../src/lib/networks');
  const { runChainEvidenceForTenantNetwork } = await import('../src/lib/chainEvidence');
  const { runEvmChainEvidenceForTenantNetwork } = await import('../src/lib/chainEvidenceEvm');
  const { fetchTronScanTransfersForAddress } = await import('../src/lib/chainEvidenceTronScan');
  const { dayWindowBounds, FULLY_SYNCED_BUFFER_MS, dimensionOf } = await import('../src/lib/chainEvidenceSpec');
  const { tenantDayStr } = await import('../src/lib/reconEvidenceSpec');
  const { setTronScanApiKey, setEtherscanApiKey } = await import('../src/lib/custody');
  const { runD01ForTenantNetwork, runCryptoReconSweep } = await import('../src/lib/cryptoRecon');
  const { readPayoutTx } = await import('../src/lib/payoutChainCheck');
  const { reportMissingDeposit } = await import('../src/lib/reconExceptionSupportClaim');
  const { creditCryptoTransfer } = await import('../src/lib/deposits');

  // ── L-209:import 全部完成之后摘平台第三方 key(`custody.ts` 经 `next/headers` 会把真实 .env 装进本进程)、装出站拦截 ──
  const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY'] as const;
  const savedKeys: Record<string, string | undefined> = {};
  for (const k of KEY_ENVS) { savedKeys[k] = process.env[k]; delete process.env[k]; }
  const savedGaps = { t: process.env.TRONSCAN_MIN_GAP_MS, e: process.env.ETHERSCAN_MIN_GAP_MS };
  process.env.TRONSCAN_MIN_GAP_MS = '50'; // 限速下限(`chainEvidenceRateConfig` 的 GAP_MIN_MS),每次现读
  process.env.ETHERSCAN_MIN_GAP_MS = '50';
  const externalCalls: string[] = [];
  const LOCAL = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!LOCAL.test(new URL(url).hostname)) { externalCalls.push(url.replace(/\?.*$/, '?…')); throw new Error('E2E 拦截:不许发非本地请求'); }
    return origFetch(input, init);
  }) as typeof fetch;
  type ReqFn = typeof http.request;
  const origReq = { http: http.request, https: https.request };
  for (const [mod, proto] of [[http, 'http:'], [https, 'https:']] as const) {
    const orig = mod.request.bind(mod) as (...a: unknown[]) => http.ClientRequest;
    (mod as unknown as { request: unknown }).request = (...args: unknown[]) => {
      const a0 = args[0];
      const host = typeof a0 === 'string' ? new URL(a0).hostname : a0 instanceof URL ? a0.hostname : String((a0 as { hostname?: string; host?: string })?.hostname ?? (a0 as { host?: string })?.host ?? '');
      if (!LOCAL.test(host.replace(/:\d+$/, ''))) { externalCalls.push(`${proto}//${host}`); throw new Error('E2E 拦截:不许发非本地请求'); }
      return orig(...args);
    };
  }
  onCleanup('还原平台第三方 key、限速与出站拦截(不打印)', async () => {
    globalThis.fetch = origFetch;
    (http as unknown as { request: ReqFn }).request = origReq.http;
    (https as unknown as { request: ReqFn }).request = origReq.https;
    for (const k of KEY_ENVS) { if (savedKeys[k] !== undefined) process.env[k] = savedKeys[k]; else delete process.env[k]; }
    if (savedGaps.t !== undefined) process.env.TRONSCAN_MIN_GAP_MS = savedGaps.t; else delete process.env.TRONSCAN_MIN_GAP_MS;
    if (savedGaps.e !== undefined) process.env.ETHERSCAN_MIN_GAP_MS = savedGaps.e; else delete process.env.ETHERSCAN_MIN_GAP_MS;
  });

  const nile = networkConfig(NILE);
  const arb = networkConfig(ARB);
  check('前置:NILE 同源走本地 TronGrid 桩', nile.rpcUrl === grid.url, nile.rpcUrl);
  check('前置:Arbitrum Sepolia 走本地 JSON-RPC 桩', arb.rpcUrl === `${rpc.url}/ARB`, arb.rpcUrl);
  check('前置:NILE 登记了 USDT、Arbitrum Sepolia 登记了一种币', nile.tokens.some((t) => t.symbol === 'USDT') && arb.tokens.length >= 1, j([nile.tokens, arb.tokens]));
  if (failed) { process.exitCode = 1; return; }
  const NILE_USDT = nile.tokens.find((t) => t.symbol === 'USDT')!;
  const ARB_TOKEN = arb.tokens[0];

  // ── 窗口:今天(UTC,夹具租户时区 0)—— 订单由真实入口建,createdAt 是此刻,要落在 D01 的候选窗口里 ──
  const W = tenantDayStr(new Date(), 0);
  const { start, end } = dayWindowBounds(W, 0);
  headMs = end.getTime() + FULLY_SYNCED_BUFFER_MS + 60_000;
  const winStartBlock = Math.ceil(start.getTime() / 1000 / BLOCK_SEC);
  evmHead = Math.ceil((end.getTime() + FULLY_SYNCED_BUFFER_MS) / 1000 / BLOCK_SEC) + 10;
  const tsIn = (k: number) => start.getTime() + 60_000 * (k + 1);
  const blockIn = (k: number) => winStartBlock + 1 + (k % 20);

  const stamp = Date.now().toString(36);
  const all: string[] = [];
  const mkTenant = async (tag: string, custody: Prisma.InputJsonObject) => {
    const t = await prisma.tenant.create({
      data: { slug: `e2e-t8g-${tag}-${stamp}`, name: `T8g 清单外代币 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 0, custody } },
    });
    trackTenant(t.id);
    all.push(t.id);
    return t;
  };
  const reload = (id: string) => prisma.tenant.findUniqueOrThrow({ where: { id } });
  const addAddr = (tenantId: string, family: 'TRON' | 'EVM', address: string, idx: number, userId?: string) =>
    prisma.depositAddress.create({ data: { tenantId, userId: userId ?? `${address}-usr`, family, address, derivationIndex: idx, watchUntil: null } });
  // 取数层的选址:没入过账的充值地址按派生序号 7 天一轮转,只在「序号 % 7 = 窗口终点日序 % 7」那天扫(T7c)。
  // 夹具把要观测的那个地址放在今天轮到的序号上,前面用不参与本轮的地址补齐(地址集必须从 0 连续)。
  const DUE_GROUP = ((Math.floor(end.getTime() / 86_400_000) % 7) + 7) % 7;
  const addDueAddr = async (tenantId: string, address: string) => {
    for (let i = 0; i < DUE_GROUP; i++) await addAddr(tenantId, 'TRON', tronAddr(), i);
    await addAddr(tenantId, 'TRON', address, DUE_GROUP);
  };
  const scanRow = (a: { tx?: string; from?: string; to: string; contract: string; symbol: string; value: bigint; k: number }): ScanRow => ({
    transaction_id: a.tx ?? rndHex(32), from_address: a.from ?? tronAddr(), to_address: a.to, contract_address: a.contract,
    quant: a.value.toString(), block_ts: tsIn(a.k), event_type: 'Transfer', contractRet: 'SUCCESS',
    tokenInfo: { tokenAbbr: a.symbol, tokenName: `${a.symbol} token`, tokenDecimal: 6 },
  });
  const tronCustody = (treasury: string[] = []) => ({ enabled: [NILE], tron: { verified: true }, treasury: { tron: treasury } });
  const exceptionsOf = (tenantId: string) => prisma.reconException.findMany({ where: { tenantId }, select: { kind: true, chainRef: true, severity: true, source: true, dimension: true } });
  const alerts: unknown[] = [];
  const opsAlertFn = async (a: unknown) => { alerts.push(a); };
  const pointQuery = async () => ({ lookupFailed: true as const }); // D01「我方有链上无」的点查:本卡夹具里不该被走到
  const OFF_TRON = tronAddr(); // 清单外合约(TRON)
  const FAKE_USDT = tronAddr(); // 同名假 USDT:符号 USDT、合约不同
  const OFF_EVM = evmAddr(); // 清单外合约(EVM)
  const FAKE_EVM = evmAddr(); // EVM 上又一个清单外合约(桩里符号无从谈起,Etherscan 只给合约)

  // ════════════════════════════════════════════════════════════════════════
  // 〇 测量工具:喂错地址 / 错合约 / 错链 / 错时间窗 / 错哈希,桩必须查不到
  // ════════════════════════════════════════════════════════════════════════
  {
    const A = tronAddr();
    scanRows.push(scanRow({ to: A, contract: NILE_USDT.contract, symbol: 'USDT', value: 1_000_000n, k: 0 }));
    const right = await fetchTronScanTransfersForAddress(NILE, 'probe-key', A, nile.tokens, start.getTime(), end.getTime(), { remaining: 5 });
    const wrongAddr = await fetchTronScanTransfersForAddress(NILE, 'probe-key', tronAddr(), nile.tokens, start.getTime(), end.getTime(), { remaining: 5 });
    const wrongWin = await fetchTronScanTransfersForAddress(NILE, 'probe-key', A, nile.tokens, start.getTime() - 86_400_000 * 3, start.getTime() - 86_400_000 * 2, { remaining: 5 });
    check('〇 TronScan 桩:对的地址 + 对的时间窗 → 查到 1 笔', right.transfers.length === 1 && right.drained, j(right));
    check('〇 TronScan 桩:错地址 → 查不到', wrongAddr.transfers.length === 0, j(wrongAddr));
    check('〇 TronScan 桩:错时间窗 → 查不到', wrongWin.transfers.length === 0, j(wrongWin));
    scanRows.length = 0;
    gridRows.push({ address: A, contract: NILE_USDT.contract, row: { transaction_id: rndHex(32) } });
    const g1 = await origFetch(`${grid.url}/v1/accounts/${A}/transactions/trc20?contract_address=${NILE_USDT.contract}`).then((r) => r.json()) as { data: unknown[] };
    const g2 = await origFetch(`${grid.url}/v1/accounts/${A}/transactions/trc20?contract_address=${OFF_TRON}`).then((r) => r.json()) as { data: unknown[] };
    check('〇 TronGrid 桩:对的合约查到、错合约查不到', g1.data.length === 1 && g2.data.length === 0, j([g1.data.length, g2.data.length]));
    gridRows.length = 0;
    const H = evmHash();
    evmRows.push({ chainId: ARB_CHAIN_ID, contract: ARB_TOKEN.contract, from: evmAddr(), to: evmAddr(), value: 1n, blockNumber: blockIn(0), txHash: H, logIndex: 0 });
    const rOk = await readPayoutTx(null, ARB, H);
    const rWrongHash = await readPayoutTx(null, ARB, evmHash());
    const onEth = await origFetch(`${rpc.url}/ETH`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [H] }) }).then((r) => r.json()) as { result: unknown };
    check('〇 JSON-RPC 桩:对的链 + 对的哈希 → 查到', rOk.kind === 'mined' && rOk.transfers.length === 1, j(rOk));
    check('〇 JSON-RPC 桩:错哈希 → 查不到', rWrongHash.kind === 'not_mined', j(rWrongHash));
    check('〇 JSON-RPC 桩:同一哈希换一条链(ETH)→ 查不到', onEth.result === null, j(onEth));
    const es1 = await origFetch(`${es.url}/?chainid=${ARB_CHAIN_ID}&module=logs&action=getLogs&fromBlock=${blockIn(0)}&toBlock=${blockIn(0)}&topic0=${TRANSFER_TOPIC}&topic2=${pad(evmRows[0].to)}&page=1&offset=1000`).then((r) => r.json()) as { result: unknown[] };
    const es2 = await origFetch(`${es.url}/?chainid=1&module=logs&action=getLogs&fromBlock=${blockIn(0)}&toBlock=${blockIn(0)}&topic0=${TRANSFER_TOPIC}&topic2=${pad(evmRows[0].to)}&page=1&offset=1000`).then((r) => r.json()) as { result: unknown[] };
    const es3 = await origFetch(`${es.url}/?chainid=${ARB_CHAIN_ID}&module=logs&action=getLogs&fromBlock=${blockIn(0)}&toBlock=${blockIn(0)}&topic0=${TRANSFER_TOPIC}&topic2=${pad(evmAddr())}&page=1&offset=1000`).then((r) => r.json()) as { result: unknown[] };
    check('〇 Etherscan 桩:对的链 + 对的地址查到;错链 / 错地址查不到', es1.result.length === 1 && es2.result.length === 0 && es3.result.length === 0, j([es1.result.length, es2.result.length, es3.result.length]));
    evmRows.length = 0;
    receiptCalls.length = 0;
  }

  // ════════════════════════════════════════════════════════════════════════
  // 夹具:六个 TRON 租户 + 两个 EVM 租户,观测一律由真实第三方取数写进库
  // ════════════════════════════════════════════════════════════════════════
  // T1(①):充值地址收到 1 笔清单外 + 1 笔真 USDT(我方没有订单)
  const T1 = await mkTenant('t1', tronCustody());
  const D1 = tronAddr();
  await addDueAddr(T1.id, D1);
  const tx1Off = rndHex(32); const tx1Real = rndHex(32);
  scanRows.push(scanRow({ tx: tx1Off, to: D1, contract: OFF_TRON, symbol: 'JUNK', value: 5_000_000n, k: 1 }));
  scanRows.push(scanRow({ tx: tx1Real, to: D1, contract: NILE_USDT.contract, symbol: 'USDT', value: 3_000_000n, k: 2 }));
  // T3(③):国库收到 1 笔清单外 + 1 笔真 USDT(没有归集记录 → 照常是不明来款)
  const TR3 = tronAddr();
  const T3 = await mkTenant('t3', tronCustody([TR3]));
  const tx3Off = rndHex(32); const tx3Real = rndHex(32);
  scanRows.push(scanRow({ tx: tx3Off, to: TR3, contract: OFF_TRON, symbol: 'JUNK', value: 9_000_000n, k: 3 }));
  scanRows.push(scanRow({ tx: tx3Real, to: TR3, contract: NILE_USDT.contract, symbol: 'USDT', value: 4_000_000n, k: 4 }));
  // T4(④):同名假 USDT + 真 USDT
  const T4 = await mkTenant('t4', tronCustody());
  const D4 = tronAddr();
  await addDueAddr(T4.id, D4);
  const tx4Fake = rndHex(32); const tx4Real = rndHex(32);
  scanRows.push(scanRow({ tx: tx4Fake, to: D4, contract: FAKE_USDT, symbol: 'USDT', value: 7_000_000n, k: 5 }));
  scanRows.push(scanRow({ tx: tx4Real, to: D4, contract: NILE_USDT.contract, symbol: 'USDT', value: 7_000_000n, k: 6 }));
  // T5(⑤):150 笔清单外(其中 10 笔零值),分三页
  const T5 = await mkTenant('t5', tronCustody());
  const D5 = tronAddr();
  await addDueAddr(T5.id, D5);
  for (let i = 0; i < 150; i++) {
    scanRows.push(scanRow({ to: D5, contract: i % 2 ? OFF_TRON : FAKE_USDT, symbol: i % 2 ? 'JUNK' : 'USDT', value: i < 10 ? 0n : BigInt(1_000_000 + i), k: 10 + (i % 600) }));
  }
  // T7(⑦):另一个租户,同样收到清单外 + 真 USDT
  const T7 = await mkTenant('t7', tronCustody());
  const D7 = tronAddr();
  await addDueAddr(T7.id, D7);
  const tx7Off = rndHex(32); const tx7Real = rndHex(32);
  scanRows.push(scanRow({ tx: tx7Off, to: D7, contract: OFF_TRON, symbol: 'JUNK', value: 2_000_000n, k: 7 }));
  scanRows.push(scanRow({ tx: tx7Real, to: D7, contract: NILE_USDT.contract, symbol: 'USDT', value: 2_000_000n, k: 8 }));
  // T2(②):EVM 充值地址收到 2 笔清单外(两个不同合约)+ 1 笔清单内(我方已真实入账)
  const T2 = await mkTenant('t2', { enabled: [ARB], evm: { verified: true } });
  const P2 = await prisma.user.create({ data: { tenantId: T2.id, username: `t8g-p2-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const D2 = evmAddr();
  await addAddr(T2.id, 'EVM', D2, 0, P2.id); // 入账要记到真实玩家的账户上
  const tx2Real = evmHash(); const tx2Off = evmHash(); const tx2Fake = evmHash();
  evmRows.push({ chainId: ARB_CHAIN_ID, contract: ARB_TOKEN.contract, from: evmAddr(), to: D2, value: 2_000_000n, blockNumber: blockIn(1), txHash: tx2Real, logIndex: 0 });
  evmRows.push({ chainId: ARB_CHAIN_ID, contract: OFF_EVM, from: evmAddr(), to: D2, value: 4_000_000n, blockNumber: blockIn(2), txHash: tx2Off, logIndex: 0 });
  evmRows.push({ chainId: ARB_CHAIN_ID, contract: FAKE_EVM, from: evmAddr(), to: D2, value: 2_000_000n, blockNumber: blockIn(3), txHash: tx2Fake, logIndex: 1 });
  const c2 = await creditCryptoTransfer({ network: ARB, token: ARB_TOKEN, txHash: tx2Real, logIndex: 0, toAddress: D2, baseUnits: 2_000_000n, confirmations: arb.confirmations });
  check('② 前置:清单内那笔经真实入账路径入账', c2.status === 'credited', j(c2));
  // T6(⑥):客服代建单(EVM)
  const T6 = await mkTenant('t6', { enabled: [ARB], evm: { verified: true } });
  const P6 = await prisma.user.create({ data: { tenantId: T6.id, username: `t8g-p6-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const D6 = evmAddr();
  await addAddr(T6.id, 'EVM', D6, 0, P6.id);
  const role6 = await prisma.adminRole.create({ data: { tenantId: T6.id, name: `t8g-cs-${stamp}`, permissions: ['deposits.reportMissing', 'deposits.view'] } });
  const O6 = await prisma.operator.create({ data: { tenantId: T6.id, email: `t8g-cs-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'T8g 客服', roleId: role6.id, isSuper: false } });
  const tx6Off = evmHash(); const tx6Real = evmHash();
  evmRows.push({ chainId: ARB_CHAIN_ID, contract: OFF_EVM, from: evmAddr(), to: D6, value: 5_000_000n, blockNumber: blockIn(4), txHash: tx6Off, logIndex: 0 });
  evmRows.push({ chainId: ARB_CHAIN_ID, contract: ARB_TOKEN.contract, from: evmAddr(), to: D6, value: 6_000_000n, blockNumber: blockIn(5), txHash: tx6Real, logIndex: 0 });

  const tenantKeyHashes = new Set<string>();
  for (const t of [T1, T3, T4, T5, T7]) { const k = `t8g-scan-${t.id.slice(-6)}`; tenantKeyHashes.add(sha8(k)); await setTronScanApiKey(t.id, k); }
  { const k = `t8g-es-${T2.id.slice(-6)}`; tenantKeyHashes.add(sha8(k)); await setEtherscanApiKey(T2.id, k); }
  const scanLogFrom = scanLog.length; const esLogFrom = esLog.length; // 〇 段的探针请求不算

  const moneyBefore = await moneySnapshot(all);

  // ── 真实第三方取数 → 观测 ─────────────────────────────────────────────────
  for (const t of [T1, T3, T4, T5, T7]) {
    const ev = await runChainEvidenceForTenantNetwork(await reload(t.id), NILE, W, { trigger: 'MANUAL' });
    check(`前置:${t.slug} TRON 第三方取数取全了、扫到了要观测的地址`, ev.status === 'complete' && ev.scanned >= 1, j({ ...ev, seenFactKeys: undefined, toScan: undefined }));
    const run = await prisma.reconRun.findFirst({ where: { tenantId: t.id, dimension: dimensionOf(NILE), windowDate: W }, orderBy: { finishedAt: 'desc' } });
    const tpHealth = await prisma.reconSourceHealth.findMany({ where: { tenantId: t.id }, select: { sourceKey: true, outcome: true, detail: true } });
    check(`前置:${t.slug} 取数来源 = 第三方`, run?.sourceKind === 'THIRD_PARTY', `${String(run?.sourceKind)} ${j(tpHealth)}`);
  }
  const ev2 = await runEvmChainEvidenceForTenantNetwork(await reload(T2.id), ARB, W, { trigger: 'MANUAL' });
  check('前置:T2 EVM 第三方取数取全了', ev2.status === 'complete', j({ status: ev2.status, reason: (ev2 as { reason?: string }).reason }));
  const obsFlag = async (tenantId: string, network: typeof NILE | typeof ARB, tx: string) => {
    const o = await prisma.reconObservation.findFirst({ where: { tenantId, dimension: dimensionOf(network), factKey: { startsWith: tx } } });
    return o ? ((o.raw as { outsideTokenList?: boolean }).outsideTokenList === true ? 'outside' : 'listed') : 'missing';
  };
  check('前置:清单外 / 同名假币的观测已写进库且带清单外标记;真币不带',
    (await obsFlag(T1.id, NILE, tx1Off)) === 'outside' && (await obsFlag(T4.id, NILE, tx4Fake)) === 'outside' && (await obsFlag(T2.id, ARB, tx2Off)) === 'outside'
    && (await obsFlag(T1.id, NILE, tx1Real)) === 'listed' && (await obsFlag(T2.id, ARB, tx2Real)) === 'listed');
  check('前置:T5 150 笔清单外观测全部写进库', (await prisma.reconObservation.count({ where: { tenantId: T5.id, dimension: dimensionOf(NILE), windowDate: W } })) === 150);

  // ════════════════════════════════════════════════════════════════════════
  // ① TRON 充值地址收到清单外代币
  // ════════════════════════════════════════════════════════════════════════
  const r1 = await runD01ForTenantNetwork(await reload(T1.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  const ex1 = await exceptionsOf(T1.id);
  check('① 清单外那笔不建任何单(尤其不建 ours_missing)', !ex1.some((e) => e.chainRef === tx1Off), j(ex1));
  check('① 同一轮的真 USDT 照常判定:我方没有订单 → 建 ours_missing', ex1.length === 1 && ex1[0].kind === 'ours_missing' && ex1[0].chainRef === tx1Real, j(ex1));
  check('① 这一轮完整跑完、没有核不了', r1.status === 'complete' && r1.tally.unresolvableCount === 0, j(r1));
  check('① run 摘要:忽略的清单外转账笔数 = 1', (r1 as { outsideTokenIgnored?: number }).outsideTokenIgnored === 1, j(r1));
  check('① 清单外那笔不计入应核 / 不一致(应核 1 = 真 USDT 那笔)', r1.tally.expectedCount === 1 && r1.tally.mismatchCount === 1, j(r1.tally));

  // ════════════════════════════════════════════════════════════════════════
  // ② EVM 充值地址收到清单外代币
  // ════════════════════════════════════════════════════════════════════════
  const r2 = await runD01ForTenantNetwork(await reload(T2.id), ARB, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  check('② 这一轮不是核不了', r2.status === 'complete' && r2.tally.unresolvableCount === 0, j(r2));
  check('② 清单内那笔照常对上 + D20 照常一致(一致 2、不一致 0)', r2.tally.consistentCount === 2 && r2.tally.mismatchCount === 0, j(r2.tally));
  check('② 一张单都不建', (await exceptionsOf(T2.id)).length === 0, j(await exceptionsOf(T2.id)));
  check('② run 摘要:忽略 2 笔(两个不同的清单外合约)', (r2 as { outsideTokenIgnored?: number }).outsideTokenIgnored === 2, j(r2));

  // ════════════════════════════════════════════════════════════════════════
  // ③ 国库收到清单外代币
  // ════════════════════════════════════════════════════════════════════════
  const r3 = await runD01ForTenantNetwork(await reload(T3.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  const ex3 = await exceptionsOf(T3.id);
  check('③ 清单外那笔不建 unidentified_inflow', !ex3.some((e) => e.chainRef === tx3Off), j(ex3));
  check('③ 同一轮清单内的不明来款照常建', ex3.length === 1 && ex3[0].kind === 'unidentified_inflow' && ex3[0].chainRef === tx3Real, j(ex3));
  check('③ run 摘要:忽略 1 笔', (r3 as { outsideTokenIgnored?: number }).outsideTokenIgnored === 1 && r3.tally.unresolvableCount === 0, j(r3));

  // ════════════════════════════════════════════════════════════════════════
  // ④ 同名假币(符号 USDT、合约不同)
  // ════════════════════════════════════════════════════════════════════════
  const r4 = await runD01ForTenantNetwork(await reload(T4.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  const ex4 = await exceptionsOf(T4.id);
  check('④ 同名假 USDT 被忽略:不建单', !ex4.some((e) => e.chainRef === tx4Fake), j(ex4));
  check('④ 真 USDT 照常进对单:没有我方订单 → 建 ours_missing(与假币同额也不混)', ex4.length === 1 && ex4[0].kind === 'ours_missing' && ex4[0].chainRef === tx4Real, j(ex4));
  check('④ run 摘要:忽略 1 笔', (r4 as { outsideTokenIgnored?: number }).outsideTokenIgnored === 1, j(r4));

  // ════════════════════════════════════════════════════════════════════════
  // ⑤ 一轮 150 笔清单外代币
  // ════════════════════════════════════════════════════════════════════════
  const alertsBefore5 = alerts.length;
  const r5 = await runD01ForTenantNetwork(await reload(T5.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  check('⑤ 不熔断、不核不了', r5.status === 'complete' && r5.tally.unresolvableCount === 0, j(r5));
  check('⑤ 一张单都不建、没有熔断记录、没有告警',
    (await exceptionsOf(T5.id)).length === 0 && (await prisma.reconCircuitBreak.count({ where: { tenantId: T5.id } })) === 0 && alerts.length === alertsBefore5);
  check('⑤ run 摘要:忽略 150 笔(零值 10 笔同样忽略)', (r5 as { outsideTokenIgnored?: number }).outsideTokenIgnored === 150, j(r5));

  // ════════════════════════════════════════════════════════════════════════
  // ⑦ 隔离:另一个租户的观测不进本租户这一轮
  // ════════════════════════════════════════════════════════════════════════
  const r7 = await runD01ForTenantNetwork(await reload(T7.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  const ex7 = await exceptionsOf(T7.id);
  check('⑦ 另一个租户按自己的观测判:忽略 1、建 1 张(它自己的真 USDT)', (r7 as { outsideTokenIgnored?: number }).outsideTokenIgnored === 1 && ex7.length === 1 && ex7[0].chainRef === tx7Real, j([r7, ex7]));
  const r1again = await runD01ForTenantNetwork(await reload(T1.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  check('⑦ 本租户重跑:计数不因别的租户变(忽略 1、应核 1),单数不变、没有别的租户的哈希',
    (r1again as { outsideTokenIgnored?: number }).outsideTokenIgnored === 1 && r1again.tally.expectedCount === 1
    && (await exceptionsOf(T1.id)).length === 1 && !(await exceptionsOf(T1.id)).some((e) => e.chainRef === tx7Real || e.chainRef === tx7Off), j(r1again));

  // ════════════════════════════════════════════════════════════════════════
  // ⑥ 客服代建单
  // ════════════════════════════════════════════════════════════════════════
  const exBefore6 = await prisma.reconException.count({ where: { tenantId: T6.id } });
  const rOff = await reportMissingDeposit({
    tenantId: T6.id, operatorId: O6.id, operatorLabel: O6.email,
    input: { method: 'crypto', player: P6.username, network: ARB, txHash: tx6Off },
  });
  check('⑥ 报一笔清单外代币 → 不建单(没有单号)', rOff.exception === null && (await prisma.reconException.count({ where: { tenantId: T6.id } })) === exBefore6, j(rOff));
  check('⑥ 报一笔清单外代币 → 返回固定话术', rOff.playerReply === FIXED_REPLY, rOff.playerReply);
  check('⑥ 报一笔清单外代币 → 结果不是「已建 / 并进 / 复现」', !['created', 'merged', 'recurred'].includes(rOff.outcome), rOff.outcome);
  check('⑥ 点查真的走到了链上桩(按这笔哈希)', receiptCalls.includes(`${ARB_CHAIN_ID}:${tx6Off}`), j(receiptCalls));
  const rReal = await reportMissingDeposit({
    tenantId: T6.id, operatorId: O6.id, operatorLabel: O6.email,
    input: { method: 'crypto', player: P6.username, network: ARB, txHash: tx6Real },
  });
  check('⑥ 回归:报真币未入账 → 照旧建严重单(D01 ours_missing、来源客服)',
    rReal.outcome === 'created' && rReal.exception?.kind === 'ours_missing' && rReal.exception?.severity === 'CRITICAL'
    && rReal.exception?.dimension === 'D01' && rReal.exception?.source === 'SUPPORT', j(rReal));
  const rOff2 = await reportMissingDeposit({
    tenantId: T6.id, operatorId: O6.id, operatorLabel: O6.email,
    input: { method: 'crypto', player: P6.username, network: ARB, txHash: tx6Off.toUpperCase().replace('0X', '0x') },
  });
  check('⑥ 同一笔清单外再报一次(哈希大写)→ 仍不建单、同一句话', rOff2.exception === null && rOff2.playerReply === FIXED_REPLY
    && (await prisma.reconException.count({ where: { tenantId: T6.id } })) === exBefore6 + 1, j(rOff2));

  // ════════════════════════════════════════════════════════════════════════
  // ⑨ run 摘要:定时任务真实路径的摘要里带上忽略笔数
  // ════════════════════════════════════════════════════════════════════════
  const sweepNow = new Date(end.getTime() + 2 * 3_600_000); // 明天 02:00(UTC)→ 定时轮的窗口 = 今天;今天窗口的 T+1 复核还没到期
  const summary = await runCryptoReconSweep(sweepNow, { onlyTenantIds: [T1.id] }) as unknown as {
    outsideTokenIgnored?: number; entries: { tenantId: string; network: string; windowDate: string; status: string; outsideTokenIgnored?: number }[];
  };
  const e1 = summary.entries.filter((e) => e.tenantId === T1.id && e.network === NILE && e.windowDate === W && e.outsideTokenIgnored !== undefined);
  check('⑨ 定时任务摘要:本租户 NILE 这一窗口的 D01 条目带忽略笔数 1', e1.length === 1 && e1[0].outsideTokenIgnored === 1 && e1[0].status === 'complete', j(summary.entries.filter((e) => e.tenantId === T1.id)));
  check('⑨ 定时任务摘要:顶层合计忽略笔数 1(在 entries 之前,落库截断时也留得住)',
    summary.outsideTokenIgnored === 1 && Object.keys(summary).indexOf('outsideTokenIgnored') < Object.keys(summary).indexOf('entries'), j(Object.keys(summary)));

  // ════════════════════════════════════════════════════════════════════════
  // ⑧ 不动钱 · L-209 · key 不外泄 · 收尾
  // ════════════════════════════════════════════════════════════════════════
  check('⑧ 全程不动钱:分录数、账户余额、订单状态前后一致', (await moneySnapshot(all)) === moneyBefore);
  check('L-209 整个进程非本地请求 0 次', externalCalls.length === 0, j(externalCalls));
  const keyed = [...scanLog.slice(scanLogFrom), ...esLog.slice(esLogFrom)];
  check('桩只收到租户自己配的 key(按哈希前 8 位比),没有平台 key、没有不带 key 的请求', keyed.length > 0 && keyed.every((l) => l.keyHash8 !== null && tenantKeyHashes.has(l.keyHash8)), j({ n: keyed.length }));
  console.log('\n收尾:删除夹具数据并回查残留');
  await purgeTenants(all);
  await prisma.rateWindow.deleteMany({ where: { OR: all.map((id) => ({ key: { startsWith: `recon-support-claim:${id}:` } })) } });
  const leftovers = (await countTenantRows(all)).filter((r) => r.count > 0);
  check('收尾 租户作用域各表零残留', leftovers.length === 0, j(leftovers));
  check('收尾 夹具租户本身已删', (await prisma.tenant.count({ where: { id: { in: all } } })) === 0);
  check('收尾 限频计数零残留', (await prisma.rateWindow.count({ where: { OR: all.map((id) => ({ key: { startsWith: `recon-support-claim:${id}:` } })) } })) === 0);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T8g 清单外代币一律忽略 E2E');
