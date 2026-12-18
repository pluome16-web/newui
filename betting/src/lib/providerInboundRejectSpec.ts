/**
 * 游戏供应商**入站回调被拒**(签名错 / 时间戳超窗 / IP 不在白名单 / 未配置 / 非 JSON …)的口径层
 * (纯函数、无 IO、无 `server-only`,单测直接喂数据跑)。
 *
 * 2026-09-15,战役「三方游戏修复」T01 · 盘点 `audit-2026-09-15-三方游戏` #14(C-24 外部故障无信号,第二次)。
 *
 * ── 这一层为什么存在 ──────────────────────────────────────────────────────
 * 两家钱包回调路由在**进入业务之前**的拒绝分支,此前只打一行 `console.log`(Fly 上日志不留)。
 * 对方回调主机时钟一偏、回调出口 IP 一换,**全部下注回调被拒**,玩家点了没反应,唯一信号是玩家投诉 ——
 * 我方的时钟偏差量测只量**出站**请求,量不到对方回调主机。
 * 09-05 补「未实现动词」计数时只数了 default 分支,同一个路由里的这些拒绝分支没数到(盘点 #14 归因 R-06)。
 *
 * ── 与「未实现动词」是两件事,别合并成一行 ───────────────────────────────
 * · 未实现动词 = 对方**已通过鉴权**、在用我方没实现的能力 → 处置是对口径 / 排进接入计划;
 * · 入站被拒 = 对方**没进得了门**(鉴权 / 通道层)→ 处置是核时钟、白名单、密钥、部署开关。
 * 混进同一行的话,运营照一行去补能力,实际是对方时钟偏了 —— 「一行会说谎的信号比没有信号更糟」。
 *
 * ── 与既有件共用什么、刻意不同什么(合入清单第 6 条)────────────────────────
 * · **共用**:计数的形状与累加 —— 直接用 `providerUnsupportedSpec` 的 `applyUnsupported` /
 *   `parseUnsupportedState`(同一份实现,只是计数键从「动词」换成「拒绝原因」);告警出口与节流
 *   (`opsAlert.fireAlert`,warn 档 6 小时一次);24 小时窗口标黄、窗口滑过自己变绿。
 * · **刻意不同**:计数键(拒绝原因)· 标签词 · 处置文案 · 只在**平台**服务状况页出一行
 *   (被拒时还认不出是哪个玩家,也就说不出是哪个租户 —— 这件事整个是平台级的)。
 * · **收敛条件**:第三类「按原因计数 + 节流告警 + 一行」出现时,把计数形状从 `providerUnsupportedSpec`
 *   提成中性模块,两份都改引它。现在只有两处,提前抽是造没人用的设施。
 */

import type { CronStatus } from './cronSpec';
import {
  applySignalCount, parseSignalCountState, windowedSignalVerdict, type SignalCountState,
} from './providerSignalSpec';

// ── 拒绝原因 ────────────────────────────────────────────────────────────────

export type InboundRejectReason =
  | 'not_available'
  | 'not_configured'
  | 'ip_forbidden'
  | 'sign_header_missing'
  | 'timestamp_out_of_window'
  | 'signature_invalid'
  | 'operator_mismatch'
  | 'nonce_replayed'
  | 'invalid_json'
  | 'test_tx_in_production';

/** 人话。**不写 markdown**(服务状况页与告警通道都不解析它)。 */
export const INBOUND_REJECT_LABEL: Record<InboundRejectReason, string> = {
  not_available: '本实例未开放三方游戏',
  not_configured: '供应商凭据未配置',
  ip_forbidden: '来源 IP 不在白名单',
  sign_header_missing: '签名头缺失',
  timestamp_out_of_window: '时间戳超出允许窗口',
  signature_invalid: '签名不符',
  operator_mismatch: '运营商账号不符',
  nonce_replayed: '随机串重复(疑似重放)',
  invalid_json: '请求体不是 JSON',
  test_tx_in_production: '生产环境收到测试交易',
};

/** 每种原因的下一步(进告警正文)。说得出「去核哪一样」,运营才不必读代码。 */
export const INBOUND_REJECT_HINT: Record<InboundRejectReason, string> = {
  not_available: '本实例是自托管形态、不开三方游戏,对方却把回调打到了这里 —— 核对对方登记的回调地址是不是指错了实例',
  not_configured: '平台后台「游戏供应商」里这一家的凭据没配齐 —— 配齐之前对方所有回调都会被拒',
  ip_forbidden: '对方回调的来源地址不在白名单里 —— 对方可能换了出口地址,核对白名单环境变量与对方给的地址段',
  sign_header_missing: '请求没带签名头 —— 若来源是对方,多半是对方网关丢头;若来源陌生,可能是扫描流量',
  timestamp_out_of_window: '对方时间戳与我方时钟差得超过允许窗口 —— 先核对方回调主机的时钟(我方只量得到出站时钟偏差)',
  signature_invalid: '签名算不对 —— 核对密钥是否一致(换钥过渡期要主副两把都配),以及对方签名口径有没有变',
  operator_mismatch: '请求头里的运营商账号与我方配置不一致 —— 核对后台这一家的运营商账号',
  nonce_replayed: '同一个随机串被用了两次 —— 对方重投时复用了随机串,或有人在重放截获的请求',
  invalid_json: '请求体解析不出来 —— 多半是对方报文编码或网关改写了请求体',
  test_tx_in_production: '生产环境收到对方的测试交易 —— 疑似对方把测试环境指到了我方生产,需人工介入',
};

// ── 每家一行的登记表(守卫按它逐家、逐分支钉接线)────────────────────────────

export interface InboundRejectSink {
  /** 这一家钱包回调路由的文件路径(与 `UNSUPPORTED_SINKS.routeFile` 同一份事实;守卫断言两者相等)。 */
  routeFile: string;
  /** 这一家路由里**会出现**的拒绝原因。守卫按它断言每种原因都真的可达(纯函数喂数据跑出来)。 */
  reasons: readonly InboundRejectReason[];
}

/** 键以字面量写、零 import 供应商常量(与 `providerUnsupportedSpec` 同一先例:`providerGames.ts` 是 server-only)。 */
export const INBOUND_REJECT_SINKS: Record<string, InboundRejectSink> = {
  cryptogame: {
    routeFile: 'src/app/api/integrations/cryptogame/wallet/[action]/route.ts',
    reasons: [
      'not_available', 'ip_forbidden', 'not_configured', 'operator_mismatch',
      'timestamp_out_of_window', 'sign_header_missing', 'signature_invalid', 'nonce_replayed', 'invalid_json',
    ],
  },
  elitehubz: {
    routeFile: 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts',
    reasons: [
      'not_available', 'not_configured', 'ip_forbidden', 'sign_header_missing',
      'timestamp_out_of_window', 'invalid_json', 'signature_invalid', 'test_tx_in_production',
    ],
  },
};

// ── 各家分支上的原因判定(路由只调它们,不自己拼原因串)──────────────────────

/** EliteHubz「实例未启用三方游戏或未配置」那一条合并分支:两种原因的处置不同,计数要分开。 */
export function ehAvailabilityRejectReason(gamesAvailable: boolean): InboundRejectReason {
  return gamesAvailable ? 'not_configured' : 'not_available';
}

/** EliteHubz「签名头缺失或时间戳超窗」那一条合并分支(回对方的码同为 907,计数要分开)。 */
export function ehHeaderRejectReason(input: { sign: string; ts: string }): InboundRejectReason {
  return !input.sign || !input.ts ? 'sign_header_missing' : 'timestamp_out_of_window';
}

/**
 * cryptogame 验签失败 → 原因。输入是 `cgVerifyInbound` 返回的 `message`。
 * **认不出的一律归「签名不符」**:验签层新增一种拒绝时这里不会漏计,只是归类粗一档(守卫钉住已知五种)。
 */
export function cgVerifyRejectReason(message: string): InboundRejectReason {
  switch (message) {
    case 'operator_mismatch': return 'operator_mismatch';
    case 'timestamp_expired': return 'timestamp_out_of_window';
    case 'nonce_missing': return 'sign_header_missing';
    case 'nonce_replayed': return 'nonce_replayed';
    case 'bad_signature': return 'signature_invalid';
    default: return 'signature_invalid';
  }
}

// ── 计数状态(存 `SystemState[<provider>:inbound-reject]`)───────────────────────

export function inboundRejectStateKey(provider: string): string {
  return `${provider}:inbound-reject`;
}

/** 计数形状三类共用一份(中性模块 `providerSignalSpec`,D-258 ⑥);`byVerb` 的键在这里是拒绝原因。 */
export type InboundRejectState = SignalCountState;

export function applyInboundReject(prev: InboundRejectState | null, reason: InboundRejectReason, now: Date): InboundRejectState {
  return applySignalCount(prev, reason, now);
}

export function parseInboundRejectState(value: string | null | undefined): InboundRejectState | null {
  return parseSignalCountState(value);
}

// ── 服务状况页那一行(只在平台视图)──────────────────────────────────────────

export const INBOUND_REJECT_SERVICE_KEY = 'providerInboundReject';

/** 与「游戏方未实现动词」同一个时间尺度:运营看相邻两行时用的是同一把尺子。 */
export const INBOUND_REJECT_WINDOW_MS = 24 * 3_600_000;

/** 这一行自带的标签词。**说明列必须以这个词开头**(守卫钉)。 */
export const INBOUND_REJECT_ROW_LABEL = {
  none: '无拒绝',
  hit: '回调被拒',
} as const;

export interface InboundRejectVerdict {
  status: CronStatus;
  label: string;
  detail: string;
}

/**
 * 两态,没有第三态:近 24h 被拒过 → 黄;没有 → 绿(「从来没有」与「有过但已过去」说明列分得开)。
 * **不许出 down**:被拒是「对方进不来」,不是「我方某个进程停了」,套上「停止」会让运营去找一个不存在的进程。
 * 窗口判定与句式骨架在中性模块(`windowedSignalVerdict`),这里只给本类的词。
 */
export function inboundRejectVerdict(input: { byProvider: Record<string, InboundRejectState | null>; now: number }): InboundRejectVerdict {
  return windowedSignalVerdict({
    byProvider: input.byProvider,
    now: input.now,
    windowMs: INBOUND_REJECT_WINDOW_MS,
    labels: INBOUND_REJECT_ROW_LABEL,
    keyLabel: (k) => (INBOUND_REJECT_LABEL as Record<string, string>)[k] ?? k,
    hitTail: '对方的回调在进门之前就被拒了(一分钱没动),若来源是对方,玩家那边的下注与派彩都走不通;按原因去核时钟、白名单、密钥或部署开关',
    neverText: '各家游戏方的回调都没有在鉴权或通道层被拒过',
  });
}

// ── 告警(走 opsAlert 现成的节流,不自己写第二套)──────────────────────────────

/**
 * 节流锚 = **供应商 + 拒绝原因**:对方时钟一偏会每笔回调都被拒,同一件事按 warn 档 6 小时提醒一次;
 * 换一种原因(比如同时白名单也不对)算另一件事,不会被上一条吃掉。
 */
export function inboundRejectAlertKey(provider: string, reason: InboundRejectReason): string {
  return `provider.inbound_reject.${provider}.${reason}`;
}

export function inboundRejectAlertTitle(provider: string, reason: InboundRejectReason): string {
  return `${provider} 回调被拒:${INBOUND_REJECT_LABEL[reason]}`;
}

/**
 * 告警正文。**只放平台级事实**(供应商 / 原因 / 动作 / 来源地址 / 累计次数)——
 * 被拒时还认不出玩家,正文里不许出现任何租户或玩家的数据。
 */
export function inboundRejectAlertDetail(
  provider: string, reason: InboundRejectReason, state: InboundRejectState,
  ctx: { action: string; ip: string | null },
): string {
  return `游戏方 ${provider} 的钱包回调(${ctx.action || '?'},来源 ${ctx.ip ?? '取不到'})在鉴权或通道层被拒:${INBOUND_REJECT_LABEL[reason]}。`
    + `这一笔没有进业务、账本一分钱没动。该原因累计 ${state.byVerb[reason] ?? 1} 次,这一家累计 ${state.total} 次。`
    + `处置:${INBOUND_REJECT_HINT[reason]}。详情见平台后台「服务状况」页的「游戏方回调被拒」那一行。`;
}
