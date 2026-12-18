import { pageGuard } from '@/lib/adminSession';
import { PageTitle } from '../PageTitle';
import { BonusGrants } from '../promo-rules/BonusGrants';

// (2026-07-25)原为「营销规则」页的一个 Tab,拆成独立页。
// 理由是意图不同:规则页是**配置**(建活动、改参数、启停),这里是**运维**
// (看谁拿了多少、取消进行中的奖金)。两者塞在同一页的 Tab 里,会让「营销规则」
// 这个名字同时指两件事,运营找「某人的奖金为什么还没转出」时不会想到点规则页。
export default async function Page() {
  await pageGuard('marketing.manage', { tenantOnly: true });
  return (
    <div>
      <PageTitle title="奖金发放记录" desc="全部锁定奖金的发放与打码进度(含规则引擎发放)。取消进行中的奖金会收回锁定金额 —— 这是奖金管理动作,不改任何规则。" />
      <BonusGrants />
    </div>
  );
}
