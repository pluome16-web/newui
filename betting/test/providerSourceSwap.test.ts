import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Prisma, type ProviderIntegration as IntegrationRow } from '@prisma/client';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';
import { encryptWith, deriveKey } from '../src/lib/secretBoxSpec';
import { registerCatalogFace } from '../src/lib/catalogCache';
import { PROVIDER_FIELDS, legacyEnvKeys } from '../src/lib/providerIntegrationSpec';
import {
  type IntegrationDb, _setProviderIntegrationDepsForTest, _clearProviderIntegrationCacheForTest,
  ensureProviderIntegration,
} from '../src/lib/providerIntegration';
import type { writeAudit } from '../src/lib/audit';
import { cgOperatorId, cgSecretKey, cgApiBase, cgConfigured, cgSign, cgOutboundHeaders } from '../src/integrations/cryptogame/signing';
import { cgCurrency } from '../src/integrations/cryptogame/wallet';
import { ehApiUrl, ehSiteCode, ehApiKey, ehCurrency, ehGameHost, ehConfigured } from '../src/integrations/elitehubz/client';

// 供应商接入面 · task-03(2026-09-04):各家适配器取值换源 + 杀凭据兜底。
//
// 两半:**行为**(喂内存假库,看各家取值函数拿到的是不是后台配置、拿不到是不是 fail-closed)
// 与**结构**(源码里不许再出现的东西:凭据类 env 键 · `||` 兜底 · 源码字面密钥 · NODE_ENV 分档;
// 以及 D-07 的「每个异步入口先 await ensure」逐入口各一条)。

// ── 内存假库(只读路径够用:findUnique / create;写入口不在本单)────────────
class FakeDb implements IntegrationDb {
  rows = new Map<string, IntegrationRow>();
  providerIntegration = {
    findUnique: async ({ where }: { where: { provider: string } }) => this.rows.get(where.provider) ?? null,
    create: async ({ data }: { data: Prisma.ProviderIntegrationCreateInput }) => {
      const r: IntegrationRow = {
        provider: data.provider, enabled: data.enabled ?? false, config: (data.config ?? {}) as Prisma.JsonValue,
        disabledReason: null, configSource: data.configSource ?? 'admin',
        lastCheckAt: null, lastCheckOk: null, lastCheckDetail: null, updatedAt: new Date(0), updatedBy: null,
      };
      this.rows.set(r.provider, r);
      return r;
    },
  };
  async $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return fn({} as Prisma.TransactionClient);
  }
}

registerCatalogFace({
  get: async () => { throw new Error('unused'); },
  bump: async () => {},
  bumpInTx: async () => {},
  invalidateLocal: () => {},
  _clearForTest: () => {},
});

const ENC_KEY = 'task03-unit-enc-key';
const LEGACY_ENVS = legacyEnvKeys();
const savedEnv: Record<string, string | undefined> = {};
for (const k of [...LEGACY_ENVS, 'CUSTODY_ENC_KEY', 'NODE_ENV']) savedEnv[k] = process.env[k];
test.after(() => { for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

let db = new FakeDb();
test.beforeEach(() => {
  for (const k of LEGACY_ENVS) delete process.env[k]; // 自愈导入不许从本机 env 捡到值
  process.env.CUSTODY_ENC_KEY = ENC_KEY;
  db = new FakeDb();
  _clearProviderIntegrationCacheForTest();
  _setProviderIntegrationDepsForTest({ db, audit: (async () => {}) as unknown as typeof writeAudit, now: () => Date.now() });
});

function seed(provider: string, plain: Record<string, string>, enabled = true): void {
  const key = deriveKey(ENC_KEY);
  const config: Record<string, unknown> = {};
  for (const f of PROVIDER_FIELDS[provider]) {
    const v = plain[f.key];
    if (!v) continue;
    config[f.key] = f.secret ? encryptWith(key, v) : v;
  }
  db.rows.set(provider, {
    provider, enabled, config: config as Prisma.JsonValue, disabledReason: null, configSource: 'admin',
    lastCheckAt: null, lastCheckOk: null, lastCheckDetail: null, updatedAt: new Date(0), updatedBy: 'ops@test',
  });
}

// ── 行为:取值来自后台配置 ───────────────────────────────────────────────────
test('cryptogame:三个取值函数拿到的是后台配置(密钥解密后的明文;接口地址去尾斜杠);cgConfigured 为真', async () => {
  seed('cryptogame', { apiBase: 'https://cg.example/', operatorId: 'op_admin', secretKey: 'cg-secret-from-admin', currency: 'USDT' });
  await ensureProviderIntegration('cryptogame');
  assert.equal(cgOperatorId(), 'op_admin');
  assert.equal(cgSecretKey(), 'cg-secret-from-admin');
  assert.equal(cgApiBase(), 'https://cg.example');
  assert.equal(cgConfigured(), true);
  assert.equal(cgCurrency(), 'USDT');
  // 出站加签用的就是这把密钥(签名算法一个字没改:HMAC-SHA256 over METHOD\npath\nbody\nts\nnonce)
  const h = cgOutboundHeaders('/provider/game/launch', '{}');
  assert.equal(h['X-Operator-Id'], 'op_admin');
  assert.equal(h['X-Sign'], cgSign('POST', '/provider/game/launch', '{}', h['X-Timestamp'], h['X-Nonce'], 'cg-secret-from-admin'));
});

test('cryptogame:结算币种是选填项,没配时取声明默认值 USD;配了就用配的', async () => {
  seed('cryptogame', { apiBase: 'https://cg.example', operatorId: 'op', secretKey: 's' });
  await ensureProviderIntegration('cryptogame');
  assert.equal(cgCurrency(), 'USD');
  assert.equal(cgConfigured(), true, '币种选填,不影响「配没配」');
});

test('elitehubz:五个取值函数拿到的是后台配置;ehConfigured 由四个必填项决定', async () => {
  seed('elitehubz', { apiUrl: 'https://eh.example/', siteCode: 'S9', apiKey: 'eh-key-from-admin', currency: 'MYR', gameHost: 'https://play.eh.example/' });
  await ensureProviderIntegration('elitehubz');
  assert.equal(ehApiUrl(), 'https://eh.example');
  assert.equal(ehSiteCode(), 'S9');
  assert.equal(ehApiKey(), 'eh-key-from-admin');
  assert.equal(ehCurrency(), 'MYR');
  assert.equal(ehGameHost(), 'https://play.eh.example');
  assert.equal(ehConfigured(), true);

  _clearProviderIntegrationCacheForTest();
  seed('elitehubz', { apiUrl: 'https://eh.example', siteCode: 'S9', apiKey: 'k' }); // 缺币种
  await ensureProviderIntegration('elitehubz');
  assert.equal(ehConfigured(), false, '缺必填项 = 未接通');
  assert.equal(ehGameHost(), '', '选填项没配就是空串(留空 = 不拼前缀)');
});

// ── 行为:fail-closed ────────────────────────────────────────────────────────
test('未配置 = fail-closed:各家同步取值一律空串、「配没配」一律 false;env 里就算有值也不再被读', async () => {
  process.env.CRYPTOGAME_SECRET_KEY = 'env-should-be-ignored';
  process.env.ELITEHUBZ_API_KEY = 'env-should-be-ignored';
  // 库里已有空配置行 → 自愈导入不会发生(它只在行不存在那一瞬间发生一次)
  for (const p of ['cryptogame', 'elitehubz']) seed(p, {}, false);
  await Promise.all(['cryptogame', 'elitehubz'].map((p) => ensureProviderIntegration(p)));
  assert.equal(cgSecretKey(), '');
  assert.equal(cgOperatorId(), '');
  assert.equal(cgApiBase(), '');
  assert.equal(cgConfigured(), false);
  assert.equal(ehApiKey(), '');
  assert.equal(ehApiUrl(), '');
  assert.equal(ehConfigured(), false);
});

test('D-07 的形态本身:没有快照(进程刚起)时同步取值是空的;await ensure 之后才有 —— 这就是每个异步入口要先 ensure 的原因', async () => {
  seed('cryptogame', { apiBase: 'https://cg.example', operatorId: 'op', secretKey: 's' });
  assert.equal(cgConfigured(), false, '还没 ensure:fail-closed');
  await ensureProviderIntegration('cryptogame');
  assert.equal(cgConfigured(), true);
});

// ── 结构:源码里不许再出现的东西 ─────────────────────────────────────────────
function codeOf(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).map((l) => l.replace(/\s\/\/.*$/, '')).join('\n');
}

const ADAPTERS = [
  'src/integrations/cryptogame/signing.ts', 'src/integrations/elitehubz/client.ts',
];

test('结构:src/integrations/ 里凭据类 env 键零命中(按 PROVIDER_FIELDS 的 legacyEnv 逐键扫,连字符串里都不许有)', () => {
  const files = repoFiles(/^src\/integrations\/.*\.ts$/);
  assert.ok(files.length >= 10, `扫描面塌了:只有 ${files.length} 个文件`);
  for (const a of ADAPTERS) assert.ok(files.includes(a), `${a} 不在扫描面里`);
  // 下限跟着在册家数走:直连 PP 电子退役带走 4 个 legacy env(13 → 9)。
  assert.ok(LEGACY_ENVS.length >= 8, '字段清单塌了');
  const hits: string[] = [];
  for (const f of files) {
    const code = codeOf(f);
    for (const k of LEGACY_ENVS) if (new RegExp(`\\b${k}\\b`).test(code)) hits.push(`${f}:${k}`);
  }
  assert.deepEqual(hits, [], `这些地方还在按 env 键取凭据(或在文案里教人去配 env):\n${hits.join('\n')}`);
});

test('结构:源码字面密钥不许回来 —— src/ 里不许再有 DEV_FALLBACK_SECRET 这类提交进仓库的开发默认值', () => {
  // 原来这条还钉着直连 PP 的 `signing.ts`(它曾有一个提交进源码的公开开发密钥,
  // 谁都能拿它伪造「玩家赢了」的回调)。那家 2026-09-04 整家退役、文件一并删除,
  // 但**这条扫描面不许跟着缩** —— 它守的是「源码里不许有字面密钥」这条通则,不是某一家。
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length >= 200, `扫描面塌了:只有 ${files.length} 个文件`);
  const hits = files.filter((f) => /DEV_FALLBACK_SECRET|mock-pp-secret-key/.test(codeOf(f)));
  assert.deepEqual(hits, [], `源码字面密钥又回来了:${hits.join(', ')}`);
});

// ── 结构:D-07 逐入口 —— 每个异步入口在第一次同步取值之前先 await ensure ────────
interface Entry { label: string; file: string; start: string; end: string | null; provider: string; firstUse: RegExp }
const ENTRIES: Entry[] = [
  { label: 'cryptogame 钱包回调路由', file: 'src/app/api/integrations/cryptogame/wallet/[action]/route.ts', start: 'export async function POST(', end: null, provider: 'CRYPTOGAME_PROVIDER', firstUse: /cgConfigured\(\)/ },
  { label: 'EliteHubz 钱包回调路由', file: 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts', start: 'export async function POST(', end: null, provider: 'ELITEHUBZ_PROVIDER', firstUse: /ehConfigured\(\)/ },
  { label: 'cryptogame 启动', file: 'src/integrations/cryptogame/client.ts', start: 'async launchUrl(args: LaunchArgs)', end: 'async function cgLaunchPost(', provider: 'CRYPTOGAME_PROVIDER', firstUse: /cgCurrency\(\)/ },
  { label: 'cryptogame 出站 cgPost(launch 与全部对账拉取都经它)', file: 'src/integrations/cryptogame/client.ts', start: 'async function cgPost<T>(', end: 'export class CryptoGameAggregator', provider: 'CRYPTOGAME_PROVIDER', firstUse: /cgConfigured\(\)/ },
  { label: 'cryptogame 入站验签 cgVerifyInbound', file: 'src/integrations/cryptogame/signing.ts', start: 'export async function cgVerifyInbound(', end: 'export const cgIpAllowed', provider: 'CRYPTOGAME_PROVIDER', firstUse: /cgOperatorId\(\)/ },
  { label: 'cryptogame 目录同步 syncUpstreamGames', file: 'src/lib/cryptogameHealth.ts', start: 'export async function syncUpstreamGames(', end: 'const theirs', provider: 'CRYPTOGAME_PROVIDER', firstUse: /cgConfigured\(\)/ },
  { label: 'cryptogame 拨测 probeProviderStatus', file: 'src/lib/cryptogameHealth.ts', start: 'export async function probeProviderStatus(', end: 'let ok = false', provider: 'CRYPTOGAME_PROVIDER', firstUse: /cgConfigured\(\)/ },
  { label: 'cryptogame 孤儿扣款自愈 sweepOrphanBets', file: 'src/lib/cryptogameRecon.ts', start: 'export async function sweepOrphanBets(', end: 'result.epochAlert = ', provider: 'CRYPTOGAME_PROVIDER', firstUse: /cgConfigured\(\)/ },
  { label: 'EliteHubz 启动', file: 'src/integrations/elitehubz/client.ts', start: 'async launchUrl(args: LaunchArgs)', end: null, provider: 'ELITEHUBZ_PROVIDER', firstUse: /ehCurrency\(\)/ },
  { label: 'EliteHubz 出站 ehCall(目录与启动都经它)', file: 'src/integrations/elitehubz/client.ts', start: 'async function ehCall<T>(', end: 'export interface EhRawGame', provider: 'ELITEHUBZ_PROVIDER', firstUse: /ehConfigured\(\)/ },
  { label: 'EliteHubz 目录同步 syncEliteHubzCatalog', file: 'src/integrations/elitehubz/catalog.ts', start: 'export async function syncEliteHubzCatalog(', end: 'const seen', provider: 'ELITEHUBZ_PROVIDER', firstUse: /ehConfigured\(\)/ },
];

for (const e of ENTRIES) {
  test(`D-07 · ${e.label}:先 await ensureProviderIntegration(${e.provider}),再第一次同步取值`, () => {
    const body = regionFrom(codeOf(e.file), e.start, e.end, `D-07 ${e.label}`);
    const ensure = body.indexOf(`await ensureProviderIntegration(${e.provider})`);
    const use = body.search(e.firstUse);
    assert.ok(use >= 0, `这个入口里找不到同步取值 ${e.firstUse} —— 守卫失去目标,不是代码没问题`);
    assert.ok(ensure >= 0, `${e.file} 的这个入口没有 await ensureProviderIntegration(${e.provider}) —— 进程重启后第一笔会被 fail-closed 拒一次`);
    assert.ok(ensure < use, `ensure 必须在第一次同步取值之前(ensure@${ensure} > use@${use})`);
  });
}

test('D-07 · 入口清单没有塌:11 个入口,在册两家各至少 3 个', () => {
  // 原来是 16 个 / 三家:直连 PP 退役带走 5 条(钱包回调路由 · 模拟器 game/start · round · state · 启动)。
  // **这个数跟着在册家数走**,改它之前先确认是「产品决定少了一家」而不是「清单被谁删漏了」。
  assert.equal(ENTRIES.length, 11);
  for (const p of ['CRYPTOGAME_PROVIDER', 'ELITEHUBZ_PROVIDER']) {
    assert.ok(ENTRIES.filter((e) => e.provider === p).length >= 3, `${p} 的入口少于 3 个`);
  }
});
