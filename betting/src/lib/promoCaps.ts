import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { PromoCapError } from './rewardBudget';
import { parseRuleSpec } from './promoRules';
import { periodStartUtc } from './promoLimitPeriods';
import {
  capBlock, capBlockText, capsDeclared, capsFromLimits, type CapBlock, type CapFacts, type CapSpec,
} from './promoCapSpec';

// 总量闸的**取数与加锁**(批 3,D-18)。判定一条都不写在这里 —— 全在纯层
// `promoCapSpec`,那边能喂真实数字跑断言。
//
// ── 为什么要一把规则级的锁 ────────────────────────────────────────────────
// 这三道闸的事实是**聚合出来的**,不像预算那样有一行可以 `FOR UPDATE`。
// 不加锁的形态与 #223 那次一模一样:两笔并发各自读到「已发 998 笔」,都判还能发,
// 于是 1000 笔的上限发出 1001 笔 —— 账本、幂等表、预算全部自洽,零信号。
//
// 锁**只在这条规则真配了闸时才取**(`capsDeclared`),与 per-user 锁同一条权衡:
// 没配闸的规则多取一把锁,就是白白把同一条活动的并发充值全部串行化,
// 而充值 / 投注是本项目最高频的两条链路。
//
// ── 锁序:它排在所有 promo 锁的**最前面** ─────────────────────────────────
// 四条发放路径(事件 / 进度 / 周期结算 / 运营手动)各自还有别的 advisory 锁
// (per-user、per-order、进度行)。两把锁只要在不同事务里顺序相反就是 ABBA 死锁,
// 所以这把粒度最粗的规则锁**一律第一个取**,四条路径都把 `assertCapsInTx` 放在
// 事务体的第一行。改动这四处的顺序之前先读这一段。

type Tx = Prisma.TransactionClient;

/**
 * 撞了总量闸。**类本身定义在 `rewardBudget.ts`,这里只原样再导出** ——
 * `class X extends Y` 的父类在**模块求值期**就要拿到,而本模块与 `rewardBudget`
 * 之间有一条早就存在的 import 环(经 analyticsEvents → promoSubscribers → promoExecutor),
 * 在这里写 `extends` 会在那条链被加载时炸 `Cannot access 'RewardBudgetError' before initialization`。
 * 详见 `rewardBudget.PromoCapError` 的说明 —— 那是一次 CI 红换来的。
 * 既有的 `import { PromoCapError } from './promoCaps'` 因此一个都不用改。
 */
export { PromoCapError } from './rewardBudget';

export interface CapArgs {
  tenantId: string;
  ruleId: string;
  userId: string;
  /** `spec.limits` 里那三个数。 */
  caps: CapSpec | null | undefined;
  /** 租户时区偏移(分)。**决定「今天」从几点开始**,漏传会按平台默认算(ADR-42)。 */
  offsetMin: number;
  /** 这一笔要发多少 —— 每日上限是 `已发 + 本笔 > 上限` 的 strict 比较式。 */
  amountCents: bigint;
  now?: Date;
}

/**
 * 读这条规则的三个事实。**上限是多少就只取多少行**(`take`)——
 * 「一共发给过几个人」若老老实实全量 groupBy,一条发了十万笔的活动每发一笔就要
 * 把十万个分组拉进内存,而我们只需要回答「到没到 N」。
 */
export async function readCapFactsInTx(
  /** **只要 `rewardGrant` 这一块** —— 收窄到用得着的那部分,读侧就能直接传全局客户端,
   *  不必写 `prisma as unknown as Tx`。那个强转会让下一个人以为这里在事务里
   *  (而它有两个调用点确实不在),进而在事务里也照着传全局客户端 —— 那才是真问题:
   *  调用方握着一条连接,这次读又去池里要一条。 */
  tx: Pick<Tx, 'rewardGrant'>,
  a: CapArgs,
): Promise<CapFacts> {
  const now = a.now ?? new Date();
  const dayStart = periodStartUtc('day', now, a.offsetMin)!;
  const scope = { tenantId: a.tenantId, ruleId: a.ruleId };
  const wantUsers = a.caps?.totalUsers ?? 0;

  const [dayAgg, userDayAgg, totalGrants, userRows, mine] = await Promise.all([
    a.caps?.dailyCapCents != null
      ? tx.rewardGrant.aggregate({ where: { ...scope, createdAt: { gte: dayStart } }, _sum: { amountCents: true } })
      : Promise.resolve(null),
    // **这个人今天从这条活动拿了多少**(2026-09-20)。与上面那次聚合的差别只有
    // 多一个 `userId` —— 但两个数必须各查各的:合用一个的形态是
    // 「整条活动的额度被当成一个人的」或反过来,两种都静默。
    // 日界用**同一个** `dayStart`,不在这里重算(#219 的学费:两处各算一次必然错位)。
    a.caps?.perUserDailyCapCents != null
      ? tx.rewardGrant.aggregate({ where: { ...scope, userId: a.userId, createdAt: { gte: dayStart } }, _sum: { amountCents: true } })
      : Promise.resolve(null),
    a.caps?.totalGrants != null ? tx.rewardGrant.count({ where: scope }) : Promise.resolve(0),
    wantUsers > 0
      ? tx.rewardGrant.groupBy({ by: ['userId'], where: scope, orderBy: { userId: 'asc' }, take: wantUsers })
      : Promise.resolve([] as { userId: string }[]),
    wantUsers > 0
      ? tx.rewardGrant.findFirst({ where: { ...scope, userId: a.userId }, select: { id: true } })
      : Promise.resolve(null),
  ]);

  return {
    dayGrantedCents: dayAgg?._sum.amountCents ?? 0n,
    userDayGrantedCents: userDayAgg?._sum.amountCents ?? 0n,
    totalGrants,
    distinctUsers: userRows.length,
    userAlreadyIn: mine != null,
  };
}

/**
 * 四条发放路径共用的那道闸。**必须是事务体的第一行**(锁序,见文件头)。
 *
 * 没配闸就**立刻返回** —— 不加锁、不查库。绝大多数活动走的是这一条。
 */
export async function assertCapsInTx(tx: Tx, a: CapArgs): Promise<void> {
  if (!capsDeclared(a.caps)) return;

  // 规则级串行化。键里带 `cap:` 前缀,与 per-user / per-order 两把锁不同名空间。
  const key = `promo-cap:${a.tenantId}:${a.ruleId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;

  const facts = await readCapFactsInTx(tx, a);
  const hit = capBlock(a.caps, facts, a.amountCents);
  if (!hit) return;
  throw new PromoCapError(capBlockText(hit, a.caps!, facts), hit);
}

// ─────────────────────────────────────────────────────────────────────────────
// 后台列表要看得见「满了」(PRD §3.4「到顶即停发,列表显示已满」)
//
// **不做这一半的后果是静默**:活动状态仍写着「生效中」,而它一分钱也不再发。
// 这与「预算未配 = 一分不发而列表看不出来」是同一个形态,那一次是生产事故(2026-07-25)。
// ─────────────────────────────────────────────────────────────────────────────

export interface CapStatusRow {
  ruleId: string;
  /** **不会自己恢复**的那一档满了(总笔数 / 总人数)。 */
  full: boolean;
  /** 今天的额度用完了 —— 明天零点按租户时区自己回来,与上面那档分开报。 */
  dailyFull: boolean;
  /** 给运营看的那句话(含当前数值)。两档都没满时为 null。 */
  text: string | null;
}

/**
 * 列出该租户**声明了总量闸**的活动此刻满没满。
 *
 * **只查声明了闸的规则**:绝大多数活动没配,为它们各跑三次聚合就是让一个列表页
 * 随活动数线性变慢(「规模 = 极小」那条:存量缓,增量不许再犯)。
 * 每条规则的取数与发放路径**共用 `readCapFactsInTx`** —— 各写一份的形态是
 * 列表说「还没满」而执行器已经在拦(反过来更糟:列表标着「已满」而钱还在发)。
 */
export async function listPromoCapStatus(
  tenantId: string,
  rules: ReadonlyArray<{ id: string; spec: unknown }>,
  offsetMin: number,
  now?: Date,
): Promise<CapStatusRow[]> {
  const declared = rules.flatMap((r) => {
    const p = parseRuleSpec(r.spec);
    if (!p.ok) return [];
    const caps = capsFromLimits(p.spec.limits);
    return caps && capsDeclared(caps) ? [{ id: r.id, caps }] : [];
  });
  if (declared.length === 0) return [];

  return Promise.all(declared.map(async ({ id, caps }) => {
    // 读侧不需要事务:三个数各自一条查询,判的是「此刻满没满」,
    // 差一笔在途的发放不影响运营的处置动作(发放侧那一份才是承重的,它在锁内)。
    const facts = await readCapFactsInTx(prisma, {
      tenantId, ruleId: id, userId: '', caps, offsetMin, amountCents: 0n, now,
    });
    // **用 1 分试探,不是 0**:`capBlock` 的每日闸是 `已发 + 本笔 > 上限`,
    // 喂 0 的话「正好发满」会被判成还没满,而那正是运营最想看到的那一档。
    // 总人数那一档按「一个新玩家」问(`userAlreadyIn: false`)—— 它管的就是新人进不进得来。
    const hit = capBlock(caps, { ...facts, userAlreadyIn: false }, 1n);
    return {
      ruleId: id,
      full: hit === 'total-grants' || hit === 'total-users',
      dailyFull: hit === 'daily-cap',
      text: hit ? capBlockText(hit, caps, facts) : null,
    };
  }));
}

/**
 * 玩家活动页要的那一份:**这个玩家**此刻还能不能参加。
 *
 * 与后台那份(`listPromoCapStatus`)的差别只有一处,而那一处承重:
 * **按真实 userId 取 `userAlreadyIn`** —— 已参与过的玩家不受总人数闸约束,
 * 拿「新玩家」的视角算会让老玩家的卡片被误标成「名额已满」,而他明明还能领。
 *
 * 只为**声明了闸**的规则查(绝大多数活动没配,零开销)。
 */
export async function playerCapBlocks(
  tenantId: string,
  userId: string,
  rules: ReadonlyArray<{ id: string; caps: CapSpec }>,
  offsetMin: number,
  now?: Date,
): Promise<Map<string, CapBlock>> {
  const out = new Map<string, CapBlock>();
  await Promise.all(rules.map(async ({ id, caps }) => {
    const facts = await readCapFactsInTx(prisma, {
      tenantId, ruleId: id, userId, caps, offsetMin, amountCents: 0n, now,
    });
    // 探 1 分:玩家这一笔具体发多少这里算不出来(公式要事件输入),
    // 而「今天只剩 0」正是玩家该看到的那一档。喂 0 的话「正好发满」会被判成还没满。
    const hit = capBlock(caps, facts, 1n);
    if (hit) out.set(id, hit);
  }));
  return out;
}
