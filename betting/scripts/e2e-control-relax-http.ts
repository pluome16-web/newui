// 「放松管控」审批接线 · HTTP 层 E2E(betting_test 专用)。
// 战役「风控与审计整改」批 1 · T13b(PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3「行为」段)。
//
// 判定与拆分是纯函数(`test/controlRelax.test.ts` 喂真实配置形状跑过);**这条验的是行为** ——
// 真的把请求打到 `PUT /api/admin/tenant` 与 `PUT /api/admin/approvals/config`,再去库里看发生了什么:
//   ① 闸开 · 四类放松(自动放行开关 / 关一条风控规则 / 调高单笔调额上限 / 调低新地址冷静期)
//      → 提交后**旧值仍在**、审批单在;另一名操作员批准后新值才生效;
//   ② 一次保存同时含收紧与放松 → 收紧立即生效、放松转审批;响应的 applied / pendingApproval 各自准确;
//      审计里「收紧那条」与「转审批那条」各在;
//   ③ 一租户一张在途 → 再提含放松的保存被整次拒绝、**一格都没写**,文案说出在等谁批;只收紧的保存照常生效;
//   ④ 批准前被转审批的那条路径被别人改过 → 整单作废并点名;改无关路径 → 不作废;
//   ⑤ 审批配置的放松(关总开关)在**凑得齐**时仍要审批;批准后由执行器写配置,
//      并走**与直接保存同一个**落库副作用函数 —— 用「该类的在途申请被撤销」当可观测证据;
//   ⑥ 只收紧的保存直接生效、不产生审批单;
//   ⑦ 告警条读近 7 天所有放松过的保存,**下一次正常保存不会把它盖掉**。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401):
//   BASE_URL=http://localhost:3106 npx tsx scripts/e2e-control-relax-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256)。
// 改租户配置在本进程写库时,服务实例的租户配置缓存 ≤2s 重载,所以改完睡 2.6 秒。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';
import { APPROVAL_ACTION_KEYS } from '../src/lib/approvalSpec';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3106';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

interface Resp { status: number; body: Record<string, unknown> }
interface PendingView { id: string; requiredCount: number; items: { path: string; label: string; from: string; to: string }[] }

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `e2e-t13b-${stamp}`, name: 'T13b Control Relax HTTP E2E' } });
  trackTenant(t.id); // 建完立刻登记,别等到用完
  const tenantId = t.id;

  const seedOp = async (perms: string[], tag: string) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `t13b-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId, email: `t13b-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T13b ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  };
  // 提交人只有配置保存权限;两名审批人只有审批权限 —— 于是 countApprovers = 2、凑得齐的上限 = 1。
  const saver = await seedOp(['settings.manage', 'users.adjust', 'users.view', 'users.manage'], 'save');
  const approverA = await seedOp(['approvals.review'], 'apprA');
  await seedOp(['approvals.review'], 'apprB');

  const call = async (token: string, path: string, body: unknown, method = 'PUT'): Promise<Resp> => {
    const r = await fetch(`${BASE}${path}`, {
      method, headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` }, body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const getJson = async (token: string, path: string): Promise<Record<string, unknown>> => {
    const r = await fetch(`${BASE}${path}`, { headers: { cookie: `${COOKIE}=${token}` } });
    return ((await r.json()) as { data?: Record<string, unknown> }).data ?? {};
  };
  const putTenant = (body: unknown) => call(saver.token, '/api/admin/tenant', body);
  const putApprovals = (body: unknown) => call(saver.token, '/api/admin/approvals/config', body);
  const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;
  const errOf = (r: Resp) => String(r.body.error ?? '');
  const cfgOf = async () => (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).config as Record<string, unknown>;
  const at = async (...segs: string[]) => {
    let cur: unknown = await cfgOf();
    for (const s of segs) {
      if (cur === null || typeof cur !== 'object') return undefined;
      cur = (cur as Record<string, unknown>)[s];
    }
    return cur;
  };
  const relaxRow = () => prisma.approvalRequest.findFirst({
    where: { tenantId, actionKey: 'control.relax' }, orderBy: { createdAt: 'desc' },
  });
  const approve = (token: string, id: string) => call(token, '/api/admin/approvals', { action: 'approve', id }, 'POST');

  // 起手:闸开着,每类 1 人批(两名审批人 → 凑得齐的上限是 1,所有类都凑得齐)。
  // 同时把几个资金闸设成一个已知的收紧值,后面才有「调高」可做。
  const ALL_ONE = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1]));
  await updateTenantConfig(tenantId, (cfg) => {
    cfg.approvals = { enabled: true, required: ALL_ONE };
    cfg.adjustLimits = { maxPerTxCents: 50_000 };
    cfg.gameLimits = { maxBetCents: 100_000 };
    cfg.withdrawal = { autoApprove: false, addressCooldownHours: 48 };
  });
  await sleep(2600);

  // ══ ① 闸开:四类放松各自转审批,旧值仍在;批准后生效 ═══════════════════════════════
  console.log('① 闸开 · 四类放松转审批');
  const RELAXES: { name: string; body: Record<string, unknown>; check: () => Promise<[unknown, unknown]> }[] = [
    {
      name: '调高单笔调额上限', body: { adjustLimits: { maxPerTxCents: 9_000_000 } },
      check: async () => [await at('adjustLimits', 'maxPerTxCents'), 9_000_000],
    },
    {
      name: '打开提现自动放行', body: { withdrawal: { autoApprove: true } },
      check: async () => [await at('withdrawal', 'autoApprove'), true],
    },
    {
      name: '关掉一条风控规则', body: { risk: { rapidWithdrawal: { enabled: false } } },
      check: async () => [await at('risk', 'rapidWithdrawal', 'enabled'), false],
    },
    {
      name: '调低新地址冷静期', body: { withdrawal: { addressCooldownHours: 1 } },
      check: async () => [await at('withdrawal', 'addressCooldownHours'), 1],
    },
  ];
  for (const c of RELAXES) {
    const [wasValue] = await c.check();
    const r = await putTenant(c.body);
    assert.equal(r.status, 200, `[${c.name}] 保存应 200(实得 ${r.status} ${errOf(r)})`);
    const pending = dataOf(r).pendingApproval as PendingView | null;
    assert.ok(pending, `[${c.name}] 响应里没有 pendingApproval —— 放松项没有转审批`);
    const [nowValue, target] = await c.check();
    assert.deepEqual(nowValue, wasValue, `[${c.name}] 批准之前值就变了(现在 ${String(nowValue)},目标 ${String(target)})`);
    const row = await relaxRow();
    assert.ok(row && row.status === 'PENDING', `[${c.name}] 审批单应存在且待批(实得 ${row ? row.status : '没有审批单'})`);
    assert.equal(row!.targetId, tenantId, `[${c.name}] 审批单的目标不是租户 —— 「一租户一张在途」靠它去重`);
    // 批准:另一名操作员走真实审批接口
    const ap = await approve(approverA.token, pending!.id);
    assert.equal(ap.status, 200, `[${c.name}] 批准应成功(实得 ${ap.status} ${errOf(ap)})`);
    const after = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: pending!.id } });
    assert.equal(after.status, 'APPROVED', `[${c.name}] 批准后应为 APPROVED,实得 ${after.status}${after.failReason ? `(${after.failReason})` : ''}`);
    const [finalValue, want] = await c.check();
    assert.deepEqual(finalValue, want, `[${c.name}] 批准之后值没生效(现在 ${String(finalValue)})`);
    ok(`${c.name}:提交后旧值仍在 + 审批单待批 → 批准后生效`);
  }

  // ══ ② 一次保存同时含收紧与放松 ═══════════════════════════════════════════════════
  console.log('② 收紧与放松混在一次保存里');
  {
    const nLimits = await prisma.auditLog.count({ where: { tenantId, action: 'tenant.limits.update' } });
    const nPending = await prisma.auditLog.count({ where: { tenantId, action: 'tenant.limits.update.pending_approval' } });
    const r = await putTenant({
      gameLimits: { maxBetCents: 1_000 },          // $1,000 → $10:收紧,立即生效
      adjustLimits: { maxPerTxCents: 99_000_000 }, // 再调高:放松,转审批
    });
    assert.equal(r.status, 200, `混合保存应 200(实得 ${r.status} ${errOf(r)})`);
    assert.equal(await at('gameLimits', 'maxBetCents'), 1_000, '收紧的那一项没有立即生效 —— 加固被押到了批准之后');
    assert.equal(await at('adjustLimits', 'maxPerTxCents'), 9_000_000, '放松的那一项在批准前就生效了');
    const d = dataOf(r);
    assert.deepEqual(d.applied, ['gameLimits.maxBetCents'], `响应的 applied 应只列收紧那一项,实得 ${JSON.stringify(d.applied)}`);
    const pv = d.pendingApproval as PendingView;
    assert.equal(pv.items.length, 1);
    assert.equal(pv.items[0].path, 'adjustLimits.maxPerTxCents');
    assert.ok(pv.items[0].label.length > 0 && pv.items[0].from !== pv.items[0].to, '转审批那一项没有给出人话的「从多少改到多少」');
    assert.equal(await prisma.auditLog.count({ where: { tenantId, action: 'tenant.limits.update' } }), nLimits + 1, '收紧那条审计没写');
    assert.equal(
      await prisma.auditLog.count({ where: { tenantId, action: 'tenant.limits.update.pending_approval' } }), nPending + 1,
      '转审批那条留痕没写 —— 事后查不到「谁申请把哪个闸调松了」',
    );
    ok('收紧立即生效 + 放松转审批;applied / pendingApproval 各自准确;两条审计各在');
  }

  // ══ ③ 一租户一张在途 ═════════════════════════════════════════════════════════════
  console.log('③ 一租户一张在途');
  {
    const nRejected = await prisma.auditLog.count({ where: { tenantId, action: 'tenant.limits.update.rejected' } });
    const before = await at('gameLimits', 'maxBetCents');
    const r = await putTenant({
      gameLimits: { maxBetCents: 500 },              // 收紧
      withdrawal: { addressCooldownHours: 0 },       // 放松 → 撞在途单
    });
    assert.equal(r.status, 409, `撞在途单应 409,实得 ${r.status}`);
    assert.match(errOf(r), /已有一张放松管控申请在等/, `拒绝文案没说清在等谁批:${errOf(r)}`);
    assert.match(errOf(r), /t13b-save-/, '拒绝文案没说出在途单是谁提的');
    assert.equal(await at('gameLimits', 'maxBetCents'), before, '被拒的那次保存把收紧部分写进去了 —— 应该一格都不写');
    assert.equal(
      await prisma.auditLog.count({ where: { tenantId, action: 'tenant.limits.update.rejected' } }), nRejected + 1,
      '被拒没有留痕',
    );
    ok('撞在途单:409 + 文案说出在等谁 + 一格都没写 + 留痕');

    // 只含收紧的保存不受影响
    const r2 = await putTenant({ gameLimits: { maxBetCents: 800 } });
    assert.equal(r2.status, 200, `只收紧的保存应照常生效(实得 ${r2.status} ${errOf(r2)})`);
    assert.equal(await at('gameLimits', 'maxBetCents'), 800);
    assert.equal(dataOf(r2).pendingApproval, null, '只收紧的保存不该产生审批单');
    ok('有在途单时,只含收紧的保存照常生效、不产生新单');
  }

  // ══ ④ 批准前内容被改过 → 整单作废并点名;改无关路径不作废 ════════════════════════════
  console.log('④ 逐路径比对');
  {
    // 先把上一张在途单批掉,腾出位置
    const inflight = await relaxRow();
    if (inflight && inflight.status === 'PENDING') await approve(approverA.token, inflight.id);

    // (a) 改无关路径 → 不作废
    const r1 = await putTenant({ adjustLimits: { maxPerTxCents: 120_000_000 } });
    const p1 = dataOf(r1).pendingApproval as PendingView;
    assert.ok(p1, '应转审批');
    await updateTenantConfig(tenantId, (cfg) => { cfg.brandName = `T13b-${stamp}`; }); // 无关路径
    const a1 = await approve(approverA.token, p1.id);
    assert.equal(a1.status, 200);
    assert.equal((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: p1.id } })).status, 'APPROVED',
      '改的是无关路径,不该作废');
    assert.equal(await at('adjustLimits', 'maxPerTxCents'), 120_000_000);
    ok('挂起期间改无关路径 → 照常批准执行');

    // (b) 改被转审批的那条路径 → 整单作废并点名
    const r2 = await putTenant({ adjustLimits: { maxPerTxCents: 130_000_000 } });
    const p2 = dataOf(r2).pendingApproval as PendingView;
    assert.ok(p2, '应转审批');
    await updateTenantConfig(tenantId, (cfg) => {
      cfg.adjustLimits = { ...((cfg.adjustLimits as Record<string, unknown>) ?? {}), maxPerTxCents: 77_777 };
    });
    const a2 = await approve(approverA.token, p2.id);
    assert.equal(a2.status, 200, '批准接口本身应返回 200(执行被业务拦住是正常结局)');
    const row2 = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: p2.id } });
    assert.equal(row2.status, 'FAILED', `内容被改过应整单作废,实得 ${row2.status}`);
    assert.match(String(row2.failReason), /单笔调整余额上限/, `作废文案没点名是哪一项:${row2.failReason}`);
    assert.match(String(row2.failReason), /77777|77,777/, `作废文案没说现在是什么值:${row2.failReason}`);
    assert.equal(await at('adjustLimits', 'maxPerTxCents'), 77_777, '作废了还把改后值写了进去');
    ok('挂起期间改了被转审批的那条路径 → 整单作废、文案点名、值不写');
  }

  // ══ ⑤ 审批配置的放松:凑得齐时仍要审批;批准后走共用副作用(撤销该类在途申请)═══════════
  console.log('⑤ 审批配置的放松');
  {
    // 先造一张 user.adjust 的在途申请,用来观测「批准后副作用真的跑了」
    const u = await prisma.user.create({ data: { tenantId, username: `t13b-u-${stamp}`, passwordHash: 'x'.repeat(60) } });
    await sleep(2600);
    const adj = await call(saver.token, '/api/admin/users', {
      action: 'adjust', userId: u.id, currency: 'USD', amount: '1.00',
      opRef: `t13b-adj-${crypto.randomUUID()}`, reason: 'T13b 观测用',
    }, 'POST');
    assert.equal(adj.status, 200, `调额提交应 200(实得 ${adj.status} ${errOf(adj)})`);
    assert.equal(dataOf(adj).pending, true, '闸开着,调额应转审批 —— 没转的话下面的观测就没有对象了');
    const adjRow = await prisma.approvalRequest.findFirstOrThrow({
      where: { tenantId, actionKey: 'user.adjust' }, orderBy: { createdAt: 'desc' },
    });

    // 把「调整用户余额」那一类调到 0 = 放松。两名审批人 → 凑得齐的上限是 1,现在要 1 人 → **凑得齐** → 仍要审批。
    const r = await putApprovals({ enabled: true, required: { ...ALL_ONE, 'user.adjust': 0 } });
    assert.equal(r.status, 200, `审批配置保存应 200(实得 ${r.status} ${errOf(r)})`);
    const pv = dataOf(r).pendingApproval as PendingView | null;
    assert.ok(pv, '凑得齐时调低人数应转审批,而不是单人直接改');
    assert.deepEqual(dataOf(r).soloExitPaths, [], '凑得齐却走了单人防锁死出口');
    const stillOne = await getJson(saver.token, '/api/admin/approvals/config');
    assert.equal((stillOne.required as Record<string, number>)['user.adjust'], 1, '批准之前人数就改了');

    const ap = await approve(approverA.token, pv!.id);
    assert.equal(ap.status, 200, `批准应成功(实得 ${ap.status} ${errOf(ap)})`);
    const done = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: pv!.id } });
    assert.equal(done.status, 'APPROVED', `批准后应为 APPROVED,实得 ${done.status}${done.failReason ? `(${done.failReason})` : ''}`);
    const after = await getJson(saver.token, '/api/admin/approvals/config');
    assert.equal((after.required as Record<string, number>)['user.adjust'], 0, '批准后人数没生效');
    // **落库后的副作用真的跑了**:那一类从「要审」变成「不要审」,在途申请必须一并撤销 ——
    // 这一步只在共用函数里,执行器另抄一份的话它不会发生(而配置看起来一切正常)。
    const adjAfter = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: adjRow.id } });
    assert.equal(adjAfter.status, 'CANCELLED',
      `经审批生效的审批配置变更没有跑落库副作用 —— 那一类的在途申请仍停在 ${adjAfter.status},反向死锁`);
    ok('凑得齐时关某一类仍要审批;批准后生效,且共用副作用真的跑了(在途申请被撤销)');
  }

  // ══ ⑥ 只收紧的保存直接生效、不产生审批单 ═══════════════════════════════════════════
  console.log('⑥ 只收紧的保存');
  {
    const n = await prisma.approvalRequest.count({ where: { tenantId, actionKey: 'control.relax' } });
    const r = await putTenant({ adjustLimits: { maxPerTxCents: 1_000 } });
    assert.equal(r.status, 200);
    assert.equal(await at('adjustLimits', 'maxPerTxCents'), 1_000, '收紧没有立即生效');
    assert.equal(dataOf(r).pendingApproval, null);
    assert.equal(await prisma.approvalRequest.count({ where: { tenantId, actionKey: 'control.relax' } }), n, '只收紧却产生了审批单');
    ok('只收紧:直接生效、零审批单');
  }

  // ══ ⑦ 告警条:近 7 天全部,且不被下一次正常保存盖掉 ═══════════════════════════════════
  console.log('⑦ 告警条');
  {
    const d1 = await getJson(saver.token, '/api/admin/approvals/config');
    const w1 = (d1.weakenings ?? []) as { labels: string[]; by: string | null; viaApproval: boolean }[];
    assert.ok(w1.length >= 2, `告警条应列出近 7 天多次放松,实得 ${w1.length} 条 —— 只读最近一条就会是 1`);
    assert.ok(w1.some((x) => x.labels.some((l) => l.includes('单笔调整余额上限'))), '告警条没列出「哪几项被放松了」');
    assert.ok(w1.every((x) => x.by), '告警条没说是谁改的');
    assert.ok(w1.some((x) => x.viaApproval), '经审批生效的那几条没有被标出来');

    // 再做一次**正常保存**(收紧),告警条不该被它盖掉
    await putTenant({ gameLimits: { maxBetCents: 700 } });
    const d2 = await getJson(saver.token, '/api/admin/approvals/config');
    const w2 = (d2.weakenings ?? []) as unknown[];
    assert.ok(w2.length >= w1.length, `下一次正常保存把告警条盖掉了(${w1.length} → ${w2.length})`);
    ok(`告警条列出 ${w1.length} 条近 7 天的放松,正常保存不会把它盖掉`);
  }

  console.log(`\n✅ 放松管控审批接线 HTTP 端到端通过(${passed} 组断言)`);
}

runE2E(main, 'T13b 放松管控审批接线 HTTP E2E');
