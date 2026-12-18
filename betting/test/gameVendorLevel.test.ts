import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeVendorDefs, providerLabel, knownProviderLabel } from '../src/app/games/providers';
import { rebateGroupLabel, GAME_ROW_PREFIX, type RebateNameBook } from '../src/lib/rebateLabelSpec';
import { regionFrom } from './sliceAt';

// ── 二级分类 = 游戏厂商(2026-08-28 用户拍板)──────────────────────────────────
//
// 三件事各自的失败形态都是**静默的**:
//  ① 成员关系若改成「另存一张表」→ 游戏改了分类,二级名单还挂在旧分类下,没人会发现;
//  ② 覆盖(改名/排序/隐藏)若没接到玩家端 → 后台点得动、存得下、玩家端一点不变(假配置面);
//  ③ 厂商费率层若在任一环节被剥掉 → 界面能配、保存成功、值不落库或不生效。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('① 覆盖合并:代码默认是种子,DB 覆盖赢;隐藏的直接不出现', () => {
  const defs = mergeVendorDefs(['REDT', 'JILI', 'PRGM'], [
    { vendorKey: 'REDT', label: '红虎', sortOrder: 1, hidden: false },
    { vendorKey: 'JILI', label: null, sortOrder: null, hidden: true },
  ]);
  assert.deepEqual(defs.map((d) => d.id), ['REDT', 'PRGM'], 'JILI 被隐藏后不该出现;REDT 的 sortOrder=1 要排到前面');
  assert.equal(defs[0].label, '红虎', '改名没生效');
  assert.equal(defs[1].label, 'Pragmatic Play', '没覆盖的应回落代码默认名');
  // 只覆盖一项时,另一项必须回落默认 —— 不回落的话「只改个名」会顺带把排序清成 0。
  const one = mergeVendorDefs(['REDT'], [{ vendorKey: 'REDT', label: '红虎', sortOrder: null, hidden: false }]);
  assert.equal(one[0].sortOrder, 31, '只改名却把排序也覆盖掉了');
});

test('② 成员关系必须是算出来的 —— 不许另存一张「分类下有哪些厂商」的表', () => {
  const schema = read('prisma/schema.prisma');
  // 只切到**这个模型自己的结尾**(第一个 `\n}\n`)。勘误(2026-09-20):原来切到下一个模型 `GameCatalogCategory` 为止,
  // 而 `TenantVendorImage`(租户自传的厂商图,按 (租户, 分类, 厂商) 存)恰好紧挨在 GameVendorOverride 后面,被这个过宽的切法一起扫进来,
  // 于是它合法的 `categoryId` 让本条误红 —— 红在守卫的切法上,不是红在「成员关系被存成表」。`TenantVendorImage` 存的是「某分类下某厂商的图」,
  // 没有图就没有行,不是「分类下有哪些厂商」的名单(名单仍由游戏算出来)。
  const start = schema.indexOf('model GameVendorOverride');
  const end = schema.indexOf('\n}\n', start);
  const model = start >= 0 && end > start ? schema.slice(start, end + 3) : '';
  assert.ok(model.length > 200, '解析不出 GameVendorOverride 模型 —— 守卫在空转');
  // 这张表只许有「覆盖三项」。出现 categoryId 就说明有人把成员关系存进来了。
  assert.ok(!/categoryId/.test(model), 'GameVendorOverride 里出现了 categoryId —— 成员关系被存成表了,它必然与实际漂开');
  assert.match(model, /vendorKey String   @unique/, '厂商键不再唯一 —— 覆盖会出现多行,取哪一行看运气');
  const lib = read('src/lib/gameVendors.ts');
  assert.match(lib, /export function vendorTree/, '二级树的推导函数没了');
  assert.match(lib, /PROMOTED_VENDORS\.has\(v\)/, '已提升为一级的供应商没被排除 —— 同一入口会一屏两处');
});

test('③ 覆盖必须真的接到玩家端 —— 否则后台那三个控件是假的', () => {
  const browse = read('src/lib/gameBrowse.ts');
  assert.match(browse, /loadVendorOverrides\(\)/, '玩家端取数没读覆盖表');
  assert.match(browse, /mergeVendorDefs\(provIds, vendorOverrides\)/, '玩家端没用同一份合并逻辑 —— 两边迟早说两个名字');
  // 顺序:被覆盖的排序必须真的决定胶囊顺序(原来是款数倒序,不改就等于排序框是假的)。
  assert.match(browse, /rank\.get\(/, '胶囊没按覆盖的顺序排 —— 后台那个排序输入框不会有任何效果');
  // 隐藏:整枚胶囊消失,但游戏仍在本厅内(不许顺手把游戏也筛掉)。
  assert.match(browse, /rank\.has\(c\.id\.slice\(PROV_PREFIX\.length\)\)/, '被隐藏的厂商胶囊没被滤掉');
  assert.ok(!/hidden/.test(read('src/lib/gameBrowseSpec.ts')), '判定层读了 hidden —— 隐藏是展示项,不该进筛选口径');
});

test('④ 厂商费率层:解析顺序仍然承重 —— 物化脚本按它取旧值,取错就是搬错价', () => {
  // ⚠️ **勘误(2026-09-08,战役 T13)**:这条原来钉「界面 → 接口 → 解析」整条链。
  // 前两环都已退役:界面在 T12 摘光(旧页只剩只读总览),**接口那一环 T13 摘掉**
  // (`config.gamePlane` 的 zod 与合并分支随写入口一起删,存量值从此只读)。
  // 拿一条已经不存在的链继续钉,等于给它上了锁。
  //
  // **第三环没退役,只是换了读者**:`scripts/materialize-venues.ts` 要按这个顺序
  // 取「切换前这款游戏是什么价、由哪一层定的」,与新场馆表逐款对照;PRD §3.8 那道
  // 「差异为零才许切换」的硬闸就是拿这份对照算的。顺序取错 = 报告说「逐位相同」而
  // 实际搬错了价,**两处代码单看都对**。
  const form = read('src/app/admin/game-plane/GamePlaneForm.tsx');
  assert.ok(!/vendors: vendorsCfg/.test(form), '旧页又开始提交厂商层了 —— 它已经是只读总览');
  // 写入口反向钉:接口不许再收 gamePlane(它是物化取值源,零写入方)。
  const api = read('src/app/api/admin/tenant/route.ts');
  assert.ok(!/gamePlane:\s*z\b/.test(api),
    '租户配置接口又收 gamePlane 了 —— 存量物化的取值源不许有写入方(test/venuePage ② 是同一条的正面)');
  // 解析吃得到,且排在分组之前 —— 钉在**还活着的两个读者**上
  //(原来钉的是 `gameXpBps`,那个导出已随 T13 删除)。
  const plane = read('src/lib/gamePlane.ts');
  assert.match(plane, /const ve = keys\?\.vendor \? readRebate\(p\.vendors\?\.\[keys\.vendor\]\) : null;\s*\n\s*if \(ve\) return[^\n]*\n\s*const gr = keys\?\.group/,
    'rebateSource 里厂商层不在分组之前 —— 物化会把厂商价当成分组价搬走');
  assert.match(plane, /const ve = keys\?\.vendor \? read\(p\.vendors\?\.\[keys\.vendor\]\) : null;\s*\n\s*if \(ve !== null\) return \{ bps: ve, from: 'vendor' \};\s*\n\s*const gr = keys\?\.group/,
    'effectiveKnob 里厂商层不在分组之前 —— 打码/经验的存量值会按分组档搬走');
  // 玩家看得到:见 ⑩ —— 玩家那张表的行现在来自场馆表,继任守卫在 rebatePlayerView ①。
});

test('⑤ 隐藏一家厂商不许影响钱 —— 它只是二级导航里的一枚胶囊', () => {
  // 定价键只认厂商码;`hidden` 属于 GameVendorOverride,资金解析根本不读那张表。
  const plane = read('src/lib/gamePlane.ts');
  const cats = read('src/lib/gameCategories.ts');
  for (const [f, src] of [['gamePlane.ts', plane], ['gameCategories.ts', cats]] as const) {
    assert.ok(!/gameVendorOverride/i.test(src),
      `${f} 读了厂商覆盖表 —— 藏一家或改个名就会改变已发生流水的费率`);
  }
  // 后台的隐藏确认必须把边界说出来,否则运营会以为「藏了 = 下架了」。
  assert.match(read('src/app/admin/games/GamesClient.tsx'), /它的游戏仍留在所属一级分类里、玩家照常能玩,返水与打码也一分不变。/,
    '隐藏的确认文案没说清边界');
});

test('⑥ 覆盖表必须在目录缓存的结构性失效面里', () => {
  // 不在的话:后台改完名/排序/隐藏,玩家端只靠快照 TTL 兜底 ——
  // 表现是「有的项好像生效了、有的没有」,而真相是**哪一项被看见取决于那一刻快照过没过期**。
  // 不报错、不稳定复现,只有把三项连着改一遍才撞得出来(2026-08-28 实测撞到)。
  const src = read('src/lib/catalogCache.ts');
  const list = src.slice(src.indexOf('invalidateOnWrite('), src.indexOf('() => bumpCatalogCache()'));
  assert.ok(list.includes('GameCategory'), '解析不出失效清单 —— 守卫在空转');
  assert.ok(list.includes('GameVendorOverride'),
    '二级覆盖表不在结构性失效清单里 —— 后台改完,玩家端要等快照过期才变');
  // 2026-08-29 又撞到同款:ProviderGame(整个目录的货源表)不在清单里,
  // 「平台停用一款游戏」玩家端只靠 10s TTL 碰巧生效 —— 停用/启用/退市/同步全写它。
  assert.ok(list.includes('ProviderGame'),
    'ProviderGame 不在结构性失效清单里 —— 停用/退市/同步之后玩家端要等快照过期才变');
});

// ── 自建二级(2026-08-28 用户拍板「支持手动添加二级分类」)────────────────────

test('⑦ 二级有两种,永远分开:厂商算出来、自建手工指派', () => {
  const schema = read('prisma/schema.prisma');
  const sub = schema.slice(schema.indexOf('model GameSubCategory {'), schema.indexOf('model GameSubCategoryMember'));
  assert.ok(sub.length > 200, '解析不出 GameSubCategory —— 守卫在空转');
  assert.match(sub, /parentCategoryId String/, '自建二级没有挂在一级下');
  assert.match(sub, /@@unique\(\[tenantId, parentCategoryId, label\]\)/, '同侧同一级下没有防重名');
  // **成员唯一约束必须带 tenantId**:只按 (subCategoryId, gameCode) 唯一的话,
  // 同一款游戏能同时进两个自建二级,而费率解析只会取到其中一个,取到哪个看运气。
  const mem = schema.slice(schema.indexOf('model GameSubCategoryMember'), schema.indexOf('// 二级分类(= 游戏厂商)'));
  assert.match(mem, /@@unique\(\[tenantId, gameCode\]\)/, '成员唯一约束不是「同侧一款游戏只属于一个自建二级」');
  // 界面上两段分开
  const ui = read('src/app/admin/games/GamesClient.tsx');
  assert.match(ui, /厂商\(自动聚出,不用手工维护\)/, '厂商那一段的说明没了 —— 两段会被读成同一回事');
  assert.match(ui, /还没有自建二级 —— 厂商那一段是自动聚出来的,不用建。/, '自建为空时的说明没了');
});

test('⑧ 自建二级的费率层必须排在厂商之前,且整条链都收得下', () => {
  const plane = read('src/lib/gamePlane.ts');
  // 手工指派是**有人明确做过的决定**,自动推导不是 —— 顺序反了的话,
  // 运营把 3 款放进「热门」配了高返水,却被它们各自的厂商档盖掉,而两处配置单看都对。
  // ⚠️ **勘误(2026-09-08,T13)**:原来钉在 `gameXpBps` 上,那个导出已随 T13 删除;
  // 接口那一环(zod 收 subcats)也随写入口一起退役。改钉**还活着的两个读者**,
  // 它们是物化脚本的取值源(PRD §3.8 对照报告靠它)。
  assert.match(plane, /const sc = keys\?\.subcat \? readRebate\(p\.subcats\?\.\[keys\.subcat\]\) : null;\s*\n\s*if \(sc\) return[^\n]*\n\s*const ve = keys\?\.vendor/,
    'rebateSource 里自建二级不在厂商之前 —— 手工指派会被自动推导盖掉');
  assert.match(plane, /const sc = keys\?\.subcat \? read\(p\.subcats\?\.\[keys\.subcat\]\) : null;\s*\n\s*if \(sc !== null\) return[^\n]*\n\s*const ve = keys\?\.vendor/,
    'effectiveKnob 里自建二级不在厂商之前 —— 同上');
  assert.match(plane, /from: 'subcat'/, '生效值没有 subcat 这一档 —— 物化报告会把它标成别的层');
  assert.match(read('src/lib/gameCategories.ts'), /gameSubCategoryMember\.findMany/, '定价键没解析自建二级');
  assert.ok(!/二级:按自建分类/.test(read('src/app/admin/game-plane/GamePlaneForm.tsx')), '旧页又出现了自建二级的编辑入口 —— 它已经是只读总览');
});

test('⑨ 租户建的自建二级只影响自己;租户改不动平台建的', () => {
  const api = read('src/app/api/admin/game-subcategories/route.ts');
  // 改/删都要先比 tenantId —— 少了这一比,租户拿到平台建的 id 就能改全租户可见的分类。
  assert.equal((api.match(/row\.tenantId !== tenantId/g) ?? []).length, 2,
    '改与删没有各自比一次 tenantId —— 租户能动平台建的');
  assert.match(api, /parent\.tenantId !== null && parent\.tenantId !== tenantId/,
    '没拦「挂到别家租户的一级分类下」');
  // 读侧:平台只看平台的,租户看平台的+自己的
  assert.match(read('src/lib/gameVendors.ts'), /tenantId === null\s*\n?\s*\? \{ tenantId: null \}\s*\n?\s*: \{ OR: \[\{ tenantId: null \}, \{ tenantId \}\] \}/,
    '可见范围不再是「平台只看自己的、租户看平台+自己的」');
});

test('⑩ 玩家端:自建二级与厂商同处一行胶囊,且带前缀防撞', { todo: 'PO 2026-09-24 定先不拦:远端同事 6c2fc856 改动所致,照跑照报、不判红(ADR-54)' }, () => {
  const spec = read('src/lib/gameBrowseSpec.ts');
  assert.match(spec, /export const SUB_PREFIX = 'sub:';/, '自建二级的 hall 词汇没有前缀 —— 会与一级分类 id 撞');
  assert.match(spec, /if \(hall\.startsWith\(SUB_PREFIX\)\)/, '筛选不认自建二级 —— 胶囊点了没反应');
  assert.match(spec, /if \(g\.subCatId\) \{/, '胶囊计数里没有自建二级');
  // 归属在取数层挂上,不许在纯层查库(否则胶囊计数与网格各查各的)
  const browse = read('src/lib/gameBrowse.ts');
  assert.match(browse, /subCatOfGames\(tenantId, games\)/,
    '取数层没挂自建二级归属,或没把 games 传进去(二级要按游戏当前的一级过滤)');
  assert.match(browse, /export type BrowseGame = LobbyGame & \{ subCatId\?: string \| null \}/,
    'subCatId 不在类型里 —— 中途任何一次 map 丢掉它都不会报错');
  assert.ok(!/prisma/.test(spec), '判定层查库了 —— 它必须是纯函数');
});

test('⑪ 每个一级分类都必须能展开 —— 展开面是「新增二级」的唯一入口', () => {
  // 2026-08-28 用户实机指出:原来写的是「有二级才给箭头」,于是原创、加密指数
  // 这类没有厂商也还没有自建二级的分类**永远建不了二级**。
  // 判据的前提(面板只能看)变了,判据本身没跟着改 —— 这是那次缺陷的形状。
  const s = read('src/app/admin/games/GamesClient.tsx');
  assert.match(s, /rowExpandable: \(\) => true,/,
    '展开又变成有条件的了 —— 没有二级的一级分类会失去「新增二级」的入口');
  // 空态必须有话说,否则展开一片空白同样像出了问题。
  assert.match(s, /还没有自建二级 —— 厂商那一段是自动聚出来的,不用建。/, '自建为空时没有说明');
  assert.match(s, /这个分类下还没有三方厂商的游戏。/, '厂商为空时没有说明');
});

test('⑫ 筛选框顺序:品类 → 厂商 → 来源(两处一致)', () => {
  // 2026-08-28 用户拍板。**两处必须一致** —— 平台游戏库与渠道详情的「游戏授权」
  // 是同一件事的两个面,顺序不同的话运营在两页之间来回时每次都要重新找。
  // 这条钉的是**相对位置**,不是有没有那个框(有没有由别的守卫管)。
  //
  // 2026-09-07 起中间那一格是**合并轴**(厂商 + 自建二级一个下拉,方案 C),
  // 位置没变、值变了 —— 所以这里锚的是合并轴那个控件,不再是原来的 `value={provider}`。
  for (const [f, cat, prov, src] of [
    ['src/app/admin/games/GamesClient.tsx', 'value={view.category}', 'value={view.vendorAxis}', 'value={view.source}'],
    ['src/app/platform/tenants/TenantGamesPanel.tsx', 'value={category}', 'value={vendorAxisValue({ provider, sub })}', 'value={source}'],
  ] as const) {
    const s = read(f);
    const [i, j, k] = [s.indexOf(cat), s.indexOf(prov), s.indexOf(src)];
    assert.ok(i >= 0 && j >= 0 && k >= 0, `${f}:三个筛选框没找齐 —— 守卫在空转`);
    assert.ok(i < j, `${f}:品类不在厂商之前`);
    assert.ok(j < k, `${f}:厂商不在来源之前`);
  }

  // **概况条与筛选行必须同序**(用户 2026-08-28 拍板)。两者是同一组维度的两种呈现,
  // 上下不同序会让人每次都要重新对位 —— 而这一点靠肉眼看不出来是「不一致」还是「本来如此」。
  for (const [f, cat] of [
    ['src/app/admin/games/GamesClient.tsx', "label: '按分类'"],
    ['src/app/platform/tenants/TenantGamesPanel.tsx', "label: '按品类'"],
  ] as const) {
    const s2 = read(f);
    const [i, j, k] = [s2.indexOf(cat), s2.indexOf("label: '按厂商'"), s2.indexOf("label: '按来源'")];
    assert.ok(i >= 0 && j >= 0 && k >= 0, `${f}:概况条三行没找齐 —— 守卫在空转`);
    assert.ok(i < j && j < k, `${f}:概况条不是「分类 → 厂商 → 来源」,与下面的筛选行错位了`);
  }
});

test('⑬ 概况条的标签列宽度定死 —— 否则会随筛选左右横跳', () => {
  // 2026-08-28 用户实机指出:antd 的 Descriptions 把富余宽度分给标签列,
  // 于是筛「真人 121」(内容短)时标签列被撑宽、筛「电子 2102」时又被挤窄。
  // 三行标签都是三个字,位置却在不同筛选下变来变去 —— 定死之后富余宽度全给内容列。
  for (const f of ['src/app/admin/games/GamesClient.tsx', 'src/app/platform/tenants/TenantGamesPanel.tsx']) {
    assert.match(read(f), /styles=\{\{ label: \{ width: 92, minWidth: 92 \} \}\}/,
      `${f}:概况条标签列没有定宽 —— 换个筛选它就会横跳`);
  }
});

test('⑭ 浮出条的深色取自外壳本身,不是随便找的黑', () => {
  // 2026-08-29 提到 `components/admin`:平台的「游戏授权」页也要一条,
  // 而这块形态改过三版 —— 各写一份的话下一次改版只会改到其中一处。
  // 2026-08-28 用户要求更醒目。底色用 antd 深色 Sider 的 #001529、左侧竖条用后台主色 ——
  // 两者都是外壳自己的调子,所以它读起来像外壳自带的一部分。
  const s = read('src/components/admin/index.tsx');
  // 2026-08-28 改成常驻之后,底色与竖条都是条件式的(深色态 / 灰态)。
  assert.match(s, /background: active \? '#001529' : '#f2f1f6'/, '浮出条底色不再与左侧菜单同源');
  assert.match(s, /borderLeft: `4px solid \$\{active \? ADMIN_PRIMARY : '#dcdae4'\}`/,
    '左侧竖条没了,或深色态写死了颜色值(应走 ADMIN_PRIMARY)');
  // **深底上必须显式给文字颜色**:antd 的 Text 默认取浅色主题的深灰,
  // 放在深底上几乎看不见,而 typecheck 与单测都不会红 —— 只有看才发现。
  // ⚠️ 勘误(2026-09-24,T4):文案原是硬编码字面量「勾选游戏后可批量操作」/「已选 N 款」,
  // 差错台接这个组件时才发现它从未参数化(实机截图看见「勾选游戏」四个字)。加了
  // `subject`/`noun` 两个可选 prop,默认值原样是「游戏」/「款」——两个既有消费方
  // (GamesClient/TenantGamesPanel)零改动、零行为差异,这里改成断言默认值参数生效。
  assert.match(s, /subject = '游戏', noun = '款'/, 'subject/noun 默认值变了,或者没有参数化');
  assert.match(s, /\{active \? `已选 \$\{count\} \$\{noun\}` : `勾选\$\{subject\}后可批量操作`\}/,
    '找不到那行文案 —— 守卫在空转');
  // 切片上下界都验(同 ⑮ 的教训):找不到锚点、或切出来长得离谱,都必须炸。
  const barFrom = s.indexOf('export function BulkBar(');
  const barTo = s.indexOf("export { AdminTimeProvider", barFrom);
  assert.ok(barFrom > 0 && barTo > barFrom, '切不出 BulkBar —— 锚点没了,守卫在空转');
  const bar = s.slice(barFrom, barTo);
  assert.ok(bar.length < 4000, `BulkBar 切出来 ${bar.length} 字符 —— 把别的代码也圈进来了`);
  // **两页共用同一个组件**:各写一份的话下一次改版只会改到其中一处,
  // 而两页的批量条从此长得不一样(两处代码单看都对)。
  for (const page of ['src/app/admin/games/GamesClient.tsx', 'src/app/platform/tenants/TenantGamesPanel.tsx']) {
    const src = read(page);
    assert.match(src, /import \{[^}]*\bBulkBar\b[^}]*\} from '@\/components\/admin'/,
      `${page} 没有从 components/admin 引 BulkBar —— 要么另写了一份,要么这一页没有批量条`);
    assert.ok(!/function BulkBar\(/.test(src), `${page} 又自己写了一份 BulkBar`);
  }
  // 2026-08-28 改成常驻之后颜色是条件式的:深色态白字、灰态用二级文字色。
  assert.match(bar, /color: active \? '#fff' : '#8b87a0'/, '主文案没按状态显式给色 —— 深底上会看不见');
  assert.match(bar, /color: 'rgba\(255,255,255,\.65\)'/, '副文案没显式给颜色');
  assert.match(bar, /color: active \? 'rgba\(255,255,255,\.75\)' : undefined/, '「清空选择」没按状态给颜色');
});

test('⑮ 两张游戏列表都要有「二级分类」列:只列名字,不加来源标识', () => {
  // 2026-08-28 用户要求这一列;2026-08-29 用户拍板**只列二级分类名**。
  const ui = read('src/app/admin/games/GamesClient.tsx');
  const panel = read('src/app/platform/tenants/TenantGamesPanel.tsx');
  assert.equal((ui.match(/title: '二级分类',/g) ?? []).length, 2,
    '「二级分类」列不再是两张表各一列(平台游戏库 + 租户游戏上架)');
  // 2026-08-29 用户要求平台的「游戏授权」页也展示这一列 —— 第三处。
  assert.match(panel, /title: '二级分类', key: 'subcat'/, '游戏授权页丢了「二级分类」列');
  // 两处必须走**同一个单元格组件** —— 各写一份的形态是「平台显示了『平台』标记、
  // 租户那边没有」,而两处代码单看都对。
  assert.equal((ui.match(/<SubCatCell subId=\{view\.subCatByGame\[r\.code\]\} subCats=\{subCats\} kind=\{r\.kind\} provider=\{r\.provider\} \/>/g) ?? []).length, 2,
    '两张表没有共用同一个二级单元格组件,或没把厂商回落所需的字段传进去');
  assert.match(panel, /<SubCatCell subId=\{subCatByGame\[r\.code\]\} subCats=\{subCats\} kind=\{r\.kind\} provider=\{r\.provider\} \/>/,
    '游戏授权页没把厂商回落所需的字段传给二级单元格');

  // ── 授权页的二级**按租户视角算**(2026-08-29)──────────────────────────────
  // 与同一行的「品类」「已上架」同口径(那两列走的都是 listTenantGames 的租户生效值)。
  // 混用两侧口径的形态是:同一行「品类=真人」而二级显示一个挂在电子下面的名字。
  const api = read('src/app/api/admin/tenants/[id]/games/route.ts');
  // 2026-08-29 加「按二级筛选」后改成先取成变量、筛选与回显共用同一份 ——
  // 各取一次的话「筛出来的」和「列里显示的」会从二级这一维开始分叉。
  assert.match(api, /const subOf = await subCatOfGames\(params\.id, games\);/,
    '授权接口的二级归属不是按该租户算的 —— 会与同一行的「品类」列口径打架');
  assert.match(api, /subCatByGame: subOf,/, '授权接口的二级回显没复用筛选用的那一份');
  // 二级清单也要按租户视角回:平台操作员调 `/api/admin/game-subcategories` 只拿得到
  // 平台建的那些,拿它去查租户自建二级的 id 会全部落空,列里显示「已删除的二级」。
  assert.match(api, /loadSubCategories\(params\.id\)/,
    '授权接口没回该租户视角的二级清单 —— 租户自建的二级在列里会显示成「已删除的二级」');
  // 未指派给「—」、指到已删除的二级要分得出来 —— 空白读不出是「没有」还是「没加载」,
  // 而「已删除的二级」是要人去处理的,吞成「—」就没人知道。
  // **剥注释再扫**:SubCatCell 自己的注释里就写着「已删除的二级」(解释为什么不吞成「—」),
  // 连注释一起扫的话,把 JSX 那份删掉后注释那份仍让断言通过 —— 证伪当场空转(本会话第四次同类)。
  // ⚠️ **切片的上下界都要验**(2026-08-29 教训):终点原本锚在「底部批量操作栏」的
  // 注释上,而 BulkBar 被提到 `components/admin` 之后那个锚点没了 ——
  // `indexOf` 返回 -1,`slice(a, -1)` 于是切走了**几乎整个文件**,
  // 长度下界(> 200)完全挡不住,结果扫到别处的「手工」两个字而误报。
  // 找不到锚点必须炸,切出来过长同样必须炸。
  // 2026-08-29 提到 `components/admin`(第三处要用它)。**三处必须共用同一个** ——
  // 自建优先 / 已提升的不回落 / 已删除的不吞成「—」/ 不加标识,每一条都是撞出来的,
  // 各写一份的话下一次只会改到其中一处。
  const shared = read('src/components/admin/index.tsx');
  for (const [page, src] of [
    ['游戏库与游戏上架', ui], ['游戏授权', panel],
  ] as [string, string][]) {
    assert.match(src, /import \{[^}]*\bSubCatCell\b[^}]*\} from '@\/components\/admin'/,
      `${page} 没有从 components/admin 引 SubCatCell —— 要么另写了一份,要么这一页没有这一列`);
    assert.ok(!/function SubCatCell\(/.test(src), `${page} 又自己写了一份 SubCatCell`);
  }
  const cellFrom = shared.indexOf('export function SubCatCell(');
  const cellTo = shared.indexOf('export { AdminTimeProvider', cellFrom);
  assert.ok(cellFrom > 0 && cellTo > cellFrom, '切不出 SubCatCell —— 锚点没了,守卫在空转');
  const cellRaw = shared.slice(cellFrom, cellTo);
  assert.ok(cellRaw.length > 200 && cellRaw.length < 4000,
    `SubCatCell 切出来 ${cellRaw.length} 字符 —— 太短是空转,太长是把别的代码也圈进来了`);
  const cell = cellRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  assert.match(cell, /已删除的二级/, '指到已删除的二级时被吞成了「没指派」');
  // ── 显示的是**实际二级归属**:自建优先、没有则回落厂商(2026-08-28 用户拍板)──
  // 第一版只画自建,于是这一列对 2341 款 EliteHubz 游戏永远是「—」,
  // 而厂商就在左边两列外 —— 读起来是「没有值」而不是「这列不管厂商」。
  assert.match(cell, /providerLabel\(provider\)/, '没有回落到厂商 —— 未指派的游戏这一列会永远空着');
  // 优先级必须与资金那五层一致(自建 > 厂商):不一致的话同一款游戏会「显示 A、按 B 计费」。
  assert.ok(cell.indexOf('hit.label') < cell.indexOf('providerLabel(provider)'),
    '厂商回落排在了自建之前 —— 与费率解析的优先级相反');
  // ── **不许再往这一格里加标识**(2026-08-29 用户实机拍板)────────────────────
  // 曾经写过「手工 / 自动 / 平台」三个小标签挤在名字旁边,一眼扫过去像三个并列的值。
  // 这一列回答的是「它归在哪个二级下」,不是「这个值是谁定的、改不改得动」。
  for (const bad of ['手工', '自动', '平台']) {
    assert.ok(!cell.includes(bad), `二级分类列里又出现「${bad}」标识 —— 这一列只列名字`);
  }
  // 已提升为一级的供应商不回落 —— 它的一级与厂商是同一个词,显示出来像重复渲染。
  assert.match(cell, /PROMOTED_VENDORS\.has\(provider\)/, '已提升为一级的供应商又回落成二级了');

  // 归属 map 由接口整张回,**不按页切** —— 按页切的话跨页勾选的回显会缺一半。
  // 2026-08-29 起三个接口都改成「先取成变量、筛选与回显共用同一份」——
  // 各取一次的话「筛出来的」和「列里显示的」会从二级这一维开始分叉。
  for (const f of ['src/app/api/admin/games/catalog/route.ts', 'src/app/api/admin/games/route.ts']) {
    const src = read(f);
    assert.match(src, /const subOf = await subCatOfGames\(/, `${f} 没取二级归属 map`);
    assert.match(src, /subCatByGame: subOf,/, `${f} 的二级回显没复用筛选用的那一份`);
    assert.equal((src.match(/subCatOfGames\(/g) ?? []).length, 1,
      `${f} 取了不止一次二级归属 —— 筛选与回显会分叉`);
  }
});

test('⑯ 自建二级只在它挂着的那个一级下算数 —— 改一级要连带清掉失配的归属', () => {
  // 2026-08-29 用户实机撞到:骰子原是「彩票 · 测试彩票」,被移到「原创」之后
  // 二级列仍显示「测试彩票」—— 而测试彩票挂在彩票下面,原创下面根本没有它。
  //
  // ⚠️ **显示只是浅的那一半**:`gamePlaneKeys` 里自建二级的优先级高于厂商,
  //    于是这款游戏人在原创厅、返水按测试彩票那档算 —— 错价且零报错。
  //
  // 这条钉四个入口 + 两个读侧。少一个都能重新造出跨父的孤儿行。
  // ⚠️ **先剥注释再扫**:这条守卫的每个判据在源码里都被我写进了说明性注释,
  // 不剥的话扫到的是我自己的注释,代码删光了它照样绿(本仓库栽过四次)。
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const lib = strip(read('src/lib/gameVendors.ts'));
  assert.match(lib, /export async function dropOrphanSubCatMembers\(/, '没有清理失配成员的函数');
  // 只删本侧:租户改自己的一级分类,删不到平台那条成员行。
  assert.match(lib, /where: \{ tenantId, gameCode: \{ in: codes \} \}/, '清理没有按侧限定 —— 会删掉别人的归属');

  // ── 读侧:显示与计费用**同一条**判据 ──────────────────────────────────────
  assert.match(lib, /subCategory: \{ select: \{ parentCategoryId: true \} \}/, '读侧没取父分类,滤不了');
  assert.match(lib, /catOf\.get\(r\.gameCode\) === r\.subCategory\.parentCategoryId/, '读侧没按父分类过滤');
  const cats = strip(read('src/lib/gameCategories.ts'));
  assert.match(cats, /member\.subCategory\.parentCategoryId === cat\.id \? member\.subCategoryId : undefined/,
    '计费侧没滤失配的二级 —— 游戏会按另一个厅的费率结算');

  // ── 写侧:四个能改「游戏的一级分类」的入口都要清 ───────────────────────────
  const single = strip(read('src/app/api/admin/games/[code]/category/route.ts'));
  assert.equal((single.match(/dropOrphanSubCatMembers\(/g) ?? []).length, 3,
    '单款那条路少清了一支(平台 PUT / 租户 PUT / 清除 DELETE 三支都要)');
  const bulk = strip(read('src/app/api/admin/games/category/bulk/route.ts'));
  // 2026-08-29 这条路由对租户侧开放后,清理要**按侧**传(平台 null / 租户自己的 id)——
  // 写死 null 的话租户改完一级,自己那条失配的成员行留着;而删不到平台那条是对的
  //(跨侧失配由 subCatOfGames 的读侧过滤兜住)。
  assert.match(bulk, /dropOrphanSubCatMembers\(tenantId, new Map\(codes\.map/,
    '批量归类没清失配二级,或没按侧清(写死了 null)');
  // 幂等分支之外做:本就在该分类里的游戏也可能挂着别处的二级。
  // 幂等分支的**块内**不许有清理:数括号取出块体,不用 `[\s\S]*` ——
  // 那个是贪婪的,能一路吃过闭括号,于是断言永远成立(写完这条第一版就是这么假绿的)。
  const at = bulk.indexOf('if (toUpdate.length > 0 || toCreate.length > 0) {');
  assert.ok(at > 0, '幂等分支的锚点没找到 —— 这条守卫已经扫不到东西了');
  let depth = 0, end = at;
  for (let i = bulk.indexOf('{', at); i < bulk.length; i++) {
    if (bulk[i] === '{') depth++;
    else if (bulk[i] === '}' && --depth === 0) { end = i; break; }
  }
  assert.ok(end > at, '数不出幂等分支的块尾');
  assert.ok(!bulk.slice(at, end).includes('dropOrphanSubCatMembers'),
    '清理被塞进了「有改动才做」的分支 —— changed=0 时那条错的成员行就留下了');

  // ── 反向入口:二级只能收它自己那个一级下的游戏 ─────────────────────────────
  const members = strip(read('src/app/api/admin/game-subcategories/members/route.ts'));
  assert.match(members, /const wrongParent = subCategoryId/, '指派二级时没校验一级 —— 界面级联之外的路能重新造出孤儿');
  // 钉**两条写语句本身**,不钉「文件里出现过 targets」——
  // 第一版写成后者,结果被上面那次 `prior` 查询顺手匹配掉,改坏了照样绿。
  // 写成 codes 的后果:被跳过的那些游戏原有的、正确的二级归属被顺手删掉。
  assert.match(members, /deleteMany\(\{ where: \{ tenantId, gameCode: \{ in: targets \} \} \}\)/,
    '删的是全部 codes 而不是 targets —— 被跳过的游戏会连原有的正确归属一起丢');
  assert.match(members, /data: targets\.map\(\(gameCode\)/, '写的是全部 codes 而不是过滤后的 targets');
  assert.match(members, /wrongParent: wrongParent\.length/, '跳过了几款没回给运营');

  // ── 界面文案:旧文案承诺的正是这次修掉的行为 ───────────────────────────────
  const ui = strip(read('src/app/admin/games/GamesClient.tsx'));
  assert.ok(!/游戏已有的二级分类归属保持不变/.test(ui), '文案还在承诺「二级保持不变」—— 与实际行为相反');
  assert.match(ui, /原来的二级若不属于新分类,会一并移出。/, '没告诉运营二级会被一并移出');
  assert.match(ui, /款原来的二级不属于新分类,已一并移出/, '回执没说删了几条二级归属');
});

test('⑰ 2026-08-29 审查修复面:单款归类回显二级移出 · 隐藏厂商行用显示名 · 失败不清输入 · 改名重名预检', () => {
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  const ui = strip(read('src/app/admin/games/GamesClient.tsx'));
  // D:行内下拉改一级也要说「二级被一并移出」—— 批量那条路会说、单款不说,
  //    运营只会看到二级列莫名其妙空了。
  // ⚠️ 2026-09-09(T06)回执从一句固定文案改成了拼接(那条路又多了一样要说的:
  // 场馆行的一级对齐)。所以这里钉的是**读了那个字段 + 说得出那句话**,
  // 不再钉整句字面量 —— 钉字面量的话,每加一样要回执的东西都得改守卫,而漏改时
  // 它红在一段完全正确的代码上(纪律:红在正确的代码上比不扫更糟,会被人关掉)。
  assert.match(ui, /subCatCleared\?: number;/, '单款改分类不再读 subCatCleared —— 二级被顺手移出时没人知道');
  assert.match(ui, /d\.subCatCleared \?/, '单款改分类读了 subCatCleared 却没用它决定说什么');
  assert.match(ui, /原来的二级不属于新分类,已一并移出/, '单款改分类的回显文案没了');
  // E:隐藏厂商行的重建要走 providerLabel,不落回原始 key(REDT ≠ Red Tiger)。
  assert.match(ui, /ovOf\(k\)\?\.label \?\? providerLabel\(k\)/,
    '已隐藏厂商行又落回原始 key —— 没改过名的隐藏行会显示「REDT」');
  // H:新增失败(如重名)不清输入 —— 清了运营得重打一遍。锚在「成功才清」的形态上。
  assert.match(ui, /if \(await call\('POST', \{ parentCategoryId: parentId, label: l \}\)\) setAdding\(''\);/,
    '新增二级又变成「不论成败都清输入」');
  assert.match(ui, /if \(ok\) setNewLabel\(''\);/, '新增一级分类又变成「不论成败都清输入」');
  // I:PATCH 改名撞同名要说人话,不能靠唯一约束炸成「服务器错误」。
  const sub = strip(read('src/app/api/admin/game-subcategories/route.ts'));
  const patch = sub.slice(sub.indexOf('export async function PATCH'), sub.indexOf('export async function DELETE'));
  assert.match(patch, /同一分类下已有同名的二级/, 'PATCH 丢了重名预检 —— 改重名会炸成 500');
  assert.match(patch, /NOT: \{ id \}/, '重名预检没排除自己 —— 只改排序不改名的 PATCH 会误报重名');
});


// ── ⑩⑪ 返水展示面(2026-09-05,盘点 #3 + #10)─────────────────────────────────
//
// #3 的根因不是某一行写错,是**覆盖矩阵人手填**:2026-08-28 同一批加了厂商与自建二级两层,
// 守卫按层各写一条,厂商那条一路写到玩家展示面,自建二级那条只写到解析与 zod ——
// `subcatsWithRebate` 因此零消费方:运营配了费率、计提照用,玩家的比例表里没有这一行。
// **填漏一格不会红**,所以这里改成从 `REBATE_LAYERS` 逐层枚举,报错说得出是哪一层。

// ⚠️ **勘误(2026-09-07,战役 T07)**:这里原来有两条守卫(⑩ / ⑩b),钉的是
// 「每一个定价层配了返水,都必须走到**玩家的返水比例表**」。返水改按场馆定价之后
// 那句话不再成立 —— 玩家比例表的行来自 `RebateVenue` 表,`rebateRowKeys` /
// `REBATE_LAYERS` / `planeKeysOfRow` 在 `src/` 里已**零消费方**。
// 把一句已经变成假的话继续钉着,等于给它上了锁(change-discipline 点名的形态)。
//
// 它守的那个缺陷类(运营配了费率、计提照用,而玩家表里没有这一行)没有消失,
// 只是换了载体 —— 继任守卫在 `test/rebatePlayerView.test.ts` ①,那边是**喂数据真跑**:
// 「启用的场馆行逐一出现在玩家比例表里,多一行少一行都看得出来」。
//
// 这里留下的是**反向**那一条:旧的按层枚举不许被接回去。它比「删干净」更值钱 ——
// gamePlane 要到 C 阶段才整份退役,在那之前这几个导出还在文件里躺着,
// 而躺着的东西最容易被下一个人当成「现成的」接回来。
test('⑩ 旧的按层枚举**已删且不许回来** —— 玩家返水比例表的行只能来自场馆表', () => {
  // ⚠️ **勘误(2026-09-08,战役 T13)**:这条原来是「零消费方」,前置断言写的是
  // 「这几个导出**确实还在** gamePlane 里(C 阶段才删)」。C 阶段就是现在:
  // `REBATE_LAYERS` / `rebateRowKeys` / `planeKeysOfRow` / `RebateRowKey` /
  // `gamesWithOwnRebate` / `gameOwnRebate` 已随 T13 删除,方向因此从「没人用」变成「没有了」。
  //
  // ⚠️ **写这条时当场撞到一次假绿,值得留痕**:旧的前置断言是
  // `assert.ok(plane.includes(fn))` —— 裸字符串。符号删掉之后它**仍然是绿的**,
  // 因为 `gamePlane.ts` 的文件头注释里写着「这几个导出已在 T13 删除」,
  // 那句**说明**把前置断言喂饱了(纪律 ②ʸ:扫描器分不出「主张」和「对主张的引用」)。
  // 所以下面**一律先去注释再判**,并且前置断言改成钉一个**真实存在的导出**。
  const strip = (src: string) => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  const GONE = ['rebateRowKeys', 'REBATE_LAYERS', 'planeKeysOfRow', 'RebateRowKey',
    'gamesWithOwnRebate', 'gameOwnRebate'] as const;

  // 前置:确认扫的是对的文件、而且 strip 之后还有代码可扫。
  // 钉一个**真的还在**的导出 —— 它不是注释里的名字,注释喂不饱它。
  const plane = strip(read('src/lib/gamePlane.ts'));
  assert.match(plane, /export function rebateKeysOf\(/,
    '前置断言失败:gamePlane 里连 rebateKeysOf 都没有了 —— 扫错文件,或物化脚本的取值源被一起删了');

  // ① 已删:六个导出一个都不许在 gamePlane 里重新定义(**逐个各一条** —— 合成一条的话
  //    加回其中一个照样绿,纪律 ②⁷)。
  for (const fn of GONE) {
    assert.ok(!new RegExp(`export (function|const|type|interface) ${fn}\\b`).test(plane),
      `${fn} 又回到 gamePlane 里了 —— 返水的行只能来自场馆表(PRD §3.6),不许再按层枚举`);
  }

  // ②「不许被接回去:`src/` 里没有任何文件引用它们」已并进 test/singleSiteRegistry.test.ts G2-10
  // (2026-09-11 T09;六个名字、去注释方式与 T08 · S-09 的两个已知实例原样搬过去)。
});

test('⑪ 同一页不许两个叫法:比例表与明细共用同一个取名函数', () => {
  const book: RebateNameBook = {
    categories: { egame: '🎰 电子' },
    vendors: { REDT: '红虎' },
    subcats: { clx0000001: '热门精选' },
    games: { 'pp:sweet': '甜蜜蜜' },
  };
  assert.equal(rebateGroupLabel(book, 'REDT'), '红虎', '厂商行拿不到厂商名 —— 明细会写成「REDT」');
  assert.equal(rebateGroupLabel(book, 'clx0000001'), '热门精选',
    '自建二级拿不到名字 —— 玩家会在明细里看到数据库 id(盘点 #10)');
  // 比例表的 key 带 `game:` 前缀、明细是裸游戏码 —— **两边必须显示同一个字符串**。
  assert.equal(rebateGroupLabel(book, `${GAME_ROW_PREFIX}pp:sweet`), rebateGroupLabel(book, 'pp:sweet'),
    '逐游戏那一行在比例表与明细里显示的名字不一样');
  assert.equal(rebateGroupLabel(book, 'default'), '其他');

  // 兜底链是给「分类/二级被删了」用的,必须还走得通(先快照,再裸键)。
  assert.equal(rebateGroupLabel(book, 'gone_key', '删除前的名字'), '删除前的名字');
  assert.equal(rebateGroupLabel(book, 'gone_key'), 'gone_key');

  // ⚠️ `inhouse` **同时是**一级分类「⚡ 原创」的 key 和 `providers.ts` 里登记的伪厂商
  // (后台按「一级来源」筛选用)。2026-09-05 实机撞到:第一版照抄定价优先级把厂商排在
  // 分类之前,原创那一行在玩家返水表里显示成「自研」。分类是封闭的一小撮 key,先认分类。
  assert.ok(knownProviderLabel('inhouse'), '前置:inhouse 不再是登记过的伪厂商,这条碰撞用例失去目标');
  assert.equal(
    rebateGroupLabel({ ...book, categories: { ...book.categories, inhouse: '⚡ 原创' }, vendors: { ...book.vendors, inhouse: '自研' } }, 'inhouse'),
    '⚡ 原创',
    '一级分类的 key 被厂商表顶掉了 —— 原创那一行会显示成「自研」');

  // 名册里塞自映射(key→key)会把上面那条兜底链**永远堵死**,所以「不认识」必须说得出口。
  assert.equal(knownProviderLabel('clx0000001'), null,
    '不是厂商的 key 也被当成厂商认了 —— 兜底链会被 key→key 堵死,分类删掉后玩家看到的还是裸键');
  assert.equal(knownProviderLabel('REDT'), providerLabel('REDT'));
});

test('⑪b 接线:两个落点各钉一条(合并成一条的话,删掉其中一处照样绿)', () => {
  const view = read('src/lib/vipView.ts');
  // 2026-09-12:明细的取名从 `api/vip/rewards/route.ts` 搬进 `lib/rebateDetailFeed`
  // (手机端 `/rebate/detail` 那个游标接口也要它)。要守的事实没变:取名走纯层那一份。
  const detail = read('src/lib/rebateDetailFeed.ts');

  // 比例表的**名字**:2026-09-07(T07)起不再走名册 —— 场馆行自己带 `name`,
  // 那是运营在场馆页上填的那一个字符串,后台与玩家页显示的是同一个对象的同一个字段。
  // 所以这一半钉的是「名字直接来自场馆行」,而不是「走了取名函数」。
  assert.match(view, /venueName: venue\.name|listVenues\(tenant\.id\)/,
    '返水比例表的名字不再来自场馆行 —— 后台改了场馆名,玩家页会显示另一个叫法');
  // 明细仍然走名册:它读的是历史事件里的裸桶键(可能是已删分类、旧厂商 key、场馆 key),
  // 那条兜底链(名册 → 快照 → 裸键)必须还在。
  // 2026-09-11(PRD `venue-name-vendor-only`):明细改走纯层 `rebateDetailNames` —— 先取场馆**当前**名字,
  // 场馆删了 / 老分组键才落到这条兜底链;链本身仍是 `rebateGroupLabel` 那一个(两半各钉一条)。
  assert.match(detail, /rebateDetailNames\(/, '返水明细没走共用取名函数');
  assert.match(read('src/lib/rebateLabelSpec.ts'), /rebateGroupLabel\(ctx\.book, r\.groupKey, r\.snapshot\)/,
    '明细的兜底链不再是 rebateGroupLabel 那一个 —— 已删分类 / 旧厂商键会各显示各的叫法');

  // 两处都不许再各自拼名字(这正是「Red Tiger」vs「REDT」的来源)。
  for (const [f, src] of [['vipView.ts', view], ['rewards/route.ts', detail]] as const) {
    assert.ok(!/providerLabel\(|categoryLabel\(/.test(src),
      `${f} 又自己取了一次名 —— 同一个分组在同一页上会出现两个叫法`);
  }
  // 按层各写一遍的取数函数不许回来。
  assert.ok(!/WithRebate\(/.test(read('src/lib/gamePlane.ts')),
    '按层各写一遍的「配了费率的 key」函数回来了 —— 下一层照样会漏写消费方');
});

// ── 来源这一档叫什么(2026-09-08 用户拍板:「自研」改叫「平台」)────────────────
//
// 「来源」是游戏库那个一级维度(从哪条路进来的:聚合商 / 直连 / 我方自己的)。它的取值名
// **在 6 个地方各写了一遍**:`providers.ts` 的注册表、游戏库的来源标签、生效值总览的
// 那行小灰字、场馆页选游戏的下拉、注单详情抽屉的「来源」行、跨租户 RTP 报表的分档。
// 改名时漏掉任何一处,同一个东西在两页上叫两个名字 —— 而每一处单看都对,
// typecheck 不看字符串、单测不渲染,只有把两页并排看才发现(本仓库的老形态)。
//
// 判据只认**整个字符串就是那两个字**的形态。说明性句子里的「自研游戏含可证明公平 nonce」
// 「自研 + 三方合计」讲的是这些游戏是谁做的,不是来源维度的取值,一律不管 ——
// 把它们一起扫进来会让这条守卫红在一堆正确的文案上,而红在正确代码上的守卫会被人关掉。
test('⑧ 来源这一档叫「平台」—— 新名字真的在注册表里', () => {
  // 「不许再叫『自研』」已并进 test/singleSiteRegistry.test.ts G2-25(2026-09-11 T09;写法、去注释方式、
  // 豁免与 T08 · S-10 的两个已知实例原样搬过去)。豁免仍只有 `src/lib/venues.ts`:伪厂商的**曾用名**登记,
  // 只喂给存量改名的判据(`autoVenueNameHistory`),认不出旧名字的话那些行永远停在旧名字,而且零报错。
  // 反向:新名字得真的在注册表里,不能两个名字都没了。
  assert.equal(knownProviderLabel('inhouse'), '平台', '来源注册表里 inhouse 这一档不叫「平台」');
});
