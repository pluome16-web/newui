import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { JOBS } from '../src/lib/scheduler';
import { PROVIDER_FIELDS, OUTBOUND_CLASS } from '../src/lib/providerIntegrationSpec';
import { CROSS_TENANT_SWEEPS } from '../src/lib/crossTenantSweeps';
import { mapEhRounds, isTerminalStatus, ehSettleDay } from '../src/lib/elitehubzOrders';
import { ehDateKeyUtc, BETDATA_MAX_PAGES } from '../src/integrations/elitehubz/betdata';

// EliteHubz 注单拉取(T12)的纯层守卫。**行为断言在 `scripts/e2e-elitehubz-betdata.ts`**
// (自建 mock 对手盘,不打对方真实接口);这里只钉三样东西:
//  ① 映射口径 —— 喂对方文档里的响应形状,不喂自己想的形状(教训 L-07);
//  ② 降级判据三向 —— 该黄的黄、**正常的不许黄**;红那一向由任务体抛错承担,见下方注释;
//  ③ 接线 —— 任务、出站分类、跨租户登记、字段登记都在,少一处就红(纯函数守卫不覆盖接线,纪律 ②⁗)。

const JOB = 'elitehubz-betdata-pull';
const degraded = (s: unknown) => DEGRADED_OF[JOB]?.(s) ?? null;

/** 一轮「什么问题都没有」的 summary —— 每条用例在它上面只改自己那一格。 */
const cleanRound = (over: Record<string, unknown> = {}) => ({
  ingest: {
    fetched: 12, pages: 1, stored: 12, updated: 0, unknownPlayer: 0, malformed: 0, missingBetTxn: 0,
    tamperCount: 0, nonTerminal: 0, dayFallback: 0, residualTenThousandths: 0, giftCents: '0',
    base: { url: 'https://x', field: 'apiUrl' }, window: { from: '2026-09-05', to: '2026-09-05' },
    ...over,
  },
  pruned: { deleted: 3, cutoff: '2026-03-09T00:00:00.000Z' },
});

// ── ① 映射口径 ───────────────────────────────────────────────────────────────

test('映射:一条 = 一局;payout = Win + JackpotWin,Gift 不并进去', () => {
  const m = mapEhRounds([{
    GameRoundId: 'g1', PlayerCode: 'p1', GameCode: 'JILI_A', Status: 'Complete',
    Date: '2026-09-05T03:00:00Z', SettleDate: '2026-09-05T03:05:00Z',
    Bet: '10.0000', Win: '3.0000', JackpotWin: '2.5000', Gift: '1.0000',
    Transactions: [{ TransactionId: 't-bet', Type: 1, Amount: '10.0000' }, { TransactionId: 't-win', Type: 2 }],
  }]);
  assert.equal(m.rounds.length, 1);
  assert.equal(m.rounds[0].betAmount, 1000n);
  // Gift 并进 payout 的话这里会是 650n —— 那会让「对方派了多少」与我方派彩流水永远差一截,
  // 而差的原因在页面上看不出来。
  assert.equal(m.rounds[0].payout, 550n, 'payout 只含 Win + JackpotWin');
  assert.equal(m.rounds[0].giftCents, 100n, 'Gift 单列');
  assert.equal(m.rounds[0].betTxnId, 't-bet', '首笔 Bet(Type=1)的交易号');
});

test('映射:四位小数按 P-10 折成整分,尾差带出来(不是悄悄截断)', () => {
  const m = mapEhRounds([{
    GameRoundId: 'g2', PlayerCode: 'p', Status: 'Complete', SettleDate: '2026-09-05T00:00:00Z', Bet: '12.3456',
  }]);
  assert.equal(m.rounds[0].betAmount, 1235n, '12.3456 → 1235 分(四舍五入)');
  assert.notEqual(m.rounds[0].residualTenThousandths, 0, '尾差非零且被带出来');
});

test('映射:缺局号 / 金额认不出 → 不落行且计 malformed(静默丢弃是最坏形态)', () => {
  const m = mapEhRounds([
    { PlayerCode: 'p', Bet: '1.00', SettleDate: '2026-09-05T00:00:00Z' },          // 没有 GameRoundId
    { GameRoundId: 'g3', PlayerCode: 'p', Bet: '12.34567', SettleDate: '2026-09-05T00:00:00Z' }, // 五位小数,ehToCents 拒
    { GameRoundId: 'g4', PlayerCode: 'p', Bet: '1.00', SettleDate: '2026-09-05T00:00:00Z' },
  ]);
  assert.equal(m.malformed, 2);
  assert.deepEqual(m.rounds.map((r) => r.orderId), ['g4']);
});

test('映射:局内一笔带交易号的都没有 → 仍落行,但计 missingBetTxn(勾对连不回我方流水)', () => {
  const m = mapEhRounds([
    { GameRoundId: 'g5', PlayerCode: 'p', Bet: '1.00', SettleDate: '2026-09-05T00:00:00Z', Transactions: [] },
  ]);
  assert.equal(m.missingBetTxn, 1);
  assert.equal(m.rounds.length, 1, '局级金额才是第二份账的主体 —— 不能因为没交易号就整局丢掉');
  assert.equal(m.rounds[0].betTxnId, '');
});

test('映射:对方没给 Type 时退回用第一笔有交易号的交易(写死 Type=1 会让整批落空)', () => {
  const m = mapEhRounds([{
    GameRoundId: 'g6', PlayerCode: 'p', Bet: '1.00', SettleDate: '2026-09-05T00:00:00Z',
    Transactions: [{ TransactionId: 'first' }, { TransactionId: 'second' }],
  }]);
  assert.equal(m.rounds[0].betTxnId, 'first');
  assert.equal(m.missingBetTxn, 0);
});

test('终态判定:认得出的终态才冻结,**认不出的一律当非终态**(fail-safe 方向)', () => {
  assert.equal(isTerminalStatus('Complete'), true);
  assert.equal(isTerminalStatus('cancel'), true);
  assert.equal(isTerminalStatus('Ongoing'), false);
  // 对方哪天加一个我方不认识的在途状态,不能给它盖上「历史已定」的章 ——
  // 盖了之后它一结束就是一条假的「对方篡改」,而假警报会让整页没人看。
  assert.equal(isTerminalStatus('SomeNewInFlightStatus'), false);
  assert.equal(isTerminalStatus(null), false);
});

test('归日:GMT+0 自然日(P-11),不是服务器本地日', () => {
  // UTC 23:30 与次日 UTC 00:30 必须分属两天;按本地时区切的话(东八区)前者会被并到次日
  assert.equal(ehDateKeyUtc(ehSettleDay(new Date('2026-09-05T23:30:00Z'))), '2026-09-05');
  assert.equal(ehDateKeyUtc(ehSettleDay(new Date('2026-09-06T00:30:00Z'))), '2026-09-06');
});

// ── ② 降级判据:三向 ─────────────────────────────────────────────────────────
//
// **红那一向不在这张表里**:拉取失败由 `runEhBetdataPull` 抛出去,调度器写 `ok: false`
// (`cronSpec.classifyCron` 渲成红灯),行为断言在 E2E 第 ⑧ 条。
// 这里守的是「没抛、但没干成」的那半 —— 也就是 `cryptogame-order-pull` 当年恒绿的那半。

test('降级 · 不许黄:正常一轮返回 null', () => {
  assert.equal(degraded(cleanRound()), null);
});

test('降级 · 不许黄:未配置(skipped)/ 在途局 / 归日退回 —— 三种常态都不标黄', () => {
  assert.equal(degraded({ skipped: 'not_configured' }), null, '没接这家的实例上这一行必须安静');
  assert.equal(degraded(cleanRound({ nonTerminal: 7 })), null, '拉前一日时对方还没结的局是常态');
  assert.equal(degraded(cleanRound({ dayFallback: 4 })), null, '对方没给 SettleDate 时的归日退回,只计数');
  assert.equal(degraded(cleanRound({ updated: 5 })), null, '在途局后来结清并被更新,是正常路径');
});

test('降级 · 要黄:unknownPlayer > 0(那些局没落库,第二份账缺一块)', () => {
  const d = degraded(cleanRound({ unknownPlayer: 3 }));
  assert.ok(d, 'unknownPlayer 非零必须标黄');
  assert.match(d!, /3 局/, '说得出有几局');
  assert.match(d!, /查无此人/, '说得出是什么问题');
  assert.match(d!, /没有落库/, '说得出后果 —— 否则运营不知道该不该管');
});

test('降级 · 要黄:tamperCount > 0(对方改了已结清的历史)', () => {
  const d = degraded(cleanRound({ tamperCount: 2 }));
  assert.ok(d);
  assert.match(d!, /2 局/);
  assert.match(d!, /没有覆盖/, '要说明我方没被覆盖,否则运营会以为账已经被改了');
});

test('降级 · 要黄:malformed / missingBetTxn / 保留期清理失败', () => {
  assert.match(degraded(cleanRound({ malformed: 1 }))!, /丢弃/);
  assert.match(degraded(cleanRound({ missingBetTxn: 9 }))!, /Transactions/, '要指出去核对方哪一层');
  const pruneErr = degraded({ ...cleanRound(), pruned: { error: '连不上库' } });
  assert.match(pruneErr!, /保留期清理失败/);
  assert.match(pruneErr!, /连不上库/, '首例原因要带出来');
});

test('降级 · 多个问题同时出现时都要说出来(不是只报第一个)', () => {
  const d = degraded(cleanRound({ unknownPlayer: 1, tamperCount: 1 }));
  assert.match(d!, /查无此人/);
  assert.match(d!, /没有覆盖/);
});

// ── ③ 接线 ───────────────────────────────────────────────────────────────────

test('接线:调度器里真有这条任务,且挂在 elitehubz 名下、每日一次', () => {
  const job = JOBS.find((j) => j.key === JOB);
  assert.ok(job, `scheduler.ts 里没有 ${JOB} —— 判据表在空转`);
  assert.equal(job!.provider, 'elitehubz', '没挂 provider 的话出站分流看不到它');
  assert.equal(job!.intervalMs, 24 * 3_600_000, '每日一次(拉前一日)');
});

test('接线:出站分类归**结清侧** —— 供应商被关掉时这条任务照跑', () => {
  const cls = OUTBOUND_CLASS.elitehubz?.[JOB];
  assert.ok(cls, `${JOB} 没在 OUTBOUND_CLASS.elitehubz 登记`);
  // 归成 play 的后果:运营关掉这家的那几天,第二份账断档,而那几天正是最需要对平的
  assert.equal(cls!.side, 'settle');
});

test('接线:两处跨租户查询都登记在 crossTenantSweeps(逐处各一条,不合并)', () => {
  const mine = CROSS_TENANT_SWEEPS.filter((s) => s.file === 'src/lib/elitehubzOrders.ts');
  // 「至少登记了一条」不等于「每一处都登记了」—— 合并成 some 的话删掉其中一处照样绿(纪律 ②⁷)
  assert.ok(mine.some((s) => s.symbol === 'existingEhOrders'), '拉取那一处没登记');
  assert.ok(mine.some((s) => s.symbol === 'pruneEhOrders'), '保留期清理那一处没登记');
  for (const s of mine) assert.ok(s.reason.length > 30, `${s.symbol} 的理由太短`);
});

test('接线:后台有「报表接口地址」这一格,选填、非密钥、不是从 env 迁来的', () => {
  const f = PROVIDER_FIELDS.elitehubz.find((x) => x.key === 'platformApiUrl');
  assert.ok(f, '后台没有这一格 = 运营改不了基地址,而我方手上根本没有对方的报表地址');
  assert.equal(f!.required, false, '必填的话没配这一项整家 EliteHubz 会被判未配置,玩家连游戏都开不了');
  assert.equal(f!.secret, false);
  assert.equal(f!.legacyEnv, null, '它不是从 env 迁来的 —— 写一个假 env 名会被自愈导入当真键去读');
  assert.match(f!.hint!, /留空/, 'hint 要说清留空会怎样');
});

test('金额路径零浮点:两个新文件里没有 parseFloat / Number(', () => {
  // 先剥注释再扫 —— 文件里那句「不许出现 Number(」本身会命中,
  // 扫全仓的守卫要排除自己,这一条同理(纪律 ②ʸ 的配套)。
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  for (const f of ['src/lib/elitehubzOrders.ts', 'src/integrations/elitehubz/betdata.ts']) {
    const src = strip(readFileSync(f, 'utf8'));
    assert.ok(src.length > 500, `${f} 剥完注释只剩 ${src.length} 字 —— 扫描面塌了`);
    assert.equal(/parseFloat/.test(src), false, `${f} 出现了 parseFloat`);
    assert.equal(/[^.\w]Number\(/.test(src), false, `${f} 出现了 Number( —— 金额一律 BigInt 最小单位`);
  }
});

test('翻页护栏还在(对方 TotalCount 异常时不能把我方打穿)', () => {
  assert.ok(BETDATA_MAX_PAGES > 0 && BETDATA_MAX_PAGES <= 100, '上限要有,且不能大到形同虚设');
});
