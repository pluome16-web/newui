/**
 * 游戏注单导出 CSV 的**纯口径层**(无 IO、无 `server-only` —— 可以喂数据跑)。
 *
 * PRD `docs/prd/2026-09-13-rounds-richer-fields.md` §3.5。
 *
 * 判定住在这里而不是路由里:路由顶着 prisma 与 `adminScope`,口径留在那边就只能 grep 源码,
 * 而 grep 证明得了某个列名出现过,证明不了这一列此刻装的是什么(纪律 ②ˣ)。
 */

import type { AdminRoundRow } from './adminRoundList';
import { oddsLine, linesLine } from './roundInfoSpec';
import { roundTagKey, roundTagText } from './adminRoundSpec';
import { DomainError } from './domainError';

/**
 * 单次导出的硬上限与超限拒绝的那句话。**住在 `adminRoundSpec`**(页面要在客户端先按命中数置灰按钮,
 * 而本文件 type-import 了带 `server-only` 的列表取数层),这里转出一份给服务端与既有守卫用。
 */
export { ROUNDS_EXPORT_MAX, exportRefusal } from './adminRoundSpec';

/** 导出超限的业务拒绝。**必须是 `DomainError` 子类** —— 裸 `Error` 会变成 500 + 一句与事实无关的「服务器错误」。 */
export class RoundsExportTooLargeError extends DomainError {}

/**
 * 导出的列。**顺序就是 CSV 的列顺序。**
 *
 * 与对照件(别家平台的大额注单导出)对齐并超出:对照件 21 列里有 2 列整列为空,
 * 实际 19 列;这里给 23 列,其中**这 6 列是对照件没有的** ——
 * 注单号 · 玩法 · 选项 · 赔率 · 每线注额×线数 · 输赢额(D-247 由「有效投注额」改名)。
 *
 * ⚠️ **金额列一律纯数字**(`money.ts` 铁律:货币符号只由展示组件出)。币种单独一列:
 * 带符号的值在 Excel 里是文本,一列数字里混进文本就没法求和,而求和正是导出的主要用途。
 */
export interface RoundsCsvColumn {
  header: string;
  /** 取值。返回 `null` 一律渲染成空格子(**不是字符串 "null"**)。 */
  pick: (r: AdminRoundRow) => string | null;
}

/** 表头里的时区后缀:`+480` → `UTC+8`。对照件表头写着「下注时间(美东)」,那是对的做法。 */
export function tzLabel(tzOffsetMin: number): string {
  const sign = tzOffsetMin < 0 ? '-' : '+';
  const abs = Math.abs(tzOffsetMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/** 按租户时区把时刻格式化成 `YYYY-MM-DD HH:mm:ss`。**不带时区后缀**——那写在表头里。 */
export function fmtAtTz(at: Date | string, tzOffsetMin: number): string {
  const t = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(t.getTime())) return '';
  const shifted = new Date(t.getTime() + tzOffsetMin * 60_000);
  return shifted.toISOString().slice(0, 19).replace('T', ' ');
}

/** 首注(列表那一格只放一行,完整清单在抽屉里;导出这里也只放首注的赔率/线数)。 */
function firstLeg(r: AdminRoundRow) {
  // 行上带的是已经解析好的明细(`adminRoundList` 解析一次)。原来这里用强转去取一个
  // 行对象上根本没有的字段,于是这四列恒空而编译器看不见(盘点 #9)。
  return r.roundInfo && r.roundInfo.length ? r.roundInfo[0] : null;
}

export function roundsCsvColumns(tzOffsetMin: number): RoundsCsvColumn[] {
  return [
    { header: '注单号', pick: (r) => r.roundNo },
    { header: '玩家账号', pick: (r) => r.username },
    { header: '玩家编号', pick: (r) => r.playerNo },
    { header: '来源', pick: (r) => (r.source === 'provider' ? `第三方 · ${r.provider ?? ''}` : '平台') },
    { header: '游戏', pick: (r) => r.game },
    { header: '游戏代码', pick: (r) => r.gameCode },
    { header: '一级分类', pick: (r) => r.categoryLabel },
    { header: '厂商', pick: (r) => r.vendorKey ?? null },
    { header: '局号', pick: (r) => r.id },
    // 与注单页状态列画出来的标签**同一句话**(含「待结算 · 超时」那一档),不再输出英文键。
    // D-272:按来源分流 —— 三方局的「已结算 · 平局」在这里也要说成「已结算」,不能直接读 ROUND_TAG_TEXT。
    { header: '状态', pick: (r) => roundTagText(r.source, roundTagKey(r.statusKey, r.pendingOverdue)) },
    { header: '玩法', pick: (r) => r.betTypeLabel },
    { header: '选项', pick: (r) => firstLeg(r)?.selection ?? null },
    { header: '赔率', pick: (r) => { const l = firstLeg(r); return l ? oddsLine(l) : null; } },
    { header: '每线注额×线数', pick: (r) => { const l = firstLeg(r); return l ? linesLine(l) : null; } },
    { header: '对局', pick: (r) => firstLeg(r)?.match ?? null },
    { header: '投注', pick: (r) => r.bet },
    { header: '派彩', pick: (r) => r.payout },
    { header: '净盈亏', pick: (r) => r.net },
    // D-247:这一列 = |净输赢|,与返水 / 打码的「有效投注 = 注额 × 系数」不是一回事,改名「输赢额」。
    { header: '输赢额(=|净输赢|)', pick: (r) => r.effectiveStake },
    { header: '币种', pick: (r) => r.currency },
    // PO 2026-09-13 明确要带 IP。口径写进表头 —— 不写的话看表的人会当成逐注 IP。
    { header: '启动本局时的IP', pick: (r) => r.betIp },
    { header: '启动本局时的设备', pick: (r) => r.betDevice },
    { header: `时间(${tzLabel(tzOffsetMin)})`, pick: (r) => fmtAtTz(r.createdAt, tzOffsetMin) },
  ];
}

/**
 * CSV 转义。
 *
 * ⚠️ **首字符是 `= + - @` 时前置一个单引号**(CSV 注入):Excel 会把
 * `=1+1` 当公式执行,而这张表里的玩家账号、游戏名是**玩家与对方可控的字符串**。
 * 这不是理论风险 —— 注单表的「玩家账号」列正是外部输入。
 */
export function csvCell(v: string | null | undefined): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // ⚠️ **纯数字不中和**(2026-09-13 实机抓到):负数金额以 `-` 开头,一律前置单引号的话
  // 「净盈亏 -0.20」在 Excel 里变成**文本**,整列没法求和 —— 而求和正是导出的主要用途。
  // 单测当时全绿:用例只断言了「没有货币符号」,没有断言「负数还是数字」。
  // 判据收紧成「看起来是个数就放行」:`-2+3` / `-cmd` 不是纯数字,仍然会被中和。
  const looksNumeric = /^-?\d+(\.\d+)?$/.test(s);
  const guarded = !looksNumeric && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

/**
 * 行 → CSV 全文。
 *
 * **开头带 UTF-8 BOM**:Excel 不认无 BOM 的 UTF-8,中文列名会变成乱码 ——
 * 而这份表的读者就是拿 Excel 开的运营。
 */
export function roundsCsv(rows: AdminRoundRow[], tzOffsetMin: number): string {
  const cols = roundsCsvColumns(tzOffsetMin);
  const lines = [cols.map((c) => csvCell(c.header)).join(',')];
  for (const r of rows) lines.push(cols.map((c) => csvCell(c.pick(r))).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}
