import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeDb } from './fakeProviderIntegrationDb';
import { regionFrom } from './sliceAt';
import {
  ALL_PERMISSION_KEYS, PLATFORM_ONLY_PERMISSIONS, TENANT_SCOPE_PERMISSIONS, PLATFORM_MENUS, TENANT_MENUS,
  isPlatformOnlyPermission, permissionCeiling, grantablePermissions, DEFAULT_ROLE_TEMPLATES,
} from '../src/lib/permissions';
import { hasPermission, type OperatorWithRole } from '../src/lib/adminSession';
import { STATUS_TAGS } from '../src/components/admin';
import {
  PROVIDER_FIELDS, legacyEnvKeys, SYNC_INTERVAL_FIELD, SYNC_INTERVAL_MIN_MINUTES, type IntegrationState,
} from '../src/lib/providerIntegrationSpec';
import {
  INTEGRATION_STATE_TEXT, PROBE_SCOPE_OF, PROBE_SCOPE_TEXT, PROVIDER_TEST_LIMIT, providerTestLimitedMessage,
  formatProbeDetail, publishGate, publishBlockedMessage, PROVIDER_NOT_ENABLED_TAG, type ProbeResult,
} from '../src/lib/providerConsoleSpec';
import {
  _setProviderConsoleDepsForTest, probeProvider, testProviderConnection, setProviderEnabled, saveProviderConfig,
  listProviderConsole, providerConsoleCard, providerOfGameCode, providerStatesMap,
} from '../src/lib/providerConsole';
import {
  _setProviderIntegrationDepsForTest, _clearProviderIntegrationCacheForTest, updateProviderIntegration,
} from '../src/lib/providerIntegration';
import { registerCatalogFace } from '../src/lib/catalogCache';
import { isDomainError } from '../src/lib/domainError';
import type { fireAlert, clearAlert } from '../src/lib/opsAlert';
import type { writeAudit } from '../src/lib/audit';

// 供应商接入面 task-06:平台后台页 + 四个接口 + 权限 / 菜单 / 图标 + 游戏库标记。
// 行为断言喂内存假库与假 fetch 跑;源码断言只用来钉「接线」与「哪里不许出现什么」(纪律 ②⁗ / ②ˣ)。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 去掉行注释与块注释 —— 注释里引用一个名字不是代码。 */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const PAGE_FILES = ['src/app/platform/providers/page.tsx', 'src/app/platform/providers/ProvidersClient.tsx'];
const API_FILES = [
  'src/app/api/platform/providers/route.ts',
  'src/app/api/platform/providers/toggle/route.ts',
  'src/app/api/platform/providers/test/route.ts',
];
const NEW_KEY = 'providers.manage';

// ── 权限:平台专属集合 + 租户拿不到 ──────────────────────────────────────────

test('平台专属集合 ≥2 且新键在内;每个键都是真实权限', () => {
  assert.ok(PLATFORM_ONLY_PERMISSIONS.length >= 2, `平台专属集合只有 ${PLATFORM_ONLY_PERMISSIONS.length} 个键`);
  assert.ok(PLATFORM_ONLY_PERMISSIONS.includes('tenants.manage'), 'tenants.manage 必须在平台专属集合里');
  assert.ok(PLATFORM_ONLY_PERMISSIONS.includes(NEW_KEY), `${NEW_KEY} 必须在平台专属集合里 —— 否则租户超管自动拿到配三家密钥的权限`);
  for (const k of PLATFORM_ONLY_PERMISSIONS) {
    assert.ok(ALL_PERMISSION_KEYS.includes(k), `平台专属集合里的 ${k} 不是登记过的权限`);
    assert.ok(isPlatformOnlyPermission(k));
  }
});

test('租户可授予集合里查不到 providers.manage(逐个平台专属键各断言一次)', () => {
  for (const k of PLATFORM_ONLY_PERMISSIONS) {
    assert.ok(!TENANT_SCOPE_PERMISSIONS.includes(k), `TENANT_SCOPE_PERMISSIONS 里出现了平台专属键 ${k}`);
    assert.ok(!permissionCeiling(false).includes(k), `租户上界里出现了平台专属键 ${k}`);
    assert.ok(!grantablePermissions(ALL_PERMISSION_KEYS, false).includes(k), `租户侧即使自己持有全部键也给不出 ${k}`);
  }
  assert.ok(permissionCeiling(true).includes(NEW_KEY), '平台上界要含新键,否则平台自定义角色也授不出去');
  // 「运营管理员」模板 = 租户全权,同样不许带平台专属键
  const ops = DEFAULT_ROLE_TEMPLATES.find((t) => t.name === '运营管理员');
  assert.ok(ops && !ops.permissions.includes(NEW_KEY), '运营管理员模板里出现了 providers.manage');
});

function op(over: Partial<OperatorWithRole>): OperatorWithRole {
  return {
    id: 'op', email: 'op@x', passwordHash: '', tenantId: 't1', isSuper: true, status: 'ACTIVE', roleId: null,
    role: null, ...over,
  } as unknown as OperatorWithRole;
}

test('租户超管拿不到 providers.manage,但其余租户权限照旧;平台超管有', () => {
  const tenantSuper = op({ tenantId: 't1', isSuper: true });
  assert.equal(hasPermission(tenantSuper, NEW_KEY), false, '租户超管不该有 providers.manage');
  assert.equal(hasPermission(tenantSuper, 'tenants.manage'), false);
  assert.equal(hasPermission(tenantSuper, 'games.manage'), true, '租户超管的既有权限不能被误伤');
  const platformSuper = op({ tenantId: null, isSuper: true });
  assert.equal(hasPermission(platformSuper, NEW_KEY), true);
  const platformCustom = op({ tenantId: null, isSuper: false, role: { permissions: ['dashboard.view'] } as never });
  assert.equal(hasPermission(platformCustom, NEW_KEY), false, '平台自定义角色要显式授予');
});

test('源码:不许再写第二个「只排除一个键」的 filter;hasPermission 也不许点名 tenants.manage', () => {
  const perms = code(read('src/lib/permissions.ts'));
  assert.doesNotMatch(perms, /filter\(\s*\(?\w+\)?\s*=>\s*\w+\s*!==\s*'tenants\.manage'/,
    'permissions.ts 里又出现了 `filter(k => k !== \'tenants.manage\')` —— 平台专属键要从 PLATFORM_ONLY_PERMISSIONS 派生');
  assert.match(perms, /TENANT_SCOPE_PERMISSIONS = ALL_PERMISSION_KEYS\.filter\(\(k\) => !isPlatformOnlyPermission\(k\)\)/,
    'TENANT_SCOPE_PERMISSIONS 必须从 isPlatformOnlyPermission 派生');
  const session = code(read('src/lib/adminSession.ts'));
  assert.doesNotMatch(session, /key !== 'tenants\.manage'/, 'adminSession.hasPermission 还在硬编码 tenants.manage');
  assert.match(session, /isTenantSuper\(op\)\) return !isPlatformOnlyPermission\(key\)/, 'hasPermission 的租户超管分支必须查集合');
});

// ── 菜单与图标 ──────────────────────────────────────────────────────────────

test('平台菜单有「游戏供应商接入」,挂新权限键、在游戏管理组里紧跟分类管理;租户菜单没有', () => {
  const item = PLATFORM_MENUS.find((m) => m.path === '/platform/providers');
  assert.ok(item, '平台菜单缺 /platform/providers —— 能力存在却谁也点不到');
  assert.equal(item!.perm, NEW_KEY);
  assert.equal(item!.group, 'game');
  const i = PLATFORM_MENUS.indexOf(item!);
  assert.equal(PLATFORM_MENUS[i - 1]?.path, '/platform/game-categories', '要紧跟分类管理(同组必须连续)');
  assert.ok(!TENANT_MENUS.some((m) => m.path.endsWith('/providers')), '租户菜单不该有供应商接入(平台级商务关系)');
});

test('图标表登记了 /providers(按去掉侧前缀的页名做键)', () => {
  const shell = read('src/app/admin/AdminShell.tsx');
  const table = regionFrom(shell, 'const ICONS: Record<string, React.ReactNode> = {', '\n};', 'ICONS');
  assert.match(table, /'\/providers':\s*</, 'ICONS 里没有 /providers —— 那一项在侧栏会比别人矮半格');
});

test('四态标签登记在 STATUS_TAGS,且与文案表里的键一一对上', () => {
  for (const [state, t] of Object.entries(INTEGRATION_STATE_TEXT)) {
    assert.ok(t.tag in STATUS_TAGS, `四态 ${state} 指向的 ${t.tag} 没在 STATUS_TAGS 登记`);
  }
  assert.equal(STATUS_TAGS.PROVIDER_FORCED_OFF.text, '被服务器总闸强制关闭');
  assert.match(INTEGRATION_STATE_TEXT['forced-off'].hint, /PROVIDER_FORCE_OFF/, '总闸那一档要点名 env 键,运营才知道去哪改');
  assert.equal(INTEGRATION_STATE_TEXT['forced-off'].switchLocked, true, '总闸命中时开关不给点');
});

// ── 四态字面量只许在两个 spec 文件出现 ───────────────────────────────────────

test('页面、接口、操作层里没有第二份四态字面量', () => {
  for (const f of [...PAGE_FILES, ...API_FILES, 'src/lib/providerConsole.ts']) {
    const src = code(read(f));
    for (const lit of ['forced-off', 'unconfigured']) {
      assert.ok(!src.includes(`'${lit}'`) && !src.includes(`"${lit}"`), `${f} 里出现了四态字面量 '${lit}' —— 判定与文案要从 spec 取`);
    }
  }
});

// ── 密钥不进接口与页面 ───────────────────────────────────────────────────────

test('源码:接口与页面文件里 grep 不到明文取值与密钥字段名', () => {
  const secretKeys = [...new Set(Object.values(PROVIDER_FIELDS).flat().filter((f) => f.secret).map((f) => f.key))];
  assert.ok(secretKeys.length >= 2, '前置断言:密钥字段名扫描面塌了');
  for (const f of [...PAGE_FILES, ...API_FILES]) {
    const src = code(read(f));
    assert.doesNotMatch(src, /\.values\b/, `${f} 里出现了 .values(明文取值只给适配器与探针)`);
    for (const k of secretKeys) assert.ok(!src.includes(k), `${f} 里出现了密钥字段名 ${k}`);
  }
});

test('PUT 与 toggle 回的都是整张卡(视图 + stats),不是裸视图 —— 前端原地换卡读 stats 会白屏(各一条)', () => {
  for (const f of ['src/app/api/platform/providers/route.ts', 'src/app/api/platform/providers/toggle/route.ts']) {
    const src = code(read(f));
    assert.match(src, /const card = await providerConsoleCard\(d\.provider, tenantFilter\)/, `${f} 没有用 providerConsoleCard 回整张卡`);
    assert.match(src, /jsonOk\(\{ provider: \{ \.\.\.card, name: providerLabel\(d\.provider\) \} \}\)/, `${f} 回的不是 card`);
  }
});

test('三个接口都先 adminScope(providers.manage) 再 isPlatform 再挡一次(逐文件各一条)', () => {
  for (const f of API_FILES) {
    const src = code(read(f));
    assert.match(src, /adminScope\('providers\.manage'\)/, `${f} 没走 providers.manage`);
    assert.match(src, /if \(!isPlatform\) return jsonError\(/, `${f} 没有 isPlatform 那道闸`);
  }
});

// ── 行为:假库 + 假 fetch ────────────────────────────────────────────────────

type AuditArgs = Parameters<typeof writeAudit>[0];
type Alert = Parameters<typeof fireAlert>[0];
let db = new FakeDb();
let alerts: Alert[] = [];
let clears: string[] = [];
let fetches: Array<{ url: string; init: RequestInit | undefined }> = [];
let fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = async () => new Response('{}', { status: 200 });
let now = 1_700_000_000_000;

registerCatalogFace({
  get: async () => { throw new Error('unused'); },
  bump: async () => {},
  bumpInTx: async () => {},
  invalidateLocal: () => {},
  _clearForTest: () => {},
});

const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [...legacyEnvKeys(), 'PROVIDER_FORCE_OFF', 'CUSTODY_ENC_KEY'];
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
test.after(() => {
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  _setProviderConsoleDepsForTest(null);
  _setProviderIntegrationDepsForTest(null);
});

function reset() {
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.CUSTODY_ENC_KEY = 'unit-test-console-key';
  db = new FakeDb();
  alerts = []; clears = []; fetches = [];
  _clearProviderIntegrationCacheForTest();
  _setProviderIntegrationDepsForTest({ db, audit: async (_a: AuditArgs) => {}, now: () => now });
  _setProviderConsoleDepsForTest({
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      fetches.push({ url: String(url), init });
      return fetchImpl(String(url), init);
    }) as typeof fetch,
    fireAlert: (async (a: Alert) => { alerts.push(a); return 'sent'; }) as typeof fireAlert,
    clearAlert: (async (key: string) => { clears.push(key); return 'sent'; }) as typeof clearAlert,
    now: () => now,
    libraryStats: async () => ({ inLibrary: 7, publishedByTenants: 3 }),
  });
}

const EH_FULL = { apiUrl: 'https://eh.example', siteCode: 'SITE1', apiKey: 'eh-plain-secret-XYZ', currency: 'USD' };

async function seedElitehubz(config: Record<string, string>, enabled = false) {
  await updateProviderIntegration('elitehubz', (d) => { Object.assign(d.config, config); d.enabled = enabled; }, 'seed');
}

test('GET 视图:密钥只剩掩码,整份 JSON 里既没有明文也没有密文', async () => {
  reset();
  await seedElitehubz(EH_FULL, true);
  const cards = await listProviderConsole({});
  const json = JSON.stringify(cards);
  assert.ok(!json.includes(EH_FULL.apiKey), '响应里出现了密钥明文');
  assert.ok(!/v\d+:/.test(json), '响应里出现了密文形状');
  const eh = cards.find((c) => c.provider === 'elitehubz')!;
  const key = eh.fields.find((f) => f.key === 'apiKey')!;
  assert.equal(key.value, '••••••••');
  assert.equal(key.configured, true);
  assert.ok(key.updatedAt, '密钥项要带最后更新时间');
  assert.equal(eh.fields.find((f) => f.key === 'siteCode')!.value, 'SITE1', '非密钥项明文可见');
  assert.equal(eh.state, 'enabled');
  assert.deepEqual(eh.stats, { inLibrary: 7, publishedByTenants: 3 });
  assert.equal(cards.length, Object.keys(PROVIDER_FIELDS).length, '一家一张卡');
  const one = await providerConsoleCard('elitehubz', {});
  assert.deepEqual(one.stats, { inLibrary: 7, publishedByTenants: 3 }, '单张卡也要带计数');
  assert.equal(one.fields.find((f) => f.key === 'apiKey')!.value, '••••••••');
});

test('PUT 参数:密钥留空 = 不改;非密钥项改了生效;清除密钥走 clearSecrets', async () => {
  reset();
  await seedElitehubz(EH_FULL);
  let v = await saveProviderConfig('elitehubz', { set: { apiKey: '', siteCode: 'SITE2' }, clearSecrets: [] }, 'op');
  assert.equal(v.fields.find((f) => f.key === 'siteCode')!.value, 'SITE2');
  assert.equal(v.fields.find((f) => f.key === 'apiKey')!.configured, true, '留空不该清掉密钥');
  v = await saveProviderConfig('elitehubz', { set: {}, clearSecrets: ['apiKey'] }, 'op');
  assert.equal(v.fields.find((f) => f.key === 'apiKey')!.configured, false);
  assert.equal(v.state, 'unconfigured');
  // 未登记的键:写入口拒绝,且以 DomainError 透给界面(不是 500)
  await assert.rejects(saveProviderConfig('elitehubz', { set: { nope: 'x' }, clearSecrets: [] }, 'op'),
    (e: unknown) => isDomainError(e) && /没有这些配置项/.test((e as Error).message));
});

test('PUT 参数:目录同步周期**在保存那一刻**判下限 —— 10 分钟被拒且一个字节没落库(task-20)', async () => {
  reset();
  await seedElitehubz(EH_FULL, true);
  const before = JSON.stringify(db.rows.get('elitehubz')!.config);
  await assert.rejects(
    saveProviderConfig('elitehubz', { set: { [SYNC_INTERVAL_FIELD]: '10' }, clearSecrets: [] }, 'op'),
    (e: unknown) => isDomainError(e) && new RegExp(`${SYNC_INTERVAL_MIN_MINUTES} 分钟`).test((e as Error).message),
  );
  assert.equal(JSON.stringify(db.rows.get('elitehubz')!.config), before,
    '被拒了却还是写进去了 —— 界面会显示 10 分钟而调度器按 60 分钟跑,零信号');
});

test('PUT 参数(反方向):120 分钟保存得进去,读回来就是 120;清空 = 回默认(task-20)', async () => {
  reset();
  await seedElitehubz(EH_FULL, true);
  let v = await saveProviderConfig('elitehubz', { set: { [SYNC_INTERVAL_FIELD]: '120' }, clearSecrets: [] }, 'op');
  assert.equal(v.fields.find((f) => f.key === SYNC_INTERVAL_FIELD)!.value, '120');
  v = await saveProviderConfig('elitehubz', { set: { [SYNC_INTERVAL_FIELD]: '' }, clearSecrets: [] }, 'op');
  assert.equal(v.fields.find((f) => f.key === SYNC_INTERVAL_FIELD)!.value, '', '清不掉 —— 「留空 = 用默认」那条口径断了');
  assert.equal(v.state, 'enabled', '同步周期是选填项,清空它不该把整家判成「未配置」');
});

test('关闭必填原因:没选原因被拒(人话、DomainError);选了原因才关,且 fireAlert 被调用一次', async () => {
  reset();
  await seedElitehubz(EH_FULL, true);
  await assert.rejects(setProviderEnabled('elitehubz', false, null, 'op@x'),
    (e: unknown) => isDomainError(e) && /必须选一个原因/.test((e as Error).message));
  assert.equal(alerts.length, 0, '被拒的关闭不该发告警');

  const v = await setProviderEnabled('elitehubz', false, 'commercial', 'op@x', 'EliteHubz');
  assert.equal(v.state, 'disabled');
  assert.equal(v.disabledReason, 'commercial');
  assert.equal(alerts.length, 1, '关闭成功必须发一条运维告警');
  assert.equal(alerts[0].severity, 'warn');
  assert.match(alerts[0].key, /elitehubz/);
  assert.match(alerts[0].detail, /商务结算/, '告警要带原因(人话)');
  assert.match(alerts[0].detail, /op@x/, '告警要带谁关的');
  assert.match(alerts[0].title, /EliteHubz/, '告警标题用运营看得懂的名字');
  assert.equal(alerts[0].href, '/platform/providers');
});

test('重新开启:开关回到 enabled、原因清空、报恢复(clearAlert);缺必填时开不了', async () => {
  reset();
  await seedElitehubz(EH_FULL);
  await setProviderEnabled('elitehubz', false, 'maintenance', 'op');
  const v = await setProviderEnabled('elitehubz', true, null, 'op');
  assert.equal(v.state, 'enabled');
  assert.equal(v.disabledReason, null);
  assert.equal(clears.length, 1);
  assert.match(clears[0], /elitehubz/);
  // 开着时清必填项被拒(fail-closed 的另一半:不许把开着的连接改成缺项)
  await assert.rejects(saveProviderConfig('elitehubz', { set: {}, clearSecrets: ['apiKey'] }, 'op'),
    (e: unknown) => isDomainError(e) && /不能缺必填项/.test((e as Error).message));
  // 关了再清,然后开不回去:原因是人话
  await setProviderEnabled('elitehubz', false, 'other', 'op');
  await saveProviderConfig('elitehubz', { set: {}, clearSecrets: ['apiKey'] }, 'op');
  await assert.rejects(setProviderEnabled('elitehubz', true, null, 'op'),
    (e: unknown) => isDomainError(e) && /不能缺必填项/.test((e as Error).message));
});

test('探针档位:每个登记过的供应商都有一档(逐个断言),且每档都有文案', () => {
  const providers = Object.keys(PROVIDER_FIELDS);
  assert.ok(providers.length >= 2, '前置断言:供应商登记表塌了');
  for (const p of providers) {
    assert.ok(p in PROBE_SCOPE_OF, `供应商 ${p} 没有登记测试连接的档位(PROBE_SCOPE_OF)`);
    assert.ok(PROBE_SCOPE_TEXT[PROBE_SCOPE_OF[p]], `档位 ${PROBE_SCOPE_OF[p]} 没有文案`);
  }
  // 2026-09-04:`reachability`(只验通不通、不验签)这一档随直连 PP 电子退役一并删除 ——
  // 它读的是 PP 专属的 `apiUrl`,而且没有第二个消费方。钉住它别悄悄回来:
  // 回来了就意味着又有一家在跑「什么都不验的测试连接」,而按钮上写着「已测通」。
  assert.ok(!('reachability' in PROBE_SCOPE_TEXT), '不验签的那一档又回来了 —— 要加得先回答哪一家在用、按钮怎么说清它没验签');
  for (const sc of Object.values(PROBE_SCOPE_OF)) {
    assert.ok(['catalog', 'status'].includes(sc), `出现了未知档位 ${sc}`);
  }
});

test('探针 · EliteHubz:真发一个签了名的目录请求;结果里没有请求头、没有密钥', async () => {
  reset();
  fetchImpl = async () => new Response(JSON.stringify({ Code: 0, Message: '', Value: { Total: 2341, Games: [{}] } }), { status: 200 });
  const r = await probeProvider('elitehubz', EH_FULL);
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].url, 'https://eh.example/api/sm/services/games');
  assert.equal(fetches[0].init?.method, 'POST');
  const headers = fetches[0].init?.headers as Record<string, string>;
  assert.ok(headers['X-Sign'] && headers['X-Ts'], '目录请求必须带签名头(否则验的不是签名)');
  assert.equal(r.ok, true);
  assert.equal(r.httpStatus, 200);
  assert.equal(r.providerCode, 'Code=0');
  // 「对方共 N 款」曾经邀请了一次错误的对比(task-19,PO 验收当场撞到):同一张卡上方写着
  // 「在库 3333 款」,这里写「对方共 3366 款」,运营的第一反应是「少了 33 款没同步」—— 而一款都没少。
  // 数留着(它是连通性证据),但话必须说清它**不可比**。
  assert.match(r.message, /2341/, '原始条数没了 —— 那是「真的读到了目录」的证据');
  assert.doesNotMatch(r.message, /共 2341 款/, '「共 N 款」这个说法回来了 —— 它会被拿去和「在库 N 款」相减');
  assert.match(r.message, /未去重/, '没说清这个数是原始条数(含重复码)');
  assert.match(r.message, /不能与「在库/, '没说清它不该和在库数对比 —— 这正是被撞到的那句话');
  const json = JSON.stringify(r);
  assert.ok(!json.includes(EH_FULL.apiKey) && !json.includes(headers['X-Sign']), '结果里不许有密钥或签名');
  assert.ok(!('headers' in r), '结果结构里没有请求头这一格');
  // 对方拒了:HTTP 状态与对方码原样透出
  fetchImpl = async () => new Response(JSON.stringify({ Code: 907, Message: '' }), { status: 200 });
  const bad = await probeProvider('elitehubz', EH_FULL);
  assert.equal(bad.ok, false);
  assert.equal(bad.providerCode, 'Code=907');
  assert.match(bad.message, /907/);
  assert.match(formatProbeDetail(bad), /不通 · HTTP 200 · 对方码 Code=907 · \d+ms/);
});

test('探针 · cryptogame 状态页 / 未登记档位 / 网络异常', async () => {
  reset();
  fetchImpl = async () => new Response(JSON.stringify({ code: 0, data: { status: 'UP' } }), { status: 200 });
  const cg = await probeProvider('cryptogame', { apiBase: 'https://cg.example/', operatorId: 'o', secretKey: 's' });
  assert.equal(fetches[0].url, 'https://cg.example/provider/status');
  assert.equal(cg.ok, true);
  assert.equal(cg.providerCode, 'code=0 status=UP');
  fetchImpl = async () => new Response(JSON.stringify({ code: 0, data: { status: 'DOWN' } }), { status: 200 });
  assert.equal((await probeProvider('cryptogame', { apiBase: 'https://cg.example' })).ok, false, '只看 HTTP 200 不够');

  // 未登记档位的供应商:直接抛,不许默默跑一个什么都不验的探针
  await assert.rejects(() => probeProvider('e2e-unregistered', { apiUrl: 'https://x.example' }),
    /没有登记测试连接的档位/, '未登记档位必须 fail-closed —— 「测通了」但什么都没验比没有按钮更糟');

  fetchImpl = async () => { throw new Error('ECONNREFUSED 1.2.3.4:443'); };
  const dead = await probeProvider('elitehubz', EH_FULL);
  assert.equal(dead.ok, false);
  assert.equal(dead.httpStatus, null);
  assert.match(dead.message, /ECONNREFUSED/, '底层错误原样给运营');
});

test('测试连接:缺必填不出站(报缺哪项);出站后结果落 lastCheck 三列', async () => {
  reset();
  await seedElitehubz({ apiUrl: EH_FULL.apiUrl, siteCode: 'S' });
  const r1 = await testProviderConnection('elitehubz', 'op');
  assert.equal(r1.ok, false);
  assert.equal(fetches.length, 0, '缺必填项不该出站');
  assert.match(r1.message, /缺必填项.*签名密钥/);
  let cards = await listProviderConsole({});
  let eh = cards.find((c) => c.provider === 'elitehubz')!;
  assert.equal(eh.lastCheckOk, false);
  assert.match(eh.lastCheckDetail ?? '', /缺必填项/);

  await seedElitehubz(EH_FULL);
  fetchImpl = async () => new Response(JSON.stringify({ Code: 0, Value: { Total: 1 } }), { status: 200 });
  now += 1000;
  const r2 = await testProviderConnection('elitehubz', 'op');
  assert.equal(r2.ok, true);
  cards = await listProviderConsole({});
  eh = cards.find((c) => c.provider === 'elitehubz')!;
  assert.equal(eh.lastCheckOk, true);
  assert.equal(eh.lastCheckAt, new Date(now).toISOString());
  assert.match(eh.lastCheckDetail ?? '', /^通 · HTTP 200 · 对方码 Code=0 · \d+ms · /);
  assert.ok(!(eh.lastCheckDetail ?? '').includes(EH_FULL.apiKey));
});

test('限流口径:每家每分钟 6 次,提示里写明次数;测试接口真的用这组常量走 persistentRateLimit 并回 429', () => {
  assert.deepEqual(PROVIDER_TEST_LIMIT, { limit: 6, windowMs: 60_000 });
  assert.match(providerTestLimitedMessage(4000), /最多 6 次/);
  assert.match(providerTestLimitedMessage(4000), /4 秒后再试/);
  const src = code(read('src/app/api/platform/providers/test/route.ts'));
  assert.match(src, /persistentRateLimit\(`provider-test:\$\{provider\}`, PROVIDER_TEST_LIMIT\.limit, PROVIDER_TEST_LIMIT\.windowMs\)/,
    '测试接口必须用 persistentRateLimit(数据库计数)+ 这组常量');
  assert.match(src, /providerTestLimitedMessage\(rl\.retryAfterMs\), 429\)/, '超了要回 429 + 人话');
  assert.doesNotMatch(src, /[^t]rateLimit\(/, '不许用进程内 rateLimit');
});

// ── 游戏库:供应商未启用 ─────────────────────────────────────────────────────

test('publishGate:只有 enabled 放行;自研 / 未登记来源不受管', () => {
  const states: Record<string, IntegrationState> = { elitehubz: 'enabled', cryptogame: 'disabled', fourth: 'unconfigured' };
  assert.deepEqual(publishGate('elitehubz', states), { blocked: false, state: 'enabled' });
  assert.deepEqual(publishGate('cryptogame', states), { blocked: true, state: 'disabled' });
  assert.deepEqual(publishGate('fourth', states), { blocked: true, state: 'unconfigured' });
  assert.deepEqual(publishGate('fourth', { fourth: 'forced-off' }), { blocked: true, state: 'forced-off' });
  assert.deepEqual(publishGate('inhouse', states), { blocked: false, state: null });
  assert.deepEqual(publishGate(undefined, states), { blocked: false, state: null });
  assert.match(publishBlockedMessage('EliteHubz'), /EliteHubz/);
  assert.match(publishBlockedMessage('X'), new RegExp(PROVIDER_NOT_ENABLED_TAG));
});

test('游戏码 → 供应商按 PROVIDER_CAPS 前缀;providerStatesMap 每家一档', async () => {
  reset();
  assert.equal(providerOfGameCode('eh:aviator'), 'elitehubz');
  assert.equal(providerOfGameCode('cg:sanguo'), 'cryptogame');
  assert.equal(providerOfGameCode('dice'), null);
  const m = await providerStatesMap();
  assert.deepEqual(Object.keys(m).sort(), Object.keys(PROVIDER_FIELDS).sort());
  for (const s of Object.values(m)) assert.equal(s, 'unconfigured', '空库 = 未配置(fail-closed)');
});

test('接线:单个上架 PUT 与批量 bulk 都过 publishGate(各一条);只挡上架不挡下架', () => {
  const put = code(read('src/app/api/admin/games/route.ts'));
  const putRegion = regionFrom(put, 'export async function PUT', null, 'games PUT');
  assert.match(putRegion, /if \(published\) \{[\s\S]*publishGate\([\s\S]*publishBlockedMessage\([\s\S]*403\)/,
    '单个上架:published=true 时要过 publishGate 并 403');
  const bulk = code(read('src/app/api/admin/games/bulk/route.ts'));
  assert.match(bulk, /const providerStates = publish \? await providerStatesMap\(\) : \{\}/, '批量:只在上架方向取四态');
  assert.match(bulk, /skippedProviderOff/, '批量:跳过的要计数回显');
  assert.match(bulk, /alreadyInState: hits\.length - targets\.length - skippedBlocked - skippedProviderOff/, '「本就如此」要扣掉跳过的');
});

test('接线:两侧游戏库页面把四态传给 GamesClient(各一条),GamesClient 两处列都标、开关只锁上架', () => {
  for (const f of ['src/app/platform/games/page.tsx', 'src/app/admin/games/page.tsx']) {
    const src = code(read(f));
    assert.match(src, /providerStatesMap\(\)/, `${f} 没算四态`);
    assert.match(src, /providerStates=\{providerStates\}/, `${f} 没把四态传给 GamesClient`);
  }
  const gc = code(read('src/app/admin/games/GamesClient.tsx'));
  const platformCol = regionFrom(gc, "title: '状态',\n        key: 'state',", "title: '代码'", '平台状态列');
  assert.match(platformCol, /<ProviderOffTag source=\{r\.source\} states=\{providerStates\} \/>/, '平台侧状态列没标');
  const tenantCol = regionFrom(gc, "title: '游戏状态',", "title: '上架(对用户展示)'", '租户游戏状态列');
  assert.match(tenantCol, /<ProviderOffTag source=\{r\.source\} states=\{providerStates\} \/>/, '租户侧状态列没标');
  const sw = regionFrom(gc, "title: '上架(对用户展示)'", '];', '上架开关');
  assert.match(sw, /const providerOff = publishGate\(r\.source, providerStates\)\.blocked && !r\.published/, '开关只在「未上架」时被供应商闸锁住');
  // 2026-09-05(T15)起同一个表达式里还有一道厂牌币种闸(`currencyOff`)。
  // 这条守卫钉的是**供应商四态那一道**,所以只断言 `providerOff` 在禁用条件里 ——
  // 逐字钉整个表达式的话,以后每加一道闸这条都会红在一处完全正确的改动上,
  // 而「红在正确的代码上比不扫更糟,它会被人关掉」(纪律:遍历要有边界)。
  // `currencyOff` 那一份由 `test/providerVendorCurrency.test.ts` 的「接线 ④」逐字钉住。
  assert.match(sw, /disabled=\{!r\.allowed \|\|[^}]*\bproviderOff\b[^}]*saving === r\.code\}/,
    '上架开关的禁用条件里必须有 providerOff');
  assert.match(gc, /PROVIDER_NOT_ENABLED_TAG/, '标记文案要从 spec 取');
});
