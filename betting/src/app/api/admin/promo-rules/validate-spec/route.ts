import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { parseRuleSpec } from '@/lib/promoRules';

// 校验一份活动配置能不能用(PRD `2026-08-08-ai-campaign-spec-generation.md` 逐项确认)。
//
// **这个端点不写任何东西**,也不调模型 —— 它只回答一句「这份配置合不合法」。
// 运营在 AI 面板里就地改一项(把结束时间从"不限"改成 9 月 30 日、把打码倍数从 3 改成 5)
// 之后调它,不通过就**当场退回那次修改**并把原因摆出来。
//
// ── 为什么必须是服务端的一次往返 ──────────────────────────────────────────
// 经济护栏长在 DSL 的 zod 上(`promoRules`),而它的依赖链上有 `node:crypto` ——
// 浏览器打不进 `node:` 内置模块。在客户端另写一套「够用的校验」= 第二个事实源,
// 分叉的形态是**界面放行、保存时才被拒**(运营已经逐项确认完了),
// 或者反过来**界面拦了一个完全合法的改动**,而向导里改同一个值就没事。
//
// 权限与「建活动」同一把钥匙:能建活动的人才改得了草稿。它不新增任何能力 ——
// 同一份配置直接 POST 给建活动接口一样会被校验。

export async function POST(req: Request) {
  try {
    await adminScope('marketing.manage', { tenantOnly: true });

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || !('spec' in body)) return jsonError('请求格式不对');

    const parsed = parseRuleSpec((body as { spec: unknown }).spec);
    // 不合法**不是错误响应**:它是这个端点的正常答案之一,界面要拿 issues 原样显示给运营。
    // 回 4xx 的话前端只能显示一句"校验失败",而 zod 的报错本来就是运营语言。
    if (!parsed.ok) return jsonOk({ ok: false, issues: parsed.issues });
    return jsonOk({ ok: true, issues: [], contentHash: parsed.contentHash });
  } catch (e) {
    return handleError(e);
  }
}
