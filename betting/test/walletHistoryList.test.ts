import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeById, appendById } from '../src/app/(member)/wallet/WalletClient';

// 交易记录列表的两个拼接函数(2026-07-26:移动端改成一直往下滑加载)。
//
// 这两个函数很短,但**它们错了没有任何报错**,只是玩家的列表变得莫名其妙:
//   · append 写反 → 新加载的一页跑到最前面,时间顺序整个乱掉;
//   · merge 写成整段替换 → 玩家滑到第 5 屏时,一次后台轮询把他弹回第 1 屏;
//   · 两者都不去重 → 轮询和滚动同时取到同一批,列表里出现两条一模一样的记录
//     (React 还会因为 key 重复报警,但那是在控制台里,玩家看不见)。
// 所以抽成纯函数单独钉住。

type Row = { id: string; amount: string };
const r = (id: string, amount = '1.00') => ({ id, amount }) as Row;

test('往下滑加载:新一页接在尾巴上,不是插到最前面', () => {
  const out = appendById([r('a'), r('b')] as never, [r('c'), r('d')] as never);
  assert.deepEqual(out.map((x) => x.id), ['a', 'b', 'c', 'd'],
    '顺序错了 —— 交易记录是按时间倒序的,新一页必须接在后面');
});

test('往下滑加载:重复的那条不再出现第二次', () => {
  // 轮询刚把 b 刷进来,滚动又拉到含 b 的一页 —— 不去重就会看到两条一样的记录。
  const out = appendById([r('a'), r('b')] as never, [r('b'), r('c')] as never);
  assert.deepEqual(out.map((x) => x.id), ['a', 'b', 'c']);
});

test('轮询刷新:状态就地更新,已经滑出来的不丢', () => {
  const prev = [r('a', '1.00'), r('b', '2.00'), r('c', '3.00')] as never;
  const out = mergeById(prev, [r('a', '9.99')] as never); // a 的状态变了(打款中 → 已到账)
  assert.deepEqual(out.map((x) => x.id), ['a', 'b', 'c'], '已经加载出来的记录被刷没了 —— 玩家会被弹回第一屏');
  assert.equal(out[0].amount, '9.99', '同一条记录没有被新数据更新');
});

test('轮询刷新:期间新产生的记录插到最前面', () => {
  const out = mergeById([r('b'), r('c')] as never, [r('new'), r('b')] as never);
  assert.deepEqual(out.map((x) => x.id), ['new', 'b', 'c'],
    '轮询期间新到账的记录没有出现在最前面');
});

test('两端形态是分开的:移动端滑动加载,桌面端翻页', () => {
  // 判据钉在源码上 —— 这两套底部控件必须各自限定屏宽,
  // 少一个 `sm:` 就会变成「移动端既有哨兵又有翻页按钮」或者反过来。
  // 勘误(2026-09-21 NFGG):断点由 `sm`(640)改成 `lg`(1024)—— 全站手机壳都以 1024 为界,
  // 这一页原来在 640~1024 之间是「桌面表格 + 手机壳」的混搭。判据本身一个字没变:
  // 两套底部控件各自限定屏宽,且 `matchMedia` 的那个数必须与 class 上的断点是同一个。
  const src = readFileSync('src/app/(member)/wallet/WalletClient.tsx', 'utf8');
  assert.match(src, /ref=\{sentinel\}[^]{0,300}lg:hidden/, '滑动加载的哨兵没有限定成移动端');
  assert.match(src, /hidden items-center justify-end gap-2 lg:flex/, '翻页按钮没有限定成桌面端');
  assert.match(src, /matchMedia\('\(max-width: 1023\.98px\)'\)/,
    '判断移动端的断点与 `lg:` 不一致 —— 会出现「用表格却在无限滚动」的错位形态');
});

test('两个拼接函数真的接在了该接的地方', () => {
  // **上面四条只钉住了函数本身**。证伪时实测:把轮询那行从 merge 改成整段替换,
  // 函数的单测照样全绿 —— 因为没有任何一条用例走到调用点。
  // 纯函数守卫的通病:函数对、接错了地方,一样静默出错。
  const src = readFileSync('src/app/(member)/wallet/WalletClient.tsx', 'utf8');
  assert.match(src, /if \(mobile\) loadHistory\(0, histType, 'merge'\)/,
    "移动端轮询没有走 merge —— 玩家滑到第 5 屏时会被一次后台刷新弹回第 1 屏");
  assert.match(src, /mode === 'merge' \? mergeById\(prev, items\)/, "merge 模式没有调 mergeById");
  assert.match(src, /mode === 'append' \? appendById\(prev, items\)/, "append 模式没有调 appendById");
  assert.match(src, /loadHistory\(hPage \+ 1, histType, 'append'\)/, '滑到底加载的不是 append 模式');

  // 自动加载必须有可点的兜底:IntersectionObserver 在某些环境里不回调
  // (2026-07-26 实测),只做自动加载的话列表会永远停在第一页且零提示。
  assert.match(src, /ref=\{sentinel\}[^]{0,300}onClick=/,
    '滑动加载的哨兵不可点 —— IntersectionObserver 不回调时玩家就再也翻不动了');
});

test('筛选行:移动端单行横滑,桌面换行(形态差异写在基元里)', () => {
  // 2026-07-27 用户定 A 方案:6 个筛选在 375px 下折成两行,改成单行横滑。
  const css = readFileSync('src/app/globals.css', 'utf8');
  const src = readFileSync('src/app/(member)/wallet/WalletClient.tsx', 'utf8');

  const primitive = css.match(/\.au-chiprow \{[^}]*\}/);
  assert.ok(primitive, '.au-chiprow 基元不见了 —— 守卫会空转');
  assert.match(primitive[0], /overflow-x-auto/, '筛选行不再横滑');

  // ① 形态差异必须在基元的媒体查询里,不许改用 `sm:` 前缀修饰组件类 ——
  //    能不能生成变体取决于构建配置,**失败是静默的**(桌面悄悄退回移动端形态)。
  assert.match(css, /@media \(min-width: 640px\) \{\s*\.au-chiprow \{[^}]*flex-wrap/,
    '桌面换行没有写进基元的媒体查询 —— 用 `sm:` 修饰组件类会静默失效');
  assert.ok(!/\bsm:flex-wrap\b/.test(src), '筛选行改用了 `sm:flex-wrap`,这在 @layer components 类上不可靠');

  // ② 右缘渐隐必须是**有条件**的:无条件挂着的话,内容放得下时
  //    最后一个筛选也会被虚化,看起来像禁用。
  // ⚠️ 这条原来写成「存在 .au-chiprow[data-more] … mask-image」就算过 ——
  //    证伪时发现它会匹配到**桌面那条清除渐隐的覆盖规则**,把渐隐改成无条件挂着照样绿。
  //    判据要正着写:渐变必须绑在 data-more 上,且**无条件的 .au-chiprow 里一个 mask 都不许有**。
  assert.match(css, /\.au-chiprow\[data-more="true"\][^}]*mask-image:\s*linear-gradient/,
    '右缘渐隐不是按「还能不能往右滑」挂的');
  const unconditional = [...css.matchAll(/\.au-chiprow\s*\{[^}]*\}/g)].map((m) => m[0]);
  assert.ok(unconditional.length >= 1, '解析不到无条件的 .au-chiprow 规则 —— 守卫会空转');
  assert.deepEqual(unconditional.filter((b) => /mask-image/.test(b)), [],
    '渐隐挂在了无条件的 .au-chiprow 上 —— 内容放得下时,最后一个筛选也会被虚化成禁用的样子');
  assert.match(css, /min-width: 640px\)[^]*\.au-chiprow\[data-more="true"\][^}]*mask-image: none/,
    '桌面没有清掉渐隐 —— 最右边那个筛选会看起来是禁用的');
  assert.match(src, /data-more=\{chipMore\}/, '组件没有把「还能不能往右滑」写回 DOM');
  assert.match(src, /scrollWidth - el\.clientWidth - el\.scrollLeft/, '没有测量剩余可滑距离,渐隐会一直挂着');

  // ③ 平滑滚动要跟着「减少动态效果」一起关掉 —— 全局 reduce 块原来只压了 animation-*,
  //    而横滑行用的是 scroll-behavior,漏在外面(数同类:首页楼层 .au-shelf 同款)。
  assert.match(css, /prefers-reduced-motion: reduce\)[^}]*\{[^]*?scroll-behavior:\s*auto\s*!important/,
    '「减少动态效果」没有关掉平滑滚动 —— 横滑行仍会整段滑行');

  // ④ 选中项要滚进视野,且**不许把页面一起纵向滚动**
  assert.match(src, /scrollIntoView\(\{ inline: 'nearest', block: 'nearest' \}\)/,
    "选中筛选没滚进视野,或漏了 block:'nearest'(默认值会连页面一起跳)");
});
