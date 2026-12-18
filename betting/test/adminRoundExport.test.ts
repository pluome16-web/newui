import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  csvCell, tzLabel, fmtAtTz, roundsCsv, roundsCsvColumns, ROUNDS_EXPORT_MAX,
} from '../src/lib/adminRoundExport';
import type { AdminRoundRow } from '../src/lib/adminRoundList';

// 游戏注单导出的口径守卫。PRD `2026-09-13-rounds-richer-fields.md` §3.5。
// 目标之一是可衡量的:**字段数要超过对照件**(别家平台那份 21 列、其中 2 列整列为空 → 19 列有效)。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const row = (o: Partial<AdminRoundRow> = {}) => ({
  key: 'provider:x', id: 'R1', anchorKey: 'a', roundNo: '2609131234567890',
  source: 'provider' as const, provider: 'elitehubz', userId: 'u1',
  username: 'alice', playerNo: '96201', gameCode: 'eh:JILI_591', game: '100 Blazing Clover',
  categoryLabel: '电子', vendorKey: 'JILI', currency: 'USD',
  bet: '3.00', payout: '0.00', net: '-3.00',
  betTypeLabel: '1X2 · Germany', effectiveStake: '3.00',
  statusKey: 'ROUND_LOSE' as const, pendingOverdue: false,
  result: {}, nonce: null, createdAt: new Date('2026-09-13T00:00:00Z'),
  ...o,
}) as unknown as AdminRoundRow;

// ── 字段数:必须超过对照件 ──────────────────────────────────────────────────

test('导出字段数 > 对照件的 19 个有效列(PRD §2 的可衡量目标)', () => {
  const cols = roundsCsvColumns(480);
  assert.ok(cols.length >= 19, `只有 ${cols.length} 列,没达到对照件的 19`);
  const headers = cols.map((c) => c.header);
  // 这 6 项是对照件**没有**的 —— 它们是本需求的理由,少了就等于白做
  for (const must of ['注单号', '玩法', '选项', '赔率', '每线注额×线数']) {
    assert.ok(headers.some((h) => h.includes(must)), `导出缺「${must}」列`);
  }
  // D-247(PO 2026-09-15):这一列 = |净输赢|,由「有效投注」改名「输赢额」—— 需求变更,不是为了让守卫变绿。
  assert.ok(headers.some((h) => h.includes('输赢额')), '导出缺「输赢额」列');
});

test('**PO 2026-09-13 明确要带 IP** —— 导出必须有这一列,且表头写明口径', () => {
  const headers = roundsCsvColumns(480).map((c) => c.header);
  const ip = headers.find((h) => h.includes('IP'));
  assert.ok(ip, '导出没有 IP 列 —— PO 当日明确要带');
  // 口径写在表头:它是「启动本局时」的,不是逐注的。不写的话看表的人会当成逐注 IP。
  assert.match(ip!, /启动本局时/, `IP 列表头没写口径:${ip}`);
});

// ── 金额与时间口径 ──────────────────────────────────────────────────────────

test('金额列一律纯数字,不带货币符号(Excel 里混进文本就没法求和)', () => {
  const csv = roundsCsv([row()], 480);
  const body = csv.split('\r\n')[1];
  assert.doesNotMatch(body, /\$/, `导出里出现了货币符号:${body}`);
  assert.ok(body.includes('3.00'), '投注金额没导出来');
  assert.ok(body.includes('USD'), '币种应当单独一列');
});

test('时间按租户时区,且**表头写明是哪个时区**(对照件就是这么写的)', () => {
  assert.equal(tzLabel(480), 'UTC+8');
  assert.equal(tzLabel(-300), 'UTC-5');
  assert.equal(tzLabel(0), 'UTC+0');
  assert.equal(tzLabel(330), 'UTC+5:30', '半小时时区不许丢掉分钟');
  const h = roundsCsvColumns(480).map((c) => c.header).find((x) => x.startsWith('时间'));
  assert.equal(h, '时间(UTC+8)');
  // 换个时区,同一时刻要显示成不同的钟点 —— 否则「按租户时区」只是句空话
  assert.equal(fmtAtTz('2026-09-13T00:00:00Z', 480), '2026-09-13 08:00:00');
  assert.equal(fmtAtTz('2026-09-13T00:00:00Z', 0), '2026-09-13 00:00:00');
  assert.equal(fmtAtTz('不是时间', 480), '', '认不出的时刻给空格子,不许导出 Invalid Date');
});

// ── CSV 注入:玩家账号是外部可控的字符串 ────────────────────────────────────

test('**CSV 注入**:`= + - @` 开头的值要前置单引号 —— 玩家账号是玩家自己起的', () => {
  for (const evil of ['=1+1', '+cmd', '-2+3', '@SUM(A1)', '\tx']) {
    const out = csvCell(evil);
    assert.ok(out.startsWith("'") || out.startsWith('"\''),
      `${JSON.stringify(evil)} 没有被中和,Excel 会当公式执行:${out}`);
  }
  // 整条链路上也要成立 —— 单元函数对了而拼装时绕过去,等于没防
  const csv = roundsCsv([row({ username: '=1+1' } as Partial<AdminRoundRow>)], 480);
  assert.doesNotMatch(csv, /,=1\+1,/, '拼装时绕过了中和');
});

test('CSV 转义:含逗号 / 引号 / 换行的值要加引号并把引号翻倍', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('a"b'), '"a""b"');
  assert.equal(csvCell('a\nb'), '"a\nb"');
  assert.equal(csvCell(null), '', 'null 要是空格子,**不是字符串 null**');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell('普通'), '普通');
});

test('开头要有 UTF-8 BOM —— 没有它 Excel 打开中文列名是乱码', () => {
  assert.ok(roundsCsv([], 480).startsWith('﻿'), '缺 BOM');
});

test('空结果也要有表头 —— 只给一个空文件,看的人分不出「没数据」和「导坏了」', () => {
  const lines = roundsCsv([], 480).replace('﻿', '').trim().split('\r\n');
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes('注单号'));
});

// ── 上限 ────────────────────────────────────────────────────────────────────

test('导出有硬上限(防误操作把整库折叠进内存),且是个说得出口的数', () => {
  assert.ok(ROUNDS_EXPORT_MAX >= 1000 && ROUNDS_EXPORT_MAX <= 100000,
    `上限 ${ROUNDS_EXPORT_MAX} 不合理`);
});

// ── 接线 ────────────────────────────────────────────────────────────────────

test('接线:导出接口真的调了这一层、真的写了审计', () => {
  const src = read('src/app/api/admin/rounds/export/route.ts');
  assert.match(src, /roundsCsv\(/, '导出接口没调口径层 —— 自己拼 CSV 就是第二套口径');
  assert.match(src, /parseRoundsQuery/, '导出没用列表那份筛选解析 —— 两份解析会导出与页面不一致的数据');
  assert.match(src, /writeAudit\(/,
    '导出含玩家 IP 却没留痕 —— 谁在什么时候导了多少行必须记下来');
  assert.match(src, /ROUNDS_EXPORT_MAX/, '导出没接上限');
});

test('接线:导出按钮在**页头**,不在列表工具栏', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  const i = src.indexOf('<AdminPageHeader');
  assert.ok(i >= 0, '找不到页头');
  const j = src.indexOf('/>', src.indexOf('extra=', i));
  const header = src.slice(i, j > 0 ? j : i + 2000);
  assert.match(header, /rounds\/export/,
    '导出按钮不在页头 extra 里 —— 判据:它产出的是下载文件、不会出现在下面那张表里');
});

test('**负数金额必须仍然是数字**(2026-09-13 实机抓到:防注入把 -0.20 变成了文本)', () => {
  // Excel 里带前导单引号 = 文本,整列没法求和,而求和正是导出的主要用途
  for (const n of ['-0.20', '-3.00', '-1234.56', '0.00', '5.60', '-0']) {
    assert.equal(csvCell(n), n, `${n} 被中和成了文本`);
  }
  // 而真正的注入载荷仍然要挡住 —— 它们都不是「纯数字」
  for (const evil of ['-2+3', '-cmd', '=1+1', '+1', '@x', '-1e3+cmd']) {
    assert.ok(csvCell(evil).startsWith("'") || csvCell(evil).startsWith('"\''),
      `${evil} 没被中和`);
  }
  // 整条链路上也要成立
  const csv = roundsCsv([row({ net: '-3.00', payout: '0.00' } as Partial<AdminRoundRow>)], 480);
  assert.match(csv, /,-3\.00,/, '拼装后负数金额仍被中和成了文本');
});
