import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PROMO_STATES } from '../src/lib/promoStates';
import {
  V2_OFFER_FILTER_ALL, V2_OFFER_FILTER_GENERAL, V2_OFFER_NO_END, V2_OFFER_STATE_TEXT,
  v2Countdown, v2OfferCards, v2OfferEndLabel, v2OfferEndText, v2OfferFilters, v2OfferInFilter, v2OfferSgTime,
  type V2OfferSource,
} from '../src/components/v2/pages/offers/offersView';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// /v2 优惠页(战役「新玩家前端 /v2 接入」P4):状态词沿用旧活动页 · 结束时刻按新加坡时区 · 倒计时 · 分类筛选 · 页面接线。
// 纯函数两个方向断;接线单独成条(函数写对、接错地方,故障形态一样)。

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

const PAGE = 'src/app/v2/offers/page.tsx';
const VIEW = 'src/components/v2/pages/offers/OffersPage.tsx';
const LEGACY = 'src/app/(promo)/promotions/PromotionsClient.tsx';

// ── 状态词:与旧活动页 STATE_BADGE 逐项对拍 ──────────────────────────────

test('状态词:每一档都与旧活动页 STATE_BADGE 的中文一字不差', () => {
  const block = regionFrom(code(read(LEGACY)), 'const STATE_BADGE', '};', '旧活动页 STATE_BADGE');
  const legacy = Object.fromEntries([...block.matchAll(/(\w+): \{ label: '([^']+)'/g)].map((m) => [m[1], m[2]]));
  assert.ok(Object.keys(legacy).length >= 8, `旧表只读到 ${Object.keys(legacy).length} 项 —— 截取塌了`);
  assert.deepEqual(Object.keys(V2_OFFER_STATE_TEXT).sort(), [...PROMO_STATES].sort(), '状态清单与 promoStates 不一致');
  for (const s of PROMO_STATES) assert.equal(V2_OFFER_STATE_TEXT[s], legacy[s], `${s}:/v2「${V2_OFFER_STATE_TEXT[s]}」≠ 旧页「${legacy[s]}」`);
});

// ── 结束时刻:新加坡时区(UTC+8) ─────────────────────────────────────────

// 夹具时刻:UTC 2026-12-31 17:30 = 新加坡 2027-01-01 01:30 —— 两种时区下**连年份都不同**。
const CROSS = new Date('2026-12-31T17:30:00Z');

test('结束时刻:按新加坡时区格式化(UTC 17:30 → 次日 01:30),与运行环境时区无关', () => {
  // 前置:本进程的本地时区下这一刻不是 2027/01/01(否则「按运行环境格式化」与「按新加坡」分不出来,这条会空转)。
  const local = `${CROSS.getFullYear()}/${String(CROSS.getMonth() + 1).padStart(2, '0')}/${String(CROSS.getDate()).padStart(2, '0')}`;
  assert.notEqual(local, '2027/01/01', `前置失败:运行环境时区(TZ=${process.env.TZ ?? '未设'})恰好与新加坡同日,换一个时区跑`);
  assert.equal(v2OfferSgTime(CROSS), '2027/01/01 01:30', '结束时刻没有按新加坡时区(UTC+8)显示');
  // X21(PRD §3.4):结束一侧显示前减 1ms(`sgEndShownAt`)—— 17:30:00.000 显示成 01:29(原期望 01:30)。
  // 新存法的结束时刻都是「结束日次日 00:00」,减 1ms 落回结束日 23:59;这里的任意时刻只是同一条规则的普通一例。
  assert.equal(v2OfferEndText(CROSS), '截止 2027/01/01 01:29');
  assert.equal(v2OfferEndLabel(CROSS), '截止 2027/01/01 01:29(新加坡时间)');
});

test('结束时刻:没有结束时刻 →「长期有效」(旧活动页同一句),不显示倒计时', () => {
  assert.equal(v2OfferEndText(null), V2_OFFER_NO_END);
  assert.equal(V2_OFFER_NO_END, '长期有效');
  assert.match(code(read(LEGACY)), /if \(!p\.endsAt\) return '长期有效';/, '旧活动页那一句变了 —— 两边对不上');
});

// ── 倒计时 ──────────────────────────────────────────────────────────────

test('倒计时:天 / 时 / 分,不足一分钟按一分钟算(设计稿 pcTimeLeft),到点后全 0', () => {
  assert.deepEqual(v2Countdown((28 * 1440 + 21 * 60 + 32) * 60_000), { d: 28, h: 21, m: 32 });
  assert.deepEqual(v2Countdown(1), { d: 0, h: 0, m: 1 });
  assert.deepEqual(v2Countdown(60_000), { d: 0, h: 0, m: 1 });
  assert.deepEqual(v2Countdown(60_001), { d: 0, h: 0, m: 2 });
  assert.deepEqual(v2Countdown(0), { d: 0, h: 0, m: 0 });
  assert.deepEqual(v2Countdown(-5_000), { d: 0, h: 0, m: 0 });
  assert.deepEqual(v2Countdown(400 * 86_400_000), { d: 400, h: 0, m: 0 }, '天数超过两位要原样给,不截断');
});

const SRC: V2OfferSource[] = [
  { id: 'a', name: '首存加赠', description: '首次充值送 10%', state: 'enrollable', categoryKeys: [], endsAt: CROSS.toISOString() },
  { id: 'b', name: '电子周返', description: null, state: 'running', categoryKeys: ['egame'], endsAt: null },
  { id: 'c', name: '体育串关', description: null, state: 'available', categoryKeys: ['sports', 'live'], endsAt: '不是时刻' },
];

test('卡片:剩余毫秒 = 结束时刻 − 服务端此刻;没有结束时刻 / 坏时刻 → 不给倒计时', () => {
  const now = new Date(CROSS.getTime() - 90 * 60_000);
  const cards = v2OfferCards(SRC, now);
  assert.equal(cards[0].remainingMs, 90 * 60_000);
  assert.equal(cards[0].endsAtMs, CROSS.getTime());
  assert.equal(cards[0].endText, '截止 2027/01/01 01:29', '结束一侧减 1ms 再显示(X21);倒计时仍按原始结束时刻(上两行)');
  assert.equal(cards[0].stateText, '可报名');
  assert.equal(cards[1].remainingMs, null);
  assert.equal(cards[1].endText, '长期有效');
  assert.equal(cards[1].stateText, '进行中');
  assert.equal(cards[2].remainingMs, null, '坏时刻当没有结束时刻,不显示 NaN');
  assert.equal(cards[2].endText, '长期有效');
  assert.equal(v2OfferCards(SRC, new Date(CROSS.getTime() + 1))[0].remainingMs, 0, '过点后剩余夹到 0');
});

// ── 分类筛选 ────────────────────────────────────────────────────────────

const CATS = [
  { key: 'lottery', label: '彩票' }, { key: 'egame', label: '老虎机' }, { key: 'live', label: '真人' },
  { key: 'sports', label: '体育' }, { key: 'fishing', label: '捕鱼' },
];

test('筛选项:设计稿四项在前(分类名取租户的),租户真有活动的其它分类按租户顺序追加', () => {
  assert.deepEqual(v2OfferFilters(SRC, CATS), [
    { key: V2_OFFER_FILTER_ALL, label: '全部活动' },
    { key: V2_OFFER_FILTER_GENERAL, label: '平台优惠' },
    { key: 'egame', label: '老虎机' },
    { key: 'live', label: '真人' },
    { key: 'sports', label: '体育' },
  ]);
});

test('筛选项:租户分类名取不到 → 用设计稿的字;没有活动的分类不追加', () => {
  assert.deepEqual(v2OfferFilters([{ categoryKeys: ['egame'] }], []).map((f) => f.label), ['全部活动', '平台优惠', '电子', '真人']);
});

test('筛选:全部 = 不筛;平台优惠 = 没绑分类;分类 = 绑了这个分类(多分类的活动两边都出现)', () => {
  const cards = v2OfferCards(SRC, CROSS);
  const ids = (f: string) => cards.filter((c) => v2OfferInFilter(c, f)).map((c) => c.id);
  assert.deepEqual(ids(V2_OFFER_FILTER_ALL), ['a', 'b', 'c']);
  assert.deepEqual(ids(V2_OFFER_FILTER_GENERAL), ['a']);
  assert.deepEqual(ids('egame'), ['b']);
  assert.deepEqual(ids('live'), ['c']);
  assert.deepEqual(ids('sports'), ['c']);
  assert.deepEqual(ids('fishing'), []);
});

// ── 接线 ────────────────────────────────────────────────────────────────

test('接线:页面第一句开关闸;取数调旧活动页同一个读侧,租户来自 Host', () => {
  const src = code(read(PAGE));
  const body = regionFrom(src, 'export default async function', '\n}', '优惠页函数体');
  assert.match(body, /^[^;]*\{\s*await requirePlayerUiV2\(\);/, '第一句不是 requirePlayerUiV2()');
  assert.match(body, /listPlayerPromotions\(tenant\.id, userId\)/, '没调旧活动页同一个读侧 listPlayerPromotions(tenant.id, userId)');
  assert.match(body, /resolveTenant\(\)/, '租户不是按 Host 解析的');
  assert.doesNotMatch(src, /searchParams|params\./, '优惠页从地址栏读了参数(租户 / 用户标识只信 Host 与会话)');
});

test('接线:个人态只认本域名租户的会话 —— 用 signedInHere 判,不自己再写一份租户比较', () => {
  const body = regionFrom(code(read(PAGE)), 'export default async function', '\n}', '优惠页函数体');
  assert.match(body, /signedInHere\(\)/, '没用 signedInHere 判会话');
  assert.match(body, /const userId = here && user \? user\.id : null;/, '未登录 / 别的租户的会话没有按访客取');
  assert.doesNotMatch(body, /tenantId\s*[!=]==/, '页面里又写了一份「会话租户 = 本域名租户」的比较');
});

test('接线:取数失败给错误态(不是空白),并写服务端日志', () => {
  const body = regionFrom(code(read(PAGE)), 'export default async function', '\n}', '优惠页函数体');
  assert.match(body, /listPlayerPromotions\([^)]*\)\.catch\(\(e\) => \{\s*console\.error\([^)]*\);\s*failed = true;/, '取数失败没记日志或没置 failed');
  assert.match(code(read(VIEW)), /if \(failed\) empty = <Empty text=\{V2_OFFERS_FAILED\}/, '手机画面没有错误态');
});

test('接线:点卡片(详情)去旧优惠页 /promotions;申请 / 报名本页不做', () => {
  const src = code(read(VIEW));
  // T09b #17 起整页跳转(软跳转不换根布局,旧优惠页丢旧站外壳);行为断言在 test/v2ShellDetails.test.ts「#17」
  assert.match(src, /useV2Action\('offer-detail\/', \(\) => window\.location\.assign\(V2_OFFERS_LEGACY_HREF\)\)/, '点卡片没去旧优惠页');
  assert.match(src, /V2_OFFERS_LEGACY_HREF = '\/promotions'/);
  assert.doesNotMatch(src, /\/api\/promotions|enrollSelf|\/api\/promo/, '优惠页自己调了报名 / 申请接口(首批只读)');
});

test('接线:倒计时首渲染用服务端给的剩余毫秒,挂载后才按秒走(水合安全)', () => {
  const src = code(read(VIEW));
  assert.match(src, /const \[elapsed, setElapsed\] = useState\(0\);/, '首渲染的经过时间不是确定的 0');
  assert.match(src, /useEffect\(\(\) => \{\s*if \(!active\) return;\s*const t0 = Date\.now\(\);\s*const id = setInterval\(\(\) => setElapsed\(Date\.now\(\) - t0\), 1000\);/, '没有在 useEffect 里每秒走表');
  assert.match(src, /card\.remainingMs - elapsed/, '剩余时间没按「服务端剩余 − 挂载以来经过」算');
});

test('接线:设计稿演示图与演示站标不搬(活动图字段平台没有,D-670 ③ M8)', () => {
  const src = code(read(VIEW));
  for (const demo of ['09556', 'b242c', '80c18', '910b0', 'promo0', 'promo1']) assert.ok(!src.includes(demo), `搬了演示素材 ${demo}`);
});

// ── 外框(T02c 返修,D-682):设计稿 isAccountPage = 优惠 + 个人中心,两页骨架都挂 pc-profile-frame ──────────

test('外框:优惠页宽屏正文挂载时给外壳 .pc-frame 挂 pc-profile-frame、卸载时摘掉;挂类 / 摘类全 /v2 只有这一份', () => {
  const src = code(read(VIEW));
  const hook = regionFrom(src, 'export function useV2ProfileFrame', '\n}\n', 'useV2ProfileFrame');
  assert.match(hook, /useLayoutEffect\(\(\) => \{\s+const frame = root\.current\?\.closest\('\.pc-frame'\);\s+frame\?\.classList\.add\('pc-profile-frame'\);\s+return \(\) => frame\?\.classList\.remove\('pc-profile-frame'\);\s+\}, \[\]\);/);
  const wide = src.slice(src.indexOf('function OffersWide'));
  assert.match(wide, /const root = useV2ProfileFrame<HTMLElement>\(\);\s+return \(\s+<main ref=\{root\} className="pc-offers"/, '优惠页宽屏正文没挂外框');
  const users = repoFiles(/^src\/(?:app\/v2|components\/v2)\/.*\.tsx?$/).filter((f) => /classList\.add\('pc-profile-frame'\)/.test(read(f)));
  assert.deepEqual(users, [VIEW], '挂 pc-profile-frame 的写法不止一份');
});
