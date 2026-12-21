import { notFound } from 'next/navigation';
import { resolveTenant } from '@/lib/tenant';
import { playerUiV2Enabled } from '@/lib/playerUiV2Config';

// `/v2` 的开关闸(PRD `2026-12-19-new-ui-v2-integration` §3.2 · §3.4):按请求 Host 取当前租户
// (与旧站同一条解析 `resolveTenant`),开关关着 → `notFound()`。读配置出异常 → 按关处理并写一条服务端日志(不静默)。
//
// 为什么不只放在 `/v2/layout.tsx` 一处:Next 14 的 App Router 里**布局与页面并行渲染** ——
// 布局抛了 notFound(),页面函数照样会跑完,它的输出还会被序列化进 404 响应的 RSC 数据里
// (2026-12-18 实测:开关关着的租户请求 /v2,状态码 404,响应体里却带着占位页的标题)。
// 占位页无所谓,将来取数的页面就是「关着也在取数、并把数据写进 404 响应」。
// 所以 `src/app/v2/` 下**每个 layout.tsx 与 page.tsx 第一句都调它**(test/playerUiV2Config.test.ts 逐个文件钉着)。
// 租户解析走进程内缓存(tenantCache),一次请求里多调几次不多查库。
export async function requirePlayerUiV2(): Promise<void> {
  let enabled = false;
  try {
    const tenant = await resolveTenant();
    enabled = playerUiV2Enabled(tenant?.config);
  } catch (e) {
    console.error('[playerUiV2] 读取租户开关失败,按关处理(/v2 返回 404)', e);
  }
  // 放在 try 之外:notFound() 本身靠抛出生效,包进 try 会被上面的 catch 吞掉、变成「放行」。
  if (!enabled) notFound();
}
