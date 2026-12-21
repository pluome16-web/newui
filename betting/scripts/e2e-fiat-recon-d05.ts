// 法币逐笔复核(D05,T+1 / T+7 / 月末)与法币三方闭合(D20)· 服务层 E2E(betting_test 专用)。
// T10a,战役「对账优化」。运行:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-fiat-recon-d05.ts
//
// ── SGPay 用本地桩,不调真实 SGPay ────────────────────────────────────────────────
// 桩是 HTTP 服务器,租户配置的 api 域名指向它 —— 查单真的走「读凭据 → 请求层间隔闸 → 出站 → 适配器翻译」
// 整条路。桩**按请求里的 order_no 返回那一张单的状态**,单号不在桩里 = 10117 查无此单;不看入参一律
// 回「成功」的桩不许出现(T8b 退回教训)。判定「一致 / 建了什么单」一律读生产代码写进库的结果
// (`ReconRun` / `ReconException` / `ReconObservation`),不读本脚本自己算的东西。
//
// ── 它证明什么(任务卡 §2 第7条 ①–⑫ + 自查补充)───────────────────────────────────
// ⓪ 测量工具先验:只造一张一致的单 → 一致 2(D05 + D20)、建单 0;只把桩的手续费改 1 分 → 恰好多 1 张 amount_diff。
// ② 我方过期、对方成功 → ours_missing;③ 我方入账、对方查无 → theirs_missing;
// ④ 实付差 1 分 / 手续费差 1 分 → 各一张 amount_diff(快照指明哪一项);我方失败、对方仍处理中 → status_diff;
// ⑤ 回调 / 轮询 / 反查 / 确认到账四条真实入账路径各一张 → 全部判一致;凭证断链 → ledger_link_missing(D20);
// ⑥ 查单失败 → 核不了、不建单、不存证,修好后下一轮重查一致;预算用尽 → 覆盖率 < 100%,轮转起点按小时推进(⑥h),
//    下一轮查的单号集合与上一轮不重叠(按桩收到的请求断言);
// ⑦ 窗口按 UTC+8 日切:租户时区设成 UTC−5,断言分窗仍按 UTC+8;
// ⑧ T+1 / T+7 / 月末三个 trigger 各自幂等;月末只补「上月最后 7 天、还没过 T+7」的窗口;
// ⑨ 自愈:我方补入账(真实反查入口)后 ours_missing 自愈;存量补建形状的 D05 单同样事实下**不**自愈;
// ⑩ 熔断 100 张照常建单 / 101 张熔断(0 建单、1 条熔断记录、告警 1 次;再跑不重复);放行后照常建单;
// ⑪ 跨租户:B 的单不进 A 的轮次,A 的单也不进 B 的;sweep 的 onlyTenantIds 只扫指定租户;
// ⑫ 不动钱:复核前后本租户分录条数、账户余额合计、订单状态逐一不变;
// ⑬ 间隔闸:同一商户号相邻两次查单间隔 ≥ 2 秒;复核(低优先级)排队时,轮询 / 反查(高优先级)插到前面;
// ⑭ 并发:同一窗口同一 trigger 两轮并发跑,每张差错单仍只有一张。
//
// 全程自建租户(trackTenant),不碰共享夹具租户;跑完显式回查零残留。

import http from 'node:http';
import type { Tenant, DepositOrder } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { encryptSecret } from '../src/lib/secretBox';
import { sgpaySign } from '../src/lib/sgpaySign';
import { createSgpayOrder } from '../src/lib/deposits';
import { pollSgpayOrders } from '../src/lib/sgpayPoll';
import { sgpayQueryDeposit } from '../src/lib/sgpay';
import { sgpayRuntime } from '../src/lib/fiatPay';
import { submitManualDeposit, requerySgpayDeposit } from '../src/lib/manualDeposit';
import { runD05ForTenantChannel, runFiatReconSweep, newFiatQueryBudget } from '../src/lib/fiatRecon';
import { d05RecheckDedupeKey, fiatObservationDimension, fiatObservationFactKey } from '../src/lib/fiatReconSpec';
import { d20DedupeKeyForOrder, CIRCUIT_BREAKER_THRESHOLD } from '../src/lib/cryptoReconSpec';
import { recordObservation } from '../src/lib/reconEvidence';
import { openOrRecur } from '../src/lib/reconExceptions';
import { selfHealOpenExceptions } from '../src/lib/reconExceptionEscalate';
import { decideCircuitBreak } from '../src/lib/reconCircuitBreakActions';
import { sgpayOursMissingDedupeKey } from '../src/lib/reconStockBackfillSpec';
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
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const API_KEY = 'e2e-t10a-api-key-0001';
const SIGN_KEY = 'e2e-t10a-sign-key-0002';
const CH = 'sgpay';

// ── 桩:按 order_no 返回那一张单 ─────────────────────────────────────────────────
interface StubOrder { status: 'inprogress' | 'succeeded' | 'failed'; actual: string; fee: string; no: string }
const stub = {
  orders: new Map<string, StubOrder>(),
  fail: new Set<string>(),
  log: [] as { orderNo: string; mid: string; at: number }[],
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
          stub.orders.set(orderNo, { status: 'inprogress', actual: '', fee: '', no });
          return send({ code: 200, message: 'OK', data: { no, order_no: orderNo, url: 'https://stub.example.com/cashier/x' } });
        }
        if (req.url === '/api/v3/deposits/query') {
          stub.log.push({ orderNo, mid, at: Date.now() });
          if (stub.fail.has(orderNo)) return send({}, 500);
          const o = stub.orders.get(orderNo);
          if (!o) return send({ code: 10117, message: '订单不存在' });
          return send({
            code: 200, message: 'OK',
            data: { mid, no: o.no, order_no: orderNo, amount: '720.00', actual_amount: o.actual, fee: o.fee, status: o.status, sign: 'stub-sign-derived' },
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

async function main() {
  process.env.SGPAY_E2E_ALLOW_LOCAL = '1';
  const stamp = Date.now();
  const { server, base } = await startStub();

  const sgCfg = (mid: string) => ({
    sgpay: {
      enabled: true, apiBase: base, mid, apiKey: encryptSecret(API_KEY), signKey: encryptSecret(SIGN_KEY),
      rates: { CNY: '7.20' }, callbackIps: [],
      channels: [{ code: 'alipay', name: '支付宝', enabled: true, minCny: '1.00', maxCny: '10000.00' }],
    },
  });
  const mkTenant = async (tag: string, mid: string, timezone: number) => {
    const t = await prisma.tenant.create({
      data: { slug: `e2e-t10a-${tag}-${stamp}`, name: `T10a D05 E2E · ${tag}`, status: 'ACTIVE', config: { timezone, fiatPay: sgCfg(mid) } },
    });
    trackTenant(t.id);
    return t;
  };
  const MID_A = `t10aA${stamp}`; const MID_B = `t10aB${stamp}`; const MID_C = `t10aC${stamp}`; const MID_D = `t10aD${stamp}`;
  // A 的租户时区刻意设成 UTC−5(⑦):复核窗口必须仍按 SGPay 的 UTC+8 切。
  const tenantA = await mkTenant('a', MID_A, -300);
  const tenantB = await mkTenant('b', MID_B, 0);
  const tenantC = await mkTenant('c', MID_C, -300);
  const tenantD = await mkTenant('d', MID_D, 0);
  const allTenantIds = [tenantA.id, tenantB.id, tenantC.id, tenantD.id];

  const opA = await prisma.operator.create({ data: { tenantId: tenantA.id, email: `t10a-opA-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' } });
  const opD = await prisma.operator.create({ data: { tenantId: tenantD.id, email: `t10a-opD-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' } });
  const actorA = { tenantId: tenantA.id, operatorId: opA.id, actorLabel: 't10a-opA' };

  // 每用户每日建单 / 在途单有上限 —— 轮流用几名玩家。
  const users = new Map<string, string[]>();
  const userIdx = new Map<string, number>();
  for (const t of [tenantA, tenantB, tenantC]) {
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push((await prisma.user.create({ data: { tenantId: t.id, username: `t10a-${i}-${t.id.slice(-6)}`, passwordHash: 'x'.repeat(60) } })).id);
    users.set(t.id, ids); userIdx.set(t.id, 0);
  }
  const nextUser = (tenantId: string) => {
    const ids = users.get(tenantId)!; const i = userIdx.get(tenantId)!;
    userIdx.set(tenantId, i + 1);
    return ids[i % ids.length];
  };
  const midOf: Record<string, string> = { [tenantA.id]: MID_A, [tenantB.id]: MID_B, [tenantC.id]: MID_C, [tenantD.id]: MID_D };

  /** 真实建单入口(桩登记该单为处理中)。 */
  async function mkOrder(t: Tenant, amount = '720.00'): Promise<DepositOrder> {
    const r = await createSgpayOrder({ tenantId: t.id, userId: nextUser(t.id), gateway: 'alipay', amountCny: amount, ip: '1.2.3.4', host: 'e2e.local' });
    return r.order;
  }
  function stubSet(orderId: string, p: Partial<StubOrder>) {
    const cur = stub.orders.get(orderId) ?? { status: 'inprogress', actual: '', fee: '', no: `SG${orderId.slice(-10)}` };
    stub.orders.set(orderId, { ...cur, ...p });
  }
  /** 真实回调入账(SGPay 验签回调路径),桩同步成「成功」。 */
  async function creditViaCallback(t: Tenant, order: DepositOrder, actual = '720.00', fee = '4.50') {
    stubSet(order.id, { status: 'succeeded', actual, fee });
    const no = stub.orders.get(order.id)!.no;
    const data: Record<string, unknown> = {
      mid: midOf[t.id], no, order_no: order.id, amount: '720.00', actual_amount: actual, fee,
      created_time: 1745122142, deposit_time: 1745122200, notify_time: 1745122206, status: 'succeeded', payer_name: '张友', orig_amount: '720.00',
    };
    const req = new Request('http://e2e.local/api/integrations/payments/sgpay', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 200, message: 'OK', data: { ...data, sign: sgpaySign(data, SIGN_KEY) } }),
    });
    const res = await paymentsPost(req, { params: { channel: 'sgpay' } });
    if (res.status !== 200) throw new Error(`回调入账失败 ${res.status}`);
  }
  async function setTerminal(orderId: string, status: 'CREDITED' | 'EXPIRED' | 'FAILED', when: Date) {
    if (status === 'CREDITED') await prisma.depositOrder.update({ where: { id: orderId }, data: { creditedAt: when } });
    if (status === 'EXPIRED') await prisma.depositOrder.update({ where: { id: orderId }, data: { status: 'EXPIRED', expiresAt: when } });
    if (status === 'FAILED') await prisma.depositOrder.update({ where: { id: orderId }, data: { status: 'FAILED', updatedAt: when } });
  }
  const excOf = (tenantId: string, dedupeKey: string) => prisma.reconException.findUnique({ where: { tenantId_dedupeKey: { tenantId, dedupeKey } } });
  const excCount = (tenantId: string) => prisma.reconException.count({ where: { tenantId } });
  async function moneySnapshot(tenantId: string) {
    const [journals, bal, orders] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId } }),
      prisma.account.aggregate({ where: { tenantId }, _sum: { balance: true } }),
      prisma.depositOrder.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, status: true, creditedUsdCents: true } }),
    ]);
    return j({ journals, bal: bal._sum.balance, orders });
  }

  try {
    // ══ ⓪ 先证明测量工具是对的 ════════════════════════════════════════════════════
    console.log('⓪ 只造一张一致的单 → 一致、零建单;再只把桩的手续费改 1 分 → 恰好 1 张 amount_diff');
    const W0 = '2026-08-01';
    const oCons = await mkOrder(tenantA);
    await creditViaCallback(tenantA, oCons);
    await setTerminal(oCons.id, 'CREDITED', at(W0));
    const r0 = await runD05ForTenantChannel(tenantA, CH, W0, 'RECHECK_T1');
    check('⓪a 一致 2(D05 + D20)· 不一致 0 · 核不了 0', r0.tally.consistentCount === 2 && r0.tally.mismatchCount === 0 && r0.tally.unresolvableCount === 0, j(r0.tally));
    check('⓪b 建单 0,租户 A 差错单 0', r0.builtExceptions === 0 && (await excCount(tenantA.id)) === 0);
    const run0 = await prisma.reconRun.findFirst({ where: { tenantId: tenantA.id, dimension: 'D05:sgpay', windowDate: W0, trigger: 'RECHECK_T1' } });
    check('⓪c ReconRun 按 (D05:sgpay, 窗口, RECHECK_T1) 落一行,覆盖 2/2', run0?.expectedCount === 2 && run0?.scannedCount === 2, j(run0));
    const obs0 = await prisma.reconObservation.findFirst({ where: { tenantId: tenantA.id, dimension: fiatObservationDimension(CH), factKey: fiatObservationFactKey(oCons.id, 'RECHECK_T1') } });
    check('⓪d 查单存证落库且去掉了签名', !!obs0 && !('sign' in (((obs0.raw as Record<string, unknown>).data ?? {}) as Record<string, unknown>)), j(obs0?.raw));
    stubSet(oCons.id, { fee: '4.51' });
    const r0b = await runD05ForTenantChannel(tenantA, CH, W0, 'RECHECK_T7');
    const exFee = await excOf(tenantA.id, d05RecheckDedupeKey('amount_diff', oCons.id));
    check('⓪e T+7 恰好新建 1 张,且就是这张单的 amount_diff', r0b.builtExceptions === 1 && (await excCount(tenantA.id)) === 1 && !!exFee, j(r0b));
    const exFeeSnap = (exFee?.theirsSnapshot ?? {}) as Record<string, unknown>;
    check('⓪f 快照指明是手续费,标 T+7 复核发现', exFeeSnap.field === 'fee' && exFeeSnap.detectedBy === 'RECHECK_T7' && exFee?.diffMinor === -1n, j(exFee));
    check('⓪g 细类 D05 / 一般', exFee?.dimension === 'D05' && exFee?.severity === 'NORMAL', `${exFee?.dimension}/${exFee?.severity}`);

    // ══ ②③④ + ⑫ ═══════════════════════════════════════════════════════════════
    console.log('②③④ 我方过期对方成功 / 我方入账对方查无 / 实付差 1 分 / 手续费差 1 分 / 我方失败对方处理中');
    const W2 = '2026-08-02';
    const oOM = await mkOrder(tenantA);
    stubSet(oOM.id, { status: 'succeeded', actual: '720.00', fee: '4.50' });
    await setTerminal(oOM.id, 'EXPIRED', at(W2));
    const oTM = await mkOrder(tenantA);
    await creditViaCallback(tenantA, oTM);
    stub.orders.delete(oTM.id); // 对方查无此单
    await setTerminal(oTM.id, 'CREDITED', at(W2));
    const oPD = await mkOrder(tenantA);
    await creditViaCallback(tenantA, oPD);
    stubSet(oPD.id, { actual: '720.01' });
    await setTerminal(oPD.id, 'CREDITED', at(W2));
    const oFD = await mkOrder(tenantA);
    await creditViaCallback(tenantA, oFD);
    stubSet(oFD.id, { fee: '4.51' });
    await setTerminal(oFD.id, 'CREDITED', at(W2));
    const oSD = await mkOrder(tenantA); // 桩里保持处理中
    await setTerminal(oSD.id, 'FAILED', at(W2));
    const oSDRow = await prisma.depositOrder.findUnique({ where: { id: oSD.id }, select: { updatedAt: true } });
    check('②前置:失败单的 updatedAt 落在窗口里(夹具生效)', oSDRow?.updatedAt.toISOString() === at(W2).toISOString(), oSDRow?.updatedAt.toISOString());

    const moneyBefore = await moneySnapshot(tenantA.id);
    const r2 = await runD05ForTenantChannel(tenantA, CH, W2, 'RECHECK_T1');
    const moneyAfter = await moneySnapshot(tenantA.id);
    check('⑫ 不动钱:复核前后分录条数、余额合计、订单状态逐一不变', moneyBefore === moneyAfter);
    const exOM = await excOf(tenantA.id, d05RecheckDedupeKey('ours_missing', oOM.id));
    const exTM = await excOf(tenantA.id, d05RecheckDedupeKey('theirs_missing', oTM.id));
    const exPD = await excOf(tenantA.id, d05RecheckDedupeKey('amount_diff', oPD.id));
    const exFD = await excOf(tenantA.id, d05RecheckDedupeKey('amount_diff', oFD.id));
    const exSD = await excOf(tenantA.id, d05RecheckDedupeKey('status_diff', oSD.id));
    check('② 我方过期、对方成功 → ours_missing(严重)', exOM?.kind === 'ours_missing' && exOM.severity === 'CRITICAL' && exOM.orderId === oOM.id, j(exOM));
    check('③ 我方入账、对方查无 → theirs_missing(严重)', exTM?.kind === 'theirs_missing' && exTM.severity === 'CRITICAL', j(exTM));
    check('④a 实付差 1 分 → amount_diff,快照指明实付', ((exPD?.theirsSnapshot ?? {}) as Record<string, unknown>).field === 'paid' && exPD?.diffMinor === -1n, j(exPD));
    check('④b 手续费差 1 分 → amount_diff,快照指明手续费', ((exFD?.theirsSnapshot ?? {}) as Record<string, unknown>).field === 'fee', j(exFD));
    check('④c 我方失败、对方仍处理中 → status_diff', exSD?.kind === 'status_diff', j(exSD));
    check('②③④ 本轮恰好新建 5 张,D20 三张已入账单全部一致', r2.builtExceptions === 5 && r2.tally.mismatchCount === 5 && r2.tally.consistentCount === 3, j(r2));

    // ══ ⑭ 并发:同一窗口同一 trigger 两轮并发 ══════════════════════════════════════
    console.log('⑭ 同一窗口同一 trigger 两轮并发跑');
    const beforeConc = await excCount(tenantA.id);
    const qBeforeConc = stub.log.length;
    const [c1, c2] = await Promise.all([
      runD05ForTenantChannel(tenantA, CH, W2, 'RECHECK_T1'),
      runD05ForTenantChannel(tenantA, CH, W2, 'RECHECK_T1'),
    ]);
    check('⑭a 两轮都不新建(每张单仍只有一张差错单,靠 (租户, dedupeKey) 唯一)', c1.builtExceptions === 0 && c2.builtExceptions === 0 && (await excCount(tenantA.id)) === beforeConc, `${c1.builtExceptions}/${c2.builtExceptions}`);
    check('⑭b 已有存证的单不再发查单', stub.log.length === qBeforeConc, `${stub.log.length - qBeforeConc} 次`);
    const exOMAgain = await excOf(tenantA.id, d05RecheckDedupeKey('ours_missing', oOM.id));
    check('⑭c 复现只累加 seenCount', (exOMAgain?.seenCount ?? 0) >= 2, `${exOMAgain?.seenCount}`);

    // ══ ⑤ 每条法币入账路径各一张 → 一致;凭证断链 → D20 ════════════════════════════
    console.log('⑤ 回调 / 轮询 / 反查 / 确认到账各一张 → 一致;凭证断链 → ledger_link_missing');
    const W5 = '2026-08-05';
    const pWebhook = await mkOrder(tenantA);
    await creditViaCallback(tenantA, pWebhook);
    const pPoll = await mkOrder(tenantA);
    stubSet(pPoll.id, { status: 'succeeded', actual: '720.00', fee: '4.50' });
    await prisma.depositOrder.update({ where: { id: pPoll.id }, data: { createdAt: new Date(Date.now() - 6 * 60 * 1000) } });
    await pollSgpayOrders(new Date());
    const pRequery = await mkOrder(tenantA);
    await setTerminal(pRequery.id, 'EXPIRED', new Date());
    stubSet(pRequery.id, { status: 'succeeded', actual: '720.00', fee: '4.50' });
    await requerySgpayDeposit(actorA, { orderId: pRequery.id });
    const pManual = await mkOrder(tenantA);
    stubSet(pManual.id, { status: 'succeeded', actual: '720.00', fee: '4.50' });
    const manualOut = await submitManualDeposit(actorA, { kind: 'confirm', orderId: pManual.id, reason: 'E2E T10a 确认到账路径', receivedAmount: '720.00' });
    check('⑤前置 确认到账直接执行(审批闸关)', manualOut.pending === false, j(manualOut));
    const pathIds = [pWebhook.id, pPoll.id, pRequery.id, pManual.id];
    const vias = await Promise.all(pathIds.map(async (id) => {
      const je = await prisma.journalEntry.findFirst({ where: { tenantId: tenantA.id, idempotencyKey: `deposit:credit:${id}` }, select: { metadata: true } });
      return ((je?.metadata ?? {}) as Record<string, unknown>).via;
    }));
    check('⑤前置 四张单分别经 webhook / poll / requery / manual 真实入账', j(vias) === j(['webhook', 'poll', 'requery', 'manual']), j(vias));
    for (const id of pathIds) await setTerminal(id, 'CREDITED', at(W5));
    const r5 = await runD05ForTenantChannel(tenantA, CH, W5, 'RECHECK_T1');
    check('⑤a 四条路径的单全部一致(D05 4 + D20 4),零建单', r5.tally.consistentCount === 8 && r5.tally.mismatchCount === 0 && r5.tally.unresolvableCount === 0 && r5.builtExceptions === 0, j(r5));
    const pathExc = await prisma.reconException.count({ where: { tenantId: tenantA.id, orderId: { in: pathIds } } });
    check('⑤b 四张单一张差错单都没有', pathExc === 0, `${pathExc}`);
    const W5b = '2026-08-06';
    const oNoJournal = await mkOrder(tenantA);
    await creditViaCallback(tenantA, oNoJournal);
    await setTerminal(oNoJournal.id, 'CREDITED', at(W5b));
    // 凭证断链:把这张单的入账凭证的幂等键挪走(等价于「按键找不到凭证」),不删分录不动余额。
    await prisma.journalEntry.updateMany({ where: { tenantId: tenantA.id, idempotencyKey: `deposit:credit:${oNoJournal.id}` }, data: { idempotencyKey: `e2e-t10a-moved:${oNoJournal.id}` } });
    await runD05ForTenantChannel(tenantA, CH, W5b, 'RECHECK_T1');
    const exD20 = await excOf(tenantA.id, d20DedupeKeyForOrder(oNoJournal.id));
    check('⑤c 凭证断链 → ledger_link_missing(维度 D20,严重)', exD20?.kind === 'ledger_link_missing' && exD20.dimension === 'D20' && exD20.severity === 'CRITICAL', j(exD20));

    // ══ ⑥ 查单失败 → 核不了;预算用尽 → 覆盖率 < 100%,下一轮不重叠 ═════════════════════
    console.log('⑥ 查单失败 → 核不了、不建单;预算轮转');
    const W6 = '2026-08-07';
    const oFail = await mkOrder(tenantA);
    await creditViaCallback(tenantA, oFail);
    await setTerminal(oFail.id, 'CREDITED', at(W6));
    stub.fail.add(oFail.id);
    const excBefore6 = await excCount(tenantA.id);
    const r6 = await runD05ForTenantChannel(tenantA, CH, W6, 'RECHECK_T1');
    const obsFail = await prisma.reconObservation.count({ where: { tenantId: tenantA.id, factKey: fiatObservationFactKey(oFail.id, 'RECHECK_T1') } });
    check('⑥a 查单失败 → 核不了 1、不建单、不存证(下一轮重试)', r6.tally.unresolvableCount === 1 && r6.builtExceptions === 0 && (await excCount(tenantA.id)) === excBefore6 && obsFail === 0 && r6.status === 'partial', j(r6));
    check('⑥b 核不了原因写明查单失败', /查单请求失败/.test(r6.unresolvableReason ?? ''), r6.unresolvableReason ?? '');
    stub.fail.delete(oFail.id);
    const r6b = await runD05ForTenantChannel(tenantA, CH, W6, 'RECHECK_T1');
    check('⑥c 桩恢复后下一轮重查 → 一致、窗口完成', r6b.tally.unresolvableCount === 0 && r6b.tally.consistentCount === 2 && r6b.status === 'complete', j(r6b));

    const W6b = '2026-08-08';
    const budgetOrders: string[] = [];
    for (let i = 0; i < 5; i++) {
      const o = await mkOrder(tenantA);
      await creditViaCallback(tenantA, o);
      await setTerminal(o.id, 'CREDITED', at(W6b));
      budgetOrders.push(o.id);
    }
    const nowRot = new Date();
    const logMark1 = stub.log.length;
    const b1 = newFiatQueryBudget(2);
    const rb1 = await runD05ForTenantChannel(tenantA, CH, W6b, 'RECHECK_T1', { now: nowRot, budget: b1 });
    const round1 = stub.log.slice(logMark1).map((l) => l.orderNo);
    check('⑥d 预算 2:本轮只查 2 张,覆盖率 < 100%,原因写明覆盖率', round1.length === 2 && rb1.coveragePercent < 100 && /覆盖 \d+%/.test(rb1.unresolvableReason ?? ''), `${round1.length} · ${rb1.coveragePercent}% · ${rb1.unresolvableReason}`);
    const logMark2 = stub.log.length;
    const rb2 = await runD05ForTenantChannel(tenantA, CH, W6b, 'RECHECK_T1', { now: nowRot, budget: newFiatQueryBudget(2) });
    const round2 = stub.log.slice(logMark2).map((l) => l.orderNo);
    check('⑥e 第二轮查的单号集合与第一轮不重叠(从没查过的接着查)', round2.length === 2 && round2.every((x) => !round1.includes(x)), `${j(round1)} vs ${j(round2)}`);
    const logMark3 = stub.log.length;
    const rb3 = await runD05ForTenantChannel(tenantA, CH, W6b, 'RECHECK_T1', { now: nowRot, budget: newFiatQueryBudget(2) });
    const round3 = stub.log.slice(logMark3).map((l) => l.orderNo);
    check('⑥f 第三轮查最后 1 张,三轮合起来恰好覆盖 5 张,窗口完成', round3.length === 1 && new Set([...round1, ...round2, ...round3]).size === 5 && rb3.status === 'complete' && rb3.coveragePercent === 100, `${j(round3)} · ${rb3.status}`);
    check('⑥g 三轮合起来的单号就是这 5 张', [...round1, ...round2, ...round3].every((x) => budgetOrders.includes(x)));
    void rb2;
    // ⑥h 轮转真的在转:上面⑥e 的不重叠靠的是「已存证的单不再查」;这里三张单都查不通(不存证),
    // 每轮预算 1 次、连续三个小时各跑一轮 —— 起点若固定,三轮查的都是排第一的那张,后两张永远轮不到。
    const W6c = '2026-08-14';
    const starve: string[] = [];
    for (let i = 0; i < 3; i++) {
      const o = await mkOrder(tenantA);
      await creditViaCallback(tenantA, o);
      await setTerminal(o.id, 'CREDITED', at(W6c));
      stub.fail.add(o.id);
      starve.push(o.id);
    }
    // 起点取「现在」而不是整点(X7 前的写法:当时截止按注入时刻起算、超时按真实时钟判,整点已过去 40 分钟以上时
    // 第一轮一开跑就超时;X7 起截止只按真实耗时,这里取哪个时刻都不再影响超时)。
    const hour0 = new Date();
    const starveSeen: string[] = [];
    for (let h = 0; h < 3; h++) {
      const nowH = new Date(hour0.getTime() + h * 3_600_000);
      const mark = stub.log.length;
      await runD05ForTenantChannel(tenantA, CH, W6c, 'RECHECK_T1', { now: nowH, budget: newFiatQueryBudget(1) });
      starveSeen.push(...stub.log.slice(mark).map((l) => l.orderNo));
    }
    check('⑥h 排在前面的单一直查不通时,连续三轮(每轮 1 次)轮到三张不同的单,不被饿死', starveSeen.length === 3 && new Set(starveSeen).size === 3 && starveSeen.every((x) => starve.includes(x)), j(starveSeen));
    for (const id of starve) stub.fail.delete(id);

    // ══ ⑦ 窗口按 UTC+8 日切(租户时区 UTC−5)═══════════════════════════════════════
    console.log('⑦ 租户时区 UTC−5,分窗仍按 UTC+8');
    const o7 = await mkOrder(tenantA);
    await creditViaCallback(tenantA, o7);
    // UTC 2026-08-20 17:00 = UTC+8 08-21 01:00 = UTC−5 08-20 12:00
    await setTerminal(o7.id, 'CREDITED', new Date('2026-08-20T17:00:00Z'));
    const r7a = await runD05ForTenantChannel(tenantA, CH, '2026-08-21', 'RECHECK_T1');
    const r7b = await runD05ForTenantChannel(tenantA, CH, '2026-08-20', 'RECHECK_T1');
    check('⑦a 这张单落在 UTC+8 的 08-21 窗口(应核 2 = D05 + D20)', r7a.tally.expectedCount === 2 && r7a.tally.consistentCount === 2, j(r7a.tally));
    check('⑦b 不落在租户时区的 08-20 窗口(应核 0)', r7b.tally.expectedCount === 0, j(r7b.tally));

    // ══ ⑨ 自愈 ══════════════════════════════════════════════════════════════════
    console.log('⑨ 我方补入账后 ours_missing 自愈;存量补建形状的 D05 单不自愈');
    const W9 = '2026-08-10';
    const oHeal = await mkOrder(tenantA);
    stubSet(oHeal.id, { status: 'succeeded', actual: '720.00', fee: '4.50' });
    await setTerminal(oHeal.id, 'EXPIRED', at(W9));
    await runD05ForTenantChannel(tenantA, CH, W9, 'RECHECK_T1');
    const exHeal = await excOf(tenantA.id, d05RecheckDedupeKey('ours_missing', oHeal.id));
    check('⑨a 先建出 ours_missing', exHeal?.status === 'OPEN', j(exHeal));
    const heal0 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id });
    const exHeal0 = await excOf(tenantA.id, d05RecheckDedupeKey('ours_missing', oHeal.id));
    check('⑨b 我方还没补入账 → 不自愈', exHeal0?.status === 'OPEN', `${exHeal0?.status} · ${j(heal0)}`);
    await requerySgpayDeposit(actorA, { orderId: oHeal.id }); // 真实「向 SGPay 反查」入口补入账
    // 存量补建形状的 D05 单:挂在一张已入账、账本闭合、对方一致的单上(oCons 之外另造一张)
    const oStock = await mkOrder(tenantA);
    await creditViaCallback(tenantA, oStock);
    await setTerminal(oStock.id, 'CREDITED', at('2026-08-09'));
    await runD05ForTenantChannel(tenantA, CH, '2026-08-09', 'RECHECK_T1'); // 给它留一份「对方一致」的存证
    await openOrRecur({
      tenantId: tenantA.id, source: 'SYSTEM', dimension: 'D05', kind: 'ours_missing', dedupeKey: sgpayOursMissingDedupeKey(oStock.id),
      oursSnapshot: { orderId: oStock.id, reconStatus: 'MISMATCH' }, theirsSnapshot: { sgpayDuplicates: [] }, orderId: oStock.id,
      actor: null, actorLabel: '系统 · 存量补建(E2E 夹具)',
    });
    const heal1 = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id });
    const exHeal1 = await excOf(tenantA.id, d05RecheckDedupeKey('ours_missing', oHeal.id));
    const exStock1 = await excOf(tenantA.id, sgpayOursMissingDedupeKey(oStock.id));
    check('⑨c 补入账后复核单自愈(AUTO_CLEARED)', exHeal1?.status === 'AUTO_CLEARED', `${exHeal1?.status} · ${j(heal1)}`);
    check('⑨d 本轮只自愈这 1 张', heal1.healed === 1, j(heal1));
    check('⑨e 存量补建形状的 D05 单(同样已入账、闭合、对方一致)不自愈', exStock1?.status === 'OPEN', exStock1?.status);

    // ══ ⑩ 熔断 100 / 101 ═══════════════════════════════════════════════════════
    console.log('⑩ 熔断两侧 + 放行');
    const userD = await prisma.user.create({ data: { tenantId: tenantD.id, username: `t10a-d-${stamp}`, passwordHash: 'x'.repeat(60) } });
    let opsAlerts = 0;
    const opsAlertFn = async () => { opsAlerts++; return 'sent'; };
    async function seedWindow(windowDate: string, n: number) {
      for (let i = 0; i < n; i++) {
        const o = await prisma.depositOrder.create({
          data: {
            tenantId: tenantD.id, userId: userD.id, method: 'FIAT', channel: CH, status: 'EXPIRED',
            requestedCurrency: 'CNY', requestedAmount: '100.00', expiresAt: at(windowDate),
          },
        });
        // 「本 trigger 已查过」的存证用证据层自己的写入函数落(与 D01 E2E 同一做法),免得 201 次 × 2 秒。
        await recordObservation({
          tenantId: tenantD.id, dimension: fiatObservationDimension(CH), windowDate, sourceKind: 'THIRD_PARTY',
          factKey: fiatObservationFactKey(o.id, 'RECHECK_T1'),
          raw: { code: 200, message: 'OK', data: { order_no: o.id, no: `N${windowDate}-${i}`, status: 'succeeded', actual_amount: '100.00', fee: '1.00' } },
        });
      }
    }
    const W10a = '2026-08-11'; const W10b = '2026-08-12';
    await seedWindow(W10a, CIRCUIT_BREAKER_THRESHOLD);
    await seedWindow(W10b, CIRCUIT_BREAKER_THRESHOLD + 1);
    const qBefore10 = stub.log.length;
    const r10a = await runD05ForTenantChannel(tenantD, CH, W10a, 'RECHECK_T1', { opsAlertFn });
    check('⑩a 100 张:照常建 100 张,不熔断', r10a.status === 'complete' && r10a.builtExceptions === 100, j(r10a));
    const r10b = await runD05ForTenantChannel(tenantD, CH, W10b, 'RECHECK_T1', { opsAlertFn });
    const cbRows = await prisma.reconCircuitBreak.findMany({ where: { tenantId: tenantD.id, dimension: 'D05:sgpay', windowDate: W10b } });
    const excW10b = await prisma.reconException.count({ where: { tenantId: tenantD.id, windowDay: W10b } });
    check('⑩b 101 张:熔断,本轮 0 建单,1 条熔断记录(trigger=RECHECK_T1),告警 1 次', r10b.status === 'circuit_broken' && r10b.builtExceptions === 0 && excW10b === 0 && cbRows.length === 1 && cbRows[0].trigger === 'RECHECK_T1' && opsAlerts === 1, `${j(r10b)} · ${cbRows.length} · ${opsAlerts}`);
    await runD05ForTenantChannel(tenantD, CH, W10b, 'RECHECK_T1', { opsAlertFn });
    const cbRows2 = await prisma.reconCircuitBreak.count({ where: { tenantId: tenantD.id, dimension: 'D05:sgpay', windowDate: W10b } });
    check('⑩c 同一熔断窗口再跑:不重复落行、不重复告警', cbRows2 === 1 && opsAlerts === 1, `${cbRows2} · ${opsAlerts}`);
    check('⑩d 有存证的单不发查单', stub.log.length === qBefore10, `${stub.log.length - qBefore10}`);
    const released = await decideCircuitBreak({ tenantId: tenantD.id, id: cbRows[0].id, action: 'release', actor: opD.id, actorLabel: 't10a-opD' });
    check('⑩e 放行(D05 已登记)→ 按原 trigger 重判,101 张照常建单', released.status === 'RELEASED' && released.judge?.builtExceptions === 101, j(released));

    // ══ ⑪ 跨租户 ═══════════════════════════════════════════════════════════════
    console.log('⑪ 跨租户隔离');
    const oB = await mkOrder(tenantB);
    await creditViaCallback(tenantB, oB);
    await setTerminal(oB.id, 'CREDITED', at(W0)); // 与 A 的 ⓪ 同一个窗口日
    const r11a = await runD05ForTenantChannel(tenantA, CH, W0, 'MONTH_END');
    check('⑪a A 的轮次只算 A 的那一张(应核 2)', r11a.tally.expectedCount === 2, j(r11a.tally));
    const r11b = await runD05ForTenantChannel(tenantB, CH, W0, 'RECHECK_T1');
    check('⑪b B 的轮次只算 B 的那一张、一致', r11b.tally.expectedCount === 2 && r11b.tally.consistentCount === 2, j(r11b.tally));
    check('⑪c B 名下零差错单(A 的 amount_diff 不串过去)', (await excCount(tenantB.id)) === 0);
    const bObsInA = await prisma.reconObservation.count({ where: { tenantId: tenantA.id, factKey: { startsWith: `order:${oB.id}:` } } });
    check('⑪d A 名下没有 B 的单的查单存证', bObsInA === 0);
    const bLog = stub.log.filter((l) => l.orderNo === oB.id);
    check('⑪e B 的单用 B 自己的商户号查', bLog.length > 0 && bLog.every((l) => l.mid === MID_B), j(bLog));

    // ══ ⑧ 三个 trigger 各自幂等;月末只补上月最后 7 天还没过 T+7 的窗口(租户 C,走 sweep)══════
    console.log('⑧ sweep:三个 trigger 各自幂等;月末只补最后 7 天、还没过 T+7 的窗口');
    const mkC = async (day: string) => { const o = await mkOrder(tenantC); await creditViaCallback(tenantC, o); await setTerminal(o.id, 'CREDITED', at(day)); return o; };
    const oa = await mkC('2026-09-23'); // 上月倒数第 8 天:不在月末候选里
    const ob = await mkC('2026-09-26'); // 在候选里、没有 T+7
    const oc = await mkC('2026-09-25'); // 在候选里、先手工跑过 T+7
    const od = await mkC('2026-09-10'); // 月中:不在月末候选里
    await runD05ForTenantChannel(tenantC, CH, '2026-09-25', 'RECHECK_T7');
    const nowT = new Date('2026-10-02T02:00:00Z'); // UTC+8 10-02 10:00
    const s1 = await runFiatReconSweep(nowT, { onlyTenantIds: [tenantC.id] });
    check('⑧a sweep 只扫 onlyTenantIds 指定的租户', s1.entries.length > 0 && s1.entries.every((e) => e.tenantId === tenantC.id), `${s1.entries.length}`);
    const meC = await prisma.reconRun.findMany({ where: { tenantId: tenantC.id, trigger: 'MONTH_END' }, select: { windowDate: true } });
    const meDays = new Set(meC.map((r) => r.windowDate));
    check('⑧b 月末补跑了 09-26(最后 7 天、没有 T+7)', meDays.has('2026-09-26'), j([...meDays]));
    check('⑧c 月末没跑 09-23(最后 7 天之外)与 09-10(月中)—— 不是整月重查', !meDays.has('2026-09-23') && !meDays.has('2026-09-10'), j([...meDays]));
    check('⑧d 09-25 已有完整 T+7 → 月末跳过', !meDays.has('2026-09-25') && s1.entries.some((e) => e.windowDate === '2026-09-25' && e.trigger === 'MONTH_END' && e.status === 'skipped_t7_done'), j(s1.entries.filter((e) => e.windowDate === '2026-09-25')));
    const obsKeys = async (orderId: string) => (await prisma.reconObservation.findMany({ where: { tenantId: tenantC.id, factKey: { startsWith: `order:${orderId}:` } }, select: { factKey: true } })).map((r) => r.factKey.split(':')[2]).sort();
    check('⑧e 09-26 那张单:T+1 与月末各查一次(trigger 各自独立)', j(await obsKeys(ob.id)) === j(['MONTH_END', 'RECHECK_T1']), j(await obsKeys(ob.id)));
    check('⑧f 09-23 那张单:只有 T+7,没有月末', j(await obsKeys(oa.id)) === j(['RECHECK_T7']), j(await obsKeys(oa.id)));
    check('⑧g 09-10 那张单:回看范围外,一次都没查', (await obsKeys(od.id)).length === 0, j(await obsKeys(od.id)));
    check('⑧h 09-25 那张单:没有月末存证', !(await obsKeys(oc.id)).includes('MONTH_END'), j(await obsKeys(oc.id)));
    const runsBefore = await prisma.reconRun.count({ where: { tenantId: tenantC.id } });
    const s2 = await runFiatReconSweep(nowT, { onlyTenantIds: [tenantC.id] });
    const runsAfter = await prisma.reconRun.count({ where: { tenantId: tenantC.id } });
    check('⑧i 同一时刻再跑:全部跳过、零查单、不追加结论行(三个 trigger 各自幂等)', s2.queries === 0 && runsAfter === runsBefore && s2.entries.every((e) => e.status.startsWith('skipped')), `${s2.queries} · ${runsBefore}→${runsAfter}`);

    // ══ ⑬ 间隔闸 + 优先级 ══════════════════════════════════════════════════════════
    console.log('⑬ 间隔闸:同商户号 ≥2 秒;复核排队时高优先级(轮询 / 反查)先走');
    const W13 = '2026-08-13';
    for (let i = 0; i < 3; i++) {
      const o = await mkOrder(tenantA);
      await creditViaCallback(tenantA, o);
      await setTerminal(o.id, 'CREDITED', at(W13));
    }
    await sleep(2_100); // 让 A 的闸空下来
    const mark13 = stub.log.length;
    const lowRun = runD05ForTenantChannel(tenantA, CH, W13, 'RECHECK_T1');
    while (stub.log.length === mark13) await sleep(20); // 等复核的第一张查单到桩
    const freshA = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantA.id } });
    const probeNo = `probe-high-${stamp}`;
    const high = sgpayQueryDeposit(sgpayRuntime(freshA)!, probeNo); // 默认高优先级(轮询 / 反查同一档)
    await Promise.all([lowRun, high]);
    const seq = stub.log.slice(mark13).filter((l) => l.mid === MID_A);
    check('⑬a 高优先级插在复核剩下的查单前面(第 2 个到桩)', seq.length === 4 && seq[1].orderNo === probeNo, j(seq.map((l) => l.orderNo)));
    const gaps = seq.slice(1).map((l, i) => l.at - seq[i].at);
    check('⑬b 同一商户号相邻两次查单间隔 ≥ 2 秒(允许 100ms 抖动)', gaps.every((g) => g >= 1_900), j(gaps));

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
      notifications: await prisma.notification.count({ where: { tenantId: { in: allTenantIds } } }),
      tenants: await prisma.tenant.count({ where: { id: { in: allTenantIds } } }),
    };
    check('收尾 八张表回查为 0', Object.values(left).every((n) => n === 0), j(left));
    const rest = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
    check('收尾 按删除计划逐表回查(全部带 tenantId 的表 + 松引用孤儿)为 0', rest.length === 0, j(rest));
  } finally {
    server.close();
  }

  console.log(failed ? '\n❌ 有断言失败' : '\n✅ 全部断言通过');
  process.exitCode = failed;
}

runE2E(main, 'T10a D05 法币逐笔复核 E2E');
