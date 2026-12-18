// TRON 同一交易多笔转账入账 · 服务层 E2E(战役「对账优化」T8i,D-625)。只连 betting_test;自建租户。
//
// 单独手跑:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-deposit-tron-multi-transfer.ts
//
// ── 缺陷 ──────────────────────────────────────────────────────────────────
// 真实 TronGrid 按地址查 TRC20 转账**不带事件序号**,扫链原来把入账键写死成 `交易号:0`:
// 同一交易的第二笔转账撞上第一笔的键被当成「已入账」→ 钱不到账、零信号;先扫到的那笔低于最低额时,
// 第二笔的钱记给了第二个玩家,却把第一个玩家的失败留痕单改成「已入账」,还给第一个玩家发了到账通知。
//
// ── 载体 ──────────────────────────────────────────────────────────────────
// 起一个本地 TronGrid 桩(127.0.0.1),**按真实入参返回**,形状照真实 TronGrid:
//   · `GET /nile/v1/accounts/{地址}/transactions/trc20`:按 **收款地址 · 代币合约 · min_timestamp** 过滤,**不带 `event_index`**;
//   · `POST /nile/wallet/gettransactioninfobyid`:按 **交易号** 回回执,`log` 按真实形状(合约 20 字节 hex、topics 三条、data 金额);
//   · 别的链前缀一律 404;可按交易号让回执接口回 503(⑧)。
// 链登记表在模块加载时读 env —— 先起桩、设 env,再 import 业务模块。扫描一律 `scanAllOnce({ onlyTenantIds })`
// 或对自建地址 `rescanOwnAddress`,只碰本脚本的租户。
// L-209:import 完之后摘平台第三方 key、拦截一切非本地请求(运维告警 webhook 指一个假地址,在进程内截下正文),末尾断言非本地请求 0 次。
//
// ── 覆盖(任务卡第 3 节)──────────────────────────────────────────────────────
// 〇 桩测量:错交易号 / 错链前缀查不到回执;错地址 / 错合约列不出行;列表响应里没有 `event_index` 键。
// ① 同租户两地址 · ② 跨租户两地址 · ③ 同地址不同金额 · ④ 同地址同金额(捎带一笔清单外代币)→ 各入账一次,订单与分录同租户同玩家;
// ⑤ 重复扫描 / 重扫不多入账、已有着落的交易不再拉回执;⑤b 扫链与重扫并发 → 仍各入一次;
// ⑥ 预置旧键 `交易号:0` 已入账单 → 它对应那笔不再入账,另一笔入账;⑥b 旧键填错下标 + 同地址同金额两笔 → 旧单抵一笔、被吞的那笔补入账;
// ⑦ 被串过的旧单(跨租户,A 租户最低额 10、B 租户 1,两笔同额)→ 整笔不入账并告警;
// ⑧ 回执拉取失败 → 不入账、游标不动,恢复后下一轮只入一次;
// ⑨ 先小额后大额 → A 的失败单保持失败、A 收不到到账通知,B 正常入账;⑨b 失败留痕单被别的钱命中 → 不改写;
// ⑩ 回归:单笔 TRON 充值照常入账(键 `交易号#0`、订单下标 0)。
// ⑪ 最低额调低后重扫:新键失败留痕单改成已入账一次、同一张单、再重扫不多入;同交易里之后才扫到的另一笔照常入账(T8i 返修 r2)。
// 不动钱之外的一切:每张已入账单恰一条分录、借贷相抵;链头接口 0 次(入账不多打 getnowblock)。
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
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

const NILE = 'NILE' as const;
const TRANSFER_TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

function tronAddr(): string {
  const payload = Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(20)]);
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
  return ethers.encodeBase58(Buffer.concat([payload, sha(sha(payload)).subarray(0, 4)]));
}
const tronTx = () => crypto.randomBytes(32).toString('hex');
/** base58 TRON 地址 → 20 字节小写 hex(不带 41)。本脚本自带一份,不借被测代码的换算。 */
function hex20Of(addr: string): string {
  let h = ethers.decodeBase58(addr).toString(16);
  if (h.length % 2) h = '0' + h;
  h = h.padStart(50, '0');
  return h.slice(2, 42);
}

// ════ 桩:TronGrid(同源)════════════════════════════════════════════════════════
interface ChainLog { contract: string; from: string; to: string; value: bigint }
interface ChainTx { txid: string; ts: number; logs: ChainLog[]; failReceipt?: boolean }
const chainTxs = new Map<string, ChainTx>();
const stubLog: { path: string; tx?: string; addr?: string }[] = [];
const listBodies: string[] = [];
let tokenMeta = { symbol: 'USDT', decimals: 6 };

function startStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const u = new URL(req.url ?? '/', 'http://stub');
      const m = u.pathname.match(/^\/([a-z]+)(\/.*)$/);
      const chain = m?.[1] ?? '';
      const path = m?.[2] ?? '';
      if (chain !== 'nile') { stubLog.push({ path: `404:${u.pathname}` }); res.statusCode = 404; res.end('{}'); return; }
      if (req.method === 'GET') {
        const a = path.match(/^\/v1\/accounts\/([^/]+)\/transactions\/trc20$/);
        if (!a) { res.statusCode = 404; res.end('{}'); return; }
        const addr = decodeURIComponent(a[1]);
        stubLog.push({ path: 'trc20', addr });
        if (u.searchParams.has('fingerprint')) { res.end(JSON.stringify({ data: [], meta: {} })); return; }
        const contract = u.searchParams.get('contract_address');
        const min = Number(u.searchParams.get('min_timestamp') ?? 0);
        const onlyTo = u.searchParams.get('only_to') === 'true';
        const rows = [...chainTxs.values()].sort((x, y) => y.ts - x.ts).flatMap((t) => t.logs
          .filter((l) => (onlyTo ? l.to === addr : (l.to === addr || l.from === addr)) && l.contract === contract && t.ts >= min)
          .map((l) => ({
            transaction_id: t.txid, from: l.from, to: l.to, value: l.value.toString(), block_timestamp: t.ts, type: 'Transfer',
            token_info: { symbol: tokenMeta.symbol, address: l.contract, decimals: tokenMeta.decimals, name: tokenMeta.symbol },
          })));
        const body = JSON.stringify({ data: rows, success: true, meta: { at: Date.now(), page_size: rows.length } });
        listBodies.push(body);
        res.end(body);
        return;
      }
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        if (path === '/wallet/getnowblock') {
          stubLog.push({ path: 'getnowblock' });
          res.end(JSON.stringify({ block_header: { raw_data: { number: 999_999, timestamp: Date.now() } } }));
          return;
        }
        if (path === '/wallet/gettransactioninfobyid') {
          const value = (JSON.parse(raw || '{}') as { value?: string }).value ?? '';
          stubLog.push({ path: 'receipt', tx: value });
          const t = chainTxs.get(value);
          if (!t) { res.end('{}'); return; }
          if (t.failReceipt) { res.statusCode = 503; res.end('{"Error":"stub: node busy"}'); return; }
          res.end(JSON.stringify({
            id: t.txid, fee: 345_000, blockNumber: 60_000_000, blockTimeStamp: t.ts, contractResult: [''],
            contract_address: hex20Of(t.logs[0].contract), receipt: { energy_usage_total: 29_631, result: 'SUCCESS' },
            log: t.logs.map((l) => ({
              address: hex20Of(l.contract),
              topics: [TRANSFER_TOPIC, hex20Of(l.from).padStart(64, '0'), hex20Of(l.to).padStart(64, '0')],
              data: l.value.toString(16).padStart(64, '0'),
            })),
          }));
          return;
        }
        res.statusCode = 404; res.end('{}');
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

async function main() {
  const stub = await startStub();
  onCleanup('本地 TronGrid 桩', async () => stub.close());
  process.env.TRONGRID_URL_NILE = `${stub.url}/nile`; // 必须在 import 业务模块之前
  process.env.DEPOSIT_MIN_USD = '1';

  const { networkConfig } = await import('../src/lib/networks');
  const { scanAllOnce } = await import('../src/integrations/chainWatcher');
  const { rescanOwnAddress } = await import('../src/lib/depositRescan');
  const { creditCryptoTransfer } = await import('../src/lib/deposits');
  const { getOrCreateAccount, postJournal } = await import('../src/lib/ledger');
  const { ACCOUNT_CURRENCY } = await import('../src/lib/money');
  const { invalidateLocalTenantCache } = await import('../src/lib/tenantCache');

  // ── L-209:import 全部完成之后摘平台第三方 key、装出站拦截(运维告警 webhook 进程内截下)──
  const KEY_ENVS = ['TRONGRID_API_KEY', 'TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY'] as const;
  const savedKeys: Record<string, string | undefined> = {};
  for (const k of KEY_ENVS) { savedKeys[k] = process.env[k]; delete process.env[k]; }
  const HOOK = 'https://hooks.example.com/e2e-t8i-tron-multi';
  const savedHook = { url: process.env.OPS_ALERT_WEBHOOK, fmt: process.env.OPS_ALERT_FORMAT };
  process.env.OPS_ALERT_WEBHOOK = HOOK;
  delete process.env.OPS_ALERT_FORMAT;
  const hookBodies: string[] = [];
  const externalCalls: string[] = [];
  const LOCAL = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === HOOK) { hookBodies.push(String(init?.body ?? '')); return new Response('ok', { status: 200 }); }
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
  const alertKeys: string[] = [];
  onCleanup('还原平台第三方 key、告警出口与出站拦截(不打印);删本脚本写下的告警节流行', async () => {
    globalThis.fetch = origFetch;
    (http as unknown as { request: ReqFn }).request = origReq.http;
    (https as unknown as { request: ReqFn }).request = origReq.https;
    for (const k of KEY_ENVS) { if (savedKeys[k] !== undefined) process.env[k] = savedKeys[k]; else delete process.env[k]; }
    if (savedHook.url !== undefined) process.env.OPS_ALERT_WEBHOOK = savedHook.url; else delete process.env.OPS_ALERT_WEBHOOK;
    if (savedHook.fmt !== undefined) process.env.OPS_ALERT_FORMAT = savedHook.fmt;
    if (alertKeys.length) await prisma.systemState.deleteMany({ where: { key: { in: alertKeys } } });
  });

  const nile = networkConfig(NILE);
  check('前置:NILE 走本地 TronGrid 桩(链前缀 /nile)', nile.rpcUrl === `${stub.url}/nile`, nile.rpcUrl);
  check('前置:NILE 有出款代币(USDT)', !!nile.payoutToken);
  check('前置:平台第三方 key 已摘掉', KEY_ENVS.every((k) => process.env[k] === undefined));
  if (failed) { process.exitCode = 1; return; }
  const TOKEN = nile.payoutToken!;
  tokenMeta = { symbol: TOKEN.symbol, decimals: TOKEN.decimals };
  const u = (n: number) => BigInt(Math.round(n * 1_000_000)) * 10n ** BigInt(TOKEN.decimals) / 1_000_000n;
  const OTHER_CONTRACT = tronAddr(); // 清单外代币
  const SENDER = tronAddr();

  let tsSeq = 0;
  const nextTs = () => Date.now() - 3_600_000 + 1000 * (++tsSeq);
  const addTx = (logs: { to: string; value: bigint; contract?: string }[]): string => {
    const txid = tronTx();
    chainTxs.set(txid, { txid, ts: nextTs(), logs: logs.map((l) => ({ contract: l.contract ?? TOKEN.contract, from: SENDER, to: l.to, value: l.value })) });
    alertKeys.push(`opsalert:deposit-chain-blocked:${NILE}:${txid}`, `opsalert:deposit-tron-receipt-mismatch:${NILE}:${txid}`);
    return txid;
  };

  const stamp = Date.now().toString(36);
  let seq = 0;
  const mkTenant = async (tag: string, extra: Record<string, unknown> = {}) => {
    const t = await prisma.tenant.create({
      data: { slug: `e2e-t8i-${tag}-${stamp}`, name: `T8i TRON 多笔入账 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 0, custody: { enabled: [NILE], tron: { verified: true } }, ...extra } },
    });
    trackTenant(t.id);
    onCleanup(`扫链进度行 ${tag}`, async () => { await prisma.systemState.deleteMany({ where: { key: `tron-sweep:${t.id}:${NILE}` } }); });
    return t;
  };
  const mkPlayer = async (tenantId: string, tag: string) => {
    const user = await prisma.user.create({ data: { tenantId, username: `t8i-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) } });
    const address = tronAddr();
    await prisma.depositAddress.create({ data: { tenantId, userId: user.id, family: 'TRON', address, derivationIndex: 70_000 + (++seq), watchUntil: new Date(Date.now() + 3_600_000) } });
    return { user, address };
  };
  const scan = (tenantId: string) => scanAllOnce({ onlyTenantIds: [tenantId] });
  const rescan = async (tenantId: string, userId: string, address: string) =>
    rescanOwnAddress({ tenant: await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } }), userId, address, family: 'TRON' });
  const resetCursor = async (tenantId: string) => {
    await prisma.chainCursor.deleteMany({ where: { tenantId, network: NILE } });
    await prisma.systemState.deleteMany({ where: { key: `tron-sweep:${tenantId}:${NILE}` } });
  };
  const bal = async (tenantId: string, userId: string) =>
    (await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: ACCOUNT_CURRENCY } }))?.balance ?? 0n;
  const ordersOf = (txid: string) => prisma.depositOrder.findMany({ where: { txHash: txid }, orderBy: { createdAt: 'asc' } });
  const credited = async (txid: string) => (await ordersOf(txid)).filter((o) => o.status === 'CREDITED');
  const receiptCalls = (txid: string) => stubLog.filter((l) => l.path === 'receipt' && l.tx === txid).length;
  /** 入账分录里玩家那一腿的租户 / 玩家。 */
  const journalUser = async (journalId: string | null) => {
    if (!journalId) return null;
    const legs = await prisma.posting.findMany({ where: { journalEntryId: journalId }, include: { account: true } });
    const user = legs.find((l) => l.account.type === 'USER');
    const sum = legs.reduce((a, l) => a + l.amount, 0n);
    return user ? { tenantId: user.account.tenantId, userId: user.account.userId, sum } : null;
  };
  /** 一张已入账单:订单与分录同租户同玩家、借贷相抵,且这张单恰一条入账分录。 */
  const orderSound = async (o: { id: string; tenantId: string; userId: string; creditJournalId: string | null; externalId: string | null }) => {
    const ju = await journalUser(o.creditJournalId);
    const entries = await prisma.journalEntry.count({ where: { tenantId: o.tenantId, type: 'DEPOSIT', idempotencyKey: `deposit:chain:${NILE.toLowerCase()}:${o.externalId}` } });
    return !!ju && ju.tenantId === o.tenantId && ju.userId === o.userId && ju.sum === 0n && entries === 1;
  };
  const brief = (os: { address: string | null; status: string; externalId: string | null; logIndex: number | null; userId: string }[]) =>
    os.map((o) => `${o.status}@${o.address?.slice(0, 6)}:${o.externalId?.slice(-3)}/li=${o.logIndex}`).join(' ');

  // ── 〇 桩测量 ──────────────────────────────────────────────────────────────
  {
    const { address } = { address: tronAddr() };
    const t0 = addTx([{ to: address, value: u(1) }]);
    const post = (prefix: string, value: string) => origFetch(`${stub.url}/${prefix}/wallet/gettransactioninfobyid`, { method: 'POST', body: JSON.stringify({ value }) });
    const good = await (await post('nile', t0)).json() as { id?: string; log?: unknown[] };
    check('〇 桩测量:对的交易号取得到回执(id 与日志)', good.id === t0 && (good.log?.length ?? 0) === 1, JSON.stringify(good).slice(0, 80));
    const wrongTx = await (await post('nile', tronTx())).json() as { id?: string };
    check('〇 桩测量:错交易号查不到回执(空对象)', wrongTx.id === undefined);
    const wrongChain = await post('shasta', t0);
    check('〇 桩测量:错链前缀查不到回执(404)', wrongChain.status === 404, String(wrongChain.status));
    const list = async (addr: string, contract: string) =>
      (await (await origFetch(`${stub.url}/nile/v1/accounts/${addr}/transactions/trc20?only_to=true&only_confirmed=true&contract_address=${contract}&min_timestamp=0&limit=200`)).json() as { data: unknown[] }).data;
    check('〇 桩测量:对的地址 + 合约列得出这一行', (await list(address, TOKEN.contract)).length === 1);
    check('〇 桩测量:错地址列不出行', (await list(tronAddr(), TOKEN.contract)).length === 0);
    check('〇 桩测量:错合约列不出行', (await list(address, OTHER_CONTRACT)).length === 0);
    chainTxs.delete(t0);
  }

  // ── ① 同租户两地址 ──────────────────────────────────────────────────────────
  const T1 = await mkTenant('same');
  const P1a = await mkPlayer(T1.id, 'p1a');
  const P1b = await mkPlayer(T1.id, 'p1b');
  const tx1 = addTx([{ to: P1a.address, value: u(5) }, { to: P1b.address, value: u(7) }]);
  await scan(T1.id);
  {
    const os = await credited(tx1);
    const a = os.find((o) => o.address === P1a.address);
    const b = os.find((o) => o.address === P1b.address);
    check('① 同租户两地址:两笔各入账一次', os.length === 2 && !!a && !!b, brief(await ordersOf(tx1)));
    check('① 两名玩家各收到自己那笔', (await bal(T1.id, P1a.user.id)) === 500n && (await bal(T1.id, P1b.user.id)) === 700n,
      `${await bal(T1.id, P1a.user.id)} / ${await bal(T1.id, P1b.user.id)}`);
    check('① 订单下标写真实回执下标(0 / 1)、键为 交易号#下标', a?.logIndex === 0 && b?.logIndex === 1 && a?.externalId === `${tx1}#0` && b?.externalId === `${tx1}#1`,
      `${a?.externalId?.slice(-3)} li=${a?.logIndex} · ${b?.externalId?.slice(-3)} li=${b?.logIndex}`);
    check('① 订单与分录同租户同玩家、借贷相抵、每单恰一条分录', os.length === 2 && (await Promise.all(os.map(orderSound))).every(Boolean));
  }

  // ── ② 跨租户两地址 ──────────────────────────────────────────────────────────
  const T2a = await mkTenant('xa');
  const T2b = await mkTenant('xb');
  const P2a = await mkPlayer(T2a.id, 'p2a');
  const P2b = await mkPlayer(T2b.id, 'p2b');
  const tx2 = addTx([{ to: P2a.address, value: u(3) }, { to: P2b.address, value: u(4) }]);
  await scan(T2a.id);
  await scan(T2b.id);
  {
    const os = await credited(tx2);
    const a = os.find((o) => o.address === P2a.address);
    const b = os.find((o) => o.address === P2b.address);
    check('② 跨租户两地址:各入各的租户', os.length === 2 && a?.tenantId === T2a.id && b?.tenantId === T2b.id, brief(await ordersOf(tx2)));
    check('② 隔离:订单与分录同租户同玩家(A 租户的单不记 B 的账,反之亦然)', os.length === 2 && (await Promise.all(os.map(orderSound))).every(Boolean));
    check('② 两边余额各自正确', (await bal(T2a.id, P2a.user.id)) === 300n && (await bal(T2b.id, P2b.user.id)) === 400n);
  }

  // ── ③ 同地址不同金额 ────────────────────────────────────────────────────────
  const T3 = await mkTenant('diff');
  const P3 = await mkPlayer(T3.id, 'p3');
  const tx3 = addTx([{ to: P3.address, value: u(2) }, { to: P3.address, value: u(6) }]);
  await scan(T3.id);
  {
    const os = await credited(tx3);
    check('③ 同地址不同金额:两笔各入账一次', os.length === 2, brief(await ordersOf(tx3)));
    check('③ 余额 = 两笔之和', (await bal(T3.id, P3.user.id)) === 800n, String(await bal(T3.id, P3.user.id)));
    check('③ 订单与分录同玩家、借贷相抵', os.length === 2 && (await Promise.all(os.map(orderSound))).every(Boolean));
  }

  // ── ④ 同地址同金额(捎带一笔清单外代币)──────────────────────────────────────
  const T4 = await mkTenant('same-amt');
  const P4 = await mkPlayer(T4.id, 'p4');
  const tx4 = addTx([{ to: P4.address, value: u(5) }, { to: P4.address, value: u(9), contract: OTHER_CONTRACT }, { to: P4.address, value: u(5) }]);
  await scan(T4.id);
  {
    const os = await credited(tx4);
    check('④ 同地址同金额:两笔各入账一次(下标 0 / 2)', os.length === 2 && os.map((o) => o.logIndex).sort().join(',') === '0,2', brief(await ordersOf(tx4)));
    check('④ 清单外代币那一条不入账', (await bal(T4.id, P4.user.id)) === 1000n, String(await bal(T4.id, P4.user.id)));
    check('④ 订单与分录同玩家、借贷相抵', os.length === 2 && (await Promise.all(os.map(orderSound))).every(Boolean));
  }

  // ── ⑤ 重复扫描 / 重扫不多入账,已有着落的交易不再拉回执 ─────────────────────
  {
    const before = { r1: receiptCalls(tx1), r4: receiptCalls(tx4) };
    await resetCursor(T1.id);
    await scan(T1.id);
    await resetCursor(T4.id);
    await scan(T4.id);
    await rescan(T4.id, P4.user.id, P4.address);
    await rescan(T1.id, P1a.user.id, P1a.address);
    check('⑤ 游标重置后重扫 + 玩家重扫:不多入账', (await credited(tx1)).length === 2 && (await credited(tx4)).length === 2
      && (await bal(T1.id, P1a.user.id)) === 500n && (await bal(T4.id, P4.user.id)) === 1000n,
      `tx1 ${(await credited(tx1)).length} · tx4 ${(await credited(tx4)).length}`);
    check('⑤ 已有着落的交易不再拉回执', receiptCalls(tx1) === before.r1 && receiptCalls(tx4) === before.r4,
      `tx1 ${before.r1}→${receiptCalls(tx1)} · tx4 ${before.r4}→${receiptCalls(tx4)}`);
    const T5 = await mkTenant('race');
    const P5 = await mkPlayer(T5.id, 'p5');
    const tx5 = addTx([{ to: P5.address, value: u(4) }, { to: P5.address, value: u(4) }]);
    await Promise.all([scan(T5.id), rescan(T5.id, P5.user.id, P5.address), rescan(T5.id, P5.user.id, P5.address)]);
    const os = await credited(tx5);
    check('⑤b 扫链与两次重扫并发:两笔仍各入账一次', os.length === 2 && (await bal(T5.id, P5.user.id)) === 800n, `${brief(await ordersOf(tx5))} bal=${await bal(T5.id, P5.user.id)}`);
    const entries = await prisma.journalEntry.count({ where: { tenantId: T5.id, type: 'DEPOSIT' } });
    check('⑤b 并发下分录也只有两条', entries === 2, String(entries));
  }

  // ── ⑥ 预置旧键 `交易号:0` 已入账单 ───────────────────────────────────────────
  const T6 = await mkTenant('legacy');
  const P6a = await mkPlayer(T6.id, 'p6a');
  const P6b = await mkPlayer(T6.id, 'p6b');
  const tx6 = addTx([{ to: P6a.address, value: u(5) }, { to: P6b.address, value: u(9) }]);
  // 旧扫链当年留下的单:键 `交易号:0`(经真实入账入口、不带回执 = 旧写法)
  const legacy6 = await creditCryptoTransfer({ network: NILE, token: TOKEN, txHash: tx6, logIndex: 0, toAddress: P6a.address, baseUnits: u(5), confirmations: nile.confirmations });
  check('⑥ 前置:旧键单入账', legacy6.status === 'credited', JSON.stringify(legacy6));
  await scan(T6.id);
  await resetCursor(T6.id);
  await scan(T6.id);
  {
    const os = await credited(tx6);
    check('⑥ 旧单对应的那笔不再入账(A 余额仍 5)', (await bal(T6.id, P6a.user.id)) === 500n && os.filter((o) => o.address === P6a.address).length === 1,
      `${brief(await ordersOf(tx6))} A=${await bal(T6.id, P6a.user.id)}`);
    check('⑥ 另一笔(当年被吞的)入账', (await bal(T6.id, P6b.user.id)) === 900n && os.some((o) => o.address === P6b.address && o.externalId === `${tx6}#1`),
      `B=${await bal(T6.id, P6b.user.id)}`);
  }
  // ⑥b 旧键填错下标(人工补记 `:2`)+ 同地址同金额两笔:旧单抵掉一笔,被吞的那笔补入账
  const P6c = await mkPlayer(T6.id, 'p6c');
  const tx6b = addTx([{ to: P6c.address, value: u(5) }, { to: P6c.address, value: u(5) }]);
  const legacy6b = await creditCryptoTransfer({ network: NILE, token: TOKEN, txHash: tx6b, logIndex: 2, toAddress: P6c.address, baseUnits: u(5), confirmations: nile.confirmations });
  check('⑥b 前置:填错下标的旧键单入账', legacy6b.status === 'credited', JSON.stringify(legacy6b));
  await rescan(T6.id, P6c.user.id, P6c.address);
  await rescan(T6.id, P6c.user.id, P6c.address);
  {
    const os = await credited(tx6b);
    check('⑥b 旧单抵一笔、另一笔补入账(共两张已入账单,余额 10,不是 15)', os.length === 2 && (await bal(T6.id, P6c.user.id)) === 1000n,
      `${brief(await ordersOf(tx6b))} bal=${await bal(T6.id, P6c.user.id)}`);
    check('⑥ 订单与分录同玩家、借贷相抵', (await Promise.all([...await credited(tx6), ...os].map(orderSound))).every(Boolean));
  }

  // ── ⑦ 被串过的旧单:整笔不入账 + 告警 ───────────────────────────────────────
  // 旧键时代的串单原样:A 租户最低额 10、B 租户 1,同一交易两笔各 5。A 先被扫到 → 低于最低额留痕单 `交易号:0`;
  // B 再被扫到 → 撞上那张单 → 钱记给 B(分录在 B 租户),单子却被改成「已入账」挂在 A 名下。按当年代码的写法直接落库复原。
  const T7a = await mkTenant('cor-a', { deposit: { minUsd: 10 } });
  const T7b = await mkTenant('cor-b');
  const P7a = await mkPlayer(T7a.id, 'p7a');
  const P7b = await mkPlayer(T7b.id, 'p7b');
  const tx7 = addTx([{ to: P7a.address, value: u(5) }, { to: P7b.address, value: u(5) }]);
  {
    const corrupted = await prisma.$transaction(async (tx) => {
      const userAcc = await getOrCreateAccount(tx, { tenantId: T7b.id, type: 'USER', currency: ACCOUNT_CURRENCY, userId: P7b.user.id });
      const extAcc = await getOrCreateAccount(tx, { tenantId: T7b.id, type: 'EXTERNAL', currency: ACCOUNT_CURRENCY });
      const entry = await postJournal(tx, {
        tenantId: T7b.id, type: 'DEPOSIT', reference: `${tx7}:0`, idempotencyKey: `deposit:chain:${NILE.toLowerCase()}:${tx7}:0`,
        metadata: { method: 'CRYPTO', network: NILE, txHash: tx7, logIndex: 0 },
        postings: [{ account: extAcc, amount: -500n }, { account: userAcc, amount: 500n }],
      });
      return tx.depositOrder.create({
        data: {
          tenantId: T7a.id, userId: P7a.user.id, method: 'CRYPTO', channel: NILE.toLowerCase(), externalId: `${tx7}:0`,
          status: 'CREDITED', address: P7a.address, network: NILE, tokenContract: TOKEN.contract, txHash: tx7, logIndex: 0,
          receivedBaseUnits: u(5), requestedCurrency: TOKEN.symbol, requestedAmount: '5', confirmations: nile.confirmations,
          creditedUsdCents: 500n, creditJournalId: entry.id, creditedAt: new Date(), paidAt: new Date(),
          metadata: { skipped: 'below_min', minUsdCents: '1000', receivedUsdCents: '500' },
        },
      });
    });
    const hooksBefore = hookBodies.length;
    await scan(T7b.id);
    await scan(T7a.id);
    const r7 = await rescan(T7b.id, P7b.user.id, P7b.address);
    const os = await credited(tx7);
    check('⑦ 被串过的旧单:整笔不自动入账(只剩那张旧单,B 不再多入一笔)', os.length === 1 && os[0].id === corrupted.id && (await bal(T7b.id, P7b.user.id)) === 500n,
      `${brief(await ordersOf(tx7))} B=${await bal(T7b.id, P7b.user.id)}`);
    check('⑦ A 那边也没有新入账', (await bal(T7a.id, P7a.user.id)) === 0n, String(await bal(T7a.id, P7a.user.id)));
    const alerted = hookBodies.slice(hooksBefore).some((b) => b.includes(tx7));
    check('⑦ 发了运维告警(正文带交易号)', alerted, `新告警 ${hookBodies.length - hooksBefore} 条`);
    const tally = r7.find((x) => x.network === NILE);
    check('⑦ 玩家重扫把它记成「其它跳过」,不说成「已入过账」', !!tally && tally.credited === 0 && tally.otherSkipped >= 1 && tally.alreadyCredited === 0, JSON.stringify(tally));
  }

  // ── ⑧ 回执拉取失败:不入账、游标不动;恢复后下一轮只入一次 ─────────────────────
  const T8 = await mkTenant('rcpt-fail');
  const P8 = await mkPlayer(T8.id, 'p8');
  const tx8 = addTx([{ to: P8.address, value: u(6) }]);
  chainTxs.get(tx8)!.failReceipt = true;
  await scan(T8.id);
  {
    const cursor = await prisma.chainCursor.findUnique({ where: { tenantId_network: { tenantId: T8.id, network: NILE } } });
    const st = await prisma.chainScanStatus.findUnique({ where: { tenantId_network: { tenantId: T8.id, network: NILE } } });
    check('⑧ 回执拉不到:不入账(也不按 交易号:0 入)', (await ordersOf(tx8)).length === 0 && (await bal(T8.id, P8.user.id)) === 0n, brief(await ordersOf(tx8)));
    check('⑧ 游标不动', cursor === null, `cursor=${cursor?.lastScannedBlock}`);
    check('⑧ 留痕记 error', st?.outcome === 'error', `${st?.outcome} ${st?.detail?.slice(0, 80)}`);
    chainTxs.get(tx8)!.failReceipt = false;
    await scan(T8.id);
    await scan(T8.id);
    const os = await credited(tx8);
    const cursor2 = await prisma.chainCursor.findUnique({ where: { tenantId_network: { tenantId: T8.id, network: NILE } } });
    check('⑧ 恢复后下一轮只入一次', os.length === 1 && (await bal(T8.id, P8.user.id)) === 600n, `${brief(await ordersOf(tx8))} bal=${await bal(T8.id, P8.user.id)}`);
    check('⑧ 恢复后游标推进', cursor2 !== null && Number(cursor2.lastScannedBlock) >= chainTxs.get(tx8)!.ts, `cursor=${cursor2?.lastScannedBlock}`);
  }

  // ── ⑨ 先小额后大额 ─────────────────────────────────────────────────────────
  const T9 = await mkTenant('small-first');
  const P9a = await mkPlayer(T9.id, 'p9a');
  const P9b = await mkPlayer(T9.id, 'p9b');
  const tx9 = addTx([{ to: P9a.address, value: u(0.5) }, { to: P9b.address, value: u(5) }]);
  await rescan(T9.id, P9a.user.id, P9a.address); // A 先被扫到(低于最低额 1)
  await rescan(T9.id, P9b.user.id, P9b.address);
  {
    const all = await ordersOf(tx9);
    const aOrders = all.filter((o) => o.userId === P9a.user.id);
    const bOrder = all.find((o) => o.status === 'CREDITED' && o.address === P9b.address && o.userId === P9b.user.id);
    const notesA = await prisma.notification.count({ where: { tenantId: T9.id, targetUserId: P9a.user.id, title: '充值到账' } });
    const cr = all.filter((o) => o.status === 'CREDITED');
    const shape = await Promise.all(cr.map(async (o) => `单挂=${o.userId === P9a.user.id ? 'A' : o.userId === P9b.user.id ? 'B' : '?'}/分录记=${(await journalUser(o.creditJournalId))?.userId === P9b.user.id ? 'B' : 'A或无'}`));
    check('⑨ A 的失败留痕单保持失败(改前:被 B 的钱改成已入账)', aOrders.length === 1 && aOrders[0].status === 'FAILED'
      && (aOrders[0].metadata as Record<string, unknown> | null)?.skipped === 'below_min',
      `A 的单:${aOrders.map((o) => `${o.status}:${o.externalId?.slice(-3)}`).join(',') || '无'} · 已入账单 ${shape.join(' ') || '无'}`);
    check('⑨ A 收不到「充值到账」通知', notesA === 0, `A 收到 ${notesA} 条`);
    check('⑨ B 正常入账:钱落在 B 自己名下的订单上(订单与分录同一玩家)', !!bOrder && await orderSound(bOrder) && (await bal(T9.id, P9b.user.id)) === 500n,
      `B 的单:${bOrder ? `${bOrder.externalId?.slice(-3)}` : '无'} · B=${await bal(T9.id, P9b.user.id)} · ${shape.join(' ')}`);
    check('⑨ A 一分没进', (await bal(T9.id, P9a.user.id)) === 0n, String(await bal(T9.id, P9a.user.id)));
  }
  // ⑨b 失败留痕单被别的钱命中(旧写法的键 `交易号:0`,如人工补记默认下标 0)→ 不改写它,也不入账
  {
    const T9b = await mkTenant('failed-keep');
    const Q1 = await mkPlayer(T9b.id, 'q1');
    const Q2 = await mkPlayer(T9b.id, 'q2');
    const txL = tronTx();
    const small = await creditCryptoTransfer({ network: NILE, token: TOKEN, txHash: txL, logIndex: 0, toAddress: Q1.address, baseUnits: u(0.5), confirmations: nile.confirmations });
    const big = await creditCryptoTransfer({ network: NILE, token: TOKEN, txHash: txL, logIndex: 0, toAddress: Q2.address, baseUnits: u(5), confirmations: nile.confirmations });
    const q1Order = await prisma.depositOrder.findFirst({ where: { txHash: txL, address: Q1.address } });
    const notesQ1 = await prisma.notification.count({ where: { tenantId: T9b.id, targetUserId: Q1.user.id, title: '充值到账' } });
    check('⑨b 前置:小额那笔留了失败单', small.status === 'skipped' && small.reason === 'below_min' && !!q1Order, JSON.stringify(small));
    check('⑨b 失败留痕单被别的钱命中 → 不改写(仍 FAILED)、不入账、不通知', q1Order?.status === 'FAILED' && big.status !== 'credited' && notesQ1 === 0
      && (await bal(T9b.id, Q2.user.id)) === 0n,
      `Q1 单=${q1Order?.status} · 结果=${JSON.stringify(big)} · Q1 通知 ${notesQ1} · Q2=${await bal(T9b.id, Q2.user.id)}`);
    alertKeys.push(`opsalert:deposit-chain-blocked:${NILE}:${txL}`);
  }

  // ── ⑩ 回归:单笔 TRON 充值照常入账 ─────────────────────────────────────────
  const T10 = await mkTenant('single');
  const P10 = await mkPlayer(T10.id, 'p10');
  const tx10 = addTx([{ to: P10.address, value: u(12) }]);
  await scan(T10.id);
  {
    const os = await credited(tx10);
    check('⑩ 单笔 TRON 充值入账一次', os.length === 1 && (await bal(T10.id, P10.user.id)) === 1200n, brief(await ordersOf(tx10)));
    check('⑩ 键 交易号#0、订单下标 0', os[0]?.externalId === `${tx10}#0` && os[0]?.logIndex === 0, `${os[0]?.externalId?.slice(-3)} li=${os[0]?.logIndex}`);
    check('⑩ 订单与分录同玩家、借贷相抵', os.length === 1 && await orderSound(os[0]));
  }

  // ── ⑪ 最低额调低后重扫:新键失败留痕单改成已入账(T8i 返修 r2)─────────────────
  // 低于最低额留下新键失败单 → 运营调低该租户最低额 → 玩家重扫 → 这笔入账一次(同一张单 FAILED → CREDITED,不另建);
  // 再重扫一次不多入账。捎带:同一交易里另一个玩家的那笔之后才被扫到 —— 不许因为上面那张「留着失败标记的已入账单」被当成串单整笔拦下。
  {
    const T11 = await mkTenant('min-lowered', { deposit: { minUsd: 10 } });
    const P11a = await mkPlayer(T11.id, 'p11a');
    const P11b = await mkPlayer(T11.id, 'p11b');
    const tx11 = addTx([{ to: P11a.address, value: u(5) }, { to: P11b.address, value: u(20) }]);
    await rescan(T11.id, P11a.user.id, P11a.address); // 最低额 10:A 的 5 留下新键失败单
    const failedA = (await ordersOf(tx11)).filter((o) => o.address === P11a.address);
    check('⑪ 前置:A 的 5 低于最低额 10,留一张新键失败单', failedA.length === 1 && failedA[0].status === 'FAILED' && failedA[0].externalId === `${tx11}#0`
      && (failedA[0].metadata as Record<string, unknown> | null)?.skipped === 'below_min', brief(failedA));
    await prisma.tenant.update({ where: { id: T11.id }, data: { config: { ...(T11.config as Record<string, unknown>), deposit: { minUsd: 1 } } } });
    invalidateLocalTenantCache(); // 后台改配置走 bumpTenantCache;本进程直接清本地缓存,不碰全平台共享的版本号
    const hooksBefore = hookBodies.length;
    const r1 = (await rescan(T11.id, P11a.user.id, P11a.address)).find((x) => x.network === NILE);
    const afterA = (await ordersOf(tx11)).filter((o) => o.address === P11a.address);
    check('⑪ 调低最低额后重扫:这笔入账一次(改前:新键失败单被当成已有着落直接跳过,永远入不了账)', (await bal(T11.id, P11a.user.id)) === 500n && r1?.credited === 1,
      `A=${await bal(T11.id, P11a.user.id)} · ${JSON.stringify(r1)} · ${brief(afterA)}`);
    check('⑪ 同一张单由 FAILED 改成 CREDITED,不另建', afterA.length === 1 && afterA[0].id === failedA[0]?.id && afterA[0].status === 'CREDITED' && await orderSound(afterA[0]), brief(afterA));
    await rescan(T11.id, P11a.user.id, P11a.address);
    const again = (await ordersOf(tx11)).filter((o) => o.address === P11a.address);
    const entriesA = await prisma.journalEntry.count({ where: { tenantId: T11.id, type: 'DEPOSIT' } });
    check('⑪ 再重扫一次不多入账(仍一张单、一条分录、余额 5)', again.length === 1 && again[0].status === 'CREDITED' && entriesA === 1 && (await bal(T11.id, P11a.user.id)) === 500n,
      `${brief(again)} · 分录 ${entriesA} · A=${await bal(T11.id, P11a.user.id)}`);
    const r2 = (await rescan(T11.id, P11b.user.id, P11b.address)).find((x) => x.network === NILE);
    const bOrders = (await ordersOf(tx11)).filter((o) => o.address === P11b.address && o.status === 'CREDITED');
    check('⑪ 同交易里 B 那笔之后才扫到:照常入账(不被当成串单整笔拦下)', bOrders.length === 1 && (await bal(T11.id, P11b.user.id)) === 2000n && await orderSound(bOrders[0]),
      `B=${await bal(T11.id, P11b.user.id)} · ${JSON.stringify(r2)} · ${brief(await ordersOf(tx11))}`);
    check('⑪ 全程没有这笔交易的运维告警', !hookBodies.slice(hooksBefore).some((b) => b.includes(tx11)), `新告警 ${hookBodies.length - hooksBefore} 条`);
  }

  // ── 收尾断言 ────────────────────────────────────────────────────────────────
  check('桩测量:列表响应里没有 event_index 键', listBodies.length > 0 && listBodies.every((b) => !b.includes('event_index')), `${listBodies.length} 份`);
  check('入账不多打链头:getnowblock 0 次', stubLog.filter((l) => l.path === 'getnowblock').length === 0, String(stubLog.filter((l) => l.path === 'getnowblock').length));
  check('非本地请求 0 次(L-209)', externalCalls.length === 0, externalCalls.join(' | '));

  console.log(failed ? '\nTRON 同一交易多笔入账 E2E:失败' : '\nTRON 同一交易多笔入账 E2E:全部通过');
  process.exitCode = failed;
}

runE2E(main, 'TRON 同一交易多笔入账 E2E');
