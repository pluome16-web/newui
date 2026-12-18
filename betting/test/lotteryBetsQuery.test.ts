import test from 'node:test';
import assert from 'node:assert/strict';
import { planLotteryBetsQuery } from '../src/lib/lotteryBetsQuery';

// 「我的投注」服务端分页(2026-09-15,盘点 A1-08)。这里只测**查询计划**这个纯函数 ——
// 冲正(REVERSED)与普通作废(VOIDED)在注单行上是同一个值,必须靠期次状态才分得出来,
// 这几条断言钉住的正是这个拆分逻辑,别在改动时把它合并回一步。

test('三个筛选都不给 → 不查 draws,不加任何 where 片段', () => {
  const p = planLotteryBetsQuery({});
  assert.equal(p.drawLookup.needed, false);
  assert.equal(p.betStatus, null);
  assert.equal(p.betPlay, null);
});

test('只筛玩法(play)→ 不需要查 draws,玩法直接进 betPlay', () => {
  const p = planLotteryBetsQuery({ play: 'tema' });
  assert.equal(p.drawLookup.needed, false);
  assert.equal(p.betPlay, 'tema');
  assert.equal(p.betStatus, null);
});

test('只筛期数(issue)→ 需要查 draws,where 只带 issue', () => {
  const p = planLotteryBetsQuery({ issue: '2026-076' });
  assert.equal(p.drawLookup.needed, true);
  assert.deepEqual(p.drawLookup.where, { issue: '2026-076' });
  assert.equal(p.betStatus, null);
});

test('筛一个普通状态(PENDING/WON/LOST/DRAWN/CANCELED)→ 不查 draws,直接进 betStatus', () => {
  for (const s of ['PENDING', 'WON', 'LOST', 'DRAWN', 'CANCELED'] as const) {
    const p = planLotteryBetsQuery({ status: s });
    assert.equal(p.drawLookup.needed, false, `${s} 不该触发 draws 查询`);
    assert.equal(p.betStatus, s);
  }
});

test('筛 VOIDED(普通作废)→ 需要查 draws,要求期次「不是」REVERSED,betStatus 固定 VOIDED', () => {
  const p = planLotteryBetsQuery({ status: 'VOIDED' });
  assert.equal(p.drawLookup.needed, true);
  assert.deepEqual(p.drawLookup.where, { status: { not: 'REVERSED' } });
  assert.equal(p.betStatus, 'VOIDED');
});

test('筛 REVERSED(整期冲正)→ 需要查 draws,要求期次「是」REVERSED,betStatus 同样是 VOIDED', () => {
  // 注单行的状态本来就没有 REVERSED 这个值(它是 VOIDED + 期次 REVERSED 的组合视图键),
  // 所以两档在 betStatus 上必须相同 —— 真正的区分全部落在 drawLookup.where 上。
  const p = planLotteryBetsQuery({ status: 'REVERSED' });
  assert.equal(p.drawLookup.needed, true);
  assert.deepEqual(p.drawLookup.where, { status: 'REVERSED' });
  assert.equal(p.betStatus, 'VOIDED');
});

test('期数 + REVERSED 同时筛 → 两个条件都要进 drawWhere(合取,不是后者覆盖前者)', () => {
  const p = planLotteryBetsQuery({ issue: '2026-076', status: 'REVERSED' });
  assert.deepEqual(p.drawLookup.where, { issue: '2026-076', status: 'REVERSED' });
});

test('认不出来的状态值 → 当「不筛」处理,不是筛出空结果', () => {
  // 静默筛空的表现是玩家分不出「没有这种记录」和「参数坏了」——与 admin 的
  // UserStatusFilter 同一条口径(parseFundsPage 那一节的姊妹判据)。
  const p = planLotteryBetsQuery({ status: 'not-a-real-status' });
  assert.equal(p.betStatus, null);
  assert.equal(p.drawLookup.needed, false);
});

test('空白字符串(前端未选中时常见的 "")→ 各自当作没给', () => {
  const p = planLotteryBetsQuery({ issue: '  ', play: '', status: undefined });
  assert.equal(p.drawLookup.needed, false);
  assert.equal(p.betPlay, null);
  assert.equal(p.betStatus, null);
});
