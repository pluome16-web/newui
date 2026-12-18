import { toMinorUnits, ACCOUNT_CURRENCY } from './money';

// 几道资金闸的**取值层**(租户配置 → 此刻真正生效的值)。纯函数、无 IO、无 `server-only`。
//
// ── 为什么单独一个文件(2026-09-19 战役「风控与审计整改」T13a)──────────────────────────
// 这几个取值原来各自长在带 `prisma` / `server-only` 的文件里(`gameLimits.ts` / `adjustLimits.ts` /
// `manualCredit.ts`),而其中两处的 `pick` 还是文件私有函数。「放松判定」(`controlWeakening.ts`)要**按有效值比**
// (未设 = 平台默认、0 = 不限、null / 空串 / 非法的处理各有各的口径),必须拿到**同一份**取值口径 ——
// 自己另抄一份的话,两份各自对、合起来错(`withdrawalConfigSpec` / `riskRulesSpec` 文件头讲过同一个故事)。
// 所以把取值搬到纯层,**原文件改成调这里**,判定与闸读的是同一段代码。
//
// 搬运是**逐字节等价**的:函数体从原文件原样移过来,没有改任何口径(含下面写明的两处历史特性)。
// 原文件继续 re-export 这里的常量与类型,既有引用点不用动。

// ── 自研游戏敞口护栏(`tenant.config.gameLimits`)──────────────────────────────────────
export const DEFAULT_MAX_BET_CENTS = 500_000n; // $5,000
export const DEFAULT_MAX_PAYOUT_CENTS = 10_000_000n; // $100,000

export interface GameLimits { maxBetCents: bigint; maxPayoutCents: bigint }

/**
 * 语义:显式 0 = 不限;未配置(缺字段 / null)= 平台安全默认;负数 / 非有限数 = 平台默认。
 * 金额一律 BigInt 分。
 *
 * ⚠️ 历史特性,搬运时**原样保留、不改**(改它会动闸的行为):`Number('')` 是 0,所以**空串会被当成 0 = 不限**;
 * 能走到这里的值只有直接改库写进去的 —— PUT 的 zod 只收 number。`test/controlWeakening.test.ts` 把它钉成事实。
 */
export function pickLimitCents(v: unknown, dflt: bigint): bigint {
  if (v === undefined || v === null) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return dflt;
  return BigInt(Math.floor(n)); // 0 = 不限(显式配置);其余为分值
}

/** `tenant.config` → 自研游戏敞口护栏的有效值。`loadGameLimits`(带缓存)与放松判定共用这一份。 */
export function gameLimitsFromConfig(config: unknown): GameLimits {
  const gl = (config as { gameLimits?: { maxBetCents?: unknown; maxPayoutCents?: unknown } } | null | undefined)?.gameLimits;
  return {
    maxBetCents: pickLimitCents(gl?.maxBetCents, DEFAULT_MAX_BET_CENTS),
    maxPayoutCents: pickLimitCents(gl?.maxPayoutCents, DEFAULT_MAX_PAYOUT_CENTS),
  };
}

// ── 后台「调整用户余额」单笔上限(`tenant.config.adjustLimits`)──────────────────────────
export const DEFAULT_MAX_ADJUST_PER_TX_CENTS = 100_000n; // $1,000

export interface AdjustLimits { maxPerTxCents: bigint }

/** 语义与 `gameLimitsFromConfig` 同一套三态(含空串那条历史特性)。 */
export function adjustLimitsFromConfig(config: unknown): AdjustLimits {
  const al = (config as { adjustLimits?: { maxPerTxCents?: unknown } } | null | undefined)?.adjustLimits;
  return { maxPerTxCents: pickLimitCents(al?.maxPerTxCents, DEFAULT_MAX_ADJUST_PER_TX_CENTS) };
}

// ── 人工入账单笔上限(`tenant.config.deposit.manualCreditMaxUsd`,单位 USD 元)──────────────
/** 没配上限时的默认值:$1,000(100000 分)。D-326 Q1 —— 与人工调额的平台默认同一量级。 */
export const DEFAULT_MANUAL_CREDIT_MAX_CENTS = 100_000n;

/**
 * 人工入账单笔上限(USD 分)。
 *  · 没配(缺字段 / 非数字 / 负数)= **$1,000**;
 *  · 配 `0` = 不限(运营显式选的,不是没人问过);
 *  · 配正数 = 该值。
 * 只认 `number`:字符串 `"500"` 按没配处理(与原 `manualCreditLimits` 一致)。
 */
export function manualCreditMaxCentsFromConfig(config: unknown): bigint {
  const dep = ((config as Record<string, unknown> | null | undefined)?.deposit ?? {}) as { manualCreditMaxUsd?: unknown };
  const v = dep.manualCreditMaxUsd;
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v === 0) return 0n; // 显式 0 = 不限
    if (v > 0) return toMinorUnits(String(v), ACCOUNT_CURRENCY);
  }
  return DEFAULT_MANUAL_CREDIT_MAX_CENTS; // 未配 = $1,000
}

// ── 差错复核门槛(`tenant.config.recon.reviewThresholdUsd`,单位 USD 元)(T30,D-447)────────
/**
 * 判断型关单(确认不追回 / 确认无需处理 / 转技术)要不要第二个人批,按这个门槛与差额比较
 * (`reconExceptionSpec.needsReview`)。
 *  · 没配 / 非数字 / **≤ 0** = **$100**(10000 分);
 *  · 配正数 = 该值。
 * **故意不设「填 0 = 不限」**(与人工入账上限刻意不同,D-447 指挥官定):这是复核闸本身,
 * 放开只能靠把门槛调高,而调高本身要走既有「放松管控」审批(`configAudit.ts` 登记 `dir: 'up'`)——
 * 若允许 0 = 不限,运营等于绕过放松管控闸直接关掉复核闸,与「调高要审批」的设计意图相反。
 */
export const DEFAULT_RECON_REVIEW_THRESHOLD_CENTS = 10_000n; // $100

export function reconReviewThresholdCentsFromConfig(config: unknown): bigint {
  const rc = ((config as Record<string, unknown> | null | undefined)?.recon ?? {}) as { reviewThresholdUsd?: unknown };
  const v = rc.reviewThresholdUsd;
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    return toMinorUnits(String(v), ACCOUNT_CURRENCY);
  }
  return DEFAULT_RECON_REVIEW_THRESHOLD_CENTS;
}

// ── 最小充值金额(`tenant.config.deposit.minUsd`,单位 USD 元)────────────────────────────
/**
 * 租户**显式配过**的最小充值金额;没配过 = null(回退平台默认,平台默认读 env `DEPOSIT_MIN_USD`,不在这里)。
 *
 * ⚠️ 与 `custody.ts#tenantMinDepositUsdRaw` 是**同一句判据的两份**:`custody.ts` 在 T13c 的改动范围里、
 * T13a 不许碰,所以这里先抄一份纯的,并由 `test/controlWeakening.test.ts` 用一张输入表**对拍**两边
 * (对不上就红)。T13c 动到 `custody.ts` 时让它改成调这里,对拍那条随之退休。
 */
export function minDepositUsdRawFromConfig(config: unknown): number | null {
  const dep = (config as Record<string, unknown> | null | undefined)?.deposit as { minUsd?: unknown } | undefined;
  return typeof dep?.minUsd === 'number' && dep.minUsd >= 0 ? dep.minUsd : null;
}
