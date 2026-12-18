'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { PcBackOutlined } from '@/components/ui/icons';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { PcGameGlyph } from '@/components/lobby/GameTile';

// 统一游戏头部(设计系统要求②③):自研游戏详情页、三方启动页、游戏分类专属页
// 共用同一个玻璃胶囊条——返回按钮 + 图标/名称 + 分类说明 + 可选功能胶囊 + 右侧动作。
//
// **返回按钮走浏览器历史回退,不是硬跳转**(2026-09-15):原来 `backHref` 是唯一出口,
// 不管玩家从首页楼层、哪个分类厅、还是搜索结果点进来的,返回都统一砸到 `/games`(全部大厅
// 默认视图)——回不去原来的分类/搜索页,滚动位置与筛选态也全部清空。
// `router.back()` 是浏览器原生历史回退,不会重新 mount 来源页;`backHref` 只作**没有站内历史可退时**的兜底。
// ⚠️ 设计稿那一版把它改回了 `<Link href={backHref}>` —— **不要照抄**,那正是 9-15 修掉的形态。
export function GameHeader({ backHref, icon, name, sub, mobileSub, chips, right, variant, pc }: {
  backHref: string;
  icon?: string;
  name: string;
  sub?: string;
  mobileSub?: string;
  chips?: ReactNode;
  right?: ReactNode;
  variant?: 'provider';
  /**
   * 电脑端(≥1024px)形态开关(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 3–4 条,原型 `.ghead`):
   * 给了它,这条头在电脑端就是原型那条 56px 扁平栏 ——「‹ 返回大厅」· 图标方块 + 游戏名 + **厂商名** · 站点时钟 · 右侧钱包区。
   * 手机上一个像素都不变:新增的元素全是 `hidden lg:*`,原有元素只在电脑端加 `lg:hidden`。
   * `vendor`:三方写厂牌名、自研写「本站自研」(与游戏卡副标题同一个口径)。**只在电脑端显示** ——
   * 手机仍按 2026-09-14 PO 定的「副标题不带来源」(PO 2026-09-23 第 4 条只推翻了电脑端)。
   * `code`:给了就在图标方块里画这款游戏在游戏厅卡片上的同一个 emoji(原型 `.gm`);不给就用 `icon`。
   */
  pc?: { vendor?: string | null; mark?: ReactNode; code?: string };
}) {
  const router = useRouter();
  const handleBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) router.back();
    else router.push(backHref);
  };
  return (
    <div className={`glass flex items-center gap-3 rounded-pill py-2 pl-2.5 pr-3 ${variant === 'provider' ? 'nfgg-provider-game-head' : ''}${pc ? ' pc-ghead' : ''}`}>
      <button type="button" onClick={handleBack} aria-label="返回" className={`au-icon-btn shrink-0 text-base${pc ? ' lg:hidden' : ''}`}>‹</button>
      {/* 电脑端「返回大厅」(原型 `.ghead .back`):同一个 `handleBack`(历史回退优先),只是长相不同。 */}
      {pc && <button type="button" onClick={handleBack} className="pc-back hidden lg:inline-flex"><PcBackOutlined />返回大厅</button>}
      {icon && <span className={`shrink-0 text-xl${pc ? ' lg:hidden' : ''}`} aria-hidden>{icon}</span>}
      {pc && <span className="pc-gm hidden lg:grid" aria-hidden>{pc.mark ?? (pc.code ? <PcGameGlyph code={pc.code} name={name} /> : icon ?? name.slice(0, 1))}</span>}
      <div className={`min-w-0 flex-1${pc ? ' pc-gt' : ''}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h1 className="truncate text-base font-extrabold leading-tight">{name}</h1>
          {pc?.vendor && <em className="pc-vendor hidden lg:inline">{pc.vendor}</em>}
          <span className={variant === 'provider' ? 'hidden lg:contents' : 'contents'}>{chips}</span>
        </div>
        {sub && <p className={`truncate text-[11px] font-semibold leading-tight ${mobileSub ? 'hidden lg:block' : ''}`} style={{ color: 'var(--au-sub)' }}>{sub}</p>}
        {mobileSub && (
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10.5px] font-semibold leading-tight lg:hidden" style={{ color: 'var(--au-sub)' }}>
            <span className="truncate">{mobileSub}</span>{chips}
          </div>
        )}
      </div>
      {pc && <PcSiteClock />}
      {right}
    </div>
  );
}

/**
 * 站点时钟(原型 `.ghead .clock`:「站点时间 hh:mm:ss UTC+8」)。按**租户时区**走(`useSiteTime`,ADR-42),不是设备时区。
 * 首渲染给确定值 `--:--:--`,真实时间在 effect 里补 —— 首渲染取 `Date.now()` 会让服务端与浏览器对不上(水合失败)。
 */
function PcSiteClock() {
  const { tzOffsetMin, tzLabel } = useSiteTime();
  const [now, setNow] = useState<string | null>(null);
  useEffect(() => {
    const p = (n: number) => String(n).padStart(2, '0');
    const tick = () => {
      const d = new Date(Date.now() + tzOffsetMin * 60_000);
      setNow(`${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [tzOffsetMin]);
  return <span className="pc-clock hidden lg:inline">站点时间 {now ?? '--:--:--'} {tzLabel}</span>;
}
