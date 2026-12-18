import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 游戏方可用性感知(r12-A1/A2)的守卫。
// 拨测状态机是纯函数可直接测;「接线」维度(纯函数写对但没人调 = 故障形态与没做一模一样,
// 项目栽过一次)用源码守卫钉调度注册与消费方。

const strip = (f: string) =>
  readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('///')).join('\n');

const S0 = {
  fails: 0, downSince: null as string | null, lastOkAt: null as string | null, lastError: null as string | null,
  // 2026-09-05 task-19:失败要表态「该找谁」(4xx = 我方打错了 / 5xx = 对方挂了)。
  lastErrorKind: null as 'ourRequest' | 'theirSide' | 'unknown' | null,
};

test('拨测状态机:连续 3 次失败才判不可用,单次抖动不拉警报', async () => {
  const { evalHealthTransition, DOWN_THRESHOLD } = await import('../src/lib/cryptogameHealth');
  const now = new Date('2026-07-30T12:00:00Z');

  let s = S0;
  // 第 1、2 次失败:计数,但不告警 —— 单次网络抖动不该把运营吓一跳
  let t = evalHealthTransition(s, false, now, 'timeout');
  assert.equal(t.wentDown, false, '第 1 次失败不许告警');
  t = evalHealthTransition(t.next, false, now, 'timeout');
  assert.equal(t.wentDown, false, '第 2 次失败不许告警');
  // 第 3 次:恰好跨过阈值,告警一次
  t = evalHealthTransition(t.next, false, now, 'timeout');
  assert.equal(t.wentDown, true, `第 ${DOWN_THRESHOLD} 次失败必须告警`);
  assert.ok(t.next.downSince, '要记下不可用起点');
  // 第 4 次:仍失败,但不重复告警 —— 否则每分钟刷一条,真告警会被淹没
  t = evalHealthTransition(t.next, false, now, 'timeout');
  assert.equal(t.wentDown, false, '持续失败不许重复告警');

  // 恢复:一次成功即解除并报告恢复
  t = evalHealthTransition(t.next, true, now);
  assert.equal(t.recovered, true, '恢复要有信号');
  assert.equal(t.next.fails, 0, '成功清零计数');
  assert.equal(t.next.downSince, null, '恢复后不可用起点清空');
});

test('拨测状态机:失败-成功交替永远到不了阈值(判据是「连续」)', async () => {
  const { evalHealthTransition } = await import('../src/lib/cryptogameHealth');
  const now = new Date();
  let s = S0;
  for (let i = 0; i < 10; i++) {
    let t = evalHealthTransition(s, false, now, 'x');
    assert.equal(t.wentDown, false, '交替失败不许告警 —— 那是抖动不是宕机');
    s = evalHealthTransition(t.next, true, now).next;
  }
  // 从未 down 过,成功也不该报"恢复"
  assert.equal(evalHealthTransition(s, true, now).recovered, false, '没宕过就没有恢复');
});

test('接线:两个任务都真的挂在调度器上(纯函数写对但没人调 = 没做)', () => {
  const s = strip('src/lib/scheduler.ts');
  // 2026-09-04(task-08)起 run 取 `.next`:谓词读的是摊平的 HealthState,整个 transition 喂进去黄灯永远不亮
  assert.match(s, /key: 'cryptogame-status-probe'[\s\S]{0,600}?run: async \(\) => \(await probeProviderStatus\(\)\)\?\.next \?\? null/,
    '拨测任务没挂上 —— 对方停机我方仍然全然不知,r12-A1 白做');
  // 2026-08-18 勘误:原正则钉死了 `run: () => syncUpstreamGames()` 的字面形态 ——
  // 该任务加入「种子对齐先行」(syncCryptoGameCatalog,加密指数迁类)后在正确代码上误报。
  // 不变量收紧为两条:① syncUpstreamGames 真的在该任务的 run 里被调;② 种子对齐在它之前。
  assert.match(s, /key: 'cryptogame-game-sync'[\s\S]{0,400}?run:[\s\S]{0,200}?syncCryptoGameCatalog\(\)[\s\S]{0,120}?syncUpstreamGames\(\)/,
    '轮询兜底没挂上(或种子对齐没有先行)—— 对方进程重启窗口内的下架我方永远看不见;种子不先行则加密指数迁类永不发生');
});

test('接线:玩家侧「可见」与「可玩」是两道闸,少任何一道都会「看得见也真能开局」', () => {
  // ── 2026-08-28 这条规则改过一次,别按原话读 ────────────────────────────────
  // 原文钉的是「玩家可见 = 我方开 && 对方开」,即维护中的游戏**整卡从大厅消失**。
  // 用户 2026-08-28 拍板改成:维护中 / 疑似退市**留在大厅但用遮罩挡住、点不进去**,
  // 只把「已退市」与「平台停用」摘掉。于是「可见」这一半的规则变了,
  // 而**「不可玩」这一半反而更要紧了** —— 卡片就在货架上,拦不住就是真能开局。
  const pub = strip('src/lib/providerGames.ts');
  // ── 2026-08-29 又改一次(用户拍板):「停用·上游维护」也留在货架上(遮罩卡)────
  // 于是「可见」的口径再变:摘掉的只剩「已退市」与「停用·非维护原因」。
  // 「不可玩」那一半仍然一寸不让 —— disabled 不分原因都过不了 playableByPlayer。
  assert.match(pub, /where: opts\?\.includeHidden \? \{\} : \{\s*\n\s*delistedAt: null,\s*\n\s*OR: \[\{ enabled: true \}, \{ disabledReason: MASKED_DISABLE_REASON \}\],\s*\n\s*\}/,
    '玩家目录的口径变了 —— 要么已退市/停用回到货架,要么「停用·上游维护」的遮罩卡消失');
  // 可玩性收在 `isGameAvailable` 一处(9 个调用点共用:自研详情页 / 自研下注 / 三方启动页 / 三家钱包各自的认证与下注;
  // 勘误 2026-09-04:原写「六个」,接 EliteHubz 时多了 2 处没回改。真实计数由 test/providerGate.test.ts 钉)。
  const games = strip('src/lib/games.ts');
  assert.match(games, /if \(pg && !playableByPlayer\(pg\)\) return false;/,
    '可玩性那道闸没了 —— 遮罩卡会变成「看得见、也真能开局」');
  const launch = strip('src/integrations/launch.ts');
  assert.match(launch, /!game\.upstreamEnabled.*throw/,
    '启动闸没判对方状态 —— 缓存的目录入口仍能把玩家送进已下架的游戏');
});

test('同步口径:只写 upstreamEnabled,绝不写 enabled(那是运营的决定)', () => {
  const s = strip('src/lib/cryptogameHealth.ts');
  const updates = s.match(/providerGame\.update\([\s\S]{0,200}?\)/g) ?? [];
  assert.ok(updates.length >= 1, '同步函数里没有任何目录更新 —— 轮询变成了只读摆设');
  // **钉不变量,不钉「每个 update 长什么样」**(2026-07-31 修):原来要求**每一个**
  // update 都含 upstreamEnabled —— 而同步现在合法地有两种写入(翻上下架状态、跟随改名),
  // 改名那条不含 upstreamEnabled,一次正确的扩展把守卫打红了。
  // 真正承重的是下面两条:轮询确实会翻状态(不是只读摆设)+ 谁都不许写 `enabled`。
  assert.ok(updates.some((u) => /upstreamEnabled/.test(u)),
    '没有任何更新在写 upstreamEnabled —— 轮询变成了只读摆设');
  for (const u of updates) {
    // **钉「写 enabled 这个字段」,不是「出现过 enabled 这几个字母」**(2026-07-31 修):
    // 原正则 `\benabled\b` 把**读取** `their.enabled`(取对方的开放状态当值)也算成命中 ——
    // 一次正确的重构(their 从 boolean 变成对象)把守卫打成误报。
    // 误报和写空一样要命:它让人去改没问题的代码。判据改成「data 对象里有 enabled 作为键」。
    assert.ok(!/data:\s*\{[^}]*(?<![A-Za-z])enabled\s*:/.test(u),
      '同步写了 enabled 字段 —— 对方上架会覆盖我方运营自己关掉的开关');
  }
  // 残缺响应不许翻状态:空清单直接返回;缺席的行只进 missingFromTheirs
  // `.` 默认不跨行 —— 返回值变长换行后这条就红了(2026-07-31 第三次踩同一类:
  // 判据钉住了代码「写成一行」这个形态,而不是「空清单直接返回」这个行为)。
  assert.match(s, /theirs\.size === 0[\s\S]{0,160}?return/,
    '空清单必须整体不信 —— 一次坏响应会把全部游戏判成下架');
  assert.match(s, /missingFromTheirs\.push/, '对方清单里没有的行必须只告警不翻状态');
});
