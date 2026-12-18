import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { llmPageView } from '@/lib/adminLlmView';
import { tenantById } from '@/lib/tenant';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { LLM_PROVIDERS, PROVIDERS, isLlmProvider } from '@/lib/llm/providers';
import { llmView, setLlmProvider, setLlmApiKey, setLlmCaps } from '@/lib/llm/config';
import { monthUsage, capsFor, LLM_FEATURES } from '@/lib/llm/usage';
import { complete, failureText } from '@/lib/llm/client';
import { listTraces } from '@/lib/llm/trace';

// 租户的大模型配置(LLM 管道批)。全部在 `settings.manage` + `tenantOnly` 下,
// 严格限本租户 —— 与托管配置同一套作用域。
//
// **读侧永不返回密钥**:`llmView` 只给"已配置/未配置"。平台超管也没有读它的路径
// (本文件是唯一的读写入口,而它被 tenantOnly 收敛在自己租户内)。


export async function GET() {
  try {
    const { operator: admin } = await adminScope('settings.manage', { tenantOnly: true });
    // 读侧在 `@/lib/adminLlmView`(2026-08-27 搬出去,页面要服务端直出首屏)。
    return jsonOk(await llmPageView(admin.tenantId ?? ''));
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('setProvider'), provider: z.string(), model: z.string().max(120) }),
  z.object({ action: z.literal('setKey'), apiKey: z.string().max(400) }),
  z.object({
    action: z.literal('setCaps'),
    maxCallsPerMonth: z.number().int().min(0).max(10_000_000).nullable(),
    maxTokensPerMonth: z.number().int().min(0).max(10_000_000_000).nullable(),
  }),
  z.object({ action: z.literal('test') }),
]);

export async function PUT(req: Request) {
  try {
    const { operator: admin } = await adminScope('settings.manage', { tenantOnly: true });
    const tenantId = admin.tenantId ?? '';
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const d = parsed.data;

    if (d.action === 'setProvider') {
      if (!isLlmProvider(d.provider)) return jsonError('未知供应商');
      await setLlmProvider(tenantId, d.provider, d.model, admin.email);
      return jsonOk(await llmPageView(tenantId));
    }
    if (d.action === 'setKey') {
      await setLlmApiKey(tenantId, d.apiKey, admin.email);
      return jsonOk(await llmPageView(tenantId));
    }
    if (d.action === 'setCaps') {
      await setLlmCaps(tenantId, d.maxCallsPerMonth, d.maxTokensPerMonth, admin.email);
      return jsonOk(await llmPageView(tenantId));
    }

    // 「测试连接」:发一次最小请求。
    // **它同样记流水**(feature = test)—— 它同样花租户的钱,不记的话
    // 「每次调用都有一条流水」这句从第一天起就是假的。
    const tenant = await tenantById(tenantId);
    if (!tenant) return jsonError('租户不存在');
    const r = await complete({
      tenant, feature: 'test', maxTokens: 16,
      messages: [{ role: 'user', content: '回复两个字:正常' }],
    });
    return jsonOk({
      test: r.ok
        ? { ok: true, text: r.text.slice(0, 100), ms: r.ms, tokens: r.inputTokens + r.outputTokens }
        // **原样透出**:「密钥无效」和「余额不足」是两件事,
        // 合并成"连接失败"运营就无从下手。
        : { ok: false, kind: r.failure.kind, message: failureText(r.failure) },
      ...(await llmPageView(tenantId)),
    });
  } catch (e) {
    return handleError(e);
  }
}
