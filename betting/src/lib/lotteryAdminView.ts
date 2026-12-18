// 六合彩后台两处**展示口径**(T08,2026-09-13)。纯函数、无 IO、无 `server-only`,
// 单测在 `test/lotteryAdminTzInput.test.ts`。
//
// 放在这里而不是 `lotteryConfig.ts`:那份是判定层(建期 / 结算共用),这里只是把判定层的结论
// 组合成页面要显示的东西,**不新增任何判定**。

import { drawDateOrFallback, lotteryDayOf, resolveYearMappingByDay, zodiacNumbers, type YearMappingSource } from './lotteryConfig';

/** 赔率编辑器选项标签要用的两组号码(特肖 / 连肖按生肖分组,五行按五行分组)。 */
export interface OddsEditorLabels { zodiacYear: string; zodiacNumbers: Record<string, number[]>; wuxing: Record<string, number[]> }

/**
 * 某一个彩种日历日(UTC+8,`YYYY-MM-DD`)生效的那一年的号码分组。
 *
 * ⚠️ 原来两个编辑器都读配置**顶层**的 `wuxing` —— 那一格是建配置时的初值,跨春节之后就是旧年的
 * (后台也没有任何入口改它)。生肖年判定**只走 `resolveYearMappingByDay`**,这里不另写一份。
 * 用宽容版而不是建期那个严格版:这里只是标签,没配年映射时不该让编辑器打不开。
 */
export function oddsEditorLabelsForDay(cfg: YearMappingSource, day: string): OddsEditorLabels {
  const m = resolveYearMappingByDay(cfg, day);
  return { zodiacYear: m.zodiacYear, zodiacNumbers: zodiacNumbers(m.zodiacYear), wuxing: m.wuxing };
}

/** 默认赔率模板的编辑器:按**今天**(UTC+8)生效的那一年。 */
export function templateEditorLabels(cfg: YearMappingSource, now: Date): OddsEditorLabels {
  return oddsEditorLabelsForDay(cfg, lotteryDayOf(now));
}

/**
 * 「本期赔率」编辑器:按**这一期的开奖日期**生效的那一年(存量空值退到截止时间那一天,与列表同一条兜底)。
 * 建期时快照进本期的生肖年也是按开奖日期解析的,所以一期在春节后开奖、提前建好的草稿,标签就是新一年的号码。
 */
export function drawEditorLabels(cfg: YearMappingSource, draw: { drawDate: string | null; closeAt: string }): OddsEditorLabels {
  return oddsEditorLabelsForDay(cfg, drawDateOrFallback(draw.drawDate, new Date(draw.closeAt)));
}
