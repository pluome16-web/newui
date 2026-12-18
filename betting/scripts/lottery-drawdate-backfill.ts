// 存量回填:给 `LotteryDraw` 补「开奖日期」(T21,PRD 2026-09-12-lottery-draw-date §3.5)。
//
// 用法(**默认 dry-run,不写库**):
//   npx tsx scripts/lottery-drawdate-backfill.ts
//   npx tsx scripts/lottery-drawdate-backfill.ts --apply
//
// 口径:`drawDate` = 该期 `closeAt` 按 **UTC+8(香港)** 落在哪一天,走 `lotteryDayOf` ——
// 与读侧兜底 `drawDateOrFallback`、与建期表单的默认值**是同一条算法**,各写一遍必漂。
//
// ⚠️ 这与「今天事实上在用的近似」**不完全相同**:今天是拿 `closeAt` 这个**时刻**去比年界,
// 而回填写的是「那一天」。绝大多数期次结果一致,差异只可能出现在 `closeAt` 落在 UTC+8 日界
// 附近的期次上 —— 那些**单独列出来给运营看一眼**,不静默改写(PRD §3.5)。
//
// **幂等**:只写 `drawDate IS NULL` 的行,重跑一次改 0 行(先例 `scripts/rewards-backfill.ts`)。
// **不重算 `mappings`**(Q-4 = A):已结算期次改生肖年会让历史展示与当时的结算判定不一致。

import { prisma } from '../src/lib/prisma';
import { lotteryDayOf, LOTTERY_DAY_TZ_OFFSET_MIN } from '../src/lib/lotteryConfig';

/** `closeAt` 在 UTC+8 的墙钟小时;0 或 23 = 贴着日界,回填结果最可能与旧近似不同。 */
function hkHour(closeAt: Date): number {
  return new Date(closeAt.getTime() + LOTTERY_DAY_TZ_OFFSET_MIN * 60_000).getUTCHours();
}

export async function backfillDrawDate(apply: boolean): Promise<{ found: number; written: number; nearBoundary: number }> {
  // 全租户扫(这是一次性的数据修复,不是请求路径);逐租户打印,运营看得出是谁的期次。
  const rows = await prisma.lotteryDraw.findMany({
    where: { drawDate: null },
    select: { id: true, tenantId: true, lotteryCode: true, issue: true, closeAt: true, status: true },
    orderBy: { closeAt: 'asc' },
  });
  const nearBoundary = rows.filter((r) => { const h = hkHour(r.closeAt); return h === 0 || h === 23; });

  console.log(`开奖日期为空的期次:${rows.length} 条${apply ? '(本次会写库)' : '(dry-run,不写库)'}`);
  for (const r of rows) {
    console.log(`  ${r.tenantId} ${r.lotteryCode} ${r.issue} [${r.status}] closeAt=${r.closeAt.toISOString()} → drawDate=${lotteryDayOf(r.closeAt)}`);
  }
  if (nearBoundary.length > 0) {
    // 单独列一遍:这些是「按时刻」与「按那一天」最可能给出不同答案的期次,请运营自己核一眼。
    console.log(`\n⚠️ 其中 ${nearBoundary.length} 条的截止时间贴着香港日界(当地 23 点或 0 点),请逐条核对回填出来的日期是不是真实开奖日:`);
    for (const r of nearBoundary) {
      console.log(`  ${r.tenantId} ${r.issue} closeAt(香港)=${new Date(r.closeAt.getTime() + LOTTERY_DAY_TZ_OFFSET_MIN * 60_000).toISOString().replace('Z', '+08')} → ${lotteryDayOf(r.closeAt)}`);
    }
  }

  let written = 0;
  if (apply) {
    for (const r of rows) {
      // 条件里带 `drawDate: null`:两个人同时跑、或与建期并发时,后手不覆盖已有值。
      const res = await prisma.lotteryDraw.updateMany({
        where: { id: r.id, drawDate: null }, data: { drawDate: lotteryDayOf(r.closeAt) },
      });
      written += res.count;
    }
  }
  return { found: rows.length, written, nearBoundary: nearBoundary.length };
}

async function main() {
  const apply = process.argv.includes('--apply');
  const res = await backfillDrawDate(apply);
  console.log(`\n结果:命中 ${res.found} 条,写入 ${res.written} 条,贴日界 ${res.nearBoundary} 条。`);
  if (!apply) console.log('这是 dry-run。确认无误后加 --apply 再跑一次。');
  const left = await prisma.lotteryDraw.count({ where: { drawDate: null } });
  console.log(`复查:开奖日期仍为空的期次 = ${left}`);
}

if (process.argv[1] && process.argv[1].includes('lottery-drawdate-backfill')) {
  main().then(() => prisma.$disconnect()).catch((e) => { console.error(e); process.exit(1); });
}
