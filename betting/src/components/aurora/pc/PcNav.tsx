import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { resolveTenant, tenantBrandName, tenantLogoUrls } from '@/lib/tenant';
import { getUserBalances } from '@/lib/ledger';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { referralEntryVisible } from '@/lib/referralConfig';
import { vipEnabled } from '@/lib/vipConfig';
import { loadCategoryEntries } from '@/components/aurora/CategoryBar';
import { PcNavClient } from './PcNavClient';

/**
 * 电脑端(≥1024px)顶栏的服务端那半(PRD 2026-09-23-pc-nfgg-desktop §3.1,原型 `NFGG-PC-首页.html` 的 `nav#nav`)。
 *
 * **只取数、不算口径**,每一样都来自旧顶栏(`TopBar`)同一个来源:
 *  · 品牌名 / 方形 logo —— `tenantBrandName` / `tenantLogoUrls`;
 *  · 品类 —— `loadCategoryEntries`(与 `CategoryBar` 同一个函数,同源同序,绝不写死分类名);
 *  · 余额初值 —— `getUserBalances` 取主币种,与 `TopBar` 同一行写法;之后的实时值只收 `BalanceCapsule` 的广播;
 *  · 「推广返佣」显不显示 —— `referralEntryVisible`(与个人中心菜单同一个判定);
 *  · VIP 角标 —— 只在租户开了 VIP 时显示玩家已物化的 `vipLevel`,关着就不画(不编数字)。
 *
 * 渲染位置由根布局决定:`hidden lg:block` 容器里,手机永远不显示。旧 `TopBar` 在电脑端被 `lg:hidden` 摁住但**仍挂载**
 * (余额胶囊是「钱变了 → 整页重算」的唯一挂点,见 `BalanceCapsule`),所以这里不再重复那套刷新。
 */
export async function PcNav({ supportEnabled }: { supportEnabled: boolean }) {
  const [user, tenant, cats] = await Promise.all([getUserEvenIfSiteSuspended(), resolveTenant(), loadCategoryEntries()]);
  const brandName = tenantBrandName(tenant);
  const logos = tenantLogoUrls(tenant);

  let account: Parameters<typeof PcNavClient>[0]['account'] = null;
  if (user) {
    let balance = '0';
    const balances = await getUserBalances(user.id, user.tenantId);
    const match = balances.find((b) => b.currency === ACCOUNT_CURRENCY) ?? balances[0];
    if (match) balance = fromMinorUnits(match.balance, match.currency);
    const name = user.displayName || user.username || '';
    account = {
      name,
      initial: name.slice(0, 1).toUpperCase(),
      avatarUrl: user.avatarUrl,
      balance,
      vipLevel: vipEnabled(tenant) ? user.vipLevel : null,
      playerNo: user.playerNo,
      showReferral: referralEntryVisible(tenant),
    };
  }

  return (
    <PcNavClient
      brandName={brandName}
      logoMark={logos.mark}
      cats={cats}
      supportEnabled={supportEnabled}
      account={account}
    />
  );
}
