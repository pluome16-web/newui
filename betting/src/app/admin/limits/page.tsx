import { pageGuard } from '@/lib/adminSession';
import { adminTenantConfigView } from '@/lib/adminTenantConfig';
import { tenantProviderLimitsView } from '@/lib/providerLimits';
import { toJsonSafe } from '@/lib/api';
import { PageTitle } from '../PageTitle';
import { LimitsForm } from './LimitsForm';

// 资金限额(2026-08-31 用户拍板,从「系统配置 → 风险与额度」Tab 提为风控组下的独立页)。
//
// ── 为什么归风控,而不是继续留在系统配置 ──────────────────────────────────
// 这一页配的全是**拒绝闸**:越线的动作当场被拒。而「风控规则」页配的是**报警线**:
// 越线只是通知运营 / 转人工。两者是同一批维度的两个数(单笔投注:报警 $100 / 拒绝 $5000;
// 大额中奖:报警 $1000 / 派彩封顶 $100000)——而它们此前分在两个菜单组里。
// 后果不是"分类不整齐":运营想拦住大额下注时会去风控板块,在那里找到的是报警线,
// 改完之后**注照下,只是他多收了一堆告警**,而真正的闸在两个菜单组之外的一个 Tab 里。
// 这类缺陷不报错、后台看着一切正常,只有真出事那天才发现。
//
// 判据用的是本仓库既有的那一条(`ConfigClient` 顶部,2026-08-10 那次重分类立的):
// **「一块完整的业务配置 → 独立页;站点级零散参数 → 留在系统配置用 Tab 分」**。
// 当时 VIP / 签到 / 提现规则 / 风控规则 / 返佣设置 / 营销预算六块都据此拆了,
// 只有「风险与额度」拿了个 Tab —— 按同一条判据它本来就该是独立页。
//
// ── 三方游戏资金闸(2026-09-15 战役「三方游戏修复」T02,盘点 #6 · 裁决 D-249 ①)──────
// 租户覆盖原来只有接口、全后台零页面入口,运营想收紧也没地方点。它同样是越线即处置的资金闸,
// 所以放这一页。平台值与「已存值是否生效」都由服务端按取值层算好直出(`tenantProviderLimitsView`),
// 页面不另算一遍。
export default async function Page() {
  const op = await pageGuard('settings.manage', { tenantOnly: true });
  // 首屏配置服务端直出(与风控规则 / 提现规则 / 签到同型):省掉一次往返,
  // 也不再有「先显示默认占位、一瞬后跳成真实值」的闪动 —— 那一下会让人以为自己的配置丢了。
  const { config } = toJsonSafe(await adminTenantConfigView(op.tenantId ?? ''));
  const providerGates = await tenantProviderLimitsView(config);
  return (
    <div>
      <PageTitle
        title="资金限额"
        desc="越线即拒绝的资金闸:玩家侧的投注与派彩上限、运营侧的调额与人工入账上限,以及三方游戏的无锚入账与负余额保护。报警线在「风控规则」页。"
      />
      <LimitsForm initialConfig={config as Record<string, unknown>} providerGates={providerGates} />
    </div>
  );
}
