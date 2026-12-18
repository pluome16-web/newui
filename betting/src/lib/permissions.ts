// Backoffice permission catalog (menu-level + action-level). Pure module,
// shared by the API (authorization), the shell (menu filtering), and the
// operator/role management UI.

export interface PermDef {
  key: string;
  label: string;
  group: string;
}

export const PERMISSIONS: PermDef[] = [
  { key: 'dashboard.view', label: '查看概览', group: '概览' },
  { key: 'operators.manage', label: '管理操作员与角色', group: '操作员' },
  { key: 'users.view', label: '查看用户', group: '用户' },
  { key: 'users.manage', label: '封禁用户', group: '用户' },
  // **与封禁分开(2026-07-27)**:能封号 ≠ 能发钱。调余额是本系统里最后一条
  // 由人直接决定金额的发钱路径,单独授予才谈得上内控分权。
  // 注意:租户超管(isTenantSuper)自动拥有除 tenants.manage 外的一切权限,
  // 因此**不受影响**;受影响的只有用自定义角色的操作员,上线后需显式授予。
  { key: 'users.adjust', label: '调整用户余额', group: '用户' },
  // (2026-09-25 删除 `users.resetPassword`「协助玩家重置密码」:它守的客服协助重置 / 客服解绑邮箱
  //  已于 2026-09-22 整体下线。存量角色里的这个字符串不清理(PO 定)—— 死键由 `excessPermissions` 忽略。)
  { key: 'withdrawals.view', label: '查看提现', group: '提现' },
  { key: 'withdrawals.review', label: '审核提现(通过/拒绝)', group: '提现' },
  { key: 'transactions.view', label: '查看交易', group: '交易' },
  { key: 'deposits.view', label: '查看充值订单', group: '充值' },
  { key: 'deposits.review', label: '确认/冲正充值', group: '充值' },
  { key: 'recon.manage', label: '对账管理', group: '充值' },
  // 客服代玩家建单(T19b,PO 定 B · D-606):在「资金追踪」页替玩家报「充值没到账」,当场点查一次并按结论建差错单。
  // **只建单、不入账、不改订单**;与 `recon.manage` 分开 —— 能替玩家报单 ≠ 能认领 / 关闭差错单。
  // 进资金追踪页本身要 `deposits.view`(权限目录没有「依赖」机制,两个都要勾,说明写在显示名里)。
  { key: 'deposits.reportMissing', label: '代玩家报充值未到账(需同时有「查看充值订单」)', group: '充值' },
  { key: 'rounds.view', label: '查看游戏注单', group: '游戏' },
  { key: 'games.manage', label: '游戏上架管理', group: '游戏' },
  { key: 'reports.view', label: '查看报表', group: '报表' },
  // **与 reports.view 分开(2026-08-02 埋点查询面)**:能看资金报表 ≠ 能看某个玩家
  // 逐条的行为轨迹(登录时间、看了哪些页、开了哪些游戏)。前者是经营数据,
  // 后者是可以拿来做别的事的东西 —— 与 users.adjust 从 users.manage 里分出来同一口径。
  // 租户超管按现有机制自动拥有;用自定义角色的操作员**需要显式授予**,
  // 不授予的表现是菜单不出现,所以这条进了 handover 的「漏了会静默失效」那节。
  { key: 'analytics.view', label: '查看行为数据', group: '报表' },
  { key: 'risk.view', label: '查看风控告警', group: '风控' },
  { key: 'risk.resolve', label: '处理风控告警', group: '风控' },
  { key: 'referrals.view', label: '查看推广返佣', group: '返佣' },
  { key: 'marketing.manage', label: '管理营销活动', group: '营销' },
  // 与 marketing.manage **分开**(2c C3):编辑规则的人不该同时具备让它对真实玩家发钱的
  // 能力。分权的兑现方式是「租户建一个只有 marketing.manage 的执行角色」,而不是靠这条
  // 权限自身稀缺 —— 见下方 TENANT_SCOPE_PERMISSIONS 处的取舍说明。
  // (2026-07-24 删除 `promo.activate` 与四眼审批:研发期决定不走双人复核。
  //  营销规则的编辑与激活统一由 `marketing.manage` 覆盖。)
  // ⚠️ **勘误(2026-09-18):「研发期不走双人复核」这一条已整条推翻** ——
  //  见 `docs/prd/2026-09-18-promo-p0-coverage.md` 推翻清单第 3 条与 §3.3C。
  //  营销活动的人工审核(申请制 / 发放前稽核)复用 2026-08-02 的统一审批闸,
  //  而那套闸的闸①「不可配、不可绕」结构上禁止自批(`approvalSpec.approvalGate`),
  //  `MIN_APPROVERS_TO_ENABLE = 2`。**双人不是选择,是复用那套闸的结构性代价。**
  //  没变的是这里:规则的**编辑与激活**仍只由 `marketing.manage` 覆盖,不走闸。
  { key: 'lottery.manage', label: '六合彩建期/赔率/作废', group: '六合彩' },
  { key: 'lottery.enter', label: '六合彩录入开奖', group: '六合彩' },
  { key: 'lottery.review', label: '六合彩审核结算', group: '六合彩' },
  { key: 'notifications.manage', label: '发送站内信/发布公告', group: '消息' },
  // 统一审批闸(2026-08-02)。**与各动作的原权限分开** —— 提交和批准是两个权限,
  // 才谈得上分权;合并回去的话「四眼」只是同一个角色的两个人,只防手滑不防串通。
  // 租户超管按现有机制自动拥有;用自定义角色的操作员**需要显式勾选**,
  // 不勾的表现是没人能批(而闸开着),所以这条进了 handover 的「漏了会静默失效」那节。
  { key: 'approvals.review', label: '审批待办(批准/驳回他人提交的操作)', group: '审批' },
  { key: 'audit.view', label: '查看审计日志', group: '审计' },
  { key: 'settings.manage', label: '管理租户设置/忠诚度', group: '设置' },
  { key: 'tenants.manage', label: '管理所有租户(平台)', group: '平台' },
  // 游戏供应商接入(2026-09-04,供应商接入面 task-06,裁决 D-03)。**平台专属**,不复用 `tenants.manage`:
  // 三把密钥都能动钱(它们同时校验对方打进来的派彩回调),配它的人与管租户的人不该自动是同一批;
  // 也不复用 `games.manage` —— 那条已被**租户上架**占用。
  // ⚠️ 新增平台专属键**必须同时登进下面的 `PLATFORM_ONLY_PERMISSIONS`**,否则租户超管会自动拿到它。
  { key: 'providers.manage', label: '管理游戏供应商接入(平台)', group: '平台' },
  // 悬单人工作废(2026-09-06,T09,PRD §3.4)。**与 `providers.manage` 分开**:
  // 「能配接入」≠「能退钱」—— 与「能封号 ≠ 能发钱」(`users.manage` / `users.adjust`)
  // 同一条先例。作废是本平台唯一由人直接决定金额之外的三方资金出口:它退的是账本里
  // 真实存在的一笔本金,金额不由人填,但**要不要退**由人拍板。
  // ⚠️ 新增平台专属键**必须同时登进下面的 `PLATFORM_ONLY_PERMISSIONS`**,否则租户超管会自动拿到它。
  { key: 'providers.void', label: '作废三方悬单并退回本金(平台)', group: '平台' },
];

export const ALL_PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

// Reserved, locked system role auto-created for each tenant and assigned to the
// platform-provisioned tenant admin. It always holds ALL tenant-scope
// permissions (computed dynamically, so new permissions are included
// automatically) and its permissions cannot be edited.
export const TENANT_SUPER_ROLE_NAME = '超级管理员';

/** 侧栏的二级分组(2026-07-25)。**key 是联合类型而非自由字符串** —— 拼错一个字母的
 *  后果不是报错,而是那一项自己成了一个孤零零的同名分组,而运营只会觉得"菜单怎么乱了"。
 *
 *  ⚠️ **勘误(2026-09-15)**:原写「分组只用于租户后台:平台后台条目本来就少,再分层是纯增加
 *  点击深度」—— 这条已于 2026-08-27 被推翻(`游戏管理` 组进了平台菜单,见 `adminMenu.test.ts`
 *  「平台菜单的分组必须用已登记的 key」那条),2026-09-15 又加了 `staff` 组。现在两侧都可以分组,
 *  判据只剩下面这两条结构约束。 */
export const MENU_GROUPS = [
  // 用户组(2026-07-29 UI 迭代):列表(运维)在前、画像维度配置在后 —— 复刻风控组
  // 「告警在前、规则在后」的相邻模式;配置不散落顶层,也不进基础配置(配置跟着机制走)。
  { key: 'user', label: '用户管理' },
  { key: 'game', label: '游戏管理' },
  { key: 'lottery', label: '六合彩' },
  // 2026-09-06 PO 定改名「交易管理」→「资金管理」。**只改 label,key 仍是 `txn`** ——
  // 内部名与产品名分离是有意的(先例:promoRule / 营销活动),换个产品名不该牵动
  // `nextOpenKeys` 的展开态、ProLayout 的分组 path,以及测试里写着的展开断言。
  { key: 'txn', label: '资金管理' },
  // 对账(2026-09-24,战役「对账优化」T4):「对账管理」从资金管理搬进来独立成组,
  // 新增「差错台」——两页都是 `recon.manage` 的落点,运营顺着"账对不对"这条线找,
  // 不再和充值订单 / 归集 / 提现规则混排。只挪位不加权限键。
  { key: 'recon', label: '对账' },
  { key: 'report', label: '统计报表' },
  { key: 'marketing', label: '营销管理' },
  // 代理管理(2026-09-06 PO 新建):推广返佣是独立业务线,从营销管理拆出来。
  { key: 'agent', label: '代理管理' },
  { key: 'risk', label: '风控管理' },
  { key: 'basic', label: '基础配置' },
  // 用户与权限(2026-09-15 PO 定):操作员账号与角色权限,从两侧菜单的一级平铺项收进来 ——
  // 管的是"谁能登进后台、能做什么",与上面 `user`(玩家用户管理)是两回事,不合并。
  { key: 'staff', label: '用户与权限' },
  // 运维相关(2026-09-15 PO 定,仅租户后台使用):服务状况/部署指南/审计日志三个诊断类页面。
  { key: 'ops', label: '运维相关' },
  // 审批管理(2026-09-22 PO 定):「审批待办」与「审批设置」原是两个一级平铺项,合并进一个分组。
  { key: 'approval', label: '审批管理' },
] as const;
export type MenuGroupKey = (typeof MENU_GROUPS)[number]['key'];

// Menu items and the permission required to see/enter each.
export interface MenuDef {
  path: string;
  label: string;
  perm: string;
  /** 除 `perm` 之外,持有其中**任一**也可见(2026-09-11 战役「六合彩修复」T14 · D-165)。
   *  先例:开奖管理页的准入是三种六合彩权限任一,而菜单原来只认一个 —— 只有录号 / 审核权的
   *  运营在侧栏里找不到自己要干活的那一页(L-99)。
   *  **加字段而不是把 `perm` 改成数组**:`perm` 被多个测试按单值读,改类型会连带一片不相关的测试。
   *  **判定只走 `canSeeMenu`**(外壳过滤与之后的顶栏待办条共用)—— 各处各写一遍
   *  「perm 或 anyPerms」,就又回到「两处各判一次、口径不同」那个形态。 */
  anyPerms?: string[];
  /** 归属的二级分组;不填 = 一级菜单项。
   *  **同一分组的条目必须在数组里连续** —— 渲染按数组顺序切分组,不连续会被切成两个
   *  同名子菜单(UI 上看是"菜单里有两个交易管理")。`test/permissions.test.ts` 钉住这条。 */
  group?: MenuGroupKey;
}

/** 这个菜单项认哪些权限(`perm` + `anyPerms`)。守卫拿它与页面的准入条件比对。 */
export function menuPerms(m: MenuDef): string[] {
  return [m.perm, ...(m.anyPerms ?? [])];
}

/** 菜单项对这组权限可见吗 —— 认的权限里持有任一即可见。 */
export function canSeeMenu(m: MenuDef, permissions: readonly string[]): boolean {
  return menuPerms(m).some((k) => permissions.includes(k));
}

// Platform backoffice (super operators): cross-tenant, channel management.
export const PLATFORM_MENUS: MenuDef[] = [
  { path: '/platform', label: '平台概览', perm: 'dashboard.view' },
  { path: '/platform/tenants', label: '租户管理', perm: 'tenants.manage' },
  // ── 游戏管理组(2026-08-27 用户拍板)────────────────────────────────────────
  // 「游戏目录」先拆成两页(分类是上线时配一次的 7 个,游戏库是每天翻的 2366 款),
  // 再收进一个二级分组 —— 平台菜单此前是**全平铺**的 15 项,拆完变 16 项,
  // 两个同源的入口散在里面读不出关系。
  // ⚠️ **同组条目必须在数组里连续**(见 MenuDef.group 的说明),这两行不许被别的项隔开。
  { path: '/platform/games', label: '游戏库', perm: 'tenants.manage', group: 'game' },
  { path: '/platform/game-categories', label: '分类管理', perm: 'tenants.manage', group: 'game' },
  // 游戏供应商接入(2026-09-04,task-06):三家的凭据 / 开关 / 测试连接。与游戏库同组 ——
  // 「这家为什么全部打不开」的答案在这一页,运营会顺着游戏库找过来。**紧跟分类管理放**(同组必须连续)。
  { path: '/platform/providers', label: '游戏供应商接入', perm: 'providers.manage', group: 'game' },
  // 用户与权限组(2026-09-15 PO 定):操作员管理与角色权限从一级平铺项收进来,
  // 与租户侧新开的同名组同一个 key,两侧读同一份 `MENU_GROUPS.staff`。
  { path: '/platform/operators', label: '操作员管理', perm: 'operators.manage', group: 'staff' },
  { path: '/platform/roles', label: '角色权限', perm: 'operators.manage', group: 'staff' },
  { path: '/platform/notifications', label: '通知租户', perm: 'tenants.manage' },
  { path: '/platform/reports', label: '全平台报表', perm: 'reports.view' },
  // 游戏方结算(2026-07-28):平台↔游戏方的商务数据(GGR/分成/应付),**只挂平台菜单** ——
  // TENANT_MENUS 不加即等于租户永远看不到;页面与接口另用 isPlatform 兜一道
  // (租户超管也有 reports.view,但 tenantId 非 null)。
  { path: '/platform/provider-settlement', label: '游戏方结算', perm: 'reports.view' },
  // 偿付能力总览(2026-09-01 盘点 F3):**平台自己的风险**,不是租户业务数据 ——
  // 租户对账页按隔离原则拒绝平台身份,于是此前平台对「哪个租户付不出钱」零感知,
  // 唯一出口是那个**可选**的告警 webhook。这一页不展示任何玩家级数据。
  { path: '/platform/solvency', label: '偿付能力', perm: 'tenants.manage' },
  { path: '/platform/tokens', label: '代币目录', perm: 'tenants.manage' },
  { path: '/platform/audit', label: '审计日志', perm: 'audit.view' },
  { path: '/platform/services', label: '服务状况', perm: 'dashboard.view' },
  { path: '/platform/deployment-guide', label: '部署指南', perm: 'tenants.manage' },
];

// Tenant backoffice (tenant operators): day-to-day operations, own tenant only.
export const TENANT_MENUS: MenuDef[] = [
  { path: '/admin', label: '概览', perm: 'dashboard.view' },
  // 菜单项叫**用户列表**(2026-09-06 PO 定)。改名的直接理由是**消重名** ——
  // 它所在的二级分组就叫「用户管理」,分组和第一项同名,运营看不出点进去是什么。
  { path: '/admin/users', label: '用户列表', perm: 'users.view', group: 'user' },
  { path: '/admin/user-profile', label: '画像维度配置', perm: 'settings.manage', group: 'user' },
  // 高级权重打分项(2026-09-14,PRD advanced-scoring):七项加权算客户分,分五档服务等级。
  // 与「画像维度配置」**刻意两套并存**(PO 定:新弄一个,现有的一个字不动)——
  // 画像回答「这个玩家长什么样」,本页回答「该给他什么服务」。
  { path: '/admin/user-scoring', label: '高级权重打分项', perm: 'settings.manage', group: 'user' },
  // VIP 会员(2026-09-06 PO 定,从营销管理搬来):它配的是**玩家等级与权益** ——
  // 对象是人不是一场活动,运营找它时问的是「这个玩家为什么是 V3」,所以跟着用户走。
  { path: '/admin/vip', label: 'VIP 会员', perm: 'settings.manage', group: 'user' },

  { path: '/admin/games', label: '游戏上架', perm: 'games.manage', group: 'game' },
  { path: '/admin/game-categories', label: '分类管理', perm: 'games.manage', group: 'game' },
  // 游戏注单(2026-09-06 PO 定,从交易管理搬来;2026-09-07 PO 改名,原叫「游戏记录」):
  // 逐局看的是**玩法**(哪一局、什么结果),
  // 与「钱怎么进出」不是一回事 —— 查一局异常时,上下架与返水比例就在同一组里。
  { path: '/admin/rounds', label: '游戏注单', perm: 'rounds.view', group: 'game' },
  // 场馆(2026-09-07 战役 T05,PRD `2026-09-07-rebate-venue-split` §3.2 / D-13):
  // 返水改按**场馆**定价 —— 场馆是费率表的行,一款游戏恰好落一行。它排在「游戏返水规则」
  // **之前**,与运营的做事顺序一致:先把游戏分好堆,才谈每一堆返多少。
  // 权限 `games.manage`(D-13),与游戏上架、分类管理同一把钥匙:场馆是「游戏怎么分堆」,
  // 和上架、分类同一个人管。**不新增权限键。**
  { path: '/admin/venues', label: '场馆', perm: 'games.manage', group: 'game' },
  // 返水规则(2026-09-07 战役 T04,PRD §3.7 / D-13):费率表本身 —— 行是场馆,
  // 列是 VIP 等级或该行自己的打码阶梯,每格显式,没有运行时兜底。
  // 权限 `settings.manage`:费率是运营的**经济决策**,与场馆那把 `games.manage`
  // (「游戏怎么分堆」,风控 + 产品)刻意是两把钥匙。菜单按权限过滤,同组两把钥匙
  // 不会出现「看得见点不开」。它排在「场馆」之后 —— 先把游戏分好堆,才谈每一堆返多少。
  { path: '/admin/rebate-rules', label: '返水规则', perm: 'settings.manage', group: 'game' },
  // 打码贡献(2026-09-07 战役 T09,PRD §3.4 / D-8):这笔投注按几成推进奖金的打码进度。
  // 行仍是场馆表,与返水费率同一组行。权限 `games.manage` —— 与游戏目录的有效投注系数
  // 同一把钥匙:决定「哪款游戏能推进奖金打码」的是管游戏、管风控的人。
  // 它排在「返水规则」之后、「生效值总览」之前,与三个旋钮的上下游顺序一致。
  { path: '/admin/wager-rules', label: '打码贡献', perm: 'games.manage', group: 'game' },
  // 生效值总览(**第三次改名**,2026-09-08 战役 T12 · 裁决 D-24 第三次到期;
  // 前两个名字「游戏打码返水规则」「打码与经验」以及上一个「经验比例」都已退役)。
  // 这次是最后一次:PRD D-3 取消了「经验比例」这个旋钮(成长值改按有效投注系数算),
  // 于是五层继承链上**一个还在被读的旋钮都没有了**,这一页只剩一张只读的生效值总览。
  //
  // ⚠️ **名字刻意不叫任何一个旋钮,改叫它的职责。** 前三个名字每一个都是「当时页面上
  // 那个旋钮的名字」——旋钮一搬走,名字当场过期,三次都是这么死的(D-24 记了两次到期
  // 提醒仍然挡不住第三次)。叫「总览」的话,将来再搬走什么它仍然成立。
  // 留旧名的后果是运营点进来找经验比例、改一个已经没人读的值,而页面显示「已保存」。
  // 地址 `/admin/game-plane` **不动**(对外资产:书签、部署指南 href、拆页纪律第 3 条)。
  { path: '/admin/game-plane', label: '生效值总览', perm: 'settings.manage', group: 'game' },

  // 六合彩(2026-09-15 PO 定:分组挪到「游戏管理」下方,不并进游戏管理里 —— 六合彩是
  // 独立玩法线,自成一组,只是排位紧跟游戏管理,方便运营顺着"游戏怎么管"往下找)。
  //
  // (2026-07-31 批 4 拆页)原「香港六合彩」1 页 6 Tab 拆成两项:
  // 「开奖管理」= 每天的运维(建期/录号/审核),沿用 /admin/lottery 这个短地址
  //(它是对外资产:部署指南、菜单、旧书签都指着它,高频页不该换地址);
  // 「六合彩配置」= 上线配一次的东西(彩种/赔率/限额)。敞口与统计并入注单页(2026-09-14 又拆成两个独立页,见下)。
  //
  // (2026-09-11 战役「六合彩修复」T14 再拆,D-164 / D-165)「开奖管理」一页两个 Tab 拆成两项:
  // 「期次管理」开新地址,放建期 / 本期赔率 / 开盘 / 封盘 / 作废 / 冲正 —— 只给 `lottery.manage`;
  // 「开奖管理」**保留原地址与名字**,只放录入 / 审核 —— 三种六合彩权限任一可见,
  // 与它页面的准入(`src/app/admin/lottery/page.tsx` 三选一)同一组键,`test/lotteryAdminSplit.test.ts` 钉着两边相等。
  // 期次管理排在前面:先建期、后开奖,与运营做事的顺序一致。
  { path: '/admin/lottery-draws', label: '期次管理', perm: 'lottery.manage', group: 'lottery' },
  { path: '/admin/lottery', label: '开奖管理', perm: 'lottery.manage', anyPerms: ['lottery.enter', 'lottery.review'], group: 'lottery' },
  { path: '/admin/lottery-bets', label: '六合彩注单', perm: 'lottery.manage', group: 'lottery' },
  // (2026-09-14 PO 定)敞口看板与数据报表原来收在注单页顶部的折叠区里,拆成两个独立菜单,注单页只放注单。
  // 两页读的都是 `/api/admin/lottery/reports`,权限与接口同为 lottery.manage。
  { path: '/admin/lottery-exposure', label: '盘中敞口看板', perm: 'lottery.manage', group: 'lottery' },
  { path: '/admin/lottery-reports', label: '期次数据报表', perm: 'lottery.manage', group: 'lottery' },
  { path: '/admin/lottery-config', label: '六合彩配置', perm: 'lottery.manage', group: 'lottery' },

  // 资金管理(2026-09-06 PO 定,原名「交易管理」):这一组早已不止「交易记录」——
  // 充值审核、对账、归集、提现规则、资金托管都在里面,组名按内容而不是按第一项起。
  // 组内顺序 = **运维在前、配置在后**(复刻风控组「告警 → 规则」的模式):
  // 排查时先看单子,改规则才往下走。
  // ⚠️ 分组 key 仍是 `txn` —— 内部名与产品名分离是有意的(先例:promoRule / 营销活动),
  // 改一个产品名不该牵动 `nextOpenKeys` 的展开态与 ProLayout 的分组 path。
  //
  // ⚠️ **勘误(2026-09-22 PO 定)**:「提现审核」已搬进「审批管理」分组(见下方 `group: 'approval'`
  // 那一段)——它本来就是 `withdrawal.approve` 这个统一审批动作的落点页(与「调整用户余额」挂在
  // `/admin/users` 同一种模式:业务页自己收「提交/直接处理」,`/admin/approvals` 收「审批闸打开后
  // 待我审的那些」),放进「审批管理」比留在这里更贴它的真实身份。**这一组现在只剩「充值」这一种审核。**
  { path: '/admin/transactions', label: '交易记录', perm: 'transactions.view', group: 'txn' },
  // 会员账变(PRD 2026-10-03-member-funds-and-ledger §3.2):按会员看余额的每一笔变动,带变动前后余额。
  // 紧挨「交易记录」—— 客户问「会员账变记录在哪」时第一眼找的就是这一组。复用「查看交易」,不造新键。
  { path: '/admin/member-ledger', label: '会员账变', perm: 'transactions.view', group: 'txn' },
  { path: '/admin/deposits', label: '充值订单', perm: 'deposits.view', group: 'txn' },
  // 资金归集页(PRD 2026-09-02-sweep-ops-page,用户拍板独立菜单页):按链待归集 +
  // 验真处置(全站唯一落点)+ 历次归集记录。复用 recon.manage —— 同资金核对域,不造新键。
  { path: '/admin/sweep', label: '资金归集', perm: 'recon.manage', group: 'txn' },
  // 提现规则 / 资金托管(2026-09-06 PO 定,从基础配置搬来):它们配的都是**钱怎么进出**
  // (出款限额与手续费 · 收款 xpub、启用链、出款密钥),与「品牌名和时区」不是一类东西。
  // ⚠️ **提现审核本身已经搬进「审批管理」分组**(2026-09-22),这条规则仍留在资金管理里 ——
  // 它配的是限额闸门,与充值订单 / 对账 / 归集同属「资金核对与管控」这条线,不随审核页一起搬。
  { path: '/admin/withdrawal-rules', label: '提现规则', perm: 'settings.manage', group: 'txn' },
  // 提现地址黑名单(2026-09-22 PO 拍板,从「提现规则」页拆出独立页):那一节
  // (`BlockedAddressesSection`)本就自成一体——自己的接口、增删立即生效,不受
  // 「保存提现规则」管辖,拆页只是换个挂载页面,组件与接口一个字没改。
  // 紧跟在「提现规则」后面放,同一权限 `settings.manage`——运营顺着"提现怎么管"往下找。
  { path: '/admin/withdrawal-blacklist', label: '提现地址黑名单', perm: 'settings.manage', group: 'txn' },
  // 资金托管从「系统配置」的 Tab 提为独立页(2026-07-31 批 4):**动钱的配置不该藏在 Tab 里** ——
  // 这一页配的是收款 xpub、启用链、出款密钥,配错的后果是收不到钱或钱追不回来。
  { path: '/admin/custody', label: '资金托管', perm: 'settings.manage', group: 'txn' },

  // 对账(2026-09-24,战役「对账优化」T4,从资金管理组搬出独立成组)。
  // 「对账管理」原地址原权限只挪组;「差错台」是本单新增——运营在这里认领 / 处置对不上的那几笔。
  // 2026-09-29(T18):原路径改放**对账总览**(PRD §5.1 T1 页),菜单名随之改;权限键 `recon.manage` 与它的
  // 显示名「对账管理」(上方权限表,那是另一回事)都不动,图标不变。
  { path: '/admin/reconciliation', label: '对账总览', perm: 'recon.manage', group: 'recon' },
  // 资金监控(T2,PRD §5.1;战役「对账优化」T29):实时读数 —— 卡单三线 · 各链扫描与落后 ·
  // 签名器心跳 · 燃料水位 · 外部净头寸。从「对账管理」页顶部搬走(不复制),排在它之后、
  // 差错台之前(页面地图 T1 → T2 → T5 同一顺序)。
  { path: '/admin/reconciliation/monitor', label: '资金监控', perm: 'recon.manage', group: 'recon' },
  { path: '/admin/reconciliation/exceptions', label: '差错台', perm: 'recon.manage', group: 'recon' },
  // 加密渠道对账(T9a,PRD §5.1 T3 页):每条链每天充值 / 提现 / 归集 / 地址余额与冻结的最新一轮结论。
  // 排在差错台之后、法币渠道对账之前(PRD 页序 T3 在 T4 前),沿用 recon.manage,不造新键。
  { path: '/admin/reconciliation/crypto', label: '加密渠道对账', perm: 'recon.manage', group: 'recon' },
  // 法币渠道对账(T11a,PRD §5.3 T4 页):通道能力与盲区 + 流水文件核对(导入与批次从「对账管理」搬来)。
  // 排在差错台之后,沿用 recon.manage,不造新键。
  { path: '/admin/reconciliation/fiat', label: '法币渠道对账', perm: 'recon.manage', group: 'recon' },
  // 资金安全(T28,PRD §5.1 T6 页):付不付得出钱 · 账本自洽吗 · 账实相符吗 —— 偿付(读快照,与平台偿付页同一份)·
  // 账本四类明细 · 单据↔凭证闭合 · 资产端账实相符。接走旧「对账管理」页的偿付与账本卡。
  // 排在法币渠道对账之后、资金追踪之前(PRD 页序 T5 → T6 → T9),沿用 recon.manage,不造新键。
  { path: '/admin/reconciliation/safety', label: '资金安全', perm: 'recon.manage', group: 'recon' },
  // 资金追踪(T19a,PRD §5.1 T9 页):按哈希 / 订单号 / 玩家 / 地址把一笔钱串成时间线,只读。
  // 权限 `deposits.view`(PO 定,D-598)—— 给客服查「钱到哪一步了」;只有这个键的人在「对账」组里只看到这一项。
  { path: '/admin/reconciliation/trace', label: '资金追踪', perm: 'deposits.view', group: 'recon' },
  // 余额调节(T15 第③段,PRD §4.8 · T10 页):每个通道每天「账上应有 ⇔ 实际有」的调节表,只读(T22 以后往里加日终确认)。
  // 排在资金追踪之后(PRD 页序 T9 → T10),沿用 recon.manage,不造新键。
  { path: '/admin/reconciliation/close', label: '余额调节', perm: 'recon.manage', group: 'recon' },

  { path: '/admin/reports', label: '报表分析', perm: 'reports.view', group: 'report' },
  // 游戏报表(2026-10-05,PRD game-report,客户问题 6):按场馆 → 子游戏看 RTP 与抽佣率。名字用客户原话。
  { path: '/admin/game-report', label: '游戏报表', perm: 'reports.view', group: 'report' },
  { path: '/admin/analytics', label: '行为数据', perm: 'analytics.view', group: 'report' },

  // 营销管理:**每个机制与它自己的配置相邻**(活动↔预算),
  // 而不是"运维页一堆、配置页一堆" —— 运营改一个机制时要看的两个页面就在一起。
  // L3 规则引擎:编辑与激活统一 marketing.manage(审批已删,见上)。
  // 菜单名叫**营销活动**(2026-07-25):「规则」是引擎内部的说法,运营脑子里
  // 「首充 100% 送」是一个活动。代码层仍叫 promoRule —— 内部名与产品名分离是有意的,
  // 改产品名不该牵动 schema。
  { path: '/admin/promo-rules', label: '营销活动', perm: 'marketing.manage', group: 'marketing' },
  { path: '/admin/reward-budgets', label: '营销预算', perm: 'settings.manage', group: 'marketing' },
  // 奖金发放记录:**运维**动作(看历史 + 取消进行中的奖金),与"配规则"不是一回事。
  // 活动审核(批 3,2026-09-18):要人工审核才发的活动奖励排队的地方。**排在活动与预算之后、
  // 奖金记录之前** —— 它是「钱发出去之前」的那一步,而奖金记录是「已经发出去」的。
  // ⚠️ 它**不是第二套审批面**:这里点「批准发放」只是提交,最终批准仍在「审批待办」页。
  { path: '/admin/promo-applications', label: '活动审核', perm: 'marketing.manage', group: 'marketing' },
  { path: '/admin/bonus-grants', label: '奖金发放记录', perm: 'marketing.manage', group: 'marketing' },
  { path: '/admin/checkin', label: '每日签到', perm: 'settings.manage', group: 'marketing' },
  // 营销小游戏(2026-09-19,PRD 2026-09-19-minigames-wheel-chohan §3.6):开关与数据同页。
  // 权限照「每日签到」:同在营销分组、同样是决定收不收钱的开关。
  { path: '/admin/minigames', label: '小游戏', perm: 'settings.manage', group: 'marketing' },
  { path: '/admin/banners', label: 'Banner 配置', perm: 'marketing.manage', group: 'marketing' },

  // 代理管理(2026-09-06 PO 新建分组):推广返佣是一条**独立业务线**(谁带来了谁、
  // 佣金怎么算、怎么结),此前寄居在营销管理里,与"发一场活动"混在一起读不出关系。
  // 仍按「机制 ↔ 它自己的配置相邻」排:先看返佣数据,再改返佣设置。
  { path: '/admin/referrals', label: '推广返佣', perm: 'referrals.view', group: 'agent' },
  { path: '/admin/referral-settings', label: '返佣设置', perm: 'settings.manage', group: 'agent' },

  // 风控管理:告警(运维)在前、规则(配置)在后 —— 排查时先看告警,改阈值才进规则。
  { path: '/admin/risk', label: '风控告警', perm: 'risk.view', group: 'risk' },
  // 风控策略(2026-09-21,战役「风控与审计整改」T41):**只读总览**,按业务流程列出各道关卡此刻开着还是关着。
  // 放在「告警」与「规则」之间:先看告警,再看全貌,要改才进具体的规则页 —— 「看 → 报警 → 拒绝」的顺序不变
  // (总览是看,排在两个配置页之前)。权限与「风控规则」同一把:能看配置的人才看得到配置总览,不新增权限。
  { path: '/admin/risk-policy', label: '风控策略', perm: 'settings.manage', group: 'risk' },
  { path: '/admin/risk-rules', label: '风控规则', perm: 'settings.manage', group: 'risk' },
  // 报警线(风控规则)之后是拒绝线(资金限额)—— 顺序是「看 → 报警 → 拒绝」,
  // 与运营处理一件事的顺序一致。2026-08-31 从「系统配置」的一个 Tab 提上来。
  { path: '/admin/limits', label: '资金限额', perm: 'settings.manage', group: 'risk' },

  // 基础配置:没有自然业务归属的站点级设置。
  // 「系统配置」只留**基础设置**(2026-07-25 拆出六项业务配置,2026-09-06 又把提现规则与
  // 资金托管并进资金管理)—— 剩下的都是与某条业务线无关的站点级东西。
  // AI 供应商(LLM 管道批,2026-08-02):**独立页而不是「系统配置」的一个 Tab**。
  // PRD 原文写的是加一个 Tab,但批 4 已经把 Tabs 容器整个删掉了(「只剩一个页签的
  // 页签栏是纯噪音」),而且定过一条规矩:一块完整的业务配置就该有自己的入口。
  // AI 供应商正是这样一块 —— 它有自己的密钥、限额、用量账,与"品牌名和时区"不是一类东西。
  { path: '/admin/llm', label: 'AI 供应商', perm: 'settings.manage', group: 'basic' },
  // AI 客服(2026-08-10):同样按「一块完整的业务配置就该有自己的入口」拆出来。
  // 紧挨 AI 供应商放 —— 两者都是"接一个外部 AI 服务进来",运营找的时候在同一片区域。
  { path: '/admin/support', label: 'AI 客服', perm: 'settings.manage', group: 'basic' },
  // 手机「演示」面板(2026-09-23,PRD 2026-09-23-mobile-demo-panel §3.4):一个开关 + 两个演示账号。
  // 站点级、与任何一条业务线无关 → 基础配置;独立页而不是「系统配置」的一格(一块完整配置自己的入口)。
  { path: '/admin/demo-mode', label: '演示模式', perm: 'settings.manage', group: 'basic' },
  { path: '/admin/config', label: '系统配置', perm: 'settings.manage', group: 'basic' },

  // 审批待办:**只在租户菜单**。平台不参与租户的审批(2026-08-02 用户拍板
  // 「平台不能代批,只能租户自己批」)—— 所以这里与别的功能相反:守卫要钉的是
  // 「平台侧没有这个入口」,而不是「两张菜单表都要有」。
  { path: '/admin/approvals', label: '审批待办', perm: 'approvals.review', group: 'approval' },
  // 提现审核(2026-09-22 PO 定,从「资金管理」搬来):它是 `withdrawal.approve` 这个统一审批
  // 动作**发生的地方**——审批闸关着时运营在这页直接通过/拒绝,闸开着时这页提交、真正的批准
  // 走「审批待办」。放进同一个分组,运营才看得出这两页管的是同一件事的两个环节,而不是两条
  // 互不相干的线。**权限仍是 `withdrawals.view`,不改**——搬分组不改动这一页自己的准入。
  { path: '/admin/withdrawals', label: '提现审核', perm: 'withdrawals.view', group: 'approval' },
  // 审批设置(2026-09-22 从「审批待办」拆出,PO 拍板):待办列表与总开关 / 各类人数的配置面
  // 原来挤在同一页,一张告警条 + 一张设置卡压在待办下面。拆页仍照 `/admin/referrals` +
  // `/admin/referral-settings`(列表页 + 它自己的设置页,平铺同级、不嵌套)同一套命名与组织方式 ——
  // `/admin/lottery-draws` 那次拆页是"把一个功能整个搬到新地址",这次是"把配置面从列表页里
  // 拆出去"，与 referral-settings 是同一种拆法。**权限沿用 `approvals.review`**,不新造权限点
  // (与待办同一把钥匙;编辑仍受接口自己的 `settings.manage` 把关,见 config 路由)。
  //
  // ⚠️ **勘误(2026-09-22 当天,PO 追加)**:上面说的"平铺同级、不嵌套"仍然是路由地址层面的事实
  // (两个地址仍是互不嵌套的平级路由),但**侧栏菜单**这一层现在收进了同一个二级分组「审批管理」
  // (`group: 'approval'`)——两页刚拆完就分散成侧栏两个一级项,运营从「审批待办」想不到旁边
  // 还有一页「审批设置」。referrals/referral-settings 至今**没有**分组,这里与它不再是同一种拆法。
  { path: '/admin/approval-settings', label: '审批设置', perm: 'approvals.review', group: 'approval' },
  { path: '/admin/notifications', label: '消息中心', perm: 'notifications.manage' },

  // 用户与权限(2026-09-15 PO 新建分组):操作员账号与角色权限从一级平铺项收进来 ——
  // 管的是"谁能登进后台、能做什么",与平台菜单的同名同 key 分组对齐。
  { path: '/admin/operators', label: '操作员管理', perm: 'operators.manage', group: 'staff' },
  { path: '/admin/roles', label: '角色权限', perm: 'operators.manage', group: 'staff' },

  // 运维相关(2026-09-15 PO 新建分组):审计/服务状况/部署指南都是"排查与诊断"用的页面,
  // 与上面"怎么运营业务"的分组不是一类,收在最后一组。
  { path: '/admin/audit', label: '审计日志', perm: 'audit.view', group: 'ops' },
  { path: '/admin/services', label: '服务状况', perm: 'dashboard.view', group: 'ops' },
  { path: '/admin/deployment-guide', label: '部署指南', perm: 'settings.manage', group: 'ops' },
];

/**
 * **平台专属权限**:租户侧(含租户超管)永远拿不到、也授不出去的键。
 *
 * 2026-09-04 从 `TENANT_SCOPE_PERMISSIONS` 那一行的 `filter((k) => k !== 'tenants.manage')` 抽出来
 * (供应商接入面 task-06,裁决 D-02):那种写法**硬编码只排除一个键**,而租户超管自动拥有全部租户作用域权限 ——
 * 新增第二个平台专属键而不改那一行,后果是**每个租户超管自动获得配置三家供应商密钥的权限**,
 * 不报错,还会在他们的菜单里多出一项。现在两处消费方(下面的派生、`adminSession.hasPermission`)
 * 都从这个集合判,**不许再写第二个 `filter(k => k !== ...)`**(`test/providerConsole.test.ts` 钉住)。
 */
export const PLATFORM_ONLY_PERMISSIONS: readonly string[] = ['tenants.manage', 'providers.manage', 'providers.void'];
const PLATFORM_ONLY_SET = new Set(PLATFORM_ONLY_PERMISSIONS);

/** 这个键是不是平台专属(租户侧永远没有)。`adminSession.hasPermission` 与授予边界都用它。 */
export function isPlatformOnlyPermission(key: string): boolean {
  return PLATFORM_ONLY_SET.has(key);
}

// Tenant-scope permissions (everything a tenant operator can be granted —
// excludes the platform-only keys, see PLATFORM_ONLY_PERMISSIONS).
//
// ⚠️ 这是个**自动纳入**的列表:新加一条权限就会立刻进这里,进而
//   ① 被动态计算的租户「超级管理员」系统角色持有;② 进入「运营管理员」模板。
// 分权靠**建一个权限子集角色**(如只给 marketing.manage 的执行角色),而不是靠某条
// 权限自身稀缺 —— 「运营管理员」按定义就是全权限,挖洞出来才是意外。
// **平台专属的键是唯一的例外**,它们从 `PLATFORM_ONLY_PERMISSIONS` 派生排除,不在这里点名。
export const TENANT_SCOPE_PERMISSIONS = ALL_PERMISSION_KEYS.filter((k) => !isPlatformOnlyPermission(k));

/**
 * ── 授予边界(2026-09-01 盘点 #3)────────────────────────────────────────────
 *
 * 此前可授予集合只看「这一侧的上界」(平台 `ALL_PERMISSION_KEYS` / 租户
 * `TENANT_SCOPE_PERMISSIONS`),**不看授予者自己有什么**。后果是:持有
 * `operators.manage` 的人可以建一个含 `users.adjust`(发钱)+ `approvals.review`(审批)
 * 的角色,再建两个账号挂上去,自己提交、自己那个号批准 —— 四眼审批的意义没了
 * (自批已被 `approvalSpec.approvalGate` 挡住,所以要两个号,而建号也归这个权限管)。
 *
 * 判定抽在这里(**纯层、无 IO**)是有意的:`operatorPermissions` 住在 `adminSession.ts`,
 * 那个文件引了 `server-only`,测试文件 import 它会整个中止(纪律 ②ᶜ)。
 * 所以这几个函数**收「授予者的权限数组」而不是 operator 对象**,IO 留在调用方。
 *
 * 口径是**严格**的(2026-09-01 用户拍板):给不出自己没有的,且**比自己大的角色整个不给编辑**。
 * 不走「增量」(允许编辑、只增删自己持有的、原有超出项保留)—— 那要按字段做差分,
 * 而"改名字"和"改权限"在同一个表单里,复杂度与出错面都上一个台阶。
 */

/** 这一侧的权限上界。平台可给平台专属键,租户不能。 */
export function permissionCeiling(isPlatform: boolean): string[] {
  return isPlatform ? ALL_PERMISSION_KEYS : TENANT_SCOPE_PERMISSIONS;
}

/** 授予者**实际给得出**的权限 = 他自己持有的 ∩ 这一侧上界。界面按它渲染,接口按它校验。 */
export function grantablePermissions(granterPerms: readonly string[], isPlatform: boolean): string[] {
  const held = new Set(granterPerms);
  return permissionCeiling(isPlatform).filter((k) => held.has(k));
}

/**
 * 请求里**超出**授予者能力的部分。空数组 = 没有越权。
 *
 * 调用方拿到非空就**报错**,不要静默过滤 —— 静默过滤是本项目 C-03 那类
 * 「提交成功但值被吃掉」;而且 `roles/[id]` 的防锁死检查读的是过滤后的数组,
 * 被悄悄滤掉的 `approvals.review` 会让它按错误的人数计算。
 *
 * ⚠️ **先减掉「已经不存在的权限键」再判越权(2026-09-22)**——`requested` 常常是
 * `AdminRole.permissions` 这个存量数组,而那个键的集合只在**建角色那一刻**写死过一次快照,
 * 此后权限目录改过名 / 删过键都不会回来同步它(锁定角色如「超级管理员」连编辑入口都没有)。
 * 一个已经从 `PERMISSIONS` 里删掉的键(如已下线的 `promo.activate` / `users.resetPassword`)**不可能再被任何人持有**
 * ——连平台超管的 `ALL_PERMISSION_KEYS` 都不包含它了,把它算进「越权」的后果是**任何人都批不动**
 * 这个角色,包括真正的全权限超管(实撞:2026-07-24 当天建的租户超管角色至今卡着这个死键,
 * 拦住了"超级管理员"角色本身的指派)。只有仍在活目录里的键才谈得上"你有没有"。
 */
export function excessPermissions(
  requested: readonly string[],
  granterPerms: readonly string[],
  isPlatform: boolean,
): string[] {
  const ok = new Set(grantablePermissions(granterPerms, isPlatform));
  const live = new Set(ALL_PERMISSION_KEYS);
  return [...new Set(requested)].filter((k) => live.has(k) && !ok.has(k));
}

/**
 * 这个角色能不能被这个授予者编辑(**严格口径**)。
 *
 * 角色里只要有一条他给不出的权限,就整个不给编辑 —— 包括只改名字。
 * 理由:改名和改权限在同一个表单里,而编辑表单会**全量回填**该角色现有权限,
 * 于是"只改名字"也会连带提交越权项。与其做字段差分,不如在入口就说清楚。
 */
export function roleEditableBy(
  rolePerms: readonly string[],
  granterPerms: readonly string[],
  isPlatform: boolean,
): { ok: boolean; blocking: string[] } {
  const blocking = excessPermissions(rolePerms, granterPerms, isPlatform);
  return { ok: blocking.length === 0, blocking };
}

/** 权限键 → 运营看得懂的名字。报错要说「调整用户余额」,不是 `users.adjust`。 */
export function permissionLabel(key: string): string {
  return PERMISSIONS.find((p) => p.key === key)?.label ?? key;
}

/**
 * 把一串权限键写成人能读的一句话。**最多列 3 个,其余折成「等 N 项」。**
 *
 * 2026-09-01 实机撞到:把「运营管理员」(全权)指派给别人被拒时,报错原文列了
 * **26 个权限名** —— 那不是"透出原因",那是一堵墙,运营读不完也记不住。
 * 而他真正需要知道的只有两件:被挡住了 · 大概是因为哪一类权限。
 */
export function permissionSummary(keys: readonly string[], max = 3): string {
  const names = keys.map(permissionLabel);
  if (names.length <= max) return names.join('、');
  return `${names.slice(0, max).join('、')} 等 ${names.length} 项`;
}

// Built-in role templates offered when creating roles / seeding.
export const DEFAULT_ROLE_TEMPLATES: { name: string; permissions: string[] }[] = [
  { name: '运营管理员', permissions: TENANT_SCOPE_PERMISSIONS },
  {
    name: '财务',
    permissions: ['dashboard.view', 'withdrawals.view', 'withdrawals.review', 'transactions.view', 'deposits.view', 'deposits.review', 'recon.manage', 'reports.view', 'approvals.review'],
  },
  {
    name: '风控',
    permissions: ['dashboard.view', 'risk.view', 'risk.resolve', 'users.view', 'audit.view'],
  },
  {
    name: '客服',
    // `deposits.view`(2026-09-29 PO 定,D-598):客服用「资金追踪」页查玩家的钱到哪一步了。
    // 只影响**之后新建**的租户 / 角色;已有租户的「客服」角色要运营在角色管理里手动勾(见 handover-deployment.md)。
    // `deposits.reportMissing`(2026-09-29 PO 定 B,D-606):客服在资金追踪页代玩家建单。同上,已有租户要手动勾。
    permissions: ['dashboard.view', 'users.view', 'transactions.view', 'rounds.view', 'referrals.view', 'deposits.view', 'deposits.reportMissing'],
  },
  {
    name: '营销',
    permissions: ['dashboard.view', 'marketing.manage', 'users.view', 'reports.view'],
  },
];


/**
 * 侧栏选中项:在 `paths` 里挑与当前 `pathname` 匹配的那一条,**取最长前缀**。
 *
 * 抽成纯函数(2026-07-25)是因为路径之间会**互相成为前缀**:`/admin/risk` 是
 * `/admin/risk-rules` 的前缀,若按"第一个匹配"就会在风控规则页高亮风控告警。
 * 最长前缀解决它,但这条正确性只有真的拿每个路径跑一遍才知道 —— 留在组件里就跑不了。
 *
 * `/admin` 特判:它是所有后台路径的前缀,只在**精确相等**时才算命中。
 */
export function selectMenuPath(paths: string[], pathname: string): string | undefined {
  return paths
    .filter((k) => (k === '/admin' ? pathname === '/admin' : pathname === k || pathname.startsWith(`${k}/`)))
    .sort((a, b) => b.length - a.length)[0];
}


/**
 * 侧栏展开态的下一步。
 *
 * **写成纯函数是因为这里踩过一个"点了没反应"的坑**(2026-07-25):原实现把「当前页所在
 * 分组默认展开」写成每次渲染都推导的值 ——
 *     const openList = activeGroup ? [...openKeys, `group:${activeGroup}`] : openKeys
 * 用户点收起 → `onOpenChange` 把它从 openKeys 拿掉 → 下一次渲染又被加回去。结果是
 * **只要当前页在某个分组里,那个分组就永远收不起来**,而且完全没有报错。
 *
 * 正确的语义是:「默认展开」是**导航发生时的一次性初始化**,不是每帧都成立的不变量。
 * 所以判据是 `navChanged` —— 只有换页时才补,之后用户说了算。
 */
export function nextOpenKeys(args: {
  openKeys: string[];
  activeGroup?: string;
  /** 本次渲染是否由「切到了另一个页面」引起。false = 用户自己在开合分组。 */
  navChanged: boolean;
}): string[] {
  const { openKeys, activeGroup, navChanged } = args;
  if (!navChanged || !activeGroup) return openKeys;
  const key = `group:${activeGroup}`;
  return openKeys.includes(key) ? openKeys : [...openKeys, key];
}
