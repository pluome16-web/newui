import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  HOLD_KINDS, HOLD_STATUSES, DEFAULT_REVIEW_DAYS, WAGER_BASIS_OPTIONS,
  describeWithdrawalBlock, holdVerdict, operatorReason, playerBlockMessage, playerHoldLine,
  requiredWagerCents, type HoldFacts,
} from '../src/lib/promoWithdrawalSpec';
import { RuleSpecSchema } from '../src/lib/promoRules';
import { compileGraph, decompileSpec, availability, emptyGraph, blockSummary, type Block, type RuleGraph } from '../src/lib/promoBlocks';
import { readbackSpec, type ReadbackSpec } from '../src/lib/specReadback';
import { fnBody } from './sliceAt';

// 出款条件(积木台批 2)。**这一份守的是钱能不能被提走**,所以判据格外硬:
//   · 人工稽核**永远不挡提现** —— 挡了就是让完全合规的玩家提不出钱
//   · 硬挡必须**说得出「还差多少 / 什么时候可以」** —— 只说「不能提现」他只会反复试
//   · 义务必须**与发钱同一个事务**建,三个执行器**各钉一条**(合并成一条的话,
//     漏接的那条路径发出去的钱不带任何条件,而活动上写着有)

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const NOW = new Date('2026-09-11T12:00:00.000Z');
const TZ = 480; // UTC+8

const facts = (p: Partial<HoldFacts>): HoldFacts => ({ kind: 'review', status: 'OPEN', ...p });

test('① 人工稽核永远不挡提现 —— 它要的是进人工队列,不是提不了', () => {
  const v = holdVerdict(facts({ kind: 'review', expiresAt: new Date('2026-10-11T12:00:00Z') }), NOW);
  assert.equal(v.blocking, false, '稽核档挡住了提现 —— 那会让完全合规的玩家提不出钱');
  assert.ok(!v.blocking && v.why === 'review', '稽核档没有标出「要人工看一眼」');
  // 到期之后连稽核都不要了,**按 expiresAt 现算**,不依赖清理任务有没有跑。
  const expired = holdVerdict(facts({ kind: 'review', expiresAt: new Date('2026-09-01T00:00:00Z') }), NOW);
  assert.ok(!expired.blocking && expired.why === 'expired', '义务期过了还在要求稽核');
});

test('② 硬挡必须说得出「还差多少」和「什么时候可以」', () => {
  const w = holdVerdict(facts({ kind: 'wagering', requiredCents: 100_000n, turnoverCents: 30_000n }), NOW);
  assert.ok(w.blocking && w.kind === 'wagering', '打码没打够竟然放行');
  assert.equal(w.blocking && w.kind === 'wagering' ? w.remainCents : 0n, 70_000n);
  const msg = playerBlockMessage(w, '新用户首充送', TZ)!;
  assert.match(msg, /\$700\.00/, '拒绝文案里没有「还差多少」—— 玩家只能反复试');
  assert.match(msg, /新用户首充送/, '拒绝文案没说是哪条活动带来的 —— 玩家会以为平台在无故扣钱');
  // **不许指方位**(FP-04):移动端右下角没有客服按钮。
  assert.ok(!/右下角|左上角|右上角/.test(msg), '拒绝文案指了方位 —— 按屏宽会变的东西不能写死在一句话里');

  const t = holdVerdict(facts({ kind: 'timeLock', opensAt: new Date('2026-09-12T02:00:00Z') }), NOW);
  assert.ok(t.blocking && t.kind === 'timeLock');
  const tmsg = playerBlockMessage(t, '周末加码', TZ)!;
  assert.match(tmsg, /9 月 12 日 10:00/, '时间锁没说清什么时候能提(且要按租户时区说)');
});

test('③ 满足 / 到期 / 被解除:三种「不挡了」不许合并成一种', () => {
  // 事后追责时它们是三件事:自己打够的、义务到期的、运营放行的。
  assert.deepEqual(HOLD_STATUSES, ['OPEN', 'CLEARED', 'EXPIRED', 'RELEASED']);
  for (const [status, why] of [['CLEARED', 'cleared'], ['EXPIRED', 'expired'], ['RELEASED', 'released']] as const) {
    const v = holdVerdict(facts({ kind: 'wagering', status, requiredCents: 100n, turnoverCents: 0n }), NOW);
    assert.ok(!v.blocking && v.why === why, `${status} 的义务仍然在挡人`);
  }
  // 打够了就不挡(与「被解除」是两条路径,结论相同但理由不同)。
  const done = holdVerdict(facts({ kind: 'wagering', requiredCents: 100n, turnoverCents: 100n }), NOW);
  assert.ok(!done.blocking && done.why === 'satisfied');
});

test('④ 认不出来的义务种类**不挡人** —— 挡住的形态比漏挡更糟', () => {
  // 将来加一种义务而判定这里忘了接,挡住的话形态是「全站提现被一个谁也说不清的理由拦下」。
  const v = holdVerdict(facts({ kind: 'somethingNew' as never, status: 'OPEN' }), NOW);
  assert.equal(v.blocking, false, '认不出的义务种类挡住了提现');
});

test('⑤ 打码要求 = 基数 × 倍数,基数为 0 时不产生要求', () => {
  assert.equal(requiredWagerCents(10_000n, 3), 30_000n);
  // **基数取不到时要算出 0,而不是算出一个小数字** —— 那正是 #220 那一族缺陷的形态
  // (没有充值上下文 → 基数 0 → 写着「10 倍打码」实际不用打)。这里让它显式为 0,
  // 由调用方据此**不建这一行**;建一行「还需投注 $0.00」的义务毫无意义。
  assert.equal(requiredWagerCents(0n, 10), 0n);
  assert.equal(requiredWagerCents(10_000n, 0), 0n);
});

test('⑥ 三个执行器**各自**在发钱的同一个事务里建义务', () => {
  // **逐个钉,不用 some 合并** —— 合并的话漏接一个照样绿,而漏接的那条路径
  // 发出去的钱不带任何出款条件,活动上却写着有(纪律 ②⁷)。
  for (const [file, label] of [
    ['src/lib/promoExecutor.ts', '充值 / 投注触发'],
    // ⚠️ 周期结算那条路的发钱代码 2026-09-18(批 3)搬进了 `promoGrantCore.ts`(人工审核要求
    // 「批准后发的那一笔」与「定时结算发的那一笔」是同一段代码)。断言内容一字未改,只换了文件。
    ['src/lib/promoGrantCore.ts', '周期结算'],
    ['src/lib/promoInvocationExecutor.ts', '运营手动发放'],
  ] as const) {
    const src = read(file);
    const code = src.split('\n').filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*'); }).join('\n');
    assert.match(code, /createHoldsInTx\(tx, \{/,
      `${label}:发钱时没有建出款条件义务 —— 这条路径发出去的钱不带任何条件,而活动上写着有`);
    // **必须传 tx**(同一个事务)。传 prisma 的话就是「钱发出去了、义务没建成」,
    // 而那正是这批要防的事,且账目全对、零报错。
    assert.ok(!/createHoldsInTx\(prisma/.test(code), `${label}:义务没建在发钱的那个事务里`);
  }
  // 周期结算有**两条**发放分支(锁定奖金 / 免打码现金),两条都要建 ——
  // 免打码现金正是最需要出款条件的那一档(它没有奖金自己的打码要求)。
  const sweep = read('src/lib/promoGrantCore.ts');
  assert.ok((sweep.match(/createHoldsInTx\(tx, \{/g) ?? []).length >= 2,
    '周期结算只有一条分支建了义务 —— 免打码现金那一档漏了,而它最需要');
});

test('⑦ 硬挡长在**每一条**创建提现的路径上(与冷静期同一个入口)', () => {
  const src = read('src/lib/withdrawals.ts');
  // **切函数体走 `fnBody`,不再用 `slice(i, indexOf('\n}', i))`**(2026-09-20 T53 改)。
  // 原来那个写法假设「函数体之后第一个顶格 `}` 就是函数的收尾」,而它对**多行的参数对象**
  // 不成立:`assertWithdrawalLimits(args: {` 那一批参数的收尾 `}): Promise<void> {` 也是顶格 `}`,
  // 于是切出来的只有签名、一条断言都走不到 —— 这次给它加 `family` / `address` 两个必填参数
  // 时当场红在这里。**原来的判定错在哪**:它把「文本上第一个顶格右花括号」当成了函数边界,
  // 而那从来不是同一件事(纪律 ②ᵃ 的同一个病:锚点假设失效时,守卫悄悄换了目标)。
  // `fnBody` 切到**下一个** `export async function`,并断言切出来不许太短。
  const body = fnBody(src, 'assertWithdrawalLimits', '出款条件硬挡的位置');
  assert.match(body, /evaluateHolds\(/, '出款条件的硬挡没长在 assertWithdrawalLimits 里 —— 别处写一道的话,漏接的路径会静默放行');
  assert.match(body, /throw new WithdrawalError\(ev\.blockMessage\)/, '挡住时没有把人话理由抛出去');
  // **人工稽核不在这里** —— 它不是硬挡。写进来就是让完全合规的玩家提不出钱。
  assert.ok(!/markPromoReview/.test(body), '人工稽核被写成了硬挡 —— 它要的是进人工队列,不是提不了');
});

test('⑧ 人工稽核骑在既有复核链上,且多条原因都留得下', () => {
  const risk = read('src/lib/risk.ts');
  assert.match(risk, /export async function markPromoReview/, '没有活动稽核的落点');
  // 骑既有链:标记 → 拒绝自动放行 → 队列红标 → 放行要 ackRisk。另开一条的形态是
  // 「两套队列、两套放行动作」,而运营只会记得其中一套。
  const i = risk.indexOf('export async function markPromoReview');
  const body = risk.slice(i, risk.indexOf('\n}', risk.indexOf('raiseFlag(', i)));
  assert.match(body, /markWithdrawalForReview\(/, '活动稽核没走既有的提现复核链');
  assert.match(body, /raiseFlag\(/, '活动稽核没留风控告警 —— 运营在风控页看不到它');
  // `riskType` 是单值,后写的会盖掉先写的 —— 所以必须另有一个累积的数组。
  assert.match(risk, /'\{reviewReasons\}'/, 'reviewReasons 数组没了 —— 同时命中两种原因时,队列里只会显示一个');
  assert.match(risk, /jsonb_agg\(DISTINCT r\)/, 'reviewReasons 没有去重累积 —— 重投会把同一条原因堆成一串');
});

test('⑨ 出款条件进配置、进回读、进积木,三处都有落点', () => {
  const spec = {
    trigger: { kind: 'invocation' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '2000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
    withdrawal: { review: { days: 30 }, wagering: { basis: 'BONUS', multiplier: 3 }, timeLock: { hours: 24 } },
  };
  assert.ok(RuleSpecSchema.safeParse(spec).success, '带出款条件的配置过不了 zod');
  // 回读:**三项都要有落点**。漏掉的形态是「确认页上看不见的资金参数」。
  const blocks = readbackSpec(spec as ReadbackSpec, 0);
  const w = blocks.find((b) => b.key === 'withdrawal');
  assert.ok(w, '回读里没有出款条件这一块');
  assert.equal(w!.lines.length, 4, '出款条件的回读行数不对(稽核 1 + 打码 2 + 时间锁 1)');
  // 积木:反编译得出来,编译回去逐字段相同。
  const d = decompileSpec(spec);
  assert.ok(d.ok, `带出款条件的配置反编译不回来:${d.ok ? '' : d.reason}`);
  assert.deepStrictEqual(compileGraph(d.graph), spec, '出款条件往返之后变了');
  const kinds = d.ok ? d.graph.blocks.filter((b) => b.type.startsWith('withdraw.')).map((b) => b.type) : [];
  assert.deepEqual(kinds.sort(), ['withdraw.review', 'withdraw.timeLock', 'withdraw.wagering']);
});

test('⑩ 「充值 + 奖励」基数只有充值触发配得出来', () => {
  // 数同类(#220 与投注触发那两次):没有充值上下文,基数取 0 →「打 10 倍」变成「不用打」。
  // 堵在 zod 让它**根本表达不出来**,而不是让执行器发放时兜底。
  const base = {
    window: { startsAt: null, endsAt: null }, conditions: [],
    actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }],
    limits: {}, budgetRef: { kind: 'rule', mode: 'strict' },
    withdrawal: { wagering: { basis: 'DEPOSIT_PLUS_BONUS', multiplier: 3 } },
  };
  assert.equal(RuleSpecSchema.safeParse({ ...base, trigger: { kind: 'invocation' } }).success, false,
    '手动发放竟然能按「充值 + 奖励」算出款打码 —— 没有充值上下文,基数只会算成一半');
  assert.equal(RuleSpecSchema.safeParse({
    ...base, trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  }).success, false, '周期结算同上');
  // 充值触发下合法(奖励改成锁定奖金 —— 充值必须打码,ADR-24)。
  assert.ok(RuleSpecSchema.safeParse({
    ...base, trigger: { kind: 'event', event: 'deposit.credited' },
    actions: [{
      type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '1000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
  }).success, '充值触发下「充值 + 奖励」基数应该合法');
});

test('⑪ 一项都不放的出款条件是配置错误,不是「空的出款条件」', () => {
  // 空对象会在库里留下一段没有任何含义的配置,而运营在界面上看到「出款条件」四个字、
  // 以为自己配了什么。
  const spec = {
    trigger: { kind: 'invocation' }, window: { startsAt: null, endsAt: null }, conditions: [],
    actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }],
    limits: {}, budgetRef: { kind: 'rule', mode: 'strict' }, withdrawal: {},
  };
  assert.equal(RuleSpecSchema.safeParse(spec).success, false, '空的出款条件竟然存得进去');
  // 积木侧对应:一块都不放时编译器**整个不写这一段**(而不是写一个空对象)。
  const g: RuleGraph = emptyGraph();
  g.blocks = [
    { id: 't', type: 'trigger.manual', values: {}, state: 'filled', guessed: [] },
    { id: 'r', type: 'reward.cash', values: { formula: 'fixed', amountCents: '1000' }, state: 'filled', guessed: [] },
  ];
  assert.ok(!('withdrawal' in compileGraph(g)), '没放出款积木时,配置里不该有 withdrawal 这一段');
});

test('⑫ 默认值与可选项:稽核 30 天 · 基数只有两档 · 四种种类', () => {
  assert.equal(DEFAULT_REVIEW_DAYS, 30);
  // 批 4(2026-09-19)加 `depositFirst`:提款前须先完成一笔充值 —— 注册送体验金的主防线。
  assert.deepEqual(HOLD_KINDS, ['review', 'wagering', 'timeLock', 'depositFirst']);
  // **没有「全部余额」那一档**:那会把玩家自己充的钱也算进活动义务里,
  // 而他并没有因为这条活动而欠下那部分。
  assert.deepEqual(WAGER_BASIS_OPTIONS.map((o) => o.value), ['BONUS', 'DEPOSIT_PLUS_BONUS']);
});

test('⑬ 积木脸上与提交前那张卡上,三种条件都说得出人话', () => {
  const g: RuleGraph = emptyGraph();
  g.blocks.push({ id: 't', type: 'trigger.manual', values: {}, state: 'filled', guessed: [] });
  const mk = (type: string, values: Record<string, unknown>): Block =>
    ({ id: type, type, values: values as Block['values'], state: 'filled', guessed: [] });
  const blocks = [
    mk('withdraw.review', { days: 30 }),
    mk('withdraw.wagering', { basis: 'BONUS', multiplier: 3 }),
    mk('withdraw.timeLock', { hours: 24 }),
  ];
  for (const b of blocks) {
    const probe: RuleGraph = { blocks: [...g.blocks, b], globals: g.globals };
    const text = blockSummary(b, probe);
    assert.ok(text.length > 6, `「${b.type}」在积木上画不出那行字`);
    assert.ok(!/undefined|NaN|\[object/.test(text), `「${b.type}」的那行字里有没渲染出来的东西:${text}`);
  }
  // 提交前那张资金要点卡的第一行由它产出 —— 有稽核与没稽核必须说得不一样。
  const withReview = describeWithdrawalBlock({ review: { days: 30 } });
  assert.equal(withReview.length, 1);
  assert.match(withReview[0], /人工稽核/);
  assert.deepEqual(describeWithdrawalBlock(undefined), [], '没配出款条件时不该凭空说出一条');
});

test('⑭ 玩家在奖金中心看得到自己背着什么(不挡人的也要显示)', () => {
  const line = playerHoldLine(facts({ kind: 'review', expiresAt: new Date('2026-10-11T12:00:00Z') }), '首充礼', TZ, NOW);
  assert.ok(line && line.includes('首充礼'), '稽核义务在玩家侧看不到 —— 他提现被审时会以为出了故障');
  // **不写「通常 N 小时内」**:那是一个我们并不保证的数,写了就是承诺。
  assert.ok(!/小时内|分钟内/.test(line!), '玩家文案承诺了一个我们并不保证的处理时长');
  assert.equal(playerHoldLine(facts({ kind: 'review', status: 'CLEARED' }), '首充礼', TZ, NOW), null,
    '已经清掉的义务还在玩家页上显示');
  assert.match(operatorReason('首充礼'), /首充礼/, '给运营那行没说是哪条活动');
});

test('⑮ 出款积木在每一种触发下都放得进去 —— 它与触发方式无关', () => {
  // 出款条件管的是「拿了钱之后怎么提」,与「这笔钱怎么来的」无关。
  // 按触发收口的话,形态是「返现活动配不了出款条件」,而返现的免打码现金最需要它。
  for (const t of ['trigger.deposit', 'trigger.bet', 'trigger.sweep', 'trigger.manual']) {
    const g: RuleGraph = emptyGraph();
    g.blocks.push({ id: 't', type: t, values: {}, state: 'filled', guessed: [] });
    for (const w of ['withdraw.review', 'withdraw.wagering', 'withdraw.timeLock']) {
      assert.equal(availability(w, g).ok, true, `${t} 下放不进「${w}」`);
    }
  }
});
