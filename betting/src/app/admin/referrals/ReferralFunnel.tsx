'use client';
import { useCallback, useEffect, useState } from 'react';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';
import { App, Card, Col, Row, Statistic, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminPageHeader, AdminTable, RefreshButton, useAdminTime, usdCell } from '@/components/admin';
import { LIST_PAGINATION } from '@/lib/adminTableSpec';

const { Text } = Typography;

interface PerReferrer {
  referrer: string;
  invited: number;
  deposited: number;
  active: number;
  totalCommission: string;
  pending: string;
  totalCommissionCents: string;
  pendingCents: string;
}
interface Funnel {
  overall: { invited: number; deposited: number; active: number; commissioned: number };
  perReferrer: PerReferrer[];
}

function pct(n: number, d: number): string {
  return d > 0 ? `${Math.round((n / d) * 100)}%` : '—';
}

export function ReferralFunnel() {
  const { message } = App.useApp();
  const [data, setData] = useState<Funnel | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/referrals/funnel');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setData(json.data as Funnel);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message]);
  useEffect(() => { load(); }, [load]);

  const o = data?.overall ?? { invited: 0, deposited: 0, active: 0, commissioned: 0 };

  const columns: ColumnsType<PerReferrer> = [
    { title: '推荐人', width: COL_NAME, dataIndex: 'referrer', render: (v: string) => <Text strong>{v}</Text> },
    { title: '邀请', width: COL.num, dataIndex: 'invited', align: 'right' },
    { title: '已充值', width: COL.num, key: 'dep', align: 'right', render: (_, r) => <span>{r.deposited} <Text type="secondary" style={{ fontSize: 12 }}>({pct(r.deposited, r.invited)})</Text></span> },
    { title: '活跃', width: COL.num, key: 'act', align: 'right', render: (_, r) => <span>{r.active} <Text type="secondary" style={{ fontSize: 12 }}>({pct(r.active, r.invited)})</Text></span> },
    { title: '累计返佣', width: COL.money, key: 'total', align: 'right', render: (_, r) => usdCell(r.totalCommissionCents) },
    { title: '待结算', width: COL.money, key: 'pending', align: 'right', render: (_, r) => usdCell(r.pendingCents) },
  ];

  return (
    <div>
      <Card title="转化漏斗(全部推广)" loading={loading} style={{ marginBottom: 16 }}>
        <Row gutter={16}>
          <Col xs={12} md={6}><Statistic title="邀请注册" value={o.invited} /></Col>
          <Col xs={12} md={6}><Statistic title={`首充 (${pct(o.deposited, o.invited)})`} value={o.deposited} /></Col>
          <Col xs={12} md={6}><Statistic title={`活跃投注 (${pct(o.active, o.invited)})`} value={o.active} /></Col>
          <Col xs={12} md={6}><Statistic title={`产生返佣 (${pct(o.commissioned, o.invited)})`} value={o.commissioned} /></Col>
        </Row>
      </Card>

      <Card title="推广人明细" extra={<RefreshButton onClick={load} loading={loading} />}>
        {/* 标准表格(返佣盘点 #11):原来是裸 antd Table + max-content,与后台其余列表的密度 / 分页 / 宽度口径不一致。 */}
        <AdminTable<PerReferrer> ghost
          rowKey="referrer"
          loading={loading}
          dataSource={data?.perReferrer ?? []}
          columns={columns}
          locale={{ emptyText: <AdminEmpty text="还没有推广数据 —— 玩家通过推广码注册后会出现在这里" /> }}
          pagination={LIST_PAGINATION}
          scroll={{ x: COL_NAME + COL.num * 3 + COL.money * 2 }}
        />
      </Card>
    </div>
  );
}
