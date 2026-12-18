// 对账差错台 · 服务层 E2E(betting_test 专用)。T3 第②段 + T30(复核闸),战役「对账优化」。
//
// ── 它证明什么(T3 任务卡第 4 节「行为」1–7 + T30 任务卡第 4 节「行为」)──────────
// ① 同一 dedupeKey 去重 + 复现计数;差额变了 → 更新差额 + 时间线 + 重算严重度;
//    已关闭的单差额变了 → 自动重开;差额没变 → 只加计数。
// ② 证据型关闭:凭据不满足 → 拒绝并说明缺什么;满足 → 关闭;没有凭据来源的证据型
//    原因 → 一律拒绝。判断型原因(T30 复核闸上线后)→ 按 needsReview 走两支:
//    不需要复核 → closeException 直接关闭;需要复核 → closeException 拒绝并指向复核入口。
// ③ 严重的不可自愈细类不能被系统自愈;可自愈细类可以。
// ④ 两个并发关闭同一张单 → 恰好一个成功,另一个拿到「请刷新」。
// ⑤ 注入审计失败 → 这次迁移没有落库(状态、版本号、时间线都没变)。
// ⑥ 租户 B 用租户 A 的单号做任何迁移 → 查无此单,A 的单不变。
// ⑦ 升级任务:挂账满 90 天升严重;新严重单合并成一条;超时升级 1;任务跑两遍
//    只发一次(claim-before-send 的幂等)。
// ⑧(T30)复核闸 `reconCloseReview.closeWithReview`:总开关开/关都拦(alwaysOn)· 提交人不能批
//    自己的单 · 另一人批准 → 关闭且带差额/时间线/审计 · 复核期间差额变了 → 审批作废(FAILED)
//    · 驳回/撤销/作废/过期 → 升级任务在一轮内退回「处理中」+ 通知 + 单张同步函数幂等 ·
//    (T41)驳回**当场**退回「处理中」(审批内核 `onRejected` → `syncReviewOutcome`),不等升级任务;
//    驳回回调与升级任务 / 多路单张同步并发 → 只退回一次、时间线只一条、通知只一条 ·
//    差错复核门槛改了立即生效 · 提交成功但迁移「待复核」失败 → 孤儿审批单被撤销。
// ⑨(T38 / G1 验收 A02)关单的版本号条件单独承重:读到单后被复现(状态不变、version+1、
//    差额从门槛下变到门槛上)→ 按旧读数关单必须被拒。用行锁排队确定性地造窗口,并先断言
//    窗口真的造出来了;对照组证明被拒不是锁编排本身造成的。
//
// 全程自建租户(`trackTenant`),不碰共享夹具租户。清理面:`ReconException` /
// `ReconExceptionNote` / `ReconMatch` 都带标量 `tenantId`,`purgeTenants` 靠 DMMF
// 自动枚举带 `tenantId` 的模型 —— **不需要额外显式删除**(与本单开工指引里「没有外键、
// 要显式删」的说法不同;那条说法针对的是「没有 FK 拦不住 tenant.deleteMany」,但
// purgeTenants 的完整性不是靠 FK 拦,是靠「扫到 tenantId 列就删」,三张新表都有那一列,
// 跑完照样回查为 0——脚本末尾仍然做残留回查,不是凭这段注释就跳过验证)。
import type { Prisma, ReconException } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { _setAuditFailureForTest, AuditInjectedFailure } from '../src/lib/audit';
import {
  openOrRecur, claimException, releaseException, reassignException,
  closeException, autoClearException, reopenException,
  ReconExceptionConflictError, ReconExceptionReviewRequiredError, ReconExceptionEvidenceError,
  ReconExceptionNotFoundError, ReconExceptionError,
  type OpenOrRecurInput, type OpenOrRecurResult,
} from '../src/lib/reconExceptions';
import { closeWithReview } from '../src/lib/reconCloseReview';
import { dayCloseRequiresSecondPerson } from '../src/lib/reconExceptionSpec';
import { runReconExceptionEscalationSweep } from '../src/lib/reconExceptionEscalate';
import { syncReviewOutcome } from '../src/lib/reconExceptions';
import { approveRequest, cancelRequest, rejectRequest, sweepStale, ApprovalError } from '../src/lib/approvals';
import { updateTenantConfig } from '../src/lib/tenant';
import { runE2E, trackTenant, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

/** 跑 fn,期望它抛错;返回错误对象(没抛返回 null)。 */
async function thrown(fn: () => Promise<unknown>): Promise<Error | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e : new Error(String(e)); }
}

async function main() {
  const stamp = Date.now();
  const tenantA = await prisma.tenant.create({ data: { slug: `e2e-t3-a-${stamp}`, name: 'T3 Recon E2E A' } });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t3-b-${stamp}`, name: 'T3 Recon E2E B' } });
  trackTenant(tenantB.id);
  // ⑦ 段(升级任务)另起一个独立租户,声明提到函数作用域顶部,好让收尾的残留回查也覆盖到它。
  let tenantC: Awaited<ReturnType<typeof prisma.tenant.create>> | null = null;

  // 持 recon.manage 的操作员(租户超管:isSuper + 非空 tenantId → hasPermission 自动持有
  // 所有非平台专属键,含 recon.manage;isTenantSuper 同时为真,listTenantSupers 也能读到它)。
  const opA = await prisma.operator.create({
    data: { tenantId: tenantA.id, email: `t3-opA-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
  });
  const playerA = await prisma.user.create({
    data: { tenantId: tenantA.id, username: `t3-playerA-${stamp}`, passwordHash: 'x'.repeat(60) },
  });

  const notifCountFor = (opId: string) => prisma.notification.count({ where: { tenantId: tenantA.id, audience: 'OPERATOR', targetUserId: opId } });
  const noteCount = (exceptionId: string) => prisma.reconExceptionNote.count({ where: { exceptionId } });
  const auditCount = (action: string, targetId: string) => prisma.auditLog.count({ where: { tenantId: tenantA.id, action, targetId } });

  const baseInput = (over: Partial<OpenOrRecurInput>): OpenOrRecurInput => ({
    tenantId: tenantA.id, source: 'SYSTEM', dimension: 'D05', kind: 'amount_diff',
    dedupeKey: `dk-${stamp}-x`, oursSnapshot: { a: 1 }, theirsSnapshot: { b: 1 },
    diffMinor: 100n, diffUsdCents: 100n, diffUnit: 'USDT',
    actor: null, actorLabel: '系统',
    ...over,
  });

  try {
    // ── ① 去重 / 复现 / 差额变了 / 关闭后再变自动重开 ────────────────────────
    console.log('① 去重 · 复现 · 差额变了 · 关闭后重开');
    const orderForStatusDiff = await prisma.depositOrder.create({
      data: { tenantId: tenantA.id, userId: playerA.id, method: 'CRYPTO', channel: 'mock-crypto', requestedCurrency: 'USDT', requestedAmount: '10' },
    });
    const dk1 = `dk-${stamp}-1`;
    const in1 = baseInput({
      dimension: 'D01', kind: 'status_diff', dedupeKey: dk1, orderId: orderForStatusDiff.id,
      diffMinor: 100n, diffUsdCents: 100n, diffUnit: 'USDT',
    });
    const r1 = await openOrRecur(in1);
    check('①a 首次建单:created=true, seenCount=1', r1.created && !r1.reopened && r1.exception.seenCount === 1 && r1.exception.status === 'OPEN');

    const r2 = await openOrRecur(in1); // 同样的差额
    check('①b 差额没变:只加计数,不落时间线', !r2.created && !r2.reopened && r2.exception.seenCount === 2
      && r2.exception.diffMinor === 100n && (await noteCount(r1.exception.id)) === 1 /* 只有建单那一条 */);

    const r3 = await openOrRecur({ ...in1, diffMinor: 200n, diffUsdCents: 200n });
    check('①c 差额变了:更新差额 + 计数 + 时间线', !r3.created && !r3.reopened && r3.exception.seenCount === 3 && r3.exception.diffMinor === 200n
      && (await noteCount(r1.exception.id)) === 2);
    const notes = await prisma.reconExceptionNote.findMany({ where: { exceptionId: r1.exception.id }, orderBy: { createdAt: 'asc' } });
    check('①d 时间线记「差额 100 USDT → 200 USDT」', notes[1]?.body?.includes('100 USDT') && notes[1]?.body?.includes('200 USDT'), notes[1]?.body);

    await claimException({ tenantId: tenantA.id, exceptionId: r1.exception.id, actor: opA.id, actorLabel: 'opA' });
    await prisma.depositOrder.update({ where: { id: orderForStatusDiff.id }, data: { status: 'CREDITED' } });
    const closed1 = await closeException({
      tenantId: tenantA.id, exceptionId: r1.exception.id, reason: 'ALREADY_CREDITED', note: '已在人工入账里补上',
      actor: opA.id, actorLabel: 'opA',
    });
    check('①e 证据满足后关闭成功', closed1.status === 'CLOSED' && closed1.closeReason === 'ALREADY_CREDITED');

    const r4 = await openOrRecur({ ...in1, diffMinor: 300n, diffUsdCents: 300n });
    check('①f 已关闭的单差额又变了 → 自动重开', !r4.created && r4.reopened && r4.exception.status === 'OPEN' && r4.exception.diffMinor === 300n);
    check('①g 自动重开写了 reopened 审计', (await auditCount('recon.exception.reopened', r1.exception.id)) === 1);

    const r5 = await openOrRecur({ ...in1, diffMinor: 300n, diffUsdCents: 300n }); // 差额没再变
    check('①h 重开之后差额没再变:只加计数,不再次「重开」', !r5.created && !r5.reopened && r5.exception.seenCount === 5);

    // ── ② 证据型关闭:四种已实现的凭据核对,逐个先失败后成功 ──────────────────
    console.log('② 证据型关闭:四种凭据核对');

    // order_credited(已补入账)
    const orderB = await prisma.depositOrder.create({
      data: { tenantId: tenantA.id, userId: playerA.id, method: 'CRYPTO', channel: 'mock-crypto', requestedCurrency: 'USDT', requestedAmount: '5' },
    });
    const exOursMissing = (await openOrRecur(baseInput({
      dimension: 'D01', kind: 'ours_missing', dedupeKey: `dk-${stamp}-2`, orderId: orderB.id,
    }))).exception;
    const failCredit = await thrown(() => closeException({
      tenantId: tenantA.id, exceptionId: exOursMissing.id, reason: 'ALREADY_CREDITED', note: '核一下',
      actor: opA.id, actorLabel: 'opA',
    }));
    check('②a 订单还没入账 → 拒绝并说明「还没有入账」', failCredit instanceof ReconExceptionEvidenceError && failCredit.message.includes('还没有入账'), failCredit?.message);
    await prisma.depositOrder.update({ where: { id: orderB.id }, data: { status: 'CREDITED' } });
    const okCredit = await closeException({
      tenantId: tenantA.id, exceptionId: exOursMissing.id, reason: 'ALREADY_CREDITED', note: '已入账', actor: opA.id, actorLabel: 'opA',
    });
    check('②b 订单入账后 → 关闭成功', okCredit.status === 'CLOSED');

    // order_reversed(已冲正)
    const orderC = await prisma.depositOrder.create({
      data: { tenantId: tenantA.id, userId: playerA.id, method: 'CRYPTO', channel: 'mock-crypto', requestedCurrency: 'USDT', requestedAmount: '5' },
    });
    const exTheirsMissing = (await openOrRecur(baseInput({
      dimension: 'D01', kind: 'theirs_missing', dedupeKey: `dk-${stamp}-3`, orderId: orderC.id,
    }))).exception;
    const failReversed = await thrown(() => closeException({
      tenantId: tenantA.id, exceptionId: exTheirsMissing.id, reason: 'ALREADY_REVERSED', note: '核一下', actor: opA.id, actorLabel: 'opA',
    }));
    check('②c 订单还没冲正 → 拒绝并说明「还没有冲正」', failReversed instanceof ReconExceptionEvidenceError && failReversed.message.includes('还没有冲正'), failReversed?.message);
    await prisma.depositOrder.update({ where: { id: orderC.id }, data: { status: 'REVERSED' } });
    const okReversed = await closeException({
      tenantId: tenantA.id, exceptionId: exTheirsMissing.id, reason: 'ALREADY_REVERSED', note: '已冲正', actor: opA.id, actorLabel: 'opA',
    });
    check('②d 订单冲正后 → 关闭成功', okReversed.status === 'CLOSED');

    // withdrawal_disputed_or_settled(已转存疑出款处理)
    const wd = await prisma.transaction.create({
      data: { tenantId: tenantA.id, userId: playerA.id, type: 'WITHDRAWAL', currency: 'USD', amount: 1000n },
    });
    const exUnregOutflow = (await openOrRecur(baseInput({
      dimension: 'D02', kind: 'unregistered_outflow', dedupeKey: `dk-${stamp}-4`, withdrawalId: wd.id,
    }))).exception;
    const failDisputed = await thrown(() => closeException({
      tenantId: tenantA.id, exceptionId: exUnregOutflow.id, reason: 'MARKED_DISPUTED_PAYOUT', note: '核一下', actor: opA.id, actorLabel: 'opA',
    }));
    check('②e 提现还没存疑/结单 → 拒绝', failDisputed instanceof ReconExceptionEvidenceError && failDisputed.message.includes('不是存疑或已结单'), failDisputed?.message);
    await prisma.transaction.update({ where: { id: wd.id }, data: { payoutStatus: 'DISPUTED' } });
    const okDisputed = await closeException({
      tenantId: tenantA.id, exceptionId: exUnregOutflow.id, reason: 'MARKED_DISPUTED_PAYOUT', note: '已转存疑', actor: opA.id, actorLabel: 'opA',
    });
    check('②f 提现已存疑后 → 关闭成功', okDisputed.status === 'CLOSED');

    // recon_match_equal(已人工配对)
    const exManual = (await openOrRecur(baseInput({
      dimension: 'D01', kind: 'unidentified_inflow', dedupeKey: `dk-${stamp}-5`,
    }))).exception;
    const failMatch = await thrown(() => closeException({
      tenantId: tenantA.id, exceptionId: exManual.id, reason: 'MANUALLY_MATCHED', note: '核一下', actor: opA.id, actorLabel: 'opA',
    }));
    check('②g 还没有配对记录 → 拒绝', failMatch instanceof ReconExceptionEvidenceError && failMatch.message.includes('还没有配对记录'), failMatch?.message);
    await prisma.reconMatch.create({
      data: {
        tenantId: tenantA.id, dimension: 'D01', externalRefs: ['ext-1'], oursRefs: ['our-1'],
        shape: 'ONE_TO_ONE', by: 'MANUAL', exceptionId: exManual.id, oursAmountMinor: 500n, theirsAmountMinor: 400n, amountUnit: 'USDT',
      },
    });
    const failUnequal = await thrown(() => closeException({
      tenantId: tenantA.id, exceptionId: exManual.id, reason: 'MANUALLY_MATCHED', note: '核一下', actor: opA.id, actorLabel: 'opA',
    }));
    // T34:凭据核对从「逐条相等」改成「合计相等,或每条不等的配对都有对应的差额单」——
    // 这条配对没有挂着的差额单,所以仍然拒绝,只是话术换了(见 reconExceptionSpec.manualMatchEvidenceOk)。
    check('②h 配对记录金额不相等(且没有对应差额单)→ 拒绝', failUnequal instanceof ReconExceptionEvidenceError && failUnequal.message.includes('没有对应的差额单'), failUnequal?.message);
    await prisma.reconMatch.updateMany({ where: { tenantId: tenantA.id, exceptionId: exManual.id }, data: { theirsAmountMinor: 500n } });
    const okMatch = await closeException({
      tenantId: tenantA.id, exceptionId: exManual.id, reason: 'MANUALLY_MATCHED', note: '已配对', actor: opA.id, actorLabel: 'opA',
    });
    check('②i 配对记录金额相等后 → 关闭成功', okMatch.status === 'CLOSED');

    // 没有凭据来源的证据型原因 → 一律拒绝。
    // T12a(D-588)起「已原路退回」对它适用的两个细类一期按细类禁用、在凭据核对之前就被拒,走不到这一支了 ——
    // 这条改用另一个同样没有凭据来源的证据型原因「登记为内部划转」(去向不明的转出单)继续钉住这一支;
    // 「已原路退回」的一期禁用单独一条(②j′)。
    const exNoSource = (await openOrRecur(baseInput({
      dimension: 'D02', kind: 'unregistered_outflow', dedupeKey: `dk-${stamp}-6`,
    }))).exception;
    const failNoSource = await thrown(() => closeException({
      tenantId: tenantA.id, exceptionId: exNoSource.id, reason: 'REGISTERED_INTERNAL_TRANSFER', note: '内部划转', actor: opA.id, actorLabel: 'opA',
    }));
    check('②j 没有凭据来源的证据型原因(登记为内部划转)→ 一律拒绝', failNoSource instanceof ReconExceptionEvidenceError && failNoSource.message.includes('暂时没有凭据来源'), failNoSource?.message);
    const exRefund = (await openOrRecur(baseInput({
      dimension: 'D01', kind: 'unidentified_inflow', dedupeKey: `dk-${stamp}-6r`,
    }))).exception;
    const failRefund = await thrown(() => closeException({
      tenantId: tenantA.id, exceptionId: exRefund.id, reason: 'REFUNDED_TO_SENDER', note: '已退回', actor: opA.id, actorLabel: 'opA',
    }));
    check('②j′ 不明来款选「已原路退回」→ 一期不做原路退回,拒绝并指路认领 / 挂账 / 确认不追回(D-588)',
      failRefund instanceof ReconExceptionError && failRefund.message.includes('一期不做原路退回') && failRefund.message.includes('挂账'), failRefund?.message);

    // 判断型原因(T30 复核闸上线后,`closeException` 自身的两支 —— 完整的提交/批准复核流程
    // 在下面 ⑧ 段单独测,这里只验 `closeException` 按 `needsReview` 分岔对不对):
    // needsReview 为否(一般单 + 差额在门槛下)→ 一人即可直接关闭;
    // needsReview 为是(严重单)→ 拒绝,并指向复核入口,不在这个函数里悄悄提交审批
    //(`reconExceptions.ts` 不许 import `approvals.ts`,这条拒绝就是那条边界的可见效果)。
    const exJudg = (await openOrRecur(baseInput({
      dimension: 'D05', kind: 'amount_diff', dedupeKey: `dk-${stamp}-7`, diffMinor: 0n, diffUsdCents: 0n,
    }))).exception;
    check('②k(前置)一般严重度 + 差额 0,确认落在默认门槛($100)之下', exJudg.severity === 'NORMAL');
    const okJudgDirect = await closeException({
      tenantId: tenantA.id, exceptionId: exJudg.id, reason: 'CONFIRMED_NO_ACTION', note: '测试转账,无需处理', actor: opA.id, actorLabel: 'opA',
    });
    check('②k needsReview=否(一般单 · 差额在门槛下)→ closeException 一人直接关闭成功', okJudgDirect.status === 'CLOSED');

    const exJudgReview = (await openOrRecur(baseInput({
      dimension: 'D05', kind: 'amount_diff', dedupeKey: `dk-${stamp}-7b`, diffMinor: 0n, diffUsdCents: 0n,
    }))).exception;
    // 直接改成严重(不经过升级任务的 90 天挂账路径)—— 只为了让 needsReview 命中「严重单」这一支。
    await prisma.reconException.update({ where: { id: exJudgReview.id }, data: { severity: 'CRITICAL' } });
    const failJudgReview = await thrown(() => closeException({
      tenantId: tenantA.id, exceptionId: exJudgReview.id, reason: 'CONFIRMED_NO_ACTION', note: '严重单,需复核', actor: opA.id, actorLabel: 'opA',
    }));
    check('②k′ needsReview=是(严重单)→ closeException 拒绝并指向复核入口', failJudgReview instanceof ReconExceptionReviewRequiredError && failJudgReview.message.includes('reconCloseReview.closeWithReview'), failJudgReview?.message);

    // D-448:「确认不追回」的不追回金额不再由调用方传——服务端在关单那一刻直接取单上差额。
    // 正、负两个例子都要核:差额符号约定「正 = 平台多出,负 = 平台损失」,不追回金额与差额逐分相等。
    const exUnrecPos = (await openOrRecur(baseInput({
      dimension: 'D05', kind: 'amount_diff', dedupeKey: `dk-${stamp}-7c`, diffMinor: 3_000n, diffUsdCents: 3_000n,
    }))).exception;
    await closeException({
      tenantId: tenantA.id, exceptionId: exUnrecPos.id, reason: 'CONFIRMED_UNRECOVERABLE', note: '正差额,平台多出,确认不追回', actor: opA.id, actorLabel: 'opA',
    });
    const rowUnrecPos = await prisma.reconException.findFirst({ where: { id: exUnrecPos.id } });
    check('②k″ 正差额「确认不追回」→ 不追回金额 = 单上差额(服务端取,不是调用方传)',
      rowUnrecPos?.unrecoveredMinor === 3_000n && rowUnrecPos?.unrecoveredUsdCents === 3_000n,
      `unrecoveredMinor=${rowUnrecPos?.unrecoveredMinor} diffMinor=${rowUnrecPos?.diffMinor}`);

    const exUnrecNeg = (await openOrRecur(baseInput({
      dimension: 'D05', kind: 'amount_diff', dedupeKey: `dk-${stamp}-7d`, diffMinor: -2_000n, diffUsdCents: -2_000n,
    }))).exception;
    await closeException({
      tenantId: tenantA.id, exceptionId: exUnrecNeg.id, reason: 'CONFIRMED_UNRECOVERABLE', note: '负差额,平台损失,确认不追回', actor: opA.id, actorLabel: 'opA',
    });
    const rowUnrecNeg = await prisma.reconException.findFirst({ where: { id: exUnrecNeg.id } });
    check('②k‴ 负差额「确认不追回」→ 不追回金额 = 单上差额(负号原样保留,不是取绝对值)',
      rowUnrecNeg?.unrecoveredMinor === -2_000n && rowUnrecNeg?.unrecoveredUsdCents === -2_000n,
      `unrecoveredMinor=${rowUnrecNeg?.unrecoveredMinor} diffMinor=${rowUnrecNeg?.diffMinor}`);

    // D-448 行为 3:差额为空/为 0 的单子不许选「确认不追回」——没有可写的不追回金额,
    // 改用「确认无需处理」。
    const exUnrecEmpty = (await openOrRecur(baseInput({
      dimension: 'D05', kind: 'amount_diff', dedupeKey: `dk-${stamp}-7e`, diffMinor: 0n, diffUsdCents: 0n,
    }))).exception;
    const failUnrecEmpty = await thrown(() => closeException({
      tenantId: tenantA.id, exceptionId: exUnrecEmpty.id, reason: 'CONFIRMED_UNRECOVERABLE', note: '差额为 0,不该选这个原因', actor: opA.id, actorLabel: 'opA',
    }));
    check('②k⁗ 差额为 0 的单子选「确认不追回」→ 拒绝并指向「确认无需处理」',
      failUnrecEmpty instanceof ReconExceptionError && failUnrecEmpty.message.includes('确认无需处理'), failUnrecEmpty?.message);

    // 调用方(类型层面)已经不能再传 unrecoveredMinor/unrecoveredUsdCents 给 closeException ——
    // 这条本身就是靠 TypeScript 编译期保证的(CloseExceptionInput 不再有这两个字段),
    // 本文件若手滑传了会直接 typecheck 红,不需要再写一条运行时断言。

    // ── ③ 自愈闸:严重不可自愈细类拒绝,可自愈细类放行 ────────────────────────
    console.log('③ 自愈闸');
    const exSelfHealOk = (await openOrRecur(baseInput({
      dimension: 'D01', kind: 'status_diff', dedupeKey: `dk-${stamp}-8`,
    }))).exception;
    const healed = await autoClearException({ tenantId: tenantA.id, exceptionId: exSelfHealOk.id });
    check('③a 可自愈细类(status_diff)→ 系统自愈成功', healed.status === 'AUTO_CLEARED');

    const exSelfHealBad = (await openOrRecur(baseInput({
      dimension: 'D02', kind: 'unregistered_outflow', dedupeKey: `dk-${stamp}-9`,
    }))).exception;
    const failHeal = await thrown(() => autoClearException({ tenantId: tenantA.id, exceptionId: exSelfHealBad.id }));
    check('③b 严重不可自愈细类(unregistered_outflow)→ 拒绝自愈', failHeal instanceof ReconExceptionError && failHeal.message.includes('不允许系统自愈'), failHeal?.message);
    const stillOpen = await prisma.reconException.findUnique({ where: { id: exSelfHealBad.id } });
    check('③c 拒绝自愈后状态不变(仍 OPEN)', stillOpen?.status === 'OPEN');

    // 人工重开(原因必填)
    const reopened = await reopenException({ tenantId: tenantA.id, exceptionId: exSelfHealOk.id, actor: opA.id, actorLabel: 'opA', reason: '需要复查' });
    check('③d 人工重开(原因必填)成功', reopened.status === 'OPEN');
    const failReopenNoReason = await thrown(() => reopenException({ tenantId: tenantA.id, exceptionId: exSelfHealOk.id, actor: opA.id, actorLabel: 'opA', reason: '  ' }));
    check('③e 重开原因为空白 → 拒绝', failReopenNoReason instanceof ReconExceptionError && failReopenNoReason.message.includes('请填写重开原因'), failReopenNoReason?.message);

    // 认领 / 放弃认领(原因必填)/ 转派
    // ③h 的转派目标必须是本租户在职、持 recon.manage 的操作员(D-453,T4 返修补的校验)——
    // 专门起一个真实存在的操作员当转派目标,不能再用 'someone-else' 这种不存在的 id 断言「成功」。
    const opReassignTarget = await prisma.operator.create({
      data: { tenantId: tenantA.id, email: `t3-opReassignTarget-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
    });
    const exClaimFlow = (await openOrRecur(baseInput({ dimension: 'D05', kind: 'field_diff', dedupeKey: `dk-${stamp}-10` }))).exception;
    await claimException({ tenantId: tenantA.id, exceptionId: exClaimFlow.id, actor: opA.id, actorLabel: 'opA' });
    const failReleaseNoReason = await thrown(() => releaseException({ tenantId: tenantA.id, exceptionId: exClaimFlow.id, actor: opA.id, actorLabel: 'opA', reason: '' }));
    check('③f 放弃认领原因为空 → 拒绝', failReleaseNoReason instanceof ReconExceptionError && failReleaseNoReason.message.includes('请填写放弃认领原因'), failReleaseNoReason?.message);
    const released = await releaseException({ tenantId: tenantA.id, exceptionId: exClaimFlow.id, actor: opA.id, actorLabel: 'opA', reason: '认错人了' });
    check('③g 放弃认领(原因非空)成功', released.status === 'OPEN' && released.assigneeId === null);
    await claimException({ tenantId: tenantA.id, exceptionId: exClaimFlow.id, actor: opA.id, actorLabel: 'opA' });
    const beforeReassign = await prisma.reconException.findUniqueOrThrow({ where: { id: exClaimFlow.id } });
    const failReassignNoSuchOperator = await thrown(() => reassignException({ tenantId: tenantA.id, exceptionId: exClaimFlow.id, actor: opA.id, actorLabel: 'opA', newAssigneeId: 'someone-else' }));
    check('③h′ 转派给不存在的操作员 id → 拒绝', failReassignNoSuchOperator instanceof ReconExceptionError
      && failReassignNoSuchOperator.message.includes('转派对象必须是本租户在职、且持有「对账管理」权限的操作员'), failReassignNoSuchOperator?.message);
    const afterFailReassign = await prisma.reconException.findUniqueOrThrow({ where: { id: exClaimFlow.id } });
    check('③h′ 拒绝后 assigneeId / version 都没被改动', afterFailReassign.assigneeId === beforeReassign.assigneeId && afterFailReassign.version === beforeReassign.version,
      `${afterFailReassign.assigneeId}/${afterFailReassign.version} vs ${beforeReassign.assigneeId}/${beforeReassign.version}`);
    const reassigned = await reassignException({ tenantId: tenantA.id, exceptionId: exClaimFlow.id, actor: opA.id, actorLabel: 'opA', newAssigneeId: opReassignTarget.id });
    check('③h 转派给本租户在职且持 recon.manage 的操作员 → 成功', reassigned.assigneeId === opReassignTarget.id);

    // ── ④ 并发关闭:恰好一个成功 ──────────────────────────────────────────────
    // 单轮 Promise.allSettled 的两路未必真的撞上「同一时刻都还没提交」的窗口 ——
    // 撞不上时后发的那路会在 loadForTransition 阶段就读到 CLOSED,拿到的是「当前状态不能
    // 直接关闭」而不是版本号冲突,两者都是「没能再关一次」,但只有前者证明了版本号闸真的在
    // 拦「读的时候还没提交」这条更紧的窗口。做法抄 `scripts/e2e-withdrawal-concurrency.ts` 的
    // 既有先例(`ROUNDS` 抬高命中率,而不是信任单轮)。
    console.log('④ 并发关闭(多轮抬高真并发窗口命中率)');
    const CONC_ROUNDS = 8;
    let concAlwaysExactlyOne = true;
    let concConflictHits = 0;
    for (let i = 0; i < CONC_ROUNDS; i++) {
      const orderConc = await prisma.depositOrder.create({
        data: { tenantId: tenantA.id, userId: playerA.id, method: 'CRYPTO', channel: 'mock-crypto', requestedCurrency: 'USDT', requestedAmount: '9', status: 'CREDITED' },
      });
      const exConc = (await openOrRecur(baseInput({
        dimension: 'D01', kind: 'status_diff', dedupeKey: `dk-${stamp}-11-${i}`, orderId: orderConc.id,
      }))).exception;
      const closeCall = () => closeException({
        tenantId: tenantA.id, exceptionId: exConc.id, reason: 'ALREADY_CREDITED', note: '并发测试', actor: opA.id, actorLabel: 'opA',
      });
      const results = await Promise.allSettled([closeCall(), closeCall()]);
      const okCount = results.filter((r) => r.status === 'fulfilled').length;
      if (okCount !== 1) concAlwaysExactlyOne = false;
      if (results.some((r) => r.status === 'rejected' && (r.reason as Error) instanceof ReconExceptionConflictError)) concConflictHits++;
      const concFinal = await prisma.reconException.findUnique({ where: { id: exConc.id } });
      if (concFinal?.status !== 'CLOSED' || concFinal.version !== exConc.version + 1) concAlwaysExactlyOne = false;
    }
    check(`④a ${CONC_ROUNDS} 轮并发关闭:每一轮都恰好一个成功、单子只迁移一次`, concAlwaysExactlyOne);
    check(`④b 至少有一轮真的撞上版本号竞态,拿到「请刷新」(ReconExceptionConflictError)`, concConflictHits >= 1, `命中 ${concConflictHits}/${CONC_ROUNDS} 轮`);

    // ── ⑤ 审计注入失败 → 整个迁移回滚 ────────────────────────────────────────
    console.log('⑤ 审计注入失败回滚');
    const orderAudit = await prisma.depositOrder.create({
      data: { tenantId: tenantA.id, userId: playerA.id, method: 'CRYPTO', channel: 'mock-crypto', requestedCurrency: 'USDT', requestedAmount: '3', status: 'CREDITED' },
    });
    const exAudit = (await openOrRecur(baseInput({
      dimension: 'D01', kind: 'status_diff', dedupeKey: `dk-${stamp}-12`, orderId: orderAudit.id,
    }))).exception;
    const beforeVersion = exAudit.version;
    const beforeNotes = await noteCount(exAudit.id);
    _setAuditFailureForTest((a) => a === 'recon.exception.closed');
    const injected = await thrown(() => closeException({
      tenantId: tenantA.id, exceptionId: exAudit.id, reason: 'ALREADY_CREDITED', note: '应该回滚', actor: opA.id, actorLabel: 'opA',
    }));
    _setAuditFailureForTest(null);
    check('⑤a 注入审计失败 → 关闭抛可读错误', injected instanceof AuditInjectedFailure, injected?.message);
    const afterInject = await prisma.reconException.findUnique({ where: { id: exAudit.id } });
    check('⑤b 状态没变(仍 OPEN,不是 CLOSED)', afterInject?.status === 'OPEN');
    check('⑤c 版本号没变', afterInject?.version === beforeVersion);
    check('⑤d 时间线没多一条', (await noteCount(exAudit.id)) === beforeNotes);
    check('⑤e 没有 closed 审计', (await auditCount('recon.exception.closed', exAudit.id)) === 0);
    const closedForReal = await closeException({
      tenantId: tenantA.id, exceptionId: exAudit.id, reason: 'ALREADY_CREDITED', note: '不注入时应该成功', actor: opA.id, actorLabel: 'opA',
    });
    check('⑤f 不注入时正常关闭成功', closedForReal.status === 'CLOSED');

    // ── ⑥ 跨租户:B 动不了 A 的单 ─────────────────────────────────────────────
    console.log('⑥ 跨租户隔离');
    const exCrossTenant = (await openOrRecur(baseInput({ dimension: 'D05', kind: 'field_diff', dedupeKey: `dk-${stamp}-13` }))).exception;
    const beforeCross = await prisma.reconException.findUnique({ where: { id: exCrossTenant.id } });
    const crossErr = await thrown(() => claimException({ tenantId: tenantB.id, exceptionId: exCrossTenant.id, actor: 'op-b', actorLabel: 'opB' }));
    check('⑥a 租户 B 认领租户 A 的单 → 查无此单', crossErr instanceof ReconExceptionNotFoundError, crossErr?.message);
    const crossErr2 = await thrown(() => closeException({ tenantId: tenantB.id, exceptionId: exCrossTenant.id, reason: 'ALREADY_CREDITED', note: 'x', actor: 'op-b', actorLabel: 'opB' }));
    check('⑥b 租户 B 关闭租户 A 的单 → 查无此单', crossErr2 instanceof ReconExceptionNotFoundError, crossErr2?.message);
    const afterCross = await prisma.reconException.findUnique({ where: { id: exCrossTenant.id } });
    check('⑥c A 的单完全不变(状态、版本号)', afterCross?.status === beforeCross?.status && afterCross?.version === beforeCross?.version);

    // ── ⑦ 升级任务:挂账满 90 天 / 新严重单合并 / 超时升级 1 / 幂等 ───────────
    // **单起一个租户**(tenantC):①–③ 段在 tenantA 里留了些「本该继续算作 CRITICAL/OPEN」
    // 的单子(如 ③b 那张拒绝自愈后仍 OPEN 的 unregistered_outflow)——升级任务按整租户扫,
    // 复用 tenantA 会被那些单子顶进「新严重单」的分组统计里,首次实跑就撞见过
    // (groups=3 而不是期望的 1,多出的两组分别是被拒自愈的单与「挂账满 90 天」升级出的单
    // 各自单独成组;这不是产品代码的 bug,是本脚本的段落之间在共享租户里互相"看得见")。
    console.log('⑦ 升级任务(独立租户,避免撞见前面几段留下的 OPEN/CRITICAL 单子)');
    tenantC = await prisma.tenant.create({ data: { slug: `e2e-t3-c-${stamp}`, name: 'T3 Recon E2E C(升级任务)' } });
    trackTenant(tenantC.id);
    const tenantCId = tenantC.id;
    const opC = await prisma.operator.create({
      data: { tenantId: tenantCId, email: `t3-opC-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
    });
    const notifCountForC = (opId: string) => prisma.notification.count({ where: { tenantId: tenantCId, audience: 'OPERATOR', targetUserId: opId } });

    const now = new Date();
    const day = 24 * 3_600_000;

    // 挂账满 90 天 → 升为严重
    const parked = await prisma.reconException.create({
      data: {
        tenantId: tenantCId, source: 'SYSTEM', status: 'OPEN', severity: 'NORMAL',
        dimension: 'D08', kind: 'unidentified_inflow', dedupeKey: `dk-${stamp}-parked`,
        dueAt: new Date(now.getTime() - day), parkedSince: new Date(now.getTime() - 91 * day),
      },
    });
    // 新严重单(未告警)
    const severe1 = await prisma.reconException.create({
      data: {
        tenantId: tenantCId, source: 'SYSTEM', status: 'OPEN', severity: 'CRITICAL',
        dimension: 'D01', kind: 'ours_missing', dedupeKey: `dk-${stamp}-severe1`,
        dueAt: new Date(now.getTime() + day),
      },
    });
    const severe2 = await prisma.reconException.create({
      data: {
        tenantId: tenantCId, source: 'SYSTEM', status: 'OPEN', severity: 'CRITICAL',
        dimension: 'D01', kind: 'ours_missing', dedupeKey: `dk-${stamp}-severe2`,
        dueAt: new Date(now.getTime() + day),
      },
    });
    // 超时的单(到 dueAt,升级 1 未处理过)
    const overdue = await prisma.reconException.create({
      data: {
        tenantId: tenantCId, source: 'SYSTEM', status: 'OPEN', severity: 'CRITICAL',
        dimension: 'D02', kind: 'reorg', dedupeKey: `dk-${stamp}-overdue`,
        dueAt: new Date(now.getTime() - 60_000), notifiedAt: now, // 已经算过「新严重单」告警,只测超时升级
      },
    });

    // ⚠️ **升级任务是刻意跨租户的扫描**(登记在 `crossTenantSweeps.ts`)—— 它返回的
    // summary 数字是**整个 betting_test 库当次跑的合计**,不是只算 tenantC。`betting_test`
    // 是共用库(CLAUDE.md「并行会话」· L-142),别的会话此刻可能正好也有匹配的行,
    // 会把 summary 里的绝对值顶高。所以下面**不对 summary 的绝对值做硬性相等断言**,
    // 只用它打日志;真正判定一律改查 tenantC 自己名下的行 + 发给 opC 的站内信
    // (两者都天然带 tenantId 过滤,不受别的租户/别的会话影响)。
    const notifBefore = await notifCountForC(opC.id);
    const sweep1 = await runReconExceptionEscalationSweep(now);
    console.log(`  (本轮全库合计,仅供参考:parkedPromoted=${sweep1.parkedPromoted} newSevereGroups=${sweep1.newSevereGroupsNotified}/${sweep1.newSevereExceptionsNotified} escalation1=${sweep1.escalation1Notified})`);
    const parkedAfter = await prisma.reconException.findUnique({ where: { id: parked.id } });
    check('⑦a/b 挂账满 90 天 → tenantC 里这张单的严重度已改为 CRITICAL', parkedAfter?.severity === 'CRITICAL');

    // D01 维度的两张新严重单(severe1+severe2)应该合并成**一条**站内信,不是两条;
    // D08 维度(刚被升为严重的 parked)另外单独一条 —— 按 (租户,维度) 分组是设计本身,
    // 不是「全租户只该有一条」。逐条核对站内信正文,而不是信全局计数。
    const notifsAfter1 = await prisma.notification.findMany({
      where: { tenantId: tenantCId, audience: 'OPERATOR', targetUserId: opC.id }, orderBy: { createdAt: 'asc' },
    });
    const d01Notifs = notifsAfter1.filter((n) => n.body.includes('D01') && n.body.includes('新增'));
    check('⑦c D01 维度(severe1+severe2)合并成恰好一条通知,写着「新增 2 张」',
      d01Notifs.length === 1 && d01Notifs[0].body.includes('2 张'), d01Notifs.map((n) => n.body).join(' | '));
    const d08Notifs = notifsAfter1.filter((n) => n.body.includes('D08') && n.body.includes('新增'));
    check('⑦c′ D08 维度(挂账升级出的 parked)单独成一条通知,写着「新增 1 张」',
      d08Notifs.length === 1 && d08Notifs[0].body.includes('1 张'), d08Notifs.map((n) => n.body).join(' | '));
    const [severe1After, severe2After] = await Promise.all([
      prisma.reconException.findUnique({ where: { id: severe1.id } }),
      prisma.reconException.findUnique({ where: { id: severe2.id } }),
    ]);
    check('⑦c″ severe1 / severe2 的 notifiedAt 都已经写上(证明两张单都被这一条通知带到了)',
      !!severe1After?.notifiedAt && !!severe2After?.notifiedAt);

    check('⑦d 超时单升级 1(至少发生过一次,全库合计不作硬断言)', sweep1.escalation1Notified >= 1, `全库合计 ${sweep1.escalation1Notified}`);
    const overdueAfter = await prisma.reconException.findUnique({ where: { id: overdue.id } });
    check('⑦e 超时单 escalationLevel 已置 1', overdueAfter?.escalationLevel === 1);
    const notifAfter1 = await notifCountForC(opC.id);
    check('⑦f 站内信真的发出去了(持 recon.manage 的操作员收到通知)', notifAfter1 > notifBefore, `${notifBefore} → ${notifAfter1}`);

    // 再跑一遍(幂等):tenantC 名下不该再多任何一条站内信,也不该再有任何一行的
    // notifiedAt / escalationLevel / severity 被再次改动(全库合计不作硬断言,理由同上)。
    const sweep2 = await runReconExceptionEscalationSweep(new Date(now.getTime() + 1000));
    console.log(`  (本轮全库合计,仅供参考:parkedPromoted=${sweep2.parkedPromoted} newSevereGroups=${sweep2.newSevereGroupsNotified} escalation1=${sweep2.escalation1Notified})`);
    const notifAfter2 = await notifCountForC(opC.id);
    check('⑦g/h/i 再跑一遍:tenantC 站内信数量没有再增加(两轮只发一次)', notifAfter2 === notifAfter1, `${notifAfter1} → ${notifAfter2}`);
    const [parkedAfter2, overdueAfter2] = await Promise.all([
      prisma.reconException.findUnique({ where: { id: parked.id } }),
      prisma.reconException.findUnique({ where: { id: overdue.id } }),
    ]);
    check('⑦g′ 再跑一遍:parked 的严重度还是 CRITICAL(没有被第二次"升级")', parkedAfter2?.severity === 'CRITICAL');
    check('⑦i′ 再跑一遍:overdue 的 escalationLevel 还是 1(没有被第二次升级)', overdueAfter2?.escalationLevel === 1);

    // 并发两轮同时跑,同样只发一次(claim-before-send 的并发形态)——判定同样落在
    // tenantC 自己的行与 opC 的站内信计数上,不看全库合计。
    const severe3 = await prisma.reconException.create({
      data: {
        tenantId: tenantCId, source: 'SYSTEM', status: 'OPEN', severity: 'CRITICAL',
        dimension: 'D04', kind: 'token_frozen', dedupeKey: `dk-${stamp}-severe3`,
        dueAt: new Date(now.getTime() + day),
      },
    });
    const notifBeforeConc = await notifCountForC(opC.id);
    const concSweeps = await Promise.all([
      runReconExceptionEscalationSweep(new Date(now.getTime() + 2000)),
      runReconExceptionEscalationSweep(new Date(now.getTime() + 2000)),
    ]);
    console.log(`  (本轮全库合计,仅供参考:newSevereGroups=${concSweeps[0].newSevereGroupsNotified}+${concSweeps[1].newSevereGroupsNotified})`);
    const severe3After = await prisma.reconException.findUnique({ where: { id: severe3.id } });
    check('⑦k severe3 的 notifiedAt 已经写上(两轮并发里被其中一轮抢到)', !!severe3After?.notifiedAt);
    const notifAfterConc = await notifCountForC(opC.id);
    check('⑦l 并发两轮只多一条站内信(claim-before-send 生效,不重复发)', notifAfterConc === notifBeforeConc + 1, `${notifBeforeConc} → ${notifAfterConc}`);

    // ── ⑧ 复核闸(T30):closeWithReview 全流程 ─────────────────────────────────
    console.log('⑧ 复核闸(T30):提交 · 批准 · 驳回/撤销/过期/失败 · 差额指纹 · 门槛热生效 · 孤儿审批');
    // 另一个持 recon.manage + approvals.review 的操作员(租户超管同 opA,但是不同的人)——
    // 「提交人不能批自己的单」要有一个真的不是提交人的批准人才测得出来。
    const opA2 = await prisma.operator.create({
      data: { tenantId: tenantA.id, email: `t3-opA2-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
    });
    const reviewNoteCount = (exceptionId: string) => prisma.reconExceptionNote.count({ where: { exceptionId } });

    // ⑧a/b 总开关**关着**时提交:`recon.exceptionClose` 是 alwaysOn,不读总开关,照样要复核。
    await updateTenantConfig(tenantA.id, (cfg) => { cfg.approvals = { enabled: false, required: {} }; });
    const exReview1 = (await openOrRecur(baseInput({
      dimension: 'D06', kind: 'balance_down', dedupeKey: `dk-${stamp}-r1`,
    }))).exception;
    const submit1 = await closeWithReview({
      tenantId: tenantA.id, exceptionId: exReview1.id, reason: 'REGISTERED_MERCHANT_WITHDRAWAL',
      note: '登记为商户出金', actor: opA.id, actorLabel: 'opA',
    });
    check('⑧a 总开关关着,alwaysOn 动作仍然要求复核(closedDirectly=false)', submit1.closedDirectly === false && submit1.exception.status === 'PENDING_REVIEW');
    check('⑧b 单子记下了这张审批单的 id', !!submit1.exception.reviewApprovalId);
    const reviewApprovalId1 = submit1.exception.reviewApprovalId!;

    // ⑧c 提交人不能批自己的单
    const selfApprove = await thrown(() => approveRequest({
      tenantId: tenantA.id, requestId: reviewApprovalId1, operatorId: opA.id, operatorLabel: 'opA',
    }));
    check('⑧c 提交人不能批准自己提交的复核', selfApprove instanceof ApprovalError && selfApprove.message.includes('不能批准自己提交的申请'), selfApprove?.message);

    // ⑧d 另一个人批准 → 关闭,带差额 / 时间线 / 审计
    const notesBefore1 = await reviewNoteCount(exReview1.id);
    const decide1 = await approveRequest({ tenantId: tenantA.id, requestId: reviewApprovalId1, operatorId: opA2.id, operatorLabel: 'opA2' });
    check('⑧d 另一人批准 → APPROVED', decide1.status === 'APPROVED');
    const closedReview1 = await prisma.reconException.findUnique({ where: { id: exReview1.id } });
    check('⑧e 单子真的关了,且差额没被复核流程改动', closedReview1?.status === 'CLOSED' && closedReview1.closeReason === 'REGISTERED_MERCHANT_WITHDRAWAL'
      && closedReview1.diffMinor === exReview1.diffMinor);
    check('⑧f 时间线多了记录(提交复核 + 关闭)', (await reviewNoteCount(exReview1.id)) > notesBefore1);
    check('⑧g 落了关闭审计', (await auditCount('recon.exception.closed', exReview1.id)) === 1);

    // ⑧h 总开关**开着**时提交(同一 alwaysOn 动作,应该行为一致 —— 不因总开关状态而变)
    await updateTenantConfig(tenantA.id, (cfg) => { cfg.approvals = { enabled: true, required: {} }; });
    const exReview2 = (await openOrRecur(baseInput({
      dimension: 'D06', kind: 'balance_down', dedupeKey: `dk-${stamp}-r2`,
    }))).exception;
    const submit2 = await closeWithReview({
      tenantId: tenantA.id, exceptionId: exReview2.id, reason: 'REGISTERED_MERCHANT_WITHDRAWAL',
      note: '登记为商户出金', actor: opA.id, actorLabel: 'opA',
    });
    check('⑧h 总开关开着,同一动作同样要求复核(与关着时行为一致)', submit2.closedDirectly === false && submit2.exception.status === 'PENDING_REVIEW');
    await approveRequest({ tenantId: tenantA.id, requestId: submit2.exception.reviewApprovalId!, operatorId: opA2.id, operatorLabel: 'opA2' });
    const closedReview2 = await prisma.reconException.findUnique({ where: { id: exReview2.id } });
    check('⑧h′ 批准后同样关闭', closedReview2?.status === 'CLOSED');

    // ⑧i 差错复核门槛改了立即生效:同一档「确认不追回」,门槛在上/在下两个结果不一样
    const exThreshA = (await openOrRecur(baseInput({
      dimension: 'D01', kind: 'status_diff', dedupeKey: `dk-${stamp}-thA`, diffMinor: 5_000n, diffUsdCents: 5_000n,
    }))).exception;
    check('⑧i(前置)一般严重度($50 差额)', exThreshA.severity === 'NORMAL');
    // D-448:不再传 unrecoveredMinor/unrecoveredUsdCents——服务端会自己按单上差额写。
    const closeThreshA = await closeWithReview({
      tenantId: tenantA.id, exceptionId: exThreshA.id, reason: 'CONFIRMED_UNRECOVERABLE', note: '默认门槛 $100 之下',
      actor: opA.id, actorLabel: 'opA',
    });
    check('⑧i 默认门槛 $100 下,$50 差额一般单 → 一人直接关闭', closeThreshA.closedDirectly === true && closeThreshA.exception.status === 'CLOSED');
    check('⑧i′ 一人直接关闭路径下,不追回金额同样 = 单上差额', closeThreshA.exception.unrecoveredMinor === 5_000n && closeThreshA.exception.unrecoveredUsdCents === 5_000n);

    await updateTenantConfig(tenantA.id, (cfg) => { cfg.recon = { reviewThresholdUsd: 10 }; }); // 门槛降到 $10
    const exThreshB = (await openOrRecur(baseInput({
      dimension: 'D01', kind: 'status_diff', dedupeKey: `dk-${stamp}-thB`, diffMinor: 5_000n, diffUsdCents: 5_000n,
    }))).exception;
    const closeThreshB = await closeWithReview({
      tenantId: tenantA.id, exceptionId: exThreshB.id, reason: 'CONFIRMED_UNRECOVERABLE', note: '门槛降到 $10 之后,同样 $50 差额',
      actor: opA.id, actorLabel: 'opA',
    });
    check('⑧j 门槛改成 $10 立即生效,同样 $50 差额这次要复核', closeThreshB.closedDirectly === false && closeThreshB.exception.status === 'PENDING_REVIEW');
    await updateTenantConfig(tenantA.id, (cfg) => { delete cfg.recon; }); // 还原默认门槛,别影响后面的用例
    await approveRequest({ tenantId: tenantA.id, requestId: closeThreshB.exception.reviewApprovalId!, operatorId: opA2.id, operatorLabel: 'opA2' }); // 收尾,不留在途单
    const closedThreshB = await prisma.reconException.findUnique({ where: { id: exThreshB.id } });
    check('⑧j′ 复核批准路径下,不追回金额 = 批准执行那一刻单上的差额(不是提交时快照)',
      closedThreshB?.unrecoveredMinor === 5_000n && closedThreshB?.unrecoveredUsdCents === 5_000n);

    // ⑧k 复核期间差额变了 → 批准时指纹不符,审批作废(FAILED),单子不关、差额保持"变了之后"那个值
    const exDiffChange = (await openOrRecur(baseInput({
      dimension: 'D05', kind: 'amount_diff', dedupeKey: `dk-${stamp}-diffchg`, diffMinor: 0n, diffUsdCents: 0n,
    }))).exception;
    await prisma.reconException.update({ where: { id: exDiffChange.id }, data: { severity: 'CRITICAL' } }); // 逼 needsReview=是
    const submitDiffChange = await closeWithReview({
      tenantId: tenantA.id, exceptionId: exDiffChange.id, reason: 'CONFIRMED_NO_ACTION', note: '严重单,需复核',
      actor: opA.id, actorLabel: 'opA',
    });
    check('⑧k(前置)提交成功,进入待复核', submitDiffChange.closedDirectly === false);
    // 模拟「复核期间世界变了」:直接改差额(正常路径是 openOrRecur 复现时改的,这里为了不依赖
    // 复现改状态机,直接改这一列 —— 判定只看差额三字段,见 `reconExceptionDiffFingerprint`)。
    await prisma.reconException.update({ where: { id: exDiffChange.id }, data: { diffMinor: 500n, diffUsdCents: 500n } });
    const decideDiffChange = await approveRequest({
      tenantId: tenantA.id, requestId: submitDiffChange.exception.reviewApprovalId!, operatorId: opA2.id, operatorLabel: 'opA2',
    });
    check('⑧k 批准时指纹不符 → FAILED(不是 APPROVED)', decideDiffChange.status === 'FAILED' && (decideDiffChange.failReason ?? '').includes('已被修改'), decideDiffChange.failReason);
    const afterDiffChange = await prisma.reconException.findUnique({ where: { id: exDiffChange.id } });
    check('⑧k′ 单子没有被关闭,仍是待复核(等升级任务把它退回处理中)', afterDiffChange?.status === 'PENDING_REVIEW');

    // ⑧l 升级任务在一轮内把「驳回/撤销/过期/失败」都同步回「处理中」,并通知提交人,
    //    单张同步函数 `syncReviewOutcome` 幂等(再调一次不重复发)。四种结局各起一张单。
    const mkReviewException = (tag: string) => openOrRecur(baseInput({
      dimension: 'D06', kind: 'balance_down', dedupeKey: `dk-${stamp}-${tag}`,
    })).then((r) => r.exception);
    const submitReview = (exceptionId: string) => closeWithReview({
      tenantId: tenantA.id, exceptionId, reason: 'REGISTERED_MERCHANT_WITHDRAWAL', note: '登记为商户出金',
      actor: opA.id, actorLabel: 'opA',
    });

    // 驳回(T41:驳回**当场**退回处理中 —— 审批内核驳回落库后调 `recon.exceptionClose.onRejected`,不等升级任务)
    const exRejected = await mkReviewException('rej');
    const submitRejected = await submitReview(exRejected.id);
    const notifBeforeReject = await notifCountFor(opA.id);
    await rejectRequest({ tenantId: tenantA.id, requestId: submitRejected.exception.reviewApprovalId!, operatorId: opA2.id, operatorLabel: 'opA2', reason: '不同意这个口径' });
    const rejNow = await prisma.reconException.findUnique({ where: { id: exRejected.id } });
    const rejNowNotes = await prisma.reconExceptionNote.findMany({ where: { tenantId: tenantA.id, exceptionId: exRejected.id }, select: { body: true } });
    check('⑧l-驳回(T41)驳回当场就退回处理中(CLAIMED),没等升级任务', rejNow?.status === 'CLAIMED', rejNow?.status);
    check('⑧l-驳回(T41)时间线当场有一条带驳回原因的「复核未通过,退回处理中」',
      rejNowNotes.filter((n) => n.body === '复核未通过,退回处理中:不同意这个口径').length === 1, JSON.stringify(rejNowNotes.map((n) => n.body)));
    check('⑧l-驳回(T41)当场给提交人发了一条「复核未通过」站内信', (await notifCountFor(opA.id)) === notifBeforeReject + 1);

    // 撤销(提交人自己撤)
    const exCancelled = await mkReviewException('cxl');
    const submitCancelled = await submitReview(exCancelled.id);
    await cancelRequest({ tenantId: tenantA.id, requestId: submitCancelled.exception.reviewApprovalId!, operatorId: opA.id, operatorLabel: 'opA' });

    // 过期(把 createdAt 直接改到 7 天前,再借 sweepStale 把它判成 EXPIRED —— 不真的等 7 天)
    const exExpired = await mkReviewException('exp');
    const submitExpired = await submitReview(exExpired.id);
    await prisma.approvalRequest.update({
      where: { id: submitExpired.exception.reviewApprovalId! }, data: { createdAt: new Date(Date.now() - 8 * 24 * 3_600_000) },
    });
    await sweepStale(tenantA.id);
    const expiredRow = await prisma.approvalRequest.findUnique({ where: { id: submitExpired.exception.reviewApprovalId! } });
    check('⑧l(前置)过期用例的审批单真的已经落成 EXPIRED', expiredRow?.status === 'EXPIRED', expiredRow?.status);

    // 执行失败(复用 ⑧k 那张:批准已经拿到 FAILED 结局的单)
    const exFailed = exDiffChange;

    const notifBeforeReviewCount = await notifCountFor(opA.id); // opA 是四张单唯一的提交人,合并数一次
    const sweepReview1 = await runReconExceptionEscalationSweep(new Date());
    console.log(`  (本轮全库合计,仅供参考:reviewReturnedToProcessing=${sweepReview1.reviewReturnedToProcessing})`);
    const [rejAfter, cxlAfter, expAfter, failAfter] = await Promise.all([
      prisma.reconException.findUnique({ where: { id: exRejected.id } }),
      prisma.reconException.findUnique({ where: { id: exCancelled.id } }),
      prisma.reconException.findUnique({ where: { id: exExpired.id } }),
      prisma.reconException.findUnique({ where: { id: exFailed.id } }),
    ]);
    check('⑧l-驳回 一轮内退回处理中(CLAIMED)', rejAfter?.status === 'CLAIMED', rejAfter?.status);
    check('⑧l-撤销 一轮内退回处理中(CLAIMED)', cxlAfter?.status === 'CLAIMED', cxlAfter?.status);
    check('⑧l-过期 一轮内退回处理中(CLAIMED)', expAfter?.status === 'CLAIMED', expAfter?.status);
    check('⑧l-失败 一轮内退回处理中(CLAIMED)', failAfter?.status === 'CLAIMED', failAfter?.status);
    check('⑧l-驳回 退回时指派给了提交人(没有别的认领人时的兜底)', rejAfter?.assigneeId === opA.id);
    const notifAfterReview = await notifCountFor(opA.id);
    // T41:驳回那张在驳回当场已经发过(上面单独断言),升级任务这一轮只补撤销 / 过期 / 失败三张。
    check('⑧l 撤销 / 过期 / 失败三张每张都发了一条「复核未通过」站内信给提交人(opA)', notifAfterReview >= notifBeforeReviewCount + 3, `${notifBeforeReviewCount} → ${notifAfterReview}`);

    // 幂等:单张同步函数 `syncReviewOutcome` 再调一次,不该再发通知、不该再改状态
    const notifBeforeIdem = await notifCountFor(opA.id);
    const idemAgain = await syncReviewOutcome(tenantA.id, exRejected.id);
    check('⑧m syncReviewOutcome 幂等:同一张单再调一次返回 false(已经同步过)', idemAgain === false);
    const notifAfterIdem = await notifCountFor(opA.id);
    check('⑧m′ 幂等调用没有再发通知', notifAfterIdem === notifBeforeIdem, `${notifBeforeIdem} → ${notifAfterIdem}`);
    // 再跑一轮升级任务(而不是只调单张同步),同样验证不重复处理这四张单
    const sweepReview2 = await runReconExceptionEscalationSweep(new Date());
    console.log(`  (本轮全库合计,仅供参考:reviewReturnedToProcessing=${sweepReview2.reviewReturnedToProcessing})`);
    const rejAfter2 = await prisma.reconException.findUnique({ where: { id: exRejected.id } });
    check('⑧n 再跑一轮升级任务:已同步过的单不再变化(仍是 CLAIMED,不是被第二次处理坏)', rejAfter2?.status === 'CLAIMED' && rejAfter2.reviewApprovalId === rejAfter?.reviewApprovalId);

    // ⑧p(T41)驳回回调与升级任务 / 多路单张同步**并发** → 只退回一次:时间线「复核未通过」只一条、站内信只一条。
    //    两段:a 驳回(内核回调里调 `syncReviewOutcome`)与三路单张同步同时起跑(升级任务第 5 步逐张调的就是它 ——
    //    这里不跑整轮升级任务:那一轮扫全库,共享测试库上会碰别的会话的单);
    //    b 审批单已是 REJECTED(模拟回调还没跑到)时五路单张同步同时起跑 → 恰好一路返回 true。
    for (const tag of ['conc-a', 'conc-b'] as const) {
      const exC = await mkReviewException(tag);
      const subC = await submitReview(exC.id);
      const reqId = subC.exception.reviewApprovalId!;
      const nBefore = await notifCountFor(opA.id);
      let trues = 0;
      if (tag === 'conc-a') {
        const rs = await Promise.all([
          rejectRequest({ tenantId: tenantA.id, requestId: reqId, operatorId: opA2.id, operatorLabel: 'opA2', reason: '并发驳回' }).then(() => false),
          syncReviewOutcome(tenantA.id, exC.id), syncReviewOutcome(tenantA.id, exC.id), syncReviewOutcome(tenantA.id, exC.id),
        ]);
        trues = rs.filter(Boolean).length;
        check('⑧p-a 三路单张同步里至多一路返回 true(驳回回调先赶上的话是 0 路)', trues <= 1, String(trues));
      } else {
        await prisma.approvalRequest.update({ where: { id: reqId }, data: { status: 'REJECTED', failReason: '并发驳回', activeDedupeKey: null, resolvedAt: new Date() } });
        const rs = await Promise.all(Array.from({ length: 5 }, () => syncReviewOutcome(tenantA.id, exC.id)));
        trues = rs.filter(Boolean).length;
        check('⑧p-b 五路单张同步并发:恰好一路返回 true', trues === 1, String(trues));
      }
      const after = await prisma.reconException.findUnique({ where: { id: exC.id } });
      const notes = await prisma.reconExceptionNote.findMany({ where: { tenantId: tenantA.id, exceptionId: exC.id }, select: { body: true } });
      const returned = notes.filter((n) => n.body.startsWith('复核未通过,退回处理中'));
      check(`⑧p-${tag.slice(-1)} 并发后单子是处理中(CLAIMED)`, after?.status === 'CLAIMED', after?.status);
      check(`⑧p-${tag.slice(-1)} 并发后时间线「复核未通过」只一条`, returned.length === 1, JSON.stringify(returned.map((n) => n.body)));
      check(`⑧p-${tag.slice(-1)} 并发后站内信只一条`, (await notifCountFor(opA.id)) === nBefore + 1, `${nBefore} → ${await notifCountFor(opA.id)}`);
    }

    // ⑧o 提交成功但迁移「待复核」失败 → 孤儿审批单被撤销。
    // ⚠️ **指挥官第二轮返修(D-448 之后的假绿返修)**:原写法手工重放 `closeWithReview` 内部
    // 的三步(`requireApproval` → 抢先挪走状态 → `markPendingReview` → 测试自己调
    // `cancelRequest`),而**测试自己调了 `cancelRequest`**——不管 `closeWithReview` 的 catch 块
    // 在不在,这条都会绿,它测的是 `cancelRequest` 本身能撤单,不是「`closeWithReview` 失败时
    // 会撤单」(指挥官拿 `if (false) await cancelRequest(...)` 证伪过,原写法真的全绿)。
    // 改成**真调 `closeWithReview`**:用仓库已有的审计注入开关(⑤段先例)让 `markPendingReview`
    // 内部那次 `writeAudit('recon.exception.review_requested')` 失败 → 整个迁移事务回滚 →
    // `closeWithReview` 的 catch 块接住这个错误、调用它自己的 `cancelRequest`、再把错误原样
    // 抛出。断言只看外部可观察的结果(`closeWithReview` 抛错 + 审批单变 CANCELLED + 差错单
    // 完全没变),不再手工替被测代码把该做的事做一遍。
    const exOrphan = (await openOrRecur(baseInput({
      dimension: 'D06', kind: 'balance_down', dedupeKey: `dk-${stamp}-orphan`,
    }))).exception;
    const orphanBefore = { status: exOrphan.status, version: exOrphan.version, reviewApprovalId: exOrphan.reviewApprovalId };
    _setAuditFailureForTest((a) => a === 'recon.exception.review_requested');
    const orphanErr = await thrown(() => closeWithReview({
      tenantId: tenantA.id, exceptionId: exOrphan.id, reason: 'REGISTERED_MERCHANT_WITHDRAWAL',
      note: '登记为商户出金(注入审计失败,验证孤儿审批单被撤销)', actor: opA.id, actorLabel: 'opA',
    }));
    _setAuditFailureForTest(null);
    check('⑧o closeWithReview 在 markPendingReview 失败时抛错', orphanErr instanceof AuditInjectedFailure, orphanErr?.message);
    const orphanRequestAfter = await prisma.approvalRequest.findFirst({
      where: { tenantId: tenantA.id, actionKey: 'recon.exceptionClose', targetId: exOrphan.id },
      orderBy: { createdAt: 'desc' },
    });
    check('⑧p closeWithReview 内部真的调用了 cancelRequest:审批单落 CANCELLED,没有留下孤儿', orphanRequestAfter?.status === 'CANCELLED', orphanRequestAfter?.status);
    const orphanAfter = await prisma.reconException.findUnique({ where: { id: exOrphan.id } });
    check('⑧q 迁移整体回滚:差错单状态 / 版本号 / reviewApprovalId 都与调用前相同',
      orphanAfter?.status === orphanBefore.status && orphanAfter?.version === orphanBefore.version && orphanAfter?.reviewApprovalId === orphanBefore.reviewApprovalId,
      `${orphanBefore.status}/${orphanBefore.version}/${orphanBefore.reviewApprovalId} → ${orphanAfter?.status}/${orphanAfter?.version}/${orphanAfter?.reviewApprovalId}`);

    // ⑧s dayCloseRequiresSecondPerson(§4.2 末条,T22 预建):总开关开 → 要双人;关 → 允许一人
    check('⑧s 总开关开着 → 日终确认要双人', dayCloseRequiresSecondPerson({ enabled: true }) === true);
    check('⑧s′ 总开关关着 → 允许一人(照顾单人运营租户)', dayCloseRequiresSecondPerson({ enabled: false }) === false);

    // ── ⑨ 关单的版本号条件单独承重(T38 / G1 验收 A02)─────────────────────────
    // 场景:运营读到单时差额 $50(门槛 $100 之下,一人可关);读后、写前,下一轮对账复现把差额
    // 改成 $500 —— 状态没变(仍 OPEN),只有 `version` +1。此时按旧读数关单必须被拒;否则一个人
    // 就按旧的 $50 把一张本该两人复核的 $500 单关掉了(不追回金额还按 $50 记)。
    // 这个窗口里 `status` 条件拦不住(状态没变),只有 `version` 条件拦得住 —— ④ 段的并发关单
    // 两个条件互为备份,单拆 `version` 不会红(验收证伪 fz-A02-version 仍绿),本段补的就是这一刀。
    //
    // **怎么确定性地造出窗口(不靠并发碰运气)**:用 Postgres 行锁排队。
    //   1. 测试开一个事务 H,在 H 里跑复现(`openOrRecur({ tx })`)把差额改大、version+1,**先不提交**
    //      —— 这一行的行锁被 H 占着,别的连接此时读到的仍是提交前的旧版本(读已提交隔离)。
    //   2. 发起 `closeException`(不 await)。它在自己的事务里读单 → 读到旧版本($50、旧 version)
    //      → 门槛判定按 $50 放行 → 走到 `applyClose` 的条件更新,**被 H 的行锁挡住排队**。
    //   3. 轮询 `pg_stat_activity`,**直到看见一条被 H 挡住的 `UPDATE "ReconException"`** 才往下走
    //      —— 这是条件等待,不是 sleep:看到它就证明关单已经拿着旧读数走到了写那一步。
    //   4. 提交 H。Postgres 对排队中的 UPDATE 用新版本行重评 WHERE:status 仍匹配,version 不匹配
    //      → 0 行 → `ReconExceptionConflictError`。若只剩 status 条件,这里会按旧读数关单成功。
    // 对照组(⑨c):同样的锁编排,但 H 只锁行、不复现 → 关单照常成功。证明被拒来自「复现改了
    // 版本号」,而不是锁编排本身。
    console.log('⑨ 关单版本号条件:读后写前被复现(状态不变、差额变大)→ 按旧读数关单必须被拒');
    const threshold9Cents = 10_000n; // 默认差错复核门槛 $100(⑧j 已把租户配置还原为默认)
    const small9 = 5_000n; // $50,门槛之下
    const large9 = 50_000n; // $500,门槛之上
    const in9 = (dedupeKey: string, diff: bigint, tx?: Prisma.TransactionClient) => baseInput({
      dimension: 'D01', kind: 'status_diff', dedupeKey, diffMinor: diff, diffUsdCents: diff, ...(tx ? { tx } : {}),
    });
    const close9 = (exceptionId: string, note: string) => closeException({
      tenantId: tenantA.id, exceptionId, reason: 'CONFIRMED_UNRECOVERABLE', note, actor: opA.id, actorLabel: 'opA',
    });

    /**
     * 锁编排:事务 H 里先跑 `inHolder`(占住这一行的行锁、不提交),再发起关单,等到关单的
     * UPDATE 确实被 H 挡住,才提交 H。返回关单的结果与「是否观测到被挡住」。
     */
    type CloseOutcome = { ok: true; row: ReconException } | { ok: false; err: Error };
    const runLockedWindow = async (
      exceptionId: string, inHolder: (tx: Prisma.TransactionClient) => Promise<void>,
    ): Promise<{ outcome: CloseOutcome | null; blockedSeen: boolean }> => {
      let closeOutcome: CloseOutcome | null = null;
      const settled = () => closeOutcome !== null;
      let closePromise: Promise<void> | null = null;
      let blockedSeen = false;
      await prisma.$transaction(async (tx) => {
        await inHolder(tx);
        const [{ pid: holderPid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        closePromise = close9(exceptionId, '按旧读数关单(⑨)').then(
          (row) => { closeOutcome = { ok: true, row }; },
          (e: unknown) => { closeOutcome = { ok: false, err: e instanceof Error ? e : new Error(String(e)) }; },
        );
        const deadline = Date.now() + 10_000;
        while (!blockedSeen && !settled() && Date.now() < deadline) {
          const [{ n }] = await prisma.$queryRaw<Array<{ n: bigint }>>`
            SELECT count(*) AS n FROM pg_stat_activity
            WHERE ${holderPid}::int = ANY(pg_blocking_pids(pid))
              AND query LIKE 'UPDATE %"ReconException"%'`;
          if (n > 0n) blockedSeen = true;
          else await new Promise((r) => setTimeout(r, 20));
        }
      }, { timeout: 20_000 });
      await closePromise;
      return { outcome: closeOutcome as CloseOutcome | null, blockedSeen };
    };

    // ⑨a–⑨h 主场景
    const ex9 = (await openOrRecur(in9(`dk-${stamp}-ver`, small9))).exception;
    check('⑨a(前置)读到时:OPEN · 一般严重度 · 差额 $50 在门槛 $100 之下(一人可关)',
      ex9.status === 'OPEN' && ex9.severity === 'NORMAL' && ex9.diffUsdCents === small9 && small9 < threshold9Cents,
      `${ex9.status}/${ex9.severity}/${ex9.diffUsdCents}`);
    const recurBox: { r: OpenOrRecurResult | null } = { r: null };
    const win9 = await runLockedWindow(ex9.id, async (tx) => {
      recurBox.r = await openOrRecur(in9(`dk-${stamp}-ver`, large9, tx));
    });
    const recurred9 = recurBox.r;
    const rec9 = recurred9?.exception;
    // 先证明窗口真的造出来了 —— 窗口没造出来,后面的「被拒」就是假绿。
    check('⑨b(窗口)关单拿着旧读数走到了条件更新,并被复现事务的行锁挡住(pg_stat_activity 观测到)', win9.blockedSeen);
    check('⑨c(窗口)复现是对同一张单的「差额变了」:同一 id · version 恰好 +1 · 状态不变(仍 OPEN)',
      rec9?.id === ex9.id && rec9.version === ex9.version + 1 && rec9.status === ex9.status && recurred9?.created === false && recurred9.reopened === false,
      `version ${ex9.version} → ${rec9?.version},status ${ex9.status} → ${rec9?.status}`);
    check('⑨d(窗口)差额从 $50 变成 $500,越过复核门槛', rec9?.diffUsdCents === large9 && large9 >= threshold9Cents, `${rec9?.diffUsdCents}`);
    // 行为:按旧读数关单被拒,单子原样。
    const out9 = win9.outcome;
    check('⑨e 按旧读数关单被拒:拿到「请刷新」(ReconExceptionConflictError)',
      out9 !== null && !out9.ok && out9.err instanceof ReconExceptionConflictError,
      out9 === null ? '关单没有结果' : out9.ok ? `竟然关单成功:status=${out9.row.status} unrecoveredUsdCents=${out9.row.unrecoveredUsdCents}` : out9.err.message);
    const after9 = await prisma.reconException.findUnique({ where: { id: ex9.id } });
    check('⑨f 单子没关:仍 OPEN · version 停在复现后的值 · 关单字段都是空 · 差额仍是 $500',
      after9?.status === 'OPEN' && after9.version === ex9.version + 1 && after9.closeReason === null && after9.closedAt === null
        && after9.unrecoveredUsdCents === null && after9.unrecoveredMinor === null && after9.diffUsdCents === large9,
      `${after9?.status}/v${after9?.version}/closeReason=${after9?.closeReason}/unrecovered=${after9?.unrecoveredUsdCents}/diff=${after9?.diffUsdCents}`);
    check('⑨g 没有落关单审计', (await auditCount('recon.exception.closed', ex9.id)) === 0);
    // 这张单按新读数确实需要第二个人 —— 证明上面那次若放行,就是「一人关掉了两人复核的金额」。
    const fresh9 = await thrown(() => close9(ex9.id, '按新读数再关一次(⑨h)'));
    check('⑨h 按新读数重读后再关:$500 越过门槛 → 要求复核(一人关不掉)',
      fresh9 instanceof ReconExceptionReviewRequiredError, fresh9?.message);

    // ⑨i–⑨j 对照组:同样的锁编排,H 只锁行、不复现 → 关单照常成功。
    const ex9c = (await openOrRecur(in9(`dk-${stamp}-ver-ctl`, small9))).exception;
    const win9c = await runLockedWindow(ex9c.id, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ReconException" WHERE id = ${ex9c.id} FOR UPDATE`;
    });
    check('⑨i(对照·窗口)同样观测到关单被行锁挡住', win9c.blockedSeen);
    const out9c = win9c.outcome;
    check('⑨j(对照)H 不改单子 → 关单成功,不追回金额 = $50(被拒只来自「复现改了版本号」,不是锁编排本身)',
      out9c !== null && out9c.ok && out9c.row.status === 'CLOSED' && out9c.row.version === ex9c.version + 1 && out9c.row.unrecoveredUsdCents === small9,
      out9c === null ? '关单没有结果' : out9c.ok ? `${out9c.row.status}/v${out9c.row.version}/${out9c.row.unrecoveredUsdCents}` : out9c.err.message);
  } finally {
    _setAuditFailureForTest(null);
  }

  // ── 显式回查残留为 0(不信任「DMMF 自动枚举会覆盖到」这句注释,真的查一遍)────────
  // 这里**主动**调 purgeTenants(不等 runE2E 在 main() 之后才跑 trackTenant 登记的清理),
  // 好让残留回查的结果出现在本脚本自己的输出里,而不是只在 runCleanups 的静默日志里。
  console.log('收尾:删除夹具数据并回查残留');
  const allTenantIds = [tenantA.id, tenantB.id, ...(tenantC ? [tenantC.id] : [])];
  await purgeTenants(allTenantIds);
  const leftoverException = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverNote = await prisma.reconExceptionNote.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverMatch = await prisma.reconMatch.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a ReconException 零残留', leftoverException === 0, `实际 ${leftoverException}`);
  check('收尾b ReconExceptionNote 零残留', leftoverNote === 0, `实际 ${leftoverNote}`);
  check('收尾c ReconMatch 零残留', leftoverMatch === 0, `实际 ${leftoverMatch}`);
  check('收尾d 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T3 对账差错台 E2E');
