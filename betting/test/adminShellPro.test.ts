import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

/**
 * 后台外壳换成 ProLayout(2026-09-06 用户拍板:只换外壳,多标签不做,列表页由用户逐页改)。
 *
 * 这份守卫钉的不是「用了 ProLayout」这个事实本身,而是换外壳时**最容易悄悄丢掉**的几样东西:
 * 顶栏待办条的每一项、待办条与侧栏角标同源、展开/选中仍走那两个纯函数。
 * 它们丢了都不报错 —— 运营只会发现「提现待审核的数字不见了」或「分组收不起来了」。
 */

const SHELL = 'src/app/admin/AdminShell.tsx';

test('① 外壳是 ProLayout,不再是 antd 裸 Layout 手搭', () => {
  const src = code(read(SHELL));
  assert.match(src, /import \{ ProLayout \} from '@ant-design\/pro-components'/, '外壳没在用 ProLayout');
  assert.match(src, /<ProLayout/, '外壳没渲染 ProLayout');
  assert.doesNotMatch(src, /const \{ Header, Sider, Content \} = Layout/, '旧的 antd Layout 手搭又回来了');
  // 深色骨架的配色只在 AdminProviders 定义,外壳里不许裸写(与主色同一条纪律)。
  assert.match(src, /ADMIN_SHELL\./, '外壳没从 AdminProviders 取配色');
  assert.doesNotMatch(src, /#1a2233/, '外壳里裸写了骨架底色 —— 换配色要改两处必漏一处');
});

test('② 顶栏待办条三项逐个钉住(合成一条的话删掉任一项照样绿)', () => {
  const src = code(read(SHELL));
  const todos = regionFrom(src, 'const TODOS:', '];', '待办条');
  // 每一项:key · 文案 · 读的是哪个 state · 跳到本侧哪一页 · 权限闸。
  const items: Array<[string, string, string, string, string]> = [
    ['withdrawals', '提现待审核', 'pendingWithdrawals', '/withdrawals', 'canViewWithdrawals'],
    ['approvals', '待我审批', 'pendingApprovals', '/approvals', 'canApprove'],
    ['settlement', '游戏方结算', 'settlementTodo', '/provider-settlement', 'canSettle'],
  ];
  for (const [key, label, state, path, gate] of items) {
    const line = todos.split('\n').find((l) => l.includes(`key: '${key}'`));
    assert.ok(line, `待办条少了「${label}」这一项`);
    assert.ok(line.includes(`label: '${label}'`), `「${key}」的文案变了`);
    assert.ok(line.includes(`count: ${state}`), `「${label}」读的不是 ${state} —— 与侧栏角标不同源`);
    assert.ok(line.includes(`\${prefix}${path}`), `「${label}」没按本侧前缀跳到 ${path}`);
    assert.ok(line.includes(`show: ${gate}`), `「${label}」没挂权限闸 ${gate} —— 没权限的人点进去会被弹回来`);
  }
  // 待办条与侧栏角标共用 state:BADGES 表里三个路径各读同一个 state。
  const badges = regionFrom(src, 'const BADGES:', '};', '角标表');
  for (const [, label, state, path] of items) {
    assert.match(badges, new RegExp(`'${path}': ${state}`), `侧栏角标「${label}」没读 ${state}`);
  }
  // 待办条真的渲染进了顶栏中段。
  assert.match(src, /headerContentRender=\{\(\) => \([\s\S]{0,400}TODOS\.filter\(\(t\) => t\.show\)/, '待办条没渲染进 headerContentRender');
});

test('③ 提现待审核有轻量读口,口径来自列表页那个读侧函数', () => {
  const route = code(read('src/app/api/admin/withdrawals/pending-count/route.ts'));
  assert.match(route, /adminScope\('withdrawals\.view', \{ tenantOnly: true \}\)/, '读口没挂权限 / 没收敛到租户侧');
  assert.match(route, /listAdminWithdrawals\(\{ tenantFilter, status: 'PENDING'/, '读口没调列表页的读侧函数 —— 角标与列表条数会对不上');
  assert.doesNotMatch(route, /prisma\./, '读口自己写了查询 —— 口径要与列表页同源');
  assert.match(code(read(SHELL)), /fetch\('\/api\/admin\/withdrawals\/pending-count'\)/, '外壳没取提现待审核的数');
});

// ── ③′ 风控待处理(2026-09-18 战役「风控与审计整改」T04)─────────────────────────
// 三处同批(admin-design「加一项 = 三处同批」),**逐条各一个 test**:合成一条的话,
// 删掉其中任一处仍会被别的断言「兜住」而全绿(纪律 ②⁷)。

test('③′a 风控待处理读口:口径 = countOpenRiskFlags(告警页角标那一份),不另写查询', () => {
  const route = code(read('src/app/api/admin/risk/open-count/route.ts'));
  assert.match(route, /adminScope\('risk\.view', \{ tenantOnly: true \}\)/,
    '风控待处理读口没挂 risk.view / 没收敛到租户侧(决定 8:风控告警收成租户专属)');
  assert.match(route, /countOpenRiskFlags\(tenantFilter\)/,
    '风控待处理读口没调 countOpenRiskFlags —— 顶栏的数与告警页角标会各算一份');
  assert.doesNotMatch(route, /prisma\./, '风控待处理读口自己写了查询 —— 口径要只有 countOpenRiskFlags 一份');
  assert.doesNotMatch(route, /status:\s*'OPEN'/, '风控待处理读口里另写了 OPEN 条件 —— 口径要只有 countOpenRiskFlags 一份');
});

test('③′b 风控待处理:外壳取数 → state → 顶栏一行(带权限闸)', () => {
  const src = code(read(SHELL));
  assert.match(src, /const \[openRiskFlags, setOpenRiskFlags\] = useState\(0\)/, '风控待处理的 state 没了');
  assert.match(src, /fetch\('\/api\/admin\/risk\/open-count'\)/, '外壳没取风控待处理的数');
  assert.match(src, /setOpenRiskFlags\(j\.data\.count \?\? 0\)/, '风控待处理没接读口的 count 字段');
  // 可见条件 = 风控告警那个菜单项的可见条件(菜单按 risk.view 过滤;平台侧菜单里没有 /admin/risk)。
  assert.match(src, /const canSeeRisk = canSeePage\('\/admin\/risk'\)/,
    '风控待处理的可见条件没问风控告警菜单 —— 没 risk.view 的人会看到一个点进去被弹回来的待办');
  const todos = regionFrom(src, 'const TODOS:', '];', '待办条(找 risk)');
  const line = todos.split('\n').find((l) => l.includes("key: 'risk'"));
  assert.ok(line, '待办条少了「风控待处理」这一项');
  assert.ok(line.includes("label: '风控待处理'"), '「风控待处理」的文案变了');
  assert.ok(line.includes('count: openRiskFlags'), '「风控待处理」读的不是 openRiskFlags —— 与侧栏角标不同源');
  assert.ok(line.includes('${prefix}/risk`'), '「风控待处理」没按本侧前缀落到风控告警页 /risk');
  assert.match(line, /show: canSeeRisk[,\s}]/, '「风控待处理」没挂权限闸 canSeeRisk');
  // 「没事不出现」是按宽度定的(1350 宽下常驻一个灰 0 会把右侧账号区更早挤出屏,实测见 T04 verify)。
  // 要改成常驻,先回去重量那一行的宽度。
  assert.ok(line.includes('openRiskFlags > 0'), '「风控待处理」改成了常驻 —— 1350 宽下顶栏会更早放不下,改之前先重量');
  // 取数本身也要挂同一道闸:没权限的人不该每 60 秒打一次读口。
  assert.match(src, /if \(!canSeeRisk\) return;/, '风控待处理的轮询没挂 canSeeRisk —— 没权限的人也在打读口');
});

test('③′c 风控告警的侧栏角标与顶栏读同一份 state', () => {
  const badges = regionFrom(code(read(SHELL)), 'const BADGES:', '};', '角标表(找 /risk)');
  assert.match(badges, /'\/risk': openRiskFlags,/, '侧栏「风控告警」角标没读 openRiskFlags —— 两处会不同数');
});

test('④ 展开与选中仍是受控的:走 selectMenuPath 与 nextOpenKeys 两个纯函数', () => {
  const src = code(read(SHELL));
  assert.match(src, /selectedKeys=\{selected \? \[selected\] : \[\]\}/, '选中态没受控 —— 路径互为前缀时会选错');
  assert.match(src, /const selected = selectMenuPath\(/, '选中判定没走 selectMenuPath');
  assert.match(src, /nextOpenKeys\(\{ openKeys: k, activeGroup, navChanged: true \}\)/, '默认展开没走 nextOpenKeys —— 用户收起分组会被下一帧覆盖');
  assert.match(src, /openKeys, onOpenChange:/, '展开态没受控');
  // 分组的 key 不能带进 path(path-to-regexp 会把冒号当参数段)。
  assert.match(src, /path: `\$\{prefix\}\/_group\/\$\{g\}`/, '分组的 path 又带上冒号 key 了 —— 选中态会乱');
});

test('⑤ 换外壳没有丢掉旧外壳承重的那几样', () => {
  const src = code(read(SHELL));
  assert.match(src, /siderWidth=\{224\}/, '侧栏宽度回退');
  assert.match(src, /scrollbar-gutter: stable/, '滚动条占位没了 —— 同屏各页宽度会差 15px');
  assert.match(src, /T\.tzLabel/, '时区说明没了');
  assert.match(src, /contentStyle=\{\{ padding: 16 \}\}/, '内容区边距不是外壳给的 16 —— 页面顶层容器不许自带内边距的前提没了');
  assert.match(src, /pageTitleRender=\{false\}/, 'ProLayout 接管了 document.title —— 各页自己的标题会被盖掉');
});
