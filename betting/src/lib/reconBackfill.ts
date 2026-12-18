import 'server-only';
import type { DepositNetwork, ReconBackfillJob, Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { writeAudit } from './audit';
import { ALL_NETWORKS } from './networks';
import { NETWORK_SPECS } from './networkSpec';
import { liveNetworks } from './custody';
import { reportTzOf } from './reportTz';
import { tenantDayStr } from './reconEvidenceSpec';
import { cryptoRecheckNetworkOpen, runCryptoRecheckRound } from './cryptoRecon';
import { fiatReconChannelInUse, runD05ForTenantChannel } from './fiatRecon';
import { FIAT_CHANNEL_ADAPTERS, fiatAdapterOf } from './fiatChannelAdapter';
import { fiatFeeReconReady } from './reconChannelCapability';
import type { OpsAlert } from './opsAlertSpec';
import {
  BACKFILL_ACTIVE_STATUSES, BACKFILL_STATUS_LABEL, ReconBackfillError, ReconBackfillNotFoundError,
  parseBackfillDimension, backfillDimensionOf, backfillCellDimensions, validateBackfillStart,
  nextBackfillDay, backfillFailedDay, backfillCompletedDays, backfillProgressLabel, backfillFailureMessage,
  backfillCellDiff, type BackfillTarget, type BackfillJobView, type BackfillTargetOption,
} from './reconBackfillSpec';

// 两个视图类型搬进纯层(第③段:任务抽屉是客户端组件,不许沾本文件的 `server-only` 引用闭包),这里原样再导出。
export type { BackfillJobView, BackfillTargetOption };

/**
 * **对账历史回补 · 服务层**(T9c 第②段,战役「对账优化」,台账 D-580 · D-581)。`server-only`。
 *
 * 发起 · 取消 · 列表 · 执行器。判定本身不在这里:加密一天 = `runCryptoRecheckRound(…, 'BACKFILL')`(取数与
 * D01–D03 同一次调用),法币一天 = `runD05ForTenantChannel(…, 'BACKFILL')`(D21 随它)—— 判法见第①段。
 * 校验 / 进度 / 失败那天 / 「与上一轮结论不同的格数」全在纯层 `reconBackfillSpec.ts`,这里只取数、落库。
 *
 * ── 一租户一任务靠什么保证 ─────────────────────────────────────────────────────────
 * 表上没有唯一约束(schema 注释写明由应用层保证)。发起在一个事务里先拿**按租户的事务级咨询锁**,再查「有没有
 * 未结束的任务」、再建 —— 同一租户的两次发起被锁串行,后到的那次一定看得见先到的那条(读已提交)。
 *
 * ── 执行器(定时任务 `recon-backfill`,每小时一次)───────────────────────────────────
 * 每次只推进**一个任务的一个窗口日**:全平台按创建时间取最早的未结束任务 → 条件写认领(状态仍是未结束、进度
 * 仍是读到的那个数,才改成进行中)—— 这一步就是「推进前先看是否已取消」:取消了就认领不到、不跑 → 跑那一天 →
 * 条件写推进进度(跑的途中被取消:那天的结论已写下,进度照记,状态保持已取消)。
 * 某天抛错 → 任务「失败」,原因写业务语言 + 原文,失败那天 = 起始日 + 已完成天数(进度不前进);已完成的天保留。
 * 定时任务这一轮**不因此抛错**:失败计数进本轮 summary,服务状况页按降级判据标黄(D-592,见文件末 `runReconBackfillJob`)。
 * 「核不了」是结论不是失败 —— 维度函数写了结论行就算那天跑完了。
 * 取数预算与间隔闸与定时轮 / 复核轮**共用**(不传预算 = 各函数默认那一份;请求间隔闸是进程级的),不另开。
 * 执行器不写分录、不改余额(只经判定函数写结论行 / 差错单),`test/reconExceptionImportGuard.test.ts` 钉着。
 */

/** 能推进的任务:状态仍未结束。挑任务与认领**共用这一个条件** —— 这就是「推进前先看是否已取消」。 */
const ADVANCEABLE = { status: { in: [...BACKFILL_ACTIVE_STATUSES] } };

function isKnownNetwork(s: string): s is DepositNetwork {
  return (ALL_NETWORKS as readonly string[]).includes(s);
}

async function targetOpen(tenant: Tenant, target: BackfillTarget): Promise<boolean> {
  if (target.kind === 'CRYPTO') return isKnownNetwork(target.network) && cryptoRecheckNetworkOpen(target.network, new Set(liveNetworks(tenant)));
  return fiatReconChannelInUse(tenant.id, target.channel);
}

/** 这条链 / 通道自己日界下的「今天」:加密按租户时区(与取数层 `dayWindowBounds` 同一时区),法币按通道日切。 */
async function todayFor(tenant: Tenant, target: BackfillTarget, now: Date): Promise<string> {
  if (target.kind === 'FIAT') {
    const adapter = fiatAdapterOf(target.channel);
    if (adapter) return tenantDayStr(now, adapter.dayCutOffsetMin);
  }
  return tenantDayStr(now, await reportTzOf(tenant.id));
}

function targetLabel(target: BackfillTarget | null, dimension: string): string {
  if (!target) return dimension;
  if (target.kind === 'CRYPTO') {
    const spec = isKnownNetwork(target.network) ? NETWORK_SPECS[target.network] : null;
    return `${spec?.label ?? target.network} · 加密勾对(D01–D03,连同取数)`;
  }
  return `${target.channel} · 法币逐笔复核(D05,费率核对随它)`;
}

// ── 可回补的对象(给发起弹窗选)────────────────────────────────────────────────────


/** 本租户此刻能发起回补的链 / 通道(判据与发起校验同一份)。 */
export async function listBackfillTargets(tenantId: string): Promise<BackfillTargetOption[]> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) return [];
  const out: BackfillTargetOption[] = [];
  const live = new Set(liveNetworks(tenant));
  for (const network of ALL_NETWORKS) {
    if (!cryptoRecheckNetworkOpen(network, live)) continue;
    const target: BackfillTarget = { kind: 'CRYPTO', network };
    out.push({ dimension: backfillDimensionOf(target), kind: 'CRYPTO', label: targetLabel(target, '') });
  }
  for (const adapter of FIAT_CHANNEL_ADAPTERS) {
    if (!(await fiatReconChannelInUse(tenantId, adapter.channel))) continue;
    const target: BackfillTarget = { kind: 'FIAT', channel: adapter.channel };
    out.push({ dimension: backfillDimensionOf(target), kind: 'FIAT', label: targetLabel(target, '') });
  }
  return out;
}

// ── 发起 / 取消 ───────────────────────────────────────────────────────────────

export interface StartBackfillArgs {
  tenantId: string; dimension: string; fromDate: string; toDate: string;
  actor: string; actorLabel: string; now?: Date;
}

export async function startBackfill(args: StartBackfillArgs): Promise<ReconBackfillJob> {
  const now = args.now ?? new Date();
  const tenant = await prisma.tenant.findUnique({ where: { id: args.tenantId } });
  if (!tenant) throw new ReconBackfillNotFoundError('租户不存在');
  const parsed = parseBackfillDimension(args.dimension);
  const open = parsed ? await targetOpen(tenant, parsed) : false;
  const today = parsed ? await todayFor(tenant, parsed, now) : '';
  return prisma.$transaction(async (tx) => {
    // 同一租户的发起串行化:拿到锁之后再看「有没有未结束的任务」,并发点两次只成一个(见文件头)。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`recon-backfill:${tenant.id}`}, 0))`;
    const active = await tx.reconBackfillJob.findFirst({ where: { tenantId: tenant.id, ...ADVANCEABLE }, select: { id: true } });
    const v = validateBackfillStart(
      { dimension: args.dimension, fromDate: args.fromDate, toDate: args.toDate },
      { targetOpen: open, today, hasActiveJob: active !== null },
    );
    if (!v.ok) throw new ReconBackfillError(v.reason);
    const dimension = backfillDimensionOf(v.target);
    const job = await tx.reconBackfillJob.create({
      data: {
        tenantId: tenant.id, dimension, fromDate: args.fromDate, toDate: args.toDate, status: 'QUEUED',
        requestedBy: args.actor, progressDone: 0, progressTotal: v.days.length,
      },
    });
    await writeAudit({
      tx, tenantId: tenant.id, actorLabel: args.actorLabel, action: 'recon.backfill.start',
      targetType: 'ReconBackfillJob', targetId: job.id,
      metadata: { dimension, fromDate: args.fromDate, toDate: args.toDate, days: v.days.length },
    });
    return job;
  });
}

export interface CancelBackfillArgs { tenantId: string; id: string; actor: string; actorLabel: string }

export async function cancelBackfill(args: CancelBackfillArgs): Promise<ReconBackfillJob> {
  return prisma.$transaction(async (tx) => {
    const r = await tx.reconBackfillJob.updateMany({
      where: { id: args.id, tenantId: args.tenantId, ...ADVANCEABLE },
      data: { status: 'CANCELLED', finishedAt: new Date() },
    });
    const row = await tx.reconBackfillJob.findFirst({ where: { id: args.id, tenantId: args.tenantId } });
    if (!row) throw new ReconBackfillNotFoundError();
    if (r.count === 0) throw new ReconBackfillError(`这个回补任务已是「${BACKFILL_STATUS_LABEL[row.status]}」,不能再取消(只有排队中 / 进行中的任务能取消)`, 409);
    await writeAudit({
      tx, tenantId: args.tenantId, actorLabel: args.actorLabel, action: 'recon.backfill.cancel',
      targetType: 'ReconBackfillJob', targetId: row.id,
      metadata: { dimension: row.dimension, fromDate: row.fromDate, toDate: row.toDate, progressDone: row.progressDone, progressTotal: row.progressTotal },
    });
    return row;
  });
}

// ── 列表 ─────────────────────────────────────────────────────────────────────


const LIST_LIMIT = 20;
const DIFF_CHANGES_LIMIT = 50;

/** 本租户最近的回补任务(新的在前)。租户只来自调用方(接口层只信会话)。 */
export async function listBackfillJobs(tenantId: string): Promise<BackfillJobView[]> {
  const jobs = await prisma.reconBackfillJob.findMany({
    where: { tenantId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LIST_LIMIT,
  });
  const opIds = [...new Set(jobs.map((j) => j.requestedBy))];
  const ops = opIds.length ? await prisma.operator.findMany({ where: { id: { in: opIds }, tenantId }, select: { id: true, email: true, name: true } }) : [];
  const opLabel = new Map(ops.map((o) => [o.id, o.name ? `${o.name}(${o.email})` : o.email]));
  const out: BackfillJobView[] = [];
  for (const job of jobs) {
    const target = parseBackfillDimension(job.dimension);
    const cellDimensions = target ? backfillCellDimensions(target, { fiatFeeReconReady: target.kind === 'FIAT' && fiatFeeReconReady(target.channel) }) : [];
    const completedDays = target ? backfillCompletedDays(job) : [];
    const rows = cellDimensions.length && completedDays.length
      ? await prisma.reconRun.findMany({
        where: { tenantId, dimension: { in: cellDimensions }, windowDate: { in: completedDays } },
        select: {
          id: true, dimension: true, windowDate: true, trigger: true, finishedAt: true,
          consistentCount: true, mismatchCount: true, unresolvableCount: true, pendingCount: true, error: true,
        },
      })
      : [];
    const diff = backfillCellDiff(rows, { startedAt: job.startedAt, finishedAt: job.finishedAt, cellDimensions, completedDays });
    out.push({
      id: job.id, dimension: job.dimension, kind: target?.kind ?? null, targetLabel: targetLabel(target, job.dimension),
      fromDate: job.fromDate, toDate: job.toDate,
      status: job.status, statusLabel: BACKFILL_STATUS_LABEL[job.status],
      progressDone: job.progressDone, progressTotal: job.progressTotal, progressLabel: backfillProgressLabel(job),
      failedDay: backfillFailedDay(job), error: job.error,
      requestedBy: { id: job.requestedBy, label: opLabel.get(job.requestedBy) ?? job.requestedBy },
      createdAt: job.createdAt.toISOString(), startedAt: job.startedAt?.toISOString() ?? null, finishedAt: job.finishedAt?.toISOString() ?? null,
      diff: { ...diff, changes: diff.changes.slice(0, DIFF_CHANGES_LIMIT) },
    });
  }
  return out;
}

// ── 执行器 ───────────────────────────────────────────────────────────────────

export type BackfillTickOutcome = 'advanced' | 'done' | 'failed' | 'cancelled_meanwhile' | 'claim_lost';

export interface BackfillTickResult {
  ranAt: string;
  /** 这一轮推进的任务;没有未结束的任务 = `null`。 */
  job: null | {
    id: string; tenantId: string; dimension: string; windowDate: string | null;
    outcome: BackfillTickOutcome; progressDone: number; progressTotal: number | null; error?: string;
  };
}

/**
 * 推进一个任务的一个窗口日(见文件头)。`now` 是判定用的时钟(与定时轮 / 复核轮同一语义,E2E 可以推它);
 * 任务自己的开始 / 结束时刻记真实时间(它们要和结论行的完成时间比先后)。
 * `onlyTenantIds`:**只 E2E 用**(共享测试库上不推别的会话的租户,L-189);生产调用不传。
 */
export async function runReconBackfillTick(
  now = new Date(), opts: { onlyTenantIds?: string[]; opsAlertFn?: (a: OpsAlert) => Promise<unknown> } = {},
): Promise<BackfillTickResult> {
  const ranAt = now.toISOString();
  const job = await prisma.reconBackfillJob.findFirst({
    where: { ...ADVANCEABLE, ...(opts.onlyTenantIds ? { tenantId: { in: opts.onlyTenantIds } } : {}) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (!job) return { ranAt, job: null };
  const d = job.progressDone;
  const base = { id: job.id, tenantId: job.tenantId, dimension: job.dimension, progressTotal: job.progressTotal };

  // 认领:状态仍未结束、进度仍是读到的那个数 —— 取消了(或别的实例抢先推进了)就认领不到,这一轮不跑。
  const claimed = await prisma.reconBackfillJob.updateMany({
    where: { id: job.id, progressDone: d, ...ADVANCEABLE },
    data: { status: 'RUNNING', ...(job.startedAt ? {} : { startedAt: new Date() }) },
  });
  if (claimed.count === 0) return { ranAt, job: { ...base, windowDate: null, outcome: 'claim_lost', progressDone: d } };

  const fail = async (day: string | null, message: string): Promise<BackfillTickResult> => {
    await prisma.reconBackfillJob.updateMany({
      where: { id: job.id, status: 'RUNNING' },
      data: { status: 'FAILED', error: message, finishedAt: new Date() },
    });
    return { ranAt, job: { ...base, windowDate: day, outcome: 'failed', progressDone: d, error: message } };
  };

  const day = nextBackfillDay(job);
  if (day === null) {
    await prisma.reconBackfillJob.updateMany({ where: { id: job.id, status: 'RUNNING' }, data: { status: 'DONE', finishedAt: new Date() } });
    return { ranAt, job: { ...base, windowDate: null, outcome: 'done', progressDone: d } };
  }
  const tenant = await prisma.tenant.findUnique({ where: { id: job.tenantId } });
  if (!tenant || tenant.status !== 'ACTIVE') return fail(day, `${day} 这一天没有跑:租户已停用或不存在,回补任务终止。`);
  const target = parseBackfillDimension(job.dimension);
  if (!target) return fail(day, `${day} 这一天没有跑:任务的回补对象「${job.dimension}」认不出(应为 CRYPTO:<链> / FIAT:<通道>)。`);
  if (!(await targetOpen(tenant, target))) {
    return fail(day, `${day} 这一天没有跑:${target.kind === 'CRYPTO' ? `链「${target.network}」` : `法币通道「${target.channel}」`}已关闭或不再接入对账,回补任务终止;重新开通后可对剩下的日期重新发起。`);
  }

  if (target.kind === 'CRYPTO') {
    let round: Awaited<ReturnType<typeof runCryptoRecheckRound>>;
    try {
      round = await runCryptoRecheckRound(tenant, target.network as DepositNetwork, day, 'BACKFILL', { now, opsAlertFn: opts.opsAlertFn });
    } catch (e) {
      return fail(day, backfillFailureMessage(day, '链上取数', e));
    }
    if (round.errors.length > 0) {
      const first = round.errors[0];
      return fail(day, backfillFailureMessage(day, `${CRYPTO_DIM_LABEL[first.dimension]}(${first.dimension})判定`, first.error));
    }
  } else {
    try {
      await runD05ForTenantChannel(tenant, target.channel, day, 'BACKFILL', { now, opsAlertFn: opts.opsAlertFn });
    } catch (e) {
      return fail(day, backfillFailureMessage(day, '法币逐笔复核(查单与判定)', e));
    }
  }

  // 推进:仍在进行中才推进;跑的途中被取消 → 那天的结论已写下,进度照记,状态保持已取消。
  const last = nextBackfillDay({ ...job, progressDone: d + 1 }) === null;
  const advanced = await prisma.reconBackfillJob.updateMany({
    where: { id: job.id, progressDone: d, status: 'RUNNING' },
    data: { progressDone: d + 1, ...(last ? { status: 'DONE', finishedAt: new Date() } : {}) },
  });
  if (advanced.count === 0) {
    await prisma.reconBackfillJob.updateMany({ where: { id: job.id, progressDone: d, status: 'CANCELLED' }, data: { progressDone: d + 1 } });
    return { ranAt, job: { ...base, windowDate: day, outcome: 'cancelled_meanwhile', progressDone: d + 1 } };
  }
  return { ranAt, job: { ...base, windowDate: day, outcome: last ? 'done' : 'advanced', progressDone: d + 1 } };
}

const CRYPTO_DIM_LABEL: Record<'D01' | 'D02' | 'D03', string> = { D01: '充值勾对', D02: '出款核对', D03: '归集反向核对' };

/**
 * 定时任务 `recon-backfill` 这一轮的结果:推进的那个任务(或 `null`)+ 失败计数(D-592,T9c 第③段)。
 * `failedJobs` 非零 = 这一轮推进的那个任务在某天失败(任务已标「失败」、写明哪天与原因);
 * **不抛错** —— 由 `cronDegraded.ts` 的 `recon-backfill` 判据读它标黄 + warn(见下)。
 */
export interface BackfillJobSummary extends BackfillTickResult {
  /** 这一轮失败的任务数(一轮只推进一个任务,所以只会是 0 或 1)。 */
  failedJobs: number;
  /** 失败那个任务的说明(哪个任务 · 哪天 · 原因),给服务状况页黄灯文案当「首例」;没失败 = `null`。 */
  firstError: string | null;
}

/**
 * 定时任务 `recon-backfill` 的入口:推进一天,把结局折成 summary。
 *
 * **某天失败不抛错,只计数**(D-592,指挥官定):失败的是运营发起的**一个回补任务的某一天**,任务行已标「失败」、
 * 写明哪天与原因,运营在对账页「回补任务」抽屉里看得到、可对剩下的日期重新发起 —— 这是「跑完了但没干成」,
 * 按调度器的两档严重度属于 `降级 = warn`(服务状况页黄灯),不是 `抛错 = critical`(这一轮根本没跑完)。
 * 原先抛错的形态有两个代价:服务状况页记成红灯「执行失败」、每小时一条严重告警,而执行器本身完全正常;
 * 下一轮推进别的任务时又发「已恢复」,把「有个任务停在失败」这件事从页面上抹掉。现在失败计数留在本轮 summary,
 * 由 `cronDegraded.ts` 的判据读它(`failedJobs > 0` → 黄灯 + warn)。真的意外(取任务 / 认领时库挂了)照样抛。
 * `opts.onlyTenantIds`:**只 E2E 用**(与 `runReconBackfillTick` 同一个口子);生产调用不传。
 */
export async function runReconBackfillJob(
  now = new Date(), opts: { onlyTenantIds?: string[]; opsAlertFn?: (a: OpsAlert) => Promise<unknown> } = {},
): Promise<BackfillJobSummary> {
  const r = await runReconBackfillTick(now, opts);
  const failed = r.job?.outcome === 'failed';
  return {
    ...r,
    failedJobs: failed ? 1 : 0,
    firstError: failed && r.job ? `任务 ${r.job.id}(${r.job.dimension}):${r.job.error ?? ''}` : null,
  };
}
