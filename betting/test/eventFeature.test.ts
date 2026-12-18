import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withinDataBoundary, windowDaysOf, DAY_MS } from '../src/lib/eventFeatureSpec';
import { METRIC_META, METRIC_KEYS, type MetricKey } from '../src/lib/profileMetricDefs';
import { snapshotMetricKeys } from '../src/lib/profileSnapshot';
import { approximatedFeatures } from '../src/lib/featuresExport';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
}).join('\n');

// 行为特征(事件仓一期 批 B)。
//
// 这一批**唯一**会静默产出错数据的地方:事件流的行超过保留期会被删,
// 对删掉的区间做 COUNT 得 0 —— 与「他没做过」不可分辨,且会进画像、进训练集。
// 所以边界判定是纯函数,单测直接喂真实参数跑。

const D = (daysAgo: number, from = Date.UTC(2026, 7, 4)) => new Date(from - daysAgo * DAY_MS);

test('窗口在保留期内 → 可以取数', () => {
  const now = D(0);
  assert.deepEqual(
    withinDataBoundary({ windowDays: 30, retentionDays: 90, availableFrom: null, asOf: now, now }),
    { ok: true },
  );
});

test('**窗口刚好等于保留期时要能取数** —— 差几毫秒不能把一个窗口判死', () => {
  // 2026-08-04 真跑抓到:`asOf` 是入参、「真实当下」是分支里现取的,天然差几毫秒,
  // 于是 d90 + 90 天保留算出 90.0000001 天,`> 90` 恒成立 —— 那个窗口永远数据不足。
  const asOf = D(0);
  const now = new Date(asOf.getTime() + 5); // 晚 5 毫秒,真实调用里就是这样
  assert.deepEqual(
    withinDataBoundary({ windowDays: 90, retentionDays: 90, availableFrom: null, asOf, now }),
    { ok: true },
    'd90 窗口在 90 天保留期下被判成数据不足 —— 这个特征窗口等于白注册');
  // 但真的超出一天就该拒
  assert.equal(
    withinDataBoundary({ windowDays: 90, retentionDays: 90, availableFrom: null, asOf: D(2), now }).ok,
    false, '窗口整体前移两天、明显超出保留期,却仍判成完整');
});

test('**保留期被调小,长窗口立刻变数据不足**(它是环境变量,不是常量)', () => {
  const now = D(0);
  const v = withinDataBoundary({ windowDays: 90, retentionDays: 7, availableFrom: null, asOf: now, now });
  assert.equal(v.ok, false, '保留期只剩 7 天,却说 90 天窗口的数据完整 —— 会静默少算 90%%');
  assert.match((v as { reason: string }).reason, /保留期/);
});

test('**回算到过去时,短窗口一样可能整段被删**(只判「窗口有多长」会漏掉这一整类)', () => {
  // 训练集导出走的正是这条路:回算到半年前,窗口只要 30 天 ——
  // 但那 30 天距今已经 200+ 天,早被归档删光了。
  const now = D(0);
  const v = withinDataBoundary({ windowDays: 30, retentionDays: 90, availableFrom: null, asOf: D(200), now });
  assert.equal(v.ok, false,
    '回算到 200 天前的 30 天窗口被判成数据完整 —— 那段数据已经不存在,查出来会是 0');

  // 对照:asOf 就是现在时,同样的窗口是可以的 —— 证明判据不是「一律拒绝短窗口」
  assert.deepEqual(
    withinDataBoundary({ windowDays: 30, retentionDays: 90, availableFrom: null, asOf: now, now }),
    { ok: true },
  );
});

test('**可用起始日之前没有采集,不是 0**', () => {
  const now = D(0);
  const from = D(10); // 10 天前才开始采集
  // 30 天窗口会跨过起始日 → 数据缺一截
  const v = withinDataBoundary({ windowDays: 30, retentionDays: 90, availableFrom: from, asOf: now, now });
  assert.equal(v.ok, false, '窗口跨过了「还没开始采集」的日子,却当成数据完整');
  assert.match((v as { reason: string }).reason, /起始日/);

  // 5 天窗口完全落在起始日之后 → 可以
  assert.deepEqual(
    withinDataBoundary({ windowDays: 5, retentionDays: 90, availableFrom: from, asOf: now, now }),
    { ok: true },
  );
});

test('lifetime 不适用于行为特征(没有窗口下界)', () => {
  assert.equal(windowDaysOf('lifetime'), null);
  assert.equal(windowDaysOf('d30'), 30);
  assert.equal(windowDaysOf('d90'), 90);
});

test('三个行为特征已进注册表,来源标成 events', () => {
  const behav: MetricKey[] = ['loginCount', 'visitCount', 'gameLaunchCount'];
  for (const k of behav) {
    assert.ok(METRIC_KEYS.includes(k), `${k} 不在指标清单里`);
    assert.equal(METRIC_META[k].source, 'events', `${k} 的血缘没标成 events —— 改事件流时找不到它`);
    assert.equal(METRIC_META[k].pointInTimeRecomputable, true,
      `${k} 标成不可回算 —— 事件表只追加,它是可回算的;缺失由 availableFrom/保留期表达,不是靠这个位`);
  }
  // **每一个 events 血缘的特征都必须声明可用起始日** —— 这是「数同类」的机械化。
  //
  // 2026-08-04 交付时只给访问次数加了闸,登录/游戏启动漏了,而三者失败形态完全相同:
  // 窗口跨到「还没开始记」的日子 → COUNT 出一个偏小但看起来完整的数 → 进画像进训练集。
  // 判据不是「这个特征新不新」,是「**这段窗口有没有数据**」——
  // 只要数据源是事件流,就一定有一个「从哪天开始才有」的日子。
  for (const k of behav) {
    const from = METRIC_META[k].availableFrom;
    assert.ok(from, `${k} 没声明可用起始日 —— 它开始入库之前的窗口会被数成 0,`
      + '与「这个人不活跃」不可分辨(2026-08-05 盘点当场抓到两个漏的)');
    assert.match(from!, /^\d{4}-\d{2}-\d{2}$/, `${k} 的可用起始日格式不对`);
  }
});

test('**新增 events 特征不许漏可用起始日** —— 判据落在血缘上,不靠人记得', () => {
  // 上一条只覆盖今天这三个;这一条覆盖**将来加的每一个**。
  const evented = METRIC_KEYS.filter((k) => METRIC_META[k].source === 'events');
  assert.ok(evented.length >= 3, '守卫扫错了:events 血缘的指标少于预期');
  const missing = evented.filter((k) => !METRIC_META[k].availableFrom);
  assert.deepEqual(missing, [],
    `这些 events 特征没有可用起始日:${missing.join(', ')} —— `
    + '事件流的数据一定有一个「从哪天开始才有」的日子,不声明就等于宣称「一直都有」');
});

test('**接进既有体系就该白拿**:快照自动包含、导出不当近似', () => {
  const keys = snapshotMetricKeys();
  for (const k of ['loginCount:d30', 'loginCount:d90', 'visitCount:d30', 'gameLaunchCount:d30']) {
    assert.ok(keys.includes(k), `${k} 没进每日快照 —— 训练集就取不到它`);
  }
  // 缺失 ≠ 近似:近似名单是「拿现值冒充历史」的那一类(如注册地国家)。
  const approx = approximatedFeatures();
  for (const k of ['loginCount', 'visitCount', 'gameLaunchCount']) {
    assert.ok(!approx.includes(k), `${k} 进了近似特征名单 —— 它是精确值,缺的那段返回数据不足而不是近似`);
  }
});

test('**取数层真的走了边界判定**(纯函数守卫不覆盖接线,纪律 ②⁗)', () => {
  const src = code(read('src/lib/profileMetrics.ts'));
  assert.match(src, /withinDataBoundary\(\{/, '取数层没调边界判定 —— 判定写对了但没人用,故障形态一模一样');
  assert.match(src, /retentionDays: retention/, '保留期不是运行时取的 —— env 调小不会生效');
  assert.match(src, /now: realNow/,
    '边界判定拿 asOf 当「现在」了 —— 回算到过去时会把早已删除的窗口判成完整');
  assert.match(src, /setVal\(byKey, key, uid, \{ noData: true \}\)/,
    '越界时没落 noData —— 那就会落 0,而 0 与「他没做过」不可分辨');
});

test('去重访问数**跨所有带访问标识的事件型**,不是只数页面浏览', () => {
  const src = code(read('src/lib/profileMetrics.ts'));
  const seg = src.slice(src.indexOf("load('visitCount'"), src.indexOf("load('visitCount'") + 700);
  assert.match(seg, /COUNT\(DISTINCT "visitId"\)/, '不是按访问去重');
  assert.doesNotMatch(seg, /"type"\s*=/,
    '按事件型过滤了 —— 只数页面浏览会漏掉「直接落在充值页并提交」这类只有一个动作的访问');
});
