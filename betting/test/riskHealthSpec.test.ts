import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RISK_OPEN_STATUS, RISK_SWEEP_JOB_KEY, RISK_TIMEOUT_HOURS, RISK_TIMEOUT_MS,
  buildRiskHealth, isRiskCaseTimedOut, riskTimeoutCutoff,
} from '../src/lib/riskHealthSpec';
import { regionFrom } from './sliceAt';

/**
 * 平台「风控健康度」(2026-09-21,战役「风控与审计整改」T43,决定 8)。
 *
 * ① 纯层口径:**每一条都喂「会显出差异」的数据**(纪律 ②⁶)——
 *    未结 vs 已处理(已处理的数字故意比未结大,数进去就一眼看出)· HIGH vs 中低 ·
 *    等待 23 小时 59 分 / 恰好 24 小时 / 24 小时 1 分(阈值边界,`>` 与 `>=` 只差这一个点)。
 * ② 读侧接线(纪律 ②⁗):纯层对了不等于接对了 —— 读侧要用同一个「未结」常量、同一个截止时刻、
 *    两次聚合 + 一次租户名单(查询数与租户数无关)、绝不碰案件内容。
 * ③ 出口:只在平台视图里、失败落 null(不是「没有案件」)、租户视图没有这一块。
 *
 * 期望值一律写成**字面**,不拿被验对象自己算期望。
 */

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const noComments = (p: string) => read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

const MIN = 60_000;
const NOW = Date.parse('2026-09-21T12:00:00Z');

// ── ① 纯层 ─────────────────────────────────────────────────────────────────────
test('①口径常量:阈值是 24 小时(具名常量,不是配置项)', () => {
  assert.equal(RISK_TIMEOUT_HOURS, 24);
  assert.equal(RISK_TIMEOUT_MS, 86_400_000);
  assert.equal(RISK_OPEN_STATUS, 'OPEN');
});

test('①超时边界:等待 23 小时 59 分不超时 · 恰好 24 小时不超时(> 不是 >=)· 24 小时 1 分超时', () => {
  assert.equal(isRiskCaseTimedOut(NOW - (24 * 60 - 1) * MIN, NOW), false, '23 小时 59 分');
  assert.equal(isRiskCaseTimedOut(NOW - 24 * 60 * MIN, NOW), false, '恰好 24 小时');
  assert.equal(isRiskCaseTimedOut(NOW - (24 * 60 + 1) * MIN, NOW), true, '24 小时 1 分');
  assert.equal(isRiskCaseTimedOut(NOW, NOW), false, '刚建的');
});

test('①截止时刻与逐条判定是同一条不等式:createdAt < cutoff ⇔ 超时(在边界两侧各 1 毫秒对拍)', () => {
  const cutoff = riskTimeoutCutoff(NOW);
  assert.equal(cutoff.toISOString(), '2026-09-20T12:00:00.000Z', '截止时刻 = 现在往前 24 小时');
  for (const off of [-MIN, -1, 0, 1, MIN]) {
    const created = cutoff.getTime() + off; // off<0:比截止时刻更早 = 等了 24 小时多
    assert.equal(created < cutoff.getTime(), isRiskCaseTimedOut(created, NOW), `偏移 ${off}ms`);
  }
});

test('①未结 vs 已处理:已处理的(故意数得更大)一律不进任何一列;只有已处理案件的租户不占行', () => {
  const o = buildRiskHealth(
    [
      { tenantId: 'a', severity: 'HIGH', status: 'OPEN', count: 3 },
      { tenantId: 'a', severity: 'LOW', status: 'OPEN', count: 2 },
      { tenantId: 'a', severity: 'HIGH', status: 'RESOLVED', count: 40 },
      { tenantId: 'c', severity: 'HIGH', status: 'RESOLVED', count: 9 },
    ],
    [
      { tenantId: 'a', status: 'OPEN', count: 2 },
      { tenantId: 'a', status: 'RESOLVED', count: 30 },
      { tenantId: 'c', status: 'RESOLVED', count: 9 },
    ],
    [{ id: 'a', name: '甲', slug: 'jia' }, { id: 'c', name: '丙', slug: 'bing' }],
  );
  assert.deepEqual(o.rows, [{ tenantId: 'a', slug: 'jia', name: '甲', open: 5, openHigh: 3, timedOut: 2 }]);
  assert.deepEqual(o.total, { open: 5, openHigh: 3, timedOut: 2 });
});

test('①HIGH vs 中低:「未结」数所有严重度,「未结高危」只数 HIGH;只有中低未结的租户也占行(高危 0)', () => {
  const o = buildRiskHealth(
    [
      { tenantId: 'a', severity: 'HIGH', status: 'OPEN', count: 1 },
      { tenantId: 'a', severity: 'MEDIUM', status: 'OPEN', count: 4 },
      { tenantId: 'a', severity: 'LOW', status: 'OPEN', count: 8 },
      { tenantId: 'b', severity: 'MEDIUM', status: 'OPEN', count: 6 },
    ],
    [],
    [{ id: 'a', name: '甲', slug: 'jia' }, { id: 'b', name: '乙', slug: 'yi' }],
  );
  const a = o.rows.find((r) => r.tenantId === 'a')!;
  const b = o.rows.find((r) => r.tenantId === 'b')!;
  assert.deepEqual([a.open, a.openHigh, a.timedOut], [13, 1, 0]);
  assert.deepEqual([b.open, b.openHigh, b.timedOut], [6, 0, 0]);
});

test('①超时数不区分严重度:中低案件超时照样计入超时', () => {
  const o = buildRiskHealth(
    [{ tenantId: 'a', severity: 'LOW', status: 'OPEN', count: 5 }],
    [{ tenantId: 'a', status: 'OPEN', count: 3 }],
    [{ id: 'a', name: '甲', slug: 'jia' }],
  );
  assert.deepEqual([o.rows[0].openHigh, o.rows[0].timedOut], [0, 3]);
});

test('①排序:未结高危降序 → 超时降序 → 名字;同数的行顺序稳定', () => {
  const o = buildRiskHealth(
    [
      { tenantId: 't1', severity: 'HIGH', status: 'OPEN', count: 2 },
      { tenantId: 't2', severity: 'HIGH', status: 'OPEN', count: 5 },
      { tenantId: 't3', severity: 'HIGH', status: 'OPEN', count: 2 },
      { tenantId: 't4', severity: 'LOW', status: 'OPEN', count: 9 },
    ],
    [{ tenantId: 't1', status: 'OPEN', count: 1 }, { tenantId: 't3', status: 'OPEN', count: 2 }],
    [
      { id: 't1', name: '子', slug: 's1' }, { id: 't2', name: '丑', slug: 's2' },
      { id: 't3', name: '寅', slug: 's3' }, { id: 't4', name: '卯', slug: 's4' },
    ],
  );
  // 高危:t2=5 最前;t1 与 t3 同为 2,超时 t3=2 > t1=1 所以 t3 在前;t4 高危 0 垫底(虽然它未结最多)
  assert.deepEqual(o.rows.map((r) => r.tenantId), ['t2', 't3', 't1', 't4']);
  assert.deepEqual(o.total, { open: 18, openHigh: 9, timedOut: 3 });
});

test('①租户名单里查不到的租户不丢行(名字退回 id);没有任何未结案件 → 空表 + 合计全 0', () => {
  const o = buildRiskHealth([{ tenantId: 'ghost', severity: 'HIGH', status: 'OPEN', count: 1 }], [], []);
  assert.deepEqual(o.rows, [{ tenantId: 'ghost', slug: 'ghost', name: 'ghost', open: 1, openHigh: 1, timedOut: 0 }]);
  const empty = buildRiskHealth([], [], [{ id: 'a', name: '甲', slug: 'jia' }]);
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.total, { open: 0, openHigh: 0, timedOut: 0 });
  assert.equal(empty.timeoutHours, 24);
});

// ── ② 读侧接线 ─────────────────────────────────────────────────────────────────
const READ = 'src/lib/riskHealth.ts';

test('②读侧:「未结」筛选与纯层是同一个常量,两次聚合都带它', () => {
  const src = noComments(READ);
  const first = regionFrom(src, "by: ['tenantId', 'severity', 'status']", '_count', '读侧第一次聚合');
  const second = regionFrom(src, "by: ['tenantId', 'status']", '_count', '读侧第二次聚合');
  assert.match(first, /where: \{ status: RISK_OPEN_STATUS \}/, '第一次聚合没按未结筛');
  assert.match(second, /where: \{ status: RISK_OPEN_STATUS, createdAt: \{ lt: cutoff \} \}/, '第二次聚合没按「未结 + 早于截止时刻」筛(`lt`,不是 `lte`)');
});

test('②读侧:截止时刻来自纯层 riskTimeoutCutoff,不在读侧另算', () => {
  const src = noComments(READ);
  assert.match(src, /const cutoff = riskTimeoutCutoff\(nowMs\)/);
  assert.doesNotMatch(src, /86_?400|3_?600_?000|24 \*/, '读侧里又出现了手写的时间常量');
});

test('②读侧:两次 groupBy + 一次租户名单,与租户数无关(不逐租户循环、不读案件内容)', () => {
  const src = noComments(READ);
  assert.equal((src.match(/riskFlag\.groupBy\(/g) ?? []).length, 2, 'riskFlag.groupBy 应恰好两次');
  assert.equal((src.match(/tenant\.findMany\(/g) ?? []).length, 1, 'tenant.findMany 应恰好一次(租户名单)');
  assert.doesNotMatch(src, /riskFlag\.(findMany|findFirst|findUnique|count)\(/, '读到了案件本体 —— 平台只看计数');
  assert.doesNotMatch(src, /\bfor\s*\(|\bwhile\s*\(|\.forEach\(|await\s+[^;]*\.map\(/, '读侧里出现了循环 —— 不许逐租户查');
  assert.doesNotMatch(src, /\b(detail|userId|username|email|resolution)\b/, '读侧碰了案件内容字段 —— 平台只看计数');
});

test('②纯层无 IO:不 import prisma / server-only(客户端组件也要 import 它)', () => {
  const src = noComments('src/lib/riskHealthSpec.ts');
  assert.doesNotMatch(src, /^import /m, '纯层不许有 import');
});

test('②巡检任务键是调度器里真实的那一条(叫「风控巡检」),不是手抄的死字符串', () => {
  const sched = read('src/lib/scheduler.ts');
  const block = regionFrom(sched, `key: '${RISK_SWEEP_JOB_KEY}',`, 'run:', '调度器里的风控巡检');
  assert.match(block, /name: '风控巡检'/);
  assert.match(read('src/lib/jobAreas.ts'), new RegExp(`'${RISK_SWEEP_JOB_KEY}': 'risk'`), '风控巡检没登记业务归属');
});

// ── ③ 出口 ─────────────────────────────────────────────────────────────────────
test('③接口:风控健康度只在平台分支里取、失败落 null;租户分支的响应里没有它', () => {
  const src = noComments('src/app/api/admin/services/route.ts');
  const platform = regionFrom(src, 'if (isPlatform) {', 'const tenant = await tenantById', '接口平台分支');
  assert.match(platform, /riskHealthOverview\(\)\.catch\(/, '平台分支没取风控健康度,或取数失败没兜成 null');
  assert.match(platform, /return null;/, '取数失败必须落 null(页面据此显示「取数失败」而不是「没有案件」)');
  assert.match(platform, /jsonOk\(\{[^}]*riskHealth \}\)/, '响应里没带 riskHealth');
  const tenant = regionFrom(src, 'const tenant = await tenantById', null, '接口租户分支');
  assert.doesNotMatch(tenant, /riskHealth/, '租户分支里出现了风控健康度 —— 租户视图不该有它');
});

test('③页面:只有平台读者渲染这一块,且巡检状态取自定时任务清单里同一行(同一个标签函数)', () => {
  const src = noComments('src/app/admin/services/ServicesClient.tsx');
  const block = regionFrom(src, "{audience === 'platform' && d && (() => {", '全部后台定时任务', '页面里的风控健康度块');
  assert.match(block, /<RiskHealthCard/);
  assert.match(block, /c\.key === RISK_SWEEP_JOB_KEY/, '没按 RISK_SWEEP_JOB_KEY 取巡检那一行');
  assert.match(block, /sweepTag=\{sweep \? cronTag\(sweep\) : null\}/, '巡检标签没走 cronTag');
  // 同一个标签函数:定时任务表的状态列也是它
  assert.match(src, /render: \(_: SvcStatus, r\) => cronTag\(r\)/, '定时任务表的状态列不再走 cronTag —— 两处各写一遍会显示成两个颜色');
});

test('③本单不新增黄灯降级判据:cronDegraded 里没有把风控案件数 / 超时数当降级依据', () => {
  const src = noComments('src/lib/cronDegraded.ts');
  assert.doesNotMatch(src, /riskHealth|riskHealthSpec|timedOut|RISK_TIMEOUT/, '降级判据读了风控健康度 —— 超时只显示、不触发黄灯(决定 7)');
});

test('③组件:块里没有案件内容字段,超时数不着色(只显示)', () => {
  const src = noComments('src/app/admin/services/RiskHealthCard.tsx');
  assert.doesNotMatch(src, /\b(detail|username|email|resolution|userId)\b/, '块里出现了案件内容字段');
  assert.doesNotMatch(src, /type="warning"|type="danger"|color="orange"|color="red"/, '块里给数字 / 标签着了色 —— 超时只显示、不催办');
  assert.match(src, /没有租户有未结风控案件/, '空态话术没了');
});
