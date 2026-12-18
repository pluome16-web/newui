import 'server-only';
import { prisma } from './prisma';
import { activeRulesFor } from './promoRuleCache';
import { selectPromoRules, conditionsMet, type PromoRuleCandidate, type RuleEvalCtx } from './promoRuleEval';
import { drawAnchor, effectOf, outcomeOf, unitFor, EFFECT_BY_OUTCOME, type Effect } from './promoProgress';
import { advanceProgress, grantIfReached } from './promoProgressStore';
import { amountFor, wageringFor, formulaBasisField, type ParseResult } from './promoRules';
import { basisCentsFor, depositIndexOf, type PromoEventInput } from './promoEventInput';
import { materializedRiskBands } from './riskProfile';
import { playerContextFor, accountStateFor } from './promoPlayerContext';
import { priorGrantCounts } from './promoPriorGrants';
import { identityIdsByRule, identityBlockReason } from './promoIdentity';
import { usesIdentityScope, identitySignalsOf } from './promoLimitScope';
// 按身份拦截的留痕(批 1)。**base client + 不 await + .catch** —— 与
// `reward.budget.blocked` 同口径:痕迹要熬得过发放事务的回滚,而告警绝不反噬发放路径。
import { AnalyticsEvents } from './analyticsEvents';
import { enrollmentsOf } from './promoOptIn';
import { requiresOptIn, eventCountsForEnrollment } from './promoOptInSpec';
import { assertCapsInTx } from './promoCaps';
import { capsFromLimits } from './promoCapSpec';
import type { Prisma } from '@prisma/client';
import { riskBandBlocks, parseRuleSpec, budgetRefFor, gamesFromConditions, needsGameScope, needsAccountState } from './promoRules';
import { gameScopeOf } from './venues';
import { gameCodeFor } from './lottery';
import { promoEventInputFor, accountAnchor } from './promoEventInput';
import { promoWagerScope } from './gamePlane';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import { periodStartUtc } from './promoLimitPeriods';
// 租户本地日键(账户类事件的发放锚用它)。**全仓只有这一份日界实现**,别在这里另算
// ——「当日首次登录」的那个 dateKey 与行为数据页、归档聚合读的是同一个口径(ADR-42)。
import { dayKeyInTz } from './analyticsSpec';
import { readBudgetSnapshots, RewardBudgetError, type BudgetRef } from './rewardBudget';
import { grantLockedBonus, creditCash, grantRateBoost, keys } from './rewards';
import { createBoostInTx } from './promoBoost';
import { createHoldsInTx } from './promoWithdrawalHolds';
import type { DispatchEvent } from './promoDispatch';
import { PP_RETIRED_AT } from './providerCapabilities';

// **L3 发放执行器**(2c C5)。这是整条链上第一个真的会动钱的 L3 组件 ——
// 影子(promoShadow)与它共用同一个选择器 `selectPromoRules`,差别只在末端:
// 影子写 PromoShadowHit,它调 L1 原语。**这不是巧合,是等价性的实现方式** ——
// 「影子连续 N 天零 diff」之所以能当切换判据,前提就是两侧走同一段判定逻辑。
//
// ── 准入(2026-07-24 单轨化后:开关与四眼审批已删,历史见 CHANGELOG)──────────
// ① 规则必须 ACTIVE —— 状态机四态,激活闸校验规则预算已配(fail-closed)。
// ③ 引擎级风控硬闸 riskBand='high' —— 与影子同一处,**不可由规则覆盖**。
//
// ── 幂等键**不含 ruleVersion**(与 plan 的字面表述相反,见 PRD 勘误 D.15)────
// plan §12 的施工顺序里写「幂等键含 version」,但 `rewards.ts` 的 keys 注释早就
// 定死了相反的口径,而且**那一条是对的**:
//   规则 v1 已为事件 E 发过 → 键 `promo:{ruleId}:{orderId}`;规则改版到 v2;
//   E 被重投(至少一次投递是常态)→ 若键里含版本,新键查不到旧行 → **二次发钱**。
// 版本要留痕就落**数据**(`ruleRef.version` → RewardGrant.ruleVersion),
// 那是对账要的东西;把它塞进幂等键只会把"改版"变成一个发钱的理由。

export interface ExecSummary {
  events: number;
  /** 真实发出的笔数(幂等短路不计)。 */
  granted: number;
  /** 幂等短路(重投/重放)。>0 是正常的,说明防线在工作。 */
  deduped: number;
  invalidRules: number;
  riskBlocked: number;
  /** 要报名的活动,玩家**没报名 / 事件发生在报名之前**而被滤掉的人次(2026-09-13 报名制)。
   *  与「没命中条件」是两件事:前者运营该去推广活动,后者该去改条件。
   *  ⚠️ 周期执行器的 `SweepExecSummary` **有一个同名计数** —— 两条路径各计各的,
   *  只加这一边的话周期结算那侧的跳过对运营完全不可见(照 `riskBlocked` 的先例)。 */
  optInMissing: number;
  /** 预算档 fail-closed(C1):声明自有预算却没配额度。 */
  budgetUnconfigured: number;
  /** spec.trigger 与 `triggerKind` 列/本事件不符 —— **>0 说明有规则的列与内容漂移了**,
   *  是配置面被绕过的信号,不该当噪声。见候选构建处的说明(审查 P0-2)。 */
  triggerMismatch: number;
  /** 规则算出来但发放被拒(预算不足等)—— 与"没命中"是两件事,分开计。 */
  rejected: number;
  /** 非 USD 计价的投注事件被跳过(地基批 1 的 fail-closed,见 promoEventInput 文件头)。
   *  今天恒为 0(两个 emit 源都写死 USD);**>0 就是"有一类玩法的投注促销一直没在发"**,
   *  必须看得见 —— 不计数的话它与"没人配活动"长得一模一样。 */
  nonUsdSkipped: number;
  /** 游戏挑战活动:这一注被计进了几条规则的进度(与发放无关,达标才发)。 */
  progressed: number;
  /** **按身份限领**拦下的人次(批 1,PRD 四格「失败信号」:逐类分开计数,不合并)。
   *  与普通的「已达上限」分开是因为客服要回答的问题不同:玩家会说
   *  「我这个号一次都没领过」—— 而真实原因是他另一个关联账号领过。
   *  合进 `rejected` 或普通限额里,运营在汇总里就分不出这两件事。 */
  identityBlocked: number;
}

export function emptyExecSummary(): ExecSummary {
  return { events: 0, granted: 0, deduped: 0, invalidRules: 0, riskBlocked: 0, optInMissing: 0, budgetUnconfigured: 0, triggerMismatch: 0, rejected: 0, nonUsdSkipped: 0, progressed: 0, identityBlocked: 0 };
}

/**
 * 对一条**触发事件**(`deposit.credited` / `bet.settled`)跑真实发放。
 *
 * **exclusive 语义**:同组按 priority 取第一条**发得出来的**(不是第一条匹配的)——
 * 与旧 `applyDepositBonus` 的控制流逐字对齐(plan §10 P0-1:预算耗尽的高优先级活动
 * 不得吞掉后面的)。`selectPromoRules` 已经把这条做进 viable 列表,这里只需按序试。
 */
export async function runExecutorForEvent(ev: DispatchEvent, summary: ExecSummary): Promise<void> {
  summary.events += 1;
  if (!ev.userId) return;

  // 退役日判定(2026-09-15,T06 §3.2)。与返佣订阅者同一条口径,但**活动这一侧锚不变**
  // (`promoEventInput.ts` 的 `${provider ?? 'provider'}:${roundRef}` 逐字不动,别改成 `pp:`
  // ——那会让存量幂等域跟着变、同一局奖金可能再发一次)。这里只多一道「晚于退役日却
  // 缺 provider」的畸形判定,判定通过后交给 `promoEventInputFor` 走原有映射。
  if (ev.type === 'round.settled') {
    const p = ev.payload as Record<string, unknown>;
    if (typeof p.provider !== 'string' && ev.occurredAt >= PP_RETIRED_AT) {
      throw new Error(
        `round.settled 事件缺 provider 且 occurredAt(${ev.occurredAt.toISOString()})晚于 PP 退役日`
        + `(${PP_RETIRED_AT.toISOString()})—— 正常路径产生不出这类事件,判畸形不处理`,
      );
    }
  }

  // ① (退役批次2)租户开关已删除 —— L3 是充值奖励的唯一路径,无规则的租户在下一步天然 no-op。

  // ② 只取 ACTIVE(CANARY 未实现执行分支,故 promoLifecycle 也没放开那一档)
  const rules = await activeRulesFor(ev.tenantId);
  if (rules.length === 0) return;

  // ③ **事件输入映射(纯)+ 按事件型短路** ——顺序是承重的(地基批 1)
  //
  // 这一段必须排在**所有业务查询之前**。`bet.settled` 的频率远高于充值:没配投注类活动
  // 的租户,每一注都要白跑 riskBand / 预算快照 / tenant / priorGrant / player 五组查询。
  // 把「这条事件有没有对应的活规则」提前到纯计算阶段,没有就零业务查询返回。
  // (省不掉的是每注一行 EventDispatch —— 那是投递保证的成本,与 rebate-accrual 同量级。)
  const mapped = promoEventInputFor(ev.type, ev.payload as Record<string, unknown>, ev.id);
  if (!mapped.ok) {
    // non-usd 要计数(见 ExecSummary.nonUsdSkipped);malformed/unsupported 是老事件或
    // 订阅了没实现的型,前者正常、后者应当在接线时就被守卫拦住,都不该刷屏。
    if (mapped.reason === 'non-usd') summary.nonUsdSkipped += 1;
    return;
  }
  const input = mapped.input;

  const parsedSpecs = rules.map((r) => parseRuleSpec(r.spec));
  /** 本事件型的候选下标。**筛掉别的事件型不是 mismatch** —— 一个租户同时配充值活动与
   *  投注活动是正常的;`triggerMismatch` 只保留它原本的含义:**列与 spec 内容漂移**
   *  (`activeRulesFor` 按 `triggerKind='EVENT'` 装载,却装出一条 sweep/invocation 的 spec)。
   *  混为一谈的话,那个承重的漂移信号会被日常噪声淹没(#202 就是靠它才看得见)。 */
  const idx: number[] = [];
  /** 游戏挑战(带 `progress` 块)的下标,**与上面那批分开走**(审查发现⑥):
   *  「同组按优先级取第一条发得出来的」是**发放**语义;递增计数不是发放,所有匹配的
   *  进度规则各自独立推进。混进 viable 列表的话,两条连中活动只有优先级高的那条会涨。 */
  const progIdx: number[] = [];
  rules.forEach((r, i) => {
    const ps = parsedSpecs[i];
    if (!ps.ok) { summary.invalidRules += 1; return; }
    if (ps.spec.trigger.kind !== 'event') { summary.triggerMismatch += 1; return; }
    if (ps.spec.trigger.event !== ev.type) return; // 不是本事件的活动,正常跳过
    (ps.spec.progress ? progIdx : idx).push(i);
  });
  if (idx.length === 0 && progIdx.length === 0) return; // ← 短路:零业务查询

  // ④ 引擎级硬闸(移到短路之后:没有活动就不必查风控档)
  const bands = await materializedRiskBands(ev.tenantId, [ev.userId]);
  if (riskBandBlocks(bands.get(ev.userId))) { summary.riskBlocked += 1; return; }

  // **租户与时区提前到这里取**(批 4)。原来它在下面算限领周期时才取 —— 而账户类事件的
  // 发放锚里要带**租户本地日**(「当日首次登录」),所以必须先有 `offsetMin`。
  // 提前到这里是安全的:上面那道「没有本事件型的活规则就返回」的短路已经走过了,
  // 这一行只在真有候选规则时才执行(零业务查询那条契约没变)。
  const tenant = await tenantById(ev.tenantId);
  const offsetMin = tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN;

  /** 发放锚。**按事件型加命名空间**:充值锚是 DepositOrder.id,投注锚是 GameRound/LotteryBet.id,
   *  两个 id 空间不同表,靠"cuid 不会撞"来保证互不干扰是个太弱的不变量。
   *  充值保持裸 orderId(存量数据 + `BonusGrant @@unique(campaignId, sourceRef)` 的既有语义)。
   *
   *  账户类(批 4)走 `accountAnchor` —— **登录那一档的键里必须带日期**,
   *  否则玩家第二天领不到且零报错(理由写在那个函数上,别在这里重抄)。 */
  const grantRef = input.kind === 'deposit' ? input.anchor
    : input.kind === 'account' ? accountAnchor(input.event, ev.userId, dayKeyInTz(ev.occurredAt, offsetMin))
      : `bet:${input.anchor}`;
  /** 组级幂等的锁键(见下方发放事务里的说明)。粒度=一笔充值 / 一注,与「一次触发一份奖金」同构。 */
  const groupLockKey = `promo-exec:${ev.tenantId}:${grantRef}`;

  // 预算快照与影子同一入口(C1):spec 声明什么档就读什么档,无行语义逐档对齐。
  const refs: BudgetRef[] = idx.map((i) => {
    const ps = parsedSpecs[i];
    return ps.ok ? budgetRefFor(ps.spec, { id: rules[i].id }) : { kind: 'none', reason: 'spec-invalid' };
  });
  const snaps = await readBudgetSnapshots(ev.tenantId, refs);

  // **perUser 计数,分两路**(审查 P1-5):
  //  · 迁移产物(有 sourceCampaignId):数 `BonusGrant(campaignId, userId)` —— 它同时captures
  //    旧路径发放**和** L3 发放(执行器写 BonusGrant 时 campaignId=sourceCampaignId),口径完整。
  //  · **原生规则(sourceCampaignId=null)**:没有 campaign 锚,此前被**硬编码成 0** →
  //    声明「每人终身 1 次」的规则,玩家充几次就发几次(索引 `@@index(tenantId,ruleId,userId)`
  //    早就为此建好,查询却从没写)。改数 `RewardGrant(ruleId, userId)` —— L3 每次发放一行,
  //    正是这条规则给这个人发过几次。
  // **与影子共用同一份实现**(promoPriorGrants,审查 #235)。两边各写一遍时,注释里
  // 那句"必须逐字同口径"是唯一的约束 —— 而靠人记住的同构必然漂移,且漂移在 diff 报表里
  // 看不出来(两侧一起变还是零差异)。`orderId` 是本次事件的锚:旧路径为同一笔充值发的
  // 那笔不算 "prior"(执行器侧另有组级 pre-grant 检查把它判成幂等短路,语义本就不同)。
  // 限领计数要按 period 分桶,day/week 的周期起点需要租户 tz。tenant 本来下面也要取
  // (player 上下文 + gamePlane 快照),提前到这里一次取到,顺带算 offset。
  // (tenant / offsetMin 已在上方 grantRef 之前取到 —— 账户类事件的锚要用它算租户本地日。)
  // ── **按身份限领:先解析关联账号**(批 1,PRD §3.3D)────────────────────────
  // 「同一人」的判定**复用风控的多账户关联检测**,营销这边一条边都不判(`promoIdentity`)。
  // **只在真有规则按身份算时才查**(下面 `identityRules` 为空则一次查询都不发)——
  // 那几条查询要扫会话表与提现表,而充值事件的候选规则通常有十几条。
  //
  // ⚠️ 它必须排在 `priorGrantCounts` **之前**:计数的 where 在 `userId` 那一格上按它变,
  // 拿不到关联集合就只能退回按账号数 —— 而那是一条资金闸的 fail-open 方向。
  // **`progIdx` 也要进来**:挑战类活动走的是另一条发放路径(`grantIfReached`),
  // 但它同样读 `limits.perUser` —— 漏掉的形态是「按身份」在挑战活动上静默变成按账号。
  const identityRules = [...idx, ...progIdx]
    .map((i) => ({ i, ps: parsedSpecs[i] }))
    .filter(({ ps }) => ps.ok && usesIdentityScope(ps.spec.limits.perUser))
    .map(({ i, ps }) => ({ id: rules[i].id, perUser: ps.ok ? ps.spec.limits.perUser : null }));
  const identityIds = identityRules.length > 0 && tenant
    ? await identityIdsByRule(tenant, ev.userId, identityRules)
    : new Map<string, string[]>();
  // ⚠️ **取不到租户行时,按身份的那几条规则一律不发**(fail-closed)。
  // 这几乎不可能发生(事件行上有租户外键),但「退回按账号算」是一条资金闸的
  // fail-open 方向 —— 同一个人于是能在每个小号上各领一次,而账目全对、零报错。
  // 这里宁可少发,并且**计数可见**(静默跳过才是最坏形态)。
  const identityUnresolved = new Set(
    tenant ? [] : identityRules.map((r) => r.id),
  );
  const priorRules = idx.map((i) => {
    const ps = parsedSpecs[i];
    return {
      id: rules[i].id, sourceCampaignId: rules[i].sourceCampaignId,
      period: ps.ok ? ps.spec.limits.perUser?.period : undefined,
      // 省略 = 按账号算(`priorGrantCounts` 内部兜底成 `[userId]`)。
      countUserIds: identityIds.get(rules[i].id),
    };
  });
  const prior = await priorGrantCounts(ev.tenantId, ev.userId, priorRules, { anchor: grantRef, offsetMin });

  // **spec 与列必须自洽**(审查 P0-2 的第二道闸)已在上面的 idx 构建里完成:
  // 规则按 `triggerKind` **列**装载,而一切判定看的是 **spec 内容**。
  //
  // ⚠️ **2026-09-19 勘误**:本段原来的理由是「一条 sweep+creditCash 的规则会挂在充值事件上
  // 直发无打码现金」。**那条红线(creditCash 禁绑事件)已撤销**,所以那个后果不再是违规 ——
  // 今天它本来就配得出来。**但这道闸仍然要留**:列与 spec 分叉会让规则挂在错误的事件上,
  // 或者根本不被任何执行器捡起来(活动看起来在跑、一分不发,零报错)。
  // 第一道闸是 savePromoRuleSpec 派生回写列;这一道防的是
  // **绕过服务层写 spec** 的路径(直改库、迁移脚本重跑、将来新增的写入点)。
  // **报名闸**(2026-09-13,PRD `2026-09-13-promo-opt-in.md`)。与「预算未配」**同位置**
  // 滤掉候选 —— 两者都是「这条规则此刻对这个人不成立」,不新开一条判定路径。
  //
  // 一次查回这个玩家在这批候选规则上的全部报名(照 `priorGrantCounts` 的形状),
  // 逐条查的形态是「候选 20 条 = 20 次往返」。
  const enrollments = await enrollmentsOf(prisma, ev.tenantId, ev.userId, idx.map((i) => rules[i].id));

  const candidates: PromoRuleCandidate[] = [];
  idx.forEach((i, k) => {
    const r = rules[i];
    const snap = snaps[k];
    if (!snap.configured) { summary.budgetUnconfigured += 1; return; }
    // 要报名的活动:**没报名、或者这笔充值/投注发生在报名之前,都不算**。
    // 方向一律收紧 —— 取不到报名记录 = 没报名 = 不发(判据在纯层 `promoOptInSpec`)。
    const ps = parsedSpecs[i];
    if (identityUnresolved.has(r.id)) { summary.identityBlocked += 1; return; }
    if (ps.ok && requiresOptIn(ps.spec)
        && !eventCountsForEnrollment(enrollments.enrolledAt(r.id), ev.occurredAt)) {
      summary.optInMissing += 1; return;
    }
    candidates.push({
      id: r.id, priority: r.priority, minEventVersion: r.minEventVersion, spec: r.spec,
      budget: { budgetCents: snap.budgetCents, grantedCents: snap.grantedCents },
      priorGrantCount: prior.countFor(r),
    });
  });

  // (tenant 已在上方 priorGrantCounts 前取到 —— gamePlane 打码快照与 player 上下文共用它。)

  // **`player.*` 条件的取值面**(审查 #221)。不填的后果不是"少一个可选功能":
  // `CONDITION_FIELDS` 白名单里有 6 个 player 字段、后台编辑器可写、四眼可审、zod 放行,
  // 但取不到值 → `conditionMet` 判不满足 → **带 player 条件的规则永不发放**,而 skip 原因
  // 只是普通的 condition-unmet,不进异常计数。影子此前同样不填 → 两侧一致地不发 →
  // diff 报表结构性抓不到。**必须与 promoShadow 同一个提供者、同一个 asOf**,否则等价性破。
  const player = await playerContextFor(ev.tenantId, ev.userId, ev.occurredAt);

  // ── **账户当前状态**(批 1,PRD §3.3B)──────────────────────────────────────
  // 与分类/场馆同一条处理:**只在真有规则用到时才查**(判据单源 `needsAccountState`)。
  // 无条件查的形态是「全站没有一条规则用到余额,而每一注都多付四次查询」——
  // 而投注是本项目最热的链路。
  // ⚠️ `hasWithdrawnInWindow` **不传窗口**:事件触发没有「本期」这个量,zod 已经禁止
  // 事件规则引用它(见 promoRules 的 superRefine)。所以这里缺这一项不是遗漏。
  const wantAccountState = [...idx, ...progIdx].some((i) => {
    const ps = parsedSpecs[i];
    return ps.ok && needsAccountState(ps.spec.conditions);
  });
  const accountState = wantAccountState ? await accountStateFor(ev.tenantId, ev.userId) : undefined;

  // ── 分类 / 场馆(批 3)────────────────────────────────────────────────────
  // **只在真有规则用到时才解析**。这两个字段不在事件载荷里,要按 `event.game`
  // 去查目录 + 场馆行;而投注是本项目最热的链路,无条件解析的形态是
  // 「全站没有一条规则用到分类,而每一注都多付几次查询」。
  // 判据单源 `needsGameScope`(纯层),这里不复述「哪些字段算要查」。
  const gameScope = await gameScopeFor(ev.tenantId, input, [...idx, ...progIdx].map((i) => parsedSpecs[i]));

  // ── 游戏挑战:先推进进度,再走普通发放 ────────────────────────────────────
  // 顺序无所谓(两条路互不影响),放前面只是因为它的失败不该挡住普通活动的发放。
  if (progIdx.length > 0 && input.kind === 'bet') {
    await runProgressRules({
      ev, input, rules, parsedSpecs, progIdx, offsetMin, player, riskBand: bands.get(ev.userId) ?? null,
      tenant, summary, gameScope, accountState, identityIds,
    });
  }
  if (idx.length === 0) return;

  const result = selectPromoRules(candidates, {
    eventVersion: ev.version,
    event: input,
    asOf: ev.occurredAt, // P7:补漏的旧事件按当时算
    // 批 3:每日时段 / 星期按**租户时区**判(ADR-42)。漏传的形态是按平台默认算 ——
    // 「只在周六发」的活动会在周五深夜误发、周六深夜漏发,而两边代码单看都对。
    // `offsetMin` 在上面算限领周期时已经取到,这里复用同一个值。
    tzOffsetMin: offsetMin,
    player,
    accountState,
    gameScope,
  });
  // (spec-invalid 已在 idx 构建时计过,这里不再累加 —— 累两次会让异常事件里的数字翻倍。)
  // **按身份被拦下的要计数**(批 1):`selectPromoRules` 把它单列成一个 skip 原因,
  // 而此前这个执行器**整个 `result.skipped` 都没人读** —— 于是「为什么没发」只活在
  // 那个返回值里。这里只取按身份那一档:它是本批新增的、而且客服会被问到
  // (「我这个号一次都没领过」)。别的原因保持原样,不在本批扩面。
  for (const sk of result.skipped) {
    if (sk.reason !== 'per-user-limit-identity') continue;
    summary.identityBlocked += 1;
    // 留痕同上(事务外这一档是更常见的那一条:事务都还没开就判出已达上限)。
    const blockedRule = rules.find((r) => r.id === sk.ruleId);
    const ps = blockedRule ? parsedSpecs[rules.indexOf(blockedRule)] : undefined;
    const pu = ps?.ok ? ps.spec.limits.perUser : null;
    if (blockedRule && pu) {
      void AnalyticsEvents.promoIdentityBlocked(prisma, {
        tenantId: ev.tenantId, userId: ev.userId, ruleId: blockedRule.id,
        signals: identitySignalsOf(pu),
        linkedCount: (identityIds.get(blockedRule.id) ?? [ev.userId]).length,
        priorGrants: prior.countFor(blockedRule), perUserMax: pu.max,
      }).catch(() => { /* 留痕尽力而为 */ });
    }
  }

  // **按序试到第一条发得出来的为止**(exclusive 的真实语义)。
  for (const pick of result.viable) {
    const rule = rules.find((r) => r.id === pick.ruleId)!;
    const parsed = parsedSpecs[rules.indexOf(rule)];
    if (!parsed.ok) continue;
    const budgetRef = budgetRefFor(parsed.spec, { id: rule.id });
    // 幂等键:**不含 version**(见文件头)。后缀恒为 grantRef —— 去重粒度由触发方式
    // 唯一决定,不是配置项(2026-07-25 删掉了 spec 里那个从没被读过的 `dedupeBy`,#225)。
    const idempotencyKey = keys.promo(rule.id, grantRef);
    const common = {
      tenantId: ev.tenantId, userId: ev.userId, amountCents: pick.amountCents,
      idempotencyKey, budgetRef, sourceType: 'promo',
      // 版本落**数据**而非键 —— 对账要能回答"这笔是哪个版本算出来的"。
      ruleRef: { ruleId: rule.id, version: rule.version },
      riskBand: bands.get(ev.userId) ?? null,
      // **快照即判据**(§4 2c 版本化条目):sourceMeta 除了 ruleId+version,还要存
      // **求值时的事件输入** —— 事后对账要能回答"当时按什么输入算出这笔",而不是
      // 拿现在的数据重新求值(重放不得重求值;输入不留痕,重算就是唯一手段)。
      // contentHash 一并存:version 回答"第几版",hash 回答"内容具体是哪份"。
      sourceMeta: {
        ruleId: rule.id, ruleVersion: rule.version, ruleContentHash: rule.contentHash,
        // `orderId` 保留原名(存量对账查询按它读);投注事件下它就是 grantRef。
        orderId: grantRef, sourceCampaignId: rule.sourceCampaignId,
        // **按事件型存全量输入**:投注侧要能回答"当时是哪局、多大注、赢没赢、几倍",
        // 只存一个金额的话,事后对不出这笔为什么算成这个数(重放不得重求值)。
        eventInput: {
          ...(input.kind === 'deposit'
            ? { usdCents: input.usdCents.toString(), depositIndex: input.depositIndex }
            : input.kind === 'account'
              // 账户类没有金额,能留痕的就是「哪一件事 + 那一刻的两三个事实」。
              // 留空的形态是事后对账只看得到一个金额,回答不出「这笔为什么发」。
              ? {
                accountEvent: input.event,
                ...(input.referred !== undefined ? { referred: input.referred } : {}),
                ...(input.twoFactor !== undefined ? { twoFactor: input.twoFactor } : {}),
                ...(input.addressFamily !== undefined ? { addressFamily: input.addressFamily } : {}),
              }
              : {
                betUsdCents: input.betUsdCents.toString(), payoutUsdCents: input.payoutUsdCents.toString(),
                win: input.win, game: input.game, multiplier: input.multiplier,
              }),
          eventType: ev.type, eventId: ev.id, occurredAt: ev.occurredAt.toISOString(),
        },
      },
      journalMeta: { promoRule: rule.displayName },
    } as const;

    try {
      const res = await prisma.$transaction(async (tx) => {
        // ── **总量闸必须是第一行**(批 3,D-18)────────────────────────────────
        // 每日发放上限 / 总人数 / 总笔数。它自带一把**规则级** advisory 锁,
        // 粒度比下面两把(per-user、per-order)都粗,所以**锁序上排在最前**;
        // 挪到后面就是与另外三条发放路径构成 ABBA 死锁的条件(见 promoCaps 文件头)。
        // 没配闸的规则在这一行里零开销返回(不加锁、不查库)。
        await assertCapsInTx(tx, {
          tenantId: ev.tenantId, ruleId: rule.id, userId: ev.userId!,
          caps: capsFromLimits(parsed.spec.limits), offsetMin, amountCents: pick.amountCents,
        });

        // ── **组级幂等**(审查 P0-1;此前这条不变量没有承载物)────────────────────
        // 「一笔充值只出一份充值奖金」在 L3 里原本靠 `BonusGrant @@unique(campaignId, sourceRef)`,
        // 但那把锚只钉住**同一个活动** —— 换一条规则就换了 campaignId,锚形同虚设
        // (纯新建规则 campaignId=null 时 Postgres 更是视 NULL 互不相同,约束整个失效)。
        // 于是任何让前一条规则失败的原因都会被 fall-through 翻译成「换一条再发一次」。
        // 实测:同一笔 20000 充值发出 14000,而账本 postings 和=0、两个预算各自计数、
        // 幂等表全部自洽 —— **没有任何自动信号**。补法两层:
        //   ① advisory 锁按 (tenantId, orderId) 串行化同一单的并发投递(dispatch 无行认领,
        //      immediate 与 batch 可同时消费同一行;抄 campaigns.ts perUserOnce 的形态);
        //   ② 锁内查「本单是否已有任何充值奖金」—— **跨路径**:旧 Campaign 直发同样写
        //      sourceRef=orderId,所以切换窗口里旧路径已付的单在这里就被挡住。
        // event 触发下 creditCash 被 DSL 禁(triggerKind 派生回写后结构性不可达),
        // 故 BonusGrant 对本路径是完备的锚。将来若实现「分组互斥」(同组只发一条、跨组可叠加),
        // 锁键要降到组这一维 —— 现在是全局互斥,一笔充值只命中一条,规则维度的锁就够。
        // ── **锁序固定:先 per-user,后 per-order**(审查 #223)──────────────────
        // 两把锁必须永远按同一顺序取,否则两笔并发充值会构成 ABBA 死锁。
        // per-user 锁只在规则声明了 perUser 限额时才取 —— 无限额的规则不需要它,
        // 多取一把锁就是白白把同一玩家的并发充值串行化。
        // 按身份限领时,**要把这一串关联账号的锁全取上**(批 1)。
        // 只锁自己那把的形态:两个关联账号同时充值 → 各拿各的锁 → 双双通过锁内复检 →
        // 同一个人领到两笔,而账本、预算、幂等表全部自洽、零报错。
        //
        // **按键排序后逐个取**(与 `postJournal` 那条「按 accountId 排序加锁」同一条家法):
        // 只要所有事务按同一顺序取,ABBA 死锁在结构上不可能发生。
        // 这依赖一条不变量:**关联是对称的**(A 的集合含 B ⇒ B 的集合含 A)——
        // 两条边都满足,见 `risk.linkedAccountIdsFor` 的说明。加第三条边前要先验它。
        if (pick.perUserMax != null) {
          const lockUsers = pick.perUserScope === 'identity'
            ? (identityIds.get(rule.id) ?? [ev.userId!])
            : [ev.userId!];
          const keysToLock = lockUsers
            .map((uid) => `promo-exec:user:${ev.tenantId}:${uid}:${rule.id}`)
            .sort();
          for (const k of keysToLock) {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${k}, 0))`;
          }
        }
        // (退役批次2)开关的锁内复检(#233/#207 镜像)已随 rollback 一起删除 ——
        // 那道 FOR SHARE 的对家是 rollback 的 Tenant FOR UPDATE,切换机器不在了,锁失去语义。

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${groupLockKey}, 0))`;
        // ── 本单已有哪些奖金:**一次查询回答两个问题**(2026-09-20,叠加)──────────
        //
        // ⚠️ **这里原来是一条 `findFirst({ tenantId, userId, sourceRef })` + `if (already) return null`。**
        // 那一句同时干了两件事,而它们现在必须分开:
        //   · **幂等** —— 同一笔充值重投,**同一条规则**不许发两次(永远要);
        //   · **互斥** —— 同一笔充值能不能再发**别的**规则(现在由 `limits.stackable` 决定)。
        // 只放开循环出口而不动这里的形态是:运营勾了「可叠加」,第二条规则走到这里被判成
        // 「本单已发过」→ 计进 `deduped` → **就是不发,而后台显示一切正常**。
        //
        // **取回来再判,不用 `NOT: { ruleId }`**:SQL 的 `ruleId <> 'x'` **排除 NULL**,
        // 而历史行(双轨时代的迁移产物)`ruleId` 可能为空 —— 用 NOT 的话那些行不算「别人发过」,
        // 互斥被静默削弱。查询面与改前逐字相同(同一个 where,同一条索引)。
        const onThisOrder = await tx.bonusGrant.findMany({
          where: { tenantId: ev.tenantId, userId: ev.userId!, sourceRef: grantRef },
          select: { id: true, ruleId: true, campaignId: true },
        });
        // 「哪些行算本规则发的」**沿用本文件 perUser 复检那一处的口径**,不另立一套:
        // 迁移规则认 `campaignId`,原生规则认 `ruleId`。
        const isMine = (g: { ruleId: string | null; campaignId: string | null }) =>
          rule.sourceCampaignId ? g.campaignId === rule.sourceCampaignId : g.ruleId === rule.id;
        if (onThisOrder.some(isMine)) return null; // 幂等:本规则对本单已发过 —— 不是错误
        // ── 互斥:**可叠的是附加项,不参与互斥;不可叠的之间互相排斥** ──────────
        //
        // 判定只有一句:**我不可叠,而本单已经有别人发过 → 让位。**
        // 配合「循环不早停」(见下方出口处),三种组合都对:
        //   · 首存送(不可叠,优先级高)+ 渠道加赠(可叠)→ 首存送先发;
        //     渠道加赠是可叠的,这道闸不拦它 → **两笔都发**(这正是需求要的那一个);
        //   · 两条都不可叠 → 优先级高的先发,第二条撞这道闸 → **只发一条**(与今天逐字相同);
        //   · 两条都可叠 → 谁都不撞这道闸 → **两笔都发**。
        //
        // ⚠️ **PRD §3.2 原本写的是「不可叠的那条发出一笔就停」,那个语义是错的** ——
        // 照它做的话首存送(不可叠、优先级高)一命中就停,渠道加赠永远轮不到,
        // 而「渠道加赠叠在主力奖励之上」正是这个需求的主场景。实现时发现,PRD 已同步更正。
        //
        // `stackable` 读不到(spec 形状异常)时按**不可叠**处理 —— 更保守的那一档(PRD §3.4)。
        if (!pick.stackable && onThisOrder.length > 0) { return null; }

        // ── **perUser 锁内复检**(审查 #223)──────────────────────────────────
        // 上面那把 orderId 锁的粒度是**一笔充值**,它挡不住「每人限 N 次」:两笔不同充值
        // 拿的是两把不同的锁,而 `priorGrantCount` 是在事务**外**读的快照。于是一条
        // `perUser:{max:1}` 的规则(CAMPAIGN_FIRST 迁移产物正是这个形态,且没有
        // depositIndex 条件顺带序列化)在玩家连发两笔充值时会**发出两笔** —— 账本、预算、
        // 幂等表全部自洽,零信号。旧路径 campaigns.ts 早就为同一问题装了 per-user 锁(#171),
        // L3 把那一层丢了:又一次「一侧修对了、没数同类」。
        //
        // **周期计数(2026-07-28):这处 count 必须与事务外快照口径一致 —— 同 `period` 起点。**
        // 只改快照、这里仍数终身,并发在周期切换瞬间照样超发(账目全对、零信号)。周期起点
        // 用同一个 periodStartUtc(不在这里重算日界),lifetime 无下界。**这处才是防超发承重点。**
        //
        // **按身份档的计数也要跟着换**(批 1):数谁的笔数必须与事务外那次
        // (`priorGrantCounts` 的 `countUserIds`)是同一批人 —— 只改锁不改计数的形态是
        // 「锁对了,而锁内数的还是他自己那几笔」,防超发的承重点当场失效。
        if (pick.perUserMax != null) {
          const since = periodStartUtc(pick.perUserPeriod ?? 'lifetime', new Date(), offsetMin);
          const sinceCond = since ? { createdAt: { gte: since } } : {};
          const countUsers = pick.perUserScope === 'identity'
            ? (identityIds.get(rule.id) ?? [ev.userId!])
            : [ev.userId!];
          const userCond = countUsers.length === 1
            ? { userId: countUsers[0] }
            : { userId: { in: countUsers } };
          const prior = rule.sourceCampaignId
            ? await tx.bonusGrant.count({ where: { tenantId: ev.tenantId, ...userCond, campaignId: rule.sourceCampaignId, ...sinceCond } })
            : await tx.rewardGrant.count({ where: { tenantId: ev.tenantId, ...userCond, ruleId: rule.id, ...sinceCond } });
          if (prior >= pick.perUserMax) {
            // 按身份撞上时**计数可见**,与事务外那一档同一个计数器 ——
            // 只在选择器那边计的话,「事务外算得可发、锁内被拦」这一档对运营完全不可见。
            if (pick.perUserScope === 'identity') {
              summary.identityBlocked += 1;
              // **留痕:运营要回答得出「他为什么领不到」**(PRD §3.3D)。
              // base client + 不 await + .catch —— 与 `reward.budget.blocked` 同口径:
              // 这个事务马上要 `return null`(整体回滚),痕迹必须熬得过它;
              // 而告警失败绝不许反噬发放路径。
              void AnalyticsEvents.promoIdentityBlocked(prisma, {
                tenantId: ev.tenantId, userId: ev.userId!, ruleId: rule.id,
                signals: pick.perUserSignals, linkedCount: countUsers.length,
                priorGrants: prior, perUserMax: pick.perUserMax,
              }).catch(() => { /* 留痕尽力而为 */ });
            }
            return null; // 已达上限 —— 与"本单已发过"同为幂等短路
          }
        }
        // 锁定奖金档的动作参数。**先窄化再用** —— 此前几个字段各自内联一遍
        // `actions[0].type === 'grantLockedBonus' ? … : 兜底` 的三元,既难读,也让
        // 「执行器有没有把某个参数传下去」这类源码守卫匹配不到(参数名与取值被换行拆开)。
        const lp = parsed.spec.actions[0].type === 'grantLockedBonus' ? parsed.spec.actions[0].params : null;
        // 加成额度(批 4b):它不发钱,所以既不走 `grantLockedBonus` 也不走 `creditCash`。
        // **落加成行与 L1 发放同事务** —— 分开写的形态是预算扣了、加成行没落下,
        // 玩家什么都没拿到而活动预算已经少了一截。
        if (pick.actionType === 'grantRateBoost') {
          const bp = parsed.spec.actions[0].type === 'grantRateBoost' ? parsed.spec.actions[0].params : null;
          const res0 = await grantRateBoost(tx, { ...common, reason: 'bonus_grant' });
          if (res0.granted && bp) {
            await createBoostInTx(tx, {
              tenantId: ev.tenantId, userId: ev.userId!, ruleId: rule.id, ruleName: rule.displayName,
              grantKey: idempotencyKey, kind: bp.boostKind, boostBps: bp.boostBps,
              quotaCents: pick.amountCents, days: bp.boostDays,
            });
          }
          return res0;
        }
        const granted = await (pick.actionType === 'grantLockedBonus'
          ? grantLockedBonus(tx, {
            ...common, reason: 'bonus_grant',
            wageringRequiredCents: pick.wageringRequiredCents,
            expiryDays: lp?.expiryDays ?? 7,
            maxConvertCents: lp?.maxConvertCents == null ? null : BigInt(lp.maxConvertCents),
            // **打码贡献范围**(2026-07-25 接线)。此前这一整条链根本没接:DSL 有字段、
            // 注释当真配置解释,而这里从没传过 —— 于是 VIP 礼金按 gamePlane 权重算打码、
            // 充值奖金不算,同一套引擎两套口径,玩家可以用最低波动的游戏刷穿充值奖金。
            wageringGameScope: promoWagerScope(lp?.wageringScope ?? 'ALL_GAMES', tenant) as Prisma.InputJsonValue | undefined,
            // **锚**(评审 P0-2):campaignId 取 sourceCampaignId,让新旧两路推导出同一把
            // `BonusGrant @@unique(campaignId, sourceRef)` —— 写 null 会让约束整个失效。
            campaignId: rule.sourceCampaignId, sourceRef: grantRef,
          })
          // ⚠️ **事件档的 reason 是 `promo_cash`,不是 `cashback`**(2026-09-19,红线①′ 同批)。
          // 原来两处都写死 `cashback`,而那个值在三个地方被当成「亏损返现」用:
          // `ledger.ts` 的玩家流水文案 · `tenantReports` 的 reason 白名单与分档 ·
          // 财务报表那句说明。放开「充值送免打码现金」之后,玩家充了值拿到钱,
          // **余额记录里会写着「亏损返现」**(他没输钱),租户报表把充值成本算进返现成本 ——
          // 两个数都不对且零报错。与批 4 实机抓到的「卡片套用返现的话」同源:
          // `cashback` 既是 sweep 的机制名,又被当成了「所有免打码现金」的通用标签。
          : creditCash.grant(tx, { ...common, reason: 'promo_cash' }));
        // 出款条件义务:**同一个事务**(见 `promoWithdrawalHolds` 文件头口径①)。
        // 基数按 `withdrawal.wagering.basis` 备好 —— `DEPOSIT_PLUS_BONUS` 只有充值触发
        // 算得出来(zod 已挡),这里的 `ev.usdCents` 正是那笔充值。
        if (granted.granted) {
          await createHoldsInTx(tx, {
            tenantId: ev.tenantId, userId: ev.userId!, ruleId: rule.id, ruleName: rule.displayName,
            grantKey: idempotencyKey,
            bonusGrantId: (granted as { bonusGrantId?: string }).bonusGrantId ?? null,
            withdrawal: parsed.spec.withdrawal,
            // **`DEPOSIT_PLUS_BONUS` 只有充值触发算得出来**(zod 已挡),所以这里
            // 取的是本次充值额 + 这笔奖励。投注触发下 zod 不放行那一档,走不到这个分支。
            basisCents: parsed.spec.withdrawal?.wagering?.basis === 'DEPOSIT_PLUS_BONUS' && input.kind === 'deposit'
              ? input.usdCents + pick.amountCents
              : pick.amountCents,
          });
        }
        return granted;
      });
      // ── 循环出口(2026-09-20 改,叠加)──────────────────────────────────────
      //
      // 原来这里三条路都是 `return` —— 「发出一笔即停」。叠加之后不能再那样:
      // 一条可叠的活动排在后面时,前面任何一条命中都会让它永远轮不到。
      //
      // **但不可叠的租户行为必须逐字不变**(今天全站都是这一档),所以不是无脑跑完 ——
      // 而是「**后面还有可叠的才继续**」。没有可叠活动的租户,`stillWorth` 恒为 false,
      // 第一次命中就 return,与改前一模一样(**这不是优化,是等价性**:
      // 不这样写的话每条规则都会多开一个事务 + 一次探针,而那对今天所有租户都是白跑)。
      const stillWorth = result.viable.slice(result.viable.indexOf(pick) + 1).some((p) => p.stackable);
      if (res === null) { summary.deduped += 1; if (!stillWorth) return; continue; }
      if (res.granted) { summary.granted += 1; if (!stillWorth) return; continue; }
      summary.deduped += 1;
      if (!stillWorth) return;
      continue;
    } catch (e) {
      // **只有预算拒绝才 fall-through**(plan §10 P0-1:预算耗尽的高优先级活动不得吞掉后面的)。
      // 其余一律抛 —— 这才是与旧路径「一致的控制流」:`campaigns.ts` 是 `if P2002 return; throw e;`,
      // 失败即响、由 dispatch 记 attempts 重试、5 次后进 failed 可见。
      // 此前这里是**裸 catch**,把 DB 抖动、连接超时、锚冲突全部当成"这条发不出来",
      // 于是静默改发别的规则(审查 P0-1);同时 handler 正常返回 → 投递行被标 done →
      // 该发不发且零重试零信号(审查 P1-9)。两个缺陷同一处根因。
      if (!(e instanceof RewardBudgetError)) throw e;
      summary.rejected += 1;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 游戏挑战(带状态进度)的执行路径
//
// 与上面那条路的三处**刻意不同**,每一处都对应 PRD 的一条决定:
//  ① 不走 `selectPromoRules`:进度推进不是发放,不参与 exclusive 组内选择(发现⑥),
//     所有匹配的规则各自独立推进。
//  ② 限领**不在这里判**:限领是发放的闸,不是计数的闸 —— 在这里判会让达到上限的玩家
//     连进度条都不再动,而他明明还在玩(且下个周期就该能领)。判在段二的锁内。
//  ③ 预算未配不挡计数:进度照走,只是发不出来(发现⑮ 已登记 —— 与充值促销同类)。
// ─────────────────────────────────────────────────────────────────────────────

/**
 * **按期判定**(六合彩)。订阅 `lottery.settled` —— 每期恰 1 条、租户级、结算事务内 emit。
 *
 * 为什么不逐注判(§3.1c/§3.1e):
 *  ① 同期内注单的处理顺序会改变结果 —— 先处理输的那注会错误清零;
 *  ② 特码两面盘可以双边下注,每期必有一边中 → 按「任一注中」算就是白拿连中奖。
 * 定死:**该期内该规则圈定的玩法范围**,派彩 > 本金才算中;= 本金算和局(不计不断)。
 * 所以聚合粒度是**每条规则各自的游戏集合**,不是每个玩法 —— 按玩法分别判的话,
 * 一条覆盖两个玩法的规则会产出两条同锚条目,第二条被唯一键吃掉,等于只按其中一个玩法判。
 */
export async function runProgressForDraw(ev: DispatchEvent, summary: ExecSummary): Promise<void> {
  summary.events += 1;
  const drawId = String((ev.payload as Record<string, unknown>).drawId ?? '');
  if (!drawId) return;

  const rules = await activeRulesFor(ev.tenantId);
  if (rules.length === 0) return;
  const parsedSpecs = rules.map((r) => parseRuleSpec(r.spec));

  // 短路与逐注路径同构:没有「按期判定」的活规则 → 零业务查询返回。
  const progIdx: number[] = [];
  const gamesOf = new Map<number, string[]>();
  rules.forEach((r, i) => {
    const ps = parsedSpecs[i];
    if (!ps.ok || !ps.spec.progress) return;
    if (ps.spec.trigger.kind !== 'event' || ps.spec.trigger.event !== 'bet.settled') return;
    const games = gamesFromConditions(ps.spec.conditions).filter((g) => unitFor(g) === 'draw');
    if (games.length === 0) return;
    gamesOf.set(i, games);
    progIdx.push(i);
  });
  if (progIdx.length === 0) return;

  const [draw, bets] = await Promise.all([
    prisma.lotteryDraw.findUnique({ where: { id: drawId }, select: { lotteryCode: true } }),
    // **含 DRAWN**:和局要以 neutral 的身份进机制(不计不断)。漏掉它的话,
    // 一期全和局的玩家会被当成「这一期没玩」,连续活跃天也跟着断。
    prisma.lotteryBet.groupBy({
      by: ['userId', 'play'],
      where: { tenantId: ev.tenantId, drawId, status: { in: ['WON', 'LOST', 'DRAWN'] } },
      _sum: { amountCents: true, payoutCents: true },
    }),
  ]);

  const tenant = await tenantById(ev.tenantId);
  const offsetMin = tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN;
  const userIds = [...new Set(bets.map((b) => b.userId))];
  const bands = await materializedRiskBands(ev.tenantId, userIds);
  // **整期只读一次预算快照**:它与用户无关,放进下面的双层循环就是每人重复查一遍同一批行。
  const drawSnaps = await readBudgetSnapshots(ev.tenantId, progIdx.map((i) => {
    const ps = parsedSpecs[i];
    return ps.ok ? budgetRefFor(ps.spec, { id: rules[i].id }) : { kind: 'none', reason: 'spec-invalid' };
  }));

  // 本期这批规则里,要不要账户状态 / 有没有按身份限领 —— **整期判一次**(与用户无关),
  // 放进下面的用户循环就是每人重算一次同一个布尔(与预算快照同一条理由)。
  const drawWantAccountState = progIdx.some((i) => {
    const ps = parsedSpecs[i];
    return ps.ok && needsAccountState(ps.spec.conditions);
  });
  const drawIdentityRules = progIdx
    .map((i) => ({ i, ps: parsedSpecs[i] }))
    .filter(({ ps }) => ps.ok && usesIdentityScope(ps.spec.limits.perUser))
    .map(({ i, ps }) => ({ id: rules[i].id, perUser: ps.ok ? ps.spec.limits.perUser : null }));

  for (const userId of userIds) {
    if (riskBandBlocks(bands.get(userId))) { summary.riskBlocked += 1; continue; }
    const mine = bets.filter((b) => b.userId === userId);
    const player = await playerContextFor(ev.tenantId, userId, ev.occurredAt);
    // 账户状态与关联账号**按人取**(这一条路是「一期一群人」),且只在真有规则用到时取。
    // ⚠️ 不传窗口:按期判定仍是事件触发,没有「本期结算周期」那个量(zod 已禁引用)。
    const drawAccountState = drawWantAccountState ? await accountStateFor(ev.tenantId, userId) : undefined;
    const drawIdentityIds = drawIdentityRules.length > 0 && tenant
      ? await identityIdsByRule(tenant, userId, drawIdentityRules)
      : new Map<string, string[]>();

    for (const i of progIdx) {
      const games = gamesOf.get(i)!;
      // 这条规则圈定的玩法在本期的注:按**该规则的整个范围**合并成一次判定。
      const inScope = mine.filter((b) => games.includes(gameCodeFor(b.play, draw?.lotteryCode ?? undefined)));
      if (inScope.length === 0) continue;
      const betCents = inScope.reduce((s, b) => s + (b._sum.amountCents ?? 0n), 0n);
      const payoutCents = inScope.reduce((s, b) => s + (b._sum.payoutCents ?? 0n), 0n);
      if (betCents <= 0n) continue;

      // 合成一条「按期」的事件输入喂给条件求值。`game` 取本规则命中的第一个玩法码 ——
      // 它必然满足这条规则自己的 game 条件(集合就是从那个条件推出来的)。
      const input: PromoEventInput = {
        kind: 'bet', anchor: drawAnchor(drawId),
        betUsdCents: betCents, payoutUsdCents: payoutCents,
        win: payoutCents > betCents,
        outcome: outcomeOf({ betCents, payoutCents }),
        game: games[0],
        multiplier: Number(payoutCents) / Number(betCents),
      };
      // 按期路径同样要解析分类 / 场馆 —— 漏了这一处的形态是「同一条分类条件,
      // 逐注活动判得出来、六合彩按期活动永远判不满足」,而两边代码单看都对。
      const drawScope = await gameScopeFor(ev.tenantId, input, [parsedSpecs[i]]);
      await advanceMatched({
        ev, input, userId, anchor: drawAnchor(drawId),
        effect: effectOf({ betCents, payoutCents }), betCents,
        evalCtx: { eventVersion: ev.version, event: input, asOf: ev.occurredAt, tzOffsetMin: offsetMin, player, accountState: drawAccountState, gameScope: drawScope },
        rules, parsedSpecs, progIdx: [i], offsetMin, riskBand: bands.get(userId) ?? null, tenant, summary,
        identityIds: drawIdentityIds,
        // 快照按 progIdx 的**位置**对齐:这里只传第 i 条规则,故切出它在整期快照里的那一格。
        snaps: [drawSnaps[progIdx.indexOf(i)]],
      });
    }
  }
}

/** 这一注(或这一期)对进度的作用。**净额口径,不看 `win` 布尔** —— 见 promoProgress.effectOf。 */
function effectForBet(input: Extract<PromoEventInput, { kind: 'bet' }>): Effect {
  // **没有兜底**。原来这里写的是 `?? effectOf({betCents, payoutCents})`,而
  // `input.outcome` 恒有值(事件输入层已按净额算好)—— 那个兜底**永远不执行**。
  // 2026-08-03 证伪实测:把 `effectOf` 整个改成「有派彩就算赢」,E2E 的防对冲用例
  // **照样全绿**,因为逐注路径根本不经过它。一个读起来像「两条路径」、实际只有一条的
  // 写法,会让下一个人改错地方还以为改对了(②ˣ 的变体:代码在,但它不参与判定)。
  // 真正的净额口径单源是 `promoEventInput` 调的 `outcomeOf`,证伪要打在那里。
  return EFFECT_BY_OUTCOME[input.outcome];
}

async function runProgressRules(a: {
  ev: DispatchEvent;
  input: Extract<PromoEventInput, { kind: 'bet' }>;
  rules: Array<{ id: string; version: number; contentHash: string; displayName: string; minEventVersion: number; sourceCampaignId: string | null; spec: unknown }>;
  parsedSpecs: ParseResult[];
  progIdx: number[];
  offsetMin: number;
  player: RuleEvalCtx['player'];
  riskBand: string | null;
  tenant: Awaited<ReturnType<typeof tenantById>>;
  summary: ExecSummary;
  gameScope: RuleEvalCtx['gameScope'];
  /** 账户当前状态(批 1)。**只在真有规则用到时才解析**,由调用方决定(见 needsAccountState)。 */
  accountState: RuleEvalCtx['accountState'];
  /** 按身份限领的关联账号集合(批 1)。 */
  identityIds?: Map<string, string[]>;
}): Promise<void> {
  const { ev, input, summary } = a;
  const userId = ev.userId!;

  // **六合彩按期判定,逐注事件在这里必须跳过**(§3.1c/§3.1e)。不跳的话同一期会被
  // 按注算一遍、再按期算一遍 —— 而且按注算的结果还取决于同期注单的处理顺序
  // (先处理输的那注会错误清零)。判定单源 `unitFor`,不在这里重写游戏名单。
  if (unitFor(input.game) === 'draw') return;

  const effect = effectForBet(input);
  await advanceMatched({
    ...a, userId, anchor: input.anchor, effect, betCents: input.betUsdCents,
    evalCtx: { eventVersion: ev.version, event: input, asOf: ev.occurredAt, tzOffsetMin: a.offsetMin, player: a.player, accountState: a.accountState, gameScope: a.gameScope },
  });
}

/**
 * 这一注/这一局落在哪个分类、哪个场馆。**没有规则要它就直接返回 undefined** ——
 * 不加这道闸的话,每一注都要多查目录 + 场馆表,而绝大多数租户一条这类规则都没有。
 *
 * 归属口径**一律复用返水/打码那一份**(`venues.gameScopeOf` → `venueSpec.venueOf`),
 * 这里一个字都不判 —— 各写一份的形态是「返水按 A 厅算、活动按 B 厅算」,
 * 而运营在两个页面上看到的是同一个厅名。
 */
async function gameScopeFor(
  tenantId: string,
  input: PromoEventInput,
  specs: readonly ParseResult[],
): Promise<RuleEvalCtx['gameScope']> {
  if (input.kind !== 'bet') return undefined;
  if (!specs.some((p) => p.ok && needsGameScope(p.spec.conditions))) return undefined;
  // `provider` 是事件载荷里的厂商:自研与彩票写的是 `inhouse`,三方写的是那一家。
  // 缺省按自研处理 —— 存量 `bet.settled` 事件在批 4a 之前没有这个键。
  const kind = input.provider && input.provider !== 'inhouse' ? 'provider' : 'inhouse';
  return gameScopeOf(tenantId, input.game, kind);
}

/** 推进 + 达标发放。逐注与按期两条入口共用这一段(口径只有一份)。 */
async function advanceMatched(a: {
  ev: DispatchEvent;
  input?: PromoEventInput;
  userId: string;
  anchor: string;
  effect: Effect;
  betCents: bigint;
  evalCtx: RuleEvalCtx;
  rules: Array<{ id: string; version: number; contentHash: string; displayName: string; minEventVersion: number; sourceCampaignId: string | null; spec: unknown }>;
  parsedSpecs: ParseResult[];
  progIdx: number[];
  offsetMin: number;
  riskBand: string | null;
  tenant: Awaited<ReturnType<typeof tenantById>>;
  summary: ExecSummary;
  /** 预算快照。**按期路径必须从外面传** —— 整期共用同一份,放在「每用户 × 每规则」的
   *  双层循环里读的话,一期几百人就是几百次重复查询,而查的是同一批行(2026-08-03 自审)。
   *  逐注路径每次只处理一条事件,自己读即可。 */
  snaps?: Awaited<ReturnType<typeof readBudgetSnapshots>>;
  /** 按身份限领的关联账号集合(ruleId → ids;批 1)。**按账号算的规则不在里面。**
   *  由两条入口各自解析(逐注那条已有 `identityIds`,按期那条在用户循环里解析)——
   *  不传的形态是挑战类活动上「按身份」静默退化成按账号,而它是发钱那一侧的闸。 */
  identityIds?: Map<string, string[]>;
}): Promise<void> {
  const { ev, summary, userId } = a;

  const refs: BudgetRef[] = a.progIdx.map((i) => {
    const ps = a.parsedSpecs[i];
    return ps.ok ? budgetRefFor(ps.spec, { id: a.rules[i].id }) : { kind: 'none', reason: 'spec-invalid' };
  });
  const snaps = a.snaps ?? await readBudgetSnapshots(ev.tenantId, refs);

  // **报名闸(进度类)**:PRD §3.3 要求「**推进进度也要过这道闸**」,不是只在发放时判。
  // 进度是累计的 —— 只在发放那一刻判的话,玩家报名**之前**打的注已经被算进达标了,
  // 于是他一报名就立刻拿到奖励,而那正是这道闸要挡的事。
  //
  // 只在真的有规则要报名时才查(绝大多数租户一条都没有,不能给每一注加一次往返)。
  const optInRuleIds = a.progIdx
    .filter((i) => { const ps = a.parsedSpecs[i]; return ps.ok && requiresOptIn(ps.spec); })
    .map((i) => a.rules[i].id);
  const enrollments = optInRuleIds.length > 0
    ? await enrollmentsOf(prisma, ev.tenantId, userId, optInRuleIds)
    : null;

  for (const [k, i] of a.progIdx.entries()) {
    const ps = a.parsedSpecs[i];
    if (!ps.ok) continue;
    const spec = ps.spec;
    const progress = spec.progress;
    if (!progress) continue;
    const rule = a.rules[i];

    if (ev.version < rule.minEventVersion) continue;
    const startsAt = spec.window.startsAt ? new Date(spec.window.startsAt) : null;
    const endsAt = spec.window.endsAt ? new Date(spec.window.endsAt) : null;
    if (startsAt && startsAt > ev.occurredAt) continue;
    if (endsAt && endsAt < ev.occurredAt) continue;
    // conditions 只做**范围过滤**(§3.1a):这注在不在活动范围内。范围内的注无论输赢
    // 都要进机制 —— 赢的加数、输的清零。(zod 已禁止条件里出现 `event.win`。)
    if (!conditionsMet(spec.conditions, a.evalCtx)) continue;

    // 要报名的活动:报名**之前**打的注一概不推进进度(判据在纯层 `promoOptInSpec`)。
    if (requiresOptIn(spec)
        && !eventCountsForEnrollment(enrollments?.enrolledAt(rule.id) ?? null, ev.occurredAt)) {
      summary.optInMissing += 1; continue;
    }

    // 段一:计数(独立事务,提交后不可再丢)
    const adv = await advanceProgress({
      tenantId: ev.tenantId, ruleId: rule.id, userId, spec: progress,
      anchor: a.anchor, effect: a.effect, betCents: a.betCents, at: ev.occurredAt, offsetMin: a.offsetMin,
    });
    if (adv.counted) summary.progressed += 1;
    if (!adv.reached) continue;

    // 达标了才看这些闸 —— 顺序是有意的:进度先落库,发不出来是另一件事。
    const snap = snaps[k];
    if (!snap.configured) { summary.budgetUnconfigured += 1; continue; }

    // **按身份档解析不出关联集合就不发**(批 1,fail-closed)。
    // 退回按账号算是 fail-open 的方向:同一个人在每个小号上各领一次,账目全对、零报错。
    // 计数可见 —— 静默跳过是最坏形态。
    if (usesIdentityScope(spec.limits.perUser) && !a.identityIds?.get(rule.id)) {
      a.summary.identityBlocked += 1;
      continue;
    }

    const action = spec.actions[0];
    const amountCents = amountFor(action.amount, {
      basisCents: a.input ? basisCentsFor(a.input, formulaBasisField(action.amount)) : 0n,
      depositIndex: a.input ? depositIndexOf(a.input) : 1,
    });
    if (amountCents <= 0n) continue; // zero-amount:与充值侧同判据

    try {
      const outcome = await grantIfReached({
        tenantId: ev.tenantId, ruleId: rule.id, userId, spec: progress, windowKey: adv.windowKey,
        perUserMax: spec.limits.perUser?.max ?? null,
        perUserPeriod: spec.limits.perUser?.period ?? null,
        // 按身份限领(批 1):省略 = 按账号算。
        countUserIds: a.identityIds?.get(rule.id),
        // 总量闸(批 3)。**进度路径也要过** —— 挑战类活动同样会被薅,
        // 而「四条发放路径里有一条没接」的形态是运营配了上限、某一类活动照发。
        caps: capsFromLimits(spec.limits), amountCents,
        offsetMin: a.offsetMin,
        grant: async (tx, round) => {
          // 幂等键后缀 = **轮次**,不是注单 —— 一轮连胜由 N 注组成,拿最后那注当锚的话,
          // 重投那一注会被判成新的一轮(锚不同 → 键不同 → 二次发钱)。
          const ref = `progress:${userId}:${round}`;
          const lp = action.type === 'grantLockedBonus' ? action.params : null;
          const common = {
            tenantId: ev.tenantId, userId, amountCents,
            idempotencyKey: keys.promo(rule.id, ref),
            budgetRef: budgetRefFor(spec, { id: rule.id }),
            sourceType: 'promo',
            ruleRef: { ruleId: rule.id, version: rule.version },
            riskBand: a.riskBand,
            sourceMeta: {
              ruleId: rule.id, ruleVersion: rule.version, ruleContentHash: rule.contentHash,
              orderId: ref, sourceCampaignId: rule.sourceCampaignId,
              // 快照即判据:事后要能回答「这一轮是怎么攒够的」。逐条明细在
              // PromoProgressEntry(按 ruleId+userId 可回放),这里存达标时的摘要。
              progress: {
                kind: progress.kind, target: progress.target, round,
                windowKey: adv.windowKey, count: adv.state.count, amountCents: adv.state.amountCents.toString(),
              },
              eventInput: { eventType: ev.type, eventId: ev.id, occurredAt: ev.occurredAt.toISOString(), anchor: a.anchor },
            },
            journalMeta: { promoRule: rule.displayName },
          } as const;
          if (action.type === 'grantRateBoost') {
            const r0 = await grantRateBoost(tx, { ...common, reason: 'bonus_grant' });
            if (r0.granted) {
              await createBoostInTx(tx, {
                tenantId: ev.tenantId, userId, ruleId: rule.id, ruleName: rule.displayName,
                grantKey: common.idempotencyKey, kind: action.params.boostKind,
                boostBps: action.params.boostBps, quotaCents: amountCents, days: action.params.boostDays,
              });
            }
            return r0;
          }
          return action.type === 'grantLockedBonus'
            ? grantLockedBonus(tx, {
              ...common, reason: 'bonus_grant',
              wageringRequiredCents: wageringFor(action.params, amountCents, 0n),
              expiryDays: lp?.expiryDays ?? 7,
              maxConvertCents: lp?.maxConvertCents == null ? null : BigInt(lp.maxConvertCents),
              wageringGameScope: promoWagerScope(lp?.wageringScope ?? 'ALL_GAMES', a.tenant) as Prisma.InputJsonValue | undefined,
              // 原生规则:campaignId 恒 null(进度活动不可能是迁移产物),锚靠 idempotencyKey。
              campaignId: rule.sourceCampaignId, sourceRef: ref,
            })
            : creditCash.grant(tx, { ...common, reason: 'promo_cash' });
        },
      });
      if (outcome === 'granted') summary.granted += 1;
      else if (outcome === 'deduped') summary.deduped += 1;
    } catch (e) {
      // 与充值侧同一条纪律:**只有预算拒绝才吞**,其余抛出去让 dispatch 重试并可见。
      // 吞掉的那一笔进度停在阈值,下一次命中会再试 —— 不会丢。
      if (!(e instanceof RewardBudgetError)) throw e;
      summary.rejected += 1;
    }
  }
}
