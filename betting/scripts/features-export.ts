// 训练集导出(地基批 4 · 特征库的出口)。**消费方是将来建模,不是运营** ——
// 所以是脚本不是页面:运营看的是档位与迁移,建模要的是一张可复现的表。
//
// 用法:
//   npx tsx scripts/features-export.ts --tenant <slug> --feature-day 2026-06-01 \
//     --label-from 2026-06-02 --label-days 30 --out /tmp/train.csv
//
// 标签定义(当前唯一一种):**标签窗口内是否再无下注 = 流失(1)**。
// 加新标签时在 LABELS 里加一条,不要在调用侧临时算 —— 标签口径散开之后,
// 两次导出的同名列就可能不是同一件事。
import { writeFileSync } from 'node:fs';
import { prisma } from '../src/lib/prisma';
import { csvCell, csvHeader, leakageCheck, approximatedFeatures } from '../src/lib/featuresExport';
import { utcDay } from '../src/lib/profileSnapshot';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const slug = arg('tenant');
  const featureDay = utcDay(new Date(arg('feature-day') ?? ''));
  const labelFrom = utcDay(new Date(arg('label-from') ?? ''));
  const labelDays = Number(arg('label-days') ?? 30);
  const out = arg('out') ?? '/tmp/features.csv';
  if (!slug) throw new Error('缺 --tenant <slug>');

  // **这道闸在最前面**:参数不对就不该开始查库,更不该产出一个"看起来能用"的文件。
  const check = leakageCheck(featureDay, labelFrom);
  if (!check.ok) throw new Error(check.reason);

  const tenant = await prisma.tenant.findUnique({ where: { slug } });
  if (!tenant) throw new Error(`找不到租户 ${slug}`);

  const snaps = await prisma.profileSnapshot.findMany({
    where: { tenantId: tenant.id, day: featureDay },
    select: { userId: true, valueScore: true, valueBand: true, lifecycle: true, metrics: true },
  });
  if (snaps.length === 0) throw new Error(`${featureDay.toISOString().slice(0, 10)} 没有快照行 —— 那天画像刷新没跑过,或还没到落地日`);

  const labelTo = new Date(labelFrom.getTime() + labelDays * 86_400_000);
  const ids = snaps.map((s) => s.userId);
  // 标签:窗口内有没有下注(三源合一,与画像口径同源)
  const bettors = await prisma.$queryRaw<Array<{ uid: string }>>`
    SELECT DISTINCT uid FROM (
      SELECT "userId" AS uid, "createdAt" AS t FROM "GameRound" WHERE "tenantId" = ${tenant.id} AND "userId" = ANY(${ids})
      UNION ALL SELECT "userId", "createdAt" FROM "LotteryBet" WHERE "tenantId" = ${tenant.id} AND "userId" = ANY(${ids})
      UNION ALL SELECT "userId", "createdAt" FROM "ProviderTransaction" WHERE "tenantId" = ${tenant.id} AND type = 'BET' AND "userId" = ANY(${ids})
    ) b WHERE t >= ${labelFrom} AND t < ${labelTo}`;
  const active = new Set(bettors.map((b) => b.uid));

  const header = csvHeader();
  const lines = [header.join(',')];
  for (const s of snaps) {
    const m = (s.metrics ?? {}) as Record<string, unknown>;
    const row = header.map((col) => {
      if (col === 'tenantId') return csvCell(tenant.id);
      if (col === 'userId') return csvCell(s.userId);
      if (col === 'featureDay') return csvCell(featureDay.toISOString().slice(0, 10));
      if (col === 'valueScore') return csvCell(s.valueScore);
      if (col === 'valueBand') return csvCell(s.valueBand);
      if (col === 'lifecycle') return csvCell(s.lifecycle);
      if (col === 'label') return csvCell(active.has(s.userId) ? 0 : 1); // 1 = 流失
      return csvCell(m[col] ?? null); // 缺失照实留空,**不补 0**
    });
    lines.push(row.join(','));
  }
  writeFileSync(out, lines.join('\n'));

  console.log(`✅ 导出 ${snaps.length} 行 → ${out}`);
  console.log(`   特征日 ${featureDay.toISOString().slice(0, 10)} · 标签窗口 ${labelFrom.toISOString().slice(0, 10)} 起 ${labelDays} 天 · label=1 表示窗口内无下注`);
  const approx = approximatedFeatures();
  if (approx.length) {
    console.log(`⚠️  以下特征**不可回算到历史时点**,历史行里是用今天的值近似的:${approx.join(', ')}`);
    console.log('   建模时要么剔除,要么明确接受这份近似 —— 不说出来它会被当成事实。');
  }
}

main().catch((e) => { console.error('✗', e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
