'use client';
import type { ReactNode } from 'react';
import { Alert, Card, Space, Table, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty } from '@/components/admin';
import { COL, COL_TEXT } from '@/lib/adminColumnWidths';
import type { RiskHealthOverview, RiskHealthRow } from '@/lib/riskHealthSpec';

const { Text } = Typography;

/**
 * 平台「服务状况」页的「风控健康度」块(2026-09-21,战役「风控与审计整改」T43,决定 8)。
 *
 * 平台只看**健康度**,不看案件:表里只有各租户的未结数 / 未结高危数 / 超时数,没有玩家、类型、详情。
 * 超时**只显示计数**(决定 7:先不催,只进租户顶栏待办)—— 不着色、不触发本页的任何黄灯:
 * 一页里只要有一行永远黄着,整页就没人看了。
 *
 * 「风控巡检」那一行的状态**不是这里算的**:由服务状况页把定时任务清单里同一行的标签 / 时间传进来
 * (`sweepTag` 与 `sweepMeta`),与「后台定时任务」表是同一份判定、同一个标签。
 *
 * 列宽:租户名档(`COL_TEXT`)+ 三个数字列(`COL.num`),`scroll.x` 恰好等于列宽之和。
 */
export interface RiskHealthCardProps {
  /** null = 这一块取数失败(不是「没有未结案件」);undefined = 还没取回来。 */
  health: RiskHealthOverview | null | undefined;
  /** 「风控巡检」的状态标签(与「后台定时任务」表同一个渲染);没有这一行时传 null。 */
  sweepTag: ReactNode | null;
  /** 「每 20 小时 · 最近一次 …」这类补充说明。 */
  sweepMeta: ReactNode | null;
}

// 240 + 90×3
const RISK_TABLE_WIDTH = COL_TEXT + COL.num * 3;

const num = (v: number) => <Text strong={v > 0} type={v > 0 ? undefined : 'secondary'}>{v}</Text>;

export function RiskHealthCard({ health, sweepTag, sweepMeta }: RiskHealthCardProps) {
  const cols: ColumnsType<RiskHealthRow> = [
    { title: '租户', dataIndex: 'name', width: COL_TEXT, ellipsis: true,
      render: (_, r) => <><Text strong>{r.name}</Text> <Text type="secondary">({r.slug})</Text></> },
    { title: '未结', dataIndex: 'open', width: COL.num, align: 'right', render: (v: number) => num(v) },
    { title: '未结高危', dataIndex: 'openHigh', width: COL.num, align: 'right', render: (v: number) => num(v) },
    { title: '超时', dataIndex: 'timedOut', width: COL.num, align: 'right', render: (v: number) => num(v) },
  ];
  const hours = health?.timeoutHours;

  return (
    <Card title="风控健康度" size="small" style={{ marginTop: 16 }}
      extra={<Text type="secondary">{hours ? `超时 = 未结案件等待超过 ${hours} 小时` : ''}</Text>}>
      <Space size={8} wrap style={{ marginBottom: 12 }}>
        <Text strong>风控巡检</Text>
        {sweepTag ?? <Text type="secondary">读不到这条定时任务的状态</Text>}
        {sweepMeta}
      </Space>
      {health === null && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }}
          message="风控健康度取数失败"
          description="下面显示的不是「没有未结案件」,是这一块没查到 —— 请稍后刷新,仍失败请联系技术。" />
      )}
      <Table<RiskHealthRow> rowKey="tenantId" size="small" pagination={false} scroll={{ x: RISK_TABLE_WIDTH }}
        loading={health === undefined}
        columns={cols} dataSource={health?.rows ?? []}
        locale={{ emptyText: <AdminEmpty text={health === null ? '这一块取数失败,不是没有案件' : '没有租户有未结风控案件 —— 这里只列有未结案件的租户,平台只看数量、不看案件内容'} /> }}
        summary={() => (health && health.rows.length > 0 ? (
          <Table.Summary.Row>
            <Table.Summary.Cell index={0}><Text strong>合计</Text></Table.Summary.Cell>
            <Table.Summary.Cell index={1} align="right">{num(health.total.open)}</Table.Summary.Cell>
            <Table.Summary.Cell index={2} align="right">{num(health.total.openHigh)}</Table.Summary.Cell>
            <Table.Summary.Cell index={3} align="right">{num(health.total.timedOut)}</Table.Summary.Cell>
          </Table.Summary.Row>
        ) : null)} />
    </Card>
  );
}
