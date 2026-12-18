// 后台「营销规则」端到端(HTTP 层,阶段 2a A6)。betting_test 专用。
//
// 前置:另起一个指向 betting_test 的服务实例
//   DATABASE_URL=...betting_test PORT=3001 npm run start
// 运行:
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3001 npx tsx scripts/e2e-admin-promo-rules.ts
//
// 服务层测试绕过了 HTTP / zod / adminScope 鉴权 / 审计写入四层,而这一页最要紧的两条
// 恰恰只在这几层成立:**「激活」入口不存在**、**version 不接受手填**。
//
// 会话程序化签发(同 e2e-admin-reward-budgets:按 adminSession.ts 口径插 OperatorSession,
// token 当 cookie 用)。全程不涉及密码。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { prisma } from '../src/lib/prisma';
import { contentHashOf, TRIGGER_EVENTS_2A } from '../src/lib/promoRules';
import { setPromoRuleBudget } from '../src/lib/rewardBudgetAdmin';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3001';
const COOKIE = 'bs_admin_session';
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const created: string[] = [];

async function seedOperator(tenantId: string | null, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `pr-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `pr-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `E2E ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, role, token };
}

const api = (token: string | null, path: string, init: RequestInit = {}) =>
  fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(token ? { cookie: `${COOKIE}=${token}` } : {}), ...(init.headers ?? {}) },
  });

const SPEC = {
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [{ field: 'event.depositIndex', op: 'eq', value: 1 }],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
};

async function mkRule(tenantId: string, name: string) {
  return prisma.promoRule.create({
    data: {
      tenantId, spec: SPEC, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(SPEC),
      source: 'MIGRATION', status: 'DRAFT', priority: 100,
      minEventVersion: 2, displayName: name, visible: false,
    },
  });
}

async function cleanup(tenantId: string) {
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });   // ⑥ 起会配活动预算
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.operatorSession.deleteMany({ where: { operator: { tenantId } } });
  await prisma.operator.deleteMany({ where: { tenantId } });
  await prisma.adminRole.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PORT=3001 npm run start)`);

  const t = await prisma.tenant.create({ data: { slug: `pr-${Date.now()}`, name: 'PromoRules' } });
  created.push(t.id);
  const other = await prisma.tenant.create({ data: { slug: `pr-other-${Date.now()}`, name: 'Other' } });
  created.push(other.id);

  try {
    const admin = await seedOperator(t.id, ['marketing.manage'], 'admin');
    const noPerm = await seedOperator(t.id, ['dashboard.view'], 'noperm');
    const platform = await seedOperator(null, ['marketing.manage'], 'platform');
    const rule = await mkRule(t.id, '首充送(测试)');
    const foreign = await mkRule(other.id, '别家的规则');

    // ── ① 鉴权面 ──────────────────────────────────────────────────────────
    assert.equal((await api(null, '/api/admin/promo-rules')).status, 401, '无会话必须 401');
    assert.ok([401, 403].includes((await api(noPerm.token, '/api/admin/promo-rules')).status), '缺 marketing.manage 必须被拒');
    assert.ok([400, 403].includes((await api(platform.token, '/api/admin/promo-rules')).status), '平台运营不代租户管营销规则(tenantOnly)');
    ok('鉴权:无会话 / 缺权限 / 平台运营三种都进不来');

    // ── ② 列表 + 准入面同源 ───────────────────────────────────────────────
    const listRes = await api(admin.token, '/api/admin/promo-rules');
    assert.equal(listRes.status, 200);
    const list = (await listRes.json()).data;
    assert.equal(list.rules.length, 1, '只看得到本租户的规则');
    assert.equal(list.rules[0].id, rule.id);
    // **与真实枚举同源地断言**,不再写一遍字面量(2026-08-01):
    // 原来这里硬编码 `['deposit.credited']`,扩入 bet.settled 时它变红 —— 变红是对的,
    // 但"再抄一遍新值"下次还会漂。钉成「接口下发的 = 常量本身」,漂移就不可能发生。
    assert.deepEqual(list.admission.events, [...TRIGGER_EVENTS_2A], '准入面由后端下发,前端说明文案与真实枚举同源');
    assert.ok(!list.admission.conditionFields.includes('player.riskBand'), '条件面不含 riskBand(责任博彩红线)');
    ok('列表:租户隔离 + 准入面随接口下发(说明文案不会与枚举漂移)');

    // ── ③ 跨租户:改不到别家的规则 ────────────────────────────────────────
    const cross = await api(admin.token, `/api/admin/promo-rules/${foreign.id}`, { method: 'PUT', body: JSON.stringify({ spec: SPEC }) });
    assert.equal(cross.status, 400, '跨租户必须被拒');
    assert.match((await cross.json()).error, /不存在/);
    assert.equal((await prisma.promoRule.findUniqueOrThrow({ where: { id: foreign.id } })).version, 1, '别家的规则一个字节都没被动');
    ok('租户隔离:改不到别家的规则,且对方数据未被触碰');

    // ── ④ version 由内容驱动,且**请求体里传 version 会被拒** ─────────────
    const withVersion = await api(admin.token, `/api/admin/promo-rules/${rule.id}`, {
      method: 'PUT', body: JSON.stringify({ spec: SPEC, version: 99 }),
    });
    assert.equal(withVersion.status, 400, '手填 version 必须被 strict schema 拒(评审 P1-4)');

    const same = await api(admin.token, `/api/admin/promo-rules/${rule.id}`, { method: 'PUT', body: JSON.stringify({ spec: SPEC }) });
    assert.equal(same.status, 200);
    assert.equal((await same.json()).data.bumped, false, '内容没变 → 不 bump');

    const changed = { ...SPEC, actions: [{ ...SPEC.actions[0], amount: { kind: 'percentOf', of: 'event.usdCents', percent: 60, capCents: '100000' } }] };
    const bump = await api(admin.token, `/api/admin/promo-rules/${rule.id}`, { method: 'PUT', body: JSON.stringify({ spec: changed }) });
    const bumped = (await bump.json()).data;
    assert.equal(bumped.bumped, true, '改了金额 → 必须 bump');
    assert.equal(bumped.rule.version, 2);
    ok('版本:内容驱动自动 bump;请求体里手填 version 被拒');

    // ── ⑤ 非法 spec:结构化报错,不是 500 ─────────────────────────────────
    const badSpec = { ...SPEC, actions: [{ ...SPEC.actions[0], amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50 } }] };
    const bad = await api(admin.token, `/api/admin/promo-rules/${rule.id}`, { method: 'PUT', body: JSON.stringify({ spec: badSpec }) });
    assert.equal(bad.status, 400, '经济不变量①(percentOf 必须带 cap)被拒');
    assert.match((await bad.json()).error, /校验失败/, '要给出可定位的原因,不是 500');
    assert.equal((await prisma.promoRule.findUniqueOrThrow({ where: { id: rule.id } })).version, 2, '被拒的保存不得改动任何字段');
    ok('非法 spec:400 + 结构化原因,且被拒的保存零副作用');

    // ── ⑥ **启用闸:没配活动预算不许生效**(#258;HTTP 层的唯一覆盖点)──────────
    // 历史:本块原本断言「DRAFT → ACTIVE 永远非法,必须先转影子再过四眼审批」——
    // 那是阶段 2a 的真相。影子态与四眼审批已于 2026-07-24 全部删除,草稿现在可以直接启用;
    // 换成拦它的是**资金闸**:rule 档预算 fail-closed(没配 = 一分不发),所以不许带着
    // 空预算上线 —— 否则后台显示「生效中」而玩家一分拿不到,且全链路零报错。
    //
    // **这段旧断言从 2026-07-24 起就一直是红的,而本脚本当时不在回归聚合器里,没有人看见。**
    // 2026-07-25 把脚本并入聚合器时才暴露 —— 与六合彩返水那条同一个成因。
    const trans = (to: string) => api(admin.token, `/api/admin/promo-rules/${rule.id}`, {
      method: 'POST', body: JSON.stringify({ action: 'transition', to }),
    });

    const noBudget = await trans('ACTIVE');
    assert.equal(noBudget.status, 400, '未配活动预算不得启用(fail-closed 资金闸)');
    assert.match((await noBudget.json()).error, /预算/,
      '提示必须指向"去填预算" —— 运营看到含糊的"操作失败"只会重试,不会去配预算');
    assert.equal((await prisma.promoRule.findUniqueOrThrow({ where: { id: rule.id } })).status, 'DRAFT', '被拒后状态未被改动');

    // 已删除的状态不许借 HTTP 复活(zod 层)。
    for (const dead of ['SHADOW', 'CANARY']) {
      assert.equal((await trans(dead)).status, 400, `已删除的 ${dead} 状态必须被拒`);
    }

    // 显式选「不限额」也算配过 —— 判据是**有没有做这个决定**,不是额度大小。
    await setPromoRuleBudget(t.id, rule.id, null);
    const okNow = await trans('ACTIVE');
    assert.equal(okNow.status, 200, '配了预算(含显式不限额)→ 草稿可一步启用,不再需要审批');
    assert.equal((await okNow.json()).data.rule.status, 'ACTIVE');
    ok('启用闸:空预算被拒且提示指向预算 · 已删状态不可复活 · 配好即可一步启用');

    // ── ⑦ 审计 ────────────────────────────────────────────────────────────

    const audits = await prisma.auditLog.findMany({ where: { tenantId: t.id }, orderBy: { createdAt: 'asc' } });
    const actions = audits.map((a) => a.action);
    assert.ok(actions.includes('promo_rule.save'), '保存要写审计');
    assert.ok(actions.includes('promo_rule.transition'), '状态转移要写审计');
    const saveAudit = audits.find((a) => a.action === 'promo_rule.save' && (a.metadata as Record<string, unknown>)?.bumped === true);
    assert.ok(saveAudit, '审计要记下**这次编辑改没改发放语义**(bumped),事后追责不靠回忆');
    ok('放行的转移生效 + 保存/转移双双写审计(含 bumped 与 contentHash)');

    // ── ⑧ 转移面的**非法动作被拒**(HTTP 层;四眼审批已于 2026-07-24 删除)────────
    // 审批端点(submit/approve/reject)连同 `promo.activate` 权限一起删了 —— 现在
    // POST 只认 `{action:'transition'}`。**旧客户端发来的审批请求必须被 zod 拒掉**,
    // 而不是被当成未知字段忽略然后返回 200(那会让运营以为提交成功了)。
    const r2 = await mkRule(t.id, '转移面规则');
    const legacyApprove = await api(admin.token, `/api/admin/promo-rules/${r2.id}`, {
      method: 'POST', body: JSON.stringify({ action: 'approve' }),
    });
    assert.equal(legacyApprove.status, 400, '已删除的审批动作必须 400(不能静默当成功)');
    const badTo = await api(admin.token, `/api/admin/promo-rules/${r2.id}`, {
      method: 'POST', body: JSON.stringify({ action: 'transition', to: 'SHADOW' }),
    });
    assert.equal(badTo.status, 400, '已删除的 SHADOW 状态必须被 zod 拒绝');
    await setPromoRuleBudget(t.id, r2.id, null);   // 同 ⑥:不配预算启不了,这里测的不是那道闸
    const okTo = await api(admin.token, `/api/admin/promo-rules/${r2.id}`, {
      method: 'POST', body: JSON.stringify({ action: 'transition', to: 'ACTIVE' }),
    });
    assert.equal(okTo.status, 200, '草稿 → 生效中:一步到位,不再需要审批');
    const transAudits = await prisma.auditLog.findMany({ where: { tenantId: t.id, action: 'promo_rule.transition' } });
    assert.ok(transAudits.length >= 1, '转移必须留痕');
    ok('转移面:已删的审批动作与 SHADOW 状态都被 400 拒绝 · 草稿可直接启用 · 留痕在');

    // ── **UI 动作表必须与状态机一致**(审查 P1-2 的成因)────────────────────────
    // 后端在 C5 放开了 SHADOW→ACTIVE / ACTIVE↔PAUSED / →ENDED,而 `PromoRulesClient`
    // 的 ACTIONS 表一直停在 2a —— 于是审批通过的规则停在影子、运营找不到激活按钮,
    // 更要命的是 **ACTIVE 出问题时没有暂停按钮**,而 PAUSE 是设计里写明的止血落点。
    // 这一条把两处钉在一起:状态机放开一档、UI 忘了跟,这里就红。
    const { ALLOWED } = await import('../src/lib/promoLifecycle');
    const uiSrc = await readFile(new URL('../src/app/admin/promo-rules/PromoRulesClient.tsx', import.meta.url), 'utf8');
    const actionsBlock = uiSrc.split('const ACTIONS')[1]?.split('};')[0] ?? '';
    assert.ok(actionsBlock.length > 0, '没扫到 ACTIONS 表 —— 断言的目标没了,不是通过');
    const reachable = ALLOWED.filter(([from]) => from !== 'ENDED');
    assert.ok(reachable.length >= 6, `状态机可达转移只扫到 ${reachable.length} 条,低于已知基线`);
    for (const [from, to] of reachable) {
      const seg = actionsBlock.split(`${from}:`)[1]?.split('\n')[0] ?? '';
      assert.ok(seg.includes(`'${to}'`),
        `后端允许 ${from}→${to},但后台 ACTIONS 表里没有对应按钮 —— 运营点不到的能力等于不存在`
        + `(${to === 'PAUSED' ? '尤其 PAUSED:它是事故止血落点' : ''})`);
    }
    ok('**UI 动作表与状态机一致**:后端放开的转移,后台都点得到(含 PAUSE 止血路径)');

    console.log(`\n✅ 后台营销规则 HTTP E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
