import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { fireAlert } from './opsAlert';
import { writeAudit } from './audit';
import { UNANCHORED_CREDIT_FLAG, riskFlagType } from './riskTypeLabels';
import { systemHoldBy } from './fundsHold';
import { unanchoredCreditAlertText, type UnanchoredCreditVerdict } from './unanchoredCreditSpec';
import {
  unanchoredScanWindow, creditCountsForDay, UNANCHORED_DAY_META_KEY,
} from './unanchoredCreditDay';

/**
 * 无锚入账闸的 **IO 侧**(T07,PRD `2026-09-05-elitehubz-production-readiness.md` §3.2)。
 *
 * 「超没超阈」在纯层 `unanchoredCreditSpec.ts`,「进不进保护态」在纯层 `fundsHoldSpec.ts`,
 * 「算哪一天 / 扫多宽的窗」在纯层 `unanchoredCreditDay.ts`。**本文件一条判定都不写**,
 * 只做两件接线:查当日累计 → 落风控标记与告警。
 * 保护态那三列的写动作在 `fundsHold.ts`(T08 起,读写全站单口)。
 *
 * ── 超阈了为什么还照常入账 ──────────────────────────────────────────────────
 * 拒收等于告诉对方「这笔没发成」,而对方那边已经记了账 —— 两边金额从此永久分叉,
 * 而且对不上的是**我方少记**,查起来最贵。所以口径是**照常入账 + 冻住提现 + 人工放行**:
 * 钱进来了但提不走。四件事缺一不可(PRD §3.2):入账 · 保护态 · 风控标记 · 告警。
 *
 * ── 「未超阈也留痕」为什么不进未处置清单 ────────────────────────────────────
 * 指挥官定:留痕(便于事后按 `Reason` 汇总对方到底在发什么钱),但**建出来就是已处置**
 * (`status='RESOLVED'`)。挂在待办里的话,同一行写着「已核实无需处理」却要人去点一下 ——
 * 而一页里只要有一批永远清不完的行,整页就没人看了,真信号被埋在里面(本项目已栽过一次)。
 */

/** 风控标记与告警共用的 type 键。定义与中文名都在唯一登记表 `riskTypeLabels.ts`(2026-09-18 T09)。 */
export { UNANCHORED_CREDIT_FLAG };

/** 挂上保护态时写进 `User.fundsHoldBy` 的值(schema 注释:系统写 `system:<原因>`)。 */
export const UNANCHORED_HOLD_BY = systemHoldBy(UNANCHORED_CREDIT_FLAG);

export interface UnanchoredCreditContext {
  provider: string;
  tenantId: string;
  userId: string;
  /** 幂等锚(`ProviderTransaction.txRef`)—— 告警与留痕都要说得出是哪一笔。 */
  txRef: string;
  /** 归日键(GMT+0,由 `resolveProviderTxDate` 算出)。 */
  day: string;
  amountCents: bigint;
  /** 对方 `Reason` / 促销三件套等原样带过来的东西,只进留痕,不参与任何判定。 */
  reason: string | null;
}

/**
 * 该玩家在**某个 GMT+0 日**已经入过多少无锚金额(**不含本笔**)。
 *
 * 两段:按落库时刻取候选行(窗口宽度的不变量见 `unanchoredScanWindow`)→ 按凭证
 * `metadata` 里存的日键筛。之所以绕这一圈,是因为 `ProviderTransaction` 上没有存对方
 * 交易时刻的列,而 `roundSettleTime` 是 cryptogame 的归日基准、不能借用(本单不碰 `prisma/`)。
 *
 * ⚠️ **必须在已经拿到玩家级 advisory 锁的事务里调**(见 `lockUnanchoredPlayer`):
 * 不锁的话两笔并发入账会同时读到旧累计、双双判为未超阈,而这正是这道闸要挡的事。
 */
export async function unanchoredDayTotalCents(
  tx: Prisma.TransactionClient,
  ctx: { provider: string; tenantId: string; userId: string; day: string; rowType: string },
): Promise<bigint> {
  const win = unanchoredScanWindow(ctx.day);
  const rows = await tx.providerTransaction.findMany({
    where: {
      provider: ctx.provider, tenantId: ctx.tenantId, userId: ctx.userId,
      type: ctx.rowType, createdAt: { gte: win.from, lt: win.to },
    },
    select: { amount: true, journalEntryId: true },
  });
  if (rows.length === 0) return 0n;
  const ids = rows.map((r) => r.journalEntryId).filter((v): v is string => !!v);
  const entries = ids.length
    ? await tx.journalEntry.findMany({ where: { tenantId: ctx.tenantId, id: { in: ids } }, select: { id: true, metadata: true } })
    : [];
  const dayOf = new Map<string, unknown>();
  for (const e of entries) {
    dayOf.set(e.id, (e.metadata as Record<string, unknown> | null)?.[UNANCHORED_DAY_META_KEY]);
  }
  let total = 0n;
  for (const r of rows) {
    if (creditCountsForDay(r.journalEntryId ? dayOf.get(r.journalEntryId) : undefined, ctx.day)) {
      total += r.amount;
    }
  }
  return total;
}

/**
 * 把这个玩家的无锚入账串行化(事务内 advisory 锁,事务结束自动释放)。
 *
 * 形状照 `withdrawals.requestWithdrawal` 的日限额闸:**先锁,再在锁内重算累计**,
 * 输家于是看得见赢家刚落的那一行。64 位 `hashtextextended` 是全仓口径 ——
 * 32 位的 `hashtext` 在 10 万个键上约七成概率有碰撞对,后果是两个无关玩家被莫名串行。
 */
export async function lockUnanchoredPlayer(
  tx: Prisma.TransactionClient, provider: string, tenantId: string, userId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`unanchored:${provider}:${tenantId}:${userId}`}, 0))`;
}

// `enterUnanchoredHold` 于 T08 搬进 `fundsHold.ts` —— 保护态那三列的**读写全部收在那一个
// 文件**(读方有四个、写方有三个,各处直接碰列的形态是「后台显示已解除,而提现还在被拒」)。
// 本文件保留的是无锚入账这条路**自己**的东西:当日累计、玩家级锁、三件留痕。

export interface UnanchoredAftermath {
  verdict: UnanchoredCreditVerdict;
  /** 判定时那一天的累计(**含本笔**)—— 告警与留痕要说得出「今天已经发到多少了」。 */
  dayTotalCents: bigint;
  /** 本次是不是刚挂上保护态(此前已在保护态 = false,告警据此去重)。 */
  heldNow: boolean;
}

/**
 * 事务**之后**的三件留痕:风控标记 · 审计 · 告警。全部 best-effort。
 *
 * 为什么放在事务外:它们三个都不影响「钱进没进来」,而放进事务里会让一次告警发不出去
 * 连带把已经受理的入账整个回滚 —— 对方那边这笔已经成了,回滚就是两边分叉。
 * 代价是它们可能落不下来,所以**每一条失败都在服务端日志留一行**(最后的痕迹)。
 */
export async function noteUnanchoredCredit(
  ctx: UnanchoredCreditContext, out: UnanchoredAftermath,
): Promise<void> {
  const held = out.verdict.shouldHold;
  const why = [
    out.verdict.overPerTx ? '超单笔上限' : null,
    out.verdict.overPerDay ? '超单日累计上限' : null,
  ].filter(Boolean).join(' + ');

  try {
    await prisma.riskFlag.create({
      data: {
        tenantId: ctx.tenantId, userId: ctx.userId, type: riskFlagType(UNANCHORED_CREDIT_FLAG),
        severity: held ? 'HIGH' : 'LOW',
        // 未超阈那一档**建出来就是已处置**:留痕是为了事后按 Reason 汇总,不是给人点的待办。
        status: held ? 'OPEN' : 'RESOLVED',
        resolution: held ? null : '未超阈,自动留痕(便于按对方 Reason 汇总),无需处置',
        detail: {
          provider: ctx.provider, txRef: ctx.txRef, day: ctx.day,
          amountCents: ctx.amountCents.toString(),
          dayTotalCents: out.dayTotalCents.toString(),
          reason: ctx.reason,
          overPerTx: out.verdict.overPerTx, overPerDay: out.verdict.overPerDay,
        } as Prisma.InputJsonValue,
      },
    });
  } catch (e) {
    console.error(`[unanchoredCredit] 风控标记落不下来 txRef=${ctx.txRef}:`, e instanceof Error ? e.message : e);
  }

  if (!held) return;

  // 玩家编号而不是邮箱(PRD §3.3):邮箱是选填的,本平台多数玩家没有;
  // 而 `playerNo` 是注册时分配、永不变的那个数,运营拿它一搜就到。
  const user = await prisma.user.findUnique({
    where: { id: ctx.userId }, select: { playerNo: true, username: true },
  }).catch(() => null);
  const who = user?.playerNo ?? user?.username ?? ctx.userId;

  try {
    await writeAudit({
      tenantId: ctx.tenantId, actorLabel: UNANCHORED_HOLD_BY,
      action: out.heldNow ? 'user.funds_hold.enter' : 'user.funds_hold.reinforce',
      targetType: 'user', targetId: ctx.userId,
      metadata: {
        reason: UNANCHORED_CREDIT_FLAG, provider: ctx.provider, txRef: ctx.txRef,
        amountCents: ctx.amountCents.toString(), dayTotalCents: out.dayTotalCents.toString(), day: ctx.day,
      },
    });
  } catch (e) {
    console.error(`[unanchoredCredit] 审计写不下来 txRef=${ctx.txRef}:`, e instanceof Error ? e.message : e);
  }

  // 告警文案要**说得出是哪个玩家、多少钱、为什么冻** —— 只说「无锚入账超阈」的话,
  // 运营收到之后第一件事仍然是回来翻库,那条告警等于只起了「有事发生」的作用。
  const text = unanchoredCreditAlertText({
    provider: ctx.provider, who, amountCents: ctx.amountCents, why,
    day: ctx.day, dayTotalCents: out.dayTotalCents, reason: ctx.reason, txRef: ctx.txRef,
  });
  // 不带 `href`(2026-09-19 批 2,PRD `2026-09-18-risk-case-model.md` §3.4):这条发给**平台运维**,
  // 而 `/admin/risk` 是**租户**页 —— 平台账号点进去会被弹回来。租户运营看同一件事的地方是
  // 风控告警页与顶栏待办。一个点了到不了的链接比没有链接更糟。
  await fireAlert({
    key: `unanchored-credit:${ctx.provider}:${ctx.userId}`,
    severity: 'critical',
    title: text.title,
    detail: text.detail,
  }).catch((e) => {
    console.error(`[unanchoredCredit] 告警发不出去 txRef=${ctx.txRef}:`, e instanceof Error ? e.message : e);
  });
}
