import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// 首页楼层(2026-07-25 阶段 3)的守卫。
//
// 这一阶段的承重承诺都属于**改坏了不会报错、只会悄悄错**那一类:
//  ① 「最近玩过」必须合三个投注来源(漏一个 = 只玩老虎机的人永远看不到这层,
//     而空层刻意不渲染,所以连"缺了什么"都看不出来);
//  ② 楼层的「厅」必须由租户上架数据生成(硬编码分类名 = 运营新建的分类永远上不了首页);
//  ③ 桌面不许再出现分类入口卡(与顶栏品类条重复),移动端必须保留(那边是唯一换厅入口);
//  ④ 横滑行不许叫 au-rail —— 那是已删侧栏的名字,占用它会让死名守卫失效。

/** 去注释,避免「注释里提了一嘴」被当成真实现。 */
function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

test('最近玩过必须合三个投注来源,漏一个就是静默少一层', () => {
  const src = codeOf('src/lib/recentGames.ts');
  for (const [model, why] of [
    ['gameRound', '自研游戏'],
    ['providerTransaction', '三方游戏(老虎机等)—— 它们不写 GameRound'],
    ['lotteryBet', '六合彩'],
  ] as const) {
    assert.ok(src.includes(`prisma.${model}.`),
      `「最近玩过」漏了${why}这一来源:只玩这类游戏的玩家永远看不到这一层,且不报错`);
  }
  // 三方只认 BET:WIN/REFUND 是同一局的后续,算进去会让"最近玩过"的时间比真实下注晚
  assert.match(src, /providerTransaction[\s\S]{0,240}type:\s*'BET'/,
    '三方来源没有限定 type=BET —— 派彩/退款会被当成"又玩了一次"');
  // 租户作用域(本项目铁律):两个作用域字段都要在
  assert.match(src, /const scope = \{ tenantId, userId \}/, '查询没有同时限定租户与玩家');
});

// 首页整条链(2026-09-20 接回真实数据):页面骨架 + 聚合读侧 + 判定纯层 + `components/home/*`。
// 逻辑几乎都不在 page.tsx 里,守卫按「链」扫 —— 只扫 page.tsx = 扫了一个空壳。
const HOME_SPEC = 'src/lib/homePageSpec.ts';
const HOME_SURFACE = [
  'src/app/page.tsx', 'src/lib/homePage.ts', HOME_SPEC,
  ...readdirSync('src/components/home').filter((f) => f.endsWith('.tsx')).map((f) => `src/components/home/${f}`),
];

test('首页楼层的「厅」必须由租户上架数据生成,不许硬编码分类名', () => {
  // 【2026-09-20 重新编写】首页静态稿退场、接回真实数据(PRD docs/prd/2026-09-20-asia-home.md),
  // 这条曾因静态稿而退役,现在按新的落点重写:清单由纯层 `buildHomeFloors` 从上架数据算出来。
  const spec = codeOf(HOME_SPEC);
  assert.ok(spec.includes('buildCategoryList'),
    '楼层没有走 buildCategoryList —— 与顶栏品类条不同源,两处会讲不一样的分类');

  // 与顶栏品类条同一条红线(playerNav 守卫钉的是品类条,这条钉首页楼层)。**扫首页整条链**。
  const HARDCODED = ['老虎机', '真人', '彩票', '原创'];
  for (const f of HOME_SURFACE) {
    const src = codeOf(f);
    const hits = HARDCODED.filter((name) => src.includes(`'${name}'`) || src.includes(`"${name}"`) || src.includes(`>${name}<`));
    assert.deepEqual(hits, [],
      `${f} 硬编码了分类名 ${hits.join('/')} —— 运营新建的分类永远上不了首页,下架空厅也不会消失`);
  }

  // 每厅在首页只做橱窗:两种展示单位各有上限,否则三方游戏接进来一行几百块(逐个各钉一条)
  assert.match(spec, /slice\(0, HOME_FEATURED_CAP\)/, '厂商卡厅的主推没有按 HOME_FEATURED_CAP 截断');
  assert.match(spec, /slice\(0, HOME_GAME_CAP\)/, '游戏卡厅的橱窗没有按 HOME_GAME_CAP 截断 —— 三方游戏接进来后首页一行会有上百个块');
});

test('换厅:手机走首页分类瓷砖 + 游戏厅顶部厅条,电脑走顶栏品类段 —— 一屏不出现两排对不上的分类', () => {
  // 【2026-09-20 重新编写】原来这条钉的是「分类入口卡:桌面删掉、移动端保留且列全部」。
  // 亚洲版首页 PO 选①:换厅统一交给楼层左竖条(手机)与顶栏品类段(电脑)。
  // 勘误(2026-09-21 NFGG 手机端整体替换):**手机那一半换了落点** —— 首页不再有左竖条,
  // 换厅入口是**分类瓷砖**(每个厅一块,点进 `/games/category/<id>`);游戏厅页 `/games` 顶部那条厅条没动。
  // 口径没变:**手机必须列全部(没被首页隐藏的)厅,不许截断** —— 截断等于有几个厅玩家永远进不去。
  const floors = codeOf('src/components/home/HomeFloors.tsx');
  const cards = codeOf('src/components/home/HomeCategoryCards.tsx');
  // 瓷砖清单来自纯层,组件逐个渲染、不截断
  assert.match(cards, /cards\.filter\(\(c\) => c\.size !== 'small'\)/, '大块不是从瓷砖清单里筛出来的');
  assert.match(cards, /cards\.filter\(\(c\) => c\.size === 'small'\)/, '小块不是从瓷砖清单里筛出来的');
  assert.ok(!/cards\.slice\(/.test(cards), '瓷砖被截断了 —— 有几个厅在手机上进不去');
  // 首页手机不再有左竖条(它与瓷砖是同一个入口,一屏两处)
  assert.doesNotMatch(floors, /au-halls/, '首页手机楼层又出现了左分类竖条 —— 与分类瓷砖是一屏两处');
  // 两端形态靠断点显隐,逐端各钉一条(合并成「至少有一处」的话,删掉一端照样绿)
  assert.match(floors, /className="grid gap-4 lg:hidden"/, '手机楼层没有限定成手机形态(lg:hidden)');
  assert.match(floors, /className="hidden gap-5 lg:grid lg:grid-cols-\[minmax\(0,1fr\)\]"/, '电脑楼层没有限定成电脑形态(hidden … lg:grid)且列写成 minmax(0,1fr)');
  // 列必须写 minmax(0,1fr):横滑行里的宽幅卡内容很宽,列默认 auto 会被撑开、盖住右栏(实机 1280 撞到)
  assert.match(floors, /grid grid-cols-\[minmax\(0,1fr\)\] gap-4/, '楼层外层 grid 的列没写 minmax(0,1fr) —— 横滑行会把主栏撑宽');
});


test('横滑行不许占用已删侧栏的名字', () => {
  const css = readFileSync('src/app/globals.css', 'utf8');
  assert.ok(css.includes('.au-shelf'), '横滑行基元 .au-shelf 不见了');
  // au-rail 是 2026-07-25 删除的桌面侧栏;playerNav 守卫把它列为死名。
  // 新基元一旦复用这个名字,那条守卫就永远为真、再也拦不住侧栏残骸复活。
  assert.ok(!/\.au-rail\b/.test(css),
    '.au-rail 又出现在样式里 —— 那是已删侧栏的名字,占用它会让死名守卫失效');
  const lobby = codeOf('src/components/lobby/LobbySections.tsx');
  assert.ok(lobby.includes('au-shelf') && !lobby.includes('au-rail'), '楼层组件用错了横滑行类名');
});

test('楼层组件不认识任何具体分类,只渲染服务端给的清单', () => {
  // 判定面与数据面分离:组件里一旦出现分类名,就等于把"有哪些厅"写死在了前端。
  const lobby = codeOf('src/components/lobby/LobbySections.tsx');
  for (const name of ['老虎机', '真人', '彩票', '原创', '三方热门']) {
    assert.ok(!lobby.includes(name),
      `楼层组件里出现了「${name}」—— 楼层清单必须由服务端按租户数据算好传进来`);
  }
});
