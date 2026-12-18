import test from 'node:test';
import assert from 'node:assert/strict';
import {
  settleCalendar, rollbackInDayWindow, mulBpHalfUp, bucketDayRows,
  recentSettleDays, overdueUnfrozenDays, revShareBpOf, payableOfGgr, isStaleUnmatchedDay,
  SETTLEMENT_PROVIDERS, settlementProviderOf, type DayRow,
} from '../src/lib/providerSettlementSpec';

// 结算通用层的判定(T14 从 `cryptogameSettlement` 抽出来的那一族)。
//
// **本组的第一目的是钉住「归日是入参、不是常量」。** 两家的结算日界不同
// (cryptogame UTC+8 / EliteHubz GMT+0),而写死任何一把的表现是:
// 每天首尾两批注单错日、金额侧完全正常、一句报错都没有 —— 只有拿日单去和对方逐日核才看得出来。
// 所以两家**各钉一条,分开写**:合成一条 `some` 的话,删掉其中一家照样绿(纪律 ②⁷)。

const CG = settleCalendar(480); // cryptogame:UTC+8
const EH = settleCalendar(0);   // EliteHubz:GMT+0

test('归日 · cryptogame:日界在 UTC+8,不是 UTC', () => {
  // 2026-03-10T16:00Z = UTC+8 的 03-11 00:00 → 这一刻起算 03-11
  assert.equal(CG.dayKeyOf(new Date('2026-03-10T15:59:59.999Z')), '2026-03-10');
  assert.equal(CG.dayKeyOf(new Date('2026-03-10T16:00:00.000Z')), '2026-03-11');
  assert.deepEqual(CG.dayWindowUtc('2026-03-11').map((d) => d.toISOString()),
    ['2026-03-10T16:00:00.000Z', '2026-03-11T16:00:00.000Z']);
});

test('归日 · EliteHubz:日界在 GMT+0', () => {
  assert.equal(EH.dayKeyOf(new Date('2026-03-10T23:59:59.999Z')), '2026-03-10');
  assert.equal(EH.dayKeyOf(new Date('2026-03-11T00:00:00.000Z')), '2026-03-11');
  assert.deepEqual(EH.dayWindowUtc('2026-03-11').map((d) => d.toISOString()),
    ['2026-03-11T00:00:00.000Z', '2026-03-12T00:00:00.000Z']);
});

test('归日 · 同一时刻两家归到不同的天(这就是必须参数化的那个缺口)', () => {
  // 2026-03-10T18:30Z:GMT+0 还是 03-10,UTC+8 已经是 03-11 —— 每天首尾两批注单都长这样
  const at = new Date('2026-03-10T18:30:00.000Z');
  assert.equal(EH.dayKeyOf(at), '2026-03-10');
  assert.equal(CG.dayKeyOf(at), '2026-03-11');
  assert.notEqual(EH.dayKeyOf(at), CG.dayKeyOf(at));
});

test('归日 · EliteHubz 的尺子与拉取/勾对用的那一把逐字相同', async () => {
  // 三处(拉取落库 P-11 / 逐笔勾对 / 本层日汇总)必须是同一把尺子。
  // 各写一遍差 8 小时的形态是「归属错、金额对」—— 所以这里直接拿那一把来比。
  const { ehDateKeyUtc } = await import('../src/integrations/elitehubz/spec');
  for (const iso of ['2026-03-10T23:59:59.999Z', '2026-03-11T00:00:00.000Z',
    '2026-01-01T12:00:00.000Z', '2026-12-31T23:00:00.000Z']) {
    assert.equal(EH.dayKeyOf(new Date(iso)), ehDateKeyUtc(new Date(iso)), iso);
  }
});

test('归日 · 同一时刻,cryptogame 真的归到 UTC+8 那天(钉的是它自己那把尺子)', async () => {
  // ⚠️ 上面那条用的是**本文件自己造的** `settleCalendar(480)` —— 它证明不了
  // cryptogame 用的是哪一把(证伪实测:把 `SETTLE_TZ_OFFSET_MIN` 改成 0,那条照样绿)。
  // 所以这一条直接钉 cryptogame 导出的 `settleDateOf`,两家各钉一条、分开写。
  const { settleDateOf, SETTLE_TZ_OFFSET_MIN } = await import('../src/lib/cryptogameSettlement');
  const { EH_SETTLE_CAL } = await import('../src/lib/elitehubzSettlement');
  const at = new Date('2026-03-10T18:30:00.000Z'); // GMT+0 还是 03-10,UTC+8 已是 03-11
  assert.equal(SETTLE_TZ_OFFSET_MIN, 480);
  assert.equal(settleDateOf(at), '2026-03-11', 'cryptogame 必须按 UTC+8 归日');
  assert.equal(EH_SETTLE_CAL.dayKeyOf(at), '2026-03-10', 'EliteHubz 必须按对方的 GMT+0 归日');
  assert.notEqual(settleDateOf(at), EH_SETTLE_CAL.dayKeyOf(at));
});

test('shiftDay 两家都不跨月出错', () => {
  assert.equal(CG.shiftDay('2026-03-01', -1), '2026-02-28');
  assert.equal(EH.shiftDay('2026-03-01', -1), '2026-02-28');
  assert.equal(CG.shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(EH.periodOf(new Date('2026-03-31T23:00:00Z')), '2026-03');
  // 同一时刻,两家可能落在不同的月(月末最后一天的晚上)
  assert.equal(CG.periodOf(new Date('2026-03-31T23:00:00Z')), '2026-04');
});

test('跨日回滚归属:上下界左闭右开,窗口跟着日历走', () => {
  const rst = new Date('2026-03-11T09:00:00Z'); // UTC+8 的 03-11
  // D−1 天 00:00 恰好到达 → 入 D
  assert.equal(rollbackInDayWindow(CG, rst, new Date('2026-03-09T16:00:00.000Z')), true);
  assert.equal(rollbackInDayWindow(CG, rst, new Date('2026-03-09T15:59:59.999Z')), false);
  // D+2 00:00 恰好到达 → 不入 D
  assert.equal(rollbackInDayWindow(CG, rst, new Date('2026-03-12T16:00:00.000Z')), false);
  assert.equal(rollbackInDayWindow(CG, rst, new Date('2026-03-12T15:59:59.999Z')), true);
  // 换成 GMT+0 的日历,同一组时刻的判定就不一样了 —— 证明窗口真的跟着入参走
  assert.notEqual(
    rollbackInDayWindow(EH, rst, new Date('2026-03-12T16:00:00.000Z')),
    rollbackInDayWindow(EH, rst, new Date('2026-03-13T00:00:00.000Z')));
});

test('金额 × 基点:HALF_UP 且保号', () => {
  assert.equal(mulBpHalfUp(1000n, 1500), 150n);
  assert.equal(mulBpHalfUp(333n, 1234), 41n);   // 41.0922 → 41
  assert.equal(mulBpHalfUp(-333n, 1234), -41n); // 负数朝同一方向舍,不能偏一分
  assert.equal(mulBpHalfUp(5n, 1000), 1n);      // 0.5 → 1(HALF_UP,不是向零截断)
});

test('分桶:孤儿前缀与回滚判定都由入参给,没有默认值', () => {
  const base = {
    windowStart: new Date('2026-03-10T16:00:00Z'),
    windowEnd: new Date('2026-03-11T16:00:00Z'),
    orphanPrefix: 'orphan:',
  };
  const rows: DayRow[] = [
    { type: 'BET', amount: 1000n, gameCode: 'g', userId: 'u1', tenantId: 't1', txRef: 'a',
      roundSettleTime: new Date('2026-03-11T09:00:00Z'), createdAt: new Date('2026-03-11T09:00:00Z') },
    { type: 'REFUND', amount: 300n, gameCode: 'g', userId: 'u1', tenantId: 't1', txRef: 'b',
      roundSettleTime: new Date('2026-03-11T09:00:00Z'), createdAt: new Date('2026-03-20T09:00:00Z') },
  ];
  // 回滚判定说「还算本日」→ 那笔 REFUND 扣净流水
  const inDay = bucketDayRows(rows, { ...base, rollbackInDay: () => true });
  assert.equal(inDay.turnoverCents, 700n);
  assert.equal(inDay.lateRollbackCents, 0n);
  // 说「超窗了」→ 单独成桶,**不扣本日流水**
  const late = bucketDayRows(rows, { ...base, rollbackInDay: () => false });
  assert.equal(late.turnoverCents, 1000n);
  assert.equal(late.lateRollbackCents, 300n);
  assert.equal(late.lateRollbackCount, 1);
});

test('分桶:孤儿前缀换一个,同一批行就换一个桶', () => {
  const rows: DayRow[] = [
    { type: 'REFUND', amount: 200n, gameCode: null, userId: 'u', tenantId: 't', txRef: 'ORPH:x',
      roundSettleTime: null, createdAt: new Date('2026-03-11T09:00:00Z') },
  ];
  const base = {
    windowStart: new Date('2026-03-10T16:00:00Z'),
    windowEnd: new Date('2026-03-11T16:00:00Z'),
    rollbackInDay: () => true,
  };
  assert.equal(bucketDayRows(rows, { ...base, orphanPrefix: 'ORPH:' }).orphanRefundCents, 200n);
  assert.equal(bucketDayRows(rows, { ...base, orphanPrefix: 'orphan:' }).orphanRefundCents, 0n);
  // 前缀不匹配时它掉进「未归日」,**不是被静默丢掉**
  assert.equal(bucketDayRows(rows, { ...base, orphanPrefix: 'orphan:' }).unattributedCents, 200n);
});

test('日单扫描:只回看已经结束的日子,日序从最近往回', () => {
  const days = recentSettleDays(CG, new Date('2026-03-11T09:00:00Z'), 7);
  assert.deepEqual(days,
    ['2026-03-10', '2026-03-09', '2026-03-08', '2026-03-07', '2026-03-06', '2026-03-05', '2026-03-04']);
  // 今天(03-11)不在里面 —— 当天没过完,对方也不会给
  assert.ok(!days.includes('2026-03-11'));
  // 换尺子,同一时刻的日序不同(GMT+0 的今天还是 03-11,昨天是 03-10;这里 UTC+8 已进 03-11)
  assert.deepEqual(recentSettleDays(EH, new Date('2026-03-10T18:30:00Z'), 2), ['2026-03-09', '2026-03-08']);
  assert.deepEqual(recentSettleDays(CG, new Date('2026-03-10T18:30:00Z'), 2), ['2026-03-10', '2026-03-09']);
});

test('该定版却没定版:宽限天数是入参', () => {
  const rows = [
    { settleDate: '2026-03-08', frozen: false, pulledAt: new Date() },
    { settleDate: '2026-03-09', frozen: false, pulledAt: new Date() },
    { settleDate: '2026-03-10', frozen: false, pulledAt: new Date() },
    { settleDate: '2026-03-11', frozen: true, pulledAt: new Date() },
    { settleDate: '2026-03-07', frozen: false, pulledAt: null }, // 没拉到过 → 不算「该定版」
  ];
  const now = new Date('2026-03-11T09:00:00Z');
  assert.deepEqual(overdueUnfrozenDays(CG, rows, now, 2), ['2026-03-08', '2026-03-09']);
  // 承诺 D+1 定版的那一家,同一批数据要多报一天 —— 写死 2 的话它会晚一天才被催
  assert.deepEqual(overdueUnfrozenDays(CG, rows, now, 1), ['2026-03-08', '2026-03-09', '2026-03-10']);
});

// ── 分成率 ────────────────────────────────────────────────────────────────

test('分成率未配 → null,而且 0 与「没配」分得开', () => {
  assert.equal(revShareBpOf(''), null);
  assert.equal(revShareBpOf('   '), null);
  assert.equal(revShareBpOf(undefined), null);
  assert.equal(revShareBpOf('abc'), null);
  assert.equal(revShareBpOf('15%'), null);   // 认不出来就是 null,不猜
  assert.equal(revShareBpOf('0.15'), null);  // 同上:不许把 0.15 猜成 1500
  assert.equal(revShareBpOf('-100'), null);
  assert.equal(revShareBpOf('10001'), null); // 超过 100%
  assert.equal(revShareBpOf('0'), 0);        // 0% 是合法值,与「没配」不是一回事
  assert.equal(revShareBpOf('1500'), 1500);
  assert.equal(revShareBpOf('10000'), 10000);
});

test('未配分成率 → 不算应付(返回 null,不是 0)', () => {
  assert.equal(payableOfGgr(123456n, null), null);
  // 0 是配出来的合法费率,算得出一个真的 0 —— 与上面那个 null 必须分得开
  assert.equal(payableOfGgr(123456n, 0), 0n);
});

test('配了分成率 → 算得出应付,GGR 为负时应付也为负', () => {
  assert.equal(payableOfGgr(100000n, 1500), 15000n);
  assert.equal(payableOfGgr(-100000n, 1500), -15000n);
});

// ── 陈年未对上(裁决 D-38)────────────────────────────────────────────────

test('陈年未对上 · 滑出回看窗口的那天算陈年', () => {
  // now = 03-11,回看 3 天 ⇒ 勾对覆盖 03-08 / 03-09 / 03-10,最早覆盖 03-08
  const now = new Date('2026-03-11T09:00:00Z');
  assert.equal(isStaleUnmatchedDay(EH, '2026-03-07', now, 3), true);
  assert.equal(isStaleUnmatchedDay(EH, '2026-03-01', now, 3), true);
});

test('陈年未对上 · 窗口内的那几天不算(在途局是常态,报了会天天黄着)', () => {
  const now = new Date('2026-03-11T09:00:00Z');
  assert.equal(isStaleUnmatchedDay(EH, '2026-03-08', now, 3), false); // 最早覆盖日,仍会被重对
  assert.equal(isStaleUnmatchedDay(EH, '2026-03-09', now, 3), false);
  assert.equal(isStaleUnmatchedDay(EH, '2026-03-10', now, 3), false);
  assert.equal(isStaleUnmatchedDay(EH, '2026-03-11', now, 3), false); // 今天本来就没对过
});

test('陈年未对上 · 窗口天数变了,边界跟着走', () => {
  const now = new Date('2026-03-11T09:00:00Z');
  // 回看 7 天 ⇒ 最早覆盖 03-04,03-07 就还在窗口里了
  assert.equal(isStaleUnmatchedDay(EH, '2026-03-07', now, 7), false);
  assert.equal(isStaleUnmatchedDay(EH, '2026-03-03', now, 7), true);
});

// ── 供应商清单 ────────────────────────────────────────────────────────────

test('结算页的供应商清单:两家都在,日界与有没有月单都写明', () => {
  const cg = SETTLEMENT_PROVIDERS.find((p) => p.key === 'cryptogame');
  const eh = SETTLEMENT_PROVIDERS.find((p) => p.key === 'elitehubz');
  assert.ok(cg && eh);
  assert.equal(cg.settleTz, 'UTC+8');
  assert.equal(eh.settleTz, 'GMT+0');
  assert.equal(cg.hasMonthly, true);
  assert.equal(eh.hasMonthly, false); // 本家没有月单 —— 这是数据,不是页面上手写的一句话
});

test('认不出来的供应商键回落 cryptogame,不抛错', () => {
  assert.equal(settlementProviderOf('elitehubz'), 'elitehubz');
  assert.equal(settlementProviderOf('cryptogame'), 'cryptogame');
  assert.equal(settlementProviderOf(null), 'cryptogame');
  assert.equal(settlementProviderOf('随便敲的'), 'cryptogame');
});
