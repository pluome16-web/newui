import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';
import { rebateRateBps } from '../src/lib/rebate';
import { venueRateConfig, type RebateBlock } from '../src/lib/rebateVenueSpec';
import { wagerScopeV2Of } from '../src/lib/wagerVenueSpec';
import {
  matchesGameSearch, rebateEffectiveFor, wagerEffectiveFor,
} from '../src/lib/venueOverviewSpec';

// 生效值总览的三项优化(战役「打码实时读配置」T102,PO 2026-09-09 实机提):
// **搜索** + **返水比例列(A 方案:区间)** + **打码贡献列**。
//
// ── 为什么这三列不是「把当年摘掉的加回来」 ──────────────────────────────────
// 打码 T09 · 经验 T12 · 返水档 T13,三次摘掉的都是**五层继承链**算出来的值,
// 而那条链早已零消费方 —— 回一个没人读的数出去,页面上就是一列「看起来对的错值」,
// 运营会照着它调返水、调风控。这两个新值**此刻真的在被读**(返水在 `rebate.byVenue`
// 那条计提链、打码在 `wager.byVenue` 那条推进链),所以显示它们是正当的。
// **前提是从那条链取** —— 本文件一大半在钉这一条。
//
// 三类断言:
//  ① 行为(纯层喂真实形状跑一遍,不是 grep):区间怎么算、两个默认方向、两份名单;
//  ② 接线(纪律 ②⁗:纯函数写对、接错地方,故障形态一模一样);
//  ③ 渲染(只有源码守卫够得着 —— 单测不渲染,而这一列的最坏失败正是「显示成 0%」)。

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
/** 去掉注释再判 —— 说明性的注释里必然写着被扫的那几个名字(纪律 ②ʸ)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const FORM = 'src/app/admin/game-plane/GamePlaneForm.tsx';
const ROUTE = 'src/app/api/admin/game-plane/effective/route.ts';
const SPEC = 'src/lib/venueOverviewSpec.ts';

const V = 'v:egame:pg';

// ══ ① 返水比例:区间 + 三档 fail-closed ══════════════════════════════════════

test('🔴 返水:这一行**没进过价目表** → `unpriced`,不是「区间 0% – 0%」', () => {
  // 本单最要紧的一格。`venueRateConfig` 回 null 的语义是**不计提**,不是「费率是零」。
  // 两者在运营看来一模一样,而排查路径完全不同:前者去价目表补行,后者去核对费率
  // 是不是被谁改成了 0。这一页存在的理由就是让这种 fail-closed 看得见。
  const block: RebateBlock = { mode: 'matrix', matrix: { 'v:live:ag': { '0': 50 } } };
  assert.equal(venueRateConfig(block, V), null, '前置:这一行本来就该是「没定过价」');
  assert.deepEqual(rebateEffectiveFor({ block, gameCode: 'g1', venueKey: V, levels: [0, 1] }),
    { status: 'unpriced' },
    '「没进价目表」被算成了一个费率 —— 那会把「一分不发」说成「费率是零」');
});

test('🔴 返水:填了但**全是 0** 与「没定价」是两回事 —— 前者照常计提', () => {
  // `rebateVenueSpec` 文件头写着:0 是「每格真值」里的真值,那一行照常建计提行、
  // 玩家的「今日已打」也算上它(阶梯定档要用它当底数)。把两者合并的形态是
  // 运营看到「未定价」跑去补行,而那一行其实已经配好了、只是费率是 0。
  const block: RebateBlock = { mode: 'matrix', matrix: { [V]: { '0': 0, '1': 0 } } };
  const e = rebateEffectiveFor({ block, gameCode: 'g1', venueKey: V, levels: [0, 1] });
  assert.equal(e.status, 'priced', '「配了一排 0」被误报成未定价');
  assert.deepEqual(e.status === 'priced' && [e.minBps, e.maxBps], [0, 0]);
});

test('返水区间:每一格都由**计提侧那个 `rebateRateBps`** 出(矩阵 · 跨 VIP 等级)', () => {
  // ⚠️ 这条同时证明**没有**改成「对 `matrix` 的值取 min/max」:
  // 等级 2、3 在矩阵里**没有那一格**,而 `rebateRateBps` 对缺格返 0 —— 那正是
  // 一个 VIP2 玩家的真实待遇。取 `Object.values(matrix)` 的话最小值会是 50,
  // 页面上写「0.50% – 1.20%」,而 VIP2/VIP3 的玩家一分都拿不到。
  const block: RebateBlock = { mode: 'matrix', matrix: { [V]: { '0': 50, '1': 120 } } };
  const cfg = venueRateConfig(block, V)!;
  const levels = [0, 1, 2, 3];
  const e = rebateEffectiveFor({ block, gameCode: 'g1', venueKey: V, levels });
  assert.equal(e.status, 'priced');
  if (e.status !== 'priced') return;
  // 期望值**用同一个计提函数当场算出来**:哪天它的算术改了,这一页要跟着走,
  // 而这条断言会一起跟着走(写死 [0,120] 的话反而会在那天误报)。
  const expected = levels.map((l) => rebateRateBps(cfg, l, 0n));
  assert.equal(e.minBps, Math.min(...expected));
  assert.equal(e.maxBps, Math.max(...expected));
  assert.equal(e.minBps, 0, '缺格的等级没有按 0 算 —— 那是 VIP2 玩家的真实待遇');
  assert.equal(e.maxBps, 120);
  assert.equal(e.pricing, 'matrix');
  assert.equal(e.zeroBelowFloor, false, '矩阵模式不该有「未达最低档」这一说');
});

test('返水区间:阶梯模式跨各档取 min/max,并说得出「未达最低档是 0」', () => {
  // 阶梯的费率随**当日在该场馆的流水**走,所以区间是跨档取的。
  // `zeroBelowFloor` 是另一件事:最低档门槛 > 0 的行,没打够的玩家拿 0 ——
  // 不说的话运营会以为这一行的玩家至少能拿到 minBps。
  const withFloor: RebateBlock = {
    mode: 'tiered',
    tiers: { [V]: [{ minCents: 50_000, bps: 60 }, { minCents: 200_000, bps: 120 }] },
  };
  const a = rebateEffectiveFor({ block: withFloor, gameCode: 'g1', venueKey: V, levels: [0] });
  assert.deepEqual(a, { status: 'priced', pricing: 'tiered', minBps: 60, maxBps: 120, zeroBelowFloor: true });

  // 最低档门槛为 0 的行:第一笔注就有返水,不该挂那句提示。
  const noFloor: RebateBlock = {
    mode: 'tiered',
    tiers: { [V]: [{ minCents: 0, bps: 30 }, { minCents: 100_000, bps: 80 }] },
  };
  const b = rebateEffectiveFor({ block: noFloor, gameCode: 'g1', venueKey: V, levels: [0] });
  assert.deepEqual(b, { status: 'priced', pricing: 'tiered', minBps: 30, maxBps: 80, zeroBelowFloor: false });
});

test('返水:未归属 → `unassigned`(整条经济规则都摘出去,与打码、经验同向)', () => {
  const block: RebateBlock = { mode: 'matrix', matrix: { [V]: { '0': 50 } } };
  assert.deepEqual(rebateEffectiveFor({ block, gameCode: 'g1', venueKey: null, levels: [0] }),
    { status: 'unassigned' });
});

// ══ ② 打码贡献:默认方向与返水**相反** ═════════════════════════════════════

test('🔴 打码:场馆行**没定过价** → 100%(默认),与返水的「未定价 = 不发」方向相反', () => {
  // ⚠️ **这条不许与上面那条返水的合并**:合并之后改错一边不会红,而两边错的方向
  // 恰好相反 —— 把打码的未定价当成 0% 的后果是**每一笔新发的奖金都永远打不完码**
  //(玩家的钱锁死在奖金里,后台每一页都正常、账目全对、零报错)。
  const scope = wagerScopeV2Of({ wager: { byVenue: { 'v:live:ag': 5000 } } });
  const e = wagerEffectiveFor({ scope, gameCode: 'g1', venueKey: V });
  assert.equal(e.status, 'priced');
  if (e.status !== 'priced') return;
  assert.equal(e.venueBps, 10_000, '打码的「没定过价」被当成了 0 —— 奖金会永远打不完码');
  assert.equal(e.priced, false, '没定过价却被标成「已定价」—— 运营会以为这一行有人配过');
  assert.equal(e.actualBps, 10_000);
});

test('打码:定过价的行给行价,且「实际推进」= 系数 × 贡献(由推进侧那个函数出)', () => {
  // 这一页已经有「有效投注系数」一列,两个数并排会被读成两个独立的值,而它们是相乘的。
  // 乘积**必须由 `resolveWagerBpsV2`(`bonus.recordWagering` 调的那个)出** ——
  // 自己乘的形态是取整方向 / 排除名单 / 未归属三档里任何一档与推进侧分叉。
  const scope = wagerScopeV2Of({
    wager: { byVenue: { [V]: 5000 } },          // 打码贡献 50%
    turnoverCoef: { byVenue: { [V]: 5000 } },   // 有效投注系数 50%
  });
  const e = wagerEffectiveFor({ scope, gameCode: 'g1', venueKey: V });
  assert.equal(e.status, 'priced');
  if (e.status !== 'priced') return;
  assert.equal(e.venueBps, 5000, '行价没取对');
  assert.equal(e.priced, true);
  assert.equal(e.actualBps, 2500, '实际推进不是 系数 × 贡献 —— 两列并排会被读成两个独立的数');
});

test('打码:未归属 → 0%(PRD D-11 c,fail-closed)', () => {
  const scope = wagerScopeV2Of({ wager: { byVenue: { [V]: 5000 } } });
  assert.deepEqual(wagerEffectiveFor({ scope, gameCode: 'g1', venueKey: null }), { status: 'unassigned' });
});

test('未归属那一档:返水、打码、系数**三列同向** —— 都不给一个「看起来正常」的数', () => {
  // 未归属是这一页的头号信号。三列里只要有一列显示成 100%,运营就会以为没事。
  const block: RebateBlock = { mode: 'matrix', matrix: { [V]: { '0': 50 } } };
  const scope = wagerScopeV2Of({ wager: { byVenue: { [V]: 5000 } } });
  assert.equal(rebateEffectiveFor({ block, gameCode: 'g1', venueKey: null, levels: [0] }).status, 'unassigned');
  assert.equal(wagerEffectiveFor({ scope, gameCode: 'g1', venueKey: null }).status, 'unassigned');
});

// ══ ③ 两份排除名单是**两份** ═══════════════════════════════════════════════

test('排除名单①:只在**返水**名单里的游戏 —— 不返水,但打码照推', () => {
  // 合成一个「已排除」标记的话,运营分不出它到底是不返水还是不推打码。
  const block: RebateBlock = { mode: 'matrix', matrix: { [V]: { '0': 50 } }, excluded: ['g1'] };
  const scope = wagerScopeV2Of({ wager: { byVenue: { [V]: 5000 } } });   // 打码名单是空的
  assert.deepEqual(rebateEffectiveFor({ block, gameCode: 'g1', venueKey: V, levels: [0] }),
    { status: 'excluded' });
  assert.equal(wagerEffectiveFor({ scope, gameCode: 'g1', venueKey: V }).status, 'priced',
    '进了返水名单就连打码也一起停了 —— 两份名单被合并了');
});

test('排除名单②:只在**打码**名单里的游戏 —— 不推打码,但返水照返', () => {
  const block: RebateBlock = { mode: 'matrix', matrix: { [V]: { '0': 50 } } }; // 返水名单是空的
  const scope = wagerScopeV2Of({ wager: { byVenue: { [V]: 5000 }, excluded: ['g1'] } });
  assert.deepEqual(wagerEffectiveFor({ scope, gameCode: 'g1', venueKey: V }), { status: 'excluded' });
  assert.equal(rebateEffectiveFor({ block, gameCode: 'g1', venueKey: V, levels: [0] }).status, 'priced',
    '进了打码名单就连返水也一起停了 —— 两份名单被合并了');
});

test('两份名单都按**彩种**归并(六合彩玩法码 → 彩种码),两条各钉一条', () => {
  // 目录里是 `hk6`,而名单里运营可能存的是玩法计量码。归并单源 `venueGameKey`。
  const block: RebateBlock = { mode: 'matrix', matrix: { [V]: { '0': 50 } }, excluded: ['hk6:tema'] };
  assert.equal(rebateEffectiveFor({ block, gameCode: 'hk6', venueKey: V, levels: [0] }).status, 'excluded');
  const scope = wagerScopeV2Of({ wager: { byVenue: { [V]: 5000 }, excluded: ['hk6:tema'] } });
  assert.equal(wagerEffectiveFor({ scope, gameCode: 'hk6', venueKey: V }).status, 'excluded');
});

// ══ ④ 搜索 ═════════════════════════════════════════════════════════════════

test('搜索:按游戏名与游戏码过滤,不区分大小写;空词不过滤', () => {
  const row = { code: 'pg_fortune_ox', name: '招财神牛' };
  assert.equal(matchesGameSearch(row, ''), true, '空词应当不过滤');
  assert.equal(matchesGameSearch(row, '   '), true, '只有空白也应当不过滤');
  assert.equal(matchesGameSearch(row, '招财'), true, '按名字搜不到');
  assert.equal(matchesGameSearch(row, 'FORTUNE'), true, '按游戏码搜要不区分大小写');
  assert.equal(matchesGameSearch(row, 'pragmatic'), false, '不该命中的命中了');
});

test('🔴 搜索:六合彩**玩法计量码**(`hk6:tema`)要搜得到目录里的 `hk6`', () => {
  // 运营手里那串多半是从别处复制来的计量码;搜不到的话他的结论是「这一页没有这款游戏」。
  const hk6 = { code: 'hk6', name: '香港六合彩' };
  assert.equal(matchesGameSearch(hk6, 'hk6:tema'), true, '玩法码搜不到彩种 —— 归并没生效');
  assert.equal(matchesGameSearch(hk6, 'HK6:ZHENGMA'), true, '大写的玩法码搜不到');
  assert.equal(matchesGameSearch(hk6, 'hk6'), true);
  // 反向:归并**不许把不相干的码也归到一起**(`xx:yy` 不是彩种码,原样比)。
  assert.equal(matchesGameSearch({ code: 'pg_x', name: 'X' }, 'hk6:tema'), false);
});

test('搜索的归并判定**单源** `venueGameKey`,不许自己写 `indexOf(\':\')`', () => {
  // 两份判定必漂,漂了之后「运营搜得到的」与「名单真正命中的」会对不上。
  const body = regionFrom(read(SPEC), 'export function matchesGameSearch(', '\n}\n', 'T102 · 搜索判定');
  assert.match(body, /venueGameKey\(/, '搜索没走归并单源');
  assert.doesNotMatch(body, /indexOf\(\s*['"]:['"]\s*\)/, '又在这里另写了一份 `indexOf(\':\')` 归并');
});

// ══ ⑤ 接线(纪律 ②⁗:纯函数写对、接错地方,故障形态一模一样)═══════════════

test('接线①:接口喂的是**计提/推进侧**那批函数,不在这一层照谓词重拼一份', () => {
  const src = code(read(ROUTE));
  // 取数料整份读一次(逐行只做查表,零额外查询)。
  assert.match(src, /const rebateBlock = rebateBlockOf\(tenant\.config\);/, '返水配置不是从 `rebateBlockOf` 取的');
  assert.match(src, /const wagerScope = wagerScopeV2Of\(tenant\.config\);/,
    '打码不是喂推进侧那份快照 —— 自己拼一份 scope 会与推进侧分叉');
  assert.match(src, /const levels = getVipTiers\(tenant\)\.map\(\(t\) => t\.level\);/,
    '等级轴不是 `getVipTiers` —— 运营在 VIP 页插一档之后,这一页的区间会按错开一位的等级算');
  // **归属这一维必须是真值**,不许让开:让开的形态是未归属的游戏在这一页显示成正常费率。
  assert.match(src, /rebate: rebateEffectiveFor\(\{\s*\n\s*block: rebateBlock, gameCode: g\.code, venueKey: at\.venue\?\.key \?\? null, levels,/,
    '返水那一列没接上,或归属这一维被让开了');
  assert.match(src, /wager: wagerEffectiveFor\(\{\s*\n\s*scope: wagerScope, gameCode: g\.code, venueKey: at\.venue\?\.key \?\? null,/,
    '打码那一列没接上,或归属这一维被让开了');
  // 负向:这一层不许自己判一次(判定全在纯层)。
  for (const bad of ['venueRateConfig(', 'rebateRateBps(', 'venueWagerBps(', 'isRebateExcluded(', 'isWagerExcluded(']) {
    assert.ok(!src.includes(bad), `接口里又自己调了一次 ${bad} —— 判定应当只在纯层 venueOverviewSpec`);
  }
});

test('接线②:纯层的返水判定真的走 `venueRateConfig` + `rebateRateBps`,不绕过去读原始配置', () => {
  const body = regionFrom(read(SPEC), 'export function rebateEffectiveFor(', '\n}\n', 'T102 · 返水生效值');
  assert.match(body, /venueRateConfig\(a\.block, a\.venueKey\)/, '没走计提侧的取配置函数');
  assert.match(body, /rebateRateBps\(cfg,/, '费率不是计提侧那个函数算的');
  assert.match(body, /isRebateExcluded\(a\.block, a\.gameCode\)/, '排除名单不是计提侧那个判定');
  // 绕过去直接读原始配置 = 第二事实源(`venueRateConfig` 里那三条口径会被跳过)。
  assert.doesNotMatch(body, /a\.block\.(matrix|tiers)/, '绕过 `venueRateConfig` 直接读了原始价目表');
});

test('接线③:纯层的打码判定全部走推进侧那份 scope 的同一批函数', () => {
  const body = regionFrom(read(SPEC), 'export function wagerEffectiveFor(', '\n}\n', 'T102 · 打码生效值');
  assert.match(body, /isWagerExcluded\(\{ excluded: a\.scope\.excluded \}, a\.gameCode\)/, '排除名单没走推进侧那个判定');
  assert.match(body, /venueWagerBps\(\{ byVenue: a\.scope\.venues \}, a\.venueKey\)/, '行价没走推进侧那个取值');
  assert.match(body, /resolveWagerBpsV2\(a\.scope, a\.gameCode, a\.venueKey\)/,
    '「实际推进」是这一层自己乘出来的 —— 必须由推进侧那个函数出');
});

test('接线④:页面只**读**接口回来的两个值,一格都不自己算', () => {
  const src = code(read(FORM));
  assert.match(src, /rebate: RebateEffective;/, '页面没接返水那个字段');
  assert.match(src, /wager: WagerEffective;/, '页面没接打码那个字段');
  for (const bad of ['venueRateConfig(', 'rebateRateBps(', 'venueWagerBps(', 'resolveWagerBpsV2(', 'isRebateExcluded(', 'isWagerExcluded(']) {
    assert.ok(!src.includes(bad), `页面自己算了一遍 ${bad} —— 那是第二事实源,漂移后显示的是「看起来对的错值」`);
  }
});

// ══ ⑥ 渲染(单测不渲染,这三条只有源码守卫够得着)═══════════════════════════

/** 「返水比例」那一列的 render 体。 */
const rebateCol = () =>
  regionFrom(code(read(FORM)), "{ title: '返水比例', width: COL.chain", '} },', 'T102 · 返水比例列');
/** 「打码贡献」那一列的 render 体。 */
const wagerCol = () =>
  regionFrom(code(read(FORM)), "{ title: '打码贡献', width: COL.chain", '} },', 'T102 · 打码贡献列');

test('🔴 渲染:返水「未定价」标红说**不返水**,绝不显示成 `0%`', () => {
  // 显示成 0% 就把「一分不发」说成「费率是零」——两者在运营看来一模一样,
  // 而排查路径完全不同。这一页存在的理由就是让这种 fail-closed 看得见。
  const col = rebateCol();
  const line = col.split('\n').find((l) => l.includes("e.status === 'unpriced'"));
  assert.ok(line, '返水列里没有「未定价」这一档了');
  assert.match(line!, /<Tag color="red">未定价 · 不返水<\/Tag>/,
    '「未定价」那一档没有标红说「不返水」');
  assert.doesNotMatch(line!, /0%/,
    '「未定价」被显示成了 0% —— 那是把「一分不发」说成「费率是零」');
  assert.match(line!, /这一行还没进价目表/, '没说清是哪一步没做(运营要知道去价目表补行)');
});

test('🔴 渲染:打码「未定价」显示 **100%(默认)** —— 与返水那一档方向相反,单独钉', () => {
  // ⚠️ **不许与上面那条合并**:合并之后改错一边不会红,而两边错的方向恰好相反。
  const col = wagerCol();
  assert.match(col, /pct\(e\.venueBps\)\}\{e\.priced \? '' : '\(默认\)'\}/,
    '打码列没有把「没定过价」这一档标出来(值仍是 100%,但运营要分得出有没有人配过)');
  assert.doesNotMatch(col, /未定价 · 不推打码/,
    '把打码的「没定过价」当成了停发 —— 那个方向是返水的,打码缺 key = 100%(照常推进)');
  // 「实际推进」必须画出来(它是 系数 × 贡献,而这一页已经有系数列)。
  assert.match(col, /实际推进 \$\{pct\(e\.actualBps\)\}/, '没画出「实际推进」—— 两列并排会被读成两个独立的数');
});

test('渲染:两份排除名单**分别**画,不合并成一个「已排除」', () => {
  // 合了的话运营分不出它到底是不返水还是不推打码 —— 两条各钉一条(纪律 ②⁷)。
  assert.match(rebateCol(), /<Tag color="orange">在返水排除名单里<\/Tag>/, '返水排除那一档没单独画');
  assert.match(rebateCol(), /算流水,但不参与返水/, '返水排除没说清后果');
  assert.match(wagerCol(), /<Tag color="orange">在打码排除名单里<\/Tag>/, '打码排除那一档没单独画');
  assert.match(wagerCol(), /算流水、返水照返,不推打码/, '打码排除没说清后果');
});

test('渲染:未归属那一档两列都说得出来(不返水 / 0%)', () => {
  assert.match(rebateCol(), /<Tag color="red">不返水<\/Tag>/, '返水列没画未归属那一档');
  assert.match(wagerCol(), /<Tag color="red">0%<\/Tag>/, '打码列没画未归属那一档');
});

// ══ ⑦ 搜索的接线:与两个既有筛子的叠加关系 ═════════════════════════════════

test('搜索**叠在**两个筛子之上,而那两个筛子之间仍然**互斥**', () => {
  const src = code(read(FORM));
  // 叠加:先按筛子收窄,再在结果里搜。反过来写(或写成互斥的第三档)会让
  //「在未归属里搜一款」变成「要么看未归属、要么搜」。
  assert.match(src, /const effFiltered = onlyUnassigned\s*\n\s*\? eff\.filter\(\(r\) => !r\.venueKey\)\s*\n\s*: onlyLost \? eff\.filter\(\(r\) => r\.lostFromVenueKey\) : eff;/,
    '两个筛子的互斥链被改了');
  assert.match(src, /const effShown = effFiltered\.filter\(\(r\) => matchesGameSearch\(r, query\)\);/,
    '搜索没有叠在筛子结果之上(或者没走单源判定)');
  // 互斥**两个方向各钉一条**:合成一条的话,删掉其中一个按钮的复位仍然绿,
  // 而那正是「同时开着两个筛子、运营看到交集却以为是并集」的形态。
  assert.match(src, /setOnlyLost\(false\); setOnlyUnassigned\(\(v\) => !v\);/,
    '「只看未归属」不再复位另一个筛子 —— 两个筛子会同时开着');
  assert.match(src, /setOnlyUnassigned\(false\); setOnlyLost\(\(v\) => !v\);/,
    '「只看掉出名单的」不再复位另一个筛子 —— 两个筛子会同时开着');
});

test('搜索:空态那句话**先看搜索词** —— 搜不到时不许说「没有未归属的游戏」', () => {
  // 那句话是错的,而且恰恰是反的:未归属的游戏可能有一堆,只是没有一款名字含这个词。
  // 与这一页 T05 那次「把『我没看到』说成『全都好』」是同一类。
  const src = code(read(FORM));
  const empty = regionFrom(src, 'locale={{ emptyText:', '/> }}', 'T102 · 空态');
  const idxQuery = empty.indexOf('query.trim()');
  const idxUnassigned = empty.indexOf('onlyUnassigned');
  assert.ok(idxQuery >= 0, '空态没有搜索那一档');
  assert.ok(idxUnassigned >= 0, '空态里「只看未归属」那一档没了');
  assert.ok(idxQuery < idxUnassigned,
    '搜索那一档没排在最前 —— 搜不到时会说「没有未归属的游戏」,而那句话恰恰是反的');
});

test('搜索是**纯前端过滤**:不新增接口、不分页(数据本来就一次性全量取回)', () => {
  const src = code(read(FORM));
  assert.equal((src.match(/fetch\(/g) ?? []).length, 1,
    '这一页多了一次取数 —— 搜索应当在已经取回来的 `eff` 上过滤');
  assert.match(src, /fetch\('\/api\/admin\/game-plane\/effective'\)/, '取数地址变了');
  const route = code(read(ROUTE));
  assert.ok(!route.includes('searchParams'), '接口开始收搜索参数了 —— 本单明确是前端过滤');
});

// ── 前置断言:扫描面别塌了(纪律 ②ᶻ′)────────────────────────────────────────
test('前置:本批改的三个文件都在扫描面里', () => {
  const files = new Set([
    ...repoFiles(/^src\/.*\.(ts|tsx)$/),
    ...repoFiles(/^test\/.*\.ts$/),
  ]);
  for (const f of [FORM, ROUTE, SPEC, 'test/effectiveOverview.test.ts']) {
    assert.ok(files.has(f), `${f} 不在扫描面里 —— 按 git 取集合的守卫对它全都是瞎的`);
  }
});
