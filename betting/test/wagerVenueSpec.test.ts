import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { TENANT_MENUS } from '../src/lib/permissions';
import { CONFIG_ITEMS } from '../src/lib/deploymentConfig';
import {
  WAGER_FULL_BPS, WAGER_BLOCK_KEYS, wagerBlockOf, venueWagerBps, isWagerExcluded,
  pricedVenueCount, wagerScopeV2Of, isWagerScopeV2, resolveWagerBpsV2,
  type WagerBlock,
} from '../src/lib/wagerVenueSpec';
import { wagerScopeSnapshot, promoWagerScope } from '../src/lib/gamePlane';
import { groupVenuesByCategory, UNKNOWN_CATEGORY_ORDER } from '../src/lib/venueGroupSpec';

// 打码贡献按场馆(战役 T09,PRD `2026-09-07-rebate-venue-split` §3.4)。
//
// 这个文件钉五类东西:
//  ① 🔴 **默认值方向**(本文件第一条,也是本战役最坏的失败形态);
//  ② **取值口径**(纯层,喂真实数据形状跑一遍,不是 grep):系数 → 排除 → 场馆;
//  ③ **存量兼容**:`v` 缺失的快照走旧解析器,旧解析器一行不动;
//  ④ **配置面与读方成对**:zod 逐键、5 个冻结点逐个各钉一条;
//  ⑤ 新页面四样同批(菜单 / 图标 / 部署指南 / 列宽)+ 首屏真的直出 + 旧页只剩经验。

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
/** 去注释:本批注释里大量出现被断言的那些名字,不滤掉守卫会被自己的说明喂饱。 */
const code = (s: string) => s
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const SPEC = 'src/lib/wagerVenueSpec.ts';
const ROUTE = 'src/app/api/admin/wager-rules/route.ts';
const PAGE = 'src/app/admin/wager-rules/page.tsx';
const CLIENT = 'src/app/admin/wager-rules/WagerRulesClient.tsx';
const BONUS = 'src/lib/bonus.ts';
const OLDFORM = 'src/app/admin/game-plane/GamePlaneForm.tsx';

// ══ ① 🔴 默认值方向 ═══════════════════════════════════════════════════════════
//
// 本战役最坏的一种失败形态,而它只差一个默认值:T09 交付时 `wager.byVenue` 是**空的**
// (物化是 T11),如果把「没定过价」也当成 0%,**每一笔新发的奖金都永远打不完码** ——
// 玩家的钱锁死在奖金里,而后台每一页都正常、账目全对、零报错。

test('🔴 `byVenue` 为空时,归到场馆的游戏打码贡献是 **100%**,不是 0%', () => {
  // 场馆表有行(T02 自动建的),但一行都还没定过价 —— 这正是 T09→T11 之间的真实状态。
  const scope = wagerScopeV2Of({});
  assert.equal(scope.venues, undefined, '空配置不该凭空造出价目表');
  assert.equal(
    resolveWagerBpsV2(scope, 'slot1', 'vendor:PRGM@egame'), WAGER_FULL_BPS,
    '没定过价的场馆被当成 0% —— 这一档下每一笔新奖金都永远打不完码,而后台零报错',
  );
  // 取值层同样要是 100%(页面按它显示「未定价 · 按 100% 计」)。
  assert.equal(venueWagerBps({}, 'any-venue'), WAGER_FULL_BPS);
  assert.equal(venueWagerBps({ byVenue: {} }, 'any-venue'), WAGER_FULL_BPS);
  // 真的走完整条链:发放侧快照 → 推进侧解析,中间不许有人把它拧成 0。
  assert.equal(resolveWagerBpsV2(wagerScopeSnapshot(null), 'slot1', 'v1'), WAGER_FULL_BPS);
});

test('🔴 反方向:**归不到任何场馆**才是 0%(PRD D-11 c,fail-closed)', () => {
  const scope = wagerScopeV2Of({});
  assert.equal(resolveWagerBpsV2(scope, 'slot1', null), 0, '未归属必须 0% —— 这一档是 PRD 显式选的收紧');
  // 「没解析出来」不是「未归属」:临时故障不该让那一笔的打码永久不推进。
  assert.equal(resolveWagerBpsV2(scope, 'slot1', undefined), WAGER_FULL_BPS,
    '查库失败被当成未归属 —— 一次抖动就让那笔注的打码永远退不回来,且后台零信号');
});

// ══ ② 取值口径:系数 → 排除名单 → 场馆 ════════════════════════════════════════

test('场馆价:定过价就按那个数,0 是真值不是「没配」', () => {
  const b: WagerBlock = { byVenue: { live: 5000, fish: 0, sport: 3000 } };
  assert.equal(venueWagerBps(b, 'live'), 5000);
  assert.equal(venueWagerBps(b, 'fish'), 0, '填 0 是运营的显式决定,不能被当成「没配」回落 100%');
  assert.equal(venueWagerBps(b, 'egame'), WAGER_FULL_BPS, '没这一行 = 100%');
  // 乱码当作没定价(回 100%),越界夹住 —— 两条理由不同,别合并。
  assert.equal(venueWagerBps({ byVenue: { x: 'abc' as unknown as number } }, 'x'), WAGER_FULL_BPS);
  assert.equal(venueWagerBps({ byVenue: { x: 99999 } }, 'x'), WAGER_FULL_BPS);
  assert.equal(venueWagerBps({ byVenue: { x: -5 } }, 'x'), 0);
  assert.equal(pricedVenueCount(b), 3);
  assert.equal(pricedVenueCount({ byVenue: { a: WAGER_FULL_BPS } }), 0, '100% 不算例外');
});

test('打码排除名单:进名单就 0%,六合彩按彩种归并', () => {
  const b: WagerBlock = { excluded: ['gold', 'hk6'] };
  assert.equal(isWagerExcluded(b, 'gold'), true);
  assert.equal(isWagerExcluded(b, 'silver'), false);
  assert.equal(isWagerExcluded(b, 'hk6:tema'), true, '玩法计量码没归并 —— 名单选了也永远不命中');
  assert.equal(isWagerExcluded({}, 'gold'), false);
  const scope = wagerScopeV2Of({ wager: b });
  assert.equal(resolveWagerBpsV2(scope, 'gold', 'egame'), 0, '排除名单没盖过场馆价');
});

test('系数共读:某游戏系数 50% → 打码进度减半(与返水同一个底数)', () => {
  const scope = wagerScopeV2Of({ turnoverCoef: { baccarat: 5000 }, wager: { byVenue: { live: WAGER_FULL_BPS } } });
  assert.deepEqual(scope.coef, { byVenue: {}, byGame: { baccarat: 5000 } },
    '系数没被冻进快照 —— 打码与返水会用两个底数');
  assert.equal(resolveWagerBpsV2(scope, 'baccarat', 'live'), 5000, '系数 50% × 场馆 100% 应当是 50%');
  // 相乘,不是"取其一"。
  const both = wagerScopeV2Of({ turnoverCoef: { baccarat: 5000 }, wager: { byVenue: { live: 5000 } } });
  assert.equal(resolveWagerBpsV2(both, 'baccarat', 'live'), 2500, '系数与场馆应当相乘');
  // 系数 0 = 这款游戏整个不算流水 —— 场馆定了 100% 也不许把它救回来。
  const zero = wagerScopeV2Of({ turnoverCoef: { fish: 0 }, wager: { byVenue: { fishing: WAGER_FULL_BPS } } });
  assert.equal(resolveWagerBpsV2(zero, 'fish', 'fishing'), 0);
});

// ⚠️ **存量 v2 快照的 `coef` 是旧平表,新的是两层嵌套 —— 两者在 JSON 里长得一模一样**
// (都是 `Record<string, ...>`)。拿错一份去解析不会报错,只会让在途奖金的打码进度算错,
// 玩家侧的表现是"打码怎么都推不完"或"莫名其妙就打完了"(PRD `2026-09-08-turnover-coef-by-venue`
// §7 风险①)。所以两种形状**各钉一条,分开写** —— 合并成「至少有一条能解析」的话,
// 拆掉兼容读照样绿,而那正是最坏的那一半(纪律 ②⁷)。

test('存量 v2 快照(coef 是**旧平表**)照旧解析,逐位相同', () => {
  const legacyCoef = { v: 2 as const, coef: { baccarat: 5000 }, venues: { live: WAGER_FULL_BPS }, excluded: [] };
  assert.equal(resolveWagerBpsV2(legacyCoef, 'baccarat', 'live'), 5000,
    '平表快照的系数读不到了 —— 在途奖金的打码进度当场翻倍');
  assert.equal(resolveWagerBpsV2(legacyCoef, 'other', 'live'), WAGER_FULL_BPS, '没配的游戏仍是 100%');
});

test('新 v2 快照(coef 是**两层嵌套**)解析出同一个数', () => {
  const nestedCoef = {
    v: 2 as const,
    coef: { byVenue: {}, byGame: { baccarat: 5000 } },
    venues: { live: WAGER_FULL_BPS }, excluded: [],
  };
  assert.equal(resolveWagerBpsV2(nestedCoef, 'baccarat', 'live'), 5000);
  assert.equal(resolveWagerBpsV2(nestedCoef, 'other', 'live'), WAGER_FULL_BPS);
});

// ── 系数按**场馆行**定价:`resolveWagerBpsV2` 把 venueKey 交给系数那一层 ────────
// (2026-09-09 战役 T04 接线,PRD `2026-09-08-turnover-coef-by-venue` §3.2/§3.3)
//
// ⚠️ 每一档**各钉一条**,不合并(纪律 ②⁷):把 `{ venueKey }` 改回 `{ venueKey: undefined }`
// 之后,只有「行价」那一条会红 —— 三态那两条在这个函数上**看不出差别**,
// 因为第 ③ 步自己也判 `null`/`undefined`,返回值恰好相同。所以承重的是行价那条。

test('系数行价:落进已定价的行、自己没挂例外的游戏,继承那一行的行价', () => {
  const scope = {
    v: 2 as const,
    coef: { byVenue: { egame: 2000 }, byGame: {} },
    venues: {}, excluded: [],
  };
  // 场馆打码未定价 = 100%,所以这里量到的就是系数那一层。
  assert.equal(resolveWagerBpsV2(scope, 'brandnew', 'egame'), 2000,
    '行价没被读到 —— `resolveWagerBpsV2` 没把 venueKey 交给系数那一层(传 undefined 会得到 10000)');
  assert.equal(resolveWagerBpsV2(scope, 'brandnew', 'live'), WAGER_FULL_BPS,
    '行价溢到了别的行 —— 它只该作用于自己那一行');
});

test('系数行价:逐游戏例外压过行价("例外"的定义就是这一款不跟着行走)', () => {
  const scope = {
    v: 2 as const,
    coef: { byVenue: { egame: 2000 }, byGame: { slot2: 2500 } },
    venues: {}, excluded: [],
  };
  assert.equal(resolveWagerBpsV2(scope, 'slot2', 'egame'), 2500, '例外被行价盖掉了');
});

test('系数行价:三态不许合并 —— null 归 0、undefined 让开按 100%', () => {
  const scope = {
    v: 2 as const,
    coef: { byVenue: { egame: 2000 }, byGame: {} },
    venues: {}, excluded: [],
  };
  assert.equal(resolveWagerBpsV2(scope, 'brandnew', null), 0,
    '未归属必须 0 —— 三个旋钮 2026-09-09 起同向');
  assert.equal(resolveWagerBpsV2(scope, 'brandnew', undefined), WAGER_FULL_BPS,
    '「没解析出来」是一次临时故障,不是配置状态 —— 按 0 算的话一次抖动就永久少推一段打码');
});

test('接线结构:系数那一层收的就是本函数的 `venueKey`,不许再传一个 undefined', () => {
  // 行为断言证不了这一条的**反方向**:有人写 `{ venueKey: venueKey ?? undefined }` 的话,
  // 上面三条行为断言全绿(第 ③ 步照样把 null 变成 0),而系数这一层已经悄悄
  // 把「未归属」降级成了「没解析出来」—— 只在有人单独拿系数去用时才炸。
  const body = regionFrom(read('src/lib/wagerVenueSpec.ts'),
    'export function resolveWagerBpsV2(', '\n}', 'T04 · resolveWagerBpsV2 函数体');
  assert.match(body, /coefBpsOf\(normalizeCoefMap\(scope\.coef\), gameCode, \{ venueKey \}\)/,
    '系数那一层没有原样收下本函数的 venueKey');
  assert.doesNotMatch(body.replace(/^\s*(\/\/|\*).*$/gm, ''), /venueKey: undefined|venueKey \?\?/,
    '函数体里又出现了「把 venueKey 换成 undefined」——那会把未归属静默降级成查库失败');
});

test('快照恒落地:三样都空也要有 `v: 2` —— 「没配」不等于「新规则不生效」', () => {
  const s = wagerScopeV2Of({});
  assert.equal(s.v, 2, '空配置没落快照的话,未归属的游戏会回到旧的 100%,新规则静默不生效');
  assert.equal(isWagerScopeV2(s), true);
  assert.equal(isWagerScopeV2({ default: 5000, groups: {} }), false, '旧形状被误判成 v2 —— 存量奖金口径当场变');
  assert.equal(isWagerScopeV2(null), false);
});

// ══ ③ ~~存量兼容~~ → **老格式已不再单独支持**(2026-09-09 战役「打码实时读配置」T01)══
//
// ⚠️ **这一节原来有五条,全部删除**,不是遗漏:
//   · 「存量快照(无 `v`)仍按五层旧解析器算」
//   · 「旧解析器五层逐层各钉一条」(2026-09-08 T13 补的那条)
//   · 「四个下注入口都必须把 planeKeys 喂进 recordWagering」
//   · 「分流是行为上的:走错解析器会算出不同的数」
//   · 「分流靠 `v` —— 旧解析器的函数体不许被改动」
//
// PO 2026-09-09 拍板「**不用管老格式**……现在是开发阶段,如存在重大变动,不用管老数据」
// (PRD `2026-09-09-wagering-live-config` §3.3b″ / §10 第 9 条)。打码推进侧改成读**租户
// 当前配置**,于是:v1 五层解析器(`resolveWagerBpsFromScope`)、按 `v` 分流的
// `resolveWagerContrib`、联合类型 `AnyWagerScope` **三个都已删除**,`planeKeys` 那条接线
// 在推进侧**不再决定任何数**(参数本身由同战役 T02 删)。
//
// 🔴 **删守卫的判据是「它守的机制没了」,不是「它碍事」**:上面五条守的都是 v1 那条解析
// 路径本身。留着的话它们会变成「守着一个不可能发生的失败形态」的空断言 —— 而那比没有
// 守卫更糟,它会让下一个人以为这条路还在被看着(本仓库的「把一句没验证过的话钉进守卫
// 等于给它上了锁」同一形态)。
//
// **继任守卫在 `test/wagerLiveConfig.test.ts`**:三档取数各一条 · 逐笔算 · 历史不动 ·
// 只捞 ACTIVE · 取值路径不许再出现 `wageringGameScope` 的解析。

// ══ ④ 配置面与读方成对 ════════════════════════════════════════════════════════

test('zod 逐键:`WagerBlock` 的每个键都必须在写入路由的 zod 里', () => {
  // `z.object()` 默认剥掉未声明的键、不报错不警告 —— 加了字段没加 zod 的形态是
  // 运营改了、界面显示改了、值被静默丢弃(2026-08-06 提现三键实撞两道防盗提币的闸)。
  const route = read(ROUTE);
  const schema = regionFrom(route, 'const schema = z.object({', '});', 'wager 块 zod');
  for (const k of WAGER_BLOCK_KEYS) {
    assert.ok(new RegExp(`\\b${k}\\s*:`).test(schema), `zod 里没有 \`${k}\` —— 运营改了它会被静默丢弃`);
  }
  // 反方向:类型里的键清单与 `WAGER_BLOCK_KEYS` 必须相等(手抄的清单必漂)。
  const spec = read(SPEC);
  const iface = regionFrom(spec, 'export interface WagerBlock {', '\n}', 'WagerBlock 声明');
  const declared = [...iface.matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]);
  assert.deepEqual([...WAGER_BLOCK_KEYS].sort(), [...declared].sort(),
    'WAGER_BLOCK_KEYS 与 WagerBlock 对不上 —— 合并逻辑按前者遍历,少一个键就静默不写');
  // 合并按键清单遍历,不在路由里手抄一份。
  assert.match(code(route), /for \(const k of WAGER_BLOCK_KEYS\)/,
    '路由没按 WAGER_BLOCK_KEYS 遍历 —— 手抄的键清单必漂,漏掉的那个键会被静默丢弃');
});

test('写入路由是 `games.manage` 的专用路由(D-20),且只改 `wager` 那一块', () => {
  const route = code(read(ROUTE));
  assert.match(route, /adminScope\('games\.manage'/, '权限不是 games.manage —— 页面点得开、保存必被拒');
  assert.ok(!route.includes("adminScope('settings.manage'"), '混进了 settings.manage');
  assert.match(route, /updateTenantConfig\(/, '没走唯一写入口(锁内读改写)');
  const cb = regionFrom(route, 'updateTenantConfig(tenantId,', '});', '写回调');
  assert.match(cb, /cfg\.wager\s*=/, '回调没写 wager 那一块');
  for (const other of ['cfg.rebate', 'cfg.gamePlane', 'cfg.vip', 'cfg.turnoverCoef']) {
    assert.ok(!cb.includes(other), `写回调碰了 ${other} —— 一个块一个写入口`);
  }
  // 拒绝要抛 DomainError 子类:裸 Error 会被接口层当 500 +「服务器错误」,真原因被吞掉。
  assert.ok(!/throw new Error\(/.test(route), '路由里有裸 `throw new Error` —— 运营会看到与事实无关的 500');
});

// ── 5 个冻结点逐个各钉一条(纪律 ②⁷:合并成「至少有一处」的话删掉其中一个照样绿)──

const FREEZE_POINTS: [string, RegExp, string][] = [
  ['src/lib/promoExecutor.ts', /wageringGameScope: promoWagerScope\(lp\?\.wageringScope \?\? 'ALL_GAMES', tenant\)/, 'L3 即时发放'],
  ['src/lib/promoExecutor.ts', /wageringGameScope: promoWagerScope\(lp\?\.wageringScope \?\? 'ALL_GAMES', a\.tenant\)/, 'L3 补发'],
  // ⚠️ 周期结算那条路的发钱代码 2026-09-18(批 3)搬进了 `promoGrantCore.ts`(人工审核要求
  // 「批准后发的那一笔」与「定时结算发的那一笔」是同一段代码)。断言内容一字未改,只换了文件。
  ['src/lib/promoGrantCore.ts', /wageringGameScope: promoWagerScope\(action\.params\.wageringScope, tenant\)/, '周期扫描发放'],
  ['src/lib/promoInvocationExecutor.ts', /wageringGameScope: promoWagerScope\(action\.params\.wageringScope, tenant\)/, '玩家主动领取'],
  ['src/lib/vipRewards.ts', /wagerScopeSnapshot\(tenant\)/, 'VIP 四件套礼金'],
];
for (const [file, re, label] of FREEZE_POINTS) {
  test(`冻结点「${label}」(${file})仍在落快照`, () => {
    assert.match(code(read(file)), re, `${label} 不再冻结打码范围 —— 那笔奖金会变成全游戏 100%,玩家可拿高贡献游戏刷穿`);
  });
}

test('冻结点落的是 **v2**:`promoWagerScope` / `wagerScopeSnapshot` 都产 `v: 2`', () => {
  const s = wagerScopeSnapshot(null);
  assert.equal(s.v, 2, 'VIP 礼金那一路仍在落旧形状 —— 新规则对它静默不生效');
  const p = promoWagerScope('GAME_PLANE', null);
  assert.equal(p?.v, 2, 'L3 那三个执行器仍在落旧形状');
  // `ALL_GAMES` 是运营的显式选择「全游戏」,必须仍然落 undefined(= 100%,与旧行为逐字一致)。
  assert.equal(promoWagerScope('ALL_GAMES', null), undefined,
    '「全游戏」被改成按场馆算了 —— 那是运营显式选的档,改它等于替他改了活动');
});

test('推进侧接的是三档取数,且 venueKey 与快照都原样交给它', () => {
  // ⚠️ 2026-09-09(T01)改:原来断言的是 `resolveWagerContrib(` 与 `== null ? 10000` 那条
  // 内联分支。三档判定已搬进纯层 `wagerContribOf`(那里有行为断言),这里只钉**接线** ——
  // 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
  const bonus = code(read(BONUS));
  assert.match(bonus, /wagerContribOf\(\{/, '推进侧没接三档取数 —— 快照 `null` 与「配置取不到」两档会一起丢');
  assert.match(bonus, /grantScope: g\.wageringGameScope/,
    '推进侧没把那笔奖金的快照交给判定 —— `null`(活动选了「全部游戏」)那一档会被当成跟随配置');
  assert.match(bonus, /config: args\.wagerConfig/, '推进侧没把调用方传进来的当前配置交给判定');
  assert.match(bonus, /venueKey: args\.venueKey/, '推进侧没把 venueKey 传下去 —— 场馆这一维静默失效');
});

// 四个下注点逐个各钉一条:漏一个的形态是那条通道的打码不按场馆算,而别的通道正常。
// `beforeTx` = 这条通道是**玩家实时下注**,解析必须在打开下注事务之前
//(六合彩是分批后台结算,场馆归属按游戏码缓存在批外解析;打码配置整轮只解析一次,见 T02)。
const BET_SITES: [string, string, boolean][] = [
  ['src/games/engine.ts', '自研引擎', true],
  ['src/integrations/cryptogame/wallet.ts', 'cryptogame 无缝钱包', true],
  ['src/integrations/elitehubz/wallet.ts', 'EliteHubz 无缝钱包', true],
  ['src/lib/lottery.ts', '六合彩结算', false],
];
for (const [file, label, beforeTx] of BET_SITES) {
  test(`下注点「${label}」解析了场馆归属,并把它传进推进侧`, () => {
    const src = code(read(file));
    assert.match(src, /venueOfGame\(/, `${label} 没解析场馆 —— 那条通道的打码贡献恒按 100% 算`);
    // 两处写法上的坑,都是证伪当场抓到的:
    // ① `[\s\S]{0,240}?` 而不是 `[^}]*` —— refKey 是模板串,里面就有 `}`;
    // ② 必须要求**简写属性**(`venueKey` 后面直接是 `,` 或 `}`)。只写 `venueKey` 的话,
    //    把调用改成 `venueKey: undefined`(= 这条通道的场馆维度整个让开、恒按 100%)
    //    照样匹配得上 —— 那正是本条要抓的形态,而第一版守卫对它全绿。
    assert.match(src, /recordWagering\(tx, \{[\s\S]{0,240}?venueKey\s*[,}]/,
      `${label} 没把解析出来的 venueKey 变量传下去(写死 undefined 也算)—— 这条通道的打码恒按 100% 算`);
    // **必须 best-effort**:一次场馆查库失败绝不能带塌一笔真实下注 / 一整批结算。
    // 两种写法都认:字面 try/catch(两个钱包),或 `resolveVenueKey(() => venueOfGame(…), 计数器)`
    // (六合彩结算,T04 2026-09-13 起 —— 它把 try/catch 收在一处并顺带计数,抛错落 undefined 的行为
    // 由 `test/venueResolveTally.test.ts` 喂抛错的解析函数真跑钉住)。两种之外的写法(裸 await)照样红。
    assert.match(src, /try \{ venueKey = \(await venueOfGame\([^\n]*catch \{ venueKey = undefined; \}|resolveVenueKey\(\(\) => venueOfGame\(/,
      `${label} 的场馆解析没有 try/catch —— 查库抖一下就回滚下注`);
    if (beforeTx) {
      const iVenue = src.indexOf('venueOfGame(');
      const iTx = src.indexOf('$transaction(');
      assert.ok(iVenue >= 0 && iTx >= 0 && iVenue < iTx,
        `${label} 把场馆解析放进了下注事务 —— 本函数除奖金行外不许再发查询(见 recordWagering 的注释)`);
    }
  });
}

test('两个旋钮用**同一个**归属码 —— 六合彩传玩法计量码,与实时返水逐字一致', () => {
  // 各传各的形态是「同一注在返水里算电子、在打码里算彩票」,而两处代码单看都对。
  const lot = code(read('src/lib/lottery.ts'));
  assert.match(lot, /venueOfGame\(tenantId, code, 'inhouse'\)/, '六合彩没用 `gameCodeFor` 出来的那个码');
  const sub = code(read('src/lib/promoSubscribers.ts'));
  assert.match(sub, /gameCode: gameCodeFor\(b\.play, draw\?\.lotteryCode \?\? undefined\)/,
    '返水那一路的码变了 —— 两个旋钮的归属会分叉');
});

// (这里原来有一条「玩家侧不许对 v2 快照说「全部游戏」」,钉的是奖金接口里那个 `describeScope`。
//  2026-09-11 PO 定删奖金中心的打码范围,那个函数随之删除 —— 玩家侧已经没有任何一句范围文案,
//  「那一块不许回来」由 `test/venueNameVendorOnly.test.ts` 钉着。)

// ══ ⑤ 新页面四样同批 + 首屏直出 + 旧页只剩经验 ═════════════════════════════════

test('打码贡献页进了菜单:游戏管理组、权限 games.manage(PRD D-8)', () => {
  const m = TENANT_MENUS.find((x) => x.path === '/admin/wager-rules');
  assert.ok(m, '打码贡献页不在租户菜单里 —— 有页面没入口,运营点不到');
  assert.equal(m!.group, 'game', '应在游戏管理组');
  assert.equal(m!.perm, 'games.manage', '权限应是 games.manage(PRD D-8),与游戏目录的系数列同一把钥匙');
});

test('打码贡献页的图标登记了 —— 缺了那一项在侧栏只有文字、比别人矮半格', () => {
  const icons = regionFrom(read('src/app/admin/AdminShell.tsx'),
    'const ICONS: Record<string, React.ReactNode> = {', '\n};', 'T09 · 图标表');
  assert.match(icons, /'\/wager-rules':/, "图标表里没有 '/wager-rules' —— 按去掉侧前缀的页名做键");
});

test('打码贡献页进了部署指南,href 指得对,impact 说得出真后果', () => {
  const item = CONFIG_ITEMS.find((c) => c.key === 'wager.rules');
  assert.ok(item, '部署指南里没有打码贡献这一项 —— 新租户上线时没人知道要看它');
  assert.equal(item!.href, '/admin/wager-rules');
  assert.equal(item!.where, 'tenant-admin');
  // 这一页的真后果是**反的**:不配不会停发,而归不到场馆的游戏会让奖金永远打不完。
  assert.match(item!.impact, /100%|未归属/, 'impact 没写出「不配 = 按 100% 计」与未归属的后果');
});

test('打码贡献页首屏真的由服务端直出 —— 不是只在豁免表里登记了一下', () => {
  // `test/adminFirstPaint.test.ts` ⑦ 判的是**目录名在不在「已直出」集合里**,
  // 所以把服务端那半删掉、名字留在集合里,它照样绿。这条补上真正的事实(照 T04/T05 的写法)。
  const page = read(PAGE);
  assert.match(page, /listVenues\(tenantId\)/, 'page.tsx 没有在服务端查场馆表');
  assert.match(page, /initialWager=\{wagerBlockOf\(config\)\}/, '查了但没把已存的配置传给客户端组件');
  const client = read(CLIENT);
  assert.match(client, /useState<Record<string, number>>\(\(\) => bpsFormFromBlock\(initialWager/,
    '客户端没把直出的数据当初值 —— 首屏会退回空表格');
  assert.doesNotMatch(code(client), /useEffect\(/,
    '页面又在挂载后拉了一次 —— 首屏白画一遍还多一个往返,直出等于没做');
});

test('页面列宽走档位,`scroll.x` 恰好等于列宽之和(admin-design)', () => {
  const client = code(read(CLIENT));
  assert.match(client, /from '@\/lib\/adminColumnWidths'/, '列宽没走档位常量,自己拍了数字');
  assert.match(client, /scroll=\{\{ x: gridScrollX \}\}/, 'scroll.x 不是按列宽之和算出来的');
  assert.match(client, /const gridScrollX = W\.venue \+ W\.bps \+ W\.note/,
    'scroll.x 与列宽之和对不上 —— 固定列会盖住左邻列,或挂无谓横滚条');
  // ⚠️ 只断言「import 了档位常量 + 求和式子对」是**不够的**(证伪当场抓到):
  // 把 `W` 里四个值全换成裸数字之后,import 还在、式子还在,守卫照样绿 ——
  // 而那正是 admin-design 那条「不许自己拍数字」要防的形态。所以逐个值判。
  const wdef = regionFrom(client, 'const W = {', '} as const;', 'T09 · 列宽定义');
  const vals = [...wdef.matchAll(/\b\w+:\s*([^,}]+)/g)].map((m) => m[1].trim());
  // 2026-09-09(T08 树化)由 4 改 3:「一级类别」那一列随树撤掉了(父行就是它)。
  assert.equal(vals.length, 3, `列宽解析出 ${vals.length} 项,期望 3 —— 解析口径变了或真的少写了列`);
  for (const v of vals) {
    assert.match(v, /^(COL\.[a-z]+(\(\d+\))?|COL_NAME|COL_TEXT|COL_NOTE)$/,
      `列宽 ${v} 不是档位常量 —— 档位在 src/lib/adminColumnWidths.ts,不许自己拍数字`);
  }
});

test('给运营看的字符串里不许有 markdown 星号或 HTML 实体(本战役两次实撞)', () => {
  for (const f of [CLIENT, PAGE, ROUTE]) {
    const src = read(f);
    for (const [i, line] of src.split('\n').entries()) {
      if (line.trim().startsWith('//') || line.trim().startsWith('*')) continue;
      const strs = [...line.matchAll(/(['"])((?:[^\\]|\\.)*?)\1/g)].map((m) => m[2]);
      for (const s of strs) {
        assert.ok(!/\*\*/.test(s), `${f}:${i + 1} 字符串里有 markdown 星号,antd 会原样显示:${s.slice(0, 60)}`);
        assert.ok(!/&(gt|lt|amp|nbsp|quot);/.test(s), `${f}:${i + 1} 字符串里有 HTML 实体,React 当文本渲染不会解码:${s.slice(0, 60)}`);
      }
    }
  }
});

// ⚠️ **这条守卫 2026-09-08(战役 T12)到期,经验那一半的方向反过来了。**
// 它原来钉的是「旧页仍然改得动经验比例(A/B 阶段它只有这一个入口)」—— 那时是对的。
// T12 按 PRD D-3 **取消了经验比例这个旋钮**(成长值改按有效投注系数算),于是这一页
// 三个旋钮一个不剩,整个编辑面摘掉、变成只读的「生效值总览」。
// 留着任何一个输入框都是**假配置面**:运营改了、页面显示「已保存」,而发放侧根本不读。
test('旧页一个旋钮都不剩:三个输入框都没了(T12 摘掉最后一个)', () => {
  const form = code(read(OLDFORM));
  assert.ok(!/value=\{value\.xp\}/.test(form), '旧页还留着经验比例的输入框 —— 那个旋钮已被 PRD D-3 取消,改了不生效');
  assert.ok(!/value=\{value\.wager\}/.test(form), '旧页还留着打码贡献的输入框 —— 同一个旋钮两个入口,两处配置会打架');
  assert.ok(!/value=\{value\.rebate\}/.test(form), '旧页还留着返水的输入框 —— 返水已按场馆定价');
  assert.ok(!/method: 'PUT'/.test(form), '旧页又开始向租户配置 PUT 了 —— 它现在一个字节都不该写');
  // ⚠️ **勘误(2026-09-08,战役 T13)**:这里原来还钉着「`gamePlaneKnobSpec` 换算纯层
  // 仍要留着,T13 退役整块配置时拿它取存量值」。**那个理由是假的** —— 真到了 T13 才查出
  // 物化脚本 import 的是 `effectiveKnob` / `rebateSource`,从没用过那个换算层;
  // 它零消费方,已随 T13 删除。存量取值源改钉在真的被 import 的那两个上:
  const plane = code(read('src/lib/gamePlane.ts'));
  assert.match(plane, /export function effectiveKnob\(/,
    '存量旋钮的取值源被删了 —— scripts/materialize-venues.ts 搬不走 xpBps/wagerBps 旧值');
  assert.match(plane, /export function rebateSource\(/,
    '存量返水档的取值源被删了 —— 物化对照会算不出「切换前是什么价」');
});

test('旧页改名:菜单与页头是同一个名字,且都不再提打码或返水', () => {
  const m = TENANT_MENUS.find((x) => x.path === '/admin/game-plane');
  assert.ok(m, '旧页从菜单里消失了 —— 它还是经验比例的唯一入口');
  assert.doesNotMatch(m!.label, /返水/, `旧页仍叫「${m!.label}」,而它里面已经没有返水`);
  assert.doesNotMatch(m!.label, /打码/, `旧页仍叫「${m!.label}」,而打码已经搬去「打码贡献」页了`);
  // 2026-09-08 战役 T12 加的第三条:经验比例这个旋钮**整个取消了**,名字再叫它就是死名。
  assert.doesNotMatch(m!.label, /经验/, `旧页仍叫「${m!.label}」,而经验比例这个旋钮已被 PRD D-3 取消`);
  const header = regionFrom(read(OLDFORM), '<AdminPageHeader title="', '"', '旧页页头标题');
  const title = header.slice('<AdminPageHeader title="'.length);
  assert.equal(title, m!.label,
    `页头写「${title}」而菜单写「${m!.label}」—— 两处对不上,运营点进来会以为走错页(T04 就是这么漏的)`);
});

test('旧页不再是返水领取门槛的第二个入口', () => {
  // 判据与 `test/vipStipendGate.test.ts` 那条「VIP 页不许再提交这个键」同源:
  // 控件在两页各有一个的形态是,运营在返水页配好 $20,再去这一页点一次保存,
  // 就被这一页加载时的旧值盖回去 —— 两个页面都显示「已保存」,而值在悄悄打架。
  const form = code(read(OLDFORM));
  assert.ok(!form.includes('rebateClaimMinCents'), '旧页的提交体里还带着 rebateClaimMinCents —— 会盖掉返水规则页刚配的值');
  assert.ok(!form.includes('claimMin'), '旧页里还留着 claimMin 的 state 或控件');
});

// 「三个旧页名不许再以活形态出现」已并进退役登记表 `src/lib/retiredMechanisms.ts`(2026-09-11 T09)。
// 这条原来留在这里的理由(战役还活着、它自己的 plan 与派单原样写着旧名)随战役 09-08 收口已解除 ——
// 那个目录已进登记表守卫的 CLOSED_CAMPAIGNS 豁免。并表后**比原来严一处**:原来同一行写「取消」就放行,
// 登记表的标记词里故意没有「取消」(PO 2026-09-11 定,见登记表 RETIREMENT_MARKERS 旁的说明)。
// 原来的前置断言(本批代表性新文件 `src/lib/wagerVenueSpec.ts` 在扫描面里)移进了 `test/retiredMechanisms.test.ts`。

test('返水零改动:本单不许把打码的默认方向抄进返水那一份', () => {
  // 两份口径方向相反(见 wagerVenueSpec 文件头那张表),抄错一份的后果是
  // 「没定过价的场馆开始按 100% 返水」——一分钱都不该发的地方在发钱。
  const rebate = code(read('src/lib/rebateVenueSpec.ts'));
  assert.ok(!rebate.includes('WAGER_FULL_BPS'), '返水那一份引进了打码的常量 —— 两份口径方向相反,别合并');
  assert.ok(!rebate.includes('wagerVenueSpec'), '返水那一份 import 了打码的纯层');
});

// ══ ⑥ 场馆树 + 不分页(2026-09-09 PO 追加,战役 T08)══════════════════════════
//
// PO 对返水规则页提了三条,随后说「打码贡献页也改」。这一页只做两条:树 + 不分页
// (那三条里的「显示当前生效的定价模式」是返水独有的 —— 打码只有一档,每行一个
// 百分比,没有矩阵/阶梯之分,**不照着隔壁页发明一个这一页没有的机制**)。

test('🔴 T08 承重:分组**进去几行出来几行**,喂的是打码贡献页真实的行形状', () => {
  // 这一页丢一行的后果:那一行的打码贡献**从此没人配得到**,而它仍按 100% 推进
  // 玩家的打码进度 —— 不报错、不缺数据,只是玩家的打码怎么也打不完(或太容易打完)。
  //
  // 判据必须是**喂数据跑一遍**,不是 grep:分组写错的形态是某个 categoryKey 落进
  // 逻辑的缝里(不在类别表里、空串、大小写不一),而源码里那行调用一个字都没变。
  const rows = [
    // 真实形状:page.tsx 传下来的正是 key / name / categoryKey / sortOrder / rule / enabled。
    { key: 'v:vendor:PRGM@egame', name: '电子 · PRAGMATIC', categoryKey: 'egame', sortOrder: 10, enabled: true },
    { key: 'v:vendor:PGS@egame', name: '电子 · PG', categoryKey: 'egame', sortOrder: 20, enabled: true },
    { key: 'v:vendor:EVO@live', name: '真人 · EVO', categoryKey: 'live', sortOrder: 10, enabled: false },
    { key: 'inhouse-dice', name: '自研骰子', categoryKey: 'inhouse', sortOrder: 5, enabled: true },
    // ⚠️ 类别表里**没有**这个一级(后建的自定义分类还没有稳定标识,战役裁决 D-21)。
    // 它最容易被分组吃掉,而它同样是一行真实的、要定价的场馆。
    { key: 'v:vendor:X@ghost', name: '幽灵厅 · X', categoryKey: 'ghost-cat', sortOrder: 1, enabled: true },
    // 空串 categoryKey:归属解析失败的兜底形状,照样不许消失。
    { key: 'manual-row', name: '手工行', categoryKey: '', sortOrder: 1, enabled: true },
  ];
  const order = new Map([['egame', 1], ['live', 2], ['inhouse', 3]]);
  const groups = groupVenuesByCategory(rows, order);
  const out = groups.flatMap((g) => g.rows);

  assert.equal(out.length, rows.length,
    `进去 ${rows.length} 行、出来 ${out.length} 行 —— 少的那一行在页面上会整个消失,而运营只会以为它还没建`);
  assert.deepEqual(
    [...out.map((r) => r.key)].sort(),
    [...rows.map((r) => r.key)].sort(),
    '行还在但不是原来那些 —— key 变了等于配到别人头上',
  );
  // 每一行都必须真的挂在某个组下面(组存在但 rows 空 = 点开是空的厅)。
  for (const r of rows) {
    const g = groups.find((x) => x.rows.some((y) => y.key === r.key));
    assert.ok(g, `${r.key} 没挂在任何一组下面`);
  }
  // 认不出来的一级排最后 —— 混在中间会打断厅的连续性,但**不许因此被丢掉**。
  assert.equal(groups.at(-1)!.order, UNKNOWN_CATEGORY_ORDER);
});

test('T08 页面真的用了纯层来分组**和装配**,自己不重算一遍(接线单钉)', () => {
  // 判定写对、页面又算一遍是本仓库反复踩的坑(纪律 ②⁗:纯函数守卫不覆盖接线)。
  // T09 起装配也收进了 `venueGroupSpec`(此前三页各写了一遍同一段 `.map`)。
  const src = read(CLIENT);
  assert.match(src, /import \{ buildVenueTree, venueGroupRowKey, type VenueTreeGroup \} from '@\/lib\/venueGroupSpec'/,
    '页面没从纯层取分组与装配');
  const region = regionFrom(src, 'const tree = useMemo(', ', [venues, categories]);', 'T08 · 打码贡献页的场馆树');
  assert.match(region, /buildVenueTree\(venues, categories\)/, '树不是共用件装出来的 —— 这一页又写了一遍装配');
  // 页面里不许有第二份分组逻辑 —— 两份必然漂,而漂的表现是两张表的厅顺序不一样。
  const body = code(src);
  assert.ok(!/new Map\(\)[\s\S]{0,200}categoryKey/.test(body.replace(region, '')),
    '树之外还有一处按 categoryKey 自己分组的代码');
  // 真的接上了 —— 算出来不喂给表格是这类改动最常见的失败形态。
  assert.match(body, /dataSource=\{tree\}/, '分好组了却没把树喂给表格');
  assert.match(body, /rowKey=\{\(r\) => \(isGroup\(r\) \? venueGroupRowKey\(r\.categoryKey\) : r\.key\)\}/,
    '父行与子行的行键没有分开取 —— 撞了的话展开/选中会串到另一行上');
  // 父行的形状(含「子行必须叫 `children`」)由共用件保证,行为断言在 test/venueGroupSpec.test.ts。
  assert.match(body, /type GroupRow = VenueTreeGroup<VenueOpt>;/,
    '父行类型不是共用件那个 —— 页面又声明了一份自己的形状,改树时会与另两页分叉');
});

test('T08 服务端把**整张表**传下去,一行都不落(源头少一行,树里再怎么对也没用)', () => {
  const page = code(read(PAGE));
  const region = regionFrom(page, 'venues={venues.map(', '}))}', 'T08 · 传给客户端的场馆行');
  for (const f of ['key:', 'name:', 'categoryKey:', 'sortOrder:', 'enabled:']) {
    assert.ok(region.includes(f), `传下去的行缺 ${f} —— 分组要 categoryKey/sortOrder,少了会全落进同一个厅或排不出序`);
  }
  assert.ok(!/venues\s*\.(filter|slice)\(/.test(page), '服务端把场馆行筛掉了一部分 —— 被筛掉的那一行从此没人配得到');
  // 一级类别由服务端传,不在客户端手抄(`game-plane` 手抄那一版漏了两组,且零报错)。
  assert.match(page, /categories=\{categories\}/, '一级类别没传给客户端 —— 父行会显示裸 key,组间也排不出序');
  assert.match(page, /sortOrder: c\.sortOrder/, '传的类别没带 sortOrder —— 厅顺序会与玩家端顶栏对不上');
});

test('🔴 T08 分页**显式关掉**,不是靠「父行本来就少于 20」蒙混', () => {
  // ⚠️ antd 的树形表格**分页只数父行**:今天 8 个一级 / 29 行,父行 < 20,所以
  // 即使不关也看不出来 —— 而一级类别涨过 20 个的那天它会突然分页,把父子切断:
  // 父行在这一页、它的场馆行落到下一页,运营看到的是一个点开来空的厅。
  const client = code(read(CLIENT));
  assert.match(client, /pagination=\{false\}/,
    '打码贡献页没有显式关掉分页 —— `AdminTable` 会套用全站的 20 条/页(见 `LIST_PAGINATION`)');
  // 这是对全站规范的**例外**,理由必须写在代码里(不写的话下一个人做全站统一时会顺手改回去)。
  const src = read(CLIENT);
  const near = src.slice(Math.max(0, src.indexOf('pagination={false}') - 900), src.indexOf('pagination={false}'));
  assert.match(near, /树/, '关分页没写理由 —— 它是对「20 条/页」那条规范的例外,理由要留在改它的人眼前');
});

test('T08 父行不许被当成「一个没定过价的场馆」画出来 —— 尤其那个输入框', () => {
  // 这一页少判一次 `isGroup` 比场馆页更贵:「打码贡献」那一列是输入框,画在父行上
  // 的话运营改它 → `pct['cat:egame']` 进表单 → `bpsFormToConfig` 把它当成一个场馆的
  // 价存进 `byVenue`,而发放侧只按真实场馆 key 取值 —— 存了没人读,零报错的假配置面。
  const cols = regionFrom(code(read(CLIENT)), 'const columns = [', '  ];', 'T08 · 打码贡献页列定义');
  const bps = regionFrom(cols, "title: '打码贡献'", '    },', 'T08 · 打码贡献列');
  assert.match(bps, /isGroup\(r\) \? null/, '打码贡献这一列没对父行短路 —— 父行会长出一个存了没人读的输入框');
  // 三列都要分辨父子:名字列与说明列画错的形态是「厅这一行显示成一个空场馆」。
  const name = regionFrom(cols, "title: '场馆', dataIndex: 'name'", '    },', 'T08 · 场馆名列');
  assert.match(name, /isGroup\(r\)/, '场馆名列没分辨父行');
  const note = regionFrom(cols, "title: '当前生效'", '    },', 'T08 · 当前生效列');
  assert.match(note, /isGroup\(r\) \? groupNoteOf\(r\) : noteOf\(r\)/, '说明列没分辨父行');
  // 「一级类别」那一列随树撤掉,信息的落点是父行的名字(撤列不许丢信息)。
  assert.ok(!/title: '一级类别'/.test(cols), '树里还留着「一级类别」列 —— 父行已经是它,一屏说两遍');
  // 落点:父行的名字由共用件从类别表取(`buildVenueTree` 内部,认不出来回退成 key)。
  assert.match(code(read(CLIENT)), /buildVenueTree\(venues, categories\)/,
    '父行的名字不再来自类别表 —— 那一列撤掉就等于信息没了');
});

test('T08 默认全部展开 —— 折叠着等于拿运营原来看得到的行去换一个分组头', () => {
  const client = code(read(CLIENT));
  assert.match(client, /const expandedKeys = expanded \?\? allGroupKeys/,
    '展开状态没有「还没人动过 → 全展开」这一档:打开页面只剩几个厅名,要点好几次才回到原来看得到的东西');
  assert.match(client, /allGroupKeys = useMemo\(\(\) => tree\.map\(\(g\) => venueGroupRowKey\(g\.categoryKey\)\)/,
    '默认展开的 key 不是从当前这棵树算的 —— 新同步出来的厅会是收起的,而运营不知道多了一个厅');
  assert.match(client, /expandedRowKeys: \[\.\.\.expandedKeys\]/, '算出来的展开集没接到表格上');
});

test('T08 零业务行为改动:换算、保存体、排除名单一个字没动', () => {
  const client = code(read(CLIENT));
  // 保存体仍然是「表单 → 纯层换算」,树没有插进这条链。
  assert.match(client, /body: JSON\.stringify\(\{ byVenue: bpsFormToConfig\(pct\), excluded \}\)/,
    '保存体变了 —— 本单是纯呈现改造,零业务行为改动');
  assert.match(client, /bpsFormFromBlock\(initialWager, venueKeys\)/, '表单初值不再来自纯层换算');
  assert.match(client, /venueKeys = useMemo\(\(\) => venues\.map\(\(v\) => v\.key\)/,
    '表单的键不再是**全部场馆行** —— 从树上取键的话,分组丢一行会连带让那一行的值消失');
  // 排除名单那一节不许被卷进来 —— **它的呈现 2026-09-09(T101)改过一次**:多选框的
  // 标签换成了下方一张从「值」渲染的列表(改造前:目录没加载/那款已下架时,已生效的
  // 排除项在框里看不见)。所以这里只钉**没变的那一半**:名单仍然是 `excluded` 这个值,
  // 加与移除都只改它。呈现本身由 `test/excludedGamesList.test.ts` 逐页钉。
  assert.match(client, /codes=\{excluded\}/, '排除名单的列表喂的不是 `excluded` 这个值');
  assert.match(client, /setExcluded\(withoutExcluded\(excluded, c\)\)/, '排除名单的移除不再写回 `excluded`');
  // ⚠️ **prop 名字两种都认**:antd 把 `onDropdownVisibleChange` 换成了 `onOpenChange`,
  // 迁移由另一条线在做。钉死其中一个名字的话,这条守卫会红在一个完全正确的改名上 ——
  // 而红在正确代码上的守卫会被人关掉(纪律:守卫要钉落点,不要钉实现机制)。
  // 这里要守的是**落点**:下拉一打开才去取整份目录(2000+ 款,首屏不等它)。
  assert.match(client, /on(DropdownVisibleChange|OpenChange)=\{\(open\) => \{ if \(open\) void loadGames\(\); \}\}/,
    '排除名单的按需加载被动过了');
});
