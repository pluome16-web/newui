import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkinDayKey, isSameCheckinDay, isPrevCheckinDay, nextRewardDay } from '../src/lib/checkinDays';
import { regionFrom } from './sliceAt';

// 签到日界(ADR-42 批三)。这里钉的是**连续天数的正确性** ——
// 天数决定发多少钱(第 7 天是第 1 天的 8 倍),而它完全由这两条判据算出来。
//
// 每条用例都跑在多个时区上:只测服务器所在的那一个,等于「在唯一一台机器上成立」。
const TZS = [
  { off: 480, name: 'UTC+8 北京' },
  { off: 0, name: 'UTC' },
  { off: -300, name: 'UTC-5 纽约冬令' },
  { off: 330, name: 'UTC+5:30 印度(半小时偏移)' },
];

const at = (iso: string) => new Date(iso);

test('日键格式是标准 `YYYY-MM-DD`(1 基月)—— 旧实现是 0 基的 `2026-7-12`', () => {
  assert.equal(checkinDayKey(at('2026-08-12T04:00:00Z'), 480), '2026-08-12');
  assert.match(checkinDayKey(at('2026-01-05T04:00:00Z'), 480), /^\d{4}-\d{2}-\d{2}$/);
});

test('**同一租户日内的任意两个时刻都算同一天**(逐 15 分钟扫一整天)', () => {
  for (const { off, name } of TZS) {
    // 从租户钟的 00:00 起,整天每 15 分钟取一个点,全都必须与 00:05 同日。
    const dayStartUtc = at('2026-08-12T00:00:00Z').getTime() - off * 60_000;
    const ref = new Date(dayStartUtc + 5 * 60_000);
    for (let m = 0; m < 24 * 60; m += 15) {
      const t = new Date(dayStartUtc + m * 60_000);
      assert.ok(isSameCheckinDay(t, ref, off), `${name}:租户钟 +${m} 分钟处被判成了另一天`);
    }
    // 而下一天的第一分钟必须不是同一天(边界必须真的在那儿)。
    assert.ok(!isSameCheckinDay(new Date(dayStartUtc + 24 * 60 * 60_000), ref, off), `${name}:跨日界没有断开`);
  }
});

test('**「昨天」必须按租户钟算** —— 服务器钟减一天在某些时刻会算错', () => {
  for (const { off, name } of TZS) {
    const dayStartUtc = at('2026-08-12T00:00:00Z').getTime() - off * 60_000; // 租户钟 08-12 00:00
    const now = new Date(dayStartUtc + 10 * 3_600_000); // 租户钟 10:00
    // 昨天的任意时刻 → true
    for (const h of [0, 1, 12, 23]) {
      const prev = new Date(dayStartUtc - 86_400_000 + h * 3_600_000);
      assert.ok(isPrevCheckinDay(prev, now, off), `${name}:昨天 ${h} 点没被认成昨天`);
    }
    // 今天 → false(今天不是昨天)
    assert.ok(!isPrevCheckinDay(new Date(dayStartUtc + 60_000), now, off), `${name}:今天被当成了昨天`);
    // 前天 → false(断签,连续要归 1)
    assert.ok(!isPrevCheckinDay(new Date(dayStartUtc - 2 * 86_400_000 + 3_600_000), now, off), `${name}:前天被当成了昨天`);
  }
});

test('**连续 30 天逐日签到,连续天数一路不断**(每个时区)', () => {
  // 这是玩家真实感受到的东西:每天签一次,streak 必须 1→2→…→30。
  // 判据写错的表现不是报错,是「越连越掉」——所以直接模拟一遍。
  for (const { off, name } of TZS) {
    const base = at('2026-06-01T00:00:00Z').getTime() - off * 60_000; // 租户钟 06-01 00:00
    let streak = 0;
    let last: Date | null = null;
    for (let d = 0; d < 30; d++) {
      // 每天在租户钟的不同钟点签(模拟真实玩家:有时早上、有时深夜)
      const hour = [9, 23, 0, 14, 20][d % 5];
      const now = new Date(base + d * 86_400_000 + hour * 3_600_000);
      streak = last && isPrevCheckinDay(last, now, off) ? streak + 1 : 1;
      last = now;
    }
    assert.equal(streak, 30, `${name}:连签 30 天后 streak 应为 30,实际 ${streak}`);
  }
});

test('**换个时区必须得到不同的日键** —— 否则时区参数没真正参与运算', () => {
  // 2026-08-12T02:00Z:北京 12 日 10:00,纽约 11 日 21:00。
  assert.equal(checkinDayKey(at('2026-08-12T02:00:00Z'), 480), '2026-08-12');
  assert.equal(checkinDayKey(at('2026-08-12T02:00:00Z'), -300), '2026-08-11');
});

test('半小时偏移的时区也要对(印度 UTC+5:30)—— 整点采样会掩盖这类错误', () => {
  // 印度钟 08-12 00:15 = UTC 08-11 18:45
  assert.equal(checkinDayKey(at('2026-08-11T18:45:00Z'), 330), '2026-08-12');
  // 印度钟 08-11 23:45 = UTC 08-11 18:15 —— 只差半小时,必须是前一天
  assert.equal(checkinDayKey(at('2026-08-11T18:15:00Z'), 330), '2026-08-11');
});

// ── 奖励档:下一次签到落在第几档 ────────────────────────────────────────────
// 2026-08-14 由 ai-support 侧字段对账查出的缺陷。这一组是**行为断言**,不是 grep:
// 原来的写法类型对、字段在、注释也写着「下一次」,只有喂真实取值跑一遍才看得出来。

test('**今天已签 → 下一次是明天,连签数要 +1**(就是漏掉这个 +1 的那条缺陷)', () => {
  // 连签 3 天且今天已领:下一次落在第 4 档。返回 3 = 把「当前这一档」当成了「下一次」。
  assert.equal(nextRewardDay(3, true, false), 4,
    '返回 3 的话,AI 会对连签 3 天的玩家播报第 3 天的奖励,而签到页上第 4 天写着另一个数');
  assert.equal(nextRewardDay(1, true, false), 2);
});

test('**今天没签、昨天签了 → 同样 +1**(这一支一直是对的,钉住防止改坏)', () => {
  assert.equal(nextRewardDay(3, false, true), 4);
  assert.equal(nextRewardDay(0, false, true), 1);
});

test('**断签 / 从没签过 → 回到第 1 档**', () => {
  assert.equal(nextRewardDay(5, false, false), 1, '断签了还接着往上爬 = 白送钱');
  assert.equal(nextRewardDay(0, false, false), 1);
});

test('**满 7 之后停在 7,不回卷也不越界**', () => {
  // 第 7 天是第 1 天的 8 倍,越界会取到 `schedule[7]`(undefined)→ 播报 0.00。
  assert.equal(nextRewardDay(7, true, false), 7);
  assert.equal(nextRewardDay(20, true, false), 7);
  assert.equal(nextRewardDay(6, true, false), 7);
});

test('**档位恒在 1..7**,可以直接当 `schedule[day-1]` 的下标', () => {
  for (let s = 0; s <= 30; s++) {
    for (const today of [true, false]) {
      for (const yday of [true, false]) {
        const d = nextRewardDay(s, today, yday);
        assert.ok(d >= 1 && d <= 7, `连签 ${s} / ${today} / ${yday} 算出 ${d},会把下标打飞`);
        assert.equal(d, Math.trunc(d));
      }
    }
  }
});

test('接线:`getCheckinStatus` 必须调 `nextRewardDay`,不许在原地重算', () => {
  // 纯函数写对、调用点接错,故障形态一模一样(纪律 ②⁗)。
  const src = readFileSync(new URL('../src/lib/checkin.ts', import.meta.url), 'utf8');
  assert.ok(src.length > 2000, '没读到 checkin.ts —— 守卫在空转');
  const fn = regionFrom(src, 'export async function getCheckinStatus', '\nexport interface CheckinResult',
    'checkin.ts 的 getCheckinStatus');
  assert.match(fn, /nextDay = nextRewardDay\(/,
    'nextDay 必须由 nextRewardDay 算 —— 内联回去的话这一组断言全都守不到它');

  // **负向断言必须先滤掉注释**(纪律 ②′/②ʸ):装这条守卫时它当场红了,
  // 而红的原因是同一个函数里的**勘误注释**原样引用了 `nextStreak` 这个旧名字 ——
  // 扫描器分不出「这段代码在算连签数」和「这段注释在说明它曾经这么算」。
  // 删注释不是办法:下一个人只会看到新写法,不知道旧的错在哪。
  const code = fn.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(code.includes('nextRewardDay'), '滤完注释连调用都没了 —— 过滤器写坏了');
  assert.ok(!/nextStreak/.test(code),
    '代码里出现 nextStreak 说明那段自己算连签数的旧逻辑回来了(注释提它不算)');
});
