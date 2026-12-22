import { scheduleText } from './promoDailyWindow';
import {
  ACTION_OPTIONS, ACTION_PARAM_META, BOOST_KIND_OPTIONS, BUDGET_KIND_OPTIONS, BUDGET_MODE_OPTIONS,
  CONDITION_FIELD_META, CONDITION_OPS, FORMULA_OPTIONS, LIMIT_PERIOD_OPTIONS,
  LIMIT_SCOPE_OPTIONS, IDENTITY_SIGNAL_OPTIONS, fieldLabelFor, fieldHintFor,
  POPULATION_OPTIONS, SPEC_FIELD_META, SWEEP_PERIOD_OPTIONS, TRIGGER_EVENT_OPTIONS,
  TRIGGER_KIND_OPTIONS, optionLabel, type ValueKind,
} from './specFieldMeta';
import { MECHANICS } from './promoProgress';
import { DEFAULT_BOOST_DAYS } from './promoBoostSpec';
// 「认哪几条关联边」的口径单源(批 1):省略 = 只认提现地址。
// 这里**不许自己 `?? ['withdrawAddress']`** —— 那就是第二份默认值,
// 而它漂掉的形态是确认页说「按提现地址判」而引擎实际还认了 IP。
import { identitySignalsOf } from './promoLimitScope';
import { windowDays } from './promoWindowDays';

// 活动规则 → **人话回读**(纯函数,零 IO)。
//
// ── 它解决什么 ────────────────────────────────────────────────────────────
// 一条模板放不下的活动,此前在后台只有一份 20 行的 JSON。运营要么不看,
// 要么看了也不确定自己看懂了 —— 而他按下「启用」之后,发出去的钱是收不回来的。
// 回读把 spec 翻成他能逐条核对的话。
//
// ── 为什么由**代码**渲染,不是让 AI 复述 ──────────────────────────────────
// AI 的复述会漂:它可能把自己"想写"的说出来,而落库的是另一份。运营确认的必须是
// **真正要执行的那一份**。所以回读只吃 spec,不吃模型的任何输出。
//
// ── 结构守卫(承重)──────────────────────────────────────────────────────
// `test/specReadback.test.ts` 钉住「DSL 的每个字段都要在回读里有落点」。
// 少一个字段的后果不是少显示一行,而是**运营确认了一个他没看见的资金参数** ——
// 比如打码倍数悄悄从 3 变成 1,页面上什么都没变。
//
// ── 金额不在这里格式化 ────────────────────────────────────────────────────
// `kind: 'money'` 的行,`value` 是**最小单位(分)的字符串**,由展示层用共享的
// `fmtUsd` 渲染。这里自己拼 `$` 就是第二套金额格式化,而同一笔钱在两个页面
// 长得不一样正是本项目钉过的形态。

export interface ReadbackLine {
  /** DSL 路径。UI 据它把「AI 给了但没被采纳」的提示挂到对应行上。 */
  path: string;
  label: string;
  kind: ValueKind;
  /**
   * `money` = **纯粹的分**(展示层用 fmtUsd 格式化);其余已是人话。
   *
   * ⚠️ **`money` 行的 value 里不许混任何非数字字符**。第一版把条件行写成
   * 「不低于 1000」还标着 money,渲染层 `fmtUsd('不低于 1000')` → BigInt 转换抛异常
   * → **整个营销活动页白屏**。1187 条单测全绿,只有打开浏览器才看得见。
   * 比较词改由 `op` 单独带出(见下),`value` 保持可解析。
   */
  value: string;
  /** 比较词(「不低于」「等于」…)。条件行才有;渲染在数值前面。 */
  op?: string;
  /** 补充说明:为什么这样、要注意什么。 */
  note?: string;
}

export interface ReadbackBlock {
  key: 'trigger' | 'conditions' | 'reward' | 'wagering' | 'boost' | 'limits' | 'window' | 'budget' | 'progress' | 'withdrawal' | 'display';
  title: string;
  lines: ReadbackLine[];
  /** 这一块要让运营**特别注意**的一句话(免打码现金、无限额、无结束时间…)。 */
  warn?: string;
}

// ── 输入形状:**结构化声明,不 import `RuleSpec`** ───────────────────────────
// `promoRules` 的依赖链上有 `node:crypto`,而本模块会被客户端组件引用 ——
// 即使是 `import type` 也会被打包面守卫算进引用闭包(它按 `from '...'` 匹配,
// 分不出类型导入)。结构声明还有一个好处:回读不依赖 zod 的内部形状。
// 「`RuleSpec` 真的能喂进来」由 `test/specReadback.test.ts` 的编译期断言钉住。

export interface ReadbackCondition { field: string; op: string; value: unknown }
export interface ReadbackFormula {
  kind: string;
  amountCents?: string; of?: string; percent?: number; capCents?: string;
  tiers?: ReadonlyArray<{ minCents: number; bonusCents: number }>;
  byIndex?: string; percents?: readonly number[];
}
export interface ReadbackAction {
  type: string;
  amount: ReadbackFormula;
  params: Record<string, unknown>;
}
export interface ReadbackSpec {
  trigger: { kind: string; event?: string; population?: string; period?: string; minBasisCents?: string };
  window: {
    startsAt: string | null; endsAt: string | null;
    /** 每日时段 / 星期(批 3)。可选 —— 绝大多数活动不配。 */
    daily?: { fromMin: number; toMin: number } | null;
    weekdays?: readonly number[] | null;
  };
  conditions: readonly ReadbackCondition[];
  actions: readonly ReadbackAction[];
  limits: {
    perUser?: { max: number; period?: string; scope?: string; identitySignals?: string[] };
    /** 总量闸(批 3)。`dailyCapCents` 与全 spec 一样是**最小单位整数字符串**。 */
    total?: { users?: number; grants?: number };
    dailyCapCents?: string;
    /** 每人每日金额上限(2026-09-20)。与 `dailyCapCents` **只差两个字、管的是两件事**:
     *  那个是整条活动今天最多发多少,这个是一个人今天最多拿多少。回读里必须各说各的 ——
     *  合成一行的话运营分不清自己配的是哪一个。 */
    perUserDailyCapCents?: string;
    /** 能不能与别的活动叠加(2026-09-20)。**默认不叠**,所以只在为 true 时出一行 ——
     *  给每条活动都印一句「不与其他活动叠加」会把确认页变成噪音。 */
    stackable?: boolean;
  };
  budgetRef: { kind: string; mode: string; campaignId?: string };
  progress?: { kind: string; target: number; period?: string; basis?: string };
  withdrawal?: {
    review?: { days: number };
    wagering?: { basis: string; multiplier: number };
    timeLock?: { hours: number };
    /** 提款前须先完成一笔充值(批 4)。**空对象** —— 这一档没有参数。 */
    depositFirst?: Record<string, never>;
  };
  /** 报名制(2026-09-13):**有这个块就是要玩家自己点「参与活动」**,块本身是空的。 */
  optIn?: Record<string, never>;
  /** 发放前人工审核 / 申请制(批 3):**有这个块就是「算出来也不自动发」**。 */
  review?: { selfApply?: boolean };
}

const line = (path: string, label: string, kind: ValueKind, value: string, note?: string, op?: string): ReadbackLine =>
  ({ path, label, kind, value, ...(op ? { op } : {}), ...(note ? { note } : {}) });


/** 条件的值翻成人话。数组用顿号连,布尔用是/否,金额保留分(由展示层格式化)。 */
function conditionValue(field: string, value: unknown): { kind: ValueKind; text: string } {
  const meta = CONDITION_FIELD_META[field];
  const kind = meta?.kind ?? 'text';
  if (Array.isArray(value)) return { kind: 'text', text: value.map(String).join('、') };
  if (typeof value === 'boolean') return { kind: 'bool', text: value ? '是' : '否' };
  if (kind === 'money') return { kind: 'money', text: String(value) };
  const suffix = meta?.suffix ?? '';
  return { kind, text: `${String(value)}${suffix}` };
}

function triggerBlock(spec: ReadbackSpec): ReadbackBlock {
  const lines = [line('trigger.kind', '触发方式', 'enum', optionLabel(TRIGGER_KIND_OPTIONS, spec.trigger.kind))];
  if (spec.trigger.event) {
    lines.push(line('trigger.event', '触发时机', 'enum', optionLabel(TRIGGER_EVENT_OPTIONS, spec.trigger.event)));
  }
  if (spec.trigger.population) {
    lines.push(line('trigger.population', '人群来源', 'enum', optionLabel(POPULATION_OPTIONS, spec.trigger.population)));
  }
  if (spec.trigger.period) {
    lines.push(line('trigger.period', '结算周期', 'enum', optionLabel(SWEEP_PERIOD_OPTIONS, spec.trigger.period)));
  }
  if (spec.trigger.minBasisCents !== undefined) {
    lines.push(line('trigger.minBasisCents', '参与门槛', 'money', spec.trigger.minBasisCents,
      SPEC_FIELD_META['trigger.minBasisCents'].hint));
  }
  return {
    key: 'trigger', title: '什么时候发', lines,
    // 手动发放没有自动触发,运营容易以为"启用了就会自己发"
    warn: spec.trigger.kind === 'invocation'
      ? '这类活动不会自动发 —— 启用后仍需运营在活动页逐个玩家点「手动发放」。'
      : undefined,
  };
}

function conditionsBlock(spec: ReadbackSpec): ReadbackBlock {
  // **标签按触发口径取**(对价 ②,2026-09-13 接上):`round.settled` 下
  // `event.betUsdCents` 的含义是「本局总投注」而不是「本注投注额」。
  // 不分叉的形态是右栏对运营说「本注投注额 不低于 $10」,而它判的是整局 ——
  // 与本文件 `basisNote` 2026-08-14 修的是同一个病,只是换了一行。
  const ev = spec.trigger.kind === 'event' ? spec.trigger.event : null;
  const lines = spec.conditions.map((c, i) => {
    const { kind, text } = conditionValue(c.field, c.value);
    // **比较词走 `op`,不拼进 value** —— 拼进去会让金额行带上中文,
    // 而展示层要拿它去做金额格式化(那次白屏就是这么来的)。
    return line(`conditions[${i}]`, fieldLabelFor(c.field, ev), kind, text, fieldHintFor(c.field, ev), optionLabel(CONDITION_OPS, c.op));
  });
  return {
    key: 'conditions', title: '发给谁 / 什么情况下发',
    lines: lines.length ? lines : [line('conditions', '限定条件', 'text', '没有额外条件')],
    warn: lines.length === 0 ? '没有任何条件 —— 只要触发就发,请确认这是你要的。' : undefined,
  };
}

/** 金额公式翻成一句话。**每一档都要能翻**,漏一档会让运营看到空白的「发多少」。 */
/**
 * 「这个比例/分档是**按什么**算的」——**必须由触发方式决定,不是由 `amount.of` 决定**。
 *
 * ── 2026-08-14 修:同一句话原来对定时返现是错的 ──────────────────────────
 * 原写法是 `f.of === 'event.betUsdCents' ? '按本注投注额' : '按本次充值额'`。
 * 而各执行器实际喂进公式的基数是:
 *
 * | 触发方式 | 基数从哪来 | 实际含义 |
 * |---|---|---|
 * | 事件触发 | `basisCentsFor(input, formulaBasisField(...))` | 真的看 `amount.of`(充值额 / 投注额) |
 * | 定时返现 | `promoSweepExecutor` 传 `cand.basisCents` | **人群提供者算出来的量**(当前唯一提供者是净亏损)—— `amount.of` 被忽略 |
 * | 手动发放 | `promoInvocationExecutor` 传 `0n` | **没有基数**,比例/分档一律算出 0 |
 *
 * 所以定时返现的活动,右栏原来那句「按本次充值额计算」是**纯粹的错话** ——
 * 配置合法、发钱也对,只有运营读到的这句是错的。这与用户最初点名的那类缺陷同型
 * (右栏说的是另一种活动的话),所以必须**数同类**:回读里每一句「按…算」都走这个函数。
 *
 * 定时返现那句**不写死「净亏损」**,而是取人群提供者的显示名 ——
 * 将来加第二个提供者(如「按周期投注额」)时,这句话自动跟着对,不用有人记得回来改。
 */
function basisNote(spec: ReadbackSpec): string {
  const t = spec.trigger;
  if (t.kind === 'sweep') {
    return `按${optionLabel(POPULATION_OPTIONS, t.population ?? '')}计算`;
  }
  if (t.kind === 'invocation') {
    // 这不是措辞问题:手动发放配了比例,发出来就是 0 元。必须在回读里说死。
    return '手动发放没有可参照的基数 —— 按比例/分档会算出 0,应改用固定金额';
  }
  // ⚠️ **逐个事件表态,不许写成「不是 A 就是 B」**(2026-09-13 修)。
  // 原来是 `t.event === 'bet.settled' ? '按本注投注额计算' : '按本次充值额计算'`,
  // 于是 2026-09-12 加的「每局结算」落进 else,右栏对运营说「按本次充值额计算」——
  // 而它按整局总投注算。**与本函数上面那段 2026-08-14 修的是同一个错**,
  // 只是这次落进 else 的换成了新事件:三元的 else 分支永远会吞掉下一个新增项。
  if (t.event === 'bet.settled') return '按本注投注额计算';
  if (t.event === 'round.settled') return '按本局总投注额计算';
  return '按本次充值额计算';
}

function formulaLines(f: ReadbackFormula, spec: ReadbackSpec): ReadbackLine[] {
  const head = line('amount.kind', '金额怎么算', 'enum', optionLabel(FORMULA_OPTIONS, f.kind));
  switch (f.kind) {
    case 'fixed':
      return [head, line('amount.amountCents', '固定金额', 'money', f.amountCents ?? '0')];
    case 'percentOf':
      return [
        head,
        line('amount.percent', '比例', 'percent', String(f.percent ?? 0), basisNote(spec)),
        line('amount.capCents', '单笔封顶', 'money', f.capCents ?? '0', SPEC_FIELD_META['amount.capCents'].hint),
      ];
    case 'tiered':
      return [
        head,
        line('amount.tiers', '金额档位', 'text',
          (f.tiers ?? []).map((t) => `满 ${(t.minCents / 100).toFixed(2)} 送 ${(t.bonusCents / 100).toFixed(2)}`).join(';') || '(未设置)',
          `${basisNote(spec)},取命中的最高一档`),
      ];
    case 'ladder':
      return [
        head,
        line('amount.percents', '逐笔比例', 'text',
          (f.percents ?? []).map((p, i) => `第 ${i + 1} 笔 ${p}%`).join('、') || '(未设置)',
          `${basisNote(spec)};超出档位数的不再发放`),
        ...(f.capCents ? [line('amount.capCents', '单笔封顶', 'money', f.capCents)] : []),
      ];
    default:
      // 加了新公式档而这里没接住 —— 显式说出来,不要留空白
      return [head, line('amount.kind', '发多少', 'text', `暂时无法翻译的金额算法(${f.kind})`)];
  }
}

function rewardBlock(spec: ReadbackSpec): ReadbackBlock {
  const lines: ReadbackLine[] = [];
  let hasCash = false;
  spec.actions.forEach((a, i) => {
    if (a.type === 'creditCash') hasCash = true;
    lines.push(line(`actions[${i}].type`, '发什么', 'enum', optionLabel(ACTION_OPTIONS, a.type)));
    lines.push(...formulaLines(a.amount, spec).map((l) => ({ ...l, path: `actions[${i}].${l.path}` })));
  });
  return {
    key: 'reward', title: '发多少', lines,
    warn: hasCash ? '免打码现金发出即可提现 —— 没有打码要求,也不会没收。' : undefined,
  };
}

/**
 * 费率加成额度那一块(批 4b)。**单独成块,不塞进「发多少」** ——
 * 它发的不是钱,而运营最需要一眼看清的恰恰是这件事:这条活动今天不掏钱,
 * 今后按更高比例算、最多多掏这么多。混在金额里会被当成「发了一笔 $1000」。
 */
function boostBlock(spec: ReadbackSpec): ReadbackBlock | null {
  const lines: ReadbackLine[] = [];
  spec.actions.forEach((a, i) => {
    if (a.type !== 'grantRateBoost') return;
    lines.push(line(`actions[${i}].params.boostKind`, ACTION_PARAM_META.boostKind.label, 'enum',
      optionLabel(BOOST_KIND_OPTIONS, String(a.params.boostKind ?? '')),
      a.params.boostKind === 'referral' ? '加成给的是推广人(拿佣金的那个),不是被推荐人' : undefined));
    const meta = ACTION_PARAM_META.boostBps;
    lines.push(line(`actions[${i}].params.boostBps`, meta.label, 'percent',
      `${(Number(a.params.boostBps ?? 0) / 100).toFixed(2)}%`, meta.hint));
    // 止期**没配也要出这一行**:运营要知道它不是永久的(与预算那行同一条理由)。
    const days = a.params.boostDays;
    lines.push(line(`actions[${i}].params.boostDays`, ACTION_PARAM_META.boostDays.label, 'count',
      `${typeof days === 'number' && days > 0 ? days : DEFAULT_BOOST_DAYS} 天`,
      ACTION_PARAM_META.boostDays.hint));
  });
  return lines.length
    ? {
      key: 'boost', title: '费率加成额度',
      lines,
      warn: '这条活动今天不发钱 —— 它把这个玩家今后的比例调高,额外多给的钱累计到上面那个额度就结束。',
    }
    : null;
}

function wageringBlock(spec: ReadbackSpec): ReadbackBlock | null {
  const lines: ReadbackLine[] = [];
  spec.actions.forEach((a, i) => {
    if (a.type !== 'grantLockedBonus') return;
    for (const key of ['wageringMultiplier', 'wageringBasis', 'wageringScope', 'expiryDays', 'maxConvertCents'] as const) {
      const meta = ACTION_PARAM_META[key];
      const raw = a.params[key];
      // **null 要如实说出来**:`maxConvertCents: null` 是「不设上限」,而不是「没配」——
      // 显示成空白会让运营以为漏了一项,而它是一个已经生效的决定。
      const text = raw === null || raw === undefined
        ? (key === 'maxConvertCents' ? '不设上限' : '(未设置)')
        : meta.options ? optionLabel(meta.options, String(raw)) : `${String(raw)}${meta.suffix ?? ''}`;
      lines.push(line(`actions[${i}].params.${key}`, meta.label, raw === null ? 'text' : meta.kind, text, meta.hint));
    }
  });
  return lines.length ? { key: 'wagering', title: '打码要求', lines } : null;
}

/**
 * 报名那一行(2026-09-13 报名制)。**只在要求报名时出** —— 与总量闸同一条处理:
 * 绝大多数活动不配,恒出一行「不需要报名」会把回读撑长,而运营要核对的是非默认值。
 *
 * 放进「每人能领几次」这一块,是因为它回答的是**同一个问题:谁能拿到钱**。
 * 单开一块的话,运营要在两个地方各看一眼才知道「这条活动到底谁能领」。
 */
function optInLines(spec: ReadbackSpec): ReadbackLine[] {
  if (!spec.optIn) return [];
  return [line('optIn', '需要玩家自己参与', 'text', '是 —— 玩家要在活动页点「参与活动」',
    '没点过的玩家一分不发,而且只有参与之后发生的充值 / 投注才算;周期类活动要在本期开始前就报名。')];
}

/**
 * 人工审核回读。**与报名同一块**(都在回答「谁能拿到钱、怎么拿到」),
 * 并且**只在配了时才出行** —— 恒出一行「不需要审核」会把回读撑长。
 *
 * ⚠️ 这一行承重:它是运营在提交前唯一能看见「这条活动不会自动发钱」的地方。
 * 漏掉它的形态是运营以为配好了就会自动发,而钱全积在人工队列里。
 */
function reviewLines(spec: ReadbackSpec): ReadbackLine[] {
  if (!spec.review) return [];
  return spec.review.selfApply
    ? [line('review', '发放方式', 'text', '玩家自己申请 + 人工审核',
        '玩家要在活动页点「申请领取」,再由两名运营先后批准才发;7 天没人审的会作废,不顺延、不自动放行。')]
    : [line('review', '发放方式', 'text', '系统算名单 + 人工审核',
        '到了结算周期系统把名单和金额算好挂进「活动审核」页,由两名运营先后批准才发;7 天没人审的会作废,不顺延、不自动放行。')];
}

function limitsBlock(spec: ReadbackSpec): ReadbackBlock {
  const p = spec.limits.perUser;
  // 总量闸(批 3)。**只在配了的时候才出行** —— 与「发放时段」同一条处理:
  // 绝大多数活动不配,恒出三行「不限」会把回读撑长,而运营要核对的是那几个非默认值。
  const caps = capLines(spec);
  if (!p) {
    return {
      key: 'limits', title: '每人能领几次',
      lines: [...reviewLines(spec), ...optInLines(spec), line('limits.perUser', '每人限领', 'text', '不限次'), ...caps],
      warn: '没有限领次数 —— 满足条件就会反复发放,请确认这是你要的。',
    };
  }
  return {
    key: 'limits', title: '每人能领几次',
    lines: [
      ...reviewLines(spec),
      ...optInLines(spec),
      line('limits.perUser.max', '每人限领', 'count', `${p.max} 次`),
      line('limits.perUser.period', '限领周期', 'enum', optionLabel(LIMIT_PERIOD_OPTIONS, p.period ?? 'lifetime'),
        p.period && p.period !== 'lifetime' ? '按租户时区的自然日 / 自然周重置' : undefined),
      // **按谁算**(批 1)。**恒出这一行**,不是「配了才出」—— 它回答的是
      // 「同一个人能领几次」,而按账号与按身份对一条注册送体验金的差别是整条活动的成败。
      // 与总量闸那几行(配了才出)刻意不同:那些是上界,这个是**口径**,
      // 而口径写在别处、确认页不说,运营就只能凭记忆核对。
      line('limits.perUser.scope', SPEC_FIELD_META['limits.perUser.scope'].label, 'enum',
        optionLabel(LIMIT_SCOPE_OPTIONS, p.scope ?? 'account'),
        p.scope === 'identity'
          ? `「同一人」按这几条判:${identitySignalsOf(p as { scope?: 'identity'; identitySignals?: never }).map((x) => optionLabel(IDENTITY_SIGNAL_OPTIONS, x)).join(' / ')}(与风控页看到的是同一批关联账号)`
          : '一个账号算一个人;同一个人开的小号各自都能领一次'),
      ...caps,
    ],
  };
}

/** 总量闸那几行。标签与提示单源 `SPEC_FIELD_META`,这里一个字都不另写。 */
function capLines(spec: ReadbackSpec): ReadbackLine[] {
  const l = spec.limits;
  const out: ReadbackLine[] = [];
  const meta = (k: string) => SPEC_FIELD_META[k];
  if (l.dailyCapCents != null) {
    out.push(line('limits.dailyCapCents', meta('limits.dailyCapCents').label, 'money',
      // money 行的 value **只能是纯粹的分**(文件头那条:混进「不低于」三个字
      // 会让渲染层的 BigInt 转换当场抛异常)。
      l.dailyCapCents, meta('limits.dailyCapCents').hint));
  }
  if (l.perUserDailyCapCents != null) {
    out.push(line('limits.perUserDailyCapCents', meta('limits.perUserDailyCapCents').label, 'money',
      l.perUserDailyCapCents, meta('limits.perUserDailyCapCents').hint));
  }
  // **叠加只在「要叠」时出一行**:它是例外声明,默认那一档不值得每条活动都印一句。
  // ⚠️ 但它**必须出现在确认页上** —— 一条活动能不能与别的活动同时发,是运营点「确认」
  // 之前必须看见的资金参数(本文件头那条:漏一个 = 确认页上看不见的资金参数)。
  if (l.stackable === true) {
    out.push(line('limits.stackable', meta('limits.stackable').label, 'text',
      '可与其他活动叠加', meta('limits.stackable').hint));
  }
  if (l.total?.grants != null) {
    out.push(line('limits.total.grants', meta('limits.total.grants').label, 'count',
      `${l.total.grants} 笔`, meta('limits.total.grants').hint));
  }
  if (l.total?.users != null) {
    out.push(line('limits.total.users', meta('limits.total.users').label, 'count',
      `${l.total.users} 人`, meta('limits.total.users').hint));
  }
  return out;
}

/**
 * 起止只显示到天 —— 时分秒对运营核对活动没有意义,反而挤掉了他要看的东西。
 * 切日按**租户时区**、结束日 = 结束时刻减 1ms 那天(X21 §3.4,`windowDays` —— 与积木台底栏 / 右栏 / 设置弹窗同一个函数)。
 * 原来是截 ISO 串前 10 位 = 按 UTC 切日:UTC+8 电脑选「12/09 开始」显示成 12-08(X18 §4)。
 * 时刻写坏了(解析不出)→ 原样显示,不显示成「不限」(那会把一个错的值说成没配)。
 */
function windowBlock(spec: ReadbackSpec, tzOffsetMin: number): ReadbackBlock {
  const days = windowDays(spec.window, tzOffsetMin);
  const shown = (iso: string | null, d: string | null) => (!iso ? '不限' : d ?? iso);
  return {
    key: 'window', title: '活动起止',
    lines: [
      line('window.startsAt', '开始时间', 'text', shown(spec.window.startsAt, days.startDay), SPEC_FIELD_META['window.startsAt'].hint),
      line('window.endsAt', '结束时间', 'text', shown(spec.window.endsAt, days.endDay), SPEC_FIELD_META['window.endsAt'].hint),
      // 每日时段 / 星期(批 3)。**只在配了的时候才出这一行** —— 绝大多数活动没配,
      // 恒出一行「不限」会把回读撑长,而运营要核对的恰恰是那几个非默认值。
      ...(scheduleText(spec.window) ? [line(
        'window.daily', '发放时段', 'text', scheduleText(spec.window)!,
        '不在这个时段内触发的,这条活动不发 —— 按你站点的时区算',
      )] : []),
    ],
    warn: spec.window.endsAt ? undefined : '没有结束时间 —— 活动会一直发到你手动结束为止。',
  };
}

/**
 * 预算块的标题。**specConfirm 要把「活动总额度」插进同名块**(它不在 spec 里,
 * 单独追加)—— 两处各写一遍这五个字的形态是:改了其中一处,右栏渲出两个同名组
 * (2026-08-09 用户截图实证,当时就是字面量写了两份)。
 */
export const BUDGET_BLOCK_TITLE = '花多少钱有上限吗';

function budgetBlock(spec: ReadbackSpec): ReadbackBlock {
  const lines = [
    line('budgetRef.kind', '预算来源', 'enum', optionLabel(BUDGET_KIND_OPTIONS, spec.budgetRef.kind)),
    line('budgetRef.mode', '额度模式', 'enum', optionLabel(BUDGET_MODE_OPTIONS, spec.budgetRef.mode)),
  ];
  if (spec.budgetRef.campaignId) {
    lines.push(line('budgetRef.campaignId', '关联的旧活动', 'text', spec.budgetRef.campaignId));
  }
  return {
    key: 'budget', title: BUDGET_BLOCK_TITLE, lines,
    // 额度**数值**不在 spec 里(在 RewardBudget 行上),这里只说档。不写这句的话
    // 运营会以为「预算已经配好了」—— 而没配 = 停发,是另一个静默形态。
    warn: '具体额度在活动的预算设置里,不在这份配置里 —— 没配额度的活动一分都不会发。',
  };
}

function progressBlock(spec: ReadbackSpec): ReadbackBlock | null {
  if (!spec.progress) return null;
  const m = MECHANICS[spec.progress.kind as keyof typeof MECHANICS];
  const lines = [
    line('progress.kind', '玩法', 'enum', m?.label ?? spec.progress.kind, m?.summary),
    line('progress.target', '达标目标', 'count', `${spec.progress.target}${m?.unitLabel ?? ''}`),
  ];
  if (spec.progress.period) {
    lines.push(line('progress.period', '累计窗口', 'enum',
      { day: '按天', week: '按周', month: '按月' }[spec.progress.period] ?? spec.progress.period));
  }
  if (spec.progress.basis) {
    lines.push(line('progress.basis', '累计口径', 'enum', spec.progress.basis === 'amount' ? '按投注金额' : '按投注次数'));
  }
  return { key: 'progress', title: '进度玩法', lines };
}

/**
 * 出款条件(2026-09-11,积木台批 2)。**必须进回读** —— 它决定玩家能不能把钱提走,
 * 是这份配置里对玩家影响最直接的一段;漏掉的形态就是「确认页上看不见的资金参数」,
 * 而那正是 `test/specReadback.test.ts` 那条覆盖断言在防的事。
 */
function withdrawalBlock(spec: ReadbackSpec): ReadbackBlock | null {
  const w = spec.withdrawal;
  if (!w) return null;
  const lines: ReadbackLine[] = [];
  if (w.review) {
    lines.push(line('withdrawal.review.days', '人工稽核', 'count', `${w.review.days} 天内`,
      '这期间这个玩家的每笔提现都会进人工队列。不挡提现,只是要人看一眼'));
  }
  if (w.wagering) {
    lines.push(line('withdrawal.wagering.basis', '出款打码基数', 'enum',
      w.wagering.basis === 'DEPOSIT_PLUS_BONUS' ? '按触发它的那笔充值 + 奖励金额' : '按这笔奖励金额'));
    lines.push(line('withdrawal.wagering.multiplier', '出款打码倍数', 'count', `${w.wagering.multiplier} 倍`,
      '打不够就提不了。与奖金自己的打码是两回事:那个管「奖金能不能变成余额」,这个管「钱能不能提走」'));
  }
  if (w.timeLock) {
    lines.push(line('withdrawal.timeLock.hours', '提现时间锁', 'count', `${w.timeLock.hours} 小时`,
      '拿到奖励后这段时间内提不了现。期间可以正常游戏,余额不受影响'));
  }
  // 批 4。**没有参数也要有一行** —— 运营在确认页核对的是「这条活动会给玩家留下什么义务」,
  // 而不是「有哪些数字」。不出这一行的话,他按下保存时根本不知道自己加了一道提现闸。
  if (w.depositFirst) {
    lines.push(line('withdrawal.depositFirst', '先充一笔才能提', 'text', '要求',
      '没完成过充值就提不了现。送体验金、注册礼这类活动靠它防薅 —— 玩家真充了一笔就自动解除'));
  }
  return lines.length > 0 ? { key: 'withdrawal', title: '拿了之后怎么才能提走', lines } : null;
}

/**
 * 把一份活动配置翻成运营能逐条核对的人话块。
 *
 * 顺序是**按运营的关注顺序**排的:什么时候发 → 发给谁 → 发多少 → 打码 →
 * 领几次 → 起止 → 预算 → 进度玩法。不是按 DSL 的字段顺序 ——
 * 后者是给机器看的。
 *
 * `tzOffsetMin`(X21 §3.4):起止日按租户时区切(`useAdminTime().tzOffsetMin` / 服务端 `tenantTzOffsetMin`)。
 * 必填 —— 回读卡说的日子必须与积木台底栏、设置弹窗是同一天。
 */
export function readbackSpec(spec: ReadbackSpec, tzOffsetMin: number): ReadbackBlock[] {
  return [
    triggerBlock(spec),
    conditionsBlock(spec),
    rewardBlock(spec),
    boostBlock(spec),
    wageringBlock(spec),
    limitsBlock(spec),
    windowBlock(spec, tzOffsetMin),
    budgetBlock(spec),
    progressBlock(spec),
    withdrawalBlock(spec),
  ].filter((b): b is ReadbackBlock => b !== null);
}
