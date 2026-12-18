import { adminScope } from '@/lib/adminScope';
import { listAdminRounds } from '@/lib/adminRoundList';
import { parseRoundsQuery } from '@/lib/adminRoundSpec';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { jsonOk, handleError } from '@/lib/api';

/**
 * 游戏注单 = 自研 `GameRound` + 三方局(由 `ProviderTransaction` 折叠)。两源同一租户作用域。
 *
 * 读侧在 `@/lib/adminRoundList`(2026-08-27 搬出去,页面要服务端直出首屏)。
 * 参数解析在纯层 `adminRoundSpec.parseRoundsQuery` —— 认不出的值一律当"没筛",
 * 不是报错也不是筛空(静默筛空会让运营分不出"没有这种数据"和"参数坏了")。
 */
export async function GET(req: Request) {
  try {
    const { tenantFilter, operator } = await adminScope('rounds.view', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    const q = parseRoundsQuery((k) => sp.get(k));
    // 日期按**租户时区**换算(ADR-42)—— 按服务器时区解释会让边界那几局跑到隔壁那一天。
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    return jsonOk(await listAdminRounds({
      tenantFilter,
      category: q.category,
      vendorAxis: q.vendorAxis,
      game: q.game,
      user: q.user,
      roundId: q.roundId,
      status: q.status,
      from: q.from,
      to: q.to,
      page: sp.get('page'),
      pageSize: sp.get('pageSize'),
      tzOffsetMin: tenant ? tenantTzOffsetMin(tenant) : undefined,
    }));
  } catch (e) {
    return handleError(e);
  }
}
