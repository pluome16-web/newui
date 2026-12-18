/**
 * 六合彩「结算后效果」的判定口径(纯层:无 IO、无 `server-only`,单测直接喂)。
 * 战役「六合彩结算吞吐」T06b · PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` §3.5。
 *
 * ── 为什么要有这一层 ────────────────────────────────────────────────────────
 * 一期结完之后有三件事:给中奖玩家发站内信、给派彩过阈值的玩家建大奖风控标记、VIP 定级。
 * 原来由 `settleDraw` 在期次标成「已开奖」之后**逐人串行直调**,每件都吞掉异常 —— 进程在那之后
 * 重启,没做完的人永远不补;真要重跑,信会重发。现在改由「本期结算了」(`lottery.settled`)事件的
 * 订阅者 `lottery-post-settle`(`lotteryPostSettle.ts`)按期成组做,锚是 `LotteryDrawEffect`
 * 每个(期次, 玩家, 效果种类)一行 —— **锚与信 / 标记同一个事务**,所以重启能补、重试不重发。
 *
 * 这里放的是那个订阅者里**所有口径**:效果种类的取值、谁该收信、谁进大奖判定、分组、
 * 目标 VIP 等级、中奖信文案、上线过渡判断。handler 只做 IO,不在别处另算一遍。
 */
import { fromMinorUnits } from './money';
import { vipLevelForXp, type VipTier } from './vipConfig';
import { PLAYER_BETS_ENTRY } from './lotteryDrawActions';

/**
 * `LotteryDrawEffect.kind` 的全部取值(schema 刻意存字符串、不建枚举,取值集合只在这里一份)。
 * 新增一种效果 = 加一个值,不改表结构。**改名 = 让已写下的锚全部失效**(重试时会重发),别动。
 */
export const DRAW_EFFECT = {
  /** 中奖站内信(给本期有派彩的玩家,一人一封)。 */
  WIN_NOTICE: 'WIN_NOTICE',
  /** 大奖风控标记(派彩过租户大奖阈值的玩家,一人一条)。 */
  BIG_WIN: 'BIG_WIN',
} as const;
export type DrawEffectKind = (typeof DRAW_EFFECT)[keyof typeof DRAW_EFFECT];

/**
 * 每个事务处理多少人(中奖信 / 大奖标记各自分组)。**1000 的依据**:一组一个事务,事务里是
 * 一条锚 `INSERT … RETURNING` + 一条信 `INSERT`,行数与组大小同阶;1000 行两条批量语句远在
 * 15 秒事务上限之内,而 5 万注的期次中奖人数也只有几十组。**没有观测依据**(测量 = A,
 * 本机只测结构),上线后若单组耗时明显再调。仅测试可改(`lotteryPostSettle._setPostSettleGroupForTest`)。
 */
export const POST_SETTLE_GROUP = 1000;

/** 按组切。`size` 非正时整体算一组(防注入口传错值时死循环)。 */
export function chunk<T>(xs: readonly T[], size: number): T[][] {
  if (!(size > 0)) return xs.length ? [xs.slice()] : [];
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

/** 该期一行按(玩家, 注单状态)汇总的注单数据 —— handler 一次 `groupBy` 读出来。 */
export interface DrawBetAggRow {
  userId: string;
  status: string; // 'WON' | 'LOST' | 'DRAWN'(其它状态不参与,传进来也忽略)
  amountCents: bigint;
  payoutCents: bigint;
}

/** 一个参与玩家在本期的结算后事实。 */
export interface DrawUserFacts {
  userId: string;
  /** 本期中奖派彩(WON 那部分)。> 0 才收中奖信,信里写的就是它。 */
  winPayoutCents: bigint;
  /** 大奖判定用的派彩 = 中奖派彩 + 和局退回的本金(与改前 `accruePostSettlement` 同一口径)。 */
  bigWinPayoutCents: bigint;
}

/**
 * 把(玩家, 状态)汇总行折成每个玩家的事实。**人群 = 本期有 WON 或 LOST 注单的玩家**,
 * 与改前逐字一致:改前的循环只遍历 WON / LOST,只押和局的玩家不进大奖判定、不定级(和局不计经验)。
 * 结果按 userId 升序 —— 分组、断言都依赖一个确定的顺序。
 */
export function drawUserFacts(rows: readonly DrawBetAggRow[]): DrawUserFacts[] {
  const by = new Map<string, { settled: boolean; win: bigint; drawn: bigint }>();
  for (const r of rows) {
    if (r.status !== 'WON' && r.status !== 'LOST' && r.status !== 'DRAWN') continue;
    const u = by.get(r.userId) ?? { settled: false, win: 0n, drawn: 0n };
    if (r.status === 'DRAWN') u.drawn += r.payoutCents;
    else { u.settled = true; u.win += r.payoutCents; } // LOST 的派彩为 0,加上也不改值 —— 与改前 u.payout 同口径
    by.set(r.userId, u);
  }
  return [...by.entries()]
    .filter(([, u]) => u.settled)
    .map(([userId, u]) => ({ userId, winPayoutCents: u.win, bigWinPayoutCents: u.win + u.drawn }))
    .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
}

/** 收中奖信的人:本期有中奖派彩的玩家(输家不发,避免「补刀」)。 */
export function winNoticeUsers(facts: readonly DrawUserFacts[]): DrawUserFacts[] {
  return facts.filter((f) => f.winPayoutCents > 0n);
}

// ── 中奖信文案(D-284 ①:逐字沿用改前格式)──────────────────────────────────
// **全仓唯一一份**:发信与上线过渡判断都调这里,`test/lotteryPostSettle.test.ts` 钉着别处不许再写这几个字面量。

export const WIN_NOTICE_SENDER = '六合彩开奖';
export function winNoticeTitle(issue: string): string {
  return `${issue} 期开奖 · 恭喜中奖`;
}
export function winNotice(args: {
  issue: string; drawNumbers: readonly number[]; specialNumber: number | null; payoutCents: bigint; currency: string;
}): { senderLabel: string; title: string; body: string } {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const numbersText = `${args.drawNumbers.map(pad2).join(' ')}${args.specialNumber != null ? ` 特 ${pad2(args.specialNumber)}` : ''}`;
  return {
    senderLabel: WIN_NOTICE_SENDER,
    title: winNoticeTitle(args.issue),
    body: `本期开奖号码 ${numbersText}。您中奖派彩 $${fromMinorUnits(args.payoutCents, args.currency)} 已到账,详情见${PLAYER_BETS_ENTRY}。`,
  };
}

// ── VIP 定级 ───────────────────────────────────────────────────────────────

/**
 * 需要升级的玩家:按当前经验算出的目标等级 > 当前等级。只对这些人调 `materializeVipLevel`
 * (它自己仍会复读、条件更新 `vipLevel < target`,并发安全在那边)。这里只是省掉「每人一次查询」。
 */
export function vipUpgradeUserIds(users: ReadonlyArray<{ id: string; vipXp: bigint; vipLevel: number }>, tiers: VipTier[]): string[] {
  return users.filter((u) => vipLevelForXp(u.vipXp, tiers) > u.vipLevel).map((u) => u.id);
}

// ── 上线过渡(PRD §3.5「上线过渡」· D-284 ②)─────────────────────────────────
// ⚠️ 删除条件:上线满 24 小时后的下一个发布删除本段(回看窗口 1 小时,24 小时足够),同批删守卫
//    `test/lotteryPostSettle.test.ts`「上线过渡」那一组与 handler 里调用这两个函数的那一段。
//    登记在 docs/roadmap.md 任务池。
//
// 为什么要有:补漏每轮从游标往回多看 1 小时(`promoBackfill.ts` 的 `OVERLAP_MS`),上线前由旧代码
// 结完、已经直接发过信、报过大奖的期次,会被新订阅者再处理一次。handler 只在「该期一个锚都没有」时
// 调下面两个判定,认出来的人**只补锚、不再发**。
// 两条都要求「不早于该期 settledAt」:没有它,将来多彩种同期号时会把别的彩种的信当成本期的;
// 大奖那条还要求 source 等于本期彩种码 —— 自研 / cryptogame / EliteHubz 也建 big_win
// (source 分别是游戏码 / `cg:…` / `eh:…`),不加这条,玩家开奖后在老虎机中个大奖,本期大奖永远不建。

/** 这封信是不是旧代码给本期这个玩家发过的中奖信。 */
export function isLegacyWinNotice(
  n: { targetUserId: string | null; senderLabel: string; title: string; createdAt: Date },
  draw: { issue: string; settledAt: Date | null }, userId: string,
): boolean {
  if (!draw.settledAt) return false;
  return n.targetUserId === userId
    && n.senderLabel === WIN_NOTICE_SENDER
    && n.title === winNoticeTitle(draw.issue)
    && n.createdAt.getTime() >= draw.settledAt.getTime();
}

/** 这条风控标记是不是旧代码给本期这个玩家建过的大奖标记。 */
export function isLegacyBigWinFlag(
  f: { userId: string; type: string; detail: unknown; createdAt: Date },
  draw: { lotteryCode: string; settledAt: Date | null }, userId: string,
): boolean {
  if (!draw.settledAt) return false;
  const source = f.detail && typeof f.detail === 'object' ? (f.detail as { source?: unknown }).source : undefined;
  return f.userId === userId
    && f.type === 'big_win'
    && source === draw.lotteryCode
    && f.createdAt.getTime() >= draw.settledAt.getTime();
}
