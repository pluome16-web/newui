'use client';
import Link from 'next/link';
import { Alert, Card, Col, Descriptions, Row, Space, Statistic, Tag, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminPageHeader, AdminTable, fmtUsd, usdCell } from '@/components/admin';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';
import { HeatCell } from '../../lottery/HeatCell';
import { STATUS } from '../../lottery/LotteryShared';
import {
  Balls, PLAY_TABLE_NOTE, REPORT_NOTE, fmtBps, playColumns, pnlSign, scrollXOf,
  type BallJson, type PlayRowView,
} from '../reportShared';

// 单期复盘(PRD 2026-09-17-lottery-draw-report §3.5 页 2)。数据形状对应 `lib/lotteryDrawReport.drawReportDetail`
// 经 `toJsonSafe` 之后(BigInt → 字符串);**不许从那个文件 import type**(客户端打包守卫会顺着走到 server-only)。

const { Text } = Typography;

type Named = { userId: string; username: string };
export interface DetailView {
  draw: { id: string; issue: string; status: string; drawDate: string; normals: BallJson[]; special: BallJson | null };
  settled: null | {
    players: number; betCount: number; betCents: string; payoutCents: string; pnlCents: string; marginBps: number | null;
    luckCents: string | null;
    plays: PlayRowView[];
    special: null | {
      stakeCents: string; rank: number | null;
      heat: { n: number; payoutCents: string; netCents: string }[];
      actual: { n: number; netCents: string } | null;
      worst: { n: number; netCents: string } | null;
    };
    normal: null | { stakeCents: string; actualPayoutCents: string; expectedPayoutCents: string; worstPayoutCents: string };
    topStake: (Named & { stakeCents: string; playerNetCents: string })[];
    topPayout: (Named & { payoutCents: string; wonBets: number })[];
    packagers: (Named & { covered: number; stakeCents: string; maxShareBps: number; playerNetCents: string })[];
  };
}

const n2 = (n: number) => String(n).padStart(2, '0');
const signed = (cents: string) => (pnlSign(cents) > 0 ? `+${fmtUsd(cents)}` : fmtUsd(cents));

export function DrawDetailClient({ detail, error, backHref }: { detail: DetailView | null; error: string | null; backHref: string }) {
  const back = <Link href={backHref}>← 返回总览</Link>;
  if (!detail) {
    return (
      <div>
        <AdminPageHeader title="单期复盘" desc={REPORT_NOTE} extra={back} />
        <Alert type="error" showIcon message={error ?? '期次不存在'} description="期号可能输错了,或者这一期不属于本站。" />
      </div>
    );
  }
  const { draw, settled } = detail;
  const st = STATUS[draw.status];
  const betsHref = (userId?: string) => `/admin/lottery-bets?drawId=${encodeURIComponent(draw.id)}${userId ? `&userId=${encodeURIComponent(userId)}` : ''}`;

  return (
    <div>
      <AdminPageHeader title={`单期复盘 · ${draw.issue}`} desc={REPORT_NOTE} extra={back} />
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Card>
          <Descriptions size="small" column={{ xs: 1, md: 3 }}>
            <Descriptions.Item label="开奖日期">{draw.drawDate}(香港)</Descriptions.Item>
            <Descriptions.Item label="开奖号码"><Balls normals={draw.normals} special={draw.special} /></Descriptions.Item>
            <Descriptions.Item label="状态">{st ? <Tag color={st.c}>{st.t}</Tag> : draw.status}</Descriptions.Item>
          </Descriptions>
        </Card>
        {settled ? <Settled s={settled} betsHref={betsHref} special={draw.special?.n ?? null} /> : <NotSettled status={draw.status} betsHref={betsHref()} />}
      </Space>
    </div>
  );
}

function NotSettled({ status, betsHref }: { status: string; betsHref: string }) {
  if (status === 'REVERSED') {
    return <Alert type="warning" showIcon message="本期已冲正,投注与派彩已全部撤销,不计入任何报表合计" action={<Link href={betsHref}>看本期注单</Link>} />;
  }
  if (status === 'VOIDED') {
    return <Alert type="warning" showIcon message="本期已作废,本金已退还,不计入任何报表合计" action={<Link href={betsHref}>看本期注单</Link>} />;
  }
  return <Alert type="info" showIcon message="本期还没结算,复盘要等开奖结算之后" description="盘中的赔付风险请看盘中敞口看板。" action={<Link href="/admin/lottery-exposure">去盘中敞口看板</Link>} />;
}

function Settled({ s, betsHref, special }: { s: NonNullable<DetailView['settled']>; betsHref: (userId?: string) => string; special: number | null }) {
  const { token } = theme.useToken();
  const cols = playColumns(false);
  const topStakeCols: ColumnsType<NonNullable<DetailView['settled']>['topStake'][number]> = [
    { title: '玩家', dataIndex: 'username', width: COL_NAME, ellipsis: true },
    { title: '有效投注', dataIndex: 'stakeCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '玩家输赢', dataIndex: 'playerNetCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '操作', key: 'op', width: COL.ops(1), render: (_: unknown, r) => <Link href={betsHref(r.userId)}>看注单</Link> },
  ];
  const topPayoutCols: ColumnsType<NonNullable<DetailView['settled']>['topPayout'][number]> = [
    { title: '玩家', dataIndex: 'username', width: COL_NAME, ellipsis: true },
    { title: '派彩', dataIndex: 'payoutCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '中奖注数', dataIndex: 'wonBets', width: COL.num, align: 'right' },
    { title: '操作', key: 'op', width: COL.ops(1), render: (_: unknown, r) => <Link href={betsHref(r.userId)}>看注单</Link> },
  ];
  const pkgCols: ColumnsType<NonNullable<DetailView['settled']>['packagers'][number]> = [
    { title: '玩家', dataIndex: 'username', width: COL_NAME, ellipsis: true },
    { title: '覆盖号数', dataIndex: 'covered', width: COL.num, align: 'right' },
    { title: '特码注额', dataIndex: 'stakeCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '单号最大占比', dataIndex: 'maxShareBps', width: COL.num + 30, align: 'right', render: (v: number) => fmtBps(v) },
    { title: '特码输赢(玩家)', dataIndex: 'playerNetCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '操作', key: 'op', width: COL.ops(1), render: (_: unknown, r) => <Link href={betsHref(r.userId)}>看注单</Link> },
  ];

  return (
    <>
      <Row gutter={[12, 12]}>
        <Col xs={12} md={8} xl={4}><Card size="small"><Statistic title="人数" value={s.players} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small"><Statistic title="注数" value={s.betCount} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small"><Statistic title="有效投注" value={fmtUsd(s.betCents)} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small"><Statistic title="派彩" value={fmtUsd(s.payoutCents)} /></Card></Col>
        <Col xs={12} md={8} xl={4}>
          <Card size="small"><Statistic title={`账面盈亏(毛利率 ${fmtBps(s.marginBps)})`} value={fmtUsd(s.pnlCents)} valueStyle={{ color: pnlSign(s.pnlCents) < 0 ? token.colorError : pnlSign(s.pnlCents) > 0 ? token.colorSuccess : undefined }} /></Card>
        </Col>
        <Col xs={12} md={8} xl={4}><Card size="small"><Statistic title="开奖运气(不含组合玩法)" value={s.luckCents == null ? '—' : signed(s.luckCents)} /></Card></Col>
      </Row>

      <Card title="玩法拆分">
        <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>{PLAY_TABLE_NOTE}</Text>
        <AdminTable<PlayRowView> ghost rowKey="play" dataSource={s.plays} columns={cols} scroll={{ x: scrollXOf(cols) }} pagination={false}
          locale={{ emptyText: <AdminEmpty text="本期没有有效投注" /> }} />
      </Card>

      {s.special && (
        <Card title="特码类:开出每个号时庄家的账面盈亏">
          <Text style={{ display: 'block', marginBottom: 12 }}>
            {s.special.actual && s.special.rank != null
              ? <>本期特码 <b>{n2(s.special.actual.n)}</b> 在 49 个号里排第 <b>{s.special.rank}</b> 坏,开出时特码类账面 <PnlInline cents={s.special.actual.netCents} />;</>
              : '本期特码缺失;'}
            {s.special.worst && <>最坏的号是 <b>{n2(s.special.worst.n)}</b>(<PnlInline cents={s.special.worst.netCents} />)。</>}
          </Text>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(52px, 1fr))', gap: 6 }}>
            {s.special.heat.map((h) => <HeatCell key={h.n} n={h.n} netCents={h.netCents} payoutCents={h.payoutCents} highlight={h.n === special} />)}
          </div>
        </Card>
      )}

      {s.normal && (
        <Card title="正码类(正码 / 正码特)">
          <Space size="large" wrap>
            <Statistic title="实际赔付" value={fmtUsd(s.normal.actualPayoutCents)} />
            <Statistic title="期望赔付(按赔率)" value={fmtUsd(s.normal.expectedPayoutCents)} />
            <Statistic title="最坏开法赔付" value={fmtUsd(s.normal.worstPayoutCents)} />
            <Statistic title="正码类有效投注" value={fmtUsd(s.normal.stakeCents)} />
          </Space>
        </Card>
      )}

      <Row gutter={[12, 12]}>
        <Col xs={24} xl={12}>
          <Card title="本期投注前 10" extra={<Link href={betsHref()}>看本期全部注单</Link>}>
            <AdminTable ghost rowKey="userId" dataSource={s.topStake} columns={topStakeCols} pagination={false} scroll={{ x: scrollXOf(topStakeCols as ColumnsType<never>) }}
              locale={{ emptyText: <AdminEmpty text="本期没有有效投注" /> }} />
          </Card>
        </Col>
        <Col xs={24} xl={12}>
          <Card title="本期中奖前 10">
            <AdminTable ghost rowKey="userId" dataSource={s.topPayout} columns={topPayoutCols} pagination={false} scroll={{ x: scrollXOf(topPayoutCols as ColumnsType<never>) }}
              locale={{ emptyText: <AdminEmpty text="本期没有人中奖(和局退本金不算中奖)" /> }} />
          </Card>
        </Col>
      </Row>

      {s.packagers.length > 0 && (
        <Card title={`包号玩家(${s.packagers.length})`}>
          <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>同一期押了 ≥40 个特码号且任一号注额 ≤10%:开什么号都亏得很少,常见于靠返水套利。只提示,不拦不扣。</Text>
          <AdminTable ghost rowKey="userId" dataSource={s.packagers} columns={pkgCols} pagination={false} scroll={{ x: scrollXOf(pkgCols as ColumnsType<never>) }}
            locale={{ emptyText: <AdminEmpty text="本期没有包号玩家" /> }} />
        </Card>
      )}
    </>
  );
}

function PnlInline({ cents }: { cents: string }) {
  const sign = pnlSign(cents);
  return <Text type={sign < 0 ? 'danger' : sign > 0 ? 'success' : undefined}>{signed(cents)}</Text>;
}
