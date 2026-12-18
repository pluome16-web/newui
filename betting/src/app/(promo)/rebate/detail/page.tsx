import { getCurrentUser } from '@/lib/auth';
import { LoginButton } from '@/components/AuthButtons';
import { PromoIntro } from '@/components/aurora/PromoNav';
import { rebateDetailFeed, resolveRebateVenueKey } from '@/lib/rebateDetailFeed';
import { RebateDetailFeedClient, type RebateFeedPage } from './RebateDetailFeedClient';

// 返水明细独立页(PRD `docs/prd/2026-09-12-rebate-detail-page.md`)。
//
// **手机端是它的主场**:返水页那一大块明细搬到了这里,没有翻页控件,往下滑就一直出。
// **桌面端不放入口**(那一页明细就在眼前,再放个下钻入口就是同一件事一屏两处),
// 但这个地址在桌面直链能正常打开 —— 地址是对外资产,不做 404。
//
// 标题与返回箭头在**外框**(`PromoShell` 的子页形态,由 `promoRoutes.PROMO_SUBPAGES` 登记),
// 所以这一页**自己不写 h1**(优惠中心守卫④)。
//
// 首批在服务端直出,后续走 `/api/vip/rebate/detail` —— 两边调的是同一个 `rebateDetailFeed`。
export default async function RebateDetailPage({ searchParams }: { searchParams: { venue?: string } }) {
  const user = await getCurrentUser();

  if (!user) {
    return (
      <div className="space-y-5">
        <PromoIntro subtitle="按天查看每笔返水与领取记录。" />
        <div className="glass flex flex-wrap items-center justify-between gap-3 rounded-3xl p-5 sm:p-6">
          <p className="text-sm" style={{ color: 'var(--au-sub)' }}>登录后查看你的返水明细。</p>
          <LoginButton label="登录解锁" />
        </div>
      </div>
    );
  }

  // `?venue=` 只是筛选维度,**不是租户身份** —— 取数的 where 仍然是会话里的 tenantId + userId。
  // 不是这个玩家有过返水的场馆就回落「全部」(非法值直接当条件的形态是"页面永远空着")。
  const venueKey = await resolveRebateVenueKey(user.tenantId, user.id, searchParams.venue ?? null);
  let initialError = false;
  let first: RebateFeedPage;
  try {
    first = await rebateDetailFeed({
      tenantId: user.tenantId,
      userId: user.id,
      cursor: null,
      venueKey,
    });
  } catch {
    // 首屏取数失败也要给玩家一个可重试的页面,不能直接落进整站错误边界。
    initialError = true;
    first = { rows: [], venue: venueKey, nextCursor: null, hasMore: true, venues: [] };
  }

  return (
    <div className="nfgg-rebate-detail-page lg:space-y-4">
      <PromoIntro subtitle="实时返水逐笔计提,日结返水按日汇总;领取后入可用余额。" />
      <RebateDetailFeedClient initial={first} initialError={initialError} />
    </div>
  );
}
