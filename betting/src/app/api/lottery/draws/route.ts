import { requireUser } from '@/lib/auth';
import { loadLotteryConfig, currentDraw, nextScheduledDraw, recentSettled, pendingResultDraw } from '@/lib/lottery';
import { historyForPlayer } from '@/lib/lotteryHistory';
import { hasRuleDoc } from '@/lib/lotteryRuleDoc';
import { playerDrawsPayload, PLAYER_RECENT_LIMIT } from '@/lib/lotteryPlayerSpec';
import { jsonOk, handleError } from '@/lib/api';

// 玩家端六合彩首屏数据:配置(赔率/限额/映射)+ 当前可投注期 + 近期开奖。租户作用域取会话。
// 这里只取数;生肖 / 五行取哪一年由 lotteryPlayerSpec 决定(一律读期次快照,不读配置顶层旧字段)。
export async function GET() {
  try {
    const user = await requireUser();
    const cfg = await loadLotteryConfig(user.tenantId);
    if (!cfg.enabled) return jsonOk({ enabled: false });
    // 近期开奖 30 期:玩家端要拿它画路单(大小/单双/家野肖)与历史弹窗。
    // 导入的历史开奖另取(T15,**不改 `recentSettled`**),合并口径在 `mergeRecentWithHistory`:同一天以已结算正式期次为准。
    // 玩法规则(T16)这里**只问有没有**(`hasRuleDoc` 只选 id),原文由玩家点开时走 `/api/lottery/rules` 另取。
    // 下一期(2026-09-17):没有在卖期时,玩家页据它分「即将开盘」与「暂无下期」,并展示它的赔率。
    const [draw, next, recent, imported, hasRules] = await Promise.all([
      currentDraw(user.tenantId), nextScheduledDraw(user.tenantId), recentSettled(user.tenantId, 'hk6', PLAYER_RECENT_LIMIT), historyForPlayer(user.tenantId, 'hk6'),
      hasRuleDoc(user.tenantId, 'hk6'),
    ]);
    // 上一期是否正在开奖中(已封盘未结算,且非当前展示期)→ 上期位置显示「待开奖」。
    const pendingPrev = await pendingResultDraw(user.tenantId, 'hk6', draw?.id);
    return jsonOk(playerDrawsPayload({ cfg, draw, next, recent, pendingPrev, imported, hasRules, now: new Date() }));
  } catch (e) {
    return handleError(e);
  }
}
