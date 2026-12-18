// 提现的「本笔判定结果」(PRD `docs/prd/2026-09-18-withdrawal-risk-verdict.md`,战役「风控与审计整改」T06)。
//
// 自动放行只认这里合成出来的结果,**不认库里有没有待审标记**。原来放行读的是提现单上那一格
// `riskReview`,而「没标上」有两种原因:真的没命中,或者标记那一下写失败了 —— 两者在单子上
// 长得一模一样,写失败的那笔就被自动打款了。这里的结果只来自判定本身(内存),不依赖任何一次写库。
//
// 无 IO:喂真实形状进去就能跑(`test/withdrawalRiskVerdict.test.ts`)。收集在提现接口那一段
// (`src/app/api/wallet/withdraw/route.ts`),放行在 `withdrawals.ts#maybeAutoApproveWithdrawal`。

/**
 * **必须到场的判定**。四道全部到场、全部通过才算通过;缺席、出错、转人工任一 → 转人工。
 * 「缺席 = 转人工」是这份清单存在的理由:以后有人删掉一道判定的调用,结果自然变成转人工,
 * 而不是悄悄放行。新增一道转人工的判定(如拆单检测)就往这里加一项,并在提现接口那一段报到。
 * 规则被租户关掉时**照样报到、报通过** —— 写成「关着就不报」会被当成缺席,这个租户的
 * 自动放行从此永远不生效,且零报错。
 */
export const REQUIRED_WITHDRAWAL_CHECKS = ['withdrawal_rules', 'promo_review', 'high_risk_band', 'multi_account'] as const;
export type WithdrawalCheck = (typeof REQUIRED_WITHDRAWAL_CHECKS)[number];

/** 给人看的名字(报错与队列原因里点名是哪一道)。 */
export const WITHDRAWAL_CHECK_LABELS: Record<WithdrawalCheck, string> = {
  withdrawal_rules: '提现风控(大额 / 无充值即提现 / 过账套现 / 拆单)',
  promo_review: '活动出款人工稽核',
  high_risk_band: '高风险档强制人工',
  multi_account: '多账号检测',
};

/** 一道判定报到的结果。`review` 带命中的原因(风控类型),`error` 带出错信息。 */
export type WithdrawalCheckOutcome =
  | { check: WithdrawalCheck; result: 'pass' }
  | { check: WithdrawalCheck; result: 'review'; reasons: readonly string[] }
  | { check: WithdrawalCheck; result: 'error'; error: string };

export type WithdrawalRiskVerdict =
  | { pass: true }
  | { pass: false; missing: WithdrawalCheck[]; errored: WithdrawalCheck[]; review: WithdrawalCheck[] };

/**
 * 一次「写待审标记 / 落风控告警」没写成。**不改变判定结果** —— 命中了本来就是转人工,
 * 放行只看判定结果;它只影响队列里原因全不全,所以要报告出来(补写一次 `risk_eval_error`,
 * 条数交给服务状况页)。`zero_rows` = 标记语句跑了但一行都没改到(作用域错或运营毫秒级并发)。
 * 通知运营失败**不算**:通知是信号,不是闸。
 */
export interface ReviewWriteFailure {
  type: string;
  stage: 'mark' | 'flag';
  reason: 'error' | 'zero_rows';
  error?: string;
}

/** 合成:四道全部到场且全部通过 → 通过;否则转人工,并列出缺席 / 出错 / 转人工的各是哪几道。 */
export function composeWithdrawalVerdict(outcomes: readonly WithdrawalCheckOutcome[]): WithdrawalRiskVerdict {
  const missing: WithdrawalCheck[] = [];
  const errored: WithdrawalCheck[] = [];
  const review: WithdrawalCheck[] = [];
  for (const check of REQUIRED_WITHDRAWAL_CHECKS) {
    const mine = outcomes.filter((o) => o.check === check);
    if (mine.length === 0) missing.push(check);
    else if (mine.some((o) => o.result === 'error')) errored.push(check);
    else if (mine.some((o) => o.result === 'review')) review.push(check);
  }
  if (missing.length === 0 && errored.length === 0 && review.length === 0) return { pass: true };
  return { pass: false, missing, errored, review };
}

/** 命中清单 → 结果:有命中即转人工。提现风控与活动稽核两道用它。 */
export function hitsOutcome(check: 'withdrawal_rules' | 'promo_review', reasons: readonly string[]): WithdrawalCheckOutcome {
  return reasons.length > 0 ? { check, result: 'review', reasons } : { check, result: 'pass' };
}

/**
 * 多账号检测:**命中只落标记、算通过**(是否转人工是另一个产品判断,不在本单,PRD §-1 第 1 行)。
 * 它**出错**算转人工 —— 那一半走 `errorOutcome('multi_account', e)`。
 */
export function multiAccountOutcome(_hit: boolean): WithdrawalCheckOutcome {
  return { check: 'multi_account', result: 'pass' };
}

/** 高风险档强制人工:租户开着且此刻是高风险档 → 转人工;租户关着 = 报到并报通过(不是缺席)。 */
export function highRiskOutcome(p: { enforced: boolean; band: string | null }): WithdrawalCheckOutcome {
  return p.enforced && p.band === 'high'
    ? { check: 'high_risk_band', result: 'review', reasons: ['high_risk_user'] }
    : { check: 'high_risk_band', result: 'pass' };
}

/** 判定过程抛错 = 转人工(判定出错)。 */
export function errorOutcome(check: WithdrawalCheck, e: unknown): WithdrawalCheckOutcome {
  return { check, result: 'error', error: e instanceof Error ? e.message : String(e) };
}

/**
 * 要不要补写一次 `risk_eval_error`(判不了的兜底原因):有判定出错 / 缺席,或有任何一条写入失败。
 * 只补写**一次**;它自己写失败不进清单、不再补写(PRD §3 第 5 条)。
 */
export function needsFallbackMark(verdict: WithdrawalRiskVerdict, writeFailureCount: number): boolean {
  if (writeFailureCount > 0) return true;
  return !verdict.pass && (verdict.missing.length > 0 || verdict.errored.length > 0);
}

/** 兜底原因的补充信息:点名缺席 / 出错的是哪几道、写入失败几条(进队列原因那一项)。 */
export function fallbackMarkDetail(verdict: WithdrawalRiskVerdict, writeFailureCount: number): Record<string, string> {
  const d: Record<string, string> = {};
  if (!verdict.pass && verdict.missing.length > 0) d.missing = verdict.missing.join(',');
  if (!verdict.pass && verdict.errored.length > 0) d.errored = verdict.errored.join(',');
  if (writeFailureCount > 0) d.writeFailures = String(writeFailureCount);
  return d;
}
