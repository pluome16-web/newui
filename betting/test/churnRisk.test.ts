import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { churnRisk, liftAtK, CHURN_MODEL, type ChurnFeatures } from '../src/lib/churnRisk';

// 流失风险打分 · 守卫。
//
// 这些断言盯的不是"分数准不准"(基线口径本来就不准,准不准由评估脚本量),
// 而是**它会不会骗人**:没数据被当成安全、新人被判成要流失、说不出理由的数字。

const F = (over: Partial<ChurnFeatures> = {}): ChurnFeatures => ({
  recencyDays: 3, activeDays30: 15, activeDaysPrev: 10, activeDaysRecent: 10,
  tenureDays: 200, balanceRatioBps: 5000, withdrawCount90: 0, ...over,
});

test('没数据 → null,**不是 0 分**(0 分的意思是"很安全",正好相反)', () => {
  const r = churnRisk(F({ recencyDays: null }));
  assert.equal(r.score, null);
  assert.equal(r.band, null);
  assert.match(r.reason ?? '', /从未下注/);
  assert.match(r.reason ?? '', /不等于安全/);
});

test('新人有保护期 —— 注册三天的人不该被判成"要流失"', () => {
  const r = churnRisk(F({ tenureDays: 3, recencyDays: 60 }));
  assert.equal(r.score, null, '新人被打了分');
  assert.match(r.reason ?? '', /新人/);
});

test('活跃玩家分低、久未回来的分高(方向不能反)', () => {
  const active = churnRisk(F({ recencyDays: 1, activeDays30: 20 }));
  const gone = churnRisk(F({ recencyDays: 60, activeDays30: 0 }));
  assert.ok(active.score! < gone.score!, `活跃=${active.score} 久未回=${gone.score}`);
  assert.equal(active.band, 'low');
  assert.equal(gone.band, 'high');
});

test('每一分都说得出理由 —— 有分必有因子,且按贡献从大到小', () => {
  const r = churnRisk(F({ recencyDays: 45, activeDays30: 1, balanceRatioBps: 0, withdrawCount90: 5 }));
  assert.ok(r.score! > 0);
  assert.ok(r.factors.length >= 3, `因子只有 ${r.factors.length} 条`);
  const pts = r.factors.map((f) => f.points);
  assert.deepEqual(pts, [...pts].sort((a, b) => b - a), '因子没有按贡献排序');
  // 分数 = 因子之和(封顶 100)—— 不许有"隐藏加分"
  assert.equal(r.score, Math.min(100, pts.reduce((a, b) => a + b, 0)));
});

test('活跃度腰斩会被单独识别出来(「正在走」比「已经走了」更值得捞)', () => {
  const steady = churnRisk(F({ activeDaysPrev: 10, activeDaysRecent: 9 }));
  const halved = churnRisk(F({ activeDaysPrev: 10, activeDaysRecent: 2 }));
  assert.ok(halved.score! > steady.score!);
  assert.ok(halved.factors.some((f) => f.label.includes('腰斩')), '没有识别出活跃度腰斩');
});

test('分数封顶 100,不会溢出成一个没人看得懂的数', () => {
  const r = churnRisk(F({ recencyDays: 3650, activeDays30: 0, activeDaysPrev: 30, activeDaysRecent: 0, balanceRatioBps: 0, withdrawCount90: 99 }));
  assert.equal(r.score, 100);
});

test('模型系数是**数据**,换训练结果时不该改判定代码', () => {
  const src = readFileSync('src/lib/churnRisk.ts', 'utf8');
  // 判定函数里不许出现裸阈值字面量 —— 出现了就说明系数又长回代码里了
  const fn = src.slice(src.indexOf('export function churnRisk'), src.indexOf('export const CHURN_BAND_LABEL'));
  assert.doesNotMatch(fn, /[^.\w](14|25|20|10|8|70|40)\b(?!\s*[\w.])/, '判定函数里出现了裸阈值 —— 系数应当只在 CHURN_MODEL 里');
  assert.match(src, /export const CHURN_MODEL/);
  assert.equal(CHURN_MODEL.trained, false, '基线口径必须显式标注未经训练 —— 换成训练结果时把它翻成 true 并 bump version');
});

test('lift 评估:排得好 > 1,瞎排 ≈ 1,整体零流失时不给假数字', () => {
  // 排序完美:分数高的全流失
  const perfect = [
    { score: 90, churned: true }, { score: 80, churned: true },
    { score: 20, churned: false }, { score: 10, churned: false },
  ];
  const p = liftAtK(perfect, 50);
  assert.equal(p.baseRate, 0.5);
  assert.equal(p.topRate, 1);
  assert.equal(p.lift, 2, '完美排序在 50% 处应当是 2 倍');

  // 排序无效:高分的反而没流失
  const inverted = [
    { score: 90, churned: false }, { score: 80, churned: false },
    { score: 20, churned: true }, { score: 10, churned: true },
  ];
  assert.equal(liftAtK(inverted, 50).lift, 0, '完全排反应当是 0');

  // 整体没人流失 → lift 无意义,**返回 null 而不是 0 或 Infinity**
  const none = [{ score: 90, churned: false }, { score: 10, churned: false }];
  assert.equal(liftAtK(none, 50).lift, null, '分母为 0 时给了一个假数字');

  // 没有分数的人不参与评估(不能把 null 当 0 排进去)
  assert.equal(liftAtK([{ score: null, churned: true }], 50).n, 0);
});

// ── 接线守卫 ──────────────────────────────────────────────────────────────
test('打分接进了 360 抽屉,且**取的是全量指标**(不是配置引用到的那些)', () => {
  const p360 = readFileSync('src/lib/profile360.ts', 'utf8');
  assert.match(p360, /churnRisk\(\{/, '流失打分没有接进 360 —— 那它就是一个没人调的函数');
  // 只取配置引用到的指标,会因为「运营没启用某个因子」而缺特征 ——
  // 那不是"没数据"而是"我们没查",两者在界面上长得一样(与预演那条同源)。
  assert.match(p360, /loadMetricValues\(tenant\.id, \[userId\], allMetricRefs\(\)/,
    '360 只取了配置引用的指标 —— 流失打分会静默缺特征');
});

test('界面必须说清楚"这不是训练出来的模型"', () => {
  const ui = readFileSync('src/app/admin/users/Profile360Drawer.tsx', 'utf8');
  assert.match(ui, /churn\.trained/, '界面没有区分基线口径与训练模型');
  assert.match(ui, /尚未用真实历史训练/, '没有把"这是基线规则"说给运营听 —— 一个没标注来源的分数会被当成"模型说的"');
});
