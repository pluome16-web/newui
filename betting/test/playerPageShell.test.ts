import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// 玩家端「每页外壳」的守卫(2026-07-26 阶段 5 全站走查产出)。
//
// 这三条都属于**看起来正常、其实坏了**:
//  ① 页面没有 h1 —— 读屏软件播报不出「这是哪一页」,搜索引擎也判断不出主题。肉眼完全看不出。
//  ② 玻璃(backdrop-filter)用在了卡片自己的封面上 —— 观感增益极小,代价是每张卡多一块
//     独立的背景快照区域;卡一多就是几十块,而设计系统自己写的预算是「每屏 ≤3」。
//  ③ 一行塞太多元素又不许换行 —— 窄屏上把整个文档撑宽,页面可以左右拖动。

function sh(cmd: string): string {
  return execSync(cmd, { encoding: 'utf8', shell: '/bin/bash' }).trim();
}
function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

test('每个玩家页都有 h1(首页与六合彩曾经没有)', () => {
  // 首页的视觉主角是横幅、没有可见大标题 —— 所以用 sr-only 的 h1,不改观感。
  // 2026-09-20 起首页接了真实数据(此前是静态稿、这条守卫因此退役过):h1 写在页面骨架里、**不长在任何一个数据块的分支里**,
  // 所以楼层为空 / 某一块取数失败 / 未登录 三种状态下页名都在(只写在成功分支里的话,空态整页没有主标题)。
  assert.match(codeOf('src/app/page.tsx'), /<h1 className="sr-only"/,
    '首页没有 h1:读屏软件播报不出这是哪一页');

  // 六合彩三种状态(加载中 / 未开放 / 可投注)各要有一个 —— 只写在「可投注」分支里,
  // 租户没开六合彩时整页就没有 h1(实测过)。
  const lottery = codeOf('src/app/lottery/[code]/LotteryPlay.tsx');
  const h1s = (lottery.match(/<h1[\s>]/g) ?? []).length;
  assert.ok(h1s >= 3, `六合彩页只有 ${h1s} 个 h1,三种状态应各有一个`);
  assert.ok(!/<h2[^>]*>六合彩暂未开放/.test(lottery),
    '「暂未开放」又退回成 h2 —— 那个状态下它就是页面主标题');
});

test('游戏卡的标签/角标不许用 backdrop-filter', () => {
  // 玻璃的语义是「透过它看到背后的世界」。这两个压在卡片**自己的封面**上,
  // 模糊的只是自家那张图;而每一块 backdrop-filter 都是一次独立的背景快照。
  // 实测:去掉后首页 blur 层 50→15、游戏厅首屏 21→4。
  const css = readFileSync('src/app/globals.css', 'utf8');
  for (const cls of ['.au-tlab', '.au-tbadge']) {
    const block = css.match(new RegExp(`\\${cls}\\s*\\{[^}]*\\}`));
    assert.ok(block, `${cls} 基元不见了`);
    assert.ok(!/backdrop-filter/.test(block![0]),
      `${cls} 又用上了 backdrop-filter —— 一屏几十块背景快照,而预算是「每屏 ≤3」`);
  }
});

test('多元素一行必须允许换行,否则窄屏会把文档撑宽', () => {
  // VIP 礼金记录实测:6 个元素挤一行,390px 下文档被撑到 410px,整页可以左右拖。
  const vip = codeOf('src/app/(promo)/vip/VipCenter.tsx');
  assert.match(vip, /rewardRecords\.map[\s\S]{0,400}flex-wrap/,
    'VIP 礼金记录行又变成不换行 —— 窄屏上会把整个页面撑宽');
});

test('sr-only 是 Tailwind 内置类,别自己造一个同名的', () => {
  // 自己写一个 .sr-only 会和 Tailwind 的打架,谁赢取决于顺序 —— 输了就是标题真的被看见。
  const css = readFileSync('src/app/globals.css', 'utf8');
  assert.ok(!/\.sr-only\s*\{/.test(css), 'globals.css 里自定义了 .sr-only,会与 Tailwind 内置的冲突');
  const uses = sh(`grep -rl "sr-only" src/ 2>/dev/null || true`);
  assert.ok(uses.includes('src/app/page.tsx'), 'sr-only 的使用点消失了');
});
