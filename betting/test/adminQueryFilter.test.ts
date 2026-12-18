import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('{/*')).join('\n');

/**
 * 「二档」换筛选(2026-09-06 用户拍板,由我逐页换):条件多的列表页把平铺控件收进
 * `AdminQueryFilter`(ProComponents 的 QueryFilter),填完点「查询」发**一次**请求。
 *
 * 守卫钉三件事:① 组件把统一项定死;② 每一页**逐页**钉(合成一条的话谁改回去都照样绿);
 * ③ 主筛选(状态/类型档)必须**留在表单外**——折进去会把最常做的那件事从一次点击变成两次。
 */

test('① AdminQueryFilter 把统一项定死:不折叠 / 中文按钮 / 挂载时不提交', () => {
  const src = code(read('src/components/admin/AdminQueryFilter.tsx'));
  assert.match(src, /defaultCollapsed=\{false\}/,
    '筛选条件又会被折叠收起 —— 「收起来的条件仍然生效」是运营看不见自己在筛什么的形态');
  assert.match(src, /searchText="查询"/, '按钮文案没写死 —— ProComponents 有自己的 intl,漏了会静默渲染成英文');
  assert.match(src, /resetText="重置"/, '重置按钮文案没写死');
  assert.match(src, /padding: 0/, '内边距没归零 —— 页面已经套了 Card,会是双层留白');
  // **不许在挂载时提交**:首屏由页面自己的服务端直出/effect 负责,
  // 表单自动提交一次 = 同一份数据取两遍,而且会盖掉服务端直出的首屏。
  assert.doesNotMatch(src, /useEffect|submitOnMount|autoFocusFirstInput=\{true\}/,
    '组件在挂载阶段做了事 —— 「进页即加载第一页」应当由页面负责,表单不许自己发一次');
});

// 每页:文件 → 这一页的筛选字段名。**逐页一条**(纪律 ②⁷)。
const CONVERTED: Array<[string, string[]]> = [
  // 'referrer'(上级)2026-09-11 返佣盘点 #6 加
  ['src/app/admin/users/UsersManager.tsx', ['q', 'referrer', 'valueBand', 'status', 'lifecycle', 'sort']],
  ['src/app/admin/deposits/DepositsClient.tsx', ['method', 'status', 'recon', 'range', 'user', 'q']],
  ['src/app/admin/transactions/TransactionsTable.tsx', ['range', 'user', 'q']],
  ['src/app/admin/withdrawals/WithdrawalsManager.tsx', ['range', 'user', 'q']],
  // 2026-09-07 整套重定(PRD `2026-09-07-rounds-columns-drawer`):删「来源 / 游戏下拉 /
  // 游戏代码」三个(前两个只服务自研 4 款),加「日期区间 / 一级分类 / 二级分类 / 局号 / 状态」。
  ['src/app/admin/rounds/RoundsTable.tsx', ['range', 'category', 'vendorAxis', 'game', 'user', 'roundId', 'status']],
  ['src/app/admin/audit/AuditTable.tsx', ['range', 'action', 'actor']],
];

for (const [file, fields] of CONVERTED) {
  test(`② ${file.replace('src/app/', '')} 的筛选仍是查询表单,字段一个不少`, () => {
    const src = code(read(file));
    assert.match(src, /<AdminQueryFilter/, `${file} 的筛选不再是查询表单 —— 改回平铺即时筛的话,设三个条件就是三次往返`);
    for (const f of fields) {
      assert.ok(new RegExp(`name="${f}"`).test(src), `${file} 的筛选少了「${f}」这一项`);
    }
    // 取值不许页面自己解:形状由控件决定,各页各解一遍的形态是「这一页筛得对、那一页差一天」。
    assert.match(src, /from '@\/lib\/adminQuerySpec'/, `${file} 没走 adminQuerySpec 的取值口径`);
  });
}

test('③ 主筛选(状态 / 类型档)留在查询表单**外面** —— 折进去会从一次点击变成两次', () => {
  // 提现审核看「待审核的」、交易记录看「只看提现」是这两页最常做的事。
  for (const [file, marker] of [
    ['src/app/admin/withdrawals/WithdrawalsManager.tsx', 'STATUS_OPTIONS'],
    ['src/app/admin/transactions/TransactionsTable.tsx', 'TYPE_OPTIONS'],
  ] as const) {
    const src = code(read(file));
    const seg = src.indexOf('<Segmented');
    assert.ok(seg > 0, `${file} 的主筛选 Segmented 没了`);
    assert.ok(src.slice(seg, seg + 300).includes(marker), `${file} 的 Segmented 档位变了`);
    // Segmented 不许长在查询表单里面。
    const qf = src.indexOf('<AdminQueryFilter');
    const qfEnd = src.indexOf('</AdminQueryFilter>');
    assert.ok(qf > 0 && qfEnd > qf, `${file} 找不到查询表单`);
    assert.ok(!(seg > qf && seg < qfEnd),
      `${file} 把主筛选折进了查询表单 —— 「看待审的」会从一次点击变成两次`);
  }
});

test('④ 三个资金页的日期口径统一走 queryDateRange —— 不许页面自己 format', () => {
  // 后端按**租户时区**把 `YYYY-MM-DD` 换成绝对时刻(ADR-42)。页面自己 format 的形态是
  // 某一页按浏览器时区算,运营换个时区打开就看到偏移的数据,而两处代码单看都对。
  for (const f of [
    'src/app/admin/deposits/DepositsClient.tsx',
    'src/app/admin/withdrawals/WithdrawalsManager.tsx',
    'src/app/admin/transactions/TransactionsTable.tsx',
  ]) {
    const src = code(read(f));
    assert.match(src, /queryDateRange\(v\.range\)/, `${f} 没用统一的日期取值口径`);
    assert.doesNotMatch(src, /\.format\('YYYY-MM-DD'\)/, `${f} 自己 format 了日期 —— 口径要留在 adminQuerySpec 一处`);
  }
});

// ⑤「`DateRangeFilter` 这个名字不许回来(它已随二档删除)」已并进退役登记表 `src/lib/retiredMechanisms.ts`
// (2026-09-11 T09)。登记表按**行**豁免、扫全部被跟踪文件,比原来按文件豁免、只扫 ts/tsx 更严;
// 原来的前置断言(两个已知实例)移进了 `test/retiredMechanisms.test.ts`。
