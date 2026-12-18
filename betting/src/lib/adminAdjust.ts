import { prisma } from './prisma';
import { DomainError } from './domainError';
import { getOrCreateAccount, postJournal } from './ledger';
import { creditCash, keys } from './rewards';
import { scopeBudget } from './rewardScopes';
import { loadAdjustLimits, overAdjustLimit } from './adjustLimits';
import { RewardBudgetError } from './rewardBudget';
import { isSupportedCurrency, toMinorUnits, fromMinorUnits } from './money';
import { writeAudit, writeRejectionAudit } from './audit';

// 后台「调整用户余额」的服务层。
//
// 2026-08-02 从 `api/admin/users/route.ts` **原样搬出**(判定与账本形状一字未改)。
// 搬的理由只有一个:统一审批闸的执行器必须能调它 —— 而它原来是路由里的一段,
// 审批通过时没有任何东西可调。**执行器绝不许把这段逻辑再抄一遍**:
// 复制一份判定必然漂移,而漂移的形态是「走审批的调额和不走审批的调额,账本长得不一样」,
// 报表口径当场分叉且不报错。
//
// 护栏口径见 `.claude/rules/money-and-ledger.md`「人工调额」那节 —— 这条路径
// 是唯一没有业务事实做锚的资金出口,所有护栏都长在它自己身上。

export class AdminAdjustError extends DomainError {}

export interface AdjustInput {
  tenantId: string;
  userId: string;
  currency: string;
  /** 人可读金额字符串(如 "12.34")。**不接受 number** —— 金额红线。 */
  amount: string;
  /** 幂等钥匙。由**提交那一刻**的后台弹窗生成,重试/双击/刷新重提都带同一个值。
   *  走审批时它在提交时就被固化进 payload:执行时现生成的话,幂等锚失效 = 重复执行发两次钱。 */
  opRef: string;
  reason: string;
  /** 账本 metadata 与 sourceMeta 里的 `by`。**走审批时这里填提交人,不是批准人** ——
   *  决定金额和对象的是他,开关的开合不该让报表口径漂移。 */
  actorLabel: string;
}

export interface AdjustResult {
  minor: bigint;
  /** true = 这次请求没有再动钱(幂等短路)。调用方据此决定不再写审计。 */
  duplicated: boolean;
  adjusted: string;
  currency: string;
}

/**
 * 执行一笔人工调额。加钱走 L1 发放原语(幂等/预算/留痕/事件一次到位),
 * 扣钱不占预算但同样要幂等。
 *
 * 抛 `AdminAdjustError` 的都是「人能看懂并能改」的拒绝(参数、超限、预算不足);
 * 其余异常原样上抛。
 */
export async function adjustUserBalance(input: AdjustInput): Promise<AdjustResult> {
  try {
    return await adjustUserBalanceCore(input);
  } catch (e) {
    // ── 被拒的尝试也要留痕(2026-09-19,T17)──────────────────────────────────
    // 只看得到成功的调额,就查不出「谁在试超上限的数、谁在反复撞预算」。写在**服务层**而不是路由:
    // 直接点与审批通过后由执行器调本函数是两个入口,留在路由里走审批的那些笔又没有(同一判据,见下方审计那段)。
    // 只记**业务拒绝**(参数 / 超限 / 预算不足 / 扣到负数);未预期的异常(含审计写不进去)不是「被拒」,原样上抛。
    // 事务外尽力而为:审计写不进去不改变拒绝本身。
    const rejectReason = e instanceof AdminAdjustError ? e.message
      : e instanceof Error && e.message === 'INSUFFICIENT_FUNDS' ? '用户余额不足,无法扣减' : null;
    if (rejectReason) {
      await writeRejectionAudit({
        tenantId: input.tenantId, actorLabel: input.actorLabel, action: 'user.adjust',
        targetType: 'user', targetId: input.userId, reason: rejectReason,
        metadata: { currency: input.currency, amountInput: input.amount, reason: input.reason, opRef: input.opRef },
      });
    }
    throw e;
  }
}

async function adjustUserBalanceCore(input: AdjustInput): Promise<AdjustResult> {
  const { tenantId, userId, currency, opRef, reason, actorLabel } = input;

  if (!isSupportedCurrency(currency)) throw new AdminAdjustError('不支持的币种');
  let minor: bigint;
  try {
    minor = toMinorUnits(input.amount, currency);
  } catch {
    throw new AdminAdjustError('金额格式不正确');
  }
  if (minor === 0n) throw new AdminAdjustError('金额不能为 0');

  // 单笔上限是本机制的**主护栏**(累计预算在没配额度时不拦截,见 adjustLimits.ts)。
  // 按绝对值判:多打一个 0 在扣钱方向同样是事故。
  //
  // ⚠️ 走审批时这里会被**执行的那一刻**重新读一遍 —— 挂起期间上限可能被调低,
  // 按批准时的尺子算(PRD §3.3 闸③)。所以这道校验必须留在服务层,不能只在提交侧做。
  const { maxPerTxCents } = await loadAdjustLimits(tenantId);
  if (overAdjustLimit(minor, maxPerTxCents)) {
    throw new AdminAdjustError(
      `单笔调额不得超过 ${fromMinorUnits(maxPerTxCents, currency)} ${currency}(可在「资金限额」页调整)`,
    );
  }

  const idempotencyKey = keys.adminAdjust(userId, opRef);
  const meta = { by: actorLabel, opReason: reason, opRef };
  let duplicated = false;

  try {
    await prisma.$transaction(async (tx) => {
      if (minor > 0n) {
        // 加钱走 L1 统一原语 —— 幂等 / 预算 / RewardGrant 留痕 / 事件一次到位。
        // 账本形状与此前手写的完全一致(ADJUSTMENT + EXTERNAL→USER),报表口径不漂。
        const res = await creditCash.grant(tx, {
          tenantId, userId, amountCents: minor, currency,
          reason: 'admin_adjust', idempotencyKey, budgetRef: scopeBudget('mech:admin_adjust'),
          sourceType: 'admin_adjust', journalMeta: meta, sourceMeta: meta,
        });
        if (!res.granted) duplicated = true;
      } else {
        // 扣钱:预算管的是「发出去多少」,往回收不占预算,故不走发放原语;
        // 但**同样要幂等** —— 重复扣两次一样是错的,只是方向相反。
        // 幂等闸用 createMany(skipDuplicates) 判 count,不用 create + 捕获唯一冲突:
        // 事务内唯一冲突会 ABORT 整个事务(ADR-21 约束 1),重复提交会变成 500 而非干净短路。
        const ins = await tx.rewardGrant.createMany({
          data: [{
            tenantId, userId, idempotencyKey,
            primitive: 'adminAdjust.debit', amountCents: minor, currency,
            sourceType: 'admin_adjust', budgetKind: 'none', sourceMeta: meta,
          }],
          skipDuplicates: true,
        });
        if (ins.count === 0) { duplicated = true; return; }

        const userAcc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency, userId });
        const extAcc = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency });
        await postJournal(tx, {
          tenantId, type: 'ADJUSTMENT', metadata: { reason: 'admin_adjust', ...meta },
          // 直接复用这次调额已有的锚(`keys.adminAdjust(userId, opRef)`)——
          // 它就是「这一次人工调额」的身份,账本层不该另发明一个。
          idempotencyKey,
          postings: [
            { account: extAcc, amount: -minor },
            { account: userAcc, amount: minor },
          ],
        });
      }
      // 审计**与业务同一事务**(T17):写不进去 → 上面的余额 / 发放留痕 / 分录一起回滚。
      // 加钱 / 扣钱两条分支共用这一句;幂等短路时不写(扣钱分支的短路在上面 `return`,加钱分支靠 duplicated)。
      if (!duplicated) {
        await writeAudit({
          tenantId, actorLabel, action: 'user.adjust', targetType: 'user', targetId: userId,
          metadata: { currency, amount: minor.toString(), reason, opRef },
          tx,
        });
      }
    });
  } catch (e) {
    if (e instanceof RewardBudgetError) throw new AdminAdjustError(`调额预算不足:${e.message}`);
    throw e;
  }

  // ── 审计写在这里,不在路由里(2026-08-31 资金板块盘点 #6),且在业务事务**里面**(2026-09-19 T17)──
  //
  // 它原来长在 `/api/admin/users` 的 POST 里。而**审批闸打开之后这条路径有两个入口**:
  // 运营直接点(走路由)与审批通过后执行(走 `approvalActions` 的执行器,只调本函数)。
  // 执行器按设计「只调既有业务函数,不重写任何判定」—— 于是走审批的那些笔
  // **在审计日志里根本没有 `user.adjust` 这条动作**,只剩一条 `approval.executed`,
  // 而它的 targetType 是 ApprovalRequest、不带金额也不带原因:
  // 按动作筛查不到、按用户查也查不到。
  //
  // 闸恰恰是给「最该被复核的那些笔」开的,结果那些笔的留痕反而更少 —— 这是反的。
  // 判据推广:**凡是「直接调」与「审批后调」共用同一个业务函数的动作,
  // 它的副作用(审计 / 风控标记 / 通知)必须和业务逻辑住在一起**,
  // 留在某一个调用点里就等于另一个调用点没有。
  //
  // 幂等短路时不写:这次请求没有再动钱,写了会让审计笔数比真实发生的多。
  // (写入点在上面的事务里 —— 业务先提交、审计后写的话,进程死在两步之间就留下一笔没有痕迹的钱。)

  return { minor, duplicated, adjusted: fromMinorUnits(minor, currency), currency };
}
