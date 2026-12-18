import type { ReconBackfillStatus } from '@prisma/client';
import { DomainError } from './domainError';
import { addDays, reconRunState, type ReconRunState } from './reconRunsViewSpec';

/**
 * **对账历史回补 · 纯层**(T9c 第②段,战役「对账优化」,台账 D-580 · D-581)。无 IO、不带 `server-only`。
 *
 * 运营选「一条链(或一个法币通道)× 一段日期」,执行器每次推进一天:加密那天 = 取数 + D01–D03 同一次调用
 * (`cryptoRecon.runCryptoRecheckRound(…, 'BACKFILL')`),法币那天 = D05 回补轮(D21 随它,
 * `fiatRecon.runD05ForTenantChannel(…, 'BACKFILL')`)。判法本身在第①段(见 `docs/flows-recon.md`「历史回补」)。
 * 这里只放与 IO 无关的一半:任务维度的拼法 / 解析 · 发起校验 · 第几天 · 进度 · 失败那天 · 「与上一轮结论不同的格数」。
 * 服务层 `reconBackfill.ts` 只取数、落库,不许各自另判一遍。
 *
 * ── 口径(卡第 1 节,PO 2026-09-28 定 / 照准)─────────────────────────────────────────
 * · 维度 `CRYPTO:<网络>` / `FIAT:<通道>` —— 一个任务 = 一个租户 × 一条链(或一个通道)× 一段日期;
 * · 单次最多 {@link BACKFILL_MAX_DAYS} 天,不许含今天与未来(「今天」按那条链 / 通道自己的日界算:加密 = 租户时区,
 *   法币 = 通道日切 —— 与各自对账页、各自结论行的窗口日同一把尺子);只许已开通的链 / 通道;
 * · 同一租户同一时间只有一个未结束(`QUEUED` / `RUNNING`)的任务 —— 这里判「有没有」,并发由服务层加锁保证;
 * · 进度单位 = 窗口日;`progressDone` = 已跑完的天数,**下一天 = 起始日 + progressDone**,失败那天 = 同一个式子
 *   (失败时进度不前进),所以不需要另存「失败日期」一列。
 */

export class ReconBackfillError extends DomainError {}
/** 任务不存在(或不属于这个租户 —— 对外同一个回答,不泄露别的租户有没有这条任务)。 */
export class ReconBackfillNotFoundError extends ReconBackfillError {
  constructor(message = '回补任务不存在') { super(message, 404); }
}

/** 单次回补最多几个窗口日(含首尾)。 */
export const BACKFILL_MAX_DAYS = 31;

/** 未结束的状态:同一租户同一时间只许有一个处在这两个状态的任务。 */
export const BACKFILL_ACTIVE_STATUSES = ['QUEUED', 'RUNNING'] as const satisfies readonly ReconBackfillStatus[];

export function isBackfillActive(status: string): boolean {
  return (BACKFILL_ACTIVE_STATUSES as readonly string[]).includes(status);
}

/** 状态 → 中文(任务抽屉与接口共用)。`satisfies` 钉住每个枚举值都有中文。 */
export const BACKFILL_STATUS_LABEL = {
  QUEUED: '排队中', RUNNING: '进行中', DONE: '已完成', FAILED: '失败', CANCELLED: '已取消',
} as const satisfies Record<ReconBackfillStatus, string>;

/**
 * 不给回补的几项与原因(卡第 1 节第 1 条,PO 定 B)。回补弹窗照这里写一句,不给按钮 —— 给了就是假配置面。
 */
export const BACKFILL_UNSUPPORTED: readonly { code: string; label: string; why: string }[] = [
  { code: 'D04', label: '加密地址余额筛查与冻结检查', why: '读的是当下余额,补不出过去的日子' },
  { code: 'D06', label: '法币余额粗核', why: '靠当时拍的余额快照,事后补拍不了' },
  { code: 'D16', label: '偿付', why: '只算当下,补不出过去的日子' },
];

// ── 维度 ─────────────────────────────────────────────────────────────────────

export type BackfillTarget = { kind: 'CRYPTO'; network: string } | { kind: 'FIAT'; channel: string };

const CRYPTO_PREFIX = 'CRYPTO:';
const FIAT_PREFIX = 'FIAT:';
// 网络枚举值 / 通道编码只含大小写字母、数字、下划线;别的字符一律不认(不拿任意串去拼维度)。
const CODE_RE = /^[A-Za-z0-9_]{1,40}$/;

/** `CRYPTO:<网络>` / `FIAT:<通道>` → 目标;格式不对 → `null`(调用方按「认不出」拒绝,不猜)。 */
export function parseBackfillDimension(dimension: string | null | undefined): BackfillTarget | null {
  if (!dimension) return null;
  if (dimension.startsWith(CRYPTO_PREFIX)) {
    const network = dimension.slice(CRYPTO_PREFIX.length);
    return CODE_RE.test(network) ? { kind: 'CRYPTO', network } : null;
  }
  if (dimension.startsWith(FIAT_PREFIX)) {
    const channel = dimension.slice(FIAT_PREFIX.length);
    return CODE_RE.test(channel) ? { kind: 'FIAT', channel } : null;
  }
  return null;
}

export function backfillDimensionOf(target: BackfillTarget): string {
  return target.kind === 'CRYPTO' ? `${CRYPTO_PREFIX}${target.network}` : `${FIAT_PREFIX}${target.channel}`;
}

/**
 * 这个任务每天会写结论行的维度(「格」的维度部分;`ReconRun.dimension` 同一拼法)。
 * 加密:D01 / D02 / D03(取数行 `CHAIN:<网络>` 是证据,不算结论格);法币:D05,通道的费率核对已实现时加 D21。
 */
export function backfillCellDimensions(target: BackfillTarget, opts: { fiatFeeReconReady: boolean }): string[] {
  if (target.kind === 'CRYPTO') return ['D01', 'D02', 'D03'].map((d) => `${d}:${target.network}`);
  return [`D05:${target.channel}`, ...(opts.fiatFeeReconReady ? [`D21:${target.channel}`] : [])];
}

// ── 日期 ─────────────────────────────────────────────────────────────────────

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function isRealDay(day: string): boolean {
  if (!DAY_RE.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/** `[from, to]` 含首尾的全部窗口日(调用方已校验合法且 from ≤ to)。 */
export function backfillDays(fromDate: string, toDate: string): string[] {
  const out: string[] = [];
  for (let d = fromDate; d <= toDate; d = addDays(d, 1)) out.push(d);
  return out;
}

// ── 发起校验 ───────────────────────────────────────────────────────────────────

export interface BackfillStartInput { dimension: string; fromDate: string; toDate: string }
export interface BackfillStartContext {
  /** 服务层按这条链 / 通道已开通的判据算好(与各自定时任务同一判据)。 */
  targetOpen: boolean;
  /** 这条链 / 通道自己日界下的「今天」。 */
  today: string;
  /** 这个租户此刻有没有未结束的任务。 */
  hasActiveJob: boolean;
}
export type BackfillStartVerdict =
  | { ok: true; target: BackfillTarget; days: string[] }
  | { ok: false; reason: string };

/**
 * 发起前的全部校验,**只此一份**(接口与服务层都经它)。先后:维度认不认得 → 开没开通 → 日期格式 → 先后 →
 * 不含今天 / 未来 → 跨度 → 已有未结束任务。拒绝原因写给运营看。
 */
export function validateBackfillStart(input: BackfillStartInput, ctx: BackfillStartContext): BackfillStartVerdict {
  const target = parseBackfillDimension(input.dimension);
  if (!target) return { ok: false, reason: '回补对象认不出:应为「CRYPTO:<链>」或「FIAT:<通道>」' };
  if (!ctx.targetOpen) {
    return { ok: false, reason: target.kind === 'CRYPTO' ? `链「${target.network}」没有开通或还没接入对账取数,不能回补` : `法币通道「${target.channel}」没有接入对账或本租户没用过这个通道,不能回补` };
  }
  const { fromDate, toDate } = input;
  if (!isRealDay(fromDate) || !isRealDay(toDate)) return { ok: false, reason: '日期格式应为 YYYY-MM-DD' };
  if (fromDate > toDate) return { ok: false, reason: '开始日期不能晚于结束日期' };
  if (toDate >= ctx.today) return { ok: false, reason: `只能回补已经过去的日子(今天是 ${ctx.today},结束日期最晚到 ${addDays(ctx.today, -1)})` };
  const days = backfillDays(fromDate, toDate);
  if (days.length > BACKFILL_MAX_DAYS) return { ok: false, reason: `一次最多回补 ${BACKFILL_MAX_DAYS} 天(当前 ${days.length} 天)` };
  if (ctx.hasActiveJob) return { ok: false, reason: '本租户已有一个还没结束的回补任务(排队中或进行中),等它结束或先取消它再发起' };
  return { ok: true, target, days };
}

// ── 进度 ─────────────────────────────────────────────────────────────────────

export interface BackfillJobCore {
  fromDate: string; toDate: string; status: string; progressDone: number; progressTotal: number | null;
}

/** 下一天要跑哪天;都跑完了 → `null`。 */
export function nextBackfillDay(job: Pick<BackfillJobCore, 'fromDate' | 'toDate' | 'progressDone'>): string | null {
  const day = addDays(job.fromDate, job.progressDone);
  return day <= job.toDate ? day : null;
}

/** 失败那天:失败时进度不前进,所以就是「下一天」。非失败任务 → `null`。 */
export function backfillFailedDay(job: BackfillJobCore): string | null {
  return job.status === 'FAILED' ? nextBackfillDay(job) : null;
}

/** 已跑完的窗口日(结论已写下的那几天)。 */
export function backfillCompletedDays(job: Pick<BackfillJobCore, 'fromDate' | 'toDate' | 'progressDone'>): string[] {
  return backfillDays(job.fromDate, job.toDate).slice(0, job.progressDone);
}

export function backfillProgressLabel(job: Pick<BackfillJobCore, 'progressDone' | 'progressTotal'>): string {
  return `已完成 ${job.progressDone} / 共 ${job.progressTotal ?? '?'} 天`;
}

/**
 * 某天出错时写进任务的原因(业务语言,附原文前 200 字留证据)。`step` 说清是哪一步:取数 / 某个维度的判定。
 */
export function backfillFailureMessage(day: string, step: string, raw: unknown): string {
  const text = raw instanceof Error ? raw.message : String(raw);
  return `${day} 这一天${step}出错,任务已停在这一天;之前跑完的日子结论保留,可对剩下的日期重新发起回补。(原文:${text.slice(0, 200)})`;
}

// ── 接口视图(服务层 `listBackfillJobs` / `listBackfillTargets` 产出;任务抽屉与发起弹窗读)────────────────

/** 能发起回补的一条链 / 一个通道(发起弹窗的选项)。 */
export interface BackfillTargetOption { dimension: string; kind: BackfillTarget['kind']; label: string }

export interface BackfillJobView {
  id: string; dimension: string; kind: BackfillTarget['kind'] | null; targetLabel: string;
  fromDate: string; toDate: string;
  status: ReconBackfillStatus; statusLabel: string;
  progressDone: number; progressTotal: number | null; progressLabel: string;
  /** 失败那天(只在失败时有值)。 */
  failedDay: string | null;
  /** 失败原因(业务语言 + 原文)。 */
  error: string | null;
  requestedBy: { id: string; label: string };
  createdAt: string; startedAt: string | null; finishedAt: string | null;
  /** 与该格上一轮结论不同的格数(已跑完的天 × 该任务的结论维度)。`changes` 最多列 50 条。 */
  diff: BackfillCellDiff;
}

// ── 页面口径(第③段:发起弹窗 · 任务抽屉;加密 / 法币渠道对账页共用)──────────────────────────────

/**
 * 执行器多久推进一天(小时)。**与 `scheduler.ts` 里 `recon-backfill` 的 `intervalMs: HOUR` 是同一件事** ——
 * 页面上「每小时推进一天、31 天约 31 小时」这句话靠它拼;调度频率改了而这里没跟,页面就在说假话
 * (`test/reconBackfillPage.test.ts` 钉两边一致)。
 */
export const BACKFILL_HOURS_PER_DAY = 1;

/** 发起弹窗里「要多久」那句(卡第 1 节第 5 条:与定时轮 / 复核轮共用取数额度,不另开)。 */
export const BACKFILL_PACE_NOTE = `后台每小时推进一天,${BACKFILL_MAX_DAYS} 天约 ${BACKFILL_MAX_DAYS * BACKFILL_HOURS_PER_DAY} 小时跑完;`
  + '与日常对账共用同一份取数额度(不另开回补额度),所以不会更快。同一时间本租户只能有一个没结束的回补任务。';

/** 选了一段日期后的预计时长;日期不合法 / 先后颠倒 → `null`(弹窗不显示,真正的拒绝原因由发起接口给)。 */
export function backfillEstimateText(fromDate: string, toDate: string): string | null {
  if (!isRealDay(fromDate) || !isRealDay(toDate) || fromDate > toDate) return null;
  const n = backfillDays(fromDate, toDate).length;
  return `共 ${n} 天,约 ${n * BACKFILL_HOURS_PER_DAY} 小时跑完(排在前面的任务跑完才轮到它)`;
}

/** 回补一次重做哪些核对(发起弹窗按对象种类写明,卡第 1 节第 1 条)。 */
export const BACKFILL_SCOPE_TEXT: Record<BackfillTarget['kind'], string> = {
  CRYPTO: '按那几天重新向链上取数,再重新判充值勾对(D01)· 提现核对(D02)· 归集核对(D03);结论表「轮次」写「历史回补」,新发现的差错单标「历史回补发现」。',
  FIAT: '按那几天把通道终态单逐笔重新向通道查一遍(不复用上次查单结果),重新判逐笔复核(D05),费率核对(D21)随同一轮;结论表「轮次」写「历史回补」。',
};

/**
 * 任务抽屉「说明」列的一句话。**失败那天与原因原样给出**(原因不以那天开头时补上日期)(卡第 2 节第 11 条「失败原因」—— 运营打开抽屉
 * 最要读的就是这一句);其余状态也各给一句,不留空(同一列每行都有一段字,行高才一致)。
 */
export function backfillJobNote(job: BackfillJobCore & { error: string | null }): string {
  switch (job.status) {
    case 'FAILED': {
      // 执行器写的原因本身就以失败那天开头(`backfillFailureMessage`)—— 那时不再重复日期(实机看到过「09-27 失败:09-27 这一天…」)。
      const day = backfillFailedDay(job);
      const why = job.error ?? '(没有记下原因)';
      return day && !why.startsWith(day) ? `${day} 失败:${why}` : `失败:${why}`;
    }
    case 'CANCELLED': return job.progressDone > 0 ? `已取消:已跑完的 ${job.progressDone} 天结论保留,其余日期不再跑` : '已取消:还没有跑完任何一天';
    case 'DONE': return '全部跑完,结论已写进各页签的结论表(轮次「历史回补」)';
    case 'RUNNING': {
      const next = nextBackfillDay(job);
      return next ? `下一天:${next}(每小时推进一天)` : '最后一天已跑完,等下一轮收尾';
    }
    default: return '排队中:执行器每小时推进全平台最早的一个任务的一天';
  }
}

// ── 与上一轮结论不同的格数(卡第 1 节第 11 条;接缝留给 T22)─────────────────────────────

export interface BackfillRunRow {
  id: string; dimension: string; windowDate: string; trigger: string; finishedAt: Date;
  consistentCount: number; mismatchCount: number; unresolvableCount: number; pendingCount: number; error: string | null;
}

export interface BackfillCellDiff {
  /** 本任务跑出结论、且之前有过结论的格子里,结论标签变了的个数。 */
  changed: number;
  /** 本任务跑出结论、且之前有过结论的格子数(分母)。 */
  compared: number;
  /** 本任务是这个格子的第一轮结论(之前没有任何一轮)。 */
  first: number;
  /** 变了的格子(窗口日 · 维度 · 前后标签),按日期、维度排序。 */
  changes: { windowDate: string; dimension: string; before: ReconRunState; after: ReconRunState }[];
}

/**
 * 「与该格上一轮结论不同的格数」。格 = (维度, 窗口日)。对每个格子:
 * **本任务那一轮** = 该格在 `[startedAt, finishedAt ?? 无穷)` 里完成的第一行 `BACKFILL` 结论;
 * **上一轮** = 同一格里完成时间排在它前面的最近一行(任何轮次,排序同 `reconEvidence.latestRun`)。
 * 结论标签用对账页同一份 `reconRunState`(不看熔断记录 —— 熔断轮的四个数已写成「核不了」)。
 * 同一租户同时只有一个未结束任务,所以时间段内的 `BACKFILL` 行就是本任务写的(熔断放行按原轮次重判时也会写
 * `BACKFILL` 行,取「第一行」就是执行器那一轮)。
 */
export function backfillCellDiff(
  rows: readonly BackfillRunRow[],
  job: { startedAt: Date | null; finishedAt: Date | null; cellDimensions: readonly string[]; completedDays: readonly string[] },
): BackfillCellDiff {
  const out: BackfillCellDiff = { changed: 0, compared: 0, first: 0, changes: [] };
  if (!job.startedAt) return out;
  const startMs = job.startedAt.getTime();
  const endMs = job.finishedAt ? job.finishedAt.getTime() : Number.POSITIVE_INFINITY;
  const byCell = new Map<string, BackfillRunRow[]>();
  for (const r of rows) {
    const k = `${r.dimension}|${r.windowDate}`;
    const list = byCell.get(k);
    if (list) list.push(r); else byCell.set(k, [r]);
  }
  const state = (r: BackfillRunRow) => reconRunState(r, false);
  for (const day of job.completedDays) {
    for (const dim of job.cellDimensions) {
      const list = [...(byCell.get(`${dim}|${day}`) ?? [])].sort((a, b) => (a.finishedAt.getTime() - b.finishedAt.getTime()) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const idx = list.findIndex((r) => r.trigger === 'BACKFILL' && r.finishedAt.getTime() >= startMs && r.finishedAt.getTime() <= endMs);
      if (idx < 0) continue; // 这天这个维度没有落结论行(如费率核对未实现)
      if (idx === 0) { out.first++; continue; }
      out.compared++;
      const before = state(list[idx - 1]);
      const after = state(list[idx]);
      if (before !== after) {
        out.changed++;
        out.changes.push({ windowDate: day, dimension: dim, before, after });
      }
    }
  }
  return out;
}
