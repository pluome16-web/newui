import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { currentRequestIp } from './audit';
import { DomainError } from './domainError';
import { evaluateFundsHold, type FundsHoldReason } from './fundsHoldSpec';

/**
 * 玩家「资金保护态」的 **IO 层**(T08,PRD `2026-09-05-elitehubz-production-readiness.md` §3.3)。
 *
 * 判定在纯层 `fundsHoldSpec.ts`,库结构是 `User.fundsHoldReason / fundsHoldAt / fundsHoldBy`。
 * **本文件一条判定都不写** —— 只做三件事:读那三列、按纯层的裁决写那三列、留痕。
 *
 * ── 为什么读写都必须收在这一个文件里 ────────────────────────────────────────
 * 这条链的**读方**:提现入口 / EliteHubz 扣款 / cryptogame 扣款 / 自研与六合彩下注(2026-09-19 补)/ 后台+玩家端展示
 * 和**三个写方**(无锚入账挂上 / 充值抵平自动解除 / 后台人工解除)。
 * 各处直接碰那三列的失败形态是「后台显示已解除,而提现还在被拒」—— 两边代码单看都对,
 * typecheck 不看语义,只有玩家打客服电话才会被发现。
 * `test/fundsHold.test.ts` 钉住:那三列的**写动作**只许出现在本文件。
 *
 * ── 拒绝为什么必须是 `DomainError` ──────────────────────────────────────────
 * 裸 `Error` 会被 `handleError` 当未预期异常 → HTTP 500 +「服务器错误,请稍后重试」,
 * 真原因被吞掉;更贵的是它把一批**正常拒绝**灌进监控面的服务器错误率,真故障被淹没。
 * 提现侧抛 `WithdrawalError`、两家钱包回各自码表的「玩家不可用」档,都是这条的落地。
 */

/**
 * 拒绝时给**玩家**看的那句话。各读方共用一份 —— 各写一遍的形态是提现页说一套、
 * 游戏里弹另一套,而玩家会以为这是两回事。
 *
 * ⚠️ **不许指方位**(FP-04):客服悬浮球在 <1024px 被摁住,移动端右下角**没有**那个按钮;
 * 而这句话由服务端产出,服务端根本不知道屏宽。说入口的名字,位置交给各屏宽自己的落点。
 */
export const FUNDS_HOLD_PLAYER_MESSAGE =
  '账户处于资金保护中,提现与下注暂不可用,请联系在线客服';

/** 系统自己挂上的保护态在 `fundsHoldBy` 里长这样(schema 注释:系统写 `system:<原因>`)。 */
export function systemHoldBy(reason: FundsHoldReason): string {
  return `system:${reason}`;
}

/** 后台人工解除时的业务拒绝(原因没填、玩家不在本租户)。 */
export class FundsHoldError extends DomainError {}

type AnyClient = Prisma.TransactionClient | typeof prisma;

/**
 * 这个玩家现在挂着保护态吗?**所有读方唯一的取数口**。
 *
 * 库里出现**认不出来**的原因值(将来加了新档、或被手改过)时**原样返回**,于是各读方
 * 一律当"挂着"拦住 —— fail-closed:拿不准的时候拦住比放行安全,放行的代价是钱被提走。
 */
export async function fundsHoldOf(client: AnyClient, userId: string): Promise<FundsHoldReason | null> {
  const row = await client.user.findUnique({ where: { id: userId }, select: { fundsHoldReason: true } });
  return (row?.fundsHoldReason as FundsHoldReason | null) ?? null;
}

/**
 * 无锚入账超阈时把玩家挂进保护态(**与入账同一事务**;T07 从 `unanchoredCredit.ts` 搬来)。
 *
 * 同一事务是硬要求:分开两次写的话,入账成功而挂保护态失败 = 钱进来了、提得走,
 * 而这正是这道闸唯一要拦的事。
 *
 * 返回是否**这一次**挂上的(此前已在保护态 → false)—— 告警按它去重。
 */
export async function enterUnanchoredHold(
  tx: Prisma.TransactionClient,
  args: { userId: string; balanceCents: bigint; negativeBalanceThresholdCents: bigint; currentReason: string | null },
): Promise<boolean> {
  const verdict = evaluateFundsHold({
    balanceCents: args.balanceCents,
    negativeBalanceThresholdCents: args.negativeBalanceThresholdCents,
    currentReason: (args.currentReason as FundsHoldReason | null) ?? null,
    event: 'unanchoredCreditOverLimit',
  });
  if (verdict.next !== 'enter' || !verdict.reason) return false;
  await tx.user.update({
    where: { id: args.userId },
    data: { fundsHoldReason: verdict.reason, fundsHoldAt: new Date(), fundsHoldBy: systemHoldBy(verdict.reason) },
  });
  return true;
}

/**
 * **余额跌破阈值 → 挂 `negative_balance`**(T22,PRD §3.3;**与那笔扣款同一事务**)。
 *
 * ── 这一档只补「信号」,不补闸 ──────────────────────────────────────────────
 * PRD 承诺的「禁下注 / 禁提现」**账本早就挡死了**:不变量是「借记不得使余额转负」,
 * 玩家在 −$50 时再下任何一注都是让余额更负的借记,`postJournal` 当场抛
 * `InsufficientFundsError`;提现同理无款可提。所以本函数**不许**引出第二套判定 ——
 * 两套口径一旦分叉,「后台说冻着、账本说能扣」这种事查起来最贵。
 * 真正缺的是**有人欠着平台的钱、今天没有任何人会知道**:标记 · 告警 · 后台角标。
 *
 * ── 当前原因必须在**事务内**现读,不能收调用方的快照 ────────────────────────
 * `enterUnanchoredHold` 收的是事务外读到的 `ctx.user.fundsHoldReason`,那对它是安全的
 * (纯层第 1 条让无锚那一档**盖过**一切,读到旧值也只会重复写同一个值)。
 * 这一档相反:纯层第 2 条要求 `currentReason === null` 才进 —— 拿一个事务外读到的
 * 陈旧 `null` 去判,就会把并发刚挂上的 `unanchored_credit` **覆盖成更松的这一档**,
 * 而两个原因的解除方式不同(无锚只能人工,这一档充值抵平即自动解除)。
 * 覆盖之后玩家充一笔钱就把「对方凭空发的钱要人工看」冲掉了,零报错。
 *
 * @returns 是不是**这一次**挂上的(此前已在保护态 → false)—— 标记与告警按它去重:
 *          这个闸本身就是去重锚,所以下游不需要再开一个时间窗。
 */
export async function enterNegativeBalanceHold(
  tx: Prisma.TransactionClient,
  args: {
    tenantId: string;
    userId: string;
    /** 那笔扣款**落账之后**的余额,有符号,分。 */
    balanceCents: bigint;
    /** 已取值的阈值(≤ 0)。**只经 `negativeBalanceThresholdFor`**,不许各处读配置。 */
    negativeBalanceThresholdCents: bigint;
    /** 哪条路径把他压下去的(`eh_refund` / `deposit_reversal` / `lottery_reverse`)。只进审计。 */
    source: string;
    /** 那一笔的业务号,运营拿它一搜就到。只进审计。 */
    refKey: string;
  },
): Promise<boolean> {
  const verdict = evaluateFundsHold({
    balanceCents: args.balanceCents,
    negativeBalanceThresholdCents: args.negativeBalanceThresholdCents,
    currentReason: await fundsHoldOf(tx, args.userId), // 事务内现读,见上
    event: 'debit',
  });
  if (verdict.next !== 'enter' || !verdict.reason) return false;

  await tx.user.update({
    where: { id: args.userId },
    data: { fundsHoldReason: verdict.reason, fundsHoldAt: new Date(), fundsHoldBy: systemHoldBy(verdict.reason) },
  });
  // 审计**与挂上同事务**,理由同自动解除那条:走全局 client 的话存在「已冻住、审计没落」的窗口。
  await tx.auditLog.create({
    data: {
      tenantId: args.tenantId, actorLabel: systemHoldBy(verdict.reason),
      action: 'user.funds_hold.enter', targetType: 'user', targetId: args.userId,
      metadata: {
        reason: verdict.reason,
        balanceCents: args.balanceCents.toString(),
        thresholdCents: args.negativeBalanceThresholdCents.toString(),
        source: args.source, refKey: args.refKey,
      },
      ip: currentRequestIp(),
    },
  });
  return true;
}

/**
 * **抵平自动解除**:任何入账落账之后调一次,负余额被充平了就把三列清空(同事务)。
 *
 * ── 为什么先短路掉「没挂保护态」的人 ────────────────────────────────────────
 * 没挂保护态时无事可做,而**「进保护态」不是入账路径的职责** —— 纯层的进入分支只在
 * `currentReason === null` 时可达,短路掉它等于把这条路径钉成"只解除、绝不挂上"。
 * 负余额那一档谁来挂,是扣款侧的事(PRD §3.3),不在本单。
 *
 * ── 阈值这里传 0n 不是兜底 ──────────────────────────────────────────────────
 * 阈值只参与「进保护态」那一支,而那一支要求 `currentReason === null` —— 上面刚短路掉。
 * 也就是说走到纯层时阈值**证明不影响裁决**;`test/fundsHold.test.ts` 用「非空原因下,
 * 任意阈值裁决恒等」把这件事钉住,免得将来纯层改了口径而这里静默变错。
 * (充值路径也拿不到一个诚实的阈值:它是**按供应商**配的,而充值不属于任何供应商。)
 *
 * `unanchored_credit` **永不自动解除**(PRD §3.3):玩家充一笔钱就把「对方凭空发的钱
 * 要人工看」这件事冲掉的话,没有任何东西会报错。纯层第 4 条已经保证,这里不再判一遍。
 *
 * @returns 被解除的原因;没解除返回 null。
 */
export async function clearFundsHoldOnCredit(
  tx: Prisma.TransactionClient,
  args: { tenantId: string; userId: string; balanceCents: bigint },
): Promise<FundsHoldReason | null> {
  const current = await fundsHoldOf(tx, args.userId);
  if (!current) return null; // 没挂保护态 —— 无事可做(见上:入账路径只解除,不挂上)

  const verdict = evaluateFundsHold({
    balanceCents: args.balanceCents,
    negativeBalanceThresholdCents: 0n, // 证明不参与,见上
    currentReason: current,
    event: 'credit',
  });
  if (verdict.next !== 'clear') return null;

  await tx.user.update({
    where: { id: args.userId },
    data: { fundsHoldReason: null, fundsHoldAt: null, fundsHoldBy: null },
  });
  // 审计**与解除同事务**:走 `writeAudit` 的话它用的是全局 client,于是存在
  // 「已解除、审计没落」的窗口。`adminUserBulk` 绕过 `writeAudit` 的理由与此同源。
  await tx.auditLog.create({
    data: {
      tenantId: args.tenantId, actorLabel: 'system:balance_settled',
      action: 'user.funds_hold.auto_clear', targetType: 'user', targetId: args.userId,
      metadata: { reason: current, balanceCents: args.balanceCents.toString() },
      ip: currentRequestIp(),
    },
  });
  return current;
}

/**
 * 后台人工解除(唯一能放开 `unanchored_credit` 的路)。
 *
 * 三条硬要求,少一条这个动作就不该存在:
 * ① **原因必填,且在服务端校验**(含纯空白)—— 只在前端拦等于没拦,而事后追责唯一能问的就是它;
 * ② **租户作用域**:玩家必须属于操作员那个租户(来源是会话,不信传参);
 * ③ **写审计**,与清空三列同事务。
 *
 * 权限是 `users.manage`(不是 `users.view`)—— 「能查看 ≠ 能放行」,与「能封号 ≠ 能发钱」
 * 同一条。它由路由的 `adminScope('users.manage')` 落实。
 */
export async function releaseFundsHold(args: {
  tenantId: string; userId: string; actorLabel: string; note: string;
}): Promise<{ released: boolean; reason: FundsHoldReason | null }> {
  const note = args.note.trim();
  if (!note) throw new FundsHoldError('请填写解除原因 —— 这是事后追责时唯一能问的东西');

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findFirst({
      where: { id: args.userId, tenantId: args.tenantId },
      select: { fundsHoldReason: true },
    });
    if (!user) throw new FundsHoldError('玩家不存在或不属于本租户');
    const reason = (user.fundsHoldReason as FundsHoldReason | null) ?? null;
    // 已经不在保护态 = 幂等成功(并发双击 / 刚被充值抵平),不是错误。
    if (!reason) return { released: false, reason: null };

    await tx.user.update({
      where: { id: args.userId },
      data: { fundsHoldReason: null, fundsHoldAt: null, fundsHoldBy: null },
    });
    await tx.auditLog.create({
      data: {
        tenantId: args.tenantId, actorLabel: args.actorLabel,
        action: 'user.funds_hold.release', targetType: 'user', targetId: args.userId,
        metadata: { reason, note },
        ip: currentRequestIp(),
      },
    });
    return { released: true, reason };
  });
}
