import 'server-only';
import { DomainError } from '@/lib/domainError';
import { tenantById } from '@/lib/tenant';
import { isDemoAccount, DEMO_ACCOUNT_SETTINGS_MESSAGE } from '@/lib/demoModeConfig';

// 演示账号的拦截点(PRD `2026-09-23-mobile-demo-panel` §3.3)。
// 演示账号是**共享**的:开了演示模式的站点上,任何访客都能一键登录进来。
// 所以凡是「能把钱挪出去」或「能把别人锁在门外」的已登录接口,开头都调一次这里。
// 判定单源 `demoModeConfig.isDemoAccount`,这里只负责取租户配置 + 抛错。
//
// 租户只信会话里的 `user.tenantId`(不信 Host、不信参数)—— 与隔离铁律同一口径。

export class DemoAccountError extends DomainError {
  constructor(message = DEMO_ACCOUNT_SETTINGS_MESSAGE) {
    super(message, 403);
  }
}

export async function isDemoUser(user: { id: string; tenantId: string }): Promise<boolean> {
  const tenant = await tenantById(user.tenantId);
  return isDemoAccount(tenant?.config, user.id);
}

export async function assertNotDemoAccount(
  user: { id: string; tenantId: string },
  message: string = DEMO_ACCOUNT_SETTINGS_MESSAGE,
): Promise<void> {
  if (await isDemoUser(user)) throw new DemoAccountError(message);
}
