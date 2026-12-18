// 「市场分层」因子的打分口径(**纯模块,无 IO**)。
//
// 现有三种曲线吃的都是数值(金额/天数/笔数/bps),而市场分层吃的是**国家码**。
// 把它单独抽出来而不是塞进 `evalCurve` 的 switch,是为了让它能被真实数据形状直接喂进去跑 ——
// 2026-07-31 的教训:凡是「判定口径」,守卫必须是跑一遍,不能是 grep 源码
// (见 `.claude/rules/change-discipline.md` ②ˣ)。

export interface CategoriesCurve {
  kind: 'categories';
  /** 分组之间**不许有重叠国家**(zod superRefine 拦),否则同一个国家会有两个分数。 */
  groups: { countries: string[]; pct: number }[];
  /** 没被任何分组列出的国家用这个达成率。 */
  defaultPct: number;
}

const clampPct = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/**
 * 国家码 → 达成率 bps(0–10000),与另外三种曲线的产出口径一致。
 *
 * **`country` 为 null / 空 时调用方不应走到这里** —— 那种情况要记「无数据」,
 * 由引擎把它排除出权重归一。这里若收到空值,按 defaultPct 处理只是兜底,
 * 不代表「未识别 = 默认档」(那会让没认出国家的玩家被当成某个真实市场对待)。
 */
export function categoriesCurveValue(curve: CategoriesCurve, country: string): number {
  const c = country.trim().toUpperCase();
  for (const g of curve.groups) {
    if (g.countries.some((x) => x.trim().toUpperCase() === c)) return clampPct(g.pct) * 100;
  }
  return clampPct(curve.defaultPct) * 100;
}

/** 分组里出现在多个组的国家码(zod 校验与 UI 提示共用同一份判定)。 */
export function duplicateCountries(groups: { countries: string[] }[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const g of groups) {
    for (const raw of g.countries) {
      const c = raw.trim().toUpperCase();
      if (!c) continue;
      if (seen.has(c)) dup.add(c);
      seen.add(c);
    }
  }
  return [...dup].sort();
}

/**
 * 国家码 → 可读名。用运行时自带的 `Intl.DisplayNames`,**不维护一张 250 行的对照表**
 * (那张表必然漏、必然过期,而且是纯体力活)。
 * 格式不合法(非两位字母)才原样返回;两位但未分配的代码 `Intl` 会给「未知地区」——
 * 这比原样吐一个代码好,而且我方只存数据集里校验过的代码,实践中不会走到。
 */
export function countryName(code: string, locale = 'zh-CN'): string {
  const c = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return c || '—';
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(c) ?? c;
  } catch {
    return c;
  }
}
