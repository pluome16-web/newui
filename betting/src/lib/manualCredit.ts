import 'server-only';
import { DepositError } from './deposits';
import { DEFAULT_MANUAL_CREDIT_MAX_CENTS, manualCreditMaxCentsFromConfig } from './fundsGateValues';
import type { Tenant } from '@prisma/client';

/**
 * 人工入账的**小件**:单笔上限的取值 / 判定、代币数量换算、业务错误类型。
 *
 * 2026-09-19(战役「风控与审计整改」T11)起,「手工补记」的服务层并入**人工入账统一入口**
 * (`manualDeposit.ts` 提交、`manualDepositRun.ts` 执行)—— 这里只剩它们共用的三样东西。
 * 沿革(补记为什么需要和「调整用户余额」同一档护栏、为什么执行器不许抄判定)见 `manualDepositRun.ts` 文件头。
 */

/** 人工入账 / 补记的业务拒绝。继承 `DepositError`:路由与审批执行器按同一类业务错处理,不会走出 HTTP 500。 */
export class ManualCreditError extends DepositError {}

/** 单笔上限(USD 分)。`0 = 不限`,与其余限额同一口径。 */
export interface ManualCreditLimits { maxPerTxCents: bigint }

/** 没配上限时的默认值:$1,000(100000 分)。D-326 Q1 —— 与人工调额的平台默认同一量级。取值搬进纯层 `fundsGateValues.ts`(T13a),这里 re-export。 */
export { DEFAULT_MANUAL_CREDIT_MAX_CENTS };

/**
 * 读租户配的**人工入账单笔上限**(配置键 `deposit.manualCreditMaxUsd` 不改名,语义由「手工补记上限」扩为「人工入账上限」)。
 *
 *  · 没配(缺字段 / 非数字 / 负数)= **$1,000** —— 原来「没配 = 不限」是护栏最少的造钱路径(D-326 Q1 推翻);
 *  · 配 `0` = 不限(运营显式选的,不是没人问过);
 *  · 配正数 = 该值。
 *
 * **不复用 `adjustLimits.maxPerTxCents`** —— 那是「调整余额」的额度,两者语义不同:
 * 调额是运营主动给钱,人工入账是补一笔已经到账的钱,运营对两者能接受的单笔规模不一样。
 * 取值本体在 `fundsGateValues.manualCreditMaxCentsFromConfig`(放松判定读同一份)。
 */
export function manualCreditLimits(tenant: Pick<Tenant, 'config'> | null): ManualCreditLimits {
  return { maxPerTxCents: manualCreditMaxCentsFromConfig(tenant?.config) };
}

/** 超没超单笔上限。`0` = 不限。**判定抽出来是为了能单测**(它决定钱数)。 */
export function overManualCreditLimit(usdCents: bigint, maxPerTxCents: bigint): boolean {
  return maxPerTxCents > 0n && usdCents > maxPerTxCents;
}

/** 人类填的代币数量 → 最小单位。格式不对直接拒,不做任何"猜"。 */
export function manualCreditBaseUnits(human: string, decimals: number): bigint {
  if (!/^\d+(\.\d+)?$/.test(human)) throw new ManualCreditError('金额格式不正确');
  const [int, frac = ''] = human.split('.');
  if (frac.length > decimals) throw new ManualCreditError('小数位过多');
  return BigInt(int + frac.padEnd(decimals, '0'));
}
