// 风控标记去重的**判定层**(纯函数、无 IO、无 `server-only`)。
//
// 战役「风控与审计整改」T01(2026-09-18;盘点 `docs/inventory/audit-2026-09-18-风控与审计.md` #3 止血;
// 裁决 D-311 ① · D-312,见 `docs/campaigns/2026-09-18-风控与审计整改/plan.md` §3)。
//
// ── 为什么抽出来 ─────────────────────────────────────────────────────────────
// 去重判定原来长在 `risk.ts#raiseFlag` 里,而那个文件顶上有 `import 'server-only'`,
// 判定口径只能 grep 源码(纪律 ②ˣ:grep 证明不了它此刻指的是什么)。抽到这里之后,
// 「同级吞不吞 · 升级吞不吞 · 严重度怎么比」三件事都能喂真实形状跑一遍。
//
// ── 两种去重口径(**事件型专用**)─────────────────────────────────────────────
// · `any`:窗口内同人同类有未处理标记就吞掉 —— 绑在单笔充值 / 提现上的类型一直是这个口径,**不动**。
// · `sameOrLower`:只吞**同级或更低级**的命中;新命中更严重就照样落标记并通知运营。
//   2026-09-19 批 2 起只剩**大额中奖**一处(事件型):24 小时里「先中一个中档大奖、再中一个
//   高危巨奖」是真实会发生的事 —— 按 `any` 吞的话,后面那个巨奖不落标记、不通知,
//   庄家敞口预警当场失声(D-312)。
//   勘误(2026-09-19,批 2 案件模型):原写「只给……三种类型用(大额投注 · 高频投注 · 大额中奖)」,
//   前两种已随行为型改走下方的**案件累加**,不再有去重窗。
//
// ── 第三种口径:案件累加(**行为型专用**,2026-09-19 批 2)─────────────────────
// 见本文件下半部分 `decideCaseWrite`。它与上面两种是**替换关系不是并存** ——
// 按类型登记表(`riskTypeLabels.RISK_CASE_KIND`)二选一分派,同一个类型不会两条路都走。

import type { RiskSeverity } from '@prisma/client';

/** 严重度的比较顺序:LOW < MEDIUM < HIGH。`Record` 按枚举穷举 —— 枚举加一档而这里没排,编译不过。 */
export const SEVERITY_RANK: Readonly<Record<RiskSeverity, number>> = { LOW: 0, MEDIUM: 1, HIGH: 2 };

export type FlagDedupeMode = 'any' | 'sameOrLower';

/**
 * 大额中奖的去重窗:24 小时(PO 2026-09-18 定,D-311 ①)。
 * 原来是 10 分钟 —— 与它同批拉宽的大额投注 / 高频投注已于 2026-09-19(批 2)改走案件累加,
 * **不再引用本常量**(守卫钉着)。大额中奖归事件型(六合彩按期锚的语义会被案件的覆盖写冲突,
 * PRD `2026-09-18-risk-case-model.md` §3.1),所以这条窗口留着。
 * 勘误(2026-09-19):原写「那三种类型……批 2 案件模型上线时随它退役」—— 退役的是前两种对它的引用,
 * 常量本身留给大额中奖。
 */
export const SUSTAINED_PLAY_DEDUPE_MS = 24 * 3_600_000;

/**
 * 这一次命中该不该被去重吞掉(不落新标记、不通知)。
 *
 * @param existing 去重窗内、同一玩家同一类型、仍未处理的标记的严重度
 * @param incoming 这一次命中的严重度
 * @param mode     `any` = 有就吞;`sameOrLower` = 已有标记里有「不低于这一次」的才吞
 */
export function dedupeSwallows(
  existing: ReadonlyArray<RiskSeverity>, incoming: RiskSeverity, mode: FlagDedupeMode,
): boolean {
  if (existing.length === 0) return false;
  if (mode === 'any') return true;
  const need = SEVERITY_RANK[incoming];
  return existing.some((s) => SEVERITY_RANK[s] >= need);
}

// ═══════════════════════════════════════════════════════════════════════════
// 案件累加(行为型)—— 2026-09-19 批 2,PRD `docs/prd/2026-09-18-risk-case-model.md` §3.1
// ═══════════════════════════════════════════════════════════════════════════
//
// 行为型的 9 种规则(大额投注 / 高频投注 / 大额充值 / 充值高频 / 大额提现 / 异常提现 /
// 过账套现 / 多账户关联 / 对冲下注)会随**正常行为**反复命中。原来每次命中新开一行,
// 一个每分钟下大注的大户几分钟被刷成高风险、运营每分钟收一封站内信(盘点 #3 · #16)。
//
// 新口径:同一 `(租户, 玩家, 类型)` 只有**一个未结案件**,反复命中只更新它。

/**
 * **写入节流**:同一案件在这段时间内的「不升级」命中一律什么都不写(不加锁、不通知)。
 *
 * 为什么要它:命中是**热路径**(一个大户每一注都命中),而 `RiskFlag` 整表被上报捕获 ——
 * 每次命中都 `UPDATE` 会把原来「24 小时才写一条」变成「每注写一次」的出站事件放大
 * (指挥官复审补,D-344)。代价是 `detail` 与 `lastHitAt` 最多滞后 10 分钟,PRD §10 已登记。
 */
export const CASE_TOUCH_INTERVAL_MS = 10 * 60_000;

/** 判定要用的「最新一条未结案件」的形状(只取这四格,读侧 `select` 与它逐字对应)。 */
export interface OpenCaseRow {
  id: string;
  severity: RiskSeverity;
  /** 最近一次命中。空 = 从未累加过(新开时不写)—— 读侧回落 `createdAt`。 */
  lastHitAt: Date | null;
  createdAt: Date;
}

/**
 * 这一次命中该怎么写:
 * - `create`   没有未结案件 → 新开一条(通知运营,`raiseFlag` 返回 true)
 * - `escalate` 这次比已有的更严重 → 更新并通知(**不受节流约束** —— 升级被吞掉等于预警失声)
 * - `skip`     节流窗内的不升级命中 → **什么都不写、不加锁、不通知**
 * - `update`   过了节流窗的不升级命中 → 更新 `lastHitAt` / `detail`,**不通知**
 *
 * 顺序承重:升级判在节流之前。反过来的话,大户在 10 分钟里从中档打到高危,那次升级会被吞掉。
 */
export type CaseAction = 'create' | 'skip' | 'update' | 'escalate';

export function decideCaseWrite(
  existing: OpenCaseRow | null, incoming: RiskSeverity, now: Date,
): CaseAction {
  if (!existing) return 'create';
  if (SEVERITY_RANK[incoming] > SEVERITY_RANK[existing.severity]) return 'escalate';
  const lastHit = (existing.lastHitAt ?? existing.createdAt).getTime();
  return now.getTime() - lastHit < CASE_TOUCH_INTERVAL_MS ? 'skip' : 'update';
}

/**
 * 这一次要不要通知运营 —— 也是 `raiseFlag` 的返回值(含义沿用「这次是新开或升级」,
 * 现有调用点都是 `if (created) notifyOperators…`,**不许悄悄变成别的意思**)。
 */
export function caseNotifies(action: CaseAction): boolean {
  return action === 'create' || action === 'escalate';
}

/** 累加之后案件应有的严重度:取两者较高(降级不写回去,案件记的是它最严重时的样子)。 */
export function caseSeverityAfter(current: RiskSeverity, incoming: RiskSeverity): RiskSeverity {
  return SEVERITY_RANK[incoming] > SEVERITY_RANK[current] ? incoming : current;
}
