import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { limitLabel } from '../src/lib/promoCopy';

// 玩家侧文案的判定守卫。**这些是对玩家的陈述,说错了就是错误信息** ——
// 原来内联在客户端组件里,改坏了零变红(2026-08-01 证伪实测),故抽成纯模块后钉住。

test('限领文案:按次数与周期如实说,不许把「N 次」说成「1 次」', () => {
  // 既有缺陷的形态:一个 oncePerUser 布尔 → 限领 3 次也显示「每人 1 次」
  assert.equal(limitLabel(3, 'lifetime'), '每人最多 3 次');
  assert.equal(limitLabel(1, 'lifetime'), '每人 1 次');
  assert.equal(limitLabel(1, null), '每人 1 次');
  // 投注类默认按天:说成「每人 1 次」会让玩家以为领完就没了
  assert.equal(limitLabel(5, 'day'), '每天最多 5 次');
  assert.equal(limitLabel(2, 'week'), '每周最多 2 次');
  // 不限次 → 不显示这一条(而不是显示一个空串或「0 次」)
  assert.equal(limitLabel(null, 'day'), null);
  assert.equal(limitLabel(0, 'day'), null);
});

// 接线(②⁗):纯函数对了,组件没用它照样错。
test('限领文案:玩家活动页真的用了这个判定,而不是自己内联一份', () => {
  // ⚠️ 2026-08-09 勘误:原来钉的是 `PromotionsClient.tsx`。卡片文案已抽进共享层
  // `promoPlayerCopy.ts`(后台「玩家会看到什么」预览要用同一句话),于是这条守卫
  // **红在了一段正确的代码上** —— 而红在正确代码上的守卫会被人关掉。
  // 重指到文案现在真正长的地方,「接线」那层由 promoPlayerTerms 里那条守卫钉住
  // (玩家页 + 后台预览各一条,不用 some 合并)。
  const src = readFileSync(join(__dirname, '..', 'src', 'lib', 'promoPlayerCopy.ts'), 'utf8');
  // **先剥块注释再看**:按行判「以 // 或 * 开头」会漏掉 `/**` 这种 JSDoc 开头行,
  // 于是注释里提一句旧字段名就让守卫恒红/恒绿(#233 的「注释也算命中」同款,本条自己踩过)。
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /limitLabel\(p\.terms\.perUserMax,\s*p\.terms\.perUserPeriod\)/,
    '玩家页没有调用 limitLabel —— 纯模块写对了但没接上,故障形态与写错一模一样');
  assert.ok(!/oncePerUser/.test(code), '旧的 oncePerUser 布尔不许复活(它必然把 N 次说成 1 次)');
});
