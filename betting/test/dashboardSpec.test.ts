import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tenantDayStart, todayVsYesterday, pctDelta, countDelta, niceStep, orderTodos,
  hhmmInTz, tzLabel, maskName,
  type TodoItem,
} from '../src/lib/dashboardSpec';

// ── 日界:按租户时区,不按服务器时区 ────────────────────────────────────────

test('租户 UTC+8:北京时间凌晨 1 点属于「今天」,不属于昨天', () => {
  // UTC 2026-08-10T17:00Z = 北京 2026-08-11 01:00
  const now = new Date('2026-08-10T17:00:00Z');
  const t0 = tenantDayStart(now, 480);
  // 北京 08-11 00:00 = UTC 08-10T16:00Z
  assert.equal(t0.toISOString(), '2026-08-10T16:00:00.000Z');
  assert.ok(now.getTime() > t0.getTime(), '凌晨 1 点在今天的窗口内');
});

test('**换个时区,「今天」跟着换** —— 同一时刻在 UTC 租户下已经是新的一天', () => {
  const now = new Date('2026-08-10T17:00:00Z');
  assert.equal(tenantDayStart(now, 0).toISOString(), '2026-08-10T00:00:00.000Z');
  assert.equal(tenantDayStart(now, 480).toISOString(), '2026-08-10T16:00:00.000Z');
  assert.equal(tenantDayStart(now, -300).toISOString(), '2026-08-10T05:00:00.000Z', '西五区');
});

test('日界正好落在整点:此刻 = 本地 00:00 时,今天窗口长度为 0(而不是回退到昨天)', () => {
  const now = new Date('2026-08-10T16:00:00Z'); // 北京 08-11 00:00:00
  const { today } = todayVsYesterday(now, 480);
  assert.equal(today.from.getTime(), today.to.getTime());
  assert.equal(today.from.toISOString(), '2026-08-10T16:00:00.000Z');
});

// ── 时刻显示:与「今日」用同一个时区,否则页面自相矛盾 ──────────────────────

test('**时刻按租户时区显示** —— 与页头「今日」的切法必须是同一个', () => {
  const at = new Date('2026-08-11T06:21:00Z');
  assert.equal(hhmmInTz(at, 480), '14:21', 'UTC+8');
  assert.equal(hhmmInTz(at, 0), '06:21');
  assert.equal(hhmmInTz(at, -300), '01:21', '西五区');
});

test('跨日界的时刻不许溢出成 24:xx', () => {
  assert.equal(hhmmInTz(new Date('2026-08-10T16:30:00Z'), 480), '00:30');
  assert.equal(hhmmInTz(new Date('2026-08-10T15:59:00Z'), 480), '23:59');
});

test('时区标签:半小时时区要带分钟(印度 UTC+5:30 是真实租户可能配的)', () => {
  assert.equal(tzLabel(480), 'UTC+8');
  assert.equal(tzLabel(0), 'UTC+0');
  assert.equal(tzLabel(330), 'UTC+5:30');
  assert.equal(tzLabel(-300), 'UTC-5');
});

// ── 环比:比的是**同时段**,不是「今天半天 vs 昨天全天」 ────────────────────

test('**两个窗口长度必须相等** —— 昨天那段到昨天的同一钟点为止', () => {
  const now = new Date('2026-08-11T04:00:00Z'); // 北京 12:00,今天过了 12 小时
  const { today, yesterday } = todayVsYesterday(now, 480);
  const todayMs = today.to.getTime() - today.from.getTime();
  const yestMs = yesterday.to.getTime() - yesterday.from.getTime();
  assert.equal(todayMs, 12 * 3_600_000);
  assert.equal(yestMs, todayMs, '拿半天比全天,白天看环比永远是跌的');
  assert.equal(yesterday.from.getTime(), today.from.getTime() - 86_400_000, '昨天窗口整体前移 24 小时');
});

test('跨过日界:刚到本地 00:30 时,昨天那段也只取 30 分钟', () => {
  const now = new Date('2026-08-10T16:30:00Z'); // 北京 08-11 00:30
  const { today, yesterday } = todayVsYesterday(now, 480);
  assert.equal(today.to.getTime() - today.from.getTime(), 30 * 60_000);
  assert.equal(yesterday.to.getTime() - yesterday.from.getTime(), 30 * 60_000);
});

// ── 环比的分母 ────────────────────────────────────────────────────────────

test('**昨天为 0 时不许算百分比** —— ∞% 和 100% 都是假的', () => {
  const d = pctDelta(12_000, 0);
  assert.equal(d.text, '昨天同时段无数据');
  assert.equal(d.tone, 'flat');
  assert.doesNotMatch(d.text, /%/, '不许出现百分号');
  assert.doesNotMatch(d.text, /Infinity|NaN/);
});

test('两边都是 0 说「持平」,不说「无数据」(真的持平,不是缺数)', () => {
  assert.equal(pctDelta(0, 0).text, '与昨天同时段持平');
});

test('涨跌方向与色档', () => {
  assert.deepEqual(pctDelta(150, 100), { text: '▲ 50%', tone: 'up' });
  assert.deepEqual(pctDelta(50, 100), { text: '▼ 50%', tone: 'down' });
  assert.equal(pctDelta(100, 100).tone, 'flat');
});

test('**负基数取绝对值做分母** —— 昨天亏 100、今天亏 50 是「好转」,不能算成 ▲', () => {
  const d = pctDelta(-50, -100);
  assert.equal(d.tone, 'up', '亏损收窄:-50 > -100');
  assert.equal(d.text, '▲ 50%');
});

test('**中性指标恒灰** —— 提现变多不是坏事,不许标红', () => {
  assert.equal(pctDelta(200, 100, { neutral: true }).tone, 'flat');
  assert.equal(pctDelta(200, 100, { neutral: true }).text, '▲ 100%', '文案照旧给方向,只是不上语义色');
  assert.equal(countDelta(5, 2, '笔', { neutral: true }).tone, 'flat');
});

test('计数类给差值不给百分比(「多 2 笔」比「多 50%」有用)', () => {
  assert.equal(countDelta(6, 4, '笔').text, '▲ 2 笔');
  assert.equal(countDelta(4, 6, '人').text, '▼ 2 人');
  assert.equal(countDelta(3, 3, '笔').text, '与昨天同时段持平');
});

// ── 脱敏 ──────────────────────────────────────────────────────────────────

test('玩家名脱敏:长名留头留尾', () => {
  assert.equal(maskName('player88'), 'pl***88');
  assert.equal(maskName('whale001'), 'wh***01');
});

test('**短名字不许留头留尾** —— 3 个字符留头留尾等于没脱敏', () => {
  assert.equal(maskName('abc'), 'a***');
  assert.equal(maskName('abcde'), 'a***');
  assert.equal(maskName('ab'), '**');
  assert.equal(maskName(''), '**');
});

// ── 纵轴步长 ──────────────────────────────────────────────────────────────

test('步长取 1/2/2.5/5/10 × 10^n,且 4 格必须盖住最大值', () => {
  for (const max of [1, 7, 13, 99, 100, 1234, 98_765, 3, 0.4]) {
    const s = niceStep(max);
    assert.ok(s * 4 >= max, `步长 ${s} × 4 盖不住 ${max}`);
    const mant = s / Math.pow(10, Math.floor(Math.log10(s)));
    assert.ok([1, 2, 2.5, 5, 10].some((m) => Math.abs(m - mant) < 1e-9), `${s} 不是好看的步长`);
  }
});

test('**全为 0 时返回 1,不返回 0** —— 除零会把整条折线画成 NaN,页面空白且零报错', () => {
  assert.equal(niceStep(0), 1);
  assert.equal(niceStep(-5), 1);
  assert.equal(niceStep(NaN), 1);
  assert.equal(niceStep(Infinity), 1);
});

// ── 待办排序 ──────────────────────────────────────────────────────────────

const todos = (): TodoItem[] => [
  { key: 'risk', label: '风控告警', hint: '9 条待处理', count: 9, href: '/admin/risk', tone: 'warm' },
  { key: 'kyc', label: '资料待审', hint: '', count: 4, href: '/admin/x', tone: 'cool' },
  { key: 'wd', label: '提现待审', hint: '最久等了 3 小时', count: 1, href: '/admin/withdrawals', tone: 'hot' },
  { key: 'dep', label: '充值待确认', hint: '', count: 0, href: '/admin/deposits', tone: 'hot' },
];

test('**钱在等人排最前,不按数量排** —— 1 笔卡住的提现要压过 9 条风控告警', () => {
  assert.deepEqual(orderTodos(todos()).map((t) => t.key), ['wd', 'risk', 'kyc']);
});

test('**为 0 的不渲染** —— 一排 0 会把真正要处理的那条淹掉', () => {
  assert.ok(!orderTodos(todos()).some((t) => t.key === 'dep'));
  assert.deepEqual(orderTodos([]), []);
});

test('同档按登记顺序,不按数量(顺序稳定,运营的肌肉记忆才成立)', () => {
  const same: TodoItem[] = [
    { key: 'a', label: 'A', hint: '', count: 1, href: '/a', tone: 'hot' },
    { key: 'b', label: 'B', hint: '', count: 99, href: '/b', tone: 'hot' },
  ];
  assert.deepEqual(orderTodos(same).map((t) => t.key), ['a', 'b']);
});

// ── 纪律 ②ᶜ:这一层必须真的能跑 ─────────────────────────────────────────────

test('**本模块不许引 `server-only`** —— 引了的话这整个文件一条断言都不会执行', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/lib/dashboardSpec.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^import ['"]server-only['"]/m);
  assert.doesNotMatch(src, /from ['"]@prisma\/client['"]/, '带 IO 就不是口径层了');
});
