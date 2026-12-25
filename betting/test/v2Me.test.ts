import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { v2JoinDay, v2JoinNote, v2MeVip, v2MePeriodWindow, v2SignedUsdCents, V2_ME_PERIOD_DAYS, V2_ME_PERIODS } from '../src/components/v2/pages/me/meView';
import { xpDisplay } from '../src/lib/playerRewardsSpec';
import { v2LoginHref } from '../src/lib/v2/nextPath';
import { regionFrom } from './sliceAt';

// /v2 个人中心(战役「新玩家前端 /v2 接入」P4):加入天数按租户时区 · VIP 卡沿用 VIP 中心口径 · 需登录的服务端闸 ·
// 余额 / 刷新 / 分享 / 退出接线 · 数据概览三列接数(实际盈亏 = memberMoneyTotals;返水返佣 / 彩金优惠 = playerRewardCredits)。
// 勘误(X16):原文「数据概览在等裁定(不取数、不自造口径)」已过时 —— PRD 2026-12-21-v2-me-two-columns 批准后两列接数。

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

const PAGE = 'src/app/v2/me/page.tsx';
const VIEW = 'src/components/v2/pages/me/MePage.tsx';
const LOGOUT = 'src/components/v2/pages/me/useV2Logout.tsx';

// ── 加入第 N 天:租户时区切日,注册当天 = 第 1 天 ──────────────────────────

const SG = 480; // 夹具租户时区 UTC+8
// 夹具时刻:此刻 UTC 12-19 17:00(租户时区已是 12-20 01:00,UTC 还在 12-19);注册 UTC 12-18 10:00(租户 12-18 18:00)。
const NOW = new Date('2026-12-19T17:00:00Z');
const JOINED = new Date('2026-12-18T10:00:00Z');

test('加入天数:按租户时区切日 —— 租户已过零点、UTC 还没过的窗口里,是第 3 天不是第 2 天', () => {
  // 前置:这组时刻在 UTC 切日下确实是另一个答案(两种算法分得开,这条才不空转)。
  const utcDays = (Date.parse(NOW.toISOString().slice(0, 10)) - Date.parse(JOINED.toISOString().slice(0, 10))) / 86_400_000 + 1;
  assert.equal(utcDays, 2, '前置失败:夹具时刻在 UTC 切日下也是第 3 天,分不出时区');
  assert.equal(v2JoinDay(JOINED, NOW, SG), 3, '加入天数没有按租户时区切日(按 UTC 切会得 2)');
});

test('加入天数:注册当天是第 1 天;租户时区 23 点注册、次日 0 点后就是第 2 天', () => {
  assert.equal(v2JoinDay(JOINED, JOINED, SG), 1);
  assert.equal(v2JoinDay(new Date('2026-12-18T15:59:00Z'), new Date('2026-12-18T16:00:00Z'), SG), 2, '租户 23:59 注册、00:00 该是第 2 天');
  assert.equal(v2JoinDay(new Date('2026-12-18T15:59:00Z'), new Date('2026-12-18T15:59:59Z'), SG), 1);
  // 西半球租户(UTC−5):UTC 已过零点、租户还没过 —— 仍按租户算
  assert.equal(v2JoinDay(new Date('2026-12-18T12:00:00Z'), new Date('2026-12-19T03:00:00Z'), -300), 1);
  assert.equal(v2JoinDay(new Date('2025-12-19T04:00:00Z'), new Date('2026-12-19T04:00:00Z'), SG), 366);
});

test('加入天数:时钟倒挂(注册时刻在此刻之后)不出现 0 或负数', () => {
  assert.equal(v2JoinDay(new Date('2026-12-20T00:00:00Z'), NOW, SG), 1);
});

test('加入天数:整句用租户站名,句式照设计稿', () => {
  assert.equal(v2JoinNote('乙站', 3), '加入乙站的第3天');
});

// ── VIP 卡:VIP 中心同一口径 ──────────────────────────────────────────────

test('VIP:进度 = (经验 − 本级门槛)/(下一级门槛 − 本级门槛),差值文案走 xpDisplay', () => {
  const v = v2MeVip({ level: 2, xpCents: 60_000n, currentThresholdCents: 30_000n, nextTier: { level: 3, xpThresholdCents: 90_000n }, toNextXpCents: 30_000n, xpDisplay });
  assert.equal(v.current, 'VIP2');
  assert.equal(v.next, 'VIP3');
  assert.equal(v.percent, 50);
  assert.deepEqual(v.line, { before: '距离 VIP3 仅差', value: ' 300 ', after: '经验值' });
  const over = v2MeVip({ level: 2, xpCents: 99_000n, currentThresholdCents: 30_000n, nextTier: { level: 3, xpThresholdCents: 90_000n }, toNextXpCents: 0n, xpDisplay });
  assert.equal(over.percent, 100, '超过门槛夹到 100');
});

test('VIP:最高级 → 没有下一级,进度满,说「已达最高等级」', () => {
  const v = v2MeVip({ level: 9, xpCents: 1n, currentThresholdCents: 0n, nextTier: null, toNextXpCents: null, xpDisplay });
  assert.equal(v.next, null);
  assert.equal(v.percent, 100);
  assert.deepEqual(v.line, { text: '已达最高等级' });
});

test('VIP:进度算法与旧 VIP 中心页面同一条式子(旧页改了这里会红)', () => {
  const legacy = code(read('src/app/(promo)/vip/VipCenter.tsx'));
  const mine = code(read('src/components/v2/pages/me/meView.ts'));
  for (const line of [
    'const span = nextThr !== null ? Math.max(1, nextThr - base) : 1;',
    'const progress = nextThr !== null ? Math.min(100, Math.max(0, ((cur - base) / span) * 100)) : 100;',
  ]) assert.ok(legacy.includes(line), `旧 VIP 中心没有这一行了:${line}`);
  assert.ok(mine.includes('const span = nextThr !== null ? Math.max(1, nextThr - base) : 1;'));
  assert.ok(mine.includes('const percent = nextThr !== null ? Math.min(100, Math.max(0, ((cur - base) / span) * 100)) : 100;'));
});

// ── 服务端闸与取数接线 ────────────────────────────────────────────────────

test('需登录:第一句开关闸,第二句用 signedInEvenIfSuspended 判(本站停用也打得开),未登录去 /v2/login?next=%2Fv2%2Fme', () => {
  const body = regionFrom(code(read(PAGE)), 'export default async function', '\n}', '个人中心函数体');
  assert.match(body, /^[^;]*\{\s*await requirePlayerUiV2\(\);\s*if \(!\(await signedInEvenIfSuspended\(\)\)\) redirect\(v2LoginHref\(ME\)\);/, '前两句不是「开关闸 → signedInEvenIfSuspended 判登录」');
  assert.match(code(read(PAGE)), /const ME = '\/v2\/me';/);
  assert.equal(v2LoginHref('/v2/me'), '/v2/login?next=%2Fv2%2Fme');
  assert.doesNotMatch(body, /tenantId\s*[!=]==/, '页面里又写了一份「会话租户 = 本域名租户」的比较(第三份)');
});

test('取数:显示名 displayName || username;加入天数用 createdAt + 租户时区 + 租户站名;VIP 走 vipCenterView', () => {
  const body = regionFrom(code(read(PAGE)), 'export default async function', '\n}', '个人中心函数体');
  assert.match(body, /name=\{user\.displayName \|\| user\.username\}/);
  assert.match(body, /v2JoinNote\(tenantBrandName\(tenant\), v2JoinDay\(user\.createdAt, now, tenantTzOffsetMin\(tenant\)\)\)/);
  assert.match(body, /vipCenterView\(tenant, user\)/);
  assert.match(body, /xpDisplay,/, 'VIP 经验值没走 VIP 中心同一个 xpDisplay');
});

// ── 数据概览(D-680 选 B):「实际盈亏」三个周期接 memberMoneyTotals,其余六格等 PO ─────────────

test('数据概览窗口:按租户时区切日 —— 租户已过零点、UTC 还没过时,「今日」从租户今天 0 点起,不是 UTC 0 点', () => {
  // NOW = UTC 12-19 17:00 = 租户(UTC+8)12-20 01:00。
  const utcMidnight = new Date('2026-12-19T00:00:00Z');
  const tenantMidnight = new Date('2026-12-19T16:00:00Z'); // 租户 12-20 00:00
  // 前置:这一刻两种切法确实分得开,这条才不空转。
  assert.notEqual(utcMidnight.getTime(), tenantMidnight.getTime());
  const w = v2MePeriodWindow('今日', NOW, SG);
  assert.equal(w.gte.toISOString(), tenantMidnight.toISOString(), '「今日」窗口没有按租户时区切日(按 UTC 切会从 12-19T00:00Z 起)');
  assert.equal(w.lt.getTime(), NOW.getTime(), '右界应是此刻');
});

test('数据概览窗口:近 3 天 / 近 7 天 = 含今天往回数 3 / 7 个租户自然日的 0 点起', () => {
  assert.deepEqual(V2_ME_PERIOD_DAYS, { 今日: 1, 近3天: 3, 近7天: 7 });
  assert.equal(v2MePeriodWindow('近3天', NOW, SG).gte.toISOString(), '2026-12-17T16:00:00.000Z', '近 3 天应从租户 12-18 00:00 起');
  assert.equal(v2MePeriodWindow('近7天', NOW, SG).gte.toISOString(), '2026-12-13T16:00:00.000Z', '近 7 天应从租户 12-14 00:00 起');
  // UTC 租户(偏移 0):今日从 UTC 0 点起 —— 偏移真的被用上,不是写死 480。
  assert.equal(v2MePeriodWindow('今日', NOW, 0).gte.toISOString(), '2026-12-19T00:00:00.000Z');
});

test('实际盈亏显示:走 money.ts,正数补 +,负数 -$,零不带号', () => {
  assert.equal(v2SignedUsdCents('12800'), '+$128.00');
  assert.equal(v2SignedUsdCents('-500'), '-$5.00');
  assert.equal(v2SignedUsdCents('0'), '$0.00');
  assert.equal(v2SignedUsdCents('123456789'), '+$1,234,567.89');
});

// 勘误(X16,PRD 2026-12-21-v2-me-two-columns):本条原钉「返水返佣 / 彩金优惠六格仍是『—』」(等裁定时的占位);
// 两列已按 PRD 接 `playerRewardCredits`,占位期望改为「接数」。两列口径与渲染由 test/playerRewardColumns.test.ts、test/v2MeColumns.test.ts 钉。
test('数据概览接线:服务端三个周期各调一次 memberMoneyTotals(netCents,租户时区窗口);返水返佣 / 彩金优惠两列接 playerRewardCredits(同一组窗口)', () => {
  const page = code(read(PAGE));
  assert.match(page, /const tz = tenantTzOffsetMin\(tenant\);/);
  assert.match(page, /const windows = Object\.fromEntries\(V2_ME_PERIODS\.map\(\(p\) => \[p, v2MePeriodWindow\(p, now, tz\)\]\)\)/,
    '三个周期窗口没有一次算好共用');
  assert.match(page, /V2_ME_PERIODS\.map\(async \(p\) =>[\s\S]*?memberMoneyTotals\(tenant, user\.id, windows\[p\]\)[\s\S]*?t\.netCents\.toString\(\)/,
    '实际盈亏不是按周期窗口取 memberMoneyTotals(...).netCents');
  assert.match(page, /return \[p, null\] as const;/, '单个周期取数失败没有退回「—」');
  assert.match(page, /playerRewardCredits\(tenant, user\.id, windows\)/, '两列没有用与实际盈亏同一组窗口取数');
  const src = code(read(VIEW));
  assert.match(src, /<div className="f341"><p className="f14" style=\{\{ lineHeight: '45\.0px' \}\}>\{profit\}<\/p><\/div>/, '手机「实际盈亏」格没显示取到的数');
  assert.equal((src.match(/>\{V2_ME_PENDING\}</g) ?? []).length, 0, '手机「返水返佣」「彩金优惠」两格不应再写死占位');
  assert.doesNotMatch(src, /i === 0 \? profit : V2_ME_PENDING/, '宽屏另两格不应再写死占位');
  assert.match(src, /profit: cents === null \? V2_ME_PENDING : v2SignedUsdCents\(cents\)/);
  assert.doesNotMatch(src, /\/api\/account\/stats|playerStats|memberMoneyTotals|playerRewardCredits|fetch\(|0\.00/, '浏览器端自己取了统计或写了演示值(三个周期该由服务端给)');
});

// ── 交互接线 ──────────────────────────────────────────────────────────────

test('余额:首屏用外壳会话里那一份;刷新走 v2Wallet + money.ts;眼睛只切遮挡', () => {
  const src = code(read(VIEW));
  assert.match(src, /useState<string>\(member\?\.balance \?\? V2_ME_PENDING\)/);
  assert.match(src, /useV2Action\('refresh', async \(\) => \{\s*if \(refreshing\.current\) return;\s*refreshing\.current = true;\s*try \{\s*const r = await v2Wallet\(\);\s*if \(!r\.ok\) \{ notice\(r\.message\); return; \}\s*setBalance\(formatUsdCents\(r\.data\.balance\)\);[\s\S]*?\} finally \{\s*refreshing\.current = false;\s*\}/,
    '刷新没有「上一次没回来就忽略」的闸,或回来后没放开(连点会发两次;不放开则只能刷一次)');
  assert.match(src, /setBalance\(formatUsdCents\(r\.data\.balance\)\);\s*router\.refresh\(\);/, '刷新没有重跑服务端取「实际盈亏」');
  assert.match(src, /useV2Action\('balance', \(\) => setHidden\(\(h\) => !h\)\);/);
  assert.doesNotMatch(src, /parseFloat|Number\(r\.data/, '余额经过了浮点');
});

test('分享好友:由外壳接(T09b #21,与宽屏侧栏同一份)—— 点击时取 location.origin,经 copyText 写剪贴板,成功 / 失败各一句中文', () => {
  // 行为(地址 = origin + "/v2"、两句提示)由 test/v2ShellDetails.test.ts 对 `v2Share` 跑;这里只钉外壳的接线用的是全站唯一剪贴板出口
  const shell = code(read('src/components/v2/common/V2Surfaces.tsx'));
  assert.match(shell, /void v2Share\(window\.location\.origin, copyText, notice\);/, '没走全站唯一的剪贴板出口 copyText,或不是点击时才取 location.origin');
  assert.doesNotMatch(code(read(VIEW)), /copyText|useV2Action\('share'/, '个人中心又自己写了一份分享');
});

test('退出登录:先弹确认(取消 secondary / 退出 primary),确认后 v2Logout → 先跳 /v2 再 refresh', () => {
  const src = code(read(LOGOUT));
  assert.match(src, /useV2Action\('logout', \(\) => \{\s*openPanel\(/);
  assert.match(src, /className="secondary" data-action="panel-close">取消</);
  assert.match(src, /className="primary" data-action="confirm-logout">退出登录</);
  const confirm = regionFrom(src, "useV2Action('confirm-logout'", '});', '确认退出');
  assert.match(confirm, /if \(leaving\.current\) return;\s*leaving\.current = true;\s*const r = await v2Logout\(\);/,
    '确认退出没有连点闸:两次并发登出都取得到人,会记两条 user.logout');
  assert.match(confirm, /if \(!r\.ok\) \{\s*leaving\.current = false;\s*notice\(r\.message\);\s*return;\s*\}/, '登出失败后没放开连点闸,玩家没法再点');
  assert.match(confirm, /const r = await v2Logout\(\);[\s\S]*?closePanel\(\);\s*router\.push\(V2_HOME\);\s*router\.refresh\(\);/,
    '确认后不是「v2Logout → 关弹层 → 跳 /v2 → refresh」这个顺序(先 refresh 会被个人中心的闸送去登录页)');
});

test('收回额度 / info/* / 充值:本页不接,由外壳弹「暂未开放」;页面里不写「暂未开放」字样', () => {
  for (const f of [VIEW, LOGOUT, 'src/components/v2/pages/offers/OffersPage.tsx']) {
    const src = code(read(f));
    assert.doesNotMatch(src, /useV2Action\('(recover|info\/|wallet-deposit|deposit)/, `${f} 自己接了外壳的动作`);
    assert.ok(!src.includes('暂未开放'), `${f} 里写了「暂未开放」`);
  }
  assert.match(code(read(VIEW)), /data-action="recover"/, '收回额度按钮没画');
});

// T02c(D-680 ②):护栏从 me.css 挪进外壳 shell.css 的撞名护栏节,登记在 v2Engine 的 OLD_CSS_GUARDED,声明由那边逐条钉;
// 这里保留前置(旧裸选择器还在、本页还用这个类)并钉住「挪走了」—— me.css 里不许再留一份。
test('旧站撞名:旧电脑端裸选择器 .pc-wallet 会落进宽屏「我的钱包」卡,护栏在 shell.css(T02c 从 me.css 挪过去)', () => {
  // 前置:旧样式里那条裸选择器还在(哪天删了,这条护栏就能一起删)。
  const old = read('src/styles/pc/shell.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(old, /(^|[\s}])\.pc-wallet\s*\{[^}]*display:\s*flex[^}]*height:\s*38px/, '前置失败:旧 shell.css 已没有裸 .pc-wallet,护栏可以删');
  assert.match(read(VIEW), /<section className="pc-wallet"/, '宽屏钱包卡不再用 .pc-wallet,护栏可以删');
  const shell = read('src/components/v2/shell/shell.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = shell.match(/^\.w2 \.pc-wallet\{([^}]*)\}/m)?.[1] ?? '';
  for (const decl of ['display:block', 'height:auto', 'border:0', 'gap:normal', 'align-items:normal']) {
    assert.ok(rule.split(';').includes(decl), `shell.css 的 .pc-wallet 护栏少了 ${decl}(旧 shell.css 的 flex / 38px 高 / 描边会漏进来)`);
  }
  const me = read('src/components/v2/pages/me/me.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/\.pc-wallet/.test(me), 'me.css 里还留着一份 .pc-wallet 护栏');
});

test('外框(T02c,D-680 ③ · D-682):宽屏账户页挂上设计稿 pc-profile-frame —— 与优惠页共用 useV2ProfileFrame 一份', () => {
  const src = code(read(VIEW));
  const wide = src.slice(src.indexOf('function MeWide'), src.indexOf('export function MePage'));
  assert.match(wide, /const root = useV2ProfileFrame<HTMLElement>\(\);/);
  assert.match(wide, /<main ref=\{root\} className="pc-profile"/);
  assert.match(src, /import \{ V2PcTitle, useV2ProfileFrame \} from '\.\.\/offers\/OffersPage';/);
  assert.ok(!/classList\.(add|remove)\('pc-profile-frame'\)/.test(src), '个人中心又自己写了一份挂类 / 摘类');
  // 外框的规则就是设计稿那三条(w2.css,来源 pc-h5.html),本单不另写
  assert.match(read('src/components/v2/w2.css'), /^\.w2 \.pc-profile-frame \.pc-head\{margin-bottom:20px\}$/m);
});
