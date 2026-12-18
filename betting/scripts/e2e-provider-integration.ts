// 供应商接入面 · **关闭语义 + 配置生效时延** E2E(HTTP 层;betting_test 专用;task-10,PRD §3.4 / §8)。
// 由 test-rewards.mjs 的 HTTP 阶段驱动(它起 :3101 实例);本脚本扮演 cryptogame 游戏方加签回调。
//
// 四个场景(每条断言独立可判,不合并):
//  ⑥ **配置改动 5 秒内在另一个进程生效** —— 实例的进程内快照 TTL 5s(stale-while-revalidate:
//     过期后的第一次请求仍拿旧值并触发刷新,所以上限按 5s + 一次刷新给 6.5s)。写密钥 A → 量到实例
//     接受 A;换成 B → 量到实例接受 B **且拒绝 A**。**只有跨进程才测得到**:同进程写入口是同步刷新的。
//  ① **关闭 · 新注被拒**:同一时刻的下注 / 认证回调被拒,返回**对方码表里的业务码 1007**(HTTP 200),
//     不是 500;零落库、余额分文不动。
//  ② **关闭 · 在飞的钱**:关闭前已开局的**派彩(win)/ 冲正(rollback)**回调照常入账,账本借贷相抵。
//     (cryptogame 没有独立的「结算完成」回调 —— 它的结算就是 win / rollback 这两个动词。)
//  ③ **关闭 · 结清侧仍跑**:逐笔对账 / 孤儿扣款自愈(真退款)/ 日对账单 / 月度应付 在关闭态**照常跑**;
//     调度器按出站表分流:结清侧 `ran` 且不 `skipped`,玩法侧(目录同步)`skipped=provider_disabled`
//     且**零出站**。最后重新开启 → 新注恢复(同样量时延)。
//
// ── 夹具纪律 ────────────────────────────────────────────────────────────────
// · 租户自建、跑完删掉;`ProviderIntegration` 是平台级单例 → 进门拍快照、`finally` 原样放回;
// · 结清侧会真的写日单 / 月单 / 定时任务租约行,而那些行的键(昨天、本月)不由本脚本挑 ——
//   所以按窗口拍快照、跑完删新增的、把原有的原样放回;
// · 孤儿自愈按设计扫**全库**:模拟对手盘只对本脚本那一笔说「可退」,其余一律「已派彩、不可退」,
//   免得把测试库里别的残留注退掉(那会让别的脚本红在与本条无关的地方);
// · 孤儿自愈还有一道**账本纪元闸**(对方 `ledgerEpoch` 变了 = 对方清过库 → 整轮拒退)。上一条 HTTP E2E
//   (`e2e-cryptogame`)故意演练纪元变更,会把「已知纪元」留成 `epoch-B` —— 所以本脚本的模拟对手盘
//   **回显库里此刻已知的纪元**(没有才用自己的),否则这里会被那道闸(正确地)拦下而红在孤儿自愈上;
//   两条纪元行进门拍快照、出门放回;
// · `--fault=after-open-rounds` 可在开局之后注入异常做收尾证伪(残留必须为 0)。
//
// 运行(单独):DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 npx tsx scripts/e2e-provider-integration.ts
//   ⚠️ 实例与本脚本必须用**同一把** CUSTODY_ENC_KEY(实例要解本脚本写进去的密文)。本机两边都从 .env 拿
//   (实例由 next start 读,脚本由 Prisma Client 在 import 时装进 process.env),**别给任何一边单独塞一把**。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { syncCryptoGameCatalog, cgCode, CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { providerState } from '../src/lib/providerIntegration';
import { runDueJobs, JOBS } from '../src/lib/scheduler';
import { PROVIDER_SKIPPED } from '../src/lib/cronSpec';
import { reconcileTransactions, sweepOrphanBets } from '../src/lib/cryptogameRecon';
import { pullAndReconcileDay, pullMonthlySettlement, settleDateOf } from '../src/lib/cryptogameSettlement';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration, fault } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const OP_ID = 'op_pi';
const SECRET_A = 'pi-secret-A';
const SECRET_B = 'pi-secret-B';
/** 5s TTL + 过期后那一次「拿旧值、触发刷新」的请求 + 轮询间隔。超过它 = 缓存失效机制坏了。 */
const PROPAGATION_LIMIT_MS = 6_500;
const WALLET_PATH = '/api/integrations/cryptogame/wallet';
const CENTS = (d: number) => BigInt(Math.round(d * 100));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };

let SECRET = SECRET_A;
function sign(method: string, path: string, rawBody: string, ts: string, nonce: string, secret = SECRET) {
  return crypto.createHmac('sha256', secret)
    .update(`${method.toUpperCase()}\n${path}\n${rawBody}\n${ts}\n${nonce}`).digest('hex');
}
interface WalletReply { status: number; code?: number; balance?: unknown; message?: unknown }
async function call(action: string, body: Record<string, unknown>, secret = SECRET): Promise<WalletReply> {
  const rawBody = JSON.stringify(body);
  const ts = String(Date.now());
  const nonce = crypto.randomBytes(12).toString('hex');
  const path = `${WALLET_PATH}/${action}`;
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Operator-Id': OP_ID, 'X-Timestamp': ts, 'X-Nonce': nonce, 'X-Sign': sign('POST', path, rawBody, ts, nonce, secret) },
    body: rawBody,
  });
  const json = (await res.json().catch(() => ({}))) as Omit<WalletReply, 'status'>;
  return { status: res.status, ...json };
}
const num = (v: unknown) => Number(String(v ?? 'NaN'));

/** 轮询到 probe 为真,返回耗时;超过上限直接抛(带 label)。 */
async function waitUntil(label: string, probe: () => Promise<boolean>, maxMs = PROPAGATION_LIMIT_MS): Promise<number> {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    if (await probe()) return Date.now() - t0;
    await sleep(150);
  }
  throw new Error(`${label}:${maxMs}ms 内实例仍未读到新配置(快照 TTL 是 5s;两边 CUSTODY_ENC_KEY 一样吗?)`);
}

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, { repeatable: 'e2e-provider-integration 测试夹具:脚本要能反复重跑', tenantId, type: 'DEPOSIT', reference: `seed:${userId}:${Math.random()}`, postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }] });
  });
}
async function balanceOf(tenantId: string, userId: string): Promise<bigint> {
  return (await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER' } }))?.balance ?? -1n;
}
async function postingsSum(tenantId: string): Promise<bigint> {
  const rows = await prisma.posting.findMany({ where: { journalEntry: { tenantId } }, select: { amount: true } });
  return rows.reduce((s, r) => s + r.amount, 0n);
}
async function mintToken(tenantId: string, userId: string, gameCode: string) {
  const token = crypto.randomBytes(24).toString('hex');
  await prisma.providerGameToken.create({ data: { token, provider: CRYPTOGAME_PROVIDER, tenantId, userId, gameCode, currency: 'USD', expiresAt: new Date(Date.now() + 3_600_000) } });
  return token;
}
async function cleanupTenant(tenantId: string) {
  await prisma.rebateAccrualLog.deleteMany({ where: { tenantId } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.referralEarning.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.providerTransaction.deleteMany({ where: { tenantId } });
  await prisma.providerGameToken.deleteMany({ where: { tenantId } });
  await prisma.tenantGame.deleteMany({ where: { tenantId } });
  await prisma.riskFlag.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

// ── 结清侧会写到的行:按窗口拍快照、跑完复原 ────────────────────────────────
const DAILY_JSON = ['byGame', 'byTenant', 'raw'] as const;
const MONTHLY_JSON = ['recomputeMeta', 'byGame', 'dailyStatementIds', 'tenantAllocSnapshot', 'raw'] as const;
/** Prisma 回填 Json? 列:读出来的 null 要写回成 DbNull(直接给 null 会被拒)。 */
function jsonNullsToDb<T extends Record<string, unknown>>(row: T, keys: readonly string[]): T {
  const out: Record<string, unknown> = { ...row };
  for (const k of keys) if (out[k] === null) out[k] = Prisma.DbNull;
  return out as T;
}
const CRON_KEYS = ['cron:cryptogame-daily-statement', 'cron:cryptogame-orphan-sweep', 'cron:cryptogame-game-sync'];
/** 与 `cryptogameRecon.ts` 同名(EPOCH_KEY 未导出;EPOCH_ALERT_KEY 导出了但两者要一起拍快照,这里按前缀取)。 */
const EPOCH_KEY = 'cryptogame:ledgerEpoch';
function prevPeriodOf(period: string): string {
  const y = Number(period.slice(0, 4)); const m = Number(period.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

async function main() {

  // 与 sweepDailyStatements 同一套日期算法:今天(UTC+8 日切)往回 1..7 天;月单是本月 + 上月
  const today = settleDateOf(new Date());
  const dates = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(today + 'T00:00:00Z') - (i + 1) * 86_400_000).toISOString().slice(0, 10));
  const D = dates[0];
  const periods = [today.slice(0, 7), prevPeriodOf(today.slice(0, 7))];
  const P = D.slice(0, 7);

  const integrationBefore = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  const cronBefore = await prisma.systemState.findMany({ where: { key: { in: CRON_KEYS } } });
  const epochBefore = await prisma.systemState.findMany({ where: { key: { startsWith: EPOCH_KEY } } });
  // 模拟对手盘回显的纪元 = 库里此刻已知的那个(见文件头);第一次跑(库里没有)才用自己的
  const knownEpoch = epochBefore.find((r) => r.key === EPOCH_KEY)?.value ?? 'epoch-pi';
  const dailyBefore = await prisma.providerDailyStatement.findMany({ where: { provider: CRYPTOGAME_PROVIDER, settleDate: { in: dates } } });
  const monthlyBefore = await prisma.providerSettlement.findMany({ where: { provider: CRYPTOGAME_PROVIDER, period: { in: periods } } });
  const created: string[] = [];
  const orphanFlagBefore = process.env.CRYPTOGAME_ORPHAN_REFUND;

  // 模拟对手盘(recon / final-state / 日单 / 月单 / 注单 / 目录),带命中计数
  const hits: Record<string, number> = {};
  const hit = (k: string) => { hits[k] = (hits[k] ?? 0) + 1; };
  let mirror: Array<Record<string, unknown>> = [];
  const stmt: Record<string, { turnover: string; payout: string; ggr: string; share: string }> = {};
  const month: Record<string, { share: string; payable: string }> = {};
  const mock = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      res.setHeader('content-type', 'application/json');
      const u = req.url ?? '';
      if (u.endsWith('/provider/recon/transactions')) { hit('transactions'); return res.end(JSON.stringify({ code: 0, data: { items: mirror, nextCursor: null, hasMore: false } })); }
      if (u.endsWith('/provider/recon/transaction')) {
        hit('transaction');
        const id = String(body.transactionId ?? '');
        return res.end(mirror.some((m) => m.transactionId === id) ? JSON.stringify({ code: 0, data: { transactionId: id, status: 'CONFIRMED' } }) : JSON.stringify({ code: 1006, message: 'transaction_not_found' }));
      }
      if (u.endsWith('/provider/order/final-state')) {
        hit('final-state');
        const id = String(body.betTxnId ?? '');
        // **只对本脚本那一笔孤儿说「可退」**;其余(含测试库里别的残留)一律「已派彩、不可退」
        const orphan = id === 'CGB-PI-ORPH';
        return res.end(JSON.stringify({ code: 0, data: { ledgerEpoch: knownEpoch, betTxnId: id, found: !orphan, betState: orphan ? 'NOT_FOUND' : 'WON', settled: !orphan, refundable: orphan } }));
      }
      if (u.endsWith('/provider/recon/daily-statement')) {
        hit('daily-statement');
        const s = stmt[String(body.settleDate)];
        if (!s) return res.end(JSON.stringify({ code: 1008, message: 'no_statement' }));
        return res.end(JSON.stringify({ code: 0, data: { statementId: 'stmt_pi_' + body.settleDate, version: 1, frozen: true, generatedAt: Date.parse(body.settleDate + 'T02:00:00Z'), currency: 'USD', total: { turnover: s.turnover, payout: s.payout, rollback: '0', ggr: s.ggr, revShareRate: '0.15', providerShare: s.share } } }));
      }
      if (u.endsWith('/settlement')) { // 真实路径是 /provider/recon/settlement(pullMonthlySettlement)
        hit('settlement');
        const m = month[String(body.period)];
        if (!m) return res.end(JSON.stringify({ code: 1008, message: 'no_settlement' }));
        return res.end(JSON.stringify({ code: 0, data: { period: body.period, frozen: false, status: 'DRAFT', total: { providerShare: m.share }, adjustments: '0', payable: m.payable, adjustmentItems: [] } }));
      }
      if (u.endsWith('/provider/recon/orders')) { hit('orders'); return res.end(JSON.stringify({ code: 0, data: { items: [], nextCursor: null } })); }
      if (u.endsWith('/provider/game/list')) { hit('game-list'); return res.end(JSON.stringify({ code: 0, data: [] })); }
      hit('other');
      res.end(JSON.stringify({ code: 1008, message: 'unknown' }));
    });
  });
  await new Promise<void>((r) => mock.listen(0, r));
  const apiBase = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
  const values = (secret: string) => ({ apiBase, operatorId: OP_ID, secretKey: secret, currency: 'USD' });

  try {
    // ── ⑥ 配置改动 5 秒内在另一个进程生效 ──────────────────────────────────────
    // 判据:签名过了才走到 token 校验(1010);签名没过是 1003。假 token + 我方密钥 → 1010 = 实例在用这把钥匙。
    const accepts = (secret: string) => async () => (await call('authenticate', { token: 'bogus-probe', gameCode: 'sanguo' }, secret)).code === 1010;
    await configureIntegration(CRYPTOGAME_PROVIDER, { values: values(SECRET_A), enabled: true }, 'e2e-provider-integration');
    const tA = await waitUntil('写入密钥 A', accepts(SECRET_A));
    await configureIntegration(CRYPTOGAME_PROVIDER, { values: values(SECRET_B), enabled: true }, 'e2e-provider-integration');
    const tB = await waitUntil('密钥 A → B', accepts(SECRET_B));
    SECRET = SECRET_B;
    assert.ok(tB <= PROPAGATION_LIMIT_MS, `换密钥 ${tB}ms 才生效,超过 ${PROPAGATION_LIMIT_MS}ms`);
    assert.equal((await call('authenticate', { token: 'bogus-probe', gameCode: 'sanguo' }, SECRET_A)).code, 1003, '换密钥生效后旧密钥必须被拒(不是两把都收)');
    ok(`配置改动跨进程生效:写入 ${tA}ms · 换密钥 ${tB}ms(上限 ${PROPAGATION_LIMIT_MS}ms)· 旧密钥同时失效`);

    // ── 夹具:自建租户 + 玩家,开两局 ───────────────────────────────────────────
    await syncCryptoGameCatalog();
    const t = await prisma.tenant.create({ data: { slug: `pi-e2e-${Date.now()}`, name: 'PI E2E' } });
    created.push(t.id);
    const alice = await prisma.user.create({ data: { tenantId: t.id, username: 'pi-alice', passwordHash: 'x'.repeat(60) } });
    await fund(t.id, alice.id, 1000);
    await prisma.tenantGame.upsert({ where: { tenantId_gameCode: { tenantId: t.id, gameCode: cgCode('sanguo') } }, update: { allowed: true, published: true }, create: { tenantId: t.id, gameCode: cgCode('sanguo'), allowed: true, published: true } });

    const auth = await call('authenticate', { token: await mintToken(t.id, alice.id, cgCode('sanguo')), gameCode: 'sanguo', currency: 'USD' });
    assert.equal(auth.code, 0, `开着时认证应通过:${JSON.stringify(auth)}`);
    assert.equal(num((await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R1', transactionId: 'CGB-PI-1', amount: '20.00', currency: 'USD' })).balance), 980, 'R1 下注 $20');
    assert.equal(num((await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R2', transactionId: 'CGB-PI-2', amount: '30.00', currency: 'USD' })).balance), 950, 'R2 下注 $30');
    assert.equal(num((await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'RO', transactionId: 'CGB-PI-ORPH', amount: '10.00', currency: 'USD' })).balance), 940, 'RO 下注 $10(将成孤儿)');
    await prisma.providerTransaction.updateMany({ where: { provider: CRYPTOGAME_PROVIDER, txRef: 'CGB-PI-ORPH' }, data: { createdAt: new Date(Date.now() - 20 * 60_000) } });
    fault('after-open-rounds');

    // ── 关闭(上游维护)→ 等实例读到 ───────────────────────────────────────────
    await configureIntegration(CRYPTOGAME_PROVIDER, { values: values(SECRET_B), enabled: false, disabledReason: 'maintenance' }, 'e2e-provider-integration');
    const probeToken = await mintToken(t.id, alice.id, cgCode('sanguo'));
    const tClose = await waitUntil('关闭开关', async () => (await call('authenticate', { token: probeToken, gameCode: 'sanguo', currency: 'USD' })).code === 1007);

    // ── ① 新注被拒:业务码 1007,不是 500;零落库、余额不动 ──────────────────────
    const rejected = await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R3', transactionId: 'CGB-PI-3', amount: '1.00', currency: 'USD' });
    assert.equal(rejected.status, 200, `拒新注必须是 HTTP 200 + 业务码,不是 ${rejected.status}`);
    assert.equal(rejected.code, 1007, `关闭后下注应回对方码表里的 1007(game_not_open),实收 ${JSON.stringify(rejected)}`);
    assert.equal(await prisma.providerTransaction.count({ where: { provider: CRYPTOGAME_PROVIDER, txRef: 'CGB-PI-3' } }), 0, '被拒的注零落库');
    assert.equal(await balanceOf(t.id, alice.id), CENTS(940), '被拒时一分钱都没动');
    const rejectedAuth = await call('authenticate', { token: await mintToken(t.id, alice.id, cgCode('sanguo')), gameCode: 'sanguo', currency: 'USD' });
    assert.equal(rejectedAuth.status, 200); assert.equal(rejectedAuth.code, 1007, '关闭后新会话认证同样 1007');
    ok(`关闭 · 新注被拒:${tClose}ms 后生效,下注 / 认证回 1007(HTTP 200),零落库,余额不动`);

    // ── ② 在飞的钱:派彩 / 冲正照常入账,账本相抵 ───────────────────────────────
    const win = await call('win', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R1', transactionId: 'CGW-PI-1', referenceTransactionId: 'CGB-PI-1', amount: '10.00', winTime: Date.now() });
    assert.equal(win.code, 0, `关闭后派彩必须成功:${JSON.stringify(win)}`);
    assert.equal(num(win.balance), 950, '派彩 $10 入账');
    const rb = await call('rollback', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R2', transactionId: 'CGR-PI-1', referenceTransactionId: 'CGB-PI-2', amount: '30.00' });
    assert.equal(rb.code, 0, `关闭后冲正必须成功:${JSON.stringify(rb)}`);
    assert.equal(num(rb.balance), 980, '冲正 $30 退回');
    const winRow = await prisma.providerTransaction.findFirst({ where: { provider: CRYPTOGAME_PROVIDER, txRef: 'CGW-PI-1' } });
    const rbRow = await prisma.providerTransaction.findFirst({ where: { provider: CRYPTOGAME_PROVIDER, txRef: 'CGR-PI-1' } });
    assert.equal(winRow?.referenceTxRef, 'CGB-PI-1', '派彩行回指原注'); assert.equal(rbRow?.referenceTxRef, 'CGB-PI-2', '冲正行回指原注');
    assert.equal(await postingsSum(t.id), 0n, '账本借贷相抵');
    assert.equal(await balanceOf(t.id, alice.id), CENTS(980), '缓存余额 = 940 + 10 + 30');
    ok('关闭 · 在飞的钱:派彩与冲正照常入账、回指原注、账本借贷相抵');

    // ── ③ 结清侧仍跑(本进程快照已是关闭态;每一步之前都确认还关着)────────────────
    assert.equal(await providerState(CRYPTOGAME_PROVIDER), 'disabled', '前置:本进程看到的也是关闭态');
    // 逐笔对账
    const rep = await reconcileTransactions(Date.now() - 3_600_000, Date.now() + 60_000);
    assert.ok(rep.missingTheirs.includes('CGB-PI-ORPH'), '关闭态下逐笔对账照常跑:孤儿候选被列出');
    assert.ok((hits.transactions ?? 0) >= 1, '真的出站拉了对方流水');
    ok('关闭 · 结清侧:逐笔对账照常出站并给出差异');
    // 孤儿扣款自愈(真退款)
    process.env.CRYPTOGAME_ORPHAN_REFUND = '1';
    const sweep = await sweepOrphanBets({ graceMs: 60_000 });
    assert.equal(sweep.skippedFlagOff, false);
    assert.equal(sweep.epochChanged, undefined, `纪元闸不该被触发(模拟对手盘回显的是已知纪元 ${knownEpoch}):${JSON.stringify(sweep)}`);
    assert.ok(sweep.refunded.includes('CGB-PI-ORPH'), `关闭态下孤儿自愈照常退款:${JSON.stringify(sweep)}`);
    assert.equal(await balanceOf(t.id, alice.id), CENTS(990), '孤儿 $10 退回玩家');
    assert.equal(await postingsSum(t.id), 0n, '退款后账本仍相抵');
    delete process.env.CRYPTOGAME_ORPHAN_REFUND;
    ok('关闭 · 结清侧:孤儿扣款自愈照常退款(玩家被扣的钱不因关闭而挂着)');
    // 日对账单
    stmt[D] = { turnover: '0', payout: '0', ggr: '0', share: '0' };
    const day = await pullAndReconcileDay(D);
    assert.equal(day.pulled, true, `关闭态下日对账单照常拉取:${JSON.stringify(day)}`);
    assert.ok(await prisma.providerDailyStatement.findUnique({ where: { provider_settleDate: { provider: CRYPTOGAME_PROVIDER, settleDate: D } } }), '日单落库');
    ok('关闭 · 结清侧:日对账单照常拉取存档');
    // 月度应付(可能已有当月行 —— 先挪开,复原时放回)
    await prisma.providerSettlement.deleteMany({ where: { provider: CRYPTOGAME_PROVIDER, period: P } });
    month[P] = { share: '0', payable: '0' };
    const ms = await pullMonthlySettlement(P);
    assert.ok(ms, '关闭态下月度应付照常拉取(返回非 null)');
    assert.equal(ms!.payableCents, 0n, '对方口径应付已解析');
    assert.ok(await prisma.providerSettlement.findUnique({ where: { provider_period: { provider: CRYPTOGAME_PROVIDER, period: P } } }), '月单落库');
    ok('关闭 · 结清侧:月度应付照常拉取');
    // 调度器分流:结清侧 ran、玩法侧 skipped 且零出站
    assert.equal(await providerState(CRYPTOGAME_PROVIDER), 'disabled', '前置:跑调度器之前仍是关闭态');
    await prisma.systemState.deleteMany({ where: { key: { in: CRON_KEYS } } });
    const gameListBefore = hits['game-list'] ?? 0;
    const dailyHitsBefore = hits['daily-statement'] ?? 0;
    const ranJobs = await runDueJobs(new Date(), JOBS.filter((j) => CRON_KEYS.includes(`cron:${j.key}`)));
    const byKey = Object.fromEntries(ranJobs.map((r) => [r.key, r]));
    assert.equal(byKey['cryptogame-daily-statement']?.ran, true, '结清侧「三方游戏日对账」被认领');
    assert.equal(byKey['cryptogame-daily-statement']?.skipped, undefined, '结清侧不跳过');
    assert.ok((hits['daily-statement'] ?? 0) > dailyHitsBefore, '日对账任务真的出站了');
    assert.equal(byKey['cryptogame-orphan-sweep']?.ran, true, '结清侧「孤儿扣款自愈」被认领');
    assert.equal(byKey['cryptogame-orphan-sweep']?.skipped, undefined, '结清侧不跳过');
    assert.equal(byKey['cryptogame-game-sync']?.ran, true, '玩法侧「目录同步」被认领(写中性 outcome)');
    assert.equal(byKey['cryptogame-game-sync']?.skipped, PROVIDER_SKIPPED, '玩法侧关闭时跳过,原因码 provider_disabled');
    assert.equal(hits['game-list'] ?? 0, gameListBefore, '玩法侧零出站');
    const syncOutcome = await prisma.systemState.findUnique({ where: { key: 'cron:cryptogame-game-sync' } });
    assert.match(syncOutcome?.value ?? '', /"skipped":"provider_disabled"/, '跳过写进 outcome(服务状况页渲成灰色「未启用」,不静默)');
    ok('关闭 · 调度器分流:日对账 / 孤儿自愈 ran 且真出站,目录同步 skipped=provider_disabled 且零出站');
    // 全程关着
    assert.equal((await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R3', transactionId: 'CGB-PI-3b', amount: '1.00', currency: 'USD' })).code, 1007, '结清侧跑完,新注仍被拒');

    // ── 重新开启 → 新注恢复(同样量时延)─────────────────────────────────────────
    await configureIntegration(CRYPTOGAME_PROVIDER, { values: values(SECRET_B), enabled: true }, 'e2e-provider-integration');
    const tOpen = await waitUntil('重新开启', async () => (await call('authenticate', { token: probeToken, gameCode: 'sanguo', currency: 'USD' })).code === 0);
    const back = await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R4', transactionId: 'CGB-PI-4', amount: '1.00', currency: 'USD' });
    assert.equal(back.code, 0, `重新开启后下注应恢复:${JSON.stringify(back)}`);
    assert.equal(num(back.balance), 989);
    assert.equal(await postingsSum(t.id), 0n);
    ok(`重新开启:${tOpen}ms 后新注恢复(上限 ${PROPAGATION_LIMIT_MS}ms),账本仍相抵`);

    console.log(`\n✅ 供应商关闭语义 HTTP E2E 通过(${passed} 组断言)\n`);
  } finally {
    mock.close();
    if (orphanFlagBefore === undefined) delete process.env.CRYPTOGAME_ORPHAN_REFUND; else process.env.CRYPTOGAME_ORPHAN_REFUND = orphanFlagBefore;
    // 结清侧写过的行:窗口内全删,原有的原样放回
    await prisma.providerDailyStatement.deleteMany({ where: { provider: CRYPTOGAME_PROVIDER, settleDate: { in: dates } } });
    if (dailyBefore.length) await prisma.providerDailyStatement.createMany({ data: dailyBefore.map((r) => jsonNullsToDb(r, DAILY_JSON)) as unknown as Prisma.ProviderDailyStatementCreateManyInput[] });
    await prisma.providerSettlement.deleteMany({ where: { provider: CRYPTOGAME_PROVIDER, period: { in: periods } } });
    if (monthlyBefore.length) await prisma.providerSettlement.createMany({ data: monthlyBefore.map((r) => jsonNullsToDb(r, MONTHLY_JSON)) as unknown as Prisma.ProviderSettlementCreateManyInput[] });
    await prisma.systemState.deleteMany({ where: { key: { in: CRON_KEYS } } });
    if (cronBefore.length) await prisma.systemState.createMany({ data: cronBefore });
    await prisma.systemState.deleteMany({ where: { key: { startsWith: EPOCH_KEY } } });
    if (epochBefore.length) await prisma.systemState.createMany({ data: epochBefore });
    for (const id of created) await cleanupTenant(id);
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, integrationBefore);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('❌ 供应商关闭语义 HTTP E2E 失败:', e); process.exit(1); });
