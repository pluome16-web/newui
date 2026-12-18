// 线上 test1 六合彩测试期次物理删除的**判定口径**(纯层:无 IO、无 prisma、无 `server-only`,
// 所以能真跑单测)。PRD `docs/prd/2026-09-13-lottery-test1-draw-purge.md` §3.2 / §3.3。
//
// ── 为什么长在 `scripts/` 而不是 `src/lib/` ────────────────────────────────
// 它只服务于一次性脚本 `scripts/lottery-draw-purge-test1-2026-09-13.ts`,没有任何运行时代码读它。
// 先例 `scripts/venueMaterializeSpec.ts`:脚本专用的纯判定 + `test/` 里的行为断言。
//
// ── 这个文件回答两件事 ──────────────────────────────────────────────────────
//   ① 事务里读到的事实够不够删(R1–R6,任一不满足整批拒绝,**全部原因一起列出**);
//   ② 删前删后的计数清单对不对(13 张保留表相等 · 审计 +1 · 期次 / 注单减去删除数)。

/** 写死的目标(PRD §-1 第 1、2 问:只线上 test1、一次性)。 */
export const PURGE_TENANT_SLUG = 'test1';
export const PURGE_LOTTERY_CODE = 'hk6';
export const PURGE_ISSUES: readonly string[] = Array.from({ length: 12 }, (_, i) => String(2026080 + i));

/** R3:钱已撤干净的期次状态。已结算 / 在售 / 待开奖的期次钱没撤,删了就是抹掉没撤的钱的出处。 */
export const DELETABLE_DRAW_STATUSES: readonly string[] = ['REVERSED', 'VOIDED'];
/** R4:注单粒度再挡一次(冲正对和局 / 已撤单的处理不同,只看期次状态不够)。 */
export const DELETABLE_BET_STATUSES: readonly string[] = ['VOIDED', 'CANCELED'];

/** 保留表:删前删后行数必须相等(PRD §3.3 第 1 步,全文唯一一份清单)。 */
export const KEPT_TABLES = [
  'JournalEntry', 'Posting', 'Account', 'RoundNo', 'WagerEntry', 'RebateAccrualLog', 'RewardGrant',
  'ReferralEarning', 'PromoProgressEntry', 'AnalyticsEvent', 'EventDispatch', 'RiskFlag', 'Notification',
] as const;
export const COUNTED_TABLES = [...KEPT_TABLES, 'AuditLog', 'LotteryDraw', 'LotteryBet'] as const;
export type CountedTable = (typeof COUNTED_TABLES)[number];
export type CountSnapshot = Record<CountedTable, number>;

export interface PurgeFacts {
  slug: string;
  tenantCount: number;
  expectedIssues: readonly string[];
  draws: ReadonlyArray<{ id: string; issue: string; status: string }>;
  bets: ReadonlyArray<{ id: string; drawId: string; status: string }>;
  /** 按「期 × 玩家」:玩家 USER 账户在 `metadata.drawId = 该期` 的全部凭证上的分录合计。 */
  userNets: ReadonlyArray<{ drawId: string; userId: string; username?: string; netCents: bigint }>;
  /** 每期剩下的活动进度明细(`anchor = draw:{期次id}`)行数。 */
  promoProgressLeft: ReadonlyArray<{ drawId: string; count: number }>;
  /** 每期剩下的返佣记录(`roundId` 以 `lottery:{期次id}:` 开头)行数。 */
  referralEarningLeft: ReadonlyArray<{ drawId: string; count: number }>;
}

export type PurgeDecision =
  | { kind: 'refuse'; reasons: string[] }
  | { kind: 'nothing'; missingIssues: string[] }
  | { kind: 'purge'; drawIds: string[]; betIds: string[]; missingIssues: string[] };

/** 分 → `$1,234.56` 形状的展示串(不走浮点)。 */
export function fmtCents(c: bigint): string {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? '-' : ''}$${(a / 100n).toString()}.${(a % 100n).toString().padStart(2, '0')}`;
}

export function decidePurge(f: PurgeFacts): PurgeDecision {
  if (f.tenantCount !== 1) {
    // 租户认不准时,后面的事实都没有意义 —— 只报这一条。
    return { kind: 'refuse', reasons: [`R1 租户 slug「${f.slug}」应恰好 1 个,实际 ${f.tenantCount} 个`] };
  }
  const reasons: string[] = [];
  const expected = new Set(f.expectedIssues);
  const found = new Set(f.draws.map((d) => d.issue));
  const missingIssues = f.expectedIssues.filter((i) => !found.has(i));
  const issueOf = new Map(f.draws.map((d) => [d.id, d.issue] as const));
  const label = (drawId: string) => issueOf.get(drawId) ?? drawId;

  for (const d of f.draws) {
    if (!expected.has(d.issue)) reasons.push(`R2 期号 ${d.issue} 不在待删清单里(查询越界)`);
  }
  for (const d of f.draws) {
    if (!DELETABLE_DRAW_STATUSES.includes(d.status)) {
      reasons.push(`R3 期号 ${d.issue} 状态是 ${d.status},只允许 REVERSED(已冲正)/ VOIDED(已作废)`);
    }
  }
  const badBets = new Map<string, Map<string, number>>();
  for (const b of f.bets) {
    if (!issueOf.has(b.drawId)) {
      reasons.push(`R4 注单 ${b.id} 挂在不在清单里的期次 ${b.drawId} 上`);
      continue;
    }
    if (DELETABLE_BET_STATUSES.includes(b.status)) continue;
    const byStatus = badBets.get(b.drawId) ?? new Map<string, number>();
    byStatus.set(b.status, (byStatus.get(b.status) ?? 0) + 1);
    badBets.set(b.drawId, byStatus);
  }
  for (const [drawId, byStatus] of badBets) {
    for (const [status, n] of byStatus) {
      reasons.push(`R4 期号 ${label(drawId)} 有 ${n} 注状态为 ${status},只允许 VOIDED(已作废)/ CANCELED(已撤单)`);
    }
  }
  for (const n of f.userNets) {
    if (n.netCents !== 0n) {
      reasons.push(`R5 期号 ${label(n.drawId)} 玩家 ${n.username ?? n.userId} 现金账户在本期凭证上合计 ${fmtCents(n.netCents)},应为 $0.00 —— 钱没撤干净`);
    }
  }
  for (const p of f.promoProgressLeft) {
    if (p.count > 0) reasons.push(`R6 期号 ${label(p.drawId)} 还剩 ${p.count} 条活动进度明细(draw:{期次id}),冲正时应已删除`);
  }
  for (const r of f.referralEarningLeft) {
    if (r.count > 0) reasons.push(`R6 期号 ${label(r.drawId)} 还剩 ${r.count} 条返佣记录(lottery:{期次id}:…),冲正时应已删除`);
  }

  if (reasons.length > 0) return { kind: 'refuse', reasons };
  if (f.draws.length === 0) return { kind: 'nothing', missingIssues };
  return { kind: 'purge', drawIds: f.draws.map((d) => d.id), betIds: f.bets.map((b) => b.id), missingIssues };
}

/** 计数清单断言。返回不符项(空数组 = 全部符合)。 */
export function checkCounts(before: CountSnapshot, after: CountSnapshot, deleted: { draws: number; bets: number }): string[] {
  const out: string[] = [];
  const expect = (t: CountedTable, want: number, rule: string) => {
    if (after[t] !== want) out.push(`${t}:删前 ${before[t]},删后 ${after[t]},应为 ${want}(${rule})`);
  };
  for (const t of KEPT_TABLES) expect(t, before[t], '保留表必须相等');
  expect('AuditLog', before.AuditLog + 1, '本脚本写一行审计');
  expect('LotteryDraw', before.LotteryDraw - deleted.draws, `删除 ${deleted.draws} 期`);
  expect('LotteryBet', before.LotteryBet - deleted.bets, `删除 ${deleted.bets} 注`);
  return out;
}
