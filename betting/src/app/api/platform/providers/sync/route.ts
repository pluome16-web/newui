import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { persistentRateLimit } from '@/lib/rateLimit';
import { syncProviderCatalog, assertCatalogSyncAllowed, providerConsoleCard } from '@/lib/providerConsole';
import { PROVIDER_SYNC_LIMIT, providerSyncLimitedMessage } from '@/lib/providerConsoleSpec';
import { isRegisteredProvider } from '@/lib/providerIntegrationSpec';
import { providerLabel } from '@/app/games/providers';

// 「立即同步」(task-20,PO 2026-09-05 选 B 档)。
//
// 定时的目录同步是 EliteHubz 24 小时一次 —— 而**对方的下架检测压在那条链上**,
// 所以对方撤下一款,我方最长一天后才知道,这期间玩家点得到、点开是启动失败。
// 这个按钮就是那一天的出口:改完配置、或者对方通知刚下架了什么,当场同步一次。
//
// **限流每家每 1 小时 1 次**(`PROVIDER_SYNC_LIMIT`),走 `persistentRateLimit`(数据库计数,
// 多实例下阈值不漂;`src/app/api` 下禁用进程内的 `rateLimit`,守卫钉着)。桶按**供应商**分,
// 不按操作员 —— 对方感受到的是我方出口的总频率,两个运营各点一次和一个人点两次对对方是同一件事。
//
// 顺序:登记 → 有没有目录同步 → 开关(都在 `syncProviderCatalog` 里)→ **最后才计限流**。
// 被前面几道拒掉的那次一次出站都没发生,不该占掉这一小时的额度。

export const dynamic = 'force-dynamic';

/**
 * EliteHubz 一次全量同步实测 **50 秒**(4 次拉目录 + 990 次封面下载,POOL=8 并发)。
 * 默认的函数超时会把它掐在中途 —— 而中途被掐的表现是「点了没反应,目录只更新了一半」。
 */
export const maxDuration = 300;

const schema = z.object({ provider: z.string().min(1) });

export async function POST(req: Request) {
  try {
    const { operator, isPlatform, tenantFilter } = await adminScope('providers.manage');
    if (!isPlatform) return jsonError('仅平台侧可管理游戏供应商接入', 403);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { provider } = parsed.data;
    if (!isRegisteredProvider(provider)) return jsonError('未知供应商', 404);

    // 三道闸(有没有目录同步 / 开关开着没有)先过 —— 它们抛的是人话 DomainError,而且
    // **一次出站都没发生**,不该占掉这一小时的额度:被「先把这家开起来」拒掉之后,
    // 运营开了开关立刻再点一次,必须点得动。
    await assertCatalogSyncAllowed(provider);

    const rl = await persistentRateLimit(`provider-sync:${provider}`, PROVIDER_SYNC_LIMIT.limit, PROVIDER_SYNC_LIMIT.windowMs);
    if (!rl.ok) return jsonError(providerSyncLimitedMessage(rl.retryAfterMs), 429);

    const result = await syncProviderCatalog(provider, operator.email);
    // 回**整张卡**:同步会改「在库 N 款」与「最近一次测试」那两处,不回的话页面上还是旧数
    // (2026-09-04 实机撞过同形:toggle 只回视图没回 stats,前端换卡当场白屏)。
    const card = await providerConsoleCard(provider, tenantFilter);
    return jsonOk({ result, provider: { ...card, name: providerLabel(provider) } });
  } catch (e) { return handleError(e); }
}
