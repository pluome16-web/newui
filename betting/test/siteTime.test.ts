import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteDate, siteDateTime, siteDateTimeSec, siteShort, siteTzLabel } from '../src/lib/siteTime';

// 站点时间显示(ADR-42 批四)。这一层**只做翻译**,但翻译错了会直接变成客诉:
// 同一笔充值玩家看到 08:30、客服看到 00:30,双方都以为对方记错了。

const TZS = [
  { off: 480, name: 'UTC+8' },
  { off: 0, name: 'UTC' },
  { off: -300, name: 'UTC-5' },
  { off: 330, name: 'UTC+5:30(半小时偏移)' },
];

test('时区标签:整点与半小时都要对', () => {
  assert.equal(siteTzLabel(480), 'UTC+8');
  assert.equal(siteTzLabel(0), 'UTC+0');
  assert.equal(siteTzLabel(-300), 'UTC-5');
  assert.equal(siteTzLabel(330), 'UTC+5:30');
  assert.equal(siteTzLabel(-330), 'UTC-5:30');
});

test('**同一时刻在不同时区显示成不同的墙钟** —— 这就是这一层存在的理由', () => {
  const at = '2026-08-12T02:00:00Z';
  assert.equal(siteDateTime(at, 480), '2026-08-12 10:00');
  assert.equal(siteDateTime(at, 0), '2026-08-12 02:00');
  assert.equal(siteDateTime(at, -300), '2026-08-11 21:00'); // 跨到前一天
  assert.equal(siteDateTime(at, 330), '2026-08-12 07:30');
});

test('四种格式各司其职,秒只在需要的地方出现', () => {
  const at = '2026-08-12T02:03:04Z';
  assert.equal(siteDate(at, 480), '2026-08-12');
  assert.equal(siteDateTime(at, 480), '2026-08-12 10:03');
  assert.equal(siteDateTimeSec(at, 480), '2026-08-12 10:03:04');
  assert.equal(siteShort(at, 480), '08-12 10:03');
});

test('**坏输入显示占位符,不返回空串** —— 空白会被读成「没有这个时间」', () => {
  for (const bad of ['', 'not-a-date', NaN]) {
    for (const { off } of TZS) {
      assert.equal(siteDateTime(bad as never, off), '—');
      assert.equal(siteDate(bad as never, off), '—');
    }
  }
});

test('接受 Date / ISO 串 / 毫秒三种输入,结果一致', () => {
  const ms = Date.parse('2026-08-12T02:00:00Z');
  for (const { off, name } of TZS) {
    const a = siteDateTime(new Date(ms), off);
    const b = siteDateTime('2026-08-12T02:00:00Z', off);
    const c = siteDateTime(ms, off);
    assert.equal(a, b, `${name}:Date 与 ISO 串结果不一致`);
    assert.equal(a, c, `${name}:Date 与毫秒结果不一致`);
  }
});

test('**跨日界那一刻要精确** —— 半小时偏移最容易写错', () => {
  // 印度钟 08-12 00:00 = UTC 08-11 18:30
  assert.equal(siteDate('2026-08-11T18:30:00Z', 330), '2026-08-12');
  // 早一分钟仍是前一天
  assert.equal(siteDate('2026-08-11T18:29:00Z', 330), '2026-08-11');
});
