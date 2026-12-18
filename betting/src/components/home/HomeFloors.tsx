'use client';
import type React from 'react';
import Link from 'next/link';
import { FloorShelf, GameTile } from '@/components/lobby/LobbySections';
import { openAuth } from '@/components/AuthModal';
import { gameGrad } from '@/components/lobby/GameTile';
import { HomeVendorCard } from './HomeVendorCard';
import { RightOutlined } from '@/components/ui/icons';
import { VENDOR_CARD_ASPECT_DESK } from '@/lib/vendorImageSpec';
import type { HomeFloor, HomeFloorGame, HomeFloorsEmpty } from '@/lib/homePageSpec';

// 首页楼层(PRD §3.5):**主推游戏 + 厂商**。清单全由服务端 `buildHomeFloors` 算好传进来(厅名 / 顺序 / 厂商 / 计数 / 图),
// 这里**不认识任何分类名或厂商名** —— 写死的话运营新建的厅、新签的厂商永远上不了首页。
//
// 两端形态刻意不同(差异各有理由):
//  · 手机(2026-09-21 NFGG):**只出「热门 / 最近玩过」两个虚拟楼层,各一行横滑**。分类厅的入口在上方的
//    分类瓷砖上(`HomeCategoryCards`)—— 同一个入口不在一屏里出现两次。
//    勘误:2026-09-20 那一版的「左分类竖条 + 右侧竖列」已随 NFGG 手机端整体替换退役,游戏厅页 `/games`
//    的左竖条(`.au-halls`)**没动**,换厅的能力在那里;
//  · 电脑:**一厅一行横滑**(那边有宽度,横滑更省纵向空间),行里游戏与厂商同尺寸宽幅卡。**NFGG 只替换手机,这一半一个字没改。**
// 两份都渲染在 DOM 里、靠断点显隐 —— 不用 JS 判屏宽(挂载时算一次的判定在窗口拉宽后会静默失效,首渲染读 window 还会水合失败)。

function GameWide({ g, note, loggedIn }: { g: HomeFloorGame; note: string; loggedIn: boolean }) {
  const masked = !!g.maskLabel;
  // 与 `GameTile` 同一套三种外壳:遮罩卡 → 不可达的 div;未登录 → 弹登录框的 button;已登录 → 链接。
  const Shell: React.ElementType = masked ? 'div' : loggedIn ? Link : 'button';
  const props = masked
    ? { 'aria-disabled': true as const, title: g.maskLabel ?? undefined }
    : loggedIn ? { href: g.href } : { type: 'button' as const, onClick: () => openAuth('login') };
  return (
    <Shell
      {...props}
      className={`au-vend text-left${masked || loggedIn ? '' : ' appearance-none border-0 p-0'}`}
      data-img={g.imageUrl ? 'true' : 'false'}
      // 无图时用游戏自己的封面渐变(与 `GameTile` 同一个散列),不跟主题色走
      style={{ aspectRatio: VENDOR_CARD_ASPECT_DESK, ...(g.imageUrl ? null : { background: `linear-gradient(135deg, ${gameGrad(g.code)[0]}, ${gameGrad(g.code)[1]})` }) }}
    >
      {g.imageUrl
        ? <img src={g.imageUrl} alt="" aria-hidden loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
        : <span aria-hidden className="au-vend-art">{g.emoji}</span>}
      <span className="au-vend-nm">{g.name}</span>
      <span className="au-vend-c">{masked ? g.maskLabel : note}</span>
    </Shell>
  );
}

const featuredNote = '主推 · 立即玩';
const gameNote = (g: HomeFloorGame) => g.description || '立即玩';

function EmptyFloors({ reason }: { reason: Exclude<HomeFloorsEmpty, null> }) {
  return (
    <section className="glass grid justify-items-start gap-2 rounded-3xl px-5 py-8 text-sm" style={{ color: 'var(--au-sub)' }}>
      <p>{reason === 'no-games' ? '该平台暂未上架游戏,敬请期待' : '游戏都收在游戏大厅里,点进去挑一款开始吧'}</p>
      <Link href="/games" className="au-btn au-btn-sm">去游戏大厅</Link>
    </section>
  );
}

/**
 * 手机:一个**虚拟楼层**(热门 / 最近玩过)= 区块头 + 一行横滑游戏卡
 * (2026-09-21 NFGG,设计稿 `docs/prototypes/2026-09-21-nfgg-h5-首页.html` 的 `shelfHtml`)。
 *
 * 勘误(2026-09-21,推翻 2026-09-20 那一版的**手机形态**):手机首页原来是「左分类竖条 + 右侧竖列」,
 * 设计稿改成 —— 分类厅由上方的**分类瓷砖**(`HomeCategoryCards`)承担入口,这里只剩两个虚拟楼层的横滑行。
 * 所以手机首页**不再渲染分类楼层**(它们的门在瓷砖上,一屏两处是本项目反复踩过的坑);
 * 游戏厅页 `/games` 的左竖条一个字没动,换厅的能力没有丢。**桌面端完全不受影响**(下面 `DesktopFloor` 原样)。
 */
function MobileShelf({ floor, loggedIn }: { floor: HomeFloor<HomeFloorGame>; loggedIn: boolean }) {
  if (floor.games.length === 0) return null;
  return (
    <section aria-label={floor.title} className="grid gap-[9px]">
      <div className="nfgg-sech">
        <h2>{floor.title}</h2>
        {floor.sub && <span className="s">{floor.sub}</span>}
        {floor.href && (
          <Link href={floor.href} className="more">全部<RightOutlined aria-hidden /></Link>
        )}
      </div>
      <div className="nfgg-shelf">
        {/* `variant="hall"`:名字与厂牌名排在封面**外面**(设计稿 `shelfHtml` 里 `.gname` / `.gnote`
            是在 `</div>` 关掉 `.gcover` **之后**的兄弟节点)。与游戏厅那一档是同一个卡,不另写一套。
            勘误(2026-09-22):首页这一批一度用了默认档(名字压在图上),PO 实机比对时发现。 */}
        {floor.games.map((g) => <GameTile key={g.code} g={g} loggedIn={loggedIn} badge={floor.badges[g.code]} variant="hall" />)}
      </div>
    </section>
  );
}

/** 电脑:一个楼层一行。虚拟楼层与「游戏卡」单位的分类都是标准游戏卡;厂商单位的分类是宽幅卡(主推游戏 + 厂商)。 */
function DesktopFloor({ floor, loggedIn }: { floor: HomeFloor<HomeFloorGame>; loggedIn: boolean }) {
  const wide = floor.kind === 'category';
  return (
    <FloorShelf
      id={`floor-${floor.id}`}
      title={floor.title}
      sub={floor.sub ?? undefined}
      moreHref={floor.href ?? undefined}
      moreLabel={floor.href ? `全部 ${floor.total} 款` : undefined}
      count={floor.games.length + floor.vendors.length}
      wide={wide}
    >
      {wide
        ? floor.games.map((g) => <GameWide key={g.code} g={g} loggedIn={loggedIn} note={floor.unit === 'vendor' ? featuredNote : gameNote(g)} />)
        : floor.games.map((g) => <GameTile key={g.code} g={g} loggedIn={loggedIn} badge={floor.badges[g.code]} />)}
      {floor.vendors.map((v) => <HomeVendorCard key={v.id} vendor={v} />)}
    </FloorShelf>
  );
}

export function HomeFloors({ floors, empty, loggedIn }: { floors: HomeFloor<HomeFloorGame>[]; empty: HomeFloorsEmpty; loggedIn: boolean }) {
  if (empty || floors.length === 0) return <EmptyFloors reason={empty ?? 'no-games'} />;
  // 手机只出虚拟楼层(热门 / 最近玩过);分类厅的门在上方的分类瓷砖上。
  const virtual = floors.filter((f) => f.kind !== 'category');

  return (
    // 两处 grid 都要把列写成 `minmax(0,1fr)`:横滑行(`.au-shelf`)里的宽幅卡有很大的内容宽度,而 grid 子项默认
    // `min-width:auto`,列会被撑到内容那么宽 —— 实机(1280)看到的是「原创」那一行的卡片盖到了右栏底下,
    // typecheck 与单测都看不见(与 `gameHall` 那条「每一行不许 overflow:hidden」是同一族的布局坑)。
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4" id="games">
      {/* 手机:虚拟楼层各一行横滑 */}
      {virtual.length > 0 && (
        <div className="grid gap-4 lg:hidden">
          {virtual.map((f) => <MobileShelf key={f.id} floor={f} loggedIn={loggedIn} />)}
        </div>
      )}

      {/* 电脑:一厅一行横滑(与 2026-09-20 那一版逐像素相同,NFGG 只替换手机) */}
      <div className="hidden gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)]">
        {floors.map((f) => <DesktopFloor key={f.id} floor={f} loggedIn={loggedIn} />)}
      </div>
    </div>
  );
}
