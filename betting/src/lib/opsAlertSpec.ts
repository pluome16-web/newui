/**
 * 平台运维告警的**判据层**(纯函数,无 IO,可直接喂数据跑)。
 *
 * ── 为什么需要它(2026-08-24 生产级差距评估,B 块维度 6)────────────────────
 * 评估当天查实:告警只到后台页面 —— 风控摘要走站内信给运营(要登录才看得见),
 * 邮件通道按 2026-08-05 的决定**只服务玩家侧且由租户自带**,平台不提供默认。
 * 于是「扫链崩了 / 出款卡了 / 备份没跑」这几件事,**没有任何东西会主动找人**。
 * 交接文档第 5 节自己就写着这条缺失,只是一直没补。
 *
 * 后果不是「少一个功能」,而是把验收标准里的**停机 ≤1 小时**变成空话:
 * 恢复时限里**发现时间是算在内的**,没人被通知就没有恢复计时的起点。
 *
 * ── 为什么是 webhook,不是邮件 ────────────────────────────────────────────
 * ① 邮件出口是**按租户**的(`mailer.ts` 三条约定之二:平台不提供默认)。
 *    运维告警是**平台级**事件,借租户的 SMTP 发平台的告警,租户一停用就断。
 * ② 一个通用 webhook 一条环境变量就能落到 Telegram / Slack / 飞书 / 企业微信 /
 *    自建接口,**不需要选商签约** —— 而这批修复的目的就是尽快让信号到人。
 *
 * ── 为什么判据在这一层而不是写在发送函数里 ────────────────────────────────
 * 发送函数的引用链上有 `server-only`,测试文件 import 它会在 import 阶段整个中止
 * (本仓库 2026-08-05 因此有 14 个测试文件覆盖为零)。判据留在那边 = 只能 grep 源码,
 * 而 grep 证明不了谓词此刻会返回什么(纪律 ②ˣ)。所以节流、成文、陈旧判定全在这里。
 */

import { checkOutboundUrl } from './outboundUrl';

export type AlertSeverity = 'critical' | 'warn';

/** 出口形态。`json` = 本项目自己的结构化形状(自建接收端用);其余是各家 webhook 的必需形状。 */
export type AlertFormat = 'json' | 'slack' | 'discord' | 'feishu';

export interface OpsAlert {
  /** 节流与恢复通知的锚。同一件事必须恒定同一个 key,否则每次都算「新告警」。 */
  key: string;
  severity: AlertSeverity;
  title: string;
  detail: string;
  /** 人可以点进去看的地方(后台页地址),可选。 */
  href?: string;
}

/** 上一次就这个 key 发过什么(存 SystemState,值是 JSON)。 */
export interface AlertState {
  /** 最近一次**发出**的时刻(ms)。 */
  lastSentAt: number;
  /** 这一轮连续告警的首次时刻(ms),用于「已持续 N 分钟」。 */
  firstAt: number;
  /** 这一轮已发次数。 */
  count: number;
}

/**
 * 重复提醒的间隔。**不是越密越好**:密到一定程度人就把它静音了,
 * 而静音掉的通道和没有通道是同一个东西。critical 一小时提醒一次,warn 六小时。
 */
export const REPEAT_MS: Record<AlertSeverity, number> = {
  critical: 60 * 60_000,
  warn: 6 * 60 * 60_000,
};

export type SendVerdict =
  | { send: true; kind: 'first' | 'repeat'; nextState: AlertState }
  | { send: false; kind: 'throttled' };

/**
 * 该不该发。
 *
 * **`prev === null` 一律发** —— 这一条同时覆盖两种情况:真的是首次,以及
 * **状态读不出来**(数据库挂了)。后者恰恰是最需要发告警的时刻,所以这里
 * 故意 fail-open:**宁可重复发,不可因为记不住而不发**。
 */
export function sendVerdict(prev: AlertState | null, now: number, severity: AlertSeverity): SendVerdict {
  if (!prev) return { send: true, kind: 'first', nextState: { lastSentAt: now, firstAt: now, count: 1 } };
  if (now - prev.lastSentAt < REPEAT_MS[severity]) return { send: false, kind: 'throttled' };
  return { send: true, kind: 'repeat', nextState: { lastSentAt: now, firstAt: prev.firstAt, count: prev.count + 1 } };
}

/**
 * 恢复通知该不该发:**只有真的发过告警才需要说「好了」**。
 * 没发过却发一条恢复,收到的人会去找一条根本不存在的告警。
 */
export function resolveVerdict(prev: AlertState | null): boolean {
  return prev !== null;
}

export function parseState(raw: string | null | undefined): AlertState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<AlertState>;
    if (typeof v.lastSentAt !== 'number' || typeof v.firstAt !== 'number') return null;
    return { lastSentAt: v.lastSentAt, firstAt: v.firstAt, count: typeof v.count === 'number' ? v.count : 1 };
  } catch {
    return null;
  }
}

export function parseFormat(raw: string | undefined): AlertFormat {
  const v = (raw ?? '').trim().toLowerCase();
  return v === 'slack' || v === 'discord' || v === 'feishu' ? v : 'json';
}

const SEV_LABEL: Record<AlertSeverity, string> = { critical: '严重', warn: '注意' };

/**
 * 说明文字的长度闸。
 *
 * ── 为什么要有它 ──────────────────────────────────────────────────────────
 * 告警的 `detail` 有一路来源是**异常原文**(定时任务抛出的 Error.message),
 * 而这条消息是往**平台之外**发的。数据库驱动的报错有可能把参数值带进消息里 ——
 * 那就成了一条把业务数据推到 IM 群的通道,而且没有任何东西会提示你它发生了。
 *
 * 这里不做逐字段脱敏(那需要知道消息结构,而异常原文没有结构),
 * 只做两件能确定有效的事:**截断**,以及在截断处留一个明确的记号,
 * 让看到的人知道「完整信息在服务状况页/日志里」而不是以为就这么多。
 * 完整原文仍然照常写进 `SystemState` 的 cron 记录 —— 那是平台内部,不出网。
 */
export const DETAIL_MAX = 300;

export function clampDetail(detail: string): string {
  if (detail.length <= DETAIL_MAX) return detail;
  return `${detail.slice(0, DETAIL_MAX)}…(已截断,完整信息见后台「服务状况」页)`;
}

/** 一行人话标题,四种形态共用。 */
export function alertText(a: OpsAlert, kind: 'first' | 'repeat' | 'resolved', minutesOpen?: number): string {
  if (kind === 'resolved') return `[已恢复] ${a.title}`;
  const dur = kind === 'repeat' && typeof minutesOpen === 'number' ? `(已持续 ${minutesOpen} 分钟)` : '';
  return `[${SEV_LABEL[a.severity]}] ${a.title}${dur}\n${clampDetail(a.detail)}${a.href ? `\n${a.href}` : ''}`;
}

/**
 * 各家 webhook 的必需形状。
 *
 * **不做「一个 body 塞齐所有键」** —— 那是猜:Slack 对未知顶层键的处理没有承诺,
 * 猜错的形态是「配好了、页面显示已配置、而对方一条都收不到」,也就是本项目
 * 反复吃亏的那种静默失败。宁可让运维显式说自己用的是哪家。
 */
export function formatAlertBody(
  format: AlertFormat,
  a: OpsAlert,
  kind: 'first' | 'repeat' | 'resolved',
  minutesOpen?: number,
): Record<string, unknown> {
  const text = alertText(a, kind, minutesOpen);
  switch (format) {
    case 'slack':
      return { text };
    case 'discord':
      return { content: text };
    case 'feishu':
      return { msg_type: 'text', content: { text } };
    case 'json':
    default:
      return {
        key: a.key,
        severity: kind === 'resolved' ? 'resolved' : a.severity,
        title: a.title,
        detail: clampDetail(a.detail),
        href: a.href ?? null,
        text,
      };
  }
}

// ── 通道状态 ────────────────────────────────────────────────────────────────

export type ChannelStatus =
  | { configured: false; reason: 'missing' | 'unsafe'; detail: string }
  | { configured: true; host: string; format: AlertFormat };

/**
 * 通道现在能不能用。**判据留在纯层是为了让"没配"这件事能被服务状况页直接读到** ——
 * 出口函数在 `opsAlert.ts`,那个文件带 `server-only`,页面侧的注意事项拼装函数
 * (`deploymentConfig.runtimeNotices`)引不动它。
 *
 * 只回主机名不回完整地址:webhook URL 本身就是凭据(拿到就能往那个群里发消息)。
 */
export function channelStatus(env: Record<string, string | undefined>): ChannelStatus {
  const raw = (env.OPS_ALERT_WEBHOOK ?? '').trim();
  if (!raw) {
    return {
      configured: false,
      reason: 'missing',
      detail: '没有配运维告警通道(OPS_ALERT_WEBHOOK)—— 备份停了、扫链崩了、出款卡了都不会有人被通知,'
        + '只能靠人主动打开这个页面才看得见。而「停机 ≤1 小时」这条验收标准里,发现时间是算在内的。',
    };
  }
  const verdict = checkOutboundUrl(raw);
  if (!verdict.ok) {
    return { configured: false, reason: 'unsafe', detail: `运维告警通道的地址被出站地址闸拒绝:${verdict.reason}` };
  }
  let host = '(未知)';
  try { host = new URL(raw).host; } catch { /* checkOutboundUrl 已判过合法性,这里只取主机名 */ }
  return { configured: true, host, format: parseFormat(env.OPS_ALERT_FORMAT) };
}

// ── 备份看门狗的判据 ────────────────────────────────────────────────────────
//
// 备份**怎么跑**可以换(CI 定时任务 / 主机 cron / 托管方自带),但「有没有跑」
// 必须有一个统一的判据在看。做法是让执行方每次成功后打一个心跳,这里只判心跳新鲜度 ——
// 这样换执行方不用改看门狗,而漏接执行方会立刻被看见,不是静默。

export type BackupVerdict =
  | { level: 'ok'; detail: string }
  | { level: 'warn' | 'critical'; detail: string };

/**
 * @param lastOkAt 上次**成功**备份的时刻;null = 从来没有成功过
 * @param maxAgeHours 超过多久算陈旧(默认 26h = 每日一次 + 2 小时宽限)
 *
 * **「从来没有过」判成 critical 而不是 warn**:它和「昨天跑过今天晚了」不是一个量级 ——
 * 前者意味着此刻发生任何数据事故都不可逆。2026-08-24 评估当天,生产就是这个状态。
 */
export function backupVerdict(lastOkAt: Date | null, now: Date, maxAgeHours = 26): BackupVerdict {
  if (!lastOkAt) {
    return {
      level: 'critical',
      detail: '从未成功备份过 —— 此刻发生误删/损坏都无法回滚。备份的接法见 docs/operations.md「备份与恢复」',
    };
  }
  const ageH = (now.getTime() - lastOkAt.getTime()) / 3_600_000;
  if (ageH > maxAgeHours) {
    return {
      level: 'critical',
      detail: `上次成功备份是 ${Math.floor(ageH)} 小时前(阈值 ${maxAgeHours}h)—— 备份任务多半已经停了,而它停掉不会有任何其他信号`,
    };
  }
  return { level: 'ok', detail: `上次成功备份 ${Math.floor(ageH)} 小时前` };
}
