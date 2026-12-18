// T30 探针:缺年配置下「建期 / 历史导入」逐日结果。修前修后各跑一次,同一份脚本。
// 只连 betting_test;夹具租户自建,两条出口都删(runE2E + trackTenant)。
// 年界配置**直接写库**造存量形态 —— 修后保存会拒这种配置,走 saveLotteryConfig 造不出来。
// 运行(worktree 根目录):node <runner> npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/t30/scripts/probe-t30.ts

import { prisma } from '../../../../../../src/lib/prisma';
import { createDraw } from '../../../../../../src/lib/lottery';
import { previewHistoryImport } from '../../../../../../src/lib/lotteryHistory';
import { defaultLotteryConfig, yearBoundaryStartAt } from '../../../../../../src/lib/lotteryConfig';
import { DEFAULT_WUXING_HORSE } from '../../../../../../src/lib/lotteryRules';
import { runE2E, trackTenant } from '../../../../../../scripts/e2eCleanup';
import { assertTestDb } from '../../../../../../scripts/assertTestDb';

assertTestDb();

async function mkTenant(tag: string, bounds: [string, string][]) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const t = await prisma.tenant.create({ data: { slug: `t30-probe-${tag}-${stamp}`, name: `T30 probe ${tag}` } });
  trackTenant(t.id);
  const lc = defaultLotteryConfig();
  await prisma.lotteryConfig.create({
    data: {
      tenantId: t.id, lotteryCode: 'hk6', enabled: true, plays: lc.plays as object, zodiacYear: lc.zodiacYear, wuxing: lc.wuxing as object,
      yearMappings: bounds.map(([day, z]) => ({ startAt: yearBoundaryStartAt(day), zodiacYear: z, wuxing: DEFAULT_WUXING_HORSE })) as object,
      reviewersRequired: 1, maxSelections: 10,
    },
  });
  return t.id;
}

async function probe(label: string, tid: string, days: string[]) {
  console.log(`\n== ${label} ==`);
  for (const [i, d] of days.entries()) {
    try {
      const row = await createDraw(tid, { issue: `P-${i}-${d}`, drawDate: d, closeAt: new Date(`${d}T12:00:00Z`) });
      console.log(`建期 ${d}: ${JSON.stringify({ created: true, zodiacYear: (row.mappings as { zodiacYear: string }).zodiacYear })}`);
    } catch (e) {
      console.log(`建期 ${d}: ${JSON.stringify({ created: false, message: e instanceof Error ? e.message : String(e) })}`);
    }
  }
  const pv = await previewHistoryImport(tid, days.map((d, i) => `H/${i} ${d} ${i + 1} ${i + 11} 21 31 41 42 49`).join('\n'));
  for (const r of pv.rows) console.log(`导入预览 ${r.drawDate}: ${JSON.stringify({ zodiacYear: r.zodiacYear, errors: r.errors })}`);
}

async function main() {
  const gap = await mkTenant('gap', [['2026-02-17', 'HORSE'], ['2028-01-26', 'MONKEY']]);
  await probe('缺年租户:马 2026-02-17 + 猴 2028-01-26(漏羊年,相隔 708 天)', gap,
    ['2026-12-01', '2027-02-04', '2027-02-05', '2027-02-06', '2027-02-20', '2027-03-09', '2027-03-10', '2027-06-01']);
  const legacy = await mkTenant('legacy', [['2026-01-01', 'HORSE'], ['2027-02-06', 'GOAT']]);
  await probe('存量混用租户:马 2026-01-01 + 羊 2027-02-06(相隔 401 天)', legacy,
    ['2026-12-19', '2026-12-20', '2027-01-20', '2027-02-05', '2027-02-06']);
  const full = await mkTenant('full', [['2026-02-17', 'HORSE'], ['2027-02-06', 'GOAT'], ['2028-01-26', 'MONKEY']]);
  await probe('配齐租户(真实春节):马 / 羊 / 猴', full, ['2027-02-04', '2027-02-05', '2027-02-06', '2027-03-09', '2028-01-25', '2028-01-26']);
}

runE2E(main, 'T30 探针');
