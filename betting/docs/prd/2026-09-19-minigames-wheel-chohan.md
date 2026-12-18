# PRD · 营销小游戏(幸运转盘 · 猜单双)

## 元信息
- 编号/日期:2026-09-19 · minigames-wheel-chohan
- 提出人 / 负责人:PO / 执行会话(worktree `youthful-shirley-0b1da2`)
- 定稿日期:2026-09-19(PO 批)
- **推翻**:
  1. `docs/prd/2026-09-11-promo-hub.md` 验收项「375 下所有角标同时亮着,五个标签仍一行放下」——
     本 PRD 给优惠中心加第 6 个标签「小游戏」,375 屏一行放不下,改为靠 `.au-chiprow` 横滑(§3.4)。同批去那份加一行指针。
  2. `.claude/rules/frontend-aurora.md`「首页那份静态稿(2026-08-16 起**唯一的**例外)」—— 例外变成两处(§3.5)。
  3. `.claude/rules/frontend-aurora.md` 弹窗那条「游戏内余额不足充值弹窗三处」—— 加第四处(§3.4)。
  4. `CLAUDE.md`「Do NOT introduce」两行(全站 Tailwind · 不引状态管理库)与 Coding Rules「玩家端颜色用 `--au-*` 令牌」—— 在小游戏游戏页目录内开例外(§3.5,原文改动见附录 A,**PO 过目**)。
  5. `src/games/CLAUDE.md`「新增自研游戏:复用通用引擎 + 双分录结算,别另起一套结算路径」—— 营销小游戏刻意另起一个薄引擎(§3.1),该文件加一句例外。
  6. `.claude/rules/frontend-aurora.md` 优惠中心各节的「五页 / 五个标签」与「个人中心 + 优惠中心合计 15 个地址」—— 变为六个标签、16 个地址(附录 A)。
  7. 「幸运转盘 / 宝箱」(`docs/roadmap.md` Next 营销表、`docs/marketing.md` A1 批次、`docs/product-architecture.md` D 段与「未做的大块」)—— **PO 2026-09-19 定:其中「幸运转盘」就是本 PRD 这款**。交付后四处把「幸运转盘」标为已交付并指向本 PRD;「宝箱」未做,拆成单独一项留在原处。
- 关联模块:自研游戏引擎 `src/games/` · 账本 `ledger.ts` · 注单号 `roundNo.ts` · 可证明公平 `provablyFair.ts` / `seed.ts` · 敞口护栏 `gameLimits.ts` · 优惠中心 `(promo)` / `promoRoutes.ts` · 沉浸页 `gameRoutes.ts` · 风控 `risk.ts` · 配置写入 `updateTenantConfig` / `configAudit.ts` · 后台菜单 `permissions.ts`

## -1. 开工前六问(PO 2026-09-19 已答)

| # | 问什么 | PO 的答复 |
|---|---|---|
| 1 | 范围 | 原工程四款里只接**幸运转盘 + 猜单双**。刮刮乐**本期不接**(见 §2 非目标:原玩法可稳赚);三环连不做 |
| 2 | 归属 | 玩家入口 = **优惠中心新增「小游戏」标签**;后台 = 「营销」分组下「小游戏」页(开关 + 数据同页) |
| 3 | 口径 | 原数字**直接当美元**,返还率不变(转盘三档 ≈90.5% · 猜单双 97.5%) |
| 4 | 与既有冲突 | 小游戏下注**全都不计**:打码量、VIP 经验、返水、推广返佣、营销活动触发(含亏损返现、活动提现门槛) |
| 5 | 真金 | **租户自己一个开关层,默认关**(不走平台授权 + 租户上架两层) |
| 6 | 存量 | 不适用:新表、新配置键,不碰任何已有账本 / 订单 / 配置行 |

另:PO 批了前端例外(保留原设计的手写样式 + 写死颜色 + framer-motion + three.js,限小游戏游戏页目录;状态管理库 zustand 改成 React 自带)。后端游戏逻辑用 TypeScript 在本平台重写,原 Java 服务不部署(PO 2026-09-19 已知悉)。

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| 可证明公平 `provablyFair.ts` + 玩家种子 `SeedState` / `rotateSeed` | **复用** | 与现有 4 款自研游戏共用同一份玩家种子、同一条 nonce 序列、同一个轮换入口。**不搬**原工程的种子链(10 万行预生成 + 加密密钥 + 人工公示链头) |
| 账本 `postJournal` / `getOrCreateAccount` | **复用** | 形状与自研游戏完全一致:`BET` 玩家→庄家,`PAYOUT` 庄家→玩家 |
| 注单号 `ensureRoundNo` | **扩展** | 新增来源 `MINIGAME`,锚 = 小游戏局 id |
| 敞口护栏 `gameLimits.overBetLimit` + 最高派彩预检 | **复用** | 同一把尺子,不另设小游戏限额 |
| 下注闸 `assertUserActive` / `tenantSuspendedFresh` | **复用** | 守卫钉「小游戏引擎调用的闸 = 通用引擎调用的闸」,一边加闸另一边不加即红(§3.2 ⑤) |
| 通用引擎 `playGame` + 注单表 `GameRound` | **冲突,刻意不复用** | 见 §3.1。二者并存,合入清单第 6 条的三样写在 §3.1 末 |
| 风控 `evaluateBetRisk` / `evaluateBigWin` | **复用** | 提交后调用,与自研下注接口同写法 |
| 游戏上架 `TenantGame` / `isGameAvailable` / 游戏目录 `GAMES` | **不接** | 小游戏不进游戏目录:进了会被场馆自动建行(`venues.ensureAutoVenues`)从而被推广返佣与 VIP 计入,也会出现在游戏厅与搜索里 |
| 六合彩开关 `LotteryConfig.enabled` | 借口径 | 只借「没配 = 关」这条口径,不建同形的表(§3.3) |
| 优惠中心 `promoRoutes` / `PromoShell` | **扩展** | 第 6 个标签 |
| 沉浸页判定 `gameRoutes.isBettingPath` | **扩展** | 加 `/minigames/<code>` 一类 |
| 游戏内充值弹窗 `openWallet('deposit')` | **扩展** | 第四处例外 |
| 经营报表 `adminReports`(GGR 取自 `GameRound`) | **扩展** | 补小游戏一源,让小游戏出现在经营报表里(该函数平台侧也在用)|

## 1. 背景与问题

亚洲盘需要轻量、高频的营销玩法拉日活。PO 提供了一个外部工程 `docs/小游戏/`(Java 后端 + React 前端,四款游戏,自带「对外输出给别的平台」的签名 / 无缝钱包 / 对账层)。要把其中两款以**本平台自己的玩法**接进来:扣玩家真实余额、租户可开关、后台看得到投注派彩。外部工程的对接层整层不用,只搬**出结果算法、奖金表、前端画面**。

## 2. 目标与非目标

**目标**
- 玩家在优惠中心「小游戏」标签看到并进入**幸运转盘**、**猜单双**;用真实余额下注,结果即时出、即时到账。
- 电脑端也按手机样式显示(手机宽度居中竖条),游戏页沉浸(隐藏顶栏、底部 Tab、页脚)。
- 每局可证明公平:下注前公示种子承诺,轮换后可复算。
- 租户后台「营销 → 小游戏」:每款一个开关(默认关)+ 按天按游戏的人数 / 注数 / 投注 / 派彩 / 毛利 + 逐局列表。
- 小游戏下注**不产生**任何营销连带(打码、VIP 经验、返水、推广返佣、营销活动、亏损返现、活动提现门槛)—— 局表与事件层面结构上隔开;按账本取数的画像价值侧单独排除(§3.9 第 1 条)。

**非目标**
- **刮刮乐**:原玩法每张卡的 100 格构成固定且公开(恰好 1 个 $530 大奖),玩家可「刮到大奖就弃卡」。模拟 5 万张卡,该策略返还率 **138%~144%**(正常玩 95%)。PO 定本期不接,进 roadmap 任务池并附此结论。
- 三环连;原工程的种子链 / 离线验证脚本 / 对外 Provider 层 / 对账接口。
- 平台侧跨租户的小游戏报表、平台 RTP 异常监控纳入小游戏(§10)。
- 玩家「我的数据」、全站实时注单推送、后台注单页纳入小游戏(§10)。
- 奖金表的后台可配:赔率与奖额是常量(与自研游戏 `edgeBps` 同一口径),改它是发版动作。

## 3. 功能与规则

### 3.1 存储:独立表,不写 `GameRound`(核心取舍)

小游戏每局写新表 `MiniGameRound`,**不写 `GameRound`、不发 `bet.settled`**。理由是 PO 定的「全都不计」:

以下读方直接扫 `GameRound` 或 `bet.settled`,**都不按游戏过滤**(调研 2026-09-19):
`promoBackfill.sweepBetSettledInhouse`(扫「有局没事件」的行**补发** `bet.settled` —— 引擎不发也会被补发)·
`cashback.netLossByUser` · `promoWithdrawalHolds.turnoverSinceCents` · `rebateAccrual.aggregateDailyTurnover`(日结返水 + 推广日结共用)· `vipRewards.periodXpByUser`。
另外场馆归属这道闸也拦不住:进了游戏目录就会被 `ensureAutoVenues` 自动建场馆行、默认启用,推广返佣随即开始计入。

写进 `GameRound` 等于要在上面每一处加过滤,**漏一处 = 静默多发钱**;独立表让小游戏**结构上进不了**这些查询,漏一处的后果只是某张报表少算。

**合入清单第 6 条(两套并存)三样:**
- **共用的口径(只有一份)**:可证明公平原语与玩家种子、账本分录形状、注单号发号、敞口护栏判定、下注闸函数。
- **刻意不同**:局表(`MiniGameRound` vs `GameRound`);不写打码 / VIP 经验 / `wageredPoints` / `bet.settled`。理由即本节。
- **收敛条件**:若将来 PO 改判「小游戏要计入营销」,则并回 `playGame` + `GameRound`(届时删本表与小游戏引擎)。在那之前**不许顺手统一**。

### 3.2 下注结算

新目录 `src/games/minigames/`(受 `src/games/CLAUDE.md` 约束):两个纯函数定义 + 一个薄引擎 `src/games/minigames/engine.ts`。

**一局的流程**(与 `playGame` 同骨架,逐步对照):
1. 事务外:参数校验 → 小游戏开关(§3.3,关着 → 拒绝「该小游戏未开放」)→ 租户停用(`tenantSuspendedFresh`)→ 单笔上限 `overBetLimit` → 最高派彩预检(整数:`抽数 × 该档最高奖`,**不走** `playGame` 的 `Math.round(倍数 × 10000)`,那种写法黄金档会多算约 3 美分)→ `getOrCreateSeedState`(先建种子行,否则新玩家第一局锁不到行)→ `reportTzOf`(注单号日期段按租户时区)。币种**写死美元**(`ACCOUNT_CURRENCY`),不从请求取。
2. 事务内(`withTxRetry`):`SeedState` 行 `FOR UPDATE` → `assertUserActive` → nonce+1 → 纯函数出结果 → 建 `MiniGameRound` → 发注单号(`MINIGAME`)→ 记 `BET` → 有派彩记 `PAYOUT` → 推进 nonce。
   **异常映射照 `playGame` 末尾**:`InsufficientFundsError` → 「余额不足」(否则玩家看到英文 `INSUFFICIENT_FUNDS`)· `BetGateError` → 原文 · `RoundNoExhaustedError` → 「下注失败,请重试」;一律抛 `DomainError` 子类。
3. 提交后:`evaluateBetRisk`(传整次总额)、`evaluateBigWin`(传净赢,≤0 不调)(失败走 `noteRiskEvalFailure`,不阻断;口径见 §3.9 第 2 条)。
4. **不做**:`recordWagering`、`vipXp` / `wageredPoints` 累加、`bet.settled`、`materializeVipLevel`。

⑤ **闸对齐守卫**:小游戏引擎调用的下注闸集合必须等于 `playGame` 的(今天是 `tenantSuspendedFresh` · `overBetLimit` · `assertUserActive`)。给通用引擎加闸(例:并行卡片「资金保护态是否应拦自研下注」)而小游戏没跟上 → 红。

**幸运转盘 `luckywheel`**
- 三档:白银 $4.00 · 黄金 $12.80 · 星耀 $40.00 / 抽;一次请求抽 1 / 10 / 50 次,注额 = 档价 × 次数(最高 $2,000)。
- 10 个扇区,权重 `3200,2600,1900,1200,700,260,100,32,6,2`(和 10000),各档奖额照原工程 `LuckyWheelPaytable v1`:
  白银 `1.18 1.88 2.88 5.88 8.88 15.88 18.88 58.88 88.88 188.88` ·
  黄金 `3.88 5.88 8.88 18.88 28.88 48.88 67.88 188.88 288.88 588.88` ·
  星耀 `11.88 18.88 28.88 55.88 88.88 168.88 188.88 588.88 888.88 1888.88`。
  **每一抽都有奖**(最低奖额低于档价),理论返还率三档均 ≈90.5%,单测钉住。
- 一次请求 = 1 笔 `BET`(总注额)+ 1 笔 `PAYOUT`(各抽奖额之和)。
- **奖金表全部以「分」为单位的整数常量**(1.18 美元存 118),加总与预检全程 BigInt,零浮点。
- **奖金表带版本号**:`params` 存 `paytableVersion`,纯函数按版本登记奖金表(照原工程 `LuckyWheelPaytable` 的 REGISTRY)。以后改权重或奖额 = 新增一个版本,旧局按各自版本复算。猜单双同理(赔率也进版本表)。

**猜单双 `chohan`**
- 两颗六面骰,押「单」或「双」,按两点之和的奇偶判。赔率 1.95(含本金),返还率 97.5%。
- 筹码:$1 / $5 / $10 / $20 / $50,**服务端只收这五档**(原工程接受任意金额;小游戏定位下封顶 $50 让单玩家敞口有界。要放开是后续产品决定)。
- 1 笔 `BET` + 中了 1 笔 `PAYOUT`。

**随机数**:沿用 `HMAC-SHA256(serverSeed, clientSeed:nonce)`。转盘 50 连抽要 50 个随机数,超过一个摘要能给的 8 个 → 新增纯函数 `floatStream(serverSeed, clientSeed, nonce, count)`:第 0 块**就是**现有 `floatsFromHmac`,第 k 块 = `HMAC(serverSeed, clientSeed:nonce:k)`。单测钉「第 0 块与 `floatsFromHmac` 逐位相等」,现有游戏的复算一个字不动。扇区按 `floor(f × 10000)` 落累计权重区间;骰子 `floor(f × 6) + 1`。

### 3.3 租户开关

- 存 `tenant.config.minigames.{luckywheel,chohan}`(布尔),**没配 = 关**(照 `vip.enabled` 口径)。读取收在无 `server-only` 的纯模块 `minigameConfig.ts`。
- 写入口:**不新开写入接口**,照「每日签到」开关的先例走租户配置接口 `PUT /api/admin/tenant`(`CheckinForm` → 该路由),在它的 zod 校验里加 `minigames` 一块。权限 `settings.manage`(同一先例)。这样写入、差异比对、审计都是现成连好的,并且落在「配置键必须全部登记」的守卫(`test/loginAlert.test.ts`)覆盖面里。两条路径登进 `configAudit` 资金闸表 `GATES`(中文名「幸运转盘开关」「猜单双开关」)。
- **消费方**:① 下注引擎开头(关 → 拒绝)② 优惠中心「小游戏」标签可见性(两款都关 → 标签整项隐藏)③ 小游戏列表页只列开着的 ④ 游戏页直链(关着 → 兜底页「暂未开放」,不 404)。
- 关掉只挡**新下注**;历史局、验证、交易记录照常可查。

### 3.4 玩家端

- **入口**:优惠中心新增第 6 个标签「小游戏」(`/minigames`),列两张卡片(名称 + 一句玩法 + 进入)。`PromoFlags` 加 `minigamesEnabled`(任一款开着即 true)。
  > 勘误(2026-09-19,交付当天 PO 定):「小游戏」标签与列表页 `/minigames` 已删,改为优惠中心两个一级标签「幸运转盘」「猜单双」,点击直达 `/minigames/<code>`(标签标 `leaves`,不算优惠页;各跟各的开关显隐)。游戏页返回与兜底改回「优惠」首页。本节其余提到「小游戏」标签、`PromoFlags.minigamesEnabled`、「返回小游戏」之处同此。
  ⚠️ 375 屏六个标签一行放不下,靠现有 `.au-chiprow` 单行横滑 + 渐隐 + 当前项滚入视口兜底(推翻项 1)。
- **游戏页** `/minigames/luckywheel`、`/minigames/chohan`:算作沉浸页(`isBettingPath` 加这一类;顶栏 / 底部 Tab / 页脚 / 底部留白四个消费方随之生效),**所有屏宽**都放在居中的手机宽度竖条里(约 440px),竖条外铺 `--au-*` 背景色。
- 顶栏沿用原游戏自带的一行:返回 · 标题 · 余额 · 充值。余额走 `formatUsd`(原工程写死 `¥`),监听 `wallet:changed`;**「充值」= 游戏内充值弹窗**(`openWallet('deposit')`),列为弹窗例外第四处,理由同前三处:玩家正在一局里,跳走等于丢掉这一局(推翻项 3,`test/inGameTopup.test.ts` 加一条)。
- **公平性弹窗**:改接平台现有的种子状态(当前承诺、玩家种子、nonce)与轮换接口;单局验证照现有自研游戏的做法:最近局接口对**已轮换**的局给出种子原文,前端 / 验证接口做无状态重算(不另建「按局号取」的验证接口)。原工程的种子链说明与离线脚本链接删除。
- 派彩动画的时序照原工程:余额数字在「收下」/动画落袋时才涨,`wallet:changed` 同一时刻派发。
- **未登录**进游戏页 → 照自研游戏页跳登录;**开关关着**的兜底页自带「返回小游戏」链接(沉浸页没有顶栏和底部 Tab,不带就是死路)。
- 两款游戏组件用 `next/dynamic` + `ssr:false` 挂载:原代码首渲染读 localStorage(静音状态)、`matchMedia`(减少动效),服务端渲染必然水合失败;three 与音频也只在浏览器可用。
- **移植时要删改的原文案与分支**:规则弹窗里「服务端掷出并即时揭示种子」(本平台是轮换后才公开,照搬即假承诺)→ 改成本平台口径;猜单双「余额刷新 / 演示钱包」按钮、两款的「返回平台」分支(对外钱包模式)→ 删。
- 文案一律不指方位;h1 一个;加载 / 空 / 错 / 提交中四态;`prefers-reduced-motion` 下关动画,猜单双 3D 骰子回落 CSS 骰子(原工程已有)。

### 3.5 前端例外(PO 已批,范围写死)

- **范围**:游戏页 `src/app/minigames/[code]/**` 与 `src/components/minigames/**`。优惠中心里的列表页 `src/app/(promo)/minigames/page.tsx` 是普通 Aurora 页,**不在**例外内。
- **允许**:原设计的手写 CSS(类名前缀 `lw-` / `ch-`);**原设计里写死的颜色值**(转盘 129 处、猜单双 38 处;游戏画面是美术内容,不随昼夜变,与首页封面渐变同一理由 —— PO 2026-09-19 定);新依赖 **framer-motion**(固定 11 版,与原工程一致)、**three**(只许在上述目录 import)。竖条之外的页面底色仍用 `--au-*`,随昼夜变。
- **不允许**:zustand(改 `useReducer`);lucide-react(换 `ui/icons.tsx`,缺的补进去);玩家可见字号 <12px(原三份 CSS 里有 34 处,移植时改;现有字号守卫只扫 `globals.css`,**把例外目录的 CSS 加进 `test/playerFontScale.test.ts` 扫描面**);自拼 `$`;引用未定义的 `--au-*` 令牌。
- **猜单双依赖刮刮乐的样式**:原 `ChoHan.jsx` 直接引用了刮刮乐整份 CSS(约 67 个 `pg-` 类、17 个 `pg-` 关键帧:规则弹窗、历史栏、金额飞入、大奖光效)和两段刮刮乐音效。移植时把**用到的** `pg-*` 规则搬进 `ch-` 命名空间、改名为 `ch-*`,音效拷进猜单双素材目录 —— 仍然只有两个根类、两个前缀。
- **作用域守卫**(照首页 `home.css` 先例):两份 CSS 的每条选择器都在根类 `.lw-root` / `.ch-root` 之下;`@keyframes` 名必须带 `lw-` / `ch-` 前缀(关键帧是全局的,撞名静默覆盖);framer-motion / three 的 import 只许出现在例外目录。
- **弹窗**:游戏内弹层(结果、公平性、规则)仍走 `ui/Modal`;它用 createPortal 挂到 body、不在根类之下,所以弹层内容外面**再包一层根类**(`<div className="lw-root">…`),否则作用域 CSS 匹配不上。
- **原工程来源**:`docs/小游戏/` 只存在于主工作树且未跟踪(224MB,含草稿与旧构建)。实现时从主工作树的绝对路径读;仓库里只提交移植后的代码与用到的素材,原工程目录不提交。
- JSX → TSX,不许 `any`。素材(webp / 音效)放 `public/minigames-assets/<code>/`(不用 `public/minigames/`:那一段是页面路由的前缀),只拷用到的。
- 文档同批:ADR 一条(范围写死的例外 + 另起引擎,照 ADR-38 格式)· 附录 A 列的全部规则文本。

### 3.6 后台「营销 → 小游戏」

- 菜单 `/admin/minigames`,权限 `settings.manage`(理由同 §3.3),`tenantOnly`,`AdminShell` 图标同批登记。
- 页面三块:
  1. **开关卡**:两款各一个 `Switch`,附一句「关掉后玩家看不到、不能再下注,历史记录保留」。保存成功 toast「已开启 / 已关闭 幸运转盘」。
  2. **数据**:时间窗筛选(默认近 7 天,最长 180 天 —— 局表 180 天后清理;租户时区按天)→ 汇总行 + 按天 × 游戏表:人数 · 注数 · 投注额 · 派彩 · 毛利(投注 − 派彩)· 实际返还率。金额 `usdCell`。
  3. **逐局列表**(`AdminTable`,服务端分页):时间 · 注单号 · 玩家 · 游戏 · 下注内容(档位×次数 / 押单双)· 注额 · 派彩 · 结果摘要;可按玩家账号 / 注单号搜。
- 数据全部取自 `MiniGameRound`,租户作用域来自会话(`adminScope`)。逐局列表**不返回种子原文**(现有后台单局详情会给出未轮换的种子,那是存量问题,别照抄)。
- 下注被单笔上限挡住时,游戏界面把对应按钮置灰并说明原因(运营调低上限后,50 连会先被挡)。

### 3.7 连带的既有读方

| 读方 | 处理 |
|---|---|
| 玩家交易记录(`getUserLedgerHistory`,纯账本) | 自动出现。分录 `metadata = { game, nonce, minigame: true }`(`game` 不带冒号、`nonce` 为数字、`reference` = 注单号)→ `walletRoundNo.classifyWalletRow` 认作注单号;`wallet/history` 的游戏名补小游戏名映射(否则显示 code) |
| 资金毛利桥 / 平台毛利桥 / 后台首页的 GGR | 自动计入(按分录类型求和,不分游戏),不用改。⚠️ 后台首页同一页的注数、活跃人数取自局表,不含小游戏(§10) |
| **月度可结算 GGR(计费依据)** | 按账本算,自动计入;PO 定计入(§3.9 第 3 条) |
| **玩家画像**(`profileMetrics` / `scoringMetrics`)| 价值侧排除小游戏分录、活跃侧加上小游戏局(§3.9 第 1 条) |
| 玩家价值报表(`tenantReports`)| 同画像:价值排除小游戏、最近下注计入 |
| 经营报表 `adminReports`(GGR 取自局表 + 六合彩,本就**不含三方游戏**)| **补一源**,目的是让小游戏出现在经营报表里。⚠️ 这个函数平台侧报表页也在用,平台报表会一起出现小游戏 |
| 180 天明细清理(`scheduler.ts`) | `MiniGameRound` 一并纳入 |
| 后台注单页按注单号搜 | `MINIGAME` 号查不到(与六合彩现状相同,不加提示);小游戏局在「小游戏」页按注单号查 |
| 风控下注频次 / 过账套现「已投注额」 | 不计小游戏(§10) |

### 3.9 独立审核提出、PO 2026-09-19 已定的三件事

1. **画像**:只玩小游戏的活跃玩家原本会被判成「流失」(挽留类活动按它发钱),小游戏流水又会抬高价值档。
   **定:价值档排除小游戏,活跃 / 最近下注计入小游戏。**
   - 价值侧:`profileMetrics` / `scoringMetrics` 与玩家价值报表 `tenantReports` 里按账本取数的查询,排除小游戏分录(判据:凭证 `metadata.minigame = true`,§3.8 幂等键同批写入)。
   - 活跃侧:活跃天数 / 最近下注的数据源加上 `MiniGameRound`。
2. **风控**:**定:「大额下注」按整次请求总额(真金额,阈值租户可调);「单笔大奖」按净赢(派彩 − 注额,≤0 不报)。**
3. **月度可结算 GGR(计费)**:**定:计入**(真实平台营收,分成按 GGR)。按账本求和,不用改。

### 3.8 四格

- **幂等**:每次下注请求是**合法的新一局**(玩家连点两次 = 两局,与自研游戏一致),不给请求级稳定键;账本幂等键 `minigame-bet:<code>:<serverSeedHash>:<nonce>` / `minigame-payout:…` 兜「同一 nonce 记两遍」(带种子哈希,理由见 `src/games/CLAUDE.md` 轮换陷阱)。`MiniGameRound` 唯一约束 `(userId, serverSeedHash, nonce)`。
- **运营入口**:开关与数据同页(§3.6),菜单在「营销」分组。
- **失败信号**:玩家侧拒绝一律 `DomainError` 子类 + 可读原因(未开放 / 余额不足 / 超单笔上限 / 超最高派彩 / 账户冻结 / 筹码不合法);风控评估失败走 `noteRiskEvalFailure` → 服务状况页亮黄。无「看起来成功但没入账」路径:局、号、账同事务。
- **消费方**:两个开关 → §3.3 列的四处;新依赖 → 两款游戏页;奖金表版本号 → 复算。

## 4. 验收标准

- [ ] 开关默认关:新租户优惠中心无「小游戏」标签;直链游戏页显示「暂未开放」并有「返回小游戏」链接;未登录直链跳登录;调下注接口被拒且账本无分录。
- [ ] 开一款:标签出现、列表只列开着的那款;另一款直链仍「暂未开放」。
- [ ] 转盘:三档 × 1/10/50 各下一注,余额变化 = 派彩 − 注额(逐分);每抽都有奖;注单号可在交易记录看到。
- [ ] 新玩家(无种子行)第一局直接成功;余额不足时提示中文「余额不足」。
- [ ] 猜单双:押单 / 押双各中一次、输一次;中 = 注额 × 1.95;非五档筹码被拒。
- [ ] **不计营销**(E2E 逐条断言,每条单独一行):下注后该玩家 `WagerEntry` 无新增 · `User.vipXp` / `wageredPoints` 不变 · 无新 `bet.settled` · 跑一次 `promoBackfill` 补漏后仍无 · 日结返水 / 推广日结 / 亏损返现 / 活动提现门槛的汇总不含小游戏注额。
- [ ] 单笔上限:把租户单笔上限设成 $30 → 星耀单抽 $40 被拒、原因可读。
- [ ] 账户冻结 / 租户停用 → 被拒。
- [ ] 可证明公平:轮换前最近局接口不给种子原文;轮换后用揭示的种子复算某局,落点 / 骰点与记录一致;奖金表版本号随局落库;转盘 50 连抽的第 1–8 个随机数与 `floatsFromHmac` 相同。
- [ ] 隔离:A 租户后台看不到 B 租户的小游戏局;玩家只能验证自己的局。
- [ ] 后台:开关保存有 toast;翻一次开关,审计里多一条、动作名属资金闸那一类、中文名正确;数据表的投注 / 派彩与账本同期 BET / PAYOUT 之差对得上;逐局列表按注单号搜得到。
- [ ] 经营报表里小游戏那一项 = 小游戏表同期投注 − 派彩;平台侧报表页同样出现。
- [ ] 实机:375 手机与 1440 电脑各玩两款;电脑端是居中手机竖条、无顶栏;昼夜两模式(竖条外底色跟着变,游戏画面不变属预期);充值弹窗可唤起;reduced-motion 下猜单双回落 CSS 骰子;控制台零报错(在 `next dev` 上看属性类水合)。
- [ ] 权限:无 `settings.manage` 的后台账号看不到菜单、调接口 403。

## 4.5 新增机制清单

| 机制 | 服务产品还是开发过程 | 目标产品里谁用 | 不做会怎样 |
|---|---|---|---|
| `MiniGameRound` 表 | 产品 | 租户运营看逐局与汇总;玩家验证单局 | 只能写进 `GameRound` → 营销读方漏过滤即静默多发钱(§3.1) |
| `RoundNoSource.MINIGAME` | 产品 | 玩家交易记录的编号、客服按号查 | 复用 `INHOUSE` 会让按号搜索去 `GameRound` 找而查不到 |
| `tenant.config.minigames.*` 两个开关 | 产品 | 租户运营 | PO 要求 |
| 小游戏引擎 `src/games/minigames/engine.ts` | 产品 | 两款游戏下注 | 复用 `playGame` 会带出打码 / VIP / 事件(§3.1) |
| `floatStream` 纯函数 | 产品 | 转盘多连抽 | 50 连抽取不到足够随机数 |
| 后台「小游戏」页 + 两个接口(按天汇总、逐局列表;开关读写走现有租户配置接口) | 产品 | 租户运营 | PO 要求 |
| 前端例外(依赖 + 手写 CSS + 写死颜色)+ 三条作用域守卫(选择器在根类下 · 关键帧前缀 · 依赖只在例外目录) | 产品 | 玩家 | 按 Aurora 重写工作量翻倍、美术效果难还原;不装作用域守卫则 CSS 可能污染全站 |

## 5. 影响模块 / 改动点

- [ ] **数据模型**:`MiniGameRound`(tenantId · userId · game · currency · betAmount · payoutAmount · params Json · result Json · serverSeed · serverSeedHash · clientSeed · nonce · createdAt;索引 `(tenantId, createdAt)`、`(tenantId, userId, createdAt)`;唯一 `(userId, serverSeedHash, nonce)`)· `RoundNoSource` 加 `MINIGAME` → generate + **betting 与 betting_test 双库 db push**(先确认 `schema.prisma` 无他人在途改动)。`params` / `result` 按两款各一份 `.strict()` zod 字典校验后落库。
- [ ] **服务**:`src/games/minigames/{luckywheel,chohan}.ts`(纯函数 + 奖金表 + 返还率)· `src/games/minigames/engine.ts` · `src/lib/provablyFair.ts` 加 `floatStream` · `src/lib/minigameConfig.ts`(纯读)· `src/lib/minigameAdmin.ts`(汇总 + 列表)· `adminReports.ts` 补源 · `scheduler.ts` 清理补表 · `configAudit.ts` 两条 · 画像 / 评级 / 玩家价值报表按 §3.9 第 1 条改 · 风控两项按 §3.9 第 2 条传金额 · `wallet/history` 游戏名映射。
- [ ] **接口**:`POST /api/minigames/[code]/play` · `GET /api/minigames/[code]/state`(配置 + 最近局 + 种子承诺;已轮换的局给种子原文)· `POST /api/minigames/[code]/verify`(无状态重算,照现有 `/api/games/[game]/verify`)· `PUT /api/admin/tenant` 的 zod 加 `minigames` 块 · `GET /api/admin/minigames/stats` · `GET /api/admin/minigames/rounds`。限流照 `play` 路由 `ipRateLimit`。种子轮换复用 `/api/games/seed/rotate`。
- [ ] **后台 UI**:`src/app/admin/minigames/`(§3.6)。
- [ ] **玩家 UI**:`src/app/(promo)/minigames/page.tsx` · `src/app/minigames/[code]/page.tsx` · `src/components/minigames/{luckywheel,chohan}/**`(移植)· `promoRoutes.ts` / `PromoNav.tsx` ICONS / `(promo)/layout.tsx` flags · `gameRoutes.isBettingPath` · `trackPaths.ts`。
- [ ] **权限 / 导航**:`permissions.ts` 营销组连续区加一行 · `AdminShell` ICONS。
- [ ] **依赖**:`framer-motion`、`three`(+ `@types/three`)。发布说明会自动算出「装依赖」。
- [ ] **测试 / 守卫**:见 §8;同批要改的既有测试:`promoHub`(五项→六项、`PromoFlags` 字面量)· `checkinSwitch`(同一字面量)· `memberCenter`(URL 清单)· `trackPaths` · `playerNav`(沉浸页用例表)· `roundNoWiring`(写入点数)· `adminMenu`(营销组数组)· `inGameTopup`(第四处)· `playerFontScale`(扫描面加例外目录 CSS)· `loginAlert`(配置键登记)· `betLimits`(下注入口登记)· `riskEvalSignal`(风控出错调用点登记)· `scripts/roundno-backfill.ts` 的 `LINE_LABEL`(按枚举穷举,加 `MINIGAME` 不补即 typecheck 红)· 180 天清理若用裸 SQL 删除,登记进 `scripts/rawSqlTenantScopes.mjs`。
- [ ] **文档**:`product-architecture.md`(D 段加「营销小游戏」✅)· 「幸运转盘 / 宝箱」四处:转盘标已交付、宝箱拆出单列(推翻项 7)· `flows.md`(小游戏下注链路 + 「刻意不进营销」)· `data-model.md` · `modules.md` · `change-map.md`(「新增营业额来源表」行加一句:`MiniGameRound` 刻意不挂营销消费方,理由指本 PRD)· `features.gen.py` + `npm run features` · `knowledge-base-player.md`(两款规则,不写具体数值)· `roadmap.md`(刮刮乐进任务池,附 §2 结论)· `decisions.md` ADR · 附录 A 全部规则文本 · `docs/prd/2026-09-11-promo-hub.md` 指针(推翻项 1)· `CHANGELOG`。

## 6. 数据 / 隐私 / 合规

- 局表存 `serverSeed` 原文,与 `GameRound` 同口径:未轮换前**不许**经任何玩家接口返回(最近局接口只对已轮换的局给原文)。
- 无新密钥、无新 env。
- 真金玩法:随牌照 / RNG-RTP 认证清单(`compliance.md`)一并送审,两款返还率在帮助文案里公示。

## 7. 风险与回滚

- **资金**:最大风险是「漏了一处计入营销」→ 已用独立表结构性规避,E2E 逐条断言。其次是随机数落点偏差 → 纯函数单测跑长程返还率(百万局,容差内)。
- **敞口**:转盘单次最高派彩 50 × $1,888.88 = $94,444,受租户最高派彩上限预检拦(平台默认 $100,000)。
- **回滚**:关开关即停(不用发版);代码回滚后表与枚举值留着无害。枚举值一旦被写入就不宜删(`db push` 会判破坏性),回滚时保留。

## 8. 测试要点

- **单测**:两款纯函数的返还率(长程)、`floatStream` 第 0 块等价、骰点 / 扇区分布、筹码与档位校验、开关读取「没配 = 关」、`params`/`result` 字典 `.strict()`、闸对齐守卫、「小游戏引擎不许出现 `recordWagering` / `vipXp` / `betSettled` / `gameRound.create`」(负向断言走 `regionFrom`,锚丢即炸)、CSS 作用域与关键帧前缀、依赖只在例外目录 import。每条守卫写完当场证伪。
- **E2E**(`betting_test`,自建夹具租户,跑完删):`scripts/e2e-minigames.ts` —— §4 的开关、两款下注、不计营销(含补漏任务)、单笔上限、冻结、隔离、验证复算、经营报表小游戏项 = 局表投注 − 派彩、画像按 §3.9 的决定。挂进回归聚合器(`regressionCoverage` 会数)。
- **实机**:§4 最后三条。

## 9. 定稿前自查

- [ ] 正确性/资损:同事务落局 + 号 + 账;重投 = 新一局(合法);并发由 `SeedState` 行锁串行化。
- [ ] 与既有重叠:§0 每个「复用」真的复用;唯一刻意并存的一处(§3.1)三样写全。
- [ ] 改动点连带:§5 已对着真实代码核过(枚举 `RoundNoSource` 现为三值 · `SeedState` 结构 · `configAudit.GATES` · `roundSearchOf` 的 `elsewhere` 分支 · `floatsFromHmac` 只出 8 个数)。
- [ ] 边界/权限/隔离:筹码非法、档位非法、次数非法、开关关、跨租户验证 → 各有拒绝。

## 10. 接受的风险

| 提出的问题 | 为什么不解决 | 什么条件下回来处理 |
|---|---|---|
| 风控「下注频次」不数小游戏 | 小游戏单注封顶低(猜单双 $50),刷频次的收益有限 | 出现小游戏刷量案例 |
| 风控「过账套现」的已投注额不含小游戏 | 方向保守:只玩小游戏的人提现会**更容易**被标记,不会漏标 | 运营反馈误标多 |
| 平台 RTP 异常、跨租户质量对比、画像活跃天、全站实时注单推送、后台注单页、「我的数据」不含小游戏(勘误 2026-10-05:租户侧「游戏报表」**含**小游戏,单独一组,见 `docs/prd/2026-10-05-game-report.md` §3.1) | 这些读方都取自 `GameRound`,补源会把小游戏拖回 §3.1 要避开的那张表的读方族;本期只补经营报表一处 | PO 要求某一面显示小游戏 |
| 转盘每抽都有奖、最低奖额低于档价 | 原设计如此(「抽中了但亏」是这类玩法的常态),PO 定原数字 | PO 改奖金表 |
| 优惠中心 375 屏六标签需横滑 | 已有横滑 + 渐隐 + 当前项入视兜底 | PO 要求一屏放下(改名或合并标签) |
| 后台首页:GGR 含小游戏,同页注数 / 活跃人数不含 | 首页注数与活跃取自局表,补源会把小游戏拖进局表读方族;页面上两类数字本就来自不同口径 | 运营反馈首页数字对不上 |
| 协助找回密码用最近的自研局做身份核对,看不到小游戏 | 只玩小游戏的玩家少,可改用其他核对项 | 客服反馈核对不到 |
| 小游戏限流按 IP 每分钟 300 次(原工程按玩家 2 秒 8 次) | 与自研游戏同一口径,够用 | 出现脚本刷局 |
| AI 客服数据接口 `supportDataApi.queryOrders` 查不到小游戏的注 | 它只查三个注单源;客服可在交易记录与后台「小游戏」页按注单号查 | 客服反馈查不到小游戏单 |
| 小游戏与自研游戏共用一条 nonce 序列 | 复用现成的种子 / 轮换,不另建种子表;复算按局记录的 nonce 进行,序列跨表不影响公平性证明 | 需要按游戏独立审计 nonce 连续性 |

## 附录 A · 规则文本改动(PO 过目)

**`CLAUDE.md`** —— Coding Rules「玩家端:颜色用 `--au-*` 令牌(不写裸十六进制)」行尾加:「(例外:营销小游戏游戏页,见 ADR-<号>)」。Tech Stack「Do NOT introduce」两行,改为:
> - CSS-in-JS / styled-components —— 全站 Tailwind(**例外**:营销小游戏游戏页 `src/app/minigames/[code]/**`、`src/components/minigames/**` 保留原设计的手写 CSS,选择器必须在根类之下,见 ADR-<号>)
> - Redux / 其他状态管理库 —— 现有 React 状态足够(framer-motion / three 仅限营销小游戏目录,同上 ADR)

**`.claude/rules/frontend-aurora.md`**:
- 标题「首页那份静态稿(2026-08-16 起唯一的例外)」→「首页那份静态稿(2026-08-16 起的例外之一;另一处见「营销小游戏」)」;
- 新增一节「营销小游戏(2026-09-19 起的例外)」:范围 · 允许 / 不允许清单(同 §3.5)· 作用域守卫名 · 「列表页不在例外内」;
- 弹窗那条「三处」→「四处」,补一句:营销小游戏页(同理由,`test/inGameTopup.test.ts` 钉)。
- 优惠中心各节「五页 / 五个标签」→「六」,并注明第六个是「小游戏」、375 屏靠横滑;「个人中心 + 优惠中心合计 15 个地址」→ 与 `test/memberCenter.test.ts` 同批改后的真值。

**`src/games/CLAUDE.md`** —— 「新增自研游戏:复用通用引擎…」后加:「例外:营销小游戏(`src/games/minigames/`)刻意另起薄引擎、写独立局表,为的是结构上不进打码 / 返水 / 返佣 / VIP / 活动;下注闸与通用引擎对齐由守卫钉住。见 PRD `2026-09-19-minigames-wheel-chohan` §3.1。」

**`docs/design-system.md`**:§4.6 禁止清单与 §7「不在范围」各加一行指向上面那节。
