import Link from 'next/link';
import { redirect, notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { isMinigameCode, minigameEnabled, minigameMeta, MINIGAME_DISABLED_MSG } from '@/lib/minigameConfig';
import { MinigameClient } from './MinigameClient';

// 营销小游戏游戏页(PRD `2026-09-19-minigames-wheel-chohan` §3.4)。
// · 沉浸页:`gameRoutes.isBettingPath` 认 `/minigames/<code>`,顶栏 / 底部 Tab / 页脚都不渲染;
// · **所有屏宽**都是居中的手机宽度竖条(PO 定:电脑端也按手机样式);
// · 开关关着 → 兜底页,**必须自带「返回优惠」** —— 沉浸页没有别的导航,不带就是死路。
//   (入口是优惠中心的「幸运转盘」「猜单双」两个一级标签;原来的「小游戏」列表页 2026-09-19 已删。)
export default async function MinigamePage({ params }: { params: { code: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!isMinigameCode(params.code)) notFound();
  const tenant = await tenantById(user.tenantId);
  if (!tenant) notFound();
  const meta = minigameMeta(params.code);
  const name = meta?.name ?? params.code;

  if (!minigameEnabled(tenant.config, params.code)) {
    return (
      <div className="mx-auto flex w-full max-w-[440px] flex-col items-center gap-4 px-4 py-16 text-center">
        <h1 className="text-xl lg:text-2xl font-semibold">{name}</h1>
        <p className="text-sm" style={{ color: 'var(--au-sub)' }}>{MINIGAME_DISABLED_MSG}</p>
        <Link href="/promotions" className="au-btn">返回优惠</Link>
      </div>
    );
  }

  // 外层 `-mx-3 -my-3`:抵掉全站外框四周的留白(layout 的 `px-3 py-3`)。
  //   · 上下:游戏占满一屏(100dvh),不抵的话整页多出 24px 可滚;
  //   · 左右:手机宽度下不抵的话,游戏两侧各露出 12px 底色(PO 实机报)。
  // 外层是自动宽度的块,负边距让它铺满;里面那根竖条再做「最宽 440、居中」—— 两件事分两层,
  // 写在同一层的话 `mx-auto` 会把负边距吃掉。
  return (
    <div className="-mx-3 -my-3">
      <div className="mx-auto w-full max-w-[440px]">
        <h1 className="sr-only">{name}</h1>
        <MinigameClient code={params.code} />
      </div>
    </div>
  );
}
