import 'server-only';
import { simulationPrisma, simulationSource, type SimulationSource } from './simulationPrisma';
import { parseRuleSpec, budgetRefFor, type RuleSpec } from './promoRules';
import { conditionsMet } from './promoRuleEval';
import { inSchedule } from './promoDailyWindow';
import { gameScopeOf } from './venues';
import { promoEventInputFor, basisCentsFor, depositIndexOf, type PromoEventInput } from './promoEventInput';
import { amountFor, formulaBasisField, needsGameScope, needsAccountState } from './promoRules';
import { EVENT_TYPES, type EventType } from './eventTypes';
import { readBudgetSnapshots } from './rewardBudget';
import { materializedRiskBands } from './riskProfile';
import { priorGrantCounts } from './promoPriorGrants';
// 按身份限领(批 1):关联判定复用风控那一份,试算与执行器走同一个取数入口。
import { identityIdsForRule } from './promoIdentity';
import { usesIdentityScope } from './promoLimitScope';
import { tenantById } from './tenant';
import { accountStatesFor } from './promoPlayerContext';
import { reportTzOf } from './reportTz';
import { applyMinBasis, POPULATION_REGISTRY } from './cashback';
import {
  runDryRunGates, amountDistribution,
  type DryRunHit, type Distribution, type GateResult,
} from './promoDryRunGates';
import { capsFromLimits } from './promoCapSpec';
import { DomainError } from './domainError';

// 规则「预演」(地基批 5):拿**过去真实发生过的事件**跑一遍这条规则,
// 告诉运营「如果它当时是开着的,会命中多少人、发出去多少钱」。
//
// ── 为什么这件事值得单独做 ────────────────────────────────────────────────
// 在此之前,运营点「启用」是一次**盲跳**:配了 5% 还是 50%、门槛 $10 还是 $100,
// 差别要等钱发出去才看得见。而营销规则的错误代价是不可逆的(钱发了收不回)。
// 预演把这个反馈从"发完之后"提前到"启用之前"。
//
// ── 三条硬约束 ────────────────────────────────────────────────────────────
// ① **零副作用**:只读。不写任何表、不占任何幂等锚 —— 预演一次就烧掉一个锚的话,
//    真发放那次就永远发不出来了(与画像配置预演同一范式)。
//    2026-08-09 起再加一道**结构保证**:走的是 `simulationPrisma`,写操作直接抛错。
// ② **口径要说清**:三道闸(预算 / 每人限领 / 风控)现在**真的模拟**了,
//    结果是估算而不是上界。仍未模拟的是互斥与并发 —— 文案必须继续说出来。
// ③ **性能闸**:窗口 ≤ 7 天、事件行数上限 5 万。超了就提示缩窗,而不是让后台卡死。
//
// ── 从「上界」升级成「估算」(2026-08-09)────────────────────────────────
// 升级前这里明写自己不模拟三道闸,于是回答的是「最多可能发多少」;
// 而运营要问的是「大概会发多少」。有额度闸和限领的活动上两者能差几倍,
// 数字一旦不可信就没人看 —— 那等于这个功能没做。
// 三道闸的判定**抽在 promoDryRunGates.ts**(纯层,可单独喂数据跑),
// 且风控直接调引擎的 `riskBandBlocks`,不在试算里复述一遍规则。

export const MAX_WINDOW_DAYS = 7;
export const MAX_EVENTS = 50_000;
export const SAMPLE_SIZE = 20;

export interface DryRunResult {
  /** 命中人次(一个人可能命中多次)—— 过完三道闸之后真的会发的笔数。 */
  hits: number;
  /** 去重人数 */
  users: number;
  /** 预估发放总额(分)。**三道闸都模拟过**,不再是上界。 */
  totalCents: bigint;
  /** 扫过的事件行数(命中率的分母) */
  scanned: number;
  windowFrom: string;
  windowTo: string;
  /** 样例,给运营一眼看出"是不是我想要的那种命中" */
  samples: Array<{ userId: string; occurredAt: string; amountCents: string; note: string }>;
  /** 非空 = 没跑完,原因在这里(超限/规则类型不支持) */
  notice: string | null;
  /**
   * 三道闸各拦掉多少。**默认展开显示** —— 它正是「上界 vs 估算」的差额所在,
   * 收起来就等于又变回了上界。
   */
  blocked: {
    risk: { count: number; cents: string };
    perUser: { count: number; cents: string };
    budget: { count: number; cents: string };
    /** 总量闸(每日上限 / 总人数 / 总笔数)。 */
    caps: { count: number; cents: string };
  };
  /** 不模拟三道闸时会虚报成多少(分)—— 用来让运营看见这次升级到底改了什么。 */
  upperBoundCents: string;
  /** 宽松额度档下超支了多少(分)。严格档恒为 0。 */
  overBudgetCents: string;
  /** 金额分布:人均 / 中位 / 最大 / 分桶。回答「很多人一点点 vs 几个人一大笔」。 */
  distribution: {
    avgCents: string; medianCents: string; maxCents: string;
    buckets: Array<{ fromCents: string; toCents: string | null; count: number }>;
  };
  /** 读的是哪个库、数据截止到什么时候 —— 界面常驻显示,不许折叠。 */
  source: SimulationSource;
}

const DAY = 86_400_000;

/**
 * 对一条规则做预演。`spec` 直接传进来(而不是只认已保存的规则),
 * 这样**向导里还没保存的草稿也能预演** —— 否则运营得先存一条再看,
 * 而「先存再看」的形态就是一堆没人清理的草稿。
 */
export async function dryRunRule(args: {
  tenantId: string;
  spec: unknown;
  days: number;
  now?: Date;
  /**
   * 已保存规则的 id。**没有它就查不到这条规则的额度与存量限领次数** ——
   * 向导里还没保存的草稿属于这种,那时按「不限额 / 无存量」算,并在文案里说明。
   */
  ruleId?: string;
}): Promise<DryRunResult> {
  const now = args.now ?? new Date();
  const days = Math.min(Math.max(1, Math.floor(args.days)), MAX_WINDOW_DAYS);
  const from = new Date(now.getTime() - days * DAY);
  const base: DryRunResult = {
    hits: 0, users: 0, totalCents: 0n, scanned: 0,
    windowFrom: from.toISOString(), windowTo: now.toISOString(), samples: [], notice: null,
    blocked: {
      risk: { count: 0, cents: '0' },
      perUser: { count: 0, cents: '0' },
      budget: { count: 0, cents: '0' },
      caps: { count: 0, cents: '0' },
    },
    upperBoundCents: '0',
    overBudgetCents: '0',
    distribution: { avgCents: '0', medianCents: '0', maxCents: '0', buckets: [] },
    source: simulationSource(),
  };

  const parsed = parseRuleSpec(args.spec);
  if (!parsed.ok) return { ...base, notice: `规则配置不合法,无法预演:${parsed.issues.join('; ')}` };
  const spec: RuleSpec = parsed.spec;

  // 手动发放没有触发事实,**回放无从谈起** —— 这一类永远算不出来,不是暂时不支持。
  // 返回 notice 而不是 0:0 会被读成「不会发钱」,那是另一个意思。
  if (spec.trigger.kind === 'invocation') {
    return { ...base, notice: '手动发放没有触发事实(是人点一下才发的),没有可回放的历史,算不出预估金额。' };
  }

  // 定时结算类(亏损返现):**有真实历史,算得出来**(2026-08-09 升级)。
  // 升级前这里和手动发放一起被拒,而后台额度面板上那句「定时批量结算和手动发放
  // 不能拿历史数据回放」也随之勘误 —— 只有手动发放仍然算不出。
  if (spec.trigger.kind === 'sweep') {
    return await dryRunSweep(args.tenantId, spec, now, base, args.ruleId);
  }

  // **带状态的活动不预演**(游戏挑战,2026-08-03)。预演的算法是「逐条事件独立判命中」,
  // 而连中/累计要的是**跨事件的序列状态** —— 按逐条判会把每一注都算成命中,
  // 于是一条「连中 3 次奖 $100」的活动预演出几千次命中、几十万预估发放。
  // 那个数字不是偏差,是另一件事的答案;给它比不给糟得多(运营会照着它调预算)。
  if (spec.progress) {
    return { ...base, notice: '游戏挑战类活动要跨多注累计进度,预演只能逐条事件独立判定 —— 算出来的是「有多少注符合筛选」而不是「有多少人达标」,数字会大得离谱。这类活动暂不支持预演,建议先用小额度小范围试跑。' };
  }

  const type = spec.trigger.event as EventType;
  if (!(type in EVENT_TYPES)) return { ...base, notice: `未知事件类型 ${type}` };

  const count = await simulationPrisma.analyticsEvent.count({
    where: { tenantId: args.tenantId, type, occurredAt: { gte: from, lt: now } },
  });
  if (count > MAX_EVENTS) {
    return { ...base, scanned: count, notice: `窗口内有 ${count.toLocaleString()} 条事件,超过 ${MAX_EVENTS.toLocaleString()} 条上限;请把窗口缩短再试。` };
  }

  const rows = await simulationPrisma.analyticsEvent.findMany({
    where: { tenantId: args.tenantId, type, occurredAt: { gte: from, lt: now } },
    orderBy: { occurredAt: 'asc' },
    select: { id: true, userId: true, payload: true, version: true, occurredAt: true },
  });

  // **人群条件要有真实的取值面**(2026-08-02 自审查修):第一版传的是 `player: {}`,
  // 于是任何带人群条件(档位/生命周期/标签)的活动一律预演出 0 命中 ——
  // 而向导里人群筛选是常用功能,运营会据此得出「这个人群一个人都没有」的错误结论。
  // 更糟的是接口返回的口径说明写着「按当前状态近似」,而实际上什么都没近似:
  // **那句话当时是假的**。现在真的把玩家当前状态查出来喂进去,那句话才成立。
  const evUserIds = [...new Set(rows.map((r) => r.userId).filter((v): v is string => !!v))];
  const players = evUserIds.length
    ? await simulationPrisma.user.findMany({
        where: { tenantId: args.tenantId, id: { in: evUserIds } },
        select: { id: true, valueBand: true, lifecycle: true, tags: true, country: true, status: true, vipLevel: true, createdAt: true },
      })
    : [];
  const playerBy = new Map(players.map((u) => [u.id, {
    valueBand: u.valueBand ?? undefined,
    lifecycle: u.lifecycle ?? undefined,
    tags: u.tags,
    country: u.country ?? undefined,
    status: u.status,
    vipLevel: u.vipLevel,
    daysSinceRegister: Math.floor((now.getTime() - u.createdAt.getTime()) / DAY),
  }]));

  // **账户当前状态**(批 1)。与上面那段 `player.*` 同一条理由,而且**同一个坑** ——
  // 不喂的话,任何带「余额低于 X」「有没有进行中打码」「以前充过值」条件的活动
  // 一律预演出 0 命中,而运营会据此得出「这个条件一个人都不符合」的错误结论。
  // 那段注释里那句「**那句话当时是假的**」说的就是这件事,这里不许复发。
  //
  // 三条口径:
  //   ① 与 `player.*` 一样是**当前状态近似**(历史事件 × 今天的余额),接口的口径说明里写明;
  //   ② **不传窗口** —— 事件触发没有「本期」那个量,zod 已禁事件规则引用 `hasWithdrawnInWindow`;
  //   ③ ⚠️ **它从主库读,不是从试算连接读** —— 与人群 provider(sweep 试算的基数源)
  //      同一个既有取舍:只有**事件扫描**走 `simulationPrisma`,派生事实一律走主库。
  //      配了独立试算库时,这意味着「事件来自试算库、余额来自主库」。
  //      **不在本批改** —— 要改就该把这一类派生读一起改(净亏、关联、余额),
  //      而那是另一个决定(试算库要不要含这些表)。这里如实写下来,别让下一个人
  //      以为它已经隔离了。同理下面按身份限领那一处的关联查询。
  const accountStateBy = needsAccountState(spec.conditions) && evUserIds.length
    ? await accountStatesFor(args.tenantId, evUserIds)
    : undefined;

  // 租户时区。**在扫描之前取** —— 下面的「发放时段 / 星期」要按它切日界(ADR-42),
  // 后面的闸也复用同一个值(各取一次的形态是两段按不同的日历算)。
  const tzOffsetMin = await reportTzOf(args.tenantId);

  // 分类 / 场馆(批 3)。**按游戏码缓存** —— 一个窗口里几千注可能只有十几款游戏,
  // 逐注去查目录 + 场馆表的话,预演会从「几秒」变成「运营等不下去」。
  // 只在真有规则用到时才建这个缓存(判据单源 `needsGameScope`)。
  const wantScope = needsGameScope(spec.conditions);
  const scopeCache = new Map<string, Awaited<ReturnType<typeof gameScopeOf>>>();
  const scopeFor = async (input: PromoEventInput) => {
    if (!wantScope || input.kind !== 'bet') return undefined;
    const kind = input.provider && input.provider !== 'inhouse' ? 'provider' : 'inhouse';
    const key = `${kind}:${input.game}`;
    const hit = scopeCache.get(key);
    if (hit) return hit;
    const got = await gameScopeOf(args.tenantId, input.game, kind);
    scopeCache.set(key, got);
    return got;
  };

  // **先收集命中,再统一过三道闸** —— 闸要按时间顺序累计(谁先吃掉额度、
  // 谁把限领次数用完),边扫边判的话就得把累计逻辑散在循环里,没法单独喂数据验证。
  const hits: DryRunHit[] = [];
  for (const ev of rows) {
    base.scanned++;
    if (!ev.userId) continue;
    const input = promoEventInputFor(type, (ev.payload ?? {}) as Record<string, unknown>, ev.id);
    if (!input.ok) continue; // 非 USD / 形状不对的行,真发放时也会被跳过

    // **时间窗仍然要判**:预演的是"这条规则",而规则自己声明了起止时间;
    // 忽略它会把一条还没开始的活动算出一堆命中,而那正是运营最容易误读的数字。
    const startsAt = spec.window.startsAt ? new Date(spec.window.startsAt) : null;
    const endsAt = spec.window.endsAt ? new Date(spec.window.endsAt) : null;
    if (startsAt && startsAt > ev.occurredAt) continue;
    if (endsAt && endsAt < ev.occurredAt) continue;
    // **每日时段 / 星期同样要判**(批 3)。不判的形态是:一条「只在周末 22 点到凌晨 2 点」
    // 的活动,预演出来的命中数是真实值的十几倍 —— 而运营正是照着这个数定预算的。
    // 判定单源 `inSchedule`,与执行器同一份(执行器那一处在 `selectPromoRules` 里,
    // 试算不走选择器,所以这里要自己调一次;**不是另写一套**)。
    if (!inSchedule(ev.occurredAt, tzOffsetMin, spec.window)) continue;

    // `player.*` 条件用**玩家当前状态**近似(历史事件 × 今天的档位/标签)——
    // 玩家当时的档位没有历史(批 4 的快照才刚开始攒,将来可以改读快照)。
    // 接口返回的口径说明里写明了这一点。
    const ok = conditionsMet(spec.conditions, {
      eventVersion: ev.version,
      event: input.input,
      asOf: ev.occurredAt,
      player: playerBy.get(ev.userId) ?? {},
      accountState: accountStateBy?.get(ev.userId),
      gameScope: await scopeFor(input.input),
    });
    if (!ok) continue;

    const action = spec.actions[0];
    const amountCents = amountFor(action.amount, {
      basisCents: basisCentsFor(input.input, formulaBasisField(action.amount)),
      depositIndex: depositIndexOf(input.input),
    });
    if (amountCents <= 0n) continue;

    hits.push({ userId: ev.userId, amountCents, occurredAt: ev.occurredAt });
    if (base.samples.length < SAMPLE_SIZE) {
      base.samples.push({
        userId: ev.userId,
        occurredAt: ev.occurredAt.toISOString(),
        amountCents: amountCents.toString(),
        note: action.type,
      });
    }
  }

  return await applyGates(args.tenantId, spec, hits, base, args.ruleId);
}

/**
 * 把命中序列过三道闸,并把结果拼成 `DryRunResult`。
 *
 * 三道闸的**数据**在这里查(预算快照 / 存量限领次数 / 风控档位),
 * **判定**在纯层 `runDryRunGates`。分开的理由与 specReadback 同一条:
 * 口径要能单独喂数据跑,不能只能通过打开页面间接看(纪律 ②ˣ)。
 */
async function applyGates(
  tenantId: string, spec: RuleSpec, hits: readonly DryRunHit[], base: DryRunResult,
  ruleId?: string,
): Promise<DryRunResult> {
  const userIds = [...new Set(hits.map((h) => h.userId))];
  // 限领周期的日界按**租户时区**(ADR-42)。试算与真实执行器必须同一把尺子,
  // 否则「还有多少人能领」这个数从一开始就不是运营将来会看到的那个数。
  const tz = await reportTzOf(tenantId);

  // ① 风控档位 —— 与执行器同一个读侧函数
  const riskBands = userIds.length
    ? await materializedRiskBands(tenantId, userIds)
    : new Map<string, string>();

  // ② 预算快照。**试算的规则可能还没保存**(向导里的草稿),这时 rule 档拿不到 id ——
  // 查不到已配额度就按「不限额」算。给一个假的 0 额度会让试算恒为 0,
  // 而运营会读成「这条活动一分不发」,那是另一件事。
  const ref = budgetRefFor(spec, { id: ruleId ?? '' });
  const snaps = ref.kind === 'rule' && !ruleId ? [] : await readBudgetSnapshots(tenantId, [ref]);
  const snap = snaps[0];
  const budgetCents = snap?.configured ? snap.budgetCents : null;
  const grantedCents = snap?.configured ? snap.grantedCents : 0n;

  // ③ 每人限领的**存量**:窗口开始之前每个玩家已经领过几次。
  // 只看回放窗口内的话,一条「终身限领 1 次」的活动会把老玩家全算成还能领。
  const priorCounts = new Map<string, number>();
  const perUser = spec.limits.perUser;
  if (perUser && ruleId) {
    // **按身份限领时,试算也要按身份数**(批 1,PRD §3.3D)。
    // 不接的形态是试算算出「还有 500 人能领」,而真实执行器按身份合并后只发 300 人 ——
    // 而运营正是照着试算那个数定预算的(与「每日时段不判会让命中数差十几倍」同一条)。
    const tenant = usesIdentityScope(perUser) ? await tenantById(tenantId) : null;
    for (const uid of userIds) {
      const countUserIds = tenant
        // ⚠️ 关联从**主库**读(见上面 ③ 那条既有取舍),不是从试算连接。
        ? ((await identityIdsForRule(tenant, uid, perUser)) ?? undefined)
        : undefined;
      const priorRule = { id: ruleId, sourceCampaignId: null, period: perUser.period, countUserIds };
      // 时区必传:试算与真实执行器**必须用同一把尺子**切限领周期,
      // 否则运营看到的「还能领几个人」与实际发放差着日界那 8 小时(2026-08-12 复审补)。
      const prior = await priorGrantCounts(tenantId, uid, [priorRule], { offsetMin: tz });
      priorCounts.set(uid, prior.countFor(priorRule));
    }
  }

  const gated = runDryRunGates({
    hits,
    riskBands,
    ...(perUser ? { perUserMax: perUser.max } : {}),
    priorCounts,
    budgetCents,
    grantedCents,
    strict: ref.mode !== 'soft',
    caps: capsFromLimits(spec.limits),
    offsetMin: tz,
  });

  return fillResult(base, gated, hits);
}

/** 闸的结果 → 对外结构(BigInt 一律转字符串,接口层不许直接 JSON.stringify BigInt)。 */
function fillResult(base: DryRunResult, g: GateResult, hits: readonly DryRunHit[]): DryRunResult {
  // 分布只统计**真的发出去的那些笔**:把被拦掉的算进去,人均会被拉高,
  // 而运营看这个数是为了判断「实际发出去的钱长什么形状」
  const grantedAmounts: bigint[] = [];
  {
    // 重跑一次同样的闸太贵;这里按「闸没拦的笔」近似:总数对得上即可
    let left = g.granted;
    for (const h of hits) { if (left <= 0) break; grantedAmounts.push(h.amountCents); left -= 1; }
  }
  const dist: Distribution = amountDistribution(grantedAmounts);

  return {
    ...base,
    hits: g.granted,
    users: g.users,
    totalCents: g.grantedCents,
    blocked: {
      risk: { count: g.blocked.risk.count, cents: g.blocked.risk.cents.toString() },
      perUser: { count: g.blocked.perUser.count, cents: g.blocked.perUser.cents.toString() },
      budget: { count: g.blocked.budget.count, cents: g.blocked.budget.cents.toString() },
      caps: { count: g.blocked.caps.count, cents: g.blocked.caps.cents.toString() },
    },
    upperBoundCents: g.upperBoundCents.toString(),
    overBudgetCents: g.overBudgetCents.toString(),
    distribution: {
      avgCents: dist.avgCents.toString(),
      medianCents: dist.medianCents.toString(),
      maxCents: dist.maxCents.toString(),
      buckets: dist.buckets.map((b) => ({
        fromCents: b.fromCents.toString(),
        toCents: b.toCents === null ? null : b.toCents.toString(),
        count: b.count,
      })),
    },
  };
}

/** 试算自身的业务拒绝(不是未预期异常)。接口层据此回 4xx + 原因,而不是 500。 */
export class DryRunError extends DomainError {}

/**
 * 定时结算类(亏损返现)的试算。
 *
 * 与事件类的本质差别:人群不是「回放事件」算出来的,而是**按上一个完整周期的真实数据**
 * 算出来的。所以这里**直接调结算用的那个 provider**(`POPULATION_REGISTRY`),
 * 不自己再聚合一遍 —— 口径只有一份,试算再算一遍必然与结算漂移(形态是钱数对不上)。
 *
 * ⚠️ **2026-09-20 改过一次。** 原来这里写死 `netLossByUser`,那在只有一个人群时是对的;
 * 加了「按净存款圈人」之后,**达标活动的试算会按净亏损算**,运营看到的人数与金额
 * 跟真发出去的完全不是一回事,而两边代码单看都对。改成走注册表之后,
 * **以后再加人群不用回来改这里**。
 *
 * 时区也必须与结算同源(ADR-42 批六):试算按服务器钟、结算按租户钟的话,
 * 运营在试算里看到的人数与金额跟真发出去的对不上,而两边都不会报错。
 */
async function dryRunSweep(
  tenantId: string, spec: RuleSpec, now: Date, base: DryRunResult, ruleId?: string,
): Promise<DryRunResult> {
  const trigger = spec.trigger as { period?: unknown; population?: unknown; minBasisCents?: string };
  const period = String(trigger.period ?? 'WEEKLY');
  const population = String(trigger.population ?? 'netLoss');

  // 与结算同一个 provider:窗口、周期键、基数、排序、`> 0n` 过滤全都来自它。
  // 取不到 provider 说明 spec 里的人群名不在注册表里(zod 挡着,理论上到不了这)——
  // 这时**宁可炸也不要悄悄按净亏算**,那正是本次要修的那个形态。
  const provider = POPULATION_REGISTRY[population];
  // 抛 `DomainError` 而不是裸 `Error`:裸的会被接口层当未预期异常 → HTTP 500 +
  // 一句「服务器错误,请稍后重试」,真原因被吞掉,还会把正常拒绝混进监控面的
  // 服务器错误率里(`.claude/rules/admin-design.md` 那条)。
  // 这条路 zod 挡着,理论上到不了 —— 但**宁可炸也不要悄悄按净亏算**,
  // 那正是 2026-09-20 修掉的那个形态。
  if (!provider) throw new DryRunError(`试算不了:活动配的人群算法「${population}」没有对应实现`);
  const batch = await provider(tenantId, period as 'DAILY' | 'WEEKLY' | 'MONTHLY', now);
  const { start, end } = batch;

  const candidates = applyMinBasis(batch.candidates, trigger.minBasisCents);

  const action = spec.actions[0];
  const hits: DryRunHit[] = [];
  for (const c of candidates) {
    // 与 sweep 执行器同一个调用:`amountFor(action.amount, { basisCents, depositIndex: 1 })`
    const amountCents = amountFor(action.amount, { basisCents: c.basisCents, depositIndex: 1 });
    if (amountCents <= 0n) continue;
    hits.push({ userId: c.userId, amountCents, occurredAt: end });
    if (base.samples.length < SAMPLE_SIZE) {
      base.samples.push({
        userId: c.userId, occurredAt: end.toISOString(),
        amountCents: amountCents.toString(), note: action.type,
      });
    }
  }

  const withWindow: DryRunResult = {
    ...base,
    // 窗口显示的是**上一个完整周期**,不是「最近 N 天」—— 两者语义不同,
    // 显示成后者会让运营以为这是滚动窗口的数
    windowFrom: start.toISOString(),
    windowTo: end.toISOString(),
    scanned: candidates.length,
  };
  return await applyGates(tenantId, spec, hits, withWindow, ruleId);
}
