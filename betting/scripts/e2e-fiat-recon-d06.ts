// 法币商户余额日快照 + 粗核(D06)· 服务层 E2E(betting_test 专用)。
// T10c,战役「对账优化」。运行:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-fiat-recon-d06.ts
//
// ── SGPay 用本地桩,不调真实 SGPay ────────────────────────────────────────────────
// 桩是 HTTP 服务器,租户配置的 api 域名指向它 —— 查余额真的走「读凭据 → 请求层间隔闸 → 出站 → 适配器翻译」
// 整条路。桩**按请求里的 mid 返回那个商户号的余额**(不认识的商户号 = 业务错误码,不是 0);查单**按
// order_no 返回那一张单**(不在桩里 = 10117)。不看入参一律回「成功」的桩不许出现(T8b 退回教训)。
// 判定「一致 / 核不了 / 建了什么单」一律读生产代码写进库的结果(`ReconRun` / `ReconException` /
// `ChannelBalanceSnapshot` / `ReconSourceHealth`),不读本脚本自己算的东西。
//
// 时间:定时任务入口 `runFiatBalanceReconSweep(now)` 注入模拟时刻(2026-07 的若干天);快照的 `takenAt`
// = 注入时刻 + 真实流逝(生产上就是真实时刻)。入账单经真实建单 / 回调 / 确认到账入口入账后,把
// `creditedAt` 挪到模拟时刻(夹具)。
//
// ── 它证明什么(任务卡 §2 第6条 ①–⑫)─────────────────────────────────────────────
// ① 测量工具:1 笔(实付 100.00 · 手续费 1.00),对方 +99.00 一致 / +99.01 一致 / +99.02 恰好 1 张 balance_up;
// ② 对方少 → balance_down,快照写明两张快照与我方合计;并发两轮同一时刻跑:仍只 1 张快照、1 张单;
// ③ 边界漂移:N 我方多算一单、N+1 对方多出同额 → 两窗都不建单、结论行写「边界合并一致」;合并后仍差 → 只为 N 建单;
// ④ N+1 缺快照 → N 按自身建单(两轮窗口判定同一时刻建同一张单:只落 1 张、都不报错);⑤ 缺一天快照 → 相关窗口核不了,不跨缺口计算;
// ⑥ 窗口里有一单手续费未知(运营确认到账路径)→ 核不了,原因写明笔数;
// ⑦ 查余额失败 → 不写快照、来源健康表记失败,下一小时重试成功后写快照;同一天第二次跑不再查;桩不认识的商户号 → 对方拒绝、不当成 0;
// ⑧ 租户时区 UTC−5,快照日期与窗口仍按 UTC+8;日界后 30 分钟之前不查;
// ⑨ 同一商户号上查余额与查单间隔 ≥ 2 秒,查单(高优先级)先走;后台「测试连接」同一调法只多等闸、返回原样;
// ⑩ 商户出金:balance_down 经既有关闭接口以「登记为商户出金」提交 → 进复核(不直接关);
// ⑪ 跨租户:B 的快照与入账不进 A 的窗口;sweep 的 onlyTenantIds 只扫指定租户;
// ⑫ 不动钱:分录、余额、订单前后不变;balance_up 不会被系统自愈扫到。
//
// 全程自建租户(trackTenant),不碰共享夹具租户;跑完显式回查零残留。

import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { Tenant, DepositOrder } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { encryptSecret } from '../src/lib/secretBox';
import { sgpaySign } from '../src/lib/sgpaySign';
import { createSgpayOrder } from '../src/lib/deposits';
import { sgpayQueryDeposit, sgpayQueryBalance } from '../src/lib/sgpay';
import { sgpayRuntime } from '../src/lib/fiatPay';
import { submitManualDeposit } from '../src/lib/manualDeposit';
import { runFiatBalanceReconSweep, takeBalanceSnapshotIfDue, judgeBalanceWindowsFor } from '../src/lib/fiatBalanceRecon';
import { FIAT_CHANNEL_QUERIES } from '../src/lib/fiatRecon';
import { SGPAY_FIAT_ADAPTER } from '../src/lib/fiatAdapters/sgpay';
import { d06DedupeKey } from '../src/lib/fiatBalanceSpec';
import { selfHealOpenExceptions } from '../src/lib/reconExceptionEscalate';
import { closeWithReview } from '../src/lib/reconCloseReview';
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

// 测试用凭据每次现生成:源码、日志、留档里都不出现任何一个 key 的原文(自查 v2 第④条)。
const API_KEY = randomBytes(16).toString('hex');
const SIGN_KEY = randomBytes(16).toString('hex');
const CH = 'sgpay';
const DIM = 'D06:sgpay';

// ── 桩:查余额按 mid、查单按 order_no ───────────────────────────────────────────────
interface StubOrder { status: 'inprogress' | 'succeeded' | 'failed'; actual: string; fee: string; no: string }
const stub = {
  orders: new Map<string, StubOrder>(),
  balances: new Map<string, string>(),
  failBalance: new Set<string>(),
  log: [] as { kind: 'query' | 'balance'; key: string; mid: string; at: number }[],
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
          stub.log.push({ kind: 'query', key: orderNo, mid, at: Date.now() });
          const o = stub.orders.get(orderNo);
          if (!o) return send({ code: 10117, message: '订单不存在' });
          return send({ code: 200, message: 'OK', data: { mid, no: o.no, order_no: orderNo, actual_amount: o.actual, fee: o.fee, status: o.status, sign: 'stub' } });
        }
        if (req.url === '/api/v3/balance') {
          stub.log.push({ kind: 'balance', key: mid, mid, at: Date.now() });
          if (stub.failBalance.has(mid)) return send({}, 500);
          const bal = stub.balances.get(mid);
          if (bal === undefined) return send({ code: 10001, message: '商户号不存在' });
          // available_balance 刻意与 balance 不同:适配器读错字段会立刻让判定对不上。
          return send({ code: 200, message: 'OK', data: { mid, balance: bal, available_balance: '0.01', sign: 'stub-sign-derived' } });
        }
        send({ code: -9999, message: 'unknown path' });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` }));
  });
}

const D = (n: number) => `2026-07-${String(n).padStart(2, '0')}`;
/** UTC+8 该日该时刻。 */
const at = (day: string, hhmm = '12:00') => new Date(`${day}T${hhmm}:00+08:00`);
const SNAP = '00:31';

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
  const allTenantIds: string[] = [];
  const midOf = new Map<string, string>();
  const users = new Map<string, string[]>();
  let userSeq = 0;
  const mkTenant = async (tag: string, timezone = 0) => {
    const mid = `t10c${tag}${stamp}`;
    const t = await prisma.tenant.create({
      data: { slug: `e2e-t10c-${tag}-${stamp}`, name: `T10c D06 E2E · ${tag}`, status: 'ACTIVE', config: { timezone, fiatPay: sgCfg(mid) } },
    });
    trackTenant(t.id);
    allTenantIds.push(t.id);
    midOf.set(t.id, mid);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await prisma.user.create({ data: { tenantId: t.id, username: `t10c-${tag}-${i}-${stamp}`, passwordHash: 'x'.repeat(60) } })).id);
    users.set(t.id, ids);
    return t;
  };
  const mkOperator = async (t: Tenant, tag: string) => prisma.operator.create({
    data: { tenantId: t.id, email: `t10c-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
  });

  /** 真实建单入口。 */
  async function mkOrder(t: Tenant, amount = '100.00'): Promise<DepositOrder> {
    const ids = users.get(t.id)!;
    const r = await createSgpayOrder({ tenantId: t.id, userId: ids[userSeq++ % ids.length], gateway: 'alipay', amountCny: amount, ip: '1.2.3.4', host: 'e2e.local' });
    return r.order;
  }
  /** 真实回调入账(SGPay 验签回调路径,带实付与手续费),再把 creditedAt 挪到模拟时刻。 */
  async function creditViaCallback(t: Tenant, order: DepositOrder, when: Date, actual = '100.00', fee = '1.00') {
    const cur = stub.orders.get(order.id);
    const no = cur?.no ?? `SG${order.id.slice(-10)}`;
    stub.orders.set(order.id, { status: 'succeeded', actual, fee, no });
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
  const setBalance = (t: Tenant, yuan: string) => stub.balances.set(midOf.get(t.id)!, yuan);
  const sweep = (ts: Tenant[], day: string, hhmm = SNAP) => runFiatBalanceReconSweep(at(day, hhmm), { onlyTenantIds: ts.map((x) => x.id) });
  const runs = (tenantId: string, windowDate: string) => prisma.reconRun.findMany({
    where: { tenantId, dimension: DIM, windowDate }, orderBy: [{ finishedAt: 'asc' }, { id: 'asc' }],
  });
  const lastRun = async (tenantId: string, windowDate: string) => (await runs(tenantId, windowDate)).at(-1) ?? null;
  const excs = (tenantId: string) => prisma.reconException.findMany({ where: { tenantId, dimension: 'D06' }, orderBy: { createdAt: 'asc' } });
  const excOf = (tenantId: string, dedupeKey: string) => prisma.reconException.findUnique({ where: { tenantId_dedupeKey: { tenantId, dedupeKey } } });
  const snaps = (tenantId: string) => prisma.channelBalanceSnapshot.findMany({ where: { tenantId, channel: CH }, orderBy: { takenAt: 'asc' } });
  const balanceCalls = (t: Tenant) => stub.log.filter((l) => l.kind === 'balance' && l.mid === midOf.get(t.id)).length;
  async function moneySnapshot(tenantId: string) {
    const [journals, bal, orders] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId } }),
      prisma.account.aggregate({ where: { tenantId }, _sum: { balance: true } }),
      prisma.depositOrder.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, status: true, creditedUsdCents: true, creditedAt: true } }),
    ]);
    return j({ journals, bal: bal._sum.balance, orders });
  }
  const snapRec = (x: unknown) => (x ?? {}) as Record<string, unknown>;

  try {
    // ══ ① 先证明测量工具是对的 ════════════════════════════════════════════════════
    console.log('① 1 笔(实付 100.00 · 手续费 1.00):对方 +99.00 / +99.01 一致,+99.02 恰好 1 张 balance_up');
    const T1 = await mkTenant('m');
    const o1 = await mkOrder(T1);
    setBalance(T1, '1000.00');
    const s1 = await sweep([T1], D(1));
    const sn1 = await snaps(T1.id);
    check('①前置 到点拍下第一张快照(按 balance 不按 available_balance)', s1.snapshotsTaken === 1 && sn1.length === 1 && sn1[0].snapshotDate === D(1) && sn1[0].balanceMinor === 100000n && sn1[0].currency === 'CNY', j(sn1.map((s) => [s.snapshotDate, s.balanceMinor])));
    check('①前置 快照存证剔掉了签名', !('sign' in snapRec(snapRec(sn1[0]?.raw).data)), j(sn1[0]?.raw));
    await creditViaCallback(T1, o1, at(D(1)));
    setBalance(T1, '1099.00');
    await sweep([T1], D(2));
    const r1a = await lastRun(T1.id, D(1));
    check('①a 对方 +99.00:窗口一致(读库里的结论行)', r1a?.consistentCount === 1 && r1a.mismatchCount === 0 && r1a.pendingCount === 0 && r1a.unresolvableReason === null, j(r1a));
    check('①a 零差错单', (await excs(T1.id)).length === 0);
    const o2 = await mkOrder(T1);
    await creditViaCallback(T1, o2, at(D(2)));
    setBalance(T1, '1198.01');
    await sweep([T1], D(3));
    const r1b = await lastRun(T1.id, D(2));
    check('①b 对方 +99.01:仍一致(容差 1 笔 × 1 分)', r1b?.consistentCount === 1 && r1b.mismatchCount === 0 && r1b.pendingCount === 0, j(r1b));
    check('①b 零差错单', (await excs(T1.id)).length === 0);
    const o3 = await mkOrder(T1);
    await creditViaCallback(T1, o3, at(D(3)));
    setBalance(T1, '1297.03');
    await sweep([T1], D(4));
    const r1c0 = await lastRun(T1.id, D(3));
    check('①c 对方 +99.02:超容差,先记「待下一窗口」、不建单', r1c0?.pendingCount === 1 && /待下一窗口/.test(r1c0.unresolvableReason ?? '') && (await excs(T1.id)).length === 0, j(r1c0));
    const moneyBefore = await moneySnapshot(T1.id);
    await sweep([T1], D(5)); // 余额不动:下一窗口 0 笔 0 变化,合并后仍差 2 分 > 容差 1 分
    const moneyAfter = await moneySnapshot(T1.id);
    const e1 = await excs(T1.id);
    const exUp = await excOf(T1.id, d06DedupeKey('balance_up', CH, D(3)));
    check('①c 下一窗口快照出来后:恰好 1 张 balance_up(去重键按窗口前一张快照的日期)', e1.length === 1 && !!exUp && exUp.kind === 'balance_up', j(e1.map((e) => e.dedupeKey)));
    check('①c 差额 = 我方 − 对方 = −2 分,严重,维度 D06', exUp?.diffMinor === -2n && exUp.diffUnit === 'CNY' && exUp.severity === 'CRITICAL' && exUp.dimension === 'D06' && exUp.windowDay === D(3), j(exUp));
    const r1c1 = await lastRun(T1.id, D(3));
    check('①c 窗口 D3 结论行变成终局(不一致 1)', r1c1?.mismatchCount === 1 && r1c1.pendingCount === 0, j(r1c1));
    check('①c 窗口 D4(0 笔、0 变化)自己一致', (await lastRun(T1.id, D(4)))?.consistentCount === 1);

    // ══ ⑫ 不动钱 + 不自愈 ═══════════════════════════════════════════════════════════
    console.log('⑫ 不动钱;balance_up 不会被系统自愈扫到');
    check('⑫a 粗核前后本租户分录条数、余额合计、订单状态与入账时刻逐一不变', moneyBefore === moneyAfter);
    const heal = await selfHealOpenExceptions({ now: new Date(), tenantId: T1.id });
    const exUpAfter = await excOf(T1.id, d06DedupeKey('balance_up', CH, D(3)));
    check('⑫b 系统自愈跑过后 balance_up 仍是 OPEN,本轮自愈 0 张', exUpAfter?.status === 'OPEN' && heal.healed === 0, `${exUpAfter?.status} · ${j(heal)}`);
    const runsBeforeRepeat = await prisma.reconRun.count({ where: { tenantId: T1.id } });
    const callsBeforeRepeat = balanceCalls(T1);
    await sweep([T1], D(5), '03:31');
    check('⑫c 同一天再跑:不再查余额、不追加结论行、不重复建单', balanceCalls(T1) === callsBeforeRepeat && (await prisma.reconRun.count({ where: { tenantId: T1.id } })) === runsBeforeRepeat && (await excs(T1.id)).length === 1);

    // ══ ② 对方少 → balance_down;并发两轮 ═══════════════════════════════════════════
    console.log('② 对方少 → balance_down,快照写明两张快照与我方合计;同一时刻并发两轮');
    const T2 = await mkTenant('d');
    const op2 = await mkOperator(T2, 'op2');
    const o21 = await mkOrder(T2);
    setBalance(T2, '1000.00');
    await sweep([T2], D(1));
    await creditViaCallback(T2, o21, at(D(1)));
    setBalance(T2, '1094.00');
    await sweep([T2], D(2));
    check('②前置 对方少 5 元:先待下一窗口', (await lastRun(T2.id, D(1)))?.pendingCount === 1 && (await excs(T2.id)).length === 0);
    const [c1, c2] = await Promise.all([sweep([T2], D(3)), sweep([T2], D(3))]);
    const snapsD3 = (await snaps(T2.id)).filter((s) => s.snapshotDate === D(3));
    const statuses = [c1.entries[0]?.snapshot, c2.entries[0]?.snapshot].sort();
    check('②并发 同一天两轮同时跑:只落 1 张快照(另一轮查到的余额丢弃)', snapsD3.length === 1 && j(statuses) === j(['exists', 'taken']), `${snapsD3.length} · ${j(statuses)}`);
    const e2 = await excs(T2.id);
    const exDown = await excOf(T2.id, d06DedupeKey('balance_down', CH, D(1)));
    check('②并发 仍只 1 张差错单,两轮都没有异常中止', e2.length === 1 && !!exDown && c1.itemErrors === 0 && c2.itemErrors === 0, j({ n: e2.length, c1: c1.itemErrors, c2: c2.itemErrors }));
    check('②a balance_down · 严重 · 差额 +500 分(我方多)', exDown?.kind === 'balance_down' && exDown.severity === 'CRITICAL' && exDown.diffMinor === 500n, j(exDown));
    const ours2 = snapRec(exDown?.oursSnapshot); const theirs2 = snapRec(exDown?.theirsSnapshot);
    const prev2 = snapRec(theirs2.prevSnapshot); const next2 = snapRec(theirs2.nextSnapshot); const bm2 = snapRec(theirs2.boundaryMerge);
    check('②b 快照写明两张快照的日期、时刻与余额', prev2.snapshotDate === D(1) && prev2.balanceMinor === '100000' && next2.snapshotDate === D(2) && next2.balanceMinor === '109400' && typeof prev2.takenAt === 'string' && typeof next2.takenAt === 'string', j(theirs2));
    check('②c 快照写明我方逐单合计、笔数与单号、容差', ours2.netCreditedMinor === '9900' && ours2.paidMinor === '10000' && ours2.feeMinor === '100' && ours2.orderCount === 1 && j(ours2.orderIds) === j([o21.id]) && theirs2.toleranceMinor === '1', j(ours2));
    check('②d 快照写明经过边界合并(与 D2 合并后仍差 500)与「如为商户出金请登记」', bm2.mergedWith === D(2) && bm2.mergedDiffMinor === '500' && /商户出金/.test(String(theirs2.hint ?? '')), j(bm2));

    // ══ ⑩ 商户出金走既有关闭接口 → 进复核 ═════════════════════════════════════════
    console.log('⑩ balance_down 以「登记为商户出金」提交 → 进复核,不直接关');
    if (!exDown) {
      check('⑩ 进复核(前置:② 那张 balance_down 不存在,无法提交)', false); // 不抛:后面各段照跑,红在哪一眼看得清
    } else {
      const closeRes = await closeWithReview({
        tenantId: T2.id, exceptionId: exDown.id, reason: 'REGISTERED_MERCHANT_WITHDRAWAL',
        note: 'E2E T10c:商户在 SGPay 后台提了 5 元', actor: op2.id, actorLabel: 't10c-op2',
      });
      const exDownAfter = await excOf(T2.id, d06DedupeKey('balance_down', CH, D(1)));
      check('⑩ 进复核(PENDING_REVIEW,挂着审批单),没有直接关闭', closeRes.closedDirectly === false && exDownAfter?.status === 'PENDING_REVIEW' && !!exDownAfter.reviewApprovalId, `${closeRes.closedDirectly} · ${exDownAfter?.status}`);
    }

    // ══ ③ 边界漂移 ═══════════════════════════════════════════════════════════════
    console.log('③ 边界漂移:合并一致 → 两窗都不建单;合并后仍差 → 只为 N 建单');
    const T3 = await mkTenant('b');
    const o3a = await mkOrder(T3);
    setBalance(T3, '1000.00');
    await sweep([T3], D(1));
    await creditViaCallback(T3, o3a, at(D(2), '00:30')); // 我方记在 D2 快照(00:31)之前 → 窗口 D1
    setBalance(T3, '1000.00'); // 对方 D2 快照时还没进余额
    await sweep([T3], D(2));
    check('③前置 窗口 D1 我方多 99 元:待下一窗口', (await lastRun(T3.id, D(1)))?.pendingCount === 1);
    setBalance(T3, '1099.00'); // 对方在窗口 D2 里才入余额
    await sweep([T3], D(3));
    const r3a = await lastRun(T3.id, D(1)); const r3b = await lastRun(T3.id, D(2));
    check('③a 两个窗口都判「边界合并一致」,结论行写明', r3a?.consistentCount === 1 && /边界合并一致/.test(r3a.unresolvableReason ?? '') && r3b?.consistentCount === 1 && /边界合并一致/.test(r3b.unresolvableReason ?? ''), `${r3a?.unresolvableReason} | ${r3b?.unresolvableReason}`);
    check('③a 零差错单', (await excs(T3.id)).length === 0);
    const o3b = await mkOrder(T3);
    await creditViaCallback(T3, o3b, at(D(4), '00:30')); // 窗口 D3 我方 +99
    await sweep([T3], D(4)); // 对方仍 1099
    setBalance(T3, '1195.00'); // 窗口 D4 对方只 +96 —— 合并后差 3 元
    await sweep([T3], D(5));
    const e3 = await excs(T3.id);
    const ex3 = await excOf(T3.id, d06DedupeKey('balance_down', CH, D(3)));
    check('③b 合并后仍差:只为窗口 N(D3)建单,差额取 N 自己的 +9900', e3.length === 1 && ex3?.diffMinor === 9900n && snapRec(snapRec(ex3.theirsSnapshot).boundaryMerge).mergedDiffMinor === '300', j(e3.map((e) => [e.dedupeKey, e.diffMinor])));
    check('③b 窗口 N+1(D4)按自己的数继续:自己也超 → 待下一窗口', (await lastRun(T3.id, D(4)))?.pendingCount === 1);
    await sweep([T3], D(6));
    const ex3b = await excOf(T3.id, d06DedupeKey('balance_up', CH, D(4)));
    check('③c D4 与 D5(0 变化)合并仍差 → D4 自己建 balance_up(−9600)', ex3b?.diffMinor === -9600n && (await excs(T3.id)).length === 2, j(ex3b));

    // ══ ④ N+1 缺快照 → N 按自身建单 ═════════════════════════════════════════════════
    console.log('④ 窗口 N+1 缺快照 → 窗口 N 按自身建单');
    const T4 = await mkTenant('g');
    const o4 = await mkOrder(T4);
    setBalance(T4, '1000.00');
    await sweep([T4], D(1));
    await creditViaCallback(T4, o4, at(D(1)));
    await sweep([T4], D(2)); // 对方没变 → 待下一窗口
    // D3 整天没跑(缺快照),D4 才恢复。先拍 D4 快照,再让两轮窗口判定**同一时刻**跑(中间没有间隔闸错开):
    // 两边都看不到终局结论、都去建同一张单 —— 只许落 1 张,且两边都不报错(并发建单撞唯一约束的那一格)。
    const nowD4 = at(D(4), SNAP);
    const snapD4 = await takeBalanceSnapshotIfDue(T4, SGPAY_FIAT_ADAPTER, FIAT_CHANNEL_QUERIES[0], nowD4, () => nowD4);
    const race = await Promise.allSettled([judgeBalanceWindowsFor(T4, SGPAY_FIAT_ADAPTER, nowD4), judgeBalanceWindowsFor(T4, SGPAY_FIAT_ADAPTER, nowD4)]);
    const raceBuilt = race.map((r) => (r.status === 'fulfilled' ? r.value.builtExceptions : `rejected:${String((r as PromiseRejectedResult).reason).slice(0, 80)}`));
    check('④并发 两轮窗口判定同时建同一张单:都不报错、合计只新建 1 张、库里只有 1 张', snapD4 === 'taken' && race.every((r) => r.status === 'fulfilled') && raceBuilt.reduce<number>((n, b) => n + (typeof b === 'number' ? b : 0), 0) === 1 && (await excs(T4.id)).length === 1, j({ snapD4, raceBuilt }));
    const ex4 = await excOf(T4.id, d06DedupeKey('balance_down', CH, D(1)));
    check('④a 窗口 D1 按自身建单(+9900),写明下一窗口缺快照', ex4?.diffMinor === 9900n && /缺 2026-07-03 的余额快照/.test(String(snapRec(snapRec(ex4.theirsSnapshot).boundaryMerge).noMergeReason ?? '')), j(ex4?.theirsSnapshot));
    const r4b = await lastRun(T4.id, D(2)); const r4c = await lastRun(T4.id, D(3));
    check('④b 窗口 D2、D3 核不了(缺 D3 快照)', r4b?.unresolvableCount === 1 && /缺 2026-07-03/.test(r4b.unresolvableReason ?? '') && r4c?.unresolvableCount === 1 && /缺 2026-07-03/.test(r4c.unresolvableReason ?? ''), `${r4b?.unresolvableReason} | ${r4c?.unresolvableReason}`);

    // ══ ⑤ 缺一天快照 → 相关窗口核不了,不跨缺口计算 ═════════════════════════════════
    console.log('⑤ 缺一天快照 → 相关窗口核不了,不跨缺口计算');
    const T5 = await mkTenant('h');
    const o5 = await mkOrder(T5);
    setBalance(T5, '500.00');
    await sweep([T5], D(1));
    await creditViaCallback(T5, o5, at(D(2))); // 入账落在缺口里
    setBalance(T5, '777.77'); // 余额也在缺口里乱跳
    await sweep([T5], D(3));
    await sweep([T5], D(4));
    const r5a = await lastRun(T5.id, D(1)); const r5b = await lastRun(T5.id, D(2)); const r5c = await lastRun(T5.id, D(3));
    check('⑤a 窗口 D1 / D2 核不了,原因写明缺 D2 快照', r5a?.unresolvableCount === 1 && /缺 2026-07-02/.test(r5a.unresolvableReason ?? '') && r5b?.unresolvableCount === 1 && /缺 2026-07-02/.test(r5b.unresolvableReason ?? ''), `${r5a?.unresolvableReason} | ${r5b?.unresolvableReason}`);
    check('⑤b 缺口两侧不合并计算:零差错单(余额跳 +277.77、缺口里入账 99 都没有被拿来比)', (await excs(T5.id)).length === 0);
    check('⑤c 缺口之后的窗口 D3 照常判(一致)', r5c?.consistentCount === 1);

    // ══ ⑥ 手续费未知 → 核不了 ════════════════════════════════════════════════════════
    console.log('⑥ 窗口里有一单手续费未知(运营确认到账路径)→ 核不了');
    const T6 = await mkTenant('f');
    const op6 = await mkOperator(T6, 'op6');
    const o6a = await mkOrder(T6);
    const o6b = await mkOrder(T6);
    setBalance(T6, '1000.00');
    await sweep([T6], D(1));
    await creditViaCallback(T6, o6a, at(D(1)));
    stub.orders.set(o6b.id, { status: 'succeeded', actual: '100.00', fee: '1.00', no: `SG${o6b.id.slice(-10)}` });
    const man = await submitManualDeposit({ tenantId: T6.id, operatorId: op6.id, actorLabel: 't10c-op6' }, { kind: 'confirm', orderId: o6b.id, reason: 'E2E T10c 确认到账路径(不带通道手续费)', receivedAmount: '100.00' });
    check('⑥前置 确认到账直接执行、没有写通道手续费', man.pending === false && !('sgpayCredit' in snapRec((await prisma.depositOrder.findUniqueOrThrow({ where: { id: o6b.id } })).metadata)), j(man));
    await prisma.depositOrder.update({ where: { id: o6b.id }, data: { creditedAt: at(D(1), '13:00') } });
    setBalance(T6, '1198.00'); // 若把未知手续费按 0 算:我方 199 vs 对方 198 → 超;按真实 1 元算则一致 —— 两者都不许发生
    await sweep([T6], D(2));
    const r6 = await lastRun(T6.id, D(1));
    check('⑥ 核不了,原因写明「1 笔入账单手续费未知」,零差错单', r6?.unresolvableCount === 1 && /1 笔入账单手续费未知/.test(r6.unresolvableReason ?? '') && (await excs(T6.id)).length === 0, j(r6));

    // ══ ⑦ 查余额失败 → 下一小时重试;幂等 ═══════════════════════════════════════════
    console.log('⑦ 查余额失败 → 不写快照、健康表记失败;下一小时重试成功;同一天第二次不再查');
    const T7 = await mkTenant('r');
    await mkOrder(T7);
    setBalance(T7, '321.00');
    stub.failBalance.add(midOf.get(T7.id)!);
    const s7a = await sweep([T7], D(1), '00:31');
    const h7a = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: T7.id, sourceKey: 'sgpay:balance' } } });
    check('⑦a 查失败:不写快照,来源健康表 sgpay:balance 记失败(带原因)', s7a.snapshotFailures === 1 && (await snaps(T7.id)).length === 0 && h7a?.outcome === 'error' && /没拍成/.test(h7a.detail ?? '') && h7a.lastOkAt === null, j(h7a));
    stub.failBalance.delete(midOf.get(T7.id)!);
    const s7b = await sweep([T7], D(1), '01:31');
    const h7b = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: T7.id, sourceKey: 'sgpay:balance' } } });
    const sn7 = await snaps(T7.id);
    check('⑦b 下一小时重试成功:写快照(日期仍是当天),健康表转为 ok', s7b.snapshotsTaken === 1 && sn7.length === 1 && sn7[0].snapshotDate === D(1) && sn7[0].balanceMinor === 32100n && h7b?.outcome === 'ok' && !!h7b.lastOkAt, j({ sn7: sn7.map((s) => s.snapshotDate), h7b }));
    const daily7 = await prisma.reconSourceDaily.findMany({ where: { tenantId: T7.id, sourceKey: 'sgpay:balance' } });
    check('⑦c 当天计数:尝试 2 次、成功 1 次', daily7.reduce((n, d) => n + d.attempts, 0) === 2 && daily7.reduce((n, d) => n + d.successes, 0) === 1, j(daily7));
    const calls7 = balanceCalls(T7);
    const s7c = await sweep([T7], D(1), '02:31');
    check('⑦d 同一天第二次跑:不再查余额、不再写快照(幂等)', balanceCalls(T7) === calls7 && (await snaps(T7.id)).length === 1 && s7c.entries[0]?.snapshot === 'exists', `${balanceCalls(T7) - calls7} 次 · ${s7c.entries[0]?.snapshot}`);

    // 桩承重的入参是 mid:喂一个桩不认识的商户号(这个租户的 mid 从没在桩里登记余额)→ 对方拒绝,
    // 不写快照、不当成 0 余额。
    const TW = await mkTenant('w');
    await mkOrder(TW);
    const sW = await sweep([TW], D(1));
    const hW = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: TW.id, sourceKey: 'sgpay:balance' } } });
    check('⑦桩 余额桩按 mid 取:喂一个桩不认识的商户号 → 对方拒绝(10001),不写快照、不当成 0', sW.snapshotFailures === 1 && (await snaps(TW.id)).length === 0 && /被对方拒绝\(10001/.test(hW?.detail ?? ''), hW?.detail ?? '');

    // ══ ⑧ 日界按 UTC+8(租户时区 UTC−5)══════════════════════════════════════════════
    console.log('⑧ 租户时区 UTC−5:快照日期与窗口仍按 UTC+8;日界后 30 分钟之前不查');
    const T8 = await mkTenant('z', -300);
    const o8 = await mkOrder(T8);
    setBalance(T8, '1000.00');
    const calls8 = balanceCalls(T8);
    const s8a = await sweep([T8], D(1), '00:29'); // UTC+8 00:29 = 租户 6/30 11:29
    check('⑧a UTC+8 日界后 29 分钟:不查余额、不写快照', balanceCalls(T8) === calls8 && (await snaps(T8.id)).length === 0 && s8a.entries[0]?.snapshot === 'not_due', s8a.entries[0]?.snapshot);
    await sweep([T8], D(1), '00:31'); // = 租户 6/30 11:31
    const sn8 = await snaps(T8.id);
    check('⑧b 00:31 拍下的快照归属 UTC+8 的 07-01(不是租户时区的 06-30)', sn8.length === 1 && sn8[0].snapshotDate === D(1), j(sn8.map((s) => s.snapshotDate)));
    await creditViaCallback(T8, o8, at(D(2), '00:10')); // UTC+8 07-02 00:10 = 租户 07-01 11:10
    setBalance(T8, '1099.00');
    await sweep([T8], D(2), '00:31');
    const r8 = await lastRun(T8.id, D(1));
    check('⑧c 窗口按 UTC+8 快照时刻切:07-02 00:10 那单落在窗口 07-01,一致', r8?.consistentCount === 1 && (await runs(T8.id, '2026-06-30')).length === 0, j(r8));

    // ══ ⑨ 间隔闸:查余额与查单共用,查单优先 ═════════════════════════════════════════
    console.log('⑨ 同一商户号:查余额与查单间隔 ≥ 2 秒,查单(高优先级)先走');
    const T9 = await mkTenant('q');
    await mkOrder(T9);
    setBalance(T9, '10.00');
    const rt9 = sgpayRuntime(await prisma.tenant.findUniqueOrThrow({ where: { id: T9.id } }))!;
    await sleep(2_100); // 让 T9 的车道空下来
    const mark9 = stub.log.length;
    const probe1 = `probe1-${stamp}`; const probe2 = `probe2-${stamp}`;
    const p1 = await sgpayQueryDeposit(rt9, probe1); // 高优先级,立刻放行
    check('⑨桩 查单桩按 order_no 取:喂一个桩里没有的单号 → 10117 查无此单(不是成功)', p1.code === 10117, `${p1.code}`);
    const lowSweep = sweep([T9], D(1)); // 余额查询(低优先级)排进车道,要等 2 秒
    await sleep(1_000);
    const high2 = sgpayQueryDeposit(rt9, probe2); // 高优先级后到,但插到余额查询前面
    await Promise.all([lowSweep, high2]);
    const seq9 = stub.log.slice(mark9).filter((l) => l.mid === midOf.get(T9.id));
    check('⑨a 到桩顺序:查单 → 查单(后到的高优先级插队)→ 查余额', j(seq9.map((l) => l.key)) === j([probe1, probe2, midOf.get(T9.id)]) && seq9[2]?.kind === 'balance', j(seq9.map((l) => `${l.kind}:${l.key}`)));
    const gaps9 = seq9.slice(1).map((l, i) => l.at - seq9[i].at);
    check('⑨b 同一商户号相邻两次请求(含查余额)间隔 ≥ 2 秒(允许 100ms 抖动)', gaps9.length === 2 && gaps9.every((g) => g >= 1_900), j(gaps9));
    check('⑨c 余额快照照常落库', (await snaps(T9.id)).length === 1);
    // 后台「测试连接」(`api/admin/fiatpay` 的 testConnection)是 sgpayQueryBalance 的另一个调用方,调法就是
    // 不传优先级:行为应当只是多等闸,返回原样。
    const tcStart = Date.now();
    const tc = await sgpayQueryBalance(rt9);
    const mid9Log = stub.log.filter((l) => l.mid === midOf.get(T9.id));
    const tcLog = mid9Log[mid9Log.length - 1];
    const prevLog = mid9Log[mid9Log.length - 2];
    const tcGap = tcLog && prevLog ? tcLog.at - prevLog.at : -1;
    check('⑨d 「测试连接」同一调法:返回原样(balance / available_balance 两个字段都在),且同样过闸(距上一次 ≥ 2 秒)',
      tc.code === 200 && tc.data?.balance === '10.00' && tc.data?.available_balance === '0.01' && tcLog?.kind === 'balance' && tcGap >= 1_900 && Date.now() - tcStart < 5_000,
      j({ code: tc.code, gap: tcGap }));

    // ══ ⑪ 跨租户 ═══════════════════════════════════════════════════════════════
    console.log('⑪ 跨租户:B 的快照与入账不进 A 的窗口');
    const TA = await mkTenant('xa'); const TB = await mkTenant('xb');
    await mkOrder(TA);
    const oB = await mkOrder(TB);
    setBalance(TA, '1000.00'); setBalance(TB, '500.00');
    const s11 = await sweep([TA, TB], D(1));
    check('⑪a 两个租户各自按自己的商户号拍快照', s11.snapshotsTaken === 2 && (await snaps(TA.id))[0]?.balanceMinor === 100000n && (await snaps(TB.id))[0]?.balanceMinor === 50000n);
    await creditViaCallback(TB, oB, at(D(1)));
    setBalance(TB, '599.00');
    const s11b = await sweep([TA], D(2));
    check('⑪b onlyTenantIds 只扫指定租户', s11b.entries.length === 1 && s11b.entries[0].tenantId === TA.id && (await snaps(TB.id)).length === 1, j(s11b.entries.map((e) => e.tenantId)));
    await sweep([TB], D(2));
    const rA = await lastRun(TA.id, D(1)); const rB = await lastRun(TB.id, D(1));
    check('⑪c A 的窗口没有 B 的入账(0 笔、0 变化 → 一致),B 的窗口自己一致', rA?.consistentCount === 1 && rA.unresolvableReason === null && rB?.consistentCount === 1, `${j(rA)} | ${j(rB)}`);
    check('⑪d 两边零差错单、快照各 2 张', (await excs(TA.id)).length === 0 && (await excs(TB.id)).length === 0 && (await snaps(TA.id)).length === 2 && (await snaps(TB.id)).length === 2);
    const aLog = stub.log.filter((l) => l.kind === 'balance' && l.mid === midOf.get(TB.id)).length;
    check('⑪e B 的余额只用 B 自己的商户号查(2 次)', aLog === 2, `${aLog}`);

    // ══ 收尾:删夹具并回查为 0 ═══════════════════════════════════════════════════════
    console.log('收尾:删除夹具数据并回查残留');
    await purgeTenants(allTenantIds);
    const left = {
      snapshots: await prisma.channelBalanceSnapshot.count({ where: { tenantId: { in: allTenantIds } } }),
      health: await prisma.reconSourceHealth.count({ where: { tenantId: { in: allTenantIds } } }),
      daily: await prisma.reconSourceDaily.count({ where: { tenantId: { in: allTenantIds } } }),
      runs: await prisma.reconRun.count({ where: { tenantId: { in: allTenantIds } } }),
      exceptions: await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } }),
      approvals: await prisma.approvalRequest.count({ where: { tenantId: { in: allTenantIds } } }),
      orders: await prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } }),
      journals: await prisma.journalEntry.count({ where: { tenantId: { in: allTenantIds } } }),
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

runE2E(main, 'T10c D06 法币余额粗核 E2E');
