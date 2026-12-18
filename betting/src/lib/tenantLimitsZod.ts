// 资金限额页那几格的**接口范围**(纯模块:只有 zod 与 `money.toMinorUnits`,无 IO、无 `server-only`)。
//
// 被 `PUT /api/admin/tenant` 的 zod 按键引用;单测直接 import 这一份
// (路由文件只许导出 HTTP 方法,Next 构建会拒绝别的具名导出,所以搬到这里)。
//
// ── 为什么范围只在这里判一次(T39,2026-09-30 PO 定 D-635)──────────────────
// 资金限额页的 `InputNumber` 原来带 `min` / `max`:越界的键入在失焦时被**悄悄改成边界值**再提交,
// 页面照样说「已保存」—— 单笔最高投注填 -5 存成 0(= 不限,放开方向);复核门槛填 2,000,000 存成 1,000,000。
// 现在前端一格都不带 `min` / `max`(守卫 `test/limitsFormNoClamp.test.ts`),原值交到这里,
// 越界 → **整次保存被拒**,原因由页面的 `notifyTenantSaveError` 原样说出。前端不许另写同义校验。
//
// ── 上限取「今天页面实际能存进去的范围」(指挥官口径 2)──────────────────────
// 原来接口是 $100 亿、页面夹在 $1,000 万 / $1 亿。去掉页面夹值后若沿用接口的 $100 亿,运营就能存进
// 比今天更松的数 —— 那是放开方向,不该顺手发生。所以接口收紧到页面原来的 `max`;下界不变。
//
// ── 每条原因都点名是哪一格、说出范围与「留空 / 0」的含义 ──────────────────────
// 接口只回第一条 issue(`parsed.error.issues[0].message`),zod 自带的是英文(「Number must be …」),
// 运营看不出是哪一格。`test/tenantLimitsZod.test.ts` 对每一格的越界值断言中文且点名。

import { z } from 'zod';
import { ACCOUNT_CURRENCY, toMinorUnits } from './money';
import { TENANT_OVERRIDE_LABELS, type TenantOverrideKey } from './providerLimitsSpec';

/** 各格上限(美元)。改这里就是改接口范围 —— 页面上没有第二份。 */
export const TENANT_LIMIT_MAX_USD = {
  gameMaxBet: 10_000_000,
  gameMaxPayout: 100_000_000,
  adjustMaxPerTx: 10_000_000,
  depositManualCreditMax: 1_000_000,
  reconReviewThreshold: 1_000_000,
  /** 三方游戏资金闸两格上限;负余额阈值的下界是它的相反数。 */
  providerGate: 100_000_000,
} as const;

/**
 * 美元为单位的格(人工入账上限 · 复核门槛)能不能被取值层读成整数分。**判据就是取值层自己那一句**
 * (`fundsGateValues` 读这两格用 `toMinorUnits(String(v), ACCOUNT_CURRENCY)`,多一位小数或科学计数形态都抛错),
 * 所以这里调同一个函数判,不另写十进制解析 —— 两边口径一份,存得进去的就一定读得出来。
 *
 * ── 为什么要判(T40,2026-09-30)──────────────────────────────────────────────
 * 改前接口不限小数位:`0.001` / `1e-7` 照存,之后取值层**读取时抛英文错**,这个租户的人工入账
 * (确认到账 / 导入结算 / 手工补记)或判断型关单整块不可用。分为单位的格靠 `.int` 判,这两格靠它。
 */
function usdHasAtMostTwoDecimals(v: number): boolean {
  try {
    toMinorUnits(String(v), ACCOUNT_CURRENCY);
    return true;
  } catch {
    return false;
  }
}

const usd = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US')}`;

/** 分为单位、「0 = 不限」的一格(投注 / 派彩 / 调额)。留空 = 平台默认,由调用方传 null 清键。 */
function unlimitedZeroCents(label: string, maxUsd: number) {
  return z
    .number({ invalid_type_error: `${label}必须是数字`, required_error: `${label}必须是数字` })
    .int({ message: `${label}最多两位小数` })
    .min(0, { message: `${label}不能为负数(留空 = 平台默认,填 0 = 不限)` })
    .max(maxUsd * 100, { message: `${label}最多 ${usd(maxUsd)}` })
    .nullable();
}

/** 三方游戏资金闸上限(分)。0 = 不限只许平台配(PO 定),租户最小 1 分。 */
function providerCapCents(key: TenantOverrideKey) {
  const label = `三方游戏资金闸「${TENANT_OVERRIDE_LABELS[key]}」`;
  return z
    .number({ invalid_type_error: `${label}必须是数字`, required_error: `${label}必须是数字` })
    .int({ message: `${label}最多两位小数` })
    .min(1, { message: `${label}至少 $0.01(0 = 不限只能由平台设置;留空 = 用平台值)` })
    .max(TENANT_LIMIT_MAX_USD.providerGate * 100, { message: `${label}最多 ${usd(TENANT_LIMIT_MAX_USD.providerGate)}` })
    .nullable();
}

/** 三方游戏负余额保护阈值(分)。必须 ≤ 0;正数多半是把 -100 敲成了 100。 */
function providerThresholdCents() {
  const label = `三方游戏资金闸「${TENANT_OVERRIDE_LABELS.negativeBalanceThresholdCents}」`;
  return z
    .number({ invalid_type_error: `${label}必须是数字`, required_error: `${label}必须是数字` })
    .int({ message: `${label}最多两位小数` })
    .min(-TENANT_LIMIT_MAX_USD.providerGate * 100, { message: `${label}不能低于 ${usd(-TENANT_LIMIT_MAX_USD.providerGate)}` })
    .max(0, { message: `${label}必须 ≤ 0(填的是正数,可能少敲了负号)` })
    .nullable();
}

/**
 * 租户配置 PUT 里限额页那五个键的 zod。路由按键引用(`depositManualCreditMaxUsd: tenantLimitsZod.depositManualCreditMaxUsd`),
 * 语义不变:数值 = 显式配置 · null = 清除该键(回退默认)· 缺键 = 不改。
 */
export const tenantLimitsZod = {
  // 人工入账的单笔上限(美元,最多两位小数 —— 见 `usdHasAtMostTwoDecimals`)。留空 = 默认 $1,000;0 = 不限;正数 = 该值。读取口径单源 `manualCredit.manualCreditLimits`。
  depositManualCreditMaxUsd: z
    .number({ invalid_type_error: '人工入账单笔上限必须是数字' })
    .min(0, { message: '人工入账单笔上限不能为负数(留空 = 默认 $1,000,填 0 = 不限)' })
    .max(TENANT_LIMIT_MAX_USD.depositManualCreditMax, { message: `人工入账单笔上限最多 ${usd(TENANT_LIMIT_MAX_USD.depositManualCreditMax)}` })
    .refine(usdHasAtMostTwoDecimals, { message: '人工入账单笔上限最多两位小数' })
    .nullable()
    .optional(),
  // 差错复核门槛(美元,T30,D-417/D-447)。**与上面刻意不同:`> 0`**——没有「0 = 不限」这一档,
  // 留空(null)= 回落默认 $100。读取口径单源 `fundsGateValues.reconReviewThresholdCentsFromConfig`。
  reconReviewThresholdUsd: z
    .number({ invalid_type_error: '差错复核门槛必须是数字' })
    .gt(0, { message: '差错复核门槛必须大于 0(留空 = 默认 $100)' })
    .max(TENANT_LIMIT_MAX_USD.reconReviewThreshold, { message: `差错复核门槛最多 ${usd(TENANT_LIMIT_MAX_USD.reconReviewThreshold)}` })
    .refine(usdHasAtMostTwoDecimals, { message: '差错复核门槛最多两位小数' })
    .nullable()
    .optional(),
  // 自研游戏敞口护栏(config.gameLimits,分)。
  gameLimits: z
    .object({
      maxBetCents: unlimitedZeroCents('单笔最高投注', TENANT_LIMIT_MAX_USD.gameMaxBet),
      maxPayoutCents: unlimitedZeroCents('单笔最高派彩', TENANT_LIMIT_MAX_USD.gameMaxPayout),
    })
    .partial()
    .optional(),
  // 后台调额护栏(config.adjustLimits,分)。
  adjustLimits: z
    .object({ maxPerTxCents: unlimitedZeroCents('单笔调整余额上限', TENANT_LIMIT_MAX_USD.adjustMaxPerTx) })
    .partial()
    .optional(),
  // 三方供应商资金闸的**租户覆盖**(config.providerLimits.<provider>.*,分)。
  // ⚠️ **键必须逐个声明**:`z.object()` 默认剥掉未声明的键、不报错不警告(2026-08-06 提现三键实撞)。
  // `test/providerLimitsSpec.test.ts` 钉住:`TENANT_OVERRIDE_KEYS` 里每个键都要出现在这里。
  // **只许收紧**(T02):比平台有效值宽 → 在锁内拒绝、整笔不存(`tenantOverrideRejection`),不在这里判。
  providerLimits: z
    .record(
      z.string().min(1).max(40),
      z
        .object({
          unanchoredMaxPerTxCents: providerCapCents('unanchoredMaxPerTxCents'),
          unanchoredMaxPerDayCents: providerCapCents('unanchoredMaxPerDayCents'),
          negativeBalanceThresholdCents: providerThresholdCents(),
        })
        .partial(),
    )
    .optional(),
};
