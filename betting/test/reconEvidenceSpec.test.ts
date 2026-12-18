import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceHealthVerdict, tenantDayStr } from '../src/lib/reconEvidenceSpec';
import { stableHash } from '../src/lib/stableJson';

// 对账数据接入层判定纯层(T6ab 第②段)的单测。任务卡「先证明测量工具是对的」逐格断言:
// sourceHealthVerdict 的五格 + 内容指纹的两格。

const NOW = new Date('2026-09-26T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

test('sourceHealthVerdict · 从没尝试过 → 未启用,不给绿', () => {
  const v = sourceHealthVerdict({ lastAttemptAt: null, lastOkAt: null, recentDaily: [], now: NOW });
  assert.equal(v.status, 'not_enabled');
});

test('sourceHealthVerdict · 7 日成功率恰好 90% → 健康(不黄)', () => {
  const v = sourceHealthVerdict({
    lastAttemptAt: NOW, lastOkAt: new Date(NOW.getTime() - HOUR),
    recentDaily: [{ attempts: 100, successes: 90 }],
    now: NOW,
  });
  assert.equal(v.status, 'healthy', JSON.stringify(v));
});

test('sourceHealthVerdict · 7 日成功率 89.9% → 降级(黄)', () => {
  const v = sourceHealthVerdict({
    lastAttemptAt: NOW, lastOkAt: new Date(NOW.getTime() - HOUR),
    recentDaily: [{ attempts: 1000, successes: 899 }],
    now: NOW,
  });
  assert.equal(v.status, 'degraded');
  assert.match(v.status === 'degraded' ? v.reason : '', /成功率/);
});

test('sourceHealthVerdict · 24 小时无成功 → 降级(黄),即使成功率本身达标', () => {
  const v = sourceHealthVerdict({
    lastAttemptAt: NOW, lastOkAt: new Date(NOW.getTime() - 25 * HOUR),
    recentDaily: [{ attempts: 100, successes: 100 }],
    now: NOW,
  });
  assert.equal(v.status, 'degraded');
  assert.match(v.status === 'degraded' ? v.reason : '', /小时/);
});

test('sourceHealthVerdict · 额度字段为空 → 不参与判定,也不报错(仍能正常算出健康)', () => {
  const v = sourceHealthVerdict({
    lastAttemptAt: NOW, lastOkAt: new Date(NOW.getTime() - HOUR),
    recentDaily: [{ attempts: 10, successes: 10 }],
    quotaUsed: null, quotaLimit: null,
    now: NOW,
  });
  assert.equal(v.status, 'healthy');
});

// 边界补充:尝试过但从没成功过(lastOkAt 为空、lastAttemptAt 非空)也该是降级,不是未启用。
test('sourceHealthVerdict · 尝试过但从没成功过 → 降级,不是「未启用」', () => {
  const v = sourceHealthVerdict({ lastAttemptAt: NOW, lastOkAt: null, recentDaily: [], now: NOW });
  assert.equal(v.status, 'degraded');
});

// 边界补充:23 小时 59 分未成功,仍在 24 小时以内,不该被判黄(只因这一条)。
test('sourceHealthVerdict · 未满 24 小时(23h59m)不因新鲜度判黄', () => {
  const v = sourceHealthVerdict({
    lastAttemptAt: NOW, lastOkAt: new Date(NOW.getTime() - (24 * HOUR - 60 * 1000)),
    recentDaily: [{ attempts: 10, successes: 10 }],
    now: NOW,
  });
  assert.equal(v.status, 'healthy');
});

// ── 内容指纹:两格 ────────────────────────────────────────────────────────────
test('内容指纹 · 同内容不同键顺序 → 同指纹', () => {
  const a = stableHash({ txHash: '0xabc', amount: '100', logIndex: 3 });
  const b = stableHash({ logIndex: 3, txHash: '0xabc', amount: '100' });
  assert.equal(a, b);
});

test('内容指纹 · 内容改一字 → 不同指纹', () => {
  const a = stableHash({ txHash: '0xabc', amount: '100' });
  const b = stableHash({ txHash: '0xabc', amount: '101' });
  assert.notEqual(a, b);
});

// ── tenantDayStr:辅助断言(不是任务卡明文要求的格,但它是 recordSourceAttempt 归日的
// 唯一依据,值算错的话「当天」这个概念本身就是错的,值得单独钉住)。
test('tenantDayStr · UTC+8 租户,UTC 16:30(次日 00:30 当地)折成次日日期', () => {
  const at = new Date('2026-09-25T16:30:00.000Z'); // +8 → 2026-09-26 00:30
  assert.equal(tenantDayStr(at, 480), '2026-09-26');
});

test('tenantDayStr · UTC+8 租户,UTC 15:30(当日 23:30 当地)仍是当日日期', () => {
  const at = new Date('2026-09-25T15:30:00.000Z'); // +8 → 2026-09-25 23:30
  assert.equal(tenantDayStr(at, 480), '2026-09-25');
});
