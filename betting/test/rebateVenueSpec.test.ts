import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { TENANT_MENUS } from '../src/lib/permissions';
import { CONFIG_ITEMS } from '../src/lib/deploymentConfig';
import { DEFAULT_VIP_TIERS } from '../src/lib/vipConfig';
import { rebateRateBps, computeRebate, applyDailyCap } from '../src/lib/rebate';
import {
  REBATE_BLOCK_KEYS, rebateBlockOf, rebateEnabledOf, rebatePricingOf, venueSettleMode,
  venueRateConfig, isRebateExcluded, dailyCapCentsFor, realtimeVenuesBlockingTiered,
  type RebateBlock,
} from '../src/lib/rebateVenueSpec';
import {
  pctToBps, bpsToPct, usdToCents, centsToUsd,
  matrixFormFromBlock, matrixFormToConfig, tierFormFromBlock, tierFormToConfig,
  capFormFromBlock, capFormToConfig,
  pricingStatus, PRICING_LABEL,
} from '../src/lib/rebateRulesFormSpec';
import { buildVenueTree } from '../src/lib/venueGroupSpec';

// 返水按场馆定价(战役 T04,PRD `2026-09-07-rebate-venue-split` §3.3)。
//
// 这个文件钉四类东西:
//  ① **取值口径**(纯层,喂真实数据形状跑一遍,不是 grep)—— 开关 / 定价模式 / 结算方式 /
//     排除名单 / 日封顶,以及它们喂给 `rebate.ts` 之后算出来的**那个数**;
//  ② **没有兜底**:场馆没定价 → 不计提;分桶键里不许再有 `default`;
//  ③ **配置面与读方成对**:zod 逐键、合并按键替换、日封顶的存储真的搬了;
//  ④ 新页面四样同批(菜单 / 图标 / 部署指南 / 列宽)+ 首屏真的直出。

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
/** 去注释:本批注释里大量出现被断言的那些名字,不滤掉守卫会被自己的说明喂饱。 */
const code = (s: string) => s
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const SPEC = 'src/lib/rebateVenueSpec.ts';
const ACCRUAL = 'src/lib/rebateAccrual.ts';
const ROUTE = 'src/app/api/admin/tenant/route.ts';
const PAGE = 'src/app/admin/rebate-rules/page.tsx';
const CLIENT = 'src/app/admin/rebate-rules/RebateRulesClient.tsx';

// ── ① 取值口径(行为断言)──────────────────────────────────────────────────

test('返水开关:未配 = 开(存量租户零回填),显式 false 才关', () => {
  assert.equal(rebateEnabledOf({}), true, '未配就停发 = 切换当天全平台返水静默归零');
  assert.equal(rebateEnabledOf({ rebate: {} }), true);
  assert.equal(rebateEnabledOf({ rebate: { enabled: false } }), false);
  assert.equal(rebateEnabledOf({ rebate: { enabled: true } }), true);
  // jsonb 里可能是任何东西(修数据脚本 / 手改)。不是布尔就当没配 —— 方向与 checkinEnabled 一致。
  assert.equal(rebateEnabledOf({ rebate: { enabled: 'no' } }), true);
  assert.equal(rebateEnabledOf(null), true);
});

test('返水开关**不看 VIP**(PRD D-1):VIP 关着照样算「开」', () => {
  // 这条是 D-1 的行为面:取值层压根收不到 VIP 那一格,所以耦合不可能从这里回来。
  const cfg = { vip: { enabled: false }, rebate: {} };
  assert.equal(rebateEnabledOf(cfg), true, 'VIP 关了就把返水一起关掉 = 又把 D-1 拆掉的耦合装回去');
});

test('定价模式:未配 = 矩阵;结算方式:未配 = 日结(PRD 审查 #6)', () => {
  assert.equal(rebatePricingOf({}), 'matrix');
  assert.equal(rebatePricingOf({ mode: 'tiered' }), 'tiered');
  assert.equal(venueSettleMode({}, 'pg_slots'), 'daily');
  assert.equal(venueSettleMode({ settleMode: { pg_slots: 'realtime' } }, 'pg_slots'), 'realtime');
  assert.equal(venueSettleMode({ settleMode: { pg_slots: 'realtime' } }, 'ag_live'), 'daily', '没配的行被别人的配置带跑了');
});

test('阶梯模式下结算方式**恒为日结**(PRD D-5),但存着的 realtime 不删', () => {
  // 阶梯要等一天打完才知道落哪档;实时结算下「当日该场馆有效投注」永远只有这一笔,
  // 算出来的档几乎恒为最低档 —— 那不是限制,是**静默算错**。
  const b: RebateBlock = { mode: 'tiered', settleMode: { pg_slots: 'realtime' } };
  assert.equal(venueSettleMode(b, 'pg_slots'), 'daily');
  // 切回矩阵时它要原样生效(「另一套数据保留不生效」同一条)。
  assert.equal(venueSettleMode({ ...b, mode: 'matrix' }, 'pg_slots'), 'realtime');
});

test('**没定过价的场馆返回 null = 不计提**,而不是给一个编出来的费率', () => {
  // 这是新模型「没有运行时兜底」的落点。T02 的自动建行会建出场馆行但**不写费率**,
  // 所以物化(T06)之前那些行必须是「不计提」,否则 5 个从来没配过返水的租户
  // 会在切换当天开始为每一笔注建计提行,而 PRD §4 要求它们「与切换前逐位相同」。
  assert.equal(venueRateConfig({}, 'pg_slots'), null);
  assert.equal(venueRateConfig({ matrix: {} }, 'pg_slots'), null);
  assert.equal(venueRateConfig({ matrix: { ag_live: { '0': 100 } } }, 'pg_slots'), null, '别人那一行的价被当成了自己的');
  assert.equal(venueRateConfig({ matrix: { pg_slots: {} } }, 'pg_slots'), null, '空对象不算定过价');
  assert.equal(venueRateConfig({ mode: 'tiered', tiers: { pg_slots: [] } }, 'pg_slots'), null, '空档位不算定过价');
});

test('**填了 0 算定过价**:计提一行、返水 0(「每格真值」里的 0 是真值)', () => {
  // 与上一条是同一件事的两面:区分「没进价目表」和「进了价目表、价是 0」。
  // 合并成一件事的话,玩家的「今日已打」会少掉这一行,而阶梯定档正要用它当底数。
  const cfg = venueRateConfig({ matrix: { pg_slots: { '0': 0, '1': 0 } } }, 'pg_slots');
  assert.ok(cfg, '全 0 的一行被当成没定价了');
  assert.equal(rebateRateBps(cfg!, 0, 0n), 0);
});

test('矩阵取值:按玩家等级那一列;缺档 = 0,不往上找也不往下找', () => {
  const b: RebateBlock = { matrix: { pg_slots: { '0': 30, '2': 100 } } };
  const cfg = venueRateConfig(b, 'pg_slots')!;
  assert.equal(rebateRateBps(cfg, 0, 0n), 30);
  assert.equal(rebateRateBps(cfg, 2, 0n), 100);
  // VIP1 没配 → 0。**不许回落到 VIP0 的 30**:那就是把「继承」换个地方装回来。
  assert.equal(rebateRateBps(cfg, 1, 0n), 0);
});

test('阶梯**按场馆各自定档**(PRD §4):同一玩家当日两个场馆各落各档', () => {
  // PRD §4 那条验收的行为面。两行门槛差十倍,同一份当日投注落在不同档上。
  const b: RebateBlock = {
    mode: 'tiered',
    tiers: {
      ag_live: [{ minCents: 100_000, bps: 30 }, { minCents: 1_000_000, bps: 60 }, { minCents: 10_000_000, bps: 100 }],
      ag_chess: [{ minCents: 200_000, bps: 40 }, { minCents: 2_000_000, bps: 80 }, { minCents: 20_000_000, bps: 120 }],
    },
  };
  const live = venueRateConfig(b, 'ag_live')!;
  const chess = venueRateConfig(b, 'ag_chess')!;
  const today = 1_500_000n; // $15,000
  assert.equal(rebateRateBps(live, 0, today), 60, '真人厅应当落在第二档');
  assert.equal(rebateRateBps(chess, 0, today), 40, '棋牌厅门槛更高,同样的投注只落第一档');
  // 达到的**最高档全额适用、不分段**;一个场馆一天只落一档。
  assert.equal(computeRebate(today, rebateRateBps(live, 0, today)), 9_000n);
  // 一档都没到 → 0(不是最低档兜底)。
  assert.equal(rebateRateBps(live, 0, 50_000n), 0);
});

test('阶梯的档位与等级无关(等级只在矩阵那一侧有意义)', () => {
  const cfg = venueRateConfig({ mode: 'tiered', tiers: { x: [{ minCents: 0, bps: 50 }] } }, 'x')!;
  assert.equal(rebateRateBps(cfg, 0, 0n), 50);
  assert.equal(rebateRateBps(cfg, 9, 0n), 50);
});

test('返水排除名单:命中即整个不参与返水;六合彩按彩种归并', () => {
  const b: RebateBlock = { excluded: ['pg:goldfortune', 'hk6'] };
  assert.equal(isRebateExcluded(b, 'pg:goldfortune'), true);
  assert.equal(isRebateExcluded(b, 'pg:other'), false);
  // 计提拿到的是**玩法计量码**,运营在名单里选的是彩种码 —— 不归并的话名单选了永远不命中
  // (假配置面的标准形态:后台显示正常,而那款游戏照常返水)。
  assert.equal(isRebateExcluded(b, 'hk6:tema'), true);
  assert.equal(isRebateExcluded(b, 'hk6:zhengma'), true);
  // 反方向:名单里存的是玩法码时,彩种码也要命中(两边都走同一个归并)。
  assert.equal(isRebateExcluded({ excluded: ['hk6:tema'] }, 'hk6:zhengma'), true);
  assert.equal(isRebateExcluded({}, 'pg:goldfortune'), false);
  assert.equal(isRebateExcluded({ excluded: [] }, 'pg:goldfortune'), false);
});

test('日封顶:显式值优先,**0 = 不限**,没配过回落平台默认(不是不限)', () => {
  const b: RebateBlock = { dailyCapByLevel: [5_000, 0, 15_000] };
  assert.equal(dailyCapCentsFor(b, 0), 5_000n);
  assert.equal(dailyCapCentsFor(b, 1), 0n, '显式 0 必须是「不限」,不能被当成没配');
  assert.equal(dailyCapCentsFor(b, 2), 15_000n);
  // 下标超出 → 平台默认(与今天「没配 vip.tiers 就走 DEFAULT_VIP_TIERS」逐位相同)。
  assert.equal(dailyCapCentsFor(b, 3), DEFAULT_VIP_TIERS[3].dailyRebateCapCents);
  assert.equal(dailyCapCentsFor({}, 0), DEFAULT_VIP_TIERS[0].dailyRebateCapCents);
  // **回落绝不能是 0**:0 在这里是「不限」,那是 fail-open,封顶正是防刷的那道闸。
  assert.notEqual(dailyCapCentsFor({}, 0), 0n);
  // 脏值(负数 / 非数字)当没配。
  assert.equal(dailyCapCentsFor({ dailyCapByLevel: [-1] }, 0), DEFAULT_VIP_TIERS[0].dailyRebateCapCents);
});

test('日封顶喂给 `applyDailyCap` 之后真的截断(接线,不只是取值对)', () => {
  const cap = dailyCapCentsFor({ dailyCapByLevel: [5_000] }, 0);
  assert.equal(applyDailyCap(2_000n, 0n, cap), 2_000n);
  assert.equal(applyDailyCap(2_000n, 4_000n, cap), 1_000n, '没有按剩余额度截断');
  assert.equal(applyDailyCap(2_000n, 5_000n, cap), 0n);
  // 0 = 不限
  assert.equal(applyDailyCap(2_000n, 9_999_999n, dailyCapCentsFor({ dailyCapByLevel: [0] }, 0)), 2_000n);
});

test('矩阵 → 阶梯:配着实时的行必须被列出来(PRD 审查 #5),名单可读', () => {
  const ALL = ['a', 'b', 'z_live', 'a_slots', 'm_x'];
  assert.deepEqual(realtimeVenuesBlockingTiered({}, ALL), []);
  assert.deepEqual(realtimeVenuesBlockingTiered({ settleMode: { a: 'daily', b: 'daily' } }, ALL), []);
  // 排序是为了拒绝文案每次都一样(同一份配置两次点击列出的顺序不同会让人以为变了)。
  assert.deepEqual(
    realtimeVenuesBlockingTiered({ settleMode: { z_live: 'realtime', a_slots: 'realtime', m_x: 'daily' } }, ALL),
    ['a_slots', 'z_live'],
  );
});

test('矩阵 → 阶梯:**已经被删掉的行不许出现在拦截清单里**(2026-09-08 实机撞到)', () => {
  // 场馆行删掉之后,它在 `settleMode` 里的键不会跟着消失 —— 那是**孤儿键**。
  // 不过滤的话运营点「按打码阶梯」会看到一个页面上根本没有的编号,
  // 照着它去改结算方式又找不到那一行,**那个模式从此切不过去**。
  const block = { settleMode: { live_row: 'realtime' as const, 'm:game:plinko': 'realtime' as const } };
  assert.deepEqual(realtimeVenuesBlockingTiered(block, ['live_row']), ['live_row'],
    '孤儿键被当成拦截项列出来了 —— 运营会看到一个不存在的场馆');
  // 反向:活着的那一行照样要拦(别把过滤写成"全都不拦")。
  assert.deepEqual(realtimeVenuesBlockingTiered(block, ['live_row', 'm:game:plinko']).length, 2);
});

test('`rebateBlockOf` 收 unknown:jsonb 里是什么都不许炸', () => {
  assert.deepEqual(rebateBlockOf(null), {});
  assert.deepEqual(rebateBlockOf({}), {});
  assert.deepEqual(rebateBlockOf({ rebate: 'oops' }), {});
  assert.deepEqual(rebateBlockOf({ rebate: [] }), {}, '数组不是这一块的合法形状');
  assert.deepEqual(rebateBlockOf({ rebate: { enabled: false } }), { enabled: false });
});

// ── ② 表单换算(纯层)────────────────────────────────────────────────────────

test('% ↔ bps 与 $ ↔ 分:夹进合法区间,脏值不炸', () => {
  assert.equal(pctToBps(0.6), 60);
  assert.equal(pctToBps(100), 10_000);
  assert.equal(pctToBps(101), 10_000, '越界要夹住,不能写进一个取值层认不出的数');
  assert.equal(pctToBps(-1), 0);
  assert.equal(pctToBps('x'), 0);
  assert.equal(bpsToPct(60), 0.6);
  assert.equal(usdToCents(12.34), 1234);
  assert.equal(usdToCents(-5), 0);
  assert.equal(centsToUsd(1234), 12.34);
});

test('矩阵表单往返:每格都写出来(含 0),回显不丢格', () => {
  const block: RebateBlock = { matrix: { a: { '0': 30 } } };
  const form = matrixFormFromBlock(block, ['a', 'b'], [0, 1]);
  // b 没配过 → 回显 0(不是空)。空格子会让运营以为「留空 = 继承上层」,而新模型没有上层。
  assert.deepEqual(form, { a: { '0': 0.3, '1': 0 }, b: { '0': 0, '1': 0 } });
  const back = matrixFormToConfig(form);
  assert.deepEqual(back, { a: { '0': 30, '1': 0 }, b: { '0': 0, '1': 0 } });
  // 往返之后 a 的 VIP0 一分不差。
  assert.equal(back.a['0'], block.matrix!.a['0']);
});

test('阶梯表单往返:没配过的场馆不预填空档,存的时候按门槛升序', () => {
  const block: RebateBlock = { tiers: { a: [{ minCents: 200, bps: 60 }, { minCents: 100, bps: 30 }] } };
  const form = tierFormFromBlock(block, ['a', 'b']);
  assert.deepEqual(Object.keys(form), ['a'], 'b 被预填了一个空档 —— 「没配」和「配了一档 0」是两回事');
  const back = tierFormToConfig(form);
  assert.deepEqual(back.a, [{ minCents: 100, bps: 30 }, { minCents: 200, bps: 60 }], '没按门槛升序存');
  assert.equal(back.b, undefined);
});

test('日封顶表单:初值取「真正生效的那个数」,不是 config 里那一格', () => {
  // 没配过的档位显示平台默认;显示 0 的话运营会读成「不限」,而引擎并不是。
  const form = capFormFromBlock({ dailyCapByLevel: [5_000] }, [0, 1]);
  assert.equal(form[0], 50);
  assert.equal(form[1], Number(DEFAULT_VIP_TIERS[1].dailyRebateCapCents) / 100);
  assert.notEqual(form[1], 0, '没配过的档位显示成 0 = 告诉运营「不限」,而引擎按平台默认截断');
  assert.deepEqual(capFormToConfig([50, 80]), [5_000, 8_000]);
});

// ── ③ 配置面与读方成对 ──────────────────────────────────────────────────────

test('**`RebateBlock` 的每个键都要出现在 tenant PUT 的 zod 里**(少一个 = 静默丢弃)', () => {
  // 2026-08-06 实撞:`z.object()` 默认剥掉未声明的键、不报错不警告 ——
  // 运营改了、界面显示改了、值被静默丢弃,而两道防盗提币的闸一直是关的。
  const spec = read(SPEC);
  const at = spec.indexOf('export interface RebateBlock');
  assert.ok(at >= 0, '找不到 RebateBlock —— 类型搬家了,这条守卫的锚点要跟着改');
  const body = spec.slice(at, spec.indexOf('\n}', at));
  const keys = [...body.matchAll(/^ {2}(\w+)\?:/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 7, `只解析出 ${keys.length} 个键 —— 守卫在空转`);
  // 键清单常量必须与类型一致(合并写会漂,而漂了之后合并逻辑会漏键)。
  assert.deepEqual([...REBATE_BLOCK_KEYS].sort(), [...keys].sort(),
    'REBATE_BLOCK_KEYS 与 RebateBlock 对不上 —— 合并逻辑按前者遍历,少一个键就静默不写');

  // ⚠️ **先切出顶层 `schema`,再在里面找 `rebate: z`。** 直接找的话会命中
  // `knobsSchema` 里那个同名的 `rebate: z`(旧 gamePlane 每一层的返水旋钮,缩进也是两格)——
  // 写这条守卫时第一版就切中了它,断言当场红在一段完全无关的 zod 上。
  // `knobsSchema` 定义在 `const schema` **之前**,所以按这个顺序切就不会撞。
  const schemaBlock = regionFrom(code(read(ROUTE)), 'const schema = z.object({', 'export async function PUT', 'T04 · tenant PUT 的顶层 schema');
  const zod = regionFrom(schemaBlock, '  rebate: z', '    .optional(),', 'T04 · rebate 块的 zod');
  // **逐个键各一条断言**,不用 some 合并:合并的话删掉其中一个键照样绿(纪律 ②⁷)。
  for (const k of keys) {
    assert.match(zod, new RegExp(`\\b${k}:\\s*z\\.`), `rebate.${k} 不在 PUT 的 zod 里 —— 运营改了会被静默丢弃`);
  }
});

test('zod 收了还要真的写进 config,且**按键整块替换**(浅合并删不掉一行费率)', () => {
  const route = code(read(ROUTE));
  assert.match(route, /rebate: z/, 'rebate 整块不在 zod 里 —— 后台改了完全不生效');
  assert.match(route, /cfg\.rebate = rb;/, 'zod 收了但没写进 config —— 假配置面的另一半');
  // 键清单从纯层取,不在路由里手抄一份(抄一份的形态是纯层加了键、这里少写一行)。
  assert.match(route, /for \(const k of REBATE_BLOCK_KEYS\)/,
    '合并逻辑没按 REBATE_BLOCK_KEYS 遍历 —— 手抄的键清单必漂,漏掉的那个键会被静默丢弃');
  // **不许浅合并**:`{...old, ...new}` 会让「删掉一行场馆的费率」删不掉(旧键没被覆盖到),
  // 而页面看起来已经删了。`dailyCapByLevel` 是数组,浅合并对数组本来就不成立。
  assert.doesNotMatch(route, /cfg\.rebate = \{ \.\.\.\(\(cfg\.rebate[^\n]*\.\.\.d\.rebate/,
    'rebate 又变成浅合并了 —— 删一行费率会删不掉');
});

test('日封顶的**存储真的搬了**:计提两处都读新的那一份,不读 vip.tiers', () => {
  const accrual = code(read(ACCRUAL));
  // 实时与日结**各钉一条**(合并成「至少有一处」的话,漏掉其中一处照样绿,纪律 ②⁷)。
  const rt = regionFrom(accrual, 'export async function accrueRealtimeRebate', 'export async function settleDailyRebate', 'T04 · 实时计提');
  assert.match(rt, /const cap = dailyCapCentsFor\(block, u\.vipLevel\)/, '实时计提的日封顶没读新存储');
  const dy = regionFrom(accrual, 'async function settleDailyRebateForDate', 'export async function settleDailyRebateAll', 'T04 · 日结计提');
  assert.match(dy, /const cap = dailyCapCentsFor\(block, u\.vipLevel\)/, '日结计提的日封顶没读新存储');
  // 反方向:旧取值处不许留着(留着就是两份口径,而运营只改得动其中一份)。
  assert.doesNotMatch(accrual, /dailyRebateCapCents/, '计提又读回 vip.tiers 那一格了 —— 两份口径');
});

test('计提:归不到场馆就**不计提**,且排除名单排在场馆之前(PRD §3.3 的顺序)', () => {
  const rt = regionFrom(code(read(ACCRUAL)), 'export async function accrueRealtimeRebate', 'export async function settleDailyRebate', 'T04 · 实时计提');
  const iExcluded = rt.indexOf('isRebateExcluded(block, gameCode)');
  const iVenue = rt.indexOf('venueOfGame(');
  assert.ok(iExcluded > 0, '实时计提没有查返水排除名单 —— 名单配了也不生效');
  assert.ok(iVenue > 0, '实时计提没有按场馆归属 —— 分桶还在旧路上');
  assert.ok(iExcluded < iVenue, '排除名单排到了场馆之后 —— 顺序按 PRD §3.3:系数 → 排除 → 场馆费率 → 日封顶');
  assert.match(rt, /const venue = await venueOfGame\([\s\S]{0,80}?if \(!venue\) return;/,
    '归不到场馆时没有直接返回 —— 未归属的注必须不计提,不能兜进一个桶');
  assert.match(rt, /const cfg = venueRateConfig\(block, venue\.key\);\s*\n\s*if \(!cfg \|\| cfg\.mode !== 'realtime'\) return;/,
    '没定过价的场馆没有被挡住');
  assert.match(rt, /const gk = rtKey\(venue\.key\);/, '分桶键不是场馆 key');
  assert.match(rt, /const groupName = venue\.name;/, '快照名不是场馆展示名 —— 历史行会显示不出来源');
});

test('计提:日结那一路同样按场馆分桶、同样查排除名单', () => {
  // 2026-09-11(返水第二期):分桶那一段抽成了 `aggregateDailyVenueBuckets`(次日结算与返水页
  // 「今日已打」共用,PRD `2026-09-11-rebate-tiered-phase2` D-1),区间跟着搬过去,判据不变。
  // 另加一条**接线**:结算那一边必须真的调它、且**不传玩家**(传了就只结一个人)——
  // 只钉汇总函数本身的话,结算改回自己汇总或者不再调它,这条照样绿。
  const accrual = code(read(ACCRUAL));
  const settle = regionFrom(accrual, 'async function settleDailyRebateForDate', 'export async function settleDailyRebateAll', 'T04 · 日结计提接线');
  assert.match(settle, /const buckets = await aggregateDailyVenueBuckets\(tenant, tz, dateKey\);/,
    '次日结算没有走共用的汇总函数(或者传了玩家条件 —— 那样只会结一个人)');
  // 2026-09-17:注单汇总抽成共用内核 `aggregateDailyTurnover`(推广按天佣金也用它),
  // 「进不进桶、进哪个桶」留在返水自己的 `resolve` 里 —— 判据不变,写法从 if 块变成了提前返回。
  const dy = regionFrom(accrual, 'export async function aggregateDailyVenueBuckets', 'export async function todayDailyVenueTurnover', 'T04 · 日结计提');
  assert.match(dy, /if \(isRebateExcluded\(block, gameCode\)\) return null;/, '日结没有查返水排除名单');
  assert.match(dy, /const venue = await venueOfGame\(tenant\.id, gameCode, kind\);/, '日结没有按场馆归属');
  assert.match(dy, /\{ gk: venue\.key, groupName: venue\.name, cfg \}/, '日结的桶不是场馆');
  // 2026-09-17(PRD `switch-off-no-backfill`):窗口改成返水开关开着的若干段(`openSegments`),内核不变。
  assert.match(dy, /aggregateDailyTurnover\(tenant, segments, resolve, opts\)/, '日结没走共用汇总内核');
  assert.doesNotMatch(dy, /rebateSource|gamePlaneKeys/, '日结还在走五层继承链');
});

test('玩家侧看到的日封顶 = 引擎真正用的那个数(不许各读各的)', () => {
  const view = code(read('src/lib/vipView.ts'));
  assert.match(view, /dailyRebateCapCents: dailyCapCentsFor\(rebateBlock, t\.level\)/,
    '玩家 VIP 页与 360 抽屉还在照 vip.tiers 里那个已经没人读的旧值显示 —— 玩家看到的上限不是真的');
});

// ── ④ 新页面四样同批 + 首屏真的直出 ───────────────────────────────────────────

test('返水规则页进了菜单:游戏管理组、权限 settings.manage(PRD D-13)', () => {
  const m = TENANT_MENUS.find((x) => x.path === '/admin/rebate-rules');
  assert.ok(m, '返水规则页不在租户菜单里 —— 有页面没入口,运营点不到');
  assert.equal(m!.group, 'game', '返水规则页应在游戏管理组');
  assert.equal(m!.perm, 'settings.manage', '权限应是 settings.manage(PRD D-13),不新增权限键');
  // 旧页已经没有返水了,名字必须跟着改 —— 两个相邻菜单项都叫「返水」的话,
  // 运营点进旧那个会发现改不了返水(「删了机制、名字还活在运营文案里」那一类)。
  const old = TENANT_MENUS.find((x) => x.path === '/admin/game-plane');
  assert.ok(old, '旧页从菜单里消失了 —— 它还是打码贡献与经验比例的唯一入口');
  assert.doesNotMatch(old!.label, /返水/, `旧页仍叫「${old!.label}」,而它里面已经没有返水`);
});

test('返水规则页的图标登记了 —— 缺了那一项在侧栏只有文字、比别人矮半格', () => {
  const icons = regionFrom(read('src/app/admin/AdminShell.tsx'),
    'const ICONS: Record<string, React.ReactNode> = {', '\n};', 'T04 · 图标表');
  assert.match(icons, /'\/rebate-rules':/, "图标表里没有 '/rebate-rules' —— 按去掉侧前缀的页名做键");
});

test('返水规则页进了部署指南,href 指得对,impact 说得出真后果', () => {
  const item = CONFIG_ITEMS.find((c) => c.key === 'rebate.rules');
  assert.ok(item, '部署指南里没有返水规则这一项 —— 新租户上线时没人知道要看它');
  assert.equal(item!.href, '/admin/rebate-rules');
  assert.equal(item!.where, 'tenant-admin');
  // 「不配则无返水」写得太轻:新模型没有默认层,不配是**一分不发且不报错**。
  assert.match(item!.impact, /一分返水都不发|不计提/, 'impact 没写出「不配 = 一分不发且零报错」');
  // 旧那条也要跟着改:它的 impact 曾写「不配则无返水」,而返水已经不在那一页了。
  const old = CONFIG_ITEMS.find((c) => c.key === 'gamePlane');
  assert.ok(old, '旧那条从部署指南里消失了');
  assert.doesNotMatch(old!.impact, /不配则无返水/, '旧那条的 impact 还写着返水,而返水已经搬走了');
});

test('返水规则页首屏真的由服务端直出 —— 不是只在豁免表里登记了一下', () => {
  // `test/adminFirstPaint.test.ts` ⑦ 判的是**目录名在不在「已直出」集合里**,
  // 所以把服务端那半删掉、名字留在集合里,它照样绿。这条补上真正的事实(照 T05 的写法)。
  const page = read(PAGE);
  assert.match(page, /listVenues\(tenantId\)/, 'page.tsx 没有在服务端查场馆表');
  assert.match(page, /initialRebate=\{rebateBlockOf\(config\)\}/, '查了但没把已存的费率传给客户端组件');
  const client = read(CLIENT);
  assert.match(client, /useState<MatrixForm>\(\(\) => matrixFormFromBlock\(initialRebate/,
    '客户端没把直出的数据当初值 —— 首屏会退回空表格');
  assert.doesNotMatch(code(client), /useEffect\(/,
    '页面又在挂载后拉了一次 —— 首屏白画一遍还多一个往返,直出等于没做');
});

test('等级轴与 VIP 页同源 —— 页面不许自己数一遍 config.vip.tiers', () => {
  // 各数一遍的形态:运营在 VIP 页插一档之后,这张表的列与玩家实际等级号错开一位,
  // 而两处代码单看都对。`getVipTiers` 会按 XP 门槛升序重排并重新编号。
  const page = code(read(PAGE));
  assert.match(page, /getVipTiers\(tenant\)\.map/, '页面没走 getVipTiers —— 等级轴会与 VIP 页漂');
  assert.doesNotMatch(page, /vip\.tiers/, '页面自己去数 config.vip.tiers 了');
});

test('返水规则页不在前端重判「阶梯能不能保存」,拒绝时说得出是哪几行', () => {
  // ⚠️ 勘误(2026-09-10,T104):本条原名「能不能切阶梯」。PO 拍板切换自由、**保存时拦**,
  // 判定从 `switchMode` 挪进了 `save()`(位置由 `test/rebateTieredSaveGuard.test.ts` 钉),
  // 这里钉的仍是「判定只有共用那一份、吃当前表单、列得出行名」三件事,一条没变。
  const client = code(read(CLIENT));
  assert.match(client, /realtimeVenuesBlockingTiered\(\{ settleMode: settle \}, venueKeys\)/,
    '保存前的判据不是共用的那一份 —— 页面与取值层各写一遍必漂');
  // 第二个参数(当前存在的行)**必须传** —— 上面那条正则已经把它写进锚点里了,
  // 不传的话孤儿键会被当成拦截项列出来,运营看到一个页面上不存在的编号,
  // 那个模式从此切不过去(2026-09-08 PO 实机撞到)。行为断言在本文件上方那两条。
  assert.match(client, /blockers\.map\(\(k\) => <Tag/, '拒绝时没有列出是哪几行 —— 运营不知道去改哪');
  // 判据必须吃**当前表单**:读已存配置的话,运营先改成日结再切仍然被拒,
  // 而页面上明明已经全是日结。
  assert.doesNotMatch(client, /realtimeVenuesBlockingTiered\(initialRebate\)/, '保存前的判据读的是旧配置');
});

test('返水规则页:每列都有 width 且取自档位常量,scroll.x 恰好等于列宽之和', () => {
  // 比列宽之和大 → `fixed:'right'` 的操作列盖住左邻列;比可用宽大 → 挂无谓横滚条。
  // 两件事都只有打开浏览器才看得见,所以判据写成「两处必须是同一组数」。
  const src = read(CLIENT);
  const wdef = regionFrom(src, 'const W = {', '} as const;', 'T04 · 列宽档位');
  const members = [...wdef.matchAll(/(\w+): (COL\.[a-z]+(?:\(\d+\))?|COL_NAME|COL_TEXT|COL_NOTE)/g)];
  assert.ok(members.length >= 5, `只解析出 ${members.length} 个列宽档 —— 守卫在空转`);
  for (const m of members) {
    assert.match(m[2], /^(COL\.[a-z]+(\(\d+\))?|COL_NAME|COL_TEXT|COL_NOTE)$/,
      `列宽 ${m[1]} 不是档位常量 —— 档位在 src/lib/adminColumnWidths.ts,不许自己拍数字`);
  }
  // 两张表**各钉一条**:合并的话,改坏其中一张照样绿(纪律 ②⁷)。
  const cases: [string, string, string, string][] = [
    ['矩阵表', 'const matrixColumns = [', '\n  ];', 'const matrixScrollX ='],
    ['阶梯表', 'const tierColumns = [', '\n  ];', 'const tierScrollX ='],
  ];
  for (const [label, start, end, scrollAnchor] of cases) {
    const cols = regionFrom(src, start, end, `T04 · ${label}列定义`);
    const used = new Set([...cols.matchAll(/\bwidth: (W\.\w+)/g)].map((m) => m[1]));
    assert.ok(used.size >= 3, `${label}只解析出 ${used.size} 个 width —— 有列没写 width,或解析口径变了`);
    const scroll = regionFrom(src, scrollAnchor, ';', `T04 · ${label} scroll.x`);
    const inScroll = new Set([...scroll.matchAll(/\bW\.\w+/g)].map((m) => m[0]));
    assert.deepEqual([...inScroll].sort(), [...used].sort(), `${label}的 scroll.x 与列宽之和对不上`);
  }
  assert.match(src, /scroll=\{\{ x: matrixScrollX \}\}/, '矩阵表没用那个算出来的宽度');
  assert.match(src, /scroll=\{\{ x: tierScrollX \}\}/, '阶梯表没用那个算出来的宽度');
});

test('给运营看的字符串里不许有 markdown 星号,也不许有 HTML 实体', () => {
  // 两条同族,都是**只有打开浏览器才看得见**的:
  //  · markdown `**` 进 antd `<Text>` 显示成字面星号(admin-design,T05 被抓到过);
  //  · HTML 实体 `&gt;` 写在**当作值传进去的字符串**里(比如 `.join(' &gt; ')`)时
  //    不会被解码 —— React 把整串当文本渲染,运营看到的就是字面的「&gt;」。
  //    2026-09-07 本单实机当场撞到,而 typecheck 与 3719 条单测全绿。
  //    ⚠️ 判据分不出「JSX 标记里的实体」和「字符串里的实体」,所以一律禁 ——
  //    要真的 `>`,写真的 `>`;JSX 文本里的裸 `>` 是合法的。
  for (const f of [CLIENT, PAGE]) {
    const src = read(f);
    // 注释里的加粗/实体是给读代码的人看的,`code()` 已经滤掉。
    for (const [i, line] of code(src).split('\n').entries()) {
      assert.doesNotMatch(line, /\*\*/, `${f}:${i + 1} 运营可见文案里出现了 markdown 星号:${line.trim()}`);
      assert.doesNotMatch(line, /&(gt|lt|amp|quot|#\d+);/,
        `${f}:${i + 1} 运营可见文案里出现了 HTML 实体(不会被解码,会原样显示):${line.trim()}`);
    }
  }
});

test('生效值总览的接口放开成「两把钥匙任一」(战役裁决 D-23)', () => {
  // 只持 `settings.manage` 的运营原来点进去接口 403,而这份总览是
  // 「未归属 = 不返水 + 打码 0%」的唯一信号面 —— fail-closed 的闸被权限挡住,
  // 等于装了没人看得见。
  const route = code(read('src/app/api/admin/game-plane/effective/route.ts'));
  assert.match(route, /adminScope\(undefined, \{ tenantOnly: true \}\)/,
    '还在用单一权限键 —— 两把钥匙任一放不进 adminScope 的单参数');
  assert.match(route, /hasPermission\(operator, 'games\.manage'\)/, '少了 games.manage 那把');
  assert.match(route, /hasPermission\(operator, 'settings\.manage'\)/, '少了 settings.manage 那把');
  assert.match(route, /return jsonError\('无权限', 403\)/, '两把都没有时不拒 —— 那是放开成任何人都能看');
  // `tenantOnly` 不许去掉:场馆与配置都是租户内的东西。
  assert.match(route, /tenantOnly: true/, '去掉了 tenantOnly —— 平台操作员没有「自己的租户」可看');
});

// ── ⑤ T07(2026-09-09):列表改成场馆树 + 当前生效的定价模式 + 不分页 ─────────
//
// PO 实机配完 29 行之后提的三条呈现需求。三条各自的**最坏失败**都不报错:
//  · 树丢一行 → 那一行的价目从此没人配得到,而计提侧照样当它没定价、一分不发;
//  · 「当前生效」读了表单值 → 运营切了模式没保存,页面说按阶梯、计提还按矩阵;
//  · 分页没关 → 一级类别超过 20 个的那天突然分页(树的分页**只数父行**,
//    所以今天肉眼根本看不出这一条做没做)。

const CAT_OPTS = [
  { key: 'live', label: '真人', sortOrder: 20 },
  { key: 'egame', label: '电子', sortOrder: 10 },
  { key: 'lottery', label: '彩票', sortOrder: 30 },
];
const vrow = (key: string, categoryKey: string, sortOrder = 0) =>
  ({ key, categoryKey, sortOrder, enabled: true });

test('⑤ 场馆树:**进去几行,出来几行** —— 丢一行 = 那一行的价目从此没人配得到', () => {
  const rows = [
    vrow('v:egame:pp', 'egame'), vrow('v:live:ag', 'live'), vrow('v:egame:pg', 'egame'),
    vrow('v:lottery:hk6', 'lottery'),
    vrow('manual-row', 't_selfmade'),  // 类别表里没有它(自建一级)
    vrow('broken', ''),                // 空串:数据修坏时的形态
  ];
  const tree = buildVenueTree(rows, CAT_OPTS);
  const out = tree.flatMap((g) => g.children.map((r) => r.key));
  assert.equal(out.length, rows.length,
    `进去 ${rows.length} 行,出来 ${out.length} 行 —— 有场馆行从树上消失了,而它仍在计提侧被当成「没定价」`);
  assert.deepEqual([...out].sort(), [...rows.map((r) => r.key)].sort(),
    '出来的不是同一批行 —— 逐个 key 对不上');
});

test('⑤ 场馆树:父行名字取自类别表,认不出来的回退成 key(不许显示空白)', () => {
  const tree = buildVenueTree([vrow('a', 'egame'), vrow('b', 't_selfmade')], CAT_OPTS);
  const byKey = new Map(tree.map((g) => [g.categoryKey, g.name]));
  assert.equal(byKey.get('egame'), '电子');
  assert.equal(byKey.get('t_selfmade'), 't_selfmade',
    '类别表里没有的一级画成了空白 —— 运营会以为这一行坏了,而它只是自建的');
});

test('⑤ 场馆树:厅的先后按类别自己的 sortOrder(与玩家端顶栏品类条同源)', () => {
  // 各排各的话,后台这张表的厅顺序会和玩家看到的对不上。
  const tree = buildVenueTree(
    [vrow('c', 'lottery'), vrow('a', 'egame'), vrow('b', 'live')],
    CAT_OPTS,
  );
  assert.deepEqual(tree.map((g) => g.categoryKey), ['egame', 'live', 'lottery'],
    '厅按类别名的字典序或入参顺序排了,不是按 sortOrder');
});

test('⑤ 当前生效的定价模式:**取已存配置,不是表单选的那个**', () => {
  // 运营切了 Segmented 还没保存时,计提侧仍按已存的那一套算。
  const saved: RebateBlock = { mode: 'matrix' };
  const s1 = pricingStatus(saved, 'tiered');
  assert.equal(s1.effective, 'matrix', '把表单值当成了「当前生效」—— 页面与计提侧会各说各的');
  assert.equal(s1.dirty, true, '改了没保存却看不出来');
  const s2 = pricingStatus(saved, 'matrix');
  assert.equal(s2.dirty, false, '没改也标成「未保存」—— 那个提示会天天亮着,亮着就没人看');
  // 未配 = 矩阵(与 rebatePricingOf 同一条,不许在这里另起一个默认)。
  assert.equal(pricingStatus({}, 'matrix').effective, 'matrix');
  assert.equal(pricingStatus({ mode: 'tiered' }, 'tiered').effective, 'tiered');
});

test('⑤ 定价模式的名字只有一份 —— 页面不许自己写那两个中文词', () => {
  assert.equal(PRICING_LABEL.matrix, '按等级矩阵');
  assert.equal(PRICING_LABEL.tiered, '按打码阶梯');
  const src = code(read(CLIENT));
  for (const label of [PRICING_LABEL.matrix, PRICING_LABEL.tiered]) {
    assert.ok(!src.includes(`'${label}'`) && !src.includes(`"${label}"`),
      `页面里手写了「${label}」—— Segmented 与「当前生效」两处会分叉,读 PRICING_LABEL`);
  }
});

test('⑤ 页面用纯层装配树,自己不重算一遍分组/排序', () => {
  const src = code(read(CLIENT));
  assert.match(src, /buildVenueTree\(venues, categories\)/,
    '树不是共用件算的 —— 页面里的第二份分组/装配口径不可能被行为断言钉住');
  assert.doesNotMatch(src, /\.sort\(/,
    '页面里出现了排序 —— 组间/组内的序只有 venueGroupSpec 一份,这里重排会和场馆页、玩家端分叉');
  // 父行行键也走同一份(撞上场馆 key 的话 antd 会拿同一个 key 认两行)。
  assert.match(src, /venueGroupRowKey\(/, '父行行键是页面自己拼的');
});

test('⑤ 「当前生效」读的是 savedBlock(已存配置),不是表单里那个 mode', () => {
  const src = code(read(CLIENT));
  assert.match(src, /const \[savedBlock, setSavedBlock\] = useState<RebateBlock>\(initialRebate\)/,
    '已存配置不是从服务端直出的那份来的');
  assert.match(src, /pricingStatus\(savedBlock, mode\)/,
    '「当前生效」的两个入参写反了或读了表单值 —— 那正是这一条要防的形态');
  // 保存成功后整块换新:不换的话运营刚存完,页面还写着旧的生效模式。
  assert.match(src, /setSavedBlock\(rebate\)/, '保存成功后没有把已存配置换成刚存进去的那份');
  // 「表单选的 ≠ 已生效的」要看得出来还没保存。
  assert.match(src, /pricing\.dirty && \(/, '改了没保存时没有任何提示 —— 那个分叉就成了隐形的');
  assert.match(src, /当前生效:/, '页面上没有把「当前生效」这句话写出来');
});

test('⑤ 两张网格都关掉分页(树 + 分页会把父子切断),**逐表各钉一条**', () => {
  // 合并成「文件里出现过 pagination={false}」的话,改坏其中一张照样绿(纪律 ②⁷)。
  // 也别指望肉眼:antd 树形表格的分页**只数父行**,一级类别不到 20 个时看不出分页。
  const src = read(CLIENT);
  for (const [label, anchor] of [['矩阵表', 'columns={matrixColumns}'], ['阶梯表', 'columns={tierColumns}']] as const) {
    const region = regionFrom(src, anchor, '/>', `T07 · ${label}`);
    assert.match(region, /pagination=\{false\}/,
      `${label}没有显式关掉分页 —— 父行在这一页、它的场馆行在下一页,运营会看到一个空的厅`);
    assert.match(region, /dataSource=\{tree\}/, `${label}喂的还是平铺的场馆数组,不是树`);
    assert.match(region, /expandable=\{expandable\}/, `${label}没有展开态 —— 子行点不开`);
  }
});
