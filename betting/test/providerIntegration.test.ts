import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Prisma, type ProviderIntegration as IntegrationRow } from '@prisma/client';
import { FakeDb } from './fakeProviderIntegrationDb';
import {
  _setProviderIntegrationDepsForTest, _clearProviderIntegrationCacheForTest, PROVIDER_INTEGRATION_TTL_MS,
  getProviderIntegration, ensureProviderIntegration, providerConfigValue, providerConfigured,
  providerState, providerEnabled, enabledProviders, updateProviderIntegration,
  providerIntegrationView, listProviderIntegrationViews,
} from '../src/lib/providerIntegration';
import { PROVIDER_FIELDS, legacyEnvKeys } from '../src/lib/providerIntegrationSpec';
import { encryptWith, deriveKey, isEncrypted } from '../src/lib/secretBoxSpec';
import { registerCatalogFace } from '../src/lib/catalogCache';
import type { writeAudit } from '../src/lib/audit';

// 供应商接入面 · 唯一读写模块(task-02,2026-09-04)。PRD `2026-09-03-provider-integration-console.md` §3.2。
// 全部**喂内存假库跑行为**,不 grep 源码判口径(②ˣ);源码只用于「谁在碰这张表」「有没有兜底」这类结构事实。

const FILE = 'src/lib/providerIntegration.ts';
const KEY_A = 'unit-test-enc-key-A';
const KEY_B = 'unit-test-enc-key-B';
const LEGACY_ENVS = legacyEnvKeys();

// 内存假库搬去了 `test/fakeProviderIntegrationDb.ts`(task-06 的 `providerConsole.test.ts` 也要用它)。

type AuditArgs = Parameters<typeof writeAudit>[0];
const audits: AuditArgs[] = [];
const bumps: unknown[] = [];
let localInvalidations = 0;
let now = 1_700_000_000_000;
let db = new FakeDb();

// 假的目录缓存面:只为断言「bump 发生在同一个事务里」。
registerCatalogFace({
  get: async () => { throw new Error('unused'); },
  bump: async () => {},
  bumpInTx: async (tx) => { bumps.push(tx); },
  invalidateLocal: () => { localInvalidations++; },
  _clearForTest: () => {},
});

const savedEnv: Record<string, string | undefined> = {};
function snapshotEnv() {
  for (const k of [...LEGACY_ENVS, 'PROVIDER_FORCE_OFF', 'CUSTODY_ENC_KEY', 'CUSTODY_ENC_KEY_OLD']) savedEnv[k] = process.env[k];
}
function clearEnv() {
  for (const k of [...LEGACY_ENVS, 'PROVIDER_FORCE_OFF', 'CUSTODY_ENC_KEY_OLD']) delete process.env[k];
  process.env.CUSTODY_ENC_KEY = KEY_A;
}
snapshotEnv();
test.after(() => { for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

test.beforeEach(() => {
  clearEnv();
  db = new FakeDb();
  audits.length = 0;
  bumps.length = 0;
  localInvalidations = 0;
  _clearProviderIntegrationCacheForTest();
  _setProviderIntegrationDepsForTest({
    db,
    audit: (async (a: AuditArgs) => { audits.push(a); }) as typeof writeAudit,
    now: () => now,
  });
});

/** 直接往假库塞一行(模拟已迁移 / 已配置的存量)。 */
function seed(provider: string, plain: Record<string, string>, opts: { enabled?: boolean; encKey?: string; disabledReason?: string | null } = {}): IntegrationRow {
  const key = deriveKey(opts.encKey ?? KEY_A);
  const config: Record<string, unknown> = {};
  for (const f of PROVIDER_FIELDS[provider]) {
    const v = plain[f.key];
    if (!v) continue;
    config[f.key] = f.secret ? encryptWith(key, v) : v;
  }
  const row: IntegrationRow = {
    provider, enabled: opts.enabled ?? true, config: config as Prisma.JsonValue,
    disabledReason: opts.disabledReason ?? null, configSource: 'admin',
    lastCheckAt: null, lastCheckOk: null, lastCheckDetail: null,
    updatedAt: new Date('2026-09-04T00:00:00Z'), updatedBy: 'seed@test',
  };
  db.rows.set(provider, row);
  return row;
}

const CG_FULL = { apiBase: 'https://cg.example', operatorId: 'op_1', secretKey: 'cg-plain-secret-XYZ', currency: 'USD' };
const EH_FULL = { apiUrl: 'https://eh.example', siteCode: 'S1', apiKey: 'eh-plain-key-QWE', currency: 'MYR' };

// ── 口径 1:fail-closed 三种失败态 ─────────────────────────────────────────────
test('fail-closed ①库不可达:配没配=false、取值空串、四态=未配置、不能开新局', async () => {
  seed('cryptogame', CG_FULL);
  db.unreachable = true;
  const r = await getProviderIntegration('cryptogame');
  assert.equal(r.configured, false);
  assert.deepEqual(r.values, {});
  assert.equal(r.state, 'unconfigured');
  assert.match(r.readError ?? '', /读取失败/);
  assert.equal(providerConfigured('cryptogame'), false);
  assert.equal(providerConfigValue('cryptogame', 'secretKey'), '');
  assert.equal(await providerEnabled('cryptogame'), false);
});

test('fail-closed ②解密失败(加密密钥换过):整份 fail-closed,读失败原因是人话且点名 CUSTODY_ENC_KEY', async () => {
  seed('cryptogame', CG_FULL, { encKey: KEY_B });    // 密文是 B 加的,进程里配的是 A
  const r = await getProviderIntegration('cryptogame');
  assert.equal(r.configured, false);
  assert.equal(r.state, 'unconfigured', '开关在库里是开着的,但读不出密钥就不算已启用');
  assert.deepEqual(r.values, {}, '非密钥项也不给 —— 半份配置比没配置更糟');
  assert.match(r.readError ?? '', /CUSTODY_ENC_KEY/);
  assert.match(r.readError ?? '', /签名密钥解不开/);
  assert.equal(providerConfigValue('cryptogame', 'apiBase'), '');
});

test('fail-closed ③未配置(缺必填):开关开着也算未配置;每个必填项单独缺一次各红一次', async () => {
  for (const f of PROVIDER_FIELDS.elitehubz.filter((x) => x.required)) {
    _clearProviderIntegrationCacheForTest();
    db = new FakeDb();
    _setProviderIntegrationDepsForTest({ db, audit: (async () => {}) as typeof writeAudit, now: () => now });
    const partial = { ...EH_FULL } as Record<string, string>;
    delete partial[f.key];
    seed('elitehubz', partial, { enabled: true });
    const r = await getProviderIntegration('elitehubz');
    assert.equal(r.configured, false, `缺 ${f.key} 仍被判成已配置`);
    assert.equal(r.state, 'unconfigured', `缺 ${f.key} 仍被判成 enabled`);
    assert.deepEqual(r.missing, [f.key]);
    assert.equal(r.readError, null, '这不是读失败,是真的没配 —— 两种失败态要能区分');
  }
});

test('配齐 + 开着 = enabled;总闸 env 命中时后台开着也是 forced-off(判定来自纯层,不在本文件另写)', async () => {
  seed('cryptogame', CG_FULL);
  assert.equal(await providerState('cryptogame'), 'enabled');
  assert.equal(await providerEnabled('cryptogame'), true);
  assert.equal(providerConfigValue('cryptogame', 'secretKey'), CG_FULL.secretKey, '同步取值拿到的是解密后的明文');
  process.env.PROVIDER_FORCE_OFF = 'elitehubz, CRYPTOGAME';
  assert.equal(await providerState('cryptogame'), 'forced-off');
  assert.equal(await providerEnabled('cryptogame'), false);
  assert.equal(providerConfigured('cryptogame'), true, '总闸只关「开新局」,派彩回调要的「配没配」不受影响');
});

test('enabledProviders 只列出此刻能开新局的:配齐开着的在、关着的不在、没行的(自愈后空配置)不在', async () => {
  seed('cryptogame', CG_FULL, { enabled: true });
  seed('elitehubz', EH_FULL, { enabled: false, disabledReason: 'commercial' });
  assert.deepEqual(await enabledProviders(), ['cryptogame']);
});

// ── 口径 3:首次读取时自愈导入 ────────────────────────────────────────────────
test('自愈导入:空库 + env 有值 → 首读建行、configSource=env-migrated、密钥入库是密文、审计只记键名;第二次读取不再碰 env', async () => {
  process.env.CRYPTOGAME_API_BASE = 'https://cg.example/';
  process.env.CRYPTOGAME_OPERATOR_ID = 'op_env';
  process.env.CRYPTOGAME_SECRET_KEY = 'env-secret-PLAINTEXT';
  const r = await getProviderIntegration('cryptogame');
  assert.equal(r.configured, true);
  assert.equal(r.state, 'enabled', '导入时 enabled 取「必填项齐全」,与迁移前行为一致');
  assert.equal(r.values.secretKey, 'env-secret-PLAINTEXT');
  assert.equal(r.values.apiBase, 'https://cg.example/', '导入原样存,尾斜杠归适配器自己处理(签名一个字不改)');

  const row = db.rows.get('cryptogame')!;
  assert.equal(row.configSource, 'env-migrated');
  assert.equal(row.enabled, true);
  const cfg = row.config as Record<string, unknown>;
  assert.ok(isEncrypted(cfg.secretKey), '密钥入库必须是 secretBox 密文');
  assert.notEqual(cfg.secretKey, 'env-secret-PLAINTEXT');
  assert.equal(cfg.apiBase, 'https://cg.example/', '非密钥项明文');
  assert.equal(cfg.currency, undefined, 'env 没设的项不写空串占位');

  const a = audits.find((x) => x.action === 'provider_integration.env_migrated');
  assert.ok(a, '自愈导入要写一条审计');
  assert.equal(a.tenantId, null, '平台级动作');
  const json = JSON.stringify(a);
  assert.doesNotMatch(json, /env-secret-PLAINTEXT/, '审计里不许有密钥明文');
  assert.doesNotMatch(json, /v2:/, '审计里也不许有密文');
  assert.deepEqual((a.metadata as { importedKeys: string[] }).importedKeys, ['apiBase', 'operatorId', 'secretKey']);

  // 第二次(a):env 换成**别的值**、缓存清空 → 值仍是库里那份(证伪过:只清空 env 抓不到「双源合并」的形态)
  process.env.CRYPTOGAME_SECRET_KEY = 'OTHER-env-secret';
  process.env.CRYPTOGAME_API_BASE = 'https://other.example';
  process.env.CRYPTOGAME_CURRENCY = 'EUR';
  _clearProviderIntegrationCacheForTest();
  const r2 = await getProviderIntegration('cryptogame');
  assert.equal(r2.values.secretKey, 'env-secret-PLAINTEXT', '行已存在,env 里的新密钥不许被读进来(双源)');
  assert.equal(r2.values.apiBase, 'https://cg.example/', '非密钥项同理');
  assert.equal(r2.values.currency, undefined, '导入后 env 新出现的键也不许补进来');
  // 第二次(b):env 全清空 → 值仍从库来,且没有再 create
  for (const k of LEGACY_ENVS) delete process.env[k];
  _clearProviderIntegrationCacheForTest();
  const r3 = await getProviderIntegration('cryptogame');
  assert.equal(r3.values.secretKey, 'env-secret-PLAINTEXT', 'env 清空后仍拿得到值 = 读的是库不是 env');
  assert.equal(db.calls.create, 1, '不许第二次导入');
});

test('自愈导入:空库 + env 也空 → 建一行空配置(admin、关着),之后 env 再出现也不导入(只在行不存在那一瞬间)', async () => {
  const r = await getProviderIntegration('elitehubz');
  assert.equal(r.configured, false);
  assert.equal(r.state, 'unconfigured');
  const row = db.rows.get('elitehubz')!;
  assert.equal(row.configSource, 'admin');
  assert.equal(row.enabled, false);
  process.env.ELITEHUBZ_API_KEY = 'late-env-key';
  _clearProviderIntegrationCacheForTest();
  const r2 = await getProviderIntegration('elitehubz');
  assert.equal(r2.values.apiKey, undefined, '行已存在,env 永久失效');
  assert.equal(db.calls.create, 1);
});

test('自愈导入:两个实例同时首读撞主键 → 用对方建好的那一行,不报错、不重复审计', async () => {
  const theirs = seed('cryptogame', CG_FULL);
  db.rows.delete('cryptogame');          // 我 findUnique 时还没有
  db.raceOnCreate = theirs;              // 我 create 时对方已建
  const r = await getProviderIntegration('cryptogame');
  assert.equal(r.values.secretKey, CG_FULL.secretKey);
  assert.equal(audits.length, 0);
});

test('自愈导入时 CUSTODY_ENC_KEY 没配:读侧 fail-closed 且原因是人话(不是底层异常),行不建、下次还会重试', async () => {
  delete process.env.CUSTODY_ENC_KEY;
  process.env.CRYPTOGAME_SECRET_KEY = 'x';
  process.env.CRYPTOGAME_OPERATOR_ID = 'op';
  process.env.CRYPTOGAME_API_BASE = 'https://cg';
  const r = await getProviderIntegration('cryptogame');
  assert.equal(r.configured, false);
  assert.match(r.readError ?? '', /CUSTODY_ENC_KEY 未配置/);
  assert.doesNotMatch(r.readError ?? '', /Invalid key length|undefined/);
  assert.equal(db.rows.has('cryptogame'), false);
});

// ── 缓存:5 秒 TTL · 写时失效 · 同步取值的三种状态 ────────────────────────────
test('缓存:5 秒内不再查库;过 5 秒查一次;并发首读只查一次(在途去重)', async () => {
  seed('cryptogame', CG_FULL);
  await Promise.all([getProviderIntegration('cryptogame'), getProviderIntegration('cryptogame'), ensureProviderIntegration('cryptogame')]);
  assert.equal(db.calls.findUnique, 1, '三路并发首读只许查一次');
  now += PROVIDER_INTEGRATION_TTL_MS - 1;
  await getProviderIntegration('cryptogame');
  assert.equal(db.calls.findUnique, 1);
  now += 2;
  await getProviderIntegration('cryptogame');
  assert.equal(db.calls.findUnique, 2, '过了 TTL 要重读');
});

test('同步取值:进程刚起(无快照)= fail-closed 且触发后台加载;await ensure 之后就有了', async () => {
  seed('cryptogame', CG_FULL);
  assert.equal(providerConfigured('cryptogame'), false, '没快照时不许放行');
  assert.equal(providerConfigValue('cryptogame', 'secretKey'), '');
  await ensureProviderIntegration('cryptogame');
  assert.equal(providerConfigured('cryptogame'), true);
  assert.equal(providerConfigValue('cryptogame', 'secretKey'), CG_FULL.secretKey);
  assert.equal(db.calls.findUnique, 1, 'peek 触发的后台加载与 ensure 共用同一次在途查询');
});

test('缓存:写入后**下一次**读取(同步与异步都)是新值,不用等 5 秒;其它实例最长 5 秒(TTL 常量钉住)', async () => {
  seed('cryptogame', CG_FULL);
  await ensureProviderIntegration('cryptogame');
  const reads = db.calls.findUnique;
  await updateProviderIntegration('cryptogame', (d) => { d.config.operatorId = 'op_2'; }, 'ops@test');
  assert.equal(providerConfigValue('cryptogame', 'operatorId'), 'op_2', '同步取值立刻是新值');
  assert.equal((await getProviderIntegration('cryptogame')).values.operatorId, 'op_2');
  assert.equal(db.calls.findUnique, reads + 1, '写入路径自己那一次 ensureRow 之外,读侧没有再查库 —— 快照是用写回的行直接换掉的');
  assert.equal(PROVIDER_INTEGRATION_TTL_MS, 5_000, 'PRD §3.2:5 秒是可接受窗口,再长不行(间歇性签名失败最难查)');
});

// ── 写入口 ────────────────────────────────────────────────────────────────────
test('写入口:事务内先 FOR UPDATE 再读,patch 拿到的是锁内的值;bump 目录缓存在同一事务里;提交后本地失效', async () => {
  seed('cryptogame', CG_FULL, { enabled: false, disabledReason: 'maintenance' });
  let seen: string | undefined;
  await updateProviderIntegration('cryptogame', (d) => { seen = d.config.apiBase; d.config.apiBase = 'https://cg2.example'; }, 'ops@test');
  const lock = db.log.indexOf('lock');
  const txread = db.log.indexOf('txread');
  const update = db.log.indexOf('update');
  assert.ok(lock >= 0 && txread > lock && update > txread, `顺序应为 lock → txread → update,实际 ${db.log.join(' → ')}`);
  assert.equal(seen, 'https://cg.example', 'patch 收到的是锁内读出来的值');
  assert.equal(bumps.length, 1, 'bumpCatalogCacheInTx 恰好一次');
  assert.equal(bumps[0], db.lastTx, 'bump 用的是**同一个事务**对象');
  assert.equal(localInvalidations, 1, '提交后本进程目录缓存失效一次');
});

test('写入口:密钥赋明文 → 入库密文、值不外泄;没动的密钥原样保留;赋空串 = 清除;审计不含明文与密文', async () => {
  seed('elitehubz', EH_FULL, { enabled: false, disabledReason: 'other' });
  const oldCipher = (db.rows.get('elitehubz')!.config as Record<string, string>).apiKey;
  // 只改非密钥项:密钥密文原样写回
  await updateProviderIntegration('elitehubz', (d) => { d.config.siteCode = 'S2'; }, 'ops@test');
  assert.equal((db.rows.get('elitehubz')!.config as Record<string, string>).apiKey, oldCipher, '没动的密钥不许重新加密(重新加密会让「最后更新时间」说谎)');
  // 改密钥
  await updateProviderIntegration('elitehubz', (d) => { d.config.apiKey = 'NEW-eh-key-777'; }, 'ops@test');
  const cfg = db.rows.get('elitehubz')!.config as Record<string, unknown>;
  assert.ok(isEncrypted(cfg.apiKey), '新密钥入库是密文');
  assert.notEqual(cfg.apiKey, oldCipher);
  assert.equal((await getProviderIntegration('elitehubz')).values.apiKey, 'NEW-eh-key-777');
  const a = audits.filter((x) => x.action === 'provider_integration.update').at(-1)!;
  const json = JSON.stringify(a);
  assert.doesNotMatch(json, /NEW-eh-key-777/);
  assert.doesNotMatch(json, /v2:/);
  assert.deepEqual((a.metadata as { secretsSet: string[] }).secretsSet, ['apiKey']);
  assert.equal(a.actorLabel, 'ops@test');
  assert.equal(a.tenantId, null);
  // 清除
  await updateProviderIntegration('elitehubz', (d) => { d.config.apiKey = ''; }, 'ops@test');
  assert.equal((db.rows.get('elitehubz')!.config as Record<string, unknown>).apiKey, undefined);
  assert.equal((await getProviderIntegration('elitehubz')).configured, false);
  const b = audits.at(-1)!;
  assert.deepEqual((b.metadata as { secretsCleared: string[] }).secretsCleared, ['apiKey']);
});

test('写入口:开着时不能缺必填(先关再改);关闭必填四档原因;开启时原因必须清空;未登记的键直接拒 —— 全是人话', async () => {
  seed('cryptogame', CG_FULL, { enabled: true });
  await assert.rejects(
    updateProviderIntegration('cryptogame', (d) => { d.config.secretKey = ''; }, 'ops@test'),
    /开着时不能缺必填项(.*)签名密钥/,
  );
  assert.equal((await getProviderIntegration('cryptogame')).configured, true, '拒掉的写入不许留下半个结果');
  await assert.rejects(
    updateProviderIntegration('cryptogame', (d) => { d.enabled = false; }, 'ops@test'),
    /关闭供应商必须选一个原因/,
  );
  await updateProviderIntegration('cryptogame', (d) => { d.enabled = false; d.disabledReason = 'maintenance'; }, 'ops@test');
  assert.equal(await providerState('cryptogame'), 'disabled');
  await assert.rejects(
    updateProviderIntegration('cryptogame', (d) => { d.enabled = true; }, 'ops@test'),
    /开启时不能带关闭原因/,
  );
  await updateProviderIntegration('cryptogame', (d) => { d.enabled = true; d.disabledReason = null; }, 'ops@test');
  assert.equal(await providerState('cryptogame'), 'enabled');
  await assert.rejects(
    updateProviderIntegration('cryptogame', (d) => { d.config.secretkey = 'typo'; }, 'ops@test'),
    /没有这些配置项:secretkey/,
  );
  await assert.rejects(updateProviderIntegration('fourth', () => {}, 'ops@test'), /未在 PROVIDER_FIELDS 登记/);
});

test('写入口:缺必填的行不能被打开(fail-closed 的前置配置要在「按下开关」那一刻校验,不是发放时静默跳过)', async () => {
  seed('elitehubz', { apiUrl: 'https://eh', siteCode: 'S1' }, { enabled: false, disabledReason: 'other' });
  await assert.rejects(
    updateProviderIntegration('elitehubz', (d) => { d.enabled = true; d.disabledReason = null; }, 'ops@test'),
    /签名密钥、结算币种/,
  );
  assert.equal(db.rows.get('elitehubz')!.enabled, false);
});

test('写入口:CUSTODY_ENC_KEY 未配置时抛的是人话,不是底层异常;行没被改', async () => {
  seed('cryptogame', CG_FULL, { enabled: false, disabledReason: 'other' });
  const before = db.rows.get('cryptogame')!;
  delete process.env.CUSTODY_ENC_KEY;
  await assert.rejects(
    updateProviderIntegration('cryptogame', (d) => { d.config.secretKey = 'new'; }, 'ops@test'),
    (e: Error) => /CUSTODY_ENC_KEY 未配置/.test(e.message) && !/Invalid key|undefined/.test(e.message),
  );
  assert.equal(db.rows.get('cryptogame'), before);
  assert.equal(db.calls.update, 0);
});

test('写入口:测试连接结果落 lastCheck 三列,不动配置时 configSource 不被改写', async () => {
  seed('cryptogame', CG_FULL, { enabled: false, disabledReason: 'other' });
  db.rows.get('cryptogame')!.configSource = 'env-migrated';
  const at = new Date('2026-09-04T02:00:00Z');
  await updateProviderIntegration('cryptogame', (d) => { d.lastCheck = { at, ok: false, detail: 'HTTP 502 · 1200ms' }; }, 'ops@test');
  const row = db.rows.get('cryptogame')!;
  assert.equal(row.lastCheckAt, at);
  assert.equal(row.lastCheckOk, false);
  assert.equal(row.lastCheckDetail, 'HTTP 502 · 1200ms');
  assert.equal(row.configSource, 'env-migrated', '只记了一次拨测,不算人工改配置');
  await updateProviderIntegration('cryptogame', (d) => { d.config.currency = 'USDT'; }, 'ops@test');
  assert.equal(db.rows.get('cryptogame')!.configSource, 'admin', '人工改了配置才翻成 admin');
});

// ── 视图(给后台 GET)────────────────────────────────────────────────────────
test('视图:四态 + 非密钥项明文 + 密钥项「已配置 + 掩码 + 最后更新时间」;整份 JSON 里 grep 不到明文也 grep 不到密文', async () => {
  seed('elitehubz', EH_FULL, { enabled: false, disabledReason: 'maintenance' });
  await updateProviderIntegration('elitehubz', (d) => { d.config.apiKey = 'ROTATED-key-999'; }, 'ops@test');
  const cipher = (db.rows.get('elitehubz')!.config as Record<string, string>).apiKey;
  const v = await providerIntegrationView('elitehubz');
  const json = JSON.stringify(v);
  assert.doesNotMatch(json, /ROTATED-key-999/, '明文泄露');
  assert.ok(!json.includes(cipher), '密文泄露');
  assert.doesNotMatch(json, /v2:/);
  assert.equal(v.state, 'disabled');
  assert.equal(v.enabled, false);
  assert.equal(v.disabledReason, 'maintenance');
  const apiKey = v.fields.find((f) => f.key === 'apiKey')!;
  assert.equal(apiKey.configured, true);
  assert.equal(apiKey.value, '••••••••');
  assert.equal(apiKey.updatedAt, new Date(now).toISOString(), '密钥项要有「最后更新时间」');
  const siteCode = v.fields.find((f) => f.key === 'siteCode')!;
  assert.equal(siteCode.value, 'S1', '非密钥项明文可见');
  assert.equal(siteCode.updatedAt, null);
  const gameHost = v.fields.find((f) => f.key === 'gameHost')!;
  assert.equal(gameHost.configured, false);
  assert.equal(gameHost.value, '');
  assert.equal(v.updatedBy, 'ops@test');
  assert.equal(v.readError, null);
});

test('视图:读失败 / 总闸 / 缺项三种情况界面都能说清是哪一步;列表覆盖全部已登记供应商', async () => {
  seed('cryptogame', CG_FULL, { encKey: KEY_B });
  const bad = await providerIntegrationView('cryptogame');
  assert.equal(bad.state, 'unconfigured');
  assert.match(bad.readError ?? '', /CUSTODY_ENC_KEY/);
  assert.equal(bad.enabled, true, '开关的库值照实给,界面才能解释「开着但未配置」');

  seed('elitehubz', EH_FULL);
  process.env.PROVIDER_FORCE_OFF = 'elitehubz';
  const forced = await providerIntegrationView('elitehubz');
  assert.equal(forced.state, 'forced-off');
  assert.equal(forced.enabled, true);

  const all = await listProviderIntegrationViews();
  assert.deepEqual(all.map((x) => x.provider).sort(), Object.keys(PROVIDER_FIELDS).sort());
  const cg = all.find((x) => x.provider === 'cryptogame')!;
  assert.equal(cg.state, 'unconfigured');
  assert.deepEqual(cg.missing.sort(), ['apiBase', 'operatorId', 'secretKey']);
});

test('视图绕过 TTL 直读库(运营刚保存就要看到别的实例写的值)', async () => {
  seed('cryptogame', CG_FULL);
  await ensureProviderIntegration('cryptogame');
  db.rows.get('cryptogame')!.enabled = false;
  db.rows.get('cryptogame')!.disabledReason = 'compliance';
  assert.equal((await providerIntegrationView('cryptogame')).state, 'disabled');
});

// ── 结构事实(源码只用来数「谁在碰表」「有没有兜底」)────────────────────────────
function codeOf(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).map((l) => l.replace(/\s\/\/.*$/, '')).join('\n');
}

// 「结构:`.providerIntegration.` 在 src/ 里只出现在唯一读写模块」已并进 test/singleSiteRegistry.test.ts G2-13
// (2026-09-11 T09)。

test('结构:凭据取值没有「取不到就用别的」兜底 —— `||` 只许当布尔条件(if / 三元的条件段),不许当值;`??` 右边只许是 空串 / null / false / {} / []', () => {
  const code = codeOf(FILE).replace(/`[^`]*`|'[^'\n]*'|"[^"\n]*"/g, '""');
  const valueFallbacks = code.split('\n').filter((l) => l.includes('||')).filter((l) => {
    if (/^\s*(if|while)\s*\(/.test(l)) return false;                   // 条件判断(`typeof x !== 'string' || …` 这类)
    if (/\|\|\s*""|""\s*\|\|/.test(l)) return true;                 // 字面量兜底:`x || 'default'`
    if (/\|\|[^?]*\?\s/.test(l)) return false;                        // 三元的条件段
    return true;                                                       // 其余一律视为拿 || 取值
  });
  assert.deepEqual(valueFallbacks, [], `这些 || 在拿值而不是判条件:\n${valueFallbacks.join('\n')}`);
  const bad: string[] = [];
  for (const m of code.matchAll(/\?\?\s*([^;,)\n]+)/g)) {
    const rhs = m[1].trim();
    if (!/^(""|null|false|\{\}|\[\])$/.test(rhs)) bad.push(rhs);
  }
  assert.deepEqual(bad, [], `这些 ?? 的右边不是 fail-closed 的空值:${bad.join(' | ')}`);
});

test('结构:四态判定调纯层的 integrationState,本文件没有第二份四档字面量;开新局的判定调 canOpenNewRounds', () => {
  const code = codeOf(FILE);
  assert.match(code, /integrationState\(\{/);
  assert.match(code, /canOpenNewRounds\(/);
  assert.match(code, /validateToggle\(/);
  for (const lit of ["'forced-off'", "'unconfigured'", "'disabled'", "'enabled'"]) {
    assert.ok(!code.includes(lit), `本文件里出现了四态字面量 ${lit} —— 判定只许来自 providerIntegrationSpec`);
  }
});

test('结构:自愈导入是全项目唯一还读 legacy env 的地方 —— 读法是 `process.env[f.legacyEnv]`,不许按键名硬编码', () => {
  const code = codeOf(FILE);
  assert.match(code, /process\.env\[f\.legacyEnv\]/);
  for (const k of LEGACY_ENVS) assert.ok(!code.includes(k), `本文件硬编码了 env 键 ${k}`);
  assert.match(code, /process\.env\.PROVIDER_FORCE_OFF/, '总闸要按字面读,部署清单守卫按字面对账');
});
