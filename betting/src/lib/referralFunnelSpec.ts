// 返佣转化漏斗的**口径层**:哪些人算「已充值」、哪些人算「活跃」,以及四个数字怎么装配。
//
// ── 为什么单独一个文件 ──────────────────────────────────────────────────────
// `referrals.ts` 顶上有 `import 'server-only'` —— 测试文件 import 它会**整个中止**,
// 而汇总只报 fail 数、看不出来(纪律 ②ᶜ)。口径留在那边就等于零单测。
// 所以本文件**不引任何东西**(无 IO、无 prisma、无 server-only),口径可以被真跑一遍。
//
// ── 这里的「口径」到底指什么 ────────────────────────────────────────────────
// 漏斗四个数字里最容易被写坏的是**「活跃」是三个来源的并集** ——
// 自研局(`GameRound`)∪ 三方下注(`ProviderTransaction.type='BET'`)∪ 六合彩投注(`LotteryBet`)。
// 少一源不报错、不缺数据,表现是**纯彩票玩家在漏斗里显示成「没投过注」**(H7 修过一次)。
//
// 所以三个来源在这里**只登记一次**(`ACTIVITY_SOURCES`),SQL 与内存判定都由它派生:
// 去掉一源 → 生成的 SQL 少一个 EXISTS **且** `isRefereeActive` 当场改判,两边一起红。
// 各写一遍的话,改了 SQL 而单测还绿,正是这一族缺陷的形状(纪律 ②ˣ)。

export type ActivitySourceKey = 'round' | 'provider' | 'lottery';

export interface ActivitySource {
  key: ActivitySourceKey;
  /** 表名(裸 SQL 里的标识符,来自本常量表,不接受任何外部输入) */
  table: string;
  /** 该来源额外的过滤条件;别名固定为 `x` */
  filter: string;
  /** 人话:这一源代表玩家做了什么 */
  why: string;
}

/**
 * 「活跃」= 下面任一来源有过记录。**顺序无关,但一条都不许少。**
 */
export const ACTIVITY_SOURCES: readonly ActivitySource[] = [
  { key: 'round', table: 'GameRound', filter: '', why: '自研游戏下过注' },
  { key: 'provider', table: 'ProviderTransaction', filter: `AND x."type" = 'BET'`, why: '三方游戏下过注' },
  { key: 'lottery', table: 'LotteryBet', filter: '', why: '六合彩下过注(缺了它纯彩票玩家会显示成没投过注)' },
];

/**
 * 内存侧判定。与下面 SQL 里那串 `EXISTS ... OR ...` 是**同一个谓词**,
 * 因为两者都从 `ACTIVITY_SOURCES` 派生。
 */
export function isRefereeActive(flags: Partial<Record<ActivitySourceKey, boolean>>): boolean {
  return ACTIVITY_SOURCES.some((s) => flags[s.key] === true);
}

/**
 * 三源并集的 SQL 条件(别名 `u` = `User` 行)。
 *
 * 租户条件写成 `x."tenantId" = u."tenantId"` 而不是再绑一次参数:外层已经把 `u` 限死在
 * 一个租户里,这样每张表的 where 里都**显式**带着租户条件,而片段本身不需要参数
 * —— 于是它可以是一个纯字符串,能被单测直接读出来比对(裸 SQL 不被 `tenantScopeGuard` 扫到,
 * 只能靠这条断言看着)。
 */
export function activityExistsSql(alias = 'u'): string {
  return ACTIVITY_SOURCES.map((s) =>
    `EXISTS (SELECT 1 FROM "${s.table}" x`
    + ` WHERE x."tenantId" = ${alias}."tenantId" AND x."userId" = ${alias}.id`
    + `${s.filter ? ` ${s.filter}` : ''})`,
  ).join(' OR ');
}

/**
 * 漏斗主查询:**按推广人聚合,一条查询下推数据库**。
 *
 * 参数只有一个:`$1` = tenantId(其余全是本文件里的常量,不接受外部输入)。
 * 返回行数 = **有下线的推广人数**,不是被推荐用户数 —— 这正是这次改造要的:
 * 原实现先 `findMany` 把全租户被推荐用户拉进内存(10 万日活时第一步就是十万行),
 * 再拿这份 id 列表去五张表做超大 `IN`,而最终只需要"每个推广人几个人、几笔"。
 *
 * 口径与原实现逐位等价:
 * · invited   = 有 `referredById` 的用户数(每人只有一个推广人,所以按推广人求和 = 总数)
 * · deposited = 其中存在 `status='CREDITED'` 充值单的
 * · active    = 其中命中三源之一的
 * `EXISTS` 与原来「`groupBy` 后 Set 命中」是同一个谓词,换写法不换口径。
 */
export function funnelGroupSql(): string {
  return `
    SELECT u."referredById" AS referrer,
           count(*)::int AS invited,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM "DepositOrder" d
             WHERE d."tenantId" = u."tenantId" AND d."userId" = u.id AND d."status" = 'CREDITED'
           ))::int AS deposited,
           count(*) FILTER (WHERE ${activityExistsSql('u')})::int AS active
    FROM "User" u
    WHERE u."tenantId" = $1 AND u."referredById" IS NOT NULL
    GROUP BY u."referredById"`;
}

/** 每个推广人一行(主查询的返回形状) */
export interface FunnelGroupRow {
  referrer: string;
  invited: number;
  deposited: number;
  active: number;
}

export interface FunnelAssembleInput {
  groups: readonly FunnelGroupRow[];
  /** 本租户产生过佣金的**被推荐人**去重数(口径:全租户 `ReferralEarning`,不受当前推广关系影响) */
  commissionedReferees: number;
  /** 推广人 → 终身累计佣金(最小单位) */
  commissionByReferrer: ReadonlyMap<string, bigint>;
  /** 推广人 → 用户名(取不到就回落成 id,与原实现一致) */
  nameByReferrer: ReadonlyMap<string, string>;
  /** 推广人 → 待结算 REFERRAL 余额(最小单位) */
  pendingByReferrer: ReadonlyMap<string, bigint>;
}

export interface ReferralFunnel {
  overall: { invited: number; deposited: number; active: number; commissioned: number };
  perReferrer: {
    referrer: string; invited: number; deposited: number; active: number;
    totalCommission: string; pending: string;
    /** 同上两项的「分」(后台金额单元格按分收,返佣盘点 #11)。 */
    totalCommissionCents: string; pendingCents: string;
  }[];
}

// 展示串:**原封搬过来的写法**(`(Number(c) / 100).toFixed(2)`)。这一轮只改「怎么算出来」,
// 不动玩家/运营看到的任何一个字符 —— 换成 `money.formatUsdCents` 会带上 `$` 与千分位,
// 那是另一件事(本单 §2.4「不改漏斗的产品口径」)。
const fmt = (c: bigint) => (Number(c) / 100).toFixed(2);

/**
 * 装配四个数字 + 每推广人明细。
 *
 * `overall` 的三个数由分组行**求和**得到:每个被推荐用户有且只有一个 `referredById`,
 * 所以按推广人分组是对被推荐人集合的一个**划分**,求和 = 去重计数(与原来 `Set.size` 等价)。
 */
export function assembleReferralFunnel(input: FunnelAssembleInput): ReferralFunnel {
  const { groups, commissionedReferees, commissionByReferrer, nameByReferrer, pendingByReferrer } = input;

  let invited = 0, deposited = 0, active = 0;
  for (const g of groups) { invited += g.invited; deposited += g.deposited; active += g.active; }

  return {
    overall: { invited, deposited, active, commissioned: commissionedReferees },
    perReferrer: groups
      .map((g) => ({
        referrer: nameByReferrer.get(g.referrer) ?? g.referrer,
        invited: g.invited,
        deposited: g.deposited,
        active: g.active,
        totalCommission: fmt(commissionByReferrer.get(g.referrer) ?? 0n),
        pending: fmt(pendingByReferrer.get(g.referrer) ?? 0n),
        totalCommissionCents: (commissionByReferrer.get(g.referrer) ?? 0n).toString(),
        pendingCents: (pendingByReferrer.get(g.referrer) ?? 0n).toString(),
      }))
      .sort((x, y) => y.invited - x.invited),
  };
}
