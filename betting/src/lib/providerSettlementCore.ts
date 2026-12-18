import 'server-only';
import { prisma } from './prisma';

// 游戏方结算的**供应商无关层**(T14,PRD `2026-09-05-elitehubz-production-readiness.md` §3.7 B3)。
//
// 从 `cryptogameSettlement.ts` 抽出来的四件事:**归日 · 分桶 · 日聚合 · 日单扫描**。
// **判定在 `providerSettlementSpec.ts`(纯层),取数与落库在这里** —— 分开是因为前者
// 直接决定钱数,必须能被单测喂数据跑;本文件因为要 import prisma 而顶着 `server-only`。
// 它们本来就与「是哪一家供应商」无关,只是当年只有一家,所以把 cryptogame 的口径写死了。
//
// ── 为什么必须参数化归日,而不是复用一把尺子 ────────────────────────────────
// **两家的结算日界不同**,而且这件事没有报错面:
//   · cryptogame:UTC+8(对方 v1.1 §10 口径 A,`roundSettleTime` 按 UTC+8 取自然日)
//   · EliteHubz :GMT+0(对方 Bet Data 的 `SettleDate`,PRD P-11)
// 写死任何一个,另一家**每天首尾两批注单都会错日** —— 而金额侧完全正常、总额也对得上,
// 一句报错都没有,只有拿两家的日单去和对方逐日核才看得出来。这正是本文件存在的理由:
// 归日是**入参**,不是常量。两家各有一条断言钉着(`test/providerSettlementSpec.test.ts`)。
//
// ── 只搬不改行为 ────────────────────────────────────────────────────────────
// 本次重构不改任何口径。安全网是 `scripts/e2e-cryptogame-settlement.ts`(必须原样绿),
// 外加一份「同一夹具改前改后逐字段相同」的对比(见 CHANGELOG)。
//
// ── 金额 ────────────────────────────────────────────────────────────────────
// 一律 BigInt 最小单位(USD 分),禁浮点(`.claude/rules/money-and-ledger.md`)。

// 判定层(归日日历 / 分桶 / 回滚窗口 / 分成率 / 陈年判定)全在 `providerSettlementSpec.ts`,
// 那份**无 IO 无 server-only**,单测直接喂数据跑。这里原样再导出,调用方只 import 一处。
export * from './providerSettlementSpec';
import {
  bucketDayRows, rollbackInDayWindow,
  type SettleCalendar, type DayRow, type DailyAggregate,
} from './providerSettlementSpec';

/**
 * 某家供应商某个结算日的我方汇总(自己的账自己先算)。
 *
 * 分流判定全在 `bucketDayRows`(纯函数);这里只负责**一次取数**与**租户名快照**。
 *
 * ⚠️ **搬运时重新问过的一件事(纪律「搬运 = 未审视」)**:这条查询把**一整天**的三方流水
 * 一次性拉进内存,**没有分页**。今天没问题(单日几千行),规模翻十倍就不是了 ——
 * 而且它每小时被调 7 次(cryptogame 的回看窗口)。**这次不改**:改成分页会动到
 * 「各租户之和 = 当日总额是结构性成立的」那条不变量(它靠一次遍历成立),
 * 而本单的硬闸是「只搬不改行为」。登记在 `.claude/rules/change-discipline.md` 的
 * 「规模 = 极小」那一行:存量缓,先用 bench 量出真实曲线再定改哪条。
 */
export async function aggregateProviderDay(input: {
  provider: string;
  settleDate: string;
  calendar: SettleCalendar;
  orphanPrefix: string;
}): Promise<DailyAggregate> {
  const { provider, settleDate, calendar, orphanPrefix } = input;
  const [start, end] = calendar.dayWindowUtc(settleDate);

  // **一次取全**(2026-08-06 成本分摊批:原来是三条独立查询)。
  // 两个窗口的并集 —— 正常行按归日进窗,孤儿与未归日按落库时间进窗。
  // 这会多取到「归日在别天、恰好在本窗落库」的正常行,由 `bucketDayRows` 丢掉(那里有单测钉着)。
  // 两条 where 分支各自有索引(`[provider, roundSettleTime]` / `[provider, createdAt]`),
  // Postgres 才走得了 BitmapOr —— 少任一条会退化成全表扫,而本函数每小时跑 7 次。
  const rows = await prisma.providerTransaction.findMany({
    where: {
      provider,
      OR: [
        { roundSettleTime: { gte: start, lt: end } },
        { createdAt: { gte: start, lt: end } },
      ],
    },
    select: {
      type: true, amount: true, gameCode: true, userId: true, tenantId: true,
      txRef: true, roundSettleTime: true, createdAt: true,
    },
  });

  const b = bucketDayRows(rows as DayRow[], {
    windowStart: start, windowEnd: end, orphanPrefix,
    rollbackInDay: (rst, landed) => rollbackInDayWindow(calendar, rst, landed),
  });

  // 租户名**快照**:凭据要显示当时的名字。只存 ID 的话,租户改名后历史显示新名(不对)、
  // 删除后显示裸 ID(不可读)。只查本日出现过的那几个租户,量极小。
  const ids = [...b.byTenant.keys()];
  const tenants = ids.length
    ? await prisma.tenant.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, slug: true } })
    : [];
  const nameBy = new Map(tenants.map((t) => [t.id, t]));

  return {
    settleDate,
    turnoverCents: b.turnoverCents,
    payoutCents: b.payoutCents,
    ggrCents: b.ggrCents,
    betCount: b.betCount,
    playerCount: b.playerCount,
    orphanRefundCents: b.orphanRefundCents,
    orphanRefundCount: b.orphanRefundCount,
    unattributedCents: b.unattributedCents,
    unattributedCount: b.unattributedCount,
    lateRollbackCents: b.lateRollbackCents,
    lateRollbackCount: b.lateRollbackCount,
    byGame: b.byGame,
    byTenant: {
      tenants: ids.map((id) => {
        const v = b.byTenant.get(id)!;
        return {
          tenantId: id,
          name: nameBy.get(id)?.name ?? id,
          slug: nameBy.get(id)?.slug ?? id,
          turnoverCents: v.turnoverCents.toString(),
          payoutCents: v.payoutCents.toString(),
          ggrCents: (v.turnoverCents - v.payoutCents).toString(),
          betCount: v.betCount,
          orphanRefundCents: v.orphanRefundCents.toString(),
          unattributedCents: v.unattributedCents.toString(),
          lateRollbackCents: v.lateRollbackCents.toString(),
        };
      }),
    },
  };
}

// ══════════════════════════════════════════════════════════════════════════
// 日单扫描
// ══════════════════════════════════════════════════════════════════════════

/** 一轮日单扫描的结果。`byFlag` 按各家自己的差异枚举计数(本层不认识那些取值)。 */
export interface DaySweepOutcome {
  scanned: number;
  pulled: number;
  failed: number;
  byFlag: Record<string, number>;
}

/**
 * 逐日跑一遍,**单日失败不打断整轮**。
 *
 * 局部失败刻意不冒泡 —— 一天拉不到不该连累另外六天。代价是失败会降级成返回值里的一个数字,
 * 所以 `failed` 必须被调用方接到看得见的地方(本项目的 `CronOutcome.degraded`),
 * 否则就是「没抛异常 = 一切正常」那一类恒绿(纪律登记在案)。
 */
export async function sweepDays(
  days: string[],
  run: (day: string) => Promise<{ pulled: boolean; diffFlag: string }>,
): Promise<DaySweepOutcome> {
  const out: DaySweepOutcome = { scanned: 0, pulled: 0, failed: 0, byFlag: {} };
  for (const d of days) {
    out.scanned++;
    try {
      const r = await run(d);
      if (r.pulled) out.pulled++; else out.failed++;
      out.byFlag[r.diffFlag] = (out.byFlag[r.diffFlag] ?? 0) + 1;
    } catch {
      out.failed++; // 该日跳过,下轮补;不中断整轮
    }
  }
  return out;
}

