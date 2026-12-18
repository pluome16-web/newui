/**
 * 游戏供应商**未实现动词**(收到即拒)的口径层(纯函数、无 IO、无 `server-only`,单测直接喂数据跑)。
 *
 * 供应商接入面 task-09(2026-09-04,盘点 `audit-2026-09-03-三方游戏` #5)。
 *
 * ── 这一层为什么存在 ──────────────────────────────────────────────────────
 * EliteHubz 对接时承诺的是「未实现动词收到即拒 **+ 告警**」,而那个「告警」**只是一行 `console.log`** ——
 * 不进 `opsAlert`、不进 `SystemState`、任何页面都不显示,Fly 上日志还不留。对方哪天开始用
 * `Adjust` / `Reserve` / `PromoWin` / `refund`,**零信号**,直到玩家投诉。
 * 另一家更糟:cryptogame 的未知动词分支**连 `console.log` 都没有**,直接静默返回错误码。
 *
 * 这与本项目已登记的教训同形 —— `promoSweepExecutor.failed` 的字段注释原文就写着
 * 「必须有人看」,而没有任何东西在看。**知识写在注释里等于没写**(纪律 ②)。
 *
 * ── 「未实现动词」是什么,不是什么 ────────────────────────────────────────
 * **是**:对方打过来一个我方**没有实现**的能力(未知 action / 明确不做的动词 / 明确不收的 Type)。
 *   它的含义是「接入面缺一块」,处置是**补能力或与对方确认口径**。
 * **不是**:验签失败 / IP 不在白名单 / 未配置 / 参数错 / 余额不足 / 超限。那些是**鉴权与业务拒绝**,
 *   每一条都有自己的处置路径,混进这个计数会让这一行说谎 —— 而「一行会说谎的信号」比没有信号更糟
 *   (运营照它去补能力,实际是对方签名密钥配错了)。
 *
 * ⚠️ **本层不实现任何被拒的动词**(退款 / 预留 / PromoWin / 批量回调仍然拒,那是盘点 #1,另行排期)。
 * 这一单只做一件事:**让「被拒了」这件事有人看得见**。
 *
 * ── 「正常的不许黄」(本项目实撞过,别复发)──────────────────────────────
 * 计数为 0 是**常态**(对方规规矩矩只用已实现的能力)。按「有过记录」标黄的话,历史上出现过一次
 * 就永远黄着,而一页里只要有一行永远黄的,整页就没人看了 —— 真信号被埋在里面。
 * 所以判据是**时间窗**:只有「近 `UNSUPPORTED_WINDOW_MS` 内真的收到过」才黄,窗口滑过去就自己变回绿。
 * 历史累计不丢(还在 `total` 里),只是不再拿它标黄。
 *
 * ── 标签文案的规矩(2026-08-06 实撞)────────────────────────────────────
 * 服务卡的四态标签(运行中 / 延迟 / 停止 / 未启用)是给**常驻进程的心跳**写的。套到这一行上,
 * `warn` 会显示成「延迟」—— 而这一行的 `warn` 是「对方在用我方没实现的能力」,跟「延迟」毫无关系。
 * 所以这一行**自带标签**(`UnsupportedVerdict.label`,页面优先渲它),并且**说明列以标签那个词开头**
 *(守卫钉),运营才能把颜色、标签、原因连成一句话。
 */

import type { CronStatus } from './cronSpec';
import {
  applySignalCount, parseSignalCountState, windowedSignalVerdict, EMPTY_SIGNAL_COUNT,
  type SignalCountState,
} from './providerSignalSpec';

// ── 每家一行的登记表 ────────────────────────────────────────────────────────

export interface UnsupportedSink {
  /**
   * 这一家钱包回调路由的文件路径。守卫按它**逐家**钉「拒收分支真的经过记录点」——
   * 与 `crossTenantSweeps.ts` 的 `file`/`symbol` 同一先例(守卫同时断言路径真实存在,
   * 改名后豁免不会静默扩大)。
   *
   * 为什么要登记而不是按 provider 键拼路径:目录名与供应商键**未必一致**
   *(已退役的直连 PP 就是这样:键 `pragmatic`、目录 `pp`),按约定拼的话下一家换个目录名守卫就静默扫空。
   */
  routeFile: string;
  /** 这一家的「未实现动词」长什么样 —— 一句人话,给下一个人看,也进不了登记就说明没想清楚。 */
  shape: string;
}

/**
 * 每家钱包回调面各一行。键是供应商键(与 `PROVIDER_CAPS` / `PROVIDER_PROBES` 同一命名空间),
 * 守卫从 `providerGames.ts` 的 `*_PROVIDER` 常量**动态枚举、逐个 `for` 断言**(不用 `some`:
 * 合并成「至少有一家接了」的话,删掉其中一家照样绿 —— 纪律 ②⁷)。
 *
 * 键以字面量写、**零 import 供应商常量**:与 `providerProbeSpec` / `providerCapabilities` 同一先例,
 * `providerGames.ts` 是 server-only,引进来这份就不再是纯模块、本文件的单测会 import 即中止。
 */
export const UNSUPPORTED_SINKS: Record<string, UnsupportedSink> = {
  cryptogame: {
    routeFile: 'src/app/api/integrations/cryptogame/wallet/[action]/route.ts',
    shape: '未知 action(路由 default 分支,回 CgError.BAD_PARAMS)',
  },
  elitehubz: {
    routeFile: 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts',
    // 2026-09-06(T10):`refreshtoken` 实现之后,**这一家已经没有「明确不做的 action」了** ——
    // 这句话因此从「未知 / 仍不做的 action」收窄成「未知 action」。剩下的拒收全部编码在 `Type` 里,
    // 只看 action 名单的人会以为已经全收,所以那一串 Type 一个都不能省。
    shape: '未知 action(路由 default 分支;五个真金动词已全部实现,没有「明确不做」的 action 了)'
      + '+ 领域层不收的 Type(deduct≠1 / win∉{2,3} / complete∉{5,6} / refund 的 11 Release reserve 与文档之外的未知子类型 / wallet∉{15,16} / promowin≠14),'
      + '两者都回 906 UnsupportedAction;批量回调五个两段地址(batch 下的 deduct / win / promowin / refund / complete)'
      + '经兜底入口原样落进单段入口的 default,计数键是 batch/<动词>',
  },
};

// ── 计数状态(存 `SystemState[<provider>:unsupported]`)─────────────────────────

/** 计数在 `SystemState` 里的键。与拨测的 `<provider>:health` 同一形状。 */
export function unsupportedStateKey(provider: string): string {
  return `${provider}:unsupported`;
}

/**
 * 计数状态。**形状与累加实现在中性模块 `providerSignalSpec`**(2026-09-15 T01 · D-258 ⑥:
 * 「未实现动词」「回调被拒」「契约偏离」三类共用一份),这里只是按本类的名字导出。
 * `byVerb` 的键是 `verbLabel`。
 */
export type UnsupportedState = SignalCountState;

export const EMPTY_UNSUPPORTED: UnsupportedState = EMPTY_SIGNAL_COUNT;

/**
 * 动词的身份。EliteHubz 把「能力」编码在 `Type` 字段里(deduct 的 Type=10 是 Reserve、
 * Type=7 是 Gift),只按 action 计数的话三种完全不同的能力会被并成一条 `deduct` ——
 * 而运营要回答的问题恰恰是「对方在用哪个能力」。
 *
 * **聚合商还要带上是哪家游戏商发来的**(`@<厂商码>`,2026-10-07 PO 定「用预留金方式的游戏商先下架」):
 * 下架的粒度是游戏商,而这个计数是唯一能回答「哪家在用」的地方 —— 文档不写、游戏列表也没有这一项。
 * 只认对方回调里的 `ProviderCode`(文档必填),**不从游戏码前缀去猜**:猜出来的厂商码一旦不对,
 * 运营会去下架一家没出事的游戏商。拿不到 / 认不出就不带,退回原来的 `action#Type`。
 */
export function verbLabel(action: string, type?: number | null, vendor?: unknown): string {
  const a = (action || '?').toLowerCase();
  const base = type === undefined || type === null || Number.isNaN(type) ? a : `${a}#${type}`;
  const v = vendorTag(vendor);
  return v ? `${base}@${v}` : base;
}

/**
 * 厂商码 → 计数键里那一段。**它来自对方请求体**,会进 `SystemState` 的 JSON 键、告警的节流锚与页面文案,
 * 所以只收短的字母数字串(EliteHubz 实测形如 `PRGM` / `EVOG` / `DG`);别的一律当没给。
 * 记录点在验签之后,这里再收一道是为了让计数键的集合有界 —— 对方哪天传来一串奇怪的值,也只是不带厂商。
 */
export function vendorTag(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  return /^[A-Za-z0-9_-]{1,24}$/.test(t) ? t : null;
}

/** 游戏码 → 告警正文里那一句。同样来自对方请求体:只收短的标识串,别的不写。 */
export function gameTag(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(t) ? t : null;
}

/**
 * EliteHubz 那几个被拒 Type 的人话名(对方文档附录「Transaction Type」+ 第 2.5 / 2.7 节)。
 * 只写「我方不收」的那几个 —— 收了的不会出现在这个计数里。
 */
const TYPE_NAMES: Record<string, string> = {
  'deduct#7': 'Gift 赠送扣款',
  'deduct#10': 'Reserve 预留金',
  'deduct#12': 'ReserveBet 预留金下注',
  'refund#11': 'Release reserve 释放预留金',
};

/** 预留金那一族(PO 2026-10-07:用它的游戏商先下架)。告警正文据此给出下架指引。 */
const RESERVE_FAMILY = new Set(['deduct#10', 'deduct#12', 'refund#11']);

function splitVerb(key: string): { base: string; vendor: string | null } {
  const i = key.lastIndexOf('@');
  return i > 0 ? { base: key.slice(0, i), vendor: key.slice(i + 1) || null } : { base: key, vendor: null };
}

/**
 * 计数键 → 服务状况页上的人话。`deduct#10@EVOG` → `deduct#10(Reserve 预留金)· 游戏商 EVOG`。
 * 原始键留在前面:运营拿去和对方核对时说的是对方文档里的那个号。
 */
export function unsupportedKeyLabel(key: string): string {
  const { base, vendor } = splitVerb(key);
  const name = TYPE_NAMES[base];
  return `${base}${name ? `(${name})` : ''}${vendor ? `· 游戏商 ${vendor}` : ''}`;
}

/**
 * 收到一次未实现动词之后的新状态(纯函数)。
 * `total` 与 `byVerb` 只增不减 —— 清零的只有「最近一次在什么时候」带来的黄灯。
 */
export function applyUnsupported(prev: UnsupportedState | null, verb: string, now: Date): UnsupportedState {
  return applySignalCount(prev, verb, now);
}

/** 从 `SystemState.value` 读回;读不出来 = 从来没收到过(不是「坏了」)。 */
export function parseUnsupportedState(value: string | null | undefined): UnsupportedState | null {
  return parseSignalCountState(value);
}

// ── 服务状况页那一行 ────────────────────────────────────────────────────────

/** 服务状况页上这一行的 `key`。**一行,不是每家一行** —— 各家各一行的话,常态下每行都在说「没收到」,纯噪音。 */
export const UNSUPPORTED_SERVICE_KEY = 'providerUnsupported';

/**
 * 多久之内收到过才标黄。24h —— 与同一页「EliteHubz 游戏启动通道」那一行的窗口同档,
 * 运营看两行时用的是同一个时间尺度。窗口滑过去自己变回绿(见文件头「正常的不许黄」)。
 */
export const UNSUPPORTED_WINDOW_MS = 24 * 3_600_000;

/** 这一行自带的标签词。**说明列必须以这个词开头**(守卫钉),标签与原因才连得起来。 */
export const UNSUPPORTED_LABEL = {
  none: '未收到',
  hit: '收到未实现动词',
} as const;

export interface UnsupportedRowInput {
  /** 每家读回来的状态(键是供应商键;值 null = 那家从来没收到过)。 */
  byProvider: Record<string, UnsupportedState | null>;
  now: number;
}

export interface UnsupportedVerdict {
  status: CronStatus;
  label: string;
  detail: string;
}

/**
 * 服务状况页「游戏方未实现动词」那一行怎么说。
 *
 * 两态,**没有第三态**:近 24h 收到过 → 黄;没收到过 → 绿。
 * 「从来没收到过」与「收到过但都在 24h 之前」都是绿的,但说明列要分得开 ——
 * 前者是「一直很规矩」,后者是「昨天出过事、已经过去了」,运营的下一步动作不同。
 * 窗口判定与句式骨架在中性模块(`windowedSignalVerdict`,三类共用);这里只给本类的词。
 * ⚠️ 说明列是纯文本进 antd `<Text>`,**不许写 markdown 星号** —— 会原样显示成字面 `**`。
 */
export function unsupportedVerdict(input: UnsupportedRowInput): UnsupportedVerdict {
  // 计数里有没有预留金一族 —— 有的话处置已有定论(PO 2026-10-07:先下架),页面要与告警正文说同一句话;
  // 只在告警里改、页面还写「与对方确认」的话,两处给运营的指引互相打架(2026-10-07 实机看到)。
  // **这里不判时间窗**:窗口只许在中性模块判一次(`windowedSignalVerdict`,守卫钉着),而这句话只在
  // 那边判成「近窗口内收到过」时才会被用上;说明列列出的本来就是全部计数,这句处置与列出来的东西对得上。
  const reserveSeen = Object.values(input.byProvider).some((s) => s
    && Object.keys(s.byVerb).some((k) => RESERVE_FAMILY.has(splitVerb(k).base)));
  return windowedSignalVerdict({
    byProvider: input.byProvider,
    now: input.now,
    windowMs: UNSUPPORTED_WINDOW_MS,
    labels: UNSUPPORTED_LABEL,
    keyLabel: unsupportedKeyLabel,
    hitTail: '对方在用我方没有实现的能力,这些回调一律被拒(不会静默当成功、一分钱没动),但对方那边的流程走不完;'
      + (reserveSeen
        ? '其中预留金那几种(Reserve / ReserveBet / Release reserve)我方不做,用它的游戏商先下架 —— 「游戏管理 → 游戏上架」按厂商筛选后批量下架;其余的请与对方确认口径'
        : '请与对方确认口径,或把该能力排进接入计划'),
    neverText: '各家游戏方都没有打来过我方未实现的动词 —— 对方只在用已实现的能力',
  });
}

// ── 告警(走 opsAlert 现成的节流,不自己写第二套)──────────────────────────────

/**
 * 告警的节流锚。**按「供应商 + 动词」定 key**:
 * · 全站一个 key —— 对方同时打两种未实现动词,第二种被第一种的节流吃掉,永远看不见;
 * · 每次一个新 key —— 对方批量刷同一个动词时,节流形同虚设,告警通道被刷爆(任务单点名的风险)。
 * 「同一家的同一个动词」正是**同一件事**,重复提醒按 `opsAlert` 的 warn 档 6 小时一次,那是现成的。
 */
export function unsupportedAlertKey(provider: string, verb: string): string {
  return `provider.unsupported.${provider}.${verb}`;
}

export function unsupportedAlertTitle(provider: string, verb: string): string {
  return `${provider} 打来未实现动词 ${verb}`;
}

export function unsupportedAlertDetail(provider: string, verb: string, state: UnsupportedState, gameCode?: unknown): string {
  const { base, vendor } = splitVerb(verb);
  const game = gameTag(gameCode);
  const where = [vendor ? `游戏商 ${vendor}` : null, game ? `游戏 ${game}` : null].filter(Boolean).join('、');
  // 预留金一族已有定论(PO 2026-10-07:不做预留金方式,用它的游戏商先下架),处置不再是「与对方确认」。
  const action = RESERVE_FAMILY.has(base)
    ? `处置:我方不做预留金方式(PO 2026-10-07 定),用它的游戏商先下架 —— 后台「游戏管理 → 游戏上架」按厂商筛出${vendor ? ` ${vendor} ` : '这家'}的游戏后批量下架;不下架的话,玩家在这家每一注都会失败。`
    : `处置:与对方确认这个能力是不是真要用;要用就得排进接入计划 —— 在那之前对方的这条流程走不完。`;
  return `游戏方 ${provider} 调用了我方没有实现的能力「${unsupportedKeyLabel(verb)}」,已按对方码表拒绝(没有静默当成功,账本一分钱没动)。`
    + (where ? `这一次来自${where}。` : '')
    + `该动词累计 ${state.byVerb[verb] ?? 1} 次,这一家累计 ${state.total} 次。`
    + action
    + `详情见后台「服务状况」页的「游戏方未实现动词」那一行。`;
}
