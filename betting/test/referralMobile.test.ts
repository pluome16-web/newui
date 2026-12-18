import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReferralMobile } from '../src/app/(member)/referral/ReferralMobile';
import type { ReferralView } from '../src/app/(member)/referral/referralView';

/**
 * 推广分销**手机形态**的守卫(2026-09-22,设计稿 `NFGG-H5-推广分销.html`)。
 *
 * 这一页上一批**刻意没转**,交接写的理由是「照搬设计稿会把『能一页页翻到底』退回成
 * 『只显示最近 N 条』」——那是 2026-09-11 返佣盘点 #6 专门修过的能力。新一版设计稿自己
 * 已经改对了(稿子里就写着游标翻页),但**这条能力仍然要有东西钉着**:它是这一页最容易
 * 在重排版时掉的一样,而掉了之后页面看起来完全正常。
 */

(globalThis as { React?: typeof React }).React = React;

const read = (f: string) => readFileSync(f, 'utf8');
const MOBILE = 'src/app/(member)/referral/ReferralMobile.tsx';
const CLIENT = 'src/app/(member)/referral/ReferralClient.tsx';
const VIEW = 'src/app/(member)/referral/referralView.ts';
const LISTS = 'src/lib/referralPlayerLists.ts';
const stripComments = (s: string) => s
  .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
  .replace(/\/\*[\s\S]*?\*\//g, '');

const RATE = { key: 'egame', label: '电子', levels: ['0.60%', '0.18%', '0.06%'], perWan: [60, 18, 6] };
const VIEW_DATA: ReferralView = {
  programState: 'on', referralCode: 'FGG7K2QA', ruleState: 'active', levelCount: 3, boostActive: false,
  ratesByCategory: [RATE], venueRates: [{ ...RATE, key: 'pg', label: 'PG Soft' }],
  minClaim: '10.00', pending: [], claimable: true, pendingUsd: '48.20', owedUsd: '0',
  effectiveInvites: 12, milestones: [{ invites: 5, reward: '5.00', awarded: true }, { invites: 30, reward: '60.00', awarded: false }],
  milestoneWagering: 1, milestoneExpiryDays: 30, total: 18,
  referrals: [
    { id: 'u1', username: 'pl***', joinedAt: '2026-09-18T00:00:00.000Z', wageredUsd: '1240.00', effective: true },
    { id: 'u2', username: 'wi***', joinedAt: '2026-09-12T00:00:00.000Z', wageredUsd: '0', effective: false },
  ],
  referralsNext: 'u1',
  earningsTotals: [{ currency: 'USD', total: '486.20' }], monthUsd: '86.40', yesterdayUsd: '12.40',
  earnings: [{ dateKey: '2026-09-20', amount: '12.40', turnoverUsd: '2066.00', byCategory: [{ key: 'egame', label: '电子', amount: '12.40' }] }],
  earningsNext: '2026-09-20',
};

/** 四个标签的内容**只在选中时渲染**,所以每条断言都要说清自己验的是哪个标签。 */
const render = (data: ReferralView, initialTab: 'home' | 'invites' | 'earn' | 'rates' = 'home') =>
  renderToStaticMarkup(createElement(ReferralMobile, {
    data, link: 'https://fgg.example/register?ref=FGG7K2QA', claiming: false, msg: null,
    moreBusy: null, moreErr: null, openDay: null, setOpenDay: () => {},
    onClaim: () => {}, onMore: () => {}, fmtDate: (s: string) => s.slice(0, 10), initialTab,
  }));

// ── A · 四个标签逐条钉 ─────────────────────────────────────────────────────

test('A① 四个页内标签一个都不能少(逐条,不合并)', () => {
  const html = render(VIEW_DATA);
  // 合成「至少有一个标签」的话,删掉其中一个照样绿,而那个标签下的整块内容对手机玩家消失。
  for (const label of ['概览', '我的邀请', '佣金明细', '比例表']) {
    assert.ok(html.includes(`>${label}</button>`) || html.includes(`${label}</button>`),
      `手机端少了「${label}」这个标签 —— 它下面那一整块内容在手机上就没有入口了`);
  }
  assert.match(html, /class="nfgg-promo-tabs"/, '标签条没复用优惠中心那个基元 —— 设计稿写着两处逐字同一份');
});

// ── B · 两端:一边有一边没有是最容易写反的形态 ──────────────────────────────

test('B① 手机那一版只在手机渲染、桌面那一版只在桌面渲染(两个方向各一条)', () => {
  const mobile = stripComments(read(MOBILE));
  assert.match(mobile, /className="space-y-3 lg:hidden"/, '手机版没限定成「只在手机」—— 桌面会同时出现两套排版');
  const client = stripComments(read(CLIENT));
  assert.match(client, /<div className="hidden space-y-3 lg:block">/, '桌面那一长条没限定成「只在桌面」—— 手机会同时出现两套排版');
  assert.match(client, /<ReferralMobile\b/, '桌面那一版没有渲染手机组件 —— 手机上这一页会是桌面排版');
});

test('B② 接口形状只有一份,两端都 import 它', () => {
  // 各写一份 interface 的形态是「接口加了个字段,只有一端读得到」,而 typecheck 不会响。
  for (const [f, why] of [[CLIENT, '桌面'], [MOBILE, '手机']] as const) {
    assert.match(stripComments(read(f)), /from '\.\/referralView'/, `${why}那一版没读共用的接口形状`);
  }
  assert.doesNotMatch(stripComments(read(MOBILE)), /^\s*interface ReferralView\b/m, '手机版自己又写了一份 ReferralView');
});

// ── C · 上一批交接点名怕丢的那条能力 ───────────────────────────────────────

test('C① 两张表在手机上都能一页页翻到底(各钉一条 —— 这是盘点 #6 修过的能力)', () => {
  const html = render(VIEW_DATA);
  // 两张表**各钉一条**:合并成「至少有一处能翻页」的话,删掉一张表的翻页照样绿,
  // 而那张表的玩家永远停在第一页(2026-09-11 盘点 #6 修的正是这个)。
  for (const [tab, why] of [['invites', '已邀请用户'], ['earn', '佣金明细']] as const) {
    const n = [...render(VIEW_DATA, tab).matchAll(/class="nfgg-record-loader"/g)].length;
    assert.equal(n, 1, `「${why}」在手机上没有「加载更多」—— 这张表的玩家永远停在第一页`);
    // 反方向:没有下一页时**不许**画出按钮(画了就是点了没反应)
    const end = render({ ...VIEW_DATA, referralsNext: null, earningsNext: null }, tab);
    assert.equal([...end.matchAll(/class="nfgg-record-loader"/g)].length, 0, `「${why}」已经到底了还画「加载更多」—— 点了没反应比没有按钮更糟`);
  }
});

test('C② 「共 N 人」与「累计佣金」用的是接口给的真数,不是这一页几行加出来的', () => {
  // 这一页只有 1 行邀请、1 行佣金,而真值是 18 人 / $486.20。
  // 拿渲染出来的行数或行内金额去写这两个数,是盘点 #6 之前的老形态。
  const invites = render(VIEW_DATA, 'invites');
  assert.ok(invites.includes('共 18 人'), '「共 N 人」没用接口给的真计数');
  assert.ok(!invites.includes('共 1 人'), '「共 N 人」是按这一页的行数算的');
  assert.ok(render(VIEW_DATA, 'home').includes('486.20'), '概览的「累计佣金」没用数据库求和的那个数');
  assert.ok(render(VIEW_DATA, 'earn').includes('486.20'), '佣金明细的「累计佣金」没用数据库求和的那个数');
});

// ── D · 两处刻意与设计稿不同,钉住别被「统一」掉 ────────────────────────────

test('D① 手机是「复制 + 分享」,没有二维码;桌面的二维码不许被一起拿掉', () => {
  // 勘误(2026-09-22 当日):这条原来钉的是**反过来**的 —— 我按「删了扫码拉人归零」把二维码
  // 留在了手机上,PO 当天推翻(「严格和原型一致」)。两个方向都要钉:手机不许有、桌面不许没有,
  // 合成一条的话下一个人「统一」时会把桌面那颗也删掉,而桌面那颗是有人用的。
  const html = render(VIEW_DATA, 'home');
  assert.ok(!html.includes('nfgg-ref-qr'), '手机端又摆上二维码了 —— 设计稿这一版是「复制 + 分享」');
  assert.doesNotMatch(stripComments(read(MOBILE)), /QRCodeSVG/, '手机端又引了二维码组件');
  assert.match(html, /class="nfgg-ref-share"/, '手机端没有「分享」按钮');
  assert.match(stripComments(read(CLIENT)), /QRCodeSVG/, '桌面那一版的二维码被一起删掉了 —— 那是电脑上唯一的扫码入口');
});

test('D①′ 分享按钮**一律渲染**,不按「浏览器支不支持」决定渲不渲染', () => {
  // 按 `navigator.share` 在不在来决定渲染,是「首渲染取一个服务端与浏览器必然不同的值」——
  // 它会让整棵在客户端重画,而页面看起来完全正常(生产只留一个压缩错误码)。
  const src = stripComments(read(MOBILE));
  const at = src.indexOf('className="nfgg-ref-share"');
  assert.ok(at > 0, '分享按钮不见了');
  const around = src.slice(Math.max(0, at - 400), at);
  assert.doesNotMatch(around, /navigator\.share\s*(&&|\?)/, '分享按钮按 navigator.share 存不存在来决定渲染 —— 那是水合失败的写法');
  // 不支持时要**给信号**,不能点了没反应
  assert.match(src, /setShareHint\(/, '分享失败 / 不支持时没有任何提示 —— 点了没反应比没有按钮更糟');
});

test('D①″ 每个下线的「有效」标记来自服务端,页面不拿投注额去猜', () => {
  const html = render(VIEW_DATA, 'invites');
  assert.ok(html.includes('有效邀请') && html.includes('未达有效'), '两档标记没有都渲染出来');
  assert.match(html, /data-effective="true"/, '有效那一档没有标记');
  assert.match(html, /data-effective="false"/, '未有效那一档没有标记');
  // 页面不许自己用投注额推断(那会把「投了一点但没充值」的人错标成有效)。
  // ⚠️ 第一版正则写的是 `wageredUsd\s*[>!=]`,而真出错时中间隔着一个右括号
  //(`Number(r.wageredUsd) > 0`),**证伪没红**。现在允许中间有别的字符,并且
  // 正面钉「两个落点都读服务端那个字段」——只钉负向的话,少接一处照样绿。
  const src = stripComments(read(MOBILE));
  // ⚠️ 这条正则改过两次,两次都记在这里,免得下一个人再放宽一次:
  //   第一版 `wageredUsd\s*[>!=]` —— 真出错时中间隔着右括号(`Number(r.wageredUsd) > 0`),**证伪没红**;
  //   第二版 `wageredUsd[^,;\n]*[<>]` —— 把**正确代码**判红了(`{formatUsd(r.wageredUsd)}</b>` 里
  //   `</b>` 的那个 `<`)。红在正确的代码上比不扫更糟,它会被人直接关掉。
  //   现在要求「比较符后面跟着一个操作数」,闭合标签的 `</` 不满足。
  assert.doesNotMatch(src, /wageredUsd\s*\)?\s*(?:[<>]=?|[!=]==?)\s*[\w'"]/,
    '页面拿累计投注去推断「有效」—— 判据是充值与投注两道门槛,只看投注会错标');
  assert.equal((src.match(/data-effective=\{r\.effective\}/g) ?? []).length, 2,
    '「有效」标记的两个落点(头像圈 / 右侧小字)不是都读服务端那个字段');
});

test('D①‴ 「有效」判据只有一份:列表与里程碑共用同一个 SQL 片段', () => {
  const src = stripComments(read('src/lib/referrals.ts'));
  assert.match(src, /function effectiveInvitePredicate\(/, '判据没有抽成共用片段');
  // 两个消费方都必须调它 —— 各写一遍的形态是「里程碑说有效 12 人,列表里只数得出 9 个打勾」
  assert.equal((src.match(/effectiveInvitePredicate\(/g) ?? []).length, 3,
    '判据片段的调用点不是「1 处定义 + 2 处使用」—— 有人又抄了一份,或者少接了一处');
  assert.match(stripComments(read(LISTS)), /effectiveInviteeIds\(/, '列表读侧没走共用判据');
});

test('D①⁗ 「本月 / 昨日」按租户时区算,且「昨日」不许拿明细第一行顶替', () => {
  const html = render(VIEW_DATA, 'earn');
  assert.ok(html.includes('本月') && html.includes('86.40'), '佣金明细没显示本月合计');
  assert.ok(html.includes('昨日') && html.includes('12.40'), '佣金明细没显示昨日合计');
  const src = stripComments(read(LISTS));
  const at = src.indexOf('export async function referralEarningsSummary');
  assert.ok(at > 0, '本月 / 昨日的读侧没了');
  const body = src.slice(at, src.indexOf('\n}', at));
  assert.match(body, /tenantTzOffsetMin\(tenant\)/, '本月 / 昨日没按租户时区算 —— 跨时区租户会整天错位');
  assert.match(body, /shiftDayKey\(today, -1\)/, '「昨日」不是按日历往前一天算的(拿明细第一行顶替的话,那一行可能是上周)');
  // 页面也不许自己从 earnings[0] 拼一个「昨日」
  assert.doesNotMatch(stripComments(read(MOBILE)), /earnings\[0\]/, '页面拿明细第一行当「昨日」—— 那一行是「最近有佣金的一天」,很可能不是昨天');
});

test('D② 未开放 / 已暂停时,手机也不摆推广码与比例(返佣盘点 #2 的产品判断,比设计稿硬)', () => {
  const paused = render({ ...VIEW_DATA, programState: 'off' }, 'home');
  assert.ok(!paused.includes('FGG7K2QA'), '已暂停还摆着推广码 —— 此刻拉人一分钱都不会产生,摆着就是在招揽');
  assert.ok(paused.includes('已暂停'), '已暂停时没有任何说明');
});

test('D③ 规则调整中:不列比例(列一个即将作废的比例比不列更糟)', () => {
  const adj = render({ ...VIEW_DATA, ruleState: 'adjusting' }, 'rates');
  assert.ok(!adj.includes('0.60%'), '规则调整中仍然列出了比例');
  assert.ok(adj.includes('规则调整中'), '规则调整中没有说明');
});

// ── E · 「下线有效投注」那个数的口径 ───────────────────────────────────────

test('E① 「下线有效投注」读 turnoverCents,且那条查询刻意不带 amountCents>0 滤网', () => {
  const src = stripComments(read(LISTS));
  const at = src.indexOf('turnoverCents: true');
  assert.ok(at > 0, '读侧不再求 turnoverCents 的和 —— 手机那一行会渲染出 undefined');
  // 取这条 groupBy 的 where:它**不许**带 amountCents 滤网。带了的话数会比真实投注小,
  // 而玩家拿它对账时对不上的是「投注额」本身 —— 比「佣金比预期少」更像我方在藏数。
  const start = src.lastIndexOf('prisma.referralDailyEarning.groupBy', at);
  const block = src.slice(start, at);
  // ⚠️ 第一版这条**证伪没红**:断言写的是「这一段里不许出现 amountCents」,
  // 而把 where 换成 `{ ...where, … }` 时,`amountCents` 这几个字**根本不出现在这一段里** ——
  // 它藏在上面那个 `where` 常量里。钉那个会展开成滤网的写法本身,才钉得住。
  assert.doesNotMatch(block, /\.\.\.where/, '求投注额的那条查询把带 amountCents 滤网的 where 展开进来了 —— 佣金为 0 的那些行(封顶 / 无比例)的投注会被漏掉');
  assert.match(block, /currency: ACCOUNT_CURRENCY/, '求投注额的那条查询没有显式写出筛选条件 —— 它必须自己写全,不许借上面那个带滤网的 where');
  assert.match(block, /dateKey: \{ in: dayKeys \}/, '求投注额的那条查询没有限定在本页这几天里');
  // 接口形状里也要有,否则只有一端读得到
  assert.match(read(VIEW), /turnoverUsd: string;/, '共用的接口形状里没有 turnoverUsd');
  assert.ok(render(VIEW_DATA, 'earn').includes('2,066.00'), '手机端没把「下线有效投注」渲染出来');
});

// ── F · 每页只有一个 h1(页头那一个),手机版不许再加 ────────────────────────

test('F① 手机版一个 h1 都不许有 —— 这一页的 h1 在 MemberHeader 那里', () => {
  for (const tab of ['home', 'invites', 'earn', 'rates'] as const) {
    assert.equal((render(VIEW_DATA, tab).match(/<h1\b/g) ?? []).length, 0,
      `「${tab}」标签里写了 h1 —— 与页头那个叠起来,一页就有两个主标题`);
  }
  assert.match(read('src/app/(member)/referral/page.tsx'), /<MemberHeader\b/, '页头组件被删了,那这一页就没有 h1 了');
});
