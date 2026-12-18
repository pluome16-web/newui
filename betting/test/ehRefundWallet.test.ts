import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom, fnBody } from './sliceAt';
import { UNSUPPORTED_SINKS } from '../src/lib/providerUnsupportedSpec';

// EliteHubz 退款族接进钱包(T06,2026-09-06)的三条结构守卫。
//
// 判定本身在纯层 `src/lib/ehRefundSpec.ts`,已有 `test/ehRefundSpec.test.ts` 按对方文档
// 四个 Explainer 逐条复算。**这三条守的是「接线」那一半** —— 纯函数写对、接错地方,
// 故障形态一模一样(纪律 ②⁗)。行为验证在 `scripts/e2e-elitehubz.ts` 场景 ⑨–⑮。

const WALLET = 'src/integrations/elitehubz/wallet.ts';
const ROUTE = 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts';
const read = (f: string) => readFileSync(f, 'utf8');
/** 剥注释:全文 grep 的守卫必须先剥,否则「注释里解释了为什么这么做」会让断言恒真。 */
const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const REGION_START = '// 退款族 · 区段开始';
const REGION_END = '// 退款族 · 区段结束';

/** 退款族那一段的源码(已剥注释)。锚点丢了直接断言失败,不返回空串(纪律 ②ᵃ)。 */
function refundRegion(): { region: string; outside: string; whole: string } {
  const raw = read(WALLET);
  const region = strip(regionFrom(raw, REGION_START, REGION_END, '退款族区段'));
  const whole = strip(raw);
  // 区段之外那一半:守卫要能说出「越界的那一处在哪」,所以两半都取。
  const i = raw.indexOf(REGION_START);
  const j = raw.indexOf(REGION_END);
  const outside = strip(raw.slice(0, i) + raw.slice(j));
  assert.ok(region.length > 2000, `退款族区段只切出 ${region.length} 字 —— 锚点或形态变了,守卫会空转`);
  assert.ok(outside.includes('export async function ehDeduct'),
    '区段之外切不出下注函数 —— 两个锚点被切反了,下面的「越界」断言会恒真');
  return { region, outside, whole };
}

// ── ① allowNegative 只许出现在退款族区段里 ──────────────────────────────────
//
// 「取消整局」按对方 §2.12 是 `(+10 −50)`:退本金**并且**收回已派出的彩金,
// 玩家余额会被压成负数 —— 那是我方被欠的债,设计上允许(充值/派彩自然抵平)。
// 但 `allowNegative` 每多出现一处,就多一处将来被照抄到**非**退款路径上的先例:
// 抄到下注上,玩家就能无限透支下注,而账目从头到尾是平的、零报错。
test('① `allowNegative` 只出现在退款族区段里(下注/派彩/结算一次都不许有)', () => {
  const { region, outside, whole } = refundRegion();
  const inRegion = (region.match(/allowNegative/g) ?? []).length;
  const inWhole = (whole.match(/allowNegative/g) ?? []).length;
  assert.ok(inRegion >= 1,
    '退款族区段里一处 `allowNegative` 都没有 —— 收回派彩会撞上账本防穿透,玩家白拿已派出的彩金');
  assert.equal(inWhole, inRegion,
    `钱包里有 ${inWhole - inRegion} 处 \`allowNegative\` 落在退款族之外 —— `
    + '账本防穿透是全站唯一一道"不许凭空扣成负数"的闸,只许退款族放开(PRD P-6)');
  assert.ok(!/allowNegative/.test(outside), '区段之外出现了 allowNegative(与上一条互为另一个原理的复核)');
});

test('① 逐个下注/派彩动词各钉一条:各自函数体里不许有 allowNegative(合并成一条的话,漏一个照样绿)', () => {
  const src = strip(read(WALLET));
  for (const fn of ['ehDeduct', 'ehWin', 'ehComplete']) {
    const body = fnBody(src, fn, `EliteHubz 钱包的 ${fn}`);
    assert.ok(!body.includes('allowNegative'),
      `${fn} 里出现了 allowNegative —— 这条路径一旦放开防穿透,玩家可以把余额扣成任意负数`);
  }
});

// ── ② 金额怎么算只有一份:钱包只调判定层,不自己再算一遍 ────────────────────
//
// 退款族有七个入口(五个 `/refund` 子类型 + Win Type 3 + `/reopenround`),
// 每一个都能把玩家余额压成负。「退多少」散在钱包的七个分支里 = 同一条
// 「合计不超未退回部分」的判据写七遍,而漏掉的那一遍不会报错,只会多退钱。
test('② 三个判定入口各被调用且只调一次,全在退款族区段内', () => {
  const { region, whole } = refundRegion();
  // 逐个入口一条,不合并 —— 合并成「至少调了一个」的话,把其中一个换成手算照样绿。
  for (const fn of ['planEhRefund(', 'planEhResettle(', 'planEhReopenRound(']) {
    const inRegion = (region.match(new RegExp(fn.replace('(', '\\('), 'g')) ?? []).length;
    const inWhole = (whole.match(new RegExp(fn.replace('(', '\\('), 'g')) ?? []).length;
    assert.equal(inRegion, 1, `\`${fn}\` 在退款族区段里出现了 ${inRegion} 次,应恰好一次`);
    assert.equal(inWhole, inRegion, `\`${fn}\` 在区段之外还被调了 —— 判定的调用点要集中在退款族里`);
  }
});

test('② 记账金额直接取判定层的净变动,钱包里不许出现第二套金额算法', () => {
  const { region } = refundRegion();
  // 正向:两条腿的金额都来自 `plan.deltaCents`(经 `const delta`),不是别处算出来的表达式。
  assert.match(region, /const delta = plan\.deltaCents;/,
    '记账金额不是直接取判定层的净变动 —— 一旦在钱包里再算一遍,两份算法迟早漂开');
  assert.match(region, /\{ account: houseAcc, amount: -delta \}/, '庄家腿的金额不是 -delta');
  assert.match(region, /\{ account: userAcc, amount: delta \}/, '玩家腿的金额不是 delta');
  // 反向:钱包里不许再出现「算未退部分 / 算上限」的那套词 —— 那正是第二套算法的样子
  //(cryptogame 的 `const remaining = bet.amount - already` 就长这样,照搬过来当场红)。
  for (const banned of ['remaining', '- already', 'overBetLimit(', 'maxBetCents']) {
    assert.ok(!region.includes(banned),
      `退款族区段里出现了 \`${banned}\` —— 「退多少 / 还剩多少能退」的判据只许有一份,在 src/lib/ehRefundSpec.ts`);
  }
});

// ── ③ 拒收名单与它的对外说明同步 ────────────────────────────────────────────
//
// `UNSUPPORTED_SINKS.<家>.shape` 是「这一家的未实现动词长什么样」那句人话,服务状况页
// 与运维文档都照它理解现状。名单改了而说明没改,形态是**说明比现实说得多**:
// 运营看着「退款仍然拒」而实际已经在退钱了,出事时排查方向从第一步就是错的。
test('③ REJECTED_ACTIONS 与 UNSUPPORTED_SINKS.elitehubz.shape 说的是同一件事', () => {
  const route = strip(read(ROUTE));
  const m = /const REJECTED_ACTIONS = new Set<string>\(\[([^\]]*)\]\)/.exec(route);
  assert.ok(m, '路由里找不到 REJECTED_ACTIONS —— 守卫已失去目标');
  const verbs = [...m![1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]);
  // ⚠️ **勘误(2026-09-06,T10)**:这里原来断言 `verbs.length >= 1`,理由是「解析塌了下面全是空转」。
  // 那条前置断言在 T10 之后**恒红** —— `refreshtoken` 是名单里最后一个动词,摘掉之后集合就空了,
  // 而空是**正确状态**,不是解析塌了。两件事得分开判:
  //  · 「解析塌了」的形态是**声明本身找不到** —— 上面那条 `assert.ok(m)` 已经在判它;
  //  · 集合为空之后,下面那个 `for (const v of verbs)` 确实不再跑 —— 所以后面
  //    「已实现的动词不许在名单里」那一组(逐个列名、与 verbs 长度无关)才是此刻真正承重的断言。
  // `default` 分支有没有因为空集合变成死代码,由 `test/elitehubz.test.ts` 那两条钉(它扫的是分支本身)。
  assert.ok(Array.isArray(verbs), '拒收名单解析结果不是数组 —— 解析塌了');

  const shape = UNSUPPORTED_SINKS.elitehubz.shape;
  // 名单里的每个动词都要在说明里点名(逐个一条,不合并)。今天名单是空的,这个循环空跑 ——
  // 它守的是「往名单里加了一个动词却没改对外说明」那一天。
  for (const v of verbs) {
    assert.ok(shape.includes(v), `拒收名单里有 \`${v}\`,而 shape 说明没提它 —— 页面上那句话比现实少说了一样`);
  }
  // 已经实现的动词不许出现在名单里,也不许在说明里被写成"仍然拒"。
  // 逐个一条,不合并 —— 合并成「都不在」的话,漏掉其中一个照样绿(纪律 ②⁷)。
  //  · refund / reopenround:T06 落地,对方取消一局时玩家被扣的钱要退得回去(盘点 #1);
  //  · wallet / promowin:T07 落地,对方那两条**无锚入账**通道现在照常记账,
  //    超阈的处置是「入账 + 冻住提现 + 告警 + 人工放行」,**不是拒收**
  //    (拒收等于把对方已经发出的钱变没,两边账目永久对不上)。
  for (const done of ['refund', 'reopenround', 'wallet', 'promowin', 'refreshtoken']) {
    assert.ok(!verbs.includes(done), `\`${done}\` 又回到拒收名单 —— 那条真金路径会整条被拒收`);
  }
  // 说明必须把「仍然回 906 的那些 Type」说出来:它们编码在 Type 字段里而不是 action 里,
  // 只看名单的人会以为已经全收。
  assert.match(shape, /Release reserve/, 'shape 没说 Release reserve 仍拒 —— 它编码在 Type 里,只看 action 名单看不见');
  // ⚠️ **勘误(2026-09-06,T07)**:本条原来断言 `shape` 里必须出现「Adjust」,理由是
  // 「Adjust 正数仍拒」。那句话现在**不成立** —— Adjust 正数已改走无锚入账阈值闸。
  // 把一句会过期的现状钉进守卫,等于给它上了锁(纪律:守卫钉的是「模板里有没有这句话」,
  // 不是「这句话对不对」)。所以改成钉**反方向**:说明里不许再把它写成未实现。
  assert.ok(!/Adjust\s*正数/.test(shape),
    'shape 仍把「Adjust 正数」写成未实现动词 —— 它已经走阈值闸了,运营照这句话排查方向从第一步就错');
});
