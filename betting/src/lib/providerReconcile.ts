// **三方注单逐笔勾对的判定层**(纯模块:无 IO、无 `server-only`、零 prisma import)。
//
// T13,PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.7 B2。
// 本层回答一件事:**「这一天,我方那份账与对方那份账,哪几局对不上」**。
// 谁去库里取数、结果写哪一行,都在 IO 层(EliteHubz 是 `elitehubzReconcile.ts`)。
//
// ── 为什么要单独成层 ────────────────────────────────────────────────────────
// 勾对的判定里有四个量会随口径变(归日、局键、金额分桶、类别),而它们全都**没有报错面**:
// 判错了的表现是「差异表看起来很正常」,不是异常。纯层的意义是能喂数据直接跑断言 ——
// 埋进取数函数里的话,守卫只能 grep 源码,而 grep 永远证明不了那个符号此刻指的是什么(纪律 ②ˣ)。
//
// ── 供应商无关 ──────────────────────────────────────────────────────────────
// 键怎么拼、交易号怎么还原、归日用哪把尺子,**全部由调用方算好传进来**。
// 本层不认识 EliteHubz、不认识 cryptogame,只做集合运算与金额比对。
//
// ── 金额 ────────────────────────────────────────────────────────────────────
// 一律 BigInt 最小单位(USD 分),禁浮点(`.claude/rules/money-and-ledger.md`)。

/** 四类结果。类别名即业务含义,页面与告警文案都从它派生。 */
export type ReconcileClass =
  /** 两边都有,且下注与派彩都相等 —— 唯一的「对上了」 */
  | 'matched'
  /** **对方有我方没有**:对方记了一笔我方没记账 🔴 */
  | 'theirsOnly'
  /** 我方有对方没有:对方漏记,或对方把这一局归到了别的天 🟡 */
  | 'oursOnly'
  /** 两边都有,金额不等 🔴 */
  | 'amountDiff';

/** 我方一局(由调用方把当日 `ProviderTransaction` 按局聚合好)。 */
export interface OurRound {
  /** 严格局键:游戏码 + 局号,经 `providerCapabilities` 算,**不许调用方手拼** */
  key: string;
  /** 松匹配键:只有局号。严格键对不上时的第二次机会(见 `matchRounds`) */
  looseKey: string;
  roundRef: string;
  gameCode: string | null;
  tenantId: string;
  userId: string;
  /** 下注合计(`type='BET'` 的行),正数分 */
  betCents: bigint;
  /** 派彩合计(`type='WIN'` 的行),正数分 */
  payoutCents: bigint;
  /** 这一局的 BET 腿 `txRef` 清单 —— 交易号锚点核对用 */
  betTxRefs: string[];
  /**
   * **BET / WIN 之外的腿**(退款族 REFUND / CREDIT,T06 在做)。
   * 绝不静默丢弃:它们的方向取决于该笔是退本金还是收回派彩,本层看不出来,
   * 猜一个方向的后果是把一局**错判成 matched**,而那是最坏的形态(绿灯骗人)。
   * 所以带这类腿的局一律标出来,由人(与 T14 的日汇总)决断。
   */
  otherLegs: { txRef: string; type: string; amountCents: bigint }[];
  /** 这一局在我方最早出现的时刻 —— **仅在对方那边找不到这一局时**才拿来归日 */
  firstSeenAt: Date;
}

/** 对方一局(由调用方从第二份账 `ProviderBetOrder` 读出)。 */
export interface TheirRound {
  key: string;
  looseKey: string;
  orderId: string;
  gameCode: string;
  betCents: bigint;
  payoutCents: bigint;
  /**
   * 对方原始交易号**按我方口径拼成的 `txRef`**。
   * 直接拿对方的原始交易号去比我方 `txRef` 会得到「全部对不上」——
   * 我方的是拼过的超集(`{厂商码}:{局号}:{交易号}:{类型}`),这条口径不可逆。
   * null = 对方这一局一笔带交易号的交易都没给(拉取那条任务已单独报 `missingBetTxn`)。
   */
  expectedBetTxRef: string | null;
  /** 对方给的结算日(已是该家归日基准的那个时刻) */
  settleDate: Date;
  /** 对方 `Status` 原样透传 */
  result: string | null;
}

export interface ReconcileEntry {
  cls: ReconcileClass;
  key: string;
  gameCode: string | null;
  roundRef: string | null;
  orderId: string | null;
  tenantId: string | null;
  userId: string | null;
  /** 我方这一局的金额构成(null = 我方没有这一局) */
  ours: { betCents: bigint; payoutCents: bigint } | null;
  /** 对方这一局的金额构成(null = 对方没有这一局)。**孤儿单要看的就是这一格** */
  theirs: { betCents: bigint; payoutCents: bigint; result: string | null } | null;
  /**
   * 交易号锚点核对结果:
   * `matched` = 对方交易号拼出来的 `txRef` 在我方这一局里找得到;
   * `mismatched` = 找不到(两张表连不起来,这一局是靠局号对上的);
   * `unknown` = 对方没给交易号,或这一局只有一边有。
   */
  txAnchor: 'matched' | 'mismatched' | 'unknown';
  /** 严格键对不上、靠局号松匹配上的 —— 通常是两边游戏码不一致 */
  keyRelaxed: boolean;
  /** 带 BET/WIN 之外的腿(退款族),勾对结果对这一局**不作数** */
  hasOtherLegs: boolean;
  /**
   * 对方账上这一局**下注与派彩都是 0**。
   * 今天最常见的成因是**促销赠额**:对方的 `Gift` 不并进 payout(拉取层的口径),
   * 而下发赠额的两个动词(`/promowin`、`/wallet`)我方现在还是 906 拒 —— 于是
   * 「对方有我方没有」且金额构成全 0。**这不是豁免**:它照样算 `theirsOnly`、照样让当日
   * 落 `DIFF`,只是让人一眼分得清它和「对方多派了一笔钱」不是一回事。
   * 块 A 的赠额动词落地后,这一类会自然消失(我方开始有账,变成 matched)。
   */
  theirsZeroAmount: boolean;
}

export interface ReconcileCounts {
  matched: number;
  theirsOnly: number;
  oursOnly: number;
  amountDiff: number;
  /** 其中:对方账上金额全 0 的孤儿局(今天 = 促销赠额,见 `theirsZeroAmount`) */
  theirsZeroAmount: number;
  /** 其中:靠局号松匹配上的(两边游戏码不一致) */
  keyRelaxed: number;
  /** 其中:交易号锚点连不上的(**只数两边都有的局**) */
  txAnchorMismatch: number;
  /** 其中:带退款族腿、勾对不作数的局 */
  otherLegs: number;
}

export interface ReconcileResult {
  provider: string;
  day: string;
  /** 落 `ProviderDailyStatement.diffFlag` 的值 */
  diffFlag: 'CLEAN' | 'DIFF' | 'UNCHECKED';
  counts: ReconcileCounts;
  /** 逐局清单。**matched 不进这里**(一天可能几万局),只留三类差异 + 计数 */
  entries: ReconcileEntry[];
  /** 我方当日合计(只含归到本日的局) */
  oursTotals: { betCents: bigint; payoutCents: bigint };
  theirsTotals: { betCents: bigint; payoutCents: bigint };
}

export interface ReconcileInput {
  provider: string;
  /** `yyyy-MM-dd` */
  day: string;
  /**
   * 我方的局。**范围要比本日宽**(±1 天):落在日界附近的局,归日由对方说了算,
   * 只取本日窗口的话它根本进不了候选集,而表现是「我方少一局」而不是报错。
   */
  ourRounds: OurRound[];
  /**
   * 对方的局。**同样要比本日宽** —— 见 `resolveDay`:我方一局的归日由对方那一局决定,
   * 所以哪怕对方把它归到了别的天,也得能查到它,否则我方那一局会被算进本日变成假的 `oursOnly`。
   */
  theirRounds: TheirRound[];
  /**
   * 这一天**到底拉到对方单没有**。false → `UNCHECKED`。
   * 「对方那天一局都没有」和「我方根本没去拉」在数据上长得一模一样,
   * 而后者落 `CLEAN` 就是绿灯骗人(schema 注释明写:比红灯误报糟得多)。
   */
  theirPulled: boolean;
  /**
   * 归日尺子。**必须与拉取落库时用的是同一个函数** —— 两边各算一次日界的话,
   * 差 8 小时会让每天首尾两批注单永远对不上,而金额侧完全正常、没有任何报错。
   */
  dayKeyOf: (at: Date) => string;
}

/**
 * 两边配对。**严格键优先,松匹配兜底。**
 *
 * 松匹配(只按局号)存在的理由:两边的游戏码不一定一致 —— 对方那一局的 `GameCode`
 * 可能缺席(拉取层落成空串),或与我方目录里的码差一个大小写。严格键在这种时候会
 * 把**同一局**劈成一条 `theirsOnly`(🔴)加一条 `oursOnly`(🟡),而真相只是游戏码对不上。
 *
 * 松匹配**只在两边各剩恰好一条候选时**才认 —— 局号在本项目按「会撞号」处理
 * (`providerCapabilities.compositeRoundRef`),多于一条时宁可报差异也不乱配。
 */
function matchRounds(ourRounds: OurRound[], theirRounds: TheirRound[]) {
  const pairs = new Map<string, { ours: OurRound; theirs: TheirRound; relaxed: boolean }>();
  const theirByKey = new Map<string, TheirRound>();
  for (const t of theirRounds) theirByKey.set(t.key, t);

  const ourLeft: OurRound[] = [];
  const usedTheirs = new Set<string>();
  for (const o of ourRounds) {
    const t = theirByKey.get(o.key);
    if (t && !usedTheirs.has(t.orderId)) {
      usedTheirs.add(t.orderId);
      pairs.set(o.key, { ours: o, theirs: t, relaxed: false });
    } else {
      ourLeft.push(o);
    }
  }

  const theirLeftByLoose = new Map<string, TheirRound[]>();
  for (const t of theirRounds) {
    if (usedTheirs.has(t.orderId)) continue;
    const arr = theirLeftByLoose.get(t.looseKey) ?? [];
    arr.push(t);
    theirLeftByLoose.set(t.looseKey, arr);
  }
  const ourLeftByLoose = new Map<string, OurRound[]>();
  for (const o of ourLeft) {
    const arr = ourLeftByLoose.get(o.looseKey) ?? [];
    arr.push(o);
    ourLeftByLoose.set(o.looseKey, arr);
  }

  const ourUnmatched: OurRound[] = [];
  for (const [loose, ours] of ourLeftByLoose) {
    const theirs = theirLeftByLoose.get(loose) ?? [];
    if (ours.length === 1 && theirs.length === 1) {
      usedTheirs.add(theirs[0].orderId);
      pairs.set(ours[0].key, { ours: ours[0], theirs: theirs[0], relaxed: true });
    } else {
      ourUnmatched.push(...ours);
    }
  }
  const theirUnmatched = theirRounds.filter((t) => !usedTheirs.has(t.orderId));
  return { pairs, ourUnmatched, theirUnmatched };
}

/**
 * **归日:对方说了算。**
 *
 * 我方一局的归属日 = 对方那一局的 `settleDate`(哪怕对方把它归到了别的天);
 * 对方那边根本没有这一局时,才退回用我方最早出现的时刻。
 *
 * 为什么不是「两边各按自己的时间算一次」:那正是本单被反复叮嘱的坑 ——
 * 我方 `ProviderTransaction` 上没有对方的结算时刻(`roundSettleTime` 只有 cryptogame 才下发),
 * 我方能用的只有落库时刻;一局在 GMT+0 日界前下注、日界后结清时,两边各算各的会把它
 * 劈成「我方 D 少一局 + 对方 D+1 多一局」,**每天首尾两批注单永远对不上,而金额侧完全正常**。
 */
function resolveDay(
  o: OurRound,
  paired: { theirs: TheirRound } | undefined,
  dayKeyOf: (at: Date) => string,
): string {
  return paired ? dayKeyOf(paired.theirs.settleDate) : dayKeyOf(o.firstSeenAt);
}

function anchorOf(ours: OurRound, theirs: TheirRound): 'matched' | 'mismatched' | 'unknown' {
  if (!theirs.expectedBetTxRef) return 'unknown';
  return ours.betTxRefs.includes(theirs.expectedBetTxRef) ? 'matched' : 'mismatched';
}

/**
 * 一天的勾对。**纯函数** —— 同样的入参永远给同样的结果,单测直接喂数据。
 */
export function reconcileDay(input: ReconcileInput): ReconcileResult {
  const { provider, day, dayKeyOf } = input;
  const { pairs, ourUnmatched, theirUnmatched } = matchRounds(input.ourRounds, input.theirRounds);

  const entries: ReconcileEntry[] = [];
  const counts: ReconcileCounts = {
    matched: 0, theirsOnly: 0, oursOnly: 0, amountDiff: 0,
    theirsZeroAmount: 0, keyRelaxed: 0, txAnchorMismatch: 0, otherLegs: 0,
  };
  const oursTotals = { betCents: 0n, payoutCents: 0n };
  const theirsTotals = { betCents: 0n, payoutCents: 0n };

  const bump = (e: ReconcileEntry) => {
    counts[e.cls]++;
    if (e.keyRelaxed) counts.keyRelaxed++;
    if (e.txAnchor === 'mismatched') counts.txAnchorMismatch++;
    if (e.hasOtherLegs) counts.otherLegs++;
    if (e.theirsZeroAmount) counts.theirsZeroAmount++;
    // matched 不进清单:一天可能几万局,`raw` 存不下,也没人会去读它们。
    // 三类差异逐局留证 —— 「对不上的要说得出是哪一局」是本单的全部意义。
    if (e.cls !== 'matched') entries.push(e);
  };

  for (const [, p] of pairs) {
    if (resolveDay(p.ours, p, dayKeyOf) !== day) continue;
    const same = p.ours.betCents === p.theirs.betCents && p.ours.payoutCents === p.theirs.payoutCents;
    oursTotals.betCents += p.ours.betCents;
    oursTotals.payoutCents += p.ours.payoutCents;
    theirsTotals.betCents += p.theirs.betCents;
    theirsTotals.payoutCents += p.theirs.payoutCents;
    bump({
      cls: same ? 'matched' : 'amountDiff',
      key: p.ours.key,
      gameCode: p.ours.gameCode,
      roundRef: p.ours.roundRef,
      orderId: p.theirs.orderId,
      tenantId: p.ours.tenantId,
      userId: p.ours.userId,
      ours: { betCents: p.ours.betCents, payoutCents: p.ours.payoutCents },
      theirs: { betCents: p.theirs.betCents, payoutCents: p.theirs.payoutCents, result: p.theirs.result },
      txAnchor: anchorOf(p.ours, p.theirs),
      keyRelaxed: p.relaxed,
      hasOtherLegs: p.ours.otherLegs.length > 0,
      theirsZeroAmount: false,
    });
  }

  for (const o of ourUnmatched) {
    if (resolveDay(o, undefined, dayKeyOf) !== day) continue;
    oursTotals.betCents += o.betCents;
    oursTotals.payoutCents += o.payoutCents;
    bump({
      cls: 'oursOnly',
      key: o.key, gameCode: o.gameCode, roundRef: o.roundRef, orderId: null,
      tenantId: o.tenantId, userId: o.userId,
      ours: { betCents: o.betCents, payoutCents: o.payoutCents },
      theirs: null,
      txAnchor: 'unknown',
      keyRelaxed: false,
      hasOtherLegs: o.otherLegs.length > 0,
      theirsZeroAmount: false,
    });
  }

  for (const t of theirUnmatched) {
    if (dayKeyOf(t.settleDate) !== day) continue;
    theirsTotals.betCents += t.betCents;
    theirsTotals.payoutCents += t.payoutCents;
    bump({
      cls: 'theirsOnly',
      key: t.key, gameCode: t.gameCode, roundRef: null, orderId: t.orderId,
      tenantId: null, userId: null,
      ours: null,
      theirs: { betCents: t.betCents, payoutCents: t.payoutCents, result: t.result },
      txAnchor: 'unknown',
      keyRelaxed: false,
      hasOtherLegs: false,
      theirsZeroAmount: t.betCents === 0n && t.payoutCents === 0n,
    });
  }

  return {
    provider, day,
    diffFlag: diffFlagOf(input.theirPulled, counts),
    counts, entries, oursTotals, theirsTotals,
  };
}

/**
 * `diffFlag` 的取值。**取值集合就是 schema 里那个枚举**,不新增。
 *
 * - **没拉到对方单 → `UNCHECKED`,绝不 `CLEAN`。** 这一档存在的全部理由写在 schema 注释里:
 *   原先这种行落 CLEAN,后台「核对」列显示绿色「相符」,而真相是**根本没核对过**。
 *   而且它排在最前面判 —— 拉不到时两边计数都是 0,后面那条「三类都空 = CLEAN」会当场命中。
 * - 三类差异任一非空 → `DIFF`(含 🟡 的 `oursOnly`:那一天的合计确实与对方不同)。
 * - `UNRESOLVABLE` **不由本层产出**:它的含义是「对方违反了过去日冻结的承诺」,
 *   由拉取那一侧的 `tamperCount` 认定(冻结是它的职责),本层看的是当日两份账的差。
 */
export function diffFlagOf(theirPulled: boolean, counts: ReconcileCounts): 'CLEAN' | 'DIFF' | 'UNCHECKED' {
  if (!theirPulled) return 'UNCHECKED';
  return counts.theirsOnly + counts.oursOnly + counts.amountDiff > 0 ? 'DIFF' : 'CLEAN';
}

/** 🔴 的条数 —— 服务状况页只看这个数(🟡 不上告警面,否则每天都有在途局的实例会永远黄着)。 */
export function redCount(counts: ReconcileCounts): number {
  return counts.theirsOnly + counts.amountDiff;
}
