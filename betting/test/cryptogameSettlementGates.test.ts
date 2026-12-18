import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 签核(DRAFT→CONFIRMED)的**两道前置闸** + 冻结快照。
//
// 这三件事都改不了「算出来的数」,只改「什么时候允许把它定格成凭据」——
// 纯函数测不到,而它们错了的形态都是**静默的**:签了一个还会变/算不出来的数,
// 或者签完之后数字自己变了。所以钉在源码结构上。

const strip = (f: string) =>
  readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const body = () => {
  const s = strip('src/lib/cryptogameSettlement.ts');
  const i = s.indexOf('export async function markSettlementStatus');
  assert.ok(i >= 0, '没找到 markSettlementStatus —— 判据已经不对了,下面的断言在空转');
  return s.slice(i, s.indexOf('\n}\n', i));
};

test('闸① 对方未定版不许签核(既有,不许被本批改掉)', () => {
  assert.match(body(), /if \(!row\.theirFrozen\)/,
    '「对方未定版不许签核」那道闸没了 —— 签的会是一个每次查询都可能变的数');
});

test('**闸② 我方算不出应付额不许签核**(2026-08-06 成本分摊批加)', () => {
  const b = body();
  assert.match(b, /periodTotalPayableCents === null/,
    '缺「我方算不出来就拦住」—— 会冻结一个空快照,而签一个算不出来的数和签一个还会变的数一样糟');
  assert.match(b, /insufficientReason/, '报错没带原因 —— 运营不知道是缺天数还是缺费率');
  // 只拦签核那一步:PAID 是执行动作,此时应付额早已定
  assert.match(b, /next === 'CONFIRMED'/, '闸没有限定在 DRAFT→CONFIRMED 那一步');
});

test('**签核时同事务写冻结快照**(不冻结的话签过字的数会自己变)', () => {
  const b = body();
  assert.match(b, /tenantAllocSnapshot: snapshotOf\(/,
    '没写快照 —— 每小时的任务会持续重算我方侧,签过字的数字会自己变,凭据就没价值了');
  assert.match(b, /confirmedAt: new Date\(\), tenantAllocSnapshot/,
    '快照没跟 confirmedAt 在同一次 update 里 —— 两者必须同时落');
});

test('**缺口不拦签核,但必须留痕**(硬拦会把中途部署的月份永久锁死)', () => {
  const b = body();
  assert.doesNotMatch(b, /gapDays\.length\s*>\s*0[\s\S]{0,80}throw/,
    '有缺口就拒签 —— 那道闸配上「只能前进 + 无解冻」会把月份永久锁死且无补救入口');
  assert.match(b, /gapDays: alloc\?\.gapDays\.length/,
    '缺口天数没返回给调用方 —— 放行却不留痕就成了静默');
});

test('审计里必须能看到签的是哪一份(租户数 + 缺口天数)', () => {
  const route = strip('src/app/api/admin/provider-settlement/route.ts');
  const audit = route.slice(route.indexOf('writeAudit'));
  assert.match(audit, /tenantCount: moved\.tenantCount/, '审计没记租户数');
  assert.match(audit, /gapDays: moved\.gapDays/, '审计没记缺口天数 —— 事后无法证明签的就是这一份');
});

test('状态只能前进(结算凭据不许被回退抹掉)', () => {
  assert.match(body(), /order\[next\] <= order\[row\.status\]/, '「只能前进」的判据没了');
});
