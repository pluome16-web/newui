import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRuleSpec } from '../src/lib/promoRules';
import { regionFrom } from './sliceAt';
import { compileGraph, decompileSpec, emptyGraph, emptyGlobals, defaultValues } from '../src/lib/promoBlocks';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

// 活动叠加(2026-09-20,PRD `docs/prd/2026-09-20-stacking-and-per-user-caps.md`)。
//
// ── 这一组守的是什么 ────────────────────────────────────────────────────────
// 「一笔充值只发一条活动」此前由**两样东西**共同维持,而它们长得很像:
//   ① 执行器的循环出口(发出一笔就 return);
//   ② 事务内那道 `bonusGrant.findFirst({ tenantId, userId, sourceRef })` —— **不带 ruleId**。
// 只拆 ① 会拆出一个静默缺陷:第二条规则走到 ②,被判成「本单已发过」→ 计进 `deduped`,
// 表现是**运营勾了「可叠加」而第二笔就是不发,后台显示的是幂等去重**。
// 所以下面把 ① ② 各钉一条,**不许合并**(纪律 ②⁷)。

// ── ① spec 层:默认不叠,且不许给 default ──────────────────────────────────

const DEPOSIT_SPEC = {
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '500' }, params: {} }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
};

test('叠加开关:**省略时 spec 里不许冒出这个键**(存量内容指纹不许漂)', () => {
  const r = parseRuleSpec(DEPOSIT_SPEC);
  assert.ok(r.ok, `基准 spec 过不了校验:${r.ok ? '' : JSON.stringify(r.issues)}`);
  assert.ok(!('stackable' in (r.spec.limits as Record<string, unknown>)),
    'zod 给 stackable 补了默认值 —— 存量 spec parse 之后形状变了、contentHash 跟着漂,'
    + '表现是一批没人改过的活动集体变成新版本');
  assert.ok(!('perUserDailyCapCents' in (r.spec.limits as Record<string, unknown>)),
    '每人每日上限同理,不许给默认值');
});

test('叠加开关:配上去要能存下来,两个值都认', () => {
  for (const v of [true, false]) {
    const r = parseRuleSpec({ ...DEPOSIT_SPEC, limits: { stackable: v } });
    assert.ok(r.ok, `stackable=${v} 存不下来:${r.ok ? '' : JSON.stringify(r.issues)}`);
    assert.equal((r.spec.limits as { stackable?: boolean }).stackable, v);
  }
});

// ── ② 选择器:把它带出去,且默认安全侧 ────────────────────────────────────

test('选择器把 stackable 带给执行器,**省略时是 false**(安全侧默认)', () => {
  const src = read('src/lib/promoRuleEval.ts');
  const region = regionFrom(src, 'perUserMax: spec.limits.perUser?.max', '\n', '选择器构造 RulePick');
  assert.ok(region.length > 0);
  assert.match(src, /stackable: spec\.limits\.stackable === true/,
    '选择器没把 stackable 带出去,或没写成 `=== true`(写成 `?? false` 以外的兜底时,'
    + '一个畸形值会被当成"可叠加" —— 那是往不安全的方向兜底)');
});

// ── ③ 执行器:幂等锚必须逐规则 ────────────────────────────────────────────

test('③ 幂等锚**收窄到逐规则** —— 跨规则锚会让「可叠加」静默失效', () => {
  const src = read('src/lib/promoExecutor.ts');
  const fn = regionFrom(src, 'const onThisOrder = await tx.bonusGrant.findMany(', 'if (!pick.stackable', '执行器的本单探针');
  assert.match(fn, /sourceRef: grantRef/, '探针不再按本单查了');
  assert.match(fn, /const isMine =/,
    '探针没有区分「本规则发的」与「别人发的」 —— 那正是跨规则锚的形态:'
    + '第二条可叠规则会被判成「本单已发过」,计进 deduped,而运营看到的是一切正常');
  assert.match(fn, /rule\.sourceCampaignId \? g\.campaignId === rule\.sourceCampaignId : g\.ruleId === rule\.id/,
    '「哪些行算本规则发的」没有沿用 perUser 复检那一处的口径 —— 两套口径必然漂');
  assert.doesNotMatch(fn, /NOT:\s*\{/,
    '用了 `NOT: { ruleId }` —— SQL 的 `<> x` **排除 NULL**,而历史行的 ruleId 可能为空,'
    + '那些行不算「别人发过」,互斥被静默削弱');
});

// ── ④ 执行器:互斥判定只有一处,且循环不早停 ──────────────────────────────

test('④ 互斥判定在探针里:我不可叠 + 本单已有别人发过 → 让位', () => {
  const src = read('src/lib/promoExecutor.ts');
  assert.match(src, /if \(!pick\.stackable && onThisOrder\.length > 0\) \{ return null; \}/,
    '互斥判定不见了或改了形状 —— 它是「两条都不可叠时只发一条」的唯一落点');
});

test('④′ 循环**不早停**,但没有可叠活动时不许白跑(等价性,不是优化)', () => {
  const src = read('src/lib/promoExecutor.ts');
  assert.match(src, /const stillWorth = result\.viable\.slice\(result\.viable\.indexOf\(pick\) \+ 1\)\.some\(\(p\) => p\.stackable\)/,
    '循环出口没有按「后面还有没有可叠的」判 —— 要么可叠活动永远轮不到(早停),'
    + '要么今天所有租户每条规则都多开一个事务 + 一次探针(白跑)');
  // ⚠️ **下面三条必须逐个分支各钉一条,不许写成「这段里有 `continue`」。**
  // 第一版就是那么写的,证伪时**没红**:把「发出一笔就 return」改回去之后,
  // `continue` 和 `if (!stillWorth) return` 在别的分支里仍然在,断言照样命中 ——
  // 一条断言盖了三个落点,守的就从「每一处都对」悄悄变成了「还剩至少一处」(纪律 ②⁷)。
  const tail = regionFrom(src, 'const stillWorth =', 'catch (e)', '循环出口');
  assert.match(tail, /if \(res === null\) \{ summary\.deduped \+= 1; if \(!stillWorth\) return; continue; \}/,
    '幂等/互斥短路那一支没有按 stillWorth 判 —— 它一 return,排在后面的可叠活动就永远轮不到');
  assert.match(tail, /if \(res\.granted\) \{ summary\.granted \+= 1; if \(!stillWorth\) return; continue; \}/,
    '**发放成功那一支退回了「发出一笔即停」** —— 这是叠加失效最直接的形态:'
    + '主力奖励一命中就停,渠道加赠永远发不出来');
  assert.match(tail, /summary\.deduped \+= 1;\n {6}if \(!stillWorth\) return;\n {6}continue;/,
    '第三支(既没发也不是幂等)没按 stillWorth 判');
});

// ── ⑤ 回读:两个资金参数都要出现在确认页上 ────────────────────────────────

test('⑤ 两个新参数都进回读(漏一个 = 确认页上看不见的资金参数)', () => {
  const src = read('src/lib/specReadback.ts');
  assert.match(src, /limits\.perUserDailyCapCents/, '每人每日上限没进回读');
  assert.match(src, /limits\.stackable/, '叠加开关没进回读 —— 这条活动会不会与别的同时发,'
    + '是运营点「确认」之前必须看见的资金参数');
});

// ── ⑥ 运营入口:后端放开了,后台得点得到(否则是假配置面)──────────────────
//
// 盘点 I-5 那条:积木台的原始配置框只读,没有对应控件 = 运营配不出来。
// 两个新键都长在 `limits` 上,而 `limits` 那几项是**手工接的**(不像条件字段那样
// 从清单自动派生),所以漏一个不会有任何东西报错 —— 只会让运营配不出那个能力。

test('⑥ 两个新开关在积木台的 globals 里,且默认是安全侧', () => {
  const g = emptyGlobals() as unknown as Record<string, unknown>;
  assert.ok('stackable' in g, '积木台的全局项里没有「可叠加」—— 运营配不出来');
  assert.ok('perUserDailyCapCents' in g, '积木台的全局项里没有「每人每日上限」');
  assert.equal(g.stackable, false, '叠加默认开 —— 线上所有在跑的充值活动当场变成可叠加');
  assert.equal(g.perUserDailyCapCents, null, '每人每日上限默认不是「不限」');
});

test('⑥′ 编译:`stackable=false` 时**整个键都不写进 spec**(存量指纹不许漂)', () => {
  const g = emptyGraph();
  g.blocks.push({ id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] });
  g.blocks.push({ id: 'r', type: 'reward.cash', values: { ...defaultValues('reward.cash'), amountCents: '500' }, state: 'filled', guessed: [] });
  const spec = compileGraph(g) as { limits?: Record<string, unknown> };
  assert.ok(!('stackable' in (spec.limits ?? {})),
    '没打开叠加却把 `stackable: false` 写进了配置 —— 一批没人动过的活动会集体变成新版本');
  assert.ok(!('perUserDailyCapCents' in (spec.limits ?? {})), '没配每人每日上限却写了这个键');
});

test('⑥″ 往返不丢:打开叠加 + 配了每人每日上限,compile → decompile → compile 逐字相同', () => {
  const g = emptyGraph();
  g.globals.stackable = true;
  g.globals.perUserDailyCapCents = '5000';
  g.blocks.push({ id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] });
  g.blocks.push({ id: 'r', type: 'reward.cash', values: { ...defaultValues('reward.cash'), amountCents: '500' }, state: 'filled', guessed: [] });
  const spec1 = compileGraph(g);
  assert.equal((spec1 as { limits: { stackable?: boolean } }).limits.stackable, true);
  const back = decompileSpec(spec1 as never);
  assert.ok(back.ok, `配了新键的活动打不开成积木:${back.ok ? '' : back.reason}`);
  assert.equal(back.graph.globals.stackable, true, '往返之后「可叠加」丢了 —— 运营打开再保存就把它关掉了');
  assert.equal(back.graph.globals.perUserDailyCapCents, '5000', '往返之后每人每日上限丢了');
  assert.deepEqual(compileGraph(back.graph), spec1, '往返一圈变了样');
});

test('⑥‴ 后台真的有这两个控件(typecheck 看不见「界面上有没有这个框」)', () => {
  const src = read('src/app/admin/promo-rules/PromoBuilder.tsx');
  assert.match(src, /onChangeCents=\{\(c\) => onChange\(\{ globals: \{ perUserDailyCapCents/,
    '后台没有「每人每日上限」那个输入框 —— 引擎认这个键而运营点不到,就是假配置面');
  assert.match(src, /onChange=\{\(v\) => onChange\(\{ globals: \{ stackable: v \} \}\)\}/,
    '后台没有「可叠加」那个开关');
  // 优先级那句说明在叠加上线后不再总是对的,改了就别改回去
  assert.doesNotMatch(src, /一笔充值只会命中一条充值活动,按这个数从大到小逐条试,发出一笔即停/,
    '「匹配优先级」的说明还是旧的那句 —— 可叠加的活动会继续往下试,那句话对它们是错的');
});
