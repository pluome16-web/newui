// 资金类审计与业务同一事务 · HTTP 层 E2E(betting_test 专用)。
// 战役「风控与审计整改」批 1 · T17(PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.7)。
//
// 服务层那条(`e2e-audit-same-tx.ts`)证明「审计写不进去 → 业务回滚」;**注入点是进程内变量,HTTP 打进去的是另一个进程,
// 注入不到** —— 所以路由层这一半(接线、被拒 / 转审批的留痕、状态码与文案不变)由这条真发 HTTP 验:
//   · 后台确认到账 / 冲正 / SGPay 反查:成功审计经入账函数落库;冲正原因为空 · 已加值 · 非 SGPay 单被拒 → 各记 .rejected;
//   · 转审批(闸开):调额 · 手工补记提交后有 `.pending_approval`(金额 / 原因 / 审批单 id),重复提交被拒也记。
//
// 2026-09-25 T5 第②段(战役「对账优化」):原「结算导入:逐行 settlement.credit + 批次汇总」
// 那一条已删除 —— 结算导入改只读核对,不再逐行入账。只读核对的行为见 `scripts/e2e-recon-statement.ts`。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401)。
//   BASE_URL=http://localhost:3101 npx tsx scripts/e2e-audit-same-tx-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256),全程不涉及密码。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const COOKIE = 'bs_admin_session';
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t17h-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t17h-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T17H ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

const post = (token: string, path: string, body: unknown) =>
  fetch(`${BASE}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` }, body: JSON.stringify(body),
  });
const users = (token: string, body: unknown) => post(token, '/api/admin/users', body);
const deposit = (token: string, id: string, body: unknown) => post(token, `/api/admin/deposits/${id}`, body);

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `e2e-t17h-${stamp}`, name: 'T17 Audit HTTP E2E' } });
  trackTenant(t.id);
  const tenantId = t.id;

  const mkUser = (n: string) => prisma.user.create({
    data: { tenantId, username: `t17h-${n}-${stamp}-${Math.floor(Math.random() * 1e6)}`, passwordHash: 'x'.repeat(60) },
  });
  const rows = (action: string) => prisma.auditLog.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });
  const meta = (r: { metadata: unknown } | undefined) => (r?.metadata ?? {}) as Record<string, unknown>;
  const mkFiat = (userId: string, amount: string) => prisma.depositOrder.create({
    data: { tenantId, userId, method: 'FIAT', channel: 'mock-fiat-bank', requestedCurrency: 'USD', requestedAmount: amount },
  });

  const full = await seedOperator(tenantId, ['users.view', 'users.manage', 'users.adjust', 'deposits.review', 'recon.manage'], 'full');
  const player = await mkUser('p');

  // ── ① 后台确认到账 / 冲正 / 反查 ───────────────────────────────────────────
  console.log('① 后台确认到账 / 冲正 / 反查');
  const o1 = await mkFiat(player.id, '30');
  // T11:确认到账**原因必填**(服务端校验,含纯空白)。
  const c1 = await deposit(full.token, o1.id, { action: 'credit', reason: '银行流水已核对到账' });
  assert.equal(c1.status, 200, '确认到账 → 200');
  assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: o1.id } })).status, 'CREDITED');
  const credA = await rows('deposit.credit');
  assert.equal(credA.length, 1, '成功审计恰好一条(经入账函数在入账事务里写)');
  assert.equal(credA[0].actorLabel, full.op.email);
  assert.equal(credA[0].targetId, o1.id);
  assert.equal(meta(credA[0]).method, 'FIAT');

  const c2 = await deposit(full.token, o1.id, { action: 'credit' });
  assert.equal(c2.status, 400, '已加值再确认 → 400(状态码与文案不变)');
  assert.equal((await c2.json()).error, '订单已加值');
  const credRej = await rows('deposit.credit.rejected');
  assert.equal(credRej.length, 1, '被拒记一条');
  assert.equal(meta(credRej[0]).rejectReason, '订单已加值');
  assert.equal(meta(credRej[0]).orderStatus, 'CREDITED');
  assert.equal((await rows('deposit.credit')).length, 1, '被拒不多写成功审计');
  ok('确认到账:成功一条审计;已加值再点 → 400 + 一条 .rejected(原因原文)');

  const r0 = await deposit(full.token, o1.id, { action: 'reverse' });
  assert.equal(r0.status, 400, '冲正不填原因 → 400');
  assert.match(String((await r0.json()).error), /冲正必须填写原因/);
  const revRej = await rows('deposit.reverse.rejected');
  assert.equal(revRej.length, 1, '冲正原因为空也记一条被拒');
  assert.match(String(meta(revRej[0]).rejectReason), /冲正必须填写原因/);
  assert.equal(revRej[0].targetId, o1.id);
  const r1 = await deposit(full.token, o1.id, { action: 'reverse', reason: '银行拒付' });
  assert.equal(r1.status, 200);
  assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: o1.id } })).status, 'REVERSED');
  const revA = await rows('deposit.reverse');
  assert.equal(revA.length, 1);
  assert.equal(meta(revA[0]).reason, '银行拒付');
  const r2 = await deposit(full.token, o1.id, { action: 'reverse', reason: '银行拒付' });
  assert.equal(r2.status, 200, '已冲正再冲正:幂等短路,返回不变');
  assert.equal((await rows('deposit.reverse')).length, 1, '幂等短路不多写审计');
  ok('冲正:原因为空 → 400 + .rejected;成功一条审计(带原因);重复冲正不多写');

  const o2 = await mkFiat(player.id, '12');
  const q = await deposit(full.token, o2.id, { action: 'sgpayRequery' });
  assert.equal(q.status, 400, '非 SGPay 单反查 → 400');
  assert.equal((await q.json()).error, '只有 SGPay 订单支持反查');
  const qRej = await rows('deposit.sgpayRequery.rejected');
  assert.equal(qRej.length, 1);
  assert.equal(meta(qRej[0]).rejectReason, '只有 SGPay 订单支持反查');
  assert.equal((await prisma.depositOrder.findUniqueOrThrow({ where: { id: o2.id } })).status, 'CREATED', '被拒的反查没动订单');
  ok('SGPay 反查:非 SGPay 单 → 400 + 一条 .rejected,订单没动');

  // 2026-09-25 T5 第②段(战役「对账优化」):原「③ 结算导入:逐行一条审计」整段删除 ——
  // 结算导入已改只读核对,不再逐行入账、不再写 settlement.credit。只读核对的行为
  // (含事务原子性 / 审计 settlement.statement.imported)见 `scripts/e2e-recon-statement.ts`。

  // ── ② 转审批(闸开)+ 手工补记被拒 ─────────────────────────────────────
  console.log('② 转审批与手工补记被拒');
  const balBefore = (await prisma.account.findFirst({ where: { tenantId, userId: player.id, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;
  const mc0 = await post(full.token, '/api/admin/deposits/manual-credit', {
    network: 'ARBITRUM_SEPOLIA', txHash: `0x${crypto.randomBytes(32).toString('hex')}`, toAddress: `0x${crypto.randomBytes(20).toString('hex')}`,
    amount: '5', reason: '   ',
  });
  assert.equal(mc0.status, 400, '补记原因为空 → 400');
  assert.equal((await mc0.json()).error, '请填写补记原因');
  assert.ok((await rows('deposit.manualCredit.rejected')).some((r) => meta(r).rejectReason === '请填写补记原因'), '补记原因为空 → 记一条被拒');

  await updateTenantConfig(tenantId, (cfg) => { cfg.approvals = { enabled: true, required: { 'user.adjust': 1, 'deposit.manualCredit': 1 } }; });
  await sleep(2600); // 服务实例的租户配置缓存 ≤2s 重载
  const opRef = `t17h-${crypto.randomUUID()}`;
  const adj = { action: 'adjust', userId: player.id, currency: 'USD', amount: '15.00', opRef, reason: '客诉补偿' };
  const p1 = await users(full.token, adj);
  assert.equal(p1.status, 200);
  const p1j = await p1.json();
  assert.equal(p1j.data.pending, true, '闸开 → 转审批');
  const pend = await rows('user.adjust.pending_approval');
  assert.equal(pend.length, 1, '转审批留一条 user.adjust.pending_approval');
  assert.equal(meta(pend[0]).amountInput, '15.00');
  assert.equal(meta(pend[0]).reason, '客诉补偿');
  assert.ok(await prisma.approvalRequest.findUnique({ where: { id: String(meta(pend[0]).approvalId) } }), 'approvalId 指向真实的审批单');
  assert.equal(meta(pend[0]).requiredCount, 1);
  const balMid = (await prisma.account.findFirst({ where: { tenantId, userId: player.id, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;
  assert.equal(balMid, balBefore, '转审批时余额不动');
  const p2 = await users(full.token, adj);
  assert.equal(p2.status, 400, '同一笔重复提交 → 400');
  assert.match(String((await p2.json()).error), /已在审批中/);
  assert.ok((await rows('user.adjust.rejected')).some((r) => String(meta(r).rejectReason).includes('已在审批中')), '重复提交被拒 → 记一条');

  // T11:补记在**提交时就过一遍预检**(地址必须是本租户玩家的充值地址),所以转审批的这一笔要用一个真地址;
  // 原来闸开时什么都不校验、等批准后才在执行时失败,运营要等几天才知道自己填错了地址。
  const mcAddr = `0x${crypto.randomBytes(20).toString('hex')}`;
  await prisma.depositAddress.create({
    data: { tenantId, userId: player.id, family: 'EVM', address: mcAddr, derivationIndex: 990_100 + Math.floor(Math.random() * 1000), watchUntil: new Date(Date.now() + 86_400_000) },
  });
  const mcBody = {
    network: 'ARBITRUM_SEPOLIA', txHash: `0x${crypto.randomBytes(32).toString('hex')}`, toAddress: mcAddr,
    amount: '5', reason: '扫链漏了',
  };
  const m1 = await post(full.token, '/api/admin/deposits/manual-credit', mcBody);
  assert.equal(m1.status, 200);
  assert.equal((await m1.json()).data.pending, true, '补记闸开 → 转审批');
  const mPend = await rows('deposit.manualCredit.pending_approval');
  assert.equal(mPend.length, 1);
  assert.equal(meta(mPend[0]).txHash, mcBody.txHash);
  assert.equal(meta(mPend[0]).reason, '扫链漏了');
  assert.ok(meta(mPend[0]).approvalId);
  ok('转审批:调额 / 补记各留 .pending_approval(金额 · 原因 · 审批单 id);重复提交被拒也记;补记原因为空被拒也记');

  console.log(`\n✅ 审计同事务 HTTP 端到端通过(${passed} 组断言)`);
}

runE2E(main, 'T17 审计同事务 HTTP E2E');
