import 'server-only';
import { tenantById } from './tenant';
import { llmView } from './llm/config';
import { monthUsage, capsFor, LLM_FEATURES } from './llm/usage';
import { listTraces } from './llm/trace';
import { LLM_PROVIDERS, PROVIDERS } from './llm/providers';

/**
 * 租户大模型配置页的**读侧**。2026-08-27 从 `api/admin/llm/route.ts` 里原样搬出来
 * (页面要服务端直出首屏,而服务端组件不能 HTTP 调自己的接口)。**只有一份实现**。
 *
 * **读侧永不返回密钥** —— `llmView` 只给「已配置/未配置」。这条口径跟着一起搬过来,
 * 别在别处再拼一份 view。
 */
export async function llmPageView(tenantId: string) {
  const tenant = await tenantById(tenantId);
  if (!tenant) throw new Error('租户不存在');
  const [usage] = await Promise.all([monthUsage(tenant)]);
  return {
    ...llmView(tenant),
    // **本月已用与超限判定共用 `monthUsage`** —— 两处各算一遍的话,
    // 租户看到的数字和拦他的那个数字迟早对不上(PRD 第二轮自审补的那条)。
    usage,
    effectiveCaps: capsFor(tenant),
    catalog: LLM_PROVIDERS.map((p) => ({
      key: p, label: PROVIDERS[p].label,
      defaultModel: PROVIDERS[p].defaultModel,
      suggestedModels: PROVIDERS[p].suggestedModels,
    })),
    features: LLM_FEATURES,
    // **调用记录**(画像摘要批):AI 说错了话要能查当时喂了什么、它答了什么。
    // 只给本租户的 —— 这是租户自己花钱产生的内容,与密钥同口径。
    traces: (await listTraces(tenantId, 50)).map((t) => ({
      id: t.id, feature: t.feature, promptVersion: t.promptVersion,
      input: t.input, output: t.output, provider: t.provider, model: t.model,
      ms: t.ms, ok: t.ok, error: t.error, createdAt: t.createdAt.toISOString(),
    })),
  };
}
