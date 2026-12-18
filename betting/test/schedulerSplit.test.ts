import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 批六第二段 §3.2(调度器拆分)的接线守卫。
// 行为(慢告警旁路 / 租约不双跑 / outcome 真结局)由 e2e-scheduler-split.ts 真跑;
// 这里钉的是**接线** —— 函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。

const WATCH = 'src/app/api/internal/watch/route.ts';
const JOBS_ROUTE = 'src/app/api/internal/jobs/route.ts';
const WORKER = 'scripts/worker.mjs'; // 2026-09-12 由 watch-chain.mjs 改名(PO 定)
const HEALTH = 'src/lib/serviceHealth.ts';

test('watch 入口不再跑定时任务 —— 拆分的正方向(慢任务不能再冻住充值入账)', () => {
  const lines = readFileSync(WATCH, 'utf8').split('\n');
  const bad = lines.filter((l) => !l.trimStart().startsWith('//') && l.includes('runDueJobs'));
  assert.deepEqual(bad, [], 'watch 路由里又出现了 runDueJobs 调用 —— 拆分被悄悄合了回去');
});

test('jobs 入口真的在跑任务,且心跳独立(jobs:lastTick,不复用 watch:lastTick)', () => {
  // 心跳共用的形态:任务循环挂了而扫链活着 → 服务状况页恒绿。
  const src = readFileSync(JOBS_ROUTE, 'utf8');
  assert.match(src, /await runDueJobs\(\)/, 'jobs 路由没有调 runDueJobs —— 任务没有任何入口在跑');
  assert.match(src, /key: 'jobs:lastTick'/, 'jobs 路由没写自己的心跳');
  assert.doesNotMatch(src, /'watch:lastTick'/, 'jobs 路由碰了 watch 的心跳 —— 两条循环的死活要分开回答');
});

test('worker 是两条独立循环,各调各的入口', () => {
  // 一条断言盖两个落点会「删掉一个照样绿」(纪律 ②⁷)—— 两个入口各钉一条。
  const src = readFileSync(WORKER, 'utf8');
  assert.match(src, /loop\('watch', '\/api\/internal\/watch'/, '扫链循环不在了');
  assert.match(src, /loop\('jobs', '\/api\/internal\/jobs'/, '任务循环不在了 —— 全部定时任务静默停摆');
});

test('worker 的 fetch 有超时 + 固定节奏(睡 间隔−耗时,不是跑完再睡整段)', () => {
  const src = readFileSync(WORKER, 'utf8');
  assert.match(src, /AbortSignal\.timeout\(/, 'fetch 没有超时 —— 一次挂起的请求会把整条循环永远吊死');
  assert.match(src, /Math\.max\(0, intervalMs - \(Date\.now\(\) - started\)\)/, '不是固定节奏 —— 一次慢请求会让扫链间隔整体漂移');
});

test('服务状况页两个视图都渲染任务循环心跳行(整条循环挂掉要有自己的信号)', () => {
  const src = readFileSync(HEALTH, 'utf8');
  assert.match(src, /heartbeat\('jobs:lastTick'\)/, 'jobsLoopService 没在读 jobs 心跳');
  // 两个视图各钉一条,不合并(删掉一个视图的行,另一个撑着照样绿 —— 纪律 ②⁷)。
  //
  // ⚠️ **勘误(2026-09-12):租户那一半此前是假绿的,而这条守卫的名字声称两个视图都有。**
  // 原来租户侧只断言「`jobsLoopService()` 这个调用出现过」,而**调用结果被
  // `const services = all.filter((s) => s.scope === 'tenant')` 那道过滤挡掉了** ——
  // 中心托管下这张卡的 scope 是 'platform'。于是:平台 worker 停了一整天、玩家返水一分没计提,
  // 租户打开自己的后台**看到的全是绿的**,而这条守卫从写下那天起一直是绿的。
  // 两边钉法的不对称本身就是信号:平台侧多钉了一条「它真的进了服务数组」,租户侧没有对应的那条
  // (纪律 ②⁷ 的标准形态 —— 同一件事在两处,只钉了一处)。现在两边都钉「真的进了数组」。
  const tenantView = src.slice(src.indexOf('export async function tenantServiceHealth'), src.indexOf('export async function platformServiceHealth'));
  assert.ok(tenantView.length > 200, 'tenantServiceHealth 函数没找到 —— 守卫锚点丢了');
  assert.match(tenantView, /jobsLoopService\('tenant'\)/, '租户视图没取任务循环行');
  assert.match(tenantView, /services\.push\(jobsLoop\)/,
    '租户视图取了但没放进 services —— 被 scope 过滤挡掉的话,租户后台在 worker 停摆时全绿(2026-09-12 实撞)');
  const platformView = src.slice(src.indexOf('export async function platformServiceHealth'));
  assert.ok(platformView.length > 200, 'platformServiceHealth 函数没找到 —— 守卫锚点丢了');
  assert.match(platformView, /jobsLoopService\('platform'\)/, '平台视图没取任务循环行');
  assert.match(platformView, /platform: \[[^\]]*\bjobsLoop\b/, '平台视图的服务数组里没有 jobsLoop');
});

test('E2E/bench 清理:删事件行的脚本必须同时删投递行(否则孤儿堵死投递队列)', () => {
  // 2026-08-25 实撞:e2e-settle-batch 一轮留下 609 条孤儿投递行(203 事件 × 3 订阅者),
  // 占住 dispatchPendingBatch 的队头(take 200,老的先跑),把 cryptogame E2E 自己的
  // 投递行饿在队尾 —— 返水断言拿到空数组。生产没有这个问题(没人删事件行),
  // 这是**测试库卫生**:谁删 AnalyticsEvent,谁就要把指向它的 EventDispatch 一起删掉。
  const { readdirSync } = require('node:fs') as typeof import('node:fs');
  const files = readdirSync('scripts').filter((f) => f.endsWith('.ts'));
  assert.ok(files.length > 30, `scripts 下只扫到 ${files.length} 个文件 —— 扫描面可能塌了`);
  const bad: string[] = [];
  let scanned = 0;
  for (const f of files) {
    const src = readFileSync(`scripts/${f}`, 'utf8');
    const deletesEvents = /analyticsEvent\.deleteMany|'analyticsEvent'/.test(src);
    if (!deletesEvents) continue;
    scanned += 1;
    if (!/eventDispatch/.test(src)) bad.push(`scripts/${f}`);
  }
  assert.ok(scanned >= 10, `只有 ${scanned} 个脚本在删事件行 —— 前置断言:扫描面不该这么小`);
  assert.deepEqual(bad, [], '这些脚本删了 AnalyticsEvent 却没删 EventDispatch —— 每一轮都会给投递队列留孤儿');
});
