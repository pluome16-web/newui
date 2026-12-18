import type { LotteryBetStatus, Prisma } from '@prisma/client';

// 六合彩「有效注」—— 统计「下了多少注」时哪些注单算数。**只有这一份。**
//
// 口径(裁决 D-158,战役「六合彩修复」T11):
// · **不算**:已撤单(CANCELED)· 已作废(VOIDED —— 整期作废退本金,以及已结算后被冲正,两者都落这个值)。
//   钱已经原路退回,这一注从玩家的角度等于没下过;算进去的话,「下注 → 撤单」能把投注额刷到任意大。
// · **照算**:待开奖(PENDING)· 中奖 · 未中 · 和局(DRAWN)。这里统计的是「下了多少注」,
//   其余游戏也是下注时刻计入、不看结果。「和局不计流水」管的是返水 / 打码 / 经验,那几条走结算口径
//   (`status in [WON, LOST]` + `settledAt`),**不许拿本谓词去替换它们** —— 那会把和局与待开奖算进发钱的流水。
//
// 为什么是一张「全集表」而不是一个排除清单:`satisfies Record<LotteryBetStatus, boolean>` 让 schema
// 新增一个状态值时**当场编译不过**,逼加值的人判一次「它算不算有效注」。只写排除清单的话,新值会静默落进「算」那边。
//
// 纯层(无 IO、无 server-only):`test/lotteryValidBet.test.ts` 逐值断言;每个接线点各自一条守卫,
// 接线点清单以那个测试文件为准(这里不写数目 —— 写了必然再漂)。
// (例:玩家「我的数据」· 后台今日输赢榜 · 玩家画像 Top3 · 提现风控「充值后投注不足」的已投注额,T24 / D-221)。
// 提现风控那一处另有一条取**被排除部分**的查询(`status in LOTTERY_BET_EXCLUDED`),只进打标详情、不进判定。

/** 每个注单状态算不算有效注。**全集**,新增状态值不登记就编译不过。 */
export const LOTTERY_BET_COUNTED = {
  PENDING: true,
  WON: true,
  LOST: true,
  DRAWN: true,
  CANCELED: false,
  VOIDED: false,
} as const satisfies Record<LotteryBetStatus, boolean>;

/** 不计入有效注的状态(由全集表推出,不手写)。 */
export const LOTTERY_BET_EXCLUDED: readonly LotteryBetStatus[] = (Object.keys(LOTTERY_BET_COUNTED) as LotteryBetStatus[])
  .filter((s) => !LOTTERY_BET_COUNTED[s]);

export function isValidLotteryBet(status: LotteryBetStatus): boolean {
  return LOTTERY_BET_COUNTED[status];
}

/** Prisma where 片段,展开进查询条件:`where: { ...scope, ...validLotteryBetWhere() }`。每次给新对象,调用方改了也不串。 */
export function validLotteryBetWhere(): { status: { notIn: LotteryBetStatus[] } } {
  const where = { status: { notIn: [...LOTTERY_BET_EXCLUDED] } } satisfies Prisma.LotteryBetWhereInput;
  return where;
}
