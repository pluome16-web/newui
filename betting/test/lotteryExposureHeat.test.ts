import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { regionFrom } from './sliceAt';

/**
 * 盘中敞口看板的热力格:**金额一路按分传到底**(2026-09-11 战役「六合彩修复」T19,裁决 D-182)。
 *
 * 缺陷(2026-07-31 存量,T01 实机撞到):后台「六合彩注单」页顶部的「盘中敞口看板」
 * 一展开就**整页白屏**,控制台 `Cannot convert 14697.999999999998 to a BigInt`。
 * 同一个数被换算了两次 —— 接口下发的是**分**,页面顶部 `money()` 把它 `Number()/100`
 * 变成美元浮点传给热力格,格子显示时又 `* 100` 交回**按分计算**的 `fmtUsd`,
 * 而 `146.98 * 100 = 14697.999999999998`,`BigInt()` 当场抛,整页崩。
 * 只要在售期里有一注特码、潜在派彩带零头就触发,与接单上限无关。
 *
 * 与 roadmap 里「对账页整页崩溃」同族:**接口按分下发、页面按美元渲染,两边各自看都对**;
 * typecheck 不看运行时数值、其余单测不渲染这个组件,只有真的打开看板才会炸。
 *
 * 为什么单独开一个文件而不并进 `lotteryAdminSplit.test.ts`:那份钉的是「谁能看到哪一页」
 * (菜单 vs 页面准入),与本条的展示层单位换算没有共同的被验对象;并进去会让两个
 * 完全不同的形态共用一份前置断言,将来任一方重构都会红在另一方身上。
 *
 * ── 两个方向 ────────────────────────────────────────────────────────────────
 * ① **正向**:喂会产生浮点零头的分值,渲染不抛错且金额正确(①②),
 *    并且配色强度与改前**逐位一致**(③ —— 观感不变,同时钉住 mag 的分母确实换成了分);
 * ② **反向**:把写法拆回「先除 100 再乘 100」时,①② 会当场抛 `RangeError`;
 *    源码两条(④⑤)另外钉住调用点与全文件同形写法,防止「函数写对、接错地方」(纪律 ②⁗)。
 *
 * ── 为什么要注入全局 React ──────────────────────────────────────────────────
 * `tsconfig.json` 是 Next 的 `"jsx": "preserve"`,tsx/esbuild 据此走 **classic runtime**
 * (生成 `React.createElement(...)`),而 Next 的源文件用 automatic runtime、从不 `import React`。
 * 于是直接 import 任何项目组件都会在渲染那一刻抛 `React is not defined`。
 * 这是**测试环境的适配**,不是产品代码的问题 —— 所以补在这里,不去改组件。
 * 赋值必须在 `import()` 组件**之前**发生,所以组件用动态 import(顶层 await 在 cjs 输出下不可用)。
 */
(globalThis as unknown as { React: typeof React }).React = React;

// 期次数据报表 2026-09-17 整体重做(PRD lottery-draw-report):`LotteryReports.tsx` 已删,金额外壳分散到三个新文件。
// ⑤ 原来扫的那个文件不存在了(退休条款 ①),扫描面改指向新文件,**每个文件各一条**(纪律 ②⁷)。
const REPORT_FILES = [
  'src/app/admin/lottery-reports/LotteryReportsClient.tsx',
  'src/app/admin/lottery-reports/reportShared.tsx',
  'src/app/admin/lottery-reports/[drawId]/DrawDetailClient.tsx',
];
// 热力格 2026-09-14 从 LotteryReports.tsx 拆出:原来加载它要连带加载 `@/components/admin` 出口拽着的
// ProComponents,本文件第一条用例因此约 11 秒。调用点(④)仍在 LotteryReports,金额外壳扫描(⑤)两个文件都扫。
const HEAT_FILE = join(process.cwd(), 'src/app/admin/lottery/HeatCell.tsx');
const heatSrc = readFileSync(HEAT_FILE, 'utf8');
// 2026-09-17 看板按玩法族重做,热力格的调用点搬到 ExposureBoard(PRD lottery-exposure-by-family §5)。
// ④ 的调用点与 ⑤ 的扫描面随之搬家 —— 被断言的对象换了文件,按守卫退休条款 ① 改指向。
const BOARD_FILE = join(process.cwd(), 'src/app/admin/lottery-exposure/ExposureBoard.tsx');
const boardSrc = readFileSync(BOARD_FILE, 'utf8');

// 选用例的口径(纪律 ②⁶:初始状态要能显出差异)——
// 这两个分值走「先除后乘」时**必然**抛错,`14700` / `333333` 这类恰好精确的不行:
//   14698 → 146.98 → 14697.999999999998   ✗ RangeError
//   250099 → 2500.99 → 250098.99999999997 ✗ RangeError
//   333333 → 3333.33 → 333333             ✓ 精确,正确与错误同值,证伪不出来
const NET = '14698';        // 庄家净 +$146.98
const PAYOUT = '250099';    // 潜在派彩 $2,500.99 —— 与 NET 刻意取不同值,字段互换也会红

async function cell(props: { n: number; netCents: string; payoutCents: string }) {
  const { HeatCell } = await import('../src/app/admin/lottery/HeatCell');
  const el = HeatCell(props) as unknown as React.ReactElement<{ title: React.ReactNode }>;
  return {
    tip: renderToString(el.props.title as React.ReactElement),
    body: renderToString(React.createElement(HeatCell, props)),
  };
}

test('① 带零头的分:渲染不抛错,悬停提示两个金额都对', async () => {
  const { tip } = await cell({ n: 7, netCents: NET, payoutCents: PAYOUT });
  // React SSR 会在文本与表达式之间插 `<!-- -->`,所以中间允许少量标记。
  assert.match(tip, /潜在派彩[\s\S]{0,20}?\$2,500\.99/,
    '潜在派彩没按分格式化 —— 分被换算成美元又乘回来的话这里根本渲染不出来(RangeError)');
  assert.match(tip, /庄家净[\s\S]{0,20}?\+[\s\S]{0,20}?\$146\.98/,
    '庄家净没按分格式化,或正负号丢了');
  // 两个字段不许互换:各自的值只能出现在自己那句话里。
  assert.doesNotMatch(tip, /潜在派彩[\s\S]{0,20}?\$146\.98/, '潜在派彩显示成了庄家净的值');
});

test('② 负数分(庄家亏)同样不抛错,格子里是四舍五入到元的共享外壳', async () => {
  const pos = await cell({ n: 7, netCents: NET, payoutCents: PAYOUT });
  assert.match(pos.body, /\+<!-- -->\$147</, '格子里的净额要走 fmtUsdWhole(分)——(14698+50)/100 = $147');
  assert.match(pos.body, /color:#166534/, '庄家盈应为绿字');

  const neg = await cell({ n: 8, netCents: '-250099', payoutCents: '1' });
  assert.match(neg.body, />-\$2,501</, '负数净额:-(250099+50)/100 = -$2,501');
  assert.match(neg.body, /color:#b91c1c/, '庄家亏应为红字');
  assert.match(neg.tip, /庄家净[\s\S]{0,20}?-\$2,500\.99/, '负数的悬停提示金额不对');
});

test('③ 配色强度与改前逐位一致($500 净最深)—— 观感不变,且 mag 的分母真的换成了分', async () => {
  // 改前:mag = min(1, |146.98| / 500) = 0.29396 → alpha = 0.10 + 0.29396*0.55 = 0.261678
  // 改后:mag = min(1, |14698| / 50000) —— 同一个数。分母忘了乘 100 的话这里会变成 1(全饱和)。
  const pos = await cell({ n: 7, netCents: NET, payoutCents: PAYOUT });
  assert.match(pos.body, /rgba\(22,163,74,0\.261678\)/,
    '绿档配色强度变了 —— mag 的分母应是 50000(分),不是 500(美元)');
  // 幅度超过 $500 要夹到 1:alpha = 0.12 + 0.6 = 0.72
  const neg = await cell({ n: 8, netCents: '-250099', payoutCents: '1' });
  assert.match(neg.body, /rgba\(220,38,38,0\.72\)/, '红档没有夹到最深');
});

test('④ 接线:特码族调用点直接把分喂给热力格,不再经 money()', async () => {
  const call = regionFrom(boardSrc, 'cur.map((h) =>', '</HeatGrid>', '④ 特码族热力格调用点');
  assert.match(call, /netCents=\{h\.netCents\}/, '调用点必须直接传 h.netCents(分)');
  assert.match(call, /payoutCents=\{h\.payoutCents\}/, '调用点必须直接传 h.payoutCents(分)');
  assert.doesNotMatch(call, /money\(|\/\s*100|\*\s*100/,
    '调用点又把分换算成美元了 —— 这正是白屏那条路径(纯函数写对、接错地方,故障形态一模一样)');
});

test('④′ 接线:正码 / 正码特两处调用点按赔付模式直接传分(逐处各一条,纪律 ②⁷)', async () => {
  for (const [anchor, label] of [['nm.zhengma.map(', '正码'], ['nm.zhengmate[pos].map(', '正码特']] as const) {
    const call = regionFrom(boardSrc, anchor, '</HeatGrid>', `④′ ${label}热力格调用点`);
    assert.match(call, /mode="payout"/, `${label}格子必须是赔付模式 —— 单个正码号没有独立的净额,画成绿红会被读成净额`);
    assert.match(call, /payoutCents=\{p\}/, `${label}调用点必须直接传分`);
    assert.doesNotMatch(call, /money\(|\/\s*100|\*\s*100/, `${label}调用点把分换算成美元了`);
  }
});

test('④″ 赔付模式:带零头的分渲染不抛错,只用红色系、不带正负号', async () => {
  const { HeatCell } = await import('../src/app/admin/lottery/HeatCell');
  const props = { n: 7, netCents: '0', payoutCents: PAYOUT, mode: 'payout' as const, label: '正码 07' };
  const el = HeatCell(props) as unknown as React.ReactElement<{ title: React.ReactNode }>;
  const tip = renderToString(el.props.title as React.ReactElement);
  const body = renderToString(React.createElement(HeatCell, props));
  assert.match(tip, /开出要赔[\s\S]{0,20}?\$2,500\.99/);
  assert.match(body, />\$2,501</, '格子里是四舍五入到元的赔付');
  assert.doesNotMatch(body, /rgba\(22,163,74|#166534|\+<!-- -->\$/, '赔付模式不许出现绿色或正号');
});

/** 注释行豁免后的代码行 —— 两个文件的说明里都写着 `146.98 * 100`(纪律 ②′:源码守卫要滤注释)。 */
const codeLines = (text: string) => text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));

/**
 * **按括号平衡取实参**,不做整行匹配 —— LotteryReports 里好几行是
 * `render: (v) => usdCell(v), sorter: (a, b) => money(a.x) - money(b.x)`:
 * 整行匹配会把 sorter 里合法的 money()(只用来比大小,不展示)误判成缺陷,
 * 而误报的代价是这条守卫从此没人看(与 admin-design 那条「误报让这一栏被忽略」同源)。
 */
function shellArgs(code: string[]): { fn: string; text: string }[] {
  const NAMES = ['fmtUsd', 'fmtUsdWhole', 'usdCell'];
  const args: { fn: string; text: string }[] = [];
  for (const line of code) {
    for (const fn of NAMES) {
      let from = 0;
      for (;;) {
        const i = line.indexOf(`${fn}(`, from);
        if (i < 0) break;
        // 前一个字符是标识符的一部分就不是这个函数(避免 fmtUsd 命中 fmtUsdWhole)。
        const prev = line[i - 1] ?? ' ';
        if (/[A-Za-z0-9_$]/.test(prev)) { from = i + 1; continue; }
        let depth = 0, j = i + fn.length;
        for (; j < line.length; j++) {
          if (line[j] === '(') depth++;
          else if (line[j] === ')') { depth--; if (depth === 0) break; }
        }
        args.push({ fn, text: line.slice(i + fn.length + 1, j) });
        from = j > i ? j : i + 1;
      }
    }
  }
  return args;
}

const BAD_ARG_MSG = '金额外壳按**分**计算,实参里出现 `* 100` / `money()` 说明这个数已经被换算成美元了 —— 有零头就 BigInt() 抛错、整页白屏';
const badArgs = (args: { fn: string; text: string }[]) =>
  args.filter((a) => /\*\s*100/.test(a.text) || /\bmoney\(/.test(a.text)).map((b) => `${b.fn}(${b.text})`);

// 两个文件**各一条**(纪律 ②⁷):合成一次扫描的话,热力格那个文件整个没被读到也照样绿。
// 门槛按各文件实际调用数取下限:总览 8 处、共用件 3 处、单期页 ≥10 处。原 ⑤ 的「sorter 里的 money() 不算实参」
// 自检随旧文件一起退休 —— 新页面不再有 money() 这个函数,那条自检已经没有对象。
const REPORT_MIN: Record<string, number> = { 'LotteryReportsClient.tsx': 8, 'reportShared.tsx': 3, 'DrawDetailClient.tsx': 10 };
for (const file of REPORT_FILES) {
  const name = file.split('/').pop()!;
  test(`⑤ ${name} 全文件:金额外壳的实参里不许出现 \`* 100\` 或 money()`, async () => {
    const args = shellArgs(codeLines(readFileSync(join(process.cwd(), file), 'utf8')));
    // 前置断言:扫描面塌了(改名、文件搬走、解析器写坏)要红在这里,而不是静默全绿。
    assert.ok(args.length >= REPORT_MIN[name], `${name} 只解析出 ${args.length} 处金额外壳调用 —— 扫描面塌了,这条守卫此刻什么也没在守`);
    assert.deepEqual(badArgs(args), [], BAD_ARG_MSG);
  });
}

test('⑤″ ExposureBoard 全文件:金额外壳的实参里不许出现 `* 100` 或 money()', async () => {
  const args = shellArgs(codeLines(boardSrc));
  assert.ok(args.length >= 12, `ExposureBoard 只解析出 ${args.length} 处金额外壳调用 —— 扫描面塌了`);
  assert.deepEqual(badArgs(args), [], BAD_ARG_MSG);
});

test('⑤′ HeatCell 全文件:金额外壳的实参里不许出现 `* 100` 或 money()', async () => {
  const args = shellArgs(codeLines(heatSrc));
  // 热力格自己有三处:悬停提示里两次 fmtUsd、格子里一次 fmtUsdWhole。少于三处 = 扫描面塌了或组件被搬走了。
  assert.ok(args.length >= 3, `热力格文件只解析出 ${args.length} 处金额外壳调用 —— 扫描面塌了`);
  assert.deepEqual(badArgs(args), [], BAD_ARG_MSG);
});

// ── ⑥ 别让它退回 11 秒(2026-09-14)──────────────────────────────────────────────
// 热力格原来长在 LotteryReports.tsx 里,格式函数从 `@/components/admin` 出口取,而那个出口连带导出
// AdminTable / AdminQueryFilter(ProComponents)—— 本文件第一条用例因此约 11 秒。拆出之后约 1.4 秒。
// 两条都是**只会慢、不会错**的退化:改回去功能完全正常、所有断言照样绿,所以要单独钉。
test('⑥ 热力格不经 `@/components/admin` 出口取格式函数(那个出口拽着 ProComponents)', () => {
  assert.match(heatSrc, /from '@\/components\/admin\/usdFormat'/, '热力格应当直接从 usdFormat 取 fmtUsd / fmtUsdWhole');
  assert.doesNotMatch(heatSrc, /from '@\/components\/admin'/,
    '热力格改回从 `@/components/admin` 出口取了 —— 功能不变,但它的单测会连带加载 ProComponents、从约 1 秒退回 11 秒');
});

test('⑥′ usdFormat 一个 import 都没有(它存在的意义就是轻)', () => {
  const fmt = readFileSync(join(process.cwd(), 'src/components/admin/usdFormat.ts'), 'utf8');
  assert.match(fmt, /export function fmtUsd\(/, 'usdFormat 里没有 fmtUsd 了 —— 前置条件不成立');
  assert.doesNotMatch(codeLines(fmt).join('\n'), /^\s*import\b|\brequire\(/m,
    'usdFormat 开始 import 别的东西了 —— 只要格式函数的地方会被连带拖慢,拆它出来的理由就没了');
});
