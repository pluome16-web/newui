// 活动的**总量闸**判定口径(积木台批 3,PRD `2026-09-11-promo-block-builder` §3.4 / D-18)。
//
// **纯层:无 IO、无 prisma、无 server-only** —— 三道闸都能喂真实数字跑断言(纪律 ②ˣ)。
// 查库归 `promoCaps.ts`,那一层只管取数与加锁,一条判定都不写。
//
// ── 三道闸各回答一句话 ─────────────────────────────────────────────────────
//   · 每日发放上限:这条活动**今天**还能不能再掏钱(按租户本地日)
//   · 总笔数上限:这条活动一共还能不能再发一笔
//   · 总人数上限:这条活动还能不能**再多一个人**参与
//
// ── 为什么不建预算行(D-18)────────────────────────────────────────────────
// 预算行(`RewardBudget`)是「累计毛发放额」那一个数,加不出「今天发了多少」
// 和「发给过几个人」。为这三道闸各建一张带周期的计数表,就是本项目栽过的那种
// 「为了一个开关造一整套设施」;而 `RewardGrant` 本来就一次发放一行,直接聚合就够。
//
// ── 计数只认 `RewardGrant`,不认 `BonusGrant` ──────────────────────────────
// 两张表的完整性不一样:`RewardGrant` **三个发放原语都写**(锁定奖金 / 免打码现金 /
// 可领取),`BonusGrant` 只有锁定奖金档是真的(现金档在周期结算里写的是假行、
// 事件路径压根不写)。拿 `BonusGrant` 数的形态是**纯现金活动的上限永远撞不到**,
// 而那正是最该设上限的一类(免打码现金是直接到余额的钱)。
// 已知的一处代价明写:迁移产物(有 `sourceCampaignId`)的**旧路径历史发放不计入** ——
// 双轨已退役、旧路径不再产生新发放,所以这三道闸对那类规则的语义是「从现在起最多 N」。

/** 运营配的三个数。都可省;一个都没配 = 这条活动不受总量闸约束(绝大多数活动如此)。 */
export interface CapSpec {
  /** 每天最多发多少(分,租户本地日)。 */
  dailyCapCents?: bigint | null;
  /** 总共最多发给多少人。 */
  totalUsers?: number | null;
  /** 总共最多发多少笔。 */
  totalGrants?: number | null;
  /** **一个人**每天最多从这条活动拿多少(分,租户本地日;2026-09-20)。
   *  与 `dailyCapCents` **只差两个字、管的是两件事**:那个是整条活动今天最多发多少,
   *  这个是一个人今天最多拿多少。合成一个的形态是「一个人把整条活动的额度吃光,
   *  别的玩家今天什么都拿不到」。 */
  perUserDailyCapCents?: bigint | null;
}

/** 判定要用到的四个事实。**收已经查好的值**,自己不查库。 */
export interface CapFacts {
  /** 今天(租户本地日)这条活动已经发出去多少。 */
  dayGrantedCents: bigint;
  /** 这条活动一共发过多少笔。 */
  totalGrants: number;
  /** 这条活动一共发给过多少人(去重)。 */
  distinctUsers: number;
  /** **这个人已经参与过没有** —— 决定总人数闸拦不拦得住他,见 `capBlock`。 */
  userAlreadyIn: boolean;
  /** **这个人**今天(租户本地日)从这条活动已经拿了多少(2026-09-20)。
   *  与 `dayGrantedCents` 是两个数:那个是整条活动的,这个是这一个人的。 */
  userDayGrantedCents: bigint;
}

/** 撞了哪一道。**三档不能合并成一个布尔** —— 运营要知道是「今天发完了」(明天自己恢复)
 *  还是「名额满了」(不会恢复),两者的处理动作完全不同。 */
export type CapBlock = 'daily-cap' | 'total-grants' | 'total-users' | 'per-user-daily-cap';

/** 这条活动配了总量闸没有。**没配就整条路径都不该走** —— 不配的活动不该为此多一把锁、
 *  多三次聚合查询,而充值 / 投注是最高频的链路。 */
export function capsDeclared(spec: CapSpec | null | undefined): boolean {
  if (!spec) return false;
  return (spec.dailyCapCents != null && spec.dailyCapCents > 0n)
    || (spec.totalUsers != null && spec.totalUsers > 0)
    || (spec.totalGrants != null && spec.totalGrants > 0)
    || (spec.perUserDailyCapCents != null && spec.perUserDailyCapCents > 0n);
}

/**
 * 这一笔放不放得出去。返回 `null` = 放行。
 *
 * **判定顺序固定:每日 → 总笔数 → 总人数。** 顺序承重的原因不是结果,是**给运营的理由**:
 * 三道同时满了时该说「今天发完了」(明天恢复)还是「名额满了」(不会恢复)——
 * 先报可恢复的那一档,运营才不会去白改一条其实不用改的配置。
 */
export function capBlock(
  spec: CapSpec | null | undefined,
  facts: CapFacts,
  wantCents: bigint,
): CapBlock | null {
  if (!spec) return null;

  // ① 每日上限:**strict 语义,与预算闸同一条比较式**(`已发 + 本笔 > 上限`)。
  //    写成 `已发 >= 上限` 的形态是「上限 $1000、已发 $999、这一笔 $500 照发」——
  //    运营说好的每日封顶被击穿 $499,而账目全对、零报错。
  if (spec.dailyCapCents != null && spec.dailyCapCents > 0n
    && facts.dayGrantedCents + wantCents > spec.dailyCapCents) {
    return 'daily-cap';
  }

  // ①b **每人每日上限**(2026-09-20)。比较式与 ① 逐字同形(`已拿 + 本笔 > 上限`),
  //     理由也一样:写成 `>=` 会被最后一笔击穿。
  //     **排在整条活动的每日上限之后**:两道同时满时先说「整条活动今天发完了」——
  //     那一档明天自己恢复且与这个玩家无关,运营不会去白查某一个人的记录。
  if (spec.perUserDailyCapCents != null && spec.perUserDailyCapCents > 0n
    && facts.userDayGrantedCents + wantCents > spec.perUserDailyCapCents) {
    return 'per-user-daily-cap';
  }

  // ② 总笔数:到数即停,不看这一笔多大。
  if (spec.totalGrants != null && spec.totalGrants > 0 && facts.totalGrants >= spec.totalGrants) {
    return 'total-grants';
  }

  // ③ 总人数。**已经参与过的人不受它约束** —— 它管的是「还能不能再多一个人」。
  //    漏掉 `userAlreadyIn` 的形态最阴:一条「限 100 人、每人 3 次」的活动,
  //    第 100 个人领完第一次之后,**那 100 个人的第二、三次全部停发**,
  //    而运营看到的现象是「活动突然不发钱了」,配置面上三个数看起来都还没满。
  if (spec.totalUsers != null && spec.totalUsers > 0
    && !facts.userAlreadyIn && facts.distinctUsers >= spec.totalUsers) {
    return 'total-users';
  }

  return null;
}

/**
 * 撞闸之后整条活动是不是**对所有人**都停了。
 *
 * 每日 / 总笔数是规则级的(下一个候选人照样撞),总人数是**按人**的(老玩家还能领)——
 * 周期结算一轮几千人,不分这一档的话要么白跑几千次事务,要么把该发的人一起跳过。
 */
export function capStopsWholeRule(b: CapBlock): boolean {
  // ⚠️ **`per-user-daily-cap` 必须落在 false 那一边,而且要显式写出来**(2026-09-20)。
  // 它是**按人**的闸:一个人今天拿满了,后面的候选人照样该拿到钱。
  // 落到 true 那边的后果是**一个人拿满就把整轮结算对所有人停掉** ——
  // 账目全对、零报错,只有对账才看得出来那一轮少发了几千人。
  //
  // 白名单式写法(只列 true 的那几档)本来就会让新值落 false,**但那是巧合不是设计**:
  // 下一个人把它改成「列出 false 的那几档」时,新档会悄悄翻面。
  // 所以这里**显式表态**,并由守卫钉住(`test/promoPerUserCap.test.ts`)。
  if (b === 'per-user-daily-cap') return false;
  return b === 'daily-cap' || b === 'total-grants';
}

/** 分 → `$1,234.50`。本层自己给,保持零依赖(与 `promoBoostSpec` / `promoWithdrawalSpec` 同一处理)。 */
function usd(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}$${whole}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/**
 * 给运营看的那句话。**必须说得出「是哪一档、现在是多少」** ——
 * 只说「被上限拦下」的话,运营唯一能做的就是把三个数挨个调大试一遍。
 */
export function capBlockText(b: CapBlock, spec: CapSpec, facts: CapFacts): string {
  if (b === 'daily-cap') {
    return `今天的发放上限已用完(上限 ${usd(spec.dailyCapCents ?? 0n)},今天已发 ${usd(facts.dayGrantedCents)})`
      + ',明天零点按租户时区自动恢复';
  }
  if (b === 'per-user-daily-cap') {
    return `这个玩家今天从本活动已经拿满(每人每日上限 ${usd(spec.perUserDailyCapCents ?? 0n)},`
      + `他今天已拿 ${usd(facts.userDayGrantedCents)}),明天零点按租户时区自动恢复。`
      + '这是按人算的 —— 活动本身没有停,别的玩家照常发';
  }
  if (b === 'total-grants') {
    return `总笔数已满(上限 ${spec.totalGrants} 笔,已发 ${facts.totalGrants} 笔),不会自动恢复`;
  }
  return `参与人数已满(上限 ${spec.totalUsers} 人,已有 ${facts.distinctUsers} 人),`
    + '已参与的玩家仍可继续领,新玩家不再进入';
}

/** 底栏 / 回读那一行。三项都没配就返回 null(不说「不限」——那一行本来就不该出现)。 */
export function capSummaryText(spec: CapSpec | null | undefined): string | null {
  if (!capsDeclared(spec)) return null;
  const parts: string[] = [];
  if (spec!.dailyCapCents != null && spec!.dailyCapCents > 0n) parts.push(`每天最多 ${usd(spec!.dailyCapCents)}`);
  if (spec!.totalGrants != null && spec!.totalGrants > 0) parts.push(`总共最多 ${spec!.totalGrants} 笔`);
  if (spec!.totalUsers != null && spec!.totalUsers > 0) parts.push(`总共最多 ${spec!.totalUsers} 人`);
  return parts.join(' · ');
}

/**
 * `spec.limits` → 判定要用的三个数。
 *
 * **金额在配置里是「最小单位整数字符串」**(全 spec 一条口径,见 `promoRules` 的 `cents`),
 * 转 bigint 的活只在这一处做 —— 四条发放路径各转一次的形态是其中一处写了 `Number(...)`,
 * 而那是金额红线(浮点)。
 */
export function capsFromLimits(
  limits: { total?: { users?: number; grants?: number }; dailyCapCents?: string } | null | undefined,
): CapSpec | null {
  if (!limits) return null;
  const out: CapSpec = {
    dailyCapCents: limits.dailyCapCents != null ? BigInt(limits.dailyCapCents) : null,
    totalUsers: limits.total?.users ?? null,
    totalGrants: limits.total?.grants ?? null,
  };
  return capsDeclared(out) ? out : null;
}

/**
 * 玩家在活动页看到的那句话。**与给运营的那句刻意不同**:
 * 运营要的是「上限多少、已用多少」,玩家要的是「我还能不能参加、什么时候能」——
 * 把运营那句话直接给玩家,等于把平台的内部额度暴露成一个可以被算计的数字。
 *
 * 三档各自一句,**不合并**:「名额满了」不会恢复、「今天发完了」明天就回来,
 * 而玩家据此决定的是「换一个活动」还是「明天再来」。
 */
export function capPlayerLine(b: CapBlock): string {
  // **不说「你今天拿满了多少」** —— 玩家要的是「还能不能参加、什么时候能」,
  // 把额度数字给他等于把平台的内部上限暴露成一个可以被算计的数。
  if (b === 'per-user-daily-cap') return '你今天在本活动的奖励已经领满了,明天再来。';
  if (b === 'daily-cap') return '今天的名额已经发完了,明天再来看看。';
  if (b === 'total-grants') return '本活动名额已发完,不再接受新的参与。';
  return '本活动参与人数已满,不再接受新玩家参与。';
}
