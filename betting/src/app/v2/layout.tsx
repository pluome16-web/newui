import { requirePlayerUiV2 } from './gate';
import V2Shell from '@/components/v2/shell/V2Shell';
import type { V2Member } from '@/components/v2/common/V2Surfaces';
import { getCurrentUser } from '@/lib/auth';
import { resolveTenant } from '@/lib/tenant';
import { getUserBalance } from '@/lib/ledger';
import { ACCOUNT_CURRENCY, formatUsdCents } from '@/lib/money';

// 新版玩家前端 `/v2` 的路由布局。开关关着 → `/v2` 下任何地址 404(闸与理由见 `./gate.ts`)。
// 开着 → 用外壳 `V2Shell` 包住页面(T02):手机画面 + 底栏、宽屏骨架、弹层 / 提示条 / 登录层。

/**
 * 外壳要的会话:用户名 + 余额展示串。与旧站顶栏同一条取法(`getCurrentUser`)、余额与 `/api/wallet` 同一个
 * lib 函数(`getUserBalance`),展示走 `money.ts`。**只认本域名租户的会话**:会话里的租户与 Host 解析出的
 * 租户对不上就当未登录(来源只信会话与 Host,不信传参)。余额读失败不挡页面,显示占位并写服务端日志。
 */
async function currentMember(): Promise<V2Member> {
  const [user, tenant] = await Promise.all([getCurrentUser(), resolveTenant()]);
  if (!user || !tenant || user.tenantId !== tenant.id) return null;
  let balance: string | null = null;
  try {
    balance = formatUsdCents(await getUserBalance(user.id, user.tenantId, ACCOUNT_CURRENCY));
  } catch (e) {
    console.error('[playerUiV2] 外壳读余额失败,顶栏显示占位', e);
  }
  return { username: user.username, balance };
}

export default async function PlayerUiV2Layout({ children }: { children: React.ReactNode }) {
  await requirePlayerUiV2();
  const member = await currentMember();
  return <V2Shell member={member}>{children}</V2Shell>;
}
