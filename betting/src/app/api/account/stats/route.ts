import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { playerStats } from '@/lib/playerStats';
import type { StatsPeriod } from '@/lib/playerStatsPeriods';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 账户总览「我的数据」的只读接口。金额在这里转成展示字符串(BigInt 不进 JSON)。
const PERIODS = ['7d', '30d', 'all'] as const;

export async function GET(req: Request) {
  try {
    const user = await requireUser();
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);

    const raw = new URL(req.url).searchParams.get('period') ?? '7d';
    if (!(PERIODS as readonly string[]).includes(raw)) return jsonError('无效的时间段', 400);

    const s = await playerStats(tenant, user.id, raw as StatsPeriod);
    return jsonOk({
      period: s.period,
      granularity: s.granularity,
      fromKey: s.fromKey,
      toKey: s.toKey,
      bet: fromMinorUnits(s.betCents, ACCOUNT_CURRENCY),
      net: fromMinorUnits(s.netCents, ACCOUNT_CURRENCY),
      netPositive: s.netCents >= 0n,
      deposit: fromMinorUnits(s.depositCents, ACCOUNT_CURRENCY),
      series: s.series.map((point) => ({
        key: point.key,
        label: point.label,
        bet: fromMinorUnits(point.betCents, ACCOUNT_CURRENCY),
        net: fromMinorUnits(point.netCents, ACCOUNT_CURRENCY),
        netPositive: point.netCents >= 0n,
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}
