// 商户出金登记(T10e 第②段,战役「对账优化」)· HTTP 层 + 服务层 E2E(betting_test 专用)。
// 任务卡 `docs/campaigns/2026-09-02-对账优化/task-10e-商户出金登记.md` 第 2 节第②段第 4 条 ①–⑦ + 并发。
//
// 运行(要一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空):
//   BASE_URL=http://localhost:3174 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-fiat-merchant-withdrawal.ts
//
// ── 手法 ─────────────────────────────────────────────────────────────────────────
// · 登记 / 审批 / 列表 / 关单 / 页面读接口一律走真实路由(自签会话:token 的 sha256 插一行 OperatorSession,不涉密码);
// · 余额粗核走定时任务入口 `runFiatBalanceReconSweep(now, { onlyTenantIds })`(注入模拟时刻,L-189 只扫自己的租户);
//   快照经真实取数 → SGPay 本地桩(**按请求里的 mid 返回那个商户号的余额**,不认识的商户号 = 业务错误码,不是 0);
// · 入账经真实建单 + SGPay 验签回调入口,再把 `creditedAt` 挪到模拟时刻(与 `e2e-fiat-recon-d06.ts` 同一手法);
// · 判定结论一律读生产代码写进库的结果(`ReconException` / `ReconRun` / 登记行 / 审批单),不读本脚本自己算的东西;
// · 替被测代码做的事只有两处,都是「模拟时间流逝」:入账后挪 `creditedAt`;孤行把 `createdAt` 往前挪过宽限期
//   (模拟「提交审批时进程崩溃、过了一分多钟有人重登」)。
//
// ── 它证明什么 ───────────────────────────────────────────────────────────────────
// ① 测量工具:两张快照之间 2 笔入账 + 对方余额按「入账净额 − 500.00」变化 → 不登记跑 D06 → 恰好 1 张 balance_down、
//    差额 = 500.00;另一窗口同样造数 + 登记 500.00 + 另一个操作员批准 → 一致、零建单,页面接口该窗口「已登记出金」= 500.00;
// ② 只提交不批 / 被驳回 → 照样建 balance_down;
// ③ 同单号:待批时再登 409 · 驳回后再登成功、旧行 VOID · 已生效后再登 409 · 孤行(插行后提交审批失败)宽限期内 409、
//    过了宽限期可重登 · 提交审批失败当场作废孤行、同单号立刻可重登;
// ④ 权限:未登录 401 · 无 recon.manage 403 · 提交人批自己的被拒 · 租户 B 看不到、批不了 A 的 · B 的出金不影响 A 的 D06;
// ⑤ 校验:金额 ≤ 0 / 币种与快照不一致 / 缺单号 / 金额格式错 → 400 且原因可读;
// ⑥ 晚登记(PO 定 A):已有 balance_down → 登记并批准 → 「登记为商户出金」一人关成功、备注带单号;合计不等仍要复核;
// ⑦ 不动钱:登记 / 审批 / 判定 / 关单前后分录、余额、订单不变;
// 并发:同一登记两个批准人同时批 → 只翻一次 CONFIRMED(行状态 + 审批单状态 + 生效审计条数),连跑两轮。
//   审批内核的行锁已经让两人里只有一个认领执行 —— 所以另加一条**执行层**的:同一登记被执行两次(并发)/ 作废行被执行,
//   只有 `confirmRegistration` 的条件更新(只翻待批且挂着审批单的行)挡得住,去掉它这两条必红。
// 桩承重入参:喂一个桩不认识的商户号查余额 → 对方拒绝,不是 0。

import http from 'node:http';
import crypto, { randomBytes } from 'node:crypto';
import type { Tenant, DepositOrder } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { encryptSecret } from '../src/lib/secretBox';
import { sgpaySign } from '../src/lib/sgpaySign';
import { createSgpayOrder } from '../src/lib/deposits';
import { sgpayQueryBalance } from '../src/lib/sgpay';
import { sgpayRuntime } from '../src/lib/fiatPay';
import { runFiatBalanceReconSweep } from '../src/lib/fiatBalanceRecon';
import { d06DedupeKey } from '../src/lib/fiatBalanceSpec';
import { insertRegistration, confirmRegistration } from '../src/lib/merchantWithdrawals';
import { registerMerchantWithdrawal } from '../src/lib/merchantWithdrawalRegister';
import { ORPHAN_GRACE_MS } from '../src/lib/merchantWithdrawalSpec';
import { POST as paymentsPost } from '../src/app/api/integrations/payments/[channel]/route';
import { runE2E, trackTenant, purgeTenants, countTenantRows } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3174';
const COOKIE = 'bs_admin_session';
const CH = 'sgpay';
const API_KEY = randomBytes(16).toString('hex');
const SIGN_KEY = randomBytes(16).toString('hex');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
const j = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

interface Resp { status: number; body: Record<string, unknown> }
async function call(token: string | null, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<Resp> {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { cookie: `${COOKIE}=${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
}
const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;
const errOf = (r: Resp) => String(r.body.error ?? '');

// ── 桩:查余额按 mid、建单 / 查单按 order_no ─────────────────────────────────────────
const stub = { balances: new Map<string, string>(), orders: new Map<string, { no: string }>() };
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
          stub.orders.set(orderNo, { no });
          return send({ code: 200, message: 'OK', data: { no, order_no: orderNo, url: 'https://stub.example.com/cashier/x' } });
        }
        // 本脚本不跑逐笔复核(D05),不该有人来查单;真来了就回「查无此单」,不回成功。
        if (req.url === '/api/v3/deposits/query') return send({ code: 10117, message: '订单不存在' });
        if (req.url === '/api/v3/balance') {
          const bal = stub.balances.get(mid);
          if (bal === undefined) return send({ code: 10001, message: '商户号不存在' });
          return send({ code: 200, message: 'OK', data: { mid, balance: bal, available_balance: '0.01', sign: 'stub' } });
        }
        send({ code: -9999, message: 'unknown path' });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` }));
  });
}

const D = (n: number) => `2026-07-${String(n).padStart(2, '0')}`;
const at = (day: string, hhmm = '12:00') => new Date(`${day}T${hhmm}:00+08:00`);

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);
  process.env.SGPAY_E2E_ALLOW_LOCAL = '1';
  const stamp = Date.now();
  const { server, base } = await startStub();

  const allTenantIds: string[] = [];
  const midOf = new Map<string, string>();
  const users = new Map<string, string[]>();
  let userSeq = 0;
  const mkTenant = async (tag: string) => {
    const mid = `t10e${tag}${stamp}`;
    const t = await prisma.tenant.create({
      data: {
        slug: `e2e-t10e-${tag}-${stamp}`, name: `T10e 商户出金 E2E · ${tag}`, status: 'ACTIVE',
        config: {
          timezone: 0,
          fiatPay: {
            sgpay: {
              enabled: true, apiBase: base, mid, apiKey: encryptSecret(API_KEY), signKey: encryptSecret(SIGN_KEY),
              rates: { CNY: '7.20' }, callbackIps: [],
              channels: [{ code: 'alipay', name: '支付宝', enabled: true, minCny: '1.00', maxCny: '10000.00' }],
            },
          },
        },
      },
    });
    trackTenant(t.id); // 建完立刻登记,别等到用完
    allTenantIds.push(t.id);
    midOf.set(t.id, mid);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await prisma.user.create({ data: { tenantId: t.id, username: `t10e-${tag}-${i}-${stamp}`, passwordHash: 'x'.repeat(60) } })).id);
    users.set(t.id, ids);
    return t;
  };
  let opSeq = 0;
  const seedOperator = async (t: Tenant, perms: string[], tag: string) => {
    const s = `${stamp}-${++opSeq}`;
    const role = await prisma.adminRole.create({ data: { tenantId: t.id, name: `t10e-${tag}-${s}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId: t.id, email: `t10e-${tag}-${s}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T10e ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  };

  async function mkOrder(t: Tenant): Promise<DepositOrder> {
    const ids = users.get(t.id)!;
    return (await createSgpayOrder({ tenantId: t.id, userId: ids[userSeq++ % ids.length], gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' })).order;
  }
  /** 真实回调入账(实付 100.00 · 手续费 1.00 → 净额 99.00),再把 creditedAt 挪到模拟时刻。 */
  async function credit(t: Tenant, when: Date) {
    const order = await mkOrder(t);
    const no = stub.orders.get(order.id)?.no ?? `SG${order.id.slice(-10)}`;
    const data: Record<string, unknown> = {
      mid: midOf.get(t.id), no, order_no: order.id, amount: order.requestedAmount, actual_amount: '100.00', fee: '1.00',
      created_time: 1745122142, deposit_time: 1745122200, notify_time: 1745122206, status: 'succeeded', payer_name: '张友', orig_amount: order.requestedAmount,
    };
    const res = await paymentsPost(new Request('http://e2e.local/api/integrations/payments/sgpay', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 200, message: 'OK', data: { ...data, sign: sgpaySign(data, SIGN_KEY) } }),
    }), { params: { channel: 'sgpay' } });
    if (res.status !== 200) throw new Error(`回调入账失败 ${res.status}`);
    await prisma.depositOrder.update({ where: { id: order.id }, data: { creditedAt: when } });
  }
  const setBalance = (t: Tenant, yuan: string) => stub.balances.set(midOf.get(t.id)!, yuan);
  const sweep = (t: Tenant, day: string) => runFiatBalanceReconSweep(at(day, '00:31'), { onlyTenantIds: [t.id] });
  const downOf = (t: Tenant, day: string) => prisma.reconException.findUnique({
    where: { tenantId_dedupeKey: { tenantId: t.id, dedupeKey: d06DedupeKey('balance_down', CH, day) } },
  });
  const excCount = (t: Tenant) => prisma.reconException.count({ where: { tenantId: t.id, dimension: 'D06' } });
  const regByRef = (t: Tenant, ref: string) => prisma.merchantWithdrawalRegistration.findMany({ where: { tenantId: t.id, externalRef: ref }, orderBy: { createdAt: 'asc' } });
  async function moneySnapshot(tenantId: string) {
    const [journals, bal, orders] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId } }),
      prisma.account.aggregate({ where: { tenantId }, _sum: { balance: true } }),
      prisma.depositOrder.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, status: true, creditedUsdCents: true, creditedAt: true } }),
    ]);
    return j({ journals, bal: bal._sum.balance, orders });
  }
  const register = (token: string, ref: string, withdrawnAt: Date, amount = '500.00', extra: Record<string, unknown> = {}) =>
    call(token, '/api/admin/reconciliation/fiat/merchant-withdrawals', { channel: CH, amount, currency: 'CNY', withdrawnAt: withdrawnAt.toISOString(), externalRef: ref, note: 'E2E', ...extra });
  const approve = (token: string, id: string) => call(token, '/api/admin/approvals', { action: 'approve', id });
  const reject = (token: string, id: string) => call(token, '/api/admin/approvals', { action: 'reject', id, reason: 'E2E 驳回' });
  const approvalIdOf = (r: Resp) => String(dataOf(r).approvalId ?? '');

  try {
    // ── 桩承重入参 ─────────────────────────────────────────────────────────────────
    const TP = await mkTenant('p');
    const rtP = sgpayRuntime(await prisma.tenant.findUniqueOrThrow({ where: { id: TP.id } }))!;
    const probe = await sgpayQueryBalance(rtP); // 这个租户的 mid 从没在桩里登记余额
    check('桩 余额桩按 mid 取:喂一个桩不认识的商户号 → 对方拒绝(10001),不是 0', probe.code === 10001 && probe.data === undefined, j({ code: probe.code }));

    // ══ ① 先证明测量工具是对的 ══════════════════════════════════════════════════════
    console.log('① 两笔入账 + 对方按「净额 − 500.00」变化:不登记 → 恰好 1 张 balance_down、差额 500.00;登记并批准 → 一致、零建单');
    const TA = await mkTenant('a');
    const TB = await mkTenant('b');
    const subA = await seedOperator(TA, ['recon.manage'], 'sub');
    const apA = await seedOperator(TA, ['approvals.review'], 'ap');
    const apA2 = await seedOperator(TA, ['approvals.review'], 'ap2');
    const selfA = await seedOperator(TA, ['recon.manage', 'approvals.review'], 'self');
    const noPermA = await seedOperator(TA, ['deposits.review'], 'noperm');
    const subB = await seedOperator(TB, ['recon.manage', 'approvals.review'], 'subB');
    const apB = await seedOperator(TB, ['approvals.review'], 'apB');

    setBalance(TA, '1000.00');
    await credit(TA, at(D(1), '00:00')); // 快照之前入账:不属于窗口 D1(只让租户「用过这个通道」)
    await sweep(TA, D(1));
    await credit(TA, at(D(1), '09:00'));
    await credit(TA, at(D(1), '10:00'));
    setBalance(TA, '698.00'); // 1000 + 198 − 500
    // ④ 的一半:租户 B 同一通道、同一时段登记并批准了 500.00 —— 不许进 A 的窗口。
    const rB = await register(subB.token, `B-${stamp}`, at(D(1), '15:00'));
    const apBRes = await approve(apB.token, approvalIdOf(rB));
    check('①前置 租户 B 的登记已生效(用来证 B 的出金不影响 A)', rB.status === 200 && apBRes.status === 200 && (await regByRef(TB, `B-${stamp}`))[0]?.status === 'CONFIRMED', `${rB.status} ${apBRes.status} ${errOf(apBRes)}`);
    await sweep(TA, D(2));
    await sweep(TA, D(3));
    const exA1 = await downOf(TA, D(1));
    check('①a 不登记:窗口 D1 恰好 1 张 balance_down,差额 = 500.00(读库)', (await excCount(TA)) === 1 && exA1?.diffMinor === 50_000n && exA1.diffUnit === 'CNY', j({ n: await excCount(TA), diff: exA1?.diffMinor }));
    check('④d 租户 B 已生效的 500.00 没有进 A 的窗口(A 照样建单)', exA1 !== null);

    await credit(TA, at(D(3), '09:00'));
    await credit(TA, at(D(3), '10:00'));
    setBalance(TA, '396.00'); // 698 + 198 − 500
    const money0 = await moneySnapshot(TA.id);
    const rA = await register(subA.token, `A-ok-${stamp}`, at(D(3), '15:00'));
    check('①b 登记提交:200 + pending(已提交审批)', rA.status === 200 && dataOf(rA).pending === true && approvalIdOf(rA) !== '', j(rA.body));
    const inbox = await call(apA.token, '/api/admin/approvals?tab=inbox');
    const inboxRows = ((dataOf(inbox).rows ?? []) as { id: string; actionKey: string; summary?: { text?: string } }[]);
    const inboxRow = inboxRows.find((r) => r.id === approvalIdOf(rA));
    check('①c 审批中心「待我审」里出现这一单,摘要写明金额与单号,出金时刻按租户时区(本租户 UTC+0)写', inboxRow?.actionKey === 'recon.merchantWithdrawalRegister' && /500\.00/.test(j(inboxRow)) && j(inboxRow).includes(`A-ok-${stamp}`)
      && j(inboxRow).includes(`出金时刻 ${D(3)} 07:00(UTC+0)`), j(inboxRow).slice(0, 300));
    const apRes = await approve(apA.token, approvalIdOf(rA));
    const rowA = (await regByRef(TA, `A-ok-${stamp}`))[0];
    check('①d 另一个操作员批准 → 登记已生效', apRes.status === 200 && dataOf(apRes).status === 'APPROVED' && rowA?.status === 'CONFIRMED' && rowA.confirmedAt !== null, `${j(apRes.body)} ${rowA?.status}`);
    await sweep(TA, D(4));
    const runD3 = await prisma.reconRun.findFirst({ where: { tenantId: TA.id, dimension: `D06:${CH}`, windowDate: D(3) }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });
    check('①e 登记并批准的窗口 D3:一致、不建单(结论行写明扣了出金)', runD3?.consistentCount === 1 && runD3.pendingCount === 0 && /商户出金/.test(runD3.unresolvableReason ?? '') && (await excCount(TA)) === 1 && (await downOf(TA, D(3))) === null, j(runD3));
    const page = await call(subA.token, `/api/admin/reconciliation/fiat/runs?dimension=D06&channel=${CH}&from=${D(3)}&to=${D(3)}`);
    const pageRow = ((dataOf(page).rows ?? []) as { windowDate: string; balance?: { merchantWithdrawnMinor?: string | null; diffMinor?: string | null } }[]).find((r) => r.windowDate === D(3));
    check('①f 页面接口:窗口 D3「已登记出金」= 500.00,差额 = 0', pageRow?.balance?.merchantWithdrawnMinor === '50000' && pageRow.balance.diffMinor === '0', j(pageRow?.balance));
    const listA = await call(subA.token, `/api/admin/reconciliation/fiat/merchant-withdrawals?channel=${CH}`);
    const listRows = (dataOf(listA).rows ?? []) as { externalRef: string; status: string }[];
    check('①g 登记列表(本租户本通道):这一笔显示「已生效」', listRows.some((r) => r.externalRef === `A-ok-${stamp}` && r.status === 'CONFIRMED'), j(listRows));

    // ══ ⑦ 不动钱 ═══════════════════════════════════════════════════════════════════
    const money1 = await moneySnapshot(TA.id);
    check('⑦ 登记 / 审批 / 判定前后:A 的分录条数、余额合计、订单状态与入账时刻逐一不变', money0 === money1);

    // ══ ② 只提交不批 / 被驳回 → 照样建单 ═══════════════════════════════════════════════
    console.log('② 待批的 / 被驳回的登记不算');
    const TC = await mkTenant('c');
    const subC = await seedOperator(TC, ['recon.manage'], 'subC');
    const apC = await seedOperator(TC, ['approvals.review'], 'apC');
    setBalance(TC, '1000.00');
    await credit(TC, at(D(1), '00:00'));
    await sweep(TC, D(1));
    await credit(TC, at(D(1), '09:00'));
    await credit(TC, at(D(1), '10:00'));
    setBalance(TC, '698.00');
    const refPending = `C-pend-${stamp}`;
    const rPend = await register(subC.token, refPending, at(D(1), '15:00'));
    await sweep(TC, D(2));
    await sweep(TC, D(3));
    check('②a 只提交、不批准 → 窗口 D1 照样建 balance_down,差额 500.00', rPend.status === 200 && (await downOf(TC, D(1)))?.diffMinor === 50_000n, `${rPend.status}`);
    await credit(TC, at(D(3), '09:00'));
    await credit(TC, at(D(3), '10:00'));
    setBalance(TC, '396.00');
    const refRej = `C-rej-${stamp}`;
    const rRej = await register(subC.token, refRej, at(D(3), '15:00'));
    const rejRes = await reject(apC.token, approvalIdOf(rRej));
    await sweep(TC, D(4));
    await sweep(TC, D(5));
    check('②b 被驳回 → 窗口 D3 照样建 balance_down,差额 500.00', rejRes.status === 200 && (await downOf(TC, D(3)))?.diffMinor === 50_000n, `${rejRes.status} ${errOf(rejRes)}`);

    // ══ ③ 同单号 ═══════════════════════════════════════════════════════════════════
    console.log('③ 同单号:待批 409 · 驳回后可重登(旧行作废)· 已生效 409 · 孤行');
    const again1 = await register(subC.token, refPending, at(D(1), '15:00'));
    check('③a 待批时同单号再登 → 409,原因可读', again1.status === 409 && /等审批/.test(errOf(again1)), `${again1.status} ${errOf(again1)}`);
    const again2 = await register(subC.token, refRej, at(D(3), '15:00'));
    const rejRows = await regByRef(TC, refRej);
    check('③b 驳回后同单号再登 → 成功,旧行 VOID 且占位清空,新行待批',
      again2.status === 200 && rejRows.length === 2 && rejRows[0].status === 'VOID' && rejRows[0].activeExternalRef === null && rejRows[1].status === 'PENDING' && rejRows[1].activeExternalRef === refRej,
      `${again2.status} ${errOf(again2)} ${j(rejRows.map((r) => [r.status, r.activeExternalRef]))}`);
    const listC = await call(subC.token, `/api/admin/reconciliation/fiat/merchant-withdrawals?channel=${CH}&pageSize=50`);
    const listCRows = (dataOf(listC).rows ?? []) as { externalRef: string; status: string }[];
    check('③b′ 列表:旧行显示「已作废」、待批的显示「待批」', listCRows.some((r) => r.externalRef === refRej && r.status === 'VOID') && listCRows.some((r) => r.externalRef === refPending && r.status === 'PENDING'), j(listCRows));
    const ap2 = await approve(apC.token, approvalIdOf(again2));
    const again3 = await register(subC.token, refRej, at(D(3), '15:00'));
    check('③c 已生效后同单号再登 → 409', ap2.status === 200 && again3.status === 409 && /已登记并生效/.test(errOf(again3)), `${ap2.status} ${again3.status} ${errOf(again3)}`);

    // 孤行:插了登记行、提交审批前进程没了(直接调服务层插行,不提交审批)。
    const refOrphan = `C-orphan-${stamp}`;
    const orphan = await insertRegistration({
      tenantId: TC.id, channel: CH, amountMinor: 1_00n, currency: 'CNY', withdrawnAt: at(D(20)), externalRef: refOrphan, note: null,
      operatorId: subC.op.id, operatorLabel: subC.op.email,
    });
    const o1 = await register(subC.token, refOrphan, at(D(20)), '1.00');
    check('③d 孤行宽限期内同单号再登 → 409「正在提交」(连点两次不作废前一次)', o1.status === 409 && /正在提交/.test(errOf(o1)), `${o1.status} ${errOf(o1)}`);
    await prisma.merchantWithdrawalRegistration.update({ where: { id: orphan.id }, data: { createdAt: new Date(Date.now() - ORPHAN_GRACE_MS - 1_000) } });
    const o2 = await register(subC.token, refOrphan, at(D(20)), '1.00');
    const orphanRows = await regByRef(TC, refOrphan);
    check('③e 插行后提交审批失败(孤行)→ 过了宽限期同单号仍能重登,孤行 VOID',
      o2.status === 200 && orphanRows.find((r) => r.id === orphan.id)?.status === 'VOID' && orphanRows.filter((r) => r.status === 'PENDING').length === 1,
      `${o2.status} ${errOf(o2)} ${j(orphanRows.map((r) => r.status))}`);
    const refFail = `C-subfail-${stamp}`;
    let thrown = '';
    try {
      await registerMerchantWithdrawal(
        { tenantId: TC.id, channel: CH, amountMinor: 1_00n, currency: 'CNY', withdrawnAt: at(D(20)), externalRef: refFail, note: null, operatorId: subC.op.id, operatorLabel: subC.op.email },
        { submit: async () => { throw new Error('E2E 模拟:提交审批中途失败'); } },
      );
    } catch (e) { thrown = e instanceof Error ? e.message : String(e); }
    const failRows = await regByRef(TC, refFail);
    const o3 = await register(subC.token, refFail, at(D(20)), '1.00');
    check('③f 提交审批失败 → 原错误抛出、刚插的行当场 VOID,同单号立刻可重登',
      thrown.includes('模拟') && failRows.length === 1 && failRows[0].status === 'VOID' && failRows[0].activeExternalRef === null && o3.status === 200,
      `${thrown} ${j(failRows.map((r) => r.status))} ${o3.status} ${errOf(o3)}`);

    // ══ ④ 权限 ═════════════════════════════════════════════════════════════════════
    console.log('④ 权限与租户隔离');
    const u1 = await register('', `A-anon-${stamp}`, at(D(20)));
    const u2 = await call(null, `/api/admin/reconciliation/fiat/merchant-withdrawals?channel=${CH}`);
    check('④a 未登录:提交与列表都 401', u1.status === 401 && u2.status === 401, `${u1.status} ${u2.status}`);
    const n1 = await register(noPermA.token, `A-noperm-${stamp}`, at(D(20)));
    const n2 = await call(noPermA.token, `/api/admin/reconciliation/fiat/merchant-withdrawals?channel=${CH}`);
    check('④b 没有 recon.manage:提交与列表都 403,且没有落行', n1.status === 403 && n2.status === 403 && (await regByRef(TA, `A-noperm-${stamp}`)).length === 0, `${n1.status} ${n2.status}`);
    const selfRef = `A-self-${stamp}`;
    const s1 = await register(selfA.token, selfRef, at(D(20)));
    const s2 = await approve(selfA.token, approvalIdOf(s1));
    check('④c 提交人批自己提交的 → 被拒,登记仍待批', s1.status === 200 && s2.status !== 200 && (await regByRef(TA, selfRef))[0]?.status === 'PENDING', `${s2.status} ${errOf(s2)}`);
    const bList = await call(subB.token, `/api/admin/reconciliation/fiat/merchant-withdrawals?channel=${CH}&pageSize=50`);
    const bRows = (dataOf(bList).rows ?? []) as { externalRef: string }[];
    check('④e 租户 B 的列表里只有 B 自己的登记(看不到 A 的)', bList.status === 200 && bRows.length === 1 && bRows[0].externalRef === `B-${stamp}`, j(bRows));
    const bApprove = await approve(apB.token, approvalIdOf(s1));
    check('④f 租户 B 的审批人批 A 的审批单 → 查无此单,A 的登记仍待批', bApprove.status === 404 && (await regByRef(TA, selfRef))[0]?.status === 'PENDING', `${bApprove.status} ${errOf(bApprove)}`);

    // ══ ⑤ 校验 ═════════════════════════════════════════════════════════════════════
    console.log('⑤ 校验:400 且原因可读');
    const v1 = await register(subA.token, `A-v1-${stamp}`, at(D(20)), '0');
    const v2 = await register(subA.token, `A-v2-${stamp}`, at(D(20)), '-5.00');
    const v3 = await register(subA.token, `A-v3-${stamp}`, at(D(20)), '5.00', { currency: 'USD' });
    const v4 = await register(subA.token, '', at(D(20)), '5.00');
    const v5 = await call(subA.token, '/api/admin/reconciliation/fiat/merchant-withdrawals', { channel: CH, amount: '5.00', currency: 'CNY', withdrawnAt: at(D(20)).toISOString() });
    const v6 = await register(subA.token, `A-v6-${stamp}`, at(D(20)), 'abc');
    check('⑤a 金额 0 / 负数 → 400「出金金额必须大于 0」', v1.status === 400 && v2.status === 400 && errOf(v1) === '出金金额必须大于 0' && errOf(v2) === '出金金额必须大于 0', `${errOf(v1)} | ${errOf(v2)}`);
    check('⑤b 币种与该通道余额快照不一致 → 400,点名两个币种', v3.status === 400 && /USD/.test(errOf(v3)) && /CNY/.test(errOf(v3)), errOf(v3));
    check('⑤c 单号为空 / 缺单号字段 → 400「请填写通道侧的出金单号」', v4.status === 400 && v5.status === 400 && errOf(v4) === '请填写通道侧的出金单号' && errOf(v5) === '请填写通道侧的出金单号', `${errOf(v4)} | ${errOf(v5)}`);
    check('⑤d 金额格式错 → 400,原因可读', v6.status === 400 && /格式不对/.test(errOf(v6)), errOf(v6));
    check('⑤e 被拒的都没有落行', (await prisma.merchantWithdrawalRegistration.count({ where: { tenantId: TA.id, externalRef: { in: [1, 2, 3, 6].map((n) => `A-v${n}-${stamp}`) } } })) === 0);

    // ══ ⑥ 晚登记(PO 定 A)════════════════════════════════════════════════════════════
    console.log('⑥ 晚登记:已有 balance_down → 登记并批准 → 一人关单;合计不等仍要复核');
    const moneyBeforeLate = await moneySnapshot(TA.id);
    const lateRef = `A-late-${stamp}`;
    const late = await register(subA.token, lateRef, at(D(1), '15:00'));
    const lateAp = await approve(apA.token, approvalIdOf(late));
    const close1 = await call(subA.token, `/api/admin/reconciliation/exceptions/${exA1!.id}/close`, { reason: 'REGISTERED_MERCHANT_WITHDRAWAL', note: 'E2E 晚登记' });
    const exA1After = await prisma.reconException.findUniqueOrThrow({ where: { id: exA1!.id } });
    const closeNote = await prisma.reconExceptionNote.findFirst({ where: { exceptionId: exA1!.id, body: { contains: '关闭' } }, orderBy: { createdAt: 'desc' } });
    check('⑥a 登记合计 = 差额 → 「登记为商户出金」一人关单成功(不进复核),备注带登记单号',
      lateAp.status === 200 && close1.status === 200 && dataOf(close1).pending !== true && exA1After.status === 'CLOSED' && exA1After.closeReason === 'REGISTERED_MERCHANT_WITHDRAWAL' && (closeNote?.body ?? '').includes(lateRef),
      `${close1.status} ${j(close1.body)} ${exA1After.status} ${closeNote?.body ?? ''}`);
    const exC1 = await downOf(TC, D(1));
    const c400 = await register(subC.token, `C-400-${stamp}`, at(D(1), '16:00'), '400.00');
    await approve(apC.token, approvalIdOf(c400));
    const close2 = await call(subC.token, `/api/admin/reconciliation/exceptions/${exC1!.id}/close`, { reason: 'REGISTERED_MERCHANT_WITHDRAWAL', note: 'E2E 合计不等' });
    const exC1After = await prisma.reconException.findUniqueOrThrow({ where: { id: exC1!.id } });
    check('⑥b 已生效登记合计 400.00 ≠ 差额 500.00(待批的那笔不算)→ 仍转复核', close2.status === 200 && dataOf(close2).pending === true && exC1After.status === 'PENDING_REVIEW', `${j(close2.body)} ${exC1After.status}`);
    check('⑥c 晚登记与关单不动钱', moneyBeforeLate === (await moneySnapshot(TA.id)));

    // ══ 并发:两个批准人同时批同一笔,连跑两轮 ══════════════════════════════════════════
    for (const round of [1, 2]) {
      const ref = `A-conc${round}-${stamp}`;
      const r = await register(subA.token, ref, at('2026-06-01'), '1.00');
      const [x, y] = await Promise.all([approve(apA.token, approvalIdOf(r)), approve(apA2.token, approvalIdOf(r))]);
      const rows = await regByRef(TA, ref);
      const ap = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalIdOf(r) } });
      const confirmedAudits = await prisma.auditLog.count({ where: { tenantId: TA.id, action: 'recon.merchantWithdrawal.confirmed', targetId: rows[0]?.id } });
      const oks = [x, y].filter((z) => z.status === 200 && dataOf(z).status === 'APPROVED').length;
      check(`并发第 ${round} 轮 两个批准人同时批:恰好 1 个批成,登记只翻一次 CONFIRMED,审批单 APPROVED,生效审计 1 条`,
        oks === 1 && rows.length === 1 && rows[0].status === 'CONFIRMED' && ap.status === 'APPROVED' && confirmedAudits === 1,
        j({ codes: [x.status, y.status], errs: [errOf(x), errOf(y)], row: rows[0]?.status, ap: ap.status, confirmedAudits }));
      // 执行层:绕开审批内核的行锁,直接让同一登记被执行两次(模拟两次执行撞在一起)。
      const ref2 = `A-concx${round}-${stamp}`;
      await register(subA.token, ref2, at('2026-06-01'), '1.00');
      const row2 = (await regByRef(TA, ref2))[0];
      const settled = await Promise.allSettled([
        confirmRegistration({ tenantId: TA.id, registrationId: row2.id, actorLabel: 'E2E' }),
        confirmRegistration({ tenantId: TA.id, registrationId: row2.id, actorLabel: 'E2E' }),
      ]);
      const after2 = (await regByRef(TA, ref2))[0];
      const audits2 = await prisma.auditLog.count({ where: { tenantId: TA.id, action: 'recon.merchantWithdrawal.confirmed', targetId: row2.id } });
      const rejected = settled.filter((s) => s.status === 'rejected').map((s) => (s as PromiseRejectedResult).reason instanceof Error ? ((s as PromiseRejectedResult).reason as Error).message : '');
      check(`并发第 ${round} 轮′ 执行层:同一登记被执行两次 → 只翻一次(另一次抛业务错),生效审计 1 条`,
        settled.filter((s) => s.status === 'fulfilled').length === 1 && rejected.length === 1 && /不是待批/.test(rejected[0]) && after2.status === 'CONFIRMED' && audits2 === 1,
        j({ settled: settled.map((s) => s.status), rejected, row: after2.status, audits2 }));
    }
    const voidRow = (await regByRef(TC, refRej))[0];
    let voidErr = '';
    try { await confirmRegistration({ tenantId: TC.id, registrationId: voidRow.id, actorLabel: 'E2E' }); } catch (e) { voidErr = e instanceof Error ? e.message : String(e); }
    check('执行层 已作废让位的旧行被执行 → 抛业务错、仍是 VOID(不会把作废行翻成生效、多扣一笔)',
      voidRow.status === 'VOID' && /不是待批/.test(voidErr) && (await prisma.merchantWithdrawalRegistration.findUniqueOrThrow({ where: { id: voidRow.id } })).status === 'VOID',
      `${voidRow.status} ${voidErr}`);

    // ══ 收尾 ═════════════════════════════════════════════════════════════════════
    console.log('收尾:删除夹具数据并回查残留');
    await purgeTenants(allTenantIds);
    const left = {
      registrations: await prisma.merchantWithdrawalRegistration.count({ where: { tenantId: { in: allTenantIds } } }),
      approvals: await prisma.approvalRequest.count({ where: { tenantId: { in: allTenantIds } } }),
      exceptions: await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } }),
      runs: await prisma.reconRun.count({ where: { tenantId: { in: allTenantIds } } }),
      snapshots: await prisma.channelBalanceSnapshot.count({ where: { tenantId: { in: allTenantIds } } }),
      orders: await prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } }),
      journals: await prisma.journalEntry.count({ where: { tenantId: { in: allTenantIds } } }),
      audits: await prisma.auditLog.count({ where: { tenantId: { in: allTenantIds } } }),
      tenants: await prisma.tenant.count({ where: { id: { in: allTenantIds } } }),
    };
    check('收尾 九张表回查为 0', Object.values(left).every((n) => n === 0), j(left));
    const rest = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
    check('收尾 按删除计划逐表回查(全部带 tenantId 的表 + 松引用孤儿)为 0', rest.length === 0, j(rest));
  } finally {
    server.close();
  }
  console.log(failed ? '\n❌ 有断言失败' : '\n✅ 全部断言通过');
  process.exitCode = failed;
}

runE2E(main, 'T10e 商户出金登记 E2E');
