import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { listBoostsForUser, revokeBoost, PromoBoostError } from '@/lib/promoBoost';
import { boostOperatorLine, remainingCents } from '@/lib/promoBoostSpec';

// 单个玩家身上的**费率加成额度**(360 抽屉那一块,2026-09-12 积木台批 4b)。
//
// ── 两把钥匙,刻意分开(与出款条件那条同一条判据)──────────────────────────
//   · GET  `users.view`   —— 抽屉打得开就看得到
//   · POST `users.manage` —— **撤销是影响发钱的动作**,与「能封号 ≠ 能发钱」同一条
//
// ⚠️ **不复用 `/withdrawal-holds` 那条路由**:它的名字说的是「出款条件」,
// 把加成塞进去之后那个名字就在说谎,而下一个人会照名字找。

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    const rows = await listBoostsForUser(operator.tenantId!, params.id);
    return jsonOk({
      boosts: rows.map((r) => ({
        id: r.id, kind: r.kind, status: r.status, ruleId: r.ruleId, ruleName: r.ruleName,
        boostBps: r.boostBps,
        quotaCents: r.quotaCents.toString(),
        usedCents: r.usedCents.toString(),
        // **剩余由服务端算**:前端减一次的形态是两处口径不同(而 `remainingCents`
        // 还负责「永不为负」,少了它界面上会出现「还剩 $-3」)。
        remainingCents: remainingCents(r).toString(),
        expiresAt: r.expiresAt, closedAt: r.closedAt, createdAt: r.createdAt,
        revokedBy: r.revokedBy, revokeReason: r.revokeReason,
        // 给运营的那句话:比例 / 额度 / 已用 / 剩余四个数一次说清。
        // **措辞单源纯层**,前端不自己拼 —— 各拼一份的形态是同一笔加成在两处显示两套数。
        line: boostOperatorLine(r as Parameters<typeof boostOperatorLine>[0]),
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}

const Body = z.object({
  boostId: z.string().min(1),
  // 原因必填,且服务端校验非空(含纯空白)。只在前端拦等于没拦。
  reason: z.string().refine((v) => v.trim().length > 0, '撤销原因必须填写'),
}).strict();

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.manage', { tenantOnly: true });
    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误', 400);

    const row = await revokeBoost({
      tenantId: operator.tenantId!, boostId: parsed.data.boostId,
      operatorLabel: operator.email, reason: parsed.data.reason.trim(),
    });
    await writeAudit({
      tenantId: operator.tenantId!, actorLabel: operator.email, action: 'promo_boost.revoke',
      targetType: 'User', targetId: params.id,
      metadata: {
        boostId: row.id, kind: row.kind, ruleId: row.ruleId, ruleName: row.ruleName,
        boostBps: row.boostBps, quotaCents: row.quotaCents.toString(), usedCents: row.usedCents.toString(),
        reason: parsed.data.reason.trim(),
      },
    });
    return jsonOk({ boost: { id: row.id, status: row.status } });
  } catch (e) {
    if (e instanceof PromoBoostError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
