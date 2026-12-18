import { pageGuard } from '@/lib/adminSession';
import { FIAT_CHANNEL_CAPABILITIES } from '@/lib/reconChannelCapability';
import { fiatReconChannelInUse } from '@/lib/fiatRecon';
import { FiatReconClient } from './FiatReconClient';
import { FIAT_RECON_TABS, type FiatReconTab } from './fiatReconTabs';

export default async function FiatReconPage({ searchParams }: { searchParams: { tab?: string | string[] } }) {
  const op = await pageGuard('recon.manage', { tenantOnly: true });
  // 能力声明是代码里的纯数据(无 IO),服务端直接读了交给页面 —— 不为它另开一个接口。
  // `?tab=`:旧「对账管理」页那行跳转提示用 `statement` 直达「流水文件核对」;认不出的值回落到第一个页签(逐笔复核)。
  const tab = Array.isArray(searchParams.tab) ? searchParams.tab[0] : searchParams.tab;
  const initialTab: FiatReconTab = (FIAT_RECON_TABS as readonly string[]).includes(tab ?? '') ? tab as FiatReconTab : 'recheck';
  const capabilities = Object.values(FIAT_CHANNEL_CAPABILITIES);
  // 本租户接没接入各法币通道(T41 走查前修复第 9 条):判据只用到期复核 / 回补同一份 `fiatReconChannelInUse`
  // (能力声明为逐笔复核已实现 + 本租户用过这个通道)。没接入的通道,它的几个页签显示「本租户未接入」空态,不取结论。
  const inUse = await Promise.all(capabilities.map(async (c) => ((await fiatReconChannelInUse(op.tenantId!, c.channel)) ? c.channel : null)));
  return <FiatReconClient capabilities={capabilities} inUseChannels={inUse.filter((c): c is string => c !== null)} initialTab={initialTab} />;
}
