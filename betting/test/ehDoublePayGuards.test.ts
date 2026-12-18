import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fnBody, regionFrom } from './sliceAt';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { voidTxRef, isVoidTxRef } from '../src/lib/pendingRoundsSpec';
import { VOIDED_ROUND_CREDIT_FLAG } from '../src/lib/risk';
import { isRegisteredRiskType } from '../src/lib/riskTypeLabels';

// 块 A 收口(T11,2026-09-06):堵一条双付路径 + 两个从没测过的动作。
//
// 行为验证在 `scripts/e2e-elitehubz.ts` 场景 ㊳–㊶(真 HTTP、真账本)。
// 这里是**接线守卫**:判定写对、接错地方,故障形态一模一样(纪律 ②⁗)——
// 而这三道闸的共同特征是**错了完全静默**:钱多发一笔、少发一笔,账目照样是平的。

const WALLET = 'src/integrations/elitehubz/wallet.ts';
const HEALTH = 'src/lib/elitehubzHealth.ts';
const read = (f: string) => readFileSync(f, 'utf8');
/** 剥注释:注释里会原样解释这几道闸,不剥的话断言恒真(纪律 ②′ 的老坑)。 */
const code = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

// ═════════════════════════════════════════════════════════════════════════════
// 一 · 作废之后不许再入账(🔴 双付路径)
// ═════════════════════════════════════════════════════════════════════════════

// 2026-09-15(战役「三方游戏修复」T01):检查本体从本钱包私有的 `ehVoidedRoundAt` / `ehRejectVoidedRound`
// 收进两家共用件 `src/lib/providerRoundVoid.ts`(`refuseIfRoundVoided`)。本节的断言跟着换了形状,
// 守的事情没变;「按资金方向逐步表态」那一整张表在 `test/walletFundGates.test.ts` ①(两家、按登记表)。
const VOID_LIB = 'src/lib/providerRoundVoid.ts';

test('① 作废闸 · 入账三个动词各挂一条(合并的话只挂一个也照样绿)', () => {
  const src = code(read(WALLET));
  // 逐个动词各一条 —— 纪律 ②⁷:一条断言盖多个落点时,少一个照样绿。
  // `ehResettle` 是 2026-09-15 加进来的(盘点 #2,PO 拍板;原判定为什么错见下面「方向」那条)。
  for (const verb of ['ehWin', 'ehComplete', 'ehResettle'] as const) {
    const body = fnBody(src, verb, `T11 ① 作废闸 · ${verb}`);
    assert.match(body, /await refuseIfRoundVoided\(\{/,
      `${verb} 没有判「这一局是不是已经被人工作废」—— 作废退款之后对方补发的入账会照常进玩家余额,玩家两头拿`);
    assert.match(body, /\(at\) => ehVoidedRoundError\(/,
      `${verb} 判了但拒绝时没用本家码表那一档 —— -1 / 500 对方会当成我方故障并无限重投`);
  }
});

test('① 作废闸 · 排在幂等短路之后(排前面会让已受理的那一笔重投突然报错)', () => {
  const src = code(read(WALLET));
  for (const verb of ['ehWin', 'ehComplete', 'ehResettle'] as const) {
    const body = fnBody(src, verb, `T11 ① 位置 · ${verb}`);
    const replayAt = body.search(/if \(existing\) return replayDuplicate\(/);
    const gateAt = body.indexOf('refuseIfRoundVoided(');
    assert.ok(replayAt > 0, `${verb} 里找不到幂等短路 —— 守卫失去了参照物`);
    assert.ok(gateAt > replayAt,
      `${verb}:作废闸排在了幂等短路之前 —— 作废前已受理的那一笔重投会突然报错,`
      + '而对方那边这笔早已成局,两边状态永久分叉(与「停用闸位置」同一条口径)');
  }
});

test('① 作废闸 · 局锚不许手拼(两个单源函数各一条 + 两家钱包里字面量不许出现)', () => {
  const lib = code(read(VOID_LIB));
  const body = regionFrom(lib, 'export async function voidedRoundAt(', '\n}', 'T11 ① 局锚');
  assert.match(body, /providerRoundKey\(/, '局键没走 `providerRoundKey` —— 那是「局号在什么范围内唯一」的唯一定义');
  assert.match(body, /txRef: voidTxRef\(key\)/, '作废锚没走 `voidTxRef` —— T09 换个格式,这道闸就静默失效');
  assert.match(body, /tenantId: p\.tenantId, userId: p\.userId/, '作废查询没带租户 + 玩家作用域 —— 别的租户同号的局会串进来');
  // 手抄一份的形态:直接拼 `manual:` / `:VOID`。漂开之后这道闸恒为「没作废」。两家钱包各扫一次(逐家一条)。
  for (const f of [WALLET, 'src/integrations/cryptogame/wallet.ts']) {
    assert.doesNotMatch(code(read(f)), /'manual:'|`manual:|:VOID'/,
      `${f} 里出现了手拼的作废锚字面量 —— 锚只许从 \`pendingRoundsSpec\` 取`);
  }
});

test('① 作废闸 · **按资金方向挂,不按动词名分族**:纯退回本金的动词不许挂,重新结算必须挂', () => {
  const src = code(read(WALLET));
  // ⚠️ 勘误(2026-09-15,T01;PO 在盘点 §6 #2 授权推翻):本条原写「退款族三个动词(ehRefund / ehResettle /
  // ehReopenRound)一个都不许挂它 —— 闸只许挡入账方向」。**结论「只挡入账方向」是对的,归类是错的**:
  // 它按**动词名**把重新结算并进了「退款族」,而重新结算那条「派新彩」的腿恰恰是**往玩家账户里打钱**的方向
  // (对方 §2.6:先收回上一笔、再派新彩)。于是作废之后对方一条重新结算照付,而这条守卫还在**阻止**正确的修法
  // (盘点新类 N-B)。改成按方向:退回本金(退款 / 重开局)不许挂 —— 对方在作废后发退款是合理的,
  // 重复退由「合计不超未退回部分」挡;挂上去的形态是对方永远退不掉、两边账目从此对不上。
  // ⚠️ 勘误(2026-09-15,T01b · N1 返修,PO 裁决 D-266):本条第二版把 `ehRefund` 与 `ehReopenRound`
  // 并列成「一个函数一个方向,整函数体不许出现这个调用」——`ehReopenRound` 仍然成立,但 `ehRefund`
  // **不再成立**:它是一个端点收五个子类型,其中 Type 8 Adjust 正数没有前置下注、是局内派彩类的
  // 入账(与 ehWin/ehResettle 同一形态,N1),而另外三支(取消整局 / 取消指定交易 / 收回派彩)仍是
  // 纯退本金。同一个函数体内部现在**确实**出现 `refuseIfRoundVoided(`(挂在 `if (isAdjustPositive)`
  // 分支里),整函数体扫描分不出「这个调用只挂在哪个分支」——这条判据下沉到下面那条**判定直接构成
  // if 条件**的断言,不再对整个 `ehRefund` 做「完全不出现」的黑白判定(逐方向的精确表态已经在
  // `test/providerCreditSteps.ts` 的登记表 + `test/walletFundGates.test.ts` ①,那张表按行区分方向,
  // 本文件这条判据的粒度做不到)。
  const body = fnBody(src, 'ehReopenRound', 'T11 ① 退回本金 · ehReopenRound');
  assert.doesNotMatch(body, /refuseIfRoundVoided\(/,
    'ehReopenRound 挂上了作废闸 —— 它还回的是此前收回的派彩,闸只许挡新彩金入账的方向');
  assert.match(fnBody(src, 'ehResettle', 'T11 ① 重新结算'), /await refuseIfRoundVoided\(\{/,
    'ehResettle 没挂作废闸 —— 作废之后对方一条重新结算,本金退了、彩金又进来(盘点 #2)');
});

test('① 作废闸 · N1(T01b 返修):`ehRefund` 里这道闸只挂在 Adjust 正数分支上,不是无条件调用', () => {
  // 与「判定直接构成 if 条件」同一条纪律(money-and-ledger.md「敞口护栏」一节):
  // 不能只断言 `refuseIfRoundVoided(` 出现过,那样 `if (false && refuseIfRoundVoided(...))`
  // 照样能骗过守卫。要钉住它确实挂在 `isAdjustPositive` 那个 if 分支里。
  const src = code(read(WALLET));
  const body = fnBody(src, 'ehRefund', 'T01b N1 · ehRefund');
  assert.match(body, /const isAdjustPositive = type === EH_REFUND_TYPE\.ADJUST/,
    'ehRefund 里找不到 Adjust 正数的判定条件 —— 守卫失去了参照物');
  assert.match(body, /if \(isAdjustPositive\) \{\s*\n\s*await refuseIfRoundVoided\(\{/,
    'ehRefund 的作废检查没有挂在 `if (isAdjustPositive)` 分支里(要么整函数无条件调用会误伤退款族三支,'
    + '要么根本没接上,N1 的洞又开了)');
  const idem = body.indexOf('findOwnTx(');
  const gateAt = body.indexOf('refuseIfRoundVoided(');
  assert.ok(idem > 0 && gateAt > idem,
    'ehRefund 的作废检查排在了幂等短路之前 —— 作废前已受理的那一笔重投会突然报错,与对方永久分叉');
});

test('① 作废闸 · 拒了要有人知道(拒绝不落行,T09 那张表从此数不到这一笔)', () => {
  const lib = code(read(VOID_LIB));
  const body = regionFrom(lib, 'export async function refuseIfRoundVoided(', '\n}', 'T11 ① 信号');
  assert.match(body, /raiseVoidedRoundCreditFlag\(/,
    '拒了却没有留任何信号 —— 堵住双付的同时把唯一的信号也堵没了');
  assert.match(body, /throw reject\(voidedAt\)/, '判出作废却没有拒 —— 与没挂同形');
  const err = regionFrom(code(read(WALLET)), 'function ehVoidedRoundError(', '\n}', 'T11 ① 拒绝码');
  assert.match(err, /EhCode\.ROUND_NOT_FOUND/,
    '拒绝码不是业务码里的那一档 —— -1 / 500 对方会当成我方故障并无限重投');
  // 标签必须登记。2026-09-18 T09 起没登记的类型显示成「未登记的类型(xxx)」而不是原值,
  // 所以这里改问登记表本身(原来比「标签 ≠ 原值」,兜底文案上线后那个比较恒为真)。
  assert.ok(isRegisteredRiskType(VOIDED_ROUND_CREDIT_FLAG),
    '新的风控类型没登记中文名 —— 运营在风控页看到的是一句「未登记的类型」');
});

test('① 作废闸 · 锚的形状:`providerRoundKey` + `voidTxRef` 拼出来的串确实认得出来', () => {
  // grep 证明不了谓词此刻返回什么(纪律 ②ˣ)—— 这一条真的喂数据跑一遍。
  const key = providerRoundKey({
    provider: 'elitehubz', userId: 'u1', gameCode: 'eh:PRGM_x', roundRef: 'R1', txRef: 'EH:R1:T1:1',
  });
  assert.equal(isVoidTxRef(voidTxRef(key)), true, '第 0 条腿的锚认不出来');
  assert.equal(isVoidTxRef(voidTxRef(key, 2)), true, '第 n 条腿的锚认不出来');
  // 同一局第二次算出来的键必须逐字相同(否则这道闸每次查的是不同的行)。
  const again = providerRoundKey({
    provider: 'elitehubz', userId: 'u1', gameCode: 'eh:PRGM_x', roundRef: 'R1', txRef: '别的单号',
  });
  assert.equal(voidTxRef(again), voidTxRef(key), '局锚受 txRef 影响了 —— 有 roundRef 时它不该参与');
});

// ═════════════════════════════════════════════════════════════════════════════
// 二 · 0 元派彩跳过(战役 P-8 / 盘点 #10)
// ═════════════════════════════════════════════════════════════════════════════

test('② 0 元派彩 · 不记分录、不落流水行,但完结事件照发', () => {
  const src = code(read(WALLET));
  const body = fnBody(src, 'ehWin', 'T11 ② 零额派彩');
  const zero = regionFrom(body, 'if (amount === 0n) {', '  try {', 'T11 ② 零额分支');
  assert.doesNotMatch(zero, /postJournal\(/, '零额分支里还在记分录 —— 玩家余额记录里那行「派彩 $0.00」就是它');
  assert.doesNotMatch(zero, /providerTransaction\.create\(/, '零额分支里还在落流水行 —— 它会出现在游戏记录里');
  assert.match(zero, /emitRoundSettled\(/,
    '零额分支没发完结事件 —— 跳过的只该是钱那一半;不发的话返佣/返水永远等不到这一局');
  assert.match(zero, /code: EhCode\.OK/, '零额派彩没回 Code 0(对方要的是「我收到了」)');
});

test('② 0 元派彩 · 判据是「等于 0」,不是「很小」', () => {
  const src = code(read(WALLET));
  const body = fnBody(src, 'ehWin', 'T11 ② 判据');
  assert.match(body, /if \(amount === 0n\) \{/,
    '零额判据写成了阈值比较 —— 1 分的派彩会被静默吞掉,而玩家真的赢了那 1 分');
});

// ═════════════════════════════════════════════════════════════════════════════
// 三 · `/complete` 双发(盘点 #11)
// ═════════════════════════════════════════════════════════════════════════════

test('③ 重复完结 · `ehComplete` 判一次「已结算且之后没动静」,命中就不入账', () => {
  const src = code(read(WALLET));
  const body = fnBody(src, 'ehComplete', 'T11 ③ 重复完结');
  assert.match(body, /const settledAt = await ehSettledWithNothingSince\(/,
    '`/complete` 没有判重复完结 —— Win(CompleteRound) 之后再来一次 complete 会再入一次账,'
    + '而返佣的整轮锚已经按第一次的净亏计提过了(佣金高估)');
  const hit = regionFrom(body, 'if (settledAt) {', '      const userAcc', 'T11 ③ 命中分支');
  assert.doesNotMatch(hit, /postJournal\(/, '重复完结命中之后还在记分录');
  assert.doesNotMatch(hit, /providerTransaction\.create\(/,
    '重复完结命中之后落了锚行 —— 落了的话「结算之后没有新行」就不再成立,第三次完结反而会被放行');
  assert.doesNotMatch(hit, /emitRoundSettled\(/, '重复完结命中之后还重发了 round.settled');
});

test('③ 重复完结 · 判据必须**收窄到「之后没动静」**,不许写成「结算过就拒」', () => {
  const src = code(read(WALLET));
  const body = regionFrom(src, 'async function ehSettledWithNothingSince(', '\n}', 'T11 ③ 判据');
  assert.match(body, /type: 'round\.settled'/, '判据没看结算事件');
  assert.match(body, /createdAt: \{ gt: settled\.occurredAt \}/,
    '判据只看了「结算过没有」—— 取消整局 → 重开局之后那一局再也完结不了:'
    + '玩家少拿钱、推广人少拿佣金,而且完全静默(fail-closed 比 fail-open 更难发现)');
  assert.match(body, /return newer \? null : settled\.occurredAt;/,
    '「结算之后又动过」没有让这道闸放行 —— 反向那一半没了');
});

test('③ 重复完结 · 回查用的复合局键与写事件时**同一个函数**(同源才不会漂)', () => {
  const src = code(read(WALLET));
  const emit = regionFrom(src, 'async function emitRoundSettled(', '\n}', 'T11 ③ 事件写侧');
  // 2026-09-15,T06:写事件改调统一出口 `providerRoundSettled.emitProviderRoundSettled`
  // (局号构造收在那一处,全仓不许再手拼——见 `test/providerRoundSettledSingleSource.test.ts`)。
  // 这里只需确认写侧确实委托给了统一出口、原样传了裸局号,不再自己拼复合键。
  assert.match(emit, /emitProviderRoundSettled\(tx, \{/,
    'emitRoundSettled 必须改调统一出口,不许自己再拼一遍局号');
  assert.match(emit, /rawRoundRef: roundId/, '必须原样传裸局号,不能在这里先拼成复合键再传');
  const outlet = code(read('src/lib/providerRoundSettled.ts'));
  assert.match(outlet, /roundRef: eventRoundRef\(provider, ext, rawRoundRef\)/,
    '统一出口内部必须用 `eventRoundRef` 拼局号——这是全仓唯一允许出现这行拼法的地方');
  const complete = fnBody(src, 'ehComplete', 'T11 ③ 回查侧');
  assert.match(complete, /const eventRef = eventRoundRef\(ELITEHUBZ_PROVIDER, game\.ext, roundId\);/,
    '回查侧没走 `eventRoundRef`');
});

// ═════════════════════════════════════════════════════════════════════════════
// 四 · 时钟量测挂到 60 秒拨测上(裁决 D-48)
// ═════════════════════════════════════════════════════════════════════════════

test('④ 拨测 · 量了时钟,且排在解析信封之前', () => {
  const src = code(read(HEALTH));
  assert.match(src, /await noteClockSkew\(res\.headers\.get\('date'\), '在线拨测 GET \/api\/sm\/services\/providers'\)/,
    '60 秒一次的拨测没有量时钟偏差 —— 量测只剩两条日频出站,可能一天才量到一次,'
    + '而时钟超窗的表现是「对方全部回调失败」,与密钥/站点码配错完全同形');
  const noteAt = src.indexOf('noteClockSkew(');
  const parseAt = src.indexOf('JSON.parse(text)');
  assert.ok(noteAt > 0 && parseAt > noteAt,
    '量测排在了解析信封之后 —— 对方回 500 / 非 JSON 的那些响应同样带 Date 头,'
    + '而那批故障恰恰最需要把「对方在报错」与「两边时钟差了三分钟」分开');
});

test('④ 拨测 · 我方读数取「拿到响应那一刻」,不许拿任务开始时刻', () => {
  const src = code(read(HEALTH));
  assert.doesNotMatch(src, /noteClockSkew\([^)]*, now\)/,
    '把任务开始时刻当成我方读数了 —— 请求最长 5 秒,而告警阈值恰好也是 5 秒,'
    + '网络稍慢这一行就会无缘无故地黄(「正常的不许黄」)');
});

test('④ 拨测 · 未配置时**不出站**(那一档 return 在量测之前)', () => {
  const src = code(read(HEALTH));
  const body = fnBody(src, 'probeEliteHubzStatus', 'T11 ④ 未配置');
  const guardAt = body.indexOf('if (!integ.configured) return null;');
  const noteAt = body.indexOf('noteClockSkew(');
  assert.ok(guardAt > 0, '找不到「未配置就返回」那道闸 —— 守卫失去了参照物');
  assert.ok(noteAt > guardAt,
    '未配置那道闸排在量测之后 —— 一家还没接入的供应商会凭空长出一行时钟读数,'
    + '而那个读数量的是谁的时钟根本说不清');
});
