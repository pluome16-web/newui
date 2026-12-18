// 后台「营销预算」端到端(HTTP 层)。betting_test 专用。
//
// 前置:另起一个指向 betting_test 的服务实例
//   DATABASE_URL=...betting_test PORT=3001 npm run start
// 运行:
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3001 npx tsx scripts/e2e-admin-reward-budgets.ts
//
// 为什么单独一个脚本:e2e-rewards.ts 测的是**服务层函数**(listRewardBudgets/setRewardBudget),
// 绕过了 HTTP、zod、adminScope 鉴权、审计写入这四层。真实缺陷很容易恰好落在被绕过的那层
// (本仓的历史教训:跨租户预算 P0 就藏在唯一没被覆盖的分支里)。
//
// 会话是**程序化签发**的(与 Playwright 的 storageState 同一手法):按 adminSession.ts 的
// 口径插一行 OperatorSession(token 的 sha256),再把 token 当 cookie 用。全程不涉及密码。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3001';
const COOKIE = 'bs_admin_session';
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function seedOperator(tenantId: string | null, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({
    data: { tenantId, name: `rb-${tag}-${stamp}`, permissions: perms },
  });
  const op = await prisma.operator.create({
    data: {
      tenantId, email: `rb-${tag}-${stamp}@e2e.local`,
      // 测试夹具:本脚本从不走密码登录,该字段仅为满足 NOT NULL(与既有 e2e 造玩家同法)
      passwordHash: 'x'.repeat(60),
      name: `E2E ${tag}`, roleId: role.id, isSuper: false,
    },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) },
  });
  return { op, role, token };
}

const api = (token: string | null, path: string, init: RequestInit = {}) =>
  fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { cookie: `${COOKIE}=${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PORT=3001 npm run start)`);

  const t = await prisma.tenant.create({ data: { slug: `ab-${Date.now()}`, name: 'AdminBudget E2E' } });
  const other = await prisma.tenant.create({ data: { slug: `ab-other-${Date.now()}`, name: 'Other' } });
  const cleanup: string[] = [t.id, other.id];
  const opsToClean: string[] = [];

  try {
    const { op, role, token } = await seedOperator(t.id, ['marketing.manage'], 'tenant');
    opsToClean.push(op.id, role.id);

    // ── 鉴权 ────────────────────────────────────────────────────────────
    assert.equal((await api(null, '/api/admin/reward-budgets')).status, 401, '无会话 → 401');
    assert.equal((await api('garbage-token', '/api/admin/reward-budgets')).status, 401, '伪造 token → 401');
    ok('鉴权:无会话 / 伪造 token 均 401');

    // 平台运营(tenantId=null)必须被 tenantOnly 拒绝 —— 平台不代租户运营营销预算
    const plat = await seedOperator(null, ['marketing.manage'], 'platform');
    opsToClean.push(plat.op.id, plat.role.id);
    assert.equal((await api(plat.token, '/api/admin/reward-budgets')).status, 403, '平台运营 → 403(tenantOnly)');
    ok('隔离:平台运营被 tenantOnly 拒绝');

    // 缺权限的租户运营
    const noPerm = await seedOperator(t.id, ['users.view'], 'noperm');
    opsToClean.push(noPerm.op.id, noPerm.role.id);
    assert.equal((await api(noPerm.token, '/api/admin/reward-budgets')).status, 403, '缺 marketing.manage → 403');
    ok('鉴权:缺 marketing.manage → 403');

    // ── GET 契约 ────────────────────────────────────────────────────────
    const g1 = await (await api(token, '/api/admin/reward-budgets')).json();
    assert.equal(g1.ok, true);
    assert.equal(g1.data.budgets.length, 5, '五个机制全部返回(含未配置的)');
    const keys = g1.data.budgets.map((b: { scopeKey: string }) => b.scopeKey).sort();
    assert.deepEqual(keys, ['mech:admin_adjust', 'mech:checkin', 'mech:referral', 'mech:referral_milestone', 'mech:vip']);
    assert.ok(typeof g1.data.semantics === 'string' && g1.data.semantics.includes('累计毛发放额'), '返回额度语义文案');
    const vip = g1.data.budgets.find((b: { scopeKey: string }) => b.scopeKey === 'mech:vip');
    assert.equal(vip.budgetCents, null, '未配置 = 无限额');
    assert.equal(vip.mode, 'strict');
    assert.equal(vip.blocked24h, 0);
    ok('GET:五机制 + 语义文案 + 未配置=无限额');

    // ── PUT 校验 ────────────────────────────────────────────────────────
    const bad1 = await api(token, '/api/admin/reward-budgets', { method: 'PUT', body: JSON.stringify({ target: 'scope', scopeKey: 'mech:typo', budget: '10' }) });
    assert.equal(bad1.status, 400, '未知机制标识 → 400');
    const bad2 = await api(token, '/api/admin/reward-budgets', { method: 'PUT', body: JSON.stringify({ target: 'scope', scopeKey: 'mech:vip', budget: '1.234' }) });
    assert.equal(bad2.status, 400, '三位小数 → 400');
    const bad3 = await api(token, '/api/admin/reward-budgets', { method: 'PUT', body: JSON.stringify({ target: 'scope', scopeKey: 'mech:vip', budget: '-5' }) });
    assert.equal(bad3.status, 400, '负数 → 400');
    ok('PUT 校验:未知标识 / 非法小数 / 负数 全部 400');

    // ── PUT 正常路径 + 金额精确换算 ──────────────────────────────────────
    const p1 = await (await api(token, '/api/admin/reward-budgets', {
      method: 'PUT', body: JSON.stringify({ target: 'scope', scopeKey: 'mech:vip', budget: '123.45' }),
    })).json();
    assert.equal(p1.ok, true);
    assert.equal(p1.data.budget.budgetCents, '12345', '$123.45 → 12345 分(字符串 BigInt 精确换算,无浮点)');
    const row = await prisma.rewardBudget.findFirstOrThrow({ where: { tenantId: t.id, scopeKey: 'mech:vip' } });
    assert.equal(row.budgetCents, 12_345n, '库里落的是 BigInt 12345');
    assert.equal(row.currency, 'USD');
    ok('PUT:金额精确换算落库(BigInt,无浮点)');

    // **改额度不得清零已发** —— 造一笔已发,再改额度
    await prisma.rewardBudget.update({ where: { id: row.id }, data: { grantedCents: 5_000n } });
    const p2 = await (await api(token, '/api/admin/reward-budgets', {
      method: 'PUT', body: JSON.stringify({ target: 'scope', scopeKey: 'mech:vip', budget: '200' }),
    })).json();
    assert.equal(p2.data.budget.grantedCents, '5000', '**改额度不得清零已发额度**');
    assert.equal(p2.data.budget.remainingCents, '15000', '剩余 = 20000 − 5000');
    assert.equal(p2.data.budget.exhausted, false);
    // 取消上限
    const p3 = await (await api(token, '/api/admin/reward-budgets', {
      method: 'PUT', body: JSON.stringify({ target: 'scope', scopeKey: 'mech:vip', budget: null }),
    })).json();
    assert.equal(p3.data.budget.budgetCents, null, 'null → 取消上限');
    assert.equal(p3.data.budget.grantedCents, '5000', '取消上限同样不动已发额度');
    ok('PUT:改额度 / 取消上限都不动已发额度');

    // ── 审计留痕 ────────────────────────────────────────────────────────
    const audits = await prisma.auditLog.findMany({ where: { tenantId: t.id, action: 'reward_budget.set' }, orderBy: { createdAt: 'asc' } });
    assert.equal(audits.length, 3, '三次成功的 PUT 各留一条审计');
    assert.equal(audits[0].targetType, 'RewardBudget');
    assert.equal(audits[0].targetId, 'mech:vip');
    assert.equal(audits[0].actorLabel, op.email, '记录操作人');
    // 事后追"额度何时被调高、当时已花多少"要靠 metadata 里的 grantedCents 快照
    assert.equal((audits[1].metadata as Record<string, unknown>).grantedCents, '5000');
    assert.equal((audits[2].metadata as Record<string, unknown>).budgetCents, null, '取消上限也记 null');
    // 被 400 拒绝的请求不得留审计
    assert.equal(audits.length, 3, '校验失败的三次不留审计');
    ok('审计:每次成功变更留痕(操作人 + 当时已发额度快照),失败不留');

    // ── 租户隔离:A 租户的操作不得影响 B 租户 ────────────────────────────
    const otherOp = await seedOperator(other.id, ['marketing.manage'], 'other');
    opsToClean.push(otherOp.op.id, otherOp.role.id);
    const gOther = await (await api(otherOp.token, '/api/admin/reward-budgets')).json();
    const otherVip = gOther.data.budgets.find((b: { scopeKey: string }) => b.scopeKey === 'mech:vip');
    assert.equal(otherVip.budgetCents, null, 'B 租户看不到 A 租户配的额度');
    assert.equal(otherVip.grantedCents, '0', 'B 租户已发额度独立');
    assert.equal(await prisma.rewardBudget.count({ where: { tenantId: other.id } }), 0, 'A 的 PUT 没在 B 建行');
    ok('隔离:同名 scopeKey 在两个租户各自独立(tenantId 来自会话,非请求体)');

    // ── 拦截计数从 API 出得来 ────────────────────────────────────────────
    await prisma.analyticsEvent.create({
      data: { tenantId: t.id, type: 'reward.budget.blocked', payload: { budgetKind: 'scope', budgetKey: 'mech:vip', amountCents: '900', currency: 'USD' } },
    });
    const g2 = await (await api(token, '/api/admin/reward-budgets')).json();
    const vip2 = g2.data.budgets.find((b: { scopeKey: string }) => b.scopeKey === 'mech:vip');
    assert.equal(vip2.blocked24h, 1, '24h 拦截数出现在 API 响应里');
    assert.ok(vip2.lastBlockedAt, '带最近一次拦截时间');
    ok('可观测:拦截计数经 API 暴露给配置面');

    // ── 规则预算(2c C1):声明↔配置的 HTTP 面 ────────────────────────────
    // rule 档 fail-closed:未配置 = 停发。API 面要守住两条:
    // ① 只有 spec 声明了 kind:'rule' 的规则才能配(否则是幽灵预算);
    // ② 「未配置」与「显式无限额」是两个状态,GET 必须能区分。
    const RULE_SPEC = {
      trigger: { kind: 'invocation' },
      window: { startsAt: null, endsAt: null },
      conditions: [],
      actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }],
      limits: {},
      budgetRef: { kind: 'rule', mode: 'strict' },
    };
    const ruleSelf = await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec: RULE_SPEC, triggerKind: 'INVOCATION', version: 1,
        contentHash: contentHashOf(RULE_SPEC), source: 'OPERATOR', status: 'DRAFT',
        priority: 100, minEventVersion: 1, displayName: '自有预算规则', visible: false,
      },
    });
    const CAMP_SPEC = { ...RULE_SPEC, budgetRef: { kind: 'campaign', campaignId: 'camp-x', mode: 'strict' } };
    const ruleCamp = await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec: CAMP_SPEC, triggerKind: 'INVOCATION', version: 1,
        contentHash: contentHashOf(CAMP_SPEC), source: 'OPERATOR', status: 'DRAFT',
        priority: 90, minEventVersion: 1, displayName: '活动预算规则', visible: false,
      },
    });

    const g3 = await (await api(token, '/api/admin/reward-budgets')).json();
    assert.equal(g3.data.ruleBudgets.length, 1, '只列声明了 kind:rule 的规则(campaign 档的不出现)');
    const rb = g3.data.ruleBudgets[0];
    assert.equal(rb.ruleId, ruleSelf.id);
    assert.equal(rb.configured, false, '未配置状态必须可见(= 停发,不是无限额)');
    assert.equal(rb.budgetCents, null);
    ok('规则预算 GET:只列 rule 档规则,未配置状态可区分');

    const rbad1 = await api(token, '/api/admin/reward-budgets', { method: 'PUT', body: JSON.stringify({ target: 'rule', ruleId: 'nonexistent', budget: '10' }) });
    assert.equal(rbad1.status, 400, '未知规则 → 400');
    const rbad2 = await api(token, '/api/admin/reward-budgets', { method: 'PUT', body: JSON.stringify({ target: 'rule', ruleId: ruleCamp.id, budget: '10' }) });
    assert.equal(rbad2.status, 400, 'campaign 档规则在此配预算 → 400(幽灵预算:配了也永远不被读)');
    ok('规则预算 PUT 校验:未知规则 / 未声明自有预算 → 400');

    const rp1 = await (await api(token, '/api/admin/reward-budgets', {
      method: 'PUT', body: JSON.stringify({ target: 'rule', ruleId: ruleSelf.id, budget: '50' }),
    })).json();
    assert.equal(rp1.data.ruleBudget.configured, true);
    assert.equal(rp1.data.ruleBudget.budgetCents, '5000', '$50 → 5000 分');
    const ruleRow = await prisma.rewardBudget.findFirstOrThrow({ where: { tenantId: t.id, scopeKey: `promo:${ruleSelf.id}` } });
    assert.equal(ruleRow.budgetCents, 5_000n, '落在 scopeKey=promo:{ruleId} 的行上(单一构造点的产物)');
    const rp2 = await (await api(token, '/api/admin/reward-budgets', {
      method: 'PUT', body: JSON.stringify({ target: 'rule', ruleId: ruleSelf.id, budget: null }),
    })).json();
    assert.equal(rp2.data.ruleBudget.configured, true, '显式无限额 ≠ 未配置:行仍在');
    assert.equal(rp2.data.ruleBudget.budgetCents, null, 'null = 显式无限额(留痕的决定)');
    const ruleAudits = await prisma.auditLog.count({ where: { tenantId: t.id, action: 'reward_budget.set_rule' } });
    assert.equal(ruleAudits, 2, '规则预算变更留独立审计动作');
    ok('规则预算 PUT:落库到 promo:{ruleId} + 显式无限额可区分 + 审计留痕');

    console.log(`\n✅ 后台营销预算 HTTP 端到端通过(${passed} 组断言)\n`);
    console.log(`   浏览器验证用:cookie ${COOKIE}=${token}  租户 ${t.slug}\n`);
    // 供浏览器步骤复用,故**不清理**这个会话;租户/算子由下面 finally 之外的调用方决定
    process.env.KEEP = process.env.KEEP ?? '';
  } finally {
    if (!process.env.KEEP_FIXTURES) {
      await prisma.auditLog.deleteMany({ where: { tenantId: { in: cleanup } } });
      await prisma.eventDispatch.deleteMany({ where: { tenantId: { in: cleanup } } });
      await prisma.analyticsEvent.deleteMany({ where: { tenantId: { in: cleanup } } });
      await prisma.rewardBudget.deleteMany({ where: { tenantId: { in: cleanup } } });
      await prisma.promoRule.deleteMany({ where: { tenantId: { in: cleanup } } });
      await prisma.operatorSession.deleteMany({ where: { operatorId: { in: opsToClean } } });
      await prisma.operator.deleteMany({ where: { id: { in: opsToClean } } });
      await prisma.adminRole.deleteMany({ where: { id: { in: opsToClean } } });
      await prisma.tenant.deleteMany({ where: { id: { in: cleanup } } });
    } else {
      console.log('   KEEP_FIXTURES=1 → 保留夹具供浏览器验证,记得事后清理');
    }
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
