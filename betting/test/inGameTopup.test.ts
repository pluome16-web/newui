import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 「游戏内余额不足 → 充值」必须是**弹窗**,不许改成跳页(2026-07-27 用户拍板)。
//
// ## 为什么要钉住
//
// 全站的存取款入口在阶段 2 统一改成了独立页(`/wallet/deposit`),顶栏那个当时漏改、
// 2026-07-26 才补上。**方向是对的,但有一个例外**:玩家正在牌局里或已经勾好了六合彩注单,
// 跳走就等于把这局/这张注单丢掉,回来还得重来 —— 充完值往往就不玩了。
//
// 风险是**反向**的:下一个人做"入口统一"清理时,很容易把这三处也一并改成跳页链接,
// 而且改完页面完全正常、测试也不会红 —— 只有玩家在余额不足那一刻被弹出牌局才知道。
// 所以这里钉的是「这三处必须留在弹窗」,与全站方向相反,属于**必须写下来的例外**。

function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

const GAME = 'src/app/games/[game]/GamePlay.tsx';
const LOTTERY = 'src/app/lottery/[code]/LotteryPlay.tsx';
// 第三处(2026-09-05 task-02):三方游戏页的钱包区。它有**两个**弹窗调用点 —— 头部「充值」按钮,
// 以及「钱包拒了余额不足 → 退全屏 → 弹充值」那条信号路径;少任一都是退化,所以下限是 2。
const PROVIDER_WALLET = 'src/components/games/GameWallet.tsx';
// 第四处(2026-09-19,营销小游戏):两款游戏各自的顶栏「充值」。**各钉一条**(纪律 ②⁷)——
// 合成「小游戏目录里至少有一处」的话,删掉其中一款的按钮照样绿。
const WHEEL = 'src/components/minigames/luckywheel/LuckyWheel.tsx';
const CHOHAN = 'src/components/minigames/chohan/ChoHan.tsx';

test('游戏内余额不足走弹窗,不许跳页', () => {
  for (const [file, why, min] of [[GAME, '自研游戏页', 1], [LOTTERY, '六合彩投注页', 2], [PROVIDER_WALLET, '三方游戏页钱包区', 2], [WHEEL, '幸运转盘顶栏', 1], [CHOHAN, '猜单双顶栏', 1]] as const) {
    const code = codeOf(file);
    assert.ok(code.length > 500, `${file} 读不到或过短 —— 守卫会空转`);

    const modal = [...code.matchAll(/openWallet\('deposit'\)/g)].length;
    assert.ok(modal >= min,
      `${why}的「余额不足去充值」不再走弹窗(只找到 ${modal} 处,应有 ${min} 处)—— 跳页会把玩家弹出牌局/丢掉注单`);

    // 反面:不许出现跳去充值页的链接(那正是"统一入口"最可能改成的样子)
    assert.ok(!/href="\/wallet\/deposit"/.test(code),
      `${why}出现了跳转到充值页的链接 —— 这三处是全站统一改跳页时的**例外**,不能一起改`);
  }
});

test('弹窗本体仍被渲染,否则按钮点了没反应且零报错', () => {
  // `openWallet()` 只是派发一个 `wallet:open` 事件。接它的是 layout 里的 <WalletModals />。
  // 那个组件一旦从 layout 里被删掉,事件就没人接:**按钮点下去什么都不发生,控制台也不报错**。
  const layout = codeOf('src/app/layout.tsx');
  assert.match(layout, /<WalletModals\b/, '布局里没有渲染 WalletModals —— 余额不足的充值按钮会点了没反应');

  const modals = codeOf('src/components/WalletModals.tsx');
  assert.match(modals, /wallet:open/, 'WalletModals 不再监听 wallet:open,openWallet() 成了空调用');
});
