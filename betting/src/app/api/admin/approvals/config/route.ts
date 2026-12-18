import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { updateTenantConfig } from '@/lib/tenant';
import { writeAudit } from '@/lib/audit';
import {
  countApprovers, countApproversByAction, countPendingInScope, loadApprovalConfig, type SubmitResult,
} from '@/lib/approvals';
import { submitRelaxOrThrow } from '@/lib/relaxGate';
import { summarizeSingleOperator } from '@/lib/approvalSingleOperator';
import {
  APPROVAL_ACTIONS, APPROVAL_ACTION_KEYS, MIN_APPROVERS_TO_ENABLE,
  alwaysOnFloorOk, cancelScopeOnConfigChange, canEnableApprovals, isAlwaysOnAction, needsApproval,
  parseApprovalConfig, requiredFor, requirementsFeasible, approverCountOf, storedRequiredFor,
} from '@/lib/approvalSpec';
import { weakenedControls } from '@/lib/controlWeakening';
import {
  ControlRelaxError, relaxSummaryText, soloExitNotice, splitWeakenedSave, type RelaxItem,
} from '@/lib/controlRelaxSpec';
import { applyTenantConfigEffects } from '@/lib/tenantConfigEffects';
import { platformDefaultMinDepositUsd } from '@/lib/custody';
import { sendToTenantOperators } from '@/lib/notifications';
import { writePendingApprovalAudit, writeRejectionAudit } from '@/lib/audit';
import { recentSoloExits, recentWeakenings } from '@/lib/controlWeakeningFeed';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 审批闸的配置面。**长在 /admin/approvals 页顶部**,不放「系统配置」——
// 配置项的入口要长在它所属的对象上,隔了页面的配置面等于没有。

export async function GET() {
  try {
    const { operator } = await adminScope(undefined, { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const cfg = await loadApprovalConfig(tenantId);
    const approvers = await countApprovers(tenantId);
    const countsForView = await countApproversByAction(tenantId);

    // 最近一次审批设置变更:**常驻显示**,不是藏在审计日志里要人去翻。
    // 闸在防的那个人手里就有关闸的开关(自举无解),只能让绕过变成一件被记录且显眼的事。
    const lastChange = await prisma.auditLog.findFirst({
      where: { tenantId, action: 'approval.config' },
      orderBy: { createdAt: 'desc' },
      select: { actorLabel: true, createdAt: true, metadata: true },
    });
    // 告警条读的是**近 7 天所有放松过管控的配置保存**(T13b,PRD §3.3「审批页告警条」)。
    // 原来只看最近一条 `approval.config` 的 `weakened` —— 下一次正常保存就把它盖掉,
    // 于是「谁在上周三把自动放行额度调高了」再也看不见。
    // 两类分开取再按时间并起来:经审批 / 直接生效的放松走 `weakenings`,
    // **绕过审批的单人锁死出口**走 `soloExits`(它要单独说 —— 那一档没有第二个人点过头)。
    const weakenings = [...await recentWeakenings(tenantId), ...await recentSoloExits(tenantId)]
      .sort((a, b) => b.at.getTime() - a.at.getTime());

    return jsonOk({
      enabled: cfg.enabled,
      // T16(D-394):这里回显的是**存储值**,不是被总开关收窄过的有效值——
      // 闸关着时非固定类的 `requiredFor` 会显示 0,而那个 0 分不清「从没配过」与
      // 「配过 2、只是被闸挡住了显示」。运营重开总开关时,前端会把"看起来是 0"的类别
      // 垫成默认 1 人,原本配的 2 人会被这样悄悄压成 1。放行判定(`needsApproval` /
      // `requiredFor` 全链路)仍然只认「总开关关着⇒非固定类回 0」这句真实语义,这里只改
      // 页面看到的显示值。
      required: Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, storedRequiredFor(cfg, k)])),
      // `alwaysOn` = 这一类不读总开关(T15):输入框下限 1、总开关关着也可编辑,页面据此显示。
      // `approverCount` = **批得了这一类**的在职操作员数,与 T14 的可行性校验同一个函数算出来 ——
      // 页面顶部那个「本租户有 N 名可当审批人」说的是 `approvals.review` 那一把,
      // 而六合彩作废要的是 `lottery.review`,不按类显示的话运营会照着一个与自己无关的数去判断。
      actions: APPROVAL_ACTIONS.map((a) => ({
        key: a.key, label: a.label, alwaysOn: isAlwaysOnAction(a.key),
        approverCount: approverCountOf(countsForView, a.key),
      })),
      // 「哪几类现在一个人点了就直接执行」(T44):按**已保存的**配置、用运行时同一个 `requiredFor` 算好,
      // 页面只渲染它的结果,不在浏览器里另算一份。
      singleOperator: summarizeSingleOperator(cfg),
      approvers,
      minApprovers: MIN_APPROVERS_TO_ENABLE,
      canEdit: hasPermission(operator, 'settings.manage'),
      lastChange: lastChange
        ? {
            by: lastChange.actorLabel, at: lastChange.createdAt,
            meta: lastChange.metadata as Record<string, unknown> | null,
          }
        : null,
      weakenings,
    });
  } catch (e) {
    return handleError(e);
  }
}

const putSchema = z.object({
  enabled: z.boolean(),
  required: z.record(z.number().int().min(0).max(10)),
  /** 前端确认过「会撤销 N 条在途申请」之后再带 true 过来。 */
  confirmCancel: z.boolean().optional(),
});

export async function PUT(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const parsed = putSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    const prev = await loadApprovalConfig(tenantId);
    const next = parseApprovalConfig({ enabled: parsed.data.enabled, required: parsed.data.required });

    // ── 防锁死:开闸(或把某类人数从 0 调高)时校验审批人够不够 ────────────────
    // fail-closed 的前置配置**要在按下那个让它生效的按钮时校验**,不能等到用的时候
    // 静默跳过。平台代批已被产品否决,这是唯一的出口。
    // **固定开启的那几类不参与这道门槛**(T15):它们不读总开关,把人数从 1 调到 2 与
    // 「开不开得了审批闸」无关;算进去的话,一个没有 `approvals.review` 的租户连六合彩作废的
    // 人数都调不动,而拒绝文案说的还是另一把权限 —— 运营照着它去加人也解不开。
    const raising = APPROVAL_ACTION_KEYS.some((k) => !isAlwaysOnAction(k) && requiredFor(next, k) > requiredFor(prev, k));
    if (raising) {
      const check = canEnableApprovals(await countApprovers(tenantId));
      if (!check.ok) return jsonError(check.reason!, 400);
    }

    // ── 固定开启的那几类不许被调成 0(T15,PRD §3.5)────────────────────────────
    // 排在可行性校验之前:两条都不过时,先说「这一类至少要 1 个人」—— 那是运营改得动的那一条。
    const floor = alwaysOnFloorOk(next);
    if (!floor.ok) return jsonError(floor.reason!, 400);

    // ── 人数与现实对齐(T14,PRD §3.4 第 1 条)──────────────────────────────
    // 任一类要求的人数不许超过「批得了这一类的在职操作员 − 1」(提交人不能批自己的)。
    // 不判的形态是:设了一个永远凑不齐的数,提交上来的单子挂 7 天然后静默过期 ——
    // 运营以为在等人批,其实从按下保存那一刻起就注定发不出去。
    // **调低 / 调成 0 不受此限**(那是放松,走下面的放松审批或单人锁死出口)。
    const countsNow = await countApproversByAction(tenantId);
    const feasible = requirementsFeasible(prev, next, countsNow);
    if (!feasible.ok) return jsonError(feasible.reason!, 400);

    // ── 放松管控:按叶子路径拆开(T13b,PRD §3.3)+ 关闸撤销在途申请 ───────────────────
    // 全部在**同一把配置行锁内**:判放松 → 拆 → 还原 → 锁内建单(独立连接、立刻可见,
    // 于是第二个并发保存在拿到锁之后看得到它,被整次拒绝)。
    // 闸开不开按**改前**的配置判 —— 用改后的判会留一个洞:先关总开关,别的放松项就跟着直接生效了。
    let pendingItems: RelaxItem[] = [];
    let submitted: SubmitResult | null = null;
    let soloPaths: string[] = [];
    let appliedWeakened: ReturnType<typeof weakenedControls> = [];
    let before: Record<string, unknown> = {};
    const updated = await updateTenantConfig(tenantId, async (cfg) => {
      before = structuredClone(cfg);
      cfg.approvals = { enabled: next.enabled, required: next.required };
      const nextCfg = structuredClone(cfg);
      const weakened = weakenedControls(before, nextCfg, { platformMinDepositUsd: platformDefaultMinDepositUsd() });
      const gateOpen = needsApproval(parseApprovalConfig(before.approvals), 'control.relax');
      const split = splitWeakenedSave({
        before, next: nextCfg, weakened, gateOpen,
        approverCounts: countsNow,
      });
      appliedWeakened = split.applied;
      soloPaths = split.soloPaths;
      if (split.pending.length > 0) {
        // 「查在途 + 核提交权限 + 建单」收在 `relaxGate.submitRelaxOrThrow`(T13c 起六条保存路径共用一份)。
        pendingItems = split.pending;
        submitted = await submitRelaxOrThrow({ tenantId, items: split.pending, operator });
        for (const k of Object.keys(cfg)) delete cfg[k];
        Object.assign(cfg, split.config);
      }

      // ── 关闸:在途申请一并撤销 ────────────────────────────────────────────────
      // 不撤就是反向死锁:那些申请还停在待审,而业务列表里对应的行是禁用的 ——
      // 关闸本来是解锁手段,结果它自己把那几笔锁死了。
      // ⚠️ **按真正会写进去的那一份算**(拆分之后):关总开关被转审批时这次并不会撤销任何东西,
      // 照请求那一份算的话会弹一句「将撤销 N 条」而实际一条不撤 —— 说了假话比不说更糟。
      const effective = parseApprovalConfig(cfg.approvals);
      const scope = cancelScopeOnConfigChange(prev, effective);
      const pending = await countPendingInScope(tenantId, scope);
      if (pending > 0 && !parsed.data.confirmCancel) {
        throw new ControlRelaxError(`关闭后,当前 ${pending} 条待审申请将被撤销,对应操作需要重新执行。请确认后重试`, 409);
      }
    }).catch(async (e: unknown) => {
      // 被拒也留痕(尽力而为、不抛);状态码与文案一字不变。
      if (e instanceof ControlRelaxError) {
        await writeRejectionAudit({
          tenantId, actorLabel: operator.email, action: 'approval.config',
          targetType: 'Tenant', targetId: tenantId, reason: e.message,
        });
      }
      throw e;
    });

    const afterCfg = (updated.config ?? {}) as Record<string, unknown>;
    // 落库后的副作用走**共用函数**(撤销在途申请也在里面)—— 与「放松管控」审批执行器同一个。
    const eff = await applyTenantConfigEffects({
      tenant: updated, before, after: afterCfg, actorLabel: operator.email,
    });
    const cancelled = eff.cancelledApprovals;
    const effective = parseApprovalConfig(afterCfg.approvals);

    // 「放松了没有」由统一放松判定给,不在这里另判一套;记的是**真正生效了的**那几条
    // (转审批的已经被还原成改前值,不在这次的改动里)。
    const weakenedItems = appliedWeakened;
    // 改前改后的完整值都进审计 —— 这是自我绕过唯一的对抗手段。
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'approval.config', targetType: 'Tenant', targetId: tenantId,
      metadata: {
        before: { enabled: prev.enabled, required: prev.required },
        after: { enabled: effective.enabled, required: effective.required },
        weakened: weakenedItems.length > 0,
        weakenedPaths: weakenedItems.map((w) => w.path),
        cancelled,
      },
    });
    if (submitted) {
      const sub = submitted as SubmitResult;
      await writePendingApprovalAudit({
        tenantId, actorLabel: operator.email, action: 'approval.config',
        targetType: 'Tenant', targetId: tenantId,
        approvalId: sub.id, requiredCount: sub.requiredCount,
        metadata: {
          weakened: true, weakenedPaths: pendingItems.map((i) => i.path),
          summary: relaxSummaryText(pendingItems),
        },
      });
    }
    let soloNotice: string | null = null;
    if (soloPaths.length > 0) {
      // 「还剩几个审批人」按**挡路的那一类**报(关总开关走的是「放松管控」那一类的凑不齐)。
      const notice = soloExitNotice(appliedWeakened.filter((w) => soloPaths.includes(w.path)), approverCountOf(countsNow, 'control.relax'));
      soloNotice = notice;
      await writeAudit({
        tenantId, actorLabel: operator.email, action: 'approval.solo_relax_exit',
        targetType: 'Tenant', targetId: tenantId,
        metadata: { summary: notice, paths: soloPaths },
      });
      await sendToTenantOperators({
        tenantId, senderLabel: operator.email,
        title: '审批设置被单人修改(防锁死出口)', body: notice,
      }).catch(() => {});
    }
    return jsonOk({
      enabled: effective.enabled, required: effective.required, cancelled,
      applied: eff.changedPaths,
      pendingApproval: submitted
        ? {
            id: (submitted as SubmitResult).id,
            requiredCount: (submitted as SubmitResult).requiredCount,
            approverHint: (submitted as SubmitResult).approverHint,
            items: pendingItems.map((i) => ({ path: i.path, label: i.label, from: i.from, to: i.to })),
          }
        : null,
      soloExitPaths: soloPaths,
      soloExitNotice: soloNotice,
    });
  } catch (e) {
    return handleError(e);
  }
}
