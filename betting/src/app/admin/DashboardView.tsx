'use client';
import { AdminEmpty, AdminPageHeader } from '@/components/admin';
import { COL, sumColumnWidths } from '@/lib/adminColumnWidths';
import { useAdminTime } from '@/components/admin/adminTime';
import { Row, Col, Card, Statistic, Table, Typography, Tag } from 'antd';
import { TeamOutlined, PlayCircleOutlined, WalletOutlined, BankOutlined, ApartmentOutlined } from '@ant-design/icons';

const { Paragraph } = Typography;

interface HouseRow {
  currency: string;
  balance: string;
  positive: boolean;
}

export function DashboardView({
  isPlatform, tenantCount, userCount, roundCount, depositCount, pendingWithdrawals, house, houseAsOf,
}: {
  isPlatform: boolean;
  tenantCount: number;
  userCount: number;
  roundCount: number;
  depositCount: number;
  pendingWithdrawals: number;
  house: HouseRow[];
  /** House 余额的快照时刻(批三 v2:系统账户余额 5 分钟一刷,不再实时)。 */
  houseAsOf: string | null;
}) {
  const T = useAdminTime();

  const houseCols = [
    { title: '币种', dataIndex: 'currency', width: COL.num },
    {
      title: '净盈亏 (GGR)',
      dataIndex: 'balance',
      width: COL.money,
      render: (v: string, r: HouseRow) => (
        <Tag color={r.positive ? 'green' : 'red'} style={{ fontFamily: 'monospace' }}>{v}</Tag>
      ),
    },
  ];

  return (
    <div>
      <AdminPageHeader
        title={isPlatform ? '平台概览' : '概览'}
        desc={isPlatform
          ? '全平台聚合数据(跨所有租户)。单个租户的经营数据在「租户管理」里下钻。'
          : '本租户今日运营概况。趋势与下钻在「报表分析」页。'}
      />

      <Row gutter={[16, 16]}>
        {isPlatform && (
          <Col xs={12} lg={6}>
            <Card><Statistic title="租户数" value={tenantCount} prefix={<ApartmentOutlined />} /></Card>
          </Col>
        )}
        <Col xs={12} lg={6}>
          <Card><Statistic title="用户数" value={userCount} prefix={<TeamOutlined />} /></Card>
        </Col>
        <Col xs={12} lg={6}>
          <Card><Statistic title="游戏局数" value={roundCount} prefix={<PlayCircleOutlined />} /></Card>
        </Col>
        <Col xs={12} lg={6}>
          <Card><Statistic title="充值笔数" value={depositCount} prefix={<WalletOutlined />} /></Card>
        </Col>
        <Col xs={12} lg={6}>
          <Card>
            <Statistic
              title="待审提现"
              value={pendingWithdrawals}
              prefix={<BankOutlined />}
              valueStyle={{ color: pendingWithdrawals > 0 ? '#d4870c' : undefined }}
            />
          </Card>
        </Col>
      </Row>

      {/* 「截至」必须挂在标题上(批三 v2):这个数是 5 分钟一刷的快照。
          不标的话,运营刚看着玩家赢了一大笔、这里数字没动,会当成账有问题来报。 */}
      <Card
        title="平台盈亏 (House P&L)"
        extra={houseAsOf ? <span style={{ fontSize: 12, color: 'rgba(0,0,0,0.45)' }}>截至 {T.dateTime(houseAsOf)}</span> : null}
        style={{ marginTop: 16 }}
      >
        <Table
          size="small"
          rowKey="currency"
          pagination={false}
          locale={{ emptyText: <AdminEmpty text="还没有任何结算流水 —— 玩家投注结算后这里会按币种显示平台盈亏" /> }}
          dataSource={house}
          scroll={{ x: sumColumnWidths(houseCols) }}
          columns={houseCols}
        />
        <Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0, fontSize: 12 }}>
          House 账户余额 = 累计投注 − 累计派彩,即平台毛收入 (GGR)。绿色为正盈利。
        </Paragraph>
      </Card>
    </div>
  );
}
