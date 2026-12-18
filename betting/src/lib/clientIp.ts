// 取客户端 IP 的**唯一实现**(2026-08-01)。
//
// 收编之前是 **4 处、3 套口径**,而且最正确的那套恰恰不落库:
//   · `rateLimit.ts`  —— 带 TRUSTED_PROXY 开关取 XFF 最右项,但只用于限流分桶
//   · `signing.ts`    —— 取最右项,用于游戏方回调 IP 白名单
//   · `session.ts` / `adminSession.ts` —— 取 XFF **最左项**并写进 `Session.ip`(**可伪造**)
//
// 最左项完全由客户端提供:任何人加一个 `X-Forwarded-For: 1.2.3.4` 就能让库里记下任意 IP。
// 在只用来做限流分桶时这是"多一个额度";而一旦 IP 被用来判**归属地**并进价值分,
// 它就变成了玩家可以自己捏造的输入。所以地理识别落地的同一批,把四处收敛到这里。
//
// ⚠️ **勘误(2026-09-05):本文件原来写着「取哪一跳 —— 永远取最右项,没有第二种答案」,
// 那句话在 Fly 上是错的。** Fly 追加到 XFF 右侧的是**我方 app 自己的公网地址**,
// 不是对端 —— 于是这里解析出来的"客户端 IP"恒等于站点自己的地址。实测与后果见
// `clientIpSpec.ts` 顶部(那里也是现在的判定口径所在,本文件只负责取头 + 读环境)。
//
// **收编面又扩了一次**:EliteHubz 的钱包回调路由此前在路由文件里**自己写了一份**取 IP 的
// 函数,因此逃过了「必须调共享实现」那条守卫 —— 那条守卫当时钉的是一张**写死的四文件名单**。
// 名单式守卫对每一批新代码都是瞎的;现在改成扫全仓找内联解析(`test/geoProfile.test.ts`)。

import {
  detectIpTopology,
  resolveClientIpWithSource,
  normalizeIp as specNormalizeIp,
  type IpSource,
} from './clientIpSpec';

export { normalizeIp } from './clientIpSpec';

function headersOf(h: Headers) {
  return {
    forwardedFor: h.get('x-forwarded-for'),
    realIp: h.get('x-real-ip'),
    flyClientIp: h.get('fly-client-ip'),
  };
}

/**
 * 从请求头取客户端 IP。拿不到返回 `null` —— **不要返回 `'unknown'` 之类的字符串**,
 * 那会让"取不到"和"某个真实 IP"在下游(聚簇 / 地理)混成一个值。
 *
 * **「取哪一跳」与「要不要信 XFF」是两件事**:
 * · 取哪一跳 —— 由**部署形态**决定(Fly 与通用反代不一样),口径在 `clientIpSpec.ts`;
 * · 信不信转发头 —— 取决于调用方的威胁模型,所以做成显式参数:
 *   限流 / 会话 / 地理默认跟 `TRUSTED_PROXY`(没有反代时 XFF 全是客户端说了算,不能信);
 *   而游戏方回调的入站白名单**一直无条件读转发头**,因为它的定位是「挡误连」的减噪层,
 *   主闸是 HMAC 签名 —— 把它一并跟着 TRUSTED_PROXY 走,会在没开那个开关的生产上
 *   让白名单突然什么都看不到。两处语义不同,就不该共用一个隐式的 env 判断。
 *   (在 Fly 上 `trustForwarded` 恒为真:跑在 fly-proxy 后面是平台事实,不用人去配。)
 */
export function clientIp(h: Headers, opts?: { trustForwarded?: boolean }): string | null {
  return resolveClientIpWithSource(headersOf(h), detectIpTopology(process.env, opts)).ip;
}

/** 同上,但连"从哪个头取到的"一起返回 —— 服务状况页的自检要用它判 `Fly-Client-IP` 缺席。 */
export function clientIpWithSource(h: Headers, opts?: { trustForwarded?: boolean }): { ip: string | null; source: IpSource } {
  return resolveClientIpWithSource(headersOf(h), detectIpTopology(process.env, opts));
}

/** 当前进程的拓扑判定(服务状况页要用)。 */
export function ipTopology(opts?: { trustForwarded?: boolean }) {
  return detectIpTopology(process.env, opts);
}

// 保留一个直接引用,避免 `normalizeIp` 的再导出在重构时被误删而无人察觉
void specNormalizeIp;
