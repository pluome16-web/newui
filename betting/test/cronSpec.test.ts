import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyCron, OVERDUE_FACTOR, DEAD_FACTOR, RUNNING_LEASE_MS, cronStatusLabel, DEGRADED_FACT_KEYS } from '../src/lib/cronSpec';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const NOW = Date.UTC(2026, 7, 3, 12, 0, 0);
const at = (msAgo: number) => new Date(NOW - msAgo);
const ok = (ranAtMsAgo: number) => JSON.stringify({ ok: true, ranAt: at(ranAtMsAgo).toISOString(), summary: {} });
const MIN = 60_000;

// ── 判定层:喂真实数据形状进去跑,不 grep 源码(纪律 ②ˣ)────────────────────

test('从来没跑过 → 停止,且文案要指向真正的原因(调度器载体没起来)', () => {
  const v = classifyCron(null, 15_000, NOW);
  assert.equal(v.status, 'down');
  assert.equal(v.ok, null);
  assert.equal(v.lastRunAt, null);
  // 2026-09-12 改名:`watch:chain` → `worker`。钉的仍是「有没有告诉运营该去启动什么」。
  assert.match(v.detail, /npm run worker/, '没告诉运营该去启动什么 —— 这正是这条判定存在的意义');
  assert.doesNotMatch(v.detail, /暂无数据|暂无记录/, '「暂无数据」会被读成「还没轮到它」,而实情是整个调度器没在跑');
  // 实机验收改:这句会在 22 行里重复出现,长了就是噪音 + 横向滚动条。
  assert.ok(v.detail.length <= 40, `逐行说明 ${v.detail.length} 字,太长 —— 完整解释归页面顶部的横幅说一次`);
});

test('刚跑完 → 正常', () => {
  const v = classifyCron({ updatedAt: at(10_000), value: ok(10_000) }, 15_000, NOW);
  assert.equal(v.status, 'up');
  assert.equal(v.ok, true);
});

test('超过两个周期 → 延迟;超过六个周期 → 停止', () => {
  const iv = 10 * MIN;
  const warn = classifyCron({ updatedAt: at(iv * OVERDUE_FACTOR + 2 * MIN), value: ok(0) }, iv, NOW);
  assert.equal(warn.status, 'warn', '超过两个周期还算正常的话,一条停了半小时的任务会一直绿着');
  const dead = classifyCron({ updatedAt: at(iv * DEAD_FACTOR + 2 * MIN), value: ok(0) }, iv, NOW);
  assert.equal(dead.status, 'down');
  assert.equal(dead.ok, true, '「上一次是成功的」与「现在已经停了」是两件事,不能混成一个字段');
});

test('**间隔不同的任务,判据要跟着它自己的间隔走**', () => {
  // 同样是「3 小时没跑」:15 秒一轮的任务早该报警,24 小时一轮的任务完全正常。
  // 用一个固定阈值的话,必然要么放过前者、要么冤枉后者。
  const threeHours = 3 * 3_600_000;
  assert.equal(classifyCron({ updatedAt: at(threeHours), value: ok(0) }, 15_000, NOW).status, 'down');
  assert.equal(classifyCron({ updatedAt: at(threeHours), value: ok(0) }, 24 * 3_600_000, NOW).status, 'up');
});

test('上一次执行失败 → 停止,且把原因原样带出来', () => {
  const v = classifyCron({ updatedAt: at(1000), value: JSON.stringify({ ok: false, error: '连不上 RPC' }) }, 15_000, NOW);
  assert.equal(v.status, 'down');
  assert.equal(v.ok, false);
  assert.match(v.detail, /连不上 RPC/, '失败原因被吞掉的话,运营只知道红了,不知道红在哪');
});

test('正在跑 → 正常;挂着「运行中」超过租约 → 停止(持有进程多半崩了)', () => {
  const live = classifyCron({ updatedAt: at(5000), value: 'running' }, 15_000, NOW);
  assert.equal(live.status, 'up');
  assert.equal(live.running, true);

  const stuck = classifyCron({ updatedAt: at(RUNNING_LEASE_MS + MIN), value: 'running' }, 15_000, NOW);
  assert.equal(stuck.status, 'down');
  assert.equal(stuck.running, false, '还报「运行中」的话,一个卡死的任务会永远显示健康');
});

test('结果读不出来 → 说不知道,不许猜成功', () => {
  const v = classifyCron({ updatedAt: at(1000), value: '{截断的 JSO' }, 15_000, NOW);
  assert.equal(v.status, 'warn');
  assert.equal(v.ok, null, '读不出来就当成功,是最典型的假绿');
});

// ── 接线层:纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)────────────────

test('**服务状况页真的在显示定时任务** —— 这一页此前只看四个常驻进程', () => {
  const health = read('src/lib/serviceHealth.ts');
  assert.match(health, /export async function cronHealth/, '取数函数没了');
  assert.match(health, /classifyCron/, '取数层没用判定层 —— 那就是又写了一份口径');
  assert.match(health, /cron: await cronHealth\(\)/, '平台视图没把定时任务带出来,页面拿不到');

  const ui = read('src/app/admin/services/ServicesClient.tsx');
  assert.match(ui, /d\.cron/, '页面没有渲染定时任务');
  assert.match(ui, /后台定时任务/, '页面上没有这块区域');
});

test('**任务清单必须来自调度器注册表,不许页面或取数层手抄**', () => {
  // 手抄的那份必然漂移,而漂移的形态是「新加的任务在这一页看不见」——
  // 也就是它悄悄停了没人知道,正是这条守卫要防的东西。
  const health = read('src/lib/serviceHealth.ts');
  assert.match(health, /import\('\.\/scheduler'\)/, '没有从调度器取清单');
  assert.match(health, /JOBS\.map/, '没有遍历注册表');

  const ui = read('src/app/admin/services/ServicesClient.tsx');
  const scheduler = read('src/lib/scheduler.ts');
  const keys = [...scheduler.matchAll(/^    key: '([a-z0-9-]+)',$/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 20, `只解析到 ${keys.length} 条任务 —— 解析多半失效了`);
  for (const k of keys) {
    assert.ok(!ui.includes(`'${k}'`), `页面里硬编码了任务 ${k} —— 清单必须由服务端从注册表下发`);
  }
});

test('**每条任务都要有运营看得懂的名字**', () => {
  const scheduler = read('src/lib/scheduler.ts');
  const keys = [...scheduler.matchAll(/^    key: '([a-z0-9-]+)',\n    name: '([^']+)',$/gm)];
  const allKeys = [...scheduler.matchAll(/^    key: '([a-z0-9-]+)',$/gm)];
  assert.equal(keys.length, allKeys.length,
    `${allKeys.length} 条任务里只有 ${keys.length} 条紧跟着 name —— 缺名字的那条在页面上会显示成一个技术代号`);
  for (const [, key, name] of keys) {
    assert.ok(!/^[a-z0-9-]+$/.test(name), `任务 ${key} 的名字「${name}」还是技术代号,对运营不构成信息`);
  }
});

test('页面不许再用「定时任务」的口吻去描述一张租户表', () => {
  // 原来那张**租户**列表的空态写着「没有已注册的定时任务 —— 出现此提示请联系技术」。
  // 一句关于定时任务的肯定结论,依据却与定时任务无关 —— 与链上对账那条假绿同形。
  const ui = read('src/app/admin/services/ServicesClient.tsx');
  assert.doesNotMatch(ui, /没有已注册的定时任务/, '那句错位的空态又回来了');
});

test('全部没跑过时,页面要用一条横幅说清根因,而不是 22 行重复同一句话', () => {
  const ui = read('src/app/admin/services/ServicesClient.tsx');
  assert.match(ui, /调度器没有在运行/, '缺少根因横幅');
  assert.match(ui, /every\(\(c\) => !c\.lastRunAt\)/, '横幅没有按「全部没跑过」这个条件出现');
  assert.match(ui, /ellipsis: true/, '说明列没有收口,会撑出横向滚动条');
});

// ── 「跑完了但没干成事」(2026-08-06 三方游戏盘点)────────────────────────────
//
// 调度器此前只有「抛异常 = 失败」一个判据,而本项目几乎每条周期任务都刻意不让局部
// 失败冒泡(那是对的:一天拉不到不该打断另外六天)。于是失败降级成 summary 里的一个
// 计数,`ok` 恒 true,服务状况页恒绿 —— 对方接口挂一个月都没有任何信号。
//
// 这一组断言全部**喂真实的 summary 形状进去跑**,不 grep 源码(纪律 ②ˣ):
// grep 能证明 `degradedOf` 这个符号出现过,永远证明不了它此刻会不会返回非 null。

const HOUR_MS = 60 * MIN;
const degraded = (ranAtMsAgo: number, reason: string) =>
  JSON.stringify({ ok: true, ranAt: at(ranAtMsAgo).toISOString(), summary: {}, degraded: reason });

test('**降级 = 黄灯**,而不是继续显示「正常」', () => {
  const v = classifyCron({ updatedAt: at(MIN), value: degraded(MIN, '3 天的对账单没拉到') }, HOUR_MS, NOW);
  assert.equal(v.status, 'warn', '跑完了但没干成事,却还显示绿灯 —— 这正是本次要修的那件事');
  assert.equal(v.ok, true, 'run() 确实没抛异常,不该谎报成崩了(排查方向会被带偏)');
  assert.equal(v.degraded, '3 天的对账单没拉到');
  assert.match(v.detail, /3 天的对账单没拉到/, '原因没出现在运营看得到的那句话里');
});

test('降级压过「延迟」——两者都是黄灯,但只有降级是可操作的', () => {
  // age 落在 overdue 与 dead 之间:不加 degraded 时本该是「延迟」
  const late = HOUR_MS * OVERDUE_FACTOR + 2 * MIN;
  const plain = classifyCron({ updatedAt: at(late), value: ok(late) }, HOUR_MS, NOW);
  assert.equal(plain.status, 'warn');
  assert.match(plain.detail, /延迟/, '前置断言:这个 age 本来就该判「延迟」,否则下一条断言测不到东西');

  const v = classifyCron({ updatedAt: at(late), value: degraded(late, '对方账本纪元变了') }, HOUR_MS, NOW);
  assert.match(v.detail, /对方账本纪元变了/, '被「延迟」盖住了 —— 延迟会自愈,降级不会');
  assert.doesNotMatch(v.detail, /^延迟/);
});

test('「停了」压过降级 —— 一条已经不跑的任务,先说它不跑了', () => {
  const dead = HOUR_MS * DEAD_FACTOR + 2 * MIN;
  const v = classifyCron({ updatedAt: at(dead), value: degraded(dead, '3 天没拉到') }, HOUR_MS, NOW);
  assert.equal(v.status, 'down');
  assert.match(v.detail, /已停止/);
});

test('空的降级原因不算信号(谓词写成三元表达式时的常见形态)', () => {
  for (const empty of ['', '   ']) {
    const v = classifyCron({ updatedAt: at(MIN), value: degraded(MIN, empty) }, HOUR_MS, NOW);
    assert.equal(v.status, 'up', `degraded=${JSON.stringify(empty)} 被当成了降级信号 —— 一切正常的任务会被渲成黄灯`);
    assert.equal(v.degraded, null);
  }
});

test('抛了异常的那一轮,降级字段不参与判定(红灯优先,且不能被降级文案顶掉)', () => {
  const value = JSON.stringify({ ok: false, error: '连不上对方', degraded: '3 天没拉到' });
  const v = classifyCron({ updatedAt: at(MIN), value }, HOUR_MS, NOW);
  assert.equal(v.status, 'down');
  assert.match(v.detail, /连不上对方/);
});

// ── cronStatusLabel:「核出问题」与「没干成」分开说(T31,#16 另一半;T32 扩到第三条)──────────
//
// 登记表只认三条:账本自洽核对(`ledger-audit`)、偿付能力核对(`solvency-check`)、
// 备份看门狗(`backup-watchdog`,T32 · D-442 · PO 2026-09-24 定)——
// 任务本身跑成功了,只是核出来的事实是坏的,「没干成」读起来像任务坏了。
// 判据必须只按 `DEGRADED_FACT_KEYS` 走,不许按名字规律猜。

test('登记表只有三条,且正是账本核对、偿付能力核对与备份看门狗', () => {
  assert.deepEqual([...DEGRADED_FACT_KEYS].sort(), ['backup-watchdog', 'ledger-audit', 'solvency-check']);
});

test('登记表三条(ledger-audit / solvency-check / backup-watchdog)降级时,标签写「核出问题」', () => {
  for (const key of DEGRADED_FACT_KEYS) {
    const label = cronStatusLabel({ key, status: 'warn', running: false, degraded: '账本核对报告了问题' });
    assert.equal(label, '核出问题', `key=${key} 降级时标签应为「核出问题」,实际:${label}`);
  }
});

test('不在登记表里的任务降级时,标签仍写「没干成」——不许扩大范围', () => {
  for (const key of ['bonus-expire', 'central-recon', 'promo-dispatch-backfill']) {
    const label = cronStatusLabel({ key, status: 'warn', running: false, degraded: '出问题了' });
    assert.equal(label, '没干成', `key=${key} 不在登记表里,标签不该变成「核出问题」,实际:${label}`);
  }
});

test('没有 key(既有调用方,如 tenantCronVisibility 里合成的中心租户视图)时,照旧「没干成」', () => {
  assert.equal(cronStatusLabel({ status: 'warn', running: false, degraded: '3 天没拉到' }), '没干成');
});

test('没有降级原因时,登记表不生效 —— 正常 / 延迟 / 停止四态不受影响', () => {
  assert.equal(cronStatusLabel({ key: 'ledger-audit', status: 'up', running: false, degraded: null }), '运行中');
  assert.equal(cronStatusLabel({ key: 'ledger-audit', status: 'warn', running: false, degraded: null }), '延迟');
  assert.equal(cronStatusLabel({ key: 'ledger-audit', status: 'down', running: false, degraded: null }), '停止');
});
