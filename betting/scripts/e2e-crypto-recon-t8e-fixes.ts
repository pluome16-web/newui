// 加密勾对三处缺陷修复 · 服务层 E2E(betting_test 专用)。T8e,战役「对账优化」(D-541 · D-546)。
//
// ── 修的三件事 ────────────────────────────────────────────────────────────────
// (a) TRON 归集转入被判「不明来款」:D01 国库转入认领归集记录时把合约地址一律转小写,而 TRON 的
//     base58 区分大小写、归集记录存的是原样 → 永远查不到。改成与 D03 同一份 `anchorTokenContract`。
// (b) TRON 同源取数:预算在某地址中途用尽,那个地址仍计「已扫」→ 最后一个地址时整窗口误判「取全」;
//     来源健康逐地址覆盖写 → 前面地址的失败被最后一个成功盖掉。改成与 T8c 第三方一支同一写法。
// (c) 定时轮 D01 已有结论 / 取数层没结论时用 `continue` 跳出网络循环 → 同窗口 D02 / D03 被连带跳过。
//
// ── 载体 ──────────────────────────────────────────────────────────────────────
// 起一个本地 TronGrid 桩(127.0.0.1),**按真实入参返回**:`/v1/accounts/{地址}/transactions/trc20`
// 按 **地址(收或付)· 代币合约 · 时间窗 · 翻页指纹** 四个入参过滤(每页 200 行,指纹 = 下一页起点);
// 点名的地址回 HTTP 500;`/wallet/getnowblock` 给链头。返回行的 `token_info.address` 是登记表里的
// 原样合约地址(TronGrid 真实响应就是 base58 原样)—— (a) 的缺陷正是在这个字段上。
// 链登记表在模块加载时读 env,所以先起桩、再 `import()` 业务模块。
// EVM 那一步不起 JSON-RPC 桩:取数层结论与观测用 `recordRun` / `recordObservation` 直接写(与
// `e2e-crypto-recon-d02-d03.ts` 同一手法),观测形状照 `chainEvidenceEvm.evmTransferRawOf`。
// 同源场景显式摘掉主树 `.env` 里的第三方 / 节点 key(不打印,收尾还原)。
//
// ── 覆盖(任务卡 §2 第 2 条 ①–⑥)──────────────────────────────────────────────
//   ① 测量工具:TRON 国库收到一笔归集,归集记录同哈希、合约原样 → 0 张 unidentified_inflow、D01 计一致;
//      删掉归集记录 → 恰好 1 张。EVM(登记表合约大小写混写、归集记录存小写)同样两步。
//      另:归集记录同哈希但合约不同 → 仍 1 张(合约这一维是承重的)。
//   ② (b) 两个地址,第二个翻到一半预算用尽 → 已扫 1/2、窗口「核不了(覆盖 50%)」、健康 partial 点名预算用尽;
//      第一个地址失败、第二个成功 → 健康仍 partial、点名第一个;一轮只写一次健康(当天尝试 1 次);
//      对照组:两个地址都翻完 → 已扫 2/2、取全、健康 ok、当天尝试 1 次。
//   ③ (c) 同窗口 D01 已有定时轮结论、D02 / D03 没有 → 再跑一轮定时任务,D02 / D03 照常跑出结论;
//      D02 已有、D01 没有 → D01 照常跑、D02 幂等跳过(不多一行)。
//   ④ (c) 取数层没结论 → 三个维度都记 skipped_no_chain_run、零行;下一轮取数层有了 → 三个都跑。
//   ⑤ 跨租户:租户 Y 的归集记录(同哈希、同合约、同国库地址)不能认领租户 X 的转入;Y 零行。
//   ⑥ 不动钱:分录、余额、订单、归集记录前后不变(归集记录只少了 ① 里夹具自己删的那几行)。
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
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

const NILE = 'NILE' as const;
const EVM = 'ARBITRUM_SEPOLIA' as const;
const HOUR = 3_600_000;
const PAGE = 200;

// ── 合法格式的 TRON 地址(base58check,0x41 前缀 + 20 随机字节)──────────────────────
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
const mkTx = () => crypto.randomBytes(32).toString('hex');
const evmAddr = () => `0x${crypto.randomBytes(20).toString('hex')}`;
const mkEvmTx = () => `0x${crypto.randomBytes(32).toString('hex')}`;

// ── 桩状态 ────────────────────────────────────────────────────────────────────
interface ChainFact { txid: string; idx: number; from: string; to: string; value: bigint; ts: number }
const chain: ChainFact[] = [];
let headMs = 0;
let tokenForStub: { symbol: string; contract: string; decimals: number } = { symbol: '', contract: '', decimals: 0 };
const fail500 = new Set<string>();
/** 列表接口收到的 (地址, 指纹);② 用来证明预算用尽后没有再发请求。 */
const listLog: { addr: string; fp: string | null }[] = [];

function tronRow(f: ChainFact) {
  return {
    // T8h-1:真实 TronGrid 响应**没有 `event_index`**(`verify/t07a/实测记录.md`),桩照真实形状不带。
    transaction_id: f.txid, from: f.from, to: f.to, value: f.value.toString(), block_timestamp: f.ts,
    token_info: { symbol: tokenForStub.symbol, address: tokenForStub.contract, decimals: tokenForStub.decimals, name: tokenForStub.symbol },
    type: 'Transfer',
  };
}

function startTronGridStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        const m = (req.url ?? '').match(/^\/v1\/accounts\/([^/]+)\/transactions\/trc20\?(.*)$/);
        if (!m) { res.statusCode = 404; res.end('{}'); return; }
        const addr = decodeURIComponent(m[1]);
        const qs = new URLSearchParams(m[2]);
        const fp = qs.get('fingerprint');
        listLog.push({ addr, fp });
        if (fail500.has(addr)) { res.statusCode = 500; res.end('{"error":"stub: forced failure"}'); return; }
        const min = Number(qs.get('min_timestamp')); const max = Number(qs.get('max_timestamp'));
        const rows = chain.filter((f) => (f.from === addr || f.to === addr)
          && qs.get('contract_address') === tokenForStub.contract && f.ts >= min && f.ts <= max);
        const offset = fp ? Number(fp.replace(/^p/, '')) : 0;
        const page = rows.slice(offset, offset + PAGE);
        const next = offset + PAGE < rows.length ? { fingerprint: `p${offset + PAGE}` } : {};
        res.end(JSON.stringify({ data: page.map(tronRow), meta: next }));
        return;
      }
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if ((req.url ?? '').startsWith('/wallet/getnowblock')) {
          res.end(JSON.stringify({ block_header: { raw_data: { number: 1, timestamp: headMs } } }));
          return;
        }
        res.statusCode = 404; res.end('{}');
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

async function main() {
  const grid = await startTronGridStub();
  onCleanup('本地 TronGrid 桩', async () => grid.close());
  process.env.TRONGRID_URL_NILE = grid.url; // 必须在 import 业务模块之前(env 在模块加载时被读)

  const { networkConfig } = await import('../src/lib/networks');
  const { runChainEvidenceForTenantNetwork, tronFactKey } = await import('../src/lib/chainEvidence');
  const { runD01ForTenantNetwork, runD02ForTenantNetwork, runCryptoReconSweep } = await import('../src/lib/cryptoRecon');
  type PointQuery = import('../src/lib/cryptoRecon').PointQuery;
  const { dayWindowBounds, dimensionOf, sourceKeyOf } = await import('../src/lib/chainEvidenceSpec');
  const { tenantDayStr } = await import('../src/lib/reconEvidenceSpec');
  const { recordRun, recordObservation } = await import('../src/lib/reconEvidence');
  const { creditCryptoTransfer } = await import('../src/lib/deposits');
  const { anchorTokenContract } = await import('../src/lib/sweepVerifySpec');

  // 同源场景不许被主树 `.env` 里的真实第三方 key 改道。摘掉(不打印),收尾还原。
  const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY'] as const;
  const saved: Record<string, string | undefined> = {};
  for (const k of KEY_ENVS) { saved[k] = process.env[k]; delete process.env[k]; }
  onCleanup('还原平台第三方 / 节点 key(不打印)', async () => {
    for (const k of KEY_ENVS) { if (saved[k] !== undefined) process.env[k] = saved[k]; else delete process.env[k]; }
  });

  const cfg = networkConfig(NILE);
  const TOKEN = cfg.payoutToken!;
  tokenForStub = { symbol: TOKEN.symbol, contract: TOKEN.contract, decimals: TOKEN.decimals };
  const cfgEvm = networkConfig(EVM);
  const TOKEN_EVM = cfgEvm.tokens[0];
  check('前置:Nile 走本地桩', cfg.rpcUrl === grid.url, cfg.rpcUrl);
  check('前置:Nile 只登记一种代币(② 的请求计数按一地址一代币算)', cfg.tokens.length === 1, String(cfg.tokens.length));
  check('前置:TRON 合约地址含大写(转小写就是另一个字符串)', TOKEN.contract !== TOKEN.contract.toLowerCase(), TOKEN.contract);
  check('前置:EVM 登记表合约是大小写混写', TOKEN_EVM.contract !== TOKEN_EVM.contract.toLowerCase(), TOKEN_EVM.contract);
  check('前置:同源场景开跑前平台 TronScan key 已摘掉', process.env.TRONSCAN_API_KEY === undefined);
  if (failed) { process.exitCode = 1; return; }

  const CHAIN_DIM = dimensionOf(NILE);
  const CHAIN_DIM_EVM = dimensionOf(EVM);
  const SAME_KEY = sourceKeyOf(NILE);
  const stamp = Date.now().toString(36);
  const W = tenantDayStr(new Date(), 0);
  const { start, end } = dayWindowBounds(W, 0);
  const S = new Date(end.getTime() + HOUR + 1); // 定时轮此刻:W 终点 + 1 小时,`now - 24h` 落回 W
  const u = (n: number) => BigInt(n) * 10n ** BigInt(TOKEN.decimals);
  let tsSeq = 0;
  const addFact = (p: { from: string; to: string; value: bigint }): ChainFact => {
    const f: ChainFact = { txid: mkTx(), idx: 0, from: p.from, to: p.to, value: p.value, ts: start.getTime() + 10_000 * (++tsSeq) };
    chain.push(f);
    return f;
  };
  // T8h-1:桩不带 `event_index` 后,取数层的事实键是复合键「交易号:币:付:收:额」—— 直接调取数层同一个函数算,不手抄。
  const fkOf = (f: ChainFact) => tronFactKey({ transaction_id: f.txid, from: f.from, to: f.to, value: f.value.toString() }, TOKEN.symbol);
  const opsAlertFn = async () => undefined;
  const pointQueryLog: string[] = [];
  const pointQuery: PointQuery = async (a) => { pointQueryLog.push(a.txHash); return { lookupFailed: true }; };

  const allTenantIds: string[] = [];
  async function mkTenant(tag: string, custody: Record<string, unknown>) {
    const t = await prisma.tenant.create({
      data: { slug: `e2e-t8e-${tag}-${stamp}`, name: `T8e 勾对修复 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 0, custody } as object },
    });
    trackTenant(t.id);
    allTenantIds.push(t.id);
    return t;
  }
  const tronCustody = (treasury: string[]) => ({ enabled: [NILE], tron: { verified: true }, treasury: { tron: treasury } });
  const reload = (id: string) => prisma.tenant.findUniqueOrThrow({ where: { id } });
  const sweepRow = (tenantId: string, network: typeof NILE | typeof EVM, from: string, to: string, value: bigint, txHash: string, tokenContract: string) =>
    prisma.sweepRecord.create({ data: { tenantId, network, fromAddress: from, toAddress: to, baseUnits: value, usdCents: 500n, txHash, tokenContract } });
  const inflowTickets = (tenantId: string) => prisma.reconException.findMany({ where: { tenantId, kind: 'unidentified_inflow' } });
  const latest = (tenantId: string, dimension: string) => prisma.reconRun.findFirst({ where: { tenantId, dimension, windowDate: W }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });
  const four = (r: { consistentCount: number; mismatchCount: number; unresolvableCount: number; pendingCount: number; expectedCount: number | null; scannedCount: number | null } | null) =>
    r && [r.consistentCount, r.mismatchCount, r.unresolvableCount, r.pendingCount, r.expectedCount, r.scannedCount];
  const markChainRunOk = (tenantId: string, dimension: string) => recordRun({
    tenantId, dimension, windowDate: W, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, expectedCount: 1, scannedCount: 1,
    startedAt: S, finishedAt: S,
  });

  // ══ 夹具(全部先建好,⑥ 的基线在任何判定之前取)══════════════════════════════════
  // A:① TRON —— 一笔正常充值(给 ⑥ 真实的分录与订单)+ 一笔归集进国库,归集记录合约原样
  const DEP_A = tronAddr(); const TREAS_A = tronAddr();
  const tA = await mkTenant('a', tronCustody([TREAS_A]));
  const userA = await prisma.user.create({ data: { tenantId: tA.id, username: `t8e-a-${stamp}`, passwordHash: 'x'.repeat(60) } });
  await prisma.depositAddress.create({ data: { tenantId: tA.id, userId: userA.id, family: 'TRON', address: DEP_A, derivationIndex: 0 } });
  const fDepA = addFact({ from: tronAddr(), to: DEP_A, value: u(5) });
  const credA = await creditCryptoTransfer({ network: NILE, token: TOKEN, txHash: fDepA.txid, logIndex: fDepA.idx, toAddress: DEP_A, baseUnits: fDepA.value, confirmations: cfg.confirmations });
  check('前置:A 的充值已经真实入口入账', credA.status === 'credited', j(credA));
  const fSweepA = addFact({ from: DEP_A, to: TREAS_A, value: u(5) });
  const sweepA = await sweepRow(tA.id, NILE, DEP_A, TREAS_A, fSweepA.value, fSweepA.txid, anchorTokenContract(TOKEN.contract, 'TRON'));
  check('前置:A 的归集记录合约存的是原样(与登记表逐字相同,含大写)', sweepA.tokenContract === TOKEN.contract, sweepA.tokenContract);

  // A2:① 承重对照 —— 归集记录同哈希、同地址,但合约是另一个
  const DEP_A2 = tronAddr(); const TREAS_A2 = tronAddr();
  const tA2 = await mkTenant('a2', tronCustody([TREAS_A2]));
  const fSweepA2 = addFact({ from: DEP_A2, to: TREAS_A2, value: u(4) });
  await sweepRow(tA2.id, NILE, DEP_A2, TREAS_A2, fSweepA2.value, fSweepA2.txid, tronAddr());

  // E:① EVM —— 取数层结论与观测直接写;归集记录按生产写入口径存小写合约
  const TREAS_E = evmAddr(); const DEP_E = evmAddr();
  const tE = await mkTenant('e', { enabled: [EVM], evm: { verified: true }, treasury: { evm: [TREAS_E] } });
  const txE = mkEvmTx();
  const valueE = 7_000_000n;
  const sweepE = await sweepRow(tE.id, EVM, DEP_E, TREAS_E, valueE, txE, anchorTokenContract(TOKEN_EVM.contract, 'EVM'));
  check('前置:E 的归集记录合约存小写(与登记表大小写不同)', sweepE.tokenContract === TOKEN_EVM.contract.toLowerCase() && sweepE.tokenContract !== TOKEN_EVM.contract, sweepE.tokenContract);

  // B1 / B2 / B3:② 同源取数(只有两个国库地址,每轮请求可数)
  const TB1a = tronAddr(); const TB1b = tronAddr();
  const tB1 = await mkTenant('b1', tronCustody([TB1a, TB1b]));
  addFact({ from: tronAddr(), to: TB1a, value: u(1) });
  for (let i = 0; i < PAGE + 50; i++) addFact({ from: tronAddr(), to: TB1b, value: u(1) }); // 两页
  const TB2a = tronAddr(); const TB2b = tronAddr();
  const tB2 = await mkTenant('b2', tronCustody([TB2a, TB2b]));
  fail500.add(TB2a);
  addFact({ from: tronAddr(), to: TB2b, value: u(1) });
  const TB3a = tronAddr(); const TB3b = tronAddr();
  const tB3 = await mkTenant('b3', tronCustody([TB3a, TB3b]));
  addFact({ from: tronAddr(), to: TB3a, value: u(1) });
  addFact({ from: tronAddr(), to: TB3b, value: u(2) });

  // S3a / S3b / S4:③④ 走调度器真实路径(各只有一个国库地址、链上零事实)
  const tS3a = await mkTenant('s3a', tronCustody([tronAddr()]));
  const tS3b = await mkTenant('s3b', tronCustody([tronAddr()]));
  const tS4 = await mkTenant('s4', tronCustody([tronAddr()]));

  // X / Y:⑤ 跨租户 —— Y 手里有一张与 X 那笔转入完全同哈希、同合约、同国库地址的归集记录
  const TREAS_X = tronAddr(); const DEP_X = tronAddr();
  const tX = await mkTenant('x', tronCustody([TREAS_X]));
  const tY = await mkTenant('y', tronCustody([tronAddr()]));
  const fX = addFact({ from: DEP_X, to: TREAS_X, value: u(3) });
  await sweepRow(tY.id, NILE, DEP_X, TREAS_X, fX.value, fX.txid, anchorTokenContract(TOKEN.contract, 'TRON'));

  // ── ⑥ 基线 ────────────────────────────────────────────────────────────────
  async function moneySnapshot() {
    const [je, po, accts, orders, sweeps] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId: { in: allTenantIds } } }),
      prisma.posting.count({ where: { journalEntry: { tenantId: { in: allTenantIds } } } }),
      prisma.account.findMany({ where: { tenantId: { in: allTenantIds } }, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
      prisma.depositOrder.findMany({ where: { tenantId: { in: allTenantIds } }, select: { id: true, status: true, receivedBaseUnits: true, creditedUsdCents: true }, orderBy: { id: 'asc' } }),
      prisma.sweepRecord.findMany({ where: { tenantId: { in: allTenantIds } }, select: { id: true, status: true, tokenContract: true, txHash: true, baseUnits: true, verifyNote: true }, orderBy: { id: 'asc' } }),
    ]);
    return { je, po, accts, orders, sweeps };
  }
  const moneyBefore = await moneySnapshot();
  check('前置:夹具里确实有钱可动(分录 ≥ 1、订单 1 张、归集记录 4 行)', moneyBefore.je >= 1 && moneyBefore.orders.length === 1 && moneyBefore.sweeps.length === 4, j({ je: moneyBefore.je, orders: moneyBefore.orders.length, sweeps: moneyBefore.sweeps.length }));
  const deletedSweepIds: string[] = [];
  const excBefore = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  check('前置:夹具租户开跑前零差错单', excBefore === 0, String(excBefore));

  // ══ ① 测量工具 · TRON ══════════════════════════════════════════════════════════
  headMs = S.getTime();
  const evA = await runChainEvidenceForTenantNetwork(await reload(tA.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  check('①前置:A 取数取全(两笔:充值 + 归集)', evA.status === 'complete' && evA.seenFactKeys.length === 2, j({ status: evA.status, reason: evA.reason, seen: evA.seenFactKeys.length }));
  const obsA = await prisma.reconObservation.findFirst({ where: { tenantId: tA.id, dimension: CHAIN_DIM, factKey: fkOf(fSweepA) } });
  const obsTokenAddr = ((obsA?.raw ?? {}) as { token_info?: { address?: string } }).token_info?.address;
  check('①前置:取数层落库的归集观测,合约字段是登记表原样(与归集记录逐字相同)', obsTokenAddr === sweepA.tokenContract, String(obsTokenAddr));
  const d01A = await runD01ForTenantNetwork(await reload(tA.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn, pointQuery });
  const ticketsA0 = await inflowTickets(tA.id);
  check('①TRON 有同哈希归集记录 → 0 张不明来款', ticketsA0.length === 0, j(ticketsA0.map((e) => e.chainRef)));
  check('①TRON D01 四数:一致 3(充值 + D20 + 归集转入)· 不一致 0', j(four(await latest(tA.id, `D01:${NILE}`))) === j([3, 0, 0, 0, 3, 3]), j(four(await latest(tA.id, `D01:${NILE}`))));
  check('①TRON 这一轮零建单', d01A.builtExceptions === 0, j(d01A));
  await prisma.sweepRecord.delete({ where: { id: sweepA.id } });
  deletedSweepIds.push(sweepA.id);
  await runD01ForTenantNetwork(await reload(tA.id), NILE, W, { trigger: 'MANUAL', now: S, opsAlertFn, pointQuery });
  const ticketsA1 = await inflowTickets(tA.id);
  check('①TRON 删掉归集记录 → 恰好 1 张不明来款,挂在那笔归集的哈希上', ticketsA1.length === 1 && ticketsA1[0].chainRef === fSweepA.txid && ticketsA1[0].dimension === 'D01', j(ticketsA1.map((e) => [e.chainRef === fSweepA.txid, e.dimension])));
  check('①TRON 删掉之后全租户也只有这 1 张差错单', (await prisma.reconException.count({ where: { tenantId: tA.id } })) === 1);
  check('①全程没有点查(充值那笔已对上)', pointQueryLog.length === 0, j(pointQueryLog));

  // ① 承重对照:合约不同 → 查不到
  await runChainEvidenceForTenantNetwork(await reload(tA2.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  await runD01ForTenantNetwork(await reload(tA2.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn, pointQuery });
  const ticketsA2 = await inflowTickets(tA2.id);
  check('①承重对照:归集记录同哈希但合约不同 → 仍判 1 张不明来款', ticketsA2.length === 1 && ticketsA2[0].chainRef === fSweepA2.txid, j(ticketsA2.map((e) => e.chainRef)));

  // ══ ① 测量工具 · EVM ═══════════════════════════════════════════════════════════
  await recordRun({
    tenantId: tE.id, dimension: CHAIN_DIM_EVM, windowDate: W, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, expectedCount: 1, scannedCount: 1, startedAt: S, finishedAt: S,
  });
  // 形状照 `chainEvidenceEvm.evmTransferRawOf`(`token` 是符号,合约由判定层按符号回查登记表 —— 那份是大小写混写的)。
  await recordObservation({
    tenantId: tE.id, dimension: CHAIN_DIM_EVM, windowDate: W, sourceKind: 'SAME_SOURCE', factKey: `${txE}:0`,
    raw: { transactionHash: txE, logIndex: 0, from: DEP_E, to: TREAS_E, value: valueE.toString(), blockNumber: 1, token: TOKEN_EVM.symbol },
  });
  await runD01ForTenantNetwork(await reload(tE.id), EVM, W, { trigger: 'SCHEDULED', now: S, opsAlertFn, pointQuery });
  const ticketsE0 = await inflowTickets(tE.id);
  check('①EVM 有同哈希归集记录(合约存小写、登记表混写)→ 0 张不明来款', ticketsE0.length === 0, j(ticketsE0.map((e) => e.chainRef)));
  check('①EVM D01 四数:一致 1 · 不一致 0', j(four(await latest(tE.id, `D01:${EVM}`))) === j([1, 0, 0, 0, 1, 1]), j(four(await latest(tE.id, `D01:${EVM}`))));
  await prisma.sweepRecord.delete({ where: { id: sweepE.id } });
  deletedSweepIds.push(sweepE.id);
  await runD01ForTenantNetwork(await reload(tE.id), EVM, W, { trigger: 'MANUAL', now: S, opsAlertFn, pointQuery });
  const ticketsE1 = await inflowTickets(tE.id);
  check('①EVM 删掉归集记录 → 恰好 1 张不明来款', ticketsE1.length === 1 && ticketsE1[0].chainRef === txE.toLowerCase(), j(ticketsE1.map((e) => e.chainRef)));

  // ══ ② 同源取数:已扫计数与来源健康 ═════════════════════════════════════════════
  const health = (tenantId: string) => prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId, sourceKey: SAME_KEY } } });
  const daily = (tenantId: string) => prisma.reconSourceDaily.findMany({ where: { tenantId, sourceKey: SAME_KEY } });

  // B1:预算 2 —— TB1a 一页翻完(1 次),TB1b 第 1 页用掉最后 1 次,第 2 页前预算用尽
  listLog.length = 0;
  const evB1 = await runChainEvidenceForTenantNetwork(await reload(tB1.id), NILE, W, { trigger: 'SCHEDULED', now: S, requestBudget: 2 });
  const evB1Brief = j({ status: evB1.status, reason: evB1.reason, expected: evB1.expected, scanned: evB1.scanned });
  check('②前置:B1 这一轮恰好发了 2 次列表请求(预算 2),TB1b 的第 2 页没有发出', listLog.length === 2 && listLog.every((l) => l.fp === null), j(listLog.map((l) => [l.addr === TB1a ? 'a' : l.addr === TB1b ? 'b' : '?', l.fp])));
  check('②最后一个地址中途用尽预算 → 不计已扫(1/2)', evB1.scanned === 1 && evB1.expected === 2, evB1Brief);
  check('②窗口判「核不了(覆盖 50%)」,不是误判取全', evB1.status === 'unresolvable' && /覆盖 50%/.test(evB1.reason ?? ''), evB1Brief);
  const runB1 = await latest(tB1.id, CHAIN_DIM);
  check('②取数层 ReconRun 如实记 应扫 2 · 已扫 1 · 核不了', runB1?.expectedCount === 2 && runB1.scannedCount === 1 && runB1.unresolvableCount > 0, j(four(runB1)));
  const hB1 = await health(tB1.id);
  check('②来源健康记「部分 · 预算用尽」', hB1?.outcome === 'partial' && hB1.detail === '预算用尽', j(hB1 && [hB1.outcome, hB1.detail]));
  const dB1 = await daily(tB1.id);
  check('②B1 一轮只写一次健康(当天尝试 1 次、成功 0 次)', dB1.length === 1 && dB1[0].attempts === 1 && dB1[0].successes === 0, j(dB1.map((d) => [d.attempts, d.successes])));

  // B2:TB2a 返回 500(真失败)、TB2b(最后一个)正常 —— 健康表仍要记失败并点名 TB2a
  const evB2 = await runChainEvidenceForTenantNetwork(await reload(tB2.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  const hB2 = await health(tB2.id);
  check('②最后一个地址成功盖不掉前面的失败:健康 partial、点名第一个地址', hB2?.outcome === 'partial' && (hB2.detail ?? '').includes(TB2a) && !(hB2.detail ?? '').includes(TB2b), j(hB2 && [hB2.outcome, (hB2.detail ?? '').includes(TB2a), (hB2.detail ?? '').includes(TB2b)]));
  const dB2 = await daily(tB2.id);
  check('②B2 一轮只写一次健康(当天尝试 1 次,不是按地址数 2 次)', dB2.length === 1 && dB2[0].attempts === 1 && dB2[0].successes === 0, j(dB2.map((d) => [d.attempts, d.successes])));
  check('②B2 失败的地址不计已扫、窗口核不了(点名翻页未完)', evB2.scanned === 1 && evB2.status === 'unresolvable' && (evB2.reason ?? '').includes(TB2a), j({ status: evB2.status, scanned: evB2.scanned, named: (evB2.reason ?? '').includes(TB2a) }));

  // B3 对照:两个地址都翻完 → 已扫 2/2、取全、健康 ok、仍只写一次
  const evB3 = await runChainEvidenceForTenantNetwork(await reload(tB3.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  check('②对照:两个地址都翻完 → 已扫 2/2、取全', evB3.status === 'complete' && evB3.scanned === 2 && evB3.expected === 2, j({ status: evB3.status, scanned: evB3.scanned }));
  const hB3 = await health(tB3.id);
  const dB3 = await daily(tB3.id);
  check('②对照:健康 ok、当天尝试 1 次成功 1 次', hB3?.outcome === 'ok' && hB3.detail === null && dB3.length === 1 && dB3[0].attempts === 1 && dB3[0].successes === 1, j([hB3?.outcome, dB3.map((d) => [d.attempts, d.successes])]));

  // ══ ③ 定时轮:D01 已有结论不连带跳过 D02 / D03 ═══════════════════════════════════
  const dimRows = async (tenantId: string, d: 'D01' | 'D02' | 'D03') =>
    prisma.reconRun.count({ where: { tenantId, dimension: `${d}:${NILE}`, windowDate: W, trigger: 'SCHEDULED' } });
  const scheduledEntries = (sum: { entries: { tenantId: string; windowDate: string; trigger?: string; status: string }[] }, tenantId: string) =>
    sum.entries.filter((e) => e.tenantId === tenantId && e.windowDate === W && !e.trigger).map((e) => e.status);

  await markChainRunOk(tS3a.id, CHAIN_DIM);
  await runD01ForTenantNetwork(await reload(tS3a.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn, pointQuery });
  check('③前置:S3a 的 D01 已有定时轮结论、D02 / D03 没有', (await dimRows(tS3a.id, 'D01')) === 1 && (await dimRows(tS3a.id, 'D02')) === 0 && (await dimRows(tS3a.id, 'D03')) === 0);
  const sw3a = await runCryptoReconSweep(S, { onlyTenantIds: [tS3a.id] });
  check('③D01 已有结论 → 再跑一轮定时任务,D02 / D03 照常跑出结论', (await dimRows(tS3a.id, 'D02')) === 1 && (await dimRows(tS3a.id, 'D03')) === 1, j([await dimRows(tS3a.id, 'D02'), await dimRows(tS3a.id, 'D03')]));
  check('③D01 自己幂等跳过(仍 1 行)', (await dimRows(tS3a.id, 'D01')) === 1, String(await dimRows(tS3a.id, 'D01')));
  check('③定时轮条目:D01 跳过、D02 / D03 跑完', j(scheduledEntries(sw3a, tS3a.id)) === j(['skipped_idempotent', 'complete', 'complete']), j(scheduledEntries(sw3a, tS3a.id)));
  check('③调度没有失败项', sw3a.itemErrors === 0 && sw3a.tenantErrors === 0, j({ itemErrors: sw3a.itemErrors, tenantErrors: sw3a.tenantErrors }));

  await markChainRunOk(tS3b.id, CHAIN_DIM);
  await runD02ForTenantNetwork(await reload(tS3b.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn, pointQuery });
  const sw3b = await runCryptoReconSweep(S, { onlyTenantIds: [tS3b.id] });
  check('③D02 已有、D01 没有 → D01 照常跑、D02 幂等跳过(不多一行)、D03 照常跑', (await dimRows(tS3b.id, 'D01')) === 1 && (await dimRows(tS3b.id, 'D02')) === 1 && (await dimRows(tS3b.id, 'D03')) === 1, j([await dimRows(tS3b.id, 'D01'), await dimRows(tS3b.id, 'D02'), await dimRows(tS3b.id, 'D03')]));
  check('③定时轮条目:D01 跑完、D02 跳过、D03 跑完', j(scheduledEntries(sw3b, tS3b.id)) === j(['complete', 'skipped_idempotent', 'complete']), j(scheduledEntries(sw3b, tS3b.id)));
  const sw3b2 = await runCryptoReconSweep(S, { onlyTenantIds: [tS3b.id] });
  check('③同窗口再跑一轮:三个维度都幂等跳过、行数不变', j(scheduledEntries(sw3b2, tS3b.id)) === j(['skipped_idempotent', 'skipped_idempotent', 'skipped_idempotent']) && (await dimRows(tS3b.id, 'D01')) === 1 && (await dimRows(tS3b.id, 'D02')) === 1 && (await dimRows(tS3b.id, 'D03')) === 1, j(scheduledEntries(sw3b2, tS3b.id)));

  // ══ ④ 取数层没结论 → 三个维度都跳过;下一轮有了 → 三个都跑 ═════════════════════════
  const sw4a = await runCryptoReconSweep(S, { onlyTenantIds: [tS4.id] });
  check('④取数层没结论 → 三个维度各记一条 skipped_no_chain_run', j(scheduledEntries(sw4a, tS4.id)) === j(['skipped_no_chain_run', 'skipped_no_chain_run', 'skipped_no_chain_run']), j(scheduledEntries(sw4a, tS4.id)));
  check('④三个维度都零行', (await dimRows(tS4.id, 'D01')) + (await dimRows(tS4.id, 'D02')) + (await dimRows(tS4.id, 'D03')) === 0);
  await markChainRunOk(tS4.id, CHAIN_DIM);
  const sw4b = await runCryptoReconSweep(S, { onlyTenantIds: [tS4.id] });
  check('④下一轮取数层有了 → 三个维度都跑出结论', j(scheduledEntries(sw4b, tS4.id)) === j(['complete', 'complete', 'complete']) && (await dimRows(tS4.id, 'D01')) === 1 && (await dimRows(tS4.id, 'D02')) === 1 && (await dimRows(tS4.id, 'D03')) === 1, j(scheduledEntries(sw4b, tS4.id)));
  check('④sweep 只处理了点名的租户', [...sw3a.entries, ...sw3b.entries, ...sw4a.entries, ...sw4b.entries].every((e) => [tS3a.id, tS3b.id, tS4.id].includes(e.tenantId)));

  // ══ ⑤ 跨租户:Y 的归集记录不能认领 X 的转入 ════════════════════════════════════
  await runChainEvidenceForTenantNetwork(await reload(tX.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  await runD01ForTenantNetwork(await reload(tX.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn, pointQuery });
  const ticketsX = await inflowTickets(tX.id);
  check('⑤X 的转入不被 Y 的同哈希归集记录认领 → X 恰好 1 张不明来款', ticketsX.length === 1 && ticketsX[0].chainRef === fX.txid, j(ticketsX.map((e) => e.chainRef)));
  const yRows = await Promise.all([
    prisma.reconException.count({ where: { tenantId: tY.id } }),
    prisma.reconRun.count({ where: { tenantId: tY.id } }),
    prisma.reconObservation.count({ where: { tenantId: tY.id } }),
  ]);
  check('⑤Y 名下差错单 / ReconRun / 观测都是 0', j(yRows) === j([0, 0, 0]), j(yRows));
  const xObs = await prisma.reconObservation.findMany({ where: { tenantId: tX.id }, select: { factKey: true } });
  check('⑤X 名下的观测只有 X 自己国库上的那一笔', xObs.length === 1 && xObs[0].factKey === fkOf(fX), j(xObs.map((o) => o.factKey)));

  // ══ ⑥ 不动钱 ═══════════════════════════════════════════════════════════════════
  const moneyAfter = await moneySnapshot();
  const expectedAfter = { ...moneyBefore, sweeps: moneyBefore.sweeps.filter((s) => !deletedSweepIds.includes(s.id)) };
  check('⑥分录 / 分录行 / 余额 / 订单前后逐字节相同', j([moneyAfter.je, moneyAfter.po, moneyAfter.accts, moneyAfter.orders]) === j([moneyBefore.je, moneyBefore.po, moneyBefore.accts, moneyBefore.orders]));
  check('⑥归集记录前后相同(只少了 ① 里夹具自己删的 2 行,其余逐字段不变)', deletedSweepIds.length === 2 && j(moneyAfter.sweeps) === j(expectedAfter.sweeps), j({ before: moneyBefore.sweeps.length, after: moneyAfter.sweeps.length }));

  // ── 收尾:删夹具并回查零残留 ─────────────────────────────────────────────────
  await purgeTenants(allTenantIds);
  const left = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
  const leftTenants = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  console.log(`收尾回查:夹具租户 ${allTenantIds.length} 个,残留表 ${left.length} 张,残留租户 ${leftTenants} 个`);
  check('收尾:夹具租户名下每张表都是 0 行', left.length === 0, j(left));
  check('收尾:夹具租户本身也删干净了', leftTenants === 0, String(leftTenants));

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T8e 加密勾对三处缺陷修复 E2E');
