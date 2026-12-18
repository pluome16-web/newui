'use client';
import { Alert, Card, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { COL, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import type { FiatChannelCapability } from '@/lib/reconChannelCapability';
import { AdminEmpty } from '@/components/admin';

const { Text, Paragraph } = Typography;

// 「通道能力与盲区」页签(T11a)。**只读** `FIAT_CHANNEL_CAPABILITIES`(`reconChannelCapability.ts`,
// 取数定时任务读的就是这一份),不另抄一份能力矩阵。
//
// 能力字段 → 中文的映射**只写在这里一处**(`CHANNEL_NAME` 与下面的 `columns`):别的页要显示同样的能力,
// 来读这张表的列定义,不要再写一套说法。

/** 通道编码 → 运营认得的名字。没登记的通道原样显示编码(不猜)。 */
const CHANNEL_NAME: Record<string, string> = { sgpay: 'SGPay' };

/** 通道编码 → 名字(T11b:三个核对页签的卡片标题也读这一份)。 */
export const channelName = (code: string): string => CHANNEL_NAME[code] ?? code;

const can = (yes: boolean, yesText = '能', noText = '不能') =>
  yes ? <Tag color="green">{yesText}</Tag> : <Tag>{noText}</Tag>;

/** 日切:相对 UTC 的分钟偏移 → 「UTC+8」「UTC-3:30」。 */
function utcOffsetText(min: number): string {
  const sign = min < 0 ? '-' : '+';
  const abs = Math.abs(min);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

// 列宽:「能 / 不能 / 有 / 没有」这类单个短标签与「UTC+8」都放得进 `COL.num`(90);两列带说明的给 `COL_TEXT`。
// 合计 1020 —— 1350 屏内容区实测 1042,一屏放下不横滚(T11a 实机量过,见 verify/t11a/live-verify.md)。
const columns: ColumnsType<FiatChannelCapability> = [
  { title: '通道', dataIndex: 'channel', width: COL.num, render: (c: string) => <Text strong>{CHANNEL_NAME[c] ?? c}</Text> },
  {
    title: '单笔查询', key: 'perTxQuery', width: COL_TEXT,
    render: (_: unknown, r) => (
      <Space size={4} wrap>
        {can(r.perTxQuery)}
        {r.perTxQuery && r.perTxQueryMinIntervalMs !== null && (
          <Text type="secondary" style={{ fontSize: 12 }}>同一商户号两次至少间隔 {r.perTxQueryMinIntervalMs / 1000} 秒</Text>
        )}
      </Space>
    ),
  },
  { title: '列账单', dataIndex: 'detailEnumeration', width: COL.num, render: (v: boolean) => can(v) },
  { title: '查余额', dataIndex: 'balanceQuery', width: COL.num, render: (v: boolean) => can(v) },
  { title: '推送回调', dataIndex: 'pushCallback', width: COL.num, render: (v: boolean) => can(v, '有', '没有') },
  { title: '退款通知', dataIndex: 'refundNotice', width: COL.num, render: (v: boolean) => can(v, '有', '没有') },
  { title: '日切', dataIndex: 'dayCutoffOffsetMin', width: COL.num, render: (v: number) => utcOffsetText(v) },
  {
    title: '已接入的核对', key: 'impl', width: COL_TEXT,
    render: (_: unknown, r) => (
      <Space size={4} wrap>
        {can(r.reconImpl === 'PER_TX_RECHECK', '逐笔复核', '逐笔复核 · 未接入')}
        {can(r.balanceReconImpl === 'SNAPSHOT_COARSE', '余额粗核', '余额粗核 · 未接入')}
        {can(r.feeReconImpl === 'PER_TX_CONTRACT_FEE', '费率核对', '费率核对 · 未接入')}
      </Space>
    ),
  },
];

export function ChannelCapabilityTab({ capabilities }: { capabilities: FiatChannelCapability[] }) {
  const noBill = capabilities.filter((c) => !c.detailEnumeration).map((c) => CHANNEL_NAME[c.channel] ?? c.channel);
  return (
    <>
      <Card title="每个通道能核对什么" style={{ marginBottom: 16 }}>
        <Table<FiatChannelCapability> size="small" rowKey="channel" pagination={false}
          dataSource={capabilities} columns={columns}
          locale={{ emptyText: <AdminEmpty text="还没有登记任何法币通道的对账能力" /> }}
          scroll={{ x: sumColumnWidths(columns) }} />
        <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
          这张表读的是系统里登记的通道能力声明,核对任务只对这里标「能」且已接入的通道跑;没接入的不算「没有问题」,是「没有核对」。
        </Text>
      </Card>
      <Card title="盲区:哪些对不上的单子系统自己发现不了">
        {noBill.length > 0 ? (
          <Alert type="warning" showIcon
            message={`${noBill.join('、')} 没有账单接口`}
            description={
              <Paragraph style={{ marginBottom: 0 }}>
                系统能按我方的每一笔订单去通道逐笔查询,核对「我方有、对方怎么说」;但通道那边有、我方完全没有记录的单子
                (比如玩家付了款、我方从没建过这张单),系统没有办法主动列出来。这类单子只能靠两条路发现:
                通道的<b>推送回调</b>(对方推过来、我方找不到对应订单),以及运营从通道后台导出<b>流水文件</b>,
                到「流水文件核对」页签逐行核对。
              </Paragraph>
            } />
        ) : (
          <Text type="secondary">登记的通道都有账单接口,「对方有、我方没有」的单子可以由系统列账单发现。</Text>
        )}
      </Card>
    </>
  );
}
