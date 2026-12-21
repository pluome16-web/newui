import { requirePlayerUiV2 } from '../gate';
import { signedInHere } from '../(auth)/signedIn';
import { resolveTenant } from '@/lib/tenant';
import { getCurrentUser } from '@/lib/auth';
import { listPlayerPromotions } from '@/lib/promoPlayer';
import { loadCategoryMaps } from '@/lib/gameCategories';
import { v2OfferCards, v2OfferFilters } from '@/components/v2/pages/offers/offersView';
import { OffersPage } from '@/components/v2/pages/offers/OffersPage';
// 本页的几处样式补丁(标题叠字、状态签、字号下限),选择器都在 `.w2` 之下。在页面这里引(同 P2 home.css)。
import '@/components/v2/pages/offers/offers.css';

export const dynamic = 'force-dynamic'; // 个人态(已参与 / 可报名)跟会话走
// 不写 metadata:标签页标题沿用根布局 `generateMetadata` → `playerSiteMeta(本租户品牌名)`(X9 #32 · D-706,与首页 / 大厅同一份)。

// /v2 优惠页(P4;设计稿 offers 视图 + 宽屏 `pcOffers()`)。第一句调开关闸(理由见 `../gate.ts`)。
//
// 取数调**旧活动页同一个读侧** `listPlayerPromotions(tenant.id, user?.id ?? null)`(D-661),租户只信 Host。
// 用户只认本域名租户的会话(会话租户 ≠ 本域名租户 → 按访客取)。
// 分类名取租户自己的(`loadCategoryMaps`,旧活动页同一取法)。取数失败 → 错误态 + 服务端日志,不显示空白。
export default async function V2OffersPage() {
  await requirePlayerUiV2();
  const [tenant, user, here] = await Promise.all([resolveTenant(), getCurrentUser(), signedInHere()]);
  // 个人态只认本域名租户的会话:判法用登录页 / 个人中心同一份 `signedInHere`(与外壳布局同口径),不另写。
  const userId = here && user ? user.id : null;
  let failed = false;
  const [promos, maps] = tenant
    ? await Promise.all([
      listPlayerPromotions(tenant.id, userId).catch((e) => {
        console.error('[playerUiV2] 优惠页取活动失败', e);
        failed = true;
        return [];
      }),
      loadCategoryMaps(tenant.id).catch((e) => {
        console.error('[playerUiV2] 优惠页取分类名失败,筛选项用设计稿的字', e);
        return null;
      }),
    ])
    : [[], null] as const;
  const now = new Date();
  const cards = v2OfferCards(promos, now);
  const categories = [...(maps?.categories ?? [])]
    .filter((c): c is typeof c & { key: string } => !!c.key)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((c) => ({ key: c.key, label: c.label }));
  return <OffersPage cards={cards} filters={v2OfferFilters(cards, categories)} failed={failed} />;
}
