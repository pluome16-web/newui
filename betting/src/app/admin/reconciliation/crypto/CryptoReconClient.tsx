'use client';
import { Tabs } from 'antd';
import { AdminPageHeader, AdminBlockErrorBoundary } from '@/components/admin';
import type { CryptoNetworkOption } from '@/lib/cryptoReconRunsViewSpec';
import { CryptoRunsTab } from './CryptoRunsTab';
import { BackfillEntry } from '../BackfillEntry';
import { CRYPTO_RECON_TABS, CRYPTO_TAB_META, type CryptoReconTab } from './cryptoReconTabs';

// 「加密渠道对账」页(PRD 2026-09-22-reconciliation-system T3 页,§5.1;战役「对账优化」T9a,台账 D-569)。
// 四个页签:充值(D01)· 提现(D02)· 归集(D03)· 地址余额与冻结(D04),每个页签一条链一张结论表 ——
// 每行 = (窗口日, 轮次) 的最新一轮。页头右侧「历史回补」按钮 + 「回补任务」抽屉(T9c 第③段,与法币页共用 `../BackfillEntry.tsx`);
// 回补跑出的结论照样落进这几张表,「轮次」列写「历史回补」。

export function CryptoReconClient({ networks, initialTab }: { networks: CryptoNetworkOption[]; initialTab: CryptoReconTab }) {
  return (
    <div>
      <AdminPageHeader
        title="加密渠道对账"
        desc="链上那一侧的对账:每条链每天的充值勾对、提现核对、归集核对、地址余额筛查与冻结检查,各自一轮的结论、覆盖率与数据源;对不上的单子去差错台处理。"
        extra={<BackfillEntry kind="CRYPTO" />}
      />
      <Tabs
        defaultActiveKey={initialTab}
        items={CRYPTO_RECON_TABS.map((key) => {
          const { dimension, label } = CRYPTO_TAB_META[key];
          return {
            key, label,
            children: <AdminBlockErrorBoundary label={label}><CryptoRunsTab dimension={dimension} networks={networks} /></AdminBlockErrorBoundary>,
          };
        })}
      />
    </div>
  );
}
