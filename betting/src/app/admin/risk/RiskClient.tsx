'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { QuestionCircleOutlined } from '@ant-design/icons';
import { COL, COL_NAME, COL_NOTE } from '@/lib/adminColumnWidths';
import { isBehaviorFlagType, isRegisteredRiskType, riskTypeLabel } from '@/lib/riskTypeLabels';
import { renderRiskDetail, riskCaseDurationText, RISK_DETAIL_EMPTY } from '@/lib/riskDetailSpec';
import { useRouter } from 'next/navigation';
import { App, Badge, Button, Card, Input, Modal, Popconfirm, Segmented, Space, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminTable, AdminEmpty, AdminPageHeader, RefreshButton, StatusTag, useAdminTime, useServerPage, serverPagination, applyPageParams, pageBeyondEnd, type ServerPageState } from '@/components/admin';

const { Title, Paragraph, Text } = Typography;
const { TextArea } = Input;

type Severity = 'LOW' | 'MEDIUM' | 'HIGH';
type FlagStatus = 'OPEN' | 'RESOLVED';

interface Flag {
  id: string;
  type: string;
  severity: Severity;
  status: FlagStatus;
  userId: string;
  username: string;
  email: string | null;
  userStatus: string;
  withdrawalId: string | null;
  detail: Record<string, unknown>;
  resolution: string | null;
  createdAt: string;
  /** 案件最近一次命中(行为型累加时才写);事件型与从未累加过的为 null。 */
  lastHitAt: string | null;
  /**
   * 「持续」列的相对时间基准:**距今多少毫秒,由服务端算好**(读侧 `adminRiskList` 那段注释写明了原因)。
   * 页面自己取 `Date.now()` 的话,服务端直出那一份与浏览器首渲染算出不同值 = 水合失败,
   * 而生产构建里它一个字都不打印。
   */
  createdAgoMs: number;
  lastHitAgoMs: number | null;
}

interface RiskData {
  /** 待处理总数 —— 读侧 `countOpenRiskFlags` 那一份,角标只显示它。 */
  openCount: number;
  flags: Flag[];
  /** 当前筛选条件下的全量条数(服务端分页,2026-09-18 T03),不是本页条数。 */
  total: number;
  page: number;
  pageSize: number;
}

interface Props {
  canManageUsers?: boolean;
  canNotify?: boolean;
  canReview?: boolean;
  canResolve?: boolean;
  canScan?: boolean;
}

const STATUS_OPTIONS = [
  { value: 'OPEN', label: '待处理' },
  { value: 'RESOLVED', label: '已处理' },
  { value: 'ALL', label: '全部' },
];

// 告警类型的中文名只有一份:纯层登记表 `@/lib/riskTypeLabels`(2026-09-18 T09)。
// 这里原来有一份客户端副本 —— 抄一份必然漂,漂了的形态是页面上原样显示英文代码
// (PO 实机走查时 4 行里 3 行)。`test/riskTypeLabels.test.ts` 钉着「不许再有第二份」。

const SEVERITY_LABEL: Record<Severity, string> = { HIGH: '高', MEDIUM: '中', LOW: '低' };
// 严重度颜色不在这里定 —— 出自 STATUS_TAGS 的 LOW/MEDIUM/HIGH(2026-07-31)。

/**
 * 表格总宽 = 各列宽之和(2026-09-18 T05)。原来写的是 `'max-content'`、「时间」列没写宽度 ——
 * 1920 下「时间」一列吞掉 687px(admin-design:没写 width 的列会瓜分掉全部剩余空间),
 * 而 `max-content` 让表格宽度不跟容器走、同屏各页宽度对不齐。
 * 改列时两处同改:列定义里的 `width` 与这里,`test/riskWithdrawalUi.test.ts` 钉着两者相等
 * (那条测试按标题/宽度成对匹配,不认列的先后顺序)。
 *
 * 2026-09-19 批 2 · T24 加了「持续」一列(`COL.datetime`),并把「详情」从 `COL_TEXT`(240)
 * 换成 `COL_NOTE`(320):详情格改成中文名 + 美元之后,对冲告警那一行「谁 押哪面 多少钱 / 谁 押哪面 多少钱」
 * 是运营扫列表时唯一要读的一句(roadmap D-306 ②),240 下只看得到第一个人。两个数都是实机量出来的。
 *
 * 2026-09-21 战役「风控与审计整改」T-tw78 #34:1350 屏可用表格宽约 1037px(admin-design),
 * 「持续」原来排在「详情」之后、第 6 列,累计到它已经 1080px —— 落进被 `fixed:'right'`
 * 操作列盖住的那一段(操作列宽 230,盖住区间大约是可用宽度最后 230px),表头与内容都看不到。
 * 把「时间」「持续」两个时间类列一起挪到「详情」之前(累计到「持续」只有 760px,稳稳落在
 * 盖住区间之前)。**换来的是「详情」现在需要横滚才能看到**——它本来就是 ellipsis + 悬停查看全文
 * 的长尾列(COL_NOTE 320,最宽的一列),排查时才看,不是一眼扫列表要看的那一句;
 * 「持续」是短促可扫读的状态位,两者的可见性优先级不一样,这不是平级瘦身。
 */
const RISK_TABLE_X = COL.tag + COL.tag + COL_NAME + COL.datetime + COL.datetime + COL_NOTE + COL.ops(3);

/** 处置结论为空时「确认处理」为什么点不动 —— 点不动的按钮必须说得出为什么(admin-design「反馈」)。 */
const RESOLVE_NOTE_REQUIRED = '请先填写处置结论 —— 标记「已处理」而不说明处理了什么,等于把线索抹掉';

export function RiskClient({ canManageUsers = false, canNotify = false, canReview = false, canResolve = false, canScan = false, initialData }: Props & {
  /**
   * **首屏(OPEN 状态)标记,服务端直出**(2026-08-27)。有它就不再有
   * 「空表格闪一下再填上」—— 那一下是一整个网络往返。
   * 切换状态筛选仍然走接口(用户主动触发,本来就该拿最新的)。
   */
  initialData?: RiskData | null;
}) {
  const T = useAdminTime();
  const { message } = App.useApp();
  const router = useRouter();
  const [status, setStatus] = useState<string>('OPEN');
  const [data, setData] = useState<RiskData | null>(initialData ?? null);
  // 服务端分页(2026-09-18 T03):原来是一次拉下整张表再在前端翻,「已处理 / 全部」量一大就打不开。
  const { state: page, setState: setPage } = useServerPage({ total: initialData?.total ?? 0 });
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  const [notifyFlag, setNotifyFlag] = useState<Flag | null>(null);
  const [notifyMsg, setNotifyMsg] = useState('');
  const [resolveFlag, setResolveFlag] = useState<Flag | null>(null);
  const [resolveNote, setResolveNote] = useState('');

  // 页码**显式传入**,不给默认值 —— 默认值会被 useCallback 记成首次渲染那一份
  // (提现审核 2026-09-11 的形状,`test/serverPageReload.test.ts` 钉着)。
  const load = useCallback(
    async (st: string, pg: ServerPageState) => {
      setLoading(true);
      try {
        const fetchPage = async (p: ServerPageState) => {
          const qs = applyPageParams(new URLSearchParams({ status: st }), p);
          const res = await fetch(`/api/admin/risk?${qs.toString()}`);
          const json = await res.json();
          if (!json.ok) throw new Error(json.error || '加载失败');
          return json.data as RiskData;
        };
        let d = await fetchPage(pg);
        // 停在原页刷新的连带:在「待处理」末页处理掉最后一条,那一页就不存在了 —— 退到新的末页,
        // 否则表格是空的、空态说「没有待处理的风控告警」,页脚却写着「共 N 条」。
        const back = pageBeyondEnd(pg, d.total ?? 0);
        if (back !== null) d = await fetchPage({ ...pg, page: back });
        setData(d);
        setPage((s) => ({ ...s, ...(back !== null ? { page: back } : {}), total: d.total ?? 0 }));
      } catch (e) {
        message.error(e instanceof Error ? e.message : '加载失败');
      } finally {
        setLoading(false);
      }
    },
    [message, setPage]
  );

  // 首屏(默认 OPEN)已由服务端直出,挂载时**不再重复拉一次**;换筛选照常拉。
  // 用 ref 记「第一次」:进 state 会多触发一次渲染,而它只在 effect 里读一次。
  // 换状态档 = 换筛选条件:**回第 1 页**,每页条数保留(停在原页码上,新条件下那一页可能不存在)。
  const seeded = useRef(!!initialData);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    const next = { ...page, page: 1 };
    setPage(next);
    load(status, next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, status]);

  const act = useCallback(
    async (id: string, action: 'resolve' | 'ban' | 'unban' | 'notify', extra: { resolution?: string; message?: string } = {}) => {
      setBusyId(id);
      try {
        const res = await fetch('/api/admin/risk', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, action, ...extra }),
        });
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '操作失败');
        return true;
      } catch (e) {
        message.error(e instanceof Error ? e.message : '操作失败');
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [message]
  );

  async function doBan(f: Flag) {
    const banning = f.userStatus === 'ACTIVE';
    if (await act(f.id, banning ? 'ban' : 'unban')) {
      message.success(banning ? '已冻结账户' : '已解冻账户');
      await load(status, page);
    }
  }
  async function submitNotify() {
    if (!notifyFlag || !notifyMsg.trim()) return;
    if (await act(notifyFlag.id, 'notify', { message: notifyMsg.trim() })) {
      message.success('已发送提醒');
      setNotifyFlag(null); setNotifyMsg('');
    }
  }
  async function submitResolve() {
    // 结论必填(服务端同样拦):空着的时候按钮本来就点不动,这一行防回车之类绕过按钮的提交。
    if (!resolveFlag || !resolveNote.trim()) return;
    if (await act(resolveFlag.id, 'resolve', { resolution: resolveNote.trim() })) {
      message.success('已处理');
      setResolveFlag(null); setResolveNote('');
      await load(status, page);
    } else {
      // 被拒最常见的原因是「别人刚处理过」(服务端 409)—— 刷一下列表,这一行就会显示成已处理。
      await load(status, page);
    }
  }
  async function runScan() {
    setScanning(true);
    try {
      const res = await fetch('/api/admin/risk/scan', { method: 'POST' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '扫描失败');
      const { clusters, flagged } = json.data as { clusters: { ip: string; count: number }[]; flagged: number };
      message.success(clusters.length ? `发现 ${clusters.length} 个关联簇,新增 ${flagged} 条告警` : '未发现关联账户簇');
      await load(status, page);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '扫描失败');
    } finally {
      setScanning(false);
    }
  }

  const flags = data?.flags ?? [];

  const columns: ColumnsType<Flag> = [
    { title: '类型', width: COL.tag, dataIndex: 'type', render: (v: string) => <Tag>{riskTypeLabel(v)}</Tag> },
    {
      title: '严重度',
      width: COL.tag,
      dataIndex: 'severity',
      // 风险档色与文案出自共享注册表(LOW/MEDIUM/HIGH),页面不再自备色表。
      render: (v: Severity) => <StatusTag status={v} />,
    },
    {
      title: '用户',
      width: COL_NAME,
      dataIndex: 'username',
      // ⚠️ `email` **可以是 null**(本项目玩家用 username 注册,邮箱是选填)。
      // 类型此前写成 `string`,是个谎言 —— 经 JSON 那条路它一直可能是 null,
      // 只是没人发现:渲染出来是**一个空格子**,运营看不出这条标记是谁的。
      // 2026-08-27 服务端直出首屏时被 typecheck 当场撞出来(本地库里 9 条标记
      // 全部属于没有邮箱的用户,也就是这一列一直是空的)。
      // 这里先让它不再说谎、不再静默留白;**要不要改成显示用户名是产品决定**,已交底。
      // 显示**用户名**(2026-08-27 用户拍板)。此前显示邮箱,而本平台玩家用 username
      // 注册、邮箱选填 —— 实测本地全部风控标记的用户都没有邮箱,这一列一直是空白的。
      render: (v: string, f) => (
        <Space size={6}>
          <Text>{v}</Text>
          {f.userStatus !== 'ACTIVE' && <StatusTag status="FROZEN" />}
        </Space>
      ),
    },
    {
      title: '时间',
      width: COL.datetime,
      dataIndex: 'createdAt',
      render: (v: string) => T.cell(v),
    },
    {
      // 持续(2026-09-19 批 2 · T24,PRD §3.3):这件事**还在不在发生**。
      // 行为型案件反复命中只更新同一行,所以「首次 → 最近一次」才看得出它是刚出现还是挂了两天;
      // 事件型每条对应一笔单、不累加,一律占位「—」(**按种类判,不按 `lastHitAt` 是不是空判** ——
      // 空只说明还没被累加过,或者是批 2 之前的存量行)。
      // 一格里永远只有一段文字:没值时占位,不许整个消失(admin-design 头号规则)。
      //
      // 表头图例(2026-09-21 T-tw78 #35):这一列在没有说明的情况下容易被读成「首次」与
      // 「最近一次」两个不相关的时间点,而它说的是同一件事从建案到现在有没有还在发生。
      title: (
        <Tooltip title="首次出现 → 最近一次命中;首末相同(说的是同一件事)时只显示一个时间">
          <span>持续 <QuestionCircleOutlined style={{ opacity: 0.6 }} /></span>
        </Tooltip>
      ),
      key: 'duration',
      width: COL.datetime,
      render: (_, f) => {
        const behavior = isRegisteredRiskType(f.type) && isBehaviorFlagType(f.type);
        const text = riskCaseDurationText(behavior, f.createdAgoMs, f.lastHitAgoMs);
        const tip = behavior
          ? `首次 ${T.dateTime(f.createdAt)} · 最近一次 ${T.dateTime(f.lastHitAt ?? f.createdAt)}`
          : '这类告警每条对应一笔单 / 一个事件,不会累加,所以没有「持续」';
        return (
          <Tooltip title={tip}>
            <span style={{ fontSize: 12, opacity: text === RISK_DETAIL_EMPTY ? 0.45 : 1 }}>{text}</span>
          </Tooltip>
        );
      },
    },
    {
      // 详情:**关键字段按中文名 + 美元直接展开在格子里**,全部事实(含没登记的键)进悬停
      // (2026-09-19 批 2 · T24,D-310 ①)。改前这一格拼的是「英文键: 原始值」——
      // 运营看到的是 `amount: 25000`(分)与 `sides: ["BIG","SMALL"]`。
      // 口径只有一份:纯层 `riskDetailSpec.renderRiskDetail`,页面只画不拼。
      title: '详情',
      width: COL_NOTE,
      dataIndex: 'detail',
      render: (detail: Record<string, unknown>, f) => {
        // 时间字段按**租户时区**(ADR-42),不是浏览器时区 —— 格式化器由页面给,判定在纯层。
        const view = renderRiskDetail(f.type, detail, { dateTime: (v) => T.dateTime(v) });
        const text = f.status === 'RESOLVED' && f.resolution ? `处置:${f.resolution} · ${view.lead}` : view.lead;
        const tip = (
          <div>
            {f.status === 'RESOLVED' && f.resolution && <div>处置结论:{f.resolution}</div>}
            {view.rows.length === 0 && !f.resolution && <div>这条标记没有带任何详情</div>}
            {view.rows.map((r) => <div key={r.label}>{r.label}:{r.value}</div>)}
          </div>
        );
        return (
          // 截断宽度跟着列走(`100%`),不写死像素 —— 原来写的 280 比列宽 240 还宽,
          // 「时间」列定宽之后,详情文字直接压进了时间那一格(2026-09-18 T05 实机撞到)。
          <Tooltip title={tip}>
            <Text type="secondary" style={{ fontSize: 12, display: 'inline-block', maxWidth: '100%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'bottom' }}>
              {text}
            </Text>
          </Tooltip>
        );
      },
    },
    {
      // 最多四个动作(冻结 · 发提醒 · 去处理提现 · 处理),四个都在时实测约 224px,
      // 按「按钮数 × 70 + 20」的 4 档要 300,白占 76 —— 取 3 档 230(量过,不折行)。
      // 固定在右:表格在 1350 屏上会横滚,操作列必须一直看得见。
      // 左对齐(2026-09-21 T-tw78 #34):原来右对齐会让链接的起始位置随按钮数量(3 或 4 个)
      // 左右漂移,运营的视线要重新找一次起点。改成左对齐后每行的第一个链接都钉在同一列。
      title: '操作',
      key: 'action',
      fixed: 'right',
      width: COL.ops(3),
      render: (_, f) =>
        f.status === 'OPEN' ? (
          <Space size="small" wrap>
            {canManageUsers && (
              <Popconfirm
                title={f.userStatus === 'ACTIVE' ? '冻结该用户账户?' : '解冻该用户?'}
                description={f.userStatus === 'ACTIVE' ? '冻结后该用户无法登录/投注/提现,可随时解冻。' : undefined}
                okText={f.userStatus === 'ACTIVE' ? '冻结' : '解冻'}
                cancelText="取消"
                okButtonProps={f.userStatus === 'ACTIVE' ? { danger: true } : undefined}
                onConfirm={() => doBan(f)}
              >
                <a aria-busy={busyId === f.id} style={f.userStatus === 'ACTIVE' ? { color: 'var(--ant-color-error, #ff4d4f)' } : undefined}>
                  {f.userStatus === 'ACTIVE' ? '冻结' : '解冻'}
                </a>
              </Popconfirm>
            )}
            {canNotify && <a onClick={() => { setNotifyFlag(f); setNotifyMsg(''); }}>发提醒</a>}
            {/* **带上单号**(2026-09-11 补):此前跳的是裸的提现列表 —— 运营落在一屏几十条里,
                还得自己去找是哪一笔。读侧本来就支持 `?id=`,只是这里没传。 */}
            {canReview && f.withdrawalId && (
              <a onClick={() => router.push(`/admin/withdrawals?id=${encodeURIComponent(String(f.withdrawalId))}`)}>去处理提现</a>
            )}
            {canResolve && <a onClick={() => { setResolveFlag(f); setResolveNote(''); }}>处理</a>}
          </Space>
        ) : (
          <Text type="secondary">已处理</Text>
        ),
    },
  ];

  const flagsTab = (
    <Card>
      <Space style={{ marginBottom: 16, width: '100%', justifyContent: 'space-between' }} wrap align="center">
        <Space wrap align="center">
          <Segmented options={STATUS_OPTIONS} value={status} onChange={(v) => setStatus(v as string)} />
          {data && <Badge count={data.openCount} showZero color="red" overflowCount={9999} />}
          {data && <Text type="secondary">待处理告警</Text>}
        </Space>
        <RefreshButton onClick={() => load(status, page)} loading={loading} />
      </Space>
      <AdminTable<Flag> ghost
        rowKey="id"
        loading={loading}
        dataSource={flags}
        columns={columns}
        locale={{ emptyText: <AdminEmpty text="没有待处理的风控告警 —— 玩家触发风控规则后会出现在这里" /> }}
        pagination={serverPagination(page, (p, ps) => {
          const next = { ...page, page: p, pageSize: ps };
          setPage(next);
          void load(status, next);
        })}
        scroll={{ x: RISK_TABLE_X }}
      />
    </Card>
  );

  return (
    <div>
      {/* 标题与左菜单一致叫「风控告警」—— 原来叫「风控」,而菜单里同组还有「风控规则」,
          两个页面顶着一个笼统的名字,运营点进来要靠猜(2026-07-31 批 3)。 */}
      <AdminPageHeader
        title="风控告警"
        desc="玩家触发风控规则后在这里出现;可就地冻结账户、发提醒或标记为已处理。阈值在「风控规则」页配置。"
        extra={canScan ? (
          <Tooltip title="按 IP/设备关联同租户账户,发现多账户簇则生成告警">
            <Button loading={scanning} onClick={runScan}>关联扫描</Button>
          </Tooltip>
        ) : undefined}
      />

      {flagsTab}

      <Modal
        title={`发提醒${notifyFlag ? ` · ${notifyFlag.username}` : ''}`}
        open={!!notifyFlag}
        onOk={submitNotify}
        onCancel={() => setNotifyFlag(null)}
        confirmLoading={busyId === notifyFlag?.id}
        okText="发送"
        okButtonProps={{ disabled: !notifyMsg.trim() }}
        cancelText="取消"
        destroyOnHidden
      >
        <Paragraph type="secondary" style={{ marginTop: 0 }}>发送站内信给该用户(如提示完成身份验证、说明提现审核等)。</Paragraph>
        <TextArea rows={3} value={notifyMsg} onChange={(e) => setNotifyMsg(e.target.value)} maxLength={500} showCount placeholder="提醒内容…" />
      </Modal>

      <Modal
        title="处理告警"
        open={!!resolveFlag}
        onCancel={() => setResolveFlag(null)}
        destroyOnHidden
        // 自己画页脚:结论为空时「确认处理」置灰,**并且悬停说得出为什么**。
        // `disabled` 的按钮不触发鼠标事件,Tooltip 直接包它不会弹 —— 包在外层 span 上
        // (admin-design「点不动的按钮必须说得出为什么」,先例 LotteryClient 的 DisabledWithReason)。
        footer={[
          <Button key="cancel" onClick={() => setResolveFlag(null)}>取消</Button>,
          resolveNote.trim() ? (
            <Button key="ok" type="primary" loading={busyId === resolveFlag?.id} onClick={submitResolve}>确认处理</Button>
          ) : (
            <Tooltip key="ok" title={RESOLVE_NOTE_REQUIRED}>
              <span style={{ display: 'inline-block', cursor: 'not-allowed', marginInlineStart: 8 }}>
                <Button type="primary" disabled>确认处理</Button>
              </span>
            </Tooltip>
          ),
        ]}
      >
        <Paragraph type="secondary" style={{ marginTop: 0 }}>标记为已处理,并写明处置结论(如:误报 / 已冻结 / 已放行)。处理后不能再改。</Paragraph>
        <TextArea rows={3} value={resolveNote} onChange={(e) => setResolveNote(e.target.value)} maxLength={500} showCount placeholder="处置结论(必填)…" />
      </Modal>
    </div>
  );
}
