import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { pendingTargets } from '@/lib/approvals';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { prisma } from '@/lib/prisma';
import { enrollmentCounts } from '@/lib/promoOptIn';
import { requiresOptIn } from '@/lib/promoOptInSpec';
import { requiresReview } from '@/lib/promoApplicationSpec';
import { applicationCounts } from '@/lib/promoApplications';
import { parseRuleSpec } from '@/lib/promoRules';
import { listPromoRules, createPromoRule, PromoRuleAdminError } from '@/lib/promoRuleAdmin';
import { listPromoRuleBudgets } from '@/lib/rewardBudgetAdmin';
import { listPromoCapStatus } from '@/lib/promoCaps';
import { tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from '@/lib/tenant';
import { tenantById } from '@/lib/tenant';
import { isLlmReady } from '@/lib/llm/config';
import { toMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { TRIGGER_EVENTS_2A, RULE_ACTIONS_2A, CONDITION_FIELDS } from '@/lib/promoRules';

// L3 规则列表 + 新建(阶段 2a A6;POST 由审查 #229 补)。租户业务端点:`tenantOnly` 拒绝
// 平台运营 —— 平台不代租户运营营销规则(与 campaigns / reward-budgets 等端点一致)。
//
// ── 关于「2a 没有创建入口」这条旧决定 ──────────────────────────────────────
// 原话是:在规则没有任何复核手段之前提供"新建"按钮,等于鼓励人手写一条没人看过的
// 发钱规则。那个顾虑在 2a 成立,但"没有创建入口"这件事本身后来变成了新缺陷:切换后
// 运营想上新活动,新引擎没有入口,旧「营销活动」页却还能建 —— 建出来的活动因三条
// 发放路径都已让位而**永久静默**,且全链路零提示。所以这里开 POST,并且**只能创建
// DRAFT**:草稿不参与任何匹配,必须由人显式「启用」才会真实发钱(研发期不走双人复核,
// 这一步就是唯一的人工闸)。

export async function GET() {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const [rules, ruleBudgets, tenant] = await Promise.all([
      listPromoRules(tenantId), listPromoRuleBudgets(tenantId), tenantById(tenantId),
    ]);
    // 「哪些活动正在等审批」—— 去重的界面一半:不显示的话第二个人会再点一次「启用」。
    const inApproval = await pendingTargets(tenantId, 'promo.activate', rules.map((r) => r.id));
    // 「哪些活动的总量闸满了」(批 3)。**只对声明了闸的活动查** —— 没配的零开销。
    // 不下发这一条的后果与「预算未配」同型:状态写着生效中、实际一分不发,列表看不出来。
    const capStatus = await listPromoCapStatus(
      tenantId, rules, tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN,
    );
    // 「这条要报名的活动有多少人报了名」(2026-09-13 报名制)。**只对要求报名的活动查**。
    // 它回答的是运营唯一分得清那两件事的问题:0 人 = 没人报名,去推广;
    // 有人报名却没发出钱 = 条件没人满足,去改条件。两者的处置动作完全相反,
    // 而在后台其余地方它们长得一模一样。
    const optInRuleIds = rules
      .filter((r) => { const p = parseRuleSpec(r.spec); return p.ok && requiresOptIn(p.spec); })
      .map((r) => r.id);
    const enrolled = await enrollmentCounts(prisma, tenantId, optInRuleIds);
    // 「这条要人工审核的活动,有多少笔挂着没人处理、有多少笔已经超时作废」(2026-09-18 批 3)。
    // **超时作废那个数是承重的**:它是运营唯一能看见「这一期有 N 笔钱因为没人审而没发出去」
    // 的地方 —— 不数的话那就是这套机制自己要防的「静默挂到过期」。
    const reviewRuleIds = rules
      .filter((r) => { const p = parseRuleSpec(r.spec); return p.ok && requiresReview(p.spec); })
      .map((r) => r.id);
    const reviewCounts = await applicationCounts(tenantId, reviewRuleIds);
    return jsonOk({
      rules: rules.map((r) => ({ ...r, inApproval: inApproval.has(r.id) })),
      // **要报名的活动才有这一项**;不要求报名的活动压根不在这个表里(不是 0,是没有)——
      // 前端据此决定要不要出那一行,而「0 人报名」本身是最该被看见的一档。
      enrollments: optInRuleIds.map((id) => ({ ruleId: id, count: enrolled.get(id) ?? 0 })),
      // 同上:**要审核的活动才有这一项**,不要审核的压根不在表里(不是 0,是没有)。
      reviews: reviewRuleIds.map((id) => ({ ruleId: id, ...(reviewCounts.get(id) ?? { pending: 0, expired: 0 }) })),
      // 预算随规则一起下发(2026-07-25)。分在两个页面的后果是没人看:预算未配 =
      // rule 档 fail-closed = 该规则一分不发,而规则列表上完全看不出来。
      ruleBudgets,
      capStatus,
      // 准入面随接口下发,让前端的说明文字与后端的真实枚举同源(而不是各写一份会漂移的)
      // 大白话建活动能不能用。**随列表下发,不让前端靠"点一次失败"去发现** ——
      // 否则运营的第一次尝试必然是一次白等 + 一条报错。
      llmReady: tenant ? isLlmReady(tenant) : false,
      // AI 对话面板的本地暂存键。**按租户 + 操作员隔离** —— 同一台电脑换个人登录,
      // 不该看到别人没说完的草稿。前端拼不出来(它没有这两个 id),所以由后端下发。
      draftScope: `${operator.tenantId ?? '-'}:${operator.id}`,
      admission: {
        events: [...TRIGGER_EVENTS_2A],
        actions: [...RULE_ACTIONS_2A],
        conditionFields: [...CONDITION_FIELDS],
      },
    });
  } catch (e) {
    return handleError(e);
  }
}

const createSchema = z.object({
  displayName: z.string().min(1).max(80),
  description: z.string().max(500).nullable().optional(),
  spec: z.unknown(),
  priority: z.number().int().min(0).max(10_000).optional(),
  visible: z.boolean().optional(),
  // 活动预算(向导第四步)。`null` = **显式**无限额;不传 = 不建行(仅程序化调用)。
  // 金额走字符串 + toMinorUnits 的十进制 BigInt 换算,不碰浮点(金额红线)。
  budget: z.string().regex(/^\d+(\.\d{1,2})?$/, '预算金额格式错误').nullable().optional(),
  /** 这份配置是谁产的。只放行 `AI` 一档 —— 别的值没有意义,而「能从请求里随便写来源」
   *  会让这一列不再是事实。缺省 = 人工。 */
  source: z.literal('AI').optional(),
  /**
   * **提交前二次确认的回执**(2026-09-11 用户要求,PRD D-19)。
   *
   * 为什么要留痕:这一版把「本活动参与者的提现要不要人工稽核」摆到了提交前那张卡上,
   * 而**本批还没有出款条件积木**,所以每一条新活动都是「不额外稽核」。运营按下
   * 「已知悉,提交」这个动作本身就是一个决定,它必须能被追溯到人。
   *
   * `ackNoReview` 恒为 true(卡上只有这一个确认键);留着这个字段是因为批 2 加了出款
   * 积木之后,它会变成「有稽核 / 没稽核」两种回执,那时不需要再改一遍接口形状。
   * `aiGuessed` = 提交时还有哪几块是 AI 补的(正常情况是空数组 —— 有黄块不让提交)。
   */
  confirm: z.object({
    ackNoReview: z.boolean(),
    aiGuessed: z.array(z.string()).max(50).optional(),
  }).strict().optional(),
}).strict();

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const parsed = createSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误', 400);

    const rule = await createPromoRule(tenantId, {
      displayName: parsed.data.displayName,
      description: parsed.data.description ?? null,
      spec: parsed.data.spec,
      priority: parsed.data.priority,
      visible: parsed.data.visible,
      budget: parsed.data.budget === undefined
        ? undefined
        : { cents: parsed.data.budget === null ? null : toMinorUnits(parsed.data.budget, ACCOUNT_CURRENCY) },
      source: parsed.data.source,
    });
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'promo_rule.create',
      targetType: 'PromoRule', targetId: rule.id,
      // 预算进创建审计:它和规则同事务落库,事后追「这条活动的初始额度是谁定的」看这一条
      metadata: {
        displayName: rule.displayName, triggerKind: rule.triggerKind, contentHash: rule.contentHash,
        budget: parsed.data.budget === undefined ? 'unset' : (parsed.data.budget ?? 'unlimited'),
        source: rule.source,
      },
    });
    // **二次确认单独一条审计**,不并进 create 的 metadata(2026-09-11)。
    // 并进去的话,「谁确认了这条活动不额外稽核」这件事就只能靠翻创建记录里的一个字段,
    // 而它与「谁建的这条活动」是两个问题 —— 改配置重提交时,前者会再发生一次,后者不会。
    if (parsed.data.confirm) {
      await writeAudit({
        tenantId, actorLabel: operator.email, action: 'promo_rule.submit_confirm',
        targetType: 'PromoRule', targetId: rule.id,
        metadata: {
          displayName: rule.displayName,
          contentHash: rule.contentHash,
          // 本批恒 true(出款积木批 2 才有)。批 2 起它会变成「有稽核 / 没稽核」的回执。
          ackNoReview: parsed.data.confirm.ackNoReview,
          withdrawalReview: 'none',
          aiGuessed: parsed.data.confirm.aiGuessed ?? [],
        },
      });
    }
    return jsonOk({ rule });
  } catch (e) {
    if (e instanceof PromoRuleAdminError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
