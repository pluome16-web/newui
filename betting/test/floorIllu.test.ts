import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hasFloorIllu } from '../src/components/lobby/FloorIllu';

/**
 * 首页分类砖的**彩色插画**(2026-09-23,PO 定「和原型一模一样」)。
 *
 * 它与线性图标是**两套并存**:内置厅出插画,运营自建的分类没有 key、仍走线性图标 ——
 * 少了后一半的话,新建一个分类首页那块砖就是一片空渐变。
 */

const read = (f: string) => readFileSync(f, 'utf8');
const stripComments = (s: string) => s
  .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const CARDS = 'src/components/home/HomeCategoryCards.tsx';
const CSS = 'src/app/globals.css';

test('A① 八个内置厅都有插画,没登记的键落回线性图标(两个方向各一条)', () => {
  // 逐条钉:合成「至少有一个厅有插画」的话,漏掉其中一张照样绿,而那块砖会秃着。
  for (const k of ['live', 'egame', 'boardcard', 'fishing', 'sports', 'lottery', 'cryptoindex', 'inhouse']) {
    assert.equal(hasFloorIllu(k), true, `厅「${k}」的插画没了 —— 那块砖会只剩渐变`);
  }
  // 反方向:运营自建的分类(没有 key / 陌生 key)不许硬塞一张,它要落回线性图标
  for (const k of [null, undefined, '', 'somethingCustom']) {
    assert.equal(hasFloorIllu(k), false, `自建分类被当成内置厅了(${String(k)})`);
  }
});

test('A② 两套并存:有插画出插画,没有的才出线性图标', () => {
  const src = stripComments(read(CARDS));
  // 大砖 / 宽砖 与 小砖**各一处**,合并成一处的话会漏掉另一种砖型
  assert.equal((src.match(/hasFloorIllu\(c\.iconKey\)\s*\n?\s*\?\s*<span className="nfgg-illu"/g) ?? []).length, 2,
    '插画 / 线性图标的分岔不是恰好两处(大砖那一处 + 小砖那一处)');
  assert.match(src, /<FloorIcon iconKey=\{c\.iconKey\} \/>/, '自建分类的线性图标兜底被删了 —— 新建分类那块砖会秃着');
});

test('B① 有插画的厅不吃那张自动挑的游戏封面', () => {
  // `coverUrl` 是服务端按热度自动挑的一款游戏缩略图,**不是运营配的资产** ——
  // 拿它盖掉专门画的厅插画,是用启发式换掉设计(设计稿演示面板默认那一档就是「无运营图」)。
  const src = stripComments(read(CARDS));
  assert.match(src, /const img = !!c\.coverUrl && !hasFloorIllu\(c\.iconKey\);/,
    '有插画的厅又去吃自动封面了 —— 首页那几块砖会变回随机游戏截图');
});

test('C① 三种砖型的尺寸与贴边逐条钉(设计稿逐个量出来的)', () => {
  const css = read(CSS);
  // 合并成「至少有一处设了尺寸」的话,漏掉小砖那一档就会让插画压在标题上。
  for (const [sel, size, why] of [
    ['\\.nfgg-cat\\[data-size="big"\\] > \\.nfgg-illu > svg', '120px', '大砖'],
    ['\\.nfgg-cat\\[data-size="wide"\\] > \\.nfgg-illu > svg', '84px', '宽砖'],
    ['\\.nfgg-mini > \\.nfgg-illu > svg', '58px', '小砖'],
  ] as const) {
    assert.match(css, new RegExp(`${sel}\\s*\\{\\s*width:\\s*${size}`), `${why}的插画尺寸不是 ${size}(设计稿定的)`);
  }
  // 大砖 / 宽砖**贴底**(插画在 viewBox 底边是切断的,悬空会留一条硬横切线);小砖反过来**贴顶**(下半部分是文字)
  assert.match(css, /\.nfgg-cat\[data-size="big"\] > \.nfgg-illu \{ @apply right-0 bottom-0; \}/, '大砖的插画没有贴右下');
  assert.match(css, /\.nfgg-mini > \.nfgg-illu \{ @apply right-0 top-0; \}/, '小砖的插画没有贴右上 —— 贴底会正压在标题上');
  // 真有运营图的那一档(自建分类)仍然不画插画:两层叠起来发灰
  assert.match(css, /\.nfgg-cat\[data-img="true"\] > \.nfgg-illu \{ display: none; \}/, '有图时没把插画收起来');
});
