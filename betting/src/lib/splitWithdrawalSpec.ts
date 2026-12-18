// 拆单检测(第四条提现风控规则)的**判定口径**(风控与审计整改 · 批 5 · T52,
// PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.3)。
//
// 纯层:无 IO、无 `server-only`。`risk.ts#evaluateWithdrawalRisk` 只负责把该玩家的提现行读出来交给这里,
// **数几笔、哪些算、窗口怎么划、够不够转人工全在这一份** —— 后台「风控规则」页的说明文字读的也是同一组数。
//
// ── 判的是什么 ──────────────────────────────────────────────────────────────
// 同一玩家在窗口内(默认 24 小时)**未失败 / 未取消 / 未驳回**的提现笔数(**含本笔**)达到阈值(默认 5 笔)
// → **转人工**(不拒绝玩家,提现进「审核中」)。只数笔数,不看金额:金额维度有日限额 / 大额规则管(PRD §10)。
//
// ── 三个口径,少一个就会静默错 ─────────────────────────────────────────────────
// ① **「不算」的状态是 FAILED / CANCELLED**(失败 · 取消 · 被驳回 —— 驳回落成 CANCELLED),
//    所以算的是 PENDING / PROCESSING / COMPLETED。这与日限额统计(`withdrawals.ts` 的「已用额度」)是同一个集合。
//    冷静期 / 黑名单拒绝的尝试**根本不留提现单**(拒绝发生在建单之前),自然也不进这里。
// ② **「含本笔」是显式写出来的,不是靠「本笔恰好已经在库里」凑出来的**。`evaluateWithdrawalRisk` 在建单之后跑,
//    本笔通常读得到;但读不到时(写库时钟比调用方的 `now` 快几秒,而窗口上界是「到 now 为止」)少数这一笔,
//    第 5 笔就被数成第 4 笔、该转人工的被自动放行 —— 过账套现那条(T01)撞过同一个形态。
//    所以本笔的单号传进来:行里没有它就补上一笔,有了不重复数。
// ③ **窗口是 `[now − windowHours, now)`**:下界含、上界不含。上界不含让「和本笔同一毫秒之后才建的别的提现」
//    不进本次判定(它自己那次判定会数到本笔)。

/** 拆单规则组(与 `riskRulesSpec.RiskRules.splitWithdrawal` 同形)。 */
export interface SplitWithdrawalRule {
  enabled: boolean;
  /** 窗口内(含本笔)达到几笔转人工。 */
  minCount: number;
  /** 回看窗口,小时。 */
  windowHours: number;
}

/**
 * 笔数下限 2(一笔谈不上「拆」)、窗口 1–168 小时(最长一周)。上限对着同类夹值写法定:
 * 笔数上限 1000(与 `multiAccount.minAccounts` 同档),窗口上限 168 = PRD 定的一周。
 * **读侧夹值(`riskRulesSpec.resolveRiskRules`)与写侧 zod 必须是同一组数** —— zod 放行的值被读侧悄悄改成别的数,
 * 是运营在页面上填一个数、闸按另一个数在跑的形态。
 */
export const SPLIT_MIN_COUNT_FLOOR = 2;
export const SPLIT_MIN_COUNT_CEIL = 1000;
export const SPLIT_WINDOW_HOURS_FLOOR = 1;
export const SPLIT_WINDOW_HOURS_CEIL = 168;

/**
 * **算数的状态**:未失败 / 未取消 / 未驳回。状态集合以 `TransactionStatus` 为准
 * (`PENDING · PROCESSING · COMPLETED · FAILED · CANCELLED`),驳回落成 `CANCELLED`。
 * 查询与判定共用这一份 —— 查询侧不另写 `in: [...]`,写了就是两套口径。
 */
export const SPLIT_COUNTED_STATUSES = ['PENDING', 'PROCESSING', 'COMPLETED'] as const;

/** 判定要读的提现行的最小形状(`Transaction` 的三格)。 */
export interface SplitWithdrawalRow {
  id: string;
  status: string;
  createdAt: Date;
}

/** 窗口下界。查询用它取数(比它更早的行一律不必读),判定用它划窗口 —— 同一个函数。 */
export function splitWindowStart(now: Date, windowHours: number): Date {
  return new Date(now.getTime() - windowHours * 3_600_000);
}

/** 这一行算不算数:状态未失败 / 未取消 / 未驳回,且落在 `[now − windowHours, now)`。 */
export function countsTowardSplit(row: SplitWithdrawalRow, now: Date, windowHours: number): boolean {
  if (!(SPLIT_COUNTED_STATUSES as readonly string[]).includes(row.status)) return false;
  const t = row.createdAt.getTime();
  return t >= splitWindowStart(now, windowHours).getTime() && t < now.getTime();
}

/**
 * 窗口内**含本笔**的提现笔数。
 * `rows` = 该玩家(同租户)的提现行,可以带着窗口外 / 已失败的 —— 这里按口径筛;
 * `currentId` = 本笔提现单号:**给了就恰好算一笔**(行里有它就不重复、没有就补,见文件头 ②)。
 * 本笔本身按「刚建单、待审」处理,不看它此刻在库里的状态与时间戳。
 * 不给 `currentId`(只有测试直调判定函数时)= 不含本笔,只数行里的。
 */
export function splitWithdrawalCount(p: {
  rows: readonly SplitWithdrawalRow[];
  now: Date;
  windowHours: number;
  currentId?: string | null;
}): number {
  let others = 0;
  for (const row of p.rows) {
    // 本笔无论读到的是什么状态、时间戳是否越过 now,都不在这里数 —— 下面统一算一笔。
    if (p.currentId && row.id === p.currentId) continue;
    if (countsTowardSplit(row, p.now, p.windowHours)) others += 1;
  }
  return p.currentId ? others + 1 : others;
}

export type SplitWithdrawalVerdict =
  | { hit: false }
  | { hit: true; count: number; minCount: number; windowHours: number };

/** 判定:规则开着且窗口内(含本笔)笔数 ≥ 阈值 → 命中(转人工)。规则关着一律不判。 */
export function judgeSplitWithdrawal(p: {
  rule: SplitWithdrawalRule;
  rows: readonly SplitWithdrawalRow[];
  now: Date;
  currentId?: string | null;
}): SplitWithdrawalVerdict {
  if (!p.rule.enabled) return { hit: false };
  const count = splitWithdrawalCount({ rows: p.rows, now: p.now, windowHours: p.rule.windowHours, currentId: p.currentId });
  if (count >= p.rule.minCount) {
    return { hit: true, count, minCount: p.rule.minCount, windowHours: p.rule.windowHours };
  }
  return { hit: false };
}
