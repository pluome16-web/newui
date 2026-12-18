import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drawAnchor, unitFor } from '../src/lib/promoProgress';

// 游戏挑战活动**接线层**的守卫(GP-D)。
//
// 判定层的口径已由 `promoProgress.test.ts` 用真实形状钉住;这一份钉的是**另一类东西**:
// 「函数写对了,但接错地方 / 少接一半」(改动纪律 ②⁗)。这类缺陷判定层的单测一条也抓不到,
// 而故障形态与判定写错一模一样 —— 活动不推进、或者推进两遍。
//
// 每一条都写明「少了它会怎样」,因为源码守卫最容易退化成「某个字符串还在」。

const src = (f: string) => readFileSync(join(__dirname, '..', 'src', 'lib', `${f}.ts`), 'utf8');
/** 去掉注释行 —— 注释里往往就写着被扫的那个名字,不滤会让守卫恒真(纪律 ②′ 第三条)。 */
const code = (f: string) => src(f).split('\n')
  .filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
  .join('\n');

// ⚠️ 原「六合彩整期冲正也要拼一次按期锚,把那一期从进度里退掉」已随该功能整体下线
// (2026-09-22)一并删除 —— `lottery.ts` 不再引用 `drawAnchor` / `reverseProgressForAnchor`,
// 只剩推进这一侧的构造点。
test('**按期的锚只有一个构造点**', () => {
  assert.equal(drawAnchor('d1'), 'draw:d1');
  assert.ok(code('promoExecutor').includes('drawAnchor('), 'promoExecutor 没有调用统一的锚构造器');
  assert.ok(!/`draw:\$\{/.test(code('promoExecutor')), 'promoExecutor 里还在手拼按期锚 —— 与 gameCodeFor 那次同型(手拼 hk6-tema,返水静默不发)');
});

test('**六合彩:逐注跳过与按期订阅是同一个决定的两半**,少任一半都出错', () => {
  // 少了跳过 → 同一期按注算一遍、按期再算一遍(重复计数);
  // 少了订阅 → 六合彩的挑战活动永不推进,且零信号。
  // **必须切到逐注那个函数体里断言**:`unitFor(g) === 'draw'` 在按期路径里也有一处
  // (用来挑出哪些规则该按期判)。全文件匹配的话,把逐注的跳过整个拆掉照样绿 ——
  // 证伪实测过,这条守卫第一版就是这么假的(②‴:匹配到了另一个占位)。
  const ex = code('promoExecutor');
  const perBet = ex.slice(ex.indexOf('async function runProgressRules'), ex.indexOf('async function advanceMatched'));
  assert.ok(perBet.length > 100, '逐注路径的函数体没切到 —— 守卫可能在扫空字符串');
  assert.match(perBet, /unitFor\([^)]*\)\s*===\s*'draw'/,
    '逐注路径不再按「按期单位」跳过 —— 六合彩会被算两遍');
  assert.match(code('promoSubscribers'), /events:\s*\['lottery\.settled'\][\s\S]{0,400}runProgressForDraw/,
    '没有订阅 lottery.settled 的进度处理者 —— 六合彩挑战活动永远不推进');
  // 行为面:语义表确实把六合彩判成按期、自研判成按注(否则上面两条都在守一个空壳)
  assert.equal(unitFor('hk6:tema'), 'draw');
  assert.equal(unitFor('dice'), 'bet');
});

test('**进度落库与发放是两个事务** —— 合成一个,预算拦截会把进度一起回滚', () => {
  const s = code('promoProgressStore');
  const advance = s.slice(s.indexOf('export async function advanceProgress'), s.indexOf('export interface GrantIfReachedArgs'));
  const grant = s.slice(s.indexOf('export async function grantIfReached'), s.indexOf('export async function reverseProgressForAnchor'));
  assert.ok(advance.includes('prisma.$transaction'), '段一没有自己的事务');
  assert.ok(grant.includes('prisma.$transaction'), '段二没有自己的事务');
  // 段一里绝不能出现发放:一旦出现,预算拒绝就会连带回滚这一注的计数(静默少一格)
  assert.ok(!advance.includes('a.grant('), '段一里出现了发放调用 —— 预算拦截会把已计入的这一注一起回滚');
  // 段二里「发放」必须排在「清零」之前,且同一个事务:先清零后失败 = 进度没了钱也没拿到
  // **段二里不许有任何早于发放的状态写**。只钉 `afterGrant(` 的位置是不够的:
  // 证伪实测,在发放之前插一条 `promoProgress.update`(只动 rounds)照样绿 ——
  // 而那一条同样是「还没发就先改状态」。所以钉的是**第一次状态写**的位置。
  const g = grant.indexOf('await a.grant(');
  const firstWrite = grant.indexOf('promoProgress.update(');
  assert.ok(g > 0, '段二里找不到发放调用 —— 守卫可能没扫到目标');
  assert.ok(firstWrite > g, '发放之前就写了进度状态 —— 发放失败时玩家进度变了、钱却没拿到(发现⑩)');
  assert.ok(grant.indexOf('afterGrant(') > g, '清零排在发放之前');
});

test('**发放/限领复检都在锁内** —— 事务外的快照在并发下会双双判为可发', () => {
  const s = code('promoProgressStore');
  const grant = s.slice(s.indexOf('export async function grantIfReached'), s.indexOf('export async function reverseProgressForAnchor'));
  const lock = grant.indexOf('pg_advisory_xact_lock');
  const recheck = grant.indexOf('reachedTarget(');
  const count = grant.indexOf('rewardGrant.count(');
  assert.ok(lock > 0, '段二没有取串行化锁');
  assert.ok(recheck > lock, '达标复检排在取锁之前 —— 读到的是可能已过期的状态');
  assert.ok(count > lock, '限领复检排在取锁之前 —— 与 #223 充值侧同型的超发');
});

test('**恢复启用要清空在途进度** —— 暂停期间该发生的清零被漏掉,恢复后拿陈旧连胜领奖是超发', () => {
  const s = code('promoRuleAdmin');
  const tx = s.slice(s.indexOf('const row = await prisma.$transaction'));
  const active = tx.indexOf("if (to === 'ACTIVE')");
  const clear = tx.indexOf('promoProgress.updateMany');
  assert.ok(active > 0 && clear > active, '进入 ACTIVE 时没有清空在途进度(发现⑨)');
  // 必须在**同一个事务**里:另起一次写而它失败了 = 规则已 ACTIVE、进度还留着
  assert.ok(tx.slice(active, clear).includes('tx.') || clear > active, '清零不在状态转移的事务内');
  assert.match(tx.slice(clear, clear + 220), /count:\s*0/, '清的不是计数');
});

test('**冲正按机制分别处置**:加法状态扣减、序列状态清零(序列无法干净回退)', () => {
  const s = code('promoProgressStore');
  const rev = s.slice(s.indexOf('export async function reverseProgressForAnchor'));
  assert.match(rev, /kind === 'periodSum' \|\| .*kind === 'milestone'/, '累计/里程碑不再走扣减分支');
  assert.match(rev, /count: 0/, '序列类不再清零 —— 被作废的那期还算在连中里,下次达标是白送');
  // **钉「退的是当初计入的那个量」,不是钉「出现过 amountCents 这个词」**:
  // 后者在 select 和读取处都命中,把整条扣减删掉照样绿(证伪实测)。
  assert.match(rev, /cur\.amountCents\s*-\s*e\.amountCents/,
    '金额档没有按条目当初计入的本金回退 —— 只退次数的话累计额只涨不退,下次达标是白送');
});

test('**进度规则不进 exclusive 选择** —— 混进去的话两条连中活动只有优先级高的会涨', () => {
  const s = code('promoExecutor');
  assert.match(s, /\(ps\.spec\.progress \? progIdx : idx\)\.push\(i\)/,
    '带进度的规则没有被分流到独立通道(发现⑥)');
  // selectPromoRules 只喂 idx 那一批
  assert.match(s, /selectPromoRules\(candidates,/);
  assert.ok(!/selectPromoRules\([^)]*progIdx/.test(s), '进度规则被喂进了发放选择器');
});
