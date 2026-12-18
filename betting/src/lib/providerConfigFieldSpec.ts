// 平台「游戏供应商接入」卡上**数值字段**的保存校验(纯函数、无 IO)。战役「三方游戏修复」T02,盘点 #19。
//
// ── 它补的是哪个洞 ────────────────────────────────────────────────────────────
// 保存时原来只校验同步周期。分成率填「15%」、阈值填「abc」、悬单小时数填「-3」都保存成功、
// 界面照样显示运营填的原文,而读方认不出 —— 分成率页面说「未配置」,阈值与小时数静默回落默认。
// 配置写错、界面显示正常、实际没生效(假配置面的变体)。
//
// ── 判据只有一条:**读方采纳不了的值,保存时就拒** ──────────────────────────────
// 所以这里**不许自己写解析**(正则 / Number / parseFloat),只许调读方用的那几个函数:
// 阈值与小时数 → `providerLimitsSpec` 的 accept* / parse*;分成率 → `providerSettlementSpec.revShareBpOf`。
// 自己写一份的形态是:保存放行了读方不认的写法(或反过来拒了读方认的),两边口径漂开。
// `test/providerLimitsTighten.test.ts` 钉着这一条(本文件不许出现正则字面量)。
//
// 留空(空串)一律合法 —— 非密钥项的空串含义是「清除,用默认」。

import {
  acceptPlatformCap, acceptPlatformThreshold, parseUsdCents, parsePositiveHours,
} from './providerLimitsSpec';
import { revShareBpOf } from './providerSettlementSpec';

type Check = (raw: string) => string | null;

const capCheck = (label: string): Check => (raw) => (acceptPlatformCap(raw) !== null ? null
  : `「${label}」填的「${raw}」认不出:要填美元金额(例如 500 或 500.00,不带 $ 或单位),填 0 = 不限,留空 = 用平台默认。`);

/**
 * 按字段键登记的校验。键集合 = 读方会解析成数的那几格:平台阈值四格 + 分成率。
 * 守卫逐键钉着 `PLATFORM_LIMIT_KEYS` 里每个键都在这张表里。
 */
export const PROVIDER_NUMERIC_FIELD_CHECKS: Record<string, Check> = {
  unanchoredMaxPerTx: capCheck('无锚入账单笔上限(USD)'),
  unanchoredMaxPerDay: capCheck('无锚入账单日上限(USD)'),
  negativeBalanceThreshold: (raw) => {
    if (acceptPlatformThreshold(raw) !== null) return null;
    if (parseUsdCents(raw) === null) {
      return `「负余额保护阈值(USD,负数)」填的「${raw}」认不出:要填 0 或负数的美元金额(例如 -100,不带 $ 或单位),留空 = 用平台默认。`;
    }
    return `「负余额保护阈值(USD,负数)」不能填正数(你填的是「${raw}」):正数会让余额低于它的正常玩家全部进资金保护态。`
      + '要填 0 或负数,例如 -100;留空 = 用平台默认。';
  },
  pendingRoundHours: (raw) => (parsePositiveHours(raw) !== null ? null
    : `「悬单判定小时数」填的「${raw}」认不出:要填正整数小时(例如 24),留空 = 用平台默认。`),
  revShareBp: (raw) => (revShareBpOf(raw) !== null ? null
    : `「游戏方分成率(基点)」填的「${raw}」认不出:要填 0 到 10000 的整数基点(1500 = 15%),不带 % 也不带小数;留空 = 不算应付额。`),
};

/** 一格的保存校验。返回 null = 可以存(含留空、含不在登记表里的键);否则是给运营看的一句话。 */
export function providerFieldError(key: string, raw: string): string | null {
  const check = PROVIDER_NUMERIC_FIELD_CHECKS[key];
  if (!check) return null;
  if (raw.trim() === '') return null;
  return check(raw.trim());
}
