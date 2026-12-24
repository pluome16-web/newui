import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// 个人中心(2026-07-25 阶段 2)的守卫。
//
// 这一阶段的三个承重承诺,都属于**改坏了不会报错、只会悄悄错**的那类:
//  ① 13 个地址一个都不改(路由分组只是外壳);
//  ② 菜单各项与两个动作页,每一项都有真实页面(死链 = 点出 404);
//     (2026-09-11 起菜单 7 项:「优惠」组四项搬去了优惠中心,见 promoHub.test)
//  ③ 「我的数据」必须合三个注单来源(漏一个 = 数字静默变小)。
// 再加两条防重复实现的:存取款表单只有一份、角标不许自己重算口径。

function sh(cmd: string): string {
  return execSync(cmd, { encoding: 'utf8', shell: '/bin/bash' }).trim();
}

/** 去注释,避免「注释里提了一嘴」被当成真实现。 */
function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

// 阶段 2 之前就存在、必须原样保留的地址 + 本阶段新增的地址。
// **改这张表 = 改对外地址**,要连带确认租户后台配的 Banner 跳转链接。
//
// 2026-09-11 优惠中心(PRD `docs/prd/2026-09-11-promo-hub.md`):签到 / 返水 / VIP / 奖金
// 四页从 `(member)` 搬进新分组 `(promo)`,与活动页 `/promotions` 同组。**搬的是外壳,不是地址** ——
// 所以这条守卫从「只扫 (member)」改成「两个分组合起来扫」:原判定只扫一个分组,
// 搬家后会把「四个地址还在、只是换了外壳」误判成「地址丢了」。承诺本身一个字没改。
const EXPECTED_URLS = [
  '/account', '/account/profile', '/account/security',
  '/wallet', '/wallet/deposit', '/wallet/withdraw', '/wallet/addresses',
  '/bonus', '/rebate', '/rebate/detail', '/vip', '/checkin', '/referral', '/notifications',
  '/promotions',
  '/tasks', '/records', '/savings', '/credit',
].sort();

/** 优惠中心那一组的地址(五个原标签 + 一个子页 + 四个手机演示页)。与 `EXPECTED_URLS` 分开断言:搬错分组(比如签到留在个人中心)
 *  地址照样一字不差,合在一起判的话看不出来 —— 而那会让这一页没有优惠中心的标签栏。 */
// 2026-09-12:多了一个**不占标签位的子页** `/rebate/detail`(PRD `2026-09-12-rebate-detail-page.md`)。
// 它照样进这张清单 —— 这条守卫守的是「地址一字未改、路由分组不许进 URL」,与占不占标签位无关。
// 2026-09-19:两款小游戏的标签直达游戏页(`/minigames/<code>`,不在 `(promo)` 分组里),不进这张清单;
// 当天短暂存在过的「小游戏」列表页 `/minigames` 已删。
const PROMO_URLS = ['/promotions', '/checkin', '/rebate', '/rebate/detail', '/vip', '/bonus', '/tasks', '/records', '/savings', '/credit'].sort();

function urlsOfGroup(group: string): string[] {
  // 文件路径 → URL:去掉 src/app 前缀、(分组) 段与 /page.tsx
  return sh(`find "src/app/${group}" -name page.tsx | sort`).split('\n').filter(Boolean).map((f) => {
    const u = f.replace(/^src\/app/, '').replace(/\/page\.tsx$/, '').replace(/\/\([^)]+\)/g, '');
    return u === '' ? '/' : u;
  });
}

test('个人中心 + 优惠中心的玩家地址按原分组渲染:路由分组不许出现在 URL 里', () => {
  const member = urlsOfGroup('(member)');
  const promo = urlsOfGroup('(promo)');
  assert.ok(member.length >= 8 && promo.length >= 5,
    `只找到 ${member.length} + ${promo.length} 个页面,find 多半没匹配上 —— 守卫会空转`);

  const urls = [...member, ...promo].sort();
  assert.deepEqual(urls, EXPECTED_URLS,
    '个人中心 / 优惠中心的对外地址变了 —— 租户后台配的 Banner 跳转链接存在数据库里,改地址等于让运营逐条更新');
  assert.deepEqual(promo.sort(), PROMO_URLS,
    '优惠中心分组里的页面对不上 —— 放错分组的页面不会有优惠中心的外壳(标签栏 / 子页的返回箭头)');

  // 分组名绝不能泄进 URL(Next.js 的 (group) 语义,写错括号就会变成真实路径段)
  assert.deepEqual(urls.filter((u) => u.includes('(')), [], '分组名泄进了 URL');
});

test('菜单每一项都有真实页面,不许有死链', () => {
  const menu = codeOf('src/components/aurora/MemberMenu.tsx');
  const hrefs = [...menu.matchAll(/href:\s*'([^']+)'/g)].map((m) => m[1]);
  // 下限从 10 调到 6:「优惠」组四项 2026-09-11 搬去了优惠中心,菜单剩 7 项。
  // 下限变小不会掩盖菜单塌掉 —— 「那四个地址不在菜单里、推广还在」由 promoHub.test 单独钉。
  assert.ok(hrefs.length >= 6, `菜单只解析出 ${hrefs.length} 项,正则多半没匹配上 —— 守卫会空转`);

  const missing = hrefs.filter((h) => !EXPECTED_URLS.includes(h));
  assert.deepEqual(missing, [], `菜单指向了不存在的页面(点进去 404):${missing.join(', ')}`);

  // 存款/取款不占菜单位,但必须能从账户总览进 —— 否则这两个页面无人可达
  const overview = codeOf('src/app/(member)/account/page.tsx');
  for (const h of ['/wallet/deposit', '/wallet/withdraw']) {
    assert.ok(overview.includes(h), `账户总览没有 ${h} 的入口 —— 它不在菜单里,总览是唯一入口`);
  }
});

test('我的数据必须合三个游戏来源，并从充值账与有效投注统一口径取数', () => {
  // 自研写 GameRound,**三方游戏根本不写 GameRound、只写 ProviderTransaction**,
  // 六合彩写 LotteryBet。漏一源会让有效投注与净输赢静默变小。
  // 2026-10-03(PRD member-funds-and-ledger):「累计」那几格的钱改由共用核心 `memberMoneyTotals` 取
  // (后台资金汇总、风险画像同一份口径),三源聚合搬到了那个文件 —— **事实没变,位置变了**,守卫跟着走:
  // 扫两个文件的合集,另钉一条「playerStats 真的调了它」,否则接线断了这条也照样绿。
  assert.match(codeOf('src/lib/playerStats.ts'), /memberMoneyTotals\(tenant, userId, window\)/,
    '「我的数据·累计」没有走共用核心 memberMoneyTotals —— 玩家端与后台资金汇总会对不上');
  const stats = codeOf('src/lib/playerStats.ts') + '\n' + codeOf('src/lib/memberMoneyTotals.ts');
  for (const [model, why] of [
    ['gameRound', '自研游戏'],
    ['providerTransaction', '三方游戏(老虎机等)—— 它们不写 GameRound'],
    ['lotteryBet', '六合彩'],
  ] as const) {
    assert.ok(stats.includes(`prisma.${model}.`),
      `统计漏了${why}这一来源:数字会静默变小,不报错`);
  }
  assert.ok(stats.includes('effectiveTurnoverOf') && stats.includes('aggregateDailyTurnover'),
    '有效投注没有复用租户系数与日结汇总口径');
  // 2026-10-04:共用核心改成批量(`groupBy userId`),单个会员调批量版 —— 判据不变,只认两种写法。
  assert.match(stats, /prisma\.depositOrder\.(?:aggregate|groupBy)\([\s\S]{0,260}status: 'CREDITED'[\s\S]{0,100}creditedAt/,
    '充值没有按已入账状态和 creditedAt 统计');
});

test('我的数据按设计稿提供三周期、两张趋势图和准确明细表，不渲染设计说明', () => {
  // 勘误(2026-12-24,/v2 T01):三段周期的文案搬进 `lib/accountStatsView`(与 /v2 盈亏报表共用),两份拼起来查;组件必须真的引它。
  const card = codeOf('src/app/(member)/account/StatsCard.tsx') + codeOf('src/lib/accountStatsView.ts');
  assert.match(card, /STATS_TABS as TABS[\s\S]*from '@\/lib\/accountStatsView'/, '旧页没用共用的周期表');
  for (const marker of ['近 7 天', '近 30 天', '累计', '有效投注趋势', '净输赢趋势', '<table']) {
    assert.ok(card.includes(marker), `我的数据缺少设计稿元素：${marker}`);
  }
  assert.ok(card.includes('account-chart-cross') && card.includes('loss-hatch'),
    '趋势图缺少联动指示线或负值斜纹');
  assert.ok(!card.includes('图只给趋势'), '给开发者看的设计说明不应渲染到玩家页面');
});

test('存取款表单只有一份实现(弹窗与页面共用)', () => {
  const modal = codeOf('src/components/WalletModals.tsx');
  // 弹窗里不许再有表单字段 —— 有就是又写了一套
  for (const marker of ['<form', 'au-input', 'fetch(']) {
    assert.ok(!modal.includes(marker),
      `WalletModals 里出现了 ${marker}:表单被重新实现了一遍,两个入口迟早各维护一半`);
  }
  assert.ok(modal.includes('DepositForm') && modal.includes('WithdrawForm'), '弹窗应直接复用共享表单');

  // 页面与弹窗引用的必须是同一个组件
  const depPage = codeOf('src/app/(member)/wallet/deposit/page.tsx');
  const wdPage = codeOf('src/app/(member)/wallet/withdraw/page.tsx');
  assert.ok(depPage.includes("@/components/wallet/DepositForm"), '存款页没有复用共享表单');
  assert.ok(wdPage.includes("@/components/wallet/WithdrawForm"), '取款页没有复用共享表单');

  // 个人资料弹窗已删除:留着就是两个入口各维护一半
  const still = sh(`grep -rl "EditProfileModal" src/ 2>/dev/null || true`);
  const alive = still ? still.split('\n').filter((f) => f && codeOf(f).includes('EditProfileModal')) : [];
  assert.deepEqual(alive, [], `EditProfileModal 残留:${alive.join(', ')}`);
});

test('角标不许自己重算口径,必须调各功能的读侧函数', () => {
  // 角标与目标页对不上,比没有角标更糟 —— 玩家会以为系统在骗他。
  const badges = codeOf('src/lib/memberBadges.ts');
  for (const [fn, why] of [
    ['rebateOverview', '返水可领(含最低领取门槛判定)'],
    ['getCheckinStatus', '今日可签到'],
    ['listForUser', '站内信未读(audience / 已读表的判定)'],
  ] as const) {
    assert.ok(badges.includes(fn), `角标自己重算了「${why}」,应复用该功能的读侧函数`);
  }
});

// ── 页头收成一个组件(2026-07-26:返回箭头挪到大标题左边,省掉一行)──────────
//
// 改之前:外壳在页面顶部渲染一条「‹ 返回 · 页名」,下面紧跟着页面自己的大标题 ——
// 移动端同一个页名连着出现两次,白占一行。改之后返回箭头长在 `MemberHeader` 里,
// 与大标题同一行。
//
// **这类改动的风险在于"插漏一页"**:那一页在移动端就再也回不去个人中心了,
// 而它看起来完全正常(桌面有左菜单,根本看不出来)。所以判据不是"箭头在不在",
// 而是**每一页都必须走同一个页头组件**,让漏掉这件事在结构上不可能发生。

test('个人中心的页头只有一份实现,没有页面自己写大标题', () => {
  // 2026-09-11 起个人中心剩 9 页:签到 / 返水 / VIP / 奖金搬进了优惠中心 `(promo)`,
  // 那边的大标题由优惠中心外框统一产出(另有守卫),不走 MemberHeader。下限随之从 13 调到 9。
  const pages = sh(`find 'src/app/(member)' -name 'page.tsx' | sort`).split('\n').filter(Boolean);
  assert.ok(pages.length >= 9, `只找到 ${pages.length} 个页面,少于已知的 9 个 —— find 多半没匹配上,守卫会空转`);

  // ① 谁都不许自己写 <h1>:大标题只能由 MemberHeader 产出。
  //    连带保证「每页有且只有一个 h1」是结构事实,不靠人记。
  const rogue = sh(`grep -rl '<h1' 'src/app/(member)' 2>/dev/null || true`)
    .split('\n').filter(Boolean).filter((f) => codeOf(f).includes('<h1'));
  assert.deepEqual(rogue, [],
    `这些文件自己写了大标题,不会跟着页头一起变(比如返回箭头就插不进去):${rogue.join(' · ')}`);

  // ② 每个页面都要真的用上它 —— 直接用,或者用一个**自己导入的**组件间接用。
  //    两种间接都真实存在:整页委托给同目录的客户端组件(VIP / 返水),
  //    以及套一个共享外壳(钱包页的 WalletShell,它在 components/wallet 下、不同目录)。
  //    只按同目录找的话,第二种会被误判成"没有页头"。
  const missing = pages.filter((p) => {
    const code = codeOf(p);
    if (code.includes('<MemberHeader')) return false;

    // 同目录的委托组件
    const dir = p.replace(/\/page\.tsx$/, '');
    if (sh(`grep -rl '<MemberHeader' '${dir}' 2>/dev/null || true`)) return false;

    // 页面 import 进来的共享组件(只看一层 —— 再深就该怀疑页头被埋太远了)
    const imports = [...code.matchAll(/from '(@\/[^']+)'/g)].map((m) => m[1].replace(/^@\//, 'src/'));
    return !imports.some((rel) => {
      const hit = sh(`ls ${rel}.tsx ${rel}/index.tsx 2>/dev/null || true`);
      return hit ? /<MemberHeader/.test(readFileSync(hit.split('\n')[0], 'utf8')) : false;
    });
  });
  assert.deepEqual(missing, [],
    `这些页面没有页头,移动端会回不到个人中心:${missing.join(' · ')}`);
});

test('返回箭头:只在移动端;子页回 /account,落地页「我的」回首页', () => {
  const btn = codeOf('src/components/aurora/MemberBackButton.tsx');
  // 勘误(2026-09-21 NFGG):落地页「我的」现在也有一颗返回箭头,**回首页**(设计稿页头就是
  // 「‹ 我的 / 账户·安全·推广」)。子页那一颗没变,仍然回 `/account`。两个落点各钉一条 ——
  // 合成「至少指向了点什么」的话,写反了(子页回首页 / 落地页回自己)照样绿。
  assert.match(btn, /accountLanding \? '\/' : '\/account'/, '返回箭头的两个落点不是「落地页回首页 / 子页回个人中心」');
  assert.match(btn, /accountHome && pathname === '\/account'/, '落地页那一颗没有限定在 /account —— 别的页会冒出一个回首页的箭头');
  assert.match(btn, /\blg:hidden\b/, '返回箭头没限制成移动端 —— 桌面有左菜单,再放一个返回是噪音');

  // 判断「是不是子页」必须走共享判定(它的源头是导航表),别手抄一份地址清单 ——
  // 手抄的那份不会跟着菜单变,新增页面就会静默没有返回箭头。
  assert.match(btn, /isMemberSubpage/, '返回箭头没有复用共享判定,新增页面会静默漏掉');
  // `memberRoutes` 仍然把 `/account` 排除在「子页」之外 —— 落地页那一颗走的是显式参数,不是这条判定。
  const routes = codeOf('src/components/aurora/memberRoutes.ts');
  assert.match(routes, /pathname !== '\/account'/, '/account 又被算成子页了 —— 它会同时拿到两颗箭头');
});

test('个人中心页头统一成「返回 + 标题 + 副标题」,两侧不挂东西', () => {
  // 2026-07-26 用户定:奖金中心/返水中心的页头曾经左边有装饰图标、右边挂一个跳转入口
  // (奖金中心 → 钱包,返水中心 → VIP 俱乐部),与其余 11 个页面长得不一样。全部删掉。
  //
  // 顺带修掉一个更早的问题:安全页**自己手写过一个返回按钮**,收进共用页头后就成了
  // 两个返回箭头 —— 而它在源码里单看完全正常。
  const files = sh(`grep -rlE 'MemberHeader|au-icon-btn' 'src/app/(member)' 2>/dev/null || true`)
    .split('\n').filter(Boolean);
  assert.ok(files.length >= 4, `只扫到 ${files.length} 个文件,grep 多半没匹配上 —— 守卫会空转`);

  // ① 个人中心里不许有第二个返回按钮(返回只有 MemberBackButton 一个实现)
  const extra = files.filter((f) => /aria-label="返回/.test(codeOf(f)));
  assert.deepEqual(extra, [], `这些页面自己写了返回按钮,移动端会出现两个返回箭头:${extra.join(' · ')}`);

  // ② 页头行里不许再挂装饰图标或右侧动作 —— 判据是「页头是不是被包在一个 flex 行里」。
  //    包起来才有地方挂东西;直接裸放 <MemberHeader> 就挂不上。
  const wrapped = files.filter((f) => /<div className="flex items-start gap-3">[^]*?<MemberHeader/.test(codeOf(f)));
  assert.deepEqual(wrapped, [],
    `这些页面又把页头包进了一行,两侧会挂上图标/按钮,与其余页面不一致:${wrapped.join(' · ')}`);
});

test('页头不许被按屏宽的容器包住 —— 那会让返回箭头在任何屏宽都不出现', () => {
  // 2026-09-04(审计 #9)实撞:签到页把页头包在 `<div className="hidden lg:block">` 里,
  // 而页头内部的返回箭头自带 `lg:hidden` —— **两个条件互斥,箭头在任何屏宽都不显示**。
  // 移动端没有左菜单,那一页因此回不去个人中心;同时移动端整页没有 h1,
  // 读屏软件播报不出这是哪一页。桌面有左菜单,肉眼完全看不出来,所以它活了很久。
  //
  // 上面那条「每个页面都要用 MemberHeader」抓不到它:签到页**确实**用了页头,
  // 错在包了一层。判据因此是**页头上方那一层不许带屏宽类**。
  const files = sh(`grep -rl '<MemberHeader' 'src/app/(member)' 2>/dev/null || true`)
    .split('\n').filter(Boolean);
  // 2026-09-11:起因那一页(签到)搬进了优惠中心,那边不再用 MemberHeader、也没有返回箭头,
  // 所以它不再属于这条守卫的扫描面;前置断言改钉一张仍在个人中心的子页(安全中心)。
  assert.ok(files.length >= 6, `只扫到 ${files.length} 个带页头的文件,grep 多半没匹配上 —— 守卫会空转`);
  assert.ok(files.includes('src/app/(member)/account/security/page.tsx'), '安全中心不在扫描面里 —— 守卫多半在空转');

  // 逐文件收集:一条断言盖多个落点的话,删掉其中一处照样绿(纪律 ②⁷)。
  //
  // 判据涵盖**两类**隐藏,因为对返回箭头来说它们一样致命:
  //   · `hidden` / `lg:block` —— 视觉和读屏一起没;
  //   · `sr-only` —— 只剩读屏能读到,而**箭头是要用手点的**,点不到就等于没有。
  // (2026-09-04 把 sr-only 一并纳入:落地页用它是对的,子页用它是同一个缺陷换了张脸。)
  //
  // 勘误(2026-09-21 NFGG):现在有一种**合法**的「被包住」—— 两端各一支:
  // 手机那一支带返回箭头(`lg:hidden`),桌面那一支是原页头(`hidden lg:block`)。
  // 这不是缺陷,恰恰是设计稿要的形态。所以判据加一条出口:**同一页里另有一个给手机用的页头**
  // (直接写在本文件里的 `lg:hidden` 那一支,或者一个名字里带 `Mobile…Header` 的组件)。
  // ⚠️ 出口只认「手机那一支真的存在」,不认「有个屏宽类」—— 前者是事实,后者是写法。
  const hasMobileHeader = (f: string) => {
    const src = codeOf(f);
    return /className="[^"]*\blg:hidden\b[^"]*"[^>]*>\s*(?:\{[^}]*\}\s*)?<MemberHeader/.test(src)
      || /<Mobile\w*Header\b/.test(src);
  };
  const isGated = (f: string) =>
    // 页头**紧邻的**上一个开标签里出现屏宽/隐藏类 = 页头被藏起来了 —— 除非手机那一支另有页头。
    /<[^>]*className="[^"]*\b(?:hidden|lg:hidden|max-lg:hidden|lg:block|sr-only)\b[^"]*"[^>]*>\s*<MemberHeader/.test(codeOf(f))
      && !hasMobileHeader(f);

  // 装这条守卫时**当场数同类**,抓出三页同一形态,已于 2026-09-04(T10)全部修完:
  // 两个子页去掉屏宽包裹(返回箭头恢复),落地页 `/account` 改成「移动端 sr-only」。
  // **所以这里没有登记表** —— 随手可加、修完不清的白名单等于没有守卫。
  //
  // 唯一的豁免是落地页,而且它**不是手抄进来的**:`/account` 本来就没有返回箭头
  // (`memberRoutes` 把它排除了),所以把页头收成 sr-only 不丢任何入口 ——
  // PO 2026-09-04 定:移动端不要那行可见大标题(多占一行),但要留 h1 给读屏软件。
  // 前提直接从判定源上取:哪天 /account 也有了返回箭头,下面第一条会先红。
  // 勘误(2026-09-21 NFGG):落地页原来把页头收成 `sr-only`(PO 2026-09-04:手机不要那行可见大标题)。
  // 设计稿的「我的」**有**可见页头(‹ 我的 / 账户·安全·推广),所以那条豁免连同它的前提一起退休。
  // 落地页现在两端各一支(手机 `<MemberHeader accountHomeBack>` / 桌面原页头),都不算「被藏起来」——
  // 手机那一支带着返回箭头、点得到,正是这条守卫真正在守的东西。
  const LANDING = 'src/app/(member)/account/page.tsx';
  assert.match(codeOf(LANDING), /<MemberHeader title="我的"[^>]*accountHomeBack/, '落地页手机那一支没有带返回首页的页头');
  assert.ok(!/sr-only lg:not-sr-only/.test(codeOf(LANDING)), '落地页又把页头收成 sr-only 了 —— 设计稿要的是可见页头');

  // `/account` 不再需要专门豁免:它就是「两端各一支」那种形态,走上面那条出口。
  const gated = files.filter((f) => isGated(f));
  assert.deepEqual(gated, [],
    `这些页面把页头藏了起来,返回箭头会消失(移动端回不去个人中心):${gated.join(' · ')}`);
});

test('个人中心:手机端照常渲染顶栏(沉浸那一档已退役),地址判定仍只有一份', () => {
  // 勘误(2026-09-21 NFGG,PO 2026-09-22 确认):2026-07-26 起个人中心每一页在手机上沉浸展示
  // (顶栏被判为噪音、返回箭头在页头上)。设计稿每一页都画着品牌顶栏,那一档整条退役 ——
  // 原来钉在它上面的三条断言(按 isMemberPath 分岔 · 隐藏类 · isPromoPath)随之退休(守卫退休条款 ①)。
  // **反向钉住**:吸顶容器不许再按「是不是个人中心 / 优惠中心」分岔。
  const chrome = codeOf('src/components/aurora/StickyChrome.tsx');
  assert.ok(!/isMemberPath|isPromoPath/.test(chrome), '吸顶容器又按「是不是个人中心 / 优惠中心」藏顶栏了 —— 那一档已退役');

  // 没变的那一半:「哪些地址算个人中心」只有一份判定,返回箭头与菜单高亮共用它。
  // 各写一份的话,新增页面时只会想起改其中一处。
  const routes = codeOf('src/components/aurora/memberRoutes.ts');
  assert.match(routes, /MEMBER_NAV/, '路由判定没有以导航表为源,新增菜单项不会自动跟上');
  const back = codeOf('src/components/aurora/MemberBackButton.tsx');
  assert.match(back, /isMemberSubpage/, '返回箭头没有复用同一份判定');

  const rogue = sh(`grep -rl "'/wallet/deposit'" src/components/aurora 2>/dev/null || true`)
    .split('\n').filter(Boolean).filter((f) => !f.endsWith('memberRoutes.ts') && !f.endsWith('MemberMenu.tsx'));
  assert.deepEqual(rogue, [],
    `这些文件又手抄了一份个人中心地址表,会与 memberRoutes 漂移:${rogue.join(' · ')}`);
});


test('个人中心各页不互相挂「整卡式」入口,导航只在菜单里', () => {
  // 用户逐页删掉的四张入口卡(2026-07-26~27):
  //   交易记录 → 奖金中心 · 奖金中心 → 钱包 · 返水中心 → VIP 俱乐部 · VIP 俱乐部 → 返水中心
  // 判据钉「整卡式入口」,不是「任何跳转」—— 页面内的**上下文链接**是有用的,不能一起禁掉:
  // 比如交易记录里那条「当日返水累计 · 明细 →」跳 /vip,是在解释这一行数据,不是导航入口。
  const PAIRS: [string, string, string][] = [
    ['src/app/(member)/wallet/page.tsx', '/bonus', '交易记录 → 奖金中心'],
    ['src/app/(promo)/bonus/page.tsx', '/wallet', '奖金中心 → 钱包'],
    ['src/app/(promo)/rebate/RebateCenter.tsx', '/vip', '返水中心 → VIP 俱乐部'],
    ['src/app/(promo)/vip/VipCenter.tsx', '/rebate', 'VIP 俱乐部 → 返水中心'],
  ];
  const back: string[] = [];
  for (const [file, href, why] of PAIRS) {
    const code = codeOf(file);
    assert.ok(code.length > 200, `${file} 读不到或过短 —— 守卫会空转`);
    // 整卡 = <Link href="…" className="… glass …">(玻璃卡整块可点)
    if (new RegExp(`<Link[^>]*href="${href}"[^>]*className="[^"]*\\bglass\\b`).test(code)) back.push(why);
  }
  assert.deepEqual(back, [], `这些页面又互相挂上了入口卡(用户已逐个删掉):${back.join(' · ')}`);

  // 反面:这四个去处必须仍在某张导航表里 —— 导航表同时驱动桌面与移动两种屏宽,
  // 删卡片没关系,删这里就是真的够不着了。
  // 2026-09-11:奖金 / 返水 / VIP 随「优惠」组搬去优惠中心(PRD D-5),原判定要求它们留在
  // 个人中心菜单,搬家后会把「换了个导航表、仍一步可达」误判成「够不着」。守的承诺不变,
  // 改成各钉各自所在的那张表:交易记录钉个人中心菜单,其余三项钉优惠中心导航表。
  const menu = codeOf('src/components/aurora/MemberMenu.tsx');
  assert.ok(menu.includes("'/wallet'"), '个人中心导航表里没有 /wallet —— 入口卡已删,这里再没有就无处可去了');
  const promo = codeOf('src/components/aurora/promoRoutes.ts');
  for (const h of ['/bonus', '/rebate', '/vip']) {
    assert.ok(promo.includes(`href: '${h}'`), `优惠中心导航表里没有 ${h} —— 入口卡已删,这里再没有就无处可去了`);
  }
});

test('退出登录:桌面与移动各自都有,且没有第二份实现', () => {
  // 2026-07-27 查出的**活缺陷**:`LogoutRow` 组件一直在,但改版途中没人再渲染它。
  // 桌面的两个退出入口(顶栏头像下拉、个人中心左菜单)都是 `lg:` 独有;
  // 而同一天起移动端进「我的」不再渲染顶栏 —— 头像下拉也跟着没了。
  // 结果:移动端待在「我的」里**找不到任何退出入口**,得先切到别的页面。
  // 玩家不会看到报错,只会觉得"退出按钮呢?"
  const overview = codeOf('src/app/(member)/account/page.tsx');
  assert.match(overview, /<LogoutRow \/>/, '移动端「我的」没有退出登录 —— 那里是移动端唯一的落点');
  assert.match(overview, /lg:hidden[^]{0,120}<LogoutRow/,
    '退出行没有限定成移动端 —— 桌面已经有左菜单和头像下拉两个了,再加一个是噪音');

  // 桌面侧的两个落点必须还在
  assert.match(codeOf('src/components/aurora/UserMenu.tsx'), /退出登录/, '头像下拉丢了退出登录');
  assert.match(codeOf('src/components/aurora/MemberMenu.tsx'), /退出登录/, '个人中心左菜单丢了退出登录');
});

test('玩家端没有没人引用的孤儿组件', () => {
  // 三个孤儿是一次扫出来的(2026-07-27):AssetSnapshot(旧存取款弹窗写法)、
  // LogoutButton(旧退出按钮)、LogoutRow(**移动端唯一的退出入口,被漏渲染**)。
  // 前两个只是误导后人;第三个是真丢功能 —— 所以这条守卫的价值不在"整洁",
  // 在于**没人引用往往意味着某个入口在改版途中掉了**。
  const files = sh(`find src -name '*.tsx' | sort`).split('\n').filter(Boolean);
  assert.ok(files.length >= 100, `只扫到 ${files.length} 个组件文件 —— find 多半没匹配上,守卫会空转`);

  const ENTRY = /^(page|layout|template|loading|error|not-found|global-error|default)\.tsx$/;
  const all = files.map((f) => readFileSync(f, 'utf8'));
  const orphans = files.filter((f, i) => {
    if (ENTRY.test(f.split('/').pop()!)) return false; // 路由约定文件由框架加载
    const name = f.split('/').pop()!.replace(/\.tsx$/, '');
    return !all.some((src, j) => j !== i && new RegExp(`\\b${name}\\b`).test(src));
  });

  // **登记式豁免,不是随手可加的白名单**:每一项必须写明「谁决定不渲染它、为什么留着」。
  // 登记项**自清洁**(下面第二条断言):它一旦被别处引用,或文件被删,登记就必须一起删 ——
  // 陈旧的豁免会静默扩大成「这个文件随便孤着」。
  const EXEMPT: Record<string, string> = {
    'src/components/lobby/LiveSection.tsx':
      'PO 2026-09-20 定「首页不展示实时大奖」(亚洲版首页 PRD §3.2 / §10):组件与 `/api/feed` 接口**都保留** ——'
      + ' 上线后若转化数据显示首屏停留低,可用它做一次 A/B。它孤着是产品决定,不是「某个入口在改版途中掉了渲染」。',
  };
  for (const f of Object.keys(EXEMPT)) {
    assert.ok(files.includes(f), `${f} 登记了孤儿豁免但文件已不存在 —— 名单过期了,删掉这一行`);
    assert.ok(orphans.includes(f), `${f} 登记了孤儿豁免但它现在有人引用了 —— 豁免已无意义,删掉这一行(否则将来它再变孤儿会被静默放过)`);
  }
  const unexplained = orphans.filter((f) => !(f in EXEMPT));
  assert.deepEqual(unexplained, [],
    `这些组件没有任何地方引用 —— 先确认不是「某个入口漏渲染了」再删:${unexplained.join(' · ')}`);
});

// ── 客服入口(2026-08-10:悬浮球全端隐藏,入口收进个人中心)─────────────────
//
// 起因是移动端实机:客服悬浮球固定在右下角,把底部 Tab 第五项「我的」整个盖住,
// 而移动端没有左菜单 —— 「我的」是退出登录 / 安全中心 / 收款地址 / 推广返佣的
// **唯一**入口。两边代码单看都没错(各自把自己那个元素固定在右下角)。
//
// 三个落点**各钉一条**,每条带自己那一处的标识。合并成一条正则扫全仓的话,
// 守的就从「每一处都有」悄悄变成「还剩至少一处」(纪律 ②⁷ 的原话)。

test('客服入口①:桌面靠悬浮球,左菜单里不许再放一个(同一入口一屏两处;勘误 2026-09-20 晚:球曾被全端隐藏又加回桌面)', () => {
  const src = codeOf('src/components/aurora/MemberMenu.tsx');
  const desktop = src.slice(src.indexOf('export function MemberMenu'), src.indexOf('export function MemberList'));
  assert.ok(desktop.length > 200, '前置断言:没切到 MemberMenu 函数体,下面的断言会空转');
  assert.ok(!/<SupportEntry/.test(desktop), '桌面左菜单又放了客服入口 —— 桌面悬浮球在(2026-09-20 晚 PO 定加回),两处会被玩家读成两件事');
});

test('客服入口②:移动端分组列表有一处', () => {
  const src = codeOf('src/components/aurora/MemberMenu.tsx');
  const mobile = src.slice(src.indexOf('export function MemberList'));
  assert.ok(mobile.length > 200, '前置断言:没切到 MemberList 函数体');
  assert.match(mobile, /<SupportEntry\s+variant="row"/, '移动端分组列表丢了客服入口 —— 移动端玩家将完全找不到客服');
});

test('客服入口③:登录/注册弹窗有一处(匿名玩家唯一的门)', () => {
  // 未登录没有个人中心。这一处没了 = 匿名访客零客服入口。
  assert.match(codeOf('src/components/AuthForm.tsx'), /<SupportEntry\s+variant="link"/, '登录/注册弹窗丢了客服入口');
});

test('客服入口:两处都受「租户开通了没有」门控,不许出现点了没反应的假入口', () => {
  for (const [file, why] of [
    ['src/app/(member)/account/page.tsx', '移动端分组列表'],
    ['src/app/layout.tsx', '登录/注册弹窗'],
  ] as const) {
    assert.match(codeOf(file), /supportEnabled=\{/, `${why} 没把开通标记传下去`);
  }
});

// 「客服调起动作只有一份(玩家端不许直调 AiSupport.open)」已并进 test/singleSiteRegistry.test.ts G2-26
// (2026-09-11 T09;本文件的 `codeOf` 逐字搬成那边的 `jsxBlockDropSlashLines`)。只钉**调起**这一个动作 ——
// `logout` 是另一件事,单源在 `lib/playerLogout.ts`,第一版正则宽到把它也算成违规,那是误伤。

test('客服悬浮球只在移动端隐藏,且断点与底部 Tab 栏一致(勘误 2026-09-20 晚:上午曾定全端隐藏,晚上 PO 定桌面加回,回到本条原判据)', () => {
  const css = readFileSync('src/app/globals.css', 'utf8');
  // 桌面必须留着球(用户 2026-08-10 定,2026-09-20 晚再次定),所以隐藏规则**必须**包在移动端媒体查询里。
  // 裸写 `.ai-support-bubble{display:none}` 会把桌面的入口也一起干掉。
  assert.match(
    css,
    /@media\s*\(max-width:\s*1023\.98px\)\s*\{\s*\.ai-support-bubble\s*\{[^}]*display:\s*none[^}]*!important/,
    '悬浮球的隐藏规则不在「<1024px」媒体查询里(或丢了 !important)—— 要么桌面的球被误杀,要么移动端又被盖住',
  );
  // 断点与底部 Tab 栏同源:Tab 栏用 Tailwind `lg:hidden`(= 1024px)。
  // 两处各写一个数的话,中间那段宽度会「球和 Tab 栏同时在」或者「两个入口都没有」。
  assert.match(codeOf('src/components/aurora/MobileTabBarClient.tsx'), /lg:hidden/, '前置断言:底部 Tab 栏不再用 lg:hidden,悬浮球断点要跟着重定');
});

test('桌面有球之后,登录 / 注册弹窗、忘记密码页、启动失败页的 SupportEntry link 档仍保留桌面渲染(不带 lg:hidden;有意接受的例外:球会被弹窗盖住)', () => {
  const src = codeOf('src/components/aurora/SupportEntry.tsx');
  const link = regionFrom(src, "if (variant === 'link') {", '\n  }\n', 'SupportEntry link 档');
  assert.ok(!/lg:hidden/.test(link), 'SupportEntry link 档又带了 lg:hidden —— 桌面上这三处会少一个入口(弹窗会盖住悬浮球)');
  assert.match(link, /onClick=\{openSupport\}/, 'SupportEntry link 档没有接调起动作');
});

// ── 玩家文案里不许出现字面 markdown(2026-09-07,战役 T07 实机撞到)───────────────
//
// 后台早就有一条同形的守卫(`test/adminDesign.test.ts`「后台文案里不许出现字面 markdown」),
// 理由写的是「antd 不解析」。**那个理由只说对了一半** —— 真正的原因与组件库无关:
// JSX 文本节点里的 `**…**` 就是六个字符,谁渲染都一样。于是玩家端一直没有这条守卫,
// 而本单在返水规则那一句里当场写出了 `每款游戏归属**一个场馆**`,
// typecheck 绿 · 3787 条单测绿 · 服务层 E2E 绿 —— **只有把页面打开才看得见**。
//
// 这是「数同类」的标准形态:查出一个不是改一个,是把整类一次扫干净。
test('玩家文案里不许出现字面 markdown 星号 —— 页面会原样显示成 `**`', () => {
  const files = repoFiles(/^src\/(app\/\((?:member|promo)\)|app\/games|components\/aurora)\/.*\.tsx?$/);
  assert.ok(files.length >= 20, `只扫到 ${files.length} 个玩家端文件 —— 守卫多半在空转`);
  // 前置断言:本单改过的那几个文件真的在扫描面里(纪律 ②ᶻ′)。
  for (const f of ['src/app/(promo)/rebate/RebateCenter.tsx', 'src/app/(promo)/vip/shared.tsx']) {
    assert.ok(files.includes(f), `${f} 不在扫描面里 —— 这条守卫对本批改动是瞎的`);
  }

  // **必须跟踪块注释状态**(照抄后台那条的做法,理由同样写在那边):只豁免行首 `//` 的话,
  // 跨行注释块的中间行会被当成渲染文案报出来 —— 而一条会误报的守卫最终会被人关掉。
  const bad: string[] = [];
  for (const f of files) {
    let inBlock = false;
    for (const [i, line] of readFileSync(f, 'utf8').split('\n').entries()) {
      const opens = /\{?\/\*/.test(line);
      const closes = /\*\/\}?/.test(line);
      if (inBlock) { if (closes) inBlock = false; continue; }
      if (opens && !closes) { inBlock = true; continue; }
      if (opens && closes) continue;
      if (line.trim().startsWith('//')) continue;
      if (/\*\*[^*\s][^*]*\*\*/.test(line)) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [],
    `这些行的玩家文案含 markdown 星号,页面会原样把 ** 显示出来(要强调用 <b>):\n${bad.join('\n')}`);
});

// ── PO 2026-09-20:手机个人中心(账户总览)删「我的数据」「待办」;头像块不套卡片;余额卡按钮在金额右边 ─────────────────

const ACCOUNT_PAGE = 'src/app/(member)/account/page.tsx';
const USER_CARD = 'src/app/(member)/account/UserCard.tsx';

test('手机「我的」按 NFGG 设计稿:身份与余额合成一张卡,待办 / 我的数据两端都出,页头两端各一支', () => {
  // 勘误(2026-09-21 NFGG,PO 2026-09-22 确认「一切按照昨天和今天新的来」):
  // 2026-09-20 那一版的三条形态约束全部作废,原来钉它们的三条守卫随之退休(守卫退休条款 ①):
  //   · 「我的数据」与「待办」手机上删除        → 设计稿两块都在,待办还多了一条可折叠的摘要条;
  //   · 头像块不套卡片(直接铺在背景上)       → 设计稿是一张身份 + 余额的合卡;
  //   · 余额卡按钮在金额右边、同一行不折行     → 余额并进了身份卡,原来那张独立余额卡只剩桌面。
  // 下面钉的是**新形态里会各自出错的那几件事**,逐项一条(纪律 ②⁷)。
  const page = codeOf('src/app/(member)/account/page.tsx');
  const card = codeOf('src/app/(member)/account/UserCard.tsx');

  // ① 身份卡:头像 / 编号 / VIP / 余额 / 存取款,五样各一条 —— 合并的话少哪一样都照样绿
  assert.match(card, /<Avatar /, '身份卡没有头像');
  assert.match(card, /playerNo/, '身份卡没有玩家编号');
  assert.match(card, /vipLabel/, '身份卡没有 VIP 档位');
  // 金额走全站共用口径 `formatUsd`(玩家端美元只有一个口径),不是自己拼
  assert.match(card, /formatUsd\(balance\)/, '身份卡没有余额,或者没走 formatUsd —— 手机上那张独立余额卡已经只剩桌面了,这里没有就等于没有');
  assert.match(card, /href="\/wallet\/deposit"/, '身份卡没有存款落点');
  assert.match(card, /href="\/wallet\/withdraw"/, '身份卡没有取款落点');

  // ② 独立余额卡**只剩桌面**:手机上再出一张就是同一个数字一屏两处
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop):电脑端余额卡按原型换成 `pc-ac-balcard`(可用 + 锁定奖金 + 可领返水 + 存 / 取款),
  // 仍然只长在 `hidden lg:block` 那一支里 —— 判据「只剩桌面、手机不再出一张」不变,只是换了类名。
  assert.match(page, /<div className="hidden lg:block pc-ac-after-head">[\s\S]*?<div className="pc-ac-balcard">/, '桌面那张独立余额卡不见了,或者它在手机上也渲染了');

  // ③ 页头两端各一支:手机带返回箭头,桌面仍是原页头
  assert.match(page, /<div className="lg:hidden">\s*<MemberHeader title="我的"/, '手机没有 NFGG 那个「‹ 我的」页头');
  assert.match(page, /<div className="hidden lg:block">/, '桌面页头那一支不见了');

  // ④ 待办与我的数据:两端都出,而且**手机上待办排在我的数据前面**(设计稿的顺序;写反了不报错,只是次序不对)
  assert.match(page, /order-1 lg:order-2"><TodoList/, '待办不在手机的第一位');
  assert.match(page, /order-2 lg:order-1"><StatsCard/, '我的数据不在手机的第二位');
});
