import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { persistentRateLimit } from '@/lib/rateLimit';
import { testProviderConnection } from '@/lib/providerConsole';
import { PROVIDER_TEST_LIMIT, providerTestLimitedMessage } from '@/lib/providerConsoleSpec';
import { isRegisteredProvider } from '@/lib/providerIntegrationSpec';

// 「测试连接」(task-06,裁决 D-04)。按供应商分支验的范围见 `providerConsoleSpec.PROBE_SCOPE_OF`。
//
// **限流每家每分钟 6 次**(PO 拍板),走 `persistentRateLimit`(数据库计数,多实例下阈值不漂;
// `src/app/api` 下禁用进程内的 `rateLimit`,守卫钉着)。桶按**供应商**分,不按操作员 ——
// 对方按我方出口 IP 限流,两个运营各点三次和一个人点六次对对方是同一件事。
// 超了回 429 + 人话提示:否则运营连点会被对方 IP 限流,反而更难查。
//
// 响应 = `ProbeResult`(HTTP 状态 / 对方码 / 耗时 / 一句话),**结构上没有请求头那一格**。

const schema = z.object({ provider: z.string().min(1) });

export async function POST(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope('providers.manage');
    if (!isPlatform) return jsonError('仅平台侧可管理游戏供应商接入', 403);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { provider } = parsed.data;
    if (!isRegisteredProvider(provider)) return jsonError('未知供应商', 404);

    const rl = await persistentRateLimit(`provider-test:${provider}`, PROVIDER_TEST_LIMIT.limit, PROVIDER_TEST_LIMIT.windowMs);
    if (!rl.ok) return jsonError(providerTestLimitedMessage(rl.retryAfterMs), 429);

    const result = await testProviderConnection(provider, operator.email);
    return jsonOk({ result });
  } catch (e) { return handleError(e); }
}
