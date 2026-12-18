import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

/**
 * 租户后台「用户列表」改版的守卫(PRD `2026-09-06-tenant-user-list`)。
 *
 * 这一批新增的三列 + 批量封禁/解封,失败形态全都是**静默**的:
 * 串租户会让运营看到别家玩家、少写审计会让封禁历史断掉、按钮不渲染会让能力对运营消失。
 * 逐个落点各钉一条 —— 合并成「至少有一处」的话,删掉其中一处照样绿(纪律 ②⁷)。
 */

const read = (f: string) => readFileSync(f, 'utf8');
/** 去掉注释 —— 否则「注释里解释了为什么这么做」会让扫描恒真(纪律 ②′ 第③条)。 */
const code = (f: string) =>
  read(f)
    .replace(/\{\s*\/\*(?:(?!\*\/)[\s\S])*?\*\/\s*\}/g, '')
    .replace(/\/\*(?:(?!\*\/)[\s\S])*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

// ── 读侧:三列的取数 ────────────────────────────────────────────────────────

test('读侧:上级与最后登录都带租户作用域,且是批量查(不是 N+1)', () => {
  const s = code('src/lib/adminUserList.ts');

  // 上级
  const ref = regionFrom(s, 'const referrers', 'const referrerName', '上级批量查');
  assert.match(ref, /\.\.\.tenantFilter/, '查上级没带租户作用域 —— 运营会看到别家租户的用户名');
  assert.match(ref, /id: \{ in: referrerIds \}/, '上级不是批量查 —— 逐个查是 N+1');

  // 最后登录:两步都要带作用域
  const grp = regionFrom(s, 'const latestAt', 'const latestPairs', '最近登录 groupBy');
  assert.match(grp, /\.\.\.tenantFilter/, 'groupBy 没带租户作用域');
  const rows = regionFrom(s, 'const loginRows', 'const lastLoginByUser', '最近登录取行');
  assert.match(rows, /\.\.\.tenantFilter/, '取登录行没带租户作用域');
});

test('读侧:最近登录**不许**用 Prisma 的 distinct —— 它是内存去重(2026-09-06 实测)', () => {
  // 探针实证:Prisma 5.18 的 `distinct: ['userId']` 生成的 SQL 里**没有 DISTINCT ON**,
  // 它把符合条件的行全部拉回来再在客户端去重 —— 这一屏 100 人 × 保留期内(默认 180 天)
  // 的全部登录行,每次打开列表都拉一遍。而结果完全正确、SQL 看起来也完全正常,
  // 所以除非有人再跑一次探针,否则**永远不会有人发现**。
  const s = code('src/lib/adminUserList.ts');
  assert.ok(!/distinct:/.test(s),
    '用户列表读侧出现了 distinct —— 那是内存去重,会把这一屏所有人的全部登录历史拉进内存;'
    + '正确写法是 groupBy 取每人最近时刻 + 按 (userId, createdAt) 精确取行');
  assert.match(s, /groupBy\(\{[\s\S]*?by: \['userId'\]/, '两步查询的第一步(groupBy)没了');
});

test('读侧:三个新字段真的进了响应体(不是只在文件里出现过这个名字)', () => {
  // **钉「进了响应体」,不钉「文件里出现过」** —— 后者在删掉返回那一行之后照样绿
  // (声明变量处还留着同名字符串)。
  const s = code('src/lib/adminUserList.ts');
  const body = regionFrom(s, 'return {', 'depositAddresses:', '响应体');
  assert.match(body, /referrerName:/, '上级没进响应体');
  assert.match(body, /lastLogin:/, '最后登录没进响应体');
});

test('读侧:IP 新行给完整值、存量行回落脱敏值 —— 两种形态都要透出', () => {
  const s = code('src/lib/adminUserList.ts');
  assert.match(s, /ip: r\.ip \?\? r\.ipMasked/,
    '没有回落到 ipMasked —— 存量登录记录的原始 IP 从没存过,不回落的话老行这一格永远是空的');
});

// ── 接口:批量封禁 / 解封 ───────────────────────────────────────────────────

test('批量封禁:租户作用域 + 已是目标状态的跳过 + 状态与审计同事务', () => {
  // 逻辑 2026-09-06 抽进 `adminUserBulk.ts`(路由里只剩解析)——
  // 理由是这三件事全是静默失败型,留在路由里就只能起实例打 HTTP 才验得了。
  const s = code('src/lib/adminUserBulk.ts');

  assert.match(s, /tenantId: args\.tenantId/,
    '批量封禁没按租户收敛 —— 构造他租的 userId 就能封别家的人');
  assert.match(s, /filter\(\(u\) => u\.status !== next\)/,
    '没有跳过"本来就是这个状态"的人 —— 会给他们各写一条什么也没发生的审计,而且不再幂等');
  // **同一个事务**:分开写会留下"人封了、审计没落"的窗口,而那正是最需要证据的一批。
  assert.match(s, /\$transaction\(\[[\s\S]*?updateMany\([\s\S]*?auditLog\.createMany\(/,
    '状态更新与审计不在同一个事务里 —— 中途失败会封了人却没有留痕');
  // 逐人一条,不是一批一条汇总:审计页是按 targetId 查"这个人被谁封过"的。
  assert.match(s, /targetId: id/, '审计没有逐人写 targetId —— 那个人的封禁历史里会缺这一段');
  assert.match(s, /action: args\.ban \? 'user\.ban' : 'user\.unban'/,
    '批量用了与单个封禁不同的 action 名 —— 按 targetId 查历史时那段会断');
  // 回执要能说清"跳过了几个"。只回 changed 的话,运营勾了 12 个看到"已封禁 9 人"会以为出错了。
  assert.match(s, /skipped/, '回执没有"跳过几个" —— 运营分不清是失败还是本来就封着');
  // **updateMany 也要带租户** —— 上面那条 findMany 已经收敛过,但这一条是独立的写语句:
  // 少了它,一旦有人改了上面的查询,写就会作用在没有收敛过的 id 上。
  const upd = regionFrom(s, 'prisma.user.updateMany', 'prisma.auditLog.createMany', '批量写状态');
  assert.match(upd, /tenantId: args\.tenantId/, '批量写状态的语句本身没带租户条件');
});

test('批量封禁**不走审批闸**(2026-09-06 PO 拍板),但单个调余额仍然走', () => {
  const svc = code('src/lib/adminUserBulk.ts');
  assert.ok(!/requireApproval/.test(svc),
    '批量封禁接进了审批闸 —— PO 已拍板不走(封禁可逆;而且只给批量挂、单个不挂,'
    + '等于装一道运营一个一个点就能绕过去的闸)');
  // **反方向**:别在"不走审批"的时候顺手把调余额那道闸也拆了。
  const route = code('src/app/api/admin/users/route.ts');
  assert.match(route, /requireApproval\(\{[\s\S]*?actionKey: 'user\.adjust'/,
    '调整余额的审批闸没了 —— 那是动钱的路径,它必须留着');
  // 路由确实把活交给了服务层(不是自己又写了一份)
  assert.match(route, /bulkSetUserStatus\(\{/, '路由没调服务层函数');
  assert.ok(!/auditLog\.createMany/.test(route), '路由里又写了一份批量审计 —— 实现只能有一份');
});

// ── 界面 ───────────────────────────────────────────────────────────────────

test('批量按钮:没勾人时是**置灰**而不是不渲染;没权限时才整条不渲染', () => {
  const s = code('src/app/admin/users/UsersManager.tsx');
  // ⚠️ 终点锚 2026-09-06 从 `<Table<AdminUser>` 改成 `<AdminTable<AdminUser>` —— master 那批
  // 「24 张列表表换 ProTable 底座」把它换了名字。合并时 `regionFrom` **当场炸**并说出
  // 是哪个锚点没了(而不是切出空串静默通过),这正是它存在的理由(纪律 ②ᵃ)。
  const bar = regionFrom(s, '{canManage && (', '<AdminTable<AdminUser>', '批量操作条');

  // ① 常驻:条件里只能有权限,不能再挂 selectedIds.length > 0
  assert.ok(!/canManage && selectedIds\.length > 0/.test(s),
    '批量条又变成"勾了才出现" —— 运营发现不了这个能力,而发现它的前提恰恰是先去勾人');
  // ② 三颗按钮**各钉一条**:合并成"至少有一颗 disabled"的话,删掉其中一颗照样绿(纪律 ②⁷)
  for (const label of ['批量封禁', '批量解封', '批量打标签']) {
    const i = bar.indexOf(label);
    assert.ok(i > 0, `批量条里没有「${label}」`);
    // 往前找这颗按钮自己的 <Button ...>,断言它带 disabled
    const btn = bar.slice(Math.max(0, bar.lastIndexOf('<Button', i)), i);
    assert.match(btn, /disabled=\{selectedIds\.length === 0\}/,
      `「${label}」没勾人时不是置灰 —— PO 第 7 条要求按钮常驻、只是灰着`);
  }
  // ③ 二次确认要**回显人数**:批量动作的爆炸半径全靠这句话让人看见
  assert.match(bar, /确认封禁选中的 \$\{selectedIds\.length\} 名用户/, '封禁确认框没回显人数');
  assert.match(bar, /确认解封选中的 \$\{selectedIds\.length\} 名用户/, '解封确认框没回显人数');
});

test('界面:表格横滚,所以操作列必须钉在右侧', () => {
  // **2026-09-06 实机验收当场抓到的缺陷**,而 typecheck / 3266 条单测 / E2E 全绿。
  // 改前 8 列(1434)在常见屏上不横滚,"操作列没固定"因此看不出来;
  // 加到 11 列(1838)之后必然横滚 —— 不固定的话运营每操作一个人都要先把表格往右拖。
  // 2026-10-04 起是 13 列(2,158,加了资金七列),仍然必然横滚。
  // 这条判据**跟着"会不会横滚"走**:哪天列撤回去不横滚了,固定与否都无所谓,但留着也无害。
  const s = code('src/app/admin/users/UsersManager.tsx');
  const cols = s.slice(s.indexOf('const columns'), s.indexOf('return ('));
  const ops = cols.slice(cols.indexOf("title: '操作'"));
  assert.match(ops, /fixed: 'right'/,
    '操作列没有 fixed:right —— 这张表 11 列必然横滚,不固定的话按钮会被滚出可视区');
});

test('界面:上级与最后登录看得见,且"没有登录记录"说得出是哪一种没有', () => {
  // 勘误(2026-10-04,PRD user-list-funds §3.3):原钉「列表上『上级』『最后登录 IP / 时间』『最后登录位置』三列都在」。
  // PO 当日定把这三列收进用户详情(列表只留资金相关),按守卫退休条款 ① 改钉它们现在的落点 —— 详情「概览」的
  // 「上级」「最后登录」两格(后者合并了 IP·时间 与位置)。两句措辞的口径原样搬过去,守的事不变。
  const d = code('src/app/admin/users/Profile360Drawer.tsx');
  assert.match(d, /key: 'referrer', label: '上级'/, '用户详情里没有「上级」—— 列表撤了这一列,信息就丢了');
  const cell = regionFrom(d, "key: 'lastLogin', label: '最后登录'", "key: 'bal'", '最后登录一格');
  assert.match(cell, /user\.lastLogin\.ip/, '「最后登录」没显示 IP');
  assert.match(cell, /T\.dateTime\(user\.lastLogin\.at\)/, '「最后登录」没显示时间');
  assert.match(cell, /countryName\(user\.lastLogin\.country\)/, '「最后登录」没显示国家');
  // **「无登录记录」不等于「从未登录」**:注册本身就落一条基线行,所以这一格为空
  // 几乎总是"记录已过保留期被清理"。说成"从未登录"会让运营去查一个不存在的问题。
  assert.match(cell, /无登录记录/, '登录为空时没有说明文案');
  assert.ok(!/从未登录|没有登录过/.test(cell),
    '写了"从未登录" —— 那不对:注册就会落一条基线行,空着的真实含义是记录已过保留期');
  // 位置解析不出时要说"未知",不许猜一个国家
  assert.match(cell, /未知/, '位置解析不出时没有兜底文案');
});

test('批量提交后必须清空勾选 —— 否则顶上人数与实际状态对不上', () => {
  const s = code('src/app/admin/users/UsersManager.tsx');
  const fn = regionFrom(s, 'async function submitBulkStatus', 'const openProfile', '批量提交');
  assert.match(fn, /setSelectedIds\(\[\]\)/,
    '批量封禁后没清勾选 —— 顶上仍显示"已选 12 人",而其中一部分状态已经变了');
  assert.match(fn, /await load\(/, '批量提交后没刷新列表 —— 表里还是旧状态');
});

// ── 隐私:完整 IP 只到后台,玩家侧一个字节都不给 ────────────────────────────

test('完整 IP:后台看得到,玩家侧两条路径都仍然看不到', () => {
  // 后台:登录记录接口给的字段叫 `ip`(装的是完整值),不叫 `ipMasked`
  const la = code('src/lib/loginAlert.ts');
  assert.match(la, /args\.withIp \? \{ ip: r\.ip \?\? r\.ipMasked \}/,
    '后台侧没给完整 IP,或字段名还叫 ipMasked(名字与内容相反,下一个人会照着名字透给玩家)');
  // 而且**只在 withIp 时给** —— 玩家侧那条调用连这个键都不该有
  assert.match(la, /\.\.\.\(args\.withIp \?/, 'IP 不再由 withIp 把关 —— 玩家侧会拿到它');

  // 玩家侧在线会话:仍然只给脱敏值。这条 2026-08 就有,本轮**不许**顺手拆掉。
  const sess = code('src/app/api/account/sessions/route.ts');
  assert.match(sess, /maskIp\(/, '在线会话开始返回未脱敏 IP —— 玩家侧口径本轮没有变更');
  assert.ok(!/\bip: s\.ip\b/.test(sess), '完整 IP 从在线会话接口透出去了');
});

test('完整 IP 不出租户服务器:LoginEvent 仍在捕获排除名单里', () => {
  // 这是「落完整 IP」这个决定成立的**前提之一**(PRD §6)。哪天有人把 LoginEvent
  // 挪进上报清单,完整 IP 会随之离开租户服务器,而不会有任何别的东西报错。
  const rep = read('src/lib/reporting.ts');
  // ⚠️ 锚点必须钉在 `export const` 上:光写常量名的话,终点锚会命中**注释里的引用**
  // (reporting.ts 第 41 行就有一句「见下方 CAPTURE_INCLUDED_TABLES」),
  // 切出来的范围只有名单开头几行、根本不含 LoginEvent —— 写这条守卫时当场撞到。
  const excluded = regionFrom(rep, 'export const CAPTURE_EXCLUDED_TABLES', 'export const CAPTURE_INCLUDED_TABLES', '捕获排除名单');
  assert.match(excluded, /'LoginEvent'/,
    'LoginEvent 从捕获排除名单里出去了 —— 它现在装着完整 IP,上报中心等于把玩家 IP 送出租户服务器');
});
