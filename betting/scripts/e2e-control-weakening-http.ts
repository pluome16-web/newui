// 「放松管控」判定 · HTTP 层 E2E(betting_test 专用)。
// 战役「风控与审计整改」批 1 · T13a(PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3)。
//
// 判定本身是纯函数(`test/controlWeakening.test.ts` 喂真实形状跑了每一项两个方向);**这条验的是接线** ——
// 真的把请求打到 `PUT /api/admin/tenant` 与 `PUT /api/admin/approvals/config`,再去审计表里看写下了什么:
//   ① 收紧一个资金闸 → 审计动作是资金闸那一档、没有 `weakened`,变更条目里 `weakened: false`;
//   ② 放松一个资金闸(把单笔调额上限调高)→ 审计 metadata 有 `weakened: true` 与该路径,条目里那一条标 `weakened: true`;
//   ③ 一次保存里收紧、放松、「写成了默认值」混在一起 → `weakenedPaths` 只列真放松的那一项(按有效值比,不按原始值比);
//   ④ 关掉一条风控规则(风控规则现在也是资金闸)→ 动作名走 `tenant.limits.update`、标 `weakened`;
//   ⑤ 无关改动 → 普通 `tenant.update`、没有 `weakened`;
//   ⑥ 审批配置(T13b 之后走**单人防锁死出口**那一档:本租户没有审批人,每一类都凑不齐)——
//      关总开关 / 调低人数 → `approval.config` 审计的 `weakened` 为真并带路径、且直接生效;两次都关 → 为假;
//   ⑦ 保存**仍然直接生效**(T13a 不改任何闸的行为:被判为放松的改动照样落库);
//   ⑧ **总开关关着**时,固定开启的那一类(六合彩封盘后作废)调低人数照样标放松、路径点名、
//      审批页告警条读得到;普通动作在同样条件下不误报;调成 0 仍被拒(T20,关卡验收 G1 的 N-2)。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401)。
//   BASE_URL=http://localhost:3104 npx tsx scripts/e2e-control-weakening-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256),全程不涉及密码。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';
import { APPROVAL_ACTION_KEYS, parseApprovalConfig } from '../src/lib/approvalSpec';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3104';
const COOKIE = 'bs_admin_session';
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

interface AuditChange { path: string; label: string; from: string; to: string; gate: boolean; weakened: boolean }

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `e2e-t13a-${stamp}`, name: 'T13a Control Weakening HTTP E2E' } });
  trackTenant(t.id);
  const tenantId = t.id;

  const role = await prisma.adminRole.create({ data: { tenantId, name: `t13a-${stamp}`, permissions: ['settings.manage'] } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t13a-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'T13a', roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });

  const put = (path: string, body: unknown) => fetch(`${BASE}${path}`, {
    method: 'PUT', headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` }, body: JSON.stringify(body),
  });
  const putTenant = (body: unknown) => put('/api/admin/tenant', body);
  /** 本租户最新一条某动作的审计。每步前先记下已有条数,只看新增的那条,避免读到上一步的。 */
  const lastAudit = async (action: string, sinceCount: number) => {
    const rows = await prisma.auditLog.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });
    assert.equal(rows.length, sinceCount + 1, `${action} 应新增恰好一条审计,实际 ${rows.length - sinceCount} 条`);
    return (rows[rows.length - 1].metadata ?? {}) as Record<string, unknown>;
  };
  const count = (action: string) => prisma.auditLog.count({ where: { tenantId, action } });
  const configOf = async () => (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).config as Record<string, unknown>;

  // ── ① 收紧:单笔调额上限 平台默认 $1,000 → $500 ────────────────────────────
  console.log('① 收紧一个资金闸');
  let n = await count('tenant.limits.update');
  let r = await putTenant({ adjustLimits: { maxPerTxCents: 50_000 } });
  assert.equal(r.status, 200, `收紧保存 → 200(实际 ${r.status} ${await r.clone().text()})`);
  let meta = await lastAudit('tenant.limits.update', n);
  assert.equal('weakened' in meta, false, '收紧不该有 weakened 键');
  assert.equal('weakenedPaths' in meta, false);
  let changes = meta.changes as AuditChange[];
  assert.equal(changes.length, 1);
  assert.equal(changes[0].path, 'adjustLimits.maxPerTxCents');
  assert.equal(changes[0].weakened, false, '收紧的那条条目被标了 weakened');
  assert.equal(changes[0].gate, true);
  ok('$1,000(默认)→ $500:资金闸动作名、无 weakened、条目 weakened=false');

  // ── ② 放松:$500 → $50,000 ──────────────────────────────────────────────────
  console.log('② 放松一个资金闸');
  n = await count('tenant.limits.update');
  r = await putTenant({ adjustLimits: { maxPerTxCents: 5_000_000 } });
  assert.equal(r.status, 200);
  meta = await lastAudit('tenant.limits.update', n);
  assert.equal(meta.weakened, true, '调高调额上限没标 weakened');
  assert.deepEqual(meta.weakenedPaths, ['adjustLimits.maxPerTxCents']);
  changes = meta.changes as AuditChange[];
  assert.equal(changes.find((c) => c.path === 'adjustLimits.maxPerTxCents')?.weakened, true, '条目没标 weakened');
  assert.equal(((await configOf()).adjustLimits as Record<string, unknown>).maxPerTxCents, 5_000_000, '放松的保存没有生效 —— T13a 不改闸的行为,应照旧直接落库');
  ok('$500 → $50,000:审计 weakened=true + 路径;保存照旧直接生效');

  // ── ③ 混合:一次保存里放松 + 收紧 + 「写成默认值」────────────────────────────
  console.log('③ 混合保存');
  n = await count('tenant.limits.update');
  r = await putTenant({
    gameLimits: { maxBetCents: 9_000_000 },                 // 平台默认 $5,000 → $90,000:放松
    adjustLimits: { maxPerTxCents: 1_000 },                 // $50,000 → $10:收紧
    risk: { largeBet: { enabled: true, thresholdUsd: 50 } }, // enabled 未设(默认开)→ 写成 true:有效值没变;阈值 $100 → $50:收紧
  });
  assert.equal(r.status, 200);
  meta = await lastAudit('tenant.limits.update', n);
  assert.deepEqual(meta.weakenedPaths, ['gameLimits.maxBetCents'], '混合保存里只该列真放松的那一项(收紧与「写成默认值」都不算)');
  assert.equal(meta.weakened, true);
  changes = meta.changes as AuditChange[];
  const byPath = new Map(changes.map((c) => [c.path, c]));
  assert.equal(byPath.get('gameLimits.maxBetCents')?.weakened, true);
  assert.equal(byPath.get('adjustLimits.maxPerTxCents')?.weakened, false);
  assert.equal(byPath.get('risk.largeBet.thresholdUsd')?.weakened, false);
  assert.ok(byPath.has('risk.largeBet.enabled'), '「写成默认值」的那个键该照常出现在变更清单里(审计记的是原始变化)');
  assert.equal(byPath.get('risk.largeBet.enabled')?.weakened, false, '未设 → true(默认就是开)按有效值比没有变化,不该标放松');
  assert.equal(changes[0].path, 'gameLimits.maxBetCents', '放松项没排在变更清单最前');
  ok('放松 1 项 + 收紧 2 项 + 写成默认值 1 项:weakenedPaths 只有那 1 项,且排最前');

  // ── ④ 关一条风控规则 ─────────────────────────────────────────────────────────
  console.log('④ 风控规则关掉');
  n = await count('tenant.limits.update');
  r = await putTenant({ risk: { rapidWithdrawal: { enabled: false } } });
  assert.equal(r.status, 200);
  meta = await lastAudit('tenant.limits.update', n);
  assert.deepEqual(meta.weakenedPaths, ['risk.rapidWithdrawal.enabled']);
  changes = meta.changes as AuditChange[];
  assert.equal(changes[0].label, '快进快出提现转人工开关', '风控规则的改动在审计里还是原始路径');
  ok('关掉「快进快出提现转人工」:动作名走资金闸档、标 weakened、条目有中文名');

  // ── ⑤ 无关改动 ───────────────────────────────────────────────────────────────
  console.log('⑤ 无关改动');
  const nPlain = await count('tenant.update');
  r = await putTenant({ brandName: `T13a-${stamp}` });
  assert.equal(r.status, 200);
  meta = await lastAudit('tenant.update', nPlain);
  assert.equal('weakened' in meta, false, '改品牌名不该有 weakened');
  ok('改品牌名:普通 tenant.update、无 weakened');

  // ── ⑥ 审批配置 ───────────────────────────────────────────────────────────────
  // ⚠️ **T13b 之后这一段的场景变了**(2026-09-19):审批配置的放松只可能发生在闸**开**着的时候
  // (`approvalWeakenings` 的两支都要求改后或改前是开的),而闸开着 + 放松 = 转审批。
  // 所以这里改走**单人防锁死出口**那一档(Q8 = A / D-329):本租户只有一个操作员、没有任何审批人,
  // 每一类的所需人数都「再也凑不齐」—— 这时允许单人直接改,并照旧留痕。
  // 断言的意图一个字没改:`approval.config` 审计的 `weakened` 与 `weakenedPaths` 由统一判定给出。
  console.log('⑥ 审批配置的保存(单人防锁死出口)');
  const ALL_ONE = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1]));
  await updateTenantConfig(tenantId, (cfg) => { cfg.approvals = { enabled: true, required: ALL_ONE }; });
  const nAp = await count('approval.config');

  // 所有类都凑不齐 → 单人可以关总开关
  r = await put('/api/admin/approvals/config', { enabled: false, required: ALL_ONE });
  assert.equal(r.status, 200, `关总开关 → 200(实际 ${r.status} ${await r.clone().text()})`);
  meta = await lastAudit('approval.config', nAp);
  assert.equal(meta.weakened, true);
  assert.deepEqual(meta.weakenedPaths, ['approvals.enabled'], '关总开关只报总开关那一条');
  assert.equal(parseApprovalConfig((await configOf()).approvals).enabled, false, '走了单人出口就该直接生效');
  ok('关总开关(所有类都凑不齐,单人出口):weakened=true,路径 approvals.enabled');

  r = await put('/api/admin/approvals/config', { enabled: false, required: {} });
  assert.equal(r.status, 200);
  meta = await lastAudit('approval.config', nAp + 1);
  assert.equal(meta.weakened, false, '关着再存一次「关着」不是放松');
  assert.deepEqual(meta.weakenedPaths, []);
  ok('关着再存一次:weakened=false');

  // 某一类凑不齐 → 单人可以把它调到凑得齐的数(这里凑得齐的上限是 0,即关掉该类)
  await updateTenantConfig(tenantId, (cfg) => {
    cfg.approvals = { enabled: true, required: { ...ALL_ONE, 'user.adjust': 2 } };
  });
  const nAp2 = await count('approval.config');
  r = await put('/api/admin/approvals/config', { enabled: true, required: { ...ALL_ONE, 'user.adjust': 0 } });
  assert.equal(r.status, 200, `调低人数 → 200(实际 ${r.status} ${await r.clone().text()})`);
  meta = await lastAudit('approval.config', nAp2);
  assert.equal(meta.weakened, true, '调低审批人数没标 weakened');
  assert.deepEqual(meta.weakenedPaths, ['approvals.required.user.adjust']);
  assert.equal(parseApprovalConfig((await configOf()).approvals).required['user.adjust'], 0, '走了单人出口就该直接生效');
  ok('审批人数 2 → 0(该类凑不齐,单人出口):approval.config 审计 weakened=true + 路径');

  // ── ⑧ 总开关**关着**时,固定开启的那一类调低人数照样算放松(T20;关卡验收 G1 的 N-2)──────
  // 「六合彩封盘后作废」不读总开关(`requiredFor` 下限 1),所以关着总开关把它从 2 人改成 1 人,
  // **有效管控真的松了**;而改前逐类判定整段包在 `if (next.enabled)` 里 → 判不出来 →
  // 审计 `weakened:false`、审批页那条「近 7 天放松」告警条也看不到,
  // 与一次普通配置保存长得一模一样(PRD §4 第 10 条:闸关时直接生效且**审计标放松**)。
  // 这一段**不走单人出口**:总开关关着时 `control.relax` 本来就不要审批,放松直接生效。
  console.log('⑧ 总开关关着:固定开启的那一类调低人数');
  const AO = 'lottery.void';
  const withAo = (ao: number, adjust: number) => ({ ...ALL_ONE, [AO]: ao, 'user.adjust': adjust });
  await updateTenantConfig(tenantId, (cfg) => { cfg.approvals = { enabled: false, required: withAo(2, 2) }; });

  let nAo = await count('approval.config');
  r = await put('/api/admin/approvals/config', { enabled: false, required: withAo(1, 2) });
  assert.equal(r.status, 200, `总开关关着调低固定开启那一类 → 200(实际 ${r.status} ${await r.clone().text()})`);
  meta = await lastAudit('approval.config', nAo);
  assert.equal(meta.weakened, true, '总开关关着把「六合彩封盘后作废」从 2 人改成 1 人,审计没标放松');
  assert.deepEqual(meta.weakenedPaths, [`approvals.required.${AO}`], '放松路径没点到固定开启的那一类');
  assert.equal(parseApprovalConfig((await configOf()).approvals).required[AO], 1, '总开关关着时这一类的保存应直接生效');
  assert.equal(await prisma.approvalRequest.count({ where: { tenantId, status: 'PENDING' } }), 0, '总开关关着不该转审批');
  ok('总开关关着 + 六合彩封盘后作废 2 → 1:审计 weakened=true 且点名该路径,保存直接生效、不转审批');

  // 审批页那条「近 7 天放松」告警条读得到这一项(读侧与审计同一份口径,不另算)
  const feed = await fetch(`${BASE}/api/admin/approvals/config`, { headers: { cookie: `${COOKIE}=${token}` } });
  assert.equal(feed.status, 200);
  const feedData = ((await feed.json()) as { data?: { weakenings?: { labels?: string[] }[] } }).data ?? {};
  const labels = (feedData.weakenings ?? []).flatMap((w) => w.labels ?? []);
  assert.ok(labels.includes('六合彩封盘后作废所需审批人数'),
    `审批页的「近 7 天放松」告警条里读不到这一项(读到的是:${JSON.stringify(labels)})`);
  ok('审批页读侧:「近 7 天放松」告警条里读得到「六合彩封盘后作废所需审批人数」这一条');

  // 普通动作在总开关关着时调低**不许**误报(它的有效人数本来就是 0)
  nAo = await count('approval.config');
  r = await put('/api/admin/approvals/config', { enabled: false, required: withAo(1, 1) });
  assert.equal(r.status, 200);
  meta = await lastAudit('approval.config', nAo);
  assert.equal(meta.weakened, false, '总开关关着时普通动作调低被误报成放松 —— 那是一条假信号');
  assert.deepEqual(meta.weakenedPaths, []);
  ok('总开关关着 + 普通动作(调整用户余额)2 → 1:weakened=false(不误报)');

  // 下限回归:固定开启的那一类仍然不许调成 0(与总开关无关)
  nAo = await count('approval.config');
  r = await put('/api/admin/approvals/config', { enabled: false, required: withAo(0, 1) });
  assert.equal(r.status, 400, '固定开启的那一类被调成 0 却没被拒');
  assert.match(String(((await r.json()) as { error?: unknown }).error ?? ''), /至少要 1 个人批准/);
  assert.equal(await count('approval.config'), nAo, '被拒的保存不该写 approval.config 审计');
  assert.equal(parseApprovalConfig((await configOf()).approvals).required[AO], 1, '被拒之后配置不该动');
  ok('回归:总开关关着时,固定开启的那一类调成 0 仍被 400 拒(下限 1 由 alwaysOnFloorOk 钉着)');

  console.log(`\n✅ 放松管控判定 HTTP 端到端通过(${passed} 组断言)`);
}

runE2E(main, 'T13a 放松管控判定 HTTP E2E');
