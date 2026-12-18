import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RiskSeverity } from '@prisma/client';
import { regionFrom, fnBody } from './sliceAt';
import { stripComments } from './riskFlagWriteScan';
import {
  RISK_TYPE_LABELS, RISK_CASE_KIND, isBehaviorFlagType, type RiskFlagType,
} from '../src/lib/riskTypeLabels';
import {
  decideCaseWrite, caseNotifies, caseSeverityAfter, CASE_TOUCH_INTERVAL_MS,
  type OpenCaseRow,
} from '../src/lib/riskDedupeSpec';

// ═════════════════════════════════════════════════════════════════════════════
// 行为型风控标记 = 案件累加(2026-09-19 战役「风控与审计整改」批 2 · T22)
// PRD `docs/prd/2026-09-18-risk-case-model.md` §3.1 · §3.4
// ═════════════════════════════════════════════════════════════════════════════
//
// 改前:每次命中新开一行(带一个 5 分钟 ~ 24 小时不等的窗口去重)。一个每分钟下大注的
// **正常大户**几分钟被刷成高风险(每笔提现强制人工 / 营销被硬拦),运营每分钟收一封站内信。
//
// 改后:**行为型** 9 种 —— 同一(租户, 玩家, 类型)只有一个未结案件,反复命中只更新
// 「最近命中时间 / 严重度取高 / 详情覆盖写」,且 10 分钟内的不升级命中**一个字都不写**。
// **事件型** 10 种写入路径一字未动(它们各自对应一笔单 / 一个事件,本来就要逐条看)。
//
// 三层分开钉(少一层就会「判定写对了、接线断了」或者反过来):
// ① **判定**:纯函数喂真实形状跑(纪律 ②ˣ —— grep 证明不了判据此刻指的是什么);
// ② **接线**:`raiseFlag` 真的按种类分派;锁 / 重读 / 条件更新每一件各一条;
// ③ **落点**:9 个行为型调用点**逐个**各一条(纪律 ②⁷ —— 合成「至少有一处」的话,
//    漏掉其中一个照样绿,而那正是「某一类还在刷屏」的形态)。
// 行为端到端(写入次数、并发、跨租户、已结不复活)在 `scripts/e2e-risk-case.ts`。

const ROOT = join(__dirname, '..');
const RISK_SRC = 'src/lib/risk.ts';
/** 剥注释:注释里会原样写着被扫的写法,不剥的话断言会恒真(纪律 ②′)。 */
const RISK = stripComments(readFileSync(join(ROOT, RISK_SRC), 'utf8'));

// ── ① 种类登记表 ─────────────────────────────────────────────────────────────

/**
 * PRD §3.1 表里的行为型 9 种 + 批 5 T52 加的拆单(PRD `2026-09-20-withdrawal-address-controls` §3.3:
 * 「新类型 `split_withdrawal`,种类 = 行为型」)。这里**原样抄一份**是有意的:登记表改了要有人来对一次。
 */
const BEHAVIOR_TYPES: readonly RiskFlagType[] = [
  'large_bet', 'bet_velocity', 'large_deposit', 'deposit_velocity',
  'large_withdrawal', 'rapid_withdrawal', 'pass_through', 'split_withdrawal', 'multi_account', 'hedge_betting',
];

test('种类登记:每一种 RiskFlagType 都登记了种类(漏登记编译不过,这条再验一遍运行时)', () => {
  const labels = Object.keys(RISK_TYPE_LABELS).sort();
  const kinds = Object.keys(RISK_CASE_KIND).sort();
  assert.ok(labels.length >= 20, `登记表只有 ${labels.length} 项 —— 多半被误删了一大片,这条在空转`);
  assert.deepEqual(kinds, labels,
    '种类登记表与中文名登记表的键对不上 —— 有类型没登记种类(它会被当成事件型静默走老路径),或者登记了一个不存在的类型');
});

test('种类登记:行为型恰为 PRD 定的那几种(集合相等,多一个少一个都红)', () => {
  const actual = Object.entries(RISK_CASE_KIND).filter(([, k]) => k === 'behavior').map(([t]) => t).sort();
  assert.deepEqual(actual, [...BEHAVIOR_TYPES].sort(),
    '行为型的集合变了 —— 多一个 = 某种「一事一条」的告警被合并掉(运营再也看不到第二笔);'
    + '少一个 = 那一类又开始按次刷屏、刷分');
});

test('种类登记:其余全是事件型,且大额中奖在里面(它的按期锚不许被案件覆盖写冲突)', () => {
  const events = Object.entries(RISK_CASE_KIND).filter(([, k]) => k === 'event').map(([t]) => t);
  assert.equal(events.length, Object.keys(RISK_TYPE_LABELS).length - BEHAVIOR_TYPES.length);
  for (const t of ['big_win', 'chargeback', 'bonus_leak', 'negative_balance', 'unanchored_credit',
    'voided_round_credit', 'promo_review', 'risk_eval_error', 'manual_credit',
    'payout_transfer_contested', 'high_risk_user'] as RiskFlagType[]) {
    assert.equal(RISK_CASE_KIND[t], 'event', `${t} 被登记成了行为型 —— 它的写入路径会被静默改掉`);
  }
});

test('种类登记:isBehaviorFlagType 与登记表逐项一致(分派判据不许另算一遍)', () => {
  for (const t of Object.keys(RISK_TYPE_LABELS) as RiskFlagType[]) {
    assert.equal(isBehaviorFlagType(t), RISK_CASE_KIND[t] === 'behavior', `${t}:分派判据与登记表不一致`);
  }
});

// ── ② 纯判定:喂真实形状跑 ───────────────────────────────────────────────────

const NOW = new Date('2026-09-19T12:00:00.000Z');
const agoMs = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;

function openCase(p: { severity: RiskSeverity; lastHitAt?: Date | null; createdAt?: Date }): OpenCaseRow {
  return {
    id: 'case-1',
    severity: p.severity,
    lastHitAt: p.lastHitAt ?? null,
    createdAt: p.createdAt ?? agoMs(3 * 60 * MIN),
  };
}

test('判定:没有未结案件 → 新开(第一次命中必须落一条,否则运营永远不知道)', () => {
  for (const s of ['LOW', 'MEDIUM', 'HIGH'] as RiskSeverity[]) {
    assert.equal(decideCaseWrite(null, s, NOW), 'create', `${s}:没有未结案件却没新开`);
  }
});

test('判定:节流窗内的同级 / 更低级命中 → 什么都不写', () => {
  assert.equal(decideCaseWrite(openCase({ severity: 'MEDIUM', lastHitAt: agoMs(1 * MIN) }), 'MEDIUM', NOW), 'skip');
  assert.equal(decideCaseWrite(openCase({ severity: 'HIGH', lastHitAt: agoMs(9 * MIN) }), 'LOW', NOW), 'skip');
  assert.equal(decideCaseWrite(openCase({ severity: 'HIGH', lastHitAt: agoMs(0) }), 'HIGH', NOW), 'skip');
});

test('判定:**升级不受节流约束**(窗内也要写、也要通知)—— 吞掉升级等于预警失声', () => {
  assert.equal(decideCaseWrite(openCase({ severity: 'MEDIUM', lastHitAt: agoMs(1 * MIN) }), 'HIGH', NOW), 'escalate');
  assert.equal(decideCaseWrite(openCase({ severity: 'LOW', lastHitAt: agoMs(0) }), 'MEDIUM', NOW), 'escalate');
  assert.equal(decideCaseWrite(openCase({ severity: 'LOW', lastHitAt: agoMs(30 * MIN) }), 'HIGH', NOW), 'escalate');
});

test('判定:过了节流窗的不升级命中 → 更新(不通知)', () => {
  assert.equal(decideCaseWrite(openCase({ severity: 'MEDIUM', lastHitAt: agoMs(11 * MIN) }), 'MEDIUM', NOW), 'update');
  assert.equal(decideCaseWrite(openCase({ severity: 'HIGH', lastHitAt: agoMs(25 * 60 * MIN) }), 'LOW', NOW), 'update');
});

test('判定:`lastHitAt` 为空时回落 `createdAt` —— 新开的案件与存量行都靠这一句', () => {
  // 新开的案件 lastHitAt 为空:紧接着再命中一次必须被节流吞掉(否则第一注之后每注都写库)。
  assert.equal(decideCaseWrite(openCase({ severity: 'MEDIUM', lastHitAt: null, createdAt: agoMs(2 * MIN) }), 'MEDIUM', NOW), 'skip');
  // 批 2 之前落的存量行没有 lastHitAt:createdAt 早就过窗,再命中要更新而不是无限跳过。
  assert.equal(decideCaseWrite(openCase({ severity: 'MEDIUM', lastHitAt: null, createdAt: agoMs(40 * MIN) }), 'MEDIUM', NOW), 'update');
});

test('判定:`lastHitAt` 一旦有值就盖过 `createdAt`(案件开了三天、刚命中过 → 仍然不写)', () => {
  const row = openCase({ severity: 'MEDIUM', lastHitAt: agoMs(1 * MIN), createdAt: agoMs(3 * 24 * 60 * MIN) });
  assert.equal(decideCaseWrite(row, 'MEDIUM', NOW), 'skip', '拿 createdAt 判了节流 —— 老案件会每注写一次库');
});

test('判定:节流窗边界 —— 恰好 10 分钟算过窗,差 1 毫秒算窗内', () => {
  const at = (ms: number) => decideCaseWrite(openCase({ severity: 'MEDIUM', lastHitAt: agoMs(ms) }), 'MEDIUM', NOW);
  assert.equal(at(CASE_TOUCH_INTERVAL_MS), 'update');
  assert.equal(at(CASE_TOUCH_INTERVAL_MS - 1), 'skip');
});

test('判定:节流窗是 10 分钟(改了这个数就是改了写放大与「最近一次」的滞后上限)', () => {
  assert.equal(CASE_TOUCH_INTERVAL_MS, 10 * 60_000);
});

test('判定:只有「新开」与「升级」通知运营(重复命中与普通更新不发站内信)', () => {
  assert.equal(caseNotifies('create'), true);
  assert.equal(caseNotifies('escalate'), true);
  assert.equal(caseNotifies('update'), false, '普通更新也发通知 —— 运营每 10 分钟收一封,和改前刷屏没区别');
  assert.equal(caseNotifies('skip'), false);
});

test('判定:累加后的严重度取两者较高(降级不写回去)', () => {
  assert.equal(caseSeverityAfter('MEDIUM', 'HIGH'), 'HIGH');
  assert.equal(caseSeverityAfter('HIGH', 'LOW'), 'HIGH', '案件被一次低危命中降级了 —— 运营会以为风险变小了');
  assert.equal(caseSeverityAfter('LOW', 'LOW'), 'LOW');
});

// ── ③ 接线:raiseFlag 按种类分派,累加那一段的四件事各钉一条 ───────────────────

test('接线:raiseFlag 按种类登记分派 —— 行为型交给案件累加,事件型才往下走老路径', () => {
  const body = regionFrom(RISK, 'async function raiseFlag(', '\n}\n', 'raiseFlag 本体');
  assert.match(body, /if \(isBehaviorFlagType\(args\.type\)\) return raiseBehaviorCase\(args, client\);/,
    'raiseFlag 不再按种类登记分派 —— 要么行为型退回按次新开(刷屏刷分),要么事件型被误并成案件(一事一条的告警只剩一条)');
  // 分派必须排在窗口去重**之前**:排在后面的话行为型会先被老窗口吞掉一部分命中。
  const i = body.indexOf('isBehaviorFlagType');
  const j = body.indexOf('args.dedupeWindowMs');
  assert.ok(i >= 0 && j > i, '种类分派不在窗口去重之前 —— 行为型会先过一道不该有的窗口');
});

test('接线:事件型那条路径一字未动(窗口去重 + 每次新开一行)', () => {
  const body = regionFrom(RISK, 'async function raiseFlag(', '\n}\n', 'raiseFlag 本体');
  assert.match(body, /if \(dedupeSwallows\(existing\.map\(\(f\) => f\.severity\), args\.severity, args\.dedupeMode \?\? 'any'\)\) return false;/,
    '事件型的窗口去重被改了 —— 本单不许动事件型');
  assert.match(body, /status: 'OPEN', createdAt: \{ gte: since \}/, '事件型的去重不再只看窗口内未处理的标记');
});

const CASE_FN = () => regionFrom(RISK, 'async function raiseBehaviorCase(', '\n}\n', '案件累加本体');

test('接线①:先**不加锁**读一次,判成 skip 就直接返回 —— 热路径上不许开事务', () => {
  const fn = CASE_FN();
  const peek = regionFrom(fn, 'const peek = await client.riskFlag.findFirst(', 'const write =', '锁外那次读');
  assert.match(peek, /tenantId: args\.tenantId, userId: args\.userId, type: args\.type, status: 'OPEN'/,
    '锁外那次读没带(租户, 玩家, 类型, 未结)四件 —— 作用域要写在查询点上');
  assert.match(peek, /orderBy: \{ createdAt: 'desc' \}/, '没取「最新一条」未结案件 —— 存量有重复未结行时会累加到错的那条');
  assert.match(peek, /if \(decideCaseWrite\(peek, args\.severity, new Date\(\)\) === 'skip'\) return false;/,
    '节流的短路没了 —— 大户每一注都会开一次事务 + 取一次锁 + 写一次库(写放大)');
  assert.ok(peek.indexOf('$transaction') < 0 && peek.indexOf('advisory') < 0,
    '短路之前就开了事务 / 取了锁 —— 节流省下的正是这两样');
});

test('接线②:advisory 锁 64 位,键里带**租户 + 玩家 + 类型**', () => {
  const fn = CASE_FN();
  assert.match(fn, /pg_advisory_xact_lock\(hashtextextended\(\$\{`risk-case:\$\{args\.tenantId\}:\$\{args\.userId\}:\$\{args\.type\}`\}, 0\)\)/,
    '案件锁的键变了:少了租户 = 两家租户的同一个玩家 id 互相串行(隔离红线);少了类型 = 同一个人的两类命中互相排队;'
    + '用 32 位 hashtext = 无关玩家被莫名串行');
});

test('接线③:**加锁之后重新读一遍**再决定 —— 不重读的话并发会新开两条未结案件', () => {
  const fn = CASE_FN();
  const inTx = regionFrom(fn, 'pg_advisory_xact_lock', 'return client === prisma', '锁内那一段');
  assert.match(inTx, /const fresh = await tx\.riskFlag\.findFirst\(/, '锁内没有重新读');
  assert.match(inTx, /const action = decideCaseWrite\(fresh, args\.severity, new Date\(\)\);/,
    '锁内读了却没拿它重新判 —— 用的还是锁外那次快照,等于没重读');
  assert.match(inTx, /tenantId: args\.tenantId, userId: args\.userId, type: args\.type, status: 'OPEN'/,
    '锁内那次读没带租户作用域');
});

test('接线④:更新是**条件更新**(带 `status: OPEN`),改到 0 行落到新开一条', () => {
  const fn = CASE_FN();
  const inTx = regionFrom(fn, 'pg_advisory_xact_lock', 'return client === prisma', '锁内那一段');
  assert.match(inTx, /const touched = await tx\.riskFlag\.updateMany\(\{\s*where: \{ id: fresh\.id, tenantId: args\.tenantId, status: 'OPEN' \}/,
    '更新不再带 `status: OPEN`(或丢了租户条件)—— 运营刚结的案件会被这一次命中**复活**,而结案路由不取这把锁');
  assert.match(inTx, /if \(touched\.count > 0\) return caseNotifies\(action\);/,
    '没按改到的行数分支 —— 改到 0 行(案件刚被结掉)时会当成更新成功,这一次命中凭空消失');
  assert.match(inTx, /lastHitAt: new Date\(\)/, '更新没写最近命中时间 —— 节流会永远按 createdAt 判,告警页也看不出还在不在发生');
  assert.match(inTx, /severity: caseSeverityAfter\(fresh\.severity, args\.severity\)/, '更新没按「取较高」写严重度');
  assert.match(inTx, /detail: args\.detail as Prisma\.InputJsonValue/, '更新没覆盖写详情 —— 运营看到的永远是第一次命中的那一次');
});

test('接线⑤:没传事务就自己开一个(advisory 锁只能在事务里取),传了就用调用方的', () => {
  const fn = CASE_FN();
  assert.match(fn, /return client === prisma \? prisma\.\$transaction\(write\) : write\(client as Prisma\.TransactionClient\);/,
    '事务选择变了 —— 不开事务的话 `pg_advisory_xact_lock` 取完立刻释放,等于没加锁');
});

// ── ④ 落点:9 个行为型调用点逐个各一条(纪律 ②⁷)──────────────────────────────

/**
 * 每个落点一条断言。**不许合并成「全文件不许出现 dedupeWindowMs」** ——
 * 事件型那 4 处正当地带着窗口,合并写法会红在正确的代码上,下一个人只会把守卫改松。
 */
const BEHAVIOR_SITES: Array<{ label: string; start: string; end: string }> = [
  { label: '大额投注 large_bet', start: "type: 'large_bet', severity,", end: "notifyOperators(args.tenant.id, args.userId, 'large_bet'" },
  { label: '高频投注 bet_velocity', start: "type: 'bet_velocity', severity: 'MEDIUM',", end: "notifyOperators(args.tenant.id, args.userId, 'bet_velocity'" },
  { label: '大额充值 large_deposit', start: "type: 'large_deposit', severity,", end: "notifyOperators(args.tenantId, args.userId, 'large_deposit'" },
  { label: '充值高频 deposit_velocity', start: "type: 'deposit_velocity', severity: 'MEDIUM',", end: "notifyOperators(args.tenantId, args.userId, 'deposit_velocity'" },
  { label: '大额提现 large_withdrawal(判定段待写项)', start: "type: 'large_withdrawal', severity,", end: 'notifyNote:' },
  { label: '异常提现 rapid_withdrawal(判定段待写项)', start: "type: 'rapid_withdrawal', severity: 'HIGH',", end: 'notifyNote:' },
  { label: '过账套现 pass_through(判定段待写项)', start: "type: 'pass_through', severity: 'HIGH',", end: 'notifyNote:' },
  { label: '拆单提现 split_withdrawal(判定段待写项)', start: "type: 'split_withdrawal', severity: 'MEDIUM',", end: 'notifyNote:' },
  { label: '提现三类共用的写告警处', start: 'for (const h of hits) {', end: 'return { hits: hits.map(' },
  // 这三处的 `type:` 行不唯一(多账户两条路径逐字相同),所以按**各自的函数**切:
  // 每个函数里恰好一处 `raiseFlag`,粒度仍然是「会各自出错的那个单位」。
  { label: '多账户关联 · 实时命中', start: 'export async function evaluateMultiAccount(', end: 'return { hit: true };' },
  { label: '多账户关联 · 每 20 小时巡检', start: 'export async function scanMultiAccount(', end: 'clusters.sort(' },
  { label: '对冲下注 hedge_betting', start: 'export async function evaluateLotteryHedge(', end: 'return { pairs: pairs.length' },
];

for (const s of BEHAVIOR_SITES) {
  test(`落点 · ${s.label}:不传去重窗 / 去重口径(行为型的节流只在 decideCaseWrite 一处)`, () => {
    const site = regionFrom(RISK, s.start, s.end, `${s.label} 的写入处`);
    assert.doesNotMatch(site, /dedupeWindowMs/,
      `${s.label} 又传了去重窗 —— 案件累加根本不读它(假配置面),而写的人会以为这一类的节流是这个数`);
    assert.doesNotMatch(site, /dedupeMode/, `${s.label} 又传了去重口径 —— 同上,行为型走不到那条路径`);
  });
}

test('落点 · 提现三类:待写项的类型里不再有去重窗(留着它下一个人就会填)', () => {
  const iface = regionFrom(RISK, 'interface WithdrawalHitToWrite extends WithdrawalRiskHit {', '\n}\n', '提现待写项类型');
  assert.doesNotMatch(iface, /dedupeWindowMs/, '提现待写项还留着 `dedupeWindowMs` 字段 —— 它已经没有消费方了');
});

test('落点 · 多账户两条路径走的是同一个累加(#16:不再每 40 小时重复新开)', () => {
  // 实时命中(注册 / 提现时)与每 20 小时巡检各有一处写入,两处都必须经 `raiseFlag`。
  // 任一处绕开(直接 `riskFlag.create`)就会在另一处已有未结案件时再开一条。
  for (const [fn, label] of [['evaluateMultiAccount', '实时命中'], ['scanMultiAccount', '每 20 小时巡检']] as const) {
    const body = fnBody(RISK, fn, `多账户 · ${label}`);
    assert.match(body, /const created = await raiseFlag\(\{/, `多账户 · ${label} 不再经 raiseFlag —— 它绕过了案件累加`);
    assert.doesNotMatch(body, /riskFlag\.(create|createMany|upsert)\(/, `多账户 · ${label} 直接写库,绕过了累加与锁`);
  }
});

test('落点 · T01 去重窗:大额投注 / 高频投注不再引用 24 小时窗,**大额中奖仍引用**', () => {
  for (const s of BEHAVIOR_SITES.slice(0, 2)) {
    const site = regionFrom(RISK, s.start, s.end, `${s.label} 的写入处`);
    assert.doesNotMatch(site, /SUSTAINED_PLAY_DEDUPE_MS/, `${s.label} 又用回了 T01 的 24 小时止血窗`);
  }
  const bigWin = regionFrom(RISK, 'export async function evaluateBigWin(', 'export interface BigWinVerdict', '大额中奖写入处');
  assert.match(bigWin, /dedupeWindowMs: SUSTAINED_PLAY_DEDUPE_MS, dedupeMode: 'sameOrLower'/,
    '大额中奖的 24 小时 + 只吞同级或更低级被顺手删了 —— 它是事件型,本单不许动它');
});

// ── ⑤ 两处孤立小毛病(PRD §3.4)────────────────────────────────────────────────

test('小修①:欠款抵平时,把该玩家未结的欠款标记一并结掉(不是只收运维告警)', () => {
  const fn = fnBody(RISK, 'clearNegativeBalanceAlert', '欠款抵平');
  const upd = regionFrom(fn, 'await prisma.riskFlag.updateMany(', '});', '欠款标记自动结案');
  assert.match(upd, /where: \{ tenantId, userId, type: riskFlagType\(NEGATIVE_BALANCE_FLAG\), status: 'OPEN' \}/,
    '自动结案的条件不对:少了租户 / 玩家 = 会结掉别人的;少了 `status: OPEN` = 把已处理的重写一遍;'
    + '类型没收窄 = 有一天会误结别的类型的标记');
  assert.match(upd, /status: 'RESOLVED'/, '没把标记置为已结');
  assert.match(upd, /resolution: '欠款已抵平,系统自动结案'/, '没写结论 —— 运营在已处理页签看不出这条是谁结的、为什么结');
  assert.doesNotMatch(upd, /resolvedById/, '写了 resolvedById —— 这是系统结的,挂到某个人头上是假的');
  assert.match(fn, /\.catch\(\(e\) => \{/, '自动结案没吞异常 —— 它在事务外、尽力而为,抛出去会打断充值入账');
});

test('小修②:两条平台运维告警不带租户页链接(平台账号点进去会被弹回来)', () => {
  const neg = fnBody(RISK, 'raiseNegativeBalanceFlag', '欠款运维告警');
  const cond = regionFrom(neg, 'await reportCondition({', '}, true)', '欠款告警的 reportCondition');
  assert.doesNotMatch(cond, /href/, '欠款运维告警又带上了 href —— 它发给平台,而 /admin/risk 是租户页');

  const unanchored = stripComments(readFileSync(join(ROOT, 'src/lib/unanchoredCredit.ts'), 'utf8'));
  const fire = regionFrom(unanchored, 'await fireAlert({', '})', '无锚入账告警的 fireAlert');
  assert.doesNotMatch(fire, /href/, '无锚入账运维告警又带上了 href —— 同上');
});
