import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';

/**
 * 游戏画面「全屏」的守卫(2026-09-23,PO 实机报「手机上点了没反应」)。
 *
 * 缺陷形态:只调 `element.requestFullscreen()`,外面还包着 `typeof === 'function'` ——
 * **iOS 上这个方法根本不存在**,那道闸直接跳过,不报错、不提示、什么都不发生。
 * typecheck 不看运行时有没有这个方法、单测不渲染、E2E 断的是发没发钱,
 * 只有拿真手机点一下才看得见。所以这里钉的是**「三档都在 + 三处都走同一份」**。
 */

const read = (f: string) => readFileSync(f, 'utf8');
const stripComments = (s: string) => s
  .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
  .replace(/\/\*[\s\S]*?\*\//g, '');

const FS = 'src/components/games/gameFullscreen.ts';
const WALLET = 'src/components/games/GameWallet.tsx';
const FRAME = 'src/components/games/GameFrame.tsx';
const CSS = 'src/app/globals.css';

test('A① 进全屏三档都在(逐条钉 —— 少一档就有一批手机回到「点了没反应」)', () => {
  const src = stripComments(read(FS));
  const at = src.indexOf('export async function enterGameFullscreen');
  assert.ok(at > 0, '进全屏的单源没了');
  const body = src.slice(at, src.indexOf('\n}', at));
  // 合成「至少有一条路」的话,删掉 webkit 或伪全屏那档照样绿,而那正是要修的形态。
  assert.match(body, /el\.requestFullscreen/, '缺标准 API 那一档');
  assert.match(body, /el\.webkitRequestFullscreen/, '缺 webkit 前缀那一档(老 Safari / 部分安卓内嵌浏览器)');
  assert.match(body, /classList\.add\(PSEUDO_FS_CLASS\)/, '缺伪全屏兜底那一档 —— iOS 上元素全屏 API 根本不存在,没有这一档就是点了没反应');
  // 兜底必须在 try 之外:浏览器「有这个方法但拒绝」时也要退到伪全屏
  assert.ok(body.indexOf('catch') < body.indexOf('classList.add(PSEUDO_FS_CLASS)'),
    '伪全屏兜底写在了 try 里 —— 浏览器拒绝请求时会连兜底一起跳过');
});

test('A② 退全屏两种都收(只收一种的话,另一种下玩家出不来)', () => {
  const src = stripComments(read(FS));
  const at = src.indexOf('export async function exitGameFullscreen');
  const body = src.slice(at, src.indexOf('\n}\n', at));
  assert.match(body, /classList\.remove\(PSEUDO_FS_CLASS\)/, '退全屏没收伪全屏那一档');
  assert.match(body, /exitFullscreen\(\)/, '退全屏没收原生那一档');
  assert.match(body, /webkitExitFullscreen/, '退全屏没收 webkit 前缀那一档');
});

test('A③ 状态变化三个来源都听(少听一个 = 退出按钮该出现时不出现)', () => {
  const body = stripComments(read(FS));
  for (const [evt, why] of [
    ["'fullscreenchange'", '标准事件'],
    ["'webkitfullscreenchange'", 'webkit 前缀事件'],
    ['FS_EVENT', '伪全屏自己发的那条'],
  ] as const) {
    assert.ok(body.includes(`addEventListener(${evt}`), `订阅里少了${why}`);
    assert.ok(body.includes(`removeEventListener(${evt}`), `退订里少了${why} —— 组件卸载后还挂着监听`);
  }
});

test('B① 三个消费方都走单源,不许再直接碰浏览器全屏 API', () => {
  // 各判一次的形态:伪全屏进去了,而退出按钮不画、充值弹窗被盖住,玩家卡在里面出不来。
  assert.match(stripComments(read(WALLET)), /enterGameFullscreen\(/, '按钮没走单源进全屏');
  assert.match(stripComments(read(WALLET)), /isGameFullscreen\(/, '按钮没走单源判断「此刻是不是全屏」');
  assert.match(stripComments(read(FRAME)), /isGameFullscreen\('game-stage'\)/, '画面没走单源判断全屏态');
  assert.match(stripComments(read(FRAME)), /onGameFullscreenChange\(/, '画面没订阅单源的状态变化');
  // 「余额不足 → 先退全屏再弹充值」也必须走单源:只收原生的话,伪全屏下弹窗被盖住(2026-09-05 的原判据)
  const wallet = stripComments(read(WALLET));
  const at = wallet.indexOf("openWallet('deposit')");
  assert.ok(at > 0, '余额不足弹充值那一段没了');
  assert.match(wallet.slice(Math.max(0, at - 400), at), /exitGameFullscreen\(/,
    '余额不足那一处没走单源退全屏 —— 伪全屏下退不掉,玩家卡在一个看不见充值弹窗的全屏里');

  // 全仓扫一遍:除了单源自己,不许再有人直接调浏览器的全屏 API
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/);
  assert.ok(files.length > 300, `只扫到 ${files.length} 个文件 —— 扫描面塌了`);
  const offenders = files.filter((f) => f !== FS).filter((f) =>
    /\b(requestFullscreen|exitFullscreen|fullscreenElement)\b/.test(stripComments(read(f))));
  assert.deepEqual(offenders, [], `这些文件绕过单源直接碰全屏 API(iOS 上会静默失效):${offenders.join(' · ')}`);
});

test('C① 伪全屏的层级:压过顶栏与底部 Tab,但低于弹窗', () => {
  const css = read(CSS);
  const at = css.indexOf('.nfgg-pseudo-fs:not(html)');
  assert.ok(at > 0, '伪全屏的样式没了 —— 那一档等于只加了个不起作用的类名');
  const z = Number(/z-index:\s*(\d+)/.exec(css.slice(at, css.indexOf('}', at)))?.[1]);
  // 行为断言而不是钉那个数字:顶栏 / 底部 Tab 是 z-40,弹窗是 z-[100],
  // 哪天那两个数变了,这条会红在「关系不成立」上,而不是红在「数字不等于 60」上。
  // ⚠️ 这条原来只钉「z 要大于 40」,**而它是错的**:`#game-stage` 住在外壳那个
  // `relative z-10` 的容器里 —— 那是一个层叠上下文,里面写多大的 z 都出不去它。
  // 2026-09-23 实机:伪全屏进去了、z 是 60,顶栏照样压在画面上,**而这条守卫绿着**。
  // 规则里早写过「能不能盖住别人看的是祖先里最近那个层叠上下文,不是它自己的 z」。
  // 现在钉的是**结果**:全屏期间外壳被收起来,逐样列出(合并成「至少藏了一样」的话,
  // 漏掉底部 Tab 就会在画面下缘压一条,而玩家以为是游戏画得不对)。
  assert.ok(z < 100, `伪全屏层级 ${z} 盖过了弹窗(z-[100])—— 余额不足时充值弹窗会被压在下面`);
  for (const [sel, why] of [
    ['.au-head', '品牌顶栏'], ['.au-tabbar', '底部 Tab'],
    ['.nfgg-supfab', '客服浮球'], ['.ai-support-bubble', '客服 widget 自带的球'],
  ] as const) {
    assert.match(css, new RegExp(`html\\.nfgg-pseudo-fs ${sel.replace('.', '\\.')}[,\\s]`),
      `伪全屏期间没把${why}收起来 —— 它会压在游戏画面上`);
  }
  assert.match(css, /html\.nfgg-pseudo-fs \{ overflow: hidden; \}/, '伪全屏期间没锁背景滚动');
  assert.match(css.slice(at, css.indexOf('}', at)), /height:\s*100dvh/,
    '伪全屏用了 vh 而不是 dvh —— 移动端地址栏收起时画面会比可视区高一截');
});
