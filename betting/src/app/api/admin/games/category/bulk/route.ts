import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { catalogMeta, listTenantGames, ensureTenantGames } from '@/lib/games';
import { dropOrphanSubCatMembers } from '@/lib/gameVendors';
import { realignVenuesAfterCategoryChange } from '@/lib/venues';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 把**勾选的一批游戏**指派到同一个分类(2026-08-28 用户拍板;2026-08-29 对租户侧开放)。
//
// 为什么必须有:平台目录 2366 款,归类原来只有逐行那个下拉。一家聚合商带来 2341 款,
// 把其中 399 款 Red Tiger 归到「老虎机」= 点 399 次 —— 那不是入口是惩罚
//(与租户侧批量上架同一条理由,见 `games/bulk/route.ts`)。
//
// ── 两侧同一条路由,但**写的不是同一张表**(2026-08-29 对租户侧开放)──────────
//   平台 → `GameCatalogCategory`(全平台默认,各租户没覆盖时都跟着它走)
//   租户 → `TenantGame.categoryId`(**本站覆盖**,只影响自己的玩家)
// 这与单款那条路(`[code]/category` PUT)的双角色模式**完全一致** —— 那边早就两侧都能用,
// 只有批量这条一直是平台专用,于是租户想把挑出来的十几款归到一个分类,只能一个个点下拉。
//
// 用一条路由而不是各写一条:**幂等口径、目录校验、失配二级清理、回执三个数**这四件事
// 两侧一模一样,各写一份必漂(而漂掉的形态是「平台的回执说得清、租户的说不清」)。
//
// 四条口径,改动时别抹掉:
// ① **只收显式的游戏码,不收筛选条件**。这一点与租户批量上架的 `filter` 作用域
//    **刻意相反**:那边作用于「命中全集」,而这里是运营一个个勾出来的 —— 收筛选条件会让
//    「我勾了 20 款」和「筛出来 399 款」两种理解并存,而两种都会出事故。
// ② **游戏码必须来自本侧看得见的目录**(平台=全目录含停用的,租户=`listTenantGames`,
//    各自与那一侧的列表 GET 同一个读侧)。各写一遍的形态是页面上能勾、提交时说未知游戏。
// ③ **分类的可用范围按侧隔离**:平台只能指向平台级分类(指到某个租户的私有分类 =
//    那个租户的分类被写成了全平台默认,别家租户会看到一个不属于自己的分类名);
//    租户可以指向平台分类或自己的私有分类,**别家租户的一律拒绝**。
// ④ **改一级要连带清掉跨父的自建二级**,且各清各侧的(见 `dropOrphanSubCatMembers`)。
// ⑤ **改一级还要把单游戏场馆行的一级对回去**(战役 T06,2026-09-09)。与单款那条路
//    (`[code]/category`)**必须同时接** —— 只接一条的形态是「单款改了会自愈、
//    批量改了不会」,而两处代码单看都对(纪律 ②⁷)。对齐逻辑只有一份
//    (`venues.realignGameVenueRows`),这里只是触发点;失败不让归类失败,但要进回执。

const schema = z.object({
  // 上限 2000:目录当前 2366 款,留一档余量即可。不设上限的话一个请求能重写整个目录,
  // 而这个动作**没有撤销** —— 原来的归属被覆盖后无处可查(审计只记数量,不记逐款原值)。
  gameCodes: z.array(z.string().min(1)).min(1).max(2000),
  categoryId: z.string().min(1),
});

export async function POST(req: Request) {
  try {
    // 权限按侧取:平台是 `tenants.manage`(它在动全平台默认),租户是 `games.manage`
    // (与单款那条路、与「游戏上架」页其余动作同一把钥匙)。
    const { operator, isPlatform } = await adminScope();
    if (!hasPermission(operator, isPlatform ? 'tenants.manage' : 'games.manage')) return jsonError('无权限', 403);
    const tenantId = isPlatform ? null : operator.tenantId!;
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { categoryId } = parsed.data;

    const category = await prisma.gameCategory.findUnique({ where: { id: categoryId } });
    if (!category) return jsonError('分类不存在', 404);
    if (isPlatform) {
      if (category.tenantId !== null) return jsonError('平台指派只能使用平台级分类', 400);
    } else if (category.tenantId !== null && category.tenantId !== tenantId) {
      // 他租户的分类:回 404 而不是 403 —— 不告诉调用方「这个 id 存在但不是你的」。
      return jsonError('分类不存在', 404);
    }

    // 去重后再比对目录:同一个码被勾两次不该让「命中数」虚高。
    const asked = [...new Set(parsed.data.gameCodes)];
    // 目录读侧**与那一侧的列表 GET 同一个**:
    //  · 平台必须带 includeHidden(2026-08-29 修)—— 游戏库列表带着它读(停用的游戏留在
    //    列表里、能被勾选),校验不带的话同一款游戏「看得见、勾得了、提交时说目录里没有」;
    //  · 租户走 listTenantGames —— 它本来就不含停用/退市的行,勾不到就不存在这个不一致。
    const known = new Set(
      (isPlatform ? await catalogMeta(undefined, { includeHidden: true }) : await listTenantGames(tenantId!))
        .map((g) => g.code),
    );
    const codes = asked.filter((c) => known.has(c));
    // 全都不认识时直接说清楚,而不是返回一个 changed=0 的「成功」——
    // 那会让运营以为已经改完了。
    if (codes.length === 0) return jsonError(isPlatform ? '这些游戏码都不在平台目录里' : '这些游戏码都不在你的游戏目录里', 404);

    // 幂等基线按侧取:平台比全平台默认那张表,租户比自己的覆盖列。
    // 租户侧 `listTenantGames` 内部已 ensureTenantGames,但这里显式再保一次 ——
    // 下面的 updateMany 依赖行存在,而「行不齐」的表现是静默少改几款。
    if (!isPlatform) await ensureTenantGames(tenantId!);
    const existingMap = isPlatform
      ? new Map((await prisma.gameCatalogCategory.findMany({
          where: { gameCode: { in: codes } }, select: { gameCode: true, categoryId: true },
        })).map((e) => [e.gameCode, e.categoryId]))
      : new Map((await prisma.tenantGame.findMany({
          where: { tenantId: tenantId!, gameCode: { in: codes } }, select: { gameCode: true, categoryId: true },
        })).map((e) => [e.gameCode, e.categoryId] as [string, string | null]));
    // 幂等:本来就在这个分类里的不写,并把数回显给运营 ——
    // 静默地把 399 都算成「已改」,运营就无从判断这次到底动了什么。
    // 「已经在这个分类里」= 值相等。租户侧 `null` 表示「跟随平台」,它与任何 categoryId
    // 都不相等 —— 所以跟随平台的行会被算成要改的,这是对的(指派后它变成显式覆盖)。
    const toUpdate = codes.filter((c) => existingMap.has(c) && existingMap.get(c) !== categoryId);
    const toCreate = codes.filter((c) => !existingMap.has(c));
    const alreadyInCategory = codes.length - toUpdate.length - toCreate.length;

    if (toUpdate.length > 0 || toCreate.length > 0) {
      if (isPlatform) {
        await prisma.$transaction([
          ...(toUpdate.length > 0 ? [prisma.gameCatalogCategory.updateMany({
            where: { gameCode: { in: toUpdate } }, data: { categoryId },
          })] : []),
          ...(toCreate.length > 0 ? [prisma.gameCatalogCategory.createMany({
            data: toCreate.map((gameCode) => ({ gameCode, categoryId })),
          })] : []),
        ]);
      } else {
        // 租户侧只有 update:行由 `ensureTenantGames` 保证存在(上面刚跑过),
        // 所以 toCreate 在这一侧恒为空 —— 但仍把它并进 where,免得将来
        // 行的来源变了这里静默漏掉一批。
        await prisma.tenantGame.updateMany({
          where: { tenantId: tenantId!, gameCode: { in: [...toUpdate, ...toCreate] } },
          data: { categoryId },
        });
      }
      // 目录缓存由 `catalogCache` 的结构性失效兜住(它监听 GameCatalogCategory 与
      // TenantGame 的**任何**写动作,含 updateMany / createMany)——
      // 这里不需要也不该再手动 bump。
    }

    // ⚠️ 改一级要连带清掉**跨父的**自建二级(2026-08-29 修,与单款那条路同一规则)。
    // 幂等分支之外做:本来就在这个分类里的那些也可能挂着别处的二级(先指派二级、
    // 后被人改一级,再点一次同分类 —— changed=0,但那条成员行仍然是错的)。
    // **各清各侧的**:租户改自己的一级分类,删不到平台那条成员行(那种跨侧失配由
    // `subCatOfGames` 的读侧过滤兜住)。
    const subCatCleared = await dropOrphanSubCatMembers(tenantId, new Map(codes.map((c) => [c, categoryId])));

    // ⚠️ **喂 `codes` 而不是 `toUpdate`**:幂等分支之外做,与上面清二级同一个理由 ——
    // 「本来就在这个分类里」的那些,场馆行仍可能停在更早的一级上(先改分类、
    // 后建行,或上一轮对齐失败)。只喂真改动的那批,那些行永远等不到人来对齐。
    // 平台侧那一改对**所有没自己覆盖的租户**生效,所以要跑全部租户(见函数注释)。
    const realign = await realignVenuesAfterCategoryChange(
      isPlatform ? { platform: true } : { tenantId: tenantId! }, codes,
    );

    await writeAudit({
      tenantId, actorLabel: operator.email,
      // action 与单款那条路对齐:平台是 assign(全平台默认),租户是 override(本站覆盖)。
      // 合成一个词的话,事后审计分不出「谁改了全平台默认」和「某个租户改了自己的」。
      action: isPlatform ? 'game.bulk-category_assign' : 'game.bulk-category_override',
      targetType: 'game',
      // 审计要能回答「那次批量到底动了多少、指到哪」:动了/勾了/不认识 三个数 + 分类
      targetId: `changed=${toUpdate.length + toCreate.length}/asked=${asked.length}/unknown=${asked.length - codes.length}`,
      metadata: {
        categoryId, categoryLabel: category.label, subCatCleared,
        venueRealigned: realign.realigned, venueRealignFailed: realign.failed,
      },
    });

    return jsonOk({
      asked: asked.length,
      matched: codes.length,
      changed: toUpdate.length + toCreate.length,
      alreadyInCategory,
      unknown: asked.length - codes.length,
      // 「顺手删了几条二级归属」必须单独回给运营 —— 静默删归属是最坏形态。
      subCatCleared,
      // 「顺手把几行场馆的一级对回去了」同理要说出来:那一步动的是**这些游戏按哪一行计价**。
      // 对不上的那几行**没让归类失败**(运营的正事是改分类),但失败数必须回出去 ——
      // 静默的话那几款会继续未归属:不返水、打码 0%、经验也不涨,全程零信号。
      venueRealigned: realign.realigned,
      venueRealignFailed: realign.failed,
    });
  } catch (e) {
    return handleError(e);
  }
}
