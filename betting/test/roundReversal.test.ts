import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  REVERSAL_EFFECTS, rebateReverseDelta, netTurnoverCents,
  assertPlanComplete, ReversalPlanError,
} from '../src/lib/roundReversalSpec';
import { repoFiles } from './scanFiles';

/**
 * 「这一注不算数了」的冲正共用件(2026-09-04 盘点 #1)。
 *
 * 缺陷类 **C-28 · 冲正只撤了一部分下游**:2026-08-07 修「三方退款不冲返佣」时,
 * 数的是「哪几条**路径**要冲」,守卫也就只数路径 —— **返水从来不在被数的那个集合里**,
 * 于是三条路径全绿,而被撤销的注照样发着返水(方向是多发,且完全静默)。
 *
 * 所以本组分两半:
 *  ① **算术**(纯函数,能真跑):减多少、幂等、存量行怎么办、夹不夹 0;
 *  ② **接线**(源码级):共用件真的撤了每一样、每条路径真的走共用件、跳过必须写理由。
 * 缺任何一半都不成立 —— 函数写对而接错地方,故障形态一模一样(纪律 ②⁗)。
 */

const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const src = (f: string) => strip(readFileSync(f, 'utf8'));

const SHARED = 'src/lib/roundReversal.ts';
const ACCRUAL = 'src/lib/rebateAccrual.ts';

// ── ① 算术 ────────────────────────────────────────────────────────────────

const row = (granted: bigint | null, turnover: bigint | null, reversed: bigint | null = 0n) =>
  ({ grantedCents: granted, turnoverCents: turnover, reversedBetCents: reversed });

test('全额回滚:当初计提多少就减多少,有效打码额一起退', () => {
  const d = rebateReverseDelta(row(50n, 10_000n), 1n, 1n);
  assert.equal(d.rebateCents, 50n);
  assert.equal(d.turnoverCents, 10_000n);
  assert.equal(d.reversedBetTotalCents, 1n);
  assert.equal(d.legacy, false);
});

test('**部分回滚按累计口径分两次减,合计恰好等于计提额**(400 + 600 那个形态)', () => {
  // 原注 1000,计提 50。第一笔退 400 → 累计 400/1000;第二笔退 600 → 累计 1000/1000。
  const first = rebateReverseDelta(row(50n, 1000n, 0n), 400n, 1000n);
  assert.equal(first.rebateCents, 20n);
  assert.equal(first.turnoverCents, 400n);
  const second = rebateReverseDelta(row(50n, 1000n, first.reversedBetTotalCents), 1000n, 1000n);
  assert.equal(second.rebateCents, 30n, '第二笔应只减剩下的那 30 —— 传本次额的写法会在这里少减');
  assert.equal(first.rebateCents + second.rebateCents, 50n, '两笔合计必须恰好等于当初计提的额');
  assert.equal(first.turnoverCents + second.turnoverCents, 1000n);
});

test('**同一笔回滚重投不二次减**(幂等)', () => {
  const once = rebateReverseDelta(row(50n, 1000n, 0n), 1000n, 1000n);
  const again = rebateReverseDelta(row(50n, 1000n, once.reversedBetTotalCents), 1000n, 1000n);
  assert.equal(again.rebateCents, 0n);
  assert.equal(again.turnoverCents, 0n);
});

test('**日封顶截断到 0 的那一笔,有效打码额照样要退**(水位记下注额的理由)', () => {
  // 玩家当天已经领满,这一笔 grant=0 而 turnover=1000。水位若记「已冲返水额」,
  // 这一行永远算作「还没冲过」→ 每次部分回滚都把 turnover 再减一遍,减到负数为止。
  const first = rebateReverseDelta(row(0n, 1000n, 0n), 400n, 1000n);
  assert.equal(first.rebateCents, 0n);
  assert.equal(first.turnoverCents, 400n);
  const again = rebateReverseDelta(row(0n, 1000n, first.reversedBetTotalCents), 400n, 1000n);
  assert.equal(again.turnoverCents, 0n, '同一笔回滚重投把有效打码额又减了一遍');
});

test('存量锚行(没有那几列)→ 标 legacy,**减 0**(调用方负责计数留痕,不许静默)', () => {
  const d = rebateReverseDelta(row(null, null), 1n, 1n);
  assert.equal(d.legacy, true);
  assert.equal(d.rebateCents, 0n);
  assert.equal(d.turnoverCents, 0n);
});

test('回滚额越界 / 比例非法都不许多减', () => {
  assert.equal(rebateReverseDelta(row(50n, 1000n), 5000n, 1000n).rebateCents, 50n, '越界按全额,不许超减');
  assert.equal(rebateReverseDelta(row(50n, 1000n), 0n, 1000n).rebateCents, 0n);
  assert.equal(rebateReverseDelta(row(50n, 1000n), 100n, 0n).rebateCents, 0n);
});

test('营业额减完夹到 0(负营业额会让费率档与日封顶一起算反)', () => {
  assert.equal(netTurnoverCents(1000n, 400n), 600n);
  assert.equal(netTurnoverCents(1000n, 1000n), 0n);
  assert.equal(netTurnoverCents(1000n, 3000n), 0n, '全额回滚后不许出现负营业额');
});

// ── ② 计划必须逐样表态 ────────────────────────────────────────────────────

const fullPlan = () => ({
  wagering: { refKeys: ['x'] },
  vipXp: { deltaCents: 1n },
  referral: { roundAnchors: ['y'] },
  rebate: { anchors: ['x'], dateKey: '2026-09-04' },
} as Record<string, unknown>);

test('四样齐全 → 通过', () => {
  assertPlanComplete(fullPlan(), 'test');
});

test('**少填一样直接抛**(这就是 C-28 在结构上写不出来的那一半)', () => {
  for (const eff of REVERSAL_EFFECTS) {
    const p = fullPlan();
    delete p[eff];
    assert.throws(() => assertPlanComplete(p, 'test'), ReversalPlanError, `少了 ${eff} 却没抛`);
  }
});

test('**跳过必须写得出理由**(随手可加的白名单等于没有守卫)', () => {
  for (const bad of ['', '无', '同上', 'n/a', '不需要', '   ']) {
    const p = fullPlan();
    p.rebate = { skip: bad };
    assert.throws(() => assertPlanComplete(p, 'test'), ReversalPlanError, `「${bad}」这种理由被放过了`);
  }
  const ok = fullPlan();
  ok.rebate = { skip: '这笔注没有局号,返佣按整局计提、没有局可冲' };
  assertPlanComplete(ok, 'test');
});

// ⚠️ 勘误(2026-09-22):原扫 `src/lib/lottery.ts` / cryptogame 两个文件里真实写下的 `{ skip: '...' }`。
// 「六合彩整期冲正」随该功能整体下线,cryptogame 两个文件此前(2026-09-17 勘误)已各自不再跳过 ——
// 三处扫描面此刻真实跳过理由数为 0,不是扫描器坏了。`skipReasonOk` 本身的判定仍由上面的合成用例
// (`fullPlan()` + 逐条坏理由)覆盖,不依赖真源码里此刻有没有活的调用点。

// ── ③ 接线:共用件真的撤,路径真的走它 ───────────────────────────────────

test('**共用件逐样有执行分支**,登记表加第五样时这里会红', () => {
  const shared = src(SHARED);
  for (const eff of REVERSAL_EFFECTS) {
    assert.match(shared, new RegExp(`\\n    ${eff}: async \\(\\) => \\{`),
      `共用冲正件没有「${eff}」的执行分支 —— 计划里能填,执行时静默跳过`);
  }
});

test('**逐样独立必须用 SAVEPOINT**(事务里裸 try/catch 是假隔离)', () => {
  const shared = src(SHARED);
  // Postgres 里任何一条语句报错就把整个事务判死,后面每条都是 25P02。
  // 裸 try/catch 只是把错误换了个形状 —— 看起来隔离了、实际全军覆没。
  assert.match(shared, /SAVEPOINT \$\{sp\}/, '没有建存点');
  assert.match(shared, /ROLLBACK TO SAVEPOINT \$\{sp\}/, '失败时没有回到存点 —— 后面几样会连带失败');
  assert.match(shared, /RELEASE SAVEPOINT \$\{sp\}/, '成功后没有释放存点');
});

test('**返水冲正不许写账本**(返水是账本外应计,领取时才入账)', () => {
  // 给它加一条分录 = 凭空造出一笔没有对手方的钱。这条钉的是「下一个人顺手加」。
  assert.ok(!/postJournal\(/.test(src(SHARED)), '共用冲正件里出现了 postJournal');
  const accrual = src(ACCRUAL);
  const at = accrual.indexOf('export async function reverseRebateForAnchors');
  assert.ok(at > 0, '前置断言:找不到返水冲正函数(改名了?)');
  assert.ok(!/postJournal\(/.test(accrual.slice(at)), '返水冲正里出现了 postJournal');
  assert.ok(!/postJournal\(/.test(accrual), 'rebateAccrual.ts 整体不许触账本(计提与冲正都只改计数器)');
});

test('**失败与追不回都要留痕**(接受「不追」,不接受「看不见」)', () => {
  const shared = src(SHARED);
  assert.match(shared, /out\.failed\.push\(/, '某一样失败了却不计数 —— 静默失败是最坏形态');
  assert.match(shared, /roundReversalAnomaly\(prisma, \{/,
    '留痕没走 base client —— 事务一回滚,最需要被看见的那一次就没了');
  assert.match(shared, /rebateLateAfterDailySettle/, 'D-5 那条接受项没有变成一个数');
  // 两条路径都要真的把留痕接上(合并成「至少一处调了」的话,删掉其中一处照样绿,②⁷)
  // ⚠️「src/lib/lottery.ts / 六合彩整期冲正」一条已随该功能整体下线(2026-09-22)一并删除。
  for (const [f, label] of [
    ['src/integrations/cryptogame/wallet.ts', 'cryptogame 回滚'],
    ['src/lib/cryptogameRecon.ts', '孤儿自愈'],
  ] as Array<[string, string]>) {
    assert.match(src(f), /noteReversalAnomaly\(/, `${label} 没有接留痕`);
  }
});

// ── ④ 日结营业额口径:减掉被撤销的注 ─────────────────────────────────────

test('**返水日结与周/月礼金经验门槛都要减 REFUND**,且共用同一个归日函数', () => {
  const accrual = src(ACCRUAL);
  assert.match(accrual, /export async function refundsByOriginalBetDay/, '缺少按原注归日的回滚聚合');
  // 归日靠原 BET 行,不靠 REFUND 自己的 createdAt(后者是回滚**到达**时刻,PRD D-6)
  assert.match(accrual, /b\."txRef"\s*=\s*COALESCE\(r\."referenceTxRef", r\."refundsTxRef"\)/,
    '没有经回指列回查原注 —— 照 REFUND 自己的时间归日会拿玩家次日的营业额去抵前一日的回滚');
  assert.match(accrual, /b\."createdAt" >= \$\{start\}/, '窗口谓词应该打在**原注**的 createdAt 上');
  // 两个消费方各钉一条(合并成「至少一处减了」的话,删掉其中一处照样绿)
  // 2026-09-07(战役 T03):回滚额也要乘**有效投注系数** —— 只乘下注那一边的话,
  // 系数 50% 的游戏被全额退款时会往桶里放「+50 打码、−100 回滚」,多减的那 50
  // 会吃掉同场馆别的游戏的返水。所以这条连 `eff(...)` 一起钉。
  // 2026-09-09(战役 T02):`eff` 多收一个 `venueKey`(系数改按场馆行取价)。正则跟着
  // **收紧**到「第三个参数必须是 `d.gk`」——那是 `daily()` 已经解析出来的场馆 key,
  // 传别的(或写死让开)就是回滚这一边按另一个系数减,而下注那边按行价加。
  assert.match(accrual, /subRefund\(r\.userId, d, eff\(r\.gameCode, r\.refundCents, d\.gk\)\)/, '返水日结没减掉回滚');
  assert.match(accrual, /netTurnoverCents\(b\.turnover, b\.refunded\)/, '返水日结减完没夹到 0');
  const vip = src('src/lib/vipRewards.ts');
  // 2026-09-05 起门槛是「本周期经验」(periodXpByUser),减的是回滚额换算出的经验,归日函数不变。
  assert.match(vip, /refundsByOriginalBetDay\(tenantId, start, end\)/, '周/月礼金经验门槛没减掉回滚 —— 被撤销的注仍能顶门槛');
  assert.match(vip, /netTurnoverCents\(v, refunds\.get\(u\) \?\? 0n\)/, '周/月礼金经验门槛减完没夹到 0');
});

test('**每一条 REFUND 行都必须带回指列**(归日的前提,断了就是静默少减)', () => {
  // 少了它,那笔回滚归不到原注那一天 → 营业额不减 → 多发返水,而两处代码单看都对。
  let checked = 0;
  for (const f of repoFiles(/^src\/.*\.ts$/)) {
    const raw = src(f);
    for (const idx of [...raw.matchAll(/providerTransaction\.create\(/g)].map((m) => m.index ?? 0)) {
      const block = raw.slice(idx, idx + 900);
      if (!/type: 'REFUND'/.test(block)) continue;
      checked++;
      assert.match(block, /referenceTxRef|refundsTxRef/, `${f} 写 REFUND 行时没带回指列 —— 那笔回滚将永远归不到原注那一天`);
    }
  }
  assert.ok(checked >= 2, `前置断言:只扫到 ${checked} 处 REFUND 落库点,扫描器八成坏了`);
});

// ── ⑤ 顺手清掉的两条(#8 / #14)─────────────────────────────────────────

test('#8 · 日结不许手拼彩票计量码,必须调唯一构造点', () => {
  const accrual = src(ACCRUAL);
  // ⚠️ 参数顺序与拼接顺序**相反**(`(play, lotteryCode)`),写反了值仍然像个合法字符串,
  // 所以这里连参数一起钉。(`gameCodeFor` 住在带 server-only 的 lottery.ts 里,
  // 单测 import 会让整个文件中止,故只能钉调用形态 —— 纪律 ②ᶜ 的一处已知缺口。)
  assert.ok(!/`\$\{b\.lotteryCode\}:\$\{b\.play\}`/.test(accrual),
    '又手拼了一遍计量码 —— 拼错分隔符会让六合彩返水按「原创」组算,一分不发且零报错');
  // 2026-09-07(战役 T03):这一行拆成了 `const code = gameCodeFor(...)` + `daily(code, …)`,
  // 因为系数换算也要用同一个码。**两截各钉一条** —— 只钉 `gameCodeFor(b.play, b.lotteryCode)`
  // 的话,把它算出来却拿别的码去 `daily()` 照样绿。
  assert.match(accrual, /const code = gameCodeFor\(b\.play, b\.lotteryCode\);/,
    '没调唯一构造点,或参数顺序写反了');
  assert.match(accrual, /await daily\(code, 'inhouse'\)/,
    '算出了计量码却没拿它去解析分组');
});

test('#14 · lottery.ts 里那条死 import 已删', () => {
  const lot = readFileSync('src/lib/lottery.ts', 'utf8');
  assert.ok(!/accrueRealtimeRebate/.test(lot),
    'lottery.ts 又引了 accrueRealtimeRebate —— 它零调用,留着会让人以为彩票返水是直调的');
});
