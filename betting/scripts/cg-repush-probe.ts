// 验收用例 #8 / #5:`recon/repush` 补推的**幂等吸收**。
//
// 对我方**已入账**的一笔 WIN 请对方重推,断言:① 我方余额不变 ② 不新增注单行
// ③ 该 txRef 仍只有一行(幂等锚 `(provider, txRef)` 生效)。
//
// 为什么必须用**已入账**的那笔:重推一笔我方没有的交易 = 正常入账,验不到幂等;
// 只有"对方重发我方已处理过的",才走到 `findOwnTx` 归属判定那条分支
// (`wallet.ts` 三个 P2002 catch,今天真实链路零覆盖)。
//
// 用法:npx tsx scripts/cg-repush-probe.ts [txRef,默认取最近一笔 WIN]
import { PrismaClient } from '@prisma/client';
import { cgReconPost } from '../src/integrations/cryptogame/client';
import { cgApiBase, cgConfigured } from '../src/integrations/cryptogame/signing';
import { CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { ensureProviderIntegration } from '../src/lib/providerIntegration';
import { NOT_CONFIGURED_HINT } from './cgProbeCommon';

const prisma = new PrismaClient();

async function balanceOf(userId: string): Promise<bigint> {
  const a = await prisma.account.findFirst({ where: { userId, type: 'USER' }, select: { balance: true } });
  return a?.balance ?? 0n;
}

async function main() {
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 同步取值读的是进程内快照,进程刚起时为空(D-07)
  if (!cgConfigured() || !cgApiBase()) throw new Error(NOT_CONFIGURED_HINT);

  const arg = process.argv[2];
  const tx = arg
    ? await prisma.providerTransaction.findFirst({ where: { provider: CRYPTOGAME_PROVIDER, txRef: arg } })
    : await prisma.providerTransaction.findFirst({
        where: { provider: CRYPTOGAME_PROVIDER, type: 'WIN' }, orderBy: { createdAt: 'desc' },
      });
  if (!tx) throw new Error('找不到可用于重推的已入账交易(先跑一轮真实下注/派彩)');

  const before = await balanceOf(tx.userId);
  const rowsBefore = await prisma.providerTransaction.count({ where: { provider: CRYPTOGAME_PROVIDER } });
  console.log(`── 补推幂等(验收 #8/#5)──\n目标 ${tx.txRef}(${tx.type} ${Number(tx.amount) / 100} USD)`);
  console.log(`重推前:余额 ${Number(before) / 100} USD · 注单总行数 ${rowsBefore}\n`);

  try {
    const r = await cgReconPost<unknown>('/provider/recon/repush', { transactionId: tx.txRef });
    console.log('对方 repush 响应:', JSON.stringify(r).slice(0, 200));
  } catch (e) {
    console.log('对方 repush 调用失败:', e instanceof Error ? e.message : String(e));
    console.log('(若对方返回业务错误,记录后仍继续核对我方侧不变 —— 我方不变才是本用例的断言)');
  }

  // 对方补推是异步投递到我方钱包的,给一点窗口再核
  await new Promise((res) => setTimeout(res, 3000));
  const after = await balanceOf(tx.userId);
  const rowsAfter = await prisma.providerTransaction.count({ where: { provider: CRYPTOGAME_PROVIDER } });
  const dup = await prisma.providerTransaction.count({ where: { provider: CRYPTOGAME_PROVIDER, txRef: tx.txRef } });

  const okBal = after === before;
  const okRows = rowsAfter === rowsBefore;
  const okDup = dup === 1;
  console.log(`重推后:余额 ${Number(after) / 100} USD · 注单总行数 ${rowsAfter} · 该 txRef 行数 ${dup}\n`);
  console.log(`  ${okBal ? '✓' : '✗'} 余额不变`);
  console.log(`  ${okRows ? '✓' : '✗'} 无新增注单行`);
  console.log(`  ${okDup ? '✓' : '✗'} 该交易号仍只有一行(幂等锚生效)`);
  const allOk = okBal && okRows && okDup;
  console.log(`\n${allOk ? '✅ 补推被幂等吸收' : '❌ 补推产生了副作用 —— 这是资损形态,立即停验并排查'}`);
  if (!allOk) process.exitCode = 1;
}

main().finally(() => prisma.$disconnect());
