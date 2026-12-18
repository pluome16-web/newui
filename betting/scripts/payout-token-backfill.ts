/**
 * 存量回填:把加密提现单的**出款代币**补写到单据上(2026-09-02 第二轮盘点 #1)。
 *
 * ── 为什么要回填 ────────────────────────────────────────────────
 * 这次改动之后,派单 / 链上确认 / 防重复支付探测 / 中心侧核对**四处**都只读
 * 单据上钉住的 `payoutTokenContract` + `payoutTokenDecimals`,不再读
 * `networkConfig().payoutToken`(那是平台后台一个可改的单选按钮)。
 * 没回填的历史单在这四处一律**不处理并留痕**,而不是回落到当前配置 ——
 * 回落等于把「配置中途被改」那个洞原样留着。所以历史单必须补上,否则它们卡住。
 *
 * ── 取哪个币 ────────────────────────────────────────────────
 * 优先用**单据自己记下的符号** `metadata.payoutCurrency`(建单那一刻就写了的),
 * 而不是「这条链现在的出款代币」—— 后者正是这次要消灭的那个读法。
 * 符号在当前链登记表里找不到(币被下架了)→ **不猜,跳过并列出来**给人处理。
 *
 * 幂等、可反复跑:只写 `payoutTokenContract IS NULL` 的行。
 *
 * 跑法:  npx tsx scripts/payout-token-backfill.ts          # 只看会改什么
 *        npx tsx scripts/payout-token-backfill.ts --write  # 真的写
 */
import { PrismaClient, type DepositNetwork } from '@prisma/client';
import { networkConfig } from '../src/lib/networks';

const prisma = new PrismaClient();
const WRITE = process.argv.includes('--write');

async function main(): Promise<void> {
  const rows = await prisma.transaction.findMany({
    where: { type: 'WITHDRAWAL', network: { not: null }, payoutTokenContract: null },
    select: { id: true, network: true, payoutStatus: true, status: true, metadata: true },
  });
  console.log(`待回填的加密提现单:${rows.length} 笔${WRITE ? '' : '(试跑,不写)'}`);

  let done = 0;
  const skipped: string[] = [];
  for (const r of rows) {
    const meta = (r.metadata as Record<string, unknown>) ?? {};
    const symbol = typeof meta.payoutCurrency === 'string' ? meta.payoutCurrency : '';
    const cfg = networkConfig(r.network as DepositNetwork);
    // 单据记了符号就按符号找;没记(更老的单)才退到这条链现在的出款代币,
    // 并**把这一档单独数出来** —— 它是唯一一处"猜"的地方,数目要看得见。
    const guessed = !symbol;
    const token = symbol ? cfg.tokens.find((t) => t.symbol === symbol) : cfg.payoutToken;
    if (!token) {
      skipped.push(`${r.id} (${r.network} / ${symbol || '无符号'} / ${r.payoutStatus})`);
      continue;
    }
    if (WRITE) {
      await prisma.transaction.update({
        where: { id: r.id },
        data: { payoutTokenContract: token.contract, payoutTokenDecimals: token.decimals },
      });
    }
    done++;
    if (guessed) console.log(`  ⚠️ ${r.id} 没有 payoutCurrency,按当前出款代币 ${token.symbol} 回填`);
  }

  console.log(`已回填:${done} 笔`);
  if (skipped.length > 0) {
    // **列出来,不静默跳过**:这些单子在新代码下会卡在队列/确认里并留痕,
    // 而"有几笔卡住"正是运维要的那个数。
    console.log(`\n⚠️ 无法回填 ${skipped.length} 笔(链登记表里已无该币),需人工处理:`);
    for (const s of skipped) console.log('   ', s);
  }
  const live = await prisma.transaction.count({
    where: { type: 'WITHDRAWAL', network: { not: null }, payoutTokenContract: null, payoutStatus: { in: ['QUEUED', 'SENT'] } },
  });
  console.log(`\n仍然没有出款代币的**在途**单据(QUEUED/SENT):${live} 笔${live > 0 ? ' —— 这些会卡住,先处理它们' : ''}`);
}

main().finally(() => prisma.$disconnect());
