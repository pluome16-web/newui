// cryptogame 对账 CLI(对账后台页落地前的运营入口,用法见 docs/operations.md)。
// 拉对方指定日的交易流水,与我方账本逐笔勾对,并输出分租户 GGR 拆账。
//
// 用法:npx tsx scripts/cryptogame-recon.ts [YYYY-MM-DD]   (缺省 = 昨天,UTC+8 日界)
// 需要平台后台「游戏供应商」→ cryptogame 已配齐接口地址 / 运营商账号 / 签名密钥(2026-09-04 起不再读 .env;
// `reconcileTransactions` 内部会先让快照就位,未配置时报的是「游戏供应商尚未接入」)。

import { reconcileTransactions } from '../src/lib/cryptogameRecon';
import { fromMinorUnits } from '../src/lib/money';

const TZ_OFFSET_MS = 8 * 3_600_000; // 日切 UTC+8(对方 §7 默认,双方书面口径)

function dayWindow(day: string): { from: number; to: number } {
  const from = Date.parse(`${day}T00:00:00.000Z`) - TZ_OFFSET_MS;
  return { from, to: from + 24 * 3_600_000 };
}

async function main() {
  const day = process.argv[2] ?? new Date(Date.now() - 24 * 3_600_000 + TZ_OFFSET_MS).toISOString().slice(0, 10);
  const { from, to } = dayWindow(day);
  console.log(`── cryptogame 对账 ${day}(UTC+8)──`);

  const r = await reconcileTransactions(from, to);
  console.log(`对方 CONFIRMED ${r.theirsCount} 笔 · 我方 ${r.oursCount} 笔`);
  console.log(`对方有我方无(需补推/排查):${r.missingOurs.length}`, r.missingOurs.slice(0, 20));
  console.log(`我方有对方无(已核实,孤儿候选):${r.missingTheirs.length}`, r.missingTheirs.slice(0, 20));
  if (r.unverified.length) {
    console.log(`未核实(核实额度用尽或查询失败,**不是结论**,下轮再查):${r.unverified.length}`, r.unverified.slice(0, 20));
  }
  console.log(`金额/方向不符:${r.mismatched.length}`, r.mismatched.slice(0, 20));

  // 流水口径与对方对账单一致:turnover 已是净额(毛下注 − 退款),故 GGR = 流水 − 派彩。
  console.log('\n── 分租户拆账(流水=净有效投注;GGR = 流水 − 派彩)──');
  // (2026-08-06)分租户拆账已退役 —— 口径与账单差四处。改看后台「游戏方结算」页的月单下钻。

  const clean = r.missingOurs.length + r.missingTheirs.length + r.mismatched.length === 0;
  console.log(clean ? '\n✅ 无差异' : '\n⚠️ 有差异,按对方 §4.5 处理(补推/调整分录)');
  process.exit(clean ? 0 : 2);
}

main().catch((e) => { console.error(e); process.exit(1); });
