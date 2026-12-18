'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Select, Space, Table, Tabs, Tag, Typography } from 'antd';
import { AdminPageHeader, AdminEmpty, FilterBar, useAdminTime } from '@/components/admin';
import type { ColumnsType } from 'antd/es/table';
import { COL, COL_NAME, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';

const { Text } = Typography;

// 埋点查询面(PRD 2026-08-02-analytics-query)。
//
// ── 这个页面上线当天必然是空的 ────────────────────────────────────────────
// 埋点 2026-08-02 才生效,在此之前一条行为数据都没有。所以**空态是一等公民**:
// 四种空(全空 / 筛空 / 单人空 / 无权限)文案各不相同,**都要说清"为什么是空的"**。
// 一律写「暂无数据」的话,运营分不出"系统没收到"和"这个条件下确实没有"。
//
// ── 加载失败不许让卡片空着 ────────────────────────────────────────────────
// 每块独立取数,失败只让那一块显示**常驻**错误条 + 重试按钮 —— 不整页 500,
// 也不只弹一个转瞬即逝的 toast(那种形态下卡片一直空着,看起来跟"没数据"一样,
// 2026-08-02 画像摘要那批踩过,这里直接沿用它的处置)。

const WINDOWS = [
  { value: 7, label: '最近 7 天' },
  { value: 30, label: '最近 30 天' },
  { value: 90, label: '最近 90 天' },
];

const EMPTY_ALL = '还没有行为数据 —— 埋点自 2026-08-02 起才开始收集,过几天才会有曲线。';
const EMPTY_FILTERED = '所选条件下没有数据。换个时间段或放宽筛选试试。';

interface Block<T> { data: T | null; loading: boolean; error: string | null }
const idle = <T,>(): Block<T> => ({ data: null, loading: true, error: null });

/** 一块内容的外壳:加载中 / 失败(常驻可重试)/ 成功。**失败绝不退化成空白**。 */
function Section<T>({ block, retry, children }: { block: Block<T>; retry: () => void; children: (d: T) => React.ReactNode }) {
  if (block.error) {
    return (
      <Alert
        type="error" showIcon message="这块数据没加载出来" description={block.error}
        action={<Button size="small" onClick={retry}>重试</Button>}
      />
    );
  }
  if (block.loading || !block.data) return <div style={{ padding: 24, textAlign: 'center' }}><Text type="secondary">加载中…</Text></div>;
  return <>{children(block.data)}</>;
}

async function getJson(url: string) {
  const r = await fetch(url);
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.ok) throw new Error(j?.error ?? `请求失败(${r.status})`);
  return j.data;
}

// ── 漏斗 ──────────────────────────────────────────────────────────────────

interface Step { key: string; label: string; note?: string; users: number; fromPrev: number | null; immatureExcluded?: number }
interface FunnelData { scope: string; result?: { cohort: number; steps: Step[]; tooLarge: boolean }; rows?: Array<{ tenantId: string; name: string; result: { cohort: number; steps: Step[]; tooLarge: boolean } }> }

function FunnelTab({ days, onDrill }: { days: number; onDrill: (stepKey: string) => void }) {
  const [b, setB] = useState<Block<FunnelData>>(idle);
  const load = useCallback(() => {
    setB(idle);
    getJson(`/api/admin/analytics/funnel?days=${days}`)
      .then((d) => setB({ data: d, loading: false, error: null }))
      .catch((e) => setB({ data: null, loading: false, error: (e as Error).message }));
  }, [days]);
  useEffect(load, [load]);

  return (
    <Section block={b} retry={load}>
      {(d) => {
        // 平台侧:**按租户分行对比**,不是把所有人混算(混算会把转化率平均掉)
        if (d.scope === 'platform') {
          const rows = d.rows ?? [];
          if (rows.every((r) => r.result.cohort === 0)) return <AdminEmpty text={EMPTY_ALL} />;
          return (
            <>
              <Alert type="info" showIcon style={{ marginBottom: 12 }}
                message="平台视角按租户分行对比 —— 把所有租户混成一个漏斗会把彼此的转化率平均掉,那个数没人用得上。" />
              <Table
                rowKey="tenantId" size="middle" scroll={{ x: sumColumnWidths(FUNNEL_TENANT_COLS) }}
                pagination={{ pageSize: 20, hideOnSinglePage: true }}
                dataSource={rows}
                columns={FUNNEL_TENANT_COLS}
              />
            </>
          );
        }

        const res = d.result!;
        if (res.tooLarge) return <Alert type="warning" showIcon message={`这个时间窗内注册人数过多(${res.cohort}),请缩小时间窗后再看。`} />;
        if (res.cohort === 0) return <AdminEmpty text={EMPTY_ALL} />;

        return (
          <Space direction="vertical" style={{ width: '100%' }} size={12}>
            {res.steps.map((s, i) => (
              <div key={s.key}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <Space wrap>
                    <Text strong>{i + 1}. {s.label}</Text>
                    <Text>{s.users} 人</Text>
                    {s.fromPrev != null && <Tag color={s.fromPrev < 0.3 ? 'red' : s.fromPrev < 0.6 ? 'orange' : 'green'}>
                      较上一步 {(s.fromPrev * 100).toFixed(0)}%
                    </Tag>}
                    {/* 口径⑪:未到观察期的人不计入分母,**必须显示出来** —— 悄悄变小的分母是假数字 */}
                    {s.immatureExcluded ? <Tag>另有 {s.immatureExcluded} 人注册未满 7 天,不计入本步</Tag> : null}
                  </Space>
                  {/* 口径⑫:看到流失要能往下走一步,否则这个页面只能看不能动 */}
                  <Button size="small" onClick={() => onDrill(s.key)}>看这批人的明细</Button>
                </div>
                {/* 纯 CSS 条形,不引图表库 */}
                <div style={{ height: 10, background: 'rgba(128,128,128,.15)', borderRadius: 5, marginTop: 6 }}>
                  <div style={{ height: '100%', borderRadius: 5, background: 'var(--ant-color-primary, #1677ff)', width: `${res.cohort ? (s.users / res.cohort) * 100 : 0}%` }} />
                </div>
                {s.note ? <div style={{ marginTop: 4 }}><Text type="secondary" style={{ fontSize: 12 }}>{s.note}</Text></div> : null}
              </div>
            ))}
          </Space>
        );
      }}
    </Section>
  );
}

const STEP_LABELS: Record<string, string> = {
  loggedIn: '再登录', launchedGame: '打开游戏', deposited: '充值到账', placedBet: '下过注', returned7d: '7 日回访',
};
const r0Label = (k: string) => STEP_LABELS[k] ?? k;

// 平台视角漏斗:一行一个租户。步骤格形如「1234 (56%)」,`COL.num` 放不下四位数加百分比,给 `COL.tag`。
type FunnelTenantRow = NonNullable<FunnelData['rows']>[number];
const FUNNEL_TENANT_COLS: ColumnsType<FunnelTenantRow> = [
  { title: '租户', dataIndex: 'name', width: COL_NAME, ellipsis: true },
  { title: '注册', width: COL.num, align: 'right', render: (_, r) => r.result.cohort },
  ...['loggedIn', 'launchedGame', 'deposited', 'placedBet', 'returned7d'].map((k) => ({
    title: r0Label(k),
    width: COL.tag,
    align: 'right' as const,
    render: (_: unknown, r: FunnelTenantRow) => {
      const s = r.result.steps.find((x) => x.key === k);
      return s ? `${s.users}${s.fromPrev != null ? ` (${(s.fromPrev * 100).toFixed(0)}%)` : ''}` : '—';
    },
  })),
];

// ── 概览 ──────────────────────────────────────────────────────────────────

interface OverviewData {
  result: {
    dailyActive: Array<{ day: string; users: number }>;
    topPages: Array<{ path: string; views: number }>;
    topGames: Array<{ game: string; launches: number }>;
    onlineBuckets: Array<{ label: string; users: number }>;
    totalEvents: number;
    launchFailures: LaunchFailureData;
  };
}

// ── 三方游戏启动失败 · 按原因占比(2026-09-15 T03,盘点 #16)────────────────
// 原因的中文名**由服务端给**(`launchFailureSpec.launchFailureBreakdown` 从
// `LAUNCH_FAILURE_REASON_LABELS` 取),这里只渲染 `label`,不许另写一张名字表 ——
// 两份名字的形态是「事件明细写『供应商连不上』、占比表写『网络错误』」,运营以为是两种原因。
interface LaunchFailureRowData { reason: string; label: string; count: number; share: number }
interface LaunchFailureData { opens: number; failures: number; failureRate: number | null; rows: LaunchFailureRowData[] }

const pct = (x: number | null) => (x == null ? '—' : `${Math.round(x * 100)}%`);
// 列宽走档位(admin-design):每列都写 width,scroll.x 恰好等于列宽之和。
const LF_COLS = [
  { title: '原因', dataIndex: 'label', width: COL_NAME, ellipsis: true },
  { title: '次数', dataIndex: 'count', width: COL.num, align: 'right' as const },
  { title: '占失败', dataIndex: 'share', width: COL.num, align: 'right' as const, render: (v: number) => pct(v) },
];
const LF_SCROLL_X = COL_NAME + COL.num + COL.num;
const HISTORY_GAME_COLS = [
  { title: '游戏', dataIndex: 'game', width: COL_NAME, ellipsis: true },
  { title: '打开次数', dataIndex: 'launches', width: 120, align: 'right' as const },
];
// 概览里三张两列小表。页面路径是长尾文本(截断 + 悬停看全),游戏名走名称档。
const TOP_PAGE_COLS = [
  { title: '页面', dataIndex: 'path', width: COL_TEXT, ellipsis: true },
  { title: '浏览次数', dataIndex: 'views', width: COL.num, align: 'right' as const },
];
const TOP_GAME_COLS = [
  { title: '游戏', dataIndex: 'game', width: COL_NAME, ellipsis: true },
  { title: '启动次数', dataIndex: 'launches', width: COL.num, align: 'right' as const },
];
const ONLINE_BUCKET_COLS = [
  { title: '时长', dataIndex: 'label', width: COL.tag },
  { title: '人数', dataIndex: 'users', width: COL.num, align: 'right' as const },
];

function LaunchFailureCard({ data }: { data: LaunchFailureData }) {
  return (
    <Card title="三方游戏启动失败 · 按原因" style={{ minWidth: 420 }}>
      {data.opens === 0 ? <AdminEmpty text="这段时间没有人打开过三方游戏。" /> : (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Space wrap size="large">
            <Text>打开 <Text strong>{data.opens}</Text> 次</Text>
            <Text>失败 <Text strong>{data.failures}</Text> 次</Text>
            <Text>失败率 <Text strong>{pct(data.failureRate)}</Text></Text>
          </Space>
          {data.rows.length === 0
            ? <AdminEmpty text="这段时间打开三方游戏全部成功,没有失败记录。" />
            : <Table rowKey="reason" size="middle" pagination={false} dataSource={data.rows} scroll={{ x: LF_SCROLL_X }} columns={LF_COLS} />}
          <Text type="secondary" style={{ fontSize: 12 }}>打开次数含失败的那几次;占失败 = 该原因次数 ÷ 失败次数。</Text>
        </Space>
      )}
    </Card>
  );
}

function OverviewTab({ days }: { days: number }) {
  const [b, setB] = useState<Block<OverviewData>>(idle);
  const load = useCallback(() => {
    setB(idle);
    getJson(`/api/admin/analytics/overview?days=${days}`)
      .then((d) => setB({ data: d, loading: false, error: null }))
      .catch((e) => setB({ data: null, loading: false, error: (e as Error).message }));
  }, [days]);
  useEffect(load, [load]);

  return (
    <Section block={b} retry={load}>
      {(d) => {
        const r = d.result;
        if (r.totalEvents === 0) return <AdminEmpty text={EMPTY_ALL} />;
        const peak = Math.max(1, ...r.dailyActive.map((x) => x.users));
        return (
          <Space direction="vertical" style={{ width: '100%' }} size="large">
            <Card title="每日活跃访问人数">
              <Alert type="info" showIcon style={{ marginBottom: 12 }}
                message="与报表分析页的「活跃玩家」口径不同:那个要求有下注,这里只要有任一行为(登录、浏览也算),所以这个数一定更大。" />
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: 140, overflowX: 'auto' }}>
                {r.dailyActive.map((x) => (
                  <div key={x.day} style={{ flex: '1 0 24px', textAlign: 'center' }} title={`${x.day}:${x.users} 人`}>
                    <div style={{ height: `${(x.users / peak) * 110}px`, background: 'var(--ant-color-primary, #1677ff)', borderRadius: '3px 3px 0 0', minHeight: x.users > 0 ? 2 : 0 }} />
                    <Text type="secondary" style={{ fontSize: 11 }}>{x.day.slice(5)}</Text>
                  </div>
                ))}
              </div>
            </Card>
            <Space align="start" wrap size="large" style={{ width: '100%' }}>
              <Card title="页面浏览排行" style={{ minWidth: 320 }}>
                {r.topPages.length === 0 ? <AdminEmpty text={EMPTY_FILTERED} />
                  : <Table rowKey="path" size="middle" pagination={false} dataSource={r.topPages}
                      scroll={{ x: sumColumnWidths(TOP_PAGE_COLS) }} columns={TOP_PAGE_COLS} />}
              </Card>
              <Card title="游戏启动排行" style={{ minWidth: 320 }}>
                {r.topGames.length === 0 ? <AdminEmpty text={EMPTY_FILTERED} />
                  : <Table rowKey="game" size="middle" pagination={false} dataSource={r.topGames}
                      scroll={{ x: sumColumnWidths(TOP_GAME_COLS) }} columns={TOP_GAME_COLS} />}
              </Card>
              <LaunchFailureCard data={r.launchFailures} />
              <Card title="在线时长分布" style={{ minWidth: 280 }}>
                <Table rowKey="label" size="middle" pagination={false} dataSource={r.onlineBuckets}
                  scroll={{ x: sumColumnWidths(ONLINE_BUCKET_COLS) }} columns={ONLINE_BUCKET_COLS} />
                <Text type="secondary" style={{ fontSize: 12 }}>在线时长 = 心跳数 × 5 分钟,不信客户端自报</Text>
              </Card>
            </Space>
          </Space>
        );
      }}
    </Section>
  );
}

// ── 事件明细 ──────────────────────────────────────────────────────────────

interface EventRow { id: string; typeLabel: string; username: string | null; occurredAt: string; summary: string }
interface EventsData { rows: EventRow[]; total: number; capped: boolean }

function EventsTab({ days, isPlatform, typeOptions, presetUser }: {
  days: number; isPlatform: boolean; typeOptions: Array<{ value: string; label: string }>; presetUser?: string;
}) {
  const T = useAdminTime();
  // 「详情」是长尾文本:按常见长度给 `COL_TEXT`,长的截断 + 悬停看全(admin-design 长尾列口径)。
  const eventCols: ColumnsType<EventRow> = [
    { title: '时间', dataIndex: 'occurredAt', width: COL.datetime, render: (v: string) => T.cell(new Date(v)) },
    { title: '玩家', dataIndex: 'username', width: COL_NAME, ellipsis: true, render: (v: string | null) => v ?? <Text type="secondary">系统</Text> },
    { title: '事件', dataIndex: 'typeLabel', width: COL.tag },
    { title: '详情', dataIndex: 'summary', width: COL_TEXT, ellipsis: true },
  ];
  const [username, setUsername] = useState(presetUser ?? '');
  const [types, setTypes] = useState<string[]>([]);
  const [skip, setSkip] = useState(0);
  const [b, setB] = useState<Block<EventsData>>(idle);

  const load = useCallback(() => {
    setB(idle);
    const q = new URLSearchParams({ days: String(days), skip: String(skip) });
    if (username.trim()) q.set('username', username.trim());
    for (const t of types) q.append('type', t);
    getJson(`/api/admin/analytics/events?${q}`)
      .then((d) => setB({ data: d, loading: false, error: null }))
      .catch((e) => setB({ data: null, loading: false, error: (e as Error).message }));
  }, [days, skip, username, types]);
  useEffect(load, [load]);

  // 口径⑤:平台侧不给单人明细。**显示说明而不是隐藏 Tab** ——
  // 隐藏之后平台方看到的是"这个功能好像没做",而说明能让人知道这是有意的边界。
  if (isPlatform) {
    return <Alert type="info" showIcon
      message="平台侧只提供聚合视图"
      description="玩家逐条行为属于租户的数据与玩家隐私,平台方不默认可见。需要排查具体问题时,请通过租户授权。" />;
  }

  return (
    <Space direction="vertical" style={{ width: '100%' }} size={12}>
      <FilterBar>
        <Input.Search
          allowClear placeholder="按用户名搜索" style={{ width: 320 }} defaultValue={presetUser}
          onSearch={(v) => { setUsername(v); setSkip(0); }}
        />
        <Select
          mode="multiple" allowClear placeholder="事件类型(默认只看行为类,不含在线心跳)" style={{ minWidth: 260 }}
          options={typeOptions} value={types} onChange={(v) => { setTypes(v); setSkip(0); }}
        />
      </FilterBar>
      <Section block={b} retry={load}>
        {(d) => (d.total === 0
          ? <AdminEmpty text={username || types.length ? EMPTY_FILTERED : EMPTY_ALL} />
          : (
            <>
              <Table
                rowKey="id" size="middle" scroll={{ x: sumColumnWidths(eventCols) }}
                dataSource={d.rows}
                pagination={{
                  current: Math.floor(skip / 20) + 1, pageSize: 20, total: d.total,
                  showSizeChanger: false, hideOnSinglePage: true,
                  onChange: (p) => setSkip((p - 1) * 20),
                }}
                columns={eventCols}
              />
              {d.capped ? <Alert type="warning" showIcon message="已经翻到可查看的最后一页。请用筛选条件缩小范围,而不是继续往后翻。" /> : null}
            </>
          ))}
      </Section>
    </Space>
  );
}

// ── 页面外壳 ──────────────────────────────────────────────────────────────


// ── 历史(日聚合)────────────────────────────────────────────────────────────
// 超过保留期的行为数据。原始行被压成每人每天一行之后就删了 —— 在此之前
// **这份聚合没有任何读取方**,页面却对运营说「已被压成日聚合」,听起来像换了个形状还在。
// 这一段就是那个读取方。它只回答日聚合真能回答的问题,缺的那栏明说缺。
interface History {
  dailyActive: Array<{ day: string; users: number }>;
  dailyMinutes: Array<{ day: string; minutes: number }>;
  topGames: Array<{ game: string; launches: number }>;
  from: string | null; to: string | null; missing: string;
}

function HistoryTab() {
  const [d, setD] = useState<History | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const r = await fetch('/api/admin/analytics/history');
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || '加载失败');
      setD(j.data as History);
    } catch (e) { setErr(e instanceof Error ? e.message : '加载失败'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (err) return <Alert type="error" showIcon message="历史数据加载失败" description={err} action={<Button size="small" onClick={load}>重试</Button>} />;
  if (!d && loading) return <Table size="middle" loading columns={[]} dataSource={[]} />;
  if (!d?.dailyActive.length) {
    return <AdminEmpty text="这里还没有内容 —— 只有超过保留期(默认 90 天)的行为记录才会被压进日聚合。埋点自 2026-08-02 起收集,所以这一段要到 2026-11 才开始有东西。" />;
  }
  const dailyCols = [
    { title: '日期', dataIndex: 'day', width: 140 },
    { title: '活跃人数', dataIndex: 'users', width: 120, align: 'right' as const },
    { title: '在线时长合计(分钟)', width: 180, align: 'right' as const,
      render: (_: unknown, r: { day: string }) => d.dailyMinutes.find((m) => m.day === r.day)?.minutes ?? 0 },
  ];
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Alert type="info" showIcon
        message={`覆盖 ${d.from} 至 ${d.to}`}
        description={`这一段是逐条明细被清理后留下的每日汇总。${d.missing}。`} />
      <Card size="small" title="每日活跃人数">
        <Table size="middle" rowKey="day" pagination={{ pageSize: 20, hideOnSinglePage: true }}
          dataSource={d.dailyActive} scroll={{ x: sumColumnWidths(dailyCols) }}
          columns={dailyCols} />
      </Card>
      <Card size="small" title="热门游戏(按打开次数)">
        <Table size="middle" rowKey="game" pagination={false} dataSource={d.topGames} scroll={{ x: sumColumnWidths(HISTORY_GAME_COLS) }}
          locale={{ emptyText: <AdminEmpty text="这一段里没有人打开过游戏" /> }}
          columns={HISTORY_GAME_COLS} />
      </Card>
    </Space>
  );
}

export function AnalyticsClient({ isPlatform, typeOptions }: {
  isPlatform: boolean; typeOptions: Array<{ value: string; label: string }>;
}) {
  const [days, setDays] = useState(7);
  const [tab, setTab] = useState('funnel');

  return (
    <>
      <AdminPageHeader
        title="行为数据"
        // **页头按端分叉**(2026-09-02 盘点 #7)。原来两端共用一句,而那句里指着
        // 「历史(日聚合)」这个 Tab —— 它只在租户侧渲染(日聚合表是租户维度的),
        // 于是超管照着这句话去找,找不到。同一句文案复用在两端、而两端的能力不同,
        // 是本项目最高产的缺陷源之一;这里让文案跟着 Tab 集合一起分叉。
        desc={isPlatform
          ? '玩家从注册到下注走到哪一步、都在看什么玩什么。埋点自 2026-08-02 起收集;逐条明细保留最近 90 天。更早的日聚合按租户看,在对应租户后台的同一页。'
          : '玩家从注册到下注走到哪一步、都在看什么玩什么。埋点自 2026-08-02 起收集;逐条明细保留最近 90 天,更早的在「历史(日聚合)」里看每日汇总。'}
        extra={<Select value={days} onChange={setDays} options={WINDOWS} style={{ width: 140 }} />}
      />
      <Card>
        <Tabs
          activeKey={tab} onChange={setTab}
          items={[
            { key: 'funnel', label: '转化漏斗', children: <FunnelTab days={days} onDrill={() => setTab('events')} /> },
            { key: 'overview', label: '行为概览', children: <OverviewTab days={days} /> },
            { key: 'events', label: '事件明细', children: <EventsTab days={days} isPlatform={isPlatform} typeOptions={typeOptions} /> },
            ...(isPlatform ? [] : [{ key: 'history', label: '历史(日聚合)', children: <HistoryTab /> }]),
          ]}
        />
      </Card>
    </>
  );
}
