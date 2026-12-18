import Link from 'next/link';
import { getCurrentUser } from '@/lib/auth';
import { resolveTenant, tenantById } from '@/lib/tenant';
import { checkinEnabled, CHECKIN_DISABLED_MSG } from '@/lib/checkinConfig';
import { CheckinPanel } from './CheckinPanel';
import { LoginButton } from '@/components/AuthButtons';
import { PromoIntro } from '@/components/aurora/PromoNav';

// 每日签到页(阶段 2 复活;2026-09-11 起是优惠中心的「签到」标签)。
// 租户后台配的 Banner ctaHref 与旧书签都指向这里,所以地址一个字没动。
//
// **未登录不再跳登录页**(PRD D-9):其余四个标签未登录时都在页内给登录引导,
// 只有这一页会跳走 —— 一跳,优惠中心的标签栏就没了,玩家也回不到活动。
export default async function CheckinPage() {
  const user = await getCurrentUser().catch(() => null);
  // **入口藏了,地址还在**(T13)。关掉签到不等于这一页可以 404 或空白;
  // 也**不能**渲染一个点不动的签到面板:那看起来像"坏了",玩家会去找客服。
  // 租户来源:登录用会话,未登录用 Host(multi-tenant-isolation)。
  const tenant = user ? await tenantById(user.tenantId) : await resolveTenant();
  const on = checkinEnabled(tenant?.config ?? null);

  const disabledView = (
    <div className="glass flex flex-col items-center gap-3 rounded-3xl px-6 py-14 text-center">
      <span aria-hidden className="flex h-14 w-14 items-center justify-center rounded-2xl text-2xl"
        style={{ background: 'var(--au-chip)', color: 'var(--au-tag)' }}>📅</span>
      <h2 className="text-base font-extrabold" style={{ color: 'var(--au-ink)' }}>{CHECKIN_DISABLED_MSG}</h2>
      <p className="max-w-sm text-sm leading-relaxed" style={{ color: 'var(--au-sub)' }}>
        这个功能当前没有开放,你的连续签到天数不会丢失。可以先去看看进行中的活动。
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        <Link href="/promotions" className="au-btn">看活动</Link>
      </div>
    </div>
  );

  if (!user) {
    return (
      <div className="space-y-4">
        <PromoIntro subtitle={on ? '连续签到,奖励逐日递增' : '本站暂未开放此功能'} />
        {on ? (
          <div className="glass flex flex-wrap items-center justify-between gap-3 rounded-3xl p-5 sm:p-6">
            <p className="text-sm" style={{ color: 'var(--au-sub)' }}>登录后每日签到领取奖励,连签天数越多奖励越高。</p>
            <LoginButton label="登录签到" />
          </div>
        ) : disabledView}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PromoIntro subtitle={on ? '连续签到,奖励逐日递增' : '本站暂未开放此功能'} />
      {on ? (
        <>
          <div className="nfgg-checkin-route-card glass mx-auto max-w-[330px] rounded-3xl p-4 lg:hidden">
            <CheckinPanel compact closeHref="/promotions" />
          </div>
          <div className="hidden lg:block"><CheckinPanel /></div>
        </>
      ) : disabledView}
    </div>
  );
}
