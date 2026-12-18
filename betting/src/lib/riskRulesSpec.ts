// 风控规则的**形状与默认值**。无 IO、无 `server-only` —— 所以后台「风控规则」表单
// (客户端组件)能直接 import 它。
//
// ── 为什么单独一个文件(2026-08-31 资金板块盘点)────────────────────────────
// 这两样原来长在 `risk.ts` 里,而那份带 `server-only`,客户端引不动 ——
// 于是后台表单**自己抄了一份** 11 组默认值。今天两份**碰巧**一致,
// 但这正是 #1 那个 🔴 的形状:提现规则表单也曾经"碰巧一致",
// 直到 2026-08-30 改了服务端默认值而表单那份没跟着改 ——
// 结果运营按一次保存,就把一道防盗提币的闸真的关掉了。
//
// 判据不是「记得两边一起改」,是「只能有一份」。与 `withdrawalConfigSpec` 同一模式。

import {
  SPLIT_MIN_COUNT_FLOOR, SPLIT_MIN_COUNT_CEIL, SPLIT_WINDOW_HOURS_FLOOR, SPLIT_WINDOW_HOURS_CEIL,
} from './splitWithdrawalSpec';

export interface RiskRules {
  largeBet: { enabled: boolean; thresholdUsd: number };
  betVelocity: { enabled: boolean; perMin: number };
  largeWithdrawal: { enabled: boolean; thresholdUsd: number };
  rapidWithdrawal: { enabled: boolean };
  multiAccount: { enabled: boolean; minAccounts: number; windowDays: number; matchUa: boolean };
  largeDeposit: { enabled: boolean; thresholdUsd: number };
  depositVelocity: { enabled: boolean; perDay: number };
  chargeback: { enabled: boolean; maxCount: number };
  // PT-4: withdraw shortly after depositing while wagering < minWagerRatio of the
  // deposited amount → pass-through / cash-out. Real-time flag + forced review.
  passThrough: { enabled: boolean; minWagerRatioPct: number; windowHours: number };
  // 拆单检测(2026-09-20,T52):窗口内(含本笔)未失败 / 未取消 / 未驳回的提现笔数 ≥ minCount → 转人工。
  // 判定口径与夹值上下限都在 `splitWithdrawalSpec`(纯层,一份);只数笔数,不看金额。
  splitWithdrawal: { enabled: boolean; minCount: number; windowHours: number };
  // EX-5: a single game payout ≥ threshold → house-exposure / big-win alert.
  bigWin: { enabled: boolean; thresholdUsd: number };
  scoring: { highThreshold: number; forceReviewHighRisk: boolean };
}

export const RISK_RULE_DEFAULTS: RiskRules = {
  largeBet: { enabled: true, thresholdUsd: 100 },
  betVelocity: { enabled: true, perMin: 30 },
  largeWithdrawal: { enabled: true, thresholdUsd: 500 },
  rapidWithdrawal: { enabled: true },
  multiAccount: { enabled: true, minAccounts: 3, windowDays: 7, matchUa: true },
  largeDeposit: { enabled: true, thresholdUsd: 2000 },
  depositVelocity: { enabled: true, perDay: 8 },
  chargeback: { enabled: true, maxCount: 1 },
  passThrough: { enabled: true, minWagerRatioPct: 30, windowHours: 72 },
  splitWithdrawal: { enabled: true, minCount: 5, windowHours: 24 },
  bigWin: { enabled: true, thresholdUsd: 1000 },
  scoring: { highThreshold: 60, forceReviewHighRisk: true },
};

function asBool(v: unknown, d: boolean): boolean {
  return typeof v === 'boolean' ? v : d;
}
function asNum(v: unknown, d: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d;
}

/**
 * `tenant.config` → 风控规则的**有效值**:`config.risk`(新)→ 旧的平铺键(`riskLargeBetUnits` 等三个)→ 默认值,
 * 再按各项的规范化口径夹一遍(最小账户数 ≥ 2、窗口 ≥ 1、评分线 1..100、比例 0..100 ……)。
 *
 * 2026-09-19(战役「风控与审计整改」T13a)从 `risk.ts#riskRules` 搬进纯层:「放松判定」(`controlWeakening.ts`)
 * 要按有效值比 —— 两份配置里同一条阈值写法不同、夹完之后是同一个数,不该算改动;而「按有效值」就必须读与
 * 风控闸**同一段**解析。搬运逐字节等价,`riskRules(tenant)` 现在只是把 `tenant.config` 交给它。
 */
export function resolveRiskRules(config: unknown): RiskRules {
  const cfg = (config as Record<string, unknown> | null | undefined) ?? {};
  const r = (cfg.risk as Record<string, Record<string, unknown>> | undefined) ?? {};
  const legacyNum = (k: string, d: number) => (typeof cfg[k] === 'number' ? (cfg[k] as number) : d);
  const D = RISK_RULE_DEFAULTS;
  return {
    largeBet: {
      enabled: asBool(r.largeBet?.enabled, D.largeBet.enabled),
      thresholdUsd: asNum(r.largeBet?.thresholdUsd, legacyNum('riskLargeBetUnits', D.largeBet.thresholdUsd)),
    },
    betVelocity: {
      enabled: asBool(r.betVelocity?.enabled, D.betVelocity.enabled),
      perMin: asNum(r.betVelocity?.perMin, legacyNum('riskVelocityPerMin', D.betVelocity.perMin)),
    },
    largeWithdrawal: {
      enabled: asBool(r.largeWithdrawal?.enabled, D.largeWithdrawal.enabled),
      thresholdUsd: asNum(r.largeWithdrawal?.thresholdUsd, legacyNum('riskLargeWithdrawalUnits', D.largeWithdrawal.thresholdUsd)),
    },
    rapidWithdrawal: {
      enabled: asBool(r.rapidWithdrawal?.enabled, D.rapidWithdrawal.enabled),
    },
    multiAccount: {
      enabled: asBool(r.multiAccount?.enabled, D.multiAccount.enabled),
      minAccounts: Math.max(2, Math.round(asNum(r.multiAccount?.minAccounts, D.multiAccount.minAccounts))),
      windowDays: Math.max(1, Math.round(asNum(r.multiAccount?.windowDays, D.multiAccount.windowDays))),
      matchUa: asBool(r.multiAccount?.matchUa, D.multiAccount.matchUa),
    },
    largeDeposit: {
      enabled: asBool(r.largeDeposit?.enabled, D.largeDeposit.enabled),
      thresholdUsd: asNum(r.largeDeposit?.thresholdUsd, D.largeDeposit.thresholdUsd),
    },
    depositVelocity: {
      enabled: asBool(r.depositVelocity?.enabled, D.depositVelocity.enabled),
      perDay: Math.max(1, Math.round(asNum(r.depositVelocity?.perDay, D.depositVelocity.perDay))),
    },
    chargeback: {
      enabled: asBool(r.chargeback?.enabled, D.chargeback.enabled),
      maxCount: Math.max(1, Math.round(asNum(r.chargeback?.maxCount, D.chargeback.maxCount))),
    },
    passThrough: {
      enabled: asBool(r.passThrough?.enabled, D.passThrough.enabled),
      minWagerRatioPct: Math.min(100, Math.max(0, Math.round(asNum(r.passThrough?.minWagerRatioPct, D.passThrough.minWagerRatioPct)))),
      windowHours: Math.max(1, Math.round(asNum(r.passThrough?.windowHours, D.passThrough.windowHours))),
    },
    splitWithdrawal: {
      enabled: asBool(r.splitWithdrawal?.enabled, D.splitWithdrawal.enabled),
      minCount: Math.min(SPLIT_MIN_COUNT_CEIL, Math.max(SPLIT_MIN_COUNT_FLOOR, Math.round(asNum(r.splitWithdrawal?.minCount, D.splitWithdrawal.minCount)))),
      windowHours: Math.min(SPLIT_WINDOW_HOURS_CEIL, Math.max(SPLIT_WINDOW_HOURS_FLOOR, Math.round(asNum(r.splitWithdrawal?.windowHours, D.splitWithdrawal.windowHours)))),
    },
    bigWin: {
      enabled: asBool(r.bigWin?.enabled, D.bigWin.enabled),
      thresholdUsd: asNum(r.bigWin?.thresholdUsd, D.bigWin.thresholdUsd),
    },
    scoring: {
      highThreshold: Math.min(100, Math.max(1, Math.round(asNum(r.scoring?.highThreshold, D.scoring.highThreshold)))),
      forceReviewHighRisk: asBool(r.scoring?.forceReviewHighRisk, D.scoring.forceReviewHighRisk),
    },
  };
}
