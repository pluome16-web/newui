'use client';
import { conversionRate, isSmallSample } from '@/lib/acquisitionSpec';
import { AdminEmpty, useAdminTime, fmtUsd } from '@/components/admin';
import { useCallback, useEffect, useState } from 'react';
import { Card, Col, Row, Statistic, Table, Tag, Typography, Spin } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { LineChart } from '@/components/charts/LineChart';
import { VALUE_BAND_DICT, type ValueBand } from '@/lib/profileEngine';

const { Text } = Typography;
// 金额一律走共用件(2026-09-01 后台金额普查):此前这里是私有的 `Number(s)/100`,
// **浮点参与金额换算**,资金规范第一条禁止它,大额还会掉精度。`fmtUsd` 走 BigInt。
// `?? 0` 保留原行为:空值显示 $0.00,而不是 fmtUsd 默认的破折号。
const usd = (s: string | number | null | undefined) => fmtUsd(s ?? 0);
const money = (s: string) => Number(s ?? 0) / 100;

function useFinance<T>(view: string, range: number) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await fetch(`/api/admin/reports/finance?view=${view}&range=${range}`).then((r) => r.json());
      if (j.ok) setData(j.data);
    } finally { setLoading(false); }
  }, [view, range]);
  useEffect(() => { load(); }, [load]);
  return { data, loading };
}

// ── 资金毛利桥 ──────────────────────────────────────────────────────────────
interface BridgeData {
  ggrCents: string; houseAdjustCents: string; feeIncomeCents: string; marketingCostCents: string; grossMarginCents: string;
  depositCents: string; withdrawalCents: string; netDepositCents: string;
  costs: { reason: string; label: string; amountCents: string }[];
  trend: { date: string; netDepositCents: string; ggrCents: string }[];
}

export function FundBridgeView({ range }: { range: number }) {
  const { data, loading } = useFinance<BridgeData>('bridge', range);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  // 毛利桥各行(收入绿 / 成本红,末行毛利)。
  const rows: { label: string; cents: string; kind: 'in' | 'out' | 'total' }[] = [
    { label: '游戏净收入(GGR)', cents: data.ggrCents, kind: 'in' },
    { label: '结算冲正回收', cents: data.houseAdjustCents, kind: 'in' },
    { label: '提现手续费收入', cents: data.feeIncomeCents, kind: 'in' },
    { label: '减:营销成本(玩家实际到手)', cents: (-BigInt(data.marketingCostCents || '0')).toString(), kind: 'out' },
    { label: '运营毛利', cents: data.grossMarginCents, kind: 'total' },
  ];
  const costCols: ColumnsType<BridgeData['costs'][number]> = [
    { title: '营销项', dataIndex: 'label' },
    { title: '玩家实际到手成本', dataIndex: 'amountCents', align: 'right', render: usd },
  ];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        以<b>双分录账本</b>为单一真相(postings 恒和为 0,天然对账无误差)。营销成本按「玩家实际到手」口径(发放但未打够码/未领取不计)。金额限 USD 主流水。
      </Typography.Paragraph>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}><Card size="small"><Statistic title="运营毛利" value={usd(data.grossMarginCents)} valueStyle={{ color: money(data.grossMarginCents) >= 0 ? '#3f8600' : '#cf1322' }} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="游戏净收入 GGR" value={usd(data.ggrCents)} valueStyle={{ color: money(data.ggrCents) >= 0 ? '#3f8600' : '#cf1322' }} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="净存款(充−提)" value={usd(data.netDepositCents)} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="营销成本" value={usd(data.marketingCostCents)} valueStyle={{ color: '#cf1322' }} /></Card></Col>
      </Row>

      <Card size="small" title="毛利桥(账本口径)" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {rows.map((r) => (
            <div key={r.label} style={{ display: 'flex', justifyContent: 'space-between', padding: r.kind === 'total' ? '8px 4px 0' : '2px 4px', borderTop: r.kind === 'total' ? '1px solid #f0f0f0' : undefined }}>
              <span style={{ fontWeight: r.kind === 'total' ? 700 : 400, color: r.kind === 'total' ? undefined : 'var(--au-ink)' }}>{r.label}</span>
              <span className="tabular-nums" style={{ fontWeight: r.kind === 'total' ? 700 : 500, fontFamily: 'monospace', color: r.kind === 'total' ? (money(r.cents) >= 0 ? '#3f8600' : '#cf1322') : r.kind === 'out' ? '#cf1322' : '#3f8600' }}>{usd(r.cents)}</span>
            </div>
          ))}
        </div>
      </Card>

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={14}>
          <Card size="small" title="每日净存款 vs 游戏净收入($)">
            <LineChart data={data.trend.map((d) => ({ label: d.date.slice(5), value: money(d.netDepositCents) }))} color="#16a34a" unit="$" emptyText="所选周期内没有充提发生,算不出净存款" />
            <div style={{ marginTop: 8 }}><Text type="secondary" style={{ fontSize: 12 }}>绿线=净存款;下方明细为 GGR。</Text></div>
            <LineChart data={data.trend.map((d) => ({ label: d.date.slice(5), value: money(d.ggrCents) }))} color="#7c3aed" unit="$" height={160} emptyText="所选周期内没有已结算的投注" />
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Card size="small" title="营销成本明细"><Table rowKey="reason" size="small" columns={costCols} dataSource={data.costs.filter((c) => c.amountCents !== '0')} pagination={false}  locale={{ emptyText: <AdminEmpty text="所选周期内没有营销支出 —— 活动、返水、返佣、签到都没发过钱" /> }}/></Card>
        </Col>
      </Row>
    </>
  );
}

// ── 资金流转化 ──────────────────────────────────────────────────────────────
interface FlowData {
  deposit: {
    total: number; credited: number; creditedCents: string; successRateBps: number; avgCreditSec: number | null;
    byStatus: { status: string; count: number }[];
    byNetwork: { network: string | null; count: number; creditedCents: string }[];
  };
  withdrawal: {
    total: number; completed: number; completedCents: string; rejected: number;
    byStatus: { status: string; count: number; amountCents: string }[];
    byPayout: { payoutStatus: string; count: number }[];
  };
}
const DEP_STATUS: Record<string, string> = { CREATED: '待支付', CONFIRMING: '确认中', CREDITED: '已入账', EXPIRED: '已过期', FAILED: '失败', REVERSED: '已冲正' };
const WD_STATUS: Record<string, string> = { PENDING: '待处理', PROCESSING: '出款中', COMPLETED: '已完成', FAILED: '失败', CANCELLED: '已取消' };

export function FundFlowView({ range }: { range: number }) {
  const { data, loading } = useFinance<FlowData>('flow', range);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const d = data.deposit, w = data.withdrawal;
  const fmtSec = (s: number | null) => s == null ? '—' : s < 90 ? `${Math.round(s)} 秒` : s < 5400 ? `${Math.round(s / 60)} 分` : `${(s / 3600).toFixed(1)} 时`;
  const netCols: ColumnsType<FlowData['deposit']['byNetwork'][number]> = [
    { title: '链/方式', dataIndex: 'network', render: (v) => v ?? '法币' },
    { title: '成功笔数', dataIndex: 'count', align: 'right' },
    { title: '已入账', dataIndex: 'creditedCents', align: 'right', render: usd },
  ];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>充值订单漏斗(成功率/到账时长/按链)与提现处理分布。注:此处只统计走「充值订单」的入金,种子/手工补记不计(见毛利桥账本口径)。</Typography.Paragraph>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}><Card size="small"><Statistic title="充值成功率" value={`${(d.successRateBps / 100).toFixed(1)}%`} suffix={`(${d.credited}/${d.total})`} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="充值已入账" value={usd(d.creditedCents)} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="平均到账时长" value={fmtSec(d.avgCreditSec)} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="提现完成/拒撤" value={`${w.completed} / ${w.rejected}`} suffix={usd(w.completedCents)} /></Card></Col>
      </Row>
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <Card size="small" title="充值 · 按链/方式" style={{ marginBottom: 12 }}>
            <Table rowKey={(r) => r.network ?? 'fiat'} size="small" columns={netCols} dataSource={d.byNetwork} pagination={false}  locale={{ emptyText: <AdminEmpty text="所选周期内没有已到账的充值" /> }}/>
          </Card>
          <Card size="small" title="充值 · 状态分布">
            {d.byStatus.map((s) => <Tag key={s.status} style={{ marginBottom: 6 }} color={s.status === 'CREDITED' ? 'green' : s.status === 'EXPIRED' || s.status === 'FAILED' ? 'red' : 'default'}>{DEP_STATUS[s.status] ?? s.status} · {s.count}</Tag>)}
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="提现 · 状态分布" style={{ marginBottom: 12 }}>
            {w.byStatus.map((s) => <Tag key={s.status} style={{ marginBottom: 6 }} color={s.status === 'COMPLETED' ? 'green' : s.status === 'FAILED' || s.status === 'CANCELLED' ? 'red' : 'blue'}>{WD_STATUS[s.status] ?? s.status} · {s.count} · {usd(s.amountCents)}</Tag>)}
          </Card>
          <Card size="small" title="提现 · 链上出款状态">
            {w.byPayout.map((p) => <Tag key={p.payoutStatus} style={{ marginBottom: 6 }} color={p.payoutStatus === 'CONFIRMED' ? 'green' : p.payoutStatus === 'FAILED' ? 'red' : p.payoutStatus === 'NONE' ? 'default' : 'blue'}>{p.payoutStatus} · {p.count}</Tag>)}
          </Card>
        </Col>
      </Row>
    </>
  );
}

// ── 玩家价值分析 ────────────────────────────────────────────────────────────
// 分层口径已收编到画像 S/A/B/C(2026-07-29):鲸鱼/海豚/小鱼退役,标签从维度字典渲染。
interface PlayerRow { userId: string; username: string; vipLevel: number; status: string; createdAt: string | null; valueBand: ValueBand; lifecycle: string; depositCents: string; withdrawalCents: string; netDepositCents: string; ggrContribCents: string; lastBetAt: string | null; daysSinceBet: number | null }
interface PlayerData {
  summary: { totalPlayers: number; payingPlayers: number; netDepositCents: string; ggrContribCents: string };
  tiers: { key: ValueBand; count: number; netDepositCents: string }[];
  topValue: PlayerRow[];
  churn: PlayerRow[];
}
const daysAgo = (n: number | null) => n == null ? '从未下注' : n === 0 ? '今日' : `${n} 天前`;

export function PlayerValueView() {
  const { data, loading } = useFinance<PlayerData>('players', 0);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const s = data.summary;
  const valCols: ColumnsType<PlayerRow> = [
    { title: '玩家', dataIndex: 'username', render: (v, r) => <>{v} {r.vipLevel > 0 && <Tag color="gold">V{r.vipLevel}</Tag>}</> },
    { title: '净存款', dataIndex: 'netDepositCents', align: 'right', render: usd, sorter: (a, b) => money(a.netDepositCents) - money(b.netDepositCents), defaultSortOrder: 'descend' },
    { title: '平台GGR贡献', dataIndex: 'ggrContribCents', align: 'right', render: (v) => <Text style={{ color: money(v) >= 0 ? '#3f8600' : '#cf1322' }}>{usd(v)}</Text> },
    { title: '充值', dataIndex: 'depositCents', align: 'right', render: usd },
    { title: '提现', dataIndex: 'withdrawalCents', align: 'right', render: usd },
    { title: '最近下注', dataIndex: 'daysSinceBet', align: 'right', render: daysAgo },
  ];
  const churnCols: ColumnsType<PlayerRow> = [
    { title: '玩家', dataIndex: 'username', render: (v, r) => <>{v} <Tag>{VALUE_BAND_DICT[r.valueBand].label}</Tag></> },
    { title: '净存款', dataIndex: 'netDepositCents', align: 'right', render: usd },
    { title: '未活跃', dataIndex: 'daysSinceBet', align: 'right', render: (v) => <Text type="danger">{daysAgo(v)}</Text> },
  ];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>累计口径(不限区间)。净存款 = 充值 − 提现;平台 GGR 贡献 = 该玩家投注 − 派彩(&gt;0 平台赚)。账本口径。</Typography.Paragraph>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}><Card size="small"><Statistic title="总玩家(有账本)" value={s.totalPlayers} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="付费玩家(净存&gt;0)" value={s.payingPlayers} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="总净存款" value={usd(s.netDepositCents)} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="平台GGR贡献" value={usd(s.ggrContribCents)} valueStyle={{ color: money(s.ggrContribCents) >= 0 ? '#3f8600' : '#cf1322' }} /></Card></Col>
      </Row>
      <Card size="small" title="价值分层(画像 S/A/B/C 档)" style={{ marginBottom: 12 }}>
        <Row gutter={[12, 12]}>
          {data.tiers.map((t) => (
            <Col xs={12} md={4} key={t.key}><Card size="small" styles={{ body: { padding: 12 } }}>
              <Text type="secondary" style={{ fontSize: 12 }}>{VALUE_BAND_DICT[t.key].label} 档 · {VALUE_BAND_DICT[t.key].desc}</Text>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{t.count} 人</div>
              <Text type="secondary" style={{ fontSize: 12 }}>净存 {usd(t.netDepositCents)}</Text>
            </Card></Col>
          ))}
        </Row>
        <Text type="secondary" style={{ fontSize: 12 }}>
          口径升级(2026-07):原「按净存款一刀切」的鲸鱼/海豚/小鱼分层已退役,现与用户列表/画像抽屉同源(综合分,含活跃度;「画像维度配置」页可调阈值),分层人数与旧口径不可比。
        </Text>
      </Card>
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={15}><Card size="small" title="玩家价值榜(Top 30,按净存款)"><Table rowKey="userId" size="small" columns={valCols} dataSource={data.topValue} pagination={{ pageSize: 10, size: 'small' }}  locale={{ emptyText: <AdminEmpty text="所选周期内没有产生净存款的玩家" /> }}/></Card></Col>
        <Col xs={24} lg={9}>
          <Card size="small" title={<>流失预警 <Tag color="red">{data.churn.length}</Tag></>}>
            <Table rowKey="userId" size="small" columns={churnCols} dataSource={data.churn} pagination={{ pageSize: 10, size: 'small' }} locale={{ emptyText: <AdminEmpty text="没有高价值流失玩家 —— 这是好消息,不是没算出来" /> }} />
            <Text type="secondary" style={{ fontSize: 12 }}>生命周期为「衰退/流失」且价值档 ≥ B(画像口径,阈值见「画像维度配置」页)——建议召回。</Text>
          </Card>
        </Col>
      </Row>
    </>
  );
}

// ── 活动 ROI(奖金投放效益)──────────────────────────────────────────────────
interface RoiCampaign {
  campaignId: string | null; ruleId: string | null; name: string; trigger: string | null; triggerLabel: string; status: string | null;
  grants: number; players: number;
  grantedCents: string; convertedCents: string; forfeitedCents: string; wageringCents: string;
  /** 即时现金发放。**与 grantedCents 是两种钱,不许相加** —— 见列定义处的说明。 */
  cashCents: string; cashGrants: number;
  completed: number; active: number; forfeitedCount: number; costRateBps: number; completionBps: number;
}
interface RoiData {
  summary: { campaigns: number; grants: number; uniquePlayers: number; grantedCents: string; convertedCents: string; forfeitedCents: string; wageringCents: string; cashCents: string; completed: number };
  campaigns: RoiCampaign[];
  byTrigger: { trigger: string; label: string; grants: number; grantedCents: string; convertedCents: string; wageringCents: string; cashCents: string }[];
  trend: { date: string; grantedCents: string }[];
}
const STATUS_COLOR: Record<string, string> = { ACTIVE: 'green', PAUSED: 'orange', ENDED: 'default', DRAFT: 'blue' };
const leverage = (wagering: string, converted: string) => {
  const c = Number(converted ?? 0);
  return c > 0 ? Number(wagering ?? 0) / c : 0; // 每 $1 实际成本撬动的流水(展示比率,非金额运算)
};

export function CampaignRoiView({ range }: { range: number }) {
  const { data, loading } = useFinance<RoiData>('roi', range);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const s = data.summary;
  const cols: ColumnsType<RoiCampaign> = [
    { title: '活动', dataIndex: 'name', render: (v, r) => <>{v} {r.status && <Tag color={STATUS_COLOR[r.status] ?? 'default'}>{r.status}</Tag>}</> },
    { title: '触发', dataIndex: 'triggerLabel', width: 90 },
    { title: '玩家', dataIndex: 'players', align: 'right', width: 64 },
    { title: '名义发放', dataIndex: 'grantedCents', align: 'right', render: usd },
    // **现金发放独立一列,不并进「名义发放」**:锁定奖金要打够码转真金才成为成本,
    // 现金是发出去就是真金。合成一列会得到一个对应不上账本任何一笔的数。
    // 纯现金活动此前在这张表里一行都没有(不产生 BonusGrant),2026-08-08 补齐。
    { title: '现金发放', dataIndex: 'cashCents', align: 'right', render: (v: string) => (Number(v) > 0 ? <Text strong style={{ color: '#cf1322' }}>{usd(v)}</Text> : <Text type="secondary">—</Text>) },
    { title: '实际成本', dataIndex: 'convertedCents', align: 'right', render: (v) => <Text strong style={{ color: '#cf1322' }}>{usd(v)}</Text>, sorter: (a, b) => money(a.convertedCents) - money(b.convertedCents), defaultSortOrder: 'descend' },
    { title: '未兑付节省', dataIndex: 'forfeitedCents', align: 'right', render: (v) => <Text style={{ color: '#3f8600' }}>{usd(v)}</Text> },
    { title: '驱动打码', dataIndex: 'wageringCents', align: 'right', render: usd },
    { title: '成本率', dataIndex: 'costRateBps', align: 'right', width: 76, render: (v: number) => `${(v / 100).toFixed(1)}%` },
    { title: '完成率', dataIndex: 'completionBps', align: 'right', width: 76, render: (v: number) => `${(v / 100).toFixed(1)}%` },
    { title: '成本杠杆', dataIndex: 'ruleId', align: 'right', width: 84, render: (_v, r) => { const x = leverage(r.wageringCents, r.convertedCents); return x > 0 ? <Text strong style={{ color: '#1677ff' }}>{x.toFixed(1)}×</Text> : <Text type="secondary">—</Text>; } },
  ];
  const trigCols: ColumnsType<RoiData['byTrigger'][number]> = [
    { title: '触发类型', dataIndex: 'label' },
    { title: '发放笔数', dataIndex: 'grants', align: 'right' },
    { title: '名义发放', dataIndex: 'grantedCents', align: 'right', render: usd },
    { title: '现金发放', dataIndex: 'cashCents', align: 'right', render: (v: string) => (Number(v) > 0 ? <Text style={{ color: '#cf1322' }}>{usd(v)}</Text> : <Text type="secondary">—</Text>) },
    { title: '实际成本', dataIndex: 'convertedCents', align: 'right', render: (v) => <Text style={{ color: '#cf1322' }}>{usd(v)}</Text> },
    { title: '驱动打码', dataIndex: 'wageringCents', align: 'right', render: usd },
  ];
  const totalLeverage = leverage(s.wageringCents, s.convertedCents);
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        奖金投放效益(按发放日落区间)。<b>实际成本</b> = 奖金转真金到手(与资金桥 bonus_convert 同源,唯一真实现金支出);<b>未兑付节省</b> = 到期/撤销未花出去的部分;<b>成本杠杆</b> = 驱动打码 ÷ 实际成本;<b>现金发放</b> = 免打码的即时现金(亏损返现现金档/手动发现金),发出即真金,<b>与名义发放是两种钱,不要相加</b>。金额限 USD。
      </Typography.Paragraph>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}><Card size="small"><Statistic title="实际成本(真金支出)" value={usd(s.convertedCents)} valueStyle={{ color: '#cf1322' }} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="名义发放" value={usd(s.grantedCents)} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="驱动打码" value={usd(s.wageringCents)} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="成本杠杆(打码/成本)" value={totalLeverage > 0 ? `${totalLeverage.toFixed(1)}×` : '—'} valueStyle={{ color: '#1677ff' }} /></Card></Col>
      </Row>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={8}><Card size="small"><Statistic title="活动数 / 覆盖玩家" value={`${s.campaigns} / ${s.uniquePlayers}`} /></Card></Col>
        <Col xs={8}><Card size="small"><Statistic title="发放笔数 / 已完成" value={`${s.grants} / ${s.completed}`} /></Card></Col>
        <Col xs={8}><Card size="small"><Statistic title="未兑付节省" value={usd(s.forfeitedCents)} valueStyle={{ color: '#3f8600' }} /></Card></Col>
      </Row>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={24}><Card size="small"><Statistic title="现金发放(免打码,发出即真金 —— 不与上方「名义发放」相加)" value={usd(s.cashCents)} valueStyle={{ color: '#cf1322' }} /></Card></Col>
      </Row>
      <Card size="small" title="各活动效益" style={{ marginBottom: 12 }}>
        <Table rowKey={(r) => r.ruleId ?? r.campaignId ?? 'none'} size="small" columns={cols} dataSource={data.campaigns} pagination={{ pageSize: 10, size: 'small' }} scroll={{ x: 1020 }}  locale={{ emptyText: <AdminEmpty text="所选周期内没有活动发过钱 —— 有活动但没发,通常是预算未配或条件没人满足" /> }}/>
      </Card>
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}><Card size="small" title="按触发类型汇总"><Table rowKey="trigger" size="small" columns={trigCols} dataSource={data.byTrigger} pagination={false}  locale={{ emptyText: <AdminEmpty text="所选周期内没有任何发放记录" /> }}/></Card></Col>
        <Col xs={24} lg={12}><Card size="small" title="每日奖金发放(名义投放节奏)">
          <LineChart data={data.trend.map((t) => ({ label: t.date.slice(5), value: money(t.grantedCents) }))} color="#1677ff" unit="$" emptyText="所选周期内没有发过奖金" />
        </Card></Col>
      </Row>
    </>
  );
}

// ── 忠诚度成本(返水/返佣实际率)────────────────────────────────────────────────
interface LoyaltyLever {
  key: string; label: string; accruedCents: string; realizedCents: string; pendingCents: string;
  baseLabel: string | null; baseCents: string | null; effectiveRateBps: number | null; claimRateBps: number;
}
interface LoyaltyData {
  summary: { accruedCents: string; realizedCents: string; pendingCents: string; ggrCents: string; costToGgrBps: number | null; rebateEffectiveBps: number | null; referralAvgBps: number | null };
  levers: LoyaltyLever[];
  referralByLevel: { level: number; amountCents: string; count: number; avgBps: number }[];
  vipByType: { type: string; label: string; amountCents: string; count: number }[];
}
const pct = (bps: number | null) => bps == null ? '—' : `${(bps / 100).toFixed(2)}%`;

export function LoyaltyCostView({ range }: { range: number }) {
  const { data, loading } = useFinance<LoyaltyData>('loyalty', range);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const s = data.summary;
  const cols: ColumnsType<LoyaltyLever> = [
    { title: '忠诚度杠杆', dataIndex: 'label' },
    { title: '计提(承诺)', dataIndex: 'accruedCents', align: 'right', render: usd, sorter: (a, b) => money(a.accruedCents) - money(b.accruedCents), defaultSortOrder: 'descend' },
    { title: '已到手(真金)', dataIndex: 'realizedCents', align: 'right', render: (v) => <Text strong style={{ color: '#cf1322' }}>{usd(v)}</Text> },
    { title: '待领取(负债)', dataIndex: 'pendingCents', align: 'right', render: (v) => <Text style={{ color: money(v) > 0 ? '#d46b08' : undefined }}>{usd(v)}</Text> },
    { title: '领取率', dataIndex: 'claimRateBps', align: 'right', width: 80, render: (v: number) => pct(v) },
    { title: '实际率 / 基数', align: 'right', render: (_v, r) => r.effectiveRateBps == null ? <Text type="secondary">—</Text> : <Text strong style={{ color: '#1677ff' }}>{pct(r.effectiveRateBps)}{r.baseLabel === '有效打码' && r.baseCents ? ` · 打码 ${usd(r.baseCents)}` : ''}</Text> },
  ];
  const refCols: ColumnsType<LoyaltyData['referralByLevel'][number]> = [
    { title: '层级', dataIndex: 'level', render: (v) => `L${v}` },
    { title: '返佣金额', dataIndex: 'amountCents', align: 'right', render: usd },
    { title: '笔数', dataIndex: 'count', align: 'right' },
    { title: '加权费率', dataIndex: 'avgBps', align: 'right', render: (v: number) => pct(v) },
  ];
  const vipCols: ColumnsType<LoyaltyData['vipByType'][number]> = [
    { title: '礼金类型', dataIndex: 'label' },
    { title: '发放金额', dataIndex: 'amountCents', align: 'right', render: usd },
    { title: '笔数', dataIndex: 'count', align: 'right' },
  ];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        忠诚度/留存激励成本。<b>计提</b> = 各累计表承诺额;<b>已到手</b> = 账本 claim 后真正花出去的真金;<b>待领取</b> = 计提 − 已到手(未兑付负债)。<b>返水实际率</b> = 计提 ÷ 有效打码(体现日封顶侵蚀),<b>返佣</b> = 金额加权 basisBps。领取率可 &gt;100%(本期 claim 含往期计提)。收购型充值赠送不在此表(见活动 ROI)。金额限 USD。
      </Typography.Paragraph>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}><Card size="small"><Statistic title="已到手成本(真金)" value={usd(s.realizedCents)} valueStyle={{ color: '#cf1322' }} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="计提总额(承诺)" value={usd(s.accruedCents)} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="待领取(负债)" value={usd(s.pendingCents)} valueStyle={{ color: money(s.pendingCents) > 0 ? '#d46b08' : undefined }} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="占 GGR 比" value={pct(s.costToGgrBps)} valueStyle={{ color: '#1677ff' }} /></Card></Col>
      </Row>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12}><Card size="small"><Statistic title="返水实际率(计提/打码)" value={pct(s.rebateEffectiveBps)} valueStyle={{ color: '#1677ff' }} /></Card></Col>
        <Col xs={12}><Card size="small"><Statistic title="返佣加权费率" value={pct(s.referralAvgBps)} valueStyle={{ color: '#1677ff' }} /></Card></Col>
      </Row>
      <Card size="small" title="各忠诚度杠杆成本" style={{ marginBottom: 12 }}>
        <Table rowKey="key" size="small" columns={cols} dataSource={data.levers} pagination={false} scroll={{ x: 720 }}  locale={{ emptyText: <AdminEmpty text="所选周期内忠诚度玩法(返水/返佣/签到/VIP)没有产生成本" /> }}/>
      </Card>
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}><Card size="small" title="推广返佣分层">
          <Table rowKey="level" size="small" columns={refCols} dataSource={data.referralByLevel} pagination={false} locale={{ emptyText: <AdminEmpty text="所选周期内没有返佣产生 —— 需要有推广关系且被推广人有投注" /> }} />
        </Card></Col>
        <Col xs={24} lg={12}><Card size="small" title="VIP 礼金构成">
          <Table rowKey="type" size="small" columns={vipCols} dataSource={data.vipByType} pagination={false} locale={{ emptyText: <AdminEmpty text="所选周期内没有发过 VIP 礼金" /> }} />
        </Card></Col>
      </Row>
    </>
  );
}

// ── 留存 cohort ─────────────────────────────────────────────────────────────
interface RetentionData { cohorts: { week: string; size: number; d1Bps: number; d7Bps: number; d30Bps: number }[] }
export function RetentionView({ range }: { range: number }) {
  const { data, loading } = useFinance<RetentionData>('retention', range);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;
  const cell = (bps: number) => {
    const pct = bps / 100;
    const bg = `rgba(22,163,74,${Math.min(0.7, bps / 10000 * 0.7 + 0.05)})`;
    return <div style={{ background: bg, borderRadius: 4, padding: '2px 6px', textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{pct.toFixed(0)}%</div>;
  };
  const cols: ColumnsType<RetentionData['cohorts'][number]> = [
    { title: '注册周', dataIndex: 'week' },
    { title: '人数', dataIndex: 'size', align: 'right' },
    { title: 'D1 留存', dataIndex: 'd1Bps', align: 'center', render: cell },
    { title: 'D7 留存', dataIndex: 'd7Bps', align: 'center', render: cell },
    { title: 'D30 留存', dataIndex: 'd30Bps', align: 'center', render: cell },
  ];
  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>按注册周分组。D-N 留存 = 注册后第 1…N 天(不含注册当天)内有过下注的比例。绿色越深留存越高。</Typography.Paragraph>
      <Card size="small" title="留存队列(cohort)"><Table rowKey="week" size="small" columns={cols} dataSource={data.cohorts} pagination={false}  locale={{ emptyText: <AdminEmpty text="还没有足够的注册与回访数据算留存 —— 至少要有一个完整周期的注册玩家" /> }}/></Card>
      <Card size="small" title="D7 留存趋势(%)" style={{ marginTop: 12 }}>
        <LineChart data={data.cohorts.map((c) => ({ label: c.week.slice(5), value: c.d7Bps / 100 }))} color="#16a34a" unit="%" emptyText="还没有足够的注册与回访数据算 7 日留存" />
      </Card>
    </>
  );
}

// ── 渠道效果(PRD 2026-08-03-channel-report)──────────────────────────────────
// 形态跟随本文件既有的分析视图(size="small" / 紧凑分页 / scroll.x),**不套列表页那套**
// (size="middle" / pageSize 20)—— 同一页里出现两种密度比不合规范更糟。
//
// ⚠️ 本文件的字符串会原样进 antd,而 antd **不解析 markdown**:写 `**强调**` 会显示成字面星号。

interface ChannelBucket {
  registrations: number; immature?: number;
  depositCents: string; netDepositCents: string; ggrCents: string;
  matureNetDepositCents?: string; firstDepositors?: number;
}
interface ChannelRowData extends ChannelBucket {
  key: string; visits: number;
  campaigns: Array<{ key: string; registrations: number; netDepositCents: string; ggrCents: string }>;
}
interface ChannelsData {
  rangeDays: number; capturedSince: string | null; visitsTrustworthy: boolean;
  rows: ChannelRowData[];
  direct: ChannelBucket & { immature: number; matureNetDepositCents: string; firstDepositors: number };
  unknown: ChannelBucket;
  totals: { visits: number; registrations: number; firstDepositors: number; depositCents: string; netDepositCents: string; ggrCents: string };
  suspectCaptureStopped: boolean; noSourceRegistrations: number;
}

// 口径直接用服务端那一份,**不在这里复制常量**。
//
// 2026-08-03 盘点查出:`conversionRate` / `isSmallSample` 写了一整段口径论证却**零调用方**,
// 而这里各自手写了一遍比率、还把阈值抄成了一个同名常量(注释写着「与服务端同值」)。
// 今天两边数值恰好一致所以不会报错 —— 改服务端口径时这里纹丝不动,
// 而这是决定投放预算的那张表。`acquisitionSpec` 是纯函数零 IO、不挂 server-only,
// 就是为了能被客户端直接引用(文件头那三条理由之一)。
const DIRECT_KEY = '__direct__';
const UNKNOWN_KEY = '__unknown__';
/** 收 0–1 的比率。**与上面那个 `pct` 不是一回事** —— 那个收的是 bps(万分之一),
 * 合并成一个函数只会在某次改动里悄悄差 100 倍。 */
const ratePct = (n: number | null) => (n == null ? '—' : `${(n * 100).toFixed(1)}%`);

export function AcquisitionChannelsView({ range }: { range: number }) {
  const T = useAdminTime();
  const { data, loading } = useFinance<ChannelsData>('channels', range);
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (!data) return null;

  // 「直接访问」与「未采集」进同一张表 —— 这样「各行之和 = 总注册人数」在肉眼上也成立。
  // 但它们是两种完全不同的东西(一个是结论,一个是数据缺失),渠道列各自写清楚。
  const rows: ChannelRowData[] = [
    ...data.rows,
    { key: DIRECT_KEY, visits: 0, campaigns: [], ...data.direct },
    { key: UNKNOWN_KEY, visits: 0, campaigns: [], ...data.unknown, immature: 0, matureNetDepositCents: '0', firstDepositors: 0 },
  ].filter((r) => r.registrations > 0 || r.visits > 0);

  const mature = (r: ChannelRowData) => r.registrations - (r.immature ?? 0);
  const nameOf = (k: string) =>
    k === DIRECT_KEY ? '直接访问' : k === UNKNOWN_KEY ? '未采集(功能上线前注册)' : k === 'referral' ? '推广员导流' : k;

  const cols: ColumnsType<ChannelRowData> = [
    {
      title: '渠道', dataIndex: 'key',
      render: (k: string) => (
        <>
          <Text strong={k !== UNKNOWN_KEY} type={k === UNKNOWN_KEY ? 'secondary' : undefined}>{nameOf(k)}</Text>
          {k === 'referral' && <a href="/admin/referrals" style={{ marginLeft: 8, fontSize: 12 }}>按推广人查看 ›</a>}
          {k === UNKNOWN_KEY && <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>来源不可回填</Text>}
          {k === DIRECT_KEY && <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>没带任何来源标记进站</Text>}
        </>
      ),
    },
    {
      title: '访问次数', dataIndex: 'visits', align: 'right', width: 92,
      render: (v: number, r) => (r.key === DIRECT_KEY || r.key === UNKNOWN_KEY ? <Text type="secondary">—</Text>
        : !data.visitsTrustworthy ? <Text type="secondary">—</Text> : v.toLocaleString()),
    },
    { title: '注册人数', dataIndex: 'registrations', align: 'right', width: 88, render: (v: number) => v.toLocaleString() },
    {
      title: '访问→注册', align: 'right', width: 100,
      render: (_v, r) => {
        if (r.key === DIRECT_KEY || r.key === UNKNOWN_KEY || !data.visitsTrustworthy) return <Text type="secondary">—</Text>;
        return ratePct(conversionRate(r.registrations, r.visits));
      },
    },
    {
      title: '首充率', align: 'right', width: 92,
      render: (_v, r) => {
        if (r.key === UNKNOWN_KEY) return <Text type="secondary">—</Text>;
        const m = mature(r);
        return m > 0 ? <>{ratePct((r.firstDepositors ?? 0) / m)} <Text type="secondary" style={{ fontSize: 11 }}>({r.firstDepositors ?? 0}/{m})</Text></> : <Text type="secondary">—</Text>;
      },
    },
    { title: '累计充值', dataIndex: 'depositCents', align: 'right', render: usd },
    { title: '净存款', dataIndex: 'netDepositCents', align: 'right', render: usd },
    { title: 'GGR 贡献', dataIndex: 'ggrCents', align: 'right', render: (v) => <Text strong>{usd(v)}</Text> },
    {
      title: '人均净存款', align: 'right', width: 116,
      render: (_v, r) => {
        if (r.key === UNKNOWN_KEY) return <Text type="secondary">—</Text>;
        const m = mature(r);
        if (m <= 0) return <Text type="secondary">—</Text>;
        const per = Number(r.matureNetDepositCents ?? 0) / m;
        return (
          <>
            <Text strong style={{ color: '#1677ff' }}>{usd(per)}</Text>
            {isSmallSample(r.registrations) && <Tag color="default" style={{ marginLeft: 6 }}>样本少</Tag>}
          </>
        );
      },
    },
  ];

  const immatureTotal = data.rows.reduce((s, r) => s + (r.immature ?? 0), 0) + data.direct.immature;
  const unknownShare = data.totals.registrations > 0 ? data.unknown.registrations / data.totals.registrations : 0;

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        获客渠道效果。<b>本页时间窗按注册时间切,金额是这批玩家至今累计</b> —— 与本页其它视图(按交易时间)口径不同,这是有意的:
        判「这个渠道还要不要继续投」只能看这批人后来值多少钱。
        「访问→注册」的分母是访问<b>次数</b>不是人数,且访问与注册按同一时间窗各自统计(同一个人的两个动作可能落在不同窗口),
        因此该列用于看趋势与横向比较,不是精确转化率。
        与行为数据页漏斗的「注册」口径也不同:那个基于注册事件、只覆盖 2026-08-02 之后,本页覆盖全部历史。
      </Typography.Paragraph>

      {data.suspectCaptureStopped && (
        <Card size="small" style={{ marginBottom: 12, borderColor: '#faad14' }}>
          <Text strong style={{ color: '#d46b08' }}>
            窗口内新注册的玩家几乎都没有来源 —— 这可能不是真的
          </Text>
          <br />
          <Text type="secondary" style={{ fontSize: 12 }}>
            采集若停止、或从未正常工作过,表现都与「大家都是直接访问」一模一样,而据此砍掉推广预算就是照着故障做决策。
            请到「部署指南」页确认获客采集的健康出口(最近 7 天条数、最后一条时间)。
          </Text>
        </Card>
      )}

      {unknownShare > 0.5 && (
        <Card size="small" style={{ marginBottom: 12 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            本期 {data.unknown.registrations} 名玩家注册于获客采集上线
            {data.capturedSince ? `(${T.date(data.capturedSince)})` : ''}之前,
            他们的来源<b>不可回填</b>,单独列为「未采集」而不并入「直接访问」——
            那是数据缺失,不是「他们真的是直接来的」。随着新玩家注册,这一行占比会自然下降。
          </Text>
        </Card>
      )}

      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}><Card size="small"><Statistic title="访问次数" value={data.visitsTrustworthy ? data.totals.visits.toLocaleString() : '—'} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="注册人数" value={data.totals.registrations.toLocaleString()} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="其中充值过" value={data.totals.firstDepositors.toLocaleString()} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="这批人的 GGR 贡献" value={usd(data.totals.ggrCents)} valueStyle={{ color: '#1677ff' }} /></Card></Col>
      </Row>

      {immatureTotal > 0 && (
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
          其中 {immatureTotal} 人注册不足 7 天,<b>暂不计入首充率与人均净存款</b> ——
          他们还没来得及充值,算进去会让新渠道看起来比实际差。累计金额仍然全额计入。
        </Typography.Paragraph>
      )}

      <Card size="small" title="各渠道效果(默认按注册人数排序)">
        <Table
          rowKey="key" size="small" columns={cols} dataSource={rows}
          pagination={{ pageSize: 20, size: 'small', hideOnSinglePage: true }}
          scroll={{ x: 1000 }}
          expandable={{
            rowExpandable: (r) => r.campaigns.length > 0,
            expandedRowRender: (r) => (
              <Table
                rowKey="key" size="small" pagination={false} dataSource={r.campaigns}
                columns={[
                  { title: '活动', dataIndex: 'key' },
                  { title: '注册人数', dataIndex: 'registrations', align: 'right', width: 88 },
                  { title: '净存款', dataIndex: 'netDepositCents', align: 'right', render: usd },
                  { title: 'GGR 贡献', dataIndex: 'ggrCents', align: 'right', render: usd },
                ]}
                locale={{ emptyText: <AdminEmpty text="这个渠道的玩家都没有标活动 —— 推广链接加上 utm_campaign 就能在这里分开看" /> }}
              />
            ),
          }}
          locale={{ emptyText: <AdminEmpty text="还没有采集到任何来源。玩家带着推广链接或 UTM 进站后,这里会出现数据;可在「部署指南」页看采集是否在正常工作" /> }}
        />
      </Card>
    </>
  );
}
