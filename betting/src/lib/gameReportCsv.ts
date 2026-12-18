import { csvCell } from './adminRoundExport';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { type GameReportLine, type GameReportResult } from './gameReportSpec';

// 「游戏报表」导出 CSV(纯口径层,无 IO;PRD 2026-10-05-game-report §3.1)。与页面同列同序。
// 金额**纯数字、不带货币符号**(带符号在 Excel 里是文本,整列没法求和);未填费率的场馆费写「未填」。
// 只给服务端用(它引着注单导出那一层,进不了客户端包)。

const amount = (c: bigint) => fromMinorUnits(c, ACCOUNT_CURRENCY);
/** 万分比 → 百分数的**纯数字**(`-131.20`;null → 空)。不带 `%`:带了就不是纯数字,`csvCell` 会把负数当公式注入
 *  加引号前缀(实机当场撞到 `'-131.20%`),Excel 里那一列也没法求和 / 排序。百分号写进表头。 */
const percent = (bps: number | null) => {
  if (bps == null) return '';
  const abs = Math.abs(bps);
  return `${bps < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
};

export const GAME_REPORT_CSV_HEADERS = [
  '场馆', '子游戏', '投注人数', '投注笔数', '投注额', '派彩', '平台输赢', 'RTP(%)', '场馆费', '返水', '推广佣金', '净收益', '抽佣率(%)',
] as const;

function cells(venue: string, game: string, l: GameReportLine): string[] {
  return [
    venue, game, String(l.users), String(l.bets), amount(l.stakeCents), amount(l.payoutCents), amount(l.ggrCents),
    percent(l.rtpBps), l.feeCents == null ? '未填' : amount(l.feeCents),
    amount(l.rebateCents), amount(l.commissionCents), amount(l.netCents), percent(l.takeRateBps),
  ];
}

export function gameReportCsv(report: GameReportResult): string {
  const lines = [GAME_REPORT_CSV_HEADERS.map((h) => csvCell(h)).join(',')];
  lines.push(cells('全站合计', '', report.total).map((c) => csvCell(c)).join(','));
  for (const g of report.groups) {
    lines.push(cells(g.name, '', g).map((c) => csvCell(c)).join(','));
    for (const ch of g.children) lines.push(cells(g.name, ch.name, ch).map((c) => csvCell(c)).join(','));
  }
  // `﻿` BOM:Excel 不认无 BOM 的 UTF-8,中文列名会变成乱码。
  return '﻿' + lines.join('\r\n') + '\r\n';
}
