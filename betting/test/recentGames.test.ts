import test from 'node:test';
import assert from 'node:assert/strict';
import { dedupeByCode } from '../src/lib/recentGames';

// 「最近玩过」的去重口径。纯函数,不碰数据库。
// 这一层解决的是「接着玩」,所以排序键是**最近一次投注时间**,不是次数 ——
// 玩了 100 把的老游戏不该压住昨天刚玩的新游戏。

const T = (iso: string) => new Date(iso);

test('同一个游戏只出现一次,取它最近的那一次', () => {
  const out = dedupeByCode([
    { code: 'dice', at: T('2026-07-26T10:00:00Z') },
    { code: 'dice', at: T('2026-07-26T12:00:00Z') },
    { code: 'dice', at: T('2026-07-26T08:00:00Z') },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].at.toISOString(), '2026-07-26T12:00:00.000Z');
});

test('整体按最近时间倒序', () => {
  const out = dedupeByCode([
    { code: 'plinko', at: T('2026-07-20T00:00:00Z') },
    { code: 'dice', at: T('2026-07-26T00:00:00Z') },
    { code: 'hk6', at: T('2026-07-24T00:00:00Z') },
  ]);
  assert.deepEqual(out.map((r) => r.code), ['dice', 'hk6', 'plinko']);
});

test('后来的记录即使排在数组后面,也要顶掉更早的时间', () => {
  // 三源是并行查出来再拼接的,拼接顺序**不代表时间顺序** ——
  // 如果实现写成「先到先得」,三方游戏(拼在自研之后)的新记录会被自研的旧记录压住。
  const out = dedupeByCode([
    { code: 'sugar-rush', at: T('2026-07-01T00:00:00Z') }, // 先入数组、时间更早
    { code: 'sugar-rush', at: T('2026-07-26T00:00:00Z') }, // 后入数组、时间更近
    { code: 'dice', at: T('2026-07-25T00:00:00Z') },
  ]);
  assert.deepEqual(out.map((r) => r.code), ['sugar-rush', 'dice'],
    '同码取最近一次的规则没生效 —— 三源拼接顺序被当成了时间顺序');
});

test('空输入返回空数组(调用方据此整层不渲染)', () => {
  assert.deepEqual(dedupeByCode([]), []);
});
