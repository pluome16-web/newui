// T99:四个弹窗的交互路径要**真的点开**才看得见,而 `betting_test` 的 `test1` 租户里
// Banner 一条没有、提现单只有一笔 CANCELLED —— 「编辑」和「拒绝」两个按钮根本不出现。
// 本脚本只铸这两条最小夹具,`--clean` 只删自己铸的那两条(按 id,记在 --state 文件里)。
//
// **不动账本**:提现夹具是一条裸 `Transaction` 行(列表页只读这张表),没有任何分录 ——
// 它只是为了让那一行的「拒绝」按钮出现,跑完即删。**只跑 betting_test。**
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx scripts/t99-modal-fixtures.ts --state <file.json>
//   DATABASE_URL=…betting_test npx tsx scripts/t99-modal-fixtures.ts --state <file.json> --clean
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TENANT_SLUG = 'test1';
const CTA = '/checkin?t99-fixture';

const argOf = (n: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };

async function main() {
  const state = argOf('--state');
  if (!state) throw new Error('必须给 --state <file.json>');

  if (process.argv.includes('--clean')) {
    if (!existsSync(state)) { console.log('没有 state 文件,无事可清'); await prisma.$disconnect(); return; }
    const s = JSON.parse(readFileSync(state, 'utf8')) as { bannerId?: string; withdrawalId?: string; payoutId?: string };
    let n = 0;
    if (s.bannerId) n += (await prisma.banner.deleteMany({ where: { id: s.bannerId } })).count;
    const txIds = [s.withdrawalId, s.payoutId].filter(Boolean) as string[];
    if (txIds.length) n += (await prisma.transaction.deleteMany({ where: { id: { in: txIds } } })).count;
    rmSync(state);
    console.log(`已删自己铸的夹具 ${n} 条`);
    await prisma.$disconnect();
    return;
  }

  const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: TENANT_SLUG } });
  // Banner:图全空是允许的(schema 上四个图 id 都可空);本单只验「编辑」弹窗里 ctaHref 回填对不对。
  const banner = await prisma.banner.create({ data: { tenantId: t.id, ctaHref: CTA, sortOrder: 999, enabled: false } });
  const user = await prisma.user.findFirstOrThrow({ where: { tenantId: t.id }, select: { id: true } });
  const w = await prisma.transaction.create({
    data: {
      tenantId: t.id, userId: user.id, type: 'WITHDRAWAL', status: 'PENDING',
      currency: 'USDT', amount: 1_000_000n, metadata: { t99Fixture: true },
    },
  });
  // 第二笔:PROCESSING + QUEUED —— 「回填打款哈希」那个按钮只在这一档出现,
  // 而它与「拒绝」是同一处写法(点击时 setFieldsValue),两个都要真的点开过才算数。
  const p2 = await prisma.transaction.create({
    data: {
      tenantId: t.id, userId: user.id, type: 'WITHDRAWAL', status: 'PROCESSING', payoutStatus: 'QUEUED',
      currency: 'USDT', amount: 2_000_000n, metadata: { t99Fixture: true },
    },
  });
  writeFileSync(state, JSON.stringify({ bannerId: banner.id, withdrawalId: w.id, payoutId: p2.id, ctaHref: CTA }, null, 2));
  console.log(`banner=${banner.id} ctaHref=${CTA}`);
  console.log(`withdrawal=${w.id} status=PENDING`);
  console.log(`payout=${p2.id} status=PROCESSING payoutStatus=QUEUED`);
  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
