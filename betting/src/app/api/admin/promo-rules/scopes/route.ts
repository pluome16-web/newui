import { adminScope } from '@/lib/adminScope';
import { listTenantGames } from '@/lib/games';
import { listVenues } from '@/lib/venues';
import { loadCategoryMaps } from '@/lib/gameCategories';
import { jsonOk, handleError } from '@/lib/api';

/**
 * 配活动时**圈游戏范围**用得到的三张清单(批 4a 起 · 批 3 扩成三张)。
 *
 * 三张放一条接口是因为它们回答的是同一个问题(「这条活动管哪些游戏」),
 * 而积木台打开时一次性要齐 —— 拆三条的形态是面板上三个下拉各自闪一下。
 *
 * ⚠️ 它原来叫 `/provider-games`,只返回三方游戏。批 3 加进分类与场馆之后那个名字
 * 就在说谎了,所以连路径一起改。**只有积木台一个调用方**(`test/aiPanel.test.ts`
 * 那张「积木台访问了哪几条接口」的清单钉着),不是对外资产。
 *
 * **为什么不复用 `/api/admin/games`**:那条要 `games.manage`,而配活动的运营拿的是
 * `marketing.manage` —— 复用会让营销运营在这一格里吃 403,而页面只会显示成「一个也搜不到」。
 */
export async function GET() {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const [games, venues, maps] = await Promise.all([
      listTenantGames(tenantId),
      listVenues(tenantId),
      loadCategoryMaps(tenantId),
    ]);

    // **只列该租户真正上架的**(`published`):没上架的游戏玩家玩不到,列出来就是
    // 「配得出来但永远不会触发」,与硬编码清单同一个毛病,只是换了个理由。
    const options = games
      .filter((g) => g.kind === 'provider' && g.published && g.allowed)
      .map((g) => ({ value: g.code, label: g.name }))
      .sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'));

    // 分类:**只列有稳定 key 的**。自建分类建时即生成 `t_<id>` 标识(2026-09-07 T02 起),
    // 所以这道过滤今天只挡「万一存量没回填上」的行 —— 没有 key 的分类归属解析返回 undefined,
    // 列出来就是「选得到、永远判不满足」,而那正是本仓库反复付过代价的那种假配置面。
    // 删分类时,引用它的活动会挡住删除(`categoryDeletePlanSpec.promoRuleRefusals`,2026-09-14)。
    const categories = maps.categories
      .filter((c): c is typeof c & { key: string } => !!c.key)
      .map((c) => ({ value: c.key, label: c.label }));

    // 场馆:**禁用的行不列**。归属判定把禁用行当未归属处理(它不再收新游戏),
    // 所以配上去同样是永远判不满足。
    const venueOptions = venues
      .filter((v) => v.enabled)
      .map((v) => ({ value: v.key, label: v.name }));

    return jsonOk({ options, categories, venues: venueOptions });
  } catch (e) {
    return handleError(e);
  }
}
