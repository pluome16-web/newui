// 审批语义 · 行为用例(HTTP 层 E2E,betting_test 专用)。
// 战役「风控与审计整改」批 1 · T14(PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.4 + 台账 D-341)。
//
// ── 它验什么(T12 那份只验「闸开 / 批准 / 闸关」三态,不验这些)─────────────────────
//   ① **人数与现实对齐**:设一个凑不齐的人数当场被拒并点名是哪一类;调低不受此限;
//   ② **减审批人的门槛**:停用 / 删除 / 改角色权限三个入口逐个验,凑不齐就拒;凑得齐照常放行;
//   ③ **Q8 = B**(D-341):「放松管控」这一类凑不齐时,单人可以关总开关;凑得齐时仍要审批;
//   ④ **执行前重核**:投票人被停用 / 提交人失去提交权限 → 落 FAILED 并写明是谁,**业务效果一点没发生**;
//   ⑤ **每种结局留痕与通知**:过期 / 执行中断 / 执行失败各写一条审计(**不重复**)并给提交人发站内信;
//   ⑥ **通知隔离两个方向**:别的操作员读不到、玩家读不到;
//   ⑦ **业务审计**:走审批的启用活动,审计里有与直接路径同名的业务审计;
//   ⑧ **内容指纹**:批准前别人改过活动内容 → 整单作废,活动保持被改后的样子、没有被启用;
//   ⑨ **按动作的批准权限**:没有批准权限的人看不到待办、也批不动。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401):
//   BASE_URL=http://localhost:3110 npx tsx scripts/e2e-approval-semantics-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256),全程不涉及密码。
// 改租户审批配置在本进程写库时,服务实例的租户配置缓存 ≤2s 重载,所以改完睡 2.6 秒。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';
import { listForOperator, listForUser } from '../src/lib/notifications';
import { sweepStale } from '../src/lib/approvals';
import { APPROVAL_ACTION_KEYS } from '../src/lib/approvalSpec';
import { contentHashOf } from '../src/lib/promoRules';
import { setPromoRuleBudget } from '../src/lib/rewardBudgetAdmin';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3110';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
function check(label: string, cond: unknown, detail = ''): void {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  failed += 1;
  console.error(`  ✗ ${label}${detail ? ` —— ${detail}` : ''}`);
}

interface Resp { status: number; body: Record<string, unknown> }
async function call(token: string, path: string, body: unknown, method = 'POST'): Promise<Resp> {
  const r = await fetch(`${BASE}${path}`, {
    method, headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // 有的路由在某些分支上不回 JSON(空体 / HTML 错误页)。直接 `r.json()` 会抛
  // 「Unexpected end of JSON input」,把真正的状态码盖掉 —— 排查方向一开始就是错的。
  const text = await r.text();
  try {
    return { status: r.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  } catch {
    return { status: r.status, body: { error: `非 JSON 响应:${text.slice(0, 200)}` } };
  }
}
const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;
const errOf = (r: Resp) => String(r.body.error ?? '');

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `e2e-t14-${stamp}`, name: 'T14 审批语义' } });
  trackTenant(t.id); // 建完立刻登记,别等到用完
  const tenantId = t.id;
  let seq = 0;

  const mkRole = (perms: string[], tag: string) =>
    prisma.adminRole.create({ data: { tenantId, name: `t14-${tag}-${stamp}-${++seq}`, permissions: perms } });
  async function mkOperator(roleId: string, tag: string) {
    const op = await prisma.operator.create({
      data: { tenantId, email: `t14-${tag}-${stamp}-${++seq}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T14 ${tag}`, roleId, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  }

  // ⚠️ 提交人**必须也持 `approvals.review`**:改角色 / 改操作员走的是「严格授予边界」
  // (`roleEditableBy`:给不出自己没有的权限,连编辑含它的角色都不行)。不给的话
  // 「把角色的审批权拿掉」那一条会先被 403 挡在授予边界上,根本走不到防锁死门槛
  // —— 那就是纪律 ②‴ 说的「用例没走到要验的那一行」。
  // 于是本租户的在职审批人是 5 名:提交人 S + A1~A4。
  const SUBMIT_PERMS = [
    'users.view', 'users.manage', 'users.adjust', 'notifications.manage',
    'marketing.manage', 'settings.manage', 'operators.manage', 'approvals.review',
  ];
  const submitRole = await mkRole(SUBMIT_PERMS, 'submit');
  const approveRole = await mkRole(['approvals.review'], 'approve');
  /** 什么权限都有、但**没有 approvals.review** —— 用来验「按动作的批准权限」。 */
  const noApproveRole = await mkRole(['users.view', 'users.adjust'], 'noapprove');

  const S = await mkOperator(submitRole.id, 'submitter');
  const A1 = await mkOperator(approveRole.id, 'a1');
  const A2 = await mkOperator(approveRole.id, 'a2');
  const A3 = await mkOperator(approveRole.id, 'a3');
  // ⚠️ A4 挂**单独一个**只有审批权的角色。验「角色改权限」那一条时要拆的是这个角色 ——
  // 拆 A1~A3 共用的那个角色会让审批人从 5 掉到 1,而**旧口径(总数 ≥ 2)在 1 的时候也会拒**,
  // 于是那次证伪看不出差异(纪律 ②⁶:走到了那一行,还要这个初始状态能让它显出差异)。
  // 拆 A4 那一个角色:审批人 5 → 4,旧口径放行、新口径(要 4 人批而最多只凑得出 3)拒绝。
  const approveRoleSolo = await mkRole(['approvals.review'], 'approve-solo');
  const A4 = await mkOperator(approveRoleSolo.id, 'a4');
  const NOAP = await mkOperator(noApproveRole.id, 'noapprove');

  const setGate = async (enabled: boolean, required: Record<string, number> = {}) => {
    await updateTenantConfig(tenantId, (cfg) => {
      cfg.approvals = { enabled, required: Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, required[k] ?? 1])) };
    });
    await sleep(2600);
  };
  const cfgPut = (token: string, enabled: boolean, required: Record<string, number>, confirmCancel = true) =>
    call(token, '/api/admin/approvals/config', { enabled, required, confirmCancel }, 'PUT');
  const allReq = (n: number) => Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, n]));
  const mkUser = (tag: string) => prisma.user.create({
    data: { tenantId, username: `t14-${tag}-${stamp}-${++seq}`, passwordHash: 'x'.repeat(60) },
  });
  const auditCount = (action: string, targetId?: string) =>
    prisma.auditLog.count({ where: { tenantId, action, ...(targetId ? { targetId } : {}) } });

  // ══ ① 人数与现实对齐 ═══════════════════════════════════════════════════════
  console.log('① 人数与现实对齐');
  await setGate(true, allReq(1));
  // 现在有 5 名审批人(S + A1~A4)+ 提交人不能批自己 → 每一类最多能要求 4 人
  const tooMany = await cfgPut(S.token, true, { ...allReq(1), 'user.adjust': 6 });
  check('设一个凑不齐的人数被拒', tooMany.status === 400, `${tooMany.status} ${errOf(tooMany)}`);
  check('拒绝文案点名是哪一类', /调整用户余额/.test(errOf(tooMany)), errOf(tooMany));
  check('拒绝文案说出当前可审批人数', /只有 5 名/.test(errOf(tooMany)), errOf(tooMany));
  check('拒绝文案说得出最多能要求几人', /最多只能要求 4 人/.test(errOf(tooMany)), errOf(tooMany));
  const justRight = await cfgPut(S.token, true, { ...allReq(1), 'user.adjust': 4 });
  check('刚好凑得齐的人数放行', justRight.status === 200, `${justRight.status} ${errOf(justRight)}`);
  // 调低是放松,不受这一条管(闸开着会转成审批单,那是 T13b 的事,只要不是被人数校验拒掉就对)
  const lower = await cfgPut(S.token, true, { ...allReq(1), 'user.adjust': 1 });
  check('调低不被人数校验拦(那是放松,走审批或单人出口)',
    lower.status === 200 || !/最多只能要求/.test(errOf(lower)), `${lower.status} ${errOf(lower)}`);

  // ══ ② 减审批人的门槛(逐个入口)═════════════════════════════════════════════
  console.log('② 减审批人的门槛');
  await setGate(true, { ...allReq(1), 'user.adjust': 4 }); // 要 4 人批 → 至少要 5 名审批人
  const susp = await call(S.token, `/api/admin/operators/${A4.op.id}`, { status: 'SUSPENDED' }, 'PATCH');
  check('入口 1 · 停用会让某一类凑不齐 → 拒绝', susp.status === 400, `${susp.status} ${errOf(susp)}`);
  check('入口 1 · 拒绝时点名是哪一类、还剩几人',
    /调整用户余额/.test(errOf(susp)) && /只剩 4 名/.test(errOf(susp)), errOf(susp));
  const del = await call(S.token, `/api/admin/operators/${A4.op.id}`, undefined, 'DELETE');
  check('入口 2 · 删除操作员同样被拒', del.status === 400, `${del.status} ${errOf(del)}`);
  const roleStrip = await call(S.token, `/api/admin/roles/${approveRoleSolo.id}`, { permissions: [] }, 'PUT');
  check('入口 3 · 把角色的审批权拿掉同样被拒', roleStrip.status === 400, `${roleStrip.status} ${errOf(roleStrip)}`);
  // 凑得齐的停用照常放行(不该拿闸去挡所有人事操作)
  await setGate(true, allReq(1)); // 要 1 人批 → 5 名审批人里停一个还剩 4,凑得齐
  const ok1 = await call(S.token, `/api/admin/operators/${A4.op.id}`, { status: 'SUSPENDED' }, 'PATCH');
  check('凑得齐时停用照常放行', ok1.status === 200, `${ok1.status} ${errOf(ok1)}`);
  await prisma.operator.update({ where: { id: A4.op.id }, data: { status: 'ACTIVE' } });

  // ══ ③ Q8 = B:关总开关的单人出口 ═══════════════════════════════════════════
  console.log('③ Q8 = B 单人锁死出口');
  // 先撤掉①留下的在途放松单:不撤的话,走 A 口径时这次保存会撞上「一租户一张在途单」而返回 409,
  // 于是证伪的红说的是「已有一张在等批」而不是「关总开关没有直接生效」—— 点不到名的红不算数(纪律 ②ᵉ)。
  await prisma.approvalRequest.updateMany({
    where: { tenantId, actionKey: 'control.relax', status: { in: ['PENDING', 'EXECUTING'] } },
    data: { status: 'CANCELLED', activeDedupeKey: null, resolvedAt: new Date() },
  });
  // 造「只剩提交人一个审批人」:把 A1~A4 全停用(此时闸开着会被门槛拦,所以直接写库造存量超配的状态)。
  // 剩 1 名 → 提交人不能批自己的 → 「放松管控」要 1 人批,凑不齐。
  await prisma.operator.updateMany({ where: { tenantId, roleId: { in: [approveRole.id, approveRoleSolo.id] } }, data: { status: 'SUSPENDED' } });
  // 「放松管控」要 1 人批而 0 名审批人 → 凑不齐;同时把「提现放行」配成 0(A 口径下这一类凑得齐)
  await setGate(true, { ...allReq(1), 'withdrawal.approve': 0 });
  const soloOff = await cfgPut(S.token, false, { ...allReq(1), 'withdrawal.approve': 0 });
  check('凑不齐 + 某类配 0 → 单人可以关总开关(A 口径会在这里锁死)',
    soloOff.status === 200 && dataOf(soloOff).enabled === false, `${soloOff.status} ${errOf(soloOff)} ${JSON.stringify(dataOf(soloOff)).slice(0, 200)}`);
  check('走单人出口时留痕(绕过审批的那一档要单独说)',
    Array.isArray(dataOf(soloOff).soloExitPaths) && (dataOf(soloOff).soloExitPaths as string[]).includes('approvals.enabled'),
    JSON.stringify(dataOf(soloOff).soloExitPaths));
  check('单人出口写了审计', (await auditCount('approval.solo_relax_exit')) > 0);
  // 恢复审批人,凑得齐时关总开关仍要审批
  await prisma.operator.updateMany({ where: { tenantId, roleId: { in: [approveRole.id, approveRoleSolo.id] } }, data: { status: 'ACTIVE' } });
  await setGate(true, allReq(1));
  const gatedOff = await cfgPut(S.token, false, allReq(1));
  check('凑得齐时关总开关仍要审批(不然一个人先关闸、再调松别的)',
    gatedOff.status === 200 && (dataOf(gatedOff).pendingApproval ?? null) !== null,
    `${gatedOff.status} ${JSON.stringify(dataOf(gatedOff)).slice(0, 240)}`);
  check('转审批时告诉运营等谁批',
    /等 /.test(String(((dataOf(gatedOff).pendingApproval ?? {}) as Record<string, unknown>).approverHint ?? '')),
    String(((dataOf(gatedOff).pendingApproval ?? {}) as Record<string, unknown>).approverHint ?? ''));
  // 收尾:撤掉这张在途的放松单,免得挡住后面的用例(一租户同时只许一张)
  await prisma.approvalRequest.updateMany({
    where: { tenantId, actionKey: 'control.relax', status: 'PENDING' },
    data: { status: 'CANCELLED', activeDedupeKey: null, resolvedAt: new Date() },
  });

  // ══ ④ 执行前重核 ═══════════════════════════════════════════════════════════
  console.log('④ 执行前重核');
  await setGate(true, { ...allReq(1), 'user.adjust': 2 }); // 要 2 人批,才有「先投一票再改人」的时间窗
  const balanceOf = async (userId: string) =>
    (await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;

  async function submitAdjust(tag: string) {
    const u = await mkUser(tag);
    const r = await call(S.token, '/api/admin/users', {
      action: 'adjust', userId: u.id, currency: 'USD', amount: '12.34',
      opRef: `t14-${tag}-${crypto.randomUUID()}`, reason: 'T14 执行前重核用例',
    });
    const row = await prisma.approvalRequest.findFirstOrThrow({
      where: { tenantId, actionKey: 'user.adjust', targetId: u.id }, orderBy: { createdAt: 'desc' },
    });
    return { u, r, approvalId: row.id };
  }

  // ④a 投票人被停用 → 他那一票作废
  {
    const { u, approvalId } = await submitAdjust('recheck-voter');
    await call(A1.token, '/api/admin/approvals', { action: 'approve', id: approvalId });
    await prisma.operator.update({ where: { id: A1.op.id }, data: { status: 'SUSPENDED' } });
    const second = await call(A2.token, '/api/admin/approvals', { action: 'approve', id: approvalId });
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
    check('④a 投票人被停用 → 落 FAILED', row.status === 'FAILED', `${row.status} ${row.failReason ?? ''}`);
    check('④a 失败原因点名了是谁、为什么',
      /投票人/.test(row.failReason ?? '') && String(row.failReason).includes(A1.op.email) && /停用/.test(row.failReason ?? ''),
      row.failReason ?? '');
    check('④a **业务效果一点没发生**(余额没动)', (await balanceOf(u.id)) === 0n, String(await balanceOf(u.id)));
    check('④a 审批接口本身返回 200(结局是 FAILED,不是报错)', second.status === 200, `${second.status} ${errOf(second)}`);
    await prisma.operator.update({ where: { id: A1.op.id }, data: { status: 'ACTIVE' } });
  }

  // ④b 提交人失去提交权限 → 整张单作废
  {
    const { u, approvalId } = await submitAdjust('recheck-submitter');
    await call(A1.token, '/api/admin/approvals', { action: 'approve', id: approvalId });
    // 直接改角色权限(走路由会被「减审批人」门槛管到别的事,这里改的是提交权限不是批准权限)
    await prisma.adminRole.update({ where: { id: submitRole.id }, data: { permissions: SUBMIT_PERMS.filter((p) => p !== 'users.adjust') } });
    await call(A2.token, '/api/admin/approvals', { action: 'approve', id: approvalId });
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
    check('④b 提交人失去提交权限 → 落 FAILED', row.status === 'FAILED', `${row.status} ${row.failReason ?? ''}`);
    check('④b 失败原因点名提交人与缺的那把权限',
      /提交人/.test(row.failReason ?? '') && /users\.adjust/.test(row.failReason ?? ''), row.failReason ?? '');
    check('④b 业务效果一点没发生', (await balanceOf(u.id)) === 0n);
    await prisma.adminRole.update({ where: { id: submitRole.id }, data: { permissions: SUBMIT_PERMS } });
  }

  // ④c 正常路径不受影响
  let normalUserId = '';
  {
    const { u, approvalId } = await submitAdjust('recheck-normal');
    normalUserId = u.id;
    await call(A1.token, '/api/admin/approvals', { action: 'approve', id: approvalId });
    const r2 = await call(A2.token, '/api/admin/approvals', { action: 'approve', id: approvalId });
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
    check('④c 正常路径照常执行', row.status === 'APPROVED', `${row.status} ${row.failReason ?? ''} / ${errOf(r2)}`);
    check('④c 余额真的加上了', (await balanceOf(u.id)) === 1234n, String(await balanceOf(u.id)));
  }

  // ══ ⑤ 三种结局:留痕 + 通知 ════════════════════════════════════════════════
  console.log('⑤ 留痕与通知');
  const inboxCount = async (operatorId: string) => (await listForOperator(tenantId, operatorId, 200)).items.length;
  const beforeInbox = await inboxCount(S.op.id);

  // ⑤a 过期:把创建时间推到 8 天前,再读一次列表触发惰性清扫
  {
    const { approvalId } = await submitAdjust('expire');
    await prisma.approvalRequest.update({ where: { id: approvalId }, data: { createdAt: new Date(Date.now() - 8 * 86_400_000) } });
    await call(A1.token, '/api/admin/approvals?tab=inbox', undefined, 'GET');
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
    check('⑤a 过期落终态', row.status === 'EXPIRED', row.status);
    check('⑤a 过期写了审计', (await auditCount('approval.expired', approvalId)) === 1,
      `${await auditCount('approval.expired', approvalId)} 条`);
    // 再读两次列表:同一行不许被重复写审计
    await call(A1.token, '/api/admin/approvals?tab=inbox', undefined, 'GET');
    await call(A2.token, '/api/admin/approvals?tab=history', undefined, 'GET');
    check('⑤a **不重复写**(三处清扫会先后碰到同一行)', (await auditCount('approval.expired', approvalId)) === 1,
      `${await auditCount('approval.expired', approvalId)} 条`);
  }

  // ⑤b 执行中断:停在 EXECUTING 超过 10 分钟
  {
    const { approvalId } = await submitAdjust('interrupt');
    await prisma.approvalRequest.update({
      where: { id: approvalId },
      data: { status: 'EXECUTING', executingAt: new Date(Date.now() - 20 * 60_000) },
    });
    await call(A1.token, '/api/admin/approvals?tab=inbox', undefined, 'GET');
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
    check('⑤b 执行中断落终态', row.status === 'FAILED', row.status);
    check('⑤b 中断写了审计,且与过期分得开', (await auditCount('approval.interrupted', approvalId)) === 1,
      `${await auditCount('approval.interrupted', approvalId)} 条`);
    await call(A1.token, '/api/admin/approvals?tab=inbox', undefined, 'GET');
    check('⑤b 不重复写', (await auditCount('approval.interrupted', approvalId)) === 1);
  }

  // ⑤c 执行失败:挂起期间把上限调低,批准时业务把它拦住
  {
    const u = await mkUser('failexec');
    const r = await call(S.token, '/api/admin/users', {
      action: 'adjust', userId: u.id, currency: 'USD', amount: '900.00',
      opRef: `t14-failexec-${crypto.randomUUID()}`, reason: 'T14 执行失败用例',
    });
    check('⑤c 提交转审批', dataOf(r).pending === true, JSON.stringify(r.body).slice(0, 160));
    const row0 = await prisma.approvalRequest.findFirstOrThrow({
      where: { tenantId, actionKey: 'user.adjust', targetId: u.id }, orderBy: { createdAt: 'desc' },
    });
    await updateTenantConfig(tenantId, (cfg) => { cfg.adjustLimits = { maxPerTxCents: 100 }; });
    // ⚠️ 单笔调额上限**另有一层 5 秒 TTL 的缓存**(`adjustLimits.ts`),不是只看租户配置缓存的 2 秒 ——
    // 睡 2.6 秒的话执行那一刻读到的还是旧上限,这条用例会「批准成功」而看起来像产品没拦住。
    await sleep(6000);
    await call(A1.token, '/api/admin/approvals', { action: 'approve', id: row0.id });
    await call(A2.token, '/api/admin/approvals', { action: 'approve', id: row0.id });
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: row0.id } });
    check('⑤c 执行被业务拦住 → FAILED', row.status === 'FAILED', `${row.status} ${row.failReason ?? ''}`);
    check('⑤c 失败写了审计', (await auditCount('approval.failed', row0.id)) === 1);
    check('⑤c 余额没动', (await balanceOf(u.id)) === 0n);
    await updateTenantConfig(tenantId, (cfg) => { delete cfg.adjustLimits; });
    await sleep(6000);
  }

  // ⑤d 两处清扫**同时**碰到同一行:只许写一条审计。
  // ⚠️ 串行跑不出这个差异 —— 落完终态之后,后面的清扫按 `status in (PENDING, EXECUTING)` 根本选不到它。
  // 真正的重复只发生在并发那一拍:两边都读到 PENDING、都发 updateMany,而只有一边命中行。
  // 不构造这一拍的话,「命中行数 > 0 才写」那道短路拆掉也照样绿(纪律 ②⁶)。
  {
    const { approvalId } = await submitAdjust('dup-sweep');
    await prisma.approvalRequest.update({ where: { id: approvalId }, data: { createdAt: new Date(Date.now() - 8 * 86_400_000) } });
    await Promise.all([sweepStale(tenantId), sweepStale(tenantId)]);
    check('⑤d 两处清扫并发碰到同一行,只写一条审计', (await auditCount('approval.expired', approvalId)) === 1,
      `${await auditCount('approval.expired', approvalId)} 条`);
  }

  const afterInbox = await inboxCount(S.op.id);
  check('⑤ 每种结局都给提交人发一条站内信(过期 ×2 · 中断 · 失败)', afterInbox - beforeInbox === 4, `收件箱 ${beforeInbox} → ${afterInbox}`);
  const mine = (await listForOperator(tenantId, S.op.id, 200)).items;
  check('⑤ 站内信说得出是哪个动作、什么结局',
    mine.some((i) => /调整用户余额/.test(i.title) && /已过期/.test(i.title))
    && mine.some((i) => /执行中断/.test(i.title)) && mine.some((i) => /执行失败/.test(i.title)),
    mine.slice(0, 6).map((i) => i.title).join(' | '));
  check('⑤ 站内信不写 markdown 记号', !mine.some((i) => /\*\*|`/.test(i.title + i.body)));

  // ══ ⑥ 通知隔离:两个方向 ═══════════════════════════════════════════════════
  console.log('⑥ 通知隔离');
  const otherInbox = (await listForOperator(tenantId, A1.op.id, 200)).items;
  check('⑥ **别的操作员看不到**发给提交人的那几条',
    !otherInbox.some((i) => /您提交的/.test(i.title)),
    otherInbox.slice(0, 5).map((i) => i.title).join(' | '));
  const player = await mkUser('inbox');
  const playerInbox = (await listForUser(tenantId, player.id, 200)).items;
  check('⑥ **玩家看不到**任何发给操作员的通知', playerInbox.length === 0, `${playerInbox.length} 条`);
  // 平台发给全体运营的那一类不能被这次改动弄丢
  await prisma.notification.create({
    data: { tenantId, audience: 'OPERATORS', senderType: 'PLATFORM', senderLabel: 'platform', title: 'T14 全体运营通知', body: 'x' },
  });
  check('⑥ 全租户运营通知仍然读得到',
    (await listForOperator(tenantId, A1.op.id, 200)).items.some((i) => i.title === 'T14 全体运营通知'));

  // ══ ⑦ 走审批的业务审计 ════════════════════════════════════════════════════
  // 2026-09-25 勘误:原先用「全体群发」测。群发已于 2026-09-22 移出审批闸(提交 9faedb317 / 6743c7a1b,
  // 台账 D-409),提交即生效、不再产生审批单,这段从那天起一直红在 findFirstOrThrow 上。
  // 这里测的语义(执行器写与直接路径同名的业务审计)在「启用营销活动」上仍然成立 —— 换它来测。
  console.log('⑦ 走审批也写业务审计');
  await setGate(true, allReq(1));
  // 草稿活动 + 显式「不限额」预算:不配预算启不了(fail-closed 资金闸),这里测的不是那道闸。
  const PROMO_SPEC = {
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
  async function mkDraftRule(tag: string) {
    const rule = await prisma.promoRule.create({
      data: {
        tenantId, spec: PROMO_SPEC, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(PROMO_SPEC),
        source: 'MIGRATION', status: 'DRAFT', priority: 100, minEventVersion: 2, displayName: `T14 ${tag} ${stamp}-${++seq}`, visible: false,
      },
    });
    await setPromoRuleBudget(tenantId, rule.id, null);
    return rule;
  }
  const activate = (ruleId: string) => call(S.token, `/api/admin/promo-rules/${ruleId}`, { action: 'transition', to: 'ACTIVE' });
  const ruleStatus = async (ruleId: string) => (await prisma.promoRule.findUniqueOrThrow({ where: { id: ruleId } })).status;
  {
    const rule = await mkDraftRule('审计');
    const submitted = await activate(rule.id);
    check('⑦ 启用活动转审批(确认走的是审批这条路)', dataOf(submitted).pending === true, JSON.stringify(submitted.body).slice(0, 200));
    const row = await prisma.approvalRequest.findFirstOrThrow({
      where: { tenantId, actionKey: 'promo.activate', targetId: rule.id }, orderBy: { createdAt: 'desc' },
    });
    await call(A1.token, '/api/admin/approvals', { action: 'approve', id: row.id });
    const after = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: row.id } });
    check('⑦ 批准后执行完成', after.status === 'APPROVED', `${after.status} ${after.failReason ?? ''}`);
    check('⑦ 活动真的启用了', (await ruleStatus(rule.id)) === 'ACTIVE', await ruleStatus(rule.id));
    // 按目标 + `via: 'approval'` 精确到这一条:只数动作名的话,别处直接路径写的同名审计也会让它绿。
    const audits = await prisma.auditLog.findMany({ where: { tenantId, action: 'promo_rule.transition', targetId: rule.id } });
    check('⑦ 走审批的启用活动写了 promo_rule.transition(与直接路径同名),且只写一条',
      audits.length === 1 && (audits[0]?.metadata as Record<string, unknown> | null)?.via === 'approval',
      JSON.stringify(audits.map((a) => a.metadata)));
  }

  // ══ ⑧ 内容指纹:批准前内容被改过 → 整单作废 ════════════════════════════════
  // 2026-09-25 勘误:原先用「公告修改」测。公告修改已于 2026-09-22 与群发一起移出审批闸(同上两个提交),
  // 改了即生效。「内容指纹」这条语义现在只剩「启用营销活动」在用(`approvalActions.ts` 的 currentFingerprint),
  // 且全仓库只有这里有行为用例 —— 换它来测,不删。
  // 原来那条「撤下立即生效」测的是公告撤下不被在途修改单押住;公告已不进闸,那件事不存在了(守卫退休判据①),不迁移。
  console.log('⑧ 内容指纹');
  {
    const rule = await mkDraftRule('指纹');
    const submitted = await activate(rule.id);
    check('⑧ 启用转审批', dataOf(submitted).pending === true, JSON.stringify(submitted.body).slice(0, 200));
    check('⑧ 转审批时点名等谁批', /等 /.test(String(dataOf(submitted).approverHint ?? '')), String(dataOf(submitted).approverHint ?? ''));
    check('⑧ 批准前活动还是草稿', (await ruleStatus(rule.id)) === 'DRAFT');
    // 挂起期间有人走正常编辑入口改了发放内容(返 50% → 返 40%)→ 内容指纹变了
    const edited = { ...PROMO_SPEC, actions: [{ ...PROMO_SPEC.actions[0], amount: { ...PROMO_SPEC.actions[0].amount, percent: 40 } }] };
    const put = await call(S.token, `/api/admin/promo-rules/${rule.id}`, { spec: edited }, 'PUT');
    const editedHash = (await prisma.promoRule.findUniqueOrThrow({ where: { id: rule.id } })).contentHash;
    check('⑧ 挂起期间编辑成功、内容指纹变了(不然下面的作废测不到东西)',
      put.status === 200 && editedHash !== rule.contentHash, `${put.status} ${errOf(put)}`);
    const row = await prisma.approvalRequest.findFirstOrThrow({
      where: { tenantId, actionKey: 'promo.activate', targetId: rule.id }, orderBy: { createdAt: 'desc' },
    });
    await call(A1.token, '/api/admin/approvals', { action: 'approve', id: row.id });
    const after = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: row.id } });
    check('⑧ **期间内容被改过 → 整单作废**', after.status === 'FAILED', `${after.status} ${after.failReason ?? ''}`);
    check('⑧ 作废原因说得出是「内容已被修改」', /已被修改/.test(after.failReason ?? ''), after.failReason ?? '');
    const final = await prisma.promoRule.findUniqueOrThrow({ where: { id: rule.id } });
    check('⑧ 作废后活动没被启用,保持被改后的内容(不是审批人看到的那一份)',
      final.status === 'DRAFT' && final.contentHash === editedHash, `${final.status} ${final.contentHash === editedHash}`);
  }

  // ══ ⑨ 按动作的批准权限 ════════════════════════════════════════════════════
  console.log('⑨ 按动作的批准权限');
  {
    const list = await call(NOAP.token, '/api/admin/approvals?tab=inbox', undefined, 'GET');
    check('⑨ 一类都批不了的人进不了审批待办', list.status === 403, `${list.status}`);
    // 现造一张待审单(前面的都已结掉)—— 「夹具里碰巧还剩一张」是会随上面用例变化的假设。
    const { approvalId } = await submitAdjust('perm');
    const r = await call(NOAP.token, '/api/admin/approvals', { action: 'approve', id: approvalId });
    check('⑨ 没有批准权限的人批不动', r.status === 403, `${r.status} ${errOf(r)}`);
    check('⑨ 拒绝文案说得出缺哪把权限', /approvals\.review/.test(errOf(r)), errOf(r));
    check('⑨ 有权限的人照常批得动(别把正常路径一起挡了)',
      (await call(A1.token, '/api/admin/approvals', { action: 'approve', id: approvalId })).status === 200);
    check('⑨ 提交人自己那条仍然看得到(「我提交的」不受批准权限限制)',
      (await call(S.token, '/api/admin/approvals?tab=mine', undefined, 'GET')).status === 200);
  }

  if (failed > 0) throw new Error(`${failed} 条断言失败`);
  console.log('\n✅ 审批语义行为用例全部通过');
}

runE2E(main, 'T14 审批语义行为用例');
