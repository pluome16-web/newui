import 'server-only';
import { prisma } from './prisma';
import { recordOperatorFailure } from './auth';
import { writeAudit } from './audit';
import { maskIp } from './loginDeviceSpec';
import { tenantTzOffsetMin } from './tenant';
import { formatTenantMoment } from './tenantTime';
import { operatorAlertRecipients, sendOperatorNotice } from './operatorAlertRecipients';
import { lockNotice, type LockVia } from './operatorSecuritySpec';

// 操作员被锁之后的**后果**(审计 + 通知)。PRD `2026-09-20-operator-account-security` §3.1。
//
// ── 为什么有这个文件 ────────────────────────────────────────────────────────
// `auth.recordOperatorFailure` 早就返回「这一次是不是刚跨过阈值」(`lock`),而**三个调用点
// 全把它丢了**:连错锁 15 分钟,锁了没人知道 —— 审计没有、通知没有,状态只在 `Operator` 行上、
// 15 分钟后自愈,谁被攻击了无从查起。
//
// ── 三个调用点只调 `failOperatorAttempt` ────────────────────────────────────
// 登录密码错 · 登录动态码错 · 改密码时旧密码错。**任何一处直接调 `recordOperatorFailure`
// 都会静默丢掉后果**(`test/operatorSecurityWiring.test.ts` 每一处各钉一条;合成「至少有一处」
// 的话,删掉其中一个调用点照样绿,而那一条路径上被撞库的账号从此没有任何痕迹)。
//
// ── 「一次锁定只通知一次」靠什么 ────────────────────────────────────────────
// 靠 `lock` **只在跨过阈值的那一次为真**(此后 `failedLoginCount` 归零、`lockedUntil` 落在未来,
// 锁定期内的登录在路由最前面就被 `isLocked` 拦下,根本走不到这里)。不另设去重键。

/** 审计动作名。先用英文键(T31 统一登记中文名,不阻塞)。 */
export const LOGIN_LOCKED_ACTION = 'admin.login_locked';

export interface LockableOperator {
  id: string;
  tenantId: string | null;
  email: string;
  failedLoginCount: number;
}

/**
 * 记一次操作员失败;**刚跨过阈值的那一次**顺带写审计并通知。返回是否刚被锁。
 * 后果全程 best-effort:写审计 / 发通知失败**不阻塞**调用方返回「密码错误」,但服务端日志留一行。
 */
export async function failOperatorAttempt(
  op: LockableOperator,
  ctx: { via: LockVia; ip: string | null | undefined },
): Promise<boolean> {
  const lock = await recordOperatorFailure(op);
  if (lock) await onOperatorLocked(op, ctx);
  return lock;
}

/** 锁定后果:审计 `admin.login_locked` + 站内信(仅租户侧操作员)。**只在 `lock` 为真时调。** */
export async function onOperatorLocked(
  op: LockableOperator,
  ctx: { via: LockVia; ip: string | null | undefined },
): Promise<void> {
  const ip = (ctx.ip ?? '').trim() || null;
  // 锁到几点以库里落下的为准,不在这里另算一遍(阈值与时长的常量只有 `auth.ts` 一份)。
  const lockedUntil = await prisma.operator
    .findUnique({ where: { id: op.id }, select: { lockedUntil: true } })
    .then((r) => r?.lockedUntil ?? null)
    .catch(() => null);

  try {
    await writeAudit({
      tenantId: op.tenantId,
      actorLabel: '系统',
      action: LOGIN_LOCKED_ACTION,
      targetType: 'operator',
      targetId: op.id,
      // 审计的来源 IP 显式传:这里是登录 / 改密请求里的调用,自取也取得到,显式更稳。
      ip: ip ?? undefined,
      metadata: { until: lockedUntil ? lockedUntil.toISOString() : null, via: ctx.via, ip },
    });
  } catch (e) {
    console.error('[operatorLock] 锁号审计写入失败', { operatorId: op.id, via: ctx.via, error: e });
  }

  // 平台操作员:只有审计。它没有租户、也没有站内信收件箱(通知表要求租户非空,PRD §10 已接受)。
  if (op.tenantId === null) return;

  try {
    const tenant = await prisma.tenant.findUnique({ where: { id: op.tenantId } });
    if (!tenant) return;
    const notice = lockNotice({
      accountEmail: op.email,
      via: ctx.via,
      untilText: lockedUntil ? formatTenantMoment(lockedUntil, tenantTzOffsetMin(tenant)) : null,
      ipMasked: maskIp(ip),
    });
    const recipientIds = await operatorAlertRecipients({ tenantId: tenant.id, selfId: op.id });
    await sendOperatorNotice({
      tenantId: tenant.id, recipientIds, senderLabel: '账号安全', what: '锁号', ...notice,
    });
  } catch (e) {
    console.error('[operatorLock] 锁号通知失败', { operatorId: op.id, via: ctx.via, error: e });
  }
}
