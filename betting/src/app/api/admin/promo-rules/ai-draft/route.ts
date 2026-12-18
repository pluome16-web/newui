import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { draftSpec, specDraftFailureText, DESCRIPTION_MAX } from '@/lib/promoSpecDraftService';
import { writeAudit } from '@/lib/audit';

// AI 直接生成活动配置(PRD `2026-08-08-ai-campaign-spec-generation.md` 批 4)。
//
// **这个端点不写活动** —— 它把一句话变成一份完整的活动配置回给界面,让运营核对。
// 落库仍然只发生在运营自己点「保存」的那一刻,走既有的 POST /api/admin/promo-rules。
// 因此预算闸、激活闸、玩家可见这些机制一个都绕不过:它们长在那条路径上,不在这条。
// 唯一会写的是「AI 说做不到」台账(服务层负责,尽力而为)。
//
// 权限用 `marketing.manage` —— 与「建活动」同一把钥匙。**不新增权限 key**:
// 能建活动的人才能让 AI 帮他建,这个动作本身不比手工建多任何能力。
// (它确实会花租户的钱,月度上限在 `llm/usage.ts` 里兜着,与画像摘要同一套。)

const Body = z.object({
  description: z.string().min(1).max(DESCRIPTION_MAX),
  /** 历次追问与回答。**前端持有,每轮全量重发** —— 服务端不留对话状态。 */
  history: z.array(z.object({
    // 运营主动补充说明时没有对应提问,所以 question 允许空串
    question: z.string().max(200),
    answer: z.string().min(1).max(500),
  })).max(20).optional(),
  /** 改既有活动时带上它当前的配置。**不校验形状** —— 它只是给模型看的上下文,
   *  真正的合法性由服务层拿模型的产出去过 DSL 校验时决定。 */
  currentSpec: z.unknown().optional(),
});

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenant = await tenantById(operator.tenantId ?? '');
    if (!tenant) return jsonError('租户不存在');

    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) return jsonError('请求格式不对');

    const r = await draftSpec({
      tenant,
      description: parsed.data.description,
      history: parsed.data.history ?? [],
      currentSpec: parsed.data.currentSpec,
    });

    // ── 每一轮 AI 调用都进审计(2026-09-11 用户要求,PRD D-20)────────────────
    // 这条路**不写活动**,但它花租户的钱、而且产出的是一份会发钱的配置。此前它是全家
    // 唯一一条完全不留审计的写接口:出事时答不出「这条活动的第一版是谁让 AI 生成的、
    // 那次它是给了配置还是说做不到」。
    //
    // **不存运营那句原话的全文**:它可能包含模型不该看、也不该长期存的东西(红线扫描
    // 只在出站那一刻挡,不等于该在审计里留一份);存长度与结果种类就够回答上面那两个问题。
    // 留痕失败不许打断这条请求 —— 它已经花过钱了,吞掉审计比让运营重来一次便宜。
    await writeAudit({
      tenantId: tenant.id, actorLabel: operator.email, action: 'promo_rule.ai_draft',
      targetType: 'PromoRule',
      metadata: {
        outcome: r.ok === false ? `failure:${r.failure.kind}` : r.ok,
        rounds: r.rounds,
        descriptionLength: parsed.data.description.length,
        turns: (parsed.data.history ?? []).length,
        editing: parsed.data.currentSpec !== undefined,
      },
    }).catch(() => {});

    // `rounds` 一律回出去:界面要如实显示「本次调用了几次模型」——
    // 自修那一轮同样花租户的钱,藏起来就是让运营的账单对不上界面(PRD §3.2)。
    const base = { rounds: r.rounds, draft: null, ask: null, cantDo: null, redline: null, failure: null };

    // **「它在问运营」单独一路**(2026-08-09):金额编不出来时模型会把 spec 给 null、
    // 在 questions 里问 —— 那是提示词让它做的、也是对的。原来这一路落在「回答用不了」里,
    // 运营写了一句完全合理的话、AI 问了一个完全合理的问题,而他被告知「换个说法」。
    if (r.ok === 'ask') return jsonOk({ ...base, ask: { questions: r.questions, name: r.name } });

    // 「做不到」单独一路:它不是失败(不显示成红色报错),也不是配置(没有东西可确认)
    if (r.ok === 'cantDo') return jsonOk({ ...base, cantDo: r.cantDo });

    // 撞产品红线也单独一路:它与「回答用不了」的处置**完全不同** ——
    // 后者是「换个说法再试」,前者再试一百次也是这个结果,运营要换的是玩法。
    if (r.ok === 'redline') return jsonOk({ ...base, redline: { reason: r.reason, issues: r.issues } });

    if (!r.ok) {
      // **失败原因原样透出**,不合并成"生成失败" —— 「没配大模型」「描述里有手机号」
      // 「本月额度用完」「模型答得没法用」是四件不同的事,合并了运营就无从下手。
      return jsonOk({ ...base, failure: { kind: r.failure.kind, message: specDraftFailureText(r.failure) } });
    }
    return jsonOk({ ...base, draft: r.draft });
  } catch (e) {
    return handleError(e);
  }
}
