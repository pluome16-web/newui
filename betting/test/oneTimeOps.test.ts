// 一次性运维动作:登记表完整 · 指针可达 · 判定口径 · 接线(PRD docs/prd/2026-09-13-one-time-ops-watch.md §3.8)。
//
// 判定口径喂数据真跑,不 grep 源码(纪律 ②ˣ);接线另钉一条(纪律 ②⁗:函数写对、接错地方,故障形态一模一样)。
// 逐条断言都带自己那一项的名字(纪律 ②⁷):合成「至少有一条」的话,删掉其中一条照样绿。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ONE_TIME_OPS, NOT_PROBEABLE, NOT_ONE_TIME, oneTimeOpsNotices, oneTimeOpsVerdict, hasLegacyRebatePending, probeErrorText,
  type ProbeResult,
} from '../src/lib/oneTimeOpsSpec';
import { PROD_OK_DB_SCRIPTS } from '../scripts/dbScriptScopes';
import { silentFailureSection } from '../scripts/release-notes-ops.mjs';
import { JOBS } from '../src/lib/scheduler';
import { JOB_AREA } from '../src/lib/jobAreas';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { productionWriteNeedsFlag } from '../scripts/materialize-venues';
import { regionFrom } from './sliceAt';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const allZero = (): ProbeResult[] => ONE_TIME_OPS.map((o) => ({ key: o.key, pending: 0 }));
const withResult = (key: string, r: Partial<ProbeResult>): ProbeResult[] =>
  allZero().map((x) => (x.key === key ? { ...x, ...r } : x));

// ── ① 登记完整 ────────────────────────────────────────────────────────────────

test('登记完整:连库生产脚本每一个都恰好归进三类之一', () => {
  const prodOk = PROD_OK_DB_SCRIPTS.map((r) => r.file);
  assert.ok(prodOk.length >= 30, `PROD_OK_DB_SCRIPTS 只有 ${prodOk.length} 条 —— 扫描面塌了?`);
  const where = new Map<string, string[]>();
  const put = (file: string, bucket: string) => where.set(file, [...(where.get(file) ?? []), bucket]);
  for (const o of ONE_TIME_OPS) if (o.script) put(o.script, `ONE_TIME_OPS(${o.key})`);
  for (const n of NOT_PROBEABLE) for (const s of n.scripts) put(s, `NOT_PROBEABLE(${n.name})`);
  for (const n of NOT_ONE_TIME) for (const s of n.scripts) put(s, 'NOT_ONE_TIME');

  for (const file of prodOk) {
    const buckets = where.get(file) ?? [];
    assert.equal(buckets.length, 1,
      buckets.length === 0
        ? `${file} 登记为生产脚本,但没有归类 —— 在 src/lib/oneTimeOpsSpec.ts 里决定:它是要探的一次性动作(ONE_TIME_OPS)、`
          + '查不了的一次性动作(NOT_PROBEABLE,写理由)、还是根本不是一次性动作(NOT_ONE_TIME,写理由)'
        : `${file} 同时归进了 ${buckets.join(' 与 ')} —— 只能有一类`);
  }
  for (const file of where.keys()) {
    assert.ok(prodOk.includes(file), `分类表里的 ${file} 不在 PROD_OK_DB_SCRIPTS 里(改名 / 删了 / 写错?)`);
  }
});

test('登记完整:key 唯一、前置指向真实登记项、不许指向自己', () => {
  const keys: string[] = ONE_TIME_OPS.map((o) => o.key);
  assert.equal(new Set(keys).size, keys.length, `key 有重复:${keys.join(', ')}`);
  for (const o of ONE_TIME_OPS) {
    for (const a of o.after as readonly string[]) {
      assert.ok(keys.includes(a), `${o.key} 的前置 ${a} 不是登记项`);
      assert.notEqual(a, o.key, `${o.key} 把自己列成了前置`);
    }
  }
  for (const n of NOT_PROBEABLE) assert.ok(n.why.trim().length >= 10, `NOT_PROBEABLE「${n.name}」的理由太短`);
  for (const n of NOT_ONE_TIME) assert.ok(n.why.trim().length >= 6, `NOT_ONE_TIME ${n.scripts.join(',')} 的理由太短`);
});

// ── ② 指针可达 ────────────────────────────────────────────────────────────────

test('指针可达:每条登记的小节标题都能在交接文档 §3 里逐字搜到', () => {
  const sec = silentFailureSection(read('docs/handover-deployment.md'));
  assert.ok(sec, '交接文档里切不出「§3 漏了会静默失效」—— 所有登记项同时失去指向');
  const headings = new Set(sec.split('\n')
    .filter((l) => /^#{3,4}\s/.test(l))
    .map((l) => l.replace(/^#+\s*/, '').replace(/\*\*|`/g, '').trim()));
  assert.ok(headings.size >= 10, `§3 只切出 ${headings.size} 个小节标题 —— 切片坏了?`);
  for (const o of ONE_TIME_OPS) {
    assert.ok(headings.has(o.heading),
      `${o.key} 指向的小节标题在 §3 里找不到(标题改了?):\n  「${o.heading}」\n提醒会让运维去搜一个不存在的标题`);
  }
});

// ── ③ 判定口径 ────────────────────────────────────────────────────────────────

test('口径:全部做完 → 不出任何提醒;巡检结论为空', () => {
  assert.deepEqual(oneTimeOpsNotices(allZero()), []);
  const v = oneTimeOpsVerdict(allZero());
  assert.deepEqual([v.pending, v.unknown], [[], []]);
});

test('口径:没做完 → 一条提醒,写明剩多少、涉及哪些租户、照哪一节做', () => {
  const op = ONE_TIME_OPS.find((o) => o.key === 'multi-action-rules')!;
  const ns = oneTimeOpsNotices(withResult(op.key, { pending: 3, tenants: ['demo', 'test1'] }));
  assert.equal(ns.length, 1);
  assert.equal(ns[0].level, 'warn');
  assert.match(ns[0].title, /一次性动作没做完/);
  assert.ok(ns[0].title.includes(op.title));
  assert.ok(ns[0].detail.includes(`还剩 3 ${op.unit}`), ns[0].detail);
  assert.ok(ns[0].detail.includes('demo、test1'), ns[0].detail);
  assert.ok(ns[0].detail.includes(op.heading), ns[0].detail);
});

test('口径:只查了「有没有」的写「至少」;租户多于 5 个时截断并写总数', () => {
  const [n] = oneTimeOpsNotices(withResult('roundno-backfill', {
    pending: 1, atLeast: true, tenants: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
  }));
  assert.ok(n.detail.includes('至少 1'), n.detail);
  assert.ok(n.detail.includes('a、b、c、d、e 等 7 个租户'), n.detail);
});

test('口径:查不了 → 「判不了」,绝不当成 0,也不冒充「还剩」', () => {
  const ns = oneTimeOpsNotices(withResult('pp-retire-cleanup', { pending: null, error: 'relation does not exist' }));
  assert.equal(ns.length, 1, '判不了被当成做完了(没出提醒)');
  assert.match(ns[0].title, /判不了/);
  assert.ok(ns[0].detail.includes('relation does not exist'));
  assert.doesNotMatch(ns[0].detail, /还剩/);
});

test('判不了的原因:Prisma 报错以换行开头、原因在最后一行 —— 不许取成空串', () => {
  // 形状照 E2E ③ 实撞的那条原样:取第一行的旧写法在这里拿到空串,提醒就说成「这一条这次没有被检查」。
  const prismaLike = Object.assign(
    new Error('\nInvalid `prisma.sweepRecord.findMany()` invocation:\n\n\nThe table `public.SweepRecord` does not exist in the current database.'),
    { code: 'P2021' },
  );
  const text = probeErrorText(prismaLike);
  assert.ok(text.includes('does not exist in the current database'), `没取到真正的原因:${text}`);
  assert.ok(text.startsWith('P2021 '), `没带错误码:${text}`);
  assert.doesNotMatch(text, /`/, '原因里留着反引号');
  assert.equal(probeErrorText(new Error('')), '未知错误');
  assert.equal(probeErrorText('plain'), 'plain');
});

test('口径:探针结果缺席(接线漏了一条)也算判不了', () => {
  const ns = oneTimeOpsNotices(allZero().filter((r) => r.key !== 'materialize-venues'));
  assert.equal(ns.length, 1);
  assert.match(ns[0].title, /判不了/);
  assert.ok(oneTimeOpsVerdict(allZero().filter((r) => r.key !== 'materialize-venues')).unknown.includes('materialize-venues'));
});

test('口径:前置没做完 → 后项照常出现并写「先做」;前置做完 → 不写', () => {
  const both = allZero().map((r) => (r.key === 'materialize-venues' || r.key === 'merge-legacy-categories' ? { ...r, pending: 1 } : r));
  const m = oneTimeOpsNotices(both).find((n) => n.key === 'oneTimeOps.materialize-venues');
  assert.ok(m, '前置没做完时后项被隐藏了');
  assert.match(m.detail, /先做:旧一级分类/);
  const only = oneTimeOpsNotices(withResult('materialize-venues', { pending: 1 }))[0];
  assert.doesNotMatch(only.detail, /先做/);
  // 前置判不了 = 前置没做完(与「判不了不当 0」同一口径)
  const unknownPre = allZero().map((r) => (r.key === 'materialize-venues' ? { ...r, pending: 1 } : r.key === 'merge-legacy-categories' ? { ...r, pending: null } : r));
  assert.match(oneTimeOpsNotices(unknownPre).find((n) => n.key === 'oneTimeOps.materialize-venues')!.detail, /先做/);
});

test('口径:部署前该做的,文案不假装还来得及', () => {
  const [n] = oneTimeOpsNotices(withResult('materialize-venues', { pending: 1 }));
  assert.match(n.detail, /本该在部署前做/);
});

test('口径:提醒文案不带 markdown(页面与告警都按纯文本显示)', () => {
  const everything = ONE_TIME_OPS.map((o) => ({ key: o.key, pending: 2, tenants: ['x'] }));
  for (const n of [...oneTimeOpsNotices(everything), ...oneTimeOpsNotices(ONE_TIME_OPS.map((o) => ({ key: o.key, pending: null })))]) {
    assert.doesNotMatch(`${n.title}${n.detail}`, /\*\*|`/, `${n.key} 的文案带了 markdown`);
  }
});

test('巡检结论:没做完与判不了分开数;detail 说人话', () => {
  const rs = allZero().map((r) => (r.key === 'lottery-drawdate' ? { ...r, pending: 4 } : r.key === 'sweep-token-contract' ? { ...r, pending: null } : r));
  const v = oneTimeOpsVerdict(rs);
  assert.deepEqual(v.pending, ['lottery-drawdate']);
  assert.deepEqual(v.unknown, ['sweep-token-contract']);
  assert.match(v.detail, /1 条没做完:六合彩期次缺开奖日期/);
  assert.match(v.detail, /1 条判不了/);
});

test('物化判据:只认「旧结构里有返水价目、新结构没有」', () => {
  assert.equal(hasLegacyRebatePending(null), false);
  assert.equal(hasLegacyRebatePending({}), false, '从没配过返水的租户(demo)被判成待做 —— 常亮');
  assert.equal(hasLegacyRebatePending({ gamePlane: { groups: { slots: { wagerBps: 5000 } } } }), false, '只有打码没有返水不该算');
  assert.equal(hasLegacyRebatePending({ gamePlane: { groups: { slots: { rebate: { mode: 'realtime' } } } } }), true);
  assert.equal(hasLegacyRebatePending({ gamePlane: { default: { rebate: { mode: 'daily' } } } }), true);
  assert.equal(hasLegacyRebatePending({ gamePlane: { games: { dice: { rebate: { mode: 'daily' } } } } }), true);
  assert.equal(hasLegacyRebatePending({ rebate: { mode: 'realtime' }, gamePlane: { groups: { slots: { rebate: {} } } } }), false, '已物化的租户仍被判待做');
});

test('写入闸(数同类):不是测试库又要写 → 必须显式确认;按库名 betting 判的旧写法拦不住 neondb', () => {
  assert.equal(productionWriteNeedsFlag('neondb', true), true, '线上 Neon 库没被拦');
  assert.equal(productionWriteNeedsFlag('betting', true), true);
  assert.equal(productionWriteNeedsFlag('betting_test', true), false);
  assert.equal(productionWriteNeedsFlag('betting_test_oneops_1', true), false);
  assert.equal(productionWriteNeedsFlag('neondb', false), false, 'dry-run 也被拦了 —— 线上先看报告会做不了');
});

// ── ④ 接线 ────────────────────────────────────────────────────────────────────

test('接线:服务状况页的运行期提醒调了探针', () => {
  const body = regionFrom(read('src/lib/serviceHealth.ts'), 'async function runtimeNoticesAll(', 'async function secretNotices(', '运行期提醒产出口');
  assert.ok(body.includes('oneTimeOpsNotices(await probeOneTimeOps())'), '运行期提醒没接探针 —— 页面上永远看不到一次性动作');
});

test('接线:巡检任务在调度表里,调同一个探针,并报告警', () => {
  const job = JOBS.find((j) => j.key === 'one-time-ops-watch');
  assert.ok(job, '巡检任务没进 JOBS —— 它永远不会被执行');
  assert.equal(JOB_AREA['one-time-ops-watch'], 'upkeep');
  const body = regionFrom(read('src/lib/scheduler.ts'), "key: 'one-time-ops-watch'", 'return { pending: v.pending', '巡检任务体');
  assert.ok(body.includes('oneTimeOpsVerdict(await probeOneTimeOps())'), '巡检任务没调探针');
  assert.ok(body.includes('reportCondition('), '巡检任务没接告警');
});

test('降级:只在判不了时变黄;没做完的不许让任务变黄(提醒栏已列出)', () => {
  const pred = DEGRADED_OF['one-time-ops-watch'];
  assert.ok(pred, '降级判据没登记');
  assert.equal(pred({ pending: ['materialize-venues'], unknown: [], detail: 'x' }), null, '没做完让任务变黄了 —— 一屏两处');
  assert.ok(pred({ pending: [], unknown: ['pp-retire-cleanup'], detail: 'x' }), '探针查不了,任务没变黄');
  assert.equal(pred({ pending: [], unknown: [], detail: 'x' }), null);
});
