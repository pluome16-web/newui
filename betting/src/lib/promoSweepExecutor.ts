import 'server-only';
import { prisma } from './prisma';
import { POPULATION_REGISTRY, applyMinBasis } from './cashback';
import { parseRuleSpec, budgetRefFor, needsAccountState, windowEnded, windowNotStarted } from './promoRules';
import { readBudgetSnapshots } from './rewardBudget';
import { RewardBudgetError } from './rewardBudget';
import { materializedRiskBands } from './riskProfile';
import { playerContextsFor, accountStatesFor } from './promoPlayerContext';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import { PromoCapError } from './promoCaps';
import { capsFromLimits, capStopsWholeRule } from './promoCapSpec';
import { enrollmentsForRule } from './promoOptIn';
import { requiresOptIn } from './promoOptInSpec';
import { sweepCandidateVerdict } from './promoSweepSpec';
import { grantSweepAward } from './promoGrantCore';
import { ensureApplication } from './promoApplications';
import { requiresReview } from './promoApplicationSpec';

// **L3 SWEEP 发放执行器**(2c 后补,审查 P0-3 / #215)。返现类(triggerKind=SWEEP)的真发路径。
//
// ── 为什么单独存在,而不是并进 promoSweep.ts ────────────────────────────────
// promoSweep.ts 是**影子**:源码级断言禁止它 import 任何发放原语(影子跑全量真实流量,
// 能发钱=绕过审批把规则接到生产资金上)。所以真发必须是**另一个文件**,与影子共用
// 同一段候选选择逻辑(provider 批 + 预算 + 风控 + amountFor),差别只在末端:
// 影子(写 PromoShadowHit,已随双轨退役停写)当年调 L1 原语,这里也调。这与 deposit 侧 promoShadow↔promoExecutor 同构 ——
// 「影子连续 N 天零 diff」当切换判据的前提,就是两侧走同一段判定。
//
// ── 锚与 settleCashback 逐字同构(2c C0),且**必须双向**(审查 #231)────────────
// `sourceRef = \`${periodKey}:${userId}\``,`campaignId = sourceCampaignId`。这让切换窗口里
// 旧 settleCashback 已发的那一期被本执行器的 pre-grant 组级检查挡住 —— 不重发。
// periodKey 来自 provider(cashbackPeriods.previousPeriod),不重算。
//
// **两个方向都要有锚,而不是只有 legacy→L3 那一向。** BONUS 档天然双向(两侧都经
// `rewards.grantLockedBonus` 写 BonusGrant;2026-09-19 T19 之前那句还并列着 `bonus.ts#grantBonusInTx`,
// 而它早已 0 调用方、当日已删);CASH 档此前只有 legacy 写假 BonusGrant,
// 本执行器不写 —— 于是「L3 先发 → 回退 → legacy 再发」两道防线全空(两侧幂等键在不同
// 命名空间,RewardGrant 唯一约束也不共享),同一期返现付两遍且零信号。现在本执行器的
// CASH 分支也写假 BonusGrant,锚才真正对称。**改任一侧的写入形态都要同时改另一侧。**
//
// ── 幂等两层(与 deposit 执行器同设计)──────────────────────────────────────
// ① pre-grant:查 `BonusGrant(campaignId, sourceRef)` —— 挡跨路径重发(两个方向);
// ② 原语级:`RewardGrant @@unique(tenantId, idempotencyKey)`,键 `promo:{ruleId}:{periodKey}:{userId}`
//    —— 挡 L3 自身重跑,并给 ① 兜底(原生规则 sourceCampaignId=null 时 ① 不适用,只剩它)。

export interface SweepExecSummary {
  rules: number;
  candidates: number;
  granted: number;
  deduped: number;
  invalidRules: number;
  riskBlocked: number;
  /** 要报名的活动,玩家**没报名 / 报名时刻晚于本期周期起点**而被跳过的人次(2026-09-13 报名制)。
   *  与事件执行器 `ExecSummary` 里那个**同名**计数是两条路径各自的数 ——
   *  照 `riskBlocked` 的先例(它在两个汇总里都有)。只加事件那一边的话,
   *  周期结算这侧的跳过对运营完全不可见,而这条路径正是最容易「悄悄谁也没拿到」的一条。 */
  optInMissing: number;
  unknownPopulation: number;
  budgetUnconfigured: number;
  rejected: number;
  /** `spec.conditions` 判不满足的候选人次(#221)。与"没进人群"是两件事,分开计:
   *  它突然变成候选总数,通常意味着条件写错或 player 上下文取不到,而不是"本期没人符合"。 */
  conditionUnmet: number;
  /** **非预算异常**的发放失败人次(#223)。>0 = 有人该拿没拿到,且不会自动补 —— 必须有人看。 */
  failed: number;
  /** **因活动时间窗整条跳过**的规则数(X21 · PRD `2026-12-22-promo-window-tenant-days.md` §3.5)。
   *  每条规则每轮最多 +1(那一期不整期在活动内:起点早于开始,或终点晚于结束)。
   *  **只进汇总,不进 `DEGRADED_OF`、不标黄** —— 活动结束后每轮都跳是正常态(change-discipline「正常的不许黄」);
   *  它存在的理由是把「因时间窗跳过」与「没人符合条件」在汇总里分开。 */
  outsideWindow: number;
  /** 第一条失败样本(userId + 错误信息,截断)。只有计数没有样本,排查得从零开始。 */
  firstError?: string;
  /** 整租户级失败数(#223):runSweepExecutorForTenant 自身抛出被此计数,不再静默吞掉。 */
  tenantErrors: number;
  /** **这一轮新挂起等人工审核的笔数**(批 3)。钱**没有**发出去,所以它不能计进 `granted` ——
   *  合进去的形态是运营看到「本轮发了 N 笔」而实际一分没发(静默失败是最坏形态)。 */
  heldForReview: number;
  /** 上一轮就挂在那里、这一轮仍然没人审的笔数。与 `heldForReview` 分开计:
   *  前者是「今天新增了多少要审的」,后者是「积了多少没人管」,运营据此决定的事不一样。 */
  reviewPending: number;
}

export function emptySweepExecSummary(): SweepExecSummary {
  return {
    rules: 0, candidates: 0, granted: 0, deduped: 0, invalidRules: 0, riskBlocked: 0,
    optInMissing: 0,
    unknownPopulation: 0, budgetUnconfigured: 0, rejected: 0, conditionUnmet: 0,
    failed: 0, outsideWindow: 0, tenantErrors: 0, heldForReview: 0, reviewPending: 0,
  };
}

/** 跑一个租户的 SWEEP 真实发放(退役批次2起是返现的**唯一**执行体)。 */
export async function runSweepExecutorForTenant(tenantId: string, now: Date, summary: SweepExecSummary, limit?: number): Promise<void> {
  // ① (退役批次2)租户开关已删除 —— 旧 settleCashback 已不存在,无规则的租户天然 no-op。

  // ② 只取 ACTIVE + SWEEP(CANARY 无执行体故不放行)
  const rules = await prisma.promoRule.findMany({
    where: { tenantId, status: 'ACTIVE', triggerKind: 'SWEEP' },
    orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
  });
  if (rules.length === 0) return;
  summary.rules += rules.length;
  // 打码贡献范围要按租户当前 gamePlane 做**发放时快照**(promoWagerScope)。
  // 放在确有规则之后取:无规则的租户不该为此多一次查询。
  const tenant = await tenantById(tenantId);

  for (const rule of rules) {
    const parsed = parseRuleSpec(rule.spec);
    if (!parsed.ok) { summary.invalidRules += 1; continue; }
    const spec = parsed.spec;
    // spec 与列自洽闸(审查 P0-2 的第二道):列说 SWEEP,内容也必须是 sweep。
    if (spec.trigger.kind !== 'sweep') { summary.invalidRules += 1; continue; }

    const provider = POPULATION_REGISTRY[spec.trigger.population];
    if (!provider) { summary.unknownPopulation += 1; continue; }

    const batch = await provider(tenantId, spec.trigger.period, now, limit);
    batch.candidates = applyMinBasis(batch.candidates, spec.trigger.minBasisCents);
    if (batch.candidates.length === 0) continue;
    summary.candidates += batch.candidates.length;

    const asOf = batch.end;
    // 时间窗:与申请制四个入口同一对函数。**只发整期都在活动内的周期**(X21 · PRD
    // `2026-12-22-promo-window-tenant-days.md` §3.3,PO D-736 题二 A):开始一侧喂**那一期的起点**
    // (起点早于活动开始 → 这一期不发,活动开始前的亏损一分不返),结束一侧仍喂终点(X17b 起不变)。
    // 跳过计一个数(§3.5):只进汇总,不进 `DEGRADED_OF` —— 活动结束后每轮都跳是正常态。
    if (windowNotStarted(spec, batch.start) || windowEnded(spec, batch.end)) { summary.outsideWindow += 1; continue; }

    // 预算档 fail-closed(C1):声明自有预算却没配额度 → 整条规则跳过并计数(影子同口径)。
    const budgetRef = budgetRefFor(spec, { id: rule.id });
    const [snap] = await readBudgetSnapshots(tenantId, [budgetRef]);
    if (!snap.configured) { summary.budgetUnconfigured += 1; continue; }

    // 引擎级风控硬闸:一次查询覆盖全部候选人。
    const userIds = batch.candidates.map((c) => c.userId);
    const bands = await materializedRiskBands(tenantId, userIds);
    // **报名闸**(2026-09-13,PRD `2026-09-13-promo-opt-in.md`)。与风控硬闸同位置、
    // 同形状:一条规则一次查询覆盖全部候选人(这边是「一条规则、一群人」,
    // 与事件路径的「一个人、一批规则」正好相反,所以用的是另一个取数函数与另一条索引)。
    // 不要报名的规则一次都不查。
    const enrolledAt = requiresOptIn(spec)
      ? await enrollmentsForRule(prisma, tenantId, rule.id, userIds)
      : null;
    // **`spec.conditions` 必须求值**(审查 #221)。此前本执行器**根本不看 conditions** ——
    // 一条被四眼审批为「只给 VIP≥3 返现」的规则会给**全体净亏人群**发钱,即
    // 「审的是 A、发的是 B」(与 #202 同型,只是换到了 conditions 这个字段上)。
    // sweep 没有事件,所以可用的只有 `player.*`(`event.*` 已被 zod 的 superRefine
    // 在非事件触发上禁掉),批量取一次覆盖全部候选人。
    const players = await playerContextsFor(tenantId, userIds, asOf);
    // ── **账户当前状态**(批 1,PRD §3.3B)——救援金的三个前置条件靠它 ──────────
    // 只在真有规则用到时才查(判据单源 `needsAccountState`),一次查询覆盖全部候选人。
    //
    // ⚠️ **窗口就是本期**(`batch.start` / `batch.end`,provider 锚在日历边界上的那两个量)——
    // PRD §3.3B③:「各算一次的形态是玩家在周期内提过款,而活动认为他没提过」。
    // **绝不在这里按「此刻」重算周期窗口** —— 那正是 #219 让周返现按天重发七次的写法。
    const accountStates = needsAccountState(spec.conditions)
      ? await accountStatesFor(tenantId, userIds, { start: batch.start, end: batch.end })
      : undefined;

    const action = spec.actions[0];
    // 整条规则共用:日界按租户时区(ADR-42),闸的三个数来自 spec。
    // 放在循环外是因为它们**与候选人无关** —— 放进去就是每人重算一次同一个值。
    const offsetMin = tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN;
    const caps = capsFromLimits(spec.limits);
    for (const cand of batch.candidates) {
      // **判定单源 `sweepCandidateVerdict`**(批 3):风控硬闸 / 报名闸 / 人群门槛 / 条件 / 金额
      // 全在那一个纯函数里。抽出去的理由是申请制 —— 玩家点「申请领取」时必须按**同一套**
      // 判定算出**同一个**金额,各写一遍的形态是玩家申请到 $50 而定时结算认为他该拿 $30。
      const verdict = sweepCandidateVerdict(spec, {
        riskBand: bands.get(cand.userId) ?? null,
        basisCents: cand.basisCents,
        periodStart: batch.start,
        asOf,
        enrolledAt: enrolledAt?.get(cand.userId) ?? null,
        player: players.get(cand.userId),
        accountState: accountStates?.get(cand.userId),
      });
      if (!verdict.ok) {
        // 计数逐档分开,与改造前逐字对齐 —— 合并成一个「没发」的形态是运营看不出
        // 是条件写错了、还是没人报名、还是风控拦的,而这三件事要开的开关完全不同。
        if (verdict.skip === 'risk') summary.riskBlocked += 1;
        else if (verdict.skip === 'optIn') summary.optInMissing += 1;
        else if (verdict.skip === 'condition') summary.conditionUnmet += 1;
        continue;
      }
      const amountCents = verdict.amountCents;

      const sourceRef = `${batch.periodKey}:${cand.userId}`;

      // ── **发放前人工审核**(批 3,PRD §3.3C)────────────────────────────────
      // 活动配了 `review` 就**不在这里发钱**:落一张待审的 `PromoApplication`(金额是快照,
      // 审批人看到的就是这个数),等运营批准 + 审批闸另一个人过审之后,由
      // `promoApplications.executeApprovedApplication` 调**同一个** `grantSweepAward` 发。
      //
      // ⚠️ 这一档**不计进 `granted`** —— 钱还没发。它有自己的计数(`heldForReview`),
      // 否则运营看到的是「这一轮发了 N 笔」而实际一分没发(静默失败是最坏形态)。
      if (requiresReview(spec)) {
        try {
          const r = await ensureApplication({
            tenantId, rule, userId: cand.userId, origin: 'SYSTEM',
            sourceRef, periodKey: batch.periodKey,
            amountCents, basisCents: cand.basisCents,
          });
          if (r.created) summary.heldForReview += 1;
          else summary.reviewPending += 1;
        } catch (e) {
          summary.failed += 1;
          if (!summary.firstError) summary.firstError = `${cand.userId}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
        }
        continue;
      }

      try {
        const res = await grantSweepAward({
          tenantId, tenant, rule, spec, action,
          userId: cand.userId, amountCents, basisCents: cand.basisCents,
          sourceRef, periodKey: batch.periodKey, occurredAt: batch.end,
          riskBand: bands.get(cand.userId) ?? null, caps, offsetMin, budgetRef,
        });
        if (res === null) { summary.deduped += 1; continue; }
        if (res.granted) { summary.granted += 1; continue; }
        summary.deduped += 1;
      } catch (e) {
        if (e instanceof PromoCapError) {
          summary.rejected += 1;
          // **规则级的闸要 break,按人的那一档只 continue**:一轮结算几千个候选人,
          // 「今天发完了 / 总笔数满了」对后面每一个人都成立,逐个再开一次事务去撞
          // 同一道闸是白跑几千次;而「人数满了」只挡新人,**老玩家这一轮仍然该拿到钱**,
          // break 会把他们一起跳过(判据单源 `capStopsWholeRule`,这里不复述)。
          if (capStopsWholeRule(e.which)) break;
          continue;
        }
        if (e instanceof RewardBudgetError) { summary.rejected += 1; continue; }
        // **非预算异常不得连坐整个租户**(审查 #223)。这里原样照搬了 deposit 执行器的
        // 「catch 收窄」(#209),但**语境不同**:在 deposit 侧 throw 会被 dispatch 接住、
        // 记 attempts、5 次进 failed,人看得见;在这里 throw 会炸穿候选人循环**和**规则循环
        // —— 该租户本轮后面所有人、所有规则一起不发 —— 而外层 `runPromoSweepExecutor` 的
        // `.catch(() => {})` 把它吞得干干净净,summary 里连个字段都没有。
        // 后果:按 userId 排序第 250 位的用户踩到一个确定性异常,251-500 号**永久**拿不到
        // 返现(每小时重跑撞同一个点),零信号。这正是 #209 描述的形态在 sweep 层的复现。
        //
        // 现在:逐人隔离 + 计数 + 留样本。一个人的数据问题不该让同批其他人陪葬。
        summary.failed += 1;
        if (!summary.firstError) summary.firstError = `${cand.userId}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
      }
    }
  }
}

/** 全租户 SWEEP 真发(scheduler job `promo-sweep-settle`)。一个租户失败不阻塞其余。 */
export async function runPromoSweepExecutor(now = new Date()): Promise<SweepExecSummary> {
  const summary = emptySweepExecSummary();
  const tenants = await prisma.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
  for (const t of tenants) {
    // 一个租户失败不阻塞其余 —— 但**必须留下痕迹**(审查 #223)。原来是 `.catch(() => {})`:
    // 整租户的返现连续多轮发不出去,summary 里没有任何字段会变,服务状况页一片安静。
    // 「一个租户的失败不影响别人」和「这次失败没人知道」是两件事,此前被同一行代码合并了。
    await runSweepExecutorForTenant(t.id, now, summary).catch((e) => {
      summary.tenantErrors += 1;
      if (!summary.firstError) summary.firstError = `tenant ${t.id}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
    });
  }
  return summary;
}
