import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { JOBS } from '../src/lib/scheduler';
import { OUTBOUND_CLASS, runsWhenDisabled, isRegisteredProvider } from '../src/lib/providerIntegrationSpec';
import { classifyCron, PROVIDER_SKIPPED, PROVIDER_SKIPPED_MARKER } from '../src/lib/cronSpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';

// 调度器按出站分类表分流(供应商接入面 task-05,2026-09-04)。
//
// 分类本身(哪条归哪侧、为什么)归 task-01 的 `providerIntegrationSpec.test.ts`;这里钉的是**接线**:
// 每条任务有没有挂上供应商 · 调度器是不是只查那一张表 · 跳过是不是中性(不黄)· 开关开了会不会补跑。
// 真库里的认领 / 跳过 / 唤醒三条 SQL 由 `scripts/e2e-scheduler-split.ts` ⑤ 真跑 —— 源码 grep 证明不了它们。
//
// 六条任务**逐条各一条断言**(纪律 ②⁷):合并成「至少有一条会 skip」的话,删掉其中一条照样绿。

const SCHEDULER = 'src/lib/scheduler.ts';
const read = (rel: string) => readFileSync(rel, 'utf8');
/** 先挖块注释再挖行注释 —— 注释里解释「为什么不写第二份分类」时难免提到 play / settle 这些词。 */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

/** `providerGames.ts` 里每个 `*_PROVIDER` 常量 —— 与 `test/providerCapabilities.test.ts:43` 同一形状。 */
function providerConsts(): string[] {
  const src = read('src/lib/providerGames.ts');
  const consts = [...src.matchAll(/export const \w*_PROVIDER = '([^']+)'/g)].map((m) => m[1]);
  assert.ok(consts.length >= 2, `前置断言:只扫到 ${consts.length} 个供应商常量,扫描面塌了`);
  return consts;
}

// ── 六条任务逐条:归哪侧 · 关闭时跑不跑 · 有没有接线 ──────────────────────────
//
// 期望值是逐条打开 job 函数体读出来的(不是照抄任务单),与 task-01 的表各自独立写 ——
// 两边写反其中一边,这里就红。归错代价不对称:结清侧误判成玩法侧 = 断财务对账 + 玩家的钱没人退。

const CASES = [
  { key: 'cryptogame-order-pull', provider: 'cryptogame', side: 'settle',
    why: 'ingestYesterday 拉的是昨天已成局的注单明细,pruneOrders 只删本地过期行 —— 全是历史' },
  { key: 'cryptogame-orphan-sweep', provider: 'cryptogame', side: 'settle',
    why: 'sweepOrphanBets 给已被扣款的注退款 —— 停它 = 玩家被扣的钱一直挂着没人退' },
  { key: 'cryptogame-daily-statement', provider: 'cryptogame', side: 'settle',
    why: 'sweepDailyStatements 拉日对账单并重算我方快照 —— 财务口径,断一天要人工补' },
  { key: 'cryptogame-status-probe', provider: 'cryptogame', side: 'play',
    why: 'probeProviderStatus 只为「对方在不在线」告警 —— 关了的供应商在不在线与我方无关' },
  { key: 'cryptogame-game-sync', provider: 'cryptogame', side: 'play',
    why: 'syncUpstreamGames 对齐目录 —— 目录是为开新局服务的' },
  { key: 'elitehubz-catalog-sync', provider: 'elitehubz', side: 'play',
    why: 'syncEliteHubzCatalog 拉 2000+ 款目录 —— 纯玩法侧,EliteHubz 没有我方主动出站的结清任务' },
  { key: 'elitehubz-betdata-pull', provider: 'elitehubz', side: 'settle',
    why: 'ingestEhYesterday 拉对方前一日已成局的注单当第二份账 + pruneEhOrders 只删本地过期行 —— 全是历史(T12)' },
  { key: 'elitehubz-status-probe', provider: 'elitehubz', side: 'play',
    why: 'probeEliteHubzStatus 只为「对方在不在线」—— 与 cryptogame 拨测同一归类(task-08)' },
] as const;

for (const c of CASES) {
  const sideCn = c.side === 'settle' ? '结清侧,关闭时**继续跑**' : '玩法侧,关闭时**停**';
  test(`${c.key}:${sideCn}(${c.why})—— 且在调度器里接了线`, () => {
    const job = JOBS.find((j) => j.key === c.key);
    assert.ok(job, `${c.key} 不在 JOBS 里 —— 任务改名了,本测试与 OUTBOUND_CLASS 都要跟`);
    assert.equal(job.provider, c.provider,
      `${c.key} 没有挂 provider='${c.provider}' —— 调度器不会为它查分类表,供应商关闭后它照常出站`);
    assert.equal(OUTBOUND_CLASS[c.provider]?.[c.key]?.side, c.side,
      `${c.key} 在 OUTBOUND_CLASS 里归的不是 ${c.side} —— 与逐条读函数体得出的归类不一致,先裁决再改表`);
    assert.equal(runsWhenDisabled(c.provider, c.key), c.side === 'settle',
      `${c.key} 关闭时${c.side === 'settle' ? '应该继续跑却会被停' : '应该停却会继续出站'}`);
  });
}

test('八条之外没有别的被分流的任务(新增 `<provider>-*` 任务要来这里加一条,不许悄悄多一条)', () => {
  const gated = JOBS.filter((j) => j.provider).map((j) => j.key).sort();
  assert.deepEqual(gated, [...CASES].map((c) => c.key).sort());
});

// ── 漏接线守卫:按 `*_PROVIDER` 常量动态枚举,逐个 for,不用 some ─────────────────

test('**每个 `<provider>-*` 任务都挂了 provider,且挂的就是前缀那一家**(动态枚举 · 逐个断言)', () => {
  let seen = 0;
  for (const p of providerConsts()) {
    for (const job of JOBS.filter((j) => j.key.startsWith(`${p}-`))) {
      seen += 1;
      assert.equal(job.provider, p,
        `${job.key} 的 key 以 ${p}- 开头,provider 却是 ${String(job.provider)} —— 漏接线 / 接错家,关闭时照常出站`);
    }
  }
  assert.ok(seen >= 6, `前置断言:只找到 ${seen} 条带供应商前缀的任务,扫描面塌了`);
});

test('挂了 provider 的任务:那家已在 PROVIDER_FIELDS 登记,且 key 以它为前缀(接到一个不存在的供应商 = 永远「未配置」= 永远跳过)', () => {
  for (const job of JOBS.filter((j) => j.provider)) {
    assert.ok(isRegisteredProvider(job.provider!), `${job.key} 挂的供应商 ${job.provider} 未登记`);
    assert.ok(job.key.startsWith(`${job.provider}-`), `${job.key} 挂在 ${job.provider} 下,key 前缀却不是它`);
  }
});

// ── 调度器只查表,不写第二份分类 ──────────────────────────────────────────────

test('**scheduler.ts 里没有第二份分类字面量**:不出现 play / settle / side: / OUTBOUND_CLASS,只经 runsWhenDisabled 查表', () => {
  const s = code(read(SCHEDULER));
  assert.doesNotMatch(s, /['"]play['"]|['"]settle['"]/, '调度器里出现了 play / settle 字面量 —— 第二份分类,改表时必漂');
  assert.doesNotMatch(s, /\bside\s*:/, '调度器里出现了 side: —— 第二份分类');
  assert.doesNotMatch(s, /OUTBOUND_CLASS/, '调度器直接读分类表 —— 只许经 runsWhenDisabled 查(未登记默认继续跑那条口径在函数里)');
  assert.match(s, /import \{ runsWhenDisabled, [^}]*\} from '\.\/providerIntegrationSpec'/, '没有从纯层引 runsWhenDisabled');
  assert.match(s, /import \{ providerEnabled, providerState, warmProviderIntegrations[^}]*\} from '\.\/providerIntegration'/, '没有从唯一读写模块引开关');
});

test('接线:结清侧在**读开关之前**就返回(连开关都不看);玩法侧查的是 providerEnabled(开新局口径)', () => {
  const gate = regionFrom(read(SCHEDULER), 'async function outboundGate(job: Job)', '\n}', 'outboundGate');
  const settle = gate.indexOf('if (runsWhenDisabled(job.provider, job.key)) return null');
  const read1 = gate.indexOf('await providerEnabled(job.provider)');
  assert.ok(settle >= 0, '结清侧短路那一行不在了');
  assert.ok(read1 >= 0, '玩法侧没有调 providerEnabled');
  assert.ok(settle < read1, '结清侧的短路排在读开关之后 —— 库不可达时结清侧会跟着停');
  assert.match(gate, /if \(!job\.provider\) return null/, '没挂 provider 的任务必须不受约束');
});

test('接线:runDueJobs 进循环之前先预热三家快照(裁决 D-07),预热只做一次', () => {
  const src = read(SCHEDULER);
  const body = regionFrom(src, 'export async function runDueJobs', null, 'runDueJobs');
  const warm = body.indexOf('await warmProvidersOnce()');
  const loop = body.indexOf('for (const job of jobs)');
  assert.ok(warm >= 0 && loop >= 0 && warm < loop, '预热不在循环之前 —— 每条任务第一轮都会被当成「未配置」跳过一次');
  const once = regionFrom(src, 'function warmProvidersOnce()', '\n}', 'warmProvidersOnce');
  assert.match(once, /warmProviderIntegrations\(\)/, '预热函数没有调 warmProviderIntegrations');
  assert.match(once, /if \(!providersWarm\)/, '预热不是只做一次');
});

test('接线:跳过分支**不跑任务、不评降级**,写 skipped 且 skipped 是靠前的键,向告警通道报正常', () => {
  const src = read(SCHEDULER);
  const skip = regionFrom(src, 'if (gate && !gate.open) {', '} else {', '跳过分支');
  assert.doesNotMatch(skip, /job\.run\(/, '跳过分支里调了 job.run —— 关闭的供应商仍在出站');
  assert.doesNotMatch(skip, /DEGRADED_OF/, '跳过分支里评了降级 —— 「没跑」会被说成「没干成」');
  assert.match(skip, /skipped = PROVIDER_SKIPPED/, '没有写原因码');
  assert.match(skip, /outcome = \{ ok: true, skipped, /, 'skipped 不是 outcome 里紧跟 ok 的键 —— 截断到 2000 字后唤醒条件可能找不到它');
  assert.match(skip, /summary: \{ provider: gate\.provider, state: gate\.state \}/, 'summary 没带上哪家、哪一态 —— 页面说不出为什么跳过');
  assert.match(skip, /notify\(job, \{ kind: 'ok' \}\)/, '跳过没向告警通道报正常 —— 关闭前挂着的告警永远清不掉');
});

test('接线:唤醒条件**只在开着时**传给 claim;claim 里真的按 PROVIDER_SKIPPED_MARKER 找上一轮', () => {
  const src = read(SCHEDULER);
  const body = regionFrom(src, 'export async function runDueJobs', null, 'runDueJobs');
  // 第二个参数从 `job.intervalMs` 变成 `await jobIntervalMs(job)`(task-20:周期可配)——
  // 这一条只钉唤醒条件那一半,间隔那一半由 `test/providerSyncInterval.test.ts` 单独钉(它红了是假配置面)。
  assert.match(body, /claim\(`cron:\$\{job\.key\}`, await jobIntervalMs\(job\), now, gate\?\.open === true\)/,
    '唤醒条件没接进 claim,或不是「开着才传」—— 关着时也传会每 15 秒认领一次');
  const claim = regionFrom(src, 'async function claim(', '\n}', 'claim');
  assert.match(claim, /wakeIfSkipped \? \[\{ value: \{ contains: PROVIDER_SKIPPED_MARKER \} \}\] : \[\]/, 'claim 没有按标记唤醒 —— 开关开了目录要等下一个 24 小时周期');
  assert.match(claim, /updatedAt: \{ lt: threshold \}/, '到期判定丢了');
  assert.match(claim, /\{ NOT: \{ value: 'running' \} \}, \{ updatedAt: \{ lt: leaseExpired \} \}/, '运行中租约判定丢了');
});

// ── 行为(纯层):跳过是中性的,不黄;调度器死了照样看得见 ─────────────────────────

const NOW = Date.UTC(2026, 8, 4, 12, 0, 0);
const at = (msAgo: number) => new Date(NOW - msAgo);
const MIN = 60_000;
/** 与 scheduler.ts 跳过分支写的形状**逐键一致**(上面那条接线守卫钉着键序)。 */
const skippedOutcome = (state: string, provider = 'cryptogame') =>
  ({ ok: true, skipped: PROVIDER_SKIPPED, ranAt: at(0).toISOString(), elapsedMs: 0, summary: { provider, state } });

test('**跳过的任务渲成灰色「未启用」,不是黄、不是绿**;说明写明哪家、为什么、开启后会补跑', () => {
  const v = classifyCron({ updatedAt: at(30_000), value: JSON.stringify(skippedOutcome('disabled')) }, 10 * MIN, NOW);
  assert.equal(v.status, 'na', `跳过被渲成了 ${v.status} —— 黄会让这一行永远黄着,绿会说「正常运行」而它根本没跑`);
  assert.equal(v.degraded, null, '跳过不是降级');
  assert.equal(v.ok, true);
  assert.match(v.detail, /已跳过/);
  assert.match(v.detail, /cryptogame/, '说明没写是哪家');
  assert.match(v.detail, /后台连接开关已关闭/, '说明没写为什么关');
  assert.match(v.detail, /补跑/, '说明没告诉运营开启后会自动补跑(否则运营会手动去点)');
  assert.doesNotMatch(v.detail, /没干成|失败/, '把「有意不跑」说成了故障');
});

test('三种开不了新局的原因各说各的话(运营要去的地方不同:点开关 / 补凭据 / 找运维改 env)', () => {
  const detail = (state: string) => classifyCron({ updatedAt: at(1000), value: JSON.stringify(skippedOutcome(state)) }, 10 * MIN, NOW).detail;
  assert.match(detail('disabled'), /开关/);
  assert.match(detail('unconfigured'), /凭据未配齐/);
  assert.match(detail('forced-off'), /PROVIDER_FORCE_OFF/);
  assert.notEqual(detail('disabled'), detail('unconfigured'));
  assert.notEqual(detail('unconfigured'), detail('forced-off'));
});

test('**调度器死了,跳过行照样会变黄变红** —— 跳过压在「延迟 / 停止」之后,不是压在它们之前', () => {
  const iv = 10 * MIN;
  const stale = classifyCron({ updatedAt: at(iv * 2 + 2 * MIN), value: JSON.stringify(skippedOutcome('disabled')) }, iv, NOW);
  assert.equal(stale.status, 'warn', '跳过行超过两个周期没再被认领,却不报延迟 —— 调度器停了会被「未启用」盖住');
  const dead = classifyCron({ updatedAt: at(iv * 6 + 2 * MIN), value: JSON.stringify(skippedOutcome('disabled')) }, iv, NOW);
  assert.equal(dead.status, 'down');
});

test('**唤醒标记与真实 outcome 形状绑定**:跳过的 outcome 落库文本含标记且在 2000 字截断之内;正常 outcome 不含', () => {
  const skipped = JSON.stringify(skippedOutcome('disabled'));
  assert.ok(skipped.includes(PROVIDER_SKIPPED_MARKER), `落库文本里找不到 ${PROVIDER_SKIPPED_MARKER}:${skipped}`);
  assert.ok(skipped.indexOf(PROVIDER_SKIPPED_MARKER) < 1900, '标记太靠后,可能被 2000 字截断吃掉');
  // 正常轮次的 outcome(含 elitehubz 那条「未配置返回 skipped:'not_configured'」的 summary)都不许命中 ——
  // 命中的形态是那条任务每 15 秒被唤醒一次。
  const normal = JSON.stringify({ ok: true, ranAt: at(0).toISOString(), elapsedMs: 12, summary: { skipped: 'not_configured' } });
  assert.ok(!normal.includes(PROVIDER_SKIPPED_MARKER));
  const degraded = JSON.stringify({ ok: true, ranAt: at(0).toISOString(), elapsedMs: 12, summary: {}, degraded: 'x' });
  assert.ok(!degraded.includes(PROVIDER_SKIPPED_MARKER));
});

test('**四条玩法侧任务的降级谓词喂跳过的 summary 都保持安静**(跳过分支本就不评降级,这是第二道)', () => {
  for (const key of ['cryptogame-status-probe', 'cryptogame-game-sync', 'elitehubz-catalog-sync', 'elitehubz-status-probe']) {
    const r = DEGRADED_OF[key]?.({ provider: key.split('-')[0], state: 'disabled' }) ?? null;
    assert.equal(r, null, `${key} 的谓词把「供应商关闭」判成了降级:${r}`);
  }
});

test('渲染层:服务状况页的 na 档就是灰色「未启用」(跳过行靠它显示,改了标签要回来看这条)', () => {
  const ui = read('src/app/admin/services/ServicesClient.tsx');
  assert.match(ui, /na: \{ color: 'default', badge: 'default', label: '未启用' \}/, 'na 档的标签变了 —— 跳过的任务会显示成别的东西');
});
