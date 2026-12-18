import { prisma } from './prisma';
import { dispatchPendingBatch, cleanupDispatchRows } from './promoDispatch';
import { emitBackfillSweep, dispatchBackfillSweep } from './promoBackfill';
import { archiveAnalytics } from './analyticsArchive';
import { pruneAcquisitionTouches } from './acquisition';
import { pollSgpayOrders } from './sgpayPoll';
import { archiveLlmUsage } from './llm/archive';
import { archiveLlmTraces } from './llm/trace';
import { cleanupLoginEvents } from './loginAlert';
import { ensurePromoSubscribers } from './promoSubscribers';
import { expireDueBonuses } from './bonus';
import { sweepHolds } from './promoWithdrawalHolds';
import { sweepBoosts } from './promoBoost';
import { runLossAccrualSweep } from './lossAccrual';
import { runRiskSweeps } from './risk';
import { secretHealthWatchdog } from './secretHealth';
import { refreshTokenRegistry } from './tokenRegistry';
import { refreshRiskBandsAll } from './riskProfile';
import { refreshProfilesAll } from './profileRefresh';
import { refreshScoresAll, reviewScoresAll } from './scoringEngine';
import { runPromoSweepExecutor } from './promoSweepExecutor';
import { sweepOrphanBets } from './cryptogameRecon';
import { probeProviderStatus, syncUpstreamGames } from './cryptogameHealth';
import { probeEliteHubzStatus } from './elitehubzHealth';
import { watchEgressIp } from './elitehubzIpWatch';
import { sweepDailyStatements } from './cryptogameSettlement';
import { ingestYesterday, pruneOrders } from './cryptogameOrders';
import { syncEliteHubzCatalog } from '@/integrations/elitehubz/catalog';
import { ehConfigured } from '@/integrations/elitehubz/client';
import { runEhBetdataPull } from './elitehubzOrders';
import { syncCryptoGameCatalog } from './providerGames';
import { settleDailyRebateAll } from './rebateAccrual';
import { settleReferralDailyAll } from './referralDaily';
import { sweepReferralMilestones } from './referrals';
import { settleWeeklyStipendAll, settleMonthlyStipendAll, settleBirthdayAll, backfillLevelUpRewardsAll } from './vipRewards';
import { runLotteryTick } from './lottery';
import { runRecon } from './centralRecon';
import { DEGRADED_OF } from './cronDegraded';
import { PROVIDER_SKIPPED, PROVIDER_SKIPPED_MARKER } from './cronSpec';
import { runsWhenDisabled, resolveSyncIntervalMs, CATALOG_SYNC, SYNC_INTERVAL_FIELD, type IntegrationState } from './providerIntegrationSpec';
import { providerEnabled, providerState, warmProviderIntegrations, getProviderIntegration } from './providerIntegration';
import { reportCondition } from './opsAlert';
import { backupVerdict } from './opsAlertSpec';
import { oneTimeOpsVerdict } from './oneTimeOpsSpec';
import { probeOneTimeOps } from './oneTimeOps';
import { runLedgerAudit } from './ledgerAudit';
import { openLedgerAuditExceptions } from './ledgerAuditExceptions';
import { runCatalogAudit } from './catalogAudit';
import { cleanupSessions } from './sessionCleanup';
import { catalogAuditFindings, catalogAuditLevel, catalogAuditDetail } from './catalogAuditSpec';
import { rollupSystemBalances } from './systemBalanceRollup';
import { runSolvencyCheck } from './solvency';
import { retentionCutoff } from './detailRetention';
import { runReconExceptionEscalationSweep } from './reconExceptionEscalate';
import { runChainEvidenceSweep } from './chainEvidence';
import { runCryptoReconSweep } from './cryptoRecon';
import { runCryptoBalanceScreenSweep } from './cryptoBalanceScreen';
import { runFiatReconSweep } from './fiatRecon';
import { runFiatBalanceReconSweep } from './fiatBalanceRecon';
import { runReconBalanceSheetSweep } from './reconBalanceSheet';
import { runReconBackfillJob } from './reconBackfill';

// In-process recurring-job registry. There is no cron/queue middleware: the
// always-on deposit-watcher tick (`/api/internal/watch`, POSTed by
// scripts/worker.mjs every ~15s) calls runDueJobs() once per tick. Each job
// declares its own interval and self-throttles via a SystemState `cron:<key>` row
// — updatedAt is the last-run baseline, value is the last outcome (JSON string).
//
// Concurrency/idempotency: a job is *claimed* with an atomic conditional update
// (updateMany where updatedAt < threshold) so an overlapping tick — or a second
// app instance — can never double-run the same due job. The claim bumps updatedAt
// immediately (occupies the slot) before the work starts.

export interface Job {
  key: string;
  /**
   * 人话名字,给**服务状况页**显示用。
   *
   * 2026-08-03 盘点查出:那一页的标题写着「后台定时任务与外部依赖的运行状态」,
   * 而它只看四个常驻进程,**21 条定时任务一条都没看过** —— 运营据此判断「系统在正常跑」,
   * 依据却与定时任务无关。补显示的前提是每条任务有个运营看得懂的名字:
   * `promo-emit-backfill` 对运营不构成信息。
   */
  name: string;
  intervalMs: number;
  /**
   * 慢任务告警阈值(§3.2,2026-08-25)。超过它**只发 warn 告警,不打断任务**。
   * 缺省 SLOW_JOB_MS(5 分钟)。阈值依据是实测不是拍脑袋(scripts/measure-jobs.ts,
   * 2026-08-25 在 betting_test 记过一轮):纯数据库任务全部毫秒级;上 10 秒的只有
   * 外部 HTTP 类(cryptogame-order-pull ~10s、status-probe ~5s、elitehubz 同步更久),
   * 而它们的耗时由各自的 fetch 超时封顶。所以先统一用缺省;哪条任务真的天然慢
   * (将来上量后重测),在它自己身上覆写 —— 别抬高全局阈值,
   * 阈值是「不正常」的定义,跟着最慢的那条走就永远不响。
   */
  slowMs?: number;
  /**
   * 这条任务的出站对象(供应商键,如 `'cryptogame'`;2026-09-04 供应商接入面 task-05)。
   * 设了它,调度器在认领之后、跑之前按 `providerIntegrationSpec.OUTBOUND_CLASS` 分流:
   * **玩法侧**且供应商此刻开不了新局 → 跳过,写中性 outcome(`skipped`);**结清侧** → 无条件继续,连开关都不看。
   * 分类表只有 task-01 那一份,这里不写第二份。漏设的后果是「照常跑」—— 归错代价不对称,漏登记宁可多跑;
   * `test/schedulerOutbound.test.ts` 按 `*_PROVIDER` 前缀抓漏设。
   */
  provider?: string;
  run(now: Date): Promise<unknown>;
}

// 「跑完了但没干成事」的判据**不写在这里**,写在 `cronDegraded.ts` 的 `DEGRADED_OF` 表里,
// 按 job key 查。两个理由(详见那个文件的头注释):
// ① 本文件的引用链上有 `server-only`,判据留在这里就只能 grep 源码,而 grep 证明不了
//    谓词此刻会不会返回非 null(纪律 ②ˣ);
// ② 按 key 查表时,守卫可以断言「表里每个 key 都是真任务」—— 写成每条任务上的可选字段,
//    重构中删掉它不会有任何东西红。
const HOUR = 3_600_000;

export const JOBS: Job[] = [
  {
    // L2 emit 补漏 + 差异告警(#166):源表↔事件 anti-join。#163 后 emit 与业务同事务,
    // 缺口理论为 0 —— summary.total > 0 即 bug 信号(SystemState → 服务状况页)。
    key: 'promo-emit-backfill',
    name: '事件补漏与差异告警',
    intervalMs: 10 * 60_000,
    async run(now) { ensurePromoSubscribers(); return emitBackfillSweep(now); },
    // 上一行注释里那句「total > 0 即 bug 信号」在此之前**没有任何消费方** ——
    // 信号写进了 SystemState,而服务状况页只看 ok,恒绿。
  },
  {
    // 三方注单明细拉取(2026-08-03,PRD `2026-08-03-cryptogame-order-ingest.md`)。
    // 我方对 cryptogame 厅此前只有金额与局号,不知道玩家押的是什么 —— 补这一课。
    // **保留期清理搭在同一趟车上**:与行为埋点归档同一模式,「不做完归档不算交付」;
    // 单开一条只是多一个会被漏跑的东西。
    // 拉取失败不影响清理:两段各自 catch,一段挂了另一段照跑(否则对方接口一抖,
    // 保留期清理就跟着停,表悄悄涨)。
    key: 'cryptogame-order-pull',
    name: '三方注单明细拉取 + 保留期清理',
    provider: 'cryptogame',
    intervalMs: 24 * HOUR,
    async run(now) {
      const ingest = await ingestYesterday(now).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
      const pruned = await pruneOrders(now).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
      return { ingest, pruned };
    },
    // 上面两个 catch 把失败变成了**正常返回值**,外层于是恒记 `ok: true`。
    // 这条任务一天只跑一次,对方接口挂掉时的表现是:注单表一条不涨、零报错、页面全绿。
  },
  {
    // EliteHubz 目录同步(2026-08-17)。真拉接口(2000+ 款),不是种子表。
    // 未配置的实例返回 skipped —— cronDegraded 对这个形态不标黄(正常的不许黄)。
    key: 'elitehubz-catalog-sync',
    name: '三方目录同步(EliteHubz)',
    provider: 'elitehubz',
    intervalMs: 24 * HOUR,
    async run() {
      if (!ehConfigured()) return { skipped: 'not_configured' };
      // catch 成返回值(拉挂不该抛穿调度器),但 error 字段在 DEGRADED_OF 登记了判据 —— 会黄,不是恒绿
      return syncEliteHubzCatalog().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
    },
  },
  {
    // EliteHubz 注单拉取(第二份账)+ 保留期清理(T12,PRD §3.7 B1)。
    // 在此之前这家**只有我方一份账**:对方多扣一笔、漏派一笔,我方账面全平、零信号。
    // 每天拉**前一日**(GMT+0 自然日,P-11);逐笔勾对是 T13,日汇总是 T14。
    key: 'elitehubz-betdata-pull',
    name: '三方注单拉取(EliteHubz)+ 保留期清理',
    provider: 'elitehubz',
    intervalMs: 24 * HOUR,
    async run(now) {
      if (!ehConfigured()) return { skipped: 'not_configured' };
      // **两段各自 catch、都跑完,拉取的错最后抛出去** —— 判据写在 `runEhBetdataPull` 里:
      // 「一段挂了另一段照跑」不等于「拉不到也记 ok」。cryptogame-order-pull 当年就是后者,
      // 对方接口挂一个月而服务状况页恒绿。清理自己失败只标黄(见 DEGRADED_OF)。
      return runEhBetdataPull(now);
    },
  },
  {
    // EliteHubz 在线拨测(供应商接入面 task-08,盘点 #4):此前这家只有每日目录同步,对方挂了要等一天、
    // 信号还只是「目录没同步」。签名只读 POST /api/sm/services/providers,60s 一次,连续 3 次失败判不可用
    //(状态机与 cryptogame 共用 `providerProbeSpec`)。凭据未配 no-op;后台关闭 / 总闸时由出站分类表分流跳过。
    key: 'elitehubz-status-probe',
    name: 'EliteHubz 游戏方在线探测',
    provider: 'elitehubz',
    intervalMs: 60_000,
    async run(now) {
      // 出站 IP 核对搭这趟车(T16,2026-09-06),不另开任务:出站 IP 只在进程换了机器时才变,而调度器
      // 按库里的上次运行时间节流、进程重启不会让一条 24h 任务提前跑 ——「启动时查一次」在调度器里没有载体;
      // 这里 60s 一轮 + 进程内记忆 = 每个进程起来一分钟内必查一次、之后零开销。它自己兜异常、不影响拨测结果。
      await watchEgressIp(now);
      return probeEliteHubzStatus(now);
    },
    // 返回摊平的 HealthState;测出对方挂了由 `cronDegraded` 渲成黄灯 + 走告警通道。
  },
  {
    // 投递行清理(2026-08-03 盘点补)。这张表的写入频率与投注量同阶,是全库增长最快的一处,
    // 而它的保留策略此前**只写在 schema 的索引注释里**,没有任何代码在执行。
    // 只删终态(done / failed),在途行一律不碰 —— 删一条 pending = 静默丢掉一次发放。
    key: 'dispatch-cleanup',
    name: '投递记录清理',
    intervalMs: 24 * HOUR,
    async run(now) { return cleanupDispatchRows(now); },
  },
  {
    // 行为埋点归档(地基批 3):超保留期的 telemetry 原始行 → UserDayStat 日聚合 → 删原始行。
    // **只删 telemetry 档**(判据派生自事件注册表的 tier,不是手抄的 type 列表)——
    // 资金类事件永不删。一天跑一次即可:保留期是 90 天量级,没有时效性。
    // 漏跑的静默形态 = 事件表无限涨,所以它进了 handover 的「漏了会静默失效」那节。
    // **获客来源的 180 天清理搭在同一趟车上**(获客采集批):同样是「保留期到了就删」,
    // 同样一天一次,单独开一条只是多一个会被漏跑的东西。匿名标识也是 180 天且**不续期**,
    // 两边同时到期 —— 错开的话会出现「标识还认得这个人、但他的历史已被删光」。
    key: 'analytics-archive',
    name: '行为数据归档 + 获客记录清理',
    intervalMs: 24 * HOUR,
    async run(now) {
      const summary = await archiveAnalytics(now);
      return { ...summary, acquisitionPruned: await pruneAcquisitionTouches(now) };
    },
  },
  {
    // 大模型用量归档(LLM 管道批):超保留期(默认 90 天)的调用明细 → 月度聚合 → 删明细。
    // 与上面那条同一形态、同一理由:**只增不删的表,保留策略与表同批交付**。
    // 漏跑的静默形态 = 流水表无限涨,所以它同样要进 handover 的「漏了会静默失效」那节。
    key: 'llm-usage-archive',
    name: '大模型用量归档',
    intervalMs: 24 * HOUR,
    async run(now) { return archiveLlmUsage(now); },
  },
  {
    // AI 调用留痕清理(画像摘要批):超保留期(默认 30 天)的留痕直接删,**不聚合** ——
    // 留痕的价值全在原文里,聚合成计数之后它就是用量表的劣质副本,而用量表已经有了。
    // 比用量归档更急:它存全文,体积大一个量级。
    key: 'llm-trace-cleanup',
    name: '大模型调用留痕清理',
    intervalMs: 24 * HOUR,
    async run(now) { return archiveLlmTraces(now); },
  },
  {
    // 登录记录清理(异地/新设备提醒批,2026-08-06):超保留期(租户可配,默认 180 天)的行直接删。
    // **按租户各自的配置删**,不一刀切 —— 一刀切的话租户把保留期调长了也不生效。
    key: 'login-event-cleanup',
    name: '登录记录清理',
    intervalMs: 24 * HOUR,
    async run(now) { return cleanupLoginEvents(now); },
  },
  {
    // 会话与一次性令牌的保留期清理(2026-08-29)。三张表此前**只增不减** ——
    // 上线后每个玩家每次登录一行,而 data-model §3.4 的保留策略不含它们。
    //
    // ⚠️ **不是「过期即删」**:多账号风控按会话的 IP/UA 找关联账户、客服核身看最近登录,
    // 两者都不筛 `expiresAt`。保留期由 `keepDaysFor()` 按各租户实际配的风控窗口动态算 ——
    // 硬编码一个数的话,配了长窗口的租户会被悄悄削掉证据面,而这件事不报错。
    key: 'session-cleanup',
    name: '会话与令牌清理',
    intervalMs: 24 * HOUR,
    async run(now) { return cleanupSessions(now); },
  },
  {
    // L2 dispatch 补漏(#166):事件行↔投递行 anti-join(已注册订阅者)。
    key: 'promo-dispatch-backfill',
    name: '事件投递补漏',
    intervalMs: 5 * 60_000,
    async run(now) { ensurePromoSubscribers(); return dispatchBackfillSweep(now); },
  },
  {
    // L2 批模式投递(ADR-23):扫 EventDispatch(pending) → 调订阅者 → 标 done。
    // claim() 单赢家 = 天然防多实例双跑;至少一次,重复由订阅者锚兜住。
    // summary 里的 failedTotal 经 SystemState 上服务状况页 —— >0 就该有人看。
    // ⚠️ 勘误(2026-08-06):上面这句「上服务状况页」在此之前**不成立** —— 那一页只看
    // `ok`,而本任务从不抛异常,于是恒绿。`degradedOf` 补上了这条路径。
    key: 'promo-dispatch',
    name: '活动事件投递',
    intervalMs: 15_000,
    async run() {
      ensurePromoSubscribers(); // 注册表是进程内状态,投递前必须已注册(否则行判"订阅者未注册"进重试)
      return dispatchPendingBatch();
    },
    // `failedTotal` 是**队列里累计的终态失败**(不只本轮),所以它非 0 就是"有发放永久没落地"。
  },
  // (退役批次2)'cashback-settle' 已删除 —— 返现唯一执行体是 'promo-sweep-settle'。
  {
    // Forfeit ACTIVE bonus grants past their expiry so locked funds don't linger
    // until the owner next reads their bonus panel (the lazy expireUserBonuses
    // path stays as a read-time backstop for exactness).
    key: 'bonus-expire',
    name: '奖金到期作废',
    intervalMs: 10 * 60_000,
    run: (now) => expireDueBonuses(now),
  },
  {
    // 出款条件义务的清理(2026-09-11,积木台批 2):时间锁到点、稽核义务到期、打码已打够,
    // 批量落成终态。**它只影响界面上看起来干不干净** —— 放不放行由提现路径按现值现算,
    // 所以这个任务停摆不会让任何玩家多背一天义务,也不会让谁被错误放行
    // (口径写在 `promoWithdrawalHolds.ts` 文件头③)。
    key: 'promo-holds-sweep',
    name: '出款条件清理',
    intervalMs: 15 * 60_000,
    run: (now) => sweepHolds(now),
  },
  {
    // 返水/返佣加成额度的清理(2026-09-12,积木台批 4b):兜底止期到了、额度没用完的行
    // 落成 EXPIRED。**与出款条件那条同一条家法** —— 谁此刻有加成由 `activeBoostOf`
    // 按现值现算(状态/止期/剩余额度三样都在纯层判),所以这个任务停一天不会让任何人
    // 多拿一天加成;它管的只是界面与对账看到的状态干不干净。
    key: 'promo-boost-sweep',
    name: '活动加成清理',
    intervalMs: 15 * 60_000,
    run: (now) => sweepBoosts(now),
  },
  {
    // 三方输局补计(2026-09-15,战役「三方游戏修复」T06,PRD `2026-09-15-
    // provider-loss-accrual.md` §3.3):cryptogame(全部)与 EliteHubz 的 JILI/JDB
    // 只在派彩时给结算信号,全输局天然不产生任何「整局结算」事件 —— 返佣与「输了才发」
    // 类活动因此永远拿不到这批局。这个任务把「输光了」这件事本身补成一条会发的事件。
    key: 'provider-loss-accrual',
    name: '三方输局补计',
    intervalMs: 10 * 60_000,
    run: (now) => runLossAccrualSweep(now),
  },
  {
    // Settle daily-mode VIP 打码返水 for all tenants (each settles yesterday in its
    // own tz). 返水开关关闭的时段不结,补结按「开着的日子」数(PRD 2026-09-17-switch-off-no-backfill).
    // Idempotent per (user, dateKey, group) — hourly runs no-op once done,
    // so rebate lands within ~1h of each tenant's midnight.
    key: 'rebate-daily',
    name: '返水日结',
    intervalMs: HOUR,
    run: (now) => settleDailyRebateAll(now),
  },
  {
    // 链上独立取数 · TRON + EVM 同源(战役「对账优化」T7a 起 TRON、T7e 补 Ethereum/Arbitrum,
    // PRD 2026-09-22-reconciliation-system §2.2.3/§2.2.4):同一个 `runChainEvidenceSweep`
    // 内部按 `networkConfig(network).family` 分派到 TRON 或 EVM 各自的 IO 实现,任务 key 未改名
    // (改名要动 `cronDegraded*`/`jobAreas.ts` 等多处登记键,风险大于收益),**展示名已从「TRON 同源」
    // 改为「TRON + EVM 同源」**——否则服务状况页会让运营误以为这条任务仍只覆盖 TRON。
    // 每小时一轮,内部按各租户时区判「昨天的窗口已过日界 + 1 小时」(照 rebate-daily 的做法);
    // 幂等按 (租户,维度,窗口) 已有 ReconRun 就不重跑。只写证据/健康表,从不建单、从不入账
    // (`test/reconExceptionImportGuard.test.ts` 钉着它不许 import 记账执行层与扫链本体)。
    key: 'chain-evidence-tron',
    name: '链上独立取数(TRON + EVM 同源)',
    intervalMs: HOUR,
    run: (now) => runChainEvidenceSweep(now),
  },
  {
    // 加密链上勾对:充值 D01 · 出款 D02 · 归集反向 D03 · 三方闭合 D20(T8a 第②段 / T8b / T8c,
    // 战役「对账优化」,PRD 2026-09-22-reconciliation-system §3.1–§3.3/§3.9)。每小时一轮,两段:
    // ① 定时轮:按各租户时区判断昨天的窗口,同一网络内 D01 → D02 → D03 **各自独立短路**
    //    (幂等按 (租户, `<维度>:<网络>`, 窗口, 轮次 `SCHEDULED`) 已有 `ReconRun` 就跳过本维度;
    //    取数层该窗口还没有 `ReconRun` 也只跳过本维度、等下一轮 —— 不连带跳过另外两个,T8e);
    // ② 到期复核(T8c):回看 8 天内已到期的 T+1 / T+7,缺哪个维度的该轮次结论就先重新取数、再只对它复核,
    //    幂等按 (租户, 维度, 窗口, 轮次 `RECHECK_T1` / `RECHECK_T7`)。
    // 只写 `ReconException`(经 `openOrRecur`)与 `ReconCircuitBreak`,从不入账、从不改余额
    // (`test/reconExceptionImportGuard.test.ts` 钉着它不许 import 记账执行层)。
    key: 'crypto-recon-d01',
    name: '加密充值链上勾对(D01)',
    intervalMs: HOUR,
    run: (now) => runCryptoReconSweep(now),
  },
  {
    // 加密地址余额筛查与代币冻结检查(D04)(T8d,战役「对账优化」D-517,PRD 2026-09-22-reconciliation-system
    // §2.2.6/§3.4)。每小时一轮、每天每 (租户, 网络) 只真跑一次:按租户时区,日界 + 1 小时后跑前一天的窗口,
    // 幂等按 (租户, `D04:<网络>`, 窗口, `SCHEDULED`) 已有 `ReconRun` 就跳过。读「真收到过钱的充值地址」与国库地址的
    // 实际余额(EVM 按块聚合读、TRON 过共享节流闸,每轮有读预算、没轮到的按轮转下一轮接着读),和「按我方记录应有」比:
    // 不等只计「覆盖存疑」+ 写观测、不建单;发行方冻结 → `token_frozen` 严重单。**与 `crypto-recon-d01` 分开**:
    // 读余额的节奏与失败面和逐笔勾对不同,混在一个任务里一方拖垮另一方。从不入账、从不改余额(import 守卫钉着)。
    key: 'crypto-recon-d04',
    name: '加密地址余额筛查与冻结检查(D04)',
    intervalMs: HOUR,
    run: (now) => runCryptoBalanceScreenSweep(now),
  },
  {
    // 法币逐笔复核(D05)与法币三方闭合(D20)(T10a,战役「对账优化」,PRD 2026-09-22-reconciliation-system
    // §3.5/§2.0.3)。每小时一轮:补扫过去 8 天内到期未复核的 (窗口, T+1/T+7/月末),窗口按通道日切
    // (SGPay UTC+8)。查单与到账兜底轮询共用请求层按商户号的 2 秒间隔闸(复核低优先级,轮询先走),
    // 每轮查单预算 600 次,没查到的计核不了、下一轮接着查。只写 `ReconObservation`/`ReconRun`/
    // `ReconException`/`ReconCircuitBreak`,从不入账、从不改余额与订单(import 守卫钉着)。
    key: 'fiat-recon-d05',
    name: '法币逐笔复核(D05)',
    intervalMs: HOUR,
    run: (now) => runFiatReconSweep(now),
  },
  {
    // 法币商户余额日快照 + 粗核(D06)(T10c,战役「对账优化」,PRD 2026-09-22-reconciliation-system §3.6)。
    // 每小时一轮:通道日界(SGPay UTC+8)后 30 分钟起,今天还没有快照就查一次余额写一张(失败下一小时重试,
    // 试到当天结束);相邻两天两张快照之间对「对方余额变化」与「我方按 creditedAt 入账的 Σ(实付 − 手续费)」,
    // 容差 = 笔数 × 1 分,超了先等下一窗口合并重判(边界漂移),仍超建 balance_up / balance_down(严重、
    // 不自愈、不接熔断)。查余额与查单共用按商户号的 2 秒间隔闸(低优先级)。从不入账、从不改余额与订单。
    key: 'fiat-recon-d06',
    name: '法币余额粗核(D06)',
    intervalMs: HOUR,
    run: (now) => runFiatBalanceReconSweep(now),
  },
  {
    // 准调节表(D22 资产端账实相符 / D23 通道余额调节表)(T15 第②段,战役「对账优化」,PRD §4.8 · D-599 / D-600)。
    // 每小时一轮、每 (租户, 通道, 日) 定时轮只落一行:加密与 D04 同一个窗口(租户日界 + 1 小时后算前一天,等当天 D04
    // 结论出来,最多等到窗口日结束后 12 小时),钉块读国库、逐币落余额快照,算「我方应有 ± 调节项 ⇔ 对方」;法币等 D06
    // 当天快照拍了再算(链式)。不平建严重 recon_unbalanced(每通道每日一张);核不了不建单,但计数进本轮 summary →
    // `cronDegraded.ts` 判黄灯 + 数据源健康记一次非 ok(不静默)。差错单有人处置后对不平那天重算,平了由自愈巡检关单。
    // 从不入账、从不改余额 / 订单 / 提现 / 归集(`test/reconExceptionImportGuard.test.ts` 钉着自愈读侧)。
    key: 'recon-balance-sheet',
    name: '准调节表(D22 / D23)',
    intervalMs: HOUR,
    run: (now) => runReconBalanceSheetSweep(now),
  },
  {
    // 对账历史回补执行器(T9c 第②段,战役「对账优化」,D-580 · D-581)。运营在对账页发起「一条链 / 一个法币通道 ×
    // 一段日期」的回补任务(`/api/admin/reconciliation/backfill`),这条任务每次只推进**全平台最早那个未结束任务的一个
    // 窗口日**:加密 = 取数 + D01–D03 同一次调用,法币 = D05(D21 随它),结论行轮次 `BACKFILL`。
    // **频率与现有对账任务同级(每小时)**:取数预算是按轮给的(每调一次单窗口函数就花一轮的量),与定时轮 / 复核轮
    // 共用同一个第三方 key 的额度 —— 跑得更勤就是在同一份额度上叠加(卡口径 5「不另开预算」的本意);代价是 31 天的
    // 回补约 31 小时,任务抽屉按「已完成 X / 共 Y 天」显示进度。慢信号用缺省阈值(与 crypto-recon-d01 同)。
    // 某天失败:任务标失败并写原因,**不抛错**,失败计数进本轮 summary(`failedJobs`),由 `cronDegraded.ts` 判黄灯 + warn
    // (D-592:执行器本身没坏,是运营发起的某个任务停在某天,运营在对账页「回补任务」里看原因、重新发起);
    // 「核不了」是结论不是失败。从不入账、从不改余额(`test/reconExceptionImportGuard.test.ts` 钉着)。
    key: 'recon-backfill',
    name: '对账历史回补',
    intervalMs: HOUR,
    run: (now) => runReconBackfillJob(now),
  },
  {
    // 全民推广按天结算(PRD 2026-09-17-referral-turnover-commission):下线昨天的有效投注 × 按大类 / 场馆的比例,
    // 进推广人待领佣金。骨架与返水日结相同(每小时、补 3 个开关开着的日子、按租户时区;推广开关关闭的时段不结,
    // PRD 2026-09-17-switch-off-no-backfill);幂等按「推广人 × 结算日」。
    key: 'referral-daily',
    name: '推广佣金日结',
    intervalMs: HOUR,
    run: (now) => settleReferralDailyAll(now),
  },
  {
    // 周礼金:每小时 tick,各租户在其时区结算日(默认周一)结算上一周期。过双门槛(经验 ∨ 充值)才发,
    // 幂等 by (user,WEEKLY,周期起始日) — 结算日内多次 tick 只首个生效。
    key: 'vip-weekly',
    name: 'VIP 周礼金发放',
    intervalMs: HOUR,
    run: (now) => settleWeeklyStipendAll(now),
  },
  {
    // 月礼金:同上,结算日为每月配置日(默认 1 日)。
    key: 'vip-monthly',
    name: 'VIP 月礼金发放',
    intervalMs: HOUR,
    run: (now) => settleMonthlyStipendAll(now),
  },
  {
    // 生日礼金:每小时 tick,生日当天(租户时区)且设置满 N 天的玩家发放,幂等 by (user,BIRTHDAY,年)。
    key: 'vip-birthday',
    name: 'VIP 生日礼发放',
    intervalMs: HOUR,
    run: (now) => settleBirthdayAll(now),
  },
  {
    // 客户评级 · 每日批算(PRD 2026-09-14-advanced-scoring)。**小时 tick,不是 DAY** ——
    // Job 只有 intervalMs、按 updatedAt 抢占,重启与补跑都会让「一天一次」失准,
    // 而少跑一天没有任何信号。收敛靠 refreshScores 里那道「今天算过没」的闸。
    key: 'user-scoring-refresh',
    name: '客户评级批算',
    intervalMs: HOUR,
    run: (now) => refreshScoresAll(now),
  },
  {
    // 客户评级 · 月度评审:候选档 → 生效档。同样小时 tick,幂等锚是 YYYY-MM 周期键 ——
    // 一个月跑两次会让 downgradeStreak 加两次、「降级要连续两次」当场失效。
    key: 'user-scoring-review',
    name: '客户评级月度评审',
    intervalMs: HOUR,
    run: (now) => reviewScoresAll(now),
  },
  {
    // **升级礼金补发**(2026-09-05 盘点 #2,PRD §3.2 方案 B)。四件套里只有升级礼金是
    // 一次性的:等级先落库、礼金后发(post-commit best-effort),那一步失败被吞掉之后,
    // 下一次会因为「等级已经是目标值」直接短路 —— **该级礼金再也不会重试**。
    // 周/月/生日靠每小时 tick 自愈,这一条没有自愈路径,所以补一条兜底巡检。
    // 每天一次(PRD D-3):它扫的是全租户用户,不是待办队列,没有更勤的理由。
    key: 'vip-levelup-backfill',
    name: 'VIP 升级礼金补发',
    intervalMs: 24 * HOUR,
    run: () => backfillLevelUpRewardsAll(),
  },
  {
    // **代币目录刷新**(2026-09-02)。库里的代币目录读进进程内快照。
    //
    // 后台保存时会直接刷一次,本任务是**兜底**:进程重启后第一次加载、
    // 以及万一有人绕过后台直接改库。
    // 陈旧的代价是**延迟**不是错账 —— 快照读不到时退回代码里的出厂默认,
    // 地址是永久的,晚扫到的转账由游标继续往前扫时补上。
    key: 'token-registry',
    name: '代币目录刷新',
    intervalMs: 5 * 60_000,
    run: () => refreshTokenRegistry(),
  },
  {
    // **密文可读性看门狗**(2026-09-02 实撞后补)。
    //
    // 这条自检本来就有,画在 `/admin/services` 上 —— 但它**只等人去看**。
    // 实撞过程:自动打款突然 500 → 翻服务端日志 → 看见一堆 AES 认证失败 → 才定位到
    // 「部署那个终端 export 了一把和 .env 不同的 CUSTODY_ENC_KEY」。
    // 而平台在第一次解密失败的那一秒就已经知道了。
    //
    // 一小时一次:密钥不会自己变,但**变了之后每多一小时,就多一小时的静默**
    // —— 而这类数据的特征是「解不开就等于丢了」。
    key: 'secret-health',
    name: '密文可读性自检',
    intervalMs: HOUR,
    run: () => secretHealthWatchdog(),
  },
  {
    // Daily risk sweep + operator digest across all active tenants. Folds in the
    // former maybeRunRiskSweeps() private throttle (SystemState 'risk:lastSweep').
    key: 'risk-sweep',
    name: '风控巡检',
    intervalMs: 20 * HOUR,
    run: () => runRiskSweeps(),
  },
  // (退役批次3)'promo-sweep'(影子跑批)已删除 —— 影子随双轨终结。
  {
    // **SWEEP 真实发放**(2c 后补 / #215)。ACTIVE + triggerKind=SWEEP 的租户(原还要求 `promoRulesV2` 开,该开关已随双轨退役删除),
    // 由它把返现真的发出去 —— 与旧 `cashback-settle` 互斥(那个在开关开时 return [])。
    // 与影子 `promo-sweep` 分开:影子只算不发,这个只发已切换租户的 ACTIVE 规则。
    // summary.rejected / budgetUnconfigured >0 该有人看(该发没发 / 配置缺失)。
    key: 'promo-sweep-settle',
    name: '亏损返现结算',
    intervalMs: HOUR,
    run: (now) => runPromoSweepExecutor(now),
    // `failed` 的字段注释原文:「>0 = 有人该拿没拿到,且不会自动补 —— **必须有人看**」。
    // 在 2026-08-06 之前没有任何东西在看(纪律 ②:知识必须落到会红的东西上)。
  },
  {
    // cryptogame 孤儿扣款自愈(问题清单 Q1 的我方方案):对方判失败但我方已扣款的注,
    // 查对方单笔接口确认"查无此单"后自动退款。**双闸**:凭据未配 no-op;
    // `CRYPTOGAME_ORPHAN_REFUND=1` 未开 no-op。**联调环境已于 2026-07-29 开启**(用户拍板;
    // 对方 Q1a 书面确认在先)。开着时这是全系统唯一会自动给玩家打钱的定时任务。
    key: 'cryptogame-orphan-sweep',
    name: '三方游戏孤儿扣款自愈',
    provider: 'cryptogame',
    intervalMs: 10 * 60_000,
    run: () => sweepOrphanBets(),
    // **纪元变更告警此前是死信**(2026-08-06 查出):对方清库/重建时本任务会 fail-closed
    // 整轮中止、写一行 `cryptogame:ledgerEpoch:alert`,而全仓**没有任何读者** ——
    // 唯一会自动给玩家打钱的机制停了,零信号。这里把它接到服务状况页。
    //
    // `skippedFlagOff`(开关没开)**刻意不算降级**:那是部署的正常状态,标黄的话
    // 这一行会永远黄着 —— 常亮的告警等于没有告警,还会把真信号埋掉(同 `unknownToUs` 的教训)。
    // 读的是**持久的告警行**(`epochAlert`)而不是本轮的 `epochChanged`:后者只在这一轮
    // 恰好扫到候选注时才有值,窗口内没孤儿注的轮次会让信号一闪一灭。
  },
  {
    // 游戏方状态页拨测(r12-A1):免签名 GET /provider/status,连续 3 次失败判不可用并告警。
    // 联调期间对方停机我方全然不知、排查半天的教训 —— 这条就是那次的答案。凭据未配 no-op。
    key: 'cryptogame-status-probe',
    name: '三方游戏方在线探测',
    provider: 'cryptogame',
    intervalMs: 60_000,
    // **返回摊平的 HealthState(`t.next`),不是整个 HealthTransition**(2026-09-04 task-08 修)。
    // 此前返回 `{ next, wentDown, recovered }`,而 `cronDegraded` 的谓词读顶层 `downSince` ——
    // 恒 null,生产上对方连败一个月这条任务一直是绿的;单测喂的是摊平形状所以全绿(纪律 ②ˣ)。
    run: async () => (await probeProviderStatus())?.next ?? null,
    // 拨测本身**跑成功了**,但它测出对方是挂的 —— 这正是「ok 不等于一切正常」的原型。
    // 返回 null = 凭据未配(未接入环境),不是故障。
  },
  {
    // 上下架轮询兜底(r12-A2):主信源本应是 /recon/changes 事件(**勘误 2026-08-07:该端点从未实现**,本轮询是唯一信源),但对方明说其进程重启窗口内
    // 的变更**不产生事件**,要求保留此轮询 —— 契约的一部分,不是临时方案。
    // 只写 upstreamEnabled(对方现实),绝不碰 enabled(我方运营的决定)。
    key: 'cryptogame-game-sync',
    name: '三方游戏目录同步',
    provider: 'cryptogame',
    intervalMs: 10 * 60_000,
    // 先种子对齐再同步对方状态:种子表是 category 的权威(2026-08-17 起 12 款归
    // 「加密指数」一级分类)。挂在这里让迁类**机械发生** —— 靠「部署后记得手动跑一次」
    // 的迁移,漏掉的形态是生产 12 款永远留在旧分类而零报错。幂等 upsert,重复跑无害。
    run: async () => { await syncCryptoGameCatalog(); return syncUpstreamGames(); },
    // **`unknownToUs` 刻意不算降级**:对方 `game/list` 返回全量游戏,「他有我没有」是
    // 常态而非异常 —— 按它标黄会永远黄着,而这一页一旦有一行永远黄的,整页就没人看了
    // (同一教训写在 cryptogameHealth.ts 文件头:「告警的条件必须是异常,不能是正常状态的一部分」)。
  },
  {
    // 游戏方商业结算:补齐回看窗口内的日对账单 + **重算已存档日的我方侧快照**。
    // 后者不是多余的:对方单冻结后我方的账仍会变(补推 / 孤儿退款 / 晚到回调都落在
    // "已核对完"的那天),首拉定格会让当时标 clean 的日子在补推后仍显示绿灯 ——
    // 绿灯骗人比红灯误报糟得多,没有任何信号让人去查。凭据未配时 cgReconPost 自然抛错,
    // 该日跳过、下轮补,报表顶部有「拉取中断 N 天」信号。
    key: 'cryptogame-daily-statement',
    name: '三方游戏日对账',
    provider: 'cryptogame',
    intervalMs: HOUR,
    run: (now) => sweepDailyStatements({ now }),
    // 上面那段注释讲的是「首拉定格会让绿灯骗人」,而**这条任务自己也在骗**:逐日失败
    // 计进 `res.failed` 后正常返回,外层恒记 ok。对方接口挂一周,这一行一直是绿的
    // (结算页顶部的「拉取中断 N 天」是另一面,但没人会为了看它去开结算页)。
    //
    // `diff` **不算降级**:发现差异正是这条任务的本职,而晚到回滚会让 diff 常态非 0;
    // 真正说明「对不上且解释不了」的是 `unresolvable`。
  },
  {
    // 物化风控档刷新(#156 / 2b B0)。营销引擎的 riskBand='high' 硬闸读 User.riskBand
    // 这一列(高频路径不能每人跑 5 次聚合);提现门槛仍走实时 riskBandOf —— 双口径刻意。
    // ⚠️ 勘误(2026-08-26):原写「summary.oldestAgeHours 是真正的监控口径,它变大 = 刷新在掉队」——
    // **错的**。那个时间戳只在档位真的变了时才写,稳定用户会让它无限增长(详见 riskProfile 里的勘误)。
    // 掉队由任务表的 classifyCron 间隔判定回答;本任务自己的降级判据见 cronDegraded['risk-band-refresh']。
    key: 'risk-band-refresh',
    name: '风险档位刷新',
    intervalMs: 6 * HOUR,
    run: (now) => refreshRiskBandsAll(now),
  },
  {
    // 推广里程碑补发扫描(2026-08-08)。即时路径只在「下线首充」那一刻发,
    // 结构上够不到两种情形,而两种都静默:
    //   ① 运营新增低门槛档位 —— 已达标的推广人要等下一个下线首充才发得出,
    //      不再拉人就永久拿不到,而玩家页此时显示「已达成,发放中」;
    //   ② 推广人在封禁期间达标 —— 状态闸挡住后没有补发路径,解封也不会回来。
    // 全量重算是安全的:幂等锚是 ReferralMilestoneAward 的唯一约束,重复跑只会跳过。
    // 每天一次即可 —— 这两种情形都不是「玩家正在等」的场景(即时到账走快路径)。
    key: 'referral-milestone-sweep',
    name: '推广里程碑补发',
    intervalMs: 24 * HOUR,
    run: () => sweepReferralMilestones(),
    // summary.failed > 0 = 有推广人这一轮该拿没拿到,且**不会自己重试到成功**
    // (判据登记在 cronDegraded.ts,否则又是一个没人读的计数)。
  },
  {
    // 用户画像物化刷新(PRD 2026-07-29 §3.4):valueScore/valueBand + lifecycle。
    // 列表筛选与营销快照读物化列;三根实时轴抽屉现算,不在此。只写变化行(捕获链写放大)。
    // summary.invalidConfigs > 0 = 有租户的画像配置解析失败、正回退默认在跑 —— 要查。
    key: 'profile-refresh',
    name: '玩家画像批算',
    intervalMs: 6 * HOUR,
    run: (now) => refreshProfilesAll(now),
  },
  {
    // 六合彩:到点封盘(OPEN→CLOSED)+ 续跑崩溃遗留的 SETTLING 期次(结算断点恢复,
    // PRD 2026-07-13-hk-lottery F3)。投注时以 closeAt 实时判定为权威,本 job 只做状态收敛。
    key: 'lottery-tick',
    name: '六合彩封盘与开奖',
    intervalMs: 60_000,
    run: (now) => runLotteryTick(now),
  },
  {
    // 自托管中心:链上核真伪(P2)。**2026-08-03 盘点查出它从来没跑过** ——
    // `runRecon()` 的唯一调用点是 `/api/central/recon`,而那条路由全仓零触发方:
    // 调度器里没有它,前端也不调(中心页读的是另一条只读路由)。
    //
    // 后果比「少一个检查」严重得多:中心页「对账不符」那栏的空态写着
    // **「链上对账全部通过 —— 实例上报的数据与链上一致」** —— 一个从未执行的检查,
    // 界面却给出了肯定结论。它让人停止怀疑,这正是本项目定义的最坏形态。
    //
    // 频率取 1 小时:核验要发 RPC(逐笔取 receipt),太密会打爆节点配额;
    // 而实例上报本身是分钟级,一小时的滞后对「事后发现造假」这个用途足够。
    // 每轮每实例只查 `limit` 笔未判定的 —— 积压会在后续轮次里逐步追平,
    // 不做「一次全查」是因为那会让单轮无上限地长(与 §运行中租约 那条同一理由)。
    // 字面量登记表 `test/cronDegradedShape.test.ts` 按源码文本 `key: '<key>',` 切段,
    // 这里保持字面量('central-recon')不换成常量 —— 换了那条守卫的取段锚点会失效。
    key: 'central-recon',
    name: '自托管中心链上对账',
    intervalMs: HOUR,
    async run() {
      const instances = await prisma.centralInstance.findMany({ select: { instanceId: true } });
      let checked = 0, mismatches = 0;
      // 三态计数(T16,D13):`runRecon` 每实例返回的是**全量**(不是本轮)计数,
      // 这里按实例求和 —— `instances`/`checked`/`mismatches` 三个既有字段原样保留,
      // 消费方(`cronDegraded['central-recon']` 读 `mismatches`)不用改。
      let consistent = 0, mismatched = 0, unresolvable = 0, pending = 0, objects = 0;
      for (const i of instances) {
        const r = await runRecon(prisma, i.instanceId, 20);
        checked += r.checked; mismatches += r.mismatches;
        consistent += r.consistent; mismatched += r.mismatched;
        unresolvable += r.unresolvable; pending += r.pending; objects += r.objects;
      }
      // instances=0 时也要落 summary —— 「没有实例」和「没跑过」必须能区分开,
      // 否则页面又会退回成「不知道到底有没有核过」。
      return { instances: instances.length, checked, mismatches, consistent, mismatched, unresolvable, pending, objects };
    },
  },
  {
    // 备份看门狗(2026-08-24 生产级差距评估,第一批修复)。
    //
    // 它**不做备份**,只判「备份有没有停」。备份本身由外部执行方跑
    // (`npm run db:backup`,需要 pg_dump 与 aws 两个命令行程序 —— Fly 的镜像里
    // 两个都没有,所以它跑不在这个进程里),成功时往 `backup:lastOk` 打一个心跳。
    //
    // 这样拆的理由:**备份怎么跑会换,而「有没有跑」的判据不该跟着换**。
    // 换执行方(CI 定时 / 主机 cron / 托管方自带 PITR)不用动这里;
    // 而漏接执行方会立刻被这条喊出来 —— 那正是 2026-08-24 之前的真实状态:
    // 脚本存在、文档写着、清单是绿的,**一次都没跑过,零信号**。
    //
    // 判据在 `opsAlertSpec.backupVerdict`(纯函数、有单测),不写在这里:
    // 本文件引用链上有 `server-only`,判据留在这儿就只能 grep 源码(纪律 ②ˣ)。
    key: 'backup-watchdog',
    name: '备份看门狗',
    intervalMs: HOUR,
    async run(now) {
      const row = await prisma.systemState.findUnique({ where: { key: 'backup:lastOk' }, select: { updatedAt: true } });
      const maxAge = Number(process.env.BACKUP_MAX_AGE_HOURS) || 26;
      const v = backupVerdict(row?.updatedAt ?? null, now, maxAge);
      await reportCondition(
        {
          key: 'backup-stale',
          severity: 'critical',
          title: '数据库备份已停',
          detail: v.detail,
        },
        v.level !== 'ok',
      );
      // summary 里回 `stale`,给 `DEGRADED_OF` 判 —— 这样服务状况页上也看得见,
      // 不只在告警通道里。**通道没配时页面就是唯一的信号**,不能只报一处。
      return { stale: v.level !== 'ok', detail: v.detail, lastOkAt: row?.updatedAt?.toISOString() ?? null };
    },
  },
  {
    // 一次性运维动作巡检(2026-09-14,PRD `docs/prd/2026-09-13-one-time-ops-watch.md`)。
    //
    // 回填 / 迁移 / 物化 / 手工建索引漏跑时零信号 —— 2026-09-13 远端连漏四条,全靠截图发现。
    // 服务状况页打开时已经现算一遍(`serviceHealth.runtimeNoticesAll`);这里每小时再算一遍,
    // 只为**主动推告警**:没配告警通道的实例上页面是唯一信号,配了的实例上告警是唯一会主动找人的
    // 信号 —— 与备份看门狗同一判据。两处调的是同一个 `probeOneTimeOps`。
    //
    // **没做完不让本任务变黄**:页面提醒栏已逐条列出,任务行再黄一次就是同一件事一屏两处。
    // 任务只在探针查不了时降级(判据在 `cronDegraded.ts`)。
    key: 'one-time-ops-watch',
    name: '一次性运维动作巡检',
    intervalMs: HOUR,
    async run() {
      const v = oneTimeOpsVerdict(await probeOneTimeOps());
      await reportCondition(
        { key: 'one-time-ops-pending', severity: 'warn', title: '一次性运维动作没做完', detail: v.detail },
        v.pending.length + v.unknown.length > 0,
      );
      return { pending: v.pending, unknown: v.unknown, detail: v.detail };
    },
  },
  {
    // 账本自洽核对(2026-08-24 生产级差距评估第二批)。
    //
    // 它回答的是「零系统性资损」这条验收标准里**最难证明**的那一半:
    // 钱怎么动是对的(写入时借贷必须相抵、余额只能经 postJournal 改),
    // 而**动完之后账目还对不对**,在此之前没有任何东西算过。
    //
    // `Account.balance` 是个缓存列(每次 increment 累加出来),玩家看到的余额、
    // 能提走的钱读的都是它 —— 它和分录求和不一致时,**账目看起来完全正常**,
    // 只有真算一遍才知道。这正是本项目定义的最坏形态。
    //
    // 每天一次:这是全表扫,不该每小时抢一次数据库;而漂移一旦发生不会自愈,
    // 早发现几小时的价值远小于挤占线上流量的代价。
    // **它自己会在变慢时喊**(`SLOW_MS`),不靠人记得"数据量大了要改成增量"。
    key: 'ledger-audit',
    name: '账本自洽核对',
    intervalMs: 24 * HOUR,
    async run() {
      const r = await runLedgerAudit();
      // **逐租户各写一行**(2026-08-31 盘点 #9),与 `solvency:<tenantId>` 同形。
      // 租户对账页原来读的是下面那个全局 key —— 于是租户 A 的页面上显示着
      // 租户 B 造成的「对不上 · 差额 $X」,A 既查不到也处理不了。
      // 全局那条**保留**:它是给平台侧服务状况与告警用的,两拨人问的不是同一个问题。
      for (const t of r.perTenant) {
        const payload = JSON.stringify({
          at: new Date().toISOString(), level: t.level, detail: t.detail,
          driftedAccounts: t.driftedAccounts, driftAbsMinor: t.driftAbsMinor.toString(),
          unbalancedEntries: t.unbalancedEntries, accountsChecked: t.accountsChecked,
          negativeUserAccounts: t.negativeUserAccounts,
        });
        await prisma.systemState.upsert({
          where: { key: `ledger-audit:${t.tenantId}` },
          create: { key: `ledger-audit:${t.tenantId}`, value: payload },
          update: { value: payload },
        }).catch(() => { /* 记录失败不打断下一个租户 */ });
      }
      await reportCondition(
        {
          key: 'ledger-drift',
          severity: 'critical',
          title: '账本对不上',
          detail: r.detail,
        },
        r.level === 'critical',
      );
      // T14(战役「对账优化」):四类严重项逐条进差错台,租户收到告警(走既有巡检第 1 步,
      // 本任务不新写通知)。用**同一轮**算出来的 `r.perTenant` 做明细查询的入口过滤——
      // 不重新扫一遍全表。建单失败/撞上限都是信号,不是异常:计入返回值,不打断本任务。
      const exceptions = await openLedgerAuditExceptions({ perTenant: r.perTenant });
      if (exceptions.truncated.length) {
        console.warn(`[ledger-audit] 严重项建单撞上每轮上限:${exceptions.truncated.join('; ')}`);
      }
      if (exceptions.failedTenants.length) {
        console.error(`[ledger-audit] 以下租户建单失败(核对结果本身不受影响):${exceptions.failedTenants.join(', ')}`);
      }
      // 负债明细不进 summary(租户多了会撑爆那 2000 字的截断),只留总额。
      return {
        accountsChecked: r.accountsChecked,
        driftedAccounts: r.driftedAccounts,
        driftAbsMinor: r.driftAbsMinor.toString(),
        unbalancedEntries: r.unbalancedEntries,
        negativeUserAccounts: r.negativeUserAccounts,
        durationMs: r.durationMs,
        totalLiabilityMinor: r.totalLiabilityMinor.toString(),
        level: r.level,
        detail: r.detail,
        exceptionsOpened: exceptions.processed,
        exceptionsTruncated: exceptions.truncated,
        exceptionsFailedTenants: exceptions.failedTenants,
      };
    },
  },
  {
    // 游戏目录的跨模块一致性核对(2026-08-29)。
    //
    // 缘起:两级分类 + 游戏状态那轮盘点前后撞出四个缺陷,**每一个都不是「某段代码写错了」**,
    // 而是两段各自都对、合起来漂了(成员关系存了但一级能独立改 · 一条同步路径少打了时间锚 ·
    // 同一组筛选条件在两处各列一遍 · 写入方与缓存失效清单是两份名单)。
    // 静态审查看不见这一类,守卫只挡得住「代码写法变了」、挡不住「数据漂了」。
    //
    // **只报不修**,与账本核对同一条:自愈会掩盖成因。尤其是缺时间锚那一条 ——
    // 顺手补一个「今天」会把「已消失 30 天」变成「已 0 天」,比没有锚更糟(它让那款游戏
    // 重新开始等 7 天,而且再也看不出它其实早就该退市了)。
    //
    // 一天一次:这几条都是**结构性**不一致,不会在小时级来回抖;它一旦出现就会一直在,
    // 早一小时晚一小时发现没有区别。跑一次约 120ms(2361 款目录实测)。
    key: 'catalog-audit',
    name: '游戏目录一致性核对',
    intervalMs: 24 * HOUR,
    async run() {
      const facts = await runCatalogAudit();
      const findings = catalogAuditFindings(facts);
      const level = catalogAuditLevel(findings);
      const detail = catalogAuditDetail(facts, findings);
      await reportCondition(
        { key: 'catalog-inconsistent', severity: 'critical', title: '游戏目录出现跨模块不一致', detail },
        // **只有 critical 才进告警通道**:那几条是「已经在错算钱或穿隔离」。
        // warn 那几条(状态机卡住、留痕不全)进服务状况页就够 —— 它们要人处理,
        // 但不该半夜把人叫起来,而且按 warn 报警会让某一行长期亮着(见 cronDegraded 文件头)。
        level === 'critical',
      );
      return { ...facts, level, detail, findings: findings.map((x) => x.key) };
    },
  },
  {
    // 系统账户余额汇总(PRD 2026-08-25 批三 v2)。
    //
    // 批三起,HOUSE/EXTERNAL 等系统账户**不再逐笔实时更新余额**(那一行是全系统
    // 最热的锁点,而它的实时性没有任何消费方 —— 见 ledger.ts postJournal 的注释)。
    // 余额从此是快照,由这条任务按分录**全量重算**:
    //   · 全量而非增量 —— 幂等且自愈,漏跑/算错一次,下一轮就对;增量会把错误永久累积;
    //   · 无条件刷全部系统账户行并顶 updatedAt —— 页面的「截至 HH:MM」和账本核对的
    //     新鲜度判据都读 updatedAt,只在"值变了"才刷的话,静止期会被误判成任务停摆;
    //   · 这些行已无人在事务里抢(批三的效果本身),这条低频 UPDATE 不构成新热点。
    //
    // 停摆的兜底有两层:任务抛错 → 批一的 notify 立刻走告警通道;
    // 静默没跑 → 每日账本核对的快照新鲜度判据(ledgerAuditSpec)报出来。
    key: 'system-balance-rollup',
    name: '系统账户余额汇总',
    intervalMs: 5 * 60_000,
    async run() { return rollupSystemBalances(); },
  },
  {
    // 偿付能力核对(批五,2026-08-25):「玩家来提钱时,链上真的有那么多钱吗?」
    // 批二证明账记对了,这条证明钱真的在 —— 合起来才是"零资损"里「可发现」的全貌。
    // 资产 = 国库地址(签名器自报 ∪ 租户登记)的链上稳定币余额;
    // 负债 = **玩家钱包余额 + 未决提现**(2026-08-31 盘点 #8:钱在申请那一刻就扣走了,
    // 而链上还没出去 —— 不算它的话,玩家一提交提现,平台看起来反而更健康了)。
    // 每小时一轮:打的是外部 RPC,太密会烧配额;资不抵债走告警通道(critical)。
    // 判据三条硬口径(solvencySpec):没配地址不报警 · 取数失败不下结论 · 失败绝不当 0。
    key: 'solvency-check',
    name: '偿付能力核对',
    intervalMs: 24 * HOUR, // 2026-09-01 盘点 F4:资产侧改成也查「真入过账」的充值地址,
    // 逐地址打 RPC —— 每小时一轮会白烧配额,而偿付能力本来就不是分钟级的事。
    async run() { return runSolvencyCheck(); },
  },
  {
    // ── 过期未支付的法币充值单(2026-08-31 盘点 #12)────────────────────────
    //
    // `createDepositOrder` 一直在写 `expiresAt`(建单 + 1 小时),而**全仓没有任何
    // 地方读它**,`DepositOrderStatus.EXPIRED` 也**从来没有人写入过** ——
    // 一个枚举档位、一个字段、一整条产品意图,躺在那里从没生效。
    //
    // 后果不是"不好看":这些单子永远停在「待支付」,堆在充值订单页里,
    // 并且**永远算进充值成功率的分母** —— 报表页还专门为 EXPIRED 画了一档红标签,
    // 而那一档在库里一条都不会有。运营看到的成功率因此长期偏低,且越用越低。
    //
    // 三条口径:
    //  · **只动法币的 CREATED**。加密单不在此列:它们由扫链驱动,`CONFIRMING`
    //    意味着钱可能已经在链上,过期掉等于把一笔真钱标成废单;
    //    而加密根本不走 `createDepositOrder`,也就没有 `expiresAt`。
    //  · **只认真的过了期的**(`expiresAt < now`),不按建单时间自己算 ——
    //    TTL 是建单那一刻写死在行上的,后来改 TTL 不该追溯影响老单。
    //  · 幂等:再跑一遍命中 0 行。
    key: 'deposit-expire',
    name: '过期未支付充值单',
    intervalMs: 10 * 60_000,
    async run(now) {
      const r = await prisma.depositOrder.updateMany({
        where: { method: 'FIAT', status: 'CREATED', expiresAt: { lt: now } },
        data: { status: 'EXPIRED' },
      });
      return { expired: r.count };
    },
  },
  {
    // SGPay 订单兜底轮询(PRD §3.5)。回调只重发几次(共 5 次 × 5 秒),我方那半分钟
    // 不可用就永久漏单 —— 这条 cron 按 order_no 主动查单收敛。容量护栏(每轮上限 200 +
    // 逐单退避 + 积压黄灯)在 sgpayPoll.ts;10117(下单从未到达 SGPay 的僵尸单)是
    // 正常态,不计失败。降级判据见 cronDegraded 的 'sgpay-order-poll'。
    key: 'sgpay-order-poll',
    name: 'SGPay 订单兜底轮询',
    intervalMs: 2 * 60_000,
    run: (now) => pollSgpayOrders(now),
  },
  {
    // 三方回调 nonce 表清理(批六第二段 §3.1)。判定的正确性**不依赖清理**:
    // 时间戳偏差闸(±60s)保证合法请求不会带很老的 nonce,所以只删 1 小时前的行,
    // 纯粹控制表体积(高峰期回调量 = 每笔一行)。失败必抛 → 批一告警覆盖,无降级判据。
    key: 'nonce-cleanup',
    name: '回调防重放记录清理',
    intervalMs: 10 * 60_000,
    async run(now) {
      const cutoff = new Date(now.getTime() - 3_600_000);
      const r = await prisma.providerNonce.deleteMany({ where: { seenAt: { lt: cutoff } } });
      return { deleted: r.count };
    },
  },
  {
    // 大表体积水位(§3.4,2026-08-25)。分区/归档在当前数据量下没有收益且代价不可逆
    // (db push → migrations),所以本批只装水位:让「该分区了」自己喊(降级判据),
    // 而不是等到跑不动。五张重表的保留口径见 docs/data-model.md「数据保留与分区口径」。
    key: 'table-size-watch',
    name: '大表体积水位',
    intervalMs: 24 * HOUR,
    async run() {
      const rows = await prisma.$queryRaw<Array<{ table: string; bytes: bigint }>>`
        SELECT c.relname AS "table", pg_total_relation_size(c.oid) AS bytes
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND c.relname IN ('Posting', 'JournalEntry', 'GameRound', 'LotteryBet', 'ProviderTransaction', 'AnalyticsEvent', 'BonusGrant')`;
      return {
        tables: rows.map((r) => ({ table: r.table, gb: Math.round((Number(r.bytes) / 2 ** 30) * 100) / 100 })),
      };
    },
  },
  {
    // 业务明细归档(§3.4③,2026-08-26 用户定可验证窗口 90 天)。口径与消费方盘点见
    // docs/data-model.md「数据保留与分区口径」与 detailRetention.ts:所有活跃消费方的
    // 时间窗都在保留期(180 天)内,报表金额一律对账本求和(账本永不删),
    // 所以删终态旧行不改变任何在用统计 —— e2e-detail-archive 按「归档前后统计一致」钉住。
    // **只删终态行**:超龄的 PENDING 彩票注单是卡单证据,不删、计数、报降级。
    key: 'detail-archive',
    name: '历史明细归档',
    intervalMs: 24 * HOUR,
    async run(now) {
      const cutoff = retentionCutoff(now);
      let gameRounds = 0;
      let lotteryBets = 0;
      // 分批删,避免一条 DELETE 长期持锁(上量后单表可能一次到期几十万行)。
      for (;;) {
        const n = await prisma.$executeRaw`
          DELETE FROM "GameRound" WHERE id IN (
            SELECT id FROM "GameRound" WHERE "createdAt" < ${cutoff}::timestamptz AT TIME ZONE 'UTC' LIMIT 5000)`;
        gameRounds += n;
        if (n < 5000) break;
      }
      for (;;) {
        const n = await prisma.$executeRaw`
          DELETE FROM "LotteryBet" WHERE id IN (
            SELECT id FROM "LotteryBet" WHERE "createdAt" < ${cutoff}::timestamptz AT TIME ZONE 'UTC' AND status <> 'PENDING' LIMIT 5000)`;
        lotteryBets += n;
        if (n < 5000) break;
      }
      // 营销小游戏的局(独立表 `MiniGameRound`,PRD 2026-09-19-minigames-wheel-chohan)同一个保留期。
      let miniGameRounds = 0;
      for (;;) {
        const n = await prisma.$executeRaw`
          DELETE FROM "MiniGameRound" WHERE id IN (
            SELECT id FROM "MiniGameRound" WHERE "createdAt" < ${cutoff}::timestamptz AT TIME ZONE 'UTC' LIMIT 5000)`;
        miniGameRounds += n;
        if (n < 5000) break;
      }
      const stuckPending = await prisma.lotteryBet.count({ where: { createdAt: { lt: cutoff }, status: 'PENDING' } });
      return { cutoff: cutoff.toISOString(), gameRounds, lotteryBets, miniGameRounds, stuckPending };
    },
  },
  {
    // 对账差错台 · 升级与告警(T3 第②段第3条,战役「对账优化」,PRD §4.4 · §4.13 前三类)。
    // 新严重单按「租户×维度」合并成一条即时站内信;一般单每日汇总一条;超时升级 1 / 2;
    // 挂账满 90 天升为严重。幂等做法与消费方全部写在 `reconExceptionEscalate.ts` 文件头。
    key: 'recon-exception-escalate',
    name: '对账差错台升级与告警',
    intervalMs: 10 * 60_000,
    async run(now) { return runReconExceptionEscalationSweep(now); },
  },
];

// Atomically claim a due job. Succeeds (returns true) only if the row is stale
// (updatedAt older than one interval) — that single UPDATE is the mutual-exclusion
// primitive. If the row doesn't exist yet (first run ever), create it.
/**
 * 运行中租约(审查 #233)。`claim` 原本只把 `updatedAt` 顶到**认领时刻**,占位窗口就是
 * 一个 `intervalMs` —— 于是任何 `run()` 耗时超过 intervalMs 的 job 会被下一次 tick 再次认领:
 *   · `promo-dispatch` intervalMs=15s,而一轮 `dispatchPendingBatch(limit=200)` 逐行串行、
 *     每行 handler 超时上限 10–15s → 积压时单轮最坏接近一小时,**必然重叠**;
 *   · `cashback-settle` / `promo-sweep-settle` 是 1h,而 `netLossByUser` 全租户无分页,
 *     大租户跨小时不是理论问题。
 * 而 `promoDispatch` 明写「单赢家由 scheduler.claim() 保证,本函数自身不加锁」——
 * 重叠直接把行认领的写回竞态从"5 分钟冻结才发生"放大成常态。
 *
 * 修法:`value='running'` 本来就写了,只是没人读。现在把它当租约 —— 正在跑的 job 不可
 * 被再次认领,除非租约过期(持有进程多半已经死了)。60 分钟远大于任何 job 的正常耗时,
 * 又能让崩溃后的自愈保持在可接受的量级。
 */
const RUNNING_LEASE_MS = 60 * 60_000;

async function claim(key: string, intervalMs: number, now: Date, wakeIfSkipped = false): Promise<boolean> {
  const threshold = new Date(now.getTime() - intervalMs);
  const leaseExpired = new Date(now.getTime() - RUNNING_LEASE_MS);
  const claimed = await prisma.systemState.updateMany({
    where: {
      key,
      AND: [
        // 到期了;或者上一轮是「供应商关闭而跳过」而现在开了 —— 忽略间隔提前认领一次
        // (见 runDueJobs 上方「开关重新开启 → 下一轮就补跑」)。调用方只在开着时才传 true。
        { OR: [{ updatedAt: { lt: threshold } }, ...(wakeIfSkipped ? [{ value: { contains: PROVIDER_SKIPPED_MARKER } }] : [])] },
        // 正在跑的不许抢(除非租约已过期 = 上一个持有者多半崩了)。
        // 结束时 runDueJobs 把 value 写成结果 JSON,于是下一轮自然可认领。
        { OR: [{ NOT: { value: 'running' } }, { updatedAt: { lt: leaseExpired } }] },
      ],
    },
    data: { value: 'running' }, // @updatedAt bumps → 占住这一轮
  });
  if (claimed.count > 0) return true;
  // count 0 = row is fresh (not due) OR doesn't exist yet (first run). Only the
  // latter should create — probing existence first avoids a guaranteed
  // unique-constraint failure (and its error-log noise) on every not-due tick.
  const exists = await prisma.systemState.findUnique({ where: { key }, select: { key: true } });
  if (exists) return false;
  try {
    await prisma.systemState.create({ data: { key, value: 'running' } });
    return true;
  } catch {
    return false; // lost the create race to a concurrent first-run tick
  }
}

/**
 * 把一条任务的结局送到运维告警通道(2026-08-24 第一批修复)。
 *
 * ── 严重度只有两档,而且**不额外维护一张「哪些任务重要」的表** ──────────────
 * `抛错 = critical`(这一轮**根本没跑完**)· `降级 = warn`(跑完了但没全干成)。
 * 语义直白、无需登记、不会漂。
 *
 * 想过用 `DEGRADED_OF` 有没有登记来当「重要性」的代理,**否掉了**:那张表现在
 * 26 条里只覆盖 16 条,没覆盖的恰好含 `bonus-expire` / `central-recon` /
 * `promo-dispatch-backfill` / `risk-band-refresh` 四条涉钱或涉风控的 ——
 * 拿一张自己就不全的表当判据,会把最该响的四条降成 warn。
 *
 * ── 为什么恢复也要报 ──────────────────────────────────────────────────────
 * `reportCondition` 在任务恢复正常时发一条「已恢复」并清空节流状态。少了这一半的形态是:
 * 故障好了告警还挂着,下一次真出事被当成「那条还没消」——**告警通道最常见的死法**。
 *
 * 节流在 `opsAlertSpec.sendVerdict`:同一条任务连续失败时,critical 每小时提醒一次、
 * warn 每六小时,不会每 15 秒一条。稳态下这里只有一次数据库读,不发 HTTP。
 */
async function notify(job: Job, r: { kind: 'ok' } | { kind: 'degraded' | 'threw'; detail: string }): Promise<void> {
  const failing = r.kind !== 'ok';
  await reportCondition(
    {
      key: `cron:${job.key}`,
      severity: r.kind === 'threw' ? 'critical' : 'warn',
      title: r.kind === 'threw' ? `定时任务「${job.name}」执行失败` : `定时任务「${job.name}」没干成事`,
      detail: failing ? (r as { detail: string }).detail : '',
    },
    failing,
  ).catch(() => { /* 告警发不出去不该打断这一轮调度(opsAlert 口径 ①) */ });
}

// 慢任务告警的缺省阈值(§3.2)。超阈值**只发告警**:不写 outcome、不释放租约 ——
// JS 里超时不等于取消(Promise.race 之后底层任务还在跑),写了假 outcome 会与真完成
// 的写回打架,提前放租约会让下一轮双跑。运行中租约(RUNNING_LEASE_MS)是唯一的重认领路径。
const SLOW_JOB_MS = 5 * 60_000;

// ── 供应商出站分流(2026-09-04,供应商接入面 task-05)────────────────────────────
//
// 供应商在后台被关闭后,**玩法侧**出站(目录同步 / 在线拨测)停,**结清侧**出站(注单拉取 /
// 孤儿扣款自愈 / 日对账单)继续 —— 判据一句话:它结清的是已经发生的历史,还是在促成新的一局?
// 分类表只有一份:`providerIntegrationSpec.OUTBOUND_CLASS`,这里**只查表**(`runsWhenDisabled`),
// 不写第二份判定;哪条任务归哪家由任务自己的 `provider` 字段接线。
// 归错的代价不对称(结清侧被停 = 断财务对账 + 玩家被扣的钱没人退),所以三处都倒向「多跑」:
// 没设 `provider` 的任务照常跑;表里没登记的任务照常跑;开关读不出来(fail-closed → 未配置)时
// 停的也只是玩法侧。
//
// 跳过**不许静默,也不许标黄**:写一条 `skipped` outcome(中性,页面渲成灰色「未启用」,判定见
// `cronSpec.classifyCron`),不跑 `DEGRADED_OF`,并向告警通道报「正常」以清掉此前可能挂着的告警。
// 「因为运营主动关了这家而跳过」是正常状态 —— 按异常标黄会让那几行永远黄着,整页就没人看了。
//
// **开关重新开启 → 下一轮就补跑一次**:认领时若上一轮 outcome 带 `PROVIDER_SKIPPED_MARKER` 且供应商
// 此刻开着,忽略间隔直接认领(`claim` 的 `wakeIfSkipped`)。不做这一步的形态是运营开了开关、目录要等到
// 24 小时后的下一个自然周期才同步 —— 大厅一天没有这家的游戏。只在「开着」时才带这个条件:
// 关着时若也带,会每 15 秒认领一次、写一次 outcome。

interface OutboundGate { provider: string; open: boolean; state: IntegrationState }

/**
 * 这条任务这一轮用多长的间隔认领(task-20)。
 *
 * **只有各家的「目录同步」那条任务的周期是运营可配的**(`CATALOG_SYNC` 登记哪条是哪条),
 * 其余任务一律用代码里写的 `intervalMs`。
 *
 * 默认值取的是 **job 自己的 `intervalMs`**,不是纯层里那份 `defaultMs` ——
 * 纯层那份只供后台页显示(它读不到本文件),运行时多存一份就会漂。
 * 下限、非法值回退都在纯层 `resolveSyncIntervalMs`(无 IO、有单测)。
 *
 * ⚠️ **这一格就是「假配置面」最容易长出来的地方**:后台有输入框、库里有值,而认领仍按常量走 ——
 * 界面一切正常、一分钟报错都没有。`test/providerSyncInterval.test.ts` 两条钉着:
 * 认领点必须传本函数的返回值(不许是 `job.intervalMs`),且本函数必须真的读到配置里那个键。
 */
export async function jobIntervalMs(job: Job): Promise<number> {
  if (!job.provider) return job.intervalMs;
  if (CATALOG_SYNC[job.provider]?.jobKey !== job.key) return job.intervalMs;
  const integ = await getProviderIntegration(job.provider).catch(() => null);
  return resolveSyncIntervalMs(integ?.values[SYNC_INTERVAL_FIELD], job.intervalMs);
}

/** null = 不受开关约束(没有出站对象,或结清侧)。 */
async function outboundGate(job: Job): Promise<OutboundGate | null> {
  if (!job.provider) return null;
  // 结清侧:无条件继续,**连开关都不看** —— 停它 = 断财务对账 / 玩家被扣的钱一直挂着没人退
  if (runsWhenDisabled(job.provider, job.key)) return null;
  const open = await providerEnabled(job.provider);
  return { provider: job.provider, open, state: open ? 'enabled' : await providerState(job.provider) };
}

// 调度器起来先预热三家快照(裁决 D-07):三家适配器的同步取值读的是进程内快照,进程刚起时为空即
// fail-closed —— 不预热的话每条任务第一轮都会被当成「未配置」跳过一次。只做一次;
// 失败(不该发生,快照本身 fail-closed 不抛)下一轮重试。
let providersWarm: Promise<void> | null = null;
function warmProvidersOnce(): Promise<void> {
  if (!providersWarm) providersWarm = warmProviderIntegrations().catch(() => { providersWarm = null; });
  return providersWarm;
}

export interface RanJob {
  key: string;
  /** 本轮认领了(含「认领了但按分类表有意不跑」)。 */
  ran: boolean;
  /** 认领了但没跑;值 = 原因码(目前只有 `PROVIDER_SKIPPED`)。 */
  skipped?: string;
}

// Run every job whose interval has elapsed. Called once per jobs tick; cheap
// no-op on ticks where nothing is due (one conditional UPDATE per job).
// `jobs` 可注入(测试用真慢任务验证告警与租约,不 mock 时钟);生产永远用默认 JOBS。
export async function runDueJobs(now = new Date(), jobs: Job[] = JOBS): Promise<RanJob[]> {
  await warmProvidersOnce();
  const out: RanJob[] = [];
  for (const job of jobs) {
    let ran = false;
    let skipped: string | undefined;
    try {
      const gate = await outboundGate(job);
      if (await claim(`cron:${job.key}`, await jobIntervalMs(job), now, gate?.open === true)) {
        ran = true;
        let outcome: unknown;
        if (gate && !gate.open) {
          // 玩法侧 + 供应商开不了新局:不出站、不跑任务、不评降级。`skipped` 放在靠前的键 ——
          // outcome 落库前会被截到 2000 字,而 `claim` 的唤醒条件靠在 value 里找到它。
          skipped = PROVIDER_SKIPPED;
          outcome = { ok: true, skipped, ranAt: now.toISOString(), elapsedMs: 0, summary: { provider: gate.provider, state: gate.state } };
          await notify(job, { kind: 'ok' });
        } else {
          // ── 慢任务旁路信号:计时器只负责喊人,绝不碰任务本身 ────────────────
          let slowFired = false;
          const slowTimer = setTimeout(() => {
            slowFired = true;
            reportCondition({
              key: `cron-slow:${job.key}`, severity: 'warn',
              title: `定时任务「${job.name}」跑得异常慢`,
              detail: `已超过 ${Math.round((job.slowMs ?? SLOW_JOB_MS) / 60_000)} 分钟仍未结束;任务仍在运行,未被打断`,
            }, true).catch(() => {});
          }, job.slowMs ?? SLOW_JOB_MS);
          const startedMs = Date.now();
          try {
            const summary = await job.run(now);
            // 「跑完了但没干成事」。谓词自己抛错时当作没有降级信号 —— 一个写坏的监控
            // 谓词不该把一条本来跑成功的任务标红,那会让人去查错误的地方。
            let degraded: string | null = null;
            try { degraded = DEGRADED_OF[job.key]?.(summary) ?? null; } catch { degraded = null; }
            outcome = { ok: true, ranAt: now.toISOString(), elapsedMs: Date.now() - startedMs, summary, ...(degraded ? { degraded } : {}) };
            await notify(job, degraded ? { kind: 'degraded', detail: degraded } : { kind: 'ok' });
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            outcome = { ok: false, ranAt: now.toISOString(), elapsedMs: Date.now() - startedMs, error: message };
            await notify(job, { kind: 'threw', detail: message });
          } finally {
            clearTimeout(slowTimer);
            // 只有真的响过才发「已恢复」—— 每轮都调 clear 会给每条任务白加一次读。
            if (slowFired) {
              await reportCondition({ key: `cron-slow:${job.key}`, severity: 'warn', title: `定时任务「${job.name}」跑得异常慢`, detail: '' }, false).catch(() => {});
            }
          }
        }
        // Record the outcome (also re-bumps updatedAt to the true finish time).
        await prisma.systemState.update({ where: { key: `cron:${job.key}` }, data: { value: JSON.stringify(outcome).slice(0, 2000) } }).catch(() => {});
      }
    } catch { /* claim/registry error must not abort the rest of the tick */ }
    // 两条 push 分开写:`push({ key: job.key, ran })` 是 opsAlert 守卫切 runDueJobs 主体的终点锚,别合成三元。
    if (skipped) out.push({ key: job.key, ran, skipped });
    else out.push({ key: job.key, ran });
  }
  return out;
}
