/**
 * 审计日志**导出 CSV** 的纯口径层(无 IO、无 `server-only` —— 可以喂数据跑)。**服务端专用**:它复用游戏注单导出的 CSV 转义
 * (`adminRoundExport`),那条链客户端引不得 —— 客户端要用的筛选口径在 `adminAuditFilterSpec.ts`(无依赖的叶子)。
 *
 * 2026-09-21,战役「风控与审计整改」T33 · 盘点 #20:审计页只能看不能导出、接口不支持按对象筛。
 * 先例:`adminRoundExport.ts`(游戏注单导出)—— 口径三条照抄:金额纯数字、时间按租户时区且表头写明、
 * 筛选与列表同一份解析。
 *
 * ── 判定住在这里而不是路由里 ─────────────────────────────────────────────────────
 * 路由顶着 prisma 与 `adminScope`,口径留在那边就只能 grep 源码;而 grep 证明得了某个列名出现过,
 * 证明不了这一列此刻装的是什么(纪律 ②ˣ)。所以「CSV 每一格是什么」在这里,「筛选怎么解析」在
 * `adminAuditFilterSpec.ts`,列表接口、动作下拉接口、导出接口三处**只调那一份**。
 *
 * ── 与页面共用的两样 ─────────────────────────────────────────────────────────────
 * ① 动作中文名:`auditActionLabel`(T31 的登记表),导出与页面同一份;
 * ② 详情文本:`renderAuditDetail`(T31 的渲染口径),导出的详情格 = 页面悬停浮层里的逐行「名称:值」。
 */

import { auditActionLabel, auditTargetTypeLabel } from './auditActionLabels';
import { renderAuditDetail } from './auditDetailSpec';
import { DomainError } from './domainError';
import { csvCell, fmtAtTz, tzLabel } from './adminRoundExport';

/** 单次导出的硬上限。命中数超过它一行都不出(不截断)—— 残缺的审计文件比没有文件更糟。 */
export const AUDIT_EXPORT_MAX = 20000;

/** 导出超限的业务拒绝。**必须是 `DomainError` 子类** —— 裸 `Error` 会变成 500 + 一句与事实无关的「服务器错误」。 */
export class AuditExportTooLargeError extends DomainError {}

/** 命中数超过上限时**拒绝导出**的那句话;不超返回 `null`。 */
export function auditExportRefusal(total: number, max: number = AUDIT_EXPORT_MAX): string | null {
  if (total <= max) return null;
  return `命中 ${total} 条,超过单次导出上限 ${max} 条,没有生成文件。请缩小时间范围或加上其他筛选条件后再导出。`;
}

// ── CSV ───────────────────────────────────────────────────────────────────────

/** 导出行(读侧 `listAdminAudit` 返回的行,时间可以是 `Date` 或 ISO 串)。 */
export interface AuditExportRow {
  action: string;
  actor: string;
  targetType: string | null;
  targetId: string | null;
  metadata: unknown;
  ip: string | null;
  createdAt: Date | string;
}

/**
 * 一格文本的 CSV 转义。
 *
 * ⚠️ **首字符是 `= + - @ \t \r` 时前置一个单引号**(CSV 公式注入):审计详情里有运营 / 玩家可控的文本
 * (备注、原因、昵称、操作者名),导出去用 Excel 打开,`=HYPERLINK(...)` 会被当公式执行。
 *
 * **不复用 `csvCell` 的「纯数字放行」那一档**:游戏注单导出里「净盈亏 -0.20」必须仍是数字才能求和,
 * 所以 `csvCell` 对 `-?\d+(\.\d+)?` 放行;而审计导出**没有数字列**(金额在详情文本里,且带「$」与标签),
 * 一个单元格恰好写成 `-1` 只可能是文本(对象 ID / 名称),按注入处理更稳。
 * 做法:先自己加防护前缀,再交 `csvCell` 做引号包裹 —— 前缀之后首字符是 `'`,`csvCell` 不会再判成注入,只做包裹。
 */
export function auditCsvCell(v: string | null | undefined): string {
  if (v === null || v === undefined || v === '') return '';
  const s = String(v);
  return csvCell(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
}

/**
 * 详情格的导出文本:页面悬停浮层里的逐行「名称:值」(`renderAuditDetail` 的 `lines`),用「;」接成一格。
 * **同源**:导出不自己解析 `metadata`,页面与导出对同一行渲染出的是同一批行。没有内容 = 空格子(不写「—」占位:
 * 占位符在 Excel 里是一个会被求和 / 筛选当成数据的字符串,空格子才是「没有」)。
 */
export function auditExportDetailText(action: string, metadata: unknown, tzOffsetMin?: number): string {
  // 时刻类详情(导出的时间范围 · 锁定截止)按**这份导出自己的租户偏移**渲染 —— 与「时间」列同一个偏移(`auditCsvColumns` 传进来)。
  return renderAuditDetail(action, metadata, tzOffsetMin).lines.map(([label, value]) => `${label}:${value}`).join(';');
}

export interface AuditCsvColumn {
  header: string;
  pick: (r: AuditExportRow) => string | null;
}

/** 导出的列,**顺序就是 CSV 的列顺序**。动作两列:中文名给人看、英文键给反查代码用。 */
export function auditCsvColumns(tzOffsetMin: number): AuditCsvColumn[] {
  return [
    { header: `时间(${tzLabel(tzOffsetMin)})`, pick: (r) => fmtAtTz(r.createdAt, tzOffsetMin) },
    { header: '操作者', pick: (r) => r.actor },
    { header: '动作', pick: (r) => auditActionLabel(r.action) },
    { header: '动作键', pick: (r) => r.action },
    // 与「对象」列同一份登记表(2026-09-21 #1):导出显示中文名,没登记的回落「未登记的类型(原文)」,不静默留空。
    { header: '对象类型', pick: (r) => (r.targetType ? auditTargetTypeLabel(r.targetType) : null) },
    { header: '对象ID', pick: (r) => r.targetId },
    { header: '详情', pick: (r) => auditExportDetailText(r.action, r.metadata, tzOffsetMin) },
    { header: '来源IP', pick: (r) => r.ip },
  ];
}

/**
 * 行 → CSV 全文。**开头带 UTF-8 BOM**:Excel 不认无 BOM 的 UTF-8,中文会是乱码,
 * 而这份表的读者就是拿 Excel 开的运营 / 风控同事。
 */
export function auditCsv(rows: readonly AuditExportRow[], tzOffsetMin: number): string {
  const cols = auditCsvColumns(tzOffsetMin);
  const lines = [cols.map((c) => auditCsvCell(c.header)).join(',')];
  for (const r of rows) lines.push(cols.map((c) => auditCsvCell(c.pick(r))).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}
