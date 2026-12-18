import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { floatStream, floatsFromHmac } from '../src/lib/provablyFair';
import {
  wheelRtpBps, drawWheel, wheelStakeCents, wheelMaxPayoutCents, wheelParamsSchema, sectorOf, wheelPaytable,
  WHEEL_TIER_IDS, type WheelTierId,
} from '../src/games/minigames/luckywheel';
import { rollChohan, chohanRtpBps, isChohanStake, chohanParamsSchema, dieOf } from '../src/games/minigames/chohan';
import { minigameEnabled, enabledMinigames, MINIGAMES } from '../src/lib/minigameConfig';
import { MONEY_GATE_PATHS } from '../src/lib/configAudit';
import { regionFrom } from './sliceAt';

// 营销小游戏(幸运转盘 · 猜单双)的纯层与结构守卫。PRD `docs/prd/2026-09-19-minigames-wheel-chohan.md`。

function read(p: string): string {
  return readFileSync(p, 'utf8');
}
/** 去注释(块注释先剥,理由见 checkinSwitch.test.ts 的同名函数)。 */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');
}

// ── 随机数扩展 ─────────────────────────────────────────────────────────────

test('floatStream:第 0 块与 floatsFromHmac 逐位相等(现有游戏的复算一个字不动)', () => {
  const s = 'a'.repeat(64);
  const base = floatsFromHmac(s, 'client', 7);
  assert.equal(base.length, 8);
  assert.deepEqual(floatStream(s, 'client', 7, 8), base);
  assert.deepEqual(floatStream(s, 'client', 7, 2), base.slice(0, 2));
  const fifty = floatStream(s, 'client', 7, 50);
  assert.equal(fifty.length, 50);
  assert.deepEqual(fifty.slice(0, 8), base);
  // 第 1 块不是第 0 块的重复
  assert.notDeepEqual(fifty.slice(8, 16), base);
  for (const f of fifty) assert.ok(f >= 0 && f < 1);
});

// ── 幸运转盘 ───────────────────────────────────────────────────────────────

test('转盘:三档理论返还率 ≈ 90.5%(原工程 LuckyWheelPaytable v1)', () => {
  assert.equal(wheelRtpBps('silver'), 9055);
  assert.equal(wheelRtpBps('gold'), 9054);
  assert.equal(wheelRtpBps('star'), 9050);
  assert.equal(wheelPaytable().weights.reduce((a, b) => a + b, 0), 10000);
});

test('转盘:每一抽都有奖,注额与最坏派彩按整数分算', () => {
  for (const id of WHEEL_TIER_IDS) {
    for (const p of wheelPaytable().tiers[id].prizesCents) assert.ok(p > 0n, `${id} 有零奖扇区`);
  }
  assert.equal(wheelStakeCents({ tier: 'star', times: 50 }), 200_000n); // $2,000
  assert.equal(wheelMaxPayoutCents({ tier: 'star', times: 50 }), 9_444_400n); // 50 × $1,888.88
  assert.equal(wheelStakeCents({ tier: 'gold', times: 10 }), 12_800n);
});

test('转盘:参数只收三档 × 1/10/50', () => {
  assert.ok(wheelParamsSchema.safeParse({ tier: 'gold', times: 10 }).success);
  assert.ok(!wheelParamsSchema.safeParse({ tier: 'gold', times: 5 }).success);
  assert.ok(!wheelParamsSchema.safeParse({ tier: 'diamond', times: 1 }).success);
  assert.ok(!wheelParamsSchema.safeParse({ tier: 'gold', times: 1, extra: 1 }).success, '.strict() 被拿掉了');
});

test('转盘:扇区落点按累计权重', () => {
  const w = wheelPaytable().weights;
  assert.equal(sectorOf(0, w), 0);
  assert.equal(sectorOf(0.3199, w), 0);
  assert.equal(sectorOf(0.32, w), 1);
  assert.equal(sectorOf(0.9999, w), 9);
});

test('转盘:长程实际返还率落在理论值附近(每档 20 万抽)', () => {
  const seed = 'b'.repeat(64);
  for (const tier of WHEEL_TIER_IDS as readonly WheelTierId[]) {
    let stake = 0n;
    let paid = 0n;
    for (let n = 0; n < 4000; n++) {
      const { payoutCents } = drawWheel(floatStream(seed, `c-${tier}`, n, 50), { tier, times: 50 });
      stake += wheelStakeCents({ tier, times: 50 });
      paid += payoutCents;
    }
    const bps = Number((paid * 10000n) / stake);
    // 高奖扇区方差大,容差放宽到 ±3 个百分点;这条守的是「落点没有系统性偏差」,不是精确值
    assert.ok(Math.abs(bps - wheelRtpBps(tier)) < 300, `${tier} 实际 ${bps} 偏离理论 ${wheelRtpBps(tier)}`);
  }
});

// ── 猜单双 ─────────────────────────────────────────────────────────────────

test('猜单双:返还率 97.5%,只收五档筹码,赔率 1.95 含本金', () => {
  assert.equal(chohanRtpBps(), 9750);
  for (const c of [100n, 500n, 1000n, 2000n, 5000n]) assert.ok(isChohanStake(c));
  for (const c of [0n, 200n, 5001n, 10_000n]) assert.ok(!isChohanStake(c));
  const win = rollChohan([0, 0.2], { side: 'even' }, 1000n); // 骰 1 + 2 = 3 → 单
  assert.deepEqual(win.result, { dice: [1, 2], sum: 3, parity: 'odd', win: false });
  assert.equal(win.payoutCents, 0n);
  const hit = rollChohan([0, 0.2], { side: 'odd' }, 1000n);
  assert.equal(hit.payoutCents, 1950n);
  assert.ok(!chohanParamsSchema.safeParse({ side: 'big' }).success);
});

test('猜单双:骰点均匀、单双各半(长程)', () => {
  const seed = 'c'.repeat(64);
  const faces = [0, 0, 0, 0, 0, 0];
  let even = 0;
  const N = 60000;
  for (let n = 0; n < N; n++) {
    const [a, b] = floatStream(seed, 'x', n, 2);
    faces[dieOf(a) - 1]++;
    const r = rollChohan([a, b], { side: 'even' }, 100n);
    if (r.result.parity === 'even') even++;
  }
  for (const f of faces) assert.ok(Math.abs(f / N - 1 / 6) < 0.01, `骰面分布偏 ${faces}`);
  assert.ok(Math.abs(even / N - 0.5) < 0.01);
});

// ── 开关 ───────────────────────────────────────────────────────────────────

test('开关:未配 = 关,只认 === true', () => {
  assert.equal(minigameEnabled({}, 'luckywheel'), false);
  assert.equal(minigameEnabled(null, 'chohan'), false);
  assert.equal(minigameEnabled({ minigames: { luckywheel: 'true' } }, 'luckywheel'), false);
  assert.equal(minigameEnabled({ minigames: { luckywheel: true } }, 'luckywheel'), true);
  assert.equal(minigameEnabled({ minigames: { luckywheel: true } }, 'chohan'), false);
  assert.equal(minigameEnabled({ minigames: { palacegrid: true } }, 'palacegrid'), false, '名录外的游戏码不许开');
  assert.deepEqual(enabledMinigames({ minigames: { chohan: true } }).map((m) => m.code), ['chohan']);
  assert.deepEqual(MINIGAMES.map((m) => m.code), ['luckywheel', 'chohan']);
});

test('开关:两条路径登记为资金闸(审计按「谁动过资金闸」查得到)', () => {
  assert.ok(MONEY_GATE_PATHS.includes('minigames.luckywheel'));
  assert.ok(MONEY_GATE_PATHS.includes('minigames.chohan'));
});

test('开关:租户配置接口的 zod 收 minigames 块,且真的写进 config', () => {
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  assert.match(route, /minigames: z\.object\(\{ luckywheel: z\.boolean\(\)\.optional\(\), chohan: z\.boolean\(\)\.optional\(\) \}\)\.strict\(\)/);
  assert.match(route, /cfg\.minigames = /, 'zod 收了但没写进 config —— 假配置面的另一半');
});

test('开关:下注引擎开头读它(关着拒绝)', () => {
  const eng = code(read('src/games/minigames/engine.ts'));
  const body = regionFrom(eng, 'export async function playMinigame', 'withTxRetry', '小游戏引擎开关');
  assert.match(body, /if \(!minigameEnabled\(tenant\.config, p\.game\)\) throw new MinigameError/);
});

// ── 结构:不进营销 ─────────────────────────────────────────────────────────

test('小游戏引擎不许写 GameRound、不许推进打码 / VIP 经验、不许发 bet.settled', () => {
  const eng = code(read('src/games/minigames/engine.ts'));
  assert.ok(eng.length > 2000, '引擎文件读空了 —— 守卫在空转');
  assert.match(eng, /tx\.miniGameRound\.create\(/, '锚点丢了:引擎不再写 MiniGameRound?');
  for (const [re, what] of [
    [/gameRound\.(create|upsert|createMany)/, '写 GameRound'],
    [/recordWagering/, '推进打码'],
    [/vipXp|wageredPoints/, '累加 VIP 经验 / 流水'],
    [/betSettled|bet\.settled/, '发 bet.settled'],
    [/materializeVipLevel/, 'VIP 升级'],
  ] as const) {
    assert.doesNotMatch(eng, re, `小游戏引擎出现了「${what}」—— PO 定小游戏下注全都不计营销(PRD §3.1)`);
  }
  const route = code(read('src/app/api/minigames/[code]/play/route.ts'));
  assert.doesNotMatch(route, /materializeVipLevel|recordWagering|betSettled/, '下注接口出现了营销连带');
});

test('小游戏记账凭证带 minigame 标记,画像 / 评级 / 玩家价值报表据此排除', () => {
  const eng = code(read('src/games/minigames/engine.ts'));
  assert.match(eng, /const metadata = \{ game: p\.game, nonce, minigame: true \}/);
  // 逐个查询各钉一条:同一文件里有两处,合成「文件里出现过」的话删掉一处照样绿(证伪实撞)。
  const EXCL = /\(j\.metadata->>'minigame'\) IS DISTINCT FROM 'true'/;
  const pm = code(read('src/lib/profileMetrics.ts'));
  assert.match(regionFrom(pm, 'async function ledgerPivot', 'GROUP BY a."userId"', '画像终身账本'), EXCL, '画像终身价值(ledgerPivot)没排除小游戏');
  assert.match(regionFrom(pm, 'if (need.has(`turnover:${window}`))', 'GROUP BY 1', '画像窗口流水'), EXCL, '画像 30/90 天流水没排除小游戏');
  const tr = code(read('src/lib/tenantReports.ts'));
  assert.match(regionFrom(tr, 'async function ledgerByUser', 'GROUP BY a."userId"', '玩家价值账本'), EXCL, '玩家价值报表没排除小游戏');
  assert.match(code(read('src/lib/scoringMetrics.ts')), /\(j\.metadata->>'minigame'\) IS NOT DISTINCT FROM 'true' AS mg/);
  const sm = code(read('src/lib/scoringMetrics.ts'));
  assert.match(sm, /jtype IN \('BET', 'PAYOUT'\) AND NOT mg/, '评级 30 天输赢没排除小游戏');
  assert.match(sm, /amount > 0 AND jtype <> 'DEPOSIT' AND NOT mg/, '评级 30 天非充值入账没排除小游戏派彩');
});

test('画像 / 评级 / 玩家价值报表的活跃侧计入小游戏(逐文件各一条)', () => {
  // 各钉一处:合成「至少一处」的话删掉一处照样绿(纪律 ②⁷)
  assert.match(code(read('src/lib/profileMetrics.ts')), /FROM "MiniGameRound" WHERE "tenantId" = \$\{tenantId\} AND "userId" = ANY/);
  assert.match(code(read('src/lib/scoringMetrics.ts')), /FROM "MiniGameRound"\s+WHERE "tenantId" = \$\{tenantId\} AND "userId" = ANY/);
  assert.match(code(read('src/lib/tenantReports.ts')), /MAX\("createdAt"\) FROM "MiniGameRound" WHERE "tenantId" = \$\{tenantId\}/);
});

// ── 结构:下注闸与通用引擎对齐 ────────────────────────────────────────────

/** 一段代码里调用了哪些「下注闸」函数。候选 = betGate 的全部导出 + 单笔上限 + 租户停用 + 资金保护态。 */
function gatesCalled(src: string): string[] {
  const betGate = read('src/lib/betGate.ts');
  const candidates = new Set<string>(['overBetLimit', 'tenantSuspendedFresh', 'fundsHoldOf']);
  for (const m of betGate.matchAll(/export (?:async )?function (\w+)/g)) candidates.add(m[1]);
  return [...candidates].filter((f) => new RegExp(`\\b${f}\\(`).test(src)).sort();
}

test('下注闸:小游戏引擎调用的闸 = 通用引擎 playGame 调用的闸', () => {
  const play = regionFrom(code(read('src/games/engine.ts')), 'export async function playGame', null, '通用引擎');
  const mini = regionFrom(code(read('src/games/minigames/engine.ts')), 'export async function playMinigame', null, '小游戏引擎');
  const a = gatesCalled(play);
  const b = gatesCalled(mini);
  assert.ok(a.length >= 3, `通用引擎只识别出 ${a.length} 道闸 —— 守卫在空转`);
  assert.deepEqual(b, a, `给一边加了闸而另一边没跟上:通用引擎 ${a.join(',')} / 小游戏 ${b.join(',')}`);
});

// ── 结构:明细归档 ─────────────────────────────────────────────────────────

test('明细归档任务也清小游戏局(180 天),且登记了裸 SQL', () => {
  const sch = code(read('src/lib/scheduler.ts'));
  const body = regionFrom(sch, "key: 'detail-archive'", "return { cutoff", '明细归档');
  assert.match(body, /DELETE FROM "MiniGameRound" WHERE id IN/);
  assert.match(read('scripts/rawSqlTenantScopes.mjs'), /anchor: 'DELETE FROM "MiniGameRound" WHERE id IN'/);
});
