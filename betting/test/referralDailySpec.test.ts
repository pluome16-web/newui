import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  referralRateFor, referralRateSumFor, commissionOf, boostedPerWan, perWanPctLabel, pctToPerWan, perWanToPct,
  planReferralDay, capRoom, cappedTotals, dayTotals, allocateDay, sortRows,
  referralRateConfigFrom, anyRate, rateSaveError, type ReferralRateConfig, type PlannedRow,
} from '../src/lib/referralDailySpec';

const CFG: ReferralRateConfig = {
  levels: 3,
  byCategory: { live: [5000, 2000, 1000], egame: [8000, 3000, 0] },
  byVenue: { 'v:pg': [6000, 0, 0] },
};

test('① 比例查找:场馆单独行整行盖过大类(第 2 级填 0 就是不给,不回落)', () => {
  assert.equal(referralRateFor(CFG, 'v:ag', 'live', 1), 5000, '没有场馆行 → 用大类');
  assert.equal(referralRateFor(CFG, 'v:pg', 'egame', 1), 6000, '有场馆行 → 用场馆');
  assert.equal(referralRateFor(CFG, 'v:pg', 'egame', 2), 0, '场馆行第 2 级 0 → 不回落到大类的 3000');
  assert.equal(referralRateFor(CFG, 'v:x', 'fishing', 1), 0, '大类与场馆都没配 → 0');
  assert.equal(referralRateFor({ ...CFG, levels: 2 }, 'v:ag', 'live', 3), 0, '超过级数 → 0');
  assert.equal(referralRateSumFor(CFG, 'v:ag', 'live'), 8000, '各级合计');
});

test('② 金额:向下取整;每 $10,000 返 $50 = 0.5%', () => {
  assert.equal(commissionOf(1_000_000n, 5000), 5000n, '$10,000 × 返 $50 = $50');
  assert.equal(commissionOf(199n, 5000), 0n, '$1.99 × 0.5% = 0.995 分 → 0');
  assert.equal(commissionOf(200n, 5000), 1n);
  assert.equal(boostedPerWan(5000, 2500), 6250, '加成 25% 按比例放大');
});

test('②′ 百分比换算(PO 2026-09-17:运营填百分比,两位小数,与返水页同一个填法;存储单位不变)', () => {
  assert.equal(pctToPerWan(0.5), 5000, '0.50% = 每 $10,000 返 $50 = 存 5000');
  assert.equal(pctToPerWan('0.3'), 3000);
  assert.equal(pctToPerWan(100), 1_000_000, '100% 是上限');
  assert.equal(pctToPerWan(150), 1_000_000, '超过 100% 夹回 100%');
  assert.equal(pctToPerWan(-1), 0);
  assert.equal(pctToPerWan('x'), 0);
  assert.equal(pctToPerWan(0.125), 1300, '只收两位小数:0.125% 按返水页的取整进成 0.13%');
  assert.equal(perWanToPct(5000), 0.5);
  assert.equal(pctToPerWan(perWanToPct(4200)), 4200, '回显再保存不许漂');
  assert.equal(perWanPctLabel(5000), '0.50%');
  assert.equal(perWanPctLabel(1_000_000), '100.00%');
  assert.equal(perWanPctLabel(6250), '0.625%', '活动加成后更细的比例不许被四舍五入吃掉');
  assert.equal(perWanPctLabel(1), '0.0001%');
  assert.equal(perWanPctLabel(0), '0.00%');
});

const parents = new Map<string, string | null>([['c', 'b'], ['b', 'a'], ['a', null]]);

test('③ 排布:三级链逐级出行;下线无效 / 推广人不可用 / 无比例各写原因,链继续往上', () => {
  const plan = planReferralDay({
    referees: [{ refereeId: 'c', effective: true, venues: [
      { venueKey: 'v:ag', venueName: 'AG', categoryKey: 'live', turnoverCents: 1_000_000n },
      { venueKey: 'v:fish', venueName: 'Fish', categoryKey: 'fishing', turnoverCents: 1_000_000n },
    ] }],
    parents, activeReferrers: new Set(['a']), rates: CFG,
  });
  const b = plan.get('b')!; const a = plan.get('a')!;
  assert.equal(b.length, 2, 'b 是一级,两个场馆各一行');
  assert.ok(b.every((r) => r.level === 1 && r.preReason === 'referrer_inactive' && r.gross === 0n), 'b 不可用 → 0,原因 referrer_inactive');
  assert.equal(a.find((r) => r.venueKey === 'v:ag')!.gross, 2000n, 'a 是二级,照常拿 $20');
  assert.equal(a.find((r) => r.venueKey === 'v:fish')!.preReason, 'no_rate', '捕鱼没配比例 → no_rate');

  const notEff = planReferralDay({
    referees: [{ refereeId: 'c', effective: false, venues: [{ venueKey: 'v:ag', venueName: 'AG', categoryKey: 'live', turnoverCents: 1_000_000n }] }],
    parents, activeReferrers: new Set(['a', 'b']), rates: CFG,
  });
  assert.ok([...notEff.values()].flat().every((r) => r.preReason === 'not_effective' && r.base === 0n), '下线无效 → 各级都 0');
  assert.equal([...notEff.values()].flat().length, 2, '无效也写行(一级行是里程碑累计投注的来源)');
});

test('④ 排布:环路停住,不会一人拿两级', () => {
  const loop = new Map<string, string | null>([['x', 'y'], ['y', 'x']]);
  const plan = planReferralDay({
    referees: [{ refereeId: 'x', effective: true, venues: [{ venueKey: 'v:ag', venueName: 'AG', categoryKey: 'live', turnoverCents: 1_000_000n }] }],
    parents: loop, activeReferrers: new Set(['x', 'y']), rates: CFG,
  });
  assert.deepEqual([...plan.keys()], ['y'], '只有 y 一级;第二级走回 x 自己 → 停');
});

test('⑤ 排布:加成只给活跃推广人;级数 0 = 没配,一行不出', () => {
  const plan = planReferralDay({
    referees: [{ refereeId: 'c', effective: true, venues: [{ venueKey: 'v:ag', venueName: 'AG', categoryKey: 'live', turnoverCents: 1_000_000n }] }],
    parents, activeReferrers: new Set(['a', 'b']), rates: CFG, boostBpsByReferrer: new Map([['b', 10000]]),
  });
  const row = plan.get('b')![0];
  assert.equal(row.base, 5000n); assert.equal(row.gross, 10000n, '加成 100% → 翻倍');
  assert.equal(row.ratePerWan, 10000, '行上记含加成的比例');
  assert.equal(planReferralDay({ referees: [], parents, activeReferrers: new Set(), rates: { ...CFG, levels: 0 } }).size, 0);
});

test('⑥ 封顶剩余额度:取更紧的一道,负数夹 0,都没配 = 不限', () => {
  assert.equal(capRoom({ lifetimeCap: 0n, dailyCap: 0n, lifetimePaid: 999n, dayPaid: 999n }), null);
  assert.equal(capRoom({ lifetimeCap: 1000n, dailyCap: 300n, lifetimePaid: 500n, dayPaid: 100n }), 200n);
  assert.equal(capRoom({ lifetimeCap: 1000n, dailyCap: 300n, lifetimePaid: 900n, dayPaid: 0n }), 100n);
  assert.equal(capRoom({ lifetimeCap: 1000n, dailyCap: 0n, lifetimePaid: 1500n, dayPaid: 0n }), 0n, '已超 → 0 而不是负数');
});

function row(p: Partial<PlannedRow> & { base: bigint; gross: bigint }): PlannedRow {
  return {
    referrerId: 'r', refereeId: 'u1', venueKey: 'v1', venueName: 'V', categoryKey: 'live', level: 1,
    turnoverCents: 1n, ratePerWan: 1, preReason: null, ...p,
  };
}

test('⑦ 分摊:各行之和恒等于入账额,且每行 amount ≥ base', () => {
  const cases: Array<{ rows: PlannedRow[]; room: bigint | null; takenRatio: [bigint, bigint] }> = [
    { rows: [row({ refereeId: 'u1', base: 800n, gross: 1000n }), row({ refereeId: 'u2', base: 500n, gross: 600n })], room: null, takenRatio: [1n, 1n] },
    { rows: [row({ refereeId: 'u1', base: 800n, gross: 1000n }), row({ refereeId: 'u2', base: 500n, gross: 600n })], room: null, takenRatio: [1n, 2n] },
    { rows: [row({ refereeId: 'u1', base: 800n, gross: 1000n }), row({ refereeId: 'u2', base: 500n, gross: 600n })], room: 1400n, takenRatio: [1n, 1n] },
    { rows: [row({ refereeId: 'u1', base: 800n, gross: 1000n }), row({ refereeId: 'u2', base: 500n, gross: 600n })], room: 1000n, takenRatio: [1n, 1n] },
    { rows: [row({ refereeId: 'u1', base: 0n, gross: 0n, preReason: 'no_rate' }), row({ refereeId: 'u2', base: 3n, gross: 7n })], room: 5n, takenRatio: [1n, 1n] },
  ];
  for (const [i, c] of cases.entries()) {
    const t = cappedTotals(dayTotals(c.rows), c.room);
    const taken = (t.wantExtra * c.takenRatio[0]) / c.takenRatio[1];
    const out = allocateDay(c.rows, t.baseAllowed, taken);
    const sum = out.reduce((s, r) => s + r.amountCents, 0n);
    assert.equal(sum, t.baseAllowed + taken, `用例 ${i}:各行之和 ${sum} ≠ 入账额 ${t.baseAllowed + taken}`);
    assert.ok(out.every((r) => r.amountCents >= r.baseCents), `用例 ${i}:有行 amount < base`);
    assert.ok(out.every((r) => r.amountCents <= r.gross), `用例 ${i}:有行超过加成价`);
  }
});

test('⑧ 分摊:被封顶截到 0 的行原因 capped;原本就 0 的保留原因;顺序固定', () => {
  const rows = [row({ refereeId: 'u2', base: 500n, gross: 500n }), row({ refereeId: 'u1', base: 500n, gross: 500n }), row({ refereeId: 'u0', base: 0n, gross: 0n, preReason: 'not_effective' })];
  const out = allocateDay(rows, 500n, 0n);
  assert.deepEqual(out.map((r) => r.refereeId), ['u0', 'u1', 'u2'], '按(级, 下线, 场馆)排序');
  assert.equal(out.find((r) => r.refereeId === 'u1')!.amountCents, 500n, 'u1 排在前,先拿满');
  assert.equal(out.find((r) => r.refereeId === 'u2')!.zeroReason, 'capped');
  assert.equal(out.find((r) => r.refereeId === 'u0')!.zeroReason, 'not_effective');
  assert.deepEqual(sortRows([{ level: 2, refereeId: 'a', venueKey: 'z' }, { level: 1, refereeId: 'b', venueKey: 'a' }]).map((r) => r.level), [1, 2]);
});

test('⑨ 配置读取:级数外 / 非法值夹掉,没配 = 0 级', () => {
  const cfg = referralRateConfigFrom({ referralRateLevels: 2, referralRateByCategory: { live: [5000, 'x', 9] }, referralRateByVenue: { v: 3 } });
  assert.equal(cfg.levels, 2);
  assert.deepEqual(cfg.byCategory.live, [5000, 0], '非法值记 0,级数外截掉');
  assert.equal(cfg.byVenue.v, undefined, '不是数组的行丢弃');
  assert.equal(referralRateConfigFrom({}).levels, 0);
  assert.equal(anyRate(cfg), true);
  assert.equal(anyRate(referralRateConfigFrom({ referralRateLevels: 1, referralRateByCategory: { live: [0] } })), false);
});

test('⑩ 保存校验:缺级数 / 缺门槛 / 级数不符 / 超 100% 各自点名', () => {
  const ok = { referralRateLevels: 2, referralMinDepositCents: 0, referralMinTurnoverCents: 0, referralRateByCategory: { live: [5000, 1000] } };
  assert.equal(rateSaveError({ merged: ok }), null);
  /** 期望被拒:返回 null 时直接说「放行了」,别让后面的 match 报一句与被测无关的类型错误。 */
  const rejected = (merged: Record<string, unknown>, what: string) => {
    const e = rateSaveError({ merged });
    assert.ok(e, `${what}应当被拒,却放行了`);
    return e;
  };
  assert.match(rejected({ ...ok, referralRateLevels: undefined }, '没选级数'), /发几级/);
  assert.match(rejected({ ...ok, referralMinTurnoverCents: undefined }, '没填累计有效投注门槛'), /有效下线门槛/);
  assert.match(rejected({ ...ok, referralRateByCategory: { live: [5000] } }, '级数与比例个数不符'), /「live」.*正好填 2 级/);
  assert.match(rejected({ ...ok, referralRateByVenue: { 'v:a': [600000, 600000] } }, '各级比例合计超 100%'), /场馆「v:a」各级比例合计/);
  assert.match(rejected({ ...ok, referralRateByCategory: { live: [12.5, 0] } }, '比例不是整数存储单位'), /要在 0%~100% 之间/);
  // 报错说名字不说 key(运营看不懂 `v:EVOG:egame`)
  const named = rateSaveError({ merged: { ...ok, referralRateByVenue: { 'v:a': [5000] } }, labelOf: (kind, k) => `${kind}名-${k}` });
  assert.match(named ?? '', /场馆「场馆名-v:a」/, '报错没换成场馆名');
});
