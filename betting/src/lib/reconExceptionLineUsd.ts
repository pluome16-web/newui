import 'server-only';
import { prisma } from './prisma';
import { toMinorUnits, fromMinorUnits } from './money';
import { fiatCreditUsd, type FiatOrderForCredit } from './manualDepositSpec';

/**
 * 流水行(`SettlementLine`)按 id 取出、校验同币种、合计、换算成美元分 —— 这一段此前在
 * T34 人工配对(`reconExceptionMatch.ts#createManualMatch`)与 T37 系统自愈
 * (`reconExceptionEscalate.ts#gatherAwaitingCreditFacts`)里各写了一份逐字相同的内联实现
 * (合入清单第 6 条「两套并存」,返修一轮收敛)。现在两处都调这里,**判据只有一份**。
 *
 * 与差错台其余文件一样,只读 `prisma`,不 import 记账执行层(`test/reconExceptionImportGuard.test.ts`
 * 按传递 import 钉着;本文件名带 `reconException` 前缀,自动进它的扫描面)。
 *
 * 拒绝原因文案与收敛前逐字一致(T5 判定、T34 配对、T37 自愈三处话术不许漂):
 * · 流水行缺失 → 「外部项在差错单快照里取不到(流水行缺失)」
 * · 多条外部项币种不一致 → 「币种不同一律拒绝(多条外部项币种不一致)」
 * · 外部项币种与订单币种不一致 → 「币种不同一律拒绝(外部项 X,订单 Y)」
 * · 金额无法换算 → 「外部项金额无法换算(格式不对或该币种没有汇率)」
 * · 换算本身失败(如波动币没有静态汇率)→ 原样透传 `fiatCreditUsd` 的 `message`
 */
export type LineUsdResult =
  | { ok: true; usdCents: bigint; theirsAmount: string; theirsCurrency: string }
  | { ok: false; reason: string };

export async function lineIdsToUsdCents(
  tenantId: string, order: FiatOrderForCredit, lineIds: string[],
): Promise<LineUsdResult> {
  const settlementLines = await prisma.settlementLine.findMany({ where: { id: { in: lineIds }, tenantId } });
  if (settlementLines.length !== lineIds.length) {
    return { ok: false, reason: '外部项在差错单快照里取不到(流水行缺失)' };
  }
  const currencies = new Set(settlementLines.map((l) => l.currency));
  if (currencies.size > 1) {
    return { ok: false, reason: '币种不同一律拒绝(多条外部项币种不一致)' };
  }
  const theirsCurrency = settlementLines[0].currency;
  if (theirsCurrency !== order.requestedCurrency) {
    return { ok: false, reason: `币种不同一律拒绝(外部项 ${theirsCurrency},订单 ${order.requestedCurrency})` };
  }
  let sumMinor: bigint;
  try {
    sumMinor = settlementLines.reduce((s, l) => s + toMinorUnits(l.amount, l.currency), 0n);
  } catch {
    return { ok: false, reason: '外部项金额无法换算(格式不对或该币种没有汇率)' };
  }
  const theirsAmount = fromMinorUnits(sumMinor, theirsCurrency);
  const calc = fiatCreditUsd(order, { amount: theirsAmount, currency: theirsCurrency });
  if (!calc.ok) return { ok: false, reason: calc.message };
  return { ok: true, usdCents: calc.usdCents, theirsAmount, theirsCurrency };
}
