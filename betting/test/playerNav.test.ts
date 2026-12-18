import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// 玩家端导航骨架(2026-07-25 亚洲版改版 · 阶段 1)的守卫。
//
// 这次改版**整个删掉了桌面左侧栏**,它原来承载 8 个导航项 + 4 个底部元素。
// 导航重构最容易出的事不是布局丑,而是**某个入口在搬家途中没人接**:
// 玩家发现不了自己少了什么,只有客服工单会慢慢变多。所以这里逐条钉住去向。
//
// 另一条守卫来自这次改版顺手查出的真缺陷:六合彩注单栏写着 `var(--au-rail)`,
// 而这个令牌**从来不存在**(侧栏用的是 --au-rail-w 宽度变量)。未定义的 var()
// 让整条 background 声明失效,注单栏一直是全透明的。CSS 不报错、typecheck 看不见
// 字符串、单测也不看样式 —— 只有实机才发现。故按「数同类」把整类钉住:
// **玩家端引用的每一个 --au-* 令牌,都必须在 globals.css 里定义过。**

const SRC = 'src';

function sh(cmd: string): string {
  return execSync(cmd, { encoding: 'utf8', shell: '/bin/bash' }).trim();
}

/**
 * 去掉注释,避免「注释里提了一嘴」被当成真实现(本项目踩过三次的守卫空转形态)。
 * **块注释必须整块剥掉、不能只按行首判断** —— 多行 `{/* … *\/}` 的第 2 行不以注释符开头,
 * 按行过滤会把它当代码,于是一句解释"这个东西已经删了"的注释反而让删除守卫红。
 */
function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '') // JSX 块注释
    .replace(/\/\*[\s\S]*?\*\//g, '')           // JS 块注释
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))  // 行注释
    .join('\n');
}

/** 优惠中心的唯一导航表(2026-09-11)。 */
const PROMO_ROUTES = 'src/components/aurora/promoRoutes.ts';

// 新 chrome 的构成文件。任一被改名/删除,下面的断言会因为读不到文件直接红。
const CHROME = {
  topBar: 'src/components/aurora/TopBar.tsx',
  userMenu: 'src/components/aurora/UserMenu.tsx',
  categoryBar: 'src/components/aurora/CategoryBarClient.tsx',
  categoryBarServer: 'src/components/aurora/CategoryBar.tsx',
  walletActions: 'src/components/aurora/WalletActions.tsx',
  balance: 'src/components/aurora/BalanceCapsule.tsx',
  mobileTab: 'src/components/aurora/MobileTabBarClient.tsx',
  layout: 'src/app/layout.tsx',
};

// 旧左侧栏的 12 个元素 → 改版后各自落在哪。判据写成「哪个文件里必须出现什么」。
const OLD_RAIL_ENTRIES: { was: string; needle: string; files: string[] }[] = [
  { was: '大厅', needle: 'href="/"', files: [CHROME.categoryBar] },
  // 「游戏」→ `/games`。**2026-08-16 桌面落点被用户删掉**(顶栏「全部游戏」那一项),
  // 所以这条只剩移动端底部 Tab 一个落点。**桌面端从此没有任何入口指向 `/games`** ——
  // 桌面玩家只能逐个分厅进(顶栏品类段),看不到「全部」这一档。
  // 这是拍板的取舍,不是漏做;判据跟着现实走,别为了让守卫绿而假装桌面还有。
  { was: '游戏(移动)', needle: 'href="/games"', files: [CHROME.mobileTab] },
  { was: '六合彩', needle: '/games/category/', files: [CHROME.categoryBar] }, // 归入彩票厅,厅由数据生成
  // 「优惠/活动」2026-07-26 从行一移到品类条右端(2026-08-16 品类条并回行一,
  // 它仍归品类条这个文件管,只是钉在可滚区之外)。**桌面与移动分开钉** ——
  // 原来写成 `files: [品类条, 底部Tab]` + 任一命中即通过,结果把桌面那个删掉、
  // 移动端还在,守卫照样绿(证伪时实测)。「至少有一个入口」不等于「每种屏宽都有入口」:
  // 桌面玩家会永久失去这个入口,而测试全绿。判据:一个入口在几种形态下各自存在,
  // 就要拆成几条断言,别用 some 合并。
  { was: '活动(桌面)', needle: '/promotions', files: [CHROME.categoryBar] },
  { was: '活动(移动)', needle: '/promotions', files: [CHROME.mobileTab] },
  // VIP / 返水 / 奖金(与签到)2026-09-11 起落在**优惠中心的导航表**(PRD D-5),原来钉的是
  // 头像菜单 —— 那三项已从头像菜单删除(顶栏「优惠」就在旁边,再列是一屏两处)。
  // 导航表只有一份,桌面竖栏与移动横排都从它渲染;「外框真的被渲染」由 promoHub.test 钉。
  { was: 'VIP', needle: "'/vip'", files: [PROMO_ROUTES] },
  { was: '返水', needle: "'/rebate'", files: [PROMO_ROUTES] },
  { was: '奖金', needle: "'/bonus'", files: [PROMO_ROUTES] },
  { was: '签到', needle: "'/checkin'", files: [PROMO_ROUTES] },
  { was: '推广', needle: "'/referral'", files: [CHROME.userMenu] },
  // 钉的是**落点**不是机制:阶段 2 把存款做成了独立页,顶栏按钮从 `openWallet('deposit')`
  // 改成跳 `/wallet/deposit`(2026-07-26 补接线)。守卫原来钉着弹窗调用,属于「钉了实现细节」——
  // 实现一换就红,而玩家其实一直点得到。判据:钉玩家到得了哪儿,别钉用什么方式到。
  { was: '底部充值圆钮', needle: '/wallet/deposit', files: [CHROME.walletActions] },
  { was: '钱包(桌面余额胶囊)', needle: 'href="/wallet"', files: [CHROME.balance] },
  // 2026-07-27:移动端「钱包」Tab 从 `/wallet`(那一页现在只剩交易记录)改指**钱包页**
  // `/wallet/deposit` —— 玩家点「钱包」要看到自己的钱,不是一堆流水。
  // 钉的仍是落点:进去必须是钱包这一档。
  { was: '钱包(移动 Tab)', needle: 'href="/wallet/deposit"', files: [CHROME.mobileTab] },
  // 交易记录在移动端的落点因此变成 `/account` 的分组列表(它与桌面左菜单同源)——
  // 顶栏头像下拉在个人中心页面不渲染,不能算移动端的保底。
  { was: '交易记录(移动)', needle: "'/wallet'", files: ['src/components/aurora/MemberMenu.tsx'] },
  { was: '底部头像 / 用户卡', needle: 'UserMenu', files: [CHROME.topBar] },
  { was: '展开态「余额+充值」合并卡', needle: 'WalletActions', files: [CHROME.topBar] },
];

test('旧左侧栏的每一个入口都还有落点', () => {
  // 前置断言:文件真读到了(不是全空导致「零缺失」式通过)。
  for (const [name, path] of Object.entries(CHROME)) {
    assert.ok(codeOf(path).length > 200, `${name}(${path})读不到或内容过短,守卫会空转`);
  }

  const lost: string[] = [];
  for (const e of OLD_RAIL_ENTRIES) {
    const hit = e.files.some((f) => codeOf(f).includes(e.needle));
    if (!hit) lost.push(`${e.was}(找不到 ${e.needle})`);
  }
  assert.deepEqual(lost, [],
    `这些旧侧栏入口在改版后无处可去,玩家将永久够不着:${lost.join(' · ')}`);
});

test('品类必须长在顶栏那一行里,而且只渲染一次', () => {
  // 2026-08-16 用户定:品类条从独立的一行**并进顶栏行一**。
  // 这条钉的是**落点**,两个方向都会静默出事,typecheck 与其余单测都不会响:
  //  · `TopBar` 不渲染它 → 桌面端永久没有换厅入口。而上面那条「旧侧栏入口都还有落点」
  //    **照样绿** —— 它看的是 `CategoryBarClient.tsx` 里有没有那几个 href,
  //    文件在、组件没人渲染,正是「能力消失」的形态(与后台拆页纪律同一条)。
  //  · `layout` 里那行没删干净 → 顶栏里一排厅、下面又一排厅,两排一模一样。
  const top = codeOf(CHROME.topBar);
  assert.match(top, /<CategoryBar\s*\/>/, '顶栏没有渲染品类 —— 桌面端换厅入口归零(而入口守卫仍绿)');
  assert.match(top, /from '\.\/CategoryBar'/, '顶栏没有 import CategoryBar —— 上面那条会被同名字符串骗过');

  const layout = codeOf(CHROME.layout);
  assert.ok(!/<CategoryBar\s*\/>/.test(layout),
    'layout 里又渲染了一次品类 —— 顶栏里一排、下面再一排,同一屏把分类讲了两遍');
});

test('品类段放不下要横滑,「活动」不许跟着滚走', () => {
  // 两条都是 2026-08-15 实机撞过的形态,合进顶栏之后风险只增不减:
  // 账户区**登录后**从约 170px 涨到约 350px(1280 实测),厅一多就必然放不下。
  //  ① `overflow-hidden` 是**静默裁切** —— 当时「优惠」被裁成一个「优」字,不报错;
  //  ② 「活动」若留在可滚区里,厅一多就被滚出视野,而玩家根本不知道那里还有东西。
  const cat = codeOf(CHROME.categoryBar);
  const nav = regionFrom(cat, '<nav', '</nav>', '品类可滚区');
  assert.match(nav, /overflow-x-auto/, '品类段不再横滑 —— 放不下时要么裁掉要么把账户区挤出去');
  assert.ok(!/overflow-hidden/.test(nav), '品类段写了 overflow-hidden —— 放不下会被静默裁掉');
  assert.ok(!nav.includes('/promotions'),
    '「优惠」被放进了品类可滚区 —— 厅一多它就被滚出视野,玩家不知道那里还有东西');

  // 正向:它确实还在,只是在可滚区之外(否则上面那条负向断言可以靠「整个删掉」满足)。
  const after = cat.slice(cat.indexOf('</nav>'));
  assert.match(after, /href="\/promotions"/, '「优惠」入口不见了 —— 桌面端进不去优惠中心');
});

test('lobby:search 仍零发射方(搜索入口在游戏厅页内,不走这条事件);监听方清单必须写在这里', () => {
  // ── 2026-09-03 更新:搜索**已经回来了,但不在顶栏** ────────────────────────────
  // 用户当日拍板:入口只放在游戏厅页内(网格上方一行输入框),结果沿用事件时代的呈现
  // (地址不变、刷新即丢)。而那个输入框**就长在 `HallBrowser` 自己身上、直接改 state**,
  // 所以它不发 `lobby:search` —— 这条事件因此**仍然零发射方**。
  //
  // ⚠️ 别把「零发射方」再读成「搜索不可达」(那是 2026-08-16 到 09-03 之间的状态)。
  // 玩家搜得到,入口那三条接线钉在 `test/gameHall.test.ts`(输入框 → 防抖 → 取数)。
  // 本条现在钉的是另一件事:**有没有人又加了一个全站级的搜索入口**。
  //
  // 2026-08-16 原始决定与它的理由保留在这里:顶栏搜索按钮**两端都删**,腾出的约 40px
  // 给了品类段与 16px 字号;删掉的是入口,底层由用户拍板留着(「暂时只是删除搜索入口,
  // 底层不用动」)—— 那句话正是今天能只加一个输入框就恢复搜索的原因。
  //
  //  · 发射方多了 → 有人加了全站级入口(顶栏/浮层)→ 这条红 → 回来复核:
  //    它与厅内那个输入框会不会在同一屏出现两次(「同一个入口不要在一屏里出现两次」),
  //    以及顶栏那 40px 的宽度预算(账户区登录后约 350px,品类段是唯一弹性段);
  //  · 监听方变了 → 有人删了/加了消费方 → 这条红 → 回来更新清单。
  //
  // 判据扫**当次的完整扫描面**(已跟踪 ∪ 未跟踪未忽略),不用 `git ls-files` ——
  // 新写的文件还没 add 时会整个漏掉(纪律 ②ᶻ″)。
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200, `扫描面只有 ${files.length} 个文件 —— 塌了,守卫会空转`);

  const emitters: string[] = [];
  const listeners: string[] = [];
  for (const f of files) {
    const src = codeOf(f);
    if (/dispatchEvent\([\s\S]{0,80}?['"]lobby:search['"]/.test(src)) emitters.push(f);
    if (/addEventListener\(\s*['"]lobby:search['"]/.test(src)) listeners.push(f);
  }

  assert.deepEqual(emitters, [],
    `\`lobby:search\` 有发射方了(${emitters.join(' · ')})—— 多半是有人加了**全站级**搜索入口。` +
    '请一并复核:它与游戏厅页内那个输入框会不会在同一屏出现两次、顶栏宽度预算还够不够、' +
    'design-system 的组件表要不要改回、这条守卫要不要重写');

  // 监听方按**完整清单**钉,不是「至少有一个」:某个消费方被删掉时也要有人知道
  // (纪律 ②⁷ —— 一条断言盖多个落点,少一个照样绿)。
  assert.deepEqual(listeners.sort(), [
    'src/components/games/HallBrowser.tsx',   // /games 与厅内页的关键字过滤
    'src/components/lobby/LobbySections.tsx', // 旧首页楼层;首页改静态稿后本就无人渲染
  ], '`lobby:search` 的监听方清单变了 —— 更新这里,并确认它们现在是活的还是死的');
});

test('品类条由数据生成,不许硬编码分类名', () => {
  // 硬编码会让玩家点进一个空厅(该租户没上架这个品类),而且平台/租户自定义的
  // 新分类永远进不了导航。判据:分类的中文名只允许出现在 gameCategories.ts 的内置表里。
  const bar = codeOf(CHROME.categoryBar) + codeOf(CHROME.categoryBarServer);
  const banned = ['老虎机', '真人', '桌游', '快开', '彩票', '原创'];
  const found = banned.filter((b) => bar.includes(b));
  assert.deepEqual(found, [],
    `品类条里出现了写死的分类名:${found.join('、')} —— 厅必须由租户上架数据解析出来`);

  // 反向前置:内置分类表本身还在(否则上面这条是拿一个空概念在比)。
  const builtin = readFileSync('src/lib/gameCategories.ts', 'utf8');
  assert.ok(builtin.includes('BUILTIN_CATEGORIES'), '内置分类表不见了,品类条无从生成');
});

test('已删机制不留残骸:左侧栏 + 顶栏滚动收起', () => {
  // 删一个机制,除了删代码,还要把它在别处的名字一起清掉 —— 留着的引用会指向
  // 不存在的东西(比如 var(--au-rail) 那种静默失效),或者让下一个人以为它还在。
  //
  // 两批:
  //  · 桌面左侧栏(2026-07-25 亚洲版改版删除)
  //  · 顶栏行二/行三的**滚动收起**(2026-07-25 用户定:三行常驻,不收起)。
  //    那套机制连修四轮才稳(夹回误判 / 静默期误伤展开 / 逐帧改变文档高度 /
  //    max-height 空转),取消后判定逻辑、fixed 外壳、恒高占位、收起动画一并移除 ——
  //    留半套下来最糟:CSS 里挂着没人切换的收起态,看代码的人会以为它还在工作。
  const dead = [
    'au-rail', 'au-rit', 'RailWallet', 'GlassRail', 'GlassTopBar', 'data-rail',
    'chromeScroll', 'au-chrome-collapsible', 'au-chrome-spacer', 'au-chrome-fixed',
    'au-chrome-rows', 'au-chrome-h', 'data-chrome-collapsed',
  ];
  const alive: string[] = [];
  for (const d of dead) {
    const out = sh(`grep -rl "${d}" ${SRC} 2>/dev/null || true`);
    // layout.tsx 允许在注释里说明「已删除」,故过滤注释后再判。
    const files = out ? out.split('\n').filter(Boolean) : [];
    for (const f of files) {
      if (codeOf(f).includes(d)) alive.push(`${d} @ ${f}`);
    }
  }
  assert.deepEqual(alive, [], `左侧栏残骸未清:${alive.join(' · ')}`);
});

test('玩家端用到的每个 --au-* 令牌都真的定义过', () => {
  // 2026-07-25 实测:六合彩注单栏写 var(--au-rail),该令牌不存在 → background
  // 整条声明失效、注单栏全透明。未定义的 var() 是**静默**的,没有任何报错。
  const css = readFileSync('src/app/globals.css', 'utf8');
  const defined = new Set(
    [...css.matchAll(/(--au-[a-z0-9-]+)\s*:/g)].map((m) => m[1]),
  );
  assert.ok(defined.size >= 20, `只解析出 ${defined.size} 个令牌定义,正则多半没匹配上 —— 守卫会空转`);

  const usedRaw = sh(`grep -rhoE "var\\(--au-[a-z0-9-]+" ${SRC} 2>/dev/null | sed 's/var(//' | sort -u || true`);
  const used = usedRaw ? usedRaw.split('\n').filter(Boolean) : [];
  assert.ok(used.length >= 20, `只扫到 ${used.length} 处令牌引用,grep 多半没匹配上 —— 守卫会空转`);

  const undef = used.filter((u) => !defined.has(u));
  assert.deepEqual(undef, [],
    `这些令牌被引用但从未定义,var() 会让整条 CSS 声明静默失效:${undef.join(', ')}`);
});

test('三方游戏详情页的游戏头不展示来源,也不许写死厂商名', () => {
  // 2026-07-29 实机发现:该页把厂商名写死成 'Pragmatic Play',加密指数的游戏顶着 PP 的名字,
  // 当时改成走 PROVIDER_LABELS 注册表。勘误(2026-09-14 PO 定):游戏头副标题整段不再展示来源
  // (如「EliteHubz(聚合)」),所以这里改钉「不出现」—— 写死与走注册表两种写法都不许回来。
  const src = readFileSync('src/app/games/launch/[code]/page.tsx', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(src, /const sub = \[/, '扫不到游戏头副标题 —— 下面的反向断言会空转');
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop 第 4 条):电脑端头部显示厂商名;手机仍不显示。
  // 于是「整页不许出现 providerLabel(」改成按落点钉:
  //  · 手机那半(原判据,不动):副标题 `sub` / `mobileSub` 里不带来源 —— `sub` 那一行只由分类 · 返水 · 打码拼成;
  //  · 电脑那半:厂商名只许经 `pc={{ vendor: … }}` 交给游戏头(它只在 ≥1024px 渲染),不许进 `sub`。
  const subLine = /const sub = \[([^\]]*)\]/.exec(src)?.[1] ?? '';
  assert.equal(subLine.replace(/\s/g, ''), 'cat.label,vipTag,wagerTag', `副标题又拼进了别的东西(${subLine})—— 手机头部不许展示来源`);
  assert.match(src, /mobileSub=\{sub\}/, '手机副标题不再是那条不带来源的 `sub`');
  const hAt = src.indexOf('<GameHeader');
  assert.ok(hAt >= 0, '扫不到 <GameHeader —— 下面的反向断言会空转');
  const header = src.slice(hAt, src.indexOf('\n      />', hAt));
  // 勘误(2026-09-23,PO 定电脑端严格照原型):原来钉 `pc={{ vendor: pcVendor }}` 整段,电脑端图标方块要按游戏代码画 emoji,多了 `code`;改为只钉厂商名那一项。
  assert.match(header, /pc=\{\{ vendor: pcVendor[,}]/, '电脑端游戏头没有拿到厂商名(PO 2026-09-23 第 4 条)');
  assert.doesNotMatch(header.replace(/pc=\{\{ vendor: pcVendor(?:, code: game\.code)? \}\}/, ''), /pcVendor|providerLabel\(|vendorName/, '厂商名进了游戏头的手机那半(sub / mobileSub / chips)');
  assert.ok(!/Pragmatic Play|加密指数|EliteHubz/.test(src), '页面里又出现了写死的厂商名');
});

test('三方游戏页的余额必须轮询 —— **两个落点各钉一条**(跨源 iframe 里其余通道全够不着)', () => {
  // 2026-07-29 实机:玩家在三方游戏里连下 32 注,顶栏余额纹丝不动。
  // 三条既有通道对真三方全部失效 —— wallet:changed 只有我方页面发;postMessage 是我方
  // 自定义协议、真游戏方不会发;焦点从没离开过窗口。错的余额比不显示更糟(玩家会信它)。
  //
  // ⚠️ **这条守卫 2026-08-17 前是假的**:它只钉了 `BalanceCapsule` 这个**文件**。
  // 而 07-30(加轮询的**次日**)下注页全沉浸、顶栏整体隐藏,余额改由页内 `GameWallet` 承接 ——
  // 轮询留在了一个**在这一页根本不渲染**的组件里,守卫照样全绿,玩家看到的数字从进游戏起就冻住。
  // cryptogame 演示环境实机复现(投球扣了钱、数字不动)。
  // 判据改成:**玩家可能看到余额的每一处,都要自己会轮询** —— 合并成「至少有一处」
  // 正是上一次漏掉的形态。
  const strip = (f: string) => readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

  // 判定与间隔只有一份 —— 两处各写一个数的形态是「改了一处,另一处还按老间隔轮询」。
  const routes = strip('src/components/aurora/gameRoutes.ts');
  assert.match(routes, /PROVIDER_GAME_PREFIX\s*=\s*'\/games\/launch\//,
    '三方游戏页前缀改了或没了 —— 轮询会挂在错误的路由上(或永不触发)');
  assert.match(routes, /export function needsBalancePoll/, '轮询判定不在单源里,两个落点会各判一次');
  assert.match(routes, /PROVIDER_POLL_MS\s*=\s*\d/, '轮询间隔不在单源里');

  for (const f of ['src/components/aurora/BalanceCapsule.tsx', 'src/components/games/GameWallet.tsx']) {
    const src = strip(f);
    assert.match(src, /needsBalancePoll\(/, `${f} 没用共享判定 —— 它显示的余额可能永不刷新`);
    assert.match(src, /setInterval\(/, `${f} 没有轮询 —— 玩家在这一页看到的余额会冻在进游戏那一刻`);
    assert.match(src, /PROVIDER_POLL_MS/, `${f} 自己写了轮询间隔,没走单源`);
    assert.match(src, /return \(\) => clearInterval\(/, `${f} 定时器没清理 —— 离开游戏页后留下后台空转`);
    assert.match(src, /document\.hidden/, `${f} 标签页隐藏时仍在拉,纯属浪费`);
    assert.match(src, /cache: 'no-store'/, `${f} 轮询没禁缓存 —— 拿到浏览器缓存的旧余额,表现与没刷新一模一样`);
  }

  // 下注沉浸页真的渲染了 GameWallet —— 否则上面那圈断言守的是一个没人用的组件。
  assert.match(readFileSync('src/app/games/launch/[code]/page.tsx', 'utf8'), /<GameWallet/,
    '三方启动页没有渲染 GameWallet —— 顶栏在这一页是隐藏的,玩家将完全看不到余额');
});

// ── 2026-07-30:租户「游戏上架」页的分类筛选 ──────────────────────────────────
// 这个筛选最容易悄悄坏的方式是**把分类名写死**:运营新建的私有分类就永远筛不到,
// 而页面看起来一切正常(下拉有东西、表格有行)。所以钉两条:
//   ① 选项从行数据生成(不许出现字面分类名);
//   ② 筛的是**三层解析后的 categoryId**,不是「租户是否覆盖过」那个字段 ——
//      按覆盖值筛会把所有跟随平台的游戏错误地归成一类,实测数据里那是绝大多数。
test('游戏上架页分类筛选:选项数据驱动 + 按解析后的分类筛', () => {
  const f = 'src/app/admin/games/GamesClient.tsx';
  const s = readFileSync(f, 'utf8');
  assert.ok(s.includes('catOptions'), '分类筛选没了 —— 游戏一多,运营只能翻整页找');

  // ① 负向:不许把内置分类名写进这个组件(选项必须由数据生成)
  const code = s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  for (const name of ['老虎机', '真人', '桌游', '快开', '彩票']) {
    assert.ok(!code.includes(`'${name}'`) && !code.includes(`"${name}"`),
      `组件里写死了分类名「${name}」—— 运营新建的私有分类将永远筛不到`);
  }

  // ② 2026-08-14 服务端分页之后,**筛选与计数都搬到了服务端**,守卫跟着换落点:
  //    选项来自分类注册表,计数来自服务端(按全集算)。
  assert.match(code, /categories\]?\s*\.sort|\[\.\.\.categories\]/,
    '分类选项不再来自分类注册表 —— 就是写死的前兆');
  assert.match(code, /view\.counts\[c\.id\]/,
    '计数不再用服务端给的数 —— 拿当前这一页去数会写成「老虎机(20)」而实际 257 款');
  const spec = readFileSync('src/lib/adminGameListSpec.ts', 'utf8');
  assert.match(spec, /\(g\.categoryId \?\? ''\) !== cat/,
    '服务端筛选不再按解析后的 categoryId —— 按覆盖值筛会把「跟随平台」的游戏全归成一类');

  // ③ 分页必须是**服务端**的:两张**游戏表**都不许再 pagination={false}(1025 行一次全渲染)。
  //
  // ⚠️ **判据只能盯游戏表,不能扫整个文件**(2026-08-27 收窄):同一文件里还有一张
  // 分类表(7 行),它**本来就该** `pagination={false}` —— 给 7 行加分页器是纯噪声。
  // 原来那条按全文件扫,加完分类表当场红在一段完全正确的代码上,
  // 而「红在正确代码上的守卫最终会被人关掉」(纪律 ②ˣ:匹配写法不是事实)。
  for (const t of ['CatalogGame', 'TenantGame']) {
    // 2026-09-06 起列表页的表格是 `<AdminTable`(ProTable 底座),锚点跟着改。
    const i = code.indexOf(`<AdminTable<${t}>`);
    assert.ok(i > 0, `没扫到 <AdminTable<${t}>> —— 守卫在空转`);
    const el = code.slice(i, code.indexOf('/>', i));
    assert.doesNotMatch(el, /pagination=\{false\}/,
      `${t} 那张表又回到一次全渲染 —— 千款游戏时布局要 186ms,而运营一屏只看得下十几行`);
    assert.match(el, /pagination=\{pager\}/, `${t} 那张表没用服务端分页器`);
  }
  assert.match(code, /total: view\.total/,
    '分页器的 total 不是命中总数 —— 服务端分页时它一旦写成本页行数,就只会显示一页');
});

test('**要整份游戏目录必须显式说 `all=1`** —— 漏了会静默只剩一页', () => {
  // 2026-08-14:`/api/admin/games` 改成**默认分页**(千款时后台原来一次渲染 1025 行)。
  // 默认给全量的话,将来新加的调用方忘了传分页参数就会静默拉走一千多行,没人会发现;
  // 反过来,忘了传 `all=1` 的「选择器」会静默只剩 20 个选项 —— 运营只会以为「怎么找不到那款」。
  // 两个方向都得钉:接口那边默认分页,这边的选择器必须显式要全量。
  const api = readFileSync('src/app/api/admin/games/route.ts', 'utf8');
  assert.match(api, /sp\.get\('all'\) === '1'/, '接口不再支持显式取全量 —— 选择器会缺选项');
  assert.match(api, /adminGamePage\(/, '接口不再默认分页 —— 又回到一次拉走整份目录');

  // ⚠️ **消费方 2026-09-08 换了一个**(战役 T12):原来钉的是旧页「逐游戏配置面」那个
  // 下拉,而那一页的编辑面已随 PRD D-3 取消经验比例整个摘掉。同样需要全量目录的消费方
  // 还有三个(场馆 / 返水规则 / 打码贡献),**逐个钉**——合成「至少有一处」的话,
  // 删掉其中一个照样绿,而那一页的下拉就静默只剩一页选项(纪律 ②⁷)。
  for (const f of [
    'src/app/admin/venues/VenuesClient.tsx',
    'src/app/admin/rebate-rules/RebateRulesClient.tsx',
    'src/app/admin/wager-rules/WagerRulesClient.tsx',
  ]) {
    assert.match(readFileSync(f, 'utf8'), /\/api\/admin\/games\?all=1/,
      `${f} 没有显式要全量 —— 那个选择器会静默只剩一页的选项,而运营只会以为平台没有那款游戏`);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// 游戏页全沉浸(2026-07-30 用户拍板:方案 A)
// ══════════════════════════════════════════════════════════════════════════

test('下注沉浸判定:下注页命中,浏览页绝不命中', async () => {
  const { isBettingPath } = await import('../src/components/aurora/gameRoutes');
  // 下注页:自研详情 + 三方启动
  assert.equal(isBettingPath('/games/dice'), true, '自研游戏详情是下注页');
  assert.equal(isBettingPath('/games/launch/cg%3Asanguo'), true, '三方启动页是下注页');
  // 浏览页:一个都不许命中 —— 命中即手机玩家失去底部导航 + 顶栏(2026-07-26 与 07-30 各伤过一次)
  assert.equal(isBettingPath('/games'), false, '大厅是浏览页');
  assert.equal(isBettingPath('/games/category/slots'), false, '厅内页是浏览页');
  assert.equal(isBettingPath('/games/provider/cryptogame'), false, '分厅页是浏览页(7-28 新增,旧判据漏掉的那个)');
  assert.equal(isBettingPath('/games/launch'), false, 'launch 目录本身不是页面');
  // 裸单段地址:单段正则会命中,全靠 BROWSE_SEGMENTS 挡 —— 这三个就是那个集合的承重用例
  // (2026-07-30 证伪实测:没有这三条时,从集合里删掉 'provider' 照样全绿)
  assert.equal(isBettingPath('/games/category'), false, '裸 /games/category 不是下注页');
  assert.equal(isBettingPath('/games/provider'), false, '裸 /games/provider 不是下注页');
  assert.equal(isBettingPath('/'), false);
});

test('沉浸判定必须单源:顶栏与底部 Tab 都消费 gameRoutes,不许各写一份', () => {
  const sticky = codeOf('src/components/aurora/StickyChrome.tsx');
  const tab = codeOf('src/components/aurora/MobileTabBarClient.tsx');
  assert.match(sticky, /isBettingPath\(pathname\)/, '顶栏没用单源判定');
  assert.match(tab, /isBettingPath\(pathname\)/, '底部 Tab 没用单源判定');
  // 手写前缀判断回潮 = 下一个新增浏览子路径又会漏(分厅页就是这么伤的)
  assert.ok(!/startsWith\('\/games\/'\)\s*&&\s*!/.test(tab), '底部 Tab 又在手写 /games/ 前缀判断');
});

test('游戏页顶栏:桌面仍然全隐藏;手机按 NFGG 恢复品牌顶栏 —— 两个方向各钉一条', () => {
  const s = codeOf('src/components/aurora/StickyChrome.tsx');
  const branch = s.slice(s.indexOf('if (isBettingPath(pathname))'));
  // 勘误(2026-09-21 NFGG,PO 2026-09-22 确认):2026-07-30 拍板的「下注页双端全沉浸」只剩桌面那一半。
  // 自研对局页与三方启动页在手机上**恢复品牌顶栏**(设计稿「自研游戏」「游戏启动页」都画着它);
  // 六合彩投注页不在这一档(它走自己的投注壳)。
  // 一边有一边没有是最容易写反的形态,所以两个方向各钉一条(纪律 ②⁷)。
  const nfgg = branch.slice(branch.indexOf('isNfggMobileGamePath'));
  const nfggCls = /className="([^"]+)"/.exec(nfgg)?.[1] ?? '';
  assert.match(nfggCls, /\blg:hidden\b/, '手机那一档没有限定成「只在手机」—— 桌面会跟着冒出顶栏,而那是 2026-07-30 明确拍掉的');
  assert.ok(!/\bhidden\b(?!\s*$)/.test(nfggCls.replace('lg:hidden', '')), '手机那一档把顶栏也藏了 —— 设计稿要求手机有品牌顶栏');

  // 其余下注页(六合彩)仍是双端隐藏:有 hidden、且没有任何 lg: 变体把它放回来。
  const rest = nfgg.slice(nfgg.indexOf('return <div'));
  const restRet = rest.slice(rest.indexOf('}') + 1);
  const restCls = /className="([^"]+)"/.exec(restRet)?.[1];
  assert.ok(restCls, '找不到沉浸分支的 className —— 守卫会空转');
  assert.match(restCls, /\bhidden\b/, '沉浸分支没有隐藏顶栏');
  assert.ok(!/\blg:/.test(restCls), '沉浸分支带了 lg: 变体 —— 桌面端仍会显示顶栏,与「全沉浸」不符');
});


test('沉浸后的刚需入口:游戏头有返回,钱包区有余额与充值(落点,不钉机制)', () => {
  // 顶栏藏掉后,玩家的「回大厅」「看余额」「充值」必须仍到得了 —— 各钉落点:
  const wallet = codeOf('src/components/games/GameWallet.tsx');
  assert.match(wallet, /openWallet\('deposit'\)/, '充值落点没了 —— 玩家在游戏里没钱只能退出去充');
  assert.match(wallet, /wallet:changed/, '余额不监听变化 —— 下注后头部余额是死的');
  const header = codeOf('src/components/games/GameHeader.tsx');
  assert.match(header, /aria-label="返回"/, '游戏头返回落点没了');
  // 两个游戏外壳都真的挂了钱包区(桌面移动同一组件,无需分形态钉)
  assert.match(codeOf('src/app/games/[game]/GamePlay.tsx'), /<GameWallet/, '自研游戏页没挂钱包区');
  assert.match(codeOf('src/app/games/launch/[code]/page.tsx'), /<GameWallet fullscreenTargetId="game-stage"/,
    'iframe 游戏页没挂钱包区或没接全屏目标');
  assert.match(codeOf('src/app/games/launch/[code]/page.tsx'), /id="game-stage"/, '全屏目标容器 id 没了');
});

// ── 顶栏账户区(2026-09-20,PO 两条)──────────────────────────────────────────

test('桌面顶栏没有昼夜切换按钮:每处 <ThemeToggle 都只在手机显示(桌面切明暗走换肤面板)', () => {
  const src = codeOf(CHROME.topBar);
  const uses = [...src.matchAll(/<ThemeToggle\s*\/>/g)];
  assert.ok(uses.length >= 1, '前置:顶栏里一颗 ThemeToggle 都没有了 —— 手机未登录访客也没有明暗入口(换肤面板在,但那是「演示」入口),请确认是有意的');
  for (const u of uses) {
    const before = src.slice(Math.max(0, u.index! - 60), u.index!);
    assert.match(before, /<span className="lg:hidden">\s*$/, '顶栏有一颗昼夜按钮没有包在 lg:hidden 里 —— 桌面顶栏又出现了昼夜切换(PO 2026-09-20 定删)');
  }
  assert.ok(!/hidden lg:inline-flex"><ThemeToggle/.test(src), '登录态的桌面昼夜按钮又回来了');
});

test('顶栏头像与其它元素同一水平线:用户菜单外层与按钮都是 flex(<img> 头像是行内元素,坐在基线上会比其它元素高 ~3px)', () => {
  const src = codeOf(CHROME.userMenu);
  assert.match(src, /<div className="relative flex shrink-0 items-center" ref=\{wrapRef\}>/, '用户菜单外层不是 flex items-center —— 头像会被行框基线顶高');
  const btn = regionFrom(src, 'aria-haspopup="menu"', '</button>', '用户菜单头像按钮');
  assert.match(btn, /className="flex shrink-0"/, '用户菜单头像按钮不是 flex —— <img> 头像仍在行内、被基线顶高');
});
