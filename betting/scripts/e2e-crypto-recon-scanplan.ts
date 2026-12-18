// 「加密渠道对账」页 · 取数范围落库 + 地址余额与冻结展开明细 · HTTP E2E(T9b,战役「对账优化」,台账 D-570 / D-572)。
// 只连 betting_test;自建租户 + 自签会话,按 `BASE_URL` 打一个真在跑的实例。
//
// 单独手跑:BASE_URL=http://localhost:3171 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-crypto-recon-scanplan.ts
//
// ── 造数 ──────────────────────────────────────────────────────────────────────────────────────
// 取数行(`CHAIN:NILE`)由**真实的取数函数** `runChainEvidenceForTenantNetwork` 写出(本地 TronGrid 桩,按真实入参 地址 · 合约 ·
// 时间窗过滤;喂错地址 / 合约查不到 —— 开头有桩自检),不往 `ReconRun` 插取数行;预算走 env(每次现读),不用测试注入容量。
// 结论行(D01)由真实判定函数 `runD01ForTenantNetwork` 产生;「旧行」用证据层自己的写入函数 `recordRun`(不带 scanPlan)落。
// D04 由真实 `runD04ForTenantNetwork` 跑出(链上读取桩,同 T9a:余额按 网络 + 地址 + 合约 + 块号回答,冻结按 + 函数名回答)。
// 主树 `.env` 里的第三方 / 节点 key 与三个限速 env 摘掉、收尾还原(不打印)。
//
// ── 它证明什么(任务卡 §2 第②段 3 ①–⑤)───────────────────────────────────────────────────────
// ① 测量工具:10 个入过账地址 + 金库,3 个当天有充值;预算只够扫 3 个 → 取数行 scanPlan = 选址 · 计划 / 截掉 / 各档,与脚本按选址
//    规则自己算的数相等,接口那一行「取数范围」同值;再把预算调够 → 同一格新一轮全扫、截掉 0(全扫也写),接口换成最新那一行;
// ② 旧行(scanPlan 为空)→ 接口「未记录」;同一格没有取数行 → 「—」;D01 结论行本身 scanPlan 恒空;
// ③ D04 明细:3 个覆盖存疑(分页 2 + 1,不截断)+ 1 个冻结(未关 token_frozen)→ 两个分区列出、字段与库一致;冻结单关掉后不再列;
// ④ 权限:未登录 401 · 无 recon.manage 403 · 租户 B 读不到 A 的取数范围与明细;
// ⑤ 不动钱:分录 / 余额 / 订单前后不变。

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant, purgeTenants, countTenantRows, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3171';
const COOKIE = 'bs_admin_session';
const sha256hex = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passed++; else failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}
/** 键排好序再比(jsonb 读回来的键序与写进去的不同)。 */
function canon(x: unknown): string {
  const sort = (v: unknown): unknown => (Array.isArray(v) ? v.map(sort)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v);
  return j(sort(x));
}

const NILE = 'NILE' as const;
const ARB = 'ARBITRUM_SEPOLIA' as const;
const DAY = 86_400_000;
const HOUR = 3_600_000;

// ── 合法格式的 TRON 地址(base58check,0x41 前缀 + 20 随机字节)────────────────────────────────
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
const rnd = (n = 20) => crypto.randomBytes(n).toString('hex');
const evmAddr = () => `0x${rnd()}`;

/** 反解:从 `baseISODate` 起找一个窗口日,使它的轮转组(`floor(窗口止毫秒 / 天) % 7`,tz = 0)= `targetGroup`。 */
function dateForGroup(baseISODate: string, targetGroup: number): string {
  const base = new Date(`${baseISODate}T00:00:00Z`);
  const dayIndex0 = (base.getTime() + DAY) / DAY;
  const delta = (((targetGroup - (dayIndex0 % 7)) % 7) + 7) % 7;
  return new Date(base.getTime() + delta * DAY).toISOString().slice(0, 10);
}

// ══ TronGrid 桩(按真实入参 地址 · 合约 · 时间窗过滤;链上没有任何转账 —— 本单只看「扫了谁」)══════════════
const tronLog: { addr: string; contract: string | null }[] = [];
let tronHeadMs = 0;
let tronContract = '';
const tronChain: { txid: string; to: string; ts: number }[] = [];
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
        const rows = tronChain.filter((f) => f.to === addr && qs.get('contract_address') === tronContract && f.ts >= min && f.ts <= max);
        res.end(JSON.stringify({
          data: rows.map((f) => ({ transaction_id: f.txid, from: 'TPayer', // T8h-1:真实响应没有 event_index,桩不带
           to: f.to, value: '1', block_timestamp: f.ts })),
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

interface Resp { status: number; json: Record<string, unknown> | null; text: string }
async function call(path: string, token?: string): Promise<Resp> {
  const res = await fetch(`${BASE}${path}`, { headers: token ? { cookie: `${COOKIE}=${token}` } : {}, redirect: 'manual' });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try { json = text ? JSON.parse(text) as Record<string, unknown> : null; } catch { /* 页面是 HTML */ }
  return { status: res.status, json, text };
}
interface ScanRangeV { kind: string; chainRunId?: string; plan?: Record<string, unknown> }
interface RowV { runId: string; windowDate: string; trigger: string; runsInCell: number; state: string; scanRange: ScanRangeV }
interface ViewV { rows: RowV[] }
interface ItemsV<T> { total: number; page: number; pageSize: number; items: T[] }
interface DoubtV { observationId: string; factKey: string; address: string | null; tokenContract: string | null; symbol: string | null; actualBaseUnits: string | null; expectedBaseUnits: string | null; diffBaseUnits: string | null; actual: string | null }
interface FrozenV { exceptionId: string; status: string; address: string | null; tokenContract: string | null; symbol: string | null; frozenBaseUnits: string | null; frozenUsdCents: string | null; windowDay: string | null }

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const grid = await startTronGridStub();
  onCleanup('本地 TronGrid 桩', async () => grid.close());
  process.env.TRONGRID_URL_NILE = grid.url; // 必须在 import 业务模块之前(链登记表在模块加载时读 env)
  // 第三方 / 节点 key 摘掉(同源场景不许被改道,也不许 key 进桩的请求头);三个限速 env 本脚本自己设。收尾还原,不打印。
  for (const k of ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY', 'CHAIN_EVIDENCE_REQUEST_BUDGET', 'CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET', 'TRONSCAN_MIN_GAP_MS']) {
    const v = process.env[k];
    delete process.env[k];
    onCleanup(`还原 ${k}(不打印)`, async () => { if (v !== undefined) process.env[k] = v; else delete process.env[k]; });
  }
  const setBudget = (n: number) => {
    process.env.CHAIN_EVIDENCE_REQUEST_BUDGET = String(n);
    process.env.CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET = String(n);
  };
  process.env.TRONSCAN_MIN_GAP_MS = '1300';

  const { networkConfig } = await import('../src/lib/networks');
  const { runChainEvidenceForTenantNetwork } = await import('../src/lib/chainEvidence');
  const { dayWindowBounds, FULLY_SYNCED_BUFFER_MS, dimensionOf } = await import('../src/lib/chainEvidenceSpec');
  const { runD01ForTenantNetwork } = await import('../src/lib/cryptoRecon');
  const { runD04ForTenantNetwork } = await import('../src/lib/cryptoBalanceScreen');
  type D04ChainReader = import('../src/lib/cryptoBalanceScreen').D04ChainReader;
  type ReadResult<T> = import('../src/lib/cryptoBalanceScreen').ReadResult<T>;
  const { recordRun } = await import('../src/lib/reconEvidence');
  const { scanRangeText } = await import('../src/lib/cryptoReconRunsViewSpec');

  const nile = networkConfig(NILE);
  check('前置:NILE 走本地桩、恰好 1 个代币(每地址 1 次请求,容量 = 预算)', nile.rpcUrl === grid.url && nile.tokens.length === 1, `${nile.rpcUrl} · ${nile.tokens.length}`);
  if (failed) { process.exitCode = 1; return; }
  tronContract = nile.tokens[0].contract;
  const ARB_TOKEN = networkConfig(ARB).tokens[0];

  const stamp = Date.now().toString(36);
  const allTenantIds: string[] = [];
  const G = 3;
  const W = dateForGroup('2025-05-01', G); // 这一天轮到第 3 组
  const W0 = new Date(Date.parse(`${W}T00:00:00Z`) + 30 * DAY).toISOString().slice(0, 10); // 「旧行」那一天,离 W 足够远
  const { start, end } = dayWindowBounds(W, 0);
  tronHeadMs = end.getTime() + FULLY_SYNCED_BUFFER_MS;
  const dimNile = dimensionOf(NILE);

  // ══ 桩自检(承重入参喂错必须查不到)════════════════════════════════════════════════════
  {
    const a = tronAddr();
    tronChain.push({ txid: `self-${stamp}`, to: a, ts: start.getTime() + HOUR });
    const q = (addr: string, contract: string) => fetch(`${grid.url}/v1/accounts/${addr}/transactions/trc20?contract_address=${contract}&min_timestamp=${start.getTime()}&max_timestamp=${end.getTime() - 1}`).then((r) => r.json() as Promise<{ data: unknown[] }>);
    const right = await q(a, tronContract);
    const wrongAddr = await q(tronAddr(), tronContract);
    const wrongContract = await q(a, 'TWrongContract');
    check('桩自检 TronGrid:对的地址 + 合约查得到 1 行;换地址 / 换合约都查不到', right.data.length === 1 && wrongAddr.data.length === 0 && wrongContract.data.length === 0,
      j([right.data.length, wrongAddr.data.length, wrongContract.data.length]));
    tronChain.length = 0; tronLog.length = 0;
  }
  const PIN = 515_151;
  const PIN_TS = Date.UTC(2030, 0, 2, 12, 0, 0);
  class StubReader implements D04ChainReader {
    bal = new Map<string, bigint>();
    frz = new Map<string, boolean>();
    static k(network: string, address: string, contract: string) { return `${network}|${address.toLowerCase()}|${contract.toLowerCase()}`; }
    async pinBlock() { return { number: PIN, timestampMs: PIN_TS }; }
    async balances(args: Parameters<D04ChainReader['balances']>[0]): Promise<ReadResult<bigint>[]> {
      return args.items.map((it) => {
        if (args.blockTag !== PIN) return { ok: false as const };
        const v = this.bal.get(StubReader.k(args.network, it.address, it.tokenContract));
        return v === undefined ? { ok: false as const } : { ok: true as const, value: v };
      });
    }
    async frozen(args: Parameters<D04ChainReader['frozen']>[0]): Promise<ReadResult<boolean>[]> {
      return args.items.map((it) => {
        if (args.blockTag !== PIN) return { ok: false as const };
        return { ok: true as const, value: this.frz.get(`${StubReader.k(args.network, it.address, it.tokenContract)}|${it.fn}`) === true };
      });
    }
  }
  const reader = new StubReader();
  {
    const a = evmAddr();
    reader.bal.set(StubReader.k(ARB, a, ARB_TOKEN.contract), 5n);
    const ok = await reader.balances({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: a, tokenContract: ARB_TOKEN.contract }] });
    const badAddr = await reader.balances({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: evmAddr(), tokenContract: ARB_TOKEN.contract }] });
    const badBlock = await reader.balances({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN - 1, items: [{ address: a, tokenContract: ARB_TOKEN.contract }] });
    check('桩自检 D04 余额:对的 网络 + 块号 + 地址 + 合约 → 5;地址 / 块号不对 → 读失败(不回 0)', ok[0].ok && ok[0].value === 5n && !badAddr[0].ok && !badBlock[0].ok, j({ ok, badAddr, badBlock }));
    reader.bal.clear();
  }
  const pointQuery = async () => ({ lookupFailed: true as const });
  const opsAlertFn = async () => 'sent';

  // ══ 夹具 ════════════════════════════════════════════════════════════════════════════════
  const TM = tronAddr();
  const evmTreasury = evmAddr();
  const mkTenant = async (tag: string, config: Record<string, unknown>) => {
    const t = await prisma.tenant.create({ data: { slug: `e2e-t9b-${tag}-${stamp}`, name: `T9b 取数范围 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 0, ...config } as object } });
    trackTenant(t.id); allTenantIds.push(t.id);
    return t;
  };
  const tA = await mkTenant('a', { custody: { enabled: [NILE, ARB], tron: { verified: true }, evm: { verified: true }, treasury: { tron: [TM], evm: [evmTreasury] } } });
  const tB = await mkTenant('b', {});
  const seedOp = async (tenantId: string, perms: string[], tag: string) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `t9b-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId, email: `t9b-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T9b ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256hex(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  };
  const withPerm = await seedOp(tA.id, ['recon.manage'], 'with-perm');
  const noPerm = await seedOp(tA.id, ['approvals.review'], 'no-perm');
  const opB = await seedOp(tB.id, ['recon.manage'], 'tenant-b');
  const player = await prisma.user.create({ data: { tenantId: tA.id, username: `t9b-p-${stamp}`, passwordHash: 'x'.repeat(60) } });

  // NILE:10 个充值地址(idx 0–9,每个挂一个占位玩家号 —— 充值地址按 租户 × 玩家 × 链族 唯一)全部在窗口前入过账;idx 0/1/2 当天另有一张充值单(= 当天有动账)。
  const N = 10;
  const ACTIVE_IDX = [0, 1, 2];
  const addrs = Array.from({ length: N }, () => tronAddr());
  for (let i = 0; i < N; i++) {
    await prisma.depositAddress.create({ data: { tenantId: tA.id, userId: `${addrs[i]}-usr`, family: 'TRON', address: addrs[i], derivationIndex: i, watchUntil: null, createdAt: new Date(start.getTime() - 30 * DAY) } });
    await prisma.depositOrder.create({ data: {
      tenantId: tA.id, userId: `${addrs[i]}-usr`, method: 'CRYPTO', channel: 'mock-crypto', status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: '1',
      creditedUsdCents: 100n, address: addrs[i], network: NILE, createdAt: new Date(start.getTime() - 10 * DAY), creditedAt: new Date(start.getTime() - 10 * DAY),
    } });
  }
  for (const i of ACTIVE_IDX) {
    await prisma.depositOrder.create({ data: {
      tenantId: tA.id, userId: `${addrs[i]}-usr`, method: 'CRYPTO', channel: 'mock-crypto', status: 'CREATED', requestedCurrency: 'USDT', requestedAmount: '1',
      address: addrs[i], network: NILE, createdAt: new Date(start.getTime() + 2 * HOUR),
    } });
  }
  // ── 脚本自己按选址规则算期望(不调被测函数):全集 = 金库 ∪ 入过账的 ∪ 没入过账里轮到今天那组(本夹具没有没入过账的);
  //    计划 = 金库 > 当天有动账 > 入过账、没动账、derivationIndex % 7 === 今天那组 > 没入过账轮转;超容量从尾部截。
  const expFullSet = 1 + N;
  const expCounts = {
    treasury: 1, active: ACTIVE_IDX.length,
    creditedRotation: Array.from({ length: N }, (_, i) => i).filter((i) => !ACTIVE_IDX.includes(i) && i % 7 === G).length,
    neverCreditedRotation: 0,
  };
  const expPlanned = expCounts.treasury + expCounts.active + expCounts.creditedRotation + expCounts.neverCreditedRotation;
  const K = 3;
  check('前置:夹具让「装不下」成立(全集 > 容量)且计划 > 容量(有截掉)', expFullSet > K && expPlanned > K, j({ expFullSet, expPlanned, K }));

  // D04 夹具(ARB):3 个余额对不上的充值地址(覆盖存疑)+ 1 个被发行方拉黑的(余额对得上)。
  const U = (x: bigint) => x * 1_000_000n;
  const doubts = [evmAddr(), evmAddr(), evmAddr()];
  const frozenA = evmAddr();
  for (const addr of [...doubts, frozenA]) {
    await prisma.depositOrder.create({
      data: {
        tenantId: tA.id, userId: player.id, method: 'CRYPTO', channel: ARB.toLowerCase(), externalId: `t9b-${rnd(6)}`, status: 'CREDITED',
        address: addr, network: ARB, tokenContract: ARB_TOKEN.contract, txHash: `0x${rnd(32)}`, logIndex: 0, receivedBaseUnits: U(10n),
        requestedCurrency: ARB_TOKEN.symbol, requestedAmount: '0', creditedUsdCents: U(10n) / 10_000n, createdAt: new Date('2026-07-01T04:00:00Z'),
      },
    });
  }
  doubts.forEach((a, i) => reader.bal.set(StubReader.k(ARB, a, ARB_TOKEN.contract), U(11n) + BigInt(i)));
  reader.bal.set(StubReader.k(ARB, frozenA, ARB_TOKEN.contract), U(10n));
  reader.bal.set(StubReader.k(ARB, evmTreasury, ARB_TOKEN.contract), 0n);
  reader.frz.set(`${StubReader.k(ARB, frozenA, ARB_TOKEN.contract)}|isBlacklisted(address)`, true);
  async function moneySnapshot(tenantId: string) {
    const [journals, postings, accounts, orders] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId } }),
      prisma.posting.count({ where: { journalEntry: { tenantId } } }),
      prisma.account.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, balance: true } }),
      prisma.depositOrder.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, status: true, creditedUsdCents: true } }),
    ]);
    return j({ journals, postings, accounts, orders });
  }
  const moneyBefore = await moneySnapshot(tA.id);
  const reload = () => prisma.tenant.findUniqueOrThrow({ where: { id: tA.id } }) as Promise<Tenant>;
  const runsApi = (token: string | undefined, q: Record<string, string>) => call(`/api/admin/reconciliation/crypto/runs?${new URLSearchParams(q).toString()}`, token);
  const itemsApi = (token: string | undefined, q: Record<string, string>) => call(`/api/admin/reconciliation/crypto/d04-items?${new URLSearchParams(q).toString()}`, token);
  const cellOf = (v: ViewV, windowDate: string, trigger: string) => v.rows.find((r) => r.windowDate === windowDate && r.trigger === trigger);
  const latestChain = (windowDate: string, trigger: 'SCHEDULED' | 'MANUAL') => prisma.reconRun.findFirst({
    where: { tenantId: tA.id, dimension: dimNile, windowDate, trigger }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
  });
  const PLAN_KEYS = ['capacity', 'counts', 'fullSet', 'mode', 'planned', 'truncated', 'version'];
  const CAP_KEYS = ['capacity', 'injected', 'requestsPerAddress', 'sameSourceBudget', 'thirdPartyBudget', 'thirdPartyGapMs'];

  // ══ ① 测量工具:预算只够 K 个 → 选址 ═════════════════════════════════════════════════════════
  console.log(`① 预算 ${K}(容量 ${K})→ 选址;窗口 ${W},今天第 ${G} 组`);
  setBudget(K);
  const logFrom1 = tronLog.length;
  const ev1 = await runChainEvidenceForTenantNetwork(await reload(), NILE, W, { trigger: 'SCHEDULED' });
  const scanned1 = tronLog.slice(logFrom1).map((x) => x.addr);
  const c1 = await latestChain(W, 'SCHEDULED');
  const p1 = (c1?.scanPlan ?? null) as Record<string, unknown> | null;
  check('①a 真实取数函数写出了 CHAIN 行,本轮只扫了 K 个地址(桩收到的请求数 = K)', !!c1 && scanned1.length === K, `${scanned1.length} 个 · ${ev1.status}`);
  check('①b 取数行 scanPlan = 选址 · 全集 / 计划 / 截掉 / 各档 与脚本自己按选址规则算的相等',
    !!p1 && p1.mode === 'SELECTED' && p1.fullSet === expFullSet && p1.planned === expPlanned && p1.truncated === expPlanned - K && canon(p1.counts) === canon(expCounts),
    j({ got: p1 && { mode: p1.mode, fullSet: p1.fullSet, planned: p1.planned, truncated: p1.truncated, counts: p1.counts }, want: { expFullSet, expPlanned, truncated: expPlanned - K, expCounts } }));
  const cap1 = (p1?.capacity ?? {}) as Record<string, unknown>;
  check('①c 容量 = K,来源数值 = 本轮 env(同源 / 第三方预算 K、每地址 1 次、第三方间隔 1300ms),不是测试注入',
    cap1.capacity === K && cap1.sameSourceBudget === K && cap1.thirdPartyBudget === K && cap1.requestsPerAddress === 1 && cap1.thirdPartyGapMs === 1300 && cap1.injected === false, j(cap1));
  check('①d scanPlan 只有这些字段(无地址清单、无任何 key 字段)', j(Object.keys(p1 ?? {}).sort()) === j(PLAN_KEYS) && j(Object.keys(cap1).sort()) === j(CAP_KEYS),
    j({ plan: Object.keys(p1 ?? {}).sort(), cap: Object.keys(cap1).sort() }));
  check('①e 核不了原因后缀照旧保留(老读者不变)', !!c1?.unresolvableReason && c1.unresolvableReason.includes(`截掉 ${expPlanned - K} 个`), c1?.unresolvableReason ?? 'null');
  const d1 = await runD01ForTenantNetwork(await reload(), NILE, W, { trigger: 'SCHEDULED', pointQuery, opsAlertFn });
  const dm = await runD01ForTenantNetwork(await reload(), NILE, W, { trigger: 'MANUAL', pointQuery, opsAlertFn });
  check('①前置 D01 定时 / 手动各跑一轮(取数层核不了 → 继承核不了)', d1.status === 'unresolvable' && dm.status === 'unresolvable', j([d1.status, dm.status]));
  const v1 = (await runsApi(withPerm.token, { dimension: 'D01', network: NILE, from: W, to: W })).json?.data as ViewV;
  const row1 = v1 && cellOf(v1, W, 'SCHEDULED');
  check('①f 接口 D01 那一行「取数范围」= 同格最新 CHAIN 行(id 与 scanPlan 逐字段相同)',
    row1?.scanRange.kind === 'recorded' && row1.scanRange.chainRunId === c1?.id && canon(row1.scanRange.plan) === canon(p1), j(row1?.scanRange));
  check('①g 页面文案(纯层)= 「选址 实排 / 计划(截掉)」', !!row1 && scanRangeText(row1.scanRange as Parameters<typeof scanRangeText>[0]) === `选址 ${K} / 计划 ${expPlanned}(截掉 ${expPlanned - K})`,
    row1 ? scanRangeText(row1.scanRange as Parameters<typeof scanRangeText>[0]) : '');

  // ── 预算调够 → 同一格新一轮全扫 ─────────────────────────────────────────────────────────
  console.log('① 预算调够 → 同一格再跑一轮:全扫、截掉 0(全扫也写),接口换成最新那一行');
  setBudget(50);
  const logFrom2 = tronLog.length;
  const ev2 = await runChainEvidenceForTenantNetwork(await reload(), NILE, W, { trigger: 'SCHEDULED' });
  const scanned2 = tronLog.slice(logFrom2).map((x) => x.addr);
  const cellRows = await prisma.reconRun.findMany({ where: { tenantId: tA.id, dimension: dimNile, windowDate: W, trigger: 'SCHEDULED' }, orderBy: [{ finishedAt: 'asc' }, { id: 'asc' }] });
  const c2 = cellRows[cellRows.length - 1];
  const p2 = (c2?.scanPlan ?? null) as Record<string, unknown> | null;
  check('①h 同格已有 2 行 CHAIN,第二行全扫了全集(桩收到 全集 个请求)、取全了', cellRows.length === 2 && scanned2.length === expFullSet && ev2.status === 'complete', j([cellRows.length, scanned2.length, ev2.status]));
  check('①i 第二行 scanPlan = 全扫 · 计划 = 全集 · 截掉 0 · 各档 null · 容量 50(全扫也写)',
    !!p2 && p2.mode === 'FULL' && p2.planned === expFullSet && p2.fullSet === expFullSet && p2.truncated === 0 && p2.counts === null && (p2.capacity as Record<string, unknown>)?.capacity === 50, j(p2));
  const v2 = (await runsApi(withPerm.token, { dimension: 'D01', network: NILE, from: W, to: W })).json?.data as ViewV;
  const row2 = v2 && cellOf(v2, W, 'SCHEDULED');
  check('①j 接口同一格取的是最新那一行 CHAIN(不是第一行),文案「全扫 N 个」',
    row2?.scanRange.kind === 'recorded' && row2.scanRange.chainRunId === c2?.id && row2.scanRange.chainRunId !== c1?.id && canon(row2.scanRange.plan) === canon(p2)
    && scanRangeText(row2.scanRange as Parameters<typeof scanRangeText>[0]) === `全扫 ${expFullSet} 个`, j(row2?.scanRange));

  // ══ ② 旧行 / 没有取数行 / 结论行本身不写 ════════════════════════════════════════════════════
  console.log('② 旧行 scanPlan 为空 → 未记录;同格没有取数行 → —');
  const old = await recordRun({
    tenantId: tA.id, dimension: dimNile, windowDate: W0, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, expectedCount: 0, scannedCount: 0, startedAt: new Date(), finishedAt: new Date(),
  });
  const d0 = await runD01ForTenantNetwork(await reload(), NILE, W0, { trigger: 'SCHEDULED', pointQuery, opsAlertFn });
  const v0 = (await runsApi(withPerm.token, { dimension: 'D01', network: NILE, from: W, to: W0 })).json?.data as ViewV;
  const row0 = v0 && cellOf(v0, W0, 'SCHEDULED');
  check('②a 旧取数行(scanPlan 为空)→ 接口「未记录」,指向那一行;不是 0、不是全扫',
    row0?.scanRange.kind === 'unrecorded' && row0.scanRange.chainRunId === old.id && !row0.scanRange.plan
    && scanRangeText(row0.scanRange as Parameters<typeof scanRangeText>[0]) === '未记录', `${d0.status} · ${j(row0?.scanRange)}`);
  const rowM = v0 && cellOf(v0, W, 'MANUAL');
  check('②b 同格(W, 手动)没有取数行 → 「—」(不借别的轮次的计划)', rowM?.scanRange.kind === 'no_chain_run', j(rowM?.scanRange));
  const d01All = await prisma.reconRun.findMany({ where: { tenantId: tA.id, dimension: `D01:${NILE}` }, select: { scanPlan: true } });
  const d01Rows = d01All.length;
  const d01WithPlan = d01All.filter((r) => r.scanPlan !== null).length;
  check('②c 只写 CHAIN 行:D01 结论行的 scanPlan 全部为空', d01Rows === 3 && d01WithPlan === 0, j({ d01Rows, d01WithPlan }));
  const pageDep = await call('/admin/reconciliation/crypto?tab=deposit', withPerm.token);
  check('②d 页面结论表带「取数范围」列头', pageDep.status === 200 && pageDep.text.includes('取数范围'), String(pageDep.status));

  // ══ ③ D04 明细 ═══════════════════════════════════════════════════════════════════════════
  console.log('③ D04:3 个覆盖存疑 + 1 个被冻结');
  const r4 = await runD04ForTenantNetwork(await reload(), ARB, W, { trigger: 'SCHEDULED', reader, opsAlertFn });
  check('③前置 D04(生产代码的返回):被冻结 1 · 覆盖存疑 3', r4.tally.mismatchCount === 1 && r4.tally.pendingCount === 3, j(r4.tally));
  const obsRows = await prisma.reconObservation.findMany({ where: { tenantId: tA.id, dimension: `D04:${ARB}`, windowDate: W } });
  const exRow = await prisma.reconException.findFirst({ where: { tenantId: tA.id, dimension: 'D04', kind: 'token_frozen' } });
  const p1r = await itemsApi(withPerm.token, { network: ARB, windowDate: W, section: 'doubt', pageSize: '2', page: '1' });
  const p2r = await itemsApi(withPerm.token, { network: ARB, windowDate: W, section: 'doubt', pageSize: '2', page: '2' });
  const pg1 = p1r.json?.data as ItemsV<DoubtV>; const pg2 = p2r.json?.data as ItemsV<DoubtV>;
  check('③a 覆盖存疑分页:每页 2 → 第 1 页 2 条、第 2 页 1 条,总数 3,两页不重不漏 = 库里 3 条观测',
    p1r.status === 200 && pg1.total === 3 && pg1.items.length === 2 && pg2.items.length === 1
    && new Set([...pg1.items, ...pg2.items].map((x) => x.observationId)).size === 3
    && j([...pg1.items, ...pg2.items].map((x) => x.observationId).sort()) === j(obsRows.map((o) => o.id).sort()), j({ total: pg1?.total, n1: pg1?.items.length, n2: pg2?.items.length, obs: obsRows.length }));
  const allDoubt = [...(pg1?.items ?? []), ...(pg2?.items ?? [])];
  const fieldsOk = obsRows.every((o) => {
    const raw = o.raw as Record<string, unknown>;
    const it = allDoubt.find((x) => x.observationId === o.id);
    return !!it && it.address === raw.address && it.tokenContract === raw.tokenContract && it.symbol === raw.symbol
      && it.actualBaseUnits === raw.actualBaseUnits && it.expectedBaseUnits === raw.expectedBaseUnits && it.diffBaseUnits === raw.diffBaseUnits;
  });
  check('③b 每条覆盖存疑:地址 / 合约 / 代币 / 实读 / 应有 / 差额 与库里观测原样逐字段相同', fieldsOk && obsRows.length === 3, j(allDoubt[0]));
  check('③c 覆盖存疑的地址正好是夹具里余额对不上的那三个', j(allDoubt.map((x) => x.address?.toLowerCase()).sort()) === j(doubts.map((a) => a.toLowerCase()).sort()), j(allDoubt.map((x) => x.address)));
  const fr = await itemsApi(withPerm.token, { network: ARB, windowDate: W, section: 'frozen' });
  const frv = fr.json?.data as ItemsV<FrozenV>;
  const snap = (exRow?.theirsSnapshot ?? {}) as Record<string, unknown>;
  check('③d 被冻结:1 条,= 库里未关闭的 token_frozen 单(单号 / 地址 / 合约 / 冻结最小单位 / 美分 / 窗口日)',
    fr.status === 200 && frv.total === 1 && frv.items.length === 1 && !!exRow && frv.items[0].exceptionId === exRow.id && frv.items[0].status === exRow.status
    && frv.items[0].address === snap.address && frv.items[0].tokenContract === snap.tokenContract && frv.items[0].frozenBaseUnits === snap.frozenBalanceBaseUnits
    && frv.items[0].frozenUsdCents === snap.frozenBalanceUsdCents && frv.items[0].windowDay === exRow.windowDay
    && frv.items[0].address?.toLowerCase() === frozenA.toLowerCase(), j(frv?.items));
  const frNile = (await itemsApi(withPerm.token, { network: NILE, windowDate: W, section: 'frozen' })).json?.data as ItemsV<FrozenV>;
  check('③e 换一条链(NILE)读冻结分区 → 0 条(按链的去重键前缀筛)', frNile?.total === 0, j(frNile));
  // 关单:真实的关单要走两人复核(严重单),与本单无关;这里只把状态置成关单函数写的那个终态值,测的是「未关闭」这个读侧条件。
  await prisma.reconException.update({ where: { id: exRow!.id }, data: { status: 'CLOSED', closedAt: new Date(), closedBy: 'e2e' } });
  const frAfter = (await itemsApi(withPerm.token, { network: ARB, windowDate: W, section: 'frozen' })).json?.data as ItemsV<FrozenV>;
  check('③f 冻结单关掉之后不再列出', frAfter?.total === 0 && frAfter.items.length === 0, j(frAfter));
  for (const [q, name] of [
    [{ network: 'BITCOIN', windowDate: W, section: 'doubt' }, 'network=BITCOIN'], [{ network: ARB, windowDate: '2026-9-1', section: 'doubt' }, '窗口日格式错'],
    [{ network: ARB, windowDate: W, section: 'all' }, 'section=all'], [{ network: ARB, windowDate: W, section: 'doubt', pageSize: '101' }, 'pageSize=101'],
  ] as const) {
    const r = await itemsApi(withPerm.token, q as Record<string, string>);
    check(`③g ${name} → 400`, r.status === 400, `${r.status} ${r.text.slice(0, 80)}`);
  }

  // ══ ④ 权限 / 隔离 ═══════════════════════════════════════════════════════════════════════
  console.log('④ 权限、租户隔离');
  const qRuns = { dimension: 'D01', network: NILE, from: W, to: W0 };
  const qItems = { network: ARB, windowDate: W, section: 'doubt' };
  const ua = await runsApi(undefined, qRuns); const ub = await itemsApi(undefined, qItems);
  check('④a 未登录 → 401(结论表接口 / 明细接口)', ua.status === 401 && ub.status === 401, `${ua.status} · ${ub.status}`);
  const fa = await runsApi(noPerm.token, qRuns); const fb = await itemsApi(noPerm.token, qItems);
  check('④b 无 recon.manage → 403(两个接口)', fa.status === 403 && fb.status === 403, `${fa.status} · ${fb.status}`);
  // B 在同一格(W, 定时)也有一行自己的 D01 结论(真实判定函数跑出:B 没有取数行 → 继承核不了);A 在这一格有两行取数行。
  const dB = await runD01ForTenantNetwork(tB, NILE, W, { trigger: 'SCHEDULED', pointQuery, opsAlertFn });
  const bRuns = await runsApi(opB.token, qRuns);
  const bv = bRuns.json?.data as ViewV;
  const bRow = bv && cellOf(bv, W, 'SCHEDULED');
  const aChainIds = new Set((await prisma.reconRun.findMany({ where: { tenantId: tA.id, dimension: dimNile }, select: { id: true } })).map((r) => r.id));
  check('④c 租户 B 读同一区间 D01 NILE → 只有自己那 1 行,同格「取数范围」= 没有取数行(读不到 A 的取数行)',
    bRuns.status === 200 && bv.rows.length === 1 && bRow?.scanRange.kind === 'no_chain_run' && !aChainIds.has(bRow.scanRange.chainRunId ?? ''),
    `${dB.status} · ${bRuns.status} · ${bv?.rows.length} · ${j(bRow?.scanRange)}`);
  for (const section of ['doubt', 'frozen'] as const) {
    const rb = await itemsApi(opB.token, { network: ARB, windowDate: W, section });
    const d = rb.json?.data as ItemsV<unknown>;
    check(`④d 租户 B 读 A 同一 (链, 窗口日) 的 ${section} 明细 → 200 且 0 条`, rb.status === 200 && d.total === 0 && d.items.length === 0, `${rb.status} · ${d?.total}`);
  }

  // ══ ⑤ 不动钱 ════════════════════════════════════════════════════════════════════════════
  const moneyAfter = await moneySnapshot(tA.id);
  check('⑤ 夹具造完之后,取数两轮 + D01 / D04 判定 + 全部接口 / 页面读取前后:分录 / 分录行 / 余额 / 订单逐字段不变', moneyAfter === moneyBefore);

  // ══ 收尾 ════════════════════════════════════════════════════════════════════════════════
  console.log('收尾:删除夹具数据并回查残留');
  await purgeTenants(allTenantIds);
  const rest = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
  const tenantsLeft = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾 按删除计划逐表回查为 0,租户行为 0', rest.length === 0 && tenantsLeft === 0, j({ rest, tenantsLeft }));

  console.log(failed ? `\n❌ 有断言失败(通过 ${passed})` : `\n✅ 全部断言通过(${passed} 条)`);
  process.exitCode = failed;
}

runE2E(main, 'T9b 取数范围与地址余额明细 E2E');
