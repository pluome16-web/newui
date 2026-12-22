import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import {
  capBlock, capBlockText, capPlayerLine, capStopsWholeRule, capSummaryText, capsDeclared, capsFromLimits,
  type CapFacts, type CapSpec,
} from '../src/lib/promoCapSpec';
import { parseRuleSpec } from '../src/lib/promoRules';
import { runDryRunGates } from '../src/lib/promoDryRunGates';
import { compileGraph, decompileSpec, emptyGlobals, emptyGraph, capsSummaryOf, type RuleGraph } from '../src/lib/promoBlocks';

const ROOT = join(__dirname, '..');

const facts = (p: Partial<CapFacts> = {}): CapFacts => ({
  dayGrantedCents: 0n, totalGrants: 0, distinctUsers: 0, userAlreadyIn: false, userDayGrantedCents: 0n, ...p,
});

// ── 每日发放上限 ───────────────────────────────────────────────────────────
test('每日上限用 strict 比较式:已发 + 本笔 > 上限 才拦', () => {
  const spec: CapSpec = { dailyCapCents: 100_000n };
  // 恰好用完:允许(1000 已发 0,这一笔正好 1000)
  assert.equal(capBlock(spec, facts(), 100_000n), null, '正好用完这一笔该放行');
  // 超一分就拦
  assert.equal(capBlock(spec, facts(), 100_001n), 'daily-cap');
  // 已发 99900,这一笔 500 → 会超 400,必须拦
  assert.equal(capBlock(spec, facts({ dayGrantedCents: 99_900n }), 500n), 'daily-cap',
    '写成「已发 >= 上限」的话这一笔会照发,运营说好的封顶被击穿 $4');
  assert.equal(capBlock(spec, facts({ dayGrantedCents: 99_900n }), 100n), null, '还差 100 时这一笔该放行');
});

test('每日上限为 0 或未配 = 不限', () => {
  assert.equal(capBlock({ dailyCapCents: 0n }, facts({ dayGrantedCents: 10n ** 9n }), 1n), null);
  assert.equal(capBlock({}, facts({ dayGrantedCents: 10n ** 9n }), 1n), null);
  assert.equal(capBlock(null, facts(), 1n), null);
});

// ── 总笔数 ────────────────────────────────────────────────────────────────
test('总笔数:到数即停,不看这一笔多大', () => {
  const spec: CapSpec = { totalGrants: 3 };
  assert.equal(capBlock(spec, facts({ totalGrants: 2 }), 1n), null);
  assert.equal(capBlock(spec, facts({ totalGrants: 3 }), 1n), 'total-grants');
  assert.equal(capBlock(spec, facts({ totalGrants: 99 }), 1n), 'total-grants');
});

// ── 总人数:本批最容易写错的一条 ────────────────────────────────────────────
test('总人数:满了之后老玩家仍能继续领,只挡新玩家', () => {
  const spec: CapSpec = { totalUsers: 100 };
  // 新玩家、名额已满 → 拦
  assert.equal(capBlock(spec, facts({ distinctUsers: 100, userAlreadyIn: false }), 1n), 'total-users');
  // **已参与过的人不受它约束** —— 漏掉这一条的形态是「限 100 人、每人 3 次」的活动,
  // 第 100 个人领完第一次之后那 100 个人的第二三次全部停发,而三个数看起来都没满。
  assert.equal(capBlock(spec, facts({ distinctUsers: 100, userAlreadyIn: true }), 1n), null,
    '已参与的玩家被总人数闸挡住了 —— 限领次数从此形同虚设');
  // 还没满:新玩家放行
  assert.equal(capBlock(spec, facts({ distinctUsers: 99, userAlreadyIn: false }), 1n), null);
});

// ── 三档同时满时先报哪一个 ─────────────────────────────────────────────────
test('三档同时满:先报可恢复的那一档(每日)', () => {
  const spec: CapSpec = { dailyCapCents: 100n, totalGrants: 1, totalUsers: 1 };
  const f = facts({ dayGrantedCents: 100n, totalGrants: 1, distinctUsers: 1 });
  assert.equal(capBlock(spec, f, 1n), 'daily-cap',
    '先报了不会恢复的那一档,运营会跑去白改一条其实不用改的配置');
});

test('撞闸之后整条活动停不停:每日/总笔数停,总人数只挡新人', () => {
  assert.equal(capStopsWholeRule('daily-cap'), true);
  assert.equal(capStopsWholeRule('total-grants'), true);
  assert.equal(capStopsWholeRule('total-users'), false,
    '把总人数也当成整条停的话,周期结算里老玩家这一轮该拿的钱会被一起跳过');
});

// ── 给运营的话 ────────────────────────────────────────────────────────────
test('拒绝话术必须说得出是哪一档、现在是多少、会不会恢复', () => {
  const spec: CapSpec = { dailyCapCents: 100_000n, totalGrants: 50, totalUsers: 10 };
  const daily = capBlockText('daily-cap', spec, facts({ dayGrantedCents: 99_900n }));
  assert.match(daily, /\$1,000\.00/, '没说上限是多少');
  assert.match(daily, /\$999\.00/, '没说今天已经发了多少');
  assert.match(daily, /恢复/, '没说明天会自己恢复 —— 运营会去动配置');

  const grants = capBlockText('total-grants', spec, facts({ totalGrants: 50 }));
  assert.match(grants, /50 笔/);
  assert.match(grants, /不会自动恢复/, '没说它不会恢复');

  const users = capBlockText('total-users', spec, facts({ distinctUsers: 10 }));
  assert.match(users, /已参与的玩家仍可继续领/, '没说清老玩家不受影响');
});

test('底栏那句话:没配就不说话,配了要逐项说出来', () => {
  assert.equal(capSummaryText(null), null);
  assert.equal(capSummaryText({}), null);
  assert.equal(capSummaryText({ dailyCapCents: 0n, totalUsers: 0, totalGrants: 0 }), null, '全是 0 等于没配');
  const t = capSummaryText({ dailyCapCents: 50_000n, totalUsers: 100, totalGrants: 300 })!;
  assert.match(t, /\$500\.00/); assert.match(t, /300 笔/); assert.match(t, /100 人/);
});

test('capsDeclared:一个都没配就不该走那条路径(热路径上的锁与三次聚合)', () => {
  assert.equal(capsDeclared(null), false);
  assert.equal(capsDeclared({ dailyCapCents: null, totalUsers: null, totalGrants: null }), false);
  assert.equal(capsDeclared({ totalGrants: 1 }), true);
});

test('配置里的金额是最小单位字符串,转 bigint 只有这一处', () => {
  assert.deepEqual(capsFromLimits({ dailyCapCents: '100000' }),
    { dailyCapCents: 100_000n, totalUsers: null, totalGrants: null });
  assert.equal(capsFromLimits({ perUser: { max: 1 } } as never), null, '只配了限领却造出了一份闸');
  assert.equal(capsFromLimits(null), null);
});

// ── 配置面:配得出来、存得进去、读得回来 ────────────────────────────────────
const graphWith = (g: Partial<ReturnType<typeof emptyGlobals>>): RuleGraph => ({
  ...emptyGraph(),
  blocks: [
    { id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] },
    {
      id: 'r', type: 'reward.bonus', state: 'filled', guessed: [],
      values: {
        formula: 'fixed', amountCents: '500', wageringMultiplier: 1,
        wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES', expiryDays: 7, maxConvertCents: null,
      },
    },
  ],
  globals: { ...emptyGlobals(), perUserMax: 1, ...g },
});

test('往返:三个数能编译出去、过 zod、再原样读回来', () => {
  const g = graphWith({ dailyCapCents: '100000', totalUsers: 100, totalGrants: 300 });
  const spec = compileGraph(g) as { limits: { dailyCapCents?: unknown; total?: unknown } };
  assert.equal(spec.limits.dailyCapCents, '100000', '每日上限没进配置 —— 保存一次就丢了');
  assert.deepEqual(spec.limits.total, { users: 100, grants: 300 });
  assert.equal(parseRuleSpec(spec).ok, true, '带总量闸的配置过不了 zod');

  const back = decompileSpec(spec);
  assert.ok(back.ok);
  assert.equal(back.graph.globals.dailyCapCents, '100000');
  assert.equal(back.graph.globals.totalUsers, 100);
  assert.equal(back.graph.globals.totalGrants, 300);
});

test('没配就不写这几个键(内容指纹不许凭空漂)', () => {
  const l = (compileGraph(graphWith({})) as { limits: Record<string, unknown> }).limits;
  assert.equal('total' in l, false, '没配总量却写了 total 键 —— 存量活动的内容指纹会整批变一次');
  assert.equal('dailyCapCents' in l, false);
  // 只配一项时,另一项也不写。
  const one = (compileGraph(graphWith({ totalUsers: 50 })) as { limits: { total: Record<string, unknown> } }).limits;
  assert.deepEqual(one.total, { users: 50 }, '只配了人数却把笔数也写了进去');
});

test('底栏那句话与判定层同一个措辞来源', () => {
  const gl = { ...emptyGlobals(), dailyCapCents: '50000', totalUsers: 100 };
  assert.equal(capsSummaryOf(gl), capSummaryText({ dailyCapCents: 50_000n, totalUsers: 100, totalGrants: null }),
    '底栏自己拼了一句 —— 同一条活动会在两个地方说两个数');
  assert.equal(capsSummaryOf(emptyGlobals()), null);
});

// ── 接线(②⁗:判定写对了、四条发放路径没接,故障形态一模一样)────────────────
test('接线:四条发放路径都在事务第一行过了这道闸', () => {
  // **逐条各钉一条**(②⁷):合成「至少有一处调了 assertCapsInTx」的话,
  // 删掉其中任意一条路径照样绿 —— 而那正是「有一条路径在绕过上限」的形态。
  const sites: Array<[string, string]> = [
    ['src/lib/promoExecutor.ts', '事件(充值 / 投注)'],
    ['src/lib/promoProgressStore.ts', '进度(挑战类)'],
    // ⚠️ **周期结算那条路的发钱代码 2026-09-18(批 3)搬进了 `promoGrantCore.ts`** ——
    // 搬的理由是人工审核:批准之后发的那一笔与定时结算发的那一笔必须是**同一段代码**
    // (两个调用点各写一份的形态是「两条路发出去的钱账本形状不一样」,而每一处单看都对)。
    // **这一行断言的内容一个字没改**,只换了它指的那个文件。
    ['src/lib/promoGrantCore.ts', '周期结算(返现)'],
    ['src/lib/promoInvocationExecutor.ts', '运营手动'],
  ];
  for (const [file, label] of sites) {
    const src = readFileSync(join(ROOT, file), 'utf8');
    assert.match(src, /await assertCapsInTx\(tx, \{/,
      `${label} 这条发放路径没过总量闸 —— 运营配了上限,这一类活动照发`);
  }
});

test('接线:总量闸的锁排在同一个事务里其它 promo 锁之前(ABBA)', () => {
  // 四条路径各有别的 advisory 锁;两把锁在**同一个事务**里顺序相反才是死锁的构成条件,
  // 所以判据必须切到那个事务体里去看 —— 按整个文件找第一处 `pg_advisory_xact_lock`
  // 会撞上别的事务(进度段一就自己带一把锁,而它压根不取总量闸那把),
  // 红在一条完全正确的代码上。**红在正确的代码上比不扫更糟,它会被人关掉。**
  const cases: Array<[string, string, string]> = [
    ['src/lib/promoExecutor.ts', '      const res = await prisma.$transaction(async (tx) => {', '事件'],
    ['src/lib/promoProgressStore.ts', 'export async function grantIfReached', '进度段二'],
    ['src/lib/promoGrantCore.ts', '  return prisma.$transaction(async (tx) => {', '周期结算'],
    ['src/lib/promoInvocationExecutor.ts', '    const res = await prisma.$transaction(async (tx) => {', '运营手动'],
  ];
  for (const [file, anchor, label] of cases) {
    const src = readFileSync(join(ROOT, file), 'utf8');
    const body = regionFrom(src, anchor, null, `总量闸锁序(${label})`);
    const cap = body.indexOf('await assertCapsInTx(tx, {');
    assert.ok(cap >= 0, `${label}:事务体里没有总量闸`);
    const lock = body.indexOf('pg_advisory_xact_lock');
    // 周期结算与运营手动这两条事务里没有别的 advisory 锁,那就没有锁序问题。
    if (lock >= 0) {
      assert.ok(cap < lock, `${label}:总量闸排到了同一事务里别的 advisory 锁后面 —— 与另外几条路径构成 ABBA`);
    }
  }
});

test('接线:撞闸的异常继承预算异常,四处 catch 才不用各加一次 instanceof', () => {
  // ⚠️ **类定义搬到了 `rewardBudget.ts`**(2026-09-12,一次 CI 红换来的):
  // `class X extends Y` 的父类在**模块求值期**就要拿到,而 `promoCaps` 与 `rewardBudget`
  // 之间有一条早就存在的 import 环,在 `promoCaps` 里写 `extends` 会炸
  // `Cannot access 'RewardBudgetError' before initialization`。
  // 守卫跟着搬 —— **钉的是「继承关系还在」,不是「它写在哪个文件」**。
  const src = readFileSync(join(ROOT, 'src/lib/rewardBudget.ts'), 'utf8');
  assert.match(src, /class PromoCapError extends RewardBudgetError/,
    '不继承的话,四条路径的 catch 会把「今天发完了」当成系统故障反复重试');
  // 既有的 `import { PromoCapError } from './promoCaps'` 靠这条再导出活着。
  assert.match(readFileSync(join(ROOT, 'src/lib/promoCaps.ts'), 'utf8'),
    /export \{ PromoCapError \} from '\.\/rewardBudget';/,
    'promoCaps 不再导出 PromoCapError —— 四条发放路径的 import 会断');
  // 运营手动那条路要**先**判 PromoCapError:它的 catch 把 RewardBudgetError 翻成
  // 「预算不足」,不先接就会让运营去改一个不用改的数。
  const inv = readFileSync(join(ROOT, 'src/lib/promoInvocationExecutor.ts'), 'utf8');
  const capAt = inv.indexOf('e instanceof PromoCapError');
  const budAt = inv.indexOf('e instanceof RewardBudgetError');
  assert.ok(capAt > 0 && capAt < budAt, '运营手动那条路会把「今天发完了」报成「预算不足」');
});

test('试算真的会被总量闸拦下,而且日界按租户时区切', () => {
  // **行为断言,不是 grep**:第一版这里还写了一条「源码里不许出现 dailyCapCents 的比较式」,
  // 证伪时发现它拦不住任何一种真实写法(`(x ?? 0n) < 0n` 就绕过去了)——
  // 一条不会红的守卫是装饰,已删。要证明「试算与执行器同口径」,只能喂真实数据跑一遍。
  const day = (h: number, i = 0) => new Date(Date.UTC(2026, 7, 1, h, i));
  const r = runDryRunGates({
    riskBands: new Map(), priorCounts: new Map(),
    budgetCents: null, grantedCents: 0n, strict: true, offsetMin: 480,
    caps: { dailyCapCents: 1_000n },
    hits: [
      // 租户本地 8/1:UTC 8/1 00:00 与 8/1 10:00 都落在同一个本地日(UTC+8)
      { userId: 'a', amountCents: 600n, occurredAt: day(0) },
      { userId: 'b', amountCents: 600n, occurredAt: day(10) },   // 同一天,超了 → 拦
      { userId: 'c', amountCents: 600n, occurredAt: day(16) },   // 本地已是 8/2 → 新的一天,放行
    ],
  });
  assert.equal(r.blocked.caps.count, 1, '每日上限没在试算里生效 —— 「试算说会发、真跑不发」');
  assert.equal(r.granted, 2);
  assert.equal(r.grantedCents, 1_200n, '第三笔跨了租户本地日却被算进前一天');
});

test('试算的总人数闸与执行器同口径:老玩家不占新名额', () => {
  const at = (i: number) => new Date(Date.UTC(2026, 7, 1, 0, i));
  const r = runDryRunGates({
    riskBands: new Map(), priorCounts: new Map(),
    budgetCents: null, grantedCents: 0n, strict: true, offsetMin: 480,
    caps: { totalUsers: 2 },
    hits: [
      { userId: 'a', amountCents: 100n, occurredAt: at(0) },
      { userId: 'b', amountCents: 100n, occurredAt: at(1) },
      { userId: 'a', amountCents: 100n, occurredAt: at(2) },   // 老玩家,名额满了也该放行
      { userId: 'c', amountCents: 100n, occurredAt: at(3) },   // 新玩家 → 拦
    ],
  });
  assert.equal(r.granted, 3, '老玩家的第二笔被人数闸挡了 —— 与执行器口径不一致');
  assert.equal(r.blocked.caps.count, 1);
});

// ── 玩家那一侧 ────────────────────────────────────────────────────────────
// 后台三面全绿而玩家看到的三句话全是错的 —— 本项目 2026-08-01 实证过一次,
// 根因是没有任何东西站在玩家那一侧看。这几条就是站在那一侧的。
test('玩家文案:三档各说各的,且不许泄露平台的内部额度', () => {
  const daily = capPlayerLine('daily-cap');
  const grants = capPlayerLine('total-grants');
  const users = capPlayerLine('total-users');
  assert.notEqual(daily, grants); assert.notEqual(grants, users);
  assert.match(daily, /明天/, '「今天发完了」没说明天还有 —— 玩家会以为活动结束了');
  for (const t of [daily, grants, users]) {
    assert.doesNotMatch(t, /\d/, `玩家文案里出现了数字:「${t}」—— 内部额度不该给玩家看`);
    // 「已发」不在这张表里:「名额已发完」对玩家是人话。禁的是**内部额度的词** ——
    // 「上限」「额度」「笔」「人」这类一说出来就等于把平台的数字交出去。
    assert.doesNotMatch(t, /上限|额度/, `玩家文案用了运营的词:「${t}」`);
  }
});

test('接线:玩家页取了总量闸,且两个状态的判定顺序没反', () => {
  // ⚠️ 这条**只证明接线与顺序**,不证明「取的是这个玩家自己的视角」——
  // 证伪时把 `playerCapBlocks` 里的 `userAlreadyIn` 写死成 false(老玩家被误标已满),
  // 这条一动不动。源码守卫分不出「同一个符号此刻指的是什么」(纪律 ②ˣ),
  // 那一半只能靠真库跑:`scripts/e2e-promo-caps.ts` ⑧。
  const src = readFileSync(join(ROOT, 'src/lib/promoPlayer.ts'), 'utf8');
  assert.match(src, /await playerCapBlocks\(tenantId, userId \?\? '', capRules, offsetMin, now\)/,
    '玩家页没取总量闸 —— `full` 这个状态永远不会出现,而卡片照写「去充值」');
  // **顺序承重**:先判「他自己领满了」,再判「活动发完了」。反过来的话,
  // 一个已经领满的人会看到「名额已满」,而他该看到的是「你已经参加过了」。
  const perUserAt = src.indexOf("state = 'participated'");
  const fullAt = src.indexOf("state = 'full'");
  assert.ok(perUserAt > 0 && fullAt > 0, '两个状态分支都要在');
  assert.ok(perUserAt < fullAt, '「已参与」被「名额已满」盖住了 —— 玩家拿到的下一步指引是错的');
});

test('接线:玩家卡片上,名额满了不许再给「去充值」按钮', () => {
  // 两边各对一半:**路径取远端**(活动页随「优惠中心」改版移进了 `(promo)` 路由组),
  // **断言取本地**(`outside` 那一档是本地那条线加的,合并后的源码里确实是两态一起判)。
  // 各取一半不是折中 —— 拿旧断言配新路径的话,守卫会漏掉「不在活动时段」那一态。
  const src = readFileSync(join(ROOT, 'src/app/(promo)/promotions/PromotionsClient.tsx'), 'utf8');
  // X21b:`running`(周期返现「本期不参与结算」)也要说出来,三档一起判;渲染行为另由 test/promoUnsettledNote.test.ts 钉。
  // X23:再加三档(「目前不符合参与条件」),渲染行为由 test/promoPlayerConditions.test.ts 钉;这里仍钉原来那三档在场。
  assert.match(src, /\(p\.state === 'full' \|\| p\.state === 'outside' \|\| p\.state === 'running'[^)]*\) && p\.stateNote/,
    '卡片没有「名额已满」这一档 —— 玩家看不出自己为什么参加不了');
  // CTA 的渲染条件一律是 `state === 'available'`,所以 full 天然拿不到按钮;
  // 这条钉的是**那个条件不许被放宽**(改成 `!== 'participated'` 之类的形态最常见)。
  const ctas = src.match(/p\.state === 'available' && \(?p\.kind === '\w+'/g) ?? [];
  // 批 4 从 3 变 4(加了账户类的「去绑定收款地址」)。**这个数要跟着改** ——
  // 它钉的不是「恰好三颗按钮」,是「每一颗按钮都挂在 `state === 'available'` 上」。
  assert.equal(ctas.length, 4, 'CTA 的渲染条件变了 —— 确认「名额已满」的卡片仍然拿不到按钮');
  // 更直接的那一半:**全文不许出现放宽过的条件**。上面那条数数字,下次加按钮时
  // 有人会顺手把数字改大;这一条不依赖数量 —— 出现 `!== 'participated'` 这类写法就红。
  assert.doesNotMatch(src, /p\.state !== '(participated|full|outside)'/,
    'CTA 的渲染条件被放宽成「不等于某个状态」—— 那会让名额已满 / 不在时段的卡片也拿到按钮');
});
