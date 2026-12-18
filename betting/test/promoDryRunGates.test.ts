import test from 'node:test';
import assert from 'node:assert/strict';
import { runDryRunGates, amountDistribution, type DryRunHit } from '../src/lib/promoDryRunGates';

// 试算的三道闸模拟(风控 / 每人限领 / 预算)。
//
// 这层存在的理由:升级前的预演在文件头明写自己是**上界** —— 不模拟这三道闸。
// 于是它回答的是「最多可能发多少」,而运营要问的是「大概会发多少」。
// 下面每条断言钉的都是「不模拟会虚报成什么样」。

const D = (i: number) => new Date(Date.UTC(2026, 7, 1, 0, i));
const hit = (userId: string, cents: bigint, i = 0): DryRunHit => ({ userId, amountCents: cents, occurredAt: D(i) });

const base = {
  riskBands: new Map<string, string | null>(),
  priorCounts: new Map<string, number>(),
  budgetCents: null as bigint | null,
  grantedCents: 0n,
  strict: true,
  // **必填,不给默认值**(与 `priorGrantCounts` 的 offsetMin 同一条处理):
  // 给了默认值就等于给了一条「忘了传也能跑」的路,而那条路按 UTC 切日界。
  offsetMin: 480,
};

test('三道闸都不拦时,发出去的就是全部命中', () => {
  const r = runDryRunGates({ ...base, hits: [hit('a', 100n), hit('b', 200n)] });
  assert.equal(r.granted, 2);
  assert.equal(r.grantedCents, 300n);
  assert.equal(r.users, 2);
  assert.equal(r.upperBoundCents, 300n, '上界应当等于全部命中之和');
});

test('风控硬闸:high 档的玩家一分不发,而且要单独记出来', () => {
  const r = runDryRunGates({
    ...base,
    riskBands: new Map([['bad', 'high']]),
    hits: [hit('bad', 500n), hit('ok', 100n)],
  });
  assert.equal(r.grantedCents, 100n, '被风控拦的那笔仍然发出去了');
  assert.equal(r.blocked.risk.count, 1);
  assert.equal(r.blocked.risk.cents, 500n);
  assert.equal(r.upperBoundCents, 600n);
  // 「不模拟这道闸会虚报多少」= 上界 - 实发
  assert.equal(r.upperBoundCents - r.grantedCents, 500n);
});

test('每人限领:同一个人在窗口内只算 max 次 —— 不累计的话会虚报', () => {
  const hits = [hit('a', 100n, 1), hit('a', 100n, 2), hit('a', 100n, 3)];
  const r = runDryRunGates({ ...base, perUserMax: 1, hits });
  assert.equal(r.granted, 1, '限领 1 次却发了多次 —— 回放里没有累计已发次数');
  assert.equal(r.blocked.perUser.count, 2);
  assert.equal(r.blocked.perUser.cents, 200n);

  // 不限次时同样三笔全发 —— 证明上面那条是限领在起作用,不是别的闸
  const unlimited = runDryRunGates({ ...base, hits });
  assert.equal(unlimited.granted, 3);
});

test('每人限领要算上窗口开始前的存量 —— 只看回放内会漏', () => {
  const r = runDryRunGates({
    ...base, perUserMax: 2,
    priorCounts: new Map([['a', 2]]),
    hits: [hit('a', 100n)],
  });
  assert.equal(r.granted, 0, '他之前已经领满 2 次了,这一笔不该发');
  assert.equal(r.blocked.perUser.count, 1);
});

test('预算严格档:用完立即停,后面的命中一条条撞在闸上', () => {
  const r = runDryRunGates({
    ...base, budgetCents: 250n, strict: true,
    hits: [hit('a', 100n, 1), hit('b', 100n, 2), hit('c', 100n, 3)],
  });
  assert.equal(r.granted, 2, '额度 250 只够发两笔 100');
  assert.equal(r.grantedCents, 200n);
  assert.equal(r.blocked.budget.count, 1);
  assert.equal(r.blocked.budget.cents, 100n);
  assert.equal(r.overBudgetCents, 0n, '严格档不该超支');
});

test('预算已用掉一部分时,可发的就更少 —— 快照要真的参与', () => {
  const r = runDryRunGates({
    ...base, budgetCents: 250n, grantedCents: 200n, strict: true,
    hits: [hit('a', 100n, 1), hit('b', 100n, 2)],
  });
  assert.equal(r.granted, 0, '只剩 50 额度,两笔 100 都发不出去');
  assert.equal(r.blocked.budget.count, 2);
});

test('预算宽松档:超了照发,但超出多少要单独报出来', () => {
  const r = runDryRunGates({
    ...base, budgetCents: 150n, strict: false,
    hits: [hit('a', 100n, 1), hit('b', 100n, 2)],
  });
  assert.equal(r.granted, 2, '宽松档不该停发');
  assert.equal(r.grantedCents, 200n);
  assert.equal(r.blocked.budget.count, 0, '宽松档不算「拦截」');
  assert.equal(r.overBudgetCents, 50n, '超出 50 没有报出来 —— 运营会不知道自己超支了');
});

test('三道闸的判定顺序:风控 → 限领 → 预算,顺序错了三个拦截数就都不对', () => {
  // 同一个人两笔:第一笔被风控拦掉。若顺序错成「先算限领」,
  // 这笔会占掉他的唯一一次名额,第二笔就变成「被限领拦」而不是正常发放。
  const r = runDryRunGates({
    ...base, perUserMax: 1,
    riskBands: new Map([['a', 'high']]),
    hits: [hit('a', 100n, 1), hit('b', 100n, 2)],
  });
  assert.equal(r.blocked.risk.count, 1);
  assert.equal(r.blocked.perUser.count, 0, '被风控拦掉的人不该占用限领次数');
  assert.equal(r.granted, 1);
});

test('被拦掉的笔不占额度 —— 否则额度会被虚耗', () => {
  const r = runDryRunGates({
    ...base, budgetCents: 100n, strict: true, perUserMax: 1,
    priorCounts: new Map([['a', 1]]),
    hits: [hit('a', 100n, 1), hit('b', 100n, 2)],
  });
  assert.equal(r.blocked.perUser.count, 1);
  assert.equal(r.granted, 1, 'a 被限领拦掉,额度该留给 b');
  assert.equal(r.grantedCents, 100n);
  assert.equal(r.blocked.budget.count, 0);
});

// ── 金额分布 ────────────────────────────────────────────────────────────────

test('分布回答「发给很多人一点点 vs 发给几个人一大笔」', () => {
  const spread = amountDistribution([100n, 100n, 100n, 100n]);
  assert.equal(spread.avgCents, 100n);
  assert.equal(spread.maxCents, 100n);

  const skewed = amountDistribution([100n, 100n, 100n, 100_000n]);
  assert.equal(skewed.maxCents, 100_000n);
  assert.equal(skewed.medianCents, 100n, '中位数不该被那一笔大的拉走');
  assert.ok(skewed.avgCents > skewed.medianCents, '人均被大额拉高 —— 这正是要让运营看见的形状');
});

test('分布:偶数个取中间两个的均值,不被单个离群值跳档', () => {
  assert.equal(amountDistribution([100n, 300n]).medianCents, 200n);
  assert.equal(amountDistribution([100n, 200n, 300n]).medianCents, 200n);
});

test('分布:没有命中时不炸,给全 0', () => {
  const r = amountDistribution([]);
  assert.equal(r.avgCents, 0n);
  assert.deepEqual(r.buckets, []);
});

test('分布只保留有数据的档 —— 空档摆出来是噪音', () => {
  const r = amountDistribution([50n, 60n]);
  assert.equal(r.buckets.length, 1, '两笔都在同一档,不该出现别的空档');
  assert.equal(r.buckets[0].count, 2);
});
