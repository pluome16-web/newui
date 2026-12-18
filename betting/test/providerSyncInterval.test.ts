import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeDb } from './fakeProviderIntegrationDb';
import { regionFrom } from './sliceAt';
import {
  CATALOG_SYNC, SYNC_INTERVAL_FIELD, SYNC_INTERVAL_MIN_MINUTES, PROVIDER_FIELDS,
  validateSyncInterval, resolveSyncIntervalMs,
} from '../src/lib/providerIntegrationSpec';
import {
  PROVIDER_SYNC_LIMIT, providerSyncLimitedMessage, syncCounts, SYNC_COUNT_LABELS,
} from '../src/lib/providerConsoleSpec';
import { PROVIDER_CAPS } from '../src/lib/providerCapabilities';
import { JOBS, jobIntervalMs } from '../src/lib/scheduler';
import {
  _setProviderIntegrationDepsForTest, _clearProviderIntegrationCacheForTest,
} from '../src/lib/providerIntegration';
import { syncProviderCatalog, hasCatalogSync } from '../src/lib/providerConsole';
import { deriveKey, encryptWith } from '../src/lib/secretBoxSpec';
import { isDomainError } from '../src/lib/domainError';
import { ehChannelVerdict } from '../src/lib/providerProbeSpec';
import type { writeAudit } from '../src/lib/audit';

// 「立即同步」按钮 + 同步周期可配(task-20,PO 2026-09-05 选 B 档)。
//
// ── 本文件存在的头号理由:这一单最容易做成「假配置面」 ──────────────────────
// 「字段在、输入框在、库里有值,而没有任何代码读它」—— 后台显示一切正常、一分钟报错都没有,
// typecheck 不看、单测不渲染。CLAUDE.md 明写「配置入口与执行代码同批交付,少任何一半都不许合入」。
// 所以这里**两个方向都钉**:
//   · 认领点必须传 `await jobIntervalMs(job)`(把它改回 `job.intervalMs` → 结构那条红);
//   · `jobIntervalMs` 必须**真的读到配置里那个键**(喂假库跑,值变了返回值就得变 —— 行为那条红)。
// 单钉结构会被「函数写对、接错地方」绕过;单钉行为会被「函数没人调」绕过(纪律 ②⁗)。
//
// 真库里「按 2 小时认领」那条 SQL 由 `scripts/e2e-scheduler-split.ts` ⑥ 真跑 —— 源码与假库都证明不了它。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 去注释:注释里解释「以前这里是常量」不算命中。 */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const MIN = 60_000;

// ── 一、登记表:哪条任务是「目录同步」、默认周期是多少 ─────────────────────────

test('CATALOG_SYNC 每一条都指向真任务,且 defaultMs 与那条 job 的 intervalMs **逐字相等**(逐家各一条)', () => {
  const keys = Object.keys(CATALOG_SYNC);
  assert.ok(keys.length >= 2, `前置断言:登记表只有 ${keys.length} 家,扫描面塌了`);
  for (const [provider, meta] of Object.entries(CATALOG_SYNC)) {
    const job = JOBS.find((j) => j.key === meta.jobKey);
    assert.ok(job, `${provider} 登记的任务 ${meta.jobKey} 不在 JOBS 里 —— 任务改名了,周期配置会静默失效`);
    assert.equal(job.provider, provider, `${meta.jobKey} 挂的 provider 不是 ${provider}`);
    // 这是**第二份**默认值(后台页读不到调度器,只能读这张纯表)。漂开的形态是
    // 后台写着「默认 24 小时」而实际按别的周期跑 —— 运营据此判断「不用改」。
    assert.equal(meta.defaultMs, job.intervalMs,
      `${provider} 的 defaultMs(${meta.defaultMs})与 ${meta.jobKey} 的 intervalMs(${job.intervalMs})不等 —— 后台会写一个假的默认周期`);
  }
});

test('每个「有目录同步」的供应商都在 CATALOG_SYNC 里,反之亦然(接第四家漏登记 = 那家的周期配置点了没反应)', () => {
  const withSync = Object.entries(PROVIDER_CAPS).filter(([, c]) => c.catalogSync !== null).map(([p]) => p).sort();
  assert.ok(withSync.length >= 2, `前置断言:只有 ${withSync.length} 家有目录同步`);
  assert.deepEqual(Object.keys(CATALOG_SYNC).sort(), withSync);
});

test('同步周期字段进了每一家的字段清单,且是非密钥、选填、没有 legacy env(逐家各一条)', () => {
  for (const provider of Object.keys(CATALOG_SYNC)) {
    const f = PROVIDER_FIELDS[provider]?.find((x) => x.key === SYNC_INTERVAL_FIELD);
    assert.ok(f, `${provider} 的字段清单里没有 ${SYNC_INTERVAL_FIELD} —— 运营没有地方改这个周期`);
    assert.equal(f.secret, false, '同步周期不是密钥,掩码掉运营就看不见自己配了多少');
    assert.equal(f.required, false, '同步周期必填的话,老行会被判成「未配置」→ 整家 fail-closed 停掉');
    assert.equal(f.legacyEnv, null, '同步周期不是从 env 迁来的,不许拿一个 env 名占位');
    assert.match(f.hint ?? '', new RegExp(`${SYNC_INTERVAL_MIN_MINUTES}`), '说明里没写下限是多少');
  }
});

// ── 二、下限:两个方向各一条 ────────────────────────────────────────────────

test('下限生效:填 10 分钟**被拒**,提示是人话且写明下限与「后台改不了」', () => {
  const err = validateSyncInterval('10');
  assert.ok(err, `填 10 分钟没有被拒 —— 下限形同虚设,EliteHubz 会被调成每小时 6 次 × 50 秒 × 上千次出站`);
  assert.match(err, new RegExp(`${SYNC_INTERVAL_MIN_MINUTES} 分钟`), '提示里没写下限是多少,运营不知道该填什么');
  assert.match(err, /后台改不了/, '没说清这是写死在代码里的 —— 运营会去找那个「设置下限」的开关');
  assert.match(err, /立即同步/, '没给出路 —— 想更快发现对方下架的人,该被指到那颗按钮');
});

test('下限生效(反方向):填 60 分钟、120 分钟、留空 **都通过** —— 只挡低于下限的,不是把人全挡住', () => {
  assert.equal(validateSyncInterval(String(SYNC_INTERVAL_MIN_MINUTES)), null, '恰好等于下限被拒了(边界写成了 <=)');
  assert.equal(validateSyncInterval('120'), null);
  assert.equal(validateSyncInterval(''), null, '留空被拒 —— 留空是「用默认值」,不是错误');
  assert.equal(validateSyncInterval('   '), null);
  assert.equal(validateSyncInterval(undefined), null);
});

test('下限:非数字给的是「怎么填」而不是「太小了」(填了 `2h` 的人不需要被告知下限)', () => {
  const err = validateSyncInterval('2h');
  assert.ok(err);
  assert.match(err, /整数分钟/);
});

test('保存那一刻就判,不是等到跑的时候悄悄夹一下 —— 校验挂在 `saveProviderConfig` 上(行为断言在 providerConsole.test.ts)', () => {
  const fn = regionFrom(read('src/lib/providerConsole.ts'), 'export async function saveProviderConfig', '\n}', 'saveProviderConfig');
  assert.match(fn, /validateSyncInterval\(patch\.set\[SYNC_INTERVAL_FIELD\]\)/,
    '保存路径上没有校验 —— 运营填 10 分钟会保存成功、界面显示 10 分钟,而调度器按 60 分钟跑(零信号)');
  assert.match(fn, /throw new DomainError\(err\)/, '校验不过没有把人话抛给界面');
  const check = fn.indexOf('validateSyncInterval');
  const write = fn.indexOf('updateProviderIntegration');
  assert.ok(check >= 0 && write >= 0 && check < write, '校验排在写入之后 —— 被拒的值已经落库了');
});

// ── 三、解析:没配 = 代码默认;坏值不停跑;绕过后台写进来的低值被夹到下限 ────────

const DEFAULT_EH = CATALOG_SYNC.elitehubz.defaultMs;

test('**没配 = 用代码里的默认值**(不是停跑,也不是当成 0)', () => {
  assert.equal(resolveSyncIntervalMs(undefined, DEFAULT_EH), DEFAULT_EH);
  assert.equal(resolveSyncIntervalMs('', DEFAULT_EH), DEFAULT_EH);
  assert.equal(resolveSyncIntervalMs('  ', DEFAULT_EH), DEFAULT_EH);
  assert.equal(resolveSyncIntervalMs(null, DEFAULT_EH), DEFAULT_EH);
});

test('配了就按配的来:120 → 2 小时(而不是仍然 24 小时)', () => {
  assert.equal(resolveSyncIntervalMs('120', DEFAULT_EH), 120 * MIN);
  assert.notEqual(resolveSyncIntervalMs('120', DEFAULT_EH), DEFAULT_EH);
});

test('坏值(非数字 / 0 / 负数)回默认,**不是停跑** —— 配置坏了不该让目录同步整条停摆', () => {
  assert.equal(resolveSyncIntervalMs('abc', DEFAULT_EH), DEFAULT_EH);
  assert.equal(resolveSyncIntervalMs('-5', DEFAULT_EH), DEFAULT_EH);
  assert.equal(resolveSyncIntervalMs({}, DEFAULT_EH), DEFAULT_EH);
});

test('绕过后台直接写库的低值被**夹到下限**(保存那一刻已经拒过一次,这里守的是数据修复脚本 / 裸 SQL 那条路)', () => {
  assert.equal(resolveSyncIntervalMs('10', DEFAULT_EH), SYNC_INTERVAL_MIN_MINUTES * MIN);
  assert.equal(resolveSyncIntervalMs('1', DEFAULT_EH), SYNC_INTERVAL_MIN_MINUTES * MIN);
  // `0` 归**坏值**那一档(回默认),不是夹到下限:填 0 的人多半是想「关掉」,
  // 而关掉目录同步这件事本单明确不做 —— 按默认跑比按下限跑更接近他没配过的状态。
  assert.equal(resolveSyncIntervalMs('0', DEFAULT_EH), DEFAULT_EH);
});

test('不设上限(调得太慢的后果是自己的,只需要防打对方太频)', () => {
  assert.equal(resolveSyncIntervalMs('10080', DEFAULT_EH), 10080 * MIN);
});

// ── 四、假配置面守卫:①认领点真的传它 ②它真的读配置 ────────────────────────────

test('**假配置面 · 结构**:claim 的间隔参数是 `await jobIntervalMs(job)`,不是 `job.intervalMs` 常量', () => {
  const body = regionFrom(read('src/lib/scheduler.ts'), 'export async function runDueJobs', null, 'runDueJobs');
  assert.match(body, /claim\(`cron:\$\{job\.key\}`, await jobIntervalMs\(job\), now,/,
    '认领用的是写死的 job.intervalMs —— 后台那个输入框成了摆设:填了、保存了、显示了,而调度器按常量跑');
  assert.doesNotMatch(body, /claim\([^)]*job\.intervalMs/, 'runDueJobs 里还有地方拿 job.intervalMs 去认领');
});

test('**假配置面 · 结构**:jobIntervalMs 真的读那个字段,且默认值取 job 自己的 intervalMs(不在这里再存一份)', () => {
  const fn = regionFrom(read('src/lib/scheduler.ts'), 'export async function jobIntervalMs(job: Job)', '\n}', 'jobIntervalMs');
  assert.match(fn, /SYNC_INTERVAL_FIELD/, '没有读同步周期那个字段 —— 配置面是假的');
  assert.match(fn, /resolveSyncIntervalMs\(/, '没走纯层的解析(下限与坏值回退在那里,自己再写一份必漂)');
  assert.match(fn, /job\.intervalMs\)/, '默认值不是 job 自己的 intervalMs —— 又存了一份,会与 scheduler 漂开');
  assert.match(fn, /CATALOG_SYNC\[job\.provider\]\?\.jobKey !== job\.key/,
    '没有按登记表判「这条是不是目录同步」—— 别的任务的周期会被这个字段改掉');
});

test('**假配置面 · 行为**:同一条 job,配 120 分钟就返回 2 小时;清空就回到代码默认(喂真配置跑)', async () => {
  reset();
  const job = JOBS.find((j) => j.key === CATALOG_SYNC.elitehubz.jobKey)!;

  seed('elitehubz', EH_FULL, true);
  assert.equal(await jobIntervalMs(job), DEFAULT_EH, '没配的时候没有回落到代码默认');

  seed('elitehubz', { ...EH_FULL, [SYNC_INTERVAL_FIELD]: '120' }, true);
  assert.equal(await jobIntervalMs(job), 120 * MIN,
    '配了 2 小时,调度器仍按代码里的常量算间隔 —— 这就是假配置面(后台显示 120,实际 24 小时)');

  seed('elitehubz', EH_FULL, true);
  assert.equal(await jobIntervalMs(job), DEFAULT_EH, '清空之后没有回到代码默认 —— 「没配 = 用默认」那条口径断了');
});

test('**行为**:不是目录同步的任务,周期字段管不着它(拿 cryptogame 的拨测任务验一次)', async () => {
  reset();
  const probe = JOBS.find((j) => j.key === 'cryptogame-status-probe')!;
  seed('cryptogame', { ...CG_FULL, [SYNC_INTERVAL_FIELD]: '600' }, true);
  assert.equal(await jobIntervalMs(probe), probe.intervalMs, '拨测的间隔被目录同步的周期字段改掉了');
});

test('**行为**:没挂 provider 的任务原样返回自己的 intervalMs(而且不去读库)', async () => {
  reset();
  const plain = JOBS.find((j) => !j.provider)!;
  const before = db.calls.findUnique;
  assert.equal(await jobIntervalMs(plain), plain.intervalMs);
  assert.equal(db.calls.findUnique, before, '为一条与供应商无关的任务读了一次库 —— 每 15 秒 × 20 多条,白加的读');
});

// ── 五、「立即同步」按钮 ────────────────────────────────────────────────────

test('限流:每家每 1 小时 1 次,且**与周期下限同一个数**(两道闸挡的是同一件事)', () => {
  assert.deepEqual(PROVIDER_SYNC_LIMIT, { limit: 1, windowMs: SYNC_INTERVAL_MIN_MINUTES * MIN });
  assert.match(providerSyncLimitedMessage(30 * MIN), /最多 1 次/);
  assert.match(providerSyncLimitedMessage(30 * MIN), /30 分钟后再试/);
});

test('限流走 rateLimit.ts 的 persistentRateLimit,**没有第二套计数**;超了回 429 + 人话', () => {
  const src = code(read('src/app/api/platform/providers/sync/route.ts'));
  assert.match(src, /persistentRateLimit\(`provider-sync:\$\{provider\}`, PROVIDER_SYNC_LIMIT\.limit, PROVIDER_SYNC_LIMIT\.windowMs\)/,
    '没有用 persistentRateLimit(数据库计数)+ 这组常量 —— 进程内计数在第二台机器上阈值静默翻倍');
  assert.match(src, /providerSyncLimitedMessage\(rl\.retryAfterMs\), 429\)/, '超了要回 429 + 人话');
  assert.doesNotMatch(src, /[^t]rateLimit\(/, '不许用进程内 rateLimit(守卫 concurrencyHygiene 同一条口径)');
  assert.doesNotMatch(src, /Map|Set|count\s*\+\+/, '自己数了一套计数');
});

test('闸的顺序:开关那道排在限流**之前** —— 被「先把这家开起来」拒掉的那次一次出站都没有,不该占掉这一小时', () => {
  const src = code(read('src/app/api/platform/providers/sync/route.ts'));
  const gate = src.indexOf('assertCatalogSyncAllowed(provider)');
  const limit = src.indexOf('persistentRateLimit(');
  assert.ok(gate >= 0, '路由没有先过那几道闸');
  assert.ok(limit >= 0);
  assert.ok(gate < limit, '限流排在开关判定之前 —— 运营被拒一次之后,开了开关也要等一小时才点得动');
});

test('**按登记表调,不给每家写一遍**:操作层里没有任何按厂商名的分支', () => {
  const fn = regionFrom(read('src/lib/providerConsole.ts'), 'export async function assertCatalogSyncAllowed', '\n}', 'assertCatalogSyncAllowed');
  assert.match(fn, /adapterOf\(provider\)/, '没有按登记表取适配器');
  assert.doesNotMatch(fn, /'elitehubz'|'cryptogame'/, '出现了按厂商名的分支 —— 接第四家时它不会红,只会静默少一家');
  const run = regionFrom(read('src/lib/providerConsole.ts'), 'export async function syncProviderCatalog', '\n}', 'syncProviderCatalog');
  assert.doesNotMatch(run, /'elitehubz'|'cryptogame'/, '同步动作里出现了按厂商名的分支');
});

test('**没有目录同步的家不渲染按钮**:构造一个假的 null 家,判据必须回 false(不是渲染了点不动)', () => {
  const fake = 'e2e_no_catalog_sync';
  assert.equal(PROVIDER_CAPS[fake], undefined);
  assert.equal(hasCatalogSync(fake), false, '一个压根没有目录同步的家被判成「可以立即同步」');
  // 页面那一侧读的是同一件事(纯表 `PROVIDER_CAPS.catalogSync`),两边键集由 providerRegistry 守卫钉着相等
  assert.equal(PROVIDER_CAPS.elitehubz.catalogSync, 'syncEliteHubzCatalog');
  const ui = code(read('src/app/platform/providers/ProvidersClient.tsx'));
  assert.match(ui, /PROVIDER_CAPS\[card\.provider\]\?\.catalogSync \? CATALOG_SYNC\[card\.provider\] : undefined/,
    '页面不是按登记表判有没有目录同步');
  assert.match(ui, /\{syncMeta && \(/, '按钮不是「没有就不渲染」—— 渲染了点不动是被点名的反模式');
});

test('供应商开不了新局时,「立即同步」被拒且说清是哪一档(与拨测行同一份词);两个方向各一条', async () => {
  reset();
  // 关着
  seed('elitehubz', EH_FULL, false, 'maintenance');
  await assert.rejects(() => syncProviderCatalog('elitehubz', 'op@x'), (e: unknown) => {
    assert.ok(isDomainError(e));
    assert.match((e as Error).message, /后台连接开关已关闭/, '拒绝的理由不是与拨测行同一句话');
    return true;
  });
  // 缺必填项
  reset();
  seed('elitehubz', { apiUrl: 'https://eh.example' }, true);
  await assert.rejects(() => syncProviderCatalog('elitehubz', 'op@x'), (e: unknown) => {
    assert.match((e as Error).message, /凭据未配齐/, '缺必填项时说的不是「去补凭据」');
    return true;
  });
});

test('结果要看得见:计数摊得出来(对象 / 裸数字 / 认不出来 三种形状各一条)', () => {
  const eh = syncCounts({ total: 3366, upserted: 3326, delisted: 7, coversUpdated: 12, coversSkipped: 0, notANumber: 'x' });
  assert.equal(eh.find((c) => c.key === 'total')?.value, 3366);
  assert.equal(eh.find((c) => c.key === 'total')?.label, SYNC_COUNT_LABELS.total, '没有翻成人话');
  assert.equal(eh.find((c) => c.key === 'delisted')?.value, 7);
  assert.ok(!eh.some((c) => c.key === 'notANumber'), '非数字字段混进了计数');
  // 认不出的键**照样显示**(用原字段名)—— 藏起来才是「看起来成功了」
  assert.equal(syncCounts({ brandNewCounter: 5 })[0].label, 'brandNewCounter');
  // cryptogame 的同步返回的是一个裸数字
  assert.deepEqual(syncCounts(12), [{ key: 'seedAligned', label: SYNC_COUNT_LABELS.seedAligned, value: 12 }]);
  assert.deepEqual(syncCounts(null), []);
  assert.deepEqual(syncCounts('done'), []);
});

test('页面把计数逐项渲出来,不是只报「成功」(同步 0 款与同步 3366 款不能长得一样)', () => {
  const ui = code(read('src/app/platform/providers/ProvidersClient.tsx'));
  assert.match(ui, /sync\.counts\.map\(/, '页面没有逐项渲染计数');
  assert.match(ui, /sync\.counts\.length > 0 \? \(/, '认不出计数时没有兜底显示原始返回');
  assert.match(ui, /最近一次同步/, '结果没有落在卡片上(只有一条会消失的 toast 的话,运营回头看不到)');
});

// ── 六、追加第三件:EliteHubz 启动通道那张卡要读连接开关 ──────────────────────
//
// 2026-09-05 PO 验收当场发现:供应商被关闭时这张卡照样写「运行中 · 通道:真钱 · 近 24h 启动 3 次」,
// 而玩家一局都开不了;旁边那张拨测卡同时写着「未拨测:后台连接开关已关闭」。**两张卡讲同一家。**

const CHANNEL_BASE = { configured: true, channel: 'real' as const, launches: 3, callbacks: 0, disabledReason: null };

test('第三件(方向一):供应商**关着** → 中性档 + 写明「后台连接开关已关闭(原因:…)」,不是「运行中」', () => {
  const v = ehChannelVerdict({ ...CHANNEL_BASE, state: 'disabled', disabledReason: 'maintenance' });
  assert.equal(v.status, 'na', `关着却报 ${v.status} —— 与旁边那张拨测卡自相矛盾`);
  assert.match(v.detail, /后台连接开关已关闭/, '没写为什么');
  assert.match(v.detail, /原因:上游维护/,
    '没带上关闭原因、或没翻成人话 —— 打出枚举键(maintenance)运营看不懂,而它恰好也能匹配「原因:」');
  assert.match(v.detail, /开不了/, '没说清此刻玩家的处境');
  // 那两个数是**历史**,关着也照常给出:运营正需要它们查「关之前有没有人在玩」
  assert.match(v.detail, /近 24h 启动 3 次/, '关着就把启动数藏起来了');
  assert.match(v.detail, /钱包回调 0 笔/, '关着就把回调数藏起来了');
});

test('第三件(方向二):供应商**开着** → 运行中 + 通道 + 两个数(别把这张卡改成永远中性)', () => {
  const v = ehChannelVerdict({ ...CHANNEL_BASE, state: 'enabled' });
  assert.equal(v.status, 'up', '开着却不报运行中 —— 这张卡从此什么都不说了');
  assert.match(v.detail, /通道:真钱/);
  assert.match(v.detail, /近 24h 启动 3 次 · 钱包回调 0 笔/);
});

test('第三件:三种开不了新局的原因各说各的话;未接入仍然是「未接入」那一句', () => {
  const d = (state: 'disabled' | 'unconfigured' | 'forced-off') =>
    ehChannelVerdict({ ...CHANNEL_BASE, state }).detail;
  assert.match(d('disabled'), /开关/);
  assert.match(d('unconfigured'), /凭据未配齐/);
  assert.match(d('forced-off'), /PROVIDER_FORCE_OFF/);
  assert.notEqual(d('disabled'), d('unconfigured'));
  const na = ehChannelVerdict({ ...CHANNEL_BASE, configured: false, state: 'unconfigured' });
  assert.equal(na.status, 'na');
  assert.match(na.detail, /未接入/);
});

test('第三件:**任何组合都不许黄、不许红**(四态 × 两通道 × 读不到数,逐个跑)', () => {
  for (const state of ['enabled', 'disabled', 'unconfigured', 'forced-off'] as const) {
    for (const channel of ['real', 'demo'] as const) {
      for (const configured of [true, false]) {
        const v = ehChannelVerdict({ state, channel, configured, disabledReason: null, launches: null, callbacks: null });
        assert.ok(v.status === 'up' || v.status === 'na',
          `${state}/${channel}/configured=${configured} 报了 ${v.status} —— 服务卡的 warn 文案是给心跳写的「延迟」,套到通道上是自相矛盾的话`);
      }
    }
  }
});

// ── 夹具 ────────────────────────────────────────────────────────────────────
//
// **直接往假库塞行,不走写入口** —— 本文件 import 了 `scheduler.ts`,它的引用链上有模块在
// 加载时就把**真的**目录缓存面注册进去了,而写入口在事务里会 bump 那个面(打到真 prisma 上,
// 报「Cannot read properties of undefined (reading 'upsert')」)。写入口那一侧的行为
// (保存时校验下限)在 `test/providerConsole.test.ts` 里验,那个文件不引调度器。

type AuditArgs = Parameters<typeof writeAudit>[0];
let db = new FakeDb();

const EH_FULL = { apiUrl: 'https://eh.example', siteCode: 'SITE1', apiKey: 'eh-plain-secret-XYZ', currency: 'USD' };
const CG_FULL = { apiBase: 'https://cg.example', operatorId: 'op1', secretKey: 'cg-plain-secret', currency: 'USD' };

const ENC_KEY = 'unit-test-sync-interval-key';

/** 塞一行:密钥项要按真实形状加密(取值层会解密,塞明文会变成 readError → 取值全空)。 */
function seed(provider: string, plain: Record<string, string>, enabled: boolean, disabledReason: string | null = null): void {
  const key = deriveKey(ENC_KEY);
  const config: Record<string, unknown> = {};
  for (const f of PROVIDER_FIELDS[provider]) {
    const v = plain[f.key];
    if (v !== undefined && v !== '') config[f.key] = f.secret ? encryptWith(key, v) : v;
  }
  db.rows.set(provider, {
    provider, enabled, config: config as never, disabledReason, configSource: 'admin',
    lastCheckAt: null, lastCheckOk: null, lastCheckDetail: null,
    updatedAt: new Date('2026-09-05T00:00:00Z'), updatedBy: 'unit-test',
  });
  _clearProviderIntegrationCacheForTest();
}

const ENV_KEYS = ['PROVIDER_FORCE_OFF', 'CUSTODY_ENC_KEY'];
const savedEnv: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
test.after(() => {
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  _setProviderIntegrationDepsForTest(null);
  _clearProviderIntegrationCacheForTest();
});

function reset() {
  delete process.env.PROVIDER_FORCE_OFF;
  process.env.CUSTODY_ENC_KEY = ENC_KEY;
  db = new FakeDb();
  _clearProviderIntegrationCacheForTest();
  _setProviderIntegrationDepsForTest({ db, audit: async (_a: AuditArgs) => {}, now: () => 1_700_000_000_000 });
}
