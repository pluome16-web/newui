import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';
import { isPushVoid, amountsLookLikePush, deductAfterRefund, PUSH_VOID_CATEGORY } from '../src/lib/pushVoidSpec';
import { EH_TYPE_CATEGORY } from '../src/integrations/elitehubz/spec';

// 三方真人局「派彩正好等于下注」= 和局退本,这一局不算流水(PRD docs/prd/2026-10-11-live-push-void.md)。
// 判定喂数据跑(纪律 ②ˣ);源码只钉接线,每个落点各一条(纪律 ②⁷)—— 合成「至少有一处减了」的话,
// 删掉其中一处照样绿,而那一处的玩家会看到和局那一注照算。

const read = (f: string) => readFileSync(f, 'utf8');
/** 去掉注释:注释里写着被扫的名字时,全文匹配会恒真(纪律 ②′)。 */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');

// ── 判定 ────────────────────────────────────────────────────────────────────

test('真人类、派彩正好等于下注 → 认定;其余一律不认', () => {
  const live = PUSH_VOID_CATEGORY;
  assert.equal(isPushVoid({ betTotalCents: 10000n, winTotalCents: 10000n, gameCategory: live }), true, '押庄 100 开和退 100 没认出来');
  assert.equal(isPushVoid({ betTotalCents: 10000n, winTotalCents: 19500n, gameCategory: live }), false, '押庄赢了被当成退本');
  assert.equal(isPushVoid({ betTotalCents: 10000n, winTotalCents: 0n, gameCategory: live }), false, '输了被当成退本');
  // EliteHubz 给的样例 PRGM_bca:庄 1 + 和 1 开和,派彩 10 ≠ 下注 2 —— PRD §10 接受「认不出,照算」
  assert.equal(isPushVoid({ betTotalCents: 200n, winTotalCents: 1000n, gameCategory: live }), false);
  assert.equal(isPushVoid({ betTotalCents: 0n, winTotalCents: 0n, gameCategory: live }), false, '下注 0 的局被认定了');
  // 电子游戏赢 1 倍是真赢 —— 9-10 定「不许猜」就是为了它
  assert.equal(isPushVoid({ betTotalCents: 10000n, winTotalCents: 10000n, gameCategory: 'egame' }), false, '电子游戏赢 1 倍被当成了退本');
  assert.equal(isPushVoid({ betTotalCents: 10000n, winTotalCents: 10000n, gameCategory: 'boardcard' }), false, '棋牌类被当成了真人');
  assert.equal(isPushVoid({ betTotalCents: 10000n, winTotalCents: 10000n, gameCategory: null }), false, '类别读不到时被认定了');
  assert.equal(isPushVoid({ betTotalCents: 10000n, winTotalCents: 10000n, gameCategory: undefined }), false);
});

test('先挡金额的那一半与完整判定逐字同源(省一次查类别,不许两份口径)', () => {
  for (const [b, w] of [[10000n, 10000n], [10000n, 9999n], [0n, 0n], [1n, 1n], [200n, 1000n]] as const) {
    assert.equal(amountsLookLikePush(b, w), isPushVoid({ betTotalCents: b, winTotalCents: w, gameCategory: PUSH_VOID_CATEGORY }), `${b}/${w} 两处判得不一样`);
  }
});

test('生效类别 = EliteHubz 真人场(Type 2)映射出来的那个值', () => {
  assert.equal(EH_TYPE_CATEGORY[2], PUSH_VOID_CATEGORY, '真人场映射的类别改了,而认定还认旧值 —— 整条规则静默失效');
});

test('认定后又被取消:还要额外扣的金额减去退回的本金,不低于 0(合计只扣一次)', () => {
  assert.equal(deductAfterRefund(10000n, 10000n), 0n, '整局取消后日结还要再扣 —— 一注扣两次');
  assert.equal(deductAfterRefund(10000n, 4000n), 6000n);
  assert.equal(deductAfterRefund(3000n, 4000n), 0n, '扣成负数了');
  assert.equal(deductAfterRefund(10000n, -5n), 10000n, '负的退回额把要扣的变多了');
});

// ── 接线:认定发生在哪 ───────────────────────────────────────────────────────

test('落点 ①:认定只由订阅者 push-void 调(收整局结算事件、批量投递),全仓没有第二个调用点', () => {
  const sub = code(read('src/lib/promoSubscribers.ts'));
  const reg = regionFrom(sub, "name: 'push-void',", '\n  });', 'push-void 订阅者');
  assert.match(reg, /events: \['round\.settled'\],/, '认定没挂在整局结算事件上 —— 三条结算路径都不会认定');
  assert.match(reg, /mode: 'batch',/, '认定改成了 immediate —— 会在钱包回调返回前同步跑,把那几秒加回游戏商的回调上');
  assert.match(reg, /await applyPushVoid\(\{/, '订阅者没调认定');
  assert.match(reg, /roundKey: str\(p\.roundRef\), txRef: str\(p\.txRef\),/, '认定用的局号键 / 交易号不是事件里的那两个');
  assert.match(reg, /betTotalCents: num\(p\.betTotalCents, 'betTotalCents', 'push-void'\),\s*winTotalCents: num\(p\.winTotalCents, 'winTotalCents', 'push-void'\),/,
    '金额缺字段时被当成 0 —— 静默不认定');
  // 2026-10-12 实撞:第一版在整局结算出口里、与派彩同一事务调认定,远端库慢时派彩事务超时回滚,玩家那一局没付钱。
  // 所以除了订阅者,任何地方(尤其结算出口与钱包)都不许再调它。
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200 && files.includes('src/lib/providerRoundSettled.ts'), '扫描面塌了');
  const callers = files.filter((f) => f !== 'src/lib/pushVoid.ts' && /\bapplyPushVoid\(/.test(code(read(f))));
  assert.deepEqual(callers, ['src/lib/promoSubscribers.ts'], `认定被挪回了别处(派彩事务里调它会拖超时、付不出钱):${callers.join(', ')}`);
});

test('落点 ①′:事件与认定按同一个口径算这一局的投注 / 派彩(共用 providerRoundTotals)', () => {
  const emit = regionFrom(code(read('src/lib/providerRoundSettled.ts')), 'export async function emitProviderRoundSettled', '\n}', '整局结算出口');
  assert.match(emit, /const totals = await providerRoundTotals\(tx, \{ provider, tenantId, userId, gameCode, rawRoundRef \}\);/, '整局结算出口没走共用合计');
  assert.match(emit, /betTotalCents: totals\.betTotalCents\.toString\(\),\s*winTotalCents: totals\.winTotalCents\.toString\(\),/, '事件里的两个数不是共用合计算的');
  const inTx = regionFrom(code(read('src/lib/pushVoid.ts')), 'async function applyInTx(', null, 'applyInTx');
  assert.match(inTx, /const now = await providerRoundTotals\(tx, \{/, '认定没按共用合计重算这一局');
});

test('落点 ②:认定先锁局、再按当下的行重算,写进记录才冲;类别只读游戏目录;不碰资金流水', () => {
  const src = code(read('src/lib/pushVoid.ts'));
  const outer = regionFrom(src, 'export async function applyPushVoid(', 'async function applyInTx(', 'applyPushVoid');
  assert.match(outer, /prisma\.providerGame\.findUnique\(\{ where: \{ code: i\.gameCode \}, select: \{ category: true \} \}\)/, '类别不是读游戏目录的');
  assert.match(outer, /if \(game\?\.category !== PUSH_VOID_CATEGORY\) return;/, '不是真人类也开了事务');
  assert.match(outer, /\{ timeout: PUSH_VOID_TX_TIMEOUT_MS, maxWait: 5_000 \}/, '认定事务没给超时 —— 默认 5 秒在慢库上跑不完冲正');
  assert.match(src, /const PUSH_VOID_TX_TIMEOUT_MS = 15_000;/);
  const body = regionFrom(src, 'async function applyInTx(', null, 'applyInTx');
  const lock = body.indexOf('FOR UPDATE');
  const totals = body.indexOf('providerRoundTotals(tx,');
  const create = body.indexOf('providerRoundPushVoid.createMany(');
  const reverse = body.indexOf('reverseRoundEffects(tx,');
  assert.ok(lock > 0 && totals > lock, '没先锁这一局就重算 —— 与取消同时跑时两边都会冲,VIP 经验减两遍');
  assert.ok(create > totals && reverse > create, '冲正跑在写认定记录之前 —— 重复事件会冲两遍');
  assert.match(body, /"roundRef" = \$\{rawRoundRef\}\s*ORDER BY id\s*FOR UPDATE/, '局锁没按 id 排序 —— 与钱包 ehLockRound 不同序会死锁');
  assert.match(body, /if \(!isPushVoid\(\{ betTotalCents: now\.betTotalCents, winTotalCents: now\.winTotalCents, gameCategory: category \}\)\) return null;/,
    '认定没按锁内重算的数判 —— 派彩之后才被取消的局会再冲一次');
  assert.doesNotMatch(body, /i\.(betTotalCents|winTotalCents)/, '锁内用了事件快照的金额 —— 中间被取消 / 重新结算时会判错');
  assert.match(body, /skipDuplicates: true/, '认定记录没去重 —— 重复事件会撞唯一键或冲两遍');
  assert.match(body, /if \(created\.count === 0\) return null;/, '写不进去(已认定过)时仍然往下冲');
  assert.doesNotMatch(src, /categoryOverride|tenantCategory|TenantGame/, '读了租户改过的分类 —— 挪进「真人」的老虎机会被误扣');
  assert.doesNotMatch(src, /providerTransaction\.(create|createMany|update)/, '写了资金流水 —— 和局退本只决定算不算流水,不许写 REFUND 行');
});

// ── 接线:日结那几样各自减(逐处各一条)───────────────────────────────────────

test('落点 ③:日结内核按认定记录减(与减撤单同一处、同一个归日)', () => {
  const src = code(read('src/lib/rebateAccrual.ts'));
  const k = regionFrom(src, 'export async function aggregateDailyTurnover', 'export async function', '日结内核');
  assert.match(k, /for \(const v of await pushVoidDeductByBetDay\(tenantId, start, end, opts\.userIds \?\? opts\.userId\)\) \{\s*const d = await daily\(v\.gameCode, 'provider'\);\s*if \(d\) subRefund\(v\.userId, d, eff\(v\.gameCode, v\.deductCents, d\.gk\)\);/,
    '日结内核没减和局退本 —— 日结返水、推广日结、玩家有效投注都会照算全额');
});

test('落点 ④:VIP 周期礼金门槛按认定记录减', () => {
  const src = code(read('src/lib/vipRewards.ts'));
  assert.match(src, /for \(const v of await pushVoidDeductByBetDay\(tenantId, start, end\)\) \{\s*bump\(refunds, v\.userId, await xpOf\(v\.gameCode, v\.deductCents, 'provider'\)\);/,
    'VIP 周期礼金门槛没减和局退本');
});

test('落点 ⑤:账户总览「我的数据」按认定记录减(它不经日结内核)', () => {
  const src = code(read('src/lib/playerStats.ts'));
  const fn = regionFrom(src, 'async function loadSeries(', 'const betByBucket', 'loadSeries');
  assert.match(fn, /const pushVoidRows = await pushVoidRowsForUser\(tenant\.id, userId, plan\.seriesStart, plan\.seriesEnd\);/, '「我的数据」没取认定记录');
  assert.match(fn, /for \(const r of pushVoidRows\) \{\s*const e = effective\(r\.gameCode, 'provider', r\.deductCents\);\s*const pair = turnoverPair\(bucketOfInstant\(r\.betAt\), e\.venueKey\); if \(pair\) pair\.refund \+= e\.cents;/,
    '「我的数据」取了认定记录但没减');
});

test('落点 ⑥:活动出款流水按认定的原始下注额减(它本来就不减退款)', () => {
  const src = code(read('src/lib/promoWithdrawalHolds.ts'));
  const fn = regionFrom(src, 'export async function turnoverSinceCents(', '\n}', 'turnoverSinceCents');
  assert.match(fn, /pushVoidBetSinceCents\(tenantId, userId, since\),/, '活动出款流水没取认定记录');
  assert.match(fn, /- pushVoid;/, '活动出款流水取了认定记录但没减');
  const read2 = code(read('src/lib/pushVoidRead.ts'));
  const since = regionFrom(read2, 'export async function pushVoidBetSinceCents(', '\n}', 'pushVoidBetSinceCents');
  assert.match(since, /_sum: \{ betCents: true \}/, '活动出款流水扣的不是原始下注额 —— 认定后又取消的那一注会一次都没扣');
});

test('落点 ⑦:实时返水订阅者计提前查认定记录(计提是异步的,可能晚于认定)', () => {
  const src = code(read('src/lib/promoSubscribers.ts'));
  const br = regionFrom(src, "if (ev.type === 'bet.placed') {", 'await accrueRealtimeRebate({', '实时返水订阅者 bet.placed 分支');
  assert.match(br, /if \(await findPushVoid\(tenant\.id, p\.provider, ev\.userId, roundKey\)\) return;/, '晚到的实时计提会在冲正之后再把返水计进去');
});

test('落点 ⑧:取消路径遇到已认定的局不再冲,并把日结还要扣的金额减掉', () => {
  const src = code(read('src/integrations/elitehubz/wallet.ts'));
  const fn = regionFrom(src, 'async function ehReverseForPlan(', 'function ehRefundValue(', 'ehReverseForPlan');
  assert.match(fn, /tx\.providerRoundPushVoid\.findUnique\(/, '取消路径没查认定记录');
  assert.match(fn, /deductCents: deductAfterRefund\(pushVoid\.deductCents, betCents\)/, '取消后日结那边会扣两次');
  for (const eff of ['wagering', 'vipXp', 'rebate']) {
    assert.match(fn, new RegExp(`${eff}: pushVoid\\s*\\?\\s*\\{ skip: pushVoided \\}`), `取消路径对已认定的局又冲了一次 ${eff}`);
  }
});

test('读侧:日结那几处只取「还要额外扣」大于 0 的', () => {
  const src = code(read('src/lib/pushVoidRead.ts'));
  for (const fn of ['pushVoidDeductByBetDay', 'pushVoidRowsForUser']) {
    const body = regionFrom(src, `export async function ${fn}(`, '\n}', fn);
    assert.match(body, /tenantId,/, `${fn} 没带租户条件`);
    assert.match(body, /deductCents: \{ gt: 0n \}/, `${fn} 没排除已被取消扣过的那部分`);
  }
});
