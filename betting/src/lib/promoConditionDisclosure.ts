import { CONDITION_FIELDS } from './promoFields';

// 活动的**玩家条件**(`player.*`)哪些能对玩家写明、哪些一个字都不许透露(X23 · D-750)。纯层,零 IO。
//
// 写明的是玩家自己知道、也说得清的事(VIP 等级、注册多久、余额……);不透露的是平台内部分层或敏感项。
// 不透露 = 名字、取值、**这个玩家符不符合**,三样都不出现在玩家页与玩家接口返回里
// (合规:不得按画像对玩家作可见区分)。

export type PlayerConditionField = Extract<(typeof CONDITION_FIELDS)[number], `player.${string}`>;

/**
 * **穷举表,不许改成 `Record<string, …>` 或「否则」分支**:条件白名单加了 `player.*` 字段而这里没归类,编译当场红。
 */
export const PLAYER_CONDITION_DISCLOSURE: Record<PlayerConditionField, 'tell' | 'withhold'> = {
  'player.vipLevel': 'tell',
  'player.daysSinceRegister': 'tell',
  'player.checkinStreak': 'tell',
  'player.balanceCents': 'tell',
  'player.hasWithdrawnInWindow': 'tell',
  'player.hasOpenWagering': 'tell',
  'player.depositedEver': 'tell',
  'player.daysSinceLastDeposit': 'tell',
  'player.daysSinceLastLogin': 'tell',
  'player.valueBand': 'withhold',
  'player.lifecycle': 'withhold',
  'player.churnScore': 'withhold',
  'player.tags': 'withhold',
  'player.country': 'withhold',
  'player.status': 'withhold',
};

/** 能不能对玩家写明。**表里没有的一律不能**(脏数据 / 绕过校验写进来的字段,宁可不说)。 */
function isTold(field: string): boolean {
  return (PLAYER_CONDITION_DISCLOSURE as Readonly<Record<string, string>>)[field] === 'tell';
}

/** 能写明的那几条玩家条件。「你目前不符合」只许拿这几条去判 —— 混进一条不透露的,那句话就把画像说出去了。 */
export function toldPlayerConditions<T extends { field: string }>(conditions: readonly T[]): T[] {
  return conditions.filter((c) => c.field.startsWith('player.') && isTold(c.field));
}

/** 这条活动有没有不透露的玩家条件。有 → 个人数字对**所有人**一律不给:只对不符合的人藏,就等于告诉他符不符合。 */
export function hasWithheldCondition(conditions: readonly { field: string }[]): boolean {
  return conditions.some((c) => c.field.startsWith('player.') && !isTold(c.field));
}
