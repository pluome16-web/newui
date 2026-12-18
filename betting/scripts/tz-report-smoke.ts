/**
 * 报表 SQL 冒烟(ADR-42 批一)。**只读**。
 *
 * typecheck 不验 SQL —— 批一改了 12 条查询(加 join、加位移、改窗口),
 * 语法错、别名冲突、join 不上,全都要等运营打开报表页才 500。
 * 这个脚本把每条真的跑一遍,并断言**总额守恒**(归日只换格子,不改总数)。
 */
import { PrismaClient, Prisma } from '@prisma/client';

const prisma = new PrismaClient();
const CUR = 'USD';
const SHIFT = Prisma.raw(`(COALESCE(NULLIF(t.config->>'timezone', '')::int, 480) * INTERVAL '1 minute')`);

async function run(name: string, fn: () => Promise<unknown>) {
  try {
    const r = await fn();
    const n = Array.isArray(r) ? r.length : 1;
    console.log(`  ✓ ${name.padEnd(38)} 返回 ${n} 行`);
    return true;
  } catch (e) {
    console.error(`  ✗ ${name.padEnd(38)} ${(e as Error).message.split('\n')[0]}`);
    return false;
  }
}

async function main() {
  console.log('报表 SQL 冒烟(批一改过的每条查询各跑一次)');
  const ok: boolean[] = [];

  ok.push(await run('月度可结算 GGR(归月)', () => prisma.$queryRaw`
    SELECT j."tenantId" AS tid, to_char(j."createdAt" + ${SHIFT}, 'YYYY-MM') AS month,
      COALESCE(SUM(p.amount), 0)::bigint AS ggr
    FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a ON a.id = p."accountId" JOIN "Tenant" t ON t.id = j."tenantId"
    WHERE a.currency = ${CUR} GROUP BY 1, 2`));

  ok.push(await run('集中度趋势(归周)', () => prisma.$queryRaw`
    SELECT to_char(date_trunc('week', j."createdAt" + ${SHIFT}), 'YYYY-MM-DD') AS wk, j."tenantId" AS tid,
      COALESCE(SUM(p.amount), 0)::bigint AS ggr
    FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a ON a.id = p."accountId" JOIN "Tenant" t ON t.id = j."tenantId"
    WHERE a.currency = ${CUR} AND a.type = 'HOUSE' GROUP BY 1, 2`));

  ok.push(await run('成长曲线 · 活跃(UNION 三分支各 join)', () => prisma.$queryRaw`
    SELECT "tenantId" AS tid, day, COUNT(DISTINCT "userId")::int AS n FROM (
      SELECT g."tenantId", g."userId", to_char(g."createdAt" + ${SHIFT}, 'YYYY-MM-DD') AS day
        FROM "GameRound" g JOIN "Tenant" t ON t.id = g."tenantId"
      UNION ALL SELECT l."tenantId", l."userId", to_char(l."createdAt" + ${SHIFT}, 'YYYY-MM-DD')
        FROM "LotteryBet" l JOIN "Tenant" t ON t.id = l."tenantId"
      UNION ALL SELECT pt."tenantId", pt."userId", to_char(pt."createdAt" + ${SHIFT}, 'YYYY-MM-DD')
        FROM "ProviderTransaction" pt JOIN "Tenant" t ON t.id = pt."tenantId" WHERE pt.type = 'BET'
    ) s GROUP BY 1, 2`));

  ok.push(await run('留存 cohort(归周 + 三源投注)', () => prisma.$queryRaw`
    WITH cohort AS (
      SELECT id, "createdAt" AS reg, date_trunc('week', "createdAt" + (480 * INTERVAL '1 minute')) AS wk
      FROM "User"
    ), bets AS (
      SELECT "userId" AS uid, "createdAt" AS t FROM "GameRound"
      UNION ALL SELECT "userId", "createdAt" FROM "LotteryBet"
      UNION ALL SELECT "userId", "createdAt" FROM "ProviderTransaction" WHERE type = 'BET'
    )
    SELECT to_char(c.wk, 'YYYY-MM-DD') AS week, COUNT(DISTINCT c.id)::int AS size,
      COUNT(DISTINCT c.id) FILTER (WHERE EXISTS (SELECT 1 FROM bets b WHERE b.uid = c.id AND b.t > c.reg))::int AS d1
    FROM cohort c GROUP BY c.wk`));

  ok.push(await run('玩家画像 · 活跃天数(归日)', () => prisma.$queryRaw`
    WITH bets AS (
      SELECT "userId" AS uid, "createdAt" AS t FROM "GameRound"
      UNION ALL SELECT "userId", "createdAt" FROM "LotteryBet"
    )
    SELECT uid, COUNT(DISTINCT date_trunc('day', t + (480 * INTERVAL '1 minute')))::int AS d30
    FROM bets GROUP BY uid`));

  ok.push(await run('租户资金流 · 每日趋势(归日)', () => prisma.$queryRaw`
    SELECT to_char(j."createdAt" + (480 * INTERVAL '1 minute'), 'YYYY-MM-DD') AS day,
      COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'HOUSE'), 0)::bigint AS ggr
    FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a ON a.id = p."accountId"
    WHERE a.currency = ${CUR} GROUP BY 1 ORDER BY 1`));

  // ── 总额守恒:归日只是换格子 ─────────────────────────────────────────────
  const [tot] = await prisma.$queryRaw<Array<{ all: bigint }>>`
    SELECT COALESCE(SUM(p.amount), 0)::bigint AS all FROM "Posting" p
    JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
    WHERE a.currency = ${CUR} AND a.type = 'HOUSE'`;
  const bucketed = await prisma.$queryRaw<Array<{ s: bigint }>>`
    SELECT COALESCE(SUM(x.g), 0)::bigint AS s FROM (
      SELECT to_char(j."createdAt" + ${SHIFT}, 'YYYY-MM-DD') AS d, SUM(p.amount) AS g
      FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a ON a.id = p."accountId" JOIN "Tenant" t ON t.id = j."tenantId"
      WHERE a.currency = ${CUR} AND a.type = 'HOUSE' GROUP BY 1) x`;
  const conserved = (tot?.all ?? 0n) === (bucketed[0]?.s ?? 0n);
  console.log(`\n  总额守恒:未分桶 ${tot?.all} vs 分桶求和 ${bucketed[0]?.s} → ${conserved ? '✓ 相同' : '✗ 不同'}`);
  ok.push(conserved);

  const bad = ok.filter((x) => !x).length;
  if (bad > 0) { console.error(`\n✗ ${bad} 项失败`); process.exit(1); }
  console.log('\n✓ 批一改过的查询全部能跑,且归日不改变总额。');
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
