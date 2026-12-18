import { KIND_REGISTRY, kindSelfHealable, isRegisteredKind, type ReconExceptionKind } from './reconExceptionSpec';
import { D05_RECHECK_DEDUPE_PREFIX } from './fiatReconSpec';
import { SUPPORT_CLAIM_DEDUPE_PREFIX } from './reconExceptionSupportClaimSpec';

/**
 * 对账差错台 · 系统自愈判定纯层(T37,战役「对账优化」)。无 IO、不带 `server-only` ——
 * 服务层 `reconExceptionEscalate.ts` 的 `selfHealOpenExceptions` 回查事实之后,把结果交给
 * 这里的 {@link selfHealVerdict} 判定,自己不重判一遍。PRD `docs/prd/2026-09-22-reconciliation-system.md`
 * §4.3「待到账 ✅ 可自愈」· §4.2「系统:重核变一致(仅可自愈细类)」,台账 D-462 / D-467。
 *
 * **判据表只从 `kindSelfHealable`(`reconExceptionSpec.ts` 的 `KIND_REGISTRY` 登记表)派生
 * 可自愈集合,不另写一份细类白名单**(D-462):`selfHealVerdict` 第一步就是查这张登记表,
 * `selfHealable: false` 的细类一律 `no_resolver`,不管下面的判据表里有没有写着它。
 *
 * T8a 第③段加了两个:D01(加密充值勾对)的 `ours_missing` / `theirs_missing`;T15 第②段加了
 * `recon_unbalanced`(调节表重算平了即自愈,D-503);T19b 加了 `player_claim_unverified`
 * (**只认客服代建单**,按去重键前缀放行,D-503「谁建单谁补自愈判据」)。其余
 * `selfHealable: true` 的细类(`status_diff` 的 D01,
 * 以及 `ours_missing`/`theirs_missing` 在 D01 以外的维度)目前没有判据,落在下面判据表的
 * `default` 分支或维度闸,同样 `no_resolver`。
 *
 * ── 维度闸:`ours_missing`/`theirs_missing` 只在 D01 有判据(T8a 第③段)────────────
 * 这两个细类**不止 D01 一个维度在用**:`ours_missing` 还被 D05(SGPay 存量补建,
 * `reconStockBackfill.ts`)建单;`theirs_missing` 还被 D03(归集验真 MISMATCH,`sweepVerify.ts`)
 * 建单。这一版加的判据(见下面 `oursMissingVerdict`/`theirsMissingVerdict`)是**专门为 D01
 * 写的**(事实形状是"链上点查""D20 账本闭合"这些 D01 特有的概念),不能不加区分地套到
 * D05/D03 头上去 —— 那两个维度的"缺失"含义完全不同,套用会**错愈**(比不愈更糟)。
 * 所以判据不做成"只要细类可自愈就调用"的白名单,而是扩成**黑名单**(见下方
 * `NEVER_SELF_HEAL_DIMENSIONS`):把这两个细类目前**没有判据**的维度全部显式列出来
 * (`ours_missing` 的 D05,`theirs_missing` 的 D02/D03/D05),只留 D01 能穿过。
 * **`dimension` 未传时按"未知"处理、一律挡住**(fail-closed)—— 只有 `awaiting_credit`
 * 不在这张黑名单里,不受这条影响,行为与之前完全一样。
 */

export type SelfHealVerdict =
  | { verdict: 'heal' }
  | { verdict: 'blocked'; reason: string }
  | { verdict: 'not_yet' }
  | { verdict: 'no_resolver' };

/**
 * D03 的 `theirs_missing`(归集验真 MISMATCH,T35)**不许自愈**:验真判定是终态——链上核不到
 * 就是核不到,不存在"重核一次就变一致"这件事(与 `awaiting_credit` 那种"订单还没入账,等一等
 * 会自然变对"完全不同)。这条登记的意义是**把这件事钉成机器判据**:给 `theirs_missing`
 * 加判据时,必须先查这张表、按维度排除 D03,不能整个细类一起放开(任务卡第②段第3条)——
 * T8a 第③段真的给 `theirs_missing` 加了 D01 判据时,D03 这一档**继续**待在这张表里,
 * 没有被"顺手放开"(证伪见 E2E:去掉这一条,D03 的单子会被 D01 判据错误地判定)。
 *
 * `ours_missing` 的 `D05` 是同一条纪律的另一档:目前没有判据,同样显式列出、不留缺口。
 *
 * **T8b 补(D-521 指挥官定):`theirs_missing` 的 `D02` 从这张黑名单摘掉**——D02(加密出款
 * 正向核对)现在有了自己专属的判据 {@link payoutTheirsMissingVerdict}(事实形状是"提现单 +
 * 出款哈希点查",与 D01 的 {@link theirsMissingVerdict}"充值订单 + 点查"不同,**不许**把 D02
 * 塞进 D01 那个判据——见下面 `selfHealVerdict` 分派处按 `dimension` 选函数,不是只按 `kind`)。
 * **`D03`/`D05` 原样留在黑名单**:D03 的 `theirs_missing`(T35 归集验真 MISMATCH)是终态判断,
 * 不存在"重核一次就变一致"这件事,`selfHealable` 判据字符串 `theirs_missing` 相同不代表
 * D02/D03/D05 三个维度的"缺失"含义一样——证伪见 E2E:把 D03 一起摘掉,D03 的自愈断言会红
 * (D-513 第8条明文)。D05 目前没有判据,同样不摘。
 */
export const NEVER_SELF_HEAL_DIMENSIONS: Partial<Record<ReconExceptionKind, readonly string[]>> = {
  ours_missing: ['D05'],
  theirs_missing: ['D03', 'D05'],
  // T10a:`status_diff` 此前只有 D01 / D05 两个维度在登记表里、谁都没建过;D05 复核开始建它,
  // 一并按下面的前缀放行表管住(不给「不知道是谁建的 D05 status_diff」开口子)。
  status_diff: ['D05'],
  // T19b:`player_claim_unverified` 的维度登记是 'ANY',本卡只在 D01(加密)/ D05(法币)建它;
  // 两个维度整格挡住,再按下面的前缀放行只放**客服代建**那一类 —— 没有前缀的(将来别的来源建的)一律挡住。
  player_claim_unverified: ['D01', 'D05'],
};

/**
 * **黑名单维度里按来源(dedupeKey 前缀)单独放行**(T10a,D-521 第8条)。
 *
 * D05 的 `ours_missing` 有两个建单来源,含义不同:
 * · **存量补建**(T36,`reconStockBackfill.ts`,dedupeKey `D05:ours_missing:order:<id>`)——
 *   对象是**已入账**且被标了 `MISMATCH` 的法币单,「对方有我方无」指的是**二次到账**(同一张单对方
 *   又收了一笔、我方只入了一次)。这张单订单是已入账、账本闭合的 —— 拿复核的判据
 *   (「我方后来补入账且三方闭合 → 自愈」)去判它会**当场错愈**,把一笔没处理的二次到账静默关掉。
 * · **逐笔复核**(本卡,`fiatRecon.ts`,dedupeKey `D05:recheck:ours_missing:order:<id>`)——
 *   对象是**失败 / 过期**的单,对方却显示已成功(玩家付了没入账)。
 * 两者 dedupeKey 刻意不同前缀(复核那一类另起 `D05:recheck:`),这里**只放行复核那一类**;
 * 存量补建单与没有 dedupeKey 的调用一律仍按黑名单挡住(fail-closed),**不是整个 D05 一起放开**。
 * `theirs_missing` / `status_diff` 的 D05 只有复核这一个来源,同样只认这个前缀。
 */
export const SELF_HEAL_PREFIX_ALLOWLIST: Partial<Record<ReconExceptionKind, Readonly<Record<string, readonly string[]>>>> = {
  ours_missing: { D05: [D05_RECHECK_DEDUPE_PREFIX] },
  theirs_missing: { D05: [D05_RECHECK_DEDUPE_PREFIX] },
  status_diff: { D05: [D05_RECHECK_DEDUPE_PREFIX] },
  player_claim_unverified: { D01: [SUPPORT_CLAIM_DEDUPE_PREFIX], D05: [SUPPORT_CLAIM_DEDUPE_PREFIX] },
};

/** 系统自愈判据表当前覆盖的全部细类;登记表新增细类的判据时在这里加一个键。 */
export const SELF_HEAL_RESOLVER_KINDS = ['awaiting_credit', 'ours_missing', 'theirs_missing', 'status_diff', 'recon_unbalanced', 'player_claim_unverified'] as const;
export type SelfHealResolverKind = (typeof SELF_HEAL_RESOLVER_KINDS)[number];

/** `KIND_REGISTRY` 里 `selfHealable: true` 的完整细类集合(供服务层的巡检取单条件用)。 */
export const SELF_HEALABLE_KINDS: readonly ReconExceptionKind[] = (
  Object.keys(KIND_REGISTRY) as ReconExceptionKind[]
).filter(kindSelfHealable);

// ── awaiting_credit 的事实形状 ────────────────────────────────────────────────

/** 外部项(流水行)按 `theirsSnapshot.lines`(T5 落库格式)换算出来的美元分,或换算失败的原因。 */
export type SelfHealTheirsCalc =
  | { ok: true; usdCents: bigint }
  | { ok: false; reason: string };

/**
 * `awaiting_credit` 判据要看的事实,由服务层回查订单(带 `tenantId`)与外部项后拼出来 ——
 * 本文件不碰库,只认这个形状。
 *
 * - `orderFound: false`:订单不存在 / 不属于本租户 / 单上没有关联订单,`reason` 给运营看的原因;
 * - `orderStatus: 'CREATED' | 'CONFIRMING'`:还没到入账那一步,不需要外部项事实;
 * - `orderStatus: 'EXPIRED' | 'FAILED' | 'REVERSED'`:其他终态,不需要外部项事实;
 * - `orderStatus: 'CREDITED'`:唯一需要比较金额的分支,`theirs` 是外部项合计经
 *   `manualDepositSpec.fiatCreditUsd` 换算的结果(与 T5 判定、T34 配对同一个函数)。
 */
export type AwaitingCreditFacts =
  | { orderFound: false; reason: string }
  | { orderFound: true; orderStatus: 'CREATED' | 'CONFIRMING' }
  | { orderFound: true; orderStatus: 'EXPIRED' | 'FAILED' | 'REVERSED' }
  | { orderFound: true; orderStatus: 'CREDITED'; creditedUsdCents: bigint; theirs: SelfHealTheirsCalc };

const TERMINAL_STATUS_WORD: Record<'EXPIRED' | 'FAILED' | 'REVERSED', string> = {
  EXPIRED: '已过期', FAILED: '已失败', REVERSED: '已冲正',
};

/**
 * `awaiting_credit` 判据(D-467,指挥官代定,任务卡第②段第2条):
 * - 订单仍未入账(`CREATED` / `CONFIRMING`)→ `not_yet`;
 * - 订单已入账,且我方 `creditedUsdCents` = 外部项金额合计换算出的美元分 → `heal`;
 * - 订单已入账但金额不等 → `blocked`,原因写明两边数;
 * - 订单已不是本租户的 / 查不到 / 外部项流水行查不到 / 币种不同 / 换算失败 → `blocked`,原因可读;
 * - 订单是其他终态(过期、失败、已冲正)→ `blocked`,原因写状态。
 */
function awaitingCreditVerdict(facts: AwaitingCreditFacts): SelfHealVerdict {
  if (!facts.orderFound) return { verdict: 'blocked', reason: facts.reason };
  if (facts.orderStatus === 'CREATED' || facts.orderStatus === 'CONFIRMING') return { verdict: 'not_yet' };
  if (facts.orderStatus !== 'CREDITED') {
    return { verdict: 'blocked', reason: `关联订单当前状态是「${TERMINAL_STATUS_WORD[facts.orderStatus]}」,不是已入账` };
  }
  if (!facts.theirs.ok) return { verdict: 'blocked', reason: facts.theirs.reason };
  if (facts.creditedUsdCents === facts.theirs.usdCents) return { verdict: 'heal' };
  return {
    verdict: 'blocked',
    reason: `订单已入账,但入账金额(我方)与流水(对方)不等:我方 ${facts.creditedUsdCents.toString()} 美分,`
      + `对方 ${facts.theirs.usdCents.toString()} 美分`,
  };
}

// ── D01 `ours_missing`(T8a 第③段):链上有转账、我方当时没有订单 → 后来出现了对应订单
//    且三方闭合(D20)→ 自愈关单。原型场景是"扫链迟到":订单晚于窗口 +2 小时缓冲才建出来,
//    第②段建单时判定"链上有我方无",而事后订单其实是真实存在的。─────────────────────

/**
 * `ours_missing` 判据要看的事实:订单**现在**有没有出现(按 txHash/logIndex 精确查,不模糊),
 * 出现了的话它是什么状态,`CREDITED` 的话账本闭合(D20)对不对得上(`ledgerLinked` 由服务层调
 * `cryptoRecon.ts` 的 `ledgerLinkCheckForOrder` 算出,不在这里重判一遍)。
 */
export type OursMissingFacts =
  | { orderFound: false }
  | { orderFound: true; orderStatus: 'CREATED' | 'CONFIRMING' | 'EXPIRED' | 'FAILED' | 'REVERSED' }
  | { orderFound: true; orderStatus: 'CREDITED'; ledgerLinked: boolean };

/**
 * - 订单还没出现 → `not_yet`(可能是真的没人充值,也可能是还没轮到扫链把它建出来——
 *   两者在这一步分不清,不主动下结论,留给运营看的其它信号:升级通知不受自愈影响照常发);
 * - 订单出现但还没入账(`CREATED`/`CONFIRMING`)→ `not_yet`;
 * - 订单出现且已入账、D20 账本闭合对上了 → `heal`;
 * - 订单出现且已入账,但 D20 还没闭合 → `blocked`(两边还没完全对齐,别急着关);
 * - 订单出现但落到其他终态(过期/失败/已冲正)→ `blocked`(不会再自然变好,需要人)。
 */
function oursMissingVerdict(facts?: OursMissingFacts): SelfHealVerdict {
  if (!facts) return { verdict: 'no_resolver' };
  if (!facts.orderFound) return { verdict: 'not_yet' };
  if (facts.orderStatus === 'CREATED' || facts.orderStatus === 'CONFIRMING') return { verdict: 'not_yet' };
  if (facts.orderStatus !== 'CREDITED') {
    return { verdict: 'blocked', reason: `对应订单已出现,但当前状态是「${TERMINAL_STATUS_WORD[facts.orderStatus]}」,不会再自然入账,需要人工处理` };
  }
  if (facts.ledgerLinked) return { verdict: 'heal' };
  return { verdict: 'blocked', reason: '对应订单已入账,但账本闭合(D20)还没对上,暂不自愈' };
}

// ── D01 `theirs_missing`(T8a 第③段):我方有已入账/待入账的订单,当时链上这一轮窗口没看到
//    → 后来按哈希点查到且金额相等 → 自愈关单。────────────────────────────────────

/** 点查结果的最小事实形状(与 `cryptoReconSpec.ts` 的 `PointQueryVerdict` 同一形状,这里独立
 *  声明一份是为了不让本文件依赖那个专属 D01 IO 层的模块——纯层之间也不该互相依赖细节)。 */
export type PointQueryFactForHeal = { lookupFailed: true } | { found: false } | { found: true; equalAmount: boolean };

export type TheirsMissingFacts =
  | { orderFound: false }
  | { orderFound: true; orderStatus: 'CONFIRMING' | 'EXPIRED' | 'FAILED' | 'REVERSED' }
  | { orderFound: true; orderStatus: 'CREATED' | 'CREDITED'; pointQuery: PointQueryFactForHeal };

/**
 * - 关联订单查不到(不存在 / 不属于本租户)→ `blocked`;
 * - 订单在 `CONFIRMING` → `not_yet`(还在等确认数,不用点查);
 * - 订单落到其他终态(过期/失败/已冲正)→ `blocked`(不会再自然核对上);
 * - 订单是 `CREATED`/`CREDITED` → 按点查结果:查不了 → `not_yet`(下一轮再试,不是没找到);
 *   点到且金额相等 → `heal`;点到但不等,或确实点不到 → `blocked`。
 */
function theirsMissingVerdict(facts?: TheirsMissingFacts): SelfHealVerdict {
  if (!facts) return { verdict: 'no_resolver' };
  if (!facts.orderFound) return { verdict: 'blocked', reason: '关联订单不存在或不属于本租户' };
  // 按 `'pointQuery' in facts` narrow(不是逐个比较 orderStatus 字面量)——两个变体的
  // `orderStatus` 都是"多个字面量的并集",TS 对"多次 `||` 比较后 early return"这种写法
  // 不总能把某个联合成员完全消掉,`in` 对属性是否存在的判断是可靠的窄化写法。
  if (!('pointQuery' in facts)) {
    if (facts.orderStatus === 'CONFIRMING') return { verdict: 'not_yet' };
    return { verdict: 'blocked', reason: `关联订单当前状态是「${TERMINAL_STATUS_WORD[facts.orderStatus]}」,不会再自然核对上,需要人工处理` };
  }
  const pq = facts.pointQuery;
  if ('lookupFailed' in pq) return { verdict: 'not_yet' };
  if (pq.found && pq.equalAmount) return { verdict: 'heal' };
  return { verdict: 'blocked', reason: pq.found ? '链上点查到了,但金额与订单不一致' : '链上仍点查不到这笔交易' };
}

// ── D02 `theirs_missing`(T8b):我方有 SENT/CONFIRMED 的提现,当时链上这一轮窗口没看到
//    对应转出 → 后来按哈希点查到且金额相等 → 自愈关单。事实形状是"提现单 + 出款哈希点查",
//    与上面 D01 的 `TheirsMissingFacts`(充值订单形状)不同,**不许**把 D02 塞进
//    `theirsMissingVerdict`(D-513 第8条明文"事实形状不同就在纯层另立一个判据函数")。────

export type PayoutTheirsMissingFacts =
  | { withdrawalFound: false }
  /** 不会再自然核对上的状态:打款存疑(待人核实)· 已判定失败退款 · 广播前失败待处理 ·
   *  还没广播(理论上不该出现在这里,来自事实回查的防呆)。 */
  | { withdrawalFound: true; payoutStatus: 'DISPUTED' | 'FAILED' | 'STALLED' | 'QUEUED' | 'NONE' }
  /** `CONFIRMED`/`SENT` 但没有可点查的哈希(`markDisputedPaid` 的 offchain 路径,人工核实后
   *  标已付,`txHash: bind?.txHash ?? null`)——**不许**因为状态到了 `CONFIRMED` 就直接判自愈,
   *  没有哈希意味着这一步"我方账面认为已付"完全没有被链上验证过,必须转人工。 */
  | { withdrawalFound: true; payoutStatus: 'CONFIRMED' | 'SENT'; txHash: null }
  /** `CONFIRMED`/`SENT` 且有哈希——两者**同一套**判据:必须点查到且金额相等才自愈。
   *  `CONFIRMED` 不再是"直接 heal"的短路分支(D-521 第一轮退回修复,详见文件头)——
   *  三方是否真的都对上,只有点查结果说了算,状态位只是我方账面的记录。 */
  | { withdrawalFound: true; payoutStatus: 'CONFIRMED' | 'SENT'; txHash: string; pointQuery: PointQueryFactForHeal };

const PAYOUT_TERMINAL_STATUS_WORD: Record<'DISPUTED' | 'FAILED' | 'STALLED' | 'QUEUED' | 'NONE', string> = {
  DISPUTED: '打款存疑(待核实)', FAILED: '已判定打款失败并退款', STALLED: '广播前失败待处理', QUEUED: '排队待打款', NONE: '不是链上出款',
};

/**
 * - 提现单查不到(不存在 / 不属于本租户 / 快照里没有 `withdrawalId`)→ `blocked`;
 * - 落到「打款存疑 / 已失败退款 / 广播前失败待处理 / 还在排队 / 不是链上出款」→ `blocked`
 *   (不会再自然核对上,需要人工处理这几类各自的专门流程);
 * - `CONFIRMED`/`SENT` 但没有哈希 → `blocked`(链上没验过,需要人工核对);
 * - `CONFIRMED`/`SENT` 且有哈希 → 按点查:查不了 → `not_yet`(下一轮再试);点到且金额相等
 *   → `heal`;点到但不等,或确实点不到 → `blocked`。
 *
 * ⚠️ **D-521 第一轮退回修复**:原实现对 `payoutStatus === 'CONFIRMED'` 无条件 `heal`,理由是
 * "三方都对上了才会到这个状态"——这个假设**不成立**:`markDisputedPaid` 的 offchain 路径
 * (`withdrawals.ts` 人工核实已付分支)让提现从 `DISPUTED` 直接跳到 `CONFIRMED`,**不经过任何
 * 链上验证**,`txHash` 可能是 `null`。这条路径恰好是 D02「我方有、链上没看到」最该抓的那一类
 * (人工核实可能核错),旧判据会把它自动关掉——指挥官指出后改成与 `SENT` 同一套判据。
 */
function payoutTheirsMissingVerdict(facts?: PayoutTheirsMissingFacts): SelfHealVerdict {
  if (!facts) return { verdict: 'no_resolver' };
  if (!facts.withdrawalFound) return { verdict: 'blocked', reason: '关联提现单不存在或不属于本租户' };
  if (facts.payoutStatus !== 'CONFIRMED' && facts.payoutStatus !== 'SENT') {
    return { verdict: 'blocked', reason: `关联提现单当前状态是「${PAYOUT_TERMINAL_STATUS_WORD[facts.payoutStatus]}」,不会再自然核对上,需要人工处理` };
  }
  if (facts.txHash === null) return { verdict: 'blocked', reason: '提现单没有链上哈希,需要人工核对' };
  const pq = facts.pointQuery;
  if ('lookupFailed' in pq) return { verdict: 'not_yet' };
  if (pq.found && pq.equalAmount) return { verdict: 'heal' };
  return { verdict: 'blocked', reason: pq.found ? '链上点查到了,但金额与提现单不一致' : '链上仍点查不到这笔转出' };
}

// ── D05(T10a):法币逐笔复核建的三类单 ─────────────────────────────────────────
//    事实形状是「我方订单现在的状态 + 账本闭合 + 用最近一次对方查单存证重判一次」,与 D01 的
//    「链上点查」完全不同,**另立判据函数**,不塞进 D01 的 `oursMissingVerdict`/`theirsMissingVerdict`。
//    重判用的是复核轮存下的对方说法(`ReconObservation`),自愈巡检**自己不发查单**——对方限频 ≥2 秒,
//    每 10 分钟对全部未关的单各查一次在规模上不可承受;「后来对方查单变成与我方一致」由后续的
//    T+7 / 月末复核轮查到并落存证,巡检据此判。

/** 用最近一次对方说法重判的结论(`fiatRecon.ts` 调判定纯层 `judgeFiatOrder` 得出,这里不重判)。 */
export type FiatRejudge =
  | { outcome: 'consistent' }
  | { outcome: 'pending' }
  | { outcome: 'unresolvable'; reason: string }
  | { outcome: 'mismatch'; detail: string };

export type FiatRecheckHealFacts =
  | { orderFound: false }
  | {
    orderFound: true;
    orderStatus: 'CREATED' | 'CONFIRMING' | 'CREDITED' | 'EXPIRED' | 'FAILED' | 'REVERSED';
    /** 只对已入账单有意义(D20 账本闭合,与建单同一份判定);未入账单为 `null`。 */
    ledgerLinked: boolean | null;
    rejudge: FiatRejudge;
  };

/**
 * D05 `ours_missing`(我方失败 / 过期、对方成功):
 * - 订单查不到 → `blocked`;订单被冲正 → `blocked`;
 * - 仍未入账(失败 / 过期 / 处理中)→ `not_yet`(等运营反查 / 确认到账);
 * - 已入账但账本没闭合 → `blocked`;已入账且闭合,用最近一次对方说法重判一致 → `heal`;
 *   重判核不了 → `not_yet`;重判仍不一致(如实付不等)→ `blocked` 写明哪里不等。
 */
function fiatOursMissingVerdict(facts?: FiatRecheckHealFacts): SelfHealVerdict {
  if (!facts) return { verdict: 'no_resolver' };
  if (!facts.orderFound) return { verdict: 'blocked', reason: '关联订单不存在或不属于本租户' };
  if (facts.orderStatus === 'REVERSED') return { verdict: 'blocked', reason: '关联订单已冲正,不会再自然核对上,需要人工处理' };
  if (facts.orderStatus !== 'CREDITED') return { verdict: 'not_yet' };
  if (facts.ledgerLinked !== true) return { verdict: 'blocked', reason: '订单已补入账,但账本闭合(D20)还没对上,暂不自愈' };
  return rejudgeVerdict(facts.rejudge);
}

/**
 * D05 `theirs_missing` / `status_diff`(对方状态与我方不一致):用最近一次对方说法重判 ——
 * 一致(且我方已入账时账本闭合)→ `heal`;核不了 / 待判 → `not_yet`;仍不一致 → `blocked`。
 */
function fiatStatusVerdict(facts?: FiatRecheckHealFacts): SelfHealVerdict {
  if (!facts) return { verdict: 'no_resolver' };
  if (!facts.orderFound) return { verdict: 'blocked', reason: '关联订单不存在或不属于本租户' };
  if (facts.orderStatus === 'CREDITED' && facts.ledgerLinked !== true) {
    return { verdict: 'blocked', reason: '订单已入账,但账本闭合(D20)没对上,暂不自愈' };
  }
  return rejudgeVerdict(facts.rejudge);
}

function rejudgeVerdict(r: FiatRejudge): SelfHealVerdict {
  if (r.outcome === 'consistent') return { verdict: 'heal' };
  if (r.outcome === 'mismatch') return { verdict: 'blocked', reason: `最近一次对方查单仍与我方不一致:${r.detail}` };
  return { verdict: 'not_yet' };
}

// ── `recon_unbalanced`(T15 第②段,D-503):调节表不平 → 当日差错处置后重算平了即自愈 ────────────
//    事实形状是「那一通道那一天调节表的当前结论(`createdAt` 最新一行)」,由服务层
//    `reconBalanceSheetRead.gatherReconUnbalancedFacts` 取;**重算**由调节表定时任务在「差错单有变动」后做
//    (`reconBalanceSheet.ts`),巡检自己不读链、不重算。

export type ReconUnbalancedFacts =
  /** 去重键拆不出通道与日期(不是调节表建的单)。 */
  | { keyParsed: false }
  | { keyParsed: true; sheetFound: false }
  | { keyParsed: true; sheetFound: true; outcome: 'BALANCED' | 'UNBALANCED' | 'UNRESOLVABLE'; sheetId: string };

/**
 * - 去重键认不出 / 那一天一张表都没有 → `blocked`(不是调节表的正常产物,要人看);
 * - 当前结论「平」→ `heal`(处置后重算平了);
 * - 仍「不平」或「核不了」→ `not_yet`(核不了不是平,不许自愈;等下一次重算)。
 */
function reconUnbalancedVerdict(facts?: ReconUnbalancedFacts): SelfHealVerdict {
  if (!facts) return { verdict: 'no_resolver' };
  if (!facts.keyParsed) return { verdict: 'blocked', reason: '去重键不是调节表的格式,拆不出通道与日期' };
  if (!facts.sheetFound) return { verdict: 'blocked', reason: '这一通道这一天没有调节表' };
  if (facts.outcome === 'BALANCED') return { verdict: 'heal' };
  return { verdict: 'not_yet' };
}

// ── `player_claim_unverified`(T19b,D-503):客服代玩家建的「玩家申诉待核」单 ──────────────
//    事实由服务层 `reconExceptionSupportClaim.refreshSupportClaimForSelfHeal` 取:我方现在入账没有;
//    结论是「核不了」「还没确认」的,它按节奏重新点查一次(低优先级),变成 ① 就建(或并进)系统同形态单并把单号带回来。
//    **「查不到」「地址不是该玩家的」「金额不符」不重试、不自动关**(留给运营人工关,卡第 1 节第 6 条)。
//    T8h-2 (c):重查结论变成「不建单」一类(币种不收)→ 服务层写笔记、带回 `notAccepted`,本单随之自愈关
//    (先例:转成系统单后原单自愈关 · 我方后来入账后原单自愈关)。

export type PlayerClaimHealFacts =
  /** 快照里读不出客服建单记录(形状不对)。 */
  | { snapshotOk: false }
  | {
    snapshotOk: true;
    /** 结论是否属于后台重试的那两种(「核不了」「还没确认」)。 */
    retryable: boolean;
    /** 我方现在已入账(加密:该玩家这笔哈希有已入账订单;法币:这张单已入账)。 */
    creditedNow: boolean;
    /** 重新点查变成 ① 后建(或并进)的系统同形态单号;没转 = `null`。 */
    convertedTo: string | null;
    /**
     * 重新点查的结论属于结论表里「不建单」一类(今天只有「币种不收」,T8h-2 (c))—— 服务层已在本单写了一条系统笔记。
     * 与建单时直接回「不收」、不落单同一口径,所以这张单随之关掉。
     */
    notAccepted: boolean;
  };

/**
 * - 快照认不出 → `blocked`(不是本卡的正常产物,要人看);
 * - 已转为系统单 → `heal`(原单关掉,笔记里写了转到哪张);
 * - 重新点查落到「不建单」一类(币种不收,T8h-2 (c))→ `heal`(笔记里写了查到什么;不走审批、不通知);
 * - 「核不了」「还没确认」且我方后来入账了 → `heal`;
 * - 其余 → `not_yet`(包括建单当时就判的「查不到」「地址不对」「金额不符」—— 不重试、不自动关)。
 */
function playerClaimVerdict(facts?: PlayerClaimHealFacts): SelfHealVerdict {
  if (!facts) return { verdict: 'no_resolver' };
  if (!facts.snapshotOk) return { verdict: 'blocked', reason: '这张单的客服建单记录读不出来(快照形状不对),无法自动核实' };
  if (facts.convertedTo) return { verdict: 'heal' };
  if (facts.notAccepted) return { verdict: 'heal' };
  if (facts.retryable && facts.creditedNow) return { verdict: 'heal' };
  return { verdict: 'not_yet' };
}

/**
 * 第一步那道闸(黑名单维度 + 前缀放行)单独导出,给服务层判断「要不要为这张单回查事实」:
 * `player_claim_unverified` 的回查会点查链上 / 通道,**闸没开的单一次都不许查**。`selfHealVerdict` 第一步调的也是它 ——
 * 闸只有这一份,拿掉 `player_claim_unverified` 的黑名单那一格,两处同时放开(证伪见 E2E ⑦)。
 */
export function selfHealGateOpen(kind: string, dimension: string | undefined, dedupeKey: string | undefined): boolean {
  const blockedDims = isRegisteredKind(kind) ? NEVER_SELF_HEAL_DIMENSIONS[kind] : undefined;
  if (blockedDims && (dimension === undefined || blockedDims.includes(dimension))) {
    // T10a:黑名单维度里只有登记了前缀的来源能过(D05 复核单 · T19b 客服代建单);其余(含没传 dedupeKey)照旧挡住。
    if (dimension === undefined || !prefixAllowed(kind as ReconExceptionKind, dimension, dedupeKey)) return false;
  }
  return true;
}

/** 这张单是不是被「黑名单维度里的前缀放行」放过(见 {@link SELF_HEAL_PREFIX_ALLOWLIST})。 */
function prefixAllowed(kind: ReconExceptionKind, dimension: string, dedupeKey: string | undefined): boolean {
  const prefixes = SELF_HEAL_PREFIX_ALLOWLIST[kind]?.[dimension];
  return !!prefixes && !!dedupeKey && prefixes.some((p) => dedupeKey.startsWith(p));
}

/**
 * 系统自愈的唯一判定入口。第一步永远先查 {@link NEVER_SELF_HEAL_DIMENSIONS}(黑名单,
 * **`dimension` 未传时按"未知"处理、一律挡住**——fail-closed,只有 `awaiting_credit` 这种
 * 不在黑名单里的细类不受影响);第二步查 `kindSelfHealable`(不许绕过);
 * 第三步按细类分派到下面的判据表,没有判据的细类一律 `no_resolver`。
 *
 * `facts` 按 `kind` 对应不同的形状,调用方不需要为落在前两步就被挡住的细类回查任何事实,
 * 直接传 `undefined` 即可(见服务层 `computeSelfHealVerdict`)。
 */
export function selfHealVerdict(
  kind: string,
  facts?: AwaitingCreditFacts | OursMissingFacts | TheirsMissingFacts | PayoutTheirsMissingFacts | FiatRecheckHealFacts | ReconUnbalancedFacts | PlayerClaimHealFacts,
  dimension?: string,
  dedupeKey?: string,
): SelfHealVerdict {
  if (!selfHealGateOpen(kind, dimension, dedupeKey)) return { verdict: 'no_resolver' };
  if (!kindSelfHealable(kind)) return { verdict: 'no_resolver' };
  // T19b:客服代建单 D01 / D05 都有(能走到这里的一定已过上面的前缀放行),事实形状与维度无关,先分派。
  if (kind === 'player_claim_unverified') return playerClaimVerdict(facts as PlayerClaimHealFacts);
  if (dimension === 'D05') {
    // 能走到这里的 D05 单一定已过上面的前缀放行(三类细类在黑名单里都登记了 D05)。
    if (kind === 'ours_missing') return fiatOursMissingVerdict(facts as FiatRecheckHealFacts);
    if (kind === 'theirs_missing' || kind === 'status_diff') return fiatStatusVerdict(facts as FiatRecheckHealFacts);
    return { verdict: 'no_resolver' };
  }
  switch (kind as ReconExceptionKind) {
    case 'awaiting_credit':
      return awaitingCreditVerdict(facts as AwaitingCreditFacts);
    case 'recon_unbalanced':
      // 只认调节表的两个维度(D22 加密 / D23 法币);别的维度传进来按未知处理(fail-closed)。
      if (dimension === 'D22' || dimension === 'D23') return reconUnbalancedVerdict(facts as ReconUnbalancedFacts);
      return { verdict: 'no_resolver' };
    case 'ours_missing':
      return oursMissingVerdict(facts as OursMissingFacts);
    case 'theirs_missing':
      // `theirs_missing` 不止 D01 一个维度在用(D02/D03/D05 语义各不同,见上方黑名单说明);
      // **按 `dimension` 选判据函数,不是只按 `kind`**——D02 走它自己专属的
      // `payoutTheirsMissingVerdict`(事实形状是"提现单 + 出款哈希点查"),不许塞进 D01 的
      // `theirsMissingVerdict`(事实形状是"充值订单 + 点查")。D03/D05 已被上面的黑名单挡在
      // 第一步,不会走到这里;`dimension` 传了别的未知值同样落 `no_resolver`(fail-closed)。
      if (dimension === 'D02') return payoutTheirsMissingVerdict(facts as PayoutTheirsMissingFacts);
      if (dimension === 'D01') return theirsMissingVerdict(facts as TheirsMissingFacts);
      return { verdict: 'no_resolver' };
    default:
      return { verdict: 'no_resolver' };
  }
}

// ── theirsSnapshot.lines 的纯解析(T5 落库格式,与 `reconExceptionMatch.ts` 的
//    `parseTheirsLines` 同一形状——那边未导出,这里按同一份格式独立解析,不产生依赖)──

export interface SelfHealTheirsLine { reference: string; lineId: string }

/** 差错单 `theirsSnapshot`(T5 的待到账/挂账格式)里取 `lines`,取不到返回 `null`。 */
export function parseAwaitingCreditLines(snapshot: unknown): SelfHealTheirsLine[] | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const lines = (snapshot as Record<string, unknown>).lines;
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const out: SelfHealTheirsLine[] = [];
  for (const l of lines) {
    if (!l || typeof l !== 'object') return null;
    const reference = (l as Record<string, unknown>).reference;
    const lineId = (l as Record<string, unknown>).lineId;
    if (typeof lineId !== 'string' || !lineId) return null;
    out.push({ reference: typeof reference === 'string' ? reference : '', lineId });
  }
  return out;
}
