import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allocFromSnapshot } from '../src/lib/cryptogameSettlement';

// 冻结快照的**读回来**这一半(2026-08-07)。
//
// 背景:快照在 2026-08-06 就开始写了,schema 注释也写着「此后页面读它、不再实时重算」,
// 但**全仓没有任何读取方** —— 页面一直实时算,签过字的数仍会随每小时的重算而变。
// 这是「有字段、有写入、没人读」的形态,typecheck 与单测都看不见。
// 所以本组两个方向都钉:① 逆运算认得出自己写出去的东西;② 路由真的走了带快照分支的入口。

const SNAP = {
  computedAt: '2026-08-06T12:00:00.000Z',
  period: '2026-07',
  allocSumCents: '3900',
  periodTotalPayableCents: '78900',
  roundingDiffCents: '0',
  gapCostCents: '75000',
  tenants: [
    { tenantId: 't1', name: '甲品牌', slug: 'A', ggrCents: '33666', allocCents: '5050' },
    { tenantId: 't2', name: '乙品牌', slug: 'B', ggrCents: '-7667', allocCents: '-1150' },
  ],
  ratesUsed: [{ settleDate: '2026-07-01', revShareBp: 1500 }],
  gapDays: [{ settleDate: '2026-07-12', oursGgrCents: '500000', costCents: '75000' }],
};

test('**快照能被完整还原**(金额回到 BigInt,负数保号)', () => {
  const a = allocFromSnapshot(SNAP)!;
  assert.ok(a, '认不出自己写出去的形状 = 冻结凭据读不回来');
  assert.equal(a.period, '2026-07');
  assert.equal(a.allocSumCents, 3900n);
  assert.equal(a.periodTotalPayableCents, 78900n);
  assert.equal(a.gapCostCents, 75000n);
  assert.equal(a.tenants[1].allocCents, -1150n, '负分摊额必须保号');
  assert.equal(a.gapDays[0].costCents, 75000n);
  assert.equal(a.frozenAt, '2026-08-06T12:00:00.000Z');
});

test('**四类行相加 = 月账单总额**(还原之后这条不变量仍要成立)', () => {
  const a = allocFromSnapshot(SNAP)!;
  const gap = a.gapCostCents ?? 0n;
  assert.equal(a.allocSumCents + gap + (a.roundingDiffCents ?? 0n), a.periodTotalPayableCents);
});

test('老快照没存合计时,由各租户求和补出来(绝不给 0)', () => {
  const { allocSumCents: _drop, ...old } = SNAP;
  const a = allocFromSnapshot(old)!;
  assert.equal(a.allocSumCents, 5050n + -1150n, '给 0 会让表尾凭空对不平');
});

test('认不出来就返回 null,绝不半懂半猜地还原凭据', () => {
  assert.equal(allocFromSnapshot(null), null);
  assert.equal(allocFromSnapshot({ period: '2026-07' }), null, '缺 tenants');
  assert.equal(allocFromSnapshot({ ...SNAP, tenants: [{ tenantId: 't1', ggrCents: 'x', allocCents: '1' }] }), null, '金额不是整数串');
});

// ── 接线(纯函数测试看不见「页面到底调了谁」,②⁗)──────────────────────────
test('**结算路由必须调 allocForPeriod,不许直接调实时的那个**', () => {
  const src = readFileSync('src/app/api/admin/provider-settlement/route.ts', 'utf8')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(src, /allocForPeriod\(/, '路由没走带冻结快照的入口');
  assert.doesNotMatch(src, /await\s+tenantAllocForPeriod\(/, '路由直接调了实时算的那个 —— 签过字的数会自己变');
});

test('**快照字段必须有读取方**(死配置面守卫)', () => {
  const svc = readFileSync('src/lib/cryptogameSettlement.ts', 'utf8');
  const reads = svc.split('\n').filter((l) => l.includes('tenantAllocSnapshot') && /select|snap|read/i.test(l));
  assert.ok(reads.length >= 1, 'tenantAllocSnapshot 只有写入没有读取 —— 冻结凭据白写');
});

// ── 冻结恒定性:什么算「对方动了已冻结的日单」(2026-08-07 补齐比对面)────────
import { isTampered, type FrozenCols } from '../src/lib/cryptogameSettlement';

const base: FrozenCols = {
  version: 1, frozen: true, statementId: 'stmt_x_20260701',
  generatedAt: new Date('2026-07-02T00:05:00.000Z'), revShareBp: 1500,
  theirGgrCents: 100000n, theirTurnoverCents: 500000n, theirPayoutCents: 400000n, providerShareCents: 15000n,
};

test('**改费率不改金额 = 违约**(本组的核心:原来这条判不出来)', () => {
  assert.equal(isTampered(base, { ...base, revShareBp: 1800 }), true,
    '费率是月度复算的乘数,改了它就是改了我方应付多少,却零信号');
});

test('改单号 / 改冻结标志 / 改出单时刻,都算违约', () => {
  assert.equal(isTampered(base, { ...base, statementId: 'stmt_x_other' }), true);
  assert.equal(isTampered(base, { ...base, frozen: false }), true);
  assert.equal(isTampered(base, { ...base, generatedAt: new Date('2026-07-03T00:00:00.000Z') }), true);
});

test('金额变了照旧算违约(原有四项不许被这次改动弄丢)', () => {
  assert.equal(isTampered(base, { ...base, theirGgrCents: 100001n }), true);
  assert.equal(isTampered(base, { ...base, providerShareCents: 1n }), true);
});

test('**更高版本号是正常修正版,不是违约**(误报会让红旗失去意义)', () => {
  assert.equal(isTampered(base, { ...base, version: 2, revShareBp: 1800, theirGgrCents: 9n }), false);
});

test('没存档过 / 对方没标冻结 → 不判违约', () => {
  assert.equal(isTampered(null, base), false);
  assert.equal(isTampered({ ...base, frozen: false }, base), false, '过去日还没冻结,内容本来就会变');
});

test('内容完全一致 → 不违约(正常的不许红)', () => {
  assert.equal(isTampered(base, { ...base }), false);
});
