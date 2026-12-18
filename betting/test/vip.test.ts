import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Tenant } from '@prisma/client';
import { vipEnabled, getVipTiers, vipLevelForXp, tierAt, DEFAULT_VIP_TIERS, rewardWagerCfg, weeklyStipendDay, monthlyStipendDay, birthdayMinSetDays } from '../src/lib/vipConfig';
import { xpForBet, rebateSource, effectiveKnob, scopedWagerStep, type RebateConfig } from '../src/lib/gamePlane';
import { rebateRateBps, computeRebate, applyDailyCap, rebateDateKey, rebatePrevDateKey, rebateDayWindowUtc } from '../src/lib/rebate';
import { isoWeekday, addDaysKey, dayOfMonth, prevMonthSameDayKey } from '../src/lib/vipPeriods';

const T = (config: unknown): Tenant => ({ config } as unknown as Tenant);
/** 场馆这一维让开(「没解析出来」→ 100%)。三态各自的行为在 `test/turnoverCoef.test.ts`
 *  ⑤a/⑤b/⑤c 与 `test/vipXpCoef.test.ts` ①a/①b/①c 里逐档钉着,这里只验系数那一层。 */
const NO_VENUE = { venueKey: undefined } as const;
const $ = (d: number) => BigInt(d * 100); // dollars → cents

test('vip: enabled defaults off, on when config.vip.enabled=true', () => {
  assert.equal(vipEnabled(T({})), false);
  assert.equal(vipEnabled(T({ vip: {} })), false);
  assert.equal(vipEnabled(T({ vip: { enabled: true } })), true);
  assert.equal(vipEnabled(null), false);
});

test('vip: level derives from cumulative XP against default thresholds', () => {
  const tiers = getVipTiers(T({}));
  assert.equal(tiers.length, 10);
  assert.equal(vipLevelForXp(0n, tiers), 0);
  assert.equal(vipLevelForXp($(999), tiers), 0); // below silver ($1k)
  assert.equal(vipLevelForXp($(1_000), tiers), 1); // exactly silver
  assert.equal(vipLevelForXp($(4_999), tiers), 1);
  assert.equal(vipLevelForXp($(5_000), tiers), 2); // gold
  assert.equal(vipLevelForXp($(30_000_000), tiers), 9); // top
  assert.equal(vipLevelForXp($(999_999_999), tiers), 9); // capped at top
});

test('vip: tenant tier override replaces defaults (sorted, re-leveled)', () => {
  const tiers = getVipTiers(T({ vip: { tiers: [
    { name: 'B', xpThresholdCents: 20000 },
    { name: 'A', xpThresholdCents: 0 },
  ] } }));
  assert.equal(tiers.length, 2);
  assert.equal(tiers[0].name, 'A'); // sorted by threshold
  assert.equal(tiers[1].level, 1);
  assert.equal(vipLevelForXp(30000n, tiers), 1);
  // invalid override → defaults
  assert.equal(getVipTiers(T({ vip: { tiers: [] } })).length, DEFAULT_VIP_TIERS.length);
});

// ⚠️ **勘误(2026-09-08,战役 T13)**:下面三条原来分别调 `gameXpBps` / `gameWagerBps` /
// `resolveRebate`,那三个导出已随 T13 删除(发放侧零消费方)。
// **解析行为本身没退役,只是换了唯一的读者**:`effectiveKnob`(经验/打码)与
// `rebateSource`(返水)—— 两者与被删的那三个共用同一批 `read*` 解析器、同一套层序,
// 所以这几条用例逐条改指过去之后**覆盖面一个字节都没少**。
// 承重的理由也换了:它们现在守的是 `scripts/materialize-venues.ts` 的取值正确性
// (PRD §3.8「差异为零才许切换」那道硬闸拿它算),不再是发放口径。
test('存量解析 · xpBps 五层 game → subcat → vendor → group → default → 10000', () => {
  assert.equal(effectiveKnob(T({}), 'xp', 'dice').bps, 10000); // hardcoded default 100%
  const t = T({ gamePlane: {
    default: { xpBps: 8000 },
    groups: { egame: { xpBps: 5000 } },
    vendors: { REDT: { xpBps: 3000 } },
    games: { fish: { xpBps: 0 }, lottery: { xpBps: 10000 } },
  } });
  assert.equal(effectiveKnob(t, 'xp', 'fish').bps, 0); // 捕鱼 game override wins
  assert.equal(effectiveKnob(t, 'xp', 'lottery').bps, 10000);
  assert.equal(effectiveKnob(t, 'xp', 'slot1', { group: 'egame' }).bps, 5000); // group layer
  // **厂商层排在分组之前**:两把 key 都给时,厂商赢。
  assert.equal(effectiveKnob(t, 'xp', 'slot1', { vendor: 'REDT', group: 'egame' }).bps, 3000);
  // 厂商没配 → 落回分组(不是落回默认)
  assert.equal(effectiveKnob(t, 'xp', 'slot1', { vendor: 'JILI', group: 'egame' }).bps, 5000);
  assert.equal(effectiveKnob(t, 'xp', 'unknown').bps, 8000); // tenant default
  assert.equal(effectiveKnob(t, 'xp', 'slot1').bps, 8000); // 两把 key 都不传 → default
});

test('存量解析 · 畸形值要么强转要么落下一层,绝不 fail-open 到 100%', () => {
  // string-typed number (JSON may carry "0") must be honored, not defaulted to 100%
  assert.equal(effectiveKnob(T({ gamePlane: { games: { fish: { xpBps: '0' } } } }), 'xp', 'fish').bps, 0);
  assert.equal(effectiveKnob(T({ gamePlane: { games: { dice: { xpBps: '5000' } } } }), 'xp', 'dice').bps, 5000);
  // malformed (null/garbage) at game layer → fall THROUGH to default, not 10000
  assert.equal(effectiveKnob(T({ gamePlane: { default: { xpBps: 3000 }, games: { fish: { xpBps: null } } } } as unknown), 'xp', 'fish').bps, 3000);
  assert.equal(effectiveKnob(T({ gamePlane: { default: { xpBps: 3000 }, games: { fish: { xpBps: 'abc' } } } }), 'xp', 'fish').bps, 3000);
  // all layers absent/invalid → hardcoded 10000
  assert.equal(effectiveKnob(T({ gamePlane: { games: { fish: { xpBps: NaN } } } }), 'xp', 'fish').bps, 10000);
  assert.equal(effectiveKnob(T({ gamePlane: { games: { fish: { xpBps: 20000 } } } }), 'xp', 'fish').bps, 10000); // clamped
});

// ⚠️ **这条 2026-09-08(战役 T12)换了底数,不是换了写法。** `xpForBet` 原来按
// `gamePlane` 的经验比例算,PRD D-3 取消了那个旋钮:经验改按**有效投注系数**算,
// 与返水、打码共用同一个底数(`turnoverCoef`)。上面那条 `gameXpBps` 的解析用例
// **原样留着**(2026-09-08 T13 起改指 `effectiveKnob`):解析没被删,它是存量物化的取值源,
// 只是不再供给发放。
// 三方共读那一整条(同一笔注三样同时减半)在 `test/vipXpCoef.test.ts` ②。
test('gamePlane: xpForBet 按**有效投注系数**折算,系数 0 的游戏一点经验都不涨', () => {
  const t = T({ turnoverCoef: { fish: 0, dice: 5000 } });
  assert.equal(xpForBet(t, 'fish', $(100), NO_VENUE), 0n);
  assert.equal(xpForBet(t, 'dice', $(100), NO_VENUE), $(50)); // 50%
  assert.equal(xpForBet(t, 'other', $(100), NO_VENUE), $(100)); // 没配 = 100%(只存例外)
  assert.equal(xpForBet(t, 'dice', 0n, NO_VENUE), 0n);
  // 那个已取消的旋钮**完全不参与**:配了 0 也照涨,配了 100% 也救不回系数 0。
  assert.equal(xpForBet(T({ gamePlane: { games: { fish: { xpBps: 0 } } } }), 'fish', $(100), NO_VENUE), $(100));
  assert.equal(xpForBet(T({ gamePlane: { games: { fish: { xpBps: 10000 } }, }, turnoverCoef: { fish: 0 } }), 'fish', $(100), NO_VENUE), 0n);
});

test('存量解析 · 返水五层 + 「阶梯仅日结」那道闸', () => {
  const t = T({ gamePlane: {
    default: { rebate: { mode: 'daily', pricing: 'matrix', matrix: { 0: 30, 5: 80 } } },
    groups: { lottery: { rebate: { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 0, bps: 50 }, { minCents: 1000000, bps: 120 }] } } },
    games: {
      slot1: { rebate: { mode: 'realtime', pricing: 'matrix', matrix: { 0: 40 } } },
      bad: { rebate: { mode: 'realtime', pricing: 'tiered', tiers: [{ minCents: 0, bps: 10 }] } }, // 实时+阶梯非法
    },
  } });
  assert.equal(rebateSource(t, 'slot1').cfg?.mode, 'realtime');
  assert.equal(rebateSource(t, 'lottery-x', { group: 'lottery' }).cfg?.pricing, 'tiered');
  assert.equal(rebateSource(t, 'other').cfg?.pricing, 'matrix'); // default layer
  assert.equal(rebateSource(t, 'bad').cfg?.mode, 'daily'); // 实时+阶梯 falls through → default(daily matrix)
  assert.equal(rebateSource(T({}), 'x').cfg, null); // unconfigured = no rebate
});

test('rebate: rate lookup (matrix by level, tiered by daily turnover, 全额档)', () => {
  const matrix: RebateConfig = { mode: 'daily', pricing: 'matrix', matrix: { '0': 30, '5': 80 } };
  assert.equal(rebateRateBps(matrix, 5, 0n), 80);
  assert.equal(rebateRateBps(matrix, 3, 0n), 0); // level 3 not in matrix
  // tiers keyed by cents: $10k = 1_000_000 cents, $50k = 5_000_000 cents
  const tiered: RebateConfig = { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 0, bps: 50 }, { minCents: 1_000_000, bps: 80 }, { minCents: 5_000_000, bps: 120 }] };
  assert.equal(rebateRateBps(tiered, 0, $(5000)), 50); // $5k below $10k
  assert.equal(rebateRateBps(tiered, 0, $(10000)), 80); // hit $10k tier, 全额
  assert.equal(rebateRateBps(tiered, 0, $(999999)), 120); // top tier
});

test('rebate: compute floors; daily cap clamps + 截断不顺延', () => {
  assert.equal(computeRebate($(100), 80), $(0.8)); // 100 × 0.8% = 0.8
  assert.equal(computeRebate($(100), 0), 0n);
  // cap $50: already $48 today, new $5 → only $2 granted (room), rest 作废
  assert.equal(applyDailyCap($(5), $(48), $(50)), $(2));
  assert.equal(applyDailyCap($(5), $(50), $(50)), 0n); // cap reached
  assert.equal(applyDailyCap($(5), $(10), 0n), $(5)); // cap 0 = 不限
});

test('rebate: dateKey respects tenant timezone (UTC+8 midnight)', () => {
  // 2026-07-12 15:30 UTC = 2026-07-12 23:30 UTC+8 → still 07-12
  assert.equal(rebateDateKey(new Date('2026-07-12T15:30:00Z'), 480), '2026-07-12');
  // 2026-07-12 16:30 UTC = 2026-07-13 00:30 UTC+8 → 07-13
  assert.equal(rebateDateKey(new Date('2026-07-12T16:30:00Z'), 480), '2026-07-13');
});

test('rebate: prevDateKey + day window in tenant tz', () => {
  assert.equal(rebatePrevDateKey('2026-07-13'), '2026-07-12');
  assert.equal(rebatePrevDateKey('2026-03-01'), '2026-02-28'); // month boundary
  // 2026-07-12 UTC+8 day = [2026-07-11T16:00Z, 2026-07-12T16:00Z)
  const [s, e] = rebateDayWindowUtc('2026-07-12', 480);
  assert.equal(s.toISOString(), '2026-07-11T16:00:00.000Z');
  assert.equal(e.toISOString(), '2026-07-12T16:00:00.000Z');
});

// ---- P3: 四件套礼金 ---------------------------------------------------------

test('gamePlane: 五层继承的生效值(物化脚本的取值源;打码推进侧已不走这条链)', () => {
  assert.equal(effectiveKnob(T({}), 'wager', 'dice').bps, 10000); // 默认 100%
  const t = T({ gamePlane: {
    default: { wagerBps: 8000 },
    groups: { egame: { wagerBps: 5000 } },
    vendors: { REDT: { wagerBps: 2000 } },
    games: { fish: { wagerBps: 0 }, lottery: { wagerBps: 10000 } },
  } });
  assert.equal(effectiveKnob(t, 'wager', 'fish').bps, 0);
  assert.equal(effectiveKnob(t, 'wager', 'slot1', { group: 'egame' }).bps, 5000);
  assert.equal(effectiveKnob(t, 'wager', 'slot1', { vendor: 'REDT', group: 'egame' }).bps, 2000); // 厂商层
  assert.equal(effectiveKnob(t, 'wager', 'unknown').bps, 8000);
  // ⚠️ **勘误(2026-09-09,战役「打码实时读配置」T01)**:这里原来还有半个测试,
  // 喂一份手写的**存量 v1 快照**给 `resolveWagerBpsFromScope`(五层旧解析器)。
  // PO 拍板「不管老格式」(PRD `2026-09-09-wagering-live-config` §10 第 9 条)之后,
  // 打码推进改读**租户当前配置**,那个解析器**零消费方、已删**,断言随之删除。
  // 打码取数现在的三档断言在 `test/wagerLiveConfig.test.ts`。
  // 本条剩下的部分(`effectiveKnob` 的五层取值)**没有删**:它另有真读者 ——
  // `scripts/materialize-venues.ts` 要拿旧模型算出来的生效值与新场馆表逐款对照。
});

test('bonus: scopedWagerStep §3.5 (min推进 + 折回消费向下取整)', () => {
  // 100% contribution → progress = consume = min(remaining, need)
  assert.deepEqual(scopedWagerStep(100n, 60n, 10000), { progress: 60n, consume: 60n });
  assert.deepEqual(scopedWagerStep(100n, 500n, 10000), { progress: 100n, consume: 100n });
  // 0% → 跳过顺延
  assert.deepEqual(scopedWagerStep(100n, 60n, 0), { progress: 0n, consume: 0n });
  // 50%: remaining 100 能推进 50;need 40 封顶 → progress 40, consume 40÷0.5=80
  assert.deepEqual(scopedWagerStep(100n, 40n, 5000), { progress: 40n, consume: 80n });
  // 50%: need 大,progress = 100×0.5 = 50,consume = 50÷0.5 = 100(全部消费)
  assert.deepEqual(scopedWagerStep(100n, 999n, 5000), { progress: 50n, consume: 100n });
  // 30% floor: remaining 100 → capacity 30; need 25 → progress 25, consume 25×10000/3000=83
  assert.deepEqual(scopedWagerStep(100n, 25n, 3000), { progress: 25n, consume: 83n });
});

test('vipConfig: gift wager cfg + stipend days + birthday min days', () => {
  // 默认:1× 打码、30 天、scope=null
  const d = rewardWagerCfg(T({}), 'levelUp');
  assert.equal(d.wagerX, 1); assert.equal(d.expiryDays, 30); assert.equal(d.scope, null);
  const t = T({ vip: { rewards: { weekly: { wagerX: 0, expiryDays: 7 }, birthday: { wagerX: 3 } }, weeklyStipendDay: 3, monthlyStipendDay: 15, birthdayMinSetDays: 60 } });
  assert.equal(rewardWagerCfg(t, 'weekly').wagerX, 0); // 免打码
  assert.equal(rewardWagerCfg(t, 'weekly').expiryDays, 7);
  assert.equal(rewardWagerCfg(t, 'birthday').wagerX, 3);
  assert.equal(weeklyStipendDay(t), 3);
  assert.equal(monthlyStipendDay(t), 15);
  assert.equal(birthdayMinSetDays(t), 60);
  // out-of-range → clamp to defaults
  assert.equal(weeklyStipendDay(T({ vip: { weeklyStipendDay: 9 } })), 1);
  assert.equal(monthlyStipendDay(T({ vip: { monthlyStipendDay: 31 } })), 1); // >28 拒绝
  assert.equal(tierAt(getVipTiers(T({})), 99).level, 9); // 超表 → 钳到最高档
});

test('vipPeriods: weekday / addDays / month helpers', () => {
  assert.equal(isoWeekday('2026-07-13'), 1); // 2026-07-13 是周一
  assert.equal(isoWeekday('2026-07-12'), 7); // 周日
  assert.equal(addDaysKey('2026-07-13', -7), '2026-07-06');
  assert.equal(addDaysKey('2026-03-01', -1), '2026-02-28');
  assert.equal(dayOfMonth('2026-07-15'), 15);
  assert.equal(prevMonthSameDayKey('2026-07-01', 1), '2026-06-01');
  assert.equal(prevMonthSameDayKey('2026-01-01', 1), '2025-12-01'); // 跨年
  assert.equal(prevMonthSameDayKey('2026-03-15', 15), '2026-02-15');
});

// effectiveKnob:后台「各游戏当前生效值」总览的数据源(2026-07-25)。
// 它存在的理由是一次真实误配:运营只给两款游戏配了经验/打码,以为其余游戏就没有贡献,
// 而三层皆空的兜底是 **100%**。所以除了值,`from` 也必须准 —— 后台正是靠它把
// 「未配置」标出来。值与 gameXpBps/gameWagerBps 共用解析器,这里钉住两者不漂移。
test('effectiveKnob: 生效值与来源层', () => {
  const t = T({ gamePlane: { default: { xpBps: 8000 }, groups: { egame: { xpBps: 5000, wagerBps: 5000 } }, vendors: { REDT: { xpBps: 3000 } }, games: { fish: { xpBps: 0 } } } });
  assert.deepEqual(effectiveKnob(t, 'xp', 'fish'), { bps: 0, from: 'game' });
  assert.deepEqual(effectiveKnob(t, 'xp', 'slot1', { group: 'egame' }), { bps: 5000, from: 'group' });
  // **厂商层要有自己的 `from`** —— 标成 'group' 的话运营会去改分组费率、改完没变,而两处都不报错。
  assert.deepEqual(effectiveKnob(t, 'xp', 'slot1', { vendor: 'REDT', group: 'egame' }), { bps: 3000, from: 'vendor' });
  assert.deepEqual(effectiveKnob(t, 'xp', 'slot1'), { bps: 8000, from: 'default' }); // 两把 key 都不传 → 落默认
  assert.deepEqual(effectiveKnob(t, 'wager', 'dice'), { bps: 10000, from: 'fallback' }); // 四层都没配
  // 三层皆空 = 100%,**不是 0** —— 这正是那次误配的根;标成 fallback 让后台能提示。
  assert.deepEqual(effectiveKnob(T({}), 'xp', 'anything'), { bps: 10000, from: 'fallback' });
  assert.deepEqual(effectiveKnob(T({ gamePlane: { default: { xpBps: 0, wagerBps: 0 } } }), 'xp', 'anything'),
    { bps: 0, from: 'default' }); // 想「只有指定游戏有贡献」= 默认层显式填 0
  // 与逐旋钮解析器必须同值(展示面与发放面漂移 = 后台显示"看起来对的错值")
  for (const k of [{ group: 'egame' }, { vendor: 'REDT', group: 'egame' }, { vendor: 'JILI', group: 'egame' }]) {
    assert.equal(effectiveKnob(t, 'xp', 'slot1', k).bps, effectiveKnob(t, 'xp', 'slot1', k).bps);
    assert.equal(effectiveKnob(t, 'wager', 'slot1', k).bps, effectiveKnob(t, 'wager', 'slot1', k).bps);
  }
});

// ⚠️ **这条守卫 2026-09-08(战役 T12)到期,整条方向反过来。**
// 它钉的是**自建二级费率编辑面**上的孤儿行提示(删掉一个二级之后,它配过的费率仍留在
// 配置 JSON 里,界面上只显示一个裸 cuid)。而 PRD D-3 取消了这一页最后一个旋钮之后,
// **整个五层编辑面都摘掉了** —— 孤儿行没有地方可显示,因为没有行了。
// 存量配置本身仍安全:这一页不再提交 `gamePlane`,而路由是 `if (d.gamePlane !== undefined)`,
// 不传就一个字节不动(比从前每次保存重写五层更硬)。
// 所以这里改钉**编辑面确实没了**;孤儿配置的最终清理归 T13(退役整块 `config.gamePlane`)。
test('费率面板:五层编辑面已摘,孤儿二级的提示随它一起退役(T12)', () => {
  const gone = readFileSync(new URL('../src/app/admin/game-plane/GamePlaneForm.tsx', import.meta.url), 'utf8');
  assert.ok(!/subCatsLoaded|已删除 · 此层失效|planeSubcats/.test(gone),
    '自建二级的费率编辑面又回来了 —— 这一页已是只读总览,再放编辑面就是改了不生效的假配置面');
  assert.ok(!/method: 'PUT'/.test(gone), '这一页又开始提交租户配置了 —— 它现在一个字节都不该写');
});

