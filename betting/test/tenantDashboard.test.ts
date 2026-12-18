import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';

// 租户概览页(2026-08-11 重做)的**结构守卫**。口径类断言在 `dashboardSpec.test.ts`
// (那一层是纯函数,喂数据真跑);这里只钉「拆了会静默出错」的接线与形状。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const QUERY = 'src/lib/tenantDashboard.ts';
const VIEW = 'src/app/admin/TenantDashboardView.tsx';
const CSS = 'src/app/globals.css';
const PROTO = 'docs/prototypes/2026-08-11-tenant-dashboard.html';

// ── ① 原型必须在仓库里 ─────────────────────────────────────────────────────

test('**定稿原型必须进仓库** —— 留在临时目录 = 下一轮只能照注释猜(2026-08-09 连栽三轮的根因)', () => {
  assert.ok(existsSync(join(ROOT, PROTO)), `${PROTO} 不在仓库里`);
  const html = read(PROTO);
  // 残片也算不在:那次查清时仓库里躺着的是个 2597 字节、CSS 中途就断了的半截文件。
  assert.ok(html.length > 8000, `原型只有 ${html.length} 字节,像是残片而不是定稿`);
  assert.match(html, /<\/html>/, '原型文件不完整(没有收尾标签)');
});

// ── ② 骨架类名:钉**定义**,不钉子串 ───────────────────────────────────────

test('**原型骨架类必须在 globals.css 里有定义** —— 且按完整边界匹配(改名会红)', () => {
  const css = read(CSS);
  // 必须是**基础定义**:选择器就以这个类收尾(`.db-stat {` / `.db-stat, .x {`),
  // 不能只有修饰态(`.db-stat.hero {`)。
  //
  // ⚠️ 这条第一版写成 `\.db-stat(?![\w-])[^{]*\{`,**证伪时没红** ——
  // 把基类改名成 `.db-statX` 后,`.db-stat.hero {` 仍然命中那个正则,守卫照样绿,
  // 而页面上每个格子已经没有背景、边框和内边距了。
  // 与玩家端 `.au-hall` / `.au-hall-ic` 是同一个前缀坑,这次栽在自己新写的守卫上。
  for (const cls of ['db-strip', 'db-stat', 'db-delta', 'db-todo', 'db-feed', 'db-tag',
    'db-top', 'db-row2', 'db-row3', 'db-strip-bar', 'db-dot', 'db-hi',
    'db-chart-wrap', 'db-tip', 'db-gline', 'db-num', 'db-legend', 'db-online']) {
    assert.match(css, new RegExp(`\\.${cls}\\s*[,{]`),
      `globals.css 里没有 .${cls} 的**基础**定义 —— 页面会用一个没有样式的类名,渲染成裸文字且零报错`);
  }
});

test('**CSS 块头部必须留「原型类名 → 实现类名」映射表** —— 没有它,改原型时没人知道回改哪几个类', () => {
  const css = read(CSS);
  const block = regionFrom(css, '租户后台「概览」页(2026-08-11 重做)', '@layer components', '概览 CSS 块');
  assert.match(block, /原型类名\s*→\s*实现类名/, '映射表不见了');
  assert.match(block, new RegExp(PROTO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '映射表没指向原型文件');
});

// ── ③ 不许重算口径 ────────────────────────────────────────────────────────

test('**概览的每个数都调它所属功能的读侧,不自己重算** —— 重算的形态是「概览说 3 条,点进去看到 5 条」', () => {
  const src = read(QUERY);
  for (const [fn, why] of [
    ['netLossByUser', '玩家净输赢(三源口径的唯一权威)'],
    ['listPromoRuleBudgets', '活动停发中'],
    ['pendingCountFor', '待我审批'],
    ['tenantServiceHealth', '本租户服务健康 + 定时任务健康'],
    ['withdrawalConfig', '人工/自动打款模式'],
  ] as const) {
    assert.match(src, new RegExp(`\\b${fn}\\(`), `${why} 没走既有读侧 ${fn}()`);
  }
});

// 2026-09-18(T10,D-307)换读侧,**原则不变**:「概览不许重算口径,要调所属功能的读侧」。
// 原来这里钉的是「概览调 `cronHealth()`」—— 那是全平台的定时任务状态。D-307 之后「本租户该看到哪些定时任务」
// 按部署形态分(实例看全部 · 中心托管只看本租户那一行六合彩),而这件事的读侧是 `tenantServiceHealth` 返回的 `cron`
// —— 与服务状况页同一个取数源。继续钉 `cronHealth()` 的话,就是在要求概览读一个会把**别的租户**的滞留算进来的数:
// 中心托管下别的租户期次卡住,本租户概览也亮黄,点「服务状况 →」过去却看不到是哪一条(死胡同)。
test('**概览的定时任务那一格读 tenantServiceHealth 的 cron,不直接调全平台的 cronHealth()**', () => {
  const body = regionFrom(read(QUERY), 'async function buildHealth(', '\n}\n', '概览系统健康');
  const code = body.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.match(code, /const \{ services, cron \} = await tenantServiceHealth\(tenant\);/,
    '概览的定时任务没从 tenantServiceHealth 的返回值里取 —— 与服务状况页不是同一个取数源,「概览说 3 条、点进去看到 5 条」');
  assert.doesNotMatch(code, /\bcronHealth\(/,
    '概览又直接调了全平台的 cronHealth() —— 中心托管下别的租户的滞留会算进本租户的「N 条降级」');
});

test('**输赢榜不许自己聚合注额算净输赢** —— 只许拿 netLossByUser 的结果', () => {
  const body = regionFrom(read(QUERY), 'async function buildTop(', '\n}\n', '输赢榜');
  assert.match(body, /netLossByUser\(/);
  // 榜里确实还有几个 groupBy,但它们只算「主玩品类」(_sum.betAmount 用来比大小),
  // 绝不能出现 payout 参与的减法 —— 那就是在重算净额。
  assert.doesNotMatch(body, /payoutAmount|payoutCents/,
    '出现了派彩字段 = 在重算净输赢,而权威口径在 netLossByUser 里');
});

// ── ④ 这次实撞的缺陷:裸绑 Date 的 $queryRaw 时间边界 ──────────────────────

test('**$queryRaw 的时间边界不许裸绑 JS Date** —— 会话时区是 UTC+8,整整少 8 小时且零报错', () => {
  const src = read(QUERY);
  // 找出所有「时间列 比较符 ${变量}」,每一处后面都必须紧跟 ::timestamptz AT TIME ZONE 'UTC'
  const bounds = [...src.matchAll(/"(createdAt|settledAt)"\s*(?:>=|<=|>|<)\s*\$\{[^}]+\}(::timestamptz AT TIME ZONE 'UTC')?/g)];
  assert.ok(bounds.length >= 5, `只扫到 ${bounds.length} 处时间边界 —— 前置断言:守卫已经找不到目标了`);
  const naked = bounds.filter((m) => !m[2]).map((m) => m[0]);
  assert.deepEqual(naked, [],
    `这些边界裸绑了 Date,Postgres 会按会话时区(生产是 UTC+8)平移它们:\n  ${naked.join('\n  ')}`);
});

// ── ⑤ 跨 RSC 边界的金额形状 ───────────────────────────────────────────────

test('**金额跨边界一律是字符串分** —— BigInt 过不了边界,number 会在大额上悄悄丢精度', () => {
  const spec = read('src/lib/dashboardSpec.ts');
  const shape = regionFrom(spec, 'export interface TenantDashboard {', '\n}', '出口形状');
  assert.doesNotMatch(shape, /Cents\??:\s*(number|bigint)/,
    '出口里有 number/bigint 形态的金额字段');
  assert.match(shape, /cents:\s*string|Cents:\s*string/, '前置断言:没扫到任何金额字段');
});

test('**出口形状长在无 IO 的纯层里** —— 页面是客户端组件,取数层顶着 server-only', () => {
  const spec = read('src/lib/dashboardSpec.ts');
  assert.doesNotMatch(spec, /^import ['"]server-only['"]/m);
  assert.match(read(VIEW), /from '@\/lib\/dashboardSpec'/,
    '页面从取数层取类型了 —— clientBundleSafety 会红,而那道守卫是一次生产停机换来的');
});

// ── ⑥ 平台概览没有被顺手改掉 ──────────────────────────────────────────────

test('**平台运营的概览还在**(本次只改租户侧,用户 2026-08-11 定的范围)', () => {
  const page = read('src/app/admin/page.tsx');
  // 标签名后面必须跟边界字符 —— `<DashboardView` 是 `<DashboardViewGONE` 的前缀,
  // 不加边界的话把组件改名成一个不存在的东西,这条**正向**断言照样为真
  // (证伪 F5 当场撞到:改名后守卫全绿,而平台运营的概览页已经渲染不出来了)。
  assert.match(page, /<DashboardView[\s/>]/, '平台概览组件不再被渲染 = 平台侧能力消失');
  assert.match(page, /<TenantDashboardView[\s/>]/, '租户概览组件不再被渲染');
  assert.match(page, /isPlatform/, '两条分支的判据不见了');
});

// ── ⑦ 共享 LineChart 未被波及 ─────────────────────────────────────────────

test('**报表页的 LineChart 没被改成带轴的形态** —— 5 个页面把它当窄栏迷你线用', () => {
  const line = read('src/components/charts/LineChart.tsx');
  assert.doesNotMatch(line, /text-anchor|textAnchor/,
    'LineChart 里出现了轴标签 —— 它在 200px 宽的报表格子里放不下,应该用 TrendChart');
  const consumers = repoFiles(/^src\/app\/admin\/.*\.tsx$/).filter((f) => read(f).includes('LineChart'));
  // 下限 2026-09-17 从 4 调到 3:消费方之一 `admin/lottery/LotteryReports.tsx` 随期次数据报表重做整个删除(退休条款 ①:被数的对象没了),
  // 新报表用的是带轴的 TrendChart。不是放宽 —— 扫描面塌了照样红在 3 以下。
  assert.ok(consumers.length >= 3, `只找到 ${consumers.length} 个 LineChart 消费方 —— 前置断言:扫描面塌了`);
});
