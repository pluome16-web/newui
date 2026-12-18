import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_TYPES, type EventType } from '../src/lib/eventTypes';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  BET_EVENT_TYPES, FUNNEL_STEPS, MAX_WINDOW_DAYS, DEFAULT_WINDOW_DAYS,
  BEHAVIOR_TYPES, DEFAULT_BEHAVIOR_TYPES, NON_BEHAVIOR_TYPES,
  checkWindow, dayKeyInTz, dayKeysInWindow, splitByMaturity, eventLabel, eventTypeOptions,
} from '../src/lib/analyticsSpec';

const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

// 埋点查询面的口径守卫。
//
// 这个页面唯一的正确性风险是**数字看起来正常但含义不对** —— 不会崩、不会报警,
// 只会让人据此做出相反的判断。所以下面每一条断言守的都不是"能不能跑",
// 而是"算出来的东西是不是那个意思"。

// ── 漏斗第 5 步:三个下注来源(PRD 三轮里最容易做错的一条)──────────────────
test('下注判据必须同时覆盖三个来源 —— 只看自研会把三方玩家整批判成流失', () => {
  const step = FUNNEL_STEPS.find((s) => s.key === 'placedBet')!;
  for (const t of ['bet.settled', 'bet.placed', 'round.settled'] as const) {
    assert.ok(step.types.includes(t), `下注判据漏了 ${t}`);
  }
});

test('**反向用例**:只有三方整局结算的玩家,必须算"下过注"', () => {
  const step = FUNNEL_STEPS.find((s) => s.key === 'placedBet')!;
  // 模拟一个只玩三方的玩家:他一辈子不会产生 bet.settled
  const hisEvents: EventType[] = ['round.settled'];
  const hit = hisEvents.some((e) => step.types.includes(e));
  assert.ok(hit, '只玩三方的玩家被判成"没下过注" —— 这正是要防的那个错');

  // 对照:什么都没有的人才算流失
  const idle: EventType[] = ['user.login', 'page.viewed'];
  assert.ok(!idle.some((e) => step.types.includes(e)), '只登录浏览不该算下过注');
});

test('新增下注来源必须回来改判据(数同类守卫)', () => {
  // 注册表里凡是名字带 bet./round. 的型,都是下注来源的候选。
  // 将来加了第四家供应商、加了新的下注事件型,这条会红 —— 提醒回来改 BET_EVENT_TYPES。
  const candidates = (Object.keys(EVENT_TYPES) as EventType[])
    .filter((t) => t.startsWith('bet.') || t.startsWith('round.'));
  assert.ok(candidates.length >= 3, `扫到的候选只有 ${candidates.length} 个,扫描器八成坏了`);
  const missing = candidates.filter((t) => !(BET_EVENT_TYPES as readonly string[]).includes(t));
  assert.deepEqual(missing, [],
    `注册表里有下注型没进漏斗判据:${missing.join(', ')} —— 这批玩家会被判成没下过注`);
});

// ── 队列成熟度(第三轮查出的口径自相矛盾)────────────────────────────────
test('7 日回访步有 7 天观察期 —— 否则默认 7 天窗下它永远接近 0', () => {
  const step = FUNNEL_STEPS.find((s) => s.key === 'returned7d')!;
  assert.equal(step.maturityDays, 7);
  // 前五步都不该有观察期(它们是"发生过就算",没有等待语义)
  for (const s of FUNNEL_STEPS.filter((x) => x.key !== 'returned7d')) {
    assert.ok(!s.maturityDays, `${s.key} 不该有观察期`);
  }
});

test('**反向用例**:注册未满观察期的人必须被排除,且数量要报出来', () => {
  const now = new Date('2026-08-02T00:00:00Z');
  const cohort = [
    { id: 'old1', registeredAt: new Date('2026-07-20T00:00:00Z') }, // 13 天前,成熟
    { id: 'old2', registeredAt: new Date('2026-07-26T00:00:00Z') }, // 7 天前,刚好成熟
    { id: 'new1', registeredAt: new Date('2026-07-30T00:00:00Z') }, // 3 天前,未成熟
    { id: 'new2', registeredAt: new Date('2026-08-01T00:00:00Z') }, // 1 天前,未成熟
  ];
  const r = splitByMaturity(cohort, now, 7);
  assert.deepEqual(r.mature.map((x) => x.id), ['old1', 'old2'], '成熟队列不对');
  assert.equal(r.immatureCount, 2, '未成熟人数必须报出来,不能悄悄丢掉');

  // 这条是核心:不切的话分母是 4,回访率被稀释一半 —— 一个**假的低值**
  assert.notEqual(r.mature.length, cohort.length,
    '没有切成熟队列 —— 回访率会被未到期的人稀释,读出来像"玩家都不回来"');
});

test('观察期为 0 时原样返回(前五步不该被误伤)', () => {
  const now = new Date('2026-08-02T00:00:00Z');
  const cohort = [{ registeredAt: new Date('2026-08-02T00:00:00Z') }];
  const r = splitByMaturity(cohort, now, 0);
  assert.equal(r.mature.length, 1);
  assert.equal(r.immatureCount, 0);
});

// ── 日界按租户时区(#219 同源)──────────────────────────────────────────────
test('日界按租户时区,不按 UTC —— 否则整条曲线左移且不报错', () => {
  // 租户 UTC+8:北京时间 8/2 01:00 = UTC 8/1 17:00,应归到 8/2 而不是 8/1
  assert.equal(dayKeyInTz(new Date('2026-08-01T17:00:00Z'), 480), '2026-08-02');
  // 边界:北京时间 8/2 00:00 整 = UTC 8/1 16:00
  assert.equal(dayKeyInTz(new Date('2026-08-01T16:00:00Z'), 480), '2026-08-02');
  // 差一分钟就是前一天
  assert.equal(dayKeyInTz(new Date('2026-08-01T15:59:00Z'), 480), '2026-08-01');
  // UTC 租户(offset 0)不受影响
  assert.equal(dayKeyInTz(new Date('2026-08-01T17:00:00Z'), 0), '2026-08-01');
});

test('窗口日期键连续且含首尾 —— 没数据的那天要补 0 而不是让曲线断掉', () => {
  const keys = dayKeysInWindow(new Date('2026-08-02T10:00:00Z'), 7, 480);
  assert.equal(keys.length, 7);
  assert.equal(keys[6], '2026-08-02', '最后一天应是今天');
  assert.equal(keys[0], '2026-07-27', '第一天应是 6 天前');
  // 连续性:相邻两天必须差一天
  for (let i = 1; i < keys.length; i++) {
    const a = new Date(keys[i - 1] + 'T00:00:00Z').getTime();
    const b = new Date(keys[i] + 'T00:00:00Z').getTime();
    assert.equal(b - a, 86_400_000, `${keys[i - 1]} → ${keys[i]} 不连续`);
  }
});

// ── 时间窗校验(前端限制不是限制)────────────────────────────────────────
test('时间窗后端再校验:超上限、非法值一律拒', () => {
  assert.equal(checkWindow(7).ok, true);
  assert.equal(checkWindow(MAX_WINDOW_DAYS).ok, true);
  assert.equal(checkWindow(MAX_WINDOW_DAYS + 1).ok, false, '91 天竟然放行 —— 直接调接口就绕过去了');
  assert.equal(checkWindow(365).ok, false);
  assert.equal(checkWindow(0).ok, false);
  assert.equal(checkWindow(-1).ok, false);
  assert.equal(checkWindow('7' as unknown).ok, false, '字符串不该被当成数字');
  assert.equal(checkWindow(NaN).ok, false);
  assert.equal(checkWindow(undefined).ok, false);
});

test('默认窗是 7 天(2026-08-02 产品定),且不超过上限', () => {
  assert.equal(DEFAULT_WINDOW_DAYS, 7);
  assert.ok(DEFAULT_WINDOW_DAYS <= MAX_WINDOW_DAYS);
});

// ── 标签从注册表派生(口径⑥)──────────────────────────────────────────────
test('注册表里**每一型**都要有中文名 —— 新增型漏配会红', () => {
  const missing = (Object.keys(EVENT_TYPES) as EventType[]).filter((t) => eventLabel(t) === t);
  assert.deepEqual(missing, [],
    `这些事件型没配中文名,界面上会显示原始 type:${missing.join(', ')}`);
});

test('下拉选项从注册表派生,不是手抄的清单', () => {
  const opts = eventTypeOptions();
  assert.equal(opts.length, Object.keys(EVENT_TYPES).length,
    '下拉项数与注册表对不上 —— 说明它是另抄的一份,新增型不会自动出现');
  // 每一项都能拿到非空标签
  assert.ok(opts.every((o) => o.label.length > 0));
});

test('未知 type 退回原始值,不返回空白(空白让人以为界面坏了)', () => {
  assert.equal(eventLabel('some.unknown.type'), 'some.unknown.type');
});

// ── 步骤定义本身的自洽 ────────────────────────────────────────────────────
test('漏斗六步,key 不重复,除回访外每步都有判据', () => {
  assert.equal(FUNNEL_STEPS.length, 6);
  assert.equal(new Set(FUNNEL_STEPS.map((s) => s.key)).size, 6, 'step key 有重复');
  for (const s of FUNNEL_STEPS) {
    if (s.key === 'returned7d') continue; // 回访是"任一事件",不列具体型
    assert.ok(s.types.length > 0, `${s.key} 没有判据`);
    // 判据里的每一型都必须真的在注册表里(拼错了会在这里红,而不是静默零命中)
    for (const t of s.types) assert.ok(t in EVENT_TYPES, `${s.key} 的判据 ${t} 不在事件注册表里`);
  }
});

test('展示文案里不许出现字面 markdown —— antd 不解析,会显示成星号', () => {
  // **2026-08-02 实机抓到,第四次栽在同一件事上。**
  // 既有的 markdown 守卫按目录扫 `src/app/admin` + `src/components/admin`,
  // 而这几条 note 住在 `src/lib`,**从目录上就扫不到** —— 会渲染的文案现在也能来自口径层。
  // 这是「数同类」的漏:守卫按文件位置划范围,而缺陷按"这段字符串会不会进 antd"发生。
  // 所以这条守卫改成按**字段**钉,不按目录扫。
  for (const s of FUNNEL_STEPS) {
    for (const [field, v] of [['label', s.label], ['note', s.note ?? '']] as const) {
      assert.doesNotMatch(v, /\*\*/, `${s.key}.${field} 里有 markdown 星号,页面上会原样显示:${v}`);
      assert.doesNotMatch(v, /^- |\n- /, `${s.key}.${field} 里有 markdown 列表标记`);
    }
  }
});

test('口径⑩:回访步的说明里必须写清与报表页 D7 留存的差别', () => {
  // 两个数字必然不同(本页更宽),不写出来运营就得自己猜哪个对。
  const step = FUNNEL_STEPS.find((s) => s.key === 'returned7d')!;
  assert.match(step.note ?? '', /D7 留存/, '没有点名与报表页那个口径的差别');
  assert.match(step.note ?? '', /下注/, '没说清差在"要不要有下注"上');
});

// ── 行为型清单:派生 + 排除表(2026-09-02 盘点 #6)────────────────────────────
//
// 原来是一张**手抄的 8 型清单**,而 `password.reset.requested` / `.completed` 是后加的型 ——
// 加的时候没人回来改它。后果:运营查一个疑似被盗的账号,默认的行为流里看不到密码重置。
// 同一个文件里的 `BET_EVENT_TYPES` 有守卫钉着(「注册表里带 bet/round 的型都要在」),
// 而这张表一条都没有 —— 同一份文件里两种待遇。

test('行为型从注册表派生,新增一型不会被漏掉', () => {
  const all = Object.keys(EVENT_TYPES) as EventType[];
  for (const t of all) {
    const excluded = t in NON_BEHAVIOR_TYPES;
    const included = (BEHAVIOR_TYPES as readonly string[]).includes(t);
    assert.equal(included, !excluded,
      `${t} 既不在行为型里也没在排除表里说明理由 —— 新增一型只有两条路,没有第三条`);
  }
});

test('排除表里每一条都写了理由,而且不许有已经不存在的型', () => {
  const all = new Set(Object.keys(EVENT_TYPES));
  for (const [t, why] of Object.entries(NON_BEHAVIOR_TYPES)) {
    assert.ok(all.has(t), `排除表里的 ${t} 已经不在注册表里了 —— 留着会让下一个人以为它还被排除着`);
    assert.ok(why.trim().length >= 6, `${t} 的排除理由太短("${why}")—— 写不出理由说明它其实该算行为`);
  }
});

test('**密码重置属于行为轨迹**(2026-09-02 实撞的那两型)', () => {
  // 钉具体这两型,不只钉派生规则:派生规则对了但有人把它们加进排除表,同样是这个缺陷。
  // 「账号被接管」是最需要看行为流的场景,而它恰恰要看这两条。
  for (const t of ['password.reset.requested', 'password.reset.completed'] as const) {
    assert.ok((BEHAVIOR_TYPES as readonly string[]).includes(t), `${t} 不算行为轨迹了 —— 查被盗账号时看不到它`);
    assert.ok((DEFAULT_BEHAVIOR_TYPES as readonly string[]).includes(t), `${t} 被排除出默认显示了`);
  }
});

test('默认清单排除心跳,但心跳仍然算行为型(是"默认不显示",不是"删掉")', () => {
  assert.ok((BEHAVIOR_TYPES as readonly string[]).includes('session.heartbeat'),
    '心跳被整个踢出行为型了 —— 它仍然是玩家行为,只是默认不显示;踢出去会让下拉里也选不到');
  assert.ok(!(DEFAULT_BEHAVIOR_TYPES as readonly string[]).includes('session.heartbeat'),
    '默认清单里又有心跳了 —— 实测它占某些玩家时间线的 98%,会把其余行为全挤出窗口');
  // 默认清单必须是行为型的子集(不能凭空多出型)
  for (const t of DEFAULT_BEHAVIOR_TYPES) {
    assert.ok((BEHAVIOR_TYPES as readonly string[]).includes(t), `${t} 在默认清单里却不是行为型`);
  }
});

test('接线:明细流与 360 时间线共用同一份默认清单', () => {
  // 纯函数写对、调用点接错,故障形态一模一样(纪律 ②⁗)。
  // 时间线是转调 `listEvents` 的,所以只要 `listEvents` 的默认值对,两处就都对 ——
  // 这条钉的正是「它确实转调、而且没有自己另传一份 types」。
  const q = strip(readFileSync('src/lib/analyticsQuery.ts', 'utf8'));
  assert.match(q, /\{ type: \{ in: DEFAULT_BEHAVIOR_TYPES as EventType\[\] \} \}/,
    '明细流的默认型清单不是 DEFAULT_BEHAVIOR_TYPES —— 心跳会回到默认视图里');
  assert.match(q, /const r = await listEvents\(\{ tenantId, userId, days, now, take, skip: 0 \}\);/,
    '360 时间线不再转调 listEvents,或自己另传了 types —— 两处口径会分叉');
  // 界面上要说清筛掉了什么:筛过的一段被读成"他就干了这些"比噪音更糟
  const drawer = readFileSync('src/app/admin/users/Profile360Drawer.tsx', 'utf8');
  assert.match(drawer, /不含「在线心跳」/, '360 时间线没说清它筛掉了心跳');
});

// ── 读侧的规模上限(2026-09-02 盘点 #1)──────────────────────────────────────
//
// 「行为概览」原来有三个**无上限的 `findMany`**,其中一个连事件型都不筛:
// 它要的只是「每天有几个人活跃」,却把窗口内每一行都拉进 Node 内存。
// 现在 5 千行没事;心跳 + 页面浏览占 87%,按 10 万日活约 300 万行/天,
// 默认 7 天窗 = 2000 万行,时间窗上限 90 天 = 2.7 亿行。
//
// 同一个文件里漏斗有 MAX_COHORT、明细流有 take/skip —— 只有这一处掉队了。
test('行为概览的聚合下推到 SQL,不把窗口内的行拉进内存', () => {
  // ⚠️ 锚点必须钉在**代码**上,不能钉注释:`strip` 是按 `//` 到行尾切的,
  // 注释锚点在 strip 之后根本不存在(写这条守卫时当场撞到,这一轮第三次)。
  const q = strip(readFileSync('src/lib/analyticsQuery.ts', 'utf8'));
  const ov = regionFrom(q, 'export async function overview(', 'export interface EventRow', '行为概览');
  // 反面:这一段里不许再出现无上限的 findMany
  for (const m of ov.matchAll(/prisma\.analyticsEvent\.findMany\(\{[\s\S]*?\}\)/g)) {
    assert.ok(/take:/.test(m[0]),
      `行为概览里又出现了没有 take 的 findMany —— 窗口里有多少行就会拉多少行进内存:\n${m[0].slice(0, 160)}`);
  }
  // 正面:三个聚合都在 SQL 里
  assert.match(ov, /count\(DISTINCT "userId"\) AS users/, '每日活跃不再是 SQL 去重计数');
  assert.match(ov, /payload->>'path' AS k, count\(\*\) AS n/, '热门页面不再是 SQL 分组');
  assert.match(ov, /payload->>'game' AS k, count\(\*\) AS n/, '热门游戏不再是 SQL 分组');
  // 并列必须有次级排序键:没有的话同一份数据刷新两次排名就会变
  const orders = [...ov.matchAll(/ORDER BY n DESC[^`]*/g)].map((m) => m[0]);
  assert.equal(orders.length, 2, `热门榜的 ORDER BY 数量变了(${orders.length} 条)`);
  for (const o of orders) {
    assert.match(o, /ORDER BY n DESC, k ASC/, `并列没有定序(${o.trim()})—— 刷新一次排名就会变,运营会以为真的动了`);
  }
});

test('日界仍然按租户时区,不是 UTC —— 下推到 SQL 之后尤其容易写丢', () => {
  // 原注释说「不能用 SQL 的 date_trunc,那是 UTC 日」。那句话对**裸** date_trunc 成立;
  // 加上租户时区偏移之后就成立了。写丢偏移量的表现是整条曲线左移 8 小时,而且不报错。
  const q = strip(readFileSync('src/lib/analyticsQuery.ts', 'utf8'));
  const ov = regionFrom(q, 'export async function overview(', 'export interface EventRow', '行为概览');
  assert.match(ov, /"occurredAt" \+ \$\{tzMin\} \* interval '1 minute'/,
    '每日活跃的分桶没带租户时区偏移 —— 整条曲线会左移,而且不报错');
  assert.match(ov, /const tzMin = Math\.trunc\(tzOffsetMin\);/,
    '偏移量没有取整就拼进 SQL');
});
