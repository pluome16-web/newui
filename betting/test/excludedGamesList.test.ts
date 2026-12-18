import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import {
  excludedGameRows, withExcluded, withoutExcluded,
} from '../src/lib/excludedGamesSpec';

// 排除名单「下方列出来」(T101,2026-09-09 PO 实机提)。
//
// 缘起:返水规则页配了 3 款,页面只显示 2 个标签。值没丢 —— 名单靠多选下拉的标签显示,
// 而标签名字要拿游戏码去游戏目录里查,目录又是点开下拉才懒加载的。
//
// ⚠️ **勘误(2026-09-09,写守卫当天实测后改写)**:本段原写「目录没加载 / 那款下架后
// **已经生效的排除项在界面上不存在**」。**那句话是假的** —— rc-select 会拿值本身当标签,
// 那种情况下框里仍然是一个裸码标签(取证在 `src/lib/excludedGamesSpec.ts` 文件头)。
// 旧写法真正的毛病是「裸码没有身份、没有说明,而且计数是第二个来源」。
// **没有把这句错话钉进任何断言** —— 下面所有断言判的都是**新行为**(值进来几条就列几行、
// 三档分得开、计数与行数同源),它们与那句错话无关,所以这次勘误一条断言都不用改。
//
// 承重点仍然只有一条:**行从「值」来,不从「选项」来。**
//
// 钉四类:① 纯层行为(喂真实数据形状跑一遍,不是 grep)· ② 组件接线(算对了要真的
// 喂给表格)· ③ 两页各自的接线与**各写各的**说明 · ④ 计数与行数同源。

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
/**
 * 去注释:本批注释里大量出现被断言的那些名字,不滤掉守卫会被自己的说明喂饱。
 *
 * ⚠️ **只按 `/* … *\/` 一条规则剥,别先剥「JSX 注释」`{/* … *\/}`** —— 本仓库另外几个
 * 守卫文件里那条 `\{\s*\/\*[\s\S]*?\*\/\s*\}` 是个陷阱:props 的类型字面量
 * `}: {` 后面紧跟一条 JSDoc 时,它会从那里一路吃到**文件后面第一个 `*\/}`**,
 * 把中间整段真代码一起吞掉 —— 断言于是红在一处完全正确的代码上(本单实撞,
 * 加了一条 JSX 注释之后当场复现)。剥块注释会在 JSX 注释里留下一对空的 `{}`,无害。
 */
const code = (s: string) => s
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const LIST = 'src/components/admin/ExcludedGamesList.tsx';
const REBATE = 'src/app/admin/rebate-rules/RebateRulesClient.tsx';
const WAGER = 'src/app/admin/wager-rules/WagerRulesClient.tsx';

// ══ ① 纯层:行从值来 ═══════════════════════════════════════════════════════

test('🔴 目录一次都没加载(`games === null`),名单里有几条就列几行', () => {
  // 这是改造前那句「已排除 N 款(展开下拉后显示游戏名)」的处境:运营看得到数字,
  // 看不到是哪几款。现在这一档必须仍然逐条列出来 —— 名字查不到就摆裸码。
  const rows = excludedGameRows(['plinko', 'cg:sanguo', 'coinflip'], null);
  assert.equal(rows.length, 3, '目录没加载就少列了行 —— 那正是这一单要修的形态');
  assert.deepEqual(rows.map((r) => r.code), ['plinko', 'cg:sanguo', 'coinflip'], '行的顺序/身份不是名单本身');
  for (const r of rows) {
    assert.equal(r.name, null);
    assert.equal(r.inCatalog, false);
    assert.equal(r.catalogLoaded, false, '「目录还没加载」被写成了「已不在目录里」—— 页面一开就对着每条喊下架');
  }
});

test('🔴 目录里没有的码**照样列出来**,并且分得清「没加载」与「不在目录里」', () => {
  // 平台撤授权 / 对方下架之后,那条排除仍然留在配置里、仍然在生效。按目录过滤掉的话
  // 它在界面上彻底消失,而运营永远查不出这款为什么不返水。
  const rows = excludedGameRows(['plinko', 'gone-game'], [{ code: 'plinko', name: '天天富豪' }]);
  assert.equal(rows.length, 2, '目录里没有的码被过滤掉了 —— 一条看不见却在生效的资金规则');
  assert.deepEqual(rows[0], { code: 'plinko', name: '天天富豪', inCatalog: true, catalogLoaded: true });
  assert.deepEqual(rows[1], { code: 'gone-game', name: null, inCatalog: false, catalogLoaded: true });
});

test('重复的码只出一行(行键是游戏码,重了 antd 会拿同一个键认两行)', () => {
  const rows = excludedGameRows(['a', 'a', 'b'], null);
  assert.deepEqual(rows.map((r) => r.code), ['a', 'b']);
  // 空值不占一行(配置是 jsonb,历史上可能混进空串)。
  assert.deepEqual(excludedGameRows(['', 'a'], null).map((r) => r.code), ['a']);
});

test('加 / 移除:已在名单里就原样返回同一个数组(调用方据此说一句,不静默)', () => {
  const cur = ['a', 'b'];
  assert.equal(withExcluded(cur, 'a'), cur, '重复加时返回了新数组 —— 运营点了「加进名单」什么提示都没有');
  assert.deepEqual(withExcluded(cur, 'c'), ['a', 'b', 'c']);
  assert.deepEqual(cur, ['a', 'b'], '加的时候改到了原数组');
  assert.deepEqual(withoutExcluded(['a', 'b', 'a'], 'a'), ['b'], '同一个码写了两遍时只移除了一处');
});

// ══ ② 组件接线:算对了要真的喂给表格 ══════════════════════════════════════════

test('🔴 列表的 `dataSource` 来自**值**,不来自游戏目录', () => {
  // 纯层写对、组件里改回去按目录渲染,故障形态和改造前一模一样(纪律 ②⁗:
  // 纯函数守卫不覆盖接线)。这一条就是那个接线单钉。
  const src = code(read(LIST));
  assert.match(src, /const rows = excludedGameRows\(codes, games\);/,
    '列表的行不是从 `codes`(值)算的');
  assert.match(src, /dataSource=\{rows\}/, '算出来的行没喂给表格');
  assert.ok(!/dataSource=\{[^}]*games/.test(src),
    '表格喂的是游戏目录 —— 目录没加载 / 那款已下架时,已生效的排除项会从界面上消失');
  assert.ok(!/codes\.(filter|includes)/.test(src) || !/games[\s\S]{0,40}\.filter\(/.test(src),
    '组件里出现了「拿目录去筛值」的写法 —— 那就是改造前那个缺陷');
});

test('🔴 「共 N 款」与列表行数**同源**(说 3 款、列 2 行正是 PO 撞到的观感)', () => {
  const src = code(read(LIST));
  assert.match(src, /共 \{rows\.length\} 款/, '计数不是从这张表的行数来的');
  assert.ok(!/codes\.length/.test(src), '组件里另算了一遍计数 —— 两处必然分叉');
});

test('游戏码那一格不依赖目录,任何情况下都画得出来', () => {
  const src = code(read(LIST));
  const cell = regionFrom(src, "title: '游戏码'", '    },', 'T101 · 游戏码列');
  assert.match(cell, /\{r\.code\}/, '游戏码这一格没有直接画 `code` —— 目录不在时这一行就没有身份了');
  assert.ok(!/games/.test(cell), '游戏码这一格去查了目录');
  // 列宽一律走档位常量,`scroll.x` = 各列宽之和(admin-design)。
  assert.match(src, /const W = \{ game: COL_NAME, code: COL\.shortId, note: COL_NOTE, ops: COL\.ops\(1\) \}/,
    '列宽不是档位常量 —— 页面里拍数字,和别的表必然漂');
  assert.match(src, /const scrollX = W\.game \+ W\.code \+ W\.note \+ W\.ops;/,
    '`scroll.x` 不等于各列宽之和 —— 多出来那截会让固定的操作列盖住左邻列');
});

// ══ ③ 两页各自接线 + 各写各的说明 ════════════════════════════════════════════
//
// ⚠️ 逐页各钉一条,**不许合并成「至少有一页用了」**:合并之后删掉其中一页的列表
// 照样绿,而那正是「有一处漏了」的形态(纪律 ②⁷)。

for (const [label, file, saveBtn] of [
  ['返水规则页', REBATE, '保存返水规则'],
  ['打码贡献页', WAGER, '保存打码贡献'],
] as const) {
  test(`🔴 ${label}的排除名单用共用列表渲染,喂进去的是 \`excluded\`(值)`, () => {
    const src = code(read(file));
    assert.match(src, /import \{ ExcludedGamesList \} from '@\/components\/admin\/ExcludedGamesList'/,
      `${label}没用共用列表 —— 各写一遍必然漂,而漂的表现是一页看得见、一页看不见`);
    const region = regionFrom(src, '<ExcludedGamesList', '/>', `T101 · ${label}的排除名单列表`);
    assert.match(region, /codes=\{excluded\}/, `${label}喂给列表的不是排除名单的值`);
    assert.match(region, /games=\{games\}/, `${label}没把目录传下去 —— 每一行都只会显示裸码`);
    assert.match(region, /onRemove=\{\(c\) => setExcluded\(withoutExcluded\(excluded, c\)\)\}/,
      `${label}的移除按钮没接上,或者绕开了纯层`);
  });

  test(`${label}的下拉只负责「加」,名单本身不再靠标签显示`, () => {
    const src = code(read(file));
    assert.ok(!/mode="multiple"/.test(src),
      `${label}又变回多选框 —— 框里的标签会漏掉查不到名字的那几款,与「共 N 款」对不上`);
    assert.match(src, /value=\{pick\}/, `${label}的下拉不是「挑一款」的意思了`);
    assert.match(src, /<Button type="primary" disabled=\{!pick\} onClick=\{addPicked\}>加进名单<\/Button>/,
      `${label}没有「加进名单」这个动作 —— 挑完了没地方按`);
    assert.match(src, /const next = withExcluded\(excluded, pick\);/, `${label}的「加」绕开了纯层`);
    // 改完要保存才生效,这句话得写在按钮旁边(这两页都不是点一下就落库的)。
    assert.ok(src.includes(saveBtn), `${label}没告诉运营改完要点「${saveBtn}」`);
    // 那句只在目录没加载时才出现的兜底提示已经删了 —— 下方列表无条件显示,它的前提没了。
    assert.ok(!/已排除 \{excluded\.length\} 款/.test(src),
      `${label}还留着「已排除 N 款」那句兜底 —— 它与列表行数是两个来源,正是 PO 撞到的形态`);
  });

  test(`${label}的排除名单**零业务行为改动**:值、保存体、按需加载一个字没动`, () => {
    const src = code(read(file));
    assert.match(src, /const \[excluded, setExcluded\] = useState<string\[\]>\(\(\) => \[\.\.\.\(initial(Rebate|Wager)\.excluded \?\? \[\]\)\]\)/,
      `${label}排除名单的初值/存储形状被动过了 —— 本单是纯呈现改造`);
    // 下拉一打开才去取整份目录(2000+ 款,首屏不等它)。prop 名两种都认:antd 把
    // `onDropdownVisibleChange` 换成了 `onOpenChange`,迁移由另一条线在做,钉死其中
    // 一个名字会红在一次完全正确的改名上。
    assert.match(src, /on(DropdownVisibleChange|OpenChange)=\{\(open\) => \{ if \(open\) void loadGames\(\); \}\}/,
      `${label}排除名单的按需加载被动过了`);
    assert.match(src, /excluded,?\s*\}/, `${label}的保存体里不再带 \`excluded\``);
  });
}

test('🔴 两页的「被排除会怎样」**各写各的**(合并了改错一页不会红)', () => {
  // 语义本来就不同:返水那边「算流水但不返水,而且流水不进阶梯当日门槛」;
  // 打码这边「返水照返,只是不推打码」。共用一句必然有一页在说谎。
  const rebate = regionFrom(code(read(REBATE)), '<ExcludedGamesList', '/>', 'T101 · 返水页列表');
  const wager = regionFrom(code(read(WAGER)), '<ExcludedGamesList', '/>', 'T101 · 打码页列表');
  assert.match(rebate, /不参与返水/, '返水页没说「不参与返水」');
  assert.match(rebate, /不进阶梯的当日门槛/, '返水页漏了「流水也不进阶梯当日门槛」这半句');
  assert.match(wager, /返水照返/, '打码页没说「返水照返」—— 运营会以为排除掉就连返水一起停了');
  assert.match(wager, /不推进任何奖金的打码进度/, '打码页没说清它到底停的是什么');
  // 两句必须真的不一样(共用组件最容易的偷懒是把说明写进组件里)。
  assert.ok(!/effectNote=\{<Text type="secondary">照算流水、<b>返水照返<\/b>/.test(rebate),
    '返水页用的是打码那句说明');
  assert.ok(!/不进阶梯的当日门槛/.test(wager), '打码页用的是返水那句说明');
  const list = code(read(LIST));
  assert.ok(!/不参与返水|返水照返/.test(list), '把某一页的语义写死进了共用组件 —— 另一页会跟着说谎');
});
