import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { savePromoRuleSpec, transitionPromoRule, updateRuleDisplay, PromoRuleAdminError } from '@/lib/promoRuleAdmin';
import { requireApproval } from '@/lib/approvals';
import { PromoLifecycleError } from '@/lib/promoLifecycle';
import { decompileSpec, diffGraphs } from '@/lib/promoBlocks';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from '@/lib/tenant';

// 单条规则的编辑与状态转移(阶段 2a A6)。
//
// **请求体里没有 `version`,这是故意的**(评审 P1-4):version 由 spec 的 contentHash
// 变化自动递增。允许手填的后果是「改了规则忘了 bump → 幂等键不变 → 重放被旧键判已发
// → 改版后第一批用户静默拿不到新奖金」—— 那正是"幂等键含 version"想防的事。
//
// 转移面(2026-07-24 起):草稿 → 生效中 ⇄ 已暂停 → 已结束,由 promoLifecycle.assertTransition
// 把关。四眼审批已删(用户决定研发期不走双人复核),所以没有 submit/approve/reject 动作。

const saveSchema = z.object({
  spec: z.unknown(),
  displayName: z.string().min(1).max(80).optional(),
  description: z.string().max(500).nullable().optional(),
  // 玩家侧是否展示(#227):展示面,与 displayName/description 同档。
  visible: z.boolean().optional(),
  // 匹配优先级:同一笔充值先试哪条(执行器发出一笔即停)。不是 spec 的一部分,故不进 contentHash。
  priority: z.number().int().min(0).max(10_000).optional(),
  /** 提交前二次确认的回执(2026-09-11,PRD D-19)。形状与创建那条一致。 */
  confirm: z.object({
    ackNoReview: z.boolean(),
    aiGuessed: z.array(z.string()).max(50).optional(),
  }).strict().optional(),
}).strict();

// **展示面/匹配面单独一档**(2026-07-25)。与上面的 saveSchema 分开,是因为它走的是
// `updateRuleDisplay`:不碰 spec、不 bump 版本、ACTIVE/PAUSED 下也允许。
// 合成一个端点做不到 —— saveSchema 的 `spec` 必填,而这一档**根本不该带 spec**
// (带了就意味着"顺手把内容也写一遍",#228 那道闸就被绕过了)。
const displaySchema = z.object({
  action: z.literal('display'),
  visible: z.boolean().optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  displayName: z.string().min(1).max(80).optional(),
  description: z.string().max(500).nullable().optional(),
}).strict();

const actionSchema = z.object({
  action: z.literal('transition'),
  to: z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'ENDED']),
}).strict();

/**
 * 「这次改了哪几块积木」。**尽力而为**:任何一边反编译不出来就返回空数组 ——
 * 审计算不出人话 diff 不该让一次正常的保存失败(而 `contentHash` 那一列仍然完整,
 * 真要逐字节对照时它还在)。`tzOffsetMin` = 本租户时区,起止日按它切。
 */
function blockChanges(before: unknown, after: unknown, tzOffsetMin: number): string[] {
  try {
    const a = decompileSpec(before);
    const b = decompileSpec(after);
    if (!a.ok || !b.ok) return [];
    return diffGraphs(a.graph, b.graph, tzOffsetMin).slice(0, 40);
  } catch { return []; }
}

function fail(e: unknown) {
  if (e instanceof PromoRuleAdminError || e instanceof PromoLifecycleError) {
    return jsonError(e.message, 400);
  }
  return handleError(e);
}

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const parsed = saveSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误', 400);

    // **改之前先把旧配置读出来**(2026-09-11,PRD D-20):审计要回答的不是「版本 +1 了」,
    // 是「这次改动了哪一块、从什么改成了什么」。版本号答不了这个问题,而运营出事时问的
    // 正是这个。读不到旧行不算错(下面 save 会抛「规则不存在」),所以这里不抛。
    // 租户时区也在保存**之前**取:放到保存之后,这一步读失败会变成「已经存了,却报错且没写审计」。
    const [before, tenant] = await Promise.all([
      prisma.promoRule.findFirst({ where: { id: params.id, tenantId }, select: { spec: true } }),
      tenantById(tenantId),
    ]);
    const tzOffsetMin = tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN;

    const { rule, bumped } = await savePromoRuleSpec(tenantId, params.id, parsed.data.spec, {
      displayName: parsed.data.displayName,
      description: parsed.data.description,
      visible: parsed.data.visible,
      priority: parsed.data.priority,
    });
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'promo_rule.save',
      targetType: 'PromoRule', targetId: rule.id,
      // 记 contentHash 与是否 bump:事后追「哪次编辑改了发放语义」靠它,而不是靠人回忆
      metadata: {
        version: rule.version, bumped, contentHash: rule.contentHash, status: rule.status,
        changes: blockChanges(before?.spec, rule.spec, tzOffsetMin),
      },
    });
    if (parsed.data.confirm) {
      await writeAudit({
        tenantId, actorLabel: operator.email, action: 'promo_rule.submit_confirm',
        targetType: 'PromoRule', targetId: rule.id,
        metadata: {
          displayName: rule.displayName, contentHash: rule.contentHash,
          ackNoReview: parsed.data.confirm.ackNoReview,
          withdrawalReview: 'none',
          aiGuessed: parsed.data.confirm.aiGuessed ?? [],
        },
      });
    }
    return jsonOk({ rule, bumped });
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const raw = await req.json();

    // ── `action:'display'`:只改展示面/匹配面,**生效中的规则也允许** ──────────────
    // 走 `updateRuleDisplay` 而非 savePromoRuleSpec —— 后者的 ACTIVE/PAUSED 编辑闸(#228)
    // 防的是发放语义被换掉,而 visible/priority 不是发放语义。此前它们共用一道闸,
    // 结果是「活动上线后发现玩家看不到,却必须先暂停(停发)才能打开可见」。
    const disp = displaySchema.safeParse(raw);
    if (disp.success) {
      const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
      const tenantId = operator.tenantId!;
      const { action: _a, ...patch } = disp.data;
      const rule = await updateRuleDisplay(tenantId, params.id, patch);
      await writeAudit({
        tenantId, actorLabel: operator.email, action: 'promo_rule.display',
        targetType: 'PromoRule', targetId: rule.id,
        // 记改了什么 + 当时状态:「谁在活动生效期间把它从玩家页藏起来了」要能查
        metadata: { ...patch, status: rule.status, version: rule.version },
      });
      return jsonOk({ rule });
    }

    const body = actionSchema.safeParse(raw);
    if (!body.success) return jsonError(body.error.issues[0]?.message ?? '参数错误', 400);

    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;

    // ── 审批闸:**只拦「启用」** ───────────────────────────────────────────
    // 暂停/结束是止血动作,不能等人批 —— 闸开着也必须立刻生效。
    if (body.data.to === 'ACTIVE') {
      const cur = await prisma.promoRule.findFirst({ where: { id: params.id, tenantId } });
      if (!cur) return jsonError('活动不存在', 404);
      const pending = await requireApproval({
        tenantId,
        actionKey: 'promo.activate',
        targetId: cur.id,
        // 活动的 spec 会被编辑 —— 存一份内容指纹,批准时比对,变了即作废。
        // 2c C3 的原教训:「审的是 A、发的是 B,而且不报错」。
        targetFingerprint: cur.contentHash,
        operatorId: operator.id,
        operatorLabel: operator.email,
        payload: { ruleId: cur.id, displayName: cur.displayName, triggerKind: cur.triggerKind },
      });
      if (pending) return jsonOk({ pending: true, requiredCount: pending.requiredCount, approverHint: pending.approverHint });
    }

    const { rule, progressCleared } = await transitionPromoRule(tenantId, params.id, body.data.to);
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'promo_rule.transition',
      targetType: 'PromoRule', targetId: rule.id,
      // 清零人数进审计:客诉查「我的连中怎么没了」时,这里是唯一能回答的地方。
      metadata: { to: rule.status, version: rule.version, progressCleared },
    });
    return jsonOk({ rule, progressCleared });
  } catch (e) {
    return fail(e);
  }
}
