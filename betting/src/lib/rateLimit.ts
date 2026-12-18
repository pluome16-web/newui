import 'server-only';
import { clientIp as sharedClientIp } from './clientIp';
import { prisma } from './prisma';

// Lightweight in-memory sliding-window rate limiter for a single instance.
// NOTE: for multi-instance production, back this with Redis instead. Sensitive
// endpoints use persistentRateLimit() below (DB-backed) so limits hold across
// instances/serverless cold starts.
const buckets = new Map<string, number[]>();

/**
 * ⚠️ **进程内限流 —— 仅限单机场景**(批六第二段 §3.1,2026-08-25)。
 * 状态在本进程的 Map 里:加第二台机器的那一刻,阈值静默放宽 N 倍(每台各数各的)。
 * `src/app/api` 下**禁止**使用本函数(守卫 `test/concurrencyHygiene.test.ts` 钉住),
 * 一律用下面的 `persistentRateLimit`(数据库计数,多实例下阈值不漂)。
 * 本函数保留给:单进程脚本、worker 内部节流 —— 明确不会多实例的地方。
 */
export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterMs: number } {
  const now = Date.now();
  const since = now - windowMs;
  const hits = (buckets.get(key) ?? []).filter((t) => t > since);
  if (hits.length >= limit) {
    const retryAfterMs = hits[0] + windowMs - now;
    buckets.set(key, hits);
    return { ok: false, retryAfterMs: Math.max(0, retryAfterMs) };
  }
  hits.push(now);
  buckets.set(key, hits);
  return { ok: true, retryAfterMs: 0 };
}

// Best-effort client IP for the IP-keyed rate buckets. The leftmost X-Forwarded-For
// value is CLIENT-CONTROLLED and must never be trusted as an identity: an attacker
// rotating it bypasses per-IP limits. So we only read XFF when TRUSTED_PROXY=1 (a
// known proxy sits in front), and then take the RIGHTMOST hop (the one that proxy
// appended) — not the spoofable leftmost. Without a trusted proxy we fall back to
// x-real-ip / 'unknown'. NOTE: this IP bucket is only defense-in-depth; the real,
// XFF-proof throttle is the per-account lockout in auth.ts (recordLoginFailure).
// Shared fixed-window limiter backed by Postgres (RateWindow) so limits hold across
// instances / serverless cold starts (M5). Atomic per-window upsert-increment. Fails
// OPEN on any DB error — legitimate users are never blocked by limiter faults; the
// per-account lockout (auth.ts) is the real brute-force backstop. Use for sensitive,
// low-frequency endpoints (login / register / withdraw), not hot game paths.
export async function persistentRateLimit(key: string, limit: number, windowMs: number): Promise<{ ok: boolean; retryAfterMs: number }> {
  const now = Date.now();
  const windowStart = new Date(Math.floor(now / windowMs) * windowMs);
  try {
    const row = await prisma.rateWindow.upsert({
      where: { key_windowStart: { key, windowStart } },
      create: { key, windowStart, count: 1 },
      update: { count: { increment: 1 } },
    });
    // Opportunistic cleanup of stale windows (best-effort, non-blocking).
    if (Math.random() < 0.02) {
      prisma.rateWindow.deleteMany({ where: { windowStart: { lt: new Date(now - windowMs * 4) } } }).catch(() => {});
    }
    const ok = row.count <= limit;
    return { ok, retryAfterMs: ok ? 0 : windowStart.getTime() + windowMs - now };
  } catch {
    return { ok: true, retryAfterMs: 0 }; // fail-open
  }
}

// 【已删除 2026-08-31】`clientIp(req)` 薄封装。它在取不到 IP 时回落成字面量 `'unknown'`,
// 而 `clientIp.ts` 的说明第一句就写着不许这么做 —— 那个值会让「取不到」和「某个真实 IP」
// 在下游混成一个值。四个路由(后台登录 / 玩家登录 / 玩家注册 / 充值确认)import 的正是它,
// 并把结果直接写进审计与登录提醒:实测本机审计表 47 行 admin.login 的 ip 就是字面量
// `'unknown'`,**比空着更糟 —— 那一列看起来是填了的**。
//
// 它当年留着的理由写的是「地理/会话那两个消费方本来就要一个字符串」,而那句话是错的:
// `recordSignupCountry`/`recordLoginCountry`/`recordLogin` 的形参一直是 `string | null`,
// `writeAudit` 的 `ip` 一直是可选。**没有任何消费方需要那个字符串。**
//
// 现在四处全部改用 `@/lib/clientIp` 的 `clientIp(headers)`(取不到 → null)。
// 不要再在这里加一个"方便的"同名封装 —— 它唯一的作用是让下一个人不小心写坏审计。

/**
 * **按客户端 IP 分桶的限流。所有 IP 维度的限流都必须走这里,不要自己拼 key。**
 *
 * ── 为什么要有这个函数(2026-08-30 用户模块盘点)────────────────────────────
 * 改造之前每个路由都写 `persistentRateLimit(\`login:${clientIp(req)}\`, 10, 5min)`,
 * 而 `clientIp` 取不到 IP 时返回字面量 `'unknown'`。于是 **所有人落进同一个桶**:
 *
 * > 生产上取不到 IP 的话,`login:unknown` 这一个桶意味着
 * > **全站每 5 分钟只允许 10 次登录**。注册、找回、改密码同理。
 *
 * 而"取不到 IP"完全可能是常态:不开 `TRUSTED_PROXY` 时只读 `x-real-ip` 这一个头,
 * 而 Fly 默认发的是 `Fly-Client-IP` 与 `X-Forwarded-For`,**不发 `x-real-ip`**。
 * 也就是说一格配置漏了,限流就从"拦攻击者"变成"拦所有人",而且不报错。
 *
 * ── 取不到 IP 时的选择:**跳过这道闸,而不是把所有人塞进一个桶** ────────────
 * 那个共用桶确实能挡住分布式撞库 —— 代价是把正常玩家一起挡在门外。
 * 用"把站点拖垮"换安全不是一个愿意主动选的设计。而本文件自己写着:
 * IP 桶只是 defense-in-depth,**真正抗伪造的是 `auth.ts` 的按账号锁定**,
 * 那一套 2026-08-30 已经补齐到改密码与支付密码两个接口上(此前只有 4 处在用)。
 *
 * 所以取不到 IP 时返回 `{ ok: true, skipped: true }`。**这不是静默降级** ——
 * 服务状况页会按实测把「本实例取不到客户端 IP」报出来(见 `ipHealthSpec.ts`),
 * 而那才是该被人看见的东西。
 */
export async function ipRateLimit(
  req: Request, prefix: string, limit: number, windowMs: number,
): Promise<{ ok: boolean; retryAfterMs: number; skipped: boolean }> {
  const ip = sharedClientIp(req.headers);
  if (!ip) return { ok: true, retryAfterMs: 0, skipped: true };
  const r = await persistentRateLimit(`${prefix}:${ip}`, limit, windowMs);
  return { ...r, skipped: false };
}
