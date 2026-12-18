import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { categoriesCurveValue, duplicateCountries, countryName } from '../src/lib/geoTiers';
import { ipToKey, rangeToKeys, isNonPublicIp } from '../src/lib/geoIpKey';
import { clientIp } from '../src/lib/clientIp';
import { scoreDimension, type UserCtx } from '../src/lib/profileEngine';
import { DEFAULT_PROFILE_CONFIG, ProfileConfigSchema, type ProfileConfig } from '../src/lib/profileConfig';
import { metricValueKey, type MetricValue } from '../src/lib/profileMetricDefs';

const code = (f: string) => readFileSync(f, 'utf8')
  .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const CTX: UserCtx = {
  tenureDays: 100, everDeposited: true, everBet: true, daysSinceLastBet: 1,
  activeDaysRecent: 5, activeDaysPrev: 5, activeDays30: 10,
};

// ── 判定口径:喂真实数据形状跑一遍(不 grep 源码,见 change-discipline ②ˣ) ──────

test('市场分层打分:命中分组 / 未列出走默认 / 大小写无关', () => {
  const curve = { kind: 'categories' as const, groups: [{ countries: ['CN', 'TH'], pct: 100 }, { countries: ['VN'], pct: 40 }], defaultPct: 20 };
  assert.equal(categoriesCurveValue(curve, 'CN'), 10000);
  assert.equal(categoriesCurveValue(curve, 'th'), 10000, '国家码比较必须大小写无关 —— 运营手输小写是常态');
  assert.equal(categoriesCurveValue(curve, 'VN'), 4000);
  assert.equal(categoriesCurveValue(curve, 'US'), 2000, '没列出的国家要走 defaultPct,不是 0');
});

test('分组重叠检测:同一个国家出现在两组要被指出来', () => {
  assert.deepEqual(duplicateCountries([{ countries: ['CN', 'TH'] }, { countries: ['th', 'VN'] }]), ['TH']);
  assert.deepEqual(duplicateCountries([{ countries: ['CN'] }, { countries: ['TH'] }]), []);
});

test('国家码 → 可读名走运行时内置,不维护对照表', () => {
  assert.equal(countryName('CN'), '中国');
  assert.ok(countryName('ZZ').length > 0, '未分配的两位码不能崩(Intl 会给「未知地区」)');
  assert.equal(countryName('123'), '123', '格式不合法原样返回');
  assert.equal(countryName(''), '—');
});

// ── **本轮最大隐患的对照守卫**:类别型的值必须真的进权重归一 ──────────────────
//
// PRD 审查查出:引擎有三处按「值里有没有 v 字段」判定,新的类别型分支会被静默当成无数据 ——
// 因子在配置页上好好的、权重也写着,却一分不贡献,运营完全看不出来。
// 所以这条不是断言「代码里有 cat 分支」,而是**算两次分,看它有没有把分数拉动**。
test('启用市场分层后分数确实随它变化(不是加了权重却不动分)', () => {
  const cfg: ProfileConfig = JSON.parse(JSON.stringify(DEFAULT_PROFILE_CONFIG));
  const base = { ...cfg.dimensions.value, factors: [{ metric: 'activeDays' as const, window: 'd30' as const, weight: 50, curve: { kind: 'linearCap' as const, cap: 10 } }] };
  const withGeo = {
    ...base,
    factors: [...base.factors, {
      metric: 'geoTier' as const, window: 'lifetime' as const, weight: 50,
      curve: { kind: 'categories' as const, groups: [{ countries: ['CN'], pct: 100 }], defaultPct: 0 },
    }],
  };
  const vals = new Map<string, MetricValue>([
    [metricValueKey('activeDays', 'd30'), { v: 2 }],          // 达成 20%
    [metricValueKey('geoTier', 'lifetime'), { cat: 'CN' }],   // 达成 100%
  ]);
  const lookup = (m: Parameters<typeof metricValueKey>[0], w: Parameters<typeof metricValueKey>[1]) => vals.get(metricValueKey(m, w));

  const without = scoreDimension('value', { ...cfg, dimensions: { ...cfg.dimensions, value: base } }, lookup, CTX);
  const withIt = scoreDimension('value', { ...cfg, dimensions: { ...cfg.dimensions, value: withGeo } }, lookup, CTX);

  assert.equal(without.score, 20);
  assert.equal(withIt.score, 60, '市场分层没有进权重归一 —— 因子看着在、实际一分不贡献(假配置面)');
  const geoFactor = withIt.factors.find((f) => f.metric === 'geoTier');
  assert.ok(geoFactor && !geoFactor.noData, '市场分层被标成了无数据');
  assert.equal(geoFactor!.raw, '中国', '因子明细里原始值应显示可读国家名');
});

test('识别不出国家 → 记无数据、不参与权重,而不是记 0 分', () => {
  const cfg: ProfileConfig = JSON.parse(JSON.stringify(DEFAULT_PROFILE_CONFIG));
  const dim = {
    ...cfg.dimensions.value,
    factors: [
      { metric: 'activeDays' as const, window: 'd30' as const, weight: 50, curve: { kind: 'linearCap' as const, cap: 10 } },
      { metric: 'geoTier' as const, window: 'lifetime' as const, weight: 50, curve: { kind: 'categories' as const, groups: [{ countries: ['CN'], pct: 100 }], defaultPct: 0 } },
    ],
  };
  const vals = new Map<string, MetricValue>([
    [metricValueKey('activeDays', 'd30'), { v: 2 }],
    [metricValueKey('geoTier', 'lifetime'), { noData: true }],
  ]);
  const r = scoreDimension('value', { ...cfg, dimensions: { ...cfg.dimensions, value: dim } }, (m, w) => vals.get(metricValueKey(m, w)), CTX);
  assert.equal(r.score, 20, '未识别国家的玩家应只由其余因子决定分数;记 0 分会把他从 20 拉到 10');
});

// ── 配置校验(fail-closed) ────────────────────────────────────────────────────

function cfgWith(factor: unknown) {
  const c = JSON.parse(JSON.stringify(DEFAULT_PROFILE_CONFIG));
  c.dimensions.value.factors = [factor];
  return c;
}

test('配置闸:类别型指标只能配分组表,数值指标不能配分组表', () => {
  const wrongCurve = cfgWith({ metric: 'geoTier', window: 'lifetime', weight: 10, curve: { kind: 'linearCap', cap: 10 } });
  assert.equal(ProfileConfigSchema.safeParse(wrongCurve).success, false, '类别型配数值曲线必须拒绝 —— 否则引擎会把它当无数据,静默不生效');

  const wrongMetric = cfgWith({ metric: 'activeDays', window: 'd30', weight: 10, curve: { kind: 'categories', groups: [{ countries: ['CN'], pct: 100 }], defaultPct: 0 } });
  assert.equal(ProfileConfigSchema.safeParse(wrongMetric).success, false, '数值指标配分组表必须拒绝');

  const ok = cfgWith({ metric: 'geoTier', window: 'lifetime', weight: 10, curve: { kind: 'categories', groups: [{ countries: ['CN'], pct: 100 }], defaultPct: 20 } });
  assert.equal(ProfileConfigSchema.safeParse(ok).success, true, '正确搭配必须能保存');
});

test('配置闸:同一个国家不能出现在两个分组里', () => {
  const dup = cfgWith({ metric: 'geoTier', window: 'lifetime', weight: 10, curve: { kind: 'categories', groups: [{ countries: ['CN'], pct: 100 }, { countries: ['cn'], pct: 10 }], defaultPct: 0 } });
  assert.equal(ProfileConfigSchema.safeParse(dup).success, false, '重叠国家会让同一个人有两个分数');
});

// ── 存量不变:上线前后价值分一分不动 ─────────────────────────────────────────
test('平台默认配置**不含**市场分层 —— 上线不动任何存量玩家的分数', () => {
  const metrics = DEFAULT_PROFILE_CONFIG.dimensions.value.factors.map((f) => f.metric);
  assert.ok(!metrics.includes('geoTier'),
    '把市场分层加进平台默认 = 全体玩家的价值档在下一次刷新后集体重算,而正在跑的营销活动与定向群发的命中人群会变,且没人预先知道会变成什么样');
  assert.deepEqual(metrics, ['netDeposit', 'ggr', 'turnover', 'activeDays', 'recencyDays'],
    '价值维度的默认因子集合被改动了 —— 这条钉住「本次上线对存量零影响」');
});

// ── IP 解析 ──────────────────────────────────────────────────────────────────

test('IP → 定宽键:v4 / v6 / IPv4-mapped 归 v4 族 / 非法与私网返回 null', () => {
  assert.deepEqual(ipToKey('8.8.8.8'), { family: 4, hex: '08080808' });
  assert.deepEqual(ipToKey('::ffff:8.8.8.8'), { family: 4, hex: '08080808' },
    'IPv4-mapped 必须归到 v4 族 —— 数据集里 v4 段存在 family=4,查 v6 族永远查不到');
  assert.equal(ipToKey('2001:db8::1')?.family, 6);
  assert.equal(ipToKey('2001:db8::1')?.hex.length, 32, 'v6 键必须定宽 32 位,否则字典序 ≠ 数值序');
  assert.equal(ipToKey('8.8.8.8')?.hex.length, 8);
  for (const bad of ['', '不是IP', '1.2.3', '999.1.1.1', '10.0.0.1', '192.168.1.1', '::1', '127.0.0.1', '169.254.169.254']) {
    assert.equal(ipToKey(bad), null, `${bad} 应返回 null`);
  }
});

test('定宽零填充下字典序 == 数值序(整个查询形状依赖这条)', () => {
  const keys = ['1.0.0.0', '9.9.9.9', '10.0.0.0', '200.1.1.1'].map((ip) => ipToKey(ip)?.hex ?? '');
  const viaString = [...keys].sort();
  assert.deepEqual(viaString, keys.filter(Boolean).length === keys.length ? keys.filter((k) => k) : viaString);
  // 10.x 是私网会被挡掉,单独验一组公网的
  const pub = ['1.0.0.0', '9.9.9.9', '11.0.0.0', '200.1.1.1'].map((ip) => ipToKey(ip)!.hex);
  assert.deepEqual([...pub].sort(), pub, '十六进制定宽键的字典序必须与 IP 数值序一致');
});

test('数据集导入:同族才成段,起点大于终点丢弃,私网段照常入库', () => {
  assert.deepEqual(rangeToKeys('1.0.0.0', '1.0.0.255'), { family: 4, startHex: '01000000', endHex: '010000ff' });
  assert.equal(rangeToKeys('1.0.0.0', '::1'), null, '跨族的段必须丢弃');
  assert.equal(rangeToKeys('2.0.0.0', '1.0.0.0'), null, '起点大于终点 = 数据坏行');
  assert.ok(rangeToKeys('10.0.0.0', '10.255.255.255'), '私网段要能入库 —— 查询侧短路即可,导入侧不该挑食');
  assert.ok(isNonPublicIp('10.0.0.1'));
  // 2026-08-01 生产实测查出:带冒号的 IPv4-mapped 写法走不到点分十进制判定,会被当成公网。
  // 查询路径不受影响(ipToKey 先折过),但回填脚本直接用它分类,会把内网用户报成「公网但查不到」。
  assert.ok(isNonPublicIp('::ffff:192.168.0.114'), 'IPv4-mapped 的私网地址必须判为非公网');
  assert.ok(isNonPublicIp('::ffff:127.0.0.1'));
  assert.ok(!isNonPublicIp('::ffff:8.8.8.8'), 'IPv4-mapped 的公网地址不能误判成私网');
});

// ── 安全:伪造请求头不能改变解析出的 IP ────────────────────────────────────────

test('信任反代时取 XFF 最右项 —— 客户端伪造的最左项无效', () => {
  const prev = process.env.TRUSTED_PROXY;
  try {
    process.env.TRUSTED_PROXY = '1';
    const h = new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8, 203.0.113.9' });
    assert.equal(clientIp(h), '203.0.113.9',
      '取了最左项 = 玩家加一个请求头就能伪造归属地并影响自己的价值分');

    process.env.TRUSTED_PROXY = '';
    const h2 = new Headers({ 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '203.0.113.9' });
    assert.equal(clientIp(h2), '203.0.113.9', '不信任反代时不许读 XFF');
    assert.equal(clientIp(new Headers()), null, '拿不到要返回 null,不能返回 "unknown" 之类混进下游');
    assert.equal(clientIp(new Headers({ 'x-real-ip': '::ffff:1.2.3.4' })), '1.2.3.4', 'IPv4-mapped 要剥壳');
  } finally {
    if (prev === undefined) delete process.env.TRUSTED_PROXY; else process.env.TRUSTED_PROXY = prev;
  }
});

// ── 接线(纯函数守卫不覆盖调用点,见 change-discipline ②⁗) ────────────────────

test('接线:四处取客户端 IP 都调共享实现,不许再内联解析 XFF', () => {
  const files = ['src/lib/session.ts', 'src/lib/adminSession.ts', 'src/lib/rateLimit.ts', 'src/integrations/cryptogame/signing.ts'];
  for (const f of files) {
    const s = code(f);
    assert.match(s, /clientIp|sharedClientIp/, `${f} 没有调共享实现`);
    assert.ok(!/x-forwarded-for'\)\?\.split\(','\)\[0\]/.test(s),
      `${f} 还在内联取 XFF 最左项 —— 那是可伪造的一项`);
  }
});

test('接线:注册写注册地、登录写最近登录地,且登录是先比后写', () => {
  assert.match(code('src/app/api/auth/register/route.ts'), /recordSignupCountry\(/, '注册没有落归属地');
  assert.match(code('src/app/api/auth/login/route.ts'), /recordLoginCountry\(/, '登录没有落最近登录地');
  const geo = code('src/lib/geoip.ts');
  assert.match(geo, /cur\?\.lastCountry === country/,
    '登录写 lastCountry 没有先比后写 —— 每次登录都会产生一条上报事件,而登录路径本来不写 User 表');
  assert.match(geo, /where: \{ id: userId, country: null \}/,
    '注册地不是"仅空值时写" —— 注册地只写一次,不该被后来的登录覆盖');
});

test('接线:市场分层的取值来自注册地,且识别不出记 noData', () => {
  const s = code('src/lib/profileMetrics.ts');
  const i = s.indexOf("geoTier:lifetime");
  assert.ok(i > 0, '批量加载器里没有市场分层');
  const around = s.slice(Math.max(0, i - 600), i + 600);
  assert.match(around, /country: true/, '取的不是注册地字段');
  assert.match(around, /noData: true/, '识别不出国家时没记 noData —— 记 0 分会把没认出来的玩家判低价值');
});

// ── 上报归属(用户 2026-08-01 拍板:上报) ────────────────────────────────────

test('上报:国籍**不**被剥离(平台要看市场分布),而地理数据集表被排除', () => {
  const s = code('src/lib/reporting.ts');
  const redact = s.slice(s.indexOf('CAPTURE_REDACT'), s.indexOf('SECRET_COLUMNS'));
  assert.ok(!/'country'/.test(redact) && !/'lastCountry'/.test(redact),
    '国籍被剥离了 —— 平台的跨租户市场分布会静默失去数据源,而中心侧不会报任何错(2026-08-01 产品拍板要上报)');
  assert.match(s, /'GeoIpRange'/,
    '地理数据集表没登记进排除册 —— 一次导入 40 万行会产生 40 万条上报事件,撑爆自托管实例');
});

// ── 可观测:静默失效必须有信号 ────────────────────────────────────────────────

test('可观测:数据集导没导,运维与运营各自的页面都要能看到', () => {
  const guide = code('src/app/admin/deployment-guide/DeploymentGuideClient.tsx');
  assert.match(guide, /地理数据集/, '部署指南页没有数据集自检 —— 运维不知道自己漏了一步');
  assert.match(guide, /geoip:import/, '没告诉运维怎么补');

  const cfgPage = code('src/app/admin/user-profile/UserProfileConfig.tsx');
  assert.match(cfgPage, /该因子当前对所有玩家都不生效/,
    '画像配置页没有就地信号 —— 运营会以为配了就生效,而它一分不动分(配置项的信号要长在它自己身上)');

  const api = code('src/app/api/admin/user-profile/route.ts');
  assert.match(api, /geoDatasetStatus\(\)/, '配置页的接口没返回数据集状态,前端那句提示永远不会出现');
});

test('数据集自检:**平台与租户两种视角都要有**,且带时效', () => {
  // 2026-08-01 用户追问「部署指南有没有遗漏」时查出:自检卡原来只挂在 `isPlatform` 分支里 ——
  // 而**自托管实例的运维走的正是租户视角**,最需要这条提醒的人恰恰看不到。
  // 这是「入口按形态拆开钉」的同一类(见 frontend-aurora:一个入口在两种形态各有落点时,
  // 写成「任一命中即通过」的守卫,删掉其中一个照样绿)。
  const api = code('src/app/api/admin/deployment-guide/route.ts');
  const platformBranch = api.slice(api.indexOf("mode: 'platform'"), api.indexOf("mode: 'tenant'"));
  const tenantBranch = api.slice(api.indexOf("mode: 'tenant'"));
  assert.match(platformBranch, /geoDatasetStatus\(\)/, '平台视角的接口没返回数据集状态');
  assert.match(tenantBranch, /geoDatasetStatus\(\)/,
    '租户视角的接口没返回数据集状态 —— 自托管实例的运维就是走这个视角,他看不到就等于没有这个信号');

  const ui = code('src/app/admin/deployment-guide/DeploymentGuideClient.tsx');
  const i = ui.indexOf('<GeoDatasetCard');
  assert.ok(i > 0, '页面没渲染自检卡');
  const before = ui.slice(0, i);
  const lastPlatformGate = before.lastIndexOf('{isPlatform &&');
  const lastTenantGate = before.lastIndexOf('{!isPlatform &&');
  assert.ok(lastPlatformGate < 0 && lastTenantGate < 0,
    '自检卡被关进了某个视角分支里 —— 必须在两种视角之前无条件渲染');

  // 时效:陈旧比缺失更危险(缺失看得出来,陈旧静默错判)
  const lib = code('src/lib/geoip.ts');
  assert.match(lib, /stale/, '状态里没有陈旧判定');
  assert.match(lib, /GEOIP_IMPORTED_KEY/, '没有记录导入时间');
  assert.match(code('scripts/geoip-import.ts'), /systemState\.upsert/,
    '导入脚本没记时间 —— 页面上就永远显示不出「多久没更新」');
  assert.match(ui, /建议每月重跑一次|没更新,建议重导/, '页面没告诉运维要定期重导');
});

test('自托管开服清单包含导入地理数据集', () => {
  const s = code('scripts/instance-setup.mjs');
  assert.match(s, /geoip:import/, '开服清单漏了导入数据集 —— 新实例上线后归属地会恒为空');
  assert.match(s, /不导入不会报错/, '清单没说清楚"不做会怎样",运维会当成可选项跳过');
});

test('平台市场分布:未识别必须是显式的一格,不能只画已识别的那部分', () => {
  const lib = code('src/lib/platformReports.ts');
  assert.match(lib, /marketDistribution/, '没有市场分布读侧');
  assert.match(lib, /country: r\.lastCountry \?\? null/, '未识别没有作为 null 保留 —— 会被当成不存在');
  const view = code('src/app/admin/reports/PlatformReports.tsx');
  assert.match(view, /未识别/, '视图里没有未识别这一格 —— 分布图会假装所有玩家都认出了国家');
});
