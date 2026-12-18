'use client';
import { useState } from 'react';
import { Alert, Button, Card, Select, Typography } from 'antd';
import { AdminEmpty, AdminTable } from '@/components/admin';
import { sumColumnWidths } from '@/lib/adminColumnWidths';
import { channelName } from './ChannelCapabilityTab';
import { FIAT_DAY_CUT_NOTE, RangeBar, recheckColumns, useFiatRuns, type RunRow } from './fiatRunsShared';

const { Text } = Typography;

// 「逐笔复核」页签(T11b,战役「对账优化」,D-550 第 2 条)。**只读**:D05 每一轮(T+1 / T+7 / 月末)落进
// `ReconRun` 的四个数 + 覆盖率 + 数据源 + 核不了原因,按「窗口日 × 轮次」一行,同一格跑过多轮只显示最新那一轮。
// 非「一致」一律不显示绿(PRD §3.9);熔断中的窗口写「已熔断,待放行 / 重跑」并链到差错台顶部的熔断横幅。

const columns = recheckColumns({ exceptionsDimension: 'D05', exceptionsHeader: '未关闭差错单' });

export function ChannelPicker({ channels, value, onChange }: { channels: string[]; value: string; onChange: (c: string) => void }) {
  if (channels.length <= 1) return null;
  return <Select value={value} onChange={onChange} style={{ width: 160 }} options={channels.map((c) => ({ value: c, label: channelName(c) }))} />;
}

export function PerTxRecheckTab({ channels }: { channels: string[] }) {
  const [channel, setChannel] = useState(channels[0] ?? '');
  if (!channel) return <Card><AdminEmpty text="还没有接入逐笔复核的法币通道" /></Card>;
  return <PerTxRecheckBody key={channel} channels={channels} channel={channel} onChannel={setChannel} />;
}

function PerTxRecheckBody({ channels, channel, onChannel }: { channels: string[]; channel: string; onChannel: (c: string) => void }) {
  const { state, loading, reload, setRange } = useFiatRuns('D05', channel);
  const data = state.kind === 'ready' ? state.data : null;
  return (
    <Card title={`${channelName(channel)} · 逐笔复核(T+1 / T+7 / 月末)`}>
      <RangeBar data={data} onChange={setRange} onRefresh={reload} refreshing={loading} dayCutNote={FIAT_DAY_CUT_NOTE} extra={<ChannelPicker channels={channels} value={channel} onChange={onChannel} />} />
      {state.kind === 'error' && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} message="加载失败" description={state.reason}
          action={<Button size="small" onClick={() => void reload()}>重试</Button>} />
      )}
      <AdminTable<RunRow> ghost rowKey="runId" loading={loading} dataSource={data?.rows ?? []} columns={columns}
        pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
        locale={{ emptyText: <AdminEmpty text="这段时间还没有逐笔复核的结论 —— 窗口日过了 T+1 之后的第一轮复核才会出现在这里" /> }}
        scroll={{ x: sumColumnWidths(columns) }} />
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
        一行 = 一个窗口日的一轮复核(同一格跑过多轮只显示最新那一轮)。应核 = 窗口里进入终态的法币单逐笔向通道查一次,
        其中已入账的单再核一次入账凭证(账本闭合),两样各算一笔 —— 所以「未关闭差错单」里可能有账本闭合(D20)的单。
        「核不了」不是「没问题」,是这一轮没法回答(查单失败 / 预算用完 / 熔断),下一轮会接着查。
      </Text>
    </Card>
  );
}
