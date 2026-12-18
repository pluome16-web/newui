import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { JOBS } from '../src/lib/scheduler';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { OUTBOUND_CLASS } from '../src/lib/providerIntegrationSpec';
import {
  PROVIDER_PROBES, PROBE_LABEL, PROBE_STALE_MS, DOWN_THRESHOLD, EMPTY_HEALTH,
  evalHealthTransition, probeVerdict, probeDegraded, healthStateKey, parseHealthState, fmtIsoShort,
  httpFailureKind,
  type HealthState, type ProbeRowInput, type ProbeEntry,
} from '../src/lib/providerProbeSpec';

// 游戏供应商在线拨测接进服务状况页(供应商接入面 task-08,2026-09-04,盘点 #4)。
//
// 判定全部**喂数据跑**(纪律 ②ˣ);源码只用来钉「登记齐不齐」与「接没接线」(②⁗)。
// 逐家 `for` 断言,不用 `some`(②⁷):合并成「至少一家有拨测」的话,删掉其中一家照样绿。

const read = (rel: string) => readFileSync(rel, 'utf8');
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

/** `providerGames.ts` 里每个 `*_PROVIDER` 常量 —— 与 `test/providerCapabilities.test.ts:43` 同一形状(动态枚举)。 */
function providerConsts(): string[] {
  const src = read('src/lib/providerGames.ts');
  const consts = [...src.matchAll(/export const \w*_PROVIDER = '([^']+)'/g)].map((m) => m[1]);
  assert.ok(consts.length >= 2, `前置断言:只扫到 ${consts.length} 个供应商常量,扫描面塌了`);
  return consts;
}

const NOW = Date.UTC(2026, 8, 4, 12, 0, 0);
const at = (msAgo: number) => new Date(NOW - msAgo);
const DOWN: HealthState = { fails: 4495, downSince: '2026-07-31T03:12:45.000Z', lastOkAt: '2026-07-31T03:09:00.000Z', lastError: 'HTTP 502', lastErrorKind: 'theirSide' };
/** 同一份「连败中」,只换成**我方请求形状错**(4xx)—— 两条路径的显示必须不同(task-19)。 */
const DOWN_OURS: HealthState = { ...DOWN, fails: 28, downSince: '2026-09-05T07:41:04.000Z', lastOkAt: null, lastError: 'HTTP 405', lastErrorKind: 'ourRequest' };
const UP: HealthState = { fails: 0, downSince: null, lastOkAt: '2026-09-04T11:59:30.000Z', lastError: null, lastErrorKind: null };
const base = (over: Partial<ProbeRowInput>): ProbeRowInput => ({
  provider: 'cryptogame', state: 'enabled', disabledReason: null, health: UP, healthAt: at(20_000), now: NOW, ...over,
});

// ── 模块形态 ──────────────────────────────────────────────────────────────────

test('纯模块:无 server-only、不 import 任何带 IO 的模块(否则本文件在 tsx --test 下 import 即中止 → 零执行)', () => {
  const src = code(read('src/lib/providerProbeSpec.ts'));
  assert.doesNotMatch(src, /server-only/);
  const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  // `ehDemoSpec` 2026-09-05 加入白名单(task-20):启动通道那一行的判定搬进本文件,
  // 它要用 `EH_CHANNEL_LABEL`。那个模块自己也是纯层(无 server-only,只引 `deploymentMode` 的纯判定)。
  for (const i of imports) assert.match(i, /^\.\/(cronSpec|gameStateSpec|providerIntegrationSpec|ehDemoSpec)$/, `引了 ${i} —— 只许引纯层`);
  const demo = code(read('src/lib/ehDemoSpec.ts'));
  assert.doesNotMatch(demo, /server-only/, 'ehDemoSpec 变得不纯了 —— 本文件会跟着在 tsx --test 下 import 即中止,零执行');
});

// ── 每家一行(动态枚举 · 逐个 for · 不用 some)───────────────────────────────────

test('**providerGames 里每个 *_PROVIDER 常量都在拨测登记表里**(加第四家常量不登记 → 这条红)', () => {
  for (const p of providerConsts()) {
    assert.ok(Object.prototype.hasOwnProperty.call(PROVIDER_PROBES, p),
      `供应商 ${p} 没有登记在 PROVIDER_PROBES(src/lib/providerProbeSpec.ts)—— 服务状况页不会有它的行,对方挂了谁都看不见`);
  }
});

test('**拨测登记表里每个键都对应一个 *_PROVIDER 常量**(字面量键不许拼错、常量删了表要跟)', () => {
  const consts = new Set(providerConsts());
  for (const k of Object.keys(PROVIDER_PROBES)) {
    assert.ok(consts.has(k), `PROVIDER_PROBES 里的键「${k}」在 providerGames.ts 里没有对应常量`);
  }
});

test('**每家的登记要么是真拨测(任务存在、间隔一致、有降级判据、归玩法侧),要么是写清理由的 none**(逐家断言)', () => {
  for (const p of providerConsts()) {
    const e = PROVIDER_PROBES[p];
    assert.ok(e, `${p} 未登记`);
    if (e.kind === 'none') {
      assert.ok(e.why.length >= 20, `${p} 登了 none 但没说清为什么(${e.why})`);
      continue;
    }
    assert.ok(e.jobKey.startsWith(`${p}-`), `${p} 的拨测任务 ${e.jobKey} 不以 ${p}- 开头 —— 调度器分流按前缀抓漏,会抓不到它`);
    const job = JOBS.find((j) => j.key === e.jobKey);
    assert.ok(job, `${p} 登记的拨测任务 ${e.jobKey} 不在 scheduler.JOBS 里 —— 登记了没人跑`);
    assert.equal(job.provider, p, `${e.jobKey} 没挂 provider=${p} —— 供应商关闭后它照常出站`);
    assert.equal(job.intervalMs, e.intervalMs, `${e.jobKey} 的调度间隔与登记表不一致 —— 说明列会把频率说错`);
    assert.ok(DEGRADED_OF[e.jobKey], `${e.jobKey} 没有降级判据 —— 测出对方挂了,任务表那一行仍是绿的`);
    assert.equal(OUTBOUND_CLASS[p]?.[e.jobKey]?.side, 'play', `${e.jobKey} 没归玩法侧 —— 关闭的供应商还在被拨,服务状况页多一行永远红的`);
  }
});

test('前置:在册各家至少两家是真拨测(登记表不许被悄悄全改成 none)', () => {
  const probes = Object.values(PROVIDER_PROBES).filter((e) => e.kind === 'probe');
  assert.ok(probes.length >= 2, `只有 ${probes.length} 家在拨测`);
});

// ── 「运营主动关闭」显示中性档:不是 down、不是黄(任务单点名要写成断言)────────────────

for (const state of ['disabled', 'unconfigured', 'forced-off'] as const) {
  test(`四态 · ${state}:那一行是中性「未拨测」—— 不是 down、不是 warn,说明写明为什么没拨`, () => {
    // 故意给它一个上一轮留下的「不可用」状态行:关闭前拨测可能正连败着,行没删。按结果判会把运营主动关闭说成对方挂了。
    const v = probeVerdict(base({ state, disabledReason: state === 'disabled' ? 'maintenance' : null, health: DOWN }));
    assert.equal(v.status, 'na', `${state} 被渲成了 ${v.status} —— down 会让运营去查对方,warn 会让这一行永远黄着`);
    assert.equal(v.label, PROBE_LABEL.notProbed);
    assert.match(v.detail, /^未拨测:/, '说明列没以标签词开头');
    assert.doesNotMatch(v.detail, /不可用|连败/, '把上一轮留下的「不可用」带出来了 —— 运营主动关闭被说成对方挂了');
  });
}

test('四态 · disabled:说明带上运营选的关闭原因(四档之一的人话),运营看得出是自己关的', () => {
  const v = probeVerdict(base({ state: 'disabled', disabledReason: 'maintenance' }));
  assert.match(v.detail, /后台连接开关已关闭/);
  // 钉人话不钉「原因:」两个字:实机第一版用了个不在四档里的键,页面显示成裸键 `upstream_maintenance` 而这条断言绿着
  assert.match(v.detail, /原因:上游维护/, '关闭原因没有翻成四档的人话');
  assert.doesNotMatch(v.detail, /maintenance/, '把原因键原样露给运营了');
});

test('四态 · unconfigured / forced-off:各说各的话(补凭据 / 找运维改 env),与定时任务表跳过行同一句', () => {
  assert.match(probeVerdict(base({ state: 'unconfigured' })).detail, /接入凭据未配齐/);
  assert.match(probeVerdict(base({ state: 'forced-off' })).detail, /PROVIDER_FORCE_OFF/);
});

test('登记为 none 的家:开着也是中性「未拨测」+ 为什么,不黄', () => {
  // 2026-09-04:这一档原来的载体是我方直连的 PP 电子(它没有只读状态接口),那家整家退役后
  // **在册两家都是真拨测,`kind: 'none'` 这条分支没有现成的主体了**。
  // 不能因此删掉这条用例:`none` 仍是登记表要求的一档(「没有状态接口的家也要登记 + 写为什么」),
  // 而没有用例走到的分支,重构时改坏了不会红(纪律 ②‴)。所以临时往登记表里塞一个主体,
  // `finally` 删掉 —— 判据仍然是行为,不是 grep 源码。
  const FAKE = 'e2e-no-probe-vendor';
  (PROVIDER_PROBES as Record<string, ProbeEntry>)[FAKE] = {
    kind: 'none', why: '这家没有可供拨测的只读状态接口,在不在线以启动失败为准',
  };
  try {
    const v = probeVerdict(base({ provider: FAKE, health: null, healthAt: null }));
    assert.equal(v.status, 'na', '登记为 none 却被渲成了别的状态');
    assert.equal(v.label, PROBE_LABEL.notProbed);
    assert.match(v.detail, /^未拨测:/, '说明列没以标签词开头');
    assert.match(v.detail, /只读状态接口/, '没有把「为什么不拨测」透出来 —— 运营会以为是漏配了');
  } finally {
    delete (PROVIDER_PROBES as Record<string, ProbeEntry>)[FAKE];
  }
  assert.ok(!(FAKE in PROVIDER_PROBES), '临时登记没清干净 —— 会污染同文件后面的用例');
});

// ── 开着 + 有拨测:四种结果 ──────────────────────────────────────────────────────

test('**对方不可用 → 红「不可用」**,说明带「连败自 <起点> · 累计 N 次」(PO 2026-09-04 要求),运营一眼看出不是刚发生的', () => {
  const v = probeVerdict(base({ health: DOWN }));
  assert.equal(v.status, 'down');
  assert.equal(v.label, PROBE_LABEL.down);
  assert.match(v.detail, /^不可用:连败自 2026-07-31 03:12 UTC · 累计 4495 次/);
  assert.match(v.detail, /最近错误:HTTP 502/);
  assert.match(v.detail, /不是本机进程,也不是后台开关/, '要说清这不是「按命令重启」能修的');
});

test('对方在线 → 绿「在线」;有零星失败(未到阈值)仍是绿,只在说明里提一句', () => {
  const ok = probeVerdict(base({ health: UP }));
  assert.equal(ok.status, 'up');
  assert.equal(ok.label, PROBE_LABEL.online);
  assert.match(ok.detail, /^在线:/);
  assert.doesNotMatch(ok.detail, /失败/);
  const flap = probeVerdict(base({ health: { ...UP, fails: 2, lastError: 'timeout' } }));
  assert.equal(flap.status, 'up', '两次失败还没到阈值,不许红');
  assert.match(flap.detail, new RegExp(`最近 2 次失败,未到判定阈值 ${DOWN_THRESHOLD} 次`));
});

test('开着但从未拨过 → 黄「待拨测」,说明指向定时任务调度循环(这是瞬时态,调度器活着 60 秒内就会消失)', () => {
  const v = probeVerdict(base({ health: null, healthAt: null }));
  assert.equal(v.status, 'warn');
  assert.equal(v.label, PROBE_LABEL.pending);
  assert.match(v.detail, /^待拨测:/);
  assert.match(v.detail, /定时任务调度循环/);
});

test('拨测结果太旧 → 黄「拨测停摆」,并把上一次结论标成「可能已过时」而不是照样说「在线」', () => {
  const v = probeVerdict(base({ health: UP, healthAt: at(PROBE_STALE_MS + 60_000) }));
  assert.equal(v.status, 'warn');
  assert.equal(v.label, PROBE_LABEL.stalled);
  assert.match(v.detail, /^拨测停摆:/);
  assert.match(v.detail, /可能已过时:在线/);
  // 刚好没过期:不黄(「正常的不许黄」)
  assert.equal(probeVerdict(base({ health: UP, healthAt: at(PROBE_STALE_MS - 1000) })).status, 'up');
});

test('**每一种结论的说明列都以标签词开头**(标签与说明用同一个词,运营才连得起来)', () => {
  const cases: ProbeRowInput[] = [
    base({ health: DOWN }), base({ health: DOWN_OURS }), base({ health: UP }), base({ health: null, healthAt: null }),
    base({ health: UP, healthAt: at(PROBE_STALE_MS + 1) }),
    base({ state: 'disabled', disabledReason: 'maintenance' }), base({ state: 'unconfigured' }), base({ state: 'forced-off' }),
    base({ provider: 'e2e-unregistered-vendor' }),
  ];
  for (const c of cases) {
    const v = probeVerdict(c);
    assert.ok(v.detail.startsWith(`${v.label}:`), `说明「${v.detail.slice(0, 30)}…」没有以标签「${v.label}」开头`);
  }
});

// ── 4xx / 5xx 分两类报(task-19,2026-09-05)──────────────────────────────────
//
// 缘起:EliteHubz 拨测用 POST 打了只收 GET 的只读接口,对方回 405,而这张卡红着写
// 「对方不可用 —— 玩家进不了该厅」。对方好好的,目录同步也在正常跑。
// **「拨不通」有两种,处置人完全不同**:我方请求形状错 → 找研发;对方挂了 → 找对方。
// 判定喂真实状态码跑,不 grep 源码(纪律 ②ˣ);两个方向各写各的断言,不合并(②⁷)。

test('**HTTP 状态码 → 该找谁**:4xx = 我方请求形状错 · 5xx = 对方挂了 · 其余说不准', () => {
  for (const st of [400, 401, 403, 404, 405, 429]) {
    assert.equal(httpFailureKind(st), 'ourRequest', `HTTP ${st} 该判成「我方请求形状错」—— 对方明确拒收了这次请求`);
  }
  for (const st of [500, 502, 503, 504]) {
    assert.equal(httpFailureKind(st), 'theirSide', `HTTP ${st} 该判成「对方侧故障」`);
  }
  for (const st of [200, 302]) assert.equal(httpFailureKind(st), 'unknown', `HTTP ${st} 不该被归进任何一侧`);
});

test('**我方请求形状错(4xx)→ 黄「拨测异常」,明说不是对方的问题**(405 那一天:对方好好的,卡片红着说不可用)', () => {
  const v = probeVerdict(base({ provider: 'elitehubz', health: DOWN_OURS }));
  assert.equal(v.status, 'warn', '4xx 被渲成了红 —— 运营会照这一行去催一个根本没出问题的对方');
  assert.equal(v.label, PROBE_LABEL.probeBroken);
  assert.match(v.detail, /^拨测异常:/, '说明列没以标签词开头');
  assert.match(v.detail, /HTTP 405/, '没把对方给的状态码透出来,研发无从下手');
  assert.match(v.detail, /不是对方故障/, '没说清这是我方打错了');
  assert.doesNotMatch(v.detail, /玩家进不了/, '这次请求连问都没问对,答不了玩家进不进得去');
  assert.doesNotMatch(v.detail, /^不可用/, '4xx 不许说成「对方不可用」');
});

test('**对方侧故障(5xx / 超时)→ 仍是红「不可用」**,与上一条措辞必须不同(两个方向各一条,不合并)', () => {
  const theirs = probeVerdict(base({ provider: 'elitehubz', health: { ...DOWN, lastError: 'HTTP 502', lastErrorKind: 'theirSide' } }));
  assert.equal(theirs.status, 'down');
  assert.equal(theirs.label, PROBE_LABEL.down);
  assert.match(theirs.detail, /玩家进不了该厅/);
  const ours = probeVerdict(base({ provider: 'elitehubz', health: DOWN_OURS }));
  assert.notEqual(theirs.label, ours.label, '两类失败用了同一个标签 —— 那就等于没分类');
});

test('说不准的那一档(业务码非 0 / 存量行没有这个键)**倒向保守的一侧**:仍按对方不可用报', () => {
  for (const kind of ['unknown', null] as const) {
    const v = probeVerdict(base({ provider: 'elitehubz', health: { ...DOWN, lastErrorKind: kind } }));
    assert.equal(v.status, 'down', `lastErrorKind=${kind} 时被判成了我方问题 —— 把真实故障说成「我们打错了」会让人不去看对方`);
  }
});

test('**降级谓词也分两类**:4xx 不许说「游戏方已判定不可用 / 玩家进不了三方厅」', () => {
  const f = probeDegraded('EliteHubz');
  const ours = f(DOWN_OURS) ?? '';
  assert.match(ours, /拨测请求被对方拒绝/, '4xx 在定时任务表那一行仍被说成对方挂了');
  assert.match(ours, /不是对方故障/);
  assert.doesNotMatch(ours, /玩家进不了三方厅/);
  const theirs = f(DOWN) ?? '';
  assert.match(theirs, /游戏方已判定不可用/);
  assert.match(theirs, /玩家进不了三方厅/);
});

test('状态机把「该找谁」带进 next;成功清掉;不表态时默认 unknown(保守档)', () => {
  const now = new Date(NOW);
  assert.equal(evalHealthTransition(EMPTY_HEALTH, false, now, 'HTTP 405', 'ourRequest').next.lastErrorKind, 'ourRequest');
  assert.equal(evalHealthTransition(EMPTY_HEALTH, false, now, 'HTTP 502', 'theirSide').next.lastErrorKind, 'theirSide');
  assert.equal(evalHealthTransition(EMPTY_HEALTH, false, now, 'x').next.lastErrorKind, 'unknown', '不传就该落到保守档');
  assert.equal(evalHealthTransition(EMPTY_HEALTH, true, now).next.lastErrorKind, null, '拨通了还留着上次的归责');
});

test('**接线:EliteHubz 拨测用 GET,签名口径不变,4xx/5xx 判定真的喂进了状态机**(②⁗:纯函数写对、接错地方,故障形态一模一样)', () => {
  const src = code(read('src/lib/elitehubzHealth.ts'));
  const probe = regionFrom(src, 'export async function probeEliteHubzStatus', 'const prev = await readProviderHealthOrEmpty', 'EliteHubz 拨测请求');
  assert.match(probe, /method: 'GET'/, '拨测不是 GET —— 那个只读接口只收 GET,POST 一律 405,拨测从上线起一次都不会成功');
  assert.doesNotMatch(probe, /method: 'POST'/, 'POST 回来了');
  assert.doesNotMatch(probe, /\bbody:/, 'GET 不许带 body(照 ehCall 的 GET 分支)');
  assert.match(probe, /ehSign\(ehSortedQuery\(payload\)/, '签名不再按 ehSortedQuery(payload) 算 —— 与唯一跑通过的出站实现分叉了');
  assert.match(probe, /providers\?\$\{qs\}/, 'payload 没进 query string —— GET 只能走这里,否则 SiteCode 根本没传');
  assert.match(probe, /httpFailureKind\(res\.status\)/, '4xx/5xx 没分类');
  assert.match(src, /evalHealthTransition\(prev, ok, now, error, errorKind\)/, '分类算出来了却没喂进状态机 —— 页面永远拿不到,等于没做');
});

test('**接线:cryptogame 那条拨测也分类**(数同类:两家写的都是 `HTTP ${status}`,只修出事的那家等于留一半)', () => {
  const src = code(read('src/lib/cryptogameHealth.ts'));
  assert.match(src, /httpFailureKind\(res\.status\)/);
  assert.match(src, /evalHealthTransition\(prev, ok, now, error, errorKind\)/);
});

test('**注释里凡说「实测…通」,必须写出方法(GET / POST)**(方法正是错的那一格,而那句话给它背了书)', () => {
  const hits = read('src/lib/elitehubzHealth.ts').split('\n').filter((l) => l.includes('实测') && l.includes('通'));
  // 带「勘误」的行是**对被推翻那句话的引用**,不是新主张 —— 不滤掉的话留痕本身会触发守卫,
  // 而删掉留痕下一个人就不知道旧说法错在哪(纪律 ②ʸ,本条写的时候当场撞到)。
  const lines = hits.filter((l) => !l.includes('勘误'));
  assert.ok(hits.length > lines.length, '前置断言:一条勘误行都没扫到 —— 那句被推翻的旧说法被删干净了,下一个人不知道它错在哪');
  assert.ok(lines.length >= 3, `前置断言:只扫到 ${lines.length} 行「实测…通」—— 扫描面塌了,这条守卫在空转`);
  for (const l of lines) {
    assert.match(l, /\bGET\b|\bPOST\b/,
      `「${l.trim()}」说了实测通过却没写方法 —— 原来那句「三个只读接口都通」正是这么给 POST 背了一年书的`);
  }
});

// ── 状态机搬家后行为不变;降级谓词喂的是任务真实返回的形状 ───────────────────────────

test('状态机:连续 3 次失败才判不可用、一次成功即恢复(自 cryptogameHealth 搬来,阈值未动)', () => {
  const now = new Date(NOW);
  let t = evalHealthTransition(EMPTY_HEALTH, false, now, 'x');
  t = evalHealthTransition(t.next, false, now, 'x');
  assert.equal(t.wentDown, false);
  t = evalHealthTransition(t.next, false, now, 'x');
  assert.equal(t.wentDown, true);
  assert.equal(t.next.fails, DOWN_THRESHOLD);
  assert.equal(evalHealthTransition(t.next, true, now).recovered, true);
});

test('**降级谓词喂状态机真实产出的 `next`(任务 run 返回的就是它)会亮;喂整个 transition 不算数**', () => {
  const now = new Date(NOW);
  let t = evalHealthTransition(EMPTY_HEALTH, false, now, 'HTTP 502');
  for (let i = 1; i < DOWN_THRESHOLD; i++) t = evalHealthTransition(t.next, false, now, 'HTTP 502');
  for (const key of ['cryptogame-status-probe', 'elitehubz-status-probe']) {
    const msg = DEGRADED_OF[key]?.(t.next) ?? null;
    assert.ok(msg, `${key}:喂 run() 的真实返回形状却不亮 —— 这正是修掉的那个缺陷(生产上黄灯一个月没亮)`);
    assert.match(msg, /连败自 .* · 累计 3 次/);
    // 反向:整个 transition(旧形状)不会亮 —— 守卫据此逼 run() 返回 next
    assert.equal(DEGRADED_OF[key]?.(t) ?? null, null);
  }
});

test('**两条拨测任务的 run 都返回摊平的 HealthState**(cryptogame 那条要取 `.next`;EliteHubz 直接返回 next)', () => {
  const s = code(read('src/lib/scheduler.ts'));
  const cg = regionFrom(s, "key: 'cryptogame-status-probe'", "key: 'cryptogame-game-sync'", 'cryptogame 拨测任务');
  assert.match(cg, /run: async \(\) => \(await probeProviderStatus\(\)\)\?\.next \?\? null/, 'cryptogame 拨测任务没有取 .next —— 谓词读顶层 downSince 恒 null,黄灯永远不亮');
  const eh = regionFrom(s, "key: 'elitehubz-status-probe'", "key: 'dispatch-cleanup'", 'EliteHubz 拨测任务');
  // 2026-09-06 T16 起这条 run 里先跑出站 IP 核对再拨测(见 elitehubzIpWatch.ts 文件头),所以钉的是
  // 「返回值就是 probeEliteHubzStatus 的返回值」这个事实,而不是箭头函数那一种写法。
  assert.match(eh, /return probeEliteHubzStatus\(now\);/, 'EliteHubz 拨测任务没有把 probeEliteHubzStatus 的返回值原样返回 —— 谓词读不到摊平的 HealthState');
  const ehSrc = code(read('src/lib/elitehubzHealth.ts'));
  assert.match(ehSrc, /return t\.next;/, 'EliteHubz 拨测没有返回 next');
  assert.match(ehSrc, /AbortSignal\.timeout\(/, '拨测没有超时 —— 对方挂住会占满任务租约');
  assert.match(ehSrc, /\/api\/sm\/services\/providers/, '拨的不是登记的那个只读接口');
});

test('probeDegraded:null / 在线 不亮(未接入环境与正常轮次不制造假告警)', () => {
  const f = probeDegraded('X');
  assert.equal(f(null), null);
  assert.equal(f(undefined), null);
  assert.equal(f(UP), null);
  assert.match(f(DOWN) ?? '', /^X 游戏方已判定不可用:连败自 2026-07-31 03:12 UTC · 累计 4495 次/);
});

test('状态行的键与解析:`<provider>:health`(cryptogame 沿用历史键);坏 JSON / 缺字段 = 从未拨测', () => {
  assert.equal(healthStateKey('cryptogame'), 'cryptogame:health');
  assert.equal(parseHealthState(null), null);
  assert.equal(parseHealthState('{'), null);
  assert.equal(parseHealthState('{"foo":1}'), null);
  assert.deepEqual(parseHealthState(JSON.stringify(DOWN)), DOWN);
  // 2026-09-05 之前写下的存量行没有 lastErrorKind —— 读成 null(说不准),不许因此把整行判成读不出来
  const legacy = parseHealthState('{"fails":11,"downSince":"2026-09-05T07:41:04Z","lastOkAt":null,"lastError":"HTTP 405"}');
  assert.ok(legacy, '旧格式的存量行被判成读不出来了 —— 页面会显示「从未拨测」');
  assert.equal(legacy.lastErrorKind, null);
  assert.equal(parseHealthState('{"fails":1,"lastErrorKind":"garbage"}')?.lastErrorKind, null, '认不出来的值不许原样带进页面');
  assert.equal(fmtIsoShort('2026-07-31T03:12:45.000Z'), '2026-07-31 03:12 UTC');
});

// ── 接线(纯函数守卫不覆盖调用点,②⁗):两侧视图都取了、页面渲的是自带标签 ─────────────────

test('接线:平台视图与租户视图**各自**取了拨测行(两处各一条断言,不合并)', () => {
  const src = code(read('src/lib/serviceHealth.ts'));
  const platform = regionFrom(src, 'export async function platformServiceHealth', 'async function runtimeNoticesAll', 'platformServiceHealth');
  assert.match(platform, /providerProbeServices\(\{ scope: 'platform' \}\)/, '平台视图没取拨测行');
  assert.match(regionFrom(platform, 'platform: [APP,', '], tenants:', '平台服务数组'), /\.\.\.providerRows/, '取了但没放进平台服务数组(能力消失)');
  const tenant = regionFrom(src, 'export async function tenantServiceHealth', 'export interface CronRow', 'tenantServiceHealth');
  assert.match(tenant, /services\.push\(\.\.\.await providerProbeServices\(\{ scope: 'tenant', tenantId: tenant\.id \}\)\)/, '租户视图没取拨测行 —— 盘点 #4 的核心诉求就是租户也看得到');
  const fn = regionFrom(src, 'export async function providerProbeServices', 'export async function jobsLoopService', 'providerProbeServices');
  assert.match(fn, /Object\.keys\(PROVIDER_PROBES\)/, '清单不是来自登记表 —— 手抄一份必漂');
  assert.match(fn, /statusLabel: v\.label/, '自带标签没传出去');
  assert.match(fn, /tenantId: view\.tenantId, published: true/, '租户侧那个上架数没按租户作用域取');
  // 人话名在接口层贴(lib 不许引厂商展示名模块),平台与租户两个分支各贴一次
  const route = code(read('src/app/api/admin/services/route.ts'));
  assert.match(route, /platform: withProviderNames\(view\.platform\)/, '平台分支没贴厂商显示名 —— 卡片标题会是供应商键');
  assert.match(route, /services: withProviderNames\(view\.services\)/, '租户分支没贴厂商显示名');
  assert.match(route, /providerLabel\(/, '贴名没走唯一的厂商显示名注册表');
});

test('接线:页面渲染优先用自带标签;两份 Service 声明的字段集相等', () => {
  const ui = read('src/app/admin/services/ServicesClient.tsx');
  const card = regionFrom(ui, 'function ServiceCard(', 'export function ServicesClient', 'ServiceCard');
  assert.match(card, /\{s\.statusLabel \?\? m\.label\}/, '卡片没渲自带标签 —— 「运营主动关闭」会显示成「未启用」');
  const fields = (src: string, from: string) => {
    const i = src.indexOf(from);
    assert.ok(i >= 0, `没找到 ${from}`);
    const body = src.slice(i + from.length, src.indexOf('\n}', i) >= 0 && src.slice(i).indexOf('{') < 200 ? src.indexOf('}', i) : i);
    return new Set(body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').split(';')
      .map((c) => c.match(/([a-zA-Z][a-zA-Z0-9]*)\s*\??\s*:/)?.[1]).filter((x): x is string => !!x));
  };
  const server = fields(read('src/lib/serviceHealth.ts'), 'export interface Service extends Health {');
  const client = fields(ui, 'interface Service extends Health {');
  assert.ok(server.size >= 6, `服务端只解析出 ${server.size} 个字段 —— 解析口径不对`);
  assert.deepEqual([...server].sort(), [...client].sort(), '两份 Service 的字段对不上 —— 客户端读不到的字段静默变 undefined');
  assert.ok(server.has('statusLabel'));
});

test('接线:「有服务已停止」横幅不把游戏方拨测的 down 算进去;供应商不可用另有一条横幅说清该找谁', () => {
  const ui = read('src/app/admin/services/ServicesClient.tsx');
  assert.match(ui, /s\.status === 'down' && s\.runBy !== 'none'/, '横幅仍把对方不可用当成「按命令重启」的进程');
  assert.match(ui, /有游戏供应商不可用/, '没有供应商不可用的横幅');
});
