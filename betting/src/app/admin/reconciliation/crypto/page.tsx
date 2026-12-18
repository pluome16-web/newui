import { pageGuard } from '@/lib/adminSession';
import { cryptoReconNetworkOptions } from '@/lib/cryptoReconRunsView';
import { CryptoReconClient } from './CryptoReconClient';
import { CRYPTO_RECON_TABS, type CryptoReconTab } from './cryptoReconTabs';

export default async function CryptoReconPage({ searchParams }: { searchParams: { tab?: string | string[] } }) {
  const op = await pageGuard('recon.manage', { tenantOnly: true });
  // 网络选择的选项在服务端算好交给页面(本租户启用的链 + 有历史结论的已停用链),不为它另开一个接口。
  const networks = await cryptoReconNetworkOptions(op.tenantId!);
  // `?tab=`:认不出的值回落到第一个页签(充值)。
  const tab = Array.isArray(searchParams.tab) ? searchParams.tab[0] : searchParams.tab;
  const initialTab: CryptoReconTab = (CRYPTO_RECON_TABS as readonly string[]).includes(tab ?? '') ? tab as CryptoReconTab : 'deposit';
  return <CryptoReconClient networks={networks} initialTab={initialTab} />;
}
