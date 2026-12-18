import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTenantAlloc, type AllocDayInput, type TenantDayRow } from '../src/lib/cryptogameSettlement';

// 分租户成本分摊的月度计算(PRD 2026-08-06-provider-tenant-share)。
//
// 这是**成本侧**:平台为各租户付给游戏方多少。不是平台向租户收多少(那是另一套)。
// 四条判据全部来自 PRD 的验收标准,每条都对应一个"错了不会报错、只会算错钱"的形态。

const day = (p: Partial<AllocDayInput> & { settleDate: string }): AllocDayInput => ({
  oursGgrCents: 0n, revShareBp: 1500, pulled: true, tenants: [], ...p,
});
const t = (tenantId: string, ggrCents: bigint): TenantDayRow => ({
  tenantId, name: `租户${tenantId}`, slug: tenantId,
  turnoverCents: '0', payoutCents: '0', ggrCents: ggrCents.toString(), betCount: 1,
  orphanRefundCents: '0', unattributedCents: '0', lateRollbackCents: '0',
});
const RC = (payable: bigint | null, reason?: string) => ({
  payableCents: payable, ...(reason ? { insufficientReason: reason } : {}),
});

// ── ⚠️ 双重计数:PRD v4 专门堵的那个口子 ──────────────────────────────────

test('**超窗回滚只算一次** —— 日汇总那个桶不许再加一遍(加了金额直接翻倍)', () => {
  // 该租户当日 GGR=0,唯一的钱来自一笔超窗回滚(应付影响 -300)
  const days = [day({
    settleDate: '2026-08-01',
    // 日汇总里这笔回滚**也带着租户维度**(展示用)—— 正是这里最容易被加第二遍
    tenants: [{ ...t('A', 0n), lateRollbackCents: '2000' }],
  })];
  const r = computeTenantAlloc('2026-08', days, [{ tenantId: 'A', payableImpactCents: -300n }], RC(-300n));
  assert.equal(r.tenants[0].allocCents, -300n, '超窗回滚被数了两遍 —— 金额翻倍');
  assert.equal(r.roundingDiffCents, 0n, '总额与各租户之和对不上');
});

test('超窗回滚落在一个当月没有流水的租户上,也要出现(不能被丢掉)', () => {
  const r = computeTenantAlloc('2026-08', [], [{ tenantId: 'Z', payableImpactCents: -500n }], RC(-500n));
  assert.deepEqual(r.tenants.map((x) => x.tenantId), ['Z']);
  assert.equal(r.tenants[0].allocCents, -500n);
});

test('费率缺失的超窗回滚项跳过,不用默认率补(PRD §0.1③)', () => {
  const r = computeTenantAlloc('2026-08', [], [{ tenantId: 'A', payableImpactCents: null }], RC(null, '缺费率'));
  assert.equal(r.tenants.length, 0);
  assert.equal(r.periodTotalPayableCents, null);
  assert.equal(r.roundingDiffCents, null, '总额算不出来时舍入差必须是 null,不能是 0');
});

// ── 舍入差:显式列示,不摊给任何租户 ──────────────────────────────────────

test('**舍入差显式列出**,Σ各租户 + 舍入差 = 月账单总额', () => {
  // 两个租户各 333 分 × 15% = 49.95 → 各自 HALF_UP 到 50,合计 100;
  // 而账单是先汇总 666 × 15% = 99.9 → 100。这里构造一个真差一分的场景:
  const days = [day({ settleDate: '2026-08-01', tenants: [t('A', 333n), t('B', 333n)], revShareBp: 1500 })];
  const total = 100n; // 假设账单总额
  const r = computeTenantAlloc('2026-08', days, [], RC(total));
  const sum = r.tenants.reduce((s, x) => s + x.allocCents, 0n);
  assert.equal(sum, r.allocSumCents);
  assert.equal(sum + r.roundingDiffCents!, total, 'Σ各租户 + 舍入差 ≠ 总额 —— 这张表就没用了');
  // 每个租户的数都能自己复算出来(没被摊过)
  assert.equal(r.tenants[0].allocCents, 50n);
  assert.equal(r.tenants[1].allocCents, 50n);
});

// ── 缺口:绝不当 0 ────────────────────────────────────────────────────────

test('**拆不到租户的日子单列,绝不当 0 混进舍入差**', () => {
  const days = [
    day({ settleDate: '2026-08-01', tenants: [t('A', 10000n)], revShareBp: 1500 }), // 分摊 1500
    day({ settleDate: '2026-08-02', tenants: null, oursGgrCents: 50000n }),          // 缺口:上线前存档
  ];
  const r = computeTenantAlloc('2026-08', days, [], RC(9000n)); // 账单含那天,所以总额大得多
  assert.deepEqual(r.gapDays.map((g) => g.settleDate), ['2026-08-02']);
  assert.equal(r.gapDays[0].oursGgrCents, 50000n, '缺口那天的金额要带出来,让人看见窟窿多大');
  assert.equal(r.tenants[0].allocCents, 1500n, '缺口那天不该被算进任何租户');
  // ⚠️ **这条断言是本组的核心**(2026-08-06 实机撞出来的缺陷,当时这里断言的是 7500n):
  // 缺口日的成本在月账单总额里、却拆不到任何租户,残差天然含着它。不先扣掉就叫「舍入差」的话,
  // 表尾会显示 $75.00 而标签写着「舍入差」—— 一个窟窿顶着「可以忽略」四个字挂在那儿。
  assert.equal(r.gapCostCents, 7500n, '缺口日成本要单独算出来');
  assert.equal(r.roundingDiffCents, 0n, '舍入差必须是扣掉缺口日成本之后的残差');
});

test('**缺口日缺费率时,舍入差一律 null** —— 拆不开就不许叫舍入差', () => {
  const days = [
    day({ settleDate: '2026-08-01', tenants: [t('A', 10000n)], revShareBp: 1500 }),
    day({ settleDate: '2026-08-02', tenants: null, oursGgrCents: 50000n, revShareBp: null }),
  ];
  const r = computeTenantAlloc('2026-08', days, [], RC(9000n));
  assert.equal(r.gapCostCents, null);
  assert.equal(r.roundingDiffCents, null, '算不出缺口成本时,剩下的残差里混着窟窿,不能标成舍入差');
  assert.equal(r.gapDays[0].costCents, null, '逐日也要标出「这天成本算不出」,不许显示成 0');
});

test('没有缺口时,舍入差就是真的舍入差(不许被上面那条改动误伤)', () => {
  const days = [day({ settleDate: '2026-08-01', tenants: [t('A', 333n), t('B', 333n)], revShareBp: 1500 })];
  const r = computeTenantAlloc('2026-08', days, [], RC(100n));
  assert.equal(r.gapCostCents, 0n);
  assert.equal(r.roundingDiffCents, 100n - r.allocSumCents);
});

test('缺口只算「拉到过对方单」的日子(没拉到的本来就没账,不是窟窿)', () => {
  const days = [day({ settleDate: '2026-08-03', tenants: null, oursGgrCents: 999n, pulled: false })];
  const r = computeTenantAlloc('2026-08', days, [], RC(0n));
  assert.deepEqual(r.gapDays, []);
});

// ── 负 GGR ────────────────────────────────────────────────────────────────

test('**负 GGR 的租户照实为负,不夹取到 0**(夹了会打破 Σ = 总额)', () => {
  const days = [day({ settleDate: '2026-08-01', tenants: [t('A', 10000n), t('B', -4000n)], revShareBp: 1500 })];
  const r = computeTenantAlloc('2026-08', days, [], RC(900n));
  const b = r.tenants.find((x) => x.tenantId === 'B')!;
  assert.equal(b.ggrCents, -4000n);
  assert.equal(b.allocCents, -600n, '负 GGR 的分摊额该是负数(该月这个租户冲抵成本)');
  assert.equal(r.allocSumCents, 900n);
  assert.equal(r.roundingDiffCents, 0n);
});

// ── 其余口径 ──────────────────────────────────────────────────────────────

test('费率按日取:同一租户跨两天不同费率,分别算完再求和', () => {
  const days = [
    day({ settleDate: '2026-08-01', tenants: [t('A', 10000n)], revShareBp: 1000 }), // 1000
    day({ settleDate: '2026-08-02', tenants: [t('A', 10000n)], revShareBp: 2000 }), // 2000
  ];
  const r = computeTenantAlloc('2026-08', days, [], RC(3000n));
  assert.equal(r.tenants[0].allocCents, 3000n, '费率没按日取 —— 先汇总再乘一个率会得出别的数');
  assert.deepEqual(r.ratesUsed, [
    { settleDate: '2026-08-01', revShareBp: 1000 },
    { settleDate: '2026-08-02', revShareBp: 2000 },
  ], 'ratesUsed 是复算的依据,必须逐日留痕');
});

test('租户名取当月**最后一次**快照(改名后历史月份仍显示当时的名字)', () => {
  const days = [
    day({ settleDate: '2026-08-01', tenants: [{ ...t('A', 100n), name: '旧名' }] }),
    day({ settleDate: '2026-08-02', tenants: [{ ...t('A', 100n), name: '新名' }] }),
  ];
  const r = computeTenantAlloc('2026-08', days, [], RC(30n));
  assert.equal(r.tenants[0].name, '新名');
});

test('缺费率的日子:GGR 照常累计(要看得见),但分摊额不加', () => {
  const days = [day({ settleDate: '2026-08-01', tenants: [t('A', 10000n)], revShareBp: null })];
  const r = computeTenantAlloc('2026-08', days, [], RC(null, '有 1 天缺分成率'));
  assert.equal(r.tenants[0].ggrCents, 10000n);
  assert.equal(r.tenants[0].allocCents, 0n, '缺费率却算出了分摊额 —— 用默认率补是禁止的');
  assert.equal(r.insufficientReason, '有 1 天缺分成率');
});

test('按 GGR 倒序,零交易租户不出现', () => {
  const days = [day({ settleDate: '2026-08-01', tenants: [t('A', 100n), t('B', 900n)] })];
  const r = computeTenantAlloc('2026-08', days, [], RC(150n));
  assert.deepEqual(r.tenants.map((x) => x.tenantId), ['B', 'A']);
});
