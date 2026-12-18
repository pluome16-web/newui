/**
 * 六合彩「两个号押对立面刷返佣」的**判定口径**(纯函数,无 IO)。
 *
 * ── 这为什么是个漏洞 ──────────────────────────────────────────────────────
 * 返佣按**净亏**计提,而赢局不产生负佣金、也不冲抵后面的输局(这是既定设计)。
 * 于是同一期里开两个号各押「大」和「小」:必有一个输、一个赢;
 * 赢的那个不产生任何负佣金,输的那个照常给推广人产生正佣金。
 * 两号合计只亏庄家边际(赔率与 1:1 的差),却换来一笔实打实的佣金 —— 净赚。
 *
 * ── 处置口径:只做风控信号,不动钱(2026-08-07 用户拍板)────────────────────
 * 与「租户违规只告警、处罚人工执行」是同一条立场。硬拦的风险是误判:
 * 两个真实玩家碰巧押了对立面并不违法,直接扣掉佣金会引发申诉而我方举证困难。
 * 所以这里**只负责找出候选对**,是否关联、要不要处置,交给风控与人。
 *
 * ── 为什么只覆盖二元两面盘 ────────────────────────────────────────────────
 * 刷佣要划算,前提是「两边合起来接近必然覆盖全部结果」。
 * 大/小、单/双 这类**二元互斥且并集为全集**的盘口,两边各押就锁定了一输一赢。
 * 而色波是三选一(红/绿/蓝)、生肖是十二选一 —— 押两个只是分散,不构成对冲,
 * 把它们算进来只会制造永远清不掉的误报。**一页里只要有一批永远亮着的行,整页就没人看了。**
 */

/** 二元对立面。左右互为唯一反面,并集覆盖全部结果。 */
const BINARY_OPPOSITES: ReadonlyArray<readonly [string, string]> = [
  ['BIG', 'SMALL'],   // 大 / 小
  ['ODD', 'EVEN'],    // 单 / 双
  ['HOME', 'WILD'],   // 家肖 / 野肖
];

/**
 * 复合两面(大单/大双/小单/小双)**刻意不算对立面**。
 * 「大单」的反面不是「小双」——「大单」不中时,结果可能是大双/小单/小双三者之一,
 * 押「大单 + 小双」只覆盖了四分之二,不是对冲。把它当对冲会误报。
 */
export const HEDGE_EXCLUDED_OPTIONS = ['BIG_ODD', 'BIG_EVEN', 'SMALL_ODD', 'SMALL_EVEN'] as const;

/** 只有这些玩法参与对冲判定;其余玩法要么多选一、要么不构成互斥全覆盖。 */
export const HEDGE_PLAYS = ['liangmian'] as const;

/** 给一个 (玩法, 选项),返回它唯一的对立面;不构成二元对立就返回 null。 */
export function oppositeOption(play: string, option: string): string | null {
  if (!(HEDGE_PLAYS as readonly string[]).includes(play)) return null;
  for (const [a, b] of BINARY_OPPOSITES) {
    if (option === a) return b;
    if (option === b) return a;
  }
  return null;
}

export interface HedgeBet {
  userId: string;
  play: string;
  option: string;
  /** 注额(最小单位)。用来判两边是否「量级相当」—— 差太远就不是对冲。 */
  amountCents: bigint;
}

export interface HedgePair {
  play: string;
  optionA: string;
  optionB: string;
  userA: string;
  userB: string;
  amountA: bigint;
  amountB: bigint;
}

/**
 * 两边金额要「量级相当」才算对冲。
 * 押 $100 大 + 押 $1 小 不是对冲,是一个人顺手买了个小注。
 * 判据:较小的一边 ≥ 较大一边的 `minRatioPct`%(默认 50%)。
 */
export const DEFAULT_MIN_RATIO_PCT = 50;

/**
 * 在**同一期**的注单里找出对冲候选对 ——「两两配对」的**参照口径**。
 *
 * ⚠️ **生产不再调它**(2026-09-18 战役「六合彩结算吞吐」T07 · D-294)。它对每个(玩法, 选项)把两面的
 * 玩家两两配对,组合数是「押大的人数 × 押小的人数」—— 两面各两万人就是四亿次组合,先撑爆的是内存;
 * 原来的调用方还要逐对查一次关联。生产走下面的 `findLinkedHedgePairs`(按人查关联),
 * 这一份留着当**对照**:`test/lotteryHedgeEquivalence.test.ts` 用随机注单 + 随机关联关系比对两者的
 * 告警集合逐一相等,`test/auditFixes20260807.test.ts` 钉着它的判据。**别把它接回结算收尾。**
 *
 * 只找**不同账户之间**的:同一个人自己押两面是常见的保守打法,不产生跨账户套利
 * (他自己的净亏就是庄家边际,佣金也只按那点净亏算)。真正的漏洞需要两个号。
 *
 * 返回的是**候选**,不是结论 —— 调用方还要查这两个账户是否关联。
 */
export function findHedgePairs(bets: readonly HedgeBet[], minRatioPct = DEFAULT_MIN_RATIO_PCT): HedgePair[] {
  // 按 (玩法, 选项) 聚合每个人的下注额,避免同一人多笔被当成多个候选。
  const byKey = new Map<string, Map<string, bigint>>();
  for (const b of bets) {
    if (!oppositeOption(b.play, b.option)) continue;
    const k = `${b.play}|${b.option}`;
    const m = byKey.get(k) ?? new Map<string, bigint>();
    m.set(b.userId, (m.get(b.userId) ?? 0n) + b.amountCents);
    byKey.set(k, m);
  }

  const out: HedgePair[] = [];
  const seen = new Set<string>();
  for (const [k, sideA] of byKey) {
    const [play, option] = k.split('|');
    const opp = oppositeOption(play, option)!;
    const sideB = byKey.get(`${play}|${opp}`);
    if (!sideB) continue;
    for (const [userA, amountA] of sideA) {
      for (const [userB, amountB] of sideB) {
        if (userA === userB) continue; // 同一个人押两面不是跨账户套利
        // 每一对只报一次(不分谁在哪一边)
        const pairKey = [play, ...[userA, userB].sort()].join('|');
        if (seen.has(pairKey)) continue;
        const lo = amountA < amountB ? amountA : amountB;
        const hi = amountA < amountB ? amountB : amountA;
        if (hi === 0n) continue;
        if (lo * 100n < hi * BigInt(minRatioPct)) continue; // 量级不相当,不是对冲
        seen.add(pairKey);
        out.push({ play, optionA: option, optionB: opp, userA, userB, amountA, amountB });
      }
    }
  }
  return out;
}

/** 两边金额是否「量级相当」(较小一边 ≥ 较大一边的 `minRatioPct`%)。与 `findHedgePairs` 里那一句同一口径。 */
function comparable(a: bigint, b: bigint, minRatioPct: number): boolean {
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  if (hi === 0n) return false;
  return lo * 100n >= hi * BigInt(minRatioPct);
}

/**
 * 预筛用的两个判据:对面金额 `b` 落在「可能与 `a` 量级相当」的那一段里。
 *
 * 它圈的是一个**超集**,所以只会多查、不会漏查 —— 真正的量级判据在配对那一步用 `comparable` 逐对判。
 * 超集的证明:量级相当 ⇒ (b ≥ a 或 b·100 ≥ a·r) 且 (b ≤ a 或 a·100 ≥ b·r)。
 * 两个判据在升序数组上各自单调(前者由假变真、后者由真变假,r ≥ 0 时),所以满足两者的是连续的一段,可以二分。
 */
const atOrAboveLow = (b: bigint, a: bigint, r: bigint): boolean => b >= a || b * 100n >= a * r;
const atOrBelowHigh = (b: bigint, a: bigint, r: bigint): boolean => b <= a || a * 100n >= b * r;

/** 升序数组里满足预筛判据的那一段 [from, to)。 */
function comparableSpan(sorted: readonly bigint[], a: bigint, r: bigint): [number, number] {
  const firstTrue = (pred: (b: bigint) => boolean): number => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pred(sorted[mid])) hi = mid; else lo = mid + 1;
    }
    return lo;
  };
  const from = firstTrue((b) => atOrAboveLow(b, a, r));
  const to = firstTrue((b) => !atOrBelowHigh(b, a, r));
  return [from, Math.max(from, to)];
}

/** 查一个玩家的关联账户(含他自己)。由调用方注入:风控侧查会话与提现地址,测试里是假函数。 */
export type HedgeLinkLookup<T extends { accounts: ReadonlySet<string> }> = (userId: string) => Promise<T>;

export interface LinkedHedgePair<T> extends HedgePair {
  /** `userA` 那一次关联查询的原始结果 —— 告警详情里「是否共用提现地址」取的是 A 这一侧(与改前同口径)。 */
  linkOfA: T;
}

export interface LinkedHedgeResult<T> {
  /** 已关联且量级相当的对;顺序、朝向(谁是 A)与「两两配对 → 逐对查关联」的旧写法逐一相同。 */
  pairs: LinkedHedgePair<T>[];
  /** 这次一共查了几个人的关联(每人至多一次)。 */
  lookups: number;
}

/**
 * 同一期注单里「**已关联**的两个号押了互为对立面、且量级相当」的对 —— 按人查关联(T07 · D-294)。
 *
 * ── 为什么换遍历方向 ─────────────────────────────────────────────────────
 * 旧写法先两两配出候选对、再逐对查关联:组合数随「押大的人数 × 押小的人数」涨,内存先爆;
 * 而关联集合只取决于一个人,同一个人出现在几千对里就被查几千遍。这里反过来:
 * 对一面的每个玩家**只查一次**他的关联集合,再到对立面里**只看这些人**。查询次数随玩家数涨,
 * 配对的工作量随「关联账户数」涨,两面玩家之间没有双重循环。
 *
 * ── 判据逐条与 `findHedgePairs` + 逐对查关联相同 ────────────────────────
 * 只看两面盘 · 同一人押两面不算 · 按(玩法, 选项)聚合每人下注额 · 量级相当 · 必须已关联 ·
 * 同一对(同一玩法内,不分哪组对立面)只报第一次。「第一次」与「谁当 A」都按旧写法的遍历顺序复刻:
 * 选项按首次出现的先后、A 取先出现的那一面、组内按玩家首次出现的先后 —— 候选排序后再去重。
 *
 * ── 前提:关联是对称的(B 在 A 的关联集合里 ⇔ A 在 B 的里)────────────────
 * 为了少查,每组对立面只在**人少的那一面**逐人查(且只查对面确有量级可能相当的人的那些)。
 * 这要求关联对称 —— 风控侧的三个信号(同 IP[+UA] 会话、同提现地址、推广关系只加标不扩集合)
 * 都是对称的,前提是一次检测里用同一个「此刻」算时间窗(`evaluateLotteryHedge` 就是这么传的)。
 * 旧写法其实也依赖它:同一对在第二组对立面里朝向相反时,是靠第一次出现就被记下而跳过的。
 * **若将来给关联加一个不对称的信号,这里的结果会与旧写法不同 —— 先回来改这里。**
 */
export async function findLinkedHedgePairs<T extends { accounts: ReadonlySet<string> }>(
  bets: readonly HedgeBet[],
  lookup: HedgeLinkLookup<T>,
  minRatioPct = DEFAULT_MIN_RATIO_PCT,
): Promise<LinkedHedgeResult<T>> {
  const r = BigInt(minRatioPct);
  // 按 (玩法, 选项) 聚合每个人的下注额(与 findHedgePairs 同一步);Map 的插入顺序就是旧写法的遍历顺序。
  const byKey = new Map<string, Map<string, bigint>>();
  for (const b of bets) {
    if (!oppositeOption(b.play, b.option)) continue;
    const k = `${b.play}|${b.option}`;
    const m = byKey.get(k) ?? new Map<string, bigint>();
    m.set(b.userId, (m.get(b.userId) ?? 0n) + b.amountCents);
    byKey.set(k, m);
  }
  const keyOrder = new Map<string, number>();
  for (const k of byKey.keys()) keyOrder.set(k, keyOrder.size);

  // 每人只查一次(本次调用内缓存)。缓存的是 Promise:同一个人在几组对立面里都要查时也只发一次。
  const cache = new Map<string, Promise<T>>();
  const linkOf = (userId: string): Promise<T> => {
    let p = cache.get(userId);
    if (!p) { p = lookup(userId); cache.set(userId, p); }
    return p;
  };

  // 预筛:对面没有任何量级可能相当的人(他自己除外)就不必查他的关联。
  const probeable = (mine: Map<string, bigint>, other: Map<string, bigint>): string[] => {
    const sorted = [...other.values()].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    const out: string[] = [];
    for (const [u, a] of mine) {
      const [from, to] = comparableSpan(sorted, a, r);
      const self = other.get(u);
      const selfInSpan = self !== undefined && atOrAboveLow(self, a, r) && atOrBelowHigh(self, a, r);
      if (to - from - (selfInSpan ? 1 : 0) > 0) out.push(u);
    }
    return out;
  };

  type Cand = { rank: [number, number, number]; pair: HedgePair };
  const cands: Cand[] = [];
  for (const [k1, side1] of byKey) {
    const [play, option1] = k1.split('|');
    const option2 = oppositeOption(play, option1)!;
    const side2 = byKey.get(`${play}|${option2}`);
    // 每组对立面只处理一次:从先出现的那一面出发(旧写法里 A 就在这一面)。
    if (!side2 || keyOrder.get(`${play}|${option2}`)! < keyOrder.get(k1)!) continue;

    const p1 = probeable(side1, side2);
    const p2 = probeable(side2, side1);
    // 在人少的那一面逐人查;两面一样多时查先出现的那一面。
    const fromSide1 = p1.length <= p2.length;
    const probes = fromSide1 ? p1 : p2;
    const mine = fromSide1 ? side1 : side2;
    const other = fromSide1 ? side2 : side1;
    const order1 = new Map([...side1.keys()].map((u, i) => [u, i] as const));
    const order2 = new Map([...side2.keys()].map((u, i) => [u, i] as const));
    for (const u of probes) {
      const uAmount = mine.get(u)!;
      const { accounts } = await linkOf(u);
      for (const v of accounts) {
        if (v === u) continue; // 同一个人押两面不是跨账户套利
        const vAmount = other.get(v);
        if (vAmount === undefined) continue;
        if (!comparable(uAmount, vAmount, minRatioPct)) continue; // 量级不相当,不是对冲
        const [userA, userB, amountA, amountB] = fromSide1 ? [u, v, uAmount, vAmount] : [v, u, vAmount, uAmount];
        cands.push({
          rank: [keyOrder.get(k1)!, order1.get(userA)!, order2.get(userB)!],
          pair: { play, optionA: option1, optionB: option2, userA, userB, amountA, amountB },
        });
      }
    }
  }

  // 复刻旧写法的遍历顺序,再按「同一玩法内同一对只报一次」去重(留第一次)。
  cands.sort((x, y) => x.rank[0] - y.rank[0] || x.rank[1] - y.rank[1] || x.rank[2] - y.rank[2]);
  const seen = new Set<string>();
  const pairs: LinkedHedgePair<T>[] = [];
  for (const { pair } of cands) {
    const pairKey = [pair.play, ...[pair.userA, pair.userB].sort()].join('|');
    if (seen.has(pairKey)) continue;
    seen.add(pairKey);
    // 详情要 A 这一侧的查询结果;A 若不在被查的那一面,这里补查一次(同样走缓存,每人仍只查一次)。
    pairs.push({ ...pair, linkOfA: await linkOf(pair.userA) });
  }
  return { pairs, lookups: cache.size };
}

/** 名字取不到的那一位放什么:带上 id,运营还能拿它去查;带「未找到」,不会被当成一个真账号名。 */
export function missingHedgeName(userId: string): string {
  return `(未找到账号 ${userId})`;
}

/** 一对对冲告警:落库的详情 + 发给运营的通知文案。两处的名字出自同一个 `[A, B]`。 */
export interface HedgeAlert {
  detail: {
    drawId: string;
    play: string;
    sides: [string, string];
    accounts: [string, string];
    amounts: [string, string];
    sharedWithdrawalAddress: boolean;
    why: string;
  };
  message: string;
}

/**
 * 「一对 → 告警详情 + 通知文案」(2026-09-18 战役「六合彩结算吞吐」T09 · D-303)。
 *
 * **三组数按 A、B 逐位对齐**:`sides[i]` / `accounts[i]` / `amounts[i]` 说的是同一个人,
 * 通知文案里「名字1 / 名字2」与「面A vs 面B」也是同一个顺序。改前 `accounts` 按用户 id 升序排,
 * A 的 id 比 B 大时,运营看到的第一个账号押的其实是第二面 —— 谁押了哪面会被读反。
 * **谁当 A 由检测结果决定**(`findLinkedHedgePairs`),这里不重排。
 *
 * **名字取不到时位置不空出来**:改前把取不到的那一位直接过滤掉,数组剩一个名字、与 `sides` 错位 ——
 * 剩下那个名字会被对到另一面上。现在固定两位,取不到的那一位放 `missingHedgeName`。
 *
 * 其余字段(`sharedWithdrawalAddress` 取 A 这一侧 · `why`)与改前逐字相同。
 */
export function buildHedgeAlert<T extends { sharedAddress: boolean }>(
  drawId: string,
  pair: LinkedHedgePair<T>,
  nameOf: ReadonlyMap<string, string>,
): HedgeAlert {
  const accounts: [string, string] = [
    nameOf.get(pair.userA) ?? missingHedgeName(pair.userA),
    nameOf.get(pair.userB) ?? missingHedgeName(pair.userB),
  ];
  return {
    detail: {
      drawId, play: pair.play,
      sides: [pair.optionA, pair.optionB], accounts,
      amounts: [pair.amountA.toString(), pair.amountB.toString()],
      // 「A 与任何人共用过提现地址」—— 取 A 这一侧的查询结果,与改前同口径(不是「这一对」共用)。
      sharedWithdrawalAddress: pair.linkOfA.sharedAddress,
      // 写清「为什么这是问题」—— 运营看到告警时不该还要自己推导。
      why: '两个已关联的账户在同一期押了互为对立面的两面盘:必有一输一赢,而赢的一方不产生负佣金、输的一方照常产生正佣金,合计只亏庄家边际却换来一笔返佣。',
    },
    message: `${accounts.join(' / ')} 在同一期六合彩押了对立面(${pair.optionA} vs ${pair.optionB}),且两号已判定关联,疑似刷返佣,请核实。`,
  };
}
