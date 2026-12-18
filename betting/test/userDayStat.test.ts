import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repoFiles } from './scanFiles';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localDay } from '../src/lib/analyticsArchive';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// 「归档不是垃圾回收」——超过保留期的行为数据被压成日聚合之后,必须还查得到。
//
// 2026-08-03 盘点查出的形态:界面对运营说「更早的原始行已被压成日聚合」,
// 而 `UserDayStat` **全仓零读取方** —— 压完就再也查不到了。
// 等于每天都在删原始数据、换一份没人能看的副本,而界面在替这件事打包票。

test('日聚合的天键按**租户本地日**,不是 UTC 日', () => {
  // 租户默认 UTC+8。北京时间 8 月 4 日 01:00 = UTC 8 月 3 日 17:00。
  const at = new Date('2026-08-03T17:00:00.000Z');
  assert.equal(localDay(at, 480).toISOString().slice(0, 10), '2026-08-04',
    '按 UTC 归成 08-03 的话,与本页其余口径(概览的每日活跃、漏斗日界)差 8 小时,而且不会报错');
  assert.equal(localDay(at, 0).toISOString().slice(0, 10), '2026-08-03');
});

test('**同一个 UTC 日窗口会跨两个租户本地日** —— 归属由每一行自己的时刻决定', () => {
  // 这正是「窗口只是分批粒度、不是归属依据」的行为表述。
  const early = new Date('2026-08-03T02:00:00.000Z');  // 北京 08-03 10:00
  const late = new Date('2026-08-03T17:00:00.000Z');   // 北京 08-04 01:00
  assert.notEqual(localDay(early, 480).getTime(), localDay(late, 480).getTime(),
    '两条落在同一 UTC 日的事件被归到同一天 —— 那就是把窗口当成了归属');
});

test('归档天键真的接了租户时区(纯函数写对、接错地方,故障形态一样)', () => {
  const src = read('src/lib/analyticsArchive.ts');
  assert.match(src, /tenantTzOffsetMin/, '没取租户时区');
  assert.match(src, /day: v\.day/, 'upsert 没用逐行算出来的天键');
  assert.doesNotMatch(src, /day: from\b/, '又退回用窗口起点当天键了');
});

test('**`UserDayStat` 必须有读取方** —— 只写不读的归档等于删数据', () => {
  // **走共享扫描面**(纪律 ②ᶻ″):裸 `git ls-files` 有两个坑,这个守卫两个都踩过 ——
  // ① 新加的文件在 add 之前不在集合里,守卫对新代码是瞎的;
  // ② 已删但仍被跟踪的文件照样会被列出来,直接读会 ENOENT,
  //    于是守卫**红在一个与它要守的东西完全无关的原因上**(2026-08-08 删 v2 草稿层时实撞)。
  const files = repoFiles(/^src\/.+\.tsx?$/);
  assert.ok(files.length >= 200, `只扫到 ${files.length} 个文件 —— 守卫多半在空转`);

  const readers = files.filter((f) => {
    if (f === 'src/lib/analyticsArchive.ts') return false;   // 写入方自己不算
    if (f === 'src/lib/reporting.ts') return false;          // 只是把它列进捕获排除名单
    return /prisma\.userDayStat\.(findMany|findUnique|findFirst|count|aggregate|groupBy)/.test(read(f));
  });
  assert.ok(readers.length > 0,
    'UserDayStat 又变成只写不读了 —— 归档 job 每天把超期的原始行删掉换成这张表,'
    + '没有读取方就意味着那些数据实际上消失了,而界面还在说「已被压成日聚合」');
});

test('读取方要接到界面上,而不是停在 lib 里', () => {
  assert.ok(read('src/app/api/admin/analytics/history/route.ts').includes('historyOverview'), '接口没了');
  const ui = read('src/app/admin/analytics/AnalyticsClient.tsx');
  assert.match(ui, /analytics\/history/, '页面没有调这条接口');
  assert.match(ui, /历史\(日聚合\)/, '页面上没有这个入口');
});

test('页面不许再说「只保留 90 天」而不说更早的去了哪', () => {
  const ui = read('src/app/admin/analytics/AnalyticsClient.tsx');
  assert.doesNotMatch(ui, /只保留最近 90 天的原始记录。"/,
    '那句话把「删了」说成了「看不到」,运营会以为是查询条件的问题');
});

test('日聚合答不了的问题要明说,不许给近似值', () => {
  // 归档只留了每人每天的浏览**总数**,没留是哪个页面。给一个"热门页面"的近似值
  // 就是下一个假绿 —— 少给一栏是诚实。
  const q = read('src/lib/analyticsQuery.ts');
  // **从接口开始切,不是从函数开始** —— 2026-08-03 证伪实测:只切函数体的话,
  // 在返回类型里凭空加一个 topPages 照样绿(用例走不到守卫的那一行,纪律 ②‴)。
  const seg = q.slice(q.indexOf('export interface HistoryResult'));
  assert.doesNotMatch(seg, /topPages/, '历史段落里出现了热门页面 —— 日聚合里没有这个信息');
  assert.match(q, /missing:/, '没有把「这一段缺什么」告诉调用方');
});
