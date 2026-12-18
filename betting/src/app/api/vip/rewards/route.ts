import { requireUser } from '@/lib/auth';
import type { EventType } from '@/lib/eventTypes';
import { prisma } from '@/lib/prisma';
import { jsonOk, handleError } from '@/lib/api';
// 「事件 → 带名字的明细行」只有一份实现,手机端那一页调的是同一个函数
// (2026-09-12 收敛:这段名字解析原来整段长在本文件里,而两个接口都要它 ——
//  抄第二份的形态是同一个场馆在两页上叫两个名字)。剥前缀的那一份也在纯层。
import { rebateDetailRows } from '@/lib/rebateDetailFeed';
import { vipRewardHistory } from '@/lib/vipRewardHistory';

// Player VIP earnings: 返水明细 + 礼金记录 (VipReward)。
// 返水明细读 AnalyticsEvent 'rebate.settled'(领取制 PRD 2026-07-13:计提不再写账本分录,
// 事件在计提事务内 emit,是明细唯一数据源):实时=逐笔一条,日结=每日每组一条(已汇总)。
// 老事件无 groupName/dateKey/gameCode → 各自回退。Read-only, tenant+user scoped。
export async function GET() {
  try {
    const user = await requireUser();
    const scope = { tenantId: user.tenantId, userId: user.id };

    const [events, rewardRecords] = await Promise.all([
      prisma.analyticsEvent.findMany({
        where: { ...scope, type: 'rebate.settled' satisfies EventType }, // 读侧同源:拼错=静默空结果
        orderBy: { occurredAt: 'desc' },
        take: 300,
      }),
      // 礼金流水的映射**只有一份实现**(`vipRewardHistory`),后台 360 抽屉调的是同一个函数 ——
      // 各写一遍的形态是客服照着后台念的数与玩家页上的对不上(2026-09-05,T14)。
      vipRewardHistory(scope),
    ]);

    // 明细行的名字(场馆当前名字 / 老分组键名册 / 实时行的游戏名)由 `rebateDetailRows` 算,
    // 三个来源任一段取不到只让那一档回落,**不整页失败** —— 这一页的主体是钱。
    const rebateDetail = await rebateDetailRows(user.tenantId, events);

    return jsonOk({
      rebateDetail,
      rewardRecords,
    });
  } catch (e) {
    return handleError(e);
  }
}
