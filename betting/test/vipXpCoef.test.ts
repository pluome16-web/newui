import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Tenant } from '@prisma/client';
import { xpForBet, effectiveKnob, scopedWagerStep } from '../src/lib/gamePlane';
import { resolveWagerBpsV2 } from '../src/lib/wagerVenueSpec';
import { effectiveTurnoverOf, COEF_FULL_BPS } from '../src/lib/turnoverCoef';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// ══════════════════════════════════════════════════════════════════════════
// 成长值取消独立比例(战役 T12 · PRD `2026-09-07-rebate-venue-split` D-3)
//
// 这一批钉的是**全站唯一一处决定「玩家升级有多快」的换算**。等级又决定两样真金
// (矩阵档的返水费率 + 四档礼金金额),所以下面每一条都不是风格问题。
//
// ⚠️ 三条最要紧的,各自独立成条(纪律 ②⁷:一条断言盖多个落点,少一个照样绿):
//   ① 口径真的换了(行为级,不是 grep);
//   ② 入账与冲正**同源**;
//   ③ **不回溯** —— 没有任何东西会去重算已经攒下的经验。
// ══════════════════════════════════════════════════════════════════════════

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
/** 去掉注释再判 —— 注释里解释「以前怎么写」会让源码守卫恒真(纪律 ②′③)。 */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

const T = (config: unknown) => ({ id: 't1', config } as unknown as Tenant);
/** 场馆这一维让开(「没解析出来」→ 100%)。三态各自的行为由 ①a/①b/①c 逐档钉着。 */
const NO_VENUE = { venueKey: undefined } as const;
/** 归到了某一行(正常路径)。 */
const VENUE = { venueKey: 'egame-venue' } as const;

// ── ① 口径:XP 读**有效投注系数**,完全不读那个已删除的「经验比例」旋钮 ────────
//
// 这一条是行为级的,不是 grep:源码守卫分不出「字符串还在,但它指的东西变了」
// (纪律 ②ˣ)。喂两份互相矛盾的配置进去,只有真的换了口径才过得了。

test('① XP 按有效投注系数算,且**完全不看** gamePlane 的经验比例', () => {
  // 决定性的一组:两个旋钮**指向相反的方向**。旧口径会给 0,新口径给全额。
  const xpZeroCoefFull = T({ gamePlane: { games: { dice: { xpBps: 0 } } } });
  assert.equal(xpForBet(xpZeroCoefFull, 'dice', 1_000n, NO_VENUE), 1_000n,
    '经验比例配了 0 却仍然按它算 —— 口径没换,那个旋钮还在被读');
  // 反过来:经验比例满额、系数 0 → 一点经验都不涨。
  const xpFullCoefZero = T({ gamePlane: { games: { dice: { xpBps: 10_000 } } }, turnoverCoef: { dice: 0 } });
  assert.equal(xpForBet(xpFullCoefZero, 'dice', 1_000n, NO_VENUE), 0n,
    '系数 0 的游戏还在涨经验 —— 玩家页写着「本游戏不计成长」而后台照涨');
  // 中间档按系数折,BigInt 向下取整(金额铁律:零浮点)。
  const half = T({ turnoverCoef: { dice: 5_000 } });
  assert.equal(xpForBet(half, 'dice', 1_001n, NO_VENUE), 500n, '系数 50% 没有向下取整');
  // 没配 = 100%(只存例外)。
  assert.equal(xpForBet(T({}), 'dice', 777n, NO_VENUE), 777n);
  assert.equal(xpForBet(T(null), 'dice', 777n, NO_VENUE), 777n, '租户没有 config 时不许炸,按 100%');
  assert.equal(xpForBet(T({}), 'dice', 0n, NO_VENUE), 0n);
  assert.equal(xpForBet(T({}), 'dice', -5n, NO_VENUE), 0n, '负注额不许倒扣经验');

  // 库里存着一整套五层 `xpBps`,而经验**一眼都不许看它** —— 只按有效投注系数算。
  // ⚠️ 2026-09-08(T13)起 `xpForBet` **不再收那两把 key**(签名删了第四个参数),
  // 所以「传了 key 结果会不会变」这条已经写不出来了 —— 它从一条断言变成了类型事实。
  // 留下的这条更硬:**同一份配置里五层给的是 30%/50%/10%,而结果只跟系数 20% 走**。
  const layered = T({
    gamePlane: { default: { xpBps: 3_000 }, groups: { egame: { xpBps: 5_000 } }, vendors: { REDT: { xpBps: 1_000 } } },
    turnoverCoef: { slot1: 2_000 },
  });
  assert.equal(xpForBet(layered, 'slot1', 1_000n, NO_VENUE), 200n,
    '经验没按有效投注系数算 —— 200 = 1000 × 20%;拿成 300/500/100 就是五层链又在供值了');

  // 六合彩按**彩种**归并:计提拿到的是玩法计量码,而系数配在彩种码上。
  // 不归并的话运营配的系数永远读不到(字段在、开关在、没人读)。
  const lot = T({ turnoverCoef: { hk6: 2_500 } });
  assert.equal(xpForBet(lot, 'hk6:tema', 1_000n, NO_VENUE), 250n, '六合彩玩法码没归并到彩种码');
  assert.equal(xpForBet(lot, 'hk6:zhengma', 1_000n, NO_VENUE), 250n, '各玩法必须同一档');

  // ⚠️ **勘误(2026-09-08,T13)**:这里原来钉 `gameXpBps`,理由写的是「T13 退役整块
  // 配置时要拿它取存量值」。真到了 T13 才发现取值源是 `effectiveKnob` / `rebateSource`
  // (物化脚本 import 的正是那两个),`gameXpBps` 一个消费方都没有,已随 T13 删除。
  // 钉住真正承重的那个:存量 `xpBps` 仍然要读得出来,否则物化脚本搬不走旧值。
  assert.deepEqual(effectiveKnob(xpZeroCoefFull, 'xp', 'dice'), { bps: 0, from: 'game' },
    '存量 xpBps 的解析被删了 —— scripts/materialize-venues.ts 取不到旧值');
});

// ── ①a/①b/①c 场馆三态(PRD `2026-09-08-turnover-coef-by-venue` §3.3,D-3)──────
//
// 🔴 **本文件最要紧的三条。** 一句 `if (!venueKey) return 0` 就能把后两档合并掉,
// **而合并之后正常路径全绿** —— 代价是一次数据库抖动让那段时间的经验**永久不涨**
// (流水已过、退不回来),后台零信号。所以三档**各一条,不许合并**。
// (纯层的同一组在 `test/turnoverCoef.test.ts` ⑤a/⑤b/⑤c;这里钉的是**经验这条路**
//  ——「纯函数写对、接错地方,故障形态一模一样」,两条都要有,纪律 ②⁗。)

test('①a `venueKey` 是字符串 → 走两层解析:例外优先于行价,都没配才 100%', () => {
  const t = T({ turnoverCoef: { byVenue: { egame: 5_000 }, byGame: { slot1: 2_000 } } });
  assert.equal(xpForBet(t, 'slot1', 1_000n, { venueKey: 'egame' }), 200n, '逐游戏例外没赢过行价');
  assert.equal(xpForBet(t, '新同步进来的游戏', 1_000n, { venueKey: 'egame' }), 500n,
    '新游戏没继承它那一行的行价 —— 那正是本次改造的**唯一目的**');
  assert.equal(xpForBet(t, 'slot1', 1_000n, { venueKey: '别的行' }), 200n, '例外与行无关');
  assert.equal(xpForBet(t, '别的游戏', 1_000n, { venueKey: '别的行' }), 1_000n, '两层都没配 = 100%');
});

test('①b `venueKey` 是 **null**(已解析,归不到任何场馆)→ **经验一点都不涨**', () => {
  const t = T({ turnoverCoef: { byVenue: { egame: 5_000 }, byGame: { slot1: 2_000 } } });
  assert.equal(xpForBet(t, 'slot1', 1_000n, { venueKey: null }), 0n,
    '未归属的游戏还在涨经验 —— 与返水不计提、打码 0% 反向了(PRD D-3 三个旋钮必须同向)');
  assert.equal(xpForBet(t, '没配过的游戏', 1_000n, { venueKey: null }), 0n);
});

test('①c `venueKey` 是 **undefined**(没解析出来 / 查库失败)→ **100%**,绝不跟着 null 写成 0', () => {
  const t = T({ turnoverCoef: { byVenue: { egame: 5_000 }, byGame: { slot1: 2_000 } } });
  assert.equal(xpForBet(t, '没配过的游戏', 1_000n, { venueKey: undefined }), 1_000n,
    '查库抖一下经验就按 0 算了 —— 那是临时故障不是配置状态,流水已过、退不回来,'
    + '而故障恢复后没有任何东西会回来补,后台也不留一个信号');
  // 逐游戏例外仍然读得到(场馆**这一维**让开,不是整块配置让开)。
  assert.equal(xpForBet(t, 'slot1', 1_000n, { venueKey: undefined }), 200n);
  // 与 ①b 同一份配置、同一款游戏,**结果必须不同** —— 相同就说明两档被合并了。
  assert.notEqual(
    xpForBet(t, '没配过的游戏', 1_000n, { venueKey: undefined }),
    xpForBet(t, '没配过的游戏', 1_000n, { venueKey: null }),
    'null 与 undefined 算出了同一个数 —— 三态被 `if (!venueKey)` 合并掉了');
});

// ── ② 系数三方共读(PRD §4 的整体验收,到 T12 才第一次成立)────────────────────
//
// 派单要求**把三样放在同一个用例里验**,不是各验各的:各验各的时候,
// 三条链各自都对而底数不同,恰恰是这次要消灭的形态。

test('② 同一笔注:系数 50% → 返水底数 / 打码进度 / 成长值**同时**减半;系数 0 → 三样都是 0', () => {
  const bet = 1_000n;
  for (const [coefBps, wantHalf] of [[5_000, 500n], [0, 0n], [COEF_FULL_BPS, 1_000n]] as const) {
    const cfg = { turnoverCoef: { dice: coefBps } };
    const tenant = T(cfg);

    // ⓐ 返水:计提的底数就是有效投注(`rebateAccrual.ts:80` 调的正是这个函数,
    //    那条接线由 `test/turnoverCoef.test.ts` 的源码断言钉着 —— 纯函数写对、
    //    接错地方,故障形态一模一样,所以两条都要有)。
    const rebateBase = effectiveTurnoverOf(cfg, 'dice', bet, { venueKey: undefined });
    // ⓑ 打码:系数与场馆相乘;这里把场馆那一维放到 100%,单看系数这一维。
    const contribBps = resolveWagerBpsV2(
      { v: 2, coef: { dice: coefBps }, venues: {}, excluded: [] }, 'dice', 'egame-venue',
    );
    const wagerProgress = scopedWagerStep(bet, 10_000_000n, contribBps).progress;
    // ⓒ 成长值。
    const xp = xpForBet(tenant, 'dice', bet, { venueKey: 'egame-venue' });

    assert.equal(rebateBase, wantHalf, `系数 ${coefBps}:返水底数不对`);
    assert.equal(wagerProgress, wantHalf, `系数 ${coefBps}:打码进度不对`);
    assert.equal(xp, wantHalf, `系数 ${coefBps}:成长值不对`);
    // 三样必须**逐位相同**,不是"都差不多" —— 这才是「共用同一个底数」。
    assert.equal(`${rebateBase}|${wagerProgress}|${xp}`, `${wantHalf}|${wantHalf}|${wantHalf}`,
      `系数 ${coefBps} 时三样对不上 —— 「同一笔注三样同时减半」这条验收不成立`);
  }
});

// ── ③ 入账与冲正同源 ────────────────────────────────────────────────────────
//
// ⚠️ **派单说冲正「传的是入账时记下来的值」,实测不是。** 五个冲正落点全都是
// **按退款额重算**(`vipXpDelta(...)`),库里没有存过「这一注当初加了多少经验」。
// 所以「同源」的载体只能是**函数**:两侧都经 `xpForBet`,退多退少就写不出来。
// 哪天有人在冲正侧另写一个公式,这一条会红。

test('③ 冲正退的就是入账加的那个数(同一函数、同一份配置、同一笔金额)', () => {
  const cfg = { turnoverCoef: { dice: 3_333 }, gamePlane: { games: { dice: { xpBps: 10_000 } } } };
  const tenant = T(cfg);
  for (const cents of [1n, 7n, 999n, 1_000n, 123_456_789n]) {
    const credited = xpForBet(tenant, 'dice', cents, VENUE);
    const reversed = xpForBet(tenant, 'dice', cents, VENUE); // 冲正侧走的是同一个函数
    assert.equal(reversed, credited, `${cents} 分:冲正与入账算出来不一样`);
  }
  // 部分回滚:退一半的钱,退的经验必须正好是那一半算出来的,不是整笔的一半。
  const full = xpForBet(tenant, 'dice', 1_000n, VENUE);
  const part = xpForBet(tenant, 'dice', 400n, VENUE);
  assert.equal(full, 333n);
  assert.equal(part, 133n, '部分回滚按退款额重算 —— 取整方向必须与入账同向(误差归平台)');
  assert.ok(part < full, '部分回滚退的经验不该多于整笔');

  // **同一笔注、同一个 `venueKey`,发与退必须逐位相等**(T02 完成判据)。
  // 系数改按场馆行取价之后,这条的风险面变大了:两侧只要传的归属不一样,
  // 退的经验就与当初发的不等 —— 而两处代码单看都对。
  // (「下注与退款之间归属**真的变过**」那一档是 PRD §3.8 D-7 ③ 显式接受的风险,
  //  这里钉的是「归属没变时不许算出两个数」。)
  const rowPriced = T({ turnoverCoef: { byVenue: { egame: 4_000 } } });
  for (const cents of [1n, 7n, 999n, 1_000n, 123_456_789n]) {
    assert.equal(
      xpForBet(rowPriced, 'slot1', cents, { venueKey: 'egame' }),
      xpForBet(rowPriced, 'slot1', cents, { venueKey: 'egame' }),
      `${cents} 分:同一个场馆行价下,冲正与入账算出来不一样`);
  }
  assert.equal(xpForBet(rowPriced, 'slot1', 1_000n, { venueKey: 'egame' }), 400n,
    '行价那一层没被读到 —— 发与退会一起错,而"两边一样"这条断言看不出来');
});

test('③c 六合彩:场馆解析在**逐用户循环之外**(整期结算不许 N+1)', () => {
  // PRD §3.8 D-7 ②:归属只由(租户, 游戏码, kind)决定、**与用户无关**,而这个循环
  // 是按 (用户 × 玩法) 展开的 —— 放进去就是一笔一笔白发查询,整期结算会被拖垮。
  // 判据钉的是**位置关系**,不是「有没有调过 venueOfGame」:后者在挪进循环之后照样绿。
  // ⚠️「整期冲正」那一半(revVenueByCode / xpUnitByUserPlay)已随该功能整体下线
  // (2026-09-22)一并删除,只剩结算入账这一条。
  const c = code(read('src/lib/lottery.ts'));

  // 结算入账:解析那一段必须整个排在「打码推进 + VIP XP」那个循环开始之前。
  const iResolveSettle = c.indexOf('venueByCode.set(code, venueKey)');
  const iLoopSettle = c.indexOf('for (const { userId, play, cents } of wagerByUserPlay.values())');
  assert.ok(iResolveSettle > 0, '结算入账那一段没有按游戏码预解析场馆');
  assert.ok(iLoopSettle > 0, '前置断言:没找到结算入账的逐用户循环 —— 锚点丢了,这条守卫在空转');
  assert.ok(iResolveSettle < iLoopSettle,
    '结算入账把场馆解析放进了逐用户循环 —— 每个(用户 × 玩法)查一次库,整期结算会被拖垮');

  // 缓存**按游戏码去重**(`has` 短路)。少了它,同一个码会被每个用户各查一遍,
  // 位置对了也照样是 N+1,而上面的位置断言全绿。
  assert.match(c, /if \(venueByCode\.has\(code\)\) continue;/, '结算入账的场馆缓存没有按码去重');
});

test('③d 礼金门槛那条重放:场馆解析**按 `kind|游戏码` 缓存**,不是逐行查库', () => {
  // `periodXpByUser` 的四条源都是 `(用户 × 游戏)` 的聚合行 —— 同一款游戏会被几百个
  // 用户各带一遍。不缓存的形态是每行一次查库,而它是按周/月跑的全租户重放。
  const region = regionFrom(read('src/lib/vipRewards.ts'),
    'export async function periodXpByUser', '\n}\n', 'T02 · 礼金门槛的场馆解析');
  const c = code(region);
  assert.match(c, /if \(venueByGame\.has\(key\)\) return venueByGame\.get\(key\);/,
    '门槛侧的场馆解析没有缓存 —— 每一行聚合结果查一次库');
  // `kind` 必须进缓存键:三条源的 kind 不同(自研 inhouse / 三方 provider / 六合彩 inhouse),
  // 只按游戏码缓存会把一款游戏解析到别的行上,而两处代码单看都对。
  assert.match(c, /const key = `\$\{kind\}:\$\{gameCode\}`;/, '缓存键少了 kind —— 同名码会串行到别的归属');
  // **失败落 `undefined` 不落 `null`**:按 0 算会把本该领礼金的人判成没达标。
  // ⚠️ 这一条原来钉的是字面 `catch { venueKey = undefined; }`。T04(2026-09-13)把三处的三态写法
  // 收进了 `venueResolveTally.resolveVenueKey`(失败时同时计数),「落 undefined 不落 null」
  // 改由 `test/venueResolveTally.test.ts` 喂一个会抛错的解析函数**真跑**来钉 —— 这里只钉接线:
  // 门槛侧确实走那个函数、并把计数器传进去(不传的话失败照样落 undefined,但永远数不到)。
  assert.match(c, /const venueKey = await resolveVenueKey\(\(\) => venueOfGame\(tenantId, gameCode, kind\), venueTally\);/,
    '门槛侧的场馆解析没走 resolveVenueKey(或没传计数器)—— 查库失败可能落成 null(经验按 0 算),或者失败了没人数');
});

test('③b 每个冲正落点都经 `vipXpDelta`,没有第二个公式(逐落点各一条)', () => {
  // 合成「至少有一处调了」的话,删掉其中一处照样绿(纪律 ②⁷)。所以逐个文件钉。
  const sites: Array<[string, string]> = [
    ['src/integrations/cryptogame/wallet.ts', '三方回滚(cryptogame)'],
    ['src/integrations/elitehubz/wallet.ts', '三方退款(elitehubz)'],
    ['src/lib/cryptogameRecon.ts', '孤儿自愈'],
    ['src/lib/pendingRounds.ts', '挂单收口'],
    ['src/lib/pushVoid.ts', '真人局和局退本'],
  ];
  for (const [f, label] of sites) {
    const src = code(read(f));
    // 2026-10-11:EliteHubz 退款路径前面多了一层「这一局已按和局退本冲过 → skip」(PRD 2026-10-11-live-push-void)。
    // 这条守的是「真要冲的时候经验额只由 vipXpDelta 算」,不是三元式的层数 —— 所以允许前面挂一层 skip,
    // 但 skip 后面紧跟的那一支仍必须是 vipXpDelta(把它换成别的公式照样红)。
    assert.match(src, /vipXp:\s*(pushVoid\s*\?\s*\{\s*skip:\s*\w+\s*\}\s*:\s*)?(betCents > 0n\s*\n?\s*\?\s*)?\{\s*deltaCents:\s*vipXpDelta\(/,
      `${label}(${f})冲正的经验额不是由 vipXpDelta 算的 —— 另写一个公式就会退多或退少,两个方向都是资损`);
    assert.ok(!/xpBps/.test(src), `${label} 里出现了 xpBps —— 冲正侧不许自己解析那个已取消的旋钮`);
  }
  // ⚠️「六合彩整期冲正唯一不走共用件」那一段已随该功能整体下线(2026-09-22)一并删除 ——
  // lottery.ts 不再有任何冲正落点,不需要再对它钉 skip 子句或那条回退 SQL。
});

// ── ④ 入账点都改到(自研 / 三方 / 六合彩)—— 逐条钉,不合并 ────────────
// ⚠️「六合彩两处」已改为一处:「整期冲正」入账点随该功能整体下线(2026-09-22)一并删除。

test('④ 每个入账点算经验都只经 xpForBet / vipXpDelta,没有第二份换算', () => {
  // ⚠️ **2026-09-09(T02)整条收紧,不是改写法。** 签名多了第四个参数(场馆三态),
  // 所以每一条都把**那个参数一起钉进去** —— 放松成「只要出现 xpForBet 就算」等于拆掉
  // 这条守卫:一处漏传会静默按「没有场馆」算(恒 100%),而这一维决定发多少钱。
  // ⚠️ 两个钱包文件原来各只有一条松正则(`/vipXpDelta\(/`),那是**一条断言盖两个落点**
  // (下注 + 冲正各一处),删掉其中一处照样绿(纪律 ②⁷)。现在**逐处各一条**。
  // ⚠️ 复用上游解析的那几处要求**简写属性**(`{ venueKey }`):写成 `{ venueKey: undefined }`
  // 就是那条通道的场馆维度整个让开、恒按 100%,而那正是本条要抓的形态。
  const sites: Array<[string, string, RegExp]> = [
    ['src/games/engine.ts', '自研引擎',
      /const xpDelta = vipXpDelta\(args\.tenant, def\.code, args\.betAmount, \{ venueKey \}\)/],
    ['src/integrations/cryptogame/wallet.ts', '三方下注(cryptogame)',
      /const xpDelta = vipXpDelta\(tenant, game\.code, amount, \{ venueKey \}\)/],
    ['src/integrations/cryptogame/wallet.ts', '三方回滚(cryptogame)',
      /vipXpDelta\(rbTenant, rbGameCode, amount, \{ venueKey: rbVenueKey \}\)/],
    ['src/integrations/elitehubz/wallet.ts', '三方下注(elitehubz)',
      /const xpDelta = vipXpDelta\(tenant, game\.code, amount, \{ venueKey \}\)/],
    ['src/integrations/elitehubz/wallet.ts', '三方退款(elitehubz)',
      /vipXpDelta\(ctx\.tenant, ctx\.game\.code, betCents, \{ venueKey: ctx\.venueKey \}\)/],
    ['src/lib/cryptogameRecon.ts', '孤儿自愈',
      /vipXpDelta\(orphanTenant, bet\.gameCode \?\? '', remaining, \{ venueKey: orphanVenueKey \}\)/],
    ['src/lib/pendingRounds.ts', '挂单收口',
      /vipXpDelta\(tenant, gameCode \?\? '', total, \{ venueKey \}\)/],
    ['src/lib/lottery.ts', '六合彩·结算入账', /const xp = xpForBet\(tenant, code, cents, \{ venueKey \}\)/],
    // ⚠️「六合彩·整期冲正」一条已随该功能整体下线(2026-09-22)一并删除。
    ['src/lib/vipRewards.ts', '礼金门槛(本周期经验)',
      /xpForBet\(tenant, gameCode, cents, \{ venueKey: await venueKeyOf\(gameCode, kind\) \}\)/],
  ];
  for (const [f, label, re] of sites) {
    assert.match(code(read(f)), re, `${label}(${f})的经验入账点不见了或换了写法`);
  }
  // 反向「除了解析层,`src/` 里不许再有别的地方读 xpBps 去算钱」已并进 test/singleSiteRegistry.test.ts G2-21
  // (2026-09-11 T09;T08 · S-21 的两个已知实例一并搬过去)。豁免只剩解析层一个 —— 那一行的 allowed 也只有它,
  // 且登记表断言每条豁免都必须落在扫描面里:豁免项没了就要从表里拿掉,留着的话它就是哑的。
});

test('④b 礼金门槛与实时入账用同一个口径(不是各算一遍)', () => {
  // `periodXpByUser` 是周/月礼金「本周期经验」那道门槛的数据源。它要是自己乘一遍系数
  // (或者忘了乘),运营看到的数就与玩家真涨的对不上,而两处代码单看都对。
  const region = regionFrom(read('src/lib/vipRewards.ts'),
    'export async function periodXpByUser', '\n}\n', 'T12 · 礼金门槛的经验口径');
  const c = code(region);
  // 2026-09-09(T02):`xpOf` 变成 async 且多收一个 `kind`(系数按场馆行取价,归属要查库)。
  // 正则跟着**收紧**:折算仍然只交给 `xpForBet` 一家,且场馆那一维必须是**真解析出来的**
  // (`await venueKeyOf(...)`)—— 写死 `undefined` 的话运营配的行价一分不生效,而两处代码单看都对。
  assert.match(c, /const xpOf = async \(gameCode: string, cents: bigint, kind: 'inhouse' \| 'provider'\) =>\s*\n?\s*xpForBet\(tenant, gameCode, cents, \{ venueKey: await venueKeyOf\(gameCode, kind\) \}\);/,
    '门槛侧不再把折算交给 xpForBet 一家做,或者场馆这一维被写死让开了');
  assert.ok(!/turnoverCoef|coefBpsOf|effectiveTurnover/.test(c),
    '门槛侧自己又乘了一遍系数 —— 会把有效投注折两次,门槛比玩家真涨的低一半');
  assert.ok(!/gamePlaneKeys/.test(c),
    '门槛侧还在逐款游戏查五层继承键 —— 那三条查询算出来的值已经没人读了');
});

// ── ⑤ 不回溯:已经攒下的经验一分不许重算 ────────────────────────────────────
//
// 这一条没有「跑一次就红」的行为载体(它要的是**没有**某种东西),所以钉成登记表:
// 谁可以写 `User.vipXp`,一个不多。多出来一个,就得有人解释它为什么不是回填。

test('⑤ 不回溯:`User.vipXp` 的写入点是固定的四处,没有任何批量重算/回填', () => {
  const WRITERS: Record<string, string> = {
    'src/lib/vipXp.ts': '统一入账(increment)与冲正(GREATEST(0, …))两处原语',
    'src/games/engine.ts': '自研引擎结算时随局原子累加',
    // 「整期冲正的那条 SQL」已随该功能整体下线(2026-09-22)一并删除,只剩结算入账。
    'src/lib/lottery.ts': '六合彩结算入账',
  };
  const hits = repoFiles(/^(src|scripts|prisma)\/.*\.(ts|sql)$/).filter((f) => {
    const c = code(read(f));
    // 写 = 出现在 update/executeRaw 的赋值位置上;读(select / 传参)不算。
    return /vipXp:\s*\{\s*(increment|decrement|set)/.test(c) || /"vipXp"\s*=/.test(c);
  });
  // E2E 夹具自己造数据是正当的,不进登记表 —— 它们不在生产跑。
  const prod = hits.filter((f) => !f.startsWith('scripts/e2e-'));
  assert.deepEqual(prod.sort(), Object.keys(WRITERS).sort(),
    '`User.vipXp` 的写入点变了。新增的那个是不是在**重算历史经验**?\n'
    + '成长值决定 VIP 等级,等级决定返水费率与四档礼金金额 —— 重算一次,一批玩家的等级会当场跳变,\n'
    + '而 PRD D-3 与派单 §0 都写死了「不回溯」。真要加,先回答:它动的是哪些行、谁批的、怎么回退。');
  // 前置断言:扫描面塌了的话上面那条会以「两边都空」的方式恒真。
  assert.ok(hits.length >= 3, `只扫到 ${hits.length} 个写入点 —— 扫描面塌了,守卫在空转`);
  // 换口径的那一刻,没有任何迁移/回填脚本跟着跑。
  // 回填的形态是**不带 where 的批量写**(`updateMany` / 裸 UPDATE 全表)。
  // 判据只看写法,不看文件名里有没有 "backfill" —— 名字是可以随便起的。
  const scanned = repoFiles(/^(scripts|prisma)\/.*\.(ts|sql)$/);
  // 前置断言(T08 · S-22):下面是「零命中」断言,扫描面塌成 0 时它恒绿;上面那条 `hits.length >= 3`
  // 断的是另一个扫描面。已知实例各占 scripts / prisma 一侧。
  // ⚠️ `.sql` 那一支给不出已知实例:scripts/ 与 prisma/ 下目前一个 .sql 文件都没有,
  // 所以「只剩 .ts 那一支」这种塌法这里抓不到 —— 今天两者等价,有了 .sql 文件再补一个实例。
  assert.ok(scanned.length > 30, `前置断言:扫描面为空或塌了,只扫到 ${scanned.length} 个 scripts/prisma 文件`);
  for (const known of ['scripts/rewards-backfill.ts', 'prisma/seed.ts']) {
    assert.ok(scanned.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了一侧`);
  }
  const backfills = scanned.filter((f) => {
    const c = code(read(f));
    return /user\.updateMany\([^)]*vipXp/s.test(c) || /UPDATE\s+"User"\s+SET[^;]*vipXp[^;]*(?!WHERE)/i.test(c) && !/WHERE/i.test(c);
  });
  assert.deepEqual(backfills, [], '出现了会批量重算经验的脚本 —— 「不回溯」是 PRD D-3 与派单 §0 的硬要求');
});

// ── ⑥ 玩家端:不再报比例,只提醒不计成长的那一档(PRD §3.5)────────────────────

test('⑥ 游戏页:不再显示「经验 N%」;系数 0 才显示「本游戏不计成长」', () => {
  const region = regionFrom(read('src/lib/vipView.ts'),
    'export async function gameVipTag', '\n}\n', 'T12 · 游戏页标签');
  const c = code(region);
  assert.ok(!/经验 \$\{|gameXpBps/.test(c),
    '游戏页还在报「经验 N%」—— 那个数现在恒等于 100%,对玩家零信息量(PRD §3.5)');
  // 签名 2026-09-09 起多了一个 `CoefScope`(场馆三态)。正则跟着**收紧**,不放松成
  // 「出现 coefBpsOf 就算」—— 那等于拆掉这条守卫(它钉的是「判据与计提侧同一个函数」)。
  // T02 再收一格:那个参数必须是**真解析出来的** `coefVenueKey`,不是写死的 `undefined`
  //(写死 = 场馆这一维整个让开,行价配了也不生效,而页面看着一切正常)。
  assert.match(c, /coefBpsOf\(turnoverCoefOf\(tenant\.config\), gameCode, \{ venueKey: coefVenueKey \}\) <= 0/,
    '「不计成长」的判据不是读系数那个函数、或者没把真解析出来的场馆传进去');
  assert.match(c, /parts\.push\('本游戏不计成长'\)/, '系数 0 的游戏没有任何提示 —— 玩家打一整晚不涨经验而页面什么都不说');
  assert.match(c, /vipEnabled\(tenant\) &&/, '这句提示没跟 VIP 总开关 —— VIP 关着时全站都不涨经验,单说这一款是误导');
  // 打码那一半是 T10 交付的,与经验分开,本单零改动。
  assert.ok(!/gameWagerTag/.test(c), '经验这一半不许把打码标签卷进来(T10 刚验收)');
});

test('⑥a 游戏页:**查库失败走 `undefined`,不是 `null`** —— 抖一下不许说「本游戏不计成长」', () => {
  // 🔴 这一条钉的是本单最容易写错的一行。返水那一半原来是 `.catch(() => null)`,
  // 对返水那是对的(归不到 / 查不到都不显示);**照抄到系数这一侧就是资损级的误导**:
  // `null` = 「已解析,归不到任何场馆」→ 系数 0 → 玩家在一款**完全正常**的游戏上
  // 看到「本游戏不计成长」,而后台一切正常、零信号。
  const region = regionFrom(read('src/lib/vipView.ts'),
    'export async function gameVipTag', '\n}\n', 'T02 · 游戏页场馆解析');
  const c = code(region);
  // ① 解析只做一次(PRD §0:不许一笔注解析两次)。
  assert.equal((c.match(/venueOfGame\(/g) ?? []).length, 1,
    '同一笔请求解析了两次场馆 —— 经验与返水各查一遍,而它们本该读同一份结果');
  // ② 系数那一侧的失败档必须是 `undefined`。
  assert.match(c, /catch \{\s*venue = null;\s*coefVenueKey = undefined;\s*\}/,
    '系数那一侧的 catch 落了 null(或整个没有 catch)—— 一次查库抖动会让玩家'
    + '在一款正常游戏上看到「本游戏不计成长」');
  // ③ 反方向:那一行 `.catch(() => null)` 不许再回来(回来就是两档又被压成一个)。
  assert.doesNotMatch(c, /venueOfGame\([^\n]*\.catch\(\(\) => null\)/,
    '`venueOfGame(...).catch(() => null)` 又回来了 —— 「查库失败」与「未归属」被压成同一个 null');
  // ④ 返水那一半仍然把失败当「没归到」(它的 fail-closed 方向是对的,不许被顺手改掉)。
  // 2026-09-11 返水第二期:写法拆成两行(`cfg` 要留给「只在阶梯时做实时汇总」那一判),判据不变。
  assert.match(c, /const cfg = venue \? venueRateConfig\(block, venue\.key\) : null;\s*if \(venue && cfg\) \{/,
    '返水那一半不再按「归到了且定过价」才显示 —— 未归属时会显示一个编出来的数');
});

test('⑥b VIP 页规则句:说的是「有效投注」,不是那个已取消的旋钮', () => {
  const c = read('src/app/(promo)/vip/VipCenter.tsx');
  assert.ok(!/每游戏经验比例/.test(c),
    'VIP 页还在跟玩家说「每游戏经验比例」—— 那个旋钮已经取消了,这句话现在是假的');
  assert.match(c, /<b>经验值<\/b>:按<b>有效投注<\/b>累计/, 'VIP 页没说清经验按什么算');
  assert.match(c, /不计流水的游戏也不涨经验/, 'VIP 页没提「有的游戏不涨经验」这一档');
});

// ── ⑦ 旧页:编辑面已摘、名字已改、存量配置没被动 ──────────────────────────────

test('⑦ 旧页只剩只读总览:三个旋钮的输入框一个都不许回来', () => {
  const src = read('src/app/admin/game-plane/GamePlaneForm.tsx');
  const c = code(src);
  for (const [needle, label] of [
    ['value.xp', '经验比例(T12 取消)'],
    ['value.wager', '打码贡献(T09 搬走)'],
    ['knobToConfig', '五层旋钮的提交换算'],
  ] as const) {
    assert.ok(!c.includes(needle), `旧页又出现了「${label}」的编辑面 —— 这一页已经是只读总览`);
  }
  assert.ok(!/method: 'PUT'/.test(c),
    '旧页又开始提交了 —— 它现在不该向 `PUT /api/admin/tenant` 写任何东西');
  // ⚠️ **勘误(2026-09-08,T13)**:这里原来钉两件事 ——「路由是 `if (d.gamePlane !== undefined)`
  // 别被改成无条件覆盖」与「`gamePlaneKnobSpec` 要留着,T13 取存量值要用」。**两条都过期了**:
  // 前者的整个分支随写入口删掉(存量配置从此零写入方,比「有条件才写」更硬);
  // 后者查下来是**假的** —— 物化脚本 import 的是 `effectiveKnob` / `rebateSource`,
  // 从没用过那个换算层,它零消费方,已随 T13 删除。
  // 「存量配置零写入方」的正面守卫在 `test/venuePage.test.ts` ②(那边还扫全 `src/`),
  // 这里只留一条**本页视角**的:旧页不许再向那条 PUT 提交任何东西(上面 `method: 'PUT'` 那条)。
});

test('⑦b 第三次改名:菜单与页头是**同一个**新名字,地址没动', () => {
  const NEW = '生效值总览';
  const menu = read('src/lib/permissions.ts');
  assert.match(menu, new RegExp(`\\{ path: '/admin/game-plane', label: '${NEW}'`),
    `菜单项没改成「${NEW}」`);
  assert.match(read('src/app/admin/game-plane/GamePlaneForm.tsx'), new RegExp(`title="${NEW}"`),
    `页头没改成「${NEW}」—— 菜单与页头对不上,运营点进来会以为点错了`);
  // 地址是对外资产(书签、部署指南 href、拆页纪律第 3 条)。
  assert.match(menu, /path: '\/admin\/game-plane'/, '地址被改了 —— 那是对外资产');
  assert.match(read('src/lib/deploymentConfig.ts'), /href: '\/admin\/game-plane'/, '部署指南的 href 指空了');
  // 旧名字不许还在当**现名**用:跨页指路文案照着旧名写,运营在侧栏里找不到。
  const files = [...repoFiles(/^src\/.*\.(ts|tsx)$/)].filter((f) => f !== 'src/lib/retiredMechanisms.ts');
  const bad: string[] = [];
  for (const f of files) {
    for (const [i, line] of read(f).split('\n').entries()) {
      if (!/「经验比例」页|「打码与经验」页|「游戏返水规则」页/.test(line)) continue;  // 三个旧名都已退役
      if (/已退役|退役|已删|不再|取消|勘误|旧名/.test(line)) continue;   // 同一行说明它没了就放行
      bad.push(`${f}:${i + 1}  ${line.trim().slice(0, 90)}`);
    }
  }
  assert.deepEqual(bad, [], '还有跨页文案把旧页名当现名用:\n' + bad.join('\n'));
  assert.ok(files.length >= 200, `只扫到 ${files.length} 个文件 —— 扫描面塌了`);
  assert.ok(files.includes('src/app/admin/game-plane/GamePlaneForm.tsx'), '本批改的文件不在扫描面里');
});
