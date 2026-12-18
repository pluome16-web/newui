import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { promoRuleStats } from '@/lib/promoRuleStats';
import { STATS_WINDOWS } from '@/lib/promoStatsSpec';

// 单条活动的数据下钻(PRD 2026-08-08 §3.3,批 1)。**只读**。
//
// 租户来自会话(`tenantOnly`),**不从 query 取** —— 传参的 tenantId 是被污染的来源。
// `promoRuleStats` 内部再按 (id, tenantId) 查一次规则:查不到就是别家的 id,回 404。
// 那道闸在服务层而不是这里,是因为**下钻数据会被其它调用方复用**(报表、将来的导出),
// 闸放在路由上的话,下一个调用方会漏掉它。
//
// `days` 不传 = **全期**(默认口径:运营点开一条活动,先想知道的是总账)。
// 非法值也落回全期 —— 夹取在 `clampStatsDays`,不在这里重写一遍。

export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const days = new URL(req.url).searchParams.get('days');

    const stats = await promoRuleStats(operator.tenantId!, params.id, { days });
    if (!stats) return jsonError('活动不存在', 404);

    return jsonOk({
      ...stats,
      // BigInt 逐个转字符串:`jsonOk` 会做 BigInt 安全序列化,这里显式转是为了让
      // 前端拿到的形状是**确定的字符串**,不必猜某个字段这次是不是数字。
      locked: {
        ...stats.locked,
        grantedCents: stats.locked.grantedCents.toString(),
        convertedCents: stats.locked.convertedCents.toString(),
        forfeitedCents: stats.locked.forfeitedCents.toString(),
        wageringCents: stats.locked.wageringCents.toString(),
      },
      cash: { ...stats.cash, amountCents: stats.cash.amountCents.toString() },
      budget: {
        ...stats.budget,
        budgetCents: stats.budget.budgetCents?.toString() ?? null,
        grantedCents: stats.budget.grantedCents.toString(),
        remainingCents: stats.budget.remainingCents?.toString() ?? null,
      },
      trend: stats.trend.map((p) => ({
        ...p, lockedCents: p.lockedCents.toString(), cashCents: p.cashCents.toString(),
      })),
      // 可切的窗口档随结果下发,**前端不写死** —— 写死的那份迟早与后端的夹取对不上,
      // 表现是某个档点了没反应(后端落回全期,而按钮还高亮着)。
      windowOptions: STATS_WINDOWS,
    });
  } catch (e) {
    return handleError(e);
  }
}
