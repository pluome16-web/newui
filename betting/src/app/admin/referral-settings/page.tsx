import { pageGuard } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { configWithoutCustody } from '@/lib/custody';
import { listVenues } from '@/lib/venues';
import { venueMarginFacts } from '@/lib/venueMarginFacts';
import { loadCategoryMaps } from '@/lib/gameCategories';
import { getVipTiers } from '@/lib/vipConfig';
import { rebateBlockOf } from '@/lib/rebateVenueSpec';
import { savedVenueMarginInput } from '@/lib/venueMarginSpec';
import { referralTurnoverSince } from '@/lib/referralConfig';
import { PageTitle } from '../PageTitle';
import { ReferralSettingsForm, type ReferralSettingsInitial } from '../referrals/ReferralSettingsForm';

// (2026-07-25)原为「系统配置」页的一个 Tab。拆成独立页的理由:它们各自是一块完整的
// 业务配置,而 8 个 Tab 的聚合页让运营必须先记住"它在第几个 Tab"才能找到。
//
// 2026-09-17 全民推广新计佣(PRD `2026-09-17-referral-turnover-commission` §3.7):比例按游戏大类配、
// 个别场馆可单独改,运营填百分比(存储单位见 `referralDailySpec`)。**首屏直出**:大类、场馆、利润空间料都在服务端装好,
// 表单不在挂载后再拉一次(与返水规则页同一取舍)。
export default async function Page() {
  const op = await pageGuard('settings.manage', { tenantOnly: true });
  const tenantId = op.tenantId!;
  const [tenant, venues, maps] = await Promise.all([
    prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } }),
    listVenues(tenantId),
    loadCategoryMaps(tenantId),
  ]);
  const config = configWithoutCustody(tenant.config) as Record<string, unknown>;
  const loyalty = (config.loyalty as Record<string, unknown> | undefined) ?? {};
  const block = rebateBlockOf(config);
  const levels = getVipTiers(tenant).map((t) => t.level);
  const facts = await venueMarginFacts(tenantId, venues, tenant.config);

  const categories = maps.categories
    .filter((c): c is typeof c & { key: string } => !!c.key)
    .map((c) => ({ key: c.key, label: c.label }));
  const labelOf = new Map(categories.map((c) => [c.key, c.label]));

  const initial: ReferralSettingsInitial = {
    loyalty,
    since: referralTurnoverSince(tenant)?.toISOString() ?? null,
    categories,
    venues: venues.map((v) => ({
      key: v.key, name: v.name, categoryKey: v.categoryKey, categoryLabel: labelOf.get(v.categoryKey) ?? v.categoryKey,
      enabled: v.enabled,
      // 判超额要的返水那一半取**已保存**的返水配置 —— 这一页不编辑返水。算法与返水规则页同一组纯函数。
      margin: savedVenueMarginInput(block, v.key, facts[v.key], levels),
    })),
    excludedGames: block.excluded?.length ?? 0,
  };

  return (
    <div>
      <PageTitle title="返佣设置" desc="按游戏大类(个别场馆可单独改)设置各级返佣比例(有效投注的百分之几)、有效下线门槛、封顶与里程碑奖励。" />
      <ReferralSettingsForm initial={initial} />
    </div>
  );
}
