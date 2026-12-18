// 一次性:物理删除线上 test1 的 12 期六合彩测试期次(`2026080`–`2026091`)及其注单。
// PRD `docs/prd/2026-09-13-lottery-test1-draw-purge.md`(2026-09-13 PO 批准)。
//
// 用法(**默认 dry-run,不写库**):
//   DATABASE_URL=… npx tsx scripts/lottery-draw-purge-test1-2026-09-13.ts
//   DATABASE_URL=… npx tsx scripts/lottery-draw-purge-test1-2026-09-13.ts --apply                  # 仅 betting_test* 库
//   DATABASE_URL=… npx tsx scripts/lottery-draw-purge-test1-2026-09-13.ts --apply --confirm-prod   # 其余库(含线上 Neon)
//
// ── 🔴 红线:钱与锚一行都不动 ─────────────────────────────────────────────
// 账本三表、账户、注单号、打码流水、返水计提锚、返佣与发放记录、活动进度、埋点与投递、风险标记、
// 站内信全部保留(PRD §3.4)。删除前后在**同一事务**里数计数清单(`lotteryDrawPurgeSpec.ts`),
// 不符就抛错整体回滚。钱必须已经在后台冲正 / 作废撤干净(R3–R5),否则整批拒绝。
//
// ── 为什么必须是可重复读 ────────────────────────────────────────────────
// 计数是全表口径,而线上 worker 一直在写埋点 / 投递 / 审计 / 站内信。读已提交下删的这几秒里
// 别处写进一行,删前删后就对不上 → 回滚 → 安全但永远删不掉。可重复读下整个事务看同一个快照,
// 计数衡量的恰好是「本事务改了什么」(PRD §3.3)。
//
// ── 库闸(照 `pp-retire-cleanup.ts`)──────────────────────────────────────
// 判据是「URL 不含 betting_test 且要写库 → 必须 --confirm-prod」,**不按库名是否等于 betting 判**
// (线上库名是 neondb,那种判法会直接放行)。

import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import {
  PURGE_TENANT_SLUG, PURGE_LOTTERY_CODE, PURGE_ISSUES, COUNTED_TABLES,
  decidePurge, checkCounts, fmtCents,
  type CountSnapshot, type CountedTable, type PurgeDecision, type PurgeFacts,
} from './lotteryDrawPurgeSpec';

type Tx = Prisma.TransactionClient;

export const PURGE_ACTOR = 'script:lottery-draw-purge-test1-2026-09-13';

export interface PurgeTarget { slug: string; lotteryCode: string; issues: readonly string[] }

export interface PurgeOptions {
  apply: boolean;
  target?: PurgeTarget;
  /** 只给验证用:证明「改回读已提交就会误判回滚」。CLI 不暴露。 */
  isolation?: 'RepeatableRead' | 'ReadCommitted';
  /** 只给验证用:删前计数之后插一脚(并发写入 / 事务内多删一行)。CLI 不暴露。 */
  afterBeforeCounts?: (tx: Tx) => Promise<void>;
}

export interface PurgeReport {
  facts: PurgeFacts;
  decision: PurgeDecision;
  drawDetail: Array<{ issue: string; status: string; bets: number; betStatus: Record<string, number> }>;
  before: CountSnapshot;
  after?: CountSnapshot;
  deleted?: { draws: number; bets: number };
  auditId?: string;
}

export class PurgeRefusedError extends Error {
  constructor(readonly reasons: string[]) {
    super(`拒绝删除,一行未写:\n  · ${reasons.join('\n  · ')}`);
  }
}

const COUNTERS: Record<CountedTable, (tx: Tx) => Promise<number>> = {
  JournalEntry: (tx) => tx.journalEntry.count(),
  Posting: (tx) => tx.posting.count(),
  Account: (tx) => tx.account.count(),
  RoundNo: (tx) => tx.roundNo.count(),
  WagerEntry: (tx) => tx.wagerEntry.count(),
  RebateAccrualLog: (tx) => tx.rebateAccrualLog.count(),
  RewardGrant: (tx) => tx.rewardGrant.count(),
  ReferralEarning: (tx) => tx.referralEarning.count(),
  PromoProgressEntry: (tx) => tx.promoProgressEntry.count(),
  AnalyticsEvent: (tx) => tx.analyticsEvent.count(),
  EventDispatch: (tx) => tx.eventDispatch.count(),
  RiskFlag: (tx) => tx.riskFlag.count(),
  Notification: (tx) => tx.notification.count(),
  AuditLog: (tx) => tx.auditLog.count(),
  LotteryDraw: (tx) => tx.lotteryDraw.count(),
  LotteryBet: (tx) => tx.lotteryBet.count(),
};

async function countAll(tx: Tx): Promise<CountSnapshot> {
  const snap = {} as CountSnapshot;
  // 顺序跑:交互式事务只有一条连接,并发发请求没有收益。
  for (const t of COUNTED_TABLES) snap[t] = await COUNTERS[t](tx);
  return snap;
}

async function readFacts(tx: Tx, target: PurgeTarget): Promise<{ facts: PurgeFacts; tenantId: string | null; drawDetail: PurgeReport['drawDetail'] }> {
  const tenants = await tx.tenant.findMany({ where: { slug: target.slug }, select: { id: true } });
  const empty: PurgeFacts = {
    slug: target.slug, tenantCount: tenants.length, expectedIssues: target.issues,
    draws: [], bets: [], userNets: [], promoProgressLeft: [], referralEarningLeft: [],
  };
  if (tenants.length !== 1) return { facts: empty, tenantId: null, drawDetail: [] };
  const tenantId = tenants[0].id;

  const draws = await tx.lotteryDraw.findMany({
    where: { tenantId, lotteryCode: target.lotteryCode, issue: { in: [...target.issues] } },
    select: { id: true, issue: true, status: true },
    orderBy: { issue: 'asc' },
  });
  const ids = draws.map((d) => d.id);
  const bets = ids.length
    ? await tx.lotteryBet.findMany({ where: { tenantId, drawId: { in: ids } }, select: { id: true, drawId: true, status: true } })
    : [];

  const nets = new Map<string, { drawId: string; userId: string; netCents: bigint }>();
  if (ids.length) {
    const journals = await tx.journalEntry.findMany({
      where: { tenantId, OR: ids.map((id) => ({ metadata: { path: ['drawId'], equals: id } })) },
      select: { metadata: true, postings: { select: { amount: true, account: { select: { type: true, userId: true } } } } },
    });
    for (const j of journals) {
      const drawId = String((j.metadata as Record<string, unknown>).drawId);
      for (const p of j.postings) {
        if (p.account.type !== 'USER' || !p.account.userId) continue;
        const key = `${drawId}|${p.account.userId}`;
        const cur = nets.get(key) ?? { drawId, userId: p.account.userId, netCents: 0n };
        cur.netCents += p.amount;
        nets.set(key, cur);
      }
    }
  }
  const userIds = [...new Set([...nets.values()].map((n) => n.userId))];
  const users = userIds.length
    ? await tx.user.findMany({ where: { tenantId, id: { in: userIds } }, select: { id: true, username: true } })
    : [];
  const nameOf = new Map(users.map((u) => [u.id, u.username] as const));

  const promoProgressLeft: PurgeFacts['promoProgressLeft'][number][] = [];
  const referralEarningLeft: PurgeFacts['referralEarningLeft'][number][] = [];
  for (const id of ids) {
    promoProgressLeft.push({ drawId: id, count: await tx.promoProgressEntry.count({ where: { tenantId, anchor: `draw:${id}` } }) });
    referralEarningLeft.push({ drawId: id, count: await tx.referralEarning.count({ where: { tenantId, roundId: { startsWith: `lottery:${id}:` } } }) });
  }

  const drawDetail = draws.map((d) => {
    const mine = bets.filter((b) => b.drawId === d.id);
    const betStatus: Record<string, number> = {};
    for (const b of mine) betStatus[b.status] = (betStatus[b.status] ?? 0) + 1;
    return { issue: d.issue, status: d.status, bets: mine.length, betStatus };
  });

  return {
    tenantId,
    drawDetail,
    facts: {
      ...empty,
      draws,
      bets,
      userNets: [...nets.values()].map((n) => ({ ...n, username: nameOf.get(n.userId) })),
      promoProgressLeft,
      referralEarningLeft,
    },
  };
}

/** dry-run 与 apply 共用;apply 在同一个可重复读事务里重读、重判、删、写审计、复数。 */
export async function purgeLotteryDraws(opts: PurgeOptions): Promise<PurgeReport> {
  const target = opts.target ?? { slug: PURGE_TENANT_SLUG, lotteryCode: PURGE_LOTTERY_CODE, issues: PURGE_ISSUES };
  const isolationLevel = opts.isolation === 'ReadCommitted'
    ? Prisma.TransactionIsolationLevel.ReadCommitted
    : Prisma.TransactionIsolationLevel.RepeatableRead;

  return prisma.$transaction(async (tx) => {
    const before = await countAll(tx);
    if (opts.afterBeforeCounts) await opts.afterBeforeCounts(tx);
    const { facts, tenantId, drawDetail } = await readFacts(tx, target);
    const decision = decidePurge(facts);
    const report: PurgeReport = { facts, decision, drawDetail, before };

    if (!opts.apply || decision.kind === 'nothing') return report;
    if (decision.kind === 'refuse') throw new PurgeRefusedError(decision.reasons);

    // 顺序承重:先删注单再删期次(反过来的话,中间态里注单页期号会显示为空串)。
    const delBets = await tx.lotteryBet.deleteMany({ where: { tenantId: tenantId!, drawId: { in: decision.drawIds } } });
    if (delBets.count !== decision.betIds.length) {
      throw new Error(`注单删除数 ${delBets.count} ≠ 待删 ${decision.betIds.length},已整体回滚`);
    }
    const delDraws = await tx.lotteryDraw.deleteMany({
      where: { tenantId: tenantId!, id: { in: decision.drawIds }, status: { in: ['REVERSED', 'VOIDED'] } },
    });
    if (delDraws.count !== decision.drawIds.length) {
      throw new Error(`期次删除数 ${delDraws.count} ≠ 待删 ${decision.drawIds.length},已整体回滚`);
    }
    const audit = await tx.auditLog.create({
      data: {
        tenantId: tenantId!,
        actorLabel: PURGE_ACTOR,
        action: 'lottery.purge',
        targetType: 'LotteryDraw',
        metadata: {
          prd: 'docs/prd/2026-09-13-lottery-test1-draw-purge.md',
          lotteryCode: target.lotteryCode,
          draws: drawDetail.map((d) => ({ issue: d.issue, statusBefore: d.status, bets: d.bets, betStatus: d.betStatus })),
          missingIssues: decision.missingIssues,
          deletedDraws: delDraws.count,
          deletedBets: delBets.count,
          executedAt: new Date().toISOString(),
        },
      },
      select: { id: true },
    });

    const deleted = { draws: delDraws.count, bets: delBets.count };
    const after = await countAll(tx);
    const mismatches = checkCounts(before, after, deleted);
    if (mismatches.length > 0) {
      throw new Error(`计数清单不符,已整体回滚:\n  · ${mismatches.join('\n  · ')}`);
    }
    return { ...report, after, deleted, auditId: audit.id };
  }, { isolationLevel, timeout: 60_000, maxWait: 10_000 });
}

function assertDatabase(apply: boolean, confirmProd: boolean): void {
  const url = process.env.DATABASE_URL ?? '';
  if (!url) throw new Error('拒绝执行:DATABASE_URL 为空');
  if (/betting_test/.test(url)) return;
  if (!apply) return; // dry-run 只读,任何库上都允许
  if (confirmProd) {
    console.log('⚠️  非 betting_test 库 + --confirm-prod:按你的显式确认执行。');
    return;
  }
  throw new Error(
    '拒绝执行:DATABASE_URL 不指向 betting_test。\n' +
    '  · 只想看清单:去掉 --apply(dry-run 是只读的)\n' +
    '  · 真要在线上库删:必须显式写 --apply --confirm-prod',
  );
}

function printReport(r: PurgeReport, apply: boolean): void {
  console.log(`\n── ${apply ? '执行' : 'dry-run(未写库)'} · 租户 ${r.facts.slug} · 彩种 ${PURGE_LOTTERY_CODE} ──`);
  console.log(`待删清单 ${r.facts.expectedIssues.length} 期;库里找到 ${r.drawDetail.length} 期`);
  for (const d of r.drawDetail) {
    const dist = Object.entries(d.betStatus).map(([s, n]) => `${s} ${n}`).join(' · ') || '—';
    console.log(`  · ${d.issue}  状态 ${d.status}  注单 ${d.bets}(${dist})`);
  }
  for (const n of r.facts.userNets) {
    const issue = r.facts.draws.find((d) => d.id === n.drawId)?.issue ?? n.drawId;
    console.log(`  净额 ${issue} · ${n.username ?? n.userId}:${fmtCents(n.netCents)}`);
  }
  console.log('\n计数清单(删前' + (r.after ? ' → 删后' : '') + '):');
  for (const t of COUNTED_TABLES) {
    console.log(`  ${t.padEnd(20)} ${r.before[t]}${r.after ? ` → ${r.after[t]}` : ''}`);
  }
  const d = r.decision;
  if (d.kind === 'refuse') {
    console.log(`\n❌ 前置检查不通过(${d.reasons.length} 条):`);
    for (const x of d.reasons) console.log(`  · ${x}`);
  } else if (d.kind === 'nothing') {
    console.log('\n✅ 无事可做:清单里的期号在该租户下一期都不存在(已删过)。');
  } else {
    console.log(`\n✅ 前置检查 R1–R6 全部通过:待删 ${d.drawIds.length} 期 / ${d.betIds.length} 注${d.missingIssues.length ? `;已不存在的期号 ${d.missingIssues.join(', ')}` : ''}`);
  }
  if (r.deleted) {
    console.log(`\n已删除:期次 ${r.deleted.draws} · 注单 ${r.deleted.bets};审计行 ${r.auditId}`);
    console.log('计数清单全部符合:13 张保留表相等 · AuditLog +1 · LotteryDraw / LotteryBet 按删除数减少。');
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const confirmProd = argv.includes('--confirm-prod');
  assertDatabase(apply, confirmProd);

  const r = await purgeLotteryDraws({ apply });
  printReport(r, apply);
  if (r.decision.kind === 'refuse') process.exitCode = 1;
  else if (!apply && r.decision.kind === 'purge') console.log('\n这是 dry-run。确认无误后加 --apply(线上还要 --confirm-prod)。');
}

if (process.argv[1]?.endsWith('lottery-draw-purge-test1-2026-09-13.ts')) {
  main()
    .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}
