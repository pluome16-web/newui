import 'server-only';
import type { Tenant, RiskSeverity } from '@prisma/client';
import { prisma } from './prisma';
import { riskRules, linkedAccountCount } from './risk';
import { SEVERITY_RANK } from './riskDedupeSpec';
import { memberMoneyTotals } from './memberMoneyTotals';

// Risk scoring & profiling: aggregate a user's risk signals into a 0-100 score +
// band (low/medium/high). Pure aggregation over existing data (open risk cases,
// deposits, account age) — no new capture. Read-time (no cron). The score
// powers decisions (high-risk → force withdrawal review, sort/flag in the list).
//
// ── 旗标分按「未结案件的类别」算,不按条数(2026-09-19,战役「风控与审计整改」批 2 · T23)──
// PRD `docs/prd/2026-09-18-risk-case-model.md` §3.2。改前:每条未处理标记都计分 ——
// 一个每分钟下大注的**正常大户**几分钟被刷成高风险(每笔提现强制人工 · 营销硬拦 · 群发剔除)。
// T22 已让行为型「同一玩家同一类只有一个未结案件」,这里把计分口径对齐:
// **看有几类未结案件,不看有几行**(同类多行 —— 含 T22 之前留下的存量重复行 —— 只计一次,取该类最高严重度)。
//
// 同批去掉两项(PO 批,D-343 Q2):「充值退单 / 冲正」(与 `chargeback` 案件重复计分)与
// 「充提比偏高」(与 `pass_through` 案件同一关注点)。**权重(高 20 / 中 8 / 低 2)、
// 默认阈值 60、中档 = 阈值一半,一律没动** —— 现在没有真实数据,不凭空重新校准;
// 要更敏感,运营在**现有**的「风控规则」页把高风险阈值调低。
// 后果如实写明:凑够默认 60 分需要约三类不同的高危未结案件,「高」比改前难触发(PRD §3.2 · §10)。
//
// **KYC 旧桩已于 2026-08-03 删除(ADR-31;2026-09-10 改判为后期重做)。** 原来这里有一条「KYC 未通过 +12」,
// 而认证状态**全库零写入路径** —— 于是每个玩家恒定背同样的 12 分,对"谁比谁更危险"
// 零贡献,只是把所有人整体抬高。它不是信号,是常数偏移。
//
// ⚠️ 删掉它**等于把高危门槛还原成配置写的那个数**:原来人人 +12,`highThreshold=60`
// 实际只需要另外 48 分;现在要真的凑够 60。中风险门槛(阈值一半)同理。
// 判定因此变严 —— 想维持旧的宽严,应当把租户配置里的阈值调低 12,而不是把这条加回来。

export type RiskBand = 'low' | 'medium' | 'high';

export interface RiskFactor { key: string; label: string; points: number; detail: string }

// Weights (points). Total is clamped to 0-100. Kept as constants for a defensible
// baseline; the high-band threshold is tenant-configurable.
//
// ⚠️ 这三档权重是**按类别**给的,不是按标记行数 —— 见 `computeScore`。
const W = {
  flagHigh: 20, flagMedium: 8, flagLow: 2,
  newLargeDeposit: 10, // account < 3d old and deposited ≥ $1000
};
const NEW_ACCOUNT_DAYS = 3;
const NEW_LARGE_DEPOSIT_CENTS = 100_000; // $1000

/** 一条未结风控标记里**计分要用的那两格**(读侧 `groupBy` 与它逐字对应)。 */
export interface OpenFlagSignal {
  /** `RiskFlag.type`。同一类型的多行只计一次 —— 分组键就是它。 */
  type: string;
  severity: RiskSeverity;
}

export interface Signals {
  /** 该玩家**全部未结**标记(行为型 + 事件型一视同仁),原样喂进来,去重与取高在算分函数里做。 */
  openFlags: ReadonlyArray<OpenFlagSignal>;
  depositedCents: number;
  ageDays: number;
}

function bandOf(score: number, highThreshold: number): RiskBand {
  if (score >= highThreshold) return 'high';
  if (score >= Math.round(highThreshold / 2)) return 'medium';
  return 'low';
}

/**
 * **全站唯一的算分函数**。五个读口径都经它:提现路由实时算分(`riskBandOf`)·
 * 6 小时物化档刷新(`refreshRiskBands`)· 用户列表(`adminUserList`)·
 * 玩家 360(`profile360`)· 风险画像抽屉(`getRiskProfile`)—— 后三者经 `scoreUsers`。
 * 接线由 `test/riskBandDualRead.test.ts` 逐个落点钉住,行为由 `test/riskScoreByCase.test.ts` 喂真实形状跑。
 *
 * 旗标分:**按类型分组,每类只计一次,取该类里最高的严重度**(T23)。
 * 同类多行(含存量重复未结行)只算一份 —— 这正是「正常大户被刷成高风险」那条的根治处。
 */
export function computeScore(sig: Signals, highThreshold: number): { score: number; band: RiskBand; factors: RiskFactor[] } {
  const factors: RiskFactor[] = [];
  const worstByType = new Map<string, RiskSeverity>();
  for (const f of sig.openFlags) {
    const cur = worstByType.get(f.type);
    if (cur === undefined || SEVERITY_RANK[f.severity] > SEVERITY_RANK[cur]) worstByType.set(f.type, f.severity);
  }
  const kinds = { HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const s of worstByType.values()) kinds[s] += 1;
  const flagPts = kinds.HIGH * W.flagHigh + kinds.MEDIUM * W.flagMedium + kinds.LOW * W.flagLow;
  // 文案说「几类」而不是「几条」—— 抽屉里的这一行要与新口径对得上,否则运营会拿它去数告警行数。
  if (flagPts > 0) factors.push({ key: 'flags', label: '未结风险类别', points: flagPts, detail: `${worstByType.size} 类 · 高 ${kinds.HIGH} · 中 ${kinds.MEDIUM} · 低 ${kinds.LOW}` });
  if (sig.ageDays < NEW_ACCOUNT_DAYS && sig.depositedCents >= NEW_LARGE_DEPOSIT_CENTS) {
    factors.push({ key: 'newLargeDeposit', label: '新号大额充值', points: W.newLargeDeposit, detail: `账户 ${sig.ageDays} 天 · 已充 $${Math.round(sig.depositedCents / 100)}` });
  }
  const score = Math.max(0, Math.min(100, factors.reduce((s, f) => s + f.points, 0)));
  return { score, band: bandOf(score, highThreshold), factors };
}

// Batch score for a page of users (efficient: a handful of groupBy queries).
export async function scoreUsers(
  tenant: Tenant,
  users: { id: string; createdAt: Date }[],
  now = new Date(),
): Promise<Map<string, { score: number; band: RiskBand }>> {
  const out = new Map<string, { score: number; band: RiskBand }>();
  if (users.length === 0) return out;
  const ids = users.map((u) => u.id);
  const highThreshold = riskRules(tenant).scoring.highThreshold;

  // 两次聚合就够了。**退单计数与提现求和已随那两项因子一起删掉**(T23)——
  // 留着它们不只是白查,下一个人看到查询还在会以为口径还在用它们。
  // 充值总额留着:「新号大额充值」那一项还要它。
  const [flagRows, depRows] = await Promise.all([
    prisma.riskFlag.groupBy({ by: ['userId', 'type', 'severity'], where: { tenantId: tenant.id, userId: { in: ids }, status: 'OPEN' } }),
    prisma.depositOrder.groupBy({ by: ['userId'], where: { tenantId: tenant.id, userId: { in: ids }, status: 'CREDITED' }, _sum: { creditedUsdCents: true } }),
  ]);

  const flagMap = new Map<string, OpenFlagSignal[]>();
  for (const r of flagRows) {
    const arr = flagMap.get(r.userId) ?? [];
    arr.push({ type: r.type, severity: r.severity });
    flagMap.set(r.userId, arr);
  }
  const depMap = new Map(depRows.map((r) => [r.userId, Number(r._sum.creditedUsdCents ?? 0n)]));

  for (const u of users) {
    const sig: Signals = {
      openFlags: flagMap.get(u.id) ?? [],
      depositedCents: depMap.get(u.id) ?? 0,
      ageDays: (now.getTime() - new Date(u.createdAt).getTime()) / 86_400_000,
    };
    const { score, band } = computeScore(sig, highThreshold);
    out.set(u.id, { score, band });
  }
  return out;
}

export interface RiskProfile {
  score: number;
  band: RiskBand;
  factors: RiskFactor[];
  stats: {
    depositedUsd: number;
    withdrawnUsd: number;
    wageredUsd: number;
    openFlags: number;
    chargebacks: number;
    linkedAccounts: number;
    accountAgeDays: number;
  };
}

// Full single-user profile for the operator drawer.
export async function getRiskProfile(tenant: Tenant, userId: string, now = new Date()): Promise<RiskProfile | null> {
  const user = await prisma.user.findFirst({
    where: { id: userId, tenantId: tenant.id },
    select: { createdAt: true },
  });
  if (!user) return null;

  // `chargebacks` / `money` 只喂抽屉的信息栏(累计提现 · 总投注 · 充值退单),**不参与计分**(T23 去掉了那两项因子)。
  // 累计提现与总投注读 `memberMoneyTotals` —— 与用户详情的资金汇总**同一份**(PRD 2026-10-03-member-funds-and-ledger §3.3)。
  // 勘误(2026-10-03):原来提现按「审核中 + 已完成」(还漏了打款中)、流水读 `User.wageredPoints`
  // (只有自研与六合彩往里写,三方一笔不算),两个数都与资金汇总对不上。
  const [flagRows, chargebacks, dep, money, openFlags, linked] = await Promise.all([
    prisma.riskFlag.groupBy({ by: ['type', 'severity'], where: { tenantId: tenant.id, userId, status: 'OPEN' } }),
    prisma.depositOrder.count({ where: { tenantId: tenant.id, userId, status: 'REVERSED' } }),
    prisma.depositOrder.aggregate({ _sum: { creditedUsdCents: true }, where: { tenantId: tenant.id, userId, status: 'CREDITED' } }),
    memberMoneyTotals(tenant, userId, { gte: new Date(0), lt: now }),
    prisma.riskFlag.count({ where: { tenantId: tenant.id, userId, status: 'OPEN' } }),
    linkedAccountCount(tenant, userId),
  ]);

  const openFlagSignals: OpenFlagSignal[] = flagRows.map((r) => ({ type: r.type, severity: r.severity }));
  const depositedCents = Number(dep._sum.creditedUsdCents ?? 0n);
  const withdrawnCents = Number(money.completedWithdrawalCents);
  const ageDays = (now.getTime() - new Date(user.createdAt).getTime()) / 86_400_000;

  const { score, band, factors } = computeScore(
    { openFlags: openFlagSignals, depositedCents, ageDays },
    riskRules(tenant).scoring.highThreshold,
  );

  return {
    score, band, factors,
    stats: {
      depositedUsd: Math.round(depositedCents) / 100,
      withdrawnUsd: Math.round(withdrawnCents) / 100,
      wageredUsd: Math.round(Number(money.stakeCents)) / 100,
      openFlags,
      chargebacks,
      linkedAccounts: linked,
      accountAgeDays: Math.floor(ageDays),
    },
  };
}

// Single-user band for the withdrawal gate (high-risk → force review).
//
// **实时口径,刻意不改读物化列**(#156 / plan §11 P1-6):提现是低频、且是安全判定 ——
// 用一个可能几小时前算的档去放行提现,是把"延迟"换到了不该省的地方。营销硬闸走物化列
// (见下方 materializedRiskBands)。
//
// 两条口径分工不同、**算分必须同源**,各由一处钉住:
// · 「提现走实时、不许改读物化列」—— `scripts/e2e-risk-band.ts` ⑦(源码级);
// · 「实时与物化经同一个 `computeScore`」—— `test/riskBandDualRead.test.ts`。
// ⚠️ 勘误(2026-09-19 T23):本注释原写「两条口径由 test/riskBandDualRead.test.ts 钉死」,
// 而**那个文件当时并不存在** —— 一句指着不存在测试的「已钉死」比写「未钉」更糟,
// 它让人不再去查。该文件已于 T23 补出来,断言的正是上面第二条。
export async function riskBandOf(tenant: Tenant, userId: string): Promise<RiskBand> {
  const u = await prisma.user.findFirst({ where: { id: userId, tenantId: tenant.id }, select: { id: true, createdAt: true } });
  if (!u) return 'low';
  const map = await scoreUsers(tenant, [u]);
  return map.get(userId)?.band ?? 'low';
}

// ---------------------------------------------------------------------------
// 物化档(#156):营销引擎的高频读口径
// ---------------------------------------------------------------------------

/** 一批用户的物化风控档。**每事件一次查询、所有规则共享** —— 这正是 §3.4b 要求的
 *  「player 快照单次 User 查询,禁止 per-rule 查询」。允许延迟,新鲜度看 riskBandAt。 */
export async function materializedRiskBands(tenantId: string, userIds: string[]): Promise<Map<string, RiskBand>> {
  if (userIds.length === 0) return new Map();
  const rows = await prisma.user.findMany({
    where: { tenantId, id: { in: userIds } },
    select: { id: true, riskBand: true },
  });
  return new Map(rows.map((r) => [r.id, r.riskBand as RiskBand]));
}

/** 刷新一个租户的物化档。分批扫描,批内复用 `scoreUsers` 的聚合(与列表页同一算法)。
 *
 *  **只写发生变化的行**:User 表在捕获链上(未排除),无脑全量 update 会让自托管每轮
 *  刷新产出等于用户数的 OutboxEvent —— 一个纯读的维护任务不该制造上报洪水。 */
export async function refreshRiskBands(
  tenant: Tenant, opts: { batchSize?: number; now?: Date } = {},
): Promise<{ scanned: number; changed: number }> {
  const batchSize = opts.batchSize ?? 500;
  const now = opts.now ?? new Date();
  let cursor: string | undefined;
  let scanned = 0, changed = 0;

  for (;;) {
    const batch = await prisma.user.findMany({
      where: { tenantId: tenant.id },
      select: { id: true, createdAt: true, riskBand: true },
      orderBy: { id: 'asc' },
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (batch.length === 0) break;
    scanned += batch.length;
    cursor = batch[batch.length - 1].id;

    const scored = await scoreUsers(tenant, batch, now);
    // 按目标档分组,一档一条 updateMany —— 避免 N 条单行 update。
    const byBand = new Map<RiskBand, string[]>();
    for (const u of batch) {
      const band = scored.get(u.id)?.band ?? 'low';
      if (band === u.riskBand) continue; // 未变:不写,不产捕获事件
      const arr = byBand.get(band) ?? [];
      arr.push(u.id);
      byBand.set(band, arr);
    }
    for (const [band, ids] of byBand) {
      await prisma.user.updateMany({ where: { tenantId: tenant.id, id: { in: ids } }, data: { riskBand: band, riskBandAt: now } });
      changed += ids.length;
    }
    if (batch.length < batchSize) break;
  }
  return { scanned, changed };
}

/** 全租户刷新(scheduler job)。逐租户串行:这是维护任务,不与在线路径抢连接。 */
export async function refreshRiskBandsAll(now = new Date()): Promise<{ tenants: number; scanned: number; changed: number; oldestBandChangeAgeHours: number }> {
  const tenants = await prisma.tenant.findMany({ where: { status: 'ACTIVE' } });
  let scanned = 0, changed = 0;
  for (const t of tenants) {
    const r = await refreshRiskBands(t, { now });
    scanned += r.scanned; changed += r.changed;
  }
  // ⚠️ **勘误(2026-08-26):这个数不是「刷新掉队」的信号,别拿它当告警判据。**
  // 时间戳只在**档位真的变了**时才写(未变的行 `continue`,避免写放大与捕获事件),
  // 所以一个档位长期稳定的玩家,他的时间戳永远停在最后一次变化 —— 这个数
  // **随时间无限增长,与刷新健不健康无关**。据它报黄会得到一行"永远黄着的卡",
  // 而本项目明文禁止那种(一页里有一行永远黄的,整页就没人看了)。
  // **真正的掉队信号已经有了**:任务表按 `cronSpec.classifyCron` 的间隔判「延迟」。
  // 本字段保留的意义只剩一个:回填/排查时看一眼"最老的一次档位变更有多久"。
  const oldest = await prisma.user.findFirst({ where: { riskBandAt: { not: null } }, orderBy: { riskBandAt: 'asc' }, select: { riskBandAt: true } });
  const oldestBandChangeAgeHours = oldest?.riskBandAt ? Math.round((now.getTime() - oldest.riskBandAt.getTime()) / 3_600_000) : 0;
  return { tenants: tenants.length, scanned, changed, oldestBandChangeAgeHours };
}
