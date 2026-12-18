'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { isBettingPath } from '@/components/aurora/gameRoutes';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import { splitLabel, type CatEntry } from '@/components/aurora/CategoryBarClient';
import { openSupport } from '@/lib/openSupport';

/**
 * 电脑端页脚(原型 `NFGG-PC-首页.html` 的 `<footer>`:顶部渐变线 + 四列 1.4:1:1:1 + 底行)。
 *
 * 口径:
 * ① **下注沉浸页不渲染**,判定与顶栏 / 旧页脚同一个 `isBettingPath`(原型 `immersive` 页同样没有页脚);
 * ② 「游戏」一列取租户真实上架的前四个分类(与顶栏同源同序),**不写分类名**;
 * ③ 站点时间那一行保留(ADR-42 规则 1:玩家要知道全站时间按哪个钟算),值来自 `useSiteTime`,与旧页脚同一处;
 * ④ 还没有页面的条目(充值教程、APP 下载、关于我们 / 条款 / 隐私、社交账号)照原型摆出来,点击走「正在接入」;
 *    原型「关于」一列的第四项不画:那个功能是 ADR-26 已拍板永久不做的,摆成「正在接入」等于许诺会做;
 *    「在线客服」只在租户开通了客服时调起客服,没开通也走「正在接入」(不放一个点了没反应的入口)。
 * ⑤ 社交四颗照原型用 emoji(✈️ 💬 📮 🌐;PO 2026-09-23 定电脑端小图标照原型)。
 */
export function PcFooter({ brandName, logoMark, cats, supportEnabled }: { brandName: string; logoMark: string | null; cats: CatEntry[]; supportEnabled: boolean }) {
  const pathname = usePathname() ?? '';
  const tz = useSiteTime();
  if (isBettingPath(pathname)) return null;

  const soon = (feature: string) => () => openComingSoon(feature);
  const support = supportEnabled ? openSupport : soon('在线客服');

  return (
    <footer className="pc-footer">
      <div className="pc-wrap">
        <div className="pc-f-grid">
          <div className="pc-f-brand">
            <Link className="pc-logo" href="/">
              <span className="pc-logo-mark">
                {logoMark ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={logoMark} alt="" aria-hidden />
                ) : brandName.slice(0, 1).toUpperCase()}
              </span>
              <span className="pc-logo-txt"><b>{brandName}</b><small>GAMING</small></span>
            </Link>
            <p>加密货币充提 · 在线客服。请理性娱乐,未满 18 岁禁止参与。</p>
            <div className="pc-f-social">
              <button type="button" title="Telegram" aria-label="Telegram" onClick={soon('Telegram 联系我们')}>✈️</button>
              <button type="button" title="在线客服" aria-label="在线客服" onClick={support}>💬</button>
              <button type="button" title="邮件" aria-label="邮件" onClick={soon('邮件联系')}>📮</button>
              <button type="button" title="官方网站" aria-label="官方网站" onClick={soon('官方社区')}>🌐</button>
            </div>
          </div>
          <div className="pc-f-col">
            <h5>游戏</h5>
            {cats.slice(0, 4).map((c) => (
              <Link key={c.id} href={`/games/category/${c.id}`}>{splitLabel(c.label).text}</Link>
            ))}
          </div>
          <div className="pc-f-col">
            <h5>支持</h5>
            <button type="button" onClick={support}>在线客服</button>
            <button type="button" onClick={soon('充值教程')}>充值教程</button>
            <Link href="/forgot-password">找回密码</Link>
            <button type="button" onClick={soon('APP 下载')}>APP 下载</button>
          </div>
          <div className="pc-f-col">
            <h5>关于</h5>
            <button type="button" onClick={soon('关于我们')}>关于我们</button>
            <button type="button" onClick={soon('服务条款')}>服务条款</button>
            <button type="button" onClick={soon('隐私政策')}>隐私政策</button>
          </div>
        </div>
        <div className="pc-f-bot">
          <span>© 2026 {brandName}. All rights reserved. · 站点时间 {tz.tzLabel}</span>
          <span>请理性娱乐 · 18+</span>
        </div>
      </div>
    </footer>
  );
}
