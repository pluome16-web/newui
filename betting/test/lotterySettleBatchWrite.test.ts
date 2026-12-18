import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { EVENT_TYPES } from '../src/lib/eventTypes';

// 六合彩结算批内批量写入的接线守卫(战役「六合彩结算吞吐」T04 · PRD 2026-09-17 §3.3)。
// 口径本身(只对 RETURNING 的 id 汇总、锚不依赖返回顺序)在纯层 `lotterySettleBatchSpec`,
// 行为断言在 `test/lotterySettleBatchSpec.test.ts`;这里钉的是**接线**(纪律 ②⁗):
//   ① 批量事件出口复用单条出口的注册表校验与扇出判定,不另写一份;
//   ② `bet.settled` 的载荷只有一处构造,且它写出的每个键 schema 都认得;
//   ③ 结算与作废两条批量 SQL 都带租户、期次、「只改仍是待结算的行」三道条件并取回 id,
//      汇总只喂 RETURNING 回来的 id,且按取批顺序求锚;
//   ④ `settledAt` 不以裸 Date 进 SQL(落库值会随库的会话时区变,先例 `profileRefresh.ts` 差出过 +8h;
//     库会话时区为 UTC 时 E2E 抓不到这一形态 —— T04 证伪 F7 实测 —— 所以这一半只能由本条源码守卫钉)。

const read = (f: string) => readFileSync(f, 'utf8');
/** 滤掉注释行(守卫只认代码,注释里写着被扫的名字)。 */
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const ANALYTICS = 'src/lib/analyticsEvents.ts';
const LOTTERY = 'src/lib/lottery.ts';

test('① 批量出口 insertMany:走 assertPayload 校验、fanOutTargets 扇出,不另写一份', () => {
  const src = read(ANALYTICS);
  const body = code(regionFrom(src, 'async function insertMany(', '\nasync function insert(', '批量出口守卫'));
  assert.match(body, /for \(const e of events\) assertPayload\(e\.type, e\.payload\)/, '批量出口没有逐条过注册表校验(assertPayload)');
  assert.match(body, /fanOutTargets\(r\.type, r\.payload, subs\)/, '批量出口没按取回行自己的类型与载荷调 fanOutTargets 扇出');
  assert.match(body, /const subs = listSubscribers\(\)/, '批量出口的订阅者不是注册表(listSubscribers)');
  assert.doesNotMatch(body, /\.payload\.parse\(/, '批量出口另写了一份 schema 校验 —— 必须调 assertPayload');
  assert.doesNotMatch(body, /subscribersFor\(|lotteryPerBet|isLotteryPerBetEvent/, '批量出口另写了一份扇出判定 —— 必须只调 fanOutTargets');
  // 校验只有一份:整个文件里 `.payload.parse(` 只许出现在 assertPayload 里
  const parses = code(src).match(/\.payload\.parse\(/g) ?? [];
  assert.equal(parses.length, 1, `注册表校验应只有 assertPayload 一处,实 ${parses.length} 处`);
  const assertBody = code(regionFrom(src, 'function assertPayload(', '\n}', 'assertPayload 守卫'));
  assert.match(assertBody, /EVENT_TYPES\[type\]\.payload\.parse\(payload\)/, 'assertPayload 不再过注册表 schema');
  // 三个出口都调它(逐处各一条,纪律 ②⁷)
  assert.match(code(regionFrom(src, '\nasync function insert(', 'export async function emitForBackfill', '单条出口守卫')), /assertPayload\(type, payload\)/, '单条出口 insert 不再调 assertPayload');
  assert.match(code(regionFrom(src, 'export async function emitForBackfill', 'export interface BetSettledInput', '补发出口守卫')), /assertPayload\(p\.type, p\.payload\)/, '补发出口 emitForBackfill 不再调 assertPayload');
});

test('② bet.settled 载荷只有 betSettledPayload 一处构造,单条与批量都用它,写出的键 schema 都认得', () => {
  const src = read(ANALYTICS);
  const builder = regionFrom(src, 'function betSettledPayload(', '\n}\n', '载荷构造守卫');
  const keys = [...builder.matchAll(/^ {4}(?:\.\.\.\(p\.roundId \? \{ )?(\w+):/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 9, `前置:只从 betSettledPayload 读出 ${keys.length} 个键 —— 解析口径过期了`);
  const shape = (EVENT_TYPES['bet.settled'].payload as unknown as { shape: Record<string, unknown> }).shape;
  const unknown = keys.filter((k) => !(k in shape));
  assert.deepEqual(unknown, [], `betSettledPayload 写了 schema 不认的键(每次结算都会在事务里抛):${unknown.join(', ')}`);
  const single = code(regionFrom(src, '  betSettled(client: Client', '\n  },', '单条 helper 守卫'));
  assert.match(single, /insert\(client, p\.tenantId, p\.userId, 'bet\.settled', betSettledPayload\(p\)\)/, '单条 betSettled 不再用 betSettledPayload');
  const many = code(regionFrom(src, 'export function betSettledMany(', '\n}', '批量 helper 守卫'));
  assert.match(many, /insertMany\(client,/, 'betSettledMany 不走批量出口 insertMany');
  assert.match(many, /payload: betSettledPayload\(p\)/, 'betSettledMany 另写了一份载荷');
  // 全文件只有两处提到 'bet.settled' 这个型名:单条 helper 的 insert 与批量 helper 的 type —— 第三处就是又拼了一份载荷
  const mentions = code(src).match(/'bet\.settled'/g) ?? [];
  assert.equal(mentions.length, 2, `analyticsEvents.ts 里 'bet.settled' 应恰好出现 2 处(单条 + 批量),实 ${mentions.length} 处 —— 别处又拼了一份载荷?`);
});

test('② 接线:六合彩结算批用批量出口且传事务客户端,不再逐注单条发', () => {
  const body = code(regionFrom(read(LOTTERY), 'export async function settleDraw(', '\nasync function finalizeDraw(', 'settleDraw 事件守卫'));
  assert.match(body, /await betSettledMany\(tx, settledBets\.map\(/, '结算批没用批量出口 betSettledMany(tx, …) —— 事件必须与结算同事务、只对本次结掉的注单发');
  assert.doesNotMatch(body, /AnalyticsEvents\.betSettled\(/, '结算批又逐注单条发事件了(每注一次往返)');
});

test('③ 结算批:一条 UPDATE 带租户 / 期次 / 仍待结算三道条件并取回 id,汇总只喂 RETURNING 的 id', () => {
  const body = code(regionFrom(read(LOTTERY), 'export async function settleDraw(', '\nasync function finalizeDraw(', 'settleDraw 抢占守卫'));
  const sql = regionFrom(body, 'const updated = await tx.$queryRaw', 'RETURNING b."id"`', '结算批 SQL 守卫');
  assert.match(sql, /UPDATE "LotteryBet"/, '结算批 SQL 改的不是 LotteryBet');
  assert.match(sql, /b\."tenantId" = \$\{tenantId\}/, '结算批 SQL 没带租户条件 —— 两个租户同时结算会串');
  assert.match(sql, /b\."drawId" = \$\{drawId\}/, '结算批 SQL 没带期次条件');
  assert.match(sql, /b\."status" = 'PENDING'/, '结算批 SQL 没带「只改仍是待结算的行」—— 已被处理的注单会再入一次账');
  assert.match(sql, /::bigint\[\]/, '派彩额没以 bigint[] 在库里转型');
  assert.match(body, /aggregateSettledBatch\(judged, updated\.map\(\(r\) => r\.id\)\)/,
    '汇总没按「取批顺序 judged + RETURNING 回来的 id」算 —— 喂整批会给别人改掉的注单入账,喂 RETURNING 顺序会让锚随返回顺序漂');
  assert.doesNotMatch(body, /tx\.lotteryBet\.updateMany\(/, '结算批又回到逐注 updateMany 了');
});

test('③ 作废批:同形 —— 一条 UPDATE 三道条件 + RETURNING,退款只对取回的 id', () => {
  const body = code(regionFrom(read(LOTTERY), 'export async function voidDraw(', 'export async function runLotteryTick(', 'voidDraw 抢占守卫'));
  const sql = regionFrom(body, 'const voided = await tx.$queryRaw', 'RETURNING "id"`', '作废批 SQL 守卫');
  assert.match(sql, /"tenantId" = \$\{tenantId\}/, '作废批 SQL 没带租户条件');
  assert.match(sql, /"drawId" = \$\{drawId\}/, '作废批 SQL 没带期次条件');
  assert.match(sql, /"status" = 'PENDING'/, '作废批 SQL 没带「只改仍是待结算的行」—— 已退过的注单会再退一次');
  assert.match(body, /aggregateVoidBatch\(batch, voided\.map\(\(r\) => r\.id\)\)/, '作废退款没按「取批顺序 + RETURNING 回来的 id」汇总');
  assert.doesNotMatch(body, /tx\.lotteryBet\.updateMany\(\{ where: \{ id: b\.id/, '作废批又回到逐注 updateMany 了');
});

test('④ settledAt 不以裸 Date 进 SQL:按 UTC 串在库里转型(两处各一条)', () => {
  const src = read(LOTTERY);
  const settle = code(regionFrom(src, 'export async function settleDraw(', '\nasync function finalizeDraw(', 'settleDraw 时间守卫'));
  assert.match(settle, /const settledAtUtc = now\.toISOString\(\)/, '结算批的 settledAt 没按 ISO 串传');
  assert.match(settle, /"settledAt" = \(\$\{settledAtUtc\}::timestamptz AT TIME ZONE 'UTC'\)/, '结算批 SQL 的 settledAt 没按 UTC 转型 —— 裸 Date 落库的值取决于库的会话时区(先例差出过 +8h)');
  const vd = code(regionFrom(src, 'export async function voidDraw(', 'export async function runLotteryTick(', 'voidDraw 时间守卫'));
  assert.match(vd, /const voidedAtUtc = now\.toISOString\(\)/, '作废批的 settledAt 没按 ISO 串传');
  assert.match(vd, /"settledAt" = \(\$\{voidedAtUtc\}::timestamptz AT TIME ZONE 'UTC'\)/, '作废批 SQL 的 settledAt 没按 UTC 转型');
});
