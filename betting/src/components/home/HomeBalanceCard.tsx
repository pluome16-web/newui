'use client';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { GiftOutlined, RightOutlined, NfggQuickCheckinOutlined, NfggQuickReferralOutlined, NfggQuickSupportOutlined } from '@/components/ui/icons';
import { openSupport } from '@/lib/openSupport';
import type { HomeAccount, HomeCell, HomeCellId, HomeClaim } from '@/lib/homePageSpec';

/**
 * 手机首页余额卡(2026-09-21 NFGG,设计稿 `docs/prototypes/2026-09-21-nfgg-h5-首页.html` 的 `walletHtml`)。
 * **只在手机出现**(页面用 `lg:hidden` 的容器包着)。
 *
 * 勘误(2026-09-21,推翻 2026-09-20 晚那一版):原来是「左边余额 + 右边存款 / 取款 / 明细三个圆钮」,
 * 现在照设计稿合成一张卡:
 *   第一行  可用余额 · USD ……………… 昨日返水 +$12.40
 *   第二行  $1,284.50            [🎁 待领返水 $25.00 ›]
 *   第三行  每日签到 │ 推广赚钱 │ 在线客服
 * **没有「存款 / 取款」按钮** —— 底 Tab 中间那颗就是钱包(设计稿原话:同一个入口不要在一屏里出现两次)。
 * 「明细」的门在底 Tab「充值」进去的钱包页里,没有丢。
 *
 * ── 口径 ─────────────────────────────────────────────────────────────────────
 * · 金额全是**服务端出的字符串**(`formatUsd` / `formatUsdCents`),这里不拼 `$`、不做任何金额运算
 *   (玩家端美元只有一个口径);「昨日返水」的 `+` 也在服务端拼好;
 * · 没有客户端余额状态,也没有刷新按钮:余额变化时顶栏的余额胶囊会 `router.refresh()` 重渲整页,
 *   这里的服务端数字跟着重算 —— 同屏只有一个数据源(2026-09-01 那条实机教训:顶栏 $340、卡片 $140);
 * · 三格清单由纯层 `balanceCells` 给,租户关掉哪项就没那一格;**客服那格没有 href**,走 `openSupport()`。
 */
/** 三格的图标 —— 余额卡与演示「开奖版」的开奖卡底部共用这一份(两处各写一份必然漂)。 */
export const HOME_CELL_ICON: Record<HomeCellId, ReactNode> = {
  checkin: <NfggQuickCheckinOutlined />, referral: <NfggQuickReferralOutlined />, support: <NfggQuickSupportOutlined />,
};

export function HomeBalanceCard({ account, claim, cells }: { account: HomeAccount; claim: HomeClaim | null; cells: HomeCell[] }) {
  return (
    <section className="glass nfgg-wcard" aria-label="我的账户">
      <div className="nfgg-wcap">
        <span>可用余额 · USD</span>
        {account.yesterdayRebate && <b className="nfgg-wreb">昨日返水 {account.yesterdayRebate}</b>}
      </div>
      <div className="nfgg-wtop">
        {/* `data-long` 只是**排版**判据(见 globals.css):长数字换小一号字,别让它截断。
            这里不解析金额、不做任何运算 —— 只数了个字符数。 */}
        <div className="nfgg-wbal" data-long={account.balance.length > 9 || undefined}>{account.balance}</div>
        {claim && (
          <Link href={claim.href} className="nfgg-wclaim" aria-label={`${claim.label} ${claim.amount},去领取`}>
            <GiftOutlined className="g" aria-hidden />
            <span>{claim.label}</span>
            <b>{claim.amount}</b>
            <RightOutlined className="r" aria-hidden />
          </Link>
        )}
      </div>
      {cells.length > 0 && (
        <nav className="nfgg-wrow" data-n={cells.length} aria-label="常用功能">
          {cells.map((c) => {
            const body = (
              <>
                <span className="nfgg-wci" data-hot={c.id === 'checkin'}>
                  {HOME_CELL_ICON[c.id]}
                  {c.badge && <i className="nfgg-wdot" aria-hidden />}
                </span>
                <span>{c.label}</span>
              </>
            );
            const label = `${c.label}${c.badge ? `(${c.badge})` : ''},${c.sub}`;
            return c.href
              ? <Link key={c.id} href={c.href} className="nfgg-wcell" aria-label={label}>{body}</Link>
              : <button key={c.id} type="button" onClick={openSupport} className="nfgg-wcell appearance-none border-0 bg-transparent p-0 font-sans" aria-label={label}>{body}</button>;
          })}
        </nav>
      )}
    </section>
  );
}
