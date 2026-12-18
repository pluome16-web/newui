// 人工入账统一入口 · HTTP 层 E2E(betting_test 专用)。
// 战役「风控与审计整改」批 1 · T11(PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.1)。
//
// **走真实路由**(真发 HTTP,自建租户 / 玩家 / 订单,用完删净),不是纯函数替身、不是 grep 源码。逐条证明:
//   ① 法币确认到账:原因必填 · 默认上限 $1,000(说得出上限与去哪改)· 实到金额(填 100 而下单 10,000,000 → 入 $100;不填 → 下单金额)·
//      已失败 / 已过期 / 已冲正 / 已入账各被拒且各留 `deposit.credit.rejected`(不再 500)· `manual_credit` 标记;
//   ② 加密确认到账:必带链上哈希 · 同租户 / **跨租户**同一哈希第二次被拒(跨租户文案不透出对方的订单 / 租户)· 大小写不同的同一哈希也拒 · 超限拒;
//   ③ 手工补记:原因 · 上限 · 与确认到账共用「全平台同一哈希只入一次」· 成功落标记;
//   ④ 审批闸开:提交后余额不动、审批单在(payload 带 source)· 批准后入账并落标记 · **批准时上限读那一刻的配置** ·
//      **批准前另一租户先用掉同一哈希 → 执行时被拒(锁内那次复检)** ·
//      **旧 payload(无 source)批准后仍按手工补记执行**;
//   ⑤ 向 SGPay 反查(本进程直调入口 + 本地 SGPay 桩):已过期单可反查入账并有审计 · 已入账 / 已失败 / 已冲正的拒绝并留痕 ·
//      **不受上限、不进审批闸、不落 manual_credit 标记**。
//
// 2026-09-25 T5 第②段(战役「对账优化」):结算导入改只读核对,原④「结算导入」与⑤里
// 「结算导入」那半段已删除 —— 只读核对的服务层 E2E 见 `scripts/e2e-recon-statement.ts`。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401):
//   BASE_URL=http://localhost:3102 npx tsx scripts/e2e-manual-deposit-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256),全程不涉及密码。
// 审批的「批准」在本进程直调 `approveRequest`(与审批页的按钮走同一个函数):审批执行器在本进程跑,所以调上限配置后立刻生效。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';
import { encryptSecret } from '../src/lib/secretBox';
import { submitApproval, approveRequest } from '../src/lib/approvals';
import { requerySgpayDeposit } from '../src/lib/manualDeposit';
import { DepositError } from '../src/lib/deposits';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3102';
const COOKIE = 'bs_admin_session';
const NETWORK = 'ARBITRUM_SEPOLIA'; // 测试网;非生产运行时允许
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (n: number) => crypto.randomBytes(n).toString('hex');

interface Resp { status: number; body: Record<string, unknown> }
async function call(token: string, path: string, body: unknown): Promise<Resp> {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` }, body: JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}
const errOf = (r: Resp) => String(r.body.error ?? '');
const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t11-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t11-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T11 ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

// ── 本地 SGPay 桩(只应答「反查」)。与 e2e-fiat-sgpay 同一做法:出站闸的逃生口 `SGPAY_E2E_ALLOW_LOCAL` 只放行回环地址 ──
const SGPAY_API_KEY = 'e2e-t11-sgpay-api-key-0001';
const SGPAY_SIGN_KEY = 'e2e-t11-sgpay-sign-key-0002';
const stub = { actual: '20000.00', status: 'succeeded', queryCount: 0 };
function startStub(): Promise<{ server: http.Server; base: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        res.writeHead(200, { 'content-type': 'application/json' });
        if (req.url === '/api/v3/deposits/query') {
          stub.queryCount += 1;
          res.end(JSON.stringify({ code: 200, message: 'OK', data: {
            mid: 'e2emid-t11', no: `SGQ${String(body.order_no).slice(-6)}`, order_no: body.order_no,
            amount: '20000.00', actual_amount: stub.actual, fee: '0.00', status: stub.status,
          } }));
        } else res.end(JSON.stringify({ code: -9999, message: 'unknown path' }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, base: `http://127.0.0.1:${addr.port}` });
    });
  });
}

// ── 模拟竞态用:蒙住「预检」那一次全平台哈希查询,只剩入账事务锁内那一道 ──────────────────────────
// 预检走全局连接(非事务)、锁内那一道走事务客户端(runInTransaction)。开关打开时,前者对「按 txHash 查订单」一律返回 null ——
// 等价于「预检通过之后、入账事务开始之前,同一个哈希被别处用掉了」。没有这个开关,执行时的预检会先于事务里那道挡住,
// 拿掉事务里那一道(F6)E2E 照样绿 —— 「没走到那一行的不算证伪」。
let blindHashPrecheck = false;
prisma.$use(async (params, next) => {
  const where = (params.args as { where?: { txHash?: unknown } } | undefined)?.where;
  if (blindHashPrecheck && params.model === 'DepositOrder' && params.action === 'findFirst' && !params.runInTransaction && where?.txHash) return null;
  return next(params);
});

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const mkTenant = async (tag: string) => {
    const t = await prisma.tenant.create({ data: { slug: `e2e-t11${tag}-${stamp}`, name: `T11 manual deposit ${tag}` } });
    trackTenant(t.id); // 建完立刻登记,别等到用完
    return t;
  };
  const A = await mkTenant('a');
  const B = await mkTenant('b');
  const mkUser = (t: { id: string }, n: string) => prisma.user.create({
    data: { tenantId: t.id, username: `t11-${n}-${stamp}-${Math.floor(Math.random() * 1e6)}`, passwordHash: 'x'.repeat(60) },
  });
  const pA = await mkUser(A, 'pa');
  const pB = await mkUser(B, 'pb');
  const pS = await mkUser(A, 'ps'); // SGPay 反查专用玩家:标记 / 余额的断言互不干扰
  const opA = await seedOperator(A.id, ['deposits.review', 'recon.manage'], 'opa');
  const opB = await seedOperator(B.id, ['deposits.review', 'recon.manage'], 'opb');
  const noPerm = await seedOperator(A.id, ['users.view'], 'noperm');
  // ⑥ 段的批准人:**必须是库里真实存在、在职、持 `approvals.review` 的操作员**(2026-09-20,T20;G1 的 N-1)。
  // 原来这里传的是一个合成 id(`e2e-approver-<stamp>`),T14 加了「执行前重核」之后,`recheckActors`
  // 查不到这个操作员 → 判「投票人的账号已被删除」→ 整单落 FAILED,⑥ 段中途抛断言、⑦ 段整段没跑。
  // 与 opA 分开两个人:`approvalGate` 闸① 不许批自己提交的(提交走 opA 的会话)。
  const approver = await seedOperator(A.id, ['approvals.review'], 'approver');

  const balanceOf = async (t: { id: string }, u: { id: string }) =>
    (await prisma.account.findFirst({ where: { tenantId: t.id, userId: u.id, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;
  const order = (id: string) => prisma.depositOrder.findUniqueOrThrow({ where: { id } });
  const audits = (t: { id: string }, action: string) => prisma.auditLog.findMany({ where: { tenantId: t.id, action }, orderBy: { createdAt: 'asc' } });
  const meta = (r: { metadata: unknown } | undefined) => (r?.metadata ?? {}) as Record<string, unknown>;
  const flags = (t: { id: string }, u: { id: string }) => prisma.riskFlag.findMany({ where: { tenantId: t.id, userId: u.id, type: 'manual_credit' } });
  const flagSources = async (t: { id: string }, u: { id: string }) =>
    (await flags(t, u)).map((f) => String((f.detail as Record<string, unknown>).source)).sort();
  const mkFiat = (t: { id: string }, u: { id: string }, amount: string, status: 'CREATED' | 'FAILED' | 'EXPIRED' | 'REVERSED' = 'CREATED') =>
    prisma.depositOrder.create({ data: { tenantId: t.id, userId: u.id, method: 'FIAT', channel: 'mock-fiat-bank', requestedCurrency: 'USD', requestedAmount: amount, status } });
  const mkCrypto = (t: { id: string }, u: { id: string }, amount: string) =>
    prisma.depositOrder.create({ data: { tenantId: t.id, userId: u.id, method: 'CRYPTO', channel: 'mock-crypto', requestedCurrency: 'USDT', requestedAmount: amount, network: NETWORK } });
  const mkAddr = (t: { id: string }, u: { id: string }) => {
    const address = `0x${hex(20)}`;
    return prisma.depositAddress.create({
      data: { tenantId: t.id, userId: u.id, family: 'EVM', address, derivationIndex: 991_000 + Math.floor(Math.random() * 9000), watchUntil: new Date(Date.now() + 86_400_000) },
    });
  };
  const setLimit = async (t: { id: string }, usd: number | null, wait = true) => {
    await updateTenantConfig(t.id, (c) => {
      const d = { ...((c.deposit as Record<string, unknown>) ?? {}) };
      if (usd === null) delete d.manualCreditMaxUsd; else d.manualCreditMaxUsd = usd;
      c.deposit = d;
    });
    if (wait) await sleep(2600); // 服务实例的租户配置缓存 ≤2s 重载
  };
  const confirm = (tok: string, orderId: string, body: Record<string, unknown>) => call(tok, `/api/admin/deposits/${orderId}`, { action: 'credit', ...body });
  const manual = (tok: string, body: Record<string, unknown>) => call(tok, '/api/admin/deposits/manual-credit', body);
  // 结算导入(`/api/admin/settlements`)已改只读核对(T5 第②段),不再是人工入账入口的一部分——
  // 权限也从 `deposits.review` 换成了 `recon.manage`,不在本脚本的验证范围,见 `scripts/e2e-recon-statement.ts`。

  // ── ⓪ 权限不变 ────────────────────────────────────────────────────────────
  console.log('⓪ 权限不变');
  const fx0 = await mkFiat(A, pA, '5');
  for (const [name, r] of [
    ['确认到账', await confirm(noPerm.token, fx0.id, { reason: '越权试探' })],
    ['手工补记', await manual(noPerm.token, { network: NETWORK, txHash: `0x${hex(32)}`, toAddress: `0x${hex(20)}`, amount: '1', reason: 'x' })],
  ] as const) {
    assert.ok(r.status === 403 || r.status === 401, `${name}:没有权限的账号应被挡下,实得 ${r.status}`);
  }
  assert.equal((await order(fx0.id)).status, 'CREATED', '越权请求动了订单');
  ok('权限不变:确认到账 / 补记对没有对应权限的账号一律挡下(没有新增权限 key)');

  // ══ ① 法币确认到账 ═══════════════════════════════════════════════════════
  console.log('① 法币确认到账');
  const f1 = await mkFiat(A, pA, '30');
  let bal = await balanceOf(A, pA);
  let r = await confirm(opA.token, f1.id, { reason: '   ' });
  assert.equal(r.status, 400, '原因为空(纯空白)→ 400');
  assert.match(errOf(r), /请填写确认到账的原因/);
  assert.equal((await order(f1.id)).status, 'CREATED');
  assert.equal(await balanceOf(A, pA), bal, '被拒的确认没动钱');
  let rej = await audits(A, 'deposit.credit.rejected');
  assert.ok(rej.some((a) => a.targetId === f1.id && /请填写确认到账的原因/.test(String(meta(a).rejectReason)) && meta(a).orderStatus === 'CREATED'), '原因为空 → 留一条 .rejected');
  ok('确认到账:原因为空(含纯空白)→ 400,并留一条 deposit.credit.rejected(带订单状态),订单与余额没动');

  const f2 = await mkFiat(A, pA, '2000');
  r = await confirm(opA.token, f2.id, { reason: '银行已到账' });
  assert.equal(r.status, 400, '默认上限 $1,000:$2,000 被拒');
  assert.match(errOf(r), /不得超过 1000\.00 USD/, '拒绝话术没说出上限是多少');
  assert.match(errOf(r), /资金限额/, '拒绝话术没说去哪一页改');
  assert.equal((await order(f2.id)).status, 'CREATED');
  assert.equal(await balanceOf(A, pA), bal);
  ok('确认到账:没配上限的租户 = $1,000,超限被拒并说出「上限多少、在哪一页改」,订单余额没动');

  const f3 = await mkFiat(A, pA, '10000000');
  r = await confirm(opA.token, f3.id, { reason: '银行到账只有 100', receivedAmount: '100' });
  assert.equal(r.status, 200, `实到 100 的入账应通过:${errOf(r)}`);
  const f3o = await order(f3.id);
  assert.equal(f3o.status, 'CREDITED');
  assert.equal(f3o.creditedUsdCents, 10_000n, '填了实到金额 100,入账应是 $100,不是下单的 10,000,000');
  assert.equal(await balanceOf(A, pA), bal + 10_000n);
  bal += 10_000n;
  const cA3 = (await audits(A, 'deposit.credit')).find((a) => a.targetId === f3.id);
  assert.ok(cA3 && meta(cA3).reason === '银行到账只有 100' && meta(cA3).receivedAmount === '100', '成功审计带原因与实到金额');
  ok('确认到账:填实到金额 100 而下单 10,000,000 → 入账 $100(上限判定与入账用同一个美元分口径);审计带原因与实到金额');

  const f4 = await mkFiat(A, pA, '30');
  r = await confirm(opA.token, f4.id, { reason: '银行已到账' });
  assert.equal(r.status, 200);
  assert.equal((await order(f4.id)).creditedUsdCents, 3_000n, '不填实到金额 = 下单金额');
  assert.equal(await balanceOf(A, pA), bal + 3_000n);
  bal += 3_000n;
  ok('确认到账:不填实到金额 → 按下单金额入账 $30');

  const badStates: [string, 'FAILED' | 'EXPIRED' | 'REVERSED', RegExp][] = [
    ['已失败', 'FAILED', /「已失败」/], ['已过期', 'EXPIRED', /「已过期」/], ['已冲正', 'REVERSED', /「已冲正」/],
  ];
  for (const [word, st, re] of badStates) {
    const o = await mkFiat(A, pA, '12', st);
    const before = (await audits(A, 'deposit.credit.rejected')).length;
    const x = await confirm(opA.token, o.id, { reason: '试探' });
    assert.equal(x.status, 400, `${word}的单子确认到账应被拒(不再入账 / 不再 500),实得 ${x.status}`);
    assert.match(errOf(x), re, `${word}:拒绝没说清是这一档`);
    assert.equal((await order(o.id)).status, st, `${word}:订单状态被改了`);
    const after = await audits(A, 'deposit.credit.rejected');
    assert.equal(after.length, before + 1, `${word}:没留 deposit.credit.rejected`);
    assert.equal(meta(after[after.length - 1]).orderStatus, st);
  }
  assert.equal(await balanceOf(A, pA), bal, '三种状态被拒都没动钱');
  const again = await confirm(opA.token, f4.id, { reason: '重复点' });
  assert.equal(again.status, 400);
  assert.equal(errOf(again), '订单已加值', '已入账的单子沿用改造前那一句');
  assert.equal(await balanceOf(A, pA), bal, '重复确认没有再入账');
  ok('确认到账状态闸:已失败 / 已过期 / 已冲正 / 已入账各被拒(各留 .rejected,不再入账、不再 500),余额没动');

  const sg0 = await prisma.depositOrder.create({
    data: { tenantId: A.id, userId: pA.id, method: 'FIAT', channel: 'sgpay', requestedCurrency: 'CNY', requestedAmount: '720.00', metadata: { lockedRate: '7.20' } },
  });
  r = await confirm(opA.token, sg0.id, { reason: '试探' });
  assert.equal(r.status, 400, 'SGPay 单确认到账不填实到金额应被拒(沿用)');
  assert.match(errOf(r), /通道未给实付金额/, 'SGPay 单不填实到金额仍被拒(沿用)');
  ok('确认到账:SGPay 单必须填实到金额(沿用);不填 → 拒');

  assert.deepEqual(await flagSources(A, pA), ['fiat_confirm', 'fiat_confirm'], '两笔成功的法币确认各落一条 manual_credit 标记');
  const f3Flag = (await flags(A, pA)).map((f) => f.detail as Record<string, unknown>).find((d) => d.orderId === f3.id);
  assert.ok(f3Flag && f3Flag.amountUsd === '100.00 USD' && f3Flag.reason === '银行到账只有 100' && typeof f3Flag.by === 'string',
    '标记 detail 带入账金额(人话美元数)· 原因 · 操作人 · 订单 —— 风控告警页把它逐项列出来,复核的人靠它判断');
  ok('确认到账成功 → 各落一条 manual_credit 风控标记(detail.source = fiat_confirm)');

  // ══ ② 加密确认到账 ═══════════════════════════════════════════════════════
  console.log('② 加密确认到账');
  const c1 = await mkCrypto(A, pA, '7');
  r = await confirm(opA.token, c1.id, { reason: '链上已核对' });
  assert.equal(r.status, 400, '加密确认不带哈希应被拒(哈希必填)');
  assert.match(errOf(r), /必须填写链上交易哈希/, '加密确认不带哈希应被拒(不再用 manual_<id> 占位)');
  assert.equal((await order(c1.id)).status, 'CREATED');
  ok('加密确认到账:不带链上哈希 → 拒');

  const H1 = `0x${hex(32)}`;
  r = await confirm(opA.token, c1.id, { reason: '链上已核对', txHash: `  ${H1.toUpperCase().replace('0X', '0x')}  ` });
  assert.equal(r.status, 200, `带哈希的加密确认应通过:${errOf(r)}`);
  const c1o = await order(c1.id);
  assert.equal(c1o.status, 'CREDITED');
  assert.equal(c1o.txHash, H1, '哈希按去空白 + 小写规整后入库');
  assert.equal(c1o.creditedUsdCents, 700n);
  assert.equal(await balanceOf(A, pA), bal + 700n);
  bal += 700n;
  assert.ok((await flagSources(A, pA)).includes('crypto_confirm'), '加密确认成功也落 manual_credit 标记');
  ok('加密确认到账:带哈希(大小写 / 空白不同)→ 入账 $7,哈希规整后落库,落 manual_credit 标记');

  const c2 = await mkCrypto(A, pA, '5');
  r = await confirm(opA.token, c2.id, { reason: '重复哈希试探', txHash: H1 });
  assert.equal(r.status, 400, '同租户同一哈希第二次应被拒(哈希只入一次)');
  assert.match(errOf(r), /已入过账/, '同租户同一哈希第二次应被拒');
  assert.ok(errOf(r).includes(c1.id), '同租户内命中可以说明是哪一笔');
  const c2b = await confirm(opA.token, c2.id, { reason: '大小写换个写法', txHash: H1.toUpperCase().replace('0X', '0x') });
  assert.equal(c2b.status, 400, '同一哈希换大小写写法也不能再入一次');
  assert.equal((await order(c2.id)).status, 'CREATED');
  ok('加密确认到账:同一哈希第二次(含换大小写写法)被拒,说明是哪一笔');

  const cB = await mkCrypto(B, pB, '5');
  r = await confirm(opB.token, cB.id, { reason: '别的租户拿同一个哈希', txHash: H1 });
  assert.equal(r.status, 400, '跨租户同一哈希应被拒');
  assert.match(errOf(r), /平台上入过账/);
  for (const secret of [c1.id, A.id, A.slug, pA.id, pA.username]) {
    assert.ok(!errOf(r).includes(secret), `跨租户的拒绝文案透出了对方信息「${secret}」:${errOf(r)}`);
  }
  assert.equal((await order(cB.id)).status, 'CREATED');
  assert.ok((await audits(B, 'deposit.credit.rejected')).some((a) => a.targetId === cB.id), '被拒的一方(租户 B)留 .rejected');
  ok('加密确认到账:**跨租户**同一哈希被拒,文案只说「平台上入过账」,不透出对方的订单 / 租户 / 玩家');

  const c3 = await mkCrypto(A, pA, '2000');
  r = await confirm(opA.token, c3.id, { reason: '大额', txHash: `0x${hex(32)}` });
  assert.equal(r.status, 400, '加密确认超默认上限应被拒');
  assert.match(errOf(r), /不得超过 1000\.00 USD/);
  ok('加密确认到账:超默认上限 → 拒并说出上限');

  // ══ ③ 手工补记 ═══════════════════════════════════════════════════════════
  console.log('③ 手工补记');
  const addrA = await mkAddr(A, pA);
  const addrB = await mkAddr(B, pB);
  const mcBody = (o: Record<string, unknown> = {}) => ({ network: NETWORK, txHash: `0x${hex(32)}`, toAddress: addrA.address, amount: '25', reason: '扫链漏了', ...o });
  r = await manual(opA.token, mcBody({ reason: '   ' }));
  assert.equal(r.status, 400, '补记原因为空应被拒');
  assert.equal(errOf(r), '请填写补记原因');
  r = await manual(opA.token, mcBody({ amount: '2000' }));
  assert.equal(r.status, 400, '补记超默认上限应被拒');
  assert.match(errOf(r), /不得超过 1000\.00 USD/);
  assert.match(errOf(r), /资金限额/);
  ok('手工补记:原因为空拒;默认上限 $1,000 拒(说出上限与去哪改)');

  const HM = `0x${hex(32)}`;
  r = await manual(opA.token, mcBody({ txHash: HM }));
  assert.equal(r.status, 200, `补记应通过:${errOf(r)}`);
  assert.equal(dataOf(r).status, 'credited');
  assert.equal(await balanceOf(A, pA), bal + 2_500n);
  bal += 2_500n;
  assert.ok((await flagSources(A, pA)).includes('manual'), '补记成功落 manual_credit 标记(detail.source = manual)');
  const mAudit = (await audits(A, 'deposit.manualCredit')).find((a) => meta(a).txHash === HM);
  assert.ok(mAudit && meta(mAudit).result === 'credited' && meta(mAudit).reason === '扫链漏了', '补记成功审计形状不变(与入账同事务)');
  ok('手工补记:成功 → 入账 $25、落 manual_credit 标记、审计形状不变');

  r = await manual(opA.token, mcBody({ txHash: HM, logIndex: 1 }));
  assert.equal(r.status, 400, '同哈希再补记应被拒');
  assert.match(errOf(r), /已入过账/);
  r = await manual(opB.token, { network: NETWORK, txHash: HM, toAddress: addrB.address, amount: '25', reason: '别的租户补同一个哈希' });
  assert.equal(r.status, 400, '跨租户同一哈希补记应被拒');
  assert.match(errOf(r), /平台上入过账/);
  for (const secret of [A.id, A.slug, pA.id]) assert.ok(!errOf(r).includes(secret), `跨租户补记拒绝透出了对方信息「${secret}」`);
  r = await manual(opA.token, mcBody({ txHash: H1 }));
  assert.equal(r.status, 400, '确认到账已用过的哈希,补记也不能再入(全平台一个哈希只入一次,不分来源)');
  assert.match(errOf(r), /已入过账/);
  assert.equal(await balanceOf(B, pB), 0n, '被拒的跨租户补记没动 B 的钱');
  ok('手工补记:同哈希再补被拒;跨租户同一哈希被拒(不透出对方);确认到账用过的哈希补记也被拒');

  // 2026-09-25 T5 第②段:原「④ 结算导入」(整批原因必填 · 逐行超限/状态/金额拒绝 · 逐行入账)
  // 整段删除 —— 结算导入已改只读核对,不再有任何一条路径会给订单入账。只读核对的行为
  // (五种结果 · 差错单 · ReconMatch · 事务原子性)见 `scripts/e2e-recon-statement.ts`。

  // ══ ⑤ 上限配置:0 = 不限、正数 = 该值(读的是执行那一刻的配置)══════════════════════
  console.log('⑤ 上限配置');
  await setLimit(A, 0);
  const u1 = await mkFiat(A, pA, '2000');
  r = await confirm(opA.token, u1.id, { reason: '上限设 0 = 不限' });
  assert.equal(r.status, 200, `配 0 = 不限,$2,000 应通过:${errOf(r)}`);
  assert.equal((await order(u1.id)).creditedUsdCents, 200_000n);
  await setLimit(A, 50);
  const u2 = await mkFiat(A, pA, '60');
  r = await confirm(opA.token, u2.id, { reason: '超配置上限' });
  assert.equal(r.status, 400);
  assert.match(errOf(r), /不得超过 50\.00 USD/, '配 50 = 该值');
  const u3 = await mkFiat(A, pA, '50');
  r = await confirm(opA.token, u3.id, { reason: '恰好等于上限' });
  assert.equal(r.status, 200, '等于上限放行');
  await setLimit(A, null);
  const u4 = await mkFiat(A, pA, '1500');
  r = await confirm(opA.token, u4.id, { reason: '清掉配置' });
  assert.equal(r.status, 400, '清掉配置 → 回到默认 $1,000');
  assert.match(errOf(r), /不得超过 1000\.00 USD/);
  ok('上限:没配 = $1,000;配 0 = 不限;配 50 = 该值(等于放行、超一分拒);清掉配置回到 $1,000');

  // ══ ⑥ 审批闸开 ═══════════════════════════════════════════════════════════
  console.log('⑥ 审批闸开(批准在本进程直调 approveRequest,与审批页按钮同一个函数)');
  await updateTenantConfig(A.id, (c) => { c.approvals = { enabled: true, required: { 'deposit.manualCredit': 1 } }; });
  await sleep(2600);
  const approve = (requestId: string) => approveRequest({ tenantId: A.id, requestId, operatorId: approver.op.id, operatorLabel: approver.op.email });
  const reqOf = (targetId: string) => prisma.approvalRequest.findFirst({ where: { tenantId: A.id, actionKey: 'deposit.manualCredit', targetId }, orderBy: { createdAt: 'desc' } });

  // 法币确认
  const g1 = await mkFiat(A, pA, '50');
  bal = await balanceOf(A, pA);
  r = await confirm(opA.token, g1.id, { reason: '闸开的确认' });
  assert.equal(r.status, 200);
  assert.equal(dataOf(r).pending, true, '闸开 → 转审批');
  assert.equal((await order(g1.id)).status, 'CREATED', '提交后订单没动');
  assert.equal(await balanceOf(A, pA), bal, '提交后余额不动');
  const gr1 = await reqOf(g1.id);
  assert.ok(gr1 && gr1.status === 'PENDING' && (gr1.payload as Record<string, unknown>).source === 'fiat_confirm', '审批单在,payload 带 source');
  const pend1 = (await audits(A, 'deposit.credit.pending_approval')).find((a) => a.targetId === g1.id);
  assert.ok(pend1 && meta(pend1).approvalId === gr1.id, '转审批留痕带审批单 id');
  const dup = await confirm(opA.token, g1.id, { reason: '重复提交' });
  assert.equal(dup.status, 409);
  assert.match(errOf(dup), /已在审批中/);
  const dec1 = await approve(gr1.id);
  assert.equal(dec1.status, 'APPROVED', `批准后应执行:${dec1.failReason}`);
  assert.equal((await order(g1.id)).status, 'CREDITED');
  assert.equal(await balanceOf(A, pA), bal + 5_000n, '批准后入账');
  bal += 5_000n;
  ok('闸开·法币确认:提交后余额不动、审批单在(payload.source)、重复提交被拒、批准后入账');

  // 批准时按那一刻的上限判(走审批也不豁免)
  const g2 = await mkFiat(A, pA, '600');
  r = await confirm(opA.token, g2.id, { reason: '提交时上限 $1,000 放行' });
  assert.equal(dataOf(r).pending, true);
  await setLimit(A, 100, false); // 本进程直调,缓存已 bump,批准时立刻读到
  const dec2 = await approve((await reqOf(g2.id))!.id);
  assert.equal(dec2.status, 'FAILED');
  assert.match(String(dec2.failReason), /不得超过 100\.00 USD/, '批准执行时按新上限判');
  assert.equal((await order(g2.id)).status, 'CREATED');
  assert.equal(await balanceOf(A, pA), bal, '批准失败没动钱');
  await setLimit(A, null, false);
  ok('闸开:批准时上限读**那一刻**的配置 —— 挂起期间调低到 $100,批准执行被拒、转 FAILED 并说出原因');

  // 加密确认:批准前另一租户先用掉同一哈希
  const g3 = await mkCrypto(A, pA, '7');
  const HG = `0x${hex(32)}`;
  r = await confirm(opA.token, g3.id, { reason: '闸开的加密确认', txHash: HG });
  assert.equal(dataOf(r).pending, true);
  const cB2 = await mkCrypto(B, pB, '3');
  r = await confirm(opB.token, cB2.id, { reason: '别的租户先用掉', txHash: HG });
  assert.equal(r.status, 200, `B 没开闸,应直接入账:${errOf(r)}`);
  const dec3 = await approve((await reqOf(g3.id))!.id);
  assert.equal(dec3.status, 'FAILED', '批准执行时哈希已被别的租户用掉 → 被拒(入账事务锁内的再查)');
  assert.match(String(dec3.failReason), /平台上入过账/);
  assert.ok(!String(dec3.failReason).includes(cB2.id) && !String(dec3.failReason).includes(B.id), '审批结果里也不透出对方租户的信息');
  assert.equal((await order(g3.id)).status, 'CREATED');
  ok('闸开·加密确认:批准前另一租户先用掉同一哈希 → 批准执行时被拒(锁内那次复检),不透出对方信息');

  // 补记:同地址两笔不同转账可同时在途(去重按哈希,不误挡);批准后入账 / 批准前哈希被占则拒
  const HM1 = `0x${hex(32)}`;
  const HM2 = `0x${hex(32)}`;
  const m1 = await manual(opA.token, mcBody({ txHash: HM1 }));
  const m2 = await manual(opA.token, mcBody({ txHash: HM2 }));
  assert.equal(dataOf(m1).pending, true);
  assert.equal(dataOf(m2).pending, true, '同一个收款地址的第二笔不同转账不该被去重挡掉');
  const mr1 = await reqOf(HM1);
  const mr2 = await reqOf(HM2);
  assert.ok(mr1 && mr2 && mr1.id !== mr2.id, '两张审批单各自在途');
  assert.equal(await balanceOf(A, pA), bal, '补记提交后余额不动');
  const mDup = await manual(opA.token, mcBody({ txHash: HM1 }));
  assert.equal(mDup.status, 409, '同一个哈希不能有两张在途');
  await manual(opB.token, { network: NETWORK, txHash: HM2, toAddress: addrB.address, amount: '25', reason: 'B 先补了 HM2' });
  const dm1 = await approve(mr1.id);
  assert.equal(dm1.status, 'APPROVED');
  assert.equal(await balanceOf(A, pA), bal + 2_500n);
  bal += 2_500n;
  const dm2 = await approve(mr2.id);
  assert.equal(dm2.status, 'FAILED', 'HM2 在等批期间被 B 用掉 → 批准执行时被拒');
  assert.match(String(dm2.failReason), /平台上入过账/);
  assert.equal(await balanceOf(A, pA), bal);
  ok('闸开·手工补记:同地址不同转账各自在途、同哈希不能两张;批准后入账;等批期间哈希被别的租户用掉 → 批准执行被拒');

  // 只剩入账事务锁内那一道(预检被蒙住):加密确认、手工补记各一条 —— 拿掉任一处的 guard,对应的这一条就会红
  const HG4 = `0x${hex(32)}`;
  const g4 = await mkCrypto(A, pA, '4');
  assert.equal(dataOf(await confirm(opA.token, g4.id, { reason: '竞态·加密确认', txHash: HG4 })).pending, true);
  const cB3 = await mkCrypto(B, pB, '4');
  assert.equal((await confirm(opB.token, cB3.id, { reason: 'B 在预检与入账之间用掉', txHash: HG4 })).status, 200);
  blindHashPrecheck = true;
  const dec5 = await approve((await reqOf(g4.id))!.id);
  blindHashPrecheck = false;
  assert.equal(dec5.status, 'FAILED', '预检看不见时,入账事务锁内的哈希复检(加密确认)必须独自挡住 —— 拿掉 confirmCryptoDeposit 的 guard 就会入账');
  assert.match(String(dec5.failReason), /平台上入过账/);
  assert.equal((await order(g4.id)).status, 'CREATED', '加密确认:锁内复检拒绝后订单没动');
  assert.equal(await balanceOf(A, pA), bal, '加密确认:锁内复检拒绝后余额没动');

  const HM3 = `0x${hex(32)}`;
  assert.equal(dataOf(await manual(opA.token, mcBody({ txHash: HM3 }))).pending, true);
  assert.equal((await manual(opB.token, { network: NETWORK, txHash: HM3, toAddress: addrB.address, amount: '25', reason: 'B 在预检与入账之间用掉' })).status, 200);
  blindHashPrecheck = true;
  const dec6 = await approve((await reqOf(HM3))!.id);
  blindHashPrecheck = false;
  assert.equal(dec6.status, 'FAILED', '预检看不见时,入账事务锁内的哈希复检(手工补记)必须独自挡住 —— 拿掉 creditCryptoTransfer 的 guard 就会入账');
  assert.match(String(dec6.failReason), /平台上入过账/);
  assert.equal(await balanceOf(A, pA), bal, '手工补记:锁内复检拒绝后余额没动');
  ok('闸开·只剩锁内那一道:预检被蒙住时,加密确认与手工补记各自被入账事务里的哈希复检独自挡住(拿掉任一处 guard 就会入账)');

  // 2026-09-25 T5 第②段:原「闸开·结算导入」(整批一张审批单 · 批准前零批次零入账 ·
  // 批准后逐行复检)整段删除 —— 结算导入已改只读核对,不再进审批闸,也不会入账。
  // 在途的旧 settlement_import 审批单执行时改为一律业务拒绝,断言见 `test/auditSameTx.test.ts`
  // 与服务层 E2E `scripts/e2e-recon-statement.ts` 的⑥段。

  // 旧 payload(无 source)= 手工补记
  // 提交人同样得是**真实存在、仍持 `deposits.review`** 的操作员(T20;与批准人那处同一个原因):
  // 「执行前重核」除了投票人也核提交人,合成 id 会被判「这张申请作废」。这条用例要验的是 payload 的形状,
  // 不是谁提交的 —— 用 opA(真实路由提交时用的也是他)。
  const HL = `0x${hex(32)}`;
  const legacy = await submitApproval({
    tenantId: A.id, actionKey: 'deposit.manualCredit', targetId: addrA.address, operatorId: opA.op.id, operatorLabel: opA.op.email,
    payload: { network: NETWORK, txHash: HL, toAddress: addrA.address, amount: '25', logIndex: 0, reason: '在途的旧单子' },
  });
  const decL = await approve(legacy.id);
  assert.equal(decL.status, 'APPROVED', `旧 payload 的在途单子批准后应仍可执行:${decL.failReason}`);
  assert.equal(await balanceOf(A, pA), bal + 2_500n);
  bal += 2_500n;
  assert.ok((await flagSources(A, pA)).includes('manual'));
  ok('在途单子:旧 payload(无 source)的 deposit.manualCredit 批准后仍按手工补记执行(入账 + 落标记)');

  // ══ ⑦ 向 SGPay 反查(本进程直调入口 + 本地桩)════════════════════════════════════
  console.log('⑦ 向 SGPay 反查(闸开着,证明不进审批)');
  const { server, base } = await startStub();
  try {
    process.env.SGPAY_E2E_ALLOW_LOCAL = '1';
    await updateTenantConfig(A.id, (c) => {
      c.fiatPay = { sgpay: {
        enabled: true, apiBase: base, mid: `e2emid-t11-${stamp}`,
        apiKey: encryptSecret(SGPAY_API_KEY), signKey: encryptSecret(SGPAY_SIGN_KEY),
        rates: { CNY: '7.20' },
        channels: [{ code: 'alipay', name: '支付宝', enabled: true, minCny: '10.00', maxCny: '100000.00' }],
        callbackIps: [],
      } };
    });
    const actor = { tenantId: A.id, operatorId: opA.op.id, actorLabel: opA.op.email };
    const mkSg = (status: 'CREATED' | 'EXPIRED' | 'FAILED' | 'REVERSED' | 'CREDITED', amount = '20000.00') => prisma.depositOrder.create({
      data: { tenantId: A.id, userId: pS.id, method: 'FIAT', channel: 'sgpay', requestedCurrency: 'CNY', requestedAmount: amount, status, metadata: { lockedRate: '7.20' } },
    });
    const pendingBefore = await prisma.approvalRequest.count({ where: { tenantId: A.id, status: 'PENDING' } });
    const balS = await balanceOf(A, pS);

    const sg1 = await mkSg('EXPIRED');
    const got = await requerySgpayDeposit(actor, { orderId: sg1.id });
    assert.equal(got.status, 'CREDITED', '已过期的 SGPay 单可以反查入账');
    const sg1o = await order(sg1.id);
    assert.equal(sg1o.creditedUsdCents, 277_777n, '金额取通道实到金额 × 锁定牌价($2,777.77,超过 $1,000 上限也入 —— 反查不受上限管)');
    assert.equal(await balanceOf(A, pS), balS + 277_777n);
    const sgAudit = await audits(A, 'deposit.sgpayRequery');
    assert.ok(sgAudit.some((a) => a.targetId === sg1.id && meta(a).actual === '20000.00'), '反查成功留审计(与入账同事务)');
    assert.equal((await flags(A, pS)).length, 0, '反查不落 manual_credit 标记(金额来自通道)');
    assert.equal(await prisma.approvalRequest.count({ where: { tenantId: A.id, status: 'PENDING' } }), pendingBefore, '反查不进审批闸(闸开着也直接入账)');
    ok('SGPay 反查:已过期单可反查入账、有审计;金额取通道实到(超 $1,000 也入,不受上限)、不进审批、不落标记');

    const balAfter = await balanceOf(A, pS);
    for (const [word, st, re] of [['已入账', 'CREDITED', /订单已加值/], ['已失败', 'FAILED', /「已失败」/], ['已冲正', 'REVERSED', /「已冲正」/]] as const) {
      const o = await mkSg(st);
      const q0 = stub.queryCount;
      const before = (await audits(A, 'deposit.sgpayRequery.rejected')).length;
      let err: unknown = null;
      try { await requerySgpayDeposit(actor, { orderId: o.id }); } catch (e) { err = e; }
      assert.ok(err instanceof DepositError, `${word}的单子反查应被拒(DepositError 一族)`);
      assert.match((err as Error).message, re);
      assert.equal(stub.queryCount, q0, `${word}:状态闸在前,不该去打通道`);
      assert.equal((await order(o.id)).status, st);
      assert.equal((await audits(A, 'deposit.sgpayRequery.rejected')).length, before + 1, `${word}:没留 .rejected`);
    }
    assert.equal(await balanceOf(A, pS), balAfter, '被拒的反查没动钱');
    ok('SGPay 反查:已入账 / 已失败 / 已冲正的单拒绝(不再返回原成功结果),各留 .rejected,且不去打通道');

    stub.status = 'pending';
    const sg5 = await mkSg('CREATED');
    await assert.rejects(() => requerySgpayDeposit(actor, { orderId: sg5.id }), /SGPay 侧状态为/);
    assert.equal((await order(sg5.id)).status, 'CREATED');
    ok('SGPay 反查:通道侧未付款成功 → 拒(文案沿用),订单没动');
  } finally {
    delete process.env.SGPAY_E2E_ALLOW_LOCAL;
    await new Promise<void>((res) => server.close(() => res()));
  }

  console.log(`\n✅ 人工入账统一入口 HTTP 端到端通过(${passed} 组断言)`);
}

runE2E(main, 'T11 人工入账统一入口 HTTP E2E');
