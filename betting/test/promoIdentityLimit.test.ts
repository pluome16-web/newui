import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { selectPromoRules } from '../src/lib/promoRuleEval';
import { parseRuleSpec } from '../src/lib/promoRules';
import {
  usesIdentityScope, identitySignalsOf, identitySignalsKey,
  DEFAULT_IDENTITY_SIGNALS, IDENTITY_SIGNALS, LIMIT_SCOPES, IDENTITY_SIGNAL_WORD,
} from '../src/lib/promoLimitScope';
import { identityBlockReason } from '../src/lib/promoIdentity';
import { compileGraph, decompileSpec, emptyGraph, graphIssues, graphSummary, type RuleGraph } from '../src/lib/promoBlocks';
import { LIMIT_SCOPE_OPTIONS, IDENTITY_SIGNAL_OPTIONS } from '../src/lib/specFieldMeta';

// 批 1「按身份限次」(2026-09-18,PRD `2026-09-18-promo-p0-coverage` §3.3D)。
//
// ── 这份文件为什么把「两维各钉一条」当成硬要求 ──────────────────────────────
// PRD 的验收要点原文:「按身份两维各一条(同地址拦 / 同 IP 默认不拦)」。
// 合成「按身份能拦住」一条的话,把 IP 那一维默认打开照样绿 —— 而那会误伤
// 家庭宽带 / 网吧 / 移动网络下的真实玩家,他只看到「领不到」。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// ── 纯层口径 ──────────────────────────────────────────────────────────────
test('两条边,一条都不多 —— 手机号与独立设备指纹不在里面', () => {
  assert.deepEqual([...IDENTITY_SIGNALS], ['withdrawAddress', 'ipDevice']);
  // 需求文档列了五项,而库里只有两条边(自审第 5 条:全库无 phone 字段;
  // `risk.shareKey(ip, ua, matchUa)` 把 UA 与 IP 拼成一个键,设备脱不开 IP)。
  // 把配不出来的维度摆在界面上,运营会以为自己防住了。
  for (const bad of ['phone', 'device', 'deviceId', 'fingerprint']) {
    assert.ok(!(IDENTITY_SIGNALS as readonly string[]).includes(bad),
      `${bad} 进了关联边清单 —— 库里没有这个维度,配出来是一道不存在的防线`);
  }
});

test('默认只认提现地址(IP 默认关)—— 两维各一条', () => {
  // ① 地址那一维**默认开**:省略 identitySignals 时它必须在。
  assert.ok(DEFAULT_IDENTITY_SIGNALS.includes('withdrawAddress'),
    '默认不认提现地址了 —— 那是这一档唯一几乎不误伤的强信号,按身份限次会形同虚设');
  assert.deepEqual(identitySignalsOf({ scope: 'identity' }), ['withdrawAddress']);
  // ② IP 那一维**默认关**:必须运营显式勾。
  assert.ok(!DEFAULT_IDENTITY_SIGNALS.includes('ipDevice'),
    'IP/设备变成默认开了 —— 家庭宽带 / 网吧 / 移动网络共享出口,会误伤真实玩家,'
    + '而被误伤的人只看到「领不到」');
  assert.deepEqual(identitySignalsOf({ scope: 'identity', identitySignals: ['ipDevice'] }), ['ipDevice']);
  assert.deepEqual(
    identitySignalsOf({ scope: 'identity', identitySignals: ['withdrawAddress', 'ipDevice'] }),
    ['withdrawAddress', 'ipDevice'],
  );
});

test('按账号档不查关联(查了就是白付几次数据库往返)', () => {
  assert.equal(usesIdentityScope(undefined), false);
  assert.equal(usesIdentityScope(null), false);
  assert.equal(usesIdentityScope({}), false);
  assert.equal(usesIdentityScope({ scope: 'account' }), false);
  assert.equal(usesIdentityScope({ scope: 'identity' }), true);
  assert.deepEqual(identitySignalsOf({ scope: 'account', identitySignals: ['ipDevice'] }), [],
    '按账号档也返回了关联边 —— 调用方会去查一遍关联,而那几条查询要扫会话表与提现表');
});

test('空数组不许静默退化成「一条都不认」', () => {
  // 那会让「按身份」这一档变成按账号 —— fail-open 的资金闸。
  assert.deepEqual(identitySignalsOf({ scope: 'identity', identitySignals: [] }), ['withdrawAddress']);
});

test('边的组合键与顺序无关(否则同一批人会被查两遍、各算一份计数)', () => {
  assert.equal(
    identitySignalsKey(['withdrawAddress', 'ipDevice']),
    identitySignalsKey(['ipDevice', 'withdrawAddress']),
  );
  assert.equal(identitySignalsKey(['ipDevice', 'ipDevice']), identitySignalsKey(['ipDevice']));
});

test('拒绝话术说得出「命中了哪一项」(否则客服无法回答玩家)', () => {
  const msg = identityBlockReason(['withdrawAddress'], 2);
  assert.match(msg, /提现地址/, '拒绝原因没说按什么判的 —— 运营看到「已达上限」而这个号一次都没领过');
  assert.match(msg, /2/, '拒绝原因没说关联了几个账号');
  const both = identityBlockReason(['withdrawAddress', 'ipDevice'], 3);
  assert.match(both, /提现地址/);
  assert.match(both, /IP/);
});

test('人话表与值集双向一致(一边多一个都是漂移)', () => {
  assert.deepEqual(Object.keys(IDENTITY_SIGNAL_WORD).sort(), [...IDENTITY_SIGNALS].sort());
  assert.deepEqual(IDENTITY_SIGNAL_OPTIONS.map((o) => o.value).sort(), [...IDENTITY_SIGNALS].sort(),
    '界面选项与值集不一致 —— 面板给出一个存不进去的选项,或者少给一个配得出来的');
  assert.deepEqual(LIMIT_SCOPE_OPTIONS.map((o) => o.value).sort(), [...LIMIT_SCOPES].sort());
});

// ── 选择器:拒绝原因分开(客服要回答的问题不同)────────────────────────────
const candidate = (spec: unknown, priorGrantCount: number) => ({
  id: 'r1', priority: 0, minEventVersion: 1, spec,
  budget: { budgetCents: null, grantedCents: 0n }, priorGrantCount,
});
const DEPOSIT_EV = { kind: 'deposit' as const, anchor: 'o1', usdCents: 5000n, depositIndex: 1, depositIndexToday: 1 };
const specWith = (perUser: Record<string, unknown>) => ({
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '1000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser },
  budgetRef: { kind: 'rule', mode: 'strict' },
});

test('按身份撞上限时,跳过原因与按账号分开', () => {
  const ctx = { eventVersion: 2, event: DEPOSIT_EV, asOf: new Date() };
  const byAccount = selectPromoRules([candidate(specWith({ max: 1 }), 1)], ctx as never);
  assert.deepEqual(byAccount.skipped, [{ ruleId: 'r1', reason: 'per-user-limit' }]);
  const byIdentity = selectPromoRules([candidate(specWith({ max: 1, scope: 'identity' }), 1)], ctx as never);
  assert.deepEqual(byIdentity.skipped, [{ ruleId: 'r1', reason: 'per-user-limit-identity' }],
    '按身份被拦下与按账号用了同一个原因 —— 客服拿着「已达上限」去回答一个从没领过的账号');
});

test('选择器把「按谁算」与「认哪几条」带给执行器(锁内复检要用)', () => {
  const ctx = { eventVersion: 2, event: DEPOSIT_EV, asOf: new Date() };
  const plain = selectPromoRules([candidate(specWith({ max: 2 }), 0)], ctx as never);
  assert.equal(plain.viable[0].perUserScope, 'account', '省略档没展开成 account');
  assert.deepEqual(plain.viable[0].perUserSignals, [], '按账号档带出了关联边');
  const ident = selectPromoRules([candidate(specWith({ max: 2, scope: 'identity' }), 0)], ctx as never);
  assert.equal(ident.viable[0].perUserScope, 'identity',
    '没把「按身份」带给执行器 —— 锁内复检会退回按账号数,而那正是防超发的承重点');
  assert.deepEqual(ident.viable[0].perUserSignals, ['withdrawAddress'],
    '没把关联边带出去 —— 拒绝话术说不出「命中了哪一项」');
});

// ── zod 准入:四条各钉一条 ────────────────────────────────────────────────
test('zod:identitySignals 必须配合 scope=identity', () => {
  const bad = parseRuleSpec(specWith({ max: 1, identitySignals: ['ipDevice'] }));
  assert.equal(bad.ok, false, '按账号算却配了「认哪几条关联」—— 填了没人读就是假配置面');
});

test('zod:同一条关联不许选两遍', () => {
  const bad = parseRuleSpec(specWith({ max: 1, scope: 'identity', identitySignals: ['ipDevice', 'ipDevice'] }));
  assert.equal(bad.ok, false, '同一条边写了两遍被放行 —— 关联查询白跑一遍');
});

// ── 周期结算不许设每人限领(PO 2026-09-18 方案②;既有假配置面)──────────────
test('zod:周期结算设了每人限领就被拒(整块,不只是按身份那一档)', () => {
  const sweepBase = {
    ...specWith({ max: 1 }),
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
    actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }],
  };
  // ① 光是 `{max:1}` 就要被拒 —— 这才是那个既有假配置面:
  //    `promoSweepExecutor` 里「perUser」一次都没出现,`dryRunSweep` 也不过这道闸,
  //    所以运营设了「每人终身 1 次」是**没有任何代码读它**。
  const bad = parseRuleSpec(sweepBase);
  assert.equal(bad.ok, false,
    '周期结算 + 每人限领被放行了 —— 那是一个没人读的开关,运营却以为自己设了限领');
  // 错误话术要说得出**替代办法**,否则运营只知道「不行」不知道该用什么。
  if (!bad.ok) {
    assert.match(JSON.stringify(bad), /总人数|总笔数|每日发放上限/,
      '拒绝话术没告诉运营该用什么替代 —— 只说「不行」会让他反复试');
  }
  // ② 反方向:**周期结算的总量闸必须仍然配得出来**(它们真的被读:capsFromLimits)。
  //    写成「sweep 的 limits 整个不许有」就会把这条真能用的能力一起摁死。
  const caps = parseRuleSpec({
    ...sweepBase,
    limits: { total: { users: 100 }, dailyCapCents: '50000' },
  });
  assert.equal(caps.ok, true, `周期结算的总量上限被误伤了:${caps.ok ? '' : JSON.stringify(caps)}`);
});

test('zod:按身份在周期结算上被拒(那条路根本不读 limits.perUser)', () => {
  const bad = parseRuleSpec({
    ...specWith({ max: 1, scope: 'identity' }),
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
    actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }],
  });
  assert.equal(bad.ok, false,
    '周期结算 + 按身份被放行了 —— 那条执行器不读 limits.perUser,'
    + '运营勾了、界面显示得好好的、而没有任何代码读它(假配置面)');
});

test('zod:按身份在充值与手动发放上放行(反方向:写成一律拒就等于没做)', () => {
  assert.equal(parseRuleSpec(specWith({ max: 1, scope: 'identity' })).ok, true,
    '充值触发 + 按身份被拒了 —— 首存/二存/三存送的按身份限次配不出来');
  assert.equal(parseRuleSpec({
    ...specWith({ max: 1, scope: 'identity' }),
    trigger: { kind: 'invocation' },
  }).ok, true, '手动发放 + 按身份被拒了');
});

// ── 积木台:配得出来 + 往返无损 + 摘要说得出 ────────────────────────────────
const graphWith = (over: Partial<RuleGraph['globals']>): RuleGraph => {
  const g = emptyGraph();
  g.blocks.push({ id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] });
  g.blocks.push({
    id: 'r', type: 'reward.bonus',
    values: {
      formula: 'fixed', amountCents: '1000', wageringMultiplier: 3,
      wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES', expiryDays: 7, maxConvertCents: null,
    },
    state: 'filled', guessed: [],
  });
  Object.assign(g.globals, { perUserMax: 1, ...over });
  return g;
};

test('积木台:按身份编译进 spec,而按账号一个键都不写(存量指纹不许漂)', () => {
  const plain = compileGraph(graphWith({})) as { limits: { perUser: Record<string, unknown> } };
  assert.deepEqual(plain.limits.perUser, { max: 1 },
    '按账号档往 spec 里写了 scope —— 存量活动的内容指纹会凭空漂一次,'
    + '而指纹一漂,没动过的活动全被标成「改过了」');
  const ident = compileGraph(graphWith({ perUserScope: 'identity' })) as { limits: { perUser: Record<string, unknown> } };
  assert.deepEqual(ident.limits.perUser, { max: 1, scope: 'identity' },
    '勾了按身份却没写进 spec,或者顺手把默认的关联边也写进去了(同样让指纹漂)');
  const both = compileGraph(graphWith({
    perUserScope: 'identity', perUserIdentitySignals: ['withdrawAddress', 'ipDevice'],
  })) as { limits: { perUser: Record<string, unknown> } };
  assert.deepEqual(both.limits.perUser, { max: 1, scope: 'identity', identitySignals: ['withdrawAddress', 'ipDevice'] });
});

test('积木台:改回默认那一组关联边时不写这个键(与上一条是同一条口径的另一半)', () => {
  const g = compileGraph(graphWith({
    perUserScope: 'identity', perUserIdentitySignals: ['withdrawAddress'],
  })) as { limits: { perUser: Record<string, unknown> } };
  assert.deepEqual(g.limits.perUser, { max: 1, scope: 'identity' },
    '勾的就是默认那一组,却写进了 spec —— 同样是一次无意义的指纹漂');
});

test('积木台:往返无损(编译回来的图与原图在这两个键上一致)', () => {
  for (const over of [
    {},
    { perUserScope: 'identity' as const },
    { perUserScope: 'identity' as const, perUserIdentitySignals: ['withdrawAddress', 'ipDevice'] as const },
  ]) {
    const spec = compileGraph(graphWith(over));
    const back = decompileSpec(spec);
    assert.equal(back.ok, true, `回读失败:${back.ok ? '' : back.reason}`);
    if (!back.ok) continue;
    assert.deepEqual(compileGraph(back.graph), spec, '往返不无损 —— 运营点一次保存,配置就变了');
  }
});

test('积木台:认不出的 scope 回落成按账号,不猜成按身份', () => {
  const back = decompileSpec({
    ...compileGraph(graphWith({})),
    limits: { perUser: { max: 1, scope: 'whatever' } },
  });
  assert.equal(back.ok, true);
  if (back.ok) {
    assert.equal(back.graph.globals.perUserScope, null,
      '认不出的 scope 被猜成了按身份 —— 运营点一次保存就把一条按账号的活动改成了按身份');
  }
});

test('摘要里说得出「按身份」(运营在确认页只看这一行)', () => {
  const plain = graphSummary(graphWith({}), 0).find((l) => l.key === 'limit')!.text;
  assert.doesNotMatch(plain, /按身份/, '按账号的活动摘要里冒出了「按身份」');
  const ident = graphSummary(graphWith({ perUserScope: 'identity' }), 0).find((l) => l.key === 'limit')!.text;
  assert.match(ident, /按身份/, '勾了按身份而摘要不说 —— 勾了与没勾长得一模一样');
  assert.match(ident, /提现地址/, '摘要没说按哪几条边判');
  const both = graphSummary(graphWith({
    perUserScope: 'identity', perUserIdentitySignals: ['withdrawAddress', 'ipDevice'],
  }), 0).find((l) => l.key === 'limit')!.text;
  assert.match(both, /IP/, '勾了 IP 那一维而摘要不说 —— 它的误伤面最大,最该被看见');
  // ⚠️ **摘要里不许出现下拉那两个后缀**(2026-09-18 实机截图才看出来的)。
  // 下拉标签是「同一个提现地址(推荐)」,直接塞进摘要就读成**括号套括号**:
  // `按身份合并(同一个提现地址(推荐)))`。两份措辞各有用处:下拉要帮运营**选**,
  // 摘要只要说清**按什么判**(`IDENTITY_SIGNAL_WORD`)。
  // 本条是补的:上面那几条 `match(/提现地址/)` 在改之前**也是绿的** —— 它们证明
  // 「说了按什么判」,证明不了「这句话读起来是人话」。
  for (const s of ['(推荐)', '(误伤面大)']) {
    assert.ok(!both.includes(s), `摘要里出现了下拉专用的后缀「${s}」—— 那是给运营选的时候看的,进摘要会读成括号套括号`);
  }
});

// ── 接线:四个消费方各钉一条 ──────────────────────────────────────────────
test('接线:事件执行器按身份数笔数,且关联只在需要时查', () => {
  const src = read('src/lib/promoExecutor.ts');
  assert.match(src, /\.filter\(\(\{ ps \}\) => ps\.ok && usesIdentityScope\(ps\.spec\.limits\.perUser\)\)/,
    '事件执行器没按 usesIdentityScope 筛 —— 要么每条规则都去查一遍关联,要么一条都不查');
  assert.match(src, /countUserIds: identityIds\.get\(rules\[i\]\.id\)/,
    '事件执行器没把关联集合交给计数 —— 按身份会静默退化成按账号');
  // **进度类活动那条路也要接**(第四条发放路径)。
  assert.match(src, /countUserIds: a\.identityIds\?\.get\(rule\.id\)/,
    '挑战类活动那条路没接按身份 —— 运营勾了、而计数仍按单个账号走');
});

test('接线:锁内复检也按身份,而且把关联账号的锁全取上(排序后)', () => {
  const src = read('src/lib/promoExecutor.ts');
  // ① 锁:只锁自己那把的话,两个关联账号并发充值各拿各的锁、双双通过。
  assert.match(src, /const lockUsers = pick\.perUserScope === 'identity'/,
    '锁内没按身份取锁 —— 两个关联账号同时充值会各拿各的锁,同一个人领到两笔');
  assert.match(src, /\.sort\(\);\n\s*for \(const k of keysToLock\)/,
    '多把锁没按键排序 —— 那是 ABBA 死锁的构成条件(与 postJournal 的排序加锁同一条家法)');
  // ② 计数:只改锁不改计数的话,「锁对了、数的还是他自己那几笔」。
  assert.match(src, /const countUsers = pick\.perUserScope === 'identity'/,
    '锁内计数没按身份 —— 防超发的承重点当场失效');
  assert.match(src, /userId: \{ in: countUsers \}/, '锁内计数没按多账号查');
});

test('接线:手动发放按身份数,且取不到租户时拒发(不许退回按账号)', () => {
  const src = read('src/lib/promoInvocationExecutor.ts');
  assert.match(src, /if \(usesIdentityScope\(perUser\)\) \{/, '手动发放没接按身份');
  assert.match(src, /identityIdsForRule\(tenant, user\.id, perUser\)/, '手动发放没查关联');
  assert.match(src, /if \(!tenant\) throw new PromoInvocationError/,
    '取不到租户时退回按账号算了 —— 运营手动发放就成了绕过按身份限次的那个入口');
  assert.match(src, /identityBlockReason\(identitySignalsOf\(perUser\)/,
    '拒绝话术没说「命中了哪一项」—— 运营看到「已达上限」而这个号一次都没领过');
});

test('预检与 zod 同判:周期结算 + 每人限领,两边都要拒(不许只有一边)', () => {
  // ⚠️ **这条是补的,而且是证伪逼出来的**(2026-09-18)。
  // 加 zod 那道闸时,`test/promoBlocks.test.ts` ⑱(「预检说都齐了,服务端必须收得下」)
  // 当场红了 —— 因为它的夹具给**所有**触发都填了 `perUserMax`。我把夹具改成
  // 「周期结算不填」,那个红就没了;**而那一改把唯一测这件事的东西也一起拿掉了**
  // (纪律 ②ᵈ:不许靠改被扫内容让红变绿;②ᵇ:删掉覆盖要有替代)。
  // 所以这条专门钉「两边同判」:预检说不行、zod 也说不行。
  const g = graphWith({ perUserMax: 1 });
  g.blocks[0] = { id: 't', type: 'trigger.sweep', values: { period: 'WEEKLY', minBasisCents: '' }, state: 'filled', guessed: [] };
  // 周期结算只能发免打码现金那一档(锁定奖金在它下面也行,但现金更贴近真实用法)
  g.blocks[1] = { id: 'r', type: 'reward.cash', values: { formula: 'fixed', amountCents: '1000' }, state: 'filled', guessed: [] };

  const issues = graphIssues(g).filter((i) => i.level === 'error');
  assert.ok(issues.some((i) => i.globalKey === 'perUserMax'),
    '预检没拦「周期结算 + 每人限领」—— 运营会看到右栏「都齐了」,点保存才被服务端弹回来');
  assert.ok(issues.some((i) => /总人数|总笔数|每日发放上限/.test(i.message)),
    '预检拦住了却没说该用什么替代');
  // 另一半:zod 也必须拒(两边同判才叫一致;只有预检拦 = 绕过积木台的入口照样存得进去)
  assert.equal(parseRuleSpec(compileGraph(g)).ok, false,
    'zod 放行了「周期结算 + 每人限领」—— 预检只是提示,唯一的准入闸是 zod');
});

// ── 为什么这一类**没有**机器判据(2026-09-18,一条守卫装了又撤)────────────────
//
// 这道 zod 新闸上线时,`scripts/e2e-promo-sweep-executor.ts` 与 `scripts/e2e-promo-opt-in.ts`
// 两个夹具里都写着「周期结算 + 每人限领」(装饰性的,那条执行器从来不读),于是 spec 过不了
// parse → 规则记成 invalidRules → 断言拿到 0。**`npm test` 覆盖不到它们**(E2E 夹具要连库),
// 所以第一个失败点落在 CI 的 checks 阶段 —— 生产门口。
//
// 我为此写过一条源码扫描守卫,**又把它撤了**,因为它两头都不成立:
//   · **漏报**:按数括号切「这份 spec 的范围」,漏掉了 `e2e-promo-opt-in.ts` 那一处 ——
//     而漏报的守卫比没有守卫更糟(它会让人以为这件事有人管着);
//   · **误报**:换成「sweep 之后 25 行内出现 perUser」之后,命中 9 处,其中 6 处是
//     **测试刻意构造它来断言「必须被拒」**(含本文件自己),1 处是故意造漂移 spec 的用例。
//     红在正确的代码上,下一个人只会把守卫改松。
//
// 这正是 `.claude/rules/change-discipline.md` ②ˣ 那条:**grep 能证明某个符号出现过,
// 永远证明不了它此刻指的是什么** —— 「这份 spec 能不能过 parseRuleSpec」只能真跑一次。
// 真正的机器判据要求 E2E 夹具的 spec 都能被单测 import(今天它们是脚本内的局部 const),
// 那是一张单、不是一条守卫,已在报告里交底。
//
// **所以这一类靠动作接住,写在规矩里**:改了 `parseRuleSpec` 的任何准入判据,
// 收尾必须跑一次 `npm run test:rewards`(本机要显式喂 `E2E_DATABASE_URL`),
// 不能只跑 `npm test`。接受的代价:它靠人执行。

test('接线:积木台在周期结算下不给「每人限领」那几个控件,而且说出为什么', () => {
  const src = read('src/app/admin/promo-rules/PromoBuilder.tsx');
  // **灰掉 + 说原因**,两件都要:灰着不说话的控件,运营的结论是「这个系统坏了」。
  assert.match(src, /disabled=\{readOnly \|\| sweepTrigger\}/,
    '周期结算下没禁掉「每人限领」的次数输入 —— 运营设得出一个没人读的值');
  assert.match(src, /周期结算本来就是一期一人一次/,
    '禁掉了却没说为什么 —— 灰着不说话的控件会被读成「这个系统坏了」');
  assert.match(src, /总人数 \/ 总笔数 \/ 每日发放上限/,
    '没告诉运营该用什么替代');
});

test('接线:试算也按身份数(否则运营照着一个偏大的数定预算)', () => {
  const src = read('src/lib/promoDryRun.ts');
  assert.match(src, /usesIdentityScope\(perUser\) \? await tenantById\(tenantId\)/,
    '试算没判这条规则是不是按身份 —— 要么每个人都查一遍关联,要么一个都不查');
  assert.match(src, /identityIdsForRule\(tenant, uid, perUser\)/,
    '试算没按身份合并 —— 算出「还有 500 人能领」而真实执行器只发 300 人,'
    + '而运营正是照着试算那个数定预算的');
});

// ── 关联判定不许在营销这边另写一套,且不受风控告警开关影响 ──────────────────
test('「同一人」的判定复用风控的关联检测,营销侧一条边都不判', () => {
  const src = read('src/lib/promoIdentity.ts');
  assert.match(src, /import \{ linkedAccountIdsFor \} from '\.\/risk'/,
    '营销侧没复用风控的关联检测 —— 各写一份的形态是「风控页说这两个号是一个人,活动却认为是两个人」');
  // 营销这一层不许出现任何关联判定的痕迹(会话 / IP / 提现地址的 where)
  assert.doesNotMatch(src, /prisma\.|session|toAddress/i,
    'promoIdentity 里自己查了关联 —— 那就是第二份「同一人」判定');
});

test('按身份限次**不读**风控的多账户告警开关(否则关掉告警就 fail-open)', () => {
  const src = read('src/lib/risk.ts');
  const from = src.indexOf('export async function linkedAccountIdsFor');
  assert.ok(from > 0, '前置:没找到 linkedAccountIdsFor,本条在空转');
  const body = src.slice(from, src.indexOf('\n}', src.indexOf('return { ids: r.accounts', from)));
  assert.doesNotMatch(body, /cfg\.enabled|multiAccount\.enabled/,
    '按身份限次跟着「多账户告警」那个开关走了 —— 运营关掉一个告警开关,'
    + '全站所有按身份限次的活动会静默退化成按账号,而那是一条资金闸(fail-open、零报错)');
  assert.match(body, /riskRules\(tenant\)\.multiAccount/,
    '连判定参数(窗口天数 / 要不要比 UA)都不读了 —— 那就是另一套口径');
});

test('留痕:按身份拦下时写得出「他有几个关联账号、已领几笔」', () => {
  const src = read('src/lib/promoExecutor.ts');
  const sites = [...src.matchAll(/AnalyticsEvents\.promoIdentityBlocked\(prisma, \{/g)];
  // **两处各钉一条**(②⁷):事务外(选择器判出)与锁内复检各一处。
  // 合成「文件里出现过」的话,删掉其中一处照样绿 —— 而锁内那一处正是并发下唯一会走到的。
  assert.equal(sites.length, 2,
    `按身份拦截的留痕点从 2 处变成了 ${sites.length} 处 —— 事务外与锁内复检各要一处`);
  for (const [i, m] of sites.entries()) {
    const seg = src.slice(m.index!, m.index! + 420);
    assert.match(seg, /signals:/, `第 ${i + 1} 处留痕没写「按哪几条边判的」`);
    assert.match(seg, /linkedCount:/, `第 ${i + 1} 处留痕没写关联了几个账号`);
    assert.match(seg, /\.catch\(/, `第 ${i + 1} 处留痕没兜住异常 —— 告警失败不许反噬发放路径`);
  }
  // base client(不是 tx):痕迹要熬得过发放事务的回滚 —— 锁内那一处马上要 return null。
  assert.doesNotMatch(src, /promoIdentityBlocked\(tx,/,
    '留痕用了事务客户端 —— 那个事务马上要回滚,痕迹会跟着消失');
});
