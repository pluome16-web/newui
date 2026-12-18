// 统一审批闸 · 服务层 E2E(betting_test 专用)。
//
// ── 这里验的,源码守卫全都证明不了 ────────────────────────────────────────
// 守卫能证明「闸接上了」;只有真跑一遍才能证明**闸拦住的是对的东西**。
// 重心是那几条错了都不报错、只是给出一个看起来正常的结果的:
//   ① 关着的时候行为与改造前逐条一致(否则「关掉就跟今天一样」是句空话);
//   ② 挂起期间世界变了 —— 目标被改 / 被别人处理 / 上限被调低;
//   ③ 同一件事不许排两次队,而过期的占位不许挡住新的提交;
//   ④ 关闸必须能解锁(不撤在途的话,关闸这条唯一自救路径自己会把人锁死);
//   ⑤ 并发两人同时批,计数不许互相覆盖。
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import {
  approveRequest, cancelScopedRequests, countApprovers, listApprovals, loadApprovalConfig,
  pendingCountFor, pendingTargets, rejectRequest, requireApproval, submitApproval, approverCountsAfter, ApprovalError,
} from '../src/lib/approvals';
import {
  ALWAYS_ON_ACTION_KEYS, APPROVAL_ACTION_KEYS, APPROVAL_EXECUTING_TIMEOUT_MS, APPROVAL_EXPIRY_MS, canReduceApprovers,
  cancelScopeOnConfigChange, parseApprovalConfig, payloadHashOf,
} from '../src/lib/approvalSpec';
import { updateTenantConfig } from '../src/lib/tenant';
import { invalidateAdjustLimits } from '../src/lib/adjustLimits';
import { requestWithdrawal, rejectWithdrawal } from '../src/lib/withdrawals';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
async function expectThrow(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); }
}
/** 「这一步**不该**抛」。裸调用的话,证伪时它会直接把脚本打死 ——
 *  于是一条本该变红的断言变成了「整轮中断、零个 ✗」,看起来像守卫空转。
 *  (2026-08-02 证伪时实测到这个度量陷阱,判据:**反向用例也要能红,不能只会崩**。) */
async function mustNotThrow<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
  try { return await fn(); } catch (e) {
    check(label, false, e instanceof Error ? e.message : String(e));
    return null;
  }
}

const TAG = 'e2e-appr';

async function setGate(tenantId: string, enabled: boolean, required: Record<string, number> = {}) {
  await updateTenantConfig(tenantId, (cfg) => { cfg.approvals = { enabled, required }; });
}

async function main() {
  const T = Date.now();
  const made: string[] = [];

  const [tA, tB] = await Promise.all([
    prisma.tenant.create({ data: { slug: `${TAG}-a-${T}`, name: 'AP-A', status: 'ACTIVE' } }),
    prisma.tenant.create({ data: { slug: `${TAG}-b-${T}`, name: 'AP-B', status: 'ACTIVE' } }),
  ]);
  made.push(tA.id, tB.id);

  try {
    // ── 夹具:两个租户各自的审批人 + 一个玩家 ────────────────────────────────
    const role = await prisma.adminRole.create({
      data: { tenantId: tA.id, name: `${TAG}-role`, permissions: ['approvals.review', 'users.adjust', 'withdrawals.review'] },
    });
    const mkOp = (tenantId: string, n: string, roleId?: string) => prisma.operator.create({
      data: { tenantId, email: `${TAG}-${n}-${T}@x.local`, passwordHash: 'x', roleId: roleId ?? null, status: 'ACTIVE' },
    });
    const [opA1, opA2, opA3] = await Promise.all([mkOp(tA.id, 'a1', role.id), mkOp(tA.id, 'a2', role.id), mkOp(tA.id, 'a3', role.id)]);
    const opB = await mkOp(tB.id, 'b1');

    const player = await prisma.user.create({
      data: { tenantId: tA.id, username: `${TAG}-p-${T}`, displayName: 'P', passwordHash: 'x', role: 'PLAYER', status: 'ACTIVE' },
    });
    // 给玩家充点钱,提现/扣款才有余额
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId: tA.id, type: 'USER', currency: 'USD', userId: player.id });
      const ea = await getOrCreateAccount(tx, { tenantId: tA.id, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 'e2e-approvals 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId: tA.id, type: 'DEPOSIT', metadata: { reason: TAG },
        postings: [{ account: ea, amount: -1_000_000n }, { account: ua, amount: 1_000_000n }],
      });
    });

    const who = (op: { id: string; email: string }) => ({ operatorId: op.id, operatorLabel: op.email });
    const adjustPayload = (amount: string, opRef: string) => ({
      userId: player.id, username: player.username, currency: 'USD', amount, opRef, reason: 'e2e',
    });
    const balance = async () => {
      const a = await prisma.account.findFirst({ where: { tenantId: tA.id, type: 'USER', userId: player.id, currency: 'USD' } });
      return a?.balance ?? 0n;
    };

    // ── ① 闸关着 = 与改造前逐条一致 ─────────────────────────────────────────
    await setGate(tA.id, false);
    const gateOff = await requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
      payload: adjustPayload('1.00', `${TAG}-off-${T}`), ...who(opA1),
    });
    check('**闸关着时 requireApproval 返回 null**(调用方照旧直接执行,行为与改造前一致)', gateOff === null);
    check('闸关着时不产生任何待审申请', (await prisma.approvalRequest.count({ where: { tenantId: tA.id } })) === 0);

    // ── ② 开闸:自批被拒、他人批准执行且只执行一次 ─────────────────────────
    await setGate(tA.id, true, { 'user.adjust': 1 });
    const before2 = await balance();
    const req2 = await requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
      payload: adjustPayload('12.34', `${TAG}-r2-${T}`), ...who(opA1),
    });
    check('闸开着时返回申请单而不是直接执行', req2 !== null && req2.requiredCount === 1);
    check('提交后钱还没动(「已提交」不等于「已生效」)', (await balance()) === before2);

    const selfErr = await expectThrow(() => approveRequest({ tenantId: tA.id, requestId: req2!.id, ...who(opA1) }));
    check('**提交人不能批自己的**', selfErr !== null && /自己/.test(selfErr), selfErr ?? '');
    check('自批失败后钱仍然没动', (await balance()) === before2);

    const r2 = await approveRequest({ tenantId: tA.id, requestId: req2!.id, ...who(opA2) });
    check('他人批准后执行', r2.status === 'APPROVED', r2.status);
    check('钱确实到账(+$12.34)', (await balance()) === before2 + 1234n, `${before2} → ${await balance()}`);

    const twiceErr = await expectThrow(() => approveRequest({ tenantId: tA.id, requestId: req2!.id, ...who(opA3) }));
    check('**已处理的申请不能再批**(否则同一笔会发两次)', twiceErr !== null);
    check('重复批准没有再动钱', (await balance()) === before2 + 1234n);

    // ── ③ 人数 2:两个不同的人才够 ──────────────────────────────────────────
    await setGate(tA.id, true, { 'user.adjust': 2 });
    const before3 = await balance();
    const req3 = (await requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
      payload: adjustPayload('5.00', `${TAG}-r3-${T}`), ...who(opA1),
    }))!;
    const first = await approveRequest({ tenantId: tA.id, requestId: req3.id, ...who(opA2) });
    check('人数 2:第一个人批完仍是待审', first.status === 'PENDING' && first.approvals === 1, `${first.status}/${first.approvals}`);
    check('还差一个人时钱没动', (await balance()) === before3);
    const dupErr = await expectThrow(() => approveRequest({ tenantId: tA.id, requestId: req3.id, ...who(opA2) }));
    check('**同一人批两次只计一次**(否则一个人就能凑满 2 人)', dupErr !== null && /已批准过/.test(dupErr));
    const second = await approveRequest({ tenantId: tA.id, requestId: req3.id, ...who(opA3) });
    check('第二个不同的人批完才执行', second.status === 'APPROVED');
    check('执行后钱到账(+$5.00)', (await balance()) === before3 + 500n);

    // ── ④ requiredCount 是提交时快照,不随配置漂移 ──────────────────────────
    const req4 = (await requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
      payload: adjustPayload('1.11', `${TAG}-r4-${T}`), ...who(opA1),
    }))!;
    check('提交时快照了人数 2', req4.requiredCount === 2);
    await setGate(tA.id, true, { 'user.adjust': 1 }); // 挂起期间把门槛调低
    const after4 = await approveRequest({ tenantId: tA.id, requestId: req4.id, ...who(opA2) });
    check('**改配置不会降低在途申请的门槛**(抄六合彩 reviewersRequired 的教训)',
      after4.status === 'PENDING' && after4.required === 2, `${after4.status}/需要${after4.required}`);
    await approveRequest({ tenantId: tA.id, requestId: req4.id, ...who(opA3) });

    // ── ⑤ 去重:同一目标不许排两次队 ────────────────────────────────────────
    await setGate(tA.id, true, { 'user.adjust': 2 });
    const dedupe1 = (await requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
      payload: adjustPayload('2.00', `${TAG}-d1-${T}`), ...who(opA1),
    }))!;
    const dedupeErr = await expectThrow(() => requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
      payload: adjustPayload('3.00', `${TAG}-d2-${T}`), ...who(opA2),
    }));
    check('**同一目标已在审批中 → 第二次提交被拒**(否则两条各自批准 = 发两次)',
      dedupeErr !== null && /已在审批中/.test(dedupeErr), dedupeErr ?? '');

    const inAppr = await pendingTargets(tA.id, 'user.adjust', [player.id]);
    check('去重的**界面一半**:pendingTargets 认得出这个目标在审批中', inAppr.has(player.id));

    // ── ⑥ 过期的占位不许挡住新提交 ──────────────────────────────────────────
    await prisma.approvalRequest.update({
      where: { id: dedupe1.id },
      data: { createdAt: new Date(Date.now() - APPROVAL_EXPIRY_MS - 60_000) },
    });
    const afterExpiry = await mustNotThrow('**过期的申请不许永久占住去重键**(否则这笔业务再也提交不了审批,且零提示)', () =>
      requireApproval({
        tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
        payload: adjustPayload('4.00', `${TAG}-d3-${T}`), ...who(opA1),
      }));
    const expired = await prisma.approvalRequest.findUnique({ where: { id: dedupe1.id } });
    check('过期行被就地落成 EXPIRED 且释放了占位',
      expired?.status === 'EXPIRED' && expired?.activeDedupeKey === null, `${expired?.status}/${expired?.activeDedupeKey}`);
    const expErr = await expectThrow(() => approveRequest({ tenantId: tA.id, requestId: dedupe1.id, ...who(opA2) }));
    check('过期的申请不能再批', expErr !== null);

    // ── ⑦ EXECUTING 卡死:执行途中崩溃不许变成无期徒刑 ──────────────────────
    const stuck = afterExpiry!;
    if (!stuck) throw new Error('前一步已红,后续用例无法继续(这不是产品缺陷,是断言链依赖)');
    await prisma.approvalRequest.update({
      where: { id: stuck.id },
      data: { status: 'EXECUTING', executingAt: new Date(Date.now() - APPROVAL_EXECUTING_TIMEOUT_MS - 60_000) },
    });
    const afterStuck = await mustNotThrow('**卡在执行中超时的申请会被判为中断并释放占位**(否则不能批也不能重提)', () =>
      requireApproval({
        tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
        payload: adjustPayload('6.00', `${TAG}-d4-${T}`), ...who(opA1),
      }));
    if (afterStuck) check('**卡在执行中超时的申请会被判为中断并释放占位**(否则不能批也不能重提)', true);
    const stuckRow = await prisma.approvalRequest.findUnique({ where: { id: stuck.id } });
    check('中断的行落成 FAILED 且原因看得见',
      stuckRow?.status === 'FAILED' && /执行中断/.test(stuckRow?.failReason ?? ''), stuckRow?.failReason ?? '');

    // ── ⑧ 逐终态验占位释放(漏一种 = 那种终态永久占位) ─────────────────────
    if (!afterStuck) throw new Error('前一步已红,后续用例无法继续');
    await rejectRequest({ tenantId: tA.id, requestId: afterStuck.id, ...who(opA2), reason: 'e2e 驳回' });
    const terminals = await prisma.approvalRequest.findMany({
      where: { tenantId: tA.id, status: { in: ['APPROVED', 'REJECTED', 'EXPIRED', 'FAILED', 'CANCELLED'] } },
      select: { status: true, activeDedupeKey: true },
    });
    const kinds = new Set(terminals.map((t) => t.status));
    check('已覆盖多种终态', kinds.size >= 4, [...kinds].join('/'));
    check('**每一种终态都释放了占位**(逐条断言,不抽查)',
      terminals.every((t) => t.activeDedupeKey === null),
      `${terminals.filter((t) => t.activeDedupeKey !== null).length} 条仍占着位`);

    // ── ⑨ 挂起期间上限被调低 → 批准时按新尺子,不是提交时的 ────────────────
    await setGate(tA.id, true, { 'user.adjust': 1 });
    const bigReq = (await requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
      payload: adjustPayload('900.00', `${TAG}-big-${T}`), ...who(opA1),
    }))!;
    await updateTenantConfig(tA.id, (cfg) => { cfg.adjustLimits = { maxPerTxCents: 1000 }; }); // 上限降到 $10
    // ⚠️ `loadAdjustLimits` 有 5 秒缓存,真实的租户配置路由改完会调 invalidateAdjustLimits。
    // 这里绕过路由直接写 config,所以必须**自己补上同一步** —— 否则读到的是旧上限,
    // 断言会红在「产品没按新上限判」上,而真相是夹具没走完真实写入路径。
    // (本会话第二次栽在这类事上,上一次是 /api/track 的租户绑定。)
    invalidateAdjustLimits(tA.id);
    const beforeBig = await balance();
    const bigRes = await approveRequest({ tenantId: tA.id, requestId: bigReq.id, ...who(opA2) });
    check('**挂起期间上限调低 → 批准时按新上限判,执行失败**',
      bigRes.status === 'FAILED' && /单笔调额不得超过/.test(bigRes.failReason ?? ''), bigRes.failReason ?? bigRes.status);
    check('执行失败时一分钱没动', (await balance()) === beforeBig);
    await updateTenantConfig(tA.id, (cfg) => { delete cfg.adjustLimits; });
    invalidateAdjustLimits(tA.id);

    // ── ⑩ 挂起期间目标被别人处理掉 → 批准时 FAILED,不产生第二次放行 ────────
    const w = await requestWithdrawal({
      tenantId: tA.id, userId: player.id, usdAmount: 5_000n, feeCents: 0n, netCents: 5_000n,
      payoutCurrency: 'USDT', payoutAmount: '50', rate: 1, network: null, toAddress: null,
    });
    const wReq = (await requireApproval({
      tenantId: tA.id, actionKey: 'withdrawal.approve', targetId: w.id, ...who(opA1),
      payload: {
        transactionId: w.id, username: player.username, amountCents: '5000',
        currency: 'USD', network: null, riskFlagged: false, ackRisk: false,
      },
    }))!;
    // 另一个人在审批期间直接把这笔提现驳回了
    await rejectWithdrawal({ transactionId: w.id, tenantId: tA.id, actorLabel: 'other', isPlatform: false, reason: 'e2e' });
    const wRes = await approveRequest({ tenantId: tA.id, requestId: wReq.id, ...who(opA2) });
    check('**挂起期间提现被别人处理 → 批准时失败,且原因看得见**',
      wRes.status === 'FAILED' && /已处理/.test(wRes.failReason ?? ''), wRes.failReason ?? wRes.status);
    const wRow = await prisma.transaction.findUnique({ where: { id: w.id } });
    check('不产生第二次放行(提现仍是被驳回的终态)', wRow?.status === 'CANCELLED', wRow?.status ?? '');

    // ── ⑪ 关闸必须能解锁:在途申请一并撤销 ──────────────────────────────────
    // 夹具:此前这里靠「群发」(notification.broadcast,无目标、按内容指纹去重)撑起
    // ≥1 条在途申请。该动作已随「群发/公告免审批」整体下线(c018e154/6743c7a1),
    // 下线时漏改了这处夹具,导致关到这里已经 0 条在途、下一条断言空转(2026-09-22 发现)。
    // 改用两个不同目标的 user.adjust 申请顶上,达到同样效果:关闸时确有 ≥1 条在途可撤。
    const playerForCancel = await prisma.user.create({
      data: { tenantId: tA.id, username: `${TAG}-pc-${T}`, displayName: 'PC', passwordHash: 'x', role: 'PLAYER', status: 'ACTIVE' },
    });
    await requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
      payload: adjustPayload('7.00', `${TAG}-cancel1-${T}`), ...who(opA1),
    });
    await requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: playerForCancel.id,
      payload: { userId: playerForCancel.id, username: playerForCancel.username, currency: 'USD', amount: '8.00', opRef: `${TAG}-cancel2-${T}`, reason: 'e2e' },
      ...who(opA1),
    });

    const prevCfg = await loadApprovalConfig(tA.id);
    const nextCfg = parseApprovalConfig({ enabled: false, required: {} });
    const scope = cancelScopeOnConfigChange(prevCfg, nextCfg);
    const pendingBefore = await prisma.approvalRequest.count({ where: { tenantId: tA.id, status: 'PENDING' } });
    check('关闸前确实有在途申请(否则下一条断言空转)', pendingBefore > 0, `${pendingBefore} 条`);
    await setGate(tA.id, false);
    const cancelled = await cancelScopedRequests(tA.id, scope, 'e2e');
    check('**关闸把在途申请一并撤销**(不撤 = 关闸这条唯一自救路径自己把人锁死)',
      cancelled === pendingBefore, `撤销 ${cancelled} / 在途 ${pendingBefore}`);
    check('撤销后没有任何在途申请',
      (await prisma.approvalRequest.count({ where: { tenantId: tA.id, status: 'PENDING' } })) === 0);
    const stillHeld = await prisma.approvalRequest.count({ where: { tenantId: tA.id, activeDedupeKey: { not: null } } });
    check('撤销后占位全部释放(业务对象回到可直接操作)', stillHeld === 0, `${stillHeld} 条仍占位`);

    // ── ⑫ 防锁死 ────────────────────────────────────────────────────────────
    const approvers = await countApprovers(tA.id);
    check('数得出本租户的审批人', approvers === 3, `${approvers} 名`);
    await setGate(tA.id, true, {});
    // T14 起「还剩几个审批人」是**按动作**的一张表(批准权限长在每个动作上)。
    const afterSuspend = await approverCountsAfter(tA.id, { operatorId: opA2.id, operatorActive: false });
    check('停用一名后还剩 2 名', afterSuspend['user.adjust'] === 2, JSON.stringify(afterSuspend));
    // 改锚(2026-09-20,T15):本租户没有 `lottery.review` 持有人,而**固定开启**的那一类
    // 即使总开关关着也要判 —— 所以这一条要把那几类的人数补够,判的才是「别的类剩 2 名够不够」。
    const enoughAlwaysOn = Object.fromEntries(ALWAYS_ON_ACTION_KEYS.map((k) => [k, 2]));
    check('剩 2 名时允许减人', canReduceApprovers(await loadApprovalConfig(tA.id), { ...afterSuspend, ...enoughAlwaysOn }, enoughAlwaysOn).ok);
    // 反方向:固定开启的那一类凑不齐时,同一个改动要被拒并点名是它(不许被上面那半句盖过去)。
    const lockAlwaysOn = canReduceApprovers(await loadApprovalConfig(tA.id), { ...afterSuspend, ...Object.fromEntries(ALWAYS_ON_ACTION_KEYS.map((k) => [k, 1])) }, enoughAlwaysOn);
    check('固定开启的那一类凑不齐时同样拒(T15)', !lockAlwaysOn.ok && /六合彩封盘后作废/.test(lockAlwaysOn.reason ?? ''), lockAlwaysOn.reason ?? '');
    const afterTwo = await approverCountsAfter(tA.id, { roleId: role.id, rolePermissions: [] });
    check('**把角色的审批权拿掉 → 审批人归零**(这个入口能把租户锁死)',
      APPROVAL_ACTION_KEYS.every((k) => afterTwo[k] === 0), JSON.stringify(afterTwo));
    const blocked = canReduceApprovers(await loadApprovalConfig(tA.id), afterTwo, enoughAlwaysOn);
    check('闸开着时这个改动被拒绝,并给出自救路径',
      !blocked.ok && /关闭审批闸|调低这一类的人数|补一名/.test(blocked.reason ?? ''), blocked.reason ?? '');
    await setGate(tA.id, false);
    check('闸关着时随便减(不该拿一个没开的闸挡人事操作;固定开启的那几类除外)',
      canReduceApprovers(await loadApprovalConfig(tA.id), {
        ...Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 0])), ...enoughAlwaysOn,
      }, enoughAlwaysOn).ok);
    // T15:固定开启的那几类**不受总开关管**,闸关着时把它们减到凑不齐照样要拒 ——
    // 否则停用最后一名六合彩复核员之后,封盘后作废从此谁也批不了,而没有任何页面会提示。
    const offLock = canReduceApprovers(await loadApprovalConfig(tA.id), Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 0])), enoughAlwaysOn);
    check('闸关着时,固定开启的那几类减到凑不齐仍然被拒,并说清关总开关没用(T15)',
      !offLock.ok && /固定开启/.test(offLock.reason ?? '') && !/审批闸已开启/.test(offLock.reason ?? ''), offLock.reason ?? '');

    // ── ⑭ 隔离 ──────────────────────────────────────────────────────────────
    await setGate(tA.id, true, { 'user.adjust': 1 });
    const isoReq = (await requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
      payload: adjustPayload('1.00', `${TAG}-iso-${T}`), ...who(opA1),
    }))!;
    const crossErr = await expectThrow(() => approveRequest({ tenantId: tB.id, requestId: isoReq.id, ...who(opB) }));
    check('**别的租户批不了这条申请**', crossErr !== null && /不存在/.test(crossErr), crossErr ?? '');
    const bList = await listApprovals({ tenantId: tB.id, tab: 'inbox', operatorId: opB.id });
    check('别的租户在列表里也看不到', bList.rows.length === 0 && bList.total === 0, `看到 ${bList.rows.length} 条(总数 ${bList.total})`);

    // ── ⑮ 列表:自己提交的**不进「待我审」**,只在「我提交的」里(灰态 + 说明为什么批不了)· 角标只数能批的 ────
    // (TW5,2026-09-21 PO 定;此前是「待我审」里也列着、灰态显示。)提交人是**有权批这一类**的人
    // (opA1 持 approvals.review)—— 只有这样,「不在待我审」才是筛选真的排除了,而不是他本来就没权限看。
    const inboxOf = async (op: { id: string }) =>
      (await listApprovals({ tenantId: tA.id, tab: 'inbox', operatorId: op.id, pageSize: '100' }));
    const mineInbox = await inboxOf(opA1);
    check('**提交人的「待我审」里没有自己提交的那条**(哪怕他有权批这一类)',
      !mineInbox.rows.some((r) => r.id === isoReq.id), `待我审 ${mineInbox.rows.length} 条`);
    const mineTab = (await listApprovals({ tenantId: tA.id, tab: 'mine', operatorId: opA1.id, pageSize: '100' })).rows
      .find((r) => r.id === isoReq.id);
    check('但「我提交的」里仍看得到(隐藏会让人以为申请丢了),不能批且说明了为什么',
      mineTab !== undefined && mineTab.canApprove === false && /自己/.test(mineTab.blockedReason ?? ''), mineTab?.blockedReason ?? '不在「我提交的」里');
    const otherInbox = await inboxOf(opA2);
    const otherView = otherInbox.rows.find((r) => r.id === isoReq.id);
    check('别人的「待我审」里有这一条,且可以批', otherView?.canApprove === true);
    // 角标 / 顶栏 / 首页「待你处理」只数「我真能动手批的」= 页签条件再收窄(只要待审 · 我没批过)。
    // **不变量:角标数 = 该操作员「待我审」页签里 canApprove === true 的行数**(不是页签总条数)。
    // 为了让「页签总条数 ≠ 角标」真的出现,直接落三张场景单(目标是假的、只用来占位,用完即删):
    //   sB = opA1 提交、opA2 已批过一次、还差人(PENDING · 需 2 人)· sX = opA1 提交、执行中 · sC = opA2 提交、没人批。
    const noPermOp = await mkOp(tA.id, 'a4');   // 没有角色 = 一类都批不了
    const scenario = (kind: string, by: { id: string; email: string }, status: 'PENDING' | 'EXECUTING', approvedBy: string[]) => {
      const targetId = `${TAG}-scn-${kind}-${T}`;
      const payload = adjustPayload('1.00', targetId);
      return prisma.approvalRequest.create({
        data: {
          tenantId: tA.id, actionKey: 'user.adjust', dedupeKey: `id:${targetId}`, activeDedupeKey: `id:${targetId}`,
          payload, payloadHash: payloadHashOf(payload), targetType: 'User', targetId,
          requestedBy: by.id, requestedByLabel: by.email, approvedBy, requiredCount: 2, status,
          executingAt: status === 'EXECUTING' ? new Date() : null,
        },
      });
    };
    const sB = await scenario('b', opA1, 'PENDING', [opA2.id]);
    const sX = await scenario('x', opA1, 'EXECUTING', [opA2.id]);
    const sC = await scenario('c', opA2, 'PENDING', []);
    const badgeExpect: [string, { id: string; email: string }, number, number][] = [
      // [标签, 操作员, 页签总条数, 角标]
      ['提交人 opA1(自己提交的三张都不在页签里;只剩 opA2 提交的 sC)', opA1, 1, 1],
      ['opA2(页签 = isoReq + sB[我批过] + sX[执行中];真能批的只有 isoReq)', opA2, 3, 1],
      ['opA3(页签 = isoReq + sB + sX + sC;执行中的 sX 批不了)', opA3, 4, 3],
      ['无审批权限的 opA4', noPermOp, 0, 0],
    ];
    for (const [label, op, tabExpect, badgeExpectN] of badgeExpect) {
      const tab = await inboxOf(op);
      const actionable = tab.rows.filter((r) => r.canApprove).length;
      const badge = await pendingCountFor(tA.id, op.id);
      check(`**角标数 = 待我审页签里 canApprove 的行数**(${label})`, badge === actionable && badge === badgeExpectN && tab.total === tabExpect,
        `角标 ${badge} · 页签能批 ${actionable} · 页签总条数 ${tab.total}(期望 ${tabExpect} / ${badgeExpectN})`);
    }
    check('页签总条数与角标确实不同(否则这条不变量没有被真正区分)',
      (await inboxOf(opA2)).total !== (await pendingCountFor(tA.id, opA2.id))
      && (await inboxOf(opA3)).total !== (await pendingCountFor(tA.id, opA3.id)));
    check('无审批权限的人「待我审」是空的(不是别人的单漏给了他)', (await inboxOf(noPermOp)).total === 0);
    await prisma.approvalRequest.deleteMany({ where: { id: { in: [sB.id, sX.id, sC.id] } } });
    check('摘要里有审批人做判断需要的数字(玩家名 + 金额)',
      /\$1\.00|1\.00/.test(otherView?.summary ?? '') && (otherView?.summary ?? '').includes(player.username),
      otherView?.summary ?? '');

    // ── ⑯ 并发两人同时批:计数不许互相覆盖 ──────────────────────────────────
    // 上一条申请还挂着同一个目标的去重键 —— 先处理掉,否则这里根本提交不进去
    // (这不是产品缺陷,是去重机制在正常工作;夹具要自己让路)。
    await rejectRequest({ tenantId: tA.id, requestId: isoReq.id, ...who(opA2), reason: '让位给并发用例' });
    await setGate(tA.id, true, { 'user.adjust': 3 });
    const raceReq = (await submitApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player.id,
      payload: adjustPayload('7.00', `${TAG}-race-${T}`), ...who(opA1),
    }));
    const [rA, rB] = await Promise.allSettled([
      approveRequest({ tenantId: tA.id, requestId: raceReq.id, ...who(opA2) }),
      approveRequest({ tenantId: tA.id, requestId: raceReq.id, ...who(opA3) }),
    ]);
    const raceRow = await prisma.approvalRequest.findUnique({ where: { id: raceReq.id } });
    check('**并发批准两条都被计入**(Prisma 事务默认不锁行,不加 FOR UPDATE 会互相覆盖)',
      raceRow?.approvedBy.length === 2, `实际计入 ${raceRow?.approvedBy.length} 人(${rA.status}/${rB.status})`);
    check('人数 3 时两人还不够,仍是待审', raceRow?.status === 'PENDING', raceRow?.status ?? '');

    // ── ⑰ 留痕口径:走审批与不走审批,账本行除时间外逐字段相同 ──────────────
    // **用独立玩家**,不复用上面那个 —— 前面的用例可能留下在途申请占着去重键,
    // 而那正是去重机制在正常工作。这一段自包含,不依赖前面的收尾。
    const player2 = await prisma.user.create({
      data: { tenantId: tA.id, username: `${TAG}-p2-${T}`, displayName: 'P2', passwordHash: 'x', role: 'PLAYER', status: 'ACTIVE' },
    });
    await setGate(tA.id, false);
    const { adjustUserBalance } = await import('../src/lib/adminAdjust');
    await adjustUserBalance({
      tenantId: tA.id, userId: player2.id, currency: 'USD', amount: '3.00',
      opRef: `${TAG}-direct-${T}`, reason: '口径对照', actorLabel: opA1.email,
    });
    await setGate(tA.id, true, { 'user.adjust': 1 });
    const gatedReq = (await requireApproval({
      tenantId: tA.id, actionKey: 'user.adjust', targetId: player2.id, ...who(opA1),
      payload: {
        userId: player2.id, username: player2.username, currency: 'USD',
        amount: '3.00', opRef: `${TAG}-gated-${T}`, reason: '口径对照',
      },
    }))!;
    await approveRequest({ tenantId: tA.id, requestId: gatedReq.id, ...who(opA2) });

    const entries = await prisma.journalEntry.findMany({
      where: { tenantId: tA.id, type: 'ADJUSTMENT' },
      orderBy: { createdAt: 'desc' }, take: 2, include: { postings: true },
    });
    const metas = entries.map((e) => (e.metadata as Record<string, unknown>) ?? {});
    check('**两条路径的账本 metadata 里操作人都是提交人**(不是批准人 —— 决定金额的是他)',
      metas.every((m) => m.by === opA1.email), JSON.stringify(metas.map((m) => m.by)));
    check('两条路径的分录形状相同(报表口径不漂)',
      entries.length === 2 && entries[0].postings.length === entries[1].postings.length
      && entries[0].type === entries[1].type);

    // ── ⑱ 六合彩零回归:字段与函数原样还在 ──────────────────────────────────
    const drawCols = await prisma.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns WHERE table_name='LotteryDraw'`,
    );
    const names = drawCols.map((c) => c.column_name);
    check('**六合彩没有被并入**(reviewedBy / reviewersRequired 原样还在)',
      names.includes('reviewedBy') && names.includes('reviewersRequired'));
  } finally {
    for (const id of made) {
      const notifs = await prisma.notification.findMany({ where: { tenantId: id }, select: { id: true } });
      await prisma.notificationRead.deleteMany({ where: { notificationId: { in: notifs.map((n) => n.id) } } });
      await prisma.notification.deleteMany({ where: { tenantId: id } });
      await prisma.notificationBatch.deleteMany({ where: { tenantId: id } });
      await prisma.announcement.deleteMany({ where: { tenantId: id } });
      await prisma.approvalRequest.deleteMany({ where: { tenantId: id } });
      await prisma.rewardGrant.deleteMany({ where: { tenantId: id } });
      await prisma.transaction.deleteMany({ where: { tenantId: id } });
      await prisma.posting.deleteMany({ where: { account: { tenantId: id } } });
      await prisma.journalEntry.deleteMany({ where: { tenantId: id } });
      await prisma.account.deleteMany({ where: { tenantId: id } });
      await prisma.auditLog.deleteMany({ where: { tenantId: id } });
      await prisma.eventDispatch.deleteMany({ where: { tenantId: id } });
      await prisma.analyticsEvent.deleteMany({ where: { tenantId: id } });
      await prisma.operatorSession.deleteMany({ where: { operator: { tenantId: id } } });
      await prisma.operator.deleteMany({ where: { tenantId: id } });
      await prisma.adminRole.deleteMany({ where: { tenantId: id } });
      await prisma.user.deleteMany({ where: { tenantId: id } });
      await prisma.tenant.delete({ where: { id } }).catch(() => {});
    }
  }
  process.exitCode = failed;
}

main().finally(() => prisma.$disconnect());
