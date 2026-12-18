/**
 * 六合彩两个风险信号的**计数口径**(平台报表「风险敞口」那张表的两列)。
 *
 * ── 为什么单独一个文件 ──────────────────────────────────────────────────────
 * 取数在 `platformReports.ts`,那个文件顶上有 `import 'server-only'` ——
 * 口径写在里面等于**零单测且不报错**(纪律 ②ᶜ)。所以口径搬到这里:无 IO、无
 * `server-only`,能被喂真实数据形状跑一遍(纪律 ②ˣ:grep 源码只能证明某个符号
 * 出现过,永远证明不了它此刻算的是什么)。
 *
 * ── 两列都按「期数」算,不按人次 ────────────────────────────────────────────
 * 整期冲正与整期作废退款都是**每个参与的玩家各一条分录**(`lottery.ts` 逐用户
 * `postJournal`)。数分录条数的话,一期 50 个玩家会显示「50」,而实际只发生了
 * 1 期 —— 两列并排在同一张表里,超管读到的是「这家冲正 50 次、封盘后作废 1 次」,
 * 而真实是 1 比 1(审核件 R-4 = A)。
 *
 * SQL 只负责「过滤 + 按 (租户, 期次) 折成一行」,**折成期数这一步在这里** ——
 * 这样「一期 N 人算 1」才是一条能被证伪的行为断言,而不是一句 SQL 注释。
 * 入参里的 `n`(该期的分录条数 = 人次)**刻意不参与计数**:它在这里是为了让
 * 「按期数还是按人次」成为一个看得见、能被拆掉的选择。
 *
 * 两条口径**各写各的,不抽公共 helper** —— 将来改一个,另一个要看得出来(T20 派单 §2)。
 */

/** 期次缺失时的归并键。正常分录都带 `drawId`;真缺了也**不能把人次当期数**,一律并成一期。 */
const NO_DRAW = '(缺期次)';

/** 整期冲正分录按 (租户, 期次) 折叠后的一行。 */
export interface LotteryReverseGroup {
  /** 租户 id。 */
  tid: string;
  /** 分录元数据里的期次 id(`metadata->>'drawId'`);缺失为 null。 */
  drawId: string | null;
  /** 这一组的分录条数 = **人次**。刻意不参与计数,见文件头。 */
  n: number;
}

/** 作废退款分录按 (租户, 期次, 是否封盘后) 折叠后的一行。 */
export interface LotteryVoidGroup extends LotteryReverseGroup {
  /**
   * 是否**封盘之后**才作废(`metadata->>'afterClose'`,`lottery.ts` 只在那一档打标记)。
   * 投注中及之前的作废是正常运营动作,不进风险指标 —— 但它**照样取出来**,
   * 好让「不计入」这条口径也能在这里被喂数据跑一遍,而不是藏在 SQL 的 WHERE 里。
   */
  afterClose: boolean;
}

/** 整期冲正:每租户**多少期**被冲正(不是多少人次)。 */
export function reversalIssuesByTenant(rows: readonly LotteryReverseGroup[]): Map<string, number> {
  const draws = new Map<string, Set<string>>();
  for (const r of rows) {
    const s = draws.get(r.tid) ?? new Set<string>();
    s.add(r.drawId ?? NO_DRAW);
    draws.set(r.tid, s);
  }
  return new Map([...draws].map(([tid, s]) => [tid, s.size]));
}

/** 封盘后作废:每租户**多少期**在封盘/录号之后被作废退款(没打标记的那些不算)。 */
export function voidAfterCloseIssuesByTenant(rows: readonly LotteryVoidGroup[]): Map<string, number> {
  const draws = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.afterClose) continue; // 投注中及之前作废 = 正常运营动作,不是风险信号
    const s = draws.get(r.tid) ?? new Set<string>();
    s.add(r.drawId ?? NO_DRAW);
    draws.set(r.tid, s);
  }
  return new Map([...draws].map(([tid, s]) => [tid, s.size]));
}
