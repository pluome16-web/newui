import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tenantLotteryRow, budgetExhaustedOf, settlingHint, type TenantLotteryCounts } from '../src/lib/tenantCronSpec';
import { classifyCron, cronStatusLabel, DEAD_FACTOR, OVERDUE_FACTOR } from '../src/lib/cronSpec';
import { degradedTable, DEGRADED_READER } from '../src/lib/cronDegraded';
import { isInstanceMode } from '../src/lib/deploymentMode';
import { regionFrom } from './sliceAt';

// ─────────────────────────────────────────────────────────────────────────────
// 定时任务状态按部署形态分给谁看(战役「六合彩结算吞吐」T10 · D-307 / D-308,
// PRD `docs/prd/2026-09-18-cron-visibility-by-deploy-mode.md`,§11 PO 逐题确认 ⓪B ①A ②A ③A)。
//
// 这一份钉四件事,**各自会出错**,所以分开钉(纪律 ②⁷):
//   ① 中心托管租户那一行(纯层 `tenantCronSpec`):只说本租户、查询失败不许绿、不带首例错误;
//   ② 平台那份文案在中心托管下不再有待录号 / 待审核 / 积压 / 卡住四档,实例下照旧(`degradedTable`);
//   ③ 已停止的任务行,标签与说明说同一个词(`classifyCron` 不再透传降级原因);
//   ④ 接线:中心托管那一支不许碰全平台的 `cronHealth()`,页面按三种读者渲染;
//   ⑤ 读者由两侧服务端 page 直接给(`audience`),组件不再从接口数据推(T11 · D-314:页头加载前不闪错话)。
// 纯层断言全部**喂真实形状进去跑**(纪律 ②ˣ);源码守卫只钉接线,一律用 `regionFrom` + 过滤注释行。
// 「租户 B 的接口响应里搜不到租户 A」那条要连库,在 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t10/`
// 的隔离夹具里跑(共享库上各建各删),不进单测。
// ─────────────────────────────────────────────────────────────────────────────

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const MIN = 60_000;
const NOW = Date.parse('2026-09-18T10:00:00Z');
const INTERVAL = MIN; // lottery-tick 每 1 分钟

/** 全局 `cron:lottery-tick` 那一行:`ago` 毫秒前跑完,summary 与降级原因可给。 */
function row(ago: number, summary: Record<string, unknown> = {}, degraded?: string) {
  const outcome = { ok: true, ranAt: new Date(NOW - ago).toISOString(), summary, ...(degraded ? { degraded } : {}) };
  return { updatedAt: new Date(NOW - ago), value: JSON.stringify(outcome) };
}
const ZERO: TenantLotteryCounts = { staleClosed: 0, staleEntered: 0, staleSettling: 0 };
const fresh = row(10_000, { settleBudgetExhausted: false });
const view = (counts: TenantLotteryCounts | null, r: ReturnType<typeof row> | null = fresh) =>
  tenantLotteryRow({ row: r, intervalMs: INTERVAL, now: NOW, counts });

// ── ① 中心托管租户那一行 ──────────────────────────────────────────────────────

test('① 待录号:本租户一期封盘超过 2 小时没录号 → 黄「待录号」,指向「开奖管理」录号', () => {
  const v = view({ ...ZERO, staleClosed: 1 });
  assert.equal(v.status, 'warn');
  assert.equal(v.statusLabel, '待录号');
  assert.match(v.detail, /1 期封盘超过 2 小时还没录开奖号 —— 去「开奖管理」录号/);
  assert.ok(v.degraded, '有停着的期次却没进 degraded —— 概览那一格会显示「全部正常」');
});

test('① 待审核:本租户一期录号超过 2 小时没审核 → 黄「待审核」,指向「开奖管理」审核', () => {
  const v = view({ ...ZERO, staleEntered: 2 });
  assert.equal(v.status, 'warn');
  assert.equal(v.statusLabel, '待审核');
  assert.match(v.detail, /2 期录号超过 2 小时还没审核 —— 去「开奖管理」审核/);
});

test('① 结算中 · 卡住(本轮结算能力没用满)→ 说「卡住」,明说只有你看得到、持续 30 分钟联系平台', () => {
  const v = view({ ...ZERO, staleSettling: 1 }, row(10_000, { settleBudgetExhausted: false }));
  assert.equal(v.statusLabel, '卡住');
  assert.match(v.detail, /1 期结算推不动/);
  assert.match(v.detail, /这一档只有你看得到,持续超过 30 分钟请联系平台/, '卡住时平台没有信号(D-308),租户那句必须说清要他去找平台');
  assert.doesNotMatch(v.detail, /排队/, `没用满却说成了「积压」:${v.detail}`);
});

test('① 结算中 · 积压(本轮结算能力用满)→ 说「积压」,不需要你动手', () => {
  const v = view({ ...ZERO, staleSettling: 3 }, row(10_000, { settleBudgetExhausted: true }));
  assert.equal(v.statusLabel, '积压');
  assert.match(v.detail, /3 期结算在排队/);
  assert.match(v.detail, /不需要你动手/);
  assert.doesNotMatch(v.detail, /推不动|请联系平台/, `用满了却说成了「卡住」:${v.detail}`);
});

test('① 结算能力用没用满读不出来 → 按「卡住」说(那句会让租户过一阵找平台;积压那句让他什么都不做)', () => {
  const unreadable = { updatedAt: new Date(NOW - 10_000), value: '{"ok":true,"ranAt":"x","summary":{"settl' };
  assert.equal(budgetExhaustedOf(unreadable), null, '前置:截断的记录读不出「用满没有」');
  const v = view({ ...ZERO, staleSettling: 1 }, row(10_000, {}));
  assert.equal(v.statusLabel, '卡住');
});

test('① 两档同时 → 分开说,标签两个词都在', () => {
  const v = view({ ...ZERO, staleClosed: 1, staleSettling: 2 }, row(10_000, { settleBudgetExhausted: true }));
  assert.equal(v.statusLabel, '待录号 · 积压');
  const parts = v.detail.split(';');
  assert.ok(parts.some((p) => /封盘超过/.test(p)) && parts.some((p) => /结算在排队/.test(p)), `两档被压成了一句或少了一句:${v.detail}`);
});

test('① 任务停了、本租户没有停着的期次 → 红「已停止」,说「由平台运行、平台会处理」,不进 degraded', () => {
  const dead = INTERVAL * DEAD_FACTOR + 2 * MIN;
  const v = view(ZERO, row(dead));
  assert.equal(v.status, 'down');
  assert.equal(v.statusLabel, '已停止');
  assert.match(v.detail, /由平台运行,平台会处理/);
  assert.equal(v.degraded, null, '任务停了是「没按时跑」,不是本租户有停着的期次 —— 概览那一格要说「未按时运行」');
});

test('① 本租户有停着的期次、任务跑晚了 → 两层都说,颜色取黄', () => {
  const late = INTERVAL * OVERDUE_FACTOR + 2 * MIN;
  const v = view({ ...ZERO, staleEntered: 1 }, row(late));
  assert.equal(v.status, 'warn');
  assert.equal(v.statusLabel, '待审核 · 跑晚了');
  assert.match(v.detail, /跑晚了/);
});

test('① 本租户查询失败 → 黄「取不到」,**不许绿**(即使任务本身正常)', () => {
  const v = view(null);
  assert.notEqual(v.status, 'up', '查询失败被显示成了绿 —— 「查不了」与「没有」长得一模一样');
  assert.equal(v.status, 'warn');
  assert.equal(v.statusLabel, '取不到');
  assert.match(v.detail, /暂时取不到/);
  assert.ok(v.degraded, '取不到也要进 degraded —— 概览那一格不许说「全部正常」');
});

test('① **别的租户的滞留不许让本租户亮黄** —— 全局那一行带着降级原因,本租户三类都是 0 → 绿', () => {
  const othersStuck = row(10_000, { staleSettling: 5, staleClosed: 89, settleBudgetExhausted: false, firstError: '期次 OTHER-2026-099 尚未录入开奖号码' },
    '【平台处理】续跑失败;首例错误:期次 OTHER-2026-099 尚未录入开奖号码');
  assert.equal(classifyCron(othersStuck, INTERVAL, NOW).status, 'warn', '前置:全局那一行本身是黄的,否则下一条测不到东西');
  const v = view(ZERO, othersStuck);
  assert.equal(v.status, 'up', `别的租户的滞留让本租户亮了黄:${v.detail}`);
  assert.equal(v.degraded, null);
});

test('① 租户那一行**不带首例错误、别的租户数、场馆查询失败** —— 那些是平台排查用的,且可能含别的租户的期次号', () => {
  const leaky = row(10_000, {
    settleBudgetExhausted: false, firstError: '期次 OTHER-2026-099 尚未录入开奖号码', venueResolveErrors: 7,
    venueFirstError: 'OTHER-TENANT venue db down', laneErrors: 3,
  }, '【平台处理】3 个租户的下一期开不了盘;首例错误:期次 OTHER-2026-099');
  for (const counts of [ZERO, { staleClosed: 1, staleEntered: 1, staleSettling: 1 }, null] as const) {
    const v = view(counts, leaky);
    const all = JSON.stringify(v);
    assert.doesNotMatch(all, /OTHER/, `租户那一行带出了别的租户的东西:${all}`);
    assert.doesNotMatch(all, /首例/, `租户那一行带出了首例错误:${all}`);
    assert.doesNotMatch(all, /场馆/, `租户那一行带出了场馆查询失败:${all}`);
    assert.doesNotMatch(all, /个租户/, `租户那一行带出了别的租户数:${all}`);
    assert.ok(!('firstError' in v), '租户那一行的对象上有 firstError 字段');
  }
  // 上一轮崩了(ok:false)也不许把错误原文透给租户
  const crashed = { updatedAt: new Date(NOW - 10_000), value: JSON.stringify({ ok: false, error: '期次 OTHER-2026-099 结算抛错' }) };
  const v = view(ZERO, crashed);
  assert.equal(v.statusLabel, '运行失败');
  assert.doesNotMatch(v.detail, /OTHER/, `上一轮的错误原文透给了租户:${v.detail}`);
});

test('① 正常:任务按时跑、本租户没有停着的期次 → 绿,标签按四态套', () => {
  const v = view(ZERO);
  assert.equal(v.status, 'up');
  assert.equal(v.statusLabel, null);
  assert.equal(v.degraded, null);
  assert.match(v.detail, /本租户没有停着的期次/);
});

// ── ② 平台那份文案:中心托管下不再有四档,实例下照旧 ─────────────────────────────

const SUMMARY = {
  closed: 0, opened: 0, resumed: 2, laneErrors: 0, settleErrors: 1, staleClosed: 2, staleEntered: 1, staleSettling: 1,
  venueResolveErrors: 0, venueFirstError: null, settleBudgetExhausted: false, firstError: '尚未录入开奖号码',
};

test('② 同一份任务结果,中心托管下平台文案**不含**待录号 / 待审核 / 卡住,**含**续跑失败(D-308)', () => {
  const msg = degradedTable('central')['lottery-tick'](SUMMARY) ?? '';
  assert.match(msg, /1 期结算续跑失败/, `续跑失败那一档丢了 —— 带报错的卡住平台只能从这里看到:${msg}`);
  assert.doesNotMatch(msg, /封盘超过 2 小时还没录开奖号/, `中心托管的平台文案里还有「待录号」:${msg}`);
  assert.doesNotMatch(msg, /还没审核通过/, `中心托管的平台文案里还有「待审核」:${msg}`);
  assert.doesNotMatch(msg, /卡住:/, `中心托管的平台文案里还有「卡住」:${msg}`);
  const backlog = degradedTable('central')['lottery-tick']({ ...SUMMARY, settleErrors: 0, settleBudgetExhausted: true });
  assert.equal(backlog, null, `中心托管下只剩四档之一(积压)时平台这一行应当不黄:${backlog}`);
});

test('② 同一份任务结果,实例形态下四档都在(实例里全局 = 本租户,租户页直接显示它)', () => {
  const msg = degradedTable('instance')['lottery-tick'](SUMMARY) ?? '';
  for (const re of [/2 期封盘超过 2 小时还没录开奖号/, /1 期录完开奖号超过 2 小时还没审核通过/, /卡住:1 期结算中超过 10 分钟没有进展/, /1 期结算续跑失败/]) {
    assert.match(msg, re, `实例形态的文案里少了一档(${re}):${msg}`);
  }
  const backlog = degradedTable('instance')['lottery-tick']({ ...SUMMARY, settleErrors: 0, settleBudgetExhausted: true }) ?? '';
  assert.match(backlog, /积压:1 期结算中超过 10 分钟没有进展/, `实例形态的「积压」丢了:${backlog}`);
  assert.ok(backlog.startsWith('【运维处理】'), `实例里的标记不是【运维处理】:${backlog}`);
});

test('② 本机那张表按部署形态取(与 serviceHealth 判「谁在跑这台机器」同一个开关)', () => {
  assert.equal(DEGRADED_READER, isInstanceMode() ? 'instance' : 'central');
  const src = code(read('src/lib/cronDegraded.ts'));
  assert.match(src, /export const DEGRADED_READER: DegradedReader = isInstanceMode\(\) \? 'instance' : 'central';/,
    '读者不再按 DEPLOYMENT_MODE 取 —— 实例里的标记会静默退回【平台处理】');
  assert.match(src, /export const DEGRADED_OF: Record<string, DegradedPredicate> = degradedTable\(DEGRADED_READER\);/,
    '调度器读的那张表没按本机读者拼');
});

// ── ③ 已停止的行:标签与说明同一个词 ───────────────────────────────────────────

test('③ 任务已停止且上一轮带降级原因 → 标签「停止」、说明「已停止」,不再是「没干成」配「已停止」', () => {
  const dead = 60 * MIN * DEAD_FACTOR + 2 * MIN;
  const r = { updatedAt: new Date(NOW - dead), value: JSON.stringify({ ok: true, ranAt: 'x', summary: {}, degraded: '3 天没拉到' }) };
  const v = classifyCron(r, 60 * MIN, NOW);
  assert.equal(v.status, 'down');
  assert.match(v.detail, /^已停止/);
  assert.equal(v.degraded, null, 'classifyCron 在已停止时又透传了降级原因 —— 标签会写「没干成」而说明写「已停止」(D-306 ④)');
  assert.equal(cronStatusLabel({ ...v, running: false }), '停止', `标签与说明对不上:标签「${cronStatusLabel({ ...v, running: false })}」 / 说明「${v.detail}」`);
});

test('③ 中心托管租户那一行带自己的词时,标签用它(说明说的是本租户的期次,标签要说同一件事)', () => {
  const v = view({ ...ZERO, staleClosed: 1 });
  assert.equal(cronStatusLabel(v), '待录号');
});

// ── ④ 接线 ────────────────────────────────────────────────────────────────────

const HEALTH = read('src/lib/serviceHealth.ts');

test('④ 租户视图的定时任务:中心托管那一支只调 tenantLotteryCronRow,**不调全平台的 cronHealth()**', () => {
  const rows = code(regionFrom(HEALTH, 'async function tenantCronRows(', '\n}\n', '④ tenantCronRows'));
  const lines = rows.split('\n').filter((l) => l.trim());
  const early = lines.findIndex((l) => /if \(SELF_HOSTED\) return cronHealth\(\);/.test(l));
  assert.ok(early >= 0, '实例那一支不是「if (SELF_HOSTED) return cronHealth();」—— 实例租户看不到全部定时任务');
  const central = lines.slice(early + 1).join('\n');
  assert.doesNotMatch(central, /\bcronHealth\(/, '中心托管那一支调了全平台的 cronHealth() —— 别的租户的滞留与首例错误会带给本租户');
  assert.match(central, /return \[await tenantLotteryCronRow\(tenant\)\];/, '中心托管那一支没返回本租户那一行');
});

test('④ tenantServiceHealth 不直接调 cronHealth(),返回值里带 cron 与 selfHosted', () => {
  const body = code(regionFrom(HEALTH, 'export async function tenantServiceHealth', '\n}\n', '④ tenantServiceHealth'));
  assert.doesNotMatch(body, /\bcronHealth\(/, 'tenantServiceHealth 里直接调了 cronHealth() —— 绕过了按部署形态分的那一支');
  assert.match(body, /const cron = await tenantCronRows\(tenant\);/, '租户视图没取定时任务行');
  assert.match(body, /return \{ services, cron, selfHosted: false \};/, '中心托管的返回值里没有 cron / selfHosted');
  assert.match(body, /return \{ services, cron, selfHosted: true, notices: await runtimeNoticesAll\(\) \};/, '实例的返回值里没有 cron / selfHosted');
});

test('④ tenantLotteryCronRow 不碰全平台行、不带首例错误;三条查询都带 tenantId', () => {
  const fn = code(regionFrom(HEALTH, 'export async function tenantLotteryCronRow', '\n}\n', '④ tenantLotteryCronRow'));
  assert.doesNotMatch(fn, /\bcronHealth\(|firstError/, '租户那一行碰了全平台行或首例错误');
  assert.match(fn, /tenantLotteryRow\(\{ row, intervalMs, now: now\.getTime\(\), counts \}\)/, '租户那一行的判定没交给纯层');
  assert.match(fn, /tenantLotteryStaleCounts\(tenant\.id, now\)\.catch\(\(\) => null\)/, '本租户查询失败没交成 null —— 会显示成绿或把整页打挂');
  const counts = code(regionFrom(HEALTH, 'async function tenantLotteryStaleCounts', '\n}\n', '④ tenantLotteryStaleCounts'));
  const queries = [...counts.matchAll(/prisma\.(lotteryDraw|lotteryBet)\.(count|findMany|groupBy)\(\{[\s\S]*?where: \{([^}]*)/g)];
  assert.equal(queries.length, 4, `本租户计数应是 4 条查询(待录号 / 待审核 / 结算中期次 / 注单聚合),解析出 ${queries.length} 条 —— 解析口径塌了`);
  for (const q of queries) assert.match(q[3], /\btenantId\b/, `这条查询没带 tenantId:${q[0].slice(0, 80)}`);
});

test('④ 行名用调度表里那条任务的名字,不另起名', () => {
  const sched = read('src/lib/scheduler.ts');
  assert.match(sched, /key: 'lottery-tick',\n\s+name: '六合彩封盘与开奖',/, '调度表里六合彩那一条的 key / 名字变了 —— 下面的断言要跟着看');
  const fn = code(regionFrom(HEALTH, 'export async function tenantLotteryCronRow', '\n}\n', '④ 行名'));
  assert.match(fn, /name: job\?\.name \?\? LOTTERY_TICK_KEY/, '租户那一行没用调度表里的任务名');
});

test('④ 服务状况页:定时任务卡「接口给了就渲染」,三种读者各有标题与页头,实例页头不提平台', () => {
  const ui = read('src/app/admin/services/ServicesClient.tsx');
  const c = code(ui);
  assert.match(c, /\{d\?\.cron && \(/, '定时任务卡又只在平台侧渲染了 —— 租户页看不到');
  assert.doesNotMatch(c, /d\?\.scope === 'platform' && \(\s*<Card title="后台定时任务"/, '定时任务卡还挂在 scope === platform 下面');
  assert.match(c, /'与本租户相关的定时任务'/, '中心托管租户那张卡的标题不对');
  // 锚点 2026-09-18 随 T11 改:页头的读者判定从 `d?.selfHosted` 换成 `audience`(D-314),守的事没变。
  const instanceDesc = regionFrom(c, ": audience === 'instance'", ': "本租户相关服务', '④ 实例页头');
  assert.match(instanceDesc, /全部后台定时任务/, '实例页头没说这里有全部定时任务');
  assert.doesNotMatch(instanceDesc, /平台/, `实例页头提了「平台」—— 实例里没有平台后台:${instanceDesc}`);
  assert.doesNotMatch(c, /在平台后台查看/, '租户页头还在说「在平台后台查看」—— 实例里那句话指向一个不存在的地方');
});

// ── ⑤ 读者由服务端页面给,不等接口(T11 · D-314)────────────────────────────────
//
// 原来读者从接口数据推(`d.scope` / `d.selfHosted`):数据回来之前三元式落进兜底分支,
// 实例租户与平台打开页面时页头先闪一两秒中心托管租户那句。现在读者由两侧 page 直接给 `audience`,
// 组件里所有按读者分支的地方只读它。下面按「会各自出错的单位」分开钉(纪律 ②⁷):
// 页头 · 定时任务卡 · 整个组件 · 租户侧 page · 平台侧 page。

const SERVICES_UI = code(read('src/app/admin/services/ServicesClient.tsx'));
const FROM_DATA = /\bd\??\.(scope|selfHosted)\b/;

test('⑤ 页头不依赖接口数据:三句只看 audience,原样搬(不改措辞)', () => {
  const header = regionFrom(SERVICES_UI, '<AdminPageHeader title="服务状况"', '/>', '⑤ 页头');
  assert.doesNotMatch(header, /\bd\?\.|\bd\./, `页头又从接口数据 d 里取读者 —— 数据回来之前会先闪别的读者那句:${header}`);
  assert.match(header, /desc=\{audience === 'platform'/, '页头第一分支不是按 audience 判平台');
  assert.match(header, /: audience === 'instance'/, '页头第二分支不是按 audience 判实例');
  assert.match(header, /"常驻进程与全部后台定时任务的运行状态。红色代表该功能当前不工作,不是显示问题。"/, '平台那句页头变了');
  assert.match(header, /"本实例常驻服务与全部后台定时任务的运行状态。红色代表该功能当前不工作,不是显示问题。"/, '实例那句页头变了');
  assert.match(header, /"本租户相关服务的运行状态,以及与本租户相关的定时任务\(数字只算本租户\)。红色代表该功能当前不工作,不是显示问题。"/, '中心托管那句页头变了');
});

test('⑤ 定时任务卡的标题 / 右侧说明 / 「调度器没有在运行」横幅条件读同一个 audience', () => {
  const card = regionFrom(SERVICES_UI, '{d?.cron && (', '<Table<CronRow>', '⑤ 定时任务卡');
  assert.doesNotMatch(card, FROM_DATA, `定时任务卡还在从接口数据推读者 —— 与页头成了两套判定:${card.match(FROM_DATA)?.[0]}`);
  assert.match(card, /<Card title=\{audience === 'central' \? '与本租户相关的定时任务' : '后台定时任务'\}/, '卡标题没按 audience 判');
  assert.match(card, /extra=\{<Text type="secondary">\{audience === 'platform'[\s\S]*?: audience === 'instance'/, '卡右侧说明没按 audience 判');
  assert.match(card, /\{audience !== 'central' && \(d\.cron \?\? \[\]\)\.length > 0/, '「调度器没有在运行」横幅的条件没按 audience 判');
});

test('⑤ 整个组件不再从 d.scope / d.selfHosted 推读者;audience 是必传的', () => {
  assert.doesNotMatch(SERVICES_UI, FROM_DATA, `组件里还有一处从接口数据推读者:${SERVICES_UI.match(FROM_DATA)?.[0]}`);
  assert.match(SERVICES_UI, /export function ServicesClient\(\{ audience \}: \{ audience: ServicesAudience \}\)/,
    'ServicesClient 的 audience 不是必传 —— 某一侧 page 漏传时 typecheck 拦不住');
  assert.match(SERVICES_UI, /export type ServicesAudience = 'platform' \| 'instance' \| 'central';/, '读者的三种取值变了 —— 两侧 page 与下面的断言要跟着看');
});

test('⑤ 租户侧 page 按部署形态给读者(实例 / 中心托管),不等接口', () => {
  const page = code(read('src/app/admin/services/page.tsx'));
  assert.match(page, /<ServicesClient audience=\{isInstanceMode\(\) \? 'instance' : 'central'\} \/>/,
    '租户侧 page 没按部署形态把读者传给 ServicesClient —— 页头又得等接口数据');
  assert.match(page, /import \{ isInstanceMode \} from '@\/lib\/deploymentMode';/, '租户侧 page 的部署形态不是从唯一判定 isInstanceMode 来的');
  // page 读 isInstanceMode(),接口那边的 selfHosted 读 serviceHealth 的 SELF_HOSTED —— 两处必须是同一个开关,
  // 否则页头说「本实例」、接口却按中心托管给数(或反过来)。
  assert.equal(isInstanceMode({ DEPLOYMENT_MODE: 'instance' } as unknown as NodeJS.ProcessEnv), true);
  assert.equal(isInstanceMode({} as unknown as NodeJS.ProcessEnv), false);
  assert.match(code(HEALTH), /const SELF_HOSTED = process\.env\.DEPLOYMENT_MODE === 'instance';/,
    'serviceHealth 的 SELF_HOSTED 不再读 DEPLOYMENT_MODE —— 页头的读者与接口给的数会分叉');
});

test('⑤ 平台侧 page 恒给读者 platform,不等接口', () => {
  const page = code(read('src/app/platform/services/page.tsx'));
  assert.match(page, /<ServicesClient audience="platform" \/>/, '平台侧 page 没把读者 platform 传给 ServicesClient —— 页头又得等接口数据');
});

test('④ 开奖管理页提示两种形态各说各的(纯层真跑)', () => {
  assert.doesNotMatch(settlingHint(true), /平台/);
  assert.doesNotMatch(settlingHint(false), /平台侧会收到告警/);
});
