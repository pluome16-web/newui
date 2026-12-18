// 风控接口「租户专属」+ 平台「风控健康度」的**真实路由**验证(betting_test 专用)。
// 2026-09-21,战役「风控与审计整改」T43(决定 8:平台看不看租户风控 → 只看健康度)。
//
// ── 为什么非要有这条 ────────────────────────────────────────────────────────
// `test/riskApiTenantOnly.test.ts` 钉的是源码里每个风控 handler 都写了 `tenantOnly: true`,
// `test/riskHealthSpec.test.ts` 钉的是口径与接线 —— 这两样加起来**证明不了**:平台账号真的调不动
// 风控接口(读不到、处置不了、封不了号)、租户账号行为不变、健康度块读到的数是真的
// (未结 / 高危 / 超时各自只数该数的)。这些只有**造两个租户 + 平台与租户各一个操作员、走路由本体**才看得见。
//
// ── 每一组都要「显出差异」(纪律 ②⁶)──────────────────────────────────────────
// · 平台操作员拒绝:租户 A、B 都有未结案件 —— `tenantFilter` 对平台放开时会读到 / 处置到别家案件,
//   所以「被拒 + 案件仍是原状」才证明闸在;
// · 顶栏读口对平台恒 0:库里明明有未结案件,平台仍得 0(放开的话会是全租户合计);
// · 超时边界:B 租户放一条「等了 23 小时 59 分」的高危案件 —— 数成超时就是把 `>` 写成了 `>=` 之类的错;
// · 已处理的不算:A 租户放一条已处理的高危案件。
//
// 期望值全部写成字面,不拿被验对象自己算。
//
// 运行:DATABASE_URL=...betting_test PLATFORM_ADMIN_HOST= npx tsx scripts/e2e-risk-tenant-only.ts

import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { requestAsyncStorage } from 'next/dist/client/components/request-async-storage.external';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import type { RiskSeverity, RiskFlagStatus } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { riskHealthOverview } from '../src/lib/riskHealth';
import { GET as riskGET, POST as riskPOST } from '../src/app/api/admin/risk/route';
import { POST as scanPOST } from '../src/app/api/admin/risk/scan/route';
import { GET as openCountGET } from '../src/app/api/admin/risk/open-count/route';
import { GET as servicesGET } from '../src/app/api/admin/services/route';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant, onCleanup } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(label: string, cond: boolean, extra = ''): void {
  if (!cond) { failed++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

const HOUR = 3_600_000;
const MIN = 60_000;
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

// ── 在合成的请求上下文里调**真实路由**(手法与 e2e-withdrawal-address-block 同源,原因见那里)──────
let scopeAls: AsyncLocalStorage<unknown> | null = null;
async function inRequestScope<T>(cookie: string, f: () => Promise<T>): Promise<T> {
  const store = requestAsyncStorage as unknown as { run: <R>(s: unknown, g: () => R) => R; getStore: () => unknown };
  if (!scopeAls) {
    scopeAls = new AsyncLocalStorage<unknown>();
    const als = scopeAls;
    store.run = (s, g) => als.run(s, g);
    store.getStore = () => als.getStore();
  }
  const headers = new Headers({ cookie });
  return store.run({ headers, cookies: new RequestCookies(headers) }, f);
}

interface Res { http: number; ok: boolean; error: string | null; data: Record<string, unknown> | null }
async function call(token: string, run: () => Promise<Response>): Promise<Res> {
  const res = await inRequestScope(`bs_admin_session=${token}`, run);
  const body = await res.json() as { ok: boolean; error?: string; data?: Record<string, unknown> };
  return { http: res.status, ok: body.ok, error: body.ok ? null : (body.error ?? '?'), data: body.data ?? null };
}
const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const riskList = (token: string, status = 'OPEN') => call(token, () => riskGET(new Request(`http://localhost/api/admin/risk?status=${status}`)));
const riskAct = (token: string, body: Record<string, unknown>) => call(token, () => riskPOST(new Request('http://localhost/api/admin/risk', json(body))));
const riskScan = (token: string) => call(token, () => scanPOST());
const openCount = (token: string) => call(token, () => openCountGET());
const services = (token: string) => call(token, () => servicesGET());

let opSeq = 0;
async function mkOperator(tenantId: string | null, perms: string[]): Promise<{ id: string; token: string }> {
  const n = ++opSeq;
  const role = tenantId
    ? await prisma.adminRole.create({ data: { tenantId, name: `t43-${stamp}-${n}`, permissions: perms } })
    : null;
  const op = await prisma.operator.create({
    data: {
      tenantId, email: `t43-${stamp}-${n}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T43 ${n}`,
      roleId: role?.id ?? null, isSuper: tenantId === null,
      // 平台超管必须开着两步验证,否则页面层会被强制两步验证拦成红屏(T36);接口不查,但夹具与真实账号保持一致。
      twoFactorEnabled: true,
    },
  });
  const token = crypto.randomBytes(24).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + HOUR) },
  });
  if (!tenantId) {
    // 平台操作员不属于任何租户,租户清理够不着它 —— 自己删(会话先于操作员)。
    onCleanup(`平台操作员 ${op.email}`, async () => {
      await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
      await prisma.operator.deleteMany({ where: { id: op.id } });
    });
  }
  return { id: op.id, token };
}

async function main(): Promise<void> {
  // 域名分离(`adminHost.operatorMatchesContext`)在「平台后台域名」已配置时会把进程内直调的会话判成未知主机而 401;
  // 本机 `.env` 配着它,Prisma 客户端实例化时会读进 `process.env`,所以要显式清空(只影响本进程)。
  process.env.PLATFORM_ADMIN_HOST = '';

  const mkTenant = async (tag: string) => {
    const t = await prisma.tenant.create({ data: { slug: `t43-${tag}-${stamp}`, name: `T43 风控隔离-${tag}` } });
    trackTenant(t.id);
    return t;
  };
  const tA = await mkTenant('a');
  const tB = await mkTenant('b');
  const RISK_PERMS = ['risk.view', 'risk.resolve', 'users.manage', 'notifications.manage', 'dashboard.view'];
  const opA = await mkOperator(tA.id, RISK_PERMS);
  const opB = await mkOperator(tB.id, RISK_PERMS);
  const opPlatform = await mkOperator(null, []);

  const mkUser = (tenantId: string, tag: string) => prisma.user.create({
    data: { tenantId, username: `t43-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) },
  });
  const uA = await mkUser(tA.id, 'a');
  const uB = await mkUser(tB.id, 'b');
  const mkFlag = (tenantId: string, userId: string, severity: RiskSeverity, status: RiskFlagStatus, ageMs: number) => prisma.riskFlag.create({
    data: {
      tenantId, userId, type: 'large_bet', severity, status, createdAt: new Date(Date.now() - ageMs),
      resolution: status === 'RESOLVED' ? 'T43 夹具:已处理' : null,
    },
  });
  // 租户 A:未结 2(高危 1 · 已等 25 小时 → 超时;低危 1 · 刚建)+ 已处理高危 1(故意的干扰项)
  const flagA1 = await mkFlag(tA.id, uA.id, 'HIGH', 'OPEN', 25 * HOUR);
  await mkFlag(tA.id, uA.id, 'LOW', 'OPEN', 0);
  await mkFlag(tA.id, uA.id, 'HIGH', 'RESOLVED', 30 * HOUR);
  // 租户 B:未结 3(中危 2 · 刚建;高危 1 · 等了 23 小时 59 分 → 还不算超时)
  const flagB1 = await mkFlag(tB.id, uB.id, 'MEDIUM', 'OPEN', 0);
  await mkFlag(tB.id, uB.id, 'MEDIUM', 'OPEN', 0);
  await mkFlag(tB.id, uB.id, 'HIGH', 'OPEN', 24 * HOUR - MIN);

  // ── ① 平台账号:每个风控接口都被拒,且案件与玩家原样不动 ───────────────────────────────
  {
    const list = await riskList(opPlatform.token);
    check('①平台账号读风控告警列表 → 403「无权限」(不是 500,也不是全租户视图)',
      !list.ok && list.http === 403 && list.error === '无权限', `HTTP ${list.http} ${list.error ?? ''}`);
    const listAll = await riskList(opPlatform.token, 'ALL');
    check('①平台账号按「全部」读也一样被拒', !listAll.ok && listAll.http === 403, `HTTP ${listAll.http}`);

    const resolve = await riskAct(opPlatform.token, { id: flagA1.id, action: 'resolve', resolution: '平台想处置' });
    check('①平台账号处置别家租户的案件(resolve)→ 403', !resolve.ok && resolve.http === 403, `HTTP ${resolve.http} ${resolve.error ?? ''}`);
    check('①被拒之后案件仍是「待处理」(没被处置)', (await prisma.riskFlag.findUnique({ where: { id: flagA1.id } }))?.status === 'OPEN');

    const ban = await riskAct(opPlatform.token, { id: flagA1.id, action: 'ban' });
    check('①平台账号经风控接口封租户玩家(ban)→ 403', !ban.ok && ban.http === 403, `HTTP ${ban.http} ${ban.error ?? ''}`);
    check('①被拒之后玩家仍是正常状态(没被封)', (await prisma.user.findUnique({ where: { id: uA.id } }))?.status === 'ACTIVE');

    const notify = await riskAct(opPlatform.token, { id: flagB1.id, action: 'notify', message: '平台想提醒' });
    check('①平台账号经风控接口给租户玩家发提醒(notify)→ 403', !notify.ok && notify.http === 403, `HTTP ${notify.http} ${notify.error ?? ''}`);

    const scan = await riskScan(opPlatform.token);
    check('①平台账号触发多账号扫描 → 403', !scan.ok && scan.http === 403, `HTTP ${scan.http} ${scan.error ?? ''}`);

    const oc = await openCount(opPlatform.token);
    check('①顶栏待办读口对平台账号恒为 0(库里有 5 条未结案件,平台仍得 0;放开的话这里会是全租户合计)',
      oc.ok && oc.http === 200 && oc.data?.count === 0, JSON.stringify(oc.data));
  }

  // ── ② 租户账号:行为不变 —— 只看 / 只处理本租户的 ─────────────────────────────────────
  {
    const listA = await riskList(opA.token);
    const flagsA = ((listA.data?.flags ?? []) as { id: string }[]);
    check('②租户 A 读未结列表 → 200,总数 2(只有 A 自己的两条未结,B 的 3 条、A 已处理的 1 条都没有)',
      listA.ok && flagsA.length === 2 && listA.data?.total === 2, `HTTP ${listA.http} 条数 ${flagsA.length} total ${String(listA.data?.total)}`);
    const idsA = new Set((await prisma.riskFlag.findMany({ where: { tenantId: tA.id }, select: { id: true } })).map((f) => f.id));
    check('②列表里的案件全部属于租户 A', flagsA.every((f) => idsA.has(f.id)));
    const ocA = await openCount(opA.token);
    check('②租户 A 的顶栏待办读口 = 2(与列表角标同一个数)', ocA.ok && ocA.data?.count === 2, JSON.stringify(ocA.data));

    const cross = await riskAct(opA.token, { id: flagB1.id, action: 'resolve', resolution: 'A 想处置 B 的案件' });
    check('②租户 A 处置租户 B 的案件 → 403「无权操作」', !cross.ok && cross.http === 403 && cross.error === '无权操作', `HTTP ${cross.http} ${cross.error ?? ''}`);
    check('②B 的案件仍是「待处理」', (await prisma.riskFlag.findUnique({ where: { id: flagB1.id } }))?.status === 'OPEN');

    const scanA = await riskScan(opA.token);
    check('②租户 A 触发多账号扫描 → 200(租户账号行为不变)', scanA.ok && scanA.http === 200, `HTTP ${scanA.http} ${scanA.error ?? ''}`);
  }

  // ── ③ 平台「风控健康度」:读侧算出的数 + 服务状况接口只对平台给 ─────────────────────────
  // 放在租户 A 处置自己那条案件**之前**,数才是夹具造出来的初始值。
  {
    const h = await riskHealthOverview();
    const a = h.rows.find((r) => r.tenantId === tA.id);
    const b = h.rows.find((r) => r.tenantId === tB.id);
    check('③租户 A:未结 2 · 未结高危 1 · 超时 1(已处理的高危不计;25 小时的那条计超时)',
      !!a && a.open === 2 && a.openHigh === 1 && a.timedOut === 1, JSON.stringify(a));
    check('③租户 B:未结 3 · 未结高危 1 · 超时 0(等了 23 小时 59 分的高危还不算超时)',
      !!b && b.open === 3 && b.openHigh === 1 && b.timedOut === 0, JSON.stringify(b));
    const ia = h.rows.findIndex((r) => r.tenantId === tA.id);
    const ib = h.rows.findIndex((r) => r.tenantId === tB.id);
    check('③排序:同为 1 条未结高危时,超时多的 A 排在 B 前面', ia >= 0 && ib >= 0 && ia < ib, `A=${ia} B=${ib}`);
    check('③每一行只有计数与租户名,没有案件内容字段',
      h.rows.every((r) => Object.keys(r).sort().join(',') === 'name,open,openHigh,slug,tenantId,timedOut'), JSON.stringify(Object.keys(h.rows[0] ?? {})));
    check('③合计 ≥ 这两家的和(库里可能还有别的租户的未结案件,所以是下限)',
      h.total.open >= 5 && h.total.openHigh >= 2 && h.total.timedOut >= 1, JSON.stringify(h.total));

    const plat = await services(opPlatform.token);
    const rh = (plat.data as { riskHealth?: { rows: { tenantId: string }[] } | null } | null)?.riskHealth;
    check('③平台账号读服务状况接口 → 200,带风控健康度,且含这两家租户',
      plat.ok && !!rh && rh.rows.some((r) => r.tenantId === tA.id) && rh.rows.some((r) => r.tenantId === tB.id),
      `HTTP ${plat.http} ${plat.error ?? ''}`);
    const ten = await services(opA.token);
    check('③租户账号读服务状况接口 → 200,响应里没有风控健康度这个字段(租户视图不渲染这一块)',
      ten.ok && ten.http === 200 && !!ten.data && !('riskHealth' in ten.data), `HTTP ${ten.http} ${ten.error ?? ''}`);
  }

  // ── ④ 租户账号处置自己的案件仍然可以(隔离没有把租户自己也拦了)────────────────────────────
  {
    const r = await riskAct(opA.token, { id: flagA1.id, action: 'resolve', resolution: 'T43 夹具:租户自己处置' });
    check('④租户 A 处置自己租户的案件 → 200', r.ok && r.http === 200, `HTTP ${r.http} ${r.error ?? ''}`);
    check('④案件落成「已处理」', (await prisma.riskFlag.findUnique({ where: { id: flagA1.id } }))?.status === 'RESOLVED');
    const h = await riskHealthOverview();
    const a = h.rows.find((row) => row.tenantId === tA.id);
    check('④处置之后平台健康度里租户 A 只剩未结 1 · 高危 0 · 超时 0(已处理的不再计入)',
      !!a && a.open === 1 && a.openHigh === 0 && a.timedOut === 0, JSON.stringify(a));
  }

  console.log(failed ? `\n风控接口租户专属 E2E:${failed} 条失败\n` : '\n风控接口租户专属 E2E:全部通过\n');
}

runE2E(main, '风控接口租户专属 E2E');
