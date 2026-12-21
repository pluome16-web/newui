# T02 · /v2 交互地基:外壳接入布局 + 公共件 + 「暂未开放」映射 + 接口客户端 + 页面写法(C 档 · T2)

> 战役「新玩家前端 /v2 接入」第三批,**独占**(D-660:`src/components/v2/` 公共件与 `src/lib/v2/` 只由本单写)。派单模式:自动(协议 §8)。PRD:`docs/prd/2026-12-19-new-ui-v2-integration.md`(PO 已批)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`。依赖:T01a(开关与 `/v2` 路由守卫)、T01b(素材 / 样式 / 外壳组件 `a98b66e`)均已合入。

## 1. 背景

`/v2` 现在有:租户开关与「关着就 404」的路由守卫(T01a)、248 个素材里的 228 个、`.w2` 作用域样式、一个还没被任何页面用上的外壳组件 `V2Shell`(T01b)。设计稿的交互全靠一份演示脚本(hash 路由、`sessionStorage` 假会员、弹窗、轮播、宽屏切换),没有接口。本单把这些换成**真实的地基**,让后面四张页面单(登录注册 / 首页 / 游戏大厅 / 优惠与个人中心)可以并行开工、只写自己的页面:外壳接进 `/v2` 布局、公共交互件、28 处「暂未开放」的统一映射、调现有认证接口的客户端、以及一份「一个设计稿视图怎么变成一个 /v2 页面」的写法说明和一个做好的样板。本单**不做任何一个完整页面**。

## 2. 范围 + 明确不做

做:
1. **外壳接入布局**:`src/app/v2/layout.tsx`(T01a 建)在开关为真时用 `V2Shell` 包住 `children`。T01a 的守卫一行不改:**`src/app/v2/**` 下每个 `layout.tsx` / `page.tsx` 的第一句必须是 `await requirePlayerUiV2()`**(`src/app/v2/gate.ts`;T01a 实测 Next 14 布局与页面并行渲染,只挡布局时页面照样执行、内容进 404 响应;`test/playerUiV2Config.test.ts` 钉着)。本单新建任何 layout / page 同样遵守。合入后「玩家端没有没人引用的孤儿组件」那条已知红必须变绿(D-667 ①)。
2. **宽屏判定**:PRD §2 目标②「≥1024px 切 PC 布局,切换不丢登录态」。只按**宽度**判(PRD 为准;设计稿 `pc-h5.html:624` 还看 UA,不采),首渲染不取浏览器才有的值(避免水合不一致,`test/hydrationSafety.test.ts` 若有相关要求照做)。接上后删掉 T01b 在 `src/components/v2/shell/shell.css` 里标为过渡的那段 ≥1024px `#app` 声明(T01b 回报原文:「T02 接上 JS 宽屏判定后,应该删掉这段,或改成只在没有 JS 时生效」)。
3. **公共件**(`src/components/v2/common/`):弹层(对应设计稿 `#panel`)、提示条(`#toast`)、登录层(`#auth-layer`,未登录点需登录的入口时弹出或跳 `/v2/login`,二选一由你按设计稿交互定、写进写法说明)、轮播(首页横幅用)、底栏(`#dock`,五个入口按设计稿)。弹窗走 `createPortal`,挂在 `.w2` 根内(否则作用域样式不生效)。
4. **「暂未开放」映射表**(`src/lib/v2/comingSoon.ts`,纯函数、无 IO):设计稿 `info/*` 的 **18 种名称**(`design-diff.md` §4.1 表,27 处)一律映射到同一句「暂未开放」提示(PRD §3.2:「提示文案走统一一处,后续逐个开放时只改映射表」)。**「收回额度」(`data-action="recover"`)不进本表** —— 它要不要也弹「暂未开放」在等 PO(plan §7 HS2-①);本单不接它的点击、不隐藏它,留给 P4,并在写法说明里点名。
5. **接口客户端**(`src/lib/v2/api.ts`,客户端可 import,不许引有 IO 的服务端层 —— `test/clientBundleSafety.test.ts` 管):包现有接口,不另造认证:
   - `POST /api/auth/login`:请求体 `{ username, password, token?, recoveryCode? }`(`src/app/api/auth/login/route.ts:19-24`;动态码与备用恢复码是**两个字段**,见该文件接收处说明);失败语义原样透出 `status + message`:401「账号或密码错误」/「动态码错误」(`:50` `:70`)、403「账户已被停用」(`:52`)、**428「需要两步验证动态码」**(`:59`)、429 限流与锁定(`:30` `:45`)。
   - `POST /api/auth/register`:字段 `username / password / confirmPassword / telegram? / email? / captcha / ref? / refPrefilled?`(`src/app/api/auth/register/route.ts:26-45`;选填邮箱「未验证不参与找回」那句提示是既有口径,页面单照搬),验证码来自现有 `src/app/api/captcha/`。
   - `POST /api/auth/logout`(`logout/route.ts:8`)、`GET /api/account/profile`(`username` 等)、`GET /api/wallet`(`balance`,字符串形式的最小单位,**展示换算走 `src/lib/money.ts`,不许 `parseFloat`**)、`GET /api/notifications`。
   - 前端**不重试**提交(PRD §3.4 幂等:沿用接口既有限流,前端不重试)。
6. **未登录回跳**:需登录的入口(进游戏、个人中心)未登录时去 `/v2/login?next=<原地址>`;登录成功回到 `next`。**`next` 只接受以 `/v2` 开头的站内路径**,其余一律回 `/v2`(防开放跳转),写纯函数 + 单测。
7. **页面 ↔ 数据对照表**(`docs/campaigns/2026-12-19-new-ui-v2/data-map.md`):首批 12 个视图(guest home login filled error register slots live fish fish-db lottery sports me offers,去掉第二批 deposit / wallet-deposit)每一块要显示的数据 → 来源。来源规则(D-661,PO 定):**首屏数据由服务端组件调旧页面用的同一个 lib 函数**(如优惠列表 `listPlayerPromotions`,`src/app/(promo)/promotions/page.tsx:4`;横幅 `src/app/page.tsx:52` 的 `data.banners`,来自 `src/lib/homePage.ts`(`:8` 引 `getEnabledBanners`,`:75` 字段),你核实整条链写清),**交互与写操作走现有接口**;每块写「来源函数 / 接口 · 文件:行号 · 已有字段够不够」。**缺字段单列**:纯新增只读字段的标「指挥官可裁」,碰口径 / 金额的标「转 PO」。本单不加任何字段。
8. **写法说明 + 样板**:`docs/campaigns/2026-12-19-new-ui-v2/v2-page-pattern.md` 写清:设计稿模板怎么转成 TSX(类名原样保留、`data-action` 怎么接到公共件、素材路径 `/v2/assets/…`、演示文字与演示账号一律不搬、文案里的金额走 `money.ts`)、服务端取数怎么写、需登录页怎么写、哪些是公共件不许页面单自己写。再用**底栏 `#dock`** 做一个完整样板(它本来就是公共件)。参考模板供页面单对照:把首批 14 个视图的 `<template>` 原文抽到 `docs/campaigns/2026-12-19-new-ui-v2/templates/view-<名>.html`(**先删掉** `design-diff.md` §3 F1–F14 列出的演示账号 / 外链 / CSP 等,每份不超过 300 KiB,文件头注明「参考,不上线」)。

明确不做:任何完整页面(登录 / 注册 / 首页 / 大厅 / 优惠 / 个人中心,P1–P4 的);首页横幅、优惠列表的真实取数实现(写进对照表,由 P2 / P4 做);「收回额度」的点击行为;充值、钱包;改任何旧玩家端文件(`src/app/layout.tsx` 等,T01a 已做完那一行);改接口与服务层;改 `.claude/rules/*`(HS3-2 等 PO);新增 npm 依赖。

## 3. 交付物

- `src/app/v2/layout.tsx`(改:加外壳)· `src/components/v2/shell/*`(改:宽屏判定、删过渡声明)
- `src/components/v2/common/*`(新:弹层 · 提示条 · 登录层 · 轮播 · 底栏)
- `src/lib/v2/comingSoon.ts` · `src/lib/v2/api.ts` · `src/lib/v2/nextPath.ts`(或你定的名,写进回报)(新)
- `test/v2Engine.test.ts`(或拆成几份,文件名以 `test/v2` 开头)
- `docs/campaigns/2026-12-19-new-ui-v2/data-map.md` · `v2-page-pattern.md` · `templates/view-*.html`(14 份)
- `docs/modules.md`(新增 `src/lib/v2/` 文件后 `npm run docs:sync` 的产物)

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增模块 / 新文件落点 → `docs/modules.md` | ✅ | 新增 `src/lib/v2/*`,`npm run docs:sync` 重生成 |
| 新增 / 改玩家页 → 实机验收 | ✅ | 见第 4 节 |
| 玩家端设计 token / 组件原语 → `frontend-aurora.md` + `design-system.md` | ❌ | `.w2` 是例外区;例外句由 T10 写、PO 过目 |
| 新增功能 → `product-architecture.md` | ❌ | 收口单 T10 写 |
| 玩家侧规则 / 状态词 → `docs/knowledge-base-player.md` | ❌ | 不改任何玩家口径,只调现有接口 |
| `docs/CHANGELOG.md` | ❌ | 收口单写 |
| schema / 流程 / 部署 / env | ❌ | 无 |

## 4. 完成判据

**档位 T2**(理由:改运行时逻辑 —— 布局、宽屏判定、回跳、接口客户端;不碰开关默认值、权限键、资金、租户隔离与接口形状)。**基线 `# tests` = 9449**(指挥官在 `ed47e8f` 合并树上全量实测)。

**已知红(你只需证明没有新增红,20 条)**:15 条 `# TODO PO 2026-09-24` + 5 条 ——「主判据:docs/ 下不许出现白名单以外、超过 300 KiB 的文件」·「版本库里没有构建产物(被跟踪 = .gitignore 救不了)」(设计稿原件,等 PO)·「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」·「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」(规则 `paths:`,等 PO)·「玩家端没有没人引用的孤儿组件」(**本单必须让它变绿**)。收尾 `npm test` 的 `not ok` 清单(去掉编号)= 这 20 条减去孤儿组件那条 = 19 条,逐条贴出;多一条即你引入的;**不许为让它们变绿而改守卫或加豁免**(②ᵈ)。

先证明测量工具是对的:
- 「暂未开放」映射**两个方向都要断**:18 个名称各自命中(断言粒度到每一个名称,不许合成一条 `some`,纪律 ②⁷);`recover` 与一个随手造的 `info/不存在` 不命中。名称表的数量与 `design-diff.md` §4.1 的 18 对账,数不对先解释差。
- `next` 回跳纯函数两个方向断:`/v2/games/slots` 通过;`https://evil.example`、`//evil.example`、`/promotions`、`/v2x`、`javascript:` 一律回 `/v2`。

证伪(T2 上限 2 份,点名这两处最易假绿;字节级备份 → 拆 → 跑 → 恢复 → 回读,报错文案点名被拆项):
- **F1** 回跳函数的前缀判断改成 `startsWith('/')` → `//evil.example` 那条红。
- **F2** 把 `layout.tsx` 里的外壳去掉(只渲染 `children`)→ 必须有一条断言红(接线断言,纪律 ②⁗:不只测组件本身)。

行为:
1. **实机(玩家页:375px 与桌面 1440 各一次)**:开关开的租户访问 `/v2`(占位页被外壳包住)—— 375 是手机骨架 + 底栏、1440 是宽屏骨架;**从 1440 拉到 375 再拉回,登录态不丢**(先用程序化会话登录,贴两次 `/api/account/profile` 的状态码);底栏五个入口点一遍;点一个 `info/*` 入口弹「暂未开放」;开关关的租户 `/v2` 仍 404(T01a 行为未被破坏)。贴截图路径或 DOM 证据。
2. 合入清单六条逐条过,写进回报(第 6 条「两套并存」:写明 v2 与旧站**共用**的是认证接口与服务层、**刻意不同**的是视觉与外壳、何时收敛按 PRD §0)。
3. `grep -rn "sessionStorage\|w-demo-member\|admin/admin\|demo_player" src/app/v2 src/components/v2 src/lib/v2` 为空(贴输出)。
4. 收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/layout.tsx` · `src/components/v2/` · `src/lib/v2/` · `test/v2*.test.ts` · `docs/modules.md`(仅 `docs:sync` 产物)· `docs/campaigns/2026-12-19-new-ui-v2/data-map.md` · `docs/campaigns/2026-12-19-new-ui-v2/v2-page-pattern.md` · `docs/campaigns/2026-12-19-new-ui-v2/templates/`
- 只读:`src/app/v2/gate.ts` · `src/lib/playerUiV2Config.ts` · `docs/campaigns/2026-12-19-new-ui-v2/design-source/` · `design-diff.md` · `src/app/api/` · `src/app/page.tsx` · `src/app/(promo)/`
- **不碰** `src/app/v2/page.tsx`(占位,P2 替换)· `src/app/layout.tsx` 与其余旧玩家端文件 · `src/app/api/` · `prisma/` · `.claude/` · `CLAUDE.md` · `public/v2/`(素材由 T01b 的脚本生成,要加素材就停下报)
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`(资金 / 认证),先读

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`)。本单独占,无并行单。
- 凡本单要写的 `docs/*.md`(`docs/modules.md`),**开工前逐份 `git status` 查**,在途的一份都不碰、退回并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。临时目录 `.tmp-T02/` 不入库(它不被忽略,别 add)。
- 读 `.claude/rules/frontend-aurora.md`(玩家端:弹窗 `createPortal`、首渲染不取浏览器值、字号下限、文案不指方位)· `.claude/rules/multi-tenant-isolation.md` · `change-discipline.md`(本单 C 档:动手前列「验证恒定住了什么」;②⁷ ②⁗ ②ᵃ 与本单直接相关)。
- 金额只用 BigInt 最小单位,展示走 `money.ts`,不许 `number` / `parseFloat` 参与。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码,不加 `head`(①″)。
- 端口用 3530–3539;这台容器里 `lsof` 看不到套接字,判端口占用读 `/proc/net/tcp`(`env-baseline.md` §4,L-214)。起站只杀自己的 PID;不同时跑 `next dev` 与 `next start`。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2:读 diff + 逐条对第 4 节 + 复证 1 份证伪;树不恒等则全量重跑)。PO 在 HS2 实机时看外壳与底栏。
