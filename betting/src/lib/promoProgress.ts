// 游戏挑战活动的**判定层**(PRD 2026-08-03-game-feature-promos 批 1)。
//
// **纯函数、零 IO、不挂 `server-only`** —— 与 `acquisitionSpec` / `cashbackPeriods` 同一模式:
// 「一注进来,进度该怎么动」是一条口径,而口径类缺陷 grep 守卫抓不到(字段名还在、类型对得上,
// 指的东西却变了)。所以判定必须能喂真实形状进去跑(改动纪律 ②ˣ)。
//
// 写入层(条目落库、锁、发放)在 `promoProgressStore.ts`;这里只回答三个问题:
//   ① 这一注对进度是什么作用(加数 / 清零 / 不计不断)
//   ② 作用完之后计数是多少、达没达阈值
//   ③ 这条活动配置本身合不合法(阈值边界、经济护栏)

import { tenantDayKey, tenantMonthKey, tenantWeekKey } from './cashbackPeriods';

// ─────────────────────────────────────────────────────────────────────────────
// 一、机制注册表 —— **单一事实源**(审查发现⑲)
//
// 每个机制的:参数形状 · 人话渲染 · 计数单位。向导、规则详情反渲染、批 2 的 AI 知识卡
// **三个消费方共用这一份**。各抄一份的下场是批 2 上线时三处对不上,而那时没人记得
// 哪一份才是对的。守卫钉「只有一份」。
// ─────────────────────────────────────────────────────────────────────────────

export const PROGRESS_KINDS = [
  'winStreak', 'loseStreak', 'activeDays', 'periodSum', 'milestone',
] as const;
export type ProgressKind = (typeof PROGRESS_KINDS)[number];

/** 累计档:按次数还是按金额。`milestone` 恒 count(第 N 局 / 首玩)。 */
export type SumBasis = 'count' | 'amount';

export interface ProgressSpec {
  kind: ProgressKind;
  /** 连中/连输/活跃天 = 连续次数;累计 = 目标次数或金额(最小单位);里程碑 = 第 N 次(首玩 = 1)。 */
  target: number;
  /** 仅 periodSum:窗口粒度。其余机制无窗口。 */
  period?: 'day' | 'week' | 'month';
  /** 仅 periodSum:按次数还是金额累计。 */
  basis?: SumBasis;
}

// ⚠️ **`firstEver`(首玩)不在本批**(2026-08-03 决定)。初稿在这里留了这个字段,但
// 「真·首次」要查源表历史(§3.1f:激活前玩过的老玩家不算首玩),而那条查询这一批没做。
// 留着字段 = 又一个假配置面:向导配得出来、zod 放行、执行时没人读它,
// 于是「首次体验送 $5」会发给每一个第 1 局的人,包括玩了半年的老玩家。
// 要做就连**历史查询 + 索引**一起做,单独立项;里程碑(活动期内第 N 局)本批已可用。

export interface MechanicMeta {
  kind: ProgressKind;
  label: string;
  /** 一句人话,进向导与 AI 知识卡。**纯文本,不要写 markdown 星号**(antd 原样渲染)。 */
  summary: string;
  /** 计数单位:注 / 期 / 天。六合彩的连中连输按期(见 unitFor)。 */
  unitLabel: string;
  /** 这个机制需不需要「最低单注金额」经济护栏(见 §3.1g)。 */
  requiresMinBet: boolean;
  targetMin: number;
  targetMax: number;
}

export const MECHANICS: Record<ProgressKind, MechanicMeta> = {
  winStreak: {
    kind: 'winStreak', label: '连续猜中', unitLabel: '次',
    summary: '玩家连续赢够指定次数就发奖;中间输一次从头再来,和局不打断。',
    requiresMinBet: false, targetMin: 2, targetMax: 100,
  },
  loseStreak: {
    kind: 'loseStreak', label: '连输安慰奖', unitLabel: '次',
    // 这句话同时是给运营的风险提示 —— 它是本批唯一「玩家越输越有奖」的机制
    summary: '玩家连续输够指定次数就发安慰奖;中间赢一次从头再来,和局不打断。必须设最低单注金额。',
    requiresMinBet: true, targetMin: 2, targetMax: 100,
  },
  activeDays: {
    kind: 'activeDays', label: '连续活跃天', unitLabel: '天',
    summary: '玩家连续多天有投注就发奖;同一天玩多次只算一天,断一天从头再来。',
    requiresMinBet: false, targetMin: 2, targetMax: 365,
  },
  periodSum: {
    kind: 'periodSum', label: '周期累计', unitLabel: '',
    summary: '在一个自然日/周/月内累计投注达标就发奖;新周期重新累计。',
    requiresMinBet: false, targetMin: 1, targetMax: 1_000_000_000,
  },
  milestone: {
    kind: 'milestone', label: '里程碑', unitLabel: '局',
    summary: '玩家在本活动期内玩到第 N 局时发奖;设为「首次体验」则只发给从未玩过该游戏的人。',
    requiresMinBet: false, targetMin: 1, targetMax: 1_000_000,
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 二、每游戏的「中」语义 —— 审查发现②(「理解玩法」的落点)
//
// 实核各游戏:plinko 的 `win` = **弹进任何有赔付的槽**,0.2 倍(净亏)也算「中」。
// 连中模板配到 plinko = 每注都中、白送钱;连输安慰则永不触发。
// 所以「哪些游戏能做连中/连输」是一份**显式语义表**,引擎不猜。
// ─────────────────────────────────────────────────────────────────────────────

export interface GameSemantics {
  code: string;
  label: string;
  /** 「中」是否等价于「这一注赚钱了」。plinko = false(中了也可能净亏)。 */
  winMeansProfit: boolean;
  /** 计数单位:自研按注,六合彩按期(同期多注合起来算一次)。 */
  unit: 'bet' | 'draw';
}

export const GAME_SEMANTICS: readonly GameSemantics[] = [
  { code: 'dice', label: '骰子 Dice', winMeansProfit: true, unit: 'bet' },
  { code: 'limbo', label: '登高 Limbo', winMeansProfit: true, unit: 'bet' },
  { code: 'coinflip', label: '抛硬币 Coinflip', winMeansProfit: true, unit: 'bet' },
  // plinko:中 ≠ 赚。它只能做「单局达标」类活动(倍数 ≥ X),那才是它语境下有意义的「中」。
  { code: 'plinko', label: '弹珠 Plinko', winMeansProfit: false, unit: 'bet' },
  // 六合彩:game code 形如 `hk6:tema`,前缀匹配。按期判定 + 净赢口径(见 §3.1e)。
  { code: 'hk6', label: '六合彩', winMeansProfit: true, unit: 'draw' },
];

const semanticsOf = (game: string): GameSemantics | null =>
  GAME_SEMANTICS.find((g) => g.code === game || game.startsWith(`${g.code}:`)) ?? null;

/** 这个游戏能不能做连中/连输(**「中」必须等价于「赚钱」**)。 */
export function supportsStreak(game: string): boolean {
  return semanticsOf(game)?.winMeansProfit ?? false;
}

/** 计数单位。六合彩按期 —— 同期多注合并判一次,不受同期注单处理顺序影响。 */
export function unitFor(game: string): 'bet' | 'draw' {
  return semanticsOf(game)?.unit ?? 'bet';
}

/** 连中/连输模板可选的游戏(排除「中 ≠ 赚」的)。三方游戏本就不在表内(无逐注事件)。 */
export const STREAK_GAMES = GAME_SEMANTICS.filter((g) => g.winMeansProfit);

// ─────────────────────────────────────────────────────────────────────────────
// 三、单次判定 —— 这一注(或这一期)对进度是什么作用
// ─────────────────────────────────────────────────────────────────────────────

/** hit = 推进;miss = 清零;neutral = 不计不断(和局)。 */
export type Effect = 'hit' | 'miss' | 'neutral';

/** 这一注(或这一期)的**事实**三态。与 `Effect` 刻意分开:事实是「他赢没赢」,
 *  作用是「进度该怎么动」—— 连输活动里 LOST 才是推进,两者对不上是常态。 */
export type BetOutcome = 'WON' | 'LOST' | 'DRAWN';

export interface Outcome {
  /** 本金(最小单位)。按期判定时 = 该期该范围内的投注总额。 */
  betCents: bigint;
  /** 派彩(最小单位)。和局退本金时 = betCents。 */
  payoutCents: bigint;
}

/**
 * 「这一次算赢、算输、还是不算」。
 *
 * **按净额判,不按 `win` 布尔判**(审查发现⑧,防刷 P0):
 * 六合彩特码两面盘可以双边下注 —— 每期必有一边「中」,若按「任一注中」算连胜,
 * 连中奖励就是白拿(代价只有约 1.5% 的庄家优势)。按净赢判之后:
 *   · 对冲双边:半仓 ×1.97 < 全仓本金 → 净输 → 不算中,向量被杀死
 *   · 真猜中特码:1/10 仓位 ×40 → 净赢 → 算中,与运营说「猜中」的直觉一致
 *   · 派彩 = 本金(和局退款主导)→ neutral,不计不断
 */
export function outcomeOf(o: Outcome): BetOutcome {
  if (o.payoutCents > o.betCents) return 'WON';
  if (o.payoutCents === o.betCents) return 'DRAWN'; // 和局 / 全额退款
  return 'LOST';
}

/** 三态 → 机制作用。**和局不计不断** —— 连中两次遇到和局不该前功尽弃。 */
export const EFFECT_BY_OUTCOME: Record<BetOutcome, Effect> = { WON: 'hit', DRAWN: 'neutral', LOST: 'miss' };

/** 同一条口径的另一个出口(判定层用作用、事件面用事实)。**分支只有 `outcomeOf` 那一处**
 *  —— 两处各写一遍三段判断,漂移的形态是「事件面说和局、机制却按输清零」。 */
export function effectOf(o: Outcome): Effect {
  return EFFECT_BY_OUTCOME[outcomeOf(o)];
}

// ─────────────────────────────────────────────────────────────────────────────
// 四、状态推进
// ─────────────────────────────────────────────────────────────────────────────

export interface ProgressState {
  count: number;
  amountCents: bigint;
  lastDayKey: string | null;
}

export interface AdvanceInput {
  spec: ProgressSpec;
  state: ProgressState;
  effect: Effect;
  /** 这一注的本金,periodSum 的 amount 档用。 */
  betCents: bigint;
  /** 事件发生时刻的租户本地日期键(activeDays 用)。由写入层用 cashbackPeriods 算好传进来。 */
  dayKey: string;
}

export interface AdvanceResult {
  next: ProgressState;
  /** 达阈值 → 该发放了。发放成功后由写入层调 `afterGrant` 清零。 */
  reached: boolean;
  /** 这一步实际发生了什么,写进明细供回放。 */
  applied: Effect;
}

/**
 * 推进一步。**纯函数** —— 不知道库、不知道锁、不知道钱。
 *
 * 注意 `effect` 是**上游按范围过滤后**的结果:conditions 只负责「这注在不在活动范围内」,
 * 范围内的注无论输赢都要走到这里(审查发现①)。把输的注在 conditions 里过滤掉,
 * 清零就永远不会发生 —— 连胜只涨不断,是一条零报错的纯超发路径。
 */
export function advance(input: AdvanceInput): AdvanceResult {
  const { spec, state, effect, betCents, dayKey } = input;
  const next: ProgressState = { ...state };

  switch (spec.kind) {
    case 'winStreak':
      if (effect === 'hit') next.count = state.count + 1;
      else if (effect === 'miss') next.count = 0;
      // neutral(和局):不动
      break;

    case 'loseStreak':
      if (effect === 'miss') next.count = state.count + 1;
      else if (effect === 'hit') next.count = 0;
      break;

    case 'activeDays': {
      // **惰性评估**(审查发现⑦):没投注的日子没有事件,断链只能在下一次投注时判。
      // 同日多注只算一天;隔天 +1;更早则重置为 1(不是 0 —— 今天这注本身就是第 1 天)。
      // 输赢无关:活跃天是「有没有玩」,不是「玩得好不好」。
      if (state.lastDayKey === dayKey) break;
      next.count = state.lastDayKey && isNextDay(state.lastDayKey, dayKey) ? state.count + 1 : 1;
      next.lastDayKey = dayKey;
      break;
    }

    case 'periodSum':
      // 累计不看输赢,只看参与。窗口切换由写入层通过 windowKey 换行实现(新窗口 = 新状态行),
      // 所以这里永远是「在当前窗口内累加」。
      if (spec.basis === 'amount') next.amountCents = state.amountCents + betCents;
      else next.count = state.count + 1;
      break;

    case 'milestone':
      // 活动期内第 N 局。firstEver 的「历史从未玩过」由写入层查源表判定(纯函数看不到历史)。
      next.count = state.count + 1;
      break;
  }

  return { next, reached: reachedTarget(spec, next), applied: effect };
}

/** 达标判定。amount 档比金额,其余比次数。 */
export function reachedTarget(spec: ProgressSpec, s: ProgressState): boolean {
  if (spec.kind === 'periodSum' && spec.basis === 'amount') {
    return s.amountCents >= BigInt(Math.round(spec.target));
  }
  return s.count >= spec.target;
}

/**
 * 发放成功之后怎么清。**只有发放成功才调这个**(审查发现⑩)——
 * 先清零后发放失败(预算拦截)= 玩家进度没了、钱也没拿到,是最坏的结局。
 */
export function afterGrant(spec: ProgressSpec, s: ProgressState): ProgressState {
  switch (spec.kind) {
    case 'winStreak':
    case 'loseStreak':
      return { ...s, count: 0 }; // 重新累计,再得受 perUser 限领约束
    case 'activeDays':
      return { ...s, count: 0, lastDayKey: s.lastDayKey }; // 天链重头，但今天仍算玩过
    case 'periodSum':
      return { ...s, count: 0, amountCents: 0n }; // 本窗口已达标,清零防同窗口重复发
    case 'milestone':
      return s; // 里程碑不清零:第 100 局就是第 100 局,达标一次即止(靠 perUser 限领)
  }
}

/** `2026-08-03` 的下一天是不是 `2026-08-04`(跨月跨年由 Date 处理,不手算)。 */
export function isNextDay(prev: string, cur: string): boolean {
  const p = new Date(`${prev}T00:00:00Z`);
  const c = new Date(`${cur}T00:00:00Z`);
  if (Number.isNaN(p.getTime()) || Number.isNaN(c.getTime())) return false;
  return c.getTime() - p.getTime() === 86_400_000;
}

// ─────────────────────────────────────────────────────────────────────────────
// 五、窗口键 —— **复用 `cashbackPeriods`,绝不另写日历计算**(审查发现⑫)
//
// 那个模块正是 #219(周返现被按天重发最多 7 次)之后抽出来的口径单源。
// 在这里再写一份日/周计算,就是把那笔学费原样再交一遍。
// ─────────────────────────────────────────────────────────────────────────────

/** 无窗口机制恒为 `-`;periodSum 按粒度锚**日历边界**(租户时区),绝不锚「此刻」。 */
export function windowKeyOf(spec: ProgressSpec, at: Date, tzOffsetMin: number): string {
  if (spec.kind !== 'periodSum') return '-';
  switch (spec.period) {
    case 'week': return `w:${tenantWeekKey(at, tzOffsetMin)}`;
    case 'month': return `m:${tenantMonthKey(at, tzOffsetMin)}`;
    case 'day':
    default: return `d:${tenantDayKey(at, tzOffsetMin)}`;
  }
}

/**
 * 按期判定的**幂等锚**。唯一构造点。
 *
 * 它有两个使用方,而且是**推进**与**冲正**这一对:执行器按它写条目,开奖冲正按它退条目。
 * 各手拼一次的话,冲正会一条也退不掉 —— 而退不掉是静默的:被作废的那一期仍然算在
 * 玩家的连中里,下一次达标是白送。同类事故本仓库出过(彩票计量码 `hk6:tema` 被
 * 手拼成 `hk6-tema`,分类回退、返水一分不发且零报错)。
 */
export function drawAnchor(drawId: string): string {
  return `draw:${drawId}`;
}

/** 事件时刻的租户本地日期键(activeDays 与明细锚共用)。 */
export function dayKeyOf(at: Date, tzOffsetMin: number): string {
  return tenantDayKey(at, tzOffsetMin);
}

// ─────────────────────────────────────────────────────────────────────────────
// 六、配置合法性 —— 参数边界与经济护栏(审查发现⑯⑰)
//
// 这些判定被 zod 复用(`promoRules.ts` 的 superRefine)。放在纯层是为了单测能直接喂,
// 而不是只能通过构造整份 spec 间接验。
// ─────────────────────────────────────────────────────────────────────────────

export interface ProgressGuardInput {
  spec: ProgressSpec;
  /** spec.conditions 里有没有「最低单注金额」这类下限约束。 */
  hasMinBet: boolean;
  /** conditions 里有没有引用输赢字段(禁止 —— 那是机制的输入,不是过滤器)。 */
  usesOutcomeField: boolean;
  /** 选中的游戏 code(空 = 不限游戏)。 */
  games: readonly string[];
}

export type GuardIssue = { path: string; message: string };

/**
 * 返回所有违规项(空数组 = 合法)。**不做截断、不做兜底默认值** ——
 * 越界就是配错了,让它在保存时红,而不是悄悄变成一个「合法但不是你要的」值。
 */
export function checkProgressSpec(i: ProgressGuardInput): GuardIssue[] {
  const out: GuardIssue[] = [];
  const meta = MECHANICS[i.spec.kind];
  const t = i.spec.target;

  if (!Number.isInteger(t)) out.push({ path: 'progress.target', message: '目标次数必须是整数' });
  else if (t < meta.targetMin || t > meta.targetMax) {
    out.push({
      path: 'progress.target',
      // 阈值 1 的连中会退化成「每中必发」—— 运营多半是误配,真要那效果有「单局达标」模板
      message: `${meta.label}的目标要在 ${meta.targetMin}–${meta.targetMax} 之间(填 1 会变成「每次都发」,那应该用单局达标活动)`,
    });
  }

  // **经济护栏**:连输安慰必须有最低单注(审查发现⑰)。
  // 实核自研引擎只挡「≤0」,没有最低下注额 —— 一分钱注连输 N 次是确定性稳赚脚本
  // ($0.01×10 = 一毛钱成本换 $5)。模板会带这个条件,但**手写 JSON 与批 2 的 AI 路径绕得过模板**,
  // 所以这道闸必须长在 zod 上,与「充值必打码」同层。
  if (meta.requiresMinBet && !i.hasMinBet) {
    out.push({
      path: 'conditions',
      message: '连输安慰奖必须设置「最低单注金额」—— 否则一分钱下注连输就能白拿奖金',
    });
  }

  // 输赢是机制的输入,不是过滤条件(审查发现①)。
  // 用它过滤会把输的注挡在机制之外 → 清零永不发生 → 连胜只涨不断,零报错的纯超发。
  if (i.usesOutcomeField) {
    out.push({
      path: 'conditions',
      message: '游戏挑战活动的筛选条件里不能用「是否中奖」—— 输赢由活动机制自己判定(赢加一次、输清零)',
    });
  }

  // 连中/连输只能选「中 = 赚钱」的游戏(审查发现②:plinko 中了也可能净亏)
  if (i.spec.kind === 'winStreak' || i.spec.kind === 'loseStreak') {
    // **不限游戏 = 把 plinko 也包进来**,而下面那道逐个游戏的检查对空集恒真 ——
    // 于是「不写游戏条件」成了绕过白名单的路(与⑰「模板挡得住向导、挡不住手写 JSON」同型:
    // 一道只在有值时才生效的闸,省略那个值就等于关掉它)。所以圈定游戏是硬要求。
    if (i.games.length === 0) {
      out.push({
        path: 'conditions.game',
        message: '连赢/连输活动必须指定游戏 —— 不限游戏会把「中奖不等于赚钱」的玩法(如弹珠)也算进去,那等于每注都中',
      });
    }
    for (const g of i.games) {
      if (!supportsStreak(g)) {
        out.push({
          path: 'conditions.game',
          message: `${semanticsOf(g)?.label ?? g}不适合做连赢/连输活动(它「中奖」不等于「赚钱」),请改用单局达标活动`,
        });
      }
    }
  }

  if (i.spec.kind === 'periodSum') {
    if (!i.spec.period) out.push({ path: 'progress.period', message: '周期累计必须选统计周期' });
    if (!i.spec.basis) out.push({ path: 'progress.basis', message: '周期累计必须选按次数还是按金额' });
  }

  return out;
}

/**
 * 经济荒谬面**警示**(不硬拒)。
 *
 * 连输类:玩家要亏掉的钱 ≈ 目标次数 × 最低单注。奖励远超它 = 送钱。
 * **不硬拒的理由**:概率型活动(连中特码)的高赔比是合理的,一刀切会误杀;
 * 这里只在激活确认页问一句,真正兜底的是预算硬顶 + 双人审批。
 */
export function absurdRewardWarning(
  spec: ProgressSpec, minBetCents: bigint, rewardCents: bigint,
): string | null {
  if (spec.kind !== 'loseStreak' || minBetCents <= 0n) return null;
  const risk = minBetCents * BigInt(spec.target);
  if (rewardCents <= risk * 10n) return null;
  const usd = (c: bigint) => `$${(Number(c) / 100).toFixed(2)}`;
  return `玩家最少亏 ${usd(risk)} 就能拿到 ${usd(rewardCents)} —— 确认这是有意的让利?`;
}
