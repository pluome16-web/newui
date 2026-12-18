import 'server-only';

// 旧营销活动(Campaign)体系的**残骸**。
//
// 2026-07-24 退役批次2 删掉了 legacy 执行路径;2026-07-25 删掉了最后的产品面
// (`/admin/marketing` 页与 `/api/admin/campaigns` 两个路由)—— 于是 `listCampaigns` /
// `setCampaignStatus` / `getCampaign` / `campaignGrantable` 全部失去消费方,一并删除。
//
// **`Campaign` 表本身保留**,两职:
//   ① 历史发放的归属与报表(`BonusGrant.campaignId`);
//   ② 迁移产物规则(`budgetRef.kind='campaign'`)的预算账本 —— `Campaign.grantedCents`
//      仍由 L1 `rewardBudget` 的 campaign 档在扣。
// 生产上 test1 的 Campaign 已是零行,但这两条语义还在代码里承重,不能因为"现在没数据"就删。

/** **禁止新建活动**(退役批次2,#229 的终态)。
 *
 *  留着这个只会抛错的函数不是洁癖问题:它是一道**会红的闸**。`e2e-promo-operability` ⑥
 *  断言调用它必被拒 —— 哪天有人"顺手"把建活动的能力加回来,那条断言立刻红。
 *  删掉函数等于把这道闸也删了,而旧活动建出来的后果是**永久静默**:后台显示「进行中」、
 *  玩家充值一分不发、全链路零错误提示。 */
export async function createCampaign(_args: Record<string, unknown>): Promise<never> {
  // 文案里刻意不再出现「营销活动体系」—— 后台菜单现在就叫「营销活动」(2026-07-25 改名),
  // 说"营销活动体系已退役、请去营销活动页"会把人绕晕。这里说的是**旧的那套**。
  throw new Error('旧活动体系已退役 —— 新活动请在后台「营销活动」页创建');
}
