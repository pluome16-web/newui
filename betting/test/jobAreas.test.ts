import test from 'node:test';
import assert from 'node:assert/strict';
import { JOBS } from '../src/lib/scheduler';
import { JOB_AREA, JOB_AREAS, AREA_ORDER, areaOf, areaBreakdown, areaSummaryText } from '../src/lib/jobAreas';

// 定时任务的业务归属(2026-09-12,PO 定)。服务状况页那张「定时任务调度循环」卡片
// 与任务表的「业务」列都从这张表算,所以它漏一条 = 页面上那条任务凭空不属于任何业务,
// 而**总数对不上这件事没有人会去核**。两个方向都钉(纪律:登记表要会自清洁)。

test('前置断言:任务注册表不是空的', () => {
  // 扫描面塌了的话,下面两条会在零元素上恒真(纪律 ②ᶻ″ 的同一个坑)。
  assert.ok(JOBS.length >= 20, `只数到 ${JOBS.length} 条任务,注册表取数不对`);
});

test('每条定时任务都登记了业务域 —— 漏一条就红', () => {
  const missing = JOBS.filter((j) => areaOf(j.key) === null).map((j) => j.key);
  assert.deepEqual(missing, [],
    `这些任务没在 jobAreas.JOB_AREA 里登记业务域:${missing.join(', ')}\n` +
    '新加任务要同时加一行 —— 漏了的表现是它在服务状况页的分业务计数里消失,不报错。');
});

test('登记表里没有死键 —— 任务删了这里也要删', () => {
  const keys = new Set(JOBS.map((j) => j.key));
  const dead = Object.keys(JOB_AREA).filter((k) => !keys.has(k));
  assert.deepEqual(dead, [],
    `这些 key 已经不是真任务了:${dead.join(', ')} —— 陈旧登记会让人以为那条任务还在跑`);
});

test('实时返水那条任务归在「返水与优惠」—— 这是本次改动的由来', () => {
  // `promo-dispatch`(活动事件投递)是实时返水真正的驱动者。它的名字里既没有「返水」
  // 也没有「计提」—— 2026-09-12 worker 停摆时,正是没人把这两件事连起来,
  // 玩家返水一整天没计提。把它归错(比如归进「数据维护」)就等于把那个坑固化。
  assert.equal(areaOf('promo-dispatch'), 'rewards', 'promo-dispatch 不在「返水与优惠」下了');
  assert.equal(areaOf('rebate-daily'), 'rewards', 'rebate-daily 不在「返水与优惠」下了');
});

test('域名表与展示顺序同源,且每个域都有人话名', () => {
  assert.deepEqual(AREA_ORDER, Object.keys(JOB_AREAS), '展示顺序与域名表脱钩了');
  for (const a of AREA_ORDER) {
    assert.ok(JOB_AREAS[a] && JOB_AREAS[a].length > 0, `域 ${a} 没有人话名`);
    assert.ok(!/^[a-z]+$/.test(JOB_AREAS[a]), `域 ${a} 的名字还是英文 key,运营看不懂`);
  }
});

test('摘要里的数字是算出来的,不是手写的', () => {
  // 喂一份自造的 key 列表:如果哪天有人把摘要改成写死的文案,这条会红。
  const text = areaSummaryText(['promo-dispatch', 'rebate-daily', 'lottery-tick']);
  assert.match(text, /共 3 条/, `摘要没按传入的条数算:${text}`);
  assert.match(text, /返水与优惠 2/, `摘要没按域聚合:${text}`);
  assert.match(text, /六合彩 1/, `摘要漏了只有一条的域:${text}`);
  // 零条的域不许出现 —— 否则卡片上会挂一排「xx 0 条」的噪音。
  assert.ok(!text.includes('数据维护'), `零条的域不该出现:${text}`);
});

test('breakdown 按展示顺序给,不按字典序', () => {
  const rows = areaBreakdown(['table-size-watch', 'promo-dispatch', 'ledger-audit']);
  assert.deepEqual(rows.map((r) => r.area), ['rewards', 'ledger', 'upkeep'],
    '顺序没按 AREA_ORDER —— 页面上业务域的排列会随数据变');
});
