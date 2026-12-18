import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { rebateEnabledOf } from '@/lib/rebateVenueSpec';
import { rebateOverview, claimRebate, rebateYesterdayCents } from '@/lib/rebateClaim';
import { canClaimRebate } from '@/lib/rebateClaimSpec';
import { getUserLedgerHistory } from '@/lib/ledger';
import { ACCOUNT_CURRENCY } from '@/lib/money';
import { jsonOk, handleError } from '@/lib/api';

// 返水领取(领取制,PRD 2026-07-13)。GET = 三数字(累计/可领取/已领取)+ 门槛 + 领取记录;
// POST = 领取全部可领取(服务端复检门槛,advisory lock 防双领)。tenant+user 双作用域。
//
// ── VIP 开关的语义:只停新计提,不没收已挣到的(2026-09-04,审计 #4)───────────
// 改之前:VIP 一关,GET 直接 `{enabled:false}`、POST 直接 400 —— 玩家打码已经挣到、
// 还没领走的返水**当场既看不见也领不了**。而同一体系里的返佣开关是相反语义,
// `referralConfig.referralEnabled` 的注释写着「关掉只停新的计提,不动已经算出来的
// 待结算佣金 —— 那笔钱是推广人已经挣到的,开关是运营策略,不是没收工具」。
// 返水这一半没人写下来,于是写成了「关掉 = 没收」。现已对齐:
//   · GET  —— 照常返回真实三数字,另带 `accrualStopped` 告诉前端「不再计提了」;
//   · POST —— 不再拦,存量照领;
//   · 计提侧当时一个字不改 —— **2026-09-07(战役 T04)改了**:计提的闸从 VIP 总开关换成
//     返水自己的开关 `rebate.enabled`(PRD D-1「VIP 关掉不再连带停返水」),所以下面那个
//     `accrualStopped` 也跟着读同一个函数。两处各读各的,就是「页面说停了、钱照发」。

async function ctx() {
  const user = await requireUser();
  const tenant = await tenantById(user.tenantId);
  if (!tenant) throw new Error('租户不存在');
  return { user, tenant };
}

export async function GET() {
  try {
    const { user, tenant } = await ctx();
    const [ov, yesterday, records] = await Promise.all([
      rebateOverview(tenant, user.id),
      // 昨日返水(2026-09-11,口径 A:昨天打的流水产生的返水)。与累计 / 已领取放在同一个接口 ——
      // 顶部那一排数都在这里取,口径不分家。
      rebateYesterdayCents(tenant, user.id),
      getUserLedgerHistory(user.id, user.tenantId, ACCOUNT_CURRENCY, { reasons: ['rebate_claim'], limit: 100 }),
    ]);
    return jsonOk({
      enabled: true,
      // 「还在不在计提」跟着**返水自己的开关**走(PRD D-1,战役 T04),不再看 VIP 总开关 ——
      // 计提侧 2026-09-07 已改成 `rebateEnabledOf`,这里要是还读 `vipEnabled`,
      // 运营关掉 VIP 之后玩家页会显示「已停止计提」而返水照发,两处口径当场分家。
      accrualStopped: !rebateEnabledOf(tenant.config),
      totalCents: ov.totalCents,
      claimedCents: ov.claimedCents,
      yesterdayRebateCents: yesterday,
      claimableCents: ov.claimableCents,
      minClaimCents: ov.minClaimCents,
      // **门槛配成 0 时 `0 >= 0` 为真** —— 可领取为 0 的玩家会看到一个可点的按钮,
      // 点了报错(审计 #11)。判定走纯层 `canClaimRebate`(有行为单测),
      // 并且放在**服务端**:只在前端 `disabled` 上加条件等于没拦。
      canClaim: canClaimRebate(ov.claimableCents, ov.minClaimCents),
      claimRecords: records.items.map((it) => ({ at: it.createdAt, amountCents: it.amount })),
    });
  } catch (e) {
    return handleError(e);
  }
}

export async function POST() {
  try {
    const { user, tenant } = await ctx();
    // VIP 关闭时**不拦** —— 见文件头。门槛与「有没有可领取」由 claimRebate 在锁内复检。
    const { amountCents } = await claimRebate(tenant, user.id);
    return jsonOk({ amountCents });
  } catch (e) {
    return handleError(e);
  }
}
