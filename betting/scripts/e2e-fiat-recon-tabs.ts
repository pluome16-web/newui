// 「法币渠道对账」页第二段 · 逐笔复核 / 余额粗核 / 费率核对三个只读页签 · HTTP E2E(T11b,战役「对账优化」,台账 D-550)。
// 只连 betting_test;自建租户 + 自签会话,按 `BASE_URL` 打一个真在跑的实例。
//
// 单独手跑:BASE_URL=http://localhost:3151 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-fiat-recon-tabs.ts
//
// ── SGPay 用本地桩,不调真实 SGPay ────────────────────────────────────────────────
// 桩是 HTTP 服务器,夹具租户配置的 api 域名指向它:查单**按 order_no 返回那一张单**(不在桩里 = 10117 查无此单),
// 查余额**按 mid 返回那个商户号的余额**(不认识的商户号 = 业务错误码,不是 0)。不看入参一律回「成功」的桩不许出现。
// 夹具结论全部由**真实的** D05 / D06 / D21 一轮产生(`runD05ForTenantChannel` · `runFiatBalanceReconSweep`,
// 在本进程直调),**不往 `ReconRun` 插行** —— 否则测不出接口取错维度 / 取错轮次。
//
// ── 它证明什么(任务卡 §2 第2条 ①–⑥)──────────────────────────────────────────────
// ① 测量工具:D05 窗口 W1 一致 2 · 不一致 1 · 核不了 1(覆盖 3/4);D06 窗口 D1 超容差(balance_down);D21 窗口 W3
//    1 张 fee_diff + 1 张核不了;D05 窗口 W4 熔断 —— 接口返回的每个数与 `ReconRun` / `ReconException` /
//    `ReconCircuitBreak` / `ChannelBalanceSnapshot` 读库逐一相等,并与夹具设计的数相等;
// ② 同一窗口同一轮次跑两遍(第二遍结论不同)→ 接口只返回最新那一条、不重复计;另一轮次(T+7)单独一行;
// ③ 权限:未登录 401 · 无 recon.manage 403 · 租户 B 读同一区间 → 只得到 B 自己的(空)· dimension=D01:TRON → 400
//    (外加:未接入的通道 / 只给一头日期 / 超过 62 天 → 400);
// ④ 在用但没配合同价的子通道出现在费率页签的提醒列表;配上后消失;
// ⑤ 差错台深链:按 `dimension=D05&kind=amount_diff` 打开 → 页面把这两格作为初始筛选交给差错台,按它取列表 →
//    条数 = 读库条数(且 ≠ 不筛的条数);带 window 的深链同理;
// ⑥ 不动钱:夹具造完之后,全部核对轮次 + 全部接口 / 页面读取前后,分录、余额、订单状态逐字段不变。

import http from 'node:http';
import crypto, { randomBytes } from 'node:crypto';
import type { Tenant, DepositOrder } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { encryptSecret } from '../src/lib/secretBox';
import { sgpaySign } from '../src/lib/sgpaySign';
import { createSgpayOrder } from '../src/lib/deposits';
import { runD05ForTenantChannel } from '../src/lib/fiatRecon';
import { runFiatBalanceReconSweep } from '../src/lib/fiatBalanceRecon';
import { fiatObservationDimension, fiatObservationFactKey } from '../src/lib/fiatReconSpec';
import { d06DedupeKey } from '../src/lib/fiatBalanceSpec';
import { CIRCUIT_BREAKER_THRESHOLD } from '../src/lib/cryptoReconSpec';
import { recordObservation } from '../src/lib/reconEvidence';
import { updateTenantConfig } from '../src/lib/tenant';
import { exceptionsDeepLinkHref, exceptionsDeepLinkFilters } from '../src/lib/reconExceptionDeepLinkSpec';
import { POST as paymentsPost } from '../src/app/api/integrations/payments/[channel]/route';
import { runE2E, trackTenant, purgeTenants, countTenantRows } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3151';
const COOKIE = 'bs_admin_session';
const CH = 'sgpay';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
// 测试用凭据每次现生成:源码、日志、留档里都不出现任何一个 key 的原文。
const API_KEY = randomBytes(16).toString('hex');
const SIGN_KEY = randomBytes(16).toString('hex');

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passed++; else failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

// ── 桩:查单按 order_no、查余额按 mid ──────────────────────────────────────────────
interface StubOrder { status: 'inprogress' | 'succeeded' | 'failed'; actual: string; fee: string; no: string; amount: string }
const stub = {
  orders: new Map<string, StubOrder>(),
  fail: new Set<string>(),
  balances: new Map<string, string>(),
  log: [] as { kind: 'query' | 'balance'; key: string; mid: string }[],
};
function startStub(): Promise<{ server: http.Server; base: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        const send = (o: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
        const orderNo = String(body.order_no ?? '');
        const mid = String(body.mid ?? '');
        if (req.url === '/api/v3/deposits') {
          const no = `SG${orderNo.slice(-10)}`;
          stub.orders.set(orderNo, { status: 'inprogress', actual: '', fee: '', no, amount: String(body.amount ?? '') });
          return send({ code: 200, message: 'OK', data: { no, order_no: orderNo, url: 'https://stub.example.com/cashier/x' } });
        }
        if (req.url === '/api/v3/deposits/query') {
          stub.log.push({ kind: 'query', key: orderNo, mid });
          if (stub.fail.has(orderNo)) return send({}, 500);
          const o = stub.orders.get(orderNo);
          if (!o) return send({ code: 10117, message: '订单不存在' });
          return send({
            code: 200, message: 'OK',
            data: { mid, no: o.no, order_no: orderNo, amount: o.amount, actual_amount: o.actual, fee: o.fee, status: o.status, sign: 'stub-sign-derived' },
          });
        }
        if (req.url === '/api/v3/balance') {
          stub.log.push({ kind: 'balance', key: mid, mid });
          const bal = stub.balances.get(mid);
          if (bal === undefined) return send({ code: 10001, message: '商户号不存在' });
          return send({ code: 200, message: 'OK', data: { mid, balance: bal, available_balance: '0.01', sign: 'stub-sign-derived' } });
        }
        send({ code: -9999, message: 'unknown path' });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` }));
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

// 接口响应形状(`jsonOk` 序列化后)
interface OpenEx { dimension: string; kind: string; count: number }
interface SnapV { snapshotDate: string; takenAt: string; balanceMinor: string }
interface RowV {
  runId: string; windowDate: string; trigger: string; runsInCell: number; finishedAt: string; sourceKind: string | null;
  consistentCount: number; mismatchCount: number; unresolvableCount: number; pendingCount: number;
  expectedCount: number | null; scannedCount: number | null; coveragePercent: number | null;
  unresolvableReason: string | null; error: string | null; circuitOpen: boolean; state: string; openExceptions: OpenEx[];
  balance?: {
    prev: SnapV | null; next: SnapV | null;
    ours: { count: number; paidMinor: string; feeMinor: string; netMinor: string; unknownCount: number } | null;
    theirsDeltaMinor: string | null; diffMinor: string | null; toleranceMinor: string | null;
  };
}
interface ViewV { dimension: string; channel: string; currency: string; from: string; to: string; rows: RowV[]; missingContractFee?: { applicable: boolean; subChannels: { code: string; name: string }[] } }

async function runs(token: string | undefined, q: Record<string, string>): Promise<Resp> {
  return call(`/api/admin/reconciliation/fiat/runs?${new URLSearchParams(q).toString()}`, token);
}
const viewOf = (r: Resp) => (r.json?.data ?? { rows: [] }) as ViewV;

/** UTC+8 该日中午(D05 窗口内的确定时刻)。 */
const noon8 = (day: string) => new Date(`${day}T04:00:00Z`);
/** UTC+8 该日该时刻。 */
const at8 = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`);

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);
  process.env.SGPAY_E2E_ALLOW_LOCAL = '1';
  const stamp = Date.now();
  const { server, base } = await startStub();

  const channels = [
    { code: 'alipay', name: '支付宝', enabled: true, minCny: '1.00', maxCny: '10000.00' },
    { code: 'wechat', name: '微信', enabled: true, minCny: '1.00', maxCny: '10000.00' },
    { code: 'card', name: '银行卡', enabled: false, minCny: '1.00', maxCny: '10000.00' },
  ];
  // alipay 合同价 0.50% + 0.90 元:720.00 → 3.60 + 0.90 = 4.50;wechat 在用但不配(④);card 关着(不算「在用」)。
  const sgCfg = (mid: string) => ({
    sgpay: {
      enabled: true, apiBase: base, mid, apiKey: encryptSecret(API_KEY), signKey: encryptSecret(SIGN_KEY),
      rates: { CNY: '7.20' }, ratesUpdatedAt: new Date().toISOString(), callbackIps: [], channels,
      contractFees: { alipay: { rateBps: 50, fixedMinor: '90' } },
    },
  });
  const allTenantIds: string[] = [];
  const midOf = new Map<string, string>();
  const mkTenant = async (tag: string) => {
    const mid = `t11b${tag}${stamp}`;
    const t = await prisma.tenant.create({
      data: { slug: `e2e-t11b-${tag}-${stamp}`, name: `T11b 法币对账页签 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 480, fiatPay: sgCfg(mid) } },
    });
    trackTenant(t.id);
    allTenantIds.push(t.id);
    midOf.set(t.id, mid);
    return t;
  };
  const seedOp = async (tenantId: string, perms: string[], tag: string) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `t11b-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId, email: `t11b-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T11b ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  };

  const tA = await mkTenant('a');
  const tB = await mkTenant('b');
  const withPerm = await seedOp(tA.id, ['recon.manage'], 'with-perm');
  const noPerm = await seedOp(tA.id, ['approvals.review'], 'no-perm');
  const opB = await seedOp(tB.id, ['recon.manage'], 'tenant-b');

  const users: string[] = [];
  for (let i = 0; i < 6; i++) users.push((await prisma.user.create({ data: { tenantId: tA.id, username: `t11b-a-${i}-${stamp}`, passwordHash: 'x'.repeat(60) } })).id);
  let userSeq = 0;
  // 熔断窗口的 101 张单挂在单独一名玩家名下:建单入口按玩家滚动 24 小时限 20 单,别占了轮流建单那几名的额度。
  const bulkUser = (await prisma.user.create({ data: { tenantId: tA.id, username: `t11b-a-bulk-${stamp}`, passwordHash: 'x'.repeat(60) } })).id;

  /** 真实建单入口(桩登记该单为处理中;合同价快照由建单入口按当时配置写进元数据)。 */
  async function mkOrder(t: Tenant, amount: string, gateway = 'alipay'): Promise<DepositOrder> {
    const r = await createSgpayOrder({ tenantId: t.id, userId: users[userSeq++ % users.length], gateway, amountCny: amount, ip: '1.2.3.4', host: 'e2e.local' });
    return r.order;
  }
  function stubSet(orderId: string, p: Partial<StubOrder>) {
    const cur = stub.orders.get(orderId) ?? { status: 'inprogress', actual: '', fee: '', no: `SG${orderId.slice(-10)}`, amount: '' };
    stub.orders.set(orderId, { ...cur, ...p });
  }
  /** 真实回调入账(SGPay 验签回调路径,带实付与手续费),桩同步成「成功」,再把 creditedAt 挪到窗口里。 */
  async function creditViaCallback(t: Tenant, order: DepositOrder, when: Date, actual: string, fee: string) {
    stubSet(order.id, { status: 'succeeded', actual, fee });
    const no = stub.orders.get(order.id)!.no;
    const data: Record<string, unknown> = {
      mid: midOf.get(t.id), no, order_no: order.id, amount: order.requestedAmount, actual_amount: actual, fee,
      created_time: 1745122142, deposit_time: 1745122200, notify_time: 1745122206, status: 'succeeded', payer_name: '张友', orig_amount: order.requestedAmount,
    };
    const req = new Request('http://e2e.local/api/integrations/payments/sgpay', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 200, message: 'OK', data: { ...data, sign: sgpaySign(data, SIGN_KEY) } }),
    });
    const res = await paymentsPost(req, { params: { channel: 'sgpay' } });
    if (res.status !== 200) throw new Error(`回调入账失败 ${res.status}`);
    const row = await prisma.depositOrder.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } });
    if (row.status !== 'CREDITED') throw new Error(`回调后订单不是已入账:${row.status}`);
    await prisma.depositOrder.update({ where: { id: order.id }, data: { creditedAt: when } });
  }
  async function moneySnapshot(tenantId: string) {
    const [journals, accounts, orders] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId } }),
      prisma.account.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, balance: true } }),
      prisma.depositOrder.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, status: true, creditedUsdCents: true, creditedAt: true, reconStatus: true } }),
    ]);
    return j({ journals, accounts, orders });
  }
  const unclosed = { in: ['OPEN', 'CLAIMED', 'PENDING_REVIEW'] as ('OPEN' | 'CLAIMED' | 'PENDING_REVIEW')[] };
  /** 库里这个 (维度, 窗口, 轮次) 的最新一行结论(独立于接口的取法:DB 端排序取第一行)。 */
  const dbLatest = (dimension: string, windowDate: string, trigger: string) => prisma.reconRun.findFirst({
    where: { tenantId: tA.id, dimension, windowDate, trigger: trigger as 'RECHECK_T1' },
    orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
  });
  const dbOpenEx = async (dimensions: string[], windowDay: string) => {
    const rows = await prisma.reconException.groupBy({
      by: ['dimension', 'kind'], where: { tenantId: tA.id, dimension: { in: dimensions }, windowDay, status: unclosed }, _count: { _all: true },
    });
    return rows.map((r) => ({ dimension: r.dimension, kind: r.kind, count: r._count._all })).sort((a, b) => (a.dimension + a.kind).localeCompare(b.dimension + b.kind));
  };
  const sameRow = (api: RowV | undefined, db: Awaited<ReturnType<typeof dbLatest>>) => !!api && !!db
    && api.runId === db.id && api.consistentCount === db.consistentCount && api.mismatchCount === db.mismatchCount
    && api.unresolvableCount === db.unresolvableCount && api.pendingCount === db.pendingCount
    && api.expectedCount === db.expectedCount && api.scannedCount === db.scannedCount
    && api.sourceKind === db.sourceKind && api.unresolvableReason === db.unresolvableReason
    && new Date(api.finishedAt).getTime() === db.finishedAt.getTime();

  const W1 = '2026-08-01'; const W2 = '2026-08-02'; const W3 = '2026-08-03'; const W4 = '2026-08-04';
  const D1 = '2026-07-01'; const D2 = '2026-07-02'; const D3 = '2026-07-03';
  const opsAlerts: string[] = [];
  const opsAlertFn = async (a: { key: string }) => { opsAlerts.push(a.key); return 'sent'; };

  try {
    // ══ 夹具(全部动钱的步骤都在这里做完,之后只跑核对与读取)══════════════════════════════
    console.log('夹具:真实建单 / 回调入账,之后挪到窗口里');
    // W1(D05):o1 一致(D05 + D20 = 一致 2)· o2 我方过期、对方成功(不一致 1)· o3 我方失败、查单失败(核不了 1)
    const o1 = await mkOrder(tA, '720.00'); await creditViaCallback(tA, o1, noon8(W1), '720.00', '4.50');
    const o2 = await mkOrder(tA, '720.00'); stubSet(o2.id, { status: 'succeeded', actual: '720.00', fee: '4.50' });
    await prisma.depositOrder.update({ where: { id: o2.id }, data: { status: 'EXPIRED', expiresAt: noon8(W1) } });
    const o3 = await mkOrder(tA, '720.00'); stub.fail.add(o3.id);
    await prisma.depositOrder.update({ where: { id: o3.id }, data: { status: 'FAILED', updatedAt: noon8(W1) } });
    // W2(D05):o4 对方手续费比我方多 1 分 → amount_diff(给 ⑤ 深链用)
    const o4 = await mkOrder(tA, '720.00'); await creditViaCallback(tA, o4, noon8(W2), '720.00', '4.50'); stubSet(o4.id, { fee: '4.51' });
    // W3(D21):o5 实扣 5.00、合同价 4.50 → fee_diff;o6 走 wechat(没配合同价)→ 核不了
    const o5 = await mkOrder(tA, '720.00'); await creditViaCallback(tA, o5, noon8(W3), '720.00', '5.00');
    const o6 = await mkOrder(tA, '720.00', 'wechat'); await creditViaCallback(tA, o6, noon8(W3), '720.00', '4.50');
    // W4(D05 熔断):101 张我方过期、对方(存证)成功 → 候选 101 张 > 门槛 100
    for (let i = 0; i <= CIRCUIT_BREAKER_THRESHOLD; i++) {
      const o = await prisma.depositOrder.create({
        data: { tenantId: tA.id, userId: bulkUser, method: 'FIAT', channel: CH, status: 'EXPIRED', requestedCurrency: 'CNY', requestedAmount: '100.00', expiresAt: noon8(W4) },
      });
      // 「本 trigger 已查过」的存证用证据层自己的写入函数落(与 D05 E2E ⑩ 同一做法),免得 101 次 × 2 秒。
      await recordObservation({
        tenantId: tA.id, dimension: fiatObservationDimension(CH), windowDate: W4, sourceKind: 'THIRD_PARTY',
        factKey: fiatObservationFactKey(o.id, 'RECHECK_T1'),
        raw: { code: 200, message: 'OK', data: { order_no: o.id, no: `N${W4}-${i}`, status: 'succeeded', actual_amount: '100.00', fee: '1.00' } },
      });
    }
    // D06:D1 当天 12:00 入账 100.00(手续费 1.00)→ 我方应得 99.00;对方余额 1000.00 → 1090.00 → 1090.00
    const o7 = await mkOrder(tA, '100.00'); await creditViaCallback(tA, o7, at8(D1, '12:00'), '100.00', '1.00');

    const moneyBefore = await moneySnapshot(tA.id);

    // ══ 真实核对轮次 ═════════════════════════════════════════════════════════════════════
    console.log('真实核对轮次:D05 / D21 同一轮 · D06 定时入口注入时刻');
    const rW1a = await runD05ForTenantChannel(tA, CH, W1, 'RECHECK_T1', { opsAlertFn });
    // 查单失败的单算「查过了、核不了」(实核计入,下一轮重查),不算「没轮到」—— 覆盖率仍是 4/4。
    check('①前置 W1 第一轮(生产代码的返回):一致 2 · 不一致 1 · 核不了 1 · 应核 4 · 实核 4',
      rW1a.tally.consistentCount === 2 && rW1a.tally.mismatchCount === 1 && rW1a.tally.unresolvableCount === 1 && rW1a.tally.pendingCount === 0
      && rW1a.tally.expectedCount === 4 && rW1a.tally.scannedCount === 4, j(rW1a.tally));
    const rW2 = await runD05ForTenantChannel(tA, CH, W2, 'RECHECK_T1', { opsAlertFn });
    check('①前置 W2:o4 手续费差 1 分 → 新建 1 张', rW2.builtExceptions === 1, j(rW2.tally));
    const rW3 = await runD05ForTenantChannel(tA, CH, W3, 'RECHECK_T1', { opsAlertFn });
    check('①前置 W3 的 D21 段:不一致 1(fee_diff)· 核不了 1(无合同价)· 应核 2', rW3.d21.tally.mismatchCount === 1 && rW3.d21.tally.unresolvableCount === 1 && rW3.d21.tally.expectedCount === 2 && rW3.d21.builtExceptions === 1, j(rW3.d21));
    const rW4 = await runD05ForTenantChannel(tA, CH, W4, 'RECHECK_T1', { opsAlertFn });
    check('①前置 W4:熔断(0 建单、告警 1 次)', rW4.status === 'circuit_broken' && rW4.builtExceptions === 0 && opsAlerts.length === 1, `${rW4.status} · ${opsAlerts.length}`);

    stub.balances.set(midOf.get(tA.id)!, '1000.00');
    await runFiatBalanceReconSweep(at8(D1, '00:31'), { onlyTenantIds: [tA.id] });
    stub.balances.set(midOf.get(tA.id)!, '1090.00');
    await runFiatBalanceReconSweep(at8(D2, '00:31'), { onlyTenantIds: [tA.id] });
    await runFiatBalanceReconSweep(at8(D3, '00:31'), { onlyTenantIds: [tA.id] });
    const exDown = await prisma.reconException.findUnique({ where: { tenantId_dedupeKey: { tenantId: tA.id, dedupeKey: d06DedupeKey('balance_down', CH, D1) } } });
    check('①前置 D06:D1 先「待下一窗口」,D2 快照出来合并后仍超 → 1 张 balance_down(差额 +9.00)', exDown?.diffMinor === 900n, j(exDown?.diffMinor));

    // ══ ① 测量工具:接口的每个数 = 读库 = 夹具设计 ════════════════════════════════════════
    console.log('① D05 接口 vs 库(W1 第一轮之后)');
    const v1 = viewOf(await runs(withPerm.token, { dimension: 'D05', channel: CH, from: W1, to: W4 }));
    const a1 = v1.rows.find((r) => r.windowDate === W1 && r.trigger === 'RECHECK_T1');
    const d1 = await dbLatest('D05:sgpay', W1, 'RECHECK_T1');
    check('①a W1·T+1 一行,每个数与库里最新一行逐一相等(id / 四个数 / 应核 / 实核 / 数据源 / 原因 / 时刻)', sameRow(a1, d1), `${j(a1)} vs ${j(d1)}`);
    check('①b 与夹具设计相等:一致 2 · 不一致 1 · 核不了 1 · 待判 0 · 覆盖 100%(4/4)· 第三方 · 原因写明查单失败',
      a1?.consistentCount === 2 && a1.mismatchCount === 1 && a1.unresolvableCount === 1 && a1.pendingCount === 0
      && a1.coveragePercent === 100 && a1.sourceKind === 'THIRD_PARTY' && /查单请求失败/.test(a1.unresolvableReason ?? ''), j(a1));
    check('①c 标签态 = 不一致(不是一致 —— 非一致不许绿)', a1?.state === 'mismatch' && a1.circuitOpen === false, j(a1?.state));
    const dbEx1 = await dbOpenEx(['D05', 'D20'], W1);
    check('①d W1 未关闭差错单 = 库里分组计数(D05 · ours_missing 1)', j(a1?.openExceptions) === j(dbEx1) && dbEx1.length === 1 && dbEx1[0].kind === 'ours_missing' && dbEx1[0].count === 1, `${j(a1?.openExceptions)} vs ${j(dbEx1)}`);
    const a4 = v1.rows.find((r) => r.windowDate === W4 && r.trigger === 'RECHECK_T1');
    const cb4 = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tA.id, dimension: 'D05:sgpay', windowDate: W4, trigger: 'RECHECK_T1' }, orderBy: { createdAt: 'desc' } });
    check('①e W4 熔断:接口 circuitOpen = 库里熔断记录 OPEN,标签态 = 已熔断,四个数与库相等', cb4?.status === 'OPEN' && a4?.circuitOpen === true && a4.state === 'circuit_open' && sameRow(a4, await dbLatest('D05:sgpay', W4, 'RECHECK_T1')), `${cb4?.status} · ${j(a4)}`);
    const a2 = v1.rows.find((r) => r.windowDate === W2);
    check('①f W2 未关闭差错单 = 库(D05 · amount_diff 1)', j(a2?.openExceptions) === j(await dbOpenEx(['D05', 'D20'], W2)) && a2?.openExceptions[0]?.kind === 'amount_diff', j(a2?.openExceptions));
    const dbRunsInRange = await prisma.reconRun.count({ where: { tenantId: tA.id, dimension: 'D05:sgpay', windowDate: { gte: W1, lte: W4 } } });
    check('①g 接口行数 = 库里 (窗口, 轮次) 的格数(此时每格一行)', v1.rows.length === dbRunsInRange && v1.rows.length === 4, `${v1.rows.length} vs ${dbRunsInRange}`);
    check('①h 行顺序:窗口日降序', j(v1.rows.map((r) => r.windowDate)) === j([W4, W3, W2, W1]), j(v1.rows.map((r) => r.windowDate)));

    console.log('① D21 接口 vs 库');
    const v21 = viewOf(await runs(withPerm.token, { dimension: 'D21', channel: CH, from: W1, to: W4 }));
    const a21 = v21.rows.find((r) => r.windowDate === W3);
    check('①i D21 W3 一行与库里 D21:sgpay 最新一行逐一相等', sameRow(a21, await dbLatest('D21:sgpay', W3, 'RECHECK_T1')), j(a21));
    check('①j D21 W3 = 夹具设计:一致 0 · 不一致 1 · 核不了 1 · 标签 不一致', a21?.consistentCount === 0 && a21.mismatchCount === 1 && a21.unresolvableCount === 1 && a21.state === 'mismatch', j(a21));
    const dbEx21 = await dbOpenEx(['D21'], W3);
    check('①k D21 W3 未关闭差错单 = 库(D21 · fee_diff 1)', j(a21?.openExceptions) === j(dbEx21) && dbEx21[0]?.kind === 'fee_diff' && dbEx21[0].count === 1, `${j(a21?.openExceptions)} vs ${j(dbEx21)}`);
    const d21Runs = await prisma.reconRun.findMany({ where: { tenantId: tA.id, dimension: 'D21:sgpay', windowDate: { gte: W1, lte: W4 } }, select: { windowDate: true } });
    check('①l D21 行 = 库里 D21 的格(不混进 D05 的行)', v21.rows.length === new Set(d21Runs.map((r) => r.windowDate)).size && v21.rows.every((r) => d21Runs.some((x) => x.windowDate === r.windowDate)), `${v21.rows.length} vs ${d21Runs.length}`);

    console.log('① D06 接口 vs 库');
    const v6 = viewOf(await runs(withPerm.token, { dimension: 'D06', channel: CH, from: D1, to: D3 }));
    const a6 = v6.rows.find((r) => r.windowDate === D1);
    const d6 = await dbLatest('D06:sgpay', D1, 'SCHEDULED');
    check('①m D06 D1 一行与库里最新一行逐一相等', sameRow(a6, d6), `${j(a6)} vs ${j(d6)}`);
    check('①n D06 D1 = 超容差(不一致 1)', a6?.mismatchCount === 1 && a6.state === 'mismatch', j(a6));
    const snaps = await prisma.channelBalanceSnapshot.findMany({ where: { tenantId: tA.id, channel: CH }, orderBy: { takenAt: 'asc' } });
    const s1 = snaps.find((s) => s.snapshotDate === D1); const s2 = snaps.find((s) => s.snapshotDate === D2);
    check('①o 两端快照(日期 · 时刻 · 余额)= 库里那两张', !!s1 && !!s2 && a6?.balance?.prev?.snapshotDate === D1 && a6.balance.next?.snapshotDate === D2
      && a6.balance.prev.balanceMinor === s1.balanceMinor.toString() && a6.balance.next.balanceMinor === s2.balanceMinor.toString()
      && new Date(a6.balance.prev.takenAt).getTime() === s1.takenAt.getTime() && new Date(a6.balance.next.takenAt).getTime() === s2.takenAt.getTime(), j(a6?.balance));
    const exOurs = (exDown?.oursSnapshot ?? {}) as Record<string, unknown>;
    const exTheirs = (exDown?.theirsSnapshot ?? {}) as Record<string, unknown>;
    check('①p 我方应得 / 对方变化 / 差额 / 容差 = 建单时落进差错单的数(净 9900 · 变化 9000 · 差 900 · 容差 1)',
      a6?.balance?.ours?.netMinor === String(exOurs.netCreditedMinor) && a6.balance.ours.netMinor === '9900' && a6.balance.ours.count === 1
      && a6.balance.theirsDeltaMinor === String(exTheirs.balanceDeltaMinor) && a6.balance.theirsDeltaMinor === '9000'
      && a6.balance.diffMinor === exDown?.diffMinor?.toString() && a6.balance.toleranceMinor === String(exTheirs.toleranceMinor), j(a6?.balance));
    check('①q D06 D1 未关闭差错单 = 库(D06 · balance_down 1)', j(a6?.openExceptions) === j(await dbOpenEx(['D06'], D1)) && a6?.openExceptions[0]?.kind === 'balance_down', j(a6?.openExceptions));
    const a6b = v6.rows.find((r) => r.windowDate === D2);
    check('①r D06 D2 一致(与库相等,标签 一致)', sameRow(a6b, await dbLatest('D06:sgpay', D2, 'SCHEDULED')) && a6b?.state === 'consistent' && a6b.consistentCount === 1, j(a6b));

    // ══ ② 同一窗口同一轮次两遍 → 只返回最新 ════════════════════════════════════════════════
    console.log('② 同一窗口同一轮次再跑一遍(结论变了)→ 接口只给最新那一条');
    stub.fail.delete(o3.id); stubSet(o3.id, { status: 'failed' });
    const rW1b = await runD05ForTenantChannel(tA, CH, W1, 'RECHECK_T1', { opsAlertFn });
    check('②前置 第二遍(生产代码):一致 3 · 不一致 1 · 核不了 0', rW1b.tally.consistentCount === 3 && rW1b.tally.mismatchCount === 1 && rW1b.tally.unresolvableCount === 0, j(rW1b.tally));
    await runD05ForTenantChannel(tA, CH, W1, 'RECHECK_T7', { opsAlertFn });
    const cellRows = await prisma.reconRun.count({ where: { tenantId: tA.id, dimension: 'D05:sgpay', windowDate: W1, trigger: 'RECHECK_T1' } });
    check('②前置 库里 (W1, T+1) 有 2 行', cellRows === 2, String(cellRows));
    const v2 = viewOf(await runs(withPerm.token, { dimension: 'D05', channel: CH, from: W1, to: W1 }));
    const t1Rows = v2.rows.filter((r) => r.trigger === 'RECHECK_T1');
    const d1b = await dbLatest('D05:sgpay', W1, 'RECHECK_T1');
    check('②a (W1, T+1) 接口只返回 1 行(不重复计)', t1Rows.length === 1, String(t1Rows.length));
    check('②b 这一行 = 第二遍(库里最新):一致 3 · 核不了 0 · 覆盖 100%,跑过 2 轮', sameRow(t1Rows[0], d1b) && t1Rows[0].consistentCount === 3 && t1Rows[0].unresolvableCount === 0 && t1Rows[0].coveragePercent === 100 && t1Rows[0].runsInCell === 2, j(t1Rows[0]));
    check('②c T+7 另起一行(同一窗口两个轮次两行)', v2.rows.length === 2 && v2.rows.map((r) => r.trigger).join(',') === 'RECHECK_T1,RECHECK_T7', j(v2.rows.map((r) => r.trigger)));
    const v6b = viewOf(await runs(withPerm.token, { dimension: 'D06', channel: CH, from: D1, to: D1 }));
    const d6Count = await prisma.reconRun.count({ where: { tenantId: tA.id, dimension: 'D06:sgpay', windowDate: D1 } });
    check('②d D06 D1 库里 2 行(先待下一窗口、后超容差)→ 接口 1 行且是后一行', d6Count === 2 && v6b.rows.length === 1 && v6b.rows[0].mismatchCount === 1 && v6b.rows[0].pendingCount === 0 && v6b.rows[0].runsInCell === 2, `${d6Count} · ${j(v6b.rows)}`);

    // ══ ③ 权限 / 隔离 / 参数 ══════════════════════════════════════════════════════════════
    console.log('③ 权限、租户隔离、参数白名单');
    const q05 = { dimension: 'D05', channel: CH, from: W1, to: W4 };
    const unauth = await runs(undefined, q05);
    check('③a 未登录 → 401', unauth.status === 401, String(unauth.status));
    const forb = await runs(noPerm.token, q05);
    check('③b 无 recon.manage → 403', forb.status === 403, `${forb.status} ${forb.text.slice(0, 120)}`);
    const aInDb = await prisma.reconRun.count({ where: { tenantId: tA.id, dimension: { in: ['D05:sgpay', 'D21:sgpay', 'D06:sgpay'] } } });
    check('③c 前置:A 在库里确有结论行', aInDb > 0, String(aInDb));
    for (const [dim, from, to] of [['D05', W1, W4], ['D21', W1, W4], ['D06', D1, D3]] as const) {
      const rb = await runs(opB.token, { dimension: dim, channel: CH, from, to });
      const vb = viewOf(rb);
      check(`③d 租户 B 读同一区间 ${dim} → 200 且 0 行(只得到自己的)`, rb.status === 200 && vb.rows.length === 0 && !rb.text.includes(tA.id), `${rb.status} · ${vb.rows.length}`);
    }
    const bad1 = await runs(withPerm.token, { dimension: 'D01:TRON', channel: CH });
    check('③e dimension=D01:TRON → 400', bad1.status === 400, `${bad1.status} ${bad1.text.slice(0, 120)}`);
    const bad2 = await runs(withPerm.token, { dimension: 'D01', channel: CH });
    check('③f dimension=D01(不在三个前缀里)→ 400', bad2.status === 400, String(bad2.status));
    const bad3 = await runs(withPerm.token, { dimension: 'D05', channel: 'no-such-channel' });
    check('③g 未接入对账的通道 → 400', bad3.status === 400, String(bad3.status));
    const bad4 = await runs(withPerm.token, { dimension: 'D05', channel: CH, from: '2026-05-31', to: '2026-08-01' });
    check('③h 跨度 63 天(05-31 ~ 08-01)→ 400', bad4.status === 400, `${bad4.status} ${bad4.text.slice(0, 120)}`);
    const ok62 = await runs(withPerm.token, { dimension: 'D05', channel: CH, from: '2026-06-01', to: '2026-08-01' });
    check('③i 恰好 62 天(06-01 ~ 08-01)→ 200', ok62.status === 200, String(ok62.status));
    const bad5 = await runs(withPerm.token, { dimension: 'D05', channel: CH, from: W1 });
    check('③j 只给开始日期 → 400', bad5.status === 400, String(bad5.status));
    const dflt = await runs(withPerm.token, { dimension: 'D05', channel: CH });
    const dv = viewOf(dflt);
    check('③k 不给日期 → 200,默认 30 个窗口日', dflt.status === 200 && (Date.parse(dv.to) - Date.parse(dv.from)) / 86_400_000 === 29, `${dv.from}~${dv.to}`);

    // ══ ④ 没配合同价的子通道 ════════════════════════════════════════════════════════════
    console.log('④ 在用但没配合同价的子通道');
    const m0 = viewOf(await runs(withPerm.token, { dimension: 'D21', channel: CH, from: W1, to: W4 })).missingContractFee;
    check('④a 列表 = [wechat](alipay 已配、card 关着不算在用)', m0?.applicable === true && j(m0.subChannels.map((c) => c.code)) === j(['wechat']), j(m0));
    await updateTenantConfig(tA.id, (cfg) => {
      const fp = cfg.fiatPay as Record<string, Record<string, unknown>>;
      fp.sgpay = { ...fp.sgpay, contractFees: { alipay: { rateBps: 50, fixedMinor: '90' }, wechat: { rateBps: 60, fixedMinor: '0' } } };
    });
    const m1 = viewOf(await runs(withPerm.token, { dimension: 'D21', channel: CH, from: W1, to: W4 })).missingContractFee;
    check('④b 给 wechat 配上合同价后列表为空', m1?.applicable === true && m1.subChannels.length === 0, j(m1));
    const m2 = viewOf(await runs(withPerm.token, { dimension: 'D05', channel: CH, from: W1, to: W4 })).missingContractFee;
    check('④c 只有费率页签带这份提醒(D05 不带)', m2 === undefined, j(m2));

    // ══ ⑤ 差错台深链 ════════════════════════════════════════════════════════════════════
    console.log('⑤ 差错台深链');
    const listTotal = async (f: Record<string, string>) => {
      const r = await call(`/api/admin/reconciliation/exceptions?${new URLSearchParams({ view: 'all', pageSize: '100', ...f }).toString()}`, withPerm.token);
      return { status: r.status, total: Number((r.json?.data as { total?: number } | undefined)?.total ?? -1) };
    };
    const hrefA = exceptionsDeepLinkHref({ dimension: 'D05', kind: 'amount_diff' });
    const parsedA = exceptionsDeepLinkFilters(Object.fromEntries(new URL(hrefA, BASE).searchParams));
    check('⑤a 深链地址按差错台的解析函数读回 = { 维度 D05, 细类 amount_diff }', j(parsedA) === j({ dimension: 'D05', kind: 'amount_diff' }), `${hrefA} → ${j(parsedA)}`);
    const pageA = await call(hrefA, withPerm.token);
    const flat = pageA.text.replace(/\\/g, '');
    check('⑤b 打开深链页面 200,页面把这两格作为初始筛选交给差错台', pageA.status === 200 && flat.includes('"initialFilters":{"dimension":"D05","kind":"amount_diff"}'), `${pageA.status} · ${(flat.match(/"initialFilters":[^}]*\}?/) ?? ['(没找到)'])[0]}`);
    const fA = await listTotal({ ...(parsedA ?? {}) } as Record<string, string>);
    const dbA = await prisma.reconException.count({ where: { tenantId: tA.id, dimension: 'D05', kind: 'amount_diff' } });
    const all = await listTotal({});
    check('⑤c 按初始筛选取列表:条数 = 读库(D05 · amount_diff)且 ≠ 不筛的条数', fA.status === 200 && fA.total === dbA && dbA === 1 && all.total > fA.total, `筛 ${fA.total} · 库 ${dbA} · 全部 ${all.total}`);
    const hrefB = exceptionsDeepLinkHref({ dimension: 'D06', kind: 'balance_down', window: D1 });
    const parsedB = exceptionsDeepLinkFilters(Object.fromEntries(new URL(hrefB, BASE).searchParams));
    const fB = await listTotal({ ...(parsedB ?? {}) } as Record<string, string>);
    const dbB = await prisma.reconException.count({ where: { tenantId: tA.id, dimension: 'D06', kind: 'balance_down', windowDay: D1 } });
    check('⑤d 带窗口日的深链(D06 · balance_down · D1)→ 条数 = 读库', j(parsedB) === j({ dimension: 'D06', kind: 'balance_down', windowDay: D1 }) && fB.total === dbB && dbB === 1, `${j(parsedB)} · 筛 ${fB.total} · 库 ${dbB}`);
    const fW = await listTotal({ windowDay: W1 });
    const dbW = await prisma.reconException.count({ where: { tenantId: tA.id, windowDay: W1 } });
    check('⑤e 只按窗口日筛 → 条数 = 读库', fW.total === dbW && dbW > 0, `筛 ${fW.total} · 库 ${dbW}`);
    const badW = await listTotal({ windowDay: 'not-a-day' });
    check('⑤f 窗口日格式不对 → 400', badW.status === 400, String(badW.status));
    const pageNone = await call('/admin/reconciliation/exceptions', withPerm.token);
    check('⑤g 不带参数打开差错台:没有初始筛选(原来的默认视图)', pageNone.status === 200 && pageNone.text.replace(/\\/g, '').includes('"initialFilters":null'), String(pageNone.status));

    console.log('页面:三个页签入口');
    for (const tab of ['recheck', 'balance', 'fee']) {
      const p = await call(`/admin/reconciliation/fiat?tab=${tab}`, withPerm.token);
      check(`页面 ?tab=${tab} → 200 且带「逐笔复核 / 余额粗核 / 费率核对」三个页签`, p.status === 200 && ['逐笔复核', '余额粗核', '费率核对'].every((w) => p.text.includes(w)), String(p.status));
    }

    // ══ ⑥ 不动钱 ════════════════════════════════════════════════════════════════════════
    console.log('⑥ 不动钱');
    const moneyAfter = await moneySnapshot(tA.id);
    check('⑥ 分录数 · 账户余额 · 订单状态 / 已入账 / 入账时刻 / 核对状态,核对轮次与全部读取前后逐字段一致', moneyAfter === moneyBefore);

    // ══ 收尾:删夹具并回查为 0 ═══════════════════════════════════════════════════════════
    console.log('收尾:删除夹具数据并回查残留');
    await purgeTenants(allTenantIds);
    const rest = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
    const tenantsLeft = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
    check('收尾 按删除计划逐表回查(全部带 tenantId 的表 + 松引用孤儿)为 0,租户行为 0', rest.length === 0 && tenantsLeft === 0, j({ rest, tenantsLeft }));
  } finally {
    server.close();
  }

  console.log(failed ? `\n❌ 有断言失败(通过 ${passed})` : `\n✅ 全部断言通过(${passed} 条)`);
  process.exitCode = failed;
}

runE2E(main, 'T11b 法币对账三个页签 E2E');
