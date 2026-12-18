import { pageGuard } from '@/lib/adminSession';
import { ProvidersClient } from './ProvidersClient';

// 平台侧「游戏供应商接入」(task-06):三家的凭据 / 开关 / 测试连接,一家一张卡。
// 数据由客户端拉:这一页要「保存后立刻看到脱敏视图与测试结果」,首屏直出没有意义(与代币目录页同一做法)。
export default async function PlatformProvidersPage() {
  await pageGuard('providers.manage', { side: 'platform' });
  return <ProvidersClient />;
}
