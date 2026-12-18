// 一次性迁移:内置分类重排(2026-08-28 用户拍板)。
//
// 研发阶段的直接改动,**不是常设设施** —— 跑完即可删。之所以要脚本而不是靠
// `ensureBuiltinCategories`:那个函数只 upsert 不 update,改不了 key、也删不掉分类。
//
// 做三件事:
//  ① GameCategory:slots→egame(电子)· table→boardcard(棋牌)· 新增 sports(体育)
//    · 删除 crash(快开)· 全部标签与排序对齐 BUILTIN_CATEGORIES
//  ② ProviderGame.category:按新映射重算(EliteHubz 走 ehCategoryOf,PP/cryptogame 定值)
//  ③ 删 crash 之前先确认没有任何行指着它(指派 / 租户覆盖 / 租户分类)
//
// 用法:npx tsx scripts/migrate-categories-2026-08-28.ts [--apply]
// 不带 --apply 只打印将要发生什么。
import { prisma } from '../src/lib/prisma';
import { BUILTIN_CATEGORIES } from '../src/lib/gameCategories';
import { ehCategoryOf } from '../src/integrations/elitehubz/spec';

const APPLY = process.argv.includes('--apply');
const say = (s: string) => console.log(`${APPLY ? '[改]' : '[预演]'} ${s}`);

async function main() {
  // ── ① 分类行 ──────────────────────────────────────────────────────────────
  const RENAME: Array<[string, string]> = [['slots', 'egame'], ['table', 'boardcard']];
  for (const [from, to] of RENAME) {
    const row = await prisma.gameCategory.findUnique({ where: { key: from } });
    if (!row) { say(`键 ${from} 不存在,跳过`); continue; }
    say(`重命名 ${from} → ${to}`);
    if (APPLY) await prisma.gameCategory.update({ where: { id: row.id }, data: { key: to } });
  }
  for (const c of BUILTIN_CATEGORIES) {
    const row = await prisma.gameCategory.findUnique({ where: { key: c.key } });
    if (row) {
      say(`更新 ${c.key}:label=${c.label} sortOrder=${c.sortOrder}`);
      if (APPLY) await prisma.gameCategory.update({ where: { id: row.id }, data: { label: c.label, sortOrder: c.sortOrder } });
    } else {
      say(`新建 ${c.key}(${c.label})`);
      if (APPLY) await prisma.gameCategory.create({ data: { key: c.key, label: c.label, sortOrder: c.sortOrder, tenantId: null } });
    }
  }

  // ── ② 游戏分类重算 ────────────────────────────────────────────────────────
  const games = await prisma.providerGame.findMany({
    select: { id: true, code: true, externalCode: true, provider: true, category: true, upstreamType: true, upstreamCategory: true },
  });
  const moves = new Map<string, number>();
  for (const g of games) {
    let next: string | null = null;
    if (g.provider === 'elitehubz') {
      next = g.upstreamType === null ? null : ehCategoryOf(g.upstreamType, g.upstreamCategory ?? undefined, g.externalCode);
    } else if (g.provider === 'cryptogame') {
      next = 'cryptoindex';               // 12 款自成一类(2026-08-17 拍板),与 providerGames.ts 的种子一致
    }
    // 2026-09-04:这里曾有一条直连 PP 电子的分支(7 电子 + 1 真人百家乐)。
    // 那家整家退役,分支随之删除 —— 它的目录行归 task-18 清理。
    if (!next || next === g.category) continue;
    moves.set(`${g.category} → ${next}`, (moves.get(`${g.category} → ${next}`) ?? 0) + 1);
    if (APPLY) await prisma.providerGame.update({ where: { id: g.id }, data: { category: next } });
  }
  for (const [k, n] of [...moves.entries()].sort((a, b) => b[1] - a[1])) say(`${k}:${n} 款`);

  // ── ③ 删 crash,但先确认没人指着它 ───────────────────────────────────────
  const crash = await prisma.gameCategory.findUnique({ where: { key: 'crash' } });
  if (crash) {
    const refs = {
      平台指派: await prisma.gameCatalogCategory.count({ where: { categoryId: crash.id } }),
      租户覆盖: await prisma.tenantCategoryOverride.count({ where: { categoryId: crash.id } }),
      租户游戏: await prisma.tenantGame.count({ where: { categoryId: crash.id } }),
    };
    const total = Object.values(refs).reduce((a, b) => a + b, 0);
    if (total > 0) {
      // **不静默清理引用**:有人指着它说明有产品决定没做完,删了就是把那个决定悄悄抹掉。
      console.error('❌ 仍有行指向「快开」,拒绝删除:', JSON.stringify(refs));
      process.exitCode = 1;
      return;
    }
    say('删除 crash(快开)—— 已确认零引用');
    if (APPLY) await prisma.gameCategory.delete({ where: { id: crash.id } });
  }

  if (APPLY) {
    const after = await prisma.gameCategory.findMany({ where: { tenantId: null }, orderBy: { sortOrder: 'asc' }, select: { key: true, label: true, sortOrder: true } });
    console.log('\n迁移后的内置分类:', JSON.stringify(after));
  }
}

main().finally(() => prisma.$disconnect());
