// SGPay 法币充值 E2E(PRD v3 §4/§8;task-03)。betting_test 专用。
// 运行:DATABASE_URL=<betting_test> npx tsx scripts/e2e-fiat-sgpay.ts
//
// 打桩方案(PRD §8,照 e2e-llm.ts 先例):脚本内起本地 SGPay stub,把租户配置的
// api 域名指向它 —— 真的走「域名可配 → 客户端读配置 → 出站」整条路;出站闸的逃生口
// `SGPAY_E2E_ALLOW_LOCAL` 只放行回环地址,并**单独一条断言**验证不开开关时闸还在。
// 回调走真实路由处理器(import route 的 POST),mock↔sgpay 互斥在 HTTP 语义层验证。

import assert from 'node:assert/strict';
import http from 'node:http';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';
import { encryptSecret } from '../src/lib/secretBox';
import { fixtureTenant, fixtureUser } from './e2eFixture';
import { createSgpayOrder, retrySgpayOrder, createDepositOrder, DepositError } from '../src/lib/deposits';
import { saveSgpayConfig, FiatPayConfigError, sgpayPlayerChannels } from '../src/lib/fiatPay';
import { sgpaySign } from '../src/lib/sgpaySign';
import { sgpayVerify } from '../src/lib/sgpaySign';
import { pollSgpayOrders } from '../src/lib/sgpayPoll';
import { recordedArrival } from '../src/lib/sgpaySpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { getUserBalance } from '../src/lib/ledger';
import { listAdminDeposits } from '../src/lib/adminDepositList';
import { POST as paymentsPost } from '../src/app/api/integrations/payments/[channel]/route';
import { MOCK_FIAT_DISABLED_MESSAGE } from '../src/lib/mockFiat';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const API_KEY = 'e2e-sgpay-api-key-0001';
const SIGN_KEY = 'e2e-sgpay-sign-key-0002';
const MID = 'e2emid9001';
const RATE = '7.20';
const MOCK_SECRET = 'e2e-payment-webhook-secret';
/** 查询接口响应里的付款人(联调 P8):实测键名是文档没列的 `pay_name`,与回调的 `payer_name` 不同。 */
const QUERY_PAYER = '李付款';

/** 后台充值详情「付款人」那一格读到的值 —— 走后台真实读侧,不直接翻 metadata。 */
async function adminPayerName(tenantId: string, orderId: string): Promise<string | null | undefined> {
  const res = await listAdminDeposits({ tenantFilter: { tenantId }, q: orderId });
  const row = res.orders.find((o) => o.id === orderId) as { sgpay?: { payerName: string | null } } | undefined;
  return row?.sgpay?.payerName;
}

let passed = 0;
function ok(name: string) { passed += 1; console.log(`  ✓ ${name}`); }

// ── stub:可编程的假 SGPay ────────────────────────────────────────────────
type CreateMode = 'url' | 'card' | '10105' | 'reject' | 'http500' | 'hangup';
const stub = {
  createMode: 'url' as CreateMode,
  /** 下单**应答之前**先跑一段(FP-06:HTTP 往返期间回调先到账的确定性复现)。 */
  createHook: null as null | ((orderNo: string) => Promise<void>),
  queryCode: 200,
  queryStatus: 'succeeded',
  queryActual: '720.00',
  seenAuth: '',
  seenSignOk: false,
  createCount: 0,
  queryCount: 0,
};
function startStub(): Promise<{ server: http.Server; base: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => void (async () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        stub.seenAuth = String(req.headers.authorization ?? '');
        stub.seenSignOk = sgpayVerify(body, SIGN_KEY); // stub 用真验签验我方客户端的签名
        const send = (o: unknown, status = 200) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(o));
        };
        if (req.url === '/api/v3/deposits') {
          stub.createCount += 1;
          if (stub.createHook) await stub.createHook(String(body.order_no));
          if (stub.createMode === 'http500') return send({}, 500);
          // 一个字节都不回、直接掐掉连接 = 网络错(fetch 抛,不是 HTTP 状态码)。
          // 它和 http500 一起构成 lastSubmitError 的**两个档位** —— 只测 500 的话,
          // 写 `e.status` 与写 `e.reason` 都可能凑出一个数字,分不开。
          if (stub.createMode === 'hangup') return req.socket.destroy();
          if (stub.createMode === 'reject') return send({ code: 10107, message: '未匹配到可用渠道' });
          if (stub.createMode === '10105') return send({ code: 10105, message: '订单已存在' });
          const no = `SG${String(body.order_no).slice(-8)}`;
          if (stub.createMode === 'card') {
            return send({ code: 200, message: 'OK', data: { no, order_no: body.order_no, cardNo: '6222020200112233', cardName: '张收款', bankName: '工商银行', pay_amount: '720.23', qrCodeUrl: 'https://stub.example.com/qr.png' } });
          }
          return send({ code: 200, message: 'OK', data: { no, order_no: body.order_no, url: 'https://stub.example.com/cashier/x' } });
        }
        if (req.url === '/api/v3/deposits/query') {
          stub.queryCount += 1;
          if (stub.queryCode !== 200) return send({ code: stub.queryCode, message: `err ${stub.queryCode}` });
          // `pay_name`:文档字段表没有,而真 SGPay 会返回(联调 P8)。此前这里照文档造、没有它,
          // 于是「轮询入账没读付款人」这个缺陷在 E2E 里结构上不可能被看见。
          return send({ code: 200, message: 'OK', data: { mid: MID, no: `SGQ${String(body.order_no).slice(-6)}`, order_no: body.order_no, amount: '720.00', actual_amount: stub.queryActual, fee: '4.50', status: stub.queryStatus, pay_name: QUERY_PAYER } });
        }
        if (req.url === '/api/v3/balance') {
          return send({ code: 200, message: 'OK', data: { balance: '999.00', available_balance: '990.00', poll_interval: 2 } });
        }
        send({ code: -9999, message: 'unknown path' });
      })());
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, base: `http://127.0.0.1:${addr.port}` });
    });
  });
}

// ── 回调构造:签名用真算法(与 SGPay 同一形状)────────────────────────────
function callbackBody(data: Record<string, unknown>, signKey = SIGN_KEY): string {
  return JSON.stringify({ code: 200, message: 'OK', data: { ...data, sign: sgpaySign(data, signKey) } });
}
async function postSgpayCallback(body: string, headers: Record<string, string> = {}): Promise<Response> {
  const req = new Request('http://e2e.local/api/integrations/payments/sgpay', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
  });
  return paymentsPost(req, { params: { channel: 'sgpay' } });
}
async function postMockCallback(payload: Record<string, unknown>, channel = 'mock-fiat-bank'): Promise<Response> {
  const req = new Request(`http://e2e.local/api/integrations/payments/${channel}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-secret': MOCK_SECRET }, body: JSON.stringify(payload),
  });
  return paymentsPost(req, { params: { channel } });
}

async function cleanup(tenantId: string) {
  await prisma.depositOrder.deleteMany({ where: { tenantId, channel: 'sgpay' } });
  await prisma.tenant.deleteMany({ where: { slug: 'e2e-sgpay-midtaken' } });
  // 审计与站内告警也是本脚本造的 —— 不清的话每跑一次就往共享夹具里堆一批,
  // 下一个按「新增了几条」断言的用例会被顶红,而它的报错指向完全无关的地方
  // (2026-08-12 e2e-acquisition 顶红 e2e-profile 那次的形态)。
  await prisma.auditLog.deleteMany({ where: { tenantId, action: { startsWith: 'sgpay.' } } });
  await prisma.notification.deleteMany({ where: { tenantId, senderLabel: '法币支付' } });
  // 2026-09-28 T10b:金额不符 / 二次到账入账当场就建 D05 差错单(键挂在本脚本的 SGPay 单上)——订单上面已删,
  // 单子与它的时间线笔记、建单审计也要一起清,否则共享夹具租户每跑一次多 2 张孤儿差错单。
  const excIds = (await prisma.reconException.findMany({
    where: { tenantId, OR: [{ dedupeKey: { startsWith: 'D05:amount_diff:order:' } }, { dedupeKey: { startsWith: 'D05:ours_missing:order:' } }] },
    select: { id: true },
  })).map((e) => e.id);
  if (excIds.length > 0) {
    await prisma.reconExceptionNote.deleteMany({ where: { tenantId, exceptionId: { in: excIds } } });
    await prisma.auditLog.deleteMany({ where: { tenantId, targetId: { in: excIds } } });
    await prisma.reconException.deleteMany({ where: { tenantId, id: { in: excIds } } });
  }
}


/** 腾出「每用户在途 CREATED ≤3」的额度:把已经验完的在途单标成 EXPIRED(不删,后面还要查)。 */
async function clearInflight(tenantId: string) {
  await prisma.depositOrder.updateMany({ where: { tenantId, channel: 'sgpay', status: 'CREATED' }, data: { status: 'EXPIRED' } });
}

async function main() {
  // 库名闸在模块顶层(`assertTestDb()`,共享实现 + `dbScriptScopes.ts` 登记表 + `test/testDbGate.test.ts`)。
  // 2026-09-12 汇流:远端那条线在这里手写过同一道闸,两套并存已收敛成上面那一处。
  process.env.PAYMENT_WEBHOOK_SECRET = MOCK_SECRET;
  // 模拟法币通道默认关(T18):本脚本要验的是它开着时「旧路径行为不变」(⑦),所以显式打开;
  // ⑦ʹ 再关掉验拒绝,验完必须放回去(下面 finally 之前没有别的读它的用例,但别留给下一段)。
  process.env.ENABLE_MOCK_FIAT = '1';

  const tenant = await fixtureTenant();
  const alice = await fixtureUser('alice');
  // ⑯⑰ 用 bob 建单:alice 在上面已经用掉十来张单,而下单日上限是**每用户** 20 张。
  // 新用例挤在同一个人身上,将来某天会红在「今日下单次数已达上限」上,
  // 而那句报错跟真缺陷毫无关系(共享夹具那类误红的老形态)。
  const bob = await fixtureUser('bob');
  await cleanup(tenant.id);
  const { server, base } = await startStub();

  const plantConfig = (patch: Record<string, unknown> = {}) => updateTenantConfig(tenant.id, (cfg) => {
    // E2E 直接种运行时配置(绕过 saveSgpayConfig 的域名闸 —— 那道闸要求真域名形状,
    // 本地 stub 走 sgpay.ts 出站处的 SGPAY_E2E_ALLOW_LOCAL 逃生口;saveSgpayConfig
    // 自身的校验在下面单独测)。
    cfg.fiatPay = { sgpay: {
      enabled: true, apiBase: base, mid: MID,
      apiKey: encryptSecret(API_KEY), signKey: encryptSecret(SIGN_KEY),
      rates: { CNY: RATE },
      channels: [{ code: 'alipay', name: '支付宝', enabled: true, minCny: '10.00', maxCny: '10000.00' }],
      callbackIps: [],
      ...patch,
    } };
  });

  try {
    // ── ① 出站闸在场(不开逃生口,本地地址必须被拒)——e2e-llm 先例的那条独立断言 ──
    delete process.env.SGPAY_E2E_ALLOW_LOCAL;
    await plantConfig();
    await assert.rejects(
      () => createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' }),
      /https|公网|回环/,
    );
    ok('出站闸在场:不开 SGPAY_E2E_ALLOW_LOCAL 时本地 stub 被拒');
    // 闸在 HTTP 提交时抛(它同时护着轮询那条路),建单行已落库 —— 清掉这张僵尸单,
    // 别让它占后面「在途 ≤3」测试的额度
    await prisma.depositOrder.deleteMany({ where: { tenantId: tenant.id, channel: 'sgpay' } });
    process.env.SGPAY_E2E_ALLOW_LOCAL = '1';

    // ── ② saveSgpayConfig 校验(启用前置 + 持续校验 + mid 撞号)────────────────
    await assert.rejects(
      () => saveSgpayConfig(tenant.id, { enabled: true, apiBase: 'https://sgpay.example.com', mid: MID, apiKey: 'k1234567', signKey: 'k2345678', rateCny: RATE, channels: [], callbackIps: [] }),
      (e: unknown) => e instanceof FiatPayConfigError && /至少/.test((e as Error).message),
    );
    ok('启用校验:零通道开不了(逐项点名)');
    await assert.rejects(
      () => saveSgpayConfig(tenant.id, { enabled: true, apiBase: 'https://sgpay.example.com', mid: MID, apiKey: 'k1234567', signKey: 'k2345678', rateCny: '', channels: [{ code: 'alipay', name: '支付宝', enabled: true, minCny: '10.00', maxCny: '100.00' }], callbackIps: [] }),
      /牌价/,
    );
    ok('启用校验:缺牌价开不了(Q7 的配置侧)');
    const other = await prisma.tenant.create({ data: { slug: 'e2e-sgpay-midtaken', name: 'mid撞号夹具', config: { fiatPay: { sgpay: { mid: MID } } } } });
    await assert.rejects(
      () => saveSgpayConfig(tenant.id, { enabled: false, apiBase: 'https://sgpay.example.com', mid: MID, rateCny: RATE, channels: [], callbackIps: [] }),
      /已被租户/,
    );
    ok('mid 全平台唯一:两租户同商户号被拒(资金混账防线)');
    await prisma.tenant.delete({ where: { id: other.id } });
    // 「启用后持续校验」:先合法启用,再试图关掉唯一通道保存 → 拒
    await saveSgpayConfig(tenant.id, { enabled: true, apiBase: 'https://sgpay.example.com', mid: MID, apiKey: 'k1234567', signKey: 'k2345678', rateCny: RATE, channels: [{ code: 'alipay', name: '支付宝', enabled: true, minCny: '10.00', maxCny: '10000.00' }], callbackIps: [] });
    await assert.rejects(
      () => saveSgpayConfig(tenant.id, { enabled: true, apiBase: 'https://sgpay.example.com', mid: MID, rateCny: RATE, channels: [{ code: 'alipay', name: '支付宝', enabled: false, minCny: '10.00', maxCny: '10000.00' }], callbackIps: [] }),
      /至少/,
    );
    ok('启用后持续校验:关掉唯一通道的保存被拒(不变量不破)');

    // ── ③ 建单:url 型 / card 型 / 锁牌价 / stub 真验我方签名 ────────────────
    await plantConfig(); // 指回 stub
    const t2 = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
    assert.equal(sgpayPlayerChannels(t2).length, 1);
    ok('玩家通道清单:启用后可见(未启用为空已由 fail-closed 组覆盖)');

    stub.createMode = 'url';
    const r1 = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '720.00', ip: '1.2.3.4', host: 'e2e.local' });
    assert.equal(r1.order.status, 'CREATED');
    assert.equal(r1.payForm?.url, 'https://stub.example.com/cashier/x');
    assert.equal(r1.order.externalId, `${MID}:SG${r1.order.id.slice(-8)}`);
    const m1 = r1.order.metadata as Record<string, unknown>;
    assert.equal(m1.lockedRate, RATE);
    assert.equal(m1.lockedUsdCents, '10000'); // ¥720 @7.20 = $100.00
    assert.ok(Math.abs(r1.order.fxRate - 1 / 7.2) < 1e-9);
    assert.equal(stub.seenAuth, `api-key ${API_KEY}`);
    assert.ok(stub.seenSignOk, 'stub 用真验签验我方下单签名');
    ok('建单 url 型:表单/externalId(mid 命名空间)/锁牌价/签名/认证头全对');

    stub.createMode = 'card';
    const r2 = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '720.00', ip: '1.2.3.4', host: 'e2e.local' });
    assert.equal(r2.payForm?.cardNo, '6222020200112233');
    assert.equal(r2.payForm?.payAmount, '720.23');
    ok('建单指引型:卡号/pay_amount 表单(按字段判形态,D4)');

    // ── ④ 建单 fail-closed 集 ────────────────────────────────────────────────
    await assert.rejects(() => createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'wechat_qr', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' }), /未开放/);
    await assert.rejects(() => createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '9.99', ip: '1.2.3.4', host: 'e2e.local' }), /限额/);
    await assert.rejects(() => createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.005', ip: '1.2.3.4', host: 'e2e.local' }), /金额格式/);
    await assert.rejects(() => createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.00', ip: null, host: 'e2e.local' }), /IP/);
    ok('fail-closed:通道关/超限/三位小数/无 IP 全拒且提示明确');
    await plantConfig({ rates: {} });
    await assert.rejects(() => createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' }), /牌价/);
    ok('fail-closed:牌价未配拒绝建单,不回退静态汇率(Q7)');
    await plantConfig();
    // 在途 ≤3:上面已有 2 张 CREATED,再建 1 张 = 3,第 4 张拒
    stub.createMode = 'url';
    await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '720.00', ip: '1.2.3.4', host: 'e2e.local' });
    await assert.rejects(() => createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' }), /未支付/);
    ok('滥用闸:每用户在途 CREATED ≤3,第 4 张被拒');

    // ── ⑤ 回调入账:成功 / 重放 ×5 / 锁牌价含 fxRate / mid 归一 ─────────────
    const order = r1.order;
    const balBefore = await getUserBalance(alice.id, tenant.id, 'USD');
    const cbData = {
      mid: MID,
      no: `SG${order.id.slice(-8)}`, order_no: order.id,
      amount: '720.00', actual_amount: '720.00', fee: '4.50',
      created_time: 1745122142, deposit_time: 1745122200, notify_time: 1745122206,
      status: 'succeeded', payer_name: '张友', orig_amount: '720.00',
    };
    const res1 = await postSgpayCallback(callbackBody(cbData));
    assert.equal(res1.status, 200);
    assert.equal(await res1.text(), 'ok');
    assert.match(res1.headers.get('content-type') ?? '', /text\/plain/);
    let fresh = await prisma.depositOrder.findUniqueOrThrow({ where: { id: order.id } });
    assert.equal(fresh.status, 'CREDITED');
    assert.equal(fresh.creditedUsdCents, 10000n); // 720/7.20 = $100.00
    assert.equal(fresh.reconStatus, 'NOT_REQUIRED');
    assert.ok(Math.abs(fresh.fxRate - 1 / 7.2) < 1e-9, 'fxRate 保持建单锁定值,未被静态汇率覆写(580 行覆写点)');
    const credit = (fresh.metadata as Record<string, unknown>).sgpayCredit as Record<string, unknown>;
    assert.equal(credit.fee, '4.50');
    assert.equal((credit.snapshot as Record<string, unknown>).sign, undefined, '快照剔除 sign');
    const balAfter = await getUserBalance(alice.id, tenant.id, 'USD');
    assert.equal(balAfter - balBefore, 10000n);
    ok('回调 succeeded:纯文本 ok 应答 · 按锁定牌价入账 · fxRate 不覆写 · 快照剔 sign');
    assert.equal(await adminPayerName(tenant.id, order.id), '张友',
      '回调入账的单,后台「付款人」读不到 payer_name —— 两个键名都认时把回调这一半弄丢了');
    ok('P8:回调入账的单,后台详情「付款人」= 回调的 payer_name');

    for (let i = 0; i < 5; i++) await postSgpayCallback(callbackBody(cbData));
    assert.equal(await getUserBalance(alice.id, tenant.id, 'USD'), balAfter);
    const anchors = await prisma.journalEntry.count({ where: { tenantId: tenant.id, idempotencyKey: `deposit:credit:${order.id}` } });
    assert.equal(anchors, 1);
    ok('回调重放 ×5:只入账一次(锁行 + 幂等锚)');

    // 锁牌价:改牌价后,老单入账仍按建单时的 7.20
    await plantConfig({ rates: { CNY: '8.00' } });
    const order2 = r2.order;
    const cb2 = { ...cbData, no: `SG${order2.id.slice(-8)}`, order_no: order2.id };
    await postSgpayCallback(callbackBody(cb2));
    const fresh2 = await prisma.depositOrder.findUniqueOrThrow({ where: { id: order2.id } });
    assert.equal(fresh2.creditedUsdCents, 10000n, '仍按 7.20 入账,不受改价影响');
    assert.ok(Math.abs(fresh2.fxRate - 1 / 7.2) < 1e-9);
    ok('锁牌价:建单后改牌价不影响在途单(D3),断言连 fxRate 一起钉');
    await plantConfig();

    // ── ⑥ 金额不符 / 缺实付 / 错签 / mid 归一 ────────────────────────────────
    stub.createMode = 'url';
    const r3 = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '720.00', ip: '1.2.3.4', host: 'e2e.local' });
    const cb3 = { ...cbData, no: 'SGx3', order_no: r3.order.id, actual_amount: '719.50' };
    await postSgpayCallback(callbackBody(cb3));
    const fresh3 = await prisma.depositOrder.findUniqueOrThrow({ where: { id: r3.order.id } });
    assert.equal(fresh3.status, 'CREDITED');
    assert.equal(fresh3.reconStatus, 'MISMATCH');
    assert.equal(fresh3.creditedUsdCents, (71950n * 10000n) / 72000n, '按实付入账(Q1)');
    // FP-01:玩家页上那三行字读的就是这两样。此前实付额**根本没落库**,
    // 页面结构上取不到,于是恒显示下单额与按下单额算的「预计到账」。
    assert.equal(recordedArrival(fresh3.metadata as Record<string, unknown>)?.receivedAmount, '719.50',
      '实付额没落库 —— 玩家页只能退回去显示下单额(FP-01 的根因)');
    ok('金额不符:按 actual_amount 自动入账 + reconStatus=MISMATCH 可筛 + 实付额落库(FP-01)');

    const r4 = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' });
    const noActual: Record<string, unknown> = { ...cbData, no: 'SGx4', order_no: r4.order.id };
    delete noActual.actual_amount;
    const resNA = await postSgpayCallback(callbackBody(noActual));
    assert.equal(resNA.status, 400);
    assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: r4.order.id } })).status, 'CREATED');
    ok('缺 actual_amount:拒绝入账(fail-closed,不回退下单额)');

    const badSign = JSON.stringify({ code: 200, message: 'OK', data: { ...noActual, actual_amount: '100.00', sign: 'AAAAAAAAAAAAAAAAAAAAAAAAAAA=' } });
    const resBad = await postSgpayCallback(badSign);
    assert.equal(resBad.status, 400);
    const badAudits = await prisma.auditLog.count({ where: { tenantId: tenant.id, action: 'sgpay.callback.badSign' } });
    assert.ok(badAudits >= 1, '验签失败写审计');
    ok('错签:400(让 SGPay 重发,Q8)+ 审计留痕');

    // 数字形态的 mid(文档字段表标 Number)也要过归一比对
    const cbNum = { ...cbData, mid: Number(MID.replace(/\D/g, '')) || 9001, no: 'SGx4', order_no: r4.order.id, actual_amount: '100.00' };
    // 归一化只在 mid 串等值时放行;此处配置 mid 是字符串 'e2emid9001',数字形态必然不等 → 应拒
    const resMid = await postSgpayCallback(callbackBody(cbNum));
    assert.equal(resMid.status, 400);
    ok('mid 不匹配被拒(归一化比对本身由单测覆盖两向相等)');

    // ── ⑦ mock↔sgpay 双向互斥 + 旧路径回归 ──────────────────────────────────
    const resMock = await postMockCallback({ event: 'fiat_received', orderId: r4.order.id, amount: '99999.00' });
    assert.equal(resMock.status, 403);
    assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: r4.order.id } })).status, 'CREATED');
    ok('互斥①:mock 秘钥打 sgpay 单被拒(不能绕过验签与锁定牌价)');

    const mockOrder = await createDepositOrder({ tenantId: tenant.id, userId: alice.id, currency: 'CNY', amount: '100.00' });
    const resSgOnMock = await postSgpayCallback(callbackBody({ ...cbData, no: 'x', order_no: mockOrder.order.id, actual_amount: '100.00' }));
    assert.equal(resSgOnMock.status, 400);
    ok('互斥②:sgpay 验签回调动不了 mock 单');

    const balB4Mock = await getUserBalance(alice.id, tenant.id, 'USD');
    const resOld = await postMockCallback({ event: 'fiat_received', orderId: mockOrder.order.id, amount: '100.00', currency: 'CNY' });
    assert.equal(resOld.status, 200);
    const mockFresh = await prisma.depositOrder.findUniqueOrThrow({ where: { id: mockOrder.order.id } });
    assert.equal(mockFresh.status, 'CREDITED');
    assert.ok(Math.abs(mockFresh.fxRate - 0.14) < 1e-9, 'mock 路径仍走静态汇率(旧路径行为不变)');
    assert.equal(await getUserBalance(alice.id, tenant.id, 'USD') - balB4Mock, 1400n, 'mock 按 usdRate 0.14 入账');
    ok('旧路径回归:mock 法币建单→回调→入账行为与改前一致(PRD 红线)');

    // ── ⑦ʹ 模拟通道生产闸关着(T18,PRD §3.8):建不出模拟单、模拟回调一律 404、SGPay 照常 ──
    // 目标单先在**开着**时建好 —— 关着时回调它,证明 404 不是因为「单不存在」;
    // 密钥用对的与用错的各打一次,两者都必须是 404(错密钥回 401 = 泄露「这里有个验签的口子」)。
    {
      const target = await createDepositOrder({ tenantId: tenant.id, userId: alice.id, currency: 'CNY', amount: '100.00' });
      const ordersBefore = await prisma.depositOrder.count({ where: { tenantId: tenant.id } });
      const balBefore = await getUserBalance(alice.id, tenant.id, 'USD');
      const postMockWith = (secret: string | null) => paymentsPost(new Request('http://e2e.local/api/integrations/payments/mock-fiat-bank', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(secret === null ? {} : { 'x-webhook-secret': secret }) },
        body: JSON.stringify({ event: 'fiat_received', orderId: target.order.id, amount: '99999.00', currency: 'CNY' }),
      }), { params: { channel: 'mock-fiat-bank' } });
      const offValues: Array<string | undefined> = ['', '0', 'true', undefined]; // 只有 '1' 算开
      try {
        for (const v of offValues) {
          if (v === undefined) delete process.env.ENABLE_MOCK_FIAT; else process.env.ENABLE_MOCK_FIAT = v;
          const label = `ENABLE_MOCK_FIAT=${v === undefined ? '(未设置)' : `'${v}'`}`;

          const err = await createDepositOrder({ tenantId: tenant.id, userId: alice.id, currency: 'CNY', amount: '100.00' }).then(() => null, (e: unknown) => e);
          assert.ok(err instanceof DepositError, `${label}:建模拟单应抛 DepositError(业务拒绝,不是 500),实为 ${String(err)}`);
          assert.equal((err as Error).message, MOCK_FIAT_DISABLED_MESSAGE, `${label}:拒绝文案要说出下一步`);
          assert.doesNotMatch((err as Error).message, /mock|ENABLE_|环境变量/i, '玩家可见文案不许露内部名词');
          assert.equal(await prisma.depositOrder.count({ where: { tenantId: tenant.id } }), ordersBefore, `${label}:关着时库里不许多出订单`);

          for (const [what, secret] of [['对密钥', MOCK_SECRET], ['错密钥', 'wrong-secret'], ['没带密钥', null]] as const) {
            const r = await postMockWith(secret);
            assert.equal(r.status, 404, `${label}:模拟回调(${what})应 404,实为 ${r.status}`);
          }
          const tgt = await prisma.depositOrder.findUniqueOrThrow({ where: { id: target.order.id } });
          assert.equal(tgt.status, 'CREATED', `${label}:404 之后目标单必须仍是 CREATED(一分没入)`);
          assert.equal(await getUserBalance(alice.id, tenant.id, 'USD'), balBefore, `${label}:余额不许动`);
        }
        ok('T18 闸关着(未设置 / 空串 / 0 / true 四种写法都算关):建模拟单被拒且不落库;模拟回调对密钥 / 错密钥 / 无密钥一律 404,目标单一分未入');

        // SGPay 两态都照常:关着时建单 → 验签回调 → 入账,一条不受影响
        delete process.env.ENABLE_MOCK_FIAT;
        const rOff = await createSgpayOrder({ tenantId: tenant.id, userId: bob.id, gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' });
        const resOff = await postSgpayCallback(callbackBody({ ...cbData, no: 'SGxOff', order_no: rOff.order.id, amount: '100.00', actual_amount: '100.00' }));
        assert.equal(resOff.status, 200, '关着时 SGPay 回调不许被 404 闸挡住');
        assert.equal(await resOff.text(), 'ok');
        assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: rOff.order.id } })).status, 'CREDITED');
        ok('T18 闸关着:SGPay 建单 + 验签回调 + 入账照常(不受模拟通道开关影响)');
      } finally {
        process.env.ENABLE_MOCK_FIAT = '1';
        await prisma.depositOrder.deleteMany({ where: { id: target.order.id, status: 'CREATED' } });
      }
    }

    // ── ⑧ 终态与迟到回调(顺序化等价)────────────────────────────────────────
    const cbFail = { mid: MID, order_no: r3.order.id, status: 'failed', amount: '720.00', actual_amount: '0' };
    const resF = await postSgpayCallback(callbackBody(cbFail));
    assert.equal(await resF.text(), 'ok');
    assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: r3.order.id } })).status, 'CREDITED');
    ok('条件更新(顺序化):failed 回调打在已 CREDITED 单上不覆盖状态');

    // FAILED → succeeded 照入 · EXPIRED → succeeded 照入(钱已实付不拒收)
    await postSgpayCallback(callbackBody({ mid: MID, order_no: r4.order.id, status: 'failed', amount: '100.00', actual_amount: '0' }));
    assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: r4.order.id } })).status, 'FAILED');
    await postSgpayCallback(callbackBody({ ...cbData, no: 'SGx4b', order_no: r4.order.id, amount: '100.00', actual_amount: '100.00' }));
    const lateOk = await prisma.depositOrder.findUniqueOrThrow({ where: { id: r4.order.id } });
    assert.equal(lateOk.status, 'CREDITED');
    assert.equal(lateOk.creditedUsdCents, (10000n * 10000n) / 72000n);
    ok('FAILED 后 succeeded 迟到回调照入账');

    stub.createMode = 'url';
    const r5 = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' });
    await prisma.depositOrder.update({ where: { id: r5.order.id }, data: { status: 'EXPIRED' } });
    await postSgpayCallback(callbackBody({ ...cbData, no: 'SGx5', order_no: r5.order.id, amount: '100.00', actual_amount: '100.00' }));
    assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: r5.order.id } })).status, 'CREDITED');
    ok('EXPIRED 后迟到回调照入账(放弃线不弃钱)');

    // ── ⑨ 跨租户:B 的密钥验不过 A 的单 ─────────────────────────────────────
    const r6 = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' });
    const resX = await postSgpayCallback(callbackBody({ ...cbData, no: 'SGx6', order_no: r6.order.id, amount: '100.00', actual_amount: '100.00' }, 'another-tenant-sign-key'));
    assert.equal(resX.status, 400);
    assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: r6.order.id } })).status, 'CREATED');
    ok('隔离:别家签名密钥签出的回调验不过本租户的单');

    // ── ⑩ 兜底轮询:入账 / 10117 不黄 / 退避 / 全失败黄 ─────────────────────
    await prisma.depositOrder.update({ where: { id: r6.order.id }, data: { createdAt: new Date(Date.now() - 6 * 60 * 1000) } });
    stub.queryCode = 200; stub.queryStatus = 'succeeded'; stub.queryActual = '100.00';
    const sum1 = await pollSgpayOrders(new Date());
    assert.ok(sum1.credited >= 1, `轮询入账 credited=${sum1.credited}`);
    assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: r6.order.id } })).status, 'CREDITED');
    assert.equal(DEGRADED_OF['sgpay-order-poll'](sum1 as unknown as Record<string, unknown>), null, '正常轮不黄');
    ok('轮询:反查 succeeded → 同一入账函数入账;正常轮不触发降级');
    assert.equal(await adminPayerName(tenant.id, r6.order.id), QUERY_PAYER,
      '轮询入账的单,后台「付款人」是空的 —— 查询接口的付款人键名是 pay_name(不是回调的 payer_name),轮询入账没读它(联调 P8)');
    ok('P8:轮询补进来的单,后台详情「付款人」= 查询响应的 pay_name');

    stub.createMode = 'url';
    const r7 = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' });
    await prisma.depositOrder.update({ where: { id: r7.order.id }, data: { createdAt: new Date(Date.now() - 6 * 60 * 1000) } });
    stub.queryCode = 10117;
    const sum2 = await pollSgpayOrders(new Date());
    assert.ok(sum2.notFound >= 1);
    assert.equal(sum2.errors, 0, '10117 不计失败');
    assert.equal(DEGRADED_OF['sgpay-order-poll'](sum2 as unknown as Record<string, unknown>), null, '10117 不黄(正常的不许黄)');
    const meta7 = (await prisma.depositOrder.findUniqueOrThrow({ where: { id: r7.order.id } })).metadata as Record<string, unknown>;
    assert.ok(typeof meta7.nextPollAt === 'string' && Date.parse(meta7.nextPollAt as string) > Date.now(), '退避已写入');
    ok('轮询:10117 = 正常态(不标 FAILED、不黄)+ 逐单退避生效');

    // 全失败黄:让 stub 对查询回 500;r7 还在扫描面(先清退避)
    await prisma.depositOrder.update({ where: { id: r7.order.id }, data: { metadata: { gateway: 'alipay', lockedRate: RATE } } });
    stub.queryCode = -9999; // 未知错误码 → errors 分支
    const sum3 = await pollSgpayOrders(new Date());
    assert.ok(sum3.scanned >= 1 && sum3.errors === sum3.scanned);
    assert.match(DEGRADED_OF['sgpay-order-poll'](sum3 as unknown as Record<string, unknown>) ?? '', /全部查询失败/);
    ok('轮询:整轮全失败 → 降级黄灯(兜底失效要有人看见)');


    // ── ⑪ 入账被拒要叫人(FP-02)────────────────────────────────────────────
    // 玩家真付了钱、SGPay 也报了成功,但报文我方读不了 → 正确地拒绝入账,
    // 而此前**零主动信号**:审计 1 条(没有中文标签)、站内信 0 条,2 小时后
    // 单子被标 EXPIRED 退出兜底轮询扫描面,信号永久归零、钱留在 SGPay。
    stub.createMode = 'url';
    const rBlocked = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' });
    const notesBefore = await prisma.notification.count({ where: { tenantId: tenant.id, audience: 'OPERATORS', senderLabel: '法币支付' } });
    const rejBefore = await prisma.auditLog.count({ where: { tenantId: tenant.id, action: 'sgpay.callback.creditRejected' } });
    const balBeforeRej = await getUserBalance(alice.id, tenant.id, 'USD');
    // 确定性触发:¥0.05 @7.20 换算后 floor 到 0 分 → fail-closed 的第四条出口
    const resRej = await postSgpayCallback(callbackBody({ ...cbData, no: 'SGblk', order_no: rBlocked.order.id, amount: '100.00', actual_amount: '0.05' }));
    assert.equal(resRej.status, 400, '拒绝入账仍要回非 ok(让 SGPay 重发,那是修复窗口)');
    const blocked = await prisma.depositOrder.findUniqueOrThrow({ where: { id: rBlocked.order.id } });
    assert.equal(blocked.status, 'CREATED', '被拒的单不许入账');
    assert.equal(await getUserBalance(alice.id, tenant.id, 'USD'), balBeforeRej, '被拒的单不许动余额');
    assert.equal(await prisma.auditLog.count({ where: { tenantId: tenant.id, action: 'sgpay.callback.creditRejected' } }) - rejBefore, 1);
    assert.equal(
      await prisma.notification.count({ where: { tenantId: tenant.id, audience: 'OPERATORS', senderLabel: '法币支付' } }) - notesBefore, 1,
      '入账被拒没有发站内告警 —— 只写审计不算「叫人」,那正是 FP-02 本身',
    );
    // 玩家页据此把「到账后会自动入账」换成「需人工处理」(对这张单前者是假话)
    const blockedMeta = (blocked.metadata as Record<string, unknown>).creditBlocked as Record<string, unknown> | undefined;
    assert.ok(blockedMeta && typeof blockedMeta.reason === 'string', '订单上没留 creditBlocked,玩家页与后台都看不出它卡在哪');
    assert.equal(blockedMeta!.via, 'webhook');
    ok('FP-02:入账被拒 → 审计 + 站内告警运营 + 订单标 creditBlocked(此前站内信 = 0)');

    // 同一张单重发同一条被拒回调:告警 10 分钟去重,审计仍逐条留(排查要看得到次数)
    await postSgpayCallback(callbackBody({ ...cbData, no: 'SGblk', order_no: rBlocked.order.id, amount: '100.00', actual_amount: '0.05' }));
    assert.equal(
      await prisma.notification.count({ where: { tenantId: tenant.id, audience: 'OPERATORS', senderLabel: '法币支付' } }) - notesBefore, 1,
      'SGPay 共重发 5 次,每次都发一条站内信的话运营会关掉这个通道',
    );
    ok('FP-02:同一张单的重发告警按订单 10 分钟去重(不刷屏)');

    await clearInflight(tenant.id); // 腾出在途额度(上面几组留了 CREATED 单)
    // ── ⑫ 同一张单第二次到账(FP-03)────────────────────────────────────────
    // PO 2026-09-04 裁定:同一订单号不能二次付款 —— 不该发生的事真发生了,
    // 静默吞掉就等于唯一一次发现机会也没了。仍然**不重复入账**。
    stub.createMode = 'url';
    const rDup = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '720.00', ip: '1.2.3.4', host: 'e2e.local' });
    const firstCb = { ...cbData, no: 'SGdup-a', order_no: rDup.order.id, amount: '720.00', actual_amount: '720.00' };
    assert.equal((await postSgpayCallback(callbackBody(firstCb))).status, 200);
    const balAfterFirst = await getUserBalance(alice.id, tenant.id, 'USD');
    const dupAuditBefore = await prisma.auditLog.count({ where: { tenantId: tenant.id, action: 'sgpay.callback.duplicateArrival' } });
    const dupNotesBefore = await prisma.notification.count({ where: { tenantId: tenant.id, audience: 'OPERATORS', senderLabel: '法币支付' } });

    // (a) 同号同额重发 = SGPay 正常重试:**不许**当成二次到账(误报会让这条信号没人看)
    for (let i = 0; i < 3; i++) await postSgpayCallback(callbackBody(firstCb));
    assert.equal(await prisma.auditLog.count({ where: { tenantId: tenant.id, action: 'sgpay.callback.duplicateArrival' } }), dupAuditBefore,
      '同号同额的正常重发被报成二次到账了 —— 正常的不许黄');
    assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: rDup.order.id } })).reconStatus, 'NOT_REQUIRED');
    ok('FP-03:同号同额重发 = 正常重试,不留痕不告警(正常的不许黄)');

    // (b) 不同单号 + 不同金额(探针 S3 的原场景):仍不入账,但必须留痕 + 叫人 + 可筛
    const resDup = await postSgpayCallback(callbackBody({ ...cbData, no: 'SGdup-b', order_no: rDup.order.id, amount: '360.00', actual_amount: '360.00' }));
    assert.equal(resDup.status, 200, '仍向 SGPay 受理(重发帮不上忙),但不能只回 ok 就完');
    assert.equal(await getUserBalance(alice.id, tenant.id, 'USD'), balAfterFirst, '二次到账绝不许重复入账');
    const dupFresh = await prisma.depositOrder.findUniqueOrThrow({ where: { id: rDup.order.id } });
    assert.equal(dupFresh.reconStatus, 'MISMATCH', '二次到账没标成可筛的差额单,运营找不到它');
    assert.equal(
      await prisma.auditLog.count({ where: { tenantId: tenant.id, action: 'sgpay.callback.duplicateArrival' } }) - dupAuditBefore, 1,
      '二次到账没留审计 —— 这正是探针 S3 实测到的「新增审计 0」',
    );
    assert.equal(
      await prisma.notification.count({ where: { tenantId: tenant.id, audience: 'OPERATORS', senderLabel: '法币支付' } }) - dupNotesBefore, 1,
      '二次到账没有告警运营',
    );
    const dups = (dupFresh.metadata as Record<string, unknown>).sgpayDuplicates as Array<Record<string, unknown>> | undefined;
    assert.ok(Array.isArray(dups) && dups.length === 1, '订单上没留下这笔多出来的到账');
    assert.match(String(dups![0].diff), /SGdup-a/);
    assert.match(String(dups![0].diff), /SGdup-b/);
    assert.match(String(dups![0].diff), /360\.00/);
    // 首次的入账证据不许被这次覆盖(后台抽屉那几格全靠它)
    assert.equal(recordedArrival(dupFresh.metadata as Record<string, unknown>)?.providerNo, 'SGdup-a');
    assert.equal(recordedArrival(dupFresh.metadata as Record<string, unknown>)?.receivedAmount, '720.00');
    ok('FP-03:二次到账不入账,但审计 + 告警 + 标 MISMATCH + 订单留痕(此前三项全为 0)');

    await clearInflight(tenant.id); // 腾出在途额度(上面几组留了 CREATED 单)
    // ── ⑬ 建单往返期间回调先到账,入账证据不许被回写抹掉(FP-06)──────────────
    // 探针 S4 的确定性形状:stub 在 /api/v3/deposits 的处理里**先打一发成功回调**再回包。
    // 丢的是对账证据(实付/手续费/付款人/单号/回调快照),而状态、余额、账本全对 ——
    // 失败形态完全静默,只有点进后台抽屉看见一排「—」才会发现。
    stub.createMode = 'url';
    stub.createHook = async (orderNo) => {
      await postSgpayCallback(callbackBody({
        ...cbData, no: 'SGrace', order_no: orderNo, amount: '720.00', actual_amount: '720.00',
      }));
    };
    const rRace = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '720.00', ip: '1.2.3.4', host: 'e2e.local' });
    stub.createHook = null;
    const raceFresh = await prisma.depositOrder.findUniqueOrThrow({ where: { id: rRace.order.id } });
    const raceMeta = raceFresh.metadata as Record<string, unknown>;
    assert.equal(raceFresh.status, 'CREDITED', '前置:回调确实在下单应答之前入了账,否则这一组什么也没验');
    assert.ok(raceMeta.sgpayCredit, '建单回写把回调刚写进去的入账证据整包抹掉了(FP-06)');
    assert.equal(recordedArrival(raceMeta)?.providerNo, 'SGrace');
    assert.ok(raceMeta.payForm, '锁内读改写不能反过来丢掉本次要写的支付表单');
    ok('FP-06:建单往返期间回调先到账 —— 入账证据与支付表单并存,谁也不盖谁');

    // ── ⑭ 回调四条拒绝分支一致过限流(FP-08)────────────────────────────────
    // 商户号那条排在**验签之前**,不需要任何签名就能到达(知道任一有效订单号即可)。
    // 此前它是四条里唯一不过限流的,而且另外三条过限流的位置在写审计**之后** ——
    // 于是「限流」只换了应答码,AuditLog 照灌不误。
    // 每轮用一个本轮独有的来源 IP:限流是数据库固定窗口(10 分钟),
    // 复用固定 IP 会让第二次跑这个脚本时第一发就 429。
    const t = Math.floor(Date.now() / 1000);
    const probeIp = `10.255.${(t >> 8) & 255}.${t & 255}`;
    const midBody = callbackBody({ ...cbData, mid: 'not-our-mid', no: 'SGmid', order_no: rDup.order.id, actual_amount: '1.00' });
    const midAuditBefore = await prisma.auditLog.count({ where: { tenantId: tenant.id, action: 'sgpay.callback.midMismatch' } });
    let rejected400 = 0; let first429 = -1;
    for (let i = 0; i < 40 && first429 < 0; i++) {
      const r = await postSgpayCallback(midBody, { 'x-real-ip': probeIp });
      if (r.status === 429) first429 = i; else { assert.equal(r.status, 400); rejected400 += 1; }
    }
    assert.ok(first429 > 0, `商户号不匹配这条分支不过限流(打了 40 发都没有 429)`);
    const midAuditAfter = await prisma.auditLog.count({ where: { tenantId: tenant.id, action: 'sgpay.callback.midMismatch' } });
    assert.equal(midAuditAfter - midAuditBefore, rejected400,
      '被限流的那一发仍然写了审计 —— 限流排在 writeAudit 之后就是这个形态,审计灌水挡不住');
    await postSgpayCallback(midBody, { 'x-real-ip': probeIp });
    assert.equal(await prisma.auditLog.count({ where: { tenantId: tenant.id, action: 'sgpay.callback.midMismatch' } }), midAuditAfter,
      '限流开始之后审计还在长');
    ok(`FP-08:商户号不匹配过限流,且审计写入被封顶(第 ${first429 + 1} 发起 429)`);

    await clearInflight(tenant.id); // 腾出在途额度,同时把上面几组的 CREATED 单移出轮询扫描面
    // ── ⑮ 轮询反查回来但入账被拒:同样要叫人(FP-02 接线)────────────────────
    // ⑪ 验的是**回调**那条路。轮询这条此前只有源码级断言(`test/fiatDepositSignals.test.ts`
    // 「FP-02 轮询路径」切出 DepositError 分支 grep `markFiatCreditRejected(`)——
    // 而源码守卫只能证明这个符号出现过,永远证明不了它此刻被正确接上了(纪律 ②⁗)。
    // 函数写对、接错地方,故障形态一模一样:卡单零信号。所以这一组跑**真实的
    // pollSgpayOrders**,触发因与 ⑪ 用同一种(¥0.05 @7.20 → floor 到 0 分 → fail-closed),
    // 两条路才好对照。四条断言各钉各的,不合并成「至少有一样发生了」(纪律 ②⁷)。
    stub.createMode = 'url';
    const rPollBlk = await createSgpayOrder({ tenantId: tenant.id, userId: alice.id, gateway: 'alipay', amountCny: '100.00', ip: '1.2.3.4', host: 'e2e.local' });
    await prisma.depositOrder.update({ where: { id: rPollBlk.order.id }, data: { createdAt: new Date(Date.now() - 6 * 60 * 1000) } });
    const pbNotesBefore = await prisma.notification.count({ where: { tenantId: tenant.id, audience: 'OPERATORS', senderLabel: '法币支付' } });
    const pbBalBefore = await getUserBalance(alice.id, tenant.id, 'USD');
    const pbQueriesBefore = stub.queryCount;
    stub.queryCode = 200; stub.queryStatus = 'succeeded'; stub.queryActual = '0.05';
    const sumPb = await pollSgpayOrders(new Date());
    // 前置:这一轮真的向 SGPay 反查过 —— 没走到那一行的话下面四条全是空转(纪律 ②‴)
    assert.ok(stub.queryCount > pbQueriesBefore, '前置:轮询根本没发出反查,这一组什么也没验');

    // ① 订单上留痕,且 `via` 把两条路分得开
    const pbFresh = await prisma.depositOrder.findUniqueOrThrow({ where: { id: rPollBlk.order.id } });
    const pbBlocked = (pbFresh.metadata as Record<string, unknown>).creditBlocked as Record<string, unknown> | undefined;
    assert.ok(pbBlocked && typeof pbBlocked.reason === 'string', '轮询入账被拒没在订单上留 creditBlocked,玩家页与后台都看不出它卡在哪');
    assert.equal(pbBlocked!.via, 'poll', 'via 是两条路唯一的区分位;标成 webhook 的话回调那条的留痕能让这一组误绿');

    // ② 站内告警真发出来了,且没人读过(「只写审计不算叫人」正是 FP-02 本身)
    assert.equal(
      await prisma.notification.count({ where: { tenantId: tenant.id, audience: 'OPERATORS', senderLabel: '法币支付' } }) - pbNotesBefore, 1,
      '轮询里入账被拒没有发站内告警 —— 只写审计不算「叫人」',
    );
    const pbNote = await prisma.notification.findFirstOrThrow({ where: { tenantId: tenant.id, audience: 'OPERATORS', senderLabel: '法币支付' }, orderBy: { createdAt: 'desc' } });
    assert.match(pbNote.title, /充值卡单/, '发出来的不是「卡单需人工处理」那条(法币支付这个标签下还有反查配置病等别的告警)');
    assert.ok(pbNote.body.includes(rPollBlk.order.id), '告警正文没写是哪张单,运营拿着它找不到人');
    assert.equal(await prisma.notificationRead.count({ where: { notificationId: pbNote.id } }), 0, '告警一出生就是已读,运营的未读角标不会亮');

    // ③ 审计按订单号查得到,且记下了是哪条路拒的
    const pbAudits = await prisma.auditLog.findMany({ where: { tenantId: tenant.id, action: 'sgpay.callback.creditRejected', targetId: rPollBlk.order.id } });
    assert.equal(pbAudits.length, 1, '轮询入账被拒没留审计 —— 排查时按订单号查不到');
    assert.equal((pbAudits[0].metadata as Record<string, unknown>).via, 'poll', '审计里没记是哪条路拒的');

    // ④ 叫了人,但钱一分没发 —— 「叫人叫了钱也发了」比不叫更糟
    assert.ok(sumPb.errors >= 1, `入账被拒要计进本轮失败数(errors=${sumPb.errors})`);
    assert.equal(pbFresh.status, 'CREATED', '被拒的单不许入账');
    assert.equal(await getUserBalance(alice.id, tenant.id, 'USD'), pbBalBefore, '被拒的单不许动余额');
    ok('FP-02 轮询路径:反查回来但入账被拒 → 审计 + 站内告警 + 订单留痕,via=poll(此前只有源码级断言)');


    await clearInflight(tenant.id);
    // ── ⑯ 建单三条错误分支 + 玩家重试(FP-09)────────────────────────────────
    // stub 早就把 `'http500'` / `'10105'` / `'reject'` 三种形态写好了,而**一次都没被
    // 赋值过** —— 于是玩家侧三个失败态与 `retrySgpayOrder` 整个函数在 28 组里零覆盖。
    // 此前唯一的守卫是 `test/depositFiatFlow.test.ts`「六态齐」的 `order.retryable`,
    // 那是**源码结构断言**:它能证明组件里有这个分支,证明不了服务端会把这个状态造出来
    //(纪律 ②⁗)。**两条并存,各防一半:那条防组件写法退化,这一组防接线断。**
    // 删任一条之前先读另一条。
    const bobIp = '1.2.3.5';
    const mkBob = (amountCny: string) => createSgpayOrder({
      tenantId: tenant.id, userId: bob.id, gateway: 'alipay', amountCny, ip: bobIp, host: 'e2e.local',
    });

    // (a) 下单 HTTP 500 → 留 CREATED + 记 lastSubmitError(玩家端「支付信息获取失败,可重试」)
    stub.createMode = 'http500';
    const rHttp = await mkBob('511.00');
    assert.equal(rHttp.payForm, null, 'HTTP 500 还给出了支付表单');
    assert.equal(rHttp.order.status, 'CREATED', '超时/500 不是终态 —— 标 FAILED 等于把一张还能救的单判死');
    const mHttp = rHttp.order.metadata as Record<string, unknown>;
    // 承重的是「有没有记下一个**非空**信号」—— 玩家侧那颗重试按钮只看它是不是 null。
    assert.equal(typeof mHttp.lastSubmitError, 'string',
      'lastSubmitError 没落库 —— 接口算出的 retryable 恒为 false,那颗「重新获取支付信息」按钮永远不出现');
    // 值也要对。**这一格 2026-09-05 之前是坏的**:写入处是 `String(e.status)`,而
    // `SgpayHttpError` 自己没有 `status` 字段 —— 拿到的是基类 `DomainError` 的 HTTP 状态码,
    // 不管超时/网络错/对方 500 **一律记成 '400'**。玩家侧看不出来(retryable 只判非空),
    // 坏的是排查。补这组 E2E 时被这条断言当场打红,顺着查到写入处才发现(此前零覆盖)。
    assert.equal(mHttp.lastSubmitError, '500',
      'stub 回的是 HTTP 500,这一格却不是 —— 记成 400 的话就是又把 e.status 写回去了(它恒为 400)');
    ok('FP-09:下单 HTTP 500 → 单子留 CREATED 且记下 500(玩家端「可重试」态的两个来源)');

    // 第二档:连接被掐断 = 网络错。**必须两档一起钉** —— 只钉 500 那一档时,
    // 「记状态码」和「记失败类别」两种写法都能给出一个数字,分不开;而真正承重的正是
    // timeout/network 这一类:它意味着单子可能已经在 SGPay 侧建好了,重下会撞 10105。
    stub.createMode = 'hangup';
    const rNet = await mkBob('514.00');
    assert.equal(rNet.payForm, null);
    assert.equal(rNet.order.status, 'CREATED');
    assert.equal((rNet.order.metadata as Record<string, unknown>).lastSubmitError, 'network',
      '连接被掐断记的不是 network —— 这一格又变回「什么都记成同一个值」,排查时分不出是对方拒了还是根本没连上');
    ok('FP-09:下单时连接被掐断 → 记 network(与 500 分得开,不是恒定值)');

    // (b) 玩家点「重新获取支付信息」:同一张单、同一个 order_no 重下
    stub.createMode = 'url';
    const createsBefore = stub.createCount;
    const rRetry = await retrySgpayOrder({ tenantId: tenant.id, userId: bob.id, orderId: rHttp.order.id, ip: bobIp, host: 'e2e.local' });
    assert.equal(stub.createCount - createsBefore, 1, '重试没有真的向 SGPay 重下一单');
    assert.equal(rRetry.order.id, rHttp.order.id,
      '重试换了订单号 —— 10105 是 SGPay 侧的幂等锚,换号等于绕过它,同一笔钱可能被下成两单');
    assert.equal(rRetry.payForm?.url, 'https://stub.example.com/cashier/x');
    const mRetry = rRetry.order.metadata as Record<string, unknown>;
    assert.equal(mRetry.lastSubmitError, null, '拿到表单后没清 lastSubmitError,页面会同时显示表单与「获取失败」');
    assert.equal(rRetry.order.externalId, `${MID}:SG${rHttp.order.id.slice(-8)}`, '重试成功没回填 externalId');
    ok('FP-09:retrySgpayOrder 同号重下拿到表单,并清掉 lastSubmitError');

    // (c) 重试的两道闸:不是自己的单 / 已不在待支付状态
    await assert.rejects(
      () => retrySgpayOrder({ tenantId: tenant.id, userId: alice.id, orderId: rHttp.order.id, ip: bobIp, host: 'e2e.local' }),
      /订单不存在/,
    );
    await postSgpayCallback(callbackBody({ ...cbData, no: 'SGretry', order_no: rHttp.order.id, amount: '511.00', actual_amount: '511.00' }));
    assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: rHttp.order.id } })).status, 'CREDITED',
      '前置:这张单没被入账的话,下面那条「已不在待支付状态」什么也没验(纪律 ②‴)');
    await assert.rejects(
      () => retrySgpayOrder({ tenantId: tenant.id, userId: bob.id, orderId: rHttp.order.id, ip: bobIp, host: 'e2e.local' }),
      /待支付/,
    );
    ok('FP-09:重试的归属闸(别人的单查不到)与状态闸(已到账的单不许再下)都在');

    // (d) 下单回 10105 → 置 pendingForm、**清掉** lastSubmitError(占位态,不可重试)
    stub.createMode = '10105';
    stub.queryCode = 200; stub.queryStatus = 'succeeded'; stub.queryActual = '0.00';
    const qBefore = stub.queryCount;
    const rPend = await mkBob('512.00');
    assert.equal(stub.queryCount - qBefore, 1, '10105 之后没去查询接口捞单号(表单真丢了就永远对不上 SGPay 侧)');
    assert.equal(rPend.payForm, null);
    assert.equal(rPend.order.status, 'CREATED');
    const mPend = rPend.order.metadata as Record<string, unknown>;
    assert.equal(mPend.pendingForm, true, '10105 没置 pendingForm,玩家端拿不到「订单处理中」这一态');
    assert.equal(mPend.lastSubmitError, null,
      '10105 必须清掉 lastSubmitError —— 留着的话接口算出 retryable=true,给玩家一颗必然再撞 10105 的按钮(死循环)');
    assert.equal(rPend.order.externalId, `${MID}:SGQ${rPend.order.id.slice(-6)}`, '10105 时没从查询接口回填 externalId');
    ok('FP-09:下单回 10105 → 占位态(pendingForm=true 且清掉 lastSubmitError = 不给重试按钮)');

    // (e) 通道拒单(10107)→ 标 FAILED + 可读原因 + 应答 data 留痕
    stub.createMode = 'reject';
    await assert.rejects(() => mkBob('513.00'), /支付通道拒绝了这笔订单/);
    const rej = await prisma.depositOrder.findFirstOrThrow({
      where: { tenantId: tenant.id, channel: 'sgpay', userId: bob.id, requestedAmount: '513.00' },
    });
    assert.equal(rej.status, 'FAILED',
      '通道拒单后单子还留在 CREATED —— 玩家页显示「待支付」,而这张单永远不会有人付,还白占在途额度');
    const mRej = rej.metadata as Record<string, unknown>;
    assert.match(String(mRej.failReason), /10107/, 'failReason 没记错误码,拒单原因只能去问客服');
    assert.ok('failData' in mRej, 'failData 没留痕 —— SGPay 的细分原因只在应答 data 里(联调 P1 实撞)');
    ok('FP-09:通道拒单 → 建单直接报错 + 单子标 FAILED + failReason/failData 留痕');

    await clearInflight(tenant.id);
    // ── ⑰ 数字型 mid 的真回调必须被收下(FP-10)──────────────────────────────
    // `normalizeMid` 存在的**全部理由**是「文档字段表标 Number、示例是字符串,严格比对
    // 会拒掉全部真回调」。而此前端到端只跑过**反方向**(⑥ 那条:构造数字 mid → 断言 400)。
    // 正方向只有 `test/sgpaySpec.test.ts` 的纯函数单测 —— 把 `sgpayCallback.ts` 里两侧
    // `normalizeMid(...)` 拆掉一个,28 组照样全绿,而那个故障形态正是这个函数被写出来要防的
    //「全部真回调被拒」(纪律 ②⁗:函数写对、接错地方,故障形态一模一样)。
    // **两条并存**:纯函数那条防归一化口径本身写错,这一组防它没被接上。
    const NUM_MID = '90011234'; // 纯数字**字符串** —— 租户后台里填进去的就是这个形状
    await plantConfig({ mid: NUM_MID });
    stub.createMode = 'url';
    const rNum = await mkBob('720.00');
    const balBeforeNum = await getUserBalance(bob.id, tenant.id, 'USD');
    const resNum = await postSgpayCallback(callbackBody({
      ...cbData,
      mid: Number(NUM_MID), // ← JSON 里是**数字**,不是字符串(README 字段表标 Number)
      no: 'SGnum', order_no: rNum.order.id, amount: '720.00', actual_amount: '720.00',
    }));
    assert.equal(resNum.status, 200, '数字型 mid 的回调被拒了 —— 生产上这一条等于「全部真回调被拒」');
    assert.equal(await resNum.text(), 'ok');
    const numFresh = await prisma.depositOrder.findUniqueOrThrow({ where: { id: rNum.order.id } });
    assert.equal(numFresh.status, 'CREDITED', '过了 mid 那道闸却没入账,这一组就白验了');
    assert.equal(await getUserBalance(bob.id, tenant.id, 'USD') - balBeforeNum, 10000n, '¥720 @7.20 = $100.00 没进账');
    ok('FP-10:配置 mid 是纯数字串、回调发数字型 mid → 归一后放行并入账(正方向;⑥ 验的是反方向)');
    await plantConfig(); // mid 改回字符串 MID

    // ── ⑱ 回调日志把两种成因分开(FP-14)────────────────────────────────────
    // `!order || order.channel !== SGPAY_CHANNEL` 这一支有**两种**成因,排查方向相反:
    // 「单号在库里根本没有」(往单号丢了查)vs「单号在、但那是别的通道的单」(通道打串)。
    // 原来两种都写「回调指向不存在的订单」,而 ⑦ 的互斥②跑的正是后者 —— 联调时照着
    // 「单号丢了」会查一圈空。
    // 对外应答**必须保持一致**:这个端点无认证,应答分岔就是一个订单号存在性探测口,
    // 所以分岔只在服务端日志里,这一组断的就是那一行。
    // 两种各钉一条(纪律 ②⁷:合成「日志里出现过这两个词之一」的话,把两支写回同一句照样绿)。
    const warns: string[] = [];
    const realWarn = console.warn;
    console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')); };
    let resGoneText = ''; let resWrongText = '';
    try {
      const resGone = await postSgpayCallback(callbackBody({ ...cbData, order_no: 'e2e-no-such-order-id', actual_amount: '1.00' }));
      assert.equal(resGone.status, 400);
      resGoneText = await resGone.text();
      const resWrongCh = await postSgpayCallback(callbackBody({ ...cbData, order_no: mockOrder.order.id, actual_amount: '1.00' }));
      assert.equal(resWrongCh.status, 400);
      resWrongText = await resWrongCh.text();
    } finally {
      console.warn = realWarn; // 恢复挂在「跑完」上,不挂在「跑绿」上 —— 中间断言红了也不能把 console 留在替身上
    }
    assert.equal(resWrongText, resGoneText,
      '两种成因的对外应答不一致 —— 这个端点无认证,应答分岔就是一个订单号存在性探测口');
    const cbWarns = warns.filter((w) => w.includes('[sgpay-cb]'));
    assert.equal(cbWarns.length, 2, `这一支每次都应记一行日志(实际 ${cbWarns.length} 行)`);
    assert.match(cbWarns[0], /不存在的订单/, '「单号在库里根本没有」这一支没写成「订单不存在」');
    assert.doesNotMatch(cbWarns[0], /不是 sgpay 单/, '把「单号根本没有」也写成了通道打串,方向反了');
    assert.match(cbWarns[1], /不是 sgpay 单/,
      '「订单在、但不是 sgpay 单」仍被写成「订单不存在」—— 联调会照着「单号丢了」查一圈空(FP-14)');
    assert.match(cbWarns[1], new RegExp(`channel=${mockOrder.order.channel}`), '日志没说清那张单实际属于哪个通道');
    ok('FP-14:两种成因分开记日志(不存在 / 不是 sgpay 单),对外应答仍一致、不给探测口');

    console.log(`\n全部通过:${passed} 组`);
  } finally {
    // 收尾挂在「跑完」上,不挂在「跑绿」上(异常出口同样清理,纪律:共享夹具)
    delete process.env.SGPAY_E2E_ALLOW_LOCAL;
    await cleanup(tenant.id);
    await updateTenantConfig(tenant.id, (cfg) => { delete cfg.fiatPay; });
    server.close();
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
