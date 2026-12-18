'use client';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import type { LobbyGame } from '@/components/lobby/LobbySections';
import { CloseCircleOutlined, PcSearchOutlined, RightOutlined, SearchOutlined } from '@/components/ui/icons';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import { useTouchSafeNavigation } from '@/components/aurora/useTouchSafeNavigation';
import { PC_HALL_PROTOTYPE } from '@/app/games/pcHallPrototype';
// 厅条图标走共享的 `FloorIcon`(按分类稳定 key 配,自建分类落通用图标)——
// 设计稿那一版在这里自己挑了几个图标,会与首页分类瓷砖上的图案对不上(同一个厅两种图标)。
import { FloorIcon } from '@/components/lobby/FloorIcon';
import { PagedGameGrid } from './PagedGameGrid';
import { ALL_HALL, SEARCH_MIN_LEN, type BrowseSlice, type HallDef, type SubChip } from '@/lib/gameBrowseSpec';
import { PROV_PREFIX } from '@/app/games/providers';

// 游戏厅的**唯一界面**。**2026-09-21 起换成 NFGG 设计稿**:手机是「顶部横向厅条 + 三列网格」,
// 桌面不渲染厅条(换厅走顶栏品类段),但**卡片、标题、筛选胶囊两端同一套**
// (2026-09-22 PO 定「一切按照昨天和今天新的来」,此前短暂把卡片锁在手机上的做法已作废)。
// `/games` 与 `/games/category/[cat]` 是同一套 UI 的两个初始状态,不再各写一份 ——
// 改版前这两个地址加起来有四种形态(桌面/移动 × 索引/厅内),玩家每换一个入口就要重认一次路。
//
// ## 三条承重约定
//
// ① **换厅是真实路由跳转,不是前端状态。** 厅的地址是对外资产:首页楼层的「全部 N 款 ›」、
//    顶栏品类段、租户后台配的 Banner ctaHref 都指向 `/games/category/…`。做成前端 state,
//    这些链接就落不到正确的厅上。所以左树每一项都是 `<Link>`。
// ② **厅里不裁切 —— 玩家最终能看到这个厅的全部游戏。** 首页楼层是橱窗(每厅 12 款封顶),
//    厅里是货架。改版前厅内页那行是 `overflow:hidden` 直接裁掉的,超出屏幕的看不到也滑不到。
//    **2026-08-14 起「全量铺」改成「分页铺」**(千款目录下一次性下发 1.41MB):
//    首屏服务端直出一页,其余滚动自动续、并留「加载更多」按钮兜底。
//    约定本身没变 —— 判据是**玩家到得了全部**,不是「一次性都在 DOM 里」。
// ③ **分类由租户上架数据生成**(`buildCategoryList`,与顶栏品类条、首页楼层同源),
//    组件里不出现任何分类名;空厅不会进这张表,自然不出现。

// `ALL_HALL` 单源已搬到 `gameBrowseSpec.ts`(服务端页、接口、客户端都要用它),
// 这里重新导出以免既有的 import 点全要改。
export { ALL_HALL };

/** 停手多久才真正发请求。250ms ≈ 一次正常击键的间隔:再短会一个字母一次请求,再长玩家会觉得卡。 */
const SEARCH_DEBOUNCE_MS = 250;

// 厂商厅的 id 词汇(PROV_PREFIX / provHall)在 `@/app/games/providers` —— 服务端页面要用,
// 不能长在本文件里(本文件是 'use client',从服务端调它的函数导出会 500)。

/**
 * 厅 → 地址(换厅必须是路由跳转,见文件头约定①)。
 *
 * **2026-08-17 起只处理「全部」与玩法分类两种。** 原来还有一条拼厂商厅地址的分支,
 * 随「移动端不展示厂商分类」一起摘掉了 —— 没有任何地方再渲染厂商厅链接,
 * 留着它等于代码上仍然宣称有这个入口(守卫按「哪一行代码写出了这个地址」扫,会红)。
 * 哪天要把厂商入口加回来,这条分支得跟着回来,否则会拼成 `/games/category/prov:xxx`。
 */
function hallHref(id: string): string {
  if (id === ALL_HALL) return '/games';
  return `/games/category/${id}`;
}

export function HallBrowser({ halls, provHalls, first, active, chips = [], loggedIn }: {
  halls: HallDef[]; provHalls: HallDef[]; first: BrowseSlice<LobbyGame>; active: string; chips?: SubChip[]; loggedIn: boolean;
}) {
  // **输入框里此刻的字**与**真正拿去查的关键字**是两个 state,不是一个。
  // 合成一个的话每敲一下就是一次 `/api/games/browse` —— 打「百家乐」三个字发三次请求,
  // 而前两次的结果玩家一眼都看不到。防抖只压请求,**不压输入框的即时回显**
  // (输入框永远跟着手指走,否则打字会顿)。
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  // NFGG 手机原型把搜索收成标题行右侧的图标；点开后才占一整行。
  // 桌面端继续常驻输入框，避免手机换版波及既有桌面交互。
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  // 厅内二级筛选(2026-08-17 厂商×分类交叉):分类厅里切厂商、厂商厅里切分类。
  // 这是**厅内状态不是路由**(与「换厅必须真实路由跳转」不冲突 —— 厅地址是对外资产,
  // 厅内的一刀不是);换厅时必须清掉,否则上一厅选的厂商会悄悄带进新厅把列表筛空。
  const [sub, setSub] = useState('');
  useEffect(() => { setSub(''); }, [active]);
  // 电脑端搜索态小计行「全站结果 N 款」:由网格回报它已经拿到的 `total`,这里不另取数。
  const [pcTotal, setPcTotal] = useState<number | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQ(typed), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [typed]);

  useEffect(() => {
    // `lobby:search` 的监听**保留**(2026-08-16 用户拍板「底层不用动」)。2026-09-03 加回来的
    // 搜索入口就长在本组件里、直接改 state,所以这条事件**目前仍然零发射方** ——
    // 它是给「哪天要做一个全站级入口(比如顶栏)」留的口子:那时发这条事件即可,不必再改本组件。
    const onSearch = (e: Event) => {
      const kw = ((e as CustomEvent).detail as string) ?? '';
      setTyped(kw);
      setQ(kw); // 外部送进来的关键字不防抖 —— 它不是一个字一个字敲出来的
    };
    window.addEventListener('lobby:search', onSearch);
    return () => window.removeEventListener('lobby:search', onSearch);
  }, []);

  const query = q.trim();
  // **阈值取自 `SEARCH_MIN_LEN`,不许在这里写死 2** —— 取数层 `browseSlice` 用的就是它。
  // 两处各写一个数的形态:玩家打第一个字时界面进搜索态,而取数层按「关键字太短」退回按厅浏览,
  // 于是标题写着「搜索"百"」、底下铺的却是整个大厅 —— 而且零报错。
  const searching = query.length >= SEARCH_MIN_LEN;
  const typedLen = typed.trim().length;

  if (halls.length <= 1) {
    return <div className="glass rounded-3xl px-6 py-12 text-center text-sm" style={{ color: 'var(--au-sub)' }}>该平台暂未上架游戏,敬请期待</div>;
  }

  const current = [...halls, ...provHalls].find((h) => h.id === active) ?? halls[0];
  // 移动端左树**不列「全部游戏」**(2026-09-14 PO 定)。只在渲染处过滤,`halls` 本身不动 ——
  // 上面的空态判定与 `current` 回落都靠「全部」那一项;「全部」的入口是底部 Tab「游戏」→ `/games`。
  // 于是站在 `/games` 时左树没有高亮项,这是预期形态。
  const categoryHalls = halls.filter((h) => h.id !== ALL_HALL);

  // 搜索行:**搜索态与浏览态都要渲染它**。只在浏览态渲染的话,玩家一搜就没了输入框,
  // 既改不了关键字也退不出来 —— 那是「入口按状态归零」的另一种形态。
  // 宽度不写在这里,由下面两个「位置槽」各自决定。
  const searchRow = (
    <div>
      <div className="relative">
        <SearchOutlined
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm"
          style={{ color: 'var(--au-sub)' }}
        />
        <input
          type="search"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          className="au-input pl-9 pr-10"
          placeholder="搜索全部游戏"
          aria-label="搜索游戏"
          enterKeyHint="search"
        />
        {typedLen > 0 && (
          <button
            type="button"
            aria-label="清空搜索"
            className="au-icon-btn absolute right-1.5 top-1/2 -translate-y-1/2"
            // 清空要**两个 state 一起清**:只清 typed 的话,防抖那一拍过去之前
            // 底下还铺着上一次的搜索结果,看起来像"点了没反应"。
            onClick={() => { setTyped(''); setQ(''); }}
          >
            <CloseCircleOutlined />
          </button>
        )}
      </div>
      {/* 打了字但还不够长:说清楚还差几个字。不说的话玩家只会以为搜索坏了 ——
          取数层此时是按厅浏览(见 `browseSlice` 的短关键字回退),界面上什么都没发生。 */}
      {typedLen > 0 && typedLen < SEARCH_MIN_LEN && (
        <p className="mt-1.5 px-1 text-xs" style={{ color: 'var(--au-sub)' }}>
          再输入 {SEARCH_MIN_LEN - typedLen} 个字开始搜索
        </p>
      )}
    </div>
  );

  // ── 搜索框的**两个位置槽**(2026-09-03 用户定「web 端与二级分类同一行、右对齐」)──────
  //
  // 桌面并进那一行、移动端单独占一行,是因为**窄屏并排放不下**:二级胶囊在移动端是
  // 单行横滑(`.au-chiprow`),右边再切走 260px,胶囊就只剩一条缝。
  //
  // ⚠️ **两个槽都要在搜索态与浏览态各出现一次,共四处** —— 少任何一处都是某一种屏宽
  // 在某一个状态下丢掉搜索框,而另一种屏宽完全正常(本项目最爱漏的形态)。
  // 守卫按**屏宽形态拆开钉**,不合并成「至少有一处」(`test/gameHall.test.ts`)。
  const searchTop = mobileSearchOpen ? (
    <div className="nfgg-hall-search lg:hidden">
      <div className="min-w-0 flex-1">{searchRow}</div>
      <button type="button" className="nfgg-hall-search-cancel" onClick={() => { setTyped(''); setQ(''); setMobileSearchOpen(false); }}>
        取消
      </button>
    </div>
  ) : null;
  // 桌面那个槽(2026-09-23 起是电脑端原型的 `.search` 框,长在 `PcHallTop` 工具行右侧,见下方)。
  // 与手机那个输入框**绑同一对 state**(`typed` / `q`),只是长相不同 —— 口径只有一份。
  const searchInline = (
    <label className={`pc-search${typedLen > 0 ? ' has' : ''}`}>
      <PcSearchOutlined />
      <input
        type="search"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        placeholder="搜索全部游戏"
        aria-label="搜索游戏"
        autoComplete="off"
        enterKeyHint="search"
      />
      <button type="button" className="pc-clr" aria-label="清空搜索" onClick={() => { setTyped(''); setQ(''); }}>
        ✕
      </button>
    </label>
  );
  // 不够长时说还差几个字(与手机同一句,阈值同一个 `SEARCH_MIN_LEN`)—— 电脑端放在小计行左侧。
  const shortHint = typedLen > 0 && typedLen < SEARCH_MIN_LEN ? `再输入 ${SEARCH_MIN_LEN - typedLen} 个字开始搜索` : null;

  // 搜索是**全站搜**(2026-08-14 用户拍板,`browseSlice` 在 q 非空时忽略 hall):
  // 玩家站在真人厅里搜一款电子游戏也要搜得到,否则他的结论是「这个平台没有这款」。
  // 所以搜索态收起顶部厅条与厅内胶囊 —— 它们此刻都不参与判定,留着只会让人以为结果被它们筛过。
  if (searching) {
    return (
      <div className="space-y-3 pc-hall">
        {searchTop}
        {/* 电脑端:面包屑 + 搜索态厅头 + 工具行(搜索框位置与浏览态完全相同,清空时不跳) */}
        <PcHallTop
          current={current} chips={[]} sub="" setSub={setSub}
          search={{ query, total: pcTotal }} searchBox={searchInline} hint={shortHint}
        />
        {/* 搜索态没有胶囊行,标题这一行只剩手机那一份(电脑端的标题在上面的厅头里)。 */}
        <div className="nfgg-hall-heading flex items-center gap-3 lg:hidden">
          <h1 className="min-w-0 flex-1 font-extrabold">
            搜索“{query}”
            <span className="ml-2 text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>
              全站结果
            </span>
          </h1>
        </div>
        <PagedGameGrid q={query} emptyText="没有匹配的游戏,换个关键字试试" loggedIn={loggedIn} tileVariant="hall" onTotal={setPcTotal} />
      </div>
    );
  }

  // ── 顶部厅条:**只在移动端,且只列玩法分类**──────
  //  · 8-16 ① 先删两端;② 同日要求把**移动端**那半恢复(「方便用户快速切换选择游戏」);
  //  · 8-17 ③ 「移动端不展示游戏厂商的分类」—— 于是厂商区块从左树里去掉。
  // 现在的状态:
  //  · **手机**:顶部横向滑动图标条,**只有玩法分类**(电子 / 真人 / 棋牌 …);
  //  · **桌面**:不渲染(`.au-halls` 在 1024px 以上 `display:none`)—— 那边顶栏品类段
  //    就是换厅入口,再放一条左树是同一入口一屏两处。
  //
  // ⚠️ **连带后果,写在这里免得下一个人以为是漏了**:厂商厅(PP 电子 / 加密指数)
  // 此前的**唯一**入口就是这条左树,桌面顶栏品类段只列分类不列厂商。去掉之后
  // `/games/provider/*` **全站没有任何入口**,页面本身仍在(直接输地址还打得开,
  // 租户后台配的 Banner ctaHref 也仍能指过去)。要不要把这些页一起退役、
  // 还是另找地方放入口,是产品决定,不由本次改动替你定。`test/gameHall.test.ts` 钉住这个状态。
  //
  // `provHalls` **仍然要收**:下面 `current` 靠它认出「玩家现在正站在哪个厂商厅」,
  // 少了它厂商厅页的标题与计数会退回成 `halls[0]`(显示成别的厅,而且数是错的)。
  return (
    <div className="space-y-3 pc-hall">
      {searchTop}
      {/* 手机顶部横向厅条(NFGG 2026-09-21,原型「游戏厅」);桌面不渲染,换厅走顶栏品类段。
          **响应式差异全部封在 `.au-halls` 基元里**(globals.css),这里不写 `lg:hidden` ——
          组件类用工具类修饰能不能生成变体取决于构建配置,失败是静默的(桌面会悄悄退回成手机形态)。
          ⚠️ 列的是 `categoryHalls`(不含「全部游戏」那一项,2026-09-14 PO 定),**不是 `halls`** ——
          设计稿那一版列的是全量,会在手机厅条里多出一个「全部」而 PO 已经明确拿掉过它。
          「全部」的入口是底部 Tab「游戏」→ `/games`。 */}
      <nav aria-label="游戏分类" className="au-halls">
        {categoryHalls.map((h) => (
          <HallLink key={h.id} hall={h} active={h.id === active} />
        ))}
      </nav>

      <div className="min-w-0 space-y-3 pc-hall-body">
          {/* 电脑端(≥1024px):原型的面包屑 / 厅头横幅 / 工具行 / 小计行,整块 `hidden lg:block`。 */}
          <PcHallTop
            current={current} chips={chips} sub={sub} setSub={setSub}
            search={null} searchBox={searchInline} hint={shortHint}
          />
          <div className="nfgg-hall-heading lg:hidden">
            <h1>{current.label}</h1>
            {/* 「N 款」是**该厅全量计数**(服务端按同一个 inHall 算),不是本页条数 ——
                写成本页条数的话,玩家会看到「老虎机 60 款」而实际有 128 款。 */}
            <span className="nfgg-hall-count">{current.count.toLocaleString('en-US')} 款</span>
            {/* 手机把搜索收成标题行右侧一颗放大镜,点开才占一整行;桌面继续常驻输入框(`searchInline`)。 */}
            <button
              type="button"
              className="nfgg-hall-search-button lg:hidden"
              aria-label="搜索游戏"
              onClick={() => setMobileSearchOpen(true)}
            >
              <SearchOutlined />
            </button>
          </div>
          {/* 胶囊与搜索框**同一行**(2026-09-03 用户定):胶囊在左、搜索框右对齐。
              `items-start` 是承重的 —— 桌面胶囊多了会换行(`.au-chiprow` 自带),
              搜索框要留在第一行的右上角,不能被拉成整块高度。

              ⚠️ **整行的渲染条件不能照抄胶囊的**:胶囊只有 ≥2 个选项才渲染(单选项是纯噪声),
              而搜索框在**每个厅**都要有。照抄的话「测试分类」「原创」这种一个二级都没有的厅
              在桌面就**没有搜索框**,而别的厅正常 —— 典型的入口按状态归零。
              所以:有胶囊 → 两端都渲染这一行;没胶囊 → 只在桌面渲染(移动端此时行内是空的,
              渲染出来只会多一段空白)。 */}
          {/* 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop):电脑端的胶囊与搜索框搬进了 `PcHallTop` 的工具行
              (原型 `.tool`),这一行只剩手机那一半:有胶囊才渲染,电脑端一律 `lg:hidden`。
              「搜索框每个厅都要有」那条约定没变,只是换了落点 —— `PcHallTop` 的工具行不看胶囊数,恒渲染搜索框。 */}
          <div className={`items-start gap-3 ${chips.length >= 2 ? 'flex lg:hidden' : 'hidden'}`}>
            {/* 没有胶囊时留一个空的弹性块,搜索框才仍然靠右 */}
            {chips.length >= 2 ? (
              <div className="au-chiprow nfgg-hall-chips min-w-0 flex-1" role="tablist" aria-label="厅内筛选">
                <button type="button" className="au-seg" data-active={sub === ''} data-outline="true" onClick={() => setSub('')}>
                  全部 <span className="n font-mono">{current.count}</span>
                </button>
                {chips.map((c) => (
                  <button
                    key={c.id} type="button" className="au-seg" data-outline="true"
                    data-active={sub === c.id}
                    onClick={() => setSub(sub === c.id ? '' : c.id)}
                  >
                    {c.label} <span className="n font-mono">{c.count}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="min-w-0 flex-1" />
            )}
          </div>
          {sub.startsWith('prov:') && (() => {
            const provider = provHalls.find((hall) => hall.id === sub);
            return provider ? (
              <Link href={`/games/provider/${sub.slice('prov:'.length)}`} className="nfgg-hall-provider-link lg:hidden">
                查看 {provider.label} 的全部游戏 · <span>{provider.count.toLocaleString()}</span> 款
                <RightOutlined />
              </Link>
            ) : null;
          })()}
          {/* sub 变化时 PagedGameGrid 按 key 整份重置(它内部的时序闸处理竞态)。
              **`initial` 只在没切二级时才给**:搜索完清空关键字会让本分支重新挂载,
              而 `PagedGameGrid` 对首次挂载的 `initial` 是直接采信、不再请求的 ——
              带着二级筛选把整厅那一页塞进去,胶囊亮着 JILI 而列表是全厅,且零报错。 */}
          <PagedGameGrid hall={active} sub={sub} initial={sub ? null : first} emptyText="该分类暂无游戏" loggedIn={loggedIn} tileVariant="hall" />
      </div>
    </div>
  );
}

/**
 * 厅条的一项:**上图标、下分类名,不带游戏数**(2026-09-20 PO 定,与首页分类瓷砖同一套图标)。
 * 勘误(2026-09-21 NFGG):原来是左侧竖排,现在是**顶部横滑**;内容一个字没变。
 * 该厅的款数写在标题旁(「N 款」),厅条里不重复。形态封在 `.au-hall` 基元里。
 */
function HallLink({ hall, active }: { hall: HallDef; active: boolean }) {
  // 分类名里若带 emoji 前缀(`labelEmoji` 认出来的),显示时剥掉 —— 图标已经由 `FloorIcon` 画了,留着 emoji 就是两个图标。
  const text = hall.emoji ? hall.label.slice(hall.emoji.length).trim() || hall.label : hall.label;
  const href = hallHref(hall.id);
  const touchNavigation = useTouchSafeNavigation(href);
  // ⚠️ 胶囊上**不许写 `w-full`**:竖条时代它让每一项铺满 66px 的窄列,改成横滑之后同一个类会把
  // 每颗胶囊撑成整个屏宽(实机 390 上每颗 366px,一屏只看得见一个厅)。尺寸全由 `.au-hall` 基元给。
  // 图标大小同理交给 `.au-hall-ic`,不在这里用 `text-xl` 覆盖。
  return (
    <Link {...touchNavigation} href={href} aria-current={active ? 'page' : undefined} data-active={active} className="au-hall">
      <span className="au-hall-ic"><FloorIcon iconKey={hall.iconKey} /></span>
      <span className="au-hall-tx" title={text}>{text}</span>
    </Link>
  );
}

/**
 * 电脑端(≥1024px)厅页上半截:面包屑 · 厅头横幅 · 工具行(胶囊 + 搜索 + 排序)· 小计行。
 * 原型 `NFGG-PC-游戏厅.html`(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 2 条)。整块 `hidden lg:block`,手机不渲染。
 *
 * 数据一律取自本组件已有的 state / props,**不另取数**:
 *  · 六个原型内置分类的横幅文案与统计按 PC 原型静态展示(当前为 demo);其他分类沿用实时标签与目录数。
 *    原型宣传数据只属于展示,不得接到费率、赔率或游戏结算。
 *  · 胶囊与手机那排是同一个 `setSub`(厅内二级筛选,不是导航 —— 与顶栏品类不重复,见 `gameHall` 守卫)。
 *  · 排序下拉(热度 / 最新 / A–Z)系统还没有 → 照原型画,点击走「正在接入」;列表仍是服务端给的顺序,所以按钮写「默认排序」,不冒称按热度。
 */
function PcHallTop({ current, chips, sub, setSub, search, searchBox, hint }: {
  current: HallDef;
  chips: SubChip[];
  sub: string;
  setSub: (id: string) => void;
  /** 非空 = 搜索态(全站搜,胶囊收起)。`total` 由网格回报,拿到之前是 null。 */
  search: { query: string; total: number | null } | null;
  searchBox: ReactNode;
  hint: string | null;
}) {
  const vendorCount = chips.filter((c) => c.id.startsWith(PROV_PREFIX)).length;
  const subChip = chips.find((c) => c.id === sub) ?? null;
  const isProvider = current.kind === 'provider';
  const face = current.iconKey ? PC_HALL_FACE[current.iconKey] : undefined;
  const prototype = current.kind === 'category' ? PC_HALL_PROTOTYPE[current.iconKey ?? current.id] : undefined;
  const hallTitle = prototype?.title ?? current.label;
  const hallCrumb = prototype?.crumb ?? current.label;
  const kicker = search ? 'SEARCH' : prototype?.kicker ?? (current.id === ALL_HALL ? 'ALL GAMES' : isProvider ? 'PROVIDER' : face?.kicker ?? 'GAMES');
  const leaf = search ? `搜索「${search.query}」` : subChip?.label ?? null;
  const shown = subChip ? subChip.count : current.count;
  return (
    <div className="hidden lg:block">
      <nav className="pc-crumb" aria-label="面包屑">
        <Link href="/">首页</Link><i>›</i>
        {leaf ? <Link href={hallHref(current.id)}>{hallCrumb}</Link> : <b>{hallCrumb}</b>}
        {leaf && <><i>›</i><b>{leaf}</b></>}
      </nav>

      <div className={`pc-hall-head${search ? ' is-search' : ''}`}>
        <div className={`pc-hg${isProvider && !search ? ' v' : ''}`} aria-hidden>
          {search ? '🔍' : isProvider ? vendorMark(current.label) : prototype?.glyph ?? face?.glyph ?? current.emoji ?? '🎮'}
        </div>
        <div className="pc-ht">
          <span className="pc-kicker">{kicker}</span>
          <h1>
            <span>{search ? `搜索「${search.query}」` : hallTitle}</span>
            {search && <small>全站结果</small>}
          </h1>
          {prototype && !search && <p>{prototype.description}</p>}
          {search && <p>匹配游戏名与游戏代码,不受当前所在厅限制;清空关键字回到 {current.label}。</p>}
        </div>
        {!search && (
          <div className="pc-hm">
            {prototype ? (
              <>
                {prototype.metrics.map(([value, label]) => <div key={`${value}-${label}`}><b>{value}</b><small>{label}</small></div>)}
              </>
            ) : (
              <>
                <div><b>{current.count.toLocaleString('en-US')}</b><small>款游戏</small></div>
                {vendorCount > 0 && <div><b>{vendorCount}</b><small>厂商</small></div>}
              </>
            )}
          </div>
        )}
      </div>

      <div className="pc-tool">
        {/* 胶囊与手机同一条规矩:只有 ≥2 个选项才渲染(单选项是纯噪声);搜索态收起(搜索是全站搜,胶囊不参与判定) */}
        <div className="pc-chips" role={!search && chips.length >= 2 ? 'tablist' : undefined} aria-label={!search && chips.length >= 2 ? '厅内筛选' : undefined}>
          {!search && chips.length >= 2 && (
            <>
              <button type="button" className={`pc-hchip${sub === '' ? ' on' : ''}`} onClick={() => setSub('')}>
                全部<span className="pc-n">{current.count}</span>
              </button>
              {chips.map((c) => (
                <button key={c.id} type="button" className={`pc-hchip${sub === c.id ? ' on' : ''}`} onClick={() => setSub(sub === c.id ? '' : c.id)}>
                  {c.id.startsWith(PROV_PREFIX) && <span className="pc-hvm" aria-hidden>{vendorMark(c.label)}</span>}
                  {c.label}<span className="pc-n">{c.count}</span>
                </button>
              ))}
            </>
          )}
        </div>
        {/* 搜索框**不看胶囊数**,每个厅、搜索态与浏览态都在这里(守卫钉着) */}
        <div className="pc-tool-r">
          {searchBox}
          <div className="pc-hsort">
            <button type="button" onClick={() => openComingSoon({ feature: '游戏排序', description: '按热度 / 最新上架 / 名称 A–Z 排序正在接入,目前按平台默认顺序展示。' })}>
              默认排序
            </button>
          </div>
        </div>
      </div>

      <div className="pc-sub">
        <span>
          {hint ?? (search
            ? <>搜索 <span className="pc-kw">「{search.query}」</span> · 全站结果 <b>{search.total === null ? '…' : search.total.toLocaleString('en-US')}</b> 款</>
            : <>{current.label}{subChip ? ` · ${subChip.label}` : ''} · 共 <b>{shown.toLocaleString('en-US')}</b> 款</>)}
        </span>
        <span>排序:默认</span>
      </div>
    </div>
  );
}

/**
 * 电脑端厅头的大字形与英文小标(原型 `CATS[*].g` / `.k`,PO 2026-09-23:电脑端小图标照原型用 emoji)。
 * 按内置分类的**稳定键**(`iconKey`,与 `FloorIcon` 同一套键)查,不认分类名;运营自建的分类没有键,
 * 落到服务端给的 `emoji`,再不行用 🎮。原型里没画到的两个内置厅(彩票 / 加密指数)按同一写法补。
 */
const PC_HALL_FACE: Record<string, { glyph: string; kicker: string }> = {
  live: { glyph: '🃏', kicker: 'LIVE CASINO' },
  egame: { glyph: '🎰', kicker: 'SLOTS' },
  sports: { glyph: '⚽', kicker: 'SPORTS' },
  boardcard: { glyph: '🀄', kicker: 'CARD GAMES' },
  fishing: { glyph: '🐟', kicker: 'FISHING' },
  inhouse: { glyph: 'FGG', kicker: 'FGG ORIGINALS' },
  lottery: { glyph: '🎱', kicker: 'LOTTERY' },
  cryptoindex: { glyph: '📈', kicker: 'CRYPTO INDEX' },
};

/** 厂商小方标(原型 `.vm` / 厂商厅 `.hg.v`):取厂牌名前两个字母数字,由数据推出,不写死任何厂商。 */
function vendorMark(label: string): string {
  const alnum = label.replace(/[^A-Za-z0-9]/g, '');
  return (alnum || label).slice(0, 2).toUpperCase();
}
