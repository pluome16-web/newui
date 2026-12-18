// 资金类审计与业务同一事务 · 服务层 E2E **第二批**(betting_test 专用)。
// 战役「风控与审计整改」批 1 · T19(PO 2026-09-19 答 Q9 = A,台账 D-338)。
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────
// T17 那条(`e2e-audit-same-tx.ts`)覆盖的是调额 / 人工入账 / 充值冲正(与本条的「六合彩冲正」是
// 两件不相干的事,同名不同义)。本条原覆盖 T19 新搬进事务的四个动作;
// **① 六合彩整期冲正 `lottery.reverse`** 已随该功能整体下线(2026-09-22)一并删除,剩三个:
//   ② 撤销奖金 `bonus.cancel` · ③ 活动手动发放 `promo_rule.invoke_grant` · ④ 三方挂起局作废 `provider.pending.void`
// 手法同 T17:用 `audit.ts` 里**仅测试用**的注入点让那条审计写入抛错,然后逐条数
// 「业务一样都没变」—— 期次仍是已结算 / 奖金仍生效 / 一分钱没发 / 局仍挂着,余额与账本分录都不动。
// 再各跑一次**不注入**的,证明正常路径照旧成立、审计恰好一条、原因原文在 metadata 里。
//
// 外加**两处原因必填**的服务层行为(空 / 纯空白 → 抛业务错 + 业务没发生;原「六合彩整期冲正」
// 那一处已随该功能一并删除);
// 路由那一层(400 + 文案 + `.rejected` 留痕)由 `scripts/e2e-reason-required-http.ts` 真发 HTTP 验。
//
// 为什么是服务层:注入点是进程内变量,HTTP 打进去的是另一个进程 —— 注入不到(与 T17 同一条理由)。
// 全程自建租户(`trackTenant`,正常跑完与异常出口都由 `runE2E` 清),不碰共享夹具租户。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { contentHashOf } from '../src/lib/promoRules';
import { voidDraw, executeApprovedVoid } from '../src/lib/lottery';
import { cancelGrant, BonusCancelError } from '../src/lib/bonus';
import { grantByRuleInvocation } from '../src/lib/promoInvocationExecutor';
import { voidPendingRound, PENDING_LIMITS_PROVIDER } from '../src/lib/pendingRounds';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { providerLimitsFor } from '../src/lib/providerLimits';
import { failPayout, WithdrawalError } from '../src/lib/withdrawals';
import { writeAudit, _setAuditFailureForTest } from '../src/lib/audit';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const INJECTED = '审计写入失败(测试注入)';
const rnd = () => Math.floor(Math.random() * 1e6);

/** 跑 fn,期望它抛错;返回错误对象(没抛返回 null)。 */
async function thrown(fn: () => Promise<unknown>): Promise<Error | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e : new Error(String(e)); }
}

async function main() {
  const stamp = Date.now();
  const tenant = await prisma.tenant.create({ data: { slug: `e2e-t19-${stamp}`, name: 'T19 Audit E2E', config: {} } });
  trackTenant(tenant.id);
  const tenantId = tenant.id;

  const mkUser = (n: string) => prisma.user.create({
    data: { tenantId, username: `t19-${n}-${stamp}-${rnd()}`, passwordHash: 'x'.repeat(60) },
  });

  const balanceOf = async (userId: string, type: 'USER' | 'BONUS' = 'USER') =>
    (await prisma.account.findFirst({ where: { tenantId, userId, type, currency: 'USD' } }))?.balance ?? 0n;
  const auditRows = (action: string) => prisma.auditLog.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });
  const auditCount = (action: string) => prisma.auditLog.count({ where: { tenantId, action } });
  // 平台域审计(`tenantId = null`)是**全库共享**的一张面 —— 别的会话 / 别的脚本也在往里写。
  // 所以按**这一局的行键**收敛,不按「这个动作名有几条」数(共享库上不许拿全表当自己的计数,L-141)。
  const platformAuditCount = (action: string, targetId: string) =>
    prisma.auditLog.count({ where: { tenantId: null, action, targetId } });
  const journalCount = () => prisma.journalEntry.count({ where: { tenantId } });
  const meta = (row: { metadata: unknown } | undefined) => (row?.metadata ?? {}) as Record<string, unknown>;

  const failOn = (...actions: string[]) => _setAuditFailureForTest((a) => actions.includes(a));
  const failOff = () => _setAuditFailureForTest(null);

  // **平台域审计(`tenantId = null`)不会随租户一起删** —— `trackTenant` 只管本租户那一棵。
  // 三方挂起局作废写的正是这一类,所以自己按行键记下来、在 finally 里清掉(收尾挂在「跑完」上,
  // 不是挂在「跑绿」上:一次失败就把行留在共享库里,下一轮的红出现在别人身上)。
  const platformAuditKeys: string[] = [];

  try {
    // ── 前置:注入点真的会让 writeAudit 抛(否则下面全部「回滚」断言都在空转)─────
    // 纪律「前置断言 = 夹具足够」:fail-open 的设计会让「注入没生效」与「业务正确回滚」
    // 变成同一个观察结果。
    console.log('前置:注入点自检');
    failOn('t19.probe');
    const probe = await thrown(() => writeAudit({ tenantId, action: 't19.probe' }));
    failOff();
    check('前置:注入点让 writeAudit 抛可读错误', !!probe && probe.message.includes(INJECTED), probe?.message ?? '没抛');

    // ⚠️ 原「① 六合彩整期冲正 lottery.reverse」一整段已随「六合彩冲正」功能整体下线
    // (2026-09-22)一并删除 —— `reverseSettledDraw` 已不存在。

    // ══ ② 撤销奖金 ═══════════════════════════════════════════════════════════
    console.log('\n② 撤销奖金 bonus.cancel');
    const bp = await mkUser('bon');
    /** 发一笔锁定奖金:EXTERNAL → BONUS,并建一行 ACTIVE 的 BonusGrant(撤销就是把它没收回平台)。 */
    const mkGrant = async () => prisma.$transaction(async (tx) => {
      const bonusAcc = await getOrCreateAccount(tx, { tenantId, type: 'BONUS', currency: 'USD', userId: bp.id });
      const extAcc = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
      const gid = crypto.randomUUID();
      const entry = await postJournal(tx, {
        tenantId, type: 'ADJUSTMENT', idempotencyKey: `bonus:grant:${gid}`,
        metadata: { reason: 'bonus_grant', sourceType: 'e2e' },
        postings: [{ account: extAcc, amount: -5_000n }, { account: bonusAcc, amount: 5_000n }],
      });
      return tx.bonusGrant.create({
        data: {
          id: gid, tenantId, userId: bp.id, currency: 'USD', amountCents: 5_000n,
          wageringRequiredCents: 15_000n, sourceType: 'e2e', grantJournalId: entry.id,
          expiresAt: new Date(stamp + 7 * 86_400_000),
        },
      });
    });
    const g1 = await mkGrant();
    const jBefore2 = await journalCount();
    failOn('bonus.cancel');
    const e2 = await thrown(() => cancelGrant(tenantId, g1.id, { reason: '风控复核撤销', actorLabel: 'op@t19' }));
    failOff();
    check('②a 审计写失败 → 撤销抛可读错误', !!e2 && e2.message.includes(INJECTED), e2?.message ?? '没抛');
    check('②b 奖金仍生效、锁定余额没动、没多出分录',
      (await prisma.bonusGrant.findUnique({ where: { id: g1.id } }))?.status === 'ACTIVE'
      && (await balanceOf(bp.id, 'BONUS')) === 5_000n && (await journalCount()) === jBefore2);
    check('②c 回滚后一条 bonus.cancel 审计都没有', (await auditCount('bonus.cancel')) === 0);

    await cancelGrant(tenantId, g1.id, { reason: '风控复核撤销', actorLabel: 'op@t19' });
    check('②d 不注入时撤销照常成立:奖金已取消、锁定余额收回平台',
      (await prisma.bonusGrant.findUnique({ where: { id: g1.id } }))?.status === 'CANCELLED'
      && (await balanceOf(bp.id, 'BONUS')) === 0n);
    const a2 = await auditRows('bonus.cancel');
    check('②e 审计恰一条,原因原文与金额都在', a2.length === 1 && meta(a2[0]).reason === '风控复核撤销'
      && meta(a2[0]).amountCents === '5000' && a2[0].targetId === g1.id, `${a2.length} 条`);

    const g2 = await mkGrant();
    const blank2 = await thrown(() => cancelGrant(tenantId, g2.id, { reason: ' \t ', actorLabel: 'op@t19' }));
    check('②f 纯空白原因 → 业务错,奖金仍生效',
      blank2 instanceof BonusCancelError && (await prisma.bonusGrant.findUnique({ where: { id: g2.id } }))?.status === 'ACTIVE',
      blank2?.message ?? '没抛');
    const dead = await thrown(() => cancelGrant(tenantId, g1.id, { reason: '再撤一次', actorLabel: 'op@t19' }));
    check('②g 已结算的奖金再撤 → 业务错(400 那一类,不是裸 Error → 500)',
      dead instanceof BonusCancelError && dead.message.includes('已结算'), dead?.message ?? '没抛');

    // ══ ③ 活动手动发放 ═══════════════════════════════════════════════════════
    console.log('\n③ 活动手动发放 promo_rule.invoke_grant');
    const pp = await mkUser('promo');
    const camp = await prisma.campaign.create({
      data: {
        tenantId, createdBy: 'e2e', name: 'T19 手动礼金', trigger: 'MANUAL', status: 'ACTIVE',
        bonusAmountCents: 5_000n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS', budgetCents: 1_000_000n,
      },
    });
    const spec = {
      trigger: { kind: 'invocation' },
      window: { startsAt: null, endsAt: null },
      conditions: [],
      actions: [{
        type: 'grantLockedBonus',
        amount: { kind: 'fixed', amountCents: '5000' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
      }],
      limits: {},
      budgetRef: { kind: 'rule', mode: 'strict' },
    };
    const rule = await prisma.promoRule.create({
      data: {
        tenantId, spec, triggerKind: 'INVOCATION', version: 1, contentHash: contentHashOf(spec), source: 'MIGRATION',
        status: 'ACTIVE', priority: 100, minEventVersion: 1, sourceCampaignId: camp.id, displayName: 'T19 手动礼金规则', visible: false,
      },
    });
    await prisma.rewardBudget.create({
      data: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: 1_000_000n, grantedCents: 0n },
    });
    const jBefore3 = await journalCount();
    failOn('promo_rule.invoke_grant');
    const e3 = await thrown(() => grantByRuleInvocation(tenantId, rule.id, pp.username, 'op-t19-1', { actorLabel: 'op@t19' }));
    failOff();
    check('③a 审计写失败 → 发放抛可读错误', !!e3 && e3.message.includes(INJECTED), e3?.message ?? '没抛');
    check('③b 一分钱没发:没有 RewardGrant / BonusGrant,也没多出分录',
      (await prisma.rewardGrant.count({ where: { tenantId } })) === 0
      && (await prisma.bonusGrant.count({ where: { tenantId, userId: pp.id } })) === 0
      && (await journalCount()) === jBefore3);
    check('③c 回滚后一条 promo_rule.invoke_grant 审计都没有', (await auditCount('promo_rule.invoke_grant')) === 0);

    const r3 = await grantByRuleInvocation(tenantId, rule.id, pp.username, 'op-t19-1', { actorLabel: 'op@t19' });
    check('③d 不注入时发放照常成立:锁定奖金到账',
      r3.granted === true && (await balanceOf(pp.id, 'BONUS')) === 5_000n, JSON.stringify(r3));
    const a3 = await auditRows('promo_rule.invoke_grant');
    check('③e 审计恰一条,收款人与金额都在', a3.length === 1 && meta(a3[0]).username === pp.username
      && meta(a3[0]).amountCents === '5000' && a3[0].targetId === rule.id, `${a3.length} 条`);

    // 幂等重投(同 opRef):一分钱没多发,审计也不许多一条。
    const again = await grantByRuleInvocation(tenantId, rule.id, pp.username, 'op-t19-1', { actorLabel: 'op@t19' });
    check('③f 同 opRef 重投:没多发,审计仍是一条',
      again.granted === false && (await balanceOf(pp.id, 'BONUS')) === 5_000n && (await auditCount('promo_rule.invoke_grant')) === 1);
    // 不传 audit 的调用方(脚本 / 夹具)一条审计都不写。
    await grantByRuleInvocation(tenantId, rule.id, pp.username, 'op-t19-2');
    check('③g 不传 audit 的调用方不写审计(行为与改造前一字不变)', (await auditCount('promo_rule.invoke_grant')) === 1);

    // ══ ④ 三方挂起局作废 ═════════════════════════════════════════════════════
    console.log('\n④ 三方挂起局作废 provider.pending.void');
    const vp = await mkUser('pend');
    const { pendingRoundHours } = await providerLimitsFor(null, PENDING_LIMITS_PROVIDER);
    /**
     * 造一局「扣了钱、一直没下文」的悬单:下注时刻推到挂起阈值之外。
     *
     * **供应商取 EliteHubz** 是有讲究的:`awaitingSettlement` 按各家的 `settlementSignal` 判 ——
     * EliteHubz 是 `explicit`(没有下文行就算还在等),cryptogame 是 `payoutOnly`
     * (还要一个未到的预定结算时刻才算等)。拿 cryptogame 造出来的局会被判成「已经不是悬单」,
     * 而那与「作废回滚了」在断言上长得一模一样 —— 前置的 ④a 抓的就是这一下。
     */
    const mkPending = async (tag: string) => {
      const provider = 'elitehubz';
      const gameCode = 'eh:t19';
      const roundRef = `rnd-${tag}-${stamp}-${rnd()}`;
      const txRef = `bet-${tag}-${stamp}-${rnd()}`;
      const at = new Date(stamp - (pendingRoundHours + 24) * 3_600_000);
      await prisma.providerTransaction.create({
        data: { provider, tenantId, userId: vp.id, type: 'BET', gameCode, roundRef, txRef, amount: 2_000n, currency: 'USD', createdAt: at },
      });
      return { provider, gameCode, roundRef, txRef, key: providerRoundKey({ provider, userId: vp.id, gameCode, roundRef, txRef }) };
    };
    const pend1 = await mkPending('a');
    platformAuditKeys.push(pend1.key);
    const jBefore4 = await journalCount();
    const voidArgs = (p: Awaited<ReturnType<typeof mkPending>>) => ({
      provider: p.provider, tenantId, userId: vp.id, gameCode: p.gameCode,
      roundRef: p.roundRef, txRef: p.txRef, reason: '对方长期无结算,人工退回', operatorLabel: 'plat@t19',
    });
    failOn('provider.pending.void');
    const e4 = await thrown(() => voidPendingRound(voidArgs(pend1)));
    failOff();
    check('④a 审计写失败 → 作废抛可读错误', !!e4 && e4.message.includes(INJECTED), e4?.message ?? '没抛');
    check('④b 玩家没收到退款、没多出分录、没多出退款流水',
      (await balanceOf(vp.id)) === 0n && (await journalCount()) === jBefore4
      && (await prisma.providerTransaction.count({ where: { tenantId, userId: vp.id, type: 'REFUND' } })) === 0);
    check('④c 回滚后这一局一条 provider.pending.void 审计都没有',
      (await platformAuditCount('provider.pending.void', pend1.key)) === 0);

    const r4 = await voidPendingRound(voidArgs(pend1));
    check('④d 不注入时作废照常成立:本金原路退回玩家',
      (await balanceOf(vp.id)) === 2_000n && r4.refundedCents === '2000', r4.refundedCents);
    const a4 = await prisma.auditLog.findMany({ where: { tenantId: null, action: 'provider.pending.void', targetId: pend1.key } });
    check('④e 审计恰一条,记在平台域(tenantId=null)、被作废的租户在 metadata 里',
      a4.length === 1 && a4[0].tenantId === null && meta(a4[0]).tenantId === tenantId
      && meta(a4[0]).reason === '对方长期无结算,人工退回' && meta(a4[0]).refundedCents === '2000', `${a4.length} 条`);

    // ══ ⑤ 标记打款失败:原因必填(服务层)══════════════════════════════════════
    console.log('\n⑤ 标记打款失败 payout.fail 的原因必填');
    const wp = await mkUser('wd');
    const wtx = await prisma.transaction.create({
      data: {
        tenantId, userId: wp.id, type: 'WITHDRAWAL', status: 'PROCESSING', payoutStatus: 'QUEUED',
        amount: 3_000n, currency: 'USD', network: null, metadata: {},
      },
    });
    const blank5 = await thrown(() => failPayout({
      transactionId: wtx.id, tenantId, isPlatform: false, reason: '   ', actorLabel: 'op@t19',
    }));
    const wtx1 = await prisma.transaction.findUnique({ where: { id: wtx.id } });
    check('⑤a 纯空白原因 → 业务错,提现单没被退回',
      blank5 instanceof WithdrawalError && blank5.message.includes('请填写标记打款失败的原因')
      && wtx1?.payoutStatus === 'QUEUED', blank5?.message ?? '没抛');
    const okFail = await failPayout({ transactionId: wtx.id, tenantId, isPlatform: false, reason: '金库 gas 不足', actorLabel: 'op@t19' });
    const wtx2 = await prisma.transaction.findUnique({ where: { id: wtx.id } });
    check('⑤b 给了原因就照常退回,原因原文进了单据与审计',
      okFail === true && wtx2?.payoutStatus === 'FAILED' && wtx2?.payoutError === '金库 gas 不足'
      && meta((await auditRows('payout.fail'))[0]).reason === '金库 gas 不足');
    // ══ ⑥ 六合彩作废:审计与**退款抢占**同一事务(两档各一条,T15)════════════════
    // 作废是分批退款,没有一个事务装得下全部退款;承重的那一刻是**原子抢占**为「已作废」——
    // 抢不到就一分钱都不退。所以审计挂在它上面:写不进去 → 抢占回滚 → 期次状态不变、注单不动、一分没退。
    // **两档各跑一条**(纪律 ②⁷):合成一条的话,把其中一档的审计挪出事务照样绿。
    console.log('\n⑥ 六合彩作废 lottery.void 与退款抢占同事务(两档)');
    /** 造一期指定状态、带一张 $10 注单的期次(钱已经从玩家账上扣走,与真实下注同形)。 */
    const mkVoidable = async (tag: string, status: 'OPEN' | 'CLOSED') => {
      const p = await mkUser(`void-${tag}`);
      const draw = await prisma.lotteryDraw.create({
        data: {
          tenantId, lotteryCode: 'hk6', issue: `T15-${tag}-${stamp}-${rnd()}`, status,
          closeAt: new Date(stamp + (status === 'OPEN' ? 600_000 : -600_000)), drawDate: '2026-09-01',
          reviewersRequired: 1,
        },
      });
      await prisma.$transaction(async (tx) => {
        const ua = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId: p.id });
        const ha = await getOrCreateAccount(tx, { tenantId, type: 'HOUSE', currency: 'USD' });
        const ea = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
        // 先充值再下注 —— 玩家账户默认防穿透,直接扣会被 `postJournal` 拒(INSUFFICIENT_FUNDS)。
        await postJournal(tx, {
          tenantId, type: 'DEPOSIT', idempotencyKey: `t19-void-fund:${draw.id}`,
          metadata: { reason: 'e2e-t19-void-fund' },
          postings: [{ account: ea, amount: -5_000n }, { account: ua, amount: 5_000n }],
        });
        await postJournal(tx, {
          tenantId, type: 'BET', idempotencyKey: `t19-void-bet:${draw.id}`,
          metadata: { reason: 'e2e-t19-void' },
          postings: [{ account: ha, amount: 1_000n }, { account: ua, amount: -1_000n }],
        });
        await tx.lotteryBet.create({
          data: {
            tenantId, userId: p.id, drawId: draw.id, play: 'tema', option: '07', oddsMilli: 48_995,
            amountCents: 1_000n, status: 'PENDING',
          },
        });
      });
      return { draw, player: p };
    };

    // ⑥-1 单人档(投注中):`voidDraw` 直调
    const v1 = await mkVoidable('single', 'OPEN');
    const jBeforeV1 = await journalCount();
    failOn('lottery.void');
    const eV1 = await thrown(() => voidDraw(tenantId, v1.draw.id, { reason: '系统故障,本期取消', actorLabel: 'op@t19' }));
    failOff();
    check('⑥a 单人档:审计写失败 → 作废抛可读错误', !!eV1 && eV1.message.includes(INJECTED), eV1?.message ?? '没抛');
    check('⑥b 单人档:期次状态不变、注单仍待结、一分钱没退、没多出分录',
      (await prisma.lotteryDraw.findUnique({ where: { id: v1.draw.id } }))?.status === 'OPEN'
      && (await prisma.lotteryBet.count({ where: { drawId: v1.draw.id, status: 'PENDING' } })) === 1
      && (await balanceOf(v1.player.id)) === 4_000n && (await journalCount()) === jBeforeV1);
    check('⑥c 单人档:回滚后一条 lottery.void 审计都没有',
      (await prisma.auditLog.count({ where: { tenantId, action: 'lottery.void', targetId: v1.draw.id } })) === 0);
    const okV1 = await voidDraw(tenantId, v1.draw.id, { reason: '系统故障,本期取消', actorLabel: 'op@t19' });
    const aV1 = await prisma.auditLog.findMany({ where: { tenantId, action: 'lottery.void', targetId: v1.draw.id } });
    check('⑥d 单人档:不注入时照常成立,审计恰一条且 afterClose=false',
      okV1.refunded === 1 && (await balanceOf(v1.player.id)) === 5_000n
      && aV1.length === 1 && meta(aV1[0]).afterClose === false && meta(aV1[0]).reason === '系统故障,本期取消'
      && meta(aV1[0]).refunded === 1, `${aV1.length} 条`);
    check('⑥e 单人档:站内信人数走事务外那条 .note(资金那条不带它)',
      (await prisma.auditLog.count({ where: { tenantId, action: 'lottery.void.note', targetId: v1.draw.id } })) === 1
      && meta(aV1[0]).notified === undefined);

    // ⑥-2 封盘后那一档(审批批准之后执行):`executeApprovedVoid`
    const v2 = await mkVoidable('afterclose', 'CLOSED');
    const jBeforeV2 = await journalCount();
    failOn('lottery.void');
    const eV2 = await thrown(() => executeApprovedVoid(tenantId, v2.draw.id, {
      reason: '官方公告本期延期开奖', actorLabel: 'op@t19', requestedBy: 'op-a', requestedAt: new Date(stamp),
    }));
    failOff();
    check('⑥f 封盘后档:审计写失败 → 作废抛可读错误', !!eV2 && eV2.message.includes(INJECTED), eV2?.message ?? '没抛');
    check('⑥g 封盘后档:期次仍是「待录入」、注单仍待结、一分钱没退、没多出分录',
      (await prisma.lotteryDraw.findUnique({ where: { id: v2.draw.id } }))?.status === 'CLOSED'
      && (await prisma.lotteryBet.count({ where: { drawId: v2.draw.id, status: 'PENDING' } })) === 1
      && (await balanceOf(v2.player.id)) === 4_000n && (await journalCount()) === jBeforeV2);
    check('⑥h 封盘后档:回滚后一条 lottery.void 审计都没有',
      (await prisma.auditLog.count({ where: { tenantId, action: 'lottery.void', targetId: v2.draw.id } })) === 0);
    const okV2 = await executeApprovedVoid(tenantId, v2.draw.id, {
      reason: '官方公告本期延期开奖', actorLabel: 'op@t19', requestedBy: 'op-a', requestedAt: new Date(stamp),
    });
    const aV2 = await prisma.auditLog.findMany({ where: { tenantId, action: 'lottery.void', targetId: v2.draw.id } });
    check('⑥i 封盘后档:不注入时照常成立,审计恰一条且带 afterClose=true 与发起人',
      okV2.refunded === 1 && (await balanceOf(v2.player.id)) === 5_000n
      && aV2.length === 1 && meta(aV2[0]).afterClose === true && meta(aV2[0]).requestedBy === 'op-a'
      && meta(aV2[0]).profitNote === '未录号,无法计算', `${aV2.length} 条`);

  } finally {
    failOff();
    if (platformAuditKeys.length > 0) {
      await prisma.auditLog.deleteMany({ where: { tenantId: null, targetId: { in: platformAuditKeys } } });
    }
  }

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T19 审计同事务 + 原因必填 E2E');
