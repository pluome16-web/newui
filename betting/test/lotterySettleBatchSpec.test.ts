import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateSettledBatch, aggregateVoidBatch, lotteryPayoutOf, settleUpdateParams, type JudgedLotteryBet,
} from '../src/lib/lotterySettleBatchSpec';

// 六合彩结算 / 作废批内汇总口径(战役「六合彩结算吞吐」T04 · PRD 2026-09-17 §3.3)。
// 批内改注单状态换成「一条 UPDATE … RETURNING id」之后,「这一注算不算本次结的」与「入账锚是谁」
// 从遍历顺序里搬到了这个纯函数里。这里钉三件事:
//   ① 只有 RETURNING 回来的 id 才进汇总(别的调用改掉的注单不入账、不打码、不发事件);
//   ② 锚不依赖 RETURNING 的返回顺序 —— 同一集合换任何顺序喂进去,锚与金额逐字相同;
//   ③ 锚 = 取批顺序里该玩家(中奖 / 和局分开)最靠前的那张,逐字等于改写前「按 id 升序遍历、首次遇到」。

const bet = (id: string, userId: string, outcome: JudgedLotteryBet['outcome'], amount: bigint, oddsMilli = 2000, play = 'tema'): JudgedLotteryBet => ({
  id, userId, play, option: '07', amountCents: amount, outcome, oddsMilli, payoutCents: lotteryPayoutOf(amount, outcome, oddsMilli),
});

// 取批顺序(模拟 `orderBy: { id: 'asc' }` 在库里排出来的顺序)。故意混入带连字符 / 大写的 id:
// 这类 id 在库的排序规则与 JS 字符串比较下可能不同序,锚必须跟取批顺序走、不跟 JS 比较走。
const BATCH: JudgedLotteryBet[] = [
  bet('a-01', 'u1', 'LOST', 1000n),
  bet('a-02', 'u1', 'WON', 1000n, 2000),
  bet('A03', 'u2', 'WON', 500n, 48000),
  bet('a-04', 'u1', 'DRAWN', 300n),
  bet('a05', 'u1', 'WON', 700n, 1950, 'liangmian'),
  bet('a-06', 'u2', 'DRAWN', 200n),
  bet('a-07', 'u3', 'LOST', 900n),
];

/** 把聚合结果摊成可逐字比较的纯数据。 */
function flat(agg: ReturnType<typeof aggregateSettledBatch>) {
  const m = (x: Map<string, { amt: bigint; anchorBetId: string }>) => [...x].map(([u, v]) => `${u}:${v.amt}:${v.anchorBetId}`).sort();
  return {
    settled: agg.settled.map((b) => b.id),
    win: m(agg.winByUser),
    draw: m(agg.drawByUser),
    wager: [...agg.wagerByUserPlay.values()].map((w) => `${w.userId}|${w.play}:${w.cents}`).sort(),
  };
}

test('① 全部改到:汇总与改写前逐注遍历的结果逐字相同(手算对照)', () => {
  const r = flat(aggregateSettledBatch(BATCH, BATCH.map((b) => b.id)));
  assert.deepEqual(r.settled, ['a-01', 'a-02', 'A03', 'a-04', 'a05', 'a-06', 'a-07'], '事件按取批顺序、一注不少');
  // u1 中奖:a-02(2000n)+ a05(1365n = 700×1950/1000 向下取整)· 锚 = 取批顺序里 u1 第一张中奖注 a-02
  assert.deepEqual(r.win, ['u1:3365:a-02', 'u2:24000:A03']);
  // 和局:锚按和局这一类单独求(u1 的第一张和局注是 a-04,不是它的第一张注 a-01)
  assert.deepEqual(r.draw, ['u1:300:a-04', 'u2:200:a-06']);
  // 打码:WON / LOST 计,和局不计
  assert.deepEqual(r.wager, ['u1|liangmian:700', 'u1|tema:2000', 'u2|tema:500', 'u3|tema:900']);
});

test('② 锚与金额不依赖 RETURNING 的返回顺序:同一集合换任何顺序喂进去逐字相同', () => {
  const ids = BATCH.map((b) => b.id);
  const want = flat(aggregateSettledBatch(BATCH, ids));
  const orders = [
    [...ids].reverse(),
    ['a-07', 'a05', 'a-02', 'A03', 'a-06', 'a-01', 'a-04'],
    [...ids].sort(), // JS 码元序:大写 A03 排到最前,与取批顺序不同
    [...ids, ...ids], // 重复也不影响(集合语义)
  ];
  for (const o of orders) {
    assert.deepEqual(flat(aggregateSettledBatch(BATCH, o)), want, `RETURNING 顺序 ${o.join(',')} 算出了另一个锚或金额`);
  }
});

test('③ 锚跟取批顺序走,不跟 JS 字符串比较走(两者在这组 id 上不同序)', () => {
  // 取批顺序里 u2 的中奖注只有 A03;构造一个 u2 两张中奖注、取批顺序与 JS 字符串序相反的批
  const b = [bet('x-9', 'u9', 'WON', 100n), bet('X1', 'u9', 'WON', 100n)];
  assert.ok('X1' < 'x-9', '前置:这组 id 在 JS 字符串比较下是 X1 更小(否则这条什么也没验)');
  const agg = aggregateSettledBatch(b, ['X1', 'x-9']);
  assert.equal(agg.winByUser.get('u9')?.anchorBetId, 'x-9', '锚应是取批顺序里第一张(x-9),不是 JS 比较下最小的(X1)');
});

test('④ 只对 RETURNING 回来的 id 汇总:别的调用改掉的注单不入账、不打码、不发事件', () => {
  // a-02 与 a-06 被别的调用先改掉了(不在 RETURNING 里)
  const r = flat(aggregateSettledBatch(BATCH, ['a-01', 'A03', 'a-04', 'a05', 'a-07']));
  assert.deepEqual(r.settled, ['a-01', 'A03', 'a-04', 'a05', 'a-07'], '被别人改掉的注单不许发事件');
  // u1 的中奖只剩 a05 → 锚随之变成 a05(本批实际改到的里面最靠前的一张)
  assert.deepEqual(r.win, ['u1:1365:a05', 'u2:24000:A03']);
  assert.deepEqual(r.draw, ['u1:300:a-04'], 'u2 的和局注被别人改掉了,不许再退');
  assert.deepEqual(r.wager, ['u1|liangmian:700', 'u1|tema:1000', 'u2|tema:500', 'u3|tema:900']);
});

test('⑤ RETURNING 为空(整批都被别人结掉了):什么都不汇总', () => {
  const agg = aggregateSettledBatch(BATCH, []);
  assert.equal(agg.settled.length, 0);
  assert.equal(agg.winByUser.size + agg.drawByUser.size + agg.wagerByUserPlay.size, 0);
});

test('⑥ 派彩额口径与改写前逐字相同,金额参数以十进制字符串进 SQL(不经 Number)', () => {
  assert.equal(lotteryPayoutOf(1000n, 'WON', 1950), 1950n);
  assert.equal(lotteryPayoutOf(333n, 'WON', 1950), 649n, '向下取整(333×1950/1000 = 649.35)');
  assert.equal(lotteryPayoutOf(500n, 'DRAWN', 1950), 500n, '和局退本金');
  assert.equal(lotteryPayoutOf(500n, 'LOST', 1950), 0n);
  const big = 2n ** 60n; // 超过 2^53:经 Number 会丢精度
  const p = settleUpdateParams([{ ...bet('z', 'u', 'WON', big, 1000), payoutCents: big + 1n }]);
  assert.deepEqual(p, { ids: ['z'], statuses: ['WON'], payouts: [(big + 1n).toString()] });
  assert.equal(p.payouts[0], '1152921504606846977', '大额派彩逐位保真');
});

test('⑦ 作废批同一口径:只对 RETURNING 回来的 id 退款,锚不依赖返回顺序', () => {
  const vb = [
    { id: 'v-1', userId: 'u1', amountCents: 100n },
    { id: 'V2', userId: 'u2', amountCents: 200n },
    { id: 'v-3', userId: 'u1', amountCents: 300n },
    { id: 'v4', userId: 'u2', amountCents: 400n },
  ];
  const show = (m: Map<string, { amt: bigint; anchorBetId: string }>) => [...m].map(([u, v]) => `${u}:${v.amt}:${v.anchorBetId}`).sort();
  const all = show(aggregateVoidBatch(vb, ['v4', 'v-3', 'V2', 'v-1']));
  assert.deepEqual(all, ['u1:400:v-1', 'u2:600:V2']);
  assert.deepEqual(show(aggregateVoidBatch(vb, ['v-1', 'V2', 'v-3', 'v4'])), all, 'RETURNING 顺序变了,锚或金额就变了');
  assert.deepEqual(show(aggregateVoidBatch(vb, ['v-3', 'v4'])), ['u1:300:v-3', 'u2:400:v4'], '别人先作废掉的注单不许再退');
});
