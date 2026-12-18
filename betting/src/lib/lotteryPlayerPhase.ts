// 六合彩 · 玩家页「现在处在哪个阶段」的判定(纯模块,无 IO;玩家页组件与单测共用)。
//
// 2026-09-17 PO 定(1A 2A 3A 4A 5A)。四个阶段,玩家页的期数区、投注区、按钮、刷新全按它分:
//   · open     —— 当前期在卖(截止时间还没到);
//   · closed   —— 当前期已封盘、还没开奖(接口给的当前期截止时间已过);下一期若已排好,横幅里说它什么时候开;
//   · upcoming —— 没有在卖 / 待开奖的期,但下一期已排好(已确认赔率、等开盘);
//   · idle     —— 什么都没有:本期已开奖,下一期还没排(运营没建、或只是草稿 —— 草稿对玩家不可见,PO 5A)。
//
// 「在不在卖」按**玩家浏览器的时钟**对比截止时间判(与原来的倒计时同一口径),所以判定放在前端可用的纯层,
// 而不是由接口给一个状态 —— 接口给的状态在页面停留期间会过期,倒计时归零那一秒就该切成 closed。

export interface PhaseCurrentDraw { issue: string; closeAt: string; drawDate: string | null }
export interface PhaseNextDraw { issue: string; openAt: string | null; drawDate: string | null }

export type LotteryPlayerPhase =
  | { kind: 'open'; current: PhaseCurrentDraw; closeInMs: number }
  | { kind: 'closed'; current: PhaseCurrentDraw; next: PhaseNextDraw | null }
  | { kind: 'upcoming'; next: PhaseNextDraw }
  | { kind: 'idle' };

export function lotteryPlayerPhase(
  input: { currentDraw: PhaseCurrentDraw | null | undefined; nextDraw: PhaseNextDraw | null | undefined },
  nowMs: number,
): LotteryPlayerPhase {
  const { currentDraw, nextDraw } = input;
  if (currentDraw) {
    const closeInMs = new Date(currentDraw.closeAt).getTime() - nowMs;
    if (closeInMs > 0) return { kind: 'open', current: currentDraw, closeInMs };
    return { kind: 'closed', current: currentDraw, next: nextDraw ?? null };
  }
  if (nextDraw) return { kind: 'upcoming', next: nextDraw };
  return { kind: 'idle' };
}

/**
 * 下一期离开盘还有多久。`null` = **即将开盘**:没设开盘时间(排队中,下一轮定时任务就开),
 * 或开盘时间已过但还没开(定时任务每分钟一轮,有一拍延迟)—— 两种都不能显示一个负数或 00:00:00。
 */
export function openInMs(next: PhaseNextDraw, nowMs: number): number | null {
  if (!next.openAt) return null;
  const ms = new Date(next.openAt).getTime() - nowMs;
  return ms > 0 ? ms : null;
}

/** 不在卖的三个阶段都要自己刷新(PO 4A):开奖结果出来、下一期开盘,玩家停在页面上都得看得到。 */
export const LOTTERY_IDLE_POLL_MS = 30_000;
export function shouldPollLottery(phase: LotteryPlayerPhase): boolean {
  return phase.kind !== 'open';
}

/** 投注按钮在不能投注时说什么。只有 closed 说「已封盘」—— 原来 upcoming / idle 也说「已封盘」,那时根本没有在卖的期。 */
export function lockedBetLabel(kind: Exclude<LotteryPlayerPhase['kind'], 'open'>): string {
  return kind === 'closed' ? '已封盘' : kind === 'upcoming' ? '未开盘' : '暂未开售';
}

/** 开奖日 `YYYY-MM-DD` → `9月18日`(按字符串取,不经 Date,不做时区换算 —— 与近期开奖同一条口径)。 */
export function drawDateLabel(drawDate: string | null): string | null {
  const m = drawDate?.match(/^\d{4}-(\d{2})-(\d{2})$/);
  return m ? `${Number(m[1])}月${Number(m[2])}日` : null;
}

/** 倒计时 `hh:mm:ss`(小时不封顶,开盘在三天后就是 `72:00:00`)。 */
export function hms(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}
