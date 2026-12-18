import type { RuleSpec } from './promoRules';
import { requiresOptIn, OPT_IN_TERM_TEXT } from './promoOptInSpec';
import { allowsSelfApply, requiresReview, SELF_APPLY_TERM_TEXT, REVIEW_TERM_TEXT } from './promoApplicationSpec';
import { scheduleText } from './promoDailyWindow';
import { describeWithdrawalBlockForPlayer } from './promoWithdrawalSpec';
import { ADDRESS_FAMILY_OPTIONS, CONDITION_FIELD_META, CONDITION_OPS, fieldLabelFor, optionLabel } from './specFieldMeta';
import { CHALLENGE_ALL_GAMES, DEPOSIT_CURRENCY_OPTIONS, DEPOSIT_NETWORK_OPTIONS, GAME_PROVIDER_OPTIONS } from './promoBlocks';

// 活动条件 → **玩家看得懂的条款**(PRD `2026-08-08-ai-campaign-spec-generation.md` §3.5)。
//
// ── 这个文件是放开 AI 的硬前置 ────────────────────────────────────────────
// 玩家活动页原来的反解是**按向导写出的形状**做的:投注类只认「单游戏 + 最低单注 +
// 是否须中奖」三条。手写 JSON 就已经能配出别的组合(多游戏、赔率倍数),而 AI 会把
// 这条边缘路径变成主路径 —— 到那时,一张卡片写着「投注送 3%」,却不显示
// 「须赔率 ≥5 倍」,玩家照着做拿不到钱,而后台三面全绿。
// 这与 2026-08-01「玩家页三句话全错」是同一缺陷类。
//
// ── 为什么是「兜底泛化 + 少量改写」而不是逐条手写 ──────────────────────────
// 逐条手写的话,**新加一个条件字段就必然漏一次** —— 而漏的形态是静默丢条款。
// 所以主路径是泛化的:字段名 → 元数据里的人话标签,运算符 → 人话比较词,
// 值 → 按类型格式化。只有泛化读起来别扭的几条才改写(「第 1 笔充值」→「仅限首充」)。
// 结构守卫据此钉:**白名单里的每个 `event.*` 字段都必须产出一行**,
// 且行里不许漏出裸字段名。
//
// ── `player.*` 刻意不渲染 ──────────────────────────────────────────────────
// 圈人条件(价值档、流失分、VIP)**不是遗漏,是显式决定**:不能对玩家说
// 「你是高价值玩家所以看得到这个活动」。返回 0 行,守卫钉住。

export interface EventTermLine {
  /** 来源字段。渲染侧不用,但守卫要靠它证明「每个字段都有落点」。 */
  field: string;
  /** 一句玩家话。**已经是完整的话**,渲染侧直接显示,不再拼接。 */
  text: string;
}

/** 金额格式化由调用方注入 —— 全站只有 `money.ts` 一份换算,这里不再造第二份。 */
export type MoneyFmt = (cents: string | number) => string;

interface Cond { field: string; op: string; value: unknown }

/** 触发事件名。收字符串而不是 `TriggerEvent`:本模块是纯层,不引 `promoRules`
 *  (那条链上有 `node:crypto`,而本层的消费方里有客户端组件)。 */
type TriggerLike = string | null | undefined;

/**
 * 游戏码 → 玩家看得懂的名字。**与向导、AI 知识卡同一份常量**,含六合彩玩法。
 *
 * 导出是给读侧解析器用的:它原来用的是**不含彩票玩法**的另一份名字表,
 * 于是六合彩活动的标题句与按钮上写着 `hk6:tema`(2026-08-08 实机撞到)。
 * 两份名字表分家的那天没人看得出来,所以收成一份。
 */
export function gameLabel(code: string): string {
  return CHALLENGE_ALL_GAMES.find((g) => g.value === code)?.label ?? code;
}

/**
 * 枚举值 → 玩家看得懂的名字(单个或一组)。查不到就原样显示代号,**不显示空** ——
 * 空字符串会让条款变成「仅限 」这种半截话。
 *
 * 写成通用的而不是每个字段抄一份:批 3 一口气加了链、厂商两个枚举,
 * 抄两遍的形态是其中一份忘了处理数组,而那一份的条款会整条丢掉。
 */
function optionNames(opts: readonly { value: string; label: string }[], v: unknown): string | null {
  const one = (code: string) => opts.find((o) => o.value === code)?.label ?? code;
  if (typeof v === 'string') return one(v);
  if (Array.isArray(v)) {
    const names = v.filter((x): x is string => typeof x === 'string').map(one);
    return names.length ? names.join('、') : null;
  }
  return null;
}

const networkNames = (v: unknown) => optionNames(DEPOSIT_NETWORK_OPTIONS, v);

function gameNames(v: unknown): string | null {
  if (typeof v === 'string') return gameLabel(v);
  if (Array.isArray(v)) {
    const names = v.filter((x): x is string => typeof x === 'string').map(gameLabel);
    return names.length ? names.join('、') : null;
  }
  return null;
}

/**
 * 泛化渲染:任何 `event.*` 条件都能出一句话。
 *
 * 它是兜底,也是**主路径** —— 下面的改写只处理「泛化读起来别扭」的少数几条。
 * 新加字段时不改这里也不会丢条款,只会读起来像说明书;而丢条款是玩家拿不到钱。
 */
function genericLine(c: Cond, fmt: MoneyFmt, event?: TriggerLike): string | null {
  const meta = CONDITION_FIELD_META[c.field];
  if (!meta) return null;
  const op = optionLabel(CONDITION_OPS, c.op);
  let val: string;
  switch (meta.kind) {
    case 'money':
      if (typeof c.value !== 'number' && typeof c.value !== 'string') return null;
      val = fmt(c.value);
      break;
    case 'percent':
      val = `${String(c.value)}%`;
      break;
    case 'count':
      val = `${String(c.value)}${meta.suffix ?? ''}`;
      break;
    case 'bool':
      // 布尔配「等于 true」是机器话,交给上面的改写;泛化只兜住没被改写的情况
      val = c.value === true ? '是' : '否';
      break;
    default:
      val = Array.isArray(c.value) ? c.value.join('、') : String(c.value);
  }
  return `${fieldLabelFor(c.field, event)}${op}${val}`;
}

/**
 * 把活动条件翻成玩家条款。
 *
 * **只翻 `event.*`**(玩家自己能左右的那些);`player.*` 一行都不出,见文件头。
 * 认不出来的字段(白名单外)也不出行 —— 那种配置进不了库,出现在这里只可能是脏数据。
 */
/**
 * 分类 / 场馆的**名字表**(批 3)。它们的取值是**租户自己的数据**,这一层拿不到 ——
 * 与金额格式化同一条处理:由调用方注入,而不是在纯层里去查库。
 *
 * **不注入时回落成原始 key**(与游戏码查不到时同一条兜底):
 * 显示 `live` 不好看,但显示半截话「仅限  的游戏」更糟,而且是个会被当成 bug 的形态。
 */
export interface ScopeNames {
  categories?: Readonly<Record<string, string>>;
  venues?: Readonly<Record<string, string>>;
}

export function eventTermLines(
  conditions: readonly Cond[],
  fmt: MoneyFmt,
  names?: ScopeNames,
  /** 触发事件。**省略 = 逐注口径** —— 既有调用点的行为一个字不变。
   *  传 `round.settled` 时,「本注投注额 / 本注赔付倍数」换成「本局总投注额 / 本局赔付倍数」
   *  (对价 ②,判定单源 `specFieldMeta.fieldLabelFor`)。 */
  event?: TriggerLike,
): EventTermLine[] {
  const out: EventTermLine[] = [];
  for (const c of conditions) {
    if (!c.field.startsWith('event.')) continue;
    const text = rewrite(c, fmt, names, event) ?? genericLine(c, fmt, event);
    if (text) out.push({ field: c.field, text });
  }
  return out;
}

/** 一个或一组 key → 名字,逗号连起来。查不到就用 key(见 `ScopeNames`)。 */
function scopeNames(map: Readonly<Record<string, string>> | undefined, value: unknown): string | null {
  const vals = Array.isArray(value) ? value : [value];
  const names = vals.filter((v): v is string => typeof v === 'string' && v.length > 0)
    .map((v) => map?.[v] ?? v);
  return names.length ? names.join('、') : null;
}

/** 读起来别扭的那几条,改写成玩家真会说的话。返回 null = 走泛化。 */
function rewrite(c: Cond, fmt: MoneyFmt, names?: ScopeNames, event?: TriggerLike): string | null {
  switch (c.field) {
    case 'event.depositIndex':
      if (c.op === 'eq' && c.value === 1) return '仅限首次充值';
      if (c.op === 'eq' && typeof c.value === 'number') return `仅限第 ${c.value} 笔充值`;
      return null;

    // 批 1:当天第几笔。**必须与上面那条分得开** —— 泛化出来的句子是
    // 「今天第几笔充值等于1笔」,玩家读不懂,而且与「仅限首次充值」看着像同一件事。
    case 'event.depositIndexToday':
      if (c.op === 'eq' && c.value === 1) return '仅限每天的第一笔充值';
      if (c.op === 'eq' && typeof c.value === 'number') return `仅限每天的第 ${c.value} 笔充值`;
      if (c.op === 'lte' && typeof c.value === 'number') return `仅限每天的前 ${c.value} 笔充值`;
      return null;

    case 'event.usdCents':
      if (c.op === 'gte' && (typeof c.value === 'number' || typeof c.value === 'string')) {
        return `单笔充值满 ${fmt(c.value)}`;
      }
      return null;

    // 批 3:支付方式与链。**说玩家听得懂的话** —— 他不知道 'crypto' 是什么,
    // 也不该在活动条款里读到 'ARBITRUM' 这种大写代号。
    case 'event.method':
      if (c.op !== 'eq') return null;
      if (c.value === 'crypto') return '仅限加密充值';
      if (c.value === 'fiat') return '仅限法币充值';
      return null;

    // 充值币种(批 3)。**说币的名字,不说代号** —— 玩家在充值页看到的是「泰达币」,
    // 条款里蹦出 `USDT` 会让他以为是两样东西。
    case 'event.currency': {
      const names = optionNames(DEPOSIT_CURRENCY_OPTIONS, c.value);
      if (!names) return null;
      if (c.op === 'eq' || c.op === 'in') return `仅限用 ${names} 充值`;
      if (c.op === 'ne') return `${names} 以外的币种充值`;
      return null;
    }

    case 'event.network': {
      const names = networkNames(c.value);
      if (!names) return null;
      if (c.op === 'eq' || c.op === 'in') return `仅限从 ${names} 充值`;
      if (c.op === 'ne') return `${names} 以外的网络充值`;
      return null;
    }

    case 'event.provider': {
      const names = optionNames(GAME_PROVIDER_OPTIONS, c.value);
      if (!names) return null;
      if (c.op === 'eq' || c.op === 'in') return `仅限 ${names}`;
      if (c.op === 'ne') return `${names} 以外的游戏`;
      return null;
    }

    // 分类 / 场馆(批 3)。**说「哪一类游戏」,不说内部的归属机制** ——
    // 玩家不知道也不需要知道「场馆」是本站用来定价返水的那张表。
    case 'event.category': {
      const n = scopeNames(names?.categories, c.value);
      if (!n) return null;
      if (c.op === 'eq' || c.op === 'in') return `仅限 ${n} 类游戏`;
      if (c.op === 'ne') return `${n} 以外的游戏`;
      return null;
    }

    case 'event.venue': {
      const n = scopeNames(names?.venues, c.value);
      if (!n) return null;
      if (c.op === 'eq' || c.op === 'in') return `仅限 ${n} 的游戏`;
      if (c.op === 'ne') return `${n} 以外的游戏`;
      return null;
    }

    case 'event.betUsdCents':
      if (c.op === 'gte' && (typeof c.value === 'number' || typeof c.value === 'string')) {
        // **「单注」还是「本局总投注」由触发口径决定**(对价 ②)。写死「单注」的形态是:
        // 一条每局结算活动对玩家说「单注不低于 $10.00」,而它判的是整局总投注 ——
        // 玩家一注 $10 下去,条件根本没满足,而卡片、后台、E2E 全绿。
        return event === 'round.settled'
          ? `本局总投注不低于 ${fmt(c.value)}`
          : `单注不低于 ${fmt(c.value)}`;
      }
      return null;

    case 'event.win':
      if (c.op === 'eq' && c.value === true) return event === 'round.settled' ? '这一局中奖才发' : '这一注中奖才发';
      if (c.op === 'eq' && c.value === false) return event === 'round.settled' ? '这一局没中才发' : '这一注没中才发';
      return null;

    case 'event.game': {
      const names = gameNames(c.value);
      if (!names) return null;
      if (c.op === 'eq' || c.op === 'in') return `仅限 ${names}`;
      if (c.op === 'ne') return `${names} 以外的游戏`;
      return null;
    }

    // ── 账户类三型(批 4,2026-09-19)。泛化出来的句子对玩家是天书 ──────────────
    // 「经推广注册等于是」「本次登录用了两步验证等于是」—— 语法没错、没人这么说话。
    case 'event.referred':
      if (c.op !== 'eq') return null;
      // **说得出「怎么才算」** —— 玩家不知道自己算不算「经推广注册」,
      // 所以这句话要把判据摆出来(注册时带没带推广码),而不是丢一个状态词给他。
      if (c.value === true || c.value === 'true') return '仅限通过推广链接 / 推广码注册的账号';
      if (c.value === false || c.value === 'false') return '仅限自己直接注册(未经推广链接)的账号';
      return null;

    case 'event.twoFactor':
      if (c.op !== 'eq') return null;
      if (c.value === true || c.value === 'true') return '本次登录需要通过两步验证';
      if (c.value === false || c.value === 'false') return '仅限未开启两步验证的登录';
      return null;

    case 'event.addressFamily': {
      const n = optionNames(ADDRESS_FAMILY_OPTIONS, c.value);
      if (!n) return null;
      if (c.op === 'eq' || c.op === 'in') return `仅限绑定 ${n} 收款地址`;
      if (c.op === 'ne') return `${n} 以外的收款地址`;
      return null;
    }

    case 'event.multiplier':
      // **「本注」还是「本局」由触发口径决定**(对价 ②)。写死一种说法的形态是
      // 一条每局结算活动对玩家说「本注赔付不低于 5 倍」,而它判的是整局派彩 ÷ 整局总投注。
      if (c.op === 'gte' && typeof c.value === 'number') return `${fieldLabelFor(c.field, event)}不低于 ${c.value} 倍`;
      if (c.op === 'lte' && typeof c.value === 'number') return `${fieldLabelFor(c.field, event)}不超过 ${c.value} 倍`;
      return null;

    default:
      return null;
  }
}

/**
 * 「参与条件」那一块里,活动配置之外还要说的那几句:**什么时候能参与、怎么才算参与到**。
 * 玩家页与后台「玩家会看到什么」预览共用。
 *
 * ⚠️ **提现附加条件不在这里** —— 它有自己那一块(`withdrawalTermsOf`)。
 * 2026-09-13 实机验收指出:提现限制被塞进标题写着「参与条件」的框里,那是两件事。
 */
export function participationTerms(spec: RuleSpec): string[] {
  const out: string[] = [];
  // 报名制(2026-09-13):**放在第一条** —— 它是玩家必须先做的那个动作,
  // 排在时段、加成说明后面的话,他会先看见「符合条件就发」然后跳过这一行。
  // 措辞单源纯层 `promoOptInSpec.OPT_IN_TERM_TEXT`(玩家页与后台预览共用这一份)。
  if (requiresOptIn(spec)) out.push(OPT_IN_TERM_TEXT);
  // 人工审核 / 申请制(批 3)。**同样排在最前** —— 玩家最该先知道的是「这笔钱不会自动到账」。
  // 两句分开:申请制要他动手,系统稽核不要他动手,而「要不要动手」决定他下一步做什么。
  // 措辞单源纯层 `promoApplicationSpec`(玩家页与后台预览共用这一份)。
  if (allowsSelfApply(spec)) out.push(SELF_APPLY_TERM_TEXT);
  else if (requiresReview(spec)) out.push(REVIEW_TERM_TEXT);
  const schedule = scheduleText(spec.window);
  if (schedule) out.push(`参与时段:${schedule}(按站点时间${weekdayNote(spec.window)})`);
  if (spec.actions[0]?.type === 'grantRateBoost') {
    // ⚠️ **三元的「否则」那一支原来写死「满足下列投注条件」**(批 4 收口,2026-09-19):
    // 它对每注 / 每局结算是对的,而账户类触发进来之后就成了错话 ——
    // 一条「注册送加成」的活动会对玩家说「满足下列投注条件」,而他什么注都不用下。
    // 与 2026-08-01 把投注活动渲染成充值奖励是同一缺陷类,所以改成**按事件逐档说**。
    out.push(boostParticipationText(spec.trigger));
  }
  return out;
}

/**
 * 「比例加成」这条活动要玩家做什么。**一张穷举表,不是三元的「否则」** ——
 * 「否则」那种写法在加触发类型时必然说错话,而说错的那一句就摆在玩家脸上。
 */
function boostParticipationText(trigger: RuleSpec['trigger']): string {
  if (trigger.kind !== 'event') return '按活动周期结算,符合条件后获得比例加成,无需手动领取。';
  switch (trigger.event) {
    case 'deposit.credited': return '符合条件的充值到账后获得比例加成。';
    case 'bet.settled':
    case 'round.settled': return '满足下列投注条件后获得比例加成。';
    case 'user.registered': return '注册成功后获得比例加成,无需手动领取。';
    case 'user.login': return '每天第一次登录后获得比例加成,无需手动领取。';
    case 'wallet.bound': return '绑定收款地址后获得比例加成,无需手动领取。';
  }
}

/**
 * 那句「每天 00:00 重新判断星期」**只在真的限定了星期时才成立**。
 *
 * 2026-09-13 实机验收撞到:一条「22:00 到次日 02:00」但**没限定星期**的活动,
 * 卡片上写着「22:00 到次日 02:00(按站点时间,每天 00:00 重新判断星期)」——
 * 前半句说延续到次日,后半句说零点换一次,**同一行自己跟自己打架**;
 * 而它实际是连着有效的。无条件贴这句话就是给不限星期的活动编了一条不存在的规则。
 */
function weekdayNote(window: RuleSpec['window']): string {
  return window.weekdays && window.weekdays.length > 0 ? ',每天 00:00 重新判断星期' : '';
}

/**
 * 提现附加条件那一块。**与「参与条件」分开渲染** —— 它说的是拿到奖励**之后**的事,
 * 而且玩家做参与决定前就该看见(PRD 2026-09-13 §3)。
 *
 * 措辞走 `describeWithdrawalBlockForPlayer`(玩家口吻),判定与运营那版同一个 `spec.withdrawal`。
 */
export function withdrawalTermsOf(spec: RuleSpec): string[] {
  return describeWithdrawalBlockForPlayer(spec.withdrawal);
}
