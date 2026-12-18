import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockDef, compileGraph, condType, decompileSpec, emptyGlobals, type RuleGraph } from '../src/lib/promoBlocks';
import { buildSegmentWhere, type Segment } from '../src/lib/segmentSpec';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CONDITION_FIELDS, EVENT_FIELDS_BY_TRIGGER } from '../src/lib/promoRules';
import { conditionsMet } from '../src/lib/promoRuleEval';

// ── 配对守卫:白名单 ↔ 求值器 ────────────────────────────────────────────────
// 白名单开字段、求值器 fieldValue 没接线 → 条件永不命中、规则静默停发,零报错(#221 同型;
// 本轮 E2E 实测抓到 valueBand 就是这么漏的)。给每个字段一份"应命中"的样例,逐字段断言
// 单条件求值为真 —— 新加白名单字段而没配样例/没接线,这里直接红。
test('配对守卫:CONDITION_FIELDS 每个字段都能被求值器取到并命中', () => {
  const player = {
    vipLevel: 3, country: 'CN', status: 'ACTIVE', daysSinceRegister: 10,
    checkinStreak: 2, tags: ['vip-care'], valueBand: 'A', lifecycle: 'churned', churnScore: 62,
  };
  // 批 1:账户当前状态。`hasWithdrawnInWindow` **只有周期结算填得出来**,
  // 但这道守卫只关心「求值器取不取得到值」,所以夹具里四项都给。
  const accountState = {
    balanceCents: 1_500n, hasWithdrawnInWindow: true, hasOpenWagering: true, depositedEver: true,
    // 回归存送那两个(2026-09-20)。给真值是有意的 —— 这道守卫问的是
    // 「求值器取不取得到」,喂 undefined 的话它会因为 fail-closed 判不满足而红,
    // 而那与「断链」长得一模一样。fail-closed 本身由 `promoAccountState.test.ts` 逐条钉。
    daysSinceLastDeposit: 30, daysSinceLastLogin: 45,
  };
  // **两个事件型各一份上下文**(地基批 1)。合一份是做不到的:`event.*` 按事件型取值,
  // 用充值事件去测 `event.win` 必然取不到 —— 那正是这道守卫要防的断链形态。
  // 字段用哪份 ctx 由 EVENT_FIELDS_BY_TRIGGER 决定,**不在这里另写一张归属表**
  // (两张表必然漂移,而漂移后守卫会用错的 ctx 测出"通过")。
  const ctxByEvent: Record<string, unknown> = {
    'deposit.credited': {
      // 批 3:支付方式与链跟着进夹具 —— 不补的话新字段会「配得出来、取不到值」,
      // 而那正是这道守卫存在的理由。
      // 批 1:`depositIndexToday`(当天第几笔)同理。
      event: { kind: 'deposit', anchor: 'o1', usdCents: 5000n, depositIndex: 1, depositIndexToday: 1, method: 'crypto', network: 'ARBITRUM', currency: 'USDT' },
      player,
      // 批 1:账户当前状态**不在 `player` 里,在 `accountState` 里**(取值代价不同,
      // 只在真有规则用到时才解析)。不喂的话这四个字段「配得出来、取不到值」,
      // 而那正是这道守卫存在的理由(它当场就红了)。
      accountState,
    },
    // 账户类三型(批 4)。**三型各一份 ctx**,不合成一份 —— 三者的载荷完全不同,
    // 合成的话「绑定送」配「经推广注册」也会测成通过,而求值端本该取不到值。
    'user.registered': { event: { kind: 'account', event: 'user.registered', referred: true }, player, accountState },
    'user.login': { event: { kind: 'account', event: 'user.login', twoFactor: true }, player, accountState },
    'wallet.bound': { event: { kind: 'account', event: 'wallet.bound', addressFamily: 'TRON' }, player, accountState },
    'bet.settled': {
      event: { kind: 'bet', anchor: 'r1', betUsdCents: 2000n, payoutUsdCents: 4000n, win: true, game: 'dice', multiplier: 2, provider: 'inhouse' },
      player,
      // 批 3:分类与场馆**不在事件载荷里**,由执行器查目录解析后喂进 ctx ——
      // 所以夹具也得喂。不喂的话这两个字段会「配得出来、取不到值」,
      // 而那正是这道守卫存在的理由(它当场就红了)。
      gameScope: { categoryKey: 'originals', venueKey: 'venue-originals' },
      accountState,
    },
  };
  const ownerOf = (field: string): string | undefined =>
    Object.keys(EVENT_FIELDS_BY_TRIGGER).find((ev) => EVENT_FIELDS_BY_TRIGGER[ev as keyof typeof EVENT_FIELDS_BY_TRIGGER].includes(field));

  const sample: Record<string, { op: string; value: unknown }> = {
    'event.usdCents': { op: 'gte', value: 5000 },
    'event.depositIndex': { op: 'eq', value: 1 },
    'event.betUsdCents': { op: 'gte', value: 2000 },
    'event.win': { op: 'eq', value: true },
    'event.game': { op: 'in', value: ['dice', 'limbo'] },
    'event.multiplier': { op: 'gte', value: 2 },
    'event.method': { op: 'eq', value: 'crypto' },
    'event.network': { op: 'in', value: ['ARBITRUM', 'ETHEREUM'] },
    'event.currency': { op: 'eq', value: 'USDT' },
    'event.provider': { op: 'eq', value: 'inhouse' },
    'event.category': { op: 'eq', value: 'originals' },
    'event.venue': { op: 'in', value: ['venue-originals', 'venue-live'] },
    'player.vipLevel': { op: 'gte', value: 3 },
    'player.country': { op: 'eq', value: 'CN' },
    'player.status': { op: 'eq', value: 'ACTIVE' },
    'player.daysSinceRegister': { op: 'lte', value: 10 },
    'player.checkinStreak': { op: 'gte', value: 2 },
    'player.tags': { op: 'eq', value: 'vip-care' },
    'player.valueBand': { op: 'in', value: ['A', 'S'] },
    'player.lifecycle': { op: 'in', value: ['churned', 'declining'] },
    'player.churnScore': { op: 'gte', value: 40 },
    'event.depositIndexToday': { op: 'eq', value: 1 },
    // 账户当前状态(批 1)。是非题只给 `eq`(见 `CONDITION_OPS_OF`),所以样例也只能是 eq。
    'player.balanceCents': { op: 'lte', value: 2_000 },
    'player.hasWithdrawnInWindow': { op: 'eq', value: true },
    'player.hasOpenWagering': { op: 'eq', value: true },
    'player.depositedEver': { op: 'eq', value: true },
    // 回归存送(2026-09-20):天数是数值,样例用 `gte` —— 运营真正要配的是
    // 「**不少于** N 天没充值」,用 eq 的样例测不到那条路。
    'player.daysSinceLastDeposit': { op: 'gte', value: 15 },
    'player.daysSinceLastLogin': { op: 'gte', value: 30 },
    // 账户类三型的事件字段(批 4)。
    'event.referred': { op: 'eq', value: true },
    'event.twoFactor': { op: 'eq', value: true },
    'event.addressFamily': { op: 'eq', value: 'TRON' },
  };
  for (const field of CONDITION_FIELDS) {
    const s = sample[field];
    assert.ok(s, `白名单新增了 ${field} 但没配求值样例 —— 先确认 fieldValue 接了线,再补样例`);
    // player.* 用哪份 ctx 都一样(两份的 player 同一个对象);event.* 必须用它归属的那份。
    const owner = field.startsWith('event.') ? ownerOf(field) : 'deposit.credited';
    assert.ok(owner, `${field} 是 event.* 字段但没进 EVENT_FIELDS_BY_TRIGGER —— 归属缺失,zod 会把它判给所有事件`);
    assert.equal(
      conditionsMet([{ field, op: s.op, value: s.value }] as never, ctxByEvent[owner] as never), true,
      `${field} 取值/求值断链:白名单有它,求值器取不到(条件将永不命中、静默停发)`,
    );
  }
});

// **跨事件取值必须取不到**(地基批 1)。上面那条钉"接了线",这条钉"没接错线" ——
// 只有前者的话,`fieldValue` 把 event.win 写成恒 true 也照样绿。
test('配对守卫:event.* 字段在别的事件型下一律取不到值(跨事件不许命中)', () => {
  const betCtx = {
    event: { kind: 'bet', anchor: 'r1', betUsdCents: 2000n, payoutUsdCents: 4000n, win: true, game: 'dice', multiplier: 2 },
  };
  const depCtx = { event: { kind: 'deposit', anchor: 'o1', usdCents: 5000n, depositIndex: 1 } };
  assert.equal(conditionsMet([{ field: 'event.usdCents', op: 'gte', value: 0 }] as never, betCtx as never), false,
    '投注事件下 event.usdCents 必须取不到值');
  assert.equal(conditionsMet([{ field: 'event.win', op: 'eq', value: true }] as never, depCtx as never), false,
    '充值事件下 event.win 必须取不到值');
  // 账户类三型之间**也不许串**(批 4)。它们同属 `kind: 'account'`,所以只判 kind
  // 的写法会让「绑定送」配得出「经推广注册 = 是」并且判成通过 ——
  // 而那个字段在绑定事件的载荷里根本不存在。逐条各钉一条,不合并。
  //
  // ⚠️ **三份 ctx 都故意带上「不属于自己」的那几个键**(证伪时发现的:不带的话,
  // 把判定放宽成只看 `kind === 'account'` 也照样绿 —— 取到的仍是 `undefined`。
  // 「走到了那一行」不等于「这个初始状态能让它显出差异」,纪律 ②⁶)。
  // 今天载荷 schema 是 strict 的,所以这种串键的输入结构上产不出来;
  // 这三行喂的是**将来**的形态:多一个账户类事件、或者哪天载荷加了同名字段。
  const bindCtx = { event: { kind: 'account', event: 'wallet.bound', addressFamily: 'TRON', referred: true, twoFactor: true } };
  const regCtx = { event: { kind: 'account', event: 'user.registered', referred: true, addressFamily: 'TRON', twoFactor: true } };
  const loginCtx = { event: { kind: 'account', event: 'user.login', twoFactor: true, referred: true } };
  assert.equal(conditionsMet([{ field: 'event.referred', op: 'eq', value: true }] as never, bindCtx as never), false,
    '绑定事件下 event.referred 必须取不到值');
  assert.equal(conditionsMet([{ field: 'event.addressFamily', op: 'eq', value: 'TRON' }] as never, regCtx as never), false,
    '注册事件下 event.addressFamily 必须取不到值');
  assert.equal(conditionsMet([{ field: 'event.twoFactor', op: 'eq', value: true }] as never, regCtx as never), false,
    '注册事件下 event.twoFactor 必须取不到值');
  assert.equal(conditionsMet([{ field: 'event.referred', op: 'eq', value: true }] as never, loginCtx as never), false,
    '登录事件下 event.referred 必须取不到值');
  // 没有事件(sweep/invocation)时 event.* 一律不满足
  assert.equal(conditionsMet([{ field: 'event.betUsdCents', op: 'gte', value: 0 }] as never, {} as never), false,
    '无事件上下文时 event.* 必须取不到值');
});

// 画像圈人(PRD 2026-07-29 B2)的四道守卫。每条都在写完当场证伪过(拆掉守的东西会红)。

test('白名单:valueBand/lifecycle 已开,riskBand 仍被排除(红线并存)', () => {
  const fields = CONDITION_FIELDS as readonly string[];
  assert.ok(fields.includes('player.valueBand'), 'valueBand 应在白名单');
  assert.ok(fields.includes('player.lifecycle'), 'lifecycle 应在白名单');
  // 开价值定向**不许**顺手开风险定向 —— 这两个决定在 PRD 里是显式并存的,谁改动谁解释。
  assert.ok(!fields.includes('player.riskBand'), 'riskBand 绝不进白名单(引擎硬闸之外的合规红线)');
});

// ── 玩家端泄漏守卫 ────────────────────────────────────────────────────────────
// getCurrentUser 返回整行 User(不裁剪),新画像列会自动进入任何直接序列化用户对象的
// 玩家接口。这里扫**非 admin** 的 API 源码:出现 valueBand/lifecycle 字面量即红。
// 证伪:往任意玩家路由塞一行 `valueBand` 序列化,本测试红。
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });
}

test('泄漏守卫:玩家端 API 源码不得出现画像列名', () => {
  const apiRoot = join(__dirname, '..', 'src', 'app', 'api');
  const files = walk(apiRoot).filter((p) => !p.includes(`${join('api', 'admin')}`));
  assert.ok(files.length >= 30, `玩家端 API 文件数异常(${files.length}),守卫可能扫错目录`);
  const hits: string[] = [];
  for (const p of files) {
    const src = readFileSync(p, 'utf8');
    // 按代码行扫(去注释),字段名带词边界 —— 防 'lifecycle' 撞上普通词的误报靠白名单列名的特异性。
    const code = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
    if (/\bvalueBand\b|\bvalueScore\b|\blifecycle\b/.test(code)) hits.push(p);
  }
  assert.deepEqual(hits, [], `玩家端 API 出现画像列名(内部运营数据,玩家永不可见):\n${hits.join('\n')}`);
});

// ── 群发剔除守卫 ──────────────────────────────────────────────────────────────
// 「按档群发一律剔除高风险,不可关闭」是触达层红线。钉**函数块内**的两个 where 条件,
// 不做全文件 grep(注释也算命中的教训,②′)。证伪:删掉 riskBand 过滤行,本测试红。
//
// 2026-08-02 这条守卫红过一次:审批闸要在提交时给审批人一个预估人数,圈人条件因此从
// `sendToSegment` 里抽进共用的 `segmentWhere`(**另写一份 where 的话预估与实发会静默漂移**)。
// 守卫钉的是「函数块」而事实搬了家 —— 与调额那条同一形态。所以现在钉两半:
//   ① 共用的 where 里两条剔除都在;② 两个消费方都真的用它,而不是各写各的。
//
// 2026-08-05 圈人合流又搬了一次家(判定进 `segmentSpec.buildSegmentWhere`)。这次不再
// grep 源码,**直接跑那个函数看它吐出来的条件** —— 纪律 ②ˣ:字符串还在、指的东西变了,
// grep 分不出来(上一次同型缺陷是解构出对象却当布尔用,守卫全程绿)。
test('群发剔除:圈人条件里必须有高风险与非 ACTIVE 剔除(喂真实入参跑,不 grep)', () => {
  const NOW = new Date('2026-08-05T00:00:00Z');
  // 三种形态各跑一遍:空条件、只有画像、九个维度全填 —— 红线在任何一种下都不许消失
  const cases: Segment[] = [
    {},
    { valueBand: ['S'], lifecycle: ['churned'] },
    {
      valueBand: ['S', 'A'], lifecycle: ['declining'], country: ['cn'], tags: ['vip-care'],
      vipLevel: { min: 3 }, checkinStreak: { max: 2 }, churnScore: { min: 60 }, daysSinceRegister: { min: 30 },
    },
  ];
  for (const seg of cases) {
    const w = buildSegmentWhere('t1', seg, NOW);
    assert.deepEqual(w.riskBand, { not: 'high' },
      `剔除高风险的条件没了(seg=${JSON.stringify(seg)})—— 高风险玩家会收到促销消息,触达层红线`);
    assert.equal(w.status, 'ACTIVE',
      `仅发正常账号的条件没了(seg=${JSON.stringify(seg)})—— 封禁/冻结账号会收到促销消息`);
    assert.equal(w.tenantId, 't1', '租户作用域丢了');
  }
});

test('群发圈人只有一份实现:真发与预估都调 segmentWhere(两份必然漂移且不报错)', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'lib', 'notifications.ts'), 'utf8');
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  // 真发路径
  const sendStart = code.indexOf('export async function sendToSegment');
  const sendFn = code.slice(sendStart, code.indexOf('\nexport ', sendStart + 10));
  assert.ok(/where:\s*segmentWhere\(/.test(sendFn), 'sendToSegment 自己又写了一份 where —— 与预估会漂移');
  // 预估路径
  assert.ok(/export function countSegment[\s\S]{0,300}segmentWhere\(/.test(code),
    'countSegment 没走同一份条件 —— 审批人看到的预估人数与实发不是一个口径');
  // 第三条:`segmentWhere` 自己不许再手写条件,必须转给注册表那一份 ——
  // 否则「两套合流」会在这里裂回两套(站内信一份、营销一份)。
  assert.ok(/export function segmentWhere[\s\S]{0,300}buildSegmentWhere\(/.test(code),
    'segmentWhere 没走 segmentSpec 的构建器 —— 圈人维度又变成两份了');
});

// ── 向导人群区守卫 ────────────────────────────────────────────────────────────
// 白名单开了而向导没有入口 = 运营点不到(合入清单第 3 条)。钉「运营可视配置」与
// 「条件注入」两半 —— 只钉其一,另一半被删照样绿(入口在、不生效,更糟)。
test('积木台:价值档与生命周期圈得出来,且真的进 spec 的 conditions', () => {
  // ⚠️ 2026-09-11 重写:旧向导有一块「目标人群」区,把两条条件**追加在模板产出之后** ——
  // 而那正是本批的立项证据:那样拼出来的活动,编辑页一律反解不出来、退化成 JSON。
  // 积木台里人群就是两块普通的条件积木,和别的条件同一条路径,不再有「追加」这一步。
  //
  // **钉的东西没变**:这两维必须**在界面上圈得出来**(不是只能手改 JSON),
  // 而且圈了要真的落进配置。
  const { CONDITION_GROUP_OF } = require('../src/lib/specFieldMeta') as typeof import('../src/lib/specFieldMeta');
  for (const f of ['player.valueBand', 'player.lifecycle']) {
    assert.ok(CONDITION_GROUP_OF[f], `${f} 没有面板分组 —— 它在积木面板里根本不出现`);
    assert.ok(blockDef(condType(f)), `${f} 没有对应的积木 —— 运营只能手改 JSON 才能圈人`);
  }
  // 圈了要真的进 conditions(端到端走一次编译)。
  const g: RuleGraph = {
    blocks: [
      { id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] },
      { id: 'c1', type: condType('player.valueBand'), values: { op: 'in', value: ['S', 'A'] }, state: 'filled', guessed: [] },
      { id: 'c2', type: condType('player.lifecycle'), values: { op: 'in', value: ['new'] }, state: 'filled', guessed: [] },
      {
        id: 'r', type: 'reward.bonus', state: 'filled', guessed: [],
        values: {
          formula: 'fixed', amountCents: '1000', wageringMultiplier: 1,
          wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES', expiryDays: 7, maxConvertCents: null,
        },
      },
    ],
    globals: { ...emptyGlobals(), perUserMax: 1 },
  };
  const spec = compileGraph(g) as { conditions: Array<{ field: string; op: string }> };
  assert.ok(spec.conditions.some((c) => c.field === 'player.valueBand' && c.op === 'in'), '价值档条件没进配置');
  assert.ok(spec.conditions.some((c) => c.field === 'player.lifecycle' && c.op === 'in'), '生命周期条件没进配置');
  // 而且**带人群的配置必须能原样打开** —— 旧向导死在这一步(本批的立项证据)。
  const back = decompileSpec(spec);
  assert.ok(back.ok, '带目标人群的配置反编译不回来 —— 那正是旧向导的那个缺陷');
  assert.deepStrictEqual(compileGraph(back.ok ? back.graph : g), spec, '带目标人群的配置往返后变了');
});