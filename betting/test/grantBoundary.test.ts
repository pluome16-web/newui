import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ALL_PERMISSION_KEYS, TENANT_SCOPE_PERMISSIONS,
  permissionCeiling, grantablePermissions, excessPermissions, roleEditableBy, permissionLabel, permissionSummary,
} from '../src/lib/permissions';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
/** 只看代码行 —— 注释里要留痕说明为什么这么改,不能因此判红(纪律 ②ʸ)。 */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// ── 口径:喂真实数据形状跑一遍,不 grep 源码(纪律 ②ˣ)────────────────────

test('上界仍按侧分:租户给不出 tenants.manage', () => {
  assert.ok(permissionCeiling(true).includes('tenants.manage'), '平台上界应含 tenants.manage');
  assert.ok(!permissionCeiling(false).includes('tenants.manage'), '租户上界不该含 tenants.manage');
  assert.deepEqual(permissionCeiling(false), TENANT_SCOPE_PERMISSIONS);
});

test('给得出的 = 自己持有的 ∩ 上界(三档)', () => {
  // ① 平台超管:持有全部 → 给得出全部
  assert.deepEqual(grantablePermissions(ALL_PERMISSION_KEYS, true), ALL_PERMISSION_KEYS);

  // ② 租户超管:持有全部租户权限,但**在租户侧**,所以给不出 tenants.manage
  const tenantSuper = grantablePermissions(TENANT_SCOPE_PERMISSIONS, false);
  assert.deepEqual(tenantSuper, TENANT_SCOPE_PERMISSIONS);
  assert.ok(!tenantSuper.includes('tenants.manage'));

  // ③ 只管账号的受限角色:只给得出他自己那一条
  assert.deepEqual(grantablePermissions(['operators.manage'], false), ['operators.manage']);
});

test('越权项能被指出来,而且是可读的名字', () => {
  const mine = ['operators.manage'];
  const excess = excessPermissions(['operators.manage', 'users.adjust', 'approvals.review'], mine, false);
  assert.deepEqual(excess.sort(), ['approvals.review', 'users.adjust']);
  // 报错要给运营看得懂的词,不是 key
  assert.equal(permissionLabel('users.adjust'), '调整用户余额');
  // 报错最多列 3 个,其余折成「等 N 项」—— 实机撞到过一条列了 26 个权限名的报错,那是一堵墙
  const many = ['users.adjust','users.view','users.manage','audit.view','risk.view'];
  assert.match(permissionSummary(many), /等 5 项$/);
  assert.equal(permissionSummary(['users.adjust']), '调整用户余额');
  assert.notEqual(permissionLabel('users.adjust'), 'users.adjust');
});

test('没越权时返回空数组(不能永远报错)', () => {
  assert.deepEqual(excessPermissions(['operators.manage'], ['operators.manage', 'users.view'], false), []);
  assert.deepEqual(excessPermissions([], ['operators.manage'], false), []);
});

test('本批要堵的那条提权路:operators.manage 造不出发钱角色', () => {
  const attacker = ['operators.manage'];
  const wanted = ['users.adjust', 'approvals.review']; // 提交 + 自批的那两条
  const excess = excessPermissions(wanted, attacker, false);
  assert.deepEqual(excess.sort(), ['approvals.review', 'users.adjust'],
    'operators.manage 仍然给得出发钱与审批权限 —— 提权路没堵住');
});

test('严格口径:比自己大的角色整个不给编辑,不大的可以', () => {
  const mine = ['operators.manage', 'users.view'];
  const big = roleEditableBy(['operators.manage', 'users.adjust'], mine, false);
  assert.equal(big.ok, false);
  assert.deepEqual(big.blocking, ['users.adjust']);

  const small = roleEditableBy(['users.view'], mine, false);
  assert.equal(small.ok, true);
  assert.deepEqual(small.blocking, []);

  // 空角色任何人都能编辑(别把"没权限的角色"也锁死)
  assert.equal(roleEditableBy([], mine, false).ok, true);
});

// ── 接线:四扇门各钉一条(纪律 ②⁷ —— 合并成一条的话,删掉其中一扇照样绿)────
//
// 授予边界有四个入口,少堵任何一个都是同一条提权路换扇门:
//   ① 建角色 ② 改角色 ③ 建操作员时指派角色 ④ 改操作员的角色
// ③④ 是 2026-09-01 实现时「数同类」查出来的 —— PRD 初稿只写了 ①②。
//
// 断言钉的是「判定直接构成 if 条件」+「命中后真的 403」,不是「函数名出现过」——
// `if (false && excessPermissions(...))` 照样能让后者全绿(纪律 ②′,项目在单笔上限上栽过)。

test('接线①:建角色走授予边界,且命中即 403', () => {
  const src = code(read('src/app/api/admin/roles/route.ts'));
  assert.match(src, /const excess = excessPermissions\([^)]*operatorPermissions\(operator\)/,
    '建角色没把"授予者自己的权限"喂进判定');
  assert.match(src, /if \(excess\.length\)[\s\S]{0,200}?jsonError\([\s\S]{0,220}?403\s*,?\s*\)/,
    '建角色:判定结果没有直接构成 if 条件,或命中后没返回 403');
});

test('接线②:改角色走授予边界(严格:大角色不给编辑),且命中即 403', () => {
  const src = code(read('src/app/api/admin/roles/[id]/route.ts'));
  assert.match(src, /roleEditableBy\(role\.permissions,\s*mine/, '改角色没判"这个角色我编不编得动"');
  assert.match(src, /if \(!editable\.ok\)[\s\S]{0,300}?jsonError\([\s\S]{0,220}?403\s*,?\s*\)/,
    '改角色:不可编辑时没返回 403');
  assert.match(src, /if \(excess\.length\)[\s\S]{0,200}?jsonError\([\s\S]{0,220}?403\s*,?\s*\)/,
    '改角色:新提交的权限没做越权校验');
});

test('接线③:建操作员指派角色走授予边界,且命中即 403', () => {
  const src = code(read('src/app/api/admin/operators/route.ts'));
  assert.match(src, /roleEditableBy\(role\.permissions,\s*operatorPermissions\(operator\)/,
    '建操作员时没校验"这个角色我给不给得出" —— 受限操作员可挂上已存在的全权角色');
  assert.match(src, /if \(!grant\.ok\)[\s\S]{0,300}?jsonError\([\s\S]{0,220}?403\s*,?\s*\)/,
    '建操作员:越权指派没返回 403');
});

test('接线④:改操作员角色走授予边界,且命中即 403', () => {
  const src = code(read('src/app/api/admin/operators/[id]/route.ts'));
  assert.match(src, /roleEditableBy\(role\.permissions,\s*operatorPermissions\(operator\)/,
    '改操作员角色时没校验授予边界 —— 与建操作员是同一条提权路');
  assert.match(src, /if \(!grant\.ok\)[\s\S]{0,300}?jsonError\([\s\S]{0,220}?403\s*,?\s*\)/,
    '改操作员:越权指派没返回 403');
});

test('不许再退回"静默过滤"(那是 C-03:提交成功但值被吃掉)', () => {
  for (const f of ['src/app/api/admin/roles/route.ts', 'src/app/api/admin/roles/[id]/route.ts']) {
    assert.doesNotMatch(code(read(f)), /permissions\.filter\(\(p\) => allowed\.includes\(p\)\)/,
      `${f} 又在静默过滤越权权限 —— 运营勾了会被无声吃掉,而防锁死闸读的正是过滤后的数组`);
  }
});

// ── 界面那一半(2026-09-01 盘点 #3 二审 S1)────────────────────────────────
//
// 服务端挡住了,但界面若照整个权限目录画勾选框,运营就会看到一个"点了才报错"的页 ——
// 那是「运营点得到吗」的反面:界面提供了服务端会拒绝的东西。
// **两侧共用同一个组件**(admin/roles 与 platform/roles 都渲染 OperatorsClient),所以只钉一处。

const UI = 'src/app/admin/operators/OperatorsClient.tsx';

test('界面①:权限勾选框按"给得出的集合"渲染,给不出的置灰(不是隐藏)', () => {
  const src = read(UI);
  assert.match(src, /function groupedPermissions\(grantable: string\[\]\)/,
    '分组函数没收 grantable —— 还在照整个权限目录画');
  assert.match(src, /disabled: !ok\.has\(p\.key\)/,
    '给不出的权限没置灰');
  // 隐藏 ≠ 置灰:隐藏会让运营以为这条权限不存在,而它只是"你给不出"
  assert.match(src, /置灰的权限你自己不具备/, '缺少那句说明 —— 置灰而不说原因等于让人猜');
});

test('界面②:模板下拉按同一集合过滤(给不全的模板不出现)', () => {
  const src = read(UI);
  assert.match(src, /DEFAULT_ROLE_TEMPLATES\.filter\(\(t\) => t\.permissions\.every\(\(k\) => grantableSet\.has\(k\)\)\)/,
    '模板没过滤 —— 一键套用「运营管理员」会填进给不出的权限,点了必然报错');
  assert.doesNotMatch(src, /options=\{DEFAULT_ROLE_TEMPLATES\.map/,
    '下拉还在渲染未过滤的模板全集');
});

test('界面③:比自己大的角色,编辑按钮置灰并说明原因', () => {
  const src = read(UI);
  assert.match(src, /const editable = roleEditableBy\(role\.permissions, grantable, isPlatform\)/,
    '列表没判"这个角色我编不编得动" —— 与服务端必须是同一个纯函数,不许在这里重算一套');
  assert.match(src, /disabled=\{!editable\.ok\}/, '编辑按钮没置灰');
  assert.match(src, /permissionSummary\(editable\.blocking\)/, '没说清是哪几条权限挡住了');
  // antd 的 disabled 按钮 pointer-events 被禁,不包一层的话那句原因永远显示不出来
  assert.match(src, /display: 'inline-block'[\s\S]{0,200}?disabled=\{!editable\.ok\}/,
    'disabled 按钮没包可接收事件的元素 —— Tooltip 收不到事件,运营看不到原因');
});

test('界面④:grantable 从接口来,初值是空数组(不是先画成全都能给)', () => {
  const src = read(UI);
  assert.match(src, /useState<string\[\]>\(\[\]\)/, 'grantable 初值不是空数组');
  assert.match(src, /setGrantable\(data\.grantable \?\? \[\]\)/, '没从 /api/admin/roles 取 grantable');
  assert.match(code(read('src/app/api/admin/roles/route.ts')), /grantable: grantablePermissions\(/,
    '接口没返回 grantable —— 界面拿不到就只能画全集');
});

test('接线⑤:删除角色走同一道闸(编辑与删除不许两套规矩)', () => {
  // 2026-09-01 **实机截图才发现**:编辑按钮按严格口径置灰了,而删除按钮还是亮的 ——
  // 原有的 `inUse > 0` 只挡住"有人在用"的角色,没人用的模板角色(风控/客服/营销)
  // 照样删得掉。同一个对象两套规矩,而删除比编辑更不可逆。
  // typecheck 绿、单测绿、服务端三扇门都验过 —— 只有把页面打开才看得见。
  const src = code(read('src/app/api/admin/roles/[id]/route.ts'));
  const del = src.slice(src.indexOf('export async function DELETE'));
  assert.match(del, /roleEditableBy\(role\.permissions/, '删除没走授予边界');
  assert.match(del, /if \(!del\.ok\)[\s\S]{0,300}?403\s*,?\s*\)/, '删除:不可删时没返回 403');
  // 界面同步 —— 只改服务端的话,运营点了才知道,那是「界面提供了服务端会拒绝的东西」
  assert.match(read(UI), /editable\.ok \?[\s\S]{0,900}?Popconfirm/,
    '界面的删除按钮没跟着置灰');
});
