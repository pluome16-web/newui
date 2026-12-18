import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reconcileDay, diffFlagOf, redCount, type OurRound, type TheirRound, type ReconcileCounts } from '../src/lib/providerReconcile';
import {
  ehExpectedBetTxRef, ehOurRoundKey, ehTheirRoundKey, ehVendorSegment, EH_BET_TYPE,
} from '../src/lib/elitehubzReconcileSpec';
import { ehVendorOf } from '../src/integrations/elitehubz/spec';
import { PROVIDER_CAPS } from '../src/lib/providerCapabilities';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { CROSS_TENANT_SWEEPS } from '../src/lib/crossTenantSweeps';

// 逐笔勾对(T13,PRD §3.7 B2)的纯层守卫。
// **端到端行为在 `scripts/e2e-elitehubz-reconcile.ts`**(自建 mock 对手盘 + 真钱包写我方流水);
// 这里钉四样:① 四类判定 ② 交易号拼接 ③ 归日「对方说了算」 ④ 降级判据两向 + 接线。

const P = 'elitehubz';
const utcDay = (d: Date) => d.toISOString().slice(0, 10);

const ourRound = (o: Partial<OurRound> & { key: string; betCents: bigint; firstSeenAt: Date }): OurRound => ({
  looseKey: o.key.split(':').pop()!, roundRef: o.key.split(':').pop()!, gameCode: 'eh:JILI_A',
  tenantId: 't1', userId: 'u1', payoutCents: 0n, betTxRefs: [], otherLegs: [],
  ...o,
});

const theirRound = (t: Partial<TheirRound> & { key: string; orderId: string; betCents: bigint; settleDate: Date }): TheirRound => ({
  looseKey: t.orderId, gameCode: 'JILI_A', payoutCents: 0n, expectedBetTxRef: null, result: 'Complete',
  ...t,
});

const run = (ours: OurRound[], theirs: TheirRound[], day: string, pulled = true) =>
  reconcileDay({ provider: P, day, ourRounds: ours, theirRounds: theirs, theirPulled: pulled, dayKeyOf: utcDay });

const DAY = '2026-09-05';
const at = (iso: string) => new Date(iso);

// ── ① 四类 ───────────────────────────────────────────────────────────────────

test('勾对①:两边全等 → matched,当日 CLEAN,差异清单是空的', () => {
  const r = run(
    [ourRound({ key: 'JILI_A:g1', betCents: 100n, payoutCents: 40n, firstSeenAt: at(`${DAY}T03:00:00Z`) })],
    [theirRound({ key: 'JILI_A:g1', orderId: 'g1', betCents: 100n, payoutCents: 40n, settleDate: at(`${DAY}T00:00:00Z`) })],
    DAY,
  );
  assert.equal(r.counts.matched, 1);
  assert.equal(r.diffFlag, 'CLEAN');
  assert.equal(r.entries.length, 0, 'matched 不进逐局清单(一天可能几万局)');
  assert.equal(redCount(r.counts), 0);
});

test('勾对②:对方多一局 → theirsOnly + DIFF,且**点得出是哪一局**、金额构成两边都在', () => {
  const r = run(
    [],
    [theirRound({ key: 'JILI_A:ghost', orderId: 'ghost', betCents: 500n, payoutCents: 900n, settleDate: at(`${DAY}T00:00:00Z`) })],
    DAY,
  );
  assert.equal(r.counts.theirsOnly, 1);
  assert.equal(r.diffFlag, 'DIFF');
  const e = r.entries[0];
  assert.equal(e.cls, 'theirsOnly');
  assert.equal(e.orderId, 'ghost', '说得出是哪一局');
  assert.equal(e.ours, null);
  assert.deepEqual(
    { b: e.theirs!.betCents, p: e.theirs!.payoutCents }, { b: 500n, p: 900n },
    '对方这一局的金额构成留在结果里 —— 孤儿单要看的就是这一格',
  );
  assert.equal(redCount(r.counts), 1, '「对方有我方没有」是 🔴');
});

test('勾对③:我方多一局 → oursOnly + DIFF,但**不是 🔴**(在途局是常态,标红会天天红)', () => {
  const r = run(
    [ourRound({ key: 'JILI_A:only', betCents: 700n, firstSeenAt: at(`${DAY}T10:00:00Z`) })],
    [], DAY,
  );
  assert.equal(r.counts.oursOnly, 1);
  assert.equal(r.diffFlag, 'DIFF');
  assert.equal(r.entries[0].roundRef, 'only');
  assert.equal(r.entries[0].theirs, null);
  assert.equal(redCount(r.counts), 0, '🟡 不进 🔴 计数');
});

test('勾对④:两边都有但金额不等 → amountDiff + DIFF,**两边金额都在结果里**', () => {
  const r = run(
    [ourRound({ key: 'JILI_A:g9', betCents: 100n, payoutCents: 20n, firstSeenAt: at(`${DAY}T03:00:00Z`) })],
    [theirRound({ key: 'JILI_A:g9', orderId: 'g9', betCents: 100n, payoutCents: 55n, settleDate: at(`${DAY}T00:00:00Z`) })],
    DAY,
  );
  assert.equal(r.counts.amountDiff, 1);
  assert.equal(r.diffFlag, 'DIFF');
  assert.equal(r.entries[0].ours!.payoutCents, 20n);
  assert.equal(r.entries[0].theirs!.payoutCents, 55n);
  assert.equal(redCount(r.counts), 1);
});

test('勾对:下注金额不等同样算 amountDiff(不是只比派彩)', () => {
  const r = run(
    [ourRound({ key: 'JILI_A:g8', betCents: 100n, firstSeenAt: at(`${DAY}T03:00:00Z`) })],
    [theirRound({ key: 'JILI_A:g8', orderId: 'g8', betCents: 101n, settleDate: at(`${DAY}T00:00:00Z`) })],
    DAY,
  );
  assert.equal(r.counts.amountDiff, 1);
});

// ── ② 交易号拼接(直接等值比会全部对不上)────────────────────────────────────

test('交易号:对方原始交易号要**拼成我方 txRef** 才对得上,直接等值比会全错', () => {
  const gameCode = 'JILI_SuperAce';
  const orderId = 'round-777';
  const rawTxn = 'tx-abc';
  // 我方钱包写库时落的就是这个形状(`{厂商码}:{局号}:{交易号}:{Type}`)
  const ourTxRef = `JILI:${orderId}:${rawTxn}:1`;
  assert.notEqual(rawTxn, ourTxRef, '前置:两者本来就不相等 —— 直接等值比必然「全部对不上」');
  assert.equal(ehExpectedBetTxRef(gameCode, orderId, rawTxn), ourTxRef);

  const r = run(
    [ourRound({ key: 'JILI_SuperAce:round-777', roundRef: orderId, gameCode: 'eh:JILI_SuperAce', betCents: 100n, betTxRefs: [ourTxRef], firstSeenAt: at(`${DAY}T03:00:00Z`) })],
    [theirRound({
      key: 'JILI_SuperAce:round-777', orderId, gameCode, betCents: 100n,
      expectedBetTxRef: ehExpectedBetTxRef(gameCode, orderId, rawTxn),
      settleDate: at(`${DAY}T00:00:00Z`),
    })],
    DAY,
  );
  assert.equal(r.counts.txAnchorMismatch, 0, '拼过之后锚点连得上');

  // 反向:把对方的原始交易号**不拼**直接拿来比 —— 这正是本单被叮嘱的坑
  const bad = run(
    [ourRound({ key: 'JILI_SuperAce:round-777', roundRef: orderId, betCents: 100n, betTxRefs: [ourTxRef], firstSeenAt: at(`${DAY}T03:00:00Z`) })],
    [theirRound({ key: 'JILI_SuperAce:round-777', orderId, gameCode, betCents: 100n, expectedBetTxRef: rawTxn, settleDate: at(`${DAY}T00:00:00Z`) })],
    DAY,
  );
  assert.equal(bad.counts.txAnchorMismatch, 1, '不拼就连不上 —— 而金额相符,肉眼看不出来');
});

test('交易号:厂商码取不到时回落 EH(与钱包写侧逐字一致);对方没给交易号 → null', () => {
  assert.equal(ehExpectedBetTxRef('NOUNDERSCORE', 'r1', 't1'), 'EH:r1:t1:1');
  assert.equal(ehExpectedBetTxRef('JILI_A', 'r1', ''), null, '对方没给交易号 → 不硬拼一个出来');
  assert.equal(EH_BET_TYPE, 1, 'Type 段是「下注」那一档,与 ehDeduct 只收 Type 1 同源');
});

test('交易号:本层的厂商码切法与 integrations/elitehubz/spec.ts 的 ehVendorOf 逐例同值', () => {
  for (const code of ['JILI_SuperAce', 'PRGM_x', 'NOUNDERSCORE', '_lead', 'trail_', 'A_B_C', '']) {
    assert.equal(ehVendorSegment(code), ehVendorOf(code), `厂商码切法漂了:${code}`);
  }
});

test('交易号:拼法与 wallet.ts 里那个私有 ehTxRef 的模板逐字一致', () => {
  // grep 只能证明「那段字面量还在」,证明不了它此刻指的是什么(纪律 ②ˣ)——
  // 所以这条只是第二个来源的旁证,**真正的接线证据在 E2E**(那里用真钱包写我方流水,
  // 拼法一漂,勾对当场报 txAnchorMismatch)。
  const src = readFileSync(join(__dirname, '..', 'src/integrations/elitehubz/wallet.ts'), 'utf8');
  const m = /function ehTxRef\([\s\S]*?\n\}/.exec(src);
  assert.ok(m, 'wallet.ts 里找不到 ehTxRef —— 它改名/搬走了,勾对的拼法要跟着核一遍');
  assert.match(m[0], /\$\{vendor\}:\$\{roundId\}:\$\{txId\}:\$\{type\}/, 'txRef 模板变了');
  assert.match(m[0], /ehVendorOf\(gameCode\) \?\? 'EH'/, '厂商码回落值变了');
});

// ── ③ 局键 ───────────────────────────────────────────────────────────────────

test('局键:我方削掉平台前缀、对方直接用裸码,两边算出同一个键', () => {
  assert.equal(ehOurRoundKey('eh:JILI_A', 'g1'), ehTheirRoundKey('JILI_A', 'g1'));
  assert.equal(ehOurRoundKey('eh:JILI_A', 'g1'), 'JILI_A:g1');
  assert.equal(ehOurRoundKey(null, 'g1'), ':g1', '游戏码缺席时仍然给得出键(这一局照样进勾对)');
});

test('局键:前缀长度取自 PROVIDER_CAPS,不是写死的 3', () => {
  assert.equal(PROVIDER_CAPS.elitehubz.codePrefix, 'eh');
  assert.equal(PROVIDER_CAPS.elitehubz.compositeRoundRef, true, '局键是复合键 —— 改成 false 会让两边只按局号比');
});

test('局键:两边游戏码不一致时靠局号松匹配上,并标出 keyRelaxed(不劈成一红一黄)', () => {
  const r = run(
    [ourRound({ key: 'JILI_A:g5', looseKey: 'g5', roundRef: 'g5', betCents: 100n, firstSeenAt: at(`${DAY}T03:00:00Z`) })],
    [theirRound({ key: ':g5', looseKey: 'g5', orderId: 'g5', gameCode: '', betCents: 100n, settleDate: at(`${DAY}T00:00:00Z`) })],
    DAY,
  );
  assert.equal(r.counts.matched, 1, '同一局不该被劈成 theirsOnly + oursOnly');
  assert.equal(r.counts.keyRelaxed, 1, '但要标出来:它是靠局号对上的');
});

test('局键:松匹配只在两边各剩恰好一条时才认(局号会撞号,多于一条宁可报差异)', () => {
  const r = run(
    [ourRound({ key: 'JILI_A:g5', looseKey: 'g5', roundRef: 'g5', betCents: 100n, firstSeenAt: at(`${DAY}T03:00:00Z`) }),
     ourRound({ key: 'JILI_B:g5', looseKey: 'g5', roundRef: 'g5', betCents: 200n, firstSeenAt: at(`${DAY}T03:00:00Z`) })],
    [theirRound({ key: ':g5', looseKey: 'g5', orderId: 'g5', gameCode: '', betCents: 100n, settleDate: at(`${DAY}T00:00:00Z`) })],
    DAY,
  );
  assert.equal(r.counts.matched, 0, '两条候选 → 不乱配');
  assert.equal(r.counts.oursOnly, 2);
  assert.equal(r.counts.theirsOnly, 1);
});

// ── ④ 归日:对方说了算 ───────────────────────────────────────────────────────

test('归日:局落在 GMT+0 日界附近时,**两边归到同一天**(不许各算各的)', () => {
  // 我方 23:50 落库(GMT+0 还在 09-05),对方把这一局结算在 09-06。
  const ours = [ourRound({ key: 'JILI_A:edge', betCents: 100n, payoutCents: 30n, firstSeenAt: at('2026-09-05T23:50:00Z') })];
  const theirs = [theirRound({ key: 'JILI_A:edge', orderId: 'edge', betCents: 100n, payoutCents: 30n, settleDate: at('2026-09-06T00:00:00Z') })];

  const d5 = run(ours, theirs, '2026-09-05');
  assert.equal(d5.counts.oursOnly, 0, '09-05 这天**不该**冒出一条「我方有对方没有」');
  assert.equal(d5.counts.matched + d5.counts.amountDiff + d5.counts.theirsOnly, 0, '这一局整个不属于 09-05');
  assert.equal(d5.oursTotals.betCents, 0n, '我方合计里也没有它 —— 否则日汇总会两天各算一遍');

  const d6 = run(ours, theirs, '2026-09-06');
  assert.equal(d6.counts.matched, 1, '两边一起归到对方说的那一天,对上了');
  assert.equal(d6.oursTotals.betCents, 100n);
});

test('归日:对方那边根本没有这一局时,才退回用我方最早出现的时刻', () => {
  const ours = [ourRound({ key: 'JILI_A:solo', betCents: 100n, firstSeenAt: at('2026-09-05T23:50:00Z') })];
  assert.equal(run(ours, [], '2026-09-05').counts.oursOnly, 1);
  assert.equal(run(ours, [], '2026-09-06').counts.oursOnly, 0);
});

test('归日:同一局的多笔流水按**最早**那一笔算(不是最后写进来的那一笔)', () => {
  const ours = [ourRound({ key: 'JILI_A:m', betCents: 100n, payoutCents: 10n, firstSeenAt: at('2026-09-05T23:59:00Z') })];
  assert.equal(run(ours, [], '2026-09-05').counts.oursOnly, 1);
});

// ── ⑤ 从未拉到对方单 → 绝不 CLEAN ────────────────────────────────────────────

const emptyCounts = (): ReconcileCounts => ({
  matched: 0, theirsOnly: 0, oursOnly: 0, amountDiff: 0,
  theirsZeroAmount: 0, keyRelaxed: 0, txAnchorMismatch: 0, otherLegs: 0,
});

test('「从未拉到对方单」的那一天 → UNCHECKED,**不许 CLEAN**(绿灯骗人比红灯误报糟得多)', () => {
  const r = run([], [], DAY, /* pulled */ false);
  assert.equal(r.diffFlag, 'UNCHECKED');
  assert.equal(diffFlagOf(false, emptyCounts()), 'UNCHECKED');
  assert.equal(diffFlagOf(true, emptyCounts()), 'CLEAN', '拉到了、两边都空 → 才是真的相符');
});

test('没拉到对方单时,哪怕我方有一堆局,也是 UNCHECKED 而不是 DIFF/CLEAN', () => {
  const r = run([ourRound({ key: 'JILI_A:x', betCents: 1n, firstSeenAt: at(`${DAY}T01:00:00Z`) })], [], DAY, false);
  assert.equal(r.diffFlag, 'UNCHECKED');
});

test('UNRESOLVABLE 不由勾对层产出(那是「对方改了已冻结日」,归拉取侧的 tamperCount)', () => {
  const flags = new Set<string>();
  for (const pulled of [true, false]) {
    for (const c of [emptyCounts(), { ...emptyCounts(), theirsOnly: 1 }]) flags.add(diffFlagOf(pulled, c));
  }
  assert.deepEqual([...flags].sort(), ['CLEAN', 'DIFF', 'UNCHECKED']);
});

// ── ⑥ 促销赠额那一类要可区分,而**不是写死豁免** ──────────────────────────────

test('对方账上金额全 0 的孤儿局要可区分(今天 = 促销赠额),但**照样算差异**', () => {
  const r = run(
    [],
    [theirRound({ key: 'JILI_A:gift', orderId: 'gift', betCents: 0n, payoutCents: 0n, settleDate: at(`${DAY}T00:00:00Z`) })],
    DAY,
  );
  assert.equal(r.counts.theirsZeroAmount, 1, '标出来:让人一眼分得清它不是「对方多派了一笔钱」');
  assert.equal(r.counts.theirsOnly, 1, '**不是豁免** —— 它照样算「对方有我方没有」');
  assert.equal(r.diffFlag, 'DIFF', '照样让当日落 DIFF');
  assert.equal(r.entries[0].theirsZeroAmount, true);
});

test('普通孤儿局不会被误标成「金额全 0」那一类', () => {
  const r = run(
    [], [theirRound({ key: 'JILI_A:o', orderId: 'o', betCents: 100n, settleDate: at(`${DAY}T00:00:00Z`) })], DAY,
  );
  assert.equal(r.counts.theirsZeroAmount, 0);
});

// ── ⑦ 退款族的腿:绝不猜方向 ─────────────────────────────────────────────────

test('带 BET/WIN 之外的腿(退款族)→ 标出来,勾对结果对这一局不作数', () => {
  const r = run(
    [ourRound({
      key: 'JILI_A:rf', betCents: 100n, payoutCents: 0n, firstSeenAt: at(`${DAY}T03:00:00Z`),
      otherLegs: [{ txRef: 'x', type: 'REFUND', amountCents: 100n }],
    })],
    [theirRound({ key: 'JILI_A:rf', orderId: 'rf', betCents: 100n, settleDate: at(`${DAY}T00:00:00Z`) })],
    DAY,
  );
  assert.equal(r.counts.otherLegs, 1, '不猜退款方向 —— 猜错会把一局错判成 matched(绿灯骗人)');
});

// ── ⑧ 降级判据两向 ───────────────────────────────────────────────────────────

const JOB = 'elitehubz-betdata-pull';
const degraded = (s: unknown) => DEGRADED_OF[JOB]?.(s) ?? null;
const pull = (reconcile: unknown) => ({
  ingest: {
    fetched: 3, pages: 1, stored: 3, updated: 0, unknownPlayer: 0, malformed: 0, missingBetTxn: 0,
    tamperCount: 0, nonTerminal: 0, dayFallback: 0, residualTenThousandths: 0, giftCents: '0',
    base: { url: 'https://x', field: 'apiUrl' }, window: { from: DAY, to: DAY },
  },
  pruned: { deleted: 0, cutoff: '2026-03-09T00:00:00.000Z' },
  reconcile,
});
const cleanRecon = (over: Record<string, unknown> = {}) => ({
  days: [], red: 0, theirsOnly: 0, amountDiff: 0, oursOnly: 0,
  txAnchorMismatch: 0, otherLegs: 0, theirsZeroAmount: 0,
  diffDays: 0, uncheckedDays: 0, lookbackDays: 3, ...over,
});

test('降级:全对 → **不黄**', () => {
  assert.equal(degraded(pull(cleanRecon())), null);
});

test('降级:一天都没核过(新装实例) → **不黄**(否则这一行从装机第一天起就永远黄着)', () => {
  assert.equal(degraded(pull(cleanRecon({ uncheckedDays: 3 }))), null);
});

test('降级:只有「我方有对方没有」 → **不黄**(在途局是常态)', () => {
  assert.equal(degraded(pull(cleanRecon({ oursOnly: 7, diffDays: 2 }))), null);
});

test('降级:对方有我方没有 → 黄,且文案说得出是哪一类', () => {
  const msg = degraded(pull(cleanRecon({ theirsOnly: 2, red: 2 })));
  assert.ok(msg, '🔴 必须亮');
  assert.match(msg!, /对方账上有、我方一分没记/);
  assert.match(msg!, /2/);
});

test('降级:金额不等 → 黄,文案与「对方有我方没有」分得开', () => {
  const msg = degraded(pull(cleanRecon({ amountDiff: 3, red: 3 })));
  assert.match(msg!, /两边金额不等/);
  assert.doesNotMatch(msg!, /一分没记/, '两类要分得开 —— 混成一句话就查不出该去哪一头');
});

test('降级:金额全 0 的孤儿局要在文案里点出来(今天 = 促销赠额)', () => {
  const msg = degraded(pull(cleanRecon({ theirsOnly: 1, theirsZeroAmount: 1, red: 1 })));
  assert.match(msg!, /促销赠额/);
});

test('降级:交易号锚点连不上 → 黄(金额相符也不能当已核)', () => {
  assert.match(degraded(pull(cleanRecon({ txAnchorMismatch: 4 })))!, /两张表连不起来/);
});

test('降级:带退款族腿 → 黄(勾对对它们不作数)', () => {
  assert.match(degraded(pull(cleanRecon({ otherLegs: 2 })))!, /不作数/);
});

test('降级:勾对整个没跑成 → 黄(拉回来了但没人对,等于第二份账白拉)', () => {
  assert.match(degraded(pull({ error: '库挂了' }))!, /没人去对|没跑成/);
});

test('降级:拉取侧原有的判据一条都没被挤掉', () => {
  const s = pull(cleanRecon());
  (s.ingest as Record<string, unknown>).tamperCount = 1;
  assert.match(degraded(s)!, /被对方改了金额/);
});

// ── ⑨ 接线 ───────────────────────────────────────────────────────────────────

test('接线:勾对的两条跨租户取数都登记了,理由不许是「同上」', () => {
  const mine = CROSS_TENANT_SWEEPS.filter((s) => s.file === 'src/lib/elitehubzReconcile.ts');
  assert.equal(mine.length, 2, '我方流水 + 对方注单各一条');
  assert.deepEqual(mine.map((s) => s.symbol).sort(), ['ourRoundsInWindow', 'theirRoundsInWindow']);
  for (const s of mine) assert.ok(s.reason.length > 40 && !/^同上/.test(s.reason), `理由太短或写了「同上」:${s.symbol}`);
});

test('接线:勾对**并进已有的每日拉取任务**,没有新开一条调度', () => {
  const src = readFileSync(join(__dirname, '..', 'src/lib/elitehubzOrders.ts'), 'utf8');
  assert.match(src, /runEhReconcile\(now, \{ pulledDay \}\)/, '拉完就对,而且带着「这一轮拉到的是哪一天」');
  const sched = readFileSync(join(__dirname, '..', 'src/lib/scheduler.ts'), 'utf8');
  assert.doesNotMatch(sched, /elitehubz-reconcile/, '不许新开一条调度任务(多一条就多一个会被漏跑的东西)');
});

test('接线:勾对层不许用 cryptogame 那把 UTC+8 的尺子归日', () => {
  const src = readFileSync(join(__dirname, '..', 'src/lib/elitehubzReconcile.ts'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.doesNotMatch(code, /settleDateOf/, 'settleDateOf 是 UTC+8(cryptogame 口径)—— 差 8 小时,每天首尾两批注单永远对不上');
  assert.match(code, /dayKeyOf: ehDateKeyUtc/, '归日必须与拉取落库用的是同一个函数');
});

test('接线:判定层是纯的 —— 不许带 server-only / prisma(带了测试文件 import 会整个中止)', () => {
  for (const f of ['src/lib/providerReconcile.ts', 'src/lib/elitehubzReconcileSpec.ts']) {
    // 只看**代码行**:两个文件的注释里都写着「无 server-only」,整文件匹配会恒红(纪律 ②ʸ)
    const code = readFileSync(join(__dirname, '..', f), 'utf8')
      .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    assert.doesNotMatch(code, /server-only/, `${f} 不许带 server-only`);
    assert.doesNotMatch(code, /from '\.\/prisma'/, `${f} 不许引 prisma`);
  }
});
