import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { listTenantGames, ensureTenantGames, isKnownGameCode, publishedGameMeta } from '@/lib/games';
import { subCatOfGames } from '@/lib/gameVendors';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { providerStatesMap, providerOfGameCode } from '@/lib/providerConsole';
import { publishGate, publishBlockedMessage } from '@/lib/providerConsoleSpec';
import { gameCurrencyState } from '@/lib/providerVendors';
import { blocksPublish, vendorCurrencyBlockedMessage } from '@/lib/providerVendorSpec';
import { providerLabel } from '@/app/games/providers';
import {
  adminGamePage, categoryCounts, providerCounts, sourceCounts, gameStateCounts, subCounts,
  type AdminGameStatus,
} from '@/lib/adminGameListSpec';
import type { GameStateFilter } from '@/lib/gameStateSpec';

// Tenant: list games (with platform-allowed + own published flags).
//
// ── 2026-08-14:默认分页,取整份目录要显式说 ────────────────────────────────
// 千款游戏时这一页原来把 1025 行一次全渲染(布局 186ms)。改成服务端分页 + 服务端搜索。
//
// **默认是分页,`?all=1` 才给整份目录**,而不是反过来:
// 反过来的话,将来新加一个调用方忘了传分页参数,就会静默把一千多行拉走 —— 没人会发现。
// 现在唯一的整份目录消费方是逐游戏配置面的「添加游戏覆盖」下拉(它确实需要全部选项),
// 它显式传 `all=1`,`test/adminGameList.test.ts` 钉住这条契约。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('games.manage', { tenantOnly: true });
    const games = await listTenantGames(operator.tenantId!);

    const sp = new URL(req.url).searchParams;
    if (sp.get('all') === '1') return jsonOk({ games, total: games.length });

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
      // 一级(来源)/ 二级(厂商),与平台游戏库同一套口径(2026-08-28)——
      // 租户这一页同样是 2366 行,只有搜索+分类+状态时找一家厂商的游戏只能靠翻。
      source: sp.get('source') ?? undefined,
      provider: sp.get('provider') ?? undefined,
      status: (sp.get('status') as AdminGameStatus | null) ?? undefined,
      // 游戏自身状态(维护中/疑似退市…)。租户列表里没有「平台停用/已退市」的行
      // (目录读侧按玩家口径滤掉了),那两档的计数恒 0 —— 这是事实,不是缺陷。
      state: (sp.get('state') as GameStateFilter | null) ?? undefined,
      sub: sp.get('sub') ?? undefined,
      page: num('page'),
      pageSize: num('pageSize'),
    };
    // 二级归属按**租户视角**(平台指派打底、本租户覆盖赢),与列表其余列同口径。
    const subOf = await subCatOfGames(operator.tenantId!, games);
    const page = adminGamePage(games, filter, subOf);

    // ── 「玩家真能看到几款」(2026-08-16)──────────────────────────────────
    // 上面那份 `categoryCounts` 数的是**目录里指到这个分类的游戏**,与玩家看不看得到
    // 是两回事:没上架、平台没授权、彩种被关、分类被本站隐藏,任一命中玩家就看不到。
    // 分类管理卡要回答的恰恰是「为什么我新建的分类没出现在顶栏」,所以必须数后者。
    //
    // **口径直接喂顶栏用的那个函数**,不在这里照着谓词再写一遍 ——
    // 各写一份的形态是后台写着「上架 3 款」而顶栏空着,两边代码单看都对(纪律 ②ˣ)。
    // 代价是这一页每次翻页多一次取数;后台页可接受,换来的是这个数不会骗人。
    const visible = await publishedGameMeta(operator.tenantId!);
    const visibleCategoryCounts: Record<string, number> = {};
    for (const g of visible) {
      visibleCategoryCounts[g.categoryId ?? ''] = (visibleCategoryCounts[g.categoryId ?? ''] ?? 0) + 1;
    }

    return jsonOk({
      games: page.items, total: page.total, page: page.page, pageSize: page.pageSize,
      // 分类下拉的计数**按全集算**,不是本页 —— 按本页算会写成「老虎机(20)」而实际 257 款。
      categoryCounts: categoryCounts(games, filter, subOf),
      // 两轴聚合:各自不含自己那一维(口径在 adminGameListSpec)。
      sourceCounts: sourceCounts(games, filter, subOf),
      providerCounts: providerCounts(games, filter, subOf),
      subCounts: subCounts(games, filter, subOf),
      visibleCategoryCounts,
      // 租户视角的自建二级归属:平台指派打底、本租户的覆盖赢(subCatOfGames 内已实现)。
      subCatByGame: subOf,
      // 状态各档计数:租户侧的状态筛选与「游戏状态」列同源(2026-08-29 修)。
      stateCounts: gameStateCounts(games, filter, subOf),
      catalogTotal: games.length,
    });
  } catch (e) {
    return handleError(e);
  }
}

// `published` 与首页主推两组字段**可以只给其中一组**:上架 / 下架走原来那条闸,主推只动展示位置,不碰上架状态。
const schema = z.object({
  gameCode: z.string(),
  published: z.boolean().optional(),
  /** 首页主推(2026-09-20):排在该厅首页楼层的厂商卡之前。只对**已上架**的游戏可设。 */
  homeFeatured: z.boolean().optional(),
  /** 主推之间的顺序,小的在前;给 null = 清掉序号(排在有序号的后面)。 */
  homeFeaturedSort: z.number().int().min(0).max(9999).nullable().optional(),
}).refine((v) => v.published !== undefined || v.homeFeatured !== undefined || v.homeFeaturedSort !== undefined, {
  message: '没有要修改的项',
});

// Tenant: publish / unpublish a game (only within the platform-allowed range),
// and set / clear it as a home-page featured game.
export async function PUT(req: Request) {
  try {
    const { operator } = await adminScope('games.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { gameCode, published, homeFeatured, homeFeaturedSort } = parsed.data;
    if (!(await isKnownGameCode(gameCode))) return jsonError('未知游戏', 404);

    const tenantId = operator.tenantId!;
    await ensureTenantGames(tenantId);
    const row = await prisma.tenantGame.findUnique({ where: { tenantId_gameCode: { tenantId, gameCode } } });
    if (!row) return jsonError('游戏不存在', 404);
    if (published && !row.allowed) return jsonError('该游戏未被平台授权,无法上架', 403);
    // 供应商连接未启用:**只挡新上架,不挡下架**(task-06,PRD §3.5)。页面上的开关同样只锁上架方向。
    if (published) {
      const source = providerOfGameCode(gameCode);
      const gate = publishGate(source, await providerStatesMap());
      if (gate.blocked && source) return jsonError(publishBlockedMessage(providerLabel(source)), 403);

      // 厂牌币种闸(2026-09-05,T15,PRD §3.8 C1)。同样**只挡新上架** ——
      // 已上架的存量必须能撤下来,而「存量不支持的标黄不动」正需要运营手动下架这条路通着。
      const cur = await gameCurrencyState(gameCode);
      if (blocksPublish(cur.state)) {
        return jsonError(vendorCurrencyBlockedMessage(cur.vendorLabel, cur.currency), 403);
      }
    }

    // 主推只对**上架后**的游戏有意义:首页读的是玩家可见目录,没上架的游戏设了也永远不出现。
    // 拒绝而不是静默存下 —— 静默存下的话运营勾了「主推」、首页却没有,而后台显示已设(假配置面)。
    // 「这次请求同时把它上架」也算上架后。
    if (homeFeatured === true && !(published ?? row.published)) {
      return jsonError('先把这款游戏上架,再设为首页主推(没上架的游戏首页不会展示)', 409);
    }

    await prisma.tenantGame.update({
      where: { tenantId_gameCode: { tenantId, gameCode } },
      data: {
        ...(published !== undefined ? { published } : {}),
        ...(homeFeatured !== undefined ? { homeFeatured } : {}),
        // 取消主推时序号一起清掉,免得下次再勾时带着一个早就忘了的旧序号
        ...(homeFeatured === false ? { homeFeaturedSort: null }
          : homeFeaturedSort !== undefined ? { homeFeaturedSort } : {}),
      },
    });
    if (published !== undefined) {
      await writeAudit({
        tenantId, actorLabel: operator.email,
        action: published ? 'game.publish' : 'game.unpublish', targetType: 'game', targetId: gameCode,
      });
    }
    if (homeFeatured !== undefined || homeFeaturedSort !== undefined) {
      await writeAudit({
        tenantId, actorLabel: operator.email,
        action: homeFeatured === false ? 'game.home_unfeature' : 'game.home_feature',
        targetType: 'game', targetId: gameCode,
        metadata: { homeFeatured, homeFeaturedSort },
      });
    }
    return jsonOk({ gameCode, published: published ?? row.published, homeFeatured: homeFeatured ?? row.homeFeatured });
  } catch (e) {
    return handleError(e);
  }
}
