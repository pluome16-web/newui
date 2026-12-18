import test from 'node:test';
import assert from 'node:assert/strict';
import { trendAxis } from '../src/components/charts/TrendChart';

// 趋势图纵轴刻度(2026-09-17 期次数据报表实机撞到:正负两边都大时数据被裁出绘图区)。
// 判据只有一条,与画法无关:**每个值都落在 [−step×below, step×(GRIDS−below)] 里**。
const GRIDS = 4;
const fits = (vals: number[]) => {
  const { step, below } = trendAxis(vals);
  const lo = -step * below; const hi = step * (GRIDS - below);
  return { ok: vals.every((v) => v >= lo && v <= hi), lo, hi };
};

test('实撞标本:+$479 与 −$700 同时在,纵轴要同时装下(原写法只画 −$600 ~ +$200)', () => {
  const r = fits([258.4, 479, 381.87, -699.95, -399.93, 6.7, 362.14]);
  assert.ok(r.ok, `纵轴 ${r.lo} ~ ${r.hi} 装不下`);
});

test('只有正数 / 只有负数 / 全 0:都装得下,零线以下不白铺格子', () => {
  assert.ok(fits([120, 830, 40]).ok);
  assert.equal(trendAxis([120, 830, 40]).below, 0, '全正时零线在最底下(与改前一致)');
  assert.ok(fits([-120, -830]).ok);
  assert.ok(fits([0, 0]).ok);
});

test('只有一侧的数据,步长与原写法相同(后台首页的常态不变)', () => {
  // 原写法:step = niceStep(max(|正|,|负|)),全正时 below = 0。830/4 = 207.5 → 250。
  assert.deepEqual(trendAxis([120, 830, 40]), { step: 250, below: 0 });
});

test('固定种子 500 组正负混合的随机数据:每一组都装得下', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let k = 0; k < 500; k++) {
    const scale = 10 ** Math.floor(rnd() * 6);
    const vals = Array.from({ length: 1 + Math.floor(rnd() * 20) }, () => (rnd() - 0.4) * scale);
    const r = fits(vals);
    assert.ok(r.ok, `第 ${k} 组 ${JSON.stringify(vals.map((v) => Math.round(v)))} → 纵轴 ${r.lo} ~ ${r.hi} 装不下`);
  }
});
