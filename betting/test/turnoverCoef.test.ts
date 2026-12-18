import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { COL } from '../src/lib/adminColumnWidths';
import {
  COEF_FULL_BPS, turnoverCoefOf, normalizeCoefMap, coefBpsOf, effectiveTurnoverCents,
  effectiveTurnoverOf, validateCoefBps, withGameCoef, withVenueCoef, coefExceptionCount,
  coefIsEmpty, type TurnoverCoefMap,
} from '../src/lib/turnoverCoef';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** 两个后台页面的落点 —— 2026-09-09(T03)起改系数的地方是**场馆页**,目录页只读。 */
const VENUES = 'src/app/admin/venues/VenuesClient.tsx';
const GAMES = 'src/app/admin/games/GamesClient.tsx';
/** 注释行不算命中 —— 全文件 grep 会把「解释为什么这么写」的那几行当成实现(纪律 ②′③)。 */
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*') && !t.startsWith('{/*');
}).join('\n');

// 有效投注系数。「算不算流水」只定一次:返水 / 打码 / 成长三方共读同一个系数。
//
// 2026-09-09 起是**两层**:场馆行价 + 逐游戏例外
// (PRD `2026-09-08-turnover-coef-by-venue` §3.1 / §3.2 / §3.3)。

/** 造一份两层 map(测试里显式写全两半,免得漏一半还看不出来)。 */
const M = (byGame: Record<string, unknown> = {}, byVenue: Record<string, unknown> = {}): TurnoverCoefMap =>
  ({ byVenue, byGame });
/** 「场馆解析不出来」那一档 —— 本文件里出现得最多,单独起个名字免得每处手写。 */
const NO_VENUE = { venueKey: undefined } as const;

// ── 取值口径 ───────────────────────────────────────────────────────────────

test('① 没配过 = 100%,金额逐位不变', () => {
  assert.equal(coefBpsOf(M(), 'dice', NO_VENUE), COEF_FULL_BPS);
  assert.equal(coefBpsOf(M(), 'dice', { venueKey: 'egame' }), COEF_FULL_BPS, '行价也没配');
  assert.equal(effectiveTurnoverOf(null, 'dice', 123_456_789n, NO_VENUE), 123_456_789n);
  assert.equal(effectiveTurnoverOf({}, 'dice', 1n, NO_VENUE), 1n);
  assert.equal(effectiveTurnoverOf({ turnoverCoef: {} }, 'dice', 999n, NO_VENUE), 999n);
});

test('② 配了例外 → 按例外算;50% 减半、0% 归零', () => {
  const cfg = { turnoverCoef: { byGame: { dice: 5_000, plinko: 0 } } };
  assert.equal(effectiveTurnoverOf(cfg, 'dice', 1_000n, NO_VENUE), 500n);
  assert.equal(effectiveTurnoverOf(cfg, 'plinko', 1_000n, NO_VENUE), 0n);
  assert.equal(effectiveTurnoverOf(cfg, 'limbo', 1_000n, NO_VENUE), 1_000n, '别的游戏不受影响');
});

test('③ BigInt 向下取整,零浮点(金额铁律)', () => {
  // 33.33% × 100 分 = 33.33 分 → 33 分。浮点会给 33.330000000000005。
  assert.equal(effectiveTurnoverCents(100n, 3_333), 33n);
  assert.equal(effectiveTurnoverCents(1n, 5_000), 0n, '1 分打五折 = 0 分,不是四舍五入到 1');
  // 大额不掉精度(Number 在 2^53 之外会失真)。
  assert.equal(effectiveTurnoverCents(9_007_199_254_740_993n, 5_000), 4_503_599_627_370_496n);
});

// ── 两层解析(PRD §3.2,D-2)────────────────────────────────────────────────
//
// 三档**各一条**,不合并:合并的话删掉中间那层照样绿(纪律 ②⁷)。

test('④a 例外 > 行价:同一款游戏既落在 50% 的行里、又有 30% 的例外 → 取 30%', () => {
  const map = M({ slot1: 3_000 }, { egame: 5_000 });
  assert.equal(coefBpsOf(map, 'slot1', { venueKey: 'egame' }), 3_000,
    '行价盖过了例外 ——「例外」的定义就是这一款不跟着行走');
});

test('④b 行价 > 默认:**新游戏进了已定价的行,不配置也继承**(本需求的核心目的)', () => {
  const map = M({}, { egame: 5_000 });
  assert.equal(coefBpsOf(map, '刚同步进来的新游戏', { venueKey: 'egame' }), 5_000,
    '新游戏没继承行价 —— 聚合商每批带进来几百款,一律拿默认 100% 而同行老游戏是 50%,'
    + '同一批游戏算法不一致,而没有任何东西会响。这正是本需求要修的那件事');
  assert.equal(coefBpsOf(map, '新游戏', { venueKey: '别的行' }), COEF_FULL_BPS, '别的行不受影响');
});

test('④c 默认 100%:两层都没命中', () => {
  assert.equal(coefBpsOf(M({ dice: 5_000 }, { live: 2_000 }), 'slot1', { venueKey: 'egame' }), COEF_FULL_BPS);
});

// ── 三态 `venueKey`(PRD §3.3,D-3)—— **本文件最要紧的三条** ────────────────
//
// 🔴 一句 `if (!venueKey) return 0` 就能把后两档合并掉,**而合并之后正常路径全绿**。
// 代价:一次数据库抖动让那段时间的经验永久不涨、流水已过退不回来、后台零信号。
// 三档各一条,**不许合并**(证伪:把实现改成 `if (!venueKey) return 0`,⑤c 必须红)。

test('⑤a `venueKey` 是字符串 → 正常走两层解析', () => {
  assert.equal(coefBpsOf(M({}, { egame: 5_000 }), 'slot1', { venueKey: 'egame' }), 5_000);
});

test('⑤b `venueKey` 是 **null**(已解析,归不到任何场馆)→ **0**,与返水/打码同向 fail-closed', () => {
  assert.equal(coefBpsOf(M({}, { egame: 5_000 }), 'slot1', { venueKey: null }), 0,
    '未归属没有 fail-closed —— 三个旋钮里只有它反向,禁用一行反而让经验涨得更快');
  // 未归属**压过逐游戏例外**:那是「这批游戏整体摘出经济规则」,不是「按哪个价」。
  assert.equal(coefBpsOf(M({ slot1: 8_000 }, {}), 'slot1', { venueKey: null }), 0);
  // 玩家侧白捡的信号:系数 ≤ 0 → 游戏页挂「本游戏不计成长」(`vipView.gameVipTag`)。
  assert.equal(effectiveTurnoverOf({ turnoverCoef: { byGame: { slot1: 8_000 } } }, 'slot1', 1_000n,
    { venueKey: null }), 0n);
});

test('⑤c `venueKey` 是 **undefined**(没解析出来 / 查库失败)→ **100%**,绝不跟着 null 写成 0', () => {
  // 🔴 这一档与 ⑤b **必须分开**。它是一次**临时故障**,不是一个配置状态:
  // 按 0 算的话,一次数据库抖动就让那一段时间的经验永久不涨(流水已过、退不回来),
  // 而故障恢复后没有任何东西会回来补,后台也不留一个信号。
  assert.equal(coefBpsOf(M(), 'slot1', NO_VENUE), COEF_FULL_BPS,
    '把「查不出来」当成了「未归属」—— 一次抖动的代价是玩家经验永久少涨');
  assert.equal(effectiveTurnoverOf({}, 'slot1', 1_000n, NO_VENUE), 1_000n);
  // 场馆这一维**让开**,但逐游戏例外照旧生效(它与归属无关)。
  assert.equal(coefBpsOf(M({ slot1: 3_000 }, { egame: 5_000 }), 'slot1', NO_VENUE), 3_000);
  // 行价读不到 —— 这正是"让开"的含义。
  assert.equal(coefBpsOf(M({}, { egame: 5_000 }), 'slot1', NO_VENUE), COEF_FULL_BPS);
});

// ── 旧平表兼容(PRD §3.1,D-1)—— 🔴 **本战役最承重的一条** ────────────────

test('⑥a 旧平表原样读成 `{ byGame: 平表 }` —— 逐款与改造前**逐位相同**', () => {
  // 一份**真实形状**的旧配置(改造前 `Tenant.config.turnoverCoef` 就长这样)。
  const legacy = { dice: 5_000, plinko: 0, hk6: 2_000, limbo: 7_500 };
  assert.deepEqual(turnoverCoefOf({ turnoverCoef: legacy }), { byVenue: {}, byGame: legacy },
    '旧平表没被读成「全是逐游戏例外」—— 存量租户配过的系数会全部静默回落 100%');
  // 逐款比对**改造前的期望值**(下面这张表是照旧实现手算的,不是从新实现里抄的)。
  const want: Record<string, bigint> = { dice: 500n, plinko: 0n, limbo: 750n, other: 1_000n };
  for (const [code, cents] of Object.entries(want)) {
    assert.equal(effectiveTurnoverOf({ turnoverCoef: legacy }, code, 1_000n, NO_VENUE), cents,
      `旧配置下 ${code} 的有效投注变了 —— 零迁移兼容破了`);
  }
  // 六合彩玩法码也照旧归并。
  assert.equal(effectiveTurnoverOf({ turnoverCoef: legacy }, 'hk6:tema', 1_000n, NO_VENUE), 200n);
  // ⚠️ 兼容读**必须在有场馆行价时也成立**:旧配置里没有 byVenue,那一层就该是空的,
  //    而不是把整张平表当成行价表来查(那样 `venueKey: 'dice'` 会读出 5000)。
  assert.equal(coefBpsOf(turnoverCoefOf({ turnoverCoef: legacy }), 'other', { venueKey: 'dice' }),
    COEF_FULL_BPS, '旧平表被当成行价表读了');
});

test('⑥b 判别式靠**形状**不靠版本号:平表里恰好有个叫 `byVenue` 的游戏码(值是数字)时,仍按旧平表读', () => {
  // 判别式写成 `raw.byVenue !== undefined` 或者 `v: 2` 版本键的话,这一份数据会被
  // 当成新形状 → 整张平表被丢掉 → 那个租户的系数全部回落 100%。
  const legacy = { byVenue: 5_000, byGame: 3_000, dice: 2_000 };
  assert.deepEqual(turnoverCoefOf({ turnoverCoef: legacy }), { byVenue: {}, byGame: legacy });
  assert.equal(coefBpsOf(turnoverCoefOf({ turnoverCoef: legacy }), 'dice', NO_VENUE), 2_000,
    '别的游戏的系数被一个叫 byVenue 的游戏码带没了');
  assert.equal(coefBpsOf(turnoverCoefOf({ turnoverCoef: legacy }), 'byVenue', NO_VENUE), 5_000,
    '那款真的叫 byVenue 的游戏,它自己的例外也要读得到');
});

test('⑥c 新形状:`byVenue` / `byGame` 任一是对象就按新形状读;另一半缺了当空表', () => {
  assert.deepEqual(normalizeCoefMap({ byGame: { dice: 5_000 } }), { byVenue: {}, byGame: { dice: 5_000 } });
  assert.deepEqual(normalizeCoefMap({ byVenue: { egame: 5_000 } }), { byVenue: { egame: 5_000 }, byGame: {} });
  // 只有一半是对象、另一半是数字(不该出现,但 jsonb 拦不住)—— 那一半当空表,不整份丢掉。
  assert.deepEqual(normalizeCoefMap({ byVenue: { egame: 5_000 }, byGame: 7 }),
    { byVenue: { egame: 5_000 }, byGame: {} });
  // `typeof null === 'object'` 与数组都不算子表,否则判别式会把旧平表误判成新形状。
  assert.deepEqual(normalizeCoefMap({ byVenue: null, dice: 5_000 }), { byVenue: {}, byGame: { byVenue: null, dice: 5_000 } });
  assert.deepEqual(normalizeCoefMap({ byGame: [1, 2], dice: 5_000 }), { byVenue: {}, byGame: { byGame: [1, 2], dice: 5_000 } });
});

test('⑦ 六合彩玩法码按彩种归并 —— 不归并的话目录页配的系数永远读不到(假配置面)', () => {
  // 计提拿到的是玩法计量码 `hk6:tema`,而游戏目录里只有 `hk6`。
  const cfg = { turnoverCoef: { byGame: { hk6: 2_000 } } };
  assert.equal(effectiveTurnoverOf(cfg, 'hk6:tema', 1_000n, NO_VENUE), 200n);
  assert.equal(effectiveTurnoverOf(cfg, 'hk6:zhengma', 1_000n, NO_VENUE), 200n, '各玩法同一档');
  assert.equal(effectiveTurnoverOf(cfg, 'hk6', 1_000n, NO_VENUE), 200n);
  // **行价那一层也要对六合彩成立**:各玩法码都归在同一行上。
  const row = { turnoverCoef: { byVenue: { lottery: 4_000 } } };
  for (const code of ['hk6', 'hk6:tema', 'hk6:zhengma']) {
    assert.equal(effectiveTurnoverOf(row, code, 1_000n, { venueKey: 'lottery' }), 400n,
      `六合彩 ${code} 没吃到行价`);
  }
  // 反过来:写入侧也归并,免得运营从两个入口写出两个键。
  assert.deepEqual(withGameCoef(M(), 'hk6:tema', 2_000), { byVenue: {}, byGame: { hk6: 2_000 } });
});

test('⑧ 越界的数**夹住**、不是数的**当没配继续往下**(两条容错方向不同,别合并;两层各判一次)', () => {
  // ── 逐游戏例外这一层
  assert.equal(coefBpsOf(M({ a: -1 }), 'a', NO_VENUE), 0, '负数 = 想表达不算,夹成 0');
  assert.equal(coefBpsOf(M({ a: 20_000 }), 'a', NO_VENUE), COEF_FULL_BPS, '不做加成,夹成 100%');
  assert.equal(coefBpsOf(M({ a: 5_000.9 }), 'a', NO_VENUE), 5_000, '小数向下取整');
  // ── 场馆行价这一层(**各判一次**:只在一层判的话,另一层的乱码会静默当成 0)
  assert.equal(coefBpsOf(M({}, { v: -1 }), 'a', { venueKey: 'v' }), 0);
  assert.equal(coefBpsOf(M({}, { v: 20_000 }), 'a', { venueKey: 'v' }), COEF_FULL_BPS);
  assert.equal(coefBpsOf(M({}, { v: 5_000.9 }), 'a', { venueKey: 'v' }), 5_000);
  // 乱码不是意图:当成 0 的话那款游戏**静默地一分返水都不发**,而后台看着一切正常。
  for (const junk of [null, undefined, '', '5000', NaN, {}, []] as unknown[]) {
    assert.equal(coefBpsOf(M({ a: junk }), 'a', NO_VENUE), COEF_FULL_BPS,
      `例外这一层:${String(junk)} 应当作没配`);
    assert.notEqual(coefBpsOf(M({ a: junk }), 'a', NO_VENUE), 0, '乱码被当成了 0');
    assert.equal(coefBpsOf(M({}, { v: junk }), 'a', { venueKey: 'v' }), COEF_FULL_BPS,
      `行价这一层:${String(junk)} 应当作没配`);
    assert.notEqual(coefBpsOf(M({}, { v: junk }), 'a', { venueKey: 'v' }), 0, '乱码被当成了 0');
  }
  // **乱码的例外要继续往下走到行价**,不是就地兜成 100%。
  assert.equal(coefBpsOf(M({ a: 'x' }, { v: 5_000 }), 'a', { venueKey: 'v' }), 5_000,
    '例外那一格是乱码时没有继续往下 —— 整行的定价被一个坏值挡住了');
});

test('⑨ config 整块坏了也不抛错(计提是 best-effort,抛错会连带吞掉这一笔)', () => {
  for (const bad of [null, undefined, 'x', 42, [], { turnoverCoef: 'x' }, { turnoverCoef: [1, 2] }] as unknown[]) {
    assert.deepEqual(turnoverCoefOf(bad), { byVenue: {}, byGame: {} });
    assert.equal(effectiveTurnoverOf(bad, 'dice', 100n, NO_VENUE), 100n);
  }
});

// ── 写入口径 ───────────────────────────────────────────────────────────────

test('⑩ 只存例外:改回 100% 是**删键**,不是存 10000;两个写入口各改自己那一半', () => {
  assert.deepEqual(withGameCoef(M({ dice: 5_000 }), 'dice', COEF_FULL_BPS), M());
  assert.deepEqual(withGameCoef(M({ dice: 5_000, limbo: 0 }), 'dice', COEF_FULL_BPS), M({ limbo: 0 }));
  assert.deepEqual(withVenueCoef(M({}, { egame: 5_000 }), 'egame', COEF_FULL_BPS), M());
  // 🔴 **改一半不许动另一半**:两块住在同一个 `turnoverCoef` 键里,整块替换的话
  // 后保存的一块会把另一块打回旧值,而两处代码单看都对(PRD §7 风险⑤)。
  const both = M({ dice: 5_000 }, { egame: 4_000 });
  assert.deepEqual(withGameCoef(both, 'limbo', 2_000), M({ dice: 5_000, limbo: 2_000 }, { egame: 4_000 }));
  assert.deepEqual(withVenueCoef(both, 'live', 3_000), M({ dice: 5_000 }, { egame: 4_000, live: 3_000 }));
  // 不改入参(调用方在 updateTenantConfig 的锁内回调里整块赋回)。
  assert.deepEqual(both, M({ dice: 5_000 }, { egame: 4_000 }));
});

test('⑪ 「例外 M 款」只数逐游戏那一半,不许把两个**结构键**当成游戏码', () => {
  // 改形状之前它遍历整张平表;照旧写法在新形状下会数出 `byVenue` / `byGame` 两项 ——
  // 后台写着「例外 2 款」,运营翻遍目录也找不到那两款。
  assert.equal(coefExceptionCount(M({ dice: 5_000, limbo: 0 })), 2);
  assert.equal(coefExceptionCount(M()), 0);
  assert.equal(coefExceptionCount(M({}, { egame: 5_000, live: 2_000 })), 0, '行价不是「例外 M 款」的 M');
  assert.equal(coefExceptionCount(M({ dice: 10_000 })), 0, '存量里混进来的 100% 不算例外');
  assert.equal(coefExceptionCount(M({ dice: 'x' })), 0, '乱码当没配,不算例外');
  // 旧平表经兼容读之后,数出来的与改造前一样。
  assert.equal(coefExceptionCount(turnoverCoefOf({ turnoverCoef: { dice: 5_000, limbo: 0 } })), 2);
});

test('⑫ `coefIsEmpty`:新形状下顶层恒有两个键,不能再拿 `Object.keys().length` 判空', () => {
  assert.equal(coefIsEmpty(M()), true);
  assert.equal(Object.keys(M()).length, 2, '前置断言:顶层恒有两个键,所以旧写法恒为真');
  assert.equal(coefIsEmpty(M({ dice: 5_000 })), false);
  assert.equal(coefIsEmpty(M({}, { egame: 5_000 })), false);
});

test('⑬ 写入校验:非整数 / 越界被拒', () => {
  assert.equal(validateCoefBps(0), null);
  assert.equal(validateCoefBps(COEF_FULL_BPS), null);
  assert.equal(validateCoefBps(5_000.5), 'not_integer');
  assert.equal(validateCoefBps('5000'), 'not_integer');
  assert.equal(validateCoefBps(-1), 'out_of_range');
  assert.equal(validateCoefBps(10_001), 'out_of_range');
});

// ── 结构守卫 ───────────────────────────────────────────────────────────────

test('⑨ 本层无 IO(引了 prisma 就不再是纯层,断言从此要连库跑)', () => {
  const src = read('src/lib/turnoverCoef.ts');
  assert.ok(src.length > 1_000, '源文件没读到 —— 守卫在空转');
  const imports = [...src.matchAll(/^\s*import\s.*$/gm)].map((m) => m[0]).join('\n');
  assert.ok(imports.length > 0, '一条 import 都没解析到 —— 守卫在空转');
  assert.doesNotMatch(imports, /prisma|['"]server-only['"]|\.\/games'|gameCategories/,
    '纯层拉进了带 IO 的模块');
});

test('⑩ **写请求体的每个键都必须在新路由的 zod 里**(少一个 = 静默丢弃)', () => {
  // `z.object()` 默认剥掉未声明的键、不报错不警告(2026-08-06 提现三键实撞:
  // 运营开了白名单、界面显示开着、保存时被吃掉,两道防盗提币的闸一直是关的)。
  //
  // 2026-09-09(T03)起写请求体是**两份**(行价 / 例外),各自都是事实源 ——
  // 只扫其中一份的话,另一份漏了键照样绿。
  const spec = read('src/lib/turnoverCoef.ts');
  const route = code(read('src/app/api/admin/turnover-coef/route.ts'));
  const ifaces = ['CoefWriteVenueBody', 'CoefWriteGameBody'];
  let total = 0;
  for (const name of ifaces) {
    const at = spec.indexOf(`interface ${name}`);
    assert.ok(at > 0, `${name} 不在纯层里 —— 写请求体的事实源没了,这条守卫无从判起`);
    const iface = spec.slice(at);
    const keys = [...iface.slice(0, iface.indexOf('\n}')).matchAll(/^\s{2}(\w+)\s*[?:]/gm)].map((m) => m[1]);
    assert.ok(keys.length >= 3, `没解析出 ${name} 的键(只找到 ${keys.length} 个)—— 守卫在空转`);
    total += keys.length;
    // **逐个键各一条断言**,不用 some 合并:合并的话删掉其中一个键照样绿(纪律 ②⁷)。
    for (const k of keys) {
      assert.match(route, new RegExp(`\\b${k}:\\s*z\\.`), `${name}.${k} 不在 PUT 的 zod 里 —— 运营改了会被静默丢弃`);
    }
  }
  assert.equal(total, 6, '两份请求体一共应有 6 个键(scope/venueKey/bps + scope/gameCode/bps)');
  assert.match(route, /cfg\.turnoverCoef = /, 'zod 收了但没写进 config —— 假配置面的另一半');
});

test('⑩′ **判别式写在请求里,不由服务端猜**(照 `api/admin/games/bulk`)', () => {
  // 靠「有没有传 venueKey」推断的形态:一次前端笔误就把「给这一行定价」写成
  // 「给这款游戏定例外」——两块住在同一个配置键里,而两边都会返回成功。
  const route = code(read('src/app/api/admin/turnover-coef/route.ts'));
  assert.match(route, /z\.discriminatedUnion\('scope',/, 'PUT 不是判别式联合 —— 两种写入会混');
  // 两支各一条(合并成「文件里出现过 scope」的话,删掉其中一支照样绿)。
  assert.match(route, /scope: z\.literal\('venue'\)/, '行价那一支不在判别式里');
  assert.match(route, /scope: z\.literal\('game'\)/, '例外那一支不在判别式里');
  // 分流也要按判别式走,不许回头去看「传没传 venueKey」。
  assert.match(route, /if \(d\.scope === 'venue'\)/, '服务端没按 scope 分流');
  assert.doesNotMatch(route, /if \(d\.venueKey\)|venueKey !== undefined/,
    '又开始靠「有没有传 venueKey」猜意图了');
});

test('⑩″ 两块互不覆盖:同时改行价与例外,**两者都保住**(PRD §7 风险⑤)', () => {
  // 场馆列表那一列写 `byVenue`、下方例外板块写 `byGame`,**住在同一个 `turnoverCoef` 键里**。
  // 整块提交的话后保存的一块会把另一块打回旧值,而两处代码单看都对。
  // 先真跑一遍两次写入(接口那一层就是这么用的:锁内读 → with* → 整块赋回)。
  const start = M({ dice: 3_000 }, { egame: 5_000 });
  const afterVenue = withVenueCoef(start, 'live', 4_000);
  const afterBoth = withGameCoef(afterVenue, 'plinko', 2_000);
  assert.deepEqual(afterBoth, M({ dice: 3_000, plinko: 2_000 }, { egame: 5_000, live: 4_000 }),
    '先改行价再改例外,有一半被打回去了');
  // 反过来的顺序同样成立 —— 「后写的赢」这种缺陷只在其中一个方向上出现。
  const other = withVenueCoef(withGameCoef(start, 'plinko', 2_000), 'live', 4_000);
  assert.deepEqual(other, afterBoth, '换个先后顺序,结果就不一样了');

  // 接线:路由真的用这两个各改一半,**且没有整块替换**(纪律 ②⁗:纯函数写对了、
  // 接错地方,故障形态一模一样)。
  const route = code(read('src/app/api/admin/turnover-coef/route.ts'));
  assert.match(route, /cfg\.turnoverCoef = withVenueCoef\(cur, d\.venueKey, d\.bps\)/, '行价那一支没只改 byVenue');
  assert.match(route, /const next = withGameCoef\(cur, d\.gameCode, d\.bps\)/, '例外那一支没只改 byGame');
  assert.doesNotMatch(route, /cfg\.turnoverCoef = \{/, '路由整块替换了 turnoverCoef —— 另一半会被打回旧值');
  // 写入必须在锁内回调里(`Tenant.config` 的唯一写入口)。
  assert.match(route, /updateTenantConfig\(tenantId, \(cfg\) => \{/, '写入不在 updateTenantConfig 的回调里');
});

test('⑩‴ 审计:行价与例外**各留一条**,改前改后都留痕,行价那条带「影响 N 款」', () => {
  const route = code(read('src/app/api/admin/turnover-coef/route.ts'));
  // 两条各一条断言(合成「文件里出现过 writeAudit」的话,删掉其中一条照样绿)。
  assert.match(route, /action: 'venue\.turnoverCoef\.set'/, '改行价没有留审计');
  assert.match(route, /action: 'game\.turnoverCoef\.set'/, '改例外没有留审计');
  const venueAudit = regionFrom(route, "action: 'venue.turnoverCoef.set'", '});', '行价审计');
  assert.match(venueAudit, /beforeBps: before, afterBps: d\.bps/, '行价审计没有改前改后');
  assert.match(venueAudit, /affectedGames/, '行价审计没写「影响 N 款」—— 事后说不出这次改价动了谁');
  const gameAudit = regionFrom(route, "action: 'game.turnoverCoef.set'", '});', '例外审计');
  assert.match(gameAudit, /beforeBps: before, afterBps: after/, '例外审计没有改前改后');
  // 「影响 N 款」必须**喂同一份归属**(`venueOfGame`),不许照成员规则再拼一遍。
  assert.match(route, /venueOfGame\(tenantId, g\.code, kind\)/, '归属不是喂 venueOfGame 算的');
});

test('⑪ 新路由用 `games.manage`(D-20:走 tenant PUT 的话只持 games.manage 的运营保存必被拒)', () => {
  const route = code(read('src/app/api/admin/turnover-coef/route.ts'));
  // 两个方法各钉一条 —— 合成「文件里出现过」的话,删掉其中一个的 scope 照样绿。
  const scopes = [...route.matchAll(/adminScope\('([^']+)'/g)].map((m) => m[1]);
  assert.equal(scopes.length, 2, 'GET / PUT 各应有一次 adminScope');
  for (const s of scopes) assert.equal(s, 'games.manage', 'PRD D-8:系数列与游戏目录同一把钥匙');
  assert.match(route, /tenantOnly: true/, '租户配置,不许跨租户写');
  // 写入必须经唯一写入口(money-and-ledger:Tenant.config 的锁内读改写)。
  assert.match(route, /updateTenantConfig\(/, '绕过 updateTenantConfig 会丢更新');
});

test('⑫ **这个字段真的有人读**:返水计提乘了系数(合入清单第 5 条)', () => {
  const accrual = code(read('src/lib/rebateAccrual.ts'));
  // 钉「计提里真的调了它」,不是「文件里出现过这个名字」——
  // 后者在删掉调用之后照样绿(import 那一行还留着同名字符串)。
  // 签名 2026-09-09 起多了一个 `CoefScope`(场馆三态)。正则跟着**收紧**到「第四个参数
  // 必须是 `{ venueKey: … }`」,不放松成「出现 effectiveTurnoverOf 就算」——
  // 放松等于拆掉这条守卫,而它钉的正是「计提真的乘了系数」。
  // ⚠️ **2026-09-09(T02)再收一格,不是改写法。** 场馆解析接上之后,这两处传的必须是
  // **真解析出来的场馆 key**,不再是写死的 `undefined` —— 写死 = 场馆这一维整个让开,
  // 运营在场馆页配的行价一分不生效,而后台看着一切正常(「假配置面」的标准形态)。
  assert.match(accrual, /const betCents = effectiveTurnoverOf\(tenant\.config, gameCode, args\.betCents, \{ venueKey: venue\.key \}\)/,
    '实时计提没乘系数,或者没把解析出来的场馆传进去');
  assert.match(accrual, /const eff = \(gameCode: string, cents: bigint, venueKey: string\) =>\s*\n?\s*effectiveTurnoverOf\(tenant\.config, gameCode, cents, \{ venueKey \}\)/,
    '日结没有系数换算,或者场馆这一维被写死让开了');
  // **实时那一路:归属解析必须排在系数之前**(PRD §3.2 —— 行价这一层要先知道归哪一行)。
  // 顺序反了不会报错:`venue` 还没定义的写法编译不过,而「先算系数再解析」编译得过、
  // 只是行价永远读不到。判据钉位置关系。
  const iVenue = accrual.indexOf('const venue = await venueOfGame(tenant.id, gameCode, args.kind);');
  const iCoef = accrual.indexOf('const betCents = effectiveTurnoverOf(');
  assert.ok(iVenue > 0 && iCoef > 0, '前置断言:实时计提的两个锚点丢了 —— 这条守卫在空转');
  assert.ok(iVenue < iCoef, '实时计提还是先算系数再解析场馆 —— 行价那一层永远读不到');
  // 日结四个来源**逐个各一条**(合并成「至少有一处调了 eff」的话,漏掉其中一源照样绿)。
  // 第三个参数一并钉住:传 `d.gk` 才是「那次解析已经做过了,不再查一遍」。
  assert.match(accrual, /add\(r\.userId, d, eff\(r\.game, r\._sum\.betAmount \?\? 0n, d\.gk\)\)/, '自研注单没乘系数');
  assert.match(accrual, /add\(p\.userId, d, eff\(p\.gameCode, p\._sum\.amount \?\? 0n, d\.gk\)\)/, '三方注单没乘系数');
  assert.match(accrual, /subRefund\(r\.userId, d, eff\(r\.gameCode, r\.refundCents, d\.gk\)\)/,
    '回滚没乘系数 —— 下注打折而回滚全额减,会吃掉同场馆别的游戏的返水');
  assert.match(accrual, /add\(b\.userId, d, eff\(code, b\._sum\.amountCents \?\? 0n, d\.gk\)\)/, '六合彩注单没乘系数');
  // 日结那一路**不许为系数再查一次库**:`daily()` 已经解析过了(`d.gk` 就是场馆 key)。
  // 2026-09-11(返水第二期):汇总那一段从 `settleDailyRebateForDate` 抽成了 `aggregateDailyVenueBuckets`
  // (次日结算与返水页「今日已打」共用),区间跟着搬到那个函数 —— 判据一个字没改。
  const dy = regionFrom(accrual, 'export async function aggregateDailyVenueBuckets', 'export async function todayDailyVenueTurnover', 'T02 · 日结不许重复解析');
  assert.equal((dy.match(/venueOfGame\(/g) ?? []).length, 1,
    '日结为了拿系数的场馆又查了一次库 —— `daily()` 的结果里就有(`d.gk`)');
});

test('⑬ 分桶键已改成场馆 key,且**没有 default 兜底**(2026-09-07 战役 T04 兑现)', () => {
  // 这一条原来写的是「本轮不动,T04 才改场馆语义」—— T04 改了,所以判据跟着翻面。
  // ⚠️ **`rt:` / `dy:` 两个前缀必须留着**(PRD §0):它们防的是同一天同一用户的
  // 实时行与日结行撞 `(tenant,user,dateKey,groupKey)` 唯一键,与场馆无关。
  // 少了前缀的形态是实时那行把日结那行盖掉,那一组的日结返水静默消失。
  const accrual = code(read('src/lib/rebateAccrual.ts'));
  assert.match(accrual, /const rtKey = \(venueKey: string\) => `rt:\$\{venueKey\}`/,
    '实时分桶键不再是场馆 key(或前缀没了)');
  assert.match(accrual, /const dyKey = \(venueKey: string\) => `dy:\$\{venueKey\}`/,
    '日结分桶键不再是场馆 key(或前缀没了)');
  // **没有默认桶**:归不到场馆的注不该计提,兜进一个叫 `default` 的桶
  // 等于把已经拆掉的「默认层」换个名字建回来,而它的失败形态是钱按错的档发出去。
  assert.doesNotMatch(accrual, /\?\? 'default'/,
    "分桶键又出现了 `?? 'default'` 兜底 —— 新模型没有默认行,归不到场馆就不计提");
});

test('⑭ `settings.manage` 那条路由**不许**也能写系数(D-20 的另一半)', () => {
  // 判据第 5 条要求「只持 settings.manage 的**不能**保存系数」。
  // 把 turnoverCoef 顺手加进 tenant PUT 的 zod,就等于开了第二条写入口、
  // 而那条是 settings.manage —— 权限判据当场失效,且没有任何东西会红。
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  assert.ok(route.length > 5_000, '源文件没读到 —— 守卫在空转');
  assert.match(route, /adminScope\('settings\.manage'/, '前置断言:这条路由确实是 settings.manage');
  assert.doesNotMatch(route, /turnoverCoef\s*:\s*z\./, 'turnoverCoef 进了 tenant PUT 的 zod —— settings.manage 也能改系数了');
  assert.doesNotMatch(route, /cfg\.turnoverCoef/, 'tenant PUT 写了 turnoverCoef —— 第二条写入口');
  // 反过来也要成立:那条 PUT 是**逐键 patch**、不是整包替换,所以本单新加的这一块
  // 不会在运营保存站点设置时被抹掉。整包替换的话系数会随便一次保存就消失。
  assert.doesNotMatch(route, /cfg = \{[^}]*\};/, 'tenant PUT 变成整包替换了 —— 别的写者的键会被抹掉');
});

test('⑮ **运营点得到**:场馆页那一列能改行价,且真的调那条路由(合入清单第 3 条)', () => {
  // 「代码在读、没人改得了」是假配置面的镜像,同样不许合入。
  // 2026-09-09(T03)起**改系数的地方是场馆页**,不再是游戏目录页(D-6)。
  const page = code(read(VENUES));
  assert.ok(page.length > 10_000, '源文件没读到 —— 守卫在空转');
  // 钉**落点**(运营到得了哪儿),不钉实现机制。四件事各一条 ——
  // 合成「文件里出现过 turnover-coef」的话,删掉其中任何一件照样绿(纪律 ②⁷)。
  assert.match(page, /key: 'coef', width: COL\.money/, '场馆页没有投注系数列');
  // 表头那句人话(PRD §3.4):三张表长得一样,不说的话运营会以为这里也在配「发多少钱」。
  const head = regionFrom(page, "<Tooltip title=\"这一列配的是", '</Tooltip>', 'T03 · 系数列表头');
  assert.match(head, /计算基数/, '表头没说清这一列配的是流水基数,不是费率');
  assert.match(head, /投注系数<\/span>/, '表头文字不见了 —— tooltip 包空了');
  // 字符串 prop 里不许写 markdown:`**…**` 进 antd 会**原样显示成星号**(admin-design)。
  assert.doesNotMatch(head, /\*\*/, '表头 tooltip 里写了 markdown 星号,运营会看到字面的 **');
  assert.match(page, /<CoefCell\s/, '系数列没有渲染那一格 —— 「文件里有组件」不等于「运营到得了」');
  assert.match(page, /fetch\('\/api\/admin\/turnover-coef'\)/, '页面没有读侧取数,那一列只会一直显示「…」');
  const save = regionFrom(page, 'const saveCoef = useCallback(', '\n  }, [message]);', '系数保存动作');
  assert.match(save, /method: 'PUT'/, '页面没有写侧调用 —— 改完保存不了');
  assert.match(save, /'\/api\/admin\/turnover-coef'/, '写侧打到了别的接口上');
  // **两种 scope 各一条**:合并的话删掉其中一块的写入照样绿。
  assert.match(page, /saveCoef\(\{ scope: 'venue', venueKey: key, bps \}\)/, '行价那一块没有写侧');
  assert.match(page, /saveCoef\(\{ scope: 'game', gameCode: code, bps \}\)/, '例外那一块没有写侧');
  // 失败要出声:静默失败在这条路径上的形态是「以为改了、而计提照旧按老值走」。
  // 只持 `settings.manage` 的运营在这里看到的就是服务端那句 403,不是什么都没发生。
  assert.match(save, /message\.error\(e instanceof Error \? e\.message : '保存失败'\)/, '保存失败没有透出原因');
  // 二次确认 + 回显改前改后(admin-design:动钱/不可逆 → Modal 二次确认 + 关键数字回显)。
  assert.match(page, /<CoefModal\s/, '改系数没有二次确认弹窗');
  assert.match(page, /改前 \{coefText\(target\?\.beforeBps\)\}/, '弹窗没有回显改前的值');
});

test('⑮′ **游戏目录页那一列改只读**,显示生效值 + 指路(D-6)', () => {
  // 同一个数两处可改,两处必然显示得不一样。这一页那一列的价值是**查**,不是**改**。
  const page = code(read(GAMES));
  assert.ok(page.length > 10_000, '源文件没读到 —— 守卫在空转');
  assert.match(page, /title: '投注系数'/, '目录页那一列没了 —— 只读不等于撤掉,运营还要在游戏上下文里查它');
  // 写侧必须**整个不在**:留着的话场馆页配的行价会被逐游戏例外静默覆盖。
  assert.doesNotMatch(page, /const saveCoef = /, '目录页又能改系数了 —— 同一个数两个入口');
  assert.doesNotMatch(page, /function CoefModal\(/, '目录页又有了改系数的弹窗');
  assert.doesNotMatch(page, /setCoefEdit/, '目录页还留着「改」那条路');
  // 显示的必须是**生效值**(服务端算的),不是页面自己按 byVenue 拼的第二份口径。
  assert.match(page, /<CoefCell bps=\{coefEff\[r\.code\]\} loading=\{coefLoading\} \/>/, '那一列显示的不是服务端给的生效值');
  assert.match(page, /turnover-coef\?codes=/, '没有按本页可见的码取生效值');
  // 指路:**真链接**,不是一句让人自己去菜单里找的话。
  assert.match(page, /<Link href="\/admin\/venues">/, '只读了却没说去哪儿改 —— 运营会以为是权限不够或页面坏了');
  // 例外概况留着(只读不等于不给看):例外表只存非 100%,而目录两千多款、服务端分页 ——
  // 没有这份概况的话运营要翻一百多页才数得出「到底有哪几款不是 100%」。
  assert.match(page, /共 \{coefTotal\} 款 · 例外 \{coefItems\.length\} 款/, '没有「共 N 款 · 例外 M 款」概况');
});

test('⑯ 场馆页块一:「从没配过」与「配了 X%」看得出区别,且每行说得出压着几款例外', () => {
  const page = code(read(VENUES));
  // 库里只存非 100% 的行(改回 100% = 删键),所以键在不在就是「有没有人定过价」。
  // 两者行为一样,但「哪几行还没轮到」是运营唯一能据以下手的信息。
  assert.match(page, /bps === undefined\s*\n?\s*\? <Text type="secondary">默认 100%<\/Text>/,
    '「从没配过」和「配了值」长得一样了 —— 运营看不出哪几行还没定价');
  // 例外数那一列:行价定完了,得知道谁没跟着走(PRD §7 风险⑩)。
  assert.match(page, /title: '例外', key: 'coefEx'/, '场馆表没有「这一行压着几款例外」');
  assert.match(page, /coef\.exceptionsByVenue\[c\.key\] \?\? 0/, '父行的例外数不是把子行加起来的');
});

test('⑰ 场馆页块二:例外板块四要素齐,已下架的码不藏起来,加例外有入口', () => {
  const page = code(read(VENUES));
  const cols = regionFrom(page, 'const exColumns = useMemo(', '], [coefBusy, venueName]);', 'T03 · 例外表列定义');
  // 四样缺一不可(PRD §3.4 块二):只显示游戏和数值的话,运营看不出自己在偏离什么。
  // **逐列各一条**,不合并 —— 合并的话撤掉其中一列照样绿(纪律 ②⁷)。
  assert.match(cols, /title: '游戏'/, '例外表没有游戏名');
  assert.match(cols, /title: '归属场馆'/, '例外表没说这一款归哪个场馆');
  assert.match(cols, /title: '那一行的行价'/, '例外表没说它在偏离什么');
  assert.match(cols, /title: '例外值'/, '例外表没有例外值');
  assert.match(cols, /title: '生效说明'/, '例外表没说它此刻生不生效 —— 未归属会压过例外');
  // 已从目录消失的码**不过滤掉**:藏起来的话「例外 M 款」与列出来的行数对不上。
  assert.match(cols, /已不在目录里/, '目录里没有的码被藏起来了(或没有说明)');
  // 未归属压过例外 —— 这一档必须说出来,否则运营配了半天不知道为什么不生效。
  assert.match(cols, /未归属 —— 按 0 算/, '未归属那一档没有生效说明');
  // 加例外的入口 + 取消例外的出口,各一条。
  assert.match(page, /setPick\(v \?\? null\)/, '例外板块没有挑游戏的下拉');
  assert.match(page, /设为例外/, '没有「加一款例外」的入口');
  assert.match(page, /取消例外/, '加得进去、取不出来');
});

test('⑱ 禁用一行的二次确认**说出后果**:款数 + 三样(不返水 / 打码 0% / 不涨经验)', () => {
  // `venueSpec` 解析时跳过 `enabled=false` 的行,所以禁用一行 = 那批游戏变成未归属,
  // 而未归属是 fail-closed 的 0(PRD §3.3 改判)。经验那一样是本次新加的,
  // 运营不会自己想到 —— 不说的话表现是玩家那边突然不涨经验而后台看着一切正常。
  const page = code(read(VENUES));
  const region = regionFrom(page, 'title={`禁用场馆「${r.name}」?`}', '</Popconfirm>', 'T03 · 禁用确认');
  assert.match(region, /款游戏/, '没说这一行收着几款游戏');
  assert.match(region, /counts\[r\.key\]/, '款数不是那一列的同一个数 —— 两处对不上比不显示更糟');
  // 三样**各一条**,不合并成一个正则:少说一样照样绿。
  assert.match(region, /不返水/, '没说不返水');
  assert.match(region, /打码 0%/, '没说打码 0%');
  assert.match(region, /也不涨经验/, '没说不涨经验 —— 这一样是 D-3 改判新加的');
  // 启用方向不该也弹确认(它只把闸打开,不咬人)。
  assert.match(page, /onClick=\{\(\) => void toggle\(r, true\)\}/, '启用也被塞进二次确认了');
});

test('⑲ 场馆页两张表:每列都写 width、都取自档位常量,`scroll.x` 恰好等于列宽之和', () => {
  // 主表那一张由 `test/venuePage.test.ts` 钉;这里钉**本单新加的例外表**
  // (比列宽和大 → `fixed:'right'` 的操作列盖住左邻列;比可用宽大 → 挂无谓横滚条)。
  const src = read(VENUES);
  const cols = regionFrom(src, 'const exColumns = useMemo(', '], [coefBusy, venueName]);', 'T03 · 例外表列定义');
  const widths = [...cols.matchAll(/\bwidth: ([^,\n]+),/g)].map((m) => m[1].trim());
  assert.equal(widths.length, 6, `解析出 ${widths.length} 个 width —— 解析口径变了,或真的加/少了列`);
  const tiers = new Set([...Object.keys(COL).map((k) => `COL.${k}`), 'COL_NAME', 'COL_TEXT', 'COL_NOTE']);
  for (const w of widths) {
    assert.ok(tiers.has(w.replace(/\(\d+\)$/, '')), `列宽 ${w} 不是档位常量 —— 档位在 src/lib/adminColumnWidths.ts`);
  }
  const scroll = regionFrom(src, 'const exScrollX =', ';', 'T03 · 例外表 scroll.x').replace('const exScrollX =', '');
  assert.deepEqual(
    scroll.split('+').map((t) => t.trim()).sort(),
    [...widths].sort(),
    'exScrollX 与列宽之和对不上',
  );
  assert.match(code(src), /scroll=\{\{ x: exScrollX \}\}/, '算出来的宽度没喂给表格');
});
