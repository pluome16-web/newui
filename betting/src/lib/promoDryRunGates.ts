import { riskBandBlocks } from './promoRules';
import { periodStartUtc } from './promoLimitPeriods';
import { capBlock, type CapSpec } from './promoCapSpec';

// 试算的**三道闸模拟**(纯函数,零 IO,可单独喂数据跑)。
//
// ── 为什么值得单独一层 ────────────────────────────────────────────────────
// 升级前的预演在文件头明写自己是**上界**:不模拟预算扣减、不模拟每人限领、
// 不模拟风控。于是它回答的是「最多可能发多少」,而运营真正要问的是「大概会发多少」。
// 在有额度闸和限领的活动上,两者能差几倍 —— 数字一旦不可信,运营就不看了,
// 这个功能等于没做。
//
// ── 判定必须与执行器同源 ──────────────────────────────────────────────────
// 三道闸的**口径**照抄执行器的判定顺序与比较式(见下面每道闸的注释),
// 风控更是直接调 `riskBandBlocks` 这个唯一实现。试算自己写一套判定的形态是
// 「试算说会发、真跑不发」—— 比没有试算更糟,因为运营是照着它调预算的。
//
// ── 与真发放的一个本质差别:这里要**累计** ─────────────────────────────────
// 真执行器每来一个事件都重新读一次预算快照(那时钱已经真发出去了);
// 试算里没有任何东西真的发生,所以额度和限领次数都要在回放过程中自己累计。
// 不累计的形态是:一条额度只够发 3 笔的活动,试算出 300 笔全命中。

/** 一条命中:某个玩家在某个时刻、按规则该拿多少。 */
export interface DryRunHit {
  userId: string;
  amountCents: bigint;
  occurredAt: Date;
}

export interface GateInput {
  /** 按时间升序的命中序列 —— 顺序决定谁先吃掉额度,乱序会让结果不确定。 */
  hits: readonly DryRunHit[];
  /** 玩家 → 风控档位。取不到 = 没有档位,不拦。 */
  riskBands: ReadonlyMap<string, string | null>;
  /** 每人限领上限。`undefined` = 不限次。 */
  perUserMax?: number;
  /** 窗口**开始之前**每个玩家已经领过几次(存量,不是本次回放里的)。 */
  priorCounts: ReadonlyMap<string, number>;
  /** 活动额度(分)。`null` = 不限额。 */
  budgetCents: bigint | null;
  /** 已用掉的额度(分)。 */
  grantedCents: bigint;
  /** 严格档 = 用完立即停发;宽松档 = 超了照发,只记录告警。 */
  strict: boolean;
  /** 总量闸(批 3)。`null` = 这条活动没配。 */
  caps?: CapSpec | null;
  /** 租户时区偏移(分)—— 每日上限的日界按它切,与执行器同一把尺子。 */
  offsetMin: number;
}

export interface GateBreakdown {
  /** 被拦掉的笔数。 */
  count: number;
  /** 被拦掉的金额(分)—— 「不模拟这三道闸会虚报多少」就是这三个数之和。 */
  cents: bigint;
}

export interface GateResult {
  /** 真的会发出去的笔数 / 金额 / 去重人数。 */
  granted: number;
  grantedCents: bigint;
  users: number;
  blocked: { risk: GateBreakdown; perUser: GateBreakdown; budget: GateBreakdown; caps: GateBreakdown };
  /** 宽松档下超出额度的部分 —— 它**发出去了**,但运营该知道超了多少。 */
  overBudgetCents: bigint;
  /** 上界(三道闸都不模拟时的总额)—— 用来告诉运营「不模拟会虚报成多少」。 */
  upperBoundCents: bigint;
}

const empty = (): GateBreakdown => ({ count: 0, cents: 0n });

/**
 * 把「命中序列」过一遍三道闸。
 *
 * **判定顺序与执行器一致**:风控 → 每人限领 → 预算。顺序不是随便定的 ——
 * 被风控拦掉的人不该占用限领次数,被限领拦掉的笔不该占用额度,
 * 换个顺序算出来的三个拦截数就都不对了(总额碰巧还可能一样,更难发现)。
 */
export function runDryRunGates(input: GateInput): GateResult {
  const blocked = { risk: empty(), perUser: empty(), budget: empty(), caps: empty() };
  // ── 总量闸的回放口径(批 3)────────────────────────────────────────────
  // **从零起算**:试算回放的是「这条规则如果在这段窗口里跑,会发成什么样」,
  // 所以三个计数在窗口开始时都是 0。拿规则的真实历史来垫底是错的 ——
  // 那会把「上周已经发满了」算进一段**还没发生过**的回放里。
  // 代价明写:对一条已经在跑、且快撞上限的活动,试算会比实际乐观。
  const capDay = new Map<number, bigint>();      // 租户本地日 → 那天已发多少
  // 「那天**这个人**拿了多少」(2026-09-20,每人每日上限)。键带上 userId ——
  // 与 `capDay` 合用一个的形态是「一个人的额度被当成整条活动的」,两种都静默。
  // **选择建模而不是「写明未模拟」**:这里本来就在逐日累计,多一维人几乎零成本,
  // 而不建模的代价是运营看到的人数与金额偏高(PRD §5 给的是二选一)。
  const capUserDay = new Map<string, bigint>();  // `${日}|${userId}` → 那天他拿了多少
  const capUsers = new Set<string>();            // 参与过的人
  let capGrants = 0;
  const used = new Map<string, number>();
  const grantedUsers = new Set<string>();
  let grantedCents = 0n;
  let granted = 0;
  let spent = input.grantedCents;
  let overBudgetCents = 0n;
  let upperBoundCents = 0n;

  for (const hit of input.hits) {
    upperBoundCents += hit.amountCents;

    // ① 风控硬闸。**调唯一实现**,不在这里复述"high 就拦"这条规则 ——
    // 复述一遍的形态是引擎改了档位口径而试算还按老的算。
    if (riskBandBlocks(input.riskBands.get(hit.userId) ?? null)) {
      blocked.risk.count += 1; blocked.risk.cents += hit.amountCents;
      continue;
    }

    // ② 每人限领:存量 + 本次回放里已经给他发的。
    // 执行器的比较式是 `priorGrantCount >= perUser.max`,这里照抄。
    if (input.perUserMax !== undefined) {
      const already = (input.priorCounts.get(hit.userId) ?? 0) + (used.get(hit.userId) ?? 0);
      if (already >= input.perUserMax) {
        blocked.perUser.count += 1; blocked.perUser.cents += hit.amountCents;
        continue;
      }
    }

    // ③ 预算。执行器的比较式是 `grantedCents + amountCents > budgetCents`,
    // 区别只在于这里的 `spent` 要自己累计(试算没有真的发钱去推动快照)。
    if (input.budgetCents !== null && spent + hit.amountCents > input.budgetCents) {
      if (input.strict) {
        // 严格档:用完立即停发 —— 后面的命中会一条条继续撞在这道闸上
        blocked.budget.count += 1; blocked.budget.cents += hit.amountCents;
        continue;
      }
      // 宽松档:照发,但把超出的部分单独记出来给运营看
      const over = spent + hit.amountCents - (input.budgetCents > spent ? input.budgetCents : spent);
      overBudgetCents += over > hit.amountCents ? hit.amountCents : over;
    }

    // ④ 总量闸。**排在预算之后** —— 与前三道同一条理由:被预算拦掉的笔不该
    //    占掉总笔数 / 总人数的名额。判定调 `capBlock` 这个唯一实现,
    //    这里一条口径都不复述(试算自己写一套的形态是「试算说会发、真跑不发」)。
    const dayKey = periodStartUtc('day', hit.occurredAt, input.offsetMin)!.getTime();
    if (input.caps) {
      const hitCap = capBlock(input.caps, {
        dayGrantedCents: capDay.get(dayKey) ?? 0n,
        totalGrants: capGrants,
        distinctUsers: capUsers.size,
        userAlreadyIn: capUsers.has(hit.userId),
        userDayGrantedCents: capUserDay.get(`${dayKey}|${hit.userId}`) ?? 0n,
      }, hit.amountCents);
      if (hitCap) {
        blocked.caps.count += 1; blocked.caps.cents += hit.amountCents;
        continue;
      }
    }

    granted += 1;
    grantedCents += hit.amountCents;
    spent += hit.amountCents;
    grantedUsers.add(hit.userId);
    used.set(hit.userId, (used.get(hit.userId) ?? 0) + 1);
    capDay.set(dayKey, (capDay.get(dayKey) ?? 0n) + hit.amountCents);
    capUserDay.set(`${dayKey}|${hit.userId}`, (capUserDay.get(`${dayKey}|${hit.userId}`) ?? 0n) + hit.amountCents);
    capUsers.add(hit.userId);
    capGrants += 1;
  }

  return {
    granted,
    grantedCents,
    users: grantedUsers.size,
    blocked,
    overBudgetCents,
    upperBoundCents,
  };
}

/** 金额分布的一档。 */
export interface DistributionBucket {
  /** 这一档的下界(分,含)。 */
  fromCents: bigint;
  /** 上界(分,不含);`null` = 最后一档,没有上界。 */
  toCents: bigint | null;
  count: number;
}

export interface Distribution {
  /** 人均(分)。没有命中时为 0。 */
  avgCents: bigint;
  /** 中位数(分)。 */
  medianCents: bigint;
  maxCents: bigint;
  buckets: DistributionBucket[];
}

/** 分档的边界(分):$1 / $10 / $50 / $200 / $1000。 */
const EDGES: readonly bigint[] = [100n, 1_000n, 5_000n, 20_000n, 100_000n];

/**
 * 金额分布 —— 回答「是发给很多人一点点,还是发给几个人一大笔」。
 *
 * 只给总额的话这两种看起来一样,而它们的风险完全不同:
 * 后者往往意味着规则被少数人薅住了。
 */
export function amountDistribution(amounts: readonly bigint[]): Distribution {
  if (amounts.length === 0) {
    return { avgCents: 0n, medianCents: 0n, maxCents: 0n, buckets: [] };
  }
  const sorted = [...amounts].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const total = sorted.reduce((s, v) => s + v, 0n);
  const mid = Math.floor(sorted.length / 2);
  // 偶数个取中间两个的均值 —— 与「随便取一个」相比,不会因为一个离群值跳档
  const medianCents = sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2n;

  const buckets: DistributionBucket[] = [];
  let lo = 0n;
  for (const edge of EDGES) {
    buckets.push({ fromCents: lo, toCents: edge, count: 0 });
    lo = edge;
  }
  buckets.push({ fromCents: lo, toCents: null, count: 0 });
  for (const v of sorted) {
    const i = EDGES.findIndex((e) => v < e);
    buckets[i === -1 ? buckets.length - 1 : i].count += 1;
  }

  return {
    avgCents: total / BigInt(sorted.length),
    medianCents,
    maxCents: sorted[sorted.length - 1],
    buckets: buckets.filter((b) => b.count > 0),
  };
}
