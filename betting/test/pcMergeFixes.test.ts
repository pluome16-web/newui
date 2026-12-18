import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * 电脑端七路合并后实机比稿撞到的缺陷(2026-09-23,PRD docs/prd/2026-09-23-pc-nfgg-desktop.md)。
 * 每一条都是 typecheck 与单测看不见、打开浏览器才看得见的形态,所以逐条钉住。
 */
const read = (p: string) => readFileSync(p, 'utf8');
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');

test('① 线稿图标兜底尺寸:没写尺寸的 svg 在电脑端结构里默认 1em(优先级 0,不盖任何显式规则)', () => {
  // 两处实撞:账户总览提示条的灯泡 840px 宽、安全中心设备列表的手机图标撑满整行 ——
  // icons.tsx 的线稿图标不带 width/height,电脑端哪条规则漏写就按 svg 默认尺寸撑开。
  const css = noComments(read('src/styles/pc/base.css'));
  assert.match(css, /:where\(\[class\^="pc-"\], \[class\*=" pc-"\]\) :where\(svg:not\(\[width\]\)\) \{ width: 1em; height: 1em; \}/);
});

test('② 下注沉浸页:控制台与客服钮挪到左侧(原型 body.immersive,右侧留给游戏侧板)', () => {
  const css = noComments(read('src/styles/pc/shell.css'));
  assert.match(css, /\.pc-dock\.pc-immersive \{[^}]*left: 22px/);
  assert.match(css, /\.pc-sup-fab\.pc-immersive \{[^}]*left: 22px/);
  for (const f of ['src/components/aurora/pc/PcDock.tsx', 'src/components/aurora/pc/PcSupFab.tsx']) {
    const src = read(f);
    assert.match(src, /isBettingPath\(/, `${f} 没按下注页判定`);
    assert.match(src, /betting \? ' pc-immersive' : ''/, `${f} 没挂 pc-immersive`);
  }
});

test('③ 电脑端给某类元素设 display 时,不许把同名的「手机专用」(lg:hidden)那份点亮', () => {
  // 两处实撞:游戏头的手机副标题行在电脑端重复出现一遍;交易记录页头上多出一块手机钱包头。
  // 规则的优先级高于 Tailwind 的 lg:hidden,所以要么收窄到非手机那份,要么用 :not(.lg\:hidden) 排除。
  const game = noComments(read('src/styles/pc/game.css'));
  assert.match(game, /\.pc-ghead \.pc-gt > div:first-child \{ display: flex;/);
  assert.doesNotMatch(game, /\.pc-ghead \.pc-gt > div \{/);
  const wallet = noComments(read('src/styles/pc/wallet.css'));
  assert.match(wallet, /\.au-shell \.nfgg-wallet-shell:not\(\.lg\\:hidden\) \{ display: grid;/);
  assert.doesNotMatch(wallet, /\.au-shell \.nfgg-wallet-shell \{ display: grid;/);
});

test('④ 自研游戏舞台:最近结果在左上让开 72px,底部那条手机形态在电脑端不重复', () => {
  const css = noComments(read('src/styles/pc/game.css'));
  assert.match(css, /\.pc-own-stage \.pc-ghist\.pc-ghist \{ left: 72px;/);
  assert.match(css, /\.pc-own-stage \.pc-ghist-m \{ display: none; \}/);
  assert.match(css, /\.pc-own-stage \.pc-fair \{ position: absolute; right: 14px;/);
  const src = read('src/app/games/[game]/GamePlay.tsx');
  assert.match(src, /flex gap-1\.5 pc-ghist" aria-label="最近结果"/);
  assert.match(src, /nfgg-inhouse-recent no-scrollbar flex gap-1\.5 pc-ghist-m"/);
});

test('⑤ 电脑端内容列照原型 1120(覆盖 09-20 的 1200,只在 ≥1024)', () => {
  const css = noComments(read('src/styles/pc/base.css'));
  assert.match(css, /--au-col-max: calc\(min\(var\(--wrap\), 92vw\) \+ 2 \* var\(--au-col-pad\)\);/);
  assert.match(css, /--wrap: 1120px;/);
});

test('⑥ 电脑端充值:目录还没取回来时不许先说「暂未开放」(否则每次打开先闪红字)', () => {
  // 2026-09-23 复查实撞:networks 初值是空数组,加载完之前走的是「暂未开放」那一支;电脑端那句又是红色警示。
  const src = read('src/components/wallet/DepositForm.tsx');
  assert.match(src, /data-tone="bad" data-loading=\{!catalogLoaded\}[^>]*>\s*该品牌暂未开放加密货币充值/, '「暂未开放」那条没挂加载态');
  const css = noComments(read('src/styles/pc/wallet.css'));
  assert.match(css, /\.nfgg-wallet-form \.pc-wf-note\[data-loading="true"\] \{ visibility: hidden; \}/, '电脑端加载中仍会显示「暂未开放」');
});
