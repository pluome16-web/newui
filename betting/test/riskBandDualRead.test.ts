import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom, fnBody } from './sliceAt';

// ═════════════════════════════════════════════════════════════════════════════
// 风险档:实时口径与物化口径**经同一个算分函数**(2026-09-19 批 2 · T23)
// PRD `docs/prd/2026-09-18-risk-case-model.md` §3.2「稳定性」
// ═════════════════════════════════════════════════════════════════════════════
//
// ── 这个文件为什么现在才有 ────────────────────────────────────────────────────
// `riskProfile.ts` 里那段注释从 #156 起就写着「两条口径由 `test/riskBandDualRead.test.ts`
// 钉死」,而**这个文件当时并不存在**。一句指着不存在测试的「已钉死」比写「未钉」更糟:
// 它让人不再去查(同一形态在 `change-discipline.md`「历史 = 空」那一行兑现过一次)。
// T23 把它补出来,并同步改了那段注释。
//
// ── 两条口径**刻意不同**,但算分必须同源 ──────────────────────────────────────
// · 提现门槛走**实时**(`riskBandOf`)—— 低频、安全判定,用几小时前的档放行提现是拿不该省的地方换延迟;
// · 营销硬闸 / 群发剔除走**物化列**(`User.riskBand`,6 小时刷新)—— 高频,每人五次聚合吃不消。
// 「提现不许改读物化列」那一半由 `scripts/e2e-risk-band.ts` ⑦ 钉(源码级);
// **本文件钉另一半**:两条路算出来的档来自同一段代码,而不是各写一份权重。
// 各写一份的失败形态极安静 —— 提现判高风险、营销判低风险,两处代码单看都对。
//
// ── 为什么是源码断言 ─────────────────────────────────────────────────────────
// 纯函数测试(`test/riskScoreByCase.test.ts`)证明不了**接线**:函数写对、接错地方,
// 故障形态一模一样(纪律 ②⁗)。反过来源码断言也证明不了口径此刻算的是什么(纪律 ②ˣ)——
// 所以两份都要,少一份就有一整类缺陷没人看。
//
// 五个读口径**逐个各一条**(纪律 ②⁷:合成「至少有一处经 computeScore」的话,
// 删掉其中一个落点照样绿,而那一处的玩家会按另一套口径被判档)。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 剥注释:注释里原样写着这些函数名,不剥的话正负两向都可能恒真(纪律 ②′)。 */
const code = (rel: string) => read(rel).split('\n')
  .filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
  .join('\n');

const PROFILE = code('src/lib/riskProfile.ts');

// ── ① 算分只有一份实现 ───────────────────────────────────────────────────────

test('①`computeScore` 在全仓只定义一次(第二份实现 = 两套口径,而两边代码单看都对)', () => {
  const defs = [...PROFILE.matchAll(/function computeScore\b/g)].length;
  assert.equal(defs, 1, `riskProfile.ts 里有 ${defs} 处 computeScore 定义`);
  // 别处不许再写一个同名函数(搬走/复制一份的形态)
  for (const rel of ['src/lib/adminUserList.ts', 'src/lib/profile360.ts', 'src/app/api/wallet/withdraw/route.ts']) {
    assert.ok(!/function computeScore\b/.test(code(rel)), `${rel} 里冒出了第二份算分实现`);
  }
});

// ── ② 五个读口径逐个钉 ───────────────────────────────────────────────────────

test('②-1 提现门槛(实时):`riskBandOf` 经 `scoreUsers`,自己不碰风控标记表', () => {
  const body = fnBody(PROFILE, 'riskBandOf', 'T23 实时口径');
  assert.match(body, /scoreUsers\(/, '实时口径不再经 scoreUsers —— 它要么自己算,要么读了别处');
  assert.ok(!/prisma\.riskFlag/.test(body), '实时口径自己去聚合风控标记了 —— 那就是第二套口径');
});

test('②-2 物化刷新(6 小时):`refreshRiskBands` 经 `scoreUsers`,自己不碰风控标记表', () => {
  const body = fnBody(PROFILE, 'refreshRiskBands', 'T23 物化口径');
  assert.match(body, /scoreUsers\(/, '物化刷新不再经 scoreUsers —— 营销硬闸与提现会按两套口径判档');
  assert.ok(!/prisma\.riskFlag/.test(body), '物化刷新自己去聚合风控标记了 —— 那就是第二套口径');
});

test('②-3 批量算分 `scoreUsers` 真的调 `computeScore`(它是上面两条共同的下游)', () => {
  const body = regionFrom(PROFILE, 'export async function scoreUsers', 'export interface RiskProfile', 'T23 批量算分');
  assert.match(body, /computeScore\(/, 'scoreUsers 不再调 computeScore —— 权重被就地抄了一份');
});

test('②-4 风险画像抽屉 `getRiskProfile` 也调同一个 `computeScore`(不是自己按行数再算一遍)', () => {
  const body = fnBody(PROFILE, 'getRiskProfile', 'T23 单人画像');
  assert.match(body, /computeScore\(/, '抽屉自己算分了 —— 它显示的分数会与用户列表对不上');
});

test('②-5 用户列表与玩家 360 都经 `scoreUsers`(两处各一条:合并成一条时删掉一处照样绿)', () => {
  assert.match(code('src/lib/adminUserList.ts'), /scoreUsers\(/, '用户列表的风险档不再经 scoreUsers');
  assert.match(code('src/lib/profile360.ts'), /scoreUsers\(/, '玩家 360 的风险档不再经 scoreUsers');
});

// ── ③ 物化列的消费方确实读的是被 refreshRiskBands 写的那一列 ──────────────────

test('③营销硬闸与群发剔除读的是物化列(逐个落点各一条)', () => {
  for (const rel of ['src/lib/promoExecutor.ts', 'src/lib/promoSweepExecutor.ts', 'src/lib/promoDryRun.ts', 'src/lib/promoInvocationExecutor.ts']) {
    assert.match(code(rel), /materializedRiskBands/, `${rel} 不再读物化档 —— 高频路径改读实时会把聚合打到每个事件上`);
  }
});

test('③物化列由 `refreshRiskBands` 写,且只写变了的行(它在捕获链上,全量写会造上报洪水)', () => {
  const body = fnBody(PROFILE, 'refreshRiskBands', 'T23 物化写入');
  assert.match(body, /riskBand: band/, '没有把算出来的档写进物化列');
  assert.match(body, /if \(band === u\.riskBand\) continue;/, '未变化的行也写了');
});
