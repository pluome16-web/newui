/**
 * 报表归日口径「改前 vs 改后」对比(ADR-42 批一)。**只读**,不写任何表。
 *
 * ── 这个脚本回答的问题 ──────────────────────────────────────────────────────
 * 批一是六批里**唯一会让运营在后台看到数字变化**的一批。变化不是缺陷,是修复:
 * 现状本身就是自相矛盾的 —— 租户报表的**窗口**按服务器钟(UTC+8)取,
 * 而**归日**按 UTC(`to_char(createdAt, 'YYYY-MM-DD')` 不带位移),
 * 于是「最近 7 天」这个窗口里的流水,被按另一把尺子分进了 7 个桶。
 *
 * 表现:UTC+8 租户每天 00:00–08:00 的流水会被记到**前一天**。
 * 玩家凌晨充的钱,运营在"昨天"那一格里看到 —— 而返水、概览、返现全都按 UTC+8 归日。
 * 同一笔钱在不同页面属于不同的一天,且没有任何东西会报错。
 *
 * 用法:`npx tsx scripts/tz-report-diff.ts`
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const CUR = 'USD';
const DAYS = 30;

function tzOf(config: unknown): number {
  const cfg = config as Record<string, unknown> | null;
  const v = cfg && typeof cfg.timezone === 'number' ? cfg.timezone : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : 480;
}

const usd = (cents: bigint) => `$${(Number(cents) / 100).toFixed(2)}`;

async function main() {
  const tenants = await prisma.tenant.findMany({ select: { id: true, slug: true, config: true } });
  if (tenants.length === 0) {
    console.error('✗ 库里一个租户都没有 —— 没有可对比的东西');
    process.exit(1);
  }

  for (const t of tenants) {
    const tz = tzOf(t.config);
    console.log(`\n=== 租户 ${t.slug}(时区 UTC${tz >= 0 ? '+' : ''}${tz / 60})· 最近 ${DAYS} 天 ===`);

    // 同一份数据、同一个窗口,两种归日:UTC(现状) vs 租户钟(改后)。
    const rows = await prisma.$queryRaw<Array<{
      day_utc: string; day_tz: string; dep: bigint; wd: bigint; ggr: bigint;
    }>>`
      SELECT
        to_char(j."createdAt", 'YYYY-MM-DD') AS day_utc,
        to_char(j."createdAt" + (${tz} * INTERVAL '1 minute'), 'YYYY-MM-DD') AS day_tz,
        COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type = 'DEPOSIT'), 0)::bigint AS dep,
        COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type = 'WITHDRAWAL'), 0)::bigint AS wd,
        COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'HOUSE' AND j.type IN ('BET', 'PAYOUT')), 0)::bigint AS ggr
      FROM "Posting" p
      JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a ON a.id = p."accountId"
      WHERE j."tenantId" = ${t.id}
        AND j."createdAt" >= (now() - (${DAYS} || ' days')::interval)
        AND a.currency = ${CUR}
      GROUP BY 1, 2 ORDER BY 1, 2`;

    if (rows.length === 0) { console.log('  (窗口内没有账本流水)'); continue; }

    // 按两种规则各自汇总到日
    const byUtc = new Map<string, { dep: bigint; wd: bigint; ggr: bigint }>();
    const byTz = new Map<string, { dep: bigint; wd: bigint; ggr: bigint }>();
    const add = (m: Map<string, { dep: bigint; wd: bigint; ggr: bigint }>, k: string, r: typeof rows[number]) => {
      const cur = m.get(k) ?? { dep: 0n, wd: 0n, ggr: 0n };
      m.set(k, { dep: cur.dep + r.dep, wd: cur.wd + r.wd, ggr: cur.ggr + r.ggr });
    };
    for (const r of rows) { add(byUtc, r.day_utc, r); add(byTz, r.day_tz, r); }

    // 只列**会变**的日子 —— 全列出来的话真正的差异会淹在一堆相同的行里。
    const days = [...new Set([...byUtc.keys(), ...byTz.keys()])].sort();
    const moved = days.filter((d) => {
      const a = byUtc.get(d) ?? { dep: 0n, wd: 0n, ggr: 0n };
      const b = byTz.get(d) ?? { dep: 0n, wd: 0n, ggr: 0n };
      return a.dep !== b.dep || a.wd !== b.wd || a.ggr !== b.ggr;
    });

    console.log(`  窗口内共 ${days.length} 个日期桶,其中 ${moved.length} 个的数字会变:`);
    if (moved.length === 0) { console.log('  (这段时间没有跨日界的流水 —— 数字不会变)'); continue; }

    console.log('  日期        │ 改前(UTC 归日)                │ 改后(租户钟归日)');
    console.log('  ───────────┼───────────────────────────────┼──────────────────────────────');
    for (const d of moved) {
      const a = byUtc.get(d) ?? { dep: 0n, wd: 0n, ggr: 0n };
      const b = byTz.get(d) ?? { dep: 0n, wd: 0n, ggr: 0n };
      const fmt = (x: typeof a) => `充${usd(-x.dep).padStart(10)} 提${usd(x.wd).padStart(9)} GGR${usd(x.ggr).padStart(9)}`;
      console.log(`  ${d} │ ${fmt(a)} │ ${fmt(b)}`);
    }

    // 总额必须守恒 —— 归日只是把同一批钱分到不同的桶,不该凭空多出或少掉。
    const sum = (m: Map<string, { dep: bigint; wd: bigint; ggr: bigint }>) =>
      [...m.values()].reduce((s, v) => ({ dep: s.dep + v.dep, wd: s.wd + v.wd, ggr: s.ggr + v.ggr }), { dep: 0n, wd: 0n, ggr: 0n });
    const su = sum(byUtc); const st = sum(byTz);
    const conserved = su.dep === st.dep && su.wd === st.wd && su.ggr === st.ggr;
    console.log(`  总额守恒检查:${conserved ? '✓ 两种归日的合计完全相同(钱只是换了格子)' : '✗ 合计不同 —— 归日逻辑有 bug'}`);
    if (!conserved) process.exitCode = 1;
  }

  console.log('\n说明:改前的「窗口」已经是租户钟(UTC+8),而「归日」是 UTC —— 两者本身就打架。');
  console.log('     批一把归日也切到租户钟,同一笔钱在报表、返水、概览、返现里从此属于同一天。');
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
