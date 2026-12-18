import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TZ_OPTIONS, isValidTzOffsetMin, tzOptionOf, tzPreviewAt, tzCities,
} from '../src/lib/tenantTimezone';

// 时区**治理**判定的单测。判定层在 `reportWindow`/`cashbackPeriods`,这里只钉「能选什么」。
//
// 【已退役 2026-08-14】原本还有 5 条钉 `tzChangeVerdict` 的用例(值没变不算改 / 未充值可改但要警告 /
// 首充后租户改不动 / 平台可强改 / 非法值拒绝)。用户拍板**建租户时定死、此后谁都不能改**之后,
// 那个判定整体删除,这 5 条也跟着删 —— 「什么时候允许改」不再是一个有答案的问题。
// 现在守这条不变量的是 `serverClockDay.test.ts` 的「唯一写入点」那组:扫全仓,
// 除建租户外任何地方写 `cfg.timezone` 都会红。**行为守卫搬了家,不是没了。**

test('可选清单是真实时区,且默认 UTC+8 在里面', () => {
  assert.ok(TZ_OPTIONS.length >= 30, `只有 ${TZ_OPTIONS.length} 个选项 —— 清单塌了`);
  assert.ok(TZ_OPTIONS.some((o) => o.minutes === 480), '默认 UTC+8 不在清单里,运营选不回默认值');
  // 每个偏移都必须是 15 分钟的整数倍(真实时区的最小粒度是 :15,如 UTC+5:45)
  for (const o of TZ_OPTIONS) {
    // `Math.abs`:JS 里 `-660 % 15` 是 `-0`,而 `assert.equal(-0, 0)` 严格等于不成立。
    assert.equal(Math.abs(o.minutes % 15), 0, `${o.label} 的偏移 ${o.minutes} 不是 15 的倍数 —— 不是真实时区`);
    assert.ok(o.hint.length > 0, `${o.label} 没有城市样例 —— 光看 UTC+7 运营不一定知道是不是自己要的`);
  }
  // 不许有重复偏移(下拉里出现两个 UTC+8 会让人以为它们不一样)
  assert.equal(new Set(TZ_OPTIONS.map((o) => o.minutes)).size, TZ_OPTIONS.length, '清单里有重复偏移');
});

test('**「8」这种手滑值必须被判非法** —— 它在 zod 的区间内,却会让全站日界偏 8 分钟', () => {
  // 这是把输入框从"填空"改成"选择"的**原因**:合法区间有 1561 个整数,真时区只有 33 个。
  assert.equal(isValidTzOffsetMin(8), false, '写成小时数的 8 被当成了合法时区');
  assert.equal(isValidTzOffsetMin(-5), false);
  assert.equal(isValidTzOffsetMin(481), false);
  assert.equal(isValidTzOffsetMin(480.5), false);
  assert.equal(isValidTzOffsetMin('480'), false, '字符串不该被当成合法值');
  assert.equal(isValidTzOffsetMin(480), true);
  assert.equal(isValidTzOffsetMin(0), true, 'UTC+0 是合法值(平台后台就用它)');
  assert.equal(isValidTzOffsetMin(345), true, 'UTC+5:45(加德满都)是真实时区');
  assert.equal(isValidTzOffsetMin(-210), true, 'UTC-3:30(纽芬兰)是真实时区');
});

test('存量脏值能被识别出来,而不是假装它合法', () => {
  assert.equal(tzOptionOf(480)?.label, 'UTC+8');
  assert.equal(tzOptionOf(8), null, '脏值应返回 null,让调用方能显示「当前值不是标准时区」');
});

test('选择器预览按所选时区算,不是按服务器钟', () => {
  const at = new Date('2026-08-12T16:30:00Z');
  assert.equal(tzPreviewAt(at, 480), '2026-08-13 00:30', 'UTC+8 已经是第二天了');
  assert.equal(tzPreviewAt(at, 0), '2026-08-12 16:30');
  assert.equal(tzPreviewAt(at, -300), '2026-08-12 11:30');
  assert.equal(tzPreviewAt(at, 330), '2026-08-12 22:00', 'UTC+5:30 的半小时偏移');
});

test('**城市样例回显时要去掉「(默认)」** —— 那是下拉框的提示,不是"这个渠道在吃默认"', () => {
  // 实机撞到的:平台渠道档案显示「UTC+8 · 北京 · 新加坡 · 马尼拉(默认)」,
  // 而那个渠道**明明选过** 480 —— 挨着状态标签看,像是在说它没选过。
  assert.equal(tzCities(480), '北京 · 新加坡 · 马尼拉', '「(默认)」没被去掉');
  assert.equal(tzCities(345), '加德满都', '不带「(默认)」的样例不该被改动');
  assert.equal(tzCities(8), '', '脏值没有城市样例,返回空串(调用方按空处理,不显示一段假信息)');
  // 清单里所有样例都不许在回显里带出「默认」二字 —— 将来给别的时区加这个后缀时,
  // 只改清单不改这里,这条会红。
  for (const o of TZ_OPTIONS) {
    assert.doesNotMatch(tzCities(o.minutes), /默认/, `${o.label} 的回显样例里还留着「默认」`);
  }
});
