import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { clientIp as sharedClientIp } from '@/lib/clientIp';
import { ipAllowed } from '@/lib/clientIpSpec';
import { ensureProviderIntegration, providerConfigValue, providerConfigured } from '@/lib/providerIntegration';
import crypto from 'node:crypto';

// cryptogame 双向签名(对方手册 §3)。**同一套规范双向通用**:
// 校验对方打给我们的钱包回调,也为我们打给对方的 launch / 对账请求加签。
//
//   sign = hex( HMAC-SHA256( secretKey, METHOD + "\n" + path + "\n" + rawBody + "\n" + timestamp + "\n" + nonce ) )
//   四头:X-Operator-Id / X-Timestamp(UTC ms) / X-Nonce / X-Sign(小写 hex)
//   时间戳与本机时差 >±60s 拒绝;同一 nonce 120s 内重放拒绝。
//
// ── 为什么签名串里必须有 method + path(2026-07-27 与游戏方共同定版)────────────
// 不含端点的签名,同一份请求体可以被**原样重放到另一个接口**。防住它的只有 nonce 去重,
// 而 nonce 缓存是易失结构 —— 我方是**单进程内存 Map**(对方是 Redis),扩到两个实例或
// 进程重启的瞬间这道防线就有洞。届时可走通的故障:抓一笔派彩回调打到退款接口,
// 派彩金额不超本注时能真的落一笔退款并占用那个交易号,**真正的派彩随后被幂等吞掉、
// 玩家的奖金永不入账**,账本上还变成了一笔退款(GGR 也跟着错)。
// 把端点签进去 = 防线从"依赖一块会丢的缓存"变成"签名本身绑死接口",与部署形态无关。
//
// **path 的定义(双方书面约定,错一点全部验签失败)**:
//   ① 完整 URL 路径,不含协议/域名/端口/查询串(我方回调 `/api/integrations/cryptogame/wallet/bet`,
//      我方出站 `/provider/game/launch`);② 大小写敏感、不做编码归一、不补也不删尾斜杠;
//   ③ method 一律大写;④ 不允许带查询串。
// 运维红线:**反向代理不许改写路径** —— 剥掉前缀就会让我方看到的 path 与对方签的不一致。
//
// **rawBody 必须是原文字节**:路由层必须 `await req.text()` 拿原文再自行 JSON.parse,
// 绝不能先 parse 再 re-stringify(键序/空白一变签名就废)。

// provider key 的唯一定义在 providerGames.ts(目录/钱包/事件共用),这里只转发。
import { CRYPTOGAME_PROVIDER } from '@/lib/providerGames';
export { CRYPTOGAME_PROVIDER };

// ── 取值来源(2026-09-04,供应商接入面 task-03)────────────────────────────
// 三个取值都来自平台后台「游戏供应商」的配置(`providerIntegration` 的进程内快照),**不再读 env**。
// 签名函数本身仍是同步的;快照缺失(进程刚起)时取值为空串 → `cgConfigured()` 为 false(fail-closed)。
// 所以每个异步入口(钱包回调路由 / `cgPost` / 目录同步 / 拨测 / 孤儿扣款自愈)必须先
// `await ensureProviderIntegration(CRYPTOGAME_PROVIDER)`(裁决 D-07)。
export function cgOperatorId(): string { return providerConfigValue(CRYPTOGAME_PROVIDER, 'operatorId'); }
export function cgSecretKey(): string { return providerConfigValue(CRYPTOGAME_PROVIDER, 'secretKey'); }
export function cgApiBase(): string { return providerConfigValue(CRYPTOGAME_PROVIDER, 'apiBase').replace(/\/$/, ''); }
/** 必填项齐了(接口地址 / 运营商账号 / 签名密钥)且读得出来才算"已接通"。未配置时:回调路由拒、launch 优雅报"未接入"。 */
export function cgConfigured(): boolean { return providerConfigured(CRYPTOGAME_PROVIDER); }

export function cgSign(
  method: string, path: string, rawBody: string, timestamp: string, nonce: string, secret = cgSecretKey(),
): string {
  const canonical = `${method.toUpperCase()}\n${path}\n${rawBody}\n${timestamp}\n${nonce}`;
  return crypto.createHmac('sha256', secret).update(canonical).digest('hex');
}

/** 出站请求头(我们调对方 launch / recon)。`path` 必须与实际请求的路径逐字一致。 */
export function cgOutboundHeaders(path: string, rawBody: string): Record<string, string> {
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString('hex');
  return {
    'Content-Type': 'application/json',
    'X-Operator-Id': cgOperatorId(),
    'X-Timestamp': timestamp,
    'X-Nonce': nonce,
    'X-Sign': cgSign('POST', path, rawBody, timestamp, nonce),
  };
}

// ── 入站校验 ─────────────────────────────────────────────────────────────────
// nonce 防重放:**Postgres 复合主键**(批六第二段 §3.1,2026-08-25)。
// 此前是进程内 Map,注释自陈「单实例前提」—— 那是"加机器的那一刻静默削弱资金闸"
// 的形态:同一个 nonce 在两台机器上各被接受一次,而两边代码单看都对、页面全绿。
//
// 判定 = **插入撞主键即重放**,不是"先查后插"(那在并发下本身就有窗口 ——
// 两路同时查到"没见过",双双放行)。撞约束这条路径与账本的幂等锚同一形状。
//
// **插入独立于业务事务提交**(PRD v2 §3.1 写死的边界):语义与原内存版逐位一致 ——
// "同一个签名请求只接受一次",与业务成败无关。业务失败后对方重试会用新 nonce
// 重新签名,幂等由 txRef 承担,不由 nonce 承担。放进业务事务里,回滚会把
// "已见过"一起回滚,重放窗口就开了。
const SKEW_MS = 60_000;

async function nonceSeen(provider: string, nonce: string): Promise<boolean> {
  try {
    await prisma.providerNonce.create({ data: { provider, nonce } });
    return false; // 插进去了 = 第一次见
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return true; // 撞主键 = 重放
    throw e; // 数据库挂了等异常照常抛 —— 闸失效时宁可拒回调,不可放重放(fail-closed)
  }
}

export type CgVerifyResult = { ok: true } | { ok: false; code: 1003 | 1004; message: string };

/** 校验入站四头。**顺序即语义**:先验签(1003),验签通过才消费 nonce(对方手册 §3 —— 签名错误的请求可修正后原样重试)。
 *
 *  收的是整个 `Request` 而不是 `headers`:method 与 path 都是签名的一部分,
 *  让调用点**没有机会传错或漏传**(传错的后果是签名恒不匹配,排查时只看得到"签名错误")。 */
export async function cgVerifyInbound(req: Request, rawBody: string): Promise<CgVerifyResult> {
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 快照就位,下面 cgOperatorId() / cgSign() 的同步取值才可信(D-07)
  const headers = req.headers;
  const path = new URL(req.url).pathname; // 只取路径,天然不含查询串
  const opId = headers.get('x-operator-id') ?? '';
  const timestamp = headers.get('x-timestamp') ?? '';
  const nonce = headers.get('x-nonce') ?? '';
  const sign = headers.get('x-sign') ?? '';
  if (opId !== cgOperatorId()) return { ok: false, code: 1003, message: 'operator_mismatch' };
  const ts = Number(timestamp);
  const now = Date.now();
  if (!Number.isFinite(ts) || Math.abs(now - ts) > SKEW_MS) return { ok: false, code: 1004, message: 'timestamp_expired' };
  if (!nonce) return { ok: false, code: 1004, message: 'nonce_missing' };

  const expected = cgSign(req.method, path, rawBody, timestamp, nonce);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sign.toLowerCase(), 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, code: 1003, message: 'bad_signature' };

  if (await nonceSeen('cryptogame', nonce)) return { ok: false, code: 1004, message: 'nonce_replayed' };
  return { ok: true };
}

// ── 入站 IP 白名单(签名之外的第二道锁,2026-07-28 双向白名单登记)────────────
//
// 钱包回调能直接动玩家余额。HMAC 签名是主闸;IP 白名单是纵深 —— 万一密钥泄露,
// 陌生地址也打不进来。对方侧对我方同样做了白名单(他们的 1009),这里是镜像。
//
// 三条口径:
//  · `CRYPTOGAME_ALLOWED_IPS` **不配 = 不启用**(研发/E2E 默认;签名仍在守)。
//    这是刻意的 fail 方向:白名单是可选加固,不配不该让本机开发打不通自己。
//  · 配了就**严格执行**:回环地址(127.0.0.1/::1)恒放行(本机自测与 E2E 走这里);
//    其余来源必须命中清单;**取不到来源 IP 时拒绝**(fail-closed —— 运营明确开了闸,
//    "不知道是谁"还放行的话这道闸就是安慰剂)。
//  · 来源 IP 走共享解析(`@/lib/clientIp`),**取哪一跳按部署形态定**:
//    通用反代下是 XFF 最右项,Fly 上是 `Fly-Client-IP`(最右项在 Fly 是我方自己的地址)。

/** 判定收编到 `@/lib/clientIpSpec` 的 `ipAllowed`(2026-09-05):
 *  EliteHubz 此前**逐字复制了一份**同样的判定,两份各自都对,而收编之前没有任何东西
 *  会因为其中一份漂了而红。语义严格不变,行为断言在 `test/clientIpSpec.test.ts`。 */
export const cgIpAllowed = ipAllowed;

/** 从请求头解析来源 IP。**取哪一跳由部署形态决定**,口径在 `@/lib/clientIpSpec`。
 *
 *  **这道闸的真实防御等级,按 2026-07-28 探针实测写死,别高估它**:
 *  Next(next start 直连)只在请求**没带** XFF 时才用 socket 地址填充;带了就**原样透传**
 *  (不追加、不覆盖,x-real-ip 从不注入)。所以在「对方直连我方、无反向代理」的当前拓扑下:
 *   · 挡得住:配错地址的第三方、扫描器、不伪造头的误连(实测 1009 生效);
 *   · 挡不住:自带 `X-Forwarded-For: <白名单IP>` 的对抗性请求 —— 头整个是他给的。
 *  资金安全的主闸是 HMAC 签名(无密钥动不了钱),本闸是纵深里的**减噪层**。
 *  上线部署走反向代理(nginx 等)并由代理**丢弃客户端自带的 XFF、注入真实来源**之后,
 *  本闸才升级为硬闸 —— 这一条已写进部署配置清单的说明,部署时不要漏。
 *  ⚠️ **勘误(2026-09-05)**:本段原写「取尾项而非首项:多跳场景里尾项是离我方最近一跳
 *  写入的」。**在 Fly 上这句话是错的** —— 最右一项是 Fly 追加的**我方 app 自己的地址**,
 *  拿它去比对方给的 IP 清单永远比不中。现在按平台分岔,见 `clientIpSpec.ts`。 */
export function cgClientIp(headers: Headers): string | null {
  // 收编到 `@/lib/clientIp`(2026-08-01)。**语义严格不变**:无条件读 XFF 最右项。
  // 显式传 `trustForwarded: true` 而不是跟着 `TRUSTED_PROXY` —— 这道闸是挡误连的减噪层
  // (主闸是 HMAC),跟着那个开关走会让没开它的生产上白名单突然什么都看不到。
  // `test/cryptogameContract.test.ts` 钉住这四条解析行为。
  return sharedClientIp(headers, { trustForwarded: true });
}
