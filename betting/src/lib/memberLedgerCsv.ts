import { csvCell, fmtAtTz, tzLabel } from './adminRoundExport';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { refCellOf, type RefKind } from './walletRefCell';
import { MEMBER_LEDGER_STATUS_TEXT } from './memberLedgerSpec';

// 后台「会员账变」导出 CSV 的纯口径层(无 IO,可直接喂数据跑)。PRD 2026-10-03-member-funds-and-ledger §3.2。
//
// 与页面同列同序。金额一律**纯数字、不带货币符号**(带符号在 Excel 里是文本,整列没法求和),
// 币种单独一列;时间按站点时区,表头写明时区;CSV 注入防护沿用 `csvCell`(纯数字放行)。
// 只给服务端用(它引着注单导出那一层,进不了客户端包)。

export interface MemberLedgerCsvRow {
  createdAt: Date | string;
  kind: string;
  amountCents: bigint;
  balanceBeforeCents: bigint;
  balanceAfterCents: bigint;
  refKind: string;
  refValue: string | null;
  status: string;
  note: string | null;
}

const amount = (c: bigint) => fromMinorUnits(c, ACCOUNT_CURRENCY);

export function memberLedgerCsv(rows: readonly MemberLedgerCsvRow[], tzOffsetMin: number): string {
  const cols: { header: string; pick: (r: MemberLedgerCsvRow) => string | null }[] = [
    { header: `时间(${tzLabel(tzOffsetMin)})`, pick: (r) => fmtAtTz(r.createdAt, tzOffsetMin) },
    { header: '类型', pick: (r) => r.kind },
    { header: '变动金额', pick: (r) => amount(r.amountCents) },
    { header: '变动前余额', pick: (r) => amount(r.balanceBeforeCents) },
    { header: '变动后余额', pick: (r) => amount(r.balanceAfterCents) },
    { header: '关联单号', pick: (r) => refCellOf({ refKind: r.refKind as RefKind, refValue: r.refValue })?.text ?? null },
    { header: '状态', pick: (r) => MEMBER_LEDGER_STATUS_TEXT[r.status] ?? r.status },
    { header: '备注', pick: (r) => r.note },
    { header: '币种', pick: () => ACCOUNT_CURRENCY },
  ];
  const lines = [cols.map((c) => csvCell(c.header)).join(',')];
  for (const r of rows) lines.push(cols.map((c) => csvCell(c.pick(r))).join(','));
  // `﻿` BOM:Excel 不认无 BOM 的 UTF-8,中文列名会变成乱码。
  return '﻿' + lines.join('\r\n') + '\r\n';
}
