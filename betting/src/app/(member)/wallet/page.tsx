import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { siteTzLabel } from '@/lib/siteTime';
import { DEFAULT_TZ_OFFSET_MIN } from '@/lib/reportWindow';
import { WalletClient } from './WalletClient';
import { MemberHeader } from '@/components/aurora/MemberHeader';
import { MobileWalletRecordHeader } from '@/components/wallet/WalletShell';

// 这一页**只做一件事:看账户变动记录**(2026-07-26 用户定)。
//
// 原来它还顶着一个余额 Hero(大字余额 + 充值/提现按钮)和一张「奖金中心」入口卡。
// 删之前逐个数过这两样东西还有哪些门,一处都没少:
//   · 余额 —— 顶栏行一余额胶囊(全屏宽可见)· 个人中心左菜单余额卡(桌面)· 账户总览余额卡(两端)
//   · 存款/取款 —— 顶栏「存款」按钮(全屏宽)· 账户总览余额卡 · 个人中心左菜单余额卡
//   · 奖金中心 —— 个人中心左菜单 · 头像下拉 · 移动端 /account 的分组列表
//
// 标题从「钱包」改成「交易记录」:左菜单和头像下拉里这个地址一直叫「交易记录」,
// 而页面自称「钱包」—— **同一个页面两个名字**,玩家会以为是两处(与 /account 那次同一类)。
export default async function WalletPage() {
  const user = await getUserEvenIfSiteSuspended();
  if (!user) redirect('/login');
  // 电脑端副标题带站点时区(原型「… · 站点时间 UTC+8」):表里的时间按哪个钟算要说出来(ADR-42)。
  // 租户是外壳已经取过的那一份(`tenantById` 走租户缓存),不是新查询。
  const tenant = await tenantById(user.tenantId);
  const tzLabel = siteTzLabel(tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN);

  return (
    <div className="space-y-5">
      <MobileWalletRecordHeader />
      <div className="pc-tx-top hidden lg:block">
        <MemberHeader title="交易记录" subtitle={`充值、提现、游戏与奖励的每一笔变动 · 站点时间 ${tzLabel}`} />
        {/* 电脑端返水横条(原型 `.rebate-strip`)。「当日累计」这个数现有读侧没有单独给(下面表格里的
            当日累计行只是已加载那几行之和),照 PRD 口径不伪造 → 显示「正在接入」;「明细 →」是真链接。 */}
        <div className="pc-tx-strip mt-4 flex">
          <span aria-hidden>💧</span>
          <span>VIP 返水 · 当日累计 <span className="pc-soon">正在接入</span>(实时逐笔计提,日结部分零点后汇总)</span>
          <Link href="/rebate/detail">明细 →</Link>
        </div>
      </div>
      <WalletClient />
    </div>
  );
}
