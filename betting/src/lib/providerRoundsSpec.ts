/**
 * **三方流水 → 一局一行的折叠口径(纯模块:无 IO、无 `server-only`)。**
 *
 * 后台三方局列表的旧查询函数(`providerGames.ts` 的 `listProviderRounds`,2026-09-18 因零调用方删除)原来把这段循环写在查询函数体里,而那个文件顶着
 * prisma —— 于是「两个玩家同号的局会不会并成一行」这件事一条行为断言都没有,只能 grep 源码
 * (纪律 ②ˣ:grep 能证明符号出现过,证明不了它此刻指的是什么)。抽出来之后
 * `test/providerRounds.test.ts` 喂真实形状的流水行进去跑。
 *
 * 分组键在 `providerCapabilities.providerRoundKey`(与写侧的复合键口径同一处)。
 */
import { providerRoundKey, type ProviderRoundKeyInput } from './providerCapabilities';
import { bucketSignOf } from './providerTxnNet';

/** `ProviderTransaction` 里折叠时会读到的那几列(形状与 Prisma 行一致,少传就编译不过)。 */
export interface ProviderTxnLike extends ProviderRoundKeyInput {
  type: string; // 取值集合见 `providerTxnNet.PROVIDER_TXN_TYPES`
  amount: bigint;
  currency: string;
  journalEntryId: string | null;
  createdAt: Date;
}

export interface ProviderRoundGroup {
  /** 行键(`providerRoundKey`),同玩家同游戏同局号才相等。 */
  key: string;
  /** 局号(`roundRef ?? txRef`),给页面展示与对供应商侧单号用 —— **不是**行键。 */
  id: string;
  userId: string;
  provider: string;
  gameCode: string | null;
  currency: string;
  bet: bigint;
  payout: bigint;
  refunded: boolean;
  createdAt: Date;
  betJournalId: string | null;
}

/**
 * 把逐笔流水折叠成局,按最后一笔时间倒序取前 `limit` 局。
 * 输入顺序不影响结果:同一局的金额是累加的,`createdAt` 取该局最晚的一笔。
 */
export function groupProviderRounds(txns: readonly ProviderTxnLike[], limit: number): ProviderRoundGroup[] {
  const groups = new Map<string, ProviderRoundGroup>();
  for (const t of txns) {
    const key = providerRoundKey(t);
    let g = groups.get(key);
    if (!g) {
      g = {
        key, id: t.roundRef ?? t.txRef, userId: t.userId, provider: t.provider, gameCode: t.gameCode,
        currency: t.currency, bet: 0n, payout: 0n, refunded: false, createdAt: t.createdAt, betJournalId: null,
      };
      groups.set(key, g);
    }
    // 桶与符号来自 `providerTxnNet`(全站净额口径的唯一定义):
    // 退还本金(REFUND)与收回派彩(WINBACK)都是「玩家没真的拿到/没真的押出」,
    // 分别从押注侧与派彩侧减掉。此处把两侧都并进 `payout − bet` 这一个净数里展示,
    // 所以 REFUND 记成 `payout +`(等价于 `bet −`),WINBACK 记成 `payout −`。
    const { bucket, sign } = bucketSignOf(t.type);
    if (t.type === 'BET') { g.bet += t.amount; if (t.journalEntryId) g.betJournalId = t.journalEntryId; }
    else if (bucket === 'payout') { g.payout += sign * t.amount; }
    else if (bucket === 'stake') { g.refunded = true; g.payout -= sign * t.amount; }
    if (t.createdAt > g.createdAt) g.createdAt = t.createdAt;
  }
  return [...groups.values()]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit);
}
