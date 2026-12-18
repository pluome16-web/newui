import 'server-only';
import { prisma } from './prisma';
import { toMinorUnits, ACCOUNT_CURRENCY } from './money';
import { getOrCreateAccount, postJournal } from './ledger';
import { vipXpDelta } from './vipXp';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import { raiseBonusLeakFlag } from './risk';
import { CRYPTOGAME_PROVIDER } from './providerGames';
import { cgConfigured } from '@/integrations/cryptogame/signing';
import { ensureProviderIntegration } from './providerIntegration';
import { cgReconPost } from '@/integrations/cryptogame/client';
import { providerRoundAnchor, eventRoundRef, gameExtOf } from './providerCapabilities';
import { reverseRoundEffects, noteReversalAnomaly, type ReversalOutcome } from './roundReversal';
import { rebateDateKey } from './rebate';
import { venueOfGame } from './venues';
import { isUniqueViolation } from './uniqueConflictSpec';
import { ensureProviderRoundNo } from './roundNo';
import { reportTzOf } from './reportTz';
import {
  parseWatermark, parseRetryList, startProgress, dropMissingRetries, outcomeOf, recordOutcome,
  type OrphanCounters, type OrphanProgress,
} from './orphanSweepSpec';

// cryptogame 对账(对方对账文档 §4 / 附录 B)+ 孤儿扣款自愈(问题清单 Q1 的我方方案)。
//
// 分层:本模块是**服务层**,运营入口暂时是 CLI(scripts/cryptogame-recon.ts,用法见
// operations.md)—— 对账后台页等沙箱凭据到位、有真数据可看时再做(PRD §2 明示延后,
// 不算"点不到":CLI 就是当前的入口)。
//
// ── 孤儿扣款自愈 ────────────────────────────────────────────────────────────
// 场景:对方调我们 /bet,我们扣了款,响应超 3s 被对方判"下注失败" —— 玩家的钱悬置。
// 自救:对"落库超过宽限期、且没有任何 WIN/ROLLBACK 回指"的 BET,查对方
// **`POST /provider/order/final-state`**,**仅当 `refundable=true`(betState=NOT_FOUND)**
// 才全额退款并留痕(txRef = `orphan:{betTxRef}`,天然幂等)。
//
// **放行位为什么必须是 final-state 而不是单笔交易查询**(对方 v1.0 §5.2/§8.7):
// 单笔查询查的是"交易",而退款与否的权威信号是"注单最终状态"——`betTxnId` 在对方
// 「先落注单、再扣款」同事务落库,读主库无假阴性。两者在极端时序下会分叉,后果是
// **退款 + 补推双付**(我方退了钱,对方随后把账本里真实存在的 WIN 补推过来)。
// 契约保证:补推只重发真实存在的 WIN/ROLLBACK → 其注单必在 → `refundable=false`,
// 所以只要 gate 在这一个位上,「补推」与「孤儿退款」天然互斥。
// (2026-07-28 按 v1.0 定版改;该接口正是我方 r2 问题清单促成的新增。)
//
// **开关 `CRYPTOGAME_ORPHAN_REFUND=1`,默认关。** 谁来开/什么时候开(PRD §5):
// final-state 上线后双付路径已由契约关闭,但开关保留 —— 联调实测确认该接口行为符合
// 文档后再打开。这不是空转设施,是有主的闸。

export interface CgReconReport {
  from: number; to: number;
  theirsCount: number; oursCount: number;
  /** 对方有、我方无 —— 走对方 §4.5 补推,或说明我方响应了却没落库 */
  missingOurs: string[];
  /** 我方有、对方无,且**已经过单笔查询核实**(对方明确 1006)—— 真差异 */
  missingTheirs: string[];
  /** 我方有、对方无,但核实额度用尽,未逐笔确认 —— 不是结论,下一轮再查 */
  unverified: string[];
  /** 两边都有但金额/方向不一致 */
  mismatched: Array<{ txRef: string; ours: string; theirs: string }>;
}

interface TheirTx {
  transactionId: string; type: 'BET' | 'WIN' | 'ROLLBACK';
  amount: string; status: 'CONFIRMED' | 'PENDING' | 'FAILED';
  playerId?: string; gameCode?: string; roundId?: string;
  /** 对方给这笔的结算日归属(v1.1 §8.1)。**不作我方归日来源**(那是 `roundSettleTime`),
   *  只用于结算层的**双源核对**:与我方按 roundSettleTime 推出的归日不一致 → 单列「归日分歧」。
   *  按口径 A 这不该发生,出现即对方缺陷信号,不自动信任任何一边。 */
  settleDate?: string;
}

/** 类型口径映射:对方 ROLLBACK == 我方 REFUND。 */
const typeOf = (ours: string) => (ours === 'REFUND' ? 'ROLLBACK' : ours);

/** 游标翻页拉全量(对方 §4.1,limit 上限 1000)。 */
export async function pullTheirTransactions(fromMs: number, toMs: number): Promise<TheirTx[]> {
  const all: TheirTx[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 200; page++) { // 20 万条护栏,防对方游标坏死循环
    const data: { items: TheirTx[]; nextCursor: string | null; hasMore: boolean } = await cgReconPost(
      '/provider/recon/transactions',
      // **显式传 status**:对方 2026-07-27 已把缺省改成 CONFIRMED(此前默认返回全部状态,
      // 含 PENDING/FAILED,会污染差异判定)。写在请求里,口径就不依赖对方的缺省值哪天再变。
      { from: fromMs, to: toMs, cursor, limit: 1000, status: 'CONFIRMED' },
    );
    all.push(...(data.items ?? []));
    if (!data.nextCursor) return all;
    cursor = data.nextCursor;
  }
  throw new Error('cryptogame recon: 翻页超过 200 页,疑似游标异常');
}

/** 逐笔勾对(对方附录 B 步骤 1-2):transactionId 主键,金额按数值比、类型按映射比。
 *
 *  ## 为什么正向不能用时间窗取我方数据(2026-07-27 改)
 *
 *  对方派彩失败后会退避重试,**耗尽 5 次后转成每 30 分钟慢频重试**(手册 §5)。
 *  于是一笔昨晚 23:00 的派彩,完全可能今天凌晨才落到我方库里。原实现按我方落库时间
 *  ±10 分钟取数,这类迟到记录会掉出窗口 → 被报成「我方没有这笔」。
 *  那是**时差,不是差异**,但报表上长得一模一样,天天冒假差异的对账等于没有对账。
 *
 *  改法:对方那批交易号直接拿去查我方库(`txRef IN (...)`),**不设时间条件** ——
 *  勾对键是交易号,时间从判据里彻底移除。
 *
 *  ## 反向为什么还留着窗口,且要逐笔核实
 *
 *  「我方有、对方无」必须先枚举我方的行,这一步只能靠时间窗。但同样的时差会让
 *  边界上的记录假阳性,所以枚举出来的候选**逐笔调对方单笔查询确认**,
 *  只有明确 1006(查无此单)才算真差异;查得到的说明只是窗口错位。
 *  核实要发 HTTP,故设额度上限,超出的进 `unverified` —— **不写进结论**。 */
export async function reconcileTransactions(
  fromMs: number, toMs: number, opts?: { verifyLimit?: number },
): Promise<CgReconReport> {
  const theirs = (await pullTheirTransactions(fromMs, toMs)).filter((t) => t.status === 'CONFIRMED');
  const theirsBy = new Map(theirs.map((t) => [t.transactionId, t]));

  // 正向:按交易号直查我方库(分批,避免 IN 列表过长)。
  const oursBy = new Map<string, { txRef: string; type: string; amount: bigint }>();
  const refs = [...theirsBy.keys()];
  for (let i = 0; i < refs.length; i += 500) {
    const rows = await prisma.providerTransaction.findMany({
      where: { provider: CRYPTOGAME_PROVIDER, txRef: { in: refs.slice(i, i + 500) } },
      select: { txRef: true, type: true, amount: true },
    });
    for (const r of rows) oursBy.set(r.txRef, r);
  }

  // 反向枚举:仍按落库时间取,两侧各放 30 分钟余量(对方慢频重试的间隔),
  // 取出来的只是**候选**,下面逐笔核实。
  const oursInWindow = await prisma.providerTransaction.findMany({
    where: {
      provider: CRYPTOGAME_PROVIDER,
      createdAt: { gte: new Date(fromMs - 1_800_000), lt: new Date(toMs + 1_800_000) },
    },
    select: { txRef: true },
  });

  const report: CgReconReport = {
    from: fromMs, to: toMs, theirsCount: theirs.length, oursCount: oursInWindow.length,
    missingOurs: [], missingTheirs: [], unverified: [], mismatched: [],
  };
  for (const t of theirs) {
    const o = oursBy.get(t.transactionId);
    if (!o) { report.missingOurs.push(t.transactionId); continue; }
    const theirCents = toMinorUnits(t.amount, ACCOUNT_CURRENCY);
    if (typeOf(o.type) !== t.type || o.amount !== theirCents) {
      report.mismatched.push({ txRef: t.transactionId, ours: `${o.type}:${o.amount}`, theirs: `${t.type}:${theirCents}` });
    }
  }

  const verifyLimit = opts?.verifyLimit ?? 100;
  // 我方自造的孤儿退款(txRef `orphan:*`)对方本来就没有,不是差异。
  const candidates = oursInWindow
    .map((o) => o.txRef)
    .filter((ref) => !theirsBy.has(ref) && !ref.startsWith('orphan:'));
  for (const ref of candidates) {
    if (report.missingTheirs.length + report.unverified.length >= verifyLimit) {
      report.unverified.push(ref);
      continue;
    }
    try {
      await cgReconPost('/provider/recon/transaction', { transactionId: ref });
      // 查得到 → 只是拉取窗口错位,不是差异,不进报告
    } catch (e) {
      const code = (e as { code?: number }).code;
      if (code === 1006) report.missingTheirs.push(ref);
      else report.unverified.push(ref); // 网络/其他错误:不知道就别下结论
    }
  }
  return report;
}

// (2026-08-06 退役)`tenantSplit` 已删除 —— 它按落库时刻/毫秒区间取数、不排除孤儿、
// 不分流超窗回滚,与日/月账单**四处口径不同**,各租户之和 ≠ 月账单总额。
// 留着必然被当成可信数字。分租户成本分摊改由 `cryptogameSettlement.tenantAllocForPeriod`
// 提供,口径与账单同源(同一次遍历产出)。

export function orphanRefundEnabled(): boolean {
  return process.env.CRYPTOGAME_ORPHAN_REFUND === '1';
}

export interface OrphanSweepResult {
  scanned: number; refunded: string[]; confirmedTheirs: number; skippedFlagOff: boolean;
  /** 对方没返回账本纪元 → 本轮拒退的笔数(fail-closed;长期非 0 = 对方版本过旧,需跟进)。 */
  blockedNoEpoch: number;
  /** 账本纪元变了 = 对方清过库 → 整轮中止,等人工。非空即事故信号。 */
  epochChanged?: { from: string; to: string };
  /**
   * **上一次纪元告警的原文**(null = 没有未处理的告警)。
   *
   * 为什么不能只靠 `epochChanged`(2026-08-06):它只在**本轮恰好扫到候选注**且
   * 纪元真的对不上时才有值。而窗口内没有孤儿注的那些轮次,结果里干干净净 ——
   * 于是「自动退款已停摆」这件事在监控上一闪一灭,大多数时候看起来一切正常。
   * 告警行是持久的,状态就该从持久的那份读。
   */
  epochAlert: string | null;
  /**
   * 这一轮有多少笔**该退没退成**(退款事务撞了唯一约束,而回查确认那笔钱并没有退到玩家账上)。
   *
   * 为什么必须有这一栏(2026-09-09 T06 / 分诊 C3-13):在此之前 `catch` 把整段事务的
   * 任何 P2002 都当成「已经退过了」跳过 —— 被吞掉的那笔既不进 `refunded`,
   * 也不进任何计数,**服务状况页恒绿**。事务整体回滚,所以瞬时冲突下一轮能自愈;
   * 而**持续性**冲突(某个非幂等锚真的重了)会永远退不出去,且没有任何东西会响。
   */
  failed: number;
  /** 首例失败摘要,不含堆栈。没有它,「2 笔没退成」这句话无法开始排查。 */
  firstError: string | null;
  /**
   * 本轮查对方 `final-state` 失败(网络 / 对方报错)的笔数(T02,盘点 #12)。
   * 原来 `catch { continue }` 不计 —— 对方终态接口挂一个月,孤儿一笔都退不出去,这一行恒绿。
   */
  finalStateFailed: number;
  finalStateFirstError: string | null;
  /** 本轮结束时重试名单里还挂着的笔数(查不到结论 / 退款没成,下一轮先重查)。 */
  retryPending: number;
  /** 名单已满、没能记下的笔数。**> 0 时水位停住**,后面的注暂时排不到。 */
  retryListFull: number;
  /** 离开 48 小时窗口、被剔出名单不再自动处理的笔数。 */
  retryExpired: number;
  /** 本轮结束时的处理水位(那笔注的 createdAt);null = 还没有。只供排查,不进判据。 */
  watermarkAt: string | null;
}

/** 账本纪元的存放键(`SystemState`,与 worker 心跳同表)。 */
const EPOCH_KEY = 'cryptogame:ledgerEpoch';
/**
 * 纪元变更告警行的键。**导出**是因为它此前是一封死信:写进去,全仓零读者
 * (2026-08-06 三方游戏盘点查出)。现在由 `readEpochAlert` 唯一消费。
 */
export const EPOCH_ALERT_KEY = `${EPOCH_KEY}:alert`;

/** 未处理的纪元告警原文;null = 没有。人工核完后删掉这一行即解除。 */
export async function readEpochAlert(): Promise<string | null> {
  const row = await prisma.systemState.findUnique({ where: { key: EPOCH_ALERT_KEY } }).catch(() => null);
  return row?.value ?? null;
}

async function readKnownEpoch(): Promise<string | null> {
  const row = await prisma.systemState.findUnique({ where: { key: EPOCH_KEY } });
  return row?.value ?? null;
}

async function writeKnownEpoch(epoch: string): Promise<void> {
  await prisma.systemState.upsert({
    where: { key: EPOCH_KEY }, update: { value: epoch }, create: { key: EPOCH_KEY, value: epoch },
  });
}

/**
 * 纪元变更告警。**绝不自动更新已记录的纪元** —— 自动跟进等于这道闸只挡第一轮,
 * 第二轮就把新纪元当成常态、继续自动退款,与没装一样。
 * 人工确认对方确实清过库、且核对完窗口内的注之后,再手动改这条 `SystemState`。
 */
async function notifyEpochChanged(from: string, to: string): Promise<void> {
  await prisma.systemState.upsert({
    where: { key: EPOCH_ALERT_KEY },
    update: { value: `${from} -> ${to} @ ${new Date().toISOString()}` },
    create: { key: EPOCH_ALERT_KEY, value: `${from} -> ${to} @ ${new Date().toISOString()}` },
  });
  console.error(`[cryptogame] ⚠️ 账本纪元变更 ${from} -> ${to} —— 孤儿退款已整轮停止,等人工核对`);
}

/**
 * 孤儿扫描进度的两个 `SystemState` 键(T02 · 裁决 D-245:不加列)。口径在 `orphanSweepSpec.ts` 文件头。
 * 导出给 E2E 做进门快照、出门放回(这两行是全库唯一的,别的脚本也会读)。
 */
export const ORPHAN_WATERMARK_KEY = 'cryptogame:orphanSweep:watermark';
export const ORPHAN_RETRY_KEY = 'cryptogame:orphanSweep:retry';

async function readOrphanProgress() {
  const rows = await prisma.systemState.findMany({ where: { key: { in: [ORPHAN_WATERMARK_KEY, ORPHAN_RETRY_KEY] } } });
  const v = new Map(rows.map((r) => [r.key, r.value]));
  return { watermark: parseWatermark(v.get(ORPHAN_WATERMARK_KEY)), retry: parseRetryList(v.get(ORPHAN_RETRY_KEY)) };
}

async function writeOrphanProgress(p: OrphanProgress): Promise<void> {
  const wm = JSON.stringify(p.watermark);
  const rt = JSON.stringify(p.retry);
  await prisma.$transaction([
    prisma.systemState.upsert({ where: { key: ORPHAN_WATERMARK_KEY }, update: { value: wm }, create: { key: ORPHAN_WATERMARK_KEY, value: wm } }),
    prisma.systemState.upsert({ where: { key: ORPHAN_RETRY_KEY }, update: { value: rt }, create: { key: ORPHAN_RETRY_KEY, value: rt } }),
  ]);
}

/**
 * 这笔孤儿注的退款腿**到底落没落地**(事务外回查,`true` = 已全额退到玩家账上)。
 *
 * 「撞了唯一约束」有两种完全相反的含义 —— 合法重投(上一轮/并发的另一个 sweep 真的退了)
 * 与撞了别人的锚(一分没退)。**错误码分不出这两种,只有回查能分**;
 * 回查本身失败时返回 `false`,即「不知道」与「没退成」同向 —— 那一侧是可见的,
 * 而当成「已退」的那一侧是静默漏发。
 */
async function refundLandedFor(bet: { tenantId: string; userId: string; txRef: string; amount: bigint }): Promise<boolean> {
  try {
    const already = await prisma.providerTransaction.aggregate({
      where: {
        provider: CRYPTOGAME_PROVIDER, tenantId: bet.tenantId, userId: bet.userId,
        type: 'REFUND', referenceTxRef: bet.txRef,
      },
      _sum: { amount: true },
    });
    return (already._sum.amount ?? 0n) >= bet.amount;
  } catch {
    return false;
  }
}

/** 孤儿扣款自愈(文件头)。graceMs:落库后至少这么久才查(给对方留正常结算窗口)。 */
export async function sweepOrphanBets(opts?: { graceMs?: number; maxAgeMs?: number }): Promise<OrphanSweepResult> {
  const result: OrphanSweepResult = {
    scanned: 0, refunded: [], confirmedTheirs: 0, skippedFlagOff: false, blockedNoEpoch: 0,
    epochAlert: null, failed: 0, firstError: null,
    finalStateFailed: 0, finalStateFirstError: null, retryPending: 0, retryListFull: 0, retryExpired: 0, watermarkAt: null,
  };
  // 每轮只读一次;`undefined` = 尚未读过,`null` = 读过但库里没有(首次运行)
  let knownEpoch: string | null | undefined = undefined;
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 快照就位,cgConfigured() 的同步判定才可信(D-07)
  if (!cgConfigured()) return result;
  if (!orphanRefundEnabled()) { result.skippedFlagOff = true; return result; }

  // 两道闸之后才读:开关本来就没开时,自动退款停不停是个无意义的问题,
  // 报出来只会让服务状况页多一行永远黄的噪声。
  result.epochAlert = await readEpochAlert();

  // 15 分钟:游戏方 Q1 建议 10–15 分钟,取上沿避开正常延迟(ADR-25)。
  // 太短会把"还在正常结算中"的注误判成孤儿并退款,而那笔注随后仍可能开出派彩。
  const grace = opts?.graceMs ?? 15 * 60_000;
  const maxAge = opts?.maxAgeMs ?? 48 * 3_600_000;
  const nowMs = Date.now();
  const windowStart = new Date(nowMs - maxAge);

  // ── 扫描进度(T02 · D-245):处理水位 + 重试名单,口径在 `orphanSweepSpec.ts` 文件头 ──────
  // 原来每轮不排序取 200 笔、已判「对方已知」的不留记号 —— 输掉的注每轮都被重新选中,
  // 窗口里超过 200 笔后真孤儿永远排不进来。现在:先重查名单里的,再从水位之后按时间顺序取新的。
  const stored = await readOrphanProgress();
  const { progress, expired } = startProgress(stored.watermark, stored.retry, windowStart);
  result.retryExpired = expired;
  const retryIds = new Set(progress.retry.map((e) => e.id));
  const retryBets = retryIds.size === 0 ? [] : await prisma.providerTransaction.findMany({
    where: { provider: CRYPTOGAME_PROVIDER, type: 'BET', id: { in: [...retryIds] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  dropMissingRetries(progress, retryBets.map((b) => b.id));
  const wm = progress.watermark;
  // **排序承重**:不排序的话水位推过去的是这一批里物理上最后一行,不是时间上最晚的那一笔,
  // 更早的注会被整批跳过。守卫 `test/orphanSweepWatermark.test.ts` 钉着这一行。
  const freshBets = await prisma.providerTransaction.findMany({
    where: {
      provider: CRYPTOGAME_PROVIDER, type: 'BET',
      createdAt: { lt: new Date(nowMs - grace), gte: windowStart },
      ...(wm ? { OR: [{ createdAt: { gt: new Date(wm.at) } }, { createdAt: new Date(wm.at), id: { gt: wm.id } }] } : {}),
      ...(retryIds.size > 0 ? { id: { notIn: [...retryIds] } } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 200,
  });
  const bets = [...retryBets, ...freshBets];

  // 每笔注的结论由**计数的变化**推出(`outcomeOf`),在下一笔开始时 / 循环结束后记账 ——
  // 不在每个 `continue` 前手写:手写的形态是某个分支忘了标,水位就推过一笔没结论的注。
  // 抛异常中止本轮的那一笔不记、进度不落库(下一轮从旧水位重扫,方向是保守的)。
  const counters = (): OrphanCounters => ({
    failed: result.failed, finalStateFailed: result.finalStateFailed,
    blockedNoEpoch: result.blockedNoEpoch, epochChanged: result.epochChanged !== undefined,
  });
  let pending: { id: string; createdAt: Date; before: OrphanCounters } | null = null;
  const settlePending = () => {
    const p = pending;
    if (!p) return;
    recordOutcome(progress, { at: p.createdAt.toISOString(), id: p.id }, outcomeOf(p.before, counters()), retryIds.has(p.id));
    pending = null;
  };

  for (const bet of bets) {
    settlePending();
    pending = { id: bet.id, createdAt: bet.createdAt, before: counters() };
    result.scanned++;
    // 已有回指(WIN/ROLLBACK/既往孤儿退款)= 对方明显知道这笔注,不是孤儿。
    const referenced = await prisma.providerTransaction.findFirst({
      where: { provider: CRYPTOGAME_PROVIDER, tenantId: bet.tenantId, userId: bet.userId, referenceTxRef: bet.txRef },
      select: { id: true },
    });
    if (referenced) continue;

    // ── **退款放行位:`order/final-state` 的 `refundable`**(对方 v1.0 §5.2/§8.7)────
    // 旧判据是「单笔交易查询返回 1006(查无此单)」,**不够**:那个接口查的是「交易」,
    // 而对方判定能否退款的权威信号是「注单最终状态」。两者在极端时序下会分叉,后果是
    // **退款 + 补推双付** —— 我方退了钱,对方随后把账本里真实存在的 WIN 补推过来。
    //
    // v1.0 为此新增 `final-state`(正是我方 r2 提的问题的答复):`betTxnId` 在对方
    // 「先落注单、再扣款」同事务生成落库,其有无即权威信号,且查询读主库无主从延迟假阴性。
    // 契约写死:**仅 `refundable=true`(betState=NOT_FOUND)才可退**;`WON/PENDING/LOST/
    // REFUND` 一律不退。补推只重发对方账本里真实存在的 WIN/ROLLBACK,其注单必然存在 →
    // `refundable=false`,故「补推」与「孤儿退款」由这一个放行位互斥。
    //
    // 网络失败/接口异常 → 本轮跳过,下轮再查;**绝不在"不知道"时退款**(fail-closed)。
    let refundable = false;
    let epoch: string | null = null;
    try {
      // 注意:`cgReconPost` 返回的已经是响应里的 `data` 内容(它内部剥过一层),
      // 这里直接读 `refundable`,**不要再写 `.data.refundable`** —— 多剥一层会恒为
      // undefined → 恒判不可退 → 孤儿永远退不出去(静默停摆,而非报错)。
      const fs = await cgReconPost('/provider/order/final-state', { betTxnId: bet.txRef }) as
        { refundable?: boolean; betState?: string; ledgerEpoch?: string };
      refundable = fs?.refundable === true;
      epoch = typeof fs?.ledgerEpoch === 'string' ? fs.ledgerEpoch : null;
    } catch (e) {
      // 查不到结论(网络/异常)= 不退。**要计数**(T02,盘点 #12):原来这里一声不吭地 continue,
      // 对方终态接口挂一个月,孤儿一笔都退不出去而这一行恒绿。计数一涨,这笔就进重试名单(`outcomeOf`)。
      result.finalStateFailed++;
      if (result.finalStateFirstError === null) {
        result.finalStateFirstError = `${bet.txRef}:${e instanceof Error ? e.message : String(e)}`;
      }
      continue;
    }
    // ── **账本纪元闸**(对方 v1.4 §8.7,2026-07-30 接入)────────────────────────
    // 对方任何环境清库/重置/重建后,`ledgerEpoch` **必然变更**。
    // 而清库之后,**所有历史注都会返回 `NOT_FOUND / refundable=true`** —— 与"这笔确实是
    // 孤儿"在接口上完全无法区分。没有这道闸,一次清库就会把窗口内所有下注自动退给玩家。
    // 实测量化(2026-07-30):当时有 25 笔真实下注、合计 $405 在 48h 扫描窗口内。
    //
    // 判据 **fail-closed**:纪元与上次记录的不一致 → **本轮全部不退**、写告警、等人工。
    // 纪元缺失(对方旧版本没这个字段)也**不放行** —— "拿不到纪元"与"纪元变了"同样是
    // 「我不知道对方账本还是不是那本」,而这条路径是自动打钱的,不知道就不能动。
    if (!epoch) {
      result.blockedNoEpoch++;
      continue; // 不退;若对方长期不返回该字段,报表上的计数会一直涨,是可见信号
    }
    if (knownEpoch === undefined) knownEpoch = await readKnownEpoch();
    if (knownEpoch && knownEpoch !== epoch) {
      result.epochChanged = { from: knownEpoch, to: epoch };
      await notifyEpochChanged(knownEpoch, epoch);
      break; // **整轮中止**:不是这一笔的问题,是整个账本换了,后面的判断同样不可信
    }
    if (!knownEpoch) { await writeKnownEpoch(epoch); knownEpoch = epoch; }

    // **闸在 refundable 判断之前** —— 2026-07-30 实测踩坑:原先放在之后,
    // 而生产里所有候选都是 `refundable=false`(输掉的注),**永远走不到闸** →
    // 纪元从未被记下;等对方真清库、全部变成"可退"时 knownEpoch 仍是空,
    // 于是记下新纪元并把钱全退出去 —— **这道闸等于没装**。
    // 纪元是**整个账本的属性**,不是某一笔的属性:任何一次响应都要拿它对基线。
    if (!refundable) { result.confirmedTheirs++; continue; }

    // 反转打码/经验的准备**在事务外**(与钱包路径同口径):查目录/租户的失败不该打断退款。
    const orphanTenant = await tenantById(bet.tenantId);
    // ⚠️ 不再查 `gamePlaneKeys`(2026-09-08 T13):它只喂 `vipXpDelta` 的第四个参数,
    // 而经验已改按有效投注系数算,那个参数没人读了。这条路不记打码,所以也不需要定价键。
    // 原注归哪一天(租户时区)—— 只用于判「这笔退款是不是在日结之后才到」(PRD D-5 的计数)。
    const orphanDateKey = rebateDateKey(bet.createdAt, orphanTenant ? tenantTzOffsetMin(orphanTenant) : DEFAULT_TZ_OFFSET_MIN);
    // 场馆归属:经验按有效投注系数退,系数 2026-09-09 起按场馆行取价(T02)。
    // **事务外 + best-effort**,与本段别的准备同一条理由(查目录失败不该打断退款)。
    // 三态:命中 `key` / 已解析归不到 `null` / 查库失败 `undefined`(→ 100%,是故障不是配置)。
    // 空码整个跳过解析、停在 `undefined` —— 那是「没解析出来」,不是「归不到场馆」。
    let orphanVenueKey: string | null | undefined;
    if (bet.gameCode) {
      try { orphanVenueKey = (await venueOfGame(bet.tenantId, bet.gameCode, 'provider'))?.key ?? null; } catch { orphanVenueKey = undefined; }
    }

    // 注单号(补号时用)的日期段按租户时区切。事务外取,带缓存。
    const orphanTz = await reportTzOf(bet.tenantId);

    // 全额退款,txRef = orphan:{betTxRef} —— (provider, txRef) 唯一约束天然幂等,重复 sweep 零双退。
    let leaked = 0n;
    let anomaly: ReversalOutcome | null = null;
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "ProviderTransaction" WHERE id = ${bet.id} FOR UPDATE`;
        const already = await tx.providerTransaction.aggregate({
          where: { provider: CRYPTOGAME_PROVIDER, tenantId: bet.tenantId, userId: bet.userId, type: 'REFUND', referenceTxRef: bet.txRef },
          _sum: { amount: true },
        });
        const remaining = bet.amount - (already._sum.amount ?? 0n);
        if (remaining <= 0n) return;
        const userAcc = await getOrCreateAccount(tx, { tenantId: bet.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: bet.userId });
        const houseAcc = await getOrCreateAccount(tx, { tenantId: bet.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
        const entry = await postJournal(tx, {
          tenantId: bet.tenantId, type: 'ADJUSTMENT', reference: `orphan:${bet.txRef}`,
          idempotencyKey: `cryptogame:orphan-refund:${bet.txRef}`,
          metadata: { provider: CRYPTOGAME_PROVIDER, kind: 'orphan_refund', game: bet.gameCode, referenceTxRef: bet.txRef },
          postings: [
            { account: houseAcc, amount: -remaining },
            { account: userAcc, amount: remaining },
          ],
        });
        await tx.providerTransaction.create({
          data: {
            provider: CRYPTOGAME_PROVIDER, tenantId: bet.tenantId, userId: bet.userId, type: 'REFUND',
            gameCode: bet.gameCode, roundRef: bet.roundRef, txRef: `orphan:${bet.txRef}`,
            amount: remaining, currency: bet.currency, journalEntryId: entry.id, referenceTxRef: bet.txRef,
          },
        });
        // 注单号(D-124):孤儿退款沿用这一局下注时的号;上线前的老注还没号就补一个
        // (日期段按下注那一刻)。发不出号 → 整笔回滚、抛出去中止本轮(与其余非唯一冲突同一档:服务状况页红)。
        await ensureProviderRoundNo(tx, bet, orphanTz);
        // 退款反转(BON-M1):**这条路径绕过了 cgRollback 直接退钱**,所以它必须自己接反转 ——
        // 只接钱包回调那条的话,孤儿自愈退了本金而打码原样留着(联调期开关一开就会真实发生)。
        // 走**唯一冲正入口**(2026-09-04 盘点 #1):四样逐样表态,少撤一样在结构上写不出来。
        // 锚与下注时一致(`cg:{betTxRef}`)。比例恒 1(不传 ratio):孤儿自愈只在「该注零回指」
        // 时触发(上方 referenced 检查),因此 remaining == bet.amount、**累计退款额 = 全额**。
        const rev = await reverseRoundEffects(tx, {
          tenantId: bet.tenantId, userId: bet.userId, reason: 'cg_orphan_refund',
          wagering: { refKeys: [`cg:${bet.txRef}`] },
          vipXp: { deltaCents: vipXpDelta(orphanTenant, bet.gameCode ?? '', remaining, { venueKey: orphanVenueKey }) },
          // 单看这一笔通常没有计提(零派彩),但同一局若另有一笔注产生过派彩,
          // 整局已按含这笔孤儿注的口径计过佣 —— 不冲就是多发。
          // 旧逐局佣金按局冲(没有局号就没有旧行可冲);新按天佣金按原注那一天判是否已结。
          referral: {
            roundAnchors: bet.roundRef
              ? [providerRoundAnchor(
                CRYPTOGAME_PROVIDER, eventRoundRef(CRYPTOGAME_PROVIDER, gameExtOf(CRYPTOGAME_PROVIDER, bet.gameCode ?? ''), bet.roundRef),
              )]
              : [],
            dateKey: orphanDateKey,
          },
          rebate: { anchors: [`cg:${bet.txRef}`], dateKey: orphanDateKey },
        });
        leaked = rev.wageringLeakCents;
        anomaly = rev;
      });
      if (leaked > 0n) {
        await raiseBonusLeakFlag({
          tenantId: bet.tenantId, userId: bet.userId, cents: leaked,
          source: 'cg_orphan_refund', refKey: `cg:${bet.txRef}`,
        }).catch(() => {});
      }
      // 没撤成 / 追不回的部分留痕(事务外 + base client)。
      if (anomaly) await noteReversalAnomaly(bet.tenantId, 'cg_orphan_refund', anomaly);
      result.refunded.push(bet.txRef);
    } catch (e) {
      // 非唯一冲突照旧原样抛(整轮中止 → 调度器记 `ok:false` → 服务状况页红)。
      if (!isUniqueViolation(e)) throw e;

      // ⚠️ **勘误(2026-09-09,T06 / 分诊 C3-13)**:本处原写「**只吞幂等冲突**
      // (并发/重复 sweep 已退过);其余异常必须冒出来 —— 静默失败是最坏形态」,
      // 而代码做的不是注释说的:`code === 'P2002'` 罩着的是**整个事务** ——
      // `postJournal` 的 `JournalEntry @@unique([tenantId,idempotencyKey])`、
      // `providerTransaction.create` 的 `@@unique([provider,txRef])`、
      // 以及 `reverseRoundEffects` 内部所有写入。**任何一张表**抛 P2002 都被
      // 当成「已经退过了」跳过,而那笔既不进 `refunded` 也不进任何计数:
      // 玩家被扣的钱没退回、后台全绿(正是同一段注释引用的合入清单④要防的)。
      //
      // 现在按本仓库对 P2002 的规矩办 —— **先查归属再决定**
      // (`money-and-ledger.md`「无缝钱包撞唯一约束」那节,同一条判据):
      // 回查这笔注的退款腿到底落没落地,**用事实而不是错误码**回答
      // 「这是幂等竞态落败,还是真的没退成」。
      // 不按 `meta.target` 判维度而回查归属,是因为合法锚有**两条**
      // (JournalEntry 的幂等键 + ProviderTransaction 的 `orphan:` txRef),
      // 而它们成立与否的唯一权威事实就是「钱到底退了没有」。
      const covered = await refundLandedFor(bet);
      if (covered) continue; // 幂等竞态落败 —— 那笔钱确实退到了玩家账上,不是失败

      // 回查说没退到(回查本身失败也倒向这一侧,同样不许当成已退)。**留信号**:
      // 事务已整体回滚,下一轮 sweep 会重试;这个计数持续非 0 = 有笔永远退不出去。
      result.failed++;
      if (result.firstError === null) {
        result.firstError = `orphan:${bet.txRef}:${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }
  settlePending();
  result.retryPending = progress.retry.length;
  result.retryListFull = progress.retryListFull;
  result.watermarkAt = progress.watermark?.at ?? null;
  await writeOrphanProgress(progress);
  return result;
}
