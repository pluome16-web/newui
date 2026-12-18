import 'server-only';
import { clientIp } from './clientIp';
import crypto from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { prisma } from './prisma';
import { randomSeed } from './provablyFair';
import { cookieSecure } from './cookieSecurity';

export const SESSION_COOKIE = 'bs_session';
const SESSION_TTL_DAYS = 30;

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function createSession(userId: string): Promise<void> {
  const token = randomSeed(32);
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);

  const h = headers();
  const userAgent = h.get('user-agent')?.slice(0, 256) ?? null;
  const ip = clientIp(h)?.slice(0, 64) ?? null;

  await prisma.session.create({ data: { userId, tokenHash, expiresAt, userAgent, ip } });

  cookies().set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(),
    path: '/',
    expires: expiresAt,
  });
}

export async function destroySession(): Promise<void> {
  const token = cookies().get(SESSION_COOKIE)?.value;
  if (token) {
    await prisma.session.deleteMany({ where: { tokenHash: hashToken(token) } });
  }
  cookies().delete(SESSION_COOKIE);
}

// Returns the userId for the current session, or null. Also clears expired ones.
export async function getSessionUserId(): Promise<string | null> {
  const token = cookies().get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
  });
  if (!session) return null;
  if (session.expiresAt < new Date()) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => {});
    return null;
  }
  await touchLastSeen(session.id, session.lastSeenAt);
  return session.userId;
}

/** 「最近活跃」的刷新节流窗口。见 `touchLastSeen` 的说明。 */
const LAST_SEEN_REFRESH_MS = 10 * 60_000;

/**
 * 把这条会话的「最近活跃」顶到此刻。
 *
 * **2026-08-03 盘点查出:这个字段此前零写入。** 它只在建会话时由 `@default(now())`
 * 拿到创建时刻,之后再没有任何代码碰过它 —— 而 `risk.ts` 的多账户关联扫描有三处
 * 按 `lastSeenAt >= now - windowDays` 过滤。
 *
 * 于是那个配置项的真实语义是「最近 N 天内**登录过**」,不是文档写的「最近 N 天内活跃」。
 * 会话有效期 30 天、默认窗口 7 天 ⇒ **8 天前登录、此后天天在玩的账号,在关联扫描里
 * 完全隐形**。而唯一事实源把这条标 ✅ 且写着「窗口可配」—— 配置是真的,配了没用。
 *
 * **为什么节流而不是每请求都写**:`getSessionUserId()` 在每个认证请求上都会走到,
 * 无条件 update 等于给每个请求加一次写 —— 而这个字段的消费方是「天」级的窗口,
 * 分钟级的精度对它毫无价值。10 分钟窗口把写放大压到可忽略,同时窗口误差
 * 远小于最小可配的 1 天。
 *
 * **失败必须吞掉**:这是一个观测字段,写不进去不该让玩家的请求失败。
 * 代价写明:极端情况下(数据库写压满)窗口会退化回旧行为 —— 那是降级,不是资损。
 */
async function touchLastSeen(sessionId: string, lastSeenAt: Date): Promise<void> {
  if (Date.now() - lastSeenAt.getTime() < LAST_SEEN_REFRESH_MS) return;
  await prisma.session.update({
    where: { id: sessionId },
    data: { lastSeenAt: new Date() },
  }).catch(() => {});
}

// The id of the current session row (for "this device" labelling).
export async function getCurrentSessionId(): Promise<string | null> {
  const token = cookies().get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const s = await prisma.session.findUnique({ where: { tokenHash: hashToken(token) } });
  return s?.id ?? null;
}

export async function listSessions(userId: string) {
  // **只列还有效的**(2026-08-29 修)。改之前不筛 `expiresAt`,于是「登录与设备」
  // 里会出现早已失效的会话 —— 玩家看到一台自己不认识、而且早就下线的设备,
  // 第一反应是账号被盗;而那一行的「下线」按钮对它没有任何意义(它已经无效了)。
  //
  // ⚠️ 这里筛,**不代表过期行可以删** —— 多账号风控与客服核身都在读它们
  // (见 `sessionCleanup.ts` 的说明)。是「不展示」,不是「不存在」。
  return prisma.session.findMany({
    where: { userId, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
}

// Revoke a single session the user owns (cannot revoke another user's).
export async function revokeSession(userId: string, sessionId: string) {
  await prisma.session.deleteMany({ where: { id: sessionId, userId } });
}

/**
 * 吊销这个玩家的**全部**会话(含当前设备)。密码重置成功后必须调用。
 *
 * ── 为什么单独开一个函数(2026-08-05,密码重置批)────────────────────────
 * PRD 初稿写的是「复用 `/account/sessions` 已有的踢下线能力」——**核代码后发现那是错的**:
 * 既有能力是「踢**指定的一条**」(`revokeSession`)与「登出当前」(`destroySession`),
 * **没有「踢该用户全部」**。凭记忆写复用、而它实际做不到,是纪律 ②ˣ 的形态。
 *
 * 少了这一步的后果很具体:账号被别人接管过之后,玩家自己改了密码,
 * **而对方那台设备上的登录还活着** —— 改密码看起来生效了,实际什么也没挡住。
 *
 * 传 `tx` 可以让它与「写新密码」落在同一个事务里 —— 两件事必须同生同死:
 * 只改密码不踢会话 = 白改;只踢会话不改密码 = 玩家被踢下线却仍用旧密码登得回来。
 */
/**
 * 吊销这个玩家**除当前设备外**的全部会话。
 *
 * ── 与 `revokeAllSessions` 的区别,以及为什么必须是两个函数(2026-08-30)────────
 * 差别只有「当前这一条留不留」,而两种场景要的恰好相反:
 * · **密码重置**用 `revokeAllSessions`(踢全部,含当前)—— 身份存疑,所有人重新登录;
 * · **改密码 / 玩家自己点「退出其他设备」**用这一个 —— 他刚证明过自己是本人,
 *   把他自己也踢下线只会让他以为操作失败了,而真正要赶走的人还在。
 *
 * 抽出来是因为这是**第二个调用方**:改密码那条路一直是内联写的
 * (`deleteMany({ userId, id: { not: currentSessionId ?? '' } })`)。
 * 各写一遍的形态很具体 —— 漏掉 `id: { not: ... }` 的那一处会把玩家自己登出,
 * 而两处代码单看都对。
 *
 * ⚠️ `currentSessionId` 为 null 时传 `''`:那是一个不可能存在的 id,
 * 于是退化成「踢全部」。**这是安全的方向** —— 拿不到当前会话说明请求本来就没有会话。
 */
export async function revokeOtherSessions(userId: string, currentSessionId: string | null): Promise<number> {
  const r = await prisma.session.deleteMany({ where: { userId, id: { not: currentSessionId ?? '' } } });
  return r.count;
}

export async function revokeAllSessions(
  userId: string,
  client: { session: { deleteMany: (a: { where: { userId: string } }) => Promise<unknown> } } = prisma,
): Promise<void> {
  await client.session.deleteMany({ where: { userId } });
}
