import 'server-only';
import { prisma } from './prisma';
import { submitApproval, type SubmitResult } from './approvals';
import type { Tenant } from '@prisma/client';
import { hasPermission, type OperatorWithRole } from './adminSession';
import { needsApproval, parseApprovalConfig } from './approvalSpec';
import { updateTenantConfig } from './tenant';
import { applyTenantConfigEffects } from './tenantConfigEffects';
import { weakenedControls, type WeakenedItem } from './controlWeakening';
import { diffTenantConfig, type ConfigChange } from './configAudit';
import { platformDefaultMinDepositUsd } from './custody';
import { lotteryPlaysWeakenings, type LotteryRelaxScope } from './lotteryRelaxSpec';
import type { PlayConfig } from './lotteryConfig';
import {
  ControlRelaxError, PLAYS_LEAF_IO, relaxInFlightMessage, splitWeakenedSave, submitPermissionOfRelax,
  type RelaxItem,
} from './controlRelaxSpec';

// 「放松管控」建单那一步的**唯一实现**(战役「风控与审计整改」T13c 从四条路由里收口)。
//
// ── 为什么要收口 ──────────────────────────────────────────────────────────────
// T13b 落地时只有两条保存路由,各自内联写了「先查在途 → 命中就抛 → 否则建单」这十来行。
// T13c 又接四条(六合彩模板 / 本期赔率 ×2 / 托管四个动作),六份副本里只要有一份漏了
// 「先查在途」,那条路径就能在已有一张单在等批的时候**再提一张**,而「一租户一张在途」这条口径
// 正是靠它成立的 —— 漏的那一份不报错,表现是审批列表里莫名多出两张内容冲突的单。
//
// 三件事都在这里:
//  ① **在途单去重**:同租户只要有 PENDING / EXECUTING 的 `control.relax`,这次整次拒绝(409);
//  ② **提交权限自检**:按路径前缀算出这张单该要什么权限(`submitPermissionOfRelax`)再核一次。
//     六合彩来源要 `lottery.manage`,其余要 `settings.manage` —— 注册表里那个 `submitPermission`
//     只有一个值,T14 按它重核时会把六合彩来源的单误判成「提交人没权限」;
//  ③ **建单**:`submitApproval` 走独立连接,所以在配置行锁内调用它时立刻可见 ——
//     第二个并发保存拿到锁之后看得到这张单,被 ① 拦下。
//
// ⚠️ **必须在持有那一行配置锁的时候调**(租户配置行 / `LotteryConfig` 行 / `LotteryDraw` 行)。
// 锁外调的形态是「查在途与建单之间有缝」,两次并发保存各建一张。

export interface SubmitRelaxArgs {
  tenantId: string;
  items: readonly RelaxItem[];
  operator: OperatorWithRole;
  now?: Date;
}

/**
 * 查在途 → 核权限 → 建单。命中在途单时抛 `ControlRelaxError`(409),调用方应让整次保存回滚。
 */
export async function submitRelaxOrThrow(args: SubmitRelaxArgs): Promise<SubmitResult> {
  const { tenantId, items, operator } = args;
  const inflight = await prisma.approvalRequest.findFirst({
    where: { tenantId, actionKey: 'control.relax', status: { in: ['PENDING', 'EXECUTING'] } },
    select: { requestedByLabel: true, requiredCount: true, createdAt: true },
  });
  if (inflight) {
    throw new ControlRelaxError(relaxInFlightMessage({
      by: inflight.requestedByLabel, requiredCount: inflight.requiredCount,
      createdAt: inflight.createdAt, now: args.now,
    }), 409);
  }
  const need = submitPermissionOfRelax(items);
  if (!hasPermission(operator, need)) {
    throw new ControlRelaxError(`提交这类放松管控申请需要「${need}」权限`, 403);
  }
  return submitApproval({
    tenantId, actionKey: 'control.relax', payload: { items: [...items] },
    targetId: tenantId, operatorId: operator.id, operatorLabel: operator.email,
  });
}

/** 「这个租户此刻要不要把放松项押去审批」—— 按**改前**的审批配置判(与 T13b 两条路由同一口径)。 */
export function relaxGateOpen(config: unknown): boolean {
  return needsApproval(parseApprovalConfig((config as Record<string, unknown> | null | undefined)?.approvals), 'control.relax');
}

export interface TenantRelaxSave {
  tenant: Tenant;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  /** 本次真正生效的叶子差异(审计 + 前端「已生效 N 项」都读它)。 */
  changes: ConfigChange[];
  /** 转审批的那几项(闸关或没有放松项时为空)。 */
  pending: RelaxItem[];
  submitted: SubmitResult | null;
  /** 放松且**直接生效**了的项(闸关时就是全部)—— 审计标 `weakened` 用它。 */
  weakenedApplied: WeakenedItem[];
}

/**
 * 一次**租户配置的单动作保存**,带「放松管控」闸(T13c 给托管页那四个动作用:
 * 国库地址 / 出款密钥 / 最小充值 / 出款模式)。
 *
 * 全部在**同一把租户配置行锁内**:改 → 判放松 → 拆 → 还原 → 锁内建单。
 * 闸开不开按**改前**的配置判 —— 用改后的判会留一个洞(先关总开关,别的放松项就跟着直接生效了)。
 *
 * ⚠️ `PUT /api/admin/tenant` 与 `PUT /api/admin/approvals/config` **没有**改成调它:
 * 那两条还要处理单人防锁死出口、关闸撤销在途申请与各自的审计形状,塞进同一个函数会让它变成一个
 * 带五个开关的壳。**共用的那一半已经是同一份**(`splitWeakenedSave` 拆分 / `submitRelaxOrThrow`
 * 查在途与建单 / `applyTenantConfigEffects` 落库副作用),这里只是把那三步的**编排**也收一次。
 */
export async function saveTenantConfigWithRelaxGate(args: {
  tenantId: string;
  operator: OperatorWithRole;
  mutate: (cfg: Record<string, unknown>) => void | Promise<void>;
}): Promise<TenantRelaxSave> {
  const { tenantId, operator } = args;
  let before: Record<string, unknown> = {};
  let pending: RelaxItem[] = [];
  let submitted: SubmitResult | null = null;
  let weakenedApplied: WeakenedItem[] = [];
  const updated = await updateTenantConfig(tenantId, async (cfg) => {
    before = structuredClone(cfg);
    await args.mutate(cfg);
    const nextCfg = structuredClone(cfg);
    const weakened = weakenedControls(before, nextCfg, { platformMinDepositUsd: platformDefaultMinDepositUsd() });
    const gateOpen = relaxGateOpen(before);
    // `approverCounts` 给空表:单人锁死出口只对 `approvals.*` 那几条路径成立,而这条保存路径
    // 只改托管那几个叶子 —— 审批配置的路径不可能出现在它的放松清单里。
    const split = splitWeakenedSave({ before, next: nextCfg, weakened, gateOpen, approverCounts: {} });
    weakenedApplied = split.applied;
    if (split.pending.length > 0) {
      pending = split.pending;
      // 先判断、后写库:抛出去事务整体回滚,一格都不写(与 T13b 两条路由同一个取舍)。
      submitted = await submitRelaxOrThrow({ tenantId, items: split.pending, operator });
      for (const k of Object.keys(cfg)) delete cfg[k];
      Object.assign(cfg, split.config);
    }
  });
  const after = (updated.config ?? {}) as Record<string, unknown>;
  // 落库后的副作用(缓存失效 / 撤销在途申请 / 风控档重算)走**共用函数** —— 与审批执行器同一个。
  await applyTenantConfigEffects({ tenant: updated, before, after, actorLabel: operator.email });
  return {
    tenant: updated, before, after,
    changes: diffTenantConfig(before, after, weakenedApplied),
    pending, submitted, weakenedApplied,
  };
}

export interface PlaysRelaxSave {
  /** 真正该写库的那一份 plays(转审批的项已经还原成改前值)。 */
  plays: Record<string, PlayConfig>;
  pending: RelaxItem[];
  submitted: SubmitResult | null;
  /** 放松且**直接生效**了的项(闸关时就是全部)。 */
  weakenedApplied: WeakenedItem[];
}

/**
 * 六合彩赔率 / 限额的「放松管控」闸。**必须在那一行的锁内调**
 * (`lotteryConfigStore` 的两个写入口都把回调放在锁内)。
 *
 * 闸开不开读的是**租户配置**里的审批开关,而这次锁住的是六合彩那一行 —— 两行不同,
 * 所以这一读天然在别人的锁外。接受:有人恰好在这一瞬间关掉审批闸时,这次保存按旧的(开着的)判,
 * 结果是**多押一次审批**,偏保守的那一侧。
 */
export async function gateLotteryPlaysRelax(args: {
  tenantId: string;
  operator: OperatorWithRole;
  before: Record<string, PlayConfig>;
  next: Record<string, PlayConfig>;
  scope: LotteryRelaxScope;
  gateOpen: boolean;
}): Promise<PlaysRelaxSave> {
  const weakened = lotteryPlaysWeakenings(args.before, args.next, args.scope);
  const split = splitWeakenedSave({
    before: args.before as unknown as Record<string, unknown>,
    next: args.next as unknown as Record<string, unknown>,
    // 同上:六合彩赔率那几条路径不是 `approvals.*`,走不到单人锁死出口。
    weakened, gateOpen: args.gateOpen, approverCounts: {}, io: PLAYS_LEAF_IO,
  });
  let submitted: SubmitResult | null = null;
  if (split.pending.length > 0) {
    submitted = await submitRelaxOrThrow({ tenantId: args.tenantId, items: split.pending, operator: args.operator });
  }
  return {
    plays: split.config as unknown as Record<string, PlayConfig>,
    pending: split.pending, submitted, weakenedApplied: split.applied,
  };
}
