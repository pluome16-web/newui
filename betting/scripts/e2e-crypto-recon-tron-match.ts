// TRON 对单修复(观测没有事件序号时按「交易号 + 收款地址 + 代币合约」唯一匹配)· 服务层 E2E
// (战役「对账优化」T8h-1,D-621 / D-623)。只连 betting_test;自建租户。
//
// 单独手跑:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-crypto-recon-tron-match.ts
//
// ── 载体 ──────────────────────────────────────────────────────────────────
// 起两个本地 HTTP 桩(127.0.0.1),**按真实入参返回**,响应形状照真实 TronGrid / TronScan ——
// **不带 `event_index`**(真实响应里没有这个键,`verify/t07a/实测记录.md`、`verify/t7b/字段对照表.md`):
//   · TronGrid(同源):路径前缀区分链(`/nile/…`,喂别的链前缀一律 404);
//     `/v1/accounts/{地址}/transactions/trc20` 按 **地址(收或付)· 代币合约 · 时间窗** 过滤;
//     `/wallet/getnowblock` 给链头;`/wallet/gettransactioninfobyid` 按哈希回日志(定时任务的默认点查会打到)。
//   · TronScan(第三方,只给 S 租户用):`/token_trc20/transfers` 按 **relatedAddress · 时间窗 · 翻页** 返回。
// 观测一律由**真实取数函数**写进库(同源 `runChainEvidenceForTenantNetwork`;S 租户走第三方模式),
// 订单走真实入账入口 `creditCryptoTransfer`(序号按扫链惯例记 0 —— `chainWatcher.ts` 的 `event_index ?? 0`),
// 提现走真实推进函数到 CONFIRMED(`confirmPayout` 记 `NILE:<哈希>:0`,即 `tronRead.ts` 的日志下标)。
// EVM 那一组(⑤)观测用 `recordObservation` 直接写(EVM 观测本来就带序号,不经 TRON 桩)。
// L-209:业务模块 import 完之后摘平台第三方 key、拦截一切非本地请求(fetch + http/https),末尾断言 0 次。
//
// ── 覆盖(任务卡第 3 节 ①–⑤ ⑩ + 指挥官补充 ④d;⑥–⑨ 在 `e2e-crypto-recon-d02-d03.ts`)──────────
// 〇 测量工具:喂错地址 / 错合约 / 错链前缀都查不到;桩响应与库里观测原文都**没有** `event_index` 键。
// ① TRON 已入账充值(我方单序号 0、观测无序号)→ D01 判一致,不建 ours_missing;D20 一致;不点查。
// ② TRON 已确认出款 → D02 配对成功,不建 unregistered_outflow / theirs_missing;不点查。
//    ②b 同一笔出款交易里捎带一笔国库 → 未登记地址的转出 → 仍建 unregistered_outflow(收款地址是匹配键)。
//    ②c 仍在 SENT 的 TRON 出款 → 照旧配对成功(回归)。
// ③ 存量误报:观测先到、订单后到 → 当时建的 TRON ours_missing,入账之后由自愈回查找到订单、自动关单;再跑 D01 判一致。
// ④ 回归:a 观测没有我方单 → 仍判 ours_missing;b 同一交易同一地址两张我方单 → 「退化键多命中」;
//    c 金额不符 → amount_diff(按金额差异口径,不落 ours_missing);
//    d(指挥官补充)同一交易、同一地址、同一合约两笔转账、我方只有一张单 → 一张单只配一次:
//      金额相等的那笔配上,另一笔判 ours_missing(不是退化键多命中,理由见回报);自愈也不许拿这张单把它关掉;
//    e 同一交易打到本租户两个充值地址、我方只有其中一个地址的单 → 另一个地址那笔仍 ours_missing,自愈也不关。
// ⑤ 回归:EVM(观测带序号)行为不变 —— 序号对上 → 一致;同交易同地址同合约但序号不同 → 仍 ours_missing。
// ⑥′ 定时任务摘要(`runCryptoReconSweep`):S 租户国库 / 充值地址各转出一笔清单外代币 → 不建单,
//    D02 / D03 条目各带忽略笔数 1、顶层合计 2。
// ⑩ 隔离:B 租户在同一笔交易里也收了钱、有自己的订单 → 不影响 A 的判定与自愈;不动钱:分录数、余额、订单与提现状态不变。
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

const NILE = 'NILE' as const;
const ARB = 'ARBITRUM_SEPOLIA' as const;

/** 合法的 TRON base58 地址(带校验和)—— D02 / D03 用 `addrKey` 解码地址,占位串会被当成解析失败。 */
function tronAddr(): string {
  const payload = Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(20)]);
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
  return ethers.encodeBase58(Buffer.concat([payload, sha(sha(payload)).subarray(0, 4)]));
}
const tronTx = () => crypto.randomBytes(32).toString('hex');
const evmAddr = () => ethers.Wallet.createRandom().address.toLowerCase();
const evmTx = () => `0x${crypto.randomBytes(32).toString('hex')}`;

// ════ 桩 ①:TronGrid(同源)════════════════════════════════════════════════════════
interface ChainRow { chain: string; txid: string; from: string; to: string; contract: string; symbol: string; decimals: number; value: bigint; ts: number }
const chainRows: ChainRow[] = [];
let headMs = 0;
const gridLog: { chain: string; path: string }[] = [];
/** 真实 TronGrid TRC20 交易历史的一行 —— **没有 `event_index`**。 */
function gridRowOf(r: ChainRow) {
  return {
    transaction_id: r.txid, from: r.from, to: r.to, value: r.value.toString(), block_timestamp: r.ts, type: 'Transfer',
    token_info: { symbol: r.symbol, address: r.contract, decimals: r.decimals, name: r.symbol },
  };
}
function startTronGridStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const u = new URL(req.url ?? '/', 'http://stub');
      const m = u.pathname.match(/^\/([a-z]+)(\/.*)$/);
      const chain = m?.[1] ?? '';
      const path = m?.[2] ?? '';
      gridLog.push({ chain, path });
      if (req.method === 'GET') {
        const a = path.match(/^\/v1\/accounts\/([^/]+)\/transactions\/trc20$/);
        if (!a) { res.statusCode = 404; res.end('{}'); return; }
        if (u.searchParams.has('fingerprint')) { res.end(JSON.stringify({ data: [], meta: {} })); return; }
        const addr = decodeURIComponent(a[1]);
        const contract = u.searchParams.get('contract_address');
        const min = Number(u.searchParams.get('min_timestamp'));
        const max = Number(u.searchParams.get('max_timestamp'));
        const rows = chainRows.filter((r) => r.chain === chain && (r.from === addr || r.to === addr) && r.contract === contract && r.ts >= min && r.ts <= max);
        res.end(JSON.stringify({ data: rows.map(gridRowOf), meta: {} }));
        return;
      }
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if (path === '/wallet/getnowblock') {
          res.end(JSON.stringify({ block_header: { raw_data: { number: 999_999, timestamp: headMs } } }));
          return;
        }
        if (path === '/wallet/gettransactioninfobyid') {
          const value = (JSON.parse(body || '{}') as { value?: string }).value ?? '';
          const hits = chainRows.filter((r) => r.chain === chain && r.txid === value);
          if (hits.length === 0) { res.end('{}'); return; }
          res.end(JSON.stringify({ id: value, log: hits.map((r) => ({ data: r.value.toString(16).padStart(64, '0') })) }));
          return;
        }
        res.statusCode = 404; res.end('{}');
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

// ════ 桩 ②:TronScan(第三方;按 relatedAddress · 时间窗 · start/limit 翻页返回)════════════════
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

async function moneySnapshot(tenantIds: string[]): Promise<string> {
  const [journals, accounts, orders, withdrawals] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId: { in: tenantIds } } }),
    prisma.account.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
    prisma.depositOrder.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true, status: true }, orderBy: { id: 'asc' } }),
    prisma.transaction.findMany({ where: { tenantId: { in: tenantIds }, type: 'WITHDRAWAL' }, select: { id: true, payoutStatus: true }, orderBy: { id: 'asc' } }),
  ]);
  return j({ journals, accounts, orders, withdrawals });
}

async function main() {
  const grid = await startTronGridStub();
  const scan = await startTronScanStub();
  onCleanup('本地桩(TronGrid / TronScan)', async () => { grid.close(); scan.close(); });
  // 链登记表与取数件的 base URL 在**模块加载时**读 env —— 先起桩、设 env,再 import 业务模块。
  process.env.TRONGRID_URL_NILE = `${grid.url}/nile`;
  process.env.TRONSCAN_API_BASE_NILE = scan.url;
  process.env.RPC_URL_ARBSEPOLIA = 'http://127.0.0.1:9'; // EVM 组不取数、不点查(点查一律注入);万一被打到也只是本机死端口

  const { networkConfig } = await import('../src/lib/networks');
  const { runChainEvidenceForTenantNetwork } = await import('../src/lib/chainEvidence');
  const { dayWindowBounds, FULLY_SYNCED_BUFFER_MS, dimensionOf } = await import('../src/lib/chainEvidenceSpec');
  const { tenantDayStr } = await import('../src/lib/reconEvidenceSpec');
  const { recordRun, recordObservation } = await import('../src/lib/reconEvidence');
  const { runD01ForTenantNetwork, runD02ForTenantNetwork, runD03ReverseForTenantNetwork, runCryptoReconSweep } = await import('../src/lib/cryptoRecon');
  const { selfHealOpenExceptions } = await import('../src/lib/reconExceptionEscalate');
  const { creditCryptoTransfer } = await import('../src/lib/deposits');
  const { requestWithdrawal, approveWithdrawal, claimQueuedPayouts, markPayoutSent, confirmPayout } = await import('../src/lib/withdrawals');
  const { getOrCreateAccount, postJournal } = await import('../src/lib/ledger');
  const { payoutBaseUnits } = await import('../src/lib/fundsMath');
  const { setTronScanApiKey } = await import('../src/lib/custody');

  // ── L-209:import 全部完成之后摘平台第三方 key、装出站拦截 ──
  const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY'] as const;
  const savedKeys: Record<string, string | undefined> = {};
  for (const k of KEY_ENVS) { savedKeys[k] = process.env[k]; delete process.env[k]; }
  const savedGap = process.env.TRONSCAN_MIN_GAP_MS;
  process.env.TRONSCAN_MIN_GAP_MS = '50'; // 限速下限(`chainEvidenceRateConfig` 每次现读)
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
    if (savedGap !== undefined) process.env.TRONSCAN_MIN_GAP_MS = savedGap; else delete process.env.TRONSCAN_MIN_GAP_MS;
  });

  const nile = networkConfig(NILE);
  check('前置:NILE 同源走本地 TronGrid 桩(链前缀 /nile)', nile.rpcUrl === `${grid.url}/nile`, nile.rpcUrl);
  check('前置:NILE 有出款代币(USDT)', !!nile.payoutToken && nile.tokens.some((t) => t.contract === nile.payoutToken!.contract));
  check('前置:平台第三方 key 已摘掉', KEY_ENVS.every((k) => process.env[k] === undefined));
  if (failed) { process.exitCode = 1; return; }
  const TOKEN = nile.payoutToken!;
  const ARB_TOKEN = networkConfig(ARB).tokens[0];
  const u = (n: number) => BigInt(Math.round(n * 1_000_000)) * 10n ** BigInt(TOKEN.decimals) / 1_000_000n; // n 个代币的最小单位

  // ── 窗口:今天(UTC,夹具租户时区 0)—— 订单由真实入口建,createdAt 是此刻,要落在 D01 的候选窗口里 ──
  const W = tenantDayStr(new Date(), 0);
  const { start, end } = dayWindowBounds(W, 0);
  headMs = end.getTime() + FULLY_SYNCED_BUFFER_MS + 60_000;
  let tsSeq = 0;
  const nextTs = () => start.getTime() + 60_000 * (++tsSeq);
  /** 一笔链上转账(同一笔交易的多条转账共用 txid 与时间戳)。 */
  const addRow = (p: { txid: string; from: string; to: string; value: bigint; ts?: number }) => {
    const r: ChainRow = { chain: 'nile', txid: p.txid, from: p.from, to: p.to, contract: TOKEN.contract, symbol: TOKEN.symbol, decimals: TOKEN.decimals, value: p.value, ts: p.ts ?? nextTs() };
    chainRows.push(r);
    return r;
  };

  const stamp = Date.now().toString(36);
  const all: string[] = [];
  const mkTenant = async (tag: string, custody: Prisma.InputJsonObject) => {
    const t = await prisma.tenant.create({
      data: { slug: `e2e-t8h1-${tag}-${stamp}`, name: `T8h-1 TRON 对单 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 0, custody } },
    });
    trackTenant(t.id);
    all.push(t.id);
    return t;
  };
  const reload = (id: string) => prisma.tenant.findUniqueOrThrow({ where: { id } });
  const tronCustody = (treasury: string[]) => ({ enabled: [NILE], tron: { verified: true }, treasury: { tron: treasury } });
  const mkUser = (tenantId: string, tag: string) => prisma.user.create({ data: { tenantId, username: `t8h1-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const addAddr = (tenantId: string, userId: string, family: 'TRON' | 'EVM', address: string, idx: number) =>
    prisma.depositAddress.create({ data: { tenantId, userId, family, address, derivationIndex: idx, watchUntil: null } });
  async function credit(network: typeof NILE | typeof ARB, toAddress: string, txHash: string, logIndex: number, baseUnits: bigint, label: string) {
    const r = await creditCryptoTransfer({
      network, token: network === NILE ? TOKEN : ARB_TOKEN, txHash, logIndex, toAddress, baseUnits, confirmations: networkConfig(network).confirmations,
    });
    check(`前置:${label} 已入账`, r.status === 'credited', j(r));
    return prisma.depositOrder.findFirstOrThrow({ where: { txHash, logIndex, address: toAddress } });
  }
  const exceptionsOf = (tenantId: string) => prisma.reconException.findMany({
    where: { tenantId }, select: { id: true, kind: true, dimension: true, chainRef: true, status: true, severity: true, orderId: true, withdrawalId: true, diffMinor: true, oursSnapshot: true, theirsSnapshot: true },
  });
  const valueOf = (e: { theirsSnapshot: unknown }) => String(((e.theirsSnapshot ?? {}) as Record<string, unknown>).valueBaseUnits ?? '');
  /** D01 把「退化键多命中」等说明写在我方快照里(`oursSnapshot.detail`),D02 写在对方快照里 —— 两处都看。 */
  const detailOf = (e: { oursSnapshot?: unknown; theirsSnapshot: unknown }) => String(((e.oursSnapshot ?? {}) as Record<string, unknown>).detail ?? ((e.theirsSnapshot ?? {}) as Record<string, unknown>).detail ?? '');
  const pointQueryCalls: string[] = [];
  const pointQuery = async (a: { txHash: string; logIndex: number | null }) => { pointQueryCalls.push(`${a.txHash}:${a.logIndex}`); return { lookupFailed: true as const }; };
  const alerts: unknown[] = [];
  const opsAlertFn = async (a: unknown) => { alerts.push(a); };
  const brief = (xs: { kind: string; chainRef: string | null; status: string; oursSnapshot?: unknown; theirsSnapshot: unknown }[]) => xs.map((e) => ({ kind: e.kind, chainRef: e.chainRef?.slice(0, 10), status: e.status, value: valueOf(e), detail: detailOf(e) || undefined }));

  // ════════════════════════════════════════════════════════════════════════
  // 〇 测量工具:桩按真实入参返回;响应没有 event_index 这个键
  // ════════════════════════════════════════════════════════════════════════
  {
    const A = tronAddr();
    const probe = addRow({ txid: tronTx(), from: tronAddr(), to: A, value: u(1) });
    const qs = (contract: string) => `contract_address=${contract}&min_timestamp=${start.getTime()}&max_timestamp=${end.getTime()}`;
    const get = async (url: string) => { const r = await origFetch(url); return { status: r.status, data: r.ok ? ((await r.json()) as { data?: Record<string, unknown>[] }).data ?? [] : [] }; };
    const right = await get(`${grid.url}/nile/v1/accounts/${A}/transactions/trc20?${qs(TOKEN.contract)}`);
    const wrongAddr = await get(`${grid.url}/nile/v1/accounts/${tronAddr()}/transactions/trc20?${qs(TOKEN.contract)}`);
    const wrongContract = await get(`${grid.url}/nile/v1/accounts/${A}/transactions/trc20?${qs(tronAddr())}`);
    const wrongChain = await get(`${grid.url}/tron/v1/accounts/${A}/transactions/trc20?${qs(TOKEN.contract)}`);
    check('〇 TronGrid 桩:对的地址 + 对的合约 + 对的链 → 查到 1 笔', right.data.length === 1 && right.data[0].transaction_id === probe.txid, j(right));
    check('〇 TronGrid 桩:错地址 → 查不到', wrongAddr.data.length === 0, j(wrongAddr));
    check('〇 TronGrid 桩:错合约 → 查不到', wrongContract.data.length === 0, j(wrongContract));
    check('〇 TronGrid 桩:错链(主网前缀)→ 查不到', wrongChain.data.length === 0, j(wrongChain));
    check('〇 TronGrid 桩响应里没有 event_index 这个键(真实形状)', right.data.every((row) => !('event_index' in row)), j(right.data));
    chainRows.length = 0;
    tsSeq = 0;
  }

  // ════════════════════════════════════════════════════════════════════════
  // 夹具 A(①②④ + ⑩ 的本租户):五个充值地址都先有已入账订单(= 取数必扫集),一个国库
  // ════════════════════════════════════════════════════════════════════════
  const TREAS_A = tronAddr();
  const tA = await mkTenant('a', tronCustody([TREAS_A]));
  // 充值地址按 租户 × 玩家 × 链族 唯一 —— 五个地址各挂一名玩家;第一名兼做出款玩家。
  const DEP_A = [tronAddr(), tronAddr(), tronAddr(), tronAddr(), tronAddr()];
  const usersA = [];
  for (let i = 0; i < DEP_A.length; i++) {
    const p = await mkUser(tA.id, `pa${i}`);
    usersA.push(p);
    await addAddr(tA.id, p.id, 'TRON', DEP_A[i], i);
  }
  const pA = usersA[0];
  // B(⑩ 隔离):同一批交易里也收了钱的另一个租户
  const TREAS_B = tronAddr();
  const tB = await mkTenant('b', tronCustody([TREAS_B]));
  const pB = await mkUser(tB.id, 'pb');
  const DEP_B = tronAddr();
  await addAddr(tB.id, pB.id, 'TRON', DEP_B, 0);

  // ① 已入账充值:订单序号 0(扫链惯例),观测无序号
  const tx1 = tronTx();
  addRow({ txid: tx1, from: tronAddr(), to: DEP_A[0], value: u(5) });
  const order1 = await credit(NILE, DEP_A[0], tx1, 0, u(5), '① A 充值 5');
  // ⑩ 同一笔交易也打给了 B 的充值地址(批量转账)——B 有自己的订单。
  //    序号记 1:入账幂等键 (渠道, 哈希:序号) 是全局唯一的,记 0 会撞上 A 那张(那正是 T8i 摸底的疑点,不在本卡)。
  const txIso = tx1;
  const isoRowTs = chainRows.find((r) => r.txid === tx1)!.ts;
  addRow({ txid: txIso, from: tronAddr(), to: DEP_B, value: u(2), ts: isoRowTs });
  await credit(NILE, DEP_B, txIso, 1, u(2), '⑩ B 同一笔交易里的充值 2');
  // ④a 观测没有我方单(A 的地址);同一笔交易 B 的地址那条 B 有订单 —— A 不许借 B 的单。
  const tx4a = tronTx();
  const ts4a = nextTs();
  addRow({ txid: tx4a, from: tronAddr(), to: DEP_A[0], value: u(3), ts: ts4a });
  addRow({ txid: tx4a, from: tronAddr(), to: DEP_B, value: u(3), ts: ts4a });
  await credit(NILE, DEP_B, tx4a, 0, u(3), '⑩ B 在 tx4a 里的充值 3');
  // ④b 同一交易同一地址两张我方单(人工补记按序号 0 / 1 各记了一张)
  const tx4b = tronTx();
  const ts4b = nextTs();
  addRow({ txid: tx4b, from: tronAddr(), to: DEP_A[1], value: u(2), ts: ts4b });
  addRow({ txid: tx4b, from: tronAddr(), to: DEP_A[1], value: u(4), ts: ts4b });
  await credit(NILE, DEP_A[1], tx4b, 0, u(2), '④b A 充值 2(序号 0)');
  await credit(NILE, DEP_A[1], tx4b, 1, u(4), '④b A 充值 4(序号 1)');
  // ④c 金额不符:链上 6、我方记 6.5
  const tx4c = tronTx();
  addRow({ txid: tx4c, from: tronAddr(), to: DEP_A[2], value: u(6) });
  const order4c = await credit(NILE, DEP_A[2], tx4c, 0, u(6.5), '④c A 充值(我方记 6.5)');
  // ④d(指挥官补充)同一交易、同一地址、同一合约两笔转账 8 与 9,我方只有 8 那一张(序号 0;第二笔被吞 = T8i 疑点的形态)
  const tx4d = tronTx();
  const ts4d = nextTs();
  addRow({ txid: tx4d, from: tronAddr(), to: DEP_A[3], value: u(8), ts: ts4d });
  addRow({ txid: tx4d, from: tronAddr(), to: DEP_A[3], value: u(9), ts: ts4d });
  const order4d = await credit(NILE, DEP_A[3], tx4d, 0, u(8), '④d A 充值 8(同一笔交易的 9 没有单)');
  // ④e 同一交易打到本租户两个充值地址:DEP_A[4] 有单(1.5),DEP_A[0] 那笔(1)没有单
  const tx4e = tronTx();
  const ts4e = nextTs();
  addRow({ txid: tx4e, from: tronAddr(), to: DEP_A[4], value: u(1.5), ts: ts4e });
  addRow({ txid: tx4e, from: tronAddr(), to: DEP_A[0], value: u(1), ts: ts4e });
  await credit(NILE, DEP_A[4], tx4e, 0, u(1.5), '④e A 充值 1.5(另一个地址)');

  // ② 已确认出款 · ②b 同一笔出款交易捎带一笔转给未登记地址 · ②c 仍 SENT 的出款
  await prisma.$transaction(async (tx) => {
    const userAcc = await getOrCreateAccount(tx, { tenantId: tA.id, type: 'USER', currency: 'USD', userId: pA.id });
    const extAcc = await getOrCreateAccount(tx, { tenantId: tA.id, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-crypto-recon-tron-match 测试夹具:每次跑都是新租户,给稳定键无意义',
      tenantId: tA.id, type: 'DEPOSIT', metadata: { reason: 'e2e-t8h1-fund' },
      postings: [{ account: extAcc, amount: -50_000n }, { account: userAcc, amount: 50_000n }],
    });
  });
  const AMOUNT = 3_000n; const FEE = 100n; const NET = AMOUNT - FEE;
  const NET_BASE = payoutBaseUnits(NET, TOKEN.decimals);
  async function mkWithdrawal(txid: string, payee: string, confirm: boolean): Promise<string> {
    const row = await requestWithdrawal({
      tenantId: tA.id, userId: pA.id, usdAmount: AMOUNT, feeCents: FEE, netCents: NET,
      payoutCurrency: TOKEN.symbol, payoutAmount: '29', rate: 1, network: NILE, toAddress: payee,
      payoutTokenContract: TOKEN.contract, payoutTokenDecimals: TOKEN.decimals,
    });
    await approveWithdrawal({ transactionId: row.id, tenantId: tA.id, actorLabel: 'e2e', isPlatform: false });
    await claimQueuedPayouts(tA.id, 50);
    await markPayoutSent({ transactionId: row.id, tenantId: tA.id, isPlatform: false, txHash: txid, actorLabel: 'e2e' });
    if (confirm) {
      const conf = await confirmPayout(row.id, `${NILE}:${txid}:0`); // tronRead.ts:197 —— 日志数组下标,单笔转账即 0
      check(`前置:提现 ${row.id.slice(0, 8)} 已确认(payoutLogRef 序号 0)`, conf === 'ok', String(conf));
    }
    return row.id;
  }
  const PAYEE = tronAddr(); const PAYEE_B = tronAddr(); const PAYEE_C = tronAddr(); const UNREG = tronAddr();
  const txW = tronTx();
  addRow({ txid: txW, from: TREAS_A, to: PAYEE, value: NET_BASE });
  const wd2 = await mkWithdrawal(txW, PAYEE, true);
  const txW2 = tronTx();
  const tsW2 = nextTs();
  addRow({ txid: txW2, from: TREAS_A, to: PAYEE_B, value: NET_BASE, ts: tsW2 });
  addRow({ txid: txW2, from: TREAS_A, to: UNREG, value: u(1), ts: tsW2 }); // 捎带:转给未登记地址
  const wd2b = await mkWithdrawal(txW2, PAYEE_B, true);
  const txW3 = tronTx();
  addRow({ txid: txW3, from: TREAS_A, to: PAYEE_C, value: NET_BASE });
  const wd2c = await mkWithdrawal(txW3, PAYEE_C, false);

  // ════════════════════════════════════════════════════════════════════════
  // 夹具 C(③ 存量误报):充值地址还没入过账 —— 放在今天轮到的派生序号上(T7c 轮转),观测先到、订单后到
  // ════════════════════════════════════════════════════════════════════════
  const TREAS_C = tronAddr();
  const tC = await mkTenant('c', tronCustody([TREAS_C]));
  const pC = await mkUser(tC.id, 'pc');
  const DUE_GROUP = ((Math.floor(end.getTime() / 86_400_000) % 7) + 7) % 7;
  for (let i = 0; i < DUE_GROUP; i++) await addAddr(tC.id, `${stamp}-c-filler-${i}`, 'TRON', tronAddr(), i);
  const DEP_C = tronAddr();
  await addAddr(tC.id, pC.id, 'TRON', DEP_C, DUE_GROUP);
  const tx3 = tronTx();
  addRow({ txid: tx3, from: tronAddr(), to: DEP_C, value: u(4) });

  // ════════════════════════════════════════════════════════════════════════
  // 夹具 E(⑤ EVM 回归):观测带序号,直接写观测 + 取数层结论行
  // ════════════════════════════════════════════════════════════════════════
  const tE = await mkTenant('e', { enabled: [ARB], evm: { verified: true } });
  const pE = await mkUser(tE.id, 'pe');
  const DEP_E = evmAddr();
  await addAddr(tE.id, pE.id, 'EVM', DEP_E, 0);
  const tx5a = evmTx(); const tx5b = evmTx();
  await credit(ARB, DEP_E, tx5a, 3, 7_000_000n, '⑤a E 充值(序号 3)');
  await credit(ARB, DEP_E, tx5b, 4, 9_000_000n, '⑤b E 充值(我方序号 4)');
  const evmRaw = (txHash: string, logIndex: number, value: bigint) => ({ transactionHash: txHash, logIndex, from: evmAddr(), to: DEP_E, value: value.toString(), token: ARB_TOKEN.symbol });
  await recordObservation({ tenantId: tE.id, dimension: dimensionOf(ARB), windowDate: W, sourceKind: 'SAME_SOURCE', factKey: `${tx5a}:3`, raw: evmRaw(tx5a, 3, 7_000_000n) });
  await recordObservation({ tenantId: tE.id, dimension: dimensionOf(ARB), windowDate: W, sourceKind: 'SAME_SOURCE', factKey: `${tx5b}:5`, raw: evmRaw(tx5b, 5, 9_000_000n) });
  await recordRun({
    tenantId: tE.id, dimension: dimensionOf(ARB), windowDate: W, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount: 2, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: new Date(), finishedAt: new Date(),
  });

  // ════════════════════════════════════════════════════════════════════════
  // 夹具 S(⑥′ 定时任务摘要):第三方模式 —— 只有第三方会把清单外代币写进观测(同源按登记合约取)
  // ════════════════════════════════════════════════════════════════════════
  const TREAS_S = tronAddr();
  const tS = await mkTenant('s', tronCustody([TREAS_S]));
  for (let i = 0; i < DUE_GROUP; i++) await addAddr(tS.id, `${stamp}-s-filler-${i}`, 'TRON', tronAddr(), i);
  const DEP_S = tronAddr();
  await addAddr(tS.id, `${stamp}-s-dep`, 'TRON', DEP_S, DUE_GROUP);
  const OFF = tronAddr(); // 清单外合约
  const scanRow = (a: { tx: string; from: string; to: string; contract: string; symbol: string; value: bigint }): ScanRow => ({
    transaction_id: a.tx, from_address: a.from, to_address: a.to, contract_address: a.contract,
    quant: a.value.toString(), block_ts: nextTs(), event_type: 'Transfer', contractRet: 'SUCCESS',
    tokenInfo: { tokenAbbr: a.symbol, tokenName: `${a.symbol} token`, tokenDecimal: 6 },
  });
  const txSTreas = tronTx(); const txSDep = tronTx();
  scanRows.push(scanRow({ tx: txSTreas, from: TREAS_S, to: UNREG, contract: OFF, symbol: 'JUNK', value: 5_000_000n }));
  scanRows.push(scanRow({ tx: txSDep, from: DEP_S, to: UNREG, contract: OFF, symbol: 'JUNK', value: 6_000_000n }));
  const sKey = `t8h1-scan-${tS.id.slice(-6)}`;
  await setTronScanApiKey(tS.id, sKey);

  // ════════════════════════════════════════════════════════════════════════
  // 真实取数 → 观测(A / B / C 同源,S 第三方)
  // ════════════════════════════════════════════════════════════════════════
  for (const t of [tA, tB, tC, tS]) {
    const ev = await runChainEvidenceForTenantNetwork(await reload(t.id), NILE, W, { trigger: 'MANUAL' });
    check(`前置:${t.slug} 取数取全了`, ev.status === 'complete' && ev.scanned >= 1, j({ status: ev.status, scanned: ev.scanned, reason: (ev as { reason?: string }).reason }));
  }
  const obsA = await prisma.reconObservation.findMany({ where: { tenantId: tA.id, dimension: dimensionOf(NILE), windowDate: W } });
  check('前置:A 的观测按真实形状入库(没有 event_index 键),事实键是「交易号:币:付:收:额」复合键',
    obsA.length > 0 && obsA.every((o) => !('event_index' in (o.raw as Record<string, unknown>)) && o.factKey.split(':').length === 5), j(obsA.map((o) => o.factKey.slice(0, 12))));
  const aTxs = new Set(obsA.map((o) => (o.raw as { transaction_id: string }).transaction_id));
  check('前置:A 的观测覆盖了全部夹具交易', [tx1, tx4a, tx4b, tx4c, tx4d, tx4e, txW, txW2, txW3].every((t) => aTxs.has(t)), j([...aTxs].map((t) => t.slice(0, 8))));
  const obsB = await prisma.reconObservation.findMany({ where: { tenantId: tB.id, dimension: dimensionOf(NILE), windowDate: W } });
  check('前置:B 只观测到自己地址上的两笔(隔离的前提)', obsB.length === 2 && obsB.every((o) => (o.raw as { to: string }).to === DEP_B), j(obsB.map((o) => o.factKey.slice(0, 12))));

  const moneyBefore = await moneySnapshot(all);

  // ════════════════════════════════════════════════════════════════════════
  // D01 / D02 / D03 · A、B、E
  // ════════════════════════════════════════════════════════════════════════
  const rA1 = await runD01ForTenantNetwork(await reload(tA.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  const rA2 = await runD02ForTenantNetwork(await reload(tA.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  const rA3 = await runD03ReverseForTenantNetwork(await reload(tA.id), NILE, W, { trigger: 'MANUAL', opsAlertFn });
  const rB1 = await runD01ForTenantNetwork(await reload(tB.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  const rE1 = await runD01ForTenantNetwork(await reload(tE.id), ARB, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  console.log('A D01:', j(rA1)); console.log('A D02:', j(rA2)); console.log('A D03:', j(rA3)); console.log('B D01:', j(rB1)); console.log('E D01:', j(rE1));
  const exA = await exceptionsOf(tA.id);
  console.log('A 的差错单:', j(brief(exA)));
  const exOf = (tx: string) => exA.filter((e) => e.chainRef === tx);

  // ── ① ──
  check('① TRON 已入账充值(我方序号 0、观测无序号)→ 不建 ours_missing', !exOf(tx1).some((e) => e.kind === 'ours_missing'), j(brief(exOf(tx1))));
  check('① 这笔在 D01 一张单都没有(一致)', exOf(tx1).length === 0, j(brief(exOf(tx1))));
  check('① D20 账本闭合也一致(没有 ledger_link_missing)', !exA.some((e) => e.kind === 'ledger_link_missing' && e.orderId === order1.id));
  check('① 已配上的订单没有被按哈希点查(点查只给「我方有、链上没配上」的单)', !pointQueryCalls.some((c) => c.startsWith(`${tx1}:`)), j(pointQueryCalls));

  // ── ② ──
  check('② TRON 已确认出款 → D02 配对成功,不建 unregistered_outflow', !exOf(txW).some((e) => e.kind === 'unregistered_outflow'), j(brief(exOf(txW))));
  check('② 这笔出款一张单都没有(不建 theirs_missing / 字段不符 / 金额不符)', !exA.some((e) => e.withdrawalId === wd2) && exOf(txW).length === 0, j(brief(exOf(txW))));
  check('② 配上的出款没有被点查', !pointQueryCalls.some((c) => c.startsWith(`${txW}:`)), j(pointQueryCalls));
  const ex2b = exOf(txW2);
  check('②b 同一笔出款交易捎带转给未登记地址 → 仍建 unregistered_outflow(严重)',
    ex2b.filter((e) => e.kind === 'unregistered_outflow' && e.severity === 'CRITICAL').length === 1 && valueOf(ex2b.find((e) => e.kind === 'unregistered_outflow')!) === u(1).toString(), j(brief(ex2b)));
  check('②b 那笔真出款照常配上(不建字段不符 / 金额不符,不点查)',
    !ex2b.some((e) => e.kind === 'field_diff' || e.kind === 'amount_diff') && !exA.some((e) => e.withdrawalId === wd2b) && !pointQueryCalls.some((c) => c.startsWith(`${txW2}:`)), j(brief(ex2b)));
  check('②c 仍 SENT 的 TRON 出款 → 照常配上(回归)', !exA.some((e) => e.withdrawalId === wd2c) && exOf(txW3).length === 0, j(brief(exOf(txW3))));
  check('② D02 这一轮不熔断、没有核不了', rA2.status === 'complete' && rA2.tally.unresolvableCount === 0, j(rA2));

  // ── ④ ──
  const om4a = exOf(tx4a).filter((e) => e.kind === 'ours_missing');
  check('④a TRON 观测没有我方单 → 仍判 ours_missing(严重)', om4a.length === 1 && om4a[0].severity === 'CRITICAL' && valueOf(om4a[0]) === u(3).toString(), j(brief(exOf(tx4a))));
  const ex4b = exOf(tx4b);
  check('④b 同一交易同一地址两张我方单 → 「退化键多命中」(不落 ours_missing)',
    ex4b.length >= 1 && ex4b.every((e) => e.kind === 'field_diff' && detailOf(e) === '退化键多命中'), j(brief(ex4b)));
  const ex4c = exOf(tx4c);
  check('④c 金额不符 → amount_diff(按金额差异口径,diffMinor = 我方 − 链上 = +0.5)',
    ex4c.length === 1 && ex4c[0].kind === 'amount_diff' && ex4c[0].orderId === order4c.id && ex4c[0].diffMinor === u(0.5), j(brief(ex4c)));
  const ex4d = exOf(tx4d);
  check('④d 同一交易同一地址同一合约两笔、我方一张单 → 只一笔判 ours_missing,且是没有单的那笔(9)',
    ex4d.filter((e) => e.kind === 'ours_missing').length === 1 && valueOf(ex4d.find((e) => e.kind === 'ours_missing')!) === u(9).toString(), j(brief(ex4d)));
  check('④d 一张我方单只配一次:没有第二笔被配到这张单上(不建 amount_diff / 退化键多命中)',
    !ex4d.some((e) => e.kind === 'amount_diff' || e.kind === 'field_diff') && !exA.some((e) => e.orderId === order4d.id), j(brief(ex4d)));
  const ex4e = exOf(tx4e);
  check('④e 同一交易打到本租户两个地址、只有一个地址有单 → 没单的那个地址仍 ours_missing,有单的一致',
    ex4e.length === 1 && ex4e[0].kind === 'ours_missing' && valueOf(ex4e[0]) === u(1).toString(), j(brief(ex4e)));
  check('④ A 的 D01 这一轮不熔断', rA1.status === 'complete', j(rA1));

  // ── ⑤ EVM ──
  const exE = await exceptionsOf(tE.id);
  check('⑤a EVM 序号对上 → 一致,不建单', !exE.some((e) => e.chainRef === tx5a), j(brief(exE)));
  check('⑤b EVM 观测序号 5、我方单序号 4(同交易同地址同合约)→ 仍 ours_missing(带序号时不走新键,行为不变)',
    exE.filter((e) => e.chainRef === tx5b && e.kind === 'ours_missing').length === 1, j(brief(exE)));

  // ── ⑩ 隔离(判定)──
  const exB = await exceptionsOf(tB.id);
  check('⑩ B 按自己的观测与订单判:一致 2、零张单', exB.length === 0 && rB1.tally.consistentCount >= 2 && rB1.tally.mismatchCount === 0, j({ rB1, exB: brief(exB) }));
  check('⑩ A 没借 B 的订单:tx4a 在 A 仍是 ours_missing;与 B 同一笔交易的 ① 在 A 也没有任何单', om4a.length === 1 && exOf(txIso).length === 0, j(brief([...exOf(tx4a), ...exOf(txIso)])));

  // ════════════════════════════════════════════════════════════════════════
  // 自愈回查(A):误报以外的 ours_missing 一张都不许被关
  // ════════════════════════════════════════════════════════════════════════
  const healA = await selfHealOpenExceptions({ now: new Date(), tenantId: tA.id, pointQuery });
  console.log('A 自愈:', j(healA));
  const exAAfterHeal = await exceptionsOf(tA.id);
  const openOm = (tx: string) => exAAfterHeal.filter((e) => e.chainRef === tx && e.kind === 'ours_missing' && e.status === 'OPEN');
  check('④a / ⑩ A 的 tx4a ours_missing 自愈后仍 OPEN(B 在同一交易有单,不许跨租户借)', openOm(tx4a).length === 1, j(brief(exAAfterHeal.filter((e) => e.chainRef === tx4a))));
  check('④d 没有单的那笔(9)自愈后仍 OPEN(不许拿 8 那张单把它关掉)', openOm(tx4d).length === 1, j(brief(exAAfterHeal.filter((e) => e.chainRef === tx4d))));
  check('④e 没有单的那个地址那笔自愈后仍 OPEN(不许借另一个地址的单)', openOm(tx4e).length === 1, j(brief(exAAfterHeal.filter((e) => e.chainRef === tx4e))));
  check('自愈:A 这一轮一张都没关', healA.healed === 0, j(healA));

  const moneyAfterJudge = await moneySnapshot(all);
  check('⑩ 判定与自愈不动钱:分录数、余额、订单与提现状态前后一致', moneyAfterJudge === moneyBefore);

  // ════════════════════════════════════════════════════════════════════════
  // ③ 存量误报:C 的观测先到 → ours_missing;订单后到 → 自愈关单;再跑 D01 判一致
  // ════════════════════════════════════════════════════════════════════════
  const rC1 = await runD01ForTenantNetwork(await reload(tC.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  const omC = (await exceptionsOf(tC.id)).filter((e) => e.chainRef === tx3 && e.kind === 'ours_missing');
  check('③ 前置 / ④a:订单还没出现 → D01 判 ours_missing(观测无序号)', omC.length === 1 && omC[0].status === 'OPEN' && ((omC[0].theirsSnapshot ?? {}) as { logIndex?: unknown }).logIndex === null, j({ rC1, omC: brief(omC) }));
  const orderC = await credit(NILE, DEP_C, tx3, 0, u(4), '③ C 后到的入账(扫链序号 0)');
  const moneyBeforeHealC = await moneySnapshot(all);
  const healC = await selfHealOpenExceptions({ now: new Date(), tenantId: tC.id, pointQuery });
  console.log('C 自愈:', j(healC));
  const omCAfter = await prisma.reconException.findUnique({ where: { id: omC[0]?.id ?? '' } });
  check('③ 存量 TRON ours_missing 误报单 → 自愈回查找到订单(序号 0)、自动关单', omCAfter?.status === 'AUTO_CLEARED' && healC.healed === 1, j({ status: omCAfter?.status, healC }));
  const rC2 = await runD01ForTenantNetwork(await reload(tC.id), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  const exC2 = await exceptionsOf(tC.id);
  check('③ 订单到了再跑 D01 → 这笔判一致,不再出现 ours_missing', rC2.tally.consistentCount >= 1 && rC2.builtExceptions === 0
    && exC2.filter((e) => e.kind === 'ours_missing' && e.status === 'OPEN').length === 0 && !exC2.some((e) => e.orderId === orderC.id && e.status === 'OPEN'), j({ rC2, exC2: brief(exC2) }));
  check('③ 自愈与复判不动钱', (await moneySnapshot(all)) === moneyBeforeHealC);

  // ════════════════════════════════════════════════════════════════════════
  // ⑥′ 定时任务摘要:S 的国库 / 充值地址转出清单外代币
  // ════════════════════════════════════════════════════════════════════════
  const obsS = await prisma.reconObservation.count({ where: { tenantId: tS.id, dimension: dimensionOf(NILE), windowDate: W } });
  check('前置:S 第三方取数写进 2 笔清单外转出观测', obsS === 2, String(obsS));
  const sweepNow = new Date(end.getTime() + 2 * 3_600_000); // 明天 02:00(UTC)→ 定时轮的窗口 = 今天;今天的 T+1 复核还没到期
  const summary = await runCryptoReconSweep(sweepNow, { onlyTenantIds: [tS.id] }) as unknown as {
    outsideTokenIgnored?: number; entries: { tenantId: string; network: string; windowDate: string; status: string; dimension?: string; outsideTokenIgnored?: number }[];
  };
  const sEntries = summary.entries.filter((e) => e.tenantId === tS.id && e.network === NILE && e.windowDate === W && !('trigger' in e));
  console.log('S 定时轮条目:', j(sEntries));
  const exS = await exceptionsOf(tS.id);
  check('⑥′ S 转出清单外代币 → 一张单都不建(D02 国库 / D03 充值地址都不建 unregistered_outflow)', exS.length === 0, j(brief(exS)));
  check('⑥′ 定时任务摘要:本窗口有两个定时轮条目各带忽略笔数 1(D02 国库转出 · D03 充值地址转出)',
    sEntries.filter((e) => e.outsideTokenIgnored === 1 && e.status === 'complete').length === 2, j(sEntries));
  check('⑥′ 定时任务摘要:顶层合计忽略笔数 2', summary.outsideTokenIgnored === 2, j({ outsideTokenIgnored: summary.outsideTokenIgnored }));
  check('⑥′ 第三方请求只带 S 自己配的 key(按哈希前 8 位比)', scanLog.length > 0 && scanLog.every((l) => l.keyHash8 === sha8(sKey)), j({ n: scanLog.length }));

  // ════════════════════════════════════════════════════════════════════════
  // 收尾
  // ════════════════════════════════════════════════════════════════════════
  check('全程没有熔断告警', alerts.length === 0, j(alerts));
  check('L-209 整个进程非本地请求 0 次', externalCalls.length === 0, j(externalCalls));
  console.log('\n收尾:删除夹具数据并回查残留');
  await purgeTenants(all);
  const leftovers = (await countTenantRows(all)).filter((r) => r.count > 0);
  check('收尾 租户作用域各表零残留', leftovers.length === 0, j(leftovers));
  check('收尾 夹具租户本身已删', (await prisma.tenant.count({ where: { id: { in: all } } })) === 0);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T8h-1 TRON 对单修复 E2E');
