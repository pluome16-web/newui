import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * 六合彩投注页**电脑端**(≥1024px)的结构守卫(PRD docs/prd/2026-09-23-pc-nfgg-desktop.md §3.2-11)。
 * 电脑端照 NFGG PC 原型换了整个版面,但 PO 定「逻辑一律不改」、且「电脑端改动不许影响手机」。
 * 最容易悄悄退化的四件:两套版面同屏 · 快捷金额两端互串 · 桌面另起一条投注链路 · 余额不足跳页丢注单。
 */
const read = (f: string) => readFileSync(f, 'utf8');
const stripComments = (s: string) => s
  .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
  .replace(/\/\*[\s\S]*?\*\//g, '');

const PLAY = stripComments(read('src/app/lottery/[code]/LotteryPlay.tsx'));
const DESK = stripComments(read('src/app/lottery/[code]/LotteryDesktop.tsx'));

test('① 电脑端版面只在 ≥1024px 渲染,手机那棵树在 ≥1024px 隐藏(三种状态各钉一条)', () => {
  // 可投注
  assert.match(PLAY, /<div className="hidden lg:block">\s*<LotteryDesktop\b/, '电脑端投注版面没有限定成「只在桌面」');
  assert.match(PLAY, /return \(<>\s*<div className="w-full lg:hidden nfgg-lo-page">/, '手机投注版面没有在桌面隐藏');
  // 加载中
  assert.match(PLAY, /<div className="p-6 lg:hidden">[\s\S]{0,200}<div className="hidden lg:block"><LotteryDesktopLoading \/><\/div>/, '加载中:两端没有各自一份');
  // 未开放
  assert.match(PLAY, /<div className="hidden lg:block"><LotteryDesktopUnopened \/><\/div>/, '未开放:电脑端没有那张卡');
});

test('② 注单栏在电脑端版面里(右栏 sticky),手机那颗 fixed 的坞不动', () => {
  assert.match(DESK, /<aside className="pc-ldock" aria-label="注单">/, '电脑端右侧注单栏没了');
  const css = read('src/styles/pc/lottery.css');
  assert.match(css, /\.pc-ldock \{ position: sticky;/, '注单栏不再常驻(sticky)');
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\) 336px;/, '右栏不是原型的 336px');
  // 勘误(2026-09-23,PO 要求手机六合彩照 NFGG H5 设计稿改版):原来钉「手机坞原样不动」(电脑端那轮防误伤)。
  // 手机坞按设计稿改成浮动玻璃面板;这里仍钉它**还挂着让开底部导航的那个类**,且定位只写在手机样式块里。
  assert.match(PLAY, /className="nfgg-lottery-dock nfgg-lo-dock"/, '手机注单坞没挂让开底部导航的类');
});

test('③ 快捷金额:电脑端 10/50/100/500,手机仍是原来那排(两端各钉一条)', () => {
  assert.match(DESK, /export const PC_QUICK_AMOUNTS = \[10, 50, 100, 500\] as const;/, '电脑端快捷金额不是 PO 定的 10/50/100/500');
  assert.match(DESK, /PC_QUICK_AMOUNTS\.map\(/, '电脑端快捷金额没有渲染出来');
  // 勘误(2026-09-23):手机快捷金额按 NFGG H5 设计稿 `dockHtml` 改成 10/50/100(原 10/20/30/50/100)。两端仍各钉一条。
  assert.match(PLAY, /\{\[10, 50, 100\]\.map\(\(q\) => \(\s*<button key=\{q\} type="button" className="q"/, '手机那排快捷金额不是设计稿的 10/50/100');
  assert.doesNotMatch(PLAY, /\[10, 50, 100, 500\]/, '电脑端的快捷金额串到手机那棵树里了');
});

test('④ 电脑端走同一条投注 / 撤单链路,不另起一份', () => {
  // 下注只有一处 fetch,在 LotteryPlay 的 submit 里;桌面按钮就是那颗 submitBtn
  assert.equal((PLAY.match(/fetch\('\/api\/lottery\/bet'/g) ?? []).length, 1, '投注请求不是恰好一处');
  assert.doesNotMatch(DESK, /fetch\(/, '电脑端版面自己发了请求 —— 投注 / 撤单必须走 LotteryPlay 那一套');
  assert.match(PLAY, /: <button type="button" className="pc-go" disabled=\{betUnits === 0 \|\| submitting\} onClick=\{submit\}>/, '电脑端「立即投注」没接同一个 submit');
  assert.match(PLAY, /submitBtn=\{submitBtn\}/, '电脑端注单栏没用 LotteryPlay 给的按钮');
  // 注单栏逐单改额 / 移除读写的是同一个 picks(setPick)
  assert.match(PLAY, /onToggle=\{toggleItem\} onAmount=\{setPick\}/, '电脑端选号 / 改额没接同一组状态');
  // 撤单:确认后仍走 handleCancel
  assert.match(PLAY, /setConfirm\(\{ bet: b, run: \(\) => handleCancel\(b\.id\) \}\)/, '电脑端撤单没走同一个 handleCancel');
});

test('⑤ 电脑端余额不足 / 充值走游戏内弹窗,不跳页(丢注单)', () => {
  assert.match(PLAY, /insufficient \? <button type="button" className="pc-go pc-insuf" onClick=\{\(\) => openWallet\('deposit'\)\}>余额不足 · 去充值<\/button>/, '电脑端余额不足没有变成「去充值」');
  assert.match(PLAY, /onDeposit=\{\(\) => openWallet\('deposit'\)\}/, '电脑端余额行的「充值」没走弹窗');
  assert.doesNotMatch(DESK, /\/wallet\/deposit/, '电脑端版面出现了跳充值页的链接');
});

test('⑥ 号码盘选中态 = 留白环 + 主色环 + 勾章,赔率恒金色', () => {
  const css = read('src/styles/pc/lottery.css');
  // 勘误(2026-09-23,PO 定电脑端严格照原型那一轮):原来钉 `.pc-it.pc-on`。选中类改名 `.pc-lon` 并挂在 `.pc-lotto` 下 ——
  // `.pc-on` 在外壳 shell.css 里是裸类,同名会被 pcIsolation 判撞名。判据(留白环 + 主色环 + 勾章)一字未改。
  assert.match(css, /\.pc-lotto \.pc-it\.pc-lon \{[^}]*box-shadow: 0 0 0 2px var\(--bg0\), 0 0 0 4px var\(--p1\);/, '选中环没了');
  assert.match(css, /\.pc-lotto \.pc-it\.pc-lon::after \{ content: "✓";/, '勾章没了');
  assert.match(css, /\.pc-it \.pc-odd \{[^}]*color: #F2B130;/, '赔率不是金色');
});
