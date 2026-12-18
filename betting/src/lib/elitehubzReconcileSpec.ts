// EliteHubz 勾对的**口径层**(纯模块:无 IO、无 `server-only` —— 单测直接喂数据跑,纪律 ②ᶜ)。
//
// 这里只有三样东西,但它们决定了整个勾对对不对得上:
//  ① 对方的原始交易号 → 我方 `txRef` 的**拼法**;
//  ② 我方一行 → 局键;
//  ③ 对方一行 → 局键。
// 取数与落库在 `elitehubzReconcile.ts`(那一层带 `server-only`,测试文件 import 它会整个中止)。

import { eventRoundRef, gameExtOf } from './providerCapabilities';

/**
 * **写字面量,不 import `providerGames.ts` 的 `ELITEHUBZ_PROVIDER`** —— 那个文件顶部是
 * `server-only` + prisma,引进来本层就再也进不了单测(测试文件 import 它会整个中止,
 * 覆盖为零而汇总看不出来)。与 `providerCapabilities.ts` 里那张表的键同一个先例;
 * 两处必须相等,`test/providerReconcile.test.ts` 逐字钉着。
 */
const ELITEHUBZ_PROVIDER = 'elitehubz';

/** 对方 Type 表里的「下注」。与 `elitehubz/wallet.ts` 的 `ehDeduct` 只收 Type 1 同源。 */
export const EH_BET_TYPE = 1;

/**
 * 对方 `GameCode` 的**厂商段**(`JILI_SuperAce` → `JILI`)。
 *
 * 与 `integrations/elitehubz/spec.ts` 的 `ehVendorOf` 同一口径,**这里重写一遍**是有意的:
 * 那个文件顶部 `import crypto from 'node:crypto'`,而本层要能被任何地方 import。
 * 两处的行为由 `test/providerReconcile.test.ts` 逐字钉着(喂同样的码,两个函数必须同值)。
 */
export function ehVendorSegment(gameCode: string): string | null {
  const i = gameCode.indexOf('_');
  return i > 0 && i < gameCode.length - 1 ? gameCode.slice(0, i) : null;
}

/**
 * **平台游戏码(带前缀,如 `eh:JILI_SuperAce`)→ 厂牌段**(2026-09-15,T06)。
 *
 * 剥掉平台前缀再取厂牌段——与 `pendingRoundsSpec.ts` 悬单折叠处「三个消费方一次到位、
 * 切法单源」的那条表达式**逐字相同**(`ehVendorSegment((gameCode ?? '').replace(/^[^:]*:/, ''))`)。
 * T06 的补计判定与缺口面板都用它,不再各写一遍——各写一遍的形态是「同一款游戏在两个地方
 * 算出不同的厂牌」,而两边代码单看都对。
 *
 * 对 cryptogame 的码(无 `_` 分隔的厂牌段)天然返回 `null`——那家没有厂牌这一层。
 */
export function vendorSegmentOfPlatformCode(platformGameCode: string | null | undefined): string | null {
  return ehVendorSegment((platformGameCode ?? '').replace(/^[^:]*:/, ''));
}

/**
 * **对方给的原始交易号 → 我方 `ProviderTransaction.txRef`。**
 *
 * 这是本单最容易做错的一处:第二份账里存的是对方的**原始**交易号(`tx-abc`),
 * 而我方的 `txRef` 是**拼过的超集** `{厂商码}:{局号}:{交易号}:{Type}`
 * (`elitehubz/wallet.ts` 的私有函数 `ehTxRef`,幂等锚口径,不可逆)。
 * 直接 `betTxnId === txRef` 会得到**全部对不上**,而它不报错 ——
 * 表现只是「勾对说两张表连不起来」,看起来像对方的问题。
 *
 * 厂商码取不到时回落 `'EH'` —— **与写侧逐字一致**(写侧:`ehVendorOf(gameCode) ?? 'EH'`)。
 * 回落值写错的后果同样是静默的:那一类局永远连不上。
 *
 * null = 对方这一局一笔带交易号的交易都没给(拉取那条任务已单独报 `missingBetTxn`)。
 */
export function ehExpectedBetTxRef(gameCode: string, orderId: string, betTxnId: string): string | null {
  if (!betTxnId) return null;
  return `${ehVendorSegment(gameCode) ?? 'EH'}:${orderId}:${betTxnId}:${EH_BET_TYPE}`;
}

// ── BetNSettle(对方文档 v1.20.2 §2.18,Type 19;2026-09-15 战役「三方游戏修复」T07 · 契约对照 K-02)──
//
// 对方一次回调同时下注与派彩,我方落**两行**:一行 BET、一行 WIN,共用同一个对方交易号。
// 两行的锚**拼法只在这里定义一次**,钱包写侧与勾对推算侧都从这里取。

/** 对方 Type 表里的「BetNSettle」(交易类型附录 `BetNSettle | 19`)。 */
export const EH_BETNSETTLE_TYPE = 19;

/**
 * 这一笔 `txRef` 是不是 BetNSettle 落的行(规范锚 `{厂商}:{局号}:{交易号}:19` 以 `:19` 结尾,
 * 派彩行是规范锚再加 `#win`,同样以 `:19#win` 结尾)。**2026-09-15,T06** 补计判定用它排除
 * BetNSettle 局(D-261:一次回调即结算,永不悬着,不该进待补计)。
 *
 * 判据只看 txRef 的这一段,不查 `EH_BETNSETTLE_WIN_SUFFIX` 之外的第二种形状 ——
 * 两个写侧(`ehTxRef` 的规范锚、`ehBetNSettleWinTxRef` 的派彩锚)都在这段前缀里带着 `:19`,
 * `endsWith` 对两种形态都成立。
 */
export function isBetNSettleTxRef(txRef: string): boolean {
  return txRef.includes(`:${EH_BETNSETTLE_TYPE}`) && /:19(#win)?$/.test(txRef);
}

/**
 * BetNSettle 派彩那一行的锚后缀。下注那一行拿**规范锚** `{厂商}:{局号}:{交易号}:19`(防重复查的就是它 ——
 * 派彩为 0 时不落派彩行,下注行永远在);派彩那一行 = 规范锚 + 这个后缀。
 *
 * 三条硬约束,改后缀之前逐条过:
 * ① **两行不撞**:`@@unique([provider, txRef])` 是跨玩家的全局唯一约束;
 * ② **不许带冒号**:退款族按「锚的倒数第二段 = 交易号」反解原交易(`ehRefundSpec.resolveOriginalTxRef`),
 *    后缀接在 Type 段上、不新开一段,收回派彩(Type 17)才能按交易号找到这一行;
 * ③ **与既有 `#n` 腿后缀同一个形状**(一次回调落多行时,第 0 行拿规范锚、其余带 `#` 后缀),
 *    但用单词而不是数字 —— `#1` 在退款族里的意思是「冲抵腿」,这一行是**原始**派彩,不回指任何行。
 */
export const EH_BETNSETTLE_WIN_SUFFIX = '#win';

/** BetNSettle 派彩行的锚(由下注行的规范锚派生)。 */
export function ehBetNSettleWinTxRef(betTxRef: string): string {
  return `${betTxRef}${EH_BETNSETTLE_WIN_SUFFIX}`;
}

/**
 * **对方注单 → 我方下注行锚的全部候选**:普通下注(Type 1)在前,BetNSettle(Type 19)在后。
 *
 * 为什么是两个候选而不是按对方注单里的交易类型挑一个:第二份账(`ProviderBetOrder`)**不存交易类型**
 * (本单不改 schema),而且对方文档没有 BetNSettle 局的注单样例 —— 是一条 `BetNSettle` 交易记录还是
 * 拆成下注 + 派彩两条,说不清。两种形状下我方映射取出来的下注交易号是同一个(`mapEhRounds` 取局内首笔
 * 带交易号的交易),所以候选只差 Type 段。
 */
export function ehExpectedBetTxRefCandidates(gameCode: string, orderId: string, betTxnId: string): string[] {
  const type1 = ehExpectedBetTxRef(gameCode, orderId, betTxnId);
  if (!type1) return [];
  return [type1, `${ehVendorSegment(gameCode) ?? 'EH'}:${orderId}:${betTxnId}:${EH_BETNSETTLE_TYPE}`];
}

/**
 * 候选里挑**我方这一局真的落了的那个**;都没落 → 回普通下注那一种(与改动之前逐字一致,
 * 于是「锚点连不上」这条信号对普通下注局一个字节都不变)。没有候选 → null。
 *
 * 为什么不会把连不上的局判成连上:两个候选的厂商、局号、交易号三段完全相同,只差 Type 段;
 * 我方这一局里要真有一行等于其中一个,才算连上。
 */
export function ehPickExpectedBetTxRef(candidates: readonly string[], ourBetTxRefs: readonly string[]): string | null {
  if (candidates.length === 0) return null;
  return candidates.find((c) => ourBetTxRefs.includes(c)) ?? candidates[0];
}

/**
 * 我方一行 → 局键。
 *
 * EliteHubz 的局号唯一性范围**对方未答**,按会撞号处理(`providerCapabilities.compositeRoundRef`),
 * 所以键是 `{游戏码}:{局号}`。我方存的是**平台码** `eh:JILI_X`,要削掉前缀 ——
 * **别在这里写 `slice(3)`**:前缀长度长在 `PROVIDER_CAPS` 那张表上,手抄一份必然漂。
 */
export function ehOurRoundKey(gameCode: string | null, roundRef: string): string {
  const ext = gameCode ? gameExtOf(ELITEHUBZ_PROVIDER, gameCode) : '';
  return eventRoundRef(ELITEHUBZ_PROVIDER, ext, roundRef);
}

/** 对方一行 → 局键。对方给的 `GameCode` **就是** ext(没有我方的 `eh:` 前缀)。 */
export function ehTheirRoundKey(gameCode: string, orderId: string): string {
  return eventRoundRef(ELITEHUBZ_PROVIDER, gameCode, orderId);
}
