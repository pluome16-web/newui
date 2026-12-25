import 'server-only';
import bcrypt from 'bcryptjs';
import { prisma } from './prisma';
import { getSessionUserId } from './session';
import { playerAccessOf, type PlayerAccess } from './playerAccessSpec';
import type { Role, User } from '@prisma/client';

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// A throwaway bcrypt hash used only to burn ~equal CPU time when the account is
// missing, so login timing doesn't reveal whether a username exists (M3).
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer', 10);

// Verify a password but ALWAYS run bcrypt even when there is no stored hash
// (unknown user / no PIN set) — equalizes response timing and never short-circuits
// a null hash to "valid". Returns false when hash is absent.
export async function verifyPasswordOrBurn(password: string, hash: string | null | undefined): Promise<boolean> {
  if (!hash) { await bcrypt.compare(password, DUMMY_HASH); return false; }
  return bcrypt.compare(password, hash);
}

// ---- brute-force lockout (per-account, XFF-proof) ------------------------
// Failure counters live on the User/Operator row, so an attacker rotating the
// spoofable X-Forwarded-For header cannot bypass the throttle (unlike the IP
// bucket). After the threshold of consecutive failures the account is locked for
// a cool-off window; a success clears the counter.
export const LOGIN_LOCK_THRESHOLD = 5;
export const LOGIN_LOCK_MS = 15 * 60 * 1000;
export const PAYMENT_LOCK_THRESHOLD = 5;
// 2026-09-22 PO 拍板:支付密码连续错误的锁定时长从 15 分钟缩短到 5 分钟(玩家登录锁定 `LOGIN_LOCK_MS` 不变)。
export const PAYMENT_LOCK_MS = 5 * 60 * 1000;

export function isLocked(until: Date | null | undefined): boolean {
  return !!until && until.getTime() > Date.now();
}

// Record a failed player login; locks the account at the threshold. Pass the row
// so we don't re-query. Returns whether the account is now locked.
export async function recordLoginFailure(u: { id: string; failedLoginCount: number }): Promise<boolean> {
  const n = (u.failedLoginCount ?? 0) + 1;
  const lock = n >= LOGIN_LOCK_THRESHOLD;
  await prisma.user.update({
    where: { id: u.id },
    data: { failedLoginCount: lock ? 0 : n, ...(lock ? { lockedUntil: new Date(Date.now() + LOGIN_LOCK_MS) } : {}) },
  });
  return lock;
}

export async function clearLoginFailures(u: { id: string; failedLoginCount: number; lockedUntil: Date | null }): Promise<void> {
  if (u.failedLoginCount || u.lockedUntil) {
    await prisma.user.update({ where: { id: u.id }, data: { failedLoginCount: 0, lockedUntil: null } });
  }
}

// Payment-PIN failure tracking at the withdrawal gate (H2).
export async function recordPaymentFailure(u: { id: string; paymentFailCount: number }): Promise<boolean> {
  const n = (u.paymentFailCount ?? 0) + 1;
  const lock = n >= PAYMENT_LOCK_THRESHOLD;
  await prisma.user.update({
    where: { id: u.id },
    data: { paymentFailCount: lock ? 0 : n, ...(lock ? { paymentLockedUntil: new Date(Date.now() + PAYMENT_LOCK_MS) } : {}) },
  });
  return lock;
}

export async function clearPaymentFailures(u: { id: string; paymentFailCount: number; paymentLockedUntil: Date | null }): Promise<void> {
  if (u.paymentFailCount || u.paymentLockedUntil) {
    await prisma.user.update({ where: { id: u.id }, data: { paymentFailCount: 0, paymentLockedUntil: null } });
  }
}

// ── 操作员(后台账号)的失败锁定 ────────────────────────────────────────────
// 阈值与玩家侧同一套,**锁定时长不再共用**(2026-09-22 PO 拍板:操作员登录锁定从 15 分钟
// 缩短到 5 分钟,玩家登录锁定 `LOGIN_LOCK_MS` 保持 15 分钟不变)—— 两个常量各自只给一侧用,
// 改一侧不会牵动另一侧。
//
// 2026-08-30 从 `admin/auth/login/route.ts` 里搬出来:它当时是那个文件的私有函数,
// 而后台**改密码**也验同一个密码却完全没有失败计数 —— 与玩家侧那两个接口同一类缺陷
//(「数同类」查出来的第三处)。私有函数最容易长出这种情况:第二个调用方看不见它,
// 于是要么各写一遍、要么干脆不写。
export const OPERATOR_LOGIN_LOCK_MS = 5 * 60 * 1000;

/** 记一次操作员密码失败;到阈值就锁。返回是否已锁。 */
export async function recordOperatorFailure(op: { id: string; failedLoginCount: number }): Promise<boolean> {
  const n = (op.failedLoginCount ?? 0) + 1;
  const lock = n >= LOGIN_LOCK_THRESHOLD;
  await prisma.operator.update({
    where: { id: op.id },
    data: { failedLoginCount: lock ? 0 : n, ...(lock ? { lockedUntil: new Date(Date.now() + OPERATOR_LOGIN_LOCK_MS) } : {}) },
  });
  return lock;
}

export async function clearOperatorFailures(op: { id: string; failedLoginCount: number; lockedUntil: Date | null }): Promise<void> {
  if (op.failedLoginCount || op.lockedUntil) {
    await prisma.operator.update({ where: { id: op.id }, data: { failedLoginCount: 0, lockedUntil: null } });
  }
}

type AuthedUser = User & { tenant: { id: string; slug: string; name: string } };

/** 会话里的玩家 + 他此刻的放行档位(口径在 `playerAccessSpec.ts`)。每次直读库,停用当场生效。 */
async function sessionPlayer(): Promise<{ user: AuthedUser; access: PlayerAccess } | null> {
  const userId = await getSessionUserId();
  if (!userId) return null;
  const row = await prisma.user.findUnique({
    where: { id: userId },
    // `status` 只为判档位取,**不进返回类型** —— 调用方拿到的 tenant 形状不变。
    include: { tenant: { select: { id: true, slug: true, name: true, status: true } } },
  });
  if (!row) return null;
  const { status, ...tenant } = row.tenant;
  return { user: { ...row, tenant }, access: playerAccessOf(row.status, status) };
}

/**
 * The currently authenticated user (with tenant), or null.
 *
 * **默认用这个。租户被暂停 = 已登录的玩家也当未登录**(2026-08-03 用户拍板):下注、充值、领返水返佣、改资料……
 * 一律走它,停用后全部拒绝。闸放在这里而不是逐路由加:漏一个路由就是一个洞。
 * 停用后仍要能用的那几样(登录、看余额、提现)走下面的 `getUserEvenIfSiteSuspended`,逐个登记。
 */
export async function getCurrentUser(): Promise<AuthedUser | null> {
  const s = await sessionPlayer();
  return s?.access === 'full' ? s.user : null;
}

function signedInOr401(user: AuthedUser | null): AuthedUser {
  if (!user) throw new Error('UNAUTHENTICATED');
  return user;
}

export async function requireUser() {
  return signedInOr401(await getCurrentUser());
}

/**
 * 同上,但**本站停用时也认**。只给「登录、看余额、申请提现」与提现必需的几样用(D-778 / D-786,PO 2026-08-25)。
 *
 * ⚠️ 调用方是一张封闭名单,`test/suspendedSiteAccess.test.ts` 逐个钉着,多一个少一个都红。
 * 能进钱、玩钱、领钱、改资料的地方不许用它;要加先找 PO。
 * 唯一的例外是改登录密码:停用后余额还在站里,密码泄露时玩家得能换掉它、把别的设备踢下线,保住账号。
 * 改邮箱、两步验证不在例外里。
 */
export async function getUserEvenIfSiteSuspended(): Promise<AuthedUser | null> {
  const s = await sessionPlayer();
  return s && s.access !== 'none' ? s.user : null;
}

export async function requireUserEvenIfSiteSuspended() {
  return signedInOr401(await getUserEvenIfSiteSuspended());
}

/**
 * 「已登录,但本站停用了」。只回是 / 否,不给玩家数据:被拒的页面据此去钱包页(那里有停用横幅),
 * 不去登录页 —— 他已经登录了,去登录页只会转圈。
 */
export async function isSignedInOnSuspendedSite(): Promise<boolean> {
  return (await sessionPlayer())?.access === 'suspendedSite';
}

const ROLE_RANK: Record<Role, number> = {
  PLAYER: 0,
  TENANT_ADMIN: 1,
  SUPER_ADMIN: 2,
};

export function hasRole(user: { role: Role }, min: Role): boolean {
  return ROLE_RANK[user.role] >= ROLE_RANK[min];
}

export async function requireRole(min: Role) {
  const user = await requireUser();
  if (!hasRole(user, min)) throw new Error('FORBIDDEN');
  return user;
}
