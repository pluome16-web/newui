import 'server-only';
import { DomainError } from './domainError';
import { Prisma, type ApprovalStatus } from '@prisma/client';
import { prisma } from './prisma';
import { writeAudit } from './audit';
import { getAction, tryGetAction, type ApprovalExecuteContext } from './approvalActions';
import {
  APPROVAL_ACTION_KEYS, actionLabel, approvalGate, approvePermissionOf, dedupeKeyOf, needsApproval,
  parseApprovalConfig, payloadHashOf, requiredFor, forcedRequiredFor, staleVerdict, submitPermissionOf, waitingForText,
  type ApprovalActionKey, type ApprovalConfig, type ApproverCounts,
} from './approvalSpec';
import { submitPermissionOfRelax } from './controlRelaxSpec';
import { TENANT_SUPER_ROLE_NAME } from './permissions';
import { approvalOutcomeText } from './approvalOutcomeText';
import { actionableInboxWhereOf, inboxWhereOf } from './approvalPageSpec';
import { sendToOperator } from './notifications';
import { parseFundsPage } from './fundsListSpec';

// 统一审批闸的**内核**(PRD 2026-08-02)。提交 / 批准 / 驳回 / 撤回 / 列表。
//
// 形态抄 `lottery.reviewDraw`(全站唯一一套已实现的双人复核):
//   行锁内复检 → 达标 CAS 翻认领态 → **事务外**执行。
// 抄它是因为那三步各自防一件事,少一步就漏一类:
//   ① 不加行锁 → 两个批准人各读到同一份 approvedBy 再各自写回,**互相覆盖计数**;
//   ② 不翻认领态 → 并发达标时执行器跑两遍;
//   ③ 在事务里执行 → 业务函数自己也开事务(嵌套),且长事务把行锁攥着不放。

export class ApprovalError extends DomainError {}

// ── 配置读写 ────────────────────────────────────────────────────────────────
export async function loadApprovalConfig(tenantId: string): Promise<ApprovalConfig> {
  const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { config: true } });
  return parseApprovalConfig((t?.config as { approvals?: unknown } | null)?.approvals);
}

// ── 谁批得了 ────────────────────────────────────────────────────────────────
/** 一名在职操作员在**权限这件事上**的全部事实。租户超管 = 自动持有全部租户域权限。 */
interface ApproverRow {
  id: string; email: string; name: string | null; isSuper: boolean; roleId: string | null;
  roleName: string | null; perms: string[];
}

async function activeOperators(tenantId: string): Promise<ApproverRow[]> {
  const ops = await prisma.operator.findMany({
    where: { tenantId, status: 'ACTIVE' },
    select: { id: true, email: true, name: true, isSuper: true, roleId: true, role: { select: { name: true, permissions: true } } },
  });
  return ops.map((o) => ({
    id: o.id, email: o.email, name: o.name, isSuper: o.isSuper, roleId: o.roleId,
    roleName: o.role?.name ?? null, perms: o.role?.permissions ?? [],
  }));
}

/**
 * 租户超管 = `isSuper` 标志位,**或**角色是那个锁定的「超级管理员」角色 —— 两者都该
 * 动态持有全部审批权限,与 `adminSession.ts` 的 `isTenantSuper`/`hasPermission` 同一条判据。
 *
 * ⚠️ **改前(2026-09-22 之前)这里只判 `isSuper`,不认角色名**——`role.permissions` 是建角色那一刻
 * 写死的快照,后来权限系统新增的键(如 `users.adjust`,2026-07-27 才拆出来)永远补不进旧租户
 * 建号时就拍死的那张表。实撞:某租户「超级管理员」角色 2026-07-24 建的,`isSuper=false`(靠角色而非
 * 标志位担任超管),快照里没有 `users.adjust`——于是这个角色的人提交调整余额,批准后执行前的
 * 复核判定"已不具备权限",申请白白作废,而这人明明顶着"超级管理员"的名号。
 */
const holds = (o: { isSuper: boolean; roleName?: string | null; perms: string[] }, perm: string): boolean =>
  o.isSuper || o.roleName === TENANT_SUPER_ROLE_NAME || o.perms.includes(perm);

/** 一个操作员显示成什么。**邮箱是唯一稳定可辨的标识**,名字可空、可重名。 */
const operatorLabelOf = (o: { email: string; name: string | null }): string => (o.name ? `${o.name}(${o.email})` : o.email);

// 「本租户持 `approvals.review` 的在职操作员数」的算法搬去了 `approverCount.ts`(批 3:为了打断
// `promoRuleAdmin` → `approvals` → `approvalActions` → `promoRuleAdmin` 这条 import 环,见那里的文件头)。
// **这里原名再导出** —— 既有 import 路径不受影响,且「算法只有一份」这条没变。
export { countApprovers } from './approverCount';

/**
 * 「这次改动之后,**每一类动作**各还剩几个人批得了」。
 *
 * **算法只有这一份,调用点不许自己数。** 四个入口(审批配置 PUT / 停用·改角色 / 删操作员 /
 * 改角色权限)各自算一遍的话,算错的那个入口就是一道静默削弱的闸 —— 而它失效的形态是
 * 「闸开着却没人能批,提现与调额全线卡死且再也解不开」。
 *
 * ⚠️ **2026-09-20(T14)由一个总数改成按动作分**:批准权限按动作配(`approvePermission`),
 * 总数够不代表挡路的那一类有人批。override 也跟着改成描述**这次改了什么**,而不是
 * 「改完还算不算审批人」—— 后者要调用方自己先把结论算出来一次,而那正是「两处各判一套」的入口。
 */
export interface ApproverOverride {
  /** 这个操作员。 */
  operatorId?: string;
  /** 他改后还在不在职(停用 / 删除传 false)。 */
  operatorActive?: boolean;
  /** 他改后挂哪个角色(`null` = 不挂角色);不传 = 不变。 */
  operatorRoleId?: string | null;
  /** 这个角色。 */
  roleId?: string;
  /** 该角色改后给哪些权限(影响它下面所有人)。 */
  rolePermissions?: string[];
}

export async function approverCountsAfter(
  tenantId: string,
  override: ApproverOverride = {},
): Promise<ApproverCounts> {
  const ops = await activeOperators(tenantId);
  // 改指派时要拿**新角色**的权限与名字 —— 忘了名字这一步的形态是「模拟把他从超级管理员
  // 换成普通角色,这一步的计算却仍然把他当超管数进去」(`holds` 认角色名,见上面的说明)。
  let movedPerms: string[] = [];
  let movedRoleName: string | null = null;
  if (override.operatorId && override.operatorRoleId !== undefined && override.operatorRoleId !== null) {
    const r = await prisma.adminRole.findFirst({
      where: { id: override.operatorRoleId, tenantId }, select: { name: true, permissions: true },
    });
    movedPerms = r?.permissions ?? [];
    movedRoleName = r?.name ?? null;
  }
  const effective = ops.flatMap((o): ApproverRow[] => {
    if (override.operatorId === o.id && override.operatorActive === false) return [];
    if (o.isSuper) return [o]; // isSuper 是独立标志位,角色改不动它
    let roleId = o.roleId;
    let roleName = o.roleName;
    let perms = o.perms;
    if (override.operatorId === o.id && override.operatorRoleId !== undefined) {
      roleId = override.operatorRoleId;
      roleName = override.operatorRoleId === null ? null : movedRoleName;
      perms = override.operatorRoleId === null ? [] : movedPerms;
    }
    if (override.roleId && roleId === override.roleId) perms = override.rolePermissions ?? [];
    return [{ ...o, roleId, roleName, perms }];
  });
  const counts: ApproverCounts = {};
  for (const key of APPROVAL_ACTION_KEYS) {
    const perm = approvePermissionOf(key);
    counts[key] = effective.filter((o) => holds(o, perm)).length;
  }
  return counts;
}

/** 现在(不做任何改动)每一类各有几个人批得了。 */
export function countApproversByAction(tenantId: string): Promise<ApproverCounts> {
  return approverCountsAfter(tenantId, {});
}

/**
 * 「这张单等谁批」—— 批得了这一类、且不是提交人的那些人(提交人不能批自己的)。
 *
 * 提交点拿它点名,运营才知道下一步该找谁;只说「需 2 人批准」的话,他能做的只有挨个问同事。
 */
export async function approversFor(
  tenantId: string, actionKey: string, excludeOperatorId?: string,
): Promise<string[]> {
  const perm = approvePermissionOf(actionKey);
  return (await activeOperators(tenantId))
    .filter((o) => o.id !== excludeOperatorId && holds(o, perm))
    .map(operatorLabelOf);
}

/**
 * 这个操作员**批得了哪几类动作**。
 *
 * **只有这一份口径**:列表、侧栏角标、批准 / 驳回接口的 403 都调它。各算一遍的形态是
 * 「角标说有 3 条待我审,点进去列表只有 1 条」,或者更糟 ——「列表里点不动的那一行,接口却放行」。
 */
export async function approvableActionKeys(tenantId: string, operatorId: string): Promise<string[]> {
  const op = await prisma.operator.findFirst({
    where: { id: operatorId, tenantId, status: 'ACTIVE' },
    select: { isSuper: true, role: { select: { name: true, permissions: true } } },
  });
  if (!op) return [];
  const me = { isSuper: op.isSuper, roleName: op.role?.name ?? null, perms: op.role?.permissions ?? [] };
  return APPROVAL_ACTION_KEYS.filter((k) => holds(me, approvePermissionOf(k)));
}

/** 这张单是哪一类动作(批准 / 驳回接口按它取要什么权限)。 */
export async function actionKeyOfRequest(tenantId: string, requestId: string): Promise<string | null> {
  const r = await prisma.approvalRequest.findFirst({
    where: { id: requestId, tenantId }, select: { actionKey: true },
  });
  return r?.actionKey ?? null;
}

/**
 * **执行前重核**(PRD §3.4 第 2 条)。返回 null = 放行;否则返回一句说清**谁、为什么**的拒绝理由。
 *
 * 批准达标到真的执行之间可能隔了几天(两人批的单子等第二个人)。期间:
 *  · 投票人被停用 / 被删 / 角色被拿掉审批权 → 他那一票不该再算数;
 *  · 提交人被停用 / 失去这一类的提交权限 → 这张单本来就不该由他提。
 * 不重核的形态是「一个已经被停用的人的批准,今天仍然能把钱发出去」,而账目全对、零报错。
 *
 * ⚠️ 提交权限对 `control.relax` **不是注册表里那一个值** —— 它按路径前缀算
 * (六合彩来源要 `lottery.manage`,见 T13c 的 `submitPermissionOfRelax`);
 * 照注册表判的话,六合彩那几张单会被误判成「提交人没权限」而全部失败。
 */
async function recheckActors(
  tenantId: string,
  row: { actionKey: string; requestedBy: string; requestedByLabel: string; approvedBy: string[]; payload: unknown },
): Promise<string | null> {
  const ops = await prisma.operator.findMany({
    where: { tenantId },
    select: { id: true, email: true, name: true, status: true, isSuper: true, role: { select: { name: true, permissions: true } } },
  });
  const byId = new Map(ops.map((o) => [o.id, o]));
  const who = (id: string, fallback: string) => {
    const o = byId.get(id);
    return o ? operatorLabelOf(o) : fallback;
  };
  const check = (id: string, perm: string, role: '投票人' | '提交人', fallback: string): string | null => {
    const o = byId.get(id);
    if (!o) return `${role} ${fallback} 的账号已被删除,${role === '投票人' ? '其批准作废' : '这张申请作废'} —— 请重新提交`;
    if (o.status !== 'ACTIVE') return `${role} ${operatorLabelOf(o)} 已被停用,${role === '投票人' ? '其批准作废' : '这张申请作废'} —— 请重新提交`;
    if (!holds({ isSuper: o.isSuper, roleName: o.role?.name ?? null, perms: o.role?.permissions ?? [] }, perm)) {
      return `${role} ${operatorLabelOf(o)} 已不具备「${perm}」权限,${role === '投票人' ? '其批准作废' : '这张申请作废'} —— 请重新提交`;
    }
    return null;
  };

  const approvePerm = approvePermissionOf(row.actionKey);
  for (const id of row.approvedBy) {
    const bad = check(id, approvePerm, '投票人', who(id, id));
    if (bad) return bad;
  }
  const items = ((row.payload ?? {}) as { items?: { path: string }[] }).items;
  const submitPerm = row.actionKey === 'control.relax'
    ? submitPermissionOfRelax(Array.isArray(items) ? items : [])
    : submitPermissionOf(row.actionKey);
  return check(row.requestedBy, submitPerm, '提交人', row.requestedByLabel);
}

// ── 提交 ────────────────────────────────────────────────────────────────────
export interface SubmitInput {
  tenantId: string;
  actionKey: ApprovalActionKey;
  payload: unknown;
  targetId?: string | null;
  /** 目标对象自身的指纹(如 PromoRule.contentHash)。批准时比对,变了即作废。 */
  targetFingerprint?: string | null;
  operatorId: string;
  operatorLabel: string;
  /**
   * **这一次强制审批**(T12a):不读总开关,人数取 `forcedRequiredFor`(下限 1)。由提交点**按业务判定**传 ——
   * 目前只有超过人工入账单笔上限的不明来款认领(D-586)。不传 = 行为与改造前一字不变。
   */
  force?: boolean;
}

export interface SubmitResult {
  id: string;
  requiredCount: number;
  /** 批得了这一类、又不是提交人的那些人(显示名 / 邮箱)。 */
  approvers: string[];
  /** 「等谁批」的成句提示。**口径只有一份**(`waitingForText`)——
   *  各提交点自己拼的话,同一件事在八个页面上会有八种说法。 */
  approverHint: string;
}

/**
 * 建一条待审申请。
 *
 * **撞唯一约束不等于"重复提交"** —— 占位的那条可能已经过期/执行中断了,
 * 只是状态还写着 PENDING/EXECUTING(惰性过期的必然结果)。所以撞了先判一次死活:
 * 已经不在途的就地落终态、释放占位、重试一次;真·在途的才拒绝。
 * 少了这一步的表现是「这笔提现永远提交不了审批,而且没有任何提示」。
 */
export async function submitApproval(input: SubmitInput): Promise<SubmitResult> {
  const action = getAction(input.actionKey);
  const parsed = action.payloadSchema.safeParse(input.payload);
  if (!parsed.success) {
    throw new ApprovalError(`提交内容不合法:${parsed.error.issues[0]?.message ?? '参数错误'}`);
  }
  const payload = parsed.data as Record<string, unknown>;
  const payloadHash = payloadHashOf(payload);
  const dedupeKey = dedupeKeyOf(input.targetId, payloadHash);
  const cfg = await loadApprovalConfig(input.tenantId);
  const requiredCount = input.force ? forcedRequiredFor(cfg, input.actionKey) : requiredFor(cfg, input.actionKey);

  const data = {
    tenantId: input.tenantId,
    actionKey: input.actionKey,
    dedupeKey,
    activeDedupeKey: dedupeKey,
    payload: payload as Prisma.InputJsonValue,
    payloadHash,
    targetFingerprint: input.targetFingerprint ?? null,
    targetType: action.targetType,
    targetId: input.targetId ?? null,
    requestedBy: input.operatorId,
    requestedByLabel: input.operatorLabel,
    // 快照,不是批准时现读 —— 抄 LotteryDraw.reviewersRequired 那行注释的教训:
    // 现读的话,把人数从 2 调到 1 会让在途请求的门槛当场降低。
    requiredCount,
  };

  let row;
  try {
    row = await prisma.approvalRequest.create({ data });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const released = await releaseStaleHolder(input.tenantId, input.actionKey, dedupeKey);
    if (!released) throw new ApprovalError('该操作已在审批中,请勿重复提交');
    row = await prisma.approvalRequest.create({ data });
  }

  await writeAudit({
    tenantId: input.tenantId, actorLabel: input.operatorLabel, action: 'approval.submit',
    targetType: 'ApprovalRequest', targetId: row.id,
    metadata: { actionKey: input.actionKey, targetId: input.targetId ?? null, requiredCount, payloadHash },
  });
  const approvers = await approversFor(input.tenantId, input.actionKey, input.operatorId);
  return { id: row.id, requiredCount, approvers, approverHint: waitingForText(approvers) };
}

/** 落终态时要用到的那几列。三处清扫共用同一份 select —— 少取一列,通知里就说不出是哪个动作。 */
const STALE_SELECT = {
  id: true, status: true, createdAt: true, executingAt: true,
  actionKey: true, targetId: true, requestedBy: true, requestedByLabel: true,
} as const;

type StaleRow = {
  id: string; status: string; createdAt: Date; executingAt: Date | null;
  actionKey: string; targetId: string | null; requestedBy: string; requestedByLabel: string;
};

/**
 * 惰性判定落终态的**唯一实现**:落库 → 写审计 → 通知提交人。
 *
 * 三处清扫(提交撞占位 / 批准前 / 列表读取)都调它,**而且只在这一次更新真的改了行状态时才写**
 * (`updateMany` 命中行数 > 0):三处可能先后碰到同一行,各写一条的话审计里会出现两条
 * 「已过期」,而运营读审计是在数「发生过几次」。
 *
 * 过期与执行中断此前**只把行落成终态、什么都不写**(PRD §3.4 第 3 条):运营以为在等人批,
 * 其实单子早就没了 —— 没有审计、没有通知,页面上那一行从待审列表里消失而已。
 */
async function finalizeStale(
  tenantId: string, row: StaleRow, verdict: { status: 'EXPIRED' | 'FAILED'; failReason: string }, now: Date,
): Promise<boolean> {
  const n = await prisma.approvalRequest.updateMany({
    where: { id: row.id, status: row.status as never },
    data: { ...verdict, activeDedupeKey: null, resolvedAt: now },
  });
  if (n.count === 0) return false;
  // EXECUTING 超时落 FAILED,但它与「执行被业务拦住」是两回事,审计动作名要分得开:
  // 前者是进程在执行途中没了,后者是业务说不行。混成一个的话,查「有多少次执行崩过」查不出来。
  const action = verdict.status === 'EXPIRED' ? 'approval.expired' : 'approval.interrupted';
  await writeAudit({
    tenantId, actorLabel: 'system', action,
    targetType: 'ApprovalRequest', targetId: row.id,
    metadata: {
      actionKey: row.actionKey, targetId: row.targetId,
      requestedBy: row.requestedBy, requestedByLabel: row.requestedByLabel,
      reason: verdict.failReason,
    },
  });
  await notifySubmitter({
    tenantId, operatorId: row.requestedBy, actionKey: row.actionKey,
    outcome: verdict.status === 'EXPIRED' ? '已过期' : '执行中断',
    reason: verdict.failReason,
  });
  return true;
}

/**
 * 通知**提交人本人**这张单的结局(失败 / 过期 / 中断)。
 *
 * 发送失败不许打断终态落库(与既有 best-effort 取舍一致)—— 但要在服务端日志留一行,
 * 否则「通知通道坏了」这件事没有任何信号(纪律:静默失败是最坏形态)。
 */
async function notifySubmitter(args: {
  tenantId: string; operatorId: string; actionKey: string;
  outcome: '执行失败' | '已过期' | '执行中断'; reason: string;
}): Promise<void> {
  const label = actionLabel(args.actionKey);
  // **只说下一步,不复述上面那句原因** —— 实机走查时读出来的第一版是
  // 「原因:超过 7 天无人处理,已自动过期。这张申请超过 7 天没人处理。……」,
  // 同一句话连说两遍。这类缺陷 typecheck 不看字符串、单测不渲染,只有把它读一遍才看得见。
  const next = args.outcome === '已过期'
    ? '需要的话请重新提交,并提醒审批人及时处理。'
    : args.outcome === '执行中断'
      ? '业务动作可能没有生效,请先到对应页面核对当前状态,再决定要不要重新提交。'
      : '请按上面的原因处理之后重新提交;拿不准的话联系管理员。';
  try {
    await sendToOperator({
      tenantId: args.tenantId, operatorId: args.operatorId, senderLabel: '审批系统',
      title: `您提交的「${label}」审批${args.outcome}`,
      body: `您提交的「${label}」审批${args.outcome}。原因:${args.reason}。${next}`,
    });
  } catch (e) {
    console.error('[approvals] 通知提交人失败', { tenantId: args.tenantId, operatorId: args.operatorId, actionKey: args.actionKey, error: e });
  }
}

/** 占位的那条是不是已经不在途了?是则就地落终态并释放占位,返回 true。 */
async function releaseStaleHolder(tenantId: string, actionKey: string, dedupeKey: string): Promise<boolean> {
  const holder = await prisma.approvalRequest.findFirst({
    where: { tenantId, actionKey, activeDedupeKey: dedupeKey },
    select: STALE_SELECT,
  });
  if (!holder) return true; // 竞态下已经被别人释放了,让调用方重试
  const verdict = staleVerdict(holder, new Date());
  if (!verdict) return false;
  return finalizeStale(tenantId, holder, verdict, new Date());
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
}

// ── 批准 ────────────────────────────────────────────────────────────────────
export interface DecideResult {
  status: 'PENDING' | 'APPROVED' | 'FAILED';
  approvals: number;
  required: number;
  failReason?: string;
}

/**
 * 批准。达标则执行。
 *
 * 三段:① 行锁内过闸 + CAS 翻 EXECUTING ② 事务外执行 ③ 写终态。
 * ②③ 之间进程崩溃 → 行停在 EXECUTING,由 `staleVerdict` 的 10 分钟超时兜底判为 FAILED,
 * 重新提交时被业务自己的幂等锚短路,不会发第二笔。
 */
export async function approveRequest(args: {
  tenantId: string; requestId: string; operatorId: string; operatorLabel: string;
}): Promise<DecideResult> {
  const { tenantId, requestId, operatorId, operatorLabel } = args;

  // 显式的可辨识联合:两支返回的形状不同,不标注的话 TS 会把它们并成一堆可选字段,
  // 而那正是「narrow 完仍然可能 undefined」的来源。
  type ClaimOutcome =
    | { kind: 'stale'; row: StaleRow; verdict: { status: 'EXPIRED' | 'FAILED'; failReason: string } }
    | { kind: 'claimed'; satisfied: boolean; approvals: number; required: number };
  const claimed: ClaimOutcome = await prisma.$transaction(async (tx): Promise<ClaimOutcome> => {
    // **必须 FOR UPDATE**:Prisma 事务默认不锁行,两人并发批准会各读到同一份
    // approvedBy 再各自写回,互相覆盖 —— 要 2 人批的请求永远凑不齐。
    const rows = await tx.$queryRaw<Array<{
      id: string; status: string; requestedBy: string; requestedByLabel: string; approvedBy: string[];
      requiredCount: number; createdAt: Date; executingAt: Date | null; actionKey: string; targetId: string | null;
    }>>`
      SELECT "id","status","requestedBy","requestedByLabel","approvedBy","requiredCount","createdAt","executingAt","actionKey","targetId"
      FROM "ApprovalRequest" WHERE "id"=${requestId} AND "tenantId"=${tenantId} FOR UPDATE`;
    if (rows.length === 0) throw new ApprovalError('申请不存在');
    const r = rows[0];

    // 惰性过期/中断:批准前必须判一次,否则 7 天前的申请今天还能被批准执行。
    // ⚠️ **判出来了不在这里落库、也不在这里抛** —— 抛出去事务整体回滚,这一行的终态跟着没了
    //(原来就是这么写的:那个 update 从来没真的落过库,靠列表读取时的清扫兜着)。
    // 交给事务外的 `finalizeStale` 落库 + 写审计 + 通知,与另外两处清扫同一份实现。
    const verdict = staleVerdict(r, new Date());
    if (verdict) return { kind: 'stale', row: r, verdict };

    const gate = approvalGate({ ...r, approverId: operatorId });
    if (!gate.ok) throw new ApprovalError(gate.reason);

    await tx.approvalRequest.update({
      where: { id: r.id },
      data: {
        approvedBy: gate.nextApprovedBy,
        // 达标才翻认领态。CAS 由行锁保证 —— 上面 FOR UPDATE 已经把并发串行化了。
        ...(gate.satisfied ? { status: 'EXECUTING' as const, executingAt: new Date() } : {}),
      },
    });
    return { kind: 'claimed', satisfied: gate.satisfied, approvals: gate.nextApprovedBy.length, required: r.requiredCount };
  });

  if (claimed.kind === 'stale') {
    await finalizeStale(tenantId, claimed.row, claimed.verdict, new Date());
    throw new ApprovalError(claimed.verdict.status === 'EXPIRED' ? '该申请已过期,请重新提交' : claimed.verdict.failReason);
  }

  await writeAudit({
    tenantId, actorLabel: operatorLabel, action: 'approval.approve',
    targetType: 'ApprovalRequest', targetId: requestId,
    metadata: { approvals: claimed.approvals, required: claimed.required, satisfied: claimed.satisfied },
  });

  if (!claimed.satisfied) {
    return { status: 'PENDING', approvals: claimed.approvals, required: claimed.required };
  }
  const outcome = await executeClaimed(tenantId, requestId);
  return { ...outcome, approvals: claimed.approvals, required: claimed.required };
}

/** 执行一条已认领(EXECUTING)的申请。**事务外** —— 业务函数自己会开事务。 */
async function executeClaimed(
  tenantId: string, requestId: string,
): Promise<{ status: 'APPROVED' | 'FAILED'; failReason?: string }> {
  const row = await prisma.approvalRequest.findFirst({ where: { id: requestId, tenantId } });
  if (!row) throw new ApprovalError('申请不存在');

  const fail = async (reason: string) => {
    await prisma.approvalRequest.update({
      where: { id: requestId },
      data: { status: 'FAILED', failReason: reason, activeDedupeKey: null, resolvedAt: new Date() },
    });
    await writeAudit({
      tenantId, actorLabel: 'system', action: 'approval.failed',
      targetType: 'ApprovalRequest', targetId: requestId,
      metadata: { actionKey: row.actionKey, reason },
    });
    // 失败此前只有审计,没有通知 —— 提交人看不到,他会以为还在等人批(PRD §3.4 第 3 条)。
    await notifySubmitter({
      tenantId, operatorId: row.requestedBy, actionKey: row.actionKey, outcome: '执行失败', reason,
    });
    return { status: 'FAILED' as const, failReason: reason };
  };

  // 执行前置检查的第一条:动作类型可能在批准达标之前就已下线(功能整体下架时不会去改存量
  // PENDING 行)。此前直接 getAction fail-closed 抛错,会让这条申请连「判定失败」都落不了库,
  // 卡在 EXECUTING 直到 sweepStale 兜底 —— 这里改成走同一套 fail() 路径,留痕且提交人能看到。
  const action = tryGetAction(row.actionKey);
  if (!action) return fail(`「${actionLabel(row.actionKey)}」这个操作类型已下线,无法执行,请联系技术核实`);

  // ── 执行前重核(PRD §3.4 第 2 条)──────────────────────────────────────────
  // **在 `action.execute` 之前**:批准达标到真的执行之间可能隔了几天,期间投票人被停用 /
  // 被降权、提交人失去提交权限 —— 照旧执行等于拿一张已经没人签得动的字条去动钱。
  // 判定放在业务动作之前:不过就落 FAILED,业务效果一点都不发生。
  const blocked = await recheckActors(tenantId, row);
  if (blocked) return fail(blocked);

  // 执行前**再 parse 一次**:zod 会随版本演进,挂起中的旧 payload 可能已经不合法。
  // 解析失败即 fail-closed —— 绝不拿一份读不懂的参数去动钱。
  const parsed = action.payloadSchema.safeParse(row.payload);
  if (!parsed.success) {
    return fail(`提交内容与当前版本不兼容(${parsed.error.issues[0]?.message ?? '格式错误'}),请重新提交`);
  }

  // 目标对象指纹:变了即作废。2c C3 的原教训 ——「审的是 A、发的是 B,而且不报错」。
  if (row.targetFingerprint) {
    const now = await action.currentFingerprint?.(tenantId, row.targetId ?? '');
    if (now !== row.targetFingerprint) {
      return fail(`${actionLabel(row.actionKey)}的内容已被修改,原申请作废,请重新提交`);
    }
  }

  const ctx: ApprovalExecuteContext = {
    tenantId,
    // **执行人口径**:账本 metadata / sourceMeta 里的 `by` 记**提交人**,不是批准人 ——
    // 决定金额和对象的是他。这样开关的开合不会让报表口径漂移(PRD §3.9b)。
    actorLabel: row.requestedByLabel,
    requestedBy: row.requestedBy,
    requestedAt: row.createdAt,
  };

  let executedMeta: Record<string, unknown> | undefined;
  try {
    executedMeta = await action.execute(ctx, parsed.data as never);
  } catch (e) {
    // 执行被业务判定拦住**不是异常,是正常结局**(目标已变、超限、状态不对)。
    // 必须留下人能看懂的原因 —— 静默失败是本项目反复吃过亏的形态。
    return fail(e instanceof Error ? e.message : '执行失败');
  }

  await prisma.approvalRequest.update({
    where: { id: requestId },
    data: {
      status: 'APPROVED',
      activeDedupeKey: null,
      resolvedAt: new Date(),
      executedMeta: (executedMeta ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  });
  await writeAudit({
    tenantId, actorLabel: row.requestedByLabel, action: 'approval.executed',
    targetType: 'ApprovalRequest', targetId: requestId,
    metadata: { actionKey: row.actionKey, targetId: row.targetId, executedMeta: (executedMeta ?? null) as Prisma.InputJsonValue },
  });
  return { status: 'APPROVED' };
}

// ── 驳回 / 撤回 ─────────────────────────────────────────────────────────────
/** 驳回本次申请。**不等于拒绝这笔业务** —— 提现回到待处理队列,仍可重新提交或正式拒付。 */
export async function rejectRequest(args: {
  tenantId: string; requestId: string; operatorId: string; operatorLabel: string; reason?: string;
}): Promise<void> {
  const { tenantId, requestId, operatorId, operatorLabel } = args;
  const reason = args.reason?.trim() || '审批被驳回';
  const n = await prisma.approvalRequest.updateMany({
    where: { id: requestId, tenantId, status: 'PENDING', NOT: { requestedBy: operatorId } },
    data: { status: 'REJECTED', failReason: reason, activeDedupeKey: null, resolvedAt: new Date() },
  });
  if (n.count === 0) throw new ApprovalError('该申请已处理,或您不能驳回自己提交的申请');
  await writeAudit({
    tenantId, actorLabel: operatorLabel, action: 'approval.reject',
    targetType: 'ApprovalRequest', targetId: requestId, metadata: { reason },
  });
  // T41:驳回当场让业务对象跟上(动作注册表里挂了 `onRejected` 的那几类;今天只有差错关单 → 退回「处理中」)。
  // 驳回已经落库:回调失败不回滚、不把错误甩给驳回人,留一行服务端日志,交给该业务自己的定时兜底(差错台升级任务)。
  const decided = await prisma.approvalRequest.findFirst({ where: { id: requestId, tenantId }, select: { actionKey: true, targetId: true } });
  const onRejected = decided ? tryGetAction(decided.actionKey)?.onRejected : undefined;
  if (decided?.targetId && onRejected) {
    try {
      await onRejected({ tenantId, targetId: decided.targetId });
    } catch (e) {
      console.error('[approvals] 驳回后的业务回调失败,交给该业务的定时兜底', { tenantId, requestId, actionKey: decided.actionKey, error: e });
    }
  }
}

/** 提交人撤回自己的申请。 */
export async function cancelRequest(args: {
  tenantId: string; requestId: string; operatorId: string; operatorLabel: string;
}): Promise<void> {
  const { tenantId, requestId, operatorId, operatorLabel } = args;
  const n = await prisma.approvalRequest.updateMany({
    where: { id: requestId, tenantId, status: 'PENDING', requestedBy: operatorId },
    data: { status: 'CANCELLED', failReason: '提交人已撤回', activeDedupeKey: null, resolvedAt: new Date() },
  });
  if (n.count === 0) throw new ApprovalError('该申请已处理,或不是您提交的');
  await writeAudit({
    tenantId, actorLabel: operatorLabel, action: 'approval.cancel',
    targetType: 'ApprovalRequest', targetId: requestId, metadata: {},
  });
}

/**
 * 关闸(或某类人数归零)时,把该范围内的在途申请一并撤销。
 *
 * 不撤就是一个**反向死锁**:那些申请还停在 PENDING,而业务列表里对应的行是禁用的 ——
 * 关闸本来是解锁手段,结果它自己把那几笔锁死了。在没有平台代批的方案里,
 * 这条自救路径不能断。
 */
export async function cancelScopedRequests(
  tenantId: string, keys: ApprovalActionKey[], actorLabel: string,
): Promise<number> {
  if (keys.length === 0) return 0;
  const n = await prisma.approvalRequest.updateMany({
    where: { tenantId, actionKey: { in: keys }, status: 'PENDING' },
    data: {
      status: 'CANCELLED', failReason: '审批闸已关闭,申请自动撤销,对应操作需要重新执行',
      activeDedupeKey: null, resolvedAt: new Date(),
    },
  });
  if (n.count > 0) {
    await writeAudit({
      tenantId, actorLabel, action: 'approval.cancelScoped',
      targetType: 'ApprovalRequest', metadata: { keys, cancelled: n.count },
    });
  }
  return n.count;
}

/** 关闸前先数一遍会撤销几条 —— 按钮上要先告诉人。 */
export async function countPendingInScope(tenantId: string, keys: ApprovalActionKey[]): Promise<number> {
  if (keys.length === 0) return 0;
  return prisma.approvalRequest.count({ where: { tenantId, actionKey: { in: keys }, status: 'PENDING' } });
}

// ── 读侧 ────────────────────────────────────────────────────────────────────
export interface ApprovalRow {
  id: string;
  actionKey: string;
  actionLabel: string;
  summary: string;
  detailHref: string | null;
  targetId: string | null;
  requestedBy: string;
  requestedByLabel: string;
  approvals: number;
  required: number;
  status: string;
  failReason: string | null;
  executedMeta: unknown;
  /**
   * 「结果说明」那一格显示的**一句人话**(`approvalOutcomeText`):没有执行回写时为 null(页面占位「—」)。
   * 页面只渲染它,**不许把 `executedMeta` 原样 JSON.stringify 摆给人看**(`executedMeta` 仍随行下发,给脚本 / E2E 读)。
   */
  outcomeText: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
  /** 当前这个人能不能批(false 时前端显示灰态并给 blockedReason,不是把行藏掉 ——
   *  隐藏会让人以为申请丢了)。 */
  canApprove: boolean;
  blockedReason: string | null;
}

export type ApprovalTab = 'inbox' | 'mine' | 'history';

/**
 * 列表。**读取时顺手把过期/中断的行落库**(惰性判定的落库副作用)——
 * 不落的话它们会永久占住 dedupeKey,对应业务再也提交不了审批。
 */
export async function listApprovals(args: {
  tenantId: string; tab: ApprovalTab; operatorId: string;
  /**
   * 三个页签的可见范围(允许清单由 `approvableActionKeys` 算,列表 / 角标 / 批准接口同一份口径):
   *  · 「待我审」= 在途 · 我批得了的那些动作 · **不含我自己提交的**(列一个点进去会被弹回来的待办比不列更糟;
   *    自己提交的只在「我提交的」与「历史」里看)。筛选条件与侧栏角标共用 `inboxWhereOf`,只有一份;
   *  · 「历史」= 我批得了的那些动作 + 我自己提交的(提交人本来就该看得到自己那条的结局);
   *  · 「我提交的」不受限。
   */
  /**
   * 分页(2026-09-18 战役「风控与审计整改」T03)。不传 = 第一页 20 条。
   * 口径与资金列表同一个解析器:认不出来回落第一页,每页上限 100。
   * 原来三个页签都是一次取全表 ——「我提交的」「历史」只增不减,量上来就打不开。
   */
  page?: string | null; pageSize?: string | null;
  /**
   * 筛选(2026-09-22,PO 拍板加的两项)。认不出来的值一律当"没筛"(fail-safe,别让拼错的
   * 筛选条件把列表拒成空的):
   *  · `actionKey` —— 必须是注册表里真实存在的键,不在其中就忽略这个条件;
   *  · `requestedBy` —— 按 `requestedByLabel` 模糊匹配(`name(email)` 或裸邮箱,见 `operatorLabelOf`),
   *    trim 之后为空同样当没筛。
   */
  actionKey?: string | null; requestedBy?: string | null;
}): Promise<{ rows: ApprovalRow[]; total: number; page: number; pageSize: number }> {
  const { tenantId, tab, operatorId } = args;
  const { skip, take, page, pageSize } = parseFundsPage(args.page, args.pageSize);
  const allowedActionKeys = await approvableActionKeys(tenantId, operatorId);
  await sweepStale(tenantId);

  const inFlight: ApprovalStatus[] = ['PENDING', 'EXECUTING'];
  const mineOrAllowed: Prisma.ApprovalRequestWhereInput = {
    OR: [{ actionKey: { in: [...allowedActionKeys] } }, { requestedBy: operatorId }],
  };
  const tabWhere: Prisma.ApprovalRequestWhereInput =
    tab === 'inbox' ? inboxWhereOf(tenantId, operatorId, allowedActionKeys)
    : tab === 'mine' ? { tenantId, requestedBy: operatorId }
    : { tenantId, status: { notIn: inFlight }, ...mineOrAllowed };

  // **叠加筛选而不是覆盖**:`inboxWhereOf` 已经在 `actionKey` 上写了 `{ in: [...] }`(我批得了的那几类),
  // 「操作类型」筛选要的是在那个集合里再收窄到一类,不是把整个页签口径换掉 —— 所以用 `AND` 叠,
  // 不直接往 `tabWhere` 上覆盖同名字段(那会让「待我审」筛出我批不了的类)。
  const actionKeyFilter = args.actionKey && (APPROVAL_ACTION_KEYS as readonly string[]).includes(args.actionKey)
    ? args.actionKey : null;
  const requestedByFilter = args.requestedBy?.trim() || null;
  const extraFilters: Prisma.ApprovalRequestWhereInput[] = [];
  if (actionKeyFilter) extraFilters.push({ actionKey: actionKeyFilter });
  if (requestedByFilter) extraFilters.push({ requestedByLabel: { contains: requestedByFilter, mode: 'insensitive' } });
  // 展开 `tabWhere`(不是把它塞进 `AND` 数组的一个元素)——
  // 语义等价(顶层字段与显式 `AND` 数组本来就是隐式相与),但展开写法让 `tenantScopeGuard` 的
  // 静态扫描顺着 `...tabWhere` 追得到它的定义(那里字面量写着 `tenantId`);包进数组元素时
  // 扫描器看不出数组第一项是「已经带租户条件的那份 where」,会误报成漏了租户条件。
  const where: Prisma.ApprovalRequestWhereInput = extraFilters.length > 0 ? { ...tabWhere, AND: extraFilters } : tabWhere;

  // 排序不变(待审按等得最久的在前,另两个最新在前);末尾补 id 只为翻页稳定 ——
  // 创建时间相同的两条只按时间排的话,会在两页之间重复或丢失。
  // **总数按该页签 + 筛选的全集算**(同一个 where),不是本页条数。
  const [rows, total] = await Promise.all([
    prisma.approvalRequest.findMany({
      where,
      orderBy: tab === 'inbox' ? [{ createdAt: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
      skip, take,
    }),
    prisma.approvalRequest.count({ where }),
  ]);

  return { total, page, pageSize, rows: rows.map((r) => {
    // 历史记录里可能有动作类型已下线(如 notification.broadcast / user.passwordReset,
    // 2026-09-22 一批功能下线时从 REGISTRY 里删除),这里只是展示,不能因此让整份列表崩掉 ——
    // 用 tryGetAction,认不出来的类型给个说明性摘要,而不是 getAction 那样 fail-closed 抛错。
    const action = tryGetAction(r.actionKey);
    const view = action ? action.summary(r.payload) : { text: '（该操作类型已下线,历史记录仅供查阅)', href: null };
    const isMine = r.requestedBy === operatorId;
    const already = r.approvedBy.includes(operatorId);
    // 「我提交的」页签会列出我批不了的那些类 —— 那一行的按钮要置灰并说清为什么,
    // 不是藏掉(点不动又不说话的按钮,运营只会以为页面坏了)。
    const mayApproveThisAction = allowedActionKeys.includes(r.actionKey);
    const blockedReason =
      r.status !== 'PENDING' ? null
      : isMine ? '不能批准自己提交的申请'
      : already ? '您已批准过'
      : !mayApproveThisAction ? `批准「${actionLabel(r.actionKey)}」需要「${approvePermissionOf(r.actionKey)}」权限` : null;
    return {
      id: r.id,
      actionKey: r.actionKey,
      actionLabel: actionLabel(r.actionKey),
      summary: view.text,
      detailHref: view.href ?? null,
      targetId: r.targetId,
      requestedBy: r.requestedBy,
      requestedByLabel: r.requestedByLabel,
      approvals: r.approvedBy.length,
      required: r.requiredCount,
      status: r.status,
      failReason: r.failReason,
      executedMeta: r.executedMeta,
      outcomeText: approvalOutcomeText(r.actionKey, r.executedMeta, r.payload),
      createdAt: r.createdAt,
      resolvedAt: r.resolvedAt,
      canApprove: r.status === 'PENDING' && !isMine && !already && mayApproveThisAction,
      blockedReason,
    };
  }) };
}

/** 惰性过期/中断的落库。列表读取与角标各调一次 —— 它们是仅有的两个高频读入口。 */
export async function sweepStale(tenantId: string): Promise<void> {
  const rows = await prisma.approvalRequest.findMany({
    where: { tenantId, status: { in: ['PENDING', 'EXECUTING'] } },
    select: STALE_SELECT,
  });
  const now = new Date();
  for (const r of rows) {
    const verdict = staleVerdict(r, now);
    if (!verdict) continue;
    // 落库 + 审计 + 通知走同一份实现;命中 0 行 = 别人刚清扫过,这一轮什么都不写。
    await finalizeStale(tenantId, r, verdict, now);
  }
}

/** 侧栏角标 / 顶栏「待我审批」/ 租户首页「待你处理」:我真能动手批的条数。**调本模块自己的读侧口径,不在角标里重算**;
 *  筛选条件是「待我审」页签条件(`inboxWhereOf`)再收窄两步(只要待审 · 我没批过)= `actionableInboxWhereOf`,
 *  于是**角标数 = 页签里 `canApprove` 的行数**(页签总条数 ≥ 角标)—— 各算一遍的形态是「角标说 3 条、点进去能批的只有 1 条」。 */
export async function pendingCountFor(tenantId: string, operatorId: string): Promise<number> {
  await sweepStale(tenantId);
  const allowed = await approvableActionKeys(tenantId, operatorId);
  return prisma.approvalRequest.count({ where: actionableInboxWhereOf(tenantId, operatorId, allowed) });
}

/**
 * 「这些目标里,哪些正在审批中」—— 给提现队列、活动列表画禁用态用。
 *
 * 界面这一半不能少:甲提交了放行申请之后,那笔提现在队列里**仍然是待处理**,
 * 乙看不出有人已经在办,会再点一次(数据层的唯一约束会挡住,但那时乙已经白点了,
 * 而且报错像是系统故障)。
 */
export async function pendingTargets(
  tenantId: string, actionKey: ApprovalActionKey, targetIds: string[],
): Promise<Set<string>> {
  if (targetIds.length === 0) return new Set();
  const rows = await prisma.approvalRequest.findMany({
    where: { tenantId, actionKey, status: { in: ['PENDING', 'EXECUTING'] }, targetId: { in: targetIds } },
    select: { targetId: true },
  });
  return new Set(rows.map((r) => r.targetId!).filter(Boolean));
}

// ── 提交点的统一入口 ────────────────────────────────────────────────────────
/**
 * **每一个提交点都必须调这一句。** 返回 null = 不需要审批,调用方照旧直接执行;
 * 否则已建好申请,调用方返回「已提交审批」。
 *
 * 少一个提交点调它 = 那条路径永远绕过闸,而且不报错。守卫按注册表**双向**对齐,
 * **文案里不写死提交点 / 动作的个数** —— 写死的话新增动作时守卫不会红,而那一行字还在说旧的事。
 */
export async function requireApproval(input: SubmitInput): Promise<SubmitResult | null> {
  const cfg = await loadApprovalConfig(input.tenantId);
  // `force`(T12a):提交点按业务判定「这一次必须审」—— 不问总开关,直接建单。
  if (!input.force && !needsApproval(cfg, input.actionKey)) return null;
  return submitApproval(input);
}
