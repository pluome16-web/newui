import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { nextFrameState } from '../src/components/games/gameFrameSpec';

// ── 「玩着玩着页面自己刷新」(2026-09-04 用户实拍,cryptogame)────────────────────
//
// 链条:三方启动页是服务端组件 → 每渲染一次就 `mintLaunchToken` + 调供应商 launch,
// 拿到一个**每次都不同**的 gameURL → 顶栏余额胶囊在这一页轮询、余额一变就 `router.refresh()`
// → 整页重渲 → iframe 的 src 变了 → 玩家正在玩的那一局被换成新的一局。
// 而玩家在三方游戏里**每一注都在改余额**,所以「没变就不重渲」那道闸在这一页拦不住。
//
// 两道修都要钉:① 地址冻结(结构性,挡住将来任何新的重渲源);② 这一页不再触发整页重渲。

test('同一款游戏:地址一次拿定,后面的重渲一律不换 —— 行为断言,不是 grep', () => {
  const first = { code: 'cg:pachinko', src: 'https://p.example/game?session=A' };
  // 重渲拿到的是一个**全新的一次性地址**(真实形态:每次 launch 都换 session)
  const kept = nextFrameState(first, { code: 'cg:pachinko', src: 'https://p.example/game?session=B' });
  assert.equal(kept.src, first.src, '同一款游戏换了地址 —— 玩家正在玩的那一局会被重启');
  assert.equal(kept, first, '返回了新对象 —— React 的 setState 不会短路,每次重渲多一轮无谓渲染');

  // 换游戏必须换:冻过头的形态是玩家点进另一款游戏、画面还是上一款
  const moved = nextFrameState(first, { code: 'cg:sanguo', src: 'https://p.example/game?session=C' });
  assert.equal(moved.src, 'https://p.example/game?session=C', '换了游戏还在用上一款的地址');
  assert.equal(moved.code, 'cg:sanguo');
});

test('接线:启动页把画面交给 GameFrame,GameFrame 真的用了那条判定', () => {
  // 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
  const page = readFileSync('src/app/games/launch/[code]/page.tsx', 'utf8');
  assert.match(page, /<GameFrame\b/, '启动页没有渲染 GameFrame —— 判定写了没人用');
  assert.match(page, /<GameFrame[^>]*\bcode=\{code\}/, 'GameFrame 没拿到 code —— 换游戏时画面不会跟着换');

  const frame = readFileSync('src/components/games/GameFrame.tsx', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(frame, /nextFrameState\(/, 'GameFrame 没走那条判定 —— 冻结逻辑各写一份必然漂');
  assert.match(frame, /src=\{next\.src\}/, 'iframe 用的不是判定算出来的地址 —— 冻结形同虚设');
  assert.doesNotMatch(frame, /src=\{src\}/, 'iframe 直接用了 prop —— 每次重渲都会换局');
});

test('三方游戏页不许触发整页重渲 —— 重渲 = 向供应商重开一局', () => {
  // 先去注释再断言(纪律 ②ʸ):这个函数体里正有一大段注释在解释这件事。
  const raw = readFileSync('src/components/aurora/BalanceCapsule.tsx', 'utf8');
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const body = regionFrom(src, 'const refresh = useCallback', '}, [router]);', '胶囊的刷新函数');
  assert.match(body, /if \(inGameRef\.current\) return;/,
    '三方游戏页没有被排除 —— 玩家每下一注,正在玩的那一局就被重启一次');
  assert.ok(body.indexOf('if (inGameRef.current) return;') < body.indexOf('router.refresh()'),
    '排除写在重渲之后 —— 那道闸拦不住它');
  // 排除只挡整页重渲,**不许连余额显示一起挡掉**:那一页顶栏虽然隐藏,
  // 玩家回到大厅时看到的仍是这个胶囊的数字。
  assert.ok(body.indexOf('setBalance(next)') < body.indexOf('if (inGameRef.current) return;'),
    '把余额更新也挡在闸后了 —— 玩家从游戏页退回大厅会看到旧余额');
  // 判定必须来自单源,不许在这里另判一次路径。
  assert.match(src, /inGameRef\.current = inProviderGame/, '游戏页判定没接 needsBalancePoll 单源');
});
