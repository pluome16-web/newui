import { pageGuard } from '@/lib/adminSession';
import { adminTenantConfigView } from '@/lib/adminTenantConfig';
import { toJsonSafe } from '@/lib/api';
import { PageTitle } from '../PageTitle';
import { CheckinForm } from './CheckinForm';

// (2026-07-25)原为「系统配置」页的一个 Tab。拆成独立页的理由:它们各自是一块完整的
// 业务配置,而 8 个 Tab 的聚合页让运营必须先记住"它在第几个 Tab"才能找到。
export default async function Page() {
  const op = await pageGuard('settings.manage', { tenantOnly: true });
  // 首屏配置服务端直出。读侧与接口**同一份实现**(`lib/adminTenantConfig`),
  // 一律过 `toJsonSafe`(与接口 `jsonOk` 同一个序列化器)。
  const { config } = toJsonSafe(await adminTenantConfigView(op.tenantId ?? ''));
  return (
    <div>
      <PageTitle title="每日签到" desc="7 日阶梯奖励金额;连签到第 7 天后按第 7 天金额持续发放,断签重置。" />
      <CheckinForm initialConfig={config as Record<string, unknown>} />
    </div>
  );
}
