// 拆单检测的配置面 · HTTP 层 E2E(betting_test 专用)。
// 战役「风控与审计整改」批 5 · T52(PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.3 · §4 后台页)。
//
// 行为(第 5 笔转人工 / 案件累加 / 窗口与状态口径)在 `scripts/e2e-split-withdrawal.ts` 里走提现接口本体验过;
// **这条验的是配置面**,而配置面的失败形态是最安静的一种 —— 运营在「风控规则」页改了、页面显示已保存,
// 而服务端把字段静默丢了(`z.object()` 默认剥掉未声明的键),闸仍按默认值在跑,零报错:
//   ① 整组保存 → 200,落库的值与提交的一致,**GET 回读一致**(zod 没吞任何一个键);
//   ② 越界的值被 400 拒(笔数 < 2 / > 1000、窗口 < 1 / > 168、小数、缺键),且拒绝之后配置一个字节没动;
//   ③ 三个叶子的放松方向走了审计:开关关掉 / 笔数调大 / 窗口调短 → `weakened: true` 且路径点名;
//      收紧(笔数调小 / 窗口拉长)→ 不标放松;
//   ④ 读侧夹值与写侧一致:落库的值就是有效值(`resolveRiskRules` 读出来与提交的相同)。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401)。
//   BASE_URL=http://localhost:3161 npx tsx scripts/e2e-split-withdrawal-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256),全程不涉及密码。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { resolveRiskRules } from '../src/lib/riskRulesSpec';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3161';
const COOKIE = 'bs_admin_session';
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

interface AuditChange { path: string; label: string; from: string; to: string; gate: boolean; weakened: boolean }

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `e2e-t52h-${stamp}`, name: 'T52 拆单配置 HTTP E2E' } });
  trackTenant(t.id);
  const tenantId = t.id;

  const role = await prisma.adminRole.create({ data: { tenantId, name: `t52-${stamp}`, permissions: ['settings.manage'] } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t52-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'T52', roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });

  const headers = { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` };
  const putRisk = (splitWithdrawal: unknown) => fetch(`${BASE}/api/admin/tenant`, { method: 'PUT', headers, body: JSON.stringify({ risk: { splitWithdrawal } }) });
  const getConfig = async () => {
    const r = await fetch(`${BASE}/api/admin/tenant`, { headers });
    assert.equal(r.status, 200, `GET /api/admin/tenant → 200(实际 ${r.status})`);
    return (((await r.json()) as { data?: { config?: Record<string, unknown> } }).data?.config ?? {}) as Record<string, unknown>;
  };
  const dbConfig = async () => (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).config as Record<string, unknown>;
  const rawSplit = (cfg: Record<string, unknown>) => (cfg.risk as Record<string, unknown> | undefined)?.splitWithdrawal;
  const count = (action: string) => prisma.auditLog.count({ where: { tenantId, action } });
  const lastAudit = async (action: string, sinceCount: number) => {
    const rows = await prisma.auditLog.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });
    assert.equal(rows.length, sinceCount + 1, `${action} 应新增恰好一条审计,实际 ${rows.length - sinceCount} 条`);
    return (rows[rows.length - 1].metadata ?? {}) as Record<string, unknown>;
  };
  const changesOf = (meta: Record<string, unknown>) => (meta.changes as AuditChange[]) ?? [];

  // ── ① 整组保存 → 回读一致(zod 不吞字段)────────────────────────────────────
  console.log('① 保存与回读');
  let r = await putRisk({ enabled: true, minCount: 3, windowHours: 48 }); // 笔数调小 + 窗口拉长:两个都是收紧
  assert.equal(r.status, 200, `整组保存 → 200(实际 ${r.status} ${await r.clone().text()})`);
  assert.deepEqual(rawSplit(await dbConfig()), { enabled: true, minCount: 3, windowHours: 48 }, '落库的值与提交的不一致 —— zod 把字段吞了');
  assert.deepEqual(rawSplit(await getConfig()), { enabled: true, minCount: 3, windowHours: 48 }, 'GET 回读与提交的不一致(刷新后页面会显示别的数)');
  assert.deepEqual(resolveRiskRules(await dbConfig()).splitWithdrawal, { enabled: true, minCount: 3, windowHours: 48 }, '闸读到的有效值与页面上填的不一致');
  ok('整组 {开 · 3 笔 · 48 小时} 保存:落库 / GET 回读 / 闸读到的有效值三处一致');

  // ── ② 越界 / 形状错的值被 400 拒,配置一个字节没动 ─────────────────────────────
  console.log('② 越界值被拒');
  const before = JSON.stringify(rawSplit(await dbConfig()));
  const bad: Array<[string, unknown]> = [
    ['笔数 1(下限 2)', { enabled: true, minCount: 1, windowHours: 24 }],
    ['笔数 1001(上限 1000)', { enabled: true, minCount: 1001, windowHours: 24 }],
    ['窗口 0(下限 1)', { enabled: true, minCount: 5, windowHours: 0 }],
    ['窗口 169(上限 168)', { enabled: true, minCount: 5, windowHours: 169 }],
    ['笔数小数 3.5', { enabled: true, minCount: 3.5, windowHours: 24 }],
    ['缺 windowHours', { enabled: true, minCount: 5 }],
    ['缺 enabled', { minCount: 5, windowHours: 24 }],
  ];
  for (const [label, body] of bad) {
    const rr = await putRisk(body);
    assert.equal(rr.status, 400, `${label} 该被拒(实际 ${rr.status})`);
    assert.equal(JSON.stringify(rawSplit(await dbConfig())), before, `${label} 被拒之后配置不该动`);
  }
  // 边界值本身合法(与读侧夹值同一组数)
  r = await putRisk({ enabled: true, minCount: 2, windowHours: 168 });
  assert.equal(r.status, 200, `笔数 2 / 窗口 168 是合法边界值(实际 ${r.status} ${await r.clone().text()})`);
  r = await putRisk({ enabled: true, minCount: 1000, windowHours: 1 });
  assert.equal(r.status, 200, `笔数 1000 / 窗口 1 是合法边界值(实际 ${r.status} ${await r.clone().text()})`);
  assert.deepEqual(resolveRiskRules(await dbConfig()).splitWithdrawal, { enabled: true, minCount: 1000, windowHours: 1 }, '边界值被读侧夹值改成了别的数(zod 与夹值不是同一组常量)');
  ok('7 种越界 / 形状错 → 400 且配置未动;四个边界值合法且读侧不改它们');

  // ── ③ 放松方向进了审计 ──────────────────────────────────────────────────────
  console.log('③ 放松方向');
  // 先回到一个已知起点:{开 · 5 笔 · 24 小时}(相对上一步是收紧笔数 / 拉长窗口,不看它的审计)
  r = await putRisk({ enabled: true, minCount: 5, windowHours: 24 });
  assert.equal(r.status, 200);

  const step = async (label: string, body: { enabled: boolean; minCount: number; windowHours: number }, path: string, weakened: boolean) => {
    const n = await count('tenant.limits.update');
    const rr = await putRisk(body);
    assert.equal(rr.status, 200, `${label} → 200(实际 ${rr.status} ${await rr.clone().text()})`);
    const meta = await lastAudit('tenant.limits.update', n);
    const c = changesOf(meta).find((x) => x.path === path);
    assert.ok(c, `${label}:审计的变更清单里没有 ${path}`);
    assert.equal(c.weakened, weakened, `${label}:${path} 的 weakened 应为 ${weakened}`);
    if (weakened) {
      assert.equal(meta.weakened, true, `${label}:审计没标 weakened`);
      assert.ok((meta.weakenedPaths as string[]).includes(path), `${label}:weakenedPaths 没点名 ${path}`);
    } else {
      assert.equal('weakened' in meta, false, `${label}:收紧不该有 weakened 键`);
    }
    assert.equal(c.gate, true, `${label}:${path} 不是资金闸登记项(不进放松判定)`);
    return c;
  };
  const cMin = await step('笔数 5 → 8(调大 = 放松)', { enabled: true, minCount: 8, windowHours: 24 }, 'risk.splitWithdrawal.minCount', true);
  assert.equal(cMin.label, '拆单提现转人工笔数', '审计里的中文名不对');
  await step('笔数 8 → 4(调小 = 收紧)', { enabled: true, minCount: 4, windowHours: 24 }, 'risk.splitWithdrawal.minCount', false);
  const cWin = await step('窗口 24 → 12(调短 = 放松)', { enabled: true, minCount: 4, windowHours: 12 }, 'risk.splitWithdrawal.windowHours', true);
  assert.equal(cWin.label, '拆单提现回看小时数');
  await step('窗口 12 → 72(拉长 = 收紧)', { enabled: true, minCount: 4, windowHours: 72 }, 'risk.splitWithdrawal.windowHours', false);
  const cOff = await step('开关 开 → 关(= 放松)', { enabled: false, minCount: 4, windowHours: 72 }, 'risk.splitWithdrawal.enabled', true);
  assert.equal(cOff.label, '拆单提现转人工开关');
  await step('开关 关 → 开(= 收紧)', { enabled: true, minCount: 4, windowHours: 72 }, 'risk.splitWithdrawal.enabled', false);
  ok('三个叶子两个方向各一次:放松标 weakened + 路径 + 中文名,收紧不标');

  console.log(`\n✅ 拆单配置面 HTTP 端到端通过(${passed} 组断言)`);
}

runE2E(main, 'T52 拆单配置面 HTTP E2E');
