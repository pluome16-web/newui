import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FAN_OUT_SAMPLES, LOTTERY_PER_BET_SQL, fanOutExclusionSql, fanOutTargets, isLotteryPerBetEvent,
  lotteryPerBetDeclarationError, receives, type FanOutSubscriber,
} from '../src/lib/dispatchFanOutSpec';
import { listSubscribers, registerSubscriber } from '../src/lib/promoDispatch';
import { ensurePromoSubscribers } from '../src/lib/promoSubscribers';
import { repoFiles } from './scanFiles';
import { fnBody, regionFrom } from './sliceAt';

// 事件投递的扇出按订阅者声明判定(战役「六合彩结算吞吐」T03 · PRD 2026-09-17 §3.2 · D-283)。
//
// 一期六合彩几万张注单,每张结算发一条 `bet.settled`(载荷 `result.drawId` 存在 = 彩票逐注事件)。
// `rebate-accrual` 收到它只会跳过,所以它声明「不收」,写入端 / 补发写入端 / 补漏 / 深回填
// 四处都不再给它写这类投递行。本文件钉三样:
//   ① 判定本身(同一组样例;真库那一半在 `scripts/e2e-backfill.ts`,两边喂的是同一个 `FAN_OUT_SAMPLES`);
//   ② 注册闸 —— 订阅了 `bet.settled` 的不声明就注册不上;
//   ③ 接线 —— 四处出口**逐处各钉一条**(合成「至少一处调了」的话,改回全量扇出的那一处照样绿)。

/** 剥掉注释再扫:注释里解释旧写法很正常,不能让留痕触发守卫。 */
const code = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
const read = (f: string): string => readFileSync(f, 'utf8');

// ── ① 判定 ────────────────────────────────────────────────────────────────

test('样例:每条的 TS 判定等于登记的结论', () => {
  // 前置:样例必须覆盖任务单点名的六种形态,少一种这条守卫就在挑好判的验
  const labels = FAN_OUT_SAMPLES.map((s) => s.label);
  for (const must of ['彩票逐注', '非彩票 bet.settled(自研)', 'round.settled 带 drawId 也不算', 'lottery.settled(整期事件)', 'result 为 null', 'result 里没有 drawId']) {
    assert.ok(labels.includes(must), `样例里缺「${must}」这一形态`);
  }
  assert.ok(FAN_OUT_SAMPLES.some((s) => s.lotteryPerBet) && FAN_OUT_SAMPLES.some((s) => !s.lotteryPerBet), '样例两个方向都要有');
  for (const s of FAN_OUT_SAMPLES) {
    assert.equal(isLotteryPerBetEvent(s.type, s.payload), s.lotteryPerBet, `样例「${s.label}」:TS 判定与登记的结论不一致`);
  }
});

test('扇出:声明不收的订阅者拿不到彩票逐注事件,别的事件照收', () => {
  const skip: FanOutSubscriber = { name: 'skip-sub', events: ['bet.settled', 'lottery.settled'], lotteryPerBet: 'skip' };
  const take: FanOutSubscriber = { name: 'take-sub', events: ['bet.settled'], lotteryPerBet: 'receive' };
  const other: FanOutSubscriber = { name: 'dep-sub', events: ['deposit.credited'] };
  const legacy: FanOutSubscriber = { name: 'no-decl', events: ['bet.settled'] }; // 只可能来自测试后门
  const subs = [skip, take, other, legacy];
  const lottery = FAN_OUT_SAMPLES.find((s) => s.label === '彩票逐注')!;
  const inhouse = FAN_OUT_SAMPLES.find((s) => s.label === '非彩票 bet.settled(自研)')!;
  assert.deepEqual(fanOutTargets(lottery.type, lottery.payload, subs).map((s) => s.name), ['take-sub', 'no-decl'],
    '彩票逐注事件:声明不收的不给、声明收的给、没声明的按收(多写一行无害,少写一行是静默少发)');
  assert.deepEqual(fanOutTargets(inhouse.type, inhouse.payload, subs).map((s) => s.name), ['skip-sub', 'take-sub', 'no-decl'],
    '自研注单:声明不收彩票逐注的订阅者仍要收普通 bet.settled');
  assert.deepEqual(fanOutTargets('lottery.settled', { drawId: 'd' }, subs).map((s) => s.name), ['skip-sub'],
    '整期事件不受这条声明影响');
  assert.equal(receives(other, lottery.type, lottery.payload), false, '没订阅 bet.settled 的不收');
});

test('SQL 片段:声明不收 → 拼一段排除;声明收 → 空片段', () => {
  const skipSql = fanOutExclusionSql({ name: 's', events: ['bet.settled'], lotteryPerBet: 'skip' });
  assert.match(skipSql.sql, /^\s*AND NOT \(e\.type = \? AND COALESCE\(/, `排除片段形状变了:${skipSql.sql}`);
  assert.equal(skipSql.sql.includes(LOTTERY_PER_BET_SQL.sql), true, '排除片段必须就是那一份彩票逐注判定');
  assert.deepEqual(skipSql.values.slice(0, 1), ['bet.settled'], '片段按 bet.settled 判');
  assert.equal(fanOutExclusionSql({ name: 'r', events: ['bet.settled'], lotteryPerBet: 'receive' }).sql, '', '声明收的订阅者不许被排除');
  assert.equal(fanOutExclusionSql({ name: 'n', events: ['deposit.credited'] }).sql, '', '不涉及 bet.settled 的订阅者不许被排除');
  // COALESCE 是承重的:缺 drawId 时 jsonb_typeof 给 NULL,不收口的话 NOT(NULL) 会把普通注单也滤掉
  assert.match(LOTTERY_PER_BET_SQL.sql, /COALESCE\([\s\S]*, false\)\)$/, '彩票逐注判定的 SQL 必须用 COALESCE(…, false) 收口成严格布尔');
});

// ── ② 注册闸 ──────────────────────────────────────────────────────────────

test('声明校验:订阅 bet.settled 必须声明收 / 不收,报错点名订阅者', () => {
  assert.equal(lotteryPerBetDeclarationError({ name: 'a', events: ['bet.settled'], lotteryPerBet: 'receive' }), null);
  assert.equal(lotteryPerBetDeclarationError({ name: 'b', events: ['bet.settled'], lotteryPerBet: 'skip' }), null);
  assert.equal(lotteryPerBetDeclarationError({ name: 'c', events: ['lottery.settled'] }), null, '没订阅 bet.settled 的不必声明');
  assert.match(lotteryPerBetDeclarationError({ name: 'forgot-it', events: ['bet.settled'] }) ?? '', /订阅者 forgot-it .*必须声明 lotteryPerBet/);
  const bad = { name: 'typo-sub', events: ['bet.settled'], lotteryPerBet: 'yes' } as unknown as FanOutSubscriber;
  assert.match(lotteryPerBetDeclarationError(bad) ?? '', /订阅者 typo-sub/, '拼错的取值不算声明');
});

test('registerSubscriber:订阅了 bet.settled 却不声明 → 注册时抛,报错点名订阅者', () => {
  assert.throws(() => registerSubscriber({
    name: 't03-undeclared', events: ['bet.settled'], mode: 'batch', anchor: 'RewardGrant @@unique(tenantId, idempotencyKey)',
    timeoutMs: 1_000, handler: async () => {},
  }), /订阅者 t03-undeclared 订阅了 bet\.settled,必须声明 lotteryPerBet/,
  '注册闸没拦下「订阅了 bet.settled 却没声明 lotteryPerBet」的订阅者 —— registerSubscriber 里的声明校验被拆了');
  // 另一个方向:只订阅别的事件的,不声明也注册闸不拦这一条(这里用重名触发后面那道闸来证明走过了它)
  ensurePromoSubscribers();
  assert.throws(() => registerSubscriber({
    name: 'promo-progress-draw', events: ['lottery.settled'], mode: 'batch', anchor: 'x'.repeat(12),
    timeoutMs: 1_000, handler: async () => {},
  }), /订阅者重名/, '没订阅 bet.settled 的订阅者不该被声明闸拦下');
});

test('真实订阅者:promo-executor 声明收、rebate-accrual 声明不收,订阅 bet.settled 的全都声明了', () => {
  ensurePromoSubscribers();
  const subs = listSubscribers();
  const onBet = subs.filter((s) => s.events.includes('bet.settled'));
  assert.ok(onBet.length >= 2, `订阅 bet.settled 的只剩 ${onBet.length} 个 —— 这条守卫在空转`);
  for (const s of onBet) assert.equal(lotteryPerBetDeclarationError(s), null, `${s.name} 没声明`);
  assert.equal(subs.find((s) => s.name === 'promo-executor')?.lotteryPerBet, 'receive',
    'promo-executor 必须收彩票逐注事件(PO Q2′=A:彩票注单照旧计入投注类活动)');
  assert.equal(subs.find((s) => s.name === 'rebate-accrual')?.lotteryPerBet, 'skip',
    'rebate-accrual 必须声明不收(六合彩返水按期在 lottery.settled 里算)');
});

// ── ③ 接线:四处出口逐处各一条 ─────────────────────────────────────────────

const ANALYTICS = 'src/lib/analyticsEvents.ts';
const BACKFILL = 'src/lib/promoBackfill.ts';

test('出口①写入端 analyticsEvents.insert:按 fanOutTargets 扇出,不许按类型全量扇出', () => {
  const body = code(regionFrom(read(ANALYTICS), 'async function insert(', 'export async function emitForBackfill', '写入端守卫'));
  assert.match(body, /fanOutTargets\(type, payload, listSubscribers\(\)\)/, 'insert 不再调 fanOutTargets 扇出');
  assert.doesNotMatch(body, /subscribersFor\(/, 'insert 又按事件类型全量扇出了 —— 彩票逐注事件会给声明不收的订阅者写投递行');
});

test('出口②补发写入端 analyticsEvents.emitForBackfill:同一个判定', () => {
  const body = code(regionFrom(read(ANALYTICS), 'export async function emitForBackfill', 'export const AnalyticsEvents', '补发写入端守卫'));
  assert.match(body, /fanOutTargets\(p\.type, p\.payload, listSubscribers\(\)\)/, 'emitForBackfill 不再调 fanOutTargets 扇出');
  assert.doesNotMatch(body, /subscribersFor\(/, 'emitForBackfill 又按事件类型全量扇出了');
});

test('出口③补漏端 dispatchBackfillSweep:排除片段拼在「查缺投递行」那条 SQL 里,不在内存里过滤', () => {
  const body = code(fnBody(read(BACKFILL), 'dispatchBackfillSweep', '补漏端守卫'));
  assert.match(body, /\$queryRaw[^`]*`[^`]*NOT EXISTS[^`]*\$\{fanOutExclusionSql\(sub\)\}[^`]*LIMIT \$\{LIMIT_PER_TYPE\}`/,
    '补漏那条 SQL 里没有 fanOutExclusionSql(sub) —— 彩票逐注事件会被当成漏投补回来,并占满每轮 500 个名额');
  assert.doesNotMatch(body, /missing\s*\.\s*filter\(|\.filter\([^)]*isLotteryPerBetEvent|\.filter\([^)]*receives\(/,
    '补漏把排除挪到了查出来之后的内存过滤 —— 名额已经被占了');
});

test('出口④深回填 backfillSubscriberFrom:同一个排除片段', () => {
  const body = code(fnBody(read(BACKFILL), 'backfillSubscriberFrom', '深回填守卫'));
  assert.match(body, /\$queryRaw[^`]*`[^`]*NOT EXISTS[^`]*\$\{fanOutExclusionSql\(sub\)\}[^`]*ORDER BY e\."occurredAt" ASC`/,
    '深回填那条 SQL 里没有 fanOutExclusionSql(sub) —— 给返水重做一次深回填,彩票逐注投递行会原样回来');
  assert.doesNotMatch(body, /missing\s*\.\s*filter\(/, '深回填把排除挪到了内存过滤');
});

// ── 彩票逐注判定全仓只一份 ─────────────────────────────────────────────────

test('「这条是不是彩票逐注事件」全仓只有 dispatchFanOutSpec 一份,订阅者里的跳过调它', () => {
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/).filter((f) => f !== 'src/lib/dispatchFanOutSpec.ts');
  assert.ok(files.includes('src/lib/promoSubscribers.ts') && files.length > 200, `扫描面塌了(${files.length} 个文件)`);
  const hits: string[] = [];
  for (const f of files) {
    code(read(f)).split('\n').forEach((line, i) => {
      if (/\bresult\b[^\n;]*?(?:\?\.|\.)drawId\b/.test(line)
        || /\bresult\b[^\n;]*\[\s*['"]drawId['"]\s*\]/.test(line)
        || /['"]result['"]\s*->>?/.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  const subs = code(read('src/lib/promoSubscribers.ts'));
  subs.split('\n').forEach((line, i) => {
    if (/\?\.drawId\b/.test(line)) hits.push(`src/lib/promoSubscribers.ts:${i + 1}: ${line.trim()}`);
  });
  assert.deepEqual([...new Set(hits)], [], `有人另写了一份彩票逐注判定 —— 与扇出那份口径一漂,就是一边不写投递行、另一边照收:\n${[...new Set(hits)].join('\n')}`);
  const rebate = regionFrom(subs, "name: 'rebate-accrual'", "if (ev.type === 'bet.placed')", 'rebate-accrual 跳过守卫');
  assert.match(rebate, /isLotteryPerBetEvent\(ev\.type, ev\.payload\)\) return;/,
    'rebate-accrual 的彩票逐注跳过没调纯层(它兜的是上线前已写下的存量投递行,不许删)');
});
