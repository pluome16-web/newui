import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// T2 · 对账页白屏单修 —— 错误边界结构守卫。
//
// React 错误边界(`getDerivedStateFromError`)在这仓库能用的渲染路径里**证明不了**是
// 「行为」层面 —— 试过 `react-dom/server` 的 `renderToStaticMarkup`,legacy 同步渲染器
// 不接错误边界,渲染异常照样原样抛出、不会走进 `getDerivedStateFromError`(2026-09-24 当场
// 实测:`Boom` 组件抛错时,`renderToStaticMarkup` 直接把异常甩到 Node 进程,而不是产出
// 「加载失败」的降级 HTML)。仓库也没有 jsdom/`@testing-library/react` 这类能挂载真实
// commit 阶段生命周期的设施,加一套只为这一条断言的库不值得(任务卡「不引新库」)。
//
// 所以本文件只钉**结构**:两处必须存在的地方,`<AdminBlockErrorBoundary>` 真的包住了
// 对应的块,而不是「文件里出现过这个组件名」。行为层的证明(某块真抛错时只有那一块
// 显示失败、其余块与整页不受影响)留给实机(`docs/campaigns/2026-09-02-对账优化/verify/t02/`
// 的截图/DOM 摘录),这正是任务卡「若只能靠实机看出,写明并附实机记录代替」的那一条。

const FILE = 'src/app/admin/reconciliation/ReconciliationClient.tsx';
// 2026-09-29(T28,战役「对账优化」):偿付与账本卡(连同漂移明细表)整块搬到「资金安全」页,两条守卫跟着搬;
// 旧页只剩「充提按状态」三栏,那一块照旧单独包一层。
// 2026-09-29(T18):同一路径改放「对账总览」,四块(待办 · 维度卡片 · 对账日历 · 充提按状态)各包一层 —— 逐块钉,
// 合成一条的话删掉其中一层照样绿(纪律 ②⁷)。
const SAFETY_FILE = 'src/app/admin/reconciliation/safety/SafetyClient.tsx';

test('对账总览:四块各自包了错误边界(充提按状态照旧单独一层)', () => {
  const src = readFileSync(FILE, 'utf8');
  assert.match(
    src,
    /<AdminBlockErrorBoundary label=\{FUNDS_TITLE\}>\s*<DepositWithdrawalStatusPanel d=\{state\.data\.funds\} \/>\s*<\/AdminBlockErrorBoundary>/,
    '充提按状态没有被 AdminBlockErrorBoundary 包住 —— 这一块抛错会带走整页(此前的白屏形态)',
  );
  assert.match(src, /<AdminBlockErrorBoundary label="待办"><TodoCard todos=\{state\.data\.todos\} \/><\/AdminBlockErrorBoundary>/, '待办没有单独包错误边界');
  assert.match(src, /<AdminBlockErrorBoundary label="维度卡片"><DimensionCards dims=\{state\.data\.board\.dimensions\} \/><\/AdminBlockErrorBoundary>/, '维度卡片没有单独包错误边界');
  assert.match(src, /<AdminBlockErrorBoundary label="对账日历"><ReconCalendar board=\{state\.data\.board\} \/><\/AdminBlockErrorBoundary>/, '对账日历没有单独包错误边界');
});

test('资金安全页：偿付 / 账本 / 闭合与账实三块各自包了错误边界', () => {
  const src = readFileSync(SAFETY_FILE, 'utf8');
  assert.match(src, /<AdminBlockErrorBoundary label="偿付能力">\s*<SolvencyCard s=\{d\.solvency\} \/>\s*<\/AdminBlockErrorBoundary>/, '偿付块没有单独包错误边界');
  assert.match(src, /<AdminBlockErrorBoundary label="账本自洽">\s*<LedgerCard ledger=\{d\.ledger\} \/>\s*<\/AdminBlockErrorBoundary>/, '账本块没有单独包错误边界');
  assert.match(src, /<AdminBlockErrorBoundary label="单据与凭证 · 资产端账实">/, '闭合与账实两块没有包错误边界');
});

test('资金安全页：账本明细表(含漂移三列)单独包了错误边界(不与账本整块共用同一层)', () => {
  const src = readFileSync(SAFETY_FILE, 'utf8');
  const at = src.indexOf('function LedgerCategory(');
  assert.ok(at !== -1, '账本明细组件找不到了,页面结构变了?');
  const body = src.slice(at);
  const b = body.indexOf('<AdminBlockErrorBoundary label={`${c.label}明细`}>');
  const t = body.indexOf("c.kind === 'ledger_drifted_account' && (");
  assert.ok(b !== -1 && t !== -1 && b < t,
    '漂移明细表没有单独包错误边界 —— 这三列此前正是这里炸穿整页的');
});

test('AdminBlockErrorBoundary 本身是错误边界(有 getDerivedStateFromError),不是普通包装组件', () => {
  // 这条钉的是「组件本身没被改成摆设」——`getDerivedStateFromError` 是错误边界唯一的
  // 必要条件(React 只认这个静态方法),删掉它组件还能编译、还能渲染,但抓不住任何异常。
  const src = readFileSync('src/components/admin/ErrorBoundary.tsx', 'utf8');
  assert.match(src, /static getDerivedStateFromError/, 'ErrorBoundary 组件丢了 getDerivedStateFromError,不再是错误边界');
  assert.match(src, /class AdminBlockErrorBoundary extends Component/, '不是 class 组件 —— React 错误边界只能用 class 实现');
});
