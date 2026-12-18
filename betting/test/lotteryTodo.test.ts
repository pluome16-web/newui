import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TENANT_MENUS, canSeeMenu } from '../src/lib/permissions';
import {
  LOTTERY_LIVE_STATUSES, LOTTERY_PENDING_STATUSES, LOTTERY_NO_LIVE_LABEL,
  lotteryDraftHint, lotteryNoLiveLabel, lotteryTodoFrom,
} from '../src/lib/lotteryTodoSpec';
import { regionFrom } from './sliceAt';

/**
 * 六合彩待办信号:顶栏待办条两项 + 首页「待你处理」两项
 * (2026-09-11 战役「六合彩修复」T05,PO 定 D-153 / D-168 / D-165)。
 *
 * 要守的是三件事,每一件都有「单看都对、合起来错」的形态:
 * ① **首页与顶栏同一个数**。两处各写一遍 where,表现是「顶栏说 2 期、首页说 3 期」,
 *    而运营信哪个全看运气 —— 比少一处提示更糟(D-153)。
 * ② **「有没有在售期」的状态集合必须与调度器判「下一期顶不上来」的那一个相同**。
 *    少一个 `SCHEDULED`,排队中的下一期被当成「没有在售」,运营被叫去建一期重复的;
 *    而两边代码单看都对、typecheck 与现有单测全绿。
 * ③ **两项的权限与落点各自成对**:录号 / 审核在开奖管理(三种六合彩权限任一),
 *    建期在期次管理(只有 `lottery.manage` 进得去)。写反的表现是
 *    「看得到、点进去被弹回首页」——admin-design 明写比没有入口更糟。
 *
 * 逐项各一条(纪律 ②⁷):合成「至少有一项齐」的话,删掉其中一项照样绿,而那正是缺陷形态。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 只看真代码:注释行里写着被扫的那些名字,不滤掉的话断言恒真(纪律 ②′)。 */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const SHELL = 'src/app/admin/AdminShell.tsx';
const DASH = 'src/lib/tenantDashboard.ts';
const ROUTE = 'src/app/api/admin/lottery/todo-count/route.ts';
const READ_SIDE = 'src/lib/lotteryTodo.ts';

const draw = (issue: string, status: string, closeAt: string) => ({ issue, status, closeAt: new Date(closeAt) });

// ── ① 口径:行为断言(喂真实数据形状跑一遍,不 grep 源码 —— 纪律 ②ˣ)────────────

test('① 待处理期数与「最久那一期」:全部 CLOSED + ENTERED,oldest 取封盘最早的', () => {
  const v = lotteryTodoFrom({
    pending: [draw('2026-001', 'CLOSED', '2026-09-01T12:00:00Z'), draw('2026-002', 'ENTERED', '2026-09-05T12:00:00Z')],
    enabledCodes: ['hk6'], liveCodes: ['hk6'], draftsByCode: {},
  });
  assert.equal(v.pendingCount, 2, '待录号 / 待审核应当两期都算 —— 只算超时的那一档归平台侧降级信号');
  assert.equal(v.oldest?.issue, '2026-001', 'oldest 应当是封盘最早的那一期(hint 里的「等了多久」靠它)');
  assert.equal(v.noLiveDraw, false, '有在售期时不该报「无在售期」');
});

test('② 在售 = OPEN **或** SCHEDULED:只有排队待开的那一期也算在售', () => {
  const only = (liveCodes: string[]) => lotteryTodoFrom({
    pending: [], enabledCodes: ['hk6'], liveCodes, draftsByCode: {},
  }).noLiveDraw;
  assert.equal(only(['hk6']), false, '有在售 / 排队的期次时不该报停售');
  assert.equal(only([]), true, '既没有投注中也没有排队待开 —— 这就是彩票实际停售');
});

test('③ 草稿不算在售,但要把草稿数说出来(它卡在「待确认赔率」)', () => {
  const v = lotteryTodoFrom({ pending: [], enabledCodes: ['hk6'], liveCodes: [], draftsByCode: { hk6: 3 } });
  assert.equal(v.noLiveDraw, true, '草稿不开卖 —— 手里只有草稿仍然是停售');
  assert.equal(v.draftCount, 3, '草稿数没数出来,运营不知道只差确认赔率这一步');
  assert.equal(lotteryNoLiveLabel(3), `${LOTTERY_NO_LIVE_LABEL} · 3 期草稿待确认赔率`);
  assert.equal(lotteryNoLiveLabel(0), LOTTERY_NO_LIVE_LABEL, '没有草稿时不该拼一句空话');
  assert.equal(lotteryDraftHint(0), '', '草稿为 0 时 hint 片段应当是空串(由调用方 filter 掉)');
});

test('④ 彩种没启用:「停售」那一项不出,草稿也不数', () => {
  const v = lotteryTodoFrom({ pending: [], enabledCodes: [], liveCodes: [], draftsByCode: { hk6: 5 } });
  assert.equal(v.noLiveDraw, false, '没开六合彩的租户不该收到六合彩停售的待办');
  assert.equal(v.draftCount, 0, '未启用彩种的草稿不该被数进来');
});

// ⚠️ 这一条与 ④ 的方向**相反**,而且必须两条都在(PO 2026-09-12 裁决)。
// 本条立下来之前,④ 的标题写的是「彩种没启用,**两项**都不该出现」,而它喂的 `pending` 是空数组 ——
// 第一项在那条用例里**不可能显现差异**(纪律 ②⁶:走到了那一行,但初始状态让走到与不走到同值),
// 于是一句没验证过的结论被写进了标题,读的人会据此把第一项也接上 `enabled` 过滤。
test('④′ 彩种关掉**不影响**历史期次:还没结算的「待录号 / 待审核」照样要出', () => {
  const v = lotteryTodoFrom({
    // 彩种已关(enabledCodes 空),但库里还躺着两期没人处理 —— 这正是实机撞到的形态。
    pending: [
      { issue: 'T05-001', status: 'CLOSED', closeAt: new Date('2026-09-01T00:00:00Z') },
      { issue: 'T05-002', status: 'ENTERED', closeAt: new Date('2026-09-03T00:00:00Z') },
    ],
    enabledCodes: [], liveCodes: [], draftsByCode: {},
  });
  assert.equal(v.pendingCount, 2,
    '关彩种**不会**自动结算或退掉已封盘期次的注 —— 那些钱还冻在玩家账上、仍然得有人去录号。'
    + '把这一项按 enabled 收掉,等于让那笔冻结款失去唯一的提醒(PO 2026-09-12 裁决)');
  assert.equal(v.oldest?.issue, 'T05-001', '最久那一期仍要说出来,它决定了钱冻了多久');
  assert.equal(v.noLiveDraw, false, '「停售」那一项仍然不出 —— 彩种是运营自己关的,报停售是噪音');
});

test('⑤ 多彩种:只数「停售那些彩种」手里的草稿', () => {
  const v = lotteryTodoFrom({
    pending: [], enabledCodes: ['hk6', 'other'], liveCodes: ['hk6'], draftsByCode: { hk6: 9, other: 2 },
  });
  assert.equal(v.noLiveDraw, true, '有一个启用彩种停售就该报');
  assert.equal(v.draftCount, 2, '在售那个彩种的草稿不该算进停售提示里');
});

// ── ② 状态集合与调度器同源(用**另一种原理**取数:读 lottery.ts 源码)──────────

test('⑥ 「在售」集合 = 调度器判「下一期顶不上来」的那一个(lottery.ts 的 lanes)', () => {
  // 守卫与被验对象不共用常量:这边 import 常量,那边从 `runLotteryTick` 的源码里解析。
  // 共用一份的话错误会对称抵消(纪律:守卫与被验对象同源)。
  const lanes = regionFrom(code(read('src/lib/lottery.ts')), 'prisma.lotteryDraw.groupBy({', '});',
    '⑥ runLotteryTick 里按 (tenantId, lotteryCode) 分组取在售车道的那段');
  const m = /status: \{ in: \[([^\]]+)\] \}/.exec(lanes);
  assert.ok(m, '⑥ 解析不出调度器那条 where 的状态集合 —— 守卫已失去目标');
  const theirs = m[1].split(',').map((x) => x.trim().replace(/'/g, ''));
  assert.deepEqual([...LOTTERY_LIVE_STATUSES], theirs,
    '「在售」的集合与调度器不一致 —— 少一个 SCHEDULED 就会把「马上开卖的下一期」报成停售');
  assert.deepEqual([...LOTTERY_LIVE_STATUSES], ['OPEN', 'SCHEDULED']);
});

test('⑦ 「待处理」集合 = 封盘待录号 + 已录号待审核', () => {
  assert.deepEqual([...LOTTERY_PENDING_STATUSES], ['CLOSED', 'ENTERED']);
  // schema 的枚举注释是这两档含义的事实源;掉一个就是「录完号没人审」永远没有信号。
  const schema = read('prisma/schema.prisma');
  assert.match(schema, /CLOSED \/\/ 已封盘,待录入开奖/, '⑦ schema 里 CLOSED 的含义变了,回来重核这个集合');
  assert.match(schema, /ENTERED \/\/ 已录开奖号码,待审核/, '⑦ schema 里 ENTERED 的含义变了,回来重核这个集合');
});

// ── ③ 同源:首页与顶栏都只调 `lotteryTodo`,逐处各一条 ─────────────────────────
/**
 * ⚠️ ⑧⑨⑩ 三条在 2026-09-12 从 `match` 改成了**枚举式**(包 A 关卡验收 F-1 的数同类)。
 *
 * 原来三条都是「文件里出现过某个调用 + 没出现过某个禁用字样」。它们保证「还在调共用读函数」,
 * **不保证没有第二个来源** —— 当天实测(保留全部原调用、只**另加**一份自己算的口径):
 * · ⑧ 首页再加一项自己算的六合彩待办 → 18 条全绿;
 * · ⑨ 读口把 `pending` 换成一个自己写的函数(不带 `prisma.` 字样)→ 全绿;
 * · ⑩ 读侧另加一次 `prisma.lotteryDraw.count` 并用它覆盖 `pendingCount` → 全绿。
 * **删一处会红,加一处照样绿**,而 D-153 要防的正是「两处各说一个数」。
 *
 * 所以每条都补一份 `deepEqual` 的完整清单(用别的原理算出来的事实,与 ⑬ 同一写法):
 * 多一个来源 = 清单多一项 = 红,报错把多出来的那一项原文打出来(纪律 ②ᵉ)。
 * 维护成本是有意的:动了这三处的取数,就要回来把清单改对。
 */

test('⑧ 首页「待你处理」调共用读函数,不自己查期次(枚举:待办项与用到的字段都是登记过的)', () => {
  const src = code(read(DASH));
  assert.match(src, /lotteryTodo\(t\)/, '首页没调共用读函数 —— 它一旦自己查,就会与顶栏说不同的数');
  assert.doesNotMatch(src, /lotteryDraw\./, '首页又自己查 lotteryDraw 了(D-153:口径只有 lotteryTodo 一份)');
  const todos = regionFrom(src, 'const items: TodoItem[] = [', '  return orderTodos(items);', '首页待办清单');
  assert.deepEqual([...todos.matchAll(/key: '([^']+)'/g)].map((m) => m[1]),
    ['withdrawals', 'payouts', 'promo', 'lottery', 'lottery-no-live', 'risk', 'approvals'],
    '首页待办清单的项变了 —— 多出来的六合彩项就是第二个口径来源(两项各说一个数);'
    + '真要增删待办项,回来把这份清单改对,并确认新项的数不是在这里另算的');
  assert.deepEqual([...new Set([...todos.matchAll(/\blottery\.(\w+)/g)].map((m) => m[1]))].sort(),
    ['draftCount', 'noLiveDraw', 'oldest', 'pendingCount'],
    '首页用到的六合彩字段变了 —— 这些必须全部来自 `lotteryTodo` 那一次调用,不许在这里拼第二份');
});

test('⑨ 顶栏的读口调共用读函数,自己不写任何查询(枚举:取数与返回的三个数都是登记过的)', () => {
  const src = code(read(ROUTE));
  assert.match(src, /lotteryTodo\(tenantId\)/, '读口没调共用读函数');
  assert.doesNotMatch(src, /prisma\./, '读口自己写了查询 —— 口径要与首页同源(admin-design「待办条只取数、不算口径」)');
  assert.match(src, /tenantOnly: true/, '读口没收敛到租户侧 —— 平台运营不该拿到某个租户的待办数');
  assert.match(src, /catch \{/, '读口没有兜底 —— 角标不该让任何页面 500');
  assert.deepEqual([...src.matchAll(/await ([A-Za-z_$][\w.]*)\(/g)].map((m) => m[1]), ['adminScope', 'lotteryTodo'],
    '读口里多了一次取数 —— 它只许问权限(adminScope)与共用读函数(lotteryTodo),别的来源都是第二份口径');
  assert.deepEqual(src.split('\n').filter((l) => /^\s+(pending|noLive|drafts):/.test(l)).map((l) => l.trim()), [
    'pending: canBoard ? todo.pendingCount : 0,',
    'noLive: canDraws && todo.noLiveDraw ? 1 : 0,',
    'drafts: canDraws ? todo.draftCount : 0,',
  ], '返回的三个数不再逐字取自 `todo` —— 中间只要插一个自己写的函数,顶栏就会与首页说不同的数');
});

test('⑩ 读侧把口径交给纯函数,不在 where 里另算(枚举:查询与口径调用都是登记过的)', () => {
  const src = code(read(READ_SIDE));
  assert.match(src, /lotteryTodoFrom\(\{/, '读侧没调口径层 —— 判定又回到没有单测的地方(纪律 ②ᶜ)');
  assert.match(src, /\{ in: \[\.\.\.LOTTERY_PENDING_STATUSES\] \}/, '读侧没用「待处理」那个常量');
  assert.match(src, /\{ in: \[\.\.\.LOTTERY_LIVE_STATUSES\] \}/, '读侧没用「在售」那个常量');
  assert.match(src, /where: \{ tenantId, enabled: true \}/, '「彩种已启用」这个前提没了 —— 没开六合彩的租户会收到六合彩待办');
  assert.deepEqual([...src.matchAll(/prisma\.(\w+)\.(\w+)\(/g)].map((m) => `${m[1]}.${m[2]}`),
    ['lotteryDraw.findMany', 'lotteryConfig.findMany', 'lotteryDraw.groupBy', 'lotteryDraw.groupBy'],
    '读侧的查询变了 —— 多一次查询就是多一份口径(实测:另加一次 `lotteryDraw.count` 覆盖 pendingCount,旧守卫全绿)');
  assert.equal((src.match(/lotteryTodoFrom\(/g) ?? []).length, 1,
    '口径层被调了不止一次 —— 两次调用意味着两份结果,而只有一份会被返回');
});

// ── ④ 顶栏两项:state → 读口 → TODOS 一行,**逐项各一条** ─────────────────────

const shellTodoLine = (key: string) => {
  const todos = regionFrom(code(read(SHELL)), 'const TODOS:', '];', `顶栏待办条(找 key '${key}')`);
  const line = todos.split('\n').find((l) => l.includes(`key: '${key}'`));
  assert.ok(line, `顶栏待办条少了「${key}」这一项`);
  return line;
};

test('⑪ 顶栏第一项「待录号 / 待审核」:state → 读口字段 → TODOS 一行三处齐', () => {
  const src = code(read(SHELL));
  assert.match(src, /const \[lotteryPending, setLotteryPending\] = useState\(0\)/, '第一项的 state 没了');
  assert.match(src, /setLotteryPending\(j\.data\.pending \?\? 0\)/, '第一项没接读口的 pending 字段');
  const line = shellTodoLine('lottery');
  assert.ok(line.includes("label: '六合彩待录号 / 待审核'"), '第一项的文案变了');
  assert.ok(line.includes('count: lotteryPending'), '第一项读的不是 lotteryPending —— 与侧栏角标不同源');
  assert.ok(line.includes('${prefix}/lottery`'), '第一项没落在开奖管理 /admin/lottery');
  assert.ok(line.includes('show: canSeeLotteryBoard'), '第一项没挂开奖管理那道可见闸');
  // 侧栏角标与顶栏读同一份 state(运营不会主动去点一个看不出有没有事的菜单项)。
  assert.match(regionFrom(src, 'const BADGES:', '};', '角标表'), /'\/lottery': lotteryPending/,
    '开奖管理的侧栏角标没读 lotteryPending');
});

test('⑫ 顶栏第二项「当前无在售期」:state → 读口字段 → TODOS 一行三处齐', () => {
  const src = code(read(SHELL));
  assert.match(src, /const \[lotteryNoLive, setLotteryNoLive\] = useState\(0\)/, '第二项的 state 没了');
  assert.match(src, /setLotteryNoLive\(j\.data\.noLive \?\? 0\)/, '第二项没接读口的 noLive 字段');
  assert.match(src, /setLotteryDrafts\(j\.data\.drafts \?\? 0\)/, '草稿数没接读口的 drafts 字段');
  const line = shellTodoLine('lottery-no-live');
  assert.ok(line.includes('label: lotteryNoLiveLabel(lotteryDrafts)'),
    '第二项没用共用文案函数 —— 顶栏与首页会各说一套草稿数');
  assert.ok(line.includes('count: lotteryNoLive'), '第二项读的不是 lotteryNoLive');
  assert.ok(line.includes('${prefix}/lottery-draws`'), '第二项没落在期次管理 /admin/lottery-draws(建期在那一页,D-168)');
  assert.ok(line.includes('show: canSeeLotteryDraws'), '第二项没挂期次管理那道可见闸');
});

test('⑬ 两项都从同一个读口取数(拆成两个读口会出现「一项刷了另一项没刷」)', () => {
  const src = code(read(SHELL));
  assert.match(src, /fetch\('\/api\/admin\/lottery\/todo-count'\)/, '外壳没取六合彩待办的数');
  assert.equal((src.match(/\/api\/admin\/lottery\/todo-count/g) ?? []).length, 1, '读口被取了不止一次');
  // ⚠️ 上面两条**证明不了标题里那个「两项都」**:把第二项改成去取一个**新增的**读口
  // (例如 `/api/admin/lottery/no-live`),`todo-count` 仍然只出现一次,两条照样绿 ——
  // 而那正是「一项刷了另一项没刷」的形态(纪律 ②⁷:断言的粒度要等于会各自出错的那个单位)。
  // 所以再钉一条**用别的原理算出来的事实**:外壳里指向六合彩的读口**有且只有这一个**。
  const lotteryFetches = [...src.matchAll(/fetch\('(\/api\/admin\/lottery[^']*)'\)/g)].map((m) => m[1]);
  assert.deepEqual(lotteryFetches, ['/api/admin/lottery/todo-count'],
    `外壳里六合彩的读口不止一个(${lotteryFetches.join(' · ')}) —— 两项必须来自同一次取数,`
    + '否则两个 state、两个定时器,顶栏会出现「一项刷了另一项没刷」');
});

// ── ⑤ 权限:两项各自成对,两个方向都断 ───────────────────────────────────────

const menuOf = (path: string) => {
  const m = TENANT_MENUS.find((x) => x.path === path);
  assert.ok(m, `菜单表里没有 ${path} —— 顶栏那一项会静默消失`);
  return m;
};

test('⑭ 第一项的可见性 = 开奖管理:三种六合彩权限任一', () => {
  const m = menuOf('/admin/lottery');
  for (const p of ['lottery.manage', 'lottery.enter', 'lottery.review']) {
    assert.equal(canSeeMenu(m, [p]), true, `只有 ${p} 的运营应当看到「待录号 / 待审核」这一项`);
  }
  assert.equal(canSeeMenu(m, ['users.manage']), false, '没有任何六合彩权限的人不该看到这一项');
  // 接线:顶栏那道闸问的就是这个菜单项,不是自己写的一串权限表达式。
  const src = code(read(SHELL));
  assert.match(src, /const canSeeLotteryBoard = canSeePage\('\/admin\/lottery'\)/,
    '第一项的闸没绑在开奖管理那个菜单项上');
  assert.match(src, /const canSeePage = \(path: string\) => visible\.some\(\(m\) => m\.path === path\)/,
    'canSeePage 没问 visible(它才是 canSeeMenu 过滤出来的那份)');
  assert.doesNotMatch(src, /permissions\.includes\('lottery\./,
    '外壳又自己写了一遍六合彩的权限判定 —— 判定只许有 canSeeMenu 一份(D-165)');
});

test('⑮ 第二项的可见性 = 期次管理:只给 lottery.manage', () => {
  const m = menuOf('/admin/lottery-draws');
  assert.equal(canSeeMenu(m, ['lottery.manage']), true, '有建期权限的人应当看到「当前无在售期」');
  for (const p of ['lottery.enter', 'lottery.review']) {
    assert.equal(canSeeMenu(m, [p]), false,
      `只有 ${p} 的运营不该看到「当前无在售期」—— 他点进期次管理会被弹回首页(D-168)`);
  }
  const src = code(read(SHELL));
  assert.match(src, /const canSeeLotteryDraws = canSeePage\('\/admin\/lottery-draws'\)/,
    '第二项的闸没绑在期次管理那个菜单项上');
});

// ── ⑥ 首页两项 ──────────────────────────────────────────────────────────────

test('⑯ 首页「待你处理」的六合彩两项:各自读共用读函数的哪个字段、落在哪一页', () => {
  const todos = regionFrom(code(read(DASH)), 'const items: TodoItem[] = [', '  return orderTodos(items);', '首页待办清单');
  const pending = regionFrom(todos, "key: 'lottery',", '},', "首页「六合彩待处理」那一项");
  assert.match(pending, /count: lottery\.pendingCount/, '首页第一项没读共用读函数的 pendingCount');
  assert.match(pending, /href: '\/admin\/lottery'/, '首页第一项应当落在开奖管理');
  const noLive = regionFrom(todos, "key: 'lottery-no-live',", '},', "首页「当前无在售期」那一项");
  assert.match(noLive, /count: lottery\.noLiveDraw \? 1 : 0/, '首页第二项没读共用读函数的 noLiveDraw');
  assert.match(noLive, /href: '\/admin\/lottery-draws'/, '首页第二项应当落在期次管理(建期在那一页,D-168)');
  assert.match(noLive, /lotteryDraftHint\(lottery\.draftCount\)/, '首页第二项没用共用的草稿文案');
  assert.match(noLive, /label: LOTTERY_NO_LIVE_LABEL/, '首页第二项的标题没用共用常量 —— 两处会各写一套说法');
});

// ── ⑦ 待办条那一行不许写 overflow(admin-design,实机踩过)──────────────────

test('⑰ 待办条那一行仍然不许写 overflow(多了两项也不许拿滚动条兜)', () => {
  const src = read(SHELL);
  const row = regionFrom(src, 'headerContentRender={() => (', 'actionsRender', '待办条那一行');
  assert.doesNotMatch(code(row), /overflow/,
    '待办条那一行写了 overflow —— 角标比行高多几像素,纵向 auto 会常驻一根竖滚动条(看着像分隔线)');
});
