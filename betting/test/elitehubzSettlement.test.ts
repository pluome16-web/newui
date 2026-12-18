import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ehDailyView, EH_NO_MONTHLY_REASON, EH_SETTLE_CAL, type EhStatementRow,
} from '../src/lib/elitehubzSettlement';
import { PROVIDER_FIELDS } from '../src/lib/providerIntegrationSpec';

// EliteHubz 日汇总(T14,PRD §3.7 B3)。
//
// 三件承重的事,每件**两个方向各一条断言**:
//  ① 分成率未配 → 不算应付、只显示 GGR;配了 → 算得出
//  ② 陈年未对上:窗口外的进这一档;窗口内的**不许**进
//  ③ 本家没有月单 → 一句话,**不是 0**

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const NOW = new Date('2026-03-11T09:00:00Z'); // GMT+0 的 03-11;回看 3 天 ⇒ 覆盖 03-08..03-10

function stmt(day: string, rec: Record<string, unknown> | null, extra: Partial<EhStatementRow> = {}): EhStatementRow {
  return {
    id: `id-${day}`, settleDate: day, diffFlag: rec ? String(rec.diffFlag ?? 'CLEAN') : 'UNCHECKED',
    pulledAt: new Date('2026-03-11T02:00:00Z'),
    resolvedAt: null, resolvedBy: null, resolveNote: null, tamperCount: 0,
    raw: rec ? { reconcile: rec } : null,
    ...extra,
  };
}

/** 一条「我方有对方没有」的证据行(T13 写进 `raw.reconcile.entries` 的形状)。 */
const oursOnlyEntry = (key: string, bet: string) => ({
  cls: 'oursOnly', key, gameCode: 'JILI_X', roundRef: key, orderId: null,
  tenantId: 't1', userId: 'u1',
  ours: { bet, payout: '0' }, theirs: null,
  txAnchor: 'unknown', keyRelaxed: false, hasOtherLegs: false, theirsZeroAmount: false,
});

const recon = (over: Record<string, unknown> = {}) => ({
  at: '2026-03-11T02:00:00Z', diffFlag: 'DIFF',
  counts: { matched: 2, theirsOnly: 0, oursOnly: 1, amountDiff: 0,
    theirsZeroAmount: 0, keyRelaxed: 0, txAnchorMismatch: 0, otherLegs: 0 },
  oursTotals: { bet: '10000', payout: '4000' },
  theirsTotals: { bet: '8000', payout: '4000' },
  entries: [oursOnlyEntry('JILI_X:r1', '2000')],
  truncated: 0,
  ...over,
});

// ── ① 分成率 ──────────────────────────────────────────────────────────────

test('分成率未配 → 不算应付,只显示 GGR', () => {
  const v = ehDailyView([stmt('2026-03-10', recon())], { now: NOW, revShareBp: null });
  assert.equal(v.daily.length, 1);
  assert.equal(v.daily[0].oursGgrCents, '6000');       // GGR 照样算得出
  assert.equal(v.daily[0].payableCents, null);          // 应付**是 null,不是 '0'**
  assert.equal(v.payableTotalCents, null);
  assert.equal(v.ggrTotalCents, '6000');
});

test('分成率配了 → 算得出应付', () => {
  const v = ehDailyView([stmt('2026-03-10', recon())], { now: NOW, revShareBp: 1500 });
  assert.equal(v.daily[0].payableCents, '900');         // 6000 × 15%
  assert.equal(v.payableTotalCents, '900');
  assert.equal(v.revShareBp, 1500);
});

test('分成率配成 0 → 算得出一个真的 0,与「没配」分得开', () => {
  const zero = ehDailyView([stmt('2026-03-10', recon())], { now: NOW, revShareBp: 0 });
  const unset = ehDailyView([stmt('2026-03-10', recon())], { now: NOW, revShareBp: null });
  assert.equal(zero.daily[0].payableCents, '0');
  assert.equal(unset.daily[0].payableCents, null);
});

test('分成率那一格真的在后台卡上,而且有人读它(不是假配置面)', () => {
  const f = PROVIDER_FIELDS.elitehubz.find((x) => x.key === 'revShareBp');
  assert.ok(f, 'PROVIDER_FIELDS.elitehubz 必须有 revShareBp 这一格');
  assert.equal(f.secret, false);
  assert.equal(f.required, false); // 留空是合法状态(对方还没给费率)
  // 读方:取值经 `revShareBpOf`,消费点在日汇总里
  const src = read('src/lib/elitehubzSettlement.ts');
  assert.match(src, /revShareBpOf\(providerConfigValue\(ELITEHUBZ_PROVIDER, 'revShareBp'\)\)/);
});

// ── ② 陈年未对上(裁决 D-38)──────────────────────────────────────────────

test('陈年未对上 · 窗口外仍是「我方有对方没有」的局,进这一档', () => {
  const v = ehDailyView([stmt('2026-03-05', recon())], { now: NOW, revShareBp: null });
  assert.equal(v.staleUnmatched.length, 1);
  assert.equal(v.staleUnmatched[0].settleDate, '2026-03-05');
  assert.equal(v.staleUnmatched[0].key, 'JILI_X:r1');
  assert.equal(v.staleUnmatched[0].betCents, '2000');
  assert.equal(v.daily[0].outOfWindow, true);
});

test('陈年未对上 · 窗口内的同一种局**不许**出现在这一档', () => {
  // 03-09 还在 3 天回看窗口里 —— 那是在途局,下一轮勾对会自愈
  const v = ehDailyView([stmt('2026-03-09', recon())], { now: NOW, revShareBp: null });
  assert.equal(v.staleUnmatched.length, 0);
  assert.equal(v.daily[0].outOfWindow, false);
  // 但它照样是当日的差异,日表上看得见 —— 不是被吃掉了
  assert.equal(v.daily[0].counts.oursOnly, 1);
});

test('陈年未对上 · 只收 oursOnly,不收「对方有我方没有」', () => {
  const theirsOnly = {
    cls: 'theirsOnly', key: 'JILI_X:r9', gameCode: 'JILI_X', roundRef: null, orderId: 'o9',
    tenantId: null, userId: null, ours: null,
    theirs: { bet: '500', payout: '0', result: 'Settled' },
    txAnchor: 'unknown', keyRelaxed: false, hasOtherLegs: false, theirsZeroAmount: false,
  };
  const v = ehDailyView([stmt('2026-03-05', recon({ entries: [theirsOnly] }))], { now: NOW, revShareBp: null });
  assert.equal(v.staleUnmatched.length, 0);
});

test('陈年未对上 · 清单被截断过要说出来(少列一条 = 少一笔要去要的钱)', () => {
  const v = ehDailyView(
    [stmt('2026-03-05', recon({ truncated: 37 }))], { now: NOW, revShareBp: null });
  assert.equal(v.staleTruncatedDays, 1);
  assert.equal(v.daily[0].evidenceTruncated, 37);
});

// ── ③ 本家没有月单 ────────────────────────────────────────────────────────

test('本家没有月单:说出来的是一句话(说明为什么没有),不是一个数', () => {
  assert.ok(EH_NO_MONTHLY_REASON.length > 20);
  assert.match(EH_NO_MONTHLY_REASON, /问题 29/);         // 说得出为什么没有
  assert.match(EH_NO_MONTHLY_REASON, /还没有这个东西/);   // 说得出「不是 0」
  // 它会原样进 antd 的 Text —— markdown 的 `**` 会显示成字面星号(实机撞过)
  assert.doesNotMatch(EH_NO_MONTHLY_REASON, /\*\*/);
});

test('EliteHubz 那一档不渲染月度结算单表,只渲染那句话', () => {
  const src = read(PANEL);
  // 那句话必须**作为说明文字**出现(Alert 的 description),而不是被塞进某个数字位
  assert.match(src, /description=\{d\?\.monthlyUnavailableReason/);
  assert.match(src, /message="本家没有月度结算单"/);
  // 月度那一整套机器一个都不许出现在这一档 —— 出现就意味着有地方要显示一个数,
  // 而这一家根本没有月单,那个数只能是编的(绿灯骗人)。
  // **只看代码行,滤掉注释** —— 注释里正解释着「月度那一档为什么是一句话」,
  // 连注释一起扫的话断言恒红,而红在正确的代码上比不扫更糟(纪律 ②′)。
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  // ⚠️ 不许把「月度结算单」这个**名词**列进来:说明这一档为什么不存在,必须叫得出它的名字
  // (Alert 标题就是「本家没有月度结算单」)。要禁的是**机器**,不是名词。
  for (const dead of ['MonthlyRow', '标记已打款', '标记已核对', 'alloc=', '月度应付', '<Table<Monthly']) {
    assert.ok(!code.includes(dead), `EliteHubz 档不该出现「${dead}」—— 本家没有月单`);
  }
  // 也不许有任何写着「月」的统计位(Statistic 的标题)
  assert.ok(!/Statistic title="[^"]*月/.test(src), 'EliteHubz 档不许有月度统计位');
});

// ── 页面结构(admin-design:列宽档位 + scroll.x = 列宽之和 + 空态不许裸「暂无数据」)──

const PANEL = 'src/app/platform/provider-settlement/EliteHubzSettlementPanel.tsx';

/**
 * 一段列定义里的列宽,**按 `,` 或 `}` 收尾都要抓到**。
 *
 * ⚠️ 只按逗号收尾的写法(第一版)会**漏掉整列** —— 证伪实测:插一列
 * `width: COL.tag }`(末列没逗号)时,「scroll.x = 列宽之和」那条照样绿。
 * 漏掉一列的表现正是这条守卫要防的东西,所以取数方式自己不能有这个洞。
 */
function widthsIn(src: string, from: string, to: string): string[] {
  const a = src.indexOf(from); const b = src.indexOf(to);
  assert.ok(a >= 0 && b > a, `锚点丢了:${from} / ${to}`);
  return [...src.slice(a, b).matchAll(/width: ([^,}]+)[,}]/g)].map((m) => m[1].trim());
}

test('EliteHubz 两张表:每列都写 width 且取自档位常量', () => {
  const src = read(PANEL);
  assert.match(src, /from '@\/lib\/adminColumnWidths'/);
  // **只扫列定义那两段**,不扫全文件 —— 页面里的 CSS 也写 `width:`,连它一起扫会
  // 红在一段完全正确的样式上,而红在正确的代码上比不扫更糟(它会被人关掉)。
  const widths = [...widthsIn(src, 'const dailyCols', 'const DAILY_X'),
    ...widthsIn(src, 'const staleCols', 'const STALE_X')];
  assert.ok(widths.length >= 18, `列数太少,守卫可能扫错了文件:${widths.length}`);
  for (const w of widths) {
    assert.match(w, /^(COL\.\w+(\(\d+\))?|COL_NAME|COL_TEXT|COL_NOTE)$/, `列宽必须取自档位常量,实际是 ${w}`);
  }
  // `scroll.x` 必须是算出来的列宽之和,不许写 'max-content'
  assert.match(src, /scroll=\{\{ x: DAILY_X \}\}/);
  assert.match(src, /scroll=\{\{ x: STALE_X \}\}/);
  assert.ok(!/scroll=\{\{ x: 'max-content' \}\}/.test(src), "EliteHubz 档不许用 'max-content'");
});

test('EliteHubz 两张表的 scroll.x 恰好等于各列宽之和', () => {
  // 与页面同一份档位常量算一遍 —— 页面里那两个表达式若少加一列,这里就对不上。
  // (直接把页面那行抄进守卫的话,两边一起错、断言恒真;所以这里从列定义**数**出来。)
  const src = read(PANEL);
  const { COL, COL_NAME, COL_TEXT, COL_NOTE } = require('../src/lib/adminColumnWidths') as
    typeof import('../src/lib/adminColumnWidths');
  const val = (w: string) => Function('COL', 'COL_NAME', 'COL_TEXT', 'COL_NOTE', `return ${w}`)(
    COL, COL_NAME, COL_TEXT, COL_NOTE) as number;
  const sum = (ws: string[]) => ws.reduce((s2, w) => s2 + val(w), 0);

  const declared = (name: string) => {
    const line = src.split('\n').find((l) => l.trim().startsWith(`const ${name} =`));
    assert.ok(line, `没找到 ${name}`);
    return val(line.split('=')[1].replace(';', '').trim());
  };
  // 逐日汇总表带 `expandable`——展开图标占一列,但那一列不在 `dailyCols` 数组里
  // (与 `test/adminTableScan.ts` 的 `extraColumns()` 同一口径:rowSelection/expandable
  // 的 `columnWidth` 不在 `columns` 里却占位,必须算进 scroll.x)。从 JSX 里单独抓这一个值,
  // 不能从 `dailyCols` 到 `DAILY_X` 那一段抓——`expandable` 写在 JSX 里,晚于 `DAILY_X` 声明。
  const expandableAt = src.indexOf('expandable={{');
  assert.ok(expandableAt >= 0, '逐日汇总表没有 expandable——如果这张表已经不再展开,连带把上面这行断言改掉');
  const expandableBlock = src.slice(expandableAt, src.indexOf('}}', expandableAt));
  const expandableWidth = [...expandableBlock.matchAll(/columnWidth: ([^,}]+)[,}]/g)].map((m) => m[1].trim());
  assert.equal(expandableWidth.length, 1, '展开列必须恰好给一个 columnWidth');
  assert.equal(declared('DAILY_X'), sum(widthsIn(src, 'const dailyCols', 'const DAILY_X')) + sum(expandableWidth),
    'DAILY_X 必须等于逐日汇总表各列宽之和 + 展开列宽(不在 columns 里,却占一列)');
  assert.equal(declared('STALE_X'), sum(widthsIn(src, 'const staleCols', 'const STALE_X')),
    'STALE_X 必须等于陈年未对上表各列宽之和');
});

test('EliteHubz 两张表的空态是一句人话,不是裸「暂无数据」', () => {
  const src = read(PANEL);
  assert.equal((src.match(/AdminEmpty text=/g) ?? []).length, 2, '两张表各要一个说人话的空态');
  assert.ok(!src.includes('暂无数据'));
});

test('结算页顶部真的有供应商切换,且清单从注册表派生', () => {
  const src = read('src/app/platform/provider-settlement/ProviderSettlementClient.tsx');
  assert.match(src, /SETTLEMENT_PROVIDERS\.map/);
  assert.match(src, /<Segmented/);
  assert.match(src, /EliteHubzSettlementPanel/);
  // 页面不许自己写死供应商名字(接第三家时会漏掉这一处)
  assert.ok(!/options=\{\[\s*\{\s*value: 'cryptogame'/.test(src));
});

test('归日:EliteHubz 日汇总用的是 GMT+0 那把尺子', () => {
  assert.equal(EH_SETTLE_CAL.tzOffsetMin, 0);
  assert.equal(EH_SETTLE_CAL.dayKeyOf(new Date('2026-03-10T18:30:00Z')), '2026-03-10');
});

test('接口按 provider 分派,且 EliteHubz 走的是自己的读侧', () => {
  const src = read('src/app/api/admin/provider-settlement/route.ts');
  assert.match(src, /settlementProviderOf\(url\.searchParams\.get\('provider'\)\) === 'elitehubz'/);
  assert.match(src, /ehSettlementOverview\(\)/);
  // 平台闸仍在最前面(结算是平台↔游戏方的商务数据,租户超管不许看)。
  // 只看 GET 的函数体 —— 从文件头找的话会撞上 import 那一行,断言就永远为假。
  const body = src.slice(src.indexOf('export async function GET'), src.indexOf('export async function POST'));
  const gate = body.indexOf('if (!isPlatform)');
  const branch = body.indexOf('await ehSettlementOverview()');
  assert.ok(gate >= 0 && branch > gate, '平台闸必须在 provider 分派之前');
});
