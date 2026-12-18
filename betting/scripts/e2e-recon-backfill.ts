// 对账「历史回补」E2E(betting_test 专用)。T9c,战役「对账优化」(D-580 · D-581)。
// 运行(两种模式,各自自建租户、各自收尾):
//   · 判定层 + 执行器(进程内):node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-backfill.ts
//   · 接口(真实路由,要一个指向 betting_test 的实例):BASE_URL=http://localhost:3174 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-backfill.ts
//   给了 BASE_URL 只跑接口段(`httpMain`),没给只跑进程内段(`main`)—— 聚合器两边各登记一条。
//
// ── 分段 ──────────────────────────────────────────────────────────────────
// 本文件随 T9c 三段逐步加场景。**第①段(判定层)**直调单窗口函数(`runCryptoRecheckRound` 以
// `BACKFILL` 轮次 · `runD05ForTenantChannel` 以 `BACKFILL` 轮次 · 熔断放行服务函数)。
// **第②段(执行器 + 接口)**:进程内经服务层发起 / 取消 / 列表、经 `runReconBackfillTick(…, { onlyTenantIds })` 推进
// (卡第 3 节 ① 加密三天全流程 · ④ 单任务与发起校验[并发连跑两遍] · ⑤ 取消 · ⑥ 失败[桩按地址 + 时间窗在第 2 天回非 JSON]
// · 法币一天全流程 · 列表按租户);接口段走真实路由(⑨ 别的租户读不到 / 取消不了 · 无 recon.manage 403 · 未登录 401
// · 发起 / 取消写审计 · 并发 HTTP 发起只成一个)。
// **第③段(失败信号改黄灯,D-592)**:⑥ 的第 2 天改经调度器真实入口 `runDueJobs` 跑(注入一条测试 key 的任务,run =
// 生产入口 `runReconBackfillJob`,降级判据借 `DEGRADED_OF['recon-backfill']` 同一个函数):失败那一轮调度器不记失败
// (outcome.ok)· summary 失败计数 = 1 · 降级判定为黄(`classifyCron` = warn)· 告警通道收到 warn 不是 critical。
//
// ── 载体:本地 HTTP 桩,按真实入参返回 ───────────────────────────────────────
//   · TronGrid:`/v1/accounts/{地址}/transactions/trc20` 按 **地址(收或付)· 代币合约 · 时间窗** 过滤;
//     `/wallet/gettransactioninfobyid` 按 **交易哈希** 点查;`/wallet/getnowblock` 给链头。每笔链上事实两个开关:
//     `listed`(列表接口吐不吐它)· `onChain`(点查还在不在)—— 「链上消失」= 两个都关。
//   · SGPay:`/api/v3/deposits/query` 按 **order_no** 返回那一张单,单号不在桩里 = 查无此单。
// 链登记表在模块加载时读 env,所以先起桩、再 `import()` 业务模块。平台第三方 key 摘掉(不打印,收尾还原)。
//
// ── 第①段覆盖(卡第 3 节 ②③⑦⑧ + 「定时轮 / 复核轮行为不变」)────────────────────────
//   ⓪ 测量工具:桩按窗口时间取 —— 喂一个没有链上事实的窗口日,本轮取到 0 笔(列表请求的时间窗 = 那天的日界)
//   ② 旧观测不冒充:库里有该窗口旧观测、桩本轮不返回 → 判「我方有、链上没有」,不判一致;新单标「历史回补发现」;
//      回补轮不带本轮事实键直调维度函数 → 当场拒绝、不落结论(机器约束)
//   ③ 老窗口判法:窗口距今 10 天 → 已入账充值链上不见判重组(D01)、已确认提现判重组(D02)、归集缺记录判字段不符(D03);
//      距今 3 天 → 按定时轮判(theirs_missing / theirs_missing / 待判)
//   ⑦ 熔断:回补轮自成一组 —— 定时轮已有 OPEN 熔断也照样开自己的一条;再推同窗口不重复熔断 / 不重复告警;
//      放行后按回补轮重判(取数与勾对的结论行都是 BACKFILL)生效;法币 D05 的回补熔断放行同样按原轮次重判
//   ⑧ 法币:D05 回补 2 天,第二次回补同窗口重新查单(桩收到的查单次数增加);复核轮第二次仍复用存证(行为不变)
//   ⑩ 定时轮 / 复核轮行为不变:同一「10 天前」窗口,定时轮仍读全窗口观测(判一致),T+1 复核仍判 theirs_missing
//      不判重组(与窗口多老无关);熔断分组、复核发现标记保持原样(单测另钉)
//   ⑪ 不动钱:分录 / 余额 / 订单状态 / 提现状态前后不变
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Tenant, DepositOrder } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant, purgeTenants, countTenantRows, onCleanup } from './e2eCleanup';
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

const NILE = 'NILE' as const;
const DAY = 86_400_000;
const HOUR = 3_600_000;

// ── 合法格式的 TRON 地址(D02/D03 用 addrKey 解码,不能用占位串)──────────────────────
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
const mkTx = () => crypto.randomBytes(32).toString('hex');

// ── TronGrid 桩 ────────────────────────────────────────────────────────────
interface ChainFact { txid: string; idx: number; from: string; to: string; value: bigint; ts: number; listed: boolean; onChain: boolean }
const chain: ChainFact[] = [];
let headMs = 0;
let tokenForStub: { symbol: string; contract: string; decimals: number } = { symbol: '', contract: '', decimals: 0 };
const pointQueryLog: string[] = [];
const listLog: { addr: string; min: number; max: number }[] = [];
const failListWindows: { addr: string; start: number; end: number }[] = [];

function tronRow(f: ChainFact) {
  return {
    // T8h-1:真实 TronGrid 响应**没有 `event_index`**(`verify/t07a/实测记录.md`),桩照真实形状不带。
    transaction_id: f.txid, from: f.from, to: f.to, value: f.value.toString(), block_timestamp: f.ts,
    token_info: { symbol: tokenForStub.symbol, address: tokenForStub.contract, decimals: tokenForStub.decimals, name: tokenForStub.symbol },
    type: 'Transfer',
  };
}
function startTronGridStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        const m = (req.url ?? '').match(/^\/v1\/accounts\/([^/]+)\/transactions\/trc20\?(.*)$/);
        if (!m) { res.statusCode = 404; res.end('{}'); return; }
        const addr = decodeURIComponent(m[1]);
        const qs = new URLSearchParams(m[2]);
        const min = Number(qs.get('min_timestamp')); const max = Number(qs.get('max_timestamp'));
        listLog.push({ addr, min, max });
        // 第②段 ⑥:某个地址在某个窗口日的列表请求回一段不是 JSON 的 200 —— 取数层 `res.json()` 抛错(真实的「取数抛错」,
        // 不是「核不了」)。按真实入参(地址 + 时间窗)命中,别的地址 / 别的日子照常。
        if (failListWindows.some((w) => w.addr === addr && min >= w.start && max <= w.end)) { res.end('<<stub: not json>>'); return; }
        if (qs.has('fingerprint')) { res.end(JSON.stringify({ data: [], meta: {} })); return; }
        const rows = chain.filter((f) => f.listed && (f.from === addr || f.to === addr)
          && qs.get('contract_address') === tokenForStub.contract && f.ts >= min && f.ts <= max);
        res.end(JSON.stringify({ data: rows.slice(0, 200).map(tronRow), meta: rows.length > 200 ? { fingerprint: 'p2' } : {} }));
        return;
      }
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if ((req.url ?? '').startsWith('/wallet/getnowblock')) {
          res.end(JSON.stringify({ block_header: { raw_data: { number: 1, timestamp: headMs } } }));
          return;
        }
        if ((req.url ?? '').startsWith('/wallet/gettransactioninfobyid')) {
          const value = (JSON.parse(body || '{}') as { value?: string }).value ?? '';
          pointQueryLog.push(value);
          const hits = chain.filter((f) => f.onChain && f.txid === value);
          if (hits.length === 0) { res.end('{}'); return; }
          const log: ({ data: string } | null)[] = [];
          for (const f of hits) { while (log.length < f.idx) log.push(null); log[f.idx] = { data: f.value.toString(16).padStart(64, '0') }; }
          res.end(JSON.stringify({ id: value, log }));
          return;
        }
        res.statusCode = 404; res.end('{}');
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

// ── SGPay 桩:按 order_no 返回那一张单 ─────────────────────────────────────────
const SG_API_KEY = 'e2e-t9c-api-key-0001';
const SG_SIGN_KEY = 'e2e-t9c-sign-key-0002';
const CH = 'sgpay';
interface StubOrder { status: 'inprogress' | 'succeeded' | 'failed'; actual: string; fee: string; no: string }
const sg = { orders: new Map<string, StubOrder>(), log: [] as { orderNo: string; mid: string }[] };
function startSgpayStub(): Promise<{ url: string; close: () => void }> {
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
          sg.orders.set(orderNo, { status: 'inprogress', actual: '', fee: '', no });
          return send({ code: 200, message: 'OK', data: { no, order_no: orderNo, url: 'https://stub.example.com/cashier/x' } });
        }
        if (req.url === '/api/v3/deposits/query') {
          sg.log.push({ orderNo, mid });
          const o = sg.orders.get(orderNo);
          if (!o) return send({ code: 10117, message: '订单不存在' });
          return send({
            code: 200, message: 'OK',
            data: { mid, no: o.no, order_no: orderNo, amount: '720.00', actual_amount: o.actual, fee: o.fee, status: o.status, sign: 'stub-sign-derived' },
          });
        }
        send({ code: -9999, message: 'unknown path' });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }));
  });
}

async function main() {
  const grid = await startTronGridStub();
  onCleanup('本地 TronGrid 桩', async () => grid.close());
  const sgStub = await startSgpayStub();
  onCleanup('本地 SGPay 桩', async () => sgStub.close());
  process.env.TRONGRID_URL_NILE = grid.url; // 必须在 import 业务模块之前(env 在模块加载时被读)
  process.env.SGPAY_E2E_ALLOW_LOCAL = '1';

  const { networkConfig } = await import('../src/lib/networks');
  const { runChainEvidenceForTenantNetwork, tronFactKey } = await import('../src/lib/chainEvidence');
  const { runD01ForTenantNetwork, runCryptoRecheckRound } = await import('../src/lib/cryptoRecon');
  const { decideCircuitBreak } = await import('../src/lib/reconCircuitBreakActions');
  const { dayWindowBounds, dimensionOf } = await import('../src/lib/chainEvidenceSpec');
  const { tenantDayStr } = await import('../src/lib/reconEvidenceSpec');
  const { CIRCUIT_BREAKER_THRESHOLD } = await import('../src/lib/cryptoReconSpec');
  const { creditCryptoTransfer, createSgpayOrder } = await import('../src/lib/deposits');
  const { requestWithdrawal, approveWithdrawal, claimQueuedPayouts, markPayoutSent, confirmPayout } = await import('../src/lib/withdrawals');
  const { getOrCreateAccount, postJournal } = await import('../src/lib/ledger');
  const { payoutBaseUnits } = await import('../src/lib/fundsMath');
  const { encryptSecret } = await import('../src/lib/secretBox');
  const { sgpaySign } = await import('../src/lib/sgpaySign');
  const { runD05ForTenantChannel } = await import('../src/lib/fiatRecon');
  const { d05RecheckDedupeKey, fiatObservationFactKey } = await import('../src/lib/fiatReconSpec');
  const { POST: paymentsPost } = await import('../src/app/api/integrations/payments/[channel]/route');

  const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY'] as const;
  const saved: Record<string, string | undefined> = {};
  for (const k of KEY_ENVS) { saved[k] = process.env[k]; delete process.env[k]; }
  onCleanup('还原平台第三方 / 节点 key(不打印)', async () => {
    for (const k of KEY_ENVS) { if (saved[k] !== undefined) process.env[k] = saved[k]; else delete process.env[k]; }
  });

  const cfg = networkConfig(NILE);
  const TOKEN = cfg.payoutToken!;
  tokenForStub = { symbol: TOKEN.symbol, contract: TOKEN.contract, decimals: TOKEN.decimals };
  check('前置:Nile 走本地桩', cfg.rpcUrl === grid.url, cfg.rpcUrl);
  check('前置:Nile 有出款代币', !!cfg.payoutToken);
  if (failed) { process.exitCode = 1; return; }

  const CHAIN_DIM = dimensionOf(NILE);
  const stamp = Date.now().toString(36);
  // 窗口 W = 今天(UTC,夹具租户时区 0):订单由真实入口建,createdAt = 此刻,必须落在 W 里。
  // 「距今 N 天」靠 `now` 参数推进(取数层与判定层都读它),不改夹具的时间戳。
  const W = tenantDayStr(new Date(), 0);
  const { start, end } = dayWindowBounds(W, 0);
  const S = new Date(end.getTime() + HOUR + 1);            // 定时轮
  const AGE2 = new Date(start.getTime() + 2 * DAY + 2 * HOUR);   // 距今 2 天
  const AGE3 = new Date(start.getTime() + 3 * DAY + 2 * HOUR);   // 距今 3 天
  const AGE10 = new Date(start.getTime() + 10 * DAY + 2 * HOUR); // 距今 10 天
  const u = (n: number) => BigInt(n) * 10n ** BigInt(TOKEN.decimals);
  let tsSeq = 0;
  const addFact = (p: { from: string; to: string; value: bigint }): ChainFact => {
    const f: ChainFact = { txid: mkTx(), idx: 0, from: p.from, to: p.to, value: p.value, ts: start.getTime() + 60_000 * (++tsSeq), listed: true, onChain: true };
    chain.push(f);
    return f;
  };
  const gone = (f: ChainFact) => { f.listed = false; f.onChain = false; };
  // T8h-1:桩不带 `event_index` 后,取数层的事实键是复合键「交易号:币:付:收:额」—— 直接调取数层同一个函数算,不手抄。
  const fk = (f: ChainFact) => tronFactKey({ transaction_id: f.txid, from: f.from, to: f.to, value: f.value.toString() }, TOKEN.symbol);
  const alerts: unknown[] = [];
  const opsAlertFn = async (a: unknown) => { alerts.push(a); };

  const allTenantIds: string[] = [];
  async function mkTenant(tag: string, treasury: string[]) {
    const t = await prisma.tenant.create({
      data: {
        slug: `e2e-t9c-${tag}-${stamp}`, name: `T9c 回补 E2E · ${tag}`, status: 'ACTIVE',
        config: { timezone: 0, custody: { enabled: [NILE], tron: { verified: true }, treasury: { tron: treasury } } },
      },
    });
    trackTenant(t.id);
    allTenantIds.push(t.id);
    return t;
  }
  const reload = (id: string) => prisma.tenant.findUniqueOrThrow({ where: { id } });
  async function mkPlayer(tenantId: string, tag: string, depositAddr: string | null) {
    const user = await prisma.user.create({ data: { tenantId, username: `t9c-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) } });
    if (depositAddr) await prisma.depositAddress.create({ data: { tenantId, userId: user.id, family: 'TRON', address: depositAddr, derivationIndex: 0 } });
    return user;
  }
  async function credit(depositAddr: string, f: ChainFact, label: string) {
    const r = await creditCryptoTransfer({ network: NILE, token: TOKEN, txHash: f.txid, logIndex: f.idx, toAddress: depositAddr, baseUnits: f.value, confirmations: cfg.confirmations });
    check(`前置:${label} 已入账`, r.status === 'credited', j(r));
    return prisma.depositOrder.findFirstOrThrow({ where: { txHash: f.txid, logIndex: f.idx } });
  }
  const AMOUNT = 3_000n; const FEE = 100n; const NET = AMOUNT - FEE;
  const NET_BASE = payoutBaseUnits(NET, TOKEN.decimals);
  async function fundPlayer(tenantId: string, userId: string) {
    await prisma.$transaction(async (tx) => {
      const userAcc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
      const extAcc = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 'e2e-recon-backfill 测试夹具:每次跑都是新租户,给稳定键无意义',
        tenantId, type: 'DEPOSIT', metadata: { reason: 'e2e-t9c-fund' },
        postings: [{ account: extAcc, amount: -50_000n }, { account: userAcc, amount: 50_000n }],
      });
    });
  }
  async function mkConfirmedWithdrawal(tenantId: string, userId: string, payee: string, txid: string): Promise<string> {
    const row = await requestWithdrawal({
      tenantId, userId, usdAmount: AMOUNT, feeCents: FEE, netCents: NET,
      payoutCurrency: TOKEN.symbol, payoutAmount: '29', rate: 1, network: NILE, toAddress: payee,
      payoutTokenContract: TOKEN.contract, payoutTokenDecimals: TOKEN.decimals,
    });
    await approveWithdrawal({ transactionId: row.id, tenantId, actorLabel: 'e2e', isPlatform: false });
    await claimQueuedPayouts(tenantId, 50);
    await markPayoutSent({ transactionId: row.id, tenantId, isPlatform: false, txHash: txid, actorLabel: 'e2e' });
    const conf = await confirmPayout(row.id, `${NILE}:${txid}:0`);
    check(`前置:提现 ${row.id.slice(0, 8)} 已确认`, conf === 'ok', String(conf));
    return row.id;
  }
  const snap = (e: { theirsSnapshot: unknown } | null | undefined) => ((e?.theirsSnapshot ?? {}) as Record<string, unknown>);
  const openedBy = async (tenantId: string, excId: string) =>
    (await prisma.auditLog.findFirst({ where: { tenantId, action: 'recon.exception.opened', targetId: excId } }))?.actorLabel ?? null;

  // ══ 夹具(加密)══════════════════════════════════════════════════════════════
  // B:② 旧观测不冒充
  const DEP_B = tronAddr(); const TREAS_B = tronAddr();
  const tB = await mkTenant('b', [TREAS_B]);
  await mkPlayer(tB.id, 'b', DEP_B);
  const fB1 = addFact({ from: tronAddr(), to: DEP_B, value: u(5) });
  const orderB1 = await credit(DEP_B, fB1, 'B 充值 5');

  // 老窗口判法:同一份形状各造一套 —— O10(距今 10 天)、O3(距今 3 天)
  async function mkAgeTenant(tag: string) {
    const DEP = tronAddr(); const TREAS = tronAddr(); const PAYEE = tronAddr();
    const t = await mkTenant(tag, [TREAS]);
    const player = await mkPlayer(t.id, tag, DEP);
    await fundPlayer(t.id, player.id);
    const fDep = addFact({ from: tronAddr(), to: DEP, value: u(6) });          // 已入账充值,之后链上消失
    const order = await credit(DEP, fDep, `${tag} 充值 6`);
    const fWd = addFact({ from: TREAS, to: PAYEE, value: NET_BASE });          // 已确认提现,之后链上消失
    const wdId = await mkConfirmedWithdrawal(t.id, player.id, PAYEE, fWd.txid);
    const fSweep = addFact({ from: DEP, to: TREAS, value: u(2) });             // 充值地址 → 国库,始终没有归集记录
    return { t, DEP, TREAS, fDep, order, fWd, wdId, fSweep };
  }
  const o10 = await mkAgeTenant('o10');
  const o3 = await mkAgeTenant('o3');

  // R:⑩ 定时轮 / 复核轮行为不变(同一「10 天前」窗口)
  const DEP_R = tronAddr(); const TREAS_R = tronAddr();
  const tR = await mkTenant('r', [TREAS_R]);
  await mkPlayer(tR.id, 'r', DEP_R);
  const fR1 = addFact({ from: tronAddr(), to: DEP_R, value: u(4) });
  const orderR1 = await credit(DEP_R, fR1, 'R 充值 4');

  // H:⑦ 熔断分组与放行按原轮次
  const DEP_H = tronAddr(); const TREAS_H = tronAddr();
  const tH = await mkTenant('h', [TREAS_H]);
  await mkPlayer(tH.id, 'h', DEP_H);
  const fH0 = addFact({ from: tronAddr(), to: DEP_H, value: u(2) });
  await credit(DEP_H, fH0, 'H 充值 2');

  // ── ⑪ 基线 ──
  const moneyTenants = [tB.id, o10.t.id, o3.t.id, tR.id, tH.id];
  async function moneySnapshot() {
    const [je, po, accts, orders, wds] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId: { in: moneyTenants } } }),
      prisma.posting.count({ where: { journalEntry: { tenantId: { in: moneyTenants } } } }),
      prisma.account.findMany({ where: { tenantId: { in: moneyTenants } }, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
      prisma.depositOrder.findMany({ where: { tenantId: { in: moneyTenants } }, select: { id: true, status: true }, orderBy: { id: 'asc' } }),
      prisma.transaction.findMany({ where: { tenantId: { in: moneyTenants }, type: 'WITHDRAWAL' }, select: { id: true, status: true, payoutStatus: true }, orderBy: { id: 'asc' } }),
    ]);
    return j({ je, po, accts, orders, wds });
  }
  const moneyBefore = await moneySnapshot();

  // 每个加密夹具租户先按定时轮跑一遍(当天链上事实都在,落下观测),之后再让事实从链上消失。
  headMs = S.getTime();
  // 老窗口两套租户里「充值地址 → 国库」那笔没有归集记录,D01 定时轮就会把它记成 1 张不明来款(T8a 原判,与本卡无关)。
  for (const [t, expectBuilt] of [[tB, 0], [o10.t, 1], [o3.t, 1], [tR, 0]] as const) {
    const ev = await runChainEvidenceForTenantNetwork(await reload(t.id), NILE, W, { trigger: 'SCHEDULED', now: S });
    check(`前置:${t.slug} 定时轮取数取全`, ev.status === 'complete', j({ status: ev.status, reason: ev.reason }));
    const d01 = await runD01ForTenantNetwork(await reload(t.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn });
    check(`前置:${t.slug} 定时轮 D01 建单 ${expectBuilt}`, d01.builtExceptions === expectBuilt, j(d01.tally));
  }

  // ══ ⓪ 测量工具:按窗口取,喂一个没有事实的窗口日取不到 ══════════════════════════════
  const Wm5 = tenantDayStr(new Date(start.getTime() - 5 * DAY + 12 * HOUR), 0);
  const bm5 = dayWindowBounds(Wm5, 0);
  listLog.length = 0;
  headMs = AGE10.getTime();
  const rEmpty = await runCryptoRecheckRound(await reload(tB.id), NILE, Wm5, 'BACKFILL', { now: AGE10, dims: ['D01'], opsAlertFn });
  check('⓪喂错窗口日(W-5,那天没有链上事实):本轮取到 0 笔', rEmpty.evidence.status === 'complete' && rEmpty.evidence.seenFactKeys.length === 0, j({ s: rEmpty.evidence.status, n: rEmpty.evidence.seenFactKeys.length }));
  check('⓪列表请求带的时间窗就是 W-5 那天的日界(不是一把全拿)', listLog.length > 0 && listLog.every((l) => l.min >= bm5.start.getTime() && l.max <= bm5.end.getTime()), j(listLog.slice(0, 2)));

  // ══ ② 旧观测不冒充 ═══════════════════════════════════════════════════════════════
  gone(fB1);
  headMs = AGE2.getTime();
  const excB0 = await prisma.reconException.count({ where: { tenantId: tB.id } });
  const rB = await runCryptoRecheckRound(await reload(tB.id), NILE, W, 'BACKFILL', { now: AGE2, opsAlertFn });
  check('②回补轮本轮没取到 B1(seenFactKeys 为空)', rB.evidence.status === 'complete' && rB.evidence.seenFactKeys.length === 0, j({ s: rB.evidence.status, n: rB.evidence.seenFactKeys.length }));
  check('②三个维度都没抛错', rB.errors.length === 0, j(rB.errors.map((e) => [e.dimension, String(e.error)])));
  const oldObsB = await prisma.reconObservation.count({ where: { tenantId: tB.id, dimension: CHAIN_DIM, factKey: fk(fB1) } });
  check('②B1 的旧观测仍在库里', oldObsB >= 1, String(oldObsB));
  const excB = await prisma.reconException.findMany({ where: { tenantId: tB.id } });
  const tmB = excB.find((e) => e.orderId === orderB1.id);
  check('②判「我方有、链上没有」(theirs_missing),不是一致', excB.length === excB0 + 1 && tmB?.kind === 'theirs_missing', j(excB.map((e) => [e.kind, e.orderId === orderB1.id])));
  const runB = await prisma.reconRun.findFirst({ where: { tenantId: tB.id, dimension: `D01:${NILE}`, windowDate: W }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });
  check('②该窗口最新 D01 结论 = BACKFILL 那一轮:一致 1(只剩 D20 凭证)· 不一致 1', runB?.trigger === 'BACKFILL' && runB.mismatchCount === 1 && runB.consistentCount === 1, j(runB && [runB.trigger, runB.consistentCount, runB.mismatchCount]));
  const chainRunB = await prisma.reconRun.count({ where: { tenantId: tB.id, dimension: CHAIN_DIM, windowDate: W, trigger: 'BACKFILL' } });
  check('②取数层也按 BACKFILL 落了一行(取数与勾对同一次调用)', chainRunB === 1, String(chainRunB));
  check('②新单快照标「历史回补发现」', snap(tmB).detectedBy === 'BACKFILL' && snap(tmB).detectedByLabel === '历史回补发现', j(tmB?.theirsSnapshot));
  check('②建单审计的操作人 = 系统(历史回补发现)', !!tmB && (await openedBy(tB.id, tmB.id)) === '系统(历史回补发现)', String(tmB && await openedBy(tB.id, tmB.id)));
  // 机器约束:回补轮不带本轮事实键直调维度函数 → 当场拒绝,不落结论
  const runsBBefore = await prisma.reconRun.count({ where: { tenantId: tB.id } });
  let guardMsg = '';
  try { await runD01ForTenantNetwork(await reload(tB.id), NILE, W, { trigger: 'BACKFILL', now: AGE2, opsAlertFn }); } catch (e) { guardMsg = e instanceof Error ? e.message : String(e); }
  check('②回补轮不带本轮事实键直调 D01 → 拒绝(不读旧观测冒充本轮)', /历史回补/.test(guardMsg), guardMsg);
  check('②被拒那次不落结论行', (await prisma.reconRun.count({ where: { tenantId: tB.id } })) === runsBBefore);

  // ══ ③ 老窗口判法 ═══════════════════════════════════════════════════════════════
  for (const o of [o10, o3]) { gone(o.fDep); gone(o.fWd); }
  pointQueryLog.length = 0;
  headMs = AGE10.getTime();
  const r10 = await runCryptoRecheckRound(await reload(o10.t.id), NILE, W, 'BACKFILL', { now: AGE10, opsAlertFn });
  check('③(10 天)回补轮三个维度都没抛错', r10.errors.length === 0, j(r10.errors.map((e) => [e.dimension, String(e.error)])));
  const exc10 = await prisma.reconException.findMany({ where: { tenantId: o10.t.id } });
  const d01_10 = exc10.find((e) => e.orderId === o10.order.id);
  const d02_10 = exc10.find((e) => e.withdrawalId === o10.wdId);
  const d03_10 = exc10.find((e) => e.dimension === 'D03' && e.chainRef === o10.fSweep.txid);
  check('③(10 天)已入账充值链上不见 → reorg · D01 · 严重', d01_10?.kind === 'reorg' && d01_10.dimension === 'D01' && d01_10.severity === 'CRITICAL', j(d01_10 && [d01_10.kind, d01_10.dimension, d01_10.severity]));
  check('③(10 天)reorg 快照写明是回补判的', typeof snap(d01_10).detail === 'string' && String(snap(d01_10).detail).includes('历史回补') && snap(d01_10).detectedBy === 'BACKFILL', j(d01_10?.theirsSnapshot));
  check('③(10 天)点查拿的是那笔单自己的哈希', pointQueryLog.includes(o10.fDep.txid), j(pointQueryLog));
  check('③(10 天)已确认提现链上不见 → reorg · D02', d02_10?.kind === 'reorg' && d02_10.dimension === 'D02', j(d02_10 && [d02_10.kind, d02_10.dimension]));
  check('③(10 天)归集缺记录 → field_diff · D03(归集记录缺失)', d03_10?.kind === 'field_diff' && snap(d03_10).detail === '归集记录缺失,补录未捕回', j(d03_10 && [d03_10.kind, snap(d03_10).detail]));
  check('③(10 天)回补新建恰好 3 张(另 1 张是定时轮就有的不明来款)', exc10.length === 4 && exc10.filter((e) => snap(e).detectedBy === 'BACKFILL').length === 3 && exc10.some((e) => e.kind === 'unidentified_inflow'), j(exc10.map((e) => [e.dimension, e.kind])));

  headMs = AGE3.getTime();
  const r3 = await runCryptoRecheckRound(await reload(o3.t.id), NILE, W, 'BACKFILL', { now: AGE3, opsAlertFn });
  check('③(3 天)回补轮三个维度都没抛错', r3.errors.length === 0, j(r3.errors.map((e) => [e.dimension, String(e.error)])));
  const exc3 = await prisma.reconException.findMany({ where: { tenantId: o3.t.id } });
  const d01_3 = exc3.find((e) => e.orderId === o3.order.id);
  const d02_3 = exc3.find((e) => e.withdrawalId === o3.wdId);
  check('③(3 天)已入账充值链上不见 → 按定时轮判 theirs_missing,不判重组', d01_3?.kind === 'theirs_missing', j(d01_3 && [d01_3.kind, d01_3.dimension]));
  check('③(3 天)已确认提现链上不见 → theirs_missing,不判重组', d02_3?.kind === 'theirs_missing' && d02_3.dimension === 'D02', j(d02_3 && [d02_3.kind, d02_3.dimension]));
  check('③(3 天)归集缺记录 → 仍待判(不建 D03 单)', !exc3.some((e) => e.dimension === 'D03') && r3.results.D03?.tally.pendingCount === 1, j(r3.results.D03?.tally));
  check('③(3 天)全窗口没有一张 reorg', !exc3.some((e) => e.kind === 'reorg'), j(exc3.map((e) => e.kind)));

  // ══ ⑩ 定时轮 / 复核轮行为不变(同一「10 天前」窗口)════════════════════════════════
  gone(fR1);
  headMs = AGE10.getTime();
  const rR1 = await runCryptoRecheckRound(await reload(tR.id), NILE, W, 'RECHECK_T1', { now: AGE10, dims: ['D01'], opsAlertFn });
  const excR1 = await prisma.reconException.findMany({ where: { tenantId: tR.id } });
  check('⑩T+1 复核遇到 10 天前的窗口,已入账那笔消失 → 仍 theirs_missing(不按窗口年龄改判)', excR1.length === 1 && excR1[0].kind === 'theirs_missing' && excR1[0].orderId === orderR1.id, j(excR1.map((e) => e.kind)));
  check('⑩T+1 复核的标仍是「T+1 复核发现」', snap(excR1[0]).detectedBy === 'RECHECK_T1' && snap(excR1[0]).detectedByLabel === 'T+1 复核发现', j(excR1[0]?.theirsSnapshot));
  check('⑩T+1 复核结论行 trigger 仍是 RECHECK_T1', rR1.results.D01?.status === 'complete' && (await prisma.reconRun.count({ where: { tenantId: tR.id, dimension: `D01:${NILE}`, windowDate: W, trigger: 'RECHECK_T1' } })) === 1);
  const schedR = await runD01ForTenantNetwork(await reload(tR.id), NILE, W, { trigger: 'SCHEDULED', now: AGE10, opsAlertFn });
  check('⑩定时轮(不带本轮事实键)仍读全窗口观测:那笔旧观测照样勾上 → 零新建、不一致 0', schedR.builtExceptions === 0 && schedR.tally.mismatchCount === 0 && (await prisma.reconException.count({ where: { tenantId: tR.id } })) === 1, j(schedR.tally));

  // ══ ⑦ 熔断:回补轮自成一组,放行按原轮次重判 ═════════════════════════════════════════
  for (let i = 0; i <= CIRCUIT_BREAKER_THRESHOLD; i++) addFact({ from: tronAddr(), to: DEP_H, value: u(1) }); // 101 笔我方没有的链上转入
  headMs = S.getTime();
  await runChainEvidenceForTenantNetwork(await reload(tH.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  const alerts0 = alerts.length;
  const schedH = await runD01ForTenantNetwork(await reload(tH.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn });
  const cbSched = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tH.id, dimension: `D01:${NILE}`, windowDate: W, trigger: 'SCHEDULED' } });
  check('⑦前置:定时轮熔断,留一条 SCHEDULED 的 OPEN 记录', schedH.status === 'circuit_broken' && cbSched?.status === 'OPEN' && alerts.length === alerts0 + 1, j([schedH.status, cbSched?.status, alerts.length - alerts0]));
  headMs = AGE2.getTime();
  const alerts1 = alerts.length;
  const bf1 = await runCryptoRecheckRound(await reload(tH.id), NILE, W, 'BACKFILL', { now: AGE2, dims: ['D01'], opsAlertFn });
  const cbBf = await prisma.reconCircuitBreak.findMany({ where: { tenantId: tH.id, dimension: `D01:${NILE}`, windowDate: W, trigger: 'BACKFILL' } });
  check('⑦回补轮不被定时轮那条 OPEN 记录吞掉:自己熔断、自开一条 BACKFILL 记录、告警 1 次', bf1.results.D01?.status === 'circuit_broken' && cbBf.length === 1 && cbBf[0].status === 'OPEN' && cbBf[0].candidateCount === CIRCUIT_BREAKER_THRESHOLD + 1 && alerts.length === alerts1 + 1, j([bf1.results.D01?.status, cbBf.length, alerts.length - alerts1]));
  const bf2 = await runCryptoRecheckRound(await reload(tH.id), NILE, W, 'BACKFILL', { now: AGE2, dims: ['D01'], opsAlertFn });
  const cbBf2 = await prisma.reconCircuitBreak.count({ where: { tenantId: tH.id, dimension: `D01:${NILE}`, windowDate: W, trigger: 'BACKFILL' } });
  check('⑦再推进同窗口:仍熔断,不重复开记录、不重复告警', bf2.results.D01?.status === 'circuit_broken' && cbBf2 === 1 && alerts.length === alerts1 + 1, j([bf2.results.D01?.status, cbBf2, alerts.length - alerts1]));
  check('⑦熔断期间零建单', (await prisma.reconException.count({ where: { tenantId: tH.id } })) === 0);
  const runsHBefore = await prisma.reconRun.count({ where: { tenantId: tH.id, dimension: { in: [`D01:${NILE}`, CHAIN_DIM] }, windowDate: W } });
  if (cbBf[0]) {
    const dec = await decideCircuitBreak({ tenantId: tH.id, id: cbBf[0].id, action: 'release', actor: 'e2e-t9c', actorLabel: 'e2e-t9c' });
    check('⑦放行后立即判定:逐笔建 101 张', dec.status === 'RELEASED' && dec.judge?.builtExceptions === CIRCUIT_BREAKER_THRESHOLD + 1, j(dec));
  } else {
    check('⑦放行后立即判定:逐笔建 101 张', false, '没有 BACKFILL 熔断记录可放行');
  }
  const newRunsH = await prisma.reconRun.findMany({ where: { tenantId: tH.id, dimension: { in: [`D01:${NILE}`, CHAIN_DIM] }, windowDate: W }, orderBy: [{ finishedAt: 'asc' }, { id: 'asc' }], skip: runsHBefore });
  check('⑦放行重判的是回补轮:取数与 D01 各多一行、都是 BACKFILL(没有 MANUAL / SCHEDULED)', newRunsH.length === 2 && newRunsH.every((r) => r.trigger === 'BACKFILL'), j(newRunsH.map((r) => [r.dimension, r.trigger])));
  const excH = await prisma.reconException.findMany({ where: { tenantId: tH.id } });
  check('⑦放行后建的单都标「历史回补发现」', excH.length === CIRCUIT_BREAKER_THRESHOLD + 1 && excH.every((e) => snap(e).detectedBy === 'BACKFILL'), String(excH.length));
  const cbSchedAfter = await prisma.reconCircuitBreak.findUnique({ where: { id: cbSched!.id } });
  check('⑦定时轮那条熔断记录原样 OPEN(回补放行不串组)', cbSchedAfter?.status === 'OPEN', String(cbSchedAfter?.status));

  const moneyAfter = await moneySnapshot();
  check('⑪加密段全程不动钱:分录 / 余额 / 订单状态 / 提现状态前后逐字节相同', moneyAfter === moneyBefore, moneyAfter === moneyBefore ? '' : `before=${moneyBefore.slice(0, 160)} after=${moneyAfter.slice(0, 160)}`);

  // ══ ⑧ 法币:D05 回补重新查单 · ⑦b 法币回补熔断放行按原轮次 ═══════════════════════════════
  const MID_F = `t9cF${stamp}`;
  const tF = await prisma.tenant.create({
    data: {
      slug: `e2e-t9c-f-${stamp}`, name: `T9c 回补 E2E · f`, status: 'ACTIVE',
      config: {
        timezone: 0,
        fiatPay: { sgpay: {
          enabled: true, apiBase: sgStub.url, mid: MID_F, apiKey: encryptSecret(SG_API_KEY), signKey: encryptSecret(SG_SIGN_KEY),
          rates: { CNY: '7.20' }, callbackIps: [],
          channels: [{ code: 'alipay', name: '支付宝', enabled: true, minCny: '1.00', maxCny: '10000.00' }],
        } },
      },
    },
  });
  trackTenant(tF.id);
  allTenantIds.push(tF.id);
  const fUsers: string[] = [];
  for (let i = 0; i < 4; i++) fUsers.push((await prisma.user.create({ data: { tenantId: tF.id, username: `t9c-f${i}-${stamp}`, passwordHash: 'x'.repeat(60) } })).id);
  let fu = 0;
  const at = (day: string) => new Date(`${day}T04:00:00Z`); // UTC+8 该日中午
  async function mkCreditedFiat(t: Tenant, day: string, fee = '4.50'): Promise<DepositOrder> {
    const r = await createSgpayOrder({ tenantId: t.id, userId: fUsers[fu++ % fUsers.length], gateway: 'alipay', amountCny: '720.00', ip: '1.2.3.4', host: 'e2e.local' });
    const order = r.order;
    const cur = sg.orders.get(order.id)!;
    sg.orders.set(order.id, { ...cur, status: 'succeeded', actual: '720.00', fee });
    const data: Record<string, unknown> = {
      mid: MID_F, no: cur.no, order_no: order.id, amount: '720.00', actual_amount: '720.00', fee,
      created_time: 1745122142, deposit_time: 1745122200, notify_time: 1745122206, status: 'succeeded', payer_name: '张友', orig_amount: '720.00',
    };
    const req = new Request('http://e2e.local/api/integrations/payments/sgpay', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 200, message: 'OK', data: { ...data, sign: sgpaySign(data, SG_SIGN_KEY) } }),
    });
    const res = await paymentsPost(req, { params: { channel: 'sgpay' } });
    if (res.status !== 200) throw new Error(`回调入账失败 ${res.status}`);
    await prisma.depositOrder.update({ where: { id: order.id }, data: { creditedAt: at(day) } }); // 夹具:把终态时刻挪进历史窗口
    return order;
  }
  const FW1 = '2026-08-03'; const FW2 = '2026-08-04'; const FW3 = '2026-08-05'; const FW4 = '2026-08-06';
  const fo1 = await mkCreditedFiat(tF, FW1);
  const fo2 = await mkCreditedFiat(tF, FW2);
  const qOf = (orderId: string) => sg.log.filter((l) => l.orderNo === orderId).length;

  const fb1 = await runD05ForTenantChannel(tF, CH, FW1, 'BACKFILL', { opsAlertFn });
  const fb2 = await runD05ForTenantChannel(tF, CH, FW2, 'BACKFILL', { opsAlertFn });
  check('⑧回补 2 天:各查一次单,都一致(D05 + D20)', qOf(fo1.id) === 1 && qOf(fo2.id) === 1 && fb1.tally.consistentCount === 2 && fb2.tally.consistentCount === 2, j([qOf(fo1.id), qOf(fo2.id), fb1.tally, fb2.tally]));
  const fRuns = await prisma.reconRun.findMany({ where: { tenantId: tF.id, dimension: 'D05:sgpay', trigger: 'BACKFILL' }, select: { windowDate: true } });
  check('⑧两天各落一行 BACKFILL 结论', j(fRuns.map((r) => r.windowDate).sort()) === j([FW1, FW2]), j(fRuns));
  check('⑧查单用的是那张单自己的单号与本租户商户号', sg.log.filter((l) => l.orderNo === fo1.id).every((l) => l.mid === MID_F));
  const obsF1 = await prisma.reconObservation.count({ where: { tenantId: tF.id, factKey: fiatObservationFactKey(fo1.id, 'BACKFILL') } });
  check('⑧回补的查单存证按 BACKFILL 落', obsF1 >= 1, String(obsF1));
  sg.orders.set(fo1.id, { ...sg.orders.get(fo1.id)!, fee: '4.51' }); // 通道事后改单:手续费变了 1 分
  const fb1b = await runD05ForTenantChannel(tF, CH, FW1, 'BACKFILL', { opsAlertFn });
  check('⑧第二次回补同窗口:重新查单(桩收到的次数 1 → 2),不复用上次回补的存证', qOf(fo1.id) === 2, String(qOf(fo1.id)));
  const exFee = await prisma.reconException.findUnique({ where: { tenantId_dedupeKey: { tenantId: tF.id, dedupeKey: d05RecheckDedupeKey('amount_diff', fo1.id) } } });
  check('⑧重新查到事后改单 → 新建 amount_diff,快照标「历史回补」', fb1b.builtExceptions === 1 && snap(exFee).detectedBy === 'BACKFILL' && snap(exFee).detectedByLabel === '历史回补', j(exFee?.theirsSnapshot));
  check('⑧建单操作人 = 系统(D05 法币逐笔复核 · 历史回补发现)', !!exFee && (await openedBy(tF.id, exFee.id)) === '系统(D05 法币逐笔复核 · 历史回补发现)', String(exFee && await openedBy(tF.id, exFee.id)));
  // 复核轮行为不变:同一窗口 RECHECK_T1 跑两次,第二次复用存证不再查单
  await runD05ForTenantChannel(tF, CH, FW2, 'RECHECK_T1', { opsAlertFn });
  const q2a = qOf(fo2.id);
  await runD05ForTenantChannel(tF, CH, FW2, 'RECHECK_T1', { opsAlertFn });
  check('⑩复核轮行为不变:RECHECK_T1 第二次复用存证,不再查单', q2a === 2 && qOf(fo2.id) === 2, `${q2a} → ${qOf(fo2.id)}`);
  const qEmpty = sg.log.length;
  const fEmpty = await runD05ForTenantChannel(tF, CH, FW4, 'BACKFILL', { opsAlertFn });
  check('⓪法币桩按窗口:喂一个没有单的窗口日 → 零查单、应核 0', sg.log.length === qEmpty && fEmpty.tally.expectedCount === 0, j(fEmpty.tally));

  // ⑦b 法币 D05 回补轮的熔断记录放行 —— 按原轮次(BACKFILL)重判,不因「认不出轮次」而判定失败。
  // 夹具直接落一条 OPEN 熔断记录(真造 101 张单要 101 × 2 秒间隔闸;「怎么开出熔断」已由 D05 E2E ⑩ 覆盖,
  // 本条只验放行时认不认得 BACKFILL)。
  const fo3 = await mkCreditedFiat(tF, FW3);
  const cbF = await prisma.reconCircuitBreak.create({
    data: { tenantId: tF.id, dimension: 'D05:sgpay', windowDate: FW3, trigger: 'BACKFILL', candidateCount: CIRCUIT_BREAKER_THRESHOLD + 1, threshold: CIRCUIT_BREAKER_THRESHOLD, status: 'OPEN' },
  });
  const decF = await decideCircuitBreak({ tenantId: tF.id, id: cbF.id, action: 'release', actor: 'e2e-t9c', actorLabel: 'e2e-t9c' });
  check('⑦b法币回补熔断放行:立即判定成功(不报「轮次认不出」)', decF.status === 'RELEASED' && !!decF.judge && !decF.judgeError, j(decF));
  const fRunW3 = await prisma.reconRun.findMany({ where: { tenantId: tF.id, dimension: 'D05:sgpay', windowDate: FW3 }, select: { trigger: true } });
  check('⑦b放行重判的是回补轮(结论行 trigger = BACKFILL)', fRunW3.length === 1 && fRunW3[0].trigger === 'BACKFILL', j(fRunW3));
  check('⑦b放行那次真的查了这张单(按单号,1 次)', qOf(fo3.id) === 1, String(qOf(fo3.id)));

  // ══════════════════════════════════════════════════════════════════════════════════
  // 第②段:任务表 · 执行器(卡第 3 节 ①④⑤⑥ + 法币一天全流程 + 列表隔离)。执行器一律带 onlyTenantIds。
  // ══════════════════════════════════════════════════════════════════════════════════
  const { startBackfill, cancelBackfill, runReconBackfillTick, listBackfillJobs } = await import('../src/lib/reconBackfill');
  const { addDays } = await import('../src/lib/reconRunsViewSpec');
  const TODAY = tenantDayStr(new Date(), 0);
  const E1 = addDays(TODAY, -6); const E2 = addDays(TODAY, -5); const E3 = addDays(TODAY, -4);
  const bE = (d: string) => dayWindowBounds(d, 0);
  headMs = Date.now();
  const tick = (tenantId: string) => runReconBackfillTick(new Date(), { onlyTenantIds: [tenantId], opsAlertFn });
  const jobRow = (id: string) => prisma.reconBackfillJob.findUniqueOrThrow({ where: { id } });
  const errText = async (p: Promise<unknown>): Promise<string> => {
    try { await p; return ''; } catch (e) { return e instanceof Error ? e.message : String(e); }
  };
  const bfRuns = (tenantId: string, dimension: string) =>
    prisma.reconRun.findMany({ where: { tenantId, dimension, trigger: 'BACKFILL' }, orderBy: [{ finishedAt: 'asc' }, { id: 'asc' }], select: { windowDate: true, mismatchCount: true } });

  // ── ① 加密三天全流程 ─────────────────────────────────────────────────────────────
  const DEP_X = tronAddr(); const TREAS_X = tronAddr();
  const tX = await mkTenant('x', [TREAS_X]);
  await mkPlayer(tX.id, 'x', DEP_X);
  // 链上事实打在国库地址上(国库每天必扫;充值地址没入过账时按 7 天轮转扫,哪天轮到随日期变 —— 用它会让断言随运行日期漂)。
  const fX2: ChainFact = { txid: mkTx(), idx: 0, from: tronAddr(), to: TREAS_X, value: u(3), ts: bE(E2).start.getTime() + HOUR, listed: false, onChain: true };
  chain.push(fX2);
  // 前置:E2 那天先按定时轮跑一遍(那时列表接口还不吐这笔)→ D01 一致;之后这笔「出现」,回补应把 D01 改判成不一致。
  await runChainEvidenceForTenantNetwork(await reload(tX.id), NILE, E2, { trigger: 'SCHEDULED' });
  const { runD02ForTenantNetwork, runD03ReverseForTenantNetwork } = await import('../src/lib/cryptoRecon');
  const schedX = await runD01ForTenantNetwork(await reload(tX.id), NILE, E2, { trigger: 'SCHEDULED', opsAlertFn });
  await runD02ForTenantNetwork(await reload(tX.id), NILE, E2, { trigger: 'SCHEDULED', opsAlertFn });
  await runD03ReverseForTenantNetwork(await reload(tX.id), NILE, E2, { trigger: 'SCHEDULED', opsAlertFn });
  check('①前置:E2 定时轮 D01 一致、零建单', schedX.builtExceptions === 0 && schedX.tally.mismatchCount === 0, j(schedX.tally));
  fX2.listed = true;

  const jobX = await startBackfill({ tenantId: tX.id, dimension: 'CRYPTO:NILE', fromDate: E1, toDate: E3, actor: 'e2e-op-x', actorLabel: 'e2e-op-x@e2e.local' });
  const jobX0 = await jobRow(jobX.id);
  check('①发起:排队中 · 共 3 天 · 进度 0 · 维度 CRYPTO:NILE', jobX0.status === 'QUEUED' && jobX0.progressTotal === 3 && jobX0.progressDone === 0 && jobX0.dimension === 'CRYPTO:NILE', j(jobX0));
  const auditStartX = await prisma.auditLog.findFirst({ where: { tenantId: tX.id, action: 'recon.backfill.start', targetId: jobX.id } });
  check('①发起写审计(操作人 · 维度 · 日期段)', auditStartX?.actorLabel === 'e2e-op-x@e2e.local' && j(auditStartX?.metadata).includes(E1), j(auditStartX));
  listLog.length = 0;
  const seenStatus: string[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await tick(tX.id);
    const row = await jobRow(jobX.id);
    seenStatus.push(`${r.job?.windowDate}:${row.status}:${row.progressDone}`);
  }
  check('①执行器推三次:逐天推进 E1 → E2 → E3,进度 1 / 2 / 3,最后一次 = 已完成', j(seenStatus) === j([`${E1}:RUNNING:1`, `${E2}:RUNNING:2`, `${E3}:DONE:3`]), j(seenStatus));
  const jobX3 = await jobRow(jobX.id);
  check('①任务行:startedAt / finishedAt 都有、没有失败原因', !!jobX3.startedAt && !!jobX3.finishedAt && jobX3.error === null, j(jobX3));
  const xAddrs = new Set([DEP_X, TREAS_X]);
  const xList = listLog.filter((l) => xAddrs.has(l.addr));
  const listDays = [E1, E2, E3].map((d) => xList.filter((l) => l.addr === TREAS_X && l.min >= bE(d).start.getTime() && l.max <= bE(d).end.getTime()).length);
  const inSomeDay = xList.every((l) => [E1, E2, E3].some((d) => l.min >= bE(d).start.getTime() && l.max <= bE(d).end.getTime()));
  check('①桩按真实入参:国库地址逐天各有列表请求、各落在那一天的日界里;本租户每个列表请求都落在 E1–E3 某一天里(喂的就是那一天)', listDays.every((n) => n >= 1) && inSomeDay, j({ listDays, n: xList.length, inSomeDay }));
  for (const d of ['D01', 'D02', 'D03']) {
    const rs = await bfRuns(tX.id, `${d}:${NILE}`);
    check(`①${d}:三天各一行 BACKFILL 结论`, j(rs.map((r) => r.windowDate)) === j([E1, E2, E3]), j(rs));
  }
  const chainBfX = await prisma.reconRun.count({ where: { tenantId: tX.id, dimension: CHAIN_DIM, trigger: 'BACKFILL' } });
  check('①取数层也按 BACKFILL 各落一行(取数与勾对同一次调用)', chainBfX === 3, String(chainBfX));
  const d01X = await bfRuns(tX.id, `D01:${NILE}`);
  check('①只有 E2 那天 D01 不一致 1', j(d01X.map((r) => r.mismatchCount)) === j([0, 1, 0]), j(d01X));
  const excX = await prisma.reconException.findMany({ where: { tenantId: tX.id } });
  check('①E2 多出的那笔链上转入 → 恰好 1 张差错单,标「历史回补发现」', excX.length === 1 && excX[0].chainRef === fX2.txid && snap(excX[0]).detectedBy === 'BACKFILL' && snap(excX[0]).detectedByLabel === '历史回补发现', j(excX.map((e) => [e.kind, e.chainRef === fX2.txid, snap(e).detectedBy])));
  const r4 = await tick(tX.id);
  check('①第四次:本租户没有未结束的任务 → 执行器什么都不做', r4.job === null, j(r4));
  const viewX = (await listBackfillJobs(tX.id)).find((v) => v.id === jobX.id);
  check('①列表:已完成 3 / 共 3 天 · 已完成 · 无失败日', viewX?.progressLabel === '已完成 3 / 共 3 天' && viewX.statusLabel === '已完成' && viewX.failedDay === null, j(viewX && [viewX.progressLabel, viewX.statusLabel, viewX.failedDay]));
  check('①列表:与上一轮结论不同的格数 = 1(E2 · D01 一致 → 不一致)· 可比 3 格 · 首轮 6 格',
    viewX?.diff.changed === 1 && viewX.diff.compared === 3 && viewX.diff.first === 6
      && j(viewX.diff.changes) === j([{ windowDate: E2, dimension: `D01:${NILE}`, before: 'consistent', after: 'mismatch' }]),
    j(viewX?.diff));

  // ── ④ 单任务与发起校验(并发连跑两遍)──────────────────────────────────────────────────
  const tV = await mkTenant('v', [tronAddr()]);
  await mkPlayer(tV.id, 'v', tronAddr());
  for (const round of [1, 2]) {
    const both = await Promise.allSettled([
      startBackfill({ tenantId: tV.id, dimension: 'CRYPTO:NILE', fromDate: E1, toDate: E2, actor: 'e2e-op-v', actorLabel: 'e2e-op-v' }),
      startBackfill({ tenantId: tV.id, dimension: 'CRYPTO:NILE', fromDate: E2, toDate: E3, actor: 'e2e-op-v', actorLabel: 'e2e-op-v' }),
    ]);
    const okN = both.filter((b) => b.status === 'fulfilled').length;
    const rej = both.find((b) => b.status === 'rejected') as PromiseRejectedResult | undefined;
    const activeV = await prisma.reconBackfillJob.count({ where: { tenantId: tV.id, status: { in: ['QUEUED', 'RUNNING'] } } });
    check(`④并发发起两次(第 ${round} 遍):只成一个,另一个被拒且原因可读,库里未结束任务恰好 1 个`,
      okN === 1 && !!rej && String((rej.reason as Error).message).includes('还没结束的回补任务') && activeV === 1,
      j({ okN, reason: rej && String((rej.reason as Error).message), activeV }));
    console.log(`④并发第 ${round} 遍末行:ok=${okN} active=${activeV}`);
    if (round === 1) {
      const again = await errText(startBackfill({ tenantId: tV.id, dimension: 'CRYPTO:NILE', fromDate: E3, toDate: E3, actor: 'e2e-op-v', actorLabel: 'e2e-op-v' }));
      check('④有未结束任务时再发起 → 拒,原因可读', again.includes('还没结束的回补任务'), again);
      const cases: [string, () => Promise<unknown>, string][] = [
        ['超过 31 天', () => startBackfill({ tenantId: tV.id, dimension: 'CRYPTO:NILE', fromDate: addDays(TODAY, -33), toDate: addDays(TODAY, -2), actor: 'x', actorLabel: 'x' }), '最多回补 31 天'],
        ['含今天', () => startBackfill({ tenantId: tV.id, dimension: 'CRYPTO:NILE', fromDate: addDays(TODAY, -2), toDate: TODAY, actor: 'x', actorLabel: 'x' }), '只能回补已经过去的日子'],
        ['未来', () => startBackfill({ tenantId: tV.id, dimension: 'CRYPTO:NILE', fromDate: addDays(TODAY, 1), toDate: addDays(TODAY, 2), actor: 'x', actorLabel: 'x' }), '只能回补已经过去的日子'],
        ['未开通的链(TRON 主网没启用)', () => startBackfill({ tenantId: tV.id, dimension: 'CRYPTO:TRON', fromDate: E1, toDate: E1, actor: 'x', actorLabel: 'x' }), '没有开通'],
        ['没用过的法币通道', () => startBackfill({ tenantId: tV.id, dimension: 'FIAT:sgpay', fromDate: E1, toDate: E1, actor: 'x', actorLabel: 'x' }), '没有接入对账'],
        ['维度认不出', () => startBackfill({ tenantId: tV.id, dimension: 'D01:NILE', fromDate: E1, toDate: E1, actor: 'x', actorLabel: 'x' }), '认不出'],
      ];
      for (const [name, p, want] of cases) {
        const m = await errText(p());
        check(`④${name} → 拒,原因可读`, m.includes(want), m);
      }
      check('④被拒的发起一条都没落库', (await prisma.reconBackfillJob.count({ where: { tenantId: tV.id } })) === 1);
    }
    // 下一遍之前把本租户所有未结束任务取消掉(证伪时可能不止一条,也可能一条都没成)。
    for (const jb of await prisma.reconBackfillJob.findMany({ where: { tenantId: tV.id, status: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true } })) {
      await cancelBackfill({ tenantId: tV.id, id: jb.id, actor: 'e2e-op-v', actorLabel: 'e2e-op-v' });
    }
  }

  // ── ⑤ 取消:推进 1 天后取消 → 不再推进,已完成那天保留 ─────────────────────────────────────
  const DEP_Y = tronAddr();
  const tY = await mkTenant('y', [tronAddr()]);
  await mkPlayer(tY.id, 'y', DEP_Y);
  const jobY = await startBackfill({ tenantId: tY.id, dimension: 'CRYPTO:NILE', fromDate: E1, toDate: E3, actor: 'e2e-op-y', actorLabel: 'e2e-op-y' });
  const y1 = await tick(tY.id);
  check('⑤前置:推进 1 天(E1)', y1.job?.windowDate === E1 && (await jobRow(jobY.id)).progressDone === 1, j(y1));
  await cancelBackfill({ tenantId: tY.id, id: jobY.id, actor: 'e2e-op-y', actorLabel: 'e2e-op-y' });
  const auditCancelY = await prisma.auditLog.count({ where: { tenantId: tY.id, action: 'recon.backfill.cancel', targetId: jobY.id } });
  check('⑤取消写审计', auditCancelY === 1, String(auditCancelY));
  const runsY0 = await prisma.reconRun.count({ where: { tenantId: tY.id } });
  const y2 = await tick(tY.id);
  const y3 = await tick(tY.id);
  const jobY2 = await jobRow(jobY.id);
  check('⑤取消后再推两次:不再推进(状态已取消、进度仍 1、零新结论行)',
    y2.job === null && y3.job === null && jobY2.status === 'CANCELLED' && jobY2.progressDone === 1 && (await prisma.reconRun.count({ where: { tenantId: tY.id } })) === runsY0,
    j({ y2: y2.job, y3: y3.job, status: jobY2.status, done: jobY2.progressDone }));
  check('⑤已完成那天(E1)的结论保留,E2 / E3 没有回补结论', j((await bfRuns(tY.id, `D01:${NILE}`)).map((r) => r.windowDate)) === j([E1]));
  const cancelAgain = await errText(cancelBackfill({ tenantId: tY.id, id: jobY.id, actor: 'e2e-op-y', actorLabel: 'e2e-op-y' }));
  check('⑤已取消的再取消 → 拒(409 语义,原因可读)', cancelAgain.includes('不能再取消'), cancelAgain);

  // ── ⑥ 失败:桩在第 2 天抛错 → 失败、原因与日期可读、第 1 天结论保留 ────────────────────────────
  const DEP_Z = tronAddr(); const TREAS_Z = tronAddr();
  const tZ = await mkTenant('z', [TREAS_Z]);
  await mkPlayer(tZ.id, 'z', DEP_Z);
  failListWindows.push({ addr: TREAS_Z, start: bE(E2).start.getTime(), end: bE(E2).end.getTime() });
  const jobZ = await startBackfill({ tenantId: tZ.id, dimension: 'CRYPTO:NILE', fromDate: E1, toDate: E3, actor: 'e2e-op-z', actorLabel: 'e2e-op-z' });
  const z1 = await tick(tZ.id);
  // ⑥′ 失败信号(第③段,D-592):第 2 天经**调度器真实入口**跑 —— `runDueJobs` 注入一条测试 key 的任务,`run` = 生产入口
  // `runReconBackfillJob`(带 onlyTenantIds 只推本租户)。降级登记表按任务 key 查,测试 key 查不到,所以把这个 key 指向
  // `DEGRADED_OF['recon-backfill']` **同一个函数**(不复制判据;去掉那条登记,这里就借不到、黄灯断言红)。
  // 告警通道:OPS_ALERT_WEBHOOK 临时指向一个假地址,fetch 只拦这一个地址记账(其余照常走 —— 取数桩还在用 fetch);
  // 写的 SystemState 只有这个测试 key 的两行(`cron:` 与 `opsalert:cron:`),收尾删掉。
  const { runDueJobs } = await import('../src/lib/scheduler');
  const { runReconBackfillJob } = await import('../src/lib/reconBackfill');
  const { DEGRADED_OF } = await import('../src/lib/cronDegraded');
  const { classifyCron } = await import('../src/lib/cronSpec');
  const SCHED_KEY = `e2e-t9c3-backfill-${stamp}`;
  const HOOK = 'https://hooks.example.com/services/t9c3-backfill-e2e';
  const hookPosts: Record<string, unknown>[] = [];
  const externalCalls: string[] = [];
  const origFetch = globalThis.fetch;
  const savedHook = { url: process.env.OPS_ALERT_WEBHOOK, fmt: process.env.OPS_ALERT_FORMAT };
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input) === HOOK) { hookPosts.push(JSON.parse(String(init?.body ?? '{}'))); return new Response('ok', { status: 200 }); }
    if (!String(input instanceof Request ? input.url : input).startsWith('http://127.0.0.1')) externalCalls.push(String(input).replace(/\?.*$/, '?…'));
    return origFetch(input, init);
  }) as typeof fetch;
  process.env.OPS_ALERT_WEBHOOK = HOOK;
  process.env.OPS_ALERT_FORMAT = 'json';
  const degradedRef = DEGRADED_OF['recon-backfill'];
  if (degradedRef) DEGRADED_OF[SCHED_KEY] = degradedRef;
  onCleanup('⑥′还原告警通道 / fetch,删测试任务的调度状态行', async () => {
    globalThis.fetch = origFetch;
    if (savedHook.url === undefined) delete process.env.OPS_ALERT_WEBHOOK; else process.env.OPS_ALERT_WEBHOOK = savedHook.url;
    if (savedHook.fmt === undefined) delete process.env.OPS_ALERT_FORMAT; else process.env.OPS_ALERT_FORMAT = savedHook.fmt;
    delete DEGRADED_OF[SCHED_KEY];
    await prisma.systemState.deleteMany({ where: { key: { in: [`cron:${SCHED_KEY}`, `opsalert:cron:${SCHED_KEY}`, `opsalert:cron-slow:${SCHED_KEY}`] } } });
  });
  let z2: Awaited<ReturnType<typeof runReconBackfillJob>> | null = null;
  const ranZ = await runDueJobs(new Date(), [{
    key: SCHED_KEY, name: 'E2E 对账历史回补', intervalMs: HOUR,
    run: async (now) => { z2 = await runReconBackfillJob(now, { onlyTenantIds: [tZ.id], opsAlertFn }); return z2; },
  }]);
  const schedRow = await prisma.systemState.findUnique({ where: { key: `cron:${SCHED_KEY}` }, select: { value: true, updatedAt: true } });
  let outcomeZ: { ok?: boolean; degraded?: string; summary?: { failedJobs?: number; firstError?: string | null } } = {};
  try { outcomeZ = JSON.parse(schedRow?.value ?? '{}'); } catch { /* 断言在下面红 */ }
  const verdictZ = classifyCron(schedRow, HOUR, Date.now());
  const zSummary = z2 as Awaited<ReturnType<typeof runReconBackfillJob>> | null;
  check('⑥′失败那一轮:调度器认领并跑了这条任务', ranZ[0]?.ran === true, j(ranZ));
  check('⑥′失败那一轮:执行器不抛错,调度器不记失败(outcome.ok = true)', outcomeZ.ok === true, String(schedRow?.value).slice(0, 300));
  check('⑥′summary 失败计数 = 1,首例写明任务与失败那天', outcomeZ.summary?.failedJobs === 1 && zSummary?.failedJobs === 1
    && String(outcomeZ.summary?.firstError ?? '').includes(jobZ.id) && String(outcomeZ.summary?.firstError ?? '').includes(E2),
  j(outcomeZ.summary && { failedJobs: outcomeZ.summary.failedJobs, firstError: String(outcomeZ.summary.firstError ?? '').slice(0, 120) }));
  check('⑥′降级判定为黄:outcome 带降级原因,服务状况页判「跑完了但没干成」(warn,不是 down)',
    !!outcomeZ.degraded && outcomeZ.degraded.includes('历史回补有 1 个任务在某天失败') && verdictZ.status === 'warn' && verdictZ.ok === true && !!verdictZ.degraded,
    j({ degraded: outcomeZ.degraded?.slice(0, 80), status: verdictZ.status, ok: verdictZ.ok }));
  const hookZ = hookPosts.filter((x) => x.key === `cron:${SCHED_KEY}`);
  check('⑥′这一轮取数只打本地桩(没有任何非本地请求,第三方 key 已摘)', externalCalls.length === 0, j(externalCalls));
  check('⑥′告警通道收到的是 warn(没干成),不是 critical(执行失败)', hookZ.length === 1 && hookZ[0].severity === 'warn', j(hookZ.map((x) => ({ severity: x.severity, title: x.title }))));
  const jobZ2 = await jobRow(jobZ.id);
  check('⑥第 1 天正常推进', z1.job?.outcome === 'advanced' && z1.job.windowDate === E1, j(z1.job));
  check('⑥第 2 天取数抛错 → 任务失败、进度停在 1', zSummary?.job?.outcome === 'failed' && jobZ2.status === 'FAILED' && jobZ2.progressDone === 1 && !!jobZ2.finishedAt, j({ z2: zSummary?.job, status: jobZ2.status, done: jobZ2.progressDone }));
  check('⑥失败原因是业务语言:写明哪天、哪一步、已完成的保留', !!jobZ2.error && jobZ2.error.startsWith(`${E2} 这一天链上取数出错`) && jobZ2.error.includes('结论保留'), String(jobZ2.error));
  const viewZ = (await listBackfillJobs(tZ.id)).find((v) => v.id === jobZ.id);
  check('⑥列表:失败那天 = E2、状态「失败」、原因原样', viewZ?.failedDay === E2 && viewZ.statusLabel === '失败' && viewZ.error === jobZ2.error, j(viewZ && [viewZ.failedDay, viewZ.statusLabel]));
  check('⑥第 1 天结论保留,E2 没有 D01 回补结论', j((await bfRuns(tZ.id, `D01:${NILE}`)).map((r) => r.windowDate)) === j([E1]));
  const z3 = await tick(tZ.id);
  check('⑥失败的任务不再被推进', z3.job === null && (await jobRow(jobZ.id)).progressDone === 1, j(z3));
  check('⑥失败的任务不挡新任务:可对剩下的日期重新发起', !(await errText(startBackfill({ tenantId: tZ.id, dimension: 'CRYPTO:NILE', fromDate: E3, toDate: E3, actor: 'e2e-op-z', actorLabel: 'e2e-op-z' }))));
  failListWindows.length = 0;

  // ── 法币一天全流程(D05 回补,D21 随它)──────────────────────────────────────────────────
  const q2Before = qOf(fo2.id);
  const d05RunsBefore = await prisma.reconRun.count({ where: { tenantId: tF.id, dimension: 'D05:sgpay', windowDate: FW2, trigger: 'BACKFILL' } });
  const jobF = await startBackfill({ tenantId: tF.id, dimension: 'FIAT:sgpay', fromDate: FW2, toDate: FW2, actor: 'e2e-op-f', actorLabel: 'e2e-op-f' });
  check('法币发起:共 1 天', jobF.progressTotal === 1 && jobF.status === 'QUEUED', j(jobF));
  const f1 = await tick(tF.id);
  const jobF1 = await jobRow(jobF.id);
  check('法币推一次:FW2 这一天跑完 → 已完成 1 / 1', f1.job?.windowDate === FW2 && jobF1.status === 'DONE' && jobF1.progressDone === 1, j({ f1: f1.job, status: jobF1.status }));
  check('法币:D05 这一天多一行 BACKFILL 结论', (await prisma.reconRun.count({ where: { tenantId: tF.id, dimension: 'D05:sgpay', windowDate: FW2, trigger: 'BACKFILL' } })) === d05RunsBefore + 1);
  check('法币:回补重新查单(桩按这张单的单号多收到 1 次)', qOf(fo2.id) === q2Before + 1, `${q2Before} → ${qOf(fo2.id)}`);
  const d21F = await prisma.reconRun.count({ where: { tenantId: tF.id, dimension: 'D21:sgpay', windowDate: FW2, trigger: 'BACKFILL' } });
  check('法币:费率核对 D21 随同一轮落 BACKFILL 结论', d21F >= 1, String(d21F));
  const viewF = (await listBackfillJobs(tF.id)).find((v) => v.id === jobF.id);
  check('法币列表:结论格 = D05 + D21,与上一轮(第①段的回补)比较,没变', !!viewF && viewF.diff.compared + viewF.diff.first === 2 && viewF.diff.changed === 0, j(viewF?.diff));

  // ── ⑨(服务层一半)列表只给本租户 ───────────────────────────────────────────────────────
  const listY = await listBackfillJobs(tY.id);
  check('⑨列表按租户:Y 只看到自己的 1 条,看不到 X / Z / V 的', listY.length === 1 && listY[0].id === jobY.id, j(listY.map((v) => v.id)));
  const crossCancel = await errText(cancelBackfill({ tenantId: tY.id, id: jobZ.id, actor: 'e2e-op-y', actorLabel: 'e2e-op-y' }));
  check('⑨Y 取消 Z 的任务 → 当作不存在(不泄露),Z 的任务不变', crossCancel === '回补任务不存在' && (await jobRow(jobZ.id)).status === 'FAILED', crossCancel);

  // ── 收尾:删夹具并回查零残留 ─────────────────────────────────────────────────
  await purgeTenants(allTenantIds);
  const left = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
  const leftTenants = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  console.log(`收尾回查:夹具租户 ${allTenantIds.length} 个,残留表 ${left.length} 张,残留租户 ${leftTenants} 个`);
  check('收尾:夹具租户名下每张表都是 0 行', left.length === 0, j(left));
  check('收尾:夹具租户本身也删干净了', leftTenants === 0, String(leftTenants));

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

// ══════════════════════════════════════════════════════════════════════════════════
// 第②段 · 接口(⑨ 隔离与权限 + 发起 / 取消 / 列表走真实路由)—— 只在给了 BASE_URL 时跑(`test-rewards.mjs` 的 httpSteps);
// 没给 BASE_URL 时上面的 `main` 跑判定层与执行器。两段各自自建租户、各自收尾,互不依赖。
// ══════════════════════════════════════════════════════════════════════════════════
async function httpMain() {
  const BASE = process.env.BASE_URL!;
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);
  const { tenantDayStr } = await import('../src/lib/reconEvidenceSpec');
  const { addDays } = await import('../src/lib/reconRunsViewSpec');
  const COOKIE = 'bs_admin_session';
  const sha = (x: string) => crypto.createHash('sha256').update(x).digest('hex');
  const stamp = Date.now().toString(36);
  const TODAY = tenantDayStr(new Date(), 0);
  const H1 = addDays(TODAY, -6); const H3 = addDays(TODAY, -4);
  const allTenantIds: string[] = [];
  const mkTenant = async (tag: string) => {
    const t = await prisma.tenant.create({
      data: {
        slug: `e2e-t9c2-${tag}-${stamp}`, name: `T9c 回补接口 E2E · ${tag}`, status: 'ACTIVE',
        config: { timezone: 0, custody: { enabled: [NILE], tron: { verified: true }, treasury: { tron: [tronAddr()] } } },
      },
    });
    trackTenant(t.id);
    allTenantIds.push(t.id);
    return t;
  };
  // 会话 token 只放在变量里拼 cookie,不打印(L-208);库里只存它的 sha256。
  const seedOp = async (tenantId: string, perms: string[], tag: string) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `t9c2-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId, email: `t9c2-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T9c2 ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  };
  interface Resp { status: number; json: { ok?: boolean; data?: Record<string, unknown>; error?: string } | null }
  const api = async (method: 'GET' | 'POST', token: string | null, body?: unknown): Promise<Resp> => {
    const headers: Record<string, string> = {};
    if (token) headers.cookie = `${COOKIE}=${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${BASE}/api/admin/reconciliation/backfill`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const text = await res.text();
    let json: Resp['json'] = null;
    try { json = text ? JSON.parse(text) as Resp['json'] : null; } catch { /* 非 JSON */ }
    return { status: res.status, json };
  };
  const startBody = (fromDate: string, toDate: string, dimension = 'CRYPTO:NILE') => ({ action: 'start', dimension, fromDate, toDate });
  const jobIds = (r: Resp) => ((r.json?.data?.jobs ?? []) as { id: string }[]).map((x) => x.id);

  const tA = await mkTenant('a');
  const tB = await mkTenant('b');
  const opA = await seedOp(tA.id, ['recon.manage'], 'a');
  const noPerm = await seedOp(tA.id, ['approvals.review'], 'a-noperm');
  const opB = await seedOp(tB.id, ['recon.manage'], 'b');

  // ── 发起 ──
  const s1 = await api('POST', opA.token, startBody(H1, H3));
  const jobAId = String(s1.json?.data?.id ?? '');
  const jobA = jobAId ? await prisma.reconBackfillJob.findUnique({ where: { id: jobAId } }) : null;
  check('⑨接口发起:200 · 库里一条排队中的任务 · 租户 = 会话租户 · 发起人 = 会话操作员 · 共 3 天',
    s1.status === 200 && jobA?.tenantId === tA.id && jobA.requestedBy === opA.op.id && jobA.status === 'QUEUED' && jobA.progressTotal === 3,
    j({ status: s1.status, err: s1.json?.error, job: jobA && [jobA.tenantId === tA.id, jobA.status, jobA.progressTotal] }));
  const auditA = await prisma.auditLog.findFirst({ where: { tenantId: tA.id, action: 'recon.backfill.start', targetId: jobAId } });
  check('⑨接口发起写审计,操作人 = 会话操作员邮箱', auditA?.actorLabel === opA.op.email, String(auditA?.actorLabel));
  const s2 = await api('POST', opA.token, startBody(H3, H3));
  check('④接口:有未结束任务时再发起 → 400,原因可读', s2.status === 400 && String(s2.json?.error).includes('还没结束的回补任务'), j(s2));
  const rejects: [string, unknown, string][] = [
    ['超过 31 天', startBody(addDays(TODAY, -33), addDays(TODAY, -2)), '最多回补 31 天'],
    ['含今天', startBody(addDays(TODAY, -1), TODAY), '只能回补已经过去的日子'],
    ['未开通的链', startBody(H1, H1, 'CRYPTO:TRON'), '没有开通'],
    ['参数缺失', { action: 'start', dimension: 'CRYPTO:NILE' }, ''],
    ['动作认不出', { action: 'rerun', id: jobAId }, ''],
  ];
  for (const [name, body, want] of rejects) {
    const r = await api('POST', opA.token, body);
    check(`④接口:${name} → 400${want ? ',原因可读' : ''}`, r.status === 400 && String(r.json?.error ?? '').includes(want), j(r));
  }
  check('④接口:被拒的发起一条都没落库', (await prisma.reconBackfillJob.count({ where: { tenantId: tA.id } })) === 1);

  // ── 并发点两次只成一个(B)──
  const both = await Promise.all([api('POST', opB.token, startBody(H1, H1)), api('POST', opB.token, startBody(H3, H3))]);
  const bActive = await prisma.reconBackfillJob.count({ where: { tenantId: tB.id, status: { in: ['QUEUED', 'RUNNING'] } } });
  check('④接口:并发点两次发起 → 一个 200、一个 400,库里未结束任务恰好 1 个', j(both.map((r) => r.status).sort()) === j([200, 400]) && bActive === 1, j({ st: both.map((r) => r.status), bActive }));
  const jobBId = String(both.find((r) => r.status === 200)?.json?.data?.id ?? '');

  // ── 列表:本租户 ──
  const gA = await api('GET', opA.token);
  const gB = await api('GET', opB.token);
  check('⑨列表:A 看得到自己的任务、看不到 B 的', gA.status === 200 && jobIds(gA).includes(jobAId) && !jobIds(gA).includes(jobBId), j({ st: gA.status, ids: jobIds(gA).length }));
  check('⑨列表:B 看得到自己的任务、看不到 A 的', gB.status === 200 && jobIds(gB).includes(jobBId) && !jobIds(gB).includes(jobAId), j({ st: gB.status, ids: jobIds(gB).length }));
  const targetsA = ((gA.json?.data?.targets ?? []) as { dimension: string }[]).map((t) => t.dimension);
  const unsupportedA = ((gA.json?.data?.unsupported ?? []) as { code: string }[]).map((u) => u.code);
  check('列表附带:可回补对象含 CRYPTO:NILE(不含没启用的 TRON)· 不给回补的三项 · 单次上限 31 天',
    targetsA.includes('CRYPTO:NILE') && !targetsA.includes('CRYPTO:TRON') && j(unsupportedA) === j(['D04', 'D06', 'D16']) && gA.json?.data?.maxDays === 31,
    j({ targetsA, unsupportedA, maxDays: gA.json?.data?.maxDays }));
  const viewA = ((gA.json?.data?.jobs ?? []) as { id: string; progressLabel: string; statusLabel: string }[]).find((x) => x.id === jobAId);
  check('列表一行:进度「已完成 0 / 共 3 天」· 状态「排队中」', viewA?.progressLabel === '已完成 0 / 共 3 天' && viewA.statusLabel === '排队中', j(viewA));

  // ── 取消:别的租户取消不了 ──
  const xCancel = await api('POST', opB.token, { action: 'cancel', id: jobAId });
  const jobAAfterX = await prisma.reconBackfillJob.findUnique({ where: { id: jobAId } });
  check('⑨B 取消 A 的任务 → 404(与不存在同一个回答),A 的任务仍排队中', xCancel.status === 404 && jobAAfterX?.status === 'QUEUED', j({ st: xCancel.status, err: xCancel.json?.error, status: jobAAfterX?.status }));

  // ── 权限 ──
  const npGet = await api('GET', noPerm.token);
  const npPost = await api('POST', noPerm.token, startBody(H1, H1));
  const npCancel = await api('POST', noPerm.token, { action: 'cancel', id: jobAId });
  check('⑨无 recon.manage:列表 / 发起 / 取消都 403', npGet.status === 403 && npPost.status === 403 && npCancel.status === 403, j([npGet.status, npPost.status, npCancel.status]));
  const anonGet = await api('GET', null);
  const anonPost = await api('POST', null, startBody(H1, H1));
  check('⑨未登录:列表 / 发起都 401', anonGet.status === 401 && anonPost.status === 401, j([anonGet.status, anonPost.status]));
  check('⑨权限被拒的请求没动任务表(A 仍 1 条、仍排队中)', (await prisma.reconBackfillJob.count({ where: { tenantId: tA.id } })) === 1 && (await prisma.reconBackfillJob.findUnique({ where: { id: jobAId } }))?.status === 'QUEUED');

  // ── 取消:本租户 ──
  const c1 = await api('POST', opA.token, { action: 'cancel', id: jobAId });
  const jobAc = await prisma.reconBackfillJob.findUnique({ where: { id: jobAId } });
  check('接口取消:200 · 库里已取消 · 有结束时刻', c1.status === 200 && jobAc?.status === 'CANCELLED' && !!jobAc.finishedAt, j({ st: c1.status, status: jobAc?.status }));
  const auditC = await prisma.auditLog.findFirst({ where: { tenantId: tA.id, action: 'recon.backfill.cancel', targetId: jobAId } });
  check('接口取消写审计,操作人 = 会话操作员邮箱', auditC?.actorLabel === opA.op.email, String(auditC?.actorLabel));
  const c2 = await api('POST', opA.token, { action: 'cancel', id: jobAId });
  check('接口:已取消的再取消 → 409,原因可读', c2.status === 409 && String(c2.json?.error).includes('不能再取消'), j(c2));
  const s3 = await api('POST', opA.token, startBody(H3, H3));
  check('接口:取消之后可以重新发起', s3.status === 200, j({ st: s3.status, err: s3.json?.error }));

  await purgeTenants(allTenantIds);
  const left = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
  const leftTenants = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  console.log(`收尾回查:夹具租户 ${allTenantIds.length} 个,残留表 ${left.length} 张,残留租户 ${leftTenants} 个`);
  check('收尾:夹具租户名下每张表都是 0 行', left.length === 0, j(left));
  check('收尾:夹具租户本身也删干净了', leftTenants === 0, String(leftTenants));
  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(process.env.BASE_URL ? httpMain : main, process.env.BASE_URL ? 'T9c 历史回补接口 HTTP E2E' : 'T9c 历史回补 E2E');
