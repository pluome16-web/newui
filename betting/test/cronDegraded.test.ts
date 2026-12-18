import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { DEGRADED_OF, degradedTable } from '../src/lib/cronDegraded';
import { failureNoter, failureSummary } from '../src/lib/sweepFailures';
import { cronStatusLabel } from '../src/lib/cronSpec';
import { regionFrom } from './sliceAt';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// 定时任务「跑完了但没干成事」的判据(2026-08-06 三方游戏盘点)。
//
// 这一组全部**喂真实的 summary 形状进去跑**,不 grep 源码(纪律 ②ˣ):
// grep 能证明 `failed` 这个字段名出现过,永远证明不了谓词此刻会不会返回非 null。
//
// 每条任务两个方向都要断:
// ① **该黄的时候黄** —— 少了它就是原来那个「服务状况页恒绿」的缺陷;
// ② **正常的时候不黄** —— 更容易被忽略,而后果更糟:一页里只要有一行永远黄着,
//    整页就没人看了,真信号会被埋在里面(cryptogameHealth.ts 文件头的原话:
//    「告警的条件必须是异常,不能是正常状态的一部分」)。

const fire = (key: string, summary: unknown, table: Record<string, (s: unknown) => string | null> = DEGRADED_OF): string => {
  const r = table[key]?.(summary) ?? null;
  assert.ok(r, `${key}:这个 summary 应该判降级,却返回了 null —— 页面会继续显示绿灯`);
  return r;
};
const quiet = (key: string, summary: unknown) => {
  const r = DEGRADED_OF[key]?.(summary) ?? null;
  assert.equal(r, null, `${key}:正常的一轮被判成了降级(${r})—— 这一行会永远黄着,把真信号埋掉`);
};

// ── 三方注单明细拉取:两段各自 catch 成正常返回值,外层恒记 ok ────────────────

test('注单拉取:对方接口挂了要黄(原来这里恒绿,一天只跑一次,挂一个月都没信号)', () => {
  const msg = fire('cryptogame-order-pull', { ingest: { error: 'ETIMEDOUT' }, pruned: { deleted: 12 } });
  assert.match(msg, /注单拉取失败/);
  assert.match(msg, /ETIMEDOUT/, '没带上原因,运营看到黄灯也不知道该找谁');
});

test('注单拉取:清理段单独挂也要黄(两段是独立的,只看一段会漏一半)', () => {
  assert.match(fire('cryptogame-order-pull', { ingest: { pulled: 30 }, pruned: { error: 'deadlock' } }), /保留期清理失败/);
});

test('注单拉取:两段都正常 → 不黄', () => {
  quiet('cryptogame-order-pull', { ingest: { pulled: 30, inserted: 30 }, pruned: { deleted: 0 } });
});

// ── 日对账:逐日失败计进 res.failed 后正常返回 ─────────────────────────────

test('日对账:有天数没拉到要黄', () => {
  assert.match(fire('cryptogame-daily-statement', { scanned: 7, pulled: 4, diff: 0, unresolvable: 0, failed: 3, periodsPulled: 1 }), /3 天的对账单没拉到/);
});

test('日对账:对不上且解释不了要黄(这是钱的差异,必须有人核)', () => {
  assert.match(fire('cryptogame-daily-statement', { scanned: 7, pulled: 7, diff: 2, unresolvable: 1, failed: 0, periodsPulled: 1 }), /无法解释/);
});

test('**日对账:光有 diff 不黄** —— 发现差异正是它的本职,晚到回滚会让 diff 常态非 0', () => {
  quiet('cryptogame-daily-statement', { scanned: 7, pulled: 7, diff: 3, unresolvable: 0, failed: 0, periodsPulled: 1 });
});

// ── 孤儿退款:纪元闸 fail-closed 之后的死信 ────────────────────────────────

test('孤儿退款:纪元变了要黄(这条告警此前写进库就没人读了)', () => {
  const msg = fire('cryptogame-orphan-sweep', {
    scanned: 0, refunded: [], confirmedTheirs: 0, skippedFlagOff: false, blockedNoEpoch: 0,
    epochAlert: 'ep-1 -> ep-2 @ 2026-08-06T00:00:00.000Z',
  });
  assert.match(msg, /自动退款已整轮停止/, '没说清后果 —— 运营需要知道的是「钱不退了」,不是「纪元变了」');
});

test('**纪元判据读的是持久告警行,不是本轮的 epochChanged**(否则窗口内没孤儿注时信号会消失)', () => {
  // 这一轮一笔候选注都没扫到(常态),但告警行还挂着 → 退款其实一直停着
  const msg = fire('cryptogame-orphan-sweep', {
    scanned: 0, refunded: [], confirmedTheirs: 0, skippedFlagOff: false, blockedNoEpoch: 0,
    epochAlert: 'ep-1 -> ep-2 @ 2026-08-06T00:00:00.000Z',
  });
  assert.match(msg, /ep-1 -> ep-2/);
  // 反过来:只有 epochChanged、没有告警行,不该是判据的依据(告警行才是持久事实)
  quiet('cryptogame-orphan-sweep', {
    scanned: 5, refunded: [], confirmedTheirs: 0, skippedFlagOff: false, blockedNoEpoch: 0,
    epochAlert: null,
  });
});

test('孤儿退款:对方不返回纪元 → 玩家的钱一直扣着,要黄', () => {
  assert.match(fire('cryptogame-orphan-sweep', {
    scanned: 8, refunded: [], confirmedTheirs: 0, skippedFlagOff: false, blockedNoEpoch: 8, epochAlert: null,
  }), /玩家的钱还扣着/);
});

test('**开关没开不算降级** —— 那是部署的正常状态,标黄会让这一行永远黄着', () => {
  quiet('cryptogame-orphan-sweep', {
    scanned: 0, refunded: [], confirmedTheirs: 0, skippedFlagOff: true, blockedNoEpoch: 0, epochAlert: null,
  });
});

// ── 拨测 / 目录同步 ────────────────────────────────────────────────────────

test('拨测:测出对方挂了要黄(任务本身跑成功了 —— 「ok 不等于一切正常」的原型)', () => {
  assert.match(fire('cryptogame-status-probe', {
    fails: 5, downSince: '2026-08-06T01:00:00.000Z', lastOkAt: null, lastError: '502',
  }), /玩家进不了三方厅/);
});

test('拨测:未接入环境返回 null → 不黄(不制造假告警)', () => {
  quiet('cryptogame-status-probe', null);
  quiet('cryptogame-status-probe', { fails: 0, downSince: null, lastOkAt: '2026-08-06T02:00:00.000Z', lastError: null });
});

// EliteHubz 拨测(task-08,2026-09-04)与 cryptogame 同一谓词、同一形状。喂的是 run() 真实返回的摊平 HealthState ——
// 「run 返回的就是这个形状」由 test/providerProbe.test.ts 用状态机真实产出 + 源码守卫两头钉住。
test('EliteHubz 拨测:测出对方挂了要黄,说明带连败起点与累计次数', () => {
  const msg = fire('elitehubz-status-probe', { fails: 12, downSince: '2026-09-04T01:00:00.000Z', lastOkAt: null, lastError: 'HTTP 502' });
  assert.match(msg, /连败自 2026-09-04 01:00 UTC · 累计 12 次/);
  assert.match(msg, /HTTP 502/);
});

test('EliteHubz 拨测:未接入返回 null / 在线 → 不黄', () => {
  quiet('elitehubz-status-probe', null);
  quiet('elitehubz-status-probe', { fails: 1, downSince: null, lastOkAt: '2026-09-04T01:00:00.000Z', lastError: 'timeout' });
});

// EliteHubz 目录同步:对方给了重复游戏码(task-19,2026-09-05)。
// **两个方向都要**:重复本身是对方常态(实测 27 个)—— 报了那一行永远黄着;
// 而重复的两条**算出不同分类**时,同一款落哪个分类取决于对方返回顺序,分类又决定返水分组。
const EH_SYNC_OK = {
  total: 3366, upserted: 3326, skippedSports: 2, skippedOtherKnown: 8, skippedUnknownType: 0, delisted: 0,
  coversUpdated: 0, coversUnchanged: 3326, coversSkipped: 0, suspectedDelist: 0, maintenance: 7,
  duplicateCodes: 27, duplicateConflicts: 0,
};

test('**EliteHubz 目录同步:对方常态的 27 个重复码不许黄**(报了这一行就永远黄着,整页没人看)', () => {
  quiet('elitehubz-catalog-sync', EH_SYNC_OK);
});

test('**EliteHubz 目录同步:重复码算出不同分类 → 要黄**,说明指到那张映射表', () => {
  const msg = fire('elitehubz-catalog-sync', { ...EH_SYNC_OK, duplicateConflicts: 3 });
  assert.match(msg, /3 个重复游戏码/);
  assert.match(msg, /不同分类/);
  assert.match(msg, /EH_TYPE_SUBCATEGORY/, '没说清去哪儿修 —— 黄灯亮了也不知道下一步做什么');
});

test('目录同步:我方有对方没有 → 需人工核,要黄', () => {
  assert.match(fire('cryptogame-game-sync', {
    checked: 12, changed: [], missingFromTheirs: ['cg:foo'], unknownToUs: [], renamed: [], coversUpdated: [], coversSkipped: [],
  }), /找不到/);
});

test('**目录同步:对方有我方没有(unknownToUs)不黄** —— 对方返回全量清单,这是常态不是异常', () => {
  quiet('cryptogame-game-sync', {
    checked: 12, changed: [], missingFromTheirs: [], unknownToUs: ['cg:newgame', 'cg:another'],
    renamed: [], coversUpdated: [], coversSkipped: [],
  });
});

// ── 营销侧同类(数同类:失败计数没人读,不是三方独有的毛病)────────────────

test('返现结算:「有人该拿没拿到」要黄 —— 这句话原本只写在字段注释里', () => {
  const msg = fire('promo-sweep-settle', {
    budgetUnconfigured: 0, rejected: 0, conditionUnmet: 0, failed: 2,
    firstError: 'u_123: budget row missing', tenantErrors: 0,
  });
  assert.match(msg, /2 人该拿返现没拿到/);
  assert.match(msg, /u_123/, '没带首例样本 —— 排查得从零开始');
});

test('返现结算:没配预算 = 停发中,要黄', () => {
  assert.match(fire('promo-sweep-settle', {
    budgetUnconfigured: 3, rejected: 0, conditionUnmet: 0, failed: 0, tenantErrors: 0,
  }), /停发中/);
});

test('返现结算:本期没人符合条件 ≠ 故障', () => {
  quiet('promo-sweep-settle', {
    budgetUnconfigured: 0, rejected: 0, conditionUnmet: 40, failed: 0, tenantErrors: 0,
  });
});

// 出款条件清理(2026-09-11 积木台批 2)。两个方向都钉 —— 只钉「该黄的黄」的话,
// 把谓词改成恒返回一句话仍然绿,而那会让这一行长期黄着、整页没人看。
test('出款条件清理:扫到上限没清完要黄(待清队列在涨)', () => {
  const msg = fire('promo-holds-sweep', { cleared: 10, expired: 3, scanned: 20000, truncated: true });
  assert.match(msg, /20000/, '没说扫了多少行 —— 运营判断不了队列有多长');
  assert.match(msg, /放行判定不受影响/, '必须说清它不是资损,否则运营会去查一个不存在的事故');
});

test('出款条件清理:清掉一批是本职,不许黄', () => {
  quiet('promo-holds-sweep', { cleared: 120, expired: 8, scanned: 300, truncated: false });
});

test('出款条件清理:一条没清也不许黄(没人到期就是常态)', () => {
  quiet('promo-holds-sweep', { cleared: 0, expired: 0, scanned: 0, truncated: false });
});

test('事件投递:队列里有终态失败要黄(发放不会自动补)', () => {
  assert.match(fire('promo-dispatch', { scanned: 10, done: 9, retry: 0, failed: 1, skipped: 0, reclaimed: 0, failedTotal: 4, legacyPending: 0 }), /不会自动补/);
});

test('事件投递:本轮有重试但队列无终态失败 → 不黄(重试会自愈)', () => {
  quiet('promo-dispatch', { scanned: 10, done: 8, retry: 2, failed: 0, skipped: 0, reclaimed: 1, failedTotal: 0, legacyPending: 0 });
});

test('事件补漏:补回了缺口就是 bug 信号(理论应恒为 0)', () => {
  assert.match(fire('promo-emit-backfill', { skipped: false, gaps: { 'bet.settled': 2 }, total: 2, legacyResultRows: 0 }), /应恒为 0/);
  quiet('promo-emit-backfill', { skipped: false, gaps: {}, total: 0, legacyResultRows: 5 });
});

// ── 接线与防漂移 ───────────────────────────────────────────────────────────

test('**表里每个 key 都必须是真任务**(改名后谓词静默失效的唯一防线)', () => {
  const scheduler = read('src/lib/scheduler.ts');
  const jobKeys = new Set([...scheduler.matchAll(/^    key: '([a-z0-9-]+)',$/gm)].map((m) => m[1]));
  // 前置断言:解析塌了的话下面的循环会空转通过(纪律 #196)
  assert.ok(jobKeys.size >= 20, `只解析出 ${jobKeys.size} 个任务 key —— 解析口径已经不对了,下面的断言在空转`);

  for (const key of Object.keys(DEGRADED_OF)) {
    assert.ok(jobKeys.has(key), `DEGRADED_OF 里的「${key}」不是任何一条任务的 key —— 这个谓词永远不会被调用`);
  }
  assert.ok(Object.keys(DEGRADED_OF).length >= 8, '登记的谓词少于 8 条 —— 本批接的那几条掉了');
});

test('**调度器真的在调它**(纯函数守卫不覆盖接线,纪律 ②⁗)', () => {
  const scheduler = read('src/lib/scheduler.ts');
  const body = scheduler.slice(scheduler.indexOf('export async function runDueJobs'));
  assert.match(body, /DEGRADED_OF\[job\.key\]\?\.\(summary\)/, '判定层写好了但调度器没接 —— 故障形态与没写一模一样');
  assert.match(body, /degraded \? \{ degraded \} : \{\}/, '判定结果没有落进写库的 outcome');
});

test('谓词自己抛错时不许把任务标成失败(写坏的监控不该制造假故障)', () => {
  const scheduler = read('src/lib/scheduler.ts');
  const body = scheduler.slice(scheduler.indexOf('export async function runDueJobs'));
  assert.match(body, /try \{ degraded = DEGRADED_OF\[job\.key\]\?\.\(summary\) \?\? null; \} catch/, '谓词没有被单独兜住');
});

// ── 渲染层(2026-08-06 实机验收当场撞出来的缺陷)──────────────────────────
//
// 上面那批断言全绿、typecheck 全绿,而页面上那两行**顶着「延迟」两个字**,
// 同一行的说明写着「跑完了但没干成」—— 自相矛盾。
// 根因:`warn` 那一档的标签文案是给常驻进程的心跳写的(「延迟」),定时任务直接复用了它。
// 纯函数守卫覆盖不到这里(纪律 ②⁗:函数写对、接错地方,故障形态一模一样),
// 只有打开浏览器才看得见。所以这两条钉的是**页面上那个词从哪来**。

test('**降级行的状态标签不许直接套 META**(套了就会显示成「延迟」)', () => {
  const ui = read('src/app/admin/services/ServicesClient.tsx');
  const col = ui.slice(ui.indexOf("{ title: '状态', dataIndex: 'status'"), ui.indexOf("{ title: '运行频率'"));
  assert.ok(col.length > 50, '没定位到状态列 —— 判据已经不对了,下面的断言在空转');
  // 2026-09-18(T10):标签词的判定从组件里搬进纯层 `cronSpec.cronStatusLabel`(中心托管租户那一行要带自己的词、
  // 已停止的行要跟说明说同一个词 —— 两件事都要能真跑着断)。原判据「状态列源码里出现『没干成』」随之换成两条:
  // ① 状态列确实调它(接线);② 它对降级行真的给出「没干成」(行为)。守的事没变:页面上那个词不许来自 META。
  // 2026-09-21(T43,改锚随形状、意图不变):状态列的渲染收进了组件里的 `cronTag` —— 平台「风控健康度」块里
  // 「风控巡检」的状态标签与这一列是**同一个函数**(两处各写一遍会显示成两个颜色)。所以接线改成两截钉:
  // 状态列确实调 `cronTag(r)`,而 `cronTag` 自己确实调 `cronStatusLabel(r)`;守的事没变 —— 页面上那个词不许来自 META。
  assert.match(col, /cronTag\(r\)/, '状态列没走 cronTag —— 又在列里自己拼标签了');
  const tagFn = regionFrom(ui, 'const cronTag = (r: CronRow) =>', '// 定时任务列', '状态标签函数 cronTag');
  assert.match(tagFn, /cronStatusLabel\(r\)/, '状态标签没走 cronStatusLabel —— 又在组件里自己拼词了,降级行可能顶着「延迟」');
  assert.doesNotMatch(tagFn, /META\.warn\.label|META\[r\.status\]\.label/, '标签词取自 META 的文案 —— 降级行会顶着「延迟」');
  assert.equal(cronStatusLabel({ status: 'warn', running: false, degraded: '3 天没拉到' }), '没干成',
    '降级行的标签不是「没干成」—— 标签没有用与说明列同一个词,运营连不起来标签和原因');
});

test('**两份 CronRow 的字段必须一致**(server-only 逼出的两份声明,加字段最容易只改一处)', () => {
  // 一行可以写多个字段(`key: string; name: string; intervalMs: number;`),所以按 `;` 切,
  // 不能按行取第一个匹配 —— 第一版就是那么写的,前置断言当场把它拦下来了。
  const fields = (src: string, from: string) => {
    const i = src.indexOf(from);
    assert.ok(i >= 0, `没找到 ${from}`);
    const body = src.slice(i + from.length, src.indexOf('\n}', i));
    return new Set(
      body
        .replace(/\/\*[\s\S]*?\*\//g, '')   // 块注释(字段说明写在这里)
        .replace(/\/\/[^\n]*/g, '')          // 行注释
        .split(';')
        .map((chunk) => chunk.match(/([a-zA-Z][a-zA-Z0-9]*)\s*\??\s*:/)?.[1])
        .filter((x): x is string => !!x),
    );
  };
  const server = fields(read('src/lib/serviceHealth.ts'), 'export interface CronRow {');
  const client = fields(read('src/app/admin/services/ServicesClient.tsx'), 'interface CronRow {');
  assert.ok(server.size >= 7, `服务端只解析出 ${server.size} 个字段 —— 解析口径不对`);
  assert.deepEqual([...server].sort(), [...client].sort(),
    '两份 CronRow 的字段对不上 —— 客户端读不到的那个字段会静默变成 undefined(不报错、不缺数据、typecheck 也不响)');
  assert.ok(server.has('degraded'), '两份都漏了 degraded');
});

// ── 六合彩 tick(2026-08-11 盘点补)──────────────────────────────────────────
//
// 补它的理由和 8-07 补 cryptogame 那两条一模一样,而那次**没数同类到这里**:
// `runLotteryTick` 的两个 catch 是空的、任务本身从不抛异常 → 服务状况页恒绿,
// 而失败的形态恰恰是「彩票停售」与「玩家奖金没派出去」。
//
// 注意这三条**必须分开断**:它们指向三个完全不同的处置动作
// (去看结算为什么失败 / 去看开盘为什么失败 / 去后台录开奖号),
// 合并成一句「有 N 个错误」等于把运维该干的事糊掉。

// `staleSettling` 是 T03(2026-09-11)加的第四档:审核通过后期次只置「结算中」,派彩交本任务续跑,
// 所以「跑完之后仍然卡在结算中」成了一种新的、后台看不出来的失败。它的两个方向单独钉在
// `test/lotterySettleDeferred.test.ts` ⑥ᵃ / ⑥ᵇ(与本文件其余档同形),这里只把字段补进正常形状 ——
// 漏补的话下面每一条都在喂一个**缺字段**的 summary,而 `num()` 对缺字段返回 0,恰好不会红(假绿)。
const okTick = { closed: 1, opened: 1, resumed: 0, laneErrors: 0, settleErrors: 0, staleClosed: 0, staleSettling: 0, firstError: null };
// 2026-09-18(T10,D-307 / D-308):封盘超期 / 结算中滞留这几档只在**实例形态**的文案里出现
// (中心托管下改由租户服务状况页按本租户实时算,`test/tenantCronVisibility.test.ts` 钉那一半)。
// 断这几档措辞的用例读实例那份表;续跑失败 / 开不了盘两档两种形态都在,照旧读本机的 `DEGRADED_OF`。
const INSTANCE = degradedTable('instance');

test('六合彩:结算续跑失败要黄 —— 玩家的奖金没派出去', () => {
  const msg = fire('lottery-tick', { ...okTick, settleErrors: 2, firstError: 'ledger timeout' });
  assert.match(msg, /奖金/, '文案没说清后果是"钱没到" —— 运维会当成一个技术错误放着');
  assert.match(msg, /ledger timeout/, '首例错误没透出,运维没有下手的线索');
});

test('六合彩:下一期开不了盘要黄 —— 对玩家表现为彩票停售', () => {
  assert.match(fire('lottery-tick', { ...okTick, laneErrors: 1 }), /停售/);
});

test('六合彩:封盘超期没人录开奖要黄 —— 这条是「没人干活」,不是「跑失败了」', () => {
  const msg = fire('lottery-tick', { ...okTick, staleClosed: 3 }, INSTANCE);
  assert.match(msg, /录开奖|录号/, '没告诉运营该去干什么');
  assert.match(msg, /冻/, '没说清对玩家的后果是钱被冻着');
});

test('六合彩:三种同时发生时逐条列出,不合并成一句「有 N 个错误」', () => {
  const msg = fire('lottery-tick', { ...okTick, settleErrors: 1, laneErrors: 1, staleClosed: 1 }, INSTANCE);
  assert.ok(msg.split(';').length >= 3, `三种降级被压成了 ${msg.split(';').length} 段:${msg}`);
});

test('**六合彩:正常的一轮不黄** —— 封盘/开盘数不为 0 是它的本职,不是异常', () => {
  quiet('lottery-tick', okTick);
  quiet('lottery-tick', { ...okTick, closed: 5, opened: 3, resumed: 2 });
});

// ── 结算中滞留分「卡住 / 积压」(T05,2026-09-18 · PRD 2026-09-17-lottery-settle-throughput §3.4)──
// 两种都亮黄,但要查的方向不同:卡住 = 有能力却没推进(出错),积压 = 同时结算的期次太多、轮不到。
// **两个方向各一条**(纪律 ②⁷):对调两句、或合成一句,至少有一条会红。
// 预算用尽本身不是降级 —— 大期次分轮续跑时每一轮都会用满预算,那是正常的;只有「10 分钟没进展」才黄。

test('六合彩:滞留且本轮预算没用尽 → 说「卡住」,不说「积压」', () => {
  const msg = fire('lottery-tick', { ...okTick, staleSettling: 2, settleBudgetExhausted: false }, INSTANCE);
  assert.match(msg, /卡住:2 期结算中超过 10 分钟没有进展/, `预算没用尽时应说「卡住」:${msg}`);
  assert.match(msg, /玩家奖金还没派出去/, `「卡住」没说清玩家奖金的状态:${msg}`);
  assert.doesNotMatch(msg, /积压/, `预算没用尽却说成了「积压」—— 运维会去查能力不够,而真问题是某几期每轮都在出错:${msg}`);
});

test('六合彩:滞留且本轮预算用尽 → 说「积压」,不说「卡住」', () => {
  const msg = fire('lottery-tick', { ...okTick, staleSettling: 3, settleBudgetExhausted: true }, INSTANCE);
  assert.match(msg, /积压:3 期结算中超过 10 分钟没有进展,本轮结算能力已用满/, `预算用尽时应说「积压」:${msg}`);
  assert.match(msg, /玩家奖金还在排队/, `「积压」没说清玩家奖金的状态:${msg}`);
  assert.doesNotMatch(msg, /卡住/, `预算用尽却说成了「卡住」—— 运维会去查报错,而真问题是同时结算的期次太多:${msg}`);
});

test('**六合彩:预算用尽但没有滞留 → 不黄**(大期次分轮续跑每轮都用满预算,是常态)', () => {
  quiet('lottery-tick', { ...okTick, resumed: 1, settleBudgetExhausted: true, settleBatches: 1, settledBets: 300, drawsLeft: 1 });
});

// ── 五条巡检类发钱/风控任务(2026-08-11 全平台盘点)──────────────────────────
//
// 五条形状完全一样:catch 是空的、任务从不抛异常 → 恒绿,而失败的形态是
// 「那个租户的玩家这个月没收到钱」。这是**同一条纪律第三次靠人去记、第三次漏**
// (8-07 修 cryptogame 漏了六合彩;8-11 早上修六合彩漏了这五条)。
// 所以除了逐条断言,下面还有一条**结构守卫**让第六条漏了会红。

const okSweep = { tenants: 3, tenantErrors: 0, firstError: null, itemErrors: 0, firstItemError: null };

test('返水日结:有租户失败要黄 —— 那些玩家今天的返水一分没有', () => {
  const msg = fire('rebate-daily', { ...okSweep, tenantErrors: 2, firstError: 'db timeout' });
  assert.match(msg, /返水/);
  assert.match(msg, /不会自动补/, '没说清「不会自动补」—— 运营会以为下一轮自己就好了');
  assert.match(msg, /db timeout/, '首例错误没透出,没有下手的线索');
});

test('VIP 三条礼金:各自要黄,且说得出是哪一档', () => {
  assert.match(fire('vip-weekly', { ...okSweep, tenantErrors: 1 }), /周礼金/);
  assert.match(fire('vip-monthly', { ...okSweep, tenantErrors: 1 }), /月礼金/);
  assert.match(fire('vip-birthday', { ...okSweep, tenantErrors: 1 }), /生日礼/);
});

test('风控巡检:有租户失败要黄 —— 「零告警」与「没有可疑行为」在页面上同形', () => {
  const msg = fire('risk-sweep', { ...okSweep, tenantErrors: 1 });
  assert.match(msg, /零告警/, '没点破「零告警不等于没问题」,那正是这条唯一的价值');
});

// T07(盘点 #15):摘要发送失败原来被 `.catch(() => {})` 吞掉、照样计为「已发」,逐项计数恒为 0。
// 现在摘要失败记逐项,判据要认得它 —— 且说法与「巡检失败」分开(告警已落库,少的是提醒)。
test('风控巡检:租户没塌但摘要没发出去 → 要黄,说清是「摘要没发」不是「零告警」', () => {
  const msg = fire('risk-sweep', { ...okSweep, itemErrors: 2, firstItemError: 'notification insert failed' });
  assert.match(msg, /2 个租户的风控每日摘要没发出去/, `摘要失败没被认出来:${msg}`);
  assert.match(msg, /notification insert failed/, '摘要失败的首例错误没透出');
  assert.doesNotMatch(msg, /当轮零告警/, `摘要失败被说成了「巡检失败 / 零告警」—— 告警其实已经落库:${msg}`);
});

test('风控巡检:两层同时坏,两句都要出现', () => {
  const msg = fire('risk-sweep', { ...okSweep, tenantErrors: 1, firstError: 'scan boom', itemErrors: 3 });
  assert.match(msg, /1 个租户的风控巡检失败/, '租户级那一层被摘要那一层盖掉了');
  assert.match(msg, /3 个租户的风控每日摘要没发出去/, '摘要那一层被租户级那一层盖掉了');
});

test('**六条:正常的一轮都不许黄** —— 一行永远黄着,整页就没人看了', () => {
  for (const k of ['rebate-daily', 'vip-weekly', 'vip-monthly', 'vip-birthday', 'risk-sweep', 'vip-levelup-backfill']) {
    quiet(k, okSweep);
    quiet(k, { ...okSweep, tenants: 9, granted: 5, flagged: 3, scanned: 4000 });
  }
});

// ── 第二层:逐项失败(2026-09-05 盘点 #5)────────────────────────────────────
//
// 08-11 那轮只数了**租户级**,而这几条任务真正的形状是「逐个玩家发钱」:
// 租户跑完没抛异常 → `tenantErrors` 是 0 → 判据读的又只有它 →
// 「这个租户里 30 个玩家的返水/礼金没发」与「一切正常」在页面上完全同形。
// 所以下面每一条的 summary 都是 **tenantErrors: 0**:租户这一层是干净的,
// 缺陷藏在里面那一层 —— 只读租户级字段的判据在这里必然返回 null。

test('返水日结:租户没塌但有「玩家×分组」没结算成 → 要黄', () => {
  const msg = fire('rebate-daily', { ...okSweep, itemErrors: 30, firstItemError: 'deadlock detected' });
  assert.match(msg, /30 个/, '没说清有多少人受影响');
  assert.match(msg, /该拿的这一轮没拿到/, '没说清后果是玩家的钱没到');
  assert.match(msg, /deadlock detected/, '逐项首例错误没透出,运维没有下手的线索');
});

test('VIP 三条礼金:租户没塌但有玩家没发出去 → 各自要黄,且说得出是哪一档', () => {
  assert.match(fire('vip-weekly', { ...okSweep, itemErrors: 2 }), /周礼金/);
  assert.match(fire('vip-monthly', { ...okSweep, itemErrors: 2 }), /月礼金/);
  assert.match(fire('vip-birthday', { ...okSweep, itemErrors: 2 }), /生日礼/);
});

test('两层同时坏:两句都要出现,不许只报一层', () => {
  const msg = fire('rebate-daily', { ...okSweep, tenantErrors: 1, firstError: 'db down', itemErrors: 5, firstItemError: 'timeout' });
  assert.match(msg, /1 个租户/, '租户级那一层被逐项那一层盖掉了');
  assert.match(msg, /5 个/, '逐项那一层被租户级那一层盖掉了');
});

// ── 升级礼金补发(2026-09-05 盘点 #2)────────────────────────────────────────
//
// 四件套里只有升级礼金是一次性的:周/月/生日靠每小时 tick 自愈,它没有自愈路径。
// 所以**这条兜底任务自己静默失败**的代价是「兜底也没了」。

test('升级礼金补发:补不出去要黄 —— 这条没有自愈路径,失败就是永久不到账', () => {
  assert.match(fire('vip-levelup-backfill', { ...okSweep, scanned: 800, granted: 0, itemErrors: 3 }), /升级礼金补发/);
  assert.match(fire('vip-levelup-backfill', { ...okSweep, scanned: 800, tenantErrors: 1 }), /升级礼金补发/);
});

test('**升级礼金补发:补出去了不许黄** —— 补发正是它的本职(与推广里程碑补发同一条判据)', () => {
  quiet('vip-levelup-backfill', { ...okSweep, scanned: 800, granted: 12 });
});

// ── 结构守卫:让「数同类」不再依赖谁记得 ─────────────────────────────────────

test('**每条会发钱/发告警的巡检任务:catch 要留痕 · summary 要带上 · 判据要存在**', () => {
  // 三件缺一不可 —— 这条守卫的第一版**只钉了第一件**(有没有 import 计数器),
  // 证伪时 F5(catch 退回空的)和 F6(计数不进 summary)都没红:
  // 计数器还在文件里,而它既没被 catch 调用、也没进返回值 —— **判据永远等不到非零值**。
  // 与今天早上六合彩那条守卫栽的是同一个坑(纪律 ②⁗:纯函数守卫不覆盖接线)。
  const libs = execFileSync('git', ['ls-files', 'src/lib'], { cwd: ROOT, encoding: 'utf8' })
    .split(String.fromCharCode(10)).filter((f) => f.endsWith('.ts') && existsSync(join(ROOT, f)));
  const usingNoter = libs.filter((f) => /failureNoter\(\)/.test(read(f)));
  assert.ok(usingNoter.length >= 3, `只扫到 ${usingNoter.length} 个文件用了失败计数器 —— 扫描面多半塌了`);

  const sched = read('src/lib/scheduler.ts');
  const bad: string[] = [];
  let checked = 0;
  let perItemChecked = 0;
  for (const f of usingNoter) {
    const src = read(f);
    // **逐项发钱是按文件判的**(该文件里有没有 `.noteItem(`)。
    // 为什么不按函数体判:计数器在导出的 `xxxAll` 里创建,而 `.noteItem(` 落在它调用的
    // 那个局部帮手里(settleStipend / settleBirthday / backfillLevelUpRewards /
    // settleDailyRebateForDate),按函数体判会一条都扫不到。
    // 按文件判偏宽 —— 同文件里另一条不逐项发钱的巡检也会被要求有逐项判据。
    // **这是刻意选的方向**:多要一条判据的代价是写一行,漏一条的代价是一个租户里
    // 30 个玩家没拿到钱而页面全绿。
    const perItem = src.includes('.noteItem(');
    for (const m of src.matchAll(/export async function (\w+)\(([\s\S]*?)\n\}/g)) {
      const [, fn, body] = m;
      if (!/failureNoter\(\)/.test(body)) continue;
      checked++;
      // ① catch 必须把错误数进去(空 catch 会让计数永远是 0)
      if (!/catch\s*\(\w+\)\s*\{[^}]*\.note\(/.test(body)) bad.push(`${fn}:catch 没留痕`);
      // ② 计数必须进返回值(否则判据读不到)
      if (!/failureSummary\(/.test(body)) bad.push(`${fn}:失败计数没进 summary`);
      // ③ 跑它的那条定时任务必须有降级判据
      const at = sched.indexOf(`${fn}(`);
      if (at >= 0) {
        const key = sched.slice(0, at).match(/key: '([a-z0-9-]+)'(?![\s\S]*key: ')/)?.[1];
        if (key && !DEGRADED_OF[key]) bad.push(`${key}(${fn}):数出了失败却没有降级判据`);
        // ④ **逐项发钱的任务:判据必须读得到逐项失败数**(2026-09-05 盘点 #5)。
        //
        // ③ 只保证「有判据」,而 08-11 装它的时候判据读的全是**租户级**字段 ——
        // 逐项那一层各自 catch 掉之后,tenantErrors 恒 0,判据恒返回 null。
        // 本次 #5 就是这一格的复发,所以这里**喂真实形状跑一遍**(不 grep 源码,纪律 ②ˣ):
        // 租户级全干净、只有逐项非零时,谓词必须开口。
        if (key && DEGRADED_OF[key] && perItem) {
          perItemChecked++;
          const itemOnly = { tenantErrors: 0, firstError: null, itemErrors: 7, firstItemError: 'boom' };
          if (DEGRADED_OF[key](itemOnly) === null) {
            bad.push(`${key}(${fn}):逐项发钱,判据却只读租户级字段 —— 一个租户里 7 个人没拿到钱,页面照旧绿`);
          }
          // 反方向同样重要:全干净的一轮不许黄,否则这一行会永远黄着,整页就没人看了。
          const clean = { tenantErrors: 0, firstError: null, itemErrors: 0, firstItemError: null };
          if (DEGRADED_OF[key](clean) !== null) {
            bad.push(`${key}(${fn}):正常的一轮被判成了降级 —— 这一行会永远黄着,把真信号埋掉`);
          }
        }
      }
    }
  }
  assert.ok(checked >= 5, `只检查了 ${checked} 个函数 —— 正则多半没匹配上,守卫在空转`);
  // 前置断言:`.noteItem(` 一个都没扫到时上面那一格整个空转,而 bad 仍是空的(全绿)。
  assert.ok(perItemChecked >= 5,
    `只有 ${perItemChecked} 条逐项发钱任务被查了逐项判据 —— 扫描面或匹配口径多半塌了,第 ④ 格在空转`);
  assert.deepEqual(bad, [], `这些地方的失败会被静默吞掉,而页面照旧绿:${bad.join('、')}`);
});

// ── 批四 ②(2026-08-25):评估查出的 10 条无判据任务,审完登记 4 条 ──────────
// 每条两个方向:该黄的黄 · 正常的不许黄(一条永远黄的会让整页没人看)。

test('奖金到期:有没收失败要黄 —— 锁定的钱既不释放也不没收,稳定失败不会自愈', () => {
  const msg = DEGRADED_OF['bonus-expire']({ expired: 5, failed: 2 });
  assert.match(String(msg), /2 笔到期奖金没收失败/);
});

test('奖金到期:全部没收成功 → 不黄(包括零到期的空轮)', () => {
  assert.equal(DEGRADED_OF['bonus-expire']({ expired: 7, failed: 0 }), null);
  assert.equal(DEGRADED_OF['bonus-expire']({ expired: 0, failed: 0 }), null);
});

test('链上对账:有不符要黄 —— 实例上报与链上事实对不上是最重的信号,此前无人读', () => {
  const msg = DEGRADED_OF['central-recon']({ instances: 2, checked: 8, mismatches: 1 });
  assert.match(String(msg), /1 笔不符/);
});

test('链上对账:核了但全对 → 不黄;没有待核对项(checked=0)也不黄 —— 那是常态', () => {
  assert.equal(DEGRADED_OF['central-recon']({ instances: 2, checked: 8, mismatches: 0 }), null);
  assert.equal(DEGRADED_OF['central-recon']({ instances: 0, checked: 0, mismatches: 0 }), null);
});

// T16(D-470 ②):「核不了」只在服务状况的说明里显示数量,不单独触发降级 —— 判据只认
// `mismatches`,`unresolvable` 这个字段就算非零、只要 `mismatches` 仍是 0 也不黄。
test('链上对账:只有「核不了」非零(mismatches 仍是 0)→ 不黄', () => {
  assert.equal(DEGRADED_OF['central-recon']({ instances: 2, checked: 8, mismatches: 0, unresolvable: 8 }), null);
});

test('投递补漏:补回了行要黄 —— 与 emit 补漏同族,理论恒 0,非 0 = 有写入点漏了', () => {
  const msg = DEGRADED_OF['promo-dispatch-backfill']({ skipped: false, restored: 3 });
  assert.match(String(msg), /3 条/);
});

test('投递补漏:零缺口不黄;窗口未到(skipped)也不黄', () => {
  assert.equal(DEGRADED_OF['promo-dispatch-backfill']({ skipped: false, restored: 0 }), null);
  assert.equal(DEGRADED_OF['promo-dispatch-backfill']({ skipped: true, restored: 0 }), null);
});

test('画像刷新:快照失败或坏配置要黄 —— 字段注释写着「必须看得见」而此前无人看', () => {
  assert.match(String(DEGRADED_OF['profile-refresh']({ snapshotErrors: 4, invalidConfigs: 0 })), /4 个玩家的画像快照/);
  assert.match(String(DEGRADED_OF['profile-refresh']({ snapshotErrors: 0, invalidConfigs: 2 })), /2 个租户的画像配置无效/);
  const both = String(DEGRADED_OF['profile-refresh']({ snapshotErrors: 1, invalidConfigs: 1 }));
  assert.match(both, /画像快照/); assert.match(both, /配置无效/);
});

test('画像刷新:全部正常 → 不黄', () => {
  assert.equal(DEGRADED_OF['profile-refresh']({ snapshotErrors: 0, invalidConfigs: 0, scanned: 500 }), null);
});

test('**逐项计数的事实源:`failureSummary` 真的摊出 itemErrors**(判据不能指着不存在的键)', () => {
  // 谓词按键查 summary,键名对不上的形态是**恒 null(恒绿)**,而正常轮次也恒 null ——
  // 两者在上面所有断言里同形(那些断言喂的是我手写的 summary,不是服务层真的返回的那个)。
  // 所以这里**真的跑一遍计数器**,拿它的产出去喂判据。
  const n = failureNoter();
  n.note(new Error('tenant down'));
  n.noteItem(new Error('user boom'));
  n.noteItem(new Error('second one'));
  const summary = failureSummary(n);
  assert.equal(summary.itemErrors, 2, 'noteItem 没有累加 —— 逐项失败数永远是 0,判据永远不开口');
  assert.equal(summary.firstItemError, 'user boom', '首例逐项错误没留下,运维没有下手的线索');

  // 拿真产出喂真判据:两层都要被说出来。
  const msg = DEGRADED_OF['rebate-daily'](summary);
  assert.match(String(msg), /1 个租户/);
  assert.match(String(msg), /2 个/);
  assert.match(String(msg), /user boom/, '逐项首例没进文案 —— 判据读的键与计数器摊出来的键对不上');
});

// **四个逐项落点各钉一条,不合并**(纪律 ②⁷)。合并成「至少有一处调了 noteItem」的话,
// 把其中一处退回 `.catch(() => false)` 照样全绿 —— 而那一处的玩家永久拿不到那笔钱。
// 上面那条结构守卫按**文件**判「这个文件逐项发钱吗」,判不出是哪几个函数漏了。
for (const [label, start, end] of [
  ['VIP 周/月礼金', 'async function settleStipend(', 'async function settleBirthday('],
  ['VIP 生日礼', 'async function settleBirthday(', '// ---- 调度器入口'],
  ['VIP 升级礼金补发', 'async function backfillLevelUpRewards(', '/** 调度器入口:每天一次'],
] as const) {
  test(`**逐项落点:${label} 的发放失败必须留痕**(退回吞掉的写法要红)`, () => {
    const region = regionFrom(read('src/lib/vipRewards.ts'), start, end, `${label} 函数体`);
    assert.match(region, /fail\.noteItem\(/, `${label}:逐人失败没留痕 —— 那个玩家的礼金没到账,而 tenantErrors 仍是 0、页面全绿`);
    // **负向断言前先扒掉注释**(纪律 ②′/②ʸ:扫描器分不出「主张」和「对主张的引用」)。
    // 写这条时当场撞到:改动处的注释里原样引用了那个被废掉的写法(「原来是 `.catch(() => false)`」),
    // 于是断言红在一段**完全正确**的代码上 —— 而守卫红在正确的代码上,下场是被人关掉。
    const code = region.replace(/\/\/[^\n]*/g, '');
    assert.doesNotMatch(code, /\.catch\(\(\) => false\)/, `${label}:还留着 \`.catch(() => false)\` —— 这正是 #5 那个静默吞掉的写法`);
  });
}

test('**返水日结:幂等竞态输掉不许计进逐项失败**(正常的不许黄)', () => {
  // P2002 = 并发重结算的输家:行已经在库里了,玩家一分没少拿。把它记进去的后果是
  // 这一行长期黄着,而一页里只要有一行永远黄的,整页就没人看了。
  const region = regionFrom(read('src/lib/rebateAccrual.ts'),
    'export async function settleDailyRebate(', 'export async function settleDailyRebateAll',
    '返水日结函数体');
  assert.match(region, /P2002/, '逐组 catch 没有把幂等竞态摘出去 —— 正常的一轮也会黄');
  assert.match(region, /noteItem\(/, '逐组 catch 没留痕 —— 回到「催收 30 个玩家的返水没发而页面全绿」');
});

test('批四 ② 的事实源:bonus-expire 的 summary 真的带 failed 字段(判据不能指着不存在的键)', () => {
  // 谓词按键查 summary,键名打错的形态是**恒 null(恒绿)**,而正常轮次也恒 null ——
  // 两者在所有测试里同形,只有对着服务层的真实返回形状核一次才分得开。
  const src = readFileSync('src/lib/bonus.ts', 'utf8');
  const region = regionFrom(src, 'export async function expireDueBonuses', 'export interface BonusSummary', 'expireDueBonuses 函数体');
  assert.match(region, /failed: stale\.length - expired/, 'expireDueBonuses 没有返回 failed —— 判据读的键不存在,恒绿');
});

// ── 空扫判据(2026-08-26):跑完没抛错却一个用户没扫到 ─────────────────────────
// 这两条任务的产物(风控档 / 画像分层)是**下游闸的输入**:风控按档位放行提现与下注,
// 运营按分层圈人群。空扫的表现是"全站停在旧值",而任务状态一切正常。

test('风控档刷新:有租户却零扫描 → 报降级', () => {
  const msg = DEGRADED_OF['risk-band-refresh']?.({ tenants: 3, scanned: 0, changed: 0 });
  assert.ok(msg && msg.includes('3'), String(msg));
});

test('风控档刷新:正常一轮不许黄(永远黄着的行 = 没有信号)', () => {
  assert.equal(DEGRADED_OF['risk-band-refresh']?.({ tenants: 3, scanned: 120, changed: 4 }), null);
  // 没有活跃租户时零扫描是正常的,不许黄
  assert.equal(DEGRADED_OF['risk-band-refresh']?.({ tenants: 0, scanned: 0, changed: 0 }), null);
  // **不许拿 oldestBandChangeAgeHours 当判据**:它只在档位变了时才动,稳定用户会让它无限增长
  assert.equal(DEGRADED_OF['risk-band-refresh']?.({ tenants: 3, scanned: 120, changed: 0, oldestBandChangeAgeHours: 9000 }), null,
    '拿"最老档位变更"当掉队信号 = 一行永远黄着的卡');
});

test('画像刷新:空扫同样报降级(数同类)', () => {
  const msg = DEGRADED_OF['profile-refresh']?.({ tenants: 2, scanned: 0, snapshotErrors: 0, invalidConfigs: 0 });
  assert.ok(msg && msg.includes('一个用户都没扫到'), String(msg));
  assert.equal(DEGRADED_OF['profile-refresh']?.({ tenants: 2, scanned: 50, snapshotErrors: 0, invalidConfigs: 0 }), null, '正常不许黄');
});

test('全仓禁止把 oldestAgeHours 当监控口径复活(旧名已废)', () => {
  // 旧名 + 旧说法一起废掉:名字诚实了(oldestBandChangeAgeHours),说法也勘误了。
  // 这条防的是有人照着旧注释再写一遍。
  const { readFileSync: rf } = require('node:fs') as typeof import('node:fs');
  for (const f of ['src/lib/riskProfile.ts', 'src/lib/profileRefresh.ts', 'src/lib/scheduler.ts']) {
    const src = rf(f, 'utf8');
    const bad = src.split('\n').filter((l) => /\boldestAgeHours\b/.test(l) && !l.includes('勘误'));
    assert.deepEqual(bad, [], `${f} 里旧字段名 oldestAgeHours 又出现了`);
  }
});

// ── 归档与投递清理的降级判据(2026-09-02 盘点 #5)────────────────────────────
//
// 这两条此前没有判据,而「跑完了但没干成」与「本来就没事可干」在 summary 里都是一串 0。
// 归档是唯一挡住事件表无限增长的东西,它停了的表现是表一直长、没有任何信号。

test('归档:有积压且这一轮一行没删 → 黄', () => {
  const d = DEGRADED_OF['analytics-archive']!({ days: 0, aggregated: 0, deleted: 0, backlog: 12_000, cutoff: 'x' });
  assert.ok(d, '归档停了却不黄 —— 事件表会一直长下去而没人知道');
  assert.match(d!, /12000/, '没把积压数说出来,运维不知道有多严重');
});

test('归档:**正常的两种情形都不许黄**', () => {
  // ① cutoff 还没到 / 已经追平:没有积压,什么都没删是**正确**的
  assert.equal(DEGRADED_OF['analytics-archive']!({ days: 0, aggregated: 0, deleted: 0, backlog: 0, cutoff: 'x' }), null,
    '没有积压时也报黄 —— 那会让这一行永远黄着,而永远黄着的牌等于没有牌');
  // ② 首次上线积压很多天,maxBatches 截断一轮:有积压但这一轮真的在删 = 正在追平
  assert.equal(DEGRADED_OF['analytics-archive']!({ days: 3, aggregated: 90, deleted: 5_000, backlog: 40_000, cutoff: 'x' }), null,
    '正在追平也报黄 —— 首次上线那几天会天天黄');
});

test('投递清理:同一条判据,两个方向都钉', () => {
  assert.ok(DEGRADED_OF['dispatch-cleanup']!({ done: 0, failed: 0, backlog: 500 }), '清理停了却不黄');
  assert.equal(DEGRADED_OF['dispatch-cleanup']!({ done: 0, failed: 0, backlog: 0 }), null, '没有积压时报黄');
  assert.equal(DEGRADED_OF['dispatch-cleanup']!({ done: 500, failed: 2, backlog: 100 }), null, '正在清理时报黄');
});

test('接线:两个任务真的把 backlog 报进 summary(不报的话判据永远拿到 0)', () => {
  // 判据写对、任务不报这个字段,`num(s,'backlog')` 恒为 0 → 永远不黄,而两边代码单看都对。
  const arch = readFileSync('src/lib/analyticsArchive.ts', 'utf8');
  // 那次 count 抽成了具名函数(隔离守卫按「最近的声明」归属查询,写在函数尾部会归错人)
  assert.match(arch, /summary\.backlog = await countArchiveBacklog\(types, cutoff\);/, '归档没有真的去数积压');
  assert.match(arch, /async function countArchiveBacklog\([\s\S]*?prisma\.analyticsEvent\.count\(/,
    '数积压的那个函数不再真的去查库');
  const disp = readFileSync('src/lib/promoDispatch.ts', 'utf8');
  assert.match(disp, /return \{ done: done\.count, failed: failed\.count, backlog \};/, '投递清理没把积压报出来');
});

// ── 客户评级(2026-09-14)────────────────────────────────────────────────────

test('客户评级批算:租户整体失败要黄(那些人的等级停在上一次的值)', () => {
  const msg = fire('user-scoring-refresh', { tenants: 10, ran: 9, scored: 800, observing: 200, shadowTenants: 0, configInvalidTenants: 0, tenantErrors: 1 });
  assert.match(msg, /整体算失败/);
});

test('客户评级批算:配置坏了要黄 —— 运营改的权重没生效,而页面照常显示他改的值', () => {
  const msg = fire('user-scoring-refresh', { tenants: 10, ran: 10, scored: 900, observing: 100, shadowTenants: 0, configInvalidTenants: 2, tenantErrors: 0 });
  assert.match(msg, /没生效/);
});

test('**客户评级批算:样本不足不许黄** —— 新租户必然如此,按它标黄会让这一行永远黄着', () => {
  // 一页里只要有一行永远黄的,整页就没人看了,真信号被埋在里面。
  quiet('user-scoring-refresh', { tenants: 10, ran: 10, scored: 0, observing: 1200, shadowTenants: 10, configInvalidTenants: 0, tenantErrors: 0 });
});

test('客户评级批算:正常跑完不黄(含今天已算过整体跳过的情形)', () => {
  quiet('user-scoring-refresh', { tenants: 10, ran: 10, scored: 900, observing: 300, shadowTenants: 0, configInvalidTenants: 0, tenantErrors: 0 });
  quiet('user-scoring-refresh', { tenants: 10, ran: 0, scored: 0, observing: 0, shadowTenants: 0, configInvalidTenants: 0, tenantErrors: 0 });
});

test('客户评级月度评审:失败要黄(客服看的正是生效等级,停了没人会主动发现)', () => {
  const msg = fire('user-scoring-review', { tenants: 10, reviewed: 500, upgraded: 20, downgraded: 5, pendingDowngrade: 30, tenantErrors: 2 });
  assert.match(msg, /生效等级停在上一期/);
});

test('**客户评级月度评审:本期已跑过整体短路,不许黄** —— 那是幂等生效,不是故障', () => {
  quiet('user-scoring-review', { tenants: 10, reviewed: 0, upgraded: 0, downgraded: 0, pendingDowngrade: 0, tenantErrors: 0 });
});

// ── 对账历史回补执行器(T9c 第③段,战役「对账优化」,D-592)────────────────────────────
// 某天失败时执行器不抛错(执行器没坏,是运营发起的某个任务停在某天),失败计数进 summary,这里判黄。
// summary 形状 = `runReconBackfillJob` 的真实返回(`{ ranAt, job, failedJobs, firstError }`)。

test('历史回补:某个任务在某天失败要黄,文案说清去哪看、能做什么,并带上首例(哪个任务 · 哪天 · 原因)', () => {
  const msg = fire('recon-backfill', {
    ranAt: '2026-09-28T01:00:00.000Z',
    job: { id: 'job1', tenantId: 't1', dimension: 'CRYPTO:TRON', windowDate: '2026-09-20', outcome: 'failed', progressDone: 1, progressTotal: 3, error: '2026-09-20 这一天链上取数出错' },
    failedJobs: 1,
    firstError: '任务 job1(CRYPTO:TRON):2026-09-20 这一天链上取数出错',
  });
  assert.match(msg, /历史回补有 1 个任务在某天失败/);
  assert.match(msg, /回补任务/, '没指到运营能看原因、重新发起的地方');
  assert.match(msg, /重新发起/);
  assert.match(msg, /2026-09-20 这一天链上取数出错/, '没带首例,看到黄灯不知道是哪个任务、哪天');
});

test('历史回补:推进成功 / 跑完 / 没有任务 / 核不了都不许黄 —— 那是这条任务的常态', () => {
  const base = { ranAt: '2026-09-28T01:00:00.000Z', failedJobs: 0, firstError: null };
  quiet('recon-backfill', { ...base, job: null });
  quiet('recon-backfill', { ...base, job: { id: 'j', tenantId: 't', dimension: 'FIAT:sgpay', windowDate: '2026-09-20', outcome: 'advanced', progressDone: 1, progressTotal: 3 } });
  quiet('recon-backfill', { ...base, job: { id: 'j', tenantId: 't', dimension: 'FIAT:sgpay', windowDate: '2026-09-22', outcome: 'done', progressDone: 3, progressTotal: 3 } });
  quiet('recon-backfill', { ...base, job: { id: 'j', tenantId: 't', dimension: 'FIAT:sgpay', windowDate: null, outcome: 'claim_lost', progressDone: 1, progressTotal: 3 } });
});

// ── 准调节表(T15 第②段,战役「对账优化」)────────────────────────────────────────────
// 卡 §1 第 8 条:含金额未知项 → 核不了、不建单,**但出信号(进调度降级黄灯)**,不许静默;不平已建严重单,不黄。
// summary 形状 = `runReconBalanceSheetSweep` 的真实返回。

test('准调节表:有表核不了要黄,带张数与首例(通道 · 日期 · 原因);不平不黄(已建严重单)', () => {
  const base = { ranAt: '2026-09-29T01:00:00.000Z', entries: [], written: 3, unbalanced: 0, builtExceptions: 0, recomputed: 0, ...failureSummary(failureNoter()) };
  const msg = fire('recon-balance-sheet', { ...base, unresolvable: 2, firstUnresolvable: 'crypto:TRON:Tx 2026-09-28:国库地址余额读取失败' });
  assert.match(msg, /2 张调节表核不了/);
  assert.match(msg, /国库地址余额读取失败/, '没带首例,看到黄灯不知道是哪条钱路哪天');
  quiet('recon-balance-sheet', { ...base, unresolvable: 0, firstUnresolvable: null, unbalanced: 1, builtExceptions: 1 });
  quiet('recon-balance-sheet', { ...base, unresolvable: 0, firstUnresolvable: null });
});

test('准调节表:整租户失败 / 某通道没跑成也黄(不是「核不了」)', () => {
  const n = failureNoter();
  n.note(new Error('租户 t1 整体失败'));
  n.noteItem(new Error('某通道中止'));
  const msg = fire('recon-balance-sheet', { ranAt: 'x', entries: [], written: 0, unbalanced: 0, builtExceptions: 0, recomputed: 0, unresolvable: 0, firstUnresolvable: null, ...failureSummary(n) });
  assert.match(msg, /1 个租户的准调节表整体失败/);
  assert.match(msg, /没跑成/);
});
