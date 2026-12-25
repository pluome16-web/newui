import { redirect } from 'next/navigation';
import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { SecurityClient } from './SecurityClient';
import { MemberHeader } from '@/components/aurora/MemberHeader';

export default async function SecurityPage({ searchParams }: { searchParams?: Record<string, string | string[] | undefined> }) {
  const user = await getUserEvenIfSiteSuspended();
  if (!user) redirect('/login');
  // `?open=password`:顶栏头像菜单「修改密码」带过来,进页直接弹出「修改登录密码」(PO 2026-10-05)。
  // 由服务端读好当 props 传 —— 客户端首渲染不读 `window.location`(两边取值不同 = 水合失败)。只认白名单里的值。
  const raw = searchParams?.open;
  const openOnLoad = (Array.isArray(raw) ? raw[0] : raw) === 'password' ? 'password' as const : null;

  return (
    // `pc-ac-mem`:电脑端页内间距 / 页头按原型(src/styles/pc/account.css);标题统一叫「安全中心」(PRD 2026-09-23 §-1 第 11 条)。
    <div className="space-y-3 pc-ac-mem">
      <MemberHeader title="安全中心" subtitle="密码、两步验证与登录设备" />

      <SecurityClient openOnLoad={openOnLoad} />
    </div>
  );
}
