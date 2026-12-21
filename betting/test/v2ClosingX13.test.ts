import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { V2SurfacesProvider, type V2Member } from '../src/components/v2/common/V2Surfaces';
import { V2BrandProvider } from '../src/components/v2/common/V2Brand';
import { HomeMobile, type HomeMobileProps } from '../src/components/v2/pages/home/HomeMobile';
import { HomeWide } from '../src/components/v2/pages/home/HomeWide';
import { toAwardCards, type V2FeedItem } from '../src/components/v2/pages/home/awards';
import { MePage } from '../src/components/v2/pages/me/MePage';
import { playerUiV2Help } from '../src/app/admin/settings/SettingsForm';
import { v2ActionTarget } from '../src/lib/v2/actions';
import { COMING_SOON_TEXT } from '../src/lib/v2/comingSoon';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';

// X13 · /v2 收尾杂项(§7 Q11 · D-712;任务卡 docs/campaigns/2026-12-19-new-ui-v2/task-X13-v2收尾杂项.md)。
// 编号对应卡第 2 节「新测试」①–⑧,报错文案以「①」…「⑧」开头。每项各自断言,不合并成一条全文件正则(纪律 ②⁷)。
// ② 6①B(近期获奖无数据整块不画)与 ⑤ 8①B(优惠卡起止日期)本单**停下来报**、未落地,这两项的测试不在本文件(见 verify/X13/summary.md)。
// X13 新加的 `v2AwardHref` 用**动态导入**取:修前它不存在时只让 ③ 各自红,不把整份文件一起炸掉。

(globalThis as { React?: typeof React }).React = React;

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

const AWARDS = 'src/components/v2/pages/home/awards.ts';
const HOME_PAGE = 'src/components/v2/pages/home/HomePage.tsx';
const LOBBY = 'src/components/v2/pages/games/GamesLobby.tsx';
const ME = 'src/components/v2/pages/me/MePage.tsx';
const OFFERS = 'src/components/v2/pages/offers/OffersPage.tsx';

const MEMBER: NonNullable<V2Member> = { username: 'x13-fixture-user', balance: '$12.00' };
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
function inShell(child: ReactElement, member: V2Member = MEMBER): string {
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
    createElement(V2BrandProvider, { brand: { name: '癸站', wide: null, mark: null } },
      createElement(V2SurfacesProvider, { member, wide: null, children: child }))));
}
const mobile = (p: Partial<HomeMobileProps> = {}) => renderToStaticMarkup(createElement(HomeMobile, {
  member: null, banners: [], awards: { kind: 'loading' }, awardsPaused: false, unread: 0, notice: null, ...p,
}));

/** 一条获奖数据:游戏码 `dice`、展示名 `Dice`(两者不同,才分得清卡片带的是码还是名)。 */
const FEED: V2FeedItem[] = [
  { id: 'r1', game: 'Dice', gameCode: 'dice', player: 'p2***', currency: 'USDT', bet: '200', payout: '12345.6', multiplier: 61.728 },
];

type AwardsModule = typeof import('../src/components/v2/pages/home/awards');
async function awardHrefFn(): Promise<(code: string) => string> {
  const mod = (await import('../src/components/v2/pages/home/awards')) as Partial<AwardsModule> & Record<string, unknown>;
  const fn = mod.v2AwardHref;
  assert.ok(typeof fn === 'function', '③ awards.ts 里没有 v2AwardHref(点获奖卡去哪还没有一份口径)');
  return fn as (code: string) => string;
}

// ── ① 2A 叫法:「区块链」→「链游」 ─────────────────────────────────────────

test('① 2A 数同类:/v2 源码的字符串里一处「区块链」都没有(注释豁免)', () => {
  const files = repoFiles(/^src\/(?:components\/v2|app\/v2)\/.*\.tsx?$/);
  assert.ok(files.includes('src/components/v2/pages/home/HomeMobile.tsx'), '① 扫描面里没有 HomeMobile.tsx —— 扫描面塌了');
  const hits = files.filter((f) => code(read(f)).includes('区块链'));
  assert.deepEqual(hits, [], `① 这些 /v2 文件还写着「区块链」(应与大厅、宽屏侧栏一致叫「链游」):${hits.join(' ')}`);
});

test('① 2A 手机首页小入口(games/chain)读出来与显示出来都是「链游」', () => {
  for (const member of [null, MEMBER]) {
    const html = mobile({ member });
    const entry = html.match(/<div class="f58" data-action="games\/chain" role="button" tabindex="0" aria-label="([^"]+)">[\s\S]*?<p class="f63">([^<]+)<\/p>/);
    assert.ok(entry, `① ${member ? '已登录' : '访客'}手机首页找不到 games/chain 那个入口`);
    assert.equal(entry[1], '链游', `① ${member ? '已登录' : '访客'}手机首页 games/chain 入口的读屏名是「${entry[1]}」,不是「链游」`);
    assert.equal(entry[2], '链游', `① ${member ? '已登录' : '访客'}手机首页 games/chain 入口显示的是「${entry[2]}」,不是「链游」`);
  }
});

// ── ③ 6②B 点获奖卡:直接进那款游戏,规则与大厅点游戏卡相同 ──────────────────

test('③ 6②B 接线:获奖卡地址出自大厅点游戏卡同一个函数 v2PlayLoginHref(不另拼地址)', () => {
  const awards = code(read(AWARDS));
  const fn = regionFrom(awards, 'export function v2AwardHref', '\n}\n', '③ v2AwardHref');
  assert.match(fn, /return v2PlayLoginHref\(V2_AWARD_HALL, code\);/, '③ v2AwardHref 没有直接用大厅的 v2PlayLoginHref(另写了一份地址拼法)');
  assert.doesNotMatch(fn, /\/v2\/|`|encodeURIComponent/, '③ v2AwardHref 里自己拼了地址');
  assert.match(awards, /^import \{ v2PlayLoginHref \} from '@\/components\/v2\/pages\/games\/hallMap';$/m, '③ awards.ts 没从大厅的 hallMap 引 v2PlayLoginHref');
  // 前提:大厅点游戏卡(访客)用的就是这一个函数
  assert.match(code(read(LOBBY)), /else router\.push\(v2PlayLoginHref\(cat, g\.code\)\);/, '③ 前提变了:大厅访客点游戏卡不再走 v2PlayLoginHref');
});

test('③ 6②B 接线:首页注册 award/ 动作 —— 已登录整页跳、访客 router.push,两条都用 v2AwardHref 那一个地址', () => {
  const page = code(read(HOME_PAGE));
  const h = regionFrom(page, "useV2Action('award/'", '});', '③ 首页 award/ 动作');
  assert.match(h, /const href = v2AwardHref\(code\);/, '③ 首页点获奖卡没用 v2AwardHref 算地址');
  assert.match(h, /if \(member\) window\.location\.assign\(href\);\s*else router\.push\(href\);/, '③ 点获奖卡的已登录 / 访客分支与大厅点游戏卡不同(大厅:已登录整页跳、访客 router.push)');
});

test('③ 6②B 喂一条获奖数据:手机卡与宽屏行都带那款游戏的码,地址指向那款游戏(访客 → 登录 → 回来进游戏)', async () => {
  const v2AwardHref = await awardHrefFn();
  const cards = toAwardCards(FEED);
  const m = mobile({ awards: { kind: 'ready', cards } });
  assert.match(m, /<div class="f45" data-action="award\/dice" role="button" tabindex="0" aria-label="[^"]*Dice"/, '③ 手机获奖卡的动作没带游戏码 dice(还在去电子大厅?)');
  assert.ok(!m.includes('class="f45" data-action="games/slots"'), '③ 手机获奖卡还在去电子大厅');
  const w = renderToStaticMarkup(createElement(HomeWide, { banners: [], awards: { kind: 'ready', cards } }));
  assert.match(w, /<button type="button" class="pc-win" data-action="award\/dice"/, '③ 宽屏获奖行的动作没带游戏码 dice(还在去电子大厅?)');
  assert.ok(!w.includes('class="pc-win" data-action="games/slots"'), '③ 宽屏获奖行还在去电子大厅');
  const href = v2AwardHref('dice');
  assert.equal(href, '/v2/login?next=%2Fv2%2Fgames%2Fslots%3Fplay%3Ddice', '③ 获奖卡地址不是「登录 → 回大厅 ?play=dice」那一条');
  const next = new URL(href, 'http://x').searchParams.get('next');
  assert.equal(new URL(next ?? '/', 'http://x').searchParams.get('play'), 'dice', '③ 登录后回来时带的不是那款游戏');
});

// ── ④ 7①A 后台开关说明补一句 ───────────────────────────────────────────────

test('④ 7①A 开关说明写明「没有分类」的游戏新版同样不显示', () => {
  for (const halls of [['棋牌', '加密指数', '原创'], []]) {
    assert.ok(playerUiV2Help(halls, null).includes('没有分类'), `④ 开关说明(厅名 ${halls.length} 个)没提「没有分类」的游戏`);
  }
});

test('④ 7①A 开关说明写明「自建分类」里的游戏新版同样不显示', () => {
  for (const halls of [['棋牌', '加密指数', '原创'], []]) {
    assert.ok(playerUiV2Help(halls, null).includes('自建分类'), `④ 开关说明(厅名 ${halls.length} 个)没提租户「自建分类」里的游戏`);
  }
});

// ── ⑥ 2-1 删「请先登录」死分支 ─────────────────────────────────────────────

test('⑥ 2-1 公共分派:访客点充值不再返回「请先登录」(访客充值只由外壳 v2GuestDepositHref 一份处理)', () => {
  for (const a of ['deposit', 'wallet-deposit']) {
    const t = v2ActionTarget(a, false);
    assert.ok(!(t.kind === 'comingSoon' && t.text === '请先登录'), `⑥ v2ActionTarget('${a}', 访客) 还返回「请先登录」那一支`);
    assert.deepEqual(t, { kind: 'comingSoon', title: '充值', text: COMING_SOON_TEXT }, `⑥ v2ActionTarget('${a}', 访客) 不是与已登录同一句「暂未开放」`);
  }
  assert.ok(!code(read('src/lib/v2/actions.ts')).includes('请先登录'), '⑥ actions.ts 里还有「请先登录」');
});

// ── ⑦ 2-6 眼睛读屏名 ───────────────────────────────────────────────────────

test('⑦ 2-6 手机「我的」眼睛读屏名:隐藏金额(默认显示时)', () => {
  const html = inShell(createElement(MePage, { name: '癸', joinNote: '加入癸站的第1天', vip: null, profit: { 今日: '0', 近3天: '0', 近7天: '0' } as never }));
  assert.match(html, /data-action="balance" role="button" tabindex="0" aria-label="隐藏金额" aria-pressed="false"/, '⑦ 手机眼睛按钮读屏名不是「隐藏金额」');
});

test('⑦ 2-6 手机「我的」眼睛读屏名两态:隐藏金额 / 显示金额', () => {
  const mob = regionFrom(code(read(ME)), 'function MeMobile', 'function MoreRow', '⑦ MeMobile');
  assert.match(mob, /data-action="balance" role="button" tabIndex=\{0\} aria-label=\{hidden \? '显示金额' : '隐藏金额'\}/, '⑦ 手机眼睛按钮两态读屏名不是「显示金额 / 隐藏金额」');
});

test('⑦ 2-6 宽屏「我的」眼睛读屏名两态:隐藏金额 / 显示金额', () => {
  const wide = regionFrom(code(read(ME)), 'function MeWide', 'export function MePage', '⑦ MeWide');
  assert.match(wide, /<button type="button" data-action="balance" aria-label=\{hidden \? '显示金额' : '隐藏金额'\}/, '⑦ 宽屏眼睛按钮两态读屏名不是「显示金额 / 隐藏金额」');
});

test('⑦ 2-6 「我的」页不再有「隐藏钱包余额 / 显示钱包余额」', () => {
  assert.ok(!/(隐藏|显示)钱包余额/.test(code(read(ME))), '⑦ MePage.tsx 里还有「隐藏 / 显示钱包余额」');
});

// ── ⑧ 2-8 T02c #4 宽屏优惠页骨架挂 pc-profile-frame ───────────────────────

test('⑧ 2-8 宽屏优惠页正文挂载时给外壳骨架挂 pc-profile-frame(与个人中心同一个 useV2ProfileFrame)', () => {
  const src = code(read(OFFERS));
  const wide = regionFrom(src, 'function OffersWide', 'export function OffersPage', '⑧ OffersWide');
  assert.match(wide, /const root = useV2ProfileFrame<HTMLElement>\(\);\s+return \(\s+<main ref=\{root\} className="pc-offers"/, '⑧ 宽屏优惠页正文没挂 pc-profile-frame');
  assert.match(code(read(ME)), /useV2ProfileFrame/, '⑧ 前提变了:个人中心不再用 useV2ProfileFrame');
});
