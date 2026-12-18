import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';

// §3.3/§3.4 的接线守卫。行为(命中/失效/停用闸绕过/防串改)由 e2e-cache-invalidation
// 真跑;这里钉「接错地方」和「被悄悄接回去」的形态(纪律 ②⁗)。

test('全仓禁止 React cache():tsx/CJS 下它是 undefined,会让整批测试文件静默零执行', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200, `只扫到 ${files.length} 个文件 —— 扫描面可能塌了`);
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    // 只认「从 react 导入 cache」这个形态;普通词 cache 满仓都是
    if (/import\s*\{[^}]*\bcache\b[^}]*\}\s*from\s*['"]react['"]/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, [], '这些文件从 react 导入了 cache —— 用 versionedCache(2026-08-08 的 19 文件零执行教训)');
});

test('停用闸只许走 Fresh 直读:tenant.ts 之外不许再用行版判停用', () => {
  // 租户行进缓存后(§3.3),行版 tenantSuspended(row) 的输入可能滞后 10s ——
  // 停用后还能下注 10 秒,正是批五刚关掉的那扇门。
  const files = repoFiles(/^src\/.*\.tsx?$/).filter((f) => !f.endsWith('src/lib/tenant.ts') && !f.endsWith('lib/tenant.ts'));
  // 前置断言(T08 · S-06):下面是「零命中」断言,扫描面塌成 0 时它恒绿;上一条测试的前置断言
  // 守的是它自己那一次遍历。钉在排除之后的这一份上 —— 排除条件写宽了也要红。
  // 两个已知实例各占 `.ts` / `.tsx` 一侧。
  assert.ok(files.length > 200, `前置断言:扫描面为空或塌了,只扫到 ${files.length} 个 src 文件`);
  for (const known of ['src/lib/deposits.ts', 'src/app/layout.tsx']) {
    assert.ok(files.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了一侧`);
  }
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const [i, line] of src.split('\n').entries()) {
      if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) continue;
      // 完整名边界:tenantSuspendedFresh( 不许被当成 tenantSuspended( 误放行(前缀坑)
      if (/\btenantSuspended\(/.test(line) || /\bassertTenantOperational\(/.test(line)) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [], '这些地方在用行版停用判定 —— 改用 tenantSuspendedFresh / assertTenantOperationalFresh');
});

test('前置自检:Fresh 判定真的直读 status,没有偷吃缓存', () => {
  const src = readFileSync('src/lib/tenant.ts', 'utf8');
  const i = src.indexOf('export async function tenantSuspendedFresh');
  assert.ok(i > 0, 'tenantSuspendedFresh 没找到 —— 守卫锚点丢了');
  const body = src.slice(i, src.indexOf('\n}', i));
  assert.match(body, /prisma\.tenant\.findUnique/, 'Fresh 判定没有直读数据库');
  assert.doesNotMatch(body, /cachedTenant/, 'Fresh 判定在读缓存 —— 它存在的唯一理由就是不读缓存');
});

test('缓存键按租户隔离:目录两面的 get 都以 tenantId 为键', () => {
  // 键不带租户 = 一个租户的目录喂给所有租户(隔离红线)。钉调用点,不钉机制。
  const games = readFileSync('src/lib/games.ts', 'utf8');
  assert.match(games, /publishedMetaCache\.get\(tenantId\)/, '游戏目录面的键不是 tenantId');
  const cats = readFileSync('src/lib/gameCategories.ts', 'utf8');
  assert.match(cats, /categoryRowsCache\.get\(tenantId \?\? '_platform'\)/, '分类映射面的键不是 tenantId');
});

test('查询计数中间件必须在写回 globalForPrisma 之前判断复用(dev 热重载防重复计数)', () => {
  const src = readFileSync('src/lib/prisma.ts', 'utf8');
  const reuseAt = src.indexOf('const reusedClient');
  const writeBackAt = src.indexOf('globalForPrisma.prisma = prisma');
  assert.ok(reuseAt > 0 && writeBackAt > 0, '锚点丢了');
  assert.ok(reuseAt < writeBackAt, '复用判断跑到写回之后 —— dev 下中间件永远不装(或反复装)');
});

test('「数据库压力 / 缓存」卡真的进了平台服务视图', () => {
  const src = readFileSync('src/lib/serviceHealth.ts', 'utf8');
  // 断言**这张卡在数组里**,而不是整条数组字面量长什么样(2026-09-04 task-09 改):
  // 照抄整条字面量的话,每加一行服务这条就红一次 —— 而它要守的从来只有「dbLoadService 有没有被渲染」。
  const arr = regionFrom(src, 'platform: [APP,', '], tenants:', '平台服务数组');
  assert.match(arr, /dbLoadService\(\)/, '平台视图没渲染数据库压力卡 —— 水位装了没人看得见');
});

// ── §3.4 表体积水位:判据两个方向都钉(该黄的黄 · 正常的不许黄)────────────────

test('表体积水位:超 20GB 报黄并点名哪张表', () => {
  const msg = DEGRADED_OF['table-size-watch']?.({ tables: [{ table: 'Posting', gb: 25.5 }, { table: 'GameRound', gb: 3 }] });
  assert.ok(msg && msg.includes('Posting') && msg.includes('25.5'), String(msg));
  assert.ok(msg && !msg.includes('GameRound'), '没超的表不许被点名 —— 点了运营会去查错表');
});

test('表体积水位:全部在阈值内不许黄(永远黄着的行会让整页没人看)', () => {
  assert.equal(DEGRADED_OF['table-size-watch']?.({ tables: [{ table: 'Posting', gb: 19.9 }] }), null);
  assert.equal(DEGRADED_OF['table-size-watch']?.({ tables: [] }), null);
  assert.equal(DEGRADED_OF['table-size-watch']?.(null), null, '坏 summary 不该把任务标黄(会指向错误的排查方向)');
});

// ── §3.4③ 明细归档:口径同源守卫 ─────────────────────────────────────────────

test('保留期必须 ≥ 可验证窗口 —— 反了 = 承诺 90 天而 90 天前就删了', async () => {
  const { VERIFY_WINDOW_DAYS, DETAIL_RETENTION_DAYS } = await import('../src/lib/detailRetention');
  assert.equal(VERIFY_WINDOW_DAYS, 90, '窗口是对玩家的公开承诺(2026-08-26 用户定 90)—— 改它先过产品');
  assert.ok(DETAIL_RETENTION_DAYS >= VERIFY_WINDOW_DAYS, `保留 ${DETAIL_RETENTION_DAYS} < 窗口 ${VERIFY_WINDOW_DAYS}`);
});

test('玩家公平性弹窗的承诺天数来自常量,不许手抄数字', () => {
  const src = readFileSync('src/app/games/[game]/GamePlay.tsx', 'utf8');
  assert.match(src, /\{VERIFY_WINDOW_DAYS\} 天/, '弹窗没有引用 VERIFY_WINDOW_DAYS —— 手抄的数字必然与归档口径漂移');
  assert.match(src, /import \{ VERIFY_WINDOW_DAYS \} from '@\/lib\/detailRetention'/, '常量没从同源模块导入');
});

test('归档删除线来自同一个口径模块(不许在任务里另写一个天数)', () => {
  const src = readFileSync('src/lib/scheduler.ts', 'utf8');
  const i = src.indexOf("key: 'detail-archive'");
  assert.ok(i > 0, 'detail-archive 任务没找到 —— 守卫锚点丢了');
  const body = src.slice(i, src.indexOf('\n  },', i));
  assert.match(body, /retentionCutoff\(now\)/, '归档没用 retentionCutoff —— 口径出现第二份');
  assert.match(body, /status <> 'PENDING'/, '彩票注单的删除没排除 PENDING —— 会把卡单证据删掉');
});

// ── 命中率水位:先过流量门槛(2026-08-31 由一次实机截图反推)────────────────────

test('低流量下不许报"命中率过低" —— 那会变成一张永远黄着的卡', () => {
  // 实测:同一套缓存密集读 200 轮命中率 100%;而演示期生产(几乎没流量)显示 0~25%,
  // 于是卡片一直黄着。两者差别是**流量**不是缓存好坏,而"永远黄着的行"等于没有信号。
  const src = readFileSync('src/lib/serviceHealth.ts', 'utf8');
  const i = src.indexOf('export function dbLoadService');
  assert.ok(i > 0, 'dbLoadService 没找到 —— 守卫锚点丢了');
  const body = src.slice(i, src.indexOf('\n}', i));
  assert.match(body, /f\.readsPerMinute >= HIT_RATE_MIN_RPM/, '判命中率之前没有过流量门槛');
  assert.match(body, /流量低,不判/, '流量不足时没有在文案里说明为什么不下结论');
});

test('流量门槛由 TTL 推出来,且缓存面真的在报读速率', async () => {
  const { HIT_RATE_MIN_RPM, cacheFaceStats } = await import('../src/lib/versionedCache');
  // 快照 TTL 10 秒:平均每 2 秒读一次(30 次/分)时,一个 TTL 窗口内才有约 5 次读。
  assert.equal(HIT_RATE_MIN_RPM, 30, '门槛值改了就要同步改它的推导说明(它不是拍的)');
  for (const f of cacheFaceStats()) {
    assert.equal(typeof f.readsPerMinute, 'number', `${f.name} 没有报读速率,门槛判不了`);
  }
});
