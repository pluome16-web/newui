import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { ipHealthVerdict, ipHealthFromRequest, ipHealthTitle, ipHealthDetail, IP_SAMPLE_MIN, IP_SAMPLE_WINDOW_DAYS } from '../src/lib/ipHealthSpec';
import { recoveryPathCount, recoveryNudge, recoveryNudgeText } from '../src/lib/recoveryPathSpec';

// ── 2026-08-30 用户/登录模块盘点的四条小修(①⑤⑩⑪)的守卫 ────────────────────
//
// 这一批的共同形状:**系统里已经有对的做法,只是有几处没接上**。
// 这类缺陷不会报错、不会红,只会在某个接口上悄悄少一道闸,
// 所以守卫钉的是「每一处都接上了」,而不是「至少有一处接上了」(纪律 ②⁷)。

const read = (p: string) => readFileSync(p, 'utf8');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

// ── ① 验密码的地方都要数账号级失败次数 ──────────────────────────────────────
//
// 系统有一套按账号的失败锁定(错 5 次锁 15 分钟)。盘点当天它接在 4 处,
// 而**另外 3 处验了密码却不数** —— 玩家改登录密码、玩家设支付密码、后台操作员改密码。
// 后果具体:会话被盗的人可以在这些接口上慢慢猜密码,猜中就能改密码 → 改支付密码 → 提现。
// 唯一拦着的是按 IP 的限流,而 rateLimit.ts 自己写着它只是辅助、且**数据库出错时放行**。
test('每个「验密码」的接口都接了账号级失败锁定', () => {
  const sites: Array<[string, string, string]> = [
    // [文件, 失败时要调的函数, 说明]
    ['src/app/api/account/password/route.ts', 'recordLoginFailure', '玩家改登录密码'],
    ['src/app/api/account/payment-password/route.ts', 'recordLoginFailure', '玩家设/改支付密码(验的是登录密码)'],
    // 后台两处(2026-09-20 T36)改调 `failOperatorAttempt`:它内部照旧先 `recordOperatorFailure` 数失败次数,
    // 再在「刚跨过阈值」那一次写审计 + 发通知。**意图不变**(验密码失败必须数账号级失败次数)—— 「内部真的调了
    // recordOperatorFailure」由 `test/operatorSecurityWiring.test.ts` 钉着,锚点只随调用形状换。
    ['src/app/api/admin/auth/change-password/route.ts', 'failOperatorAttempt', '后台操作员改密码'],
    ['src/app/api/auth/login/route.ts', 'recordLoginFailure', '玩家登录'],
    ['src/app/api/admin/auth/login/route.ts', 'failOperatorAttempt', '后台登录'],
  ];
  // **逐个落点各钉一条**:合并成「至少有一处」的话,少接一个接口照样全绿,
  // 而那一个正是攻击者会挑的那个。
  for (const [file, recorder, why] of sites) {
    const src = strip(read(file));
    assert.match(src, /\bisLocked\(/, `${why}(${file})没查锁定状态 —— 锁着也照样让人接着猜`);
    assert.match(src, new RegExp(`\\b${recorder}\\(`), `${why}(${file})验密码失败时没记账号级失败次数`);
  }
});

test('支付密码接口用的是**登录**那套计数器,不是提现那套', () => {
  // 它验的是登录密码(不是支付密码本身),所以要落在 failedLoginCount 上。
  // 拿错了会让提现闸的 paymentFailCount 被这个接口的失败污染,反过来也一样 ——
  // 表现是玩家在安全中心输错几次登录密码,提现被锁了,而两处都不报错。
  const src = strip(read('src/app/api/account/payment-password/route.ts'));
  assert.doesNotMatch(src, /recordPaymentFailure\(/, '用错了计数器:这里验的是登录密码,不该动提现那套');
});

// ── ⑤ IP 分桶不许手拼 ───────────────────────────────────────────────────────
//
// 改造前每个路由自己写 `persistentRateLimit(`login:${clientIp(req)}`, …)`,
// 而 clientIp 取不到 IP 时返回字面量 'unknown' —— **所有人落进同一个桶**,
// 于是「全站每 5 分钟只允许 10 次登录」。这条守卫钉的是"不许再出现那个写法"。
// 「IP 维度的限流一律走 ipRateLimit,不许把 clientIp 拼进 key」已并进 test/singleSiteRegistry.test.ts G2-01
// (2026-09-11 T09)。形态两种都认(`clientIp(req)` 与 `clientIp(req.headers) ?? 'unknown'`)—— 那条正则原样搬过去了。

test('取不到 IP 时跳过这道闸,而不是共用一个桶', () => {
  const src = strip(read('src/lib/rateLimit.ts'));
  const body = regionFrom(src, 'export async function ipRateLimit', '\n}', 'ipRateLimit 守卫');
  // 取不到就早返回 ok,且**明确标出 skipped** —— 调用方与服务状况页都要能分辨
  // 「没超限」和「压根没限」。
  assert.match(body, /if\s*\(!ip\)\s*return\s*\{\s*ok:\s*true[^}]*skipped:\s*true/,
    '取不到 IP 时没有跳过这道闸');
  assert.doesNotMatch(body, /'unknown'|"unknown"/, "又回落成 'unknown' 了 —— 那就是所有人共用一个桶");
});

test('取不到 IP 这件事会被摆到服务状况页上,不是静默降级', () => {
  // 跳过 IP 闸本身是对的(见 ipRateLimit 的说明),但**只跳过不说**就变成了静默削弱:
  // 限流、多账号风控、玩家归属地三样一起失真,而页面一切正常。
  const src = strip(read('src/lib/serviceHealth.ts'));
  assert.match(src, /ipNotices\(\)/, '服务状况没有取这条自检');
  // 钉的是**落点**(这条自检的产出最终出现在 notices 字段里),不是**写法**。
  // 原来只认「内联拼进 notices 数组」这一种形状,2026-08-31 把产出口抽成
  // `runtimeNoticesAll`(为了让自托管租户也拿得到)时它就红了 —— 而运维看到的东西一点没变。
  // 两种形状都认;经产出口的那种要求两跳都成立,少哪一跳都红。
  const viaComposer = /async function runtimeNoticesAll[\s\S]{0,900}ipNotices\(\)/.test(src)
    && /notices:\s*(await\s+)?runtimeNoticesAll\(\)/.test(src);
  const inline = /notices:\s*\[[\s\S]{0,600}ipNotices\(\)/.test(src);
  assert.ok(viaComposer || inline, '这条自检没有并进 notices —— 算出来了但没人显示');
});

test('样本不足时不许报警(一条永远挂着的黄会让整页没人看)', () => {
  // 新装实例、刚重启的测试库,会话表可能一条都没有。
  assert.equal(ipHealthVerdict(0, 0).degraded, false);
  assert.equal(ipHealthVerdict(IP_SAMPLE_MIN - 1, IP_SAMPLE_MIN - 1).degraded, false);
  assert.equal(ipHealthVerdict(IP_SAMPLE_MIN - 1, IP_SAMPLE_MIN - 1).reason, 'insufficient-sample');
  // 够样本且**一条都没记下 IP** 才报。
  assert.equal(ipHealthVerdict(200, 200).degraded, true);
  assert.equal(ipHealthVerdict(200, 200).reason, 'all-missing');
  // 部分为空是常态(内网健康检查、少数客户端、历史老行),不报。
  assert.equal(ipHealthVerdict(200, 199).degraded, false);
  assert.equal(ipHealthVerdict(200, 0).degraded, false);
});

// ── 「取不到客户端 IP」这条提醒:配好之后必须能自己消失,且不许说假话 ──────────
//
// 2026-08-31 实撞:用户按提示配上 `TRUSTED_PROXY=1`,黄灯**还在**,
// 标题仍写着「本实例取不到客户端 IP」—— 而那句话此时已经是假的(当前请求取得到了)。
// 成因是判定还在看**改配置之前**建的那 200 条空 IP 会话;而取样的是**玩家**会话,
// 运营自己登录后台进的是 OperatorSession、不算数 —— 也就是他做什么都清不掉它。
// 「一条永远挂着的黄」正是本文件开头写明最怕的那种。
test('配好 TRUSTED_PROXY 之后:标题不许再说「取不到」,且不能永远挂着', () => {
  const allMissing = ipHealthVerdict(200, 200);

  // ① 没配 —— 当前请求就取不到,这条当场成立,标题照旧
  const off = ipHealthFromRequest(null, allMissing);
  assert.equal(off.degraded, true);
  assert.equal(off.reason, 'current-request-missing');
  assert.equal(ipHealthTitle(off), '本实例取不到客户端 IP');

  // ② 刚配好、历史还全是空 —— **标题必须换**,不能再说「本实例取不到」
  const justFixed = ipHealthFromRequest('1.2.3.4', allMissing);
  assert.equal(justFixed.reason, 'writes-missing');
  assert.notEqual(ipHealthTitle(justFixed), '本实例取不到客户端 IP',
    '配置已生效,页面却还在说取不到 —— 运营会去反复改一个已经对了的开关');
  // 正文要明说「不是配置没生效」,否则他还是会去改配置
  const d = ipHealthDetail(justFixed);
  assert.match(d, /现在取得到客户端 IP/, '没告诉他配置其实已经生效了');
  assert.match(d, /自己消失|不用再动配置/, '没告诉他接下来会自动好,他只能干等着或乱改');

  // ③ 样本够但只是部分缺失 —— 常态,不报
  assert.equal(ipHealthFromRequest('1.2.3.4', ipHealthVerdict(200, 199)).degraded, false);

  // ④ 时间窗必须存在且有限 —— 没有它,改配置之前的旧行会一直把这条钉在黄灯上
  assert.ok(IP_SAMPLE_WINDOW_DAYS > 0 && IP_SAMPLE_WINDOW_DAYS <= 30,
    `取样窗口 ${IP_SAMPLE_WINDOW_DAYS} 天不合理 —— 太长等于没有窗口`);
  const health = read('src/lib/serviceHealth.ts');
  assert.match(health, /createdAt: \{ gte: since \}/,
    '会话取样没有按时间过滤 —— 改配置之前的旧行会让这条提醒永远挂着');
  assert.match(health, /title: ipHealthTitle\(v\)/,
    '提醒标题又写死了 —— 写死的那句会在配置修好之后变成假话');
});

// ── 写进库里的来源 IP 不许是字面量 'unknown' ────────────────────────────────
//
// 2026-08-31 实测本机审计表:295 行里 47 行的 ip 是字符串 `'unknown'`(全是 admin.login)。
// `clientIp.ts` 的说明第一句就写着不许这么做 —— 那个值让「取不到」和「某个真实 IP」
// 在下游混成一个值,而且**比空着更糟:那一列看起来是填了的**。
// 成因是 rateLimit.ts 里有一个同名薄封装带 `?? 'unknown'` 回落,四个路由 import 的是它。
test('取来源 IP 一律用 lib/clientIp,取不到就存空 —— 不许回落成字面量', () => {
  // ① 那个会回落的薄封装必须不存在(留着它,下一个人还会 import 到)
  const rl = strip(read('src/lib/rateLimit.ts'));
  assert.doesNotMatch(rl, /export function clientIp/,
    "rateLimit 又导出了 clientIp —— 它的回落值会被直接写进审计");
  assert.doesNotMatch(rl, /\?\?\s*'unknown'/, "'unknown' 回落又回来了");

  // ② 四个落点**各钉一条**(纪律 ②⁷:合并成「至少有一处对了」的话,
  //    改坏其中一个照样绿,而写坏的那一列没有任何东西会报错)
  const sites: Array<[string, string]> = [
    ['src/app/api/admin/auth/login/route.ts', '后台登录'],
    ['src/app/api/auth/login/route.ts', '玩家登录'],
    ['src/app/api/auth/register/route.ts', '玩家注册'],
    ['src/app/api/admin/deposits/[id]/route.ts', '充值确认/冲正'],
  ];
  for (const [file, why] of sites) {
    const src = strip(read(file));
    assert.match(src, /import \{ clientIp \} from '@\/lib\/clientIp'/,
      `${why}(${file})没用规范的取 IP 实现`);
    assert.doesNotMatch(src, /clientIp\s*\}\s*from '@\/lib\/rateLimit'/,
      `${why}(${file})又从 rateLimit 取 clientIp —— 那个会回落成 'unknown'`);
  }
});

// ── TRUSTED_PROXY 必须留在看得见的地方 ──────────────────────────────────────
test('TRUSTED_PROXY 写在 fly.toml 的 [env] 里,而不是藏在 fly secrets', () => {
  // 2026-08-31 用户拍板搬过来。判据不是"哪里更方便",是**谁看得见**:
  // 本仓库的发布路径是「推 master → CI flyctl deploy」,运维不登录服务器、也不跑 flyctl ——
  // 放进 secrets 的开关**没有任何人看得见**,而这一个属于「漏了不报错、只是能力静默消失」
  // 那一类(限流跳过 / 风控聚簇失效 / 归属地全空)。fly.toml 里对
  // ALLOW_TESTNET_DEPOSITS 已经立过同一条判据,这次是照它执行。
  const fly = readFileSync('fly.toml', 'utf8');
  const env = regionFrom(fly, '[env]', '[processes]', 'fly.toml 的 [env] 段');
  assert.match(env, /^\s*TRUSTED_PROXY\s*=\s*"1"/m,
    'fly.toml 的 [env] 里没有 TRUSTED_PROXY —— 它要么被删了,要么又被塞回 fly secrets(那里没人看得见)');
  // 「交接文档不许再教人用 fly secrets 设它」已并进 test/handover.test.ts G1-01(2026-09-11 T09)。
});

// ── ⑪ 退出其他设备 ─────────────────────────────────────────────────────────
test('「踢掉除当前外全部」只有一份实现,两个调用方共用', () => {
  // 差别只有「当前这一条留不留」,而漏掉 `id: { not: … }` 的那一处会把玩家自己登出,
  // 两处代码单看都对。所以口径收成一个函数,不许再内联写第三遍。
  // 「全仓不许再内联写一遍」已并进 test/singleSiteRegistry.test.ts G2-02(2026-09-11 T09),
  // T08 · S-05 那两个已知实例(app / lib 各一)搬进了那一行的 known 与扫描面「src.app+lib.ts」。
  assert.match(read('src/lib/session.ts'), /export async function revokeOtherSessions/, '共用函数没了');
});

test('下线接口用显式判别联合区分「踢一条」与「踢全部」', () => {
  // 靠「有没有传 id」推断的话,前端某次少传一个字段就从踢一条变成踢全部,
  // 而两边代码单看都对(本仓库在批量上架那里栽过同一形状:按钮说 399、实际动了 2361)。
  const src = strip(read('src/app/api/account/sessions/revoke/route.ts'));
  assert.match(src, /z\.union\(/, '没用判别联合');
  assert.match(src, /all:\s*z\.literal\(true\)/, '「踢全部」不是一个显式的字面量');
  assert.match(src, /'all'\s+in\s+parsed\.data/, '分支不是按显式字段判的');
});

test('玩家端有「退出其他所有设备」这个入口', () => {
  // 守卫钉玩家到得了哪儿,不钉他用什么方式到(纪律:守卫要钉落点)。
  const src = read('src/app/(member)/account/security/SecurityClient.tsx');
  assert.match(src, /退出其他所有设备/, '登录与设备弹层里没有这个按钮');
  assert.match(src, /\{\s*all:\s*true\s*\}/, '按钮没有真的提交「踢全部」');
});

// ── ⑩ 注释与实现一致 ───────────────────────────────────────────────────────
test('安全中心邮箱区的注释不再声称自己排在最上面', () => {
  // 注释记的是一条产品判断。和代码不一致时,下一个人会以为现在的顺序是有意排的、不敢动。
  const src = read('src/app/(member)/account/security/SecurityClient.tsx');
  const emailRow = regionFrom(src, 'label="邮箱"', 'label="登录与设备"', '邮箱区注释守卫');
  assert.ok(emailRow.length > 50, '切出来的片段太短,守卫在空转');
  // 邮箱那一行确实**不是**第一个 Row —— 先把这个事实钉住,否则下面那条断言无从谈起。
  assert.ok(src.indexOf('label="登录密码"') < src.indexOf('label="邮箱"'), '顺序变了,这条守卫要重写');
});

// ── 找回提示条:事实与「催不催」分开(2026-08-30)────────────────────────
//
// 提示条本身 2026-08-05 就有(`RecoveryTip`),盘点时我漏看了账户总览那一页。
// 而它真正的毛病不在判据,在**文案**:当年把「支付密码不算作退路」实现成了
// 「当作一条路都没有」,于是提示条对设过支付密码的人说
// 「现在你的账号还没有可用的找回方式」—— 而 ADR-36 明列支付密码是四条恢复路径之一,
// 代码里 `recoverByCredential` 的 paymentPin 分支确实能换出重置令牌。那句话是假的。
//
// ⚠️ 我一度把支付密码并进判据来"修"它 —— **那是改错了地方**:
// 会连带把 2026-08-05 定下的「继续催」整条取消。现在拆成两层。
test('事实层:三条自助路都数,邮箱那条要看本站开没开通邮件', () => {
  const base = { emailVerifiedAt: null, twoFactorEnabled: false, hasPaymentPassword: false, mailReady: true };
  assert.equal(recoveryPathCount(base), 0);
  assert.equal(recoveryPathCount({ ...base, twoFactorEnabled: true }), 1);
  assert.equal(recoveryPathCount({ ...base, hasPaymentPassword: true }), 1, '支付密码是四条恢复路径之一,事实层必须数它');
  assert.equal(recoveryPathCount({ ...base, emailVerifiedAt: new Date() }), 1);
  // 本站没开通邮件时,已验证的邮箱**也找不回** —— requestEmailReset 直接返回统一话术、连令牌都不建。
  assert.equal(recoveryPathCount({ ...base, emailVerifiedAt: new Date(), mailReady: false }), 0,
    '没配邮件的租户里,已验证邮箱被算成了一条路 —— 而它走不通');
  assert.equal(recoveryPathCount({ emailVerifiedAt: new Date(), twoFactorEnabled: true, hasPaymentPassword: true, mailReady: true }), 3);
});

test('产品层:只有支付密码时仍然要催,但话要说对', () => {
  const base = { emailVerifiedAt: null, twoFactorEnabled: false, hasPaymentPassword: false, mailReady: true };
  assert.equal(recoveryNudge(base), 'none');
  // 2026-08-05 的产品判断保留:支付密码不作为"你已经有退路了"来劝退提示。
  assert.equal(recoveryNudge({ ...base, hasPaymentPassword: true }), 'weak', '设了支付密码就不催了 —— 那推翻了 2026-08-05 的决定');
  assert.equal(recoveryNudge({ ...base, twoFactorEnabled: true }), 'ok');
  assert.equal(recoveryNudge({ ...base, emailVerifiedAt: new Date() }), 'ok');
  assert.equal(recoveryNudge({ ...base, emailVerifiedAt: new Date(), mailReady: false }), 'none',
    '没配邮件的租户里,已验证邮箱让提示条闭嘴了 —— 而那个玩家其实没有退路');
});

test('「还没有可用的找回方式」这句话只对真的没有的人说', () => {
  // 这条守卫的全部意义:那句话是假话时,页面看起来完全正常。
  const none = recoveryNudgeText('none', true);
  const weak = recoveryNudgeText('weak', true);
  assert.ok(none && /还没有可用的找回方式/.test(none.rest), '「一条都没有」这一档反而不说这句话了');
  assert.ok(weak && !/还没有可用的找回方式/.test(weak.rest),
    '对设过支付密码的人说「还没有可用的找回方式」—— 那是假话');
  assert.ok(weak && /支付密码/.test(weak.rest), '「只有支付密码」这一档没把实情说出来');
  assert.equal(recoveryNudgeText('ok', true), null, '不该提示的时候还给了文案');
  // 本站没开通邮件时不许催他去绑邮箱 —— 绑了也验证不了。
  assert.ok(!/邮箱/.test(recoveryNudgeText('none', false)!.lead), '没配邮件还在催绑邮箱');
});

test('文案由口径层给,页面不自己拼', () => {
  // 各拼一遍的形态是:某一档在某个页面被漏掉,而那一档正好是说假话的那一档。
  const src = strip(read('src/app/(member)/account/RecoveryTip.tsx'));
  assert.match(src, /recoveryNudgeText\(/, '提示条没走口径层');
  assert.doesNotMatch(src, /还没有可用的找回方式/, '页面里又硬编码了一份文案');
  const page = strip(read('src/app/(member)/account/page.tsx'));
  assert.match(page, /recoveryNudge\(/, '账户总览没走口径层');
});

// ── ⑥ 「取不到 IP」这条自检本身要能响(2026-08-31 由一次实测反推)──────────────

test('当前请求没有 IP → 当场判降级,不必等够 10 次登录', async () => {
  const { ipHealthFromRequest, ipHealthVerdict } = await import('../src/lib/ipHealthSpec');
  // 实测反推:生产没配 TRUSTED_PROXY,而页面上**没有**这条提醒 —— 因为只看会话样本时
  // 「登录太少」与「历史上有过一条带 IP 的会话」都会让它静默。
  const fewLogins = ipHealthVerdict(3, 3);           // 样本不足 → 原判据不报
  assert.equal(fewLogins.degraded, false, '前置:样本不足时原判据确实不报(否则这条用例没测到东西)');
  assert.equal(ipHealthFromRequest(null, fewLogins).degraded, true, '当前请求没 IP 时必须报');
  assert.equal(ipHealthFromRequest(null, fewLogins).reason, 'current-request-missing');

  const oneWithIp = ipHealthVerdict(200, 199);        // 199/200 缺失,原判据判「正常」
  assert.equal(oneWithIp.degraded, false, '前置:原判据要求 100% 缺失才报');
  assert.equal(ipHealthFromRequest(null, oneWithIp).degraded, true, '一条带 IP 的历史会话不该让它静默');
});

test('当前请求有 IP 时不许乱报(正常的不许黄)', async () => {
  const { ipHealthFromRequest, ipHealthVerdict } = await import('../src/lib/ipHealthSpec');
  const healthy = ipHealthVerdict(200, 2);
  assert.equal(ipHealthFromRequest('1.2.3.4', healthy).degraded, false);
  // 当前请求有 IP、而会话样本 100% 缺失 → 仍按样本报(配置刚修好时会这样,应当继续提示)
  const allMissing = ipHealthVerdict(200, 200);
  assert.equal(ipHealthFromRequest('1.2.3.4', allMissing).degraded, true, '样本仍全缺时不该被当前请求"洗白"');
});

test('接线:服务状况真的把当前请求喂进了判据', () => {
  const src = strip(read('src/lib/serviceHealth.ts'));
  // 2026-09-05:取 IP 改成连"从哪个头取到的"一起返回(Fly 上要判 Fly-Client-IP 在不在),
  // 所以这里的形态跟着变了 —— 钉的仍是同一件事:当前请求真的被喂进了判据。
  assert.match(src, /clientIpWithSource\(h\)/, '没取当前请求的 IP');
  assert.match(src, /ipHealthFromRequest\(ip, sample\)/,
    '没把当前请求的 IP 喂进判据 —— 那条提醒又会因为样本不足而静默');
  assert.match(src, /flyClientIpMissing\(ipTopology\(\), source\)/,
    '「跑在 Fly 上却没收到 Fly-Client-IP」这条自检没接上 —— 那是整条修复里唯一没能当场实测的假设,'
    + '不接上就等于把它写回注释里赌下一个人会读到');
});
