/**
 * 存量回填:把归集记录里被转小写的 **Tron 代币合约**修回登记表的规范写法
 * (2026-09-04 本地实撞)。
 *
 * ── 为什么要回填 ────────────────────────────────────────────────
 * 回报入口原来一律 `tokenContract.toLowerCase()`。EVM 无损,但 **Tron 的 base58
 * 地址大小写敏感** —— 转小写之后 `tronToHex20()` 返回 null,验真轮拿它去链上找
 * Transfer 日志必然找不到,于是每一笔 Tron 归集都被判「验真失败」,而交易是真的、
 * 金额也对得上。代码已改成按链族归一化(`anchorTokenContract`),但**存量行不会
 * 自己变好** —— 它们的合约字段仍是坏的,而且验真轮只取 `PENDING`,不重验
 * `MISMATCH`,所以不回填的话那些行会永远红着。
 *
 * ── 做两件事 ────────────────────────────────────────────────
 * ① 把 TRON 行的 `tokenContract` 换成登记表里的规范写法(不分大小写匹配到那个币);
 * ② 只有**因此**被误判的行(`MISMATCH` 且备注是"没有这个代币转账"那一类)重置回
 *    `PENDING`,交给下一轮验真正常转正 —— **不直接改成 VERIFIED**:那等于人替链
 *    下结论,而这条链路存在的全部意义就是「不信回报,以链为准」。
 *    真的金额不符 / 链上没有这笔交易的行**不动**,它们是真缺陷。
 *
 * 幂等、可反复跑。
 *
 * 跑法:  npx tsx scripts/sweep-token-contract-backfill.ts          # 只看会改什么
 *        npx tsx scripts/sweep-token-contract-backfill.ts --write  # 真的写
 */
import { PrismaClient, type DepositNetwork } from '@prisma/client';
import { networkConfig, familyOf } from '../src/lib/networks';
import { anchorTokenContract } from '../src/lib/sweepVerifySpec';

const prisma = new PrismaClient();
const WRITE = process.argv.includes('--write');

/** 只有这一类备注是「合约地址坏掉」造成的;金额不符 / 链上没有这笔交易不在此列。 */
const CAUSED_BY_BAD_CONTRACT = ['这个代币转账', '记录缺代币合约'];

async function main(): Promise<void> {
  const rows = await prisma.sweepRecord.findMany({
    select: { id: true, network: true, tokenContract: true, status: true, verifyNote: true },
    orderBy: { createdAt: 'asc' },
  });
  console.log(`归集记录共 ${rows.length} 行${WRITE ? '' : '(试跑,不写)'}`);

  let fixed = 0; let requeued = 0; const unknown: string[] = [];
  for (const r of rows) {
    if (familyOf(r.network as DepositNetwork) !== 'TRON') continue;
    const cfg = networkConfig(r.network as DepositNetwork);
    const tk = cfg.tokens.find((t) => t.contract.toLowerCase() === r.tokenContract.toLowerCase());
    if (!tk) {
      // **列出来,不静默跳过**:登记表里已无该币 = 人工处理,而"有几笔"正是运维要的数。
      unknown.push(`${r.id} (${r.network} / ${r.tokenContract})`);
      continue;
    }
    const want = anchorTokenContract(tk.contract, 'TRON');
    if (want === r.tokenContract) continue;
    const requeue = r.status === 'MISMATCH'
      && CAUSED_BY_BAD_CONTRACT.some((k) => (r.verifyNote ?? '').includes(k));
    if (WRITE) {
      await prisma.sweepRecord.update({
        where: { id: r.id },
        data: requeue
          ? { tokenContract: want, status: 'PENDING', verifyNote: null }
          : { tokenContract: want },
      });
    }
    fixed++;
    if (requeue) requeued++;
    console.log(`  ${r.id} ${r.tokenContract} → ${want}${requeue ? ' · 并重置为待验真' : ''}`);
  }

  console.log(`\n合约写法已修:${fixed} 行;其中重置为待验真:${requeued} 行`);
  if (unknown.length > 0) {
    console.log(`\n⚠️ 登记表里已无该币 ${unknown.length} 行,需人工处理:`);
    for (const u of unknown) console.log('   ', u);
  }
  if (fixed > 0 && !WRITE) console.log('\n(以上都没写。加 --write 才真的改)');
}

main().finally(() => prisma.$disconnect());
