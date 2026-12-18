import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { scanSource, type ScannedTable } from './adminTableScan';

// 全后台表格:每列都写 width、scroll.x 恰好等于列宽之和、不写 'max-content'(admin-design)。
//
// 这条规矩原来只在样板页(用户管理,`adminDesign.test.ts`)上钉着。2026-09-24 平台偿付页被实机发现
// 没写 scroll —— 1100 宽屏上租户列 180 被压成 133、金额列 130 被压成 98,金额位数一多就挤在一起 ——
// 顺藤摸瓜扫出全后台 40 张不合规(清单 `docs/inventory/audit-2026-09-24-后台表格横滚宽度.md`),
// 而没有任何一条测试红过。扫描器(语法树,不用正则)在 `adminTableScan.ts`。

const ROOT = join(__dirname, '..');

/**
 * 豁免**只认规范里列明的报表文件**(admin-design「报表类多表页不适用本节」,2026-08-24 PO 拍板)。
 * 这里不许加别的文件 —— 要加,先改规范原文(PO 过目),再来这里。
 */
const EXEMPT_FILES = [
  'src/app/admin/reports/FinanceReports.tsx',
  'src/app/admin/reports/PlatformReports.tsx',
];

/**
 * **移交对账战役**的临时名单(PO 2026-09-24 定,对账战役台账 D-444):当初登记的几张在战役 T11 / T14 的写入面上,
 * 那时改必撞文件。战役改到时顺手补齐列宽与 scroll.x,**并从这里删掉对应一条** ——
 * 修好了还留着,下面那条「名单自清洁」会红。按「文件 + columns 原文」认表,不按行号(行号一改代码就漂)。
 * **现在剩 0 张**:最后一条(对账批次表)已随 T11a 搬到 `fiat/StatementFileTab.tsx` 并补齐列宽与 scroll.x。
 * 名单留作空表不删 —— 下次再有「战役写入面上暂不能改」的表,照同一口径登记。
 */
const HANDOFF_TO_RECON_CAMPAIGN: Array<{ file: string; columns: string; task: string }> = [];

const SCAN_SURFACE = /^(src\/app\/(admin|platform)\/.*|src\/components\/admin\/.*)\.tsx$/;
// `AdminTable.tsx` 自己里面那个 `<ProTable columns={cols}>` 是底座,不是一张表
const files = repoFiles(SCAN_SURFACE).filter((f) => f !== 'src/components/admin/AdminTable.tsx');
const tables = files.flatMap((f) => scanSource(f));
const where = (t: ScannedTable) => `${t.file}:${t.line}(columns=${t.columnsExpr})`;
const isHandoff = (t: ScannedTable) => HANDOFF_TO_RECON_CAMPAIGN.some((h) => h.file === t.file && h.columns === t.columnsExpr);

test('扫描面没有塌:后台 .tsx 文件与表格数都在下限之上', () => {
  // 下限按 2026-09-24 的实数(199 个文件 / 122 张表)留余量。塌成 0 或腰斩 = 扫描面或扫描器坏了,
  // 这时下面「全部合规」那条会**恒绿**,所以必须单独断。
  assert.ok(files.length >= 150, `只扫到 ${files.length} 个后台 .tsx 文件 —— 扫描面塌了`);
  assert.ok(tables.length >= 100, `只识别出 ${tables.length} 张表 —— 扫描器多半在空转`);
  // 样板页一定在扫描结果里,且被判为合规 —— 扫描器「把所有表都判成不合规」或「一张都没认出来」都会在这里红
  const users = tables.filter((t) => t.file === 'src/app/admin/users/UsersManager.tsx');
  assert.equal(users.length, 1, '用户管理页的表没被识别出来');
  assert.deepEqual(users[0].problems, [], `样板页被判成不合规:${users[0].problems.join(' · ')}`);
});

test('全后台表格:每列都写 width、scroll.x = 列宽之和(豁免只认规范列明的两个报表文件)', () => {
  const bad = tables
    .filter((t) => t.problems.length && !EXEMPT_FILES.includes(t.file) && !isHandoff(t))
    .map((t) => `${where(t)}:${t.problems.join(' · ')}`);
  assert.deepEqual(bad, [],
    `以下表格不合规(admin-design「每一列都必须写 width,且 scroll.x 恰好等于各列宽之和」):\n${bad.join('\n')}\n` +
    '写法照偿付页 / 本批先例:列宽取档位,`scroll={{ x: sumColumnWidths(columns) }}`;复选框 / 详情展开列用第二个参数加上 COL.select。');
});

test('豁免文件与移交名单都指向真实存在、且仍然不合规的东西(名单自清洁)', () => {
  for (const f of EXEMPT_FILES) assert.ok(existsSync(join(ROOT, f)), `豁免文件 ${f} 已不存在 —— 删掉这一条(否则同名新文件会白捡豁免)`);
  for (const h of HANDOFF_TO_RECON_CAMPAIGN) {
    const hit = tables.filter((t) => t.file === h.file && t.columnsExpr === h.columns);
    assert.ok(hit.length > 0, `移交名单里的 ${h.file}(columns=${h.columns},${h.task})已找不到 —— 表搬走 / 改名了,删掉这一条`);
    assert.ok(hit.some((t) => t.problems.length > 0),
      `${h.file}(columns=${h.columns},${h.task})已经合规 —— 从 HANDOFF_TO_RECON_CAMPAIGN 里删掉这一条(D-444)`);
  }
});

// ── 扫描器自证:两个方向都要判对,否则上面那条「全部合规」可能只是扫描器瞎了 ─────────────

const src = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const problemsOf = (file: string, text: string) => scanSource(file, text).flatMap((t) => t.problems);

test('扫描器自证 · 拿掉已知实例必红', () => {
  const USERS = 'src/app/admin/users/UsersManager.tsx';
  const u = src(USERS);
  // ① 删掉一列的 width
  const noWidth = u.replace(/width: COL\.tag,/, '');
  assert.notEqual(noWidth, u, '变异没生效(样板页里找不到 `width: COL.tag,`)—— 自证在空跑');
  assert.ok(problemsOf(USERS, noWidth).some((p) => /没写 width/.test(p)), '删掉一列的 width 后扫描器没报');
  // ② scroll.x 多写 10
  const plus10 = u.replace('+ COL.datetime + 260 }}', '+ COL.datetime + 270 }}');
  assert.notEqual(plus10, u, '变异没生效(样板页 scroll.x 的写法变了)—— 自证在空跑');
  assert.ok(problemsOf(USERS, plus10).some((p) => /≠ 列宽之和/.test(p)), 'scroll.x 与列宽和差 10 扫描器没报');
  // ③ 偿付页(这次排查的起因)拿掉 scroll
  const SOLV = 'src/app/platform/solvency/SolvencyOverviewClient.tsx';
  const s = src(SOLV);
  const noScroll = s.replace(/\s*scroll=\{\{ x: scrollX \}\}/, '');
  assert.notEqual(noScroll, s, '变异没生效(偿付页 scroll 的写法变了)—— 自证在空跑');
  assert.ok(problemsOf(SOLV, noScroll).includes('没写 scroll'), '偿付页拿掉 scroll 后扫描器没报');
  // ④ 租户管理改回 'max-content'(排查时它是被误判成「写了」的那一张)
  const TM = 'src/app/platform/tenants/TenantManager.tsx';
  const t = src(TM);
  const mc = t.replace('scroll={{ x: sumColumnWidths(columns) }}', "scroll={{ x: 'max-content' }}");
  assert.notEqual(mc, t, '变异没生效(租户管理 scroll 的写法变了)—— 自证在空跑');
  assert.ok(problemsOf(TM, mc).some((p) => /max-content/.test(p)), "改回 'max-content' 后扫描器没报");
});

test('扫描器自证 · 构造的反例必红、构造的正例必绿', () => {
  const wrap = (body: string) => `import { COL, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';\n${body}`;
  const F = 'src/app/admin/__probe__.tsx';
  // 正例:按列求和 / 手写之和 / 复选框加在第二个参数 / 按数据生成的列两边对得上
  assert.deepEqual(problemsOf(F, wrap(`const cols = [{ title: 'a', width: COL.tag }, { title: 'b', width: COL_NAME }];
    export const A = () => <Table columns={cols} scroll={{ x: sumColumnWidths(cols) }} />;
    export const B = () => <Table columns={cols} scroll={{ x: COL.tag + COL_NAME }} />;
    export const C = () => <Table columns={cols} rowSelection={{ columnWidth: COL.select }} scroll={{ x: sumColumnWidths(cols, COL.select) }} />;
    export const D = ({ levels }: { levels: number[] }) => <Table columns={[{ title: 'n', width: COL_NAME }, ...levels.map((l) => ({ title: l, width: COL.num }))]} scroll={{ x: COL_NAME + COL.num * levels.length }} />;`)), []);
  // 反例:逐个必红,而且红的理由对
  const cases: Array<[string, RegExp]> = [
    [`const cols = [{ title: 'a', width: COL.tag }, { title: 'b' }];
      export const X = () => <Table columns={cols} scroll={{ x: sumColumnWidths(cols) }} />;`, /1 列没写 width/],
    [`const cols = [{ title: 'a', width: COL.tag }];
      export const X = () => <Table columns={cols} />;`, /没写 scroll/],
    [`const cols = [{ title: 'a', width: COL.tag }];
      export const X = () => <Table columns={cols} scroll={{ x: 'max-content' }} />;`, /max-content/],
    [`const cols = [{ title: 'a', width: COL.tag }, { title: 'b', width: COL.money }];
      export const X = () => <Table columns={cols} scroll={{ x: COL.tag }} />;`, /≠ 列宽之和/],
    [`const cols = [{ title: 'a', width: COL.tag }];
      export const X = () => <Table columns={cols} rowSelection={{ selectedRowKeys: [] }} scroll={{ x: sumColumnWidths(cols) }} />;`, /复选框列没给 columnWidth/],
    [`const cols = [{ title: 'a', width: COL.tag }];
      export const X = () => <Table columns={cols} expandable={{ columnWidth: COL.select, expandedRowRender: () => null }} scroll={{ x: sumColumnWidths(cols) }} />;`, /≠ 列宽之和/],
    [`export const X = ({ levels }: { levels: number[] }) => <Table columns={[...levels.map((l) => ({ title: l, width: COL.num }))]} scroll={{ x: COL.num * 3 }} />;`, /≠ 列宽之和/],
    // 列由参数传入:调用点传的那组列少了宽度,也要红在调用点上
    [`function Inner({ columns }: { columns: unknown[] }) { return <Table columns={columns} scroll={{ x: sumColumnWidths(columns) }} />; }
      export const X = () => <Inner columns={[{ title: 'a', width: COL.tag }, { title: 'b' }]} />;`, /1 列没写 width/],
  ];
  for (const [body, why] of cases) {
    const ps = problemsOf(F, wrap(body));
    assert.ok(ps.some((p) => why.test(p)), `反例没红(或红的理由不对,应匹配 ${why}):\n${body}\n实际:${JSON.stringify(ps)}`);
  }
});
