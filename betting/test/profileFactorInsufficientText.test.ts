import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scoreDimension, type UserCtx } from '../src/lib/profileEngine';
import { DEFAULT_PROFILE_CONFIG } from '../src/lib/profileConfig';
import { factorUnavailableText } from '../src/app/admin/users/profileFactorText';

/**
 * 画像抽屉「奖金健康」因子明细:样本不足写「样本不足」,真没数据写「无数据」(2026-12-21 X10 · D-706)。
 * 修前抽屉只看 `f.noData`(两种状态都为真),一律写「无数据」—— X3 实机看到 2 笔终态的玩家被写成「无数据」。
 * 输入走真的 `scoreDimension` + `formatRaw`,本测试不替被测代码造 raw。
 */

const CTX: UserCtx = { tenureDays: 30, everDeposited: true, everBet: true, daysSinceLastBet: 1, activeDaysRecent: 3, activeDaysPrev: 3, activeDays30: 6 };
const ROOT = new URL('..', import.meta.url).pathname;

function shown(value: { noData: true } | { insufficient: true }): string[] {
  const axis = scoreDimension('bonusHealth', DEFAULT_PROFILE_CONFIG, () => value, CTX);
  assert.equal(axis.factors.length, 3, '前置断言:奖金健康默认三项');
  return axis.factors.map((f) => (f.noData ? factorUnavailableText(axis.state, f) : f.raw));
}

test('奖金健康:终态 < 3 笔(insufficient)三项写「样本不足」,一笔锁定奖金都没有(noData)三项写「无数据」', () => {
  assert.deepEqual(shown({ insufficient: true }), ['样本不足', '样本不足', '样本不足'],
    '画像抽屉「奖金健康」样本不足的玩家因子明细没写「样本不足」(被写成了「无数据」或别的)');
  assert.deepEqual(shown({ noData: true }), ['无数据', '无数据', '无数据'],
    '画像抽屉「奖金健康」真没数据的玩家因子明细没写「无数据」');
});

test('抽屉因子明细经 factorUnavailableText 出字,且不另写一份「样本不足」', () => {
  const src = readFileSync(join(ROOT, 'src/app/admin/users/Profile360Drawer.tsx'), 'utf8');
  assert.match(src, /f\.noData \? factorUnavailableText\(a\.state, f\) :/,
    '画像抽屉「奖金健康」因子明细没走 factorUnavailableText —— 样本不足会被一律写成「无数据」');
  assert.ok(!src.includes('样本不足'), '画像抽屉里手写了「样本不足」—— 文案只许来自 formatRaw 那一份');
  const helper = readFileSync(join(ROOT, 'src/app/admin/users/profileFactorText.ts'), 'utf8');
  assert.ok(!helper.replace(/\/\/.*$/gm, '').includes('样本不足'), 'profileFactorText 里另写了一份「样本不足」—— 应沿用 formatRaw 的 raw');
});
