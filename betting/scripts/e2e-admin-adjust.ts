// 后台「调整用户余额」端到端(HTTP 层)。betting_test 专用。
//
// 前置:另起一个指向 betting_test 的实例;运行:
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 npx tsx scripts/e2e-admin-adjust.ts
//
// 为什么单独一个脚本:这条路径**由人直接决定金额**,而它此前完全裸奔 ——
// 双击就是两笔钱、金额没有上限、事后查不到为什么调。单测只能钉纯函数与源码接线,
// 幂等/权限/租户隔离/账本形状这四层只有真发一次 HTTP 才算数
// (本仓的历史教训:跨租户预算那个 P0 就藏在唯一没被 HTTP 覆盖的分支里)。
//
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行
// OperatorSession(token 的 sha256),把 token 当 cookie 用,全程不涉及密码。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { keys } from '../src/lib/rewards';
import { DEFAULT_MAX_ADJUST_PER_TX_CENTS } from '../src/lib/adjustLimits';
import { createVenue } from '../src/lib/venues';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const COOKIE = 'bs_admin_session';
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function seedOperator(tenantId: string | null, perms: string[], tag: string, isSuper = false) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `adj-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: {
      tenantId, email: `adj-${tag}-${stamp}@e2e.local`,
      // 夹具:本脚本从不走密码登录,该字段仅为满足 NOT NULL
      passwordHash: 'x'.repeat(60), name: `E2E ${tag}`, roleId: role.id, isSuper,
    },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) },
  });
  return { op, role, token };
}

const api = (token: string | null, body: unknown) =>
  fetch(`${BASE}/api/admin/users`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { cookie: `${COOKIE}=${token}` } : {}) },
    body: JSON.stringify(body),
  });

const adjust = (token: string | null, extra: Record<string, unknown>) =>
  api(token, { action: 'adjust', currency: 'USD', reason: '客诉补偿', ...extra });

/** 玩家当前 USD 余额(分)。账本是唯一事实源,断言直接读账户缓存余额。 */
async function balanceOf(userId: string): Promise<bigint> {
  const a = await prisma.account.findFirst({ where: { userId, type: 'USER', currency: 'USD' } });
  return a?.balance ?? 0n;
}

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `adj-${stamp}`, name: 'Adjust E2E' } });
  const other = await prisma.tenant.create({ data: { slug: `adj-other-${stamp}`, name: 'Other' } });
  const tenants = [t.id, other.id];
  const opsToClean: string[] = [];

  const mkUser = (tid: string, n: string) =>
    prisma.user.create({ data: { tenantId: tid, username: `${n}-${stamp}-${Math.floor(Math.random() * 1e6)}`, passwordHash: 'x'.repeat(60) } });

  try {
    const full = await seedOperator(t.id, ['users.view', 'users.manage', 'users.adjust'], 'full');
    opsToClean.push(full.op.id, full.role.id);
    const u = await mkUser(t.id, 'u');

    // 逐笔记账:每条断言都拿「应该是多少」去对,而不是拿写死的数字 ——
    // 中间插一步就要改一串常量的话,改错了也只是绿着的。
    let want = 0n;
    const bal = async (msg: string) => assert.equal(await balanceOf(u.id), want, msg);

    // ── ① 鉴权与权限矩阵 ────────────────────────────────────────────────
    assert.equal((await adjust(null, { userId: u.id, amount: '1', opRef: crypto.randomUUID() })).status, 401, '无会话 → 401');
    assert.equal((await adjust('garbage', { userId: u.id, amount: '1', opRef: crypto.randomUUID() })).status, 401, '伪造 token → 401');

    // **发钱与封号是两个权限**:能封号 ≠ 能发钱。这是本轮内控的核心分权。
    const banOnly = await seedOperator(t.id, ['users.view', 'users.manage'], 'banonly');
    opsToClean.push(banOnly.op.id, banOnly.role.id);
    assert.equal((await adjust(banOnly.token, { userId: u.id, amount: '1', opRef: crypto.randomUUID() })).status, 403,
      '持 users.manage 但无 users.adjust → 403');
    // 同一个人封号仍然可以 —— 证明拒绝来自新增的那道闸,而不是把整个路由封死了
    assert.equal((await api(banOnly.token, { action: 'ban', userId: u.id })).status, 200, '同一个人封号仍可用');
    await api(banOnly.token, { action: 'unban', userId: u.id });
    await bal('被 403 的请求一分钱都没动');

    // 平台运营被 tenantOnly 挡在门外(平台不代租户调玩家余额)
    const plat = await seedOperator(null, ['users.view', 'users.manage', 'users.adjust'], 'plat');
    opsToClean.push(plat.op.id, plat.role.id);
    assert.equal((await adjust(plat.token, { userId: u.id, amount: '1', opRef: crypto.randomUUID() })).status, 403, '平台运营 → 403(tenantOnly)');

    // 租户超管自动持有全部权限,不必显式授予 —— 否则这条改动会把所有租户超管挡在外面
    const tsuper = await seedOperator(t.id, [], 'tsuper', true);
    opsToClean.push(tsuper.op.id, tsuper.role.id);
    assert.equal((await adjust(tsuper.token, { userId: u.id, amount: '1', opRef: crypto.randomUUID() })).status, 200, '租户超管无需显式授权');
    want += 100n; // 这一笔是真发,后面的余额都从它起算
    ok('权限:无会话/伪造 401 · 只会封号 403(但仍能封号)· 平台运营 403 · 租户超管放行');

    // ── ② 入参校验:理由必填必须在服务端 ────────────────────────────────
    const noReason = await api(full.token, { action: 'adjust', userId: u.id, currency: 'USD', amount: '10', opRef: crypto.randomUUID() });
    assert.equal(noReason.status, 400, '不传理由 → 400');
    const blankReason = await adjust(full.token, { userId: u.id, amount: '10', opRef: crypto.randomUUID(), reason: '   ' });
    assert.equal(blankReason.status, 400, '**空白字符理由 → 400**(只 trim 前端等于没拦)');
    const noRef = await api(full.token, { action: 'adjust', userId: u.id, currency: 'USD', amount: '10', reason: 'x' });
    assert.equal(noRef.status, 400, '不传 opRef → 400(没有幂等钥匙就不许发钱)');
    assert.equal((await adjust(full.token, { userId: u.id, amount: '0', opRef: crypto.randomUUID() })).status, 400, '金额 0 → 400');
    await bal('四次被拒都没动钱');
    ok('校验:理由(含纯空白)/ opRef / 零金额 全部服务端拒绝');

    // ── ③ 加钱:幂等三连 ────────────────────────────────────────────────
    const refA = crypto.randomUUID();
    const r1 = await (await adjust(full.token, { userId: u.id, amount: '25.50', opRef: refA })).json();
    assert.equal(r1.ok, true);
    want += 2_550n;
    await bal('$25.50 → 加 2550 分');
    const r2 = await (await adjust(full.token, { userId: u.id, amount: '25.50', opRef: refA })).json();
    const r3 = await (await adjust(full.token, { userId: u.id, amount: '25.50', opRef: refA })).json();
    assert.equal(r2.data.duplicated, true, '同一 opRef 重投 → 幂等短路');
    assert.equal(r3.data.duplicated, true);
    await bal('**重投三次余额仍是一笔**(此前:点三下发三笔)');
    // 幂等短路不许再写审计,否则审计笔数比真实发生的多
    assert.equal(await prisma.auditLog.count({ where: { tenantId: t.id, action: 'user.adjust', targetId: u.id } }), 2,
      '审计只记真正动了钱的两次(租户超管那笔 + 本次),短路不留痕');
    ok('加钱:幂等三连只发一笔,重投不写审计');

    // 不同 opRef = 两次独立操作,**不许被幂等吞掉**(同一玩家同一金额是常见场景)
    await (await adjust(full.token, { userId: u.id, amount: '25.50', opRef: crypto.randomUUID() })).json();
    want += 2_550n;
    await bal('换一个 opRef 是新的一笔,金额相同也不许吞');
    ok('加钱:不同 opRef 不被误吞(同额两次操作各自生效)');

    // ── ④ 账本形状不许变 ────────────────────────────────────────────────
    const grant = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: t.id, idempotencyKey: keys.adminAdjust(u.id, refA) } });
    assert.equal(grant.primitive, 'creditCash.grant', '加钱走统一发放原语(有 RewardGrant 留痕)');
    assert.equal(grant.sourceType, 'admin_adjust');
    assert.equal((grant.sourceMeta as Record<string, unknown>).opReason, '客诉补偿', '发放留痕里带着「为什么调」');
    const entries = await prisma.journalEntry.findMany({ where: { tenantId: t.id }, include: { postings: true } });
    assert.ok(entries.length >= 3, '每笔真发都落一条分录');
    for (const e of entries) {
      assert.equal(e.type, 'ADJUSTMENT', '**账本类型仍是 ADJUSTMENT** —— 变了月度可结算 GGR 的口径就漂');
      assert.equal(e.postings.reduce((s, p) => s + p.amount, 0n), 0n, '借贷相抵');
    }
    ok('账本:类型仍是 ADJUSTMENT、每条分录借贷相抵、发放留痕带理由');

    // ── ⑤ 扣钱:同样幂等,方向相反 ──────────────────────────────────────
    const refB = crypto.randomUUID();
    const d1 = await (await adjust(full.token, { userId: u.id, amount: '-10', opRef: refB, reason: '误发追回' })).json();
    assert.equal(d1.ok, true);
    want -= 1_000n;
    await bal('扣 $10');
    // **先断状态码再读 body**:幂等闸若退化成 create+捕获唯一冲突,事务会被 ABORT、
    // 这里拿到的是 500 —— 直接读 .data 只会抛 TypeError,报错完全看不出真实原因。
    const d2res = await adjust(full.token, { userId: u.id, amount: '-10', opRef: refB, reason: '误发追回' });
    assert.equal(d2res.status, 200, '扣钱重投必须干净短路(500 = 幂等闸毒化了事务,见 ADR-21 约束 1)');
    const d2 = await d2res.json();
    assert.equal(d2.data.duplicated, true, '扣钱重投也要短路');
    await bal('**重复扣两次一样是错的,只是方向相反**');
    const debitGrant = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: t.id, idempotencyKey: keys.adminAdjust(u.id, refB) } });
    assert.equal(debitGrant.primitive, 'adminAdjust.debit', '扣钱有独立的幂等锚(不占预算)');
    assert.equal(debitGrant.budgetKind, 'none', '往回收不占「发出去多少」的预算');
    ok('扣钱:幂等短路 + 独立锚 + 不占预算');

    // ── ⑥ 单笔上限:主护栏 ──────────────────────────────────────────────
    const overCents = DEFAULT_MAX_ADJUST_PER_TX_CENTS + 100n;
    const over = await (await adjust(full.token, { userId: u.id, amount: (Number(overCents) / 100).toFixed(2), opRef: crypto.randomUUID() })).json();
    assert.equal(over.ok, false, '超过平台默认 $1,000 → 拒绝');
    assert.match(over.error as string, /单笔调额不得超过/, '拒绝原因说人话,运营看得懂');
    const overNeg = await (await adjust(full.token, { userId: u.id, amount: `-${(Number(overCents) / 100).toFixed(2)}`, opRef: crypto.randomUUID() })).json();
    assert.equal(overNeg.ok, false, '**扣钱方向同样按绝对值拦** —— 多打一个 0 两个方向都是事故');
    await bal('两次超限都没动钱');

    // 租户把上限调小,新的一笔立刻按新值判(缓存必须失效,否则运营以为没保存成功)。
    // **必须走 PUT 接口**:缓存活在服务进程里,直接改库不会让它失效 —— 那样测的就不是这条链路了。
    const putRes = await fetch(`${BASE}/api/admin/tenant`, {
      method: 'PUT', headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${tsuper.token}` },
      body: JSON.stringify({ adjustLimits: { maxPerTxCents: 500 } }),
    });
    assert.equal(putRes.status, 200, '租户配置接口收得下 adjustLimits');
    const nowOver = await (await adjust(full.token, { userId: u.id, amount: '6', opRef: crypto.randomUUID() })).json();
    assert.equal(nowOver.ok, false, '改成 $5 后,$6 立刻被拦(缓存已失效)');
    const nowOk = await (await adjust(full.token, { userId: u.id, amount: '4', opRef: crypto.randomUUID() })).json();
    assert.equal(nowOk.ok, true, '$4 仍放行');
    want += 400n;
    await bal('放行的那笔正常入账');
    ok('上限:超限双向拦截 + 租户改配后立即生效(缓存失效)');

    // ── ⑦ 租户隔离 ──────────────────────────────────────────────────────
    const outsider = await mkUser(other.id, 'out');
    const cross = await adjust(full.token, { userId: outsider.id, amount: '1', opRef: crypto.randomUUID() });
    assert.equal(cross.status, 403, 'A 租户运营调 B 租户玩家 → 403');
    assert.equal(await balanceOf(outsider.id), 0n, '跨租户请求没动到对方的钱');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: other.id } }), 0, '也没在对方租户留下发放行');
    ok('隔离:跨租户调额被拒且零副作用');

    // ── ⑧ 审计能回答「谁、给谁、多少、为什么」 ──────────────────────────
    const audits = await prisma.auditLog.findMany({ where: { tenantId: t.id, action: 'user.adjust' }, orderBy: { createdAt: 'asc' } });
    const withReason = audits.find((a) => (a.metadata as Record<string, unknown>)?.reason === '误发追回');
    assert.ok(withReason, '审计里查得到这次调整的原因');
    assert.equal(withReason.actorLabel, full.op.email, '记录操作人');
    assert.equal(withReason.targetId, u.id, '记录被调整的玩家');
    assert.equal((withReason.metadata as Record<string, unknown>).amount, '-1000', '记录金额(分,带方向)');
    assert.ok((withReason.metadata as Record<string, unknown>).opRef, '记录 opRef,可与发放行对上');
    ok('审计:谁 / 给谁 / 多少 / 为什么 四问全答得上');

    // ── ⑧′ 被拒也留痕(2026-09-19,T17):路由层与服务层的拒绝各写一条 user.adjust.rejected ──────
    // 只看得到成功的调额,就查不出「谁在试超上限的数、谁在没权限的情况下点了调额」。
    // 覆盖的四种(权限不足 · 参数不合法 · 超上限 · 跨租户);平台运营被 adminScope 的 tenantOnly 挡在拿到身份之前,不记(不硬造)。
    const rejected = await prisma.auditLog.findMany({ where: { tenantId: t.id, action: 'user.adjust.rejected' } });
    const reasonOf = (r: { metadata: unknown }) => String((r.metadata as Record<string, unknown>).rejectReason);
    const denied = rejected.filter((r) => r.actorLabel === banOnly.op.email);
    assert.ok(denied.length >= 1 && denied.every((r) => reasonOf(r) === '无权调整用户余额'), '只会封号的运营点调额 → 记一条「无权调整用户余额」');
    assert.ok(rejected.some((r) => reasonOf(r) === '请填写调整原因' && r.actorLabel === full.op.email), '纯空白理由被 zod 拒 → 也记(原因原文)');
    const overRows = rejected.filter((r) => reasonOf(r).includes('单笔调额不得超过'));
    assert.ok(overRows.length >= 3, `超上限的几次(正 / 负 / 改配后)都记了:${overRows.length}`);
    assert.ok(overRows.every((r) => r.targetId === u.id && (r.metadata as Record<string, unknown>).reason), '超限拒绝带上玩家与运营填的理由');
    assert.ok(rejected.some((r) => reasonOf(r).startsWith('无权操作') && r.targetId === outsider.id), '跨租户调额 → 记一条,目标是对方玩家');
    assert.equal(rejected.filter((r) => r.actorLabel === plat.op.email).length, 0, '平台运营在拿到身份之前就被挡,没有硬造的记录');
    ok('被拒留痕:无权限 / 参数不合法 / 超上限 / 跨租户各一条,原因原文都在,平台运营不硬造');

    // ── ⑨ 返水规则:阶梯 + 实时行 → 400;改成日结 → 200(T104,2026-09-10)──────────
    // 这一组挂在这里是因为它是**唯一一条走 HTTP 打 tenant PUT 的 E2E**。返水页保存前会自己拦,
    // 但接口是绕过页面那条路的闸 —— 只有真发一次 HTTP 才算数。判定与页面共用
    // `rebateVenueSpec.realtimeVenuesBlockingTiered`;这里断言的是**接线**:拒绝 → 400 且消息里有场馆名,
    // 而不是 500「服务器错误」(裸 Error 的形态)。
    const venueKey = `e2e-vendor-${stamp}`;
    await createVenue(t.id, { key: venueKey, name: 'E2E 电子 × 假厂商', rule: 'vendor', categoryKey: 'egame', vendorKey: `e2e-${stamp}` });
    const tieredRealtime = {
      rebate: { enabled: true, mode: 'tiered', tiers: { [venueKey]: [{ minCents: 0, bps: 10 }] }, settleMode: { [venueKey]: 'realtime', 'orphan-row': 'realtime' } },
    };
    const blocked = await fetch(`${BASE}/api/admin/tenant`, {
      method: 'PUT', headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${tsuper.token}` },
      body: JSON.stringify(tieredRealtime),
    });
    assert.equal(blocked.status, 400, '阶梯 + 有实时行 → 400(不是 500:业务拒绝要走 DomainError)');
    const blockedJson = await blocked.json();
    assert.equal(blockedJson.ok, false);
    assert.match(String(blockedJson.error), /E2E 电子 × 假厂商/, '拒绝消息里要有场馆**名**');
    assert.doesNotMatch(String(blockedJson.error), /orphan-row/, '孤儿键(页面上没有这一行)不许出现在拦截清单里');
    const afterBlocked = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id }, select: { config: true } });
    assert.equal(((afterBlocked.config as Record<string, unknown>)?.rebate as Record<string, unknown> | undefined)?.mode, undefined,
      '被拒的那笔一个字都不许存进去');
    // 只提交 mode 不提交 settleMode 的调用方:按**合并后**的配置判,旧配置里的实时行照样算数。
    const seeded = await fetch(`${BASE}/api/admin/tenant`, {
      method: 'PUT', headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${tsuper.token}` },
      body: JSON.stringify({ rebate: { enabled: true, mode: 'matrix', settleMode: { [venueKey]: 'realtime' } } }),
    });
    assert.equal(seeded.status, 200, '矩阵 + 实时行是合法配置');
    const modeOnly = await fetch(`${BASE}/api/admin/tenant`, {
      method: 'PUT', headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${tsuper.token}` },
      body: JSON.stringify({ rebate: { mode: 'tiered' } }),
    });
    assert.equal(modeOnly.status, 400, '只提交 mode=tiered、不带 settleMode → 按合并后配置判,旧实时行仍拦');
    const allowed = await fetch(`${BASE}/api/admin/tenant`, {
      method: 'PUT', headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${tsuper.token}` },
      body: JSON.stringify({ rebate: { mode: 'tiered', settleMode: { [venueKey]: 'daily' } } }),
    });
    assert.equal(allowed.status, 200, '改成日结之后阶梯可以保存');
    const afterAllowed = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id }, select: { config: true } });
    assert.equal(((afterAllowed.config as Record<string, unknown>).rebate as Record<string, unknown>).mode, 'tiered', '存进去的是阶梯');
    ok('返水规则:阶梯 + 实时行被拦(400 · 列场馆名 · 不列孤儿键 · 不存)· 只提交 mode 也拦 · 改日结后放行');

    console.log(`\n✅ 后台调整余额 HTTP 端到端通过(${passed} 组断言)\n`);
  } finally {
    if (!process.env.KEEP_FIXTURES) {
      await prisma.auditLog.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.eventDispatch.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.analyticsEvent.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.rewardGrant.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.rewardBudget.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.rebateVenue.deleteMany({ where: { tenantId: { in: tenants } } }); // ⑨ 的场馆行(成员表随它级联)
      await prisma.operatorSession.deleteMany({ where: { operatorId: { in: opsToClean } } });
      await prisma.operator.deleteMany({ where: { id: { in: opsToClean } } });
      await prisma.adminRole.deleteMany({ where: { id: { in: opsToClean } } });
      await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
    } else {
      console.log('   KEEP_FIXTURES=1 → 保留夹具供浏览器验证,记得事后清理');
    }
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
