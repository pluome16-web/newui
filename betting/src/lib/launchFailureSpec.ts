import { isDomainError } from './domainError';

/**
 * 三方游戏「启动失败」的**原因类别**(2026-09-05 task-03,盘点 #13)。纯层:无 IO、无 server-only。
 *
 * ── 为什么只记类别、不记原文 ──────────────────────────────────────────────
 * `game.launch_failed` 事件要回答的是「25 次打开里有几次是红字」以及「红在哪一类」;
 * 而错误原文可能带对方接口地址、HTTP 状态、对方返回的整段 message —— 那些是排障日志
 * 该记的东西,不该进一张按玩家聚合的行为事件表(也不该经报表页面渲出来)。
 *
 * ── 为什么按消息认 ────────────────────────────────────────────────────────
 * `integrations/launch.ts` 的四道前置闸抛的是裸 `Error`(本轮不碰 `src/integrations/**`),
 * 唯一能读到的就是那四句话。`test/gameLaunchTelemetry.test.ts` 钉住:launch.ts 里每一句
 * `throw new Error('…')` 都必须能被本表认出(不落 unknown)—— 那边改了措辞这边会红,
 * 而不是静默变成一片 unknown。
 *
 * ── 同一个类别有两份人话,刻意分开(2026-09-15 战役「三方游戏修复」T03,盘点 #8)──
 * `LAUNCH_FAILURE_REASON_LABELS` 写给**运营**(后台事件明细、启动失败占比),
 * `LAUNCH_FAILURE_PLAYER_COPY` 写给**玩家**(启动失败页)。合成一份的形态是
 * 「玩家看到『供应商未接入』」或者「运营看到『请稍后重试』」—— 两边读者要的东西不同。
 * 共用的只有**类别清单**这一份(`LAUNCH_FAILURE_REASONS`),两张表都按它的类型写死键,
 * 少一个类别 typecheck 就红。
 */
export const LAUNCH_FAILURE_REASONS = [
  'deployment_off',          // 本部署不提供第三方游戏(自建模式)
  'not_found',               // 游戏不存在或我方已下架
  'unavailable',             // 本站没上架 / 目录里查无此码(启动页自己的闸,还没走到 launchProviderGame)
  'upstream_off',            // 对方侧维护 / 下架
  'unsupported_provider',    // 登记表里没有这家供应商的适配器
  'provider_not_configured', // 供应商凭据未配齐(后台「游戏供应商」必填项)
  'provider_rejected',       // 对方接口回了业务错误(签名 / 玩家 / 游戏码 …)
  'network',                 // 对方接口连不上 / 超时
  'unknown',
] as const;
export type LaunchFailureReason = (typeof LAUNCH_FAILURE_REASONS)[number];

/** 后台事件明细与「启动失败 · 按原因占比」的人话(与 `analyticsQuery` 同源)。**写给运营看。** */
export const LAUNCH_FAILURE_REASON_LABELS: Readonly<Record<LaunchFailureReason, string>> = {
  deployment_off: '本部署不提供三方游戏',
  not_found: '游戏不存在或已下架',
  unavailable: '本站未上架或不可用',
  upstream_off: '供应商维护中',
  unsupported_provider: '不支持的供应商',
  provider_not_configured: '供应商未接入',
  provider_rejected: '供应商拒绝',
  network: '供应商连不上',
  unknown: '未知',
};

export interface LaunchFailurePlayerCopy {
  /** 发生了什么 + 玩家现在能做什么。 */
  text: string;
  /**
   * 等一等 / 换一款**解决不了**的类别为 true:页面在客服开通时追加一句「联系在线客服」。
   * 维护中、已下架这类说「换一款」就够了,再引去排队只会让客服接一堆没法处理的会话。
   */
  suggestSupport: boolean;
}

/**
 * 启动失败页的**玩家文案**。四条硬口径(`test/launchFailurePlayerFacing.test.ts` 逐类钉):
 *  ① 不指方位(`frontend-aurora.md` FP-04):找客服只说入口的名字;
 *  ② 不写后台菜单路径、不写对方原文、不写内部代号 —— 玩家看不懂,还把我方配置面暴露出去;
 *  ③ 不把我方服务器连不上游戏商说成「请检查你的网络」—— 那一跳不在玩家手里;
 *  ④ 不写具体时长(「5 分钟后再试」)—— 我方并不知道对方什么时候恢复。
 */
export const LAUNCH_FAILURE_PLAYER_COPY: Readonly<Record<LaunchFailureReason, LaunchFailurePlayerCopy>> = {
  deployment_off: { text: '本站暂未开放第三方游戏,可以先玩站内的其他游戏。', suggestSupport: false },
  not_found: { text: '这款游戏已下架,请回到游戏列表选择其他游戏。', suggestSupport: false },
  unavailable: { text: '这款游戏暂未在本站上架,请回到游戏列表选择其他游戏。', suggestSupport: false },
  upstream_off: { text: '游戏商正在维护这款游戏,请稍后再来,或先玩其他游戏。', suggestSupport: false },
  unsupported_provider: { text: '这款游戏暂时无法打开,请先玩其他游戏。', suggestSupport: true },
  provider_not_configured: { text: '这款游戏暂时无法打开,我们正在处理,请先玩其他游戏。', suggestSupport: true },
  provider_rejected: { text: '游戏商这次没能为你打开游戏,请返回后重新进入。', suggestSupport: true },
  network: { text: '暂时连接不上游戏商,请稍后重新进入。', suggestSupport: true },
  unknown: { text: '游戏暂时无法打开,请稍后重新进入。', suggestSupport: true },
};

/** `integrations/launch.ts` 四道前置闸的措辞 → 类别。**顺序即优先级**。 */
const LAUNCH_GATE_MESSAGES: ReadonlyArray<readonly [needle: string, reason: LaunchFailureReason]> = [
  ['本部署不提供第三方游戏', 'deployment_off'],
  ['游戏不存在或已下架', 'not_found'],
  ['供应商维护中', 'upstream_off'],
  ['暂不支持的游戏供应商', 'unsupported_provider'],
];

/**
 * 两家适配器 `launchUrl` 自己抛的裸 `Error` 措辞 → 类别(2026-09-15 T03,盘点 #16:
 * 本机 cryptogame 4 条失败全落「未知」)。
 *
 * **只对非 `DomainError` 生效**:对方回的业务错误(`EhApiError` / `CgApiError`)的消息里
 * 可能恰好含「游戏不存在」这几个字,那一类仍然是「供应商拒绝」,不许被这张表抢走。
 *
 * 刻意**没有**收进来的两句(「供应商未返回启动地址」「供应商未返回 gameUrl」):
 * 对方回了成功却没给地址,既不是拒绝、也不是连不上、更不是我方没配 —— 硬塞进任何一类都会让
 * 占比读错,所以留在「未知」。
 */
const ADAPTER_MESSAGES: ReadonlyArray<readonly [needle: string, reason: LaunchFailureReason]> = [
  ['游戏不存在', 'not_found'],
  ['未配置「游戏站域名」', 'provider_not_configured'],
];

/** 两家客户端在凭据未配齐时抛的 DomainError 都带这个词(EhApiError / CgApiError 的 code -1 那句)。 */
const NOT_CONFIGURED_NEEDLE = '尚未接入';

function isNetworkFailure(e: Error): boolean {
  if (e.name === 'AbortError' || e.name === 'TimeoutError') return true;
  // Node fetch 连不上时抛 `TypeError('fetch failed')`,真正的原因在 cause.code 里。
  if (e.message === 'fetch failed') return true;
  const cause = (e as { cause?: { code?: unknown } }).cause;
  const code = typeof cause?.code === 'string' ? cause.code : '';
  return /^(ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|UND_ERR_)/.test(code);
}

export function launchFailureReason(e: unknown): LaunchFailureReason {
  const msg = e instanceof Error ? e.message : String(e ?? '');
  for (const [needle, reason] of LAUNCH_GATE_MESSAGES) if (msg.includes(needle)) return reason;
  if (isDomainError(e)) return msg.includes(NOT_CONFIGURED_NEEDLE) ? 'provider_not_configured' : 'provider_rejected';
  if (e instanceof Error && isNetworkFailure(e)) return 'network';
  for (const [needle, reason] of ADAPTER_MESSAGES) if (msg.includes(needle)) return reason;
  return 'unknown';
}

// ── 启动失败 · 按原因占比(行为数据页,2026-09-15 T03,盘点 #16)──────────────

export interface LaunchFailureCounts {
  /** 时间窗内三方游戏**成功**打开的次数(`game.launched`,kind=provider)。 */
  launched: number;
  /** 时间窗内三方游戏启动失败,按事件里记的 `reason` 原值计数。 */
  failedByReason: ReadonlyArray<{ reason: string | null; count: number }>;
}

export interface LaunchFailureRow {
  reason: LaunchFailureReason;
  /** 只从 `LAUNCH_FAILURE_REASON_LABELS` 来 —— 页面不许另写一份。 */
  label: string;
  count: number;
  /** 占**失败次数**的比例(0–1)。 */
  share: number;
}

export interface LaunchFailureBreakdown {
  /** 打开次数 = 成功 + 失败,也就是玩家**点开**了几次(与本文件头「25 次打开里几次是红字」同一口径)。 */
  opens: number;
  failures: number;
  /** 失败 / 打开;没人打开过时为 null(0/0 不是 0%)。 */
  failureRate: number | null;
  /** 按次数降序,同数按类别清单顺序 —— 刷新两次顺序不许变。 */
  rows: LaunchFailureRow[];
}

/**
 * 把库里的计数组装成页面要的形状。**事件里记着认不出的 reason**(老版本写入、将来删掉的类别)
 * 一律并进「未知」,不单列一行原值 —— 单列的话运营会看到一个英文键。
 */
export function launchFailureBreakdown(c: LaunchFailureCounts): LaunchFailureBreakdown {
  const known = new Set<string>(LAUNCH_FAILURE_REASONS);
  const byReason = new Map<LaunchFailureReason, number>();
  for (const { reason, count } of c.failedByReason) {
    if (count <= 0) continue;
    const key: LaunchFailureReason = reason && known.has(reason) ? (reason as LaunchFailureReason) : 'unknown';
    byReason.set(key, (byReason.get(key) ?? 0) + count);
  }
  const failures = [...byReason.values()].reduce((a, b) => a + b, 0);
  const opens = c.launched + failures;
  const order = (r: LaunchFailureReason) => LAUNCH_FAILURE_REASONS.indexOf(r);
  const rows = [...byReason.entries()]
    .map(([reason, count]) => ({ reason, label: LAUNCH_FAILURE_REASON_LABELS[reason], count, share: failures > 0 ? count / failures : 0 }))
    .sort((a, b) => b.count - a.count || order(a.reason) - order(b.reason));
  return { opens, failures, failureRate: opens > 0 ? failures / opens : null, rows };
}
