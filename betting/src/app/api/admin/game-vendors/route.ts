import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { catalogMeta, listTenantGames } from '@/lib/games';
import { loadVendorOverrides, loadTenantVendorImages, vendorTree } from '@/lib/gameVendors';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 二级分类(= 游戏厂商)的读写(2026-08-28 用户拍板)。
//
// GET  两侧都可读:平台按全目录聚、租户按自己的目录聚 —— **各自的数只对自己那一面负责**。
//      租户看到「电子 · Red Tiger 399」而平台看到同样的数,是因为租户目录就是全目录的投影;
//      租户下架之后这个数不会变(它是「有哪些厂商」不是「玩家看得到几款」)。
// PUT/DELETE **只有平台**:覆盖是平台级的,租户只看不改(用户 2026-08-28 拍板)。
//
// ⚠️ `hidden` 只管二级导航里出不出现 —— 不影响游戏可玩、不影响任何费率。
//    藏一家之后它的游戏仍在一级厅里、返水仍按原样算。文案里必须说出来。

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { operator, isPlatform } = await adminScope();
    const overrides = await loadVendorOverrides();
    const games = isPlatform
      ? await catalogMeta()
      : await listTenantGames(operator.tenantId!);
    const tree = vendorTree(games, overrides);
    // **首页厂商卡的图**(2026-09-20):只有租户自传这一档(PO 定平台后台不支持上传),租户侧 `overrides` 仍然是空的(见下)。
    const tenantImages = isPlatform ? {} : await loadTenantVendorImages(operator.tenantId!);
    return jsonOk({
      // 本租户自传的,**分类 id → 厂商码 → 图 id**(平台侧恒空)。前端据此判断「这一家在这个分类下传了自己的图 / 还在用内置封面」。
      tenantImages,
      tree: Object.fromEntries(tree),
      // 覆盖清单**含被隐藏的** —— 后台要看得到才能取消隐藏。树里那份已经把隐藏的滤掉了。
      overrides: isPlatform ? overrides : [],
      // 预登记但目录里还没有游戏的厂商:它们不属于任何一级分类(游戏还没来,
      // 不知道会落到哪个厅),所以单独一区回给后台,不塞进 tree。
      registered: isPlatform
        ? overrides.filter((o) => o.registered && !new Set(games.map((g) => g.provider)).has(o.vendorKey))
        : [],
    });
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({
  vendorKey: z.string().min(1).max(64),
  // 三项都可单独给;**给 null 表示清掉这一项、回落代码默认**(与租户分类覆盖同一形态)。
  label: z.string().trim().min(1).max(40).nullable().optional(),
  sortOrder: z.number().int().min(0).max(9999).nullable().optional(),
  hidden: z.boolean().optional(),
  /** 预登记:目录里还没有这家的游戏时先把名字/排序定下来(2026-08-28 用户拍板)。
   *  **只有它为 true 时才放行未知厂商码** —— 否则拼错一个码就会建出一行永不生效的覆盖。 */
  registered: z.boolean().optional(),
});

export async function PUT(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope('tenants.manage');
    if (!isPlatform) return jsonError('二级分类的显示设置由平台维护', 403);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { vendorKey, ...rest } = parsed.data;

    // 厂商码必须**真实存在于目录里**。不校验的话后台能给一个拼错的码建覆盖行,
    // 它永远不会生效,而页面上看起来配好了。
    // 目录里没有这个码时**只有显式预登记才放行**:不这么卡的话,拼错一个码
    // 就会建出一行永远不生效的覆盖,而页面上看起来配好了。
    const known = new Set((await catalogMeta()).map((g) => g.provider).filter(Boolean) as string[]);
    if (!known.has(vendorKey) && !rest.registered) return jsonError('目录里没有这个厂商;如果是新签还没同步,请勾「预登记」', 404);

    const row = await prisma.gameVendorOverride.upsert({
      where: { vendorKey },
      create: { vendorKey, ...rest },
      update: rest,
    });
    await writeAudit({
      tenantId: null, actorLabel: operator.email, action: 'game.vendor_override',
      targetType: 'vendor', targetId: vendorKey, metadata: rest,
    });
    return jsonOk({ vendorKey: row.vendorKey, label: row.label, sortOrder: row.sortOrder, hidden: row.hidden });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope('tenants.manage');
    if (!isPlatform) return jsonError('二级分类的显示设置由平台维护', 403);
    const vendorKey = new URL(req.url).searchParams.get('vendorKey') ?? '';
    if (!vendorKey) return jsonError('缺 vendorKey');
    await prisma.gameVendorOverride.deleteMany({ where: { vendorKey } });
    await writeAudit({
      tenantId: null, actorLabel: operator.email, action: 'game.vendor_override_clear',
      targetType: 'vendor', targetId: vendorKey,
    });
    return jsonOk({ vendorKey });
  } catch (e) {
    return handleError(e);
  }
}
