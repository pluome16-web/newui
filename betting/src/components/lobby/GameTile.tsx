'use client';
import type React from 'react';
import Link from 'next/link';
import { CaretRightOutlined, PcHeartOutlined } from '@/components/ui/icons';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import type { LobbyGame } from './LobbySections';
import { openAuth } from '@/components/AuthModal';
import { providerLabel } from '@/app/games/providers';

// 游戏卡 —— **全站统一基元**。从 `LobbySections` 拆出来是为了打断循环引用
// (2026-08-14):分页网格 `PagedGameGrid` 要用这张卡,而 `LobbySections` 又要用分页网格。
// 类型 `LobbyGame` 仍留在 `LobbySections`(`import type` 编译期擦除,不构成运行时循环)。

// 游戏封面渐变:按 code 稳定散列取色,昼夜共用(封面是内容,不随模式变)。
const GRADS: [string, string][] = [
  ['#7C3AED', '#2B1550'], ['#0EA5E9', '#082F49'], ['#E0399B', '#4C0A33'],
  ['#10B981', '#064E3B'], ['#F59E0B', '#7C2D12'], ['#FF5B9A', '#5B1030'],
  ['#5B8CFF', '#101B4D'], ['#9A7BFF', '#2D1A63'], ['#2DD4BF', '#0A3D38'],
  ['#F7971E', '#7A2410'],
];
export function gameGrad(code: string): [string, string] {
  let h = 0;
  for (let i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) >>> 0;
  return GRADS[h % GRADS.length];
}

// 导出供游戏索引页(/games)等复用 —— 游戏卡是全站统一基元。
//
// **`loggedIn` 是必需参数,不是可选**(2026-09-15):未登录点游戏卡此前是纯 `<Link>`
// 直接整页跳转,靠游戏详情页/三方启动页服务端各自 `redirect('/login')` 兜底 ——
// 结果上确实会弹出登录框,但代价是两次服务端 302 + 一次整页刷新,玩家会先看到 URL
// 跳到 `/games/launch/xxx` 再跳回首页,原来所在的大厅/分类/搜索结果也跟着丢了。
// 改成未登录时不跳转、直接 `openAuth('login')`(与钱包 Tab、通用登录按钮同一套机制)。
// 做成必需参数是故意的:可选的话,漏传的调用点会静默退回"允许未登录直接跳转"这条
// 已知有问题的路径,而不是编译报错。
export function GameTile({ g, badge, accent, loggedIn, variant = 'default' }: {
  g: LobbyGame;
  badge?: string;
  accent?: boolean;
  loggedIn: boolean;
  /**
   * `hall` = 游戏厅那一档(NFGG 2026-09-21 设计稿「游戏厅」):封面收成近正方形、
   * 游戏名与厂商名移到封面**外面**两行。**两端都用**(2026-09-22 PO 当面定)。
   *
   * ⚠️ 勘误:这一档一度被锁在 `<1024px`,因为 2026-09-20 晚 PO 看过「名字条挪到图下面」判「更乱了」、
   * 拍板恢复 3:3.6 + object-cover。我交底后 PO 答复「不要保留,一切按照昨天和今天新的来」——
   * 那条旧决定作废,桌面跟着换。设计稿这一版不会犯当晚被否的毛病:封面框是**定比例 + object-cover**
   * (所有卡等高),而当晚被否的是 object-contain(不同厂商图比例不一 → 留白与卡高忽高忽低)。
   *
   * `default` 档(首页楼层 / 搜索)**没有变**:仍是 3:3.6 + 名字条压在图上。
   */
  variant?: 'default' | 'hall';
}) {
  const [from, to] = gameGrad(g.code);
  const masked = !!g.maskLabel;
  // ── 遮罩卡(2026-08-28 用户拍板)────────────────────────────────────────
  // 维护中 / 疑似退市的游戏**留在货架上但点不进去**:整卡消失会让玩家以为
  // 「这个站的游戏在变少」,而遮罩把原因说了出来。
  //
  // **换成 `div` 而不是给 `Link` 加 `pointer-events:none`**:后者只挡鼠标,
  // 键盘 Tab 仍能聚焦并回车进入,而那条路径没人会去点开看(实测这类「视觉上禁用」
  // 的坑在本仓库的后台页已经吃过一次)。这里直接不渲染链接,从根上没有可达的入口。
  //
  // 未登录且未遮罩:同理换成 `button`(不给 `href`,不是靠 `preventDefault` 挡)——
  // 键盘 Tab + 回车一样要落在"弹登录框"上,不能落在一个会整页跳转的链接上。
  const Shell: React.ElementType = masked ? 'div' : g.prototypeDemo ? 'a' : loggedIn ? Link : 'button';
  const shellProps = masked
    ? { 'aria-disabled': true as const, title: g.maskLabel ?? undefined }
    : loggedIn || g.prototypeDemo
      ? { href: g.href }
      : { type: 'button' as const, onClick: () => openAuth('login') };
  // `.au-tile` 只重置了 display/overflow/圆角,没管 `<button>` 的浏览器默认外观(边框/内边距/
  // 字体) —— `Link`/`div` 不受影响,但换成 `button` 就会露出一圈原生按钮边框,所以这里补上。
  const resetCls = masked || loggedIn ? '' : ' appearance-none border-0 bg-transparent p-0 font-sans text-left';
  return (
    <Shell {...shellProps} className={`au-tile group${variant === 'hall' ? ' au-tile-hall' : ' aspect-[3/3.6]'}${resetCls}`} style={{ ['--tile-grad' as string]: `linear-gradient(160deg, ${from}, ${to})` }}>
      {/* ⚠️ **卡片比例 3:3.6 + 封面图 `object-cover` 不要再动**(2026-09-20 晚 PO 定):当晚试过两次「让图显示得更完整」——
          先改成正方形卡、再改成「9:8 图区 + object-contain + 名字条在图下面」,PO 看了都判「更乱了」(不同厂商的图比例不一,
          留白 / 卡高忽高忽低),**恢复最开始的比例**。PO 只要求调整**游戏名的展示样式**(见下面的名字条)。
          这一条**仍然管着桌面**;`hall` 档只改手机,见下面 `variant` 的说明。 */}
      {/* 封面盒。`default` 档它是 `display:contents`(不生成盒子,所以**不是**包含块)——
          下面那些 `absolute` 照旧落在 `.au-tile` 上,与改造前逐像素相同。
          `hall` 档它是真盒子(定比例 + overflow),封面与播放三角收在它里面,
          名字与厂商名才排得到封面**外面**。渐变也跟着搬进来(`--tile-grad`),
          否则封面外那两行文字会顶着一块渐变底。 */}
      <span className="au-tile-cover">
      {badge && (
        <span className="au-tbadge" style={accent ? { background: 'linear-gradient(135deg,var(--au-acc-from),var(--au-acc-to))', color: 'var(--au-onacc)', borderColor: 'transparent' } : undefined}>
          {badge}
        </span>
      )}
      {g.imageUrl ? (
        <img
          src={g.imageUrl}
          alt=""
          aria-hidden
          className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-110"
        />
      ) : (
        <span aria-hidden className="absolute inset-0 flex items-center justify-center pb-8 text-4xl transition-transform duration-300 group-hover:scale-110">{g.emoji}</span>
      )}
      {/* 遮罩:盖住整张卡面,写明原因。**盖在播放按钮之上** —— 留着那个三角
          会让玩家一直去点一个不会响应的东西。 */}
      {masked ? (
        <span
          className="absolute inset-0 z-10 flex items-center justify-center"
          style={{ background: 'rgba(0,0,0,.62)', backdropFilter: 'blur(1.5px)' }}
        >
          <span className="rounded-pill px-3 py-1 text-sm font-extrabold text-white" style={{ background: 'rgba(255,255,255,.16)', border: '1px solid rgba(255,255,255,.28)' }}>
            {g.maskLabel}
          </span>
        </span>
      ) : (
        <span className="au-tplay"><span className="au-tplay-btn"><CaretRightOutlined /></span></span>
      )}
      </span>
      {/* 名字条(2026-09-20 晚 PO 定):**半透明白底、贴卡片底边、左右也贴边(无间隙)**,只有游戏名一行 ——
          原来名字下面那行小字(三方卡写厂牌名 / 自研卡写说明 / 首页楼层写「2 小时前」)与左上角的厂商标识都已删除。
          文字色写死深灰蓝(`.au-tlab` 里,白底在昼夜两模式都成立,不读随昼夜翻转的 `--au-ink`),字重 600(PO 2026-09-20 晚:原来 800 + 近黑太粗太黑)。 */}
      {/* `hall` 档把名字与厂商名放到封面**外面**(设计稿「游戏厅」);
          `au-tlab` 那条压在图上的名字条此时由 CSS 隐藏。`default` 档不受影响。 */}
      <span className="au-tlab">
        <b className="block truncate text-sm font-semibold">{g.name}</b>
      </span>
      {variant === 'hall' && (
        <span className="au-tile-hall-meta" aria-hidden>
          <b>{g.name}</b>
          {/* 三方游戏写厂牌名(租户改过名就用改过的),自研写「本站自研」——
              与卡片左上角那个已被 PO 删掉的厂商角标**不是一回事**:那是压在图上的标签,这是图下面的副标题。 */}
          <span>{g.kind === 'provider' ? (g.vendorName || providerLabel(g.provider)) : '本站自研'}</span>
        </span>
      )}
    </Shell>
  );
}


// ── 电脑端渐变占位：缺官方及已上传封面时沿用原型的渐变 + emoji ────────────
// 两张表逐字搬自原型 `_build/build_hall.py`:`hue()` 的十个色相 · `KG` 关键字表 · `GLY` 字形池(按原型分组顺序拼成一池)。
// 原型按分类取字形池,而这里拿不到稳定的分类键(`categoryId` 是租户数据的 cuid,不许按分类名写死),
// 所以关键字没命中时从整池里按 code 散列取 —— 同一款游戏每次一样。手机卡不走这里。
const PC_HUES = [210, 265, 160, 330, 30, 190, 120, 280, 350, 45];
const PC_KG: [string, string][] = [['百家乐','🃏'],['龙虎','🐉'],['轮盘','🎡'],['骰宝','🎲'],['21点','♠️'],['牛牛','🐂'],['炸金花','🔥'],['麻将','🀄'],['麻雀','🀄'],['捕鱼','🐟'],['足球','⚽'],['篮球','🏀'],['网球','🎾'],['电竞','🎮'],['棒球','⚾'],['排球','🏐'],['冰球','🏒'],['斯诺克','🎱'],['羽毛球','🏸'],['格斗','🥊'],['色碟','🥣'],['番摊','🥢'],['鱼虾蟹','🦀'],['德州','🂡'],['斗地主','🎴'],['三公','🎴'],['二八杠','🀫'],['跑得快','🏃'],['十三水','🌊'],['财神','🧧'],['龙','🐲'],['猫','🐱'],['喵','🐱'],['女王','👑'],['宝石','💎'],['黄金','🏺'],['火','🔥'],['双囍','🧧'],['象','🐘'],['美杜莎','🐍'],['忍者','🥷'],['鸡','🐓'],['麒麟','🦄'],['鹰','🦅'],['甜蜜','🍬'],['狼','🐺'],['奥林匹斯','⚡'],['星光','⭐'],['水牛','🐃'],['野牛','🐃'],['鸟','🐦'],['狮','🦁'],['777','7️⃣'],['水果','🍒'],['农场','🚜'],['赛马','🐎'],['钻石','💎'],['跳','🦘'],['五福','🧧'],['武圣','⚔️'],['宙斯','⚡'],['海盗','🏴‍☠️'],['福星','🍀'],['哈希','🔐'],['转盘','🎡'],['秒开','⏱'],['Crash','🚀'],['Mines','💣'],['Plinko','🔵'],['Dice','🎲'],['Limbo','🌌'],['Keno','🎱'],['Hilo','📈'],['7 up','🎲'],['32 张','🃏'],['三张','🃏'],['押庄','🐉'],['血战','🀄'],['海王','🔱'],['龙宫','🏯'],['美人鱼','🧜'],['深海','🌊'],['星际','🚀'],['阳光','☀️'],['鲨','🦈']];
const PC_GLY: string[] = [
  '🃏','🎡','🐉','🎲','♠️','⚡','🌀','🂡','🀄','🥢',
  '🀄','👑','🐱','🏺','🎆','🧧','💎','🔥','🐘','🐍','🥷','🐓','🎋','🦄','🐈','🦅','🍬','🐺','💠','⭐','🐂','🤠','🦁','🐃','🐦','🐎','🚜','🐲','🦘','🧙','⚔️','🏴‍☠️','🍀',
  '⚽','🏀','🎾','🎮','⚾','🏐','🏒','🎱','🏸','🥊',
  '🎴','🂱','🏃','🦐','🎯','7️⃣',
  '🐟','🐠','🐡','🦈','🐙','🦑','🐬','🐳','🦀','🐚','🦞','🐋','🐢','🎣','🌊','🪸','🐊','🧜','☀️','🚀',
  '🔐','⚖️','⏱','💣','🔵','🌌','📈',
];
function codeHash(code: string): number {
  let h = 0;
  for (let i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) >>> 0;
  return h;
}
/**
 * 电脑端封面的「色相 + emoji」:色相按 code 散列取。emoji:自研游戏用它自己定义里的那个(与自研游戏页头同一个);
 * 三方游戏先按原型关键字表认游戏名,认不出按 code 散列取。
 */
export function pcArtOf(g: Pick<LobbyGame, 'code' | 'name'> & { inhouseEmoji?: string }): { hue: string; glyph: string } {
  const h = codeHash(g.code);
  const lower = g.name.toLowerCase();
  const hit = PC_KG.find(([k]) => lower.includes(k.toLowerCase()));
  return { hue: `hsl(${PC_HUES[h % PC_HUES.length]} 80% 55%)`, glyph: g.inhouseEmoji || (hit ? hit[1] : PC_GLY[(h >>> 4) % PC_GLY.length]) };
}
/** 电脑端游戏头图标方块里的那个 emoji(原型 `.ghead .gm`)—— 与这款游戏在游戏厅卡片上的封面是同一个。服务端页面也能直接渲染它。 */
export function PcGameGlyph({ code, name }: { code: string; name: string }) {
  return <>{pcArtOf({ code, name }).glyph}</>;
}

/**
 * **电脑端游戏厅卡片**(≥1024px,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 2 条;原型 `NFGG-PC-游戏厅.html` 的 `.gcard`)。
 * 只由 `PagedGameGrid` 的 `hidden lg:grid` 分支渲染 —— 手机永远看不到它,手机那张 `GameTile variant="hall"` 一个字没动。
 *
 * 为什么长在本文件而不是另起一个文件:**「维护中」遮罩文字全站只许一个文件画**(`test/gameHall.test.ts`,
 * 改字号时不会只改到一处);点击行为(已登录 = 链接 / 未登录 = 弹登录框 / 遮罩 = 不可点)也与 `GameTile` 同一套,
 * 放在一起才不会两边漂。
 *
 * 原型里有、系统里没有的:收藏心 → 点击走「正在接入」(不存、不建单);HOT / NEW 角标、「火爆 / 热门」热度字 → 没有数据,不画。
 * 封面优先用本站镜像的官方图片，缺图用运营上传图，再缺图用原型渐变占位。
 */
export function PcGameCard({ g, loggedIn }: { g: LobbyGame; loggedIn: boolean }) {
  const art = pcArtOf({ code: g.code, name: g.name, inhouseEmoji: g.kind === 'inhouse' ? g.emoji : undefined });
  const masked = !!g.maskLabel;
  const Shell: React.ElementType = masked ? 'div' : g.prototypeDemo ? 'a' : loggedIn ? Link : 'button';
  const shellProps = masked
    ? { 'aria-disabled': true as const, title: g.maskLabel ?? undefined }
    : loggedIn || g.prototypeDemo
      ? { href: g.href }
      : { type: 'button' as const, onClick: () => openAuth('login') };
  return (
    <Shell {...shellProps} className={`pc-hgcard${masked ? ' dis' : ''}`} style={{ ['--pc-hue' as string]: g.prototypeHue ?? art.hue }}>
      <span className="pc-hgcover">
        <span aria-hidden className="pc-art">{art.glyph}</span>
        {g.pcImageUrl && <img src={g.pcImageUrl} alt="" aria-hidden className="pc-cover-photo" onError={(e) => { e.currentTarget.hidden = true; }} />}
        {g.prototypeBadge && <span className={`pc-hgbadge ${g.prototypeBadge}`}>{g.prototypeBadge === 'hot' ? '🔥 HOT' : 'NEW'}</span>}
        {masked
          ? <span className="pc-maint">{g.maskLabel}</span>
          : <span className="pc-play" aria-hidden><b>进入游戏</b></span>}
        {/* 收藏:外层可能是 <a> 或 <button>,这里不能再嵌 <button>(按钮套按钮会被浏览器拆开 → 水合失败),所以是带 role 的 span。 */}
        <span
          role="button"
          tabIndex={0}
          aria-label="收藏"
          className="pc-fav"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); openComingSoon('收藏游戏'); }}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openComingSoon('收藏游戏'); } }}
        >
          <PcHeartOutlined />
        </span>
      </span>
      <span className="pc-hgbody">
        <b className="pc-h4"><span>{g.name}</span></b>
        {/* 副标题与手机游戏厅卡同一个口径:三方写厂牌名,自研写「本站自研」 */}
        <span className="pc-gv"><em>{g.prototypeDemo ? 'FGG 自研' : g.kind === 'provider' ? (g.vendorName || providerLabel(g.provider)) : '本站自研'}</em>{g.prototypeHeat && <>· {g.prototypeHeat}</>}</span>
      </span>
    </Shell>
  );
}
