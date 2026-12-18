import { pageGuard } from '@/lib/adminSession';
import { PageTitle } from '../PageTitle';
import { PromoApplications } from './PromoApplications';
import { listApplications } from '@/lib/promoApplications';
import { parseFundsPage } from '@/lib/fundsListSpec';

// 「活动审核」页(批 3,PRD `docs/prd/2026-09-18-promo-p0-coverage.md` §3.3C)。
//
// 它是**业务队列**(像提现队列),不是第二套审批面:运营在这里点「批准发放」,
// 那个动作才进 2026-08-02 的统一审批闸,由**另一个人**在「审批待办」里批准,钱才发出去。
// 待办项没有新增 —— 沿用既有的「待我审批」。
export default async function Page() {
  const operator = await pageGuard('marketing.manage', { tenantOnly: true });
  // **首屏服务端直出**(后台规范:「挂载后再拉」= 两次串行往返 + 中间零反馈)。
  // 取的是默认那一档(待处理)的第一页 —— 与客户端挂载时的默认筛选一致,
  // 两边不一致的话首屏会闪一下别的数据。
  // **每页多少条只有一份口径** —— 与接口那条路走同一个解析器(不传参 = 第一页)。
  // 在这里手写一个 20 的形态是:哪天改了默认页大小,首屏与翻页之后的页大小不一样,
  // 而两处代码单看都对。
  const { skip, take } = parseFundsPage(null, null);
  const first = await listApplications({ tenantId: operator.tenantId!, status: 'PENDING', skip, take });
  return (
    <div>
      <PageTitle
        title="活动审核"
        desc="要人工审核才发的活动奖励都排在这里。点「批准发放」只是提交审批,还要另一个人在「审批待办」里批准,钱才真的发出去。超过 7 天没人处理的会作废 —— 作废的钱不会发,也不会顺延到下一期。"
      />
      <PromoApplications
        initialRows={first.rows.map((r) => ({
          ...r,
          // Date 不能直接过 RSC 边界后当字符串用 —— 展示侧一律收 ISO 串,格式化走 `useAdminTime`。
          createdAt: r.createdAt.toISOString(),
          resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
        }))}
        initialTotal={first.total}
      />
    </div>
  );
}
