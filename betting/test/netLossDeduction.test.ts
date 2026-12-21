import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// 净亏新口径(2026-09-18,PRD `2026-09-18-promo-p0-coverage` §3.4)的**源码侧**守卫:
// 取哪一列、按哪个时间维度、谁在吃这个口径。行为断言在 `test/netLossSpec.test.ts`
// (纯层)与 `scripts/e2e-promo-basis-scope.ts` ⑤(真库)。
//
// ⚠️ 这里的每条都**按落点单独钉**,不许合并成「至少有一处」:合并之后删掉其中一个
// 消费方照样绿,而那正是「有一处漏了」的形态(纪律 ②⁷)。

const read = (p: string) => readFileSync(p, 'utf8');
/** 去掉注释行 —— 否则「⚠️ 不取 rebateCents」这句解释本身会让负向断言恒红(纪律 ②ʸ 的同族)。 */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const cashback = read('src/lib/cashback.ts');
/** `netLossByUser` 的函数体 —— 三条取数口径都必须长在这里面。 */
const body = regionFrom(
  cashback,
  'export async function netLossByUser(',
  '\n// Pay a cashback to one user inside a transaction.',
  '净亏口径守卫',
);

test('① 返水扣的是**已领取** `claimedCents`,不是计提 `rebateCents`', () => {
  // 扣计提 = 罚玩家手慢:那是他还没领到手的钱。
  assert.match(body, /rebateSettlement\.groupBy/);
  assert.match(body, /_sum:\s*\{\s*claimedCents:\s*true\s*\}/);
  assert.doesNotMatch(code(body), /rebateCents/,
    '净亏里出现了 rebateCents —— 那是计提口径,扣它等于罚玩家还没领');
});

test('② 返水按**归属日** `dateKey` 归期,不按到账日 `createdAt`', () => {
  // 补结的日结行到账最晚而归属日很早,按到账日会把它算进错误的周期。
  const q = regionFrom(body, 'prisma.rebateSettlement.groupBy(', '})', '返水查询');
  assert.match(q, /dateKey:\s*\{\s*in:\s*dayKeys\s*\}/);
  assert.doesNotMatch(code(q), /createdAt/,
    '返水查询按 createdAt 取数了 —— 补结行会落进错误的周期');
});

test('②′ 那串归属日由**纯层**从窗口算出来,不在这里另算一遍', () => {
  assert.match(body, /tenantDayKeysInWindow\(start, end, tz\)/);
});

test('③ 活动奖金只扣**活动发出来的**(`ruleId` 非空),人工调额/VIP/签到/返佣不算', () => {
  const cash = regionFrom(body, 'prisma.rewardGrant.groupBy(', '}),', '活动现金奖金查询');
  assert.match(cash, /ruleId:\s*\{\s*not:\s*null\s*\}/);
  const locked = regionFrom(body, 'prisma.bonusGrant.groupBy(', '}),', '活动锁定奖金查询');
  assert.match(locked, /ruleId:\s*\{\s*not:\s*null\s*\}/);
});

test('④ 锁定奖金只扣**未作废**的 —— EXPIRED / CANCELLED 不许进', () => {
  // 那两档玩家一分钱没拿到,扣了就是凭空把他的亏损算小 → 返现少发。
  const locked = regionFrom(body, 'prisma.bonusGrant.groupBy(', '}),', '活动锁定奖金查询');
  assert.match(locked, /status:\s*\{\s*in:\s*\['ACTIVE',\s*'COMPLETED'\]\s*\}/);
  assert.doesNotMatch(code(locked), /EXPIRED|CANCELLED/);
});

// ⚠️ **④′ 2026-12-19 改写(X1,PRD `2026-12-19-cashback-double-deduct`)。** 原注释写的是
// 「现金与锁定分两条查、互不重叠」—— 那句推理**只覆盖了锁定档**(它的 RewardGrant 是
// grantLockedBonus,不进现金那条),漏了周期结算**现金档**另写的占位 BonusGrant
// (`promoGrantCore.ts`,COMPLETED / ruleId 非空 / sourceType='cashback'):那一行会被锁定那条命中,
// 于是同一笔现金被扣两次,下一期返现少发。原断言只看了现金那条取 creditCash,所以一直是绿的。
test('④′ 现金奖金与锁定奖金分两条查,同一笔只扣一次(现金档占位行在锁定那条里被排除)', () => {
  // 现金那条:只取 creditCash —— 锁定档的 RewardGrant(primitive=grantLockedBonus)进不来。
  const cash = regionFrom(body, 'prisma.rewardGrant.groupBy(', '}),', '活动现金奖金查询');
  assert.match(cash, /primitive:\s*PRIMITIVE_CREDIT_CASH/);
  // 锁定那条:排除 sourceType='cashback' 的占位行,且**必须带 `sourceType: null` 分支**。
  // 只写 `{ not: 'cashback' }` 时 Prisma 生成 `<> 'cashback'`,把 sourceType 为空的真锁定奖金也排除了(少扣 → 多发)。
  const locked = code(regionFrom(body, 'prisma.bonusGrant.groupBy(', '}),', '活动锁定奖金查询'));
  assert.match(locked, /sourceType:\s*\{\s*not:\s*'cashback'\s*\}/,
    '净亏 ②b 没有排除 sourceType=cashback 的占位行 —— 周期结算现金会被 ②a、②b 各扣一次(被扣 2 倍)');
  assert.match(locked, /OR:\s*\[\s*\{\s*sourceType:\s*null\s*\}\s*,\s*\{\s*sourceType:\s*\{\s*not:\s*'cashback'\s*\}\s*\}\s*\]/,
    '净亏 ②b 的 cashback 排除缺了 `sourceType: null` 分支 —— `<> \'cashback\'` 会把 sourceType 为空的真锁定奖金一起排除(该扣的没扣)');
});

// 修法 A 的**标记前提**:`sourceType='cashback'` 只许出现在占位行上。若有人用这个 sourceType
// 发**真的**锁定奖金,它会被净亏 ②b 当成占位行排除 → 漏扣 → 玩家多拿(PRD §3.1 A 的坏处一栏)。
// 所以钉住:src/ 与 scripts/ 里每一个 `grantLockedBonus(tx, {…})` 调用点,sourceType 都必须能解析出来
// (直接写在实参里,或经 `...common` 这类本文件内的展开对象),且是**字面量**、不等于 'cashback'。
// 解析不出来 / 不是字面量的一律红 —— 判不了就不放行,别让一层间接把这条守卫变成恒绿。
/** 从 `open` 处的 `{` 开始,按花括号配对切出整个对象字面量(含两端花括号)。 */
function objectAt(src: string, open: number): string {
  assert.equal(src[open], '{', `objectAt 起点不是 '{':${src.slice(open, open + 40)}`);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open, i + 1); }
  }
  assert.fail(`对象字面量没有闭合:${src.slice(open, open + 80)}`);
}
/** 对象里**本层**的 sourceType 值表达式(去掉注释行;嵌套对象里的不算)。 */
function sourceTypesIn(obj: string): string[] {
  const body0 = code(obj).slice(1, -1);
  let depth = 0; let top = '';
  for (const ch of body0) {
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    if (depth === 0) top += ch;
    if (ch === '}' || ch === ']' || ch === ')') depth--;
  }
  return [...top.matchAll(/\bsourceType:\s*([^,\n]+)/g)].map((m) => m[1].trim());
}
test('④″ 修法 A 的标记前提:任何 `grantLockedBonus(` 调用点都不许传 sourceType: \'cashback\'', () => {
  const sites: { where: string; value: string }[] = [];
  for (const f of repoFiles(/^(src|scripts)\/.*\.tsx?$/)) {
    const src = read(f);
    for (const m of src.matchAll(/\bgrantLockedBonus\(\s*tx\s*,\s*\{/g)) {
      const line = src.slice(0, m.index).split('\n').length;
      const where = `${f}:${line}`;
      const arg = objectAt(src, m.index! + m[0].length - 1);
      const values = sourceTypesIn(arg);
      // 展开的对象(`...common`):取调用点**之前**最近的一处 `const common = {…}`。
      for (const s of code(arg).matchAll(/\.\.\.(\w+)/g)) {
        const decl = src.lastIndexOf(`const ${s[1]} = {`, m.index);
        assert.ok(decl >= 0, `${where}:展开了 ...${s[1]},但在本文件调用点之前找不到 \`const ${s[1]} = {\` —— 判不了 sourceType,不放行`);
        values.push(...sourceTypesIn(objectAt(src, src.indexOf('{', decl))));
      }
      assert.equal(values.length, 1, `${where}:sourceType 解析出 ${values.length} 个(${values.join(' / ')})—— 应恰好 1 个`);
      sites.push({ where, value: values[0] });
    }
  }
  // 前置断言:扫描面真的覆盖到了生产调用点(只断言数量会被 scripts 里的存量撑住 —— 纪律 ②ᶻ″)。
  for (const must of ['src/lib/promoGrantCore.ts', 'src/lib/promoExecutor.ts', 'src/lib/promoInvocationExecutor.ts', 'src/lib/vipRewards.ts', 'src/lib/referrals.ts']) {
    assert.ok(sites.some((s) => s.where.startsWith(`${must}:`)), `扫描面塌了 —— ${must} 里一个 grantLockedBonus( 调用点都没扫到`);
  }
  for (const { where, value } of sites) {
    assert.match(value, /^(['"]).*\1$|^`[^`]*`$/,
      `${where}:sourceType 不是字面量(${value})—— 判不了它会不会是 'cashback',改成字面量或在这里写清解析`);
    assert.doesNotMatch(value, /^['"`]cashback['"`]$/,
      `${where}:grantLockedBonus 传了 sourceType: 'cashback' —— 这笔真锁定奖金会被净亏 ②b 当成现金档占位行排除(漏扣,玩家多拿);`
      + '换一个 sourceType,或改走 PRD 2026-12-19-cashback-double-deduct 修法 B');
  }
});

test('⑤ 三个扣减项都用**毛额那同一个窗口**,没有第二个周期键', () => {
  // 各算一次窗口就会错位(PRD §3.4)。现金奖金复用 `where`(含 createdAt gte/lt),
  // 锁定奖金显式写同一对 start/end,返水走同一个窗口算出的 dayKeys。
  assert.match(body, /createdAt:\s*\{\s*gte:\s*start,\s*lt:\s*end\s*\}/);
  assert.doesNotMatch(code(regionFrom(body, 'const dayKeys', 'const loss =', '扣减查询段')), /previousPeriod|new Date\(/,
    '扣减段里自己算了另一个窗口 —— 与毛额窗口错位');
});

test('⑥ 全仓只有一个净亏实现 —— 不许冒出第二个「净亏」导出', () => {
  // 两套的形态是「同一笔亏损在两条活动里算出不同的数,而两处代码单看都对」(PRD §3.4)。
  // ⚠️ 这条**不能**写成「cashback.ts 里 `netLossByUser` 只出现一次」—— 同名第二份根本编译不过,
  //    那样的断言恒真;真正会发生的是**换个名字**再写一份。所以扫的是全仓的导出名。
  const found: string[] = [];
  for (const f of repoFiles(/^src\/.*\.tsx?$/)) {
    for (const m of read(f).matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(\w*[Nn]etLoss\w*)/g)) {
      found.push(`${f}:${m[1]}`);
    }
  }
  assert.ok(found.length >= 3, `扫描面塌了 —— 只找到 ${found.length} 个净亏导出`);
  assert.deepEqual(found.sort(), [
    'src/lib/cashback.ts:netLossByUser',
    'src/lib/cashback.ts:netLossPopulation',
    'src/lib/netLossSpec.ts:netLossAfterDeductions',
    'src/lib/providerTxnNet.ts:playerNetLossCents', // 三方 type 的净额口径(纯层),不是第二个净亏聚合
  ].sort(), `多出来的那个就是第二套净亏实现:${found.join(' / ')}`);
});

// ── 消费方逐个钉(合并成一条的话,删掉任一处照样绿)──────────────────────

test('⑦ 消费方 1/5 · 人群门槛(`netLossPopulation`)吃这个口径', () => {
  const pop = regionFrom(cashback, 'export const netLossPopulation', '\n};', '人群门槛');
  assert.match(pop, /await netLossByUser\(tenantId, start, end\)/);
});

test('⑧ 消费方 2/5 · 救援金发放(`promoSweepExecutor`)只走 provider,不自己聚合', () => {
  const src = read('src/lib/promoSweepExecutor.ts');
  assert.match(src, /POPULATION_REGISTRY\[spec\.trigger\.population\]/);
  assert.doesNotMatch(src, /gameRound\.groupBy|lotteryBet\.groupBy|providerTransaction\.groupBy/,
    'sweep 执行器自己聚合净亏了 —— 口径会与结算/试算漂移');
});

// ⚠️ **⑨⑩ 两条 2026-09-20 改过锚点与断言。** 改的原因不是它们判错了,是**被验的东西变了**:
// sweep 从「只有净亏一个人群」变成两个(净亏 / 净存款),所以这两处消费方都必须**按人群分派**。
// 要守的那句话一个字没变 —— **消费方不许自己再聚合一遍**(重造必然与结算漂移),
// 只是现在还多守一条:**不许写死某一个人群**(写死的表现是达标活动按净亏算钱)。
test('⑨ 消费方 3/5 · 玩家活动页预估吃这个口径(且按人群分派)', () => {
  const src = read('src/lib/promoPlayer.ts');
  const fn = regionFrom(src, 'async function sweepBasisFor(', '\n}\n', '活动页 sweep 基数');
  assert.match(fn, /await netLossByUser\(tenantId, start, now, \{ userId \}\)/,
    '活动页没在用净亏那个唯一实现');
  assert.match(fn, /await netDepositByUser\(tenantId, start, now, \{ userId \}\)/,
    '活动页没在用净存款那个唯一实现 —— 达标活动的卡片会显示净亏损的数');
  assert.match(fn, /population === 'netDeposit'/,
    '活动页没按人群分派 —— 写死一个人群的表现是另一类活动显示错的基数,零报错');
  assert.doesNotMatch(fn, /rebateSettlement|rewardGrant|bonusGrant|depositOrder|transaction\./,
    '活动页自己聚合了一遍 —— 预估与真发的数会对不上');
});

test('⑩ 消费方 4/5 · 后台试算(`promoDryRun`)吃这个口径(走注册表,不写死人群)', () => {
  const src = read('src/lib/promoDryRun.ts');
  const fn = regionFrom(src, 'async function dryRunSweep(', '\n}\n', '后台试算');
  assert.match(fn, /POPULATION_REGISTRY\[population\]/,
    '试算没走人群注册表 —— 那是「以后加人群不用回来改这里」的唯一保证');
  assert.doesNotMatch(fn, /netLossByUser|netDepositByUser/,
    '试算写死了某一个人群的聚合函数 —— 2026-09-20 修掉的正是这个形态:'
    + '达标活动的试算按净亏损算,运营看到的人数与金额跟真发的不是一回事');
  assert.doesNotMatch(fn, /rebateSettlement|rewardGrant\.groupBy|bonusGrant\.groupBy/,
    '试算自己扣了一遍 —— 运营看到的数与真发的对不上');
});

test('⑪ 消费方 5/5 · 后台今日输赢榜也跟着新口径(它吃的是同一个函数)', () => {
  // 榜上的数会跟着变小,这是「只有一个实现」的必然结果,不是漏改。
  const src = read('src/lib/tenantDashboard.ts');
  const fn = regionFrom(src, 'async function buildTop(', '\n}\n', '今日输赢榜');
  assert.match(fn, /await netLossByUser\(tenantId, w\.from, w\.to\)/);
});

// ── 人群算法:DSL 的枚举与域内注册表必须一一对应(2026-09-20)────────────────
//
// 两份清单分居两个文件是**有意的**:`promoRules.POPULATION_PROVIDERS` 是 DSL 的白名单
// (zod 用它拒掉没注册的名字),`cashback.POPULATION_REGISTRY` 是真正的实现表。
// 对不上的两种形态都静默:
//   · 枚举有、注册表没有 → 运营在下拉里选得到,执行器 `POPULATION_REGISTRY[...]` 取到
//     undefined,那条活动**永远不发钱且零报错**;
//   · 注册表有、枚举没有 → 能力做好了但配不出来(假配置面的镜像)。
// 用源码比对而不是 import:`cashback.ts` 带 server-only 且拉起 prisma,
// 而这条守卫要的只是两张名单。
test('人群算法:DSL 白名单与域内注册表逐项对应(多一个少一个都静默)', () => {
  const enumSrc = read('src/lib/promoRules.ts');
  const regSrc = read('src/lib/cashback.ts');

  const enumLine = regionFrom(enumSrc, 'export const POPULATION_PROVIDERS', ';', 'DSL 人群白名单');
  const names = [...enumLine.matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]);
  // 前置断言取 **≥1 而不是 ≥2**:它防的是「正则失效解析出 0 项 → 下面两个循环空转」,
  // 不该顺便把「将来只剩一个人群」也判成失败(那会让一次正当的删除红在一条无关的断言上)。
  assert.ok(names.length >= 1, `白名单一项都没解析出来,解析写法可能失效了:${enumLine}`);

  const regBlock = regionFrom(regSrc, 'export const POPULATION_REGISTRY', '\n};', '人群注册表');
  for (const n of names) {
    assert.match(regBlock, new RegExp(`\\b${n}:`),
      `人群「${n}」在 DSL 白名单里,但注册表里没有 —— 运营选得到、执行器取不到,活动永远不发钱且零报错`);
  }
  const registered = [...regBlock.matchAll(/^\s*([A-Za-z]+):/gm)].map((m) => m[1]);
  assert.ok(registered.length >= 1, `注册表一项都没解析出来,解析写法可能失效了:${regBlock}`);
  for (const r of registered) {
    assert.ok(names.includes(r),
      `人群「${r}」在注册表里实现了,但 DSL 白名单里没有 —— 能力做好了却配不出来`);
  }
});
