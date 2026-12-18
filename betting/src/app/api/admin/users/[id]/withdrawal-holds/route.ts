import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { listHoldsForUser, releaseHold, PromoHoldError } from '@/lib/promoWithdrawalHolds';

// 单个玩家身上的**出款条件义务**(360 抽屉那一块,2026-09-11 积木台批 2)。
//
// ── 两把钥匙,刻意分开 ──────────────────────────────────────────────────────
//   · GET  `users.view`   —— 与 360 画像同一把:抽屉打得开就看得到
//   · POST `users.manage` —— **解除是把钱放出去的动作**,与「能封号 ≠ 能发钱」同一条判据
// 合成一把的话,每个能看玩家资料的人都能解除玩家身上的出款条件。

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    const rows = await listHoldsForUser(operator.tenantId!, params.id);
    return jsonOk({
      holds: rows.map((r) => ({
        id: r.id, kind: r.kind, status: r.status, ruleId: r.ruleId, ruleName: r.ruleName,
        requiredCents: r.requiredCents?.toString() ?? null,
        countFrom: r.countFrom, opensAt: r.opensAt, expiresAt: r.expiresAt, createdAt: r.createdAt,
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}

const Body = z.object({
  holdId: z.string().min(1),
  // **原因必填,且服务端校验非空(含纯空白)**。只在前端拦等于没拦 ——
  // 而事后追责唯一能问的就是它(与驳回提现原因、调整余额原因同一条判据)。
  reason: z.string().refine((v) => v.trim().length > 0, '解除原因必须填写'),
}).strict();

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.manage', { tenantOnly: true });
    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误', 400);

    const row = await releaseHold({
      tenantId: operator.tenantId!, holdId: parsed.data.holdId,
      operatorLabel: operator.email, reason: parsed.data.reason.trim(),
    });
    await writeAudit({
      tenantId: operator.tenantId!, actorLabel: operator.email, action: 'promo_hold.release',
      targetType: 'User', targetId: params.id,
      metadata: {
        holdId: row.id, kind: row.kind, ruleId: row.ruleId, ruleName: row.ruleName,
        reason: parsed.data.reason.trim(),
      },
    });
    return jsonOk({ hold: { id: row.id, status: row.status } });
  } catch (e) {
    if (e instanceof PromoHoldError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
