// `limits.perUser` 的**「按谁算」口径** —— 零 import 的叶子模块(批 1,2026-09-18,
// PRD `2026-09-18-promo-p0-coverage` §3.3D)。
//
// ── 为什么单独一个文件 ───────────────────────────────────────────────────────
// 三个消费方分别在三种打包面上:zod 准入(`promoRules`,依赖链上有 `node:crypto`)、
// 积木台(`promoBlocks`,进**客户端包**)、执行器与试算(带 `server-only`)。
// 值集写在任何一处都会让另外两处去手抄一份,而手抄那份漂掉的形态是
// **面板让你勾、保存时被弹回来**,或者更糟:**保存进去了、没有任何代码读它**。
// 所以与 `promoFields.ts` 同一规格:除类型外什么都不引。
//
// ── 这里只放「值集 + 口径」,不放任何判定实现 ────────────────────────────────
// 「这两个账号是不是同一个人」由**风控的多账户关联检测**回答(`risk.ts`),
// 营销侧一条边都不自己判 —— 各写一份的形态是「风控页说这两个号是一个人,
// 活动却认为是两个人」,而两处代码单看都对。取数在 `promoIdentity.ts`。

/** 限领按谁算。省略 = `account`(存量 spec 的形状,不许补默认值进 spec)。 */
export const LIMIT_SCOPES = ['account', 'identity'] as const;
export type LimitScope = (typeof LIMIT_SCOPES)[number];

/**
 * 「同一人」认哪几条关联边。
 *
 * ⚠️ **只有两条,不是需求文档列的五项**(PRD §3.3D,2026-09-18 读码核实):
 *   · 手机号 —— **全库没有这个字段**(玩家表只有 `email` / `telegram`);
 *   · 独立设备指纹 —— 不存在。`risk.shareKey(ip, ua, matchUa)` 把 UA 与 IP **拼成一个键**,
 *     设备脱不开 IP,所以它们是**同一条边**(`ipDevice`),不是两维。
 * 把配不出来的维度摆在界面上,运营会以为自己防住了。
 */
export const IDENTITY_SIGNALS = ['withdrawAddress', 'ipDevice'] as const;
export type IdentitySignal = (typeof IDENTITY_SIGNALS)[number];

/**
 * 省略 `identitySignals` 时认哪几条(PRD §3.3D:提现地址默认开、IP 默认关)。
 *
 * 提现地址是**强信号且几乎不误伤**(`risk.ts` 原注释:「比 IP/UA 强得多,后者被
 * VPN/NAT 伪造」);IP 被家庭宽带 / 网吧 / 移动网络共享出口,误伤面很大,
 * 而被误伤的玩家只看到「领不到」——所以它必须是运营**显式勾**上的。
 */
export const DEFAULT_IDENTITY_SIGNALS: readonly IdentitySignal[] = ['withdrawAddress'];

/** spec 里 `limits.perUser` 的那一小块(只取本模块要看的两个键)。 */
export interface PerUserLike {
  scope?: LimitScope;
  identitySignals?: readonly IdentitySignal[];
}

/**
 * 这条规则的限领是不是**按身份**算。
 *
 * **只有这一个判据,四个消费方共用**(选择器 / 事件执行器锁内复检 / 手动发放 / 试算)。
 * 各写一遍 `perUser?.scope === 'identity'` 的形态是某一处漏了 —— 而漏掉的那一处
 * 是**按账号算**,也就是同一个人在那条路径上能多领一次,零报错。
 */
export function usesIdentityScope(perUser: PerUserLike | null | undefined): boolean {
  return perUser?.scope === 'identity';
}

/**
 * 这条规则实际认哪几条关联边。**省略 = `DEFAULT_IDENTITY_SIGNALS`**,不是「一条都不认」——
 * 后者会让「按身份」这一档静默退化成按账号(fail-open 的资金闸)。
 *
 * 非 identity 档返回空数组:它压根不该去查关联(查了就是白付几次数据库往返)。
 */
export function identitySignalsOf(perUser: PerUserLike | null | undefined): readonly IdentitySignal[] {
  if (!usesIdentityScope(perUser)) return [];
  const want = perUser?.identitySignals;
  return want && want.length > 0 ? want : DEFAULT_IDENTITY_SIGNALS;
}

/**
 * 关联边的**稳定标识** —— 同一组边只查一次关联,也用它给多把 advisory 锁分桶。
 * 排序后拼接:`['ipDevice','withdrawAddress']` 与 `['withdrawAddress','ipDevice']`
 * 必须是同一个键,否则同一条规则会按两种写法各查一次关联、各算一份计数。
 */
export function identitySignalsKey(signals: readonly IdentitySignal[]): string {
  return [...new Set(signals)].sort().join('+');
}

/** 拒绝话术里那几条边的人话(运营要看得懂「命中了哪一项」)。 */
export const IDENTITY_SIGNAL_WORD: Readonly<Record<IdentitySignal, string>> = {
  withdrawAddress: '同一个提现地址',
  ipDevice: '同一个 IP / 设备',
};
