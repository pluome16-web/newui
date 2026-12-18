import { EVENT_TYPES, type EventType } from './eventTypes';

// 埋点查询面的**口径层**(PRD 2026-08-02-analytics-query)。
//
// ── 为什么口径要单独成一个无 IO 的模块 ──────────────────────────────────────
// 这个页面唯一的正确性风险不是崩,是**数字看起来正常但含义不对** —— 而那种错
// 没有任何东西会报警。项目记过同类两次:亏损返现的周期键(#219)、上游目录的
// 判定口径(②ˣ)。两次的修法都是同一条:**把口径抽进纯模块,断言写在行为上**,
// 而不是让它散在 SQL 里靠 grep 守。
//
// **偏离 PRD §5 一处并说明**:PRD 写的是 `analyticsQuery.ts` + `eventLabels.ts` 两个文件。
// 实现时把标签并进本文件 —— 标签也是口径的一部分(「这一型对运营叫什么」),
// 拆成两处就多了一处要同步的地方,而这份 PRD 通篇在防的正是"同一件事两处各写一份"。

// ── 时间窗 ────────────────────────────────────────────────────────────────
/** 事件原始行的保留期。超期被压成日聚合后删除,所以本页看不到更早的。 */
export const MAX_WINDOW_DAYS = 90;
/** 首屏默认窗(2026-08-02 产品定)。数据少的时候 30 天的曲线全是平的。 */
export const DEFAULT_WINDOW_DAYS = 7;
/** 漏斗队列上限。超了**拒绝而不是硬算** —— 转圈几十秒比一句"请缩小时间窗"糟得多。 */
export const MAX_COHORT = 50_000;

export interface WindowCheck { ok: true; days: number }
export type WindowResult = WindowCheck | { ok: false; reason: string };

/**
 * 校验时间窗。**后端必须再校验一次** —— 前端的下拉只给 7/30/90,
 * 但接口是公开的,直接传 365 就绕过去了(前端限制不是限制)。
 */
export function checkWindow(days: unknown): WindowResult {
  if (typeof days !== 'number' || !Number.isFinite(days)) return { ok: false, reason: '时间窗必须是数字' };
  const d = Math.floor(days);
  if (d < 1) return { ok: false, reason: '时间窗至少 1 天' };
  if (d > MAX_WINDOW_DAYS) return { ok: false, reason: `最多只能看最近 ${MAX_WINDOW_DAYS} 天(更早的原始行已被压成日聚合)` };
  return { ok: true, days: d };
}

// ── 日界(口径②)────────────────────────────────────────────────────────────
/**
 * 把一个时刻归到**租户时区**的哪一天(返回 `YYYY-MM-DD`)。
 *
 * 不能直接用 UTC 日:租户默认 UTC+8,北京时间凌晨 1 点的事件按 UTC 算是**前一天** ——
 * 于是"每日活跃"的曲线会整体左移,而且**不会报错**,只会让人觉得某天特别高。
 * 这与 #219(周期键锚在"此刻"而不是日历边界)是同一类错的两种长相。
 */
export function dayKeyInTz(at: Date, tzOffsetMin: number): string {
  const shifted = new Date(at.getTime() + tzOffsetMin * 60_000);
  return shifted.toISOString().slice(0, 10);
}

/** 生成窗口内的连续日期键(含首尾)。**缺数据的那天要补 0 而不是消失** —— 断掉的曲线看着像没这天。 */
export function dayKeysInWindow(now: Date, days: number, tzOffsetMin: number): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    out.push(dayKeyInTz(new Date(now.getTime() - i * 86_400_000), tzOffsetMin));
  }
  return out;
}

// ── 漏斗(口径③⑪)──────────────────────────────────────────────────────────

/**
 * **下注的三个来源**。自研发 `bet.settled`,PP 与 cryptogame 只发 `bet.placed`/`round.settled`。
 *
 * 只看 `bet.settled` 的后果不是"少一点数",是**只玩三方的玩家会整批堆在"首次下注"这步
 * 显示为流失**,而他们其实一直在下注 —— 运营会据此得出完全相反的结论。
 *
 * ⚠️ **新增任何下注来源,必须回来改这里**(数同类)。`test/analyticsSpec.test.ts`
 * 用「注册表里所有名字带 bet/round 的型都在这张表里」钉住,漏了会红。
 */
export const BET_EVENT_TYPES = ['bet.settled', 'bet.placed', 'round.settled'] as const;

export type FunnelStepKey = 'registered' | 'loggedIn' | 'launchedGame' | 'deposited' | 'placedBet' | 'returned7d';

export interface FunnelStepSpec {
  key: FunnelStepKey;
  label: string;
  /** 达成判据:这些事件型任一发生过即算(空 = 特殊判据,见 `returned7d`)。 */
  types: readonly EventType[];
  /** 说明,直接显示在界面上 —— 口径不写出来,运营就会按自己的理解读数。 */
  note?: string;
  /** 需要的观察期(天)。>0 的步只统计**注册满这么久**的队列(口径⑪)。 */
  maturityDays?: number;
}

export const FUNNEL_STEPS: readonly FunnelStepSpec[] = [
  {
    key: 'registered', label: '注册', types: ['user.registered'],
    note: '统计口径自 2026-08-02 起 —— 更早注册的玩家没有注册事件,不进本漏斗',
  },
  {
    key: 'loggedIn', label: '注册后再登录', types: ['user.login'],
    // ⚠️ 这些 note **会原样渲染进 antd**,而 antd 不解析 markdown ——
    // 写 `**强调**` 会在页面上显示成字面星号(2026-08-02 实机第四次栽在这上面)。
    // 既有的 markdown 守卫按目录扫 `src/app/admin`,扫不到 lib 里的展示文案,
    // 所以 `test/analyticsSpec.test.ts` 单独钉住这几个字段。
    note: '注册时会自动建会话但不发登录事件,所以这一步统计的是"离开之后又回来过"',
  },
  { key: 'launchedGame', label: '打开过游戏', types: ['game.launched'] },
  {
    key: 'deposited', label: '充值到账', types: ['deposit.credited'],
    note: '用「到账」不用「发起」:发起没有埋点,而且到账才是钱。到账有滞后,新注册的人可能还在路上',
  },
  {
    key: 'placedBet', label: '下过注', types: BET_EVENT_TYPES,
    note: '自研与三方都算(三方只发整局结算,不发逐注)',
  },
  {
    key: 'returned7d', label: '7 日回访(任一行为)', types: [],
    maturityDays: 7,
    // 口径⑩:报表页的「D7 留存」要求**有下注**,本页只要有任一事件 —— 本页的数一定 ≥ 那个。
    // 两个数字必然不同,不写出来运营就得自己猜哪个对。
    note: '注册满 24 小时之后、7 天之内有任一行为。与报表页「D7 留存」口径不同:那个要求有下注,这里登录/浏览也算。仅统计注册满 7 天的玩家',
  },
] as const;

/**
 * 回访窗口的精确边界:`(注册时刻 + 24h, 注册时刻 + 7天]`。
 *
 * **为什么要排除头 24 小时**:注册完5分钟内的登录不是"回访",是同一次访问的延续。
 * 不排除的话这一步会虚高到接近 100%,而那个数字什么也说明不了。
 * 写成常量而不是散在 SQL 里,是因为它是**口径**:改它等于改这个指标的含义。
 */
export const RETURN_WINDOW = { fromMs: 24 * 3_600_000, toMs: 7 * 86_400_000 } as const;

export interface Maturity<T> { mature: T[]; immatureCount: number }

/**
 * 按观察期切出「已成熟」的队列。
 *
 * **这是本模块最容易被省掉、省掉之后错得最隐蔽的一件事。**
 * 第 6 步要看"注册后 7 天内有没有回来",而默认时间窗恰好也是 7 天 ——
 * 不切的话这批人几乎全都还没到期,回访率会被稀释成一个**假的低值**,
 * 读出来像"玩家都不回来",而真相只是"还没到时候"。
 * 既有的跨租户运营质量报表早就有这个概念(`platformReports.ts` 的 `maturedCut`),这里同源。
 *
 * 返回未成熟人数而不是悄悄丢掉 —— **界面必须把它显示出来**,否则分母变小了没人知道。
 */
export function splitByMaturity<T extends { registeredAt: Date }>(
  cohort: T[], now: Date, maturityDays: number,
): Maturity<T> {
  if (maturityDays <= 0) return { mature: cohort, immatureCount: 0 };
  const cut = now.getTime() - maturityDays * 86_400_000;
  const mature = cohort.filter((c) => c.registeredAt.getTime() <= cut);
  return { mature, immatureCount: cohort.length - mature.length };
}

// ── 事件型的中文名(口径⑥)────────────────────────────────────────────────
//
// **不是"给已知的几型配个名字",是"注册表里每一型都必须有名字"**。
// 守卫钉住这个方向:新增事件型却忘了配名字会**红**,而不是界面上冒出一个原始 type。
// (注册表里的 `description` 是给开发看的整句解释,太长,不能直接当标签。)
const LABELS: Record<EventType, string> = {
  'bet.settled': '下注结算(自研)',
  'deposit.credited': '充值到账',
  'vip.levelup': 'VIP 升级',
  'bonus.granted': '发放奖金',
  'bonus.resolved': '奖金结束',
  'rebate.settled': '返水计提',
  'reward.granted': '发放奖励',
  'vip.reward.granted': 'VIP 礼金',
  'reward.budget.blocked': '预算拦截',
  'promo.exec.anomaly': '活动执行异常',
  'promo.identity.blocked': '按身份限领拦截',
  'reversal.anomaly': '冲正异常',
  'bet.placed': '下注(三方)',
  'round.settled': '整局结算(三方)',
  'lottery.settled': '彩票开奖',
  'user.login': '登录',
  'game.launched': '打开游戏',
  'game.launch_failed': '打开游戏失败',
  'withdraw.requested': '提交提现',
  'deposit.initiated': '发起充值',
  'page.viewed': '浏览页面',
  'session.heartbeat': '在线心跳',
  'user.registered': '注册',
  'wallet.bound': '绑定收款地址',
  'user.logout': '登出',
  'password.reset.requested': '申请找回密码',
  'password.reset.completed': '完成密码重置',
  'withdraw.resolved': '提现结果',
};

/** 事件型的中文名。缺配时**退回原始 type 而不是空字符串** —— 空白让人以为界面坏了。 */
export function eventLabel(type: string): string {
  return (LABELS as Record<string, string | undefined>)[type] ?? type;
}

/** 筛选下拉的选项:**从注册表派生**,不手抄。新增一型,下拉自动多一项。 */
export function eventTypeOptions(): Array<{ value: EventType; label: string }> {
  return (Object.keys(EVENT_TYPES) as EventType[])
    .map((t) => ({ value: t, label: eventLabel(t) }));
}

/**
 * **不算「行为轨迹」的型,连同理由**(2026-09-02 盘点 #6)。
 *
 * ── 为什么是排除表而不是清单 ──────────────────────────────────────────────
 * 这里原来是一张**手抄的 8 型清单**,而 `password.reset.requested` /
 * `password.reset.completed` 是后加的型 —— 加的时候没人回来改它。
 * 后果:运营查一个疑似被盗的账号,默认的行为流里**看不到密码重置**,
 * 而那恰恰是最需要看这条流的场景。清单里 `withdraw.requested` 这类资金相关的型
 * **在**,所以「资金事件另有报表页」也解释不了为什么排除密码重置 —— 就是漏了。
 *
 * 改成「派生 + 排除表」之后,新增一型只有两条路:自动算进行为轨迹,
 * 或者进这张表并写明为什么。**第三条路(什么都不做然后漏掉)不存在了。**
 * 同一个套路见 `trackPaths.ts` 的「有意不埋豁免表」,那张表就是这么钉住的。
 */
export const NON_BEHAVIOR_TYPES: Readonly<Record<string, string>> = {
  'reward.budget.blocked': '运维异常信号,不是玩家做的事 —— 它属于告警面',
  'promo.exec.anomaly': '同上,活动执行器的自检信号',
  // ⚠️ 这一条与上面两条**理由不同**:它记的**确实是玩家做的事的结果**(他领不到)。
  // 排除它是因为**行为轨迹是按人看的一条时间线**,而这条记录真正的信息在
  // 「他有几个关联账号、那几个号已经领了几笔」——那是一次判定的依据,不是一个动作。
  // 运营要它的时候是在查「这个人为什么领不到」,那条路走的是埋点查询面的按型筛选
  // (`promo.identity.blocked` 在下拉里),而不是翻他的行为流。
  'promo.identity.blocked': '它是一次判定的留痕(关联了几个号、已领几笔),不是玩家做的一个动作;查它走按型筛选',
  'reversal.anomaly': '同上,冲正共用件的自检信号 —— 它记的是「哪一样没撤成」,不是玩家做的事',
  'bet.settled': '下注结算是资金事实,游戏注单页与账本各有专门口径,行为流里重复列只会把它淹掉',
  'bet.placed': '三方逐注下注,量最大的资金事实之一;要看下注去游戏注单页',
  'round.settled': '三方整局结算,同样是资金事实,游戏注单页有完整的局与派彩',
  'lottery.settled': '六合彩开奖是租户级事件、没有 userId,放进"某个玩家的行为流"根本对不上人',
  'deposit.credited': '充值到账走充值订单页,那里有金额、链、确认数,行为流给不出这些',
  'deposit.initiated': '发起充值只是意图,真正该看的是到账;两条都列会让人误以为发起了就是充了',
  'bonus.granted': '发奖金看奖金发放记录页,那里有打码进度与状态,行为流只有一行时间',
  'bonus.resolved': '奖金结束同上,状态流转在奖金页看得清楚得多',
  'rebate.settled': '返水计提玩家自己在「返水明细」页看,后台看返佣/返水报表',
  'reward.granted': '发放奖励看奖励发放记录,行为流列不出发的是什么、发了多少',
  'vip.reward.granted': 'VIP 礼金在 VIP 页与礼金记录里,带打码状态',
  'vip.levelup': 'VIP 升级看用户档案上的当前等级,那是实时值;行为流里只是一个历史点',
};

/**
 * **默认在行为轨迹里显示的型**。派生自注册表,减去上面那张排除表。
 * 明细流的默认筛选与玩家 360 的时间线**共用这一份** —— 两处各写一遍的话,
 * 「哪些型算行为」就有两个答案,而它们只会越离越远(实撞:时间线根本不筛,
 * 明细流筛一张漏了两型的手抄清单)。
 */
export const BEHAVIOR_TYPES: readonly EventType[] = (Object.keys(EVENT_TYPES) as EventType[])
  .filter((t) => !(t in NON_BEHAVIOR_TYPES));

/**
 * **噪音型:算行为,但默认不显示**(2026-09-02 盘点 #2)。
 *
 * 心跳每 5 分钟一条,占整张事件表的 61%。实测玩家 360 时间线最近 50 条里:
 * 有一个玩家 **100%** 是心跳/浏览,另外几个 97% / 86% / 70%。
 * 运营点开时间线是为了回答「这个人到底干了什么」,看到的是 50 行「在线心跳」——
 * 而且**玩家越活跃,占比越高**,也就是说这个功能对它唯一的目标人群失效了。
 *
 * 心跳的信息量已经被「行为概览」的「在线时长分布」完整表达(在线时长 = 心跳数 × 5 分钟),
 * 时间线里逐条列它是纯噪音。所以默认排除,界面上给一个开关放它回来。
 * **不是删掉**:它仍在下拉里、仍可筛、仍算在线时长。
 */
export const NOISY_TYPES: readonly EventType[] = ['session.heartbeat'];

/** 时间线/明细流的**默认**型清单 = 行为型 − 噪音型。 */
export const DEFAULT_BEHAVIOR_TYPES: readonly EventType[] =
  BEHAVIOR_TYPES.filter((t) => !NOISY_TYPES.includes(t));

/**
 * 注册事件的一行摘要,分三档(返佣盘点 #13)。原来只分「经邀请码 / 直接注册」,而 `referredVia`
 * 正是 ADR-33 要求的「来源回落有没有真的在跑」的唯一信号 —— 写进了事件却没有任何界面读它。
 * 2026-08-05 之前的事件没有 `referredVia`,那时还没有回落机制,有上级一律是经邀请码。
 */
export function registeredLabel(payload: Record<string, unknown>): string {
  if (payload.referred !== true) return '直接注册';
  return payload.referredVia === 'lastTouch' ? '经推广来源回落注册' : '经邀请码注册';
}
