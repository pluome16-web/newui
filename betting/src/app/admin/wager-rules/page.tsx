// 打码贡献(游戏管理 · 打码贡献)。PRD `2026-09-07-rebate-venue-split` §3.4 / D-8;战役 T09。
//
// 打码贡献此前和 VIP 经验比例挤在同一页上(那一页历经三次改名,前三个名字
// 「游戏打码返水规则」「打码与经验」「经验比例」都已退役,现名「生效值总览」),沿一条**五层运行时继承链**算出来
// (逐游戏 → 自建二级 → 厂商 → 分组 → 默认,留空往上找)。这一页把它换成一张显式的表:
// 行是**场馆**(T01 建的表,与返水费率同一组行),一款游戏恰好落一行。
//
// 权限 `games.manage`(PRD D-8)—— 与游戏目录的有效投注系数同一把钥匙:决定
// 「哪款游戏能推进奖金打码」的是管游戏、管风控的人,不是管站点设置的人。
// 保存走专用路由 `/api/admin/wager-rules`(D-20),不走 `settings.manage` 那条 PUT。
import { pageGuard } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { configWithoutCustody } from '@/lib/custody';
import { listVenues } from '@/lib/venues';
import { loadCategoryMaps } from '@/lib/gameCategories';
import { wagerBlockOf } from '@/lib/wagerVenueSpec';
import { WagerRulesClient } from './WagerRulesClient';

export default async function WagerRulesPage() {
  const op = await pageGuard('games.manage', { side: 'tenant' });
  const tenantId = op.tenantId!;

  // **首屏直出**(`test/adminFirstPaint.test.ts` ⑦ + 本单守卫另钉一条真事实):
  // 价目表在服务端就装配好,页面打开即是内容,不是「挂载后再拉一次」。
  // 排除名单的游戏下拉要遍历整份目录(2000+ 款),那一份仍在点开时才取 ——
  // 与场馆页、返水规则页同一取舍(表格先出来,慢的后到)。
  const [tenant, venues, maps] = await Promise.all([
    prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } }),
    listVenues(tenantId),
    loadCategoryMaps(tenantId),
  ]);
  const config = configWithoutCustody(tenant.config) as Record<string, unknown>;

  // 一级类别由**服务端传下去**(与场馆页同一份取法):树的组间顺序要用类别自己的
  // `sortOrder`(玩家端顶栏品类条同一个序),父行的名字要用类别的 `label` ——
  // 两样都不在客户端手抄。`byKey` 只收有稳定标识的一级,没标识的那些解析不出
  // `categoryKey`,场馆行本来就落不到它们下面(战役裁决 D-21)。
  const categories = [...maps.byKey.entries()]
    .map(([key, c]) => ({ key, label: c.label, sortOrder: c.sortOrder }))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key));

  return (
    <WagerRulesClient
      initialWager={wagerBlockOf(config)}
      categories={categories}
      // **整张表一行不落地传下去**:少一行的后果不是排得难看,是那一行的打码贡献
      // 从此没人配得到,而它仍按 100% 推进玩家的打码进度 —— 不报错、不缺数据。
      venues={venues.map((v) => ({
        key: v.key,
        name: v.name,
        categoryKey: v.categoryKey,
        sortOrder: v.sortOrder,
        rule: v.rule,
        enabled: v.enabled,
      }))}
    />
  );
}
