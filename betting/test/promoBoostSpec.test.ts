import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOST_KINDS, boostLive, remainingCents, mergeBoost, boostedRateBps,
  boostPayout, extraFromRates, boostPlayerLine, boostOperatorLine,
  type BoostFacts,
} from '../src/lib/promoBoostSpec';

const HOUR = 3600_000;
const NOW = new Date('2026-09-12T00:00:00Z');
const mk = (o: Partial<BoostFacts> = {}): BoostFacts => ({
  kind: 'rebate', status: 'OPEN', boostBps: 2500,
  quotaCents: 100_000n, usedCents: 0n,
  expiresAt: new Date(NOW.getTime() + 90 * 24 * HOUR),
  ruleName: '周末返水加成',
  ...o,
});

// ── 生效判定:三种结束方式各自要挡住 ────────────────────────────────────────
test('加成:额度用完就核销 —— 结束条件是用完,不是时间到(PO 拍板 B)', () => {
  assert.equal(boostLive(mk(), NOW), true);
  assert.equal(boostLive(mk({ usedCents: 100_000n }), NOW), false, '额度用光了还在生效');
  assert.equal(boostLive(mk({ usedCents: 99_999n }), NOW), true, '还剩一分钱就该还生效');
});

test('加成:兜底止期到 —— 没用完也作废', () => {
  assert.equal(boostLive(mk({ expiresAt: new Date(NOW.getTime() - 1) }), NOW), false);
  // **按现值现算,不依赖清理任务**:状态还是 OPEN,但时间到了就不该生效。
  assert.equal(mk({ expiresAt: new Date(NOW.getTime() - 1) }).status, 'OPEN');
});

test('加成:核销/过期/撤销三种终态都不生效,且分得开', () => {
  for (const status of ['USED', 'EXPIRED', 'REVOKED'] as const) {
    assert.equal(boostLive(mk({ status }), NOW), false, `${status} 还在生效`);
  }
});

// ── 合并:取最高不叠加(PO 拍板)──────────────────────────────────────────
test('加成:多条取最高,不叠加 —— 叠加会让两条 +25% 变成 +50%', () => {
  const a = mk({ boostBps: 2500, ruleName: 'A' });
  const b = mk({ boostBps: 4000, ruleName: 'B' });
  const best = mergeBoost([a, b], 'rebate', NOW);
  assert.equal(best?.boostBps, 4000, '没取到最高的那条');
  assert.equal(best?.ruleName, 'B', '要回那一条本身 —— 扣额度得扣在具体某条上');
});

test('加成:合并只看生效中的 —— 已核销的不许把费率抬上去', () => {
  const dead = mk({ boostBps: 9000, usedCents: 100_000n, ruleName: '已核销' });
  const live = mk({ boostBps: 1000, ruleName: '还在跑' });
  const best = mergeBoost([dead, live], 'rebate', NOW);
  assert.equal(best?.ruleName, '还在跑',
    '一条已经核销的加成把当前费率抬上去了 —— 而它在界面上已经显示成结束');
});

test('加成:返水与返佣互不相干', () => {
  const reb = mk({ kind: 'rebate', boostBps: 1000 });
  const ref = mk({ kind: 'referral', boostBps: 9000 });
  assert.equal(mergeBoost([reb, ref], 'rebate', NOW)?.boostBps, 1000, '返佣的加成漏到返水上了');
  assert.equal(mergeBoost([reb, ref], 'referral', NOW)?.boostBps, 9000);
  assert.equal(mergeBoost([], 'rebate', NOW), null, '一条都没有时要回 null');
});

// ── 费率:加成是「在原费率之上额外加」,不是绝对值 ──────────────────────────
test('加成费率:+25% 是在原费率之上额外加,不是设成 25%', () => {
  assert.equal(boostedRateBps(50, 2500), 62, '50bps 加 25% = 62.5,向下取整 62');
  assert.equal(boostedRateBps(100, 10000), 200, '加 100% = 翻倍');
  assert.equal(boostedRateBps(0, 5000), 0, '原费率是 0 时加成也是 0 —— 零的百分比还是零');
  assert.equal(boostedRateBps(50, 0), 50, '没有加成就是原费率');
});

// ── 部分核销:这一批最容易写漏的一条 ────────────────────────────────────────
test('加成:额度不够时只给到用完为止 —— 不给整笔', () => {
  const b = mk({ quotaCents: 1000n, usedCents: 700n }); // 还剩 300
  const p = boostPayout(b, 1000n);
  assert.equal(p.extraCents, 300n, '额度剩 300 却给了整笔 —— 说好封顶 1000,实际会发出 1700');
  assert.equal(p.exhausted, true, '给完正好用光,该落核销');
});

test('加成:够用时照给,且不误判核销', () => {
  const b = mk({ quotaCents: 1000n, usedCents: 100n });
  const p = boostPayout(b, 300n);
  assert.equal(p.extraCents, 300n);
  assert.equal(p.exhausted, false, '还剩 600 却判成用光了 —— 加成会提前结束');
});

test('加成:正好用完 → 给满且落核销', () => {
  const p = boostPayout(mk({ quotaCents: 1000n, usedCents: 400n }), 600n);
  assert.equal(p.extraCents, 600n);
  assert.equal(p.exhausted, true);
});

test('加成:已经用光时再来一笔 → 一分不给', () => {
  const p = boostPayout(mk({ quotaCents: 1000n, usedCents: 1000n }), 500n);
  assert.equal(p.extraCents, 0n, '核销之后又给出去了 —— 核销必须不可逆');
  assert.equal(p.exhausted, true);
});

test('加成:剩余额度永不为负 —— 负数会变成玩家页上的「还剩 $-3」', () => {
  assert.equal(remainingCents({ quotaCents: 100n, usedCents: 130n }), 0n);
});

// ── 差额:额外那部分怎么算出来 ──────────────────────────────────────────────
test('加成:额外部分 = 加成后 − 原费率,两边都向下取整后再减', () => {
  // 10000 分流水,原 50bps = 50;加成后 62bps = 62;额外 12
  assert.equal(extraFromRates(10_000n, 50, 62), 12n);
  assert.equal(extraFromRates(10_000n, 50, 50), 0n, '没有加成时额外应为 0');
  assert.equal(extraFromRates(0n, 50, 62), 0n);
});

// ── 文案 ────────────────────────────────────────────────────────────────────
test('加成:玩家那句话必须写出「还剩多少」', () => {
  const line = boostPlayerLine(mk({ quotaCents: 100_000n, usedCents: 40_000n }), NOW);
  assert.ok(line);
  assert.match(line!, /\$600\.00/, '没写还剩多少 —— 额度制下玩家最想知道的就是这个数');
  assert.match(line!, /周末返水加成/, '没说是哪条活动带来的');
  assert.equal(boostPlayerLine(mk({ status: 'USED' }), NOW), null, '已核销还在给玩家显示加成中');
});

test('加成:运营那句话四个数一次说清', () => {
  const s = boostOperatorLine(mk({ quotaCents: 100_000n, usedCents: 25_000n }));
  for (const frag of ['+25%', '$1,000.00', '$250.00', '$750.00']) {
    assert.ok(s.includes(frag), `运营那行少了 ${frag}`);
  }
});

test('加成:取值集合就这两样', () => {
  assert.deepEqual([...BOOST_KINDS], ['rebate', 'referral']);
});
