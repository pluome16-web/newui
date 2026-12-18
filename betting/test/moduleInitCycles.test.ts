import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');

// **真的把模块加载一遍**,看它在求值期会不会炸(2026-09-12,一次 CI 红换来的)。
//
// ── 它防的是什么 ──────────────────────────────────────────────────────────
// `class X extends Y` 的父类在**模块求值期**就要拿到。而 `src/lib` 里存在
// import 环(如 `rewardBudget → analyticsEvents → promoSubscribers → promoExecutor`),
// 环里其余写法(函数体里 `new`、`instanceof`)都是**运行时**才伸手,那时早就初始化好了,
// 所以那些环一直没咬人。`extends` 是唯一在求值期就要父类的写法 ——
// 批 4b 往环里加了一个 `PromoCapError extends RewardBudgetError`,当场就是
// `ReferenceError: Cannot access 'RewardBudgetError' before initialization`。
//
// ⚠️ **单测与 typecheck 都抓不到**:typecheck 不看求值顺序,而单测此前**从不加载这条链**。
// 它只在真库 E2E 里炸 —— 也就是说本地跑不了 E2E 的那天,这类缺陷会一路推到 CI。
// 这条守卫把它拉回到秒级的单测里:**不连库、不发请求,只是 import**。
//
// 判据推广:**跨模块 `extends` 一个 import 进来的类,等于在模块求值期建立一条硬依赖。**
// 有 import 环的地方尤其别这么写;真要写,就把类定义在父类同一个模块里。

/** 会被真库 E2E 加载的那几条链的入口。**逐个各一条**(②⁷)—— 合成一条
 *  `Promise.all` 的话,先炸的那个会把其余几条的结论盖掉。 */
const ENTRIES = [
  'promoExecutor',
  'promoSweepExecutor',
  'promoInvocationExecutor',
  'promoProgressStore',
  'promoCaps',
  'promoBoost',
  'rewardBudget',
  'referrals',
  'rebateAccrual',
] as const;

for (const name of ENTRIES) {
  test(`模块求值:${name} 单独加载不炸(import 环 + 跨模块 extends 会在这里红)`, () => {
    // ⚠️ **每个模块起一个新进程,不在本进程里 import** —— 模块求值只发生一次,
    // 同一个进程里先加载了别的模块就会把环「预热」掉,真正会炸的顺序再也复现不出来。
    // 第一版就是在同一个进程里依次 import,**证伪时一动不动**:我先 import 了
    // `promoExecutor`,而真正会炸的入口是先加载 `rewardBudget`(纪律 ②ᵉ:
    // 抓不住的守卫不是守卫)。代价是每条一个进程。
    // 启动用 `node --import tsx`,不用 `npx tsx`(2026-09-14 实测每条约 2.0s → 1.5s):`npx` 先起一层
    // npm 解析命令,`tsx` 命令行又再起一个子 node —— 一条探针三个进程。`--import` 在同一个 node 进程里
    // 挂上加载器,**仍然是每个模块一个新进程**,上面说的「预热」问题不受影响。
    const r = spawnSync(process.execPath, ['--import', 'tsx', join(ROOT, 'test/moduleLoadProbe.ts'), name], {
      cwd: ROOT, encoding: 'utf8', timeout: 120_000,
    });
    assert.equal(r.status, 0,
      `${name} 在模块求值期就抛了 —— 多半是 import 环里有人写了跨模块 extends。\n${r.stderr?.slice(-600) ?? ''}`);
  });
}
