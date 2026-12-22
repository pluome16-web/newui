// 「距上次充值天数 / 距上次登录天数」不能配在哪些触发上(X24 · D-754)。**纯层叶子,零 import** ——
// 保存校验(`promoRules`)与积木面板(`promoBlocks`,进客户端包)都从这里问,只有这一张表。
//
// 两种算不对的原因:
//   · **取到的是本次自己**:充值触发时这笔已经入账、登录触发时这次已经记下,「上一次」就是它(0 天)——
//     「≥ 15 天」该发的不发,「≤ 3 天」从没充过的人也发(多发,真库实跑证实);
//   · **根本取不到**:周期结算的批量取数不给这两个值,刚注册的人两样都还没有 —— 谁都不发、零报错。
//
// 取数在旧引擎里**不修**:新引擎整体替换它,口径已定在取值层排除本次(登记表
// `docs/prd/2026-09-30-promo-block-registry.md` P21 / P22)。这里只保证配不出算错钱的活动。

export const SINCE_LAST_FIELDS = ['player.daysSinceLastDeposit', 'player.daysSinceLastLogin'] as const;
export type SinceLastField = (typeof SINCE_LAST_FIELDS)[number];

/** 触发:事件触发写事件名,其余写 `trigger.kind`。加了新触发事件而这里没归类,`promoRules` 那处调用编译不过。 */
export type SinceLastTrigger =
  | 'deposit.credited' | 'bet.settled' | 'round.settled' | 'user.registered' | 'user.login' | 'wallet.bound'
  | 'sweep' | 'invocation';

/** 每一条拒绝原因都含这半句 —— AI 那条路靠它认出「不许自己改到能过」(`promoSpecDraft`)。 */
export const SINCE_LAST_REJECT_MARK = '触发的活动上用不了';

const AT = (trigger: string, why: string) => `在「${trigger}」${SINCE_LAST_REJECT_MARK} —— ${why}`;
const SWEEP = AT('周期结算', '批量结算时取不到这个天数,谁都不发。要找很久没充值的玩家,请改用「当日首次登录」触发配「距上次充值天数」');

/** `null` = 允许;一句话 = 不允许,以及为什么、可以怎么改(接在「条件名」后面读)。 */
const REJECT: Record<SinceLastTrigger, Record<SinceLastField, string | null>> = {
  'deposit.credited': {
    'player.daysSinceLastDeposit': AT('充值到账', '判定时这笔充值已经入账,取到的「上一笔」就是它自己(0 天),该发的不发、不该发的反而会发。要奖励很久没充值的玩家,请改用「当日首次登录」触发'),
    'player.daysSinceLastLogin': null,
  },
  'user.login': {
    'player.daysSinceLastDeposit': null,
    'player.daysSinceLastLogin': AT('当日首次登录', '判定时这次登录已经记下,取到的「上一次」就是它自己(0 天),该发的不发、不该发的反而会发。请改用「距上次充值天数」'),
  },
  'user.registered': {
    'player.daysSinceLastDeposit': AT('注册成功', '刚注册的玩家还没有充值记录,取不到这个天数,谁都不发。注册活动本来就只发给新玩家,去掉这一条即可'),
    'player.daysSinceLastLogin': AT('注册成功', '刚注册的玩家还没有登录记录(注册那次不算),取不到这个天数,谁都不发。注册活动本来就只发给新玩家,去掉这一条即可'),
  },
  sweep: { 'player.daysSinceLastDeposit': SWEEP, 'player.daysSinceLastLogin': SWEEP },
  'bet.settled': { 'player.daysSinceLastDeposit': null, 'player.daysSinceLastLogin': null },
  'round.settled': { 'player.daysSinceLastDeposit': null, 'player.daysSinceLastLogin': null },
  'wallet.bound': { 'player.daysSinceLastDeposit': null, 'player.daysSinceLastLogin': null },
  invocation: { 'player.daysSinceLastDeposit': null, 'player.daysSinceLastLogin': null },
};

export function isSinceLastField(field: string): field is SinceLastField {
  return (SINCE_LAST_FIELDS as readonly string[]).includes(field);
}

/** 这个天数条件配在这个触发上为什么不行;`null` = 可以配。 */
export function sinceLastReject(field: SinceLastField, trigger: SinceLastTrigger): string | null {
  return REJECT[trigger][field];
}
