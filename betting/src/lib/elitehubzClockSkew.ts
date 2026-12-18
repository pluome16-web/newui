import 'server-only';
import { prisma } from './prisma';
import { reportCondition } from './opsAlert';
import {
  EH_CLOCK_STATE_KEY, parseClockSkew, measureClockSkew, clockSkewFailing, shouldRecordSkew,
  clockSkewAlert, clockSkewOkAlert, ehClockCardLine,
  type ClockSkewRecord,
} from './elitehubzClockSkewSpec';

/**
 * EliteHubz 时钟偏差量测的**出口**(判定在 `elitehubzClockSkewSpec.ts`,那一层无 IO、可测)。
 * 游戏接入生产就绪战役 T10,2026-09-06,PRD §3.5 / PO 决定 P-7。
 *
 * ── 一个入口 ──────────────────────────────────────────────────────────────
 * `noteClockSkew(res.headers.get('date'), '<哪条出站>')` —— 每条**出站请求**拿到响应之后调一次。
 * 今天有两个调用点(`integrations/elitehubz/client.ts` 的 `ehCall`,覆盖目录同步 / 厂牌清单 / 启动;
 * `integrations/elitehubz/betdata.ts` 的 `betdataCall`,覆盖每日注单拉取),守卫逐个钉。
 *
 * ── 三条与 `opsAlert` / `elitehubzIpWatch` 同源的口径 ────────────────────────
 * ① **绝不把异常抛回调用方**:量不出时钟偏差不该让一次目录同步、更不该让一个玩家的启动失败。
 *    失败只在服务端日志留一行。
 * ② **拿不到对方 `Date` 头就什么都不做**(不是记 0)——「没有读数」与「两边一致」是两件事,
 *    记 0 会让这一行永远绿着,而它恰恰是本项目最典型的假绿形态。
 * ③ **告警走 `reportCondition` 现成的节流与恢复**,不自己写第二套:超阈报、回到阈值内自动收掉。
 *
 * ── 进程内记忆是为了不让热路径每次都写库 ─────────────────────────────────
 * 玩家启动走的是同一条出站,高峰期每秒都可能有。记忆里存「本进程上次落库的读数与时刻」,
 * 是否要写由纯层的 `shouldRecordSkew` 判 —— **超没超阈变了一定写**(那正是要报警 / 收警的那一刻)。
 * 多实例各有各的记忆,以库里那一行为准;两个实例同时写只是互相覆盖同一个量,无害。
 */

let memo: { skewMs: number; atMs: number } | null = null;

/** 测试 / E2E 夹具用:让下一次调用一定走库。 */
export function _resetClockSkewMemoForTest(): void {
  memo = null;
}

/**
 * 记一次出站量到的时钟偏差。返回这次的读数(毫秒,正 = 对方快);拿不到对方 `Date` 头返回 null。
 *
 * **不 await 也能用**,但调用点一律 `await` —— 出站本来就在等 I/O,多等一次 upsert 不影响体感,
 * 而 floating promise 在 Next 的请求生命周期里可能被掐断(那样偏差就永远量不到)。
 */
export async function noteClockSkew(
  dateHeader: string | null | undefined,
  source: string,
  now = new Date(),
): Promise<number | null> {
  const skewMs = measureClockSkew(dateHeader, now.getTime());
  if (skewMs === null) return null; // 口径 ②:没有读数 ≠ 一致
  if (!shouldRecordSkew(memo, skewMs, now.getTime())) return skewMs;
  try {
    const rec: ClockSkewRecord = { skewMs, at: now.toISOString(), source };
    const value = JSON.stringify(rec);
    await prisma.systemState.upsert({
      where: { key: EH_CLOCK_STATE_KEY },
      update: { value },
      create: { key: EH_CLOCK_STATE_KEY, value },
    });
    const failing = clockSkewFailing(skewMs);
    if (failing) {
      console.warn(`[elitehubz] ⚠️ 时钟偏差 ${skewMs}ms(正=对方快),量于「${source}」—— 超过告警线`);
      await reportCondition(clockSkewAlert(skewMs, source), true);
    } else {
      await reportCondition(clockSkewOkAlert(skewMs), false);
    }
    memo = { skewMs, atMs: now.getTime() };
  } catch (e) {
    console.error('[elitehubz] 记录时钟偏差失败:', e instanceof Error ? e.message : e);
  }
  return skewMs;
}

/** 服务状况页 EliteHubz 卡上的那一行。读不到库也要出一行(少一行与「一切正常」同形)。 */
export async function readEhClockLine(now = Date.now()): Promise<string> {
  const row = await prisma.systemState
    .findUnique({ where: { key: EH_CLOCK_STATE_KEY }, select: { value: true } })
    .catch(() => null);
  return ehClockCardLine(parseClockSkew(row?.value), now);
}
