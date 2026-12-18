import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { DEGRADED_OF, degradedTable, type DegradedPredicate } from '../src/lib/cronDegraded';

// **`import type` 在编译期被整段抹掉**,所以下面这些带 `server-only` 的模块
// 在 `tsx --test` 下一个都不会被真的 import(否则本文件会在 import 阶段整个中止、覆盖为零,
// 而 `npm test` 的汇总只报 fail 数,看不出来 —— 2026-08-05 全仓 14 个文件栽在这)。
import type { pollSgpayOrders } from '../src/lib/sgpayPoll';
import type { refreshRiskBandsAll } from '../src/lib/riskProfile';
import type { refreshScoresAll, reviewScoresAll } from '../src/lib/scoringEngine';
import type { emitBackfillSweep, dispatchBackfillSweep } from '../src/lib/promoBackfill';
import type { syncEliteHubzCatalog } from '../src/integrations/elitehubz/catalog';
import type { cleanupSessions } from '../src/lib/sessionCleanup';
import type { sweepReferralMilestones } from '../src/lib/referrals';
import type { dispatchPendingBatch, cleanupDispatchRows } from '../src/lib/promoDispatch';
import type { runPromoSweepExecutor } from '../src/lib/promoSweepExecutor';
import type { sweepHolds } from '../src/lib/promoWithdrawalHolds';
import type { settleDailyRebateAll } from '../src/lib/rebateAccrual';
import type { settleReferralDailyAll } from '../src/lib/referralDaily';
import type { settleWeeklyStipendAll, settleMonthlyStipendAll, settleBirthdayAll, backfillLevelUpRewardsAll } from '../src/lib/vipRewards';
import type { runRiskSweeps } from '../src/lib/risk';
import type { runLotteryTick } from '../src/lib/lottery';
import type { sweepOrphanBets } from '../src/lib/cryptogameRecon';
import type { probeProviderStatus, syncUpstreamGames } from '../src/lib/cryptogameHealth';
import type { probeEliteHubzStatus } from '../src/lib/elitehubzHealth';
import type { sweepDailyStatements } from '../src/lib/cryptogameSettlement';
import type { runEhBetdataPull } from '../src/lib/elitehubzOrders';
import type { expireDueBonuses } from '../src/lib/bonus';
import type { archiveAnalytics } from '../src/lib/analyticsArchive';
import type { refreshProfilesAll } from '../src/lib/profileRefresh';
import type { runSolvencyCheck } from '../src/lib/solvency';
import type { rollupSystemBalances } from '../src/lib/systemBalanceRollup';
import type { runLossAccrualSweep } from '../src/lib/lossAccrual';
import type { runChainEvidenceSweep } from '../src/lib/chainEvidence';
import type { runCryptoReconSweep } from '../src/lib/cryptoRecon';
import type { runCryptoBalanceScreenSweep } from '../src/lib/cryptoBalanceScreen';
import type { runFiatReconSweep } from '../src/lib/fiatRecon';
import type { runFiatBalanceReconSweep } from '../src/lib/fiatBalanceRecon';
import type { runReconBackfillJob } from '../src/lib/reconBackfill';
import type { runReconBalanceSheetSweep } from '../src/lib/reconBalanceSheet';

// ─────────────────────────────────────────────────────────────────────────────
// `DEGRADED_OF` 的**形状契约**(供应商接入面 task-11 · G14,2026-09-04,教训 L-07)。
//
// ── 为什么要有这一层(它挡的是什么)────────────────────────────────────────
// `DEGRADED_OF` 里每个谓词的入参都是 `unknown`,里面靠 `num(s,'x')` / `str(s,'x')`
// 逐个字段读。**读一个不存在的字段不会报错,只会恒定拿到 0 / null** ——
// 于是那盏黄灯永远不亮,而页面看起来一切正常。
//
// 2026-09-04 实证过一次:`cryptogame-status-probe` 那条任务当时返回的是
// `HealthTransition{ next, wentDown, recovered }`,而谓词读的是**顶层**的 `downSince`
// (那是 `next` 里面的字段)—— 谓词恒返回 null,**对方连败一个月,服务状况页全程绿**。
// 而它的单测是绿的:测试自己手捏了一个摊平的 summary 喂进去,喂的形状与任务真实产出无关。
// 这正是纪律 ②ˣ 的原型 —— **喂手捏数据的测试证明不了谓词此刻读得到东西。**
//
// ── 三条腿,少一条这个守卫就废 ────────────────────────────────────────────
// ① **谓词读了哪些字段,由机器观测出来,不是人抄的**:喂一个会记录属性访问的 Proxy,
//    换若干种「返回值口味」把各条分支都走一遍,取并集(下面 `readsOf`)。
// ② **那些字段真的在任务返回的形状里**:
//    · `TYPE_PROOF` —— 类型层。`shapeOf<T>()(...keys)` 的 K 被约束成 `T` 的顶层键,
//      任务的返回类型少一个键、或者把它嵌进一层,**`tsc` 当场红**。
//      这是与运行时完全不同的原理,守卫和被验对象不同源(纪律「守卫与被验对象同源」)。
//    · `LITERAL_PROOF` —— 有几条任务的 `run` 是在 `scheduler.ts` 里直接 `return { … }`,
//      拿不到具名函数的返回类型;改成解析那个对象字面量的**顶层**键(嵌进一层就切不出来了)。
//    · `SOURCE_PROOF` —— `error` 这类字段不来自服务函数,而来自 `scheduler.ts` 里
//      `.catch(e => ({ error: … }))` 那层包装;钉住那段包装还在。
// ③ **接线**:`via` 是 `run` 体里必须原样出现的那段表达式 —— 它回答
//    「这个谓词吃的到底是谁的返回值」。少了它,类型断言可能钉在一个**根本没被这条任务调用**
//    的函数上,而那正是 L-07 的形态(类型对、任务返回的不是它)。
//
// **逐条一个 `test()`**(纪律 ②⁷):合并成一条 for-in 的话,某一条错了只会报一次,
// 而且删掉一条登记照样绿 —— 这里要的是「每一条都各自会红」。
//
// ── 下一个人只要记住三句话 ────────────────────────────────────────────────
// ① **它守的是一件事**:每个降级判据读的字段名,必须真的存在于**那条任务实际返回的形状**里。
//    不是「判据写得对不对」(那是运维口径,归 `cronDegraded.test.ts`),
//    是「判据此刻读不读得到东西」。读不到的表现不是报错,是**那盏灯永远不亮**。
// ② **旧守卫挡不住这一类,已实证**(2026-09-04 task-11 当场跑过):把线上那个缺陷原样改回去
//    (`scheduler.ts` 里拿掉 `?.next`),`test/cronDegraded.test.ts` 的 54 条断言**全绿** ——
//    因为它们全是自己手捏一个 summary 对象喂进判据的,喂的形状与任务真实产出无关。
//    **两个文件都要留着**:那边管「什么算降级」,这边管「判据够不够得着」。
// ③ **已知边界只有两条,别以为它是全覆盖**:
//    · **带索引签名的 summary,类型层这一腿是软的** —— `[k: string]: number` 让 tsc 觉得
//      任何字段名都存在。全表目前只有 `SgpayPollSummary` 这一条,已由下面那条
//      「显式声明」的源码断言单独补上(裁定 D-19);去掉索引签名那件事另行转出,
//      **去掉之后那条断言仍然成立**,不用回来改。
//    · **判据里任何一种「口味」都走不到的分支,观测器看不见。** 它的表现是登记的字段
//      **少于**实际会读的,而 `deepEqual` 是双向的 —— 所以少了会红,**不会误绿**。
//      新写判据时若用了刁钻的判别值(像 `level === 'critical'`),把那个值加进 `FLAVORS`。
// ─────────────────────────────────────────────────────────────────────────────

const ROOT = join(__dirname, '..');
const SCHED = readFileSync(join(ROOT, 'src/lib/scheduler.ts'), 'utf8');

// ── ① 谓词读了什么:Proxy 观测 ────────────────────────────────────────────────

/**
 * 「返回值口味」。同一个谓词喂不同口味会走进不同分支 —— 只喂一种(比如全 undefined)
 * 的话,`if (x > 0) return …` 之后的字段一个都观测不到。
 *
 * `critical` / `warn` 是账本核对与目录核对那两条谓词的档位判别值:它们
 * `if (level !== 'critical' && level !== 'warn') return null`,不喂这两个词就走不到 `detail`。
 */
const FLAVORS: Array<(path: string, mk: (p: string) => unknown) => unknown> = [
  () => 0, () => 1, () => 1_000_000, () => 'x', () => 'critical', () => 'warn',
  () => true, () => [], () => [1, 2],
  (p, mk) => mk(p),
];

/** 谓词真实读到的属性路径(顶层用 `a`,嵌套用 `a.b`)。 */
function readsOf(pred: DegradedPredicate): string[] {
  const seen = new Set<string>();
  for (const val of FLAVORS) {
    const mk = (prefix: string): unknown => new Proxy({}, {
      get(_t, prop) {
        if (typeof prop !== 'string') return undefined;
        const path = prefix ? `${prefix}.${prop}` : prop;
        seen.add(path);
        return val(path, mk);
      },
    });
    // 谓词自己抛错不该被当成「没读字段」—— 抛之前读到的已经记下了。
    try { pred(mk('')); } catch { /* 见上 */ }
  }
  return [...seen].sort();
}

/** 顶层段去重(`ingest.error` → `ingest`)。 */
const topLevel = (paths: readonly string[]) => [...new Set(paths.map((p) => p.split('.')[0]))].sort();

// ── ② 形状证明:类型层 ────────────────────────────────────────────────────────

/** 分配式取顶层键 —— 返回类型是联合时(`A | { error }`),取的是各分支键的并集。 */
type TopKeys<T> = T extends unknown ? Extract<keyof T, string> : never;

/**
 * **这个函数存在的全部意义在类型上**:`K extends TopKeys<T>` 让 `tsc` 去核
 * 「谓词读的这几个键,真的在这条任务的返回类型里吗」。运行时它只是把键原样返回。
 *
 * 任务的返回值嵌进一层(`{ next: {...} }`)或改名,这里立刻编译不过。
 */
function shapeOf<T>() {
  return <K extends TopKeys<T>>(...keys: K[]): string[] => keys;
}

/** 键写在这里**只写一遍**:`tsc` 拿它核返回类型,运行时拿它核谓词读的字段。 */
const TYPE_PROOF: Record<string, string[]> = {
  'sgpay-order-poll': shapeOf<Awaited<ReturnType<typeof pollSgpayOrders>>>()('backlog', 'scanned', 'errors'),
  'risk-band-refresh': shapeOf<Awaited<ReturnType<typeof refreshRiskBandsAll>>>()('tenants', 'scanned'),
  // 客户评级(2026-09-14)。谓词只读这几个字段;tsc 会核它们真的在 sweep 的返回类型里 ——
  // 读一个任务不返回的字段的话,那条判据永远不触发,而它看起来完全正常。
  'user-scoring-refresh': shapeOf<Awaited<ReturnType<typeof refreshScoresAll>>>()('tenantErrors', 'configInvalidTenants'),
  'user-scoring-review': shapeOf<Awaited<ReturnType<typeof reviewScoresAll>>>()('tenantErrors'),
  'promo-emit-backfill': shapeOf<Awaited<ReturnType<typeof emitBackfillSweep>>>()('total'),
  'elitehubz-catalog-sync': shapeOf<Awaited<ReturnType<typeof syncEliteHubzCatalog>>>()(
    'skippedUnknownType', 'coversSkipped', 'suspectedDelist', 'maintenance', 'duplicateConflicts',
    // T15:厂牌币种清单拉不到 → 币种闸退到放行,必须有人看得见(fail-open 的代价之一)
    'vendorsFetchFailed',
    // T02(2026-09-07):自动建场馆行。**只登记「该建没建成」那几格** ——
    // `venuesCreated` 建了 0 行是常态,不进判据也就不进这里。
    'venuesFailed', 'venuesTenantErrors', 'venuesSweepFailed', 'venuesFirstError',
    'categoryKeysEmpty'),
  'session-cleanup': shapeOf<Awaited<ReturnType<typeof cleanupSessions>>>()('sessionsRemaining', 'sessionsDeleted'),
  'referral-milestone-sweep': shapeOf<Awaited<ReturnType<typeof sweepReferralMilestones>>>()('failed'),
  'promo-dispatch': shapeOf<Awaited<ReturnType<typeof dispatchPendingBatch>>>()('failedTotal'),
  'promo-holds-sweep': shapeOf<Awaited<ReturnType<typeof sweepHolds>>>()('scanned', 'truncated'),
  'promo-sweep-settle': shapeOf<Awaited<ReturnType<typeof runPromoSweepExecutor>>>()(
    'failed', 'tenantErrors', 'budgetUnconfigured', 'firstError'),
  'rebate-daily': shapeOf<Awaited<ReturnType<typeof settleDailyRebateAll>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError'),
  // T7a(战役「对账优化」,2026-09-26):链上独立取数·TRON 同源,返回值形状与 rebate-daily 同款(SweepFailures)。
  'chain-evidence-tron': shapeOf<Awaited<ReturnType<typeof runChainEvidenceSweep>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError'),
  // T8a 第②段(战役「对账优化」,2026-09-27):加密充值链上勾对(D01),返回值形状与 chain-evidence-tron 同款(SweepFailures)。
  'crypto-recon-d01': shapeOf<Awaited<ReturnType<typeof runCryptoReconSweep>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError'),
  // T8d(战役「对账优化」,2026-09-28):地址余额筛查与冻结检查(D04),返回值形状与 crypto-recon-d01 同款(SweepFailures)。
  'crypto-recon-d04': shapeOf<Awaited<ReturnType<typeof runCryptoBalanceScreenSweep>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError'),
  // T10a(战役「对账优化」,2026-09-27):法币逐笔复核(D05),返回值形状与 crypto-recon-d01 同款(SweepFailures)。
  'fiat-recon-d05': shapeOf<Awaited<ReturnType<typeof runFiatReconSweep>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError'),
  // T10c(战役「对账优化」,2026-09-27):法币余额粗核(D06),返回值形状与 fiat-recon-d05 同款(SweepFailures)。
  'fiat-recon-d06': shapeOf<Awaited<ReturnType<typeof runFiatBalanceReconSweep>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError'),
  // T9c 第③段(战役「对账优化」,2026-09-28,D-592):历史回补执行器某天失败不抛错,失败计数与首例进本轮 summary。
  'recon-backfill': shapeOf<Awaited<ReturnType<typeof runReconBackfillJob>>>()('failedJobs', 'firstError'),
  // T15 第②段(战役「对账优化」,2026-09-29):准调节表 —— SweepFailures 四个键 + 「核不了」张数与首例(卡 §1 第 8 条:核不了要出信号)。
  'recon-balance-sheet': shapeOf<Awaited<ReturnType<typeof runReconBalanceSheetSweep>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError', 'unresolvable', 'firstUnresolvable'),
  'referral-daily': shapeOf<Awaited<ReturnType<typeof settleReferralDailyAll>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError'),
  // 周 / 月两条多两个键(T04,2026-09-13):「本周期经验」重放时场馆解析失败的计数与首例。
  // 生日礼与升级礼金补发不读周期经验,**不许**跟着加 —— 共用的 stipendDegraded 没读它们,这两条的 deepEqual 会红。
  'vip-weekly': shapeOf<Awaited<ReturnType<typeof settleWeeklyStipendAll>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError', 'venueResolveErrors', 'venueFirstError'),
  'vip-monthly': shapeOf<Awaited<ReturnType<typeof settleMonthlyStipendAll>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError', 'venueResolveErrors', 'venueFirstError'),
  'vip-birthday': shapeOf<Awaited<ReturnType<typeof settleBirthdayAll>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError'),
  // T07(2026-09-18,盘点 #15):摘要发送失败记逐项,判据读 itemErrors / firstItemError。
  'risk-sweep': shapeOf<Awaited<ReturnType<typeof runRiskSweeps>>>()('tenantErrors', 'firstError', 'itemErrors', 'firstItemError'),
  // 逐项发钱的第二层(2026-09-05 盘点 #5):判据不再只读租户级字段。
  // 登记在这里的那一刻,tsc 会去核 `itemErrors` / `firstItemError` 真的在这几条任务的
  // **返回类型顶层** —— 计数器只要没把它们摊进 summary,类型层当场红。
  'vip-levelup-backfill': shapeOf<Awaited<ReturnType<typeof backfillLevelUpRewardsAll>>>()(
    'tenantErrors', 'firstError', 'itemErrors', 'firstItemError'),
  // `staleSettling` 是 T03(2026-09-11)补的第四档:审核通过只置「结算中」、派彩交这条任务续跑之后,
  // 「跑完之后仍然卡在结算中」成了一种新的失败,而它**不抛异常**(settleErrors 恒 0)。
  // 登记在这里 = tsc 去核它真在 `LotteryTickSummary` 顶层。
  'lottery-tick': shapeOf<Awaited<ReturnType<typeof runLotteryTick>>>()(
    'settleErrors', 'laneErrors', 'staleClosed', 'staleSettling', 'firstError',
    // T04(2026-09-13):录完号等审核超期 · 结算时场馆解析失败的计数与首例。
    'staleEntered', 'venueResolveErrors', 'venueFirstError',
    // T05(2026-09-18,六合彩结算吞吐):滞留分「卡住 / 积压」两种说法,判据读本轮预算是否用尽。
    'settleBudgetExhausted'),
  // `failed` / `firstError` 是 2026-09-09(T06 / 分诊 C3-13)补的:退款事务撞了唯一约束时,
  // 回查确认那笔钱**没**退到玩家账上才计数。登记在这里 = tsc 去核它们真在返回类型顶层。
  'cryptogame-orphan-sweep': shapeOf<Awaited<ReturnType<typeof sweepOrphanBets>>>()(
    'epochAlert', 'blockedNoEpoch', 'failed', 'firstError',
    // T02(2026-09-15,盘点 #12 · D-245):水位 + 重试名单之后的三种失败。
    'finalStateFailed', 'finalStateFirstError', 'retryListFull', 'retryExpired'),
  // ⚠️ 这一条就是 L-07 的现场:任务返回的是 `HealthTransition['next']`,**不是** transition 本身。
  // 把 `['next']` 去掉(= 当年的写法),下面三个键立刻不在顶层,tsc 红。
  'cryptogame-status-probe': shapeOf<NonNullable<Awaited<ReturnType<typeof probeProviderStatus>>>['next']>()(
    'downSince', 'fails', 'lastError', 'lastErrorKind'),
  'elitehubz-status-probe': shapeOf<NonNullable<Awaited<ReturnType<typeof probeEliteHubzStatus>>>>()(
    'downSince', 'fails', 'lastError', 'lastErrorKind'),
  'cryptogame-game-sync': shapeOf<NonNullable<Awaited<ReturnType<typeof syncUpstreamGames>>>>()(
    'missingFromTheirs', 'coversSkipped'),
  'cryptogame-daily-statement': shapeOf<Awaited<ReturnType<typeof sweepDailyStatements>>>()(
    'failed', 'unresolvable', 'scanned',
    // T02(2026-09-15,盘点 #20):月单拉取失败原来被 catch {} 吞掉。
    'periodsFailed', 'periodsFirstError'),
  // 拉取失败**不在这条判据里**(它由 runEhBetdataPull 抛出去 → ok:false = 红灯);
  // 这里只有「没抛但没干成」的那半。`pruned` 的返回类型本身就是
  // `{deleted;cutoff} | {error}` 的联合,所以 `pruned.error` 由类型层直接证到,不需要 SOURCE_PROOF。
  // `reconcile`(T13 逐笔勾对)同样是 `EhReconcileSummary | {error}` 的联合,与 `pruned` 同一条理由。
  'elitehubz-betdata-pull': shapeOf<Awaited<ReturnType<typeof runEhBetdataPull>>>()('ingest', 'pruned', 'reconcile'),
  'bonus-expire': shapeOf<Awaited<ReturnType<typeof expireDueBonuses>>>()('failed', 'expired'),
  'analytics-archive': shapeOf<Awaited<ReturnType<typeof archiveAnalytics>>>()('backlog', 'deleted'),
  'dispatch-cleanup': shapeOf<Awaited<ReturnType<typeof cleanupDispatchRows>>>()('backlog', 'done', 'failed'),
  'promo-dispatch-backfill': shapeOf<Awaited<ReturnType<typeof dispatchBackfillSweep>>>()('restored'),
  'profile-refresh': shapeOf<Awaited<ReturnType<typeof refreshProfilesAll>>>()(
    'snapshotErrors', 'invalidConfigs', 'tenants', 'scanned'),
  // T13b:发信失败计数(`noticesFailed`)与首例(`noticeFirstError`)也进谓词。
  'solvency-check': shapeOf<Awaited<ReturnType<typeof runSolvencyCheck>>>()('insolvent', 'unverifiedPartialChains', 'noticesFailed', 'noticeFirstError'),
  'system-balance-rollup': shapeOf<Awaited<ReturnType<typeof rollupSystemBalances>>>()('durationMs'),
  // 三方输局补计(2026-09-15,T06)。谓词只读 `failed`/`backlog` 两个字段——
  // `skippedAwaiting`/`skipped`/`accrued` 是常态计数,不参与降级判据。
  'provider-loss-accrual': shapeOf<Awaited<ReturnType<typeof runLossAccrualSweep>>>()('failed', 'backlog'),
};

/** 这几条任务的 `run` 在 `scheduler.ts` 里直接 `return { … }` —— 没有具名函数的返回类型可查。 */
const LITERAL_PROOF: Record<string, string[]> = {
  'detail-archive': ['stuckPending'],
  'table-size-watch': ['tables'],
  'catalog-audit': ['level', 'detail'],
  'cryptogame-order-pull': ['ingest', 'pruned'],
  'backup-watchdog': ['stale', 'detail'],
  'one-time-ops-watch': ['unknown'],
  'ledger-audit': ['level', 'detail'],
  'central-recon': ['mismatches', 'checked'],
};

/** 不来自服务函数、而来自 `scheduler.ts` 里那层 `.catch(e => ({ error }))` 包装的字段。 */
const SOURCE_PROOF: Record<string, Array<{ key: string; needle: string }>> = {
  'elitehubz-catalog-sync': [
    { key: 'error', needle: 'syncEliteHubzCatalog().catch((e) => ({ error:' },
  ],
  'cryptogame-order-pull': [
    { key: 'ingest.error', needle: 'ingestYesterday(now).catch((e) => ({ error:' },
    { key: 'pruned.error', needle: 'pruneOrders(now).catch((e) => ({ error:' },
  ],
};

// ── ③ 接线:`run` 体里必须原样出现的那段表达式 ────────────────────────────────

const VIA: Record<string, string> = {
  'sgpay-order-poll': 'pollSgpayOrders(now)',
  'detail-archive': 'stuckPending',
  'risk-band-refresh': 'refreshRiskBandsAll(now)',
  'user-scoring-refresh': 'refreshScoresAll(now)',
  'user-scoring-review': 'reviewScoresAll(now)',
  'table-size-watch': 'tables: rows.map(',
  'promo-emit-backfill': 'return emitBackfillSweep(now)',
  'elitehubz-catalog-sync': 'return syncEliteHubzCatalog()',
  'session-cleanup': 'return cleanupSessions(now)',
  'catalog-audit': 'runCatalogAudit(',
  'cryptogame-order-pull': 'return { ingest, pruned }',
  'referral-milestone-sweep': 'sweepReferralMilestones()',
  'promo-dispatch': 'return dispatchPendingBatch()',
  'promo-holds-sweep': 'sweepHolds(now)',
  'promo-sweep-settle': 'runPromoSweepExecutor(now)',
  'rebate-daily': 'settleDailyRebateAll(now)',
  'chain-evidence-tron': 'runChainEvidenceSweep(now)',
  'crypto-recon-d01': 'runCryptoReconSweep(now)',
  'crypto-recon-d04': 'runCryptoBalanceScreenSweep(now)',
  'fiat-recon-d05': 'runFiatReconSweep(now)',
  'fiat-recon-d06': 'runFiatBalanceReconSweep(now)',
  'recon-backfill': 'runReconBackfillJob(now)',
  'recon-balance-sheet': 'runReconBalanceSheetSweep(now)',
  'referral-daily': 'settleReferralDailyAll(now)',
  'vip-weekly': 'settleWeeklyStipendAll(now)',
  'vip-monthly': 'settleMonthlyStipendAll(now)',
  'vip-birthday': 'settleBirthdayAll(now)',
  'vip-levelup-backfill': 'backfillLevelUpRewardsAll()',
  'risk-sweep': 'runRiskSweeps()',
  'lottery-tick': 'runLotteryTick(now)',
  'cryptogame-orphan-sweep': 'sweepOrphanBets()',
  // 这一段是 L-07 的修复本体:少了 `?.next`,谓词读的三个键就全在下一层。
  'cryptogame-status-probe': '(await probeProviderStatus())?.next ?? null',
  'elitehubz-status-probe': 'probeEliteHubzStatus(now)',
  'elitehubz-betdata-pull': 'return runEhBetdataPull(now)',
  'cryptogame-game-sync': 'return syncUpstreamGames()',
  'cryptogame-daily-statement': 'sweepDailyStatements({ now })',
  'backup-watchdog': 'backupVerdict(',
  'one-time-ops-watch': 'oneTimeOpsVerdict(await probeOneTimeOps())',
  'ledger-audit': 'runLedgerAudit(',
  'bonus-expire': 'expireDueBonuses(now)',
  // T16(2026-09-25):三态计数四个字段并进同一个 return(consistent/mismatched/unresolvable/pending/objects),
  // 判据读的仍只有 mismatches/checked(LITERAL_PROOF 不变),这里只是 via 锚点要跟着新文本走。
  'central-recon': 'return { instances: instances.length, checked, mismatches, consistent, mismatched, unresolvable, pending, objects };',
  'analytics-archive': 'archiveAnalytics(now)',
  'dispatch-cleanup': 'return cleanupDispatchRows(now)',
  'promo-dispatch-backfill': 'return dispatchBackfillSweep(now)',
  'profile-refresh': 'refreshProfilesAll(now)',
  'solvency-check': 'return runSolvencyCheck()',
  'system-balance-rollup': 'return rollupSystemBalances()',
  'provider-loss-accrual': 'runLossAccrualSweep(now)',
};

// ── scheduler.ts 取段 ────────────────────────────────────────────────────────

/**
 * 某条 job 的整段(到**下一条** job 的 `key:` 为止;告警行的 `key:` 缩进更深,不会误伤)。
 *
 * **最后一条任务要在 `JOBS` 数组的 `];` 处收住** —— 不收的话它会一路切到文件末尾,
 * 把后面那些辅助函数里的 `return { … }` 当成这条任务的返回值(写这条守卫时当场撞到:
 * `detail-archive` 因此被判成返回 `{ provider, open, state }`)。
 */
function jobRegion(key: string): string {
  const start = SCHED.indexOf(`\n    key: '${key}',`);
  assert.ok(start >= 0, `scheduler.ts 里没有缩进 4 格的 key: '${key}' —— DEGRADED_OF 指着一条不存在的任务`);
  const arrayEnd = SCHED.indexOf('\n];', start);
  assert.ok(arrayEnd > start, `scheduler.ts 的 JOBS 数组结尾 \`];\` 找不到 —— 取段锚点失效了`);
  const next = SCHED.indexOf(`\n    key: '`, start + 1);
  return SCHED.slice(start, next > start && next < arrayEnd ? next : arrayEnd);
}

/** 那条 job 的 `run` 体。 */
function runBody(key: string): string {
  const seg = jobRegion(key);
  const i = seg.search(/\n {4}(async run\(|run:|run\()/);
  assert.ok(i >= 0, `${key} 这条任务里找不到 run —— 取段锚点失效了,不是「代码没问题」`);
  return seg.slice(i);
}

/** `run` 里最后一个 `return { … }` 的**顶层**键(嵌进一层的字段切不出来,这正是要的)。 */
function returnedLiteralKeys(key: string): string[] {
  const body = runBody(key);
  const i = body.lastIndexOf('return {');
  assert.ok(i >= 0, `${key} 的 run 里没有 \`return {\` —— 它不再直接返回对象字面量,这条登记要改成 TYPE_PROOF`);
  const open = i + 'return '.length;
  let depth = 0, end = -1;
  for (let p = open; p < body.length; p++) {
    if (body[p] === '{') depth++;
    else if (body[p] === '}') { depth--; if (depth === 0) { end = p; break; } }
  }
  assert.ok(end > 0, `${key}: \`return {\` 的花括号没配平,取段失败`);
  const inner = body.slice(open + 1, end);
  const segs: string[] = [];
  let buf = '', d = 0;
  for (const ch of inner) {
    if ('{(['.includes(ch)) d++;
    else if ('})]'.includes(ch)) d--;
    if (ch === ',' && d === 0) { segs.push(buf); buf = ''; continue; }
    buf += ch;
  }
  segs.push(buf);
  return segs
    .map((s) => s.replace(/\/\/.*$/gm, '').trim())
    .filter((s) => s && !s.startsWith('...'))
    .map((s) => {
      const m = /^([A-Za-z_$][\w$]*)/.exec(s);
      assert.ok(m, `${key}: 从 \`${s.slice(0, 40)}\` 里切不出键名`);
      return m![1];
    });
}

// ── 前置断言:扫描面 / 登记面没塌 ────────────────────────────────────────────

test('前置:DEGRADED_OF 至少 30 条,且每一条都恰好有一种形状证明(不许漏登记,也不许两边都登)', () => {
  const keys = Object.keys(DEGRADED_OF);
  assert.ok(keys.length >= 30, `DEGRADED_OF 只剩 ${keys.length} 条 —— 登记面塌了,下面的逐条断言会集体空转`);
  for (const k of keys) {
    const kinds = [k in TYPE_PROOF, k in LITERAL_PROOF].filter(Boolean).length;
    assert.equal(kinds, 1,
      `${k}:形状证明有 ${kinds} 处(应恰好 1 处)—— 新增降级判据时必须同时在 TYPE_PROOF 或 LITERAL_PROOF 里登一条,否则这个谓词读的字段没有任何东西在核`);
    assert.ok(VIA[k], `${k}:没登记 via —— 那样就无法证明这个谓词吃的是这条任务的返回值`);
  }
  for (const k of [...Object.keys(TYPE_PROOF), ...Object.keys(LITERAL_PROOF), ...Object.keys(VIA), ...Object.keys(SOURCE_PROOF)]) {
    assert.ok(k in DEGRADED_OF, `登记表里的 ${k} 不在 DEGRADED_OF —— 判据删了登记没跟,下一个人会以为它还在守`);
  }
});

test('前置:Proxy 真的观测得到字段(观测器自己坏了 = 下面每一条都恒绿)', () => {
  const reads = readsOf((s) => (s as { a?: { b?: number } })?.a?.b === 1 ? 'x' : null);
  assert.deepEqual(reads, ['a', 'a.b'], '观测器没记到嵌套路径 —— 它坏了,不是谓词没读');
  assert.deepEqual(readsOf(() => null), [], '一个字段都不读的谓词不该被记出东西');
});

// ── 逐条(纪律 ②⁷:一条一个 test,删掉任一条登记都会各自红)────────────────────

for (const jobKey of Object.keys(DEGRADED_OF)) {
  test(`形状契约 · ${jobKey}:谓词读的每个字段都在这条任务真实返回值里,且它吃的确实是这条任务的返回值`, () => {
    // 两种读者各观测一次取并集(2026-09-18 T10):`lottery-tick` 在中心托管下不读待录号 / 待审核 / 滞留那几个字段
    // (四档不进平台文案,D-308),只看本机那一份会把「实例形态照旧读它们」这一半漏掉。并集仍要**恰好等于**登记,
    // 所以任一形态多读一个没登记的字段照样红。
    const reads = [...new Set([...readsOf(degradedTable('instance')[jobKey]), ...readsOf(degradedTable('central')[jobKey])])].sort();
    assert.ok(reads.length > 0, `${jobKey} 的谓词一个字段都没读 —— 它不可能报出任何降级`);

    // ③ 接线:谓词吃的是谁的返回值
    const body = runBody(jobKey);
    assert.ok(body.includes(VIA[jobKey]),
      `${jobKey} 的 run 体里找不到 \`${VIA[jobKey]}\` —— 任务换了返回来源,而下面的形状证明还钉在旧的那个上(这正是 L-07 的形态)`);

    // ② 形状:类型层 / 字面量层 / 包装层,三者的并集要**恰好等于**谓词读的顶层字段
    const proven = new Set<string>();
    const declared = TYPE_PROOF[jobKey] ?? LITERAL_PROOF[jobKey];
    for (const k of declared) proven.add(k);
    for (const s of SOURCE_PROOF[jobKey] ?? []) {
      assert.ok(body.includes(s.needle),
        `${jobKey}:字段 \`${s.key}\` 靠 scheduler.ts 里的 \`${s.needle}…\` 那层包装产生,而那段包装不在了 —— 谓词从此恒定读不到它`);
      proven.add(s.key.split('.')[0]);
    }
    if (jobKey in LITERAL_PROOF) {
      const literal = returnedLiteralKeys(jobKey);
      for (const k of LITERAL_PROOF[jobKey]) {
        assert.ok(literal.includes(k),
          `${jobKey}:谓词读顶层字段 \`${k}\`,而 run 返回的对象字面量顶层只有 [${literal.join(', ')}] —— 嵌进一层或改名了,这盏灯从此不会亮`);
      }
    }
    assert.deepEqual(topLevel(reads), [...proven].sort(),
      `${jobKey}:谓词实际读的顶层字段与登记的形状证明对不上。左边是 Proxy 观测出来的真实读取,右边是登记 —— 谓词加读了新字段就要在 TYPE_PROOF / LITERAL_PROOF / SOURCE_PROOF 里补上,补的那一刻 tsc 或字面量解析会去核它真的存在`);
  });
}

// ── 已知软点的单独补丁:带索引签名的 summary(裁定 D-19,2026-09-04)────────────────
//
// `SgpayPollSummary` 上有一条 `[k: string]: number` —— 于是 **tsc 认为任何字段名都存在**,
// 上面那条 `shapeOf<T>()` 的类型断言对它**拦不住写错字段名**(全表 33 条里只有这一条如此)。
// 补一条源码级断言:这三个键必须是**显式声明**的,不是靠索引签名兜的。
//
// 逐键各一条(纪律 ②⁷):合并成「三个键至少有一个显式声明」的话,删掉其中两个照样绿。
// 键从 `TYPE_PROOF` 取,**不在这里重打一遍** —— 重打一份必然与上面那份漂。
// 索引签名将来被去掉(那件事转给了法币充值那条线)之后,这条断言依旧成立,不用回来改。

const SGPAY_KEYS = TYPE_PROOF['sgpay-order-poll'];

test('前置:sgpay 那条的键清单没塌(它是本文件唯一一条走源码补丁的)', () => {
  assert.deepEqual([...SGPAY_KEYS].sort(), ['backlog', 'errors', 'scanned'],
    'TYPE_PROOF 里 sgpay-order-poll 的键变了 —— 下面几条按键生成的断言要跟着看一眼');
});

for (const key of SGPAY_KEYS) {
  test(`软点补丁 · SgpayPollSummary.${key} 必须是显式声明的字段(不许靠 [k: string] 索引签名兜着)`, () => {
    // regionFrom:锚点没了要炸,不能切出空串让下面的正则恒真(纪律 ②ᵃ)。
    const decl = regionFrom(
      readFileSync(join(ROOT, 'src/lib/sgpayPoll.ts'), 'utf8'),
      'export interface SgpayPollSummary {', '\n}', 'SgpayPollSummary 声明',
    );
    // 把索引签名整行剔掉 —— 留着它,下面的正则会被 `[k: string]: number` 里的 `string:` 干扰吗?
    // 不会;剔掉是为了让「显式声明」这件事在语义上成立:靠索引签名兜着的键不算声明过。
    const explicit = decl.split('\n').filter((l) => !/\[\s*\w+\s*:\s*string\s*\]\s*:/.test(l)).join('\n');
    assert.ok(explicit.replace(/\s/g, '').length > 40, '剔掉索引签名之后声明几乎空了 —— 取段或过滤写错了,不是代码没问题');
    // 左边界防「别的名字的前缀/后缀」:`backlogTotal:` 不该算作声明了 `backlog`
    //(`backlog` 后面跟的是 `T` 不是 `:`,所以 `\s*:` 自然不匹配);左边界挡住 `xbacklog:`。
    assert.match(explicit, new RegExp(`(^|[{;\\s])${key}\\s*:`, 'm'),
      `SgpayPollSummary 里没有显式声明 ${key} —— 它现在只靠 [k: string]: number 兜着,`
      + `写错字段名时 tsc 不会红,而这条任务的降级判据正是按名字读它的(那盏灯会永远不亮)`);
  });
}
