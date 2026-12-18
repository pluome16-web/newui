// 返水规则(游戏管理 · 返水规则)。PRD `2026-09-07-rebate-venue-split` §3.3 / §3.7 / D-13;战役 T04。
//
// 返水费率此前长在「游戏返水规则」页上(此名已退役,那一页现名「生效值总览」),沿一条**五层运行时继承链**算出来(逐游戏 →
// 自建二级 → 厂商 → 一级 → 默认,留空往上找)。这一页把它换成一张显式的表:
// 行是**场馆**(T01 建的表,一款游戏恰好落一行),列是 VIP 等级或该行自己的打码阶梯,
// **每格都是真值,没有运行时兜底**。
//
// 权限 `settings.manage`(PRD D-13)—— 与场馆页那把 `games.manage` 是两把钥匙:
// 场馆是「游戏怎么分堆」(风控 + 产品),费率是「每堆返多少」(运营的经济决策)。
// 菜单按权限过滤,所以同组两把钥匙不会「看得见点不开」。
import { pageGuard } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { configWithoutCustody } from '@/lib/custody';
import { getVipTiers, vipEnabled } from '@/lib/vipConfig';
import { listVenues } from '@/lib/venues';
import { venueMarginFacts } from '@/lib/venueMarginFacts';
import { loadCategoryMaps } from '@/lib/gameCategories';
import { rebateBlockOf } from '@/lib/rebateVenueSpec';
import { referralRateConfig } from '@/lib/referralConfig';
import { RebateRulesClient } from './RebateRulesClient';

export default async function RebateRulesPage() {
  const op = await pageGuard('settings.manage', { side: 'tenant' });
  const tenantId = op.tenantId!;

  // **首屏直出**(`test/adminFirstPaint.test.ts` ⑦):费率网格在服务端就装配好,
  // 页面打开即是内容,不是「挂载后再拉一次」。排除名单的游戏下拉要遍历整份目录(2000+ 款),
  // 那一份仍在客户端后填 —— 与场馆页同一取舍(表格先出来,慢的后到)。
  const [tenant, venues, maps] = await Promise.all([
    prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } }),
    listVenues(tenantId),
    loadCategoryMaps(tenantId),
  ]);

  // 等级轴与 VIP 页**同源**(`getVipTiers` 会按 XP 门槛升序重排并重新编号)——
  // 在这里自己数一遍 `config.vip.tiers` 的话,运营在 VIP 页插一档之后,
  // 这张表的列会和玩家实际的等级号错开一位,而两处代码单看都对。
  const tiers = getVipTiers(tenant).map((t) => ({ level: t.level, name: t.name }));
  // 场馆利润空间的取数料(PRD 2026-09-17-venue-margin §5):自动值 / 列得清的成员 / 行价 / 行内系数例外。
  // 首屏算好传下去,判定在客户端调纯层 `venueMarginSpec`(与接口同一份)。
  const marginFacts = await venueMarginFacts(tenantId, venues, tenant.config);
  const config = configWithoutCustody(tenant.config) as Record<string, unknown>;
  const vip = (config.vip as Record<string, unknown> | undefined) ?? {};

  // 一级类别表 —— 树的**父行名字与厅的先后顺序**都取自它(T07)。
  // 排序用类别自己的 `sortOrder`(与玩家端顶栏品类条同源),不是类别名的字典序:
  // 各排各的话,后台这张表的厅顺序会和玩家看到的对不上。
  // 只带有 key 的行:场馆行的 `categoryKey` 就是这个 key,没有 key 的类别配不出场馆行。
  const categories = maps.categories
    .filter((c): c is typeof c & { key: string } => !!c.key)
    .map((c) => ({ key: c.key, label: c.label, sortOrder: c.sortOrder }));

  return (
    <RebateRulesClient
      initialRebate={rebateBlockOf(config)}
      initialClaimMinCents={Number(vip.rebateClaimMinCents ?? 1000)}
      vipOn={vipEnabled(tenant)}
      levels={tiers}
      categories={categories}
      marginFacts={marginFacts}
      referralRates={referralRateConfig(tenant)}
      venues={venues.map((v) => ({
        key: v.key,
        name: v.name,
        categoryKey: v.categoryKey,
        // 组内的先后 —— 运营在场馆页排的那个序(`groupVenuesByCategory` 用它)。
        sortOrder: v.sortOrder,
        rule: v.rule,
        enabled: v.enabled,
        autoManaged: v.autoManaged,
      }))}
    />
  );
}
