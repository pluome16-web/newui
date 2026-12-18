import 'server-only';
import { prisma } from './prisma';
import { registerSubscriber, type DispatchEvent } from './promoDispatch';
import { applyReferralMilestones } from './referrals';
import { accrueRealtimeRebate } from './rebateAccrual';
import { tenantById } from './tenant';
import { runExecutorForEvent, runProgressForDraw, emptyExecSummary } from './promoExecutor';
import { AnalyticsEvents } from './analyticsEvents';
// 彩票计量码的**唯一构造点** —— 手拼会与分类前缀对不上,见下方 lottery.settled 分支。
import { gameCodeFor } from './lottery';
import { capsOf, eventRoundRef, gameExtOf } from './providerCapabilities';
import { findPushVoid } from './pushVoidRead';
import { applyPushVoid } from './pushVoid';
import { isLotteryPerBetEvent } from './dispatchFanOutSpec';
import { runLotteryPostSettle } from './lotteryPostSettle';

/** 三方事件的锚前缀。口径与「哪家是 1 注 N 派彩」一起登记在 `providerCapabilities`,
 *  **别在这里再写一遍字符串比较** —— 第三家会静默落进 PP 的幂等域(2026-08-07 收口)。 */
function providerPrefix(p: Record<string, unknown>): string {
  return capsOf(typeof p.provider === 'string' ? p.provider : null).codePrefix;
}


// 四个订阅者的注册(阶段 1 P6b)。**本模块是 dispatch 侧的唯一接线点** ——
// 业务逻辑仍在各自领域模块里,这里只做「事件 payload → 领域函数入参」的翻译。
//
// 三条不可违反:
// 1. **锚必须与直调路径推导出同一个值**。过渡期两条路径并存,靠的就是同锚短路;
//    锚一旦不同 = 双发真钱。每个订阅者下方注明锚的来源字段(全部来自 #164 契约)。
// 2. **订阅者内部再查一次开关**:批投递是异步的,事件入队时开关可能还没开、投递时已开
//    (或反之)。以**投递时刻**的开关为准 —— 与直调侧"事件发生时刻"读的是同一份
//    tenant.config,最坏情况是同一事件被两条路径各处理一次,由锚兜住。
// 3. **`recordWagering` 绝不进这里**(PRD §7 P0-1 资损级):打码推进是事务内同步副作用,
//    挪到 post-commit 会复活 `$100→$100×N`。本文件 grep 不到它就是这条的活证据。

/**
 * payload 里的**金额**字段。缺字段就抛,不静默当 0(2026-09-02 盘点 #9)。
 *
 * 原来是 `BigInt(String(v ?? '0'))` —— 缺字段变成 0,净亏 ≤ 0,订阅者直接 return:
 * **不发钱、不留痕、不告警**。而这个项目自己的纪律里写着「最坏的形态是看起来正常但不发钱」。
 *
 * 怎么才会缺字段:ADR-18 的口径是「payload 带版本,字段演进递增,**老数据不回改**」,
 * 所以「v2 改了字段名而库里还有 v1 老行」是设计内的正常状态;再加上「事件投递补漏」
 * 会给**老事件**补出投递行(订阅者后注册时),老 payload 就会走到新订阅者面前。
 *
 * 抛出去的代价是这条投递失败 —— 而失败**有重试、有计数、有降级判据报黄**,
 * 也就是说「payload 版本对不上」这件事当场就被看见,而不是等有人发现返佣少了。
 * 两个方向的代价完全不对称,所以选抛。
 *
 * ⚠️ 非金额字段(`groupName` 那种展示快照)保持宽松,仍用 `str` —— 它们缺了不影响算钱。
 */
const num = (v: unknown, field: string, subscriber: string): bigint => {
  if (v === null || v === undefined) {
    throw new Error(
      `订阅者 ${subscriber} 读不到金额字段 ${field} —— 多半是 payload 版本与订阅者对不上`
      + `(老事件 + 新订阅者)。不当 0 处理:当 0 会静默不发钱,而这条失败会重试并报黄`,
    );
  }
  return BigInt(String(v));
};
const str = (v: unknown): string => String(v ?? '');

// **没有租户 gate**(2026-07-25 L2 双轨退役)。此前每个 handler 开头都有一道
// `if (!(await gated(...))) return;` —— 关着时订阅者静默 no-op,**而投递行照样标 `done`**。
// 后果不只是"没切":`EventDispatch.done` 的含义从"处理了"变成了"看过了",靠这张表判断
// 链路健康会读出完全错误的结论。生产实测 `referral-commission: done 17` 里一条都没处理过。
// 删掉 gate 之后 done 恢复原意 —— 订阅者要么真的做完,要么留 pending/failed 让人看见。
let registered = false;

/** 幂等注册。**每个进入 dispatch/emit 路径的入口都要先调它** —— Next 的模块图按路由
 *  切分,不能假设某个模块一定被加载过;注册表是进程内状态,注册早于 fan-out 才有意义。
 *  (注册失败会抛:tier 没升到 trigger、缺锚、重名 —— 都是必须立刻暴露的配置错误。) */
export function ensurePromoSubscribers(): void {
  if (registered) return;
  registered = true;
  registerPromoSubscribers();
}

function registerPromoSubscribers(): void {
  // (退役批次2)充值奖励的旧订阅者 `deposit-bonus`(applyDepositBonus via dispatch)已删除 ——
  // 充值奖励的唯一执行体是下方的 `promo-executor`。

  // ── 推广里程碑 ← deposit.credited(immediate:低频、玩家期望即时到账)────────
  registerSubscriber({
    name: 'referral-milestone',
    events: ['deposit.credited'],
    mode: 'immediate',
    anchor: 'ReferralMilestoneAward @@unique(tenantId, userId, threshold)',
    timeoutMs: 10_000,
    async handler(ev) {
      const orderId = str((ev.payload as Record<string, unknown>).orderId);
      if (!orderId || !ev.userId) return;
      await applyReferralMilestones({ id: orderId, tenantId: ev.tenantId, userId: ev.userId });
    },
  });

  // (2026-09-17)推广返佣的逐局订阅者 `referral-commission` 已删除 —— 计佣改为按下线每日有效投注
  // 次日结算(定时任务 `referral-daily`,`referralDaily.ts`;PRD 2026-09-17-referral-turnover-commission)。
  // 上线前已排队、还没投递的旧投递行由一次性动作清掉(`oneTimeOpsSpec` 登记),否则会被判「订阅者未注册」反复重试。

  // (退役批次3)影子执行器订阅者已删除 —— 它的使命(为切换 gate 攒「7 天零 diff」证据)
  // 随双轨一起终结;PromoShadowHit 历史数据保留,只是停写。

  // ── **发放执行器** ← deposit.credited(immediate:充值奖励的唯一执行体)──────
  // 为什么是 immediate 而不是 batch:它承接的是旧同步直调的位置 —— 改成 batch 会让
  // 玩家的奖金晚到最多 15s(玩家盯着余额十几秒 = 客诉)。
  //
  // **不设租户 gate**(退役批次2):旧路径删除后它是唯一发放路径,若按租户配置 gate,
  // 漏配的租户就是「每笔充值零奖金且零信号」(#222 的陷阱永久化)。没有规则的租户
  // 天然 no-op(activeRulesFor 为空),gate 不承担任何语义。这条判断后来推广到了全部
  // 订阅者:2026-07-25 L2 双轨退役,租户级 gate 整体删除。
  // 幂等锚 = `RewardGrant @@unique(tenantId, idempotencyKey)`,键 = `promo:{ruleId}:{orderId}`
  // ——**不含 ruleVersion**:含了的话规则改版后重投同一事件就是二次发钱(见 promoExecutor 文件头)。
  // **`bet.settled` 是地基批 1 加的**(2026-08-01)。它的频率远高于充值,所以执行器
  // 第一件事是「按事件型短路」:没有投注类活规则的租户零业务查询(省不掉的只有
  // 每注一行 EventDispatch —— 与同样订阅 bet.settled 的 rebate-accrual 同量级)。
  // **覆盖面**:`bet.settled` 只有自研引擎与彩票逐注两个 emit 源;PP 与 cryptogame
  // 发的是 `round.settled`,故三方游戏的注不触发(向导据此不列三方游戏)。
  registerSubscriber({
    name: 'promo-executor',
    // 批 4a(2026-09-12)加 `round.settled`:三方游戏的整局结算。
    // **加订阅不等于给存量活动扩面** —— 执行器按 `spec.trigger.event !== ev.type` 逐条匹配,
    // 存量规则声明的是 `bet.settled`,整局事件匹配不上它们(`promoExecutor.ts:114`)。
    // ⚠️ 契约:同一局可能来多条 `round.settled`(免费旋转多次派彩)。发放那一侧靠
    // `RewardGrant.idempotencyKey` 锚在 roundId 上挡住重发(`promoEventInput` 那段写了理由);
    // **进度类任务(连赢/连输/活跃天)有意不跟过来** —— 计数器没有那种锚,一局多条会多数几次。
    // 批 4(2026-09-19)加账户类三型:注册 / 登录 / 绑定收款地址。
    // **三型都是 post-commit `.catch` 吞的 emit**,所以它们的升档对价是 anti-join 补漏
    // (`promoBackfill` 的三个扫描器)—— 先有补漏才翻的 tier,`assertSubscribable`
    // 在注册这一刻会再验一次:它们要是还挂着 `neverTrigger`,这行注册当场抛。
    // ⚠️ **`user.login` 的频率与投注同量级**(每次登录一行投递)。与 `bet.settled`
    // 同一条对价:执行器第一件事是按事件型短路,没有账户类活规则的租户零业务查询。
    events: [
      'deposit.credited', 'bet.settled', 'round.settled',
      'user.registered', 'user.login', 'wallet.bound',
    ],
    // **收**彩票逐注事件(PO 2026-09-17 Q2′=A:彩票注单照旧计入投注类活动)。
    // 挑战类的按期判定在 `promo-progress-draw`,执行器对逐注的进度推进按 `unitFor` 自己跳过 ——
    // 那是「按注发奖」与「按期推进」两件事,收不收逐注事件只管前者。
    lotteryPerBet: 'receive',
    mode: 'immediate',
    // 账户类的锚由 `promoEventInput.accountAnchor` 构造:注册 `reg:{userId}` ·
    // 绑定 `wallet:{userId}` · **登录 `login:{userId}:{dateKey}`(必须带日期,
    // 否则玩家第二天领不到且零报错)**。
    anchor: 'RewardGrant @@unique(tenantId, idempotencyKey) —— keys.promo(ruleId, 充值=orderId / 投注=bet:{roundId} / 账户类=accountAnchor)',
    timeoutMs: 15_000,
    async handler(ev) {
      const summary = emptyExecSummary();
      await runExecutorForEvent(ev, summary);
      // **summary 的出口**(审查 P1-9)。此前它是局部对象、用完即弃 —— 于是
      // budgetUnconfigured(规则声明自有预算却没配额度 = 静默停发)、triggerMismatch
      // (配置被绕过)这些信号在线上完全看不见。任一异常计数 >0 就发一条可观测事件。
      // base client + 不 await + .catch:与 reward.budget.blocked 同口径,告警尽力而为,
      // 绝不反噬发放路径(它已经跑完了,这里只是补一条信号)。
      if (summary.budgetUnconfigured || summary.triggerMismatch || summary.rejected || summary.invalidRules
        || summary.riskBlocked || summary.nonUsdSkipped || summary.optInMissing) {
        void AnalyticsEvents.promoExecAnomaly(prisma, {
          tenantId: ev.tenantId,
          budgetUnconfigured: summary.budgetUnconfigured, triggerMismatch: summary.triggerMismatch,
          rejected: summary.rejected, invalidRules: summary.invalidRules, riskBlocked: summary.riskBlocked,
          nonUsdSkipped: summary.nonUsdSkipped, optInMissing: summary.optInMissing,
        }).catch(() => { /* 告警尽力而为 */ });
      }
    },
  });

  // ── **游戏挑战:按期判定** ← lottery.settled(batch)────────────────────────
  // 单独一个订阅者而不是并进 `promo-executor`,有两个原因:
  //  ① 模式不同 —— 逐注要 immediate(玩家盯着余额),整期结算是后台作业,batch 就够;
  //  ② 事件形状不同 —— lottery.settled 是**租户级**(没有 userId),
  //     `runExecutorForEvent` 第一件事就是 `if (!ev.userId) return`,并进去等于永不执行。
  // 六合彩的逐注 `bet.settled` 由执行器按 `unitFor(game)==='draw'` 主动跳过,
  // 两边不会重复计 —— 那道跳过与这里的订阅是**同一个决定的两半**,少任一半都出错:
  // 少了跳过 = 同期算两遍;少了订阅 = 六合彩的挑战活动永不推进(且零信号)。
  registerSubscriber({
    name: 'promo-progress-draw',
    events: ['lottery.settled'],
    mode: 'batch',
    anchor: 'PromoProgressEntry @@unique(ruleId, userId, anchor) —— anchor = draw:{drawId}',
    timeoutMs: 30_000,
    async handler(ev) {
      const summary = emptyExecSummary();
      await runProgressForDraw(ev, summary);
      if (summary.budgetUnconfigured || summary.rejected || summary.riskBlocked || summary.optInMissing) {
        void AnalyticsEvents.promoExecAnomaly(prisma, {
          tenantId: ev.tenantId,
          budgetUnconfigured: summary.budgetUnconfigured, triggerMismatch: 0,
          rejected: summary.rejected, invalidRules: 0, riskBlocked: summary.riskBlocked, nonUsdSkipped: 0,
          optInMissing: summary.optInMissing,
        }).catch(() => { /* 告警尽力而为 */ });
      }
    },
  });

  // ── **六合彩结算后效果** ← lottery.settled(immediate)────────────────────────
  // 中奖站内信 · 大奖风控标记 · VIP 定级(T06b · PRD 2026-09-17-lottery-settle-throughput §3.5)。
  // 原来由 `settleDraw` 在收尾后逐人直调、吞异常 —— 进程中途重启就永远不补,重跑就重发信。
  // 现在按期成组做,锚(`LotteryDrawEffect`)与信 / 标记同事务;全部口径在 `lotteryPostSettle.ts`。
  // **为什么是 immediate**:「本期结算了」这条事件排在该期全部逐注投递行**之后**,只挂批量的话
  // 5 万注的期次中奖信要排一个小时以上;`settleDraw` 收尾后立即投递,批量投递兜底(与充值 #170 同形)。
  registerSubscriber({
    name: 'lottery-post-settle',
    events: ['lottery.settled'],
    mode: 'immediate',
    anchor: 'LotteryDrawEffect @@unique(tenantId, drawId, userId, kind)',
    timeoutMs: 30_000,
    async handler(ev) {
      await runLotteryPostSettle(ev);
    },
  });

  // ── **真人局和局退本** ← round.settled(batch)─────────────────────────────────
  // 三方真人局「派彩正好等于下注」= 和局退本,这一局不算流水(PRD 2026-10-11-live-push-void)。
  // **为什么是订阅者、不在派彩事务里**:第一版挂在整局结算出口、与派彩同一事务,端到端实测远端库慢时
  // 冲正那几样 5 秒内跑不完,**派彩事务整个超时回滚 —— 玩家那一局的钱没付出去**。认定只决定算不算流水,
  // 绝不能拖住付钱;放到这里,派彩先提交,认定在自己的事务里做,失败由投递重试、重试用尽进失败计数。
  // **为什么是 batch**:immediate 会在钱包回调返回之前同步跑,等于把那几秒又加回游戏商的回调上。
  // 三条结算路径(实时完结 / 补漏 / 输局补计)都经整局结算出口发这条事件,所以只挂这一处。
  registerSubscriber({
    name: 'push-void',
    events: ['round.settled'],
    mode: 'batch',
    anchor: 'ProviderRoundPushVoid @@unique(tenantId, provider, userId, roundKey) —— roundKey = 事件里的复合局号',
    // 认定事务自己 15 秒超时 + 最多等 5 秒拿连接;超时重投时唯一键让第二次什么都不做。
    timeoutMs: 25_000,
    async handler(ev) {
      const p = ev.payload as Record<string, unknown>;
      if (!ev.userId || p.kind !== 'provider' || typeof p.provider !== 'string') return;
      await applyPushVoid({
        provider: p.provider, tenantId: ev.tenantId, userId: ev.userId, gameCode: str(p.game),
        roundKey: str(p.roundRef), txRef: str(p.txRef),
        betTotalCents: num(p.betTotalCents, 'betTotalCents', 'push-void'),
        winTotalCents: num(p.winTotalCents, 'winTotalCents', 'push-void'),
      });
    },
  });

  // ── 实时返水 ← 下注侧事件(batch)─────────────────────────────────────
  // 锚 = #160 的业务事实键,三源与直调同值:
  //   inhouse   `round:{roundId}`                 PP `pp:{txRef}`
  //   lottery   `lottery:{drawId}:{userId}:{play}`(按 play 聚合;锚与 L2 退役前 lottery.ts 的直调路径逐字相同)
  // **PP 挂 bet.placed 而非 round.settled**:返水按下注计提(bet 侧),#164 契约如此。
  registerSubscriber({
      name: 'rebate-accrual',
      events: ['bet.settled', 'bet.placed', 'lottery.settled'],
      // **不收**彩票逐注事件:六合彩返水按期、按玩法在下面 `lottery.settled` 分支里算,
      // 逐注那一行收到也只是跳过 —— 一期几万注就是几万行白跑的投递(PRD 2026-09-17 §3.2)。
      lotteryPerBet: 'skip',
      mode: 'batch',
      anchor: 'RebateAccrualLog @@unique(tenantId, anchor) —— #160',
      timeoutMs: 15_000,
      async handler(ev) {
        const tenant = await tenantById(ev.tenantId);
        if (!tenant) return;
        const p = ev.payload as Record<string, unknown>;

        if (ev.type === 'bet.settled') {
          // 彩票逐注跳过。扇出已按上面的声明不再给本订阅者写这类投递行,这句**保留**是兜存量:
          // 上线前已写下、还没跑完的投递行。收敛条件(队列里「彩票逐注 + rebate-accrual」的待处理行为 0)
          // 与删除时机见 docs/roadmap.md 任务池。判定只调纯层,全仓只有那一份。
          if (p.kind !== 'inhouse' || isLotteryPerBetEvent(ev.type, ev.payload)) return;
          if (!ev.userId || !p.roundId) return;
          await accrueRealtimeRebate({
            tenant, userId: ev.userId, gameCode: str(p.game), kind: 'inhouse',
            betCents: num(p.betCents, 'betCents', 'rebate-accrual'), anchor: `round:${str(p.roundId)}`, asOf: ev.occurredAt,
          });
          return;
        }
        if (ev.type === 'bet.placed') {
          if (!ev.userId) return;
          // 已被认定为和局退本的局不再计提(PRD 2026-10-11-live-push-void)。本订阅者与认定(`push-void`)
          // 都是批量异步跑,先后不定:认定先 → 这里挡住;这里先 → 认定冲正时按同一个锚把这笔冲掉。
          // 不挡的话,认定先跑完之后这里又把返水计进去,而且再也不会被冲掉。
          if (typeof p.provider === 'string' && p.roundRef) {
            const roundKey = eventRoundRef(p.provider, gameExtOf(p.provider, str(p.game)), str(p.roundRef));
            if (await findPushVoid(tenant.id, p.provider, ev.userId, roundKey)) return;
          }
          await accrueRealtimeRebate({
            tenant, userId: ev.userId, gameCode: str(p.game), kind: 'provider',
            betCents: num(p.betCents, 'betCents', 'rebate-accrual'), anchor: `${providerPrefix(p)}:${str(p.txRef)}`, asOf: ev.occurredAt,
          });
          return;
        }
        // lottery.settled:按 (userId, play) 聚合,锚与直调逐字一致
        const drawId = str(p.drawId);
        const bets = await prisma.lotteryBet.groupBy({
          by: ['userId', 'play'], where: { tenantId: ev.tenantId, drawId, status: { in: ['WON', 'LOST'] } },
          _sum: { amountCents: true },
        });
        const draw = await prisma.lotteryDraw.findUnique({ where: { id: drawId }, select: { lotteryCode: true } });
        for (const b of bets) {
          // **必须用 `gameCodeFor`**(2026-07-25 修):彩票计量码是 `hk6:tema`(**冒号**),
          // `gameCategories.LOTTERY_CODE_PREFIXES` 按 `hk6:` 前缀把它归进「彩票」分类。
          // 这里原本手拼了 `hk6-tema`(**连字符**)—— 前缀匹配不上,分类回退到「原创」,
          // 于是六合彩的实时返水按原创组的比例算;原创组没配实时返水时**一分不发,且零报错**。
          // (L2 退役把直调换成订阅者时引入,与直调口径不一致 —— 而"锚一致"掩盖了"码不一致"。)
          await accrueRealtimeRebate({
            tenant, userId: b.userId, gameCode: gameCodeFor(b.play, draw?.lotteryCode ?? undefined), kind: 'inhouse',
            betCents: b._sum.amountCents ?? 0n, anchor: `lottery:${drawId}:${b.userId}:${b.play}`, asOf: ev.occurredAt,
          });
        }
    },
  });
}
