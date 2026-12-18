// 流失风险打分(2026-08-02)。**纯判定,无 IO,可单测。**
//
// ── 先说清楚这不是什么 ────────────────────────────────────────────────────
// 它**不是一个训练出来的模型**,今天也不可能是:模型要训练需要几个月的历史,
// 而画像快照与行为埋点是 2026-08-02 才开始攒的。用两个种子用户训出来的东西是垃圾,
// 而**一个假装成模型的东西比一条诚实的规则危险得多** —— 没人会去质疑"模型说的"。
//
// 它是什么:一个**权重写在数据里、每一分都说得出理由**的评分口径。
// 与现有「生命周期」的区别不是精度,是形态:
//   · 生命周期是**二分标签**(流失了 / 没流失),只有跨过阈值那一刻才变;
//   · 这里是**连续排序**,原则上运营可以「把最危险的 200 人捞出来发挽留活动」。
//
// ⚠️ **2026-08-03 勘误:上面那句话现在还兑现不了。** 分数只有**逐个用户**的出口
// (360 抽屉里看一个人),而:用户列表没有这一列、不能按它排序或筛选,
// 圈人条件的字段白名单里也没有它。也就是说**算出来的分没有任何批量出口** ——
// 「捞 200 人」这个动作今天在后台做不到。
// 这是典型的「算得对、但没人能用」:判定层完美,产品面缺一截。
// 补法(记在 backlog):用户列表加一列 + 排序,或把它加进圈人条件的字段白名单 —— 二选一即可解锁。
//
// ── 升级路径(为什么权重是数据不是代码)──────────────────────────────────
// 系数放在 `CHURN_MODEL` 这张表里,换成训练出来的系数 = 改一份数据 + bump 版本,
// **不动任何判定代码**。评估口径是本文件里的 `liftAtK()`:量「按分数排序后,
// 最危险的前 K% 里真实流失的比例是整体的几倍」。
//
// ⚠️ **2026-08-03 勘误:本行原写「评估脚本(`scripts/churn-eval.ts`)」—— 那个文件不存在。**
// 存在的只有上面这个纯函数,**没有任何东西把真实数据喂给它**。于是下面那句纪律
// (「没有评估口径就换模型,和没换是一回事」)今天**执行不了** —— 它没有可跑的载体。
// 一句指着不存在文件的说明,比写「还没有」更糟:它让人以为这道闸已经在了。
// (同型教训见 `change-discipline.md`「历史 = 空」那一行:一条指着不存在文件的「已测」
//  比写「未测」更危险,它让人不再去看这个维度。)
// 补法(记在 backlog):写一个跑 `liftAtK` 的脚本,输入=某个时间点的特征快照 + 之后是否真流失。
// 没有评估口径就换模型,和没换是一回事 —— 只是换了个说法。

/** 打分用到的特征。全部来自画像特征库(`profileMetricDefs`),命名保持一致。 */
export interface ChurnFeatures {
  /** 距最近一次下注的天数;从未下注 = null */
  recencyDays: number | null;
  /** 近 30 天有下注的天数 */
  activeDays30: number | null;
  /** 前一窗口活跃天数(用于看趋势) */
  activeDaysPrev: number | null;
  /** 近窗口活跃天数 */
  activeDaysRecent: number | null;
  /** 账龄(天) */
  tenureDays: number | null;
  /** 在库余额占比(bps):钱还在账上的人跑不远 */
  balanceRatioBps: number | null;
  /** 近 90 天提现笔数:连续提现是走人的前兆 */
  withdrawCount90: number | null;
}

export interface ChurnFactor {
  /** 运营看得懂的一句话 */
  label: string;
  /** 这一项贡献了多少分(正 = 更危险) */
  points: number;
}

export interface ChurnResult {
  /** 0-100,越高越可能流失;特征不足时为 null(**不是 0**) */
  score: number | null;
  band: 'high' | 'medium' | 'low' | null;
  /** 逐项理由,按贡献从大到小。运营不接受一个说不出为什么的数字。 */
  factors: ChurnFactor[];
  /** 没打出分时的原因,直接给人看 */
  reason: string | null;
  modelVersion: number;
}

/**
 * 模型系数表。**这就是"模型"本体** —— 换成训练结果时改这里、bump 版本,判定代码不动。
 *
 * 当前是**基线口径**(v1,人工设定):它编码的是几条行业常识,而不是从数据里学到的规律。
 * 每一条的方向都能用一句话解释,所以运营看到理由不会觉得莫名其妙。
 */
export const CHURN_MODEL = {
  version: 1,
  /** 基线口径:未经真实历史训练。评估脚本跑出来的 lift 才是它的真实水平。 */
  trained: false,
  /** 分档线:高危 ≥70,中危 ≥40 */
  highAt: 70,
  mediumAt: 40,
  weights: {
    /** 多久没来:14 天内不扣分,之后每天 2 分,封顶 45。
     *  **封顶值是有含义的**:它与 inactivity 的 25 相加正好等于高危线 70 ——
     *  即「最久没来 + 完全不活跃」这两个最强信号同时拉满,判定就是高危,
     *  不需要再叠加"账上没钱"之类的次要信号。第一版封顶写 40,两个信号拉满只有 65,
     *  于是「三个月没来但账上还有钱」的人永远进不了高危名单 —— 这条是单测抓出来的。 */
    recency: { graceDays: 14, perDay: 2, cap: 45 },
    /** 近 30 天活跃天数越少越危险:0 天 = 25 分,10 天以上 = 0 分 */
    inactivity: { zeroDaysPoints: 25, fadeAtDays: 10 },
    /** 活跃度腰斩(近窗 < 前窗一半):20 分。这是"正在走"而不是"已经走了"的信号 */
    decline: { points: 20, ratioPct: 50 },
    /** 账上没钱:余额占比 < 5% 记 10 分 —— 钱还在账上的人跑不远 */
    emptyBalance: { points: 10, belowBps: 500 },
    /** 近 90 天提现 ≥3 笔:8 分。连续提现常常是搬家的前奏 */
    cashingOut: { points: 8, atLeast: 3 },
    /** 新人保护:账龄 ≤7 天的人还没形成习惯,不该被判成"要流失" */
    newbieGraceDays: 7,
  },
} as const;

/**
 * 打分。**特征不足时返回 null 而不是 0** —— 0 分意思是「很安全」,
 * 和「我们不知道」正好相反;把两者混成一个数字,运营就会把没数据的人当成健康用户。
 */
export function churnRisk(f: ChurnFeatures): ChurnResult {
  const W = CHURN_MODEL.weights;
  const base: ChurnResult = { score: null, band: null, factors: [], reason: null, modelVersion: CHURN_MODEL.version };

  // 从未下注的人不参与流失打分:他还没"来"过,谈不上"走"。
  if (f.recencyDays == null) {
    return { ...base, reason: '从未下注 —— 还没形成行为,不参与流失打分(这不等于安全)' };
  }
  if (f.tenureDays != null && f.tenureDays <= W.newbieGraceDays) {
    return { ...base, reason: `注册不满 ${W.newbieGraceDays} 天 —— 新人还没形成习惯,判"要流失"没有意义` };
  }

  const factors: ChurnFactor[] = [];

  const overdue = Math.max(0, f.recencyDays - W.recency.graceDays);
  if (overdue > 0) {
    factors.push({ label: `${f.recencyDays} 天没有下注`, points: Math.min(overdue * W.recency.perDay, W.recency.cap) });
  }

  if (f.activeDays30 != null && f.activeDays30 < W.inactivity.fadeAtDays) {
    const pts = Math.round(W.inactivity.zeroDaysPoints * (1 - f.activeDays30 / W.inactivity.fadeAtDays));
    if (pts > 0) factors.push({ label: `近 30 天只活跃 ${f.activeDays30} 天`, points: pts });
  }

  if (f.activeDaysPrev != null && f.activeDaysRecent != null
    && f.activeDaysPrev > 0 && f.activeDaysRecent * 100 < f.activeDaysPrev * W.decline.ratioPct) {
    factors.push({ label: `活跃度腰斩(${f.activeDaysPrev} 天 → ${f.activeDaysRecent} 天)`, points: W.decline.points });
  }

  if (f.balanceRatioBps != null && f.balanceRatioBps < W.emptyBalance.belowBps) {
    factors.push({ label: '账上几乎没有余额', points: W.emptyBalance.points });
  }

  if (f.withdrawCount90 != null && f.withdrawCount90 >= W.cashingOut.atLeast) {
    factors.push({ label: `近 90 天提现 ${f.withdrawCount90} 笔`, points: W.cashingOut.points });
  }

  const score = Math.min(100, factors.reduce((sum, x) => sum + x.points, 0));
  factors.sort((a, b) => b.points - a.points);
  return {
    score,
    band: score >= CHURN_MODEL.highAt ? 'high' : score >= CHURN_MODEL.mediumAt ? 'medium' : 'low',
    factors,
    reason: null,
    modelVersion: CHURN_MODEL.version,
  };
}

/** 分档的中文名(后台展示单源,别在页面里各写一遍)。 */
export const CHURN_BAND_LABEL: Record<'high' | 'medium' | 'low', string> = {
  high: '高危',
  medium: '关注',
  low: '稳定',
};

/**
 * 排序质量评估(lift@K):把人按分数从高到低排,前 K% 里真实流失的比例,
 * 除以整体流失率。**1.0 = 和瞎猜一样**,越高说明排序越有用。
 *
 * 为什么必须有这个函数:没有它,「换了个更好的模型」是一句无法证伪的话。
 * 有了它,换系数之前先跑一遍 —— 没变好就不换。
 */
export function liftAtK(ranked: Array<{ score: number | null; churned: boolean }>, kPct: number): {
  lift: number | null; baseRate: number; topRate: number; n: number; topN: number;
} {
  const scored = ranked.filter((r) => r.score != null) as Array<{ score: number; churned: boolean }>;
  const n = scored.length;
  if (n === 0) return { lift: null, baseRate: 0, topRate: 0, n: 0, topN: 0 };
  const baseRate = scored.filter((r) => r.churned).length / n;
  const topN = Math.max(1, Math.round((n * kPct) / 100));
  const top = [...scored].sort((a, b) => b.score - a.score).slice(0, topN);
  const topRate = top.filter((r) => r.churned).length / topN;
  // 整体流失率为 0 时 lift 无意义(分母为 0)—— 返回 null 而不是 Infinity 或 0
  return { lift: baseRate > 0 ? topRate / baseRate : null, baseRate, topRate, n, topN };
}

