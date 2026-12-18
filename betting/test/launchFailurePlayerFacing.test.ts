import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { regionFrom, fnBody } from './sliceAt';
import { DomainError } from '../src/lib/domainError';
import {
  LAUNCH_FAILURE_REASONS, LAUNCH_FAILURE_REASON_LABELS, LAUNCH_FAILURE_PLAYER_COPY,
  launchFailureReason, launchFailureBreakdown, type LaunchFailureReason,
} from '../src/lib/launchFailureSpec';
import { LaunchFailureView } from '../src/components/games/LaunchFailureView';
import { providerBackUrl, launchHostnameOf } from '../src/lib/launchBackUrlSpec';
import { fundsHoldNextStep } from '../src/lib/fundsHoldNoticeSpec';

// 战役「三方游戏修复」T03 的守卫(盘点 #8 #16 #17 #21)。
//
// 四件事,每件都是 typecheck / 单测 / E2E 全绿也看不见的形态:
//  A · 启动失败页把错误原文印给玩家(「请联系技术」、后台菜单路径、对方英文、provider_http_502);
//  B · 「未上架」那一支不发失败事件,适配器的「游戏不存在」落「未知」,运营没有按原因的占比;
//  C · 资金保护的欠款档能自助解除,横幅却让玩家去排队;
//  D · EliteHubz 的返回地址读部署变量,多品牌部署下玩家点返回会落到别的品牌。
//
// 判定口径一律喂真数据跑(纪律 ②ˣ),接线再各钉一条(纪律 ②⁗);按落点各钉,不合并(纪律 ②⁷)。

const read = (f: string) => readFileSync(f, 'utf8');
/** 去注释:块注释(含 JSX 注释)+ 行注释。注释里正解释着「原来印了 e.message」,不能让它喂饱或误伤守卫。 */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');

const LAUNCH_PAGE = 'src/app/games/launch/[code]/page.tsx';
const VIEW = 'src/components/games/LaunchFailureView.tsx';
const CLIENT = 'src/app/admin/analytics/AnalyticsClient.tsx';
const QUERY = 'src/lib/analyticsQuery.ts';
const EH_CLIENT = 'src/integrations/elitehubz/client.ts';
const CG_CLIENT = 'src/integrations/cryptogame/client.ts';
const ACCOUNT = 'src/app/(member)/account/page.tsx';

/** 玩家页上不许出现的东西:后台路径、写给技术的话、对方原文里的内部码、方位词。 */
const FORBIDDEN = ['平台后台', '请联系技术', 'provider_http_', '右下角', '游戏供应商」', '错误码'];

class FakeProviderError extends DomainError {}

// tsx 按经典 JSX 转换编译 .tsx 组件(`React.createElement`),而组件是照 Next 的自动运行时写的、不 import React。
// 只在测试里补一个全局,组件本身不为测试改写法。
(globalThis as { React?: typeof React }).React = React;

/**
 * 每个类别一件「真的会被抛出来」的错误。原文取自两家适配器 / launch.ts 的实际措辞 ——
 * 故意挑最脏的那几句(带后台路径、带「请联系技术」、带对方英文、带 provider_http_),
 * 验的就是它们一个字都进不了玩家页。`unavailable` 不来自错误,是启动页自己的闸。
 */
const THROWN: Record<Exclude<LaunchFailureReason, 'unavailable'>, unknown> = {
  deployment_off: new Error('本部署不提供第三方游戏'),
  not_found: new Error('游戏不存在'),
  upstream_off: new Error('游戏暂时不可用(供应商维护中)'),
  unsupported_provider: new Error('暂不支持的游戏供应商: acme'),
  provider_not_configured: new FakeProviderError('游戏供应商尚未接入 —— 平台后台「游戏供应商」→ cryptogame 的接口地址 / 运营商账号 / 签名密钥未配齐'),
  provider_rejected: new FakeProviderError('供应商未能识别该玩家(1002)—— 重进无效,请联系技术:多为我方回调地址未登记或不可达'),
  network: new TypeError('fetch failed'),
  unknown: new Error('供应商未返回启动地址'),
};

const render = (reason: LaunchFailureReason, supportEnabled: boolean) =>
  renderToStaticMarkup(createElement(LaunchFailureView, { reason, supportEnabled }));
const textOf = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ');

// ── A · 启动失败页 ─────────────────────────────────────────────────────────

test('A① 每个类别:错误被归到该类别,页面渲染的正是玩家文案表那一句,原文一个字都不出现', () => {
  for (const reason of LAUNCH_FAILURE_REASONS) {
    let original = '';
    if (reason !== 'unavailable') {
      const err = THROWN[reason];
      assert.equal(launchFailureReason(err), reason, `夹具归类错了:${String(err)} 应归到 ${reason}`);
      original = err instanceof Error ? err.message : String(err);
    }
    for (const support of [true, false]) {
      const html = render(reason, support);
      const text = textOf(html);
      assert.ok(text.includes(LAUNCH_FAILURE_PLAYER_COPY[reason].text), `${reason}:页面上没有玩家文案表里那一句`);
      if (original) assert.ok(!text.includes(original), `${reason}:错误原文被印到了玩家页上`);
      for (const bad of FORBIDDEN) assert.ok(!text.includes(bad), `${reason}:玩家页上出现了「${bad}」`);
      assert.doesNotMatch(text, /[A-Za-z]/, `${reason}:玩家页上出现了英文(对方原文 / 内部代号)`);
    }
  }
});

test('A② 玩家文案表覆盖全部类别,每条都干净,且与写给运营的名字是两份', () => {
  assert.ok(LAUNCH_FAILURE_REASONS.length >= 9, '类别清单塌了 —— 前置断言,防空转');
  for (const reason of LAUNCH_FAILURE_REASONS) {
    const copy = LAUNCH_FAILURE_PLAYER_COPY[reason];
    assert.ok(copy && copy.text.trim().length >= 8, `玩家文案表缺类别「${reason}」—— 那一类失败时玩家看到的会是空白`);
    for (const bad of FORBIDDEN) assert.ok(!copy.text.includes(bad), `${reason} 的玩家文案里有「${bad}」`);
    assert.doesNotMatch(copy.text, /[A-Za-z]/, `${reason} 的玩家文案里有英文`);
    assert.doesNotMatch(copy.text, /网络/, `${reason}:连不上的是我方服务器与游戏商之间,不许让玩家去查自己的网络`);
    assert.doesNotMatch(copy.text, /\d/, `${reason}:玩家文案里写了数字(时长 / 错误码)`);
    assert.notEqual(copy.text, LAUNCH_FAILURE_REASON_LABELS[reason], `${reason}:玩家文案与运营名字合成了一份`);
  }
});

test('A③ 适配器 launchUrl 抛出的每一句裸错误都已归类(新加一句没登记会红)', () => {
  // 期望表写在守卫里,与 `launchFailureSpec` 的表独立(守卫不许和被验对象共用同一张表)。
  // 「未返回启动地址」两句**刻意**留在未知:对方回了成功却没给地址,不是拒绝、不是连不上、也不是我方没配。
  const EXPECTED: Record<string, LaunchFailureReason> = {
    '游戏不存在': 'not_found',
    '供应商未返回启动地址': 'unknown',
    '供应商未返回 gameUrl': 'unknown',
    '供应商返回相对地址,但平台后台「游戏供应商」→ EliteHubz 未配置「游戏站域名」': 'provider_not_configured',
  };
  const found = new Set<string>();
  for (const f of [EH_CLIENT, CG_CLIENT]) {
    const body = regionFrom(code(f), 'async launchUrl(', '\n  }\n', `${f} 的 launchUrl`);
    for (const m of body.matchAll(/throw new Error\('([^']+)'\)/g)) found.add(m[1]);
  }
  assert.ok(found.size >= 3, `只从两家 launchUrl 里扫到 ${found.size} 句 —— 扫描面塌了`);
  for (const msg of found) {
    assert.ok(msg in EXPECTED, `适配器新抛了一句「${msg}」,没归类 —— 它会落进「未知」,占比读错`);
    assert.equal(launchFailureReason(new Error(msg)), EXPECTED[msg], `「${msg}」归到了 ${launchFailureReason(new Error(msg))}`);
  }
  // 对方的业务错误(DomainError)恰好含「游戏不存在」时,仍是「供应商拒绝」—— 适配器那张表不许抢走它。
  assert.equal(launchFailureReason(new FakeProviderError('游戏不存在(905)')), 'provider_rejected');
});

test('A④ 启动页不许渲染错误原文(任何 .message 写法都不行)', () => {
  const src = code(LAUNCH_PAGE);
  assert.doesNotMatch(src, /\.message\b/, '启动页又读了错误的 .message —— 原文会印给玩家');
  assert.doesNotMatch(src, /String\(\s*e\s*\)|\{\s*e\s*\}/, '启动页把错误对象直接转成了文字');
});

test('A⑤ 两个失败分支各渲染一次失败页组件,标题只有组件里那一个 h1', () => {
  const src = code(LAUNCH_PAGE);
  assert.doesNotMatch(src, /<h1\b/, '启动页自己写了 h1 —— 与失败页组件叠在一起会出两个');
  const unavailable = regionFrom(src, 'if (!game || !available) {', '\n  }\n', '启动页:未上架分支');
  // 勘误(2026-09-22 NFGG 手机批):失败页按设计稿加了页头(返回键 + 游戏名 + 分类),
  // 所以这两处多传了 `name` / `sub`。**两支刻意不一样**,别顺手统一成同一串:
  //  · 未上架那一支的 `game` **可能是 null**(目录里查无此码),所以只能 `game?.name`、没有分类;
  //  · catch 那一支已经过了 `!game` 那道闸,`game` 必然在,分类也解析得出来。
  // 写成 `game.name` 的话未上架那一支会在运行时炸,而 typecheck 看不出来(可选链被抹掉了)。
  assert.match(unavailable, /<LaunchFailureView reason="unavailable" supportEnabled=\{supportEnabled\} name=\{game\?\.name\} \/>/, '未上架分支没渲染失败页组件(或把 game?.name 写成了 game.name —— 那一支 game 可能是 null)');
  const catchBlock = regionFrom(src, '} catch (e) {', '\n  }\n', '启动页:catch 分支');
  // 勘误(2026-09-23,PO 定电脑端严格照原型):catch 那一支再多传 `code`(电脑端游戏头图标方块画与游戏厅卡片同一个 emoji,手机不读它)。
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop 第 4 条):catch 那一支多传了 `vendor`(**只进电脑端游戏头**,手机页头仍只写名字 + 分类)。
  assert.match(catchBlock, /<LaunchFailureView reason=\{launchFailureReason\(e\)\} supportEnabled=\{supportEnabled\} name=\{game\.name\} sub=\{cat\.label\} vendor=\{game\.vendorName \?\? providerLabel\(game\.provider\)\} code=\{game\.code\} \/>/, 'catch 分支没按类别渲染失败页组件');
  assert.equal((src.match(/<LaunchFailureView\b/g) ?? []).length, 2, '失败页组件不是恰好渲染两处');
  assert.equal((code(VIEW).match(/<h1\b/g) ?? []).length, 1, '失败页组件里的 h1 不是恰好一个');
  for (const reason of LAUNCH_FAILURE_REASONS) {
    assert.equal((render(reason, true).match(/<h1\b/g) ?? []).length, 1, `${reason}:渲染出来的 h1 不是恰好一个`);
  }
});

test('A⑥ 客服入口:失败页有 SupportEntry(全屏宽渲染,不带 lg:hidden),跟着租户开通走', () => {
  const html = render('provider_rejected', true);
  // 勘误(2026-09-20):原来断言这颗按钮**带** lg:hidden(手机才有,桌面靠悬浮球)。上午悬浮球全端隐藏时改成断言**不带**,晚上球加回桌面后**有意保留**这个第二个门。
  assert.match(html, /<button[^>]*>[\s\S]*?在线客服/, '失败页没有客服入口 —— 手机玩家一个入口都没有');
  assert.doesNotMatch(html, /<button[^>]*class="[^"]*\blg:hidden\b[^"]*"[^>]*>[\s\S]*?在线客服/, '失败页的客服入口又带了 lg:hidden —— 桌面玩家在启动失败页没有客服入口');
  assert.match(code(VIEW), /\{supportEnabled && <SupportEntry variant="link" \/>\}/, '失败页的客服入口不跟租户开通走,或被删了');
  assert.match(code(LAUNCH_PAGE), /const supportEnabled = isSupportEnabled\(tenant\);/, '启动页没用与悬浮球同一个判定算「接没接客服」');
  // 没接客服:入口与「联系在线客服」那句话都不出现 —— 不许指一个不存在的门。
  const off = textOf(render('provider_rejected', false));
  assert.ok(!off.includes('在线客服'), '租户没接客服,页面却让玩家联系在线客服');
});

test('A⑦ 客服面板仍然注入:启动页不在「不注入客服」的分支里(点入口要能弹出面板);悬浮球只在 <1024px 隐藏', () => {
  // 读原文不去注释:布局里有含「/*」的字符串,去块注释的正则会把整段代码当注释吞掉。
  const layout = read('src/app/layout.tsx');
  const bare = /const isBare = ([^;\n]+);/.exec(layout);
  assert.ok(bare, '找不到布局里 isBare 的判定 —— 守卫失去目标');
  assert.doesNotMatch(bare[1], /games/, '布局把 /games 下的页面划进了「不注入客服」的分支 —— 启动页点客服入口会没有面板');
  assert.match(layout, /<SupportWidget\b/, '布局不再注入客服 widget —— 所有客服入口都会点了没反应');
  const css = read('src/app/globals.css');
  // 勘误(2026-09-23):隐藏悬浮球的规则现在有**两条,各管各的**,所以不能再笼统地数「恰好一条」:
  //   ① 按屏宽 —— `<1024px` 隐藏(桌面留球,PO 2026-09-20 定);
  //   ② 伪全屏期间 —— 玩家在全屏玩游戏,球会压在画面上。
  // 分开钉:**按屏宽那条仍然只许有一条**(多一条就说明有人又在别处把桌面的球干掉了),
  // 全屏那条必须**挂着 `html.nfgg-pseudo-fs` 前缀**(去掉前缀就成了无条件隐藏,桌面的球没了)。
  const allHides = [...css.matchAll(/([^\n{}]*)\.ai-support-bubble[^{]*\{\s*display:\s*none/g)];
  const fsHides = allHides.filter((m) => m[1].includes('nfgg-pseudo-fs'));
  const hides = allHides.filter((m) => !m[1].includes('nfgg-pseudo-fs'));
  assert.equal(hides.length, 1, '按屏宽隐藏悬浮球的规则不是恰好一条');
  assert.equal(fsHides.length, 1, '伪全屏期间隐藏悬浮球的规则不是恰好一条(去掉 html.nfgg-pseudo-fs 前缀的话,桌面的球会被无条件干掉)');
  // 勘误(2026-09-20 晚 PO 定桌面加回球):上午改成「必须不在任何媒体查询里」(全端隐藏),晚上回到原判据 ——
  // 隐藏规则**必须**包在 max-width:1023.98px 里(桌面留球);裸写会把桌面的球也干掉。
  assert.match(css, /@media\s*\(max-width:\s*1023\.98px\)\s*\{\s*\.ai-support-bubble\s*\{[^}]*display:\s*none/,
    '悬浮球的隐藏规则不在「<1024px」媒体查询里 —— 桌面的球被误杀了(PO 2026-09-20 晚定桌面加回)');
});

test('A⑧ 未上架分支补发失败事件,类别是 unavailable', () => {
  const src = code(LAUNCH_PAGE);
  const unavailable = regionFrom(src, 'if (!game || !available) {', '\n  }\n', '启动页:未上架分支');
  assert.match(unavailable, /AnalyticsEvents\.gameLaunchFailed\(prisma, \{[\s\S]*?reason: 'unavailable',[\s\S]*?\}\)\.catch\(\(\) => \{\}\);/,
    '未上架分支没发 game.launch_failed(或没吞异常)—— 玩家点了没打开,行为数据里一条都没有');
});

// ── B · 启动失败 · 按原因占比 ───────────────────────────────────────────────

test('B① 10 次打开 + 3 次失败(A 类 2、B 类 1)→ 失败率 30%、A 占 67%、B 占 33%', () => {
  const r = launchFailureBreakdown({
    launched: 7,
    failedByReason: [{ reason: 'network', count: 1 }, { reason: 'provider_rejected', count: 2 }],
  });
  assert.equal(r.opens, 10);
  assert.equal(r.failures, 3);
  assert.equal(r.failureRate, 0.3);
  assert.deepEqual(r.rows.map((x) => [x.reason, x.count, Math.round(x.share * 100)]), [['provider_rejected', 2, 67], ['network', 1, 33]]);
  // 没人打开过:失败率不是 0%,是没有。
  assert.equal(launchFailureBreakdown({ launched: 0, failedByReason: [] }).failureRate, null);
  // 库里认不出的原因(老版本写入)并进「未知」,不单列一个英文键。
  const legacy = launchFailureBreakdown({ launched: 0, failedByReason: [{ reason: 'gone_reason', count: 1 }, { reason: null, count: 1 }, { reason: 'unknown', count: 1 }] });
  assert.deepEqual(legacy.rows.map((x) => [x.reason, x.count]), [['unknown', 3]]);
});

test('B② 占比表的原因中文名只从 LAUNCH_FAILURE_REASON_LABELS 来,页面不许另写一份', () => {
  for (const reason of LAUNCH_FAILURE_REASONS) {
    const r = launchFailureBreakdown({ launched: 0, failedByReason: [{ reason, count: 1 }] });
    assert.equal(r.rows[0].label, LAUNCH_FAILURE_REASON_LABELS[reason], `${reason} 的名字不是运营名字表里那一个`);
  }
  const client = code(CLIENT);
  for (const [reason, label] of Object.entries(LAUNCH_FAILURE_REASON_LABELS)) {
    assert.ok(!client.includes(`'${label}'`) && !client.includes(`"${label}"`) && !client.includes(`>${label}<`),
      `行为数据页手写了原因名「${label}」(${reason})—— 名字只许由服务端从名字表给`);
  }
  assert.match(client, /dataIndex: 'label'/, '占比表没有渲染服务端给的 label');
});

test('B③ 聚合在库里做:带租户作用域 + 时间窗下界,只数三方,并接进行为概览', () => {
  const src = code(QUERY);
  const body = fnBody(src, 'launchFailureStats', '启动失败聚合');
  assert.match(body, /"tenantId" = \$\{tenantId\}/, '启动失败聚合没带租户条件 —— 会数到别的租户');
  assert.match(body, /"occurredAt" >= \$\{since\}::timestamptz AT TIME ZONE 'UTC'/, '启动失败聚合没带时间窗下界(或裸绑 Date 会偏 8 小时)');
  assert.match(body, /payload->>'kind' = 'provider'/, '启动失败聚合没只数三方 —— 自研的打开会稀释失败率');
  assert.match(body, /GROUP BY 1, 2/, '启动失败聚合没在库里分组');
  assert.doesNotMatch(body, /findMany\(/, '启动失败聚合把事件拉回了内存');
  const ov = fnBody(src, 'overview', '行为概览');
  assert.match(ov, /launchFailureStats\(tenantId, since\),/, '行为概览没接启动失败聚合 —— 页面那块永远是空的');
});

test('B④ 占比表每列都写 width,scroll.x 恰好等于列宽之和', () => {
  const client = code(CLIENT);
  const cols = regionFrom(client, 'const LF_COLS = [', '];', '占比表列定义');
  const widths = [...cols.matchAll(/width: (COL_NAME|COL\.num|COL\.money|COL\.tag)\b/g)].map((m) => m[1]);
  assert.equal(widths.length, (cols.match(/title:/g) ?? []).length, '占比表有列没写档位宽度');
  assert.match(client, new RegExp(`const LF_SCROLL_X = ${widths.map((w) => w.replace('.', '\\.')).join(' \\+ ')};`), 'scroll.x 不等于列宽之和');
});

// ── C · 资金保护横幅 ────────────────────────────────────────────────────────

test('C① 欠款档说清充值补平自动解除;其它档照旧联系在线客服', () => {
  assert.match(fundsHoldNextStep('negative_balance'), /充值补平后自动解除/, '欠款档没说清可以自助解除 —— 玩家会被引去排队');
  assert.doesNotMatch(fundsHoldNextStep('negative_balance'), /联系在线客服/, '欠款档仍在让玩家联系在线客服');
  assert.match(fundsHoldNextStep('unanchored_credit'), /联系在线客服/, '无锚入账档必须人工处理,却没指向客服');
  assert.match(fundsHoldNextStep('some_future_reason'), /联系在线客服/, '认不出的原因没按「需要人工」处理');
});

test('C② 账户页横幅接的是分档那半句,标题两档共用', () => {
  const page = code(ACCOUNT);
  const block = regionFrom(page, '{user.fundsHoldReason && (', '<UserCard', '账户页保护态横幅');
  assert.match(block, /账户处于资金保护中/, '横幅标题变了');
  assert.match(block, /\{fundsHoldNextStep\(user\.fundsHoldReason\)\}/, '横幅没按原因分档 —— 欠款档玩家看不到可以自助解除');
  assert.doesNotMatch(block, /请联系在线客服协助处理/, '横幅里又写死了通用那半句');
});

// ── D · EliteHubz 返回地址 ──────────────────────────────────────────────────

const base = { appUrl: 'https://deploy.example.com/', path: '/games', tenantId: 't-a' };

test('D① 请求 Host 属于本租户 → 用它;属于别的租户 / 任意串 → 回落 APP_URL', () => {
  assert.equal(providerBackUrl({ ...base, reqHost: 'brand-a.example.com', forwardedProto: 'https', hostOwnerTenantId: 't-a' }), 'https://brand-a.example.com/games');
  assert.equal(providerBackUrl({ ...base, reqHost: 'a.localhost:3100', forwardedProto: null, hostOwnerTenantId: 't-a' }), 'http://a.localhost:3100/games');
  assert.equal(providerBackUrl({ ...base, reqHost: 'brand-b.example.com', forwardedProto: 'https', hostOwnerTenantId: 't-b' }), 'https://deploy.example.com/games',
    '别的租户的域名被当成了返回地址 —— 玩家会被送到另一个品牌');
  assert.equal(providerBackUrl({ ...base, reqHost: 'evil.example.net', forwardedProto: 'https', hostOwnerTenantId: null }), 'https://deploy.example.com/games',
    '没登记的域名被当成了返回地址 —— 这是开放跳转');
  assert.equal(providerBackUrl({ ...base, reqHost: null, forwardedProto: null, hostOwnerTenantId: null }), 'https://deploy.example.com/games');
});

test('D② Host 的端口段与转发协议也是玩家可控的,收口', () => {
  assert.equal(launchHostnameOf('brand-a.example.com:443@evil.example.net'), null, '带 @ 的 Host 被认成了合法主机名');
  assert.equal(providerBackUrl({ ...base, reqHost: 'brand-a.example.com:443@evil.example.net', forwardedProto: 'https', hostOwnerTenantId: 't-a' }), 'https://deploy.example.com/games',
    '端口段里藏了 @evil —— 拼出来会跳到别的站点');
  assert.equal(launchHostnameOf('brand-a.example.com/x'), null);
  assert.equal(providerBackUrl({ ...base, reqHost: 'brand-a.example.com', forwardedProto: 'javascript', hostOwnerTenantId: 't-a' }), 'https://brand-a.example.com/games',
    '转发协议头的任意值被原样拼进了返回地址');
  assert.equal(launchHostnameOf('Brand-A.Example.com:8080'), 'brand-a.example.com');
});

test('D③ 接线:EliteHubz 启动的 BackUrl 走判定层,归属按 TenantDomain 查,启动页把来源传下去', () => {
  const eh = regionFrom(code(EH_CLIENT), 'async launchUrl(', '\n  }\n', 'EliteHubz launchUrl');
  assert.match(eh, /const hostOwner = reqHostname \? await cachedTenantByHost\(reqHostname\) : null;/, '返回地址没按 TenantDomain 查 Host 归属');
  assert.match(eh, /BackUrl: providerBackUrl\(\{[\s\S]*?hostOwnerTenantId: hostOwner\?\.id \?\? null,[\s\S]*?tenantId: args\.tenantId,/, 'BackUrl 没交判定层,或归属没传进去');
  assert.doesNotMatch(eh, /BackUrl: `/, 'BackUrl 又直接拼字符串了');
  assert.match(code(LAUNCH_PAGE), /requestOrigin: \{ host: headers\(\)\.get\('host'\), proto: headers\(\)\.get\('x-forwarded-proto'\) \},/, '启动页没把对外来源传给启动函数');
});
