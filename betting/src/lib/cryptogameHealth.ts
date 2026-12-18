import 'server-only';
import { syncGameCover } from './upstreamCover';
import { prisma } from './prisma';
import { CRYPTOGAME_PROVIDER } from './providerGames';
import { cgReconPost } from '@/integrations/cryptogame/client';
import { newlyOpenedCodes, type UpstreamGame } from './upstreamCatalog';
import { cgApiBase, cgConfigured } from '@/integrations/cryptogame/signing';
import { ensureProviderIntegration } from './providerIntegration';
import { readEpochAlert } from './cryptogameRecon';
import { evalHealthTransition, DOWN_THRESHOLD, httpFailureKind, type HealthState, type HealthTransition, type ProbeFailureKind } from './providerProbeSpec';
import { readProviderHealthOrEmpty, writeProviderHealth } from './providerHealthStore';

// 游戏方**可用性感知**(r12-A1/A2 落地,2026-07-30)。
//
// 背景:联调期间对方服务停过一次,我方全然不知 —— 表现为所有对账拉取静默失败,
// 排查很久才定位到是对方侧。对方按我方请求上线了免签名状态页与上下架事件,
// 并建议:30–60s 拨测、连续 3 次失败判不可用;事件有分钟级窗口盲区,要求保留
// `game/list.enabled` 低频轮询兜底。本模块就是这两条的实现。
//
// 两条口径:
// ① **对方的上下架写 `upstreamEnabled`,绝不写 `enabled`** —— 后者是我方运营的决定。
// ② **只对响应里明确出现的游戏行动**。我方目录里有、对方清单里没有的,只告警不翻状态:
//    一次残缺响应(分页/字段变形)若被当成"全部下架",整个游戏厅会静默消失。

// 拨测状态机与状态形状 2026-09-04 搬进 `providerProbeSpec.ts`(纯模块,两家共用;阈值未动)。
// 这里 re-export 是为了存量 import 不断;新代码直接从 spec 取。
export { DOWN_THRESHOLD, evalHealthTransition } from './providerProbeSpec';
export type { HealthState, HealthTransition } from './providerProbeSpec';

const HEALTH_ALERT_KEY = 'cryptogame:health:alert';
const GAMESYNC_ALERT_KEY = 'cryptogame:gamesync:alert';

/** 状态行的存取走共享存取点(`providerHealthStore`),键仍是历史上的 `cryptogame:health`。 */
async function readState(): Promise<HealthState> {
  return readProviderHealthOrEmpty(CRYPTOGAME_PROVIDER);
}

async function writeState(s: HealthState): Promise<void> {
  await writeProviderHealth(CRYPTOGAME_PROVIDER, s);
}

/**
 * 状态页拨测一轮(挂在调度器上,60s 间隔)。
 *
 * 免签名 GET `/provider/status`(对方 r12-A1);`code:0 && status:'UP'` 才算活着 ——
 * 只看 HTTP 200 不够:网关/反代在对方进程死掉时也可能替它回 200。
 */
export async function probeProviderStatus(now = new Date()): Promise<HealthTransition | null> {
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 快照就位,cgConfigured() 的同步判定才可信(D-07)
  if (!cgConfigured() || !cgApiBase()) return null; // 未接入环境 no-op,不制造假告警

  let ok = false;
  let error: string | undefined;
  // 4xx / 5xx 分两类报(2026-09-05 task-19,与 EliteHubz 同一处置)——「拨不通」有两种,
  // 处置人完全不同:对方拒收我方这次请求 = 找研发,对方自己炸了 = 找对方。数同类,不是只修出事的那家。
  let errorKind: ProbeFailureKind = 'unknown';
  try {
    const res = await fetch(`${cgApiBase()}/provider/status`, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
    if (!res.ok) {
      error = `HTTP ${res.status}`;
      errorKind = httpFailureKind(res.status);
    } else {
      const body = (await res.json()) as { code?: number; data?: { status?: string } };
      ok = body.code === 0 && body.data?.status === 'UP';
      if (!ok) error = `code=${body.code} status=${body.data?.status}`;
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    errorKind = 'theirSide';
  }

  const prev = await readState();
  const t = evalHealthTransition(prev, ok, now, error, errorKind);
  await writeState(t.next);

  if (t.wentDown) {
    const msg = `连续 ${DOWN_THRESHOLD} 次拨测失败(${error}),判定游戏方不可用 @ ${now.toISOString()}`;
    await prisma.systemState.upsert({
      where: { key: HEALTH_ALERT_KEY },
      update: { value: msg }, create: { key: HEALTH_ALERT_KEY, value: msg },
    });
    console.error(`[cryptogame] ⚠️ ${msg} —— 此期间对账拉取会失败属预期,玩家侧回调由对方发起、不经此通道`);
  }
  if (t.recovered) {
    await prisma.systemState.deleteMany({ where: { key: HEALTH_ALERT_KEY } });
    console.log(`[cryptogame] ✅ 游戏方恢复可用(不可用起点 ${prev.downSince})`);
  }
  return t;
}

export interface GameSyncResult {
  checked: number;
  /** 本轮翻转的游戏(code → 新的对方状态)。 */
  changed: { code: string; upstreamEnabled: boolean }[];
  /** 我方目录里有、对方清单里没有的 —— **只告警不翻状态**(见文件头口径②)。 */
  missingFromTheirs: string[];
  /** 对方清单里**已开放**、我方目录里没有的(真新游戏,人工决定是否引入)。 */
  unknownToUs: string[];
  /** 本轮跟随对方改掉的游戏名(玩家大厅可见,所以要留痕)。 */
  renamed: { code: string; from: string; to: string }[];
  /** 本轮换了封面的游戏。 */
  coversUpdated: string[];
  /** 封面拉取失败的(地址不合规 / 拉不到 / 超限),带原因。 */
  coversSkipped: string[];
}

/**
 * `game/list.enabled` 低频轮询兜底(10 分钟)。
 *
 * 主信源本应是 `/recon/changes`(**勘误 2026-08-07:该端点从未实现,轮询是唯一信源**) 的 GAME_ENABLED/DISABLED 事件,但对方 r12-A2 明说:
 * 其进程重启窗口内(分钟级)的变更**不产生事件**,要求我方保留此轮询 —— 所以这不是
 * 临时方案,是对方契约的一部分。
 */
export async function syncUpstreamGames(): Promise<GameSyncResult | null> {
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 快照就位,cgConfigured() 的同步判定才可信(D-07)
  if (!cgConfigured() || !cgApiBase()) return null;

  const list = await cgReconPost<{ gameCode?: string; enabled?: boolean; name?: string; coverUrl?: string }[]>(
    '/provider/game/list', {},
  );
  const theirs = new Map<string, UpstreamGame>();
  for (const g of Array.isArray(list) ? list : []) {
    if (g?.gameCode) {
      theirs.set(String(g.gameCode), {
        enabled: g.enabled === true,
        // **空名不写**:对方一次坏响应不该把玩家大厅里的名字刷成空白。
        name: typeof g.name === 'string' && g.name.trim() ? g.name.trim() : undefined,
        coverUrl: typeof g.coverUrl === 'string' && g.coverUrl.trim() ? g.coverUrl.trim() : undefined,
      });
    }
  }
  // 空清单整体不信:与"残缺响应不翻状态"同一个理由,一次坏响应不该把全部游戏判成下架
  if (theirs.size === 0) {
    return { checked: 0, changed: [], missingFromTheirs: [], unknownToUs: [], renamed: [], coversUpdated: [], coversSkipped: [] };
  }

  const ours = await prisma.providerGame.findMany({
    where: { provider: CRYPTOGAME_PROVIDER },
    select: { code: true, externalCode: true, upstreamEnabled: true, name: true },
  });

  const result: GameSyncResult = {
    checked: ours.length, changed: [], missingFromTheirs: [], unknownToUs: [],
    renamed: [], coversUpdated: [], coversSkipped: [],
  };
  const ourExternal = new Set(ours.map((o) => o.externalCode));

  for (const o of ours) {
    const their = theirs.get(o.externalCode);
    if (their === undefined) { result.missingFromTheirs.push(o.code); continue; }
    if (their.enabled !== o.upstreamEnabled) {
      // ⚠️ **时间锚必须跟着翻**(2026-08-29 修):此前这里只写 `upstreamEnabled`,
      // 于是 `missingSince` 恒为 null → `missingDays()` 返回 null →
      // `gameStateOf` 的 `long` 判据永远为假 → **这 12 款游戏永远停在「维护中」,
      // 升级不到「疑似退市」**,运营永远等不到提醒、也就永远不会去确认退市;
      // 列表里那句「已 N 天不在清单」也一并不显示。EliteHubz 那侧一开始就打了锚,
      // 只有这条路漏了 —— 两条同步路径必须同口径,漏一条就是那一批游戏的状态机断了。
      //
      // 这个 if 本身就是「状态翻转的那一刻」,所以不需要 EliteHubz 那边额外的
      // `upstreamEnabled: true` 限定:翻 false = 首次消失 → 打锚;翻 true = 回来 → 清锚。
      await prisma.providerGame.update({
        where: { code: o.code },
        data: { upstreamEnabled: their.enabled, missingSince: their.enabled ? null : new Date() },
      });
      result.changed.push({ code: o.code, upstreamEnabled: their.enabled });
      console.log(`[cryptogame] 对方${their.enabled ? '上架' : '下架'}了 ${o.code}(轮询兜底捕获)`);
    }
    // **名称以对方为准**(2026-07-31 用户拍板):对方改名不再需要我方改代码发版。
    // 玩家大厅显示的就是这个字段,所以空名不写(上面已过滤),改名要留痕。
    if (their.name && their.name !== o.name) {
      await prisma.providerGame.update({ where: { code: o.code }, data: { name: their.name } });
      result.renamed.push({ code: o.code, from: o.name, to: their.name });
      console.log(`[cryptogame] 对方改名 ${o.code}:「${o.name}」→「${their.name}」`);
    }
    // 封面:下载后自托管(不外链)。拉不到只跳过并记原因,绝不让整轮同步失败。
    if (their.coverUrl) {
      const r = await syncGameCover(o.code, their.coverUrl);
      if (r.result === 'updated') result.coversUpdated.push(o.code);
      else if (r.result === 'skipped') result.coversSkipped.push(`${o.code}: ${r.reason ?? ''}`);
    }
  }
  // **只把「对方已开放且我方没有」算成新游戏**(2026-07-31 对方回函澄清后修)。
  //
  // 对方的 `game/list` **一直返回全量游戏**,每款带 per-operator 的 `enabled` ——
  // 判开放只看 `enabled`,不看它出没出现在清单里。我方原来按「清单里有、我方目录没有」
  // 判新增,于是 `threedragons`(在清单里但对我方 enabled=false)被**每 10 分钟报一次
  // 「对方新增」,永远不停**。生产上这条告警已经常亮。
  //
  // 常亮的告警等于没有告警,而且更糟:真的有新游戏开放时,它会被埋在同一条永远红着的
  // 消息里,没人会再去看。判据:**告警的条件必须是「异常」,不能是「正常状态的一部分」。**
  result.unknownToUs.push(...newlyOpenedCodes(theirs, ourExternal));

  if (result.missingFromTheirs.length || result.unknownToUs.length) {
    const msg = `目录不对齐 @ ${new Date().toISOString()}:`
      + (result.missingFromTheirs.length ? ` 我有对方无 ${result.missingFromTheirs.join(',')}(未翻状态,需人工核)` : '')
      + (result.unknownToUs.length ? ` 对方新增 ${result.unknownToUs.join(',')}(未自动引入)` : '');
    await prisma.systemState.upsert({
      where: { key: GAMESYNC_ALERT_KEY },
      update: { value: msg }, create: { key: GAMESYNC_ALERT_KEY, value: msg },
    });
  } else {
    await prisma.systemState.deleteMany({ where: { key: GAMESYNC_ALERT_KEY } });
  }
  return result;
}

/**
 * 后台展示用:当前健康态 + 三条告警原文(null = 无告警)。
 *
 * **纪元告警是 2026-08-06 补进来的**:它此前写进 SystemState 后全仓零读者,
 * 而它代表的是「唯一会自动给玩家打钱的机制已经停了」。同一批还把它接到了服务状况页
 * (`scheduler` 的 `cryptogame-orphan-sweep.degradedOf`)—— 两处都要,因为两处的读者不同:
 * 运营开的是结算页,值班看的是服务状况页。
 */
export async function providerHealthView(): Promise<{
  state: HealthState; healthAlert: string | null; gameSyncAlert: string | null;
  epochAlert: string | null; upstreamDisabled: string[];
}> {
  const [state, alert, sync, epoch, disabled] = await Promise.all([
    readState(),
    prisma.systemState.findUnique({ where: { key: HEALTH_ALERT_KEY } }),
    prisma.systemState.findUnique({ where: { key: GAMESYNC_ALERT_KEY } }),
    readEpochAlert(),
    prisma.providerGame.findMany({ where: { provider: CRYPTOGAME_PROVIDER, upstreamEnabled: false }, select: { code: true } }),
  ]);
  return {
    state,
    healthAlert: alert?.value ?? null,
    gameSyncAlert: sync?.value ?? null,
    epochAlert: epoch,
    upstreamDisabled: disabled.map((d) => d.code),
  };
}
