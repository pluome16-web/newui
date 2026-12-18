import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { TENANT_MENUS } from '../src/lib/permissions';
import { CONFIG_ITEMS } from '../src/lib/deploymentConfig';
import { COL } from '../src/lib/adminColumnWidths';
import {
  attributeGame, countByVenue, factsFromPlaneKeys, RULE_TEXT, UNASSIGNED_TEXT,
} from '../src/lib/venueOverviewSpec';
import type { VenueRow } from '../src/lib/venueSpec';

// 场馆页 + 「各游戏当前生效值」归属总览(战役 T05)。
//
// 这个文件钉三类东西:
//  ① 归属与未归属的**判定**(纯层,喂真实形状跑一遍,不是 grep);
//  ② 「摘掉返水编辑面**但不摘数据**」那条 —— 它是本单唯一一条失败完全静默、且直接掉钱的;
//  ③ 新页面的四样同批交付(菜单 / 图标 / 部署指南 / 列宽)。

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
/** 去掉注释再判 —— 说明退役的注释里必然写着被扫的那几个名字(纪律 ②ʸ)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const FORM = 'src/app/admin/game-plane/GamePlaneForm.tsx';
const CLIENT = 'src/app/admin/venues/VenuesClient.tsx';

const row = (o: Partial<VenueRow> & { key: string }): VenueRow => ({
  categoryKey: 'slots', rule: 'vendor', enabled: true, ...o,
});

// ── ① 归属判定 ─────────────────────────────────────────────────────────────

test('归属:命中时返回的必须是入参数组里的**那一个对象** —— 伪造的兜底行过不了', () => {
  // 引用相等这条不是洁癖:它排除了「判不出来就现造一行默认」这种实现。
  // 新模型明确没有默认行,归不上必须是可见的零行。
  const rows = [row({ key: 'pg_slots', vendorKey: 'PG' })];
  const at = attributeGame(rows, { gameCode: 'g1', categoryKey: 'slots', vendorKey: 'PG' });
  assert.equal(at.venue, rows[0], '返回的不是原数组里那一行');
  assert.equal(at.rule, 'vendor');
  assert.equal(at.unassignedReason, null);
});

test('归属优先级:指定游戏 > 自建分类 > 类别 × 厂商,逐档撤掉逐档回落', () => {
  const games = row({ key: 'z_games', rule: 'games', gameCodes: ['g1'] });
  const subcat = row({ key: 'm_sub', rule: 'subcat', subCategoryId: 'sub1' });
  const vendor = row({ key: 'a_vendor', rule: 'vendor', vendorKey: 'PG' });
  const facts = {
    gameCode: 'g1', categoryKey: 'slots', vendorKey: 'PG',
    subCategoryId: 'sub1', subCategoryParentKey: 'slots',
  };
  // key 故意排成 z / m / a:命中靠的是规则优先级,不是字典序或数组顺序。
  assert.equal(attributeGame([games, subcat, vendor], facts).venue?.key, 'z_games');
  assert.equal(attributeGame([subcat, vendor], facts).venue?.key, 'm_sub');
  assert.equal(attributeGame([vendor], facts).venue?.key, 'a_vendor');
});

test('未归属①:一级类别没有稳定标识(战役裁决 D-21 那一支)', () => {
  const at = attributeGame([row({ key: 'pg_slots', vendorKey: 'PG' })], { gameCode: 'g1', vendorKey: 'PG' });
  assert.equal(at.venue, null);
  assert.equal(at.unassignedReason, 'no_category_key');
});

test('未归属②:本该收下它的那一行被禁用了 —— 要说得出是哪一行', () => {
  // PRD §3.2 说「正常情况下未归属只由禁用产生」,所以这一档必须能被运营直接认出来:
  // 说「还没建行」的话运营会跑去建一行新的,而真正要做的只是把开关打开。
  const rows = [row({ key: 'pg_slots', vendorKey: 'PG', enabled: false })];
  const at = attributeGame(rows, { gameCode: 'g1', categoryKey: 'slots', vendorKey: 'PG' });
  assert.equal(at.venue, null);
  assert.equal(at.unassignedReason, 'venue_disabled');
  assert.equal(at.disabledVenueKey, 'pg_slots', '没说出是哪一行被禁用 —— 运营不知道去开哪个开关');
});

test('未归属③:禁用的行**不匹配这款游戏**时,不许误报成「被禁用了」', () => {
  // 这条是 ② 的证伪面:实现里如果只问「有没有禁用的行」而不问「那一行匹不匹配它」,
  // 整个租户只要有任意一行被禁用,所有未归属游戏都会被说成「被禁用挡住」——
  // 运营照着去开一个毫不相干的开关,而真正的原因(压根没建行)被盖住。
  const rows = [row({ key: 'ag_live', categoryKey: 'live', vendorKey: 'AG', enabled: false })];
  const at = attributeGame(rows, { gameCode: 'g1', categoryKey: 'slots', vendorKey: 'PG' });
  assert.equal(at.unassignedReason, 'no_venue_row');
  assert.equal(at.disabledVenueKey, undefined);
});

test('未归属:判定顺序 —— 没有一级标识时,不许先说「还没建行」', () => {
  // 顺序错了的形态:一级没标识的游戏被说成「这个一级类别下还没有场馆行」,
  // 运营去建行,建完发现还是未归属(因为它压根解析不出一级)。
  const at = attributeGame([], { gameCode: 'g1' });
  assert.equal(at.unassignedReason, 'no_category_key');
});

test('PlaneKeys → 归属事实:自研落伪厂商,三方取厂牌', () => {
  assert.equal(factsFromPlaneKeys('dice', 'inhouse', { group: 'original' }).vendorKey, 'inhouse');
  assert.equal(factsFromPlaneKeys('pp:x', 'provider', { group: 'slots', vendor: 'PP' }).vendorKey, 'PP');
  assert.equal(factsFromPlaneKeys('pp:x', 'provider', undefined).categoryKey, undefined);
});

test('PlaneKeys → 归属事实:subcat 有值时父一级就是 group(转接的承重一条)', () => {
  // `gamePlaneKeys` 已经把「二级挂在别的一级下」过滤成 undefined,
  // 所以这样填出来的事实,在 venueSpec 的 subcatUsable 眼里与直接查库同真同假。
  const withSub = factsFromPlaneKeys('g1', 'provider', { group: 'slots', vendor: 'PG', subcat: 'sub1' });
  assert.equal(withSub.subCategoryParentKey, 'slots');
  const noSub = factsFromPlaneKeys('g1', 'provider', { group: 'slots', vendor: 'PG' });
  assert.equal(noSub.subCategoryParentKey, undefined, '没有二级却填了父一级 —— 会让 subcat 行凭空命中');

  // 真跑一遍:填出来的事实必须真的能命中 subcat 行。
  const rows = [row({ key: 's1', rule: 'subcat', subCategoryId: 'sub1' })];
  assert.equal(attributeGame(rows, withSub).venue?.key, 's1');
  assert.equal(attributeGame(rows, noSub).venue, null);
});

test('每行收着几款:与归属同一次算出来,未归属的不计进任何一行', () => {
  const counts = countByVenue([
    { venue: { key: 'a' } }, { venue: { key: 'a' } }, { venue: { key: 'b' } }, { venue: null },
  ]);
  assert.equal(counts.get('a'), 2);
  assert.equal(counts.get('b'), 1);
  assert.equal([...counts.values()].reduce((x, y) => x + y, 0), 3, '未归属被算进了某一行');
});

test('未归属三档与三种成员规则都有人话文案 —— 少一档运营就看到一个空格子', () => {
  for (const k of ['no_category_key', 'venue_disabled', 'no_venue_row'] as const) {
    assert.ok(UNASSIGNED_TEXT[k]?.length > 6, `${k} 没有说人话的原因`);
  }
  for (const k of ['games', 'subcat', 'vendor'] as const) {
    assert.ok(RULE_TEXT[k]?.length > 1, `${k} 没有成员规则文案`);
  }
});

// ── ② 摘编辑面 → 摘写入口(2026-09-08 战役 T13 换了守法)────────────────────
//
// ⚠️ **勘误(T13)**:这里原来有三条守卫,钉的是 `gamePlaneKnobSpec` 的**逐字节透传**
// (「运营改一下打码贡献 → 保存 → 全站返水费率被静默清空」)。那条路径 T13 起
// **不存在了**:`api/admin/tenant` 的 PUT 不再收 `gamePlane`,编辑面在 T05/T09/T12
// 已分三次摘光,`gamePlaneKnobSpec` 因此零消费方、随 T13 删除。
//
// 把一条已经不可能发生的失败继续钉着,等于给它上了锁(change-discipline 点名的形态)。
// 换成**留下那条路**的判据 —— 而它比透传更硬:**存量 `config.gamePlane` 现在零写入方**。
// 这一条承重的理由没变:那份存量值是 `scripts/materialize-venues.ts` 的唯一取值源,
// 而 PRD §3.8「返水差异为零才许切换」那道硬闸就是拿它算的。被谁悄悄改写一次,
// 报告会开始说谎,而没有任何信号。

test('② 存量 `config.gamePlane` 零写入方 —— 它是物化对照的取值源,谁都不许再写', () => {
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  assert.ok(!/gamePlane:\s*z\b/.test(route),
    '租户 PUT 又收 `gamePlane` 了 —— 存量物化的取值源会变成一条谁都能悄悄改写的路径');
  assert.ok(!/cfg\.gamePlane\s*=/.test(route),
    '租户 PUT 又写 `cfg.gamePlane` 了 —— 同上');
  // 前置:这条守卫得真的扫到那份路由(锚没了要红,不能零违规式通过)。
  assert.match(route, /cfg\.rebate\s*=/,
    '前置断言失败:没在租户 PUT 里扫到 `cfg.rebate =` —— 这条守卫扫错文件了');

  // **全 `src/` 一起扫**「零写入方」那一半已并进 test/singleSiteRegistry.test.ts G2-20(2026-09-11 T09;
  // T08 · S-20 的两个已知实例一并搬过去)。新开一条别的路由去写它,上面两条一个都拦不住,那一行拦得住。
});

// ⚠️ **这条守卫 2026-09-07(战役 T09)到期,方向反过来了。**
// 它原来钉的是「旧页仍然改得动打码贡献(A 阶段它只有这一个入口)」——那在 A 阶段是对的。
// B 阶段把打码贡献搬去了「打码贡献」页(按场馆定价),旧页留着那个输入框就是
// **同一个旋钮两个入口**:运营在哪一边改都显示「已保存」,而发放侧只读新的那一份。
// 「新入口在不在」由 `test/wagerVenueSpec.test.ts` 钉;这里钉**旧入口确实没了**。
// ⚠️ **这两条 2026-09-08(战役 T12)合成一条,方向全部反过来。**
// 原来一条钉「打码的输入框没了」、一条钉「经验的输入框还在」。T12 按 PRD D-3 取消了
// 经验比例这个旋钮,于是**旋钮编辑器整个不存在了** —— 再按老写法切 `function KnobEditor(`
// 会切不到锚点(`regionFrom` 会直接失败,这是它该有的行为,纪律 ②ᵃ)。
// 现在钉的是「编辑器确实没了」+「三个输入框一个都不许回来」。
test('旧页**不再**改得动任何旋钮(T09 摘打码 · T12 取消经验,这一页已是只读总览)', () => {
  const src = read(FORM);
  assert.ok(!/function KnobEditor\(/.test(src), '旋钮编辑器又回来了 —— 这一页已经没有任何一个旋钮该在这里改');
  const c = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  assert.ok(!/value=\{value\.wager\}/.test(c), '旧页还留着打码贡献的输入框 —— 值在「打码贡献」页改');
  assert.ok(!/value=\{value\.xp\}/.test(c), '旧页还留着经验比例的输入框 —— 那个旋钮已被 PRD D-3 取消,改了不生效');
  // 反向:它得**真的还是那一页**,不是被顺手删空了 —— 总览表必须还在。
  assert.match(c, /dataSource=\{effShown\}/, '生效值总览的表格没了 —— 那是这一页现在唯一的职责');
});

test('旧页的返水**编辑面**确实摘干净了(负向断言扫全文件,不切片)', () => {
  // ⚠️ 负向断言只扫整份文件:按锚点切片时锚点一丢就切出空串、断言恒真(纪律 ②ᵃ)。
  const src = read(FORM);
  assert.doesNotMatch(src, /setRebate/, '返水编辑器的写入函数还在');
  assert.doesNotMatch(src, /pricing === 'tiered' \? \{ pricing, mode: 'daily' \}/, '矩阵/阶梯切换的下拉还在');
  assert.doesNotMatch(src, /添加档位/, '阶梯档位的编辑面还在');
  assert.doesNotMatch(src, /interface RebateState/, '返水编辑态的类型还在 —— 说明编辑面没摘干净');
});

// ── ③ 新页面四样同批 + 未归属看得见 ──────────────────────────────────────────

test('场馆页进了菜单:游戏管理组、权限 games.manage(PRD D-13)', () => {
  const m = TENANT_MENUS.find((x) => x.path === '/admin/venues');
  assert.ok(m, '场馆页不在租户菜单里 —— 有接口没入口,运营点不到');
  assert.equal(m!.group, 'game', '场馆页应在游戏管理组');
  assert.equal(m!.perm, 'games.manage', '权限应沿用 games.manage(D-13),不新增权限键');
});

test('场馆页的图标登记了 —— 缺了那一项在侧栏只有文字、比别人矮半格', () => {
  // `test/adminMenu.test.ts` 有一条通扫的;这里**再单钉一条**(纪律 ②⁷):
  // 通扫那条的前置断言靠存量项撑着,本批只加一项时它塌了也看不出来。
  const shell = read('src/app/admin/AdminShell.tsx');
  const icons = regionFrom(shell, 'const ICONS: Record<string, React.ReactNode> = {', '\n};', 'T05 · 图标表');
  assert.match(icons, /'\/venues':/, "图标表里没有 '/venues' —— 按去掉侧前缀的页名做键");
});

test('场馆页进了部署指南,href 指得对', () => {
  const item = CONFIG_ITEMS.find((c) => c.key === 'rebate.venues');
  assert.ok(item, '部署指南里没有场馆这一项 —— 新租户上线时没人知道要看它');
  assert.equal(item!.href, '/admin/venues');
  assert.equal(item!.where, 'tenant-admin');
  assert.match(item!.impact, /打码贡献 0%|不返水/, 'impact 没写出禁用一行的真实后果');
});

test('生效值总览:未归属**标红**且说得出是哪一步没做', () => {
  const src = read(FORM);
  assert.match(src, /<Tag color="red">未归属<\/Tag>/, '未归属没有标红 —— 留空会被读成「这一列还没做」');
  assert.match(src, /UNASSIGNED_TEXT\[r\.unassignedReason\]/, '未归属没有说出原因');
  assert.match(src, /只看未归属/, '上千款游戏里没有办法把未归属的挑出来看');
});

// ── 未归属现在有**三样**后果(2026-09-09 PO 把系数改判为 0,战役 T04)──────────
//
// 在此之前未归属只影响返水与打码;改判后经验也不涨,三个旋钮第一次同向。
// 而未归属对运营几乎是**静默**的,这一页是它唯一的信号面 —— 少说一样的形态是
// 运营以为只影响返水,而玩家打一整晚不升级会直接来找客服。
// ⚠️ 三样**各钉一条**(纪律 ②⁷):合成一条正则的话,删掉其中一样照样绿。

// ⚠️ **这一句在这一页出现两处**(说明段 + 未归属告警),而两处会各自被人改。
// 第一版守卫只写了一条 `read(FORM)` 的全文件正则 —— 证伪时把**告警那一处**的
// 「经验也不涨」删掉,守卫照样绿(说明段那一处喂饱了它)。那正是纪律 ②⁷ 说的
// 「一条断言盖多个落点,少一个照样绿」。所以按落点拆开,各切各的区域。

test('总览标红:说明段把未归属的三样后果说齐(不返水 · 打码 0% · 经验也不涨)', () => {
  const region = regionFrom(read(FORM), '<Paragraph type="secondary">', '</Paragraph>', 'T04 · 总览说明段');
  assert.match(region, /未归属 = <b>不返水、打码贡献 0%、经验也不涨<\/b>/,
    '说明段没把三样后果说齐 —— 「经验也不涨」是 2026-09-09 改判后新增的那一样,最容易漏');
});

test('总览标红:未归属告警把三样后果说齐(与说明段各钉一条,少一处照样绿)', () => {
  const region = regionFrom(read(FORM), '{unassignedCount > 0\n', '每款游戏都恰好落在一行场馆上', 'T04 · 未归属告警');
  assert.match(region, /未归属 = <b>不返水、打码贡献 0%、经验也不涨<\/b>/,
    '告警文案没把三样后果说齐 —— 运营会以为未归属只影响返水');
});

test('总览标红:仍然说得出「是哪一步没做」并指向场馆页(去掉指路 = 运营不知道去哪补)', () => {
  const src = read(FORM);
  assert.match(src, /「归属原因」那一列写着每一款是<b>哪一步<\/b>没做/, '标红文案不再说「哪一步没做」');
  assert.match(src, /去「<b>游戏管理 · 场馆<\/b>」页补行或启用对应的场馆行/, '指路没了');
});

test('总览:「取不回来」那一档没被改坏 —— 它说的是「没看到」,不是「没有未归属」', () => {
  // 这一页最坏的形态不是少一句话,是**把「我没看到」显示成「全都好」**(T05 实机撞过)。
  assert.match(read(FORM), /下面显示的不是「没有未归属」,是「没看到」/,
    '失败提示被改回静默留空/或改掉了措辞 —— 空表会被读成「没有未归属」');
});

test('总览:「另有 N 款系数为 0」只数**已归属**的,不与未归属重复计数', () => {
  // 未归属的系数本来就是 0,不加 `r.venueKey &&` 的话同一批游戏被数两遍,
  // 而文案写的是「**另**有」—— 运营会以为出问题的游戏比实际多一倍。
  assert.match(read(FORM), /eff\.filter\(\(r\) => r\.venueKey && r\.coefBps <= 0\)/,
    '「系数为 0」的计数没有排除未归属那一批');
});

test('总览:系数列把 0 的**两个来源**分开(未归属 vs 真的配了 0)', () => {
  // 合成一句「不计流水」的话,运营看到 0% 会跑去翻系数配置,而该动的是场馆归属。
  const src = read(FORM);
  assert.match(src, /<Tag color="red">0% · 未归属<\/Tag>/, '未归属那一档没有单独说出来');
  assert.match(src, /<Tag color="red">0% · 不计流水<\/Tag>/, '「真的配了 0」那一档没了');
});

test('总览接口:系数按**真实归属**取,不再传 undefined(传 undefined = 未归属显示 100%)', () => {
  const route = read('src/app/api/admin/game-plane/effective/route.ts');
  assert.match(route, /coefBps: coefBpsOf\(coef, g\.code, \{ venueKey: at\.venue\?\.key \?\? null \}\)/,
    '系数没有喂真实归属 —— 后台会把未归属的游戏显示成 100%,而计提侧按 0 走,两边当场分叉');
  // 负向:整份文件里不许再出现「把归属换成 undefined」。
  const bare = route.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.doesNotMatch(bare, /venueKey: undefined/, '又有人把归属这一维让开了');
});

test('生效值总览接口把归属一起给出来(它同时是 T06 物化脚本的导出源)', () => {
  const route = read('src/app/api/admin/game-plane/effective/route.ts');
  for (const f of ['venueKey', 'venueName', 'venueRule', 'unassignedReason', 'venueCounts', 'unassignedCount']) {
    assert.match(route, new RegExp(`${f}[,:]`), `响应体里没有 ${f}`);
  }
  // **归属不许在这一层重判**:判定在 venueSpec / venueOverviewSpec,这里只调用。
  assert.match(route, /attributeGame\(/, '接口没调归属判定');
  assert.doesNotMatch(route, /rule === 'vendor'/, '接口里自己重写了一遍成员规则匹配');
});

// ── 列宽:每列都写 width、都取自档位、scroll.x 恰好等于列宽之和 ────────────────

/**
 * 档位常量的**真名单**——从 `adminColumnWidths` 的导出里数出来,不在守卫里手抄一份正则。
 *
 * ⚠️ 原来这里写的是 `/^COL\.[a-z]+(\(\d+\))?$/`,而 `COL.shortId` 是驼峰 ——
 * 于是「用了一个真实存在的档位」会被判成「自己拍的数字」(2026-09-08 加编码列时当场撞到)。
 * 手抄的判据必然漂;从真注册表数出来的不会。
 */
const TIERS = new Set([
  ...Object.keys(COL).map((k) => `COL.${k}`),
  'COL_NAME', 'COL_TEXT', 'COL_NOTE',
]);
const isTier = (w: string) => TIERS.has(w.replace(/\(\d+\)$/, ''));

/** 取一段源码里所有 `width: <表达式>,` 的表达式。 */
function widthTerms(region: string): string[] {
  return [...region.matchAll(/\bwidth: ([^,\n]+),/g)].map((m) => m[1].trim());
}
/** 把 `A + B + C` 拆成 ['A','B','C']。 */
const sumTerms = (expr: string) => expr.split('+').map((t) => t.trim());
const norm = (xs: string[]) => [...xs].sort();

test('场馆页:每列都有 width 且取自档位常量,scroll.x 恰好等于列宽之和', () => {
  // 比列宽之和大 → `fixed:'right'` 的操作列盖住左邻列;比可用宽大 → 挂无谓横滚条。
  // 两件事都只有打开浏览器才看得见,所以判据写成「两处必须是同一组数」。
  const src = read(CLIENT);
  const cols = regionFrom(src, 'const columns = useMemo(', '], [counts, lost,', 'T05 · 场馆页列定义');
  const widths = widthTerms(cols);
  assert.ok(widths.length >= 6, `只解析出 ${widths.length} 个 width —— 解析口径变了或真的少写了列`);
  for (const w of widths) {
    assert.ok(isTier(w),
      `列宽 ${w} 不是档位常量 —— 档位在 src/lib/adminColumnWidths.ts,不许自己拍数字`);
  }
  const scroll = regionFrom(src, 'const scrollX =', ';', 'T05 · 场馆页 scroll.x').replace('const scrollX =', '');
  assert.deepEqual(norm(sumTerms(scroll)), norm(widths), 'scroll.x 与列宽之和对不上');
});

test('生效值总览:每列都有 width 且取自档位常量,scroll.x 恰好等于列宽之和', () => {
  const src = read(FORM);
  const cols = regionFrom(src, "{ title: '游戏', dataIndex: 'name'", '          ]}\n        />', 'T05 · 总览列定义');
  const widths = widthTerms(cols);
  // 7 列(2026-09-09 战役 T102 起):游戏 / 归属场馆 / 归属原因 / 有效投注系数 /
  // **返水比例** / **打码贡献** / 手工名单。
  // 后两列 2026-09-09 由 PO 实机提出,加得起的理由与那三列被摘掉的理由**是同一条**
  //(见下方):它们此刻真的在被读 —— 返水在 `rebate.byVenue` 那条计提链上,
  // 打码在 `wager.byVenue` 那条推进链上,而当年摘掉的是**零消费方的五层继承链**。
  // 七列合计 1340,1350 笔记本上会横滚 —— **放不下就横滚,不许撤列**(PO 2026-08-24)。
  // 前四列的来历:三个旋钮的五层生效值分三次摘干净,三个旧页名同批退役 ——
  //「打码贡献」T09 ·「经验比例」T12 ·「返水(五层)」T13,三个都已退役。
  // 三者都已改按场馆/系数定价,留着那一列显示的就是一个没人读的数,而运营会照着它调价。
  // 第 5 列(手工名单)加得起的理由与那三列被摘掉的理由是**同一条**——「这个数有没有人读」:
  // 掉出手工名单的那一款,其余每一列都是绿的(它已被下一档接住,按另一个价发钱),
  // 不单列一列这件事在这一页上**不可见**。
  // ⚠️ **写 `=== 7` 不写 `>= 7`**:这一页每加一列都要有人回来想一次「这个数还有人读吗」,
  // 而 `>=` 会让加列静默通过 —— 那三列正是这么长出来又被摘掉的。
  assert.equal(widths.length, 7, `解析出 ${widths.length} 个 width —— 解析口径变了,或真的加/少了列`);
  for (const w of widths) {
    assert.ok(isTier(w), `列宽 ${w} 不是档位常量`);
  }
  const scroll = regionFrom(src, 'const EFF_SCROLL_X =', ';', 'T05 · 总览 scroll.x').replace('const EFF_SCROLL_X =', '');
  assert.deepEqual(norm(sumTerms(scroll)), norm(widths), 'scroll.x 与列宽之和对不上');
  assert.match(src, /scroll=\{\{ x: EFF_SCROLL_X \}\}/, '表格没用那个算出来的宽度');
});

// ── ④ 2026-09-08 用户实机四条(排序 / 编码独立列 / 名字顺序 / 分页)────────────

test('④ 场馆表是**按一级类别分组的树**,分组与装配都不在页面里重算', () => {
  // 分组/装配最贵的失败是「某一行落进缝里从树上消失」——那条判据在 `venueGroupSpec` 的
  // 纯层单测里(进去几行出来几行,T09 起装配也钉在那里)。这里钉的是**这一页真的用了它**:
  // 判定写对、页面自己又算一遍,是本仓库反复踩的那个坑(纪律 ②⁗ 接线要单钉)。
  const src = read(CLIENT);
  assert.match(src, /import \{ buildVenueTree, venueGroupRowKey, type VenueTreeGroup \} from '@\/lib\/venueGroupSpec'/,
    '页面没从纯层取分组与装配');
  const region = regionFrom(src, 'const tree = useMemo(', '[rows, categories],', '2026-09-08 · 场馆树');
  assert.match(region, /buildVenueTree\(rows, categories,/, '树不是共用件装出来的 —— 这一页又写了一遍装配');
  // 父行上的启用/禁用数是这一页自己的统计,走 `extra` 回调(不并进共用件)。
  assert.match(region, /enabledCount: g\.enabledCount/, '父行的启用数不是从分组结果来的');
  assert.match(region, /disabledCount: g\.disabledCount/, '父行的禁用数不是从分组结果来的');
  // 真的接上了 —— 算出来不喂给表格是这类改动最常见的失败形态。
  assert.match(src, /dataSource=\{tree\}/, '分好组了却没把树喂给表格');
  assert.match(src, /rowKey=\{\(r\) => \(isGroup\(r\) \? venueGroupRowKey\(r\.categoryKey\) : r\.key\)\}/,
    '父行与子行的行键没有分开取 —— 撞了的话展开/选中会串到另一行上');
});

test('🔴 ④ 场馆表分页**显式关掉**,不是靠「一级类别本来就少于 20」蒙混', () => {
  // ⚠️ antd 的树形表格**分页只数父行**:今天 9 个一级类别 < 20,所以不关也看不出分页 ——
  // 而一级类别涨过 20 的那天它会突然分页,把父子切断:父行在这一页、它的场馆行落到
  // 下一页,运营点开一个厅看到里面是空的,零报错。
  // 这一页是三张表里**最早改成树**的那张,另两张(返水规则 / 打码贡献)各自补了这一条,
  // 只有源头漏掉,2026-09-09 T09 补上。
  const src = read(CLIENT);
  const region = regionFrom(src, '<AdminTable<TreeRow>', 'locale={{ emptyText:', 'T09 · 场馆表');
  assert.match(region, /pagination=\{false\}/,
    '场馆表没有显式关掉分页 —— `AdminTable` 会套用全站的 20 条/页(`LIST_PAGINATION`)');
  // 这是对全站规范的**例外**,理由必须留在改它的人眼前(不写的话下一个人做全站统一时会顺手改回去)。
  const near = src.slice(Math.max(0, src.indexOf('pagination={false}') - 900), src.indexOf('pagination={false}'));
  assert.match(near, /树/, '关分页没写理由 —— 它是对「20 条/页」那条规范的例外');
});

test('④ 树的父行不许被当成「一个什么都没填的场馆」画出来', () => {
  // 少判一次 `isGroup` 的形态:父行上出现「编辑/禁用/删除」三个按钮,点下去操作的是 undefined。
  const src = read(CLIENT);
  const cols = regionFrom(src, 'const columns = useMemo(', '], [counts, lost,', '2026-09-08 · 场馆页列定义');
  const ops = regionFrom(cols, "title: '操作'", 'fixed:', '2026-09-08 · 操作列');
  assert.match(cols, /isGroup\(r\) \? null/, '操作列没有对父行短路 —— 父行会带上点了会炸的按钮');
  assert.ok(ops.length > 0);
  // 「收着几款」父行给的是合计,必须由子行加出来(另算一遍就会和展开后对不上)。
  assert.match(cols, /r\.children\.reduce\(\(sum, c\) => sum \+ \(counts\[c\.key\] \?\? 0\), 0\)/,
    '父行的「收着几款」不是把子行加起来的');
});

test('④ 「一级类别」那一列随树撤掉,而信息落在父行上(撤列不许丢信息)', () => {
  const src = read(CLIENT);
  const cols = regionFrom(src, 'const columns = useMemo(', '], [counts, lost,', '2026-09-08 · 场馆页列定义');
  assert.doesNotMatch(cols, /title: '一级类别'/, '树里还留着「一级类别」列 —— 父行已经是它,一屏说两遍');
  // 落点:父行的名字由共用件从类别表取(`buildVenueTree` 内部,认不出来回退成 key)。
  assert.match(src, /buildVenueTree\(rows, categories,/,
    '父行的名字不再来自类别表 —— 那一列撤掉就等于信息没了');
});

test('④ 场馆编码是**独立一列**,不再挂在场馆名后面当小灰字', () => {
  const src = read(CLIENT);
  const cols = regionFrom(src, 'const columns = useMemo(', '], [counts, lost,', '2026-09-08 · 场馆页列定义');
  assert.match(cols, /title: '场馆编码', dataIndex: 'key'/, '没有独立的场馆编码列');
  // 反向:名字那一列不许再把 key 拼进去 —— 两处都显示编码就是同一个东西一屏两处,
  // 而名字列的省略号还会把它截掉一半。
  const nameCol = regionFrom(cols, "title: '场馆', dataIndex: 'name'", '},', '2026-09-08 · 场馆名列');
  assert.doesNotMatch(nameCol, /r\.key/, '场馆名列里又把编码拼回去了');
});

test('④ 存量自动行改名:只动**没被运营改过名**的那些,且改完会收敛', () => {
  // 名字是建行那一刻的快照,所以改了生成器,库里已有的行一个都不会变 ——
  // 在有存量的租户上那等于这次改格式什么也没发生。改名段补上这一半。
  const svc = code(read('src/lib/venues.ts'));
  const region = regionFrom(svc, '  for (const r of existing) {', '  if (res.renamed > 0)', '2026-09-08 · 存量改名');
  assert.match(region, /!autoVenueNameHistory\(labels\)\.includes\(r\.name\)\) continue/,
    '改名没有以「当前名字 ∈ 自动生成过的名字」为判据 —— 会把运营改过的名字一起抹掉');
  assert.match(region, /next === r\.name\) continue/, '已经是这一版名字的行还在被重写');
  assert.match(region, /!r\.autoManaged[\s\S]*continue/, '手工行也被改名了 —— 那些名字从来不是自动生成的');
  assert.match(region, /res\.renamed\+\+/, '改了名却不计数 —— 这一轮到底干成了没有说不出来');
  // 收敛:改完之后再跑一次不该再写。判据写在纯层上(新旧格式必须不同),
  // 那条在 `test/autoVenues.test.ts` ②′;这里钉的是**服务层真的用了那个判据**。
});

test('场馆页不在前端重判重叠/跨一级 —— 那会与服务端漂,且漂了运营看到两套说法', () => {
  const src = read(CLIENT);
  assert.doesNotMatch(src, /venueOverlap|gamesRowCategories/, '前端自己判了重叠');
  assert.match(src, /j\.error \|\| '操作失败'/, '没把服务端的拒绝理由原样透出');
});

test('自动行:删除按钮禁掉,且写明该用禁用 —— 服务端也拒(两道都要在)', () => {
  const src = read(CLIENT);
  assert.match(src, /disabled=\{r\.autoManaged\}/, '自动行的删除按钮没禁掉');
  const svc = read('src/lib/venues.ts');
  assert.match(svc, /autoManaged\) throw new VenueError/, '服务端没有拒绝删除自动行');
});

test('场馆页首屏真的由服务端直出 —— 不是只在豁免表里登记了一下', () => {
  // `test/adminFirstPaint.test.ts` ⑦ 判的是**目录名在不在「已直出」集合里**,
  // 所以把服务端那半删掉、名字留在集合里,它照样绿。这条补上真正的事实。
  const page = read('src/app/admin/venues/page.tsx');
  assert.match(page, /listVenues\(op\.tenantId!\)/, 'page.tsx 没有在服务端查场馆表');
  assert.match(page, /initialVenues=\{venues\}/, '查了但没传给客户端组件');
  const client = read(CLIENT);
  assert.match(client, /useState<VenueRow\[\]>\(initialVenues\)/, '客户端没把直出的数据当初值');
  const mount = regionFrom(client, 'useEffect(() => {', '}, [loadCounts]);', 'T05 · 场馆页挂载副作用');
  assert.doesNotMatch(mount, /void load\(\);/,
    '挂载后又拉了一次场馆表 —— 首屏白画一遍还多一个往返,直出等于没做');
});
