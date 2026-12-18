// 「加密渠道对账」页 · 充值 / 提现 / 归集 / 地址余额与冻结四个页签 · HTTP E2E(T9a,战役「对账优化」,台账 D-569)。
// 只连 betting_test;自建租户 + 自签会话,按 `BASE_URL` 打一个真在跑的实例。
//
// 单独手跑:BASE_URL=http://localhost:3171 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-crypto-recon-tabs.ts
//
// ── 造数:结论全部由**真实的判定函数**产生,不往 `ReconRun` 插结论行 ─────────────────────────
// D01 / D02 / D03 在本进程直调 `runD01ForTenantNetwork` / `runD02ForTenantNetwork` / `runD03ReverseForTenantNetwork`,
// D04 直调 `runD04ForTenantNetwork`。它们的**上游输入**(取数层「这一轮窗口已取全」的 `CHAIN:<网络>` 结论与链上观测)
// 用证据层自己的写入函数 `recordRun` / `recordObservation` 落 —— 与现有 `e2e-crypto-recon-d01.ts` 同一做法,不打任何真实节点。
// 桩:D01 的按哈希点查(只认登记过的 txHash,别的一律「查不了」)· D04 的链上读取(余额按 网络 + 地址 + 合约 + 块号回答,
// 冻结按 网络 + 地址 + 合约 + 函数名回答;喂错承重入参读不到 —— 开头有桩自检)。
//
// ── 它证明什么(任务卡 §2 第3条 ①–⑦)──────────────────────────────────────────────────
// ① 测量工具:同一 (ARB, W1, 定时) 真实跑两遍、第二遍结论不同(先「取数层没结论 → 核不了」,补上取数后「我方缺单 → 不一致」)
//    → 接口只返回第二遍,四个数 / 应核 / 实核 / 覆盖率 / 数据源 / 原因与库里最新一行逐字段相等;
// ② 两条链(TRON 与 Arbitrum Sepolia)同一窗口日各有结论 → 按 network 取互不混入(行 id 各是各的、差错单只数本链);
// ③ D04 一行:冻结 1 · 覆盖存疑 1 → 接口按 D04 含义给列头,页面列头是「被冻结 / 覆盖存疑」而不是「不一致 / 待判」;
// ④ 权限:未登录 401 · 无 recon.manage 403 · 租户 B 读同一区间 0 行;
// ⑤ 白名单 / 范围:dimension=D05 · network=不存在的 · 跨度 > 62 天 → 400;
// ⑥ 深链:页面「去差错台」用的那个函数拼出的地址落地后,差错台初始筛选 = 维度 + 细类 + 窗口日,按它取列表条数 = 读库;
// ⑦ 不动钱:判定轮次与全部读取前后,分录 / 余额 / 订单 / 提现逐字段不变。
// 另有:熔断行(D01 W3 101 张候选)→ 接口 circuitOpen 与库里熔断记录一致;D20 订单单按订单归到本链。

import crypto from 'node:crypto';
import type { DepositNetwork, Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { runD01ForTenantNetwork, runD02ForTenantNetwork, runD03ReverseForTenantNetwork, type PointQuery } from '../src/lib/cryptoRecon';
import { runD04ForTenantNetwork, type D04ChainReader, type ReadResult } from '../src/lib/cryptoBalanceScreen';
import { recordRun, recordObservation } from '../src/lib/reconEvidence';
import { dimensionOf as chainDimensionOf } from '../src/lib/chainEvidenceSpec';
import { CIRCUIT_BREAKER_THRESHOLD } from '../src/lib/cryptoReconSpec';
import { D04_COUNT_LABELS } from '../src/lib/cryptoReconRunsViewSpec';
import { networkConfig } from '../src/lib/networks';
import { usdCentsFromBaseUnits } from '../src/lib/fundsMath';
import { openExceptionsDeepLink, exceptionsDeepLinkFilters } from '../src/lib/reconExceptionDeepLinkSpec';
import { runE2E, trackTenant, purgeTenants, countTenantRows } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3171';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passed++; else failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

const ARB = 'ARBITRUM_SEPOLIA' as const;
const TRON = 'TRON' as const;
const ARB_TOKEN = networkConfig(ARB).tokens[0];
const PIN = 424_242;
const PIN_TS = Date.UTC(2030, 0, 2, 12, 0, 0);
const U = (n: bigint) => n * 1_000_000n;
const rnd = (n = 20) => crypto.randomBytes(n).toString('hex');
const evmAddr = () => `0x${rnd()}`;

// ── D04 链上读取桩(同 e2e-crypto-recon-d04.ts 的口径)────────────────────────────────
class StubReader implements D04ChainReader {
  bal = new Map<string, bigint>();
  frz = new Map<string, boolean>();
  static k(network: string, address: string, contract: string) { return `${network}|${address.toLowerCase()}|${contract.toLowerCase()}`; }
  async pinBlock() { return { number: PIN, timestampMs: PIN_TS }; }
  async balances(args: Parameters<D04ChainReader['balances']>[0]): Promise<ReadResult<bigint>[]> {
    return args.items.map((it) => {
      if (networkConfig(args.network).family === 'EVM' && args.blockTag !== PIN) return { ok: false as const };
      const v = this.bal.get(StubReader.k(args.network, it.address, it.tokenContract));
      return v === undefined ? { ok: false as const } : { ok: true as const, value: v };
    });
  }
  async frozen(args: Parameters<D04ChainReader['frozen']>[0]): Promise<ReadResult<boolean>[]> {
    return args.items.map((it) => {
      if (networkConfig(args.network).family === 'EVM' && args.blockTag !== PIN) return { ok: false as const };
      return { ok: true as const, value: this.frz.get(`${StubReader.k(args.network, it.address, it.tokenContract)}|${it.fn}`) === true };
    });
  }
}

interface Resp { status: number; json: Record<string, unknown> | null; text: string }
async function call(path: string, token?: string): Promise<Resp> {
  const res = await fetch(`${BASE}${path}`, { headers: token ? { cookie: `${COOKIE}=${token}` } : {}, redirect: 'manual' });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try { json = text ? JSON.parse(text) as Record<string, unknown> : null; } catch { /* 页面是 HTML */ }
  return { status: res.status, json, text };
}
interface OpenEx { dimension: string; kind: string; count: number }
interface RowV {
  runId: string; windowDate: string; trigger: string; runsInCell: number; finishedAt: string; sourceKind: string | null;
  consistentCount: number; mismatchCount: number; unresolvableCount: number; pendingCount: number;
  expectedCount: number | null; scannedCount: number | null; coveragePercent: number | null;
  unresolvableReason: string | null; error: string | null; circuitOpen: boolean; state: string; openExceptions: OpenEx[];
}
interface ViewV { dimension: string; network: string; from: string; to: string; tzOffsetMin: number; countLabels: Record<string, string> | null; rows: RowV[] }
const runs = (token: string | undefined, q: Record<string, string>) => call(`/api/admin/reconciliation/crypto/runs?${new URLSearchParams(q).toString()}`, token);
const viewOf = (r: Resp) => (r.json?.data ?? { rows: [] }) as ViewV;

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);
  const stamp = Date.now();
  const W1 = '2026-08-10'; const W2 = '2026-08-11'; const W3 = '2026-08-12';
  const at8 = (day: string, hhmm = '12:00') => new Date(`${day}T${hhmm}:00+08:00`);
  const allTenantIds: string[] = [];

  // ══ 桩自检(承重入参喂错必须读不到)══════════════════════════════════════════════════
  const reader = new StubReader();
  {
    const a = evmAddr();
    reader.bal.set(StubReader.k(ARB, a, ARB_TOKEN.contract), 5n);
    const ok = await reader.balances({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: a, tokenContract: ARB_TOKEN.contract }] });
    const badBlock = await reader.balances({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN - 1, items: [{ address: a, tokenContract: ARB_TOKEN.contract }] });
    const badAddr = await reader.balances({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: evmAddr(), tokenContract: ARB_TOKEN.contract }] });
    const badNet = await reader.balances({ network: 'ARBITRUM', rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: a, tokenContract: ARB_TOKEN.contract }] });
    check('桩自检 D04 余额:对的 网络 + 块号 + 地址 + 合约 → 5;块号 / 地址 / 网络不对 → 读失败(不回 0)',
      ok[0].ok && ok[0].value === 5n && !badBlock[0].ok && !badAddr[0].ok && !badNet[0].ok, j({ ok, badBlock, badAddr, badNet }));
    reader.frz.set(`${StubReader.k(ARB, a, ARB_TOKEN.contract)}|isBlacklisted(address)`, true);
    const f1 = await reader.frozen({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: a, tokenContract: ARB_TOKEN.contract, fn: 'isBlacklisted(address)' }] });
    const f2 = await reader.frozen({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: a, tokenContract: ARB_TOKEN.contract, fn: 'isBlackListed(address)' }] });
    check('桩自检 D04 冻结:对的函数名 → 已拉黑;函数名写错 → 查不到拉黑', f1[0].ok && f1[0].value === true && f2[0].ok && f2[0].value === false, j({ f1, f2 }));
    reader.bal.clear(); reader.frz.clear();
  }
  const knownTx = new Map<string, { found: true; equalAmount: boolean } | { found: false }>();
  const pointQueryCalls: string[] = [];
  const pointQuery: PointQuery = async (args) => {
    pointQueryCalls.push(`${args.network}:${args.txHash}`);
    if (args.network !== ARB) return { lookupFailed: true };
    return knownTx.get(args.txHash) ?? { lookupFailed: true };
  };
  {
    knownTx.set('0xself', { found: false });
    const hit = await pointQuery({ tenant: {} as Tenant, network: ARB, txHash: '0xself', logIndex: 0, receivedBaseUnits: 1n });
    const wrongTx = await pointQuery({ tenant: {} as Tenant, network: ARB, txHash: '0xother', logIndex: 0, receivedBaseUnits: 1n });
    const wrongNet = await pointQuery({ tenant: {} as Tenant, network: TRON, txHash: '0xself', logIndex: 0, receivedBaseUnits: 1n });
    check('桩自检 点查:登记过的 txHash → 按登记回答;txHash / 网络不对 → 「查不了」(绝不回「一致」)',
      j(hit) === j({ found: false }) && 'lookupFailed' in wrongTx && 'lookupFailed' in wrongNet, j({ hit, wrongTx, wrongNet }));
    knownTx.clear(); pointQueryCalls.length = 0;
  }
  const opsAlerts: string[] = [];
  const opsAlertFn = async (a: { key: string }) => { opsAlerts.push(a.key); return 'sent'; };

  // ══ 夹具 ════════════════════════════════════════════════════════════════════════════
  const treasury = evmAddr();
  const mkTenant = async (tag: string, config: Record<string, unknown>) => {
    const t = await prisma.tenant.create({ data: { slug: `e2e-t9a-${tag}-${stamp}`, name: `T9a 加密对账页签 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 480, ...config } as object } });
    trackTenant(t.id);
    allTenantIds.push(t.id);
    return t;
  };
  const tA = await mkTenant('a', { custody: { enabled: [ARB, TRON], evm: { verified: true }, tron: { verified: true }, treasury: { evm: [treasury] } } });
  const tB = await mkTenant('b', {});
  const seedOp = async (tenantId: string, perms: string[], tag: string) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `t9a-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId, email: `t9a-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T9a ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  };
  const withPerm = await seedOp(tA.id, ['recon.manage'], 'with-perm');
  const noPerm = await seedOp(tA.id, ['approvals.review'], 'no-perm');
  const opB = await seedOp(tB.id, ['recon.manage'], 'tenant-b');
  const player = await prisma.user.create({ data: { tenantId: tA.id, username: `t9a-p-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const depositAddr = evmAddr();
  await prisma.depositAddress.create({ data: { tenantId: tA.id, userId: player.id, family: 'EVM', address: depositAddr } });

  const chainOk = (tenantId: string, network: DepositNetwork, windowDate: string) => recordRun({
    tenantId, dimension: chainDimensionOf(network), windowDate, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount: 1, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: new Date(), finishedAt: new Date(),
  });
  const observe = (tenantId: string, windowDate: string, tx: string, to: string, baseUnits: bigint, from = evmAddr()) => recordObservation({
    tenantId, dimension: chainDimensionOf(ARB), windowDate, sourceKind: 'SAME_SOURCE', factKey: `${tx}:0`,
    raw: { transactionHash: tx, logIndex: 0, from, to, value: baseUnits.toString(), token: ARB_TOKEN.symbol },
  });
  const mkTx = () => `0x${rnd(32)}`;

  // W2(ARB):一笔已入账订单、链上金额对得上,但账本里没有分录(故意构造的异常,直接写订单、不经任何入账入口)→ D20 一张
  const txD20 = mkTx();
  const orderD20 = await prisma.depositOrder.create({
    data: {
      tenantId: tA.id, userId: player.id, method: 'CRYPTO', channel: ARB.toLowerCase(), externalId: `${txD20}:0`, status: 'CREDITED',
      address: depositAddr, network: ARB, tokenContract: ARB_TOKEN.contract, txHash: txD20, logIndex: 0, receivedBaseUnits: U(4n),
      requestedCurrency: ARB_TOKEN.symbol, requestedAmount: '4', confirmations: networkConfig(ARB).confirmations,
      creditedUsdCents: usdCentsFromBaseUnits(U(4n), ARB_TOKEN.decimals), createdAt: at8(W2),
    },
  });

  // D04:地址 a7 被拉黑(余额对得上)· a2 余额对不上(覆盖存疑)· 充值地址余额对得上 · 国库余额 0
  const a7 = evmAddr(); const a2 = evmAddr();
  for (const [addr, amt] of [[a7, U(10n)], [a2, U(10n)]] as const) {
    await prisma.depositOrder.create({
      data: {
        tenantId: tA.id, userId: player.id, method: 'CRYPTO', channel: ARB.toLowerCase(), externalId: `t9a-${rnd(6)}`, status: 'CREDITED',
        address: addr, network: ARB, tokenContract: ARB_TOKEN.contract, txHash: mkTx(), logIndex: 0, receivedBaseUnits: amt,
        requestedCurrency: ARB_TOKEN.symbol, requestedAmount: '0', creditedUsdCents: amt / 10_000n,
        // 入账日放在三个 D01 窗口之外:D04 只看「块时间之前入过的账」,不看窗口;放进 W1 会被 D01 当成「我方有、链上无」去点查。
        createdAt: at8('2026-07-01'),
      },
    });
  }
  reader.bal.set(StubReader.k(ARB, a7, ARB_TOKEN.contract), U(10n));
  reader.bal.set(StubReader.k(ARB, a2, ARB_TOKEN.contract), U(11n));
  reader.bal.set(StubReader.k(ARB, depositAddr, ARB_TOKEN.contract), U(4n));
  reader.bal.set(StubReader.k(ARB, treasury, ARB_TOKEN.contract), 0n);
  reader.frz.set(`${StubReader.k(ARB, a7, ARB_TOKEN.contract)}|isBlacklisted(address)`, true);
  async function moneySnapshot(tenantId: string) {
    const [journals, postings, accounts, orders, txs] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId } }),
      prisma.posting.count({ where: { journalEntry: { tenantId } } }),
      prisma.account.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, balance: true } }),
      prisma.depositOrder.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, status: true, creditedUsdCents: true, receivedBaseUnits: true } }),
      prisma.transaction.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, status: true, amount: true, payoutStatus: true } }),
    ]);
    return j({ journals, postings, accounts, orders, txs });
  }
  const moneyBefore = await moneySnapshot(tA.id);
  const dbLatest = (tenantId: string, dimension: string, windowDate: string, trigger = 'SCHEDULED') => prisma.reconRun.findFirst({
    where: { tenantId, dimension, windowDate, trigger: trigger as 'SCHEDULED' }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
  });
  const sameRow = (api: RowV | undefined, db: Awaited<ReturnType<typeof dbLatest>>) => !!api && !!db
    && api.runId === db.id && api.consistentCount === db.consistentCount && api.mismatchCount === db.mismatchCount
    && api.unresolvableCount === db.unresolvableCount && api.pendingCount === db.pendingCount
    && api.expectedCount === db.expectedCount && api.scannedCount === db.scannedCount
    && api.sourceKind === db.sourceKind && api.unresolvableReason === db.unresolvableReason && api.error === db.error
    && new Date(api.finishedAt).getTime() === db.finishedAt.getTime()
    && api.coveragePercent === (db.expectedCount && db.scannedCount !== null && db.expectedCount > 0 ? Math.floor((db.scannedCount * 100) / db.expectedCount) : null);
  const unclosed = { in: ['OPEN', 'CLAIMED', 'PENDING_REVIEW'] as ('OPEN' | 'CLAIMED' | 'PENDING_REVIEW')[] };

  // ══ 真实判定轮次 ══════════════════════════════════════════════════════════════════
  console.log('真实判定:D01 ARB W1 两遍(结论不同)· TRON W1 · ARB W2(D20)· ARB W3(熔断)· D02 / D03 ARB W1 · D04 ARB W1');
  const r1a = await runD01ForTenantNetwork(tA, ARB, W1, { trigger: 'SCHEDULED', pointQuery, opsAlertFn });
  check('①前置 第一遍(取数层还没有这个窗口的结论)→ 核不了 1', r1a.status === 'unresolvable' && r1a.tally.unresolvableCount === 1, j(r1a.tally));
  await chainOk(tA.id, ARB, W1);
  const txMissing = mkTx();
  await observe(tA.id, W1, txMissing, depositAddr, U(100n));
  const r1b = await runD01ForTenantNetwork(tA, ARB, W1, { trigger: 'SCHEDULED', pointQuery, opsAlertFn });
  check('①前置 第二遍(补上取数 + 链上一笔我方无单的转入)→ 不一致 1、新建 1 张', r1b.tally.mismatchCount === 1 && r1b.tally.unresolvableCount === 0 && r1b.builtExceptions === 1, j(r1b));
  await chainOk(tA.id, TRON, W1);
  const rT = await runD01ForTenantNetwork(tA, TRON, W1, { trigger: 'SCHEDULED', pointQuery, opsAlertFn });
  check('②前置 TRON W1 一轮(取数层有结论、无转入无订单)', !!rT && rT.tally.mismatchCount === 0, j(rT.tally));
  await chainOk(tA.id, ARB, W2);
  await observe(tA.id, W2, txD20, depositAddr, U(4n));
  const r2 = await runD01ForTenantNetwork(tA, ARB, W2, { trigger: 'SCHEDULED', pointQuery, opsAlertFn });
  const exD20 = await prisma.reconException.findFirst({ where: { tenantId: tA.id, dimension: 'D20', orderId: orderD20.id } });
  check('前置 ARB W2:链上对得上、账本没分录 → 1 张 D20 账本闭合单', r2.tally.mismatchCount === 1 && !!exD20 && exD20.windowDay === W2, j({ t: r2.tally, ex: exD20?.dedupeKey }));
  await chainOk(tA.id, ARB, W3);
  for (let i = 0; i <= CIRCUIT_BREAKER_THRESHOLD; i++) await observe(tA.id, W3, mkTx(), depositAddr, U(1n));
  const r3 = await runD01ForTenantNetwork(tA, ARB, W3, { trigger: 'SCHEDULED', pointQuery, opsAlertFn });
  check('前置 ARB W3:101 张候选 → 熔断(0 建单)', r3.status === 'circuit_broken' && r3.builtExceptions === 0, j({ s: r3.status, b: r3.builtExceptions }));
  const r02 = await runD02ForTenantNetwork(tA, ARB, W1, { trigger: 'SCHEDULED', pointQuery, opsAlertFn });
  const r03 = await runD03ReverseForTenantNetwork(tA, ARB, W1, { trigger: 'SCHEDULED', opsAlertFn });
  check('前置 D02 / D03 ARB W1 各跑一轮', !!r02 && !!r03, j({ d02: r02.status, d03: r03.status }));

  const r04 = await runD04ForTenantNetwork(tA, ARB, W1, { trigger: 'SCHEDULED', reader, opsAlertFn });
  check('③前置 D04 ARB W1(生产代码的返回):被冻结 1 · 覆盖存疑 1', r04.tally.mismatchCount === 1 && r04.tally.pendingCount === 1, j(r04.tally));
  check('前置 点查桩没被误调(本单夹具里没有「我方有、链上无」的单)', pointQueryCalls.length === 0, j(pointQueryCalls));

  // ══ ① 测量工具 ══════════════════════════════════════════════════════════════════════
  console.log('① 同一格两遍 → 接口只给第二遍,逐字段 = 库');
  const vA = viewOf(await runs(withPerm.token, { dimension: 'D01', network: ARB, from: W1, to: W3 }));
  const a1 = vA.rows.find((r) => r.windowDate === W1 && r.trigger === 'SCHEDULED');
  const d1 = await dbLatest(tA.id, `D01:${ARB}`, W1);
  const cell = await prisma.reconRun.findMany({ where: { tenantId: tA.id, dimension: `D01:${ARB}`, windowDate: W1, trigger: 'SCHEDULED' }, orderBy: { finishedAt: 'asc' } });
  check('①a 库里 (ARB, W1, 定时) 有 2 行,两行结论不同', cell.length === 2 && cell[0].unresolvableCount === 1 && cell[1].mismatchCount === 1, j(cell.map((c) => [c.unresolvableCount, c.mismatchCount])));
  check('①b 接口这一格只返回 1 行', vA.rows.filter((r) => r.windowDate === W1 && r.trigger === 'SCHEDULED').length === 1);
  check('①c 这一行 = 库里最新一行,逐字段(id / 四个数 / 应核 / 实核 / 覆盖率 / 数据源 / 原因 / 错误 / 时刻)', sameRow(a1, d1), `${j(a1)} vs ${j(d1)}`);
  check('①d 且 ≠ 第一遍(不是取了旧的那一行),跑过 2 轮', a1?.runId === cell[1].id && a1.runId !== cell[0].id && a1.runsInCell === 2 && a1.state === 'mismatch', j(a1));
  const dbEx1 = await prisma.reconException.groupBy({ by: ['dimension', 'kind'], where: { tenantId: tA.id, dimension: { in: ['D01', 'D20'] }, windowDay: W1, status: unclosed }, _count: { _all: true } });
  check('①e 未关闭差错单 = 库(D01 · ours_missing 1)', j(a1?.openExceptions) === j(dbEx1.map((r) => ({ dimension: r.dimension, kind: r.kind, count: r._count._all }))) && a1?.openExceptions[0]?.kind === 'ours_missing', j(a1?.openExceptions));
  check('①f 窗口日按租户日界:接口回 tzOffsetMin = 480', vA.tzOffsetMin === 480, String(vA.tzOffsetMin));
  const a2r = vA.rows.find((r) => r.windowDate === W2);
  check('①g W2 一行 = 库,D20 订单单按订单归到本链(D20 · ledger_link_missing 1)', sameRow(a2r, await dbLatest(tA.id, `D01:${ARB}`, W2))
    && j(a2r?.openExceptions) === j([{ dimension: 'D20', kind: 'ledger_link_missing', count: 1 }]), j(a2r?.openExceptions));
  const a3r = vA.rows.find((r) => r.windowDate === W3);
  const cb3 = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tA.id, dimension: `D01:${ARB}`, windowDate: W3 }, orderBy: { createdAt: 'desc' } });
  check('①h 熔断行:库里熔断记录 OPEN ⇔ 接口 circuitOpen,标签态 = 已熔断,四个数 = 库', cb3?.status === 'OPEN' && a3r?.circuitOpen === true && a3r.state === 'circuit_open' && sameRow(a3r, await dbLatest(tA.id, `D01:${ARB}`, W3)), j(a3r));
  for (const dim of ['D02', 'D03'] as const) {
    const v = viewOf(await runs(withPerm.token, { dimension: dim, network: ARB, from: W1, to: W1 }));
    check(`①i ${dim} ARB W1 一行 = 库里 ${dim}:${ARB} 最新一行`, v.rows.length === 1 && sameRow(v.rows[0], await dbLatest(tA.id, `${dim}:${ARB}`, W1)), j(v.rows));
  }

  // ══ ② 两条链互不混入 ════════════════════════════════════════════════════════════════
  console.log('② 两条链同一窗口日 → 按 network 取互不混入');
  const vT = viewOf(await runs(withPerm.token, { dimension: 'D01', network: TRON, from: W1, to: W3 }));
  const dT = await dbLatest(tA.id, `D01:${TRON}`, W1);
  check('②a TRON 只有 W1 一行,= 库里 D01:TRON 最新一行', vT.rows.length === 1 && sameRow(vT.rows[0], dT), j(vT.rows));
  check('②b 两条链同一 (W1, 定时) 各是各的行(runId 不同)', !!a1 && !!vT.rows[0] && a1.runId !== vT.rows[0].runId);
  check('②c ARB 的差错单不算进 TRON 那一行(本链 0 张)', vT.rows[0]?.openExceptions.length === 0, j(vT.rows[0]?.openExceptions));
  check('②d ARB 接口的行全是 D01:ARB 的 run(一行都没混进 TRON)', (await prisma.reconRun.count({ where: { id: { in: vA.rows.map((r) => r.runId) }, dimension: `D01:${ARB}` } })) === vA.rows.length && vA.rows.length === 3, String(vA.rows.length));

  // ══ ③ D04 ══════════════════════════════════════════════════════════════════════════
  console.log('③ D04 一行:冻结 1 · 覆盖存疑 1');
  const v4 = viewOf(await runs(withPerm.token, { dimension: 'D04', network: ARB, from: W1, to: W1 }));
  const r4 = v4.rows[0];
  check('③a D04 一行 = 库里 D04:ARB 最新一行,不一致(被冻结)1 · 待判(覆盖存疑)1', v4.rows.length === 1 && sameRow(r4, await dbLatest(tA.id, `D04:${ARB}`, W1)) && r4.mismatchCount === 1 && r4.pendingCount === 1, j(r4));
  check('③b 接口给 D04 的列头含义(被冻结 / 覆盖存疑 / 无异常),D01 给 null(沿用通用四词)', j(v4.countLabels) === j(D04_COUNT_LABELS) && vA.countLabels === null, j({ d04: v4.countLabels, d01: vA.countLabels }));
  check('③c D04 未关闭差错单 = token_frozen 1', j(r4?.openExceptions) === j([{ dimension: 'D04', kind: 'token_frozen', count: 1 }]), j(r4?.openExceptions));
  const pageBal = await call('/admin/reconciliation/crypto?tab=balance', withPerm.token);
  check('③d 页面 地址余额与冻结 页签:列头是「无异常 / 被冻结 / 核不了 / 覆盖存疑」', pageBal.status === 200 && ['无异常', '被冻结', '覆盖存疑'].every((w) => pageBal.text.includes(`>${w}<`)), String(pageBal.status));
  const pageDep = await call('/admin/reconciliation/crypto?tab=deposit', withPerm.token);
  check('③e 页面 充值 页签:列头是通用四词,不出现 D04 那组词', pageDep.status === 200 && pageDep.text.includes('>不一致<') && pageDep.text.includes('>待判<') && !pageDep.text.includes('>被冻结<'), String(pageDep.status));
  check('③f 页面带四个页签与本租户两条链(Tron / Arbitrum Sepolia)', ['充值', '提现', '归集', '地址余额与冻结', 'Arbitrum Sepolia'].every((w) => pageDep.text.includes(w)), '');

  // ══ ④ 权限 / 隔离 ═══════════════════════════════════════════════════════════════════
  console.log('④ 权限、租户隔离');
  const qA = { dimension: 'D01', network: ARB, from: W1, to: W3 };
  const unauth = await runs(undefined, qA);
  check('④a 未登录 → 401', unauth.status === 401, String(unauth.status));
  const forb = await runs(noPerm.token, qA);
  check('④b 无 recon.manage → 403', forb.status === 403, `${forb.status} ${forb.text.slice(0, 80)}`);
  const aIds = new Set((await prisma.reconRun.findMany({ where: { tenantId: tA.id }, select: { id: true } })).map((r) => r.id));
  for (const [dim, net] of [['D01', ARB], ['D01', TRON], ['D04', ARB]] as const) {
    const rb = await runs(opB.token, { dimension: dim, network: net, from: W1, to: W3 });
    const vb = viewOf(rb);
    check(`④c 租户 B 读同一区间 ${dim} ${net} → 200 且 0 行(没有一行是 A 的)`, rb.status === 200 && vb.rows.length === 0 && !vb.rows.some((r) => aIds.has(r.runId)), `${rb.status} · ${vb.rows.length}`);
  }
  const pageUnauth = await call('/admin/reconciliation/crypto');
  const pageNoPerm = await call('/admin/reconciliation/crypto', noPerm.token);
  // 页面流式输出时 Next 会把 redirect 写进 200 的正文(digest / meta refresh),两种形态都认(同 e2e-fiat-recon-page.ts)
  const redirectOf = (r: Resp) => {
    const m = r.text.match(/NEXT_REDIRECT;(?:replace|push);([^;"]+);/) ?? r.text.match(/http-equiv="refresh" content="\d+;url=([^"]+)"/);
    return r.status >= 300 && r.status < 400 ? 'status' : m ? m[1] : null;
  };
  check('④d 页面:未登录跳登录、无权限弹回(不停在本页、不渲染结论表)',
    !!redirectOf(pageUnauth) && !!redirectOf(pageNoPerm) && !pageNoPerm.text.includes('>未关闭差错单<'), `${pageUnauth.status}:${redirectOf(pageUnauth)} · ${pageNoPerm.status}:${redirectOf(pageNoPerm)}`);

  // ══ ⑤ 白名单 / 范围 ═════════════════════════════════════════════════════════════════
  console.log('⑤ 白名单与范围');
  for (const [q, name] of [
    [{ dimension: 'D05', network: ARB }, 'dimension=D05'], [{ dimension: 'D20', network: ARB }, 'dimension=D20'],
    [{ dimension: `D01:${ARB}`, network: ARB }, 'dimension=D01:<网络>'], [{ dimension: 'CHAIN', network: ARB }, 'dimension=CHAIN'],
    [{ dimension: 'D01', network: 'BITCOIN' }, 'network=BITCOIN'], [{ dimension: 'D01', network: '' }, 'network 空'],
    [{ dimension: 'D01', network: ARB, from: '2026-05-31', to: '2026-08-01' }, '跨度 63 天'],
    [{ dimension: 'D01', network: ARB, from: W1 }, '只给开始日期'],
  ] as const) {
    const r = await runs(withPerm.token, q as Record<string, string>);
    check(`⑤ ${name} → 400`, r.status === 400, `${r.status} ${r.text.slice(0, 80)}`);
  }
  const ok62 = await runs(withPerm.token, { dimension: 'D01', network: ARB, from: '2026-06-01', to: '2026-08-01' });
  check('⑤ 恰好 62 天 → 200', ok62.status === 200, String(ok62.status));
  const dflt = viewOf(await runs(withPerm.token, { dimension: 'D01', network: ARB }));
  check('⑤ 不给日期 → 默认 30 个窗口日', (Date.parse(dflt.to) - Date.parse(dflt.from)) / 86_400_000 === 29, `${dflt.from}~${dflt.to}`);

  // ══ ⑥ 深链 ══════════════════════════════════════════════════════════════════════════
  console.log('⑥ 「去差错台」深链落地');
  const href = openExceptionsDeepLink(W1, a1?.openExceptions ?? [], 'D01');
  const parsed = exceptionsDeepLinkFilters(Object.fromEntries(new URL(href, BASE).searchParams));
  check('⑥a 页面用的深链(接口给的那一格差错单)解析回 = 维度 D01 + 细类 ours_missing + 窗口日 W1', j(parsed) === j({ dimension: 'D01', kind: 'ours_missing', windowDay: W1 }), `${href} → ${j(parsed)}`);
  const landing = await call(href, withPerm.token);
  const flat = landing.text.replace(/\\/g, '');
  check('⑥b 打开深链页面 200,差错台拿到这三格作为初始筛选', landing.status === 200 && flat.includes(`"initialFilters":{"dimension":"D01","kind":"ours_missing","windowDay":"${W1}"}`), `${landing.status} · ${(flat.match(/"initialFilters":[^}]*\}?/) ?? ['(没找到)'])[0]}`);
  const list = await call(`/api/admin/reconciliation/exceptions?${new URLSearchParams({ view: 'all', pageSize: '100', ...(parsed as Record<string, string>) }).toString()}`, withPerm.token);
  const total = Number((list.json?.data as { total?: number } | undefined)?.total ?? -1);
  const dbCount = await prisma.reconException.count({ where: { tenantId: tA.id, dimension: 'D01', kind: 'ours_missing', windowDay: W1 } });
  const allCount = await prisma.reconException.count({ where: { tenantId: tA.id } });
  check('⑥c 按初始筛选取列表:条数 = 读库,且 < 本租户全部差错单', list.status === 200 && total === dbCount && dbCount === 1 && allCount > total, `筛 ${total} · 库 ${dbCount} · 全部 ${allCount}`);

  // ══ ⑦ 不动钱 ════════════════════════════════════════════════════════════════════════
  console.log('⑦ 不动钱');
  const moneyAfter = await moneySnapshot(tA.id);
  check('⑦ 夹具造完之后,D01–D04 全部判定轮次 + 全部接口 / 页面读取前后:分录 / 分录行 / 余额 / 订单 / 提现逐字段不变', moneyAfter === moneyBefore);

  // ══ 收尾 ════════════════════════════════════════════════════════════════════════════
  console.log('收尾:删除夹具数据并回查残留');
  await purgeTenants(allTenantIds);
  const rest = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
  const tenantsLeft = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾 按删除计划逐表回查为 0,租户行为 0', rest.length === 0 && tenantsLeft === 0, j({ rest, tenantsLeft }));

  console.log(failed ? `\n❌ 有断言失败(通过 ${passed})` : `\n✅ 全部断言通过(${passed} 条)`);
  process.exitCode = failed;
}

runE2E(main, 'T9a 加密对账四个页签 E2E');
