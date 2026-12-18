import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SEGMENT_DIMS, SEGMENT_KEYS, SEGMENT_EXCLUDED, SegmentSchema,
  buildSegmentWhere, describeSegment, normalizeSegment, promoPlayerDimensions,
  type Segment,
} from '../src/lib/segmentSpec';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*') && !t.startsWith('{/*');
}).join('\n');

// 圈人两套合流(2026-08-05)。
//
// 这一批唯一会**静默产出错人群**的地方:条件被悄悄丢掉。丢掉的表现不是报错,
// 是「圈中人数比预期多」—— 而运营看到一个更大的数字,只会以为这批人本来就多。
// 所以判定全部是纯函数,单测喂真实形状跑;两套对齐做成机械判据。

const NOW = new Date('2026-08-05T12:00:00Z');
const DAY = 86_400_000;

test('**营销能圈的玩家维度,站内信必须也能圈** —— 加维度的人躲不过这条', () => {
  const promo = promoPlayerDimensions();
  // 前置断言:一个都没扫到 = 白名单改名了,而它会**静默通过**(纪律 #196)
  assert.ok(promo.length >= 9, `只扫到 ${promo.length} 个营销侧玩家维度 —— 白名单大概改了形状,这时的「绿」没有意义`);

  const covered = new Set<string>(SEGMENT_KEYS);
  const excused = new Set(Object.keys(SEGMENT_EXCLUDED));
  const missing = promo.filter((k) => !covered.has(k) && !excused.has(k));
  assert.deepEqual(missing, [],
    `营销活动能按这些维度圈人,站内信不能:${missing.join(', ')} —— `
    + '要么接进 SEGMENT_DIMS,要么在 SEGMENT_EXCLUDED 里写清为什么不接。'
    + '两套各写各的正是这一批要消灭的东西(流失分就是这么漏了一年的)');

  // 反向也要钉:站内信多出来的维度,营销侧不认识 = 两边口径又分叉了
  const extra = SEGMENT_KEYS.filter((k) => !promo.includes(k));
  assert.deepEqual(extra, [], `站内信有而营销没有的维度:${extra.join(', ')} —— 合流的意思是同一份`);
});

test('**豁免必须写理由** —— 一个空理由的豁免等于把维度悄悄删掉', () => {
  for (const [k, why] of Object.entries(SEGMENT_EXCLUDED)) {
    assert.ok(why && why.length >= 10, `${k} 的豁免理由太短或为空:「${why}」`);
  }
  assert.ok(SEGMENT_EXCLUDED.status, '账号状态被从豁免表里拿掉了 —— 它要么成为可选条件(红线破了),要么就该在这里');
});

test('校验层由注册表生成,键与维度表一一对应(手写第二份必然漂)', () => {
  const shape = Object.keys((SegmentSchema as unknown as { shape: Record<string, unknown> }).shape ?? {});
  assert.deepEqual(shape.sort(), [...SEGMENT_KEYS].sort(),
    'zod 的键与维度表对不上 —— 界面上勾得到、提交时被静默剥掉,圈人范围会悄悄变宽');
});

test('校验层认得出非法输入(不认识的维度 / 越界的分数 / 上下界写反)', () => {
  assert.equal(SegmentSchema.safeParse({ churnScore: { min: 60 } }).success, true);
  assert.equal(SegmentSchema.safeParse({ riskBand: ['high'] }).success, false,
    '风控档被当成圈人条件收下了 —— 那是「按风险画像定向发营销」,红线');
  assert.equal(SegmentSchema.safeParse({ churnScore: { min: 200 } }).success, false, '流失分越界没被拒');
  assert.equal(SegmentSchema.safeParse({ churnScore: { min: 80, max: 20 } }).success, false,
    '上下界写反了却放行 —— 圈中人数恒为 0,而界面上与「这批人不存在」长得一模一样');
  assert.equal(SegmentSchema.safeParse({ valueBand: ['Z'] }).success, false, '不存在的价值档被收下了');
});

test('留空 = 不限:空数组 / 空区间不许变成一道过滤条件', () => {
  const w = buildSegmentWhere('t1', {
    valueBand: [], lifecycle: [], tags: ['  '], churnScore: {}, daysSinceRegister: { min: null, max: null },
  }, NOW);
  assert.deepEqual(Object.keys(w).sort(), ['riskBand', 'status', 'tenantId'],
    '空条件长出了过滤项 —— 「不限」会变成「一个人都圈不到」,而运营只会以为画像没跑');
});

test('**注册天数是反向的**:「最少 30 天」= 老玩家,不是新人', () => {
  const w = buildSegmentWhere('t1', { daysSinceRegister: { min: 30 } }, NOW);
  assert.deepEqual(w.createdAt, { lte: new Date(NOW.getTime() - 30 * DAY) },
    '「注册满 30 天」被翻译成了「30 天内注册」—— 想发给老玩家的消息发给了新人,两边都查得出人、零报错');

  const w2 = buildSegmentWhere('t1', { daysSinceRegister: { max: 7 } }, NOW);
  assert.deepEqual(w2.createdAt, { gte: new Date(NOW.getTime() - 7 * DAY) }, '「7 天内注册」的方向反了');

  const w3 = buildSegmentWhere('t1', { daysSinceRegister: { min: 7, max: 30 } }, NOW);
  assert.deepEqual(w3.createdAt, {
    lte: new Date(NOW.getTime() - 7 * DAY), gte: new Date(NOW.getTime() - 30 * DAY),
  }, '注册天数区间的两端接反了');
});

test('流失分 null(特征不足)不被任何区间圈中 —— 与营销侧同一口径', () => {
  // SQL 的 gte/lte 天然排除 null,所以这里钉的是「不许出现把 null 也算进来的写法」
  const w = buildSegmentWhere('t1', { churnScore: { min: 0 } }, NOW);
  assert.deepEqual(w.churnScore, { gte: 0 },
    '流失分下限 0 没落成 gte —— 写成「不过滤」的话,特征不足的人会被当成 0 分一起发,'
    + '而 0 分的意思是「最不可能流失」,正好发反');
  const src = code(read('src/lib/segmentSpec.ts'));
  assert.doesNotMatch(src, /churnScore:\s*\{[^}]*\bOR\b/,
    '流失分的条件里出现了 OR —— 多半是有人把 null 补回来了,那会把「没数据」当成一种分值');
});

test('国家代码统一大写(运营手打小写不该圈不到人)', () => {
  const w = buildSegmentWhere('t1', { country: ['cn', ' jp '] }, NOW);
  assert.deepEqual(w.country, { in: ['CN', 'JP'] }, '国家代码没归一化 —— 手打小写会一个人都圈不到,且零提示');
});

test('标签命中任意一个即算(维内是「或」,与其余维度一致)', () => {
  const w = buildSegmentWhere('t1', { tags: ['a', 'b'] }, NOW);
  assert.deepEqual(w.tags, { hasSome: ['a', 'b'] },
    '标签变成了「全部命中」—— 维内语义与别的维度不一致,运营勾两个标签会圈到几乎没人');
});

test('条件 → 人话:审批摘要与历史条件列共用一句(两处各写会对不上)', () => {
  assert.equal(describeSegment({}), '不限(全体正常玩家)');
  assert.equal(
    describeSegment({ valueBand: ['S'], churnScore: { min: 60 }, daysSinceRegister: { min: 30, max: 90 } }),
    '价值档 价值 S 档 × 流失分 ≥ 60分 × 注册天数 30–90天',
  );
});

test('**历史批次的条件仍然读得出来**(2026-08-05 之前是旧的复数键形状)', () => {
  // 这是库里真实存在的形状 —— 存量批次是已经发生过的记录,不改写它,读侧认两种
  const legacy = { valueBands: ['A', 'B'], lifecycles: ['churned'] };
  assert.deepEqual(normalizeSegment(legacy), { valueBand: ['A', 'B'], lifecycle: ['churned'] });
  assert.match(describeSegment(legacy), /价值 A 档/, '历史批次的圈人条件显示不出来了 —— 事后追查「发给了谁」会断线');
  // 新形状不受影响,且两种键同时存在时以新键为准(不打架)
  assert.deepEqual(normalizeSegment({ valueBand: ['S'], valueBands: ['C'] }), { valueBand: ['S'] });
  assert.deepEqual(normalizeSegment(null), {});
  assert.deepEqual(normalizeSegment('乱七八糟'), {});
});

// ── 接线(纯函数守卫不覆盖,纪律 ②⁗)────────────────────────────────────────

test('**界面控件由注册表生成**,页面里不许再写死维度', () => {
  const src = code(read('src/app/admin/notifications/AdminNotificationsClient.tsx'));
  assert.match(src, /SEGMENT_DIMS/, '群发表单没从维度注册表渲染 —— 加了维度运营点不到,正是这一批要修的形态');
  // 判据是「页面里没有自己那份值集」,不是「文件里出现过 SEGMENT_DIMS」——
  // 后者在 import 行就成立,把旧的硬编码拷回来照样绿(纪律 ②ˣ)。
  assert.doesNotMatch(src, /'churned'.*'declining'|'declining'.*'churned'/,
    '页面里又出现了一份生命周期值集 —— 两份必然漂');
  assert.doesNotMatch(src, /\['S', 'A', 'B', 'C'\]/, '页面里又出现了一份价值档值集');
  // **运营看得到的地方不许出现英文枚举值**(2026-08-05 实机验收当场看到的:
  // 生命周期那栏的占位符显示成 `new / inactive / churned …`)。
  // 判据钉在「占位符从哪来」上:从 `o.value` 拼就是错的,从 `o.label` 拼才对。
  assert.doesNotMatch(src, /placeholder=\{[^}]*o\.value/,
    '下拉占位符是用枚举值拼的 —— 运营会看到 new / inactive / churned 这种词,而单测与构建都不会响');
});

// ⚠️ 原「审批摘要与实发走同一份条件」已随「审批闸瘦身」(2026-09-22)退役 ——
// `notification.broadcast` 不再进审批闸,`approvalActions.ts` 里没有这条执行器了,
// 「审批人看到的」与「实发的」不再是两处代码、两次渲染:路由自己校验 + 自己发送,
// 天然是同一份条件,不需要再单独钉「两处对得上」。

test('**接口层收的维度也来自注册表**(白名单写死在路由里的话,新维度进不来)', () => {
  const src = code(read('src/app/api/admin/notifications/route.ts'));
  assert.match(src, /segment: SegmentSchema/, '接口没用注册表生成的校验');
  assert.doesNotMatch(src, /z\.enum\(\['S', 'A', 'B', 'C'\]\)/, '接口里又写死了一份价值档枚举');
});

test('每个维度都得有运营看得懂的名字和说明(界面直接显示这两句)', () => {
  for (const d of SEGMENT_DIMS) {
    assert.ok(d.label && d.label.length >= 2, `${d.key} 没有运营语言的名字`);
    assert.ok(d.hint && d.hint.length >= 8, `${d.key} 没有说明 —— 运营看到一个筛选框但不知道它筛的是什么`);
    if (d.kind === 'range') {
      assert.ok(typeof d.numMin === 'number' && typeof d.numMax === 'number', `${d.key} 是区间维度却没有上下界`);
    }
  }
});
