# /v2 页面写法说明(T02)

> 给页面单 P1–P4:「一个设计稿视图怎么变成一个 /v2 页面」。样板是底栏 `src/components/v2/common/Dock.tsx`(§6)。
> 对照取数看同目录 `data-map.md`;设计稿模板原文看 `templates/view-<名>.html`(**参考,不上线**,演示项已删)。
> D-660:`src/components/v2/` 公共件与 `src/lib/v2/` 只由 T02 写。页面单只写 `src/app/v2/<页>/` 与 `src/components/v2/pages/<页>/`;
> 要改公共件就**停下回报**,由补丁单串行做。

## 0. 外壳已经替你做了什么

`src/app/v2/layout.tsx` 开关闸之后用 `V2Shell` 包住每一页:

```
.w2[data-w2-wide]                 作用域根(样式全在它之下)
└ main#app(.pc-app)               手机框 / 宽屏画布
  ├ #pc > PcFrame                 宽屏骨架:侧栏 .pc-side + 顶栏 .pc-head + 正文挂载点 .pc-body
  ├ #scroller > #stage            ← 你的页面(手机画面)在这里
  ├ #dock > Dock                  手机底栏
  ├ #auth-layer · #panel · #toast 浮层(V2SurfacesProvider 管)
```

- **宽屏判定**:只按宽度(≥1024px,`src/lib/v2/wide.ts`),浏览器里监听 change,拉宽拉窄只换类名、不重挂页面;
  服务端直出与水合首帧由 `shell.css` 的「没有 JS 判定时」媒体查询兜外观。页面**不许**自己读 `innerWidth` / `matchMedia` 分岔。
- **会话**:布局在服务端取一次(用户名 + 余额,只认本域名租户),经 `useV2Surfaces().member` 给到客户端组件。登录 / 退出后要 `router.refresh()` 让布局重取。
- 每个 `layout.tsx` / `page.tsx` **第一句** `await requirePlayerUiV2()`(`test/playerUiV2Config.test.ts` 逐个文件钉)。

## 1. 模板 → TSX

1. 从 `templates/view-<名>.html` 拷结构。**类名原样保留**(`f123`、`bottom-nav`、`promo-banner` …,样式在 `w2.css` 里按类名生效);
   `data-n` / `data-name`(Figma 编号)可以删;`class` → `className`,`style="…"` → 对象,自闭合标签补 `/`。
2. **素材**:`/v2/assets/<文件名>`(模板里已改好)。缺素材 → 停下报(`public/v2/` 由 T01b 的脚本生成,页面单不加)。
3. **演示文字与演示账号一律不搬**:「演示 / 示例」字样、写死的用户名 / 余额 / VIP / 盈亏 / 邀请码 / 二维码(design-diff §3 F1–F14;模板里已换成 `{花括号}`)。
   页面标题不叫「交互演示」。
4. **金额**:来自 lib / 接口的最小单位或展示串,一律走 `src/lib/money.ts`(`formatUsd` / `formatUsdCents` / `fromMinorUnits`),不许 `parseFloat`、不许自己拼 `$` / `¥`。
5. **首渲染不取浏览器值**(`Date.now()` / `Math.random()` / `localStorage` / `matchMedia`):初值给确定值,真值在 `useEffect` 里补(`test/hydrationSafety.test.ts`)。
6. 字号:设计稿按 750 宽写、整页 `zoom:var(--s)`(375 宽 = 0.5),**渲染后**不许小于 12px;新增文字照设计稿同类元素的类名,不要自造小字。
7. 宽屏版:设计稿的 PC 画面是演示脚本拼出来的(`pcHome()` / `pcLobby()` / `pcProfile()` / `pcOffers()`,在 `design-source/pc-h5.html` 演示脚本里),
   没有模板。页面把 PC 那棵树放进 `<V2Wide>…</V2Wide>`,它会渲染进外壳的 `.pc-body`(侧栏、顶栏是外壳的,页面不画)。
8. **旧站样式撞名**:根布局无条件引入旧电脑端样式(`src/styles/pc/*.css`,≥1024px),其中不带祖先的裸类名会落进 `.w2`(实例:旧游戏页 `.pc-side` 把宽屏侧栏撑到 300px、涂黑、压住 logo,T02 已在 `shell.css` 护栏拨回)。撞名清单由 `test/v2Engine.test.ts`「旧站撞名」钉住:`.pc-empty`、`.pc-footer` 已撞但还没护栏 —— 页面要用它们,先在 `shell.css` 补 `.w2 .x{…}` 把旧属性拨回、再把类名从 `OLD_CSS_PENDING` 挪到 `OLD_CSS_GUARDED`;宽屏实机拿设计稿原件(`file://`、外部请求一律 abort)同尺寸比计算样式。
9. **页面自补的样式要命中页面自己的结构**(T08a):设计稿里没有的元素(空态 / 错误态那句话)借用同类元素的类名时,它在你 TSX 里的**父级**往往和设计稿不同,
   按设计稿结构写的 `父>子` 选择器就一条都不命中,元素落回原类在设计稿里的样式(实例:首页「暂无近期获奖」挂在卡片行 `.f44` 下,`.w2 .awards .f46>.f48` 不命中 → 375 下 8px 一字一行竖排)。
   写这类规则时同时加一条渲染守卫:渲染那个状态,断言那句话的实际父级正是选择器要求的那个(样板 `test/v2Home.test.ts`「近期获奖空态:那句话的样式选择器命中实际 DOM 结构」)。

## 2. `data-action` 怎么接

模板里的 `data-action="…"` **原样保留**,点击由外壳统一分派(`V2SurfacesProvider` 在 `#app` 上委托监听,`role="button"` 的非 button 元素也接 Enter / 空格):

| 动作 | 谁处理 | 行为 |
|---|---|---|
| `info/<名称>`(18 种,`src/lib/v2/comingSoon.ts`) | 外壳,**页面不能覆盖** | 弹层:标题 = 名称,正文「暂未开放」,按钮「知道了」 |
| `deposit` / `wallet-deposit` | 外壳 | 已登录:同上,标题「充值」(第二批才做,PRD §3.1);**访客**:与 `account` 同口径,直接跳 `/v2/login?next=<当前页>`,登录后回原处(X9 #20 · D-706,`common/shellActions.ts` 的 `v2GuestDepositHref`,在分派第一步判)。公共分派 `src/lib/v2/actions.ts` 里原先访客弹「请先登录」那一支已删(X13 · D-712,§7 Q11 二 2-1),访客充值口径只此一份 |
| `home` · `offers` · `login` · `register` · `games/<类>` | 外壳 | 跳 `/v2`、`/v2/offers`、`/v2/login`、`/v2/register`、`/v2/games/<类>` |
| `account` | 外壳 | 已登录 `/v2/me`;未登录 `/v2/login?next=%2Fv2%2Fme` |
| `panel-close` | 外壳 | 关弹层(点遮罩、Esc 同效) |
| `balance`(眼睛「隐藏余额」) | **「我的」页**注册,切的是**外壳**那一份 `useV2Surfaces().balanceHidden`(X9 #27 · D-706) | 同屏所有玩家自己的金额(宽屏顶栏余额、钱包余额、实际盈亏、首页用户卡余额)一起藏 / 一起显,显示一律经 `v2MaskMoney`(`common/shellActions.ts`,遮挡的点只此一份);不持久化,离开「我的」页 / 刷新即恢复显示。新页面要画玩家余额:读 `balanceHidden` 并过 `v2MaskMoney`,不许直接画 `member.balance` |
| `share`(分享好友) | 外壳,**页面不能覆盖**(T09b) | 复制 `location.origin + '/v2'`,提示「已复制本站地址…」;侧栏与「我的」页同一份(`common/shellActions.ts` 的 `v2Share`) |
| `award/<游戏码>`(首页近期获奖卡) | **首页**注册(`HomePage`,X13 · D-712 6②B) | 直接进那款游戏,规则与大厅点游戏卡相同:已登录整页跳、访客 `router.push`;地址只有 `awards.ts` 的 `v2AwardHref` 一份,内部就是大厅的 `v2PlayLoginHref`(访客登录后回大厅 `?play=` 由服务端查本租户目录进游戏;已登录经登录页直接回 next,同一条路)。获奖块本身**有数据才画**:取数前 / 空列表 / 取失败两端整块不画、标题也不画(6①B,D-706 #7 横幅先例) |
| `search`(没有页面接时) | 外壳兜底(T09b) | 进 `/v2/games/slots?search=1`,大厅挂载时自动开搜索面板并摘掉参数;大厅里由大厅自己接、就地开 |
| 其余(大厅里的 `search`、`vendor/*`、`offer-detail/*`、`period/*`、`balance`、`logout` …) | **页面自己** | `useV2Action('search', fn)`;前缀用 `'vendor/'` |
| `recover`(收回额度) | **谁都不接** | 等 PO(plan §7 HS2-①)。P4 照模板画出按钮,**不接点击、不隐藏、不补提示** |

页面里需要弹窗、提示条:`const { openPanel, closePanel, notice } = useV2Surfaces()`。
`openPanel({ title, body, actions })` 的内容由外壳 `createPortal` 进 `#panel`(在 `.w2` 根内,样式才生效;画在 `#stage` 里会被缩放与滚动裁掉);
按钮照设计稿类名 `primary` / `secondary`,关闭按钮写 `data-action="panel-close"`。

## 3. 服务端取数

```tsx
// src/app/v2/offers/page.tsx(示意)
import { requirePlayerUiV2 } from '../gate';
import { resolveTenant } from '@/lib/tenant';
import { getCurrentUser } from '@/lib/auth';
import { listPlayerPromotions } from '@/lib/promoPlayer';

export const dynamic = 'force-dynamic';

export default async function V2OffersPage() {
  await requirePlayerUiV2();                       // 第一句
  const tenant = await resolveTenant();            // 租户只信 Host
  const user = await getCurrentUser();
  let failed = false;
  const promos = tenant ? await listPlayerPromotions(tenant.id, user?.id ?? null).catch((e) => { console.error(e); failed = true; return []; }) : [];
  return <OffersView promos={promos} failed={failed} />;   // 客户端组件只拿可序列化的数据
}
```

- **调旧页面用的同一个 lib 函数**(D-661),不新增玩家接口;取数失败显示错误态(不是空白),并写服务端日志。
- 授权后的查询都带 `tenant.id` / `user.tenantId`;不从地址栏取任何租户 / 用户标识。
- 交互与写操作走现有接口:浏览器侧用 `src/lib/v2/api.ts`(登录 / 注册 / 退出 / 资料 / 钱包 / 站内信),失败原样显示 `message`,**不重试**。

## 4. 需登录的页怎么写

1. **服务端判**(真闸):`const user = await getCurrentUser(); if (!user) redirect(v2LoginHref('/v2/me'));`(`src/lib/v2/nextPath.ts`)。
   入口上的「未登录先去登录」(底栏「我的」)只是省一跳,**不能代替**页面自己的判定。
2. **登录层的交互选「跳 `/v2/login?next=`」,不选就地弹层**。理由:设计稿的登录本来就是一个路由(`#/login`),只是画成盖在上一页上的半屏层;
   换成真地址后,刷新、分享、浏览器后退都成立,回跳也只有一条路径(`next`)。
   **登录 / 注册页的画法(X12 · D-712 起)**:手机、宽屏都是**盖在首页上的浮层**(设计稿 `showAuth()` / `pcAuth()`),背后的首页由 `pages/auth/AuthHomeBehind` 画
   (宽屏 `HomeWideBackdrop`,手机 `HomeMobile behind`;横幅与首页同一份服务端取数,不另取):
   - 宽屏:`pcAuth()` 那块放进 `<V2AuthLayer onClose={…}>`,渲染进 `#auth-layer`;
   - 手机:login / register 模板(含灰遮罩 `f163 auth-shade`)放进 `<V2AuthCover onClose={…}>` —— **画在 `#stage` 里,不进 `#auth-layer`**:
     `#auth-layer` 只能 createPortal,服务端没有挂载点,第一帧会没有表单;浮层由 `pages/auth/auth.css` sticky 钉在一屏顶上、层级同 `#auth-layer`(6),压住底栏,
     挂载后外壳锁底栏 / 滚动、背后首页设 inert;
   - `close-auth`(遮罩 / 「×」)与 Esc 交给 `onClose`:有站内上一页就退回去,否则回 `/v2`(与页头「‹」同一口径 `canGoBack`);
   - 底栏与侧栏在这两页都选中「首页」(名单只一份:`pages/auth/homeBehind.ts` 的 `v2NavActive`)。
   勘误(X12 · D-712):本节原写「手机登录卡渲染在 `#stage`(D-678 ①)」,X9 #22 又去掉了遮罩;PO 答 §7 Q11 5①B 推翻了这两条
   (D-678 ① 只是指挥官当时为赶进度接受的做法,PO 定一切以新设计稿为准,D-673 ⑦)。原写「关闭回 `next` 或 `/v2`」一并改掉:从「我的」进来时 next 是 `/v2/me`,关掉会被它的登录闸送回登录页。
3. **回跳**:登录页读 `?next=`,一律过 `safeV2Next()` —— 只接受 `/v2` 开头的站内路径,其余回 `/v2`(防开放跳转)。成功后 `router.replace(next)` + `router.refresh()`。
4. **进游戏**(P3):游戏页在旧站(`/games/[game]`,PRD §11 B),`next` 不许指向它。未登录点游戏卡时 `next` 用大厅地址带参数,
   如 `/v2/games/slots?play=<游戏 code>`,大厅页登录回来后读到 `play` 再跳游戏(这一段由 P3 实现;是否接受这个做法见 T02 回报 ③)。

## 5. 哪些是公共件,页面单不许自己写

| 公共件 | 位置 | 页面单要的话 |
|---|---|---|
| 外壳、宽屏判定、缩放变量 | `src/components/v2/shell/` · `src/lib/v2/wide.ts` | 不许再判屏宽 |
| 弹层 / 提示条 / 登录层 / 宽屏正文挂载 | `src/components/v2/common/V2Surfaces.tsx`(`useV2Surfaces` · `useV2Action` · `V2AuthLayer` · `V2AuthCover`(手机登录浮层,X12) · `V2Wide`) | 不许自己 `createPortal` 弹窗、不许写第二个 toast |
| 底栏、宽屏侧栏与顶栏 | `common/Dock.tsx` · `shell/PcFrame.tsx` | 不许在页面里再画底栏(设计稿每个模板末尾的 `.bottom-nav` **删掉不搬**) |
| 轮播 | `common/useV2Carousel.ts`(返回 `index` / `select` / `togglePause` / `rootProps` / `swipeProps`) | 首页横幅用它,不另写计时器 |
| 「暂未开放」映射 | `src/lib/v2/comingSoon.ts` | 不许在页面里写「暂未开放」字样 |
| 回跳判定 | `src/lib/v2/nextPath.ts` | 不许自己判 `next` |
| 接口客户端 | `src/lib/v2/api.ts` | 缺包装(如 `/api/games/browse`)→ 先在页面内按同一结果约定写,回报里点名,由补丁单收进 `api.ts` |
| 公共动作分派 | `src/lib/v2/actions.ts` | 新的全站动作要加 → 停下报 |

设计稿里缺、页面又必须有的画面(两步验证输入、注册验证码、取数错误态):用设计稿**同类元素的类名**拼,不写新 CSS;实在拼不出 → 停下报。

## 6. 样板:底栏 `#dock`

`src/components/v2/common/Dock.tsx` 是上面几条的完整示范:

- **结构**:照 `templates/view-guest.html` 末尾 `.bottom-nav` 那段,外层 `f161 bottom-nav`、每项 `f124`、图标 `f125>f126` / `f127`、文字 `f128`(选中 `f63` / `f364`)—— 类名一个不改。
- **素材**:`/v2/assets/<文件名>`;选中 / 未选中两套图照设计稿(首页 `cb8c4`/`e1de4`、游戏 `07270`/`games`、充值 `1fbc3`/`86e43`、优惠 `7c059`/`aa85a`、我的 `e2c68`/`0ae48`)。
- **交互**:只写 `data-action`(`home` · `games/slots` · `deposit` · `offers` · `account`),没有一个 onClick;在大厅里「游戏」换成 `search`(设计稿:再点一次搜游戏,由 P3 注册)。
- **状态**:选中项按地址算(`v2DockActive(usePathname())`),服务端直出就对,不读浏览器值。
- **演示内容**:无(底栏本来没有演示数据)。

## 7. T02 没做、留给谁

- 首页横幅、优惠列表的真实取数实现(P2 / P4,按 `data-map.md`)。
- `search`(搜游戏)、`logout`(退出确认)的点击:分别归 P3 / P4,`useV2Action` 注册。`share`(分享好友)T09b 起收归外壳(侧栏在任何页都要能分享)。
- 宽屏页头「‹」(`V2PcTitle`)按外壳 `canGoBack()` 判:身后没有站内页(新标签直开、从站外进来)回 `/v2`,不 `history.back()`(T09b)。
- 浏览器标签页标题(X9 #32 · D-706):`/v2` 下的 `page.tsx` / `layout.tsx` **不写** `metadata` / `generateMetadata`,一律沿用根布局的 `playerSiteMeta(本租户品牌名)`(首页 / 大厅原来就是这样);`test/v2HandsOnX9.test.ts`「#32」逐个文件钉。
- 弹层拖拽条只属于手机底部弹层:宽屏(`#app.pc-app`)在 `shell.css` 一处去掉,弹层内容不各自判(T09b)。
- 「收回额度」:等 PO。
- 页脚(牌照 / 合作方 / 版权)与内嵌字体:等 PO(HS2-③)。
