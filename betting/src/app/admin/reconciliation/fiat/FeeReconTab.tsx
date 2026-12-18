'use client';
import { useState } from 'react';
import { Alert, Button, Card, Typography } from 'antd';
import { AdminEmpty, AdminTable } from '@/components/admin';
import { sumColumnWidths } from '@/lib/adminColumnWidths';
import { channelName } from './ChannelCapabilityTab';
import { ChannelPicker } from './PerTxRecheckTab';
import { FIAT_DAY_CUT_NOTE, RangeBar, recheckColumns, useFiatRuns, type RunRow, type RunsData } from './fiatRunsShared';

const { Text } = Typography;

// 「费率核对」页签(T11b,战役「对账优化」,D-550 第 4 条)。**只读**:D21 挂在逐笔复核同一轮里,
// 每一轮落进 `ReconRun`(维度 `D21:<通道>`)的四个数 + 覆盖率 + 数据源 + 核不了原因;「未关闭差错单」只数 D21 的
// `fee_diff`。顶部列出「在用但没配合同价」的子通道 —— 这些子通道的单全是「核不了」,不提醒运营就不知道要去填。

const columns = recheckColumns({ exceptionsDimension: 'D21', exceptionsHeader: '未关闭费率差错单' });

/** 合同价配置入口:资金托管页 →「法币支付」页签(改合同费率要走放松管控审批,需要系统配置权限)。 */
const CONTRACT_FEE_ENTRY = '/admin/custody';

function MissingContractFee({ data }: { data: RunsData | null }) {
  const m = data?.missingContractFee;
  if (!m || !m.applicable) return null;
  if (m.subChannels.length === 0) {
    return <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 12 }}>在用的子通道都已配合同价。</Text>;
  }
  return (
    <Alert type="warning" showIcon style={{ marginBottom: 12 }}
      message={`${m.subChannels.map((c) => `${c.name}(${c.code})`).join('、')} 在用,但没配合同价`}
      description={
        <span>
          这些子通道的单费率核对全部是「核不了」(下单时没有合同价可比)。到<a href={CONTRACT_FEE_ENTRY}>资金托管页</a>的「法币支付」页签
          给它们填上费率与每笔固定费(改合同价要走审批;配上之后新下的单才有合同价快照,之前的单仍核不了)。
        </span>
      } />
  );
}

export function FeeReconTab({ channels }: { channels: string[] }) {
  const [channel, setChannel] = useState(channels[0] ?? '');
  if (!channel) return <Card><AdminEmpty text="还没有接入费率核对的法币通道" /></Card>;
  return <FeeReconBody key={channel} channels={channels} channel={channel} onChannel={setChannel} />;
}

function FeeReconBody({ channels, channel, onChannel }: { channels: string[]; channel: string; onChannel: (c: string) => void }) {
  const { state, loading, reload, setRange } = useFiatRuns('D21', channel);
  const data = state.kind === 'ready' ? state.data : null;
  return (
    <Card title={`${channelName(channel)} · 费率核对(实扣手续费 vs 合同价)`}>
      <MissingContractFee data={data} />
      <RangeBar data={data} onChange={setRange} onRefresh={reload} refreshing={loading} dayCutNote={FIAT_DAY_CUT_NOTE} extra={<ChannelPicker channels={channels} value={channel} onChange={onChannel} />} />
      {state.kind === 'error' && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} message="加载失败" description={state.reason}
          action={<Button size="small" onClick={() => void reload()}>重试</Button>} />
      )}
      <AdminTable<RunRow> ghost rowKey="runId" loading={loading} dataSource={data?.rows ?? []} columns={columns}
        pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
        locale={{ emptyText: <AdminEmpty text="这段时间还没有费率核对的结论 —— 它跟着逐笔复核同一轮跑" /> }}
        scroll={{ x: sumColumnWidths(columns) }} />
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
        一行 = 一个窗口日的一轮核对(与逐笔复核同一轮)。应核 = 窗口里已入账的单;逐笔复核这一轮已判「手续费不一致」的单不重复算(只留那一张差错单)。
        容差 1 分,按下单那一刻的合同价快照算,事后改合同价不影响老单。
      </Text>
    </Card>
  );
}
