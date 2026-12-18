import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';
import {
  PROVIDER_TXN_TYPES, NET_TXN_TYPES, bucketsOf, bucketSignOf,
  playerNetCents, playerNetLossCents, stakeForCommissionCents, sqlSignedAmount,
} from '../src/lib/providerTxnNet';
import { groupProviderRounds, type ProviderTxnLike } from '../src/lib/providerRoundsSpec';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/**
 * 负向断言**只许看代码行**。
 *
 * 守卫扫的是「不许再出现某个旧写法」,而解释「改前写的是什么」的注释里原样引用了那句旧写法 ——
 * 于是断言恒红,**留痕本身触发了守卫**(纪律 ②ʸ,本项目一天栽过六次)。
 * 不能靠删留痕解决:删干净的话下一个人只看到新写法,不知道旧的错在哪。
 */
const codeOnly = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// ── 场景:下注 100 → 派彩 150 → 收回 150 ────────────────────────────────────
// 玩家其实**没拿到**那 150,所以他净亏 100。改之前全站算的是 100 − 150 = −50
// (「净赢 50」),方向一律是少发给玩家 / 少发给推广人。
const SEQ = [
  { type: 'BET', amountCents: 100n },
  { type: 'WIN', amountCents: 150n },
  { type: 'WINBACK', amountCents: 150n },
];

// ── 场景:下注 300 → 派彩 100 → 对方直接扣走 50(`ADJUST`)────────────────────
// **六个消费方共用这一份序列**(2026-09-06 T21)。玩家实际净亏 250,不是 200 ——
// 那 50 是对方从他账上直接拿走的,与「派彩少给了 50」在玩家身上是同一件事。
// 改之前 `ADJUST` 是 `bucket:'none' / sign:0n`,六处全都当它不存在 → 净亏算成 200
// → 亏损返现按 200 发(**少发**)、战绩显示得比实际多。
const SEQ_ADJ = [
  { type: 'BET', amountCents: 300n },
  { type: 'WIN', amountCents: 100n },
  { type: 'ADJUST', amountCents: 50n },
];
/** 上面那份序列的四个基准数(改前:stake 300 / payout 100 / 净亏 200 / 净得 −200)。 */
const ADJ_STAKE = 300n;
const ADJ_PAYOUT = 50n; // 100 − 50
const ADJ_NET_LOSS = 250n; // 300 − 50
const ADJ_NET = -250n;

/**
 * 把 `sqlSignedAmount` 吐出来的 `CASE` 片段**按 Postgres 的读法真跑一遍**。
 *
 * ⚠️ 为什么不是「断言字符串里有 ADJUST 那条 WHEN」:那种断言与被验对象**同源** ——
 * 片段照登记表生成,断言再照登记表比对,错误会对称抵消(纪律「守卫与被验对象同源」,
 * 本项目 2026-08-27 在首页复刻上栽过一次,藏了十天)。
 * 这个求值器**不读登记表**,只认 SQL 文本本身,所以它算出来的就是「数据库会得到什么数」。
 */
function evalSqlFragment(fragment: string, alias: string, rows: readonly { type: string; amountCents: bigint }[]): bigint {
  // 先钉形状:不是 `(CASE … ELSE 0 END)` 的话,下面解析出的臂再多也不代表它在算什么
  assert.match(fragment, /^\(CASE WHEN .* ELSE 0 END\)$/, `SQL 片段形状不是 CASE…ELSE 0 END:${fragment}`);
  const arms = [...fragment.matchAll(
    new RegExp(`WHEN ${alias}\\."type" = '([A-Z_]+)' THEN (-?)${alias}\\."amount"`, 'g'),
  )].map((m) => ({ type: m[1], neg: m[2] === '-' }));
  assert.ok(arms.length >= 2, `没解析到 ${alias} 的 WHEN 臂(只有 ${arms.length} 条),求值器已失去目标`);
  let total = 0n;
  for (const r of rows) {
    const arm = arms.find((a) => a.type === r.type);
    if (!arm) continue; // 落到 ELSE 0
    total += arm.neg ? -r.amountCents : r.amountCents;
  }
  return total;
}

test('净额口径:收回派彩之后,玩家净亏 = 下注额(不是负的)', () => {
  const b = bucketsOf(SEQ);
  assert.equal(b.stakeCents, 100n, '押注侧 = Σ BET − Σ REFUND');
  assert.equal(b.payoutCents, 0n, '派彩侧 = Σ WIN − Σ WINBACK,收回之后玩家一分没拿到');
  assert.equal(playerNetLossCents(b), 100n, '净亏 100');
  assert.equal(playerNetCents(b), -100n, '净得 −100');
  // 改之前的口径,留在这里当反例:少了 WINBACK 就是它
  const before = 100n - 150n;
  assert.notEqual(playerNetLossCents(b), before, '不能再算成 −50');
});

test('净额口径:REFUND 从押注侧减、WINBACK 从派彩侧减 —— 两者不许混用', () => {
  // 退还本金:这一注不算数了 → 押注侧归零,净亏 0
  const refunded = bucketsOf([
    { type: 'BET', amountCents: 100n },
    { type: 'REFUND', amountCents: 100n },
  ]);
  assert.equal(refunded.stakeCents, 0n);
  assert.equal(playerNetLossCents(refunded), 0n);
  // 若把 WINBACK 错并进押注侧,下注额会被减没 —— 钉住它不在 stake 桶里
  assert.equal(bucketSignOf('WINBACK').bucket, 'payout');
  assert.equal(bucketSignOf('REFUND').bucket, 'stake');
});

test('净额口径:ADJUST 进**派彩侧**、符号为负 —— 对方扣款让玩家净亏变大', () => {
  assert.equal(bucketSignOf('ADJUST').bucket, 'payout', 'ADJUST 是「对方直接扣钱」,与派彩同侧');
  assert.equal(bucketSignOf('ADJUST').sign, -1n, '扣款要从派彩侧**减掉**,不是加上、也不是不算');
  const b = bucketsOf(SEQ_ADJ);
  assert.equal(b.payoutCents, ADJ_PAYOUT, '派彩侧 = 100 − 50');
  assert.equal(playerNetLossCents(b), ADJ_NET_LOSS, '净亏 250(改前算成 200 —— 亏损返现按 200 发,少发)');
  assert.equal(playerNetCents(b), ADJ_NET, '净得 −250');
  assert.ok(NET_TXN_TYPES.includes('ADJUST'), 'ADJUST 必须进净额查询的 type 白名单,否则那几行根本取不出来');
});

test('净额口径:ADJUST 不碰 stake 桶 —— 它不是一笔注', () => {
  // 进 stake 的话打码 / 返水 / VIP 经验 / 营业额会把对方的扣款当成投注额(方向相反的错)
  const b = bucketsOf(SEQ_ADJ);
  assert.equal(b.stakeCents, ADJ_STAKE, '押注侧只有那笔 BET 300,ADJUST 一分都不许进来');
  assert.equal(bucketsOf(SEQ).stakeCents, bucketsOf([...SEQ, { type: 'ADJUST', amountCents: 999n }]).stakeCents,
    '再大的 ADJUST 也不改变押注侧');
  assert.equal(stakeForCommissionCents(b), ADJ_STAKE, '喂返佣的下注额同样不含扣款');
  // 没登记的值不计入(生产期不抛;「没登记」由下面那条守卫在测试期红)
  assert.deepEqual(bucketsOf([{ type: 'NOPE', amountCents: 5n }]), { stakeCents: 0n, payoutCents: 0n });
});

test('净额口径:喂返佣的下注额夹到 0(全额回滚后不许出负数)', () => {
  const over = bucketsOf([
    { type: 'BET', amountCents: 100n },
    { type: 'REFUND', amountCents: 140n },
  ]);
  assert.equal(over.stakeCents, -40n);
  assert.equal(stakeForCommissionCents(over), 0n, '负的下注额会让净亏反号,必须夹到 0');
});

// ── 值集合的单一来源 ────────────────────────────────────────────────────────

test('值集合单一来源:写侧落库的每个字面值都已在 PROVIDER_TXN_TYPES 登记', () => {
  const registered = new Set<string>(PROVIDER_TXN_TYPES.map((k) => k.type));
  assert.equal(registered.size, 6, '登记表现有 6 个值;加值时这条数字要一起改,别悄悄多一个');

  // ⚠️ **扫描面 2026-09-06(T07)补过一次**:原来只扫 `EH_LEG_ROW_TYPE`(退款族的腿→行类型表),
  // 而 T07 的无锚入账把 `CREDIT` 写在**那张表之外**(它不是退款族的腿)—— 于是一个新字面值
  // 从守卫底下整个走过去了,而守卫全绿。**「我扫了这张表」不等于「我扫了所有写侧」**。
  // 现在两处都扫:那张表 + 无锚入账那个常量。写侧再多一处,还是要回来加。
  const ehSrc = read('src/integrations/elitehubz/wallet.ts');
  const eh = regionFrom(ehSrc, 'const EH_LEG_ROW_TYPE', '};', 'providerTxnNet 值集合守卫 · elitehubz 退款族写侧');
  const unanchored = regionFrom(ehSrc, 'const EH_UNANCHORED_ROW_TYPE', ';', 'providerTxnNet 值集合守卫 · elitehubz 无锚入账写侧');
  const ehValues = [...`${eh}\n${unanchored}`.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
  assert.ok(ehValues.length >= 7, `没扫到 elitehubz 的写侧字面值(只有 ${ehValues.length} 个),守卫已失去目标`);
  assert.ok(ehValues.includes('CREDIT'), '无锚入账那个写侧没被扫到 —— 扫描面又塌回只有退款族那张表了');
  for (const v of ehValues) {
    assert.ok(registered.has(v), `elitehubz 写入 type='${v}',但它没在 providerTxnNet.PROVIDER_TXN_TYPES 登记 —— 六个净额消费方会静默漏掉它`);
  }
});

test('值集合单一来源:净额判定不许在 src/lib、src/app 里另写一份字面值分支', () => {
  const files = repoFiles(/^src\/(lib|app)\/.*\.tsx?$/);
  assert.ok(files.length >= 200, `扫描面塌了(只有 ${files.length} 个文件),不是代码没问题`);
  const offenders: string[] = [];
  for (const f of files) {
    if (f === 'src/lib/providerTxnNet.ts') continue; // 守卫要排除自己(纪律 ②ᶻ 配套)
    for (const [i, line] of read(f).split('\n').entries()) {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue; // 注释豁免
      if (/(===|!==)\s*'(WINBACK|ADJUST)'|'(WINBACK|ADJUST)'\s*(===|!==)/.test(line)) {
        offenders.push(`${f}:${i + 1}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `净额新字面值只许在 providerTxnNet 判定一处,这些地方又写了一遍:${offenders.join(', ')}`);
});

// ── 消费方:每一处各一条,不许合并(纪律 ②⁷) ────────────────────────────────
// 六个消费方里五个顶着 `import 'server-only'`,测试 import 会整个中止(纪律 ②ᶜ),
// 所以每条测试**两半都要有**:
//   ① **接线** —— 这一处到底调的是登记表的哪个原语(纪律 ②⁗:纯函数守卫不覆盖接线);
//   ② **行为** —— 拿这一处**自己调的那个原语**、喂 `SEQ_ADJ`,断言它真的把对方的扣款算进来了。
//
// ⚠️ 只有 ① 的话,这一节证明不了任何事:登记表加一行时六处「当场全都认得」是一句**说法**,
// 而接线断言只能证明「它调了那个函数」,证明不了「那个函数改了它就跟着变」。
// 判据:把登记表里 `ADJUST` 的 `sign` 改回 `0n`,**这六条必须全红**(2026-09-06 已逐条证伪)。

test('消费方① 亏损返现 cashback.netLossByUser 走净额口径', () => {
  const body = regionFrom(read('src/lib/cashback.ts'),
    'export async function netLossByUser', '\n}\n', '消费方① cashback');
  assert.match(body, /playerNetLossCents\(bucketsOf\(/, 'cashback 必须由 providerTxnNet 算净亏');
  assert.match(body, /type:\s*\{\s*in:\s*\[\.\.\.NET_TXN_TYPES\]\s*\}/, 'cashback 必须按净额白名单取数');
  assert.doesNotMatch(codeOnly(body), /type === 'BET' \? 1n : -1n/, 'cashback 不许再自写符号分支');
  // 行为:亏损返现按这个数发钱 —— 对方扣走的 50 必须让净亏从 200 变成 250(**返现随之变多**)
  assert.equal(playerNetLossCents(bucketsOf(SEQ_ADJ)), ADJ_NET_LOSS,
    '消费方① cashback:净亏必须是 250。算成 200 = 玩家的亏损返现少发了对方扣走的那一笔');
});

test('消费方② 推广佣金按天结算:投注额同样扣掉退款(净额),口径与返水日结同一个内核', () => {
  // 2026-09-17 旧逐局返佣订阅者删除(它的「整局重查」是这里原来钉的消费方②)。推广佣金改按下线每日有效投注结算,
  // 净额来自共用汇总内核 `aggregateDailyTurnover`(下注与退款分开攒、按原注那天归日、最后夹 0)。
  const daily = read('src/lib/referralDaily.ts');
  // 2026-09-17(PRD `switch-off-no-backfill`):窗口从一段改成开关开着的若干段,内核仍是同一个。
  assert.match(daily, /await aggregateDailyTurnover\(tenant, segments, resolve\)/, '推广日结没走共用的汇总内核');
  assert.match(daily, /turnoverCents: netTurnoverCents\(b\.turnover, b\.refunded\)/, '推广日结的有效投注没减退款');
  const core = regionFrom(read('src/lib/rebateAccrual.ts'),
    'export async function aggregateDailyTurnover', 'export async function aggregateDailyVenueBuckets', '消费方② 汇总内核');
  // 2026-10-04:内核多了按一批会员取(后台用户列表一页),扣退款时把同一组人传下去。
  assert.match(core, /refundsByOriginalBetDay\(tenantId, start, end, opts\.userIds \?\? opts\.userId\)/, '汇总内核没扣退款');
  // 行为:净额口径本身(与返水、玩家战绩共用)。
  const b2 = bucketsOf(SEQ_ADJ);
  assert.equal(b2.payoutCents, ADJ_PAYOUT, '消费方② 净额:派彩侧必须是 50(100 − 50)');
  assert.equal(stakeForCommissionCents(b2), ADJ_STAKE, '消费方② 净额:下注额仍是 300,扣款不进下注额');
});
test('消费方③ 玩家战绩 playerStats 的汇总与趋势都走统一净额口径', () => {
  // 2026-10-03:「累计」的净输赢搬进了共用核心 `memberMoneyTotals`(后台资金汇总、风险画像同一份),
  // 区段跟着搬过去;另钉一条接线 —— playerStats 真的调它,否则接线断了区段那条照样绿(纪律 ②⁗)。
  assert.match(read('src/lib/playerStats.ts'), /memberMoneyTotals\(tenant, userId, window\)/,
    'playerStats 的累计没有走 memberMoneyTotals');
  const body = regionFrom(read('src/lib/memberMoneyTotals.ts'),
    'const providerNet', 'const netCents', '消费方③ memberMoneyTotals');
  assert.match(body, /playerNetCents\(\s*bucketsOf\(/, '玩家战绩的累计(memberMoneyTotals)必须由 providerTxnNet 算净得');
  assert.doesNotMatch(codeOnly(body), /sumOf\('WIN'\)/, "playerStats 不许再自写 WIN + REFUND − BET");
  assert.match(read('src/lib/playerStats.ts'), /const providerBucketNet = playerNetCents\(bucketsOf\(/,
    'playerStats 的逐日/逐月趋势没有走 providerTxnNet');
  // 行为:玩家战绩上那个「净得」。不减掉扣款的话战绩显示得比实际多(−200 而不是 −250)
  assert.equal(playerNetCents(bucketsOf(SEQ_ADJ)), ADJ_NET,
    '消费方③ playerStats:净得必须是 −250,算成 −200 = 战绩把对方扣走的钱算成玩家还拿着');
});

test('消费方④ 补漏发的 round.settled(promoBackfill)改调统一出口,聚合口径与实时/补计同一处', () => {
  // 2026-09-15,T06:聚合不再各自拼一份 SQL——补漏、实时、补计三条路径统一走
  // `providerRoundSettled.emitProviderRoundSettled`,聚合逻辑只在那一处定义一次。
  const backfillBody = regionFrom(read('src/lib/promoBackfill.ts'),
    'async function sweepRoundSettled', '\n}\n', '消费方④ promoBackfill');
  assert.match(backfillBody, /emitProviderRoundSettled\(prisma, \{/, 'promoBackfill 必须改调统一出口,不许自己再聚合一遍');
  assert.doesNotMatch(codeOnly(backfillBody), /x\.type = 'WIN'\)/, 'promoBackfill 不许再手抄裸 Σ WIN');

  // 2026-10-12:聚合从出口函数体里挪进 `providerRoundTotals`(和局退本认定要在派彩之后按同一口径重算一次),
  // 守的事不变 —— 出口必须调它、它必须走 providerTxnNet。只看出口函数体的话,挪走之后这三条会红在正确的代码上。
  const outletFn = regionFrom(read('src/lib/providerRoundSettled.ts'),
    'export async function emitProviderRoundSettled', '\n}\n', '消费方④ 统一出口');
  assert.match(outletFn, /await providerRoundTotals\(tx, \{/, '统一出口必须经共用合计 providerRoundTotals 聚合');
  const outletBody = regionFrom(read('src/lib/providerRoundTotals.ts'),
    'export async function providerRoundTotals', '\n}\n', '消费方④ 共用合计');
  assert.match(outletBody, /bucketsOf\(/, '统一出口必须走 providerTxnNet.bucketsOf 折两个桶');
  assert.match(outletBody, /stakeForCommissionCents\(buckets\)/, 'betTotal 必须夹到 0,否则与实时侧不一致');
  assert.match(outletBody, /NET_TXN_TYPES/, '聚合必须限定在净额类型集合内,不能把全部类型都算进去');
  // 行为:统一出口内部用的是 providerTxnNet 的桶口径,直接用同一组序列跑一遍确认数值。
  const buckets = bucketsOf(SEQ_ADJ.map((s) => ({ type: s.type, amountCents: s.amountCents })));
  assert.equal(stakeForCommissionCents(buckets), ADJ_STAKE, '消费方④:betTotal 必须是 300(扣款不进押注侧)');
  assert.equal(buckets.payoutCents, ADJ_PAYOUT, '消费方④:winTotal 必须是 50 —— 补漏发与实时发算出不同的数,佣金就对不上');
});

test('消费方⑤ 平台 RTP 报表(platformReports)的 payout 已减掉收回派彩', () => {
  const body = regionFrom(read('src/lib/platformReports.ts'),
    '三方:handle = 押注侧净额', "GROUP BY 1`", '消费方⑤ platformReports');
  assert.match(body, /sqlSignedAmount\('t', 'stake'\)/, 'handle 必须用净额口径的 SQL 片段');
  assert.match(body, /sqlSignedAmount\('t', 'payout'\)/, 'payout 必须用净额口径的 SQL 片段');
  assert.doesNotMatch(codeOnly(body), /FILTER \(WHERE type = 'WIN'\)/, 'platformReports 不许再手抄裸 Σ WIN');
  // 行为:RTP = payout / handle。payout 不减掉扣款的话 RTP 算高,异常检测跟着偏
  assert.equal(evalSqlFragment(sqlSignedAmount('t', 'stake'), 't', SEQ_ADJ), ADJ_STAKE,
    '消费方⑤ platformReports:handle 必须是 300');
  assert.equal(evalSqlFragment(sqlSignedAmount('t', 'payout'), 't', SEQ_ADJ), ADJ_PAYOUT,
    '消费方⑤ platformReports:payout 必须是 50(100 − 50),算成 100 会让实测 RTP 偏高');
});

test('消费方⑥ 后台流水折局(providerRoundsSpec):收回派彩从派彩侧减掉', () => {
  const base = {
    provider: 'elitehubz', gameCode: 'eh:slot', roundRef: 'r1', txRef: 't', userId: 'u1',
    currency: 'USD', journalEntryId: null, createdAt: new Date('2026-09-06T00:00:00Z'),
  };
  const rows: ProviderTxnLike[] = [
    { ...base, txRef: 't1', type: 'BET', amount: 100n, journalEntryId: 'j1' },
    { ...base, txRef: 't2', type: 'WIN', amount: 150n },
    { ...base, txRef: 't3', type: 'WINBACK', amount: 150n },
  ];
  const [g] = groupProviderRounds(rows, 10);
  assert.equal(g.bet, 100n, '下注额不受收回派彩影响');
  assert.equal(g.payout, 0n, '派彩被收回,后台看到的派彩额应是 0(改前是 150)');
  assert.equal(g.payout - g.bet, -100n, '这一局玩家净亏 100');
  assert.equal(g.betJournalId, 'j1');
  // REFUND 仍然记「这一注被撤销了」并抵掉下注额
  const [r] = groupProviderRounds([
    { ...base, txRef: 'a1', type: 'BET', amount: 100n },
    { ...base, txRef: 'a2', type: 'REFUND', amount: 100n },
  ], 10);
  assert.equal(r.refunded, true, 'REFUND 仍要置 refunded');
  assert.equal(r.payout - r.bet, 0n, '整注退回后净额为 0');
  // 行为(T21):同一份 `SEQ_ADJ` 喂进折局 —— 后台看到的派彩额要减掉对方直接扣走的那笔
  const [a] = groupProviderRounds([
    { ...base, txRef: 'b1', type: 'BET', amount: ADJ_STAKE, journalEntryId: 'jb' },
    { ...base, txRef: 'b2', type: 'WIN', amount: 100n },
    { ...base, txRef: 'b3', type: 'ADJUST', amount: 50n },
  ], 10);
  assert.equal(a.bet, ADJ_STAKE, '消费方⑥ providerRoundsSpec:下注额不受对方扣款影响');
  assert.equal(a.payout, ADJ_PAYOUT, '消费方⑥ providerRoundsSpec:派彩额必须是 50(100 − 50),显示 100 = 后台看到的不是玩家实得');
  assert.equal(a.payout - a.bet, ADJ_NET, '消费方⑥ providerRoundsSpec:这一局玩家净亏 250');
  assert.equal(a.refunded, false, '消费方⑥ providerRoundsSpec:对方调账不是「这一注不算数了」,不许置 refunded');
});

// ── 反向断言:按「下注了多少」聚合的 8 处,行为必须与改前完全一致 ────────────
// 这一条是「改错了方向」的唯一防线:把收回派彩算进营业额,会让打码 / 返水 / VIP 凭空多算。
// 8 处**各一条**,合并成一条的话删掉其中一处照样绿(纪律 ②⁷)。

const TURNOVER_SITES: Array<{ label: string; file: string; start: string; end: string }> = [
  { label: '玩家 360 画像的三方投注分布', file: 'src/lib/profile360.ts', start: "by: ['provider', 'gameCode']", end: '}),' },
  { label: '最近游戏记录', file: 'src/lib/recentGames.ts', start: 'where: { ...scope,', end: '},' },
  { label: '返水计提的三方打码量', file: 'src/lib/rebateAccrual.ts', start: 'const pts = await prisma.providerTransaction.groupBy', end: '});' },
  { label: '风控:每分钟下注笔数', file: 'src/lib/risk.ts', start: 'prisma.providerTransaction.count(', end: '),' },
  { label: '风控:窗口内下注额', file: 'src/lib/risk.ts', start: 'prisma.providerTransaction.aggregate(', end: '),' },
  { label: '租户看板:三方活跃投注人数', file: 'src/lib/tenantDashboard.ts', start: "by: ['userId'], where: { tenantId, type:", end: '}),' },
  { label: '租户看板:分档投注额', file: 'src/lib/tenantDashboard.ts', start: "prisma.providerTransaction.groupBy({ by: ['userId'], where: { tenantId, userId: { in: ids }", end: '}),' },
  { label: 'VIP 经验的三方打码量', file: 'src/lib/vipRewards.ts', start: "const pt = await prisma.providerTransaction.groupBy", end: '});' },
];

for (const site of TURNOVER_SITES) {
  test(`反向断言:${site.label} 仍只按 BET 聚合(收回派彩不是一笔下注)`, () => {
    const body = regionFrom(read(site.file), site.start, site.end, `反向断言 · ${site.label}`);
    assert.match(body, /type: 'BET'/, `${site.label} 必须仍是 type: 'BET' 单值过滤`);
    assert.doesNotMatch(codeOnly(body), /WINBACK|ADJUST|NET_TXN_TYPES|bucketsOf/,
      `${site.label} 是**营业额口径**,把收回派彩算进来会让打码/返水/VIP 凭空多算 —— 本单明确不许动它`);
  });
}

// ── SQL 片段与内存口径同源 ──────────────────────────────────────────────────

test('SQL 片段由登记表生成,与内存口径同源', () => {
  assert.equal(sqlSignedAmount('t', 'stake'),
    `(CASE WHEN t."type" = 'BET' THEN t."amount" WHEN t."type" = 'REFUND' THEN -t."amount" ELSE 0 END)`);
  assert.equal(sqlSignedAmount('x', 'payout'),
    `(CASE WHEN x."type" = 'WIN' THEN x."amount" WHEN x."type" = 'WINBACK' THEN -x."amount"`
    + ` WHEN x."type" = 'ADJUST' THEN -x."amount" WHEN x."type" = 'CREDIT' THEN x."amount" ELSE 0 END)`);
  assert.throws(() => sqlSignedAmount('t; DROP TABLE x --', 'stake'), /非法表别名/);
});
