import 'server-only';
import { runtimeNotices, clockNotices, type RuntimeNotice } from './deploymentConfig';
import { ipHealthVerdict, ipHealthFromRequest, ipHealthDetail, ipHealthTitle, IP_SAMPLE_SIZE, IP_SAMPLE_WINDOW_DAYS, FLY_CLIENT_IP_TITLE, flyClientIpDetail } from './ipHealthSpec';
import { secretHealthNotice } from './secretHealthSpec';
import { oneTimeOpsNotices } from './oneTimeOpsSpec';
import { probeOneTimeOps } from './oneTimeOps';
// 扫描实现搬到 `secretHealth.ts`,与定时看门狗**共用同一份**(2026-09-02)——
// 两处各写一遍必然出现「页面说 6 条读不出来、告警一声不吭」这种自相矛盾。
import { scanSecrets } from './secretHealth';
import { headers } from 'next/headers';
import { clientIpWithSource, ipTopology } from './clientIp';
import { flyClientIpMissing } from './clientIpSpec';
import { ehDemoStateNow } from './ehDemo';
import { getProviderIntegration } from './providerIntegration';
import { ELITEHUBZ_PROVIDER } from './providerGames';
import {
  PROVIDER_PROBES, PROBE_SERVICE_KEY_PREFIX, healthStateKey, parseHealthState, probeVerdict, ehChannelVerdict,
} from './providerProbeSpec';
import { UNSUPPORTED_SINKS, UNSUPPORTED_SERVICE_KEY, unsupportedVerdict } from './providerUnsupportedSpec';
import { readUnsupportedStates } from './providerUnsupported';
import { INBOUND_REJECT_SINKS, INBOUND_REJECT_SERVICE_KEY, inboundRejectVerdict } from './providerInboundRejectSpec';
import { readInboundRejectStates } from './providerInboundReject';
import { RISK_EVAL_SERVICE_KEY, riskEvalVerdict } from './riskEvalSignalSpec';
import { readRiskEvalStates } from './riskEvalSignal';
import { CONTRACT_DEVIATION_SINKS, CONTRACT_DEVIATION_SERVICE_KEY, contractDeviationVerdict } from './providerContractDeviationSpec';
import { readContractDeviationStates } from './providerContractDeviation';
import { readEhIpLines } from './elitehubzIpWatch';
import { readEhClockLine } from './elitehubzClockSkew';
import { PROVIDER_CAPS } from './providerCapabilities';
import { prisma } from './prisma';
import { readSignerAuthFailure } from './signerAuth';
import { signerAuthNotice } from './signerAuthSpec';
import { withdrawalConfig } from './withdrawals';
import { liveNetworks } from './custody';
import { networkConfig, familyOf } from './networks';
import { chainLagSeconds, classifyLag, worseStatus, worstChainLag, lagStatusLabel } from './chainLagSpec';
import { classifyCron, type CronOutcome } from './cronSpec';
import { centralReconState, CENTRAL_RECON_JOB_KEY, type CentralReconTally } from './centralReconSpec';
import { tenantLotteryRow, LOTTERY_TICK_KEY, type TenantLotteryCounts } from './tenantCronSpec';
import { isStaleSettling, isStaleClosed, settlingFactsOf, STALE_CLOSED_MS, STALE_ENTERED_MS, STALE_SETTLING_MS, type SettlingBetAggRow } from './lotteryTickSpec';
import { areaSummaryText, areaBreakdown, areaOf, JOB_AREAS } from './jobAreas';
import { cacheFaceStats, HIT_RATE_MIN_RPM } from './versionedCache';
import { dbLoadSnapshot } from './dbLoadStats';
import type { Tenant, DepositNetwork } from '@prisma/client';

// Operational service-health model. Enumerates the long-running processes the
// platform needs and derives up/warn/down from heartbeats, so a watcher/signer
// dying (as happened) is visible instead of silently dropping deposits/payouts.
//
// Heartbeats (SystemState / ChainCursor updatedAt, refreshed each tick/poll):
//   watch:lastTick      → chain watcher (deposits scan + payout confirm) — platform-wide
//   signer:<tenantId>   → that tenant's payout signer polled /api/internal/payouts
//   ChainCursor.updatedAt → per-(tenant,network) last deposit scan pass

export type SvcStatus = 'up' | 'warn' | 'down' | 'na';

const UP_MS = 90_000;          // tick/poll interval is 15s → healthy within 6 ticks
const WARN_MS = 10 * 60_000;   // degraded; beyond → down

// supervisor: which process supervisor (pm2 / systemd / …) is keeping this process
// alive, self-reported by the process in its heartbeat. null = unmanaged (no
// auto-restart on crash). Answers "if it dies, will it come back?" — the half the
// heartbeat (which only says "alive now") can't. Detection: not the app guessing;
// each process reports its own `SUPERVISOR` env (see ecosystem.config.js / workers).
export interface Health { status: SvcStatus; lastSeenMs: number | null; supervisor?: string | null }
const NA: Health = { status: 'na', lastSeenMs: null, supervisor: null };

// A heartbeat value is a supervisor name unless it's a legacy/unmanaged sentinel.
export function supervisorOf(value: string | null | undefined): string | null {
  return value && value !== 'ok' && value !== 'unmanaged' ? value : null;
}

export function classify(updatedAt: Date | null | undefined): Health {
  if (!updatedAt) return { status: 'down', lastSeenMs: null };
  const age = Date.now() - updatedAt.getTime();
  return { status: age < UP_MS ? 'up' : age < WARN_MS ? 'warn' : 'down', lastSeenMs: age };
}

async function heartbeat(key: string): Promise<Health> {
  const row = await prisma.systemState.findUnique({ where: { key } }).catch(() => null);
  return { ...classify(row?.updatedAt), supervisor: supervisorOf(row?.value) };
}

export interface Service extends Health {
  key: string; name: string; scope: 'platform' | 'tenant'; command: string; detail: string;
  /**
   * **谁来跑这个进程。**(2026-09-02)
   *
   * 此前这个语义**编码在 command 字符串里** —— 不该由租户跑的就写成
   * `(由平台扫链服务承载)`,前端再用 `command.startsWith('(')` 反推。
   * 后果是租户后台的服务状况页**根本看不到扫链命令**:自托管形态没开时,
   * 那一行连命令都不显示,而运营正需要它(实例重启后心跳没起来,页面上无处可查怎么起)。
   *
   * · `tenant`   —— 租户自己跑,页面给出可复制的命令
   * · `platform` —— 平台跑,**命令照样给出**但标明「由平台运行」:知道它是什么,
   *                 与知道该不该自己去起,是两件事
   * · `none`     —— 压根不是一个可启动的进程(应用内置读数),或**故意不给命令**
   *                 (人工打款模式:给了就会有人照着去起一个本来就不该跑的东西)
   */
  runBy: 'tenant' | 'platform' | 'none';
  /**
   * 这一行自带的状态标签词(2026-09-04 task-08)。不设 = 页面按四态套常驻进程那套(运行中 / 延迟 / 停止 / 未启用)。
   * 游戏方拨测行必须设:它的 `na` 是「运营主动关了所以不拨」、`warn` 是「拨测停摆」、`down` 是「对方不可用」——
   * 套常驻进程的词会写成「未启用 / 延迟 / 停止」,与同一行的说明自相矛盾(2026-08-06 定时任务表实撞过同形)。
   */
  statusLabel?: string;
  /**
   * 说明之下再各占一行的补充读数(2026-09-06 T16;EliteHubz 卡的「入站最近来源 IP / 出站 IP」)。
   * 不并进 `detail`:那一行是一句话的结论,而这两行是两个会各自变化的量,合成一句会长到没人读。
   */
  lines?: string[];
}

// Who OWNS the app-server + chain-watcher depends on deployment mode:
//   • self-host (DEPLOYMENT_MODE=instance): the tenant runs them → they are the
//     tenant's own services (shown in the tenant backoffice).
//   • central-hosted (default): the platform runs one shared set → platform services
//     (shown only in the platform backoffice; the tenant sees their EFFECT via the
//     per-tenant deposit-scan card, not the platform process itself).
const SELF_HOSTED = process.env.DEPLOYMENT_MODE === 'instance';
const INFRA_SCOPE: 'platform' | 'tenant' = SELF_HOSTED ? 'tenant' : 'platform';

const APP: Service = {
  key: 'app', name: '应用服务器', scope: INFRA_SCOPE, status: 'up', lastSeenMs: 0,
  command: 'npm run start', runBy: SELF_HOSTED ? 'tenant' : 'platform',
  detail: '本页能打开即表示应用与数据库在线',
  supervisor: supervisorOf(process.env.SUPERVISOR),
};

export async function watcherService(): Promise<Service> {
  const hb = await heartbeat('watch:lastTick');
  return {
    key: 'watcher', name: '充值到账 / 扫链服务', scope: INFRA_SCOPE, ...hb,
    command: 'npm run worker',
    runBy: SELF_HOSTED ? 'tenant' : 'platform',
    detail: '扫描各链充值到账 + 确认链上出款;停止则充值不会入账、出款不会确认。'
      + '与「定时任务调度循环」是同一个进程的两条循环 —— 一条命令同时起两条,不要起两次',
  };
}

// 数据库压力与缓存命中(§3.3 水位)。这张卡回答的是 PRD 那句「只有当水位说
// 进程内缓存不够时才引 Redis」—— 所以它必须从第一天就在,而不是出了问题再补。
// 计数是**本进程自启动以来**的(进程内缓存本来就是每实例一份);黄灯判据:
// 任一面样本量足够(≥1000 次)而命中率 < 50% —— 说明键太散或 TTL 太短,缓存白装。
// 「正常的不许黄」:样本量小(刚启动/低流量)不判,否则这行永远黄着,整页没人看。
export function dbLoadService(): Service {
  const faces = cacheFaceStats();
  const load = dbLoadSnapshot();
  const faceText = faces.map((f) => {
    const total = f.hits + f.misses;
    if (total === 0) return `${f.name} —`;
    const pct = Math.round((f.hits / total) * 100);
    // 流量不够时**只报数字、不下结论**,并注明原因 —— 否则运营看到 "0%" 会以为坏了
    return `${f.name} ${pct}%${f.readsPerMinute < HIT_RATE_MIN_RPM ? '(流量低,不判)' : ''}`;
  }).join(' · ');
  // ⚠️ **先过流量门槛再判命中率**(2026-08-31 修)。原判据是「累计读 ≥1000 且命中率 <50%」——
  // 而闲置实例几天下来自然攒够 1000 次冷读,于是这张卡**永远黄着**,
  // 正是本项目明令禁止的形态。实测同一套缓存密集读时命中率 100%,
  // 生产低流量下 0~25% —— 两者的差别是流量,不是缓存好坏。
  const lowHit = faces.filter((f) =>
    f.readsPerMinute >= HIT_RATE_MIN_RPM && f.hits + f.misses >= 1000 && f.hits / (f.hits + f.misses) < 0.5);
  return {
    key: 'dbLoad', name: '数据库压力 / 缓存', scope: INFRA_SCOPE,
    status: lowHit.length > 0 ? 'warn' : 'up', lastSeenMs: 0,
    // command 留空 = 卡片不渲染「启动命令 + 心跳」行:这不是一个可启动的进程,
    // 是应用进程自己的读数 —— 守护状态如实继承应用进程的(计数器就活在里面)。
    command: '', runBy: 'none',
    detail: lowHit.length > 0
      ? `缓存命中率过低(且流量足够,不是"读得太稀"造成的):${lowHit.map((f) => f.name).join('、')} —— 该查键形态或考虑共享缓存`
      : `查询约 ${load.perMinute} 次/分钟(本进程)· 缓存命中率:${faceText || '(尚无缓存面)'}`,
    supervisor: supervisorOf(process.env.SUPERVISOR),
  };
}

/**
 * EliteHubz 启动走的是哪条通道 + 近 24h 的两个数(2026-09-04 task-07,盘点 #2)。
 *
 * 盘点时的形态:租户上架 222 款、30 天 25 次启动、钱包流水为 0 —— 而没有任何一页能读出这是
 * 「试玩通道(不经钱包,流水本来就该是 0)」还是「真钱通道(启动一直 500)」。这一行把三样并排:
 * 通道名 · 启动次数 · 钱包回调笔数,运营一眼能读出「试玩下 25 次启动」或「真钱下 25 次启动、0 笔回调」。
 *
 * **纯信息行,一律不标黄**:两种通道都是正常状态 —— 「试玩」在开发环境是常态,按它标黄这一行会永远黄着,
 * 而一页里只要有一行永远黄的,整页就没人看了。状态只用 `na`(未接入 / 开不了新局 → 这张表里叫
 * 「未启用」,含义吻合)与 `up`。**不许用 `warn`**:服务卡的 `warn` 文案是给常驻进程心跳写的「延迟」,
 * 套到通道上是自相矛盾的话。
 *
 * ⚠️ **2026-09-05(task-20 追加,PO 验收当场发现)**:此前这一行**全程不读连接开关** ——
 * 供应商被关闭时它照样写「运行中 · 通道:真钱 · 近 24h 启动 3 次」,而玩家一局都开不了;
 * 旁边那张拨测卡同时写着「未拨测:后台连接开关已关闭」。**两张卡讲同一家,一张说关了、一张说运行中。**
 * 现在判定收进纯层 `providerProbeSpec.ehChannelVerdict`,与拨测行共用同一句
 * 「为什么开不了新局」(`providerClosedWhy`)。那两个数**关着也照常算**:它们是过去 24 小时的历史。
 *
 * 通道读的是与 `/start` 传 `Demo` **同一个函数**(`ehDemoStateNow`),不在这里另判 env。
 * 「启动」按铸出的启动令牌数,「回调」按无缝钱包落库的交易数(`/auth`、`/balance` 不落库,数不到)。
 */
export async function ehChannelService(): Promise<Service> {
  const base = {
    key: 'ehChannel', name: 'EliteHubz 游戏启动通道', scope: 'platform' as const,
    // 守护状态如实继承应用进程的(与「数据库压力」卡同一处理):这行读数活在应用进程里,
    // 写 null 会渲染成「未守护」—— 运营会去找一个不存在的进程来守护(2026-09-04 实机看见)。
    lastSeenMs: null, command: '', runBy: 'none' as const, supervisor: supervisorOf(process.env.SUPERVISOR),
  };
  const integration = await getProviderIntegration(ELITEHUBZ_PROVIDER);
  const since = new Date(Date.now() - 24 * 3_600_000);
  const [demo, launches, callbacks, ipLines, clockLine] = await Promise.all([
    ehDemoStateNow(),
    prisma.providerGameToken.count({ where: { provider: ELITEHUBZ_PROVIDER, createdAt: { gte: since } } }).catch(() => null),
    prisma.providerTransaction.count({ where: { provider: ELITEHUBZ_PROVIDER, createdAt: { gte: since } } }).catch(() => null),
    readEhIpLines(), // 入站最近来源 IP / 出站 IP 两行(T16);读不到库也出两行
    readEhClockLine(), // 时钟偏差一行(T10);读不到库也出一行 —— 少一行与「一切正常」同形
  ]);
  const lines = [...ipLines, clockLine];
  // 判定在纯层(`providerProbeSpec.ehChannelVerdict`,喂数据跑,两个方向各有断言);
  // 这里只取数。**开关那一格必须传进去** —— 2026-09-05 PO 验收实撞:这张卡不读开关,
  // 供应商关着它还写「运行中 · 通道:真钱」,而旁边的拨测卡写着「后台连接开关已关闭」。
  const v = ehChannelVerdict({
    state: integration.state,
    disabledReason: integration.disabledReason,
    configured: integration.configured,
    channel: demo.channel,
    launches,
    callbacks,
  });
  return { ...base, status: v.status, detail: v.detail, lines };
}

/**
 * 「游戏方打来了我方没有实现的动词」一行(供应商接入面 task-09,盘点 #5)。
 *
 * 盘点时的形态:EliteHubz 承诺的「未实现动词收到即拒 + 告警」,那个告警**只是一行 `console.log`**;
 * cryptogame 与 PP 的未知动词分支**连日志都没有**。对方哪天开始用 Adjust / Reserve / PromoWin,
 * 三家都是零信号,直到玩家投诉 —— 而 Fly 上日志不留,事后连查都没得查。
 *
 * **一行,不是每家一行**:常态是三家都没收到,三行都在说「没收到」是纯噪音(task-08 已经在这一页
 * 放了三行拨测 + 一行通道,再加三行就没人看了)。哪一家收到了,写在说明列里。
 *
 * 与旁边那三行拨测**语义不同,别混**:拨测答「对方活没活」,这一行答「对方在用我方没实现的能力」。
 * 两者都绿的时候什么都不用做;这一行黄了要去找对方对口径,拨测红了要去催对方修服务。
 *
 * **计数为 0 是常态,不许因此常亮** —— 判据是时间窗(近 24h 收到过才黄),窗口滑过去自己变绿。
 * 判定在纯层 `unsupportedVerdict`(喂数据跑,两个方向各有断言),这里只取数。
 */
export async function providerUnsupportedService(scope: 'platform' | 'tenant'): Promise<Service> {
  const byProvider = await readUnsupportedStates(Object.keys(UNSUPPORTED_SINKS));
  const v = unsupportedVerdict({ byProvider, now: Date.now() });
  return {
    key: UNSUPPORTED_SERVICE_KEY, name: '游戏方未实现动词', scope,
    status: v.status, statusLabel: v.label, detail: v.detail,
    // 读数活在应用进程里,不是可启动的进程:不给命令、守护状态如实继承应用进程的(与拨测行同一处理)
    lastSeenMs: null, command: '', runBy: 'none', supervisor: supervisorOf(process.env.SUPERVISOR),
  };
}

/**
 * 「游戏方的钱包回调在进门之前就被拒了」一行(2026-09-15,战役「三方游戏修复」T01 · 盘点 #14)。
 *
 * 签名错 / 时间戳超窗 / IP 不在白名单 / 未配置 / 非 JSON —— 此前只打一行日志,对方回调主机时钟一偏,
 * 全部下注回调被拒,唯一信号是玩家投诉。
 *
 * **只在平台视图出现**:被拒时还认不出是哪个玩家(鉴权没过),也就说不出影响了哪个租户 ——
 * 这件事整个是平台级的,处置(核时钟 / 白名单 / 密钥 / 部署开关)也只有平台做得了。
 * 与旁边「游戏方未实现动词」**语义不同,别合并**:那一行是对方进了门、在用我方没实现的能力。
 * 判定在纯层 `inboundRejectVerdict`,这里只取数。
 */
export async function providerInboundRejectService(): Promise<Service> {
  const byProvider = await readInboundRejectStates(Object.keys(INBOUND_REJECT_SINKS));
  const v = inboundRejectVerdict({ byProvider, now: Date.now() });
  return {
    key: INBOUND_REJECT_SERVICE_KEY, name: '游戏方回调被拒', scope: 'platform',
    status: v.status, statusLabel: v.label, detail: v.detail,
    // 读数活在应用进程里,不是可启动的进程:不给命令、守护状态如实继承应用进程的(与未实现动词行同一处理)
    lastSeenMs: null, command: '', runBy: 'none', supervisor: supervisorOf(process.env.SUPERVISOR),
  };
}

/**
 * 「风控判定」一行(2026-09-18,战役「风控与审计整改」T07 · 盘点 #15)。
 *
 * 下注 / 大额中奖 / 充值 / 退单的风控判定出错、提现风控标记写不进去,此前全被空 `catch` 吞掉 ——
 * 风控某一环坏了,这一页照样全绿,而「零告警」与「玩家都很守规矩」在风控页上长得一模一样。
 *
 * **两个视图都有,各读各的**:租户视图只读**本租户**那一个键(默认形态是自托管,租户必须看得到;
 * 中心托管下影响的也是他的玩家),平台视图读全部租户、说明列点名是哪个租户。
 * 判定在纯层 `riskEvalVerdict`(近 24h 出过错 → 黄,两个方向各有断言),这里只取数。
 */
export async function riskEvalService(
  view: { scope: 'tenant'; tenantId: string } | { scope: 'platform'; tenants: Array<{ id: string; slug: string }> },
): Promise<Service> {
  const ids = view.scope === 'tenant' ? [view.tenantId] : view.tenants.map((t) => t.id);
  const states = await readRiskEvalStates(ids);
  const byTenant = view.scope === 'tenant'
    ? { 本站: states[view.tenantId] ?? null }
    : Object.fromEntries(view.tenants.map((t) => [t.slug, states[t.id] ?? null]));
  const v = riskEvalVerdict({ byTenant, now: Date.now() });
  return {
    key: RISK_EVAL_SERVICE_KEY, name: '风控判定', scope: view.scope,
    status: v.status, statusLabel: v.label, detail: v.detail,
    // 读数活在应用进程里,不是可启动的进程:不给命令、守护状态如实继承应用进程的(与供应商信号那几行同一处理)
    lastSeenMs: null, command: '', runBy: 'none', supervisor: supervisorOf(process.env.SUPERVISOR),
  };
}

/**
 * 「游戏方回调写法与对接文档不一致、我方按兼容口径照常处理了」一行(2026-09-15 T01 · D-258)。
 *
 * **单独成行,不并进「回调被拒」**(按后台规范「同一个枚举值在两张表里含义不同时,标签要各写各的」):
 * 被拒那一行的黄是「对方进不来、钱没动」,这一行的黄是「对方进来了、钱照常处理了,但写法要去函问」——
 * 两种黄的处置方向相反,并成一行分档显示的话,运营看到黄会先以为钱没进。
 * 只在平台视图:去函与收紧口径都是平台的动作,租户运营无从处置。判定在纯层 `contractDeviationVerdict`。
 */
export async function providerContractDeviationService(): Promise<Service> {
  const byProvider = await readContractDeviationStates(Object.keys(CONTRACT_DEVIATION_SINKS));
  const v = contractDeviationVerdict({ byProvider, now: Date.now() });
  return {
    key: CONTRACT_DEVIATION_SERVICE_KEY, name: '游戏方契约偏离', scope: 'platform',
    status: v.status, statusLabel: v.label, detail: v.detail,
    lastSeenMs: null, command: '', runBy: 'none', supervisor: supervisorOf(process.env.SUPERVISOR),
  };
}

/**
 * 三家游戏供应商**在线拨测**各一行(供应商接入面 task-08,盘点 #4;PO 2026-09-04 答:cryptogame 应该在跑,
 * 那一行是真故障,该红就红)。**平台与租户都看得到** —— 此前 cryptogame 连败一个月的信号只在平台的结算页里。
 *
 * 清单来自 `providerProbeSpec.PROVIDER_PROBES`(每家一行,守卫按 `*_PROVIDER` 常量逐个钉);判定在纯层 `probeVerdict`,
 * 这里只取数:四态开关(`getProviderIntegration`)+ `SystemState[<provider>:health]`。
 * 与 task-07 的「EliteHubz 游戏启动通道」并列、语义不同:那行讲通道,这行讲对方活没活。
 *
 * 租户视图多一个**本租户作用域**的数:该供应商在本站上架了几款 —— 拨测结果是平台级事实,但「对本站玩家有没有影响」
 * 要按租户答(`tenantGame` 带 `tenantId`)。两边都不读任何带租户的表来算拨测状态本身。
 */
export async function providerProbeServices(view: { scope: 'platform' } | { scope: 'tenant'; tenantId: string }): Promise<Service[]> {
  const providers = Object.keys(PROVIDER_PROBES);
  const rows = await prisma.systemState.findMany({
    where: { key: { in: providers.map(healthStateKey) } },
    select: { key: true, value: true, updatedAt: true },
  }).catch(() => []);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const now = Date.now();
  return Promise.all(providers.map(async (p): Promise<Service> => {
    const integ = await getProviderIntegration(p);
    const row = byKey.get(healthStateKey(p));
    const health = parseHealthState(row?.value);
    const v = probeVerdict({
      provider: p, state: integ.state, disabledReason: integ.disabledReason,
      health, healthAt: health && row ? row.updatedAt : null, now,
    });
    let detail = v.detail;
    if (view.scope === 'tenant') {
      const prefix = PROVIDER_CAPS[p]?.codePrefix;
      const published = prefix
        ? await prisma.tenantGame.count({ where: { tenantId: view.tenantId, published: true, gameCode: { startsWith: `${prefix}:` } } }).catch(() => null)
        : null;
      detail += published === null ? '' : published > 0 ? ` · 本站上架该供应商 ${published} 款` : ' · 本站未上架该供应商的游戏(对本站玩家无影响)';
    }
    return {
      // 名字里只放供应商键:lib 不许引厂商展示名模块(`test/gameHall.test.ts` 钉着「分厅只影响怎么逛」);
      // 人话名由接口层贴(`api/admin/services/route.ts` 的 `withProviderNames`,与供应商控制台路由同一做法)
      key: `${PROBE_SERVICE_KEY_PREFIX}${p}`, name: `游戏方在线拨测 · ${p}`, scope: view.scope,
      status: v.status, statusLabel: v.label, detail,
      // 读数活在应用进程里,不是可启动的进程:不给命令、守护状态如实继承应用进程的(与「通道」卡同一处理)
      lastSeenMs: null, command: '', runBy: 'none', supervisor: supervisorOf(process.env.SUPERVISOR),
    };
  }));
}

// 定时任务循环(批六第二段 §3.2 拆分后)。心跳独立于 watch:lastTick ——
// 拆分前一个心跳同时代表两件事;拆开后仍共用的话,「任务循环挂了而扫链活着」
// 会让这一页恒绿(单任务停摆有 per-job 判据,**整条循环挂掉**必须有自己的信号)。
export async function jobsLoopService(audience: 'platform' | 'tenant' = INFRA_SCOPE): Promise<Service> {
  const hb = await heartbeat('jobs:lastTick');
  // 「涉及哪些业务」由注册表算出来(2026-09-12 PO 定),**不在这里手写一份清单** ——
  // 原来写的是「返水/返佣/对账/审计等」,那个「等」字底下压着 42 条任务,
  // 而运营要问的恰恰是「它停了我哪块业务会停」。手写的清单还必然漂(加任务没人回来改这句)。
  const { JOBS } = await import('./scheduler');
  const keys = JOBS.map((j) => j.key);
  // ── 两个后台各写各的文案(2026-09-12 PO 定「租户也要加这张卡」)────────────────
  // **不是同一句话搬两遍**:平台后台那句「停止则下方任务表整体停摆」指的是同页下方那张
  // 42 行的任务表,而**租户后台没有那张表**(它只在 platform scope 渲染)——
  // 搬过去就是让租户去找一个不存在的东西。租户要的是另一个答案:「我的哪块业务会停」。
  // 这与 admin-design 那条「同一个枚举值在两张表里含义不同时,标签要各写各的」同源。
  // 勘误(2026-09-18 T10,D-307):「租户后台没有那张表」只在中心托管下仍成立(那里租户只有六合彩一行);
  // 自托管实例的租户页现在也有全量任务表。租户版文案照旧不提「下方任务表」—— 中心托管下那句仍指向不存在的东西,
  // 而实例里不提也不说错,所以两种形态共用这一版,不再拆。
  const detail = audience === 'platform'
    ? `驱动全部定时任务;停止则下方任务表整体停摆。${areaSummaryText(keys)}。`
      + '与「充值到账 / 扫链服务」是同一个进程的两条循环 —— 一条命令同时起两条,不要起两次'
    // 租户版**不提另一张卡**:中心托管下那张「充值到账 / 扫链服务」被 scope 过滤挡在租户后台之外,
    // 提了就是指向一张他看不到的卡。谁来起由 `runBy` 与页面分组表达,这里只回答「停了会怎样」。
    : `${SELF_HOSTED ? '这台实例上的' : '平台统一运行的'}定时任务调度;`
      + '它停了,你的返水计提、优惠发放、VIP 礼金、对账会一起暂停 —— '
      + '玩家侧不会报错,只是不发。'
      + `${areaSummaryText(keys)}。`;
  return {
    // scope 在租户视图里表达的是「要不要显示给他」,「谁来跑」由 `runBy` 表达
    // (先例:游戏方拨测卡也是 scope:'tenant' 追加进来的,而那是对方的服务)。
    key: 'jobsLoop', name: '定时任务调度循环', scope: audience === 'tenant' ? 'tenant' : INFRA_SCOPE, ...hb,
    command: 'npm run worker',
    runBy: SELF_HOSTED ? 'tenant' : 'platform',
    detail,
    lines: areaBreakdown(keys).map((a) => `${a.label}:${a.count} 条`),
  };
}

// Scan freshness for the tenant's ENABLED networks only. We deliberately ignore
// cursors for networks not in liveNetworks(): a network that was once scanned but
// is no longer enabled (e.g. a stale ARBITRUM mainnet cursor) must not drag a tenant
// whose active chain (ARBITRUM_SEPOLIA) is being scanned fine down to "stopped".
async function depositScanHealth(tenantId: string, live: DepositNetwork[]): Promise<Health & { statusLabel?: string }> {
  if (!live.length) return NA;

  // ── 没有热地址 = 无事可扫,不是「停了」(2026-08-11 修的假红)────────────
  // 扫链只扫「近期有充值意图」的地址(省节点用量)。一个租户暂时没人打算充值时,
  // 扫描直接跳过、游标不动 —— 而本函数的判据正是「游标新不新」,于是那一刻起
  // 卡片就一路走到「已停止」。**玩家不活跃的租户会长期挂一个假红灯**,
  // 而后台规范写着「一页里有一行永远红的,整页就没人看了」,真信号会被埋掉。
  //
  // 进程本身死没死由**平台级的扫链心跳卡片**回答(`watch:lastTick`),
  // 所以这里返回 `na` 不会盖掉真故障 —— 两张卡各答各的问题。
  const hot = await prisma.depositAddress.count({ where: { tenantId, watchUntil: { gt: new Date() } } });
  if (hot === 0) return NA;

  const [cursors, statuses] = await Promise.all([
    prisma.chainCursor.findMany({ where: { tenantId, network: { in: live } }, select: { network: true, updatedAt: true } }),
    prisma.chainScanStatus.findMany({ where: { tenantId, network: { in: live } }, select: { network: true, lagSeconds: true, lagMeasuredAt: true } }),
  ]);
  if (!cursors.length) return { status: 'down', lastSeenMs: null }; // enabled but never scanned
  const oldest = cursors.reduce((a, c) => (a.updatedAt < c.updatedAt ? a : c)).updatedAt;
  const fresh = classify(oldest);

  // ── 叠加「落后多久」(2026-09-13,PRD deposit-scan-idle-cursor-and-lag §3.2)──────────
  // 上面那条答「有没有在走」,这条答「走得够不够快」。只看上面那条的话,扫链从几天前的游标
  // 往回追时每轮都在写游标 → 卡片是绿的,而玩家的钱要晚几个小时才被看见(当日线上实撞)。
  // 两条取更坏;口径全在 `chainLagSpec`,资金对账页读同一份。
  const nowMs = Date.now();
  const worst = worstChainLag(live.map((network) => {
    const st = statuses.find((s) => s.network === network);
    return {
      label: networkConfig(network).label,
      seconds: chainLagSeconds({
        family: familyOf(network), lagSeconds: st?.lagSeconds ?? null, lagMeasuredAt: st?.lagMeasuredAt ?? null,
        cursorUpdatedAt: cursors.find((c) => c.network === network)?.updatedAt ?? null, nowMs,
      }),
    };
  }));
  if (!worst) return fresh;
  const byLag = classifyLag(worst.seconds);
  // 落后不比新鲜度更坏 → 按原判定(含「· 几秒前」)显示。
  if (byLag === 'up' || worseStatus(byLag, fresh.status) === fresh.status) return fresh;
  // 标签跟着「这一档为什么变色」走:落后导致的黄 / 红写「落后 X 分钟 · 链名」,
  // 不套常驻进程那句「延迟 · 刚刚」—— 游标明明刚写过,那句与事实打架。
  return { ...fresh, status: byLag, statusLabel: lagStatusLabel(worst.seconds, worst.label) };
}

// Tenant-scoped view: the services that affect THIS tenant's money flow.
/**
 * `cron` / `selfHosted`(2026-09-18 战役「六合彩结算吞吐」T10,D-307 / D-308,PRD `2026-09-18-cron-visibility-by-deploy-mode`):
 * 定时任务按部署形态分给谁看 ——
 * · 自托管实例:全部定时任务(与平台页同一份 `cronHealth()`,实例里全局 = 本租户);
 * · 中心托管:只有「六合彩封盘与开奖」一行,数字只算本租户(`tenantLotteryCronRow`,实时查),
 *   **绝不调 `cronHealth()`** —— 那是全平台的状态,会把别的租户的滞留、首例错误带给本租户
 *   (`test/tenantCronVisibility.test.ts` 钉着)。
 * 租户概览的「定时任务」那一格读的也是这里的 `cron`,两处同一个取数源。
 */
export async function tenantServiceHealth(tenant: Tenant): Promise<{ services: Service[]; cron: CronRow[]; selfHosted: boolean; notices?: RuntimeNotice[] }> {
  const cfg = withdrawalConfig(tenant);
  const live = liveNetworks(tenant);
  const hasPayout = cfg.payoutNetworks.length > 0;
  // M1(人工打款)= 本租户**故意不跑**签名器。不区分的话这张卡永远是红的,
  // 而长期红着的牌等于没有牌 —— 运营学会忽略它之后,M2 租户真挂了也没人看。
  const manual = cfg.payoutMode === 'MANUAL';

  const [watcher, jobsLoop, scan, signer, queued, authFail] = await Promise.all([
    watcherService(),
    jobsLoopService('tenant'),
    depositScanHealth(tenant.id, live),
    hasPayout && !manual ? heartbeat(`signer:${tenant.id}`) : Promise.resolve(NA),
    hasPayout ? prisma.transaction.count({ where: { tenantId: tenant.id, type: 'WITHDRAWAL', payoutStatus: 'QUEUED' } }) : Promise.resolve(0),
      // 「签名器在敲门但进不来」的记录(2026-09-01)—— 与心跳一起取,两者合起来才分得出三态。
    hasPayout && !manual ? readSignerAuthFailure(tenant.id) : Promise.resolve(null),
  ]);

  const all: Service[] = [
    APP,
    watcher,
    // jobsLoop **不放这里**:中心托管下它的 scope 是 'platform',下面那道过滤会把它挡掉,
    // 而租户恰恰需要它 —— 见过滤之后那段注释。
    {
      key: 'depositScan', name: '本租户充值扫描', scope: 'tenant', ...scan,
      // Deposit scanning IS the chain-watcher process, so it shares its supervisor.
      supervisor: watcher.supervisor,
      // **命令一律给出**,谁来跑由 runBy 表达。此前中心化形态下这里写成
      // `(由平台…承载)`,于是页面上连命令都看不到 —— 而实例重启后心跳没起来时,
      // 运营正是在这一页找「怎么把它起回来」。
      command: 'npm run worker', runBy: SELF_HOSTED ? 'tenant' : 'platform',
      detail: live.length ? `启用链:${live.join('、')}` : '未启用加密充值',
    },
  ];
  if (hasPayout) {
    all.push({
      key: 'signer', name: manual ? '出款打款方式' : '自动出款签名器', scope: 'tenant', ...signer,
      // M1 下这行**不能**留着签名器的启动命令 —— 那正是「照着卡片去修一个本来就不该跑的东西」。
      // M1 下**不给命令**(runBy: 'none')—— 给了就会有人照着去起一个本来就不该跑的东西。
      command: manual ? '' : 'npm run payout:signer',
      runBy: manual ? 'none' : 'tenant',
      detail: manual
        ? `人工打款模式(M1):放行后在「提现审核」页用自有钱包打款并回填哈希。当前 ${queued} 笔待打款`
        : signer.status === 'up' ? `在线,待打款 ${queued} 笔`
          // **三态,不是两态**(2026-09-01):没在跑 / 在敲门但没配密钥 / 在敲门但密钥不对。
          // 后两种是**一分钟能修好的配置错**,而此前它们和「人家不想用」长得一模一样。
          : (() => {
            const n = signerAuthNotice(authFail);
            return n ? `${n.title} —— ${n.detail}` : `未在线,${queued} 笔待打款将积压(私钥在租户侧,需租户自行运行)`;
          })(),
    });
  }
  // Tenant backoffice shows ONLY the tenant's own services. In central-hosted mode the
  // app-server + chain-watcher are platform-owned (INFRA_SCOPE='platform') and drop out
  // here — the tenant still sees their effect via the deposit-scan card. In self-host
  // mode those are the tenant's own (INFRA_SCOPE='tenant') and stay.
  const services = all.filter((s) => s.scope === 'tenant');
  // **定时任务调度循环:租户也要看得到**(2026-09-12 PO 定)。追加在过滤之后,与拨测卡同一个先例 ——
  // 它同样不是「谁来跑」的问题,而是「停了谁会疼」的问题。
  //
  // 2026-09-12 实撞的缺口就在这里:中心托管下这张卡的 scope 是 'platform',被上面那道过滤挡掉,
  // 于是**平台的 worker 停了一整天、玩家返水一分没计提,而租户打开自己的后台看到的全是绿的** ——
  // 他能看到的只有「本租户充值扫描」,那张卡只反映扫链那条循环。
  // 「租户动不了它」不等于「租户不需要知道」:动不了的东西也要知道是它坏了,否则只能等玩家来投诉。
  services.push(jobsLoop);
  // 三家游戏方在线拨测:租户也要看得到(盘点 #4 的核心诉求),追加在过滤之后 —— 它不是「谁来跑」的问题
  services.push(...await providerProbeServices({ scope: 'tenant', tenantId: tenant.id }));
  // 未实现动词也要租户看得到:对方在用我方没实现的能力时,先受影响的是该租户的玩家(流程走不完)
  services.push(await providerUnsupportedService('tenant'));
  // 风控判定出错(T07):只读本租户的计数 —— 键按会话里的租户取,不接受任何外来的租户参数
  services.push(await riskEvalService({ scope: 'tenant', tenantId: tenant.id }));
  // 运行期提醒(env 缺配 / 时钟 / 取不到客户端 IP)说的是**这个实例**的毛病。
  // 中心托管下实例是平台跑的,租户看了也动不了,所以只给平台;
  // **自托管租户是自己跑这套** —— 不给的话,那些提醒对他们等于不存在
  // (而它们恰恰全是「不报错、只是能力静默消失」那一类)。判据是谁在跑,不是谁在看。
  const cron = await tenantCronRows(tenant);
  if (!SELF_HOSTED) return { services, cron, selfHosted: false };
  return { services, cron, selfHosted: true, notices: await runtimeNoticesAll() };
}

/** 租户看到的定时任务行。分支只按部署形态走,中心托管那一支不许碰全平台的 `cronHealth()`。 */
async function tenantCronRows(tenant: Tenant): Promise<CronRow[]> {
  if (SELF_HOSTED) return cronHealth();
  return [await tenantLotteryCronRow(tenant)];
}

export interface CronRow {
  key: string; name: string; intervalMs: number;
  status: SvcStatus; running: boolean; ok: boolean | null;
  /**
   * 非 null = 这一轮跑完了但没干成事。**必须出现在这个接口上**:
   * `status` 只有四态,而 `warn` 对常驻进程的意思是「心跳延迟」——
   * 页面的状态标签正是照那个意思写死的。不把这一位透出去,降级的行会顶着
   * 「延迟」两个字,而同一行的说明写着「跑完了但没干成」,自相矛盾
   * (2026-08-06 实机验收当场撞到:单测断言 status/detail 都对,只有打开页面才看得见)。
   */
  degraded: string | null;
  lastRunAt: string | null; detail: string;
  /** 这条任务属于哪块业务(`jobAreas.JOB_AREA`)。运营扫这一列就知道「它停了谁会疼」;
   *  没登记显示「未归类」—— **不给兜底域**,兜底会让漏登记永远不被发现。 */
  area: string;
  /**
   * 状态格的标签词(T10)。只有中心托管租户那一行六合彩会带(「待录号」「卡住」「取不到」…):
   * 它的说明说的是本租户的期次,标签要跟着说同一件事。不带 = 按 `cronSpec.cronStatusLabel` 的四态套。
   */
  statusLabel?: string | null;
}

/**
 * 全部定时任务的运行状态。
 * (勘误 2026-09-12:原文写「21 条定时任务」,而注册表此刻是 42 条 —— 手写的计数必漂,
 *  这正是同一批新加的 `jobAreas` 要解决的问题。数量一律从 `JOBS` 算,别再往这里写数字。)
 *
 * **清单来自调度器注册表本身**(`JOBS`),不是这里手抄一份 —— 手抄的那份必然漂移,
 * 而漂移的形态是「新加的任务在这一页看不见」,也就是它悄悄停了没人知道。
 *
 * 判定口径在 `cronSpec.ts`(无 IO,单测直接喂数据跑),这里只负责取数。
 */
export async function cronHealth(): Promise<CronRow[]> {
  const { JOBS } = await import('./scheduler');
  const rows = await prisma.systemState.findMany({
    where: { key: { in: JOBS.map((j) => `cron:${j.key}`) } },
    select: { key: true, value: true, updatedAt: true },
  }).catch(() => []);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const now = Date.now();
  return JOBS.map((j) => {
    const row = byKey.get(`cron:${j.key}`) ?? null;
    const v = classifyCron(row, j.intervalMs, now);
    const a = areaOf(j.key);
    const base = { key: j.key, name: j.name, intervalMs: j.intervalMs, area: a ? JOB_AREAS[a] : '未归类', ...v };
    if (j.key === CENTRAL_RECON_JOB_KEY) {
      const override = centralReconRowOverride(row, v.status, v.running, v.degraded);
      if (override) return { ...base, ...override };
    }
    return base;
  });
}

/**
 * 「自托管中心链上对账」那一行的说明与状态词覆盖(T16,D13)。
 *
 * `classifyCron` 是给全部 42 条任务通用的四态判据,不知道 summary 里装的是什么业务数据 ——
 * 它给的「正常:每 X 运行一次…」这句通用文案盖不住「无实例 / 无对象不许绿」「说明显示四个数」
 * 这两条 central-recon 专属的要求(与 `tenantLotteryCronRow` 给六合彩那一行 `statusLabel` 同一
 * 先例:通用判据管四态与「停没停」,业务专属的文案在各自的数据源上另算,再覆盖回通用行)。
 *
 * 只在**这一轮有可信的三态计数**时覆盖:
 * - `status==='up' && !running`:上一轮成功、且没有降级 —— 通用文案会写「正常」,
 *   而 objects/instances 为 0 时那其实是「没查过」,必须换成「无实例/无对象」;
 * - `status==='warn' && degraded`:上一轮成功但「不一致 > 0」触发了降级 —— 颜色仍按
 *   `cronDegraded['central-recon']`(不变),但说明改成四个数(核不了的数量現在只在这里
 *   显示,不再单独触发黄,D-470 ②)。
 * 其余状态(从未运行 / 已停止 / 执行失败 / 正在运行 / 单纯延迟)保留通用文案 ——
 * 那些是「这一轮有没有跑」的信号,比三态计数更该优先被看到。
 */
function centralReconRowOverride(
  row: { updatedAt: Date; value: string | null } | null,
  status: SvcStatus, running: boolean, degraded: string | null,
): { detail: string; statusLabel?: string | null; status?: SvcStatus } | null {
  if (!row || running) return null;
  if (!(status === 'up' || (status === 'warn' && degraded))) return null;
  let outcome: CronOutcome | null = null;
  try {
    const v = JSON.parse(row.value ?? '') as CronOutcome;
    if (v && typeof v.ok === 'boolean') outcome = v;
  } catch { outcome = null; }
  if (!outcome || !outcome.ok) return null;
  const s = (outcome.summary ?? {}) as Partial<CentralReconTally> & { instances?: unknown };
  if (typeof s.instances !== 'number' || typeof s.objects !== 'number'
    || typeof s.consistent !== 'number' || typeof s.mismatched !== 'number'
    || typeof s.unresolvable !== 'number' || typeof s.pending !== 'number') return null;
  const st = centralReconState({
    instances: s.instances, objects: s.objects, consistent: s.consistent,
    mismatched: s.mismatched, unresolvable: s.unresolvable, pending: s.pending,
  });
  // 无实例 / 无对象:这不是「查过、没问题」,改成灰色「未启用」同档 —— 不许绿
  // (盘点 #10「空集判真」)。有对象时颜色仍按调用方传入的 `status`(可能是黄)。
  return { detail: st.detail, statusLabel: st.statusLabel, status: st.statusLabel ? 'na' : status };
}

/**
 * 中心托管下租户那一行「六合彩封盘与开奖」(T10,PRD §3.2)。两层:
 * ① 全局那一行的运行状态(`cron:lottery-tick`,调度表里只有一条)与上一轮「结算能力用满没有」;
 * ② **本租户**三类停着的期次,打开页面时实时查 —— 判据与定时任务结果里那份同一组函数、同一组阈值。
 * 为什么实时查、不读任务结果:结果落库时整段 JSON 被截到 2000 字(`scheduler.ts`),把「每个租户几期」
 * 塞进去,租户一多整段就被截坏(PRD §3.4)。
 * 查询失败 → 那一行黄「状态暂时取不到」,**不许绿**(`counts: null` 交给纯层)。
 */
export async function tenantLotteryCronRow(tenant: Tenant): Promise<CronRow> {
  const { JOBS } = await import('./scheduler');
  const job = JOBS.find((j) => j.key === LOTTERY_TICK_KEY);
  const now = new Date();
  const [row, counts] = await Promise.all([
    prisma.systemState.findUnique({ where: { key: `cron:${LOTTERY_TICK_KEY}` }, select: { value: true, updatedAt: true } }).catch(() => null),
    tenantLotteryStaleCounts(tenant.id, now).catch(() => null),
  ]);
  const intervalMs = job?.intervalMs ?? 60_000;
  const v = tenantLotteryRow({ row, intervalMs, now: now.getTime(), counts });
  const a = areaOf(LOTTERY_TICK_KEY);
  return { key: LOTTERY_TICK_KEY, name: job?.name ?? LOTTERY_TICK_KEY, intervalMs, area: a ? JOB_AREAS[a] : '未归类', ...v };
}

/** 本租户三类停着的期次数。**每条查询都带 `tenantId`**(走 `@@index([tenantId, status])`)。 */
async function tenantLotteryStaleCounts(tenantId: string, now: Date): Promise<TenantLotteryCounts> {
  const [staleClosed, staleEntered, settling] = await Promise.all([
    // 起算点按开奖日期平移(与定时任务同一个 `isStaleClosed`,PRD 2026-09-24 §3.5):先取超集再逐期判。
    prisma.lotteryDraw.findMany({
      where: { tenantId, status: 'CLOSED', closeAt: { lte: new Date(now.getTime() - STALE_CLOSED_MS) } },
      select: { closeAt: true, drawDate: true },
    }).then((rows) => rows.filter((d) => isStaleClosed(d, now)).length),
    prisma.lotteryDraw.count({ where: { tenantId, status: 'ENTERED', enteredAt: { lte: new Date(now.getTime() - STALE_ENTERED_MS) } } }),
    prisma.lotteryDraw.findMany({ where: { tenantId, status: 'SETTLING' }, select: { id: true, tenantId: true, updatedAt: true } }),
  ]);
  // 「最近一次进展」与定时任务同一口径(`settlingFactsOf` + `isStaleSettling`):按 (期次, 注单状态) 聚合 settledAt 最大值。
  const agg = settling.length === 0 ? [] : await prisma.lotteryBet.groupBy({
    by: ['drawId', 'status'],
    where: { tenantId, drawId: { in: settling.map((d) => d.id) } },
    _max: { settledAt: true }, _count: { _all: true },
  });
  const rows: SettlingBetAggRow[] = agg.map((r) => ({ drawId: r.drawId, status: r.status, maxSettledAt: r._max.settledAt, count: r._count._all }));
  const staleSettling = settlingFactsOf(settling, rows).filter((d) => isStaleSettling(d, now, STALE_SETTLING_MS)).length;
  return { staleClosed, staleEntered, staleSettling };
}

export interface TenantRow {
  slug: string; name: string;
  /** `statusLabel`:落后导致变色时的标签词(「落后 X 分钟 · 链名」),见 `depositScanHealth`。 */
  cryptoDeposit: boolean; live: string[]; depositScan: Health & { statusLabel?: string };
  hasPayout: boolean; signer: Health; queuedPayouts: number;
  /** M1:该租户声明走人工打款,不跑签名器 —— 平台矩阵据此显示「人工打款」而不是红。 */
  manualPayout: boolean;
}

// Platform-wide view: platform services + a per-tenant service matrix.
/**
 * 数据库**会话**时区(`SHOW timezone` 的原样返回)。查不到返回 null ——
 * 查询失败与「配成了别的时区」是两件事,判定层要分得开(否则任何连接抖动都会亮一条时区红)。
 */
async function dbTimeZone(): Promise<string | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ TimeZone: string }>>`SHOW timezone`;
    const v = rows[0] ? Object.values(rows[0])[0] : null;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/**
 * 取最近若干条会话看有没有记下来源 IP。判定口径在 `ipHealthSpec`(纯函数、有单测)。
 *
 * 取「最近 N 条」而不是「最近 N 天」:实例刚上线时按天取会长期取到零条,
 * 而按条取只要有人登录过就能下结论。样本不足时由判定层自己闭嘴,不在这里判。
 */
async function ipNotices(): Promise<RuntimeNotice[]> {
  // **只看最近 N 天**(2026-08-31 补)。不限时间的话,改配置**之前**建的那批空 IP 会话
  // 会让这条提醒一直挂着 —— 而取样的是玩家会话,运营自己登录后台不算数,
  // 于是"配好了、刷新了、还是黄的,而我做什么都没用"。实撞过一次。
  const since = new Date(Date.now() - IP_SAMPLE_WINDOW_DAYS * 86400_000);
  const rows = await prisma.session.findMany({
    where: { createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' }, take: IP_SAMPLE_SIZE, select: { ip: true },
  });
  const sample = ipHealthVerdict(rows.length, rows.filter((r) => !r.ip).length);
  // **再看当前这次请求自己有没有 IP**(2026-08-31 补)。只看会话样本时,
  // 「登录太少(样本不足)」与「历史上有过一条带 IP 的会话」这两种情况都会让它静默,
  // 而 2026-08-31 实测的生产环境正好同时命中:没配 TRUSTED_PROXY,页面上却没有提醒。
  // 渲染本页的这次请求就是一次真实入站请求 —— 它取不到 IP,结论当场成立,零样本。
  const h = headers();
  const { ip, source } = clientIpWithSource(h);
  const notices: RuntimeNotice[] = [];
  // 「跑在 Fly 上却没收到 Fly-Client-IP」——2026-09-05 那次修复里唯一没能当场实测的假设,
  // 接到这里让它自己说话(理由见 ipHealthSpec 里那段)。它与下面那条是两件事:
  // 这条说的是"取到的这个值可不可信",下面那条说的是"到底取没取到"。
  if (flyClientIpMissing(ipTopology(), source)) {
    notices.push({ key: 'FLY_CLIENT_IP', level: 'warn', title: FLY_CLIENT_IP_TITLE, detail: flyClientIpDetail(source) });
  }
  const v = ipHealthFromRequest(ip, sample);
  if (!v.degraded) return notices;
  // 标题走 `ipHealthTitle` —— **写死那一句会在配置修好之后变成假话**:
  // 当前请求已经取得到 IP 了,页面却还在说「本实例取不到客户端 IP」。
  notices.push({ key: 'CLIENT_IP', level: 'warn', title: ipHealthTitle(v), detail: ipHealthDetail(v) });
  return notices;
}

export async function platformServiceHealth(): Promise<{ platform: Service[]; tenants: TenantRow[]; cron: CronRow[]; notices: RuntimeNotice[] }> {
  const [watcher, jobsLoop, ehChannel, providerRows, unsupportedRow, inboundRejectRow, deviationRow, tenants] = await Promise.all([
    watcherService(),
    jobsLoopService('platform'),
    ehChannelService(),
    providerProbeServices({ scope: 'platform' }),
    providerUnsupportedService('platform'),
    providerInboundRejectService(),
    providerContractDeviationService(),
    prisma.tenant.findMany({ orderBy: { createdAt: 'asc' } }),
  ]);
  // 风控判定(T07):平台视图读全部租户的计数,说明列点名租户
  const riskEvalRow = await riskEvalService({ scope: 'platform', tenants });
  const rows = await Promise.all(tenants.map(async (t): Promise<TenantRow> => {
    const cfg = withdrawalConfig(t);
    const live = liveNetworks(t);
    const hasPayout = cfg.payoutNetworks.length > 0;
    const manual = cfg.payoutMode === 'MANUAL';
    const [scan, signer, queued] = await Promise.all([
      depositScanHealth(t.id, live),
      hasPayout && !manual ? heartbeat(`signer:${t.id}`) : Promise.resolve(NA),
      hasPayout ? prisma.transaction.count({ where: { tenantId: t.id, type: 'WITHDRAWAL', payoutStatus: 'QUEUED' } }) : Promise.resolve(0),
    ]);
    // Deposit scan runs inside the chain-watcher process → shares its supervisor.
    return { slug: t.slug, name: t.name, cryptoDeposit: live.length > 0, live, depositScan: { ...scan, supervisor: watcher.supervisor }, hasPayout, signer, queuedPayouts: queued, manualPayout: manual };
  }));
  return {
    // 「回调被拒」排在 EliteHubz 通道卡之后、拨测行之前:通道 → 进门 → 对方活没活 → 进门后用了什么能力。
    // 「契约偏离」紧跟「未实现动词」:两者都是「进了门之后对方怎么用我方」,放一起看。
    // 「风控判定」紧跟两条进程卡之后:它是租户业务路径上的信号,与供应商那几行无关,不插进它们中间。
    platform: [APP, watcher, jobsLoop, riskEvalRow, dbLoadService(), ehChannel, inboundRejectRow, ...providerRows, unsupportedRow, deviationRow], tenants: rows, cron: await cronHealth(),
    // 运行期提醒 = 环境变量类 + **时钟类**(ADR-42 批二)。
    // 时钟这两条要真去问一次进程和数据库,不能只看 env:`TZ` 没设时进程跟着机器走,
    // 而数据库会话时区压根不在 env 里 —— 只查 env 的话,最该喊的那种情况恰好一声不吭。
    notices: await runtimeNoticesAll(),
  };
}

/** 运行期提醒的**唯一产出口**(平台视图与自托管租户视图共用)。
 *  各拼一遍的话,新增一条提醒只会想起改一处 —— 表现是自托管的运维少看到一条。 */
async function runtimeNoticesAll(): Promise<RuntimeNotice[]> {
  return [
    ...runtimeNotices(process.env),
    ...clockNotices({
      processOffsetMin: new Date().getTimezoneOffset(),
      dbTimeZone: await dbTimeZone(),
    }),
    // 「本实例取不取得到客户端 IP」(2026-08-30)。**按实测判,不查环境变量** ——
    // `TRUSTED_PROXY=1` 只说明我方打算信 XFF,不说明那个头真的来了;
    // 反过来没开这个开关也可能有反代在发 x-real-ip。env 回答不了这个问题。
    ...(await ipNotices()),
    // 「库里的密文现在还解不解得开」(2026-08-31)。**这是本轮暴露的根本缺口**:
    // 那 6 条废掉的密文是靠一次顺手做的清点发现的,没有任何东西在定期问这个问题。
    // 解不开就等于丢了,而失败完全静默 —— 要等有人碰托管/发信/客服/AI 才显形。
    ...(await secretNotices()),
    // 「一次性运维动作做没做完」(2026-09-14,PRD 2026-09-13-one-time-ops-watch)。
    // 回填 / 迁移 / 物化 / 手工建索引漏跑时零信号 —— 2026-09-13 远端连漏四条,全靠截图发现。
    // **打开页面现算**,不读巡检任务的上一轮结果:读上一轮的话「做完刷新即消失」不成立。
    // 探针逐条 try,一条查不了只让那一条显示「判不了」,不会让整页塌。
    ...oneTimeOpsNotices(await probeOneTimeOps()),
  ];
}

/**
 * 扫每个租户 config 里的密文,逐条试解,解不开的计数。
 *
 * **逐条 try,不让一条失败中止整轮** —— 中止的话就退化成"连有几条都不知道",
 * 而条数正是运维要的那个数(2026-08-31 迁移脚本上犯过同一个错)。
 * **不解密任何内容出来用**:只关心"解不解得开",明文一律丢弃。
 */
async function secretNotices(): Promise<RuntimeNotice[]> {
  let scan;
  try {
    scan = await scanSecrets();
  } catch {
    return []; // 查库失败不该让整个服务状况页塌掉;库的问题另有专门的行在报
  }
  const notice = secretHealthNotice(scan);
  return notice ? [{ key: 'secrets.unreadable', ...notice }] : [];
}
