import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildPlatformConfigAudit, platformConfigView, isSensitivePath, SENSITIVE_RULES, REDACTED_TEXT,
} from '../src/lib/platformConfigAudit';
import { diffLotteryPlays, type LotteryRelaxScope } from '../src/lib/lotteryRelaxSpec';
import { diffTenantConfig, summarizeChanges } from '../src/lib/configAudit';
import { renderAuditDetail } from '../src/lib/auditDetailSpec';
import type { PlayConfig } from '../src/lib/lotteryConfig';
import { regionFrom } from './sliceAt';
import { stripComments } from './riskFlagWriteScan';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// ═════════════════════════════════════════════════════════════════════════════
// 「配置 / 赔率类审计必须带改前改后」+ 平台改租户基础配置的脱敏(T31 含 T32′,2026-09-21 · 盘点 #9②③)
// ═════════════════════════════════════════════════════════════════════════════
//
// 「改前改后」在这个仓库里的形状是 `metadata.changes[]`,每条 `{ path, label, from, to, … }` ——
// `from` 是改前、`to` 是改后,只含本次真的变化的键。租户设置(`tenant.update`)、六合彩赔率限额
// (`lottery.saveConfig` / `lottery.setDrawOdds`)、平台改租户基础配置(`tenant.config`)三处**同一个形状**,
// 审计页的详情渲染也是同一个(`auditDetailSpec.changesLines`)。
//
// 判据是**喂真实形状进纯层跑一遍**(纪律 ②ˣ),不 grep 源码;接线另钉调用点(纪律 ②⁗)。

/** 一份审计 metadata 是否「带改前改后」:changes 非空,且**每一条**都有路径、改前、改后。 */
function carriesBeforeAfter(meta: unknown): { ok: boolean; why: string } {
  const changes = (meta as { changes?: unknown } | null)?.changes;
  if (!Array.isArray(changes) || changes.length === 0) return { ok: false, why: 'changes 不是非空数组' };
  for (const [i, c] of changes.entries()) {
    const r = c as { path?: unknown; from?: unknown; to?: unknown };
    if (typeof r.path !== 'string' || !r.path) return { ok: false, why: `第 ${i} 条没有 path` };
    if (typeof r.from !== 'string') return { ok: false, why: `第 ${i} 条(${String(r.path)})没有改前 from` };
    if (typeof r.to !== 'string') return { ok: false, why: `第 ${i} 条(${String(r.path)})没有改后 to` };
  }
  return { ok: true, why: '' };
}

// ── 平台改租户基础配置 ──────────────────────────────────────────────────────

const TENANT = { name: '旧租户名', defaultCurrency: 'USD' };

test('平台改租户基础配置:审计带改前改后,且只含本次真的变化的键', () => {
  const before = platformConfigView(TENANT, { brandName: '旧品牌', primaryColor: '#111111', loyalty: { referralEnabled: true } });
  const after = platformConfigView({ name: '新租户名', defaultCurrency: 'USD' }, { brandName: '旧品牌', primaryColor: '#222222', loyalty: { referralEnabled: true } });
  const meta = buildPlatformConfigAudit(before, after);

  assert.ok(carriesBeforeAfter(meta).ok, carriesBeforeAfter(meta).why);
  const byPath = new Map(meta.changes.map((c) => [c.path, c]));
  assert.equal(byPath.get('tenant.name')?.from, '旧租户名');
  assert.equal(byPath.get('tenant.name')?.to, '新租户名');
  assert.equal(byPath.get('tenant.name')?.label, '租户名称', '平台能改的字段要有中文名');
  assert.equal(byPath.get('primaryColor')?.from, '#111111');
  assert.equal(byPath.get('primaryColor')?.to, '#222222');
  // 没变的键(品牌名 / 币种 / 推广开关)一个都不许进去
  assert.deepEqual([...byPath.keys()].sort(), ['primaryColor', 'tenant.name']);
  assert.match(meta.summary, /租户名称 旧租户名 → 新租户名/);
  assert.equal(meta.redactedPaths, undefined, '没有脱敏项时不写这个键');
});

test('平台改租户基础配置:什么都没改 → 说清「无实际改动」,不留一条看起来像改过的记录', () => {
  const v = platformConfigView(TENANT, { brandName: 'x' });
  const meta = buildPlatformConfigAudit(v, structuredClone(v));
  assert.deepEqual(meta.changes, []);
  assert.equal(meta.summary, '无实际改动');
});

test('平台改租户基础配置:用的是租户侧同一个 diff(不另写第二份)—— 同一份输入两边算出的 changes 逐字段相等', () => {
  const before = platformConfigView(TENANT, { brandName: 'A', gameLimits: { maxBetCents: 500_000 } });
  const after = platformConfigView(TENANT, { brandName: 'B', gameLimits: { maxBetCents: 20_000 } });
  const platform = buildPlatformConfigAudit(before, after).changes;
  const tenantSide = diffTenantConfig(before, after);
  assert.deepEqual(platform.map((c) => [c.path, c.from, c.to, c.gate]), tenantSide.map((c) => [c.path, c.from, c.to, c.gate]));
  // 金额格式也是同一个(资金闸走 usdCents)
  assert.equal(platform.find((c) => c.path === 'gameLimits.maxBetCents')?.from, '$5,000.00');
});

// ── 脱敏 ────────────────────────────────────────────────────────────────────

test('脱敏:密钥类字段的前后值一个字都不进审计 —— 构造含敏感键的配置喂进去,断言被抹掉', () => {
  // 每个值都带一个不会出现在任何路径 / 文案里的唯一片段(`Zo3Z` / `Zn3Z`),按片段也查一遍:
  // 只查完整值的话,「截断后落库」这类半截泄露会漏过去。
  const secrets = {
    old: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `旧值Zo${i}Z🔑`),
    new: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `新值Zn${i}Z🔑`),
  };
  const mk = (s: string[]) => ({
    brandName: '不敏感的品牌',
    custody: { payoutSecret: s[0], evm: { xpub: s[1], address0: '0xpublic' }, rpc: { ethereum: s[2] }, tronApiKey: s[3] },
    mail: { smtpPassword: s[4] },
    llm: { apiKey: s[5] },
    signingKey: s[6],
    someToken: s[7],
  });
  const before = platformConfigView(TENANT, mk(secrets.old));
  const after = platformConfigView(TENANT, { ...mk(secrets.new), brandName: '改过的品牌' });
  const meta = buildPlatformConfigAudit(before, after);
  const wire = JSON.stringify(meta);

  for (const v of [...secrets.old, ...secrets.new]) {
    assert.ok(!wire.includes(v), `敏感值进了审计:${v}`);
    const piece = /Z[on]\d/.exec(v)![0];
    assert.ok(!wire.includes(piece), `敏感值的片段进了审计:${piece}`);
  }
  // 「它变了」这件事本身要留:每个敏感路径都在清单里,且 from / to 是固定文案
  for (const p of ['custody.payoutSecret', 'custody.evm.xpub', 'custody.rpc.ethereum', 'custody.tronApiKey', 'mail.smtpPassword', 'llm.apiKey', 'signingKey', 'someToken']) {
    assert.ok(meta.redactedPaths?.includes(p), `${p} 没进脱敏清单`);
    const c = meta.changes.find((x) => x.path === p);
    assert.ok(c, `${p} 的改动没被记下来 —— 「谁动过它」本身要留痕`);
    assert.equal(c.from, REDACTED_TEXT);
    assert.equal(c.to, REDACTED_TEXT);
  }
  // 不敏感的照常记;摘要里也没有敏感值(先脱敏、再生成摘要)
  assert.equal(meta.changes.find((c) => c.path === 'brandName')?.to, '改过的品牌');
  assert.equal(meta.summary, summarizeChanges(meta.changes));
  // 公开的地址(address0)没变、不进
  assert.ok(!meta.changes.some((c) => c.path === 'custody.evm.address0'));
});

test('脱敏登记表:每条规则都真能命中(拆掉哪条,对应的路径就漏出去)', () => {
  const probe: Record<string, string> = {
    '任意一段带 secret': 'foo.secretValue.bar',
    '任意一段带 key': 'a.signingKey',
    '整个 custody 子树': 'custody.rpc.arbitrum',
  };
  assert.ok(SENSITIVE_RULES.length >= 3);
  for (const rule of SENSITIVE_RULES) {
    assert.ok(rule.name.length > 10, '规则要写清防的是什么');
    // 每条规则单独拿出来都至少命中一条探针路径
    assert.ok(Object.values(probe).some((p) => rule.matches(p)), `规则「${rule.name}」没有命中任何探针 —— 它是死的`);
  }
  // 不敏感的路径不误伤
  for (const p of ['brandName', 'primaryColor', 'tenant.name', 'gameLimits.maxBetCents', 'withdrawal.minUsd']) {
    assert.equal(isSensitivePath(p), false, `${p} 被误判成敏感`);
  }
  // 最后一段不含敏感词、但整棵在 custody 下的(configAudit.fmtValue 只看最后一段会漏的那一类)
  assert.equal(isSensitivePath('custody.rpc.arbitrum'), true);
  assert.equal(isSensitivePath('custody.treasury.evm'), true);
});

// ── 六合彩赔率类(T13c 已做)——同一个契约,真实形状 ─────────────────────────────

const play = (p: Partial<PlayConfig> = {}): PlayConfig => ({
  enabled: true, odds: { '01': 48995 }, minCents: 100, maxCents: 100_000, maxOptionCents: 0, ...p,
});
const CONFIG_SCOPE: LotteryRelaxScope = { kind: 'config' };
const DRAW_SCOPE: LotteryRelaxScope = { kind: 'draw', drawId: 'cldraw000123', issue: '20260919001' };

test('六合彩赔率类审计带改前改后(模板 / 本期各一条):喂真实 plays,changes 每条都有改前 from 与改后 to', () => {
  const before = { tema: play() };
  const after = { tema: play({ odds: { '01': 98000 }, maxCents: 0 }) };
  for (const scope of [CONFIG_SCOPE, DRAW_SCOPE]) {
    const changes = diffLotteryPlays(before, after, scope, []);
    // 与路由里写进 metadata 的形状一致:`{ summary, changes, … }`
    const meta = { summary: summarizeChanges(changes), changes, ...(scope.kind === 'draw' ? { issue: scope.issue } : {}) };
    assert.ok(carriesBeforeAfter(meta).ok, `${scope.kind}:${carriesBeforeAfter(meta).why}`);
    const odds = changes.find((c) => c.path.endsWith('.tema.odds.01'));
    assert.equal(odds?.from, '1:48.995');
    assert.equal(odds?.to, '1:98');
    // 审计页读它:渲染出「改前 → 改后」,不是花括号 JSON
    const d = renderAuditDetail(scope.kind === 'draw' ? 'lottery.setDrawOdds' : 'lottery.saveConfig', meta);
    assert.ok(d.lines.some(([, v]) => v === '1:48.995 → 1:98'), `${scope.kind}:审计页没渲染出改前 → 改后`);
  }
});

test('契约自检:缺 from / 缺 to / changes 为空 / 不是数组,都判成「不带改前改后」(守卫会动)', () => {
  assert.equal(carriesBeforeAfter({ changes: [{ path: 'a', from: '1' }] }).ok, false);
  assert.equal(carriesBeforeAfter({ changes: [{ path: 'a', to: '1' }] }).ok, false);
  assert.equal(carriesBeforeAfter({ changes: [] }).ok, false);
  assert.equal(carriesBeforeAfter({ summary: 'x' }).ok, false);
  assert.equal(carriesBeforeAfter(null).ok, false);
  assert.equal(carriesBeforeAfter({ changes: [{ path: 'a', from: '1', to: '2' }] }).ok, true);
});

// ── 接线:纯函数写对、接错地方,故障形态一模一样 ─────────────────────────────

test('接线:平台改租户基础配置的路由真的把 buildPlatformConfigAudit 的结果写进审计 metadata,改前快照取自行锁内', () => {
  const route = stripComments(read('src/app/api/admin/tenants/[id]/config/route.ts'));
  assert.match(route, /buildPlatformConfigAudit\(/, '路由没调 buildPlatformConfigAudit —— 平台改了租户什么还是查不到');
  const audit = regionFrom(route, 'await writeAudit({', '});', 'tenant.config 的 writeAudit');
  assert.match(audit, /action: 'tenant\.config'/);
  assert.match(audit, /metadata: meta/, 'writeAudit 没把改前改后放进 metadata');
  // 改前快照必须在 updateTenantConfig 的回调里取(锁外先读的话别人的写入会被算成这次改的)
  const cb = regionFrom(route, 'await updateTenantConfig(', '});', 'updateTenantConfig 回调');
  assert.match(cb, /cfgBefore = structuredClone\(cfg\)/, '改前快照不在行锁内取了');
  // 名称 / 币种的改前值来自读到的租户行,改后值来自更新结果(不是请求体原样)
  assert.match(route, /platformConfigView\(\{ name: after\.name, defaultCurrency: after\.defaultCurrency \}, after\.config\)/);
});

test('接线:六合彩赔率类审计(模板保存 / 本期改赔率 / 审批通过后执行)的 metadata 都带 changes', () => {
  const save = stripComments(read('src/app/api/admin/lottery/route.ts'));
  assert.match(regionFrom(save, "action: 'lottery.saveConfig',\n      targetType: 'Tenant'", '});', '模板保存的 writeAudit'), /changes,/, '模板保存的审计没带 changes');
  const draw = stripComments(read('src/app/api/admin/lottery/draws/[id]/route.ts'));
  assert.match(regionFrom(draw, 'const auditMeta: Record<string, unknown> = {', '};', '本期赔率的 auditMeta'), /changes,/, '本期改赔率的审计没带 changes');
  const relax = stripComments(read('src/lib/approvalActions.ts'));
  assert.match(regionFrom(relax, 'async function writeRelaxAudit(', '\n}\n', '审批通过后的 writeRelaxAudit'), /changes: args\.changes,/, '审批通过后执行的放松审计没带 changes');
  // 租户设置保存(tenant.update / tenant.limits.update)同一个形状
  const tenant = stripComments(read('src/app/api/admin/tenant/route.ts'));
  assert.match(tenant, /metadata: \{\s*summary: summarizeChanges\(changes\), changes,/);
});
