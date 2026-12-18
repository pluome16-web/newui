import 'server-only';
import { prisma } from './prisma';
import { reportCondition } from './opsAlert';
import { ipTopology } from './clientIp';
import {
  EH_IP_STATE_KEY, parseIpRecord, compareInboundIp, compareEgressIp, nextIpRecord, resolveEgressIp,
  inboundIpChangedAlert, inboundIpStableAlert, egressIpChangedAlert, egressIpStableAlert, ehIpCardLines,
  type IpRecord, type IpChange,
} from './elitehubzIpWatchSpec';

/**
 * EliteHubz 两端 IP 变更看门狗的**出口**(判定在 `elitehubzIpWatchSpec.ts`,那一层无 IO、可测)。
 * 游戏接入生产就绪战役 T16,2026-09-06。
 *
 * ── 两个入口 ──────────────────────────────────────────────────────────────
 * · `noteCallbackSourceIp` —— 钱包回调路由**验签通过之后**调一次(路由里只此一行;守卫钉住它
 *   不许出现在验签之前)。记 `SystemState[elitehubz:lastCallbackIp]`,新地址出现 → warn,
 *   同地址再来 → 收掉。
 * · `watchEgressIp` —— 并进 `elitehubz-status-probe`(60s 一次)而不是另开一条任务,两个理由:
 *   ① 出站 IP 只在**进程换了机器**时才会变,而调度器按库里的上次运行时间节流、进程重启不会
 *      让一条 24h 任务提前跑 —— 「启动时查一次」在调度器里没有载体;并进 60s 的拨测,
 *      配合下面的进程内记忆,等于「每个进程起来一分钟内必查一次、之后零开销」,
 *      比「每日一次」发现得早一天;
 *   ② 另开任务会改动定时任务总数,而那个数被 `docFacts` 钉在 `docs/product-architecture.md` 里,
 *      那份文档此刻在另一个会话手上(并行会话规矩:别人的在途文件不碰)。
 *   拨测被出站分类表分流(供应商关闭时不跑)时它也不跑 —— 关闭期间没有出站,不需要核对。
 *
 * ── 进程内记忆(`*Memo`)是为了让热路径零数据库开销 ───────────────────────
 * 回调路径每笔都会走到这里。记忆里存的是「本进程已经与库核对过、且确认一致」的那个值:
 * 相同就直接返回,不读库;不同(或记忆为空)才读库比对。变了之后**故意把记忆清空**,
 * 让下一笔同地址回调再走一次库、把告警收掉(口径 ②「相同则清」),之后才进入零开销状态。
 * 多实例各有各的记忆,以库里那一行为准 —— 别的实例刚记了新值时本实例只会「读到相同、收告警」,
 * 不会再告一次。
 *
 * ── 三条口径与 `opsAlert` 同源 ────────────────────────────────────────────
 * 绝不把异常抛回调用方(记不下来不该把一笔正常回调变成 500);失败只在服务端日志留一行;
 * 告警走 `reportCondition` 现成的节流与恢复,不自己写第二套。
 */

let inboundMemo: string | null = null;
let egressMemo: string | null = null;

/** 测试 / E2E 夹具用:让下一次调用重新走库。 */
export function _resetIpWatchMemoForTest(): void {
  inboundMemo = null;
  egressMemo = null;
}

async function readRecord(key: string): Promise<IpRecord | null> {
  const row = await prisma.systemState.findUnique({ where: { key }, select: { value: true } });
  return parseIpRecord(row?.value);
}

async function writeRecord(key: string, prev: IpRecord | null, next: IpRecord): Promise<void> {
  const value = JSON.stringify(next);
  if (prev && JSON.stringify(prev) === value) return; // 一模一样就不写,免得每笔回调都碰一次这一行
  await prisma.systemState.upsert({ where: { key }, update: { value }, create: { key, value } });
}

/**
 * 记一次**已通过验签**的回调来源 IP。`ip` 取不到(null)时不记 —— 「取不到」不是一个地址,
 * 把它记进去会让「取不到 → 取到了」被当成一次变化。
 */
export async function noteCallbackSourceIp(ip: string | null, now = new Date()): Promise<IpChange['kind'] | 'skipped'> {
  if (!ip) return 'skipped';
  if (ip === inboundMemo) return 'same';
  try {
    const prev = await readRecord(EH_IP_STATE_KEY.inbound);
    const change = compareInboundIp(prev, ip);
    await writeRecord(EH_IP_STATE_KEY.inbound, prev, nextIpRecord(prev, ip, change, now));
    if (change.kind === 'changed') {
      console.warn(`[elitehubz] ⚠️ 回调来源 IP 变了:${change.prev} → ${ip}(已通过验签;白名单若已配需要更新)`);
      await reportCondition(inboundIpChangedAlert(change.prev, ip, process.env.ELITEHUBZ_ALLOWED_IPS), true);
      inboundMemo = null; // 下一笔同地址回调再走一次库,把告警收掉
    } else {
      if (change.kind === 'same') await reportCondition(inboundIpStableAlert(ip), false);
      inboundMemo = ip;
    }
    return change.kind;
  } catch (e) {
    console.error('[elitehubz] 记录回调来源 IP 失败:', e instanceof Error ? e.message : e);
    return 'skipped';
  }
}

/**
 * 核对一次本站点的出站 IP(配置 / 平台注入值)与上次记录。取不到值 → `skipped`(页面上写「未配置,无法检测」)。
 * 由 `elitehubz-status-probe` 每轮调用;本进程已核对过且一致时零开销。
 */
export async function watchEgressIp(now = new Date()): Promise<{ ip: string | null; outcome: IpChange['kind'] | 'skipped' }> {
  const cur = resolveEgressIp(
    { APP_EGRESS_IP: process.env.APP_EGRESS_IP, FLY_PUBLIC_IP: process.env.FLY_PUBLIC_IP },
    ipTopology().platform,
  );
  if (!cur.ip) return { ip: null, outcome: 'skipped' };
  if (cur.ip === egressMemo) return { ip: cur.ip, outcome: 'same' };
  try {
    const prev = await readRecord(EH_IP_STATE_KEY.egress);
    const change = compareEgressIp(prev, cur.ip);
    await writeRecord(EH_IP_STATE_KEY.egress, prev, nextIpRecord(prev, cur.ip, change, now, cur.source));
    if (change.kind === 'changed') {
      console.warn(`[elitehubz] ⚠️ 我方出站 IP 变了:${change.prev} → ${cur.ip}(来源 ${cur.source})—— 要报 EliteHubz 加白名单`);
      await reportCondition(egressIpChangedAlert(change.prev, cur.ip, cur.source), true);
      egressMemo = null; // 下一轮拨测再走一次库,把告警收掉
    } else {
      if (change.kind === 'same') await reportCondition(egressIpStableAlert(cur.ip), false);
      egressMemo = cur.ip;
    }
    return { ip: cur.ip, outcome: change.kind };
  } catch (e) {
    console.error('[elitehubz] 核对出站 IP 失败:', e instanceof Error ? e.message : e);
    return { ip: cur.ip, outcome: 'skipped' };
  }
}

/** 服务状况页 EliteHubz 卡上的两行(入站 / 出站)。读不到库也要出两行 —— 「读不到」不许让整张卡少两行。 */
export async function readEhIpLines(now = Date.now()): Promise<[string, string]> {
  const rows = await prisma.systemState.findMany({
    where: { key: { in: [EH_IP_STATE_KEY.inbound, EH_IP_STATE_KEY.egress] } },
    select: { key: true, value: true, updatedAt: true },
  }).catch(() => []);
  const inboundRow = rows.find((r) => r.key === EH_IP_STATE_KEY.inbound);
  const egressRow = rows.find((r) => r.key === EH_IP_STATE_KEY.egress);
  return ehIpCardLines({
    inbound: parseIpRecord(inboundRow?.value),
    inboundSeenAt: inboundRow?.updatedAt ?? null,
    allowCsv: process.env.ELITEHUBZ_ALLOWED_IPS,
    egress: parseIpRecord(egressRow?.value),
    egressNow: resolveEgressIp(
      { APP_EGRESS_IP: process.env.APP_EGRESS_IP, FLY_PUBLIC_IP: process.env.FLY_PUBLIC_IP },
      ipTopology().platform,
    ),
    now,
  });
}
