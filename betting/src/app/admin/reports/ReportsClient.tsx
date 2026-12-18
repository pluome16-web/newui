'use client';
import { AdminEmpty, AdminPageHeader } from '@/components/admin';
import { useCallback, useEffect, useState, useRef } from 'react';
import {
  App,
  Card,
  Col,
  Row,
  Segmented,
  Space,
  Statistic,
  Table,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { COL, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import { LineChart } from '@/components/charts/LineChart';
import { BarChart } from '@/components/charts/BarChart';
// 视图清单来自注册表,**组件不许再自己写一份** —— 文档里「几个视图」那个数字也从它取真值。
import { PLATFORM_REPORT_VIEWS, TENANT_REPORT_VIEWS } from '@/lib/reportViews';
import { FundBridgeView, FundFlowView, PlayerValueView, RetentionView, CampaignRoiView, LoyaltyCostView, AcquisitionChannelsView } from './FinanceReports';
import { PlatformBridgeView, MonthlySettlementView, QualityCompareView, GameRtpView, ConcentrationView, FundFlowCompareView, RiskExposureView, GrowthCurveView, MarketDistributionView } from './PlatformReports';



interface SeriesPoint {
  date: string;
  ggr: number;
  bets: number;
  deposits: number;
  withdrawals: number;
  newUsers: number;
}

interface TopGame {
  game: string;
  bets: number;
  ggr: number;
}

interface Summary {
  ggr: number;
  bets: number;
  deposits: number;
  withdrawals: number;
  newUsers: number;
}

interface ReportsData {
  rangeDays: number;
  series: SeriesPoint[];
  topGames: TopGame[];
  summary: Summary;
}

const RANGE_OPTIONS = [
  { value: 7, label: '近7天' },
  { value: 30, label: '近30天' },
  { value: 90, label: '近90天' },
];

function fmtNum(n: number): string {
  return new Intl.NumberFormat('en-US').format(Math.round(n));
}

function fmtAmount(n: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n);
}

// 平台操作员只看跨租户经营大盘;财务六视图为 tenantOnly(API 侧同样拒绝)。
export function ReportsClient({ isPlatform = false, tzText = 'UTC+8', initialData, initialView = 'overview', initialRange = 7 }: {
  isPlatform?: boolean; tzText?: string;
  /** **首屏报表数据,服务端直出**(2026-08-27)。 */
  initialData?: ReportsData | null;
  /**
   * 初始视图 / 周期,**由服务端从地址栏解析后传下来**。
   *
   * ⚠️ 这不只是为了直出数据 —— 原来这两个 state 用 `useState(() => new URLSearchParams(
   * window.location.search)…)` 初始化,而**服务端渲染时 `window` 不存在、拿到的是默认值**,
   * 客户端水合时拿到的是地址栏里的真值。带 `?range=30` 打开这一页时两边初值不同 =
   * 水合不一致(React 会丢掉服务端 HTML 整棵重画,而页面看起来完全正常)。
   * 现在由服务端解析一次、当 props 传下来,两边必然相同。
   */
  initialView?: string;
  initialRange?: number;
}) {
  const { message } = App.useApp();
  // **视图与周期进 URL**(2026-07-31 批 4,蓝图批 3 的「报表锚点化」):
  // 运营要把某张报表发给同事时,原来只能说「你点报表分析,再点活动 ROI,再选近 30 天」。
  // 现在 ?view=roi&range=30 直接可达,浏览器前进/后退也按预期工作。
  // 用 replaceState 而不是路由跳转 —— 切视图不该在历史里堆一堆条目。
  // 初值来自服务端解析的地址栏(见上面 props 的说明)—— **不许再读 `window`**,
  // 那会让服务端与客户端的首渲染取到不同的值。
  const [view, setView] = useState<string>(initialView);
  const [range, setRange] = useState<number>(initialRange);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const q = new URLSearchParams(window.location.search);
    q.set('view', view); q.set('range', String(range));
    window.history.replaceState(null, '', `${window.location.pathname}?${q}`);
  }, [view, range]);
  const [data, setData] = useState<ReportsData | null>(initialData ?? null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (r: number) => {
      setLoading(true);
      try {
        const res = await fetch(`/api/admin/reports?range=${r}`);
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '加载失败');
        setData(json.data as ReportsData);
      } catch (e) {
        message.error(e instanceof Error ? e.message : '加载失败');
      } finally {
        setLoading(false);
      }
    },
    [message],
  );

  // 首屏已由服务端直出(周期 = `initialRange`),挂载时**不再重复拉一次**;换周期照常拉。
  const seeded = useRef(!!initialData);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    load(range);
  }, [load, range]);

  const series = data?.series ?? [];
  const ggrData = series.map((s) => ({ label: s.date.slice(5), value: s.ggr }));
  const depositsData = series.map((s) => ({ label: s.date.slice(5), value: s.deposits }));
  const withdrawalsData = series.map((s) => ({ label: s.date.slice(5), value: s.withdrawals }));
  const betsData = series.map((s) => ({ label: s.date.slice(5), value: s.bets }));

  const summary = data?.summary;

  const topGameColumns: ColumnsType<TopGame> = [
    { title: '游戏', dataIndex: 'game', key: 'game', width: COL_NAME, ellipsis: true },
    {
      title: '投注笔数',
      dataIndex: 'bets',
      key: 'bets',
      width: COL.num,
      align: 'right',
      render: (v: number) => fmtNum(v),
    },
    {
      title: '盈亏',
      dataIndex: 'ggr',
      key: 'ggr',
      width: COL.money,
      align: 'right',
      render: (v: number) => (
        <span style={{ color: v >= 0 ? '#16a34a' : '#ef4444' }}>{fmtAmount(v)}</span>
      ),
    },
  ];

  return (
    <div>
      {/* 页头在 Space 容器**外** —— 放进 size="large" 的 Space 会让页头下方间距叠成 40px
          (2026-07-31 用户验收指出过,规范已写死)。 */}
      <AdminPageHeader
        title="报表分析"
        desc={`经营数据的趋势与下钻;金额单位 USD。切换视图看不同主题,右侧选统计周期。所有日期按${isPlatform ? '各租户各自的时区' : `租户时区 ${tzText}`}归日。`}
      />
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Space wrap>
        <Segmented options={isPlatform ? PLATFORM_REPORT_VIEWS : TENANT_REPORT_VIEWS} value={view} onChange={(v) => setView(String(v))} />
        {!['monthly', 'concentration', 'growth'].includes(view) && <Segmented options={RANGE_OPTIONS} value={range} onChange={(v) => setRange(Number(v))} />}
      </Space>

      {isPlatform && view === 'pbridge' && <PlatformBridgeView range={range} />}
      {isPlatform && view === 'monthly' && <MonthlySettlementView />}
      {isPlatform && view === 'quality' && <QualityCompareView range={range} />}
      {isPlatform && view === 'rtp' && <GameRtpView range={range} />}
      {isPlatform && view === 'concentration' && <ConcentrationView />}
      {isPlatform && view === 'fundflow' && <FundFlowCompareView range={range} />}
      {isPlatform && view === 'exposure' && <RiskExposureView range={range} />}
      {isPlatform && view === 'growth' && <GrowthCurveView />}
      {isPlatform && view === 'market' && <MarketDistributionView />}

      {view === 'bridge' && <FundBridgeView range={range} />}
      {view === 'flow' && <FundFlowView range={range} />}
      {view === 'players' && <PlayerValueView />}
      {view === 'retention' && <RetentionView range={range} />}
      {view === 'roi' && <CampaignRoiView range={range} />}
      {view === 'loyalty' && <LoyaltyCostView range={range} />}
      {view === 'channels' && <AcquisitionChannelsView range={range} />}

      {view === 'overview' && (<>
      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={8} xl={4}>
          <Card>
            <Statistic
              title="平台盈亏 (GGR)"
              value={summary ? fmtAmount(summary.ggr) : '—'}
              valueStyle={
                summary ? { color: summary.ggr >= 0 ? '#16a34a' : '#ef4444' } : undefined
              }
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8} xl={5}>
          <Card>
            <Statistic title="投注笔数" value={summary ? fmtNum(summary.bets) : '—'} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8} xl={5}>
          <Card>
            <Statistic title="充值" value={summary ? fmtAmount(summary.deposits) : '—'} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8} xl={5}>
          <Card>
            <Statistic title="提现" value={summary ? fmtAmount(summary.withdrawals) : '—'} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8} xl={5}>
          <Card>
            <Statistic title="新增用户" value={summary ? fmtNum(summary.newUsers) : '—'} />
          </Card>
        </Col>
      </Row>

      <Card title="每日盈亏 (GGR)" loading={loading && !data}>
        <LineChart data={ggrData} color="#16a34a" height={220} unit="" emptyText="所选周期内没有已结算的投注,算不出每日盈亏" />
      </Card>

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Card title="每日充值" loading={loading && !data}>
            <LineChart data={depositsData} color="#16a34a" height={200} unit="" emptyText="所选周期内没有已到账的充值" />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card title="每日提现" loading={loading && !data}>
            <LineChart data={withdrawalsData} color="#ef4444" height={200} unit="" emptyText="所选周期内没有已出款的提现" />
          </Card>
        </Col>
      </Row>

      <Card title="每日投注" loading={loading && !data}>
        <BarChart data={betsData} color="#16a34a" height={220} unit="" emptyText="所选周期内没有玩家投注" />
      </Card>

      <Card title="热门游戏" styles={{ body: { padding: 0 } }}>
        <Table<TopGame>
          rowKey="game"
          columns={topGameColumns}
          scroll={{ x: sumColumnWidths(topGameColumns) }}
          dataSource={data?.topGames ?? []}
          loading={loading && !data}
          pagination={false}
         locale={{ emptyText: <AdminEmpty text="所选周期内还没有玩家投注,热门游戏榜要有投注才排得出来" /> }}/>
      </Card>
      </>)}
    </Space>
    </div>
  );
}
