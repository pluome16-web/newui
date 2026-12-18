import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALL_PERMISSION_KEYS, MENU_GROUPS, PERMISSIONS, PLATFORM_MENUS, TENANT_MENUS, nextOpenKeys, selectMenuPath } from '../src/lib/permissions';

// 后台侧栏菜单的结构约束(2026-07-25 改二级目录时补)。
//
// 菜单这类东西的失效方式都是**静默**的:少一项 = 那个页面运营再也点不到(#200/#229 的形态),
// 分组切错 = 菜单里出现两个同名目录。都不会报错,只会看起来"有点怪"。

test('菜单路径唯一(重复 = antd 同 key,后一项静默吃掉前一项)', () => {
  for (const [name, menus] of [['TENANT', TENANT_MENUS], ['PLATFORM', PLATFORM_MENUS]] as const) {
    const seen = new Set<string>();
    for (const m of menus) {
      assert.ok(!seen.has(m.path), `${name} 菜单里 ${m.path} 出现了两次`);
      seen.add(m.path);
    }
  }
});

test('菜单的 perm 必须是真实权限(拼错 = 该项对所有人永久隐藏)', () => {
  // 这一条是最静默的:权限名打错一个字母,菜单项就再也不显示,而且没有任何报错 ——
  // 表现为"这个功能我们做过吧?怎么找不到了"。
  for (const [name, menus] of [['TENANT', TENANT_MENUS], ['PLATFORM', PLATFORM_MENUS]] as const) {
    for (const m of menus) {
      assert.ok(ALL_PERMISSION_KEYS.includes(m.perm), `${name} 菜单 ${m.path} 的 perm "${m.perm}" 不在权限表里`);
      // 「任一权限」字段(2026-09-11 T14 · D-165)同样逐键核:拼错一个,那种角色的运营就永远看不到这一项。
      for (const k of m.anyPerms ?? []) {
        assert.ok(ALL_PERMISSION_KEYS.includes(k), `${name} 菜单 ${m.path} 的 anyPerms 里 "${k}" 不在权限表里`);
      }
    }
  }
});

test('同一分组的条目必须连续(渲染按数组顺序切分组)', () => {
  // AdminShell 按数组顺序切分组:遇到 group 与上一项相同就并入,否则新起一个。
  // 好处是"数组顺序 = 菜单顺序"单一事实源;代价就是这条约束 —— 不连续会被切成
  // 两个同名子菜单,UI 上看是"菜单里有两个交易管理"。
  const seenClosed = new Set<string>();
  let prev: string | undefined;
  for (const m of TENANT_MENUS) {
    if (m.group !== prev && prev) seenClosed.add(prev);
    assert.ok(!(m.group && seenClosed.has(m.group)), `分组 ${m.group} 在数组里被切断了:${m.path} 之前已经出现过同组条目`);
    prev = m.group;
  }
});

test('分组 key 都在 MENU_GROUPS 里,且没有空分组', () => {
  const defined = new Set(MENU_GROUPS.map((g) => g.key));
  const used = new Set(TENANT_MENUS.map((m) => m.group).filter(Boolean));
  for (const k of used) assert.ok(defined.has(k as never), `菜单用了未定义的分组 ${k}`);
  // 空分组 = 侧栏里一个点开什么都没有的目录。
  for (const g of MENU_GROUPS) assert.ok(used.has(g.key), `分组「${g.label}」没有任何菜单项`);
});

test('用户要求的分组归属逐条对上', () => {
  // 分组归属是**产品决定**,不是实现细节 —— 写成断言,改归属就得改这里,
  // 而不是某天有人"顺手调整了一下菜单"而没人发现。
  const by = (path: string) => TENANT_MENUS.find((m) => m.path === path);
  assert.equal(by('/admin')?.group, undefined, '概览是一级');
  // 2026-07-29 用户拍板:用户管理收成组(列表运维在前、画像维度配置在后,复刻风控组模式)。
  assert.equal(by('/admin/users')?.group, 'user', '用户管理在用户组');
  assert.equal(by('/admin/user-profile')?.group, 'user', '画像维度配置在用户组');
  assert.equal(by('/admin/user-profile')?.label, '画像维度配置', '页面名 2026-07-29 拍板改定,不叫「用户画像」');
  // 2026-09-06 PO 定:VIP 会员从营销管理搬进用户管理(它配的是玩家等级与权益,对象是人)。
  assert.equal(by('/admin/vip')?.group, 'user', 'VIP 会员应在用户管理下');
  // 2026-09-06 PO 定:游戏记录(原交易管理)与游戏返水规则(原营销管理)都跟着游戏走。
  for (const p of ['/admin/games', '/admin/game-categories', '/admin/rounds', '/admin/game-plane']) {
    assert.equal(by(p)?.group, 'game', `${p} 应在游戏管理下`);
  }
  // 2026-09-06 PO 定:「交易管理」改名**资金管理**(key 仍是 txn),提现规则与资金托管
  // 从基础配置并进来 —— 它们配的都是「钱怎么进出」。
  assert.equal(MENU_GROUPS.find((g) => g.key === 'txn')?.label, '资金管理', '分组名 2026-09-06 拍板改定');
  // ⚠️ `/admin/withdrawals`(提现审核)2026-09-22 PO 拍板搬去了「审批管理」分组,不在这里——
  // 断言见下方 `approval` 分组那一段,别把它加回这张列表。
  // ⚠️ `/admin/reconciliation`(对账管理)2026-09-24(T4)搬去了「对账」分组,不在这里——
  // 断言见下方 `recon` 分组那一段,别把它加回这张列表。
  for (const p of ['/admin/transactions', '/admin/deposits',
    '/admin/sweep', '/admin/withdrawal-rules', '/admin/custody']) {
    assert.equal(by(p)?.group, 'txn', `${p} 应在资金管理下`);
  }
  // 对账(2026-09-24,战役「对账优化」T4):「对账管理」从资金管理组独立出来,
  // 新增「差错台」同组——运营顺着"账对不对"这条线找,不再和充值订单混排。
  assert.equal(MENU_GROUPS.find((g) => g.key === 'recon')?.label, '对账', '对账分组没登记');
  assert.equal(by('/admin/reconciliation')?.group, 'recon', '对账总览应在对账组下');
  // T18(2026-09-29):原「对账管理」路径改放对账总览(PRD §5.1 T1 页),菜单名改;权限键与它的显示名都不动(那是另一回事)。
  assert.equal(by('/admin/reconciliation')?.label, '对账总览', '菜单名应为「对账总览」');
  assert.equal(by('/admin/reconciliation')?.perm, 'recon.manage', '对账总览不新增权限键,沿用 recon.manage');
  assert.equal(PERMISSIONS.find((p) => p.key === 'recon.manage')?.label, '对账管理', '权限键 recon.manage 的显示名不随菜单改名');
  assert.equal(by('/admin/reconciliation/exceptions')?.group, 'recon', '差错台应在对账组下');
  assert.equal(by('/admin/reconciliation/exceptions')?.perm, 'recon.manage', '差错台不新增权限键,沿用 recon.manage');
  // 法币渠道对账(T11a,PRD §5.3 T4 页):同组、沿用 recon.manage,排在差错台之后(逐条钉,纪律 ②⁷)。
  assert.equal(by('/admin/reconciliation/fiat')?.group, 'recon', '法币渠道对账应在对账组下');
  assert.equal(by('/admin/reconciliation/fiat')?.perm, 'recon.manage', '法币渠道对账不新增权限键,沿用 recon.manage');
  assert.equal(by('/admin/reconciliation/fiat')?.label, '法币渠道对账');
  // 加密渠道对账(T9a,PRD §5.1 T3 页):同组、沿用 recon.manage,排在差错台之后、法币渠道对账之前(PRD 页序 T3 在 T4 前)。
  assert.equal(by('/admin/reconciliation/crypto')?.group, 'recon', '加密渠道对账应在对账组下');
  assert.equal(by('/admin/reconciliation/crypto')?.perm, 'recon.manage', '加密渠道对账不新增权限键,沿用 recon.manage');
  assert.equal(by('/admin/reconciliation/crypto')?.label, '加密渠道对账');
  {
    const idx = (p: string) => TENANT_MENUS.findIndex((m) => m.path === p);
    assert.equal(idx('/admin/reconciliation/crypto'), idx('/admin/reconciliation/exceptions') + 1, '加密渠道对账应紧跟在差错台之后');
    assert.equal(idx('/admin/reconciliation/fiat'), idx('/admin/reconciliation/crypto') + 1, '法币渠道对账应紧跟在加密渠道对账之后');
    // 余额调节(T15 第③段,PRD 页序 T9 资金追踪 → T10 调节页)
    assert.equal(idx('/admin/reconciliation/close'), idx('/admin/reconciliation/trace') + 1, '余额调节应紧跟在资金追踪之后');
    // 资金安全(T28,PRD 页序 T5 → T6 → T9):排在法币渠道对账之后、资金追踪之前(逐条钉,纪律 ②⁷)。
    assert.equal(idx('/admin/reconciliation/safety'), idx('/admin/reconciliation/fiat') + 1, '资金安全应紧跟在法币渠道对账之后');
    assert.equal(idx('/admin/reconciliation/trace'), idx('/admin/reconciliation/safety') + 1, '资金追踪应紧跟在资金安全之后');
  }
  assert.equal(by('/admin/reconciliation/safety')?.group, 'recon', '资金安全应在对账组下');
  assert.equal(by('/admin/reconciliation/safety')?.perm, 'recon.manage', '资金安全不新增权限键,沿用 recon.manage(与旧对账页、余额调节页同键)');
  assert.equal(by('/admin/reconciliation/safety')?.label, '资金安全');
  assert.equal(by('/admin/reconciliation/close')?.group, 'recon', '余额调节应在对账组下');
  assert.equal(by('/admin/reconciliation/close')?.perm, 'recon.manage', '余额调节不新增权限键,沿用 recon.manage');
  assert.equal(by('/admin/reconciliation/close')?.label, '余额调节');
  assert.equal(by('/admin/reports')?.group, 'report');
  for (const p of ['/admin/promo-rules', '/admin/bonus-grants', '/admin/banners', '/admin/checkin', '/admin/reward-budgets', '/admin/minigames']) {
    assert.equal(by(p)?.group, 'marketing', `${p} 应在营销管理下`);
  }
  // 2026-09-06 PO 新建「代理管理」组:推广返佣是独立业务线,从营销管理拆出来。
  // **逐条钉**(纪律 ②⁷):合成一条「至少有一项在代理组」的话,搬回去一项照样绿。
  assert.equal(MENU_GROUPS.find((g) => g.key === 'agent')?.label, '代理管理', '代理管理分组没登记');
  assert.equal(by('/admin/referrals')?.group, 'agent', '推广返佣应在代理管理下');
  assert.equal(by('/admin/referral-settings')?.group, 'agent', '返佣设置应在代理管理下');
  // 风控策略(2026-09-21 T41):只读总览,与告警 / 规则 / 限额同组。
  for (const p of ['/admin/risk', '/admin/risk-policy', '/admin/risk-rules']) {
    assert.equal(by(p)?.group, 'risk', `${p} 应在风控管理下`);
  }
  // `/admin/lottery-draws`(期次管理)是 PO 2026-09-11 拆页新开的地址(D-164)。
  // `/admin/lottery-exposure` / `/admin/lottery-reports` 是 PO 2026-09-14 从注单页拆出的两个独立页。
  for (const p of ['/admin/lottery-draws', '/admin/lottery', '/admin/lottery-bets', '/admin/lottery-exposure', '/admin/lottery-reports']) {
    assert.equal(by(p)?.group, 'lottery', `${p} 应在六合彩下`);
  }
  // 基础配置只剩「与某条业务线无关的站点级设置」(2026-09-06 提现规则与资金托管搬走后)
  for (const p of ['/admin/llm', '/admin/support', '/admin/config']) {
    assert.equal(by(p)?.group, 'basic', `${p} 应在基础配置下`);
  }
  for (const p of ['/admin/notifications']) {
    assert.equal(by(p)?.group, undefined, `${p} 应保持一级目录`);
  }
  // 用户与权限(2026-09-15 PO 新建分组):操作员账号与角色权限从一级平铺项收进来。
  for (const p of ['/admin/operators', '/admin/roles']) {
    assert.equal(by(p)?.group, 'staff', `${p} 应在用户与权限下`);
  }
  // 运维相关(2026-09-15 PO 新建分组):审计/服务状况/部署指南三个诊断类页面收进来。
  for (const p of ['/admin/audit', '/admin/services', '/admin/deployment-guide']) {
    assert.equal(by(p)?.group, 'ops', `${p} 应在运维相关下`);
  }
  // 审批管理(2026-09-22 PO 新建分组):「审批待办」与「审批设置」从一级平铺项收进来,
  // 「提现审核」随后从「资金管理」搬来同组——它是 `withdrawal.approve` 这个统一审批动作
  // 自己的落点页,与「审批待办」管的是同一件事的两个环节。
  assert.equal(MENU_GROUPS.find((g) => g.key === 'approval')?.label, '审批管理', '审批管理分组没登记');
  for (const p of ['/admin/approvals', '/admin/withdrawals', '/admin/approval-settings']) {
    assert.equal(by(p)?.group, 'approval', `${p} 应在审批管理下`);
  }
  // 从「系统配置」拆出来的六项都必须在菜单里 —— 少一条 = 那个配置页永远点不到
  for (const p of ['/admin/vip', '/admin/checkin', '/admin/withdrawal-rules', '/admin/risk-rules', '/admin/referral-settings', '/admin/reward-budgets']) {
    assert.ok(by(p), `${p} 应当在菜单里`);
  }
});

// ── 平台菜单的分组(2026-08-27 用户拍板,推翻「平台菜单不分组」)────────────────
//
// 原来这里钉的是「平台菜单**一项都不许**分组」,理由写着「条目少,再分层只是增加点击深度」。
// 那条在当时成立:平台菜单是平铺的 15 项,且彼此之间没有同源关系。
//
// 变化:2026-08-27 把「游戏目录」拆成了「游戏库 + 分类管理」两页(它们同源、同权限、
// 面向同一件事),平铺就变成 16 项里散着两个读不出关系的入口。用户据此拍板收进
// 一个「游戏管理」二级分组。
//
// 判据翻转成:**分组是允许的,但必须仍然满足那两条结构约束** ——
//   ① 用的是已登记的分组 key(不许现造一个名字);
//   ② 同组条目在数组里**连续**(不连续会被渲染成两个同名子菜单,而两处代码单看都对)。
// 这两条本来就适用于租户菜单,现在平台菜单也进来了,所以直接复用同一份判定。
test('平台菜单的分组必须用已登记的 key,且同组条目连续', () => {
  const groups = new Set(MENU_GROUPS.map((g) => g.key as string));
  for (const m of PLATFORM_MENUS) {
    if (m.group === undefined) continue;
    assert.ok(groups.has(m.group), `${m.path} 用了没登记的分组 key「${m.group}」`);
  }
  // 连续性:同一个 key 不许出现两段(那会在侧栏里变成两个同名子菜单)。
  const seen = new Set<string>();
  let prev: string | undefined;
  for (const m of PLATFORM_MENUS) {
    if (m.group !== prev) {
      if (m.group !== undefined) {
        assert.ok(!seen.has(m.group), `分组「${m.group}」在平台菜单里出现了两段 —— 侧栏会渲染成两个同名子菜单`);
        seen.add(m.group);
      }
      prev = m.group;
    }
  }
});

test('「游戏库」与「分类管理」同属游戏管理组 —— 它们同源,平铺读不出关系', () => {
  const lib = PLATFORM_MENUS.find((m) => m.path === '/platform/games');
  const cat = PLATFORM_MENUS.find((m) => m.path === '/platform/game-categories');
  assert.ok(lib && cat, '平台菜单缺了游戏库或分类管理');
  assert.equal(lib!.group, 'game', '游戏库不在游戏管理组里');
  assert.equal(cat!.group, 'game', '分类管理不在游戏管理组里');
  // 相邻:中间插进别的项就会被切成两个「游戏管理」。
  const i = PLATFORM_MENUS.indexOf(lib!);
  assert.equal(PLATFORM_MENUS[i + 1]?.path, cat!.path, '两项之间插进了别的菜单项 —— 会切成两个同名子菜单');
});

// 平台「用户与权限」分组(2026-09-15 PO 定)——操作员管理与角色权限从一级平铺项收进来,
// 与租户侧同名同 key 的分组对齐。
test('平台「操作员管理」与「角色权限」同属用户与权限组,且相邻', () => {
  const ops = PLATFORM_MENUS.find((m) => m.path === '/platform/operators');
  const roles = PLATFORM_MENUS.find((m) => m.path === '/platform/roles');
  assert.ok(ops && roles, '平台菜单缺了操作员管理或角色权限');
  assert.equal(ops!.group, 'staff', '操作员管理不在用户与权限组里');
  assert.equal(roles!.group, 'staff', '角色权限不在用户与权限组里');
  const i = PLATFORM_MENUS.indexOf(ops!);
  assert.equal(PLATFORM_MENUS[i + 1]?.path, roles!.path, '两项之间插进了别的菜单项 —— 会切成两个同名子菜单');
});

// 平台后台四个页面已删除(2026-09-15 PO 定):行为数据(与租户侧重复的聚合视图)、
// 租户对比(该能力交由全平台报表承接)、自托管中心(license 签发/吊销改走
// `/api/central/license` 直连,不再经浏览器后台)、风控告警(RiskClient 那一份是
// 租户业务数据,不该出现在平台后台)。**只判菜单入口** —— 页面文件是否真的删了
// 由 `test/adminFirstPaint.test.ts` 与构建本身钉住(菜单还指着一个不存在的文件,
// `next build` 会红)。
test('平台菜单不再有:行为数据 / 租户对比 / 自托管中心 / 风控告警', () => {
  for (const p of ['/platform/analytics', '/platform/compare', '/platform/central', '/platform/risk']) {
    assert.ok(!PLATFORM_MENUS.some((m) => m.path === p), `平台菜单里不该再有 ${p}`);
  }
});

// 「租户专属页必须有菜单入口」这条**搬到了 `test/adminSides.test.ts`**(2026-08-13)。
// 原来它遍历 `TENANT_ONLY_PATHS` —— 而那张清单在 `src/` 里零消费者,且两个方向都漏:
// 登记了 2 个根本没有闸的页,又漏登记了 2 个真·租户专属页。现在判据是**目录结构**
// (`/admin` 下不是共用页的就是租户专属页),没有清单可漏登记。


test('选中判定:每个菜单路径打开时,选中的必须是它自己', () => {
  // 路径**会互相成为前缀**:`/admin/risk` 是 `/admin/risk-rules` 的前缀,
  // 按"第一个匹配"就会在风控规则页高亮风控告警。这条只有拿每个路径真跑一遍才知道 ——
  // 而它错了以后没有任何报错,只是侧栏高亮错了一行。
  const paths = TENANT_MENUS.map((m) => m.path);
  for (const p of paths) {
    assert.equal(selectMenuPath(paths, p), p, `打开 ${p} 时选中的应该是它自己`);
  }
});

test('选中判定:子路径归属父页面,但 /admin 不吃掉一切', () => {
  const paths = TENANT_MENUS.map((m) => m.path);
  assert.equal(selectMenuPath(paths, '/admin/users/abc123'), '/admin/users', '详情页应高亮所属列表页');
  assert.equal(selectMenuPath(paths, '/admin'), '/admin', '概览精确命中');
  // `/admin` 是所有后台路径的前缀 —— 不特判的话它会在每个页面都被选中。
  assert.notEqual(selectMenuPath(paths, '/admin/users'), '/admin', '/admin 不得吃掉子路径');
  assert.equal(selectMenuPath(paths, '/admin/nonexistent'), undefined, '未知路径不选中任何项');
  // 前缀相邻的两组,逐一验明(它们是这次拆页新引入的)
  assert.equal(selectMenuPath(paths, '/admin/risk'), '/admin/risk');
  assert.equal(selectMenuPath(paths, '/admin/risk-rules'), '/admin/risk-rules');
  // `/admin/risk` 也是 `/admin/risk-policy` 的前缀:打开风控策略时,被点亮的必须是它自己,不能连带点亮「风控告警」。
  assert.equal(selectMenuPath(paths, '/admin/risk-policy'), '/admin/risk-policy');
  assert.equal(selectMenuPath(paths, '/admin/withdrawals'), '/admin/withdrawals');
  assert.equal(selectMenuPath(paths, '/admin/withdrawal-rules'), '/admin/withdrawal-rules');
});


test('展开态:换页时补默认展开,但用户收起后不得被覆盖', () => {
  // 这条钉的是一个**"点了没反应"**的 bug(2026-07-25 用户报的):原实现把「当前页所在
  // 分组默认展开」写成每次渲染都推导的值,于是用户点收起 → 下一帧又被加回去 ——
  // 只要当前页在某个分组里,那个分组就永远收不起来,而且零报错。
  //
  // 正确语义:「默认展开」是**导航时的一次性初始化**,不是每帧都成立的不变量。

  // ① 换页到营销组下的页面 → 自动展开
  assert.deepEqual(
    nextOpenKeys({ openKeys: [], activeGroup: 'marketing', navChanged: true }),
    ['group:marketing'],
  );
  // ② 用户在同一页上点收起(navChanged=false)→ **必须尊重**,不许补回来
  assert.deepEqual(
    nextOpenKeys({ openKeys: [], activeGroup: 'marketing', navChanged: false }),
    [], '用户收起当前页所在的分组后,不得被自动展开覆盖 —— 那就是"点了没反应"',
  );
  // ③ 已经展开了就不重复加(重复 key 会让 antd 的 openKeys 出现两条同值)
  assert.deepEqual(
    nextOpenKeys({ openKeys: ['group:marketing'], activeGroup: 'marketing', navChanged: true }),
    ['group:marketing'],
  );
  // ④ 换页到一级目录(无分组)→ 保留用户已展开的分组,不清空
  assert.deepEqual(
    nextOpenKeys({ openKeys: ['group:txn'], activeGroup: undefined, navChanged: true }),
    ['group:txn'], '跳到一级页面不该把用户展开的分组合上',
  );
  // ⑤ 换页到另一个分组 → 两个都开着(不互斥,antd inline 的常规行为)
  assert.deepEqual(
    nextOpenKeys({ openKeys: ['group:txn'], activeGroup: 'marketing', navChanged: true }),
    ['group:txn', 'group:marketing'],
  );
});

// ── 每个菜单项都要有图标(2026-08-13 用户实机指出:两项只有文字)────────────
//
// 缺图标不报错、不影响功能,只是那一项在侧栏比别人矮半格、对不齐 —— 典型的
// **只有肉眼看得见**的缺陷。本项目已有两次:`/admin/analytics`(埋点查询面那批)
// 与 `/admin/provider-settlement`(游戏方结算那批)进菜单时都没登记图标,
// 一直到用户截图才发现。所以判据不是「记得加」,是让它会红。
//
// 图标表按**去掉侧前缀的页名**做键(`/games` 而不是 `/admin/games`),
// 两侧同名页共用一个图标 —— 按完整路径做键的话每加一页要登记两次,
// 而漏掉的那一半同样不会红。

/** 从 AdminShell 解析图标表的键。用源码解析而不是 import:它是 client 组件,带 antd。 */
function iconKeys(): Set<string> {
  const src = readFileSync(join(__dirname, '..', 'src/app/admin/AdminShell.tsx'), 'utf8');
  const i = src.indexOf('const ICONS: Record<string, React.ReactNode> = {');
  assert.ok(i > 0, '前置断言:AdminShell 里没找到图标表 —— 守卫已失去目标');
  return new Set([...src.slice(i, src.indexOf('\n};', i)).matchAll(/'([^']+)':/g)].map((m) => m[1]));
}

/** `/platform/games` 与 `/admin/games` 都是 `/games`;两侧首页都是 `/`。 */
const pageKey = (p: string) => {
  const rest = p.replace(/^\/(admin|platform)/, '');
  return rest === '' ? '/' : rest;
};

for (const [name, table] of [['平台', PLATFORM_MENUS], ['租户', TENANT_MENUS]] as const) {
  test(`${name}菜单每一项都有图标 —— 缺了那一项在侧栏只有文字,与其余项对不齐`, () => {
    const icons = iconKeys();
    assert.ok(icons.size >= 30, `图标表只解析出 ${icons.size} 个键,解析口径可能变了`);
    assert.ok(table.length >= 10, `${name}菜单只有 ${table.length} 项,扫描面可能塌了`);

    const naked = table.filter((m) => !icons.has(pageKey(m.path)));
    assert.deepEqual(naked.map((m) => `${m.label}(${m.path} → 需要键 '${pageKey(m.path)}')`), [],
      `${name}菜单这些项没有图标 —— 新增页面时把图标一起登进 AdminShell 的 ICONS`);
  });
}

test('图标表里不许留死键 —— 菜单删了图标没删,下一个人会以为它还在用', () => {
  const icons = iconKeys();
  const used = new Set([...PLATFORM_MENUS, ...TENANT_MENUS].map((m) => pageKey(m.path)));
  const dead = [...icons].filter((k) => !used.has(k));
  assert.deepEqual(dead, [], `图标表里这些键没有任何菜单在用:${dead.join(', ')}`);
});
