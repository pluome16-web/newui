import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { catalogMeta } from '@/lib/games';
import { DISABLE_REASONS } from '@/lib/gameStateSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 平台停用 / 启用游戏(2026-08-28,P2)。
//
// ── 这是「我方的决定」那条轴,与「对方的现实」永不合并 ────────────────────────
// 写的是 `ProviderGame.enabled`。目录同步任务只写 `upstreamEnabled`,永不碰这里 ——
// 合并的话对方下架再上架会把运营自己关掉的开关覆盖成开,而没有任何地方会报错。
//
// ── 三条口径 ────────────────────────────────────────────────────────────────
// ① **停用必填原因**(四档,2026-08-28 用户拍板)。三个月后没人记得为什么停的,
//    而「对方恢复了要不要跟着恢复」完全取决于当初为什么停。
// ② **绝不碰 `published`**(租户的决定)。停用只是把闸关上,重新启用后各租户的
//    上架状态原样回到玩家面前 —— 与「取消授权不清上架」是同一条判据。
// ③ **只收显式游戏码,不收筛选条件**。单款 = 长度 1 的数组,一个口径两用;
//    收筛选条件会让「我勾了 20 款」和「筛出 399 款」两种理解并存,而两种都会出事故。
//
// 自研游戏没有这条轴(它们不在 ProviderGame 里),按未知游戏拒绝。

const REASONS = DISABLE_REASONS.map((r) => r.key) as [string, ...string[]];

const schema = z.object({
  gameCodes: z.array(z.string().min(1)).min(1).max(2000),
  enabled: z.boolean(),
  reason: z.enum(REASONS).optional(),
}).refine((v) => v.enabled || !!v.reason, { message: '停用必须选原因' });

export async function POST(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope('tenants.manage');
    if (!isPlatform) return jsonError('游戏的启用/停用由平台维护', 403);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.errors[0]?.message ?? '参数错误');
    const { enabled, reason } = parsed.data;

    const asked = [...new Set(parsed.data.gameCodes)];
    // 目录里必须有(含已停用的 —— 否则停用过的游戏永远启用不回来)。
    const known = new Map(
      (await catalogMeta(undefined, { includeHidden: true }))
        .filter((g) => g.kind === 'provider')
        .map((g) => [g.code, g]),
    );
    const codes = asked.filter((c) => known.has(c));
    if (codes.length === 0) return jsonError('这些游戏码都不在三方目录里(自研游戏没有平台停用这一档)', 404);

    // 幂等:本来就是这个状态的不写,并把数回显给运营 —— 静默地把 399 都算成「已改」,
    // 运营就无从判断这次到底动了什么。
    const already = codes.filter((c) => known.get(c)!.enabled === enabled).length;
    const targets = codes.filter((c) => known.get(c)!.enabled !== enabled);

    if (targets.length > 0) {
      await prisma.providerGame.updateMany({
        where: { code: { in: targets } },
        data: enabled
          // 启用时把停用留痕**清干净**:留着的话下次看到 disabledReason 会以为它还停着。
          ? { enabled: true, disabledReason: null, disabledAt: null, disabledBy: null }
          : { enabled: false, disabledReason: reason, disabledAt: new Date(), disabledBy: operator.email },
      });
    }

    await writeAudit({
      tenantId: null, actorLabel: operator.email,
      action: enabled ? 'game.platform_enable' : 'game.platform_disable',
      targetType: 'game',
      targetId: `changed=${targets.length}/asked=${asked.length}/unknown=${asked.length - codes.length}`,
      metadata: { reason: enabled ? null : reason, codes: targets.slice(0, 50) },
    });

    return jsonOk({
      asked: asked.length, matched: codes.length, changed: targets.length,
      already, unknown: asked.length - codes.length,
    });
  } catch (e) {
    return handleError(e);
  }
}
