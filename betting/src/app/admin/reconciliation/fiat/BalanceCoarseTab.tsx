'use client';
import { useState, type ReactNode } from 'react';
import { Alert, Button, Card, Space, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminTable, AuditTag } from '@/components/admin';
import { COL, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import { exceptionsDeepLinkHref } from '@/lib/reconExceptionDeepLinkSpec';
import { runTagCheckedCount } from '@/lib/reconRunsViewSpec';
import { channelName } from './ChannelCapabilityTab';
import { MerchantWithdrawalPanel } from './MerchantWithdrawalPanel';
import { ChannelPicker } from './PerTxRecheckTab';
import {
  BALANCE_RUN_TAG, REASON_ELLIPSIS, FIAT_DAY_CUT_NOTE, RangeBar, TimeCell, minorText, mono, openExceptionsCell, reasonText, useFiatRuns, type RunRow, type SnapView,
} from './fiatRunsShared';

const { Text } = Typography;

// 「余额粗核」页签(T11b,战役「对账优化」,D-550 第 3 条)。**只读**:D06 每个窗口(D 日快照 → D+1 日快照)一行:
// 两端快照的时刻与余额(`ChannelBalanceSnapshot`)· 期间我方应得 Σ(实付 − 手续费)· 对方余额变化 · 差额 · 结论(`ReconRun`)。
// 我方应得与差额调 D06 判定用的同一份函数算(`fiatReconRunsView.ts`),不在页面另写口径;结论不重判,只读落库的那一行。
//
// ~~商户出金登记本页不做~~ **勘误(T10e,台账 D-556 / D-563)**:商户出金登记已上线,入口就在本页签顶部
// (`MerchantWithdrawalPanel`)。已生效的登记在判定时从差额里扣掉;每个窗口行多一列「已登记出金」(与判定同一个
// `windowOurs` 取数)。余额少了的窗口,提示改为指向本页登记入口;已建单的仍可到差错台「登记为商户出金」关单(晚登记的出路)。

function snapCell(s: SnapView | null, currency: string): ReactNode {
  if (!s) return <Text type="secondary">缺快照</Text>;
  return (
    <div>
      <div>{mono(minorText(s.balanceMinor, currency))}</div>
      <Text type="secondary" style={{ fontSize: 12 }}><TimeCell v={s.takenAt} /></Text>
    </div>
  );
}

function columnsOf(currency: string): ColumnsType<RunRow> {
  return [
    { title: '窗口日', dataIndex: 'windowDate', width: COL.tag, render: (v: string) => mono(v) },
    { title: '起点快照', key: 'prev', width: COL.datetime, render: (_: unknown, r) => snapCell(r.balance?.prev ?? null, currency) },
    { title: '终点快照', key: 'next', width: COL.datetime, render: (_: unknown, r) => snapCell(r.balance?.next ?? null, currency) },
    {
      title: '期间我方应得', key: 'ours', width: COL.money, align: 'right' as const,
      render: (_: unknown, r) => {
        const o = r.balance?.ours;
        if (!o) return <Text type="secondary">—</Text>;
        const tip = `${o.count} 笔入账 · Σ实付 ${minorText(o.paidMinor, currency)} − Σ手续费 ${minorText(o.feeMinor, currency)}${o.unknownCount > 0 ? `(另有 ${o.unknownCount} 笔实付或手续费未知,未计入)` : ''}`;
        return <Tooltip title={tip}>{mono(minorText(o.netMinor, currency))}</Tooltip>;
      },
    },
    {
      title: '对方余额变化', key: 'theirs', width: COL.money, align: 'right' as const,
      render: (_: unknown, r) => (r.balance?.theirsDeltaMinor ? mono(minorText(r.balance.theirsDeltaMinor, currency)) : <Text type="secondary">—</Text>),
    },
    {
      title: '已登记出金', key: 'withdrawn', width: COL.money, align: 'right' as const,
      render: (_: unknown, r) => {
        const w = r.balance?.merchantWithdrawnMinor;
        if (w === null || w === undefined) return <Text type="secondary">—</Text>;
        return (
          <Tooltip title="窗口内此刻已生效(审批通过)的商户出金登记合计;判定时从我方应得里扣掉。判定之后才批准的,这里会显示、但不改已下的结论">
            {mono(minorText(w, currency))}
          </Tooltip>
        );
      },
    },
    {
      title: '差额', key: 'diff', width: COL.money, align: 'right' as const,
      render: (_: unknown, r) => {
        const b = r.balance;
        if (!b?.diffMinor) return <Text type="secondary">—</Text>;
        return (
          <Tooltip title={`我方应得 − 已登记出金 − 对方变化;正数 = 对方余额比应得的少。容差 ${minorText(b.toleranceMinor, currency)}(笔数 × 1 分)`}>
            {mono(minorText(b.diffMinor, currency))}
          </Tooltip>
        );
      },
    },
    {
      title: '结论', key: 'state', width: COL.tag,
      render: (_: unknown, r) => <AuditTag level={r.state} accountsChecked={runTagCheckedCount(r)} mapping={BALANCE_RUN_TAG} />,
    },
    {
      title: '说明', key: 'reason', width: COL_TEXT, ellipsis: REASON_ELLIPSIS,
      render: (_: unknown, r) => reasonText(r.error ? `整轮异常:${r.error}` : r.unresolvableReason),
    },
    {
      title: '未关闭差错单', key: 'open', width: COL.shortId,
      render: (_: unknown, r) => openExceptionsCell(r.windowDate, r.openExceptions, 'D06'),
    },
    { title: '结论时刻', dataIndex: 'finishedAt', width: COL.datetime, render: (v: string) => <TimeCell v={v} /> },
  ];
}

export function BalanceCoarseTab({ channels }: { channels: string[] }) {
  const [channel, setChannel] = useState(channels[0] ?? '');
  if (!channel) return <Card><AdminEmpty text="还没有接入余额粗核的法币通道" /></Card>;
  return <BalanceCoarseBody key={channel} channels={channels} channel={channel} onChannel={setChannel} />;
}

function BalanceCoarseBody({ channels, channel, onChannel }: { channels: string[]; channel: string; onChannel: (c: string) => void }) {
  const { state, loading, reload, setRange } = useFiatRuns('D06', channel);
  const data = state.kind === 'ready' ? state.data : null;
  const columns = columnsOf(data?.currency ?? 'CNY');
  const downWindows = (data?.rows ?? []).filter((r) => r.openExceptions.some((x) => x.kind === 'balance_down')).map((r) => r.windowDate);
  return (
    <Card title={`${channelName(channel)} · 余额粗核(每天一张余额快照,相邻两张之间对账)`}>
      <MerchantWithdrawalPanel channel={channel} currency={data?.currency ?? 'CNY'} onChanged={() => void reload()} />
      {downWindows.length > 0 && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }}
          message="有窗口的通道余额比我方应得的少"
          description={
            <Space direction="vertical" size={4}>
              <span>如果是商户出金,先在本页上方「登记出金」登记并经另一人批准;已建出的差错单再到差错台用「登记为商户出金」关单(登记合计与差额在容差内时一人即可关,否则需复核)。</span>
              <Space wrap size={8}>
                {downWindows.map((w) => (
                  <a key={w} href={exceptionsDeepLinkHref({ dimension: 'D06', kind: 'balance_down', window: w })}>{w} · 去差错台</a>
                ))}
              </Space>
            </Space>
          } />
      )}
      <RangeBar data={data} onChange={setRange} onRefresh={reload} refreshing={loading} dayCutNote={FIAT_DAY_CUT_NOTE} extra={<ChannelPicker channels={channels} value={channel} onChange={onChannel} />} />
      {state.kind === 'error' && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} message="加载失败" description={state.reason}
          action={<Button size="small" onClick={() => void reload()}>重试</Button>} />
      )}
      <AdminTable<RunRow> ghost rowKey="runId" loading={loading} dataSource={data?.rows ?? []} columns={columns}
        pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
        locale={{ emptyText: <AdminEmpty text="这段时间还没有余额粗核的结论 —— 第一张余额快照之后的第二天起才有窗口" /> }}
        scroll={{ x: sumColumnWidths(columns) }} />
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
        一行 = 一个窗口:从窗口日那张余额快照到次日那张之间。我方应得 = 这段时间入账的单 Σ(实付 − 手续费);差额 = 我方应得 − 已登记出金(已生效的)− 对方余额变化,
        容差 = 笔数 × 1 分。超了先等下一个窗口合并重判(快照时刻落在日界附近造成的漂移),合并后仍超才建单。任一端缺快照 = 核不了。
      </Text>
    </Card>
  );
}
