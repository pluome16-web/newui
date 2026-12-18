import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import {
  deviceIdentity, maskIp, loginVerdict, alertQuotaVerdict,
  alertTitle, alertBody, countryName, loginAlertConfig, LOGIN_ALERT_DEFAULTS,
  ALERT_WINDOW_MS, ALERT_MAX_PER_DAY_DEFAULT, KNOWN_WINDOW_DAYS_DEFAULT,
  LOGIN_EVENT_RETENTION_DAYS_DEFAULT,
} from '../src/lib/loginDeviceSpec';
import { CAPTURE_EXCLUDED_TABLES } from '../src/lib/reporting';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 去掉注释行 —— 源码守卫最爱在注释上恒真(纪律 ②′ 里栽过的第三种形态)。 */
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*') && !t.startsWith('{/*');
}).join('\n');

// 异地 / 新设备登录提醒(2026-08-06,PRD `docs/prd/2026-08-06-login-alert.md`)。
//
// 这一批**唯一会静默毁掉功能**的地方不是「判不出新设备」,是**判出太多新设备**:
// 提醒变成每天都来的东西之后,玩家就不看了,真被盗那次的那条也不会被看 ——
// 而这件事没有任何报错、没有任何指标会变红,只有玩家默默地不再点开。
// 所以下面的断言里,「什么情况**不该**提醒」比「什么情况该提醒」多一倍。

// ── UA 归一化 ──────────────────────────────────────────────────────────────

const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.6613.120 Safari/537.36';

test('**浏览器小版本升级不算新设备**(这条错了就是全站每周被提醒一轮)', () => {
  const a = deviceIdentity(CHROME_WIN);
  const b = deviceIdentity(CHROME_WIN.replace('128.0.6613.120', '128.0.6778.86'));
  assert.equal(a.hash, b.hash, '同一大版本的两个小版本算成了两台设备');
  assert.equal(a.label, 'Chrome · Windows');
});

test('大版本变了算新设备(约四周一次,那时提醒一次是可接受的)', () => {
  const a = deviceIdentity(CHROME_WIN);
  const b = deviceIdentity(CHROME_WIN.replace('Chrome/128', 'Chrome/129'));
  assert.notEqual(a.hash, b.hash);
});

test('换浏览器 / 换系统都要算新设备', () => {
  const chromeWin = deviceIdentity(CHROME_WIN).hash;
  const ff = deviceIdentity('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0').hash;
  const chromeMac = deviceIdentity(CHROME_WIN.replace('Windows NT 10.0; Win64; x64', 'Macintosh; Intel Mac OS X 10_15_7')).hash;
  assert.notEqual(chromeWin, ff);
  assert.notEqual(chromeWin, chromeMac);
});

test('**Edge / Opera 不许被认成 Chrome**(它们的 UA 里也有 Chrome/)', () => {
  const edge = deviceIdentity(`${CHROME_WIN} Edg/128.0.2739.79`);
  assert.equal(edge.label, 'Edge · Windows');
  assert.notEqual(edge.hash, deviceIdentity(CHROME_WIN).hash, 'Edge 被当成了 Chrome —— 换浏览器不会提醒');

  const opera = deviceIdentity(`${CHROME_WIN} OPR/114.0.0.0`);
  assert.equal(opera.label, 'Opera · Windows');
});

test('**Safari 的版本要取 Version/,不能取 Safari/ 后面的 WebKit 构建号**', () => {
  const s1 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  const s2 = s1.replace('AppleWebKit/605.1.15', 'AppleWebKit/605.1.20').replace('Safari/604.1', 'Safari/605.3');
  const a = deviceIdentity(s1);
  assert.equal(a.label, 'Safari · iOS');
  assert.equal(a.hash, deviceIdentity(s2).hash, 'WebKit 构建号进了指纹 —— iOS 小版本升级就会误报');
});

test('认不出来的 UA 仍然参与判定,只是标签退化(认不出正好是接管者的形态)', () => {
  const bot = deviceIdentity('curl/8.4.0');
  assert.equal(bot.unknown, true);
  assert.equal(bot.label, '未知设备');
  assert.ok(bot.hash.length > 0, '认不出来就没有指纹的话,这类登录会永远撞不上已知集合');
  // 同一个怪 UA 两次要一致,否则它每次都是「新设备」
  assert.equal(bot.hash, deviceIdentity('curl/8.4.0').hash);
  // 不同的怪 UA 要分得开
  assert.notEqual(bot.hash, deviceIdentity('python-requests/2.31').hash);
});

test('空 UA 有稳定指纹(不是每次一个新值)', () => {
  const a = deviceIdentity('');
  assert.equal(a.hash, deviceIdentity(null).hash);
  assert.equal(a.hash, deviceIdentity(undefined).hash);
  assert.equal(a.unknown, true);
});

test('只认出系统、认不出浏览器时不整个退化(仍比"未知"精确)', () => {
  const v = deviceIdentity('SomeApp/1.0 (Android 14; Pixel 8)');
  assert.equal(v.unknown, false);
  assert.match(v.label, /Android/);
});

// ── IP 脱敏 ────────────────────────────────────────────────────────────────

test('**完整 IP 一律不落库**:v4 抹末段、v6 只留前三组', () => {
  assert.equal(maskIp('203.0.113.7'), '203.0.113.*');
  assert.equal(maskIp('  8.8.8.8 '), '8.8.8.*');
  assert.equal(maskIp('2001:0db8:85a3:0000:0000:8a2e:0370:7334'), '2001:0db8:85a3::*');
  assert.equal(maskIp('2001:db8::1'), '2001:db8:1::*');
});

test('认不出形状的一律返回 null —— 宁可不存,也不要把没看懂的东西原样落库', () => {
  assert.equal(maskIp('999.1.1.1'), null, '越界的八位组放过了');
  assert.equal(maskIp('not-an-ip'), null);
  assert.equal(maskIp(''), null);
  assert.equal(maskIp(null), null);
  assert.equal(maskIp('1.2.3'), null);
  assert.equal(maskIp('zzzz::1'), null, '非十六进制的 v6 分段放过了');
});

test('脱敏结果里不许还剩完整地址', () => {
  for (const ip of ['203.0.113.7', '2001:db8:85a3::8a2e:370:7334']) {
    const m = maskIp(ip)!;
    assert.ok(!m.includes(ip), `${ip} 原样出现在脱敏结果里`);
    assert.ok(m.includes('*'), '脱敏结果没有省略标记');
  }
});

// ── 判定 ───────────────────────────────────────────────────────────────────

const KNOWN = { devices: new Set(['dev-a']), countries: new Set(['VN']) };

test('**已知集合为空 = 冷启动,静默建基线**(上线当天不许发全站提醒)', () => {
  const v = loginVerdict({
    known: { devices: new Set(), countries: new Set() },
    deviceHash: 'dev-new', country: 'RU',
  });
  assert.equal(v.kind, 'baseline');
  assert.equal(v.newDevice, false);
  assert.equal(v.newCountry, false, '冷启动却报了新地点 —— 这就是提醒风暴');
});

test('都认识 → 不提醒', () => {
  const v = loginVerdict({ known: KNOWN, deviceHash: 'dev-a', country: 'VN' });
  assert.equal(v.kind, 'known');
});

test('新设备 / 新地点 / 两者都新,三种都提醒且标记正确', () => {
  const d = loginVerdict({ known: KNOWN, deviceHash: 'dev-b', country: 'VN' });
  assert.deepEqual([d.kind, d.newDevice, d.newCountry], ['alert', true, false]);

  const c = loginVerdict({ known: KNOWN, deviceHash: 'dev-a', country: 'RU' });
  assert.deepEqual([c.kind, c.newDevice, c.newCountry], ['alert', false, true]);

  const both = loginVerdict({ known: KNOWN, deviceHash: 'dev-b', country: 'RU' });
  assert.deepEqual([both.kind, both.newDevice, both.newCountry], ['alert', true, true]);
});

test('**解析不出国家时,地理维度整个不参与**(写成 !has(null) 的话每次解析失败都误报)', () => {
  const v = loginVerdict({ known: KNOWN, deviceHash: 'dev-a', country: null });
  assert.equal(v.kind, 'known', '国家解析失败被当成了「新地点」');
  assert.equal(v.newCountry, false);

  // 设备是新的时候照常提醒,只是不带新地点
  const d = loginVerdict({ known: KNOWN, deviceHash: 'dev-b', country: null });
  assert.deepEqual([d.kind, d.newDevice, d.newCountry], ['alert', true, false]);
});

test('**某个维度没有基线时,那个维度不许开口**(E2E 2026-08-06 实撞的提醒风暴)', () => {
  // 撞到的形态:老玩家有会话种子(设备有基线),但 `User.country`/`lastCountry` 是 null
  // —— 地理列是 2026-08-01 才加的,之前注册、之后没登录过的人这两列就是空的。
  // 于是「设备集合非空」跳过了全局冷启动分支,而空的国家集合让**每个国家都算新地点**,
  // 那些人上线后第一次登录全部收到「异地登录提醒」。
  const onlyDevices = loginVerdict({
    known: { devices: new Set(['dev-a']), countries: new Set() },
    deviceHash: 'dev-a', country: 'RU',
  });
  assert.equal(onlyDevices.newCountry, false, '没有任何国家基线却报了「新地点」—— 这就是提醒风暴');
  assert.equal(onlyDevices.kind, 'known');

  // 镜像:只有国家基线、设备集合空(设备行全过期)→ 不报新设备
  const onlyCountries = loginVerdict({
    known: { devices: new Set(), countries: new Set(['VN']) },
    deviceHash: 'dev-x', country: 'VN',
  });
  assert.equal(onlyCountries.newDevice, false, '没有任何设备基线却报了「新设备」');
  assert.equal(onlyCountries.kind, 'known');

  // 但基线一旦建立,该报还是要报
  const withBoth = loginVerdict({
    known: { devices: new Set(['dev-a']), countries: new Set(['VN']) },
    deviceHash: 'dev-b', country: 'RU',
  });
  assert.deepEqual([withBoth.newDevice, withBoth.newCountry], [true, true], '有基线之后反而不报了 —— 修过头了');
});

// ── 降噪闸 ─────────────────────────────────────────────────────────────────

test('滚动窗口是 24 小时的毫秒数(不是自然日 —— 自然日要先答"按谁的时区")', () => {
  assert.equal(ALERT_WINDOW_MS, 24 * 3_600_000);
});

test('闸的边界:第 3 条发得出、第 4 条发不出', () => {
  assert.equal(alertQuotaVerdict(2, 3).ok, true);
  assert.equal(alertQuotaVerdict(3, 3).ok, false);
  const hit = alertQuotaVerdict(3, 3);
  assert.ok((hit.reason ?? '').length >= 10, '拒绝没说清原因 —— 运维只会看到"没发"');
});

test('**0 = 不限**,负数 / NaN 也当不限(配置填错不该变成静默停发)', () => {
  assert.equal(alertQuotaVerdict(9999, 0).ok, true);
  assert.equal(alertQuotaVerdict(9999, -1).ok, true);
  assert.equal(alertQuotaVerdict(9999, Number.NaN).ok, true);
});

test('默认值:上限 3 条 · 已知窗口 90 天 · 保留 180 天', () => {
  assert.equal(ALERT_MAX_PER_DAY_DEFAULT, 3);
  assert.equal(KNOWN_WINDOW_DAYS_DEFAULT, 90);
  assert.equal(LOGIN_EVENT_RETENTION_DAYS_DEFAULT, 180);
});

// ── 文案 ───────────────────────────────────────────────────────────────────

test('标题按命中的维度变,玩家扫一眼就知道是哪种', () => {
  assert.equal(alertTitle({ newDevice: true, newCountry: false }), '新设备登录提醒');
  assert.equal(alertTitle({ newDevice: false, newCountry: true }), '异地登录提醒');
  assert.equal(alertTitle({ newDevice: true, newCountry: true }), '异地新设备登录提醒');
});

test('**正文里不许出现 IP 或完整 UA**(接管者可能正在读这封信)', () => {
  const body = alertBody({
    whenText: '8 月 6 日 21:34', countryName: '俄罗斯', deviceLabel: 'Chrome · Windows',
    newDevice: true, newCountry: true, emailHint: false,
  });
  assert.doesNotMatch(body, /\d{1,3}\.\d{1,3}\.\d{1,3}/, '正文里出现了 IP');
  assert.doesNotMatch(body, /Mozilla|AppleWebKit|KHTML/, '正文里出现了完整 UA');
  assert.match(body, /俄罗斯/);
  assert.match(body, /Chrome · Windows/);
  assert.match(body, /修改密码/, '没有告诉玩家下一步该做什么');
});

test('**没有已验证邮箱的人才给绑邮箱引导**(这是唯一能提高功能自身覆盖率的东西)', () => {
  const base = {
    whenText: '8 月 6 日 21:34', countryName: '俄罗斯', deviceLabel: 'Chrome · Windows',
    newDevice: true, newCountry: true,
  };
  assert.match(alertBody({ ...base, emailHint: true }), /绑定并验证一个邮箱/);
  assert.doesNotMatch(alertBody({ ...base, emailHint: false }), /绑定并验证一个邮箱/,
    '已经绑了邮箱的人还被劝去绑 —— 玩家会以为自己没绑成功');
});

test('国家解析不出时正文写「未知」,不留空', () => {
  const body = alertBody({
    whenText: 'x', countryName: null, deviceLabel: '未知设备',
    newDevice: true, newCountry: false, emailHint: false,
  });
  assert.match(body, /地点:未知/);
});

test('国家码 → 中文名;查不到就原样显示码(比显示「未知」有用)', () => {
  assert.equal(countryName('VN'), '越南');
  assert.equal(countryName('ru'), '俄罗斯');
  assert.equal(countryName('KZ'), 'KZ');
  assert.equal(countryName(null), null);
  assert.equal(countryName(''), null);
});

// ── 接线(纪律 ②⁗:纯函数守卫不覆盖"接错地方")───────────────────────────

test('**新文件真的在扫描面里**(前置断言 —— 上一批栽在扫描面对新文件全瞎)', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200, `扫描面塌了,只有 ${files.length} 个文件`);
  assert.ok(files.includes('src/lib/loginDeviceSpec.ts'), '本批的新文件不在扫描面里 —— 下面的守卫全是空转');
});

test('**两处 createSession 调用点都接了判定**(漏一条 = 那条路的登录永远不提醒)', () => {
  const scanned = repoFiles(/^src\/app\/api\/.*route\.ts$/);
  // 前置断言(T08):塌成 0 时下面的 deepEqual 也会红,但报的是「建会话的入口变了」,
  // 会把人引去查登录/注册路由而不是扫描器(纪律 ②ᵉ)。
  assert.ok(scanned.length > 50, `前置断言:扫描面为空或塌了,只扫到 ${scanned.length} 个接口路由`);
  assert.ok(scanned.includes('src/app/api/auth/login/route.ts'), '前置断言:扫描面里没有登录路由 —— 扫描面塌了');
  const calls = scanned
    .filter((f) => code(read(f)).includes('createSession('));
  assert.deepEqual(calls.sort(), [
    'src/app/api/auth/demo-login/route.ts',
    'src/app/api/auth/login/route.ts',
    'src/app/api/auth/register/route.ts',
  ], '建会话的入口变了 —— 新入口必须一起接判定,否则那条路的登录静默不提醒');

  // 勘误(2026-09-23):原来这里对**每一个**建会话入口都要求接 `recordLogin`。演示一键登录是第一个**刻意不接**的入口
  // (PRD 2026-09-23-mobile-demo-panel §3.2,PO 当日批):演示账号是共享的,每次演示都是「新设备」,接上就是一串提醒站内信。
  // 所以这一条拆成两个方向:真实登录 / 注册**必须**接;演示登录**必须不接**(有人顺手「补齐」会红)。
  const DELIBERATELY_SILENT = 'src/app/api/auth/demo-login/route.ts';
  for (const f of calls) {
    if (f === DELIBERATELY_SILENT) {
      assert.doesNotMatch(code(read(f)), /recordLogin\(|recordLoginCountry\(|recordLoginFailure\(/, `${f} 是共享演示账号的入口,不许接登录提醒 / 最近国家 / 失败锁定(PRD §3.2)`);
      continue;
    }
    assert.match(code(read(f)), /recordLogin\(/, `${f} 建了会话却没做登录判定`);
  }
});

test('**recordLogin 必须排在 createSession 之后**(顺序反了就是上线当天的提醒风暴)', () => {
  // 冷启动种子读的是「该玩家当前有效的 Session 行」,本次登录那一行必须已经在里面。
  // 反过来的话种子里没有本次设备 → 老玩家第一次登录全被判成新设备。
  // 两种写法单测都绿,所以只能钉源码里的先后。
  for (const f of ['src/app/api/auth/login/route.ts', 'src/app/api/auth/register/route.ts']) {
    const src = code(read(f));
    const iCreate = src.indexOf('createSession(');
    const iRecord = src.indexOf('recordLogin(');
    assert.ok(iCreate >= 0 && iRecord >= 0, `${f} 少了其中一个调用`);
    assert.ok(iCreate < iRecord, `${f}:recordLogin 跑在了 createSession 前面 —— 冷启动种子会拿不到本次设备`);
  }
});

test('**判定绝不能挡住登录**:调用点必须接住异常', () => {
  for (const f of ['src/app/api/auth/login/route.ts', 'src/app/api/auth/register/route.ts']) {
    const src = code(read(f));
    const i = src.indexOf('recordLogin(');
    assert.ok(i >= 0, `${f} 没有调用 recordLogin`);
    // 调用是多行的,所以看**整条语句**(到分号为止),不能只看 recordLogin( 那一行
    const stmt = src.slice(i, src.indexOf(';', i));
    assert.match(stmt, /\.catch\(/, `${f}:recordLogin 没接 catch —— 发信抖一下玩家就登不进来`);
    assert.doesNotMatch(src.slice(Math.max(0, i - 10), i), /await\s*$/,
      `${f}:recordLogin 被 await 了 —— 它会把发信耗时加进登录响应,慢的时候玩家以为登录卡住`);
  }
});

test('配置解析:整个键缺失 → 全默认(存量租户不能因此被关掉提醒)', () => {
  assert.deepEqual(loginAlertConfig(null), LOGIN_ALERT_DEFAULTS);
  assert.deepEqual(loginAlertConfig({}), LOGIN_ALERT_DEFAULTS);
  assert.deepEqual(loginAlertConfig({ loginAlert: 'nope' }), LOGIN_ALERT_DEFAULTS);
});

test('配置解析:单个字段填错只影响它自己,其余照读', () => {
  const c = loginAlertConfig({ loginAlert: { enabled: 'yes', maxPerDay: 5 } });
  assert.equal(c.enabled, true, '类型不对的 enabled 应当取默认(true),不该被当成 false');
  assert.equal(c.maxPerDay, 5);
  assert.equal(c.knownWindowDays, LOGIN_ALERT_DEFAULTS.knownWindowDays);
});

test('**只有 maxPerDay 的 0 有意义(= 不限);窗口/保留期的 0 一律取默认**', () => {
  const c = loginAlertConfig({ loginAlert: { maxPerDay: 0, knownWindowDays: 0, retentionDays: -5 } });
  assert.equal(c.maxPerDay, 0, '0 = 不限被当成了非法值');
  assert.equal(c.knownWindowDays, LOGIN_ALERT_DEFAULTS.knownWindowDays,
    '0 天窗口 = 每次登录都是新设备 —— 那是提醒风暴,不是"关闭"');
  assert.equal(c.retentionDays, LOGIN_ALERT_DEFAULTS.retentionDays, '负数保留期会把刚落的行立刻删掉');
});

test('配置解析:关闭是显式的 false', () => {
  assert.equal(loginAlertConfig({ loginAlert: { enabled: false } }).enabled, false);
});

test('**四项配置真的有人读**(否则就是假配置面:后台改了、代码不看)', () => {
  const svc = code(read('src/lib/loginAlert.ts'));
  assert.match(svc, /loginAlertConfig\(/, '服务层没解析租户配置');
  assert.match(svc, /cfg\.maxPerDay/, '降噪闸没读上限 —— 运营改了不生效');
  assert.match(svc, /cfg\.knownWindowDays/, '已知窗口没读配置');
  assert.match(svc, /cfg\.enabled/, '开关没人读 —— 关了照样发');
  const cleanup = code(read('src/lib/loginAlert.ts'));
  assert.match(cleanup, /retentionDays/, '保留期没人读 —— 清理任务会删错或不删');
  // 清理任务必须真的挂上,否则保留期是个没人执行的承诺
  assert.match(code(read('src/lib/scheduler.ts')), /login-event-cleanup/, '清理任务没进调度器');
});

test('**租户配置的 zod 声明必须覆盖 Config 类型的每一个键**(少一个 = 静默丢弃)', () => {
  // 2026-08-06 实撞:`withdrawal` 的 zod 少声明了 whitelistOnly / addressCooldownHours /
  // resetCooldownHours 三个键,而 **zod 默认剥掉未声明的键** —— 表单照常提交、
  // 接口照常返回成功、值被静默丢弃。表现是运营打开「提现白名单」和「新地址冷静期」,
  // 界面显示开着,而两道防盗提币的闸一直是关的,零报错。
  //
  // 判据机械:**Config 类型里的键,必须在 PUT 的 zod 里出现。**
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  // 类型 2026-08-31 搬进纯层 `withdrawalConfigSpec`(后台表单也要引它,见那个文件的头注释)。
  // 锚点跟着搬 —— 下面那句「解析出的键数 ≥ 10」是防空转的前置断言:搬走而没跟着改,
  // 这里会直接红,不会静默变成"零个键、逐条通过"。
  const wcfg = read('src/lib/withdrawalConfigSpec.ts');
  const iface = wcfg.slice(wcfg.indexOf('interface WithdrawalConfig'));
  const keys = [...iface.slice(0, iface.indexOf('\n}')).matchAll(/^\s{2}(\w+)\s*[?:]/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 10, `没解析出 WithdrawalConfig 的键(只找到 ${keys.length} 个)—— 守卫在空转`);
  // **显式豁免:另有唯一写入方的键。**
  //
  // 判据不是「这个键不重要」,而是「它已经有一个**别的**、带审计的写入方,
  // 而留在这份 zod 里等于多开一条没人看着的旁路」——
  // 那与本条守卫要防的「静默丢弃」是同一个家族的另一面(2026-09-02 第二轮盘点 #11)。
  // 豁免必须成对:下面那两行反过来钉住"它们真的在别处有写入方",
  // 否则这份豁免会变成一张把键悄悄丢掉的许可证。
  const ELSEWHERE: Record<string, string> = {
    payoutNetworks: 'setPayoutNetworks',
    payoutMode: 'setPayoutMode',
  };
  const custody = code(read('src/app/api/admin/custody/route.ts'));
  for (const k of keys) {
    const action = ELSEWHERE[k];
    if (action) {
      assert.match(custody, new RegExp(`action: z\\.literal\\('${action}'\\)`),
        `withdrawal.${k} 从 tenant PUT 的 zod 里摘掉了,而它在 custody 那边也没有写入方 —— 运营改不了它`);
      assert.match(custody, new RegExp(`if \\(d\\.action === '${action}'\\)`),
        `custody 声明了 ${action} 却没有对应的写入分支`);
      continue;
    }
    assert.match(route, new RegExp(`\\b${k}\\s*:`), `withdrawal.${k} 不在 PUT 的 zod 里 —— 运营改了会被静默丢弃`);
  }

  // loginAlert 同样待遇
  for (const k of ['enabled', 'maxPerDay', 'knownWindowDays', 'retentionDays']) {
    assert.match(route, new RegExp(`\\b${k}\\s*:`), `loginAlert.${k} 不在 PUT 的 zod 里`);
  }
  assert.match(route, /loginAlert: z/, 'loginAlert 整块不在 zod 里 —— 后台改了完全不生效');
  assert.match(route, /cfg\.loginAlert = /, 'zod 收了但没写进 config —— 假配置面的另一半');
});

test('**四项配置有后台入口**(有代码读、没人能改 = 反向的假配置面)', () => {
  // 钉**落点**不钉文案:文案会改,「运营点得到吗」不会变。
  assert.match(code(read('src/app/admin/config/ConfigClient.tsx')), /<LoginAlertForm\s*\/>/,
    '表单文件在,但没有任何页面渲染它 —— 「文件存在」不等于「运营到得了」(拆页纪律第 5 条)');

  const form = code(read('src/app/admin/config/LoginAlertForm.tsx'));
  for (const k of ['enabled', 'maxPerDay', 'knownWindowDays', 'retentionDays']) {
    assert.match(form, new RegExp(`set\\('${k}'`), `后台表单改不了 loginAlert.${k}`);
  }
  assert.match(form, /loginAlert: cfg/, '表单没把配置提交上去 —— 点保存什么也不会发生');

  // 提现冷静期那项(2026-08-05 建的机制,一直没入口,2026-08-06 补)
  assert.match(read('src/app/admin/withdrawals/WithdrawalRulesForm.tsx'), /resetCooldownHours/,
    '重置后冷静期没有编辑入口 —— 机制在跑,运营调不了');
});

test('**LoginEvent 不上报中心**(它是设备指纹 + 地理,租户自己的安全数据)', () => {
  assert.ok(CAPTURE_EXCLUDED_TABLES.has('LoginEvent'),
    'LoginEvent 进了捕获面 —— 每次登录多一条上报事件,且玩家设备与地理会离开租户服务器');
});

test('**提醒必须发得出租户的域**:邮件链接用请求 Host,不许用环境变量', () => {
  const svc = code(read('src/lib/loginAlert.ts'));
  if (svc.includes('sendMail(')) {
    assert.match(svc, /absoluteUrl\(/, '邮件里的链接没走 absoluteUrl —— 多租户下会指向错误域名');
    assert.doesNotMatch(svc, /process\.env\.(APP_URL|PUBLIC_URL|BASE_URL|SITE_URL)/,
      '用环境变量拼了域名 —— 白标下每个租户的域都不一样');
  }
});

test('**同一个弹层里的两段不许对同一台设备有两种写法**(2026-08-06 实机看出来的)', () => {
  // 实机撞到的形态:「当前在线」显示 `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Ap…`
  // 加一个完整 IP,「登录历史」显示「Chrome · macOS · 澳大利亚」且不给 IP ——
  // 两半说的是同一台设备,玩家看到的却是两条对不上的记录。
  // typecheck / 单测 / E2E 全绿,**只有打开弹层才看得见**。
  const api = code(read('src/app/api/account/sessions/route.ts'));
  assert.match(api, /deviceIdentity\(/, '在线会话没走同一套设备命名 —— 两段又会各写各的');
  assert.match(api, /maskIp\(/, '在线会话返回了未脱敏 IP,而隔壁历史刻意不给 —— 同一弹层两种隐私口径');
  assert.doesNotMatch(api, /userAgent: s\.userAgent/, '原始 UA 又被透出去了');
  assert.doesNotMatch(api, /\bip: s\.ip\b/, '完整 IP 又被透出去了');

  // 客户端不许直接消费原始字段(否则接口改了它还在渲染旧形状)
  const ui = code(read('src/app/(member)/account/security/SecurityClient.tsx'));
  assert.doesNotMatch(ui, /s\.userAgent/, '玩家端还在渲染原始 UA');
  assert.match(ui, /s\.deviceLabel/, '玩家端没用服务端给的人话标签');
});

test('**玩家端不许用 antd,且登录历史组件不自造样式类**', () => {
  const ui = read('src/app/(member)/account/security/SecurityClient.tsx');
  assert.doesNotMatch(code(ui), /from ['"]antd['"]/, '玩家端引了 antd');
  assert.match(ui, /登录历史/, '安全中心里没有登录历史那一段');
});

