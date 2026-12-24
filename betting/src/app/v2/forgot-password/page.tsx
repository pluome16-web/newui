import { requirePlayerUiV2 } from '../gate';
import { resolveTenant } from '@/lib/tenant';
import { isMailReady } from '@/lib/mailer';
import { supportWidgetParams } from '@/lib/supportIntegration';
import { ForgotPage } from '@/components/v2/pages/password/ForgotPage';
import '@/components/v2/pages/password/password.css';

export const dynamic = 'force-dynamic';

// /v2 找回密码(T03,未登录可达)。判的两件事都是租户级事实、取法同旧站 `/forgot-password`,不泄漏任何账号信息。
export default async function V2ForgotPasswordRoute() {
  await requirePlayerUiV2();
  const tenant = await resolveTenant();
  return <ForgotPage mailReady={tenant ? isMailReady(tenant) : false} supportWidget={tenant ? !!supportWidgetParams(tenant) : false} />;
}
