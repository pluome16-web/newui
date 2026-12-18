import 'server-only';
import { DomainError } from './domainError';
import { evaluateLotteryHedge } from './risk';
import { Prisma } from '@prisma/client';
import type { LotteryDraw, Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { assertTenantOperationalFresh, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import { withTxRetry } from './txRetry';
import { getOrCreateAccount, postJournal, InsufficientFundsError } from './ledger';
import { recordWagering } from './bonus';
import { venueOfGame } from './venues';
import { resolveVenueKey, venueResolveTally, venueTallySummary, type VenueResolveTally } from './venueResolveTally';
import { assertUserActive, BetGateError } from './betGate';
import { fundsHoldOf, FUNDS_HOLD_PLAYER_MESSAGE } from './fundsHold';
import { xpForBet, liveWagerConfig } from './gamePlane';
import { materializeVipLevel } from './vipXp';
import { sendToTenantUsers, sendToTenantOperators } from './notifications';
// 封盘后作废的审计与作废**同事务**:写不进去就回滚。事务外那条补充留痕走尽力而为版本。
import { writeAudit, writeAuditBestEffort } from './audit';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { buildLotteryBetResult } from './betResultSchemas';
import { AnalyticsEvents, betSettledMany } from './analyticsEvents';
import { dispatchImmediate } from './promoDispatch';
import { ensurePromoSubscribers } from './promoSubscribers';
import {
  aggregateSettledBatch, aggregateVoidBatch, lotteryPayoutOf, settleUpdateParams, type JudgedLotteryBet,
} from './lotterySettleBatchSpec';
import { ensureRoundNo, lotteryAnchorKey, RoundNoExhaustedError } from './roundNo';
import { reportTzOf } from './reportTz';
import { canCancelLotteryBet } from './lotteryBetStatus';
import { validLotteryBetWhere, isValidLotteryBet } from './lotteryValidBet';
import { REVIEW_QUEUE_STATUSES, DRAW_ISSUE_SEARCH_LIMIT, mergeIssueHits } from './lotteryDrawListSpec';
import {
  runSettleRound, isStaleSettling, settlingFactsOf, isStaleClosed, STALE_CLOSED_MS, STALE_ENTERED_MS, STALE_SETTLING_MS, type SettlingBetAggRow,
} from './lotteryTickSpec';
import { checkDrawSchedule, planReschedule, type ReschedulePatch, type RescheduleField } from './lotteryRescheduleSpec';
import {
  explainDrawAction, normalizeVoidReason, voidPlayerNotice,
  STATUS_LABEL, VOID_REASON_MAX, VOID_SENDER, type DrawStatus,
} from './lotteryDrawActions';
// 「这一期挂着作废申请吗」的唯一读侧(T15:来源从 LotteryDraw 那三列换成未结的 `lottery.void` 审批单)。
// **只引这一个纯读模块,不引 `approvals.ts`** —— 引擎的执行器要调本文件的 `voidDraw`,反向再引就是循环。
import { hasPendingVoidRequest } from './lotteryVoidRequests';
// ⚠️ 原「游戏挑战活动的进度回退」(2026-08-03,冲正把这一期从进度里退掉)已随「六合彩整期冲正」
// 功能整体下线(2026-09-22)一并删除 —— `reverseProgressForAnchor` / `drawAnchor` 不再被本文件引用。
import {
  judgeBet, PLAY_BY_CODE, type DrawResult, type Mappings,
} from './lotteryRules';
import {
  normalizeConfig, playEnabled, playLimits, oddsSnapshotForBet, validateDrawPlays, resolveYearMapping,
  requireYearMapping, swapBenmingOdds, yearMappingsSaveCheck, DEFAULT_LOTTERY_CODE,
  type LotteryConfigShape, type PlayConfig, type PlaysInput,
} from './lotteryConfig';
// 赔率 / 限额的写入口(带行锁)。`saveLotteryConfig` 与 `setDrawOdds` 都只是它的薄壳 ——
// 「放松管控」的审批执行器走的也是那个文件,直接保存与经审批执行因此是同一段代码(T13c)。
import { updateLotteryConfigLocked, setDrawPlaysLocked } from './lotteryConfigStore';

export class LotteryError extends DomainError {}

// 彩种代码的事实源在纯层(配置写入口与这里都取它;各写一份字面量的话,改彩种时会漏一处)。
const DEFAULT_CODE = DEFAULT_LOTTERY_CODE;
const SETTLE_BATCH = 300;
let settleBatch = SETTLE_BATCH;

/**
 * 仅测试用:把结算 / 作废的批大小临时改小(传 null 还原)。用几注就能造出「同一玩家跨批」——
 * 不然要造 300 多注,没人会写那条用例,而跨批撞幂等键卡死的 bug 正是没人写那条用例才活到线上的
 * (PRD `2026-09-17-lottery-settle-throughput` §3.1)。生产代码不许调,`test/lotterySettleBatchInjection.test.ts` 钉着调用点。
 *
 * 实现是「照旧按 `take: SETTLE_BATCH` 取,取回来再 `splice` 截短」,**不要改成 `take: settleBatch`**:
 * 规模守卫(`scripts/scan-scale.mjs` 的 `ruleA1`)只认 `take: 大写常量`,写成变量它就看不见 —— 等于把
 * 这两处登记过的硬截断悄悄移出了监督(`test/scaleGuard.test.ts` 当场红过一次)。
 */
export function _setSettleBatchForTest(n: number | null): void {
  settleBatch = n ?? SETTLE_BATCH;
}

// 结算批事务里的两个观察点(仅测试用,见 `_setSettleBatchProbeForTest`):
//   afterFetch —— 取批之后、批量抢占之前:测试在这里用**另一个连接**把几注改成终态,模拟「别的调用先改掉了」;
//   afterBatch —— 本批入账与打码写完、事务提交之前:拿到本批的入账幂等键;在这里抛错 = 整批回滚。
// (成员上不写块注释:`test/wagerVenueSpec.test.ts` 的去注释正则会把「{ 紧跟块注释」一路吞到后面某个「*/ }」。)
export interface SettleBatchProbe {
  afterFetch?: (betIds: string[]) => Promise<void> | void;
  afterBatch?: (info: { drawId: string; journalKeys: string[] }) => Promise<void> | void;
}
let settleBatchProbe: SettleBatchProbe | null = null;

/**
 * 仅测试用:在结算批事务中途插两个观察点(传 null 还原)。T04(PRD 2026-09-17 §4「入账锚」)要证两件
 * 只有事务中途才构造得出来的事:
 *   ① 同一批「注入失败回滚后重跑」—— 两次算出的四段式入账键相同、分录只有一条(`afterBatch` 里抛错);
 *   ② 取批之后、抢占之前别的调用改掉了几注 —— 它们不进派彩汇总、不发事件(`afterFetch` 里改)。
 * 生产代码不许调,`test/lotterySettleBatchInjection.test.ts` 钉着调用点只在 `scripts/e2e-*`。
 */
export function _setSettleBatchProbeForTest(probe: SettleBatchProbe | null): void {
  settleBatchProbe = probe;
}

/**
 * `lottery-tick` 每一轮结算阶段的时间预算(T05 · PRD 2026-09-17 §3.4 / §3.0b)。用完就不再开新批,
 * 剩下的下一轮接着结;已开的批照常提交,本轮第一批不看预算(见 `lotteryTickSpec.mayGiveBatch`)。
 * **从结算阶段开始计时**,不含前面的封盘与开盘。
 *
 * **初值依据**:`lottery-tick` 周期 60 秒的一半 —— 保证下一轮之前让出调度队列(所有定时任务在同一个
 * worker 里串行排队,一期大期次原来会把返水日结、对账整段堵住)。PO 定「测量 = A」:本机只测结构,
 * 绝对时间不在本机测,所以这个数**没有观测依据**,是保守取值。
 * ⚠️ **调整前必须在这段注释里写明依据的观测(日期 + 期号 + 注单数 + 耗时)**,没有观测依据的调整不许做。
 */
const SETTLE_BUDGET_MS = 30_000;
let settleBudgetMs = SETTLE_BUDGET_MS;
let settleClock: () => number = Date.now;

/**
 * 仅测试用:改本轮结算预算(毫秒)与计时用的时钟(传 null 还原)。E2E 用它造「每轮至多一批」(1 毫秒)
 * 与「一轮只够 K 批」(虚拟时钟:每批由观察点推进一格,判定与机器快慢无关)。
 * 生产代码不许调,`test/lotterySettleBatchInjection.test.ts` 钉着调用点只在 `scripts/e2e-*`。
 */
export function _setSettleBudgetForTest(ms: number | null, clock?: () => number): void {
  settleBudgetMs = ms ?? SETTLE_BUDGET_MS;
  settleClock = ms === null ? Date.now : (clock ?? Date.now);
}

/**
 * 本轮结算的固定开销缓存(T05 · PRD §3.4 / §5)。`settleDraw` 每次调用原来都读租户、解析打码配置、
 * 建场馆归属缓存;按批轮询之下一期会被调很多次,所以提到 `runLotteryTick` 本轮作用域传进来。
 * **全部按租户分开存**:一轮里有多个租户,场馆缓存的键若照搬「只有游戏码」就会串租户
 * (A 租户的场馆归属被 B 租户的注单拿去算打码与经验)。仍然在所有事务之外解析。
 */
export interface SettleRoundCache {
  tenants: Map<string, { tenant: Tenant | null; wagerConfig: ReturnType<typeof liveWagerConfig> }>;
  /**
   * 场馆归属:**租户 → (玩法计量码 → 归属)** 两层,等价于键 (租户, 玩法计量码)。
   * **不许拍平成只按码的一层** —— 那就是一轮多租户时串租户(`scripts/e2e-lottery.ts` T05「隔离」钉着)。
   * 值三态照 `resolveVenueKey`:key / null(已解析、归不到)/ undefined(查库失败,按 100%)。
   */
  venues: Map<string, Map<string, string | null | undefined>>;
}
export function settleRoundCache(): SettleRoundCache {
  return { tenants: new Map(), venues: new Map() };
}

// 玩法计量键:gamePlane/返水/事件都按 <lotteryCode>:<play> 走(games 层逐玩法配置)。
export const gameCodeFor = (play: string, lotteryCode = DEFAULT_CODE) => `${lotteryCode}:${play}`;

// ── 配置 ─────────────────────────────────────────────────────────────────
export async function loadLotteryConfig(tenantId: string, lotteryCode = DEFAULT_CODE): Promise<LotteryConfigShape> {
  const row = await prisma.lotteryConfig.findUnique({ where: { tenantId_lotteryCode: { tenantId, lotteryCode } } });
  return normalizeConfig(row ? {
    enabled: row.enabled,
    plays: row.plays as unknown as LotteryConfigShape['plays'],
    zodiacYear: row.zodiacYear,
    wuxing: row.wuxing as unknown as Record<string, number[]>,
    yearMappings: row.yearMappings as unknown as LotteryConfigShape['yearMappings'],
    reviewersRequired: row.reviewersRequired,
    maxSelections: row.maxSelections,
  } : null);
}

/**
 * 保存模板配置(合并 patch)。
 *
 * **写入走 `lotteryConfigStore.updateLotteryConfigLocked`**(2026-09-19 T13c):此前这里是
 * 「锁外读 → 合并 → upsert」,两个运营同时保存会互相把对方刚写的整份打回去,而页面都显示成功;
 * 「放松管控」又要求在**同一把锁内**比对改前值,所以读改写整段收进了那一个入口。
 */
export async function saveLotteryConfig(tenantId: string, patch: Partial<LotteryConfigShape>, lotteryCode = DEFAULT_CODE) {
  // 年界间隔校验(补充 PRD year-mapping-gap §3.2):只在本次带了年界时判,不合格整份不写。
  // 判定在纯层 `yearMappingsSaveCheck`(与建期闸三同一个间隔口径),这里只把结论变成业务错。
  const spans = yearMappingsSaveCheck(patch);
  if (!spans.ok) throw new LotteryError(spans.message);
  return updateLotteryConfigLocked(tenantId, async (cur) => normalizeConfig({ ...cur, ...patch }), lotteryCode);
}

// ── 期次 ─────────────────────────────────────────────────────────────────
/**
 * 建期(**一次一期**):落 **DRAFT(草稿)**,不开卖。映射 / 审核人数 / 赔率在建期时快照进期次
 * (售中改配置不影响本期,PRD F2)。赔率用租户默认模板**预填**,运营可改;必须显式
 * 「确认赔率并开盘」(publishDraw)才进入排队 / 开卖。
 *
 * ── 生肖年按 `drawDate` 解析(2026-09-12 T21)────────────────────────────────
 * 此前这里传的是 `closeAt`(**封盘时刻**)—— 系统里根本没有「这一期哪天开奖」这个事实,
 * 于是拿封盘时刻当开奖时刻猜。封盘与开奖跨春节的那一期(一年最多一期)整期的生肖、
 * 家野肖、**本命肖赔率**全错。现在由建期表单显式给出开奖日期。
 *
 * ⚠️ **`drawDate` 没有默认值,也不许在这里给它兜底**(PRD §3.2):给了默认值,
 * 「忘了传」就静默退回今天的近似(拿 `closeAt` 猜),而那正是本单要消灭的形态。
 * 读侧的 `drawDateOrFallback` 只服务**存量**行,新建路径不许依赖它。
 *
 * 闸:格式 · 不早于截止时间那一天(Q-2)· **漏配就拒建(判定见 `requireYearMapping`,这里不写档数)**。
 * 最后一条是核心护栏:今天的行为是静默退到「最早一年」、一年都没配则硬默认马年,零信号;
 * 而「漏配**下一年**」更隐蔽 —— 年映射只有起点没有终点,建 2028 的期会静默套 2027 那一套。
 *
 * 返回值挂了一个 `warnings` —— 「那一年配了映射但五行为空」(Q-3 = A)不拒建,但必须变成
 * 运营**看得见**的提示(接口原样透出、页面 `message.warning` 不自动消失、同批进审计),
 * 绝不能只在服务端 `console.warn`,那是静默失败的标准形态。
 */
export interface CreatedDraw extends LotteryDraw { warnings: string[] }

export async function createDraw(
  tenantId: string,
  args: { issue: string; drawDate: string; closeAt: Date; openAt?: Date | null; lotteryCode?: string },
): Promise<CreatedDraw> {
  const lotteryCode = args.lotteryCode ?? DEFAULT_CODE;
  const cfg = await loadLotteryConfig(tenantId, lotteryCode);
  // 排期自洽(开奖日 ≥ 截止那天 · 开盘 < 截止)与「修改期次」共用一份判定与话术(PRD 2026-09-24 §3.2)。
  const bad = checkDrawSchedule({ drawDate: args.drawDate, closeAt: args.closeAt, openAt: args.openAt ?? null });
  if (bad) throw new LotteryError(bad);
  // 按**本期开奖日期**解析生效的农历年映射,快照进期次;漏配该年 → 拒建。
  // 拒绝理由**由纯层产出**,建期表单显示的是同一句话 —— 各写各的话,运营会看到
  // 「页面说没配、提交后报另一套说法」,而他没法判断该信哪一个。
  const picked = requireYearMapping(cfg, args.drawDate);
  if (!picked.ok) throw new LotteryError(picked.message);
  const warnings: string[] = [];
  if (picked.wuxingFallback) {
    warnings.push(`${args.drawDate.slice(0, 4)} 年的映射没有填五行号码,本期已按系统默认五行快照 —— 请到「六合彩配置」页补齐后重建本期,否则「五行」玩法与展示用的是默认号码`);
  }
  const mappings: Mappings = { zodiacYear: picked.zodiacYear, wuxing: picked.wuxing };
  // 本命肖赔率跟本期生肖年走(T18):模板按基准年 `cfg.zodiacYear` 编,跨了春节的期把特肖 / 连肖
  // 本命肖那一档对调过来。之后的「本期赔率」编辑器、开盘、下注、结算读的都是这份快照。
  const drawPlays = swapBenmingOdds(cfg.plays, cfg.zodiacYear, picked.zodiacYear);
  try {
    const row = await prisma.lotteryDraw.create({
      data: {
        tenantId, lotteryCode, issue: args.issue, drawDate: args.drawDate,
        closeAt: args.closeAt, openAt: args.openAt ?? null,
        status: 'DRAFT', mappings: mappings as unknown as Prisma.InputJsonValue,
        plays: drawPlays as unknown as Prisma.InputJsonValue,
        reviewersRequired: cfg.reviewersRequired,
      },
    });
    return { ...row, warnings };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new LotteryError('期号已存在');
    throw e;
  }
}

/**
 * 改本期赔率。单选项上限落什么值见 `resolveDrawOptionCaps`:请求缺键沿用本期快照;
 * 存量在售期不在卖到一半时封顶。
 *
 * **写入走 `lotteryConfigStore.setDrawPlaysLocked`**(2026-09-19 T13c):状态判定与写入改成在
 * **期次行的 `FOR UPDATE` 锁内**完成(原来是「读一次 → 带状态条件 updateMany」的乐观写法),
 * 「放松管控」要在同一把锁内逐路径比对改前值。可改状态的清单搬去了纯层 `ODDS_EDITABLE_STATUSES`。
 */
export async function setDrawOdds(tenantId: string, drawId: string, plays: PlaysInput): Promise<void> {
  await setDrawPlaysLocked(tenantId, drawId, plays);
}

// 确认赔率并开盘:DRAFT/SCHEDULED → OPEN(当前无在售期)或 SCHEDULED(排队)。
// 三道闸:① 赔率/限额必须完整(validateDrawPlays);② 同一租户+彩种**同时只卖一期**(硬约束);
// ③ advisory lock 串行化,防两个运营同时开盘把两期都开出来。
export async function publishDraw(
  tenantId: string, drawId: string, adminId: string,
): Promise<{ status: 'OPEN' | 'SCHEDULED' }> {
  return prisma.$transaction(async (tx) => {
    const draw = await tx.lotteryDraw.findFirst({ where: { id: drawId, tenantId } });
    if (!draw) throw new LotteryError('期次不存在');
    if (draw.status !== 'DRAFT' && draw.status !== 'SCHEDULED') throw new LotteryError('仅草稿/待开盘的期次可开盘');

    const zodiacYear = (draw.mappings as { zodiacYear?: string } | null)?.zodiacYear ?? 'HORSE';
    const issues = validateDrawPlays(draw.plays as unknown as Record<string, PlayConfig>, zodiacYear);
    if (issues.length > 0) {
      throw new LotteryError(`本期赔率未配置完整,不能开盘:${issues.map((i) => `${i.play ? `${i.play} ` : ''}${i.message}`).join(';')}`);
    }

    // 同一 (租户, 彩种) 串行化:两个运营并发点开盘时,后者会看到前者已开的 OPEN 期。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lottery:${tenantId}:${draw.lotteryCode}`}, 0))`;
    const live = await tx.lotteryDraw.findFirst({
      where: { tenantId, lotteryCode: draw.lotteryCode, status: 'OPEN', id: { not: drawId } },
      select: { issue: true },
    });

    const now = new Date();
    // 截止时间已过 → 无论是否排队都拒绝开盘:过期期次既卖不了,排进 SCHEDULED 又因 openDueDraws 只开 closeAt>now 而永久卡死。
    if (draw.closeAt <= now) throw new LotteryError('截止时间已过,无法开盘');
    // 已有在售期,或还没到本期的开盘时间 → 进排队(SCHEDULED),由 lottery-tick 自动开盘。
    const queued = !!live || (draw.openAt !== null && draw.openAt > now);

    await tx.lotteryDraw.update({
      where: { id: drawId },
      data: {
        status: queued ? 'SCHEDULED' : 'OPEN',
        confirmedBy: adminId, confirmedAt: draw.confirmedAt ?? now,
      },
    });
    return { status: queued ? 'SCHEDULED' as const : 'OPEN' as const };
  });
}

/**
 * 修改期次(改排期,PRD 2026-09-24-lottery-draw-reschedule)。能改什么、改完变成什么状态、跨生肖年怎么办
 * 全在纯层 `planReschedule`;这里只取数、上锁、落库、写审计。
 *
 * - **与开盘同一把彩种锁**:已封盘期重开投注要判「同一彩种当前没有别的期次在卖」,与 `publishDraw` /
 *   `openDueDraws` 串行,否则两边各自以为没人在卖、同时开出两期。其余改法也拿这把锁,顺带串行化两个运营同时改同一期。
 * - **落库带状态条件**:到点封盘(`closeDueDraws`)不拿这把锁,判完到写入之间期次可能刚被封盘 ——
 *   状态变了就整次作废、让运营刷新重来,不按旧状态的规则写进去。
 * - 审计与改动**同事务**:写不进去就回滚。
 */
export interface RescheduleResult {
  issue: string;
  status: string;
  changed: RescheduleField[];
  reopen: boolean;
  backToDraft: boolean;
  warnings: string[];
}

export async function rescheduleDraw(
  tenantId: string, drawId: string, patch: ReschedulePatch, actorLabel: string,
): Promise<RescheduleResult> {
  const head = await prisma.lotteryDraw.findFirst({ where: { id: drawId, tenantId }, select: { lotteryCode: true } });
  if (!head) throw new LotteryError('期次不存在');
  const cfg = await loadLotteryConfig(tenantId, head.lotteryCode);
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lottery:${tenantId}:${head.lotteryCode}`}, 0))`;
      const draw = await tx.lotteryDraw.findFirst({ where: { id: drawId, tenantId } });
      if (!draw) throw new LotteryError('期次不存在');
      const status = draw.status as DrawStatus;
      const voidPending = await hasPendingVoidRequest(tenantId, drawId, tx);
      const gate = explainDrawAction(status, 'reschedule', { voidPending });
      if (gate) throw new LotteryError(gate);
      const now = new Date();
      const v = planReschedule({
        draw: {
          status, issue: draw.issue, openAt: draw.openAt, closeAt: draw.closeAt, drawDate: draw.drawDate,
          mappings: (draw.mappings ?? {}) as { zodiacYear?: string; wuxing?: Record<string, number[]> },
        },
        patch, now, voidPending,
        resolveMapping: (day) => requireYearMapping(cfg, day),
      });
      if (!v.ok) throw new LotteryError(v.message);

      if (v.reopen) {
        // 与开盘同一条判定:同一彩种同时只卖一期(PRD §3.2 第 5 条)。
        const live = await tx.lotteryDraw.findFirst({
          where: { tenantId, lotteryCode: draw.lotteryCode, status: 'OPEN', closeAt: { gt: now }, id: { not: drawId } },
          select: { issue: true },
        });
        if (live) throw new LotteryError(`第 ${live.issue} 期正在投注中,不能重开本期;可以只改开奖日期(不填截止时间)`);
      }

      const data: Prisma.LotteryDrawUpdateManyMutationInput = {
        issue: v.next.issue, drawDate: v.next.drawDate, closeAt: v.next.closeAt, openAt: v.next.openAt,
        status: v.status,
      };
      if (v.remap) {
        data.mappings = { zodiacYear: v.remap.zodiacYear, wuxing: v.remap.wuxing } as unknown as Prisma.InputJsonValue;
        // 本命肖赔率跟本期生肖年走(与建期同一个函数):旧年 → 新年对调;快照里没有旧年(远古存量)就不对调。
        if (v.remap.fromYear && v.remap.fromYear !== v.remap.zodiacYear) {
          data.plays = swapBenmingOdds(
            (draw.plays ?? {}) as unknown as Record<string, PlayConfig>, v.remap.fromYear, v.remap.zodiacYear,
          ) as unknown as Prisma.InputJsonValue;
        }
      }
      // 赔率跟着生肖年变了,「谁确认过赔率」不再成立 —— 清掉,开盘时由运营重新确认。
      if (v.backToDraft) { data.confirmedBy = null; data.confirmedAt = null; }

      const r = await tx.lotteryDraw.updateMany({ where: { id: drawId, tenantId, status: draw.status }, data });
      if (r.count === 0) throw new LotteryError('期次状态刚刚变化(可能已到点封盘),本次修改未执行 —— 请刷新后重试');

      const snap = (x: { issue: string; drawDate: string | null; closeAt: Date; openAt: Date | null }) => ({
        issue: x.issue, drawDate: x.drawDate, closeAt: x.closeAt.toISOString(), openAt: x.openAt?.toISOString() ?? null,
      });
      await writeAudit({
        tenantId, actorLabel, action: 'lottery.reschedule', targetType: 'lotteryDraw', targetId: drawId,
        metadata: {
          issue: draw.issue, changed: v.changed, before: snap(draw), after: snap(v.next),
          statusBefore: draw.status, statusAfter: v.status, reopen: v.reopen, backToDraft: v.backToDraft,
          ...(v.remap ? { zodiacYearBefore: v.remap.fromYear, zodiacYearAfter: v.remap.zodiacYear } : {}),
        },
        tx,
      });
      return {
        issue: v.next.issue, status: v.status, changed: v.changed,
        reopen: v.reopen, backToDraft: v.backToDraft, warnings: v.warnings,
      };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new LotteryError('期号已存在');
    throw e;
  }
}

// 收敛「同时只卖一期」:多期在售时只留最早截止的那期,其余**无注单**的退回排队。
// 需要这个是因为硬约束只在开盘时生效——本次改动之前建的期次都是直接 OPEN 的,可能有好几期并存。
// 有注单的期不动(玩家已下注,悄悄下架它才是真的坑),只上报数量,由运营决定封盘还是作废。
export async function enforceSingleOpen(tenantId: string, lotteryCode = DEFAULT_CODE, now = new Date()): Promise<number> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lottery:${tenantId}:${lotteryCode}`}, 0))`;
    const opens = await tx.lotteryDraw.findMany({
      where: { tenantId, lotteryCode, status: 'OPEN', closeAt: { gt: now } },
      orderBy: { closeAt: 'asc' }, select: { id: true },
    });
    if (opens.length <= 1) return 0;
    let demoted = 0;
    for (const d of opens.slice(1)) {
      const bets = await tx.lotteryBet.count({ where: { tenantId, drawId: d.id } });
      if (bets > 0) continue;
      await tx.lotteryDraw.update({ where: { id: d.id }, data: { status: 'SCHEDULED' } });
      demoted++;
    }
    return demoted;
  });
}

// 「该开的排队期」口径只有一份:自动开盘取它,玩家页「下一期」也先取它 —— 各写一遍的话,
// 玩家页预告的下一期与实际开出来的会是两期。
const dueScheduledWhere = (tenantId: string, lotteryCode: string, now: Date) => ({
  tenantId, lotteryCode, status: 'SCHEDULED' as const, closeAt: { gt: now },
  OR: [{ openAt: null }, { openAt: { lte: now } }],
});
const DUE_SCHEDULED_ORDER = [{ openAt: 'asc' as const }, { closeAt: 'asc' as const }];

// 排队自动开盘:当前无在售期时,把最早该开的一期 SCHEDULED 开盘(openAt 到点优先,其次按 closeAt)。
// 由 lottery-tick 每分钟调用;后台读列表时也调一次,不依赖 worker 常驻。
export async function openDueDraws(tenantId: string, lotteryCode = DEFAULT_CODE, now = new Date()): Promise<number> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lottery:${tenantId}:${lotteryCode}`}, 0))`;
    const live = await tx.lotteryDraw.count({ where: { tenantId, lotteryCode, status: 'OPEN', closeAt: { gt: now } } });
    if (live > 0) return 0;
    const next = await tx.lotteryDraw.findFirst({
      where: dueScheduledWhere(tenantId, lotteryCode, now),
      orderBy: DUE_SCHEDULED_ORDER,
      select: { id: true },
    });
    if (!next) return 0;
    await tx.lotteryDraw.update({ where: { id: next.id }, data: { status: 'OPEN' } });
    return 1;
  });
}

// 玩家页的「下一期」(2026-09-17 PO 定):已确认赔率、排队等开盘的那一期。
// 先取「已经该开」的(与 openDueDraws 同一口径,下一轮定时任务开的就是它),没有再取开盘时间最早的。
// **草稿期不算**(DRAFT 对玩家不可见、赔率也没定,PO 5A)—— 只有草稿时玩家页按「暂无下期」显示。
export async function nextScheduledDraw(tenantId: string, lotteryCode = DEFAULT_CODE, now = new Date()): Promise<LotteryDraw | null> {
  const due = await prisma.lotteryDraw.findFirst({
    where: dueScheduledWhere(tenantId, lotteryCode, now),
    orderBy: DUE_SCHEDULED_ORDER,
  });
  if (due) return due;
  return prisma.lotteryDraw.findFirst({
    where: { tenantId, lotteryCode, status: 'SCHEDULED', closeAt: { gt: now }, openAt: { gt: now } },
    orderBy: DUE_SCHEDULED_ORDER,
  });
}

// ── 后台期次列表的三个读口(2026-09-13 战役「六合彩修复」T09)────────────────────
// 原来只有一个 `listDraws`:按创建时间倒序截最近 N 期(接口给 100)。开张一年多的租户,
// 第 101 期以后在期次页、冲正入口、开奖管理待办表、注单页期号下拉里**同时消失**。
// 现在三个消费方各取各的,**没有一个读口会把期次截到固定条数**(`test/lotteryDrawList.test.ts` 钉着)。
// 排序一律加 `id` 兜底:同一时刻建的几期只按创建时间排的话,会在两页之间重复或丢失。

/** 期次管理的一页。只有「页」、没有「上限」:翻到最后一页就是最早那一期。 */
export async function listDrawsPage(
  tenantId: string, page: { skip: number; take: number }, lotteryCode = DEFAULT_CODE, opts: { hideVoided?: boolean } = {},
) {
  // 「隐藏已作废」只是筛选(PO 2026-09-24 选它替代物理删除):数据不删,总数与这一页用同一个条件。
  const hide = opts.hideVoided ? { status: { not: 'VOIDED' as const } } : {};
  const [rows, total] = await Promise.all([
    prisma.lotteryDraw.findMany({
      where: { tenantId, lotteryCode, ...hide },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: page.skip, take: page.take,
    }),
    prisma.lotteryDraw.count({ where: { tenantId, lotteryCode, ...hide } }),
  ]);
  return { rows, total };
}

/**
 * 开奖管理的待办:待录号 / 待审核 / 结算中的**全部**期次,不分页。
 * 漏一期 = 那一期永远没人录号;数量天然有界(同一时刻只卖一期,录完审完就离开这张表)。
 */
export async function listReviewQueueDraws(tenantId: string, lotteryCode = DEFAULT_CODE) {
  return prisma.lotteryDraw.findMany({
    where: { tenantId, lotteryCode, status: { in: [...REVIEW_QUEUE_STATUSES] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

/**
 * 注单页「期号」下拉的搜索。**不给全量**(后台规范:要整份数据的消费方必须显式说)——
 * 空词给最新几期,输入就按期号模糊搜;**打全期号的那一期一定在结果里**(精确命中排第一),
 * 所以最早那一期也选得到,不会被搜索结果的条数挤掉。`total` 是匹配总数,页面据此提示「还有更多」。
 */
export async function searchDrawIssues(tenantId: string, q: string, lotteryCode = DEFAULT_CODE) {
  const contains = q ? { issue: { contains: q, mode: 'insensitive' as const } } : {};
  const [exact, hits, total] = await Promise.all([
    // 同一期号可能有「在用那一期 + 开盘前作废让出期号的几期」(issueSlot ≥ 1),精确命中优先给在用那一期。
    q ? prisma.lotteryDraw.findFirst({ where: { tenantId, lotteryCode, issue: q }, orderBy: { issueSlot: 'asc' }, select: { id: true, issue: true } }) : Promise.resolve(null),
    prisma.lotteryDraw.findMany({
      where: { tenantId, lotteryCode, ...contains },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: DRAW_ISSUE_SEARCH_LIMIT, select: { id: true, issue: true },
    }),
    prisma.lotteryDraw.count({ where: { tenantId, lotteryCode, ...contains } }),
  ]);
  return { issues: mergeIssueHits(exact, hits), total };
}

// 玩家端当前展示期:优先「可投注」(OPEN 且未到截止,取最早封盘的);
// 没有可投注期时,退而展示最近的**未结算期次**(已封盘/待开奖)——让玩家仍能看到本期期号与**本期赔率**,
// 只是不能下注(投注在服务层按 OPEN&&未到截止复检拒绝)。全部结算完才返回 null(暂无期次)。
export async function currentDraw(tenantId: string, lotteryCode = DEFAULT_CODE): Promise<LotteryDraw | null> {
  const now = new Date();
  const open = await prisma.lotteryDraw.findFirst({
    where: { tenantId, lotteryCode, status: 'OPEN', closeAt: { gt: now } },
    orderBy: { closeAt: 'asc' },
  });
  if (open) return open;
  return prisma.lotteryDraw.findFirst({
    where: { tenantId, lotteryCode, status: { in: ['OPEN', 'CLOSED', 'ENTERED', 'SETTLING'] } },
    orderBy: { closeAt: 'desc' },
  });
}

// 到点封盘(OPEN→CLOSED)。调度器 lottery-tick 会跑,但它挂在扫链 worker 的 tick 上——
// worker 没起时期次会卡在「投注中」。后台读列表时也调一次,保证页面状态自愈、不依赖 worker。
export async function closeDueDraws(tenantId: string, now = new Date()): Promise<number> {
  const r = await prisma.lotteryDraw.updateMany({
    where: { tenantId, status: 'OPEN', closeAt: { lte: now } },
    data: { status: 'CLOSED' },
  });
  return r.count;
}

// 运营手动封盘(不等到点/不等 worker)。
export async function closeDrawNow(tenantId: string, drawId: string): Promise<void> {
  const r = await prisma.lotteryDraw.updateMany({
    where: { id: drawId, tenantId, status: 'OPEN' },
    data: { status: 'CLOSED', closeAt: new Date() },
  });
  if (r.count === 0) throw new LotteryError('该期不在投注中,无法封盘');
}

// 玩家端:最近已开奖期(近期开奖展示)。
// **按开奖日期倒序**(2026-09-12 T21),同一天多期时按 `settledAt` 次级排序 ——
// T15 要把导入历史与真实期次合并成一个列表,**合并的键必须是同一个**;按结算时刻排的话
// 补结的一期会插到错的位置,而两边代码单看都对。
// `nulls: 'last'` 是过渡期的事:回填前的存量行 drawDate 为 null,Postgres 的 DESC 默认
// NULLS FIRST 会把它们顶到最前面(玩家第一眼看到的是最老的几期)。
export async function recentSettled(tenantId: string, lotteryCode = DEFAULT_CODE, limit = 10) {
  return prisma.lotteryDraw.findMany({
    where: { tenantId, lotteryCode, status: 'SETTLED' },
    orderBy: [{ drawDate: { sort: 'desc', nulls: 'last' } }, { settledAt: 'desc' }], take: limit,
  });
}

// 玩家端「上一期待开奖」判定:存在已封盘但尚未结算的期次(CLOSED/ENTERED/SETTLING)且非当前展示期,
// 说明上一期正在开奖中——「上期结果」位置应显示「待开奖」,而不是更早那期的号码。
// excludeId 排除当前展示期(无 OPEN 期时 currentDraw 会退回展示这个待开奖期,它是「本期」不是「上期」)。
export async function pendingResultDraw(tenantId: string, lotteryCode = DEFAULT_CODE, excludeId?: string) {
  return prisma.lotteryDraw.findFirst({
    where: {
      tenantId, lotteryCode,
      status: { in: ['CLOSED', 'ENTERED', 'SETTLING'] },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    orderBy: { closeAt: 'desc' },
    select: { issue: true },
  });
}

// ── 投注 ─────────────────────────────────────────────────────────────────
// entries 已由 API 展开为具体选项(复式在 API 用 rules.expand* 展开)。服务统一:快照赔率+校验限额+一条 BET 扣总额+批量落注单。
export async function placeBets(args: {
  tenantId: string; userId: string; drawId: string; play: string;
  entries: Array<{ option: string; amountCents: bigint }>;
  lotteryCode?: string;
}): Promise<{ groupId: string; count: number; totalCents: bigint }> {
  const lotteryCode = args.lotteryCode ?? DEFAULT_CODE;
  if (!PLAY_BY_CODE.has(args.play)) throw new LotteryError('未知玩法');
  if (args.entries.length === 0) throw new LotteryError('未选择投注项');

  // 租户停用闸(批五方案 B):停用只关下注;撤单/退款/结算派彩不设闸(那些是还钱)。
  await assertTenantOperationalFresh(args.tenantId);
  const cfg = await loadLotteryConfig(args.tenantId, lotteryCode);
  if (!cfg.enabled) throw new LotteryError('彩种未开放');
  // 赔率/限额/开关读**本期快照**(建期冻结);旧期(无快照)回退租户当前配置。
  const drawRow = await prisma.lotteryDraw.findFirst({ where: { id: args.drawId, tenantId: args.tenantId }, select: { plays: true } });
  if (!drawRow) throw new LotteryError('期次不存在');
  const drawPlays = drawRow.plays && Object.keys(drawRow.plays).length > 0
    ? (drawRow.plays as unknown as typeof cfg.plays) : cfg.plays;
  const rcfg = { ...cfg, plays: drawPlays };
  if (!playEnabled(rcfg, args.play)) throw new LotteryError('该玩法未开放');
  const { minCents, maxCents } = playLimits(rcfg, args.play);

  // 预校验 + 赔率快照(纯计算,事务外),减少事务内工作量。
  const prepared = args.entries.map((e) => {
    if (e.amountCents < minCents) throw new LotteryError(`单注不低于 ${Number(minCents) / 100}`);
    if (maxCents > 0n && e.amountCents > maxCents) throw new LotteryError(`单注不高于 ${Number(maxCents) / 100}`);
    const snap = oddsSnapshotForBet(rcfg, args.play, e.option);
    if (snap.oddsMilli <= 0) throw new LotteryError('赔率未配置');
    // 三中二:中三档(odds3)也须已配,否则命中中三会派 0(F4)。仅 3OF2 的 detail 含 odds3。
    if ('odds3' in snap.detail && Number(snap.detail.odds3) <= 0) throw new LotteryError('赔率未配置(中三)');
    return { option: e.option, amountCents: e.amountCents, oddsMilli: snap.oddsMilli, detail: snap.detail };
  });
  const total = prepared.reduce((s, p) => s + p.amountCents, 0n);
  if (total <= 0n) throw new LotteryError('投注金额必须大于 0');

  const groupId = crypto.randomUUID();
  // 注单号的日期段按租户时区切(D-102)。事务外取,带缓存。
  const tzOffsetMin = await reportTzOf(args.tenantId);
  try {
    await withTxRetry(() => prisma.$transaction(async (tx) => {
      const draw = await tx.lotteryDraw.findFirst({ where: { id: args.drawId, tenantId: args.tenantId } });
      if (!draw) throw new LotteryError('期次不存在');
      if (draw.status !== 'OPEN' || draw.closeAt <= new Date()) throw new LotteryError('该期已封盘');
      await assertUserActive(tx, args.userId);
      // 资金保护态:挂着的玩家不许下注(2026-09-19 PO 定,理由同 `games/engine.ts#playGame` 那一道)。
      if (await fundsHoldOf(tx, args.userId)) throw new BetGateError(FUNDS_HOLD_PLAYER_MESSAGE);

      // 单选项接单上限(庄家单边敞口封顶):每 (期,玩法,选项) 已接受注额(有效注,`lotteryValidBet`)+ 本次 ≤ maxOptionCents。
      // 用本期快照的 maxOptionCents(建期冻结,0=不限)。
      const maxOptionCents = BigInt(Math.max(0, Math.floor(Number(rcfg.plays[args.play]?.maxOptionCents ?? 0))));
      if (maxOptionCents > 0n) {
        // 先取 (期,玩法) 事务级互斥锁,再读累计:否则 groupBy 读到的是并发插入前的旧值(幻读),
        // 多个并发请求会各自 pass 校验、合计击穿上限(READ COMMITTED)。锁按 (期,玩法) 串行化,
        // 持有至提交,覆盖到下方 createMany——与建期/结算/作废/单期唯一开盘同一套 advisory 锁纪律。
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lottery-bet:${args.drawId}:${args.play}`}, 0))`;
        const opts = prepared.map((p) => p.option);
        const agg = await tx.lotteryBet.groupBy({
          by: ['option'],
          where: { tenantId: args.tenantId, drawId: args.drawId, play: args.play, option: { in: opts }, ...validLotteryBetWhere() },
          _sum: { amountCents: true },
        });
        const already = new Map(agg.map((a) => [a.option, a._sum.amountCents ?? 0n]));
        for (const p of prepared) {
          if ((already.get(p.option) ?? 0n) + p.amountCents > maxOptionCents) {
            throw new LotteryError(`「${p.option}」本期接单已达上限($${Number(maxOptionCents) / 100})`);
          }
        }
      }

      const userAcc = await getOrCreateAccount(tx, { tenantId: args.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: args.userId });
      const houseAcc = await getOrCreateAccount(tx, { tenantId: args.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
      await postJournal(tx, {
        tenantId: args.tenantId, type: 'BET', reference: `lottery:${args.drawId}:${groupId}`,
        // 六合彩这几处的 reference 本身就带用途前缀且逐事件唯一,锚沿用它,不另发明一套。
        idempotencyKey: `lottery:${args.drawId}:${groupId}`,
        metadata: { reason: 'lottery_bet', game: lotteryCode, play: args.play, drawId: args.drawId, groupId },
        postings: [{ account: userAcc, amount: -total }, { account: houseAcc, amount: total }],
      });
      await tx.lotteryBet.createMany({
        data: prepared.map((p) => ({
          tenantId: args.tenantId, userId: args.userId, drawId: args.drawId, lotteryCode,
          play: args.play, option: p.option, detail: p.detail as Prisma.InputJsonValue,
          oddsMilli: p.oddsMilli, currency: ACCOUNT_CURRENCY, amountCents: p.amountCents, groupId,
        })),
      });
      // 注单号(D-107):一次提交一个号,同组各注共享,锚 = groupId。与扣款同事务,发不出号整笔回滚。
      // 锚规则只在 lotteryAnchorKey 一处(D-129):回填与按注查号用的是同一个函数。
      await ensureRoundNo(tx, {
        tenantId: args.tenantId, source: 'LOTTERY', anchorKey: lotteryAnchorKey({ groupId }),
        userId: args.userId, at: new Date(), tzOffsetMin,
      });
    }));
  } catch (e) {
    if (e instanceof InsufficientFundsError) throw new LotteryError('余额不足');
    if (e instanceof BetGateError) throw new LotteryError(e.message);
    // 发号连撞(D-109 / D-123):整笔已回滚,给玩家一句看得懂、可重试的话 —— 不是 500。
    if (e instanceof RoundNoExhaustedError) throw new LotteryError('下注失败,请重试');
    throw e;
  }
  return { groupId, count: prepared.length, totalCents: total };
}

// 撤单:封盘前全额退款。打码/返水/XP 结算时才计,撤单无需回滚(PRD §3.3)。
export async function cancelBet(tenantId: string, userId: string, betId: string): Promise<{ refundCents: bigint }> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; amountCents: bigint; drawId: string }>>`
      SELECT "id","amountCents","drawId" FROM "LotteryBet"
      WHERE "id"=${betId} AND "tenantId"=${tenantId} AND "userId"=${userId} AND "status"='PENDING' FOR UPDATE`;
    if (rows.length === 0) throw new LotteryError('该注单不可撤单');
    const bet = rows[0];
    const draw = await tx.lotteryDraw.findFirst({ where: { id: bet.drawId, tenantId } });
    // 「能不能撤」只有一份判定(T10):玩家接口的撤单按钮调的是同一个函数,两边不会再一宽一窄。
    if (!draw || !canCancelLotteryBet({ betStatus: 'PENDING', drawStatus: draw.status, closeAt: draw.closeAt }, new Date())) {
      throw new LotteryError('该期已封盘,无法撤单');
    }

    const userAcc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId });
    const houseAcc = await getOrCreateAccount(tx, { tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
    await postJournal(tx, {
      tenantId, type: 'PAYOUT', reference: `lottery-cancel:${betId}`,
      idempotencyKey: `lottery-cancel:${betId}`,
      metadata: { reason: 'lottery_cancel', betId, drawId: bet.drawId },
      postings: [{ account: houseAcc, amount: -bet.amountCents }, { account: userAcc, amount: bet.amountCents }],
    });
    await tx.lotteryBet.update({ where: { id: betId }, data: { status: 'CANCELED', settledAt: new Date() } });
    return { refundCents: bet.amountCents };
  });
}

// ── 录入 / 审核 / 结算 ────────────────────────────────────────────────────
export async function enterDraw(
  tenantId: string, adminId: string, drawId: string, args: { normals: number[]; special: number },
): Promise<void> {
  const nums = [...args.normals, args.special];
  if (args.normals.length !== 6) throw new LotteryError('需录入 6 个正码');
  if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > 49)) throw new LotteryError('号码须在 01-49');
  if (new Set(nums).size !== 7) throw new LotteryError('7 个号码不可重复');

  const res = await prisma.lotteryDraw.updateMany({
    where: { id: drawId, tenantId, status: 'CLOSED' },
    data: {
      drawNumbers: args.normals, specialNumber: args.special,
      enteredBy: adminId, enteredAt: new Date(), reviewedBy: [], status: 'ENTERED',
    },
  });
  if (res.count === 0) throw new LotteryError('期次不可录入(需已封盘且未录入)');
}

// 结算预览:不落库,给审核人看各玩法中奖注数与派彩总额。
export async function previewSettlement(tenantId: string, drawId: string) {
  const draw = await prisma.lotteryDraw.findFirst({ where: { id: drawId, tenantId } });
  if (!draw || draw.specialNumber == null) throw new LotteryError('尚未录入开奖号码');
  const result: DrawResult = { normals: draw.drawNumbers, special: draw.specialNumber };
  const m = draw.mappings as unknown as Mappings;
  const bets = await prisma.lotteryBet.findMany({ where: { tenantId, drawId, status: 'PENDING' } });
  const byPlay = new Map<string, { won: number; drawn: number; lost: number; payoutCents: bigint }>();
  let totalPayout = 0n;
  // 投注合计**在同一次遍历里算**(注单已经读出来了,不多查一次)。加它的理由不在预览页,
  // 在作废审计:「如果照常结算,庄家本期盈亏」= 投注合计 − 应派彩合计,少了前一半就算不出来。
  let totalBet = 0n;
  for (const b of bets) {
    const { outcome, oddsMilli } = judgeBet({ play: b.play, option: b.option, detail: b.detail as Record<string, unknown>, oddsMilli: b.oddsMilli }, result, m);
    const payout = outcome === 'WON' ? (b.amountCents * BigInt(oddsMilli)) / 1000n : outcome === 'DRAWN' ? b.amountCents : 0n;
    totalPayout += payout;
    totalBet += b.amountCents;
    const g = byPlay.get(b.play) ?? { won: 0, drawn: 0, lost: 0, payoutCents: 0n };
    if (outcome === 'WON') g.won++; else if (outcome === 'DRAWN') g.drawn++; else g.lost++;
    g.payoutCents += payout;
    byPlay.set(b.play, g);
  }
  return {
    pendingBets: bets.length,
    totalBetCents: totalBet,
    totalPayoutCents: totalPayout,
    perPlay: Array.from(byPlay.entries()).map(([play, g]) => ({ play, ...g })),
    numbers: { normals: draw.drawNumbers, special: draw.specialNumber },
  };
}

// 审核:锁期次行复检,审核人≠录入人且不重复计。达标则原子翻转 SETTLING(PRD F4)。
//
// ⚠️ **达标那一下只置「结算中」,不在这条请求里结算**(2026-09-11 战役「六合彩修复」T03,
// PRD §3.5 A5 · PO 定 Q-A3 = A)。原来这里跟着 `await settleDraw(...)`,而 `settleDraw` 要
// 分批事务逐(用户 × 玩法)派彩、回写汇总、发中奖信 —— 期次大的时候这条 HTTP 请求挂很久,
// 运营看到的是转圈或超时,**而期次其实已经进了 SETTLING 并被 `lottery-tick` 接着跑完了**。
// 「点了报错但其实办成了」是最容易让运营重复操作的形态。
//
// 续跑那条路本来就在(`runLotteryTick` 的结算阶段,原是崩溃恢复用;T05 起按批轮询),现在它是
// **唯一的结算入口** —— 延迟口径:通常一分钟内、最慢约两分钟(tick 每 60 秒一轮)。
// **不许**在这里加 `void settleDraw(...)` / `.then(` / `setTimeout` 这类不 await 的写法把它"补"回来:
// 那是又开一条并发路径(PRD §3.5「不新增任何并发路径」),而 `finalizeDraw` 的 SETTLING→SETTLED
// 原子抢占虽然挡得住双付,抢占落败那一侧的返水/告警判定会白跑一整轮。
// 守卫 `test/lotterySettleDeferred.test.ts` ① 钉着这个函数体内不许出现 `settleDraw`。
//
// 返回值的 `settling` 是**改过名的**(原来叫 `settled`):这一下之后期次是「结算中」而不是
// 「已结算」,留着旧名字会让接口与页面照着旧语义说话(页面原来提示「审核通过,已结算」)。
// 改名而不是留着旧字段,是为了让漏改的消费方**编译不过**,而不是静默拿到 false(纪律 ③)。
export async function reviewDraw(
  tenantId: string, adminId: string, drawId: string,
): Promise<{ approvals: number; required: number; settling: boolean }> {
  const outcome = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; status: string; enteredBy: string | null; reviewedBy: string[]; reviewersRequired: number }>>`
      SELECT "id","status","enteredBy","reviewedBy","reviewersRequired" FROM "LotteryDraw"
      WHERE "id"=${drawId} AND "tenantId"=${tenantId} FOR UPDATE`;
    if (rows.length === 0) throw new LotteryError('期次不存在');
    const d = rows[0];
    if (d.status !== 'ENTERED') throw new LotteryError('期次不在待审核状态');
    // **挂起期间禁审核**(T02):一边申请作废一边结算,两个动作的意图互相矛盾。
    // 判据走那张表,不在这里另写一份 if —— 页面的按钮置灰读的是同一个函数。
    // ⚠️ 2026-09-20(T15):「挂没挂着申请」的来源从 `LotteryDraw.voidRequestedBy` 那一列
    // 换成了**未结的 `lottery.void` 审批单**(作废已并入通用审批引擎),读侧只有 `lotteryVoidRequests` 一份。
    const gate = explainDrawAction(d.status as DrawStatus, 'review', {
      voidPending: await hasPendingVoidRequest(tenantId, drawId, tx),
    });
    if (gate) throw new LotteryError(gate);
    if (d.enteredBy === adminId) throw new LotteryError('录入人不能审核本期');
    if (d.reviewedBy.includes(adminId)) throw new LotteryError('您已审核过本期');
    const reviewedBy = [...d.reviewedBy, adminId];
    const enough = reviewedBy.length >= d.reviewersRequired;
    await tx.lotteryDraw.update({
      where: { id: drawId },
      data: { reviewedBy, ...(enough ? { status: 'SETTLING' } : {}) },
    });
    return { approvals: reviewedBy.length, required: d.reviewersRequired, settling: enough };
  });
  return outcome;
}

// 驳回:清空号码与审核记录,回 CLOSED 可重录(PRD F4)。
export async function rejectDraw(tenantId: string, adminId: string, drawId: string): Promise<void> {
  const res = await prisma.lotteryDraw.updateMany({
    where: { id: drawId, tenantId, status: 'ENTERED' },
    data: { status: 'CLOSED', drawNumbers: [], specialNumber: null, enteredBy: null, enteredAt: null, reviewedBy: [] },
  });
  if (res.count === 0) throw new LotteryError('期次不在待审核状态');
}

// 结算:以「无 PENDING」为终止判据分批处理(收进封盘窗口迟到注单,PRD F3)。
// 每批事务内:advisory lock 串行化 → 逐注判定+状态抢占+账本+打码+XP → 事件。全部完成置 SETTLED。
// `venueTally`:场馆归属查库失败的计数器(T04)。**由调用方传进来**,不是做成返回值 ——
// 结算中途抛错时返回值拿不到,而那之前已经按 100% 计入的那几笔同样需要被数到。
// `lottery-tick` 整轮共用一个,摊进 summary;不传就只是不被数(脚本 / 旧调用方)。
//
// `opts`(T05 · PRD 2026-09-17 §3.4):
//   · `maxBatches` —— 本次最多结几批(非空批)。**不传 = 跑到结完**(脚本与 E2E 的既有调用行为不变)。
//     结满 `maxBatches` 批就返回,**不再多查一次「是不是已经空了」**:那一期若恰好结完最后一批,就停在
//     「待结为 0、还没标已开奖」,由下一次调用(或本轮轮询里紧接着的那次)收尾。
//     **截止判断不放在这里**,放在 `runLotteryTick` 的分配循环里 —— 这里只认「几批」。
//   · `round` —— 本轮固定开销(租户、打码配置、场馆归属)的缓存,`runLotteryTick` 整轮共用一份,
//     全部按租户分开存(见 `SettleRoundCache`)。不传 = 本次调用自己的一份(与原来逐调用解析等价)。
// 返回:`settled` 本次结的注数 · `batches` 批数 · `drained` 是否确认已无待结注单(于是去收尾了)·
// `finalized` 是否赢得收尾抢占 · `settledAt` 本次写进注单的结算时刻(轮询排序与滞留判据读它)。
export async function settleDraw(
  tenantId: string, drawId: string, venueTally: VenueResolveTally = venueResolveTally(),
  opts: { maxBatches?: number; round?: SettleRoundCache } = {},
): Promise<{ settled: number; batches: number; drained: boolean; finalized: boolean; settledAt: Date }> {
  const draw = await prisma.lotteryDraw.findFirst({ where: { id: drawId, tenantId } });
  if (!draw || draw.specialNumber == null) throw new LotteryError('尚未录入开奖号码');
  if (draw.status !== 'SETTLING' && draw.status !== 'SETTLED') throw new LotteryError('期次不在结算状态');
  const round = opts.round ?? settleRoundCache();
  let tenantCtx = round.tenants.get(tenantId);
  if (!tenantCtx) {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } }); // xpForBet 读 gamePlane 配置
    // 租户**当前**的打码配置(2026-09-09 起实时,不再读那笔奖金发放时冻结的快照)。
    // **整轮结算解析一次,在所有事务之外**:`recordWagering` 除奖金行外不发任何查询
    // (PRD `2026-09-09-wagering-live-config` §3.3e),而结算是分批事务、一批里逐
    // (用户 × 玩法) 推进 —— 放进去就是逐笔白发查询,且一次抖动带塌整批结算。
    // `tenant` 为 null → `undefined` = 「配置取不到」那一档(100% + 一条 warn),**不是空快照**。
    // T05 起「整轮」= 整个 `lottery-tick` 轮次:按租户存进 `round`,同一租户的后续调用直接复用。
    const wagerConfig = liveWagerConfig(tenant);
    tenantCtx = { tenant, wagerConfig };
    round.tenants.set(tenantId, tenantCtx);
  }
  const { tenant, wagerConfig } = tenantCtx;
  const result: DrawResult = { normals: draw.drawNumbers, special: draw.specialNumber };
  const m = draw.mappings as unknown as Mappings;
  const now = new Date();
  let settled = 0;
  let batches = 0;
  let drained = false;
  // 场馆归属**按游戏码缓存,整轮共用一份**(PRD §3.8 D-7 ②)。
  // 归属只由(租户, 游戏码, kind)决定、**与用户无关**,而下面那两层循环是
  // 「分批 × 每批逐(用户 × 玩法)」—— 在里面查库就是一笔一笔白发查询,整期结算会被拖垮。
  // 键是 `gameCodeFor` 出来的**玩法计量码**(`hk6:tema`),归并成彩种码由 `venueOf` 内部做。
  // T05 起「整轮」= 整个 `lottery-tick` 轮次,一轮里有多个租户:这一份取自 `round.venues` 里**本租户那一格**,
  // 所以键里只有码也不会串 —— 一次调用只有一个租户,租户那一维由外层那一格承担。
  let venueByCode = round.venues.get(tenantId);
  if (!venueByCode) { venueByCode = new Map(); round.venues.set(tenantId, venueByCode); }

  for (let guard = 0; guard < 100_000; guard++) {
    if (opts.maxBatches !== undefined && batches >= opts.maxBatches) break;
    const done = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lottery-settle:${drawId}`}, 0))`;
      const batch = await tx.lotteryBet.findMany({
        where: { tenantId, drawId, status: 'PENDING' }, take: SETTLE_BATCH, orderBy: { id: 'asc' },
      });
      batch.splice(settleBatch); // 测试注入口;生产 = SETTLE_BATCH,空操作。见 _setSettleBatchForTest
      if (batch.length === 0) return true;

      const houseAcc = await getOrCreateAccount(tx, { tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
      // ── 判定(纯计算,逐注)→ 一条语句抢占 → 只对抢到的注单汇总(T04 · PRD 2026-09-17 §3.3)──
      // 原来是逐注 `updateMany({ where: { id, status: 'PENDING' } })` + 改到 0 行就 continue,每注一次往返;
      // 现在整批一条 UPDATE … FROM unnest(…) … RETURNING id。**等价性靠两点**:
      //   ① WHERE 仍是「只改仍是待结算的行」(`status = 'PENDING'`)—— 被别的调用(tick 的另一轮 / 人工重跑)
      //     已经改掉的注单不在 RETURNING 里,于是不入账、不打码、不发事件(= 原来的 `count === 0 continue`);
      //   ② 汇总与锚只由 `aggregateSettledBatch` 算,**遍历取批顺序、RETURNING 只当集合用** ——
      //     四段式幂等键的第四段(锚)= 本批实际改到的该玩家注单里取批顺序最靠前的那张,
      //     逐字等于原来「按 id 升序遍历、首次遇到即为锚」。为什么不能用 RETURNING 的顺序、
      //     也不能在 JS 里比字符串求最小,见 `lotterySettleBatchSpec.ts` 文件头。
      // 锚仍然必须跟批次绑定(2026-09-15 那条修复):一个玩家一次下注超过 SETTLE_BATCH(300) 注、
      // 且跨批次都有中奖 / 和局时,只按 (drawId, userId) 的键第二批一定撞唯一约束,期次永久卡在结算中。
      const judged: JudgedLotteryBet[] = batch.map((b) => {
        const { outcome, oddsMilli } = judgeBet(
          { play: b.play, option: b.option, detail: b.detail as Record<string, unknown>, oddsMilli: b.oddsMilli }, result, m,
        );
        return {
          id: b.id, userId: b.userId, play: b.play, option: b.option, amountCents: b.amountCents,
          outcome, oddsMilli, payoutCents: lotteryPayoutOf(b.amountCents, outcome, oddsMilli),
        };
      });
      await settleBatchProbe?.afterFetch?.(batch.map((b) => b.id));
      // 金额以十进制字符串进 SQL、在库里 `::bigint` 转型(绝不经 Number)。
      // `settledAt` 同样以 ISO 串进 SQL、在库里按 UTC 落成无时区时间戳:**不许直接传 Date** ——
      // 裸 Date 参数怎么落进 timestamp(3) 列取决于库的会话时区:先例 `profileRefresh.ts` 实测差出过 +8h;
      // 本机 betting_test 会话时区是 UTC,裸 Date 恰好也对(T04 证伪 F7 实测)—— 所以显式按 UTC 转型,
      // 不把正确性押在库的会话时区上。同一次调用里它与 `finalizeDraw` 经 Prisma 写进期次的 `settledAt: now` 逐毫秒相等 ——
      // 报表按 settledAt 归期、T05 的「最近进展」也读它,`scripts/e2e-lottery.ts` 钉着两者相等(那几期都是一次调用结完)。
      // ⚠️ T05 起一期可以分几轮结完(`maxBatches`):每次调用各取自己的 `now`,于是**跨轮结完的期次,注单的 settledAt
      // 是各自那一批的时刻**,期次的 settledAt 是收尾那一次的时刻,两者不再相等。按注单 settledAt 归日的消费方
      // (返水日结、VIP 周期经验、亏损返现、结算口径第三源)按每注自己的时刻归,钱不重不漏;跨租户日界时同一期会落在两天。
      const upd = settleUpdateParams(judged);
      const settledAtUtc = now.toISOString();
      const updated = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "LotteryBet" AS b
        SET "status" = v.status::"LotteryBetStatus", "payoutCents" = v.payout,
            "settledAt" = (${settledAtUtc}::timestamptz AT TIME ZONE 'UTC')
        FROM unnest(${upd.ids}::text[], ${upd.statuses}::text[], ${upd.payouts}::bigint[]) AS v(id, status, payout)
        WHERE b."id" = v.id AND b."tenantId" = ${tenantId} AND b."drawId" = ${drawId} AND b."status" = 'PENDING'
        RETURNING b."id"`;
      const { settled: settledBets, winByUser, drawByUser, wagerByUserPlay } = aggregateSettledBatch(judged, updated.map((r) => r.id));

      // 逐注事件:一次批量写(与单条出口同一个校验、同一个扇出判定,见 `analyticsEvents.betSettledMany`)。
      // 结果字段字典闸(地基批 2)。彩票是**另一条**写入路径:引擎那道闸一行也管不到
      // 这里 —— 只收紧引擎侧的话,「彩票结果多塞一个字段」照样静默落库。
      // **但这里用编译期而不是运行期**:结算是批量后台作业,且 `runLotteryTick` 对
      // `settleDraw` 是 try/catch 吞异常的 —— 在事务里抛 = 整期回滚、每次重试都在同
      // 一注上再抛 = 这期永远不派彩且零信号。理由全文见 `buildLotteryBetResult`。
      await betSettledMany(tx, settledBets.map((b) => {
        const betResult = buildLotteryBetResult({ drawId, issue: draw.issue, play: b.play, option: b.option, outcome: b.outcome });
        return {
          tenantId, userId: b.userId, game: gameCodeFor(b.play, draw.lotteryCode), kind: 'inhouse' as const, currency: ACCOUNT_CURRENCY,
          betCents: b.amountCents, payoutCents: b.payoutCents, win: b.outcome === 'WON', multiplier: b.oddsMilli / 1000,
          result: betResult,
          roundId: b.id, // 逐注=LotteryBet.id(埋点关联;补漏只扫 GameRound,不会撞)
        };
      }));

      // 派彩 / 和局退款:每用户各一条(账变干净,PRD F1)。reference/幂等键第三段是这一批的锚
      // (锚怎么求见上方「判定 → 一条语句抢占 → 汇总」那段注释)——`walletRoundNo.ts` 的 `LOTTERY_AGG_RE`
      // 只取第二段(drawId)当期号锚,不关心后面还有几段,玩家钱包那一格显示不受影响。
      const journalKeys: string[] = []; // 仅供测试注入口观察(`_setSettleBatchProbeForTest`),生产不读
      for (const [userId, { amt, anchorBetId }] of winByUser) {
        if (amt <= 0n) continue;
        const acc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId });
        journalKeys.push(`lottery-win:${drawId}:${userId}:${anchorBetId}`);
        await postJournal(tx, {
          tenantId, type: 'PAYOUT', reference: `lottery-win:${drawId}:${userId}:${anchorBetId}`,
          idempotencyKey: `lottery-win:${drawId}:${userId}:${anchorBetId}`,
          metadata: { reason: 'lottery_win', drawId, issue: draw.issue },
          postings: [{ account: houseAcc, amount: -amt }, { account: acc, amount: amt }],
        });
      }
      for (const [userId, { amt, anchorBetId }] of drawByUser) {
        if (amt <= 0n) continue;
        const acc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId });
        journalKeys.push(`lottery-draw:${drawId}:${userId}:${anchorBetId}`);
        await postJournal(tx, {
          tenantId, type: 'PAYOUT', reference: `lottery-draw:${drawId}:${userId}:${anchorBetId}`,
          idempotencyKey: `lottery-draw:${drawId}:${userId}:${anchorBetId}`,
          metadata: { reason: 'lottery_draw', drawId, issue: draw.issue },
          postings: [{ account: houseAcc, amount: -amt }, { account: acc, amount: amt }],
        });
      }
      // 场馆归属**先按玩法计量码解析一遍**(每个码一次,整轮结算共用 `venueByCode`)——
      // 打码贡献与 VIP 经验读的是**同一份**结果,一笔注绝不解析两次(PRD §3.8 D-7 ②)。
      // **码用 `gameCodeFor` 的玩法计量码**,与实时返水那一路逐字一致(`promoSubscribers`
      // 也传它)—— 两个旋钮各归各的归属,就会出现「同一注在返水里算电子、在打码里算彩票」,
      // 而两处代码单看都对。归属判定自己会把 `hk6:tema` 归并成 `hk6`(`venueSpec.venueGameKey`)。
      //
      // ⚠️ **这一句在事务里,所以「不外抛」是承重的**:结算是分批后台作业,抛进事务 =
      // 整批回滚,而 `runLotteryTick` 对 `settleDraw` 是 try/catch 吞异常的 ——
      // 每次重试都在同一批上再抛 = 这期永远不派彩且零信号。吞异常在 `resolveVenueKey` 里。
      // 三态别压成一个:命中 `key` / 已解析归不到 `null`(→ 不返水、打码 0%、经验也不涨)/
      // 查库失败 `undefined`(→ 100%,那是临时故障不是配置状态)——
      // 第三态**同时计进 `venueTally`**(T04),否则失败了多少次没有任何地方数。
      for (const { play } of wagerByUserPlay.values()) {
        const code = gameCodeFor(play, draw.lotteryCode);
        if (venueByCode.has(code)) continue;
        const venueKey = await resolveVenueKey(() => venueOfGame(tenantId, code, 'inhouse'), venueTally);
        venueByCode.set(code, venueKey);
      }
      // 打码推进 + VIP XP,与结算原子。
      for (const { userId, play, cents } of wagerByUserPlay.values()) {
        const code = gameCodeFor(play, draw.lotteryCode);
        const venueKey = venueByCode.get(code);
        // refKey = **聚合锚**(BON-M1):六合彩在结算时按 用户×玩法 聚合推进,逐张注单没有
        // 推进记录;且结算分批,同一组合可跨批多次推进 —— 流水写入用 ON CONFLICT 累加。
        await recordWagering(tx, { tenantId, userId, amountCents: cents, refKey: `lottery:${drawId}:${userId}:${play}`, gameCode: code, venueKey, wagerConfig });
        const xp = xpForBet(tenant, code, cents, { venueKey });
        // wageredPoints 供推广页/风控画像(H4);vipXp 供 VIP 定级。和局不计已在上方过滤。
        await tx.user.update({ where: { id: userId }, data: { wageredPoints: { increment: cents }, ...(xp > 0n ? { vipXp: { increment: xp } } : {}) } });
      }
      await settleBatchProbe?.afterBatch?.({ drawId, journalKeys }); // 测试注入口;生产 = null,空操作
      settled += batch.length;
      return false;
    });
    if (done) { drained = true; break; }
    batches++;
  }
  // 没确认「已无待结注单」就不收尾:结满 maxBatches 批返回的那一次,或 10 万批兜底用尽(实际到不了)。
  if (!drained) return { settled, batches, drained, finalized: false, settledAt: now };

  // 全部 PENDING 处理完 → 置 SETTLED + 汇总回写。仅**赢得** SETTLING→SETTLED 抢占的那次运行
  // 才发出 `lottery.settled`(与抢占同事务,每期恰好 1 条)—— 结算后的一切效果(返水 / 活动进度 /
  // 中奖信 / 大奖标记 / VIP 定级)都挂在这条事件的订阅者上,不在这里直调。
  //
  // ⚠️ **这道抢占一个字没动,但它现在防的是另一组并发**(T03,2026-09-11)。原文写的是
  // 「防 reviewDraw 与 lottery-tick 并发跑同一期次」—— 而 `reviewDraw` 已经不再调结算,
  // 那条并发不存在了。现在它防的是:同一期被 tick 的两轮(或人工重跑脚本)同时捡起来。
  // 留着旧说法的代价不是资损,是**下一个人读到一条已经不存在的路径**,进而以为
  // 「reviewDraw 还会结算」(删一个机制要 grep 它的名字,纪律 ②ᶻ)。
  const settledEventId = await finalizeDraw(tenantId, drawId, now);
  const won = settledEventId !== null;
  // 结算后效果(中奖信 / 大奖标记 / VIP 定级)的**即时投递**(T06b · PRD 2026-09-17 §3.5)。
  // 原来这里直调 `accruePostSettlement`,逐人串行、吞异常 —— 进程在这之后重启,没做完的人永远不补。
  // 现在由订阅者 `lottery-post-settle` 按期成组做(锚与信同事务);这一句只是让它**不等批量投递**:
  // 「本期结算了」这条事件排在该期全部逐注投递行之后,只挂批量的话大期次的中奖信要迟到一个小时以上。
  // 失败或进程在这之前退出都没关系 —— 15 秒一轮的批量投递兜底(`dispatchImmediate` 内部全程吞异常)。
  // 耗时计入 `lottery-tick` 本轮预算(T05 的截止判断在分配循环里,按墙钟算)。
  if (settledEventId) await dispatchLotterySettledNow(settledEventId);
  // 对冲刷佣检测:挂在**抢占赢家**这一支 ——
  // 挂在别处会随同一期的两次结算运行各跑一遍,产出重复告警。
  // best-effort:检测失败绝不能让已经结完的一期回滚(它只是信号,不是资金动作)。
  if (won && tenant) {
    try {
      await evaluateLotteryHedge({ tenant, drawId });
    } catch (e) {
      console.error('[lottery] 对冲刷佣检测失败(不影响结算)', drawId, e);
    }
  }
  return { settled, batches, drained, finalized: won, settledAt: now };
}

// 赢得 SETTLING→SETTLED 的原子抢占(count>0)时返回同事务发出的 `lottery.settled` 事件 id;
// 抢占落败返回 null(不发事件)。
async function finalizeDraw(tenantId: string, drawId: string, now: Date): Promise<string | null> {
  const agg = await prisma.lotteryBet.groupBy({
    by: ['status'], where: { tenantId, drawId }, _sum: { amountCents: true, payoutCents: true }, _count: true,
  });
  let betCount = 0; let betCents = 0n; let payoutCents = 0n;
  for (const r of agg) {
    if (!isValidLotteryBet(r.status)) continue;
    betCount += r._count; betCents += r._sum.amountCents ?? 0n; payoutCents += r._sum.payoutCents ?? 0n;
  }
  return prisma.$transaction(async (tx) => {
    const res = await tx.lotteryDraw.updateMany({
      where: { id: drawId, tenantId, status: 'SETTLING' },
      data: { status: 'SETTLED', settledAt: now, betCount, betCents, payoutCents },
    });
    if (res.count === 0) return null; // 抢占落败:不 emit
    // lottery.settled **与状态翻转同事务**(#164 契约):单赢家抢占 ⇒ 每期**恰好 1 条**。
    // round 级触发底座 —— 订阅者按 drawId 查 LotteryBet 还原 (userId, play) 聚合,
    // 锚 = lottery:{drawId}:{userId}:{play}(#160);逐注 bet.settled 仅埋点不作触发。
    const draw = await tx.lotteryDraw.findUniqueOrThrow({ where: { id: drawId }, select: { lotteryCode: true } });
    const ev = await AnalyticsEvents.lotterySettled(tx, {
      tenantId, lotteryCode: draw.lotteryCode, drawId, betCount, betCents, payoutCents,
    });
    return ev.id;
  });
}

/**
 * 「本期结算了」的即时投递(T06b)。照充值 `deposits.ts` 的 `dispatchDepositCreditedNow` 写:
 * 注册表是进程内状态,投递前必须已注册;`dispatchImmediate` 内部全程吞异常,批量投递是唯一可靠性保证。
 * 传一个事务已回滚的 id 也安全:它按 id 查 pending 投递行,查到 0 行就空转。
 */
async function dispatchLotterySettledNow(eventId: string): Promise<void> {
  if (skipImmediateForTest) return; // 测试注入口;生产 = false,空操作。见 _setPostSettleImmediateForTest
  ensurePromoSubscribers();
  await dispatchImmediate(eventId);
}

let skipImmediateForTest = false;
/**
 * 仅测试用:让结算收尾**不做即时投递**(传 false 还原),模拟「即时投递失败 / 进程在那之前退出」——
 * 结算后效果只剩批量投递兜底。E2E 用它造「冲正赛跑」与「兜底后恰好一封」。
 * 生产代码不许调,`test/lotterySettleBatchInjection.test.ts` 钉着调用点只在 `scripts/e2e-*`。
 */
export function _setPostSettleImmediateForTest(on: boolean): void {
  skipImmediateForTest = !on;
}

export interface VoidConfirmResult {
  refunded: number; notified: number; notifyFailed: number;
  issue: string; reason: string; requestedBy: string; requestedAt: Date | null;
  /** 「如果照常结算,庄家本期盈亏」= 投注合计 − 应派彩合计;未录号时为 null(算不出来)。 */
  profitIfSettledCents: bigint | null;
  profitNote: string;
  closeAt: Date; voidedAt: Date;
}

/**
 * 封盘后作废:**审批批准之后的那一段**(2026-09-20,T15)。
 *
 * 由审批执行器(`approvalActions.ts` 的 `lottery.void`)调,**只有它调** ——
 * 发起 / 撤回 / 驳回 / 批准四步都在引擎里(`lotteryVoidApproval.ts`),这里不再有任何「谁能点」的判定。
 *
 * ⚠️ **锁期次行的状态复检留在这里**(PRD §3.5):批准可能发生在发起之后几天,期间这一期
 * 也许已经被审核通过、已结算、已作废。复检不过就抛 —— 引擎把这张单落成「失败」并把这句话
 * 原样写进失败原因、发给提交人。没有这一句的形态是「批准了,而 `voidDraw` 的抢占静默落败」。
 *
 * 「如果照常结算,庄家本期盈亏」仍在**作废之前**算(作废把注单置 VOIDED 之后就算不出来了),
 * 并随审计落库 —— 双人确认挡不住租户自己,能做的是留痕、可见。
 */
export async function executeApprovedVoid(tenantId: string, drawId: string, opts: {
  reason: string;
  /** 审计的 `actorLabel`。引擎给的是**提交人**(决定作废哪一期、写原因的是他)。 */
  actorLabel: string;
  requestedBy: string;
  requestedAt: Date | null;
}): Promise<VoidConfirmResult> {
  const chk = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ status: string; issue: string; closeAt: Date }>>`
      SELECT "status","issue","closeAt" FROM "LotteryDraw"
      WHERE "id"=${drawId} AND "tenantId"=${tenantId} FOR UPDATE`;
    if (rows.length === 0) return { ok: false as const, msg: '期次不存在' };
    const d = rows[0];
    const gate = explainDrawAction(d.status as DrawStatus, 'voidConfirm', { voidPending: true });
    if (gate) {
      return { ok: false as const, msg: `期次当前是「${STATUS_LABEL[d.status as DrawStatus] ?? d.status}」,已经不能作废 —— ${gate}` };
    }
    return { ok: true as const, d };
  });
  if (!chk.ok) throw new LotteryError(chk.msg);
  const d = chk.d;

  // 「如果照常结算,庄家本期盈亏」:**在作废之前算**(作废会把注单置 VOIDED,之后就算不出来了)。
  // 未录号的期次算不出来 —— 写清楚是「算不出来」,不要写 0(0 会被读成「不赚不亏」)。
  let profitIfSettledCents: bigint | null = null;
  let profitNote = '未录号,无法计算';
  if (d.status === 'ENTERED') {
    try {
      const pv = await previewSettlement(tenantId, drawId);
      profitIfSettledCents = pv.totalBetCents - pv.totalPayoutCents;
      profitNote = `投注合计 $${fromMinorUnits(pv.totalBetCents, ACCOUNT_CURRENCY)} − 应派彩 $${fromMinorUnits(pv.totalPayoutCents, ACCOUNT_CURRENCY)}`;
    } catch (e) {
      profitNote = `已录号但无法计算:${e instanceof Error ? e.message : String(e)}`;
    }
  }

  const voidedAt = new Date();
  const r = await voidDraw(tenantId, drawId, {
    reason: opts.reason, afterClose: true, actorLabel: opts.actorLabel,
    audit: {
      requestedBy: opts.requestedBy,
      requestedAt: opts.requestedAt ? opts.requestedAt.toISOString() : null,
      profitIfSettledCents: profitIfSettledCents == null ? null : String(profitIfSettledCents),
      profitNote,
      closeAt: d.closeAt.toISOString(),
      voidedAt: voidedAt.toISOString(),
    },
  });
  return {
    ...r, issue: d.issue, reason: opts.reason, requestedBy: opts.requestedBy, requestedAt: opts.requestedAt,
    profitIfSettledCents, profitNote, closeAt: d.closeAt, voidedAt,
  };
}

// 作废:退还全部 PENDING 本金(分批),置 VOIDED,并给每个被退款的玩家发一条站内信。
//
// **两档,靠 `afterClose` 分**(T02):
//   · 不带 —— 草稿 / 待开盘 / 投注中,一个人(`lottery.manage`)直接作废;
//   · 带    —— 已封盘 / 已录号,**只有 `confirmVoid` 会带**(那条路上已经过了双人确认)。
// 两档共用同一段退款代码,差别只在原子抢占匹配哪几个状态 —— 单人档绝不能匹配 CLOSED / ENTERED,
// 否则「双人确认」就成了一个绕得过去的摆设。
export async function voidDraw(
  tenantId: string, drawId: string, opts: {
    reason: string;
    afterClose?: boolean;
    /** 审计的 `actorLabel`(运营邮箱 / 提交人标签)。不传 = 脚本或夹具,审计仍写,操作人记 `system`。 */
    actorLabel?: string | null;
    /** 封盘后那一档额外进审计的几样(发起人 · 发起时间 · 照常结算的盈亏 · 封盘时刻 · 作废时刻)。 */
    audit?: Record<string, string | null>;
  },
): Promise<{ refunded: number; notified: number; notifyFailed: number }> {
  const now = new Date();
  const reason = normalizeVoidReason(opts.reason);
  if (!reason) throw new LotteryError(`请填写作废原因(不超过 ${VOID_REASON_MAX} 字)—— 这段话会原样发给本期所有下过注的玩家`);
  const draw = await prisma.lotteryDraw.findFirst({ where: { id: drawId, tenantId } });
  if (!draw) throw new LotteryError('期次不存在');
  // 前置判断走那张表(拒绝理由与页面按钮同源)。VOIDED 是崩溃续跑档,表里没有动作,跳过前置判断。
  if (draw.status !== 'VOIDED') {
    const gate = explainDrawAction(draw.status as DrawStatus, opts.afterClose ? 'voidConfirm' : 'void', {
      // 封盘后那一档只有审批执行器走得到(那条路上已经有一张批准了的审批单),所以按「申请在」判;
      // 单人档(投注中及之前)这一维与它无关,`explainDrawAction` 对这几个状态不看它。
      voidPending: opts.afterClose === true,
    });
    if (gate) throw new LotteryError(gate);
  }
  // **原子抢占**为 VOIDED(含 VOIDED 以支持崩溃后续退剩余本金)。
  // 抢占后封盘/录入/审核/结算路径再也拿不到本期 —— 防 voidDraw 与 settleDraw 并发各自抢 PENDING 注单,
  // 把同一期劈成 VOIDED + WON/LOST 双重派彩(封盘/结算的状态跃迁只匹配 OPEN/ENTERED/SETTLING,已被抢走)。
  // ⚠️ 「结算中(SETTLING)」**一个字都不许加进来** —— 那一档正在派彩,抢过来就是双付(PRD §7)。
  const seizable: DrawStatus[] = opts.afterClose
    ? ['DRAFT', 'SCHEDULED', 'OPEN', 'CLOSED', 'ENTERED', 'VOIDED']
    : ['DRAFT', 'SCHEDULED', 'OPEN', 'VOIDED'];
  /**
   * **抢占与审计同一个事务**(T15,PRD §3.5;做法抄自「整期冲正」T19 的先例 —— 该功能已于 2026-09-22 下线)。
   *
   * 原来 `lottery.void` 的审计写在路由里、在退款之外:写不进去时退款已经发生,而这一笔没有痕迹
   * (T12 登记表把它记成 `gap`)。作废是**分批退款**,没有「一个事务」装得下全部退款;
   * 承重的那一刻是这次**原子抢占** —— 抢不到就一分钱都不退。所以审计挂在它上面:
   * 审计写不进去 → 抢占回滚 → 期次仍是原状态、注单不动、一分钱没退。
   *
   * ⚠️ `notified` / `notifyFailed` 只有事务提交之后才知道(站内信是事务外 best-effort),
   * 所以它们不在这一条里,由事务外那条 `lottery.void.note` 补 —— 与整期冲正同一处理。
   * `refunded` 在事务里数得出来(= 这一刻还 PENDING 的注单数),所以留在这一条里。
   */
  const seizeCount = await prisma.$transaction(async (tx) => {
    // **开盘前作废让出期号**(PRD 2026-09-24 §3.4,PO 定 D1):草稿 / 待开盘一定没人下过注,
    // 把 `issueSlot` 挪到同期号已有最大值 + 1,同一期号就能重建。开盘后才作废的不让出 ——
    // 玩家注单与退款信里有这个期号,再冒一期同号的会分不清。
    // 「作废前是不是开盘前」由**带状态条件的那一次写入**说了算,不看上面那次读:
    // 读完到写之间待开盘期可能刚被自动开盘(随即就可能有注单),那时走下面的普通抢占、不让出。
    const maxSlot = await tx.lotteryDraw.aggregate({
      where: { tenantId, lotteryCode: draw.lotteryCode, issue: draw.issue }, _max: { issueSlot: true },
    });
    const released = await tx.lotteryDraw.updateMany({
      where: { id: drawId, tenantId, status: { in: ['DRAFT', 'SCHEDULED'] } },
      data: { status: 'VOIDED', settledAt: now, issueSlot: (maxSlot._max.issueSlot ?? 0) + 1 },
    });
    const seize = released.count > 0 ? released : await tx.lotteryDraw.updateMany({
      where: { id: drawId, tenantId, status: { in: seizable } },
      data: { status: 'VOIDED', settledAt: now },
    });
    if (seize.count === 0) return 0;
    const willRefund = await tx.lotteryBet.count({ where: { tenantId, drawId, status: 'PENDING' } });
    await writeAudit({
      tenantId, actorLabel: opts.actorLabel ?? 'system', action: 'lottery.void',
      targetType: 'lotteryDraw', targetId: drawId,
      metadata: {
        issue: draw.issue, afterClose: opts.afterClose === true, reason,
        refunded: willRefund, issueReleased: released.count > 0, ...(opts.audit ?? {}),
      },
      tx,
    });
    return seize.count;
  });
  if (seizeCount === 0) {
    throw new LotteryError(opts.afterClose
      ? '期次状态已变化(可能刚被审核通过或已结算),本次作废未执行'
      : '仅草稿/待开盘/投注中的期次可作废(已封盘/已录号请走「申请作废」,已结算走整期冲正)');
  }
  let refunded = 0;
  // 这一次调用里**实际退了款**的人(跨批累加),发信只发给他们:崩溃后续跑不会给上一批重发。
  const refundedByUser = new Map<string, bigint>();
  for (let guard = 0; guard < 100_000; guard++) {
    const done = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lottery-void:${drawId}`}, 0))`;
      const batch = await tx.lotteryBet.findMany({ where: { tenantId, drawId, status: 'PENDING' }, take: SETTLE_BATCH, orderBy: { id: 'asc' } });
      batch.splice(settleBatch); // 测试注入口;生产 = SETTLE_BATCH,空操作。见 _setSettleBatchForTest
      if (batch.length === 0) return true;
      const houseAcc = await getOrCreateAccount(tx, { tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
      // 按用户聚合退款金额,同时带上「这一批里该用户最早一条」的注单 id 当锚 —— 与
      // settleDraw 那处(2026-09-15 修)同一条理由:一个玩家一次下注超过 SETTLE_BATCH(300)
      // 注时,原来两批会算出同一个 `lottery-void:{drawId}:{userId}`,第二批必撞唯一约束
      // (P2002)而永久退款不完。锚用「批内最早一条」:同批重试锚不变(幂等),跨批次因为
      // 处理的是不重叠的注单集合,锚必然不同(不会撞)。
      // 整批一条 UPDATE … RETURNING id(T04,与 settleDraw 同一写法、同一套等价性论证):
      // `status = 'PENDING'` 挡住已被处理的注单,退款汇总与锚只由 `aggregateVoidBatch` 按取批顺序、
      // 只对 RETURNING 回来的 id 算。`settledAt` 以 ISO 串进 SQL、按 UTC 落库(不许直接传 Date,理由见 settleDraw)。
      const voidedAtUtc = now.toISOString();
      const voided = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "LotteryBet"
        SET "status" = 'VOIDED', "settledAt" = (${voidedAtUtc}::timestamptz AT TIME ZONE 'UTC')
        WHERE "tenantId" = ${tenantId} AND "drawId" = ${drawId} AND "status" = 'PENDING'
          AND "id" = ANY(${batch.map((b) => b.id)}::text[])
        RETURNING "id"`;
      const byUser = aggregateVoidBatch(batch, voided.map((r) => r.id));
      for (const [userId, { amt, anchorBetId }] of byUser) {
        if (amt <= 0n) continue;
        const acc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId });
        await postJournal(tx, {
          tenantId, type: 'PAYOUT', reference: `lottery-void:${drawId}:${userId}:${anchorBetId}`,
          idempotencyKey: `lottery-void:${drawId}:${userId}:${anchorBetId}`,
          // `afterClose` 是给平台报表数「封盘后作废频次」用的标记(T20 按它计数,**按期数不按人次**)。
          // 只在封盘后那一档打上 —— 投注中及之前的作废是正常运营动作,不该计进风险指标。
          metadata: { reason: 'lottery_void', drawId, issue: draw.issue, voidReason: reason, ...(opts.afterClose ? { afterClose: true } : {}) },
          postings: [{ account: houseAcc, amount: -amt }, { account: acc, amount: amt }],
        });
        refundedByUser.set(userId, (refundedByUser.get(userId) ?? 0n) + amt);
      }
      refunded += batch.length;
      return false;
    });
    if (done) break;
  }
  // 期次已在开头原子抢占为 VOIDED,无需再置(旧尾部 updateMany 会误将 mid-settle 期翻 VOIDED,已移除)。

  // 通知每个被退款的玩家(PRD §3.3)。**best-effort**,与中奖信同口径:钱已经落定,发不出去不回滚;
  // 但**失败要有信号** —— 成功 / 失败人数返回给调用点写进这次动作的审计元数据。
  let notified = 0; let notifyFailed = 0;
  for (const [userId, amt] of refundedByUser) {
    const msg = voidPlayerNotice({ issue: draw.issue, reason, refundCents: amt, currency: ACCOUNT_CURRENCY });
    try {
      await sendToTenantUsers({ tenantId, targetUserId: userId, senderLabel: VOID_SENDER, title: msg.title, body: msg.body });
      notified++;
    } catch { notifyFailed++; }
  }
  // 站内信成功 / 失败人数只有事务提交之后才知道 —— **事务外、尽力而为**的这一条带走它们
  // (资金那条已经落在抢占事务里了,与整期冲正的 `lottery.reverse.note` 同一处理)。
  await writeAuditBestEffort({
    tenantId, actorLabel: opts.actorLabel ?? 'system', action: 'lottery.void.note',
    targetType: 'lotteryDraw', targetId: drawId,
    metadata: { issue: draw.issue, notified, notifyFailed },
  });
  return { refunded, notified, notifyFailed };
}

// ── 调度器挂钩 ────────────────────────────────────────────────────────────
// 到点封盘(OPEN→CLOSED)→ 排队自动开盘(SCHEDULED→OPEN)→ 续跑崩溃遗留的 SETTLING 期次(PRD F3)。
// 顺序要紧:先封盘腾出「在售位」,同一 tick 内下一期才能顶上。
// 三个滞留阈值(封盘待录号 / 录号待审核 / 结算中没有进展)**搬到了纯层 `lotteryTickSpec.ts`**
// (2026-09-18 战役「六合彩结算吞吐」T10):租户后台服务状况页的六合彩那一行要按本租户实时算同一组判据,
// 而本文件是 server-only、那一行的口径层是纯模块引不动它 —— 全仓只许一份数字,所以数字挪过去、这里 import。

/**
 * summary 只报**事实**,不下「几条算故障」的结论 —— 那属于运维口径,
 * 写在 `cronDegraded.ts` 的 `DEGRADED_OF['lottery-tick']` 里(该文件头注释有这条约定)。
 */
export interface LotteryTickSummary {
  closed: number; opened: number; resumed: number;
  /** 开盘/收敛这一步失败的租户数 —— 非 0 意味着某个租户的下一期顶不上来,即彩票停售。 */
  laneErrors: number;
  /** 崩溃遗留期次续跑结算失败的期数 —— 非 0 意味着玩家的奖金没派出去。 */
  settleErrors: number;
  /** 封盘超过 STALE_CLOSED_MS 还没录开奖的期数 —— 玩家的钱冻着,且只能靠人去录。 */
  staleClosed: number;
  /**
   * 录完开奖号超过 STALE_ENTERED_MS 还没审核通过的期数(T04)—— 与 `staleClosed` 同为「等人」,
   * 但要做的事不同(那边是录号,这边是审核),所以分开数。
   */
  staleEntered: number;
  /** 本轮结算里场馆归属查库失败的次数(T04)—— 那几笔按 100% 计入了打码与经验。 */
  venueResolveErrors: number;
  /** 场馆解析失败的首例摘要(与 `firstError` 分开:一个查结算,一个查场馆数据)。 */
  venueFirstError: string | null;
  /**
   * 本轮跑完之后仍停在 SETTLING、且**最近一次进展**早于 STALE_SETTLING_MS 的期数(T05 改口径;原 T03 看 updatedAt)。
   * 非 0 = 审核通过了、玩家的中奖奖金还没派出去,而且**不需要人动手** —— 是这条任务
   * 该干没干成。是「卡住」还是「积压」看 `settleBudgetExhausted`(结论在 cronDegraded)。
   */
  staleSettling: number;
  /** 本轮结算的批数(T05;收尾不算批)。 */
  settleBatches: number;
  /** 本轮结掉的注单数(T05)。 */
  settledBets: number;
  /** 本轮收尾(标成已开奖)的期数(T05)。 */
  drawsFinished: number;
  /** 本轮跑完之后仍在结算中、留待下轮的期数(T05)。 */
  drawsLeft: number;
  /** 本轮结算预算是否用尽 —— 停下时还有期次没结完(T05)。只报事实,「卡住 / 积压」的结论在 cronDegraded。 */
  settleBudgetExhausted: boolean;
  /** 首个错误摘要,给运维一个下手的线索(不含堆栈)。 */
  firstError: string | null;
}

export async function runLotteryTick(now: Date): Promise<LotteryTickSummary> {
  const closed = await prisma.lotteryDraw.updateMany({
    where: { status: 'OPEN', closeAt: { lte: now } }, data: { status: 'CLOSED' },
  });

  // 两个 catch 原本是**空的**。不阻断是对的(一个租户失败不该拖垮全平台),
  // 但「不阻断」被写成了「不留痕」——本任务从不抛异常,于是服务状况页恒绿,
  // 而失败的形态恰恰是「彩票停售」和「奖金不到账」这两件最该被看见的事。
  // 2026-08-11 补:照旧吞掉异常,但**把它数出来**。与 8-07 修 cryptogame 两条任务
  // (#424「定时任务失败仍显绿灯」)同一条判据 —— 那次没数同类到六合彩。
  let laneErrors = 0; let settleErrors = 0; let firstError: string | null = null;
  const note = (e: unknown) => { if (!firstError) firstError = e instanceof Error ? e.message : String(e); };

  // 先收敛并存的在售期(历史数据可能有多期 OPEN),再让排队的下一期顶上。
  const lanes = await prisma.lotteryDraw.groupBy({
    by: ['tenantId', 'lotteryCode'], where: { status: { in: ['OPEN', 'SCHEDULED'] } },
  });
  let opened = 0;
  for (const q of lanes) {
    try {
      await enforceSingleOpen(q.tenantId, q.lotteryCode, now);
      opened += await openDueDraws(q.tenantId, q.lotteryCode, now);
    } catch (e) { laneErrors++; note(e); /* 单租户失败不阻断,但要留痕 */ }
  }

  // ── 结算阶段(T05 · PRD 2026-09-17 §3.4):每轮有预算、多期按批轮询、只差收尾的先收尾 ──────────────
  // **预算从这里开始计时**,不含上面的封盘与开盘(`lanes` 循环的耗时与结算无关)。
  const settleStart = settleClock();
  // 捡**全部**结算中的期次,不设上限:轮询要保证「本轮没分到的期次下一轮排到前面」,
  // 被上限挡在外面的期次看不到进展时刻、没法排序,也没法判滞留。结算中的期次数由
  // 「每个租户每个彩种同一时刻只卖一期 + 开奖要人工审核」天然限住,不随注单量长。
  const settling = await prisma.lotteryDraw.findMany({ where: { status: 'SETTLING' }, select: { id: true, tenantId: true, updatedAt: true } });
  // 按期聚合注单:最近一次结算时刻 + 待结注单数。**一次查完本轮全部期次**,不逐期查。
  // 条件按 (租户, 期次) 成对写:作用域落在查询点上,也让 `(tenantId, drawId, status)` 索引用得上。
  const betAgg = settling.length === 0 ? [] : await prisma.lotteryBet.groupBy({
    by: ['drawId', 'status'],
    where: { OR: settling.map((d) => ({ tenantId: d.tenantId, drawId: d.id })) },
    _max: { settledAt: true }, _count: { _all: true },
  });
  const aggRows: SettlingBetAggRow[] = [];
  for (const r of betAgg) aggRows.push({ drawId: r.drawId, status: r.status, maxSettledAt: r._max.settledAt, count: r._count._all });
  const facts = settlingFactsOf(settling, aggRows);
  // 整轮共用一个场馆解析计数器(T04),摊进 summary —— 不传给 settleDraw 的话它恒为 0。
  const venueTally = venueResolveTally();
  // 本轮固定开销(租户、打码配置、场馆归属)按租户缓存一份,所有批共用(T05)。
  const round = settleRoundCache();
  const settleRound = await runSettleRound(facts, {
    budgetMs: settleBudgetMs,
    elapsedMs: () => settleClock() - settleStart,
    settle: (d, maxBatches) => settleDraw(d.tenantId, d.id, venueTally, { maxBatches, round }),
    onError: (_d, e) => { settleErrors++; note(e); /* 单期失败不阻断,但要留痕 */ },
  });

  // 封盘等录号超期。**这一条与上面两条性质不同**:它不是"我方跑失败了",
  // 是"该有人来干活而没人干"。放在同一个 summary 里,因为运营看的是同一张卡片。
  // 起算点按开奖日期平移(官方延期的期次不在延期那几天里一直报,PRD 2026-09-24 §3.5):
  // 库里先取「按截止时间已超 2 小时」的超集(平移只会往后挪,不会漏),再逐期按锚点判。
  const staleClosed = (await prisma.lotteryDraw.findMany({
    where: { status: 'CLOSED', closeAt: { lte: new Date(now.getTime() - STALE_CLOSED_MS) } },
    select: { closeAt: true, drawDate: true },
  })).filter((d) => isStaleClosed(d, now)).length;
  // 录完号等审核超期(T04)。在此之前只数上面那一档:期次一录完号就从「超期」里消失了,
  // 而没人审核的话它与没人录号一样冻着玩家的钱 —— 服务状况页却恒绿。
  const staleEntered = await prisma.lotteryDraw.count({
    where: { status: 'ENTERED', enteredAt: { lte: new Date(now.getTime() - STALE_ENTERED_MS) } },
  });

  // 「结算中」滞留(T03 立 · T05 改口径,推翻 D-189,见 PRD 2026-09-17-lottery-settle-throughput §3.4)。
  //
  // **为什么这条护栏必须存在**:审核后置之后,这条任务是结算的**唯一**入口 —— 它推不动,
  // 审核过的期次就卡在「结算中」、玩家奖金一分不到,而后台页面上一切正常。
  //
  // **判据是「10 分钟没有进展」,不是「结算中超过 10 分钟」**:分轮续跑之下大期次要跨好几轮,
  // 而它每一轮都在推进,按旧判据会被误报。进展时刻与轮询排序同一个函数(`lotteryTickSpec.lastProgressAt`),
  // 取的是**本轮跑完之后**的值:本轮结过批的期次,进展时刻就是这一次写进注单的 settledAt ——
  // 与库里的值逐毫秒相同,下一轮查出来的也是它,所以不再查一次库。
  //
  // **数在结算之后**:要回答的是「本轮跑完之后还堵着吗」。放在前面会把这一轮马上就要推进的期次也算进去。
  //
  // **时间锚里 `updatedAt` 那一半仍然承重**:期次一注没结时由它兜底。`settleDraw` 的分批事务
  // 一行都不碰 `LotteryDraw`(`test/lotterySettleDeferred.test.ts` ⑤ 钉着),写 SETTLING 行的只有
  // `finalizeDraw` 那条 SETTLING→SETTLED(离开结算中的那一次),所以它就是「进入结算中的时刻」。
  const staleSettling = settleRound.remaining.filter((d) => isStaleSettling(d, now, STALE_SETTLING_MS)).length;

  return {
    closed: closed.count, opened, resumed: settling.length, laneErrors, settleErrors, staleClosed, staleEntered, staleSettling,
    settleBatches: settleRound.batches, settledBets: settleRound.settledBets, drawsFinished: settleRound.finished,
    drawsLeft: settleRound.left, settleBudgetExhausted: settleRound.budgetExhausted,
    ...venueTallySummary(venueTally), firstError,
  };
}
