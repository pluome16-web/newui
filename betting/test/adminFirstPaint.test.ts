import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

/**
 * 后台「切换页面很慢」这件事的守卫(2026-08-27)。
 *
 * 实测的真实时序是三段,而不是一段:
 *   ① 点击 → 服务端返回(生产构建热态 16~35ms;本地 dev 因为按需编译要 1.5~3.1s)
 *   ② 页面骨架挂载 → React 跑完
 *   ③ **挂载之后**才 useEffect 打接口 → 内容才出现
 * 也就是**两次串行往返 + 中间零反馈**。运营的说法是「加载很慢」,而其中很大一部分
 * 其实是「点了没有回应」——App Router 在新页面就绪前会**继续显示旧页面**。
 */

test('① 两侧后台都必须有路由级骨架 —— 少一侧就是那一侧点了没反应', () => {
  for (const p of ['src/app/admin/loading.tsx', 'src/app/platform/loading.tsx']) {
    assert.ok(existsSync(join(ROOT, p)), `${p} 不在 —— 那一侧切页时屏幕不会有任何变化`);
    assert.match(read(p), /PageSkeleton/, `${p} 没有渲染共用骨架`);
  }
  // 骨架**只有一份**:两侧各写一个的失败形态是两个后台的等待态长得不一样。
  const sk = read('src/components/admin/PageSkeleton.tsx');
  assert.match(sk, /admin-sk/, '骨架组件没了');
  // 延迟淡入:快导航(热态 25ms)时骨架会闪一下,闪比不闪更糟。
  assert.match(sk, /adminSkeletonIn .18s ease-out .12s both/, '骨架的延迟淡入没了 —— 快导航时会闪');
});

test('② 菜单必须预取 —— 它是 router.push 跳转,Next 的自动预取不会发生', () => {
  const shell = code(read('src/app/admin/AdminShell.tsx'));
  assert.match(shell, /router\.prefetch\(/, '菜单没有预取:每次点击都要从零等服务端');
  assert.match(shell, /onMouseEnter/, '预取没挂在悬停上');
  // **不许挂在挂载上**:菜单有 30+ 项,进页就全预取等于把省下的又赔回去。
  assert.doesNotMatch(shell, /useEffect\([^)]*\)\s*=>\s*\{[^}]*router\.prefetch/,
    '预取挂到了挂载上 —— 进后台会一次发出几十个请求');
});

test('③ 角标轮询不许把 pathname 放进依赖 —— 那等于每切一页多两个请求', () => {
  const shell = code(read('src/app/admin/AdminShell.tsx'));
  for (const dep of ['[canApprove', '[canSettle']) {
    const i = shell.indexOf(dep);
    assert.ok(i > 0, `没扫到 ${dep} 的依赖数组 —— 守卫会空转`);
    const seg = shell.slice(i, shell.indexOf(']', i) + 1);
    assert.doesNotMatch(seg, /pathname/, `角标轮询的依赖里又出现 pathname(${seg})—— 每次导航都会重发`);
  }
});

test('④ 鉴权不许再退回「多查一次」 —— 它长在每一个后台请求上', () => {
  const sess = code(read('src/lib/adminSession.ts'));
  // 会话 + 算子 + 角色一次取回。拆成两次的话,每页 5~11 个请求各多一轮往返,
  // 而生产库是远端 Neon —— 每一次都是一次网络跳。
  assert.match(sess, /operatorSession\.findUnique\(\{[\s\S]{0,200}?include: \{ operator/,
    'getOperator 又拆成两次查询了');
  assert.doesNotMatch(sess, /const operator = await prisma\.operator\.findUnique/,
    'getOperator 又单独查了一次算子');
  // 域名分离判定走已有的租户行缓存(它对 Tenant/TenantDomain 的写自动失效)。
  const host = code(read('src/lib/adminHost.ts'));
  assert.match(host, /cachedTenantByHost\(/, 'adminHostContext 又退回裸查询了');
  assert.doesNotMatch(host, /prisma\./, 'adminHostContext 里又出现裸 prisma 调用');
});

test('⑤ 已改成服务端直出首屏的页面,不许退回「挂载后再拉」', () => {
  // 判据两条一起钉:① 页面在服务端取了数并传下去;② 客户端用它播种 state。
  // 只钉①的话,「传了但没用」会静默复现同一个缺陷(首屏仍是空表格再填)。
  const CASES: [string, string, string, string][] = [
    ['src/app/admin/users/page.tsx', 'listAdminUsers(', 'src/app/admin/users/UsersManager.tsx', 'useState<AdminUser[]>(initialUsers)'],
    ['src/app/admin/risk/page.tsx', 'listRiskFlags(', 'src/app/admin/risk/RiskClient.tsx', 'useState<RiskData | null>(initialData ?? null)'],
    // 平台侧「风控总览」页已于 2026-09-15 删除(PO 定:那是租户业务数据,不该出现在平台后台)。
    // 批一(2026-08-27)
    ['src/app/admin/transactions/page.tsx', 'listAdminTransactions(', 'src/app/admin/transactions/TransactionsTable.tsx', 'useState<Tx[]>(initialRows ?? [])'],
    // 2026-09-11 返佣盘点 #6:明细改服务端分页后,组件把汇总与明细拆成两个 state 各自播种 ——
    // 守的事实没变(首屏那一帧就用服务端数据),原来那句 `useState<ReferralsData | null>(…)` 的写法不在了。
    // 2026-09-17 新规则(PRD 2026-09-17-referral-turnover-commission §3.7):明细拆成「按天」与「旧规则」两张,
    // 共用一个明细组件 —— 按天那张的首屏仍由服务端直出,播种写在组件里(`initial` 就是页面传下来的 initialData)。
    ['src/app/admin/referrals/page.tsx', 'listAdminReferrals(', 'src/app/admin/referrals/ReferralsClient.tsx', 'useState<R[]>(initial?.records ?? [])'],
    // 平台侧「租户对比」页已于 2026-09-15 删除(PO 定)。`tenantHealth` 本体未删 ——
    // `scripts/e2e-lottery-history.ts` 仍直接调用它验证六合彩注单计入跨租户健康度。
    // 批二(2026-08-27)
    ['src/app/admin/deposits/page.tsx', 'listAdminDeposits(', 'src/app/admin/deposits/DepositsClient.tsx', 'useState<Order[]>(initial?.orders ?? [])'],
    ['src/app/admin/withdrawals/page.tsx', 'listAdminWithdrawals(', 'src/app/admin/withdrawals/WithdrawalsManager.tsx', 'useState<Withdrawal[]>(initialRows ?? [])'],
    // 平台侧「自托管中心」页已于 2026-09-15 删除(PO 定:license 签发/吊销改走
    // `/api/central/license` 直连,不再经浏览器后台);`adminCentral.ts` 随之删除。
    ['src/app/admin/llm/page.tsx', 'llmPageView(', 'src/app/admin/llm/LlmClient.tsx', 'useState<View | null>(initialData ?? null)'],
    ['src/app/platform/tenants/page.tsx', 'listPlatformTenants(', 'src/app/platform/tenants/TenantManager.tsx', 'useState<Tenant[]>(initialTenants ?? [])'],
    // 批三:两侧共用组件(改一次覆盖两页)
    ['src/app/admin/audit/page.tsx', 'listAdminAudit(', 'src/app/admin/audit/AuditTable.tsx', 'useState<AuditLog[]>(initialRows ?? [])'],
    ['src/app/platform/audit/page.tsx', 'listAdminAudit(', 'src/app/admin/audit/AuditTable.tsx', 'useState<AuditLog[]>(initialRows ?? [])'],
    ['src/app/admin/reports/page.tsx', 'adminReports(', 'src/app/admin/reports/ReportsClient.tsx', 'useState<ReportsData | null>(initialData ?? null)'],
    ['src/app/platform/reports/page.tsx', 'adminReports(', 'src/app/admin/reports/ReportsClient.tsx', 'useState<ReportsData | null>(initialData ?? null)'],
    // 批四:常规页(2026-08-27)
    ['src/app/admin/rounds/page.tsx', 'listAdminRounds(', 'src/app/admin/rounds/RoundsTable.tsx', 'useState<Round[]>(initialRows ?? [])'],
    // 三个配置表单页:读侧共用 `adminTenantConfigView`,各自播种自己那一片
    ['src/app/admin/checkin/page.tsx', 'adminTenantConfigView(', 'src/app/admin/checkin/CheckinForm.tsx', 'initialConfig ? normalize('],
    ['src/app/admin/risk-rules/page.tsx', 'adminTenantConfigView(', 'src/app/admin/risk/RiskRulesForm.tsx', 'initialConfig ? merge('],
    ['src/app/admin/withdrawal-rules/page.tsx', 'adminTenantConfigView(', 'src/app/admin/withdrawals/WithdrawalRulesForm.tsx', 'initialConfig ? merge('],
    // 2026-08-31 新增的「资金限额」页。它是 antd Form,所以播种走 `initialValues=` 而不是
    // `useState(initial…)` —— 判据仍是「首屏那一帧就有值」:写成挂载后 setFieldsValue 的话,
    // 首屏是空输入框,而空输入框在这一页的含义是「留空 = 用平台默认」,等于闪一下说反话。
    ['src/app/admin/limits/page.tsx', 'adminTenantConfigView(', 'src/app/admin/limits/LimitsForm.tsx', 'initialValues={toFormValues('],
    // 2026-09-21 TW3「我的通知」:新页,首屏直出 —— page.tsx 服务端调 `listForOperator`(与列表接口同一个读侧函数),
    // 客户端用 `initial` 播种、挂载时不再拉一次。
    ['src/app/admin/inbox/page.tsx', 'listForOperator(', 'src/app/admin/inbox/OperatorInbox.tsx', 'useState<Notif[]>(initial?.items ?? [])'],
  ];
  assert.ok(CASES.length >= 3, '样例表被清空了 —— 守卫会空转');
  for (const [page, call, client, seed] of CASES) {
    assert.ok(read(page).includes(call), `${page} 不再在服务端取首屏(${call})`);
    assert.ok(read(client).includes(seed), `${client} 不再用服务端数据播种 state —— 首屏会退回空表格`);
  }
});

test('⑥ 读侧只能有一份 —— 页面与接口调同一个函数', () => {
  // 抄两份的失败形态是「首屏」和「翻页之后」口径不一样,而两处代码单看都对。
  const PAIRS: [string, string][] = [
    ['src/lib/adminUserList.ts', 'src/app/api/admin/users/route.ts'],
    ['src/lib/adminRiskList.ts', 'src/app/api/admin/risk/route.ts'],
    ['src/lib/adminTransactionList.ts', 'src/app/api/admin/transactions/route.ts'],
    ['src/lib/adminReferralList.ts', 'src/app/api/admin/referrals/route.ts'],
    ['src/lib/adminDepositList.ts', 'src/app/api/admin/deposits/route.ts'],
    ['src/lib/adminWithdrawalList.ts', 'src/app/api/admin/withdrawals/route.ts'],
    ['src/lib/adminLlmView.ts', 'src/app/api/admin/llm/route.ts'],
    ['src/lib/adminTenantList.ts', 'src/app/api/admin/tenants/route.ts'],
    ['src/lib/adminAuditList.ts', 'src/app/api/admin/audit/route.ts'],
    ['src/lib/adminReports.ts', 'src/app/api/admin/reports/route.ts'],
    ['src/lib/adminRoundList.ts', 'src/app/api/admin/rounds/route.ts'],
    ['src/lib/adminTenantConfig.ts', 'src/app/api/admin/tenant/route.ts'],
  ];
  for (const [lib, route] of PAIRS) {
    assert.ok(existsSync(join(ROOT, lib)), `${lib} 不在了`);
    const fn = /export async function (\w+)/.exec(read(lib))?.[1];
    assert.ok(fn, `${lib} 里没有导出读侧函数`);
    assert.ok(read(route).includes(`${fn}(`), `${route} 没在调 ${fn} —— 读侧又变成两份了`);
  }
});

test('⑦ 新加的后台页要么直出首屏、要么进豁免表 —— 不许静默地慢下去', () => {
  // 这一条是**为了将来**:上面①~⑥保住的是已经改好的,这一条保住的是新加的。
  // 豁免不是坏事(低频页多等一个往返无所谓),但必须**有人写下来**,
  // 而不是默认就慢 —— 「默认慢」正是这次要修的东西。
  const 已直出 = new Set(['users', 'risk', 'transactions', 'referrals', 'deposits', 'withdrawals', 'llm', 'audit', 'reports', 'rounds', 'checkin', 'risk-rules', 'withdrawal-rules', 'limits',
    // 场馆(2026-09-07 战役 T05):新页,**首屏就直出** —— page.tsx 服务端查好场馆表。
    // 每行「收着几款」要遍历整份游戏目录,仍在客户端后填,那是有意的(表格先出来)。
    'venues',
    // 演示模式(2026-09-23,PRD 2026-09-23-mobile-demo-panel):新页,**首屏就直出** —— page.tsx 服务端读好开关
    // 并把两个 userId 换回用户名,作为表单初值传下去,挂载后不再拉。
    'demo-mode',
    // 返水规则(2026-09-07 战役 T04):新页,**首屏就直出** —— page.tsx 服务端把场馆表、
    // 等级轴、已存的 `config.rebate` 一起查好装配成网格。排除名单的游戏下拉要遍历
    // 整份目录(2000+ 款),那一份仍在客户端点开时才取,那是有意的。
    // ⚠️ 本条只判「目录名在不在这个集合里」;**真的直出了没有**由
    // `test/rebateVenueSpec.test.ts` 另钉一条(与 T05 场馆页同一处理)。
    'rebate-rules',
    // 高级权重打分项(2026-09-14,PRD advanced-scoring):新页,**首屏就直出** ——
    // page.tsx 服务端把配置、人群分布、参考分布状态、L4 待审队列一起查好传下去。
    // 这一页开页第一眼就是那条人群结构带,客户端取数会让运营先看到一屏骨架,
    // 而这页的全部价值就在那一眼。客户端只在保存/重算/审核之后刷新。
    'user-scoring',
    // 打码贡献(2026-09-07 战役 T09):新页,**首屏就直出** —— page.tsx 服务端把场馆表
    // 与已存的 `config.wager` 一起查好装配成价目表。排除名单的游戏下拉要遍历整份目录
    // (2000+ 款),那一份仍在客户端点开时才取,那是有意的。
    // ⚠️ 本条只判「目录名在不在这个集合里」;**真的直出了没有**由
    // `test/wagerVenueSpec.test.ts` 另钉一条(与 T04 / T05 同一处理)。
    'wager-rules',
    // 期次数据报表(2026-09-17 整体重做,PRD lottery-draw-report):**首屏就直出** —— page.tsx 服务端按地址里的区间
    // 调 `drawReportOverview`(与接口 `draw-overview` 同一个函数)。玩法 / 玩家两个页签点开才取,那是有意的。
    'lottery-reports',
    // 营销小游戏(2026-09-19):新页,**首屏就直出** —— 开关、近 7 天数据、逐局第一页都由 page.tsx 服务端取好。
    'minigames',
    // 风控策略总览(2026-09-21,T41):新页,**首屏就直出** —— 只读、没有任何写操作:page.tsx 服务端把租户配置、
    // 三方资金闸视图一起读好,交 `buildRiskPolicy` 算成整张清单,展示组件不发任何请求。
    'risk-policy',
    // 活动审核(2026-09-18,批 3):**首屏就直出** —— page.tsx 服务端调 `listApplications`
    // 取默认那一档(待处理)的第一页,客户端 `seeded` 挡住挂载时那次重复拉取。
    'promo-applications',
    // 我的通知(2026-09-21,战役「风控与审计整改」TW3):新页,**首屏就直出** —— page.tsx 服务端调 `listForOperator`
    // (与列表接口同一个读侧函数),客户端用 `initial` 播种、挂载时不再拉一次;标已读之后才走接口。
    // 真的直出了没有由本文件 ⑤ 的样例表与 `adminInboxUnread.test.ts` ②k 各钉一条。
    'inbox',
    // 提现地址黑名单(2026-09-22,从「提现规则」拆出的独立页):组件 `BlockedAddressesSection`
    // 一个字没改——它本来就靠 page.tsx 服务端 `listBlockedAddresses` 直出、`useState(initialItems)`
    // 播种,挂载时不发任何请求(只有加入/移除/刷新按钮才打接口)。拆页只是换个挂载页面,
    // 首屏直出这条性质原样继承,不属于「新加的挂载后再拉」,直接进已直出。
    'withdrawal-blacklist',
    // 会员账变(2026-10-03,PRD member-funds-and-ledger §3.2):新页,**带会员时首屏就直出** —— page.tsx 服务端按
    // `?userId=` 在本租户内查人并调 `listMemberLedger`(与列表接口同一个读侧函数)取第一页,客户端用 `initialData`
    // 播种、`seeded` 挡住挂载时那次重复拉取。不带会员时页面是一个选人框,本来就没有可直出的列表(PRD §10)。
    'member-ledger',
    // 游戏报表(2026-10-05,PRD game-report):新页,首屏直出最近 7 天 —— page.tsx 服务端调 `gameReport`
    // (与列表接口同一个读侧函数)算好整张表当 `initial` 传下去,客户端只在换日期时再取。
    'game-report']);
  // 豁免:每一条都要写清为什么。低频、无列表、或数据本来就在服务端算好的页面。
  const 豁免 = new Set([
    'login', 'change-password', 'security',      // 无列表:登录/改密/两步验证
    'deployment-guide',                            // 静态清单,数据服务端算好
    '',                                            // 概览:两侧各自的 DashboardView,数据已在服务端
    // ⚠️ **六合彩配置刻意不改**(2026-08-27):它读的那个接口 `/api/admin/lottery` 的 GET
    // **会写库** —— `closeDueDraws` / `enforceSingleOpen` / `openDueDraws` 自愈期次状态
    // (调度器没起时靠它兜底)。把它搬进服务端组件 = 页面渲染时写库,而渲染可能因为
    // 预取、重渲染、并发请求被跑多次。只搬读的那一半也不行:首屏会显示未自愈的状态,
    // 而客户端那次拉取又被跳过了 —— 那比慢更糟。
    'lottery-config',
    // ⚠️ **VIP 与返佣设置刻意不改**(2026-08-27),两条各自的理由:
    //  · `vip`:tier 行的 React key 由**模块级自增计数器** `nextKey()` 生成 ——
    //    服务端那份计数器跨请求一直在涨,客户端从 0 开始,两边的 key 必然不同。
    //    而这一页直接管 VIP 各档发多少钱。收益(一个往返、低频页)不值这个风险。
    //  · `referral-settings`:11 个 state 各自带着**money 相关的默认口径**
    //    (「未配 = 开」「未配 = 1 倍流水」…),这些默认值被别的守卫钉着。
    //    把它们复制进 useState 初值 = 同一份口径写两遍,漂了就是佣金算错。
    //    要改得先把派生逻辑抽成纯函数给两条路共用,那是单独一件事。
    'vip',
    'referral-settings',
  ]);
  const dirs = readdirSync(join(ROOT, 'src/app/admin'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(ROOT, 'src/app/admin', e.name, 'page.tsx')))
    .map((e) => e.name);
  assert.ok(dirs.length >= 20, `只扫到 ${dirs.length} 个后台页 —— 扫描面塌了,守卫会空转`);

  const 待改: string[] = [];
  for (const d of dirs) {
    if (已直出.has(d) || 豁免.has(d)) continue;
    待改.push(d);
  }
  // ⚠️ **这一条现在是「登记」不是「拦截」**:一次性把 40+ 页全改完不现实,
  // 所以先把待改清单钉成一个数,少了要有人解释、多了(新加页)会当场红。
  // 改完一页就把它从下面这个数里减掉,并加进 `已直出`。
  // 2026-08-28 从 19 变 20:租户侧「分类管理」拆成了独立页 `/admin/game-categories`。
  // **不豁免**——它不是低频无列表页,该改;但它与 `/admin/games` 是**同一个组件**
  // (`GamesClient`,靠 section 分段),只改其中一页 = 读侧一半服务端一半客户端,
  // 那正是⑥要防的形态。两页得一起改,所以先如实登记。
  // 2026-09-02 从 20 变 21:「资金归集」页(PRD sweep-ops-page)。**不豁免、如实登记**:
  // 它有列表(归集记录),不算无列表低频页;归集读数是从对账页拆来的,
  // 将来直出要与 reconciliation 同批改(两页读同一族数据,只改一页又是⑥的形态)。
  // 2026-09-11 从 21 变 22:「期次管理」`/admin/lottery-draws` 从开奖管理 `/admin/lottery` 拆出
  // (战役「六合彩修复」T14,PO 定,D-164)。**不豁免、如实登记**,理由与 game-categories 那次同形:
  // 它是原来那一页的一半,原页本来就在待改清单里;两页读的是同一个接口 `/api/admin/lottery`,
  // 而那个 GET 会写库(见上面豁免表里 lottery-config 那条)—— 要直出得两页一起想清楚,不能只改一页。
  // 2026-09-14 从 22 变 24:「盘中敞口看板」`/admin/lottery-exposure` 与「期次数据报表」`/admin/lottery-reports`
  // 从「六合彩注单」`/admin/lottery-bets` 顶部的折叠区拆成独立页(PO 定)。**不豁免、如实登记**,与 lottery-draws 那次同形:
  // 它们原来就长在一张待改页里、组件一个像素没动(仍是挂载后拉 `/api/admin/lottery/reports`);
  // 原来折叠区默认收着、点开才拉,现在进页就拉 —— 对「点开看板」的运营是同一次往返,不算变慢。
  // 直出要把 `LotteryReports.tsx` 的 `useReport` 改成服务端预取,敞口看板还牵涉「当前在售期」的判定,单独排。
  // 2026-09-17 从 24 变 23:期次数据报表重做时改成首屏直出,进了「已直出」。
  // 2026-09-22 从 23 变 24:「审批设置」`/admin/approval-settings` 从「审批待办」`/admin/approvals`
  // 拆出的新页面(PO 拍板:待办列表与总开关 / 各类人数的配置面原来挤在同一页)。**不豁免、如实登记**,
  // 与 game-categories / lottery-draws 那两次同形:它是原来那一页(`approvals`,本来就在待改清单里)
  // 被搬走的下半部分,组件与取数逻辑一字未动(仍是挂载后 `fetch('/api/admin/approvals/config')`);
  // 两页读的是同一个接口,要直出得一起想清楚,不属于这次拆页任务的范围。
  const 待改数 = 24;
  assert.equal(待改.length, 待改数,
    `待改首屏直出的后台页数从 ${待改数} 变成了 ${待改.length}。`
    + `变多 = 新加的页默认又是「挂载后再拉」,请一起改或写进豁免表并说明理由;`
    + `变少 = 改好了,把页面加进「已直出」并把这个数减掉。当前清单:${待改.join(', ')}`);
});
