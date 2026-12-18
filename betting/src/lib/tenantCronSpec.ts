/**
 * 中心托管下,租户后台「服务状况」页「与本租户相关的定时任务」那一行的口径层(纯函数:无 IO、无 `server-only`)。
 * 战役「六合彩结算吞吐」T10 · PRD `docs/prd/2026-09-18-cron-visibility-by-deploy-mode.md` §3.2(D-307 / D-308)。
 *
 * ── 为什么要有这一行 ────────────────────────────────────────────────────────
 * 整个产品默认是租户自己部署,而六合彩「卡住 / 积压」那盏灯原来只长在平台后台:自托管实例里没有平台
 * 管理员、没人看得到;中心托管下租户概览读的是全局任务状态,**别的租户的期次卡住,本租户也亮黄**,
 * 点进服务状况页又什么都看不到。PO 定(D-308):中心托管下这几档平台也不看,只给租户看自己的。
 *
 * ── 两层,各答各的问题 ──────────────────────────────────────────────────────
 * ① **任务本身跑没跑** —— 读全局 `cron:lottery-tick` 那一行,但**先剥掉它的降级原因**再判:
 *    那句原因说的是全平台(可能是别的租户的期次),拿它判的话别人的滞留会让本租户亮黄。
 *    跑晚了 / 停了 / 上一轮崩了时,文案只说「由平台运行、平台会处理」,**不带错误原文**
 *    (错误原文可能含别的租户的期次号)。
 * ② **本租户的期次停没停着** —— 调用方按本租户实时查三类计数交进来(`serviceHealth.tenantLotteryCronRow`)。
 *    判据与定时任务结果里那份是**同一组函数、同一组阈值**(`lotteryTickSpec`),本文件不另写数字。
 *    「积压还是卡住」看全平台这一轮结算能力有没有用满(积压本来就是跟别的租户一起排队),取自全局那一行的
 *    上一轮结果;读不出来时按「卡住」说 —— 那句话会让租户在 30 分钟后联系平台,宁可多问一次。
 *
 * ── 三条不许 ────────────────────────────────────────────────────────────────
 * · 不许带首例错误(`firstError`)、别的租户数、场馆查询失败次数 —— 那些是平台排查用的,且可能含别的租户的期次号;
 * · 查询失败(`counts: null`)不许显示成绿 —— 黄「状态暂时取不到」;
 * · 不许另起行名 —— 行名用调度表里那条任务的名字(调用方传进来),两处叫法不一会让人以为是两件事。
 */
import { classifyCron, fmtAgo, fmtEvery, type CronOutcome, type CronStatus } from './cronSpec';
import { staleSettlingKind, STALE_CLOSED_MS, STALE_ENTERED_MS, STALE_SETTLING_MS } from './lotteryTickSpec';

/** 六合彩定时任务的 key(调度表 `scheduler.ts` 里那一条)。 */
export const LOTTERY_TICK_KEY = 'lottery-tick';

/**
 * 「持续多久要联系平台」。租户看到「卡住」「跑晚了」之后要等多久才该找人 —— PRD §3.2 表里写的 30 分钟。
 * 只用于文案;判据阈值一律来自 `lotteryTickSpec`。
 */
export const CONTACT_PLATFORM_AFTER_MS = 30 * 60_000;

/** 本租户三类停着的期次数(调用方按本租户实时查)。 */
export interface TenantLotteryCounts {
  /** `CLOSED` 且封盘超过 `STALE_CLOSED_MS` */
  staleClosed: number;
  /** `ENTERED` 且录号超过 `STALE_ENTERED_MS` */
  staleEntered: number;
  /** `SETTLING` 且最近一次进展早于 `STALE_SETTLING_MS`(`isStaleSettling`) */
  staleSettling: number;
}

export interface TenantLotteryRowInput {
  /** 全局 `SystemState['cron:lottery-tick']`;null = 从未运行(或那一行读不到) */
  row: { updatedAt: Date; value: string | null } | null;
  intervalMs: number;
  now: number;
  /** 本租户三类计数;**null = 实时查询失败** */
  counts: TenantLotteryCounts | null;
}

/** 租户那一行的判定结果。字段与服务状况页的定时任务行同形(`CronRow` 减去名称 / 频率 / 业务域)。 */
export interface TenantLotteryRowView {
  status: CronStatus;
  running: boolean;
  ok: boolean | null;
  /** 非 null = 本租户有停着的期次或状态取不到(概览把它算进「N 条降级」)。只含本租户的话。 */
  degraded: string | null;
  lastRunAt: string | null;
  detail: string;
  /** 状态格的标签词,与说明用同一个词;null = 按四态套(正常时) */
  statusLabel: string | null;
}

type RunKind = 'ok' | 'running' | 'late' | 'stopped' | 'failed' | 'never' | 'unreadable';

/** 把全局那一行的降级原因剥掉:那句话说的是全平台,不能决定本租户这一行的颜色。 */
function withoutDegraded(row: { updatedAt: Date; value: string | null }): { updatedAt: Date; value: string | null } {
  if (row.value === 'running') return row;
  try {
    const v = JSON.parse(row.value ?? '') as CronOutcome | null;
    if (!v || typeof v !== 'object') return row;
    const rest: CronOutcome = { ...v };
    delete rest.degraded;
    return { ...row, value: JSON.stringify(rest) };
  } catch {
    return row;
  }
}

/** 全局那一行上一轮「结算能力用满了没有」;读不出来返回 null。 */
export function budgetExhaustedOf(row: { value: string | null } | null): boolean | null {
  if (!row || row.value === 'running') return null;
  try {
    const v = JSON.parse(row.value ?? '') as CronOutcome | null;
    const s = v?.summary as Record<string, unknown> | null | undefined;
    return typeof s?.settleBudgetExhausted === 'boolean' ? s.settleBudgetExhausted : null;
  } catch {
    return null;
  }
}

/** ① 任务本身跑没跑。复用 `classifyCron` 的时间阈值,只是不让降级原因参与。 */
function runStateOf(input: TenantLotteryRowInput): { kind: RunKind; status: CronStatus; running: boolean; ok: boolean | null; lastRunAt: string | null; ageMs: number | null } {
  const { row, intervalMs, now } = input;
  const v = classifyCron(row ? withoutDegraded(row) : null, intervalMs, now);
  const ageMs = row ? now - row.updatedAt.getTime() : null;
  const base = { status: v.status, running: v.running, ok: v.ok, lastRunAt: v.lastRunAt, ageMs };
  if (!row) return { ...base, kind: 'never' };
  if (v.running) return { ...base, kind: 'running' };
  if (v.ok === false) return { ...base, kind: 'failed' };
  if (v.status === 'down') return { ...base, kind: 'stopped' };
  if (v.status === 'warn') return { ...base, kind: v.ok === null ? 'unreadable' : 'late' };
  return { ...base, kind: 'ok' };
}

const PLATFORM_HANDLES = `这条任务由平台运行,平台会处理;持续超过 ${fmtEvery(CONTACT_PLATFORM_AFTER_MS)}可联系平台`;

function runPart(r: ReturnType<typeof runStateOf>, intervalMs: number): { label: string; text: string } | null {
  const ago = r.ageMs === null ? '' : fmtAgo(r.ageMs);
  switch (r.kind) {
    case 'never': return { label: '未运行', text: `还没有运行过 —— ${PLATFORM_HANDLES}` };
    case 'failed': return { label: '运行失败', text: `上一次运行失败(${ago}前)—— ${PLATFORM_HANDLES}` };
    case 'stopped': return { label: '已停止', text: `已停止:上一次运行在 ${ago}前,它应当每 ${fmtEvery(intervalMs)}跑一次 —— ${PLATFORM_HANDLES}` };
    case 'late': return { label: '跑晚了', text: `跑晚了:上一次运行在 ${ago}前,超过了每 ${fmtEvery(intervalMs)}的运行间隔 —— ${PLATFORM_HANDLES}` };
    case 'unreadable': return { label: '记录读不出', text: `上一次运行记录读不出来 —— ${PLATFORM_HANDLES}` };
    default: return null;
  }
}

/** ② 本租户的期次。每档一句,**分开说**:要做的事不同(录号 / 审核 / 等 / 找平台)。 */
function tenantParts(counts: TenantLotteryCounts, budgetExhausted: boolean | null): Array<{ label: string; text: string }> {
  const parts: Array<{ label: string; text: string }> = [];
  if (counts.staleClosed > 0) {
    parts.push({ label: '待录号', text: `${counts.staleClosed} 期封盘超过 ${fmtEvery(STALE_CLOSED_MS)}还没录开奖号 —— 去「开奖管理」录号` });
  }
  if (counts.staleEntered > 0) {
    parts.push({ label: '待审核', text: `${counts.staleEntered} 期录号超过 ${fmtEvery(STALE_ENTERED_MS)}还没审核 —— 去「开奖管理」审核` });
  }
  if (counts.staleSettling > 0) {
    // 读不出「用满没有」时按卡住说(见文件头):卡住那句会让租户过一阵联系平台,积压那句让他什么都不做。
    parts.push(staleSettlingKind(budgetExhausted === true) === 'backlog'
      ? { label: '积压', text: `${counts.staleSettling} 期结算在排队(超过 ${fmtEvery(STALE_SETTLING_MS)}没有进展)—— 平台同时在结算的期次多,会自动轮到,不需要你动手` }
      : { label: '卡住', text: `${counts.staleSettling} 期结算推不动(超过 ${fmtEvery(STALE_SETTLING_MS)}没有进展)—— 结算进程由平台运行,你这边不需要在后台操作;`
        + `这一档只有你看得到,持续超过 ${fmtEvery(CONTACT_PLATFORM_AFTER_MS)}请联系平台;玩家问起可以说奖金在结算中` });
  }
  return parts;
}

const WORSE: Record<CronStatus, number> = { na: 0, up: 1, warn: 2, down: 3 };

/** 租户那一行。 */
export function tenantLotteryRow(input: TenantLotteryRowInput): TenantLotteryRowView {
  const run = runStateOf(input);
  const runP = runPart(run, input.intervalMs);

  const tenant: Array<{ label: string; text: string }> = input.counts === null
    ? [{ label: '取不到', text: '本租户六合彩期次的状态暂时取不到(查询失败)—— 这不代表一切正常,稍后刷新;持续取不到请联系平台' }]
    : tenantParts(input.counts, budgetExhaustedOf(input.row));

  const parts = [...tenant, ...(runP ? [runP] : [])];
  if (parts.length === 0) {
    return {
      status: 'up', running: run.running, ok: run.ok, degraded: null, lastRunAt: run.lastRunAt, statusLabel: null,
      detail: run.running
        ? '正在运行;本租户没有停着的期次'
        : `正常:每 ${fmtEvery(input.intervalMs)}运行一次,上一次在 ${run.ageMs === null ? '' : fmtAgo(run.ageMs)}前;本租户没有停着的期次`,
    };
  }
  // 颜色取两层里更坏的那个:本租户有停着的期次(或取不到)至少是黄;任务停了是红。
  const tenantStatus: CronStatus = tenant.length ? 'warn' : 'up';
  const runStatus: CronStatus = runP ? run.status : 'up';
  const status = WORSE[tenantStatus] >= WORSE[runStatus] ? tenantStatus : runStatus;
  return {
    status, running: run.running, ok: run.ok,
    degraded: tenant.length ? tenant.map((p) => p.text).join(';') : null,
    lastRunAt: run.lastRunAt,
    statusLabel: parts.map((p) => p.label).join(' · '),
    detail: parts.map((p) => p.text).join(';'),
  };
}

/**
 * 开奖管理页「结算中」那一格的悬停提示(PRD §5 `LotteryClient.tsx`)。按部署形态说对:
 * · 实例 —— 不许出现「平台」(实例里没有平台);结算进程就是这台实例上的 worker;
 * · 中心托管 —— 删掉「平台侧会收到告警」(积压平台收不到,D-308),指向本租户服务状况页的六合彩那一行。
 * 放在纯层,是为了两种形态都能真跑着断(`test/lotteryVoidRequest.test.ts` ⑧″)。
 */
export function settlingHint(selfHosted: boolean): string {
  const head = '结算中:派彩由后台任务自动完成(通常一分钟内),这期间没有人工操作 —— 手动重跑会和后台任务抢同一期,那是重复派彩的入口。';
  const stale = `超过 ${fmtEvery(STALE_SETTLING_MS)}没有进展属异常`;
  return selfHosted
    ? `${head}${stale},「服务状况」页的「六合彩封盘与开奖」那一行会亮黄并说明是卡住还是积压;结算由本实例的 worker 进程运行,一直没动时请排查 worker 进程,不要在这一页重复操作。`
    : `${head}${stale},本租户「服务状况」页的「六合彩封盘与开奖」那一行会亮黄并说明是卡住还是积压;持续超过 ${fmtEvery(CONTACT_PLATFORM_AFTER_MS)}请联系平台运维,不要在这一页重复操作。`;
}
