import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { jsonOk, handleError } from '@/lib/api';
import { writeRejectionAudit } from '@/lib/audit';
import { hasPermission } from '@/lib/adminSession';
import { pendingRoundsView, voidPendingRound, PendingVoidError } from '@/lib/pendingRounds';
import { DomainError } from '@/lib/domainError';
import { providerLabel } from '@/app/games/providers';

/**
 * 悬单报表 + 人工作废(PRD §3.4,T09)。**平台侧独占**。
 *
 * 两道闸,故意分开:
 * ① **看**得到 —— `reports.view` + `isPlatform`(与结算页主接口同一条:租户超管也有
 *    `reports.view`,但 `tenantId` 非 null,不许看跨租户的商务面);
 * ② **退**得了 —— 另一个键 `providers.void`。「能配接入」≠「能退钱」,
 *    所以 `providers.manage` 点不到这个动作,`reports.view` 也点不到。
 *
 * 供应商展示名在**这一层**贴:`src/lib` 不许引厂商展示名模块(与 `api/admin/services` 同做法)。
 */
export const dynamic = 'force-dynamic';

/**
 * 平台闸的拒绝。**必须是 `DomainError` 子类**(status 403)——
 * 裸 `Error` 会被 `handleError` 当成未预期异常 → **500 + 一句「服务器错误,请稍后重试」**,
 * 真原因被吞掉,而且把一批正常拒绝混进服务器错误率里,真故障被它们淹掉
 * (`.claude/rules/admin-design.md`「反馈」那条)。实机验收当场撞到:租户超管访问本接口
 * 拿到的是 500 而不是「仅平台可看」。
 */
class PlatformOnlyError extends DomainError {
  constructor(message: string) { super(message, 403); }
}

export async function GET() {
  try {
    const { operator, isPlatform } = await adminScope('reports.view');
    if (!isPlatform) throw new PlatformOnlyError('仅平台可查看三方悬单 —— 这是平台与游戏方之间的商务面');
    // 租户清单从会话推(平台 = 全部),不从请求里取 —— 隔离铁律。
    const tenantIds = (await prisma.tenant.findMany({ select: { id: true } })).map((t) => t.id);
    const view = await pendingRoundsView(tenantIds);
    return jsonOk({
      ...view,
      // 界面按它决定「作废」按钮出不出现。**接口这边照样再判一次**(见 POST)——
      // 只靠这个字段的话,前端禁用的按钮直接打接口就绕过去了。
      canVoid: hasPermission(operator, 'providers.void'),
      byProvider: view.byProvider.map((p) => ({ ...p, name: providerLabel(p.provider) })),
      rows: view.rows.map((r) => ({ ...r, providerName: providerLabel(r.provider) })),
      voidedThenTouched: view.voidedThenTouched.map((r) => ({ ...r, providerName: providerLabel(r.provider) })),
    });
  } catch (e) {
    return handleError(e);
  }
}

/** 人工作废一局悬单。动钱 —— 权限、原因、审计三样一个都不能少。 */
export async function POST(req: Request) {
  // ⚠️ `adminScope` 留在 try 里面(无权限时它是**抛出**的,搬到外面那一类会变成裸 500)。
  // 操作员与局号用外层变量接,给 catch 里的被拒留痕用 —— 没鉴权过就没有身份可记。
  let who: string | null = null;
  let target = '';
  try {
    const { operator, isPlatform } = await adminScope('providers.void');
    who = operator.email;
    if (!isPlatform) throw new PlatformOnlyError('仅平台可作废三方悬单 —— 这是平台↔游戏方的商务动作');

    const body = (await req.json()) as {
      provider?: string; tenantId?: string; userId?: string;
      gameCode?: string | null; roundRef?: string | null; txRef?: string; reason?: string;
    };
    target = String(body.txRef ?? '');
    // **原因必填在服务端判**(含纯空白)。前端那个禁用按钮直接打接口就绕过去了,
    // 而事后追责唯一能问的就是它(与「调整余额必须填原因」同一条内控)。
    const reason = String(body.reason ?? '').trim();
    if (!reason) {
      await writeRejectionAudit({
        tenantId: null, actorLabel: who, action: 'provider.pending.void',
        targetType: 'ProviderTransaction', targetId: target,
        reason: '作废原因必填',
      });
      throw new PendingVoidError('作废原因必填');
    }
    const provider = String(body.provider ?? '');
    const tenantId = String(body.tenantId ?? '');
    const userId = String(body.userId ?? '');
    const txRef = String(body.txRef ?? '');
    if (!provider || !tenantId || !userId || !txRef) throw new PendingVoidError('缺少定位这一局的参数');

    const r = await voidPendingRound({
      provider, tenantId, userId,
      gameCode: body.gameCode ?? null,
      roundRef: body.roundRef ?? null,
      txRef, reason,
      operatorLabel: operator.email,
    });

    // 审计:操作员 · 原因 · 局号 · 金额,四样都在(PRD §3.4)。**已搬进退款事务**
    // (T19,`src/lib/pendingRounds.ts#voidPendingRound`)—— 路由不再自己写:
    // 事务外那条在「退款已提交、审计没落下」的窗口里会丢,而那一笔退到玩家账上的钱没有痕迹。
    return jsonOk(r);
  } catch (e) {
    // 业务拒绝也留痕(已不是悬单 / 供应商已退役 / 缺参数);权限类由 adminScope 抛,不在这里记。
    if (e instanceof PendingVoidError) {
      await writeRejectionAudit({
        tenantId: null, actorLabel: who, action: 'provider.pending.void',
        targetType: 'ProviderTransaction', targetId: target,
        reason: e.message,
      });
    }
    return handleError(e);
  }
}
