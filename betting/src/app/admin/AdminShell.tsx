'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { ADMIN_PRIMARY, ADMIN_SHELL } from './AdminProviders';
import { useAdminTime } from '@/components/admin/adminTime';
import { ProLayout } from '@ant-design/pro-components';
import type { MenuDataItem } from '@ant-design/pro-components';
import { Avatar, Dropdown, Tag, Badge } from 'antd';
import {
  DashboardOutlined, TeamOutlined, BankOutlined, SwapOutlined, PlayCircleOutlined, SmileOutlined,
  BarChartOutlined, SafetyOutlined, GiftOutlined, FileSearchOutlined, SettingOutlined, StarOutlined,
  ApartmentOutlined, LogoutOutlined, UserOutlined, IdcardOutlined, TrophyOutlined, AppstoreOutlined, KeyOutlined,
  WalletOutlined, ReconciliationOutlined, BellOutlined, RocketOutlined, ReadOutlined, ExperimentOutlined, ToolOutlined, MobileOutlined,
  CalendarOutlined, ShareAltOutlined, RadarChartOutlined, AuditOutlined, SolutionOutlined, CheckSquareOutlined,
  HeartOutlined, PictureOutlined, PercentageOutlined, ProfileOutlined, RobotOutlined,
  CustomerServiceOutlined, FunnelPlotOutlined, AccountBookOutlined,
  StopOutlined,
  FundOutlined,
  GoldOutlined,
  MergeCellsOutlined,
  ApiOutlined,
  ClockCircleOutlined,
  PartitionOutlined, GroupOutlined, TableOutlined, SafetyCertificateOutlined, PropertySafetyOutlined, PieChartOutlined,
  ScheduleOutlined, HeatMapOutlined, AreaChartOutlined, EyeOutlined, CreditCardOutlined, BlockOutlined, NodeIndexOutlined, CalculatorOutlined,
} from '@ant-design/icons';
import { ADMIN_PREFIX, loginPathOf, pageKeyOf } from '@/lib/adminSides';
import { INBOX_CHANGED_EVENT } from '@/lib/adminInboxSpec';
// 文案从**纯模块**取(零 IO):首页「待你处理」与这里说的是同一句话。
// 读侧 `lotteryTodo.ts` 的闭包一路连到 prisma,客户端组件不许引它(`clientBundleSafety`)。
import { lotteryNoLiveLabel } from '@/lib/lotteryTodoSpec';
import { MENU_GROUPS, PLATFORM_MENUS, TENANT_MENUS, canSeeMenu, nextOpenKeys, selectMenuPath, type MenuDef, type MenuGroupKey } from '@/lib/permissions';

/**
 * **后台外壳 = Ant Design ProLayout**(2026-09-06 用户拍板,推翻此前的 antd 裸 `Layout` 手搭)。
 *
 * 结构与成熟后台对标:深色顶栏(品牌 · **常驻待办条** · 时区 · 账号)+ 深色两级侧栏 + 浅色内容区。
 * 三条口径,改它之前先读:
 * ① **菜单树仍然只有一份事实源**(`permissions.ts` 的 `*_MENUS` + `MENU_GROUPS`),
 *    这里只把它翻译成 ProLayout 的 `route`,**不许**在外壳里另写一张菜单;
 * ② **展开 / 选中都是受控的**:选中走 `selectMenuPath`(路径互为前缀时的正确性只有它管),
 *    展开走 `nextOpenKeys`(它钉着「用户收起后不得被覆盖」那个用户报过的 bug)——
 *    ProLayout 自己那套 autoClose 不用;
 * ③ **待办条只取数、不算口径**:每个数字来自该功能自己的读侧接口,与列表页的条数同源。
 *    角标与页面对不上,比没有角标更糟。
 * 多标签页(打开过的页面横排切换)**明确不做**(用户 2026-09-06 定):后台是服务端渲染,
 * 页面切走即卸载,做「保活」要绕过框架;「跳转式标签」价值不大,先不上。
 */

// Menu path -> icon.
const ICONS: Record<string, React.ReactNode> = {
  '/': <DashboardOutlined />,
  '/operators': <IdcardOutlined />,
  '/users': <TeamOutlined />,
  '/user-profile': <RadarChartOutlined />,
  '/user-scoring': <StarOutlined />,
  '/withdrawals': <BankOutlined />,
  '/transactions': <SwapOutlined />,
  '/member-ledger': <AccountBookOutlined />,
  '/deposits': <WalletOutlined />,
  '/reconciliation': <ReconciliationOutlined />,
  // 资金监控(T29):与「对账管理」区分开 —— 那一页是查历史结论,这一页是看实时状态,
  // 用「监看」这个图标语义(与差错台的 SolutionOutlined、对账管理的 ReconciliationOutlined 都不同)。
  '/reconciliation/monitor': <EyeOutlined />,
  // 资金归集(PRD sweep-ops-page):散在充值地址上的钱汇进国库 —— merge 语义
  '/sweep': <MergeCellsOutlined />,
  // 偿付能力总览(平台侧,2026-09-01 盘点 F3)——与对账管理同源,复用同一个图标语义
  '/solvency': <FundOutlined />,
  '/tokens': <GoldOutlined />,
  '/notifications': <BellOutlined />,
  '/rounds': <PlayCircleOutlined />,
  '/reports': <BarChartOutlined />,
  '/game-report': <PieChartOutlined />,
  '/analytics': <FunnelPlotOutlined />,           // 这一页的主视图就是漏斗
  '/provider-settlement': <AccountBookOutlined />, // 平台↔游戏方的对账单与应付
  '/risk': <SafetyOutlined />,
  '/referrals': <GiftOutlined />,
  '/promo-rules': <ExperimentOutlined />,
  // 活动审核(批 3)。**与「审批待办」不同的图标** —— 它们是两个不同的页,
  // 同一个图标会让运营在侧栏里分不清自己点的是哪一个。
  '/promo-applications': <SolutionOutlined />,
  '/banners': <PictureOutlined />,
  '/approvals': <AuditOutlined />,
  // 审批设置(2026-09-22 从审批待办拆出):用 SettingOutlined(与 /config、/lottery-config 同语义),
  // 与紧邻的 /approvals(AuditOutlined)区分开 —— 两项相邻,同一个图标会看起来像重复入口。
  '/approval-settings': <SettingOutlined />,
  '/audit': <FileSearchOutlined />,
  '/config': <SettingOutlined />,
  '/game-plane': <PercentageOutlined />,
  // 场馆(2026-09-07 战役 T05):费率表的**行** —— 一款游戏恰好落一行。
  // 用「分组」这个图标语义,与按百分比定价的那两页区分开:
  // 这一页决定「怎么分堆」,「返水规则」决定「每堆返多少」。
  '/venues': <GroupOutlined />,
  // 返水规则(2026-09-07 战役 T04):场馆 × 等级 / 阶梯的费率表 —— 一张网格,
  // 用「表格」这个图标语义,与 `/game-plane` 那个百分比号分开
  // (同一个图标会让侧栏两项看起来像重复入口)。
  '/rebate-rules': <TableOutlined />,
  // 打码贡献(2026-09-07 战役 T09):打码是**风控的闸**,所以用盾牌语义,
  // 与同组那三页(分组 / 表格 / 百分比)一眼分得开 —— 同一个图标会让侧栏看起来像重复入口。
  '/wager-rules': <SafetyCertificateOutlined />,
  // 期次管理(2026-09-11 战役「六合彩修复」T14 从开奖管理拆出):排期 / 开盘 / 封盘 —— 用「日程」语义,
  // 与开奖管理的奖杯分开(同一个图标会让侧栏两项看起来像重复入口)。
  '/lottery-draws': <ScheduleOutlined />,
  '/lottery': <TrophyOutlined />,
  '/lottery-bets': <ProfileOutlined />,
  // 盘中敞口看板 / 期次数据报表(2026-09-14 从注单页拆出):热力图与面积图两个语义,
  // 不用侧栏里已经出现过的 BarChart / Fund(同一个图标会让侧栏两项看起来像重复入口)。
  '/lottery-exposure': <HeatMapOutlined />,
  '/lottery-reports': <AreaChartOutlined />,
  '/lottery-config': <SettingOutlined />,
  '/custody': <WalletOutlined />,
  '/llm': <RobotOutlined />,
  '/support': <CustomerServiceOutlined />,
  // 演示模式:浮钮只在手机上出现,用手机图标说清「管的是手机那一颗演示按钮」
  '/demo-mode': <MobileOutlined />,
  '/roles': <TeamOutlined />,
  '/services': <HeartOutlined />,
  '/deployment-guide': <ReadOutlined />,
  '/tenants': <ApartmentOutlined />,
  '/games': <AppstoreOutlined />,
  // 分类管理(2026-08-27 从游戏目录拆出)。用 AppstoreOutlined 与「游戏库」区分开 ——
  // 同一个图标会让侧栏两项看起来像重复入口。
  '/game-categories': <ProfileOutlined />,
  // 游戏供应商接入(2026-09-04,task-06):接口 / 凭据 / 连接 —— 用「接口」这个图标语义
  '/providers': <ApiOutlined />,
  '/bonus-grants': <GiftOutlined />,
  '/vip': <TrophyOutlined />,
  '/checkin': <CalendarOutlined />,
  // 营销小游戏:注单页已用 PlayCircleOutlined,这里换一个,免得侧栏两项像重复入口。
  '/minigames': <SmileOutlined />,
  '/withdrawal-rules': <BankOutlined />,
  // 提现地址黑名单(2026-09-22,从「提现规则」拆出):复用「资金限额」同一个 StopOutlined
  // (「越线即拒绝」同一语义)——两者不同组(txn / risk),不会被读成同一分组里的重复入口。
  '/withdrawal-blacklist': <StopOutlined />,
  // 风控策略(2026-09-21 T41):只读总览 —— 「看」的语义用眼睛,与同组的盾牌(告警 / 规则)和禁止(限额)区分开。
  '/risk-policy': <EyeOutlined />,
  '/risk-rules': <SafetyOutlined />,
  // 资金限额:用 StopOutlined 表达「越线即拒绝」,与风控规则的 SafetyOutlined(防护/报警)区分开 ——
  // 同一个图标会让侧栏两项看起来是重复入口。
  '/limits': <StopOutlined />,
  '/referral-settings': <ShareAltOutlined />,
  '/reward-budgets': <PercentageOutlined />,
  // 差错台(2026-09-24,T4):与「对账管理」(ReconciliationOutlined)同组相邻,
  // 用 SolutionOutlined 表达"处置/了结" —— 两项不撞同一个图标。
  '/reconciliation/exceptions': <SolutionOutlined />,
  // 法币渠道对账(T11a):银行 / 支付渠道那一侧的对账 —— 用银行卡语义,与同组三项(对账管理 / 资金监控 / 差错台)都不撞。
  '/reconciliation/fiat': <CreditCardOutlined />,
  // 加密渠道对账(T9a):链上那一侧的对账 —— 用区块语义,与同组四项(对账管理 / 资金监控 / 差错台 / 法币渠道对账)都不撞。
  '/reconciliation/crypto': <BlockOutlined />,
  // 资金追踪(T19a):把一笔钱的各环节串成一条线 —— 用「节点串联」语义,与同组其余五项都不撞。
  '/reconciliation/trace': <NodeIndexOutlined />,
  // 余额调节(T15 第③段):每通道每天「应有 ⇔ 实有」逐项加减调平 —— 用计算器语义,与同组其余六项都不撞。
  '/reconciliation/close': <CalculatorOutlined />,
  // 资金安全(T28):付不付得出钱 · 账本自洽 · 账实相符 —— 用「资产 + 盾牌」语义,与同组其余八项
  // 以及风控组的 SafetyOutlined、打码规则的 SafetyCertificateOutlined 都不撞。
  '/reconciliation/safety': <PropertySafetyOutlined />,
};

/** 二级分组的图标。分组本身不是页面,所以 key 走 MENU_GROUPS 的 key 而不是路径。 */
const GROUP_ICONS: Record<MenuGroupKey, React.ReactNode> = {
  user: <TeamOutlined />,
  game: <AppstoreOutlined />,
  txn: <SwapOutlined />,
  // 对账(2026-09-24 新组,从 txn 搬出):与叶子项「对账管理」同一个图标语义
  // (与 `staff` 组复用 `/operators` 的 IdcardOutlined 同一条先例,分组是父节点、
  // 子项不会与它同屏做兄弟,不会被读成重复入口)。
  recon: <ReconciliationOutlined />,
  report: <BarChartOutlined />,
  marketing: <GiftOutlined />,
  // 代理管理(2026-09-06 新组):用「层级/派生」这个图标语义表达推荐关系树。
  // 不复用叶子项「返佣设置」的 ShareAltOutlined —— 分组与它自己的子项同图标,
  // 侧栏上看像同一个入口出现了两次。
  agent: <PartitionOutlined />,
  risk: <SafetyOutlined />,
  lottery: <TrophyOutlined />,
  basic: <SettingOutlined />,
  // 用户与权限(2026-09-15 新组):与叶子项「操作员管理」同一个图标语义 ——
  // 与 `game` 组复用 `/games` 的 AppstoreOutlined 同一个先例,分组是父节点、
  // 子项不会与它同屏做兄弟,不会被读成重复入口。
  staff: <IdcardOutlined />,
  // 运维相关(2026-09-15 新组):用「工具」语义表达"排查与诊断",与组内三项各自的
  // 图标(FileSearchOutlined / HeartOutlined / ReadOutlined)都不同。
  ops: <ToolOutlined />,
  // 审批管理(2026-09-22 新组):不复用组内叶子项的图标(待办 AuditOutlined / 设置
  // SettingOutlined),否则分组与子项同图标,侧栏上看像同一个入口出现了两次
  // (与 `staff` 组同一条先例)。
  approval: <CheckSquareOutlined />,
};

interface Props {
  email: string;
  isPlatform: boolean; // platform backoffice (no tenant) vs a tenant backoffice
  isSuper: boolean;    // has all permissions within its scope (badge only)
  tenantName: string;
  permissions: string[];
  children: React.ReactNode;
}

/** 分组在 ProLayout 里也要有 path,但**不能带冒号**(路径匹配按 path-to-regexp 解析,
 *  `group:txn` 里的冒号会被当成参数段,选中态会乱);所以 key 与 path 分开:
 *  key 保持 `group:xxx`(`nextOpenKeys` 的口径),path 只是一个不会被访问的占位。 */
const groupKey = (g: MenuGroupKey) => `group:${g}`;

export function AdminShell({ email, isPlatform, isSuper, tenantName, permissions, children }: Props) {
  const T = useAdminTime();
  const router = useRouter();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [openKeys, setOpenKeys] = useState<string[]>([]);
  /** 上一次「自动展开」是为哪个页面做的。用来区分**换页**(该补默认展开)与
   *  **用户自己开合分组**(不该覆盖他的操作)—— 见 nextOpenKeys 的说明。 */
  const [autoOpenedFor, setAutoOpenedFor] = useState<string | null>(null);

  // Platform operators get the platform menu; tenant operators get the tenant
  // menu. Either way, only items the operator's permissions allow are shown
  // (a super operator already holds all permissions in its scope).
  const menuSet = isPlatform ? PLATFORM_MENUS : TENANT_MENUS;
  // 判定走 `canSeeMenu`(`perm` 或 `anyPerms` 任一命中):开奖管理这类「几种角色任一可进」的页,
  // 菜单要与页面准入同一组键(2026-09-11 T14 · D-165);别在这里另写一遍 `includes(m.perm)`。
  const visible = menuSet.filter((m) => canSeeMenu(m, permissions));

  /** 顶栏待办条某一项的可见条件 = **它那个菜单项的可见条件**。
   *  直接问 `visible`(上面已按 `canSeeMenu` 过滤过),所以「顶栏看得到」永远等于
   *  「侧栏看得到」等于「页面进得去」—— 在这里另写一遍权限表达式,就又回到
   *  「列一个点进去会被弹回来的待办」那个形态(admin-design)。
   *  平台侧用的是 `PLATFORM_MENUS`,租户页的路径压根不在里面,所以自动为 false。 */
  const canSeePage = (path: string) => visible.some((m) => m.path === path);

  // ── 待办计数(顶栏待办条 + 侧栏角标共用同一份 state)────────────────────────
  // 三条规矩:① 只在有权限时取;② 60 秒一刷,**依赖里不放 `pathname`**(放着的话每切一页
  // 都会重发请求并重建定时器 —— 角标是提醒不是实时看板);③ 取不到就当 0,不打断页面。
  /** 待我审的条数。只在租户侧且有权限时取 —— 平台不参与审批。 */
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [settlementTodo, setSettlementTodo] = useState(0);
  /** 提现待审核条数(2026-09-06 随待办条加)。口径 = 提现审核页默认筛选(PENDING)的总数。 */
  const [pendingWithdrawals, setPendingWithdrawals] = useState(0);
  const canApprove = !isPlatform && permissions.includes('approvals.review');
  useEffect(() => {
    if (!canApprove) return;
    let alive = true;
    const pull = async () => {
      try {
        const r = await fetch('/api/admin/approvals/pending-count');
        const j = await r.json();
        if (alive && j?.ok) setPendingApprovals(j.data.count ?? 0);
      } catch { /* 角标取不到就不显示,不打断页面 */ }
    };
    void pull();
    const t = setInterval(pull, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [canApprove]);

  // 游戏方结算的待办角标(2026-08-07)。同一个理由:拉取中断 / 对方超期未定版 /
  // 冻结违约未处置 / 已签核挂太久没付款 —— 这些信号原来**只画在结算页顶部**,
  // 而没有人有理由主动打开那一页。计数口径在 `settlementAttention`(纯函数),
  // 这里只取数,**绝不在角标里重算**(角标与页面对不上比没有角标更糟)。
  const canSettle = isPlatform && permissions.includes('reports.view');
  useEffect(() => {
    if (!canSettle) return;
    let alive = true;
    const pull = async () => {
      try {
        const r = await fetch('/api/admin/provider-settlement/attention');
        const j = await r.json();
        if (alive && j?.ok) setSettlementTodo(j.data.count ?? 0);
      } catch { /* 取不到就不显示,不打断页面 */ }
    };
    void pull();
    const t = setInterval(pull, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [canSettle]);

  const canViewWithdrawals = !isPlatform && permissions.includes('withdrawals.view');
  useEffect(() => {
    if (!canViewWithdrawals) return;
    let alive = true;
    const pull = async () => {
      try {
        const r = await fetch('/api/admin/withdrawals/pending-count');
        const j = await r.json();
        if (alive && j?.ok) setPendingWithdrawals(j.data.count ?? 0);
      } catch { /* 取不到就不显示,不打断页面 */ }
    };
    void pull();
    const t = setInterval(pull, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [canViewWithdrawals]);

  // ── 风控待处理(2026-09-18 战役「风控与审计整改」T04)─────────────────────────
  // 风控告警原来只画在告警页里,而没有人有理由主动打开那一页(本机最老一条待处理挂了 55 天)。
  // 口径 = 告警页标签角标那一份(`countOpenRiskFlags`,读口里直接调,不另写 where)。
  // 可见条件问菜单(`canSeePage`):有 `risk.view` 的**租户**操作员才有;平台侧的菜单表里
  // 没有 `/admin/risk`,所以自动为 false(决定 8:风控告警将收成租户专属)。
  /** 待处理的风控告警条数。 */
  const [openRiskFlags, setOpenRiskFlags] = useState(0);
  const canSeeRisk = canSeePage('/admin/risk');
  useEffect(() => {
    if (!canSeeRisk) return;
    let alive = true;
    const pull = async () => {
      try {
        const r = await fetch('/api/admin/risk/open-count');
        const j = await r.json();
        if (alive && j?.ok) setOpenRiskFlags(j.data.count ?? 0);
      } catch { /* 取不到就不显示,不打断页面 */ }
    };
    void pull();
    const t = setInterval(pull, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [canSeeRisk]);

  // ── 未读通知(2026-09-21 TW3,走查 #13)────────────────────────────────────────
  // 发给**这个账号**的通知(锁号 / 新设备提醒、审批结果、风控与通道提醒、平台通知)原来只躺在
  // 消息中心的一个页签里,没有任何主动提示 —— 而且那一页要发信权限才进得去,收件人常常没有。
  // 现在每个租户操作员(**不看权限键**)头像上有红点、头像菜单里有「我的通知」;平台侧没有收件箱,整块不生效。
  // (顶栏待办条里刻意没有这一项,理由见下面 `TODOS` 里的注释。)
  // 口径 = 「我的通知」页里那个 `unread`(同一个 `countUnreadForOperator`,读口 `?countOnly=1` 只回条数)。
  // 标已读后页面派发 `INBOX_CHANGED_EVENT`,这里当场重取,不等下一轮 60 秒轮询。
  /** 未读的通知条数。 */
  const [unreadInbox, setUnreadInbox] = useState(0);
  const canSeeInbox = !isPlatform;
  useEffect(() => {
    if (!canSeeInbox) return;
    let alive = true;
    const pull = async () => {
      try {
        const r = await fetch('/api/admin/notifications?countOnly=1');
        const j = await r.json();
        if (alive && j?.ok) setUnreadInbox(j.data.unread ?? 0);
      } catch { /* 取不到就不显示,不打断页面 */ }
    };
    void pull();
    const t = setInterval(pull, 60_000);
    window.addEventListener(INBOX_CHANGED_EVENT, pull);
    return () => { alive = false; clearInterval(t); window.removeEventListener(INBOX_CHANGED_EVENT, pull); };
  }, [canSeeInbox]);

  // ── 六合彩两项(2026-09-11 T05 · D-153 / D-168)────────────────────────────
  // 封盘之后系统不会再自己动:录号是纯人工动作,没人录就一直停着、玩家的投注款一直冻着;
  // 「一期在售的都没有」= 彩票实际停售。两件事原来都只能在首页看到(或压根没有信号)。
  // **一个读口拉两项**:它们必须是同一时刻的事实,拆成两个读口会出现「一项刷了另一项没刷」。
  /** 待录号 / 待审核的期数。落点 = 开奖管理。 */
  const [lotteryPending, setLotteryPending] = useState(0);
  /** 「当前无在售期」是「有 / 没有」不是件数 —— 用 1 / 0 表达(为 0 不渲染,与现有项一致)。 */
  const [lotteryNoLive, setLotteryNoLive] = useState(0);
  /** 停售时手里攒着的草稿数,只进第二项的文案。 */
  const [lotteryDrafts, setLotteryDrafts] = useState(0);
  const canSeeLotteryBoard = canSeePage('/admin/lottery');
  const canSeeLotteryDraws = canSeePage('/admin/lottery-draws');
  const wantsLotteryTodo = canSeeLotteryBoard || canSeeLotteryDraws;
  useEffect(() => {
    if (!wantsLotteryTodo) return;
    let alive = true;
    const pull = async () => {
      try {
        const r = await fetch('/api/admin/lottery/todo-count');
        const j = await r.json();
        if (!alive || !j?.ok) return;
        setLotteryPending(j.data.pending ?? 0);
        setLotteryNoLive(j.data.noLive ?? 0);
        setLotteryDrafts(j.data.drafts ?? 0);
      } catch { /* 取不到就不显示,不打断页面 */ }
    };
    void pull();
    const t = setInterval(pull, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [wantsLotteryTodo]);

  // 外壳两侧共用,所以「回哪儿」必须按**自己这一侧**算。写死 `/admin/...` 的话:
  //  · 登出 → 平台运营被送到**租户登录页**,而那个页面按设计不认他的账号(PRD §3.2),
  //    他只会以为自己密码错了;
  //  · 账号安全 → 平台运营点进去被准入闸弹回首页,看起来像「这个按钮坏了」。
  const side = isPlatform ? 'platform' : 'tenant';
  const prefix = ADMIN_PREFIX[side];

  // 审批待办的角标。**没有角标的待办列表等于没有待办** —— 运营不会主动去点一个
  // 看不出有没有事的菜单项。数字来自各功能自己的读侧接口,不在这里重算口径。
  const BADGES: Record<string, number> = {
    '/approvals': pendingApprovals,
    '/provider-settlement': settlementTodo,
    '/withdrawals': pendingWithdrawals,
    // 风控告警:待处理条数,与顶栏「风控待处理」同一份 state。
    '/risk': openRiskFlags,
    // 开奖管理:待录号 / 待审核的**期数**,与顶栏第一项同一份 state。
    '/lottery': lotteryPending,
    // ⚠️ **期次管理刻意不挂角标**:它那一项是「有 / 没有在售期」,角标上那个 ① 会被读成
    //    「有 1 期待处理」—— 一个会被读错的角标比没有角标更糟。那条信息留在顶栏,
    //    顶栏那一行带着完整的一句话(「六合彩当前无在售期」),读不错。
  };

  // ── 顶栏常驻待办条(2026-09-06)────────────────────────────────────────────
  // 与侧栏角标读**同一份 state**,所以两处永远同数。只列这个人**有权限看**的项:
  // 列一个他点进去会被弹回来的待办,比不列更糟。
  const TODOS: Array<{ key: string; label: string; icon: React.ReactNode; count: number; path: string; show: boolean }> = [
    { key: 'withdrawals', label: '提现待审核', icon: <BankOutlined />, count: pendingWithdrawals, path: `${prefix}/withdrawals`, show: canViewWithdrawals },
    { key: 'approvals', label: '待我审批', icon: <AuditOutlined />, count: pendingApprovals, path: `${prefix}/approvals`, show: canApprove },
    { key: 'settlement', label: '游戏方结算', icon: <AccountBookOutlined />, count: settlementTodo, path: `${prefix}/provider-settlement`, show: canSettle },
    // 风控待处理(2026-09-18 T04)与下面六合彩两项一样**没事不出现**,理由只有宽度那一条(它是件数,「0」读得通):
    // 1350 宽实测,租户侧常驻两项 + 本项之后,六合彩两项同时出现就会把右侧账号区挤出屏外
    // (无草稿 39px、带「N 期草稿」171px);常驻一个灰 0 等于在它不需要的时候也白占 131px。
    // 实测记录见 docs/campaigns/2026-09-18-风控与审计整改/verify/t04/。
    { key: 'risk', label: '风控待处理', icon: <SafetyOutlined />, count: openRiskFlags, path: `${prefix}/risk`, show: canSeeRisk && openRiskFlags > 0 },
    // ⚠️ **这里刻意没有「未读通知」一项**(2026-09-21 TW3):未读只画在头像红点与头像菜单里。
    // 1350 宽下实测(`docs/campaigns/2026-09-18-风控与审计整改/verify/tw3/宽度实测.md`):加上这一项(约 118px)后,
    // 原来放得下的「风控待处理 + 六合彩待录号 / 无在售期」两种组合分别超出 39 / 28px,最坏组合里头像本身被挤到屏外
    // (头像下拉是「我的通知」与红点的落点,它出屏 = 这个能力对那个人消失)。任务单预先写好的退路就是「放不下就只留红点与菜单项」。
    // 要加回来,先照那份记录重量一遍,并把守卫 `test/adminInboxUnread.test.ts` ②h 改成新的事实。
    // 六合彩两项的落点不同,**可见条件也不同**:录号 / 审核在开奖管理(三种权限任一),
    // 建期在期次管理(只有 `lottery.manage` 进得去,D-168)。别把两项的 show 合成一个。
    //
    // ⚠️ 这两项**没事就不出现**(`count > 0` 进了 show),与提现 / 审批 / 结算三项不同 —— 那三项挂着
    // `showZero`,没事时常驻一个灰色的 0。两条理由:① 第二项的文案是一句话不是件数,
    // 「六合彩当前无在售期 0」自相矛盾;② 这一行**不许写 overflow**(见下方 headerContentRender),
    // 再常驻两项会把它顶到放不下 —— 而放不下的表现是撑高顶栏或盖住右侧,不是滚动条。
    // 没顺手把那三项也改掉:那是它们的既有行为,不在本单范围。
    { key: 'lottery', label: '六合彩待录号 / 待审核', icon: <TrophyOutlined />, count: lotteryPending, path: `${prefix}/lottery`, show: canSeeLotteryBoard && lotteryPending > 0 },
    { key: 'lottery-no-live', label: lotteryNoLiveLabel(lotteryDrafts), icon: <ScheduleOutlined />, count: lotteryNoLive, path: `${prefix}/lottery-draws`, show: canSeeLotteryDraws && lotteryNoLive > 0 },
  ];

  // ── 悬停即预取(2026-08-27)──────────────────────────────────────────────
  // 菜单是 `router.push` 跳转(下面 `menuItemRender`),**不是 `<Link>`** —— 所以 Next 的
  // 自动预取从来没有发生过:每次点击都要从零开始等服务端。
  // `router.prefetch` 补上这一段。**挂在悬停上,不是挂在挂载上**:
  //   · 挂载即预取 = 每次进后台都发 30+ 个请求(菜单项就有这么多),把省下的又赔回去;
  //   · 悬停到点击通常有 100~300ms,足够把那一份取回来,而没悬停的菜单项一分钱不花。
  // 预取取的是**到 `loading.tsx` 那层边界为止**的壳(动态路由的默认行为),
  // 所以它便宜 —— 这也是为什么骨架屏和预取要一起做:少了骨架,预取几乎取不到东西。
  // dev 下 `prefetch` 是 no-op(Next 的设计),只有生产构建看得到效果。
  const prefetched = useRef(new Set<string>());
  const warm = (path: string) => {
    if (prefetched.current.has(path)) return;   // 同一项悬停多次只取一次
    prefetched.current.add(path);
    try { router.prefetch(path); } catch { /* 预取失败不该影响点击 */ }
  };

  // 菜单树:按数组顺序切分组(2026-07-25),而不是先分组再拼 —— 后者会让菜单顺序
  // 由 MENU_GROUPS 与 TENANT_MENUS 两处共同决定,改一处就会和另一处打架。
  // 数组顺序 = 菜单顺序,单一事实源;代价是同组条目必须连续,由单测钉住。
  const leaf = (m: MenuDef): MenuDataItem => ({ path: m.path, key: m.path, name: m.label, icon: ICONS[pageKeyOf(m.path)] });
  const routes: MenuDataItem[] = [];
  for (const m of visible) {
    const g = m.group;
    if (!g) { routes.push(leaf(m)); continue; }
    const last = routes[routes.length - 1];
    if (last?.key === groupKey(g) && last.children) { last.children.push(leaf(m)); continue; }
    routes.push({
      key: groupKey(g), path: `${prefix}/_group/${g}`, icon: GROUP_ICONS[g],
      name: MENU_GROUPS.find((x) => x.key === g)!.label,
      children: [leaf(m)],
    });
  }

  // 选中判定抽在 permissions.ts(纯函数,可单测)—— 路径之间会互相成为前缀
  // (`/admin/risk` 是 `/admin/risk-rules` 的前缀),这条正确性只有拿每个路径跑一遍才知道。
  const selected = selectMenuPath(visible.map((m) => m.path), pathname);
  // 当前页所在的分组默认展开 —— 否则刷新后看不出自己在哪个二级目录里。
  const activeGroup = visible.find((m) => m.path === selected)?.group;
  // 换页时补一次默认展开。**渲染期直接 setState 是 React 官方的「随 props 变化调整
  // state」模式**(有 `autoOpenedFor !== selected` 这道闸,不会循环),它比 useEffect
  // 好在没有首帧闪烁 —— 但关键是**只在换页时补**,否则用户的收起动作会被下一帧覆盖。
  const navKey = selected ?? '';
  if (autoOpenedFor !== navKey) {
    setAutoOpenedFor(navKey);
    setOpenKeys((k) => nextOpenKeys({ openKeys: k, activeGroup, navChanged: true }));
  }

  async function logout() {
    await fetch('/api/admin/auth/logout', { method: 'POST' });
    router.push(loginPathOf(side));
    router.refresh();
  }

  const brand = isPlatform ? '平台后台' : tenantName;

  return (
    <>
    {/* 滚动条**始终占位**,加在 `html` 上 —— 实测滚动条就长在那儿(Content 根本不滚,
        第一版加在它上面完全没生效)。不加的话:数据少的页(用户管理 5 行、操作员 2 行)
        没有垂直滚动条、内容列 1094;数据多的页有滚动条、内容列 1079 ——
        **同一块屏幕上有的页宽有的页窄,差 15px**,而且换一页数据变多它自己就变了,
        没有任何东西会提示你。这是用户 2026-08-24 点名的第三条(「同一个屏幕上统一宽度」)。
        用 styled-jsx 的 global 而不是改 globals.css:**只在后台挂载时生效**,
        玩家端 25 个页面一个字节都不受影响。 */}
    <style jsx global>{`html { scrollbar-gutter: stable; }`}</style>
    <ProLayout
      layout="mix"
      // **关掉 ProLayout 的移动端模式**(2026-09-06 实机):它在服务端按桌面渲染、到浏览器发现
      // 窄屏就换成抽屉,两边 DOM 不同 = React 丢掉服务端 HTML 整棵重画(控制台 #418/#423,
      // 页面看起来完全正常)。后台按 1350 起算、不是移动端产品;窄屏下 ProLayout 仍会按
      // 断点把侧栏收成 64px 图标栏(那是挂载后的 effect,不参与水合),比旧外壳整个藏掉菜单强。
      disableMobile
      fixSiderbar
      fixedHeader
      siderWidth={224} // antd 默认 200 放不下「图标+缩进+四字分组名」,菜单文字默认态被截成「用…」(蓝图病③)
      title={brand}
      logo={<span style={{ display: 'inline-flex', width: 28, height: 28, borderRadius: 8, background: ADMIN_PRIMARY, color: '#fff', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 14 }}>{brand.slice(0, 1)}</span>}
      // 品牌区**不许换行**(2026-09-06 实机):窄屏下 ProLayout 把它挤到 64px,四个字逐字竖排。
      headerTitleRender={(logo, title) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>{logo}{title}</span>
      )}
      // 点品牌回本侧首页(两侧地址不同,按 side 算)。
      onMenuHeaderClick={() => router.push(prefix || '/')}
      collapsed={collapsed}
      onCollapse={setCollapsed}
      route={{ path: '/', routes }}
      location={{ pathname }}
      selectedKeys={selected ? [selected] : []}
      // 收起态下 ProLayout 用浮层展示子菜单,受控 openKeys 会和它打架 —— 只在展开态受控。
      {...(collapsed ? {} : { openKeys, onOpenChange: (k) => setOpenKeys(k || []) })}
      // 只有叶子会带真实路径;点分组标题只是展开/收起(由 openKeys 受控)。
      menuItemRender={(item, dom) => (
        // 整块 label 撑满菜单项,悬停到哪儿都能触发预取(只挂在文字上的话,
        // 鼠标从图标那一侧划过去就取不到 —— 而那正是最常见的移动轨迹)。
        <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}
          onMouseEnter={() => item.path && warm(item.path)}
          onClick={() => item.path && router.push(item.path)}>
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dom}</span>
          {(BADGES[pageKeyOf(item.path ?? '')] ?? 0) > 0 && !collapsed
            ? <Badge count={BADGES[pageKeyOf(item.path ?? '')]} size="small" />
            : null}
        </span>
      )}
      // 顶栏中段 = 待办条。**常驻**:运营不管在哪一页都看得到有几件事等着。
      headerContentRender={() => (
        // **不给这一行 overflow**(2026-09-06 实机):`overflowX:auto` 会连带把纵向也变成 auto,
        // 而角标比行高多出几像素,于是顶栏中段常驻一根竖着的滚动条(看起来像一条分隔线)。
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, height: '100%', minWidth: 0, paddingInlineStart: 8 }}>
          {TODOS.filter((t) => t.show).map((t) => (
            <a key={t.key} data-todo={t.key} onClick={() => router.push(t.path)} onMouseEnter={() => warm(t.path)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '0 12px', height: 36, borderRadius: 8, color: ADMIN_SHELL.text, whiteSpace: 'nowrap' }}>
              {t.icon}
              <span>{t.label}</span>
              <Badge count={t.count} showZero size="small" color={t.count > 0 ? ADMIN_PRIMARY : ADMIN_SHELL.hover} />
            </a>
          ))}
        </div>
      )}
      // 顶栏右侧 = 时区说明 + 账号菜单。
      avatarProps={false}
      actionsRender={() => [
        // **按哪个钟看时间,必须写在页面上**(ADR-42 规则 1)。全后台的时间单元格都按
        // 这个时区渲染;不标出来的话,运营与玩家/客服对同一笔单的时刻会各说各的,
        // 而两边都以为对方记错了。租户侧 = 该租户的结算时区,平台侧固定 UTC。
        <span key="tz" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: ADMIN_SHELL.textSecondary, whiteSpace: 'nowrap' }}>
          <ClockCircleOutlined /> 时间按 {T.tzLabel} 显示
        </span>,
        <Dropdown key="account" menu={{ items: [
          // 「我的账号安全」不挂权限:每个能登进后台的人都该管得了自己那一份两步验证。
          // 「我的通知」同样不挂权限,且**只在租户侧**(平台操作员没有收件箱)。有未读时菜单项带条数。
          ...(canSeeInbox ? [{
            key: 'inbox', icon: <BellOutlined />,
            label: unreadInbox > 0 ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>我的通知<Badge count={unreadInbox} size="small" /></span> : '我的通知',
            onClick: () => router.push(`${ADMIN_PREFIX[side]}/inbox`),
          }] : []),
          { key: 'security', icon: <SafetyOutlined />, label: '账号安全', onClick: () => router.push(`${ADMIN_PREFIX[side]}/security`) },
          // 「修改密码」同样不挂权限。它必须有入口:2026-08-27 之前后台**没有任何**
          // 自助改密的路(改密只能由别人代改,而那条路又禁止改自己),
          // 于是平台开户时设的那个初始口令永远换不掉。
          { key: 'password', icon: <KeyOutlined />, label: '修改密码', onClick: () => router.push(`${ADMIN_PREFIX[side]}/change-password`) },
          { type: 'divider' },
          { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', onClick: logout },
        ] }}>
          <span style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 8, color: ADMIN_SHELL.text }}>
            {/* 有未读才画红点(没有未读时什么都不画、不占位)。 */}
            {canSeeInbox && unreadInbox > 0
              ? <Badge dot><Avatar size="small" icon={<UserOutlined />} /></Badge>
              : <Avatar size="small" icon={<UserOutlined />} />}
            <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{email}</span>
            <Tag color={isSuper ? 'gold' : 'green'} style={{ marginInlineEnd: 0 }}>
              {isSuper ? '超级管理员' : '操作员'}
            </Tag>
          </span>
        </Dropdown>,
      ]}
      // 文档标题与面包屑由各页自己管(页面已有 `AdminPageHeader`),外壳不插手。
      pageTitleRender={false}
      breadcrumbRender={false}
      // 内容区边距**只在外壳给一次**(守卫钉着页面顶层容器不许自带内边距)。
      // 内容列不封顶(2026-08-24 用户定):大屏自动变宽,列多的表给横滚。
      contentStyle={{ padding: 16 }}
      token={{
        bgLayout: ADMIN_SHELL.bgLayout,
        header: {
          colorBgHeader: ADMIN_SHELL.bg,
          colorHeaderTitle: '#fff',
          colorTextRightActionsItem: ADMIN_SHELL.text,
          colorBgRightActionsItemHover: ADMIN_SHELL.hover,
          colorTextMenu: ADMIN_SHELL.text,
          colorTextMenuSecondary: ADMIN_SHELL.textSecondary,
          heightLayoutHeader: 52,
        },
        sider: {
          colorMenuBackground: ADMIN_SHELL.bg,
          colorTextMenu: ADMIN_SHELL.text,
          colorTextMenuTitle: '#fff',
          colorTextMenuSecondary: ADMIN_SHELL.textSecondary,
          colorTextMenuSelected: '#fff',
          colorTextSubMenuSelected: '#fff',
          colorTextMenuActive: '#fff',
          colorTextMenuItemHover: '#fff',
          colorBgMenuItemHover: ADMIN_SHELL.hover,
          colorBgMenuItemSelected: ADMIN_PRIMARY,
          colorMenuItemDivider: ADMIN_SHELL.hover,
          colorBgCollapsedButton: '#fff',
          colorTextCollapsedButton: ADMIN_SHELL.bg,
          colorTextCollapsedButtonHover: ADMIN_PRIMARY,
        },
      }}
    >
      {children}
    </ProLayout>
    </>
  );
}
