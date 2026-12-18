import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { getUserBalances } from '@/lib/ledger';
import { formatUsd, formatUsdCents, fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { vipEnabled, getVipTiers, tierAt } from '@/lib/vipConfig';
import { memberBadges } from '@/lib/memberBadges';
import { referralEntryVisible } from '@/lib/referralConfig';
import { MemberList, type MemberBadgeView } from '@/components/aurora/MemberMenu';
import { isSupportEnabled } from '@/lib/supportIntegration';
import { UserCard } from './UserCard';
import { StatsCard } from './StatsCard';
import { TodoList, type TodoItem } from './TodoList';
import { MemberHeader } from '@/components/aurora/MemberHeader';
import { LogoutRow } from './LogoutRow';
import { RecoveryTip } from './RecoveryTip';
import { recoveryNudge } from '@/lib/recoveryPathSpec';
import { isMailReady } from '@/lib/mailer';
import { fundsHoldNextStep } from '@/lib/fundsHoldNoticeSpec';
import { listSessions } from '@/lib/session';
import { referralLifetimeFor } from '@/lib/referrals';
import { referralProgramState } from '@/lib/referralConfig';
import { prisma } from '@/lib/prisma';

// 账户总览(阶段 2 重做)。
//
// 去掉了什么、为什么:
//  · **旧的入口卡网格** —— 左菜单已经承担导航,再放一排卡片是同一件事做两遍;
//  · **最近动账**(用户 2026-07-25 定)—— 交易记录是独立菜单项,总览里再放三行是重复。
//
// 换上的是**只有总览能提供的东西**:一段时间的经营数据(我的数据),
// 和现在需要你动手的事(待办)。移动端在页尾追加分组列表(桌面由左菜单承担)。
export default async function AccountPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const tenant = await tenantById(user.tenantId);

  const [balances, badges, sessions, referralLifetime, referralInvites] = await Promise.all([
    getUserBalances(user.id, user.tenantId),
    tenant ? memberBadges(tenant, user.id) : Promise.resolve(null),
    listSessions(user.id),
    referralLifetimeFor(user.tenantId, user.id),
    prisma.user.count({ where: { tenantId: user.tenantId, referredById: user.id } }),
  ]);
  const match = balances.find((b) => b.currency === ACCOUNT_CURRENCY) ?? balances[0];
  const balance = match ? fromMinorUnits(match.balance, match.currency) : '0.00';

  const vipLabel = tenant && vipEnabled(tenant)
    ? `VIP${user.vipLevel} · ${tierAt(getVipTiers(tenant), user.vipLevel).name.split(' ')[0]}`
    : null;

  // 口径单源:别在这里再拼一次 `$`(见 `money.formatUsdCents`)。
  const usd = (c: bigint) => formatUsdCents(c);

  // 待办三类:在途(等系统)/ 待你领(钱在等你拿)/ 待你补(一次性,做完永久消失)。
  // **有才显示**;一条都没有时整块消失,不留「暂无待办」的空占位。
  const todos: TodoItem[] = [];
  if (badges) {
    if (badges.pendingDeposits > 0) {
      todos.push({ tone: 'info', title: `${badges.pendingDeposits} 笔充值待到账`, desc: '达到所需确认数后自动入账', href: '/wallet', cta: '去看' });
    }
    if (badges.pendingWithdrawals > 0) {
      todos.push({ tone: 'warn', title: `${badges.pendingWithdrawals} 笔提现处理中`, desc: `已冻结 ${usd(badges.pendingWithdrawalCents)}`, href: '/wallet', cta: '去看' });
    }
    // 租户关掉签到时这条待办**整条不出现**(T13)。判据写成 `checkinEnabled &&` 而不是
    // 只靠 `checkinAvailable` —— 后者今天恰好也会是 false,但那是"今天已签"的语义,
    // 借它顺带把关闭态盖住的话,谁改了 canClaim 的口径都会让这条待办悄悄复活。
    if (badges.checkinEnabled && badges.checkinAvailable) {
      todos.push({ tone: 'good', title: '今日可签到', desc: badges.checkinStreak > 0 ? `已连签 ${badges.checkinStreak} 天,继续可升档` : '连续签到,奖励逐日递增', href: '/checkin', cta: '去签到' });
    }
    if (badges.rebateClaimableCents > 0n) {
      todos.push({ tone: 'good', title: `返水可领 ${usd(badges.rebateClaimableCents)}`, desc: '已达最低领取门槛', href: '/rebate', cta: '去领取' });
    }
    // 推广佣金满门槛(优惠中心 PRD §3.6):此前攒够了也没有任何提醒,玩家不进推广页就不知道。
    // 「可领」与推广页那颗按钮同一个口径;美元那格为 0 时不写金额(见 `referralClaimOf`)。
    if (badges.referralClaimable) {
      todos.push({ tone: 'good', title: badges.referralPendingCents > 0n ? `推广佣金可领 ${usd(badges.referralPendingCents)}` : '推广佣金可领', desc: '已达最低领取门槛', href: '/referral', cta: '去领取' });
    }
    if (badges.needsPaymentPassword) {
      todos.push({ tone: 'muted', title: '未设置支付密码', desc: '本站提现需要支付密码授权', href: '/account/security', cta: '去设置' });
    }
    if (badges.needsWithdrawAddress) {
      todos.push({ tone: 'muted', title: '未绑定收款地址', desc: '本站仅允许提现到已绑定地址', href: '/wallet/addresses', cta: '去绑定' });
    }
  }

  // 「有没有找回方式」在**服务端**判一次,前端不重算(重算必然与后端漂移,
  // 而漂移的表现是「催我绑我已经绑了的东西」)。
  const mailReady = tenant ? isMailReady(tenant) : false;
  // 「要不要催他去加一条找回方式」。口径在 `recoveryPathSpec`(纯函数、有单测),
  // 安全中心与租户后台的运营提示将来共用同一份 —— 各算一次必然漂,
  // 而漂的表现是「总览催我去设置、安全中心说我已经有了」。
  const nudge = recoveryNudge({
    emailVerifiedAt: user.emailVerifiedAt,
    twoFactorEnabled: user.twoFactorEnabled,
    hasPaymentPassword: !!user.paymentPasswordHash,
    mailReady,
  });

  // 分组列表的角标只剩站内信未读(返水 / 奖金 / 签到 2026-09-11 搬去了优惠中心)。
  const view: MemberBadgeView = {
    unreadMessages: badges?.unreadMessages ?? 0,
    // 与桌面左菜单同一个判定(返佣盘点 #2):从没配过推广计划的站点不列「推广返佣」
    referralVisible: referralEntryVisible(tenant),
  };
  const referralLifetimeUsd = referralLifetime.get(ACCOUNT_CURRENCY) ?? 0n;
  const referralState = referralProgramState(tenant);
  const todoClaimableCents = (badges?.rebateClaimableCents ?? 0n)
    + (badges?.referralClaimable ? badges.referralPendingCents : 0n);
  const todoSummary = {
    claimableCount: todos.filter((item) => item.tone === 'good').length,
    claimableAmount: todoClaimableCents > 0n ? usd(todoClaimableCents) : null,
    pendingCount: todos.filter((item) => item.tone === 'info' || item.tone === 'warn').length,
    missingCount: todos.filter((item) => item.tone === 'muted').length,
  };

  return (
    // `pc-ac-mem`:电脑端(≥1024)按原型改写页内间距与页头字号(src/styles/pc/account.css),手机不读这个类。
    <div className="space-y-4 pc-ac-mem">
      {/* NFGG 手机原型明确要求「返回首页 + 我的 + 副标题」；桌面仍保留原账户总览页头。
          两端各有一支并用断点隔离，避免手机改版把电脑端标题一起改掉。 */}
      <div className="lg:hidden">
        <MemberHeader title="我的" subtitle="账户 · 安全 · 推广" accountHomeBack />
      </div>
      <div className="hidden lg:block">
        <MemberHeader title="账户总览" subtitle="余额、经营数据与待办事项" />
      </div>

      {/* 电脑端(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 12 条)按原型顺序:资金保护条 → 余额卡(可用 + 锁定奖金 + 可领返水 + 存 / 取款)
          → 找回方式提示;下面接「我的数据」「待办」(同一个 flex 容器,桌面顺序本来就是先数据后待办)与退出登录行。
          数据全部是本页已经取到的(`badges` 两个金额与左菜单同一份 memberBadges),不新增任何读取。 */}
      <div className="hidden lg:block pc-ac-after-head">
        {user.fundsHoldReason && (
          <div className="pc-ac-hold">
            <i aria-hidden />
            <div>
              <b>账户处于资金保护中</b>
              <p>提现与下注暂不可用,充值与查看记录不受影响。{fundsHoldNextStep(user.fundsHoldReason)}</p>
            </div>
          </div>
        )}
        <div className="pc-ac-balcard">
          <div><small>可用余额 USD</small><b className="pc-ac-big">{formatUsd(balance)}</b></div>
          {/* 两个金额与左菜单 / 待办同源(memberBadges);没有租户上下文时不编数字,写「—」。 */}
          <div><small>锁定奖金（打码中）</small><b>{badges ? usd(badges.lockedBonusCents) : '—'}</b></div>
          <div><small>可领取返水</small><b>{badges ? usd(badges.rebateClaimableCents) : '—'}</b></div>
          <div className="pc-ac-acts">
            <Link href="/wallet/deposit" className="pc-ac-dep">存款</Link>
            <Link href="/wallet/withdraw" className="pc-ac-wd">取款</Link>
          </div>
        </div>
        {nudge !== 'ok' && <RecoveryTip nudge={nudge} mailReady={mailReady} variant="pc" />}
      </div>

      {/* **找回方式提示条**(2026-08-05;2026-08-30 改判据分档)。
          原口径是「已验证邮箱 或 已开两步验证,任一走得通就不再催」,
          支付密码**刻意**不算 —— 它本意是授权提现,而且信任链倒挂(设它要先输登录密码)。
          那个产品判断保留了,`recoveryNudge` 里的 `strong` 就是它。
          改的是**文案**:当年把「不算作退路」实现成了「当作一条路都没有」,
          于是提示条对设过支付密码的人说「现在你的账号还没有可用的找回方式」——
          而那是假话(ADR-36 明列支付密码是四条恢复路径之一)。
          现在分三档:一条都没有 → 照旧催;只有支付密码 → 仍然催,但把话说对。 */}
      {nudge !== 'ok' && <RecoveryTip nudge={nudge} mailReady={mailReady} />}

      {/* **资金保护态**(T08,PRD §3.3)。挂着的时候玩家提现与下注都会被拒 ——
          没有这一行的话,他只会在提现页和游戏里各撞一次墙,而账户页看起来一切正常。
          放在余额卡**之前**:那张卡上写着一个他其实动不了的数字。

          后半句**按原因分档**(盘点 #17,`fundsHoldNoticeSpec`):欠款那一档充值补平就自动解除,
          不再把能自助的玩家引去排队;其余档照旧「联系在线客服」。

          文案**不指方位**(FP-04):客服悬浮球在 <1024px 被摁住,移动端右下角没有那个
          按钮,而这一页服务端渲染、根本不知道屏宽。说入口的名字,位置交给各屏宽的落点。
          颜色走 `--au-*` 令牌,不写裸十六进制;`--au-down` 是本站的"不利"语义色。 */}
      {user.fundsHoldReason && (
        <div
          className="glass rounded-3xl p-5 sm:p-6 lg:hidden"
          style={{ borderColor: 'var(--au-down)' }}
        >
          <div className="flex items-start gap-3">
            <span
              className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full"
              style={{ background: 'var(--au-down)' }}
              aria-hidden
            />
            <div className="min-w-0">
              <div className="font-semibold" style={{ color: 'var(--au-down)' }}>账户处于资金保护中</div>
              <p className="mt-1 text-sm" style={{ color: 'var(--au-sub)' }}>
                提现与下注暂不可用,充值与查看记录不受影响。{fundsHoldNextStep(user.fundsHoldReason)}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* 移动端的用户卡(桌面由左菜单顶部承担)。**不套卡片**(PO 2026-09-20:头像那块不做成矩形卡片、内容往上移,少占空间)——
          直接铺在页面背景上,没有玻璃底与 20px 内边距。 */}
      <div className="lg:hidden">
        <UserCard username={user.displayName || user.username} playerNo={user.playerNo} avatarUrl={user.avatarUrl} vipLabel={vipLabel} balance={balance} />
      </div>

      <div className="flex flex-col gap-4">
        {todos.length > 0 && <div className="order-1 lg:order-2"><TodoList items={todos} summary={todoSummary} /></div>}
        <div className="order-2 lg:order-1"><StatsCard /></div>
      </div>

      <MemberList
        badges={view}
        security={{
          paymentPasswordSet: !!user.paymentPasswordHash,
          twoFactorEnabled: user.twoFactorEnabled,
          emailVerified: !!user.emailVerifiedAt,
          activeSessions: sessions.length,
        }}
        referral={{
          inviteCount: referralInvites,
          lifetimeUsd: usd(referralLifetimeUsd),
          pendingUsd: usd(badges?.referralPendingCents ?? 0n),
          // 线上的 `ReferralProgramState` 是 on/off/unconfigured,菜单那边用的是 never/paused/running。
          // **在这里翻译,不去改任何一边的词汇** —— 改读侧会波及后台与返佣计算,改菜单又会让它与设计稿对不上。
          programState: referralState === 'on' ? 'running' : referralState === 'off' ? 'paused' : 'never',
        }}
        supportEnabled={isSupportEnabled(tenant)}
      />

      {/* 退出登录:**移动端只能靠这里**。桌面的两个入口(顶栏头像下拉、个人中心左菜单)
          都是 `lg:` 独有;而 2026-07-27 起移动端进「我的」不渲染顶栏,头像下拉也就跟着没了。
          这个组件一直存在,只是改版途中没人再渲染它 —— 属于「入口在搬家途中掉了」那一类:
          玩家不会报错,只会找不到退出在哪。 */}
      <div className="lg:hidden">
        <LogoutRow />
      </div>
      {/* 电脑端原型在待办之后还有一行「退出登录」(与左菜单底部那一个同一个动作、同一个实现)。 */}
      <div className="hidden lg:block">
        <LogoutRow variant="pc" />
      </div>
    </div>
  );
}
