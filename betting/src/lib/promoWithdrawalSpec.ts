// 出款条件的**判定口径**(PRD `2026-09-11-promo-block-builder` 批 2)。
//
// **纯层:无 IO、无 prisma、无 server-only** —— 所以每一条判定都能喂真实值跑单测,
// 而不是只能通过「起实例 + 造一笔奖金 + 造一笔提现」间接验(纪律 ②ˣ)。
// 查库归 `promoWithdrawalHolds.ts`,那边只负责把这里的结论落地。
//
// ── 这一层回答三件事 ────────────────────────────────────────────────────────
//   ① 一条义务现在满足了没有(`holdVerdict`)
//   ② 不满足时**对玩家**怎么说(`playerBlockMessage`)—— 要说得出「什么时候能提」
//   ③ 不满足时**对运营**怎么说(`operatorReason`)—— 要说得出「这是哪条活动带来的」
//
// ── 为什么玩家那句话这么讲究 ───────────────────────────────────────────────
// 提现被挡是玩家最容易炸的一刻。一句「提现失败」会让他反复试、反复找客服,
// 而真正要说的是**还差多少 / 什么时候可以**(与密码重置冷静期那条同一判据)。
// 文案**不指方位**(FP-04):移动端右下角没有客服按钮,说「点右下角」是错的。

/** 四种出款条件。**取值集合的唯一事实源** —— schema 里那一列是 String。
 *  `depositFirst`(批 4,2026-09-19)= 提款前须先完成一笔充值 —— 注册送体验金的主防线。 */
export const HOLD_KINDS = ['review', 'wagering', 'timeLock', 'depositFirst'] as const;
export type HoldKind = (typeof HOLD_KINDS)[number];

/** 义务的状态。`OPEN` 之外的三档都表示「不再挡人」,但**原因不同,不能合并**:
 *  自己满足的、到期的、被运营解除的,事后追责时是三件事。 */
export const HOLD_STATUSES = ['OPEN', 'CLEARED', 'EXPIRED', 'RELEASED'] as const;
export type HoldStatus = (typeof HOLD_STATUSES)[number];

/** 打码基数二选一(D-13)。**没有「全部余额」那一档** —— 那会把玩家自己充的钱也算进
 *  活动义务里,而他并没有因为这条活动而欠下那部分。 */
export const WAGER_BASIS_OPTIONS = [
  { value: 'BONUS', label: '按这笔奖励金额' },
  { value: 'DEPOSIT_PLUS_BONUS', label: '按触发它的那笔充值 + 奖励金额' },
] as const;
export type HoldWagerBasis = (typeof WAGER_BASIS_OPTIONS)[number]['value'];

/** 人工稽核义务的默认期限(D-12)。打码与时间锁**满足即清,不设到期**。 */
export const DEFAULT_REVIEW_DAYS = 30;

/** DSL 里那一段的形状(与 `promoRules.ts` 的 zod 对应;这里只做结构镜像,不做校验)。 */
export interface WithdrawalBlockSpec {
  review?: { days: number };
  wagering?: { basis: HoldWagerBasis; multiplier: number };
  timeLock?: { hours: number };
  /** 提款前须先完成一笔充值(批 4)。**空对象** —— 这一档没有参数,见 zod 那一段的理由。 */
  depositFirst?: Record<string, never>;
}

/** 一条义务在判定时需要的全部事实。**收已经查好的值**,自己不查库。 */
export interface HoldFacts {
  kind: HoldKind;
  status: HoldStatus;
  /** 打码档:要打够多少(最小单位)。 */
  requiredCents?: bigint | null;
  /** 打码档:从 `countFrom` 起玩家的真金投注累计(最小单位),由服务层算好传进来。 */
  turnoverCents?: bigint | null;
  /** 时间锁档:什么时候解锁。 */
  opensAt?: Date | null;
  /** 稽核档:义务什么时候到期。 */
  expiresAt?: Date | null;
  /** 「先充一笔」档:这个玩家至今有没有成功充值过(批 4)。
   *
   *  ⚠️ **`undefined` = 没查**,与 `false`(查了、没充过)**不是一回事**:
   *  没查时这一档**不挡人**(见 `holdVerdict`)—— 把「忘了接线」翻译成「拦住提现」
   *  的形态是全站提现被一个谁也说不清的理由挡下,而那比漏挡一笔更糟
   *  (与 default 分支那条口径同一句话)。 */
  hasDeposited?: boolean | null;
}

export type HoldVerdict =
  /** 不再挡人。`why` 说明为什么(满足了 / 到期了 / 被解除了)。 */
  | { blocking: false; why: 'cleared' | 'expired' | 'released' | 'satisfied' | 'not-blocking' }
  /** 挡住提现(打码没打够 / 时间锁没到)。 */
  | { blocking: true; kind: 'wagering'; remainCents: bigint }
  | { blocking: true; kind: 'timeLock'; opensAt: Date }
  /** 挡住提现:还没完成过一笔充值。 */
  | { blocking: true; kind: 'depositFirst' }
  /** 不挡提现,但这笔提现要走人工稽核。 */
  | { blocking: false; why: 'review'; review: true };

/**
 * 一条义务现在拦不拦人。
 *
 * **稽核档永远不挡**(`blocking: false`)—— 它要的是「进人工队列」,不是「提不了」。
 * 把它做成硬挡是最容易顺手写错的一步:那会让玩家在完全合规的情况下提不出钱。
 */
export function holdVerdict(h: HoldFacts, now: Date): HoldVerdict {
  if (h.status === 'CLEARED') return { blocking: false, why: 'cleared' };
  if (h.status === 'RELEASED') return { blocking: false, why: 'released' };
  if (h.status === 'EXPIRED') return { blocking: false, why: 'expired' };

  switch (h.kind) {
    case 'review':
      // 到期了就不再要求稽核。**按 `expiresAt` 现算**,不依赖有没有人跑过清理任务 ——
      // 依赖定时任务的话,任务停一天就是所有人多背一天义务,而没人看得出来。
      if (h.expiresAt && h.expiresAt <= now) return { blocking: false, why: 'expired' };
      return { blocking: false, why: 'review', review: true };
    case 'timeLock': {
      if (!h.opensAt) return { blocking: false, why: 'satisfied' };
      if (h.opensAt <= now) return { blocking: false, why: 'satisfied' };
      return { blocking: true, kind: 'timeLock', opensAt: h.opensAt };
    }
    case 'depositFirst': {
      // **查过、确实没充过**才挡。没查(undefined)不挡 —— 见 `HoldFacts.hasDeposited`。
      if (h.hasDeposited === false) return { blocking: true, kind: 'depositFirst' };
      return { blocking: false, why: 'satisfied' };
    }
    case 'wagering': {
      const need = h.requiredCents ?? 0n;
      if (need <= 0n) return { blocking: false, why: 'satisfied' };
      const done = h.turnoverCents ?? 0n;
      if (done >= need) return { blocking: false, why: 'satisfied' };
      return { blocking: true, kind: 'wagering', remainCents: need - done };
    }
    default:
      // 认不出来的种类**不挡人**。挡住的话,将来加一种义务而这里忘了接,
      // 形态是「全站提现被一个谁也说不清的理由拦下」—— 那比漏挡一笔更糟。
      return { blocking: false, why: 'not-blocking' };
  }
}

/** 打码要求 = 基数 × 倍数。基数由调用方按 `basis` 备好(奖励金额 / 充值 + 奖励)。 */
export function requiredWagerCents(basisCents: bigint, multiplier: number): bigint {
  if (basisCents <= 0n || multiplier <= 0) return 0n;
  return basisCents * BigInt(Math.trunc(multiplier));
}

/** 分 → `$1,234.50`。**本层自己给** —— 拒绝文案是玩家看到的东西,不能只给一个裸数字。
 *  与 `money.formatUsdCents` 同形,但这一层不引它(保持零依赖,守卫钉着)。 */
function usd(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}$${whole}.${frac}`;
}

/** 时间点 → 玩家所在时区的「几月几日 几点」。`offsetMin` 是租户时区偏移(分钟)。 */
function localTime(at: Date, offsetMin: number): string {
  const d = new Date(at.getTime() + offsetMin * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日 ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/**
 * 挡住玩家时对他说的那句话。**必须说得出「还差多少」或「什么时候可以」** ——
 * 只说「不能提现」的话,他唯一能做的就是反复试。
 *
 * `ruleName` 一定要带:玩家得知道这是**哪个活动**带来的,否则他会以为平台在无故扣他的钱。
 */
export function playerBlockMessage(v: HoldVerdict, ruleName: string, offsetMin: number): string | null {
  if (!v.blocking) return null;
  // **说得出「做什么才能提」** —— 这一档没有「还差多少」也没有「什么时候可以」,
  // 唯一有意义的那句话是**下一步动作**。只说「不能提现」的话玩家只会反复试。
  if (v.kind === 'depositFirst') {
    return `参加「${ruleName}」的奖励后需要先完成一笔充值才能提现。`
      + '完成任意一笔充值到账后这条限制会自动解除。';
  }
  if (v.kind === 'wagering') {
    return `参加「${ruleName}」的奖励后还需要再投注 ${usd(v.remainCents)} 才能提现。`
      + '进度在奖金中心看得到;如果这个数字和你的记录对不上,联系在线客服。';
  }
  return `参加「${ruleName}」的奖励后需要等到 ${localTime(v.opensAt, offsetMin)} 才能提现。`
    + '在那之前你可以正常游戏,余额不受影响。';
}

/** 给运营看的一行:这笔提现为什么进了人工稽核。 */
export function operatorReason(ruleName: string): string {
  return `参加了活动「${ruleName}」,按活动设置需要人工稽核`;
}

/** 玩家在奖金中心看到的那一行(不挡人的也要显示 —— 他要知道自己背着什么)。 */
export function playerHoldLine(h: HoldFacts, ruleName: string, offsetMin: number, now: Date): string | null {
  const v = holdVerdict(h, now);
  if (v.blocking) return playerBlockMessage(v, ruleName, offsetMin);
  if (!v.blocking && v.why === 'review') {
    // **不写「通常 N 小时内」**:那是一个我们并不保证的数,写了就是承诺。
    return `「${ruleName}」:这期间的提现会人工审核后再放款。`;
  }
  return null;
}

/**
 * 同一份配置,**说给玩家听的那一版**(2026-09-13 实机验收指出)。
 *
 * 与 `describeWithdrawalBlock` **刻意是两份措辞、一份判定**:
 *   · **共用的那一半**:有哪几条义务、各是多少 —— 全部直接读同一个 `w`,
 *     绝不在任何一边另算(各算一遍的形态是运营看到 3 倍、玩家看到 5 倍);
 *   · **刻意不同的那一半**:人称与口吻。运营那版写「**这个玩家**的每笔提现都要人工稽核」,
 *     那是第三人称的描述句;原样搬给玩家读起来像在说别人。玩家这版一律用「你」。
 *   · **什么条件下收敛**:两版的条目数必须永远相等(`test/promoPlayerTerms.test.ts` 钉着)。
 *     哪天产品决定运营与玩家看同一句话,就删掉这一份、让两处都调另一份。
 *
 * ⚠️ **人工稽核那条不是「不能提现」**:玩家照常能申请,只是放款前多一道人工审核。
 * 写成禁止的形态是玩家根本不去申请 —— 而那正是我们要他去做的事。
 */
export function describeWithdrawalBlockForPlayer(w: WithdrawalBlockSpec | undefined): string[] {
  if (!w) return [];
  const out: string[] = [];
  if (w.review) out.push(`拿到奖励后 ${w.review.days} 天内,你的每笔提现都要人工审核后放款(可以照常申请)`);
  if (w.wagering) {
    const basis = WAGER_BASIS_OPTIONS.find((o) => o.value === w.wagering!.basis)?.label ?? w.wagering.basis;
    out.push(`要再投注满「${basis}」的 ${w.wagering.multiplier} 倍才能申请提现`);
  }
  if (w.timeLock) out.push(`拿到奖励后 ${w.timeLock.hours} 小时内不能提现`);
  if (w.depositFirst) out.push('要先完成一笔充值才能申请提现(充值到账后自动解除)');
  return out;
}

/**
 * 这份配置会给玩家留下几条义务、分别是什么。**给运营在提交前那张卡上看的**。
 * 空数组 = 不加任何出款条件(与今天完全一致)。
 */
export function describeWithdrawalBlock(w: WithdrawalBlockSpec | undefined): string[] {
  if (!w) return [];
  const out: string[] = [];
  if (w.review) out.push(`拿到奖励后 ${w.review.days} 天内,这个玩家的每笔提现都要人工稽核`);
  if (w.wagering) {
    const basis = WAGER_BASIS_OPTIONS.find((o) => o.value === w.wagering!.basis)?.label ?? w.wagering.basis;
    out.push(`要投注满「${basis}」的 ${w.wagering.multiplier} 倍才能提现`);
  }
  if (w.timeLock) out.push(`拿到奖励后 ${w.timeLock.hours} 小时内不能提现`);
  if (w.depositFirst) out.push('这个玩家要先完成一笔充值才能提现(充值到账后自动解除)');
  return out;
}
