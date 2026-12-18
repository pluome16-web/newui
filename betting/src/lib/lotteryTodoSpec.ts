/**
 * 六合彩待办的**口径层**(纯模块:零 IO、零 prisma、零 `server-only`)。
 *
 * 为什么单独一个文件而不是和读侧放一起(2026-09-11 T05):
 * ① 决定「几期待处理 / 算不算停售」的判定要有**真能跑的单测** —— 长在 import 链上带 prisma
 *    的文件里,测试文件连 import 都可能跑不起来(纪律 ②ᶜ 的形态);
 * ② **顶栏待办条是客户端组件**(`AdminShell.tsx`),它要用这里的文案;而读侧 `lotteryTodo.ts`
 *    引用闭包一路连到 prisma,客户端组件引它会被 `test/clientBundleSafety.test.ts` 拦下
 *    (那道守卫是一次生产停机换来的)。
 *
 * 读侧与接线见 `src/lib/lotteryTodo.ts` 的文件头(三条口径写在那儿,别在这里重抄)。
 */

/** 待人工处理:已封盘待录号 + 已录号待审核。**全部,不只超时的**(超时那一档归平台侧的降级信号)。 */
export const LOTTERY_PENDING_STATUSES = ['CLOSED', 'ENTERED'] as const;
/** 算「在售」的状态:投注中 + 排队待开盘。与 `runLotteryTick` 的 lanes 同一个集合。 */
export const LOTTERY_LIVE_STATUSES = ['OPEN', 'SCHEDULED'] as const;

export interface LotteryPendingDraw {
  issue: string;
  status: string;
  closeAt: Date;
}

export interface LotteryTodoView {
  /** 待录号 / 待审核的期数。 */
  pendingCount: number;
  /** 其中封盘最久的那一期(按 `closeAt` 升序的第一条);没有就是 null。 */
  oldest: LotteryPendingDraw | null;
  /** 已启用的彩种里,有没有哪个既没有投注中也没有排队待开的期次 —— 即**实际停售**。 */
  noLiveDraw: boolean;
  /** 上面那些停售彩种手里的草稿数(草稿不开卖,要运营确认赔率才排得上队)。 */
  draftCount: number;
}

/** 由查询结果算结论。无 IO —— 判定有单测 `test/lotteryTodo.test.ts`。 */
export function lotteryTodoFrom(args: {
  /** CLOSED + ENTERED 的期次,按 `closeAt` 升序。 */
  pending: LotteryPendingDraw[];
  /** 本租户**已启用**的彩种 code。 */
  enabledCodes: string[];
  /** 有 OPEN 或 SCHEDULED 期次的彩种 code。 */
  liveCodes: string[];
  /** 各彩种的草稿数。 */
  draftsByCode: Record<string, number>;
}): LotteryTodoView {
  const live = new Set(args.liveCodes);
  const stalled = args.enabledCodes.filter((c) => !live.has(c));
  return {
    pendingCount: args.pending.length,
    oldest: args.pending[0] ?? null,
    noLiveDraw: stalled.length > 0,
    draftCount: stalled.reduce((s, c) => s + (args.draftsByCode[c] ?? 0), 0),
  };
}

/**
 * 「无在售期」这一项的文案,顶栏与首页共用一份。
 *
 * 两处的形状不同(顶栏只有一行字 + 角标,首页是标题 + 一句上下文),所以拆成两半:
 * 顶栏用 `lotteryNoLiveLabel`(标题里带上草稿那句),首页用 `LOTTERY_NO_LIVE_LABEL` 当标题、
 * 把 `lotteryDraftHint` 拼进 hint —— **草稿那句话只有这一份**,各写一遍的形态是
 * 两处说的期数不一样。
 */
export const LOTTERY_NO_LIVE_LABEL = '六合彩当前无在售期';
export function lotteryDraftHint(draftCount: number): string {
  return draftCount > 0 ? `${draftCount} 期草稿待确认赔率` : '';
}
export function lotteryNoLiveLabel(draftCount: number): string {
  const hint = lotteryDraftHint(draftCount);
  return hint ? `${LOTTERY_NO_LIVE_LABEL} · ${hint}` : LOTTERY_NO_LIVE_LABEL;
}
