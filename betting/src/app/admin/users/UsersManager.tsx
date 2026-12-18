'use client';
import { ProFormSelect, ProFormText } from '@ant-design/pro-components';
import { queryPick, queryText } from '@/lib/adminQuerySpec';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useIsomorphicLayoutEffect } from '@/components/admin/isomorphicLayoutEffect';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';
import { TIER_SHORT, type Tier } from '@/lib/scoringSpec';
import { FUNDS_ROWS, type FundsColumn } from '@/lib/memberFundsSpec';
import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
// 画像口径的单一事实源(纯层,可进客户端 bundle):档位/状态的名称与解释只在字典里写一遍。
import { groupAmount, formatUsd, ACCOUNT_CURRENCY } from '@/lib/money';
import { USER_STATUS_OPTIONS } from '@/lib/adminUserListSpec';
import { LIFECYCLE_DICT, VALUE_BAND_DICT, LIFECYCLE_KEYS, type LifecycleKey, type ValueBand } from '@/lib/profileEngine';
import { Profile360Drawer, RISK_BAND_LABEL, RISK_BAND_COLOR, type RiskBand } from './Profile360Drawer';
import { AdminQueryFilter, AdminTable, AdminEmpty, AdminPageHeader, useAdminTime, StatusTag, userStatusKey, fundsHoldStatusKey, fmtUsd, useServerPage, serverPagination, applyPageParams, pageBeyondEnd, type ServerPageState } from '@/components/admin';
import { randomId } from '@/components/ui/randomId';

const { Title, Text } = Typography;

const VALUE_BAND_KEYS: ValueBand[] = ['S', 'A', 'B', 'C', 'none'];

// 资金七列(PRD 2026-10-04-user-list-funds §3.1):名字与顺序只来自 `FUNDS_ROWS`,每列一个金额档。
// 列表与用户详情的资金汇总读**同一个函数**算的数(`memberFundsColumns`),两处不可能对不上。
/** 接口经 BigInt 安全序列化后,分一律是字符串。 */
type FundsWire = { [K in keyof FundsColumn]: string };
type FundsState =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ok'; byUser: Record<string, { lifetime: FundsWire; today: FundsWire }> };
const FUNDS_HELP: Partial<Record<keyof FundsColumn, string>> = {
  withdrawalCents: '只算已完成的提现,按申请时间归日',
  rebateCreditedCents: '只算已领取到余额的;计提了还没领的在用户详情里看「返水待领取」',
  effectiveBetCents: '按「场馆」页的投注系数折算;没有归入任何场馆的游戏不计入',
  platformWinLossCents: '= 总投注 − 派彩,正数为平台赢',
};

interface Balance {
  currency: string;
  balance: string;
}
interface DepositAddr {
  family: string; // EVM (ETH/Arb/Arb Sepolia 共用) | TRON
  address: string;
}
interface AdminUser {
  country?: string | null;
  lastCountry?: string | null;
  id: string;
  username: string;
  telegram: string | null;
  displayName: string | null;
  /** 玩家编号(10 位)。**可能为 null** —— 存量账号在回填脚本跑过之前没有。 */
  playerNo: string | null;
  role: string;
  status: string;
  twoFactorEnabled: boolean;
  emailVerified: boolean;
  hasEmail: boolean;
  emailMasked: string | null;
  vip: string;
  riskScore: number;
  riskBand: RiskBand;
  /** 客户等级(生效档)。**null = 还没算过**,不是「待观察」—— 两者要说得出区别。 */
  customerTier: Tier | null;
  lifecycle: LifecycleKey;
  createdAt: string;
  /** 资金保护态(PRD §3.3)。`null` = 没挂;两个原因的解除方式不同,见状态标签注册表。 */
  fundsHoldReason: string | null;
  fundsHoldAt: string | null;
  fundsHoldBy: string | null;
  balances: Balance[];
  depositAddresses: DepositAddr[];
  /** 上级(推广邀请他的人)的展示名;`null` = 没有上级。 */
  referrerName: string | null;
  /**
   * 最后一次登录。**`null` 不等于"没登录过"** —— 注册本身就落一条基线行,
   * 所以实际含义几乎总是「登录记录已过保留期被清理」(租户可配,默认 180 天)。
   * `ip` 新行是完整 IP、存量行只有脱敏值(`203.0.113.*`),两种形态如实显示。
   */
  lastLogin: { ip: string | null; at: string; country: string | null } | null;
}

interface RiskProfile {
  score: number;
  band: RiskBand;
  factors: { key: string; label: string; points: number; detail: string }[];
  stats: {
    depositedUsd: number; withdrawnUsd: number; wageredUsd: number;
    openFlags: number; chargebacks: number; linkedAccounts: number;
    accountAgeDays: number;
  };
}

// 前端侧的「要不要二次确认」判据。**与 lib/adjustLimits.ts 的 needsNameConfirm 同一口径**
// (门槛 = 上限的一半,上限为 0 时用平台默认的一半兜底),但这里拿到的是用户正在输入的
// 字符串,先转分再判。两边口径漂了不会报错,只会让确认框在该出现时不出现 ——
// `test/adjustLimits.test.ts` 用同一组样例钉住两边。
const DEFAULT_CAP_CENTS = 100_000n; // 与 adjustLimits.ts 的平台默认保持一致
function needsNameConfirm(amountInput: string, capCents: bigint): boolean {
  const n = Number(String(amountInput).trim());
  if (!Number.isFinite(n) || n === 0) return false;
  const abs = BigInt(Math.round(Math.abs(n) * 100));
  const base = capCents === 0n ? DEFAULT_CAP_CENTS : capCents;
  return abs * 2n >= base;
}

export function UsersManager({ canAdjust, canManage, canViewLedger, maxPerTxCents, initialUsers, initialTotal }: {
  canAdjust: boolean; canManage: boolean; canViewLedger: boolean; maxPerTxCents: string;
  /**
   * **首屏用户列表,服务端直出**(2026-08-27)。有它就不再有「空表格闪一下再填上」——
   * 那一下是一整个网络往返:挂载 → useEffect → 打接口 → 回来。
   * 后续的搜索/筛选/刷新照旧走接口(用户主动触发,本来就该拿最新的)。
   */
  initialUsers: AdminUser[];
  /**
   * 命中筛选的**全量**人数(2026-09-09,A1-04)。首屏那一页的条数是 `initialUsers.length`,
   * 两者不是一回事 —— 拿页长当总数的话翻页器只有一页,而后面还有几万人。
   */
  initialTotal: number;
}) {
  const T = useAdminTime();
  // 上限以字符串跨服务端/客户端边界(BigInt 不能序列化),这里转回来算门槛。
  const capCents = BigInt(maxPerTxCents);
  const { message } = App.useApp();
  const [users, setUsers] = useState<AdminUser[]>(initialUsers);
  // 资金七列另取(PRD 2026-10-04 §3.2):列表先出来,这一页的资金随后填上。
  // 用请求序号丢掉过期的回包 —— 快速翻两页时,第一页的资金晚到会被画到第二页的行上。
  const [funds, setFunds] = useState<FundsState>({ status: 'loading' });
  const fundsSeq = useRef(0);
  const loadFunds = useCallback(async (rows: AdminUser[]) => {
    const seq = ++fundsSeq.current;
    if (rows.length === 0) { setFunds({ status: 'ok', byUser: {} }); return; }
    setFunds({ status: 'loading' });
    try {
      const j = await fetch(`/api/admin/users/funds?ids=${rows.map((u) => encodeURIComponent(u.id)).join(',')}`).then((r) => r.json());
      if (seq !== fundsSeq.current) return;
      if (!j.ok) throw new Error(j.error || '加载失败');
      setFunds({ status: 'ok', byUser: j.data.byUser });
    } catch (e) {
      if (seq !== fundsSeq.current) return;
      setFunds({ status: 'error', error: e instanceof Error ? e.message : '加载失败' });
    }
  }, []);
  useEffect(() => { void loadFunds(users); }, [users, loadFunds]);
  // ── 服务端分页(2026-09-09,A1-04)────────────────────────────────────────
  // 改之前:读侧 `take: 100` + 这里一个 20 条一页的**前端**翻页器 ——
  // 翻到第 5 页就到底,而"到底"看起来就是"全部就这些"。
  const { state: page, setState: setPage } = useServerPage({ total: initialTotal });
  // **默认页取自 ref,不取闭包**:`page` 不在 `load` 的依赖里(它的入参是筛选态),
  // 直接读闭包里的 `page` 会在筛选变化触发的那次取数里拿到旧页码。
  const pageRef = useRef(page); pageRef.current = page;
  const [q, setQ] = useState('');
  const [fltValueBand, setFltValueBand] = useState<ValueBand | undefined>();
  const [fltCustomerTier, setFltCustomerTier] = useState<string | undefined>();
  const [fltLifecycle, setFltLifecycle] = useState<LifecycleKey | undefined>();
  const [fltStatus, setFltStatus] = useState<string | undefined>();
  const [sortByChurn, setSortByChurn] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [adjustUser, setAdjustUser] = useState<AdminUser | null>(null);
  const [adjustSubmitting, setAdjustSubmitting] = useState(false);
  const [adjustForm] = Form.useForm<{ amount: string; reason: string; confirmName?: string }>();
  // **幂等钥匙**:弹窗打开时生成一次,提交失败重试**不变**(所以放 state 不放 submit 里),
  // 关闭重开才换新。改成每次提交生成 = 幂等直接失效,而且不会有任何报错。
  const [opRef, setOpRef] = useState('');
  const [adjustAmount, setAdjustAmount] = useState('');

  const [profileUser, setProfileUser] = useState<AdminUser | null>(null);
  const [profile, setProfile] = useState<RiskProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [p360User, setP360User] = useState<AdminUser | null>(null); // 用户 360 抽屉(价值列入口)
  // 批量打标签(B2 圈人链:按档筛 → 全选 → 打标 → 营销规则按标签定向)。权限由服务端把关(users.manage)。
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkTagOpen, setBulkTagOpen] = useState(false);
  const [bulkTag, setBulkTag] = useState<string>('');
  const [bulkTagBusy, setBulkTagBusy] = useState(false);
  const [tagOptions, setTagOptions] = useState<string[]>([]);
  /** 批量封禁/解封进行中的那一个(用来只给被点的那颗按钮上 loading)。 */
  const [bulkStatusBusy, setBulkStatusBusy] = useState<'ban' | 'unban' | null>(null);

  /** 换筛选/换搜索 = **清空勾选**再拉数据。
   *  不清的话:按 A 档勾了 2 人 → 改筛选去看 C 档 → 顶上仍显示「已选 2 人」→ 批量打标签
   *  打给了屏幕上看不见的那两个人。可逆,但会污染圈人标签,而运营看不出发生了什么。 */
  function applyFilters(query: string, vb?: ValueBand, lc?: LifecycleKey, st?: string, bc?: boolean, ct?: string) {
    setSelectedIds([]);
    // 换筛选条件要**回第一页**:不回的话会停在新条件下不存在的页码上,列表空着。
    // 页码要**显式传进 load**,不能只 setPage —— setState 是异步的,
    // 这一拍里 `pageRef.current` 还是旧页码(纪律:别拿还没落地的 state 算下一步)。
    const next = { ...pageRef.current, page: 1 };
    setPage(next);
    load(query, vb, lc, st, bc, next, ct);
  }

  async function submitBulkTag() {
    const tag = bulkTag.trim();
    if (!tag) { message.warning('请输入标签'); return; }
    setBulkTagBusy(true);
    try {
      const j = await fetch('/api/admin/users', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'bulkTag', userIds: selectedIds, tag }),
      }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '打标签失败');
      message.success(`已为 ${j.data.tagged} 人打上「${tag}」${j.data.capped ? `;${j.data.capped} 人标签已满未打` : ''}${j.data.skipped ? `;${j.data.skipped} 人已有该标签` : ''}`);
      setBulkTagOpen(false);
      setSelectedIds([]);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '打标签失败');
    } finally {
      setBulkTagBusy(false);
    }
  }

  /**
   * 批量封禁 / 解封(2026-09-06)。**不走审批闸** —— 依据见接口层那段注释与 PRD §3.6。
   *
   * 回执要把"跳过了几个"说出来:已经是目标状态的人不会被改动、也不写审计,
   * 而运营勾了 12 个却只看到"已封禁 9 人"时,必须当场知道另外 3 个发生了什么。
   */
  async function submitBulkStatus(kind: 'ban' | 'unban') {
    if (selectedIds.length === 0) return;
    setBulkStatusBusy(kind);
    try {
      const j = await fetch('/api/admin/users', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: kind === 'ban' ? 'bulkBan' : 'bulkUnban', userIds: selectedIds }),
      }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '操作失败');
      const verb = kind === 'ban' ? '封禁' : '解封';
      const was = kind === 'ban' ? '封禁' : '正常';
      message.success(`已${verb} ${j.data.changed} 人${j.data.skipped ? `;${j.data.skipped} 人本来就是${was}状态` : ''}`);
      // **勾选要清掉**:不清的话顶上仍显示「已选 12 人」,而其中一部分状态已经变了,
      // 再点一次解封会作用在一批和运营以为的不一样的人身上。
      setSelectedIds([]);
      await load(q, fltValueBand, fltLifecycle, fltStatus, sortByChurn, undefined, fltCustomerTier);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBulkStatusBusy(null);
    }
  }

  const openProfile = useCallback(async (u: AdminUser) => {
    setProfileUser(u);
    setProfile(null);
    setProfileLoading(true);
    try {
      const res = await fetch(`/api/admin/users/${u.id}/risk-profile`);
      const json = await res.json();
      if (json.ok) setProfile(json.data as RiskProfile);
    } finally {
      setProfileLoading(false);
    }
  }, []);

  // 上级筛选(2026-09-11,返佣盘点 #6)。放 ref 而不是再加一个位置参数:`load` 有十几个调用点
  // (封禁 / 调额 / 解绑之后都会重取),每处补一个参数必有一处漏 —— 漏了的形态是
  // 运营按上级筛着,点一次封禁,列表悄悄变回全部人。ref 让每次取数都带上当前的上级条件。
  const referrerRef = useRef('');
  const load = useCallback(
    async (query: string, valueBand?: ValueBand, lifecycle?: LifecycleKey, status?: string, byChurn?: boolean, pg?: ServerPageState, customerTier?: string) => {
      setLoading(true);
      try {
        const cur = pg ?? pageRef.current;
        const fetchPage = async (p: ServerPageState) => {
          const params = new URLSearchParams({ q: query });
          if (valueBand) params.set('valueBand', valueBand);
          if (customerTier) params.set('customerTier', customerTier);
          if (lifecycle) params.set('lifecycle', lifecycle);
          if (status) params.set('status', status);
          if (byChurn) params.set('sort', 'churn');
          if (referrerRef.current) params.set('referrer', referrerRef.current);
          applyPageParams(params, p);
          const res = await fetch(`/api/admin/users?${params}`);
          const json = await res.json();
          if (!json.ok) throw new Error(json.error || '加载失败');
          return json.data as { users: AdminUser[]; total?: number };
        };
        let data = await fetchPage(cur);
        // 封禁 / 解封(单个或批量)会让人离开「账号状态」筛选;恰好把末页清空时退到新的末页 ——
        // 否则表格是空的、空态说「没有匹配当前筛选的玩家」,页脚却还写着「共 N 条」(2026-09-11)。
        const back = pageBeyondEnd(cur, data.total ?? 0);
        if (back !== null) data = await fetchPage({ ...cur, page: back });
        setUsers(data.users);
        // 总数每次取数都回写 —— 封禁/调额之后人数不变,但换了筛选就会变,
        // 只在筛选那条路上更新的话,页脚会停在上一次的数字上。
        setPage((s) => ({ ...s, ...(back !== null ? { page: back } : {}), total: data.total ?? 0 }));
      } catch (e) {
        message.error(e instanceof Error ? e.message : '加载失败');
      } finally {
        setLoading(false);
      }
    },
    [message, setPage],
  );

  // 首屏已由服务端直出(`initialUsers`),所以**挂载时不再拉一次** ——
  // 拉了的话就是「同一份数据取两遍」,而且第二遍回来之前表格是刚下发的那一份,
  // 看不出差别、只多一个往返。用 ref 而不是 state 记这件事:它只需要在
  // effect 里读一次,进 state 会多触发一次渲染。
  const skipFirstLoad = useRef(true);
  useEffect(() => {
    if (skipFirstLoad.current) { skipFirstLoad.current = false; return; }
    load('');
  }, [load]);

  async function act(body: Record<string, unknown>, userId: string, successMsg: string) {
    setBusyId(userId);
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      // 闸开着时后端只建了一条待审申请,钱**还没动** —— 文案必须说清,
      // 否则运营以为已经调好了(「以为发出去了其实在排队」)。
      if (json.data?.pending) {
        message.success(`已提交审批,等待 ${json.data.requiredCount} 人批准后才会生效`);
      } else {
        message.success(successMsg);
      }
      await load(q, fltValueBand, fltLifecycle, fltStatus, sortByChurn, undefined, fltCustomerTier);
      return true;
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
      return false;
    } finally {
      setBusyId(null);
    }
  }

  function openAdjust(user: AdminUser) {
    setAdjustUser(user);
    setOpRef(randomId());
    setAdjustAmount('');
  }

  /**
   * 回填**不能写在 `openAdjust` 里**(2026-09-09,T99-2):那一刻弹窗里的 `<Form>` 还没挂
   * (`destroyOnHidden` 关一次销毁一次),控制台会留一条
   * 「Instance created by `useForm` is not connected to any Form element」。
   * 值不会丢(store 先存着),但**一条常驻报错会把这一页上别人的真报错埋掉** ——
   * 而「后台页零 console 报错」正是本仓库的收尾判据之一。
   * 口径见 `.claude/rules/admin-design.md`「配置页表单的回填时机」;
   * 必须是 layout effect,普通 effect 在绘制后才跑、会闪一帧。
   */
  useIsomorphicLayoutEffect(() => {
    if (!adjustUser) return;
    adjustForm.setFieldsValue({ amount: '', reason: '', confirmName: '' });
  }, [adjustUser, adjustForm]);

  async function submitAdjust() {
    if (!adjustUser) return;
    let values: { amount: string; reason: string };
    try {
      values = await adjustForm.validateFields();
    } catch {
      return;
    }
    setAdjustSubmitting(true);
    const ok = await act(
      {
        action: 'adjust',
        userId: adjustUser.id,
        currency: ACCOUNT_CURRENCY,
        amount: String(values.amount).trim(),
        opRef,
        reason: String(values.reason).trim(),
      },
      adjustUser.id,
      '余额已调整',
    );
    setAdjustSubmitting(false);
    if (ok) setAdjustUser(null);
  }

  const columns: ColumnsType<AdminUser> = [
    {
      // 【用户名 / 编号】(2026-09-06 PO 定,原表头是「账号 / 昵称」)。
      //
      // ⚠️ 旧表头是**误称**:本系统里没有昵称。`displayName` 是同一个用户名的**展示写法**
      // (玩家注册时敲进去的原样大小写,如 `VIP888`),`username` 是它的小写登录键 ——
      // 玩家改名时两者一起改,不可能出现一个与用户名无关的昵称。
      // 所以这一格现在是两行:玩家自己的写法 + 永不变的编号。
      // 小写登录键那行**已撤**(与第一行只差大小写,而搜索对两种写法都命中)。
      title: '用户名 / 编号',
      dataIndex: 'username',
      key: 'username',
      // 340 → 220:撤掉第三行(登录键)之后不再需要那么宽;两行内容实测 200 出头。
      width: 220,
      // **钉左**(PRD 2026-10-04 §3.1):列表约 2,150px,两种屏宽都要横滑,滑到右边也得知道这一行是谁。
      fixed: 'left' as const,
      // 用户 360 的第二个入口(2026-07-30):价值档那格的入口发现性太差,用户名列是运营
      // 最自然的点击位。两处开的是**同一个**面板 —— 不许出现第二套雷达实现。
      render: (_, u) => (
        <Tooltip title="查看用户 360(基本信息 + 五维评分)">
          <a onClick={() => setP360User(u)}>
            {/* **玩家自己的写法** —— 他在客服那里报的就是这个。VIP 并进这一行(2026-10-04 VIP 列撤掉,
                信息仍在列表上):省略号 + 悬停看全,名字再长也不撑高这一行。 */}
            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${u.displayName || u.username} · ${u.vip}`}>
              {u.displayName || u.username}
              <Text type="secondary" style={{ fontSize: 12 }}> · {u.vip}</Text>
            </div>
            {/* 玩家编号(2026-08-29):**这一列是客服核身的主键** —— 玩家在工单里
                报的就是它,而它永不变。等宽字体是为了让 10 位数字上下对齐、
                一眼看得出抄错没有。null = 存量账号,回填脚本还没跑过。 */}
            <Text type="secondary" style={{ fontSize: 11, fontFamily: 'ui-monospace, Menlo, monospace' }}>
              {u.playerNo ?? '编号未分配'}
            </Text>
          </a>
        </Tooltip>
      ),
    },
    {
      title: '余额',
      dataIndex: 'balances',
      key: 'balances',
      // 150 而不是标准金额档 130:这一格是**多币种堆叠**(每种币一行),
      // 实测最长 136px。按标准档给会放不下 —— 档位是起点,量出来不够就按实测调。
      width: 150,
      render: (balances: Balance[]) =>
        balances.length === 0 ? (
          <Text type="secondary">—</Text>
        ) : (
          <Space size={[4, 4]} wrap>
            {balances.map((b) => (
              <Tag key={b.currency} style={{ fontFamily: 'monospace' }}>
                {/* 多币种堆叠,币种代码已经在前面 —— 所以用**不带 `$`** 的分组,
                    套 formatUsd 会变成 `USD $1,499.78`。2026-09-01 之前这里是裸的
                    小数串(`USD 1499.78`,没有千分位)。 */}
                {b.currency} {groupAmount(b.balance) ?? b.balance}
              </Tag>
            ))}
          </Space>
        ),
    },
    // 资金七列紧跟用户名与余额(PO 2026-10-04 二轮):1920 屏一眼看全,1350 屏首屏看到充值、提款。
    // ⚠️ **一格恒两行**(admin-design:元素数量不许随数据变):上行历史累计、下行今日;
    // 取数中两行都是「…」,取不到两行都是「—」—— **绝不画成 $0.00**,那会被读成「这人没充过钱」。
    ...FUNDS_ROWS.map((row) => ({
      title: (
        <Tooltip title={`上:历史累计 · 下:今日(站点时区 0 点起)${FUNDS_HELP[row.key] ? `。${FUNDS_HELP[row.key]}` : ''}`}>
          <span>{row.label}</span>
        </Tooltip>
      ),
      key: `funds-${row.key}`,
      width: COL.money,
      align: 'right' as const,
      render: (_: unknown, u: AdminUser) => {
        const v = funds.status === 'ok' ? funds.byUser[u.id] : undefined;
        const pending = funds.status === 'loading' ? '…' : '—';
        const tone = (cents: string | undefined) => (row.key === 'platformWinLossCents' && cents !== undefined
          ? (BigInt(cents) >= 0n ? '#16a34a' : '#ef4444') : undefined);
        const cell = (label: string, cents: string | undefined) => (
          <div style={{ whiteSpace: 'nowrap', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
            <Text type="secondary" style={{ fontSize: 11, marginInlineEnd: 4 }}>{label}</Text>
            <span style={{ color: tone(cents) }}>{cents === undefined ? pending : fmtUsd(cents)}</span>
          </div>
        );
        return <>{cell('历', v?.lifetime[row.key])}{cell('今', v?.today[row.key])}</>;
      },
    })),
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: COL.tag,
      render: (status: string) => <StatusTag status={userStatusKey(status)} />,
    },
    {
      // 联系方式(PRD 2026-10-04 §3.1):上行邮箱(**只有打码值**,完整的在详情里点「查看」并留审计),
      // 下行 Telegram。**恒两行**,没有的那行写「—」。2026-10-04 PO 把 Telegram 放回列表。
      title: '联系方式',
      key: 'contact',
      width: COL_NAME,
      render: (_: unknown, u: AdminUser) => (
        <>
          <div style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {u.emailMasked ?? <Text type="secondary">—</Text>}
          </div>
          <div style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {u.telegram ? `@${u.telegram.replace(/^@/, '')}` : <Text type="secondary">—</Text>}
          </div>
        </>
      ),
    },
    {
      title: '注册时间',
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: COL.datetime,
      render: (createdAt: string) => T.cell(createdAt),
    },
    {
      title: '操作',
      key: 'actions',
      // **钉在右侧**(2026-09-06 实机验收当场抓到:改前漏了)。
      // 改前这张表 8 列、宽 1434,常见屏上根本不横滚,所以「没固定」看不出来;
      // 加到 11 列(1838)之后**必然横滚**,不固定的话运营每操作一个人都得先把表格
      // 往右拖 487px。`adminColumnWidths.COL.ops` 的注释里就写着「操作列一律 fixed」,
      // 而这一页此前没遵守 —— **规范写在那儿不等于代码照做了**,这条只有真滚一下才看得见。
      fixed: 'right' as const,
      // 实测这一格三个按钮连间距需 252px,而档位公式 ops(3)=230 不够 ——
      // **公式是起点,量出来不够就按实测给**(按钮文案长短公式算不出来)。
      width: 260,
      render: (_, u) => {
        const isActive = u.status === 'ACTIVE' || u.status === 'active';
        return (
          <Space size="small">
            {isActive ? (
              <Popconfirm
                title="确认封禁该用户?"
                okText="封禁"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => act({ action: 'ban', userId: u.id }, u.id, '已封禁')}
              >
                <Button size="small" danger loading={busyId === u.id}>
                  封禁
                </Button>
              </Popconfirm>
            ) : (
              <Popconfirm
                title="确认解封该用户?"
                okText="解封"
                cancelText="取消"
                onConfirm={() => act({ action: 'unban', userId: u.id }, u.id, '已解封')}
              >
                <Button size="small" loading={busyId === u.id}>
                  解封
                </Button>
              </Popconfirm>
            )}
            {canAdjust && (
              <Button size="small" onClick={() => openAdjust(u)}>
                调整余额
              </Button>
            )}
          </Space>
        );
      },
    },
  ];

  // 「一个筛选都没选」这件事**只判一次**(2026-08-29 实机抓到)。
  // 原来是把几个筛选变量写在空态那一行的三元里,而**新加一维时没人会想起改它** ——
  // 实测:选「已封禁」筛出 0 行,空态却说「本租户还没有注册玩家」,而实际有 7 个。
  // 运营据此得到的结论是「这个租户没人」,而不是「这一档没人」。
  // 收成一处之后,漏的形态从"文案说反了"变成"少列一个变量",而下面那条守卫在数它。
  const hasFilter = !!(q || fltValueBand || fltLifecycle || fltStatus || fltCustomerTier);

  return (
    <>
      {/* 页头在 Space 容器**外**:间距只由页头自身的 16px 提供 —— 放进 size="large" 的
          Space 会叠成 40px(2026-07-31 用户验收指出「说明与内容框距离过大」)。 */}
      <AdminPageHeader
        title="用户列表"
        desc="搜索与筛选玩家;点用户名进用户 360;勾选后可批量封禁/解封,单人操作在行尾。"
      />
    <Space direction="vertical" size="large" style={{ width: '100%' }}>

      <Card>
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          {/* 筛选表单(2026-09-06「二档」)。原来是 5 个控件平铺、**每改一个立刻发一次请求** ——
              设三个条件就是三次往返、列表闪三下。现在填完点「查询」发一次。
              取值一律经 `adminQuerySpec`,页面不自己解表单值。 */}
          <AdminQueryFilter
            onQuery={(v) => {
              const nq = queryText(v.q);
              const vb = queryPick<ValueBand>(v.valueBand);
              const ct = queryPick<string>(v.customerTier);
              const lc = queryPick<LifecycleKey>(v.lifecycle);
              const st = queryPick<string>(v.status);
              const bc = v.sort === 'churn';
              // 上级写进 ref(见 `referrerRef` 的注释):之后每一次取数都带着它。
              referrerRef.current = queryText(v.referrer);
              // 状态**同时**写回页面 state:`hasFilter`(空态文案要认得每一维)、
              // 解绑邮箱后的重新取数都读它们,只传给 load 不写回的话它们会停在旧值。
              setQ(nq); setFltValueBand(vb); setFltLifecycle(lc); setFltStatus(st); setSortByChurn(bc); setFltCustomerTier(ct);
              applyFilters(nq, vb, lc, st, bc, ct);
            }}
            onReset={() => {
              referrerRef.current = '';
              setQ(''); setFltValueBand(undefined); setFltLifecycle(undefined); setFltStatus(undefined); setSortByChurn(false);
              applyFilters('', undefined, undefined, undefined, false);
            }}
          >
            <ProFormText
              name="q"
              label="搜索"
              placeholder="账号 / 昵称 / 邮箱 / 玩家编号"
            />
            {/* 按上级筛(2026-09-11,返佣盘点 #6):代理来问「我名下有哪些人」,在这里列得出来 */}
            <ProFormText
              name="referrer"
              label="上级"
              placeholder="上级的账号 / 昵称 / 玩家编号"
            />
            <ProFormSelect
              name="valueBand"
              label="价值档"
              allowClear
              options={VALUE_BAND_KEYS.map((k) => ({ value: k, label: `价值 ${VALUE_BAND_DICT[k].label}` }))}
            />
            {/* 档位与判定同一份(`USER_STATUS_OPTIONS`)—— 各写一遍的形态是
                下拉里有个档位、选了却筛不出东西。**没有「已关闭」那一档**:
                枚举里有它但全仓零写入路径(不做注销账号),给了就是个永远空的选项。 */}
            <ProFormSelect
              name="customerTier"
              label="客户等级"
              allowClear
              options={[
                ...(['L4', 'L3', 'L2', 'L1', 'OBSERVING'] as Tier[]).map((k) => ({ value: k, label: TIER_SHORT[k] })),
                // 「还没算过」单独一档 —— 与「算过、判成待观察」混在一起的话,
                // 运营会以为系统漏算了一批人(或者反过来,以为都算过了)。
                { value: 'none', label: '还没算过' },
              ]}
            />
            <ProFormSelect
              name="status"
              label="账号状态"
              allowClear
              options={USER_STATUS_OPTIONS}
            />
            <ProFormSelect
              name="lifecycle"
              label="生命周期"
              allowClear
              options={LIFECYCLE_KEYS.map((k) => ({ value: k, label: LIFECYCLE_DICT[k].label }))}
            />
            <ProFormSelect
              name="sort"
              label="排序"
              initialValue="new"
              allowClear={false}
              options={[{ value: 'new', label: '按注册时间' }, { value: 'churn', label: '按流失分从高到低' }]}
            />
          </AdminQueryFilter>
          {/* ── 批量操作条 ────────────────────────────────────────────────────
              **常驻显示、没勾人时置灰**(2026-09-06 PO 第 7 条)。改前是"勾了才凭空冒出来",
              于是运营根本不知道有批量能力 —— 而发现它的前提恰恰是先去勾人。

              ⚠️ **没权限的人整条不渲染,不是置灰**:永久灰着的按钮等于界面承诺了一件
              他永远做不到的事。这一页既有的三个权限位(调余额/打标签/重置密码)都是
              "没权限就不显示",本条与之一致。置灰只表达"这一刻还差一步(去勾人)"。 */}
          {canManage && (
            <Space size="middle" wrap>
              <Text type="secondary">已选 {selectedIds.length} 人</Text>
              <Popconfirm
                title={`确认封禁选中的 ${selectedIds.length} 名用户?`}
                description="封禁后他们无法登录。已经是封禁状态的会自动跳过。"
                okText="封禁" cancelText="取消" okButtonProps={{ danger: true }}
                disabled={selectedIds.length === 0}
                onConfirm={() => submitBulkStatus('ban')}
              >
                <Button size="small" danger disabled={selectedIds.length === 0} loading={bulkStatusBusy === 'ban'}>
                  批量封禁
                </Button>
              </Popconfirm>
              <Popconfirm
                title={`确认解封选中的 ${selectedIds.length} 名用户?`}
                description="解封后他们可以正常登录。已经是正常状态的会自动跳过。"
                okText="解封" cancelText="取消"
                disabled={selectedIds.length === 0}
                onConfirm={() => submitBulkStatus('unban')}
              >
                <Button size="small" disabled={selectedIds.length === 0} loading={bulkStatusBusy === 'unban'}>
                  批量解封
                </Button>
              </Popconfirm>
              <Button
                size="small"
                disabled={selectedIds.length === 0}
                onClick={() => { setBulkTag(''); setBulkTagOpen(true); fetch('/api/admin/users/tags').then((r) => r.json()).then((j) => { if (j.ok) setTagOptions(j.data.tags); }); }}
              >
                批量打标签
              </Button>
            </Space>
          )}
          {funds.status === 'error' && (
            // 资金取不到时**说出来**,不让七列空着像「这人没有流水」(PRD §3.5 失败信号)。列表本身不受影响。
            <Alert type="warning" showIcon message={`资金数据加载失败:${funds.error}`}
              action={<Button size="small" onClick={() => void loadFunds(users)}>重试</Button>} />
          )}
          <AdminTable<AdminUser> ghost
            rowKey="id"
            columns={columns}
            locale={{ emptyText: <AdminEmpty text={hasFilter ? '没有匹配当前筛选的玩家,试试放宽条件' : '本租户还没有注册玩家 —— 玩家从站点注册后会出现在这里'} /> }}
            dataSource={users}
            loading={loading}
            // 列宽之和(13 列 + 复选框 = 2,058)。写**数字**而不是 `max-content`:后者让表格
            // 宽度恒等于列宽和、**不跟容器走**,同屏各页宽度就不齐了。
            // 两种屏宽都会横滚 —— PO 2026-10-04 接受(资金紧跟用户名:1920 一屏看全资金),
            // 用户名 fixed:'left'、操作列 fixed:'right',滑到哪都知道是谁、按钮一直在。
            // 顺序与上面 columns 一一对应:用户名220 余额150 资金七列(金额档 × 7) 状态 联系方式 注册时间 操作260
            // ⚠️ **复选框那 48px 要跟着权限走**(2026-09-06 写守卫时当场撞出来的既有缺陷):
            // `rowSelection` 只在 canManage 时挂,没权限的只读客服看到的表**少一列**,
            // 而 scroll.x 若恒定含 48,那 48px 余量会让固定在右的操作列盖住它左边那一列。
            // 改前也是这么写的 —— 只是那时没人从只读账号打开过这一页。
            scroll={{ x: (canManage ? COL.select : 0) + 220 + 150 + COL.money * FUNDS_ROWS.length + COL.tag + COL_NAME + COL.datetime + 260 }}
            {...(canManage ? { rowSelection: {
              // 复选框列显式给 48:antd 默认只给 32px,而实测那一格连内边距要 48 ——
              // 差 16px,表现是复选框贴着右边的账号列。
              // `fixed`:用户名列钉左了,复选框列不跟着钉的话,横滑时它会滑走、用户名却还停着。
              columnWidth: COL.select, fixed: true, selectedRowKeys: selectedIds, onChange: (keys: React.Key[]) => setSelectedIds(keys as string[]) } } : {})}
            // ⚠️ **这一页是服务端分页,所以不能用 `AdminTable` 的默认 `LIST_PAGINATION`**
            // (那份是给"数据全在前端"的表用的,而且 2026-09-08 起固定 20 条/页)。
            // admin-design 的原话:服务端分页的页面不在"关掉每页条数切换器"那一列 ——
            // 它们的切换器是**真能用**的,关掉等于拿走一个正在工作的能力。
            pagination={serverPagination(page, (p, ps) => {
              const next = { ...page, page: p, pageSize: ps };
              setPage(next);
              // **换页清空勾选**,理由与换筛选那处同一条:不清的话顶上仍显示「已选 2 人」,
              // 而那两个人已经不在屏幕上了 —— 批量打标签会打给运营看不见的人。
              setSelectedIds([]);
              void load(q, fltValueBand, fltLifecycle, fltStatus, sortByChurn, next);
            })}
          />
        </Space>
      </Card>

      <Modal
        title={`调整余额${adjustUser ? ` · ${adjustUser.username}` : ''}`}
        open={!!adjustUser}
        onOk={submitAdjust}
        onCancel={() => setAdjustUser(null)}
        confirmLoading={adjustSubmitting}
        okText="确认"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={adjustForm} layout="vertical" preserve={false}>
          <Form.Item label="币种">
            <Input value="USD" disabled />
          </Form.Item>
          <Form.Item
            label="调整金额(可为负数)"
            name="amount"
            rules={[{ required: true, message: '请输入调整金额' }]}
            extra={capCents === 0n ? '本租户未设单笔上限' : `单笔上限 ${fmtUsd(capCents)}(「资金限额」页可改)`}
          >
            <InputNumber
              style={{ width: '100%' }}
              placeholder="例如 100 或 -50"
              stringMode
              onChange={(v) => setAdjustAmount(v == null ? '' : String(v))}
            />
          </Form.Item>

          {/* 审计要能回答「为什么调」。**服务端也校验非空** —— 只在前端拦等于没拦。
              自由文本不做预置下拉:各租户口径不同,预置项会逼运营选一个不准确的。 */}
          <Form.Item
            label="调整原因(必填,进审计)"
            name="reason"
            rules={[{ required: true, message: '请填写调整原因' }, { max: 200, message: '不超过 200 字' }]}
          >
            <Input.TextArea rows={2} placeholder="例如:玩家 A 的充值订单 #123 掉单,人工补记" maxLength={200} showCount />
          </Form.Item>

          {/* 大额二次确认:门槛 = 单笔上限的一半(派生,不再多一个要人配的旋钮)。
              和提现审核同一个手法 —— 让手滑的人必须再看一眼自己在给谁调。 */}
          {adjustUser && needsNameConfirm(adjustAmount, capCents) && (
            <Form.Item
              label={`大额调整 · 请输入用户名「${adjustUser.username}」确认`}
              name="confirmName"
              rules={[
                { required: true, message: '请输入用户名确认' },
                {
                  // 空值交给上面那条 required 报;这里再报一次「不匹配」是噪音,
                  // 而运营在一堆红字里最容易漏掉的恰恰是真正那条(实机验收看到的)。
                  validator: (_, v) => {
                    const s = String(v ?? '').trim();
                    if (!s || s === adjustUser.username) return Promise.resolve();
                    return Promise.reject(new Error('用户名不匹配'));
                  },
                },
              ]}
            >
              <Input placeholder={adjustUser.username} autoComplete="off" />
            </Form.Item>
          )}
        </Form>
      </Modal>

      <Profile360Drawer
        userId={p360User?.id ?? null}
        username={p360User?.username ?? ''}
        user={p360User}
        open={!!p360User}
        onClose={() => setP360User(null)}
        onOpenRisk={() => { const u = p360User; setP360User(null); if (u) openProfile(u); }}
        canManage={canManage}
        canViewLedger={canViewLedger}
        // 解除资金保护:抽屉里那一格与列表的「资金保护」列是同一份数据,**两处都要更新**。
        onFundsHoldReleased={() => {
          setP360User((u) => (u ? { ...u, fundsHoldReason: null, fundsHoldAt: null, fundsHoldBy: null } : u));
          setUsers((rows) => rows.map((r) => (r.id === p360User?.id
            ? { ...r, fundsHoldReason: null, fundsHoldAt: null, fundsHoldBy: null } : r)));
        }}
        onTelegramSaved={(telegram) => {
          setP360User((u) => (u ? { ...u, telegram } : u));
          setUsers((rows) => rows.map((r) => (r.id === p360User?.id ? { ...r, telegram } : r)));
        }}
      />

      <Modal
        title={`批量打标签 · 已选 ${selectedIds.length} 人`}
        open={bulkTagOpen}
        onOk={submitBulkTag}
        onCancel={() => setBulkTagOpen(false)}
        confirmLoading={bulkTagBusy}
        okText="打标签"
        cancelText="取消"
        destroyOnHidden
      >
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <Text type="secondary">给选中用户追加同一个标签(已有该标签的自动跳过;每人上限 20 个)。营销活动的「按标签定向」用的就是它。</Text>
          <Select
            style={{ width: '100%' }} placeholder="输入新标签或选择已有标签"
            showSearch allowClear
            value={bulkTag || undefined}
            onChange={(v) => setBulkTag(v ?? '')}
            onSearch={(v) => setBulkTag(v)}
            options={tagOptions.map((t) => ({ value: t, label: t }))}
          />
        </Space>
      </Modal>

      <Drawer
        title={`风险画像${profileUser ? ` · ${profileUser.username}` : ''}`}
        open={!!profileUser}
        onClose={() => setProfileUser(null)}
        width={440}
        destroyOnHidden
      >
        {profileLoading || !profile ? (
          <Text type="secondary">加载中…</Text>
        ) : (
          <Space direction="vertical" size="large" style={{ width: '100%' }}>
            <div>
              <Space align="baseline">
                <Tag color={RISK_BAND_COLOR[profile.band]} style={{ fontSize: 14, padding: '2px 10px' }}>{RISK_BAND_LABEL[profile.band]}风险</Tag>
                <Text style={{ fontFamily: 'monospace', fontSize: 22, fontWeight: 700 }}>{profile.score}</Text>
                <Text type="secondary">/ 100</Text>
              </Space>
              <Progress
                percent={profile.score}
                showInfo={false}
                strokeColor={profile.band === 'high' ? '#ff4d4f' : profile.band === 'medium' ? '#faad14' : '#52c41a'}
              />
            </div>

            <div>
              <Text strong>评分因子</Text>
              {profile.factors.length === 0 ? (
                <div><Text type="secondary">无风险因子</Text></div>
              ) : (
                <Space direction="vertical" size={6} style={{ width: '100%', marginTop: 8 }}>
                  {profile.factors.map((f) => (
                    <div key={f.key} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span>{f.label} <Text type="secondary" style={{ fontSize: 12 }}>({f.detail})</Text></span>
                      <Text strong style={{ color: '#ff4d4f' }}>+{f.points}</Text>
                    </div>
                  ))}
                </Space>
              )}
            </div>

            <Descriptions title="画像" column={1} size="small" bordered>
              <Descriptions.Item label="累计充值">{formatUsd(profile.stats.depositedUsd)}</Descriptions.Item>
              <Descriptions.Item label="累计提现">{formatUsd(profile.stats.withdrawnUsd)}</Descriptions.Item>
              {/* 「总投注」与用户详情资金汇总同一个数(含三方;PRD 2026-10-03 §3.3)。原叫「累计流水」,且只算自研与六合彩。 */}
              <Descriptions.Item label="总投注">{formatUsd(profile.stats.wageredUsd)}</Descriptions.Item>
              <Descriptions.Item label="待处理告警">{profile.stats.openFlags}</Descriptions.Item>
              <Descriptions.Item label="充值退单">{profile.stats.chargebacks}</Descriptions.Item>
              <Descriptions.Item label="关联账户">{profile.stats.linkedAccounts}</Descriptions.Item>
              <Descriptions.Item label="账户年龄">{profile.stats.accountAgeDays} 天</Descriptions.Item>
            </Descriptions>
          </Space>
        )}
      </Drawer>
    </Space>
    </>
  );
}
