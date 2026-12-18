import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

// 功能清单 Excel 整条链已删(2026-09-24 PO 定「后续不需要更新 features.xlsx,删除该文件」,选整条链一起删)。
// 功能状态仍只以 `docs/product-architecture.md` 为准。
//
// 为什么要一条守卫钉「它不在」:不少战役派单(含仍在进行的)的回写清单里写着「回写 features.gen.py /
// 跑 npm run features」,执行会话照单去做就会把它**建回来** —— 而那不会让任何东西红。
// 这里只钉复活的形状(文件回来了 / 脚本回来了),不去改那些派单:它们是别的会话的记录。
//
// 刻意没进 `retiredMechanisms` 登记表:那张表扫全部被跟踪文件,会逼人去改未收口战役的派单
// (当时命中 256 处,其中进行中的战役 51 处),而那些派单不属于删它的这一批。
//
// 四处各钉一条(纪律 ②⁷:合成一条的话,回来其中一样照样绿)。

const RETIRED_BECAUSE = '功能清单 Excel 已于 2026-09-24 由 PO 定整条删除 —— 不要照旧派单把它建回来';

test('docs/features.xlsx 不许回来', () => {
  assert.ok(!existsSync('docs/features.xlsx'), `docs/features.xlsx 又出现了。${RETIRED_BECAUSE}`);
});

test('docs/features.gen.py 不许回来', () => {
  assert.ok(!existsSync('docs/features.gen.py'), `docs/features.gen.py 又出现了。${RETIRED_BECAUSE}`);
});

const scripts = (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts;

test('package.json 里不许再有 `features` 脚本', () => {
  assert.ok(Object.keys(scripts).length >= 10, `只读到 ${Object.keys(scripts).length} 个 npm 脚本 —— 守卫失去目标`);
  assert.equal(scripts.features, undefined, `\`npm run features\` 又加回来了。${RETIRED_BECAUSE}`);
});

test('构建前置(prebuild)不许再调生成器', () => {
  assert.ok(scripts.prebuild, '找不到 prebuild —— 守卫失去目标');
  assert.doesNotMatch(scripts.prebuild, /features\.gen\.py/, `prebuild 又在跑功能清单生成器。${RETIRED_BECAUSE}`);
});
