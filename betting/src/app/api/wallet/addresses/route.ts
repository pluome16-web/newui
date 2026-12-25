import { z } from 'zod';
import { requireUserEvenIfSiteSuspended, verifyPassword, isLocked, recordPaymentFailure, clearPaymentFailures } from '@/lib/auth';
import { persistentRateLimit } from '@/lib/rateLimit';
import { listAddressBook, addAddress, removeAddress, AddressError } from '@/lib/withdrawalAddresses';
import { tenantById } from '@/lib/tenant';
import { withdrawalConfig } from '@/lib/withdrawals';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { lockedRetryMessage, LOCK_HEAD } from '@/lib/lockNotice';
import { prisma } from '@/lib/prisma';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { currentVisitId } from '@/lib/visit';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

// Player withdrawal address book. Tenant + user scoped.
//
// **增删两个动作走同一道支付密码闸**(2026-08-30 补齐删除那一半)。
// 加地址那道闸的理由写在下面(会话被盗者绑自己的地址);删除原来什么都不要,
// 而两个动作在同一张表上、待遇不该不同 —— 而且开了白名单 + 冷静期的租户里,
// 「删掉一个已过冷静期的地址」本身就是在动玩家的提现能力。
// 白名单的执行在提现路由(assertWithdrawableTo)。

const addSchema = z.object({
  family: z.enum(['EVM', 'TRON']),
  address: z.string().min(1).max(80),
  label: z.string().max(40).optional(),
  paymentPassword: z.string().optional(),
});
const delSchema = z.object({ id: z.string().min(1), paymentPassword: z.string().optional() });

export async function GET() {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);
    // **每行带冷静期状态**(2026-09-20 T53):玩家端不自己算 —— 开放时刻由服务端按
    // 租户时区格式化,与提现被拒时那句话走同一个函数。客户端各算一遍的形态是
    // 「地址簿说已可用、提现却被拒」,而两处代码单看都对。
    return jsonOk({ addresses: await listAddressBook(tenant, user.id) });
  } catch (e) {
    return handleError(e);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    const parsed = addSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);

    // Payment password gate (same as withdraw): if the user set one, adding a payout
    // destination must be authorized — a session hijacker otherwise just binds their
    // own address. PIN lockout + throttle guard the brute-force surface.
    if (user.paymentPasswordHash) {
      if (isLocked(user.paymentLockedUntil)) return jsonError(lockedRetryMessage(LOCK_HEAD.payment, user.paymentLockedUntil, new Date()), 429);
      const wr = await persistentRateLimit(`addr-add:${user.id}`, 20, 5 * 60 * 1000);
      if (!wr.ok) return jsonError('操作过于频繁,请稍后再试', 429);
      if (!parsed.data.paymentPassword) return jsonError('请输入支付密码', 428);
      if (!(await verifyPassword(parsed.data.paymentPassword, user.paymentPasswordHash))) {
        await recordPaymentFailure(user);
        return jsonError('支付密码错误', 401);
      }
      await clearPaymentFailures(user);
    } else if (withdrawalConfig(tenant).requirePaymentPassword) {
      return jsonError('请先在账户安全设置里设置支付密码', 428);
    }

    const created = await addAddress({ tenantId: user.tenantId, userId: user.id, family: parsed.data.family, address: parsed.data.address, label: parsed.data.label });
    // 绑定埋点(2026-09-19,积木台批 4)。**post-commit + `.catch` 吞,和注册/登录同一条**:
    // 绑定地址是资金动作,埋点写失败不能把它带崩。丢了的那条由 anti-join 补漏接住
    // (源表 `WithdrawalAddress`,关联键就是下面这个 `created.id`)。
    // 放在路由而不是 `addAddress` 里:`currentVisitId()` 读的是请求上下文,而那是一个 lib。
    AnalyticsEvents.walletBound(prisma, {
      tenantId: user.tenantId, userId: user.id,
      addressId: created.id, family: parsed.data.family, visitId: currentVisitId(),
    }).catch(() => {});
    return jsonOk({ address: created });
  } catch (e) {
    if (e instanceof AddressError) return jsonError(e.message);
    return handleError(e);
  }
}

export async function DELETE(req: Request) {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    const parsed = delSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    // 与添加同一道闸:设过支付密码的人必须验,没设的不拦(那是 requirePaymentPassword 管的事)。
    if (user.paymentPasswordHash) {
      if (isLocked(user.paymentLockedUntil)) return jsonError(lockedRetryMessage(LOCK_HEAD.payment, user.paymentLockedUntil, new Date()), 429);
      const rl = await persistentRateLimit(`addr-del:${user.id}`, 20, 5 * 60 * 1000);
      if (!rl.ok) return jsonError('操作过于频繁,请稍后再试', 429);
      if (!parsed.data.paymentPassword) return jsonError('请输入支付密码', 428);
      if (!(await verifyPassword(parsed.data.paymentPassword, user.paymentPasswordHash))) {
        await recordPaymentFailure(user);
        return jsonError('支付密码错误', 401);
      }
      await clearPaymentFailures(user);
    }

    const ok = await removeAddress(user.tenantId, user.id, parsed.data.id);
    if (!ok) return jsonError('地址不存在', 404);
    return jsonOk({ removed: true });
  } catch (e) {
    return handleError(e);
  }
}
