import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEDUPE_WINDOW_MS, MAX_REF_LEN, MAX_UTM_LEN, REFERRAL_CHANNEL,
  cleanValue, decodePending, detectTouch, encodePending, isAdminPath, isDuplicate,
  newVisitorId, referrerHostOf, touchFingerprint, type Touch,
  MATURITY_DAYS, NO_CHANNEL_NAME, SMALL_SAMPLE_MIN, TOUCH_RETENTION_DAYS,
  channelKeyOf, classifyAcquisition, conversionRate, isMature, isSmallSample,
  suspectCaptureStopped, touchDataTrustworthy,
} from '../src/lib/acquisitionSpec';

// 获客来源采集的口径守卫。
//
// 这一层每条判错了都**不报错**,只是采到一个看起来正常的错来源 ——
// 而来源是**不可回填**的,错了就永远错了。所以下面断的不是「能不能跑」,
// 是「该记的记了、不该记的一条都没记」。

const SELF = 'play.example.com';
const at = (path: string, search: string, referrer: string | null = null) =>
  detectTouch({ pathname: path, search, referrer, selfHost: SELF });

// ── 该记的 ──────────────────────────────────────────────────────────────────
test('带 UTM → 记一行,五件套齐全,落地路径正确', () => {
  const t = at('/games/dice', '?utm_source=tg&utm_medium=post&utm_campaign=aug&utm_term=k&utm_content=c');
  assert.ok(t);
  assert.equal(t.utmSource, 'tg');
  assert.equal(t.utmMedium, 'post');
  assert.equal(t.utmCampaign, 'aug');
  assert.equal(t.utmTerm, 'k');
  assert.equal(t.utmContent, 'c');
  assert.equal(t.landingPath, '/games/dice');
});

test('**只带推广码也要记**(去掉付费广告后,推广员导流是唯一真实获客渠道)', () => {
  const t = at('/', '?ref=ABC123');
  assert.ok(t, '只带 ?ref= 竟然不记 —— 主渠道一条都采不到');
  assert.equal(t.utmSource, REFERRAL_CHANNEL, '渠道位应为 referral');
  assert.equal(t.utmCampaign, 'ABC123', '推广码应落在活动位');
});

test('外部 referrer(无 UTM 无 ref)→ 记一行,只留域名', () => {
  const t = at('/', '', 'https://t.me/somechannel/12345?x=1');
  assert.ok(t);
  assert.equal(t.referrerHost, 't.me', '存了完整 URL —— 那是行为轨迹,不是渠道');
  assert.equal(t.utmSource, null);
});

// ── 不该记的(每条都是一个具体的错误后果)────────────────────────────────────
test('**直接访问必须不记**(否则隔天自己打开首页会把推广来源覆盖成「直接」)', () => {
  assert.equal(at('/', ''), null);
  assert.equal(at('/games', '', null), null);
});

test('站内导航不记(referrer 是自己域名)', () => {
  assert.equal(at('/games', '', `https://${SELF}/`), null);
  assert.equal(at('/games', '', `https://${SELF}:3000/lobby`), null, '带端口的自己也是自己');
});

test('后台路径不记 —— 运营点自己的后台不是获客', () => {
  assert.equal(at('/admin', '?utm_source=tg'), null);
  assert.equal(at('/admin/users', '?utm_source=tg'), null);
  assert.ok(isAdminPath('/admin') && isAdminPath('/admin/x'));
  assert.ok(!isAdminPath('/administrator'), '前缀撞车:/administrator 不是后台');
});

test('**空值参数当作没有**(不许凭空造出一个叫「空」的渠道)', () => {
  assert.equal(at('/', '?utm_source='), null);
  assert.equal(at('/', '?ref='), null);
  assert.equal(at('/', '?utm_source=&utm_medium=&ref='), null);
});

test('畸形 referer 头不炸也不猜', () => {
  assert.equal(referrerHostOf('not a url', SELF), null);
  assert.equal(referrerHostOf('', SELF), null);
  assert.equal(referrerHostOf(null, SELF), null);
  assert.equal(at('/', '', 'javascript:alert(1)'), null);
});

// ── 取值清洗 ────────────────────────────────────────────────────────────────
test('落地路径剥 query —— query 里可能带别人系统塞的邮箱手机号', () => {
  const t = at('/promo', '?utm_source=tg&email=a@b.com');
  assert.equal(t!.landingPath, '/promo');
  assert.ok(!JSON.stringify(t).includes('a@b.com'), '落库对象里出现了 query 内容');
});

test('超长取值被截断,不整条丢弃', () => {
  const long = 'x'.repeat(1000);
  const t = at('/', `?utm_source=${long}&ref=${long}`);
  assert.ok(t);
  assert.equal(t.utmSource!.length, MAX_UTM_LEN);
  assert.ok(cleanValue(long, MAX_REF_LEN)!.length === MAX_REF_LEN);
});

test('控制字符被剥掉(这条曾因为正则里写了字面控制字符而形同虚设)', () => {
  assert.equal(cleanValue('a\x00b\x1fc', MAX_UTM_LEN), 'abc');
  assert.equal(cleanValue('\x00\x01', MAX_UTM_LEN), null, '剥完是空就该当没有');
});

// ── UTM 与 ref 的优先级 ─────────────────────────────────────────────────────
test('两者都有时 UTM 优先(运营显式打的渠道标记更具体),但推广归属不受影响', () => {
  const t = at('/', '?ref=ABC&utm_source=tg&utm_campaign=aug');
  assert.equal(t!.utmSource, 'tg');
  assert.equal(t!.utmCampaign, 'aug', 'ref 不该挤掉 utm_campaign');
  // 分佣归属走 register 的 ?ref= 读取,与本层无关 —— 这条在 E2E 里钉
});

// ── 去重 ────────────────────────────────────────────────────────────────────
const T = (o: Partial<Touch> = {}): Touch => ({
  utmSource: 'tg', utmMedium: null, utmCampaign: 'aug', utmTerm: null,
  utmContent: null, refCode: null, referrerHost: null, landingPath: '/', ...o,
});
const NOW = new Date(Date.UTC(2026, 7, 2, 12));
/** 手搓一个与 encodePending 同格式的载荷,用来喂坏数据。 */
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

test('窗口内同一来源 = 重复(刷新/前进后退不该算多次触达)', () => {
  assert.ok(isDuplicate({ ...T(), createdAt: ago(60_000) }, T(), NOW));
});

test('**换了任一来源字段就不是重复**(那是真的新触达,不许被去重误伤)', () => {
  assert.ok(!isDuplicate({ ...T(), createdAt: ago(60_000) }, T({ utmSource: 'fb' }), NOW));
  assert.ok(!isDuplicate({ ...T(), createdAt: ago(60_000) }, T({ utmCampaign: 'sep' }), NOW));
});

test('跨窗口不是重复', () => {
  assert.ok(!isDuplicate({ ...T(), createdAt: ago(DEDUPE_WINDOW_MS + 1) }, T(), NOW));
});

test('**落地路径不进指纹** —— 同一条推广链接落到不同页仍是同一次触达', () => {
  assert.equal(touchFingerprint(T({ landingPath: '/a' })), touchFingerprint(T({ landingPath: '/b' })));
});

// ── 短命 cookie 的载荷 ──────────────────────────────────────────────────────
test('编解码往返一致', () => {
  const t = T({ referrerHost: 't.me' });
  assert.deepEqual(decodePending(encodePending(t)), t);
});

test('**坏载荷返回 null 不抛** —— 它来自玩家浏览器,是不可信输入', () => {
  assert.equal(decodePending('不是json'), null);
  assert.equal(decodePending(''), null);
  assert.equal(decodePending(undefined), null);
  assert.equal(decodePending(b64('{"landingPath":123}')), null);
});

test('**载荷里不含需要转义的字符** —— cookie 两侧各编解一次,含 % 的值会被编两遍读不回来', () => {
  const raw = encodePending(T({ utmCampaign: '夏季活动 A+B/C', referrerHost: 't.me' }));
  assert.match(raw, /^[A-Za-z0-9_-]+$/, `载荷含转义敏感字符:${raw}`);
  assert.deepEqual(decodePending(raw)!.utmCampaign, '夏季活动 A+B/C', '中文/加号/斜杠都要能原样回来');
});

test('全空载荷不认(否则会被当成一次「直接访问」的 touch 记下来)', () => {
  assert.equal(decodePending(b64(JSON.stringify({ landingPath: '/', utmSource: null, utmCampaign: null, referrerHost: null }))), null);
});

// ── 匿名标识 ────────────────────────────────────────────────────────────────
test('标识是不透明随机串,两次不重样', () => {
  const a = newVisitorId(); const b = newVisitorId();
  assert.equal(a.length, 32);
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
});

// ── 渠道效果报表的口径层(PRD 2026-08-03)───────────────────────────────────
// 这一层每条判错了同样**不报错**,只是给出一个看起来合理的错结论 ——
// 而错结论会变成「砍掉推广预算」这类真实决策。所以下面每条都对应一个具体的错决策。

test('**渠道键三级回退** —— 直接按渠道名分组会让「从外站点进来的人」整类消失', () => {
  assert.equal(channelKeyOf({ acqSource: 'tg', acqReferrerHost: 't.me', acqAt: NOW }), 'tg');
  // 实测形态:从外站点进来 → 渠道名是空的,来源在域名里
  assert.equal(channelKeyOf({ acqSource: null, acqReferrerHost: 't.me', acqAt: NOW }), 't.me',
    '从 t.me 点进来的人被丢掉了 —— 它是采集批明确要采的三种来源之一');
  // 实测形态:只带 utm_medium / 只带 utm_campaign → 两个字段都空,但确实有来源
  assert.equal(channelKeyOf({ acqSource: null, acqReferrerHost: null, acqAt: NOW }), NO_CHANNEL_NAME);
  // 没有任何来源 → 不属于任何渠道行(它归「直接访问」或「未采集」)
  assert.equal(channelKeyOf({ acqSource: null, acqReferrerHost: null, acqAt: null }), null);
});

test('**「直接访问」与「未采集」必须分开** —— 混成一格会凭空造出一个巨大的假渠道', () => {
  const since = new Date(Date.UTC(2026, 7, 2));
  const before = new Date(Date.UTC(2026, 6, 1));
  const after = new Date(Date.UTC(2026, 7, 10));
  assert.equal(classifyAcquisition({ acqAt: NOW, createdAt: after }, since), 'named');
  assert.equal(classifyAcquisition({ acqAt: null, createdAt: after }, since), 'direct');
  assert.equal(classifyAcquisition({ acqAt: null, createdAt: before }, since), 'unknown',
    '采集上线前注册的人被判成了「直接访问」—— 那是数据缺失,不是结论');
});

test('起始时刻是**入参不是常量** —— 写死会让晚部署的自托管实例把全部存量误标成「直接访问」', () => {
  const u = { acqAt: null, createdAt: new Date(Date.UTC(2026, 8, 15)) };
  assert.equal(classifyAcquisition(u, new Date(Date.UTC(2026, 7, 2))), 'direct');
  assert.equal(classifyAcquisition(u, new Date(Date.UTC(2026, 9, 1))), 'unknown', '换个起始时刻,分类要跟着变');
  assert.equal(classifyAcquisition(u, null), 'unknown', '一条采集都没有 → 全部算未采集');
});

test('边界:注册时刻**恰好等于**起始时刻算「直接访问」(那一刻采集已经在跑了)', () => {
  const t = new Date(Date.UTC(2026, 7, 2, 12));
  assert.equal(classifyAcquisition({ acqAt: null, createdAt: t }, t), 'direct');
  assert.equal(classifyAcquisition({ acqAt: null, createdAt: new Date(t.getTime() - 1) }, t), 'unknown');
});

test('转化率:分母为 0 → null(不是 0,也不是 NaN)', () => {
  assert.equal(conversionRate(0, 0), null);
  assert.equal(conversionRate(5, 0), null, '有注册没访问时给 0 会被读成「转化率 0」,那是反的');
  assert.equal(conversionRate(1, 4), 0.25);
});

test('**转化率不做 100% 截断** —— 截断会把口径问题藏起来', () => {
  // 访问与注册是两个人群:8/1 访问、8/5 注册,窗口 8/3–8/10 只算得到注册
  assert.equal(conversionRate(12, 10), 1.2, '截断成 100% 就没人会去读那句「这不是精确转化率」了');
});

test('超过保留期的窗口,访问数不可信 —— 宁可显示「—」也不显示一个算得出来的错数', () => {
  assert.equal(touchDataTrustworthy(7), true);
  assert.equal(touchDataTrustworthy(TOUCH_RETENTION_DAYS), true);
  assert.equal(touchDataTrustworthy(TOUCH_RETENTION_DAYS + 1), false, '超保留期时 touch 已被清,转化率会虚高到离谱');
  assert.equal(touchDataTrustworthy(0), false);
});

test('**后端指标要成熟期** —— 否则短窗口比长窗口,会得出与事实相反的结论', () => {
  const now = new Date(Date.UTC(2026, 7, 10));
  const d = (n: number) => new Date(now.getTime() - n * 86_400_000);
  assert.equal(isMature(d(8), now), true);
  assert.equal(isMature(d(MATURITY_DAYS), now), true, '恰好满 7 天要算成熟');
  assert.equal(isMature(d(3), now), false, '注册 3 天的人还没来得及充值,把他算进首充率就是在惩罚新渠道');
});

test('小样本要标出来 —— 2 个人的人均 $500 会稳居榜首', () => {
  assert.equal(isSmallSample(2), true);
  assert.equal(isSmallSample(SMALL_SAMPLE_MIN), false, '恰好到阈值不算小样本');
});

test('**「疑似采集已停」判据** —— 采集静默停掉时报表会说「推广一个人都没带来」', () => {
  assert.equal(suspectCaptureStopped(19, 20), true, '20 个新注册里 19 个没来源,这该报警');
  assert.equal(suspectCaptureStopped(10, 20), false, '一半没来源是正常的');
  // 样本太小不报:开张头几天来三个人都是直接访问,完全正常
  assert.equal(suspectCaptureStopped(3, 3), false, '3 个人就报警会天天误报,然后没人再信它');
  assert.equal(suspectCaptureStopped(0, 0), false);
});
