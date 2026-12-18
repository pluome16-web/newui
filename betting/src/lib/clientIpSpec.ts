/**
 * 「这次请求的客户端 IP 是哪一个」的**判定口径**(纯函数、无 IO、无 server-only,
 * 所以每条分支都有行为断言 —— 见 `test/clientIpSpec.test.ts`)。
 *
 * ── 为什么要有这一层(2026-09-05 实测反推)────────────────────────────────
 * 收编到 `clientIp.ts` 时立过一句口径:**「取哪一跳 —— 永远取最右项,没有第二种答案」**。
 * 那句话在 nginx 那类反代下是对的(它把「我看到的对端」追加在右侧,所以最右 = 客户端),
 * 而**在 Fly 上是错的**:Fly 追加到右侧的是**我方 app 自己的公网地址**,不是对端。
 *
 * 实测(演示站 wcc,专属 IPv4 137.66.5.186):从本机(公网 175.139.204.135)发四次
 * 回调探针,四次日志里的来源 IP **全部是 137.66.5.186**;其中一次故意带
 * `X-Forwarded-For: 9.9.9.9`,结果不变 —— 说明最右项既不是对端、也不由调用方决定。
 * Fly 官方文档同一句话:XFF「The rightmost address represents the IP assigned to your app」。
 *
 * 后果分两档,都不报错:
 *  · **已武装、尚未显形**:`TRUSTED_PROXY=1` 已随 2026-09-01 那次发布上线,而此后还没有
 *    玩家登录过(33 条会话全是空 IP,最后一条停在 08-31)。下一个登录的玩家开始,
 *    会话来源 IP / 限流分桶 / 归属地会**全站变成同一个值** —— 而它非空,
 *    所以服务状况页那条自检(只判「取不到」)会一直是绿的。
 *  · **待引爆**:游戏方回调白名单(`*_ALLOWED_IPS`)拿这个值去比对方给的清单,
 *    永远比不中 —— 一旦有人把清单配上,对方全部回调被拒,玩家侧所有三方下注失败。
 *    两个变量当前都留空(= 该闸不启用),所以今天零影响。
 *
 * ── 判定为什么按平台分岔,而不是加一个「几跳」的配置项 ──────────────────────
 * 「我方自己的反代往右追加几项」是**部署形态决定的**,不是运营该猜的数字。
 * 让人去填它,填错的表现恰恰是本文件开头那两档静默失真(本仓库为 `TRUSTED_PROXY`
 * 已经栽过一次:标着必配、没人配、三样能力一起失真)。
 * 所以判据取**客户端伪造不了的东西**:`FLY_APP_NAME` 由 Fly 平台注入到进程环境里,
 * 请求头改不了它。在 Fly 上就走 Fly 的口径,否则走通用口径。
 */

/** 解析所需的三个头。收成对象是为了让判定层不依赖 `Headers`(纯层可直接喂字面量)。 */
export interface ForwardedHeaders {
  /** `X-Forwarded-For` 原文 */
  forwardedFor: string | null;
  /** `X-Real-IP` 原文 */
  realIp: string | null;
  /** `Fly-Client-IP` 原文 —— Fly 代理**设置**(不是追加)的真实客户端地址 */
  flyClientIp: string | null;
}

export type IpPlatform = 'fly' | 'generic';

export interface IpTopology {
  platform: IpPlatform;
  /** 信不信转发头。没有反代时转发头全由客户端提供,信了等于让玩家自报 IP。 */
  trustForwarded: boolean;
}

/** 取到的那个值是从哪个头来的 —— 给自检用(见 `flyClientIpMissing`)。 */
export type IpSource = 'fly-client-ip' | 'forwarded-for' | 'x-real-ip' | 'none';

/** `::ffff:1.2.3.4` 是 IPv4-mapped IPv6,剥成点分十进制;其余原样返回(小写)。 */
export function normalizeIp(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(v);
  return (mapped ? mapped[1] : v).toLowerCase();
}

function parts(raw: string | null): string[] {
  return (raw ?? '').split(',').map((p) => p.trim()).filter(Boolean);
}

/**
 * 从进程环境推断拓扑。**纯函数**,env 由调用方传进来(便于单测,也便于守卫)。
 *
 * `trustForwarded` 的默认值有两个来源,**Fly 那一路是刻意不看 `TRUSTED_PROXY` 的**:
 * 跑在 Fly 上就一定在 fly-proxy 后面,这是平台事实,不该再让人去配一个开关来确认它 ——
 * 漏配的表现是三样能力静默失真(限流分桶 / 会话 IP / 归属地),而没有任何信号。
 * `fly.toml` 里那行 `TRUSTED_PROXY = "1"` 因此变成冗余但无害的显式声明,别去删它
 * (`test/authHardening.test.ts` 钉着它必须留在看得见的地方)。
 */
export function detectIpTopology(
  env: { [key: string]: string | undefined },
  opts?: { trustForwarded?: boolean },
): IpTopology {
  const platform: IpPlatform = env.FLY_APP_NAME ? 'fly' : 'generic';
  return {
    platform,
    trustForwarded: opts?.trustForwarded ?? (platform === 'fly' || env.TRUSTED_PROXY === '1'),
  };
}

/**
 * 解析客户端 IP,并说明它是从哪个头取到的。取不到返回 `ip: null` ——
 * **不要回落成 `'unknown'` 之类的字符串**,那会让「取不到」和「某个真实 IP」在下游混成一个值。
 *
 * Fly 那一路的顺序是有讲究的:
 *  ① **优先 `Fly-Client-IP`** —— 它由 fly-proxy **设置**,客户端自带一个进来会被覆盖,
 *     所以它是这条链上唯一不可伪造、且语义明确的那个头;
 *  ② 退而求其次才去 XFF **掐掉最右一项**(那一项是 Fly 追加的我方自己的地址)。
 *     ⚠️ **这一路是尽力而为,不是硬闸**:Fly 究竟会不会把对端地址也追加进去,
 *     当前**没有实测到**(手上唯一的观测口只看得见最右项,看不见倒数第二项)。
 *     若它不追加,掐掉最右之后剩下的最右项就是调用方自己写的那一项 —— 可伪造。
 *     **接受这个风险**:走到这一路的前提是 `Fly-Client-IP` 缺席,而那本身就是异常,
 *     已经由 `flyClientIpMissing` 接到服务状况页上报警(不是写在注释里等人想起来)。
 *     资金侧的主闸从来是 HMAC 签名,IP 白名单的定位是减噪层 —— 这一点没有变。
 */
export function resolveClientIpWithSource(
  h: ForwardedHeaders,
  topo: IpTopology,
): { ip: string | null; source: IpSource } {
  if (topo.trustForwarded) {
    if (topo.platform === 'fly') {
      const fly = h.flyClientIp ? normalizeIp(h.flyClientIp) : null;
      if (fly) return { ip: fly, source: 'fly-client-ip' };
      // 掐掉 Fly 追加的那一项(我方 app 自己的地址),再取剩下的最右项
      const chain = parts(h.forwardedFor);
      const rest = chain.slice(0, -1);
      const v = rest.length ? normalizeIp(rest[rest.length - 1]) : null;
      if (v) return { ip: v, source: 'forwarded-for' };
    } else {
      const chain = parts(h.forwardedFor);
      const v = chain.length ? normalizeIp(chain[chain.length - 1]) : null;
      if (v) return { ip: v, source: 'forwarded-for' };
    }
  }
  const real = h.realIp ? normalizeIp(h.realIp) : null;
  return real ? { ip: real, source: 'x-real-ip' } : { ip: null, source: 'none' };
}

/** 只要那个值的常用形态。 */
export function resolveClientIp(h: ForwardedHeaders, topo: IpTopology): string | null {
  return resolveClientIpWithSource(h, topo).ip;
}

/**
 * **跑在 Fly 上却没收到 `Fly-Client-IP`** —— 这是上面 ② 那条「接受的风险」的信号面。
 *
 * 为什么要有它:整条修复里唯一没能当场实测的假设就是「Fly 一定会发这个头」
 * (手上的观测口只看得见解析结果,看不见原始头)。**没验证过的假设不许只写进注释** ——
 * 写进注释等于赌下一个人会读到;接到自检上,它自己会在生产里说话。
 */
export function flyClientIpMissing(topo: IpTopology, source: IpSource): boolean {
  return topo.platform === 'fly' && source !== 'fly-client-ip';
}

// ── 入站 IP 白名单(游戏方回调的减噪层)─────────────────────────────────────
//
// 2026-09-05 收编:cryptogame 与 EliteHubz 此前**各写了一份一模一样的判定**
// (后者连取 IP 的函数都在路由文件里自己写了一遍,于是逃过了「必须调共享实现」那条守卫)。
// 判定只有一份,调用点可以有很多个 —— 反过来就是本仓库反复吃亏的形态。

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * 清单空 = 不启用,一律放行(研发/E2E 默认;主闸 HMAC 仍在守);
 * 配了就严格执行:回环恒放行、命中放行、其余**含取不到来源**一律拒(fail-closed)。
 */
export function ipAllowed(ip: string | null, allowCsv: string | undefined): boolean {
  const list = (allowCsv ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) return true;
  if (!ip) return false;
  const norm = normalizeIp(ip) ?? ip;
  if (LOOPBACK.has(ip) || LOOPBACK.has(norm)) return true;
  return list.includes(ip) || list.includes(norm);
}
