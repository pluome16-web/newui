import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom, fnBody } from './sliceAt';
import { repoFiles } from './scanFiles';
import {
  NEGATIVE_BALANCE_FLAG, SEVERITY_YARDSTICK_FLOOR_CENTS,
  negativeBalanceSeverity, negativeBalanceAlertKey, negativeBalanceAlertText,
  negativeBalanceSourceLabel,
} from '../src/lib/negativeBalanceSpec';
import { evaluateFundsHold } from '../src/lib/fundsHoldSpec';
import { PROVIDER_FIELDS } from '../src/lib/providerIntegrationSpec';

// 玩家欠款(负余额)信号(T22,PRD `2026-09-05-elitehubz-production-readiness.md` §3.3)。
//
// ⚠️ **这一档只补信号,不补闸。** PRD 承诺的「禁下注 / 禁提现」账本早就挡死了
// (不变量:借记不得使余额转负),缺的只有「有人欠着平台的钱、今天没人知道」。
// 所以本文件既钉「信号真的发得出去」,也钉「**没有**冒出第二套禁下注/禁提现判定」。
//
// 分两半:行为断言喂真实形状的数据跑(纪律 ②ˣ:grep 证明不了一个符号此刻指什么);
// 接线守卫钉「谁调了谁」(纪律 ②⁗:纯函数写对、接错地方,故障形态一模一样)。
// 走真账本的链路在 `scripts/e2e-elitehubz.ts` 场景 ⑨/⑩/㉘–㉛。

const read = (f: string) => readFileSync(f, 'utf8');
/** 剥注释:全文 grep 的守卫必须先剥,否则「注释里解释了为什么」会让断言恒真。 */
const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const WALLET = 'src/integrations/elitehubz/wallet.ts';
const DEPOSITS = 'src/lib/deposits.ts';
const LOTTERY = 'src/lib/lottery.ts';
const HOLD = 'src/lib/fundsHold.ts';

// ── ① 分档:刻度是运营配的那个阈值,阈值 0 要有兜底刻度 ──────────────────────

test('① 严重度按「欠款 / 阈值」分档,4 倍是 HIGH 的门槛', () => {
  const T = -10_000n; // 阈值 −$100
  assert.equal(negativeBalanceSeverity({ debtCents: 10_000n, thresholdCents: T }), 'MEDIUM',
    '刚跌破阈值就报 HIGH 的话,运营分不出先追哪一个');
  assert.equal(negativeBalanceSeverity({ debtCents: 39_999n, thresholdCents: T }), 'MEDIUM', '差一分不到 4 倍');
  assert.equal(negativeBalanceSeverity({ debtCents: 40_000n, thresholdCents: T }), 'HIGH', '恰好 4 倍是 HIGH(边界含)');
  assert.equal(negativeBalanceSeverity({ debtCents: 500_000n, thresholdCents: T }), 'HIGH');
});

test('① 阈值 0(任何负余额都进保护)不能当刻度用 —— 否则每一条都是 HIGH,分档等于没有', () => {
  // 这一档恰恰是运营把闸调到最灵敏的那一档,信号量最大,最不该失去分级。
  assert.equal(negativeBalanceSeverity({ debtCents: 100n, thresholdCents: 0n }), 'MEDIUM',
    '欠 $1 报 HIGH —— 说明拿 0 当刻度算了 `debt >= 0 * 4`,恒真');
  assert.equal(
    negativeBalanceSeverity({ debtCents: SEVERITY_YARDSTICK_FLOOR_CENTS * 4n, thresholdCents: 0n }), 'HIGH',
    '兜底刻度没生效 —— 阈值 0 时该用平台默认 $100 当刻度');
  // 正数阈值是笔误(取值层已经会回落),真漏进来也不许把刻度算成负数。
  assert.equal(negativeBalanceSeverity({ debtCents: 100n, thresholdCents: 12_345n }), 'MEDIUM');
});

// ── ② 告警文案:说得出哪个玩家、欠多少、因为哪一笔 ──────────────────────────

test('② 告警说得出「谁 · 欠多少 · 哪一笔」,并且不叫人去后台找开关', () => {
  const t = negativeBalanceAlertText({
    who: 'P100234', debtCents: 12_345n, thresholdCents: -10_000n,
    source: 'eh_refund', refKey: 'E2EEH:R9',
  });
  for (const must of ['P100234', '123.45']) {
    assert.ok(t.title.includes(must) || t.detail.includes(must),
      `告警里没有「${must}」—— 运营收到之后第一件事仍然是回来翻库,这条告警只起了「有事发生」的作用`);
  }
  assert.ok(t.detail.includes('E2EEH:R9'), '告警没说是哪一笔造成的 —— 「因为哪一笔」是分诊的第一步');
  assert.ok(t.detail.includes(negativeBalanceSourceLabel('eh_refund')), '告警没说这笔钱是怎么没的');
  assert.ok(t.detail.includes('100.00'), '告警没说阈值是多少 —— 运营判断不了这是「刚跌破」还是「欠了很多」');
  // 这一档**不需要运营去开任何闸**,叫他去后台找开关是把人引向一个不存在的动作。
  assert.ok(/追这笔钱/.test(t.detail), '告警没说该干什么 —— 这一档要做的是去追钱,不是去后台改开关');
});

test('② 来源认不出来时退回原始值,不给空串', () => {
  assert.equal(negativeBalanceSourceLabel('what_is_this'), 'what_is_this',
    '空白让人以为界面坏了(与 riskTypeLabel 同一条)');
  for (const s of ['eh_refund', 'deposit_reversal', 'lottery_reverse']) {
    assert.notEqual(negativeBalanceSourceLabel(s), s, `三条真写方之一 ${s} 没有中文名`);
  }
});

test('② 告警去重键按玩家分,不按笔 —— 同一个人连着被压两次是同一件事', () => {
  assert.notEqual(negativeBalanceAlertKey('t1', 'u1'), negativeBalanceAlertKey('t1', 'u2'));
  assert.notEqual(negativeBalanceAlertKey('t1', 'u1'), negativeBalanceAlertKey('t2', 'u1'));
  assert.equal(negativeBalanceAlertKey('t1', 'u1'), negativeBalanceAlertKey('t1', 'u1'));
});

// ── ③ 两档谁盖谁:确定答案,不是「看谁先跑」──────────────────────────────────

test('③ `unanchored_credit` **单向**盖过 `negative_balance`,反向不盖', () => {
  // 一个玩家可以同时「被凭空发钱冻着」和「欠着款」。两个原因的解除方式不同
  // (无锚只能人工、欠款充值抵平即自动解除),所以取严的那一档必须赢。
  const enterUnanchored = evaluateFundsHold({
    balanceCents: -20_000n, negativeBalanceThresholdCents: -10_000n,
    currentReason: NEGATIVE_BALANCE_FLAG, event: 'unanchoredCreditOverLimit',
  });
  assert.deepEqual(enterUnanchored, { next: 'enter', reason: 'unanchored_credit' },
    '欠款档没被无锚档盖掉 —— 留成 negative_balance 的话玩家充一笔钱就把「对方凭空发的钱要人工看」冲掉了');

  const debitWhileUnanchored = evaluateFundsHold({
    balanceCents: -50_000n, negativeBalanceThresholdCents: -10_000n,
    currentReason: 'unanchored_credit', event: 'debit',
  });
  assert.deepEqual(debitWhileUnanchored, { next: 'unchanged' },
    '欠款档把无锚档覆盖掉了 —— 更松的那一档赢了,玩家充一笔钱就自动解除');

  const creditWhileUnanchored = evaluateFundsHold({
    balanceCents: 100n, negativeBalanceThresholdCents: -10_000n,
    currentReason: 'unanchored_credit', event: 'credit',
  });
  assert.deepEqual(creditWhileUnanchored, { next: 'unchanged' }, '无锚档被充值解开了(它只能人工解)');
});

test('③ 负得不到阈值不许挂(「正常的不许黄」与「该黄的要黄」一样重要)', () => {
  const near = evaluateFundsHold({
    balanceCents: -2_000n, negativeBalanceThresholdCents: -10_000n, currentReason: null, event: 'debit',
  });
  assert.deepEqual(near, { next: 'unchanged' }, '欠 $20、阈值 $100 就把人挂上了 —— 风控页会被小额欠款淹掉');
  const at = evaluateFundsHold({
    balanceCents: -10_000n, negativeBalanceThresholdCents: -10_000n, currentReason: null, event: 'debit',
  });
  assert.deepEqual(at, { next: 'enter', reason: NEGATIVE_BALANCE_FLAG }, '恰好等于阈值要挂(边界含)');
});

// ── ④ 写方:每一条能把玩家现金账户压成负的路径,都要接上 ──────────────────────

/**
 * **能让玩家余额转负的路径登记表。**
 *
 * 派单原话是「全仓真正使用 `allowNegative` 的只有一处」—— **复核下来不是一处,是四处**,
 * 其中三处打在玩家的**现金账户**上。漏掉任何一处的形态是:那条路造出来的欠款
 * 一个信号都没有,而另外两条好好的,谁也不会发现少了一条。
 * ⚠️ `src/lib/lottery.ts`(六合彩整期冲正)已随该功能整体下线(2026-09-22)一并从本表删除 ——
 * 现金账户那一类从三条降到两条。
 *
 * 所以这里不写「至少有一处接上了」,而是**逐条登记 + 逐条钉**(纪律 ②⁷):
 * 新出现一个 `allowNegative` 调用点而没进本表 → 红;表里的文件消失 → 红。
 */
const NEGATIVE_WRITERS: Record<string, { cash: boolean; why: string }> = {
  'src/integrations/elitehubz/wallet.ts': {
    cash: true,
    why: '退款族:取消整局要退本金**并且**收回已派出的彩金,对方 §2.7 明写 negative balance supported',
  },
  'src/lib/deposits.ts': {
    cash: true,
    why: '充值冲正/退单:钱已被花掉时退回去就成了欠款(函数头注释原文 "= the debt owed")',
  },
  'src/lib/referrals.ts': {
    cash: false,
    why: '打在 REFERRAL **待结算佣金**账户上,不是玩家的现金余额 —— 佣金欠款由后续佣金抵扣,'
      + '与「玩家欠平台钱、提不了现」是两件事,不进本档信号',
  },
};

test('④ `allowNegative` 的调用点没有一个漏出登记表(数同类,不是修一个)', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length >= 200, `扫描面只有 ${files.length} 个文件 —— 守卫在空转`);
  assert.ok(files.includes('src/lib/negativeBalanceSpec.ts'),
    '本批新文件不在扫描面里 —— 按 git 跟踪状态取集合的老坑(纪律 ②ᶻ″)');

  // 只认**真的传给 postJournal** 的那一半:类型声明、判定层的字段名不算调用点。
  const CALL = /allowNegative:\s*(true|plan\.allowNegative)/;
  const hits = files.filter((f) => strip(read(f)).split('\n').some((l) => CALL.test(l)));
  assert.ok(hits.length >= 3, `只扫到 ${hits.length} 个 allowNegative 调用点 —— 检测器已经失效,下面几条是恒真的`);
  assert.deepEqual(hits.sort(), Object.keys(NEGATIVE_WRITERS).sort(),
    '有 `allowNegative` 的调用点没进登记表 —— 新路径造出来的欠款会一个信号都没有,'
    + '而另外几条好好的,谁也不会发现少了一条');
});

test('④ 两条现金写方**各自**接上了写方,且都在事务里(合并成一条的话漏一条照样绿)', () => {
  for (const [file, meta] of Object.entries(NEGATIVE_WRITERS)) {
    const src = strip(read(file));
    const calls = [...src.matchAll(/enterNegativeBalanceHold\(\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
    if (!meta.cash) {
      assert.equal(calls.length, 0, `${file} 接了欠款写方,但它动的不是玩家现金账户(${meta.why})`);
      continue;
    }
    assert.equal(calls.length, 1, `${file} 有 ${calls.length} 个 enterNegativeBalanceHold —— 应当恰好一个(${meta.why})`);
    assert.equal(calls[0], 'tx',
      `${file} 的 enterNegativeBalanceHold 收的是 \`${calls[0]}\` 而不是事务客户端 —— `
      + '扣款与挂保护态不在同一事务里,「钱扣走了但没冻住」就成了一种可达状态');
  }
});

test('④ 三个 EliteHubz 动词各自出一次欠款信号(退款 / Resettle / reopenround)', () => {
  // 三个动词都经 `ehApplyPlan` 落账,所以闸在一处;但**留痕在事务外**,三个动词各调一次。
  //
  // ⚠️ **不能用 `fnBody`**(2026-09-06 证伪当场抓到):它切到「下一个 `export async function`」,
  // 而 `ehReopenRound` 后面隔着几百行才有下一个 —— 切出来的片段把 `ehNoteNegativeBalance`
  // **自己的定义**也包了进去,于是把那个动词里的调用整行删掉,断言照样命中定义、**恒绿**。
  // 所以逐个动词写死终点锚(锚点找不到 `regionFrom` 会直接失败,不会返回空串)。
  // **先按原文切,再剥注释** —— 终点锚是一行注释,先剥的话锚点当场就没了(实测:守卫红在
  // 「找不到终点锚点」上,那正是 `regionFrom` 该有的行为,而不是静默切错范围)。
  const raw = read(WALLET);
  const ENDS: Record<string, string> = {
    ehRefund: 'export async function ehResettle',
    ehResettle: 'export async function ehReopenRound',
    ehReopenRound: '// ── 退款族共用件',
  };
  for (const [verb, end] of Object.entries(ENDS)) {
    const body = strip(regionFrom(raw, `export async function ${verb}(`, end, `T22 · ${verb} 的欠款留痕`));
    assert.ok(body.length > 300 && body.length < 4000,
      `${verb} 切出 ${body.length} 字 —— 太短会空转,太长会把共用件的定义也包进来(那正是恒绿的成因)`);
    assert.ok(!body.includes('function ehNoteNegativeBalance'),
      `${verb} 的片段里出现了 ehNoteNegativeBalance 的**定义** —— 终点锚切太远,下面那条会被定义满足而恒绿`);
    assert.match(body, /ehNoteNegativeBalance\(ctx,/,
      `${verb} 没有出欠款信号 —— 这个动词造成的欠款永远不会有人知道,而另外两个动词是好的`);
  }
});

test('④ 三条入账路径各自把欠款告警报了恢复(只写报警那一半 = 告警永远挂着)', () => {
  const src = strip(read(DEPOSITS));
  const fns = ['confirmCryptoDeposit', 'creditCryptoTransfer', 'creditFiatDeposit'];
  for (const fn of fns) {
    const body = fnBody(src, fn, `T22 · ${fn} 的恢复告警`);
    assert.match(body, /clearNegativeBalanceAlert\(/,
      `${fn} 抵平解除之后没有报恢复 —— 他早就还清了而告警一直挂着,下一次真出事被当成「那条还没消」`);
    assert.match(body, /holdCleared === 'negative_balance'/,
      `${fn} 无条件报了恢复 —— 充了没充够时提前说「好了」,比不报更糟`);
  }
});

test('④ 告警走 `reportCondition` 的**两半**:挂上时报警、抵平时报恢复', () => {
  // 只写报警那一半的形态,`opsAlert.reportCondition` 的注释里已经写死了:
  // 「故障恢复之后告警一直挂着,下一次真出事反而被当成『那条还没消』」。
  // 这里钉的是**接线**(纪律 ②⁗:纯函数写对、接错地方,故障形态一模一样),
  // 文案本身由上面 ② 的行为断言管。
  const RISK = 'src/lib/risk.ts';
  const raw = read(RISK);
  const fire = strip(regionFrom(raw, 'export async function raiseNegativeBalanceFlag', '\nexport async function clearNegativeBalanceAlert', 'T22 报警侧'));
  assert.ok(fire.length > 400, `报警侧只切出 ${fire.length} 字 —— 锚点变了,下面的断言会空转`);
  assert.match(fire, /reportCondition\(\{[\s\S]*?\},\s*true\)/, '挂上欠款时没有报警');
  assert.match(fire, /riskFlag\.create\(/, '挂上欠款时没有落风控标记 —— 运营的就地处置入口就是它');
  assert.match(fire, /negativeBalanceAlertKey\(/, '告警键不是共用的那个 —— 报警与报恢复用不同的键,恢复永远收不掉那条');

  const clear = strip(regionFrom(raw, 'export async function clearNegativeBalanceAlert', null, 'T22 恢复侧'));
  assert.match(clear, /reportCondition\(\{[\s\S]*?\},\s*false\)/, '抵平之后没有报恢复');
  assert.match(clear, /negativeBalanceAlertKey\(/, '恢复用的不是报警那个键 —— 那条告警永远收不掉');
});

// ── ⑤ 阈值只有一个取值口 ────────────────────────────────────────────────────

test('⑤ 三条写方都经 `negativeBalanceThresholdFor` 取阈值,不自己读配置', () => {
  for (const [file, meta] of Object.entries(NEGATIVE_WRITERS)) {
    if (!meta.cash) continue;
    const src = strip(read(file));
    assert.match(src, /negativeBalanceThresholdFor\(/,
      `${file} 没走统一取值口 —— 「后台改了一个数,三条只有两条跟着变」而运营只见到一个输入框`);
    assert.ok(!/config[^\n]*negativeBalanceThreshold/.test(src),
      `${file} 自己去配置里掏阈值了 —— 取值口径每多一份就多一处会漂的地方`);
  }
});

test('⑤ 带 `negativeBalanceThreshold` 的供应商卡只有一张 —— 多一张就要先回答「两张填不同怎么办」', () => {
  const cards = Object.entries(PROVIDER_FIELDS)
    .filter(([, fields]) => fields.some((f) => f.key === 'negativeBalanceThreshold'))
    .map(([p]) => p);
  assert.deepEqual(cards, ['elitehubz'],
    `现在有 ${cards.length} 张卡带这个字段(${cards.join(' / ')})—— `
    + '`negativeBalanceThresholdFor` 只读其中一张,另一张运营填了不会有任何效果。'
    + '「两张填了不同的数取哪个」是产品决定(取更严 / 按来源分),不是写页面的人可以顺手定的');
});

// ── ⑥ 本单**没有**新增第二套禁下注 / 禁提现判定 ──────────────────────────────

test('⑥ 写方只挂标记、不拒任何东西(账本的防穿透已经是那道闸)', () => {
  const body = regionFrom(read(HOLD), 'export async function enterNegativeBalanceHold', '\nexport ', 'T22 写方');
  assert.ok(body.length > 500, `写方只切出 ${body.length} 字 —— 锚点变了,下面的负向断言会恒真`);
  const code = strip(body);
  assert.ok(!/\bthrow\b/.test(code),
    '欠款写方里出现了 throw —— 它一旦开始拒绝,就是第二套「禁下注/禁提现」判定,'
    + '与账本不变量两套口径分叉之后「后台说冻着、账本说能扣」最难查');
  assert.match(code, /event: 'debit'/, '写方没给纯层表态事件类型 —— 判定口径只能有一份');
});

// ⑥「保护态的读方(= 真正在拒绝的那些)一个没多、一个没少」已并进 test/singleSiteRegistry.test.ts G2-11
// (2026-09-11 T09,精确模式)。T22 只补信号不补闸:多一个读方就是多一套判定,少一个则是玩家那条路悄悄放开了。

test('⑥ 三条写方文件里没有冒出新的玩家拒绝文案', () => {
  for (const [file, meta] of Object.entries(NEGATIVE_WRITERS)) {
    if (!meta.cash) continue;
    const src = strip(read(file));
    // 钱包那个文件本来就有一处读方(扣款前判保护态,T08 做的),那一处不是本单加的。
    // 六合彩那一处是 2026-09-19 PO 定的「本站下注也拦」(`placeBets` 下注事务里,不在冲正写方里):
    // 读方的增减由 `singleSiteRegistry` G2-11 精确钉着,这里只防**写方**冒出第二套拒绝。
    // 数的是**使用处**:import 那一行不是拒绝(六合彩那处要 import 这句原文)。
    const code = src.split('\n').filter((l) => !/^\s*import\b/.test(l)).join('\n');
    const hits = (code.match(/FUNDS_HOLD_PLAYER_MESSAGE/g) ?? []).length;
    const allowed = file === WALLET || file === LOTTERY ? 1 : 0;
    assert.ok(hits <= allowed,
      `${file} 里有 ${hits} 处保护态拒绝文案(允许 ${allowed})—— 本单不许再造禁下注/禁提现的闸`);
  }
});
