import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

/**
 * 「一档」换表格(2026-09-06 用户拍板,由我逐页换):列表页的表格 = `<AdminTable>`(ProTable 底座)。
 * 守卫钉三件事:① 组件把全后台要统一的那几样定死;② 每一张换过的表**逐张**钉住(合成一条的话
 * 谁改回 `<Table` 都照样绿);③ 换过的表不许再自己传 size(那是组件定的)。
 */

test('① AdminTable 把统一项定死:不用查询表单、空值不换「-」、列经 adaptColumns、工具栏三件套', () => {
  const src = code(read('src/components/admin/AdminTable.tsx'));
  assert.match(src, /search=\{false\}/, '查询表单被打开了 —— 筛选仍是页面自己那一行(二档再说)');
  assert.match(src, /columnEmptyText=\{false\}/, '空值又会被换成「-」—— `render: (v) => v ? … : —` 会走错分支');
  assert.match(src, /adaptColumns\(/, '列定义没经 adaptColumns —— render 拿到的会是 ProTable 渲染过的 dom,不是原始值');
  // PO 2026-09-06 实机拍板:所有列表都不要密度与列设置 —— 列宽按档位逐列定死、
  // 密度全后台统一,再给两个按钮就是让每个运营各自调出一套不一样的表格。
  assert.match(src, /density: false, setting: false, fullScreen: false/, '密度 / 列设置又回来了');
  assert.doesNotMatch(src, /density: true|setting: true/, '密度 / 列设置又被打开了');
  // 没有 reload 的表整条工具栏不渲染,否则会空出一行。
  assert.match(src, /options=\{reload \?/, '没有 reload 时工具栏没关掉 —— 会空出一行');
  assert.match(src, /size="middle"/, '表格密度不再是 middle');
  assert.match(src, /pagination === undefined \? LIST_PAGINATION : pagination/, '分页默认值不是规范那份');
});

// 每张换过的表:文件 → 行类型(泛型)或紧随其后的 rowKey 片段。**逐张一条**。
// 审批 / 六合彩注单两条的片段 2026-09-18 T03 随服务端分页改过:刷新要带着屏幕上那一份页码
// (`reload={() => load(page)}`),原来的 `reload={load}` / `reload={query}` 是前端分页时代的写法。
// 2026-09-30 又改一轮:工具栏没有别的东西的表不再给 `reload`(刷新挪到上方那一行,见 ⑤),
// 以 `reload=` 当锚的几条换成紧随其后的 rowKey 片段。
// 片段只是用来认出「这是哪张表」的定位锚,守的仍是「这张表还是 AdminTable」。
const CONVERTED: Array<[string, string]> = [
  ['src/app/admin/users/UsersManager.tsx', '<AdminTable<AdminUser>'],
  ['src/app/admin/deposits/DepositsClient.tsx', '<AdminTable<Order>'],
  ['src/app/admin/transactions/TransactionsTable.tsx', '<AdminTable<Tx>'],
  ['src/app/admin/approvals/ApprovalsClient.tsx', '<AdminTable ghost rowKey="id" loading={rows === null}'],
  ['src/app/admin/rounds/RoundsTable.tsx', '<AdminTable<Round>'],
  ['src/app/admin/lottery-bets/LotteryBetsClient.tsx', '<AdminTable ghost rowKey="id" dataSource={rows}'],
  ['src/app/admin/audit/AuditTable.tsx', '<AdminTable<AuditLog>'],
  ['src/app/admin/operators/OperatorsClient.tsx', '<AdminTable<Operator>'],
  ['src/app/admin/operators/OperatorsClient.tsx', '<AdminTable<Role>'],
  ['src/app/admin/notifications/AdminNotificationsClient.tsx', '<AdminTable ghost\n'],
  ['src/app/admin/notifications/AdminNotificationsClient.tsx', '<AdminTable<Announcement>'],
  ['src/app/admin/banners/BannersClient.tsx', '<AdminTable<Banner>'],
  ['src/app/admin/promo-rules/PromoRulesClient.tsx', '<AdminTable ghost reload={load}'],
  ['src/app/admin/promo-rules/BonusGrants.tsx', '<AdminTable<Grant>'],
  ['src/app/admin/referrals/ReferralsClient.tsx', '<AdminTable<ReferralSummary>'],
  // 2026-09-17:按天明细与旧规则明细共用一个明细组件(泛型行类型 R),两张表都是这一处渲染。
  ['src/app/admin/referrals/ReferralsClient.tsx', '<AdminTable<R> ghost\n'],
  // 漏斗「推广人明细」(返佣盘点 #11 从裸 antd Table 换过来)。
  ['src/app/admin/referrals/ReferralFunnel.tsx', '<AdminTable<PerReferrer>'],
  ['src/app/admin/risk/RiskClient.tsx', '<AdminTable<Flag>'],
  // 对账批次表 T11a 随「流水文件核对」搬到法币渠道对账页(原在 ReconciliationClient.tsx)—— 表本身没换回 antd Table。
  ['src/app/admin/reconciliation/fiat/StatementFileTab.tsx', '<AdminTable<Batch>'],
  // 法币渠道对账三个只读页签(T11b):每张表都是 AdminTable(刷新钮接页面自己的取数)。
  ['src/app/admin/reconciliation/fiat/PerTxRecheckTab.tsx', '<AdminTable<RunRow> ghost rowKey="runId"'],
  ['src/app/admin/reconciliation/fiat/BalanceCoarseTab.tsx', '<AdminTable<RunRow> ghost rowKey="runId"'],
  ['src/app/admin/reconciliation/fiat/FeeReconTab.tsx', '<AdminTable<RunRow> ghost rowKey="runId"'],
  // 日汇总页签(T11c):同上。
  ['src/app/admin/reconciliation/fiat/DailySummaryTab.tsx', '<AdminTable<DailyRow> ghost rowKey="day"'],
  // 加密渠道对账四个页签共用的结论表(T9a)。
  ['src/app/admin/reconciliation/crypto/CryptoRunsTab.tsx', '<AdminTable<CryptoRunRow> ghost rowKey="runId"'],
  ['src/app/admin/sweep/SweepClient.tsx', '<AdminTable<BatchRow>'],
  ['src/app/admin/games/GamesClient.tsx', '<AdminTable<CatalogGame>'],
  ['src/app/admin/games/GamesClient.tsx', '<AdminTable<TenantGame>'],
  // 期次表随「期次管理」拆出去了(PO 2026-09-11 拆页,D-164)—— 表本身一个字没动。
  ['src/app/admin/lottery-draws/LotteryDrawsClient.tsx', '<AdminTable reload={reload} rowKey="id" dataSource={draws}'],
  // 开奖管理的待办表(T09 从裸 antd Table 换过来)。
  ['src/app/admin/lottery/LotteryClient.tsx', '<AdminTable reload={reload} rowKey="id" dataSource={pending}'],
  ['src/app/platform/tenants/TenantManager.tsx', '<AdminTable<Tenant>'],
  ['src/app/platform/tokens/TokenCatalogClient.tsx', '<AdminTable ghost rowKey="key"'],
  ['src/app/platform/provider-settlement/PendingRoundsPanel.tsx', '<AdminTable<PendingRow>'],
  ['src/app/platform/provider-settlement/PendingRoundsPanel.tsx', '<AdminTable<TouchedRow>'],
];

for (const [file, tag] of CONVERTED) {
  test(`② ${file.replace('src/app/', '')} 的 ${tag.trim().slice(0, 40)} 仍是 AdminTable`, () => {
    const src = code(read(file));
    assert.ok(src.includes(tag), `${file} 里找不到 ${tag.trim()} —— 这张表被换回 antd Table 了(工具栏与密度会和别页不一样)`);
    assert.match(src, /import \{[^}]*\bAdminTable\b[^}]*\} from '@\/components\/admin'/, `${file} 没从 @/components/admin 取 AdminTable`);
  });
}

// ── ⑤ 刷新钮不许单独占一行(2026-09-30 PO 实机:筛选区与列表之间空出 64px)─────────────
//
// 工具栏只剩一颗刷新时,ProTable 照样给它一整行。**机器判据在类型上**:`reload` 只能与非空的
// `headerTitle` 同给(`AdminTableProps` 的联合),漏了是 typecheck 红,不是这里红。这里钉的是
// 「那个联合还在」与「刷新的三个去处还接着」—— 联合被改回 `reload?:` 的话,typecheck 立刻不再管这件事,
// 而页面看起来只是多了一行空白,零报错。
test('⑤ AdminTable 的 reload 只能与 headerTitle 同给;刷新的三个去处都接着 RefreshButton', () => {
  const table = code(read('src/components/admin/AdminTable.tsx'));
  assert.match(table, /\| \{ reload\?: undefined \}/, 'AdminTableProps 的「不给 reload」那一支没了');
  assert.match(table, /\| \{ reload: \(\) => unknown; headerTitle: NonNullable<ReactNode> \}/,
    'reload 不再要求同给 headerTitle —— 工具栏只剩一颗刷新时它会单独占一行');
  const filter = code(read('src/components/admin/AdminQueryFilter.tsx'));
  assert.match(filter, /optionRender=\{onRefresh[\s\S]*?<RefreshButton key="refresh" onClick=\{onRefresh\}/, '查询表单的「查询」旁边不再放刷新');
  const base = code(read('src/components/admin/index.tsx'));
  assert.match(base, /export function FilterBar\(\{ children, onRefresh, refreshing \}[\s\S]*?<RefreshButton onClick=\{onRefresh\}/, '筛选条最右端不再放刷新');
  const range = code(read('src/app/admin/reconciliation/fiat/fiatRunsShared.tsx'));
  assert.match(range, /<FilterBar onRefresh=\{onRefresh\} refreshing=\{refreshing\}>/, '对账日期条不再把刷新交给筛选条');
});

test('②′ 试点页(直接用 ProTable)也不许有密度 / 列设置', () => {
  // 它不走 AdminTable,所以组件那条断言盖不到它 —— 逐处各钉一条(纪律 ②⁷)。
  const src = code(read('src/app/admin/withdrawals/WithdrawalsManager.tsx'));
  assert.match(src, /density: false, setting: false, fullScreen: false/, '提现审核页的密度 / 列设置又回来了');
});

test('③ 换过的表不许自己传 size —— 密度是组件定的', () => {
  const offenders: string[] = [];
  for (const [file] of new Map(CONVERTED)) {
    const src = code(read(file));
    for (const m of src.matchAll(/<AdminTable[\s\S]{0,600}?(?=\/>|>\n)/g)) {
      if (/\ssize="/.test(m[0])) offenders.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.deepEqual(offenders, [], `这些 AdminTable 自己传了 size:\n  ${offenders.join('\n  ')}`);
});

// ── ④ 分页:每页条数固定 20,不许留一个按了没反应的切换器 ─────────────────────
//
// 2026-09-08 用户实机报「右下角切每页展示数量没有生效」。根因不是某一页写错了,是
// antd 的 `usePagination` 把 `pagination` 这个 prop **盖在**它自己的内部状态上面
// (`extendsObject(innerPagination, paginationObj, …)`):只要传了 `pageSize` 又没接
// `onChange` 把新值存下来,运营选 50 之后内部状态确实变成 50、下一帧又被 prop 覆盖回 20。
// **点了没反应,零报错,typecheck 与单测都看不见** —— 只有真的去点那个下拉才知道。
//
// 用户拍板固定 20 条/页,所以判据是:**传了固定 `pageSize` 的表不许再显示切换器**。
// 服务端分页那几页(`serverPagination` / 自己接了 `onChange`)不在此列 —— 它们的切换器
// 是真能用的,把它们一起关掉是拿掉一个正在工作的能力。

test('④ 分页规范值:切换器关掉、每页 20(它在受控写法下不可能生效)', async () => {
  const { LIST_PAGINATION } = await import('../src/lib/adminTableSpec');
  assert.equal(LIST_PAGINATION.pageSize, 20);
  assert.equal(LIST_PAGINATION.showSizeChanger, false,
    '规范值又打开了切换器 —— 它被 pageSize 这个 prop 每帧覆盖回去,是个按了没反应的控件');
});

test('④′ 全后台扫一遍:显示切换器的分页必须自己接了 onChange(否则它是死的)', async () => {
  const { repoFiles } = await import('./scanFiles');
  const scanned = repoFiles(/^src\/app\/(admin|platform)\/.*\.tsx$/);
  // 前置断言钉在**这一份**集合上 —— 末尾那条原有的是另调一次、抄了一份正则,
  // 只改这一行的正则时它照样绿(T02 证伪实测)。两个已知实例各占正则的一侧(admin / platform)。
  assert.ok(scanned.length > 50, `前置断言:后台页面扫描面为空或塌了,只扫到 ${scanned.length} 个`);
  for (const known of ['src/app/admin/withdrawals/WithdrawalsManager.tsx', 'src/app/platform/tenants/TenantManager.tsx']) {
    assert.ok(scanned.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了一侧`);
  }
  const offenders: string[] = [];
  for (const f of scanned) {
    const src = code(read(f));
    for (const m of src.matchAll(/showSizeChanger:\s*true/g)) {
      // 同一个 pagination 对象里有没有 onChange —— 前后各看一段,别按行看
      // (这些对象常常跨三四行写)。
      const near = src.slice(Math.max(0, m.index - 400), m.index + 400);
      if (!/onChange:/.test(near)) offenders.push(`${f}:${src.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.deepEqual(offenders, [],
    `这些表显示了每页条数切换器,却没接 onChange —— 选了会被 pageSize 覆盖回去,点了没反应:\n  ${offenders.join('\n  ')}`);
  // 前置断言:扫描面得真的扫到东西(纪律 ②ᶻ″ —— 集合塌了会静默全绿)。
  assert.ok(repoFiles(/^src\/app\/(admin|platform)\/.*\.tsx$/).length > 50, '后台页面扫描面塌了');
});
