// 事件 payload → 规则求值输入。**纯模块:无 IO、无 Prisma、无 server-only。**
//
// ── 为什么单独抽一个文件(改动纪律 ②ˣ)───────────────────────────────────────
// 「这条事件给规则引擎喂什么」是一条**判定口径**,而口径类缺陷 grep 守卫抓不到:
// 字段名还在、类型对得上,指的东西却变了(2026-07-31 的 upstreamCatalog 就是这么连错
// 两次而守卫两次全绿)。所以口径落在这个无 IO 的模块里,断言直接喂真实 payload 形状跑。
//
// ── 一个刻意的 fail-closed(ADR-29 的同款取向)────────────────────────────────
// 非 USD 的投注事件**不参与**投注类促销,而不是拿汇率近似换算一个基数出来。
// 今天两个 emit 源(自研 play 路由写死 'USD'、彩票写死 'USD')都恒为 USD,这条分支
// 不可达;将来真出现别的计价币,fail-closed 会逼人先决定换算口径,而不是让一个
// 浮点近似悄悄成为发钱的基数。跳过要**计数可见**(见 ExecSummary.nonUsdSkipped),
// 不可静默 —— 静默的形态是「某类玩法的活动一直不发,没人知道为什么」。

import { outcomeOf, type BetOutcome } from './promoProgress';
import { ACCOUNT_CURRENCY } from './money';

/** 规则求值看到的事件。判别式 `kind` 与 `EVENT_FIELDS_BY_TRIGGER` 的分区一一对应。 */
export type PromoEventInput =
  | {
    kind: 'deposit';
    /** 幂等锚 + 组级互斥键的后缀。充值 = orderId(一笔充值一份奖金)。 */
    anchor: string;
    usdCents: bigint;
    depositIndex: number;
    /** **当天**第几笔已入账充值(1-based,含本笔,按租户时区分天;批 1)。
     *
     *  与 `depositIndex` 一样**在入账事务里算定、随事件走**,不是求值时现算 ——
     *  现算有两个都会兑现的坑(deposits.ts `depositIndexInTx` 头部写着同一件事):
     *    · 补漏重放一笔三天前的充值会算成**今天**的名次(#171 逐字同型);
     *    · 同一玩家两笔并发入账都在锁外数一遍 → 双双算出「今天第 1 笔」→ 每日首存加赠发两笔。
     *  **载荷 additive optional,不 bump 版本**(#162):存量事件缺它 → undefined →
     *  判不满足,方向是收紧,不会误发。 */
    depositIndexToday?: number;
    /** 支付方式(批 3):'crypto' | 'fiat'。载荷 v2 起就有,此前只是没做成条件。 */
    method?: string;
    /** 充值网络(批 3)。**法币是 undefined** —— 条件按「取不到值 = 判不满足」处理,
     *  也就是配了链的活动对法币充值天然不发,方向是收紧。 */
    network?: string;
    /** **玩家实际充的是什么币**(USDT / USDC / CNY …),不是记账币种 ——
     *  `usdCents` 早就折成 USD 了,这一项回答的是「他从哪种资产进来的」。
     *  载荷 additive optional(D-17),存量事件缺它 → undefined → 条件判不满足。 */
    currency?: string;
  }
  | {
    kind: 'bet';
    /** 投注 = **业务事实键**(GameRound.id / LotteryBet.id),取不到才退回事件行 id。
     *  用业务键而不是事件 id:补漏若为同一局重复合成事件(anti-join 失效),
     *  业务键仍是同一把锚,幂等挡得住;事件 id 就挡不住了。 */
    anchor: string;
    betUsdCents: bigint;
    payoutUsdCents: bigint;
    /** 供应商/引擎口径的「中奖」布尔。**只服务 `event.win` 条件字段,不要拿它判连胜** ——
     *  它是两态的,和局(退本金)在这里长得和输一模一样;plinko 弹进 0.2 倍的槽也是 `true`。 */
    win: boolean;
    /** 净额口径的三态事实(见 `outcomeOf`)。带状态活动**只看这个**:
     *  和局 → DRAWN(不计不断)· 中了但净亏 → LOST · 对冲双边 → LOST。 */
    outcome: BetOutcome;
    game: string;
    multiplier: number;
    /** 厂商(批 3)。自研与彩票是 `inhouse`;三方取载荷里的那一家。
     *  **不查库** —— 两种事件的载荷里各自都有,查库是给分类/场馆准备的,厂商不需要。 */
    provider?: string;
  }
  | {
    /**
     * **账户类事件**(批 4,2026-09-19):注册 / 登录 / 绑定收款地址。
     *
     * 与另外两种的本质差别:**它没有金额**。所以金额公式只有 `fixed` 一档能用
     * (别的档的基数字段都不属于这三型,zod 的归属校验自动拒掉),
     * 打码基数只能 `BONUS`(`wageringBasisMustBeBonus`)。
     */
    kind: 'account';
    /** 哪一件事。**分成三个值而不是一个布尔**,条件字段按它取值。 */
    event: AccountTriggerEventName;
    // ⚠️ **这一档刻意没有 `anchor` 字段**:登录的锚要按租户时区算日期,而本文件是纯层、
    // 拿不到租户。留一个空串让调用方填的写法,漏填时是「全站同规则共用一把键、
    // 只发得出第一笔」且零报错;不给这个字段则 `input.anchor` 在这一支上**编译不过** ——
    // 让 typecheck 逼调用方去调 `accountAnchor`,而不是靠人记得填。
    /** 注册:有没有上级代理。 */
    referred?: boolean;
    /** 登录:这次走没走两步验证。 */
    twoFactor?: boolean;
    /** 绑定:绑的是哪一类地址(EVM / TRON)。 */
    addressFamily?: string;
  };

/** 账户类的三个事件型名。**与 `promoRules.ACCOUNT_TRIGGER_EVENTS` 同值** ——
 *  这里不 import 它:本文件是纯层叶子,而那边的依赖链上有 `node:crypto`。
 *  两份一致由 `test/promoAccountTrigger.test.ts` 逐字比对钉住(手抄必漂)。 */
export type AccountTriggerEventName = 'user.registered' | 'user.login' | 'wallet.bound';
export const ACCOUNT_EVENT_NAMES: readonly AccountTriggerEventName[] = ['user.registered', 'user.login', 'wallet.bound'];

/**
 * 账户类事件的**发放锚**(= `keys.promo(ruleId, <这里>)` 的后缀)。
 *
 * 三条口径,写错任一条都是资金缺陷:
 * ① **注册 / 绑定是终身键**(`reg:{userId}` / `wallet:{userId}`)。第二次是错误的:
 *    一个人只注册一次;绑第二个地址不该再送一份(解绑再绑就能反复领)。
 *    **补漏会重投同一件事**,所以锚不能是事件行 id —— 那样补漏出来的那条就是新锚,
 *    同一件事发两笔。
 * ② **登录键里必须带日期**(`login:{userId}:{dateKey}`)。这一型承载的是
 *    「**当日**首次登录」:当天第二次登录撞上 `RewardGrant @@unique` 幂等短路,
 *    第二天换一个 dateKey 就能再领。给终身键的形态是**玩家第二天领不到且零报错**
 *    (money-and-ledger 自检清单第 3 条的反向形态:合法的重复被当成错误挡下)。
 * ③ **`dateKey` 必须按租户时区算**(调用方传 `dayKeyInTz(occurredAt, offsetMin)`)。
 *    按服务器时区切的话,UTC+8 的租户每天有 8 小时算在前一天上 —— 玩家在晚上
 *    领过一次,凌晨那次又领一次,而后台看到的日期与它对不上(ADR-42)。
 */
export function accountAnchor(event: AccountTriggerEventName, userId: string, dateKey: string): string {
  switch (event) {
    case 'user.registered': return `reg:${userId}`;
    case 'wallet.bound': return `wallet:${userId}`;
    case 'user.login': return `login:${userId}:${dateKey}`;
  }
}

export type PromoEventInputResult =
  | { ok: true; input: PromoEventInput }
  /** malformed = payload 缺字段/取值非法(老版本事件、坏数据);non-usd 见文件头;
   *  unsupported = 这个事件型没有输入映射(订阅了却没实现,应当在接线时就红)。 */
  | { ok: false; reason: 'malformed' | 'non-usd' | 'unsupported' };

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}
/** payload 里的金额是**最小单位整数字符串**(BigInt 安全)。非法一律 null,不猜。 */
function centsOf(v: unknown): bigint | null {
  const s = typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null;
  if (s === null || !/^\d+$/.test(s)) return null;
  return BigInt(s);
}

/**
 * @param type      事件型(`AnalyticsEvent.type`)
 * @param payload   事件 payload(已由 emit 侧 zod 校验过形状,这里仍逐字段窄化 ——
 *                  存量老版本事件的形状可能比现在的 schema 少字段)
 * @param eventId   事件行 id(投注取不到业务键时的兜底锚)
 */
export function promoEventInputFor(
  type: string,
  payload: Record<string, unknown>,
  eventId: string,
): PromoEventInputResult {
  if (type === 'deposit.credited') {
    const anchor = str(payload.orderId);
    const usdCents = centsOf(payload.usdCents);
    const depositIndex = typeof payload.depositIndex === 'number' ? payload.depositIndex : 0;
    // 与旧执行器逐字同判据(usdCents<=0 || depositIndex<=0 || !orderId → 不处理)。
    if (!anchor || usdCents === null || usdCents <= 0n || depositIndex <= 0) return { ok: false, reason: 'malformed' };
    return {
      ok: true,
      input: {
        kind: 'deposit', anchor, usdCents, depositIndex,
        // 当天第几笔(批 1)。**窄化成正整数**:存量事件没有这个键,0 / 负数 / 非数字
        // 一律当没有 —— 落成 0 会让「今天第 1 笔」这类条件在坏数据上判不满足之外,
        // 还让 `gte 1` 这种写法把它读成「今天一笔都没有」。
        depositIndexToday: typeof payload.depositIndexToday === 'number' && payload.depositIndexToday > 0
          ? Math.trunc(payload.depositIndexToday) : undefined,
        // 窄化到字符串:老事件缺这两个字段时是 undefined,条件判不满足 —— 方向是收紧。
        method: str(payload.method) ?? undefined,
        network: str(payload.network) ?? undefined,
        currency: str(payload.currency) ?? undefined,
      },
    };
  }

  if (type === 'bet.settled') {
    const currency = str(payload.currency);
    const betCents = centsOf(payload.betCents);
    const payoutCents = centsOf(payload.payoutCents) ?? 0n;
    const game = str(payload.game);
    const win = payload.win;
    const multiplier = payload.multiplier;
    if (!game || betCents === null || betCents <= 0n || typeof win !== 'boolean' || typeof multiplier !== 'number') {
      return { ok: false, reason: 'malformed' };
    }
    if (currency !== ACCOUNT_CURRENCY) return { ok: false, reason: 'non-usd' }; // 见文件头
    return {
      ok: true,
      input: {
        kind: 'bet',
        anchor: str(payload.roundId) ?? eventId,
        betUsdCents: betCents, // USD 计价 → 最小单位即 USD 分,无需换算
        payoutUsdCents: payoutCents,
        // 三态由**净额**判,不由 `win` 判 —— 口径单源在 promoProgress.outcomeOf。
        // 实核过两个 emit 源:自研 `payout = 本金 × 倍数`、彩票 `WON=本金×赔率 / DRAWN=本金 / LOST=0`,
        // 两边的 payoutCents 都是**含本金的回收额**,所以「> 本金」就是净赢。
        outcome: outcomeOf({ betCents, payoutCents }),
        win, game, multiplier,
        // 逐注事件只有自研与彩票会发(契约见 eventTypes),所以这里恒为自研。
        provider: 'inhouse',
      },
    };
  }

  // ── 三方整局结算(批 4a,2026-09-12)────────────────────────────────────────
  //
  // 三方(cryptogame / EliteHubz)**不发逐注事件** —— 契约里 `result` 恒为 null,
  // 逐注数据我方从来没有过。它发的是整局的 `round.settled`。
  //
  // **出参仍然是 `kind: 'bet'`,不新建一种输入形态**:整局事件把这个形态要的七个字段
  // 全都拿得到,含义从「这一注」变成「这一局」。另造一套的形态是两套条件词汇,
  // 而运营要在两套里各学一遍同样的东西。
  //
  // ⚠️ **锚必须是 roundId,不能退回 eventId**:契约写着「每 round ≥1 条
  // (bonus/free-spin 多 win 合法)」,同一局会来多条事件。退回 eventId 的话每条都是
  // 新锚 —— 免费旋转转出三次派彩就发三笔奖金。取不到 roundRef 就**判为畸形不处理**,
  // 宁可漏发也不能重发(与返佣的整轮判据同一条家法)。
  if (type === 'round.settled') {
    const currency = str(payload.currency);
    const game = str(payload.game);
    const roundRef = str(payload.roundRef);
    const betCents = centsOf(payload.betTotalCents);
    const winCents = centsOf(payload.winTotalCents) ?? 0n;
    if (!game || !roundRef || betCents === null || betCents <= 0n) return { ok: false, reason: 'malformed' };
    if (currency !== ACCOUNT_CURRENCY) return { ok: false, reason: 'non-usd' };
    const provider = str(payload.provider);
    return {
      ok: true,
      input: {
        kind: 'bet',
        // 供应商前缀:两家的 roundRef 各自只在自己那边唯一,不加前缀会跨厂商撞锚。
        anchor: `${provider ?? 'provider'}:${roundRef}`,
        betUsdCents: betCents,
        payoutUsdCents: winCents,
        outcome: outcomeOf({ betCents, payoutCents: winCents }),
        // 整局口径的「中奖」= 这一局有没有派彩。与自研那个供应商布尔不是同一件事,
        // 但对条件字段 `event.win` 的语义是一致的:玩家这一把有没有拿到钱。
        win: winCents > 0n,
        game,
        provider: provider ?? undefined,
        // 整局赔付倍数 = 派彩 ÷ 总投注。betCents > 0 上面已经保证。
        multiplier: Number(winCents) / Number(betCents),
      },
    };
  }

  // ── 账户类三型(批 4,2026-09-19)────────────────────────────────────────────
  //
  // **锚不在这里拼**:登录那一档要按租户时区算日期,而这一层是纯的、拿不到租户。
  // 这一支的输入类型上**根本没有 `anchor` 字段**,调用方不调 `accountAnchor` 就编译不过。
  if ((ACCOUNT_EVENT_NAMES as readonly string[]).includes(type)) {
    const ev = type as AccountTriggerEventName;
    return {
      ok: true,
      input: {
        kind: 'account', event: ev,
        // 逐字段窄化:存量/补漏事件可能缺键 → undefined → 条件判不满足(方向收紧)。
        referred: typeof payload.referred === 'boolean' ? payload.referred : undefined,
        twoFactor: typeof payload.twoFactor === 'boolean' ? payload.twoFactor : undefined,
        addressFamily: str(payload.family) ?? undefined,
      },
    };
  }

  return { ok: false, reason: 'unsupported' };
}

/**
 * 公式基数字段 → 具体数值。取不到返回 null。
 *
 * 与 `promoRules.formulaBasisField` 成对:那个说"公式想读哪个字段",这个说"这条事件
 * 里那个字段是多少"。**zod 的归属校验保证配得出来的组合在这里都取得到值** ——
 * 返回 null 只会发生在绕过服务层写 spec 的路径上,调用方按 0 处理(→ zero-amount 跳过),
 * 不抛错(抛点在执行器 try 之外,一条坏 spec 会掀掉整租户,#211 同型)。
 */
export function basisCentsFor(input: PromoEventInput, field: string | null): bigint {
  if (field === null) return 0n; // fixed:不读事件
  switch (field) {
    case 'event.usdCents': return input.kind === 'deposit' ? input.usdCents : 0n;
    case 'event.betUsdCents': return input.kind === 'bet' ? input.betUsdCents : 0n;
    // ladder 的 byIndex 不是金额基数,笔序另经 depositIndexOf 传;这里返回 0 不参与。
    default: return 0n;
  }
}

/** 阶梯公式用的笔序。投注事件没有"第几笔"语义 → 1(ladder 已由归属校验挡在投注规则外)。 */
export function depositIndexOf(input: PromoEventInput): number {
  return input.kind === 'deposit' ? input.depositIndex : 1;
}
