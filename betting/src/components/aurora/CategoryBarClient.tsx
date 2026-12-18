'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { HomeOutlined, GiftOutlined } from '@/components/ui/icons';
import { isPromoPath } from './promoRoutes';

export interface CatEntry { id: string; key: string | null; label: string; count: number }

// 分类标签形如「⚡ 原创」:emoji 当图标、其余当文字(与 /games 索引页同一拆法)。
export function splitLabel(label: string): { icon: string | null; text: string } {
  const m = label.match(/^\p{Extended_Pictographic}[️‍]*/u);
  const icon = m ? m[0] : null;
  return { icon, text: (icon ? label.slice(icon.length) : label).trim() || label };
}

/**
 * 游戏品类导航 —— **2026-08-16 起并进顶栏行一**(用户定),不再是独立的一行。
 *
 * 渲染在 `TopBar` 内部:品牌 · **品类** · 优惠 · 账户区(「优惠」2026-09-11 由「活动」改回)。
 * 厅的清单由租户实际上架的分类生成,见 `CategoryBar`(服务端那半)。
 *
 * ── 并进行一之后必须处理的两件事 ────────────────────────────────────────────
 * ① **可横滑的是品类那一段,「优惠」钉在段外。** 行一的空间是被账户区挤出来的,
 *    而账户区**登录后会从约 170px 涨到约 350px**(1280 实测)—— 厅一多,品类段就要横滑。
 *    「优惠」如果留在段内,它会被滚出视野,而玩家完全不知道那里还有东西。
 *    所以拆成两个元素:`<nav>` 负责厅(可滚)、`优惠` 用 `shrink-0` 钉住(永远看得见)。
 *    **不是把「优惠」搬去别的文件** —— `test/playerNav.test.ts` 按文件钉落点,
 *    而它确实还属于这一段导航。
 * ② **不许再套一层玻璃。** 本组件现在长在行一那颗玻璃胶囊里面,自己再来一层
 *    `glass-thin` 就是玻璃套玻璃:多一次背景快照、边缘还会出现两道描边。
 *    规则原话:玻璃只用在浮于页面背景之上的东西。
 *
 * ── 没有变的两条 ────────────────────────────────────────────────────────────
 * · **移动端仍然不渲染**(`lg` 以下):手机屏窄,顶部每多一样就少一排游戏,
 *   而底部「游戏」Tab 已经是分类入口。
 * · **不许写 z-index**:行一整条是毛玻璃、自成层叠上下文,头像下拉靠 `TopBar` 的
 *   `z-40` 才压得住兄弟行;这里写 z 会把下拉又盖回去(`test/overlayStacking.test.ts` 钉住)。
 *
 * ── 「全部游戏」已于 2026-08-16 删除(用户定)────────────────────────────────
 * 它原来是旧左侧栏「游戏」项在桌面端的落点,指向 `/games`。删掉之后:
 * **桌面端没有任何入口指向 `/games`** —— 换厅只能逐个分厅进,看不到「全部」这一档。
 * (移动端还有:底部 Tab 的「游戏」仍指 `/games`。)
 * 这是用户拍板的取舍,不是漏做 —— `test/playerNav.test.ts` 钉住这个状态,
 * 谁把它加回来守卫会红,提醒一并复核。
 */
export function CategoryBarClient({ cats }: { cats: CatEntry[] }) {
  const pathname = usePathname();

  return (
    <>
      {/* 厅:占据行一的弹性中段,放不下就横滑 —— **绝不 `overflow:hidden`**。
          裁切是静默的(2026-08-15 实测过当时那个「优惠」被裁成一个「优」字),横滑至少还够得着。 */}
      {/* 间距 2026-08-16 用户定放宽:
          · 厅与厅之间 `gap-1`(4px)→ `gap-3`(**12px**,量 `columnGap` 就是这个数);
            两个厅的**文字**之间还要各加一份 `px-2.5`,所以看上去约 32px;
          · **整段左移 `ml-5`(20px)** —— 品牌与导航是两个层级,和厅之间的间距拉开档次才分得清
            (品牌到「首页」总距离 = header 的 10px + 20px = 30px,约为厅间距的 2.5 倍)。
          1280 登录态**实测**(不是估算):厅内容 509px / 可见 694px,余量 185px、0 溢出。 */}
      <nav
        className="hidden min-w-0 flex-1 items-center gap-3 overflow-x-auto lg:ml-5 lg:flex"
        style={{ scrollbarWidth: 'none' }}
        aria-label="游戏品类"
      >
        {/* 「首页」2026-08-16 用户定改名(原「大厅」)。**只改顶栏这一处** ——
            底部 Tab 的第一项仍叫「大厅」,那是用户没要求动的地方,别顺手抹平。
            守卫钉的是 `href="/"` 这个落点,不是文字,所以改名不会让它空转。 */}
        <Link href="/" className="au-cat" data-active={pathname === '/'}>
          <span className="text-lg leading-none"><HomeOutlined /></span>首页
        </Link>

        {cats.map((c) => {
          const { icon, text } = splitLabel(c.label);
          return (
            <Link
              key={c.id}
              href={`/games/category/${c.id}`}
              className="au-cat"
              data-active={pathname === `/games/category/${c.id}`}
              title={`${text} · ${c.count} 款`}
            >
              {icon && <span aria-hidden>{icon}</span>}{text}
            </Link>
          );
        })}
      </nav>

      {/* 优惠:钉在可滚区之外,永远看得见。它不是一个厅,视觉上也要和左边那串分开。
          文案 2026-09-11 由「活动」改回「优惠」(PO 定,PRD D-1):它现在进的是优惠中心
          (活动 / 签到 / 返水 / VIP / 奖金),再叫「活动」会与里面第一个标签重名。
          **底部 Tab 那一项同批改名**,两端仍然同名,别只改其中一端。
          五个地址上都高亮,判定走 `promoRoutes`,与底部 Tab 同源。 */}
      <Link
        href="/promotions"
        className="au-promo hidden lg:inline-flex"
        data-active={isPromoPath(pathname)}
      >
        <GiftOutlined /> 优惠
      </Link>
    </>
  );
}
