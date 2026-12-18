'use client';
import { AdminEmpty, fmtUsd } from '@/components/admin';
import { useCallback, useEffect, useState } from 'react';
import { Card, Col, Row, Segmented, Space, Statistic, Table, Tag, Typography, Spin } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { LineChart } from '@/components/charts/LineChart';
import { BarChart } from '@/components/charts/BarChart';
import { countryName } from '@/lib/geoTiers';

const { Text } = Typography;
// 金额一律走共用件(2026-09-01 后台金额普查):此前这里是私有的 `Number(s)/100`,
// **浮点参与金额换算**,资金规范第一条禁止它,大额还会掉精度。`fmtUsd` 走 BigInt。
// `?? 0` 保留原行为:空值显示 $0.00,而不是 fmtUsd 默认的破折号。
const usd = (s: string | number | null | undefined) => fmtUsd(s ?? 0);
const money = (s: string) => Number(s ?? 0) / 100;
const pct = (bps: number | null) => bps == null ? '—' : `${(bps / 100).toFixed(1)}%`;

function usePlatform<T>(view: string, qs: string) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await fetch(`/api/admin/reports/platform?view=${view}&${qs}`).then((r) => r.json());
      if (j.ok) setData(j.data);
    } finally { setLoading(false); }
  }, [view, qs]);
  useEffect(() => { load(); }, [load]);
  return { data, loading };
}

// ── 平台毛利桥·按租户下钻 ─────────────────────────────────────────────────────
interface BridgeRow {
  tenantId: string; name: string; slug: string; status: string;
  handleCents: string; ggrCents: string; houseAdjustCents: string; feeIncomeCents: string;
  marketingCostCents: string; grossMarginCents: string; netDepositCents: string;
  marginRateBps: number | null; marketingRateBps: number | null; holdRateBps: number | null;
}
interface BridgeData {
  rows: BridgeRow[];
  totals: { ggrCents: string; houseAdjustCents: string; feeIncomeCents: string; marketingCostCents: string; grossMarginCents: string; handleCents: string; netDepositCents: string; marginRateBps: number | null; holdRateBps: number | null };
}

export function PlatformBridgeView({ range }: { range: number }) {
  const { data, loading } = usePlatform<BridgeData>('bridge', `range=${range}`);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const t = data.totals;
  const signed = (s: string) => <Text style={{ color: money(s) >= 0 ? '#3f8600' : '#cf1322' }}>{usd(s)}</Text>;
  const cols: ColumnsType<BridgeRow> = [
    { title: '租户', dataIndex: 'name', render: (v, r) => <>{v} {r.status !== 'ACTIVE' && <Tag color="red">停用</Tag>}<div><Text type="secondary" style={{ fontSize: 12 }}>{r.slug}</Text></div></> },
    { title: '投注额', dataIndex: 'handleCents', align: 'right', render: usd },
    { title: 'GGR', dataIndex: 'ggrCents', align: 'right', render: signed, sorter: (a, b) => money(a.ggrCents) - money(b.ggrCents) },
    { title: 'hold率', dataIndex: 'holdRateBps', align: 'right', width: 76, render: pct },
    { title: '手续费', dataIndex: 'feeIncomeCents', align: 'right', render: usd },
    { title: '冲正回收', dataIndex: 'houseAdjustCents', align: 'right', render: usd },
    { title: '营销成本', dataIndex: 'marketingCostCents', align: 'right', render: (v) => <Text style={{ color: '#cf1322' }}>{usd(v)}</Text> },
    { title: '营销率', dataIndex: 'marketingRateBps', align: 'right', width: 76, render: pct },
    { title: '运营毛利', dataIndex: 'grossMarginCents', align: 'right', render: (v) => <Text strong>{signed(v)}</Text>, sorter: (a, b) => money(a.grossMarginCents) - money(b.grossMarginCents), defaultSortOrder: 'descend' },
    { title: '毛利率', dataIndex: 'marginRateBps', align: 'right', width: 76, render: (v: number | null) => <Text strong style={{ color: v != null && v < 0 ? '#cf1322' : '#1677ff' }}>{pct(v)}</Text> },
  ];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        账本口径(双分录 Posting,与租户侧资金毛利桥同源,已取代旧浮点近似)。<b>运营毛利</b> = GGR + 冲正回收 + 手续费 − 营销成本;<b>毛利率</b> = 毛利÷GGR;<b>hold率</b> = GGR÷投注额。金额限 USD。
      </Typography.Paragraph>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}><Card size="small"><Statistic title="平台运营毛利" value={usd(t.grossMarginCents)} valueStyle={{ color: money(t.grossMarginCents) >= 0 ? '#3f8600' : '#cf1322' }} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="平台 GGR" value={usd(t.ggrCents)} valueStyle={{ color: money(t.ggrCents) >= 0 ? '#3f8600' : '#cf1322' }} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="营销成本" value={usd(t.marketingCostCents)} valueStyle={{ color: '#cf1322' }} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="平台毛利率" value={pct(t.marginRateBps)} valueStyle={{ color: '#1677ff' }} /></Card></Col>
      </Row>
      <Card size="small" title="各租户毛利下钻(按运营毛利降序)">
        <Table rowKey="tenantId" size="small" columns={cols} dataSource={data.rows} pagination={false} scroll={{ x: 1000 }}  locale={{ emptyText: <AdminEmpty text="所选周期内没有租户产生经营数据" /> }}/>
      </Card>
    </>
  );
}

// ── 月度可结算 GGR ────────────────────────────────────────────────────────────
interface MonthlyTenant {
  tenantId: string; name: string; slug: string;
  byMonth: { month: string; settleableGgrCents: string }[];
  totalSettleableGgrCents: string; netDepositCents: string;
}
interface MonthlyData {
  months: string[];
  tenants: MonthlyTenant[];
  monthTotals: { month: string; settleableGgrCents: string }[];
}

const MONTH_OPTIONS = [3, 6, 12];

export function MonthlySettlementView() {
  const [months, setMonths] = useState(6);
  const { data, loading } = usePlatform<MonthlyData>('monthly', `months=${months}`);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const cell = (s: string) => <Text style={{ color: money(s) >= 0 ? undefined : '#cf1322', fontVariantNumeric: 'tabular-nums' }}>{usd(s)}</Text>;
  // 透视表:行=租户,列=各月可结算 GGR + 合计。
  const cols: ColumnsType<MonthlyTenant> = [
    { title: '租户', dataIndex: 'name', fixed: 'left', width: 150, render: (v, r) => <>{v}<div><Text type="secondary" style={{ fontSize: 12 }}>{r.slug}</Text></div></> },
    ...data.months.map((mo, i) => ({
      title: mo, key: mo, align: 'right' as const,
      render: (_v: unknown, r: MonthlyTenant) => cell(r.byMonth[i]?.settleableGgrCents ?? '0'),
    })),
    { title: '合计', dataIndex: 'totalSettleableGgrCents', align: 'right', fixed: 'right', width: 120, render: (v: string) => <Text strong>{cell(v)}</Text> },
  ];
  const grandTotal = data.monthTotals.reduce((s, m) => s + Number(m.settleableGgrCents), 0);
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        计费地基。<b>可结算 GGR</b> = HOUSE(投注 + 派彩 + <b>结算冲正</b>),按账本事件时间归自然月——跨月冲正自动落在冲正月,分成口径无争议。金额限 USD。
        <span style={{ marginInlineStart: 12 }}>{MONTH_OPTIONS.map((m) => (
          <Tag key={m} color={m === months ? 'blue' : 'default'} style={{ cursor: 'pointer' }} onClick={() => setMonths(m)}>近 {m} 月</Tag>
        ))}</span>
      </Typography.Paragraph>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={8}><Card size="small"><Statistic title={`可结算 GGR 合计(近 ${months} 月)`} value={usd(grandTotal)} valueStyle={{ color: grandTotal >= 0 ? '#3f8600' : '#cf1322' }} /></Card></Col>
        <Col xs={12} md={8}><Card size="small"><Statistic title="计费租户数" value={data.tenants.length} /></Card></Col>
        <Col xs={12} md={8}><Card size="small"><Statistic title="最新月" value={data.monthTotals.length ? usd(data.monthTotals[data.monthTotals.length - 1].settleableGgrCents) : '—'} /></Card></Col>
      </Row>
      <Card size="small" title="月度可结算 GGR(租户 × 月透视)">
        <Table
          rowKey="tenantId" size="small" columns={cols} dataSource={data.tenants} pagination={false}
          scroll={{ x: 200 + data.months.length * 110 }}
          summary={() => (
            <Table.Summary fixed>
              <Table.Summary.Row>
                <Table.Summary.Cell index={0}><Text strong>月合计</Text></Table.Summary.Cell>
                {data.monthTotals.map((mt, i) => (
                  <Table.Summary.Cell index={i + 1} key={mt.month} align="right"><Text strong>{cell(mt.settleableGgrCents)}</Text></Table.Summary.Cell>
                ))}
                <Table.Summary.Cell index={data.months.length + 1} align="right"><Text strong>{usd(grandTotal)}</Text></Table.Summary.Cell>
              </Table.Summary.Row>
            </Table.Summary>
          )}
         locale={{ emptyText: <AdminEmpty text="还没有可结算的月度 GGR —— 需要至少一个完整自然月的结算数据" /> }}/>
      </Card>
    </>
  );
}

// ── 运营质量对比 ──────────────────────────────────────────────────────────────
interface QualityRow {
  tenantId: string; name: string; slug: string;
  activePlayers: number; payingPlayers: number; engagedPlayers: number; totalUsers: number;
  payRateBps: number | null; arppuCents: string | null; marketingRateBps: number | null;
  rebateRateBps: number | null; whaleTop5ShareBps: number | null; d7Bps: number | null; d7Cohort: number;
}
interface QualityData { rows: QualityRow[] }

export function QualityCompareView({ range }: { range: number }) {
  const { data, loading } = usePlatform<QualityData>('quality', `range=${range}`);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const cols: ColumnsType<QualityRow> = [
    { title: '租户', dataIndex: 'name', fixed: 'left', width: 130, render: (v, r) => <>{v}<div><Text type="secondary" style={{ fontSize: 12 }}>{r.slug}</Text></div></> },
    { title: '活跃', dataIndex: 'activePlayers', align: 'right', sorter: (a, b) => a.activePlayers - b.activePlayers, defaultSortOrder: 'descend' },
    { title: '付费', dataIndex: 'payingPlayers', align: 'right' },
    { title: '付费率', dataIndex: 'payRateBps', align: 'right', render: pct },
    { title: 'ARPPU', dataIndex: 'arppuCents', align: 'right', render: (v: string | null) => v == null ? '—' : usd(v) },
    { title: 'D7留存', dataIndex: 'd7Bps', align: 'right', render: (v: number | null, r) => v == null ? <Text type="secondary">样本不足</Text> : <>{pct(v)}<Text type="secondary" style={{ fontSize: 11 }}> /{r.d7Cohort}</Text></> },
    { title: '营销成本率', dataIndex: 'marketingRateBps', align: 'right', render: (v: number | null) => v == null ? '—' : <Text style={{ color: v > 5000 ? '#cf1322' : undefined }}>{pct(v)}</Text> },
    { title: '返水实际率', dataIndex: 'rebateRateBps', align: 'right', render: pct },
    { title: '大户依赖(Top5)', dataIndex: 'whaleTop5ShareBps', align: 'right', render: (v: number | null) => v == null ? '—' : <Text style={{ color: v >= 8000 ? '#cf1322' : v >= 6000 ? '#d46b08' : undefined }}>{pct(v)}</Text> },
  ];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        质量比率(看运营能力,不看盘子大小)。<b>付费率</b>=付费/参与(下注∪充值);<b>ARPPU</b>=净存款/付费玩家;<b>D7留存</b>=注册满7天队列中7天内下注比例;<b>营销成本率</b>=营销/GGR;<b>大户依赖</b>=Top5正贡献玩家占比(≥80% 标红=过度依赖大户)。账本口径,金额限 USD。
      </Typography.Paragraph>
      <Card size="small" title="各租户运营质量">
        <Table rowKey="tenantId" size="small" columns={cols} dataSource={data.rows} pagination={false} scroll={{ x: 980 }}  locale={{ emptyText: <AdminEmpty text="所选周期内没有租户产生足够的运营数据做对比" /> }}/>
      </Card>
    </>
  );
}

// ── 跨租户游戏 RTP 异常 ───────────────────────────────────────────────────────
interface RtpRow {
  tenantId: string; name: string; slug: string; category: 'self' | 'lottery' | 'provider'; game: string;
  betCount: number; handleCents: string; payoutCents: string;
  actualRtpBps: number | null; theoreticalRtpBps: number | null; deviationBps: number | null;
  sampleSufficient: boolean; anomaly: boolean;
}
interface RtpData { rows: RtpRow[]; anomalyCount: number }
const CAT_LABEL: Record<string, string> = { self: '平台', lottery: '六合彩', provider: '三方' };

export function GameRtpView({ range }: { range: number }) {
  const { data, loading } = usePlatform<RtpData>('rtp', `range=${range}`);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const cols: ColumnsType<RtpRow> = [
    { title: '租户', dataIndex: 'name', render: (v, r) => <>{v}<div><Text type="secondary" style={{ fontSize: 12 }}>{r.slug}</Text></div></> },
    { title: '游戏', dataIndex: 'game', render: (v, r) => <>{v} <Tag>{CAT_LABEL[r.category]}</Tag></> },
    { title: '注数', dataIndex: 'betCount', align: 'right' },
    { title: '投注额', dataIndex: 'handleCents', align: 'right', render: usd },
    { title: '实际RTP', dataIndex: 'actualRtpBps', align: 'right', render: (v: number | null, r) => v == null ? '—' : <Text strong style={{ color: r.anomaly ? '#cf1322' : undefined }}>{pct(v)}</Text> },
    { title: '理论RTP', dataIndex: 'theoreticalRtpBps', align: 'right', render: (v: number | null) => v == null ? <Text type="secondary">无基线</Text> : pct(v) },
    { title: '偏离', dataIndex: 'deviationBps', align: 'right', render: (v: number | null) => v == null ? '—' : <Text style={{ color: Math.abs(v) >= 500 ? '#cf1322' : undefined }}>{v > 0 ? '+' : ''}{(v / 100).toFixed(1)}%</Text> },
    { title: '状态', key: 'st', render: (_v, r) => !r.sampleSufficient ? <Tag>样本不足</Tag> : r.anomaly ? <Tag color="red">异常</Tag> : <Tag color="green">正常</Tag> },
  ];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        跨租户 RTP 监控(赔率配错/被套利的信号)。理论基线分档:<b>平台</b>=1−庄家优势(注册表);<b>六合彩特码</b>=赔率×(1/49);<b>三方</b>无理论(供应商定,仅看实际是否&gt;100%)。样本门槛=窗口投注额≥$1000(不足不判异常)。异常=样本足且(有理论:偏离≥5%;无理论:实际RTP&gt;100%)。
      </Typography.Paragraph>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={8}><Card size="small"><Statistic title="异常项" value={data.anomalyCount} valueStyle={{ color: data.anomalyCount > 0 ? '#cf1322' : '#3f8600' }} /></Card></Col>
        <Col xs={12} md={8}><Card size="small"><Statistic title="监控条目" value={data.rows.length} /></Card></Col>
      </Row>
      <Card size="small" title="游戏 RTP 明细(异常置顶)">
        <Table rowKey={(r) => `${r.tenantId}|${r.game}`} size="small" columns={cols} dataSource={data.rows} pagination={{ pageSize: 15, size: 'small' }} scroll={{ x: 820 }}  locale={{ emptyText: <AdminEmpty text="所选周期内没有游戏产生投注,无法计算 RTP" /> }}/>
      </Card>
    </>
  );
}

// ── 收入集中度趋势 ────────────────────────────────────────────────────────────
interface ConcData { trend: { week: string; top1Bps: number | null; top1Name: string | null; top3Bps: number | null; activeTenants: number }[] }
export function ConcentrationView() {
  const { data, loading } = usePlatform<ConcData>('concentration', 'weeks=12');
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const cols: ColumnsType<ConcData['trend'][number]> = [
    { title: '周', dataIndex: 'week' },
    { title: '活跃租户', dataIndex: 'activeTenants', align: 'right' },
    { title: 'Top1 占比', dataIndex: 'top1Bps', align: 'right', render: (v: number | null, r) => <>{pct(v)} {r.top1Name && <Text type="secondary" style={{ fontSize: 12 }}>({r.top1Name})</Text>}</> },
    { title: 'Top3 占比', dataIndex: 'top3Bps', align: 'right', render: pct },
  ];
  const last = data.trend[data.trend.length - 1];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        平台对单一租户的依赖在加深还是分散。每周<b>正 GGR</b> 部分的 Top1/Top3 份额;上行 = 集中度升高 = 依赖风险加大。
      </Typography.Paragraph>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={8}><Card size="small"><Statistic title="最新周 Top1 占比" value={pct(last?.top1Bps ?? null)} valueStyle={{ color: (last?.top1Bps ?? 0) >= 7000 ? '#cf1322' : undefined }} /></Card></Col>
        <Col xs={12} md={8}><Card size="small"><Statistic title="最新周 Top3 占比" value={pct(last?.top3Bps ?? null)} /></Card></Col>
        <Col xs={12} md={8}><Card size="small"><Statistic title="活跃租户" value={last?.activeTenants ?? 0} /></Card></Col>
      </Row>
      <Card size="small" title="Top1 集中度趋势(%)" style={{ marginBottom: 12 }}>
        <LineChart data={data.trend.filter((t) => t.top1Bps != null).map((t) => ({ label: t.week.slice(5), value: (t.top1Bps ?? 0) / 100 }))} color="#cf1322" unit="%" emptyText="所选周期内没有足够的周数据算集中度" />
      </Card>
      <Card size="small" title="逐周集中度"><Table rowKey="week" size="small" columns={cols} dataSource={data.trend} pagination={false}  locale={{ emptyText: <AdminEmpty text="所选周期内没有足够的周数据算集中度 —— 至少需要一个完整周" /> }}/></Card>
    </>
  );
}

// ── 充提基础设施质量对比 ──────────────────────────────────────────────────────
interface FlowRow {
  tenantId: string; name: string; slug: string;
  depositTotal: number; depositCredited: number; depositCreditedCents: string; depositSuccessBps: number | null; avgCreditSec: number | null;
  withdrawalTotal: number; withdrawalCompleted: number; withdrawalRejected: number; withdrawalCompleteBps: number | null; avgPayoutSec: number | null;
}
interface FlowData { rows: FlowRow[] }
const dur = (s: number | null) => s == null ? '—' : s < 60 ? `${Math.round(s)}秒` : s < 3600 ? `${(s / 60).toFixed(1)}分` : `${(s / 3600).toFixed(1)}时`;

export function FundFlowCompareView({ range }: { range: number }) {
  const { data, loading } = usePlatform<FlowData>('fundflow', `range=${range}`);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const cols: ColumnsType<FlowRow> = [
    { title: '租户', dataIndex: 'name', render: (v, r) => <>{v}<div><Text type="secondary" style={{ fontSize: 12 }}>{r.slug}</Text></div></> },
    { title: '充值订单', dataIndex: 'depositTotal', align: 'right' },
    { title: '充值成功率', dataIndex: 'depositSuccessBps', align: 'right', render: (v: number | null) => v == null ? '—' : <Text style={{ color: v < 8000 ? '#d46b08' : undefined }}>{pct(v)}</Text> },
    { title: '平均到账', dataIndex: 'avgCreditSec', align: 'right', render: dur },
    { title: '入账金额', dataIndex: 'depositCreditedCents', align: 'right', render: usd },
    { title: '提现单', dataIndex: 'withdrawalTotal', align: 'right' },
    { title: '完成率', dataIndex: 'withdrawalCompleteBps', align: 'right', render: pct },
    { title: '驳回', dataIndex: 'withdrawalRejected', align: 'right' },
    { title: '平均出款时长', dataIndex: 'avgPayoutSec', align: 'right', render: dur },
  ];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        谁的托管/RPC 配置在损害玩家体验(充值到账慢=流失)。与「服务状况」互补:那边看服务活没活,这边看好不好。出款时长按状态更新时间近似。
      </Typography.Paragraph>
      <Card size="small" title="各租户充提质量"><Table rowKey="tenantId" size="small" columns={cols} dataSource={data.rows} pagination={false} scroll={{ x: 900 }}  locale={{ emptyText: <AdminEmpty text="所选周期内没有充提发生" /> }}/></Card>
    </>
  );
}

// ── 平台风险敞口汇总 ──────────────────────────────────────────────────────────
interface ExpRow {
  tenantId: string; name: string; slug: string;
  pendingWithdrawalCount: number; pendingWithdrawalCents: string;
  lotteryExposureCount: number; lotteryExposureCents: string;
  reversalIssueCount: number; voidAfterCloseIssueCount: number; consecutiveNegDays: number;
}
interface ExpData {
  rows: ExpRow[];
  sharedAddresses: { address: string; tenants: number; users: number; totalCents: string }[];
  sharedTruncated: boolean;
  totals: { pendingWithdrawalCents: string; lotteryExposureCents: string; crossTenantAddresses: number };
}
export function RiskExposureView({ range }: { range: number }) {
  const { data, loading } = usePlatform<ExpData>('exposure', `range=${range}`);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const t = data.totals;
  const cols: ColumnsType<ExpRow> = [
    { title: '租户', dataIndex: 'name', render: (v, r) => <>{v}<div><Text type="secondary" style={{ fontSize: 12 }}>{r.slug}</Text></div></> },
    { title: '未决提现', dataIndex: 'pendingWithdrawalCents', align: 'right', render: (v: string, r) => <>{usd(v)} <Text type="secondary" style={{ fontSize: 12 }}>({r.pendingWithdrawalCount})</Text></> },
    { title: '六合彩敞口', dataIndex: 'lotteryExposureCents', align: 'right', render: (v: string, r) => <>{usd(v)} <Text type="secondary" style={{ fontSize: 12 }}>({r.lotteryExposureCount})</Text></> },
    // 两列**单位都是期**(一期多少玩家都算 1),所以列名各自写明「(期)」——
    // 并排放着而单位不同的话,超管读到的是「冲正 50 次 vs 封盘后作废 1 次」,
    // 而真实是 1 比 1(审核件 R-4)。0 也渲染成 0,不让格子空掉。
    { title: '冲正(期)', dataIndex: 'reversalIssueCount', align: 'right', render: (v: number) => v > 0 ? <Text style={{ color: '#d46b08' }}>{v}</Text> : v },
    { title: '封盘后作废(期)', dataIndex: 'voidAfterCloseIssueCount', align: 'right', render: (v: number) => v > 0 ? <Text style={{ color: '#d46b08' }}>{v}</Text> : v },
    { title: '连续负GGR天', dataIndex: 'consecutiveNegDays', align: 'right', render: (v: number) => v >= 3 ? <Tag color="red">{v}</Tag> : v > 0 ? <Tag color="orange">{v}</Tag> : v },
  ];
  const addrCols: ColumnsType<ExpData['sharedAddresses'][number]> = [
    { title: '提现地址', dataIndex: 'address', render: (v: string) => <Text code style={{ fontSize: 12 }}>{v.slice(0, 10)}…{v.slice(-6)}</Text> },
    { title: '涉及租户', dataIndex: 'tenants', align: 'right', render: (v: number) => v >= 2 ? <Tag color="red">{v}</Tag> : v },
    { title: '涉及玩家', dataIndex: 'users', align: 'right' },
    { title: '累计提现', dataIndex: 'totalCents', align: 'right', render: usd },
  ];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        平台层面资金/声誉风险集中在哪。<b>未决提现</b>=申请中/处理中(资金已冻结待放行);<b>六合彩敞口</b>=未结算注单潜在派彩;<b>冲正</b>=已结算的期次被整期冲正;<b>封盘后作废</b>=已封盘/已录号的期次被作废退款(看了结果再作废对庄家不利的那一期,是最容易被滥用的一个出口;投注中作废属正常运营,不计在内)。这两列都<b>按期算</b>,一期里有多少玩家都只算一次。<b>跨租户共享地址</b>=同一提现地址被 ≥2 租户或 ≥3 玩家使用(团伙/资金归集信号,只有平台看得见)。
      </Typography.Paragraph>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={8}><Card size="small"><Statistic title="未决提现合计" value={usd(t.pendingWithdrawalCents)} /></Card></Col>
        <Col xs={12} md={8}><Card size="small"><Statistic title="六合彩敞口合计" value={usd(t.lotteryExposureCents)} /></Card></Col>
        <Col xs={12} md={8}><Card size="small"><Statistic title="跨租户共享地址" value={t.crossTenantAddresses} valueStyle={{ color: t.crossTenantAddresses > 0 ? '#cf1322' : '#3f8600' }} /></Card></Col>
      </Row>
      <Card size="small" title="各租户敞口" style={{ marginBottom: 12 }}><Table rowKey="tenantId" size="small" columns={cols} dataSource={data.rows} pagination={false} scroll={{ x: 720 }}  locale={{ emptyText: <AdminEmpty text="当前没有租户存在资金敞口" /> }}/></Card>
      <Card size="small" title={<>跨租户/多玩家共享提现地址 <Tag color={data.sharedAddresses.length ? 'red' : 'green'}>{data.sharedAddresses.length}</Tag></>}>
        <>
          {data.sharedTruncated && <Text type="warning" style={{ display: 'block', marginBottom: 8, fontSize: 12 }}>明细已达 50 条上限,可能还有更多(顶部「跨租户共享地址」为精确总数)。</Text>}
          <Table rowKey="address" size="small" columns={addrCols} dataSource={data.sharedAddresses} pagination={false}  locale={{ emptyText: <AdminEmpty text="没有跨租户或多玩家共享的提现地址 —— 出现共享地址通常意味着刷量或代付" /> }}/>
        </>
      </Card>
    </>
  );
}

// ── 租户成长曲线 ──────────────────────────────────────────────────────────────
interface GrowthTenant { tenantId: string; name: string; slug: string; weeksSinceSignup: number; points: { weekOffset: number; ggrCents: string; activeDayUsers: number }[] }
interface GrowthData { series: GrowthTenant[] }
export function GrowthCurveView() {
  const { data, loading } = usePlatform<GrowthData>('growth', 'weeks=12');
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  if (data.series.length === 0) return <AdminEmpty text="还没有成长数据 —— 需要租户开通满一周并产生投注才画得出爬坡曲线" />;
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        各租户按<b>开通日对齐</b>逐周 GGR 爬坡(样本少不求统计平均,逐租户看)。开通数周仍平坦 = 未起量,需扶持。横轴 = 开通后第 N 周。
      </Typography.Paragraph>
      <Row gutter={[12, 12]}>
        {data.series.map((s) => (
          <Col xs={24} lg={12} key={s.tenantId}>
            <Card size="small" title={<>{s.name} <Text type="secondary" style={{ fontSize: 12 }}>· 开通 {s.weeksSinceSignup} 周</Text></>}>
              <LineChart data={s.points.map((p) => ({ label: `W${p.weekOffset}`, value: Number(p.ggrCents) / 100 }))} color="#1677ff" unit="$" emptyText="该租户开通后还没有产生 GGR" />
            </Card>
          </Col>
        ))}
      </Row>
    </>
  );
}

interface MarketRow { tenantId: string; name: string; country: string | null; players: number }

/** 跨租户市场分布(平台侧)。口径可切「注册地 / 最近登录地」。 */
export function MarketDistributionView() {
  const [basis, setBasis] = useState<'signup' | 'last'>('signup');
  const { data, loading } = usePlatform<MarketRow[]>('market', `basis=${basis}`);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;

  const known = data.filter((r) => r.country);
  const unknown = data.filter((r) => !r.country).reduce((a, r) => a + r.players, 0);
  const total = data.reduce((a, r) => a + r.players, 0);

  // 按国家汇总(跨租户),再按租户明细。
  const byCountry = new Map<string, number>();
  for (const r of known) byCountry.set(r.country!, (byCountry.get(r.country!) ?? 0) + r.players);
  const countries = [...byCountry.entries()].sort((a, b) => b[1] - a[1]);

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        玩家来自哪些市场。<b>注册地</b>是账号首次注册时的 IP 归属国(只写一次),<b>最近登录地</b>会随出差或 VPN 变动。
        <b>「未识别」是一个真实的格子,不是空白</b> —— 它包含还没有登录记录的玩家、内网访问的玩家,以及地理数据集没覆盖到的地址。
      </Typography.Paragraph>
      <Space style={{ marginBottom: 12 }}>
        <Segmented
          value={basis} onChange={(v) => setBasis(v as 'signup' | 'last')}
          options={[{ value: 'signup', label: '按注册地' }, { value: 'last', label: '按最近登录地' }]}
        />
      </Space>
      {total === 0 ? (
        <AdminEmpty text="还没有玩家 —— 有玩家注册之后这里会显示他们来自哪些市场" />
      ) : (
        <Row gutter={[12, 12]}>
          <Col xs={24} lg={10}>
            <Card size="small" title={`全平台国家分布(共 ${total} 名玩家)`}>
              {countries.length === 0 ? (
                <AdminEmpty text="一个玩家的归属地都没识别出来 —— 多半是地理数据集还没导入(运维执行 npm run geoip:import)" />
              ) : (
                <BarChart
                  data={countries.slice(0, 12).map(([c, n]) => ({ label: countryName(c), value: n }))}
                  color="#1677ff" unit="人" emptyText="没有已识别归属地的玩家"
                />
              )}
              <Text type="secondary" style={{ fontSize: 12 }}>
                未识别 {unknown} 人（{total ? Math.round((unknown / total) * 100) : 0}%）
              </Text>
            </Card>
          </Col>
          <Col xs={24} lg={14}>
            <Card size="small" title="按租户 × 国家">
              <Table<MarketRow>
                rowKey={(r) => `${r.tenantId}-${r.country ?? 'none'}`}
                dataSource={data} size="middle" scroll={{ x: 'max-content' }}
                pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
                locale={{ emptyText: <AdminEmpty text="还没有玩家" /> }}
                columns={[
                  { title: '租户', dataIndex: 'name', width: 160 },
                  { title: '市场', dataIndex: 'country', width: 140,
                    render: (c: string | null) => (c ? countryName(c) : <Text type="secondary">未识别</Text>) },
                  { title: '玩家数', dataIndex: 'players', width: 100, align: 'right' as const },
                ]}
              />
            </Card>
          </Col>
        </Row>
      )}
    </>
  );
}
