import { requirePlayerUiV2 } from './gate';
import V2Shell from '@/components/v2/shell/V2Shell';
import type { V2Member } from '@/components/v2/common/V2Surfaces';
import type { V2Brand } from '@/components/v2/common/V2Brand';
import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { SiteTimeProvider } from '@/components/aurora/SiteTime';
import { resolveTenant, tenantBrandName, tenantLogoUrls, tenantTzOffsetMin } from '@/lib/tenant';
import { DEFAULT_TZ_OFFSET_MIN } from '@/lib/reportWindow';
import { getUserBalance } from '@/lib/ledger';
import { ACCOUNT_CURRENCY, formatUsdCents } from '@/lib/money';
import { supportWidgetParams } from '@/lib/supportIntegration';

// 新版玩家前端 `/v2` 的路由布局。开关关着 → `/v2` 下任何地址 404(闸与理由见 `./gate.ts`)。
// 开着 → 用外壳 `V2Shell` 包住页面(T02):手机画面 + 底栏、宽屏骨架、弹层 / 提示条 / 登录层。

/**
 * 外壳要的会话:用户名 + 余额展示串。与旧站顶栏同一条取法(`getUserEvenIfSiteSuspended`,停用站点也显示登录态)、余额与 `/api/wallet` 同一个
 * lib 函数(`getUserBalance`),展示走 `money.ts`。**只认本域名租户的会话**:会话里的租户与 Host 解析出的
 * 租户对不上就当未登录(来源只信会话与 Host,不信传参)。余额读失败不挡页面,显示占位并写服务端日志。
 */
async function currentMember(): Promise<V2Member> {
  const [user, tenant] = await Promise.all([getUserEvenIfSiteSuspended(), resolveTenant()]);
  if (!user || !tenant || user.tenantId !== tenant.id) return null;
  let balance: string | null = null;
  try {
    balance = formatUsdCents(await getUserBalance(user.id, user.tenantId, ACCOUNT_CURRENCY));
  } catch (e) {
    console.error('[playerUiV2] 外壳读余额失败,顶栏显示占位', e);
  }
  // 外壳拿 `username` 只做显示(首页用户卡、宽屏顶栏):给玩家自己的写法 `displayName`,空了回落登录键
  // —— 与 `/v2/me`、旧站会员布局同一取法(X19:原来给的是注册时转小写的登录键,首页与顶栏显示成小写)。
  return { username: user.displayName || user.username, balance };
}

/**
 * 本租户品牌(T09a):品牌名与两张 logo 与旧站根布局 / 顶栏同一取法(`tenantBrandName` / `tenantLogoUrls`),
 * 租户只认 Host。外壳的四处 logo 位按 `V2Logo` 的规则选图,没配 logo 显示品牌名文字。
 */
async function currentBrand(): Promise<V2Brand> {
  const tenant = await resolveTenant();
  const { wide, mark } = tenantLogoUrls(tenant);
  return { name: tenantBrandName(tenant), wide, mark };
}

export default async function PlayerUiV2Layout({ children }: { children: React.ReactNode }) {
  await requirePlayerUiV2();
  const [member, brand] = await Promise.all([currentMember(), currentBrand()]);
  const tenant = await resolveTenant();
  // 站点时区(D-765):取值与旧站根布局同一写法。/v2 走根布局的裸分支,那里没有这一层,漏了会静默按 UTC+8 显示。
  return (
    <SiteTimeProvider tzOffsetMin={tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN}>
      <V2Shell member={member} brand={brand} support={supportWidgetParams(tenant)} suspended={tenant?.status === 'SUSPENDED'}>{children}</V2Shell>
    </SiteTimeProvider>
  );
}
