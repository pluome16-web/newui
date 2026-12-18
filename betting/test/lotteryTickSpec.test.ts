import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lastProgressAt, byProgress, planSettleRound, mayGiveBatch, isStaleSettling, staleSettlingKind, runSettleRound, settlingFactsOf,
  type SettlingDrawFacts, type SettleCallResult,
} from '../src/lib/lotteryTickSpec';

/**
 * `lottery-tick` 结算阶段的口径(T05 · PRD 2026-09-17-lottery-settle-throughput §3.4)。
 * 判定都在纯层 `lotteryTickSpec`,这里喂真实形状跑(纪律 ②ˣ:判定口径不能靠 grep 源码证)。
 * 接线(tick 真的调了这些函数)由 `test/lotterySettleDeferred.test.ts` ②⑦⑧ 钉;
 * 真库上的行为由 `scripts/e2e-lottery.ts` 的 T05 那一段钉。
 */

const T0 = Date.UTC(2026, 8, 18, 4, 0, 0);
const at = (ms: number) => new Date(T0 + ms);
const MIN = 60_000;

const draw = (id: string, o: { updatedAt: number; lastSettledAt?: number | null; pending: number; tenantId?: string }): SettlingDrawFacts => ({
  id, tenantId: o.tenantId ?? 't1', updatedAt: at(o.updatedAt),
  lastSettledAt: o.lastSettledAt === undefined || o.lastSettledAt === null ? null : at(o.lastSettledAt), pending: o.pending,
});

// ── ① 最近进展时刻 ────────────────────────────────────────────────────────────

test('① 进展时刻 = max(注单最后结算时刻, 期次 updatedAt);一注没结时由 updatedAt 兜底', () => {
  assert.equal(lastProgressAt(draw('a', { updatedAt: 0, lastSettledAt: 5 * MIN, pending: 1 })).getTime(), at(5 * MIN).getTime());
  assert.equal(lastProgressAt(draw('a', { updatedAt: 7 * MIN, lastSettledAt: 5 * MIN, pending: 1 })).getTime(), at(7 * MIN).getTime(),
    '注单结算时刻比 updatedAt 早时(取消的注单带着更早的时刻)应取 updatedAt');
  assert.equal(lastProgressAt(draw('a', { updatedAt: 3 * MIN, lastSettledAt: null, pending: 1 })).getTime(), at(3 * MIN).getTime());
});

test('① 排序按进展时刻升序,**不是按 updatedAt** —— 大期次结过一批后要让位', () => {
  // big 更早进结算中(updatedAt 更老),但刚结过一批;small 后进、一注没结。按 updatedAt 排 big 永远第一。
  const big = draw('big', { updatedAt: 0, lastSettledAt: 10 * MIN, pending: 600 });
  const small = draw('small', { updatedAt: 1 * MIN, pending: 3 });
  assert.deepEqual(byProgress([big, small]).map((d) => d.id), ['small', 'big']);
});

test('① 同一进展时刻按期次 id 升序 —— 同一份输入每次排得一样', () => {
  const b = draw('b', { updatedAt: 0, pending: 1 });
  const a = draw('a', { updatedAt: 0, pending: 1 });
  assert.deepEqual(byProgress([b, a]).map((d) => d.id), ['a', 'b']);
});

test('② 待结为 0 的只差收尾,不进轮询队列', () => {
  const plan = planSettleRound([draw('f', { updatedAt: 0, lastSettledAt: 9 * MIN, pending: 0 }), draw('g', { updatedAt: 1 * MIN, pending: 9 })]);
  assert.deepEqual(plan.finalizeFirst.map((d) => d.id), ['f']);
  assert.deepEqual(plan.queue.map((d) => d.id), ['g']);
});

test('③ 预算闸:本轮第一批无条件放行,之后预算用完就停', () => {
  assert.equal(mayGiveBatch(0, 10_000, 1), true, '第一批必须无条件放行 —— 否则小预算下一批都不结,期次永远卡在结算中');
  assert.equal(mayGiveBatch(1, 0, 30_000), true);
  assert.equal(mayGiveBatch(1, 29_999, 30_000), true);
  assert.equal(mayGiveBatch(1, 30_000, 30_000), false);
});

test('④ 滞留两个方向:10 分钟内有进展不算;10 分钟没进展算(含边界)', () => {
  const now = at(20 * MIN);
  // 进入结算中 30 分钟前,但 1 分钟前刚结过一批 → 不算(旧判据按 updatedAt 会误报)
  assert.equal(isStaleSettling(draw('a', { updatedAt: -10 * MIN, lastSettledAt: 19 * MIN, pending: 300 }), now, 10 * MIN), false);
  // 11 分钟一注没结 → 算
  assert.equal(isStaleSettling(draw('b', { updatedAt: 9 * MIN, pending: 3 }), now, 10 * MIN), true);
  // 恰好 10 分钟 → 算(与原判据 `lte` 同一侧)
  assert.equal(isStaleSettling(draw('c', { updatedAt: 10 * MIN, pending: 3 }), now, 10 * MIN), true);
});

test('④ 滞留两种说法:预算用尽 = 积压,没用尽 = 卡住', () => {
  assert.equal(staleSettlingKind(true), 'backlog');
  assert.equal(staleSettlingKind(false), 'stuck');
});

// ── 分配循环本体:假的 settle + 虚拟时钟 ─────────────────────────────────────

/**
 * 一个按批结算的假库:每批 `batch` 注,每结一批虚拟时钟前进 `stepMs`,每次收尾前进 1(收尾也花时间 ——
 * 不让它花时间的话,「收尾占掉保底那一批」这种写法在小预算下照样放行大期次,证伪不红)。
 * `settle(d, max)` 与 `settleDraw` 同口径:结满 max 批就返回,不再查是否已空;
 * 取批时发现已空 → 收尾(batches 0)。
 */
function fakeDb(pending: Record<string, number>, o: { batch?: number; stepMs?: number; failing?: string[] } = {}) {
  const batch = o.batch ?? 3; const step = o.stepMs ?? 400;
  const left = { ...pending };
  let clock = 0; let wall = 100 * MIN;
  const calls: Array<{ id: string; kind: 'batch' | 'finalize' }> = [];
  const finalized = new Set<string>();
  const settle = async (d: SettlingDrawFacts, maxBatches: number): Promise<SettleCallResult> => {
    if (o.failing?.includes(d.id)) throw new Error(`boom:${d.id}`);
    const settledAt = at(wall++);
    let batches = 0; let settled = 0;
    for (;;) {
      if (batches >= maxBatches) return { batches, settled, drained: false, finalized: false, settledAt };
      if (left[d.id] === 0) break;
      const n = Math.min(batch, left[d.id]);
      left[d.id] -= n; settled += n; batches++; clock += step;
      calls.push({ id: d.id, kind: 'batch' });
    }
    calls.push({ id: d.id, kind: 'finalize' });
    clock += 1;
    const won = !finalized.has(d.id);
    finalized.add(d.id);
    return { batches, settled, drained: true, finalized: won, settledAt };
  };
  return { settle, left, calls, finalized, clock: () => clock };
}

const round = async (facts: SettlingDrawFacts[], db: ReturnType<typeof fakeDb>, budgetMs: number) => {
  const start = db.clock();
  const errors: string[] = [];
  const out = await runSettleRound(facts, {
    budgetMs, elapsedMs: () => db.clock() - start, settle: db.settle, onError: (d) => { errors.push(d.id); },
  });
  return { ...out, errors };
};

test('G3 · 1 毫秒预算:每轮恰好一批(保底),每轮都有进展,期次在结完前留待下轮', async () => {
  const db = fakeDb({ d: 7 });
  let facts = [draw('d', { updatedAt: 0, pending: 7 })];
  const perRound: Array<{ batches: number; bets: number; left: number; exhausted: boolean; finished: number }> = [];
  for (let i = 0; i < 5 && facts.length; i++) {
    const r = await round(facts, db, 1);
    perRound.push({ batches: r.batches, bets: r.settledBets, left: r.left, exhausted: r.budgetExhausted, finished: r.finished });
    facts = r.remaining;
  }
  assert.deepEqual(perRound, [
    { batches: 1, bets: 3, left: 1, exhausted: true, finished: 0 },
    { batches: 1, bets: 3, left: 1, exhausted: true, finished: 0 },
    // 最后一批结完,待结归 0 → 紧接着收尾(不算批、不查预算),本轮结完,预算没用尽
    { batches: 1, bets: 1, left: 0, exhausted: false, finished: 1 },
  ]);
  assert.equal(db.left.d, 0);
  assert.ok(db.finalized.has('d'));
});

test('多期并发 · 一轮只够 2 批、4 期同时结算:按进展时刻轮换,连续两轮内每一期都分到一批', async () => {
  const db = fakeDb({ A: 6, B: 6, C: 6, D: 6 }, { stepMs: 400 });
  // 预算 700:第一批(400)后 400<700 再给一批,第二批后 800≥700 停 → 每轮恰好 2 批。
  let facts = [
    draw('A', { updatedAt: 0, pending: 6 }), draw('B', { updatedAt: 1, pending: 6 }),
    draw('C', { updatedAt: 2, pending: 6 }), draw('D', { updatedAt: 3, pending: 6 }),
  ];
  const orders: string[][] = [];
  for (let i = 0; i < 6 && facts.length; i++) {
    const r = await round(facts, db, 700);
    orders.push(r.order);
    facts = r.remaining;
  }
  assert.deepEqual(orders[0], ['A', 'B']);
  assert.deepEqual(orders[1], ['C', 'D'], '第二轮没轮到还没分到过的 C、D —— 轮询没按进展时刻排,或一期结完才下一期');
  assert.deepEqual(new Set([...orders[0], ...orders[1]]), new Set(['A', 'B', 'C', 'D']));
  assert.deepEqual(orders[2], ['A', 'B']);
  assert.deepEqual(orders[3], ['C', 'D']);
  assert.equal(orders.length, 4, `应 4 轮结完,实 ${orders.length}`);
  assert.deepEqual(db.left, { A: 0, B: 0, C: 0, D: 0 });
});

test('多期并发 · 同一轮内一圈给完再从头给,不是一期结完再下一期', async () => {
  const db = fakeDb({ A: 6, B: 6 });
  const r = await round([draw('A', { updatedAt: 0, pending: 6 }), draw('B', { updatedAt: 1, pending: 6 })], db, 1_000_000);
  assert.deepEqual(r.order, ['A', 'B', 'A', 'B']);
  assert.equal(r.finished, 2);
  assert.equal(r.budgetExhausted, false);
});

test('收尾优先 · 只差收尾的先收尾(不算批),大期次当轮仍拿到保底那一批', async () => {
  const db = fakeDb({ F: 0, G: 9 });
  const r = await round([
    draw('G', { updatedAt: 0, pending: 9 }),
    draw('F', { updatedAt: 1, lastSettledAt: 50, pending: 0 }),
  ], db, 1);
  assert.deepEqual(db.calls.slice(0, 2), [{ id: 'F', kind: 'finalize' }, { id: 'G', kind: 'batch' }],
    '应先收尾 F、再给 G 保底那一批');
  assert.equal(r.finished, 1);
  assert.equal(r.batches, 1, '收尾不算批');
  assert.deepEqual(r.order, ['G']);
  assert.equal(r.left, 1);
  assert.equal(r.budgetExhausted, true);
});

test('不饿死 · 先进的大期次、后进的小期次:第二轮起小期次被捡到,两期轮流推进直到都结完', async () => {
  const db = fakeDb({ big: 9, small: 6 });
  let facts = [draw('big', { updatedAt: 0, pending: 9 }), draw('small', { updatedAt: 1, pending: 6 })];
  const seq: string[] = [];
  for (let i = 0; i < 10 && facts.length; i++) {
    const r = await round(facts, db, 1);
    seq.push(...r.order);
    facts = r.remaining;
  }
  assert.deepEqual(seq, ['big', 'small', 'big', 'small', 'big']);
});

test('出错的期次:本轮只试一次、计一次,不占掉别人的批;留待下轮且进展时刻不变', async () => {
  const db = fakeDb({ bad: 3, ok: 6 }, { failing: ['bad'] });
  const r = await round([draw('bad', { updatedAt: 0, pending: 3 }), draw('ok', { updatedAt: 1, pending: 6 })], db, 1_000_000);
  assert.deepEqual(r.errors, ['bad']);
  assert.deepEqual(r.order, ['ok', 'ok']);
  assert.equal(r.budgetExhausted, false);
  assert.deepEqual(r.remaining.map((d) => [d.id, d.lastSettledAt]), [['bad', null]]);
});

test('本轮进展写回 remaining:结过批的期次进展时刻 = 那一次的结算时刻(下一轮排序与滞留判据读它)', async () => {
  const db = fakeDb({ A: 6 });
  const r = await round([draw('A', { updatedAt: 0, pending: 6 })], db, 1);
  assert.equal(r.remaining.length, 1);
  const got = r.remaining[0];
  assert.ok(got.lastSettledAt && got.lastSettledAt.getTime() >= at(100 * MIN).getTime(), '本轮结过批,进展时刻却没更新');
  assert.equal(got.pending, 3);
  assert.equal(isStaleSettling(got, at(100 * MIN + 1), 10 * MIN), false);
});

test('本轮期次事实:按 (期次, 状态) 的聚合拼回每一期 —— 取各状态里最晚的结算时刻,只数待结的注', () => {
  const facts = settlingFactsOf(
    [{ id: 'a', tenantId: 't1', updatedAt: at(0) }, { id: 'empty', tenantId: 't2', updatedAt: at(1) }],
    [
      { drawId: 'a', status: 'PENDING', maxSettledAt: null, count: 5 },
      { drawId: 'a', status: 'WON', maxSettledAt: at(3 * MIN), count: 2 },
      { drawId: 'a', status: 'LOST', maxSettledAt: at(4 * MIN), count: 7 },
      { drawId: 'other', status: 'PENDING', maxSettledAt: null, count: 99 },
    ],
  );
  assert.deepEqual(facts.map((f) => [f.id, f.tenantId, f.lastSettledAt?.getTime() ?? null, f.pending]), [
    ['a', 't1', at(4 * MIN).getTime(), 5],
    ['empty', 't2', null, 0],
  ]);
});
