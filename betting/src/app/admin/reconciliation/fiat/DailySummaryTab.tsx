'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Card, Popover, Space, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminTable, fmtUsd } from '@/components/admin';
import { COL, sumColumnWidths } from '@/lib/adminColumnWidths';
import { exceptionsDeepLinkHref } from '@/lib/reconExceptionDeepLinkSpec';
import { FIAT_DAILY_MAX_SPAN_DAYS } from '@/lib/fiatDailySummarySpec';
import { channelName } from './ChannelCapabilityTab';
import { ChannelPicker } from './PerTxRecheckTab';
import { FIAT_DAY_CUT_NOTE, RangeBar, minorText, mono } from './fiatRunsShared';

const { Text } = Typography;

// 「日汇总」页签(T11c,战役「对账优化」,D07「每日」那一半,台账 D-560)。**只读**,读时聚合、不做判定:
// 每个通道日一行 —— 当天入账笔数 · 实付合计 · 入账美元 · 手续费合计 · 实付 / 手续费未知的笔数 · 金额不符笔数 ·
// 其中已冲正(笔数与实付)。口径在 `fiatDailySummarySpec.ts`(冲正单按入账日算进当天、另列;未知不当 0)。
//
// 「金额不符」「其中已冲正」可点,点开是这一天的单号:
// · 金额不符 → 另给「去差错台」,深链带维度 D05 + 细类「金额不符」(T11b 的深链参数)。**不带窗口日**:入账当场建的
//   金额不符单(`fiatMismatch.ts`)不记窗口日,带上就筛成空表;所以差错台里是全部金额不符单,不限这一天,按单号找。
// · 其中已冲正 → 没有差错单可跳(冲正是运营动作,不是差错),充值订单列表也不收地址参数筛选 —— 只给单号,
//   到「充值订单」按单号搜索看冲正原因。

// 表格排成 `tableLayout="fixed"`:antd 默认按内容自动分宽,写在列上的宽度不作数(T11b 实测);这张表没有长文本列,
// 不借 `ellipsis` 触发,直接声明。

const EXCEPTIONS_AMOUNT_DIFF_HREF = exceptionsDeepLinkHref({ dimension: 'D05', kind: 'amount_diff' });

// ── 接口响应形状(`jsonOk` 序列化后:BigInt → 字符串)────────────────────────────────────
interface DailyRow {
  day: string; count: number; paidMinor: string; creditedUsdCents: string; feeMinor: string;
  paidUnknownCount: number; feeUnknownCount: number; mismatchCount: number;
  reversedCount: number; reversedPaidMinor: string; reversedPaidUnknownCount: number;
  mismatchOrderIds: string[]; mismatchOrderIdsTruncated: boolean;
  reversedOrderIds: string[]; reversedOrderIdsTruncated: boolean;
}
interface DailyData { channel: string; currency: string; dayCutOffsetMin: number; from: string; to: string; rows: DailyRow[] }
type DailyState = { kind: 'loading' } | { kind: 'error'; reason: string } | { kind: 'ready'; data: DailyData };

function useFiatDaily(channel: string) {
  const [range, setRange] = useState<[string, string] | null>(null);
  const [state, setState] = useState<DailyState>({ kind: 'loading' });
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ channel });
      if (range) { q.set('from', range[0]); q.set('to', range[1]); }
      const res = await fetch(`/api/admin/reconciliation/fiat/daily?${q.toString()}`);
      const json = await res.json().catch(() => null) as { ok: boolean; data?: DailyData; error?: string } | null;
      if (json?.ok && json.data) setState({ kind: 'ready', data: json.data });
      else setState({ kind: 'error', reason: json?.error ?? `加载失败(${res.status})` });
    } catch {
      setState({ kind: 'error', reason: '网络错误,请重试' });
    } finally {
      setLoading(false);
    }
  }, [channel, range]);
  useEffect(() => { void load(); }, [load]);
  return { state, loading, reload: load, setRange };
}

/** 点开看这一天是哪几张单;`extra` 放跳转。 */
function orderIdsPopover(title: string, ids: string[], truncated: boolean, total: number, extra: ReactNode): ReactNode {
  return (
    <div style={{ maxWidth: 360 }}>
      <Text strong style={{ display: 'block', marginBottom: 6 }}>{title}</Text>
      <div style={{ maxHeight: 220, overflowY: 'auto' }}>
        {ids.map((id) => <div key={id}><Text copyable style={{ fontSize: 12 }}>{mono(id)}</Text></div>)}
      </div>
      {truncated && <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>只列前 {ids.length} 张,共 {total} 张</Text>}
      <div style={{ marginTop: 8 }}>{extra}</div>
    </div>
  );
}

function columnsOf(currency: string): ColumnsType<DailyRow> {
  return [
    { title: '通道日', dataIndex: 'day', width: COL.tag, render: (v: string) => mono(v) },
    { title: '入账笔数', dataIndex: 'count', width: COL.num, align: 'right' as const, render: (v: number) => mono(v) },
    { title: '实付合计', dataIndex: 'paidMinor', width: COL.money, align: 'right' as const, render: (v: string) => mono(minorText(v, currency)) },
    { title: '入账美元', dataIndex: 'creditedUsdCents', width: COL.money, align: 'right' as const, render: (v: string) => mono(fmtUsd(v)) },
    { title: '手续费合计', dataIndex: 'feeMinor', width: COL.money, align: 'right' as const, render: (v: string) => mono(minorText(v, currency)) },
    {
      // 未知不当 0 加进合计(D-560 第 2 条):合计只含已知的那部分,少算了几笔在这一格看得见。
      title: '实付 / 手续费未知', key: 'unknown', width: COL.shortId, align: 'right' as const,
      render: (_: unknown, r) => {
        const text = mono(`${r.paidUnknownCount} / ${r.feeUnknownCount}`);
        if (r.paidUnknownCount === 0 && r.feeUnknownCount === 0) return <Text type="secondary">{text}</Text>;
        return (
          <Tooltip title={`实付未知 ${r.paidUnknownCount} 笔、手续费未知 ${r.feeUnknownCount} 笔,都没有算进左边的合计(不当 0)。运营「确认到账」的单没有通道回执,手续费无从得知。`}>
            <Text type="warning">{text}</Text>
          </Tooltip>
        );
      },
    },
    {
      title: '金额不符', key: 'mismatch', width: COL.num, align: 'right' as const,
      render: (_: unknown, r) => {
        if (r.mismatchCount === 0) return <Text type="secondary">{mono(0)}</Text>;
        return (
          <Popover trigger="click" content={orderIdsPopover(
            `${r.day} 入账、金额不符的单`, r.mismatchOrderIds, r.mismatchOrderIdsTruncated, r.mismatchCount,
            <Space direction="vertical" size={2}>
              <a href={EXCEPTIONS_AMOUNT_DIFF_HREF}>去差错台(D05 · 金额不符)→</a>
              <Text type="secondary" style={{ fontSize: 12 }}>差错台列出全部金额不符单,不限这一天;按上面的单号找。</Text>
            </Space>,
          )}>
            <a>{mono(r.mismatchCount)}</a>
          </Popover>
        );
      },
    },
    {
      title: '其中已冲正', key: 'reversed', width: COL.tag, align: 'right' as const,
      render: (_: unknown, r) => {
        if (r.reversedCount === 0) return <Text type="secondary">{mono(0)}</Text>;
        return (
          <Popover trigger="click" content={orderIdsPopover(
            `${r.day} 入账、事后被冲正的单`, r.reversedOrderIds, r.reversedOrderIdsTruncated, r.reversedCount,
            <Text type="secondary" style={{ fontSize: 12 }}>冲正原因在「充值订单」按单号搜索查看。</Text>,
          )}>
            <a>{mono(r.reversedCount)}</a>
          </Popover>
        );
      },
    },
    {
      title: '冲正单实付', dataIndex: 'reversedPaidMinor', width: COL.money, align: 'right' as const,
      render: (v: string, r) => (r.reversedCount === 0
        ? <Text type="secondary">{mono(minorText(v, currency))}</Text>
        : (
          <Tooltip title={`已含在左边的实付合计里(冲正单按入账日算进当天)${r.reversedPaidUnknownCount > 0 ? `;另有 ${r.reversedPaidUnknownCount} 笔实付未知` : ''}`}>
            {mono(minorText(v, currency))}
          </Tooltip>
        )),
    },
  ];
}

export function DailySummaryTab({ channels }: { channels: string[] }) {
  const [channel, setChannel] = useState(channels[0] ?? '');
  if (!channel) return <Card><AdminEmpty text="还没有接入对账的法币通道" /></Card>;
  return <DailySummaryBody key={channel} channels={channels} channel={channel} onChannel={setChannel} />;
}

function DailySummaryBody({ channels, channel, onChannel }: { channels: string[]; channel: string; onChannel: (c: string) => void }) {
  const { state, loading, reload, setRange } = useFiatDaily(channel);
  const data = state.kind === 'ready' ? state.data : null;
  const columns = columnsOf(data?.currency ?? 'CNY');
  const empty = !!data && data.rows.every((r) => r.count === 0);
  return (
    <Card title={`${channelName(channel)} · 日汇总(每个通道日进了多少)`}>
      <RangeBar data={data} onChange={setRange} onRefresh={reload} refreshing={loading} dayCutNote={FIAT_DAY_CUT_NOTE} maxSpanDays={FIAT_DAILY_MAX_SPAN_DAYS}
        extra={<ChannelPicker channels={channels} value={channel} onChange={onChannel} />} />
      {state.kind === 'error' && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} message="加载失败" description={state.reason}
          action={<Button size="small" onClick={() => void reload()}>重试</Button>} />
      )}
      <AdminTable<DailyRow> ghost rowKey="day" tableLayout="fixed" loading={loading} dataSource={empty ? [] : data?.rows ?? []} columns={columns}
        pagination={{ pageSize: FIAT_DAILY_MAX_SPAN_DAYS, hideOnSinglePage: true, showSizeChanger: false }}
        locale={{ emptyText: <AdminEmpty text="这段时间这个通道没有入账的单" /> }}
        scroll={{ x: sumColumnWidths(columns) }} />
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
        一行 = 一个通道日(按通道日切,不按租户时区)。一张单算在它入账的那一天;事后被冲正的单照样算在入账那天,
        「其中已冲正」是它们里面的一部分(实付合计已含)。实付 / 手续费合计只加已知的,未知的笔数单列,不当 0。
        「金额不符」是入账时实付与下单额不一致被标出的单。这里只是汇总,不下对不对得上的结论 —— 结论看「逐笔复核」「余额粗核」。
      </Text>
    </Card>
  );
}
