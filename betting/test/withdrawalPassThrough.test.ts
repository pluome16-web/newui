import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { passThroughWagered } from '../src/lib/risk';
import { regionFrom } from './sliceAt';

// 提现风控「充值后投注不足」(穿透检查)的已投注口径
// (PRD `docs/prd/2026-09-13-withdrawal-pass-through-refunds.md`,D-221,战役「六合彩修复」T24)。
//
// 三件事分开钉:
// ① 合成行为:被排除的注不进合计 · 三方下注减退款不低于 0 · 扣除明细恰好三个字段;
// ② 三个来源**逐处**接线(纪律 ②⁷):撤掉任一处的排除条件,红在点名那一源 —— 合成「至少有一处」的话,
//    撤掉其中一处照样绿,而那正是「某一种游戏又能下注再退回来绕过」的形态;
// ③ 提现接口的 fail-closed:评估抛错 → 转人工,且在自动放行之前。退款回查失败时本检查**抛出**,
//    放不放行全靠这一段接住 —— 它没人钉的话,「抛出」就等于「放行」。
// 行为端到端(三条绕过、归窗、隔离、失败信号)在 `scripts/e2e-risk-detection.ts` ⑪。

// ── ① 合成行为 ────────────────────────────────────────────────────────────

const ZERO = { selfSettledCents: 0n, selfVoidedCents: 0n, providerBetCents: 0n, providerRefundCents: 0n, lotteryValidCents: 0n, lotteryExcludedCents: 0n };

test('合成:自研已结算 + 三方净额 + 六合彩有效注;被排除的部分只进明细', () => {
  const r = passThroughWagered({ selfSettledCents: 100n, selfVoidedCents: 7n, providerBetCents: 50n, providerRefundCents: 20n, lotteryValidCents: 30n, lotteryExcludedCents: 9n });
  assert.equal(r.wageredCents, 160n);
  assert.deepEqual(r.deductions, { selfVoidedCents: '7', providerRefundedCents: '20', lotteryCanceledOrVoidedCents: '9' });
});

test('作废局与撤单作废的注**不许**加进已投注(只进明细)', () => {
  const r = passThroughWagered({ ...ZERO, selfVoidedCents: 10_000n, lotteryExcludedCents: 10_000n });
  assert.equal(r.wageredCents, 0n, '作废 / 撤单的金额被算进了已投注');
});

test('三方:退款多于窗口内下注时扣到 0 为止,不许扣成负数吃掉别的来源', () => {
  const r = passThroughWagered({ ...ZERO, selfSettledCents: 500n, providerBetCents: 100n, providerRefundCents: 250n, lotteryValidCents: 300n });
  assert.equal(r.wageredCents, 800n, '三方净额低于 0 时把自研 / 六合彩的投注扣掉了');
  assert.equal(r.deductions.providerRefundedCents, '100', '明细里的三方扣除应是实际扣掉的金额(不超过下注额)');
});

test('扣除明细恰好三个字段、字符串形式(与 depositedCents 同形)', () => {
  const r = passThroughWagered(ZERO);
  assert.deepEqual(Object.keys(r.deductions).sort(), ['lotteryCanceledOrVoidedCents', 'providerRefundedCents', 'selfVoidedCents']);
  for (const v of Object.values(r.deductions)) assert.equal(typeof v, 'string');
});

// ── ② 三个来源逐处接线 ────────────────────────────────────────────────────

/** 去掉注释行,守卫不认注释里提到的名字。 */
const codeOf = (path: string) => readFileSync(path, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const BLOCK = regionFrom(codeOf('src/lib/risk.ts'), 'if (rules.passThrough.enabled) {', 'export interface PassThroughDeductions', 'risk.ts 穿透检查');

/** `Promise.all([...])` 的逐项:按括号配平切顶层逗号,与左边解构出来的名字一一对应。 */
function promiseAllItems(block: string): Map<string, string> {
  const head = block.match(/const \[([^\]]+)\] = await Promise\.all\(\[/);
  assert.ok(head && head.index !== undefined, '穿透检查里找不到 `const [...] = await Promise.all([` —— 取数的形状变了,回来重读这份守卫');
  const names = head[1].split(',').map((s) => s.trim());
  const items: string[] = [];
  let depth = 0;
  let cur = '';
  for (let k = head.index + head[0].length; k < block.length; k++) {
    const ch = block[k];
    if (depth === 0 && ch === ']') break;
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (depth === 0 && ch === ',') { items.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) items.push(cur.trim());
  assert.equal(items.length, names.length, `Promise.all 有 ${items.length} 项、解构了 ${names.length} 个名字 —— 对不上,守卫无法按名字认源头`);
  return new Map(names.map((n, i) => [n, items[i]]));
}

const ITEMS = promiseAllItems(BLOCK);
const item = (name: string, source: string) => {
  const s = ITEMS.get(name);
  assert.ok(s, `${source}:Promise.all 里找不到「${name}」这一项 —— 取数被改名或拆走了`);
  return s;
};
const wageredCall = regionFrom(BLOCK, 'const { wageredCents, deductions } = passThroughWagered({', '});', 'passThroughWagered 调用');

test('**自研**:进已投注的那条局查询必须只算 SETTLED(作废局不算)', () => {
  const settled = item('selfSettled', '自研');
  assert.match(settled, /^prisma\.gameRound\.aggregate\(/, '自研:selfSettled 不再是局表聚合');
  assert.match(settled, /status: 'SETTLED'/, '自研:进已投注的局查询没有 `status: \'SETTLED\'` —— 作废局会被算成已投注');
  assert.match(wageredCall, /selfSettledCents: selfSettled\._sum\.betAmount\b/, '自研:喂进合计的不是只算 SETTLED 的那条查询');
  assert.match(item('selfVoided', '自研'), /status: \{ not: 'SETTLED' \}/, '自研:明细里的作废额取数不是 SETTLED 的补集');
});

test('**三方**:下注减去这些下注的退款(按原注时间、只查这个玩家),回查失败必须抛出', () => {
  assert.match(item('providerBet', '三方'), /type: 'BET'/, '三方:providerBet 不再只取 BET 行');
  const refunds = item('refunds', '三方');
  // 先判「有没有被吞」,再判参数 —— 反过来的话,挂了 .catch 的写法会先撞上参数断言,报错说的是别的原因。
  assert.doesNotMatch(refunds, /\.catch\(/, '三方:退款回查被 .catch 吞掉了 —— 查不了会被当成 0 退款放行');
  assert.equal(refunds, 'refundsByOriginalBetDay(args.tenant.id, windowStart, now, args.userId)',
    '三方:退款回查的调用变了。参数必须恰好是「本租户 · 窗口起点 windowStart · 到此刻 now · 只这个玩家」:'
    + '少了 userId 会拿全租户的退款来扣;起点不是 windowStart 会把窗外原注的退款也扣进来(归窗按原下注时间)');
  assert.doesNotMatch(BLOCK, /Promise\.all\(\[[\s\S]*?\]\)\.catch\(/, '三方:整个 Promise.all 被 .catch 吞掉了 —— 退款回查失败不会再抛出');
  assert.match(BLOCK, /const refundCents = refunds\.reduce\(/, '三方:退款金额不再由回查结果求和');
  assert.match(wageredCall, /providerRefundCents: refundCents\b/, '三方:退款没有喂进合计 —— 被退款的下注会被算成已投注');
  assert.match(wageredCall, /providerBetCents: providerBet\._sum\.amount\b/, '三方:喂进合计的下注额不是 BET 那条查询');
  assert.match(codeOf('src/lib/risk.ts'), /import \{ refundsByOriginalBetDay \} from '\.\/rebateAccrual'/, '三方:退款归属必须复用 rebateAccrual 的那一份,不许就地另写');
});

test('**六合彩**:进已投注的那条注单查询必须带有效注谓词(撤单 / 作废不算)', () => {
  const valid = item('lotteryValid', '六合彩');
  assert.match(valid, /^prisma\.lotteryBet\.aggregate\(/, '六合彩:lotteryValid 不再是注单聚合');
  assert.match(valid, /\.\.\.validLotteryBetWhere\(\)/, '六合彩:进已投注的注单查询没带 validLotteryBetWhere() —— 撤单与作废的注会被算成已投注');
  assert.match(wageredCall, /lotteryValidCents: lotteryValid\._sum\.amountCents\b/, '六合彩:喂进合计的不是有效注那条查询');
  assert.match(item('lotteryExcluded', '六合彩'), /status: \{ in: \[\.\.\.LOTTERY_BET_EXCLUDED\] \}/, '六合彩:明细里的撤单作废额不是由有效注全集表推出的补集');
});

// ── ②′ 同一个时间窗(2026-09-18 风控整改 T01,盘点 #19)────────────────────────
// 不变量:同一笔下注,要么同时进下注合计与退款扣除,要么都不进。退款回查按原注时间卡在
// [windowStart, now),下注侧原来只卡下界 —— 写库时钟比 now 快几秒时,刚下又被全额退款的注
// 算进了下注、退款却没扣。五个聚合**逐个**钉(纪律 ②⁷):少一个上界,那一源就又能绕过。
// 行为端到端在 `scripts/e2e-risk-detection.ts` ⑪「时钟错位」。
for (const [name, source] of [['selfSettled', '自研'], ['selfVoided', '自研(明细)'], ['providerBet', '三方'], ['lotteryValid', '六合彩'], ['lotteryExcluded', '六合彩(明细)']] as const) {
  test(`**时间窗** · ${source} ${name}:下注侧与退款回查共用 [windowStart, now)`, () => {
    assert.match(item(name, source), /createdAt: \{ gte: windowStart, lt: now \}/,
      `${source}:${name} 的时间窗不是 [windowStart, now) —— 与退款回查的上界不对称,时钟错位时被退款的注会被算成已投注`);
  });
}

test('判定与详情都读合成结果:比较用 wageredCents,打标详情展开 deductions', () => {
  assert.match(BLOCK, /if \(wageredCents < needCents\)/, '比较不再用合成出来的 wageredCents');
  assert.match(BLOCK, /detail: \{[^}]*\.\.\.deductions,/, '打标详情里没有扣除明细 —— 审核的人查不到被扣掉了多少');
});

// ── ③ 提现接口 fail-closed ───────────────────────────────────────────────

// 锚点随「本笔判定结果」改过(2026-09-18 风控整改 T06,PRD `2026-09-18-withdrawal-risk-verdict`):
// 放行不再读库里那格标记,而是读提现接口合成出来的判定结果 —— 所以「抛错 → 转人工」钉在
// 「抛错时报 errorOutcome」上,「转人工落在放行之前」钉在「合成与兜底标记都在放行之前、放行收的是 verdict」上。
test('**提现接口**:风控评估抛错 → 强制转人工,且发生在自动放行之前', () => {
  const route = codeOf('src/app/api/wallet/withdraw/route.ts');
  assert.match(route, /try \{\s*const r = await evaluateWithdrawalRisk\(\{[^}]*withdrawalId: txRow\.id \}\);[\s\S]*?\} catch \(e\) \{\s*outcomes\.push\(errorOutcome\('withdrawal_rules', e\)\);\s*\}/,
    '提现接口:evaluateWithdrawalRisk 抛错时不再报「判定出错」—— 穿透检查的退款回查失败会直接放行');
  const compose = route.indexOf('const verdict = composeWithdrawalVerdict(outcomes);');
  assert.ok(compose >= 0, '提现接口:找不到合成本笔判定结果那一句 —— 判定出错不再进放行的依据');
  const mark = route.search(/if \(needsFallbackMark\(verdict, writeFailureCount\)\) \{\s*await markWithdrawalForReview\(txRow\.id, tenant\.id, 'risk_eval_error'/);
  assert.ok(mark >= 0, '提现接口:判定出错不再把这笔提现标成 risk_eval_error 转人工');
  const auto = route.search(/maybeAutoApproveWithdrawal\(\{ tenant, transactionId: txRow\.id, verdict \}\)/);
  assert.ok(auto >= 0, '提现接口:找不到收判定结果的自动放行调用 —— 形状变了,回来重读这条守卫');
  assert.ok(compose < auto, '提现接口:本笔判定结果合成在自动放行之后 —— 放行时还没判完');
  assert.ok(mark < auto, '提现接口:转人工的标记落在自动放行之后 —— 标记来不及,已经放行了');
});

test('**提现接口**:多账号检测抛错 → 强制转人工(命中只落标记,出错不许放行)', () => {
  const route = codeOf('src/app/api/wallet/withdraw/route.ts');
  assert.match(route, /try \{\s*const r = await evaluateMultiAccount\(\{ tenant, userId: user\.id \}\);\s*outcomes\.push\(multiAccountOutcome\(r\.hit\)\);\s*\} catch \(e\) \{\s*outcomes\.push\(errorOutcome\('multi_account', e\)\);\s*\}/,
    '提现接口:多账号检测抛错时不再报「判定出错」—— 判不了也会被放行');
});
