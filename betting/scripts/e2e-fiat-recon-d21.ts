// 法币通道费率核对(D21)+ 合同费率配置 · E2E(betting_test 专用)。T10d,战役「对账优化」(台账 D-538)。
// 运行:先起一个指向 betting_test 的实例(`PLATFORM_ADMIN_HOST=` 置空),再
//   BASE_URL=http://localhost:3241 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-fiat-recon-d21.ts
// 服务层那一半(判定、建单、熔断)在本进程直调;配置 / 审批 / 权限那一半走真实路由(HTTP)。
//
// ── SGPay 用本地桩,不调真实 SGPay ────────────────────────────────────────────────
// 桩按请求里的 order_no 返回那一张单(实付 / 手续费 / 状态),单号不在桩里 = 10117 查无此单(与 D05 E2E 同一个桩形)。
// 判定结论一律读生产代码写进库的结果(`ReconRun` / `ReconException` / `ReconCircuitBreak` / 配置行 / 审批单 / 审计行)。
//
// ── 它证明什么(任务卡 §2 第6条 ①–⑫ + 自查补充 ⑬)──────────────────────────────────
// ① 测量工具:合同 1.00% + 0.50 元,实付 100.00 → 合同费 1.50;实扣 1.50 一致 · 1.51 一致(容差 1 分)· 1.52 恰好 1 张 fee_diff;
// ② 取整:33.33 × 1% = 0.3333 → 0.33;100.50 × 1% = 1.005 → 1.01(四舍五入,半分进位);边界各一张一致 / 一张不符;
// ③ 下单后改费率(经审批生效)→ 老单仍按下单时的快照算、不误报;改后新下的单按新价;
// ④ 无快照(没配费率的子通道 / 上线前的老单)→ 核不了、不建单;
// ⑤ 对方查单拿不到手续费 → 用我方入账时记的;两边都没有(运营「确认到账」)→ 核不了;
// ⑥ 同一单本轮 D05 已判手续费不一致 → D21 跳过,只有一张单;
// ⑦ 实付不一致(D05 提前返回)的单 → D21 仍按自己的逻辑判(两张单:D05 实付 + D21 费率);
// ⑧ 改合同费率 → 进审批、不直接生效;批准后生效;同一次保存里的限额立即生效;只改限额 / 开关 → 不进审批;删掉子通道 → 它的费率一并删、同样进审批;
// ⑨ 权限:未登录 401 · 无 settings.manage 403 · 租户 B 的会话改不了租户 A;
// ⑩ 熔断:101 张候选 → D21 熔断、零建单、一条记录、告警一次;100 张 → 不熔断;放行后照常建单;
// ⑪ 跨租户:租户 B 的配置与订单不进租户 A 的判定;
// ⑫ 不动钱:每一轮复核前后本租户分录条数、账户余额合计、订单状态逐一不变;
// ⑬ 并发 / 重试:同一窗口两轮并发 + 再跑一轮 → 同一张单的 fee_diff 仍只有一张。
//
// 全程自建租户(trackTenant),不碰共享夹具租户;跑完显式回查零残留。

import http from 'node:http';
import crypto from 'node:crypto';
import type { Tenant, DepositOrder, Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { encryptSecret } from '../src/lib/secretBox';
import { sgpaySign } from '../src/lib/sgpaySign';
import { createSgpayOrder } from '../src/lib/deposits';
import { submitManualDeposit } from '../src/lib/manualDeposit';
import { runD05ForTenantChannel, type FiatReconRunResult } from '../src/lib/fiatRecon';
import { fiatObservationDimension, fiatObservationFactKey, d05RecheckDedupeKey } from '../src/lib/fiatReconSpec';
import { d21DedupeKey } from '../src/lib/fiatFeeSpec';
import { CIRCUIT_BREAKER_THRESHOLD } from '../src/lib/cryptoReconSpec';
import { recordObservation } from '../src/lib/reconEvidence';
import { decideCircuitBreak } from '../src/lib/reconCircuitBreakActions';
import { updateTenantConfig } from '../src/lib/tenant';
import { APPROVAL_ACTION_KEYS } from '../src/lib/approvalSpec';
import { POST as paymentsPost } from '../src/app/api/integrations/payments/[channel]/route';
import { runE2E, trackTenant, purgeTenants, countTenantRows } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3241';
const COOKIE = 'bs_admin_session';

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passed++; else failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}
/** 键序无关的比较串:jsonb 落库会按自己的规则重排对象键(短键在前),按键排序后再比。 */
function jk(x: unknown): string {
  const norm = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]))
    : v);
  return j(norm(x));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

const API_KEY = 'e2e-t10d-api-key-0001';
const SIGN_KEY = 'e2e-t10d-sign-key-0002';
const CH = 'sgpay';

// ── 桩:按 order_no 返回那一张单 ─────────────────────────────────────────────────
interface StubOrder { status: 'inprogress' | 'succeeded' | 'failed'; actual: string; fee: string; no: string; amount: string }
const stub = {
  orders: new Map<string, StubOrder>(),
  log: [] as { orderNo: string; mid: string }[],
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
          stub.log.push({ orderNo, mid });
          const o = stub.orders.get(orderNo);
          if (!o) return send({ code: 10117, message: '订单不存在' }); // 不认识的单号 = 查无此单
          return send({
            code: 200, message: 'OK',
            data: { mid, no: o.no, order_no: orderNo, amount: o.amount, actual_amount: o.actual, fee: o.fee, status: o.status, sign: 'stub-sign-derived' },
          });
        }
        send({ code: -9999, message: 'unknown path' });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` }));
  });
}

/** UTC+8 该日中午(窗口内的确定时刻)。 */
const at = (day: string) => new Date(`${day}T04:00:00Z`);

interface Resp { status: number; body: Record<string, unknown> }
interface FiatView {
  enabled: boolean; apiBase: string; mid: string; rateCny: string; callbackIps: string[];
  channels: { code: string; name: string; enabled: boolean; minCny: string; maxCny: string }[];
  contractFees: Record<string, { ratePct: string; fixedCny: string }>;
}
interface PendingView { id: string; requiredCount: number; items: { path: string; label: string; from: string; to: string }[] }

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
  const sgCfg = (mid: string, contractFees: Record<string, { rateBps: number; fixedMinor: string }>) => ({
    sgpay: {
      enabled: true, apiBase: base, mid, apiKey: encryptSecret(API_KEY), signKey: encryptSecret(SIGN_KEY),
      rates: { CNY: '7.20' }, ratesUpdatedAt: new Date().toISOString(), callbackIps: [], channels, contractFees,
    },
  });
  const mkTenant = async (tag: string, mid: string, fees: Record<string, { rateBps: number; fixedMinor: string }>) => {
    const t = await prisma.tenant.create({
      data: { slug: `e2e-t10d-${tag}-${stamp}`, name: `T10d D21 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 480, fiatPay: sgCfg(mid, fees) } },
    });
    trackTenant(t.id);
    return t;
  };
  const MID_A = `t10dA${stamp}`; const MID_B = `t10dB${stamp}`; const MID_D = `t10dD${stamp}`;
  // A:alipay 1.00% + 0.50 元 · card 0.60% · wechat 不配(④ 无快照)
  const tenantA = await mkTenant('a', MID_A, { alipay: { rateBps: 100, fixedMinor: '50' }, card: { rateBps: 60, fixedMinor: '0' } });
  // B:alipay 5.00%(⑪ —— A 若误读了 B 的配置,A 的 1.50 会被判不符)
  const tenantB = await mkTenant('b', MID_B, { alipay: { rateBps: 500, fixedMinor: '0' } });
  const tenantD = await mkTenant('d', MID_D, { alipay: { rateBps: 100, fixedMinor: '50' } });
  const allTenantIds = [tenantA.id, tenantB.id, tenantD.id];
  const midOf: Record<string, string> = { [tenantA.id]: MID_A, [tenantB.id]: MID_B, [tenantD.id]: MID_D };

  // 后台操作员与会话(程序化签发:按 adminSession.ts 的口径插一行 OperatorSession,token 存 sha256)。
  const seedOp = async (tenantId: string, perms: string[], tag: string) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `t10d-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId, email: `t10d-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T10d ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  };
  const saverA = await seedOp(tenantA.id, ['settings.manage'], 'saveA');
  const approverA = await seedOp(tenantA.id, ['approvals.review'], 'apprA');
  const saverB = await seedOp(tenantB.id, ['settings.manage'], 'saveB');
  const opD = await prisma.operator.create({ data: { tenantId: tenantD.id, email: `t10d-opD-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' } });
  const actorA = { tenantId: tenantA.id, operatorId: saverA.op.id, actorLabel: 't10d-saverA' };

  const call = async (token: string | null, path: string, body?: unknown, method = 'PUT'): Promise<Resp> => {
    const r = await fetch(`${BASE}${path}`, {
      method, headers: { 'content-type': 'application/json', ...(token ? { cookie: `${COOKIE}=${token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  };
  const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;
  const errOf = (r: Resp) => String(r.body.error ?? '');

  // 每用户每日建单 / 在途单有上限 —— 轮流用几名玩家。
  const users = new Map<string, string[]>();
  const userIdx = new Map<string, number>();
  for (const t of [tenantA, tenantB]) {
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push((await prisma.user.create({ data: { tenantId: t.id, username: `t10d-${i}-${t.id.slice(-6)}`, passwordHash: 'x'.repeat(60) } })).id);
    users.set(t.id, ids); userIdx.set(t.id, 0);
  }
  const nextUser = (tenantId: string) => {
    const ids = users.get(tenantId)!; const i = userIdx.get(tenantId)!;
    userIdx.set(tenantId, i + 1);
    return ids[i % ids.length];
  };

  /** 真实建单入口(桩登记该单为处理中;合同价快照由建单入口按当时配置写进元数据)。 */
  async function mkOrder(t: Tenant, amount: string, gateway = 'alipay'): Promise<DepositOrder> {
    const r = await createSgpayOrder({ tenantId: t.id, userId: nextUser(t.id), gateway, amountCny: amount, ip: '1.2.3.4', host: 'e2e.local' });
    return r.order;
  }
  function stubSet(orderId: string, p: Partial<StubOrder>) {
    const cur = stub.orders.get(orderId) ?? { status: 'inprogress', actual: '', fee: '', no: `SG${orderId.slice(-10)}`, amount: '' };
    stub.orders.set(orderId, { ...cur, ...p });
  }
  /** 真实回调入账(SGPay 验签回调路径):我方记下的实付 / 手续费就是回调里的这两个数;桩同步成「成功」。 */
  async function creditViaCallback(t: Tenant, order: DepositOrder, actual: string, fee: string) {
    stubSet(order.id, { status: 'succeeded', actual, fee, amount: order.requestedAmount });
    const no = stub.orders.get(order.id)!.no;
    const data: Record<string, unknown> = {
      mid: midOf[t.id], no, order_no: order.id, amount: order.requestedAmount, actual_amount: actual, fee,
      created_time: 1745122142, deposit_time: 1745122200, notify_time: 1745122206, status: 'succeeded', payer_name: '张友', orig_amount: order.requestedAmount,
    };
    const req = new Request('http://e2e.local/api/integrations/payments/sgpay', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 200, message: 'OK', data: { ...data, sign: sgpaySign(data, SIGN_KEY) } }),
    });
    const res = await paymentsPost(req, { params: { channel: 'sgpay' } });
    if (res.status !== 200) throw new Error(`回调入账失败 ${res.status}`);
  }
  async function creditedAt(orderId: string, day: string) {
    await prisma.depositOrder.update({ where: { id: orderId }, data: { creditedAt: at(day) } });
  }
  /** 建单 + 回调入账 + 把入账时刻挪进窗口:一张「我方与对方都记着实付 / 手续费」的已入账单。 */
  async function paidOrder(t: Tenant, day: string, amount: string, fee: string, gateway = 'alipay') {
    const o = await mkOrder(t, amount, gateway);
    await creditViaCallback(t, o, amount, fee);
    await creditedAt(o.id, day);
    return o;
  }
  const excOf = (tenantId: string, dedupeKey: string) => prisma.reconException.findUnique({ where: { tenantId_dedupeKey: { tenantId, dedupeKey } } });
  const d21Count = (tenantId: string, windowDay?: string) => prisma.reconException.count({ where: { tenantId, dimension: 'D21', ...(windowDay ? { windowDay } : {}) } });
  const d21Run = (tenantId: string, windowDate: string, trigger = 'RECHECK_T1' as const) => prisma.reconRun.findFirst({
    where: { tenantId, dimension: 'D21:sgpay', windowDate, trigger }, orderBy: { finishedAt: 'desc' },
  });
  const cfgOf = async (tenantId: string) => ((await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).config ?? {}) as Record<string, unknown>;
  const sgOf = async (tenantId: string) => (((await cfgOf(tenantId)).fiatPay as Record<string, unknown>).sgpay ?? {}) as Record<string, unknown>;

  // ⑫ 不动钱:每一轮复核都包一层,前后比本租户分录条数、账户余额合计、订单状态。
  async function moneySnapshot(tenantId: string) {
    const [journals, bal, orders] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId } }),
      prisma.account.aggregate({ where: { tenantId }, _sum: { balance: true } }),
      prisma.depositOrder.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, status: true, creditedUsdCents: true, metadata: true } }),
    ]);
    return j({ journals, bal: bal._sum.balance, orders });
  }
  const moneyMoved: string[] = [];
  let roundsWrapped = 0;
  async function runRound(t: Tenant, windowDate: string, trigger: 'RECHECK_T1' | 'RECHECK_T7' | 'MONTH_END' = 'RECHECK_T1',
    opts: Parameters<typeof runD05ForTenantChannel>[4] = {}): Promise<FiatReconRunResult> {
    const before = await moneySnapshot(t.id);
    const r = await runD05ForTenantChannel(t, CH, windowDate, trigger, opts);
    const after = await moneySnapshot(t.id);
    roundsWrapped++;
    if (before !== after) moneyMoved.push(`${t.slug}:${windowDate}:${trigger}`);
    return r;
  }

  try {
    // ══ ① 先证明测量工具是对的 ════════════════════════════════════════════════════
    console.log('① 合同 1.00% + 0.50,实付 100.00 → 合同费 1.50:实扣 1.50 / 1.51 一致,1.52 恰好 1 张 fee_diff');
    const o1a = await paidOrder(tenantA, '2026-07-01', '100.00', '1.50');
    const o1b = await paidOrder(tenantA, '2026-07-02', '100.00', '1.51');
    const o1c = await paidOrder(tenantA, '2026-07-03', '100.00', '1.52');
    const snap1 = ((await prisma.depositOrder.findUniqueOrThrow({ where: { id: o1a.id } })).metadata ?? {}) as Record<string, unknown>;
    check('①前置 建单入口把下单那一刻的合同价快照写进了订单元数据', jk(snap1.contractFee) === jk({ rateBps: 100, fixedMinor: '50' }) && snap1.gateway === 'alipay', j(snap1));
    const r1a = await runRound(tenantA, '2026-07-01');
    const run1a = await d21Run(tenantA.id, '2026-07-01');
    check('①a 实扣 1.50:D21 结论行一致 1 · 不符 0,零建单', run1a?.consistentCount === 1 && run1a?.mismatchCount === 0 && run1a?.expectedCount === 1 && r1a.d21.builtExceptions === 0 && (await d21Count(tenantA.id)) === 0, j(run1a));
    const r1b = await runRound(tenantA, '2026-07-02');
    const run1b = await d21Run(tenantA.id, '2026-07-02');
    check('①b 实扣 1.51:仍一致(容差 1 分)', run1b?.consistentCount === 1 && run1b?.mismatchCount === 0 && r1b.d21.builtExceptions === 0 && (await d21Count(tenantA.id)) === 0, j(run1b));
    const r1c = await runRound(tenantA, '2026-07-03');
    const run1c = await d21Run(tenantA.id, '2026-07-03');
    const ex1c = await excOf(tenantA.id, d21DedupeKey(o1c.id));
    const ex1cT = (ex1c?.theirsSnapshot ?? {}) as Record<string, unknown>;
    const ex1cO = (ex1c?.oursSnapshot ?? {}) as Record<string, unknown>;
    check('①c 实扣 1.52:恰好 1 张 fee_diff(库里 D21 单 1 张,就是这张单)', r1c.d21.builtExceptions === 1 && (await d21Count(tenantA.id)) === 1 && !!ex1c && run1c?.mismatchCount === 1, j({ r: r1c.d21, run1c }));
    check('①d 这张单:D21 / fee_diff / 一般 · 差额 +2 分(实扣 − 合同价)· 合同价 150 · 实扣取自对方查单 · 子通道 alipay',
      ex1c?.dimension === 'D21' && ex1c?.kind === 'fee_diff' && ex1c?.severity === 'NORMAL' && ex1c?.diffMinor === 2n
      && ex1cT.contractFeeMinor === '150' && ex1cO.feeSource === 'theirs' && ex1cO.subChannel === 'alipay' && ex1cO.chargedFeeMinor === '152', j(ex1c));
    check('①e 三轮 D05 都一致(回执两边一样),没有 D05 单', (await prisma.reconException.count({ where: { tenantId: tenantA.id, dimension: 'D05' } })) === 0);

    // ══ ② 取整 ════════════════════════════════════════════════════════════════════
    console.log('② 取整:四舍五入到分(33.33 × 1% = 0.3333 → 0.33;100.50 × 1% = 1.005 → 1.01)');
    const W2 = '2026-07-04';
    const o2a = await paidOrder(tenantA, W2, '33.33', '0.82'); // 合同 0.33 + 0.50 = 0.83 → 差 −1 一致
    const o2b = await paidOrder(tenantA, W2, '100.50', '1.52'); // 合同 1.01 + 0.50 = 1.51 → 差 +1 一致(截断的话 1.50 → 差 2 不符)
    const o2c = await paidOrder(tenantA, W2, '33.33', '1.00'); // 不符,快照里的合同价应是 83
    const o2d = await paidOrder(tenantA, W2, '100.50', '2.00'); // 不符,快照里的合同价应是 151(截断会是 150)
    await runRound(tenantA, W2);
    const run2 = await d21Run(tenantA.id, W2);
    const ex2c = await excOf(tenantA.id, d21DedupeKey(o2c.id));
    const ex2d = await excOf(tenantA.id, d21DedupeKey(o2d.id));
    check('②a 33.33 × 1% 取 0.33:合同价快照 83 分', ((ex2c?.theirsSnapshot ?? {}) as Record<string, unknown>).contractFeeMinor === '83', j(ex2c?.theirsSnapshot));
    check('②b 100.50 × 1% = 1.005 四舍五入到 1.01:合同价快照 151 分(不是截断的 150)', ((ex2d?.theirsSnapshot ?? {}) as Record<string, unknown>).contractFeeMinor === '151', j(ex2d?.theirsSnapshot));
    check('②c 边界两张(差 −1 / 差 +1)一致、不建单;窗口一致 2 · 不符 2',
      !(await excOf(tenantA.id, d21DedupeKey(o2a.id))) && !(await excOf(tenantA.id, d21DedupeKey(o2b.id))) && run2?.consistentCount === 2 && run2?.mismatchCount === 2, j(run2));

    // ══ ④ 无快照 → 核不了 ════════════════════════════════════════════════════════
    console.log('④ 没配费率的子通道 / 合同费率上线前的老单 → 核不了,不建单');
    const W4 = '2026-07-05';
    const o4a = await paidOrder(tenantA, W4, '100.00', '9.99', 'wechat'); // wechat 没配合同费率
    const o4b = await paidOrder(tenantA, W4, '100.00', '9.99');
    // 模拟上线前的老单:元数据里没有合同价快照(夹具,见自查 ③)。
    const m4b = { ...((o4b.metadata ?? {}) as Record<string, unknown>) };
    const m4bNow = ((await prisma.depositOrder.findUniqueOrThrow({ where: { id: o4b.id } })).metadata ?? {}) as Record<string, unknown>;
    delete m4bNow.contractFee;
    await prisma.depositOrder.update({ where: { id: o4b.id }, data: { metadata: m4bNow as Prisma.InputJsonValue } });
    check('④前置 wechat 单下单时就没有快照;老单的快照已拿掉', !('contractFee' in (((await prisma.depositOrder.findUniqueOrThrow({ where: { id: o4a.id } })).metadata ?? {}) as Record<string, unknown>)) && 'contractFee' in m4b);
    await runRound(tenantA, W4);
    const run4 = await d21Run(tenantA.id, W4);
    check('④a 两张都核不了(原因写明无合同价快照),零建单',
      run4?.unresolvableCount === 2 && run4?.mismatchCount === 0 && /无合同价快照/.test(run4?.unresolvableReason ?? '') && (await d21Count(tenantA.id, W4)) === 0, j(run4));

    // ══ ⑤ 实扣手续费的来源 ══════════════════════════════════════════════════════════
    console.log('⑤ 对方查单没给手续费 → 用我方记的;两边都没有(确认到账)→ 核不了');
    const W5 = '2026-07-06';
    const o5a = await paidOrder(tenantA, W5, '100.00', '1.52');
    stubSet(o5a.id, { fee: '' }); // 对方查单不给手续费
    const o5b = await mkOrder(tenantA, '100.00');
    stubSet(o5b.id, { status: 'succeeded', actual: '100.00', fee: '', amount: '100.00' });
    const manualOut = await submitManualDeposit(actorA, { kind: 'confirm', orderId: o5b.id, reason: 'E2E T10d 确认到账路径', receivedAmount: '100.00' });
    await creditedAt(o5b.id, W5);
    check('⑤前置 确认到账直接执行(审批闸此时关着)', manualOut.pending === false, j(manualOut));
    await runRound(tenantA, W5);
    const ex5a = await excOf(tenantA.id, d21DedupeKey(o5a.id));
    const run5 = await d21Run(tenantA.id, W5);
    check('⑤a 对方没给手续费 → 用我方入账时记的 1.52 核,判 fee_diff(来源写明「我方」)',
      ex5a?.kind === 'fee_diff' && ((ex5a.oursSnapshot ?? {}) as Record<string, unknown>).feeSource === 'ours' && ex5a.diffMinor === 2n, j(ex5a));
    check('⑤b 两边都没有手续费(确认到账路径)→ 核不了,不建单',
      !(await excOf(tenantA.id, d21DedupeKey(o5b.id))) && run5?.unresolvableCount === 1 && /都没有手续费/.test(run5?.unresolvableReason ?? ''), j(run5));

    // ══ ⑥ D05 已判手续费不一致 → D21 跳过 ═══════════════════════════════════════════
    console.log('⑥ 同一单本轮 D05 已判手续费不一致 → D21 跳过,只有一张单');
    const W6 = '2026-07-07';
    const o6 = await paidOrder(tenantA, W6, '100.00', '1.50');
    stubSet(o6.id, { fee: '1.60' }); // 回执不一致:我方 1.50、对方 1.60
    const r6 = await runRound(tenantA, W6);
    const ex6All = await prisma.reconException.findMany({ where: { tenantId: tenantA.id, orderId: o6.id } });
    check('⑥a 这张单只有一张单,就是 D05 的手续费不符', ex6All.length === 1 && ex6All[0].dedupeKey === d05RecheckDedupeKey('amount_diff', o6.id) && ((ex6All[0].theirsSnapshot ?? {}) as Record<string, unknown>).field === 'fee', j(ex6All.map((e) => e.dedupeKey)));
    check('⑥b D21 这一轮把它记为「D05 已判,跳过」(不计入应核)', r6.d21.skippedForD05 === 1 && r6.d21.tally.expectedCount === 0, j(r6.d21));

    // ══ ⑦ 实付不一致(D05 提前返回)→ D21 照判 ════════════════════════════════════════
    console.log('⑦ 实付不一致的单:D05 判实付不符并提前返回,D21 仍按自己的逻辑判');
    const W7 = '2026-07-08';
    const o7 = await paidOrder(tenantA, W7, '100.00', '1.50');
    stubSet(o7.id, { actual: '100.50', fee: '3.00' }); // 对方:实付 100.50、扣 3.00(合同价按 100.50 算 1.51)
    await runRound(tenantA, W7);
    const ex7d05 = await excOf(tenantA.id, d05RecheckDedupeKey('amount_diff', o7.id));
    const ex7d21 = await excOf(tenantA.id, d21DedupeKey(o7.id));
    check('⑦a D05 判的是实付不符', ((ex7d05?.theirsSnapshot ?? {}) as Record<string, unknown>).field === 'paid', j(ex7d05?.theirsSnapshot));
    check('⑦b D21 另起一段照判:按对方实付 100.50 算合同价 151,实扣 300 → fee_diff 差 +149',
      ex7d21?.kind === 'fee_diff' && ex7d21.diffMinor === 149n && ((ex7d21.theirsSnapshot ?? {}) as Record<string, unknown>).contractFeeMinor === '151'
      && ((ex7d21.oursSnapshot ?? {}) as Record<string, unknown>).paidMinor === '10050', j(ex7d21));

    // ══ ⑪ 跨租户 ═══════════════════════════════════════════════════════════════
    console.log('⑪ 跨租户:B 的配置(5%)与订单不进 A 的判定');
    const W11 = '2026-07-09';
    const o11a = await paidOrder(tenantA, W11, '100.00', '1.50');
    const o11b = await paidOrder(tenantB, W11, '100.00', '9.99'); // B:合同 5.00,实扣 9.99 → B 自己的 fee_diff
    const o11b2 = await paidOrder(tenantB, W11, '100.00', '5.00'); // B:一致
    await runRound(tenantA, W11);
    const run11a = await d21Run(tenantA.id, W11);
    check('⑪a A 的轮次只算 A 的那一张,且按 A 自己的合同价(1.50)判一致', run11a?.expectedCount === 1 && run11a?.consistentCount === 1, j(run11a));
    check('⑪b A 名下没有 B 的单的 D21 单', !(await excOf(tenantA.id, d21DedupeKey(o11b.id))) && !(await excOf(tenantA.id, d21DedupeKey(o11a.id))));
    await runRound(tenantB, W11);
    const run11b = await d21Run(tenantB.id, W11);
    check('⑪c B 的轮次按 B 的 5% 判:一致 1 · 不符 1,单子落在 B 名下', run11b?.consistentCount === 1 && run11b?.mismatchCount === 1 && !!(await excOf(tenantB.id, d21DedupeKey(o11b.id))) && !(await excOf(tenantB.id, d21DedupeKey(o11b2.id))), j(run11b));
    check('⑪d B 的单用 B 自己的商户号查', stub.log.filter((l) => l.orderNo === o11b.id).every((l) => l.mid === MID_B) && stub.log.some((l) => l.orderNo === o11b.id));

    // ══ ⑬ 并发 / 重试 ════════════════════════════════════════════════════════════
    console.log('⑬ 同一窗口两轮并发 + 再跑一轮:同一张单的 fee_diff 仍只有一张');
    const W13 = '2026-07-10';
    const o13 = await paidOrder(tenantA, W13, '100.00', '1.60');
    const [c1, c2] = await Promise.allSettled([runRound(tenantA, W13), runRound(tenantA, W13)]);
    check('⑬a 两轮并发都不报错', c1.status === 'fulfilled' && c2.status === 'fulfilled', `${c1.status}/${c2.status}${c1.status === 'rejected' ? ` ${String(c1.reason)}` : ''}${c2.status === 'rejected' ? ` ${String(c2.reason)}` : ''}`);
    await runRound(tenantA, W13, 'RECHECK_T7');
    const ex13 = await prisma.reconException.findMany({ where: { tenantId: tenantA.id, dedupeKey: d21DedupeKey(o13.id) } });
    check('⑬b 这张单的 fee_diff 只有 1 张,复现次数累加(≥ 2)', ex13.length === 1 && ex13[0].seenCount >= 2, j(ex13.map((e) => ({ k: e.dedupeKey, n: e.seenCount }))));

    // ══ ③ 的前一半:改费率之前先下一张单 ══════════════════════════════════════════════
    const W3 = '2026-07-11';
    const o3 = await paidOrder(tenantA, W3, '100.00', '1.50'); // 下单时 1.00% + 0.50

    // ══ ⑨ 权限 ══════════════════════════════════════════════════════════════════
    console.log('⑨ 权限:未登录 401 · 无 settings.manage 403 · 租户 B 的会话改不了 A');
    // 夹具:保存接口的出站闸只收真域名形状(本地桩走的是出站处的 E2E 逃生口,不在保存处),
    // 所以 HTTP 段之前把 api 域名换成一个真域名形状,HTTP 段结束再换回本地桩(见自查 ③)。
    const HTTPS_BASE_A = 'https://sgpay-t10d-a.example.com';
    const setApiBase = async (tenantId: string, v: string) => updateTenantConfig(tenantId, (cfg) => {
      const fp = cfg.fiatPay as Record<string, Record<string, unknown>>;
      fp.sgpay = { ...fp.sgpay, apiBase: v };
    });
    await setApiBase(tenantA.id, HTTPS_BASE_A);
    await setApiBase(tenantB.id, 'https://sgpay-t10d-b.example.com');
    const ALL_ONE = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1]));
    await updateTenantConfig(tenantA.id, (cfg) => { cfg.approvals = { enabled: true, required: ALL_ONE }; });
    await sleep(2600); // 实例的租户配置缓存 ≤ 2 秒重载
    const viewA0 = dataOf(await call(saverA.token, '/api/admin/fiatpay', undefined, 'GET')) as unknown as FiatView;
    check('⑨前置 A 的配置面读到合同费率展示值(服务端换算)', jk(viewA0.contractFees) === jk({ alipay: { ratePct: '1.00', fixedCny: '0.50' }, card: { ratePct: '0.60', fixedCny: '0.00' } }), j(viewA0.contractFees));
    /** 照后台页面同形组装请求体(页面把合同费率两格并进每一行、原样送字符串)。 */
    const bodyFrom = (v: FiatView, patch: (rows: (FiatView['channels'][number] & { feeRatePct: string; feeFixedCny: string })[]) => void) => {
      const rows = v.channels.map((c) => ({ ...c, feeRatePct: v.contractFees[c.code]?.ratePct ?? '', feeFixedCny: v.contractFees[c.code]?.fixedCny ?? '' }));
      patch(rows);
      return { action: 'save', enabled: v.enabled, apiBase: v.apiBase, mid: v.mid, rateCny: v.rateCny, channels: rows, callbackIps: v.callbackIps };
    };
    const feesA0 = jk((await sgOf(tenantA.id)).contractFees);
    const r9a = await call(null, '/api/admin/fiatpay', bodyFrom(viewA0, (rows) => { rows[0].feeRatePct = '9.00'; }));
    check('⑨a 未登录 → 401', r9a.status === 401, `${r9a.status} ${errOf(r9a)}`);
    const r9b = await call(approverA.token, '/api/admin/fiatpay', bodyFrom(viewA0, (rows) => { rows[0].feeRatePct = '9.00'; }));
    check('⑨b 只有 approvals.review(无 settings.manage)→ 403', r9b.status === 403, `${r9b.status} ${errOf(r9b)}`);
    const viewB0 = dataOf(await call(saverB.token, '/api/admin/fiatpay', undefined, 'GET')) as unknown as FiatView;
    check('⑨c B 的会话读到的是 B 自己的配置(5.00%),看不到 A 的', viewB0.mid === MID_B && viewB0.contractFees.alipay?.ratePct === '5.00' && !('card' in viewB0.contractFees), j(viewB0.contractFees));
    // B 拿着 A 的商户号与费率去保存:租户只认会话,改的只能是 B 自己(B 没开审批闸 → 直接生效)。
    const r9d = await call(saverB.token, '/api/admin/fiatpay', { ...bodyFrom(viewB0, (rows) => { rows[0].feeRatePct = '4.00'; }) });
    const sgB = await sgOf(tenantB.id);
    check('⑨d B 保存只改了 B 自己的合同费率(闸关 → 直接生效)', r9d.status === 200 && jk(sgB.contractFees) === jk({ alipay: { rateBps: 400, fixedMinor: '0' } }), `${r9d.status} ${errOf(r9d)} ${j(sgB.contractFees)}`);
    check('⑨e A 的合同费率一格没动', jk((await sgOf(tenantA.id)).contractFees) === feesA0 && r9a.status !== 200 && r9b.status !== 200);

    // ══ ⑧ 改合同费率走审批 ════════════════════════════════════════════════════════
    console.log('⑧ 改合同费率 → 进审批、不直接生效;同次保存的限额立即生效;批准后生效;只改限额 / 开关不进审批;删子通道连带删费率');
    const r8a = await call(saverA.token, '/api/admin/fiatpay', bodyFrom(viewA0, (rows) => {
      rows[0].feeRatePct = '2.00'; rows[0].feeFixedCny = '0.00'; // alipay 改费率 → 放松管控
      rows[0].maxCny = '9000.00';                                  // 同一次保存里改限额 → 立即生效
    }));
    const pv8a = (dataOf(r8a).pendingApproval ?? null) as PendingView | null;
    const sgA8a = await sgOf(tenantA.id);
    check('⑧a 保存 200,转审批的只有合同费率这一项', r8a.status === 200 && !!pv8a && pv8a.items.length === 1 && pv8a.items[0].path === 'fiatPay.sgpay.contractFees', `${r8a.status} ${errOf(r8a)} ${j(pv8a)}`);
    check('⑧b 审批摘要是人话(改前 → 改后按 code 列出)', pv8a?.items[0].label === 'SGPay 合同费率' && pv8a.items[0].from.includes('alipay 1.00% + 每笔 ¥0.50') && pv8a.items[0].to.includes('alipay 2.00% + 每笔 ¥0.00'), j(pv8a?.items));
    check('⑧c 批准前库里仍是旧费率', jk(sgA8a.contractFees) === feesA0, j(sgA8a.contractFees));
    const alipay8a = ((sgA8a.channels ?? []) as { code: string; maxCny: string }[]).find((c) => c.code === 'alipay');
    check('⑧d 同一次保存里的限额立即生效(不跟着进审批)', alipay8a?.maxCny === '9000.00', j(alipay8a));
    const relax8 = await prisma.approvalRequest.findFirst({ where: { tenantId: tenantA.id, actionKey: 'control.relax', status: 'PENDING' } });
    check('⑧e 审批单在且待批', !!relax8 && relax8.id === pv8a?.id);
    const audit8 = await prisma.auditLog.findFirst({ where: { tenantId: tenantA.id, action: 'fiatpay.sgpay.save' }, orderBy: { createdAt: 'desc' } });
    const auditMeta8 = (audit8?.metadata ?? {}) as Record<string, unknown>;
    const auditFees8 = (auditMeta8.contractFees ?? {}) as Record<string, unknown>;
    check('⑧f 审计按 code 记改前 / 这次要的费率,标明转审批', jk(auditFees8.before) === jk({ alipay: { ratePct: '1.00', fixedCny: '0.50' }, card: { ratePct: '0.60', fixedCny: '0.00' } })
      && jk(auditFees8.after) === jk({ alipay: { ratePct: '2.00', fixedCny: '0.00' }, card: { ratePct: '0.60', fixedCny: '0.00' } }) && auditFees8.pendingApproval === true, j(auditMeta8));
    const encSign = String((await sgOf(tenantA.id)).signKey ?? '');
    const leakText = j([auditMeta8, relax8?.payload, r8a.body]);
    check('⑧g 审计 / 审批单 / 响应里没有密钥原文,也没有签名密钥密文', encSign.length > 10 && !leakText.includes(API_KEY) && !leakText.includes(SIGN_KEY) && !leakText.includes(encSign));
    const r8busy = await call(saverA.token, '/api/admin/fiatpay', bodyFrom(viewA0, (rows) => { rows[0].feeRatePct = '3.00'; }));
    check('⑧h 已有一张在等批时再改费率 → 409 整次拒绝', r8busy.status === 409 && /已有一张放松管控申请/.test(errOf(r8busy)), `${r8busy.status} ${errOf(r8busy)}`);
    const ok8 = await call(approverA.token, '/api/admin/approvals', { action: 'approve', id: pv8a?.id }, 'POST');
    const relax8After = await prisma.approvalRequest.findUnique({ where: { id: pv8a?.id ?? '' } });
    const sgA8b = await sgOf(tenantA.id);
    check('⑧i 另一名操作员批准后生效:alipay 2.00% + 0', ok8.status === 200 && relax8After?.status === 'APPROVED' && jk((sgA8b.contractFees as Record<string, unknown>).alipay) === jk({ rateBps: 200, fixedMinor: '0' }), `${ok8.status} ${errOf(ok8)} ${relax8After?.status} ${j(sgA8b.contractFees)}`);
    await sleep(2600);
    const viewA1 = dataOf(await call(saverA.token, '/api/admin/fiatpay', undefined, 'GET')) as unknown as FiatView;
    const pendingBefore8j = await prisma.approvalRequest.count({ where: { tenantId: tenantA.id, actionKey: 'control.relax' } });
    const r8j = await call(saverA.token, '/api/admin/fiatpay', bodyFrom(viewA1, (rows) => {
      rows[1].maxCny = '8000.00'; // 只改 wechat 限额
      rows[2].enabled = true;     // 只开 card 开关
    }));
    const sgA8j = await sgOf(tenantA.id);
    const ch8j = (sgA8j.channels ?? []) as { code: string; enabled: boolean; maxCny: string }[];
    check('⑧j 只改限额 / 开关:不进审批、直接生效', r8j.status === 200 && dataOf(r8j).pendingApproval === null
      && (await prisma.approvalRequest.count({ where: { tenantId: tenantA.id, actionKey: 'control.relax' } })) === pendingBefore8j
      && ch8j.find((c) => c.code === 'wechat')?.maxCny === '8000.00' && ch8j.find((c) => c.code === 'card')?.enabled === true, `${r8j.status} ${errOf(r8j)} ${j(dataOf(r8j).pendingApproval)}`);
    await sleep(2600);
    const viewA2 = dataOf(await call(saverA.token, '/api/admin/fiatpay', undefined, 'GET')) as unknown as FiatView;
    const b8k = bodyFrom(viewA2, () => {});
    b8k.channels = b8k.channels.filter((c) => c.code !== 'card'); // 删掉 card 这条子通道
    const r8k = await call(saverA.token, '/api/admin/fiatpay', b8k);
    const pv8k = (dataOf(r8k).pendingApproval ?? null) as PendingView | null;
    const sgA8k = await sgOf(tenantA.id);
    check('⑧k 删掉一条配了费率的子通道:通道立即删,它的合同费率变更进审批(批准前仍在)',
      r8k.status === 200 && pv8k?.items[0]?.path === 'fiatPay.sgpay.contractFees' && !((sgA8k.channels ?? []) as { code: string }[]).some((c) => c.code === 'card')
      && 'card' in ((sgA8k.contractFees ?? {}) as Record<string, unknown>), `${r8k.status} ${errOf(r8k)} ${j(pv8k)} ${j(sgA8k.contractFees)}`);
    const ok8k = await call(approverA.token, '/api/admin/approvals', { action: 'approve', id: pv8k?.id }, 'POST');
    const sgA8l = await sgOf(tenantA.id);
    check('⑧l 批准后 card 的合同费率一并删除,alipay 保持 2.00%', ok8k.status === 200 && jk(sgA8l.contractFees) === jk({ alipay: { rateBps: 200, fixedMinor: '0' } }), `${ok8k.status} ${errOf(ok8k)} ${j(sgA8l.contractFees)}`);

    // ══ ③ 下单后改费率(已经审批生效)→ 老单按快照算 ══════════════════════════════════
    console.log('③ 改费率之后:老单按下单时的快照(1.00% + 0.50)判,不误报;新单按新价(2.00%)');
    await setApiBase(tenantA.id, base); // HTTP 段结束,换回本地桩(见上)
    const o3b = await paidOrder(tenantA, '2026-07-12', '100.00', '2.00'); // 新价 2.00% → 合同 2.00,一致
    const o3c = await paidOrder(tenantA, '2026-07-12', '100.00', '1.50'); // 新价下扣 1.50 → 少扣 50 分,不符
    await runRound(tenantA, W3);
    const run3 = await d21Run(tenantA.id, W3);
    check('③a 老单(改费率前下的)按快照判一致,不误报', run3?.consistentCount === 1 && run3?.mismatchCount === 0 && !(await excOf(tenantA.id, d21DedupeKey(o3.id))), j(run3));
    const meta3b = ((await prisma.depositOrder.findUniqueOrThrow({ where: { id: o3b.id } })).metadata ?? {}) as Record<string, unknown>;
    check('③b 改后新下的单快照是新价 2.00%', jk(meta3b.contractFee) === jk({ rateBps: 200, fixedMinor: '0' }), j(meta3b.contractFee));
    await runRound(tenantA, '2026-07-12');
    const ex3c = await excOf(tenantA.id, d21DedupeKey(o3c.id));
    check('③c 新单按新价判:扣 2.00 一致,扣 1.50 少扣 50 分', !(await excOf(tenantA.id, d21DedupeKey(o3b.id))) && ex3c?.diffMinor === -50n, j(ex3c));

    // ══ ⑩ 熔断 100 / 101 ═══════════════════════════════════════════════════════
    console.log('⑩ 熔断:100 张不熔断照常建单;101 张 D21 熔断、零建单;放行后照常建单');
    const userD = await prisma.user.create({ data: { tenantId: tenantD.id, username: `t10d-d-${stamp}`, passwordHash: 'x'.repeat(60) } });
    const alerts: string[] = [];
    const opsAlertFn = async (a: { key: string }) => { alerts.push(a.key); return 'sent'; };
    async function seedWindow(windowDate: string, n: number) {
      for (let i = 0; i < n; i++) {
        // 合同价配错的形态:快照 1.00% + 0.50,通道实扣 9.99(回执两边一致,只有 D21 不符)。
        const o = await prisma.depositOrder.create({
          data: {
            tenantId: tenantD.id, userId: userD.id, method: 'FIAT', channel: CH, status: 'CREDITED', creditedAt: at(windowDate),
            requestedCurrency: 'CNY', requestedAmount: '100.00', creditedUsdCents: 1389n,
            metadata: { gateway: 'alipay', contractFee: { rateBps: 100, fixedMinor: '50' }, sgpayCredit: { receivedAmount: '100.00', fee: '9.99' } },
          },
        });
        // 「本 trigger 已查过」的存证用证据层自己的写入函数落(与 D05 E2E 同一做法),免得 201 次 × 2 秒。
        await recordObservation({
          tenantId: tenantD.id, dimension: fiatObservationDimension(CH), windowDate, sourceKind: 'THIRD_PARTY',
          factKey: fiatObservationFactKey(o.id, 'RECHECK_T1'),
          raw: { code: 200, message: 'OK', data: { order_no: o.id, no: `N${windowDate}-${i}`, status: 'succeeded', actual_amount: '100.00', fee: '9.99' } },
        });
      }
    }
    const W10a = '2026-07-13'; const W10b = '2026-07-14';
    await seedWindow(W10a, CIRCUIT_BREAKER_THRESHOLD);
    await seedWindow(W10b, CIRCUIT_BREAKER_THRESHOLD + 1);
    const r10a = await runRound(tenantD, W10a, 'RECHECK_T1', { opsAlertFn });
    const d21Breaks = (windowDate: string) => prisma.reconCircuitBreak.findMany({ where: { tenantId: tenantD.id, dimension: 'D21:sgpay', windowDate } });
    check('⑩a 100 张:D21 不熔断,照常建 100 张 fee_diff', r10a.d21.status === 'complete' && r10a.d21.builtExceptions === 100 && (await d21Count(tenantD.id, W10a)) === 100 && (await d21Breaks(W10a)).length === 0, j(r10a.d21));
    const r10b = await runRound(tenantD, W10b, 'RECHECK_T1', { opsAlertFn });
    const cb10 = await d21Breaks(W10b);
    const d21Alerts = () => alerts.filter((k) => k.startsWith('fiat-recon-d21-breaker:')).length;
    check('⑩b 101 张:D21 熔断,本轮 0 建单,1 条熔断记录(trigger=RECHECK_T1),D21 告警 1 次',
      r10b.d21.status === 'circuit_broken' && r10b.d21.builtExceptions === 0 && (await d21Count(tenantD.id, W10b)) === 0 && cb10.length === 1 && cb10[0].trigger === 'RECHECK_T1' && d21Alerts() === 1,
      `${j(r10b.d21)} · ${cb10.length} · ${d21Alerts()}`);
    const run10b = await d21Run(tenantD.id, W10b);
    check('⑩c 熔断那一轮的结论行照落(写明批量异常、候选张数)', !!run10b && /批量异常/.test(run10b.unresolvableReason ?? '') && /101/.test(run10b.unresolvableReason ?? ''), j(run10b));
    await runRound(tenantD, W10b, 'RECHECK_T1', { opsAlertFn });
    check('⑩d 同一熔断窗口再跑:不重复落行、不重复告警', (await d21Breaks(W10b)).length === 1 && d21Alerts() === 1, `${(await d21Breaks(W10b)).length} · ${d21Alerts()}`);
    const released = await decideCircuitBreak({ tenantId: tenantD.id, id: cb10[0].id, action: 'release', actor: opD.id, actorLabel: 't10d-opD' });
    check('⑩e 放行(D21 已登记)→ 按原 trigger 重跑这一轮,101 张照常建单', released.status === 'RELEASED' && released.judge?.builtExceptions === 101 && (await d21Count(tenantD.id, W10b)) === 101, j(released));

    // ══ ⑫ 不动钱 ═══════════════════════════════════════════════════════════════
    check(`⑫ 不动钱:${roundsWrapped} 轮复核前后本租户分录条数 / 余额合计 / 订单状态与元数据逐一不变`, roundsWrapped >= 15 && moneyMoved.length === 0, j(moneyMoved));

    // ══ 收尾:删夹具并回查为 0 ═══════════════════════════════════════════════════════
    console.log('收尾:删除夹具数据并回查残留');
    await purgeTenants(allTenantIds);
    const left = {
      exceptions: await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } }),
      runs: await prisma.reconRun.count({ where: { tenantId: { in: allTenantIds } } }),
      observations: await prisma.reconObservation.count({ where: { tenantId: { in: allTenantIds } } }),
      breaks: await prisma.reconCircuitBreak.count({ where: { tenantId: { in: allTenantIds } } }),
      orders: await prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } }),
      journals: await prisma.journalEntry.count({ where: { tenantId: { in: allTenantIds } } }),
      approvals: await prisma.approvalRequest.count({ where: { tenantId: { in: allTenantIds } } }),
      audits: await prisma.auditLog.count({ where: { tenantId: { in: allTenantIds } } }),
      tenants: await prisma.tenant.count({ where: { id: { in: allTenantIds } } }),
    };
    check('收尾 九张表回查为 0', Object.values(left).every((n) => n === 0), j(left));
    const rest = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
    check('收尾 按删除计划逐表回查(全部带 tenantId 的表 + 松引用孤儿)为 0', rest.length === 0, j(rest));
  } finally {
    server.close();
  }

  console.log(failed ? `\n❌ 有断言失败(通过 ${passed})` : `\n✅ 全部断言通过(${passed} 条)`);
  process.exitCode = failed;
}

runE2E(main, 'T10d D21 法币费率核对 E2E');
