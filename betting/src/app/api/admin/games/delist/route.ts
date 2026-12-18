import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { catalogMeta } from '@/lib/games';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 人工确认 / 撤销「已退市」(2026-08-28,P3)。
//
// ── 为什么这一步必须有人按 ──────────────────────────────────────────────────
// 「维护中 → 疑似退市」全自动且完全可逆:只是把标签变橙,不动任何配置。
// 对方清单某次抽风少返回 500 款时,自动升级最多让运营看到一片橙色,睡一觉就回去了。
// 而「已退市」会把游戏从玩家端**整卡移除**,所以跨这条线要有人为它负责。
//
// ── 刻意不清租户的 `published` ──────────────────────────────────────────────
// 我原来的方案写的是「从各家上架清单摘掉」。实现时改了主意:清掉之后**撤销不回来**
// (没人记得当初哪些租户上架过它),而不清也已经达到同样的效果 —— 玩家端的目录
// 按 `delistedAt` 过滤,退市的游戏对玩家就是不存在。租户的配置留着、且可逆,
// 与「平台停用不碰 published」是同一条判据。

const schema = z.object({
  gameCodes: z.array(z.string().min(1)).min(1).max(2000),
  /** true = 确认退市;false = 撤销(认错了,或对方又把它放回清单了)。 */
  delisted: z.boolean(),
});

export async function POST(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope('tenants.manage');
    if (!isPlatform) return jsonError('退市确认由平台维护', 403);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { delisted } = parsed.data;

    const asked = [...new Set(parsed.data.gameCodes)];
    const known = new Map(
      (await catalogMeta(undefined, { includeHidden: true }))
        .filter((g) => g.kind === 'provider')
        .map((g) => [g.code, g]),
    );
    const codes = asked.filter((c) => known.has(c));
    if (codes.length === 0) return jsonError('这些游戏码都不在三方目录里', 404);

    // **只许对「已经不在对方清单里」的确认退市**。对方清单里还有的游戏被标退市,
    // 下一轮同步不会把它撤回来(同步只写 upstreamEnabled),于是它会永远消失 ——
    // 而运营会以为「我只是标了个记号」。
    const stillListed = delisted
      ? codes.filter((c) => known.get(c)!.upstreamEnabled !== false)
      : [];
    const targets = codes.filter((c) => !stillListed.includes(c))
      .filter((c) => !!known.get(c)!.delistedAt !== delisted);
    const already = codes.length - targets.length - stillListed.length;

    if (targets.length > 0) {
      await prisma.providerGame.updateMany({
        where: { code: { in: targets } },
        data: delisted
          ? { delistedAt: new Date(), delistedBy: operator.email }
          : { delistedAt: null, delistedBy: null },
      });
    }

    await writeAudit({
      tenantId: null, actorLabel: operator.email,
      action: delisted ? 'game.delist_confirm' : 'game.delist_revoke',
      targetType: 'game',
      targetId: `changed=${targets.length}/asked=${asked.length}`,
      metadata: { codes: targets.slice(0, 50), stillListed: stillListed.length },
    });

    return jsonOk({
      asked: asked.length, matched: codes.length, changed: targets.length, already,
      // 单独回给运营:这几款对方清单里还有,不该被标退市。
      stillListed: stillListed.length,
      unknown: asked.length - codes.length,
    });
  } catch (e) {
    return handleError(e);
  }
}
