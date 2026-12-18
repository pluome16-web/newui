// 「法币渠道对账」页第三段 ·「日汇总」页签(D07「每日」那一半)· HTTP E2E(T11c,战役「对账优化」,台账 D-560)。
// 只连 betting_test;自建租户 + 自签会话,按 `BASE_URL` 打一个真在跑的实例。
//
// 单独手跑:BASE_URL=http://localhost:3171 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-fiat-recon-daily.ts
//
// ── SGPay 用本地桩,不调真实 SGPay ────────────────────────────────────────────────
// 桩是 HTTP 服务器,夹具租户配置的 api 域名指向它,只应答「建单」(按请求里的 order_no 登记那一张单)。
// 入账走**真实**的 SGPay 验签回调入口(本进程直调路由处理函数,签名用本次现生成的 sign key;签错的回调必须入不了账,
// 见 ①0);冲正与「确认到账」走**真实**的后台充值单动作接口(HTTP,打 `BASE_URL`)。
// 接口的每个数都与「读库逐单算出来的值」比对(本脚本自己解析订单上的实付 / 手续费原文,不调被测的适配器与聚合函数),
// 同时与夹具设计的数比对。
//
// ── 它证明什么(任务卡 §2 第3条 ①–⑤,外加 ⑥ 分批 · ⑦ 并发读)──────────────────────────
// ① 测量工具:同一通道日经真实入账造 4 笔(正常 2 · 金额不符 1 · 入账后冲正 1)→ 当日一行:笔数 4 · 实付合计 ·
//    入账美元 · 手续费合计 · 金额不符 1 · 其中已冲正 1 及其实付 —— 每个数 = 读库逐单算 = 夹具设计;金额不符那张在差错台
//    能按页面给的深链(D05 · 金额不符)筛出来;
// ② 日切:一笔 UTC+8 当日 23:59、一笔次日 00:01 → 分属两行(租户时区设成 UTC−5,按租户时区或按 UTC 切都会落进同一天);
// ③ 「确认到账」的单(无手续费)→ 手续费未知 1、不计入手续费合计(实付照样计入);
// ④ 权限:未登录 401 · 无 recon.manage 403 · 租户 B 读不到 A 的数(B 自己为空)· 跨度 > 31 天 400(外加未接入通道 / 只给一头 400、默认 14 天);
// ⑤ 不动钱:造数之后,全部接口 / 页面读取前后分录、余额、订单逐字段不变;
// ⑥ 分批:同一天 1001 张(每批 500 → 三批)一张不少;
// ⑦ 同一请求并发 5 次,结果逐字节相同(只读,没有「生效一次」的问题)。

import http from 'node:http';
import crypto, { randomBytes } from 'node:crypto';
import type { Tenant, DepositOrder } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { encryptSecret } from '../src/lib/secretBox';
import { sgpaySign } from '../src/lib/sgpaySign';
import { createSgpayOrder } from '../src/lib/deposits';
import { exceptionsDeepLinkHref, exceptionsDeepLinkFilters } from '../src/lib/reconExceptionDeepLinkSpec';
import { POST as paymentsPost } from '../src/app/api/integrations/payments/[channel]/route';
import { runE2E, trackTenant, purgeTenants, countTenantRows } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3171';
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

// ── 桩:只应答建单,按 order_no 登记 ──────────────────────────────────────────────
const stubOrders = new Map<string, { no: string; amount: string }>();
function startStub(): Promise<{ server: http.Server; base: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        const send = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
        const orderNo = String(body.order_no ?? '');
        if (req.url === '/api/v3/deposits' && orderNo) {
          const no = `SG${orderNo.slice(-10)}`;
          stubOrders.set(orderNo, { no, amount: String(body.amount ?? '') });
          return send({ code: 200, message: 'OK', data: { no, order_no: orderNo, url: 'https://stub.example.com/cashier/x' } });
        }
        send({ code: -9999, message: 'unknown path' });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` }));
  });
}

interface Resp { status: number; json: Record<string, unknown> | null; text: string }
async function call(path: string, token?: string, body?: unknown): Promise<Resp> {
  const headers: Record<string, string> = token ? { cookie: `${COOKIE}=${token}` } : {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST', headers, redirect: 'manual',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try { json = text ? JSON.parse(text) as Record<string, unknown> : null; } catch { /* 页面是 HTML */ }
  return { status: res.status, json, text };
}

// 接口响应形状(`jsonOk` 序列化后)
interface RowV {
  day: string; count: number; paidMinor: string; creditedUsdCents: string; feeMinor: string;
  paidUnknownCount: number; feeUnknownCount: number; mismatchCount: number;
  reversedCount: number; reversedPaidMinor: string; reversedPaidUnknownCount: number;
  mismatchOrderIds: string[]; mismatchOrderIdsTruncated: boolean; reversedOrderIds: string[]; reversedOrderIdsTruncated: boolean;
}
interface ViewV { channel: string; currency: string; dayCutOffsetMin: number; from: string; to: string; rows: RowV[] }
const daily = (token: string | undefined, q: Record<string, string>) => call(`/api/admin/reconciliation/fiat/daily?${new URLSearchParams(q).toString()}`, token);
const viewOf = (r: Resp) => (r.json?.data ?? { rows: [] }) as ViewV;

/** UTC+8 的通道日(与被测代码无关的独立写法:加 8 小时取 UTC 日期)。 */
const day8 = (at: Date) => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
/** 「元」字符串 → 分(本脚本自己解析,不调被测的换算函数)。缺值 = null。 */
function cents(v: unknown): bigint | null {
  if (typeof v !== 'string' || !/^\d+(\.\d{1,2})?$/.test(v.trim())) return null;
  const [w, f = ''] = v.trim().split('.');
  return BigInt(w) * 100n + BigInt((f + '00').slice(0, 2));
}

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);
  process.env.SGPAY_E2E_ALLOW_LOCAL = '1';
  const stamp = Date.now();
  const { server, base } = await startStub();

  const channels = [{ code: 'alipay', name: '支付宝', enabled: true, minCny: '1.00', maxCny: '10000.00' }];
  const sgCfg = (mid: string) => ({
    sgpay: {
      enabled: true, apiBase: base, mid, apiKey: encryptSecret(API_KEY), signKey: encryptSecret(SIGN_KEY),
      rates: { CNY: '7.20' }, ratesUpdatedAt: new Date().toISOString(), callbackIps: [], channels,
    },
  });
  const allTenantIds: string[] = [];
  const midOf = new Map<string, string>();
  // 租户时区 UTC−5:按租户时区切日的话 ② 两笔会落进同一天(证明页面按通道日切,不按租户时区)。
  const mkTenant = async (tag: string) => {
    const mid = `t11c${tag}${stamp}`;
    const t = await prisma.tenant.create({
      data: { slug: `e2e-t11c-${tag}-${stamp}`, name: `T11c 法币日汇总 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: -300, fiatPay: sgCfg(mid) } },
    });
    trackTenant(t.id);
    allTenantIds.push(t.id);
    midOf.set(t.id, mid);
    return t;
  };
  const seedOp = async (tenantId: string, perms: string[], tag: string) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `t11c-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId, email: `t11c-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T11c ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  };

  const tA = await mkTenant('a');
  const tB = await mkTenant('b');
  const tC = await mkTenant('c');
  const tD = await mkTenant('d');
  const opA = await seedOp(tA.id, ['recon.manage'], 'a-recon');
  const opANoPerm = await seedOp(tA.id, ['approvals.review'], 'a-no-perm');
  const opADeposits = await seedOp(tA.id, ['deposits.review'], 'a-deposits');
  const opB = await seedOp(tB.id, ['recon.manage'], 'b-recon');
  const opC = await seedOp(tC.id, ['recon.manage', 'deposits.review'], 'c-both');
  const opD = await seedOp(tD.id, ['recon.manage'], 'd-recon');

  // 建单入口按玩家滚动 24 小时限单数:每张单一名玩家。
  const mkUser = async (t: Tenant, i: number) => (await prisma.user.create({ data: { tenantId: t.id, username: `t11c-${t.slug.split('-')[2]}-${i}-${stamp}`, passwordHash: 'x'.repeat(60) } })).id;
  let seq = 0;
  async function mkOrder(t: Tenant, amount: string): Promise<DepositOrder> {
    const r = await createSgpayOrder({ tenantId: t.id, userId: await mkUser(t, seq++), gateway: 'alipay', amountCny: amount, ip: '1.2.3.4', host: 'e2e.local' });
    return r.order;
  }
  /** 真实回调入账(验签路径,带实付与手续费)。`key` 给错 = 验签失败,必须入不了账。 */
  async function callback(t: Tenant, order: DepositOrder, actual: string, fee: string, key = SIGN_KEY): Promise<number> {
    const no = stubOrders.get(order.id)?.no;
    if (!no) throw new Error(`桩里没有这张单 ${order.id}(建单没经过桩?)`);
    const data: Record<string, unknown> = {
      mid: midOf.get(t.id), no, order_no: order.id, amount: order.requestedAmount, actual_amount: actual, fee,
      created_time: 1745122142, deposit_time: 1745122200, notify_time: 1745122206, status: 'succeeded', payer_name: '张友', orig_amount: order.requestedAmount,
    };
    const req = new Request('http://e2e.local/api/integrations/payments/sgpay', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 200, message: 'OK', data: { ...data, sign: sgpaySign(data, key) } }),
    });
    return (await paymentsPost(req, { params: { channel: 'sgpay' } })).status;
  }
  async function creditViaCallback(t: Tenant, order: DepositOrder, actual: string, fee: string) {
    const st = await callback(t, order, actual, fee);
    const row = await prisma.depositOrder.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } });
    if (st !== 200 || row.status !== 'CREDITED') throw new Error(`回调入账失败:${st} · ${row.status}`);
  }
  async function moneySnapshot(tenantIds: string[]) {
    const [journals, accounts, orders] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId: { in: tenantIds } } }),
      prisma.account.findMany({ where: { tenantId: { in: tenantIds } }, orderBy: { id: 'asc' }, select: { id: true, balance: true } }),
      prisma.depositOrder.findMany({ where: { tenantId: { in: tenantIds } }, orderBy: { id: 'asc' }, select: { id: true, status: true, creditedUsdCents: true, creditedAt: true, reconStatus: true, metadata: true } }),
    ]);
    return j({ journals, accounts, orders });
  }
  /**
   * 读库逐单算一天的数(与被测代码独立:自己按 UTC+8 归日、自己解析实付 / 手续费原文,
   * 「确认到账」没留实付的单回落到入账分录的来源金额)。
   */
  async function dbDay(tenantId: string, day: string) {
    const orders = (await prisma.depositOrder.findMany({
      where: { tenantId, method: 'FIAT', channel: CH, creditedAt: { not: null } },
      select: { id: true, status: true, reconStatus: true, creditedAt: true, creditedUsdCents: true, metadata: true },
    })).filter((o) => (o.status === 'CREDITED' || o.status === 'REVERSED') && day8(o.creditedAt!) === day);
    const out = { count: 0, paid: 0n, usd: 0n, fee: 0n, paidUnknown: 0, feeUnknown: 0, mismatch: 0, reversed: 0, reversedPaid: 0n, ids: [] as string[] };
    for (const o of orders) {
      const credit = ((o.metadata as Record<string, unknown>).sgpayCredit ?? {}) as Record<string, unknown>;
      let paid = cents(credit.receivedAmount);
      if (paid === null) {
        const je = await prisma.journalEntry.findFirst({ where: { tenantId, idempotencyKey: `deposit:credit:${o.id}` }, select: { metadata: true } });
        paid = cents((je?.metadata as Record<string, unknown> | null)?.sourceAmount);
      }
      const fee = cents(credit.fee);
      out.count++; out.ids.push(o.id); out.usd += o.creditedUsdCents;
      if (paid === null) out.paidUnknown++; else out.paid += paid;
      if (fee === null) out.feeUnknown++; else out.fee += fee;
      if (o.reconStatus === 'MISMATCH') out.mismatch++;
      if (o.status === 'REVERSED') { out.reversed++; if (paid !== null) out.reversedPaid += paid; }
    }
    return out;
  }
  const sameAsDb = (r: RowV | undefined, d: Awaited<ReturnType<typeof dbDay>>) => !!r
    && r.count === d.count && r.paidMinor === d.paid.toString() && r.creditedUsdCents === d.usd.toString() && r.feeMinor === d.fee.toString()
    && r.paidUnknownCount === d.paidUnknown && r.feeUnknownCount === d.feeUnknown && r.mismatchCount === d.mismatch
    && r.reversedCount === d.reversed && r.reversedPaidMinor === d.reversedPaid.toString();

  try {
    // ══ 夹具:全部动钱的步骤在这里做完 ═══════════════════════════════════════════════════
    console.log('夹具 ①:租户 A 同一通道日经真实回调入账 4 笔(正常 2 · 金额不符 1 · 入账后冲正 1)');
    const n1 = await mkOrder(tA, '100.00');
    const bad = await callback(tA, n1, '100.00', '1.00', randomBytes(16).toString('hex'));
    const n1After = await prisma.depositOrder.findUniqueOrThrow({ where: { id: n1.id }, select: { status: true } });
    check('①0 桩与回调是真路径:签名用错的 key → 入不了账(之后才用对的 key 入账)', bad !== 200 && n1After.status !== 'CREDITED', `${bad} · ${n1After.status}`);
    await creditViaCallback(tA, n1, '100.00', '1.00');
    const n2 = await mkOrder(tA, '200.00'); await creditViaCallback(tA, n2, '200.00', '2.00');
    const m1 = await mkOrder(tA, '300.00'); await creditViaCallback(tA, m1, '290.00', '2.90');
    const r1 = await mkOrder(tA, '400.00'); await creditViaCallback(tA, r1, '400.00', '4.00');
    const rev = await call(`/api/admin/deposits/${r1.id}`, opADeposits.token, { action: 'reverse', reason: 'T11c E2E:入账后冲正' });
    const r1Row = await prisma.depositOrder.findUniqueOrThrow({ where: { id: r1.id } });
    check('①前置 冲正经后台充值单动作接口(HTTP)→ 已冲正,入账时刻保留', rev.status === 200 && r1Row.status === 'REVERSED' && !!r1Row.creditedAt, `${rev.status} ${rev.text.slice(0, 120)} · ${r1Row.status}`);
    const m1Row = await prisma.depositOrder.findUniqueOrThrow({ where: { id: m1.id } });
    check('①前置 实付 290 ≠ 下单 300 → 入账路径自己标了金额不符', m1Row.reconStatus === 'MISMATCH', m1Row.reconStatus);
    const four = await prisma.depositOrder.findMany({ where: { id: { in: [n1.id, n2.id, m1.id, r1.id] } }, select: { creditedAt: true } });
    const todayA = day8(four[0].creditedAt!);
    if (!four.every((o) => day8(o.creditedAt!) === todayA)) throw new Error('四笔入账跨了 UTC+8 日界(恰好在北京时间零点前后跑的)—— 重跑一次');

    console.log('夹具 ②:租户 A 两笔经真实回调入账,之后把入账时刻挪到 UTC+8 日界两侧(真实时钟造不出 23:59)');
    const DAY_X = '2026-08-10'; const DAY_Y = '2026-08-11';
    const e1 = await mkOrder(tA, '10.00'); await creditViaCallback(tA, e1, '10.00', '0.10');
    const e2 = await mkOrder(tA, '20.00'); await creditViaCallback(tA, e2, '20.00', '0.20');
    await prisma.depositOrder.update({ where: { id: e1.id }, data: { creditedAt: new Date(`${DAY_X}T23:59:00+08:00`) } });
    await prisma.depositOrder.update({ where: { id: e2.id }, data: { creditedAt: new Date(`${DAY_Y}T00:01:00+08:00`) } });

    console.log('夹具 ③:租户 C 一笔「确认到账」(后台接口,无通道回执)+ 一笔回调入账');
    const c1 = await mkOrder(tC, '500.00');
    const conf = await call(`/api/admin/deposits/${c1.id}`, opC.token, { action: 'credit', reason: 'T11c E2E:银行流水已核对', receivedAmount: '500.00' });
    const c1Row = await prisma.depositOrder.findUniqueOrThrow({ where: { id: c1.id } });
    check('③前置 确认到账经后台接口(HTTP)→ 已入账,订单上没有通道手续费记录', conf.status === 200 && c1Row.status === 'CREDITED'
      && ((c1Row.metadata as Record<string, unknown>).sgpayCredit === undefined), `${conf.status} ${conf.text.slice(0, 160)} · ${c1Row.status}`);
    const c2 = await mkOrder(tC, '50.00'); await creditViaCallback(tC, c2, '50.00', '0.50');
    const cDays = await prisma.depositOrder.findMany({ where: { id: { in: [c1.id, c2.id] } }, select: { creditedAt: true } });
    const todayC = day8(cDays[0].creditedAt!);
    if (!cDays.every((o) => day8(o.creditedAt!) === todayC)) throw new Error('租户 C 两笔入账跨了 UTC+8 日界 —— 重跑一次');

    console.log('夹具 ⑥:租户 D 同一天 1001 张已入账单(直接写行 —— 这一段只测分批,不当测量工具)');
    const DAY_Z = '2026-07-15';
    const uD = await mkUser(tD, 0);
    const z0 = new Date(`${DAY_Z}T00:00:00+08:00`).getTime();
    await prisma.depositOrder.createMany({
      data: Array.from({ length: 1001 }, (_, i) => ({
        tenantId: tD.id, userId: uD, method: 'FIAT' as const, channel: CH, status: 'CREDITED' as const, requestedCurrency: 'CNY', requestedAmount: '1.00',
        creditedUsdCents: 14n, creditedAt: new Date(z0 + i * 60_000), metadata: { lockedRate: '7.20', sgpayCredit: { receivedAmount: '1.00', fee: '0.01', receivedCurrency: 'CNY' } },
      })),
    });

    const moneyBefore = await moneySnapshot(allTenantIds);

    // ══ ① 测量工具 ══════════════════════════════════════════════════════════════════════
    console.log('① 接口当日一行 vs 读库逐单 vs 夹具设计');
    const v1r = await daily(opA.token, { channel: CH, from: todayA, to: todayA });
    const v1 = viewOf(v1r);
    const a1 = v1.rows.find((r) => r.day === todayA);
    const d1 = await dbDay(tA.id, todayA);
    check('①a 200,当天一行', v1r.status === 200 && v1.rows.length === 1 && !!a1, `${v1r.status} · ${v1.rows.length}`);
    check('①b 每个数 = 读库逐单算(笔数 · 实付 · 美元 · 手续费 · 未知 · 金额不符 · 已冲正笔数与实付)', sameAsDb(a1, d1), `${j(a1)} vs ${j(d1)}`);
    check('①c = 夹具设计:笔数 4 · 实付 990.00(100 + 200 + 290 + 400)· 手续费 9.90 · 未知 0 / 0 · 金额不符 1 · 其中已冲正 1 笔 400.00',
      a1?.count === 4 && a1.paidMinor === '99000' && a1.feeMinor === '990' && a1.paidUnknownCount === 0 && a1.feeUnknownCount === 0
      && a1.mismatchCount === 1 && a1.reversedCount === 1 && a1.reversedPaidMinor === '40000', j(a1));
    const usdDb = (await prisma.depositOrder.findMany({ where: { id: { in: [n1.id, n2.id, m1.id, r1.id] } }, select: { creditedUsdCents: true } }))
      .reduce((s, o) => s + o.creditedUsdCents, 0n);
    check('①d 入账美元 = 四张单入账时折的美元之和(冲正单不清零,照样算进入账日)', a1?.creditedUsdCents === usdDb.toString() && usdDb > 0n, `${a1?.creditedUsdCents} vs ${usdDb}`);
    check('①e 可点项带回的单号:金额不符 = [m1] · 已冲正 = [r1]', j(a1?.mismatchOrderIds) === j([m1.id]) && j(a1?.reversedOrderIds) === j([r1.id]), `${j(a1?.mismatchOrderIds)} · ${j(a1?.reversedOrderIds)}`);
    const href = exceptionsDeepLinkHref({ dimension: 'D05', kind: 'amount_diff' });
    const parsed = exceptionsDeepLinkFilters(Object.fromEntries(new URL(href, BASE).searchParams));
    const lst = await call(`/api/admin/reconciliation/exceptions?${new URLSearchParams({ view: 'all', pageSize: '100', ...(parsed as Record<string, string>) }).toString()}`, opA.token);
    const lstRows = ((lst.json?.data as { rows?: { orderId?: string | null }[] } | undefined)?.rows ?? []);
    const dbEx = await prisma.reconException.findMany({ where: { tenantId: tA.id, dimension: 'D05', kind: 'amount_diff' }, select: { orderId: true } });
    check('①f 「金额不符」的跳转(差错台 D05 · 金额不符)筛出来的条数 = 读库,且含 m1 那张', lst.status === 200 && lstRows.length === dbEx.length && dbEx.some((x) => x.orderId === m1.id) && lstRows.some((x) => x.orderId === m1.id),
      `${lst.status} · 列表 ${lstRows.length} · 库 ${dbEx.length}`);

    // ══ ② 日切 ══════════════════════════════════════════════════════════════════════════
    console.log('② UTC+8 日界两侧各一笔');
    const v2 = viewOf(await daily(opA.token, { channel: CH, from: DAY_X, to: DAY_Y }));
    const x = v2.rows.find((r) => r.day === DAY_X); const y = v2.rows.find((r) => r.day === DAY_Y);
    check('②a 两行、降序', j(v2.rows.map((r) => r.day)) === j([DAY_Y, DAY_X]), j(v2.rows.map((r) => r.day)));
    check('②b 23:59 那笔在 08-10(1 笔 · 10.00)· 00:01 那笔在 08-11(1 笔 · 20.00)', x?.count === 1 && x.paidMinor === '1000' && y?.count === 1 && y.paidMinor === '2000', `${j(x)} · ${j(y)}`);
    check('②c 两行都 = 读库逐单算', sameAsDb(x, await dbDay(tA.id, DAY_X)) && sameAsDb(y, await dbDay(tA.id, DAY_Y)));

    // ══ ③ 确认到账 → 手续费未知 ═══════════════════════════════════════════════════════════
    console.log('③ 确认到账的单:手续费未知单列');
    const v3 = viewOf(await daily(opC.token, { channel: CH, from: todayC, to: todayC }));
    const c = v3.rows[0];
    check('③a 手续费未知 1 · 手续费合计只含回调那笔(0.50)· 实付合计含两笔(500.00 + 50.00,确认到账的实付取自入账凭证)',
      c?.count === 2 && c.feeUnknownCount === 1 && c.feeMinor === '50' && c.paidUnknownCount === 0 && c.paidMinor === '55000', j(c));
    check('③b = 读库逐单算', sameAsDb(c, await dbDay(tC.id, todayC)), j(await dbDay(tC.id, todayC)));

    // ══ ④ 权限 / 隔离 / 参数 ═══════════════════════════════════════════════════════════════
    console.log('④ 权限、租户隔离、参数');
    const q = { channel: CH, from: todayA, to: todayA };
    const unauth = await daily(undefined, q);
    check('④a 未登录 → 401', unauth.status === 401, String(unauth.status));
    const forb = await daily(opANoPerm.token, q);
    check('④b 无 recon.manage → 403', forb.status === 403, `${forb.status} ${forb.text.slice(0, 120)}`);
    const aInDb = await prisma.depositOrder.count({ where: { tenantId: tA.id, status: { in: ['CREDITED', 'REVERSED'] } } });
    for (const [from, to] of [[todayA, todayA], [DAY_X, DAY_Y]]) {
      const rb = await daily(opB.token, { channel: CH, from, to });
      const vb = viewOf(rb);
      check(`④c 租户 B 读 A 有数的区间 ${from}~${to} → 200,每一行都是 0,响应里没有 A 的单号`,
        aInDb === 6 && rb.status === 200 && vb.rows.length > 0 && vb.rows.every((r) => r.count === 0 && r.paidMinor === '0' && r.mismatchCount === 0 && r.reversedCount === 0)
        && ![n1, n2, m1, r1, e1, e2].some((o) => rb.text.includes(o.id)), `A 在库 ${aInDb} · ${rb.status} · ${j(vb.rows.filter((r) => r.count > 0))}`);
    }
    const over = await daily(opA.token, { channel: CH, from: '2026-07-01', to: '2026-08-01' });
    check('④d 跨度 32 天 → 400', over.status === 400, `${over.status} ${over.text.slice(0, 120)}`);
    const ok31 = await daily(opA.token, { channel: CH, from: '2026-07-12', to: '2026-08-11' });
    check('④e 恰好 31 天 → 200 且 31 行', ok31.status === 200 && viewOf(ok31).rows.length === 31, `${ok31.status} · ${viewOf(ok31).rows.length}`);
    const oneSide = await daily(opA.token, { channel: CH, from: DAY_X });
    check('④f 只给开始日期 → 400', oneSide.status === 400, String(oneSide.status));
    const noCh = await daily(opA.token, { channel: 'no-such-channel' });
    check('④g 未接入对账的通道 → 400', noCh.status === 400, String(noCh.status));
    const dflt = viewOf(await daily(opA.token, { channel: CH }));
    check('④h 不给日期 → 默认最近 14 个通道日(终点 = UTC+8 的今天)', dflt.rows.length === 14 && dflt.to === day8(new Date()) && (Date.parse(dflt.to) - Date.parse(dflt.from)) / 86_400_000 === 13, `${dflt.from}~${dflt.to} · ${dflt.rows.length}`);

    // ══ ⑥ 分批 ══════════════════════════════════════════════════════════════════════════
    console.log('⑥ 同一天 1001 张(每批 500)');
    const v6 = viewOf(await daily(opD.token, { channel: CH, from: DAY_Z, to: DAY_Z }));
    const z = v6.rows[0];
    check('⑥a 1001 张一张不少:笔数 1001 · 实付 1001.00 · 手续费 10.01 · 美元 140.14', z?.count === 1001 && z.paidMinor === '100100' && z.feeMinor === '1001' && z.creditedUsdCents === '14014', j(z && { ...z, mismatchOrderIds: undefined, reversedOrderIds: undefined }));
    check('⑥b = 读库逐单算', sameAsDb(z, await dbDay(tD.id, DAY_Z)));

    // ══ ⑦ 并发读 ════════════════════════════════════════════════════════════════════════
    console.log('⑦ 同一请求并发 5 次');
    const par = await Promise.all(Array.from({ length: 5 }, () => daily(opA.token, { channel: CH, from: todayA, to: todayA })));
    check('⑦ 5 次都是 200,响应逐字节相同(且就是 ① 那一行)', par.every((p) => p.status === 200 && p.text === par[0].text) && viewOf(par[0]).rows[0]?.count === 4, j(par.map((p) => p.status)));

    console.log('页面:日汇总页签入口');
    const page = await call('/admin/reconciliation/fiat?tab=daily', opA.token);
    check('页面 ?tab=daily → 200 且带「日汇总」页签', page.status === 200 && page.text.includes('日汇总'), String(page.status));

    // ══ ⑤ 不动钱 ════════════════════════════════════════════════════════════════════════
    console.log('⑤ 不动钱');
    const moneyAfter = await moneySnapshot(allTenantIds);
    check('⑤ 造数之后,全部读取前后:分录数 · 账户余额 · 订单状态 / 美元 / 入账时刻 / 对账状态 / 元数据逐字段一致', moneyAfter === moneyBefore);

    // ══ 收尾 ═══════════════════════════════════════════════════════════════════════════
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

runE2E(main, 'T11c 法币日汇总 E2E');
