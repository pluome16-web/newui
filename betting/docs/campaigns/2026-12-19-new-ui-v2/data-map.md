# /v2 页面 ↔ 数据对照表(T02)

> 战役「新玩家前端 /v2 接入」T02 产出,给页面单 P1–P4 对照取数。行号以派单提交 `1bf9e3f` 为准。
> **来源规则(D-661,PO 定)**:首屏数据由**服务端组件调旧页面用的同一个 lib 函数**取;交互与写操作走**现有接口**。
> 不新增玩家接口,不改旧字段含义;缺字段在 §3 单列 —— 纯新增只读字段标「指挥官可裁」,碰口径 / 金额标「转 PO」。本单不加任何字段。
> 金额:接口与 lib 给的都是最小单位(BigInt / 整数字符串)或已换算的展示串,**展示一律走 `src/lib/money.ts`**,不许 `parseFloat`。
> 设计稿里写死的演示数据(`W国际用户001`、`¥2,132,124.00`、`VIP2`、`+128.00`、「加入W国际的第88天」等,design-diff §3 F12–F13)一律不搬,参考模板里已换成 `{花括号}` 占位。

## 1. 公共(外壳,T02 已接)

| 块 | 显示什么 | 来源 | 文件:行号 | 字段够不够 |
|---|---|---|---|---|
| 宽屏顶栏 · 账户按钮 | 用户名、余额 | 服务端布局:`getCurrentUser()` + `getUserBalance()` → `formatUsdCents` | `src/app/v2/layout.tsx`(`currentMember`)· `src/lib/auth.ts:106` · `src/lib/ledger.ts:191` · `src/lib/money.ts:183` | 够。设计稿的 VIP 角标见 §3 M3 |
| 宽屏顶栏 · 登录 / 注册 | 未登录时两颗按钮 | 同上(member = null) | 同上 | 够 |
| 底栏 / 侧栏选中态 | 当前在哪一页 | 地址(`usePathname`)→ `v2DockActive` | `src/lib/v2/actions.ts` | 够 |
| 「暂未开放」 | 18 个 `info/*` + 底栏「充值」 | `src/lib/v2/comingSoon.ts`(唯一映射表)· `actions.ts` | — | 不取数 |
| 退出登录 | — | `POST /api/auth/logout`(`v2Logout`) | `src/app/api/auth/logout/route.ts:8` | 够 |

**会话来源**:外壳只认「会话租户 = 本域名租户」的会话(`user.tenantId !== tenant.id` → 当未登录),与旧站同一条 `getCurrentUser`(租户被停用 = 未登录,`auth.ts:126`)。

## 2. 首批视图

### 2.1 首页 guest / home → `/v2`(P2)

| 块 | 显示什么 | 来源(服务端首屏 / 接口) | 文件:行号 | 字段够不够 |
|---|---|---|---|---|
| 横幅轮播 `.promo-banner` | 图、点击去处 | 服务端:`getEnabledBanners(tenant.id)`(`homePage.ts:8` 引入、`:176` 调用)经 `bannerSlides()`(`:98`)转成 `BannerSlide`(`href` + 四张图),旧首页 `src/app/page.tsx:52` 用 `data.banners`(`homePage.ts:75`) | `src/lib/banners.ts:33` | **图够,文字不够**:设计稿每张横幅叠「SPORTS / 体育赛事」两行字(`bannerCatalog`),`Banner` 行只有图与 `ctaHref` → §3 M1。轮播交互用 `useV2Carousel`(T02) |
| 公告条 `info/公告` | 首批弹「暂未开放」 | —(PRD §11 A) | `comingSoon.ts` | 不取数。若将来开放:`listPublishedAnnouncements`(`notifications.ts:345`;旧首页只给已登录看,`homePage.ts:182`) |
| 分类入口(彩票 / 电子 / 视讯 / 体育 / 捕鱼 / 区块链) | 跳 `/v2/games/<类>` | 不取数(固定六项,顺序见 design-diff D1b) | `actions.ts` `V2_GAME_CATEGORIES` | 够。是否按租户实际有的厅隐藏某项 → §3 M5 |
| 近期获奖 `.awards` | 游戏名、金额、倍数 | **没有来源** | — | **缺** → §3 M2(转 PO) |
| 已登录:用户名 / 余额(home) | 用户名、余额、眼睛遮挡 | 外壳已取(布局传入 `member`);或页面服务端同样调 `getUserBalance` + `formatUsd(fromMinorUnits())`(旧首页 `homePage.ts:180` / `:210` 同一口径) | 见 §1 | 余额币种符号见 §3 M4 |
| 已登录:消息角标 `info/消息` | 未读数 | `GET /api/notifications` → `unread`(`v2Notifications`) | `src/app/api/notifications/route.ts:6` | 够(入口本身首批「暂未开放」,角标可显示) |
| APP 下载卡 `info/APP下载` | 二维码 | 首批「暂未开放」;设计稿二维码 `26995.webp` 是示意图(F7),**不许当真二维码** | — | 不取数 |
| 访客欢迎句(guest) | 活动标题 | 旧首页 `guestHeadline(listPlayerPromotions(...))`(`homePage.ts:207`) | `src/lib/promoPlayer.ts:510` | 设计稿 guest 模板没有这一块,P2 不必搬 |
| 页脚(牌照 / 合作方 / 版权) | — | 等 PO(HS2-③) | — | 不做 |

### 2.2 登录 login / filled / error → `/v2/login`(P1)

| 块 | 显示什么 | 来源 | 文件:行号 | 字段够不够 |
|---|---|---|---|---|
| 账号 / 密码 / 记住 | 输入 | `POST /api/auth/login`(`v2Login`),请求体 `{ username, password, token?, recoveryCode? }` | `src/app/api/auth/login/route.ts:19-24` | 够 |
| 出错态 `.auth-error`(error 视图) | 接口 message 原文 | 401「账号或密码错误」(`:50`)/「动态码错误」(`:70`)/「备用恢复码不正确或已被使用」(`:65`)· 403「账户已被停用」(`:52`)· 429 限流(`:30`)与锁定(`:45`) | 同上 | 够。设计稿只有一种错误文案「用户名或密码错误」,**不采**,显示接口原文 |
| 两步验证 | 动态码 / 恢复码输入 | 428「需要两步验证动态码」(`:59`)后补一个输入框,再提交同一接口;**两个字段分开**,不靠形状猜 | 同上 | 够;设计稿没有这一步的画面 → P1 按现有样式类补,停下报的条件见写法说明 §5 |
| 回跳 | 成功后去哪 | `?next=` → `safeV2Next()` | `src/lib/v2/nextPath.ts` | 够 |
| 忘记密码 / 联系客服 | 首批「暂未开放」 | `comingSoon.ts` | — | 不取数 |

### 2.3 注册 register → `/v2/register`(P1)

| 块 | 显示什么 | 来源 | 文件:行号 | 字段够不够 |
|---|---|---|---|---|
| 账号 / 密码 / 确认密码 / TG | 输入 | `POST /api/auth/register`(`v2Register`) | `src/app/api/auth/register/route.ts:26-45` | 够;账号规则(3–20 位、字母数字下划线)与密码 ≥8 位以接口 zod 为准,设计稿「至少 6 位」不采 |
| 选填邮箱 | 输入 + 「未验证不参与找回」提示 | 同上 `email` | 同上 `:32-39` | **设计稿没有邮箱框**;接口有、旧注册页有 → §3 M6(转 PO:放不放) |
| 验证码 | 图 + 输入 | `GET /api/captcha`(`V2_CAPTCHA_URL`)出图并种 cookie;提交带 `captcha` | `src/app/api/captcha/route.ts` | **设计稿没有验证码框**,接口必填 → P1 必须加(不加注册必失败),样式按设计稿输入行复用 |
| 邀请码 | 推广链接带来的码 | 页面服务端读 `?ref=`(旧注册页同一口径),提交 `ref` + `refPrefilled` | 同上 `:40-44` | 够;设计稿写死的 `oi213o4po214`(F5)不搬 |
| 相关条款 / 隐私政策 | 首批「暂未开放」 | `comingSoon.ts` | — | 不取数 |

### 2.4 游戏大厅 slots / live / fish / fish-db / lottery / sports → `/v2/games/<类>`(P3)

| 块 | 显示什么 | 来源 | 文件:行号 | 字段够不够 |
|---|---|---|---|---|
| 首屏游戏列表 | 名称、封面、点击去处 | 服务端:`hallPage(tenant.id, hall)`(旧大厅 `src/app/games/page.tsx:18`、`category/[cat]/page.tsx:16` 同一函数) | `src/lib/gameBrowse.ts:119` | 名称 `name`、封面 `imageUrl` / `pcImageUrl`、去处 `href`(`LobbySections.tsx:14` `LobbyGame`)够 |
| 翻页 / 搜索 | 更多游戏 | `GET /api/games/browse?hall=&q=&offset=&limit=` | `src/app/api/games/browse/route.ts:24` → `gameBrowse.ts:77` | 够(注:这是 v2 客户端唯一一处会用到的列表接口,本单 `api.ts` 未包,P3 按同样的结果约定补在页面里或提补丁单) |
| 分类栏(六项) | 当前分类 | 地址 | — | 设计稿「分类 key」(slots/live/…)与本平台的厅 key 是否一一对应 → §3 M5 |
| 厂商条(PG / PP / Hacksaw / Nolimit / JDB;捕鱼 BG / DB) | 厂商标志 | `LobbyGame.provider` / `vendorName` 可分组;标志图**没有来源** | — | 标志图缺 → §3 M7(指挥官可裁) |
| 游戏卡点击 | 进游戏 | 跳 `href`(`/games/[game]` 或 launch,PRD §11 B);未登录先去 `/v2/login?next=…` | — | 回跳地址只许 `/v2` 开头 → 见写法说明 §4「进游戏」 |
| 链游 chain | 空态 | 设计稿本来就是空态 | — | 够 |

### 2.5 优惠 offers → `/v2/offers`(P4)

| 块 | 显示什么 | 来源 | 文件:行号 | 字段够不够 |
|---|---|---|---|---|
| 活动列表 | 标题、说明、状态 | 服务端:`listPlayerPromotions(tenant.id, user?.id ?? null)`(旧活动页 `src/app/(promo)/promotions/page.tsx:4` 引入) | `src/lib/promoPlayer.ts:510`,字段 `PlayerPromotion` `:67` | 标题 `name`、说明 `description`、状态 `state` 够 |
| 卡片大图 `.offer-art` | 活动图 | **没有来源**(`PlayerPromotion` 无图字段) | — | **缺** → §3 M8(指挥官可裁) |
| 展示周期 / 倒计时 | 起止日期 | `terms.period` 只是周期类型,**没有起止时刻** | `promoPlayer.ts:92` 起 | **缺** → §3 M9(碰口径,转 PO) |
| 分类筛选(全部 / 平台优惠 / 电子 …) | 分组 | `categoryKeys`(空 = 综合) | `promoPlayer.ts:71` | 够;筛选项名称与平台分类名的对应由 P4 定,写进回报 |
| 申请 / 报名 | 首批只读,点击跳旧优惠页 | 跳 `/promotions`(PRD §3.1) | — | 够 |

### 2.6 个人中心 me → `/v2/me`(P4,需登录)

| 块 | 显示什么 | 来源 | 文件:行号 | 字段够不够 |
|---|---|---|---|---|
| 头像 / 用户名 | | 服务端 `getCurrentUser()`(`displayName \|\| username`,旧「我的」`(member)/account/page.tsx:200` 同一取法);交互刷新用 `GET /api/account/profile` | `src/app/api/account/profile/route.ts:8` | 够 |
| 加入天数 | 「加入W国际的第 N 天」 | `User.createdAt` 可算,但**按哪个时区算「第几天」**是口径 | — | → §3 M10(转 PO) |
| VIP 等级 / 升级进度 | VIP 角标、距下一级 | 旧「我的」:`vipEnabled` + `getVipTiers` + `tierAt(…, user.vipLevel)`(`(member)/account/page.tsx:49-50`);进度 `vipCenterView`(`src/lib/vipView.ts:194`) | 同左 | 等级够;进度条的数字口径按 VIP 中心现有口径,不另算 |
| 钱包余额 + 眼睛 | 余额 | 同 §1(`getUserBalance` → `money.ts`);交互刷新 `GET /api/wallet`(`v2Wallet`,`balance` 为最小单位字符串) | `src/app/api/wallet/route.ts` | 够;币种符号 → §3 M4 |
| 收回额度 `recover` | — | **不接**(等 PO,plan §7 HS2-①);不隐藏、不弹提示 | — | — |
| 数据概览(今日 / 近3天 / 近7天:实际盈亏 · 返水返佣 · 彩金优惠) | 三个数 | `GET /api/account/stats?period=` 只有 `7d / 30d / all`,只给投注 / 净输赢 / 充值 | `src/app/api/account/stats/route.ts:9` | **周期与指标都对不上** → §3 M11(转 PO) |
| 充值 / 提款 / 转账 / 资金明细 / 投注记录 / 盈亏报表 / 钱包管理 / TG小程序 / 安全中心 / 新手教程 / APP下载 | 入口 | 「充值」与其余 `info/*` 首批「暂未开放」 | `comingSoon.ts` · `actions.ts` | 不取数 |
| 分享好友 `share` | 复制本站地址 | 不取数(取当前站点地址,D6) | — | 本单未接点击,P4 做 |
| 退出登录 | | `POST /api/auth/logout` 后 `router.refresh()` | 见 §1 | 够 |

## 3. 缺字段 / 要定口径(本单一个都没加)

| # | 缺什么 | 哪个视图 | 性质 | 谁定 |
|---|---|---|---|---|
| M1 | 横幅叠加文字(英文 + 中文两行) | 首页横幅 | 纯新增只读字段(`Banner` 加两列 + 后台表单),或直接用整图不叠字 | **指挥官可裁**(推荐:首批用整图不叠字,不加字段) |
| M2 | 「近期获奖」数据(游戏名、投注额、倍数、盈亏) | 首页 | 对外展示他人中奖金额 —— 真假与隐私都是口径;PO 2026-09-20 已定旧首页「不展示实时大奖」(`LiveSection` 孤儿豁免理由) | **转 PO**(推荐:首批不放这一块) |
| M3 | 宽屏顶栏账户按钮上的 VIP 角标 | 外壳 | 只读,取法同 me 页 `tierAt` | **指挥官可裁**(外壳是 T02 公共件,要加走补丁单) |
| M4 | 余额币种符号:设计稿 `¥`,本平台结算币 USD、全站 `$`(`formatUsd`) | 外壳 / 首页 / me | 金额展示口径 | **转 PO**(本单按 PRD §-1 第 3 问「沿用现有接口口径」先用 `$`) |
| M5 | 设计稿六个分类(彩票 / 电子 / 视讯 / 体育 / 捕鱼 / 链游)与平台厅(`hallPage` 的 hall key)的对应;租户没有某类时隐不隐藏 | 首页入口 · 大厅 · 宽屏侧栏 | 对应关系是实现层;「隐不隐藏」是展示范围 | 对应表 P3 做;**隐藏与否转 PO** |
| M6 | 注册页放不放「选填邮箱」 | 注册 | 设计稿没有、接口与旧注册页有 | **转 PO**(推荐:放,照搬既有提示句) |
| M7 | 厂商标志图 | 大厅厂商条 | 只读素材;设计稿自带 PG / PP / Hacksaw / Nolimit / JDB / BG / DB 七张,平台厂商更多 | **指挥官可裁** |
| M8 | 活动卡片图 | 优惠 | 纯新增只读字段(`PromoRule` 加图 + 后台上传) | **指挥官可裁**(推荐:首批用设计稿通用底图 + 标题文字) |
| M9 | 活动展示周期(起止时刻)与倒计时 | 优惠 | 时间口径(按谁的时区、「结束」指发放截止还是报名截止) | **转 PO** |
| M10 | 「加入第 N 天」 | me | 时间口径(租户时区 vs 浏览器) | **转 PO**(推荐:按租户时区服务端算整句,同 `enrolledNote` 写法) |
| M11 | 数据概览的周期(今日 / 近3天 / 近7天)与指标(实际盈亏 / 返水返佣 / 彩金优惠) | me | 金额与周期口径;现有接口只有 7d/30d/all 与投注 / 净输赢 / 充值 | **转 PO** |
