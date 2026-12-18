import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { listProviderConsole, saveProviderConfig, providerConsoleCard } from '@/lib/providerConsole';
import { providerLabel } from '@/app/games/providers';

// 平台后台「游戏供应商接入」(task-06,PRD `2026-09-03-provider-integration-console.md` §3.5)。
//
// **平台级,不带 tenantId**:供应商凭据是平台与对方签的商务关系,一份服务全部租户。
// 准入 = `providers.manage`(平台专属键,租户超管拿不到)+ `isPlatform` 再挡一次 ——
// 隔离是铁律,准入不该全押在权限表那一层。
//
// 响应永远走 `providerIntegrationView` 的脱敏视图:密钥项只有「配了没有 + 掩码 + 最后更新时间」。
// **本目录下的路由文件不许出现 `.values`**(那是明文取值,只给适配器与探针),守卫钉住。

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { isPlatform, tenantFilter } = await adminScope('providers.manage');
    if (!isPlatform) return jsonError('仅平台侧可管理游戏供应商接入', 403);
    const cards = await listProviderConsole(tenantFilter);
    return jsonOk({ providers: cards.map((c) => ({ ...c, name: providerLabel(c.provider) })) });
  } catch (e) { return handleError(e); }
}

const putSchema = z.object({
  provider: z.string().min(1),
  /** 字段键 → 新值。密钥项留空 = 不改;非密钥项留空 = 清除。未登记的键由写入口拒绝(人话)。 */
  set: z.record(z.string(), z.string().max(2000)).default({}),
  clearSecrets: z.array(z.string().min(1)).default([]),
});

export async function PUT(req: Request) {
  try {
    const { operator, isPlatform, tenantFilter } = await adminScope('providers.manage');
    if (!isPlatform) return jsonError('仅平台侧可管理游戏供应商接入', 403);
    const parsed = putSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const d = parsed.data;
    await saveProviderConfig(d.provider, { set: d.set, clearSecrets: d.clearSecrets }, operator.email);
    // 回**整张卡**(视图 + 计数),前端会原地换进列表 —— 只回视图会让它读不到 stats 而白屏。
    const card = await providerConsoleCard(d.provider, tenantFilter);
    return jsonOk({ provider: { ...card, name: providerLabel(d.provider) } });
  } catch (e) { return handleError(e); }
}
