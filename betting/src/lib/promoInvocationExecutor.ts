import 'server-only';
import { DomainError } from './domainError';
import { randomUUID } from 'node:crypto';
import { prisma } from './prisma';
import { parseRuleSpec, amountFor, wageringFor, riskBandBlocks, budgetRefFor, needsAccountState } from './promoRules';
import { readBudgetSnapshots, RewardBudgetError } from './rewardBudget';
import { materializedRiskBands } from './riskProfile';
import { playerContextFor, accountStateFor } from './promoPlayerContext';
import { identityIdsForRule, identityBlockReason } from './promoIdentity';
import { usesIdentityScope, identitySignalsOf } from './promoLimitScope';
import { priorGrantCounts } from './promoPriorGrants';
import { conditionsMet } from './promoRuleEval';
import type { Prisma } from '@prisma/client';
import { promoWagerScope } from './gamePlane';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import { assertCapsInTx, PromoCapError } from './promoCaps';
import { capsFromLimits } from './promoCapSpec';
import { grantLockedBonus, creditCash, grantRateBoost, keys } from './rewards';
import { createBoostInTx } from './promoBoost';
import { createHoldsInTx } from './promoWithdrawalHolds';
// 手动发放的审计与发放**同事务**(T19):写不进去发放回滚。
import { writeAudit } from './audit';

// **L3 INVOCATION 发放执行器**(#217)。手动发放(MANUAL→invocation 迁移产物)的 L3 入口。
//
// ── 与 sweep/event 执行器的差别:它是**按需触发**,不是事件/定时 ──────────────
// 运营在后台选一条 INVOCATION 规则 + 目标用户,调本函数发一笔。所以它没有 provider 批、
// 没有 periodKey/orderId 这类自然锚 —— 与旧 `grantManualBonus` 同,MANUAL **本就弱幂等**:
// 运营可给同一人重复发,幂等键按**操作引用 opRef** 去重(缺省则每次新 UUID = 每次新 key)。
//
// ── 护栏与 sweep 执行器逐条对齐 ──────────────────────────────────────────────
// ①(已作废)租户开关 promoRulesV2 —— 2026-07-24 单轨化删除,现无开关闸,编号保留防后文错位;
// ② 规则必须 ACTIVE + triggerKind=INVOCATION;③ 活动时间窗(#220);
// ④ riskBand='high' 引擎级硬闸;⑤ spec.conditions 求值(#221);⑥ limits.perUser(#220);
// ⑦ 预算档 fail-closed(声明自有预算却没配 → 拒发);金额/打码走 DSL 同一套公式。
//
// ③⑤⑥ 是审查补的:它们在 event / sweep 侧都有,唯独这里漏了 —— 而 DSL 让运营写得出、
// 四眼审得过、UI 显示得清清楚楚,执行器当它不存在,是最典型的「声明了却不兑现」。

export class PromoInvocationError extends DomainError {}

export interface InvocationResult {
  granted: boolean;
  grantId?: string;
  amountCents: string;
}

/** 谁点的这一次手动发放。**传了才写审计**,与 T17 给入账函数加 `audit` 参数同一形状 ——
 *  E2E 夹具与脚本不传,行为一字不变(它们不是运营动作,不该往审计流水里灌行)。 */
export interface InvocationAudit {
  actorLabel?: string | null;
}

/**
 * 按一条 INVOCATION 规则给指定用户发一笔。
 * @param opRef 操作引用(幂等键后缀)。缺省 = 每次新 UUID(弱幂等,与 grantManualBonus 同)。
 *              后台传按钮幂等 token 即可免费获得防双击。
 * @param audit 运营身份。传了就在**发放事务里**写一条 `promo_rule.invoke_grant`(T19)——
 *              审计写不进去,这一笔发放整体回滚。原来这条写在路由里、事务之外:
 *              发放已提交而审计落不下时,这笔钱没有任何痕迹。
 */
export async function grantByRuleInvocation(
  tenantId: string, ruleId: string, username: string, opRef?: string,
  audit?: InvocationAudit,
): Promise<InvocationResult> {
  // ① (退役批次2)租户开关已删除 —— 手动发放的唯一路径就是这里(旧 grantManualBonus 已删)。

  // ② 规则:ACTIVE + INVOCATION(与 sweep 只认 ACTIVE 对称;四眼审批已在转移路径上把过关)
  const rule = await prisma.promoRule.findFirst({ where: { id: ruleId, tenantId } });
  if (!rule) throw new PromoInvocationError('规则不存在');
  if (rule.status !== 'ACTIVE') throw new PromoInvocationError('规则未生效(需先通过四眼审批并激活)');
  if (rule.triggerKind !== 'INVOCATION') throw new PromoInvocationError('该规则不是手动发放(INVOCATION)类型');

  const parsed = parseRuleSpec(rule.spec);
  if (!parsed.ok) throw new PromoInvocationError(`规则 spec 无法解析:${parsed.issues.join(';')}`);
  const spec = parsed.spec;
  if (spec.trigger.kind !== 'invocation') throw new PromoInvocationError('规则内容与 INVOCATION 列不符(配置被绕过?)');

  const user = await prisma.user.findFirst({ where: { tenantId, username }, select: { id: true, status: true } });
  if (!user) throw new PromoInvocationError('用户不存在');
  if (user.status !== 'ACTIVE') throw new PromoInvocationError('用户账户不可用');

  // ③ **活动时间窗**(审查 #220)。旧 `grantManualBonus` 走 `campaignGrantable` 校验
  //    startsAt/endsAt;event 侧在 selectPromoRules、sweep 侧在候选循环前都有 —— 唯独这里
  //    漏了。后果:一条 endsAt 已过 30 天、但没人手动改成 ENDED 的 ACTIVE 规则,运营(或
  //    误操作的批量脚本)照常发得出来,而旧路径这里会抛「活动已结束」。
  const now = new Date();
  const startsAt = spec.window.startsAt ? new Date(spec.window.startsAt) : null;
  const endsAt = spec.window.endsAt ? new Date(spec.window.endsAt) : null;
  if (startsAt && startsAt > now) throw new PromoInvocationError('活动尚未开始');
  if (endsAt && endsAt < now) throw new PromoInvocationError('活动已结束(规则时间窗已过)');

  // ④ 风控硬闸(与 sweep/event 同一处,不可由规则覆盖)
  const bands = await materializedRiskBands(tenantId, [user.id]);
  const riskBand = bands.get(user.id) ?? null;
  if (riskBandBlocks(riskBand)) throw new PromoInvocationError('该用户风控档为 high,引擎级硬闸不发放');

  // ⑤ **`spec.conditions` 求值**(审查 #221)。与 sweep 同因:此前根本不看 conditions,
  //    于是被四眼审批为「只给 VIP≥3」的规则对谁都发得出来。invocation 无事件,可用的
  //    只有 player.*(event.* 已被 zod 在非事件触发上禁掉)。
  const player = await playerContextFor(tenantId, user.id, now);
  // 账户当前状态(批 1)。只在真有条件用到时才查;**不传窗口** ——
  // 手动发放没有「本期」那个量(zod 已禁 invocation 规则引用 `hasWithdrawnInWindow`)。
  const accountState = needsAccountState(spec.conditions)
    ? await accountStateFor(tenantId, user.id)
    : undefined;
  if (!conditionsMet(spec.conditions, { eventVersion: 1, asOf: now, player, accountState })) {
    throw new PromoInvocationError('该用户不满足规则条件(规则里声明的 player 条件未通过)');
  }

  // ⑥ **每人限领**(审查 #220)。DSL 的 `limits.perUser` 在 event 侧由 selectPromoRules 判、
  //    sweep 侧此前也没判 —— 而 invocation 完全不查历史笔数。「无笔数闸」本身与旧
  //    `grantManualBonus` 等价(旧的也只有预算闸),**新增的静默敞口是"声明了却不兑现"**:
  //    运营在 spec 里写下 `perUser.max=1`、四眼审过、UI 显示得清清楚楚,执行器却当它不存在。
  //    口径与 event 侧一致 —— 而"一致"不能靠这句注释:走**同一个** `priorGrantCounts`
  //    (审查 #235 抽出的单一实现)。这里原本手写了第三份 count,与影子/执行器那两份
  //    同形不同源;三份同形代码里改动一份而漏掉另外两份,diff 报表看不出来。
  //    invocation 没有"本次订单"这个概念,所以不传 anchor(全量历史都算 prior)。
  //    period(2026-07-28):按 day/week 时只数本周期内的发放,周期起点按租户 tz(offsetMin)。
  // 打码贡献范围的快照源(promoWagerScope):与预算一起取。tenant 也用于限领周期的 tz,提前取。
  const tenant = await tenantById(tenantId);
  const perUser = spec.limits.perUser;
  if (perUser) {
    // **按身份限领**(批 1,PRD §3.3D):关联账号合起来数。
    // 「同一人」的判定复用风控的关联检测(`promoIdentity`),这里不判关联。
    // ⚠️ **取不到租户行就不发**(fail-closed):退回按账号算的形态是运营手动发放
    // 成了绕过按身份限次的那个入口,而账目全对、零报错。
    let countUserIds: readonly string[] | undefined;
    if (usesIdentityScope(perUser)) {
      if (!tenant) throw new PromoInvocationError('取不到租户配置,按身份限领无法判定 —— 已拒绝发放(宁可少发)');
      countUserIds = (await identityIdsForRule(tenant, user.id, perUser)) ?? undefined;
    }
    const prior = (await priorGrantCounts(
      tenantId, user.id,
      [{ id: rule.id, sourceCampaignId: rule.sourceCampaignId, period: perUser.period, countUserIds }],
      { offsetMin: tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN },
    )).countFor(rule);
    if (prior >= perUser.max) {
      // **拒绝要说得出「命中了哪一项」**(PRD §3.3D)—— 否则运营看到「已达上限」
      // 而这个账号一次都没领过,客服无从回答。这是给运营看的,不是给玩家看的。
      const extra = countUserIds && countUserIds.length > 1
        ? `;${identityBlockReason(identitySignalsOf(perUser), countUserIds.length - 1)}`
        : '';
      throw new PromoInvocationError(`该用户已达每人限领上限(${prior}/${perUser.max})${extra}`);
    }
  }

  // ⑦ 预算档 fail-closed(声明自有预算却没配 → 拒发)
  const budgetRef = budgetRefFor(spec, { id: rule.id });
  const [snap] = await readBudgetSnapshots(tenantId, [budgetRef]);
  if (!snap.configured) throw new PromoInvocationError('规则声明了自有预算但未配置额度 —— 请先在「营销预算」配置');

  const action = spec.actions[0];
  const amountCents = amountFor(action.amount, { basisCents: 0n, depositIndex: 1 }); // fixed 忽略入参
  if (amountCents <= 0n) throw new PromoInvocationError('发放金额必须大于 0');

  // 弱幂等:opRef 缺省则每次新 key(与 grantManualBonus 逐字同语义)
  const ref = opRef ?? randomUUID();
  const idempotencyKey = keys.promo(rule.id, ref);
  const common = {
    tenantId, userId: user.id, amountCents,
    idempotencyKey, budgetRef, sourceType: 'promo',
    ruleRef: { ruleId: rule.id, version: rule.version },
    riskBand,
    sourceMeta: {
      ruleId: rule.id, ruleVersion: rule.version, ruleContentHash: rule.contentHash,
      sourceCampaignId: rule.sourceCampaignId, opRef: ref,
      eventInput: { invokedAt: new Date().toISOString() },
    },
    journalMeta: { promoRule: rule.displayName },
  } as const;

  try {
    const res = await prisma.$transaction(async (tx) => {
      // **总量闸第一行**(批 3,D-18;锁序见 promoCaps 文件头)。
      // 运营手动发的这条路**同样要过** —— 不过的话,运营自己就是那个绕过上限的入口,
      // 而上限本来就是他配的:「我配了每天最多发 1000,怎么手动发出去 3000」。
      await assertCapsInTx(tx, {
        tenantId, ruleId: rule.id, userId: user.id,
        caps: capsFromLimits(spec.limits),
        offsetMin: tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN,
        amountCents,
      });
      // (退役批次2)开关的锁内复检已随 rollback 一起删除 —— FOR SHARE 的对家不在了。
      // 加成额度(批 4b):不发钱,所以不建出款义务;预算照占。
      if (action.type === 'grantRateBoost') {
        const r0 = await grantRateBoost(tx, { ...common, reason: 'bonus_grant' });
        if (r0.granted) {
          await createBoostInTx(tx, {
            tenantId, userId: user.id, ruleId: rule.id, ruleName: rule.displayName,
            grantKey: common.idempotencyKey, kind: action.params.boostKind,
            boostBps: action.params.boostBps, quotaCents: amountCents, days: action.params.boostDays,
          });
        }
        return r0;
      }
      const granted = await (action.type === 'grantLockedBonus'
        ? grantLockedBonus(tx, {
          ...common, reason: 'bonus_grant',
          wageringRequiredCents: wageringFor(action.params, amountCents, 0n),
          expiryDays: action.params.expiryDays,
          maxConvertCents: action.params.maxConvertCents == null ? null : BigInt(action.params.maxConvertCents),
          // 打码贡献范围(2026-07-25 接线;此前三个执行器都没传,见 promoRules 的说明)。
          wageringGameScope: promoWagerScope(action.params.wageringScope, tenant) as Prisma.InputJsonValue | undefined,
          // MANUAL 无自然锚:sourceRef=null(与 grantManualBonus 同;弱幂等由 opRef 键承载)。
          campaignId: rule.sourceCampaignId, sourceRef: null,
        })
        : creditCash.grant(tx, { ...common, reason: 'bonus_grant' }));
      // 出款条件义务:**同一个事务**(见 `promoWithdrawalHolds` 文件头口径①)。
      // 手动发放没有充值上下文,所以基数只能是这笔奖励本身 —— `DEPOSIT_PLUS_BONUS`
      // 在这种触发下已被 zod 挡掉,走不到这里。
      if (granted.granted) {
        await createHoldsInTx(tx, {
          tenantId, userId: user.id, ruleId: rule.id, ruleName: rule.displayName,
          grantKey: common.idempotencyKey,
          bonusGrantId: (granted as { bonusGrantId?: string }).bonusGrantId ?? null,
          withdrawal: spec.withdrawal,
          basisCents: amountCents,
        });
      }
      // **审计与发放同一事务**(T19)。挂在 `audit` 上:传了才写 —— 自动 / 脚本路径不传,
      // 行为与改造前逐字相同。**幂等短路不写**:`granted.granted === false` 意味着这一笔
      // 之前就发过(同 opRef 重投),这次一分钱没动,再记一条会让审计流水里凭空多出一次发放。
      if (audit && granted.granted) {
        await writeAudit({
          tenantId, actorLabel: audit.actorLabel ?? null, action: 'promo_rule.invoke_grant',
          targetType: 'PromoRule', targetId: rule.id,
          metadata: { username, amountCents: amountCents.toString(), granted: true, grantId: granted.grantId ?? null },
          tx,
        });
      }
      return granted;
    });
    return { granted: res.granted, grantId: res.grantId, amountCents: amountCents.toString() };
  } catch (e) {
    // **总量闸要先判**:它继承了 `RewardBudgetError`,不先接的话运营看到的是
    // 「预算不足,发放被拒」—— 而预算明明还有,他会去改一个不用改的数。
    if (e instanceof PromoCapError) throw new PromoInvocationError(e.message);
    if (e instanceof RewardBudgetError) throw new PromoInvocationError('预算不足,发放被拒');
    throw e;
  }
}
