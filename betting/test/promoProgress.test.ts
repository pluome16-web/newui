import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MECHANICS, STREAK_GAMES,
  absurdRewardWarning, advance, afterGrant, checkProgressSpec, dayKeyOf, effectOf,
  isNextDay, reachedTarget, supportsStreak, unitFor, windowKeyOf,
  type ProgressSpec, type ProgressState,
} from '../src/lib/promoProgress';

// 游戏挑战活动的判定层守卫。
//
// 这一层每条判错了都**不报错**,只是把钱发给了不该拿的人,或者该拿的人永远拿不到。
// 所以下面断的不是「函数返回什么」,是**每一条对应的错误结局**。

const TZ = 480; // UTC+8,租户默认
const S = (o: Partial<ProgressState> = {}): ProgressState =>
  ({ count: 0, amountCents: 0n, lastDayKey: null, ...o });
const streak = (kind: 'winStreak' | 'loseStreak', target = 3): ProgressSpec => ({ kind, target });

/** 把一串结果喂进去,返回最终状态与「发放了几次」。发放后按真实语义清零。 */
function run(spec: ProgressSpec, effects: Array<'hit' | 'miss' | 'neutral'>, dayKeys?: string[]) {
  let st = S();
  let grants = 0;
  effects.forEach((e, i) => {
    const r = advance({ spec, state: st, effect: e, betCents: 100n, dayKey: dayKeys?.[i] ?? '2026-08-03' });
    st = r.next;
    if (r.reached) { grants++; st = afterGrant(spec, st); }
  });
  return { st, grants };
}

// ── 净赢口径:本批的防刷核心 ────────────────────────────────────────────────
test('**「中」按净赢判,不按中奖布尔判** —— 否则两面盘对冲每期必中,连中奖白拿', () => {
  assert.equal(effectOf({ betCents: 100n, payoutCents: 400n }), 'hit', '真赢要算中');
  // 对冲:两边各下 100,中的那边赔 197 → 总投 200 收 197 → 净输
  assert.equal(effectOf({ betCents: 200n, payoutCents: 197n }), 'miss',
    '双边对冲被算成了「中」—— 玩家用 1.5% 的成本就能刷满连胜');
  assert.equal(effectOf({ betCents: 100n, payoutCents: 0n }), 'miss');
});

test('**和局不计不断**(派彩 = 本金)—— 否则连中两次遇到和局就前功尽弃,客诉必来', () => {
  assert.equal(effectOf({ betCents: 100n, payoutCents: 100n }), 'neutral');
  const { grants } = run(streak('winStreak', 3), ['hit', 'neutral', 'hit', 'hit']);
  assert.equal(grants, 1, '和局打断了连胜 —— 玩家实际连中 3 次却没拿到');
});

// ── 连中 / 连输 ────────────────────────────────────────────────────────────
test('连中:输一次清零,达标发一次后重新累计', () => {
  const { grants, st } = run(streak('winStreak', 3), ['hit', 'hit', 'miss', 'hit', 'hit', 'hit']);
  assert.equal(grants, 1);
  assert.equal(st.count, 0, '发放后要清零重新累计');
});

test('连输:赢一次清零(与连中互为镜像)', () => {
  assert.equal(run(streak('loseStreak', 3), ['miss', 'miss', 'hit', 'miss', 'miss', 'miss']).grants, 1);
  assert.equal(run(streak('loseStreak', 3), ['miss', 'miss', 'miss']).grants, 1);
});

test('**发放成功才清零** —— 先清零后发放失败 = 进度没了钱也没拿到', () => {
  // 模拟预算拦截:达标但不调 afterGrant
  let st = S();
  for (const e of ['hit', 'hit', 'hit'] as const) st = advance({ spec: streak('winStreak', 3), state: st, effect: e, betCents: 100n, dayKey: '2026-08-03' }).next;
  assert.equal(st.count, 3, '进度必须停在阈值等下次重试,不能自己归零');
  assert.equal(reachedTarget(streak('winStreak', 3), st), true, '停在阈值时仍然是「达标待发」');
});

// ── 连续活跃天 ──────────────────────────────────────────────────────────────
test('连续活跃天:同日多注只算一天;隔天 +1;断一天重置为 1(不是 0)', () => {
  const spec: ProgressSpec = { kind: 'activeDays', target: 3 };
  const days = ['2026-08-01', '2026-08-01', '2026-08-02', '2026-08-03'];
  const { grants } = run(spec, ['hit', 'miss', 'hit', 'miss'], days);
  assert.equal(grants, 1, '三个自然日应发一次(输赢与活跃无关)');

  // **同日多注必须原地不动 —— 而且要从「已有连续天数」开始测**。
  // 从 0 开始测是看不出问题的:同日会被判成「不是次日」而重置为 1,与「原地不动」
  // 恰好同值。真正的差异在已累积之后 —— 连玩两天的人今天再补一注,
  // 若少了同日短路,他的进度会被打回 1 天(玩得越多掉得越狠),而且零报错。
  let same = S({ count: 2, lastDayKey: '2026-08-02' });
  for (let i = 0; i < 3; i++) {
    same = advance({ spec, state: same, effect: 'hit', betCents: 100n, dayKey: '2026-08-02' }).next;
  }
  assert.equal(same.count, 2, '同一天再投注把已有连续天数打回去了 —— 玩得越多进度掉得越狠');

  // 断链:8/1 → 8/3(缺 8/2)
  let st = S();
  for (const d of ['2026-08-01', '2026-08-03']) {
    st = advance({ spec, state: st, effect: 'hit', betCents: 100n, dayKey: d }).next;
  }
  assert.equal(st.count, 1, '断链后要重置为 1 —— 今天这注本身就是第一天,不是 0');
});

test('跨月跨年的「下一天」判定不能手算', () => {
  assert.ok(isNextDay('2026-08-31', '2026-09-01'));
  assert.ok(isNextDay('2026-12-31', '2027-01-01'));
  assert.ok(!isNextDay('2026-08-01', '2026-08-03'));
  assert.ok(!isNextDay('乱码', '2026-08-02'));
});

// ── 周期累计 ────────────────────────────────────────────────────────────────
test('周期累计:按金额累计达标发一次,同窗口不重复发', () => {
  const spec: ProgressSpec = { kind: 'periodSum', target: 300, period: 'week', basis: 'amount' };
  let st = S();
  let grants = 0;
  for (let i = 0; i < 5; i++) {
    const r = advance({ spec, state: st, effect: 'miss', betCents: 100n, dayKey: '2026-08-03' });
    st = r.next;
    if (r.reached) { grants++; st = afterGrant(spec, st); }
  }
  assert.equal(grants, 1, '同一窗口内达标只发一次');
});

test('**窗口键锚日历、按租户时区** —— 锚「此刻」就是把 #219 的学费再交一遍', () => {
  const spec: ProgressSpec = { kind: 'periodSum', target: 1, period: 'week', basis: 'count' };
  // 2026-08-03 是周一;UTC+8 下 8/2 23:00Z = 本地 8/3 07:00 → 属于 8/3 那一周
  assert.equal(windowKeyOf(spec, new Date('2026-08-02T23:00:00Z'), TZ), 'w:2026-08-03');
  assert.equal(windowKeyOf(spec, new Date('2026-08-06T05:00:00Z'), TZ), 'w:2026-08-03', '同一周内键必须恒定');
  assert.equal(windowKeyOf(spec, new Date('2026-08-10T05:00:00Z'), TZ), 'w:2026-08-10', '下一周换键');
  assert.equal(windowKeyOf({ kind: 'winStreak', target: 3 }, new Date(), TZ), '-', '无窗口机制恒为 -');
});

test('**日期键按租户时区,不受服务器时区影响** —— 双重偏移是既有债的同类', () => {
  // UTC+8:UTC 16:00 = 次日 00:00 本地
  assert.equal(dayKeyOf(new Date('2026-08-03T16:00:00Z'), 480), '2026-08-04');
  assert.equal(dayKeyOf(new Date('2026-08-03T15:59:59Z'), 480), '2026-08-03');
  // UTC+0 租户看到的是同一时刻的另一天
  assert.equal(dayKeyOf(new Date('2026-08-03T16:00:00Z'), 0), '2026-08-03');
});

// ── 里程碑 ──────────────────────────────────────────────────────────────────
test('里程碑:达标不清零(第 100 局就是第 100 局),靠限领防重复', () => {
  const spec: ProgressSpec = { kind: 'milestone', target: 2 };
  let st = S();
  const r1 = advance({ spec, state: st, effect: 'hit', betCents: 100n, dayKey: '2026-08-03' });
  st = r1.next;
  const r2 = advance({ spec, state: st, effect: 'miss', betCents: 100n, dayKey: '2026-08-03' });
  assert.equal(r2.reached, true, '里程碑不看输赢,只看玩了几局');
  assert.equal(afterGrant(spec, r2.next).count, 2, '里程碑发放后不回退计数');
});

// ── 每游戏「中」的语义 ──────────────────────────────────────────────────────
test('**plinko 不能做连中/连输** —— 它「中奖」不等于「赚钱」,配上去就是白送', () => {
  assert.equal(supportsStreak('dice'), true);
  assert.equal(supportsStreak('plinko'), false, 'plinko 弹进任何有赔付的槽都算中,连中会每注都中');
  assert.equal(supportsStreak('hk6:tema'), true, '六合彩玩法要按前缀识别');
  assert.equal(supportsStreak('pp:someslot'), false, '三方游戏没有逐注事件,不在语义表内');
  assert.ok(!STREAK_GAMES.some((g) => g.code === 'plinko'));
});

test('计数单位:自研按注、六合彩按期(同期多注合判一次)', () => {
  assert.equal(unitFor('dice'), 'bet');
  assert.equal(unitFor('hk6:liangmian'), 'draw', '按注判会因同期处理顺序不同得出不同连胜');
});

// ── 配置合法性:参数边界与经济护栏 ──────────────────────────────────────────
const guard = (o: Partial<Parameters<typeof checkProgressSpec>[0]> = {}) => checkProgressSpec({
  spec: streak('winStreak', 3), hasMinBet: true, usesOutcomeField: false, games: ['dice'], ...o,
});

test('阈值边界:1 / 0 / 负数 / 超上限一律拒,且错误指名字段', () => {
  assert.equal(guard().length, 0, '合法配置不该有问题');
  const one = guard({ spec: streak('winStreak', 1) });
  assert.equal(one.length, 1);
  assert.match(one[0].message, /每次都发/, '阈值 1 多半是误配,要说清它会变成什么');
  assert.ok(guard({ spec: streak('winStreak', 0) }).length > 0);
  assert.ok(guard({ spec: streak('winStreak', -3) }).length > 0);
  assert.ok(guard({ spec: streak('winStreak', 999) }).length > 0);
  assert.ok(guard({ spec: { kind: 'winStreak', target: 2.5 } }).length > 0, '非整数要拒');
});

test('**连输安慰必须带最低单注** —— 一分钱下注连输是确定性稳赚脚本', () => {
  const bad = checkProgressSpec({
    spec: streak('loseStreak', 10), hasMinBet: false, usesOutcomeField: false, games: ['dice'],
  });
  assert.equal(bad.length, 1);
  assert.match(bad[0].message, /最低单注/);
  assert.equal(checkProgressSpec({
    spec: streak('loseStreak', 10), hasMinBet: true, usesOutcomeField: false, games: ['dice'],
  }).length, 0);
  assert.equal(MECHANICS.loseStreak.requiresMinBet, true);
  assert.equal(MECHANICS.winStreak.requiresMinBet, false, '连中不需要 —— 赢的人本来就在赚钱');
});

test('**筛选条件里不许用「是否中奖」** —— 那会让输的注进不来,清零永不发生', () => {
  const bad = guard({ usesOutcomeField: true });
  assert.equal(bad.length, 1);
  assert.match(bad[0].message, /是否中奖/);
});

test('连中/连输选到 plinko → 拒,并指路到单局达标', () => {
  const bad = guard({ games: ['plinko'] });
  assert.equal(bad.length, 1);
  assert.match(bad[0].message, /单局达标/);
  // 单局达标类(不走 progress)不受这条限制;累计类也不限游戏
  assert.equal(guard({ spec: { kind: 'periodSum', target: 100, period: 'week', basis: 'amount' }, games: ['plinko'] }).length, 0);
});

test('**连中/连输不圈游戏 → 拒** —— 上面那道白名单对空集恒真,省略即等于关闸', () => {
  const bad = guard({ games: [] });
  assert.equal(bad.length, 1);
  assert.match(bad[0].message, /必须指定游戏/);
  // 累计/活跃天类不限游戏是合理的(「连续 7 天玩任何游戏」),不许连坐
  assert.equal(guard({ spec: { kind: 'activeDays', target: 7 }, games: [] }).length, 0);
  assert.equal(guard({ spec: { kind: 'periodSum', target: 100, period: 'week', basis: 'amount' }, games: [] }).length, 0);
});

test('周期累计缺周期或缺口径 → 拒(否则窗口无从算起)', () => {
  assert.ok(guard({ spec: { kind: 'periodSum', target: 100, basis: 'amount' } }).some((x) => x.path.includes('period')));
  assert.ok(guard({ spec: { kind: 'periodSum', target: 100, period: 'week' } }).some((x) => x.path.includes('basis')));
});

test('让利警示只对连输、且只在明显离谱时出现(不硬拒,概率型高赔比是合理的)', () => {
  // 亏 10×$1 = $10 换 $200 → 20 倍,离谱
  assert.match(absurdRewardWarning(streak('loseStreak', 10), 100n, 20000n) ?? '', /确认这是有意的让利/);
  // 亏 $10 换 $50 → 5 倍,不警示
  assert.equal(absurdRewardWarning(streak('loseStreak', 10), 100n, 5000n), null);
  assert.equal(absurdRewardWarning(streak('winStreak', 3), 100n, 99999n), null, '连中的高赔比是概率决定的,不警示');
});
