import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

// T104(2026-09-10,PO 拍板 A+C):返水规则页**切换定价模式自由,「阶梯 + 实时结算」改在保存时拦**,
// 页面与 tenant PUT 接口共用同一份判定 `rebateVenueSpec.realtimeVenuesBlockingTiered`。
//
// 为什么要源码守卫:这四件事 typecheck 与纯函数单测全都看不见 ——
//  ① 拦截挪回 `switchMode`(运营又切不过去了)· ② `save()` 先发请求再判(拦了个寂寞)·
//  ③ 接口另写一遍判定或忘了调(绕过页面就能存进「阶梯 + 实时」)· ④ 阶梯视图把结算方式画回灰字
//  (保存被拒了却改不了,只能切回矩阵去改,「切换自由」白做)。
// 每条都当场证伪过(两个方向),记录在 CHANGELOG 2026-09-10 T104 那条。

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
/** 去注释:说明里大量出现被断言的名字,不滤掉守卫会被自己的说明喂饱。 */
const code = (s: string) => s
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const CLIENT = 'src/app/admin/rebate-rules/RebateRulesClient.tsx';
const ROUTE = 'src/app/api/admin/tenant/route.ts';
const E2E = 'scripts/e2e-admin-adjust.ts';

test('T104 ① 切换自由:switchMode 里不再有弹窗与判定,两个方向都直接 setMode', () => {
  const src = code(read(CLIENT));
  const body = regionFrom(src, 'function switchMode(', '\n  }', 'T104 · switchMode 函数体');
  assert.match(body, /setMode\(next\)/, 'switchMode 不再切模式了');
  assert.doesNotMatch(body, /modal\.warning/, 'switchMode 里又弹窗拒绝切换了 —— 拦截应该在 save()');
  assert.doesNotMatch(body, /realtimeVenuesBlockingTiered/, 'switchMode 里又判「能不能切」了 —— 切换只改表单,判定应该在 save()');
  assert.doesNotMatch(body, /return;/, 'switchMode 里有提前 return —— 某个方向被拦住了');
});

test('T104 ② 保存时拦(页面):save() 里判「阶梯 + 实时行」,且拦截在 fetch 之前、不发请求', () => {
  const src = code(read(CLIENT));
  const body = regionFrom(src, 'async function save() {', '\n  }', 'T104 · save 函数体');
  const judge = body.indexOf('realtimeVenuesBlockingTiered({ settleMode: settle }, venueKeys)');
  const fetchAt = body.indexOf("fetch('/api/admin/tenant'");
  assert.ok(judge >= 0, 'save() 里没有调共用的那份判定(第二个参数必须是这一页列得出来的行 venueKeys)');
  assert.ok(fetchAt >= 0, 'save() 里找不到发请求那一行 —— 守卫失去目标');
  assert.ok(judge < fetchAt, '判定写在 fetch 之后 —— 请求已经发出去了才拦,拦了个寂寞');
  // 拦下之后必须**不发请求**:判定与 fetch 之间要有一次 return。
  const between = body.slice(judge, fetchAt);
  assert.match(between, /mode === 'tiered' && blockers\.length > 0/, '拦截条件不是「阶梯 + 有实时行」');
  assert.match(between, /modal\.warning/, '被拦时没有弹窗说明');
  assert.match(between, /blockers\.map\(\(k\) => <Tag/, '弹窗没有列出是哪几行 —— 运营不知道去改哪');
  assert.match(between, /return;/, '判定命中后没有 return —— 弹了窗请求照发');
});

test('T104 ③ 阶梯视图:结算方式仍是可编辑下拉 + 实时行橙色标记,一格元素数恒定;表格上方有 Alert', () => {
  const src = code(read(CLIENT));
  // 阶梯表要有结算方式这一列(此前只有矩阵表有;保存改在阶梯下拦之后,这一列在阶梯下不可少)。
  const tierCols = regionFrom(src, 'const tierColumns = [', '\n  ];', 'T104 · 阶梯表列定义');
  assert.match(tierCols, /settleCell\(r\)/, '阶梯表没有结算方式那一列 —— 保存被拒后运营在阶梯视图里改不了');
  const cell = regionFrom(src, 'const settleCell = (v: VenueOpt) =>', '\n  };', 'T104 · settleCell');
  assert.match(cell, /<Select/, '结算方式那一格不是下拉了');
  assert.doesNotMatch(cell, /阶梯只支持日结/, '阶梯视图又把结算方式画回不可改的灰字了');
  assert.doesNotMatch(cell, /mode === 'tiered'\s*\?\s*<Text/, '阶梯视图下走了一条「只显示文字」的分支');
  assert.match(cell, /<Tag color="orange"[^>]*>阶梯不支持实时/, '实时行没有橙色标记');
  // 一格元素数量不随数据变(admin-design):没标记的行要有同高的占位,而不是整个消失。
  assert.match(cell, /:\s*<span aria-hidden[^>]*height: 22/, '日结行没有占位 —— 实时行会比日结行高一截,行节奏乱');
  // 标记与 Alert 的判据来自同一个纯函数的返回,不在页面另数一遍。
  assert.match(src, /const tieredBlockers = useMemo\(\s*\(\) => \(mode === 'tiered' \? realtimeVenuesBlockingTiered\(\{ settleMode: settle \}, venueKeys\) : \[\]\)/,
    '阶梯下的实时行清单不是从共用判定算出来的');
  assert.match(src, /mode === 'tiered' && tieredBlockers\.length > 0 && \(\s*<Alert/, '阶梯 + 有实时行时表格上方没有 Alert');
  assert.match(src, /message=\{`\$\{tieredBlockers\.length\} 行还配着实时结算/, 'Alert 里的行数不是从判定返回的长度取的');
});

test('T104 ④ 保存时拦(接口):tenant PUT 的 rebate 写入块调同一份判定,非空时按合并后配置拒绝(DomainError → 400)', () => {
  const src = code(read(ROUTE));
  const block = regionFrom(src, 'if (d.rebate !== undefined) {\n      const rb = ', 'cfg.rebate = rb;', 'T104 · PUT rebate 写入块');
  assert.match(block, /realtimeVenuesBlockingTiered\(rb as RebateBlock, liveVenues\.map\(\(v\) => v\.key\)\)/,
    '接口没调共用判定,或第二个参数不是这一页列得出来的行(孤儿键会被当拦截项)');
  assert.doesNotMatch(block, /d\.rebate\.mode|d\.rebate\.settleMode/, '判的是提交的那一块而不是合并后的配置 —— 只提交 mode 的调用方会被放行');
  assert.doesNotMatch(block, /=== 'realtime'/, '接口另写了一遍判定 —— 页面与接口必须共用 rebateVenueSpec 那一份');
  assert.match(block, /throw new RebateTieredSettleError\(/, '判定非空时没有拒绝');
  assert.match(block, /\?\.name \?\? k/, '错误消息里列的是 key 不是场馆名');
  assert.match(src, /class RebateTieredSettleError extends DomainError \{\}/, '拒绝抛的不是 DomainError 子类 —— 会被当成 500「服务器错误」');
  // 2026-09-17:推广比例的场馆单独行也要这份清单(丢掉本站不存在的场馆 key),取数条件多了一个。
  assert.match(src, /const liveVenues = d\.rebate !== undefined \|\| touchesReferralRates \? await listVenues\(tenant\.id\) : \[\]/, '场馆行不是从 listVenues 取的');
});

test('T104 ⑤ 接口有行为断言:HTTP E2E 里有「阶梯 + 实时行 → 400 · 改日结 → 200」那一组', () => {
  const src = code(read(E2E));
  const grp = regionFrom(src, 'const tieredRealtime = {', "ok('返水规则", 'T104 · e2e-admin-adjust ⑨');
  assert.match(grp, /mode: 'tiered'/, '那一组没有提交阶梯模式');
  assert.match(grp, /assert\.equal\(blocked\.status, 400/, '没断言「阶梯 + 实时行 → 400」');
  assert.match(grp, /assert\.equal\(modeOnly\.status, 400/, '没断言「只提交 mode 也按合并后配置拦」');
  assert.match(grp, /assert\.equal\(allowed\.status, 200/, '没断言「改日结后 200」');
});
