// T10 实机验收的补充探针(betting_test 专用):给 test1 的同一个玩家造**一局自研**。
//
// 为什么要它:T02 的造数脚本只造三方局,而 test1 在默认 7 天窗口里恰好没有自研局 ——
// V7「任一档里没有自研局」在一个没有自研局的页面上**恒真**,验了等于没验。
// 与 t02-live-fixture.ts 配套用,不改那份共用工具。
//
// 用法(DATABASE_URL 必须指向 betting_test):
//   npx tsx docs/campaigns/2026-09-08-注单编号与状态/verify/task-10/t10-live-inhouse-probe.ts          # 造(可重跑)
//   npx tsx docs/campaigns/2026-09-08-注单编号与状态/verify/task-10/t10-live-inhouse-probe.ts --clean  # 拆
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const MARK = 't10-live-inhouse-probe';

async function main(): Promise<void> {
  if (!/betting_test/.test(process.env.DATABASE_URL ?? '')) throw new Error('只跑 betting_test —— DATABASE_URL 没指向它,拒绝执行');
  const del = await prisma.gameRound.deleteMany({ where: { serverSeed: MARK } });
  if (process.argv.includes('--clean')) {
    console.log(`已拆:自研探针局 ${del.count} 局(应为 1)`);
    return;
  }
  const t = await prisma.tenant.findUnique({ where: { slug: 'test1' } });
  if (!t) throw new Error('betting_test 里没有租户 test1');
  // 与 t02-live-fixture.ts 取同一个玩家(租户里最早建的那个),方便在同一页里对照。
  const user = await prisma.user.findFirst({ where: { tenantId: t.id }, orderBy: { createdAt: 'asc' } });
  if (!user) throw new Error('租户 test1 下一个玩家都没有');
  const r = await prisma.gameRound.create({
    data: {
      tenantId: t.id, userId: user.id, game: 'dice', currency: 'USD', betAmount: 1_000n, payoutAmount: 0n,
      serverSeed: MARK, serverSeedHash: MARK, clientSeed: MARK, nonce: 0, createdAt: new Date(Date.now() - 5 * 60_000),
    },
  });
  console.log(`已造:自研探针局 ${r.id}(玩家 ${user.username},dice,投 10.00 派 0 → 已结算 · 输)`);
}

main()
  .catch((e: unknown) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
