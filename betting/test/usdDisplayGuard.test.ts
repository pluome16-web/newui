import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';

// 玩家端美元展示口径的**结构守卫**(2026-08-30 用户拍板「都带 $ 和千分位」)。
//
// ── 它守的是什么 ─────────────────────────────────────────────────────────
// 同一个余额此前在玩家端有五种写法,每一处都是各自 `\`$${…}\`` 拼出来的 ——
// **每一处单看都写得对**,错在没有一处口径。这类缺陷不报错、不缺数据、
// typecheck 不看字符串、单测不渲染,只有把两个页面并排看才发现。
// 所以判据不是「有没有拼错」,是「**还有没有人在自己拼**」。
//
// ── 为什么连 `$` 后面跟表达式都禁 ─────────────────────────────────────────
// JSX 里的 `${x}` 是**字面 `$` + 表达式**(不是模板插值)—— 它正是全部五种写法的来源。
// 要判断一段 `${` 是插值还是字面美元,必须先把模板字符串整段挖掉;
// 挖掉之后还剩的 `${`,一定是渲染出去的那个美元号。

const SKIP_DIR = ['src/app/admin/', 'src/app/platform/', 'src/components/admin/', 'src/components/charts/'];
// 例外**逐个登记并写明理由** —— 一句「别的都不算」会让下一个新文件默认豁免。
const SKIP_FILE: Record<string, string> = {
};

function playerViews(): string[] {
  // `repoFiles` 已跟踪 ∪ 未跟踪未忽略,并剔掉工作区已删的 —— 本批的新文件也在里面。
  return repoFiles(/^src\/(app|components)\/.*\.tsx$/)
    .filter((f) => !SKIP_DIR.some((d) => f.startsWith(d)) && !(f in SKIP_FILE));
}

/** 去注释:块注释按行数补回换行,行号才对得上。 */
function decomment(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, (m) => '\n'.repeat((m.match(/\n/g) ?? []).length))
    .replace(/\/\/[^\n]*/g, '');
}

/**
 * 把模板字符串整段抹成等长空白(行号不变),留下代码里真正的 `${`。
 *
 * ⚠️ **不能用正则。** 正则的反引号配对是「最左优先」的:模板里套模板
 * (`` `a${x ? `(${y})` : ''}b` ``)时,它会把**外层的开引号**和**内层的开引号**配成一对,
 * 于是内层那段 `${y}` 反而露在外面被当成 JSX 里的美元号 —— 2026-09-21 实撞,
 * 守卫红在一处完全正确的 aria-label 上。**红在正确的代码上比不扫更糟,它会被人关掉**,
 * 所以这里改成一个按字符走的扫描器:进模板就抹,遇到 `${` 压栈回到代码态,遇到配对的 `}` 出栈。
 * (注释已由 `decomment` 去掉,所以只需要认模板、单双引号字符串与转义。)
 */
function blankTemplates(src: string): string {
  const out = src.split('');
  const blank = (i: number) => { if (out[i] !== '\n') out[i] = ' '; };
  // 栈里每一层是「模板」或「模板里的 ${} 表达式」;表达式层要数花括号,免得被对象字面量的 } 提前弹出。
  const stack: ({ k: 'tpl' } | { k: 'expr'; depth: number })[] = [];
  let quote: string | null = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const top = stack[stack.length - 1];
    if (quote) {
      if (top?.k === 'tpl') blank(i);
      if (c === '\\') { if (top?.k === 'tpl') blank(i + 1); i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (top?.k === 'tpl') {
      if (c === '\\') { blank(i); blank(i + 1); i++; continue; }
      if (c === '$' && src[i + 1] === '{') { blank(i); blank(i + 1); stack.push({ k: 'expr', depth: 0 }); i++; continue; }
      blank(i);
      if (c === '`') stack.pop();
      continue;
    }
    if (c === '`') { stack.push({ k: 'tpl' }); continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (top?.k === 'expr') {
      if (c === '{') top.depth++;
      else if (c === '}') { if (top.depth === 0) stack.pop(); else top.depth--; }
    }
  }
  return out.join('');
}

test('玩家端没有任何一处自己拼美元符号', () => {
  const files = playerViews();
  // 前置断言:扫描面塌了(比如 repoFiles 只列已跟踪文件)时,下面会空转全绿。
  assert.ok(files.length >= 60, `玩家端页面只扫到 ${files.length} 个,扫描面塌了`);
  assert.ok(files.includes('src/components/wallet/WalletBalanceCard.tsx'), '钱包余额卡不在扫描面里');
  assert.ok(files.includes('src/app/(member)/wallet/WalletClient.tsx'), '交易记录页不在扫描面里');

  const bad: string[] = [];
  for (const f of files) {
    const src = decomment(readFileSync(f, 'utf8'));
    src.split('\n').forEach((l, i) => {
      if (l.includes('$${')) bad.push(`${f}:${i + 1} 模板里拼了 $:${l.trim().slice(0, 80)}`);
    });
    // 挖掉模板字符串,剩下的 `${` 就是 JSX 里那个字面美元号。
    const noTpl = blankTemplates(src);
    noTpl.split('\n').forEach((l, i) => {
      if (/\$\{/.test(l)) bad.push(`${f}:${i + 1} JSX 里拼了 $:${l.trim().slice(0, 80)}`);
    });
    if (src.includes("toLocaleString('en-US'") && src.includes('FractionDigits')) {
      bad.push(`${f} 自己写了一份金额格式化`);
    }
  }
  assert.deepEqual(bad, [], `这些地方要改成 money.formatUsd / formatUsdCents:\n${bad.join('\n')}`);
});

// 余额那几个落点单独各钉一条 —— 合并成「至少有一处调了 formatUsd」的话,
// 删掉其中一个落点的调用照样绿,而那正是「有一处漏了」的形态(纪律 ②⁷)。
const BALANCE_SITES: [string, RegExp, string][] = [
  ['src/components/wallet/WalletBalanceCard.tsx', /\{formatUsd\(balance\)\}/, '钱包页大余额卡'],
  ['src/components/aurora/BalanceCapsule.tsx', /\{formatUsd\(balance\)\}/, '顶栏余额胶囊'],
  ['src/components/games/GameWallet.tsx', /formatUsd\(balance\)/, '游戏内钱包'],
  ['src/components/wallet/WithdrawForm.tsx', /\{formatUsd\(s\.balance\)\} <span/, '提现页可提现余额'], // 2026-12-24(T08)余额进了共用流程的状态,叫 `s.balance`
  ['src/components/v2/pages/withdraw/WithdrawPage.tsx', /formatUsd\(s\.balance\)/, '新版提款页可提余额'],
  ['src/components/aurora/MemberMenu.tsx', /\{formatUsd\(balance\)\}/, '个人中心左会员卡'],
  ['src/app/(member)/account/page.tsx', /\{formatUsd\(balance\)\}/, '账户总览余额'],
  ['src/app/games/[game]/GamePlay.tsx', /formatUsd\(balance\)/, '自研游戏页顶部余额'],
];
for (const [file, re, label] of BALANCE_SITES) {
  test(`余额落点走共用口径:${label}`, () => {
    assert.match(readFileSync(file, 'utf8'), re, `${label}(${file})没有调 formatUsd`);
  });
}

test('两个数据源都只给纯数字 —— 符号由展示组件出', () => {
  // 这是用户实机报的那个 bug 的两端:服务端首屏拼了 `$`、接口给纯数字,
  // 卡片挂着 window.focus 刷新,于是切个窗口回来 `$` 就没了。
  const shell = decomment(readFileSync('src/components/wallet/WalletShell.tsx', 'utf8'));
  assert.doesNotMatch(shell, /const display = [^\n]*`\$/, '服务端首屏又给余额拼了 $');
  assert.doesNotMatch(shell, /const display = [^\n]*'\$/, '兜底值又带上了 $');

  const layout = decomment(readFileSync('src/app/(member)/layout.tsx', 'utf8'));
  assert.doesNotMatch(layout, /const balance = [^\n]*\$/, '会员外壳又给余额拼了 $');

  // 接口尤其不许 —— 提现页拿这个值换算成分再算 25%/50%/最大,带符号就换算不了、三个按钮全填 0。
  const api = decomment(readFileSync('src/app/api/wallet/route.ts', 'utf8'));
  assert.doesNotMatch(api, /display:\s*`\$/, '接口给 display 拼了 $');
  // 2026-12-24 勘误(T08):原来钉 `Number(balance)`,而那时它只剩在注释里(按钮早改成分的整数运算)—— 这条其实在空转。
  // 改钉真代码(算法搬进了 `withdrawView.ts`),并去掉注释再比。
  const view = decomment(readFileSync('src/components/wallet/withdrawView.ts', 'utf8'));
  assert.match(view, /balanceCents = toMinorUnits\(balance, ACCOUNT_CURRENCY\)/, '提现页的快捷比例按钮不再读原始数字了?');
});

// ── 反方向:光禁「自己拼 $」是不够的,「漏加」它同样看不见 ────────────────────
//
// 上面那条守的是「还有没有人在自己拼美元号」。2026-08-31 资金板块盘点查出它有个
// 对称的盲区:**漏加**。两处实例,都在钱包这条路上:
//   · 提现页「免手续费」那一档:`到账 {preview.net} USD` → 渲染成 `到账 100.00 USD`
//     (无 $、无千分位),而同一行收费那一档是 `$100.00`。默认配置就是免手续费,
//     所以那是**多数租户看到的那一档**;
//   · 余额卡:`审核中提现 {pending} USD` → 同一张卡上,大数字 `$8,205.30`、这一行 `20.00`。
// 每一处单看都写得对,错在没有一处口径 —— 而原来那条断言永远不会红。
//
// 判据:玩家端渲染出去的**「一个插值紧跟着字面 USD」**,插值里必须有 formatUsd。
// 这个形状同时覆盖 JSX(`{x} USD`)与模板串(`${x} USD`),而**不会**误伤
// `{formatUsd(balance)} <span>USD</span>`(USD 在另一个元素里,中间隔着标签)。
// 写这条时先在修复前的代码上跑过:全玩家端**恰好命中那两处,零误报**。
test('玩家端渲染出去的美元数都过了 formatUsd(禁「自己拼」的反面:禁「漏加」)', () => {
  const files = playerViews();
  assert.ok(files.length >= 60, `玩家端页面只扫到 ${files.length} 个,扫描面塌了`);
  assert.ok(files.includes('src/components/wallet/WithdrawForm.tsx'), '提现页不在扫描面里');
  assert.ok(files.includes('src/components/wallet/WalletBalanceCard.tsx'), '余额卡不在扫描面里');

  const pat = /\$?\{([^{}]+)\}\s*USD/g;
  const bad: string[] = [];
  for (const f of files) {
    decomment(readFileSync(f, 'utf8')).split('\n').forEach((l, i) => {
      if (l.trim().startsWith('//')) return;
      for (const m of l.matchAll(pat)) {
        if (/formatUsd/.test(m[1])) continue;
        bad.push(`${f}:${i + 1} 美元数没过 formatUsd:${m[0].trim().slice(0, 60)}`);
      }
    });
  }
  assert.deepEqual(bad, [], `这些地方要改成 money.formatUsd / formatUsdCents:\n${bad.join('\n')}`);
});


// ── 人民币口径(2026-09-02,法币充值 SGPay)──────────────────────────────────
// 与美元同一条判据:玩家端不许自己拼 `¥` —— 一律走 `money.formatCny`。
// 法币充值引入了 CNY 落点(充值金额、通道限额、pay_amount、锁定牌价),不统一口径的话
// 每处各拼一遍就是「美元五种写法」换成人民币重演(frontend-aurora 已把这条写进规则)。
test('玩家端没有任何一处自己拼人民币符号', () => {
  const files = playerViews();
  assert.ok(files.length >= 60, `玩家端页面只扫到 ${files.length} 个,扫描面塌了`);
  assert.ok(files.includes('src/components/wallet/DepositForm.tsx'), '充值表单不在扫描面里');
  const bad: string[] = [];
  for (const f of files) {
    const src = decomment(readFileSync(f, 'utf8'));
    src.split('\n').forEach((l, i) => {
      if (l.trim().startsWith('//')) return;
      if (/¥\s*\$\{/.test(l)) bad.push(`${f}:${i + 1} 模板里拼了 ¥:${l.trim().slice(0, 80)}`);
    });
    const noTpl = src.replace(/`(?:[^`\\]|\\.)*`/gs, '``');
    noTpl.split('\n').forEach((l, i) => {
      if (l.trim().startsWith('//')) return;
      if (/¥\s*\{/.test(l)) bad.push(`${f}:${i + 1} JSX 里拼了 ¥:${l.trim().slice(0, 80)}`);
    });
  }
  assert.deepEqual(bad, [], `这些地方要改成 money.formatCny:\n${bad.join('\n')}`);
});

// CNY 落点**逐处各钉一条**(不许合并成「至少一处」—— 纪律 ②⁷:删其中一处照样绿正是漏的形态)。
// 【锚点更新 v2-features T07】订单头抽进共用的 `depositView.tsx`(旧站与 /v2 同一份);新版自己画的几处也各钉一条。
const DEP = 'src/components/wallet/DepositForm.tsx';
const DEP_VIEW = 'src/components/wallet/depositView.tsx';
const DEP_V2 = 'src/components/v2/pages/deposit/DepositPage.tsx';
const CNY_SITES: [RegExp, string, string][] = [
  [/formatCny\(selChannel\.minCny\)/, '通道单笔下限', DEP],
  [/formatCny\(selChannel\.maxCny\)/, '通道单笔上限', DEP],
  [/formatCny\(order\.requestedAmount\)/, '订单金额(差额说明)', DEP_VIEW],
  [/\{num\(formatCny\(amount\)\)\}/, '订单金额(订单头)', DEP_VIEW],
  [/formatCny\(order\.lockedRate\)/, '锁定牌价', DEP_VIEW],
  [/formatCny\(f\.payAmount\)/, '指引型应付金额大字', DEP],
  [/hint=\{`单笔 \$\{formatCny\(channel\.minCny\)\} – \$\{formatCny\(channel\.maxCny\)\}`\}/, '新版通道单笔限额', DEP_V2],
  [/num\(formatCny\(f\.payAmount\)\)/, '新版应付金额大字', DEP_V2],
];
for (const [re, label, file] of CNY_SITES) {
  test(`充值表单 CNY 落点走共用口径:${label}`, () => {
    assert.match(readFileSync(file, 'utf8'), re, `${label}没有调 formatCny`);
  });
}
