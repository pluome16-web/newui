import { fromMinorUnits } from './money';

/**
 * 概览页「平台盈亏 (House P&L)」那张表的**取数口径**。
 *
 * **纯层:无 IO、无 `server-only`** —— 它决定运营看到的是哪几行、每行多少钱,
 * 所以必须能被单测直接跑(纪律 ②ᶜ:决定钱数的函数长在带 `server-only` 的文件里 = 零覆盖且不报错)。
 *
 * 为什么会有这个文件(2026-09-09,T99 盘点 T99-1):
 * 原来 `/platform/page.tsx` 与 `/admin/page.tsx` **各写了一遍一模一样的映射**,
 * 而平台身份的 `tenantFilter` 是 `{}` —— 拿到的是**每个租户各一行** HOUSE 账户,
 * 表却按 `rowKey="currency"` 渲染。三个租户就是三行、**全都写着「USD」**,
 * 金额各不相同而没有任何一列说这行是哪家;React 同时警告「行可能被重复或漏渲染」。
 * 卡片下面那句说明写的是「按币种显示平台盈亏」—— **说明与行为不符**。
 * PO 2026-09-09 拍板:**按币种合计**(而不是加一列「租户」)。
 */

/** 只要 `Account` 里这三样,所以单测不用造 Prisma 行。 */
export interface HouseAccountLike {
  currency: string;
  balance: bigint;
  updatedAt: Date;
}

export interface HouseRow {
  currency: string;
  /** 已格式化的金额字符串 —— BigInt 过不了 RSC 边界,服务端就得转好。 */
  balance: string;
  positive: boolean;
}

/**
 * 按币种合计。
 *
 * 三条口径:
 * ① **合计在 BigInt 上做**,加完才 `fromMinorUnits` —— 先转字符串再相加就是浮点那条铁律的另一种犯法;
 * ② **不同币种绝不相加**(同币种才共享 decimals);
 * ③ **按币种名排序**,行序不随数据库返回顺序漂 —— 否则刷新一下两行会换位置。
 */
export function houseRows(accounts: readonly HouseAccountLike[]): HouseRow[] {
  const byCurrency = new Map<string, bigint>();
  for (const a of accounts) {
    byCurrency.set(a.currency, (byCurrency.get(a.currency) ?? 0n) + a.balance);
  }
  return [...byCurrency.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, sum]) => ({
      currency,
      balance: fromMinorUnits(sum, currency),
      positive: sum >= 0n,
    }));
}

/**
 * 这些数字的「截至」时刻(批三 v2:无主账户余额由汇总任务 5 分钟一刷,不是实时值)。
 *
 * **取最旧的那一行,不是最新的。** 合计只和它最不新鲜的那个加数一样新 ——
 * 取最新会把「其中一家 9 分钟没刷了」说成「1 分钟前的数」。
 * 租户侧每币种通常只有一行,最新与最旧同值,所以这条实际只改变平台侧。
 */
export function houseAsOf(accounts: readonly HouseAccountLike[]): string | null {
  if (accounts.length === 0) return null;
  return accounts
    .reduce((m, a) => (a.updatedAt < m ? a.updatedAt : m), accounts[0].updatedAt)
    .toISOString();
}
