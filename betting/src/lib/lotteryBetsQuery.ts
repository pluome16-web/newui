/**
 * 「我的投注」服务端分页的**查询计划**(纯函数,无 IO —— 单测直接喂参数跑)。
 *
 * ── 为什么要有这一层(2026-09-15,盘点 A1-08)────────────────────────────────
 * 玩家「我的投注」原来是 `take: 100` 硬截断,玩家看不到第 101 张之后的自己的注单。
 * 按 admin-design 那条判据「这一页的对象,玩家需不需要『全都够得着』?」——需要,
 * 所以必须服务端分页;而**服务端分页配前端筛选比不改更糟**(scaleGuard 主守卫原话):
 * 它筛的是"当前这一页",而页脚写着「共 N 注」。所以期数/玩法/状态三个筛选框都要
 * 一起搬到服务端。
 *
 * ── 为什么状态筛选要拆成两步 ─────────────────────────────────────────────────
 * `LotteryBet` 没有到 `LotteryDraw` 的 Prisma relation(只存 `drawId` 字符串外键),
 * 「期数」筛选、以及「状态」筛选里的**冲正**(REVERSED)都要看期次表才分得出来
 * (冲正与普通作废在注单行上是同一个值 `VOIDED`,见 `lotteryBetStatus.ts` 顶部注释)。
 * 所以查询分两步:①(有需要时)先查出符合条件的 `LotteryDraw.id` 集合;
 * ②用这个集合(或者压根不查,`needsDrawLookup=false` 时)去筛 `LotteryBet`。
 * 两步都是普通 Prisma 调用,不需要原始 SQL / JOIN。
 */
import { LOTTERY_BET_STATUSES, type LotteryBetStatus } from './lotteryBetStatus';

export interface LotteryBetsQueryInput {
  /** 期号,精确匹配;空 = 不筛。 */
  issue?: string;
  /** 玩法 code(见 `lotteryRules.PLAYS`);空 = 不筛。 */
  play?: string;
  /** 给人看的状态档(`LotteryBetViewKey`);空 = 不筛。认不出来的值按"不筛"处理 ——
   *  静默筛空的表现是玩家分不出"没有这种记录"和"参数坏了"。 */
  status?: string;
}

export interface LotteryDrawLookup {
  /** 要不要先查 `LotteryDraw` 拿 drawId 集合。 */
  needed: boolean;
  /** `needed=true` 时,`LotteryDraw` 的 where(不含 tenantId,调用方自己加)。 */
  where: { issue?: string; status?: 'REVERSED' | { not: 'REVERSED' } };
}

export interface LotteryBetsQueryPlan {
  /** `LotteryBet` 的 where 片段(不含 tenantId/userId,调用方自己加)。 */
  betStatus: LotteryBetStatus | null;
  betPlay: string | null;
  drawLookup: LotteryDrawLookup;
}

/**
 * 把「期数 / 玩法 / 状态」三个筛选值翻成查询计划。
 *
 * `status` 命中 `VOIDED` 或 `REVERSED` 时,`betStatus` 固定给 `VOIDED`(注单行本身
 * 分不出冲正),真正的区分交给 `drawLookup.where.status`。
 */
export function planLotteryBetsQuery(input: LotteryBetsQueryInput): LotteryBetsQueryPlan {
  const issue = input.issue?.trim() || '';
  const play = input.play?.trim() || '';
  const status = input.status?.trim() || '';

  const isKnownStatus = (LOTTERY_BET_STATUSES as readonly string[]).includes(status);
  const needsReversedSplit = status === 'VOIDED' || status === 'REVERSED';
  const needed = !!issue || needsReversedSplit;

  const drawWhere: LotteryDrawLookup['where'] = {};
  if (issue) drawWhere.issue = issue;
  if (status === 'REVERSED') drawWhere.status = 'REVERSED';
  if (status === 'VOIDED') drawWhere.status = { not: 'REVERSED' };

  return {
    betStatus: needsReversedSplit ? 'VOIDED' : isKnownStatus ? (status as LotteryBetStatus) : null,
    betPlay: play || null,
    drawLookup: { needed, where: drawWhere },
  };
}
