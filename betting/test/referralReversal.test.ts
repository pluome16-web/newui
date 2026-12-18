import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { providerKeys, landingOf, noneReason } from './providerLandings';
import { capsOf, eventRoundRef, rawRoundRef, providerRoundAnchor, gameExtOf } from '../src/lib/providerCapabilities';
import { bucketsOf, stakeForCommissionCents } from '../src/lib/providerTxnNet';

// 返佣冲正(2026-08-07 主线一)。盘点查出:**三方三条退款路径一条都不冲返佣** ——
// 注被撤销了,基于它算出的佣金还留在推广人待结算账户里,可以领走。方向是多发,且完全静默:
// 退款成功、佣金留着,两边各自看都正常。
//
// 本组钉两件事:① 锚在计提侧与冲正侧拼得出同一个字符串(拼不一样 = 冲正找不到计提行,
// 而那种失败一样是静默的);② 每条退款路径都真的调了冲正。

// ── 锚必须两侧一致 ────────────────────────────────────────────────────────
test('**cryptogame:计提侧与冲正侧拼出同一个锚**', () => {
  const gameCode = 'cg:sanguo';
  const raw = 'R-20260807-001';
  // 计提侧:钱包发事件时拼 → 订阅者加前缀
  const evRef = eventRoundRef('cryptogame', 'sanguo', raw);
  assert.equal(evRef, 'sanguo:R-20260807-001');
  const anchorFromEvent = providerRoundAnchor('cryptogame', evRef);
  // 冲正侧:只有落库行(gameCode + 裸局号),要拼出同一个
  const anchorFromRow = providerRoundAnchor('cryptogame', eventRoundRef('cryptogame', gameExtOf('cryptogame', gameCode), raw));
  assert.equal(anchorFromRow, anchorFromEvent, '两侧拼不出同一个锚 = 冲正永远找不到计提行');
  assert.equal(anchorFromEvent, 'cg:sanguo:R-20260807-001');
});

test('**存量事件(不带 provider)仍拼出 `pp:` 锚 —— 已落库的幂等锚一个都不能变**', () => {
  // 2026-09-04:我方直连的 PP 电子整家退役,`PROVIDER_CAPS` 里那一档删除。
  // 但 `capsOf(undefined)` 仍回一个 `codePrefix: 'pp'` 的回落档(`LEGACY_CAP`)——
  // 队列里若还躺着不带 provider 字段的存量事件,它重放时必须拼出与当年逐字相同的锚;
  // 换前缀 = 换幂等域 = 同一笔返佣可能被再发一次。**这条守的正是那件事,别当死代码删。**
  const raw = 'PPROUND-9';
  assert.equal(eventRoundRef(undefined, 'vs20fruitsw', raw), raw, '存量档不拼游戏码(非复合键)');
  assert.equal(providerRoundAnchor(undefined, raw), 'pp:PPROUND-9');
  assert.equal(rawRoundRef(undefined, 'PPROUND-9', 'pp:vs20fruitsw'), 'PPROUND-9');
  assert.equal(gameExtOf(undefined, 'pp:vs20fruitsw'), 'vs20fruitsw');
});

test('从事件的 roundRef 还原裸局号(消费侧查账本用的键)', () => {
  assert.equal(rawRoundRef('cryptogame', 'sanguo:R-1', 'cg:sanguo'), 'R-1');
});

test('**游戏码前缀不许写死长度**(cg: 恰好 3 字符,下一家未必)', () => {
  assert.equal(gameExtOf('cryptogame', 'cg:sanguo'), 'sanguo');
  assert.equal(gameExtOf('someverylongvendor', 'someverylongvendor:x'), 'x');
});

test('未登记的下一家:局号形态按非复合处理,前缀用自己的名字', () => {
  const c = capsOf('evolution');
  assert.equal(c.compositeRoundRef, false);
  assert.equal(providerRoundAnchor('evolution', 'R1'), 'evolution:R1');
});

// ── 接线:每条退款路径都要冲(纯函数看不见调用点,②⁗)────────────────────
// 三方那几条**按落点登记动态枚举**(task-14,2026-09-04)—— 原来写死 pp + cryptogame 两家,
// 第四家带着自己的回滚动词接进来时这条照样全绿,而漏冲的形态是「退款成功、佣金留着,
// 两边各自看都正常」。自研/六合彩不是供应商,仍然逐条写在这里。
// ⚠️ 原「src/lib/lottery.ts / 六合彩整期冲正」一条已随该功能整体下线(2026-09-22)一并删除。
const NON_PROVIDER_REFUND_PATHS: [string, string][] = [];

function refundPaths(): [string, string][] {
  const out: [string, string][] = [];
  for (const p of providerKeys()) {
    const r = landingOf(p).refund;
    if (noneReason(r, `${p} 的 refund`)) continue;
    for (const f of r as string[]) out.push([f, `${p} 的「这一注不算数了」路径`]);
  }
  assert.ok(out.length >= 2, `前置断言:只枚举出 ${out.length} 条三方退款路径,落点登记塌了`);
  return [...out, ...NON_PROVIDER_REFUND_PATHS];
}


// ⚠️ **2026-09-04 升级(盘点 #1)**:断言从「调了返佣冲正」升级为「调了**共用冲正件**」。
//
// 为什么必须升级:2026-08-07 那轮数的是「哪几条**路径**要冲」,守卫也就只数路径 ——
// 而**返水从来不在被数的那个集合里**,于是三条路径全绿,被撤销的注照样发着返水。
// (缺陷类 C-28 · 冲正只撤了一部分下游:要撤的下游数量 = 当初产生的副作用数量,
// 少撤一样不报错、不影响别的、只是多发了一笔钱。)
// 钉「调了共用件」之后,少撤一样在结构上写不出来:计划对象要求四样逐样表态。
const SHARED = 'src/lib/roundReversal.ts';

test('**每条「这一注不算数了」的路径都必须走共用冲正件**(三方按落点登记动态枚举)', () => {
  const paths: [string, string][] = [];
  for (const p of providerKeys()) {
    const r = landingOf(p).refund;
    if (noneReason(r, `${p} 的 refund`)) continue;
    for (const f of r as string[]) paths.push([f, `${p} 的「这一注不算数了」路径`]);
  }
  assert.ok(paths.length >= 2, `前置断言:只枚举出 ${paths.length} 条三方退款路径,落点登记塌了`);
  for (const [f, label] of [...paths, ...NON_PROVIDER_REFUND_PATHS]) {
    const src = readFileSync(f, 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    assert.match(src, /reverseRoundEffects\(tx, \{/,
      `${label}(${f})没走共用冲正件 —— 自己写几行的形态是「漏了其中一样」,而漏掉完全静默`);
    // 走了共用件,还要真的把返佣那一样填上(填 `{ skip }` 也算表态,但得写理由)
    assert.match(src, /referral: (\{ roundAnchors|[\s\S]{0,400}roundAnchors)/,
      `${label}(${f})没有给返佣表态 —— 退款成功而佣金留着,完全静默`);
  }
});

test('**共用件必须真的撤掉每一样**(参数传对了 ≠ 执行了,②⁗)', () => {
  const shared = readFileSync(SHARED, 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  // 一样一条,**不合并成「至少调了一个」** —— 合并的话删掉其中一样照样绿,
  // 而那正是这次要修的缺陷本身(纪律 ②⁷)。
  const MUST: Array<[string, RegExp]> = [
    ['奖金打码流水', /await reverseWagering\(tx, \{/],
    ['VIP 经验', /await reverseVipXpInTx\(tx, /],
    ['推广返佣', /await reverseReferralForRound\(tx, /],
    ['打码返水', /await reverseRebateForAnchors\(tx, \{/],
  ];
  for (const [label, re] of MUST) {
    assert.match(shared, re, `共用冲正件没有真的撤「${label}」—— 计划里填着,执行里没有`);
  }
});

test('**冲正只许有一份实现**(各写一遍必然漏掉某条路径)', () => {
  const svc = readFileSync('src/lib/referrals.ts', 'utf8');
  assert.match(svc, /export async function reverseReferralForRound/);
  // 除了唯一实现处,别的文件不许自己写「查 ReferralEarning 再删」那套
  for (const [f, label] of refundPaths()) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /referralEarning\.delete/, `${label} 自己又写了一遍冲正`);
  }
  // 退款路径也不许再绕过共用件直调任何一样副作用 —— 直调回来 = 又有人能少撤一样。
  for (const [f, label] of refundPaths()) {
    const src = readFileSync(f, 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    for (const fn of ['reverseWagering', 'reverseVipXpInTx', 'reverseReferralForRound', 'reverseRebateForAnchors']) {
      assert.ok(!new RegExp(`await ${fn}\\(`).test(src), `${label}(${f})绕过共用件直调了 ${fn}`);
    }
  }
});

test('**重查整局必须减掉回滚**(否则批量延迟窗口内会超额计提)', () => {
  // 2026-09-06(D-34):这两条口径已搬进 `providerTxnNet`(全站净额口径的唯一定义),
  // 因为同一份判定有六个消费方,各写一遍正是收回派彩(WINBACK)被漏掉六次的成因。
  // 所以这里改成两段:**口径真的对**(跑纯层)+ **promoSubscribers 真的接了它**(纪律 ②⁗)。
  const rolledBack = bucketsOf([
    { type: 'BET', amountCents: 100n },
    { type: 'REFUND', amountCents: 40n },
  ]);
  assert.equal(rolledBack.stakeCents, 60n, '重查只加下注、不减回滚 —— 部分回滚时净亏被高估');
  const fully = bucketsOf([
    { type: 'BET', amountCents: 100n },
    { type: 'REFUND', amountCents: 140n },
  ]);
  assert.equal(stakeForCommissionCents(fully), 0n, '全额回滚后净投注该夹到 0,负值会让净亏反号');

  // 2026-09-17 旧逐局返佣订阅者(整局重查)删除;推广佣金改按天结算,投注额在共用汇总内核里减退款、夹 0。
  const src = readFileSync('src/lib/referralDaily.ts', 'utf8')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(src, /turnoverCents: netTurnoverCents\(b\.turnover, b\.refunded\)/, '推广日结没接上净额口径,口径写对了也没人用');
});
