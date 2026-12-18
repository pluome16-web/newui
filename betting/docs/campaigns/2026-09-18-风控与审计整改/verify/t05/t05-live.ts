// T05 实机与接口级验证夹具(betting_test 专用)。战役「风控与审计整改」T05。
//
//   build            建一个自建租户 + 两位后台账号(各一个会话)+ 风控告警 + 五张提现单,打印 JSON
//   check <base>     对跑着的实例做接口级验证(再处理被拒 · 并发只成一个 · 空结论被拒 ·
//                    真走放行 / 拒绝两条写入路径后读列表三档),读 /tmp 里 build 写下的上下文
//   purge <tenantId> 按租户 id 删整套夹具
//
// 只连 betting_test(assertTestDb);收尾由人看完实机后跑 purge,删后回查写进 live-verify.md。
import crypto from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { prisma } from '../../../../../src/lib/prisma';
import { assertTestDb } from '../../../../../scripts/assertTestDb';
import { purgeTenants } from '../../../../../scripts/e2eCleanup';

assertTestDb();

const CTX = '/tmp/t05-live-ctx.json';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

interface Ctx {
  tenantId: string;
  tokenA: string; emailA: string;
  tokenB: string; emailB: string;
  flags: { reResolve: string; race: string; empty: string };
  wd: { pendingTwo: string; toApprove: string; toReject: string; neverPending: string; neverDone: string };
}

async function build(): Promise<Ctx> {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenant = await prisma.tenant.create({ data: { slug: `t05-live-${stamp}`, name: 'T05 风控与提现实机' } });
  const tid = tenant.id;
  const role = await prisma.adminRole.create({
    data: {
      tenantId: tid, name: `t05-live-${stamp}`,
      permissions: ['risk.view', 'risk.resolve', 'users.manage', 'users.view', 'notifications.manage', 'withdrawals.view', 'withdrawals.review'],
    },
  });
  const mk = async (tag: string) => {
    const email = `t05-${tag}-${stamp}@e2e.local`;
    const op = await prisma.operator.create({ data: { tenantId: tid, email, passwordHash: 'x'.repeat(60), name: `T05 ${tag}`, roleId: role.id, isSuper: false } });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 6 * 3_600_000) } });
    return { email, token };
  };
  const a = await mk('a');
  const b = await mk('b');
  const users = await Promise.all([0, 1, 2].map((i) =>
    prisma.user.create({ data: { tenantId: tid, username: `t05u${i}-${stamp.slice(-6)}`, passwordHash: 'x'.repeat(60) } })));

  const twoReasons = [
    { type: 'large_withdrawal', severity: 'HIGH' },
    { type: 'promo_review', severity: 'MEDIUM', ruleName: '首充送 100%' },
  ];
  const wd = async (userIdx: number, status: 'PENDING' | 'COMPLETED', metadata: Record<string, unknown>, cents: bigint) =>
    (await prisma.transaction.create({
      data: { tenantId: tid, userId: users[userIdx].id, type: 'WITHDRAWAL', status, currency: 'USD', amount: cents, metadata: metadata as object },
    })).id;
  const flagged = { riskReview: true, riskType: 'promo_review', riskSeverity: 'MEDIUM', reviewReasons: twoReasons };
  const pendingTwo = await wd(0, 'PENDING', flagged, 250_00n);
  const toApprove = await wd(1, 'PENDING', flagged, 180_00n);
  const toReject = await wd(2, 'PENDING', { riskReview: true, riskType: 'large_withdrawal', riskSeverity: 'HIGH', reviewReasons: twoReasons.slice(0, 1) }, 900_00n);
  const neverPending = await wd(0, 'PENDING', {}, 20_00n);
  const neverDone = await wd(1, 'COMPLETED', {}, 35_00n);

  const base = Date.now() - 600_000;
  const flag = async (i: number, type: string, severity: 'LOW' | 'MEDIUM' | 'HIGH', detail: Record<string, unknown>, status: 'OPEN' | 'RESOLVED' = 'OPEN') =>
    (await prisma.riskFlag.create({
      data: { tenantId: tid, userId: users[i % 3].id, type, severity, status, detail: detail as object, resolution: status === 'RESOLVED' ? 'T05 夹具:误报' : null, createdAt: new Date(base + i * 1000) },
    })).id;
  const reResolve = await flag(0, 'large_bet', 'HIGH', { amount: '5000.00', game: 'dice' });
  const race = await flag(1, 'bet_velocity', 'MEDIUM', { count: 42, windowSec: 60 });
  const empty = await flag(2, 'large_withdrawal', 'HIGH', { withdrawalId: pendingTwo, amount: '250.00' });
  await flag(3, 'promo_review', 'MEDIUM', { withdrawalId: toApprove, ruleName: '首充送 100%', note: '一段比较长的补充说明,用来看详情列截断之后悬停能不能看全' });
  await flag(4, 'rapid_withdrawal', 'LOW', { count: 3 });
  await flag(5, 'large_bet', 'LOW', { amount: '800.00' }, 'RESOLVED');

  const ctx: Ctx = {
    tenantId: tid, tokenA: a.token, emailA: a.email, tokenB: b.token, emailB: b.email,
    flags: { reResolve, race, empty },
    wd: { pendingTwo, toApprove, toReject, neverPending, neverDone },
  };
  writeFileSync(CTX, JSON.stringify(ctx));
  return ctx;
}

async function check(base: string): Promise<number> {
  const ctx = JSON.parse(readFileSync(CTX, 'utf8')) as Ctx;
  let failed = 0;
  const ok = (cond: boolean, msg: string) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) failed += 1; };
  const post = async (path: string, token: string, body: unknown) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie: `bs_admin_session=${token}` }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() as { ok: boolean; error?: string; data?: unknown } };
  };
  const auditCount = (id: string) => prisma.auditLog.count({ where: { tenantId: ctx.tenantId, action: 'risk.resolve', targetId: id } });

  // ① 空结论:服务端拒(前端也拦,这里验的是绕过前端也拦得住)
  const e = await post('/api/admin/risk', ctx.tokenA, { id: ctx.flags.empty, action: 'resolve', resolution: '   ' });
  console.log(`  空结论 → HTTP ${e.status} ${e.json.error}`);
  ok(e.status === 400 && !e.json.ok, '空结论被拒(400)');

  // ② 处理一次 → 成功;再处理一次 → 409「已被处理」,原结论不变、审计只有一条
  const r1 = await post('/api/admin/risk', ctx.tokenA, { id: ctx.flags.reResolve, action: 'resolve', resolution: '第一次:误报,已核实' });
  ok(r1.status === 200 && r1.json.ok, `第一次处理成功(HTTP ${r1.status})`);
  const r2 = await post('/api/admin/risk', ctx.tokenB, { id: ctx.flags.reResolve, action: 'resolve', resolution: '第二次:想覆盖上一条' });
  console.log(`  再处理 → HTTP ${r2.status} ${r2.json.error}`);
  ok(r2.status === 409 && !r2.json.ok && /已被处理/.test(r2.json.error ?? ''), '已处理的告警再处理被拒(409「该告警已被处理」)');
  const f1 = await prisma.riskFlag.findUniqueOrThrow({ where: { id: ctx.flags.reResolve } });
  ok(f1.resolution === '第一次:误报,已核实', `原结论不变(现值「${f1.resolution}」)`);
  ok(await auditCount(ctx.flags.reResolve) === 1, `处理审计只有 1 条(现 ${await auditCount(ctx.flags.reResolve)})`);

  // ③ 两个人同时处理同一条 → 只有一个成功
  const [ra, rb] = await Promise.all([
    post('/api/admin/risk', ctx.tokenA, { id: ctx.flags.race, action: 'resolve', resolution: '并发 A' }),
    post('/api/admin/risk', ctx.tokenB, { id: ctx.flags.race, action: 'resolve', resolution: '并发 B' }),
  ]);
  console.log(`  并发 → A HTTP ${ra.status} ${ra.json.error ?? 'ok'} · B HTTP ${rb.status} ${rb.json.error ?? 'ok'}`);
  const wins = [ra, rb].filter((r) => r.status === 200 && r.json.ok).length;
  ok(wins === 1, `并发处理只有一个成功(成功 ${wins} 个)`);
  ok([ra, rb].filter((r) => r.status === 409).length === 1, '另一个拿到 409');
  const f2 = await prisma.riskFlag.findUniqueOrThrow({ where: { id: ctx.flags.race } });
  const winner = ra.status === 200 ? '并发 A' : '并发 B';
  ok(f2.resolution === winner, `落库结论是成功的那一个(「${f2.resolution}」)`);
  ok(await auditCount(ctx.flags.race) === 1, `并发审计只有 1 条(现 ${await auditCount(ctx.flags.race)})`);

  // ④ 真走写入路径:放行一笔被标记的(写 riskClearedBy)· 拒绝一笔被标记的(riskReview 留着)
  const ap = await post('/api/admin/withdrawals', ctx.tokenA, { action: 'approve', id: ctx.wd.toApprove, ackRisk: true });
  ok(ap.status === 200 && ap.json.ok, `放行被标记的提现(HTTP ${ap.status} ${ap.json.error ?? ''})`);
  const rj = await post('/api/admin/withdrawals', ctx.tokenA, { action: 'reject', id: ctx.wd.toReject, reason: 'T05:核实为异常,拒绝' });
  ok(rj.status === 200 && rj.json.ok, `拒绝被标记的提现(HTTP ${rj.status} ${rj.json.error ?? ''})`);

  const lr = await fetch(`${base}/api/admin/withdrawals?status=ALL`, { headers: { cookie: `bs_admin_session=${ctx.tokenA}` } });
  const list = (await lr.json() as { data: { withdrawals: Array<{ id: string; status: string; riskMark: string; riskClearedBy: string | null; riskNote: string; reviewReasons: unknown[] }> } }).data.withdrawals;
  const by = (id: string) => list.find((w) => w.id === id);
  for (const [name, id] of Object.entries(ctx.wd)) {
    const w = by(id);
    console.log(`  ${name.padEnd(13)} status=${w?.status} riskMark=${w?.riskMark} riskNote=「${w?.riskNote}」 reasons=${w?.reviewReasons.length}`);
  }
  ok(by(ctx.wd.pendingTwo)?.riskMark === 'review', '待审被标记 → review(需审核)');
  ok(by(ctx.wd.toApprove)?.riskMark === 'flagged' && by(ctx.wd.toApprove)?.riskClearedBy === ctx.emailA
    && by(ctx.wd.toApprove)?.riskNote === `由 ${ctx.emailA} 放行`, '放行过 → flagged,由 放行人 放行');
  ok(by(ctx.wd.toReject)?.riskMark === 'flagged' && by(ctx.wd.toReject)?.riskNote === '未放行', '被拒 → flagged,未放行');
  ok(by(ctx.wd.neverPending)?.riskMark === 'none' && by(ctx.wd.neverDone)?.riskMark === 'none', '从未标记 → none');

  console.log(failed === 0 ? '全部通过' : `失败 ${failed} 条`);
  return failed;
}

async function main() {
  const [mode, arg] = process.argv.slice(2);
  if (mode === 'build') console.log(JSON.stringify(await build(), null, 1));
  else if (mode === 'check') process.exitCode = (await check(arg ?? 'http://localhost:3255')) === 0 ? 0 : 1;
  else if (mode === 'purge') {
    await purgeTenants([arg]);
    const left = await prisma.tenant.count({ where: { slug: { startsWith: 't05-live-' } } });
    const ops = await prisma.operator.count({ where: { email: { startsWith: 't05-' } } });
    console.log(JSON.stringify({ purged: arg, t05TenantsLeft: left, t05OperatorsLeft: ops }));
  } else throw new Error('用法:build | check <base> | purge <tenantId>');
  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
