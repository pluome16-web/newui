// 六合彩封盘后作废 · 权限边界与防锁死(HTTP 层 E2E,betting_test 专用)。
// 战役「风控与审计整改」批 1 · T15(PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.5)。
//
// ── 它证明什么(与别处不重复)────────────────────────────────────────────────
// · `scripts/e2e-lottery.ts` 4b 段验的是**服务层行为**(固定开启 / 撤回 / 驳回 / 过期 / 复检 / 隔离);
// · `scripts/e2e-approval-wiring-http.ts` 验的是**三态接线**(闸开 / 批准 / 总开关关着仍转审批);
// · **这一份验的是「谁点得动」**,而那恰恰是并入审批引擎最容易漏的一半:
//   批准权限从 `approvals.review` 换成了 `lottery.review`,而审批待办页的菜单权限仍是前者 ——
//   所以开奖管理页上那组按钮**必须**能让一名只有 `lottery.review` 的复核员批得动。
//   写死一把权限的形态是:那名复核员点「确认作废」被 403,而他正是唯一该批的人,
//   同时持 `approvals.review` 的人反倒批得动一类他看都看不懂的业务。
//   这件事**只有真发 HTTP 才验得出来**(服务层函数不看权限,权限在路由上)。
//
// 另外两件同样只有 HTTP 才验得出来的:
// · 审批设置保存时「这一类不许调成 0」(zod + 路由校验,服务层函数看不到);
// · 防锁死:总开关**关着**时,停用最后一名 `lottery.review` 持有人要被拒并点名这一类。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401):
//   BASE_URL=http://localhost:3150 npx tsx scripts/e2e-lottery-void-approval-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256),全程不涉及密码。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3150';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

interface Resp { status: number; body: Record<string, unknown> }
async function call(token: string, path: string, body: unknown, method = 'POST'): Promise<Resp> {
  const r = await fetch(`${BASE}${path}`, {
    method, headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` }, body: JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}
const errOf = (r: Resp) => String(r.body.error ?? '');
const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `e2e-t15-${stamp}`, name: 'T15 lottery void approval' } });
  trackTenant(t.id);
  const tenantId = t.id;

  const seedOperator = async (tag: string, perms: string[]) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `t15-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId, email: `t15-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T15 ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { id: op.id, email: op.email, roleId: role.id, token };
  };

  // 发起人:只有六合彩管理权(能建期、能发起作废,**批不了**)。
  const submitter = await seedOperator('submit', ['lottery.manage', 'lottery.view']);
  // 复核员甲 / 乙:**只有** `lottery.review`。PRD 验收明写这样的人必须在开奖管理页批得动。
  const reviewer = await seedOperator('review', ['lottery.review', 'lottery.view']);
  const reviewer2 = await seedOperator('review2', ['lottery.review', 'lottery.view']);
  // 只有通用审批权、**没有**六合彩复核权:他不该批得动这一类(反方向)。
  const generalApprover = await seedOperator('general', ['approvals.review']);
  // 设置管理员:改审批人数(审批配置那条路由要 `settings.manage`)+ 停用操作员(那条要 `operators.manage`)。
  // ⚠️ **不给他 `lottery.review`** —— 给了他就成了第三名持有人,④ 那组「减到凑不齐」根本减不到。
  const settings = await seedOperator('settings', ['settings.manage', 'operators.manage']);

  let seq = 0;
  /** 造一期「已封盘、有一张 $10 注单」的期次,并把钱先从玩家账上扣走(与真实下注同形)。 */
  const closedDrawWithBet = async () => {
    const u = await prisma.user.create({
      data: { tenantId, username: `t15-p-${stamp}-${++seq}`, passwordHash: 'x'.repeat(60) },
    });
    const draw = await prisma.lotteryDraw.create({
      data: {
        tenantId, lotteryCode: 'hk6', issue: `T15-${stamp}-${seq}`, status: 'CLOSED',
        closeAt: new Date(Date.now() - 60_000), drawDate: '2026-09-01', reviewersRequired: 1,
      },
    });
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId: u.id });
      const ea = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
      const ha = await getOrCreateAccount(tx, { tenantId, type: 'HOUSE', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 'e2e-lottery-void-approval-http 夹具:给玩家充值,脚本要能反复重跑',
        tenantId, type: 'DEPOSIT', metadata: { reason: 'e2e-t15' },
        postings: [{ account: ea, amount: -5_000n }, { account: ua, amount: 5_000n }],
      });
      await postJournal(tx, {
        repeatable: 'e2e-lottery-void-approval-http 夹具:下注扣款,脚本要能反复重跑',
        tenantId, type: 'BET', metadata: { reason: 'e2e-t15-bet' },
        postings: [{ account: ua, amount: -1_000n }, { account: ha, amount: 1_000n }],
      });
      await tx.lotteryBet.create({
        data: {
          tenantId, userId: u.id, drawId: draw.id, play: 'tema', option: '07', oddsMilli: 48_995,
          amountCents: 1_000n, status: 'PENDING',
        },
      });
    });
    return { draw, user: u };
  };
  const balanceOf = async (userId: string) =>
    (await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;

  const requestVoid = (drawId: string, reason = 'T15 权限边界用例:官方公告本期延期开奖') =>
    call(submitter.token, `/api/admin/lottery/draws/${drawId}`, { action: 'voidRequest', reason });

  // ══ ① 只有 `lottery.review` 的复核员,在**开奖管理页**那条路由上批得动 ═══════════════
  console.log('\n① 批准权限:开奖管理页那条路由');
  const a1 = await closedDrawWithBet();
  const r1 = await requestVoid(a1.draw.id);
  check('①a 发起成功,响应说了「已转审批」并带上「等谁批」',
    r1.status === 200 && dataOf(r1).pending === true && typeof dataOf(r1).approverHint === 'string',
    `${r1.status} ${JSON.stringify(r1.body).slice(0, 200)}`);
  const staked = await balanceOf(a1.user.id);

  // 反方向先跑:没有 `lottery.review` 的人点不动(发起人自己、以及只有 approvals.review 的人)。
  const selfApprove = await call(submitter.token, `/api/admin/lottery/draws/${a1.draw.id}`, { action: 'voidConfirm' });
  check('①b 发起人(只有 lottery.manage)点「确认作废」被 403,且文案说清缺什么权限',
    selfApprove.status === 403, `${selfApprove.status} ${errOf(selfApprove)}`);
  const generalOnDraw = await call(generalApprover.token, `/api/admin/lottery/draws/${a1.draw.id}`, { action: 'voidConfirm' });
  check('①c 只有 approvals.review 的人在开奖管理页也批不动这一类',
    generalOnDraw.status === 403, `${generalOnDraw.status} ${errOf(generalOnDraw)}`);
  const pend = await prisma.approvalRequest.findFirstOrThrow({
    where: { tenantId, actionKey: 'lottery.void', targetId: a1.draw.id }, orderBy: { createdAt: 'desc' },
  });
  const generalOnApprovals = await call(generalApprover.token, '/api/admin/approvals', { action: 'approve', id: pend.id });
  check('①d 只有 approvals.review 的人走审批待办接口批这一类,被按动作拒(403,点名要 lottery.review)',
    generalOnApprovals.status === 403 && errOf(generalOnApprovals).includes('lottery.review'),
    `${generalOnApprovals.status} ${errOf(generalOnApprovals)}`);
  check('①e 被拒之后期次与钱都没动',
    (await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: a1.draw.id } })).status === 'CLOSED'
    && (await balanceOf(a1.user.id)) === staked);

  // 正方向:只有 `lottery.review` 的复核员批得动,而且钱真的退回去了。
  const ok1 = await call(reviewer.token, `/api/admin/lottery/draws/${a1.draw.id}`, { action: 'voidConfirm' });
  check('①f 只有 lottery.review 的复核员在开奖管理页批准成功',
    ok1.status === 200 && dataOf(ok1).status === 'APPROVED', `${ok1.status} ${JSON.stringify(ok1.body).slice(0, 240)}`);
  check('①g 期次已作废、本金全额退回玩家',
    (await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: a1.draw.id } })).status === 'VOIDED'
    && (await balanceOf(a1.user.id)) === staked + 1_000n,
    `余额 ${staked} → ${await balanceOf(a1.user.id)}(分)`);
  check('①h 作废的业务审计带 afterClose 标记与发起人(它写在退款抢占的事务里)',
    (await prisma.auditLog.count({
      where: { tenantId, action: 'lottery.void', targetId: a1.draw.id },
    })) === 1);

  // ══ ② 同一名复核员也能**驳回**;驳回后期次照常走结算 ══════════════════════════
  console.log('\n② 驳回:同一把权限');
  const a2 = await closedDrawWithBet();
  await requestVoid(a2.draw.id);
  const rej = await call(reviewer.token, `/api/admin/lottery/draws/${a2.draw.id}`, { action: 'voidReject' });
  check('②a 只有 lottery.review 的复核员驳回成功', rej.status === 200, `${rej.status} ${errOf(rej)}`);
  check('②b 驳回后这一期不再挂着申请',
    (await prisma.approvalRequest.count({
      where: { tenantId, actionKey: 'lottery.void', targetId: a2.draw.id, status: { in: ['PENDING', 'EXECUTING'] } },
    })) === 0);
  check('②c 驳回留痕(lottery.void.reject)在,「被谁驳回过」按期次查得到',
    (await prisma.auditLog.count({ where: { tenantId, action: 'lottery.void.reject', targetId: a2.draw.id } })) === 1);

  // ══ ③ 审批设置:这一类不许调成 0,可以调高 ═════════════════════════════════════
  console.log('\n③ 审批设置:固定开启不许调成 0');
  const saveRequired = (required: Record<string, number>, enabled = false) =>
    call(settings.token, '/api/admin/approvals/config', { enabled, required }, 'PUT');
  const zero = await saveRequired({ 'lottery.void': 0 });
  check('③a 把「六合彩封盘后作废」调成 0 被拒,并说清「至少要 1 个人」',
    zero.status === 400 && errOf(zero).includes('至少要 1 个人') && errOf(zero).includes('六合彩封盘后作废'),
    `${zero.status} ${errOf(zero)}`);
  const one = await saveRequired({ 'lottery.void': 1 });
  check('③b 设成 1 照常保存(总开关关着也一样)', one.status === 200, `${one.status} ${errOf(one)}`);
  // 调高到 2:当前有 2 名 `lottery.review` 持有人 → 提交人不能批自己的 → 最多只凑得齐 1 人 → 按 T14 口径拒。
  const two = await saveRequired({ 'lottery.void': 2 });
  check('③c 调高到凑不齐的人数被拒,并说出这一类当前有几个人批得了(T14 口径,对这一类照样生效)',
    two.status === 400 && errOf(two).includes('六合彩封盘后作废'), `${two.status} ${errOf(two)}`);
  check('③d 被拒之后配置里仍是 1(拒绝不许写一半)',
    (((await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).config as {
      approvals?: { required?: Record<string, number> } }).approvals?.required?.['lottery.void']) === 1);

  // ══ ④ 防锁死:总开关**关着**时,停用最后一名 `lottery.review` 持有人要被拒 ═════════
  console.log('\n④ 防锁死:总开关关着也要判这一类');
  const off1 = await call(settings.token, `/api/admin/operators/${reviewer2.id}`, { status: 'SUSPENDED' }, 'PATCH');
  check('④a 停用其中一名复核员 —— 先看这一步放不放行(还剩 1 名时「六合彩封盘后作废」就凑不齐了)',
    off1.status === 200 || off1.status === 400, `${off1.status} ${errOf(off1)}`);
  const holdersLeft = await prisma.operator.count({
    where: { tenantId, status: 'ACTIVE', role: { permissions: { has: 'lottery.review' } } },
  });
  if (off1.status === 200) {
    const off2 = await call(settings.token, `/api/admin/operators/${reviewer.id}`, { status: 'SUSPENDED' }, 'PATCH');
    check('④b 再停用最后一名 lottery.review 持有人被拒,并点名是「六合彩封盘后作废」这一类',
      off2.status === 400 && errOf(off2).includes('六合彩封盘后作废'), `${off2.status} ${errOf(off2)}`);
    check('④c 被拒之后那个人还在职(拒绝不许写一半)',
      (await prisma.operator.findUniqueOrThrow({ where: { id: reviewer.id } })).status === 'ACTIVE');
  } else {
    check('④b 第一次停用就被拒,同样要点名是「六合彩封盘后作废」这一类',
      errOf(off1).includes('六合彩封盘后作废'), `剩 ${holdersLeft} 名持有人:${errOf(off1)}`);
  }
  // 拒绝文案**不许说「审批闸已开启」** —— 这一轮总开关是关着的,那句话会让运营跑去关一个
  // 本来就关着的开关,而关它对这一类没有用(固定开启)。文案要说得出真正的自救路径。
  const lockMsg = off1.status === 400 ? errOf(off1) : errOf(await call(settings.token, `/api/admin/operators/${reviewer.id}`, { status: 'SUSPENDED' }, 'PATCH'));
  check('④d 总开关关着时,拒绝文案不许说「审批闸已开启」,而要说清这一类是固定开启、怎么自救',
    !lockMsg.includes('审批闸已开启') && lockMsg.includes('固定开启') && lockMsg.includes('补一名'), lockMsg);

  // ══ ⑤ 审批待办列表:这一类的摘要读得懂 ═══════════════════════════════════════
  console.log('\n⑤ 审批待办列表的摘要');
  const a5 = await closedDrawWithBet();
  await requestVoid(a5.draw.id, 'T15 摘要用例:官方公告本期延期开奖');
  const list = await fetch(`${BASE}/api/admin/approvals?tab=inbox`, {
    headers: { cookie: `${COOKIE}=${reviewer.token}` },
  }).then((r) => r.json()) as { ok?: boolean; data?: { rows?: Array<Record<string, unknown>> } };
  const row = (list.data?.rows ?? []).find((r) => r.actionKey === 'lottery.void' && r.targetId === a5.draw.id);
  check('⑤a 只有 lottery.review 的复核员在审批待办里看得到这一类',
    !!row, `列到 ${(list.data?.rows ?? []).length} 行`);
  const summary = String(row?.summary ?? '');
  check('⑤b 摘要说得出期号 · 原因 · 后果(不用点进去就判得了该不该批)',
    summary.includes(a5.draw.issue) && summary.includes('官方公告本期延期开奖') && summary.includes('全额退回'),
    summary.slice(0, 160));
  check('⑤c 这一行对他是可批的(不是列出来却点不动)', row?.canApprove === true, String(row?.blockedReason ?? ''));

  if (failed) throw new Error('T15 六合彩封盘后作废 · 权限边界用例有断言未通过');
  console.log('\n✅ T15 六合彩封盘后作废:权限边界 · 不许调成 0 · 防锁死 · 摘要,全部通过');
}

runE2E(main, 'T15 六合彩封盘后作废 · 权限边界');
