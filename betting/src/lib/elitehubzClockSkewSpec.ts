/**
 * EliteHubz **两边时钟偏差**的判定口径(纯函数、无 IO、无 `server-only`,单测直接喂数据跑;
 * 出口在 `elitehubzClockSkew.ts`)。游戏接入生产就绪战役 T10,2026-09-06,PRD §3.5(PO 决定 P-7)。
 *
 * ── 要解决的形态 ──────────────────────────────────────────────────────────
 * 双方每条请求都带 `X-Ts`,收方按 ±`EH_TS_WINDOW_MS`(实测 ±120 秒)判时间窗。
 * 两边时钟一旦差出这个窗口,**所有回调、所有出站一律被拒**,而拒绝码是 907 ——
 * 对方的 907 恒空消息(签名错 / 站点错 / 时戳过期同码),我方这边看到的也只是「全部回调失败」。
 * 排查会从签名密钥、站点码、白名单一路查过去,而根因是**机器的时钟慢了几分钟**。
 * 这一层就是把那个量测出来、在它还只有几秒的时候就说出口。
 *
 * ── 三条口径 ──────────────────────────────────────────────────────────────
 * ① **量的是对方响应头的 `Date`**(HTTP 日期,秒级精度)。它是对方进程回包那一刻的时钟读数,
 *    是我方唯一拿得到的对方时间。秒级精度 + 网络单程时延意味着**一两秒的偏差是噪音**,
 *    所以告警阈值取 5 秒(P-7),而不是「不等于就报」。
 * ② **符号有方向,文案必须说得出往哪边差**:`skewMs > 0` = 对方的钟比我方**快**;
 *    `< 0` = 对方的钟比我方**慢**。只说「差了 8 秒」的话,运维不知道该调谁 ——
 *    而能调的只有我方那台。
 * ③ **偏差在阈值内不许亮**(本项目「正常的不许黄」)。两台机器的时钟本来就不会完全相等,
 *    按「不为零就黄」写的话这一行永远黄着,而一页里只要有一行永远黄的,整页就没人看了。
 *
 * ⚠️ **超过 `EH_TS_WINDOW_MS` 是另一档**:那时回调已经在被拒了,不是「快要出事」而是「正在出事」,
 * 所以 severity 升到 critical、文案直说「对方回调此刻正被我方全部拒掉」。
 */

import { fmtAgo } from './cronSpec';
import type { OpsAlert } from './opsAlertSpec';
import { EH_TS_WINDOW_MS } from '@/integrations/elitehubz/spec';

// ── SystemState 里的那一行 ──────────────────────────────────────────────────

/** 任务单点名的键。服务状况页 EliteHubz 卡读它。 */
export const EH_CLOCK_STATE_KEY = 'elitehubz:clockSkew';

/** 超过它就告警(PO 决定 P-7)。**不是**时间窗 —— 时间窗是 ±120 秒,这是提前量。 */
export const EH_CLOCK_ALERT_MS = 5_000;

/** 告警节流锚。恒定一个 key:同一件事重复报会被 `opsAlert` 按 severity 的间隔收敛。 */
export const EH_CLOCK_ALERT_KEY = 'elitehubz.clockSkew';

/** 少于它的抖动不重写库 —— 秒级精度下每次都差几十毫秒,写了只是噪音。 */
export const EH_CLOCK_NOISE_MS = 1_000;

/** 同一进程内两次落库的最小间隔(启动出站可能很频繁)。 */
export const EH_CLOCK_WRITE_EVERY_MS = 60_000;

export interface ClockSkewRecord {
  /** 对方时钟 − 我方时钟,毫秒。正 = 对方快。 */
  skewMs: number;
  /** 这个读数是什么时候量的(ISO)。 */
  at: string;
  /** 哪一条出站量到的(目录同步 / 启动 / 拉注单…)—— 排查时要知道走的是哪个基地址。 */
  source: string;
}

export function parseClockSkew(value: string | null | undefined): ClockSkewRecord | null {
  if (!value) return null;
  try {
    const v = JSON.parse(value) as Partial<ClockSkewRecord>;
    if (!v || typeof v !== 'object' || typeof v.skewMs !== 'number' || !Number.isFinite(v.skewMs)) return null;
    return {
      skewMs: v.skewMs,
      at: typeof v.at === 'string' && v.at ? v.at : new Date(0).toISOString(),
      source: typeof v.source === 'string' && v.source ? v.source : '未知出站',
    };
  } catch {
    return null;
  }
}

// ── 量测 ───────────────────────────────────────────────────────────────────

/**
 * 对方响应头 `Date` → 毫秒。认不出来返回 null(**不是 0**)——
 * 0 会被下游当成「两边时钟完全一致」,那是本项目最典型的假绿形态。
 * 对方没给 `Date` 头(或被中间层剥掉)也走这条:没有读数就没有比对。
 */
export function parseHttpDate(header: string | null | undefined): number | null {
  const s = (header ?? '').trim();
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

/** 对方时钟 − 我方时钟。拿不到对方读数 → null。 */
export function measureClockSkew(header: string | null | undefined, nowMs: number): number | null {
  const theirs = parseHttpDate(header);
  return theirs === null ? null : theirs - nowMs;
}

/** 超阈 = 要告警。**等于阈值不算超** —— 边界归「正常」那一侧,与「正常的不许黄」同向。 */
export function clockSkewFailing(skewMs: number): boolean {
  return Math.abs(skewMs) > EH_CLOCK_ALERT_MS;
}

/** 已经落进「回调正在被拒」那一档(超过对方与我方共用的时间窗)。 */
export function clockSkewBeyondWindow(skewMs: number): boolean {
  return Math.abs(skewMs) > EH_TS_WINDOW_MS;
}

/**
 * 这一次读数要不要落库(见 `EH_CLOCK_NOISE_MS` / `EH_CLOCK_WRITE_EVERY_MS`)。
 * 判定在这里而不是在出口,是为了能喂数据跑 —— 出口那一层带 `server-only`,单测 import 即中止。
 *
 * 四条,任一成立即写:没有上一次 · **超没超阈变了**(那是要报警/收警的那一刻,绝不能被节流吃掉)·
 * 偏差变化超过噪音下限 · 距上次落库超过最小间隔(让页面上的「几分钟前量的」不至于一直陈旧)。
 */
export function shouldRecordSkew(
  prev: { skewMs: number; atMs: number } | null,
  skewMs: number,
  nowMs: number,
): boolean {
  if (!prev) return true;
  if (clockSkewFailing(prev.skewMs) !== clockSkewFailing(skewMs)) return true;
  if (Math.abs(skewMs - prev.skewMs) >= EH_CLOCK_NOISE_MS) return true;
  return nowMs - prev.atMs >= EH_CLOCK_WRITE_EVERY_MS;
}

// ── 文案 ───────────────────────────────────────────────────────────────────

const SERVICES_HREF = '/admin/services';

/** 「差多少」——秒,一位小数;绝对值。方向由 `skewWay` 单独说,别把负号丢给运维自己解读。 */
export function skewSeconds(skewMs: number): string {
  return `${(Math.abs(skewMs) / 1000).toFixed(1)} 秒`;
}

/** 「往哪边差」。主语始终是对方,读的人才不用换算。 */
export function skewWay(skewMs: number): string {
  return skewMs > 0 ? '对方的时钟比我方快' : '对方的时钟比我方慢';
}

/**
 * 时钟偏差告警。三件事一句都不能少(任务单点名):**差多少 · 往哪边差 · 会导致什么**。
 *
 * 「会导致什么」分两档,因为处置的紧迫程度完全不同:
 * · 还在时间窗以内 —— 现在没坏,是提前量,继续变大才会全拒;
 * · 已经超出时间窗 —— **此刻就在坏**,对方回调正被我方 907 拒掉、我方出站也正被对方拒。
 */
export function clockSkewAlert(skewMs: number, source: string): OpsAlert {
  const beyond = clockSkewBeyondWindow(skewMs);
  const win = `${EH_TS_WINDOW_MS / 1000} 秒`;
  const consequence = beyond
    ? `已经超出双方共用的 ±${win} 时间窗 —— 对方打来的回调此刻正被我方按「时戳超窗」全部拒掉(码 907),`
      + `我方出站的目录同步 / 启动 / 拉注单同样会被对方拒。玩家侧的表现是 EliteHubz 全部游戏开不了、下注失败。`
    : `还在双方共用的 ±${win} 时间窗以内,所以现在没有回调被拒;`
      + `继续变大越过 ±${win} 之后,对方回调会被我方按「时戳超窗」全部拒掉(码 907),我方出站也会被对方拒 ——`
      + `而那时的表现只是「全部回调失败」,与签名密钥配错、站点码配错长得一模一样。`;
  return {
    key: EH_CLOCK_ALERT_KEY,
    severity: beyond ? 'critical' : 'warn',
    title: `EliteHubz 时钟偏差 ${skewSeconds(skewMs)}(${skewWay(skewMs)})—— 超过 ${EH_CLOCK_ALERT_MS / 1000} 秒告警线`,
    // 文案是纯文本:进 antd `<Text>` 与告警 webhook 两处,**不许 markdown 星号**
    // (2026-07 实撞:常量里的 `**…**` 在后台页上原样显示成星号)。强调靠断句,不靠符号。
    detail: `量法:拿对方响应头 Date 与本机时刻相减,这次是在「${source}」这条出站上量到的。${consequence}`
      + `处置:能调的是我方这台机器 —— 确认 NTP 有没有在跑(Fly 上机器时钟由平台维护,`
      + `偏差持续存在要开工单;自托管请检查 chrony / systemd-timesyncd)。`
      + `我方时钟正常而偏差仍在,就是对方那台的钟不准,找 EliteHubz 对接人。`
      + `当前读数见后台「服务状况」页 EliteHubz 卡的「时钟偏差」行。`,
    href: SERVICES_HREF,
  };
}

/** 收掉告警用的标题:说「现在是什么」,不重复一遍「差了」。 */
export function clockSkewOkAlert(skewMs: number): OpsAlert {
  return {
    key: EH_CLOCK_ALERT_KEY,
    severity: 'warn',
    title: `EliteHubz 时钟偏差已回到 ${skewSeconds(skewMs)}(告警线 ${EH_CLOCK_ALERT_MS / 1000} 秒以内,不再提醒)`,
    detail: '',
    href: SERVICES_HREF,
  };
}

// ── 服务状况页 EliteHubz 卡上的那一行 ────────────────────────────────────────

/**
 * **纯文本**(进 antd `<Text>`,不许写 markdown 星号 —— 会原样显示成字面 `**`)。
 * 读不到记录也要出这一行:少一行与「一切正常」在页面上完全同形。
 */
export function ehClockCardLine(rec: ClockSkewRecord | null, now: number): string {
  if (!rec) {
    return '时钟偏差:尚无读数(还没有成功的出站请求 —— 目录同步 / 玩家启动 / 拉注单任一跑通后就会有)'
      + ` · 告警线 ±${EH_CLOCK_ALERT_MS / 1000} 秒,回调时间窗 ±${EH_TS_WINDOW_MS / 1000} 秒`;
  }
  const ago = fmtAgo(Math.max(0, now - Date.parse(rec.at)));
  const verdict = clockSkewBeyondWindow(rec.skewMs)
    ? '已超出回调时间窗,双方请求正在互相被拒'
    : clockSkewFailing(rec.skewMs)
      ? '超过告警线,尚未越过回调时间窗'
      : '在告警线以内,正常';
  const way = Math.abs(rec.skewMs) < EH_CLOCK_NOISE_MS ? '两边时钟基本一致' : skewWay(rec.skewMs);
  return `时钟偏差:${skewSeconds(rec.skewMs)}(${way})· ${verdict}`
    + ` · ${ago}前量于「${rec.source}」· 告警线 ±${EH_CLOCK_ALERT_MS / 1000} 秒,回调时间窗 ±${EH_TS_WINDOW_MS / 1000} 秒`;
}
