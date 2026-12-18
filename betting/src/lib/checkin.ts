import 'server-only';
import { prisma } from './prisma';
import { fromMinorUnits, toMinorUnits, ACCOUNT_CURRENCY } from './money';
import { creditCash, keys } from './rewards';
import { scopeBudget } from './rewardScopes';
import { checkinDayKey, isSameCheckinDay, isPrevCheckinDay, rewardDay, nextRewardDay } from './checkinDays';
import { tzOffsetFromConfig } from './tenant';
import { checkinEnabled, CHECKIN_DISABLED_MSG } from './checkinConfig';
import { DomainError } from './domainError';

// 签到任务 (daily check-in streak). One claim per calendar day; consecutive days
// climb a 7-day reward schedule and then HOLD at day 7 — every day from the 7th
// onward pays the day-7 amount (capped, no reset back to day 1). A missed day
// resets the streak to day 1. Rewards are small cash credited straight to the
// withdrawable balance (no wagering), like the daily bonus. Streak + last-claim
// live on the User row.

const CUR = ACCOUNT_CURRENCY;

/**
 * 签到被租户关掉。**继承 `DomainError`** —— 这条消息是写给玩家看的,要原样透出 + 400;
 * 裸 `Error` 会被 `handleError` 当成内部异常,玩家看到的是「服务器错误,请稍后重试」,
 * 而这不是错误、是这个站点的设置(见 `domainError.ts` 头注释)。
 */
export class CheckinDisabledError extends DomainError {}

/**
 * 签到路径上的**业务拒绝**(账号不可用 / 今天已经签过)。理由与上面那条一模一样,
 * 而这三处直到 2026-09-05 都还是裸 `Error` —— 玩家今天签过再点一次「立即签到」,
 * 看到的是「服务器错误,请稍后重试」,服务端同时记一条 500:
 *
 *     [api] 未预期异常 Error: 今日已签到,明天再来 @ …
 *     POST /api/account/checkin → HTTP=500 拒绝「服务器错误,请稍后重试」
 *
 * **这不是故障,是正常的业务拒绝** —— 记成 500 会让错误率监控把每一次重复点击
 * 都算成一次服务器故障(真故障淹在里面),而玩家看到的是一句与事实无关的话。
 */
export class CheckinError extends DomainError {}

// 7-day reward ladder in USD cents; day 7 is the sustained "max" reward paid
// every day once reached. Tenant may override via config.checkinSchedule
// (array of 7 USD numbers). Default: $1,$1,$2,$2,$3,$3,$8 (day 7 boosted).
const DEFAULT_SCHEDULE = [100, 100, 200, 200, 300, 300, 800];

// 奖励档口径(`rewardDay` / `nextRewardDay`)住在 `checkinDays.ts` —— **本文件第 1 行是
// `import 'server-only'`,测试文件 import 它会整个中止且只表现为「少跑了几条」**(纪律 ②ᶜ)。
// 决定发多少钱的判定放在这里 = 零覆盖且不报错。

export function checkinSchedule(tenantConfig: unknown): number[] {
  const cfg = tenantConfig as Record<string, unknown> | null;
  const raw = cfg?.checkinSchedule;
  if (Array.isArray(raw) && raw.length === 7 && raw.every((n) => typeof n === 'number' && n >= 0)) {
    // USD -> cents via string-exact BigInt (no float * 100), per the money invariant.
    return raw.map((n) => Number(toMinorUnits(String(n), ACCOUNT_CURRENCY)));
  }
  return DEFAULT_SCHEDULE;
}

/**
 * 签到日键 `YYYY-MM-DD`,按**租户时区**切(ADR-42 批三,2026-08-12)。
 *
 * ── 改了什么、为什么敢改 ──────────────────────────────────────────────────
 * 之前是 `${getFullYear()}-${getMonth()}-${getDate()}` —— 既跑**服务器进程时区**,
 * 又用 0 基月(7 月写成 `2026-6-19`)。旧注释说「改格式 = 改幂等域,会让切换当天的
 * 老用户被判成今天还没签而重复领取」——**这个顾虑不成立,原因在判据的顺序上**:
 * 「今天签过没」的第一道闸是 `isSameDay(user.lastCheckinAt, now)`,**两边都走这个函数**,
 * 所以只要**日界**不变,换什么字符串格式它都照常拦住;日键只是同日重复点击的第二道兜底。
 * 而日界确实没变 —— 迁移当天服务器钟与租户钟同值,`scripts/tz-migration-parity.ts`
 * 对现网租户逐时刻验证过「新旧实现的分日完全一致」。
 *
 * ⚠️ **`dateKey` 只有签到自己在写,没有任何地方按值查或按范围筛**(迁移前 grep 确认),
 * 所以格式变更不会让别处的查询落空。`CheckinClaim.dateKey` 的存量行沿用旧格式,
 * 与新行不冲突 —— 它们的唯一约束是 `(tenantId, userId, dateKey)`,同一天不会既有旧键
 * 又新插一行,因为第一道闸先拦住了。
 */
export function dayStr(d: Date, tzOffsetMin: number): string {
  return checkinDayKey(d, tzOffsetMin);
}
const isSameDay = isSameCheckinDay;
const isYesterday = isPrevCheckinDay;

export interface CheckinStatus {
  /** 这个租户开着签到吗。**关闭时 `canClaim` 恒为 false**,但 `streak` 仍是真值 ——
   *  连签天数是既成事实,不是待遇;关掉签到不该把玩家已经攒的天数说成 0。 */
  enabled: boolean;
  canClaim: boolean;
  streak: number;        // current consecutive-day streak
  nextDay: number;       // 1..7 — reward day the next claim lands on (caps at 7)
  schedule: { day: number; amount: string; claimed: boolean; isNext: boolean }[];
}

export async function getCheckinStatus(userId: string, tenantConfig: unknown, now = new Date()): Promise<CheckinStatus> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { lastCheckinAt: true, checkinStreak: true } });
  const schedule = checkinSchedule(tenantConfig);
  const tz = tzOffsetFromConfig(tenantConfig);
  const enabled = checkinEnabled(tenantConfig);
  const last = user?.lastCheckinAt ?? null;
  const claimedToday = last ? isSameDay(last, now, tz) : false;

  // 勘误(2026-08-14):这里原本按 `claimedToday ? 当前连签数 : 连签数+1` 分支,
  // 于是「今天已签」时 `nextDay` 退化成**当前这一档**,与字段名和注释全都矛盾。
  // ai-support 侧字段对账查出:连签 3 天的玩家,AI 播报「下次签到奖励 300」,
  // 而签到页第 4 天写着 400。口径已抽进 `nextRewardDay`(上面),这里只负责接线。
  //
  // 这个错**只从客服接口漏出去**:玩家端两个组件读的是 `isNext` 与 `streak`,
  // 而它们都被 `!claimedToday` 挡住,所以页面一直是对的、接口一直是错的。
  const nextDay = nextRewardDay(
    user?.checkinStreak ?? 0,
    claimedToday,
    last !== null && isYesterday(last, now, tz),
  );
  // Progress along the 1..7 ladder; once maxed it holds at day 7 (days 1..6 stay
  // filled, day 7 recurs as the next claimable).
  const claimedInCycle = claimedToday ? rewardDay(user!.checkinStreak) : (nextDay - 1);

  return {
    enabled,
    // 关闭时**这里就把 `canClaim` 摁成 false**:它是全站「今天还能不能签」的单一读侧,
    // 玩家端四处入口与 AI 客服都从它派生 —— 各处自己再判一次开关必然漏一处。
    canClaim: enabled && !claimedToday,
    // 两个分支曾经写成一模一样的三元式,读起来像"分情况"其实不分 —— 就是它让人
    // 以为 `nextStreak` 那一支也是有意为之的。
    streak: user?.checkinStreak ?? 0,
    nextDay,
    schedule: schedule.map((cents, i) => {
      const day = i + 1;
      return {
        day,
        amount: fromMinorUnits(BigInt(cents), CUR),
        claimed: day <= claimedInCycle,
        // 关闭时不许有任何一格高亮成「今日可领 $X」—— 那是在承诺一笔领不到的钱。
        isNext: enabled && !claimedToday && day === nextDay,
      };
    }),
  };
}

export interface CheckinResult { amount: string; streak: number; day: number }

export async function claimCheckin(userId: string, tenantId: string, tenantConfig: unknown, now = new Date()): Promise<CheckinResult> {
  // **服务端真的拒**,不是只藏界面(T13)。只藏入口的形态是:玩家直接打 POST 照样领钱,
  // 而后台显示「已关闭」—— 账目全对、没有任何报错,只有月底对账才看得出来多发了钱。
  // 闸在事务之前:关着的时候一次数据库往返都不该发生。
  if (!checkinEnabled(tenantConfig)) throw new CheckinDisabledError(CHECKIN_DISABLED_MSG);
  const schedule = checkinSchedule(tenantConfig);
  const tz = tzOffsetFromConfig(tenantConfig);
  const dateKey = dayStr(now, tz);

  return prisma.$transaction(async (tx) => {
    // 带 tenantId:发放侧(RewardGrant / CheckinClaim / 账本)全都按传入的 tenantId 落账,
    // 用户读却只按主键 —— 两者一旦不一致就是跨租户发钱。会话保证了一致,但隔离铁律
    // 要的是"查询自己带着约束",不是"上游记得对"。
    const user = await tx.user.findFirst({ where: { id: userId, tenantId }, select: { lastCheckinAt: true, checkinStreak: true, status: true } });
    if (!user || user.status !== 'ACTIVE') throw new CheckinError('账户不可用');
    if (user.lastCheckinAt && isSameDay(user.lastCheckinAt, now, tz)) throw new CheckinError('今日已签到,明天再来');

    const streak = user.lastCheckinAt && isYesterday(user.lastCheckinAt, now, tz) ? user.checkinStreak + 1 : 1;
    const day = rewardDay(streak);
    const amountCents = BigInt(schedule[day - 1] ?? 0);

    if (amountCents > 0n) {
      // **双判据并存**:上面的 `isSameDay(lastCheckinAt)` 是旧判据,这里的 key 是新判据,
      // 任一命中即拒。旧判据**不能删** —— 双轨时代的老用户 `lastCheckinAt` 已置但没有
      // CheckinClaim / RewardGrant 行,只靠新判据会让他们当天再领一次(一次性重复发放)。
      const res = await creditCash.grant(tx, {
        tenantId, userId, amountCents, reason: 'checkin',
        idempotencyKey: keys.checkin(userId, dateKey),
        budgetRef: scopeBudget('mech:checkin'),
        sourceType: 'checkin',
        sourceMeta: { day, streak, dateKey },
      });
      if (!res.granted) throw new CheckinError('今日已签到,明天再来');
      // 领取行是**域内可读的签到日历**(RewardGrant 是审计表,键是字符串、不便按月查)。
      // 用 createMany+skipDuplicates 而非 create:事务内唯一冲突会 ABORT 整个事务
      // (ADR-21 约束 1),此处虽与 RewardGrant 键一一对应、正常不该冲突,
      // 但一个"理论不会发生"的 create 在资金事务里不值得赌。
      await tx.checkinClaim.createMany({
        data: [{ tenantId, userId, dateKey, grantId: res.grantId ?? null }],
        skipDuplicates: true,
      });
    }
    await tx.user.update({ where: { id: userId }, data: { lastCheckinAt: now, checkinStreak: streak } });
    return { amount: fromMinorUnits(amountCents, CUR), streak, day };
  });
}
