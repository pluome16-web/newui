import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  gameStateOf, matchesState, stateCounts, disableReasonLabel, DISABLE_REASONS,
  SUSPECTED_DELIST_DAYS, visibleToPlayer, playableByPlayer, maskLabelOf, type GameStateRow,
} from '../src/lib/gameStateSpec';
import { providerKeys, landingOf, noneReason } from './providerLandings';

// ── 游戏状态(2026-08-28,P1 展示 + P2 操作)──────────────────────────────────
//
// 状态由**两条轴**合成:`upstreamEnabled`(对方的现实,同步任务写)与
// `enabled`(我方的决定,运营写)。这两条的失败形态都是静默的:
//  · 合并成一个字段 → 对方下架再上架会覆盖运营自己关掉的开关,零报错;
//  · 后台读侧忘了 includeHidden → 停用的游戏从后台列表消失,再也点不回来;
//  · 停用顺手清了 published → 重新启用后租户的上架配置没了,而没人会发现是这次停用干的。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/**
 * 剥掉注释再扫。**下面几条钉的是「代码有没有碰某个东西」,而注释里正写着它的名字**
 * (「绝不碰 published」)—— 不剥的话守卫会把「说明不碰它」当成「碰了它」而红。
 * 这是本仓库反复撞到的一类:扫描器分不出主张与引用。
 */
const code = (p: string) => read(p)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

test('① 两条轴合成状态:平台停用优先于上游维护', () => {
  assert.equal(gameStateOf({}).key, 'ok', '两条轴都没给(自研)应视为正常');
  assert.equal(gameStateOf({ enabled: true, upstreamEnabled: true }).key, 'ok');
  assert.equal(gameStateOf({ enabled: true, upstreamEnabled: false }).key, 'maintenance');
  assert.equal(gameStateOf({ enabled: false, upstreamEnabled: true }).key, 'disabled');
  // **两者同时成立时显示「平台停用」**:它是我方的决定、要我方动手才能撤销。
  // 显示成「维护中」会让运营等对方恢复,而对方恢复了它照样不可见,且没有任何地方会报错。
  const both = gameStateOf({ enabled: false, upstreamEnabled: false, disabledReason: 'compliance' });
  assert.equal(both.key, 'disabled', '两轴都关时没有优先显示「平台停用」');
  assert.match(both.tip, /对方清单里也没有它/, '上游那一半的信息被丢掉了');
  assert.match(both.tip, /合规风控/, '停用原因没进说明');
  // 每一档都要有「这是什么、该怎么办」—— 只报状态等于没说。
  for (const g of [{}, { upstreamEnabled: false }, { enabled: false }]) {
    assert.ok(gameStateOf(g).tip.length > 20, '状态缺少一句说明');
  }
});

test('② 停用原因四档;未登记的键原样回落,不吞成空白', () => {
  assert.deepEqual(DISABLE_REASONS.map((r) => r.key), ['maintenance', 'compliance', 'commercial', 'other']);
  assert.equal(disableReasonLabel('compliance'), '合规风控');
  assert.equal(disableReasonLabel(null), '未填原因');
  // 历史数据里可能有已下线的档位 —— 吞成空白的话页面上那一行看起来像没填。
  assert.equal(disableReasonLabel('legacy_x'), 'legacy_x');
});

test('③ 筛选与计数:abnormal = 非正常态;计数不含状态条件本身', () => {
  const rows = [
    { enabled: true, upstreamEnabled: true },
    { enabled: true, upstreamEnabled: false },
    { enabled: false, upstreamEnabled: true },
  ];
  assert.deepEqual(stateCounts(rows), { ok: 1, maintenance: 1, suspected: 0, delisted: 0, disabled: 1 });
  assert.equal(rows.filter((r) => matchesState(r, 'abnormal')).length, 2, 'abnormal 应含维护中与平台停用');
  assert.equal(rows.filter((r) => matchesState(r, 'all')).length, 3);
  assert.equal(rows.filter((r) => matchesState(r, undefined)).length, 3, '不传筛选不该筛掉任何行');
  // 聚合口径:不含状态条件本身(选了「平台停用」之后其它档的数还要看得见)。
  const spec = read('src/lib/adminGameListSpec.ts');
  assert.match(spec, /matchesAdminQuery\(g, \{ \.\.\.f, state: 'all' \}, subOf\)/,
    'gameStateCounts 把状态条件算进去了(或没把 subOf 透下去 —— 那样选了二级之后状态计数不跟着收窄)');
});

test('④ 后台读侧必须看得见被隐藏的游戏 —— 否则停用之后再也点不回来', () => {
  // 这是加状态位时第一个撞到的坑:后台游戏库和玩家大厅共用同一个取数,
  // 而它只查 enabled && upstreamEnabled。停用一款,它从**后台列表**里也消失了。
  const cat = read('src/app/api/admin/games/catalog/route.ts');
  assert.match(cat, /catalogMeta\(undefined, \{ includeHidden: true \}\)/,
    '后台游戏库没带 includeHidden —— 停用的游戏会从这一页消失');
  const en = read('src/app/api/admin/games/enabled/route.ts');
  assert.match(en, /catalogMeta\(undefined, \{ includeHidden: true \}\)/,
    '启用接口没带 includeHidden —— 停用过的游戏永远启用不回来');
  // 反向:玩家/租户读侧**不许**传它。传了的话大厅会挂着点进去才失败的入口。
  // 锚在**函数声明**上,不是「第一次提到这个名字」—— `catalogMeta` 的文档注释里
  // 就写着 publishedGameMeta,按首次出现切会把 catalogMeta 自己的签名也圈进来(实撞)。
  const games = code('src/lib/games.ts');
  const at = games.indexOf('export async function publishedGameMeta');
  assert.ok(at > 0, '切不出 publishedGameMeta 的函数体 —— 守卫在空转');
  assert.ok(!/includeHidden/.test(games.slice(at)),
    '玩家读侧传了 includeHidden —— 已停用/已下架的游戏会回到大厅');
});

test('⑤ 停用绝不碰租户的上架状态,也不碰对方的现实', () => {
  const en = code('src/app/api/admin/games/enabled/route.ts');
  // 只写 enabled 三件套。写 published 的话,重新启用后租户的上架配置没了,
  // 而没人会把这件事联想到「上个月那次停用」。
  assert.ok(!/published/.test(en), '停用接口碰了 published —— 那是租户的决定');
  assert.ok(!/upstreamEnabled/.test(en), '停用接口碰了 upstreamEnabled —— 那是同步任务的地盘');
  // 启用时必须把停用留痕清干净,否则下次看到 disabledReason 会以为它还停着。
  assert.match(en, /enabled: true, disabledReason: null, disabledAt: null, disabledBy: null/,
    '启用时没清掉停用留痕');
  // 停用必填原因(schema 层拦,不是靠界面自觉)。
  assert.match(en, /refine\(\(v\) => v\.enabled \|\| !!v\.reason/, '停用没在接口层要求填原因');
  // 平台专属:租户改不了这条轴。
  assert.match(en, /if \(!isPlatform\) return jsonError/, '租户也能停用游戏了');
});

test('⑥ 状态只有一个口径 —— 列表不许自己再判一次两条轴', () => {
  const ui = read('src/app/admin/games/GamesClient.tsx');
  assert.match(ui, /const st = gameStateOf\(r\);/, '状态列没走纯层口径');
  // 界面上自己写 `r.enabled === false ? …` 的话,列表与筛选/计数会各算各的,
  // 表现是「筛出 3 款异常,列表里只有 2 款标红」,而两处代码单看都对。
  const stateCol = ui.slice(ui.indexOf("title: '状态'"), ui.indexOf("title: '代码'"));
  assert.ok(stateCol.length > 100, '切不出状态列 —— 守卫在空转');
  assert.ok(!/upstreamEnabled/.test(stateCol), '状态列自己判了 upstreamEnabled —— 口径分叉了');
});

test('⑦ 停用是平台级动作,确认文案必须说清影响面与不影响面', () => {
  const ui = read('src/app/admin/games/GamesClient.tsx');
  // 2026-08-29 起玩家端形态按原因分流,弹窗必须把两种结果都说清 ——
  // 只说「看不到」的话,选了「上游维护」的运营会去玩家端找一张不存在的空位。
  assert.match(ui, /停用后这款游戏对<b>全部租户<\/b>的玩家生效/, '没说清这是全租户生效的');
  assert.match(ui, /玩家端显示<b>「维护中」遮罩卡<\/b>/, '没说清「上游维护」那档是遮罩不是消失');
  assert.match(ui, /选其他原因则<b>整卡消失<\/b>/, '没说清其他原因是整卡消失');
  // 分流结果标在选项上 —— 运营选的时候就要看到。
  assert.match(ui, /玩家端显示维护遮罩/, '原因下拉没标「维护遮罩」');
  assert.match(ui, /玩家端整卡消失/, '原因下拉没标「整卡消失」');
  assert.match(ui, /租户的上架状态<b>不受影响<\/b>/, '没说清上架状态不受影响 —— 运营会以为要重配');
  // 原因必填在**界面上也要拦住**:antd 的 confirm 是命令式的,闭包读不到最新 state,
  // 不用 ref 兜的话必填校验恒不通过(或恒通过),两种都糟。
  assert.match(ui, /const why = reasonRef\.current;/, '确认框没用 ref 读原因 —— 必填校验会失效');
});

// ── P3:维护中 / 疑似退市 / 已退市(2026-08-28)──────────────────────────────

test('⑧ 五态:靠「消失了多久」把维护中与疑似退市分开', () => {
  const day = 86_400_000;
  const now = new Date('2026-08-28T00:00:00Z');
  const at = (d: number) => new Date(now.getTime() - d * day).toISOString();
  const down = (missingSince: string) => ({ enabled: true, upstreamEnabled: false, missingSince });

  assert.equal(gameStateOf(down(at(0)), now).key, 'maintenance', '刚消失应是维护中');
  assert.equal(gameStateOf(down(at(6)), now).key, 'maintenance', '第 6 天仍是维护中');
  // 阈值 7 天(2026-08-28 用户拍板)。**边界当天就升级** —— 差一天的口径分歧
  // 在这种「等着看它回不回来」的判定里会让人反复怀疑是不是坏了。
  assert.equal(gameStateOf(down(at(7)), now).key, 'suspected', '满 7 天应升级为疑似退市');
  assert.equal(gameStateOf(down(at(30)), now).key, 'suspected');
  assert.equal(SUSPECTED_DELIST_DAYS, 7);
  // 历史行没有 missingSince(P3 之前就在下架状态的)→ 按维护中,不凭空判疑似。
  assert.equal(gameStateOf({ enabled: true, upstreamEnabled: false }, now).key, 'maintenance',
    '没有时间锚时不许猜成疑似退市');

  // 已退市与平台停用都压过上游那两档;平台停用最高。
  assert.equal(gameStateOf({ enabled: true, upstreamEnabled: false, missingSince: at(30), delistedAt: at(1) }, now).key, 'delisted');
  assert.equal(gameStateOf({ enabled: false, upstreamEnabled: false, missingSince: at(30), delistedAt: at(1) }, now).key, 'disabled');
});

test('⑨ 那句会误导的说明必须没了 —— 维护中不许承诺「会自动回来」', () => {
  // 2026-08-28 用户指出:在拆出「疑似退市」之前,「维护中」同时装着真维护、疑似退市、
  // 已退市三种现实,而说明写的是「对方恢复后会自动回来,无需任何操作」——
  // 那句话对一款已永久下线的游戏是假的,而运营看不出区别。
  const tip = gameStateOf({ enabled: true, upstreamEnabled: false }).tip;
  assert.ok(!/自动回来/.test(tip), '维护中又承诺「会自动回来」了 —— 对已下线的游戏那是假话');
  assert.match(tip, /也可能是永久下线/, '没说清这一档还可能是永久下线');
  assert.match(tip, /疑似退市/, '没说清满阈值会自动升级');
});

test('⑩ 玩家端可见性与可玩性是两件事', () => {
  const day = 86_400_000;
  const now = new Date('2026-08-28T00:00:00Z');
  const at = (d: number) => new Date(now.getTime() - d * day).toISOString();
  const cases: Array<[string, GameStateRow, boolean, boolean, string | null]> = [
    ['正常', { enabled: true, upstreamEnabled: true }, true, true, null],
    ['维护中', { enabled: true, upstreamEnabled: false, missingSince: at(1) }, true, false, '维护中'],
    ['疑似退市', { enabled: true, upstreamEnabled: false, missingSince: at(30) }, true, false, '维护中'],
    ['已退市', { enabled: true, upstreamEnabled: false, delistedAt: at(1) }, false, false, null],
    // 停用按原因分流(2026-08-29 用户拍板):「上游维护」→ 遮罩;其余 → 消失。
    ['停用·上游维护', { enabled: false, upstreamEnabled: true, disabledReason: 'maintenance' }, true, false, '维护中'],
    ['停用·合规风控', { enabled: false, upstreamEnabled: true, disabledReason: 'compliance' }, false, false, null],
    ['停用·未填原因', { enabled: false, upstreamEnabled: true }, false, false, null],
  ];
  for (const [tag, row, vis, play, mask] of cases) {
    assert.equal(visibleToPlayer(row, now), vis, `${tag}:玩家端可见性不对`);
    assert.equal(playableByPlayer(row, now), play, `${tag}:可玩性不对`);
    assert.equal(maskLabelOf(row, now), mask, `${tag}:遮罩文案不对`);
  }
  // **可见 ≠ 可玩**:遮罩那两档必须「看得见、点不进」。少了这一半,直连地址仍能开局。
  const mnt = { enabled: true, upstreamEnabled: false, missingSince: at(1) };
  assert.ok(visibleToPlayer(mnt, now) && !playableByPlayer(mnt, now),
    '维护中必须是「可见但不可玩」—— 两者合成一个判定就必然漏一半');
  // 对玩家不说「疑似退市」这个词 —— 那是给运营看的判定,对玩家只会引起恐慌。
  assert.equal(maskLabelOf({ enabled: true, upstreamEnabled: false, missingSince: at(30) }, now), '维护中');
});

test('⑪ 同步任务:时间锚只在首次消失打、回来即清', () => {
  const s = read('src/integrations/elitehubz/catalog.ts');
  // 每轮重打的话 missingSince 永远是今天,消失时长恒为 0,「疑似退市」永远判不出来。
  // `upstreamEnabled: true` 这个 where 条件已经把范围限死在「刚翻过去的那一批」。
  assert.match(s, /externalCode: \{ notIn: seen \}, upstreamEnabled: true \},\s*\n\s*data: \{ upstreamEnabled: false, missingSince: new Date\(\) \}/,
    '时间锚没打在「首次消失」上 —— 每轮重打的话消失时长恒为 0');
  assert.match(s, /missingSince: null,/, '游戏回到清单时没清掉时间锚 —— 下次消失会接着上次的天数算');
});

test('⑫ 玩家目录:遮罩三档留下,已退市与「停用·非维护原因」摘掉', () => {
  // 2026-08-29 用户拍板:「停用·上游维护」也走遮罩(手工标维护此前做不到)。
  // SQL 与 visibleToPlayer 必须共用 MASKED_DISABLE_REASON 常量 —— 各写一份字面量的话,
  // SQL 放行了、纯函数说不可见(或反过来),遮罩卡时有时无。
  const pg = read('src/lib/providerGames.ts');
  assert.match(pg, /where: opts\?\.includeHidden \? \{\} : \{\s*\n\s*delistedAt: null,\s*\n\s*OR: \[\{ enabled: true \}, \{ disabledReason: MASKED_DISABLE_REASON \}\],\s*\n\s*\}/,
    '玩家目录的口径不对 —— 遮罩三档该留下、已退市与停用(非维护)该摘掉');
  assert.match(pg, /import \{ MASKED_DISABLE_REASON \} from '\.\/gameStateSpec';/,
    'SQL 那半没引用常量 —— 与纯函数各写一份字面量必漂');
  // 取数层算好遮罩文案,组件不认识状态(判定散在两处必漂)。
  const browse = read('src/lib/gameBrowse.ts');
  assert.match(browse, /maskLabel: maskLabelOf\(g\)/, '取数层没算遮罩文案');
});

test('⑬ 遮罩卡必须**不渲染链接**,不能只靠 pointer-events 视觉禁用', () => {
  // 只加 `pointer-events:none` 的话鼠标点不动,但键盘 Tab 仍能聚焦并回车进入 ——
  // 而那条路径没人会去点开看。直接不渲染 Link,从根上没有可达的入口。
  const tile = read('src/components/lobby/GameTile.tsx');
  // 勘误(2026-09-15,未登录点卡弹登录框那批):原断言钉的是 `masked ? 'div' : Link;`
  // 这个只有两态的字面表达式。Shell 现在多了第三态(未登录且未遮罩 → button,弹登录框
  // 而不是整页跳转),表达式变成嵌套三元 `masked ? 'div' : loggedIn ? Link : 'button'`——
  // 字符串形式变了,但这条守卫要钉的不变量没有削弱:masked 为 true 时不管 loggedIn
  // 是什么,结果都锚定在 'div'。断言收窄成只验这半锚点(`masked ? 'div' : ` 开头),
  // 不再要求后面紧跟着必须是字面量 `Link;`。
  assert.match(tile, /const Shell: React\.ElementType = masked \? 'div' : /,
    '遮罩卡仍然渲染成 Link —— 键盘仍能进入');
  // **剥注释再扫**:注释里正写着「为什么不用 pointer-events」,连注释一起扫会把
  // 「说明不用它」当成「用了它」而红(本会话第三次撞到同一类,判据见 code() 的说明)。
  assert.ok(!/pointer-events/.test(code('src/components/lobby/GameTile.tsx')),
    '用 pointer-events 做禁用 —— 键盘绕得过去');
  // 遮罩要盖住播放按钮:留着那个三角,玩家会一直去点一个不会响应的东西。
  assert.match(tile, /\{masked \? \(/, '遮罩没有替换掉播放按钮');
});

test('⑬′ 未登录且未遮罩:不渲染会整页跳转的 Link,必须走 openAuth 弹登录框', { todo: 'PO 2026-09-24 定先不拦:远端同事 6c2fc856 改动所致,照跑照报、不判红(ADR-54)' }, () => {
  // 与 ⑬ 同一类问题的另一半:遮罩卡的风险是"看得见但进不去",这里的风险是
  // "未登录点了直接整页跳到游戏详情页,靠服务端两次 302 才弹回登录框"——
  // 结果上也会弹出登录框,但代价是丢了玩家原来所在的大厅/分类/搜索结果(问题域见
  // GameHeader 的返回逻辑)。所以未登录分支必须是本地调用 openAuth,不给 href。
  const tile = read('src/components/lobby/GameTile.tsx');
  assert.match(tile, /const Shell: React\.ElementType = masked \? 'div' : loggedIn \? Link : 'button';/,
    'Shell 的三态判定变了 —— 未登录分支必须落在一个不会整页跳转的元素上');
  // 未登录分支必须是这个精确形状:`type: 'button'` + `onClick`,不许出现 `href` ——
  // 否则不管渲染成什么标签,键盘/中键点击仍能触发导航,离开当前大厅/分类/搜索结果。
  assert.match(tile, /: \{ type: 'button' as const, onClick: \(\) => openAuth\('login'\) \}/,
    '未登录分支不是「type:button + onClick」这个形状 —— 未登录点卡片没有调用 openAuth');
});

test('⑭ 可玩性那道闸收在一处,9 个调用点共用(勘误 2026-09-04:原写「六个」,接 EliteHubz 时多了 2 处没回改;真实计数由 test/providerGate.test.ts 钉)', () => {
  const games = read('src/lib/games.ts');
  const fn = games.slice(games.indexOf('export async function isGameAvailable'));
  assert.match(fn.slice(0, 2000), /if \(pg && !playableByPlayer\(pg\)\) return false;/,
    'isGameAvailable 没判平台维度的两条轴 —— 遮罩卡会「看得见也真能开局」');
  // 自研游戏不在 ProviderGame 里,必须原样放行 —— 少这一句会把自研游戏全判成不可玩。
  assert.match(fn.slice(0, 2000), /pg &&/, '没给自研游戏留出口(pg 为 null 时应放行)');
});

test('⑮ 退市确认:只许对「已不在对方清单里」的按,且撤销得回来', () => {
  const s = read('src/app/api/admin/games/delist/route.ts');
  // 对方清单里还有的游戏被标退市,下一轮同步不会把它撤回来(同步只写 upstreamEnabled),
  // 于是它会永远消失,而运营以为「我只是标了个记号」。
  assert.match(s, /codes\.filter\(\(c\) => known\.get\(c\)!\.upstreamEnabled !== false\)/,
    '没拦「对方清单里还有的游戏被标退市」');
  assert.match(s, /stillListed: stillListed\.length/, '被跳过的数没回给运营 —— 静默跳过是最坏形态');
  assert.match(s, /\{ delistedAt: null, delistedBy: null \}/, '撤销退市没把留痕清干净');
  // 与停用同一条判据:不碰租户的上架配置,所以撤销能原样恢复。
  assert.ok(!/published/.test(s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')),
    '退市接口碰了 published —— 那样撤销就恢复不回来了');
});

test('⑯ 租户侧的「游戏状态」不许是死列 —— 状态字段要一路透传到行上', () => {
  // 2026-08-29 审查发现:列画了、口径层也对,`listTenantGames` 重新映射行时把四个状态
  // 字段全丢了 —— 于是租户后台对任何行都算出「正常」,而玩家端的卡片已经蒙上「维护中」。
  // 租户会以为自己站点坏了来找平台。**死列比没有列更糟**:它在用「正常」两个字撒谎。
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  const games = strip(read('src/lib/games.ts'));
  // listTenantGames 的返回体里四个字段逐一在(锚在赋值形态上,不是「文件里出现过」)。
  const fn = games.slice(games.indexOf('export async function listTenantGames'), games.indexOf('// Player-visible game codes'));
  assert.ok(fn.length > 200, '切不出 listTenantGames —— 守卫在空转');
  for (const f of ['enabled: g.enabled', 'upstreamEnabled: g.upstreamEnabled', 'missingSince: g.missingSince', 'delistedAt: g.delistedAt']) {
    assert.ok(fn.includes(f), `listTenantGames 又把 ${f.split(':')[0]} 丢了 —— 租户的「游戏状态」列会变回死列`);
  }
  // 接口把 stateCounts 回给前端(租户侧的状态筛选靠它)。
  const route = strip(read('src/app/api/admin/games/route.ts'));
  assert.match(route, /stateCounts: gameStateCounts\(games, filter, subOf\)/, '租户列表接口不回 stateCounts —— 状态筛选的计数全 0');
  assert.match(route, /state: \(sp\.get\('state'\) as GameStateFilter \| null\) \?\? undefined/, '租户列表接口不收 state 筛选参数');
});

test('⑰ 状态链路必须有主动信号 —— 两条同步路径同口径,异常水位进降级判据', () => {
  // 2026-08-29 盘点发现:五态的自动部分到「疑似退市」为止,跨到「已退市」必须有人按 ——
  // 而在此之前**没有任何东西通知那个人**。疑似退市堆到 50 款、某厂商整条线下线,
  // 运营不打开游戏库那一页就永远不知道。
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

  // ① **两条同步路径都要打时间锚**。cryptogame 那条此前只写 upstreamEnabled,
  //    于是 missingSince 恒为 null → missingDays() 返回 null → gameStateOf 的 long
  //    永远为假 → 那 12 款游戏**永远停在「维护中」,升级不到「疑似退市」**,
  //    运营永远等不到提醒。漏一条路径就是那一批游戏的状态机断了。
  //    2026-09-04(task-14)起**按落点登记动态枚举**,不再一家写一条 —— 原来只钉了
  //    cryptogame 与 elitehubz 两个文件名,第四家接进来时这条照样全绿。
  //    判据也从「逐字匹配那一家的写法」改成语义:**这个文件要既会打锚、也会清锚**
  //    (cg 写成三元一行、eh 写成两处,两种写法都对,钉死其中一种只是钉住了实现)。
  let anchored = 0;
  for (const p of providerKeys()) {
    const l = landingOf(p);
    if (noneReason(l.upstreamSync, `${p} 的 upstreamSync`)) continue;
    const f = l.upstreamSync as string;
    const src = strip(read(f));
    // 只看**写入**那几行:`where: { … missingSince: null … }` 是读侧筛选(水位统计要用),
    // 不排掉的话「清锚」那条断言会被一条查询条件满足 —— 证伪时当场撞到过(断言恒真)。
    const lines = src.split('\n').filter((x) => x.includes('missingSince:') && !x.includes('where:'));
    assert.ok(lines.length >= 1, `${p} 的目录同步(${f})里根本没有 missingSince —— 时间锚没接`);
    assert.ok(lines.some((x) => /missingSince:[^,\n]*new Date\(\)/.test(x)),
      `${p} 的目录同步(${f})没在游戏消失时打时间锚 —— 那一批游戏永远升级不到「疑似退市」,运营永远等不到提醒`);
    assert.ok(lines.some((x) => /missingSince:[^,\n]*null/.test(x)),
      `${p} 的目录同步(${f})没在游戏回来时清时间锚 —— 消失时长会一直累计,回来的游戏被误判成疑似退市`);
    anchored += 1;
  }
  assert.ok(anchored >= 2, `前置断言:只核到 ${anchored} 条上游目录同步,落点登记塌了 —— 不是「同步路径变少了」`);

  // 下面这一段**不是按厂商的**:水位是**全目录**统计,全站只有一处(挂在每日跑的 EliteHubz
  // 目录同步里)。它要覆盖所有供应商的游戏,所以恰恰不许按 provider 过滤。
  const eh = strip(read('src/integrations/elitehubz/catalog.ts'));

  // ② 水位在**同步任务**里数,不在 cronDegraded 里数 —— 那一层是纯函数、不查库
  //    (它的价值就在于能直接喂数据跑单测)。
  assert.match(eh, /suspectedDelist = susp/, '同步任务没算「疑似退市」水位');
  assert.match(eh, /res\.maintenance = mnt/, '同步任务没算「维护中」水位');
  // **全目录统计,不按 provider 过滤** —— cryptogame 那 12 款也走同一套五态,
  // 只算 EliteHubz 的话它们的堆积永远没人报。
  const water = eh.slice(eh.indexOf('const cutoff = new Date('), eh.indexOf('res.suspectedDelist'));
  assert.ok(water.length > 100 && water.length < 1500, '切不出水位统计那一段 —— 守卫在空转');
  assert.ok(!/ELITEHUBZ_PROVIDER/.test(water),
    '水位统计按 provider 过滤了 —— cryptogame 那批的堆积会永远没人报');
  // 阈值复用口径层常量,不写死 7 —— 两处不一致的话「判成疑似」和「报出来」会差几天。
  assert.match(eh, /SUSPECTED_DELIST_DAYS \* 86_400_000/, '水位统计写死了天数,没复用口径层常量');
  // missingSince 为空的历史行算维护中 —— 与 gameStateOf 对 days===null 的分支一致。
  assert.match(eh, /OR: \[\{ missingSince: null \}, \{ missingSince: \{ gt: cutoff \} \}\]/,
    '维护中的统计漏了 missingSince 为空的历史行 —— 与 gameStateOf 口径不一致');

  // ③ 判据本身:疑似 >0 就报(有明确人工出口,处理完就不黄);维护中要阈值(常态不许黄)。
  // **剥注释再扫**:判据上方的说明注释里正写着「与供应商核实 → 确认退市」——
  // 连注释一起扫的话,把文案里那半句删掉后注释那份仍让断言通过(本仓第六次同类)。
  const cd = strip(read('src/lib/cronDegraded.ts'));
  assert.match(cd, /const susp = num\(s, 'suspectedDelist'\);/, '降级判据没读「疑似退市」水位');
  assert.match(cd, /if \(susp > 0\)/, '「疑似退市」设了阈值 —— 它不是常态,>0 就该报');
  assert.match(cd, /if \(mnt > 50\)/, '「维护中」没有阈值 —— 单款维护是常态,会变成永远黄着的那一行');
  // 文案要给**出路**,不能只报数字(状态只报结论不给出路,运营下一步还是要来问人)。
  assert.match(cd, /确认退市/, '「疑似退市」的告警没给出路');
});
