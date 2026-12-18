// 客服代玩家建单 + 同步点查 + `player_claim_unverified` 自愈判据 E2E(T19b,战役「对账优化」,D-597 / D-606)。
// 只连 betting_test;自建租户 + 自签会话。**链上与 SGPay 全用本地桩**:租户配置里的 RPC / SGPay 地址指向本进程起的
// HTTP 桩,点查真的走「读配置 → 真实只读件(`readPayoutTx` / `sgpayQueryDeposit`)→ 出站 → 翻译」整条路;
// 桩**按请求里的哈希 / 订单号**返回那一笔,不在桩里的一律「查不到」(不看入参一律回成功的桩不许出现)。
// HTTP 部分按 `BASE_URL` 打一个真在跑的实例(PLATFORM_ADMIN_HOST 置空);其余在本进程直接调服务层。
//
// 单独手跑:BASE_URL=http://localhost:3180 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-support-claim.ts
//
// ── 它证明什么(任务卡第 3 节 ①–⑫)─────────────────────────────────────────────────
// ① 加密 ①:建出 D01 ours_missing 严重单、来源 SUPPORT、去重键 = 系统构造函数算出的;系统随后跑 D01 撞同一笔 → 仍一张单。
// ② 系统先建过同一笔 → 客服代建返回那张 + 多一条笔记、单数不变;法币 ① 建出 D05:recheck: 单,系统先建过的并进那张。
// ③ ② 的三种(地址不对 / 金额不符 / 还没确认)各一条:单上写明是哪一种,对玩家的话各不相同。
// ④ ③ 与 ④ 两句话不相等(直接断言);④ 标「核不了」。  ⑤ ⓪ 我方已入账 → 不建单。
// ⑥ 重试:④ 的单桩改成功 → 扫一轮 → 转成系统单、原单自愈关且笔记写明转到哪张;「查不到」的单不点查不关;
//    满 72 小时 → 不再点查、写一条停止笔记;预算不够时下一轮取到不同的单(轮转)。
// ⑦ 自愈:我方后来入账 → 本卡的单自愈关;没有本卡前缀的 player_claim_unverified 单 → 扫描不碰。
// ⑧ 并发:两名操作员同时为同一哈希代建(一个点查成功、一个点查失败)→ 只有一张单,后完成的那次并进(返修 r1:点查在事务外,
//    两人可能各点查一次 —— 只读、无害;承重的是锁内复查)。
// ⑨ 限频:同一操作员第 31 张被拒(429 + 原因);另一名操作员不受影响。
// ⑩ 不动钱:每一段前后分录数、账户余额、订单状态逐一不变。
// ⑪ 隔离与权限:未登录 401;只有 deposits.view → 403 且页面没有按钮;别的租户同一哈希的单不会被并进来;
//    有 reportMissing 没 recon.manage 能建、不能关单;预置客服模板的角色能建。
// ⑫ 超时:桩挂起 12 秒 → 按 ④ 建单,接口在 8 秒 + 余量内返回;**点查挂起期间这笔的咨询锁没有被持有**(点查在事务外,返修 r1)。
//    客服看到的「核不了」说明是人话,原始报错只在差错单笔记里。
// 测量工具先验:喂错哈希 / 错网络 / 错订单号必须「查不到」。L-209:import 之后摘 key,拦截一切非本地请求,末尾断言 0 次。
//
// ── T8h-2(代建单三处修复,D-621 / D-623;租户 E,TRON 用 TronGrid 钱包接口本地桩 —— 回执真实形状,**不带 `event_index`**)──
// T① 「核不了」的代建单,后台重查判出清单外代币(EVM / TRON 各一张)→ 自愈关单:有笔记、有审计,不新建单,不动钱。
// T② 快照是清单外合约的系统「我方漏单」(TRON 走接口 / EVM 走服务层两种写法)→ 客服再报 → 不并入、不加笔记、不新建、
//    不关旧单、不点查,回「不收」话术。
// T③ TRON 已入账(我方单序号 0、这笔在回执里是第 2 条日志)且挂着一张 T8h-1 之前的误报单 → 客服报 → 回已入账,不并入、不点查。
// T③b 同一笔 TRON 交易打给两名玩家、只有另一名玩家那笔的已入账单(序号 0,恰好等于本玩家那笔的日志下标)→ 不许判「已入账」,
//    按「交易号 + 收款地址 + 合约」判出本玩家这笔没入账 → 建 ① 严重单;系统随后跑 D01 → 仍一张。
// T④ 同一笔只一张单(TRON 无序号):a 客服先建 ①、系统随后跑 D01 撞同一笔 → 仍一张(去重键与 D01 逐字相同);
//    b 系统 D01 先建 → 客服报 → 并入那张,不另建、不点查。
// T⑤ 回归:清单内、确实没入账 → 照旧建严重单(T④a);原 ②(并入不点查)保持绿。
// T⑥ 隔离:别的租户同一哈希挂着清单外误报单 → 不影响本租户(照旧建自己的单);未登录 / 无权限沿用 ⑪。
// T 测量工具先验:TRON 桩喂错哈希 / 错链 → 查不到;收款地址不是该玩家的 → 地址不对;桩响应里没有 `event_index`。
//
// ── T41(走查前修复第 5 条,口径指挥官定)──────────────────────────────────────────────
// 低于最低充值额的一笔(真实入账路径 `creditCryptoTransfer` 按规则留痕、不入账)被客服代建 → 结论「低于最低充值额,
// 按规则不入账」、对玩家那句不承诺退回或补入、说明里有这笔金额与当时的最低额、**不建任何差错单**(与 D01 勾对判「一致、
// 不建单」同一口径)。对照(测量工具先验):同一金额、同样 FAILED、但**不是**低于最低额留痕的单 → 照旧 ① 建严重单。
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { encryptSecret } from '../src/lib/secretBox';
import { creditCryptoTransfer } from '../src/lib/deposits';
import { formatBaseUnits } from '../src/lib/fundsMath';
import { formatUsdCents } from '../src/lib/money';
import { recordRun, recordObservation } from '../src/lib/reconEvidence';
import { tenantDayStr } from '../src/lib/reconEvidenceSpec';
import { dimensionOf as chainDimensionOf } from '../src/lib/chainEvidenceSpec';
import { runD01ForTenantNetwork } from '../src/lib/cryptoRecon';
import { d01DedupeKeyForChainFact } from '../src/lib/cryptoReconSpec';
import { d05RecheckDedupeKey } from '../src/lib/fiatReconSpec';
import { openOrRecur } from '../src/lib/reconExceptions';
import { selfHealOpenExceptions } from '../src/lib/reconExceptionEscalate';
import { reportMissingDeposit, SupportClaimError, type SupportClaimInput } from '../src/lib/reconExceptionSupportClaim';
import {
  SUPPORT_CLAIM_CONCLUSIONS, SUPPORT_CLAIM_DEDUPE_PREFIX, SUPPORT_CLAIM_RETRY_STOPPED_NOTE, SUPPORT_CLAIM_RATE_LIMIT_PER_HOUR,
  parseSupportClaimRecord, supportClaimSnapshots, LOOKUP_FAILED_DETAIL_CHAIN,
} from '../src/lib/reconExceptionSupportClaimSpec';
import { networkConfig } from '../src/lib/networks';
import { tronToHex20 } from '../src/lib/tronRead';
import { tronFactKey } from '../src/lib/chainEvidence';
import { ethers } from 'ethers';
import { DEFAULT_ROLE_TEMPLATES } from '../src/lib/permissions';
import { runE2E, trackTenant, purgeTenants, countTenantRows, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

// ── L-209:import 全部完成之后才摘 key、装拦截(fetch 与 ethers 走的 http/https 都拦)────────────
const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY'] as const;
const savedKeys: Record<string, string | undefined> = {};
for (const k of KEY_ENVS) { savedKeys[k] = process.env[k]; delete process.env[k]; }
const savedAllowLocal = process.env.SGPAY_E2E_ALLOW_LOCAL;
process.env.SGPAY_E2E_ALLOW_LOCAL = '1'; // 只放行回环地址(sgpay.ts 的出站闸),本进程内
const externalCalls: string[] = [];
const LOCAL = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/;
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!LOCAL.test(new URL(url).hostname)) {
    externalCalls.push(url.replace(/\?.*$/, '?…'));
    throw new Error('E2E 拦截:不许发非本地请求');
  }
  return origFetch(input, init);
}) as typeof fetch;
type ReqFn = typeof http.request;
function guardRequest(mod: { request: ReqFn }, proto: string) {
  const orig = mod.request.bind(mod) as (...a: unknown[]) => http.ClientRequest;
  (mod as { request: unknown }).request = (...args: unknown[]) => {
    const a0 = args[0];
    const host = typeof a0 === 'string' ? new URL(a0).hostname : a0 instanceof URL ? a0.hostname : String((a0 as { hostname?: string; host?: string })?.hostname ?? (a0 as { host?: string })?.host ?? '');
    if (!LOCAL.test(host.replace(/:\d+$/, ''))) {
      externalCalls.push(`${proto}//${host}`);
      throw new Error('E2E 拦截:不许发非本地请求');
    }
    return orig(...args);
  };
  return orig;
}
const origHttpReq = http.request;
const origHttpsReq = https.request;
guardRequest(http as unknown as { request: ReqFn }, 'http:');
guardRequest(https as unknown as { request: ReqFn }, 'https:');

const BASE = process.env.BASE_URL ?? 'http://localhost:3180';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const rnd = (n: number) => crypto.randomBytes(n).toString('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

const ARB = 'ARBITRUM_SEPOLIA' as const;
const ETH = 'ETHEREUM' as const;
const CFG = networkConfig(ARB);
const TOKEN = CFG.payoutToken ?? CFG.tokens[0];

// ── 链上桩(JSON-RPC,按网络分路径:/ARB、/ETH)────────────────────────────────────
const CHAIN_ID = '0x66eee';
const HEAD = 100_000;
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const lc = (s: string) => s.toLowerCase();
const hexN = (n: number | bigint) => `0x${BigInt(n).toString(16)}`;
const pad = (addr: string) => `0x${lc(addr).replace(/^0x/, '').padStart(64, '0')}`;
const word = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}`;
const blockHash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
type Mode = 'ok' | 'fail' | 'hang' | 'first-ok-then-fail';
interface StubTx { confirmations: number; transfers: { from: string; to: string; amount: bigint; token?: string }[]; mode: Mode; calls: number }
const chain: Record<string, Map<string, StubTx>> = { ARB: new Map(), ETH: new Map() };
const receiptCalls: string[] = []; // `<网络>:<哈希>`,每次按哈希读回执记一条
function receipt(net: string, hash: string): unknown {
  const t = chain[net]?.get(lc(hash));
  if (!t) return null; // 桩里没有这笔 = 链上查不到
  const block = HEAD - t.confirmations + 1;
  return {
    transactionHash: hash, blockHash: blockHash(block), blockNumber: hexN(block), transactionIndex: '0x0',
    from: t.transfers[0]?.from ?? `0x${'0'.repeat(40)}`, to: TOKEN.contract, contractAddress: null,
    gasUsed: '0xc350', cumulativeGasUsed: '0xc350', effectiveGasPrice: '0x3b9aca00', logsBloom: `0x${'00'.repeat(256)}`, status: '0x1', type: '0x2',
    logs: t.transfers.map((x, i) => ({
      address: x.token ?? TOKEN.contract, blockHash: blockHash(block), blockNumber: hexN(block), data: word(x.amount), logIndex: hexN(i), removed: false,
      topics: [TRANSFER_TOPIC, pad(x.from), pad(x.to)], transactionHash: hash, transactionIndex: '0x0',
    })),
  };
}
function startChainStub(): Promise<{ url: string; server: http.Server }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const net = (req.url ?? '').replace(/^\//, '').split('/')[0];
        const parsed = JSON.parse(body || '{}') as { method: string; params?: unknown[]; id: unknown } | { method: string; params?: unknown[]; id: unknown }[];
        const reqs = Array.isArray(parsed) ? parsed : [parsed];
        let delay = 0;
        const replies = reqs.map((r) => {
          if (r.method === 'eth_chainId') return { jsonrpc: '2.0', id: r.id, result: CHAIN_ID };
          if (r.method === 'eth_blockNumber') return { jsonrpc: '2.0', id: r.id, result: hexN(HEAD) };
          if (r.method === 'eth_getTransactionReceipt') {
            const hash = String((r.params ?? [])[0]);
            receiptCalls.push(`${net}:${lc(hash)}`);
            const t = chain[net]?.get(lc(hash));
            if (t) {
              t.calls += 1;
              if (t.mode === 'fail' || (t.mode === 'first-ok-then-fail' && t.calls > 1)) {
                return { jsonrpc: '2.0', id: r.id, error: { code: -32000, message: '节点故障(桩模拟):eth_getTransactionReceipt 暂时不可用' } };
              }
              if (t.mode === 'hang') delay = Math.max(delay, 12_000);
              if (t.mode === 'first-ok-then-fail') delay = Math.max(delay, 800);
            }
            return { jsonrpc: '2.0', id: r.id, result: receipt(net, hash) };
          }
          return { jsonrpc: '2.0', id: r.id, error: { code: -32601, message: `桩不认识 ${r.method}` } };
        });
        const send = () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(Array.isArray(parsed) ? replies : replies[0])); };
        if (delay) setTimeout(send, delay); else send();
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }));
  });
}

// ── TRON 桩(T8h-2):TronGrid 钱包接口,按**链前缀 + 交易号**返回那一笔的回执 ─────────────────────────
// 形状照真实 `/wallet/gettransactioninfobyid`:`log[].address` 是 20 字节 hex、`topics` 不带 0x、`data` 64 位 hex;
// **没有 `event_index`**(那是 TRC20 历史接口的字段,真实响应里也没有)。不在桩里的哈希 → `{}`(真实 TronGrid 同样);
// 链前缀不认识 → 404。`fail` = 非 2xx(点查翻成「核不了」)。
const TRON_HEAD = 60_000_000;
const TRON_TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)').toLowerCase().replace(/^0x/, '');
interface TronStubLog { from: string; to: string; contract: string; amount: bigint }
interface TronStubTx { confirmations: number; logs: TronStubLog[]; mode: 'ok' | 'fail'; calls: number }
const tronChain: Record<string, Map<string, TronStubTx>> = { nile: new Map(), tron: new Map() };
const tronCalls: string[] = []; // `<链前缀>:<哈希>`
const tronBodies: string[] = []; // 回给点查的响应原文(测量工具先验:不许带 event_index)
const h20 = (b58: string) => tronToHex20(b58) ?? '';
function startTronStub(): Promise<{ url: string; server: http.Server }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        const m = (req.url ?? '').match(/^\/([a-z]+)(\/.*)$/);
        const net = m?.[1] ?? '';
        const path = m?.[2] ?? '';
        const txs = tronChain[net];
        if (!txs) { res.statusCode = 404; res.end('{}'); return; }
        if (path === '/wallet/getnowblock') { res.end(JSON.stringify({ block_header: { raw_data: { number: TRON_HEAD } } })); return; }
        if (path !== '/wallet/gettransactioninfobyid') { res.statusCode = 404; res.end('{}'); return; }
        const value = String((JSON.parse(body || '{}') as { value?: string }).value ?? '');
        tronCalls.push(`${net}:${value}`);
        const t = txs.get(value);
        if (!t) { res.end('{}'); return; }
        t.calls += 1;
        if (t.mode === 'fail') { res.statusCode = 503; res.end('{"Error":"桩模拟:节点暂时不可用"}'); return; }
        const out = JSON.stringify({
          id: value, blockNumber: TRON_HEAD - t.confirmations + 1, blockTimeStamp: Date.now(), receipt: { result: 'SUCCESS' },
          log: t.logs.map((l) => ({
            address: h20(l.contract),
            topics: [TRON_TRANSFER_TOPIC, h20(l.from).padStart(64, '0'), h20(l.to).padStart(64, '0')],
            data: l.amount.toString(16).padStart(64, '0'),
          })),
        });
        tronBodies.push(out);
        res.end(out);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }));
  });
}
/** 合法的 TRON base58 地址(带校验和)。 */
function tronAddr(): string {
  const payload = Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(20)]);
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
  return ethers.encodeBase58(Buffer.concat([payload, sha(sha(payload)).subarray(0, 4)]));
}

// ── SGPay 桩:按 order_no 返回那一张单;不在桩里 = 10117 查无此单 ─────────────────────
const sgOrders = new Map<string, { status: 'inprogress' | 'succeeded' | 'failed'; actual: string; no: string }>();
const sgCalls: string[] = [];
function startSgStub(): Promise<{ base: string; server: http.Server }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        const send = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
        const orderNo = String(body.order_no ?? '');
        if (req.url === '/api/v3/deposits/query') {
          sgCalls.push(orderNo);
          const o = sgOrders.get(orderNo);
          if (!o) return send({ code: 10117, message: '订单不存在' });
          return send({ code: 200, message: 'OK', data: { mid: body.mid, no: o.no, order_no: orderNo, amount: '100.00', actual_amount: o.actual, fee: '', status: o.status, sign: 'stub' } });
        }
        send({ code: -9999, message: 'unknown path' });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }));
  });
}

// ── 会话 / HTTP ─────────────────────────────────────────────────────────────
async function seedOperator(tenantId: string, perms: string[], tag: string, stamp: number) {
  const s = `${stamp}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t19b-${tag}-${s}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t19b-${tag}-${s}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T19b ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex'); // 只进内存与 Cookie 头,不打印
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}
interface ReportJson { outcome: string; conclusion: string | null; playerReply: string; detail: string; exception: { id: string; kind: string; status: string } | null }
async function post(token: string | null, path: string, body: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.cookie = `${COOKIE}=${token}`;
  const t0 = Date.now();
  const r = await fetch(`${BASE}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await r.text();
  let json: { ok?: boolean; data?: ReportJson; error?: string } = {};
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: r.status, text, json, ms: Date.now() - t0 };
}
async function get(token: string | null, path: string) {
  const headers: Record<string, string> = {};
  if (token) headers.cookie = `${COOKIE}=${token}`;
  const r = await fetch(`${BASE}${path}`, { headers });
  return { status: r.status, text: await r.text() };
}

// ── 不动钱的快照 ────────────────────────────────────────────────────────────
/** 另一条连接上看:这把咨询锁(`pg_advisory_xact_lock(hashtextextended(key, 0))`)此刻有没有人持有。 */
async function advisoryHeld(key: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*)::bigint AS n
    FROM pg_locks l, (SELECT hashtextextended(${key}, 0) AS k) h
    WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
      AND l.classid = ((h.k >> 32) & 4294967295)::oid AND l.objid = (h.k & 4294967295)::oid`;
  return Number(rows[0]?.n ?? 0);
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
  onCleanup('还原平台第三方 key、出站拦截与本地放行开关(不打印)', async () => {
    globalThis.fetch = origFetch;
    (http as unknown as { request: ReqFn }).request = origHttpReq;
    (https as unknown as { request: ReqFn }).request = origHttpsReq;
    for (const k of KEY_ENVS) { if (savedKeys[k] !== undefined) process.env[k] = savedKeys[k]; else delete process.env[k]; }
    if (savedAllowLocal === undefined) delete process.env.SGPAY_E2E_ALLOW_LOCAL; else process.env.SGPAY_E2E_ALLOW_LOCAL = savedAllowLocal;
  });
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const chainStub = await startChainStub();
  const sgStub = await startSgStub();
  const tronStub = await startTronStub();
  onCleanup('关掉本地桩', async () => {
    chainStub.server.closeAllConnections(); chainStub.server.close(); sgStub.server.closeAllConnections(); sgStub.server.close();
    tronStub.server.closeAllConnections(); tronStub.server.close();
  });

  const stamp = Date.now();
  const today = tenantDayStr(new Date(), 0);
  const CHAIN_DIM = chainDimensionOf(ARB);
  const mkTenant = async (tag: string, mid: string) => {
    const t = await prisma.tenant.create({
      data: {
        slug: `e2e-t19b-${tag}-${stamp}`, name: `T19b 客服代建单 E2E · ${tag}`, status: 'ACTIVE',
        config: {
          timezone: 0,
          custody: {
            enabled: [ARB], evm: { verified: true },
            rpc: {
              [ARB]: encryptSecret(`${chainStub.url}/ARB`), [ETH]: encryptSecret(`${chainStub.url}/ETH`),
              NILE: encryptSecret(`${tronStub.url}/nile`), TRON: encryptSecret(`${tronStub.url}/tron`),
            },
          },
          fiatPay: { sgpay: { enabled: true, apiBase: sgStub.base, mid, apiKey: encryptSecret('e2e-t19b-api-key-01'), signKey: encryptSecret('e2e-t19b-sign-key-02'), rates: { CNY: '7.20' }, callbackIps: [], channels: [] } },
        },
      },
    });
    trackTenant(t.id);
    return t;
  };
  const tA = await mkTenant('a', `t19bA${stamp}`);
  const tB = await mkTenant('b', `t19bB${stamp}`);
  const tC = await mkTenant('c', `t19bC${stamp}`); // 预算轮转专用
  const tD = await mkTenant('d', `t19bD${stamp}`); // 72 小时截止专用
  const tE = await mkTenant('e', `t19bE${stamp}`); // T8h-2 专用
  const all = [tA.id, tB.id, tC.id, tD.id, tE.id];
  onCleanup('删本卡限频计数(平台级表,按键前缀)', async () => {
    await prisma.rateWindow.deleteMany({ where: { OR: all.map((id) => ({ key: { startsWith: `recon-support-claim:${id}:` } })) } });
  });

  const csTpl = DEFAULT_ROLE_TEMPLATES.find((t) => t.name === '客服')!.permissions;
  check('前置:预置「客服」模板带 deposits.view 与 deposits.reportMissing(PO 定 B,D-606)', csTpl.includes('deposits.view') && csTpl.includes('deposits.reportMissing'), j(csTpl));
  check('前置:预置「客服」模板没有 recon.manage', !csTpl.includes('recon.manage'));
  const cs = await seedOperator(tA.id, [...csTpl], 'cs', stamp);
  const cs2 = await seedOperator(tA.id, [...csTpl], 'cs2', stamp);
  const csRL = await seedOperator(tA.id, [...csTpl], 'cs-rl', stamp);
  const viewOnly = await seedOperator(tA.id, ['deposits.view'], 'view', stamp);
  const csB = await seedOperator(tB.id, [...csTpl], 'cs-b', stamp);
  const csC = await seedOperator(tC.id, [...csTpl], 'cs-c', stamp);
  const csD = await seedOperator(tD.id, [...csTpl], 'cs-d', stamp);

  const mkUser = (tenantId: string, tag: string) => prisma.user.create({ data: { tenantId, username: `t19b-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const pA = await mkUser(tA.id, 'pa');
  const pA2 = await mkUser(tA.id, 'pa2');
  const pB = await mkUser(tB.id, 'pb');
  const pC = await mkUser(tC.id, 'pc');
  const pD = await mkUser(tD.id, 'pd');
  const addrA = `0x${rnd(20)}`;
  const addrB = `0x${rnd(20)}`;
  const addrC = `0x${rnd(20)}`;
  const addrD = `0x${rnd(20)}`;
  for (const [tenantId, userId, address] of [[tA.id, pA.id, addrA], [tB.id, pB.id, addrB], [tC.id, pC.id, addrC], [tD.id, pD.id, addrD]] as const) {
    await prisma.depositAddress.create({ data: { tenantId, userId, family: 'EVM', address } });
  }
  const payer = `0x${rnd(20)}`;
  const H = () => `0x${rnd(32)}`;
  const put = (hash: string, to: string, amount: bigint, over: Partial<StubTx> = {}, net = 'ARB') =>
    chain[net].set(lc(hash), { confirmations: CFG.confirmations, transfers: [{ from: payer, to, amount }], mode: 'ok', calls: 0, ...over });
  const cryptoIn = (player: string, txHash: string, extra: Partial<Extract<SupportClaimInput, { method: 'crypto' }>> = {}): SupportClaimInput =>
    ({ method: 'crypto', player, network: ARB, txHash, ...extra });
  const svc = (op: { op: { id: string; email: string; tenantId: string | null } }, input: SupportClaimInput) =>
    reportMissingDeposit({ tenantId: op.op.tenantId!, operatorId: op.op.id, operatorLabel: op.op.email, input });
  const excsByHash = (tenantId: string, hash: string) => prisma.reconException.findMany({ where: { tenantId, chainRef: { in: [hash, lc(hash)] } }, orderBy: { firstSeenAt: 'asc' } });
  const notesOf = (id: string) => prisma.reconExceptionNote.findMany({ where: { exceptionId: id }, orderBy: { createdAt: 'asc' } });

  // ⑤ 的夹具(真实入账路径)放在「不动钱」第一段开始之前
  const tx8 = H();
  const c8 = await creditCryptoTransfer({ network: ARB, token: TOKEN, txHash: tx8, logIndex: 0, toAddress: addrA, baseUnits: 7_000_000n, confirmations: CFG.confirmations });
  check('前置:⑤ 真实入账路径入账成功', c8.status === 'credited', j(c8));
  // 法币单:F1 过期(通道成功)· F2 过期(系统已先建过 D05 单)· F9 过期(通道查无)
  const mkFiat = (tag: string) => prisma.depositOrder.create({
    data: {
      tenantId: tA.id, userId: pA.id, method: 'FIAT', channel: 'sgpay', status: 'EXPIRED', requestedCurrency: 'CNY', requestedAmount: '100',
      creditedUsdCents: 0n, externalId: `t19bA${stamp}:SG${tag}${stamp}`, expiresAt: new Date(),
    },
  });
  const F1 = await mkFiat('1');
  const F2 = await mkFiat('2');
  const F9 = await mkFiat('9');
  sgOrders.set(F1.id, { status: 'succeeded', actual: '100.00', no: `SG1${stamp}` });
  sgOrders.set(F2.id, { status: 'succeeded', actual: '100.00', no: `SG2${stamp}` });
  const { exception: sysF2 } = await openOrRecur({
    tenantId: tA.id, source: 'SYSTEM', dimension: 'D05', kind: 'ours_missing', dedupeKey: d05RecheckDedupeKey('ours_missing', F2.id), orderId: F2.id,
    oursSnapshot: {}, theirsSnapshot: {}, actor: null, actorLabel: '系统(D05 法币逐笔复核)',
  });
  // B 租户:同一哈希 tx15 上它自己有一张未关闭单(⑪ 隔离)
  const tx15 = H();
  const { exception: excB } = await openOrRecur({
    tenantId: tB.id, source: 'SYSTEM', dimension: 'D01', kind: 'status_diff', dedupeKey: `t19b-${stamp}-b`, oursSnapshot: {}, theirsSnapshot: {},
    chainRef: tx15, playerId: pB.id, windowDay: today, actor: null, actorLabel: '系统',
  });
  // T41 的夹具(真实入账路径留痕 + 一张普通失败单)同样放在「不动钱」第一段开始之前
  const txBM = H();
  const bmUnits = 10n ** BigInt(TOKEN.decimals) / 2n; // 0.5 个币
  const cBM = await creditCryptoTransfer({ network: ARB, token: TOKEN, txHash: txBM, logIndex: 0, toAddress: addrA, baseUnits: bmUnits, confirmations: CFG.confirmations });
  check('前置:T41 真实入账路径把 0.5 个币判「低于最低额」、不入账', cBM.status === 'skipped' && (cBM as { reason?: string }).reason === 'below_min', j(cBM));
  const bmOrder = await prisma.depositOrder.findFirst({ where: { tenantId: tA.id, txHash: txBM } });
  const bmMeta = (bmOrder?.metadata ?? {}) as Record<string, unknown>;
  check('前置:T41 留痕单是 FAILED + metadata.skipped = below_min,记着当时最低额', bmOrder?.status === 'FAILED' && bmMeta.skipped === 'below_min' && typeof bmMeta.minUsdCents === 'string', j(bmMeta));
  const txPF = H();
  await prisma.depositOrder.create({
    data: {
      tenantId: tA.id, userId: pA.id, method: 'CRYPTO', channel: ARB.toLowerCase(), status: 'FAILED', address: addrA, network: ARB,
      tokenContract: TOKEN.contract, txHash: txPF, logIndex: 0, receivedBaseUnits: bmUnits, requestedCurrency: TOKEN.symbol,
      requestedAmount: formatBaseUnits(bmUnits, TOKEN.decimals), externalId: `${txPF}:0`, metadata: { note: 'T41 对照:普通失败单,不是低于最低额留痕' },
    },
  });
  const moneyP1 = await moneySnapshot(all);

  // ══ ⑪ 权限与页面 ═══════════════════════════════════════════════════════════
  console.log('⑪ 权限');
  const tx1 = H();
  put(tx1, addrA, 25_000_000n);
  const r401 = await post(null, '/api/admin/reconciliation/trace/report', { method: 'crypto', player: pA.username, network: ARB, txHash: tx1 });
  check('⑪ 未登录 → 401', r401.status === 401, `${r401.status}`);
  const r403 = await post(viewOnly.token, '/api/admin/reconciliation/trace/report', { method: 'crypto', player: pA.username, network: ARB, txHash: tx1 });
  check('⑪ 只有 deposits.view、没有 deposits.reportMissing → 403', r403.status === 403, `${r403.status}`);
  check('⑪ 被拒的请求没有点查、没有建单', !receiptCalls.includes(`ARB:${lc(tx1)}`) && (await excsByHash(tA.id, tx1)).length === 0);
  const pageView = await get(viewOnly.token, '/admin/reconciliation/trace');
  const pageCs = await get(cs.token, '/admin/reconciliation/trace');
  check('⑪ 页面:只有 deposits.view 的人看不到「代玩家建单」按钮', pageView.status === 200 && !pageView.text.includes('代玩家建单'), `${pageView.status}`);
  check('⑪ 页面:预置客服模板的人看得到按钮', pageCs.status === 200 && pageCs.text.includes('代玩家建单'), `${pageCs.status}`);

  // ══ ① 加密 ①(HTTP,预置客服模板身份)═══════════════════════════════════════
  console.log('① 加密 ①');
  const r1 = await post(cs.token, '/api/admin/reconciliation/trace/report', { method: 'crypto', player: pA.username, network: ARB, txHash: tx1.toUpperCase().replace('0X', '0x'), claimedAmount: '25' });
  check('① 预置客服模板(没有 recon.manage)能建:200', r1.status === 200 && r1.json.ok === true, r1.text.slice(0, 300));
  const e1s = await excsByHash(tA.id, tx1);
  const e1 = e1s[0];
  const key1 = d01DedupeKeyForChainFact('ours_missing', ARB, { txHash: lc(tx1), logIndex: 0, factKey: `${lc(tx1)}:0` });
  check('① 建出一张 D01 ours_missing 严重单、来源 SUPPORT', e1s.length === 1 && e1.dimension === 'D01' && e1.kind === 'ours_missing' && e1.severity === 'CRITICAL' && e1.source === 'SUPPORT', j(e1s.map((e) => [e.dimension, e.kind, e.severity, e.source])));
  check('① 去重键 = 系统构造函数 d01DedupeKeyForChainFact 算出来的', e1?.dedupeKey === key1, `${e1?.dedupeKey} vs ${key1}`);
  check('① 接口返回结论 ① 与「已确认收到,正在为您处理」、单号', r1.json.data?.conclusion === 'confirmed_missing' && r1.json.data?.playerReply === '已确认收到,正在为您处理' && r1.json.data?.exception?.id === e1?.id, j(r1.json.data));
  const n1 = e1 ? await notesOf(e1.id) : [];
  check('① 单上第一条系统笔记的作者是操作员,并有「客服代玩家反馈」笔记', n1[0]?.authorId === cs.op.id && n1.some((n) => n.body.startsWith(`客服代玩家反馈:${cs.op.email}`)), j(n1.map((n) => n.body)));
  const aud1 = await prisma.auditLog.findMany({ where: { tenantId: tA.id, targetId: e1?.id ?? '-', action: 'recon.exception.support_reported' } });
  check('① 记了一条「客服代玩家报充值未到账(建单)」审计', aud1.length === 1 && aud1[0].actorLabel === cs.op.email, `${aud1.length}`);
  const tr1 = await get(cs.token, `/api/admin/reconciliation/trace?type=hash&q=${tx1}`);
  check('① 资金追踪时间线里出现这张单', tr1.status === 200 && tr1.text.includes(`exception:${e1?.id}`), `${tr1.status}`);

  // ══ ② 系统已先建过同一笔(D01)· 并跑系统 D01 撞 ① 那一笔 ═════════════════════════
  console.log('② 并进系统单 / 系统随后撞同一笔');
  const tx2 = H();
  put(tx2, addrA, 3_000_000n);
  await recordRun({
    tenantId: tA.id, dimension: CHAIN_DIM, windowDate: today, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: new Date(), finishedAt: new Date(),
  });
  // tx8(⑤ 已入账那笔)也给一条观测:否则系统 D01 会把它判成「我方有对方无」建单,⑤ 就被并进那张而不是走 ⓪。
  for (const [h, v] of [[tx1, '25000000'], [tx2, '3000000'], [tx8, '7000000']] as const) {
    await recordObservation({
      tenantId: tA.id, dimension: CHAIN_DIM, windowDate: today, sourceKind: 'SAME_SOURCE', factKey: `${lc(h)}:0`,
      raw: { transactionHash: h, logIndex: 0, from: payer, to: addrA, value: v, blockNumber: 1, token: TOKEN.symbol },
    });
  }
  const pointQueryStub = async (a: { txHash: string; logIndex: number | null; receivedBaseUnits: bigint }) => {
    const t = chain.ARB.get(lc(a.txHash));
    if (!t || a.logIndex === null) return { found: false as const };
    const x = t.transfers[a.logIndex];
    return x ? { found: true as const, equalAmount: x.amount === a.receivedBaseUnits } : { found: false as const };
  };
  await runD01ForTenantNetwork(tA, ARB, today, { pointQuery: pointQueryStub, opsAlertFn: async () => undefined });
  const e1after = await excsByHash(tA.id, tx1);
  check('① 系统随后跑 D01 撞同一笔 → 仍是一张单(复现计数 +1)', e1after.length === 1 && e1after[0].id === e1?.id && e1after[0].seenCount === 2, j(e1after.map((e) => [e.id, e.seenCount])));
  const e2sys = await excsByHash(tA.id, tx2);
  check('② 前置:系统 D01 先建了 tx2 的 ours_missing', e2sys.length === 1 && e2sys[0].source === 'SYSTEM' && e2sys[0].kind === 'ours_missing', j(e2sys.map((e) => [e.source, e.kind])));
  const notes2Before = e2sys[0] ? (await notesOf(e2sys[0].id)).length : -1;
  const callsBefore2 = receiptCalls.length;
  const r2 = await svc(cs, cryptoIn(pA.username, tx2));
  const e2after = await excsByHash(tA.id, tx2);
  check('② 客服代建 → 返回系统那张单(并进)、单数不变', r2.outcome === 'merged' && r2.exception?.id === e2sys[0]?.id && e2after.length === 1, j({ outcome: r2.outcome, id: r2.exception?.id }));
  check('② 那张单多一条「客服代玩家反馈」笔记,且并进时没有点查', (await notesOf(e2sys[0].id)).length === notes2Before + 1 && receiptCalls.length === callsBefore2);
  check('② 并进系统 ours_missing 单 → 对玩家说 ① 那一句', r2.playerReply === SUPPORT_CLAIM_CONCLUSIONS.confirmed_missing.playerReply, r2.playerReply);
  check('② 并进记一条「并进已有差错单」审计', (await prisma.auditLog.count({ where: { tenantId: tA.id, targetId: e2sys[0].id, action: 'recon.exception.support_merged' } })) === 1);

  console.log('② 法币 ①');
  const rF1 = await svc(cs, { method: 'fiat', player: pA.username, orderRef: F1.id });
  const eF1 = await prisma.reconException.findMany({ where: { tenantId: tA.id, orderId: F1.id } });
  check('② 法币 ①:建出 D05 ours_missing 严重单,去重键 = d05RecheckDedupeKey,来源 SUPPORT,差额 = −实付',
    eF1.length === 1 && eF1[0].dimension === 'D05' && eF1[0].kind === 'ours_missing' && eF1[0].dedupeKey === d05RecheckDedupeKey('ours_missing', F1.id)
      && eF1[0].source === 'SUPPORT' && eF1[0].severity === 'CRITICAL' && eF1[0].diffMinor === -10_000n && rF1.outcome === 'created',
    j(eF1.map((e) => [e.dimension, e.kind, e.dedupeKey, e.source, e.diffMinor])));
  check('② 法币 ①:SGPay 桩收到按我方单号的查单', sgCalls.includes(F1.id));
  const rF1ByNo = await svc(cs2, { method: 'fiat', player: pA.username, orderRef: `SG1${stamp}`.replace(`SG1${stamp}`, `t19bA${stamp}:SG1${stamp}`) });
  check('② 法币:同一张单换通道单号再报 → 并进同一张,不另建', rF1ByNo.outcome === 'merged' && rF1ByNo.exception?.id === eF1[0]?.id && (await prisma.reconException.count({ where: { tenantId: tA.id, orderId: F1.id } })) === 1, j(rF1ByNo.outcome));
  const nF2 = (await notesOf(sysF2.id)).length;
  const rF2 = await svc(cs, { method: 'fiat', player: pA.username, orderRef: F2.id });
  check('② 法币:系统已先建过 D05:recheck: 那张 → 并进那张、加一条笔记、单数不变',
    rF2.outcome === 'merged' && rF2.exception?.id === sysF2.id && (await notesOf(sysF2.id)).length === nF2 + 1 && (await prisma.reconException.count({ where: { tenantId: tA.id, orderId: F2.id } })) === 1,
    j({ outcome: rF2.outcome, id: rF2.exception?.id }));

  // ══ 测量工具先验:喂错承重入参 → 查不到 ═════════════════════════════════════════
  console.log('测量工具先验');
  const wrongHash = `${tx1.slice(0, -1)}${tx1.endsWith('0') ? '1' : '0'}`;
  const rWH = await svc(cs2, cryptoIn(pA2.username, wrongHash));
  check('桩:喂错一位的哈希 → ③ 查不到', rWH.conclusion === 'not_found', j(rWH.conclusion));
  // 用一笔**只在 ARB 桩里有**、本租户还没有任何单的哈希,按 ETHEREUM 报:必须真的去问了 /ETH 且查不到
  // (不能拿 tx1 —— tx1 已有未关闭单,会在点查之前就并进,断言就空了)。
  const txNet = H();
  put(txNet, addrA, 1_500_000n);
  const rWN = await svc(cs2, { method: 'crypto', player: pA.username, network: ETH, txHash: txNet });
  check('桩:只在 ARBITRUM_SEPOLIA 上有的哈希按 ETHEREUM 报 → 问的是 ETHEREUM 节点、③ 查不到(桩按网络分开)',
    rWN.outcome === 'created' && rWN.conclusion === 'not_found' && receiptCalls.includes(`ETH:${lc(txNet)}`) && !receiptCalls.includes(`ARB:${lc(txNet)}`),
    j({ c: rWN.conclusion, o: rWN.outcome }));
  const rF9 = await svc(cs, { method: 'fiat', player: pA.username, orderRef: F9.id });
  check('桩:SGPay 桩里没有的单号 → ③ 查不到(桩按 order_no 返回,不是一律成功)', rF9.conclusion === 'not_found' && sgCalls.includes(F9.id), j(rF9.conclusion));
  const rFx = await svc(cs, { method: 'fiat', player: pA.username, orderRef: `NOPE-${stamp}` });
  check('桩:本租户根本没有的订单号 → ③ 查不到', rFx.conclusion === 'not_found', j(rFx.conclusion));

  // ══ ③ ② 的三种 ═════════════════════════════════════════════════════════════
  console.log('③ 查到了但对不上');
  const tx3 = H(); put(tx3, `0x${rnd(20)}`, 5_000_000n);
  const tx4 = H(); put(tx4, addrA, 25_000_000n);
  const tx5 = H(); put(tx5, addrA, 9_000_000n, { confirmations: 1 });
  const r3 = await svc(cs, cryptoIn(pA.username, tx3));
  const r4 = await svc(cs, cryptoIn(pA.username, tx4, { claimedAmount: '30' }));
  const r5 = await svc(cs, cryptoIn(pA.username, tx5));
  const wants: [typeof r3, string, string][] = [[r3, tx3, 'address_mismatch'], [r4, tx4, 'amount_mismatch'], [r5, tx5, 'unconfirmed']];
  for (const [r, h, want] of wants) {
    const [e] = await excsByHash(tA.id, h);
    const rec = e ? parseSupportClaimRecord(e.oursSnapshot) : null;
    check(`③ ${want}:建一般单 player_claim_unverified、本卡前缀、单上写明是哪一种`,
      !!e && e.kind === 'player_claim_unverified' && e.severity === 'NORMAL' && e.source === 'SUPPORT' && e.dedupeKey.startsWith(SUPPORT_CLAIM_DEDUPE_PREFIX) && rec?.conclusion === want && r.conclusion === want,
      j({ kind: e?.kind, key: e?.dedupeKey, rec: rec?.conclusion, r: r.conclusion }));
  }
  check('③ 三种对玩家的话各不相同', new Set([r3.playerReply, r4.playerReply, r5.playerReply]).size === 3, j([r3.playerReply, r4.playerReply, r5.playerReply]));

  // ══ ④ ③ 与 ④ ══════════════════════════════════════════════════════════════
  console.log('④ 查不到 vs 核不了');
  const tx6 = H(); // 桩里没有
  const tx7 = H(); put(tx7, addrA, 11_000_000n, { mode: 'fail' });
  const r6 = await svc(cs, cryptoIn(pA.username, tx6));
  const r7 = await svc(cs, cryptoIn(pA.username, tx7));
  check('④ ③ 查不到 → player_claim_unverified,结论 not_found', r6.conclusion === 'not_found' && r6.exception?.kind === 'player_claim_unverified', j(r6));
  const [e7] = await excsByHash(tA.id, tx7);
  check('④ ④ 点查失败 → player_claim_unverified,单上标「核不了」', r7.conclusion === 'lookup_failed' && parseSupportClaimRecord(e7?.oursSnapshot)?.conclusion === 'lookup_failed'
    && ((e7?.theirsSnapshot ?? {}) as Record<string, unknown>).conclusionLabel === '核不了(点查失败)', j(e7?.theirsSnapshot));
  check('④ ③ 与 ④ 对玩家的话不相等(直接断言)', r6.playerReply !== r7.playerReply, j([r6.playerReply, r7.playerReply]));
  const n7r = e7 ? await notesOf(e7.id) : [];
  check('④ 核不了:返回给客服的说明是人话(不含节点原始报错),原始报错只在差错单笔记里',
    r7.detail === LOOKUP_FAILED_DETAIL_CHAIN && !/RPC|coalesce|-32000/.test(r7.detail) && n7r.some((n) => n.body.includes('原始报错(给运营)') && n.body.includes('节点故障(桩模拟)')),
    j({ detail: r7.detail, notes: n7r.map((n) => n.body.slice(0, 160)) }));

  // ══ ⑤ ⓪ 已入账 ══════════════════════════════════════════════════════════════
  console.log('⑤ 已入账');
  const r8 = await svc(cs, cryptoIn(pA.username, tx8));
  check('⑤ 我方已入账 → 不建单,返回「这笔已入账」与入账时刻', r8.outcome === 'credited' && r8.exception === null && !!r8.creditedAt && r8.playerReply === SUPPORT_CLAIM_CONCLUSIONS.credited.playerReply, j(r8));
  check('⑤ 这笔哈希上没有任何差错单', (await excsByHash(tA.id, tx8)).length === 0);

  // ══ T41 低于最低充值额 ══════════════════════════════════════════════════════
  console.log('T41 低于最低充值额');
  put(txBM, addrA, bmUnits);
  put(txPF, addrA, bmUnits);
  const rBM = await svc(cs2, cryptoIn(pA.username, txBM));
  check('T41 低于最低额那笔代建 → 不建单,结论「低于最低充值额,按规则不入账」',
    rBM.outcome === 'not_accepted' && rBM.conclusion === 'below_min' && rBM.exception === null && rBM.conclusionLabel === '低于最低充值额,按规则不入账', j(rBM));
  check('T41 对玩家说「查到这笔转账,但金额低于最低充值额,按规则不入账」,不承诺退回 / 补入 / 处理',
    rBM.playerReply === '查到这笔转账,但金额低于最低充值额,按规则不入账' && !/退回|补入|处理中|正在/.test(rBM.playerReply), rBM.playerReply);
  check('T41 客服看得到这笔金额与当时的最低额',
    rBM.detail.includes(`${formatBaseUnits(bmUnits, TOKEN.decimals)} ${TOKEN.symbol}`) && rBM.detail.includes(`最低充值额 ${formatUsdCents(String(bmMeta.minUsdCents))}`), rBM.detail);
  check('T41 这笔哈希上没有任何差错单', (await excsByHash(tA.id, txBM)).length === 0);
  const rPF = await svc(cs2, cryptoIn(pA.username, txPF));
  check('T41 对照(测量工具先验):同金额、同样 FAILED、但不是低于最低额留痕 → 照旧 ① 建严重单',
    rPF.conclusion === 'confirmed_missing' && rPF.exception?.severity === 'CRITICAL' && rPF.exception?.kind === 'ours_missing', j(rPF));

  // ══ ⑧ 并发 ═════════════════════════════════════════════════════════════════
  console.log('⑧ 并发');
  const tx14 = H(); put(tx14, addrA, 4_000_000n, { mode: 'first-ok-then-fail' });
  const doneOrder: string[] = [];
  const [c1, c2] = await Promise.all([
    svc(cs, cryptoIn(pA.username, tx14)).then((r) => { doneOrder.push('c1'); return r; }),
    svc(cs2, cryptoIn(pA.username, tx14)).then((r) => { doneOrder.push('c2'); return r; }),
  ]);
  const laterC = doneOrder[1] === 'c1' ? c1 : c2;
  const earlierC = doneOrder[1] === 'c1' ? c2 : c1;
  const e14 = await excsByHash(tA.id, tx14);
  check('⑧ 两名操作员同时代建同一哈希 → 只有一张单', e14.length === 1, j(e14.map((e) => [e.kind, e.source])));
  check('⑧ 两次返回都指向这一张单', !!c1.exception && c1.exception.id === c2.exception?.id && c1.exception.id === e14[0]?.id, j([c1.exception?.id, c2.exception?.id, e14[0]?.id]));
  check('⑧ 先完成的那次建单、后完成的那次是并进', earlierC.outcome === 'created' && laterC.outcome === 'merged', j({ doneOrder, earlier: earlierC.outcome, later: laterC.outcome }));
  console.log(`  (⑧ 本轮点查次数 ${chain.ARB.get(lc(tx14))!.calls} —— 点查在事务外,并发时可能各查一次,只读、不断言)`);

  // ══ ⑫ 超时(HTTP)═══════════════════════════════════════════════════════════
  console.log('⑫ 超时');
  // 测量工具先验:自己在一个事务里拿住同形态的锁,另一条连接上的探针必须看得到;放掉之后必须看不到。
  const ctlKey = `recon-support-claim:${tA.id}:hash:0xcontrol${stamp}`;
  let ctlSeen = -1;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${ctlKey}, 0))`;
    ctlSeen = await advisoryHeld(ctlKey);
  });
  const ctlAfter = await advisoryHeld(ctlKey);
  check('测量工具先验:咨询锁探针 —— 事务持锁时看得到 1 把,放掉后 0 把', ctlSeen === 1 && ctlAfter === 0, j({ ctlSeen, ctlAfter }));
  const tx16 = H(); put(tx16, addrA, 2_000_000n, { mode: 'hang' });
  const p16 = post(cs.token, '/api/admin/reconciliation/trace/report', { method: 'crypto', player: pA.username, network: ARB, txHash: tx16 });
  let sawCall = false;
  for (let i = 0; i < 50 && !sawCall; i++) { sawCall = receiptCalls.includes(`ARB:${lc(tx16)}`); if (!sawCall) await sleep(100); }
  await sleep(1_000); // 已进入 12 秒挂起、离 8 秒超时还早
  const heldDuring = await advisoryHeld(`recon-support-claim:${tA.id}:hash:${lc(tx16)}`);
  const r16 = await p16;
  check('⑫ 点查挂起期间,这笔的咨询锁没有被持有(点查在事务外,不持锁 / 不占事务连接等外网)', sawCall && heldDuring === 0, j({ sawCall, heldDuring }));
  check('⑫ 桩挂起 12 秒 → 接口在 11 秒内返回(8 秒超时 + 余量)', r16.status === 200 && r16.ms < 11_000, `${r16.status} ${r16.ms}ms`);
  console.log(`  ⑫ 耗时 ${r16.ms}ms`);
  check('⑫ 按 ④ 建单,返回给客服的说明是人话', r16.json.data?.conclusion === 'lookup_failed' && r16.json.data?.exception?.kind === 'player_claim_unverified'
    && r16.json.data?.detail === LOOKUP_FAILED_DETAIL_CHAIN, j(r16.json.data));
  const n16 = r16.json.data?.exception ? await notesOf(r16.json.data.exception.id) : [];
  check('⑫ 超时的原始原因只在差错单笔记里', n16.some((n) => n.body.includes('原始报错(给运营)') && n.body.includes('点查超时')), j(n16.map((n) => n.body.slice(0, 160))));
  chain.ARB.get(lc(tx16))!.mode = 'fail'; // 后面的重试扫描别再等 12 秒

  // ══ ⑪ 隔离 · 不能关单 ═══════════════════════════════════════════════════════
  console.log('⑪ 隔离与关单权限');
  put(tx15, addrA, 6_000_000n);
  const notesB = (await notesOf(excB.id)).length;
  const r15 = await svc(cs, cryptoIn(pA.username, tx15));
  check('⑪ 别的租户同一哈希的未关闭单不会被并进来:A 另建自己的', r15.outcome === 'created' && r15.exception?.id !== excB.id && (await notesOf(excB.id)).length === notesB, j(r15.outcome));
  check('⑪ B 的那张单仍只有 B 自己的', (await prisma.reconException.count({ where: { chainRef: tx15, tenantId: tB.id } })) === 1);
  let crossErr = '';
  try { await svc(csB, cryptoIn(pA.username, tx1)); } catch (e) { crossErr = e instanceof SupportClaimError ? e.message : `非业务错:${String(e)}`; }
  check('⑪ B 的客服拿 A 的玩家建单 → 查不到玩家(按会话租户)', crossErr.includes('查不到这个玩家'), crossErr);
  const rClose = await post(cs.token, `/api/admin/reconciliation/exceptions/${e1?.id}/close`, { reason: 'ALREADY_CREDITED', note: 'x' });
  check('⑪ 有 reportMissing 没 recon.manage → 关单 403', rClose.status === 403, `${rClose.status}`);

  // ══ ⑨ 限频 ═════════════════════════════════════════════════════════════════
  console.log('⑨ 限频');
  const msLeft = 3_600_000 - (Date.now() % 3_600_000);
  if (msLeft < 90_000) { console.log(`  (离整点还有 ${Math.round(msLeft / 1000)} 秒,等过整点再测,免得窗口切换)`); await sleep(msLeft + 2_000); }
  for (let i = 0; i < SUPPORT_CLAIM_RATE_LIMIT_PER_HOUR; i++) await svc(csRL, cryptoIn(pA.username, tx6));
  const r31 = await post(csRL.token, '/api/admin/reconciliation/trace/report', { method: 'crypto', player: pA.username, network: ARB, txHash: tx6 });
  check('⑨ 同一操作员第 31 张 → 429,原因写明上限', r31.status === 429 && (r31.json.error ?? '').includes(`${SUPPORT_CLAIM_RATE_LIMIT_PER_HOUR} 张`), `${r31.status} ${r31.json.error}`);
  const rOther = await post(cs2.token, '/api/admin/reconciliation/trace/report', { method: 'crypto', player: pA.username, network: ARB, txHash: tx6 });
  check('⑨ 另一名操作员不受影响', rOther.status === 200, `${rOther.status}`);
  check('⑨ 这 30 次都并进同一张「查不到」单(没有另建)', (await excsByHash(tA.id, tx6)).length === 1);

  // ══ ⑩ 第一段不动钱 ══════════════════════════════════════════════════════════
  check('⑩ 第一段(建单 / 并进 / 已入账 / 并发 / 超时 / 隔离 / 限频)前后:分录数、账户余额、订单状态逐一不变', (await moneySnapshot(all)) === moneyP1);

  // ══ ⑥ 重试 ═════════════════════════════════════════════════════════════════
  console.log('⑥ 后台重试');
  chain.ARB.get(lc(tx7))!.mode = 'ok'; // ④ 的那笔:桩改成成功且未入账
  const calls6Before = receiptCalls.filter((c) => c === `ARB:${lc(tx6)}`).length;
  const moneyP2 = await moneySnapshot(all);
  const later = new Date(Date.now() + 31 * 60_000);
  await selfHealOpenExceptions({ now: later, tenantId: tA.id });
  const e7after = await prisma.reconException.findUniqueOrThrow({ where: { id: e7.id } });
  const sys7 = (await excsByHash(tA.id, tx7)).find((e) => e.kind === 'ours_missing');
  check('⑥ ④ 的单桩改成功 → 扫一轮建出系统同形态单(D01 ours_missing,来源 SUPPORT,去重键 = 系统构造函数)',
    !!sys7 && sys7.dimension === 'D01' && sys7.source === 'SUPPORT' && sys7.dedupeKey === d01DedupeKeyForChainFact('ours_missing', ARB, { txHash: lc(tx7), logIndex: 0, factKey: '' }), j(sys7 && [sys7.dimension, sys7.source, sys7.dedupeKey]));
  const n7 = await notesOf(e7.id);
  check('⑥ 原单自愈关,笔记写明已转为哪张', e7after.status === 'AUTO_CLEARED' && n7.some((n) => n.body.includes(`已转为 ${sys7?.id}`)), j({ status: e7after.status, notes: n7.map((n) => n.body) }));
  const [e6] = await excsByHash(tA.id, tx6);
  check('⑥ 「查不到」的单:扫描不点查、不关', e6.status === 'OPEN' && receiptCalls.filter((c) => c === `ARB:${lc(tx6)}`).length === calls6Before, `${e6.status}`);
  check('⑩ 重试扫描前后不动钱', (await moneySnapshot(all)) === moneyP2);

  console.log('⑥ 72 小时截止(租户 D)');
  const tx9 = H(); put(tx9, addrD, 1_000_000n, { mode: 'fail' });
  const r9 = await svc(csD, cryptoIn(pD.username, tx9));
  const e9 = await prisma.reconException.findUniqueOrThrow({ where: { id: r9.exception!.id } });
  const calls9 = () => receiptCalls.filter((c) => c === `ARB:${lc(tx9)}`).length;
  const c9Before = calls9();
  const after72 = new Date(e9.firstSeenAt.getTime() + 73 * 3_600_000);
  await selfHealOpenExceptions({ now: after72, tenantId: tD.id });
  await selfHealOpenExceptions({ now: after72, tenantId: tD.id });
  const stopNotes = (await notesOf(e9.id)).filter((n) => n.body === SUPPORT_CLAIM_RETRY_STOPPED_NOTE);
  check('⑥ 建单满 72 小时 → 不再点查', calls9() === c9Before, `${c9Before} → ${calls9()}`);
  check('⑥ 满 72 小时写一条「自动重试已停止,请人工核」,两轮也只写一条;单子不关', stopNotes.length === 1 && (await prisma.reconException.findUniqueOrThrow({ where: { id: e9.id } })).status === 'OPEN', `${stopNotes.length}`);

  console.log('⑥ 预算不够时的轮转(租户 C)');
  const tx10 = H(); put(tx10, addrC, 1_000_000n, { mode: 'fail' });
  const tx11 = H(); put(tx11, addrC, 1_000_000n, { mode: 'fail' });
  await svc(csC, cryptoIn(pC.username, tx10));
  await svc(csC, cryptoIn(pC.username, tx11));
  const hit = (h: string) => receiptCalls.filter((c) => c === `ARB:${lc(h)}`).length;
  const base10 = hit(tx10); const base11 = hit(tx11);
  const t31 = new Date(Date.now() + 31 * 60_000);
  await selfHealOpenExceptions({ now: t31, tenantId: tC.id, supportClaimRetryBudget: 1 });
  const round1 = [hit(tx10) - base10, hit(tx11) - base11];
  await selfHealOpenExceptions({ now: t31, tenantId: tC.id, supportClaimRetryBudget: 1 });
  const round2 = [hit(tx10) - base10, hit(tx11) - base11];
  check('⑥ 预算 1:第一轮只点查一张', round1[0] + round1[1] === 1, j(round1));
  check('⑥ 第二轮取到另一张(轮转,不是同一张被反复查)', round2[0] === 1 && round2[1] === 1, j(round2));

  // ══ ⑦ 自愈 ═════════════════════════════════════════════════════════════════
  console.log('⑦ 自愈');
  const tx12 = H(); put(tx12, addrA, 8_000_000n, { mode: 'fail' });
  const r12 = await svc(cs, cryptoIn(pA.username, tx12));
  const tx13 = H();
  const now13 = new Date().toISOString();
  const recNoPrefix = supportClaimSnapshots({
    v: 1, method: 'crypto', network: ARB, txHash: lc(tx13), orderRef: null, orderId: null, playerId: pA.id, claimedAmount: null, note: null,
    reportedById: cs.op.id, reportedAt: now13, conclusion: 'lookup_failed', detail: 'e2e', attempts: 1, lastCheckedAt: now13,
  });
  const { exception: noPrefix } = await openOrRecur({
    tenantId: tA.id, source: 'SUPPORT', dimension: 'D01', kind: 'player_claim_unverified', dedupeKey: `E2E-NOPREFIX:${stamp}`,
    oursSnapshot: recNoPrefix.oursSnapshot, theirsSnapshot: recNoPrefix.theirsSnapshot, chainRef: lc(tx13), playerId: pA.id, actor: null, actorLabel: '系统',
  });
  // 我方后来入账了(真实入账路径):tx12 与 tx13 都入给 pA
  const c12 = await creditCryptoTransfer({ network: ARB, token: TOKEN, txHash: lc(tx12), logIndex: 0, toAddress: addrA, baseUnits: 8_000_000n, confirmations: CFG.confirmations });
  const c13 = await creditCryptoTransfer({ network: ARB, token: TOKEN, txHash: lc(tx13), logIndex: 0, toAddress: addrA, baseUnits: 1_000_000n, confirmations: CFG.confirmations });
  check('⑦ 前置:两笔后来真实入账', c12.status === 'credited' && c13.status === 'credited', j({ c12, c13 }));
  const notesNP = (await notesOf(noPrefix.id)).length;
  const calls13 = receiptCalls.filter((c) => c.endsWith(lc(tx13))).length;
  const moneyP3 = await moneySnapshot(all);
  await selfHealOpenExceptions({ now: new Date(Date.now() + 31 * 60_000), tenantId: tA.id });
  check('⑦ 我方后来入账 → 本卡建的单自愈关', (await prisma.reconException.findUniqueOrThrow({ where: { id: r12.exception!.id } })).status === 'AUTO_CLEARED');
  const np = await prisma.reconException.findUniqueOrThrow({ where: { id: noPrefix.id } });
  check('⑦ 没有本卡前缀的 player_claim_unverified 单(同样的事实)→ 扫描不碰:仍待处理、没加笔记、没点查',
    np.status === 'OPEN' && (await notesOf(noPrefix.id)).length === notesNP && receiptCalls.filter((c) => c.endsWith(lc(tx13))).length === calls13, `${np.status}`);
  check('⑩ 自愈扫描前后不动钱', (await moneySnapshot(all)) === moneyP3);

  // ══ T8h-2 · 代建单三处修复(租户 E)═══════════════════════════════════════════════
  console.log('T8h-2 夹具');
  const NILE = 'NILE' as const;
  const NCFG = networkConfig(NILE);
  const NTOK = NCFG.payoutToken ?? NCFG.tokens[0];
  const hexTx = () => rnd(32); // TRON 哈希不带 0x、小写
  const csE = await seedOperator(tE.id, [...csTpl], 'cs-e', stamp);
  const pE = await mkUser(tE.id, 'pe');
  const pE2 = await mkUser(tE.id, 'pe2');
  const addrE = `0x${rnd(20)}`;
  const tronE = tronAddr();
  const tronE2 = tronAddr();
  await prisma.depositAddress.create({ data: { tenantId: tE.id, userId: pE.id, family: 'EVM', address: addrE } });
  await prisma.depositAddress.create({ data: { tenantId: tE.id, userId: pE.id, family: 'TRON', address: tronE } });
  await prisma.depositAddress.create({ data: { tenantId: tE.id, userId: pE2.id, family: 'TRON', address: tronE2 } });
  const tronPayer = tronAddr();
  const outsideTron = tronAddr(); // 清单外 TRC20 合约(同名假 USDT)
  const outsideEvm = `0x${rnd(20)}`; // 清单外 ERC20 合约
  const putTron = (hash: string, logs: TronStubLog[], over: Partial<TronStubTx> = {}, net = 'nile') =>
    tronChain[net].set(hash, { confirmations: NCFG.confirmations, logs, mode: 'ok', calls: 0, ...over });
  const tronIn = (player: string, txHash: string): SupportClaimInput => ({ method: 'crypto', player, network: NILE, txHash });
  const tronHits = (h: string) => tronCalls.filter((c) => c === `nile:${h}`).length;
  const auditOn = (id: string, action: string) => prisma.auditLog.count({ where: { tenantId: tE.id, targetId: id, action } });
  /** 系统在 T8g / T8h-1 之前会建的那种 D01「我方漏单」(快照 = D01 观测归一后的链上事实,TRON 无序号)。 */
  const staleD01 = async (tenantId: string, network: 'NILE' | typeof ARB, txHash: string, snap: Record<string, unknown>) => {
    const factKey = String(snap.factKey);
    const { exception } = await openOrRecur({
      tenantId, source: 'SYSTEM', dimension: 'D01', kind: 'ours_missing',
      dedupeKey: d01DedupeKeyForChainFact('ours_missing', network, { txHash, logIndex: (snap.logIndex as number | null) ?? null, factKey }),
      oursSnapshot: {}, theirsSnapshot: snap, chainRef: txHash, windowDay: today, actor: null, actorLabel: '系统(D01 加密充值勾对)',
    });
    return exception;
  };
  const tronFact = (txHash: string, to: string, value: bigint, contract: string, symbol = NTOK.symbol) => {
    const raw = { transaction_id: txHash, from: tronPayer, to, value: value.toString(), block_timestamp: Date.now(), type: 'Transfer', token_info: { symbol, address: contract, decimals: 6, name: symbol } };
    return { raw, factKey: tronFactKey(raw, symbol) };
  };

  // T③ 的夹具:真实入账路径入账(序号按扫链惯例 0);回执里这笔是第 2 条日志(第 1 条是两个无关地址之间的转账)
  const txCr = hexTx();
  putTron(txCr, [
    { from: tronAddr(), to: tronAddr(), contract: NTOK.contract, amount: 1n },
    { from: tronPayer, to: tronE, contract: NTOK.contract, amount: 3_000_000n },
  ]);
  const cCr = await creditCryptoTransfer({ network: NILE, token: NTOK, txHash: txCr, logIndex: 0, toAddress: tronE, baseUnits: 3_000_000n, confirmations: NCFG.confirmations });
  check('T 前置:③ TRON 真实入账路径入账成功(我方单序号 0)', cCr.status === 'credited', j(cCr));
  // T③b 的夹具:同一笔 TRON 交易先打给 pE(回执第 1 条日志)、再打给 pE2(第 2 条);我方只有 pE2 那笔的已入账单(序号 0)——
  // 即入账层「同交易第二笔被当成已入账跳过」那种形态(T8i 摸底):pE 的钱没到账,我方单序号 0 恰好等于 pE 那笔的日志下标。
  const txSplit = hexTx();
  putTron(txSplit, [
    { from: tronPayer, to: tronE, contract: NTOK.contract, amount: 2_000_000n },
    { from: tronPayer, to: tronE2, contract: NTOK.contract, amount: 3_000_000n },
  ]);
  const cSplit = await creditCryptoTransfer({ network: NILE, token: NTOK, txHash: txSplit, logIndex: 0, toAddress: tronE2, baseUnits: 3_000_000n, confirmations: NCFG.confirmations });
  check('T 前置:③b 同交易里 pE2 那笔经真实入账路径入账(我方单序号 0、归 pE2)', cSplit.status === 'credited', j(cSplit));
  const moneyE0 = await moneySnapshot([tE.id]);

  // ── T 测量工具先验 ────────────────────────────────────────────────────────
  console.log('T8h-2 测量工具先验');
  const txProbe = hexTx();
  putTron(txProbe, [{ from: tronPayer, to: tronE, contract: NTOK.contract, amount: 2_000_000n }]);
  const wrongTronHash = `${txProbe.slice(0, -1)}${txProbe.endsWith('0') ? '1' : '0'}`;
  const rTW = await svc(csE, tronIn(pE.username, wrongTronHash));
  check('T 桩:TRON 喂错一位的哈希 → ③ 查不到(桩按哈希返回)', rTW.conclusion === 'not_found' && tronCalls.includes(`nile:${wrongTronHash}`), j(rTW.conclusion));
  // 链前缀用另一笔(同一笔哈希报过一次就有未关闭单,再报会先并进、不点查,断言就空了)
  const txProbe2 = hexTx();
  putTron(txProbe2, [{ from: tronPayer, to: tronE, contract: NTOK.contract, amount: 2_500_000n }]);
  const rTN = await svc(csE, { method: 'crypto', player: pE.username, network: 'TRON', txHash: txProbe2 });
  check('T 桩:只在 Nile 上有的哈希按 TRON 主网报 → 问的是 /tron、③ 查不到(桩按链前缀分开)',
    rTN.conclusion === 'not_found' && tronCalls.includes(`tron:${txProbe2}`) && !tronCalls.includes(`nile:${txProbe2}`), j(rTN.conclusion));
  const rTA = await svc(csE, tronIn(pE2.username, txProbe));
  check('T 桩:收款地址不是该玩家的 → ②地址不对(判据读的是回执里的收款方)', rTA.conclusion === 'address_mismatch', j(rTA.conclusion));
  check('T 桩:回执响应原文里没有 event_index(真实形状)', tronBodies.length > 0 && tronBodies.every((b) => !b.includes('event_index')), `${tronBodies.length}`);

  // ── T① 「核不了」→ 后台重查判出清单外代币 → 自愈关单(先建单,最后统一扫一轮)──────────────────
  console.log('T8h-2 ① 建「核不了」的单');
  const txC1 = H(); // EVM
  chain.ARB.set(lc(txC1), { confirmations: CFG.confirmations, transfers: [{ from: payer, to: addrE, amount: 5_000_000n, token: outsideEvm }], mode: 'fail', calls: 0 });
  const rC1 = await svc(csE, cryptoIn(pE.username, txC1));
  const txC2 = hexTx(); // TRON
  putTron(txC2, [{ from: tronPayer, to: tronE, contract: outsideTron, amount: 5_000_000n }], { mode: 'fail' });
  const rC2 = await svc(csE, tronIn(pE.username, txC2));
  check('T① 前置:两笔点查失败 → 各建一张「核不了」的申诉单(EVM / TRON)',
    rC1.conclusion === 'lookup_failed' && rC1.exception?.kind === 'player_claim_unverified' && rC2.conclusion === 'lookup_failed' && rC2.exception?.kind === 'player_claim_unverified',
    j([rC1.conclusion, rC2.conclusion]));

  // ── T② 清单外误报单:不并入、不加笔记、不新建、不关、不点查,回「不收」──────────────────────
  console.log('T8h-2 ② 清单外误报单');
  const txO1 = hexTx();
  putTron(txO1, [{ from: tronPayer, to: tronE, contract: outsideTron, amount: 1_000_000n }]);
  const fO1 = tronFact(txO1, tronE, 1_000_000n, outsideTron, 'USDT');
  const staleO1 = await staleD01(tE.id, NILE, txO1, { factKey: fO1.factKey, txHash: txO1, logIndex: null, from: tronPayer, to: tronE, valueBaseUnits: '1000000', tokenSymbol: 'USDT', tokenContract: outsideTron, decimals: 6 });
  const txO2 = H();
  chain.ARB.set(lc(txO2), { confirmations: CFG.confirmations, transfers: [{ from: payer, to: addrE, amount: 1_000_000n, token: outsideEvm }], mode: 'ok', calls: 0 });
  const staleO2 = await staleD01(tE.id, ARB, lc(txO2), { factKey: `${lc(txO2)}:0`, txHash: lc(txO2), logIndex: 0, from: payer, to: addrE, valueBaseUnits: '1000000', tokenSymbol: outsideEvm, tokenContract: null, decimals: null });
  const n2Before = [(await notesOf(staleO1.id)).length, (await notesOf(staleO2.id)).length];
  const rcptO2Before = receiptCalls.filter((c) => c === `ARB:${lc(txO2)}`).length;
  const rO1 = await post(csE.token, '/api/admin/reconciliation/trace/report', { method: 'crypto', player: pE.username, network: NILE, txHash: txO1 });
  const rO2 = await svc(csE, cryptoIn(pE.username, txO2));
  const wrongReply = SUPPORT_CLAIM_CONCLUSIONS.wrong_token.playerReply;
  check('T② TRON(接口):挂着清单外误报单 → 回「不收」话术,不建单(not_accepted)',
    rO1.status === 200 && rO1.json.data?.outcome === 'not_accepted' && rO1.json.data?.conclusion === 'wrong_token' && rO1.json.data?.playerReply === wrongReply && rO1.json.data?.exception === null,
    rO1.text.slice(0, 300));
  check('T② EVM(合约只在 tokenSymbol 那种写法):同样回「不收」', rO2.outcome === 'not_accepted' && rO2.conclusion === 'wrong_token' && rO2.playerReply === wrongReply && rO2.exception === null, j(rO2));
  const o1After = await prisma.reconException.findUniqueOrThrow({ where: { id: staleO1.id } });
  const o2After = await prisma.reconException.findUniqueOrThrow({ where: { id: staleO2.id } });
  check('T② 旧单不关、不改(状态与版本不变)', o1After.status === 'OPEN' && o1After.version === staleO1.version && o2After.status === 'OPEN' && o2After.version === staleO2.version,
    j([o1After.status, o1After.version, o2After.status, o2After.version]));
  check('T② 旧单不加笔记、不记「并进」审计', (await notesOf(staleO1.id)).length === n2Before[0] && (await notesOf(staleO2.id)).length === n2Before[1]
    && (await auditOn(staleO1.id, 'recon.exception.support_merged')) === 0 && (await auditOn(staleO2.id, 'recon.exception.support_merged')) === 0);
  check('T② 不新建单(这两笔哈希上仍各一张)', (await excsByHash(tE.id, txO1)).length === 1 && (await excsByHash(tE.id, txO2)).length === 1);
  check('T② 不点查(守 D-597:用单上快照的合约判)', tronHits(txO1) === 0 && receiptCalls.filter((c) => c === `ARB:${lc(txO2)}`).length === rcptO2Before, j({ tron: tronHits(txO1) }));

  // ── T③ TRON 已入账 + 挂着 T8h-1 之前的误报单 → 回已入账,不并入、不点查 ─────────────────────
  console.log('T8h-2 ③ TRON 已入账');
  const fCr = tronFact(txCr, tronE, 3_000_000n, NTOK.contract);
  const staleCr = await staleD01(tE.id, NILE, txCr, { factKey: fCr.factKey, txHash: txCr, logIndex: null, from: tronPayer, to: tronE, valueBaseUnits: '3000000', tokenSymbol: NTOK.symbol, tokenContract: NTOK.contract, decimals: 6 });
  const nCrBefore = (await notesOf(staleCr.id)).length;
  const rCr = await svc(csE, tronIn(pE.username, txCr));
  check('T③ 回「这笔已入账」、不建单、带入账时刻', rCr.outcome === 'credited' && rCr.exception === null && !!rCr.creditedAt && rCr.playerReply === SUPPORT_CLAIM_CONCLUSIONS.credited.playerReply, j(rCr));
  check('T③ 不并进那张误报单(没加笔记、单子不关、没记并进审计)', (await notesOf(staleCr.id)).length === nCrBefore
    && (await prisma.reconException.findUniqueOrThrow({ where: { id: staleCr.id } })).status === 'OPEN' && (await auditOn(staleCr.id, 'recon.exception.support_merged')) === 0);
  check('T③ 没点查(库内已入账就回)', tronHits(txCr) === 0, `${tronHits(txCr)}`);

  // T③b:已入账的判断按 T8h-1 的「交易号 + 收款地址 + 合约」,不按序号 —— 别人那张序号 0 的单不许把 pE 这笔说成已入账
  const rSplit = await svc(csE, tronIn(pE.username, txSplit));
  const [eSplit] = await excsByHash(tE.id, txSplit);
  check('T③b 同交易里别的玩家那笔已入账(我方单序号 0)、pE 这笔(回执第 1 条)没入账 → 不说「已入账」,建 ① 严重单',
    rSplit.outcome === 'created' && rSplit.conclusion === 'confirmed_missing' && eSplit?.kind === 'ours_missing' && eSplit.severity === 'CRITICAL', j({ o: rSplit.outcome, c: rSplit.conclusion }));
  check('T③b 建的单是 pE 那笔(收款地址 = pE 的充值地址、金额 2)', ((eSplit?.theirsSnapshot ?? {}) as Record<string, unknown>).to === tronE && ((eSplit?.theirsSnapshot ?? {}) as Record<string, unknown>).valueBaseUnits === '2000000',
    j(eSplit?.theirsSnapshot));

  // ── T④ 同一笔只一张单(TRON 无序号)────────────────────────────────────────────
  console.log('T8h-2 ④ 同一笔只一张单');
  const txN1 = hexTx();
  putTron(txN1, [{ from: tronPayer, to: tronE, contract: NTOK.contract, amount: 4_000_000n }]);
  const rN1 = await svc(csE, tronIn(pE.username, txN1));
  const fN1 = tronFact(txN1, tronE, 4_000_000n, NTOK.contract);
  const keyN1 = d01DedupeKeyForChainFact('ours_missing', NILE, { txHash: txN1, logIndex: null, factKey: fN1.factKey });
  const [eN1] = await excsByHash(tE.id, txN1);
  check('T④a/T⑤ 清单内、确实没入账 → 照旧建 D01 ours_missing 严重单(来源 SUPPORT)',
    rN1.outcome === 'created' && rN1.conclusion === 'confirmed_missing' && !!eN1 && eN1.kind === 'ours_missing' && eN1.severity === 'CRITICAL' && eN1.source === 'SUPPORT', j({ o: rN1.outcome, c: rN1.conclusion, k: eN1?.kind }));
  check('T④a 去重键与 D01 无序号那一类逐字相同(取数层复合事实键),快照无序号', eN1?.dedupeKey === keyN1 && (eN1?.theirsSnapshot as Record<string, unknown>)?.logIndex === null,
    `${eN1?.dedupeKey} vs ${keyN1}`);
  const txN2 = hexTx();
  putTron(txN2, [{ from: tronPayer, to: tronE, contract: NTOK.contract, amount: 6_000_000n }]);
  const fN2 = tronFact(txN2, tronE, 6_000_000n, NTOK.contract);
  const NDIM = chainDimensionOf(NILE);
  await recordRun({
    tenantId: tE.id, dimension: NDIM, windowDate: today, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: new Date(), finishedAt: new Date(),
  });
  // 观测按真实取数形状写(TronGrid TRC20 历史行,不带 event_index;事实键调取数层 `tronFactKey`,不手抄)。
  // ③ 那笔(已入账)也给一条:否则 D01 会把它当「我方有对方无」去点查、建单。
  const fSplitE = tronFact(txSplit, tronE, 2_000_000n, NTOK.contract);
  const fSplitE2 = tronFact(txSplit, tronE2, 3_000_000n, NTOK.contract);
  for (const f of [fCr, fN1, fN2, fSplitE, fSplitE2]) {
    await recordObservation({ tenantId: tE.id, dimension: NDIM, windowDate: today, sourceKind: 'SAME_SOURCE', factKey: f.factKey, raw: f.raw });
  }
  const tronPointQuery = async (a: { txHash: string; receivedBaseUnits: bigint }) => {
    const t = tronChain.nile.get(a.txHash);
    return t ? { found: true as const, equalAmount: t.logs.some((l) => l.amount === a.receivedBaseUnits) } : { found: false as const };
  };
  const d01E = await runD01ForTenantNetwork(tE, NILE, today, { pointQuery: tronPointQuery, opsAlertFn: async () => undefined });
  const eN1after = await excsByHash(tE.id, txN1);
  check('T④a 客服先建、系统随后跑 D01 撞同一笔(TRON 无序号)→ 仍是一张单(复现计数 +1)',
    eN1after.length === 1 && eN1after[0].id === eN1?.id && eN1after[0].seenCount === 2, j({ d01: d01E.status, rows: eN1after.map((e) => [e.dedupeKey, e.seenCount]) }));
  const eSplitAfter = await excsByHash(tE.id, txSplit);
  check('T③b / T④a 系统随后跑 D01:pE 那笔撞上客服建的同一张(仍一张、复现 +1),pE2 那笔按三键配上已入账单、不建单',
    eSplitAfter.length === 1 && eSplitAfter[0].id === eSplit?.id && eSplitAfter[0].seenCount === 2, j(eSplitAfter.map((e) => [e.kind, e.seenCount, (e.theirsSnapshot as Record<string, unknown>)?.to === tronE])));
  const eN2sys = await excsByHash(tE.id, txN2);
  check('T④b 前置:系统 D01 先建了 TRON 那笔的 ours_missing', eN2sys.length === 1 && eN2sys[0].source === 'SYSTEM' && eN2sys[0].kind === 'ours_missing', j(eN2sys.map((e) => [e.source, e.kind])));
  const rN2 = await svc(csE, tronIn(pE.username, txN2));
  check('T④b 客服再报 → 并进系统那张、不另建、不点查', rN2.outcome === 'merged' && rN2.exception?.id === eN2sys[0]?.id && (await excsByHash(tE.id, txN2)).length === 1 && tronHits(txN2) === 0,
    j({ o: rN2.outcome, calls: tronHits(txN2) }));
  check('T④b 并进清单内的系统单 → 对玩家说 ① 那一句', rN2.playerReply === SUPPORT_CLAIM_CONCLUSIONS.confirmed_missing.playerReply, rN2.playerReply);

  // ── T⑥ 隔离:别的租户同一哈希挂着清单外误报单,不影响本租户 ────────────────────────────
  console.log('T8h-2 ⑥ 隔离');
  const txIso = hexTx();
  putTron(txIso, [{ from: tronPayer, to: tronE, contract: NTOK.contract, amount: 7_000_000n }]);
  const fIso = tronFact(txIso, tronAddr(), 7_000_000n, outsideTron, 'USDT');
  const staleB = await staleD01(tB.id, NILE, txIso, { factKey: fIso.factKey, txHash: txIso, logIndex: null, from: tronPayer, to: tronAddr(), valueBaseUnits: '7000000', tokenSymbol: 'USDT', tokenContract: outsideTron, decimals: 6 });
  const nBIso = (await notesOf(staleB.id)).length;
  const rIso = await svc(csE, tronIn(pE.username, txIso));
  check('T⑥ 别的租户的清单外误报单不算:本租户照旧点查、建自己的严重单', rIso.outcome === 'created' && rIso.conclusion === 'confirmed_missing' && rIso.exception?.id !== staleB.id, j({ o: rIso.outcome, c: rIso.conclusion }));
  check('T⑥ 那个租户的单没被碰(没加笔记、仍待处理)', (await notesOf(staleB.id)).length === nBIso && (await prisma.reconException.findUniqueOrThrow({ where: { id: staleB.id } })).status === 'OPEN');

  // ── T① 收尾:桩改成「查到了,是清单外代币」→ 扫一轮 → 两张都自愈关 ──────────────────────
  console.log('T8h-2 ① 后台重查 → 自愈关');
  chain.ARB.get(lc(txC1))!.mode = 'ok';
  tronChain.nile.get(txC2)!.mode = 'ok';
  const callsC = [receiptCalls.filter((c) => c === `ARB:${lc(txC1)}`).length, tronHits(txC2)];
  const moneyE1 = await moneySnapshot([tE.id]);
  await selfHealOpenExceptions({ now: new Date(Date.now() + 31 * 60_000), tenantId: tE.id });
  for (const [label, r, h, calls] of [['EVM', rC1, lc(txC1), () => receiptCalls.filter((c) => c === `ARB:${lc(txC1)}`).length - callsC[0]], ['TRON', rC2, txC2, () => tronHits(txC2) - callsC[1]]] as const) {
    const id = r.exception!.id;
    const e = await prisma.reconException.findUniqueOrThrow({ where: { id } });
    const ns = (await notesOf(id)).map((n) => n.body);
    check(`T① ${label}:后台重查真的点查了一次`, calls() === 1, `${calls()}`);
    check(`T① ${label}:重查判出清单外代币 → 单子自愈关(已自愈)`, e.status === 'AUTO_CLEARED', e.status);
    check(`T① ${label}:有系统笔记(写明结论从「核不了」变「币种不收」、随之关单)+ 自愈笔记`,
      ns.some((b) => b.includes(SUPPORT_CLAIM_CONCLUSIONS.wrong_token.label) && b.includes('本单随之自愈关闭')) && ns.includes('系统重核一致,自动自愈'), j(ns));
    check(`T① ${label}:有一条自愈审计 recon.exception.autocleared`, (await auditOn(id, 'recon.exception.autocleared')) === 1);
    check(`T① ${label}:不新建单(这笔哈希上仍只有这一张)`, (await excsByHash(tE.id, h)).length === 1);
  }
  check('T① 后台重查与关单前后不动钱', (await moneySnapshot([tE.id])) === moneyE1);
  check('T⑩ T8h-2 整段(入账夹具之后)不动钱:分录数、账户余额、订单状态逐一不变', (await moneySnapshot([tE.id])) === moneyE0);

  // ── L-209 与收尾 ─────────────────────────────────────────────────────────
  check('L-209 整个进程非本地请求 0 次', externalCalls.length === 0, j(externalCalls));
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

runE2E(main, 'T19b 客服代建单 E2E');
