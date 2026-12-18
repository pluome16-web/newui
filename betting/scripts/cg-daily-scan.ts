// 联调核对:逐日拉对方日对账单,汇总后与月单对照(日单之和是否等于月单)。
// 用法:npx tsx scripts/cg-daily-scan.ts [YYYY-MM]
import { cgReconPost } from '../src/integrations/cryptogame/client';

type Daily = { total?: { betCount?: number; turnover?: string; payout?: string; providerShare?: string }; frozen?: boolean; statementId?: string };
type Monthly = { total?: { betCount?: number; turnover?: string; payout?: string; providerShare?: string }; payable?: string; dailyStatements?: string[] };

async function main() {
  const period = process.argv[2] || '2026-07';
  const [y, m] = period.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();

  let sumBets = 0, sumTurnover = 0, sumPayout = 0, sumShare = 0, nonEmpty = 0, failed = 0;
  const rows: string[] = [];
  for (let d = 1; d <= days; d++) {
    const date = `${period}-${String(d).padStart(2, '0')}`;
    try {
      const r = await cgReconPost<Daily>('/provider/recon/daily-statement', { settleDate: date });
      const t = r.total ?? {};
      const bets = t.betCount ?? 0;
      sumBets += bets;
      sumTurnover += Number(t.turnover ?? 0);
      sumPayout += Number(t.payout ?? 0);
      sumShare += Number(t.providerShare ?? 0);
      if (bets > 0) {
        nonEmpty++;
        rows.push(`  ${date}  注=${bets}  流水=${t.turnover}  派彩=${t.payout}  分成=${t.providerShare}  冻结=${r.frozen}  单号=${r.statementId ?? '-'}`);
      }
    } catch (e) {
      failed++;
      rows.push(`  ${date}  ❌ ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  console.log(`逐日扫描 ${period}(${days} 天,失败 ${failed} 天,有交易 ${nonEmpty} 天)`);
  rows.forEach((r) => console.log(r));
  console.log(`\n日单合计:注=${sumBets} 流水=${sumTurnover.toFixed(2)} 派彩=${sumPayout.toFixed(2)} 分成=${sumShare.toFixed(2)}`);

  const mo = await cgReconPost<Monthly>('/provider/recon/settlement', { period });
  const mt = mo.total ?? {};
  console.log(`月单口径:注=${mt.betCount} 流水=${Number(mt.turnover ?? 0).toFixed(2)} 派彩=${Number(mt.payout ?? 0).toFixed(2)} 分成=${Number(mt.providerShare ?? 0).toFixed(2)} 应付=${mo.payable}`);
  console.log(`月单声明的日单编号数:${mo.dailyStatements?.length ?? 0}`);

  const ok = sumBets === (mt.betCount ?? -1);
  console.log(`\n${ok ? '✅ 日单之和 = 月单' : '❌ 日单之和 ≠ 月单 —— 两个信源对不上,需对方解释'}`);
}

main();
