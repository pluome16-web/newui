import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Prisma, type ProviderIntegration as IntegrationRow } from '@prisma/client';
import { regionFrom } from './sliceAt';
import { encryptWith, deriveKey } from '../src/lib/secretBoxSpec';
import { registerCatalogFace } from '../src/lib/catalogCache';
import { PROVIDER_FIELDS, legacyEnvKeys } from '../src/lib/providerIntegrationSpec';
import {
  type IntegrationDb, _setProviderIntegrationDepsForTest, _clearProviderIntegrationCacheForTest,
} from '../src/lib/providerIntegration';
import type { writeAudit } from '../src/lib/audit';
import { DomainError } from '../src/lib/domainError';
import { launchFailureReason } from '../src/lib/launchFailureSpec';
import { cgLaunchPost, CgApiError } from '../src/integrations/cryptogame/client';
import { ehStartPost, EhApiError } from '../src/integrations/elitehubz/client';

// 2026-09-11:三方启动被对方拒绝,埋点却记成「未知」。
//
// cryptogame 的 `cgLaunchPost` 把对方错误码翻成人话时一律 `throw new Error(文案)`,
// 而 `launchFailureReason` 只把 `DomainError` 认作 `provider_rejected` —— 于是**每个被翻译过的码**
// 都落进 `unknown`(本机三次 5000 全是 unknown),没翻译的码走 `throw e` 反而记对了。
// EliteHubz 的 907 是同一个形状(数同类)。原守卫只钉了 `launch.ts` 四道前置闸的措辞,所以没东西红。
//
// 这里**不 grep 抛的是什么**:喂内存假库 + 假 fetch,让对方「真的」回每一个码,
// 走真实的 cgPost/ehCall → catch → 翻译 → 抛,再把抛出来的东西交给埋点用的同一个归类函数。
// 源码只用来**列出要喂哪些码**(翻译分支里出现的每个 `=== N`),新加一个分支会自动进入本用例。

class FakeDb implements IntegrationDb {
  rows = new Map<string, IntegrationRow>();
  providerIntegration = {
    findUnique: async ({ where }: { where: { provider: string } }) => this.rows.get(where.provider) ?? null,
    create: async (): Promise<IntegrationRow> => { throw new Error('本用例不走自愈导入'); },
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

const ENC_KEY = 'launch-rejection-unit-key';
const savedEnv: Record<string, string | undefined> = {};
for (const k of [...legacyEnvKeys(), 'CUSTODY_ENC_KEY']) savedEnv[k] = process.env[k];
const realFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = realFetch;
  _setProviderIntegrationDepsForTest(null);
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const quiet = mock.method(console, 'error', () => {}); // cgLaunchPost 每个码都会打一行诊断,这里不看它
test.after(() => quiet.mock.restore());

let db = new FakeDb();
test.beforeEach(() => {
  for (const k of legacyEnvKeys()) delete process.env[k];
  process.env.CUSTODY_ENC_KEY = ENC_KEY;
  db = new FakeDb();
  _clearProviderIntegrationCacheForTest();
  _setProviderIntegrationDepsForTest({ db, audit: (async () => {}) as unknown as typeof writeAudit, now: () => Date.now() });
});

function seed(provider: string, plain: Record<string, string>): void {
  const key = deriveKey(ENC_KEY);
  const config: Record<string, unknown> = {};
  for (const f of PROVIDER_FIELDS[provider]) {
    const v = plain[f.key];
    if (v) config[f.key] = f.secret ? encryptWith(key, v) : v;
  }
  db.rows.set(provider, {
    provider, enabled: true, config: config as Prisma.JsonValue, disabledReason: null, configSource: 'admin',
    lastCheckAt: null, lastCheckOk: null, lastCheckDetail: null, updatedAt: new Date(0), updatedBy: 'ops@test',
  });
}

/** 让对方「回」一个信封。不带 Date 头 —— EliteHubz 的时钟量测拿不到读数就不落库。 */
function answer(body: unknown): void {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (e) { return e; }
  assert.fail('本该抛错却成功返回了');
}

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
function catchOf(file: string, start: string, end: string | null, label: string): string {
  const body = regionFrom(stripComments(readFileSync(file, 'utf8')), start, end, label);
  return regionFrom(body, 'catch (e) {', null, `${label} 的 catch`);
}
/** 翻译分支里出现的每个错误码(`code === 1003 || code === 1004` 这种一行两个也都算)。 */
const codesIn = (katch: string) => [...new Set([...katch.matchAll(/===\s*(\d{3,4})\b/g)].map((m) => Number(m[1])))];

// 接线(行为断言之外的第二道,**不承重**):翻译分支里不许再出现裸 Error —— 它是本缺陷的形状本身。
// 承重的是下面逐码的行为用例;这一条只是让最常见的写回形态多一句更直白的报错。
for (const [label, file, start, end] of [
  ['cgLaunchPost', 'src/integrations/cryptogame/client.ts', 'export async function cgLaunchPost(', 'const LAUNCH_DIAG'],
  ['ehStartPost', 'src/integrations/elitehubz/client.ts', 'export async function ehStartPost(', null],
] as const) {
  test(`接线 · ${label} 的翻译分支里没有 throw new Error`, () => {
    assert.doesNotMatch(catchOf(file, start, end, label), /throw new Error\(/,
      `${label} 的 catch 里又出现了 throw new Error —— 埋点会把它记成 unknown`);
  });
}

const RAW = '对方原话-未翻译';

// ── cryptogame ──────────────────────────────────────────────────────────────

const CG_CODES = codesIn(catchOf('src/integrations/cryptogame/client.ts',
  'export async function cgLaunchPost(', 'const LAUNCH_DIAG', 'cgLaunchPost'));

test('cryptogame · 前置:翻译分支列出了 8 个码(1002/1003/1004/1007/1009/1010/1011/5000)—— 少了说明取数塌了', () => {
  assert.deepEqual([...CG_CODES].sort(), [1002, 1003, 1004, 1007, 1009, 1010, 1011, 5000]);
});

for (const code of CG_CODES) {
  test(`cryptogame · 对方回 ${code}:翻译后仍是带原码的 DomainError,埋点归「供应商拒绝」`, async () => {
    seed('cryptogame', { apiBase: 'https://cg.example', operatorId: 'op', secretKey: 's', currency: 'USD' });
    answer({ code, message: RAW });
    const e = await caught(cgLaunchPost({ token: 't', gameCode: 'g' }));
    assert.equal(launchFailureReason(e), 'provider_rejected',
      `对方码 ${code} 被埋点归成了「${launchFailureReason(e)}」—— 翻译分支抛的不是 DomainError`);
    assert.ok(e instanceof DomainError, `对方码 ${code}:抛出的不是 DomainError`);
    assert.ok(e instanceof CgApiError && e.code === code, `对方码 ${code}:翻译后丢了原码`);
    // 真的走进了翻译分支(不是原样透传的那条 throw e)—— 否则上面三条什么都证明不了。
    assert.notEqual((e as Error).message, RAW, `对方码 ${code}:没有被翻译,走的是透传`);
  });
}

test('cryptogame · 对照:未登记的码原样透传,同样归「供应商拒绝」', async () => {
  seed('cryptogame', { apiBase: 'https://cg.example', operatorId: 'op', secretKey: 's', currency: 'USD' });
  answer({ code: 1008, message: RAW });
  const e = await caught(cgLaunchPost({ token: 't', gameCode: 'g' }));
  assert.equal((e as Error).message, RAW);
  assert.equal(launchFailureReason(e), 'provider_rejected');
});

// ── EliteHubz(数同类)───────────────────────────────────────────────────────

const EH_CODES = codesIn(catchOf('src/integrations/elitehubz/client.ts',
  'export async function ehStartPost(', null, 'ehStartPost'));

test('EliteHubz · 前置:翻译分支列出了 907', () => {
  assert.deepEqual(EH_CODES, [907]);
});

for (const code of EH_CODES) {
  test(`EliteHubz · 对方回 ${code}:翻译后仍是带原码的 DomainError,埋点归「供应商拒绝」`, async () => {
    seed('elitehubz', { apiUrl: 'https://eh.example', siteCode: 'S', apiKey: 'k', currency: 'USD' });
    answer({ Code: code, Message: '', Value: null });
    const e = await caught(ehStartPost({ SiteCode: 'S' }));
    assert.equal(launchFailureReason(e), 'provider_rejected',
      `对方码 ${code} 被埋点归成了「${launchFailureReason(e)}」—— 翻译分支抛的不是 DomainError`);
    assert.ok(e instanceof EhApiError && e.code === code, `对方码 ${code}:翻译后丢了原码`);
    assert.match((e as Error).message, /签名\/站点\/时间戳/, `对方码 ${code}:没有被翻译成排障方向`);
  });
}

test('EliteHubz · 对照:905 的对方原话原样透传,同样归「供应商拒绝」', async () => {
  seed('elitehubz', { apiUrl: 'https://eh.example', siteCode: 'S', apiKey: 'k', currency: 'USD' });
  answer({ Code: 905, Message: RAW, Value: null });
  const e = await caught(ehStartPost({ SiteCode: 'S' }));
  assert.equal((e as Error).message, RAW);
  assert.equal(launchFailureReason(e), 'provider_rejected');
});
