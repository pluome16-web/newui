import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';
import { findUsdFieldFmtUsdMisuse } from './adminUsdFieldScan';

// T2 · 对账页白屏单修 —— 守卫「`fmtUsd` 喂 `*Usd` 字段」这一类形态。
//
// 根因(见 `test/adminUsdFieldScan.ts` 文件头):对账接口把漂移明细三列
// (`balanceUsd`/`postingsSumUsd`/`diffUsd`)与本接口其余 `*Usd` 字段一样,发的是
// **美元小数串**;而这三列此前单独被喂进了按**分**解析的 `fmtUsd`。有账本漂移的
// 租户打开页面,非整数金额直接让 `BigInt(...)` 抛 `SyntaxError`,整页白屏 ——
// typecheck 看不出来(两边参数都标 `string`),单测不渲染真实 DOM 也看不出来。
//
// ── 扫描面选了「全后台」,不是只扫这一页(任务卡 §3.4 要求写明理由)──────────────
// 先重跑过 `grep -rn "fmtUsd(" src/app/admin src/app/platform src/components/admin`
// 排除掉所有 `*Cents` 形参后,逐个核对了 2026-09-24 存量的全部非 Cents 调用点
// (Profile360Drawer 的 betAmount/payout、MinigamesClient 的 bet/payout/ggr、
// ExposureBoard 的 Cents 类型别名、FinanceReports/PlatformReports 的 usd() 包装等),
// 全部经手工核实源头字段是 bigint 分(`decimalToCents`/`_sum.betAmount` 等),
// 全后台目前**只有本页这三列**命中(与盘点结论一致)。选全后台扫描而不是只锁这一个
// 文件的理由:同一种误用(字段名以 Usd 结尾却喂进 fmtUsd)完全可能在别的报表页
// 重演,锁单文件只堵住了这一次事故,堵不住下一次同形态的。

test('fixture:列定义形态 —— dataIndex 以 Usd 结尾 + 列内 fmtUsd(v) 必须命中', () => {
  const bad = `
    columns={[
      { title: '缓存余额', dataIndex: 'balanceUsd', width: COL.money, align: 'right' as const, render: (v: string) => <span>{fmtUsd(v)}</span> },
      { title: '差额', dataIndex: 'diffUsd', width: COL.money, align: 'right' as const, render: (v: string) => <Text type="danger">{fmtUsd(v)}</Text> },
    ]}
  `;
  const hits = findUsdFieldFmtUsdMisuse(bad);
  const fields = hits.map((h) => h.field).sort();
  assert.deepEqual(fields, ['balanceUsd', 'diffUsd'], `应各点名一次,实际:${JSON.stringify(hits)}`);
});

test('fixture:同一列改成 formatUsd(v)(正确形状)—— 必须不命中', () => {
  const good = `
    columns={[
      { title: '缓存余额', dataIndex: 'balanceUsd', width: COL.money, align: 'right' as const, render: (v: string) => <span>{formatUsd(v)}</span> },
      { title: '差额', dataIndex: 'diffUsd', width: COL.money, align: 'right' as const, render: (v: string) => <Text type="danger">{formatUsd(v)}</Text> },
    ]}
  `;
  assert.deepEqual(findUsdFieldFmtUsdMisuse(good), []);
});

test('fixture:*Cents 字段配 fmtUsd 是正确用法 —— 不许被误伤', () => {
  const good = `
    columns={[
      { title: '入账', dataIndex: 'usdCredited', width: COL.money, render: (v: string) => <span>{fmtUsd(v)}</span> },
      { title: '金额', dataIndex: 'amountCents', width: COL.money, render: (v: string) => <span>{fmtUsd(v)}</span> },
    ]}
  `;
  assert.deepEqual(findUsdFieldFmtUsdMisuse(good), []);
});

test('fixture:直接属性访问形态 —— fmtUsd(a.b.xxxUsd) 必须命中,formatUsd 不命中', () => {
  const bad = `const x = <span>{fmtUsd(d.ledger.solvency.assetsUsd)}</span>;`;
  const hits = findUsdFieldFmtUsdMisuse(bad);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].field, 'd.ledger.solvency.assetsUsd');

  const good = `const x = <span>{formatUsd(d.ledger.solvency.assetsUsd)}</span>;`;
  assert.deepEqual(findUsdFieldFmtUsdMisuse(good), []);

  const bareVar = `const x = <span>{fmtUsd(balanceUsd)}</span>;`;
  assert.equal(findUsdFieldFmtUsdMisuse(bareVar).length, 1);
});

test('fixture:列定义形态窗口不跨列 —— 相邻列的 fmtUsd 不该牵连不相关的 *Usd 列', () => {
  // 前一列是 *Usd 但没有 render;紧接着无关的下一列(dataIndex 不是 *Usd)用了 fmtUsd。
  // 窗口必须在遇到下一个 dataIndex 时截断,不能把后一列的 fmtUsd 记到前一列头上。
  const src = `
    columns={[
      { title: '差额小计', dataIndex: 'diffUsd', width: 80 },
      { title: '备注', dataIndex: 'note', width: 80, render: (v: string) => <span>{fmtUsd(v)}</span> },
    ]}
  `;
  // note 不是 *Usd 字段,不该命中直接访问形态;diffUsd 列本身没有 render 调 fmtUsd,
  // 但窗口截断前会先看到 note 那一列的 fmtUsd —— 这正是本条要证伪的地方,
  // 断言窗口按「下一个 dataIndex」正确截断,diffUsd 不被冤枉。
  const hits = findUsdFieldFmtUsdMisuse(src);
  assert.deepEqual(hits, [], `diffUsd 不该被相邻列的 fmtUsd 牵连:${JSON.stringify(hits)}`);
});

// ── 反方向:真扫全后台,当前必须是 0 命中(修复后的状态)────────────────────────
function adminSurface(): string[] {
  return repoFiles(/^(src\/app\/admin|src\/app\/platform|src\/components\/admin)\/.*\.tsx$/);
}

test('全后台扫描:当前 0 处 fmtUsd 喂 *Usd 字段(修复后基线)', () => {
  const files = adminSurface();
  // 扫描面塌了(比如只剩个位数文件)会让下面的断言空转全绿 —— 下限钉死,
  // 2026-09-24 实测 196 个文件,给一个有余量但不会随小改动就误报的下限。
  assert.ok(files.length >= 150, `后台 tsx 扫描面只有 ${files.length} 个,扫描面塌了`);
  assert.ok(files.includes('src/app/admin/reconciliation/ReconciliationClient.tsx'), '对账页不在扫描面里');

  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const hit of findUsdFieldFmtUsdMisuse(src)) {
      bad.push(`${f}:${hit.line} 字段 ${hit.field} —— ${hit.snippet}`);
    }
  }
  assert.deepEqual(bad, [], `这些地方要把 fmtUsd 换成 formatUsd(小数串口径):\n${bad.join('\n')}`);
});

// ── 逐点钉住:对账页三列必须走 formatUsd,不许用别名/包装绕开上面那条全后台扫描 ──────
// 2026-09-29(T28):漂移明细三列随偿付与账本卡搬到「资金安全」页,逐点钉跟着搬。
const RECON_FILE = 'src/app/admin/reconciliation/safety/SafetyClient.tsx';
const DRIFT_COLUMNS: [RegExp, string][] = [
  [/dataIndex: 'balanceUsd'[\s\S]{0,300}?formatUsd\(v\)/, '缓存余额列'],
  [/dataIndex: 'postingsSumUsd'[\s\S]{0,300}?formatUsd\(v\)/, '分录求和列'],
  [/dataIndex: 'diffUsd'[\s\S]{0,300}?formatUsd\(v\)/, '差额列'],
];
for (const [re, label] of DRIFT_COLUMNS) {
  test(`对账页漂移明细列走 formatUsd:${label}`, () => {
    assert.match(readFileSync(RECON_FILE, 'utf8'), re, `${label}没有调 formatUsd`);
  });
}

test('对账页不再 import fmtUsd(三列已改口径,不该再有这个符号)', () => {
  const src = readFileSync(RECON_FILE, 'utf8');
  assert.doesNotMatch(src, /\bfmtUsd\(/, '仍有 fmtUsd( 调用 —— 三列口径没改完');
});
