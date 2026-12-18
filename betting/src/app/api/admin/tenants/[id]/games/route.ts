import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requirePermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { listTenantGames, ensureTenantGames, isKnownGameCode } from '@/lib/games';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { adminGamePage, sourceCounts, providerCounts, categoryGrantCounts, subCounts, type AdminGrantStatus } from '@/lib/adminGameListSpec';
import { subCatOfGames, loadSubCategories } from '@/lib/gameVendors';

// Platform: view a tenant's game allow-list + published state.
// 平台侧「游戏授权」列表(2026-08-27 重做)。
//
// ── 为什么要分页和筛选 ────────────────────────────────────────────────────
// 改之前这里把**整份目录一次返回**,面板 `pagination={false}` 全铺 —— 实测单这一块
// 就是 115,158px(128 屏)、2366 个开关。目录里 2361 款三方游戏来自聚合商 EliteHubz,
// 按**子厂牌**看是 15 家(PRGM 759 · REDT 399 · JILI 258 …)—— 那才是授权时谈的粒度。
//
// 更要命的是**决策粒度对不上**:平台做授权决定时想的是「这个厂商的整个库给不给」
// 「这个租户不做真人厅」,而界面只给了单款开关 —— 于是那个决定表达不出来,
// 全平台 9464 条授权全是「允许」,零例外。
//
// 这套做法**不是新发明**:租户侧的「游戏上架」页 2026-08-17 已经为同一份目录治过一次
// (`api/admin/games` + `api/admin/games/bulk`),那边的注释原话是
// 「聚合商一次带来 2342 款游戏,逐款点开关不是入口是惩罚」。这里照搬,并共用同一份
// 筛选判定(`matchesAdminQuery`)—— 各写一遍的形态是按钮说 121 款、实际动了 119。
export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    await requirePermission('tenants.manage');
    const tenant = await prisma.tenant.findUnique({ where: { id: params.id } });
    if (!tenant) return jsonError('租户不存在', 404);
    const games = await listTenantGames(params.id);

    const sp = new URL(req.url).searchParams;
    // ⚠️ **参数缺席必须回 undefined,不能回 0**:`Number(null)` 是 0 且 `isFinite(0)` 为真,
    // 于是「没传 pageSize」被当成「pageSize=0」,而 `adminGamePage` 的 `Math.max(1, 0)`
    // 把每页压成 **1 条** —— 表现是列表只显示一行、页码写着 1/1,而筛选与总数都是对的。
    // 2026-08-27 在平台侧新写这条路由时实机撞到;租户侧那条是同一个写法,只是它的客户端
    // 总是显式传参,把这个坑一直掩着(数同类:两处一起修)。
    const num = (k: string) => {
      const raw = sp.get(k);
      if (raw === null || raw.trim() === '') return undefined;
      const v = Number(raw);
      return Number.isFinite(v) ? v : undefined;
    };
    const filter = {
      q: sp.get('q') ?? undefined,
      category: sp.get('category') ?? undefined,
      // 两级:一级 source(聚合商/直连/自研)→ 二级 provider(真实厂商)。
      source: sp.get('source') ?? undefined,
      provider: sp.get('provider') ?? undefined,
      // 默认 `denied`(只看未授权)—— 有信息量的是**例外**。全部授权时列表是空的,
      // 而那正是要告诉运营的事实(前端渲染成一句话,不是一张空表)。
      grant: (sp.get('grant') as AdminGrantStatus | null) ?? 'denied',
      sub: sp.get('sub') ?? undefined,
      page: num('page'),
      pageSize: num('pageSize'),
    };
    // 二级归属按**该租户的视角**,与同一行的「品类」「已上架」同口径。
    const subOf = await subCatOfGames(params.id, games);
    const page = adminGamePage(games, filter, subOf);

    return jsonOk({
      games: page.items, total: page.total, page: page.page, pageSize: page.pageSize,
      catalogTotal: games.length,
      // 两个聚合**按筛完之后的全集算,且各自不含自己那一维**(口径见 adminGameListSpec)。
      // 按本页算的话会写出「EliteHubz 20 款」而实际 2341 —— 与分类计数同一个坑。
      sourceCounts: sourceCounts(games, filter, subOf),
      providerCounts: providerCounts(games, filter, subOf),
      categoryCounts: categoryGrantCounts(games, filter, subOf),
      subCounts: subCounts(games, filter, subOf),
      // ── 二级分类(2026-08-29 用户要求这一页也展示)────────────────────────
      // **按这个租户的视角算**,不是平台侧的 —— 与同一行的「品类」「已上架」同口径
      //(那两列走的都是 `listTenantGames` 的租户生效值)。平台在这一页判断的是
      // 「给不给**这个租户**用」,看到的就该是这个租户实际的归档状态。
      // 混用两侧口径的形态是:同一行「品类=真人」而二级显示一个挂在电子下面的名字。
      //
      // 整张 map 一起回(成员总量很小),不按页切 —— 按页切的话跨页勾选的回显会缺一半。
      subCatByGame: subOf,
      // 二级清单也一起回:平台操作员调 `/api/admin/game-subcategories` 只拿得到
      // **平台建的**那些,拿它去查租户自建二级的 id 会全部落空,列里显示「已删除的二级」。
      subCats: (await loadSubCategories(params.id)).map((x) => ({ id: x.id, label: x.label, tenantId: x.tenantId })),
    });
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({ gameCode: z.string(), allowed: z.boolean() });

// Platform: set whether a game is allowed (available) for a tenant. Disallowing
// also forces it off the player site (visibility = allowed && published).
export async function PUT(req: Request, { params }: { params: { id: string } }) {
  try {
    const operator = await requirePermission('tenants.manage');
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { gameCode, allowed } = parsed.data;
    if (!(await isKnownGameCode(gameCode))) return jsonError('未知游戏', 404);

    const tenant = await prisma.tenant.findUnique({ where: { id: params.id } });
    if (!tenant) return jsonError('租户不存在', 404);

    await ensureTenantGames(params.id);
    await prisma.tenantGame.update({
      where: { tenantId_gameCode: { tenantId: params.id, gameCode } },
      data: { allowed },
    });
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'tenant.game_allow', targetType: 'tenant', targetId: params.id,
      metadata: { gameCode, allowed },
    });
    return jsonOk({ gameCode, allowed });
  } catch (e) {
    return handleError(e);
  }
}
