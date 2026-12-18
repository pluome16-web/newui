import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom, fnBody } from './sliceAt';
import { ehSign, ehSortedQuery, ehVerifySign, EH_TS_WINDOW_MS } from '../src/integrations/elitehubz/spec';
import { launchTokenExpiresAt, LAUNCH_TOKEN_TTL_MS } from '../src/lib/providerTokenSpec';
import {
  EH_CLOCK_ALERT_MS, EH_CLOCK_ALERT_KEY, EH_CLOCK_STATE_KEY, EH_CLOCK_NOISE_MS, EH_CLOCK_WRITE_EVERY_MS,
  parseHttpDate, measureClockSkew, clockSkewFailing, clockSkewBeyondWindow, shouldRecordSkew,
  clockSkewAlert, clockSkewOkAlert, ehClockCardLine, parseClockSkew,
} from '../src/lib/elitehubzClockSkewSpec';

// EliteHubz 会话续期 / 时钟偏差 / 双密钥(T10,2026-09-06,PRD §3.5)。
//
// 三件事的**判定**都在纯层(喂数据跑);这里另一半是**接线守卫** ——
// 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
// 行为验证(真 HTTP、真签名、真账本)在 `scripts/e2e-elitehubz.ts` 场景 ㉛–㊱。

const ROUTE = 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts';
const WALLET = 'src/integrations/elitehubz/wallet.ts';
const CLIENT = 'src/integrations/elitehubz/client.ts';
const BETDATA = 'src/integrations/elitehubz/betdata.ts';
const SKEW = 'src/lib/elitehubzClockSkew.ts';
const read = (f: string) => readFileSync(f, 'utf8');
/** 剥注释:全文 grep 的守卫必须先剥,否则「注释里解释了为什么这么做」会让断言恒真。 */
const code = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

// ═════════════════════════════════════════════════════════════════════════════
// 一 · 双密钥验签(纯层)
// ═════════════════════════════════════════════════════════════════════════════

const BODY = { PlayerCode: 'u1', ProviderCode: 'PRGM', Type: 1, IsTest: false };
const QS = ehSortedQuery(BODY);
const TS = '1757000000000';
const PRIMARY = 'primary-key-aaaa';
const SECONDARY = 'secondary-key-bbbb';

test('双密钥 ① 主密钥签的请求通过,并说得出命中的是主密钥', () => {
  const sig = ehSign(QS, TS, PRIMARY);
  assert.equal(ehVerifySign(QS, TS, sig, { primary: PRIMARY, secondary: SECONDARY }), 'primary');
});

test('双密钥 ② 副密钥签的请求同样通过,并说得出命中的是副密钥(换钥过渡期靠它判断对方切完没有)', () => {
  const sig = ehSign(QS, TS, SECONDARY);
  assert.equal(ehVerifySign(QS, TS, sig, { primary: PRIMARY, secondary: SECONDARY }), 'secondary');
});

test('双密钥 ③ 两把都不对的请求被拒(返回 null,不是随便挑一把说通过)', () => {
  const sig = ehSign(QS, TS, 'some-third-key');
  assert.equal(ehVerifySign(QS, TS, sig, { primary: PRIMARY, secondary: SECONDARY }), null);
});

test('双密钥 ④ 副密钥留空 = 只有一把,行为与改动之前完全一致(空串不是一把钥匙)', () => {
  // 平时副密钥就是空的。**不排掉空串的话**,HMAC 一个空密钥仍会算出一个确定值 ——
  // 等于凭空多出一把全世界都算得出来的钥匙。
  const forged = ehSign(QS, TS, '');
  assert.equal(ehVerifySign(QS, TS, forged, { primary: PRIMARY, secondary: '' }), null,
    '空副密钥被当成了一把真钥匙 —— 任何人都能用空密钥签出通过的请求');
  assert.equal(ehVerifySign(QS, TS, forged, { primary: PRIMARY, secondary: null }), null);
  assert.equal(ehVerifySign(QS, TS, forged, { primary: PRIMARY }), null);
  // 主密钥这条路仍然通
  assert.equal(ehVerifySign(QS, TS, ehSign(QS, TS, PRIMARY), { primary: PRIMARY, secondary: '' }), 'primary');
});

test('双密钥 ⑤ 长度不同 / 空签名不许崩(timingSafeEqual 要求等长)', () => {
  assert.equal(ehVerifySign(QS, TS, '', { primary: PRIMARY, secondary: SECONDARY }), null);
  assert.equal(ehVerifySign(QS, TS, 'short', { primary: PRIMARY, secondary: SECONDARY }), null);
  assert.equal(ehVerifySign(QS, TS, 'x'.repeat(500), { primary: PRIMARY, secondary: SECONDARY }), null);
});

// ═════════════════════════════════════════════════════════════════════════════
// 二 · 票期封顶(纯层)—— 「跟随玩家自己的会话」那一条
// ═════════════════════════════════════════════════════════════════════════════

const T0 = Date.parse('2026-09-06T12:00:00.000Z');

test('票期 ① 不封顶时 = 现在 + 默认票期(启动铸票走这条)', () => {
  assert.equal(launchTokenExpiresAt(T0).getTime(), T0 + LAUNCH_TOKEN_TTL_MS);
  assert.equal(launchTokenExpiresAt(T0, null).getTime(), T0 + LAUNCH_TOKEN_TTL_MS);
});

test('票期 ② 玩家会话比默认票期先到期 → 取会话那个时刻(票不许活过会话)', () => {
  const session = new Date(T0 + 10 * 60_000); // 会话只剩 10 分钟,默认票期 60 分钟
  assert.equal(launchTokenExpiresAt(T0, session).getTime(), session.getTime());
});

test('票期 ③ 玩家会话还有 29 天 → 票期仍是默认那一小时(封顶只会更早,不会更晚)', () => {
  const session = new Date(T0 + 29 * 24 * 3_600_000);
  assert.equal(launchTokenExpiresAt(T0, session).getTime(), T0 + LAUNCH_TOKEN_TTL_MS);
});

test('票期 ④ 会话已经过去的时刻**不夹到现在** —— 拒绝要在拒绝的地方说出口', () => {
  // 夹一下的话,一枚「零秒有效」的票会被当成签发成功递给对方,对方下一次调用才发现它过期,
  // 表现是玩家莫名其妙被踢。`ehRefreshToken` 先用一道独立的闸回 203(下面接线守卫钉)。
  const past = new Date(T0 - 60_000);
  assert.equal(launchTokenExpiresAt(T0, past).getTime(), past.getTime());
});

// ═════════════════════════════════════════════════════════════════════════════
// 三 · 时钟偏差(纯层)
// ═════════════════════════════════════════════════════════════════════════════

test('时钟 ① 拿不到对方 Date 头 → null,**不是 0**(0 会被当成「两边完全一致」= 假绿)', () => {
  assert.equal(parseHttpDate(null), null);
  assert.equal(parseHttpDate(''), null);
  assert.equal(parseHttpDate('不是一个日期'), null);
  assert.equal(measureClockSkew(null, T0), null);
  assert.equal(measureClockSkew('garbage', T0), null);
});

test('时钟 ② 量的是「对方 − 我方」,正 = 对方快', () => {
  const theirs = new Date(T0 + 8_000).toUTCString(); // HTTP 日期只到秒
  assert.equal(measureClockSkew(theirs, T0), 8_000);
  const slower = new Date(T0 - 8_000).toUTCString();
  assert.equal(measureClockSkew(slower, T0), -8_000);
});

test('时钟 ③ 阈值内**不许亮**;等于阈值也算正常(边界归正常那一侧)', () => {
  assert.equal(clockSkewFailing(0), false);
  assert.equal(clockSkewFailing(1_000), false, '1 秒偏差亮了 —— 这一行会永远黄着');
  assert.equal(clockSkewFailing(-1_000), false);
  assert.equal(clockSkewFailing(EH_CLOCK_ALERT_MS), false, '等于阈值不算超');
  assert.equal(clockSkewFailing(-EH_CLOCK_ALERT_MS), false);
});

test('时钟 ④ 超阈两个方向都要亮', () => {
  assert.equal(clockSkewFailing(6_000), true);
  assert.equal(clockSkewFailing(-6_000), true);
});

test('时钟 ⑤ 越过回调时间窗是另一档(那时回调已经在被拒了)', () => {
  assert.equal(clockSkewBeyondWindow(6_000), false);
  assert.equal(clockSkewBeyondWindow(EH_TS_WINDOW_MS + 1), true);
  assert.equal(clockSkewBeyondWindow(-(EH_TS_WINDOW_MS + 1)), true);
  assert.equal(clockSkewAlert(6_000, 'x').severity, 'warn');
  assert.equal(clockSkewAlert(EH_TS_WINDOW_MS + 1_000, 'x').severity, 'critical',
    '已经越过时间窗还只报 warn —— 那不是「快要出事」,是「正在出事」');
});

test('时钟 ⑥ 告警文案三件事一件不少:**差多少 · 往哪边差 · 会导致什么**', () => {
  const fast = clockSkewAlert(8_400, '出站 POST /api/sm/services/games');
  const whole = `${fast.title} ${fast.detail}`;
  assert.match(whole, /8\.4 秒/, '没说差多少');
  assert.match(whole, /对方的时钟比我方快/, '没说往哪边差 —— 运维不知道该调谁');
  assert.match(whole, /907/, '没说会导致什么(回调被按时戳超窗拒掉)');
  assert.match(whole, /120 秒/, '没说时间窗是多少 —— 「还差多远才出事」答不出来');
  assert.match(whole, /出站 POST \/api\/sm\/services\/games/, '没说是哪条出站量到的');

  const slow = clockSkewAlert(-8_400, '出站 拉注单 betdata');
  assert.match(`${slow.title} ${slow.detail}`, /对方的时钟比我方慢/, '负偏差的方向说反了');

  // 同一件事必须恒定同一个 key,否则每次都算「新告警」、节流形同虚设。
  assert.equal(fast.key, EH_CLOCK_ALERT_KEY);
  assert.equal(slow.key, EH_CLOCK_ALERT_KEY);
  assert.equal(clockSkewOkAlert(200).key, EH_CLOCK_ALERT_KEY, '收警用的 key 与报警不一致 —— 永远收不掉');
  // 说明列是纯文本进 antd `<Text>`,不许 markdown 星号(2026-07 实撞:显示成字面 `**`)。
  assert.ok(!whole.includes('**'), '告警文案里有 markdown 星号 —— 会原样显示');
});

test('时钟 ⑦ 落库节流:超没超阈**变了一定写**(那正是要报警 / 收警的那一刻)', () => {
  assert.equal(shouldRecordSkew(null, 0, T0), true, '没有上一次就该写');
  // 同一档、抖动很小、刚写过 → 不写
  assert.equal(shouldRecordSkew({ skewMs: 100, atMs: T0 }, 200, T0 + 1_000), false);
  // 超阈状态翻面 → 必须写(哪怕刚写过一毫秒)。
  // ⚠️ **数字是挑过的**(证伪时当场发现的,纪律 ②⁶):用 100 → 9000 的话,
  // 「变化 8900ms 超过噪音下限」那一条会先返回 true —— 把翻面那一条整个删掉照样绿。
  // 这里取 4800 → 5400:跨过 5 秒告警线,而变化只有 600ms(< 噪音下限)、间隔 1ms,
  // **只有翻面那一条**能让它返回 true。
  assert.equal(shouldRecordSkew({ skewMs: 4_800, atMs: T0 }, 5_400, T0 + 1), true,
    '从正常翻成超阈却被节流吃掉 —— 告警永远不会响');
  assert.equal(shouldRecordSkew({ skewMs: 5_400, atMs: T0 }, 4_800, T0 + 1), true,
    '从超阈翻回正常却被节流吃掉 —— 告警永远收不掉');
  // 同向的小抖动仍然不写(证明上面两条红的原因是「翻面」,不是「变化了 600ms」)
  assert.equal(shouldRecordSkew({ skewMs: 5_400, atMs: T0 }, 6_000, T0 + 1), false,
    '同在超阈档内的小抖动也在写库 —— 热路径每次出站都碰一次那一行');
  // 噪音下限 / 最小间隔
  assert.equal(shouldRecordSkew({ skewMs: 100, atMs: T0 }, 100 + EH_CLOCK_NOISE_MS, T0 + 1), true);
  assert.equal(shouldRecordSkew({ skewMs: 100, atMs: T0 }, 100, T0 + EH_CLOCK_WRITE_EVERY_MS), true);
});

test('时钟 ⑧ 服务状况页那一行:没读数也要出一行,有读数要说得出方向与结论', () => {
  const none = ehClockCardLine(null, T0);
  assert.match(none, /时钟偏差/);
  assert.match(none, /尚无读数/, '没有读数时那一行没说清是「还没量过」');
  assert.ok(!none.includes('**'), '卡片行里有 markdown 星号 —— antd Text 会原样显示');

  const ok = ehClockCardLine({ skewMs: 300, at: new Date(T0 - 120_000).toISOString(), source: '出站 GET /x' }, T0);
  assert.match(ok, /正常/, '阈值内那一行没说「正常」');
  assert.ok(!/超过告警线/.test(ok), '阈值内却写着超过告警线');

  const bad = ehClockCardLine({ skewMs: -9_100, at: new Date(T0 - 60_000).toISOString(), source: '出站 GET /x' }, T0);
  assert.match(bad, /9\.1 秒/);
  assert.match(bad, /对方的时钟比我方慢/);
  assert.match(bad, /超过告警线/);

  const beyond = ehClockCardLine({ skewMs: 200_000, at: new Date(T0).toISOString(), source: '出站 GET /x' }, T0);
  assert.match(beyond, /互相被拒/, '越过时间窗那一档没说「正在被拒」');
});

test('时钟 ⑨ 读回:坏值当成「没读数」,不当成 0', () => {
  assert.equal(parseClockSkew(null), null);
  assert.equal(parseClockSkew('{'), null);
  assert.equal(parseClockSkew('{"skewMs":"8000"}'), null, '字符串数字被收下了 —— 下游会拿它去比大小');
  assert.deepEqual(parseClockSkew('{"skewMs":8000,"at":"2026-09-06T00:00:00.000Z","source":"x"}'),
    { skewMs: 8000, at: '2026-09-06T00:00:00.000Z', source: 'x' });
  assert.equal(EH_CLOCK_STATE_KEY, 'elitehubz:clockSkew', '任务单点名的键改了 —— 页面与运维文档都照它找');
});

// ═════════════════════════════════════════════════════════════════════════════
// 四 · 接线守卫
// ═════════════════════════════════════════════════════════════════════════════

test('接线 · /refreshtoken 换新票**绝不作废旧票**(对方可能还在用它)', () => {
  const body = fnBody(code(read(WALLET)), 'ehRefreshToken', 'T10 换票');
  // 只 create,不 delete / 不 updateMany / 不把旧票的 expiresAt 改到过去。
  assert.ok(!/providerGameToken\.(delete|deleteMany|update|updateMany)/.test(body),
    '换票时动了旧票 —— 对方可能还拿着它在飞,作废掉的表现是「换票成功、下一笔回调 203」,比不换更糟');
  assert.match(body, /await mintLaunchToken\(\{/, '没有经唯一铸票入口签新票');
});

test('接线 · 票期真的传了封顶值(算对了没接上,故障形态一模一样)', () => {
  const body = fnBody(code(read(WALLET)), 'ehRefreshToken', 'T10 票期封顶');
  assert.match(body, /notAfter: session\.expiresAt/,
    '铸新票时没把玩家会话的到期时刻传下去 —— 票期就不再跟随会话,玩家登出后对方仍能拿它扣钱');
  // 封顶算法只有一份:钱包里不许自己再算一次 min。
  assert.ok(!/Math\.min/.test(body), '钱包里又算了一遍票期 —— 两份口径迟早分叉');
  const mint = fnBody(code(read('src/lib/providerGames.ts')), 'mintLaunchToken', 'T10 铸票封顶');
  assert.match(mint, /expiresAt: launchTokenExpiresAt\(Date\.now\(\), args\.notAfter\)/,
    '铸票入口没有用纯层算票期');
});

test('接线 · 三种拒绝各回各的码,**一条都不落到 500**(逐条一句,不合并)', () => {
  const body = fnBody(code(read(WALLET)), 'ehRefreshToken', 'T10 拒绝码');
  // 201 / 202 由 resolvePlayer 抛 —— 这里钉「真的走了它,且要求玩家是启用态」。
  assert.match(body, /resolvePlayer\(body\.PlayerCode, \{ requireActive: true \}\)/,
    '没经 resolvePlayer,或没要求 ACTIVE —— 被停用的玩家会拿到 200 而不是 202');
  // 203:玩家会话已失效
  assert.match(body, /EhCode\.SESSION_EXPIRED, 'player_session_expired'/,
    '玩家会话失效没有回 203 —— 落到 500 的话对方会一直重试同一笔,而真原因谁都看不见');
  // 203:从来没在这一家开过局(没有可续的会话)
  assert.match(body, /EhCode\.SESSION_EXPIRED, 'no_game_session_to_refresh'/,
    '没有可续的游戏会话时没有回 203');
  // 会话查询必须筛「还有效的」—— 不筛的话过期会话也会被当成有效,203 那一档永远走不到
  assert.match(body, /expiresAt: \{ gt: new Date\(\) \}/, '取玩家会话时没筛「还没过期」');
  // 身份只信刚解析出来的 user,不信 body 里的任何东西(隔离规则)
  assert.match(body, /where: \{ userId: user\.id, expiresAt/, '会话查询没有按刚解析出来的玩家收敛');
});

test('接线 · 换票**不动钱**,所以这里一道资金闸都没有(第二套判定迟早分叉)', () => {
  const body = fnBody(code(read(WALLET)), 'ehRefreshToken', 'T10 无第二道资金闸');
  // 拦资金保护态玩家的是下注那一步(T08 在 ehDeduct 里那道);这里再加一道 = 两套判定。
  assert.ok(!/fundsHold/i.test(body),
    '换票路径读了资金保护态 —— 那是第二道闸,与 ehDeduct 里那道迟早分叉;'
    + '而且换不到票 = 玩家被踢出游戏,他连看一眼自己那局都做不到,却仍然一分钱都动不了');
  assert.ok(!/postJournal|getOrCreateAccount/.test(body), '换票路径动了账本 —— 它只签票、只读余额');
  // 反方向:下注那一步的闸必须还在(只钉「这里没有」的话,把那边也删了照样绿)
  const deduct = fnBody(code(read(WALLET)), 'ehDeduct', 'T08 保护态闸仍在');
  assert.match(deduct, /fundsHoldOf\(/, 'ehDeduct 里的资金保护态闸没了 —— 保护态玩家可以照常下注');
});

test('接线 · 出站**只用主密钥**:`ehApiKeySecondary` 只许出现在定义处与入站验签处', () => {
  // 出站有两把 = 「这次用哪一把」变成没人答得上来的问题,而对方只认一把,
  // 错的那一半表现是**间歇性 907**(最难查的形态)。
  // 「`ehApiKeySecondary` 只许出现在定义处与入站验签处」已并进 test/singleSiteRegistry.test.ts G2-06(2026-09-11 T09)。
  // 三处出站签名逐个钉,不合并成「至少有一处用主密钥」(纪律 ②⁷)。
  for (const [file, label] of [
    [CLIENT, '目录同步 / 厂牌清单 / 启动'],
    [BETDATA, '每日注单拉取'],
  ] as const) {
    const src = code(read(file));
    assert.match(src, /ehSign\(ehSortedQuery\(payload\), ts, ehApiKey\(\)\)/,
      `${label} 的出站签名没有用主密钥`);
  }
  // 回调响应的 X-Sign 同样只用主密钥。
  const env = regionFrom(code(read(ROUTE)), 'function envelope(', 'export async function POST', 'T10 响应签名');
  assert.match(env, /ehSign\(ehSortedQuery\(body\), ts, ehApiKey\(\)\)/, '回调响应签名没有用主密钥');
  assert.ok(!env.includes('Secondary'), '回调响应签名用上了副密钥 —— 出站只用主密钥');
});

test('接线 · 入站验签走 `ehVerifySign`,两把都喂进去(只喂一把 = 副密钥永远没用)', () => {
  const src = code(read(ROUTE));
  assert.match(src, /ehVerifySign\(ehSortedQuery\(body\), ts, sign, \{ primary: ehApiKey\(\), secondary: ehApiKeySecondary\(\) \}\)/,
    '入站验签没有把主副两把都喂进去 —— 副密钥就是「假配置面」(字段在、没人读)');
  assert.match(src, /if \(keyHit === null\) \{[\s\S]{0,200}return envelope\(907/,
    '两把都不通过时没有回 907');
  // 路由里不许再写第二份「算一遍签名再比一次」——那是分叉的起点。
  assert.ok(!/ehSign\([^)]*\) !== sign/.test(src), '路由里还留着单把密钥的比对 —— 两套判定');
});

test('接线 · 副密钥是密钥项、选填,且**接口与页面都拿不到它**', async () => {
  const { PROVIDER_FIELDS, redactConfig } = await import('../src/lib/providerIntegrationSpec');
  const f = PROVIDER_FIELDS.elitehubz.find((x) => x.key === 'apiKeySecondary');
  assert.ok(f, 'EliteHubz 没有登记副密钥字段');
  assert.equal(f!.secret, true, '副密钥不是密钥项 —— 会明文入库、界面回显');
  assert.equal(f!.required, false, '副密钥被写成必填 —— 平时它就该是空的');
  assert.equal(f!.legacyEnv, null, '副密钥挂了一个 legacy env 名 —— 它是接入面之后新加的,没有 env 前身');
  // 脱敏之后只剩掩码,连平台超管也拿不到明文(密钥红线)。
  const red = redactConfig('elitehubz', { apiKeySecondary: 'the-real-secondary-key' })
    .find((x) => x.key === 'apiKeySecondary')!;
  assert.equal(red.configured, true);
  assert.ok(!red.value.includes('the-real'), '副密钥明文进了视图 —— 接口永不回显是红线');
});

test('接线 · 两条出站各自都量了时钟偏差(逐个一条,不合并)', () => {
  // 合并成「至少有一处量了」的话,删掉其中一处照样绿(纪律 ②⁷)——
  // 而删掉的那一处正是「对方目录接口正常、拉注单接口的机器时钟偏了」这类问题唯一的信号。
  const client = code(read(CLIENT));
  assert.match(client, /await noteClockSkew\(res\.headers\.get\('date'\), `出站 \$\{method\} \$\{path\}`\)/,
    '目录同步 / 厂牌清单 / 启动那条出站没有量时钟偏差');
  const betdata = code(read(BETDATA));
  assert.match(betdata, /await noteClockSkew\(res\.headers\.get\('date'\), '出站 拉注单 betdata'\)/,
    '每日注单拉取那条出站没有量时钟偏差');
  // **必须排在解析信封之前**:对方回 500 / 非 JSON 时下面就抛了,而那些响应同样带 Date 头,
  // 「对方在报错」与「两边时钟差了三分钟」恰恰是同一批故障最需要分开的两件事。
  for (const [src, label] of [[client, 'client.ehCall'], [betdata, 'betdata.betdataCall']] as const) {
    const noteAt = src.indexOf('noteClockSkew(');
    const parseAt = src.indexOf('JSON.parse(text)');
    assert.ok(noteAt > 0 && parseAt > noteAt,
      `${label}:量测排在了解析信封之后 —— 对方报错的那些响应就再也量不到时钟`);
  }
});

test('接线 · 时钟出口:超阈 → 报警、回到阈值内 → 收掉(两个方向各一条)', () => {
  const body = fnBody(code(read(SKEW)), 'noteClockSkew', 'T10 告警出口');
  assert.match(body, /if \(failing\) \{[\s\S]*?reportCondition\(clockSkewAlert\([^)]*\), true\)/,
    '超阈没有报警');
  assert.match(body, /\} else \{[\s\S]*?reportCondition\(clockSkewOkAlert\(skewMs\), false\)/,
    '回到阈值内没有收掉告警 —— 故障恢复后告警一直挂着,下一次真出事反而被当成「那条还没消」');
  // 口径 ②:拿不到对方 Date 头就什么都不做(记 0 会让这一行永远绿着)。
  assert.match(body, /if \(skewMs === null\) return null;/,
    '拿不到对方 Date 头时没有直接返回 —— 记成 0 等于「两边完全一致」的假绿');
  // 口径 ①:绝不把异常抛回调用方(量不到偏差不该让玩家启动失败)。
  assert.match(body, /\} catch \(e\) \{[\s\S]*?console\.error/, '告警出口没有兜住异常');
});

test('接线 · 服务状况页 EliteHubz 卡真的多了时钟那一行', () => {
  const health = read('src/lib/serviceHealth.ts');
  const card = regionFrom(health, 'export async function ehChannelService', '\nexport async function ', 'T10 卡片取数');
  assert.match(card, /readEhClockLine\(\)/, 'EliteHubz 卡没有读时钟那一行');
  assert.match(card, /const lines = \[\.\.\.ipLines, clockLine\];/, '读了但没并进 lines —— 页面上看不到');
  assert.match(card, /detail: v\.detail, lines \}/, 'lines 没有放进返回值');
  const client = read('src/app/admin/services/ServicesClient.tsx');
  assert.match(client, /\(s\.lines \?\? \[\]\)\.map\(/, '前端没有渲染 lines —— 后端给了页面也不显示');
});

// 「换钥流程写进了交接文档,四步一步不少」已并进 test/handover.test.ts G1-06 ~ G1-11(2026-09-11 T09),
// 四步仍是逐步一行,「换钥」小节不足 800 字即前置红。
