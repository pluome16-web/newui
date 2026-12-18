// 调度器慢任务旁路信号 + 运行中租约 E2E(betting_test 专用)。批六第二段 §3.2。
//
// ── 这条用例守的是什么 ────────────────────────────────────────────────────
// 超时的语义是**只发告警**:不写 outcome、不释放租约(JS 里超时不等于取消,
// Promise.race 之后底层任务还在跑;写假 outcome 会与真完成的写回打架,提前放
// 租约会让下一轮双跑)。这三条全是「源码 grep 证明不了」的行为 —— 必须用一条
// **真的慢**的任务跑出来看:告警在任务结束前就到、outcome 在结束前不存在、
// 运行中另一轮抢不走、结束后 outcome 是真结局。
//
// 与 e2e-ops-alert 同一手法:fetch 换记账桩(不打真实外网),告警内容可断言。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-scheduler-split.ts

const sentPosts: Array<Record<string, unknown>> = [];
globalThis.fetch = (async (_url: string, init?: RequestInit) => {
  sentPosts.push(JSON.parse(String(init?.body ?? '{}')));
  return new Response('ok', { status: 200 });
}) as typeof fetch;
process.env.OPS_ALERT_WEBHOOK = 'https://hooks.example.com/services/scheduler-split-e2e';
process.env.OPS_ALERT_FORMAT = 'json';

// ⑤ 出站分流要给假的供应商配置一把加密钥(假行里的密钥字段是密文)。真实例的钥由 .env 提供,
// 这里不依赖它 —— 本脚本不碰真实的 ProviderIntegration 行。
process.env.CUSTODY_ENC_KEY ??= 'e2e-scheduler-split-enc-key';

import { Prisma, type ProviderIntegration as IntegrationRow } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { runDueJobs, type Job } from '../src/lib/scheduler';
import {
  type IntegrationDb, _setProviderIntegrationDepsForTest, _clearProviderIntegrationCacheForTest,
} from '../src/lib/providerIntegration';
import { PROVIDER_FIELDS, CATALOG_SYNC, SYNC_INTERVAL_FIELD, SYNC_INTERVAL_MIN_MINUTES } from '../src/lib/providerIntegrationSpec';
import { classifyCron, PROVIDER_SKIPPED } from '../src/lib/cronSpec';
import { deriveKey, encryptWith } from '../src/lib/secretBoxSpec';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/** ⑤ 用的内存假库:只读(本用例不走写入口)。与 test/providerIntegration.test.ts 的 FakeDb 同形、取最小集。 */
class FakeIntegrationDb implements IntegrationDb {
  rows = new Map<string, IntegrationRow>();
  providerIntegration = {
    findUnique: async ({ where }: { where: { provider: string } }) => this.rows.get(where.provider) ?? null,
    create: async ({ data }: { data: Prisma.ProviderIntegrationCreateInput }): Promise<IntegrationRow> => {
      const r: IntegrationRow = {
        provider: data.provider, enabled: data.enabled ?? false, config: (data.config ?? {}) as Prisma.JsonValue,
        disabledReason: data.disabledReason ?? null, configSource: data.configSource ?? 'admin',
        lastCheckAt: null, lastCheckOk: null, lastCheckDetail: null, updatedAt: new Date(), updatedBy: null,
      };
      this.rows.set(r.provider, r);
      return r;
    },
  };
  async $transaction<T>(): Promise<T> { throw new Error('⑤ 不走写入口'); }
}

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slowPosts = (key: string) => sentPosts.filter((p) => p.key === `cron-slow:${key}`);

// ⑤ 用的是**真实任务 key**(分类表按 key 查,假 key 查不到 = 默认继续跑),run 换成计数桩。
// 这三行在 betting_test 里被删掉是无害的:真调度器下一轮会当首跑重建。
const OUTBOUND_KEYS = ['cryptogame-game-sync', 'cryptogame-daily-statement', 'elitehubz-catalog-sync'];
const KEYS = ['e2e-split-slow', 'e2e-split-fast', 'e2e-split-throw', 'e2e-split-lease', ...OUTBOUND_KEYS];
async function cleanup() {
  await prisma.systemState.deleteMany({ where: { key: { in: KEYS.flatMap((k) => [`cron:${k}`, `opsalert:cron-slow:${k}`, `opsalert:cron:${k}`]) } } });
}
async function stateOf(key: string): Promise<string | null> {
  const row = await prisma.systemState.findUnique({ where: { key: `cron:${key}` }, select: { value: true } });
  return row?.value ?? null;
}

async function main() {
  await cleanup();
  try {
    // ── ① 慢任务全生命周期:告警先到 · outcome 后到 · 租约挡住并发 ──────────
    const slowJob: Job = {
      key: 'e2e-split-slow', name: 'E2E 慢任务', intervalMs: 60_000, slowMs: 300,
      run: async () => { await sleep(1500); return { didWork: true }; },
    };
    const p = runDueJobs(new Date(), [slowJob]);
    await sleep(800); // 此刻:慢告警(300ms)已该响,任务(1500ms)还没跑完
    check('①任务还在跑时,慢告警已发出(旁路信号,不等任务结束)',
      slowPosts('e2e-split-slow').some((x) => String(x.title ?? x.text ?? '').includes('异常慢')),
      `已捕获 ${sentPosts.length} 条`);
    check('①任务还在跑时,outcome **没有**被写(超时不伪造结局)', await stateOf('e2e-split-slow') === 'running');

    // 把行龄调到「已到期但租约未过期」—— 这正是双跑风险的窗口:
    // 没有租约判定的话,这一轮会把还在跑的任务再跑一遍。
    // ⚠️ 时区:**不能用裸 SQL 的 `now() - interval`**(2026-08-31 实测这台库漂 480 分钟)。
    // `updatedAt` 是无时区列,`now()` 存的是会话本地钟面(Asia/Kuala_Lumpur),而被测代码
    // 用 JS 的 Date 比较 —— 差整整 8 小时。改用 Prisma 写,它的时区序列化才是对的。
    await prisma.systemState.updateMany({
      where: { key: 'cron:e2e-split-slow' },
      data: { updatedAt: new Date(Date.now() - 2 * 60_000) },
    });
    const second = await runDueJobs(new Date(), [slowJob]);
    check('①运行中(租约内)另一轮抢不走 —— 不会双跑', second[0]?.ran === false);

    await p;
    const finalRaw = await stateOf('e2e-split-slow');
    let final: { ok?: boolean; elapsedMs?: number } = {};
    try { final = JSON.parse(finalRaw ?? '{}'); } catch { /* 断言在下面红 */ }
    check('①任务真完成后,outcome 是真结局(ok:true + 实测耗时)',
      final.ok === true && typeof final.elapsedMs === 'number' && final.elapsedMs >= 1400,
      finalRaw ?? 'null');
    check('①任务结束后发了「已恢复」', slowPosts('e2e-split-slow').some((x) => String(x.severity) === 'resolved'));

    // ── ② 快任务不许响(正常的不许黄,同 cronDegraded 的判据)────────────────
    const fastJob: Job = {
      key: 'e2e-split-fast', name: 'E2E 快任务', intervalMs: 60_000, slowMs: 500,
      run: async () => ({ quick: true }),
    };
    await runDueJobs(new Date(), [fastJob]);
    await sleep(700); // 若计时器没被 clearTimeout,这里它已经晚点开火了
    check('②快任务不触发慢告警(结束时计时器被拆掉)', slowPosts('e2e-split-fast').length === 0,
      `捕获了 ${slowPosts('e2e-split-fast').length} 条`);

    // ── ③ 抛错的任务:outcome 记录失败与耗时,不发慢告警 ────────────────────
    const throwJob: Job = {
      key: 'e2e-split-throw', name: 'E2E 抛错任务', intervalMs: 60_000, slowMs: 500,
      run: async () => { throw new Error('e2e-boom'); },
    };
    await runDueJobs(new Date(), [throwJob]);
    let threw: { ok?: boolean; error?: string; elapsedMs?: number } = {};
    try { threw = JSON.parse(await stateOf('e2e-split-throw') ?? '{}'); } catch { /* 断言在下面红 */ }
    check('③抛错任务的 outcome:ok:false + 错误原文 + 实测耗时',
      threw.ok === false && threw.error === 'e2e-boom' && typeof threw.elapsedMs === 'number');
    await sleep(700);
    check('③抛错(快)任务不触发慢告警', slowPosts('e2e-split-throw').length === 0);

    // ── ④ 租约过期后可重认领(持有进程崩了不能永久卡死这条任务)────────────
    await prisma.systemState.create({ data: { key: 'cron:e2e-split-lease', value: 'running' } });
    await prisma.systemState.updateMany({
      where: { key: 'cron:e2e-split-lease' },
      data: { updatedAt: new Date(Date.now() - 61 * 60_000) },
    });
    let reclaimed = false;
    const leaseJob: Job = {
      key: 'e2e-split-lease', name: 'E2E 租约任务', intervalMs: 60_000,
      run: async () => { reclaimed = true; return {}; },
    };
    const fourth = await runDueJobs(new Date(), [leaseJob]);
    check('④租约过期(61 分钟)后本轮重认领成功 —— 崩溃自愈路径', fourth[0]?.ran === true && reclaimed);

    // ── ⑤ 供应商出站分流(task-05):玩法侧关闭即跳过 · 结清侧照跑 · 开关开了下一轮补跑 ──
    //
    // 供应商配置换成内存假库(与 test/providerIntegration.test.ts 同一手法),**不碰 betting_test 里
    // 真实的 ProviderIntegration 行**;任务表(SystemState)走真库 —— 认领 / 跳过 / 唤醒那三条 SQL
    // 正是源码 grep 证明不了的东西(纪律 ②⁗)。分类与接线的守卫在 test/schedulerOutbound.test.ts。
    await outboundGateCases();
    // ── ⑥ 同步周期可配(task-20):**真库里按配置的周期认领**,不是仍按代码常量 ──
    await syncIntervalCases();
  } finally {
    await cleanup();
  }
  console.log(failedCount ? `\n调度器拆分 E2E:${failedCount} 条失败\n` : '\n调度器拆分 E2E:全部通过\n');
}

async function outboundGateCases() {
  const encKey = deriveKey(process.env.CUSTODY_ENC_KEY!);
  const fake = new FakeIntegrationDb();
  const seed = (provider: string, plain: Record<string, string>, enabled: boolean) => {
    const config: Record<string, unknown> = {};
    for (const f of PROVIDER_FIELDS[provider]) { const v = plain[f.key]; if (v) config[f.key] = f.secret ? encryptWith(encKey, v) : v; }
    fake.rows.set(provider, {
      provider, enabled, config: config as Prisma.JsonValue, disabledReason: null, configSource: 'admin',
      lastCheckAt: null, lastCheckOk: null, lastCheckDetail: null, updatedAt: new Date(), updatedBy: 'e2e',
    });
  };
  // cryptogame 配齐、**关着**;elitehubz 开着但**缺签名密钥** → 四态是「未配置」,同样开不了新局。
  seed('cryptogame', { apiBase: 'https://cg.e2e', operatorId: 'op', secretKey: 'cg-secret', currency: 'USD' }, false);
  seed('elitehubz', { apiUrl: 'https://eh.e2e', siteCode: 'S1', currency: 'MYR' }, true);

  const savedForceOff = process.env.PROVIDER_FORCE_OFF;
  delete process.env.PROVIDER_FORCE_OFF;
  _setProviderIntegrationDepsForTest({ db: fake, audit: async () => {}, now: () => Date.now() });
  _clearProviderIntegrationCacheForTest();

  let syncRuns = 0; let statementRuns = 0; let ehRuns = 0;
  const gameSync: Job = { key: 'cryptogame-game-sync', name: 'E2E 目录同步桩', provider: 'cryptogame', intervalMs: 10 * 60_000, run: async () => { syncRuns++; return { synced: true }; } };
  const statement: Job = { key: 'cryptogame-daily-statement', name: 'E2E 日对账桩', provider: 'cryptogame', intervalMs: 60 * 60_000, run: async () => { statementRuns++; return { scanned: 0, failed: 0, unresolvable: 0 }; } };
  const ehSync: Job = { key: 'elitehubz-catalog-sync', name: 'E2E EH 目录桩', provider: 'elitehubz', intervalMs: 24 * 60 * 60_000, run: async () => { ehRuns++; return { synced: true }; } };
  const outcomeOf = async (key: string) => {
    const row = await prisma.systemState.findUnique({ where: { key: `cron:${key}` } });
    let parsed: { ok?: boolean; skipped?: string; degraded?: string; summary?: Record<string, unknown> } = {};
    try { parsed = JSON.parse(row?.value ?? '{}'); } catch { /* 断言在下面红 */ }
    return { row, parsed };
  };
  const alertsFor = (key: string) => sentPosts.filter((p) => p.key === `cron:${key}`);

  try {
    // a. 关着的供应商:玩法侧跳过、结清侧照跑、未配齐的也跳过
    const t1 = await runDueJobs(new Date(), [gameSync, statement, ehSync]);
    check('⑤关闭的供应商:玩法侧(目录同步)认领了但**跳过**,run 没被调',
      t1[0]?.ran === true && t1[0]?.skipped === PROVIDER_SKIPPED && syncRuns === 0, JSON.stringify(t1[0]));
    check('⑤关闭的供应商:结清侧(日对账)**照常跑**,连开关都不影响它',
      t1[1]?.ran === true && t1[1]?.skipped === undefined && statementRuns === 1, JSON.stringify(t1[1]));
    check('⑤未配齐的供应商(EliteHubz 缺签名密钥):玩法侧同样跳过',
      t1[2]?.skipped === PROVIDER_SKIPPED && ehRuns === 0, JSON.stringify(t1[2]));
    const a1 = await outcomeOf('cryptogame-game-sync');
    check('⑤跳过的 outcome 是中性的:ok:true + skipped + 哪家哪态,**没有 degraded**',
      a1.parsed.ok === true && a1.parsed.skipped === PROVIDER_SKIPPED && a1.parsed.summary?.provider === 'cryptogame'
        && a1.parsed.summary?.state === 'disabled' && a1.parsed.degraded === undefined, a1.row?.value ?? 'null');
    const v1 = a1.row ? classifyCron(a1.row, gameSync.intervalMs, Date.now()) : null;
    check('⑤服务状况页把它渲成灰色「未启用」(na),不是黄', v1?.status === 'na' && v1?.degraded === null, v1?.detail ?? 'null');
    const eh1 = await outcomeOf('elitehubz-catalog-sync');
    check('⑤未配齐那条的 outcome 写的是 unconfigured(运营据此知道该去补凭据,不是去点开关)',
      eh1.parsed.summary?.state === 'unconfigured', eh1.row?.value ?? 'null');
    check('⑤跳过**不向告警通道报「没干成」**(只报正常/恢复)',
      alertsFor('cryptogame-game-sync').every((p) => String(p.severity) === 'resolved'), `${alertsFor('cryptogame-game-sync').length} 条`);

    // b. 仍关着:按间隔来,不每轮认领
    const t2 = await runDueJobs(new Date(), [gameSync]);
    check('⑤仍关闭:间隔未到**不再认领**(不会每 15 秒写一次库)', t2[0]?.ran === false, JSON.stringify(t2[0]));

    // c. 开关开启:间隔未到也立刻补跑一次
    fake.rows.get('cryptogame')!.enabled = true;
    _clearProviderIntegrationCacheForTest(); // 模拟别的实例改了库、本实例 TTL 到期重读
    const t3 = await runDueJobs(new Date(), [gameSync]);
    check('⑤开关开启 → **间隔未到也立刻补跑一次**(目录当轮就同步,不等下一个 24 小时周期)',
      t3[0]?.ran === true && t3[0]?.skipped === undefined && syncRuns === 1, JSON.stringify(t3[0]));
    const a3 = await outcomeOf('cryptogame-game-sync');
    check('⑤补跑后的 outcome 是真结局,skipped 标记消失',
      a3.parsed.ok === true && a3.parsed.skipped === undefined && a3.parsed.summary?.synced === true, a3.row?.value ?? 'null');

    // d. 开着且刚跑过:不再被唤醒
    const t4 = await runDueJobs(new Date(), [gameSync]);
    check('⑤开着且刚跑过 → 不再唤醒(唤醒只认「上一轮因关闭而跳过」)', t4[0]?.ran === false && syncRuns === 1, JSON.stringify(t4[0]));

    // e. 服务器总闸:后台开着也停玩法侧;结清侧照跑
    process.env.PROVIDER_FORCE_OFF = 'cryptogame';
    _clearProviderIntegrationCacheForTest();
    await prisma.systemState.updateMany({ where: { key: 'cron:cryptogame-game-sync' }, data: { updatedAt: new Date(Date.now() - 2 * gameSync.intervalMs) } });
    await prisma.systemState.updateMany({ where: { key: 'cron:cryptogame-daily-statement' }, data: { updatedAt: new Date(Date.now() - 2 * statement.intervalMs) } });
    const t5 = await runDueJobs(new Date(), [gameSync, statement]);
    const a5 = await outcomeOf('cryptogame-game-sync');
    check('⑤服务器总闸命中:后台开着也停玩法侧,outcome 写明 forced-off;结清侧照跑',
      t5[0]?.skipped === PROVIDER_SKIPPED && syncRuns === 1 && a5.parsed.summary?.state === 'forced-off'
        && t5[1]?.ran === true && statementRuns === 2, `${JSON.stringify(t5)} / ${a5.row?.value ?? 'null'}`);
  } finally {
    if (savedForceOff === undefined) delete process.env.PROVIDER_FORCE_OFF; else process.env.PROVIDER_FORCE_OFF = savedForceOff;
    _setProviderIntegrationDepsForTest(null);
    _clearProviderIntegrationCacheForTest();
  }
}


/**
 * ⑥ 同步周期可配(task-20)。
 *
 * 这一组要回答的不是「字段存下来了没有」(那是单测的事),而是
 * **「调度器真的按配置的周期认领了吗」** —— 那条 SQL 在 `claim` 里,源码 grep 与内存假库都证明不了它。
 *
 * 判据取的是能一眼分出真假的那个形态:EliteHubz 代码默认 24 小时,配成 2 小时之后
 * 把上一轮的时间推到 **150 分钟前** —— 按 2 小时该认领,按 24 小时不该。两边只有一个成立。
 */
async function syncIntervalCases(): Promise<void> {
  const key = CATALOG_SYNC.elitehubz.jobKey;
  const defaultMs = CATALOG_SYNC.elitehubz.defaultMs;
  const encKey = deriveKey(process.env.CUSTODY_ENC_KEY!);
  const fake = new FakeIntegrationDb();
  const seed = (plain: Record<string, string>) => {
    const config: Record<string, unknown> = {};
    for (const f of PROVIDER_FIELDS.elitehubz) { const v = plain[f.key]; if (v) config[f.key] = f.secret ? encryptWith(encKey, v) : v; }
    fake.rows.set('elitehubz', {
      provider: 'elitehubz', enabled: true, config: config as Prisma.JsonValue, disabledReason: null, configSource: 'admin',
      lastCheckAt: null, lastCheckOk: null, lastCheckDetail: null, updatedAt: new Date(), updatedBy: 'e2e',
    });
    _clearProviderIntegrationCacheForTest();
  };
  const EH = { apiUrl: 'https://eh.e2e', siteCode: 'S1', apiKey: 'eh-secret', currency: 'MYR' };

  const savedForceOff = process.env.PROVIDER_FORCE_OFF;
  delete process.env.PROVIDER_FORCE_OFF;
  _setProviderIntegrationDepsForTest({ db: fake, audit: async () => {}, now: () => Date.now() });

  let runs = 0;
  const job: Job = {
    key, name: 'E2E EH 目录桩(周期可配)', provider: 'elitehubz', intervalMs: defaultMs,
    // 跑完写的是真结局(不含跳过标记),下一轮的认领只取决于间隔 —— 不会被「开关补跑」那条唤醒
    run: async () => { runs++; return { synced: true }; },
  };
  /** 把上一轮的时间推到 N 分钟前(认领判据看的就是这一列)。 */
  const ageTo = async (minutes: number) => {
    await prisma.systemState.updateMany({ where: { key: `cron:${key}` }, data: { updatedAt: new Date(Date.now() - minutes * 60_000) } });
  };

  try {
    await prisma.systemState.deleteMany({ where: { key: `cron:${key}` } });

    // a. 没配周期 + 上一轮在 150 分钟前 → 按代码默认(24 小时)**不该认领**
    seed(EH);
    await runDueJobs(new Date(), [job]);            // 首跑建行
    const afterFirst = runs;
    await ageTo(150);
    const t1 = await runDueJobs(new Date(), [job]);
    check('⑥没配周期:上一轮在 150 分钟前,按代码默认(24 小时)**不认领**',
      t1[0]?.ran === false && runs === afterFirst, JSON.stringify(t1[0]));

    // b. 配成 2 小时 → 同一个 150 分钟前的行,**这次该认领**
    //    a 与 b 的差别**只有配置这一格**:b 绿而 a 也绿,才说明读的真是配置,不是「反正都认领」。
    seed({ ...EH, [SYNC_INTERVAL_FIELD]: '120' });
    await ageTo(150);
    const t2 = await runDueJobs(new Date(), [job]);
    check('⑥配成 2 小时:同一个 150 分钟前的行**当轮就认领并真的跑了**(证明调度器读的是配置,不是代码常量)',
      t2[0]?.ran === true && t2[0]?.skipped === undefined && runs === afterFirst + 1, JSON.stringify(t2[0]));

    // c. 仍是 2 小时,但上一轮只在 90 分钟前 → 不该认领(不是「配了就每轮都跑」)
    await ageTo(90);
    const t3 = await runDueJobs(new Date(), [job]);
    check('⑥配成 2 小时:上一轮在 90 分钟前**不认领**(周期真的生效,不是被无视)',
      t3[0]?.ran === false && runs === afterFirst + 1, JSON.stringify(t3[0]));

    // d. 清空配置 → 回到代码默认,150 分钟前又变成「不该认领」
    seed(EH);
    await ageTo(150);
    const t4 = await runDueJobs(new Date(), [job]);
    check('⑥清空配置:回到代码默认(24 小时),150 分钟前又不认领 —— 「没配 = 用默认值」在真库上成立',
      t4[0]?.ran === false && runs === afterFirst + 1, JSON.stringify(t4[0]));

    // e. 绕过后台直接写库的 10 分钟被夹到下限:20 分钟前不认领、70 分钟前认领
    seed({ ...EH, [SYNC_INTERVAL_FIELD]: '10' });
    await ageTo(20);
    const t5 = await runDueJobs(new Date(), [job]);
    await ageTo(SYNC_INTERVAL_MIN_MINUTES + 10);
    const t6 = await runDueJobs(new Date(), [job]);
    check(`⑥直接写库的 10 分钟被夹到下限 ${SYNC_INTERVAL_MIN_MINUTES} 分钟:20 分钟前不认领、${SYNC_INTERVAL_MIN_MINUTES + 10} 分钟前才认领`,
      t5[0]?.ran === false && t6[0]?.ran === true, `${JSON.stringify(t5[0])} / ${JSON.stringify(t6[0])}`);
  } finally {
    if (savedForceOff === undefined) delete process.env.PROVIDER_FORCE_OFF; else process.env.PROVIDER_FORCE_OFF = savedForceOff;
    _setProviderIntegrationDepsForTest(null);
    _clearProviderIntegrationCacheForTest();
    await prisma.systemState.deleteMany({ where: { key: `cron:${key}` } });
  }
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
