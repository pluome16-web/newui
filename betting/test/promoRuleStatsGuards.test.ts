import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 活动数据下钻的**接线守卫**(纪律 ②⁗:纯函数写对了、接错地方,故障形态一模一样)。
// 口径本身在 `test/promoStatsSpec.test.ts` 喂真值跑;这里只钉「有没有接上」。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// ── ① 现金口径的 primitive 是**跨模块契约**,不许两处各写一个字面量 ──────────
test('现金原语名单源自 rewards.ts 的常量(改名时读侧会跟着动,而不是静默变 0)', () => {
  const rewards = read('src/lib/rewards.ts');
  assert.match(rewards, /export const PRIMITIVE_CREDIT_CASH = 'creditCash\.grant'/, '常量不在了');
  // 发放点必须用常量,不能又写回字面量 —— 写回去的话改名只动一处,读侧照旧
  assert.match(rewards, /runGrant\(tx, a, PRIMITIVE_CREDIT_CASH,/, '发放点没用常量');

  const sql = read('src/lib/promoGrantSql.ts');
  assert.match(sql, /import \{ PRIMITIVE_CREDIT_CASH \} from '\.\/rewards'/, '读侧没引用常量');
  assert.match(sql, /export const CASH_PRIMITIVE = PRIMITIVE_CREDIT_CASH;/, '读侧又写了一遍字面量');
});

// ── ② 报表与下钻共用同一份聚合表达式 ────────────────────────────────────────
test('**两个消费方都用共享 SQL 片段**(各写一遍 = 同一活动两个页面两个数)', () => {
  const stats = read('src/lib/promoRuleStats.ts');
  assert.match(stats, /SELECT \$\{LOCKED_GRANT_AGG\}/, '下钻没用共享的锁定奖金聚合');
  assert.match(stats, /SELECT \$\{CASH_GRANT_AGG\}/, '下钻没用共享的现金聚合');

  const reports = read('src/lib/tenantReports.ts');
  assert.match(reports, /import \{ CASH_PRIMITIVE \} from '\.\/promoGrantSql'/, '报表没引用现金判定');
  assert.match(reports, /r\.primitive = \$\{CASH_PRIMITIVE\}/, '报表的现金查询没用共享判定');
  // 比率也必须共用,不许再内联算一遍
  assert.match(reports, /import \{ completionBps, costRateBps \} from '\.\/promoStatsSpec'/, '报表没引用共享比率');
  assert.match(reports, /costRateBps: costRateBps\(r\.granted, r\.converted\)/, '报表的成本率没走共享实现');
  assert.doesNotMatch(reports, /Number\(r\.converted\) \/ Number\(r\.granted\)/, '报表里还留着内联算的成本率');
});

test('**只发过现金的规则要补行** —— 少了这段它们在报表里一行都没有', () => {
  const reports = read('src/lib/tenantReports.ts');
  assert.match(reports, /const cashOnlyIds = cashRows\.map\(\(r\) => r\.rid\)\.filter\(\(id\) => !seenRuleIds\.has\(id\)\)/,
    '补行逻辑不在了 —— 纯现金活动会重新从报表消失');
  assert.match(reports, /cashCents: sum\('cashCents'\)/, '概览缺现金合计,总账对不上明细');
});

// ── ②′ 有数据 ≠ 看得见(本批合入清单第 3 条当场抓到的半交付)────────────────
//
// 只把 `cashCents` 算出来而不渲染,后果**比不做更糟**:纯现金活动的行现在会出现,
// 但每一列都是 0 —— 运营看到的是「这条活动发了 $0」,而它明明发了钱。
// 从「整行不存在」变成「一行明确的错数」,而后者更不会有人去核。
test('**现金列必须真的渲染出来**(算出来没显示 = 一行明确的错数)', () => {
  const view = read('src/app/admin/reports/FinanceReports.tsx');
  // 逐处各钉各的(纪律 ②⁷:一条断言盖多个落点,少一个照样绿)
  assert.match(view, /title: '现金发放', dataIndex: 'cashCents'[\s\S]{0,200}?Text strong/, '明细表没有现金列');
  assert.match(view, /\{ title: '现金发放', dataIndex: 'cashCents'[\s\S]{0,160}?\n    \{ title: '实际成本'/, '汇总表没有现金列');
  assert.match(view, /title="现金发放\(免打码,发出即真金[^"]*"[\s\S]{0,60}?value=\{usd\(s\.cashCents\)\}/, '概览没有现金合计格');
  // 口径必须写在页面上:两种钱不相加这件事,只有页面上说了运营才知道
  assert.match(view, /与名义发放是两种钱,不要相加/, '页面没有说清两种钱不相加');
  // 类型里也要有,否则 UI 拿到的是 undefined 而 TS 不报
  assert.match(view, /cashCents: string; cashGrants: number;/, 'RoiCampaign 类型缺现金字段');
});

// ── ③ 归日必须带租户时区偏移 ────────────────────────────────────────────────
test('趋势的两条查询**都**要带时区平移(只带一条 = 两条线错开一天)', () => {
  const stats = read('src/lib/promoRuleStats.ts');
  const shifted = stats.match(/to_char\([gr]\."createdAt" \+ make_interval\(mins => \$\{offsetMin\}::int\), 'YYYY-MM-DD'\)/g) ?? [];
  assert.equal(shifted.length, 2, `锁定奖金与现金两条趋势都要按租户时区归日(实际带平移的有 ${shifted.length} 条)`);
  // 裸 to_char(按 UTC 归日)一处都不许有
  assert.doesNotMatch(stats, /to_char\([gr]\."createdAt", 'YYYY-MM-DD'\)/, '有查询在按 UTC 归日');
});

// ── ④ 租户作用域 ────────────────────────────────────────────────────────────
test('规则查询带租户作用域,且接口不从传参取 tenantId', () => {
  const stats = read('src/lib/promoRuleStats.ts');
  assert.match(stats, /where: \{ id: ruleId, tenantId \}/, '规则查询没带租户 —— 别家的 ruleId 也能查出来');

  const route = read('src/app/api/admin/promo-rules/[id]/stats/route.ts');
  assert.match(route, /adminScope\('marketing\.manage', \{ tenantOnly: true \}\)/, '接口没走租户作用域');
  assert.match(route, /promoRuleStats\(operator\.tenantId!, params\.id/, '接口的租户来源不是会话');
});

test('发放记录按 ruleId **在服务端**过滤(前端筛会因 200 条上限漏掉发得少的活动)', () => {
  // ⚠️ 钉的是**落点**(ruleId 从查询串进到 where、组件把它发出去),不是取参数的写法 ——
  // 2026-09-09 接口改服务端分页时多收了 4 个参数、取法从 `new URL(...).searchParams.get`
  // 换成了 `sp.get`,而玩家/运营侧的事实一个字没变。守卫钉实现机制的话,
  // 这种时候它会红在一段完全正确的代码上(frontend-aurora 那条「守卫要钉落点」同源)。
  const route = read('src/app/api/admin/bonus-grants/route.ts');
  assert.match(route, /const ruleId = \w+\.get\('ruleId'\)/, '接口没从查询串收 ruleId');
  assert.match(route, /\.\.\.\(ruleId \? \{ ruleId \} : \{\}\)/, 'ruleId 没进 where');
  const comp = read('src/app/admin/promo-rules/BonusGrants.tsx');
  assert.match(comp, /\w+\.set\('ruleId', ruleId\)/, '组件没把 ruleId 传给接口');
});

// ── ④′ 下钻界面:入口 + 四块内容 + 不给「合计发放」──────────────────────────
//
// 数据算出来了没人点得到,与没做是一回事(合入清单第 3 条)。逐块各钉各的(②⁷):
// 合成一条「抽屉里有 Card 就算过」的话,少掉其中一块照样绿。
test('活动列表有「数据」入口,且抽屉真的挂上了', () => {
  const list = read('src/app/admin/promo-rules/PromoRulesClient.tsx');
  assert.match(list, /onClick=\{\(\) => setStatsFor\(r\)\}>数据<\/Button>/, '列表没有「数据」按钮');
  assert.match(list, /<RuleStatsDrawer ruleId=\{statsFor\?\.id \?\? null\}/, '抽屉没挂上 —— 按钮点了什么都不会发生');
});

test('下钻抽屉四块内容逐块都在(缺一块就少一个运营要看的维度)', () => {
  const d = read('src/app/admin/promo-rules/RuleStatsDrawer.tsx');
  for (const [what, probe] of [
    // 全角括号在正则里是普通字符,但**逐字抄一长串中文最容易抄错**(第一版就是这么红的,
    // 而它红在一段完全正确的界面代码上)。只钉标题的头几个字,足够定位到这一块。
    ['锁定奖金总览', /title="锁定奖金/],
    ['现金总览', /title="即时现金/],
    ['趋势', /近 \$\{data\.trendDays\} 天投放节奏/],
    ['预算', /title="预算消耗"/],
    ['逐笔记录', /<BonusGrants ruleId=\{data\.ruleId\} \/>/],
    ['窗口切换', /options=\{\[\{ label: '全期', value: null \}/],
  ] as [string, RegExp][]) {
    assert.match(d, probe, `下钻抽屉缺了「${what}」`);
  }
});

test('**下钻页不许出现「合计发放」** —— 两种钱相加得到的数对应不上账本任何一笔', () => {
  const d = read('src/app/admin/promo-rules/RuleStatsDrawer.tsx');
  // **只扫「标题/统计格」,不扫说明文字**(纪律 ②ʸ:扫描器分不出「主张」与「对主张的引用」)——
  // 页面上那句「所以这里不给『合计发放』」正是我们要保住的说明,第一版把它自己扫红了。
  const titles = [...d.matchAll(/title="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(titles.length >= 5, `前置断言:应扫到 ≥5 个标题,实际 ${titles.length}(扫法失效了)`);
  for (const t of titles) {
    assert.ok(!/合计|总发放/.test(t), `出现了把两种钱相加的统计格:「${t}」`);
  }
  assert.match(d, /是两种钱,不要相加/, '页面没有说清为什么不给合计 —— 不说的话下一个人会"顺手补上"');
});

test('发放记录**只搬不抄**:抽屉里用的是同一个组件,不是复制一份表格', () => {
  const d = read('src/app/admin/promo-rules/RuleStatsDrawer.tsx');
  assert.match(d, /import \{ BonusGrants \} from '\.\/BonusGrants'/, '没复用组件');
  assert.doesNotMatch(d, /dataIndex: 'username'/, '抽屉里又画了一遍发放记录表 —— 抄完两边就开始各自演化');
});

// ── ④″ 回读:模板认不出来时,详情页不能只剩裸 JSON ──────────────────────────
test('积木台常驻人话回读,且认不出来的配置整条挡下(不是画一半)', () => {
  // ⚠️ 2026-09-11 重写:旧版是「模板认不出来 → 回落成人话回读 / 再不行就一坨 JSON」。
  // 积木台没有「认不出来」这一档可回落 —— 反编译不出来意味着积木层漏了一个 DSL 构造,
  // 那时**整条标红并禁止保存**,而不是画一半让运营按下保存(画不出来的那一半会被悄悄改掉)。
  const rail = read('src/app/admin/promo-rules/BuilderRail.tsx');
  // ⚠️ **按标签 + 那个必需的 prop 匹配,不匹配整段 JSX 原文**(2026-09-12 修)。
  // 原来钉的是 `<SpecReadback spec={spec as ReadbackSpec} />` 一字不差,自闭合也算在内 ——
  // 于是**给它多传一个 prop 就会红**,而这条要验的「右栏渲染了人话回读」压根没变。
  // 当天加「点一行回到那块积木」时撞上了。会在正确改动上红的守卫,早晚被人改绿或关掉。
  assert.match(rail, /<SpecReadback\s+spec=\{spec as ReadbackSpec\}/, '右栏没有渲染人话回读');
  // 回读吃的必须是**画布当前编译出来的那一份**,否则运营改完一块,核对的还是改之前的内容。
  const builder = read('src/app/admin/promo-rules/PromoBuilder.tsx');
  assert.match(builder, /const spec = useMemo\(\(\) => compileGraph\(graph\), \[graph\]\)/, '回读没有跟着画布走');
  assert.match(builder, /<BuilderRail[\s\S]{0,300}?spec=\{spec\}/, '右栏拿到的不是画布当前那份配置');
  // 认不出来时:说清楚 + 不许保存。
  assert.match(builder, /decompileError/, '没有「认不出来」这一档');
  assert.match(builder, /这条活动的配置这边认不出来/, '认不出来时没有说人话');
});
test('回读渲染层的金额走共享 fmtUsd(纯层只给分,不许有第二套格式化)', () => {
  const c = read('src/app/admin/promo-rules/SpecReadback.tsx');
  // X21:同一行还引了 `useAdminTime`(回读卡按租户时区切日)。原守卫钉整行 `import { fmtUsd } from …`,改钉「从共享外壳引了 fmtUsd」。
  assert.match(c, /import \{[^}]*\bfmtUsd\b[^}]*\} from '@\/components\/admin'/, '没用共享金额外壳');
  // 渲染改成了「比较词 + 数值」两段(2026-08-08 白屏修复),断言跟着改成钉 fmtUsd 的调用本身
  assert.match(c, /l\.kind === 'money'[\s\S]{0,220}?fmtUsd\(l\.value\)/, '金额行没走 fmtUsd');
  // **比较词必须单独渲染**:拼进数值就是那次白屏的成因(fmtUsd 拿到中文 → BigInt 抛异常)
  assert.match(c, /const op = l\.op \?/, '比较词没有单独渲染 —— 拼回数值会让整页白屏');
  const lib = read('src/lib/specReadback.ts');
  assert.doesNotMatch(lib, /toFixed\(2\)\}?`?\s*\+?\s*'?\$/, '纯层自己拼了 $');
});

// ── ⑤ 状态键集**由 schema 推导**,不许手抄(2026-08-08 修掉的那个缺陷)─────────
//
// 原缺陷:发放记录页的筛选项写着 `CONVERTED`,而库里的枚举值是 `COMPLETED` ——
// 「已转入」这一档**永远筛不出任何东西**,而空态说的是「试试放宽条件」。
// 状态列反倒没露馅(回退键恰好命中共享注册表),于是列显示「已完成」、筛选是死的。
// 这条守卫把两边钉在 Prisma 枚举上,手抄一个不存在的值就会红。
test('**发放记录的状态键 = BonusGrantStatus 枚举值**(手抄一个不存在的值 = 筛选永远为空)', () => {
  const schema = read('prisma/schema.prisma');
  const block = schema.slice(schema.indexOf('enum BonusGrantStatus'));
  const body = block.slice(block.indexOf('{') + 1, block.indexOf('}'));
  const enumValues = body.split('\n').map((l) => l.trim().split(/\s|\/\//)[0]).filter(Boolean);
  assert.ok(enumValues.length >= 4, `前置断言:应解析出 ≥4 个枚举值,实际 ${enumValues.length}(解析写法失效了)`);
  assert.ok(enumValues.includes('COMPLETED'), '前置断言:枚举里应有 COMPLETED');

  const comp = read('src/app/admin/promo-rules/BonusGrants.tsx');
  const keyMap = comp.slice(comp.indexOf('const STATUS_KEY'), comp.indexOf('const STATUS_OPTIONS'));
  const opts = comp.slice(comp.indexOf('const STATUS_OPTIONS'), comp.indexOf('export function BonusGrants'));

  for (const v of enumValues) {
    assert.ok(keyMap.includes(`${v}:`), `状态映射漏了枚举值 ${v} —— 这一档会退回显示原始英文`);
    assert.ok(opts.includes(`'${v}'`), `筛选项漏了枚举值 ${v} —— 运营筛不到这一档`);
  }
  // 反向:不许出现枚举里没有的键(那正是原缺陷的形态)
  for (const m of keyMap.matchAll(/^\s*([A-Z_]+):/gm)) {
    assert.ok(enumValues.includes(m[1]), `状态映射里的 ${m[1]} 不是 BonusGrantStatus 的值 —— 它永远匹配不到任何一行`);
  }
  for (const m of opts.matchAll(/value: '([A-Z_]+)'/g)) {
    assert.ok(enumValues.includes(m[1]), `筛选项里的 ${m[1]} 不是 BonusGrantStatus 的值 —— 选它永远返回空`);
  }
});
