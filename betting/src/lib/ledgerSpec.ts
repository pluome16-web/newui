/**
 * 记账前置校验的**纯口径层**。无 IO、无 `server-only`,所以单测能直接喂数据跑。
 *
 * ── 为什么要单独一层(先例:`fundsMath.ts` / `secretBoxSpec.ts` / `secretHealthSpec.ts`)──
 * 这几条判定长在 `ledger.ts` 里,而那个文件顶部有 `import 'server-only'` ——
 * 在 `tsx --test` 下 import 它会让**整个测试文件中止**。判定留在那边 = 只能 grep 源码,
 * 而 grep 证明不了谓词此刻会返回什么(纪律 ②ˣ)。
 *
 * 这一层只回答「这笔凭证能不能记」,不碰数据库、不认识 Prisma。
 */

/** 一条分录落在哪个账户上 —— 只要校验用得到的那三个字段。 */
export interface JournalAccount {
  id: string;
  tenantId: string;
  currency: string;
}

export interface JournalLeg {
  account: JournalAccount;
  amount: bigint;
}

/**
 * 记账前的四道闸,**按从便宜到贵的顺序**。返回 `null` = 可以记;
 * 返回字符串 = 不能记,字符串就是给人看的原因。
 *
 * 四条各自守什么:
 * ① **借贷相抵** —— 账本的根本不变量。不相抵就是凭空造钱或凭空销毁。
 * ② **至少两条腿** —— 一条腿的"凭证"没有对手方,等于单分录。
 * ③ **不跨租户** —— 2026-09-01 盘点查出的洞:此前只把 tenantId 写进凭证、
 *    从不检查账户。隔离全靠调用方纪律,而跨租户凭证**合计仍为零、审计全绿**。
 * ④ **不跨币种** —— `USD −100 / BTC +100` 合计也是零,而那不是一笔平的账。
 *    今天全仓单币种所以拦不到任何东西;它守的是接第二种计价货币的那一天。
 */
export function journalRejection(
  tenantId: string,
  postings: readonly JournalLeg[],
): string | null {
  if (postings.length < 2) return 'Journal entry needs at least two postings';

  const sum = postings.reduce((acc, p) => acc + p.amount, 0n);
  if (sum !== 0n) return 'Journal entry is not balanced (postings must sum to 0)';

  const foreign = postings.find((p) => p.account.tenantId !== tenantId);
  if (foreign) {
    return `Journal entry crosses tenants: account ${foreign.account.id} belongs to `
      + `${foreign.account.tenantId} but the entry is for ${tenantId}`;
  }

  const cur = postings[0].account.currency;
  const mixed = postings.find((p) => p.account.currency !== cur);
  if (mixed) {
    return `Journal entry mixes currencies: ${cur} and ${mixed.account.currency} `
      + '— "sums to 0" is meaningless across currencies';
  }

  return null;
}

/**
 * 更新余额前把分录**按账户 id 排序**。
 *
 * 同一组行只要所有事务都按同一顺序加锁,ABBA 死锁在结构上就不可能发生 ——
 * 而全仓凭证的 postings 顺序是混的(2026-08-25 实测:`[house,user]` 9 处、
 * `[user,house]` 4 处、`[ext,user]` 6 处、`[user,ext]` 2 处)。
 * 排序只影响加锁次序,不影响记账结果(分录已整体写入)。
 */
export function lockOrder<T extends JournalLeg>(postings: readonly T[]): T[] {
  return [...postings].sort((a, b) => (
    a.account.id < b.account.id ? -1 : a.account.id > b.account.id ? 1 : 0
  ));
}
