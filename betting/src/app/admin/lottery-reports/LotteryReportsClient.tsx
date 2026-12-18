'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import dayjs, { type Dayjs } from 'dayjs';
import { Alert, App, Button, Card, Col, DatePicker, Input, Row, Segmented, Space, Statistic, Tag, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AdminEmpty, AdminPageHeader, AdminTable, RefreshButton, fmtUsd, serverPagination, useServerPage, usdCell,
} from '@/components/admin';
import { TrendChart } from '@/components/charts/TrendChart';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';
import { STATUS } from '../lottery/LotteryShared';
import {
  Balls, NoteLine, PLAY_TABLE_NOTE, PnlText, REPORT_NOTE, fmtBps, playColumns, pnlSign, scrollXOf,
  type BallJson, type PlayRowView,
} from './reportShared';

// 期次数据报表 · 总览(PRD 2026-09-17-lottery-draw-report §3.5 页 1)。
// 2026-09-17 整体重做:旧的五视图(期次盈亏 / 玩法分析 / 号码偏好 / 玩家排行 / 投注节奏)已删。
// 主轴是「期」:区间按开奖日期(香港)选,趋势横轴是期号,每一期都能点进单期复盘。

const { Text } = Typography;

type QuickRange = 'last30' | 'last90' | 'thisMonth' | 'lastMonth';
export type RangeState = { quick?: QuickRange; from?: string; to?: string };
const QUICK_OPTIONS: { label: string; value: QuickRange | 'custom' }[] = [
  { label: '近 30 天', value: 'last30' }, { label: '近 90 天', value: 'last90' },
  { label: '本月', value: 'thisMonth' }, { label: '上月', value: 'lastMonth' }, { label: '自选', value: 'custom' },
];

interface DrawRowView {
  id: string; issue: string; drawDate: string; status: string;
  normals: BallJson[]; special: BallJson | null;
  players: number | null; betCount: number | null; betCents: string | null; payoutCents: string | null;
  pnlCents: string | null; marginBps: number | null; luckCents: string | null; specialRank: number | null; packagers: number | null;
}
export interface OverviewView {
  from: string; to: string;
  totals: { draws: number; betCents: string; payoutCents: string; pnlCents: string; marginBps: number | null; luckCents: string | null };
  notes: { reversed: number; voided: number; unsettled: number };
  trend: { drawId: string; issue: string; pnlCents: string }[];
  draws: DrawRowView[];
}
interface PlayerRowView {
  userId: string; username: string; draws: number; bets: number; stakeCents: string; payoutCents: string;
  playerNetCents: string; packageDraws: number;
}

const rangeQs = (r: RangeState) => {
  const p = new URLSearchParams();
  if (r.quick) p.set('quick', r.quick);
  else if (r.from && r.to) { p.set('from', r.from); p.set('to', r.to); }
  return p;
};

async function getReport<T>(view: string, params: URLSearchParams): Promise<T> {
  params.set('view', view);
  const j = await fetch(`/api/admin/lottery/reports?${params.toString()}`).then((r) => r.json());
  if (!j.ok) throw new Error(j.error || '取数失败');
  return j.data as T;
}

/** 趋势图的纵坐标(美元)。只决定点画在哪个高度与浮窗里的读数,不参与任何计算 —— 页面上其余金额文字一律走 fmtUsd。 */
const chartValue = (cents: string) => Number(cents) / 100;

export function LotteryReportsClient({ initial, initialRange }: { initial: OverviewView; initialRange: RangeState }) {
  return (
    <div>
      <AdminPageHeader title="期次数据报表" desc={REPORT_NOTE} />
      <DrawReport initial={initial} initialRange={initialRange} />
    </div>
  );
}

export function DrawReport({ initial, initialRange }: { initial: OverviewView; initialRange: RangeState }) {
  const router = useRouter();
  const { token } = theme.useToken();
  // 提示用 App 上下文里的 message:静态 `message` 拿不到主题,开发模式下控制台会留一条 antd 告警(实机撞到)。
  const { message } = App.useApp();
  const [range, setRange] = useState<RangeState>(initialRange);
  const [overview, setOverview] = useState<OverviewView>(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'draws' | 'plays' | 'players'>('draws');
  // 玩法 / 玩家两个页签各自取数:页签行上的刷新钮只递一个计数进去,它们的取数 effect 跟着重跑。
  const [refreshKey, setRefreshKey] = useState(0);
  // 手上这份数据对应的区间。首屏由服务端按 initialRange 直出,所以一开始就是它。
  // **不用「跳过第一次」的标记**:开发模式下 React 会把挂载副作用跑两遍,标记挡不住第二遍,进页就白拉一次(实机网络记录撞到)。
  const loadedQs = useRef(rangeQs(initialRange).toString());

  const load = useCallback(async () => {
    setLoading(true);
    try { setOverview(await getReport<OverviewView>('draw-overview', rangeQs(range))); setError(null); loadedQs.current = rangeQs(range).toString(); }
    catch (e) { setError(e instanceof Error ? e.message : '取数失败'); }
    finally { setLoading(false); }
  }, [range]);
  // 区间与手上数据一致就不取(首屏直出的那份、或刚取回的那份);换了区间才取。
  useEffect(() => { if (rangeQs(range).toString() !== loadedQs.current) void load(); }, [load, range]);

  const qs = rangeQs(range).toString();
  const detailHref = (id: string) => `/admin/lottery-reports/${id}${qs ? `?${qs}` : ''}`;

  const onIssue = async (v: string) => {
    const issue = v.trim();
    if (!issue) return;
    const j = await fetch(`/api/admin/lottery/reports?${new URLSearchParams({ view: 'draw-issue', issue }).toString()}`).then((r) => r.json());
    if (j.ok && j.data) router.push(detailHref(j.data.id)); else message.warning(j.ok ? `没有期号为 ${issue} 的期次` : (j.error ?? '查询失败'));
  };

  const t = overview.totals;
  const n = overview.notes;
  const custom = !range.quick;
  const picked: [Dayjs, Dayjs] | null = range.from && range.to ? [dayjs(range.from), dayjs(range.to)] : [dayjs(overview.from), dayjs(overview.to)];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card>
        <Space wrap size="middle">
          <Segmented value={range.quick ?? 'custom'} options={QUICK_OPTIONS}
            onChange={(v) => setRange(v === 'custom' ? { from: overview.from, to: overview.to } : { quick: v as QuickRange })} />
          {custom && (
            // 只选日期、不带时刻:按香港日历日解释(开奖日期本身就是香港日历日),不是「日期 + 时刻」输入。
            <DatePicker.RangePicker allowClear={false} value={picked}
              onChange={(d) => { if (d?.[0] && d?.[1]) setRange({ from: d[0].format('YYYY-MM-DD'), to: d[1].format('YYYY-MM-DD') }); }} />
          )}
          <Text type="secondary">{overview.from} ~ {overview.to}(开奖日期 · 香港)</Text>
          <Input.Search placeholder="期号,直接进单期复盘" allowClear style={{ width: 240 }} onSearch={onIssue} />
        </Space>
      </Card>

      {error && <Alert type="error" showIcon message="报表取数失败" description={error} action={<Button onClick={() => void load()}>重试</Button>} />}

      <Row gutter={[12, 12]}>
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading}><Statistic title="结算期数" value={t.draws} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading}><Statistic title="有效投注" value={fmtUsd(t.betCents)} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading}><Statistic title="派彩" value={fmtUsd(t.payoutCents)} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading}><Statistic title="账面盈亏" value={fmtUsd(t.pnlCents)} valueStyle={{ color: pnlSign(t.pnlCents) < 0 ? token.colorError : pnlSign(t.pnlCents) > 0 ? token.colorSuccess : undefined }} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading}><Statistic title="账面毛利率" value={fmtBps(t.marginBps)} /></Card></Col>
        <Col xs={12} md={8} xl={4}>
          <Card size="small" loading={loading}>
            <Statistic title="开奖运气(不含组合玩法)" value={t.luckCents == null ? '—' : fmtUsd(t.luckCents)} />
          </Card>
        </Col>
      </Row>
      <NoteLine items={[
        '开奖运气 = 按赔率的期望派彩 − 实际派彩,正数表示开奖结果对庄家有利',
        n.reversed > 0 && `另有 ${n.reversed} 期已冲正,未计入`,
        n.voided > 0 && `${n.voided} 期已作废,未计入`,
        n.unsettled > 0 && `${n.unsettled} 期未结算`,
      ]} />
      {n.unsettled > 0 && <Link href="/admin/lottery-draws">去期次管理看未结算的期 →</Link>}

      {/* 横轴是期号(不是自然日):香港六合彩一周约 3 期,按天画会有大半是空的。
          用 TrendChart 不用 BarChart:后者没有坐标轴与期号标签,运营分不清哪根柱是哪一期(2026-09-17 实机)。 */}
      <Card size="small" title="每期账面盈亏">
        {overview.trend.length === 0
          ? <AdminEmpty text="所选区间内没有已结算的期次,画不出每期盈亏" />
          : <TrendChart days={overview.trend.map((d) => d.issue)}
              series={[{ name: '账面盈亏', color: token.colorPrimary, data: overview.trend.map((d) => chartValue(d.pnlCents)), fill: true }]} />}
      </Card>

      <Card>
        {/* 页签单独占一行:Segmented 是行内元素,不包一层的话玩家页的「排序」会接在页签后面,看着像同一组按钮(实机撞到)。
            刷新钮挂在这一行最右端,三个页签共用一个位置;表格不再单独占一行放它(2026-09-30,见 `RefreshButton`)。 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 12 }}>
          <Segmented value={tab} onChange={(v) => setTab(v as typeof tab)}
            options={[{ label: '期次', value: 'draws' }, { label: '玩法', value: 'plays' }, { label: '玩家', value: 'players' }]} />
          <RefreshButton onClick={tab === 'draws' ? load : () => setRefreshKey((k) => k + 1)} loading={tab === 'draws' && loading} />
        </div>
        {tab === 'draws' && <DrawsTable rows={overview.draws} loading={loading} hrefOf={detailHref} />}
        {tab === 'plays' && <PlaysTable range={range} refreshKey={refreshKey} />}
        {tab === 'players' && <PlayersTable range={range} refreshKey={refreshKey} />}
      </Card>
    </Space>
  );
}

// ── 期次 ────────────────────────────────────────────────────────────────

function DrawsTable({ rows, loading, hrefOf }: { rows: DrawRowView[]; loading: boolean; hrefOf: (id: string) => string }) {
  const router = useRouter();
  const cols: ColumnsType<DrawRowView> = [
    { title: '期号', dataIndex: 'issue', width: COL.tag, fixed: 'left', render: (v: string, r) => <Link href={hrefOf(r.id)}>{v}</Link> },
    { title: '开奖日期', dataIndex: 'drawDate', width: COL.tag },
    { title: '开奖号码', key: 'balls', width: 330, render: (_: unknown, r) => <Balls normals={r.normals} special={r.special} /> },
    { title: '人数', dataIndex: 'players', width: COL.num, align: 'right', render: (v: number | null) => (v == null ? '—' : v) },
    { title: '有效投注', dataIndex: 'betCents', width: COL.money, align: 'right', render: (v: string | null) => usdCell(v) },
    { title: '账面盈亏', dataIndex: 'pnlCents', width: COL.money, align: 'right', render: (v: string | null) => <PnlText cents={v} /> },
    { title: '毛利率', dataIndex: 'marginBps', width: COL.num, align: 'right', render: (v: number | null) => fmtBps(v) },
    { title: '开奖运气', dataIndex: 'luckCents', width: COL.money, align: 'right', render: (v: string | null) => <PnlText cents={v} /> },
    { title: '特码开出名次', dataIndex: 'specialRank', width: COL.tag, align: 'right', render: (v: number | null) => (v == null ? '—' : `第 ${v} 坏 / 49`) },
    { title: '包号人数', dataIndex: 'packagers', width: COL.num, align: 'right', render: (v: number | null) => (v == null ? '—' : v > 0 ? <Text type="warning">{v}</Text> : 0) },
    { title: '状态', dataIndex: 'status', width: COL.tag, render: (v: string) => <StatusCell status={v} /> },
    { title: '操作', key: 'op', width: COL.ops(1), fixed: 'right', render: (_: unknown, r) => <Link href={hrefOf(r.id)}>复盘</Link> },
  ];
  return (
    <AdminTable<DrawRowView> ghost rowKey="id" loading={loading} dataSource={rows} columns={cols}
      scroll={{ x: scrollXOf(cols as ColumnsType<never>) }}
      onRow={(r) => ({ onClick: (e) => { if (!(e.target as HTMLElement).closest('a')) router.push(hrefOf(r.id)); }, style: { cursor: 'pointer' } })}
      locale={{ emptyText: <AdminEmpty text="所选区间内没有已结算、已冲正或已作废的期次 —— 换个区间,或到期次管理看还没结算的期" /> }} />
  );
}

// 期次状态的颜色与文案沿用期次管理页那一份(`LotteryShared.STATUS`),不在这里另配。
function StatusCell({ status }: { status: string }) {
  const s = STATUS[status];
  return s ? <Tag color={s.c}>{s.t}</Tag> : <>{status}</>;
}

// ── 玩法 ────────────────────────────────────────────────────────────────

function PlaysTable({ range, refreshKey }: { range: RangeState; refreshKey: number }) {
  const [rows, setRows] = useState<PlayRowView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    try { setRows((await getReport<{ rows: PlayRowView[] }>('draw-plays', rangeQs(range))).rows); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : '取数失败'); }
    finally { setLoading(false); }
  }, [range]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  const cols = playColumns(true);
  return (
    <>
      {error && <Alert style={{ marginBottom: 12 }} type="error" showIcon message="玩法取数失败" description={error} action={<Button onClick={() => void load()}>重试</Button>} />}
      <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>{PLAY_TABLE_NOTE}</Text>
      <AdminTable<PlayRowView> ghost rowKey="play" loading={loading} dataSource={rows} columns={cols}
        scroll={{ x: scrollXOf(cols) }} pagination={false}
        locale={{ emptyText: <AdminEmpty text="所选区间内没有已结算期次的投注,算不出玩法数据" /> }} />
    </>
  );
}

// ── 玩家 ────────────────────────────────────────────────────────────────

function PlayersTable({ range, refreshKey }: { range: RangeState; refreshKey: number }) {
  const [rows, setRows] = useState<PlayerRowView[]>([]);
  const [sort, setSort] = useState<'turnover' | 'net' | 'package'>('turnover');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { state: page, setState: setPage } = useServerPage();
  const { page: pageNo, pageSize } = page;

  useEffect(() => { setPage((s) => ({ ...s, page: 1 })); }, [range, sort, setPage]);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const p = rangeQs(range);
      p.set('sort', sort); p.set('page', String(pageNo)); p.set('pageSize', String(pageSize));
      const d = await getReport<{ total: number; rows: PlayerRowView[] }>('draw-players', p);
      setRows(d.rows); setPage((s) => ({ ...s, total: d.total })); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : '取数失败'); }
    finally { setLoading(false); }
  }, [range, sort, pageNo, pageSize, setPage]);
  useEffect(() => { void load(); }, [load, refreshKey]);

  const cols: ColumnsType<PlayerRowView> = [
    { title: '玩家', dataIndex: 'username', width: COL_NAME, ellipsis: true, fixed: 'left' },
    { title: '参与期数', dataIndex: 'draws', width: COL.num, align: 'right' },
    { title: '注数', dataIndex: 'bets', width: COL.num, align: 'right' },
    { title: '有效投注', dataIndex: 'stakeCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '派彩', dataIndex: 'payoutCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    // 玩家视角:正 = 玩家赢。颜色刻意不跟庄家盈亏走(红绿反过来会让人以为是同一个视角)。
    { title: '玩家账面输赢', dataIndex: 'playerNetCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '包号期数', dataIndex: 'packageDraws', width: COL.num, align: 'right', render: (v: number) => (v > 0 ? <Text type="warning">{v}</Text> : 0) },
    { title: '操作', key: 'op', width: COL.ops(1), fixed: 'right', render: (_: unknown, r) => <Link href={`/admin/lottery-bets?userId=${encodeURIComponent(r.userId)}`}>看注单</Link> },
  ];
  return (
    <>
      {error && <Alert style={{ marginBottom: 12 }} type="error" showIcon message="玩家取数失败" description={error} action={<Button onClick={() => void load()}>重试</Button>} />}
      <Space style={{ marginBottom: 8 }} wrap>
        <Text type="secondary">排序</Text>
        <Segmented value={sort} onChange={(v) => setSort(v as typeof sort)}
          options={[{ label: '有效投注', value: 'turnover' }, { label: '玩家赢得最多', value: 'net' }, { label: '包号期数', value: 'package' }]} />
        <Text type="secondary">包号 = 同一期押了 ≥40 个特码号且单号注额 ≤10%,只提示不处置</Text>
      </Space>
      <AdminTable<PlayerRowView> ghost rowKey="userId" loading={loading} dataSource={rows} columns={cols}
        scroll={{ x: scrollXOf(cols as ColumnsType<never>) }}
        pagination={serverPagination(page, (p, s) => setPage((x) => ({ ...x, page: p, pageSize: s })))}
        locale={{ emptyText: <AdminEmpty text="所选区间内的已结算期次没有玩家下注" /> }} />
    </>
  );
}
