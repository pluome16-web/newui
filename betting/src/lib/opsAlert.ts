import 'server-only';
import { prisma } from './prisma';
import {
  sendVerdict, resolveVerdict, parseState, parseFormat, formatAlertBody,
  channelStatus as specChannelStatus,
  type OpsAlert, type AlertState, type ChannelStatus,
} from './opsAlertSpec';

/**
 * 平台运维告警的**出口**(判据在 `opsAlertSpec.ts`,那一层无 IO、可测)。
 *
 * 全站**唯一**的运维告警出口。第二个出口出现的那天,节流、留痕、出站地址闸就各漏一半,
 * 而漏的那一半没有任何报错 —— 与 `mailer.ts` 第 ① 条同一判据。
 *
 * ── 三条设计口径 ──────────────────────────────────────────────────────────
 * ① **绝不把异常抛回调用方。** 调用点全在定时任务和扫链心跳上,告警发不出去
 *    不该连带打断一轮结算。失败只在服务端日志留一行。
 * ② **数据库读不出节流状态时照发。** 那恰恰是最该告警的时刻(库挂了)。
 *    宁可重复发,不可因为记不住而不发 —— 判据写在 `sendVerdict` 的注释里。
 * ③ **「没配」必须在界面上看得见**(`channelStatus`)。配置面存在、而没有任何东西
 *    在读它,是本项目定义的「假配置面」;告警通道尤其危险 —— 界面显示正常、
 *    实际一条都发不出,与"通道正常但一直没有故障"在页面上完全同形。
 */

const TIMEOUT_MS = 8_000;
const STATE_PREFIX = 'opsalert:';

/**
 * 通道状态。判据在纯层(`opsAlertSpec.channelStatus`),这里只是把 `process.env` 喂进去 ——
 * 服务状况页要读同一个判据,而那条路径引不动带 `server-only` 的本文件。
 */
export function channelStatus(env: NodeJS.ProcessEnv = process.env): ChannelStatus {
  return specChannelStatus(env);
}

async function readState(key: string): Promise<AlertState | null> {
  try {
    const row = await prisma.systemState.findUnique({ where: { key: STATE_PREFIX + key }, select: { value: true } });
    return parseState(row?.value);
  } catch {
    return null; // 库挂了 → 当成首次 → 照发(口径 ②)
  }
}

async function writeState(key: string, state: AlertState | null): Promise<void> {
  try {
    if (state === null) {
      await prisma.systemState.deleteMany({ where: { key: STATE_PREFIX + key } });
      return;
    }
    const value = JSON.stringify(state);
    await prisma.systemState.upsert({
      where: { key: STATE_PREFIX + key },
      create: { key: STATE_PREFIX + key, value },
      update: { value },
    });
  } catch { /* 记不住不影响这一次已经发出去的告警 */ }
}

async function post(url: string, body: Record<string, unknown>): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!res.ok) {
      console.error(`[opsAlert] webhook 返回 ${res.status}`);
      return false;
    }
    return true;
  } catch (e) {
    console.error('[opsAlert] webhook 发送失败:', e instanceof Error ? e.message : e);
    return false;
  }
}

/**
 * 报一次告警。同一个 `key` 在恢复之前会按 severity 的间隔重复提醒,不会每轮都发。
 * 返回值只用于测试与日志,调用方不必处理。
 */
export async function fireAlert(alert: OpsAlert): Promise<'sent' | 'throttled' | 'no-channel' | 'failed'> {
  const ch = channelStatus();
  if (!ch.configured) return 'no-channel';

  const prev = await readState(alert.key);
  const verdict = sendVerdict(prev, Date.now(), alert.severity);
  if (!verdict.send) return 'throttled';

  const minutesOpen = prev ? Math.round((Date.now() - prev.firstAt) / 60_000) : undefined;
  const body = formatAlertBody(parseFormat(process.env.OPS_ALERT_FORMAT), alert, verdict.kind, minutesOpen);
  const ok = await post((process.env.OPS_ALERT_WEBHOOK ?? '').trim(), body);
  // 发失败**不写状态** —— 否则这一次的失败会把下一轮也节流掉,故障期反而更安静。
  if (!ok) return 'failed';
  await writeState(alert.key, verdict.nextState);
  return 'sent';
}

/**
 * 报「这件事好了」。只有真的发过告警才会发恢复通知 —— 否则收到的人会去找一条
 * 根本不存在的告警。恢复后状态清空,下次再出问题按首次处理(立即发,不受节流)。
 */
export async function clearAlert(key: string, title: string): Promise<'sent' | 'noop' | 'no-channel'> {
  const ch = channelStatus();
  if (!ch.configured) return 'no-channel';
  const prev = await readState(key);
  if (!resolveVerdict(prev)) return 'noop';
  const body = formatAlertBody(
    parseFormat(process.env.OPS_ALERT_FORMAT),
    { key, severity: 'warn', title, detail: '' },
    'resolved',
  );
  await post((process.env.OPS_ALERT_WEBHOOK ?? '').trim(), body);
  await writeState(key, null);
  return 'sent';
}

/**
 * 「有问题就报、没问题就报恢复」的合并写法。绝大多数看门狗都是这个形状,
 * 各写一遍的话必然有人只写了报警那一半 —— 于是故障恢复之后告警一直挂着,
 * 下一次真出事反而被当成「那条还没消」。
 */
export async function reportCondition(
  alert: OpsAlert,
  failing: boolean,
): Promise<void> {
  if (failing) await fireAlert(alert);
  else await clearAlert(alert.key, alert.title);
}
