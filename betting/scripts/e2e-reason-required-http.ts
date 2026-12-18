// 三处「原因必填」· HTTP 层 E2E(betting_test 专用)。
// 战役「风控与审计整改」批 1 · T19(PO 2026-09-19 答 Q9 = A,台账 D-338)。
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────
// 服务层那条(`e2e-audit-same-tx-t19.ts`)证明「原因为空就抛业务错、业务没发生」;
// **路由这一半**要真发 HTTP 才看得见:空 / 纯空白 → **400 + 说得出「必须填原因」的文案**
// + 业务确实没发生 + 一条 `<动作>.rejected` 留痕;给了原因 → 200,审计 metadata 里是原因原文。
// 三处:六合彩整期冲正 · 出款「标记打款失败」· 撤销奖金。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401)。
//   BASE_URL=http://localhost:3105 npx tsx scripts/e2e-reason-required-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256),全程不涉及密码。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3105';
const COOKIE = 'bs_admin_session';
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const rnd = () => Math.floor(Math.random() * 1e6);

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${rnd()}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t19h-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t19h-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T19H ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

const send = (token: string, method: string, path: string, body?: unknown) =>
  fetch(`${BASE}${path}`, {
    method, headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `e2e-t19h-${stamp}`, name: 'T19 Reason HTTP E2E', config: {} } });
  trackTenant(t.id);
  const tenantId = t.id;

  const mkUser = (n: string) => prisma.user.create({
    data: { tenantId, username: `t19h-${n}-${stamp}-${rnd()}`, passwordHash: 'x'.repeat(60) },
  });
  const rows = (action: string) => prisma.auditLog.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });
  const meta = (r: { metadata: unknown } | undefined) => (r?.metadata ?? {}) as Record<string, unknown>;

  const lottery = await seedOperator(tenantId, ['lottery.manage', 'lottery.review', 'lottery.enter'], 'lottery');
  const wd = await seedOperator(tenantId, ['withdrawals.view', 'withdrawals.review'], 'wd');
  const mk = await seedOperator(tenantId, ['marketing.manage'], 'mk');
  const player = await mkUser('p');

  // ── ① 六合彩整期冲正 ────────────────────────────────────────────────────────
  console.log('① 六合彩整期冲正');
  const draw = await prisma.lotteryDraw.create({
    data: {
      tenantId, lotteryCode: 'hk6', issue: `T19H-${stamp}-${rnd()}`, status: 'SETTLED',
      closeAt: new Date(stamp - 86_400_000), drawDate: '2026-09-01',
      drawNumbers: [1, 2, 3, 4, 5, 6], specialNumber: 7,
      betCount: 1, betCents: 1_000n, payoutCents: 0n, settledAt: new Date(stamp - 3_600_000),
    },
  });
  const bet = await prisma.lotteryBet.create({
    data: {
      tenantId, userId: player.id, drawId: draw.id, play: 'tema', option: '8', oddsMilli: 40_000,
      amountCents: 1_000n, payoutCents: 0n, status: 'LOST', settledAt: new Date(stamp - 3_600_000),
    },
  });
  const drawPost = (body: unknown) => send(lottery.token, 'POST', `/api/admin/lottery/draws/${draw.id}`, body);

  for (const [label, body] of [['不传原因', { action: 'reverse' }], ['纯空白原因', { action: 'reverse', reason: '   ' }]] as const) {
    const res = await drawPost(body);
    assert.equal(res.status, 400, `整期冲正 ${label} → 400`);
    assert.match(String((await res.json()).error), /整期冲正必须填写原因/, `整期冲正 ${label} 的文案要说得出「必须填原因」`);
  }
  assert.equal((await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: draw.id } })).status, 'SETTLED', '被拒的冲正没动期次');
  assert.equal((await prisma.lotteryBet.findUniqueOrThrow({ where: { id: bet.id } })).status, 'LOST', '被拒的冲正没动注单');
  const revRej = await rows('lottery.reverse.rejected');
  assert.equal(revRej.length, 2, '两次拒空各记一条被拒');
  assert.match(String(meta(revRej[0]).rejectReason), /必须填写原因/);
  assert.equal(revRej[0].actorLabel, lottery.op.email, '被拒留痕要记得住是谁点的');
  assert.equal((await rows('lottery.reverse')).length, 0, '被拒不写成功审计');
  ok('整期冲正:空 / 纯空白 → 400 + 文案 + 两条 .rejected,期次与注单一个字没动');

  const revOk = await drawPost({ action: 'reverse', reason: '录错特码,重新结算' });
  assert.equal(revOk.status, 200, '给了原因 → 200');
  assert.equal((await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: draw.id } })).status, 'REVERSED');
  const revA = await rows('lottery.reverse');
  assert.equal(revA.length, 1, '成功审计恰好一条(在冲正事务里写的)');
  assert.equal(meta(revA[0]).reason, '录错特码,重新结算', '审计里是原因原文');
  assert.equal(revA[0].actorLabel, lottery.op.email);
  assert.equal(revA[0].targetId, draw.id);
  ok('整期冲正:给了原因 → 200,审计一条且带原因原文');

  // ── ② 出款「标记打款失败」────────────────────────────────────────────────────
  console.log('② 标记打款失败');
  const wtx = await prisma.transaction.create({
    data: {
      tenantId, userId: player.id, type: 'WITHDRAWAL', status: 'PROCESSING', payoutStatus: 'QUEUED',
      amount: 3_000n, currency: 'USD', metadata: {},
    },
  });
  const wdPost = (body: unknown) => send(wd.token, 'POST', '/api/admin/withdrawals', body);
  for (const [label, body] of [
    ['不传原因', { action: 'payout-fail', id: wtx.id }],
    ['纯空白原因', { action: 'payout-fail', id: wtx.id, reason: ' \t ' }],
  ] as const) {
    const res = await wdPost(body);
    assert.equal(res.status, 400, `标记打款失败 ${label} → 400`);
    assert.match(String((await res.json()).error), /请填写标记打款失败的原因/, `标记打款失败 ${label} 的文案要说得出「必须填原因」`);
  }
  assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: wtx.id } })).payoutStatus, 'QUEUED', '被拒的退回没动提现单');
  const failRej = await rows('payout.fail.rejected');
  assert.equal(failRej.length, 2, '两次拒空各记一条被拒');
  assert.equal(failRej[0].actorLabel, wd.op.email);
  ok('标记打款失败:空 / 纯空白 → 400 + 文案 + 两条 .rejected,提现单仍在打款队列里');

  const failOk = await wdPost({ action: 'payout-fail', id: wtx.id, reason: '金库 gas 不足,今日无法打款' });
  assert.equal(failOk.status, 200, '给了原因 → 200');
  const wtx2 = await prisma.transaction.findUniqueOrThrow({ where: { id: wtx.id } });
  assert.equal(wtx2.payoutStatus, 'FAILED');
  assert.equal(wtx2.payoutError, '金库 gas 不足,今日无法打款', '原因原文进了单据(运营在列表里看得到)');
  const failA = await rows('payout.fail');
  assert.equal(failA.length, 1);
  assert.equal(meta(failA[0]).reason, '金库 gas 不足,今日无法打款');
  ok('标记打款失败:给了原因 → 200,单据与审计都带原因原文');

  // ── ③ 撤销奖金 ──────────────────────────────────────────────────────────────
  console.log('③ 撤销奖金');
  const grant = await prisma.$transaction(async (tx) => {
    const bonusAcc = await getOrCreateAccount(tx, { tenantId, type: 'BONUS', currency: 'USD', userId: player.id });
    const extAcc = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    const gid = crypto.randomUUID();
    const entry = await postJournal(tx, {
      tenantId, type: 'ADJUSTMENT', idempotencyKey: `bonus:grant:${gid}`,
      metadata: { reason: 'bonus_grant', sourceType: 'e2e' },
      postings: [{ account: extAcc, amount: -5_000n }, { account: bonusAcc, amount: 5_000n }],
    });
    return tx.bonusGrant.create({
      data: {
        id: gid, tenantId, userId: player.id, currency: 'USD', amountCents: 5_000n,
        wageringRequiredCents: 15_000n, sourceType: 'e2e', grantJournalId: entry.id,
        expiresAt: new Date(stamp + 7 * 86_400_000),
      },
    });
  });
  const cancel = (body?: unknown) => send(mk.token, 'DELETE', `/api/admin/bonus-grants/${grant.id}`, body);
  for (const [label, body] of [['不传 body', undefined], ['纯空白原因', { reason: '  ' }]] as const) {
    const res = await cancel(body);
    assert.equal(res.status, 400, `撤销奖金 ${label} → 400`);
    assert.match(String((await res.json()).error), /请填写撤销奖金的原因/, `撤销奖金 ${label} 的文案要说得出「必须填原因」`);
  }
  assert.equal((await prisma.bonusGrant.findUniqueOrThrow({ where: { id: grant.id } })).status, 'ACTIVE', '被拒的撤销没动奖金');
  const cancelRej = await rows('bonus.cancel.rejected');
  assert.equal(cancelRej.length, 2, '两次拒空各记一条被拒');
  assert.equal(cancelRej[0].actorLabel, mk.op.email);
  ok('撤销奖金:空 body / 纯空白 → 400 + 文案 + 两条 .rejected,奖金仍生效');

  const cancelOk = await cancel({ reason: '风控复核:同一人多开小号' });
  assert.equal(cancelOk.status, 200, '给了原因 → 200');
  assert.equal((await prisma.bonusGrant.findUniqueOrThrow({ where: { id: grant.id } })).status, 'CANCELLED');
  const cancelA = await rows('bonus.cancel');
  assert.equal(cancelA.length, 1, '成功审计恰好一条(在没收事务里写的)');
  assert.equal(meta(cancelA[0]).reason, '风控复核:同一人多开小号');
  assert.equal(cancelA[0].actorLabel, mk.op.email);
  ok('撤销奖金:给了原因 → 200,审计一条且带原因原文');

  // 已结算的再撤一次:业务拒绝要是 400(裸 Error 会变成 500 + 一句与事实无关的话)。
  const again = await cancel({ reason: '再撤一次' });
  assert.equal(again.status, 400, '已结算的奖金再撤 → 400,不是 500');
  assert.match(String((await again.json()).error), /已结算/, '运营要看得到真实原因');
  assert.equal((await rows('bonus.cancel.rejected')).length, 3, '状态不对这一类拒绝也留痕');
  assert.equal((await rows('bonus.cancel')).length, 1, '被拒不多写成功审计');
  ok('撤销奖金:已结算再撤 → 400 + 真实原因 + 一条 .rejected');

  console.log(`\n全部通过(${passed} 组)`);
}

runE2E(main, 'T19 原因必填 HTTP E2E');
