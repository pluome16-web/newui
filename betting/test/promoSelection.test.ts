import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectDepositCampaigns, grantsOncePerUser, type DepositCandidate } from '../src/lib/promoSelection';

// 充值活动**选择逻辑**的行为基线(阶段 2a A1)。与 promoFormulas.test.ts 同性质:
// 这里的断言固化的是重构前 campaigns.ts 的既有行为,2a 的 L3 规则选择器要对着
// 同一组 fixture 断言等价(PRD §3.6 第 2 层「顺序层」)。改期望值 = 改产品行为。

const AT = new Date('2026-07-22T12:00:00Z');

const camp = (id: string, over: Partial<DepositCandidate> = {}): DepositCandidate => ({
  id,
  depositScope: 'EVERY', rewardMode: 'PERCENT', matchPercent: 50, maxBonusCents: null,
  wageringMultiplier: 3, wageringBasis: 'BONUS',
  startsAt: null, endsAt: null, minDepositCents: null,
  budgetCents: null, grantedCents: 0n, hasPriorGrant: false,
  ...over,
});

const run = (candidates: DepositCandidate[], over: { depositCents?: bigint; depositIndex?: number; asOf?: Date } = {}) =>
  selectDepositCampaigns({
    candidates, depositCents: over.depositCents ?? 10_000n,
    depositIndex: over.depositIndex ?? 1, asOf: over.asOf ?? AT,
  });

// ── P0-1:预算耗尽的高优先级活动**不得吞掉**低优先级 ────────────────────────
// 这是整个文件里最重要的一条。PRD §3.4a 写「命中第一条即停」,而真实语义是
// 「第一条**发得出来的**」—— 若 L3 实现成「取 priority 最高的匹配规则 → 执行」,
// 预算跑满那天玩家就从「拿到次优活动奖金」变成「什么都没有」,且静默。
test('P0-1: 预算耗尽的高优先级活动是 continue 而非终止,低优先级照常入选', () => {
  const r = run([
    camp('high', { budgetCents: 1_000n, grantedCents: 1_000n }), // 预算已满
    camp('low'),
  ]);
  assert.deepEqual(r.viable.map((v) => v.campaignId), ['low'], '低优先级必须仍然可发');
  assert.deepEqual(r.skipped, [{ campaignId: 'high', reason: 'budget-exhausted' }]);
});

test('P0-1 反向:预算够时仍按顺序,高优先级在前', () => {
  const r = run([camp('high'), camp('low')]);
  assert.deepEqual(r.viable.map((v) => v.campaignId), ['high', 'low'], 'viable 保序 = priority 序');
});

test('预算刚好够 / 差一分', () => {
  // 10000 × 50% = 5000
  assert.equal(run([camp('a', { budgetCents: 5_000n, grantedCents: 0n })]).viable.length, 1, '恰好用完可发');
  assert.equal(run([camp('a', { budgetCents: 4_999n, grantedCents: 0n })]).viable.length, 0, '差一分即跳过');
});

// ── 四个 depositScope ──────────────────────────────────────────────────────
test('ACCOUNT_FIRST: 只在首笔充值命中', () => {
  const c = [camp('a', { depositScope: 'ACCOUNT_FIRST' })];
  assert.equal(run(c, { depositIndex: 1 }).viable.length, 1);
  const second = run(c, { depositIndex: 2 });
  assert.equal(second.viable.length, 0);
  assert.equal(second.skipped[0].reason, 'not-account-first');
});

test('CAMPAIGN_FIRST: 不看笔序,只看本活动是否已发过', () => {
  const c = (hasPriorGrant: boolean) => [camp('a', { depositScope: 'CAMPAIGN_FIRST', hasPriorGrant })];
  assert.equal(run(c(false), { depositIndex: 5 }).viable.length, 1, '第 5 笔也能拿活动内首充');
  assert.equal(run(c(true), { depositIndex: 5 }).skipped[0].reason, 'already-granted');
});

test('EVERY: 每笔都发,已发过不影响(按笔去重靠唯一约束)', () => {
  const r = run([camp('a', { depositScope: 'EVERY', hasPriorGrant: true })], { depositIndex: 9 });
  assert.equal(r.viable.length, 1, 'EVERY 不看 hasPriorGrant');
});

test('FIRST_N: 按笔序取 ladder 档位,超出长度归 0', () => {
  const c = [camp('a', { depositScope: 'FIRST_N', ladder: [50, 30], hasPriorGrant: true })];
  assert.equal(run(c, { depositIndex: 1 }).viable[0].amountCents, 5_000n);
  assert.equal(run(c, { depositIndex: 2 }).viable[0].amountCents, 3_000n);
  const beyond = run(c, { depositIndex: 3 });
  assert.equal(beyond.viable.length, 0);
  assert.equal(beyond.skipped[0].reason, 'zero-amount', '超出 ladder 是「算出 0」,不是独立的限次判据');
});

// ── 时间窗(asOf 口径,P7)────────────────────────────────────────────────
test('时间窗按 asOf 判,不按此刻', () => {
  const past = new Date('2026-07-01T00:00:00Z');
  const future = new Date('2026-08-01T00:00:00Z');
  assert.equal(run([camp('a', { startsAt: future })]).skipped[0].reason, 'not-started');
  assert.equal(run([camp('a', { endsAt: past })]).skipped[0].reason, 'ended');
  // 同一条活动,用「当时」的 asOf 判就命中 —— 补漏旧充值依赖这个语义
  assert.equal(run([camp('a', { endsAt: past })], { asOf: new Date('2026-06-30T00:00:00Z') }).viable.length, 1);
});

test('边界:asOf 恰等于 startsAt / endsAt 都算在窗内', () => {
  assert.equal(run([camp('a', { startsAt: AT })]).viable.length, 1);
  assert.equal(run([camp('a', { endsAt: AT })]).viable.length, 1);
});

// ── 其余跳过原因 ───────────────────────────────────────────────────────────
test('最低充值额门槛', () => {
  assert.equal(run([camp('a', { minDepositCents: 20_000n })]).skipped[0].reason, 'below-min');
  assert.equal(run([camp('a', { minDepositCents: 10_000n })]).viable.length, 1, '等于门槛即达标');
});

test('金额算出 0(0% / 无命中档位)', () => {
  assert.equal(run([camp('a', { matchPercent: 0 })]).skipped[0].reason, 'zero-amount');
  assert.equal(run([camp('a', { rewardMode: 'TIERED', tiers: [{ minCents: 50_000, bonusCents: 9_999 }] })]).skipped[0].reason, 'zero-amount');
});

test('空候选 / 全部跳过', () => {
  assert.deepEqual(run([]), { viable: [], skipped: [] });
  const all = run([camp('a', { minDepositCents: 99_999n }), camp('b', { matchPercent: 0 })]);
  assert.equal(all.viable.length, 0);
  assert.deepEqual(all.skipped.map((s) => s.reason), ['below-min', 'zero-amount'], '每条都要报出原因,不能静默消失');
});

// ── 打码要求随金额公式走 ───────────────────────────────────────────────────
test('wageringRequiredCents 三种 basis', () => {
  assert.equal(run([camp('a')]).viable[0].wageringRequiredCents, 15_000n, 'BONUS: 5000 × 3');
  assert.equal(run([camp('a', { wageringBasis: 'DEPOSIT' })]).viable[0].wageringRequiredCents, 30_000n, 'DEPOSIT: 10000 × 3');
  assert.equal(run([camp('a', { wageringBasis: 'DEPOSIT_PLUS_BONUS' })]).viable[0].wageringRequiredCents, 45_000n, '(10000+5000) × 3');
});

// ── 去重档位判据本身 ───────────────────────────────────────────────────────
test('grantsOncePerUser: 只有 ACCOUNT_FIRST / CAMPAIGN_FIRST 是每人一次', () => {
  assert.equal(grantsOncePerUser('ACCOUNT_FIRST'), true);
  assert.equal(grantsOncePerUser('CAMPAIGN_FIRST'), true);
  assert.equal(grantsOncePerUser('EVERY'), false);
  assert.equal(grantsOncePerUser('FIRST_N'), false);
  assert.equal(grantsOncePerUser(null), true, 'scope 缺失按保守侧(每人一次)处理');
});
