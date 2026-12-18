// 法币「金额不符」单一出口 · 服务层 E2E(betting_test 专用)。
// T10b,战役「对账优化」(台账 D-540)。运行:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-fiat-mismatch.ts
//
// ── SGPay 用本地桩,不调真实 SGPay ────────────────────────────────────────────────
// 桩是 HTTP 服务器,租户配置的 api 域名指向它。建单按 order_no 登记;查单**按 order_no 返回那一张单**
// (不在桩里 = 10117,喂错单号必须查不到)。回调走真实路由处理器(验签用真算法),人工入账走真实入口
// (`submitManualDeposit` 确认到账 / `requerySgpayDeposit` 反查)。判定一律读生产代码写进库的结果
// (`ReconException` / `AuditLog` / `DepositOrder` / `Notification` / 分录),不读本脚本自己算的东西。
//
// ── 它证明什么(任务卡 §2 第 4 条 ①–⑨)────────────────────────────────────────────
// ① 测量工具:金额不符的回调入账 → **不跑巡检**,库里当场恰好 1 张 amount_diff(键 D05:amount_diff:order:<id>)
//    + 1 条「入账金额不符」审计,建单人是「入账当场建单」;金额一致的单 → 0 张、0 条;
// ② 同一回调重投两次 + 并发两路 → 入账 1 笔、差错单仍 1 张、审计不重复;
// ③ 当场建单后再跑一轮巡检补建 → 不新增、已有单复现次数不变;
// ④ 注入建单失败 → 入账照常成功、订单仍已入账 + 金额不符、有失败信号;下一轮巡检补上恰好 1 张;
// ⑤ 二次到账 → 1 张 ours_missing(严重)、原站内信 1 条(不因新出口变成 2 条)、审计 1 条;
// ⑥ 注入二次到账打标写失败(订单行被别的事务锁住,打标事务等锁超时)→ 有失败信号(改前这里静默);
// ⑦ 人工入账(确认到账)/ 运营反查金额不符 → 走同一出口、同一个键;反查桩不认识的单号 → 拒绝、不建单;
// ⑧ 跨租户:拿租户 A 的身份点租户 B 的单 → 不在 A 建单也不动 B;键带租户作用域;补建只处理指定租户;
// ⑨ 不动钱:除正常入账那一笔外,分录与余额前后不变。
//
// 全程自建租户(trackTenant),不碰共享夹具租户;补建只传 tenantId 调(不调全库入口);跑完显式回查零残留。

import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { Tenant, DepositOrder } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { encryptSecret } from '../src/lib/secretBox';
import { sgpaySign } from '../src/lib/sgpaySign';
import { createSgpayOrder } from '../src/lib/deposits';
import { submitManualDeposit, requerySgpayDeposit } from '../src/lib/manualDeposit';
import { raiseFiatMismatch } from '../src/lib/fiatMismatch';
import { backfillStockExceptions } from '../src/lib/reconStockBackfill';
import { sgpayAmountDiffDedupeKey, sgpayOursMissingDedupeKey } from '../src/lib/reconStockBackfillSpec';
import { _setAuditFailureForTest } from '../src/lib/audit';
import { POST as paymentsPost } from '../src/app/api/integrations/payments/[channel]/route';
import { runE2E, trackTenant, purgeTenants, countTenantRows } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  // `JSON.stringify(undefined)` 是 undefined —— 断言里对它 `.includes` 会直接抛,红成「脚本崩了」而不是「断言不过」。
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)) ?? 'undefined';
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 测试用凭据每次现生成:源码、日志、留档里都不出现任何一个 key 的原文。
const API_KEY = randomBytes(16).toString('hex');
const SIGN_KEY = randomBytes(16).toString('hex');
const SPOT_ACTOR = '系统 · 入账当场建单';
const BACKFILL_ACTOR = '系统 · 存量补建';

// ── 桩:建单登记、查单按 order_no ──────────────────────────────────────────────────
interface StubOrder { status: 'inprogress' | 'succeeded' | 'failed'; actual: string; fee: string; no: string }
const stub = { orders: new Map<string, StubOrder>(), queries: [] as string[] };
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
          stub.orders.set(orderNo, { status: 'inprogress', actual: '', fee: '', no });
          return send({ code: 200, message: 'OK', data: { no, order_no: orderNo, url: 'https://stub.example.com/cashier/x' } });
        }
        if (req.url === '/api/v3/deposits/query') {
          stub.queries.push(orderNo);
          const o = stub.orders.get(orderNo);
          if (!o) return send({ code: 10117, message: '订单不存在' });
          return send({ code: 200, message: 'OK', data: { mid, no: o.no, order_no: orderNo, amount: '720.00', actual_amount: o.actual, fee: o.fee, status: o.status } });
        }
        send({ code: -9999, message: 'unknown path' });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` }));
  });
}

async function main() {
  process.env.SGPAY_E2E_ALLOW_LOCAL = '1';
  const stamp = Date.now();
  const { server, base } = await startStub();

  const allTenantIds: string[] = [];
  const midOf = new Map<string, string>();
  const userOf = new Map<string, string>();
  const mkTenant = async (tag: string) => {
    const mid = `t10b${tag}${stamp}`;
    const t = await prisma.tenant.create({
      data: {
        slug: `e2e-t10b-${tag}-${stamp}`, name: `T10b 金额不符出口 E2E · ${tag}`, status: 'ACTIVE',
        config: { fiatPay: { sgpay: {
          enabled: true, apiBase: base, mid, apiKey: encryptSecret(API_KEY), signKey: encryptSecret(SIGN_KEY),
          rates: { CNY: '7.20' }, callbackIps: [],
          channels: [{ code: 'alipay', name: '支付宝', enabled: true, minCny: '1.00', maxCny: '10000.00' }],
        } } },
      },
    });
    trackTenant(t.id);
    allTenantIds.push(t.id);
    midOf.set(t.id, mid);
    userOf.set(t.id, (await prisma.user.create({ data: { tenantId: t.id, username: `t10b-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) } })).id);
    return t;
  };

  /** 真实建单入口(下单 720.00 CNY,锁定牌价 7.20)。 */
  const mkOrder = async (t: Tenant): Promise<DepositOrder> =>
    (await createSgpayOrder({ tenantId: t.id, userId: userOf.get(t.id)!, gateway: 'alipay', amountCny: '720.00', ip: '1.2.3.4', host: 'e2e.local' })).order;

  /** 真实 SGPay 回调(验签用真算法),返回 HTTP 状态码。`no` 不传 = 桩给的通道单号。 */
  async function callback(t: Tenant, order: DepositOrder, actual: string, no?: string): Promise<number> {
    const cur = stub.orders.get(order.id);
    const providerNo = no ?? cur?.no ?? `SG${order.id.slice(-10)}`;
    const data: Record<string, unknown> = {
      mid: midOf.get(t.id), no: providerNo, order_no: order.id, amount: order.requestedAmount, actual_amount: actual, fee: '4.50',
      created_time: 1745122142, deposit_time: 1745122200, notify_time: 1745122206, status: 'succeeded', payer_name: '张友', orig_amount: order.requestedAmount,
    };
    const req = new Request('http://e2e.local/api/integrations/payments/sgpay', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 200, message: 'OK', data: { ...data, sign: sgpaySign(data, SIGN_KEY) } }),
    });
    return (await paymentsPost(req, { params: { channel: 'sgpay' } })).status;
  }

  const excs = (tenantId: string, orderId?: string) => prisma.reconException.findMany({
    where: { tenantId, ...(orderId ? { orderId } : {}) }, orderBy: { createdAt: 'asc' },
  });
  const excOf = (tenantId: string, dedupeKey: string) => prisma.reconException.findUnique({ where: { tenantId_dedupeKey: { tenantId, dedupeKey } } });
  const audits = (tenantId: string, action: string, targetId?: string) => prisma.auditLog.findMany({
    where: { tenantId, action, ...(targetId ? { targetId } : {}) }, orderBy: { createdAt: 'asc' },
  });
  /** 差错单是谁建的:建单那条审计(`recon.exception.opened`)的操作者标签。 */
  const openedBy = async (tenantId: string, exceptionId: string) =>
    (await prisma.auditLog.findMany({ where: { tenantId, action: 'recon.exception.opened', targetId: exceptionId } })).map((a) => a.actorLabel);
  const orderRow = (id: string) => prisma.depositOrder.findUniqueOrThrow({ where: { id } });
  const creditJournals = (tenantId: string, orderId: string) => prisma.journalEntry.count({ where: { tenantId, idempotencyKey: `deposit:credit:${orderId}` } });
  async function moneySnapshot(tenantId: string) {
    const [journals, accounts] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId } }),
      prisma.account.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, balance: true } }),
    ]);
    return j({ journals, accounts });
  }

  try {
    // ══ ① 先证明测量工具是对的 ════════════════════════════════════════════════════
    console.log('① 金额不符的回调入账 → 不跑巡检当场 1 张 + 1 条审计;金额一致 → 0 张');
    const T1 = await mkTenant('m');
    const o1 = await mkOrder(T1);
    const o1ok = await mkOrder(T1);
    check('①前置 两张单建单前后差错台都是空的', (await excs(T1.id)).length === 0);
    const s1 = await callback(T1, o1, '719.50');
    const s1ok = await callback(T1, o1ok, '720.00');
    check('①前置 两次回调都回 200', s1 === 200 && s1ok === 200, `${s1} ${s1ok}`);
    const r1 = await orderRow(o1.id);
    check('①前置 金额不符的单已入账 + 标金额不符', r1.status === 'CREDITED' && r1.reconStatus === 'MISMATCH', `${r1.status} ${r1.reconStatus}`);
    const e1 = await excs(T1.id, o1.id);
    check('①a 金额不符 → 不跑巡检,当场恰好 1 张差错单', e1.length === 1, j(e1.map((e) => e.dedupeKey)));
    check('①b 那张单:细类 amount_diff · 维度 D05 · 一般 · 键 D05:amount_diff:order:<订单号>',
      e1[0]?.kind === 'amount_diff' && e1[0]?.dimension === 'D05' && e1[0]?.severity === 'NORMAL'
      && e1[0]?.dedupeKey === `D05:amount_diff:order:${o1.id}` && e1[0]?.orderId === o1.id,
      j(e1[0] && { kind: e1[0].kind, dim: e1[0].dimension, sev: e1[0].severity, key: e1[0].dedupeKey }));
    check('①c 差额 = 实付 − 下单 = −50 CNY 分,折美元 −7 分(锁定牌价 7.20)',
      e1[0]?.diffMinor === -50n && e1[0]?.diffUnit === 'CNY' && e1[0]?.diffUsdCents === -7n, j({ diffMinor: e1[0]?.diffMinor, usd: e1[0]?.diffUsdCents }));
    check('①d 建单人是「入账当场建单」(不是巡检补建)', j(await openedBy(T1.id, e1[0]?.id ?? '')) === j([SPOT_ACTOR]), j(await openedBy(T1.id, e1[0]?.id ?? '')));
    const a1 = await audits(T1.id, 'sgpay.credit.amountMismatch', o1.id);
    check('①e 恰好 1 条「入账金额与下单额不符」审计,带来源 webhook 与实付 / 下单额',
      a1.length === 1 && j(a1[0]?.metadata).includes('"via":"webhook"') && j(a1[0]?.metadata).includes('719.50'), j(a1.map((a) => a.metadata)));
    check('①f 金额一致的单 → 0 张差错单、0 条金额不符审计、对账状态不是金额不符',
      (await excs(T1.id, o1ok.id)).length === 0 && (await audits(T1.id, 'sgpay.credit.amountMismatch', o1ok.id)).length === 0
      && (await orderRow(o1ok.id)).reconStatus !== 'MISMATCH');
    check('①g 全程没有失败信号', (await audits(T1.id, 'sgpay.mismatch.raiseFailed')).length === 0);

    // ══ ② 重投 + 并发 ═════════════════════════════════════════════════════════════
    console.log('② 同一回调并发两路 + 重投两次 → 入账 1 笔、差错单 1 张、审计不重复');
    const o2 = await mkOrder(T1);
    const conc = await Promise.all([callback(T1, o2, '700.00'), callback(T1, o2, '700.00')]);
    const rep = [await callback(T1, o2, '700.00'), await callback(T1, o2, '700.00')];
    check('②前置 四次回调都回 200(重投是幂等成功)', [...conc, ...rep].every((s) => s === 200), j([...conc, ...rep]));
    check('②a 入账凭证只有 1 笔(幂等锚 deposit:credit:<订单号>)', (await creditJournals(T1.id, o2.id)) === 1, `${await creditJournals(T1.id, o2.id)}`);
    const e2 = await excs(T1.id, o2.id);
    check('②b 差错单仍 1 张 amount_diff', e2.length === 1 && e2[0].kind === 'amount_diff' && e2[0].seenCount === 1, j(e2.map((e) => [e.dedupeKey, e.seenCount])));
    check('②c 金额不符审计 1 条、建单审计 1 条', (await audits(T1.id, 'sgpay.credit.amountMismatch', o2.id)).length === 1
      && (await audits(T1.id, 'recon.exception.opened', e2[0]?.id)).length === 1);
    check('②d 同号同额的重投不算二次到账(不打二次到账标、不建 ours_missing)',
      (await audits(T1.id, 'sgpay.callback.duplicateArrival', o2.id)).length === 0 && !(await excOf(T1.id, sgpayOursMissingDedupeKey(o2.id))));

    // ══ ③ 巡检补建不新增 ══════════════════════════════════════════════════════════
    console.log('③ 当场建单后再跑一轮巡检补建(只处理本租户)→ 不新增');
    const money3 = await moneySnapshot(T1.id);
    const before3 = (await excs(T1.id)).map((e) => [e.id, e.seenCount, e.updatedAt.toISOString()]);
    const bf3 = await backfillStockExceptions({ now: new Date(), tenantId: T1.id });
    const after3 = (await excs(T1.id)).map((e) => [e.id, e.seenCount, e.updatedAt.toISOString()]);
    check('③a 补建一张不建(amount_diff / ours_missing created=0)', bf3.sgpayAmountDiff.created === 0 && bf3.sgpayOursMissing.created === 0, j(bf3));
    check('③b 差错单集合、复现次数、更新时间一字不变', j(before3) === j(after3), `${before3.length} → ${after3.length}`);

    // ══ ⑨ 不动钱(T1 上的全部动作)══════════════════════════════════════════════════
    console.log('⑨ 不动钱:出口 / 补建前后分录与余额不变;每张入账单恰好 1 笔入账凭证');
    await raiseFiatMismatch({ tenantId: T1.id, orderId: o1.id, reason: 'amount', via: 'webhook' }); // 再点一次出口(幂等,已有单跳过)
    check('⑨a 出口再调一次 + 补建一轮:分录数与每个账户余额逐字相同', (await moneySnapshot(T1.id)) === money3);
    check('⑨b 再调出口不建第二张', (await excs(T1.id, o1.id)).length === 1);
    const credited1 = await prisma.depositOrder.count({ where: { tenantId: T1.id, status: 'CREDITED' } });
    check('⑨c 租户全部分录 = 入账单数(3 张单各 1 笔,差错体系 0 笔)',
      credited1 === 3 && (await prisma.journalEntry.count({ where: { tenantId: T1.id } })) === 3, `${credited1}`);

    // ══ ④ 注入建单失败 ════════════════════════════════════════════════════════════
    console.log('④ 注入建单失败 → 入账照常、有失败信号;下一轮巡检补上恰好 1 张');
    const T4 = await mkTenant('f');
    const o4 = await mkOrder(T4);
    const bal4Before = (await prisma.account.findMany({ where: { tenantId: T4.id, userId: userOf.get(T4.id) } })).reduce((s, a) => s + a.balance, 0n);
    _setAuditFailureForTest((action) => action === 'recon.exception.opened'); // 差错单与它的建单审计同事务 → 建单整体失败
    let s4: number;
    try { s4 = await callback(T4, o4, '719.50'); } finally { _setAuditFailureForTest(null); }
    const r4 = await orderRow(o4.id);
    const bal4After = (await prisma.account.findMany({ where: { tenantId: T4.id, userId: userOf.get(T4.id) } })).reduce((s, a) => s + a.balance, 0n);
    check('④a 回调照常回 200(入账没有因为建单失败而失败)', s4 === 200, `${s4}`);
    check('④b 订单仍已入账 + 金额不符,玩家余额按实付入账(71950×10000/72000 = 9993 分)',
      r4.status === 'CREDITED' && r4.reconStatus === 'MISMATCH' && bal4After - bal4Before === 9993n && (await creditJournals(T4.id, o4.id)) === 1,
      `${r4.status} ${r4.reconStatus} Δ${bal4After - bal4Before}`);
    check('④c 当场没建成单', (await excs(T4.id)).length === 0);
    const f4 = await audits(T4.id, 'sgpay.mismatch.raiseFailed', o4.id);
    check('④d 有失败信号:1 条「金额不符建差错单失败」审计,停在建单那一步、写明细类',
      f4.length === 1 && j(f4[0]?.metadata).includes('"stage":"exception"') && j(f4[0]?.metadata).includes('amount_diff'), j(f4.map((a) => a.metadata)));
    const bf4 = await backfillStockExceptions({ now: new Date(), tenantId: T4.id });
    const e4 = await excs(T4.id);
    check('④e 下一轮巡检补上恰好 1 张,键与当场建单同一个', bf4.sgpayAmountDiff.created === 1 && e4.length === 1 && e4[0].dedupeKey === sgpayAmountDiffDedupeKey(o4.id), j(bf4.sgpayAmountDiff));
    check('④f 那张是巡检补建的(建单人「存量补建」)', j(await openedBy(T4.id, e4[0]?.id ?? '')) === j([BACKFILL_ACTOR]));
    const bf4b = await backfillStockExceptions({ now: new Date(), tenantId: T4.id });
    check('④g 再跑一轮不再新增', bf4b.sgpayAmountDiff.created === 0 && (await excs(T4.id)).length === 1);

    // ══ ⑤ 二次到账 ════════════════════════════════════════════════════════════════
    console.log('⑤ 二次到账 → 1 张 ours_missing(严重)、原站内信 1 条、审计 1 条');
    const T5 = await mkTenant('d');
    const o5 = await mkOrder(T5);
    await callback(T5, o5, '720.00');
    check('⑤前置 首次到账金额一致:0 张单、对账状态一致', (await excs(T5.id)).length === 0 && (await orderRow(o5.id)).reconStatus !== 'MISMATCH');
    const money5 = await moneySnapshot(T5.id);
    const s5 = await callback(T5, o5, '700.00', 'SGdup5');
    const r5 = await orderRow(o5.id);
    const e5 = await excs(T5.id);
    check('⑤a 二次到账回 200,订单标金额不符、留 1 条二次到账痕迹',
      s5 === 200 && r5.reconStatus === 'MISMATCH' && Array.isArray((r5.metadata as Record<string, unknown>).sgpayDuplicates)
      && ((r5.metadata as Record<string, unknown>).sgpayDuplicates as unknown[]).length === 1, `${s5} ${r5.reconStatus}`);
    check('⑤b 恰好 1 张 ours_missing(严重 · D05 · 键 D05:ours_missing:order:<订单号>),不建 amount_diff',
      e5.length === 1 && e5[0].kind === 'ours_missing' && e5[0].severity === 'CRITICAL' && e5[0].dimension === 'D05'
      && e5[0].dedupeKey === `D05:ours_missing:order:${o5.id}`, j(e5.map((e) => [e.kind, e.severity, e.dedupeKey])));
    const n5 = await prisma.notification.count({ where: { tenantId: T5.id, title: 'SGPay 同一订单二次到账' } });
    // 租户名下另有一条发给玩家的「充值到账」(首次到账那次),所以数的是**发给运营**的那一类。
    const nOps5 = await prisma.notification.count({ where: { tenantId: T5.id, audience: 'OPERATORS' } });
    check('⑤c 原站内信 1 条,发给运营的站内信总数也是 1(出口没有多发)', n5 === 1 && nOps5 === 1, `${n5}/${nOps5}`);
    check('⑤d 二次到账审计 1 条,没有失败信号', (await audits(T5.id, 'sgpay.callback.duplicateArrival', o5.id)).length === 1
      && (await audits(T5.id, 'sgpay.mismatch.raiseFailed')).length === 0);
    check('⑤e 二次到账不入账:分录与余额前后不变', (await moneySnapshot(T5.id)) === money5);
    const bf5 = await backfillStockExceptions({ now: new Date(), tenantId: T5.id });
    check('⑤f 再跑巡检补建不新增', bf5.sgpayOursMissing.created === 0 && bf5.sgpayAmountDiff.created === 0 && (await excs(T5.id)).length === 1, j(bf5));

    // ══ ⑥ 注入二次到账打标写失败 ══════════════════════════════════════════════════
    console.log('⑥ 二次到账时订单行被别的事务锁住(打标事务等锁超时)→ 有失败信号');
    const T6 = await mkTenant('k');
    const o6 = await mkOrder(T6);
    await callback(T6, o6, '720.00');
    let releaseLock!: () => void;
    const lockHeld = new Promise<void>((r) => { releaseLock = r; });
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => { locked = r; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "DepositOrder" WHERE id = ${o6.id} AND "tenantId" = ${T6.id} FOR UPDATE`;
      locked();
      await lockHeld;
    }, { timeout: 60_000, maxWait: 5_000 });
    await lockTaken;
    // 锁按**固定时长**放(17 秒,长于打标事务 15 秒的整体时限,见 prisma.ts),不等回调返回再放 ——
    // 被锁住的那条查询可能要等锁放了才回来,等回调返回再放会互相等死。
    const release6 = setTimeout(releaseLock, 17_000);
    const t6 = Date.now();
    const s6 = await callback(T6, o6, '700.00', 'SGdup6');
    const waited6 = Date.now() - t6;
    clearTimeout(release6);
    releaseLock();
    await holder;
    const f6 = await audits(T6.id, 'sgpay.mismatch.raiseFailed', o6.id);
    check('⑥a 回调仍回 200(不入账的幂等出口,本来就不许因为留痕失败而失败)', s6 === 200, `${s6}`);
    check('⑥b 有失败信号:1 条「金额不符建差错单失败」审计,停在打标那一步(改前这里 .catch(() => {}) 静默)',
      f6.length === 1 && j(f6[0]?.metadata).includes('"stage":"mark"') && j(f6[0]?.metadata).includes('"reason":"duplicate"'),
      `等了 ${waited6}ms · ${j(f6.map((a) => a.metadata))}`);
    check('⑥c 打标确实没写进去(订单对账状态未变、没有二次到账痕迹)、也没建出半张单',
      (await orderRow(o6.id)).reconStatus !== 'MISMATCH' && (await excs(T6.id)).length === 0);
    check('⑥d 原站内信照发 1 条(叫人那一半不因打标失败而丢)', (await prisma.notification.count({ where: { tenantId: T6.id, title: 'SGPay 同一订单二次到账' } })) === 1);

    // ══ ⑦ 人工入账 / 运营反查 ════════════════════════════════════════════════════
    console.log('⑦ 确认到账 / 向 SGPay 反查金额不符 → 同一出口、同一个键');
    const T7 = await mkTenant('h');
    const op7 = await prisma.operator.create({ data: { tenantId: T7.id, email: `t10b-op7-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' } });
    const actor7 = { tenantId: T7.id, operatorId: op7.id, actorLabel: 't10b-op7' };
    const o7a = await mkOrder(T7);
    const man = await submitManualDeposit(actor7, { kind: 'confirm', orderId: o7a.id, reason: 'E2E T10b 确认到账金额不符', receivedAmount: '700.00' });
    check('⑦前置 确认到账直接执行(审批闸关),单子已入账 + 金额不符', man.pending === false && (await orderRow(o7a.id)).reconStatus === 'MISMATCH', j(man));
    const e7a = await excOf(T7.id, sgpayAmountDiffDedupeKey(o7a.id));
    check('⑦a 确认到账:当场 1 张 amount_diff,键 = 共用键函数的值,建单人「入账当场建单」',
      !!e7a && e7a.kind === 'amount_diff' && (await excs(T7.id, o7a.id)).length === 1 && j(await openedBy(T7.id, e7a.id)) === j([SPOT_ACTOR]), e7a?.dedupeKey ?? 'null');
    check('⑦b 金额不符审计记来源 manual', j((await audits(T7.id, 'sgpay.credit.amountMismatch', o7a.id))[0]?.metadata).includes('"via":"manual"'));
    const o7b = await mkOrder(T7);
    stub.orders.set(o7b.id, { status: 'succeeded', actual: '710.00', fee: '4.50', no: stub.orders.get(o7b.id)!.no });
    await requerySgpayDeposit(actor7, { orderId: o7b.id });
    const e7b = await excOf(T7.id, sgpayAmountDiffDedupeKey(o7b.id));
    check('⑦c 反查:当场 1 张 amount_diff,同一个键格式、差额 −1000 CNY 分',
      !!e7b && (await excs(T7.id, o7b.id)).length === 1 && e7b.diffMinor === -1000n && stub.queries.includes(o7b.id), j(e7b && { k: e7b.dedupeKey, d: e7b.diffMinor }));
    check('⑦d 金额不符审计记来源 requery', j((await audits(T7.id, 'sgpay.credit.amountMismatch', o7b.id))[0]?.metadata).includes('"via":"requery"'));
    // 桩按单号返回:喂一张桩里没有的单号(直接插库的单,没经过桩建单)→ 10117 → 反查拒绝、不入账、不建单
    const o7c = await prisma.depositOrder.create({
      data: {
        tenantId: T7.id, userId: userOf.get(T7.id)!, method: 'FIAT', channel: 'sgpay', status: 'CREATED',
        requestedCurrency: 'CNY', requestedAmount: '720.00', metadata: { lockedRate: '7.20', lockedUsdCents: '10000' },
      },
    });
    let refused7 = '';
    try { await requerySgpayDeposit(actor7, { orderId: o7c.id }); } catch (e) { refused7 = e instanceof Error ? e.message : String(e); }
    check('⑦e 反查一张桩不认识的单号 → 10117 拒绝、不入账、不建单',
      /无此单/.test(refused7) && (await orderRow(o7c.id)).status === 'CREATED' && (await excs(T7.id, o7c.id)).length === 0 && stub.queries.includes(o7c.id), refused7);

    // ══ ⑧ 跨租户 ═══════════════════════════════════════════════════════════════════
    console.log('⑧ 跨租户:A 的身份点 B 的单不建单;键带租户作用域;补建只处理指定租户');
    const TA = await mkTenant('xa');
    const TB = await mkTenant('xb');
    const oA = await mkOrder(TA);
    const oB = await mkOrder(TB);
    await callback(TB, oB, '719.50');
    check('⑧前置 B 的单当场建在 B 名下', (await excs(TB.id, oB.id)).length === 1);
    const moneyB = await moneySnapshot(TB.id);
    const cross = await raiseFiatMismatch({ tenantId: TA.id, orderId: oB.id, reason: 'amount', via: 'webhook' });
    check('⑧a 用 A 的身份点 B 的单:出口查不到单、返回失败(load),A 名下 0 张单',
      !cross.ok && cross.failedStage === 'load' && (await excs(TA.id)).length === 0, j(cross));
    check('⑧b B 名下仍 1 张、B 的钱不动', (await excs(TB.id)).length === 1 && (await moneySnapshot(TB.id)) === moneyB);
    const crossDup = await raiseFiatMismatch({ tenantId: TA.id, orderId: oB.id, reason: 'duplicate', via: 'webhook', diff: '实付金额 719.50 → 1.00' });
    const rB = await orderRow(oB.id);
    check('⑧c A 的身份点 B 的单「二次到账」:不给 B 的单留痕,也不建单',
      !crossDup.ok && !((rB.metadata as Record<string, unknown>).sgpayDuplicates) && (await excs(TB.id)).length === 1 && (await excs(TA.id)).length === 0);
    await callback(TA, oA, '719.50');
    const eA = await excs(TA.id);
    check('⑧d A 自己的单建在 A 名下,键 = D05:amount_diff:order:<A 的单号>;B 名下没有这个键',
      eA.length === 1 && eA[0].dedupeKey === sgpayAmountDiffDedupeKey(oA.id) && !(await excOf(TB.id, sgpayAmountDiffDedupeKey(oA.id))));
    // 让 B 的单重新成为补建候选(先删单下的时间线笔记,它有外键指着单)
    const exB = (await excs(TB.id, oB.id)).map((e) => e.id);
    await prisma.reconExceptionNote.deleteMany({ where: { tenantId: TB.id, exceptionId: { in: exB } } });
    await prisma.reconException.deleteMany({ where: { tenantId: TB.id, id: { in: exB } } });
    const bfA = await backfillStockExceptions({ now: new Date(), tenantId: TA.id });
    check('⑧e 只补 A:B 那张候选不被碰(A 的补建 0 张,B 名下仍 0 张)', bfA.sgpayAmountDiff.created === 0 && (await excs(TB.id)).length === 0, j(bfA.sgpayAmountDiff));
    const bfB = await backfillStockExceptions({ now: new Date(), tenantId: TB.id });
    check('⑧f 补 B:B 那张补回 B 名下', bfB.sgpayAmountDiff.created === 1 && (await excs(TB.id)).length === 1 && (await excs(TA.id)).length === 1);

    // ══ 收尾:删夹具并回查为 0 ═══════════════════════════════════════════════════════
    console.log('收尾:删除夹具数据并回查残留');
    await purgeTenants(allTenantIds);
    const left = {
      exceptions: await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } }),
      notes: await prisma.reconExceptionNote.count({ where: { tenantId: { in: allTenantIds } } }),
      audits: await prisma.auditLog.count({ where: { tenantId: { in: allTenantIds } } }),
      notifications: await prisma.notification.count({ where: { tenantId: { in: allTenantIds } } }),
      orders: await prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } }),
      journals: await prisma.journalEntry.count({ where: { tenantId: { in: allTenantIds } } }),
      operators: await prisma.operator.count({ where: { tenantId: { in: allTenantIds } } }),
      tenants: await prisma.tenant.count({ where: { id: { in: allTenantIds } } }),
    };
    check('收尾 八张表回查为 0', Object.values(left).every((n) => n === 0), j(left));
    const rest = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
    check('收尾 按删除计划逐表回查(全部带 tenantId 的表 + 松引用孤儿)为 0', rest.length === 0, j(rest));
  } finally {
    _setAuditFailureForTest(null);
    server.close();
    await sleep(0);
  }

  console.log(failed ? '\n❌ 有断言失败' : '\n✅ 全部断言通过');
  process.exitCode = failed;
}

runE2E(main, 'T10b 法币金额不符单一出口 E2E');
