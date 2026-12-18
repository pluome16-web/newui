// 充值扫链「空闲推进 + 落后时长 + 冷地址自动补查」· 服务层 E2E(betting_test 专用)。
// PRD:docs/prd/2026-09-13-deposit-scan-idle-cursor-and-lag.md
//
// ── 起因 ──────────────────────────────────────────────────────────────────
// 2026-09-13 线上:租户空闲期扫链游标不动,停在 9 天前;玩家充值后扫链每 15 秒追 2000 块,
// Arbitrum 上一笔 20 USDC 预计晚 6 小时才入账,服务状况页一直是绿的。
//
// ── 载体 ──────────────────────────────────────────────────────────────────
// 与 `e2e-payout-probe.ts` 同一个做法:起**本地 JSON-RPC 桩**(127.0.0.1),EVM 日志与波场收款全由用例控制,
// 不出外网。桩地址走 env,链登记表在**模块加载时**读 env —— 所以先起桩、再 `import()` 业务模块。
// 扫描只限本用例的租户(`scanAllOnce({ onlyTenantIds })`):共享测试库里别的夹具租户不该被假 RPC 扫到。
//
// 覆盖(对应 PRD §4):
//   ① 空闲租户:游标跟到「链头 − 确认数」,不拉日志;波场不碰;写入落后读数
//   ② 从没扫过的租户:零热地址时不建游标行
//   ③ 拿链头失败:游标不动、留痕报错、读数不刷新
//   ④ 顺序:链头先于热地址读取 —— 读链头期间变热并到账的那笔在同一轮被扫到
//   ⑤ 落后读数与服务状况:5 分钟黄 / 30 分钟红,标签「落后 X · 链名」
//   ⑥ EVM 冷地址自动补查:并发两次只触发一次、入一笔;热 / 永久监听地址不触发;永久监听不被缩短
//   ⑦ 波场冷地址自动补查
import http from 'node:http';
import crypto from 'node:crypto';
import { AddressInfo } from 'node:net';
import { ethers } from 'ethers';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const ARB = 'ARBITRUM_SEPOLIA' as const;
const NILE = 'NILE' as const;
const hex = (n: number | bigint) => '0x' + BigInt(n).toString(16);
const pad = (addr: string) => '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const evmAddr = (seed: number) => '0x' + seed.toString(16).padStart(8, '0') + 'e2e5ca11a9'.padEnd(32, '0');

// ── 桩的可控状态 ─────────────────────────────────────────────────────────────
let HEAD = 10_000;
let failHead = false;
/** 下一次 eth_blockNumber 应答**之前**执行一次(④ 用它在「读链头」期间让地址变热并到账)。 */
let onHead: (() => Promise<void>) | null = null;
let evmLogs: { block: number; to: string; txHash: string; amount: bigint }[] = [];
// 波场:TronGrid 行照真实形状**不带 `event_index`**(T8i);入账按交易回执的下标,回执由 `tronReceipts` 按交易号给。
let tronRows: Record<string, { transaction_id: string; value: string }[]> = {};
let tronReceipts: Record<string, { id: string; blockNumber: number; receipt: { result: string }; log: { address: string; topics: string[]; data: string }[] }> = {};
/** 合法的 TRON base58 地址(带校验和)—— 入账按回执比对收款方,占位串解不出 hex。 */
function tronAddr(): string {
  const payload = Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(20)]);
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
  return ethers.encodeBase58(Buffer.concat([payload, sha(sha(payload)).subarray(0, 4)]));
}
function tronHex20(addr: string): string {
  const h = ethers.decodeBase58(addr).toString(16).padStart(50, '0');
  return h.slice(2, 42);
}
let tokenContract = '';
let tronContract = '';
const calls: string[] = [];

async function handleRpc(r: { method: string; params?: unknown[] }): Promise<unknown> {
  calls.push(r.method);
  const p = (r.params ?? []) as unknown[];
  switch (r.method) {
    case 'eth_chainId': return '0x66eee'; // 421614
    case 'eth_blockNumber': {
      if (failHead) throw new Error('stub: node down');
      if (onHead) { const f = onHead; onHead = null; await f(); }
      return hex(HEAD);
    }
    case 'eth_getLogs': {
      const f = p[0] as { fromBlock: string; toBlock: string; topics: (string | string[] | null)[] };
      const from = Number(BigInt(f.fromBlock)); const to = Number(BigInt(f.toBlock));
      const t2 = f.topics[2];
      const wanted = (Array.isArray(t2) ? t2 : [t2]).map((t) => String(t).toLowerCase());
      return evmLogs.filter((l) => l.block >= from && l.block <= to && wanted.includes(pad(l.to))).map((l) => ({
        address: tokenContract, blockHash: '0x' + l.block.toString(16).padStart(64, '0'), blockNumber: hex(l.block),
        data: '0x' + l.amount.toString(16).padStart(64, '0'), logIndex: '0x0', removed: false,
        topics: [TRANSFER_TOPIC, pad('0x' + '99'.repeat(20)), pad(l.to)], transactionHash: l.txHash, transactionIndex: '0x0',
      }));
    }
    default: throw new Error(`桩不认识 ${r.method}`);
  }
}

function startStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      // 波场:GET /v1/accounts/<addr>/transactions/trc20?...(TronGrid 形状)
      if (req.method === 'GET') {
        calls.push('tron:trc20');
        const m = (req.url ?? '').match(/\/v1\/accounts\/([^/]+)\/transactions\/trc20/);
        // 按真实入参过滤:地址 + 代币合约(TronGrid 一次只答一个合约;不按合约过滤的话同一行会在每个代币下各出现一次)
        const contract = new URL(req.url ?? '/', 'http://stub').searchParams.get('contract_address');
        res.end(JSON.stringify({ success: true, data: m && contract === tronContract ? (tronRows[decodeURIComponent(m[1])] ?? []) : [], meta: {} }));
        return;
      }
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', async () => {
        // 波场:POST /wallet/gettransactioninfobyid(按交易号回回执;查无此交易回空对象,与真实节点同形)
        if ((req.url ?? '').startsWith('/wallet/gettransactioninfobyid')) {
          calls.push('tron:receipt');
          const value = (JSON.parse(body || '{}') as { value?: string }).value ?? '';
          res.end(JSON.stringify(tronReceipts[value] ?? {}));
          return;
        }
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
  onCleanup('本地 RPC 桩', async () => stub.close());
  process.env.RPC_URL_ARBSEPOLIA = stub.url; // 必须在 import 业务模块之前
  process.env.TRONGRID_URL_NILE = stub.url;
  const { networkConfig } = await import('../src/lib/networks');
  const { scanAllOnce } = await import('../src/integrations/chainWatcher');
  const { issueCryptoDepositAddress } = await import('../src/lib/depositAddressIssue');
  const { rescanOwnAddress } = await import('../src/lib/depositRescan');
  const { tenantServiceHealth } = await import('../src/lib/serviceHealth');
  const { evmLagSeconds } = await import('../src/lib/chainLagSpec');

  const arb = networkConfig(ARB);
  const nile = networkConfig(NILE);
  const C = arb.confirmations;
  tokenContract = arb.tokens[0]?.contract ?? '';
  tronContract = nile.tokens[0]?.contract ?? '';
  check('前置:Arbitrum Sepolia 走的是桩地址(env 在 import 前注入)', arb.rpcUrl === stub.url, arb.rpcUrl);
  check('前置:波场 Nile 走的是桩地址', nile.rpcUrl === stub.url, nile.rpcUrl);
  check('前置:两条链都有代币合约', !!tokenContract && nile.tokens.length > 0);
  if (failed) { process.exitCode = 1; return; }

  const custody = { custody: { enabled: [ARB, NILE], evm: { verified: true }, tron: { verified: true } } };
  const slug = `dsl-e2e-${Date.now().toString(36)}`;
  const T = await prisma.tenant.create({ data: { slug, name: 'Deposit Scan Lag E2E', config: custody } });
  trackTenant(T.id);
  const T2 = await prisma.tenant.create({ data: { slug: `${slug}-b`, name: 'Deposit Scan Lag E2E (never scanned)', config: custody } });
  trackTenant(T2.id);
  const mkUser = (n: string) => prisma.user.create({ data: { tenantId: T.id, username: `${slug}-${n}`, passwordHash: 'x'.repeat(60) } });
  const [U1, U2, U3, U4, U5] = await Promise.all(['u1', 'u2', 'u3', 'u4', 'u5'].map(mkUser));
  const cursorOf = async (tid: string, network: typeof ARB | typeof NILE) =>
    (await prisma.chainCursor.findUnique({ where: { tenantId_network: { tenantId: tid, network } } }))?.lastScannedBlock ?? null;
  const statusOf = (tid: string, network: typeof ARB | typeof NILE) =>
    prisma.chainScanStatus.findUnique({ where: { tenantId_network: { tenantId: tid, network } } });
  const scan = (tid: string) => scanAllOnce({ onlyTenantIds: [tid] });

  // ── ① 空闲租户:游标跟上链头,不拉日志,波场不碰 ─────────────────────────────
  await prisma.chainCursor.create({ data: { tenantId: T.id, network: ARB, lastScannedBlock: 100n } });
  HEAD = 10_000; calls.length = 0;
  await scan(T.id);
  check('①空闲租户游标跟到「链头 − 确认数」', (await cursorOf(T.id, ARB)) === BigInt(HEAD - C), `cursor=${await cursorOf(T.id, ARB)} 期望 ${HEAD - C}`);
  check('①空闲时不拉日志', !calls.includes('eth_getLogs'), calls.join(','));
  const s1 = await statusOf(T.id, ARB);
  check('①留痕 ok 并写入落后读数', s1?.outcome === 'ok' && s1.lagSeconds === evmLagSeconds(HEAD, HEAD - C, arb.blockSeconds) && s1.lagMeasuredAt !== null,
    `${s1?.outcome} lag=${s1?.lagSeconds} at=${s1?.lagMeasuredAt?.toISOString()}`);
  check('①空闲租户的波场链不碰(没有留痕行)', (await statusOf(T.id, NILE)) === null && !calls.includes('tron:trc20'));

  // ── ② 从没扫过的租户:不建游标行 ─────────────────────────────────────────────
  calls.length = 0;
  await scan(T2.id);
  check('②从没扫过、零热地址的租户不建游标行,也不发任何请求', (await cursorOf(T2.id, ARB)) === null && calls.length === 0, calls.join(','));

  // ── ③ 拿链头失败:游标不动、留痕报错、读数不刷新 ─────────────────────────────
  const before = (await cursorOf(T.id, ARB))!;
  const measuredBefore = s1!.lagMeasuredAt!.getTime();
  failHead = true;
  await scan(T.id);
  failHead = false;
  const s3 = await statusOf(T.id, ARB);
  check('③节点报错时游标不动', (await cursorOf(T.id, ARB)) === before);
  check('③留痕记 error', s3?.outcome === 'error', `${s3?.outcome} ${s3?.detail}`);
  check('③报错那轮不刷新落后读数', s3?.lagMeasuredAt?.getTime() === measuredBefore);

  // ── ④ 顺序:读链头期间变热并到账的那笔,同一轮就被扫到 ─────────────────────────
  // 反过来先读地址、后读链头的话:地址查询为空 → 游标直接跳到链头 → 这笔永远不会被扫到。
  HEAD = 12_000;
  const A1 = evmAddr(1);
  const TX1 = '0x' + 'a1'.repeat(32);
  const toBlock4 = Math.min(HEAD, Number(before) + 1 + 2000);
  const block4 = Math.min(toBlock4, HEAD - C) - 5;
  onHead = async () => {
    await prisma.depositAddress.create({ data: { tenantId: T.id, userId: U1.id, family: 'EVM', address: A1, derivationIndex: 9_001, watchUntil: new Date(Date.now() + 3_600_000) } });
    evmLogs.push({ block: block4, to: A1, txHash: TX1, amount: 20_000_000n });
  };
  await scan(T.id);
  const o1 = await prisma.depositOrder.findFirst({ where: { tenantId: T.id, txHash: TX1 } });
  check('④读链头期间变热的地址,它的到账在同一轮入账', o1?.status === 'CREDITED', `${o1?.status ?? '没有订单'} block=${block4}`);

  // ── ⑤ 落后读数与服务状况 ─────────────────────────────────────────────────────
  evmLogs = [];
  const depositCard = async () => (await tenantServiceHealth((await prisma.tenant.findUniqueOrThrow({ where: { id: T.id } })))).services.find((s) => s.key === 'depositScan');
  // 黄:落后约 2000 块 × 0.25 秒 ≈ 8 分钟
  HEAD = 20_000;
  await prisma.chainCursor.update({ where: { tenantId_network: { tenantId: T.id, network: ARB } }, data: { lastScannedBlock: BigInt(HEAD - 4000) } });
  await scan(T.id);
  const adv5 = HEAD - 4000 + 1 + 2000 - C;
  const s5 = await statusOf(T.id, ARB);
  check('⑤追赶中写入真实落后读数', s5?.lagSeconds === evmLagSeconds(HEAD, adv5, arb.blockSeconds), `lag=${s5?.lagSeconds} 期望 ${evmLagSeconds(HEAD, adv5, arb.blockSeconds)}`);
  let card = await depositCard();
  check('⑤落后 5–30 分钟:服务状况卡变黄,标签写落后时长与链名', card?.status === 'warn' && /^落后 .+ · /.test(card.statusLabel ?? '') && (card.statusLabel ?? '').includes(arb.label),
    `${card?.status} / ${card?.statusLabel}`);
  // 红:落后约 18000 块 × 0.25 秒 ≈ 75 分钟
  HEAD = 40_000;
  await prisma.chainCursor.update({ where: { tenantId_network: { tenantId: T.id, network: ARB } }, data: { lastScannedBlock: BigInt(HEAD - 20_000) } });
  await scan(T.id);
  card = await depositCard();
  check('⑤落后 ≥30 分钟:服务状况卡变红', card?.status === 'down' && (card.statusLabel ?? '').startsWith('落后 '), `${card?.status} / ${card?.statusLabel}`);

  // ── ⑥ EVM 冷地址自动补查 ────────────────────────────────────────────────────
  // 游标已越过那笔(常规扫描看不到它),地址是冷的 → 玩家打开充值页时自动补查
  await prisma.chainCursor.update({ where: { tenantId_network: { tenantId: T.id, network: ARB } }, data: { lastScannedBlock: BigInt(HEAD - C) } });
  const A2 = evmAddr(2);
  const TX2 = '0x' + 'b2'.repeat(32);
  await prisma.depositAddress.create({ data: { tenantId: T.id, userId: U2.id, family: 'EVM', address: A2, derivationIndex: 9_002, watchUntil: new Date(Date.now() - 3_600_000) } });
  evmLogs.push({ block: HEAD - 100, to: A2, txHash: TX2, amount: 20_000_000n });
  const pair = await Promise.all([
    issueCryptoDepositAddress({ tenantId: T.id, userId: U2.id, network: ARB }),
    issueCryptoDepositAddress({ tenantId: T.id, userId: U2.id, network: ARB }),
  ]);
  const running = pair.filter((r) => r.autoRescan !== null);
  check('⑥并发两次打开充值页,自动补查只触发一次', running.length === 1, `触发 ${running.length} 次`);
  await Promise.all(running.map((r) => r.autoRescan));
  const credited2 = () => prisma.depositOrder.count({ where: { tenantId: T.id, txHash: TX2, status: 'CREDITED' } });
  check('⑥冷地址上游标已越过的那笔被自动补进来', (await credited2()) === 1, `CREDITED ${await credited2()} 笔`);
  const again = await issueCryptoDepositAddress({ tenantId: T.id, userId: U2.id, network: ARB });
  check('⑥地址已热,再打开充值页不再补查', again.autoRescan === null);
  await rescanOwnAddress({ tenant: (await prisma.tenant.findUniqueOrThrow({ where: { id: T.id } })), userId: U2.id, address: A2, family: 'EVM' });
  check('⑥与玩家按钮撞车:仍只入一笔', (await credited2()) === 1, `CREDITED ${await credited2()} 笔`);
  check('⑥入过账的冷地址转成永久监听', (await prisma.depositAddress.findFirstOrThrow({ where: { address: A2 } })).watchUntil!.getUTCFullYear() === 9999);

  const A5 = evmAddr(5);
  await prisma.depositAddress.create({ data: { tenantId: T.id, userId: U5.id, family: 'EVM', address: A5, derivationIndex: 9_005, watchUntil: new Date(Date.now() + 3_600_000) } });
  const hotIssue = await issueCryptoDepositAddress({ tenantId: T.id, userId: U5.id, network: ARB });
  check('⑥本来就热的地址不补查', hotIssue.autoRescan === null);

  const A3 = evmAddr(3);
  const PERMANENT = new Date('9999-12-31T00:00:00.000Z');
  await prisma.depositAddress.create({ data: { tenantId: T.id, userId: U3.id, family: 'EVM', address: A3, derivationIndex: 9_003, watchUntil: PERMANENT } });
  const permIssue = await issueCryptoDepositAddress({ tenantId: T.id, userId: U3.id, network: ARB });
  const a3 = await prisma.depositAddress.findFirstOrThrow({ where: { address: A3 } });
  check('⑥永久监听的地址不补查', permIssue.autoRescan === null);
  check('⑥打开充值页不会把永久监听缩回 48 小时', a3.watchUntil?.getTime() === PERMANENT.getTime(), a3.watchUntil?.toISOString());
  await rescanOwnAddress({ tenant: (await prisma.tenant.findUniqueOrThrow({ where: { id: T.id } })), userId: U3.id, address: A3, family: 'EVM' });
  const a3b = await prisma.depositAddress.findFirstOrThrow({ where: { address: A3 } });
  check('⑥点「已转账但没到账?」也不会把永久监听缩回', a3b.watchUntil?.getTime() === PERMANENT.getTime(), a3b.watchUntil?.toISOString());

  // ── ⑦ 波场冷地址自动补查 ────────────────────────────────────────────────────
  const A4 = tronAddr();
  const TXT = crypto.randomBytes(32).toString('hex');
  await prisma.depositAddress.create({ data: { tenantId: T.id, userId: U4.id, family: 'TRON', address: A4, derivationIndex: 9_004, watchUntil: new Date(Date.now() - 3_600_000) } });
  tronRows = { [A4]: [{ transaction_id: TXT, value: '20000000' }] };
  tronReceipts = {
    [TXT]: {
      id: TXT, blockNumber: 60_000_000, receipt: { result: 'SUCCESS' },
      log: [{
        address: tronHex20(nile.tokens[0].contract),
        topics: [TRANSFER_TOPIC.slice(2), tronHex20(tronAddr()).padStart(64, '0'), tronHex20(A4).padStart(64, '0')],
        data: (20_000_000n).toString(16).padStart(64, '0'),
      }],
    },
  };
  const tronIssue = await issueCryptoDepositAddress({ tenantId: T.id, userId: U4.id, network: NILE });
  check('⑦波场冷地址打开充值页触发补查', tronIssue.autoRescan !== null);
  await tronIssue.autoRescan;
  const creditedT = await prisma.depositOrder.count({ where: { tenantId: T.id, txHash: TXT, status: 'CREDITED' } });
  check('⑦波场冷地址上的那笔被自动补进来', creditedT === 1, `CREDITED ${creditedT} 笔`);
  const orderT = await prisma.depositOrder.findFirst({ where: { tenantId: T.id, txHash: TXT } });
  check('⑦波场那笔按交易回执的下标入账(键 交易号#0,T8i)', orderT?.externalId === `${TXT}#0` && orderT?.logIndex === 0 && calls.includes('tron:receipt'),
    `${orderT?.externalId?.slice(-3)} li=${orderT?.logIndex}`);

  console.log(failed ? '\n充值扫链落后与自动补查 E2E:失败' : '\n充值扫链落后与自动补查 E2E:全部通过');
  process.exitCode = failed;
}

runE2E(main, '充值扫链落后与自动补查 E2E');
