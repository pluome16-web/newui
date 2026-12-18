/**
 * 三方流水 `ProviderTransaction.type` 的**净额口径**(纯模块:无 IO、无 prisma、无 `server-only`)。
 *
 * ── 为什么单独一个文件 ──────────────────────────────────────────────────────
 * 净额类消费方**有六处**,而它们全都顶着 `import 'server-only'` —— 测试文件 import 它们会
 * 整个中止(纪律 ②ᶜ),口径留在各自文件里就等于零单测。更要命的是那六处各写了一遍
 * `type === 'BET' ? … : …`:2026-09-06 给 EliteHubz 加 `WINBACK` / `ADJUST` 两个字面值时,
 * **六处一处都没认出来** —— 收回派彩之后玩家其实没拿到那笔钱,而全站仍按全额 `WIN` 在算,
 * 方向一律是**少发给玩家 / 少发给推广人**,且零报错。
 *
 * 所以口径在这里**只登记一次**,六个消费方(含两个裸 SQL 的)都从它派生。
 *
 * ── 两个桶,不是一个净数 ────────────────────────────────────────────────────
 * 消费方要的东西不一样(有的要净亏、有的要「下注额」与「派彩额」两个数分别喂返佣),
 * 所以口径给的是**两个桶**,净数由桶算出来:
 *
 *   stake  「玩家押出去的钱」  = Σ BET − Σ REFUND   (REFUND 是退还本金,这一注不算数了)
 *   payout 「玩家净收到的钱」  = Σ WIN − Σ WINBACK + Σ CREDIT − Σ ADJUST
 *                              (WINBACK 收回派彩;CREDIT 对方直接加钱;ADJUST 对方直接扣钱)
 *   净得 = payout − stake      净亏 = stake − payout
 *
 * **`WINBACK` 不能并进 `REFUND`**:REFUND 从**押注侧**减、WINBACK 从**派彩侧**减,
 * 并进去会把下注额减没(EliteHubz 那边的写侧注释同款说明)。
 *
 * ── `CREDIT` 与 `ADJUST`:对方直接改余额的两个方向,都进 `payout` ──────────────
 * 两者都是「对方不经下注直接动玩家的钱」,而**方向由字面值本身承担**(写侧
 * `elitehubz/wallet.ts:1198` = `type: isCredit ? EH_UNANCHORED_ROW_TYPE : 'ADJUST'`,
 * 而 `EH_UNANCHORED_ROW_TYPE = 'CREDIT'`):
 * · `CREDIT` = 对方**加钱**(`/wallet` Type 16 · `/promowin` 正数 · `/refund` Type 8 正数
 *   三条通道共用它)—— 玩家净得了这笔钱,与派彩同侧,`payout` `+`;
 * · `ADJUST` = 对方**扣钱**(`/wallet` Type 15 · `/promowin` 负数 · `/refund` Type 8 负数)——
 *   玩家净得的钱少了这么多,同样是派彩侧,符号 `−`。
 *
 * 口径 `净亏 = stake − payout`,所以扣款让 `payout` 变小、`netLoss` 变大 ——
 * 玩家该拿的亏损返现随之变多。**这正是要的方向**(对方真扣了他的钱)。
 *
 * ⚠️ **两个都进 `payout`,不进 `stake`** —— 它们**不是一笔注**。进 `stake` 会让
 * 打码 / 返水 / VIP 经验 / 营业额把它当成投注额,那是凭空造出来的营业额。
 * 那一类消费方全都按 `type: 'BET'` 过滤,天然不认它们,无需改动(T07 已逐处数过)。
 *
 * ── 【勘误 2026-09-06,T21】`ADJUST` 曾经是 `bucket:'none' / sign:0n`,理由**过期了** ─
 * 原来那行的理由写的是「方向存不进行里(金额恒为正),故不进净额口径」——
 * 那句话**在 T20(`2c737eb`)落地的那一刻是对的**:当时只有退款族在写 `ADJUST`,
 * 正负两向共用同一个字面值,而金额列恒为正(schema 既有不变量「方向由 type 承担」),
 * 一行 `ADJUST` 到底是加钱还是扣钱确实只有它挂的那张凭证知道。
 *
 * **T07(`82d5c33`,晚于 T20)把它变成了不对的**:T07 让加钱那一向改落 `CREDIT`,
 * 于是 `ADJUST` 只剩扣钱一个方向,符号完全确定 —— 而没有人回头看这一行的理由还成不成立。
 * 后果是对方每扣玩家一笔,玩家的净亏就被算小一次(**亏损返现少发**、战绩显示得比实际多)。
 *
 * ⚠️ **给下一个加字面值的人**:新增一个值不只是「在下面加一行」——
 * 还要回头把**已有各行的理由**逐条重读一遍,问一句「它凭什么成立的那个前提,
 * 是不是被我这次的改动拿掉了?」。这次拿掉的前提是「两个方向共用一个字面值」。
 */

export type ProviderTxnType = 'BET' | 'WIN' | 'REFUND' | 'WINBACK' | 'ADJUST' | 'CREDIT';

/** 这一行进哪个桶。`none` = 不参与净额计算。 */
export type ProviderTxnBucket = 'stake' | 'payout' | 'none';

export interface ProviderTxnKind {
  type: ProviderTxnType;
  bucket: ProviderTxnBucket;
  /** 该行金额(库里恒为正)进入所属桶时的符号;`none` 恒 0。 */
  sign: -1n | 0n | 1n;
  /** 人话:这一行代表玩家身上发生了什么 */
  why: string;
}

/**
 * **`ProviderTransaction.type` 取值集合的唯一定义。**
 *
 * 新增一个字面值 = 在这里加一行,六个消费方当场全都认得。
 * 漏登记的话 `test/providerTxnNet.test.ts` 的「写侧每个值都已登记」会红 ——
 * 那条扫的是各家钱包写行时用的字面值,不是某个字符串出现过(纪律 ②ˣ)。
 */
export const PROVIDER_TXN_TYPES: readonly ProviderTxnKind[] = [
  { type: 'BET', bucket: 'stake', sign: 1n, why: '玩家押出去的钱' },
  { type: 'REFUND', bucket: 'stake', sign: -1n, why: '退还本金 —— 这一注不算数了,从押注侧减掉' },
  { type: 'WIN', bucket: 'payout', sign: 1n, why: '派给玩家的彩金' },
  { type: 'WINBACK', bucket: 'payout', sign: -1n, why: '收回已派出的彩金 —— 玩家其实没拿到,从派彩侧减掉' },
  { type: 'ADJUST', bucket: 'payout', sign: -1n, why: '对方直接扣钱(加钱那一向记 CREDIT,所以这里恒为扣款)—— 玩家净得的少了这么多,从派彩侧减掉' },
  { type: 'CREDIT', bucket: 'payout', sign: 1n, why: '无前置下注的入账(Credit / PromoWin 正数 / Adjust 正数)—— 玩家净得了这笔钱' },
];

const KIND_OF = new Map<string, ProviderTxnKind>(PROVIDER_TXN_TYPES.map((k) => [k.type, k]));

/** 某个桶收哪几个字面值(带符号)。SQL 与内存两侧都由它派生。 */
export function typesInBucket(bucket: ProviderTxnBucket): readonly ProviderTxnKind[] {
  return PROVIDER_TXN_TYPES.filter((k) => k.bucket === bucket);
}

/**
 * 参与净额计算的字面值 —— 直接喂 Prisma 的 `where: { type: { in: … } }`。
 *
 * 消费方**只查这几个值**,所以将来出现一个没登记的字面值时,行为与今天一致(不计入),
 * 而不是在玩家页上抛异常。「没登记」这件事由守卫在测试期红,不在生产期红。
 */
export const NET_TXN_TYPES: readonly string[] = PROVIDER_TXN_TYPES
  .filter((k) => k.bucket !== 'none')
  .map((k) => k.type);

/** 一行(或一组同 type 的合计)记进所属桶时的符号;未登记的值 → 0(不计入)。 */
export function bucketSignOf(type: string): { bucket: ProviderTxnBucket; sign: -1n | 0n | 1n } {
  const k = KIND_OF.get(type);
  return k ? { bucket: k.bucket, sign: k.sign } : { bucket: 'none', sign: 0n };
}

/**
 * **退款族「腿」的冲抵方向**:一行回指原交易(`referenceTxRef` 非空)时,它把原交易的「已冲抵额」往哪边推
 * (2026-09-15,战役「三方游戏修复」T01 · 契约对照 K-01 从 `elitehubz/wallet.ts#ehLockRound` 原样搬来)。
 *
 * · `REFUND` / `WINBACK` → `+1`:冲掉原行(退本金 / 收回派彩;人工作废写的也是 `REFUND`);
 * · 其余回指行(`BET` / `WIN` 重开局写回、`ADJUST` 调整腿)→ `-1`:把冲抵反过来。
 *
 * **与上面的净额桶刻意不同**:`ADJUST` 在净额里是「派彩侧减掉」(−1),作为回指腿却是「反冲」(−1 的方向相反)。
 * 这是两个问题 —— 净额问「玩家净得多少」,腿问「原交易还剩多少没被冲掉」—— 所以是两个原语,不许合并成
 * 「用 bucketSignOf 取反」:那样 `ADJUST` 腿会从反冲变成冲抵,退款族的判定就漂了。
 * 放在这里而不是各消费方,是为了「字面值怎么解读」只有这一个文件(值集合守卫扫的就是这个)。
 */
export function refundLegOffsetSign(type: string): 1n | -1n {
  return isOffsetLegType(type) ? 1n : -1n;
}

/** 这一行是不是「冲抵腿」(退本金 / 收回派彩)。 */
export function isOffsetLegType(type: string): boolean {
  return type === 'REFUND' || type === 'WINBACK';
}

/** 按 type 聚过的合计(`groupBy(['type'])` 的形状);同一个 type 出现多次会累加。 */
export interface ProviderTxnSum {
  type: string;
  amountCents: bigint;
}

export interface ProviderTxnBuckets {
  /** 玩家押出去的钱 = Σ BET − Σ REFUND */
  stakeCents: bigint;
  /** 玩家净收到的钱 = Σ WIN − Σ WINBACK + Σ CREDIT − Σ ADJUST */
  payoutCents: bigint;
}

/** 把按 type 聚过的合计折成两个桶。**六个消费方的唯一入口。** */
export function bucketsOf(sums: readonly ProviderTxnSum[]): ProviderTxnBuckets {
  let stakeCents = 0n;
  let payoutCents = 0n;
  for (const s of sums) {
    const { bucket, sign } = bucketSignOf(s.type);
    if (bucket === 'stake') stakeCents += sign * s.amountCents;
    else if (bucket === 'payout') payoutCents += sign * s.amountCents;
  }
  return { stakeCents, payoutCents };
}

/** 玩家净得(赢多少)。 */
export function playerNetCents(b: ProviderTxnBuckets): bigint {
  return b.payoutCents - b.stakeCents;
}

/** 玩家净亏(输多少)—— 亏损返现的口径。 */
export function playerNetLossCents(b: ProviderTxnBuckets): bigint {
  return b.stakeCents - b.payoutCents;
}

/**
 * 喂返佣的「下注额」:净押注,**夹到 0**。
 *
 * 全额回滚后净押注是 0,不该出现负的下注额 —— 负值会让净亏反号,给推广人发出本不该发的佣金
 * (2026-08-07 收口时的原判,口径搬进本层时一并保留)。
 */
export function stakeForCommissionCents(b: ProviderTxnBuckets): bigint {
  return b.stakeCents > 0n ? b.stakeCents : 0n;
}

/**
 * 裸 SQL 侧的同一口径:某一行在某个桶里的**带符号金额**。
 *
 * 聚合(`SUM(...)`)与相关子查询两种写法都能用同一个片段,所以只需要这一个原语。
 * 片段完全由 `PROVIDER_TXN_TYPES` 生成 —— 改登记表,两个裸 SQL 消费方跟着改;
 * 手抄一份必然漂(纪律:可推导事实不许手写)。
 *
 * `alias` 只接受本仓库自己写的表别名,不接受任何外部输入。
 */
export function sqlSignedAmount(alias: string, bucket: 'stake' | 'payout'): string {
  if (!/^[a-z][a-z0-9_]*$/.test(alias)) throw new Error(`sqlSignedAmount: 非法表别名 ${alias}`);
  const arms = typesInBucket(bucket).map(
    (k) => `WHEN ${alias}."type" = '${k.type}' THEN ${k.sign < 0n ? '-' : ''}${alias}."amount"`,
  );
  return `(CASE ${arms.join(' ')} ELSE 0 END)`;
}
