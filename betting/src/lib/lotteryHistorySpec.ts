// 六合彩 · **历史开奖导入**的解析、判重与生肖年口径(2026-09-13 战役「六合彩修复」T15,
// PRD 2026-09-11-lottery-history-and-rules §3.1 及其勘误 D-218 · D-222)。
//
// 纯模块(无 prisma / server-only):服务层只负责取数与落库,**这里决定哪一行能导、为什么不能导**。
// 预览与确认导入、编辑三条路径都调同一份 —— 各判一遍的形态是「预览说能导、提交时报另一套说法」。
//
// ── 生肖年:只有一个来源(D-222,PO 2026-09-13 晚定)────────────────────────
// 每一行按 `requireYearMapping(cfg, 开奖日期)` 判 —— **与正式期次建期同一个函数**,不许另写一份判定:
//   · 通过 → 生肖年快照取它给的 `zodiacYear`;
//   · 不通过(一条都没配 / 早于最早年界 / 晚于最后配的那一年 / 中间缺一年 —— 第四档 D-223)
//     → **该行错误,原因原样用它给的那句话**,整批不导。
// 代价(PO 已知):要导多少年的历史,就得先在「六合彩配置」页配多少年的年界。
// ⚠️ 勘误(D-222):此前这里按内置春节日期表算生肖年、与配置不一致时只提示不拒导 —— 那一整套已删除,
//    **别再加一张春节表回来**,也别把判定换成宽容版 `resolveYearMappingByDay`(没配时它会静默套一个年份)。
//    `test/lotteryHistorySpec.test.ts` 的接线守卫钉着「生肖年只许来自 requireYearMapping」。
//
// ── 快照不回算 ──────────────────────────────────────────────────────────
// 生肖年在导入 / 改日期那一刻按**当时**的配置算好存下;运营之后改年界,已导入的行**不重算**
// (与正式期次 `LotteryDraw.mappings` 快照同一处理)。要纠正就逐条改日期(触发重算)或删了重导。
//
// ── 判重三类(两个方向都有单测)────────────────────────────────────────────
//   · 期号 × 本批其它行 / 已导入 → 拒;
//   · 开奖日期 × **已结算(SETTLED)**的正式期次 → 拒(D-218)。草稿 / 投注中 / 待开奖不占日期,
//     **作废与整期冲正的那一天可以导入**(玩家走势不缺期)。口径函数 `settledDayCovers` 只有这一个,
//     后台列表的「已被真实期次覆盖」与玩家端合并都调它;
//   · 开奖日期 × 本批其它行 / 已导入 → 拒。PRD 原文没写这一条,指挥官按 PRD §3.1.4 的理由
//     「香港六合彩一天最多开一期」推定,**PO 2026-09-13 晚确认保留**(D-222)。schema 上刻意没加日期唯一约束。

import { isDrawDate, requireYearMapping, type YearMappingSource } from './lotteryConfig';

/** 一批最多几行(PRD §3.1.1)。 */
export const HISTORY_BATCH_MAX = 500;
/** 期号最长多少字 —— 官方写法 `26/090`、租户写法 `2026-090`,32 足够;再长多半是整行粘错了列。 */
export const HISTORY_ISSUE_MAX = 32;

/** 一行解析出来的结果。**有错时字段可能为空**,`errors` 非空即不可导。 */
export interface HistoryLine {
  /** 原文里的行号(从 1 起;空行不算一行但占行号,方便运营回原文找) */
  line: number;
  raw: string;
  issue: string | null;
  drawDate: string | null;
  normals: number[] | null;
  special: number | null;
  errors: string[];
}

/** 预览里的一行 = 解析结果 + 生肖年。 */
export interface HistoryPreviewRow extends HistoryLine {
  /** 按运营配置的年份映射(`requireYearMapping`)算出的生肖年;日期不合法或该年没配时为 null */
  zodiacYear: string | null;
}

export interface HistoryPreview {
  rows: HistoryPreviewRow[];
  /** 整批级的错(空批 / 超过 500 行);有它时整批不导 */
  batchError: string | null;
  errorCount: number;
  /** 能不能导:没有整批错、没有任何行错 */
  ok: boolean;
}

/** 三类判重与生肖年要的外部事实。编辑时用 `excludeId` 把正在改的那一行自己排除掉。 */
export interface HistoryCheckContext {
  /** 本租户六合彩配置(只看年份映射) */
  cfg: YearMappingSource;
  /** 已导入的:期号 → 行 id */
  importedIssues: ReadonlyMap<string, string>;
  /** 已导入的:开奖日期 → { 行 id, 期号 } */
  importedDates: ReadonlyMap<string, { id: string; issue: string }>;
  /** 已结算正式期次落在哪些开奖日期上(只需要包含本批涉及的日期) */
  settledDates: ReadonlySet<string>;
  excludeId?: string;
}

/**
 * **「这一天已被已结算的正式期次占了」的唯一判定**(D-218)。
 * 导入判重、后台列表的「已被真实期次覆盖」、玩家端合并时剔除导入行,三处都调它。
 * `settledDates` 必须只装 **SETTLED** 期次的开奖日期 —— 作废 / 冲正的那一天不算。
 */
export function settledDayCovers(drawDate: string, settledDates: ReadonlySet<string>): boolean {
  return settledDates.has(drawDate);
}

/** 一行 9 项(期号 · 开奖日期 · 6 个正码 · 特码)的逐项校验。粘贴原文与编辑弹窗共用这一段。 */
export function validateHistoryTokens(tokens: readonly string[], line: number, raw: string): HistoryLine {
  const out: HistoryLine = { line, raw, issue: null, drawDate: null, normals: null, special: null, errors: [] };
  if (tokens.length !== 9) {
    out.errors.push(`应为 9 项(期号 · 开奖日期 · 6 个正码 · 特码),这一行是 ${tokens.length} 项`);
    return out;
  }
  const [issue, date, ...nums] = tokens;
  if (!issue.trim()) out.errors.push('期号为空');
  else if (issue.length > HISTORY_ISSUE_MAX) out.errors.push(`期号超过 ${HISTORY_ISSUE_MAX} 个字 —— 多半是整行粘错了列`);
  else out.issue = issue;

  if (isDrawDate(date)) out.drawDate = date;
  else out.errors.push(`开奖日期「${date}」不是合法日期,应写成 YYYY-MM-DD`);

  const parsed: number[] = [];
  for (const n of nums) {
    if (!/^\d{1,2}$/.test(n) || Number(n) < 1 || Number(n) > 49) {
      out.errors.push(`号码「${n}」不是 1–49 之间的整数`);
    } else parsed.push(Number(n));
  }
  if (parsed.length === 7) {
    const dup = parsed.filter((n, i) => parsed.indexOf(n) !== i);
    if (dup.length > 0) out.errors.push(`7 个号码不能重复(重复的是 ${[...new Set(dup)].join('、')})`);
    else { out.normals = parsed.slice(0, 6); out.special = parsed[6]; }
  }
  return out;
}

/** 分隔符认空格 / 逗号(含全角)/ 制表符 —— 方便从表格直接复制。 */
export function splitHistoryLine(raw: string): string[] {
  return raw.split(/[\s,，]+/).filter(Boolean);
}

/** 解析整段粘贴文本。空行跳过(但占行号)。 */
export function parseHistoryText(text: string): { lines: HistoryLine[]; batchError: string | null } {
  const lines: HistoryLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    lines.push(validateHistoryTokens(splitHistoryLine(raw), i + 1, raw.trim()));
  });
  const batchError = lines.length === 0
    ? '没有可导入的行 —— 每行写:期号 · 开奖日期 · 6 个正码 · 特码'
    : lines.length > HISTORY_BATCH_MAX
      ? `一批最多 ${HISTORY_BATCH_MAX} 行,这一批有 ${lines.length} 行 —— 请分批导入`
      : null;
  return { lines, batchError };
}

/** 解析结果 → 预览行:按运营配置取生肖年、跑三类判重。 */
export function checkHistoryLines(lines: readonly HistoryLine[], ctx: HistoryCheckContext): HistoryPreviewRow[] {
  const byIssue = new Map<string, number[]>();
  const byDate = new Map<string, number[]>();
  for (const l of lines) {
    if (l.issue) byIssue.set(l.issue, [...(byIssue.get(l.issue) ?? []), l.line]);
    if (l.drawDate) byDate.set(l.drawDate, [...(byDate.get(l.drawDate) ?? []), l.line]);
  }
  return lines.map((l) => {
    const errors = [...l.errors];
    let zodiacYear: string | null = null;

    if (l.issue) {
      const others = (byIssue.get(l.issue) ?? []).filter((n) => n !== l.line);
      if (others.length > 0) errors.push(`期号与第 ${others.join('、')} 行重复`);
      const id = ctx.importedIssues.get(l.issue);
      if (id && id !== ctx.excludeId) errors.push('这个期号已经导入过');
    }
    if (l.drawDate) {
      // 生肖年的唯一来源(D-222):与建期同一个严格版判定。没配 → 原样用它那句话,该行不可导。
      const mapped = requireYearMapping(ctx.cfg, l.drawDate);
      if (mapped.ok) zodiacYear = mapped.zodiacYear;
      else errors.push(mapped.message);
      if (settledDayCovers(l.drawDate, ctx.settledDates)) {
        errors.push(`${l.drawDate} 已有已开奖的正式期次 —— 玩家端以正式期次为准,这一天不用导入`);
      }
      const others = (byDate.get(l.drawDate) ?? []).filter((n) => n !== l.line);
      if (others.length > 0) errors.push(`开奖日期与第 ${others.join('、')} 行是同一天(香港六合彩一天最多开一期)`);
      const hit = ctx.importedDates.get(l.drawDate);
      if (hit && hit.id !== ctx.excludeId) errors.push(`${l.drawDate} 已经导入过(期号 ${hit.issue})`);
    }
    return { ...l, errors, zodiacYear };
  });
}

/** 预览汇总:整批能不能导。 */
export function summarizeHistory(rows: HistoryPreviewRow[], batchError: string | null): HistoryPreview {
  const errorCount = rows.filter((r) => r.errors.length > 0).length;
  return { rows, batchError, errorCount, ok: !batchError && errorCount === 0 };
}

/** 审计用:按开奖日期取最早 / 最晚那一期的期号。 */
export function historyIssueRange(rows: readonly { issue: string; drawDate: string }[]): { from: string; to: string } | null {
  if (rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => a.drawDate.localeCompare(b.drawDate));
  return { from: sorted[0].issue, to: sorted[sorted.length - 1].issue };
}

// ── 后台「历史开奖」列表 = 已结算正式期次 ∪ 导入历史(2026-09-26 PO 选「合并列表」)────────────
// 原先这张表只列导入行,运营在开奖管理页看不到正常录号结算的那些期 —— 而玩家端看到的是两者合并。
// 口径与玩家端 `mergeRecentWithHistory` 同源的那一半:「哪一天被正式期次覆盖」只调 `settledDayCovers`,
// 正式期次只算 **SETTLED**。刻意不同的一半:玩家端剔掉被覆盖的导入行、只取 30 期;后台**全列**、
// 被覆盖的导入行留着并标出来 —— 运营要能在这里改 / 删它,剔掉就找不到了。

/** 已结算正式期次(`drawDate` 已按 `drawDateOrFallback` 取好,`zodiacYear` 已按期次快照取好)。 */
export interface AdminHistoryDrawIn {
  id: string; issue: string; drawDate: string; normals: number[]; special: number | null; zodiacYear: string; settledAt: Date | null;
}
/** 导入历史行。 */
export interface AdminHistoryImportIn {
  id: string; issue: string; drawDate: string; normals: number[]; special: number; zodiacYear: string; updatedBy: string; updatedAt: Date;
}
export interface AdminHistoryRow {
  /** `draw` = 正式期次(只读,去期次管理改)· `import` = 导入历史(可改可删)。两表 id 可能撞,前端行键用 `source:id`。 */
  source: 'draw' | 'import';
  id: string; issue: string; drawDate: string; normals: number[]; special: number | null; zodiacYear: string;
  /** 导入行:这一天已有已结算的正式期次 → 玩家端不显示这一条。正式期次恒 false。 */
  coveredByReal: boolean;
  /** 导入行 = 最后修改人;正式期次 = null(录入 / 审核人存的是后台 id,不在这里展示)。 */
  updatedBy: string | null;
  /** 导入行 = 最后修改时间;正式期次 = 结算时间。 */
  updatedAt: Date | null;
}

/**
 * 合并排序:开奖日期倒序;同一天正式期次在前、导入在后;正式期次之间保持传入顺序
 * (调用方按「开奖日期倒序、同日按结算时刻」取好,与玩家端 `recentSettled` 同序),导入之间按期号倒序。
 */
export function mergeAdminHistory(draws: readonly AdminHistoryDrawIn[], imported: readonly AdminHistoryImportIn[]): AdminHistoryRow[] {
  const settled = new Set(draws.map((d) => d.drawDate));
  const rows: AdminHistoryRow[] = [
    ...draws.map((d) => ({
      source: 'draw' as const, id: d.id, issue: d.issue, drawDate: d.drawDate, normals: d.normals, special: d.special,
      zodiacYear: d.zodiacYear, coveredByReal: false, updatedBy: null, updatedAt: d.settledAt,
    })),
    ...imported.map((h) => ({
      source: 'import' as const, id: h.id, issue: h.issue, drawDate: h.drawDate, normals: h.normals, special: h.special,
      zodiacYear: h.zodiacYear, coveredByReal: settledDayCovers(h.drawDate, settled), updatedBy: h.updatedBy, updatedAt: h.updatedAt,
    })),
  ];
  // 稳定排序:正式期次之间比较结果恒为 0,传入顺序原样保留。
  return rows.sort((a, b) => b.drawDate.localeCompare(a.drawDate)
    || (a.source === b.source ? 0 : a.source === 'draw' ? -1 : 1)
    || (a.source === 'import' ? b.issue.localeCompare(a.issue) : 0));
}

/**
 * 权限口径(PRD §3.1.1 · Q-F2 = A):**写** = `lottery.enter` 或 `lottery.manage`(导入 / 改 / 删,不走审核);
 * **读** = 三种六合彩权限任一(能进开奖管理页的人都看得到列表)。页面显隐与接口复检共用这一份。
 */
export function lotteryHistoryAccess(has: (perm: string) => boolean): { canRead: boolean; canWrite: boolean } {
  const canWrite = has('lottery.manage') || has('lottery.enter');
  return { canWrite, canRead: canWrite || has('lottery.review') };
}
