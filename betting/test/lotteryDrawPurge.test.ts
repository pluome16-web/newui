import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PURGE_TENANT_SLUG, PURGE_LOTTERY_CODE, PURGE_ISSUES, KEPT_TABLES, COUNTED_TABLES,
  decidePurge, checkCounts, fmtCents,
  type PurgeFacts, type CountSnapshot,
} from '../scripts/lotteryDrawPurgeSpec';

// 线上 test1 六合彩测试期次删除的判定口径(PRD 2026-09-13-lottery-test1-draw-purge §3.2 / §3.3)。
// 行为断言,不是 grep 源码(纪律 ②ˣ)。每条拒绝用例都断言原因里点名了那一条(R 编号 + 期号)。

const draw = (n: number, status = 'REVERSED') => ({ id: `d${n}`, issue: String(2026080 + n), status });

function baseFacts(over: Partial<PurgeFacts> = {}): PurgeFacts {
  return {
    slug: PURGE_TENANT_SLUG,
    tenantCount: 1,
    expectedIssues: PURGE_ISSUES,
    draws: Array.from({ length: 12 }, (_, i) => draw(i, i === 11 ? 'VOIDED' : 'REVERSED')),
    bets: [
      { id: 'b1', drawId: 'd10', status: 'VOIDED' },
      { id: 'b2', drawId: 'd10', status: 'VOIDED' },
      { id: 'b3', drawId: 'd11', status: 'CANCELED' },
      { id: 'b4', drawId: 'd11', status: 'VOIDED' },
    ],
    userNets: [
      { drawId: 'd10', userId: 'u-admin1', username: 'admin1', netCents: 0n },
      { drawId: 'd11', userId: 'u-xy666', username: 'xy666', netCents: 0n },
    ],
    promoProgressLeft: [{ drawId: 'd10', count: 0 }],
    referralEarningLeft: [{ drawId: 'd10', count: 0 }],
    ...over,
  };
}

function refusal(f: PurgeFacts): string[] {
  const d = decidePurge(f);
  assert.equal(d.kind, 'refuse', `应拒绝,实为 ${d.kind}`);
  return d.kind === 'refuse' ? d.reasons : [];
}

test('写死的目标:test1 · hk6 · 2026080–2026091 共 12 期', () => {
  assert.equal(PURGE_TENANT_SLUG, 'test1');
  assert.equal(PURGE_LOTTERY_CODE, 'hk6');
  assert.deepEqual([...PURGE_ISSUES], ['2026080', '2026081', '2026082', '2026083', '2026084', '2026085', '2026086', '2026087', '2026088', '2026089', '2026090', '2026091']);
});

test('计数清单:13 张保留表 + 审计 + 期次 + 注单 = 16 张,且不重复', () => {
  assert.equal(KEPT_TABLES.length, 13);
  assert.equal(COUNTED_TABLES.length, 16);
  assert.equal(new Set(COUNTED_TABLES).size, 16);
  for (const t of ['JournalEntry', 'Posting', 'Account', 'RoundNo', 'RebateAccrualLog', 'WagerEntry']) {
    assert.ok((KEPT_TABLES as readonly string[]).includes(t), `${t} 必须在保留表里`);
  }
});

test('全部满足 → 删 12 期与全部注单', () => {
  const d = decidePurge(baseFacts());
  assert.equal(d.kind, 'purge');
  if (d.kind !== 'purge') return;
  assert.equal(d.drawIds.length, 12);
  assert.deepEqual(d.betIds, ['b1', 'b2', 'b3', 'b4']);
  assert.deepEqual(d.missingIssues, []);
});

test('R1 租户 0 个 / 2 个 → 拒绝,只报 R1', () => {
  for (const n of [0, 2]) {
    const r = refusal(baseFacts({ tenantCount: n }));
    assert.equal(r.length, 1);
    assert.match(r[0], /^R1 .*test1.*实际 \d 个/);
  }
});

test('R2 部分期号已不存在 → 视为已删,照常删剩下的', () => {
  const f = baseFacts({ draws: baseFacts().draws.filter((d) => d.issue !== '2026080' && d.issue !== '2026081'), bets: baseFacts().bets });
  const d = decidePurge(f);
  assert.equal(d.kind, 'purge');
  if (d.kind === 'purge') {
    assert.equal(d.drawIds.length, 10);
    assert.deepEqual(d.missingIssues, ['2026080', '2026081']);
  }
});

test('R2 一期都不存在 → 无事可做(第二次跑合法)', () => {
  const d = decidePurge(baseFacts({ draws: [], bets: [], userNets: [], promoProgressLeft: [], referralEarningLeft: [] }));
  assert.equal(d.kind, 'nothing');
  if (d.kind === 'nothing') assert.equal(d.missingIssues.length, 12);
});

test('R2 读到清单外的期号 → 拒绝(查询越界)', () => {
  const r = refusal(baseFacts({ draws: [...baseFacts().draws, { id: 'dx', issue: '2026092', status: 'REVERSED' }] }));
  assert.ok(r.some((x) => /^R2 期号 2026092/.test(x)), r.join('\n'));
});

test('R3 有一期是已结算 → 拒绝,点名期号与状态', () => {
  const draws = baseFacts().draws.map((d) => (d.issue === '2026085' ? { ...d, status: 'SETTLED' } : d));
  const r = refusal(baseFacts({ draws }));
  assert.ok(r.some((x) => /^R3 期号 2026085 状态是 SETTLED/.test(x)), r.join('\n'));
});

test('R4 有一注还在等开奖 → 拒绝,点名期号、注数与状态', () => {
  const r = refusal(baseFacts({ bets: [...baseFacts().bets, { id: 'b5', drawId: 'd11', status: 'PENDING' }] }));
  assert.ok(r.some((x) => /^R4 期号 2026091 有 1 注状态为 PENDING/.test(x)), r.join('\n'));
});

test('R4 注单挂在清单外的期次上 → 拒绝', () => {
  const r = refusal(baseFacts({ bets: [...baseFacts().bets, { id: 'bz', drawId: 'd-other', status: 'VOIDED' }] }));
  assert.ok(r.some((x) => /^R4 注单 bz 挂在不在清单里的期次/.test(x)), r.join('\n'));
});

test('R5 某人净额不为 0 → 拒绝,点名期号、玩家与金额', () => {
  const r = refusal(baseFacts({ userNets: [{ drawId: 'd10', userId: 'u-admin1', username: 'admin1', netCents: -200n }] }));
  assert.ok(r.some((x) => /^R5 期号 2026090 玩家 admin1 .*-\$2\.00/.test(x)), r.join('\n'));
});

test('R6 活动进度明细 / 返佣记录没删干净 → 各自拒绝', () => {
  const r1 = refusal(baseFacts({ promoProgressLeft: [{ drawId: 'd10', count: 3 }] }));
  assert.ok(r1.some((x) => /^R6 期号 2026090 还剩 3 条活动进度明细/.test(x)), r1.join('\n'));
  const r2 = refusal(baseFacts({ referralEarningLeft: [{ drawId: 'd11', count: 1 }] }));
  assert.ok(r2.some((x) => /^R6 期号 2026091 还剩 1 条返佣记录/.test(x)), r2.join('\n'));
});

test('多条同时不满足 → 全部列出,不在第一条就停', () => {
  const draws = baseFacts().draws.map((d) => (d.issue === '2026080' ? { ...d, status: 'OPEN' } : d));
  const r = refusal(baseFacts({
    draws,
    bets: [...baseFacts().bets, { id: 'b9', drawId: 'd0', status: 'WON' }],
    userNets: [{ drawId: 'd0', userId: 'u1', netCents: 500n }],
    promoProgressLeft: [{ drawId: 'd0', count: 1 }],
  }));
  for (const code of ['R3', 'R4', 'R5', 'R6']) assert.ok(r.some((x) => x.startsWith(code)), `缺 ${code}:\n${r.join('\n')}`);
});

const snap = (over: Partial<CountSnapshot> = {}): CountSnapshot => {
  const s = {} as CountSnapshot;
  COUNTED_TABLES.forEach((t, i) => { s[t] = 100 + i; });
  return { ...s, ...over };
};

test('计数断言:全部符合 → 无不符项', () => {
  const b = snap();
  const a = { ...b, AuditLog: b.AuditLog + 1, LotteryDraw: b.LotteryDraw - 12, LotteryBet: b.LotteryBet - 12 };
  assert.deepEqual(checkCounts(b, a, { draws: 12, bets: 12 }), []);
});

test('计数断言:任一保留表变了 → 点名那张表', () => {
  const b = snap();
  for (const t of KEPT_TABLES) {
    const a = { ...b, [t]: b[t] - 1, AuditLog: b.AuditLog + 1, LotteryDraw: b.LotteryDraw - 12, LotteryBet: b.LotteryBet - 12 };
    const m = checkCounts(b, a, { draws: 12, bets: 12 });
    assert.equal(m.length, 1, `${t}:${m.join(' / ')}`);
    assert.match(m[0], new RegExp(`^${t}:`));
  }
});

test('计数断言:审计没 +1 / 期次或注单少删多删 → 各自点名', () => {
  const b = snap();
  const ok = { ...b, AuditLog: b.AuditLog + 1, LotteryDraw: b.LotteryDraw - 12, LotteryBet: b.LotteryBet - 12 };
  assert.match(checkCounts(b, { ...ok, AuditLog: b.AuditLog }, { draws: 12, bets: 12 })[0], /^AuditLog:/);
  assert.match(checkCounts(b, { ...ok, LotteryDraw: b.LotteryDraw - 11 }, { draws: 12, bets: 12 })[0], /^LotteryDraw:/);
  assert.match(checkCounts(b, { ...ok, LotteryBet: b.LotteryBet - 13 }, { draws: 12, bets: 12 })[0], /^LotteryBet:/);
});

test('金额展示不走浮点', () => {
  assert.equal(fmtCents(0n), '$0.00');
  assert.equal(fmtCents(-200n), '-$2.00');
  assert.equal(fmtCents(1483882n), '$14838.82');
  assert.equal(fmtCents(5n), '$0.05');
});
