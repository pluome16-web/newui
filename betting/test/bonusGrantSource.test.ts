import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bonusSourceName, matchedSourceBuckets, BONUS_SOURCE_LABEL,
  NO_CAMPAIGN_LABEL, ORPHAN_RULE_LABEL, LABELLED_SOURCE_TYPES, UNLABELLED_SOURCE_TYPES,
} from '../src/lib/bonusGrantSource';

// 后台「奖金发放记录」的**来源**列(2026-09-09 修)。
//
// 原缺陷:来源名只按 `campaignId` 解析,取不到就回落成常量「里程碑奖励」。而双轨退役后
// 原生规则发的奖金 `campaignId` 全是 null、归属落在 `ruleId` 上 —— 于是运营看到的来源
// 几乎全是「里程碑奖励」,分不出哪笔是哪条活动发的;真正的推广返佣里程碑与规则发放
// 混在同一个词下面;VIP 生日礼金也被写成里程碑奖励。**后台显示一个错的事实,比不显示更糟。**
//
// 判定口径抽进无 IO 的纯模块,断言写在**行为**上(纪律 ②ˣ:grep 源码只能证明某个符号
// 出现过,永远证明不了它此刻指的是什么)。下半段另钉接线(纪律 ②⁗:函数写对、接错地方,
// 故障形态一模一样)。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const ROUTE = 'src/app/api/admin/bonus-grants/route.ts';
const COMP = 'src/app/admin/promo-rules/BonusGrants.tsx';

const rules = new Map([['r1', '首充 100% 送']]);
const camps = new Map([['c1', '旧版首充活动']]);
const g = (o: Partial<Parameters<typeof bonusSourceName>[0]>) =>
  bonusSourceName({ campaignId: null, ruleId: null, sourceType: null, ...o }, rules, camps);

// ── ① 行为:这就是修掉的那个缺陷 ────────────────────────────────────────────
test('**规则发的奖金显示规则名,绝不是「里程碑奖励」**(原缺陷本体)', () => {
  const name = g({ ruleId: 'r1', sourceType: 'promo' });
  assert.equal(name, '首充 100% 送');
  assert.notEqual(name, '里程碑奖励', '规则发放又被说成里程碑奖励了');
});

test('规则名优先于活动名 —— 迁移产物两列都有,而运营维护的是规则名', () => {
  // 与 `tenantReports.campaignRoi` 同序(那条 SQL 的注释写着理由:活动名往往是历史叫法,
  // 报表里出现运营改不到的名字会很困惑)。两处一起改,别只改一边。
  assert.equal(g({ ruleId: 'r1', campaignId: 'c1' }), '首充 100% 送');
});

test('只有活动归属时显示活动名(旧活动体系的存量行)', () => {
  assert.equal(g({ campaignId: 'c1' }), '旧版首充活动');
});

test('归属指向的行查不回来时,说清是哪一边没了', () => {
  assert.equal(g({ ruleId: 'gone' }), '(已删除规则)');
  assert.equal(g({ campaignId: 'gone' }), '(已删除活动)');
  // 活动还在、规则被删:显示活动名比显示「已删除规则」有用
  assert.equal(g({ ruleId: 'gone', campaignId: 'c1' }), '旧版首充活动');
});

test('两列归属都空时按 sourceType 说 —— 与玩家奖金页同一张表', () => {
  assert.equal(g({ sourceType: 'milestone' }), '推广奖励', '真正的推广里程碑');
  assert.equal(g({ sourceType: 'vip_birthday' }), '生日礼金', '生日礼金不是里程碑奖励');
  assert.equal(g({ sourceType: 'manual' }), '手动奖金');
});

test('`promo` 但两列归属都空 = 规则查不回来,与「非活动发放」分开(语义不同的钱不混桶)', () => {
  assert.equal(g({ sourceType: 'promo' }), ORPHAN_RULE_LABEL);
  assert.notEqual(ORPHAN_RULE_LABEL, NO_CAMPAIGN_LABEL);
  assert.equal(BONUS_SOURCE_LABEL.promo, undefined,
    '标签表里出现 promo 这一档 = 规则名会被一个笼统的词顶掉');
});

test('认不出来的 sourceType 回落到「非活动发放」,不冒充任何一种来源', () => {
  assert.equal(g({ sourceType: 'brand_new_thing' }), NO_CAMPAIGN_LABEL);
  assert.equal(g({}), NO_CAMPAIGN_LABEL);
});

test('没有任何一档会输出「里程碑奖励」四个字(那是被推翻的兜底)', () => {
  const inputs = [
    { ruleId: 'r1' }, { ruleId: 'gone' }, { campaignId: 'c1' }, { campaignId: 'gone' },
    { sourceType: 'promo' }, { sourceType: 'milestone' }, { sourceType: 'vip_birthday' }, {},
  ];
  for (const i of inputs) assert.notEqual(g(i), '里程碑奖励', `输入 ${JSON.stringify(i)} 又回到了旧兜底`);
});

// ── ② 接线:口径写对了,还得真的接在那一列上 ────────────────────────────────
test('后台路由:批量查规则名,并把两张表都喂给共享判定', () => {
  const src = read(ROUTE);
  assert.ok(src.length > 500, `前置断言:路由文件应有内容,实际 ${src.length} 字节`);
  // 只钉「引了这个模块、且 `bonusSourceName` 在里面」——导入清单会随功能增删,
  // 逐字钉整行的话,加一个符号就红在一处完全正确的代码上。
  const imp = src.match(/import \{([^}]+)\} from '@\/lib\/bonusGrantSource'/);
  assert.ok(imp, '没引共享判定模块');
  assert.ok(imp[1].includes('bonusSourceName'), '引了模块但没引来源名判定');
  assert.match(src, /prisma\.promoRule\.findMany\(\{[^)]*displayName: true/,
    '没批量查规则名 —— 来源列会退回只认 campaignId');
  assert.match(src, /const ruleIds = \[\.\.\.new Set\(grants\.map\(\(g\) => g\.ruleId\)/,
    '规则 id 不是从这批 grant 上批量收集的(在 map 里逐条查是 N+1)');
  assert.match(src, /sourceName: bonusSourceName\(g, ruleById, campById\)/,
    '判定没接到响应体上 —— 函数写对、接错地方,故障形态一模一样');
  assert.doesNotMatch(src, /'里程碑奖励'/, '路由里又现拼了一次来源名');
});

test('后台路由的规则名查询带租户作用域', () => {
  const src = read(ROUTE);
  assert.match(src, /prisma\.promoRule\.findMany\(\{ where: \{ \.\.\.tenantFilter/, '规则查询没带租户条件');
});

// ── ②′ 搜索面必须覆盖来源列 ────────────────────────────────────────────────
//
// 这条原来是一道**条件闸**(空转的):当时搜索还在前端,而另一条线(战役 T04)正在把它
// 搬到服务端,那一版按「用户名 / 活动名 / **里程碑奖励**」解析关键字。闸写的是
// 「路由一旦开始收 `q`,就必须同时按 `displayName` 解析规则名」。**T04 当天合进 master,
// 它就响了** —— 那正是它存在的理由,所以现在改成无条件断言:搜索已经在服务端,
// 来源列写的主要是规则名,少这一条的形态是**看得见的名字搜不出来**(筛选静默返回空)。
test('服务端搜索按规则名解析 —— 屏幕上写着的那个词必须搜得到', () => {
  const src = read(ROUTE);
  assert.match(src, /(?:searchParams|sp)\.get\('q'\)/, '前置断言:路由应当在服务端收关键字');
  assert.match(src, /promoRule\.findMany\(\{[\s\S]{0,200}?displayName: \{ contains: q/,
    '搜索没按规则名解析 —— 来源列写着规则名,而搜它返回空');
  assert.match(src, /or\.push\(\{ ruleId: \{ in: rules\.map\(\(r\) => r\.id\) \} \}\)/,
    '规则名查出来了却没进 where —— 查了不用与没查一模一样');
  // T04 那一版的写法必须消失:它把**所有**没活动的行都当成「里程碑奖励」
  assert.doesNotMatch(src, /MILESTONE_LABEL/, '还留着按「里程碑奖励」反推的旧解析');
});

test('客户端把关键字发给服务端,不再自己筛(自己筛 = 只筛当前这一页)', () => {
  const comp = read(COMP);
  assert.match(comp, /qs\.set\('q', q\)/, '关键字没发给接口');
  assert.doesNotMatch(comp, /rows\.filter\(/, '又在前端筛了一遍 —— 它筛的是当前这一页,而页脚写着共 N 条');
  assert.match(comp, /placeholder="搜索用户 \/ 来源…"/, '占位符还写着「活动名」,与来源列口径不符');
});

// ── ②″ 算出来的那三档来源名,搜索要能反推回去 ──────────────────────────────
test('兜底标签的关键字反推:命中哪一档就捞哪一档,且只在两列归属皆空时成立', () => {
  assert.deepEqual(matchedSourceBuckets('生日').sourceTypes, ['vip_birthday']);
  assert.deepEqual(matchedSourceBuckets('礼金').sourceTypes,
    ['vip_levelUp', 'vip_weekly', 'vip_monthly', 'vip_birthday'], '一个词命中多档时要全给');
  assert.equal(matchedSourceBuckets('推广奖励').sourceTypes.includes('milestone'), true);

  assert.equal(matchedSourceBuckets('规则发放').orphanRule, true);
  assert.equal(matchedSourceBuckets('非活动').noCampaign, true);
  assert.equal(matchedSourceBuckets('生日').noCampaign, false);

  // 空关键字不许命中任何一档 —— `''.includes` 恒真,不挡的话搜空串会把三档全捞出来
  assert.deepEqual(matchedSourceBuckets(''), { sourceTypes: [], orphanRule: false, noCampaign: false });
  assert.deepEqual(matchedSourceBuckets('   '), { sourceTypes: [], orphanRule: false, noCampaign: false });

  // 「非活动发放」那一档 = 认不出来的 sourceType,所以排除表要含**全部有标签的**再加 promo
  assert.deepEqual(UNLABELLED_SOURCE_TYPES, [...LABELLED_SOURCE_TYPES, 'promo']);
});

test('三档反推都带「两列归属皆空」—— 有归属的行显示名字,不该被标签搜到', () => {
  const src = read(ROUTE);
  const noOwner = /const noOwner = \{ campaignId: null, ruleId: null \}/;
  assert.match(src, noOwner, '兜底档没带 no-owner 条件');
  for (const [what, probe] of [
    ['sourceType 标签', /or\.push\(\{ \.\.\.noOwner, sourceType: \{ in: buckets\.sourceTypes \} \}\)/],
    ['规则发放(规则已不存在)', /buckets\.orphanRule\) or\.push\(\{ \.\.\.noOwner, sourceType: 'promo' \}\)/],
    ['非活动发放', /buckets\.noCampaign\) \{[\s\S]{0,200}?notIn: UNLABELLED_SOURCE_TYPES/],
  ] as [string, RegExp][]) {
    assert.match(src, probe, `搜索反推漏了「${what}」这一档`);
  }
});

test('客户端只渲染接口给的来源名,不许退回按 campaignName 读', () => {
  const comp = read(COMP);
  assert.match(comp, /id: string; username: string; sourceName: string;/, '行类型没跟着改');
  assert.match(comp, /\{ title: '来源', dataIndex: 'sourceName'/, '来源列读的不是 sourceName');
  assert.doesNotMatch(comp, /dataIndex: 'campaignName'/, '来源列又退回按 campaignName 读');
});

// ── ③ 标签表单一事实源 ─────────────────────────────────────────────────────
test('玩家奖金页与后台读同一张来源标签表(各写一遍必然漂)', () => {
  const player = read('src/app/api/account/bonus/route.ts');
  assert.match(player, /import \{ BONUS_SOURCE_LABEL as SOURCE_LABEL \} from '@\/lib\/bonusGrantSource'/,
    '玩家侧没引共享标签表');
  assert.doesNotMatch(player, /const SOURCE_LABEL: Record<string, string> = \{/,
    '玩家侧又抄了一份标签表 —— 同一笔生日礼金会在两处叫不同的名字');
  // 前置断言:这一页真的还在用它(引了不用等于没引)
  assert.match(player, /SOURCE_LABEL\[a\.sourceType\]/, '玩家侧引了标签表却没在用');
});
