import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 资金限额页的输入框**一格都不许带 `min` / `max`**(T39,2026-09-30 PO 定 D-635)。
//
// ── 为什么装这条 ────────────────────────────────────────────────────────────
// antd `InputNumber` 的 `min` / `max` 会把越界的键入在**失焦时悄悄改成边界值**再提交,
// 页面照样提示「已保存」—— 运营看到的与存进去的不是同一个数。实测两次:
//   · T38(G1 验收 A06):差错复核门槛填 0 → 存成 $0.01;填 2,000,000 → 存成 1,000,000;
//   · T39:单笔最高投注填 -5 → 存成 0,而 0 在这一页的意思是**不限**(放开方向)。
// 同一形态第二次出现,按仓库规矩升级成机器判据。范围只在接口 zod 判一次
// (`src/lib/tenantLimitsZod.ts`),越界整次被拒并说原因;前端把原值交上去。
//
// ── 小数位是同一类问题换了个属性名(T40,2026-09-30)──────────────────────────
//   · `precision` 同样在失焦时改写键入(`0.001` → `0.00`),并入「不许带」;
//   · 分为单位的换算原来是 `Math.round(v * 100)`:填 0.001 → 0 分,而 0 在投注 / 派彩 / 调额三格里 = **不限**
//     (改前实机:单笔最高投注 $19.99 → 填 0.001 → 提示「已保存」、库里存 0)。换算只许走 `usdInputToCents`
//     (合法值精确到分,多余小数位原样交接口由 zod 拒),页面里不许再出现取整。换算本身的行为由
//     `test/limitsUsdInputToCents.test.ts` 钉;这里钉「页面真的在用它」—— 页面改回内联取整时那份单测照样绿。
//
// 守卫先数格子:锚点失效(改名 / 换组件)时「零个 InputNumber、逐个通过」会恒真(纪律 ②ᵃ)。

const ROOT = join(__dirname, '..');
const FILE = 'src/app/admin/limits/LimitsForm.tsx';

/** 去掉块注释(含 JSX 的 `{/* … *\/}`)与行注释 —— 注释里写「不许加 min」不能被当成代码。 */
function codeOf(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n');
}

// 页面上的格:5 个固定格 + 1 个按三方闸「每家 × 每格」渲染的模板(源码里是一个 `<InputNumber`)。
const EXPECTED_INPUTS = 6;

test('资金限额页:数到的输入框个数 = 页面格数(防锚点失效后恒真)', () => {
  const code = codeOf(readFileSync(join(ROOT, FILE), 'utf8'));
  const inputs = [...code.matchAll(/<InputNumber\b[\s\S]*?\/>/g)];
  const named = [...code.matchAll(/\bname=(?:"|\{\[)/g)];
  assert.equal(inputs.length, EXPECTED_INPUTS,
    `LimitsForm 里数到 ${inputs.length} 个 <InputNumber>,应为 ${EXPECTED_INPUTS} —— 加 / 删了格子就同步改这里,换了组件就把守卫跟过去`);
  assert.equal(named.length, EXPECTED_INPUTS,
    `LimitsForm 里带 name 的 Form.Item 有 ${named.length} 个,与输入框个数 ${EXPECTED_INPUTS} 对不上 —— 有格子不是 InputNumber,守卫看不到它`);
});

test('资金限额页:每一个 InputNumber 都不带 min= / max= / precision=(越界值与多余小数位会在失焦时被悄悄改写)', () => {
  const code = codeOf(readFileSync(join(ROOT, FILE), 'utf8'));
  const inputs = [...code.matchAll(/<InputNumber\b[\s\S]*?\/>/g)].map((m) => m[0]);
  assert.ok(inputs.length > 0, '一个 InputNumber 都没数到 —— 守卫在空转');
  inputs.forEach((tag, i) => {
    assert.doesNotMatch(tag, /\b(min|max)\s*=/,
      `第 ${i + 1} 个 InputNumber 带了 min / max:\n${tag}\n越界的键入会在失焦时被改成边界值、页面照样说「已保存」。范围只许在接口 zod 判(src/lib/tenantLimitsZod.ts)`);
    assert.doesNotMatch(tag, /\bprecision\s*=/,
      `第 ${i + 1} 个 InputNumber 带了 precision:\n${tag}\n它会在失焦时把 0.001 改成 0.00、页面照样说「已保存」。「最多两位小数」只许在接口 zod 判(src/lib/tenantLimitsZod.ts)`);
    // 展开属性能把 min / max 从别处塞进来,守卫看不见 —— 一并不许。
    assert.doesNotMatch(tag, /\{\s*\.\.\./, `第 ${i + 1} 个 InputNumber 用了展开属性,守卫无法判断里面有没有 min / max`);
  });
});

test('资金限额页:前端不另写一份同义范围校验(一份口径)', () => {
  const code = codeOf(readFileSync(join(ROOT, FILE), 'utf8'));
  // Form.Item 的 rules 就是「前端另一份范围」;有了它,前端与接口两处上限迟早漂开。
  assert.doesNotMatch(code, /\brules=\{/, '限额页的 Form.Item 带了 rules —— 范围只许在接口 zod 判一次');
});

// 分为单位的格:单笔最高投注 · 单笔最高派彩 · 单笔调整余额上限 · 三方资金闸模板(每家 × 每格共用一处)。
const CENTS_CONVERSIONS = 4;

test('资金限额页:分为单位的换算只走 usdInputToCents,页面里没有取整(0.001 不许被换成 0 = 不限)', () => {
  const code = codeOf(readFileSync(join(ROOT, FILE), 'utf8'));
  assert.match(code, /^import \{ usdInputToCents \} from '\.\/usdInputToCents';$/m, 'LimitsForm 没有 import usdInputToCents');
  const calls = [...code.matchAll(/\busdInputToCents\(/g)];
  assert.equal(calls.length, CENTS_CONVERSIONS,
    `LimitsForm 里 usdInputToCents( 出现 ${calls.length} 次,应为 ${CENTS_CONVERSIONS}(投注 / 派彩 / 调额 + 三方闸模板)—— 有一格没走它,就是在别处另算`);
  assert.doesNotMatch(code, /Math\.(round|floor|ceil|trunc)\s*\(|\.toFixed\s*\(/,
    '限额页里出现了取整(Math.round / floor / ceil / trunc / toFixed)—— 填 0.001 会被换成 0 分(= 不限)。换算只许走 usdInputToCents');
  assert.doesNotMatch(code, /\*\s*100\b/, '限额页里出现了「× 100」—— 分为单位的换算只许走 usdInputToCents(浮点乘法会把 19.99 换成 1998.9999…)');
});
