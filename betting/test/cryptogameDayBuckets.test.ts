import test from 'node:test';
import assert from 'node:assert/strict';
import { bucketDayRows, type DayRow } from '../src/lib/cryptogameSettlement';

// 一日四桶的分流判定(2026-08-06 成本分摊批)。
//
// **这一组是动那段已上线资金代码的通行证。** 改动内容:原来三条独立查询
// (主查询按归日、孤儿与未归日各按落库时间)合并成**一次取数 + 一次遍历**,
// 目的是让「各租户之和 = 当日总额」变成结构性成立,而不是靠断言维持。
//
// 合并带来的**唯一新风险**:并查询会多取到「归日在别天、却恰好在本窗落库」的正常行 ——
// 旧的三条查询取不到它们,不丢掉就是凭空多算。那条单独钉了一个用例。

const D = '2026-08-06';
const START = new Date('2026-08-05T16:00:00.000Z'); // UTC+8 的 08-06 00:00
const END = new Date('2026-08-06T16:00:00.000Z');   // UTC+8 的 08-07 00:00
const W = { windowStart: START, windowEnd: END };

let seq = 0;
function row(p: Partial<DayRow> & { type: string; amount: bigint; tenantId: string }): DayRow {
  seq++;
  return {
    gameCode: 'cg:sanguo',
    userId: `u${seq}`,
    txRef: `tx${seq}`,
    roundSettleTime: new Date('2026-08-06T02:00:00.000Z'), // 窗内
    createdAt: new Date('2026-08-06T02:00:05.000Z'),
    ...p,
  };
}

/** 各租户某个字段求和 —— 结构性不变量都靠它。 */
const sumTen = (b: ReturnType<typeof bucketDayRows>, k: keyof NonNullable<ReturnType<typeof bucketDayRows>['byTenant'] extends Map<string, infer V> ? V : never>) =>
  [...b.byTenant.values()].reduce((s, v) => s + (v[k] as bigint), 0n);

// ── 结构性不变量:这是本批全部价值所在 ────────────────────────────────────

test('**各租户之和 = 当日总额**(四桶逐个对)', () => {
  const b = bucketDayRows([
    row({ type: 'BET', amount: 1000n, tenantId: 'A' }),
    row({ type: 'WIN', amount: 400n, tenantId: 'A' }),
    row({ type: 'BET', amount: 2500n, tenantId: 'B' }),
    row({ type: 'WIN', amount: 3000n, tenantId: 'B' }), // B 当月净亏 → 负 GGR
    row({ type: 'REFUND', amount: 200n, tenantId: 'A' }), // 窗内回滚,扣净流水
    // 孤儿(按落库时间进窗)
    row({ type: 'REFUND', amount: 700n, tenantId: 'A', txRef: 'orphan:x1', roundSettleTime: null }),
    // 未归日
    row({ type: 'BET', amount: 900n, tenantId: 'B', roundSettleTime: null }),
    // 超窗回滚:原局属本日,但到达超出 [D−1, D+2)
    row({ type: 'REFUND', amount: 500n, tenantId: 'B', createdAt: new Date('2026-08-20T00:00:00.000Z') }),
  ], W);

  assert.equal(sumTen(b, 'turnoverCents') - sumTen(b, 'payoutCents'), b.ggrCents, '各租户 GGR 之和 ≠ 当日 GGR');
  assert.equal(sumTen(b, 'turnoverCents'), b.turnoverCents, '净有效投注对不上');
  assert.equal(sumTen(b, 'payoutCents'), b.payoutCents, '派彩对不上');
  assert.equal(sumTen(b, 'orphanRefundCents'), b.orphanRefundCents, '孤儿退款桶对不上');
  assert.equal(sumTen(b, 'unattributedCents'), b.unattributedCents, '未归日桶对不上');
  assert.equal(sumTen(b, 'lateRollbackCents'), b.lateRollbackCents, '超窗回滚桶对不上');
  assert.equal([...b.byTenant.values()].reduce((s, v) => s + v.betCount, 0), b.betCount, '注数对不上');
});

test('**负 GGR 的租户照实为负,不夹取到 0**(夹了会打破上面那条不变量)', () => {
  const b = bucketDayRows([
    row({ type: 'BET', amount: 100n, tenantId: 'A' }),
    row({ type: 'WIN', amount: 900n, tenantId: 'A' }),
  ], W);
  const a = b.byTenant.get('A')!;
  assert.equal(a.turnoverCents - a.payoutCents, -800n);
  assert.equal(b.ggrCents, -800n);
});

// ── 合并查询引入的唯一新风险 ──────────────────────────────────────────────

test('**归日在别天、本窗落库的正常行必须丢掉**(并查询会多取到它们)', () => {
  const b = bucketDayRows([
    row({ type: 'BET', amount: 1000n, tenantId: 'A' }), // 正常:归日在窗内
    // 归日是前一天,却在本窗落库 —— 旧的三条查询取不到,新查询会取到
    row({
      type: 'BET', amount: 9999n, tenantId: 'A',
      roundSettleTime: new Date('2026-08-04T02:00:00.000Z'),
      createdAt: new Date('2026-08-06T03:00:00.000Z'),
    }),
  ], W);
  assert.equal(b.turnoverCents, 1000n, '别天的正常行被算进了本日 —— 凭空多算,与旧口径不等价');
  assert.equal(b.betCount, 1);
  assert.equal(b.byTenant.get('A')!.turnoverCents, 1000n);
});

// ── 四桶各自的判定(逐条,与旧三条查询的语义对齐)──────────────────────────

test('孤儿退款:最先判,不进净流水、也不进未归日(判晚了会被数两遍)', () => {
  const b = bucketDayRows([
    row({ type: 'REFUND', amount: 700n, tenantId: 'A', txRef: 'orphan:x', roundSettleTime: null }),
  ], W);
  assert.equal(b.orphanRefundCents, 700n);
  assert.equal(b.orphanRefundCount, 1);
  assert.equal(b.turnoverCents, 0n, '孤儿被算进了净流水 —— 与对方永久差一截');
  assert.equal(b.unattributedCents, 0n, '孤儿又掉进了未归日桶 —— 同一笔数了两遍');
});

test('孤儿按**落库时间**归窗:落库不在窗内的不算(哪怕别的字段像)', () => {
  const b = bucketDayRows([
    row({
      type: 'REFUND', amount: 700n, tenantId: 'A', txRef: 'orphan:x',
      roundSettleTime: null, createdAt: new Date('2026-08-01T00:00:00.000Z'),
    }),
  ], W);
  assert.equal(b.orphanRefundCents, 0n);
  assert.equal(b.byTenant.size, 0, '不属于本窗的行不该建出租户桶');
});

test('未归日:非孤儿且无归日基准 → 单独成桶,绝不静默排除', () => {
  const b = bucketDayRows([
    row({ type: 'BET', amount: 900n, tenantId: 'B', roundSettleTime: null }),
  ], W);
  assert.equal(b.unattributedCents, 900n);
  assert.equal(b.unattributedCount, 1);
  assert.equal(b.turnoverCents, 0n, '未归日进了净流水');
  assert.equal(b.byTenant.get('B')!.unattributedCents, 900n);
});

test('超窗回滚:不进 GGR、不算当日活跃玩家,归到租户的超窗桶', () => {
  const b = bucketDayRows([
    row({
      type: 'REFUND', amount: 500n, tenantId: 'B',
      createdAt: new Date('2026-08-20T00:00:00.000Z'), // 远超 [D−1, D+2)
    }),
  ], W);
  assert.equal(b.lateRollbackCents, 500n);
  assert.equal(b.turnoverCents, 0n, '超窗回滚扣了净流水 —— 那天会永久对不平');
  assert.equal(b.playerCount, 0, '超窗回滚把玩家算成了当日活跃 —— 与对方活跃数永久差一个人');
  assert.equal(b.byTenant.get('B')!.lateRollbackCents, 500n);
});

test('窗内回滚(未超窗)照常扣净流水,与超窗那笔分得开', () => {
  const b = bucketDayRows([
    row({ type: 'BET', amount: 1000n, tenantId: 'A' }),
    row({ type: 'REFUND', amount: 200n, tenantId: 'A' }), // 到达在窗内 → 正常扣
  ], W);
  assert.equal(b.turnoverCents, 800n);
  assert.equal(b.lateRollbackCents, 0n);
});

// ── 边界 ──────────────────────────────────────────────────────────────────

test('零交易的租户不出现在桶里(不是显示 0 行)', () => {
  const b = bucketDayRows([row({ type: 'BET', amount: 100n, tenantId: 'A' })], W);
  assert.deepEqual([...b.byTenant.keys()], ['A']);
});

test('空输入:四桶全 0,租户桶为空(不炸)', () => {
  const b = bucketDayRows([], W);
  assert.equal(b.ggrCents, 0n);
  assert.equal(b.byTenant.size, 0);
  assert.deepEqual(b.byGame, {});
});

test('逐游戏与分租户是两个维度,互不干扰(同一批行两边都要对)', () => {
  const b = bucketDayRows([
    row({ type: 'BET', amount: 100n, tenantId: 'A', gameCode: 'cg:a' }),
    row({ type: 'BET', amount: 200n, tenantId: 'B', gameCode: 'cg:a' }),
    row({ type: 'BET', amount: 300n, tenantId: 'A', gameCode: 'cg:b' }),
  ], W);
  assert.equal(b.byGame['cg:a'].turnoverCents, '300');
  assert.equal(b.byGame['cg:b'].turnoverCents, '300');
  assert.equal(b.byTenant.get('A')!.turnoverCents, 400n);
  assert.equal(b.byTenant.get('B')!.turnoverCents, 200n);
  assert.equal(sumTen(b, 'turnoverCents'), b.turnoverCents);
});
