import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { toMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { listRewardBudgets, setRewardBudget, listPromoRuleBudgets, setPromoRuleBudget, REWARD_SCOPE_KEYS, RewardBudgetAdminError } from '@/lib/rewardBudgetAdmin';
import { BUDGET_SEMANTICS } from '@/lib/rewardScopes';

// 机制预算配置面(T5)。租户业务端点:`tenantOnly` 拒绝平台运营 ——
// 平台不代租户运营营销预算(与 campaigns / cashback 等端点一致)。

export async function GET() {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    // tenantOnly 已保证非 null;这里再断言一次让类型收窄,也避免将来改动放宽了没人发现。
    const tenantId = operator.tenantId!;
    const [budgets, ruleBudgets] = await Promise.all([listRewardBudgets(tenantId), listPromoRuleBudgets(tenantId)]);
    return jsonOk({ budgets, ruleBudgets, semantics: BUDGET_SEMANTICS });
  } catch (e) {
    return handleError(e);
  }
}

// '' 或 null → 无限额;否则金额字符串,走 BigInt 精确换算,不碰浮点。
// 注意语义按分组分叉:机制预算「无限额」= 缺省态;规则预算「无限额」= 显式决定
// (未配置 = 停发,rule 档 fail-closed —— 见 rewardBudgetAdmin.ts)。
const budgetValue = z.string().regex(/^\d+(\.\d{1,2})?$/, '金额格式错误').or(z.literal('')).nullable();
const schema = z.discriminatedUnion('target', [
  z.object({ target: z.literal('scope'), scopeKey: z.enum(REWARD_SCOPE_KEYS), budget: budgetValue }),
  z.object({ target: z.literal('rule'), ruleId: z.string().min(1), budget: budgetValue }),
]);

export async function PUT(req: Request) {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误', 400);

    const d = parsed.data;
    const budgetCents = d.budget === null || d.budget === '' ? null : toMinorUnits(d.budget, ACCOUNT_CURRENCY);
    if (d.target === 'scope') {
      const row = await setRewardBudget(tenantId, d.scopeKey, budgetCents);
      await writeAudit({
        tenantId, actorLabel: operator.email, action: 'reward_budget.set',
        targetType: 'RewardBudget', targetId: d.scopeKey,
        // 记下改动时的 grantedCents:事后追"额度是什么时候被调高的、当时已花多少"要靠它
        metadata: { scopeKey: d.scopeKey, budgetCents: budgetCents === null ? null : budgetCents.toString(), grantedCents: row.grantedCents.toString() },
      });
      return jsonOk({ budget: row });
    }
    const row = await setPromoRuleBudget(tenantId, d.ruleId, budgetCents);
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'reward_budget.set_rule',
      targetType: 'RewardBudget', targetId: d.ruleId,
      metadata: { ruleId: d.ruleId, budgetCents: budgetCents === null ? null : budgetCents.toString(), grantedCents: row.grantedCents.toString() },
    });
    return jsonOk({ ruleBudget: row });
  } catch (e) {
    if (e instanceof RewardBudgetAdminError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
