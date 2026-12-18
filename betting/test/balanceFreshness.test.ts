import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 「同一屏上两个余额说法不一致」的守卫(2026-09-01,用户实拍)。
//
// 形态:签到成功后**顶栏 $340、页面上 $140**。
// 成因是两处余额来源根本不同 —— 顶栏胶囊是客户端组件,监听 `wallet:changed` 后重拉;
// 而「账户总览」的可用余额、左侧会员卡的可用余额都是**服务端渲染**的,
// 出页面那一刻就定死了。而左侧会员卡长在 `(member)` 布局里 ——
// 所以**任何会员页**上做完一个资金动作,那个数都是旧的。

test('余额真的变了时,必须让这一页服务端算出来的数也重算', () => {
  // **先去注释再断言**(纪律 ②ʸ)。写这条时第一版没去,证伪当场穿帮:
  // 把 `router.refresh()` 注释掉之后守卫**照样绿** —— 因为正则在注释里也匹配得到。
  // 而这个函数体里正有一大段注释在解释 `router.refresh()` 为什么在这儿。
  const raw = readFileSync('src/components/aurora/BalanceCapsule.tsx', 'utf8');
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const body = regionFrom(src, 'const refresh = useCallback', '}, [router]);', '胶囊的刷新函数');
  assert.match(body, /router\.refresh\(\)/,
    '拿到新余额后没有触发整页重渲 —— 服务端直出的余额会停在旧值,同屏两个说法');
  // **只在真的变了时才重渲**:否则充值页那个 5 秒轮询会每轮重渲一次。
  assert.match(body, /next === lastRef\.current\) return/,
    '没有「没变就不做」这道闸 —— 轮询会把整页重渲变成每 5 秒一次');
  // 反向:重渲必须**在那道闸之后**,否则闸形同虚设。
  assert.ok(body.indexOf('return;') < body.indexOf('router.refresh()'),
    '整页重渲排在「没变就返回」之前 —— 那道闸拦不住它');
  assert.ok(body.indexOf('lastRef.current = next') < body.indexOf('router.refresh()'),
    '比对基准要在触发重渲之前更新,否则同一次变化会重复触发');
});

test('胶囊在根布局里 —— 这个修法要成立,它必须每页都在', () => {
  // 修在胶囊里而不是在每个资金入口各加一次,前提就是它无处不在。
  // 它哪天被挪进某个子布局,这条修复就会在别的页面上悄悄失效。
  const root = readFileSync('src/app/layout.tsx', 'utf8');
  assert.match(root, /<TopBar \/>/, 'TopBar 不在根布局了 —— 余额胶囊不再每页都有');
  const top = readFileSync('src/components/aurora/TopBar.tsx', 'utf8');
  assert.match(top, /<BalanceCapsule/, '余额胶囊不在 TopBar 里了');
});

// ── 左侧会员卡的余额确实是服务端直出的(这条修复要防的就是它)──────────────
test('会员布局的余额是服务端算的 —— 所以它只能靠整页重渲更新', () => {
  const layout = readFileSync('src/app/(member)/layout.tsx', 'utf8');
  assert.doesNotMatch(layout, /^'use client'/m, '会员布局变成客户端组件了?那这条守卫的前提变了');
  assert.match(layout, /getUserBalances/, '布局不再取余额了?会员卡的数据来源变了');
});
