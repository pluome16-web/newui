import 'server-only';
import { DomainError } from './domainError';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { ACCOUNT_CURRENCY } from './money';
import { bigWinVerdict, raiseBigWinFlagInTx, notifyBigWin, type BigWinVerdict } from './risk';
import { materializeVipLevel } from './vipXp';
import { vipEnabled, getVipTiers } from './vipConfig';
import {
  DRAW_EFFECT, POST_SETTLE_GROUP, chunk, drawUserFacts, winNoticeUsers, winNotice,
  vipUpgradeUserIds, isLegacyWinNotice, isLegacyBigWinFlag, WIN_NOTICE_SENDER, winNoticeTitle,
  type DrawEffectKind, type DrawUserFacts,
} from './lotteryPostSettleSpec';
import type { DispatchEvent } from './promoDispatch';

// ── 六合彩结算后效果:订阅者 `lottery-post-settle` 的 handler ─────────────────────
// 战役「六合彩结算吞吐」T06b · PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` §3.5。
//
// 一期结完(`finalizeDraw` 抢占成功、同事务发出 `lottery.settled`)之后要做三件事:
//   中奖站内信 · 大奖风控标记 · VIP 定级。
// 原来由 `settleDraw` 在事务外逐人串行直调、每件都吞异常 —— 期次已标「已开奖」之后进程若重启,
// 没做完的人**永远不补**;真要重跑,中奖信会**重发**(大奖的 10 分钟去重窗口也挡不住晚到的重试)。
//
// 现在:本期按组处理,**锚(`LotteryDrawEffect`)与信 / 标记同一个事务**:
//   · 锚写成功才发信 / 建标记;锚在 = 一定发过(信与锚要么都有要么都没有);
//   · 重试(投递失败、超时、进程重启后由批量投递补)只会对还没有锚的人做 —— 重启能补、重试不重发;
//   · 写锚用 `createManyAndReturn({ skipDuplicates })` 取回**实际新写的**那几个人,只对他们发。
//     **不许改成 `create()` + 捕获唯一冲突**:事务内唯一冲突会 ABORT 整个事务(ADR-21 约束 1)。
//
// 触发:即时 + 兜底(照充值 `dispatchDepositCreditedNow`):`settleDraw` 收尾后立即投递,
// 失败或进程在那之前退出,由 15 秒一轮的批量投递兜底。
//
// ⚠️ 冲正赛跑:冲正只要求期次是「已开奖」,而兜底可能晚到几分钟。所以
//   ① handler 开头先判期次仍是「已开奖」,不是就整条跳过;
//   ② 每组事务开头对期次行加**共享锁**并复判 —— 大期次分组发信要几十秒,期间运营冲正会穿过去。
//     冲正的状态抢占是对期次行 `updateMany`(要行锁),会等正在发信的那一组提交后再执行,
//     下一组复判时就看到已冲正,整组跳过。
// 已提交的那几组的信**不收回**(它们发出时期次确实是已开奖;冲正自己会给每个参与玩家发一封冲正信)。

class LotteryPostSettleError extends DomainError {}

/** 一次 handler 运行的结果。生产不读(订阅者只关心抛没抛);给 E2E 的观察点看是哪一步挡住的。 */
export interface PostSettleSummary {
  /** 整条跳过的原因:`NOT_SETTLED` = 第 0 步看到期次已不是「已开奖」(冲正赛跑)。 */
  skipped: null | 'NOT_SETTLED' | 'NO_TENANT';
  /** 本次新发的中奖信封数。 */
  notices: number;
  /** 本次新建的大奖标记条数。 */
  bigWins: number;
  /** 上线过渡:认出旧代码已发过 / 已建过、只补了锚的人数(信 + 标记合计)。 */
  legacyAnchored: number;
  /** 组事务开头复判时发现期次已不是「已开奖」而整组跳过的组数。 */
  groupsSkipped: number;
  /** 本次按经验算出要升级、因而调了 materializeVipLevel 的人数(它自己仍会条件更新,并发时可能已被别人升过)。 */
  vipMaterialized: number;
}

// ── 测试注入口(仅 E2E;`test/lotterySettleBatchInjection.test.ts` 钉着只许 scripts/e2e-* 调)──────

let groupSize = POST_SETTLE_GROUP;
/** 仅测试用:把每组人数改小(传 null 还原),几个中奖玩家就能造出「跨组」。 */
export function _setPostSettleGroupForTest(n: number | null): void {
  groupSize = n ?? POST_SETTLE_GROUP;
}

// (成员上不写块注释:`test/wagerVenueSpec.test.ts` 的去注释正则会把「{ 紧跟块注释」一路吞到后面某个「*/ }」。)
//   afterAnchors     —— 组事务内、锚已写、信 / 标记还没写:在这里抛 = 整组回滚(G5「发信中途失败」);
//   afterGroupCommit —— 组事务提交之后、下一组开始之前:在这里冲正 = 「冲正穿插分组发信」;
//   onSummary        —— handler 跑完(含整条跳过)时的结果。
export interface PostSettleProbe {
  afterAnchors?: (info: { kind: DrawEffectKind; group: number; userIds: string[] }) => Promise<void> | void;
  afterGroupCommit?: (info: { kind: DrawEffectKind; group: number }) => Promise<void> | void;
  onSummary?: (s: PostSettleSummary) => void;
}
let probe: PostSettleProbe | null = null;
/** 仅测试用:在结算后效果的组事务中途插观察点(传 null 还原)。 */
export function _setPostSettleProbeForTest(p: PostSettleProbe | null): void {
  probe = p;
}

/**
 * 组事务开头:对期次行加共享锁,复判它仍是「已开奖」。
 * ⚠️ 原本这里协调的是「整期冲正」(`updateMany … status:'SETTLED'` 抢占该行写锁)——
 * 该功能已于 2026-09-22 下线,当前没有任何路径会把已结算期次的状态改回去;
 * 这把共享锁与复判逻辑本身无害,保留原状(未在本轮改动范围内评估是否值得简化)。
 */
async function stillSettledLocked(tx: Prisma.TransactionClient, tenantId: string, drawId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ status: string }>>`
    SELECT "status"::text AS "status" FROM "LotteryDraw" WHERE "id" = ${drawId} AND "tenantId" = ${tenantId} FOR SHARE`;
  return rows[0]?.status === 'SETTLED';
}

/** 订阅者 `lottery-post-settle` 的 handler。抛错 = 本次投递失败,投递层按至少一次重试(锚兜住重复)。 */
export async function runLotteryPostSettle(ev: DispatchEvent): Promise<PostSettleSummary> {
  const s: PostSettleSummary = { skipped: null, notices: 0, bigWins: 0, legacyAnchored: 0, groupsSkipped: 0, vipMaterialized: 0 };
  const done = () => { probe?.onSummary?.(s); return s; };
  const p = (ev.payload ?? {}) as Record<string, unknown>;
  const drawId = typeof p.drawId === 'string' ? p.drawId : '';
  // 缺 drawId 就抛(不静默当成功):抛了会重试并最终标 failed,服务状况页的 failedTotal 看得见。
  if (!drawId) throw new LotteryPostSettleError(`lottery.settled 事件 ${ev.id} 的载荷里读不到 drawId —— 载荷版本与订阅者对不上`);
  const tenantId = ev.tenantId;

  // ── 第 0 步:期次仍是「已开奖」才做(冲正赛跑,见文件头)───────────────────────────
  const draw = await prisma.lotteryDraw.findFirst({
    where: { id: drawId, tenantId },
    select: { status: true, issue: true, lotteryCode: true, drawNumbers: true, specialNumber: true, settledAt: true },
  });
  if (!draw || draw.status !== 'SETTLED') { s.skipped = 'NOT_SETTLED'; return done(); }
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) { s.skipped = 'NO_TENANT'; return done(); }

  // ── 第 1 步:一次读出本期(玩家, 状态)汇总 ───────────────────────────────────────────
  const agg = await prisma.lotteryBet.groupBy({
    by: ['userId', 'status'], where: { tenantId, drawId, status: { in: ['WON', 'LOST', 'DRAWN'] } },
    _sum: { amountCents: true, payoutCents: true },
  });
  const facts = drawUserFacts(agg.map((r) => ({
    userId: r.userId, status: r.status, amountCents: r._sum.amountCents ?? 0n, payoutCents: r._sum.payoutCents ?? 0n,
  })));
  const winners = winNoticeUsers(facts);
  const bigWinners: Array<{ f: DrawUserFacts; v: BigWinVerdict }> = [];
  for (const f of facts) {
    const v = bigWinVerdict(tenant, { payoutAmount: f.bigWinPayoutCents, currency: ACCOUNT_CURRENCY, source: draw.lotteryCode });
    if (v) bigWinners.push({ f, v });
  }

  // ── 上线过渡(删除条件见 lotteryPostSettleSpec「上线过渡」段:上线满 24 小时后的下一个发布删除)──
  // 该期一个锚都没有时,认出旧代码已发过信 / 已建过标记的人:只补锚、不再做。
  const legacyWin = new Set<string>();
  const legacyBig = new Set<string>();
  const anyAnchor = await prisma.lotteryDrawEffect.findFirst({ where: { tenantId, drawId }, select: { id: true } });
  if (!anyAnchor) {
    for (const ids of chunk(winners.map((w) => w.userId), groupSize)) {
      const olds = await prisma.notification.findMany({
        where: { tenantId, audience: 'USER', targetUserId: { in: ids }, senderLabel: WIN_NOTICE_SENDER, title: winNoticeTitle(draw.issue) },
        select: { targetUserId: true, senderLabel: true, title: true, createdAt: true },
      });
      for (const n of olds) if (n.targetUserId && isLegacyWinNotice(n, draw, n.targetUserId)) legacyWin.add(n.targetUserId);
    }
    for (const ids of chunk(bigWinners.map((b) => b.f.userId), groupSize)) {
      const olds = await prisma.riskFlag.findMany({
        where: { tenantId, userId: { in: ids }, type: 'big_win' },
        select: { userId: true, type: true, detail: true, createdAt: true },
      });
      for (const f of olds) if (isLegacyBigWinFlag(f, draw, f.userId)) legacyBig.add(f.userId);
    }
  }

  // ── 第 2 步:中奖信(锚与信同事务,按组)────────────────────────────────────────────
  const kindWin = DRAW_EFFECT.WIN_NOTICE;
  const winGroups = chunk(winners, groupSize);
  for (let g = 0; g < winGroups.length; g++) {
    const group = winGroups[g];
    const sent = await prisma.$transaction(async (tx) => {
      if (!(await stillSettledLocked(tx, tenantId, drawId))) return null;
      const fresh = await tx.lotteryDrawEffect.createManyAndReturn({
        data: group.map((w) => ({ tenantId, drawId, userId: w.userId, kind: kindWin })),
        skipDuplicates: true, select: { userId: true },
      });
      await probe?.afterAnchors?.({ kind: kindWin, group: g, userIds: fresh.map((r) => r.userId) });
      const freshIds = new Set(fresh.map((r) => r.userId));
      const toSend = group.filter((w) => freshIds.has(w.userId) && !legacyWin.has(w.userId));
      if (toSend.length > 0) {
        await tx.notification.createMany({
          data: toSend.map((w) => {
            const n = winNotice({ issue: draw.issue, drawNumbers: draw.drawNumbers, specialNumber: draw.specialNumber, payoutCents: w.winPayoutCents, currency: ACCOUNT_CURRENCY });
            // 字段与 `notifications.sendToTenantUsers` 定向发一人时写的逐字一致(玩家消息中心按它们读)。
            return { tenantId, audience: 'USER', targetUserId: w.userId, senderType: 'TENANT', senderLabel: n.senderLabel, title: n.title, body: n.body };
          }),
        });
      }
      return { sent: toSend.length, legacy: fresh.length - toSend.length };
    });
    if (sent === null) { s.groupsSkipped++; continue; }
    s.notices += sent.sent; s.legacyAnchored += sent.legacy;
    await probe?.afterGroupCommit?.({ kind: kindWin, group: g });
  }

  // ── 第 3 步:大奖标记(锚与标记同事务;通知运营在提交之后,best-effort)──────────────
  const kindBig = DRAW_EFFECT.BIG_WIN;
  const bigGroups = chunk(bigWinners, groupSize);
  for (let g = 0; g < bigGroups.length; g++) {
    const group = bigGroups[g];
    const raised = await prisma.$transaction(async (tx) => {
      if (!(await stillSettledLocked(tx, tenantId, drawId))) return null;
      const fresh = await tx.lotteryDrawEffect.createManyAndReturn({
        data: group.map((b) => ({ tenantId, drawId, userId: b.f.userId, kind: kindBig })),
        skipDuplicates: true, select: { userId: true },
      });
      await probe?.afterAnchors?.({ kind: kindBig, group: g, userIds: fresh.map((r) => r.userId) });
      const freshIds = new Set(fresh.map((r) => r.userId));
      const toRaise = group.filter((b) => freshIds.has(b.f.userId) && !legacyBig.has(b.f.userId));
      for (const b of toRaise) await raiseBigWinFlagInTx(tx, tenantId, b.f.userId, b.v);
      return { raised: toRaise, legacy: fresh.length - toRaise.length };
    });
    if (raised === null) { s.groupsSkipped++; continue; }
    s.bigWins += raised.raised.length; s.legacyAnchored += raised.legacy;
    await probe?.afterGroupCommit?.({ kind: kindBig, group: g });
    // 提交之后再通知:通知不进事务(站内信给运营是 best-effort),失败不回滚已建的标记。
    // 接受的风险(PRD §10 最后一行):超时未打断的旧 handler 与重试并发时,这条通知可能多一次;标记本身不重。
    for (const b of raised.raised) await notifyBigWin(tenantId, b.f.userId, b.v);
  }

  // ── 第 4 步:VIP 定级(内存算目标等级,只对要升级的人调;它本身幂等)────────────────
  if (vipEnabled(tenant)) {
    const tiers = getVipTiers(tenant);
    for (const ids of chunk(facts.map((f) => f.userId), groupSize)) {
      const users = await prisma.user.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, vipXp: true, vipLevel: true } });
      for (const id of vipUpgradeUserIds(users, tiers)) {
        await materializeVipLevel(tenant, id);
        s.vipMaterialized++;
      }
    }
  }
  return done();
}
