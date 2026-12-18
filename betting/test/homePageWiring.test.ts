import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 亚洲版首页(2026-09-20,PRD docs/prd/2026-09-20-asia-home.md §3.6 消费方 / §8 结构守卫)的**接线守卫**。
// 纯层判定在 `homePageSpec.test.ts` 里喂真实数据形状跑;这里钉的是「配置入口与消费方同批交付」——
// 两个新字段与一张新表**各自**的读方、后台各自的写口、厂商图只有租户能传、首页不许写死颜色 / 不许再接静态稿。
// 逐项各钉一条:合并成「至少有一处」的话,删掉其中一个消费方照样绿,而那正是假配置面的形态。

const read = (f: string) => readFileSync(f, 'utf8');
/** 去注释:块注释整段、`//` 开头的行。 */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const HOME_COMPONENTS = readdirSync('src/components/home').filter((f) => f.endsWith('.tsx')).map((f) => `src/components/home/${f}`);

test('前置:首页整条链的文件都在(守卫没有空转)', () => {
  for (const f of ['src/app/page.tsx', 'src/lib/homePage.ts', 'src/lib/homePageSpec.ts', 'src/lib/vendorImageSpec.ts',
    'src/app/api/admin/game-vendors/image/route.ts']) assert.ok(existsSync(f), `${f} 不存在`);
  assert.ok(HOME_COMPONENTS.length >= 4, `首页组件只扫到 ${HOME_COMPONENTS.length} 个`);
});

// ── 静态稿退场 ───────────────────────────────────────────────────────────────

test('静态稿退场:首页不再 import home.markup,三个生成物与 fgg 样式已删,--g1..3 无残留消费方', () => {
  assert.doesNotMatch(read('src/app/page.tsx'), /home\.markup|home\.script|home\.css/, '首页又接回了静态稿');
  for (const f of ['src/app/home.markup.ts', 'src/app/home.css', 'src/app/home.script.ts',
    'src/styles/fgg/tokens.css', 'src/styles/fgg/reset.css', 'src/styles/fgg/components.css', 'scripts/fgg-split.mjs']) {
    assert.ok(!existsSync(f), `${f} 又出现了 —— 它是首页静态稿的遗物,已随亚洲版首页删除`);
  }
  assert.doesNotMatch(read('src/app/layout.tsx'), /styles\/fgg/, 'layout 又引了 fgg 样式');
  // 全仓玩家端源码里不许再有人读 --g1 / --g2 / --g3
  const files = ['src/app/globals.css', ...HOME_COMPONENTS, 'src/app/page.tsx'];
  for (const f of files) assert.doesNotMatch(read(f), /var\(--g[123]\)/, `${f} 还在读静态稿的 --g1..3`);
});

test('换肤面板在首页不再显示「首页为固定版式,气质在其他页面生效」那句(它现在是假话)', () => {
  const panel = code('src/components/aurora/SkinPanel.tsx');
  assert.doesNotMatch(panel, /首页为固定版式|isHome/, '换肤面板又对首页说「固定版式」—— 首页四档气质全跟');
});

// ── 三个字段 + 一张表:各自的消费方 ──────────────────────────────────────────────

test('消费方① TenantCategoryOverride.homeHidden:纯层产出 homeHiddenIds,首页楼层读它,后台有写口', () => {
  assert.match(code('src/lib/categoryOverrides.ts'), /homeHiddenIds/, '分类覆盖纯层没有产出 homeHiddenIds');
  assert.match(code('src/lib/gameCategories.ts'), /homeHidden: true/, '分类映射的取数没有选 homeHidden 这一列');
  assert.match(code('src/lib/homePage.ts'), /homeHiddenIds:\s*maps\.homeHiddenIds/, '首页楼层没有读 homeHiddenIds');
  // 后台写口:分类覆盖 PUT 接 homeHidden;列表接口回给前端
  const put = code('src/app/api/admin/game-categories/[id]/override/route.ts');
  assert.match(put, /homeHidden:\s*z\.boolean\(\)\.optional\(\)/, '分类覆盖写口没有收 homeHidden');
  assert.match(code('src/app/api/admin/game-categories/route.ts'), /homeHidden:\s*ovByCat\.get/, '分类清单接口没有把 homeHidden 回给后台');
  // 后台 UI:一个独立的开关,**不与整站隐藏(hidden)放在同一个动作里**
  const ui = code('src/app/admin/games/GamesClient.tsx');
  assert.match(ui, /homeHidden/, '后台分类管理页没有「首页显示」开关');
});

test('消费方② TenantGame.homeFeatured / homeFeaturedSort:目录读侧带出、纯层排序、后台有写口', () => {
  const games = code('src/lib/games.ts');
  assert.match(games, /homeFeatured:\s*r\.homeFeatured/, '玩家可见目录没有带出 homeFeatured');
  assert.match(games, /homeFeaturedSort:\s*r\.homeFeaturedSort/, '玩家可见目录没有带出 homeFeaturedSort');
  assert.match(games, /homeFeatured:\s*r\?\.homeFeatured/, '租户后台游戏列表没有带出 homeFeatured');
  const spec = code('src/lib/homePageSpec.ts');
  assert.match(spec, /homeFeaturedSort/, '首页纯层没有按 homeFeaturedSort 排序');
  const put = code('src/app/api/admin/games/route.ts');
  assert.match(put, /homeFeatured:\s*z\.boolean\(\)\.optional\(\)/, '租户游戏写口没有收 homeFeatured');
  assert.match(put, /homeFeaturedSort:\s*z\.number\(\)/, '租户游戏写口没有收 homeFeaturedSort');
  // 只对已上架的游戏可设:静默存下的话运营勾了、首页却没有(假配置面)
  assert.match(put, /homeFeatured === true && !\(published \?\? row\.published\)/, '给未上架的游戏设主推没有被拒绝');
  assert.match(code('src/app/admin/games/GamesClient.tsx'), /homeFeatured/, '后台租户游戏列表没有「设为首页主推」操作');
});

test('平台默认厂商图一档已删除(PO 2026-09-20:平台后台不支持上传),不许回来 —— 字段 / 取数 / 解析链 / 上传口 / 后台列都不再有', () => {
  assert.doesNotMatch(read('prisma/schema.prisma'), /heroImageId|VendorHeroImage/, 'schema 里又出现了平台默认厂商图字段');
  assert.doesNotMatch(code('src/lib/gameVendors.ts'), /heroImageId/, '厂商覆盖的取数又选了 heroImageId');
  const merge = regionFrom(code('src/app/games/providers.ts'), 'export function mergeVendorDefs', '\n}\n', '厂商合并');
  assert.match(merge, /heroImageId:\s*tenantImages\[k\]\s*\?\?\s*null/, '厂商图的解析不是「只有租户自传,没传 = null」');
  assert.doesNotMatch(merge, /o\?\.heroImageId/, '解析链里又读了平台覆盖行上的图');
  const route = code('src/app/api/admin/game-vendors/image/route.ts');
  assert.doesNotMatch(route, /gameVendorOverride/, '厂商图上传口又去写平台覆盖行了');
  assert.doesNotMatch(code('src/app/api/admin/game-vendors/route.ts'), /heroDefaults/, '厂商 GET 又带出平台默认图');
  assert.doesNotMatch(code('src/app/admin/games/GamesClient.tsx'), /heroDefaults|isPlatform \? '已更新平台默认图'/, '后台游戏页又有平台默认图的界面');
  // 平台侧不显示「首页图」这一列:该列只在 !isPlatform 时进 columns
  assert.match(code('src/app/admin/games/GamesClient.tsx'), /\.\.\.\(isPlatform \? \[\] : \[\{\s*title: '首页图'/, '「首页图」列没有限定为仅租户后台');
});

test('消费方④ TenantVendorImage:租户自传图 —— 首页读、租户侧有上传口、清除 = 删行而不是存空', () => {
  assert.match(code('src/lib/gameVendors.ts'), /tenantVendorImage\.findMany\(\{\s*where:\s*\{\s*tenantId\s*\}/, '租户自传图的读取没有带租户作用域');
  assert.match(code('src/lib/gameVendors.ts'), /\(out\[r\.categoryId\] \?\?= \{\}\)\[r\.vendorKey\]/, '租户自传图的读取没有按分类分组 —— 同一家厂商在别的分类里会串图');
  assert.match(code('src/lib/homePage.ts'), /loadTenantVendorImages\(tenant\.id\)/, '首页楼层没有读租户自传的厂商图');
  const route = code('src/app/api/admin/game-vendors/image/route.ts');
  assert.match(route, /tenantVendorImage\.upsert/, '租户侧上传口没有写 TenantVendorImage');
  assert.match(route, /where:\s*\{\s*tenantId_categoryId_vendorKey:/, '上传口没有按 (租户, 分类, 厂商) 定位那一行 —— 在一个分类传图会串到别的分类');
  // 「清除」= 删行(回到内置封面),不存空 id
  const del = regionFrom(route, 'export async function DELETE', null, '厂商图 DELETE');
  assert.match(del, /tenantVendorImage\.deleteMany\(\{\s*where:\s*\{\s*tenantId,\s*categoryId,\s*vendorKey\s*\}/, '租户「清除」没有只删这个分类下的那一行(少了 categoryId 会把别的分类下同一家厂商的图一起清掉)');
  assert.doesNotMatch(del, /imageId:\s*(null|'')/, '租户清除写成了「存空 id」');
  // 隔离:租户 id 只来自会话,请求里没有 tenantId 这个入参
  assert.doesNotMatch(route, /searchParams\.get\('tenantId'\)|body\.tenantId/, '厂商图接口从请求里取了 tenantId');
});

test('厂商图上传口只有租户能调(games.manage + tenantOnly),POST 与 DELETE 各钉一条;名字 / 排序 / 隐藏仍只有平台能改', () => {
  const route = code('src/app/api/admin/game-vendors/image/route.ts');
  const post = regionFrom(route, 'export async function POST', 'export async function DELETE', '厂商图 POST');
  const del = regionFrom(route, 'export async function DELETE', null, '厂商图 DELETE');
  assert.match(post, /adminScope\('games\.manage', \{ tenantOnly: true \}\)/, '厂商图 POST 不是「租户后台专用」—— 平台角色又能上传了');
  assert.match(del, /adminScope\('games\.manage', \{ tenantOnly: true \}\)/, '厂商图 DELETE 不是「租户后台专用」');
  assert.doesNotMatch(route, /tenants\.manage|isPlatform/, '厂商图接口又出现了平台侧分支');
  // 名字 / 排序 / 隐藏仍然只有平台能改(租户只能传图)
  const vendors = code('src/app/api/admin/game-vendors/route.ts');
  const put = regionFrom(vendors, 'export async function PUT', 'export async function DELETE', '厂商 PUT');
  assert.match(put, /if \(!isPlatform\) return jsonError\(/, '厂商名字 / 排序 / 隐藏的写口对租户开放了 —— 租户只能传图');
  // GET 里 overrides(名字 / 排序 / 隐藏)仍不给租户
  const get = regionFrom(vendors, 'export async function GET', 'const schema', '厂商 GET');
  assert.match(get, /overrides:\s*isPlatform \? overrides : \[\]/, '厂商 GET 把平台的名字 / 排序 / 隐藏也给了租户');
});

// ── 首页自己的口径 ────────────────────────────────────────────────────────────

test('首页每一块独立失败:取数都包在 block() 里,失败落 warn,不整页白屏', () => {
  const home = code('src/lib/homePage.ts');
  assert.match(home, /console\.warn\(`\[home\]/, '失败没有落 warn —— 静默失败 = 首页看起来正常但那一块空着而无人知晓');
  for (const name of ['楼层', '热门', '最近玩过', 'Banner', '优惠', '余额', '公告']) {
    assert.match(home, new RegExp(`block\\('${name}'`), `「${name}」这一块没有包在 block() 里 —— 它一失败整页就白屏`);
  }
});

test('首页没有字面色值(封面渐变是内容,不在首页链里)', () => {
  const HEX = /#[0-9a-fA-F]{3,8}\b/;
  for (const f of ['src/app/page.tsx', 'src/lib/homePage.ts', 'src/lib/homePageSpec.ts', ...HOME_COMPONENTS, 'src/components/AnnouncementBanner.tsx']) {
    const hit = code(f).match(HEX);
    assert.equal(hit, null, `${f} 里出现了字面色值 ${hit?.[0]} —— 首页只许读 --au-* 令牌,不然换肤时这一块会掉队`);
  }
});

test('游戏厅厅条:基元只有游戏厅一个消费方,首页不许再出现', () => {
  // 勘误(2026-09-21 NFGG):`.au-halls` 从「左侧竖条 + sticky」改成「顶部横滑胶囊条」,
  // 原来钉在它上面的「吸顶偏移必须读 --au-head-h」一条随之退休(守卫退休条款 ①:它断的那句话已不存在);
  // 反向那一条搬到 `test/chromeBleed.test.ts`(它不许再变回 sticky 而把偏移写死)。
  // 勘误(2026-09-21 NFGG):**首页手机楼层已不再用 `.au-halls`** —— 分类厅的入口改由上方的分类瓷砖承担,
  // 手机楼层只剩两个虚拟楼层的横滑行。原来钉在首页那一条断言随之退休(守卫退休条款 ①:它断的那句话已不存在)。
  // 基元本身没有退休,**游戏厅页还在用**,所以上面那条 CSS 断言保留,并在这里钉住它的消费方:
  assert.match(code('src/components/games/HallBrowser.tsx'), /au-halls/, '游戏厅左竖条没有用 .au-halls 基元 —— 那是这个基元现在唯一的消费方');
  assert.doesNotMatch(code('src/components/home/HomeFloors.tsx'), /au-halls/, '首页手机楼层又出现了左竖条 —— 分类厅的门在分类瓷砖上,一屏两处');
});

test('首页首渲染不取「服务端与浏览器必然不同」的值(水合安全)', () => {
  // 勘误(2026-09-20 晚 PO 定):开奖卡(倒计时)已删除,原来钉在它上面的「初值来自 serverNowMs」一条随之退休(守卫退休条款 ①)。
  // 勘误(2026-09-23,演示面板 PRD §11,PO 批):开奖卡**只为演示「开奖版」**回来了,它要走倒计时 ——
  // 那一个文件不进下面的一刀切,改回当初那条具体的:初值来自 `serverNowMs`、`Date.now()` 只许在 `useEffect` 里。
  const LOTTERY_CARD = 'src/components/home/HomeLotteryCard.tsx';
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop):电脑端首页的六合彩速递 / Hero 倒计时浮卡(`PcHomeLottery.tsx`)也要走秒表,
  // 与开奖卡同理不进一刀切,改钉具体的:秒表初值是 null、`Date.now()` 只许在 `usePcClock` 的 `useEffect` 里(见下方)。
  const PC_LOTTERY = 'src/components/home/PcHomeLottery.tsx';
  for (const f of ['src/app/page.tsx', 'src/components/AnnouncementBanner.tsx', ...HOME_COMPONENTS.filter((x) => x !== LOTTERY_CARD && x !== PC_LOTTERY)]) {
    const src = code(f);
    assert.doesNotMatch(src, /Date\.now\(\)|Math\.random\(\)/, `${f} 首渲染可能取了 Date.now / Math.random`);
  }
  const card = code(LOTTERY_CARD);
  assert.match(card, /useState\(lottery\.serverNowMs\)/, '开奖卡倒计时的初值不是服务端时钟 —— 服务端与浏览器算出不同的字,水合整棵重画');
  const effect = regionFrom(card, 'useEffect(() => {', '}, []);', '开奖卡挂载后换真钟');
  const outside = card.replace(effect, '');
  assert.doesNotMatch(outside, /Date\.now\(\)|Math\.random\(\)/, '开奖卡在 useEffect 之外取了 Date.now / Math.random —— 首渲染会与服务端不一致');
  const pc = code(PC_LOTTERY);
  assert.match(pc, /useState<number \| null>\(null\)/, '电脑端首页秒表的初值不是 null —— 首渲染取了浏览器时钟,水合整棵重画');
  const pcEffect = regionFrom(pc, 'useEffect(() => {', '}, []);', '电脑端首页秒表挂载后换真钟');
  assert.doesNotMatch(pc.replace(pcEffect, ''), /Date\.now\(\)|Math\.random\(\)/, '电脑端首页在 useEffect 之外取了 Date.now / Math.random —— 首渲染会与服务端不一致');
  // 勘误(2026-09-21 NFGG):余额卡上的「小眼睛」(遮住金额,偏好存 localStorage)已随余额卡重做删除 ——
  // 设计稿里这张卡没有它。原来钉在它上面的两条(初值必须是 false · localStorage 只许在 useEffect 里读)随之退休
  // (守卫退休条款 ①)。**取而代之钉一条更硬的**:这张卡现在一个客户端状态都没有,
  // 整块数据由服务端算好传进来 —— 有状态就可能有水合不一致。
  const bal = code('src/components/home/HomeBalanceCard.tsx');
  assert.doesNotMatch(bal, /useState|localStorage/, '余额卡又有了客户端状态 / 本地存储 —— 它是纯展示卡,数据全由服务端给,别在这里引入水合风险');
});

test('首页是纯读页:不写业务数据(幂等格「不适用」的前提)', () => {
  for (const f of ['src/lib/homePage.ts', 'src/lib/homePageSpec.ts']) {
    assert.doesNotMatch(code(f), /\.(create|update|upsert|delete|createMany|updateMany|deleteMany)\(|postJournal/, `${f} 里出现了写操作 —— 首页不许写业务数据`);
  }
  assert.match(code('src/app/page.tsx'), /export const dynamic = 'force-dynamic'/, '首页被静态化了 —— 个人态跟会话走');
});

// ── PO 2026-09-20 追加:热门 / 最近玩过 / 厂商内置封面 / 竖条图标(领优惠与宫格两块已于同日删除)──────────────

/** 取 CSS 里某个选择器打头的那一条规则(到第一个 `}` 为止)。取不到就炸,不返回空串(空串会让负向断言恒真)。 */
const rule = (css: string, selector: string): string => {
  const i = css.indexOf(`${selector} {`);
  assert.ok(i >= 0, `样式里找不到 ${selector} 的规则(守卫锚点丢了)`);
  return css.slice(i, css.indexOf('}', i) + 1);
};

test('热门榜三个投注来源都要数,且都带租户作用域(漏一个 = 某一类游戏永远上不了榜,而不报错)', () => {
  const hot = code('src/lib/homeHot.ts');
  for (const [model, why] of [['gameRound', '自研游戏'], ['providerTransaction', '三方游戏'], ['lotteryBet', '六合彩']] as const) {
    const at = hot.indexOf(`prisma.${model}.groupBy`);
    assert.ok(at >= 0, `热门榜漏了${why}这一来源`);
    // 只切到**这一条语句**为止(下一个 `prisma.` 之前):切固定长度会把相邻语句的 tenantId 一起切进来,「至少有一处」恒真
    const stmt = hot.slice(at + 1).split(/\n\s*prisma\./)[0];
    assert.match(stmt, /where: \{[^}]*tenantId/, `热门榜的${why}查询没有带 tenantId —— 会串租户`);
  }
  assert.match(hot, /providerTransaction\.groupBy\([\s\S]{0,200}type: 'BET'/, '三方来源没有限定 type=BET —— 派彩 / 退款会被当成又一次投注');
  assert.match(hot, /WINDOW_DAYS = \[7, 30, 90\]/, '热度窗口梯度 7 → 30 → 90 天丢了(冷清租户 7 天里可能只有一两款有人玩)');
  assert.match(hot, /TTL_MS/, '热度榜没有缓存 —— 每次渲染首页都跑三个全表分组');
});

test('首页真的去取热门榜与最近玩过,并交给纯层(不是只建了函数没人调)', () => {
  const home = code('src/lib/homePage.ts');
  assert.match(home, /hotGameCodes\(tenant\.id\)/, '首页没有取热度榜');
  assert.match(home, /recentGames\(tenant\.id, uid\)/, '首页没有取「最近玩过」(或没限定当前玩家)');
  assert.match(home, /buildHomeFloors\(\{[^}]*hotCodes[^}]*recent/, '热度榜与最近玩过没有传给 buildHomeFloors');
  // 最近玩过只给已登录玩家:未登录没有「我玩过」
  assert.match(home, /uid \? block\('最近玩过'/, '「最近玩过」没有按登录态判断 —— 未登录也去查了');
});

test('手机楼层:只出「热门 / 最近玩过」两个虚拟楼层,各一行横滑;分类楼层不在手机上出现(它们的门在分类瓷砖)', () => {
  const floors = code('src/components/home/HomeFloors.tsx');
  const shelf = regionFrom(floors, 'function MobileShelf', '\n}\n', '手机横滑行');
  assert.match(shelf, /className="nfgg-shelf"/, '手机楼层没有用 .nfgg-shelf 横滑基元');
  assert.match(shelf, /<GameTile /, '手机楼层里不是游戏卡');
  // 只出虚拟楼层:分类楼层被过滤掉。合并成「至少过滤了点什么」的话,删掉这行过滤照样绿,
  // 而那时手机上会同时出现分类瓷砖与分类楼层两套入口。
  assert.match(floors, /floors\.filter\(\(f\) => f\.kind !== 'category'\)/, '手机楼层没有滤掉分类楼层');
  // 电脑那一半**一个字没改**:仍然一厅一行,分类楼层照出。
  assert.match(floors, /floors\.map\(\(f\) => <DesktopFloor /, '电脑端楼层被一起改掉了 —— NFGG 只替换手机');
  // 两条竖条的图标此前共用 FloorIcon;首页不再有竖条,但**分类瓷砖**上的大号图案仍然用它,
  // 游戏厅竖条也还用它 —— 各画一套的话换一个图标要改两处。
  assert.match(code('src/components/games/HallBrowser.tsx'), /import \{ FloorIcon \} from '@\/components\/lobby\/FloorIcon'/, '游戏厅竖条没有用共享的 FloorIcon');
  assert.match(code('src/components/home/HomeCategoryCards.tsx'), /import \{ FloorIcon \} from '@\/components\/lobby\/FloorIcon'/, '分类瓷砖没有用共享的 FloorIcon');
  assert.ok(!existsSync('src/components/home/HomeFloorIcon.tsx'), '首页自己的 HomeFloorIcon 又出现了 —— 图标只许有共享的 lobby/FloorIcon 一份');
});


test('楼层图标只认「键」不认分类名:内置分类的每个稳定 key 都有图标,未知键落到通用图标', () => {
  const icon = code('src/components/lobby/FloorIcon.tsx');
  for (const k of ['hot', 'recent', 'live', 'egame', 'boardcard', 'fishing', 'lottery', 'sports', 'cryptoindex', 'inhouse']) {
    assert.match(icon, new RegExp(`\\b${k}: <`), `楼层图标表里没有 ${k}`);
  }
  assert.match(icon, /\|\| <AppstoreOutlined \/>/, '运营自建分类(没有 key)没有通用图标兜底');
  assert.ok(!/['"](老虎机|真人|电子|棋牌|捕鱼|彩票|体育|原创)['"]/.test(icon), '图标组件里出现了分类名');
  // 与分类注册表同源:注册表里的每个内置 key 都有图标(新增内置分类忘了配图标,竖条上会是个通用图标而不报错)
  const registry = read('src/lib/gameCategories.ts');
  for (const m of registry.matchAll(/\{ key: '(\w+)', label:/g)) {
    assert.match(icon, new RegExp(`\\b${m[1]}: <`), `内置分类 ${m[1]} 没有配竖条图标`);
  }
});

test('厂商入口不跟主题色走:没运营图时用内置封面(渐变 + 图案),样式里不读主题变量', () => {
  const card = code('src/components/home/HomeVendorCard.tsx');
  assert.match(card, /vendor\.art\.from/, '厂商卡没有用内置封面');
  assert.match(card, /au-vend-art/, '厂商卡没有画封面图案');
  const css = read('src/app/globals.css');
  const vend = rule(css, '.au-vend');
  assert.doesNotMatch(vend, /--au-acc|--sk-c|--au-onacc/, '.au-vend 又读了主题色 —— PO 要求厂商入口不跟主题走');
  assert.doesNotMatch(rule(css, '.au-vend[data-img="false"]::after'), /--au-|--sk-/, '无图厂商卡的遮罩读了主题变量');
  // 注册表里每家真厂商(来源级的 elitehubz / inhouse 不会作为厂商卡出现)都配了封面
  const reg = regionFrom(read('src/app/games/providers.ts'), 'const PROVIDER_LABELS', '\n};', '厂商注册表');
  for (const line of reg.split('\n').filter((l) => /^\s{2}\w+: \{ label:/.test(l))) {
    const key = line.trim().split(':')[0];
    if (key === 'elitehubz' || key === 'inhouse') continue;
    assert.match(line, /art: \{ from: '#[0-9A-Fa-f]{6}', to: '#[0-9A-Fa-f]{6}', glyph: '/, `厂商 ${key} 没有配内置封面`);
  }
});

test('横滑行的内边距要给投影留够:不许把卡片投影裁成一块直角方框(PO 2026-09-20「卡片四周背景与主背景有边界」)', () => {
  // overflow-x:auto 会把 y 方向一并裁掉,卡片投影在容器边缘被切成矩形 —— 表现是每一行卡片后面衬着一块深一点的方框。
  // 而它只有看着才知道:typecheck / 单测 / E2E 都不会红。所以把「留白 ≥ 投影外扩量」和「两行同一套数」钉住。
  const css = read('src/app/globals.css');
  const pad = (sel: string) => {
    const r = rule(css, sel);
    const m = r.match(/padding:\s*(\d+)px (\d+)px (\d+)px;/);
    assert.ok(m, `${sel} 里没有 padding: 上 侧 下 三段写法(守卫锚点丢了)`);
    return { top: +m![1], side: +m![2], bottom: +m![3] };
  };
  const shelf = pad('.au-shelf');
  // 留白必须 ≥ 卡片投影的**真实**外扩量(从样式里读出来算,不写死一个数):`0 Ypx Bpx -Spx` → 下 Y+B−S、侧 B−S
  const extent = (sel: string) => {
    const m = rule(css, sel).match(/,?\s*0 (\d+)px (\d+)px -(\d+)px rgba/);
    assert.ok(m, `${sel} 里找不到 0 Y B -S rgba 形式的投影(守卫锚点丢了)`);
    return { bottom: +m![1] + +m![2] - +m![3], side: +m![2] - +m![3] };
  };
  for (const sel of ['.au-tile', '.au-vend']) {
    const e = extent(sel);
    assert.ok(shelf.bottom >= e.bottom, `横滑行下内边距 ${shelf.bottom}px < ${sel.split(',')[0]} 的投影下外扩 ${e.bottom}px:投影会在容器下沿被裁成一条直边`);
    assert.ok(shelf.side >= e.side, `横滑行侧内边距 ${shelf.side}px < ${sel.split(',')[0]} 的投影侧外扩 ${e.side}px:投影会被裁成竖直边`);
  }
  // 负外边距还版面位置:侧边不许超过手机页面侧留白(16px),否则整个页面能左右拖
  for (const sel of ['.au-shelf']) {
    const m = rule(css, sel).match(/margin:\s*(-?\d+)px (-?\d+)px (-?\d+)px;/);
    assert.ok(m, `${sel} 没有 margin 三段写法`);
    assert.ok(Math.abs(+m![2]) <= 16, `${sel} 的侧负外边距 ${m![2]}px 超过页面侧留白 16px,会撑出横向滚动条`);
  }
});

// ── PO 2026-09-20 第四批:厂商图有图不叠字 / 1MB / 按分类各传各的 / 领优惠不展示活动 ───────────────────

test('厂商图按分类各传各的:schema 唯一键带分类;上传与清除各自必须带 categoryId(POST / DELETE 各钉一条);后台每个厂商行都知道自己所在分类', () => {
  const schema = regionFrom(read('prisma/schema.prisma'), 'model TenantVendorImage {', '\n}\n', 'TenantVendorImage');
  assert.match(schema, /@@unique\(\[tenantId, categoryId, vendorKey\]\)/, 'TenantVendorImage 的唯一键没有带分类 —— 一家厂商只能有一张图,在一个分类传图会串到别的分类');
  assert.doesNotMatch(schema, /@@unique\(\[tenantId, vendorKey\]\)/, '又出现了不带分类的唯一键');
  const route = code('src/app/api/admin/game-vendors/image/route.ts');
  const post = regionFrom(route, 'export async function POST', 'export async function DELETE', '厂商图 POST');
  const del = regionFrom(route, 'export async function DELETE', null, '厂商图 DELETE');
  assert.match(post, /searchParams\.get\('categoryId'\)/, '厂商图 POST 没有取 categoryId');
  assert.match(post, /categoryOrNull\(/, '厂商图 POST 没有校验分类属于本租户');
  assert.match(del, /searchParams\.get\('categoryId'\)/, '厂商图 DELETE 没有取 categoryId');
  const ui = code('src/app/admin/games/GamesClient.tsx');
  assert.match(ui, /&categoryId=\$\{encodeURIComponent\(categoryId\)\}/, '后台上传 / 清除的请求没有带 categoryId');
  assert.match(ui, /<VendorRows categoryId=\{parentId\}/, '后台厂商行没有拿到自己所在的分类');
  assert.match(ui, /<VendorImageCell vendorKey=\{v\.id\} categoryId=\{categoryId\}/, '厂商图单元格没有拿到分类');
  // 首页楼层只取这个分类自己的图
  assert.match(code('src/lib/homePageSpec.ts'), /args\.tenantImages\[c\.id\] \?\? \{\}/, '首页楼层没有按分类取厂商图 —— 别的分类的图会串进来');
});

test('有租户厂商图时直接展示,不叠厂商名 / 款数 / 暗色遮罩;内置封面才叠', () => {
  const card = code('src/components/home/HomeVendorCard.tsx');
  const withImg = regionFrom(card, '{img ? (', ') : (', '有图分支');
  const noImg = regionFrom(card, ') : (', '</Link>', '内置封面分支');
  assert.match(withImg, /<img /, '有图分支里没有图');
  assert.doesNotMatch(withImg, /au-vend-nm|au-vend-c|vendor\.label \}|vendor\.count/, '有租户图时又叠了厂商名 / 款数 —— PO 要直接展示图');
  assert.match(noImg, /au-vend-nm/, '内置封面分支没有厂商名');
  assert.match(noImg, /au-vend-c/, '内置封面分支没有款数');
  assert.match(card, /data-img=\{img \? 'raw' : 'false'\}/, '有图的厂商卡没有标成 raw(会吃到暗色遮罩)');
  // raw 不许有任何遮罩规则;游戏卡(data-img="true")的遮罩不受影响
  assert.doesNotMatch(read('src/app/globals.css'), /\.au-vend\[data-img="raw"\]/, '样式里给 raw(租户图)加了规则 —— 应当什么都不叠');
  // 读屏:整张卡有名字与款数(图上没字了)
  assert.match(card, /aria-label=\{`\$\{vendor\.label\},\$\{vendor\.count\} 款`\}/, '厂商卡没有 aria-label(图上没字时读屏什么都读不到)');
});

test('厂商图上限 1MB(单源 VENDOR_IMG_MAX_KB),后台提示文案读同一个常量、并告诉运营图上要自带厂商名', async () => {
  const spec = await import('../src/lib/vendorImageSpec');
  assert.equal(spec.VENDOR_IMG_MAX_KB, 1024, '厂商图上限不是 1MB');
  const ui = code('src/app/admin/games/GamesClient.tsx');
  assert.match(ui, /≤\{VENDOR_IMG_MAX_KB \/ 1024\}MB/, '后台提示没有读 VENDOR_IMG_MAX_KB');
  assert.match(ui, /图上请自带厂商名/, '后台提示没有告诉运营图上要自带厂商名(有图时站点不再叠字)');
  assert.doesNotMatch(ui, /图上不要放厂商名/, '后台又说图上不要放厂商名 —— 与「有图不叠字」矛盾,运营做出来的图上会没有名字');
  assert.match(code('src/app/api/admin/game-vendors/image/route.ts'), /saveUploadedGameImage\(req, \{ maxKb: VENDOR_IMG_MAX_KB \}\)/, '上传口没有按 VENDOR_IMG_MAX_KB 收图');
});

// ── PO 2026-09-20 第五批:电脑栏间距 / 开奖号码一行(宫格去小字一条随宫格删除而退休)───────────────────────────────

test('电脑端横滑行右缘不外扩:楼层的右边要和 Banner 一样留出栏间距(不外扩的规则在 ≥1024px 媒体查询里,手机不受影响)', () => {
  const css = read('src/app/globals.css');
  assert.match(css, /@media \(min-width: 1024px\) \{\s*\.au-shelf \{ margin-right: 0; \}\s*\}/,
    '电脑端横滑行的右缘外扩没有收回 —— 右边的卡会探进栏间距、紧挨着右栏(PO 2026-09-20)');
  // 手机的外扩仍在(滑动时探出头是有意的)
  assert.match(rule(css, '.au-shelf'), /margin:\s*-?\d+px -\d+px -?\d+px;/, '.au-shelf 手机端的侧外扩没了');
});

// ── PO 2026-09-20 第六批:宫格与领优惠两端删除 · 手机再删余额卡与返水卡 · 手机开奖卡不带上期号码 ───────────────────

test('首页被删各块不许回来:宫格 / 领优惠 / 右栏 / 开奖卡 / 返水·VIP 卡 / 客服卡 / 待领行的组件、判定、样式与取数全部不在', () => {
  // 退休依据(守卫退休条款 ①):被断言的东西已不存在 —— 这条改成「不许回来」,并顺手钉住「没有消费方就不取」。
  // 勘误(2026-09-20 晚 PO 定):手机余额卡 / 分类卡片 / 四个按钮是**新设计**,不是把下面这些找回来 —— 所以「余额 / VIP / 客服开通标记」的读侧
  // 现在有了新的消费方,不再在禁取名单里;禁取的只剩确实没有消费方的那几类。
  // 勘误二(2026-09-21 NFGG):**`claim`(待领返水)与 `cells`(签到 / 推广 / 客服三格)回来了**,
  // 而且是设计稿里余额卡自带的两块 —— 它们各自的读侧(`rebateOverview` / `getCheckinStatus`)因此
  // 有了真实消费方,从禁取名单里去掉;`--au-hot` 红点色同理回来了。
  // 两个名字与 2026-09-20 删掉的那两块**同名但不是同一个东西**:
  //   · 老 `claim` 是首页上单独的一行「待领」,新 `claim` 是余额卡里那颗绿胶囊;
  //   · 老 `cells` 是首页上那个「非游戏宫格」,新 `cells` 是余额卡底部三格。
  // 所以下面按**组件文件 / 专用基元**禁,不再按字段名禁 —— 按名字禁会把新设计一起挡掉,
  // 而那正是「守卫钉的是措辞、不是事实」的形态。
  // 勘误(2026-09-23,演示面板 PRD §11,PO 当日批「按修订做」):**开奖卡只为演示「开奖版」回来了** ——
  // 原型「登录 2 · 开奖」那一版首页。正常玩家首页仍然没有它(2026-09-20 那条决定对他们照旧),
  // 所以这里不再一刀切地禁「开奖卡 / 六合彩读侧」,改成钉「**只在开奖版分支里**」:
  // 页面只在 `data.variant === 'lotto'` 那一支渲染它,读取层只在 `variant === 'lotto'` 时取(那一条在 `test/demoMode.test.ts` §11)。
  for (const f of ['HomeQuickGrid', 'HomePromoRail', 'HomeAccountCard', 'HomeRebateVipCard', 'HomeSupportCard']) {
    assert.ok(!existsSync(`src/components/home/${f}.tsx`), `${f} 组件又回来了`);
  }
  const page = code('src/app/page.tsx');
  assert.doesNotMatch(page, /HomeQuickGrid|HomePromoRail|HomeAccountCard|HomeRebateVipCard|HomeGuestRebateCard|HomeSupportCard|data\.(promoCards|rebateVip|guestRebate|supportEnabled)/,
    '首页又渲染了被删的块(宫格 / 领优惠 / 老余额卡 / 返水·VIP 卡 / 客服卡)');
  const lottoBranch = regionFrom(page, "{data.variant === 'lotto' && data.account ? (", ') : (', '首页开奖版分支');
  assert.match(lottoBranch, /<HomeLotteryCard /, '开奖版分支里没有开奖卡');
  assert.equal((page.match(/<HomeLotteryCard /g) ?? []).length, 1, '开奖卡在开奖版分支之外也渲染了 —— 正常玩家首页会出现它');
  assert.doesNotMatch(page, /<aside\b|au-aside/, '首页又出现了右栏(<aside> / au-aside)—— PO 2026-09-20:电脑首页右栏所有内容删除');
  assert.doesNotMatch(page, /lg:grid/, '首页外层又变回两栏网格(lg:grid)—— 电脑首页是单栏');
  const home = code('src/lib/homePage.ts');
  assert.doesNotMatch(home,
    /quickGridCells|promoRailCards|claimRowOf|lastDrawView|checkinSchedule|minigameEnabled|minigameMeta|referralEnabledFromConfig|memberBadges|getVipTiers|supportWidgetParams/,
    '首页读取层又在取被删块的原料(小游戏 / 角标 / VIP 档位)—— 没有消费方就不该取');
  // 只看 HomeData 接口本身的字段(`supportEnabled` 这个名字现在合法地出现在 quickLinks 的入参里,不能全文件扫)
  const dataShape = regionFrom(home, 'export interface HomeData {', '\n}', 'HomeData 接口');
  assert.doesNotMatch(dataShape, /\b(promoCards|rebateVip|guestRebate|supportEnabled)\b\s*[:;,]/, 'HomeData 里又出现了被删块的字段');
  const spec = code('src/lib/homePageSpec.ts');
  assert.doesNotMatch(spec, /quickGridCells|promoRailCards|QuickCell\b|HomePromoCard|HomePlayInput|claimRowOf|ClaimRow|lastDrawView|HomeLastDraw|HomeBall|HomeRebateVip/, '纯层又出现了被删块的判定 / 类型');
  const css = read('src/app/globals.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /\.au-(qcell|qic|qbadge|offer-row|offer|promo-pic|ball|aside)\b|--au-wave-[rgb]\b/, '样式里又出现了被删块的专用基元 / 令牌');
});

test('首页两端版面:电脑单栏(没有右栏),手机多出欢迎卡 / 余额卡 / 分类瓷砖 —— 各自装在 lg:hidden 的容器里;楼层两端都保留', () => {
  const page = code('src/app/page.tsx');
  const wrap = regionFrom(page, '<div className="contents lg:hidden">', '\n      </div>', '手机专属容器');
  // 逐块各钉一条(纪律 ②⁷):合成「至少一处」的话,漏掉其中一块(电脑上又冒出来)照样绿
  assert.match(wrap, /<HomeGuestCard/, '未登录欢迎卡不在手机专属容器里(电脑首页会多出一块)');
  assert.match(wrap, /<HomeBalanceCard/, '余额卡不在手机专属容器里(电脑首页会多出一块)');
  assert.match(wrap, /<HomeCategoryCards/, '分类瓷砖不在手机专属容器里(电脑首页会多出一块)');
  // 勘误(2026-09-21 NFGG):第四块「推广 / 客服 / VIP / 返水 四个圆形按钮」(`HomeQuickLinks`)整块退役 ——
  // 设计稿把「签到 / 推广 / 客服」并进了余额卡底部一行,VIP 与返水的门在底部 Tab「活动」与那颗待领胶囊上。
  // 组件文件已删,这里反向钉住它不许回来(否则下一个人看到余额卡里有三格、又照旧图补一排按钮 = 一屏两处)。
  assert.ok(!existsSync('src/components/home/HomeQuickLinks.tsx'), 'HomeQuickLinks 又回来了 —— 三格已在余额卡底部');
  const outside = page.replace(wrap, '');
  assert.doesNotMatch(outside, /<HomeGuestCard|<HomeBalanceCard|<HomeCategoryCards|<HomeQuickLinks/, '手机专属的块又渲染在容器外面了 —— 电脑首页会出现');
  // 主栏仍在:Banner + 公告 + 楼层(PO 2026-09-20 晚明确:底部楼层不删)
  for (const c of ['<BannerCarousel', '<AnnouncementBanner', '<HomeFloors']) assert.ok(outside.includes(c), `主栏丢了 ${c}`);
  // 顺序:Banner(1)→ 公告(2)→ 欢迎卡 / 余额卡(3)→ 分类瓷砖(4)→ 楼层(5),照设计稿 `pageHtml`
  // (设计稿是 banner → walletHtml → catsHtml → 虚拟楼层)。数字写死在 order-* 上,改一个别的要跟着改。
  // 欢迎卡与余额卡共用 order-3:它们是同一个位置的两种登录态,不会同时出现。
  const order = (c: string) => Number(new RegExp(`order-(\\d+)[^>]*>[^<]*(?:\\{[^}]*\\}\\s*)?<${c}`).exec(page)?.[1] ?? '-1');
  assert.ok(order('BannerCarousel') < order('HomeBalanceCard'), 'Banner 不在最上面 —— 设计稿是 Banner 先、余额卡后');
  assert.equal(order('HomeGuestCard'), order('HomeBalanceCard'), '欢迎卡与余额卡不在同一个位置 —— 它们是同一格的两种登录态');
  assert.ok(order('HomeBalanceCard') < order('HomeCategoryCards') && order('HomeCategoryCards') < order('HomeFloors'),
    '手机首页的块序不是「余额 → 分类瓷砖 → 楼层」');
});

test('手机余额卡(NFGG):余额 / 昨日返水 / 待领胶囊 / 底部三格 —— 各钉一条;金额全来自服务端字符串,组件不拼符号', () => {
  const bal = code('src/components/home/HomeBalanceCard.tsx');
  // 四块各钉一条(纪律 ②⁷):合成「至少有一处」的话,删掉其中一块照样绿,而玩家会少看到一整项
  assert.match(bal, /\{account\.balance\}/, '余额不是直接渲染服务端给的 account.balance');
  assert.match(bal, /\{account\.yesterdayRebate\}/, '没有「昨日返水」那一行');
  assert.match(bal, /account\.yesterdayRebate &&/, '「昨日返水」没有「没有就整行不渲染」的分支 —— 会写出 +$0.00');
  assert.match(bal, /claim && \(/, '没有「待领返水」胶囊,或者它没有「不到门槛就不渲染」的分支');
  assert.match(bal, /\{claim\.amount\}/, '待领胶囊没有显示金额');
  assert.match(bal, /cells\.map\(/, '余额卡底部没有那一行三格');
  assert.match(bal, /onClick=\{openSupport\}/, '客服那一格没接 openSupport —— 点了没反应');
  assert.match(bal, /c\.href\n?\s*\? <Link key=\{c\.id\} href=\{c\.href\}/, '有落点的那几格不是真链接');
  // 组件不拼 `$` 这一条**不在这里重写一遍**:`test/usdDisplayGuard.test.ts` 已经扫全部玩家端页面
  // (它的模板字符串剥离写得对,这里照抄一份反而会在嵌套模板上误报 —— 本轮实撞)。
  // 勘误(2026-09-21 NFGG):设计稿这张卡**没有存款 / 取款 / 明细三个圆钮**(底 Tab 中间那颗就是钱包),
  // 也没有小眼睛与刷新按钮。原来钉它们的四条随之退休(守卫退休条款 ①)。
  assert.doesNotMatch(bal, /ReloadOutlined|刷新余额|wallet:changed|router\.refresh|useRouter/, '余额卡又出现了刷新按钮 / 自己刷新余额的代码');
  const reader = code('src/lib/homePage.ts');
  assert.match(reader, /user \? block\('余额', \(\) => getUserBalance\(/, '余额只该在已登录时取,且包在 block() 里');
  assert.match(reader, /formatUsd\(fromMinorUnits\(balance, ACCOUNT_CURRENCY\)\)/, '余额不是 formatUsd(fromMinorUnits(...))出的 —— 玩家端美元只有一个口径');
  // 昨日返水与返水明细页**同一个函数**:改读 RebateSettlement 会更省,但冲正会减它而明细里那一行还在,两个数就对不上
  assert.match(reader, /rebateDayTotal\(\{ tenantId: tenant\.id, userId: user\.id, day: yesterdayKey/, '「昨日返水」不是走 rebateDayTotal(与返水明细同源)');
  assert.match(reader, /rebateDateKey\(new Date\(Date\.now\(\) - 24 \* 60 \* 60 \* 1000\), tz\)/, '「昨日」不是按租户时区算的');
  // 待领:不到门槛不给(点进去被拒的入口比没有更糟)
  assert.match(reader, /claim\.claimableCents >= claim\.minClaimCents/, '待领胶囊没有判领取门槛');
});

test('手机分类瓷砖:组件里没有任何分类名;底图是真实游戏封面,取不到才用分类渐变;84px 小块恒不用图', () => {
  const cards = code('src/components/home/HomeCategoryCards.tsx');
  assert.doesNotMatch(cards, /视讯|真人|电子|彩票|体育|捕鱼|棋牌|原创|加密指数/, '分类瓷砖组件里写死了分类名 —— 运营新建 / 改名的厅会对不上');
  assert.match(cards, /href=\{c\.href\}/, '瓷砖的落点不是数据里的 href');
  assert.match(cards, /\{halls\.count\} 个厅/, '区块头没有厅数');
  assert.match(cards, /halls\.total\.toLocaleString/, '区块头没有「全部 N 款」');
  // 底图:有图用图,没图用分类渐变。两个分支各钉一条 —— 合成一条的话删掉兜底分支(没封面的厅变成黑块)照样绿
  assert.match(cards, /backgroundImage: `url\("\$\{c\.coverUrl\}"\)`/, '有封面时没有把它铺成底图');
  assert.match(cards, /background: floorGrad\(c\.iconKey, 150\)/, '没封面时没有回落到分类渐变');
  assert.match(cards, /data-img=\{img\}/, '瓷砖没有把「有没有图」写到 DOM 上 —— 暗渐变遮罩与光斑装饰靠它分岔');
  // 84px 小块恒不用图(图缩到这个尺寸只剩一团色块,四块并排糊成一片)——判定在纯层,组件照着渲染
  assert.match(code('src/lib/homePageSpec.ts'), /coverUrl: sz === 'small' \? null : f\.coverUrl/, '小块又吃 coverUrl 了');
  // 渐变色表不在首页链里(首页不许出现字面色值),住在 lobby/FloorArt
  assert.ok(existsSync('src/components/lobby/FloorArt.ts'), '分类渐变色表不在 lobby/FloorArt');
  assert.match(cards, /import \{ floorGrad \} from '@\/components\/lobby\/FloorArt'/, '分类瓷砖没有用共享的 floorGrad');
  // 封面口径在纯层且**按热度挑**:随便挑一张的话大卡的脸可能是一款没人玩的冷门游戏
  const spec = code('src/lib/homePageSpec.ts');
  assert.match(spec, /export function coverOf/, '封面判定不在纯层');
  assert.match(spec, /hotRank\.get\(g\.code\) \?\? Number\.POSITIVE_INFINITY/, '封面不是按热度名次挑的');
  assert.match(spec, /!g\.maskLabel/, '遮罩中的游戏(维护 / 疑似退市)也能当门面 —— 与热门榜不收它同一条理由');
  // 勘误(2026-09-21 NFGG):线稿插画 `CategoryArt` 随瓷砖改版退役(PO:不能继续用不相关占位插画),
  // 原来钉它的三条(每个内置 key 都要有插画 / 通用兜底 / 插画不写字面色值)随之退休(守卫退休条款 ①)。
  assert.ok(!existsSync('src/components/home/CategoryArt.tsx'), 'CategoryArt 又回来了 —— 瓷砖底图现在是真实游戏封面');
});

test('手机欢迎卡(NFGG 第 3 版):礼盒插画 + 渐变大数字 + 兜底话术 + 主次两颗按钮 + 返水横幅随租户开关 —— 逐块各钉一条', () => {
  // 设计稿 `docs/prototypes/2026-09-21-nfgg-h5-index.html` 的 `walletHtml` 默认值是 `gv:'3'`(第 3 版)。
  // 勘误(2026-09-22):首页那一批照原型重画时漏了这一版,落地成了更早的简版卡,PO 实机比对才发现 ——
  // 所以这里按**块**钉,合成「至少有一处」的话,下一次漏掉其中一块照样绿。
  const guest = code('src/components/home/HomeGuest.tsx');
  assert.match(guest, /nfgg-home-guest-art/, '欢迎卡没有礼盒插画那一槽');
  // 插画住在首页链**外面**(`lobby/GiftArt`),与游戏封面渐变同一个先例:
  // 它的金红配色是内容、不跟三档配色走,而首页那条「不许出现字面色值」的守卫因此不用开豁免口子。
  assert.match(guest, /import \{ GiftArt \} from '@\/components\/lobby\/GiftArt'/, '欢迎卡没有用共享的礼盒插画');
  assert.ok(existsSync('src/components/lobby/GiftArt.tsx'), '礼盒插画文件不在 lobby/GiftArt —— 放回首页链里会逼着下一个人给字面色值开豁免');
  assert.doesNotMatch(read('src/components/lobby/GiftArt.tsx'), /<text\b/, '礼盒插画里写了字 —— 插画不许带文案(换语言时要重做图)');
  assert.match(guest, /nfgg-home-guest-number/, '没有渐变大数字 —— 这一屏唯一要被记住的东西');
  assert.match(guest, /nfgg-home-guest-plain/, '没有「没有真数字时」的兜底话术分支');
  assert.match(guest, /headline\.kind === 'promo' && !!headline\.big/, '大数字没有「运营真配了充值活动才出现」的闸 —— 会画出一个空数字');
  // 主按钮吃满、登录退成次级:两颗等宽按钮等于没有主次,转化最忌这个
  assert.match(guest, /nfgg-home-guest-primary[\s\S]*?openAuth\('register'\)/, '主按钮不是注册');
  assert.match(guest, /nfgg-home-guest-login[\s\S]*?openAuth\('login'\)/, '次级入口不是「已有账号」登录');
  // 返水横幅:关着返水的站点摆这一条,等于向没注册的人承诺一件这里没有的事
  assert.match(guest, /rebateEnabled && \(/, '返水横幅没有「租户关了返水就整条不渲染」的闸');
  assert.match(guest, /nfgg-home-guest-strip/, '返水横幅不在卡底(设计稿把它压成卡底一条,不是一张独立的卡)');
  // 开关与已登录那颗「待领返水」胶囊同源 —— 各判一次的形态是「未登录说有返水、登录后一分没有」
  const home = code('src/lib/homePage.ts');
  assert.match(home, /rebateEnabled: rebateEnabledOf\(tenant\.config \?\? null\)/, '返水横幅的开关不是读 rebateEnabledOf —— 与待领胶囊会两套口径');
  assert.match(code('src/app/page.tsx'), /<HomeGuestCard headline=\{data\.guest\} rebateEnabled=\{data\.rebateEnabled\}/, '首页没把返水开关传给欢迎卡(横幅会恒不渲染)');
});
