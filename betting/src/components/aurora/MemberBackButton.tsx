'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowLeftOutlined } from '@/components/ui/icons';
import { isMemberSubpage } from './memberRoutes';

// 个人中心返回箭头(移动端)。子页回 `/account`;NFGG「我的」落地页按显式参数回首页。
// 桌面不显示 —— 那边左菜单一直在,不需要返回。
//
// 它长在 `MemberHeader` 里、**跟大标题同一行**(2026-07-26 用户定)。
// 原来是页面顶部单独一条「‹ 返回 · 页名」,而下面紧跟着页面自己的大标题 ——
// 移动端一屏就那么高,同一个页名连着出现两次,白占一行。
//
// 判断「这一页有没有返回箭头」的依据是 `memberRoutes`(源头是导航表),
// 与「移动端要不要隐藏顶栏」同一个判定 —— 两处必须一致,所以只写一份。
export function MemberBackButton({ accountHome = false }: { accountHome?: boolean }) {
  const pathname = usePathname();
  const accountLanding = accountHome && pathname === '/account';
  if (!accountLanding && !isMemberSubpage(pathname)) return null;

  return (
    <Link
      href={accountLanding ? '/' : '/account'}
      aria-label={accountLanding ? '返回首页' : '返回个人中心'}
      className="au-icon-btn mt-0.5 !h-8 !w-8 shrink-0 !rounded-xl lg:hidden"
    >
      <ArrowLeftOutlined />
    </Link>
  );
}
