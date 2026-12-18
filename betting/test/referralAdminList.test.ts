import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listAdminReferrals, AdminReferralListError } from '../src/lib/adminReferralList';

// 后台「推广返佣」明细 + 用户列表按上级筛(2026-09-11,返佣盘点 #6 / #8)。
//
// 缺陷原形:后台返佣明细 `take: 200` 硬截断、没有任何筛选、没有层级与局号 ——
// 推广人来问「上个月某个下线给我产生了多少、是哪几局」,运营答不出;用户列表只展示上级、
// 不能按上级筛,代理问「我名下有哪些人」也列不出来。汇总表的名字取自那 200 条明细,
// 老推广人显示成一串内部 id。
// 每个落点**各钉一条**(纪律 ②⁷)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

test('**后台返佣明细:服务端分页 + 真总数**(此前只取最近 200 条,之后的计提任何界面都查不到)', () => {
  const lib = code(read('src/lib/adminReferralList.ts'));
  assert.match(lib, /parseFundsPage\(args\.page, args\.pageSize\)/, '读侧没走统一的分页口径');
  // 2026-09-17 明细分两张:新按天(默认)与旧规则(只读),各自给真总数。
  assert.match(lib, /prisma\.referralDailyEarning\.count\(\{ where: dailyWhere \}\)/, '按天明细没给真总数 —— 页脚会写成「这一页有几条」');
  assert.match(lib, /prisma\.referralEarning\.count\(\{ where \}\)/, '旧规则明细没给真总数');
  assert.match(lib, /skip, take,/, '明细查询没接 skip/take');
  assert.doesNotMatch(lib, /LIST_LIMIT/, '又回到硬截断');
  const route = code(read('src/app/api/admin/referrals/route.ts'));
  assert.match(route, /page: sp\.get\('page'\)/, '接口没把页码透传给读侧 —— 翻页永远拿第一页');
  assert.match(route, /pageSize: sp\.get\('pageSize'\)/);
  const ui = code(read('src/app/admin/referrals/ReferralsClient.tsx'));
  assert.match(ui, /pagination=\{serverPagination\(page,/, '明细表没接受控翻页器');
  assert.match(ui, /useServerPage\(\{ total: initial\?\.total \?\? 0 \}\)/, '首屏没把总数带下去 —— 第一屏会显示「共 0 条」');
  assert.match(ui, /<ReferralDetail<DailyRecord> kind="daily" columns=\{dailyColumns\} initial=\{initialData\}/, '按天明细没接服务端直出的首屏');
});

test('**按推广人筛,在服务端**', () => {
  const lib = code(read('src/lib/adminReferralList.ts'));
  assert.match(lib, /referrer: \{ is: whoMatches\(referrerQ\) \}/, '推广人筛选不在服务端');
  assert.match(code(read('src/app/api/admin/referrals/route.ts')), /referrer: sp\.get\('referrer'\)/, '接口没收推广人筛选');
  assert.match(code(read('src/app/admin/referrals/ReferralsClient.tsx')), /qs\.set\('referrer', referrer\)/, '页面没把推广人筛选发出去');
});

test('**按被推荐人(下线)筛,在服务端**', () => {
  const lib = code(read('src/lib/adminReferralList.ts'));
  assert.match(lib, /referee: \{ is: whoMatches\(refereeQ\) \}/, '被推荐人筛选不在服务端');
  assert.match(code(read('src/app/api/admin/referrals/route.ts')), /referee: sp\.get\('referee'\)/, '接口没收被推荐人筛选');
  assert.match(code(read('src/app/admin/referrals/ReferralsClient.tsx')), /qs\.set\('referee', referee\)/, '页面没把被推荐人筛选发出去');
});

test('**明细追得到来源**:层级与局号两列,读侧给、页面画', () => {
  const lib = code(read('src/lib/adminReferralList.ts'));
  assert.match(lib, /level: e\.level,/, '读侧没给层级');
  assert.match(lib, /roundId: e\.roundId,/, '读侧没给局号');
  const ui = code(read('src/app/admin/referrals/ReferralsClient.tsx'));
  assert.match(ui, /title: '层级'/, '明细没有层级列');
  assert.match(ui, /title: '局号'/, '明细没有局号列');
});

test('**汇总的名字按汇总里的每一个推广人去查**(盘点 #8:此前取自最近 200 条明细,老推广人显示成内部 id)', () => {
  const lib = code(read('src/lib/adminReferralList.ts'));
  assert.match(lib, /id: \{ in: summaryIds \}/, '汇总的名字不是按汇总里的推广人去查的');
  assert.doesNotMatch(lib, /earnings\.map\(\(e\) => \[e\.referrerId/, '汇总的名字又取自这一页明细');
  assert.doesNotMatch(lib, /\?\? referrerId/, '取不到名字时回落成内部 id');
});

test('**用户列表能按上级筛**(代理问「我名下有哪些人」运营列得出来):读侧 · 接口 · 表单各一条', () => {
  assert.match(code(read('src/lib/adminUserList.ts')), /referredBy: \{\s*is:/, '用户列表读侧没按上级过滤');
  assert.match(code(read('src/app/api/admin/users/route.ts')), /referrer: params\.get\('referrer'\)/, '用户接口没收上级筛选');
  const mgr = code(read('src/app/admin/users/UsersManager.tsx'));
  assert.match(mgr, /name="referrer"/, '用户列表表单没有「上级」筛选');
  assert.match(mgr, /if \(referrerRef\.current\) params\.set\('referrer', referrerRef\.current\)/,
    '取数时没带上级条件 —— 封禁 / 调额之后重取,列表会悄悄变回全部人');
});

// ── 返佣盘点 #19 / #11 跟进(2026-09-14)─────────────────────────────────────

test('#19 **取不到租户就拒**,不再回落成空串给一张「看起来正常的空表」', async () => {
  // 在碰数据库之前就拒 —— 不连库也能跑
  await assert.rejects(
    () => listAdminReferrals({ tenantFilter: {} }),
    (e: unknown) => e instanceof AdminReferralListError && /租户后台/.test((e as Error).message),
    '没带租户时读侧没有拒绝(或抛的不是带原因的业务错误)',
  );
  const lib = code(read('src/lib/adminReferralList.ts'));
  assert.doesNotMatch(lib, /tenantId \?\? ''/, '又回落成空串了');
});

test('#11 **后台返佣汇总表**:金额走统一单元格(按分),宽度是列宽之和', () => {
  const ui = code(read('src/app/admin/referrals/ReferralsClient.tsx'));
  assert.match(ui, /usdCell\(r\.totalCents\)/, '汇总表「累计返佣」没走统一金额单元格');
  assert.match(ui, /scroll=\{\{ x: COL_NAME \+ COL\.num \+ COL\.money \}\}/, '汇总表宽度不是三列宽度之和');
});

test('#11 **后台返佣明细表**:金额走统一单元格(按分),宽度是列宽之和', () => {
  const ui = code(read('src/app/admin/referrals/ReferralsClient.tsx'));
  assert.match(ui, /usdCell\(r\.amountCents\)/, '明细表「金额」没走统一金额单元格');
  // 2026-09-17 明细表共用一个组件。宽度原由两个调用方各手抄一串加法传入(`scrollX={COL.tag + …}`),
  // 这里曾把那两串**原文**钉死 —— 而按天明细那串少算了 30(加列时没改),守卫钉着的正是错值。
  // 2026-09-24 起组件自己按传进来的列求和;「等不等于列宽之和」由全后台守卫 `adminTableScrollX`
  // 在每个调用点上逐个算(退休条款 ②:同一形态已有更上游的机器判据),这里只钉接法。
  assert.match(ui, /scroll=\{\{ x: sumColumnWidths\(columns\) \}\}/, '明细组件没按传进来的列求 scroll.x');
  assert.doesNotMatch(ui, /scrollX=\{/, '调用方又在手抄 scrollX —— 加列时漏改就是少算 30 那次的形态');
  assert.match(ui, /usdCell\(v\)/, '按天明细的金额没走统一金额单元格');
  assert.doesNotMatch(ui, /max-content/, '返佣页又出现 max-content —— 表格宽度不跟容器走,同屏宽度不齐');
  const lib = code(read('src/lib/adminReferralList.ts'));
  assert.match(lib, /totalCents: sum\.toString\(\)/, '读侧没给汇总的「分」');
  assert.match(lib, /amountCents: e\.amount\.toString\(\)/, '读侧没给明细的「分」');
});

test('#11 **转化漏斗表**:标准表格 + 统一金额单元格 + 列宽之和', () => {
  const ui = code(read('src/app/admin/referrals/ReferralFunnel.tsx'));
  assert.match(ui, /usdCell\(r\.totalCommissionCents\)/, '漏斗「累计返佣」没走统一金额单元格');
  assert.match(ui, /usdCell\(r\.pendingCents\)/, '漏斗「待结算」没走统一金额单元格');
  assert.match(ui, /scroll=\{\{ x: COL_NAME \+ COL\.num \* 3 \+ COL\.money \* 2 \}\}/, '漏斗表宽度不是六列宽度之和');
  assert.doesNotMatch(ui, /max-content/, '漏斗表又出现 max-content');
  assert.doesNotMatch(ui, /<Table\b/, '漏斗表又回到裸 antd Table');
});
