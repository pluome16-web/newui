import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playerContext, txContext, scanOutbound, assertOutboundClean } from '../src/lib/llm/redact';
import { usageMonthKey, monthWindow } from '../src/lib/llm/period';

// 数据红线 · 守卫(PRD §3.6 / ADR-18 护栏 8)。
//
// 盯的是**"什么数据会离开这台服务器"**。这不是产品质量问题,是合规问题:
// 平台手里有玩家身份、地址、资金流水,漏出去不是体验变差,是牌照级别的事故。

// ── 主闸:构建器只放行白名单字段 ──────────────────────────────────────────
test('身份字段传进构建器也出不去 —— 主闸是"产出物里根本没有这些字段"', () => {
  const ctx = playerContext({
    valueBand: 'HIGH', lifecycle: 'ACTIVE', vipLevel: 3,
    // 下面全是红线内的东西,故意一股脑塞进去
    id: 'cku1x2y3z4a5b6c7d8e9f0g1', username: 'alice', email: 'alice@example.com',
    phone: '+8613800138000', realName: '张三', birthday: '1990-01-01',
    telegram: '@alice', country: 'CN', ip: '203.0.113.7', deviceId: 'dev-1',
    depositAddress: '0x1234567890abcdef1234567890abcdef12345678',
  }, 0);

  const serialized = JSON.stringify(ctx);
  for (const leaked of ['alice', 'example.com', '13800138000', '张三', '1990-01-01',
    '203.0.113.7', 'dev-1', '0x1234567890abcdef', 'cku1x2y3z4a5b6c7d8e9f0g1']) {
    assert.ok(!serialized.includes(leaked), `红线字段泄漏到上下文里:${leaked}`);
  }
  assert.equal(ctx.ref, 'player_1', '玩家没有被换成代号');
  assert.equal(ctx.valueBand, 'HIGH', '白名单字段被误删了 —— 闸不能把该用的也挡了');
});

test('逐笔资金明细可出站(用户拍板放宽),但地址/交易号/订单号不随行', () => {
  const ctx = txContext({
    kind: 'deposit', usdCents: 12345n, currency: 'USDT', status: 'CONFIRMED',
    createdAt: new Date('2026-07-15T08:30:00Z'),
    address: '0x1234567890abcdef1234567890abcdef12345678',
    txHash: '0x' + 'a'.repeat(64), orderId: 'cku1x2y3z4a5b6c7d8e9f0g1',
  });
  assert.equal(ctx.usdAmount, '123.45', '金额口径不对');
  assert.equal(ctx.date, '2026-07-15', '时间应当到日,不到秒');
  const s = JSON.stringify(ctx);
  for (const leaked of ['0x1234', 'aaaa', 'cku1x2']) {
    assert.ok(!s.includes(leaked), `不该随行的字段出去了:${leaked}`);
  }
});

// ── 兜底闸:出口形态扫描 ──────────────────────────────────────────────────
test('手拼字符串绕过构建器时,出口能按形态抓住', () => {
  const cases: Array<[string, string]> = [
    ['玩家 alice@example.com 最近很活跃', '邮箱'],
    ['提现到 0x1234567890abcdef1234567890abcdef12345678', 'EVM 地址'],
    ['地址 TQ5NMqJjW8yTTfDGDR2s9K9pTHrRUwSGjA', 'TRON 地址'],
    ['交易 0x' + 'ab'.repeat(32), '交易哈希'],
    ['联系 +8613800138000', '手机号'],
    ['用户 cku1x2y3z4a5b6c7d8e9f0g1 的画像', '内部 ID'],      // 24 位(差一位也要抓住)
    ['用户 ckdoxgqok0000ml3s2v0z3z1a 的画像', '内部 ID'],     // 25 位(本项目真实长度)
    ['订单 550e8400-e29b-41d4-a716-446655440000', '内部 ID'],
  ];
  for (const [text, kind] of cases) {
    const v = scanOutbound(text);
    assert.equal(v.ok, false, `没抓住:${text}`);
    assert.equal(v.kind, kind, `形态判错:${text} → ${v.kind}`);
  }
});

test('正常的聚合上下文放行 —— 兜底闸不能把合法用法也拦了', () => {
  const ok = JSON.stringify([
    playerContext({ valueBand: 'HIGH', lifecycle: 'ACTIVE', churnScore: 72, tenureDays: 200 }, 0),
    playerContext({ valueBand: 'LOW', lifecycle: 'DORMANT', churnScore: 15 }, 1),
  ]) + ' 请分析这两个玩家的流失风险,给出挽留建议。';
  assert.equal(scanOutbound(ok).ok, true, `合法上下文被误拦:${scanOutbound(ok).hint}`);
});

test('拒绝的错误信息里**不带命中的原文**(带了就是又漏一次)', () => {
  try {
    assertOutboundClean('玩家 secret-leak@example.com 很活跃');
    assert.fail('应当抛错');
  } catch (e) {
    const msg = (e as Error).message;
    assert.match(msg, /邮箱/);
    assert.ok(!msg.includes('secret-leak'), '错误信息把命中的原文又抄了一遍');
    assert.match(msg, /playerContext|txContext/, '没告诉调用方正确的写法是什么');
  }
});

test('**ISO 日期不是隐私,不许被最笼统那条规则吃掉**(运营敲活动时间的常态写法)', () => {
  // 2026-08-03 实测:两个日期夹一个空格 = 21 个连续的 [\d\s-],正好落进
  // 「手机号」那条 9–17 位区间 —— 整句被拦,且报的原因是「出现了手机号」。
  // 一个说错原因的拦截,把排查引到完全错误的方向。
  const yes = [
    '活动时间 2026-08-01 2026-08-31 连赢 3 次送 5 美元',
    '2026-08-01至2026-08-31',                    // 无空格,中文连接
    '起 2026-08-01 止 2026-12-31 每日限领 1 次',
  ];
  for (const t of yes) {
    const v = scanOutbound(t);
    assert.equal(v.ok, true, `含日期的正常描述被误拦(理由「${v.hint}」):${t}`);
  }
});

test('**挖除日期不许挖过头** —— 真敏感串与日期混排时仍要拦住', () => {
  // 这条是上一条的对偶。只有上一条的话,把 ISO_DATE 写宽(比如连数字一起吞)
  // 照样绿,而那等于给红线开了一个用日期做前缀就能溜出去的洞。
  const no: Array<[string, string]> = [
    ['活动 2026-08-01 开始,联系 +8613800138000', '手机号'],
    ['2026-08-01 起给 alice@example.com 发', '邮箱'],
    ['2026-08-01 提现到 0x1234567890abcdef1234567890abcdef12345678', 'EVM 地址'],
    ['2026-08-01 用户 ckdoxgqok0000ml3s2v0z3z1a', '内部 ID'],
  ];
  for (const [text, kind] of no) {
    const v = scanOutbound(text);
    assert.equal(v.ok, false, `日期挖过头,放走了敏感串:${text}`);
    assert.equal(v.kind, kind, `形态判错:${text} → ${v.kind}`);
  }
  // **挖成空格,不是空串**。挖成空串会把日期两侧**接起来**,拼出一个原文里
  // 并不存在的形态并拦下它 —— 挖除本是为了消除误报,反而制造新误报。
  // 下面这串两侧各 12 字符,接起来正好落进 cuid 的 20–29 位区间(实测过才写的:
  // 拿手机号做这条区分不出来 —— 那条规则本身就允许空格,拼不拼接都命中)。
  assert.equal(scanOutbound('ckdoxgqok0002026-08-01ml3s2v0z3z1a').ok, true,
    '挖成空串把两截接成了一个假 cuid —— 原文里没有这个 ID');
});

test('这道闸认不出姓名 —— 把这个事实钉住,免得有人以为它拦得住一切', () => {
  // 「张三是一个姓名」正则永远认不出来。这条断言不是在庆祝缺陷,
  // 而是**防止有人把出口当成万能闸**从而放心手拼字符串。主闸永远是构建器。
  assert.equal(scanOutbound('玩家张三最近流失风险很高').ok, true,
    '如果这条红了,说明有人给出口加了姓名识别 —— 那很好,但要同步改掉这条注释和 PRD §3.6');
});

// ── 周期键:项目为它付过 P0 ────────────────────────────────────────────────
test('周期键锚在自然月:同一份输入在明天跑,键不变', () => {
  const tz = 480; // UTC+8
  const d1 = new Date('2026-08-02T10:00:00Z');
  const d2 = new Date('2026-08-03T10:00:00Z');
  const d3 = new Date('2026-08-28T10:00:00Z');
  assert.equal(usageMonthKey(d1, tz), '2026-08');
  assert.equal(usageMonthKey(d1, tz), usageMonthKey(d2, tz), '键每天在变 —— 这正是 #219 的形态');
  assert.equal(usageMonthKey(d1, tz), usageMonthKey(d3, tz), '同一自然月内应当恒定');
});

test('跨月落在两个键上,且时区影响月界(UTC+8 的月初早 8 小时)', () => {
  // 第一版这条用的是 08-31T20:00Z 与 09-01T20:00Z —— **两者在 UTC+8 都已经是 9 月**,
  // 断言"不相等"直接失败。产品无缺陷,是我的夹具没按租户时区去想月界。
  // 与项目里那条教训同源:夹具里从时刻派生的日期,要问一句「在租户时区里它是哪天」。
  assert.notEqual(usageMonthKey(new Date('2026-08-30T20:00:00Z'), 480),  // 本地 08-31
    usageMonthKey(new Date('2026-09-01T20:00:00Z'), 480));               // 本地 09-02
  // UTC 7-31 17:00 在 UTC+8 已经是 8 月 1 日 01:00
  assert.equal(usageMonthKey(new Date('2026-07-31T17:00:00Z'), 480), '2026-08');
  assert.equal(usageMonthKey(new Date('2026-07-31T17:00:00Z'), 0), '2026-07');
});

test('键与时间窗是同一套算法 —— 窗内任一时刻算回来还是同一个键', () => {
  const tz = 480;
  const key = '2026-08';
  const { start, end } = monthWindow(key, tz);
  assert.equal(usageMonthKey(start, tz), key, '窗的第一毫秒不属于自己的键');
  assert.equal(usageMonthKey(new Date(end.getTime() - 1), tz), key, '窗的最后一毫秒不属于自己的键');
  assert.notEqual(usageMonthKey(end, tz), key, '窗的右端点应当已经属于下一个键(左闭右开)');
});
