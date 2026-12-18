'use client';
import { Card, Tabs } from 'antd';
import type { ReactNode } from 'react';
import type { FiatChannelCapability } from '@/lib/reconChannelCapability';
import { AdminPageHeader, AdminBlockErrorBoundary, AdminEmpty } from '@/components/admin';
import { ChannelCapabilityTab, channelName } from './ChannelCapabilityTab';
import { StatementFileTab } from './StatementFileTab';
import { PerTxRecheckTab } from './PerTxRecheckTab';
import { BalanceCoarseTab } from './BalanceCoarseTab';
import { FeeReconTab } from './FeeReconTab';
import { BackfillEntry } from '../BackfillEntry';
import { DailySummaryTab } from './DailySummaryTab';
import type { FiatReconTab } from './fiatReconTabs';

// 「法币渠道对账」页(PRD 2026-09-22-reconciliation-system T4 页,§5.3;战役「对账优化」T11a / T11b)。
// 页签顺序照 PRD 页面地图:逐笔复核 · 余额粗核 · 日汇总 · 费率核对 · 流水文件核对 · 通道能力与盲区 —— 先看结论,再看明细与说明。
// 日汇总(T11c)是读时聚合的展示表,不做判定:列出每个接入对账的法币通道(有适配器就能汇总,不看核对能力声明)。
// 三个核对页签的通道清单读能力声明(与定时任务同一份):哪个通道声明了哪项核对已接入,就出现在哪个页签里。
// 页头右侧「历史回补」按钮 + 「回补任务」抽屉(T9c 第③段,与加密页共用 `../BackfillEntry.tsx`):法币回补 = 逐笔复核(D05)+ 费率核对(D21)。

// T41(走查前修复第 9 条,口径指挥官定):页签保留;本租户**没接入**的通道(`inUseChannels` 里没有,判据由服务端页按
// `fiatRecon.fiatReconChannelInUse` 算)在逐笔复核 / 余额粗核 / 日汇总 / 费率核对四个页签里显示「本租户未接入 <通道>」空态,
// **不取数、不给任何「一致 / 都已配好」类结论**(此前没开 SGPay 的租户在费率核对页看到「在用的子通道都已配合同价」)。
// 流水文件核对(导入任意通道的流水)与通道能力与盲区(平台的能力声明)不受影响。

/** 这个页签:声明了能力的通道里,本租户一个都没接入 → 空态;否则只把接入了的交给页签。 */
function connectedOnly(declared: string[], inUse: ReadonlySet<string>, render: (channels: string[]) => ReactNode): ReactNode {
  const connected = declared.filter((c) => inUse.has(c));
  if (declared.length > 0 && connected.length === 0) {
    const names = declared.map(channelName).join('、');
    return <Card><AdminEmpty text={`本租户未接入 ${names}(还没有这个通道的法币单,对账不会跑,这里没有结论)`} /></Card>;
  }
  return render(connected);
}

export function FiatReconClient({ capabilities, inUseChannels, initialTab }: {
  capabilities: FiatChannelCapability[]; inUseChannels: string[]; initialTab: FiatReconTab;
}) {
  const inUse = new Set(inUseChannels);
  const recheck = capabilities.filter((c) => c.reconImpl === 'PER_TX_RECHECK').map((c) => c.channel);
  const balance = capabilities.filter((c) => c.balanceReconImpl === 'SNAPSHOT_COARSE').map((c) => c.channel);
  const fee = capabilities.filter((c) => c.feeReconImpl === 'PER_TX_CONTRACT_FEE').map((c) => c.channel);
  const daily = capabilities.map((c) => c.channel);
  return (
    <div>
      <AdminPageHeader
        title="法币渠道对账"
        desc="法币通道(银行 / 支付渠道)这一侧的对账:每天逐笔向通道复核、余额粗核、手续费按合同价核对的结论与覆盖率;每个通道每天进了多少(日汇总);导入通道流水逐行只读核对(一分不入账);每个通道能核对什么、核对不到什么。"
        extra={<BackfillEntry kind="FIAT" />}
      />
      <Tabs
        defaultActiveKey={initialTab}
        items={[
          {
            key: 'recheck', label: '逐笔复核',
            children: <AdminBlockErrorBoundary label="逐笔复核">{connectedOnly(recheck, inUse, (ch) => <PerTxRecheckTab channels={ch} />)}</AdminBlockErrorBoundary>,
          },
          {
            key: 'balance', label: '余额粗核',
            children: <AdminBlockErrorBoundary label="余额粗核">{connectedOnly(balance, inUse, (ch) => <BalanceCoarseTab channels={ch} />)}</AdminBlockErrorBoundary>,
          },
          {
            key: 'daily', label: '日汇总',
            children: <AdminBlockErrorBoundary label="日汇总">{connectedOnly(daily, inUse, (ch) => <DailySummaryTab channels={ch} />)}</AdminBlockErrorBoundary>,
          },
          {
            key: 'fee', label: '费率核对',
            children: <AdminBlockErrorBoundary label="费率核对">{connectedOnly(fee, inUse, (ch) => <FeeReconTab channels={ch} />)}</AdminBlockErrorBoundary>,
          },
          {
            key: 'statement', label: '流水文件核对',
            children: <AdminBlockErrorBoundary label="流水文件核对"><StatementFileTab /></AdminBlockErrorBoundary>,
          },
          {
            key: 'capability', label: '通道能力与盲区',
            children: <AdminBlockErrorBoundary label="通道能力与盲区"><ChannelCapabilityTab capabilities={capabilities} /></AdminBlockErrorBoundary>,
          },
        ]}
      />
    </div>
  );
}
