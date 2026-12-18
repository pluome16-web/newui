import { limitLabel } from './promoCopy';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
// 品类清单**引事实源,不手抄 union**(批 4)—— 手抄的那一份在加品类时不会编译报错,
// 表现是新品类套用了别的品类的主句(2026-08-01 那次事故的原样复发)。
import type { PromoKind } from './promoKinds';

// 玩家活动卡上那几句话的**唯一来源**(2026-08-09 抽出)。
//
// ── 为什么要抽出来 ────────────────────────────────────────────────────────
// 这几个函数原来长在 `app/(promo)/promotions/PromotionsClient.tsx` 里。运营用 AI 建活动时
// 要能先看一眼「玩家会读到什么」—— 而那个预览如果自己拼一遍句子,就有两份文案:
// 玩家页改了措辞,预览还是老的;更糟的是预览写对、玩家页写错(2026-08-01 实撞过:
// 投注类活动套用了充值文案,玩家读到「充值按 5% 赠送」,充多少次都不会命中)。
// 所以句子只在这里拼一次,两个渲染面都调它。
//
// ── 这一层只产出**文本**,不碰样式 ────────────────────────────────────────
// 玩家页是 Aurora(Tailwind + `--au-*`),后台是 antd,两套设计系统不能混。
// 能共享的是「说什么」,不是「长什么样」—— 所以这里返回字符串,由各自的渲染层去摆。

/** 卡片文案需要的最小输入面。玩家页的 `PromoView` 与后台预览都满足它。 */
export interface PromoCopyInput {
  kind: PromoKind;
  description: string | null;
  /** 玩家下一步要做什么(批 4)。账户类的主句按它分岔:绑定要他动手,注册/登录不用。
   *  **可缺省**:后台那份预览的输入里没有它,缺了就走「不用他动手」那一支 ——
   *  方向是不喊行动号召,比喊错一个动作安全。 */
  participation?: 'deposit' | 'bet' | 'bind' | null;
  terms: {
    percent: number | null;
    maxBonus: string | null;
    minDeposit: string | null;
    wageringMultiplier: number | null;
    expiryDays: number | null;
    perUserMax: number | null;
    perUserPeriod: string | null;
    /** 加成活动(批 4b):加哪一样、多给多少(万分比)。其余活动恒为 null。 */
    boostKind: string | null;
    boostBps: number | null;
    betWinOnly: boolean | null;
    /** 投注额/倍数的口径:`perBet` = 这一注,`perRound` = 这一局总共(三方「每局结算」)。
     *  **文案层据此决定说「单注」还是「本局」** —— 同名字段两种含义,写死一种在另一种下就是错的。 */
    betBasis: 'perBet' | 'perRound' | null;
    minBet: string | null;
    betGames: Array<{ name: string }>;
    period: string | null;
    cashPayout: boolean | null;
    tiers: Array<{ min: string; bonus: string }> | null;
    ladderPercents: number[] | null;
    challengeTarget: number | null;
    challengeUnit: string | null;
    challengeLabel: string | null;
    challengeGameName: string | null;
  };
  progress: { periodLabel: string } | null;
}

/** 「玩 X」这半句。**限定几款就说几款** —— 说成「任意支持的游戏」是对玩家的错误陈述。 */
export function gamesPhrase(games: Array<{ name: string }>): string {
  if (games.length === 0) return '玩任意支持的游戏';
  return `玩${games.map((g) => g.name).join('、')}`;
}

/** 挑战目标的人话。金额档要换算成美元 —— 目标存的是最小单位。 */
export function challengeGoal(p: PromoCopyInput): string {
  const t = p.terms.challengeTarget ?? 0;
  const label = p.terms.challengeLabel ?? '目标';
  if (p.terms.challengeUnit === 'cents') return `${label} $${(t / 100).toFixed(2)}`;
  return `${label} ${t} ${p.terms.challengeUnit ?? ''}`.trim();
}

/**
 * 「本注」还是「本局」。**只有这一处判定**,主句与条款标签都走它 ——
 * 各写一遍的形态是主句说「本局总投注」而下面的标签说「最低单注」,同一张卡自相矛盾。
 */
function betBasisWord(p: PromoCopyInput): string {
  return p.terms.betBasis === 'perRound' ? '本局总' : '本注';
}
function betUnitWord(p: PromoCopyInput): string {
  return p.terms.betBasis === 'perRound' ? '单局' : '单注';
}

/**
 * 打码标签。**必须说清是「解锁奖金」用的那一道** ——
 * 卡片上同时还有一行「提现附加条件:要投注满…N 倍才能提现」,那是**另一道、另一个数**。
 * 两处都只写「打码 N×」的话,玩家看到 5× 和 3 倍,分不出是一个要求还是两个
 * (2026-09-13 实机验收指出)。
 */
function wageringChip(multiplier: number): string {
  return `奖金解锁需打码 ${multiplier}×`;
}

/** 打码要求的那一格 —— **免打码也要说出来**(2026-09-19,红线①′ 撤销同批)。
 *
 * ⚠️ 原来各档都写 `if (wageringMultiplier) out.push(wageringChip(...))` ——
 * **没有打码时整格消失**。红线①′ 撤销之前那不是问题(事件触发只能发锁定奖金,必有打码);
 * 撤销之后「充值送免打码现金」配得出来了,而**免打码恰恰是玩家最在意的那一点**:
 * 不说的话他分不清这笔钱能不能直接提,只能去问客服 —— 而「卡片上没写」与
 * 「这笔钱要打码」在他眼里长得一模一样。 */
/** 周期的展示词。**收成一处** —— 加「每月」之前这个三元在文件里出现过两次,
 *  漏一处的表现是同一条活动在卡片上写「每周结算」而在别处写「每月结算」。
 *  ⚠️ 与 `promoPlayer.periodLabel` **刻意各留一份**:那边是读侧(带 server-only),
 *  这边是纯文案层(后台预览也调它),两边够不到对方;
 *  **两处的字面量必须一致**,`test/promoPlayerTerms.test.ts` 钉着。 */
export function periodWord(period: string | null | undefined): string {
  if (period === 'DAILY') return '每日结算';
  if (period === 'MONTHLY') return '每月结算';
  return '每周结算';
}

function wageringOrFreeChip(multiplier: number | null | undefined, cashPayout?: boolean | null): string | null {
  if (multiplier) return wageringChip(multiplier);
  // 免打码现金:直入可提现余额,说清楚。锁定奖金但没配倍数的情况不在这里兜(那是配置问题)。
  return cashPayout ? '免打码 · 直接可提现' : null;
}

/** 卡片主句。运营写了描述就用描述,没写才按配置拼。 */
export function headline(p: PromoCopyInput): string {
  if (p.description) return p.description;
  // **加成活动第一句就要说清「不是发钱」**(批 4b)。套用充值/投注那套话的形态是
  // 玩家读到「充值按 25% 赠送」,而它一分奖金都不发 —— 与 2026-08-01 那次同型。
  if (p.kind === 'boost') {
    const what = p.terms.boostKind === 'referral' ? '推广佣金' : '返水';
    const pct = p.terms.boostBps ? `多给 ${(p.terms.boostBps / 100).toFixed(2)}%` : '按更高比例算';
    const cap = p.terms.maxBonus ? `,最多多给 $${p.terms.maxBonus}` : '';
    return `活动期内你的${what}比例${pct}${cap}。多给的部分发完就结束,不影响你平时的比例。`;
  }
  if (p.kind === 'challenge') {
    const where = p.terms.challengeGameName ? `玩${p.terms.challengeGameName}` : '玩任意支持的游戏';
    const amt = p.terms.maxBonus ? `,达标发放 $${p.terms.maxBonus} 锁定奖金` : ',达标即发锁定奖金';
    return `活动期内${where},${challengeGoal(p)}${amt}。`;
  }
  if (p.kind === 'bet') {
    // **说的是「投注额」不是「充值额」** —— 上线时套用了充值文案,玩家读到的是
    // 「充值按 5% 赠送」,而它按每注的投注额算,充多少次都不会命中(2026-08-01 修)。
    // **而「本注」还是「本局」又是第二层**:三方的「每局结算」按整局总投注算,
    // 说成「本注」的玩家会以为单注就能满足门槛(2026-09-13 修,对价 ②)。
    const where = gamesPhrase(p.terms.betGames);
    const pct = p.terms.percent ? `按${betBasisWord(p)}投注额的 ${p.terms.percent}% 赠送锁定奖金` : '赠送锁定奖金';
    const cap = p.terms.maxBonus ? `,${betUnitWord(p)}最高 $${p.terms.maxBonus}` : '';
    return `活动期内${where}${p.terms.betWinOnly ? '并中奖' : ''},${pct}${cap}。`;
  }
  if (p.kind === 'deposit') {
    // 阶梯/N 档的金额不是一个百分比能表达的,别用「充值即送」把它糊过去 —— 明细在下方档位块。
    if (p.terms.tiers) return `按充值金额分 ${p.terms.tiers.length} 档赠送锁定奖金,充得越多送得越多。`;
    if (p.terms.ladderPercents) return `前 ${p.terms.ladderPercents.length} 次充值各有不同赠送比例。`;
    const pct = p.terms.percent ? `充值按 ${p.terms.percent}% 赠送锁定奖金` : '充值即送锁定奖金';
    return p.terms.maxBonus ? `${pct},单笔最高 $${p.terms.maxBonus}。` : `${pct}。`;
  }
  // ── 账户类(批 4)。**第一句就要说清「做什么才有」** ─────────────────────────
  // 套用充值那套话的形态是玩家读到「充值按 X% 赠送」,而这条活动跟充值没关系
  // (2026-08-01 把投注活动渲染成充值奖励,是同一个缺陷类)。
  // 三种触发共用一档品类,但**那句话必须分开** —— 「注册就送」和「绑定收款地址就送」
  // 对玩家是两件完全不同的事。判据用 `participation`:绑定要他动手,另外两个不用。
  if (p.kind === 'signup') {
    const amt = p.terms.maxBonus ? `$${p.terms.maxBonus} 锁定奖金` : '一笔锁定奖金';
    if (p.participation === 'bind') return `在收款地址簿里绑定一个收款地址即送${amt}。`;
    // 注册与登录都不用他再做什么 —— 文案不许出现「去充值 / 去下注」这类行动号召。
    return `活动期内符合条件即送${amt},到账后可在「我的奖金」里查看。`;
  }
  const pct = p.terms.percent ? `净亏损的 ${p.terms.percent}%` : '部分净亏损';
  return `按周期结算${pct},${p.terms.cashPayout === false ? '以锁定奖金返还' : '直接返还到余额'}。`;
}

/** 条款行:只挑玩家该知道的,最多 4 项,避免卡片变说明书。 */
export function termChips(p: PromoCopyInput): string[] {
  const out: string[] = [];
  const lim = limitLabel(p.terms.perUserMax, p.terms.perUserPeriod);
  if (p.kind === 'boost') {
    // 加成的条款是「多给多少 + 最多多给多少」。**不显示打码倍数** ——
    // 它不发奖金,没有打码这回事,显示出来就是一个不存在的要求。
    if (p.terms.boostBps) out.push(`比例多给 ${(p.terms.boostBps / 100).toFixed(2)}%`);
    if (p.terms.maxBonus) out.push(`最多多给 $${p.terms.maxBonus}`);
    if (lim) out.push(lim);
    return out.slice(0, 4);
  }
  if (p.kind === 'challenge') {
    // 挑战活动的条款是「目标 + 门槛」,不是「按比例 + 封顶」——套用投注加奖的那套
    // 会让玩家读到一个根本不存在的赠送比例(与 8/1 那次同型)。
    if (p.terms.challengeTarget) out.push(challengeGoal(p));
    if (p.terms.wageringMultiplier) out.push(wageringChip(p.terms.wageringMultiplier));
    if (lim) out.push(lim);
    if (p.terms.minBet) out.push(`最低单注 $${p.terms.minBet}`);
  } else if (p.kind === 'bet') {
    { const c = wageringOrFreeChip(p.terms.wageringMultiplier, p.terms.cashPayout); if (c) out.push(c); }
    if (p.terms.betWinOnly) out.push('中奖才送');
    if (lim) out.push(lim);
    if (p.terms.minBet) out.push(`${p.terms.betBasis === 'perRound' ? '本局最低总投注' : '最低单注'} $${p.terms.minBet}`);
  } else if (p.kind === 'deposit') {
    { const c = wageringOrFreeChip(p.terms.wageringMultiplier, p.terms.cashPayout); if (c) out.push(c); }
    if (p.terms.expiryDays) out.push(`${p.terms.expiryDays} 天有效`);
    if (lim) out.push(lim);
    if (p.terms.minDeposit) out.push(`最低充 $${p.terms.minDeposit}`);
  } else if (p.kind === 'signup') {
    // 账户类(注册 / 当日首次登录 / 绑定收款地址)。
    //
    // ⚠️ **2026-09-19 实机当场抓到的缺陷,别把这一档再合回下面那个分支。**
    // 批 4 加 `signup` 时补了 `kind` 分档与按钮,**漏了这一行摘要**,于是它掉进原来的
    // `else`(那是返现的口径),玩家卡片上出现「每周结算 · 返现金 · 免打码 · 单期最高 $X」——
    // 而真实配置是「注册成功时送锁定奖金、3 倍打码」。**三句话全错且默认可达。**
    // 这与 2026-08-01 把投注活动渲染成充值奖励**逐字同型**,而本文件顶部的注释就写着那次教训。
    //
    // 这一档**没有周期**(不是结算类)、**没有最低投注 / 最低充值**(触发就是账户动作本身),
    // 所以只说三件玩家真正要知道的:要不要打码 · 奖金几天有效 · 限领。
    { const c = wageringOrFreeChip(p.terms.wageringMultiplier, p.terms.cashPayout); if (c) out.push(c); }
    if (p.terms.expiryDays) out.push(`${p.terms.expiryDays} 天有效`);
    if (lim) out.push(lim);
  } else {
    // 到这里只剩 `cashback`。**刻意写成显式判定而不是兜底 `else`** ——
    // 兜底的写法正是上面那个缺陷的成因:新增一档品类时它**静默套用返现的话**,
    // 而 typecheck 不看字符串、单测不渲染。写成穷举之后,漏补的那一档会在这里直接露馅。
    if (p.kind === 'cashback') {
      out.push(p.progress?.periodLabel ?? periodWord(p.terms.period));
      out.push(p.terms.cashPayout === false ? '返锁定奖金' : '返现金 · 免打码');
      if (p.terms.maxBonus) out.push(`单期最高 $${p.terms.maxBonus}`);
    } else if (p.kind === 'depositTier') {
      // 累计存款阶梯(2026-09-20)。**三句话都与返现相反**,所以必须单列:
      //   · 返现说「你亏了多少」,这里说「你存了多少」;
      //   · 返现的钱是退给你的,这里的钱是奖励你的;
      //   · 返现按净亏算,这里按**净存款**(充值 − 提现)算。
      // 套用返现那三句的话,玩家会在一条充值达标活动上读到「本期累计净亏 $X」——
      // 那是 2026-08-01 与 2026-09-19 各出过一次的原样复发。
      out.push(p.progress?.periodLabel ?? periodWord(p.terms.period));
      // **说「净存款」不说「充值」** —— 达标基数是充值减提现(PO 2026-09-20 定),
      // 中途提过款的玩家会达不到标;写成「累计充值」的话他看到的宣传是对的而结果是错的。
      out.push('按净存款累计');
      { const c = wageringOrFreeChip(p.terms.wageringMultiplier, p.terms.cashPayout); if (c) out.push(c); }
      if (p.terms.maxBonus) out.push(`单期最高 $${p.terms.maxBonus}`);
    } else {
      out.push('活动详情见规则说明');
    }
  }
  return out.slice(0, 4);
}

// ── 分 → 美元:也只做一次 ──────────────────────────────────────────────────
// 这段换算原来长在 `app/(promo)/promotions/page.tsx` 里。后台预览要显示同样的句子,
// 而句子里的金额来自这段换算 —— 各写一遍的形态是两处显示的钱不一样,
// 而金额是玩家最不该看到分歧的东西。**换算只走 money.ts**(金额红线)。

/** 翻译层需要的、以「分」表示的那一份条款(`PlayerPromotion['terms']` 的子集)。 */
export interface PromoCentsTerms<G extends { name: string } = { name: string }> {
  percent: number | null;
  maxBonusCents: string | null;
  minDepositCents: string | null;
  minBetCents: string | null;
  wageringMultiplier: number | null;
  expiryDays: number | null;
  perUserMax: number | null;
  perUserPeriod: string | null;
  boostKind: string | null;
  boostBps: number | null;
  betWinOnly: boolean | null;
  /** 见 `PromoCopyInput.terms.betBasis`。 */
  betBasis: 'perBet' | 'perRound' | null;
  /** **原样透传**(泛型):文案层只读 `name`,而玩家页还要 `code` 去拼「去玩」的地址 ——
   *  在这里收窄成 `{name}` 的话,那个地址就没了。 */
  betGames: G[];
  period: string | null;
  cashPayout: boolean | null;
  tiers: Array<{ minCents: string; bonusCents: string }> | null;
  ladderPercents: number[] | null;
  challengeTarget: number | null;
  challengeUnit: string | null;
  challengeLabel: string | null;
  challengeGameName: string | null;
}

/** 把「分」那一份换算成文案层要的「美元字符串」那一份。 */
export function toCopyTerms<G extends { name: string }>(
  t: PromoCentsTerms<G>,
): Omit<PromoCopyInput['terms'], 'betGames'> & { betGames: G[] } {
  const usd = (cents: string | null) => (cents == null ? null : fromMinorUnits(BigInt(cents), ACCOUNT_CURRENCY));
  return {
    percent: t.percent,
    maxBonus: usd(t.maxBonusCents),
    minDeposit: usd(t.minDepositCents),
    minBet: usd(t.minBetCents),
    wageringMultiplier: t.wageringMultiplier,
    expiryDays: t.expiryDays,
    perUserMax: t.perUserMax,
    perUserPeriod: t.perUserPeriod,
    boostKind: t.boostKind,
    boostBps: t.boostBps,
    betWinOnly: t.betWinOnly,
    betBasis: t.betBasis,
    betGames: t.betGames,
    period: t.period,
    cashPayout: t.cashPayout,
    tiers: t.tiers?.map((x) => ({ min: usd(x.minCents)!, bonus: usd(x.bonusCents)! })) ?? null,
    ladderPercents: t.ladderPercents,
    challengeTarget: t.challengeTarget,
    challengeUnit: t.challengeUnit,
    challengeLabel: t.challengeLabel,
    challengeGameName: t.challengeGameName,
  };
}
