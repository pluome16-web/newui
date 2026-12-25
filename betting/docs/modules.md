# 模块地图(代码在哪)

接到需求时:先在此表找到所属模块,直接跳到它的"模型 / 服务 / 接口 / 页面 / 权限"。改动逐层清单见 `change-map.md`;运行时链路见 `flows.md`。

> 规模计数与 `src/lib` / `src/integrations` 文件全清单见**文末自动生成块**(勿手写计数,已由 `npm run docs:sync` 维护)。约定见 `CLAUDE.md` 与 `.claude/rules/`。

---

## 1. 多租户(Tenancy)
- 模型:`Tenant` `TenantDomain`
- 服务:`src/lib/tenant.ts`(按 Host 解析;`tenantBrandName` / `tenantLogoUrls` 品牌回退)、`adminHost.ts`(后台域名分离)
- 接口:`/api/admin/tenants*`、`/tenants/[id]/{config,domains,games}`;`/api/admin/tenant`(本租户设置 GET/PUT)、`/api/admin/tenant/logo`(POST 上传 / DELETE 清除,`slot=wide|mark`,≤256KB)
- 品牌 logo:图片复用 `GameImage` 通用存储,`tenant.config.{logoWideId,logoMarkId}` 只存 id;玩家端顶栏行一:桌面用 wide、移动用 mark,任一未配置回退品牌名文字 / 首字母方块(桌面侧栏已于 2026-07-25 删除,两个槽都仍有消费者)
- 页面:`admin/tenants`、`admin/config`「基础设置」Tab(`SettingsForm`,含两个 logo 槽)。
  平台「租户对比」页(`platform/compare` + `/api/admin/tenants/compare`)已于 2026-09-15 删除,
  `platformReports.ts#tenantHealth` 本体未删(仅 `scripts/e2e-lottery-history.ts` 仍调用)
- 权限:`tenants.manage`(平台专属);本租户设置与 logo `settings.manage`

## 2. 玩家认证与账户(Player Auth)
- 模型:`User` `Session`
- 服务:`auth.ts`(密码/当前用户)、`session.ts`(Cookie 会话)、`captcha.ts`、`totp.ts`(2FA);`playerStats.ts`+`playerStatsPeriods.ts`(「我的数据」统计,account 页 `StatsCard` 消费)
- **取登录玩家有两套函数,别用错**(`auth.ts`,判定在 `playerAccessSpec.ts`;v2-features X1,2026-12-25):
  - `getCurrentUser` / `requireUser` —— **默认用这个**。站点停用 = 当未登录。
  - `getUserEvenIfSiteSuspended` / `requireUserEvenIfSiteSuspended` —— 站点停用时仍认人,**只给**外壳、退出登录、看余额与流水、提现、收款地址、支付密码、改登录密码、安全中心读状态、会话管理、/v2 个人中心用。/v2 页面的登录闸对应 `signedInHere` / `signedInEvenIfSuspended`。
  - `isSignedInOnSuspendedSite` —— 只回是 / 否,登录页与大厅用来决定去处,拿不到玩家数据。
  - 改登录密码是「不许改资料」的唯一例外(余额还在站里,玩家得能保住账号);改邮箱、两步验证仍拒绝。
  - 名单在 `test/suspendedSiteAccess.test.ts`,多一个少一个都红;要加先找 PO。
- 服务(新版 /v2「我的 · 数据概览」两列,2026-12-21 X16):`playerRewardColumnsSpec.ts`(「返水返佣」「彩金优惠」按账本 `metadata.reason` 归列 + 归桶,纯层;返水家族取自 `ledgerCategorySpec.REBATE_CREDIT_REASONS`)· `playerRewardCredits.ts`(读侧:玩家 USER 账户分录按窗口一条聚合查询,`src/app/v2/me/page.tsx` 消费;PRD `2026-12-21-v2-me-two-columns`)
- 接口:`/api/auth/{register,login,logout}`、`/api/captcha`、`/api/account/{profile,username,password,payment-password,2fa/*,sessions,sessions/revoke}`、`/api/account/stats`(我的数据)
- 页面:`account`(「我的」)、`account/security`(安全设置行页);`login` / `register` 已降级为 → `/?auth=…` 的服务端重定向(登录注册走全局 `AuthModal` 弹窗)
- 权限:玩家自助(无后台权限)

## 3. 后台账号与权限(Operator RBAC)
- 模型:`Operator` `AdminRole` `OperatorSession`
- 服务:`adminSession.ts`(会话+`hasPermission`/`isTenantSuper`)、`adminScope.ts`(`tenantFilter`/`accountScope`/`isPlatform`)、`permissions.ts`(权限目录+菜单)、`adminHost.ts`
- 接口:`/api/admin/auth/{login,logout}`、`/api/admin/operators*`、`/api/admin/roles*`
- 页面:`admin/operators`、后台壳 `admin/AdminShell.tsx` + `admin/layout.tsx`
- 权限:`operators.manage`;平台/租户超管见 `.claude/rules/multi-tenant-isolation.md`

## 4. 钱包与账本(Wallet / Double-entry Ledger)
- 模型:`Account` `JournalEntry` `Posting` `Transaction`
- 服务:`ledger.ts`(`postJournal`/`getOrCreateAccount`/余额/流水)、`money.ts`(BigInt 换算)、`api.ts`(BigInt 安全 JSON)
- 接口:`/api/wallet`、`/api/wallet/history`
- 页面:`wallet`(`WalletClient`)
- 红线:`.claude/rules/money-and-ledger.md`

## 5. 充值(Deposits)
- 模型:`DepositOrder` `DepositAddress` `ChainCursor` `AddressIndexCounter` `SettlementBatch` `SettlementLine`
- 服务:`deposits.ts`(法币建单/`creditCryptoTransfer` 地址驱动幂等入账/`getOrCreateDepositAddress` HD 派生/确认入账/冲正)、`networkSpec.ts`(**纯规格单一数据源**:链/币/合约/确认数/派生路径/signer env;无 server-only)、`networks.ts`(在 networkSpec 上叠加 env 覆盖 → 运行时注册表 + testnet 门禁)、`hdWallet.ts`(ethers 从 xpub 派生 EVM+Tron)、`custody.ts`(租户 xpub/握手/启用链/live 判定)、`secretBox.ts`(xpub AES-GCM 加密)、`rates.ts`(汇率·桩)
- 部署指南(文档自动同步):后台页 `admin/deployment-guide`(`DeploymentGuideClient`:实时链表 + 本租户配置就绪进度 + 步骤/signer env/命令)、API `/api/admin/deployment-guide`;`docs/tenant-crypto-deployment-guide.md`(可打印版,链表由 `docs/deployment-guide.gen.ts` 在 prebuild 从 `networkSpec.ts` 生成 → 改一处,代码/网页/文档三方同步)
- 扫链/回溯的判定层:`chainScanSpec.ts`(**纯层**:`tronCursorAdvance` 决定这一轮该不该推进游标 —— 没翻干净就不推进;`tallyRescan` 决定每一笔算哪一栏 —— 低于最低额不许并进「已入账」。两条原来长在要打网络的文件里,零断言)
- TRON 按回执逐笔入账(2026-09-29 T8i):`tronDepositIntake.ts`(扫链 `scanTron` 与重扫 `rescanTron` 共用:TronGrid 行 → 已有着落不拉回执 → 过 `tronThrottle` 拉回执 → 逐笔调 `creditCryptoTransfer`,键 `交易号#回执下标`)、`tronDepositSpec.ts`(**纯层**:新键格式 · 按件数抵扣旧键单 · 被串旧单拦截 · 已有着落判定);回执日志解析 `tronRead.tronTransfersOfLogs` 与出款确认共用一份
- 集成:`integrations/chainWatcher.ts`(EVM via Alchemy `getLogs` / Tron via TronGrid,按 USDT 合约过滤 Transfer;游标续扫;生产禁 testnet)、`integrations/payments.ts`(PSP 桩)
- Worker:`scripts/worker.mjs`(`npm run worker`,轮询内部 tick + 心跳;两条循环 = 扫链 + 全部定时任务。2026-09-12 由 `watch-chain.mjs` / `npm run watch:chain` 改名)
- 接口:`/api/wallet/{deposit,deposits}`(deposit GET 返本租户 live 链、POST 按链取地址/法币下单)、`/api/admin/deposits*`、`/api/admin/deposits/manual-credit`、`/api/admin/custody`、`/api/admin/custody/addresses`(归集清单)、`/api/internal/watch`(tick,`WATCH_TICK_SECRET`)、`/api/admin/settlements`、`/api/integrations/payments/[channel]`
- 页面:`wallet`(选链充值弹窗)、`admin/config`「加密托管」Tab(`CustodyForm`)、`admin/deposits`、`admin/reconciliation`
- 权限:`deposits.view` `deposits.review` `recon.manage`;托管配置 `settings.manage`
- 红线:自托管**私钥永不上平台**(仅存加密 xpub);testnet 价值隔离(生产禁 testnet);详见 `docs/prd/2026-07-03-crypto-deposit.md`
- 流程:`flows.md#充值`

## 6. 提现(Withdrawals)
- 模型:`Transaction`(type=WITHDRAWAL;`status` 含 PROCESSING;加密出款 `network`/`toAddress`/`txHash`/`payoutStatus`/`payoutError`);`WithdrawalAddress`(提现地址簿);配置 `tenant.config.withdrawal`
- 地址簿:`withdrawalAddresses.ts`(按链家族保存/归一化;白名单**成员资格**判定;冷静期要的两件取数 `isAddressAcknowledged` / `recordFirstWithdrawalAddress`;列表 `listAddressBook` 随行下发冷静期状态)+ 页面 `(member)/wallet/addresses` + `/api/wallet/addresses`
- 收款地址黑名单(2026-09-21 T51):判定纯层 `blockedAddressSpec.ts`(**无 IO、无 `server-only`**:**地址规范化 `normalizeAddress` 全站唯一一份**、网络识别、原因校验、玩家话术与审计动作名)+ 读写 `blockedWithdrawalAddresses.ts`(表 `BlockedWithdrawalAddress`,每条查询带租户;添加 / 移除与审计同事务)+ 闸在 `withdrawals.ts#assertWithdrawalLimits`(**排在冷静期之前**)与 `withdrawalAddresses.ts#addAddress`(绑定门)+ 后台 `admin/withdrawals/BlockedAddressesSection.tsx`(独立页 `admin/withdrawal-blacklist`,2026-09-22 从「提现规则」页拆出)与 `api/admin/withdrawal-rules/blocked-addresses`
- 新收款地址冷静期:判定纯层 `withdrawalCooldownSpec.ts`(**无 IO、无 `server-only`**,提现闸与地址簿列表共用这一份)+ 闸在 `withdrawals.ts#assertWithdrawalLimits`(2026-09-20 T53:与白名单脱钩、默认 24 小时;**判定不在 `assertWithdrawableTo` 里了**,但路由对那个函数的调用要留着 —— 它是全仓唯一调用点,删了白名单整条消失)
- 规则形状与默认值:`withdrawalConfigSpec.ts`(**纯层,无 `server-only`** —— 服务端与后台「提现规则」表单**共用这一份**;表单是客户端组件,引不动带 `server-only` 的 `withdrawals.ts`,2026-08-31 之前它自己抄了一份默认值,两份漂了之后一保存就把「必须支付密码」这道闸真关掉,详见 CHANGELOG 同日条目)
- 服务:`withdrawals.ts`(申请即扣冻结/审核/拒绝退回;approve/reject 原子抢占防双花;`riskReview` + `ackRisk`;幂等 `idempotencyKey`;手续费 `EXTERNAL→HOUSE`;`requirePaymentPassword`;配置**解析** `withdrawalConfig()` 在这里,默认值不在)
  - **加密链上出款(方案 T,平台零私钥)**:approve 对加密提现→`PROCESSING`+`payoutStatus=QUEUED`;`markPayoutSent`(原子 QUEUED→SENT+txHash)/`confirmPayout`(SENT→COMPLETED,幂等)/`failPayout`(全额退:net EXTERNAL→USER + 手续费 HOUSE→USER;仅未广播或证明失败)/`availablePayoutNetworks`(启用 ∩ `isNetworkAllowed` ∩ EVM);审核判定复用 `risk.ts` 提现规则 ∪ `cryptoAutoApproveMaxUsd` 上限
  - 出款确认:`integrations/payoutWatcher.ts#confirmPayoutsOnce`(per-tenant RPC 拉 receipt + 校验 ERC20 Transfer `to/token/amount≥net` + 确认数;receipt=0→退款),并入 `/api/internal/watch` tick
  - **M2 自动出款**:`claimQueuedPayouts`(原子领取 `Transaction.payoutClaimedAt` TTL 防双签)/`releasePayoutClaim`;租户 signer(`scripts/payout-signer.mjs`,持金库私钥自动签发)经 `/api/internal/payouts`(secret 鉴权)拉取→广播→回报;secret 存 `custody.payoutSecret`(加密)
  - **防重复打款链上探针**:`payoutProbe.ts#findExistingPayoutTx`(分页 `eth_getLogs` 扫链找已广播的 Transfer)—— `claimQueuedPayouts` 对 stale 重领、`failPayout` 对已领取 QUEUED 退款前先查链,命中则恢复标 SENT 不重发/不退款(资金审计加固,见 CHANGELOG)
- **活动带来的出款条件(2026-09-11)**:模型 `PromoWithdrawalHold`(`(tenantId, grantKey, kind)` 唯一);判定口径 `promoWithdrawalSpec.ts`(**纯层,无 `server-only`** —— 三种义务拦不拦人、玩家看到哪句话、运营看到哪句话都在这里跑得出来);落地与查库 `promoWithdrawalHolds.ts`(`createHoldsInTx` 与发钱同事务 / `evaluateHolds` 只读判定 / `sweepHolds` 游标分批清理 / `releaseHold` 带原因解除)。**挡人的闸只有一处**:`withdrawals.ts#assertWithdrawalLimits`,与每笔限额同一个choke point —— 另开一条判定就等于两套口径。稽核标记走 `risk.ts#markPromoReview`,接口 `/api/admin/users/[id]/withdrawal-holds`(GET 列表 / POST 解除),清理任务 `promo-holds-sweep`
- 接口:`/api/wallet/withdraw`(GET 返 payout 网络;POST 收 network+toAddress / 法币 payoutCurrency)、`/api/admin/withdrawals`(GET 队列;POST `approve`/`reject`/`payout-sent`/`payout-fail`)、`/api/internal/payouts`(M2 signer:GET 领取 / POST sent|release)、`/api/admin/custody`(存 payout secret)、`/api/admin/tenant`(withdrawal 配置含 payoutNetworks/cryptoAutoApproveMaxUsd)
- 页面:`wallet`(`WalletModals` 提现选网络+地址;`WalletClient` 历史「打款中」状态)、`admin/withdrawals`(`WithdrawalsManager`:审核 +「打款中」出款队列 + 回填 txHash/退回 + txHash 浏览器链接)。提现规则(`WithdrawalRulesForm`:限额/费率/审批/白名单)在独立页 `admin/withdrawal-rules`(2026-07-25 拆出);收款地址黑名单(`BlockedAddressesSection`)在独立页 `admin/withdrawal-blacklist`(2026-09-22 从提现规则页再拆出)。**出款网络与打款方式不在它那里** —— 2026-09-02 搬到 `admin/config` 的资金托管 · 提现(`CustodyForm`),与出款地址、签名密钥同处一页
- **玩家「资金保护态」(部分冻结,2026-09-06 T08)**:判定纯层 `fundsHoldSpec.ts`、
  IO 层 `fundsHold.ts`(`User.fundsHoldReason/At/By` 那三列的**唯一读写入口**,守卫钉着)。
  读方:`withdrawals.requestWithdrawal` 开头 · `ehDeduct` / `cgBet` 幂等短路之后 ·
  `games/engine.playGame` / `lottery.placeBets` 下注事务内紧跟 `assertUserActive`(2026-09-19 补)·
  后台 `UsersManager` 一列 + `Profile360Drawer` 一格 + 玩家 `(member)/account` 一行。
  写方三处:`enterUnanchoredHold`(无锚入账超阈,T07)· `clearFundsHoldOnCredit`
  (`deposits.ts` 三条入账路径**各接一次**,抵平自动解除)· `releaseFundsHold`(后台人工,
  `users.manage` + 原因必填 + 审计)。链路与已知缺口见 `docs/flows.md` 同名小节。
- 权限:`withdrawals.view` `withdrawals.review`;规则配置 `settings.manage`
- 红线:自托管**私钥永不上平台**(租户签名);重复打币/超时双付/伪造 txHash 防线;详见 `docs/prd/2026-07-04-crypto-withdrawal.md`
- 流程:`flows.md#提现`

## 7. 自研游戏(In-house, provably fair)
- FGG 原型演示厅:`src/lib/fggPrototypeCatalog.ts` 给 `gameBrowse.ts` 提供固定 12 款服务端演示目录；电脑卡片由 `components/lobby/GameTile.tsx` 展示原型角标/图案，点击到 `public/fgg-demo.html`，不经过真实下注接口。
- 模型:`GameRound` `SeedState`
- 服务:`provablyFair.ts`(HMAC 引擎)、`games.ts`(上下架/路由 `gameHref`/卡片图+分类三层解析);`gameImage.ts`(上传校验+存库);`gameCategories.ts`(内置分类惰性建行 + 租户覆盖→平台指派→内置默认解析);`src/games/`(`engine.ts` 通用结算、`dice.ts`、`registry.ts`、`defs/`);`betResultSchemas.ts`(每局结果的字段字典单源:自研/彩票/三方分流 + 写入点强制校验,地基批 2);`trackPaths.ts`(页面浏览埋点的路径归一化+白名单,纯判定)、`analyticsArchive.ts`(超保留期 telemetry → UserDayStat 日聚合后删除,按档位过滤;地基批 3);`profileSnapshot.ts`(画像每日快照:原始指标值 + 档位历史,noData 显式 null)、`featuresExport.ts`(训练集导出的纯判定:数据泄漏闸/列头/近似特征清单;地基批 4);`promoDryRun.ts`(规则预演:拿历史事件回放算命中/金额,只读零副作用;地基批 5);`churnRisk.ts`(流失风险打分:系数为数据、逐项给理由、含 lift 评估;基线口径未训练)
- 接口:`/api/games/[game]/{state,play,verify}`、`/api/games/seed/rotate`、`/api/feed`(`?big=1` 服务端大奖筛选)、`/api/games/image/[id]`(读图,强缓存)、`/api/admin/games/[code]/{image,category}`(平台默认/租户覆盖,双角色路由)、`/api/admin/game-categories*`(分类 CRUD)
- 页面:大厅 `page.tsx`、`games/[game]`
- 权限:`rounds.view`(记录)、`games.manage`(上架)
- 流程:`flows.md#投注结算`;红线:`src/games/CLAUDE.md`

## 8. 三方游戏(多 Provider / Seamless wallet)
- 模型:`ProviderGame` `ProviderGameToken` `ProviderTransaction`;商业结算 `ProviderDailyStatement` `ProviderSettlement`
- 服务:`providerGames.ts`(目录/启动 token);`src/integrations/cryptogame/{client,signing,wallet}.ts`;`src/integrations/elitehubz/{catalog,client,spec,wallet}.ts`(聚合商:目录同步 + 五动词无缝钱包 + 签名);`src/lib/cryptogameRecon.ts`(对账)、`src/lib/cryptogameSettlement.ts`(商业结算)、`src/lib/providerReconcile.ts`(**供应商无关**的逐笔勾对判定层:四类差异,纯函数)+ `src/lib/elitehubzReconcile.ts`(EH 的取数与落库)+ `src/lib/elitehubzReconcileSpec.ts`(交易号拼法与局键,纯层)、`src/lib/elitehubzOrders.ts`(EH 第二份账拉取与冻结)、`src/lib/gameLimits.ts`(单笔上限,每条下注路径都挂);`gameAggregator.ts`、`launch.ts`(按 `game.provider` 派发适配器,分发表在 `providerRegistry.ts`:供应商 → 聚合器 + 目录同步函数,与 `lib/providerCapabilities.ts` 纯表键集相等,守卫钉住)
- 接口:`/api/integrations/cryptogame/wallet/[action]`、`/api/integrations/elitehubz/wallet/[action]`(无缝钱包)、`/api/admin/provider-settlement`(游戏方结算)
- 页面:`games/launch/[code]`、`src/app/games/provider/[provider]/`(厂商厅)、`src/app/games/providers.ts`(**厂商显示名注册表,唯一厂商字面量落点**,`test/gameHall.test.ts` 扫描钉住)、`src/app/platform/provider-settlement/`(游戏方结算,平台)
- 商业结算:**归日基准 = `ProviderTransaction.roundSettleTime` @ UTC+8**(双方据同一值独立归日,不按落库时间)
- 权限:`games.manage`、`rounds.view`

## 8.5 六合彩(Lottery)
- 模型:`LotteryDraw` `LotteryBet` `LotteryConfig`
- 服务:`src/lib/{lottery,lotteryConfig,lotteryPlayerSpec,lotteryReports,lotteryRules,lotteryTodo,lotteryTodoSpec}.ts`(独立开奖/结算链路,不共用 `engine.ts`;账本/闸门/打码/返水/XP/事件与自研同源复用)。`lotteryPlayerSpec` = 玩家首屏响应体的组装口径(纯模块,五行 / 生肖取期次快照、历史每期带自己的生肖年),`/api/lottery/draws` 只取数、原样返回它的产出。`lotteryTodo` = 「该有人来干活了」的唯一读侧(待录号 / 待审核的期数 + 有没有在售期),**租户首页「待你处理」与后台顶栏待办条共用它**(2026-09-11 T05,D-153);口径与文案在纯模块 `lotteryTodoSpec`(有单测)。`lotteryAdminView` = 后台两处展示口径(纯模块,2026-09-13 T08):赔率编辑器的生肖 / 五行标签按生效年份取(默认模板按今天、本期赔率按本期开奖日期,只组合 `resolveYearMappingByDay`,不另写判定)· 整期冲正成功提示按回包里的场馆解析失败次数出话术。后台「日期 + 时刻」输入按租户时区解释:组件 `src/components/admin/TenantDateTimePicker.tsx` + 换算纯函数 `src/lib/tenantWallTime.ts`(建期截止 / 开盘在用;开奖日期与年界是 UTC+8 日历日,**不用它**)。**历史开奖导入**(2026-09-13 T15):`lotteryHistory`(服务,`LotteryHistoryDraw` 唯一读写处:预览 / 导入 / 列表 / 改 / 删 / 玩家端取数;后台列表另只读已结算正式期次、与导入行合并)· `lotteryHistorySpec`(纯层:行解析、判重三类、生肖年只取运营年份映射 `requireYearMapping`、读写权限口径、后台列表合并排序 `mergeAdminHistory`)。**后台期次列表**(2026-09-13 T09):`GET /api/admin/lottery` 按 `view` 取 —— 期次管理一页(`lottery.listDrawsPage`,服务端分页)· 开奖管理全部待办(`listReviewQueueDraws`)· 注单页期号搜索(`searchDrawIssues`)· 配置页只取配置;口径在纯模块 `lotteryDrawListSpec`(view 解析、待办状态集合、精确命中排第一),**没有一个读口截到固定条数**。**玩法规则**(2026-09-13 T16):`lotteryRuleDoc`(服务,`LotteryRuleDoc` 唯一读写处:取原文 / 只问存在性 `hasRuleDoc` / 保存或清空)· `lotteryRuleDocSpec`(纯层:字数按码点、20,000 字上限与拒绝话术、只有空白 = 清空、读写权限 = `lottery.manage`)· `lotteryRuleMarkdown`(**全仓唯一一份 markdown 渲染配置**:允许元素清单无 `img`、不引 `rehype-raw`、链接只放行 http/https/mailto、标题降两级、表格套横滑壳;后台预览与玩家弹层都渲染它导出的 `LotteryRuleMarkdown`,`react-markdown` / `remark-gfm` 只许在这里被引)。接口 `api/admin/lottery/rules`(GET/PUT,`lottery.manage`)· `api/lottery/rules`(玩家点开时取原文,租户取会话);`api/lottery/draws` 带出 `hasRules`。页面 `admin/lottery-config/RulesTab.tsx`(配置页第三个页签)· `lottery/[code]/LotteryPlay.tsx` 的标题旁入口与 `RulesSheet`。**玩家「我的投注」**(2026-09-15,盘点 A1-08):原 `take: 100` 硬截断改服务端分页,期数 / 玩法 / 状态三个筛选都下推到 `GET /api/lottery/bets`(`offset`/`limit`/`issue`/`play`/`status` 查询参数);查询计划(REVERSED 与普通 VOIDED 要看期次表才分得出来,两步查询转 `drawId` 集合)收在纯模块 `lotteryBetsQuery.ts`(`planLotteryBetsQuery`,有单测)。组件 `LotteryPlay.tsx` 的 `MyBets` 自己管理分页状态:桌面(`≥lg`)表格 + 传统上一页/下一页,移动端底部抽屉卡片 + 下滑到底自动加载更多(`IntersectionObserver` + 「加载更多」按钮兜底)
- 接口:`/api/lottery`(bet/bets/draws)、`/api/admin/lottery`(draws/bets/reports/**todo-count** —— 顶栏待办条与侧栏角标的轻量读口,只取数不算口径;**history** —— 历史开奖导入的列表 / 预览 / 导入,`history/[id]` 改 / 删)
- 页面:`src/app/lottery/[code]/`(投注页)、`admin/lottery-draws`(期次管理:建期/本期赔率/开盘/封盘/作废/冲正)、`admin/lottery`(开奖管理:「开奖录入 / 审核」与「历史开奖」`HistoryTab.tsx` 两个页签;另放两页共用的 `LotteryShared.tsx` 与赔率编辑器 `OddsEditor.tsx`)、`admin/lottery-bets`(注单)、`admin/lottery-exposure`(盘中敞口看板,组件 `ExposureBoard.tsx`;口径在纯层 `src/lib/lotteryExposureSpec.ts`,取数在 `lotteryReports.drawExposure` / `drawExposureOptions`)与 `admin/lottery-reports`(期次数据报表:总览 `LotteryReportsClient.tsx`、单期复盘子页 `[drawId]/`、两页共用展示件 `reportShared.tsx`;口径在纯层 `src/lib/lotteryDrawReportSpec.ts`,取数在 `src/lib/lotteryDrawReport.ts`,2026-09-17 重做)、`admin/lottery-config`(彩种与限额、默认赔率模板)
- 权限:`lottery.manage`(建期/赔率/作废)、`lottery.enter`(录入开奖)、`lottery.review`(审核结算)
- 流程:`flows-lottery.md`(2026-09-21 起从 `flows.md` 拆出的分册;`flows.md` 里原位置只留指针)

## 9. 营销与奖金(Marketing / Bonus)
- 模型:`PromoRule` `RewardGrant` `RewardBudget` `BonusGrant` `PromoCantDo` `PromoWithdrawalHold`(`Campaign` 只剩历史档案 + 迁移产物预算账本)
- 服务(单轨,2026-07-24;2026-08-01 扩入投注触发):`promoEventInput.ts`(**纯模块**:事件 payload → 求值输入,判别式 deposit/bet,非 USD fail-closed)、`promoExecutor.ts`(EVENT:充值 + 投注,按事件型短路后再做业务查询)、`promoSweepExecutor.ts`(返现 SWEEP)、`promoInvocationExecutor.ts`(手动 INVOCATION)、`promoBlocks.ts`(**纯模块**:积木台的判定层 —— 轨道 / 积木目录 / 积木图 ⇄ 配置无损互转 / 预检 / 改动 diff;**2026-09-11 取代了已退役的 `promoTemplates.ts` 模板层**)、`promoCopy.ts`(**纯模块**:玩家侧限领等文案判定,客户端组件与守卫共用)、`bonus.ts`(打码/转入/没收 `grantBonusInTx`/`recordWagering`)、`cashback.ts`(净亏聚合+population provider)、`promoWithdrawalSpec.ts`(**纯模块**:出款条件的判定口径,见 §6)、`promoWithdrawalHolds.ts`(义务落地/判定/清理/解除)、`campaigns.ts`(只读档案)
- 接口:`/api/admin/promo-rules`(+`[id]`、`[id]/grant` 手动发放)、`/api/admin/bonus-grants*`、`/api/admin/reward-budgets`、`/api/account/bonus`(GET 奖金摘要);**返现由调度 job `promo-sweep-settle` 触发,不走 HTTP**;Banner:`/api/admin/banners*`(CRUD+move 排序,`banners.ts`)
- 页面:`admin/promo-rules`(营销活动 —— 列表 + **积木台**:`PromoBuilder`/`BlockEditor`/`BuilderRail`/`AiBar`,原型件 `docs/prototypes/2026-09-11-promo-block-builder.html`)、`admin/reward-budgets`(营销预算)、`admin/bonus-grants`(奖金发放记录)、`admin/banners`(首页轮播 Banner 配置)、`bonus`(玩家奖金中心页,渲染 `BonusPanel`;2026-09-11 起是优惠中心的「奖金」标签,在 `src/app/(promo)/`)
- 权限:`marketing.manage`
- AI 起草(2026-08-08 起两代并存,v2 在 AI 批 5 删除):
  - **v3(spec 直生成)**:`specFieldMeta.ts`(**零依赖叶子**:DSL 字段元数据 + `knownPath` / `canonPath` 路径归一,回读/知识卡/追问卡片/逐项确认四处共用)、`specReadback.ts`(**纯**:配置 → 人话块)、`specConfirm.ts`(**纯**:回读的每一行 → 一条待确认项 + 原话核对 + 就地改值;清单事实源就是回读,新增 DSL 字段自动进清单)、`promoSpecDraft.ts`(**纯**:知识卡按注册表生成 + 输出契约校验 + 自修判定;校验一律委托 `parseRuleSpec`)、`llm/prompts/specDraft.ts`(提示词 + 消息组装)、`llm/prompts/extractJson.ts`(剥代码块围栏,各提示词共用)、`promoSpecDraftService.ts`(编排:调唯一出口 → 红线不自修 / 写错重写 ≤2 轮 → 留痕 → 「做不到」落台账)
  - 「做不到」台账 `PromoCantDo`:接口 `/api/admin/promo-cant-do`(GET,**租户自见**);平台侧只在 `/api/admin/tenants/[id]/config` 返一个 `promoCantDoCount` 聚合数,**不给原文**
  - 接口:`/api/admin/promo-rules/ai-draft`(POST,v3);`/api/admin/promo-rules/draft`(POST,v2,批 5 删)
- AI 起草的入口(2026-09-11 起):积木台顶部那一行输入框 `AiBar.tsx` —— 运营说一句话,AI 把积木摆上画布,**它没把握的那几块是黄的**,运营点过才变白。原来的对话面板(左对话 + 右回读 + 逐项确认清单)随积木台整体退役,逐项确认的载体从清单换成画布上的黄积木(D-3);判定仍走 `specConfirm.confirmItems`,没变的是「运营原话里没说过的每一项都要他单独点头」。「AI 说做不到」台账在列表页抽屉,平台侧只在租户配置面看到一个条数
- 玩家侧条款:`promoPlayerTerms.ts`(**纯 + 客户端安全**:活动条件 → 玩家话,泛化兜底 + 少量改写;`player.*` 刻意不渲染)。`promoPlayer.ts` 调它产出 `terms.eventTerms`,`/promotions` 卡片「参与条件」块**逐条渲染不截断**(守卫 `test/promoPlayerTerms.test.ts`)
- 活动时刻的新加坡时间显示:`singaporeTime.ts`(**纯 + 客户端安全**:`sgDateTime` / `sgDay`,固定 UTC+8,PO D-673 ⑤ · D-712)。旧活动页 `/promotions` 的「截止 YYYY/MM/DD」与 /v2 优惠页 `offersView.ts` 的 `v2OfferSgTime` / `v2OfferSgDay` 都只调它,两页同一条活动日期同一份切日口径(守卫 `test/promoSgDate.test.ts`)。与 `siteTime.ts`(按租户时区)刻意分开
- 「距上次充值 / 登录天数」不能配在哪些触发上:`promoSinceLastSpec.ts`(**纯 + 客户端安全**,X24)。触发 × 字段 → 拒绝原因的唯一一张表;`promoRules` 的保存校验、`promoBlocks` 的面板可放范围与预检都问它。
- 活动起止日 ↔ 时刻:`promoWindowDays.ts`(**纯 + 客户端安全**,X21 · PRD `2026-12-22-promo-window-tenant-days.md`)。`windowFromDays`(租户时区「开始日 00:00 / 结束日**次日** 00:00」,积木台设置弹窗是唯一写入点)与 `windowDays`(按日显示,结束日 = 结束时刻减 1ms 那天)是唯一一对;积木台底栏 / 右栏 `promoBlocks.graphSummary` / 回读卡 `specReadback` / AI 确认清单 `specConfirm` / 申请拒绝运营文案 `promoApplicationExec` / 后台列表「已到期」都只调它(时区取 `useAdminTime().tzOffsetMin` 或租户行)。玩家两页按新加坡时间显示截止,结束一侧经 `singaporeTime.sgEndShownAt`(减 1ms)。换算只经 `tenantWallTime.wallToInstant` / `cashbackPeriods.tenantDayKey`,不另写偏移算术(守卫 `test/promoWindowDays.test.ts`)
  - **v2(挑模板填参数)已于 2026-08-08 批 5 整体删除**(三个 lib + 提示词 + `/draft` 路由 + 其 E2E);共用的 `extractJson` 提前搬出,所以删的是整文件而不是挖空
- 全貌/进度:`marketing.md`;流程:`flows.md#奖金`(充值奖金触发一节 2026-09-25 起拆到分册 `flows-promo-trigger.md`,`flows.md` 原位置留指针)

## 10. 通知与公告(Notifications)
- 模型:`Notification` `NotificationRead` `Announcement`
- 服务:`notifications.ts`
- 接口:`/api/notifications`、`/api/announcements`、`/api/admin/notifications*`
- 页面:`notifications`、`admin/notifications`、`components/AnnouncementBanner`、`NotificationBell`
- 权限:`notifications.manage`

## 11. 风控与审计(Risk / Audit)
- 模型:`RiskFlag` `AuditLog`
- 服务:`risk.ts`(可配置规则 `riskRules`;处置按场景固定 —— 投注类 `notifyOperators`、提现类 `markWithdrawalForReview`+通知;USD 归一化 `usdValue`;速度含 gameRound+providerTransaction)、`betGate.ts`(`assertUserActive`,下注事务内复检账户状态)、`audit.ts`(`writeAudit`)、`rateLimit.ts`
- 配置:`tenant.config.risk`(每场景 enabled/阈值;无 action);风控规则(`RiskRulesForm`)在独立页 `admin/risk-rules`(2026-07-25 拆出,`settings.manage`),存 `/api/admin/tenant`
- 提现审核:被标记的提现在 `Transaction.metadata.riskReview` 打标,`admin/withdrawals` 显示「需审核」徽标(`evaluateWithdrawalRisk` 收 `withdrawalId`)
- 接线:自研投注 `play` 路由、三方 `integrations/{cryptogame,elitehubz}/wallet.ts#walletBet`、提现 `wallet/withdraw` 均调 `evaluate*Risk`(best-effort);`assertUserActive` 在 `games/engine.ts`、`lib/lottery.ts` 与两个三方钱包的下注事务内调用(冻结即时生效);`campaigns.ts`/`cashback.ts` 发奖前查 `User.status`
> 责任博彩(自我排除 / 每日亏损限额)已于 2026-07-10 整体下线,`responsibleGambling.ts` 与两个 `User` 字段均已删除,见 `compliance.md` §4。
- 多账户检测:`risk.ts#evaluateMultiAccount`(注册/提现事件)+ `scanMultiAccount`(后台手动扫描);按 `Session.ip`[+`userAgent`] 关联同租户账户,成簇发 `multi_account` 告警 + 通知运营
- 充值侧风控:`risk.ts#evaluateDepositRisk`(入账事件:大额充值/充值高频拆分)+ `evaluateChargebackRisk`(冲正事件:累计退单),挂 `deposits.ts` 的 `confirm/creditFiat`(入账后)与 `reverseDeposit`(冲正后);固定处置=通知运营
- 风险评分/画像:`riskProfile.ts`(`scoreUsers` 批量列表打分 / `getRiskProfile` 单用户画像 / `riskBandOf` 提现门槛);因子=**未结案件的类别数**(每类只计一次,取该类最高严重度)+ 新号大额充值,读时聚合;高风险提现在 `withdraw` 路由强制 `riskReview`。勘误(2026-09-19 T23):原写「因子=告警/退单/充提比/新号大额」,「充值退单」「充提比」两项已去掉(PRD `prd/2026-09-18-risk-case-model.md` §3.2)
- 接口:`/api/admin/risk`(GET 列表;POST action=resolve/ban/unban/notify,各校验对应权限 + 隔离 + 审计)、`/api/admin/risk/scan`(POST 手动关联扫描)、`/api/admin/users`(GET 附 riskScore/riskBand)、`/api/admin/users/[id]/risk-profile`(GET 画像)、`/api/admin/audit`
- 页面:`admin/risk`(告警列表 + 就地处置:冻结/解冻·发提醒·去处理提现·处理填结论;+ 关联扫描)、`admin/audit`、`admin/users`。风控规则配置在 `admin/risk-rules`。
- 平台侧只看健康度(2026-09-21 T43):`api/admin/risk/**` 全部租户专属(`tenantOnly`);平台「服务状况」页(`admin/services/ServicesClient` 的 `RiskHealthCard` 块,只平台读者渲染)显示各租户未结 / 未结高危 / 超时计数 + 「风控巡检」状态 —— 口径纯层 `lib/riskHealthSpec.ts`、读侧 `lib/riskHealth.ts`(两次 groupBy,不读案件内容),数经 `api/admin/services` 平台分支下发。
  审计页两侧共用 `admin/audit/AuditTable`;动作中文名 `auditActionLabels.ts` · 详情渲染 `auditDetailSpec.ts` · 平台改租户配置的改前改后与脱敏 `platformConfigAudit.ts` · 审计筛选解析 `adminAuditFilterSpec.ts`(客户端也引)· 导出 CSV 口径 `adminAuditExport.ts`(导出接口 `api/admin/audit/export`)(都是纯层,客户端可引;守卫 `test/auditActionLabels.test.ts` 钉「动作键都登记 / 登记的都有写入方」)
  平台侧曾有 `platform/risk`(复用同一份 `RiskClient`),已于 2026-09-15 删除 —— 那是租户业务数据,不该出现在平台后台
- 数据:`RiskFlag`(+`resolution` 处置结论);处置动作按 `users.manage`/`notifications.manage`/`withdrawals.review`/`risk.resolve` 分别放行
- 权限:`risk.view` `risk.resolve` `audit.view`

## 12. 增长与忠诚(Growth)
- 模型:`ReferralEarning` `ReferralMilestoneAward` `VipReward`(四件套礼金幂等)`RebateSettlement`(返水计提累加器,`rebateCents`/`claimedCents`);`User` 字段 `vipLevel`/`vipXp`/`birthday`/`lastCheckinAt`/`checkinStreak`(`wageredPoints` 仅 legacy 统计;`AccountType.RAKEBACK` 枚举保留未用)
- 服务(VIP 亚洲模型,旧 `vip.ts`/`rakeback.ts` 已于 2026-07-12 退役):`vipConfig.ts`(等级表/礼金打码/周·月礼金结算日与开关/**返水领取门槛**)、`vipStipendSpec.ts`(周/月礼金双门槛判定,纯层)、`vipXp.ts`(XP 累计+物化升级)、`gamePlane.ts`(**只剩经验比例**的五层继承 + 快照分流;返水与打码两路已于 2026-09-07 迁走)、`venues.ts`+`venueSpec.ts`(场馆表与归属判定)、`rebateVenueSpec.ts`(返水按场馆的取值口径)、**`wagerVenueSpec.ts`(打码贡献按场馆的取值口径 + v2 快照;⚠️ 默认方向与返水相反,没定价 = 100%)**、`rebate.ts`+`rebateAccrual.ts`(费率算术/计提,按场馆分桶,领取制不触账本)、**`rebatePlayerView.ts`(玩家比例表三层装配:一级类别 → 场馆行 → 费率,纯层)**、`rebateClaim.ts`(可领取汇总+领取入账)、`vipRewards.ts`+`vipPeriods.ts`(四件套礼金)、`vipView.ts`(玩家读模型)、**`rebateLabels.ts`+`rebateLabelSpec.ts`(返水分组名的「名册」:比例表与明细共用一处取名,纯层判定 + 服务端装配分开)**、`referrals.ts`+`referralConfig.ts`(返佣)、`checkin.ts`(签到)
- 接口:`/api/vip`(中心读模型)、`/api/vip/rewards`(返水明细·事件流 + 礼金记录)、`/api/vip/rebate/claim`(GET 三数字/POST 领取)、`/api/account/{referrals,referrals/claim,checkin}`、`/api/admin/referrals`(排行榜已于 2026-07 下线)
- 游戏厅:`components/games/HallBrowser.tsx` 是 `/games` 与 `/games/category/[cat]` 的**唯一界面**;换厅走真实路由,旧 `GamesIndexClient` 已删。形态 2026-08-16 起为**移动端左侧 66px 分类条 + 右网格,桌面无左树**(2026-09-14 起分类条不含「全部游戏」、不带图标)(桌面换厅走顶栏品类段;`test/gameHall.test.ts` 两个方向钉住)
- 电脑端分类横幅固定演示文案:`app/games/pcHallPrototype.ts`；只供横幅展示，分类与厂商清单仍由租户上架目录生成。
- 三方游戏画面(2026-09-04):`app/games/launch/[code]/page.tsx` 只出外框,iframe 在 `components/games/GameFrame.tsx`(客户端组件)—— 启动页每渲染一次就向供应商**重开一局**(gameURL 是一次性地址),所以画面地址必须**冻住**:判定纯层 `components/games/gameFrameSpec.ts`(同一款游戏不换地址,换游戏才换),`test/gameFrameFreeze.test.ts` 钉住行为 + 接线 + 「启动页不许再直接写 iframe」
- 手机「演示」面板(2026-09-23,PRD `2026-09-23-mobile-demo-panel`):判定纯层 `lib/demoModeConfig.ts`(开关 / 槽位 / `isDemoAccount`)· 拦截点 `lib/demoAccountGuard.ts#assertNotDemoAccount` ·
  接口 `api/auth/demo-login`、`api/admin/demo-mode`(走 `relaxGate.saveTenantConfigWithRelaxGate`)· 后台页 `admin/demo-mode` · 玩家端 `components/aurora/DemoPanel.tsx`(外观段复用 `SkinPanel.tsx#SkinControls`),由 `app/layout.tsx` 按开关渲染。
- 首页(2026-09-20 亚洲版首页,PRD `2026-09-20-asia-home`):`app/page.tsx` 服务端组件 → `lib/homePage.ts#loadHomePage`(并发取各读侧,**每块包 `block()`、失败落 warn**)→ 纯层 `lib/homePageSpec.ts`(楼层 / 未登录首屏;**有单测,客户端安全,数据契约类型也在这里**)→ `components/home/*` 渲染;楼层的横滑外壳 `LobbySections.FloorShelf`(原 `Shelf` 抽出,游戏卡楼层与首页混排共用);厂商图只有租户自传一档(没传 = 内置封面):`gameVendors.loadTenantVendorImages` + `providers.mergeVendorDefs`(解析只在这一处),尺寸口径 `lib/vendorImageSpec.ts`(后台与玩家端同一份数字,照 `bannerSpec` 先例)。后台写口:`api/admin/game-categories/[id]/override`(`homeHidden`)· `api/admin/games`(`homeFeatured/Sort`)· `api/admin/game-vendors/image`(仅租户后台);UI 在 `admin/games/GamesClient`。两个虚拟楼层(PO 2026-09-20 追加):**最近玩过** = `lib/recentGames.ts`(合 GameRound / ProviderTransaction / LotteryBet 三源,只给已登录玩家)、**热门** = `lib/homeHot.ts#hotGameCodes`(同三源按租户 + 时间窗数投注笔数,窗口 7→30→90 天梯度,10 分钟进程内缓存;`ProviderTransaction` 缺 `(tenantId, createdAt)` 索引是登记的风险);展示口径(TOP 角标 / 主推补位 / 滤遮罩与首页隐藏厅 / `agoLabel`)在纯层 `homePageSpec`。(勘误 2026-09-20 PO 定:宫格与「领优惠」两块整块删除,首页不再取签到 / 小游戏读侧。)厂商内置封面在 `app/games/providers.ts`(`VendorArt` / 注册表 `art` / `fallbackArt`)
- 页面(玩家):`vip`(等级/福利/礼金记录)、`rebate`(返水中心:我的返水可领取/领取 + 返水比例 + 明细/领取记录,共享 `vip/shared.tsx`)、`referral`、`account`(账户总览)、`checkin`(每日签到独立页,2026-07-25 由重定向恢复)、`promotions`(活动页)。**两个路由分组**(分组名不进 URL —— 租户配的 Banner ctaHref 存在库里,地址一字未改):**`src/app/(member)/` 个人中心 9 页**(2026-07-25 收进,共用左菜单外壳):`account`、`account/profile`、`account/security`、`notifications`、`referral`、`wallet`、`wallet/addresses`、`wallet/deposit`、`wallet/withdraw`;**`src/app/(promo)/` 优惠中心 5 页 + 1 子页**(2026-09-11,共用 `(promo)/layout.tsx` → `components/aurora/PromoNav.tsx` 的 `PromoShell` 外框,导航表 `components/aurora/promoRoutes.ts`):`promotions`、`checkin`、`rebate`、`vip`、`bonus`,以及 **`rebate/detail`**(2026-09-12,手机端返水明细独立页:服务端直出第一批 + `RebateDetailFeedClient.tsx` 无限滚动;取数 `lib/rebateDetailFeed.ts`、口径纯层 `lib/rebateDetailSpec.ts`、接口 `api/vip/rebate/detail`),和 `tasks`、`records`、`savings`、`credit`(手机/电脑原型演示页(电脑组件 `demos/PcPromoDemo.tsx`);固定测试数据,领取/转账/借款相关按钮仅弹接入提示,不改真实账户)。手机小游戏入口继续直达现有真实下注路由 `/minigames/luckywheel`、`/minigames/chohan`;优惠中心的「福利刮刮乐」入口直达 `public/welfare-scratch.html` 静态演示页,积分不入账
- 页面(后台):`admin/vip`(`VipForm`:等级表/礼金/周·月礼金开关与双门槛)、`admin/game-plane`(`GamePlaneForm`:三层返水矩阵/经验/打码贡献 + **返水最低领取门槛**,2026-09-07 从 VIP 页搬来 —— 它没有会员维度;存储键仍是 `config.vip.rebateClaimMinCents`,故意不搬键)、`admin/checkin`(签到周期 `CheckinForm`,2026-07-25 拆为独立页)
- 权限:`referrals.view`;VIP/签到配置 `settings.manage`

## 13. 报表与概览(Reports / Dashboard)
- 服务:复用各模型聚合 + `adminScope` 隔离;`platformReports.ts`(平台报表聚合)、`serviceHealth.ts`(服务状况:watcher/调度心跳等)、**一次性运维动作探针**(2026-09-14,PRD `2026-09-13-one-time-ops-watch`):登记表与判定口径在纯层 `oneTimeOpsSpec.ts`,14 条探针在 `oneTimeOps.ts`;服务状况页运行期提醒(`serviceHealth.runtimeNoticesAll`,打开页面现算)与每小时巡检 `one-time-ops-watch`(告警)调同一个 `probeOneTimeOps`;E2E `scripts/e2e-one-time-ops.ts` 自建一次性库
- **租户概览(2026-08-11 重做)**:口径纯层 `dashboardSpec.ts`(今日/昨日同时段窗口、环比、纵轴步长、脱敏、**页面出口形状**)+ 取数层 `tenantDashboard.ts`(每格都调所属功能的读侧,不重算口径)+ 组件 `components/charts/TrendChart.tsx`(带轴的整行折线,与窄栏 `LineChart` 是两个组件)
- 接口:`/api/admin/reports`(+`/platform` 平台报表)、`/api/admin/services`(服务状况)、`/api/admin/transactions`、`/api/admin/rounds`、`/api/admin/rounds/detail`(单局详情,抽屉用)
- 页面:`admin`(**租户看 `TenantDashboardView`,平台看 `DashboardView`**,按 `adminScope.isPlatform` 分支)、`admin/reports`、`admin/services`(服务状况)、`admin/transactions`、`admin/rounds`
- **游戏注单页(2026-09-07 重做,PRD `2026-09-07-rounds-columns-drawer`)**:12 列 + 详情抽屉 + 服务端分页 + 7 个筛选。分层是**四个新文件**,别再往读侧里塞判定:
  - `adminRoundSpec.ts`(纯层):赢/平/输的状态键(判据是**派彩 vs 投注**,复用 `supportDataShape.settledOutcomeLabel` 的文案)· 净盈亏 · 行键解析 · 筛选参数解析 · 默认 7 天窗口
  - `providerRoundsSql.ts`:三方流水的**数据库侧折叠**(分页 / 精确总数 / 按赢输筛选都必须在折叠之后才知道)。**这是折叠键的第二处实现**,`scripts/e2e-rounds-fold.ts` 喂同一批夹具与内存折叠 `groupProviderRounds` 逐局比对
  - `roundFilterCodes.ts`:目录面(一次 `listTenantGames` 同时产出筛选码集合、列上的分类、两个下拉的选项)—— 筛选与显示各算一套的形态是「列里写 A、按 A 筛不出这一行」
  - `adminRoundDetail.ts`:单局详情(自研读种子三件套 + 玩法参数;三方读该局逐笔流水 + 归结算日)
- **注单号(2026-09-10,战役「注单编号与状态」;后台 T06 · 玩家端 T07 已露出)**:口径纯层 `roundNoSpec.ts`(16 位形态 / 展示 / 解析)· 生成 `roundNoGen.ts`(密码学随机源)·
  读侧查号 `roundNoLookup.ts`(D-131,所有露出面共用)· 玩家钱包流水「编号」一格按来源批量解析 `walletRoundNo.ts`(T07;消费方 `api/wallet/history`)·
  分配 `roundNo.ts`(登记表 `RoundNo` 的发号 / 沿用 / 补号;**六合彩锚规则 `lotteryAnchorKey` 也在这里**,下注发号 · 回填 · 按注查号三处共用)·
  存量回填命令 `scripts/roundno-backfill.ts`(`npm run roundno:backfill`,默认只报数,`--write` 才写;E2E `scripts/e2e-roundno-backfill.ts`)
- 权限:`dashboard.view` `reports.view` `transactions.view`

## 14. 系统配置
- 页面:`admin/config`(`ConfigClient`)现有**三个 Tab**:站点基础(`SettingsForm` 品牌名/Logo/大奖阈值;原有的「玩家端配色」已于 2026-09-19 退役,配色只认玩家端前台换肤面板)+ 邮件服务(`MailForm`)+ 登录提醒(`LoginAlertForm`)。**只放站点级零散参数** —— 一块完整的业务配置一律拆独立页,这是本页两次走偏后立的判据(见 `ConfigClient` 顶部注释)。
- 已拆出去的独立页:`admin/risk-rules`(风控规则)、`admin/withdrawal-rules`(提现规则)、`admin/withdrawal-blacklist`(提现地址黑名单,2026-09-22)、`admin/referral-settings`(返佣设置)、`admin/checkin`(每日签到)、`admin/vip`(VIP)、`admin/game-plane`(游戏返水规则)、`admin/custody`(资金托管,渲染 `config/CustodyForm`)、`admin/support`(AI 客服)、**`admin/limits`(资金限额,2026-08-31)**。
- **`admin/limits`「资金限额」挂在风控组**(不是基础配置组):它配的是**拒绝闸**(越线的下注/派彩/后台调额直接被拒),与 `admin/risk-rules` 的**报警线**是同一批维度的两个数,分组会让运营改了报警线以为拦住了。两页互相点名,守卫在 `test/adjustLimits.test.ts`。
- **`admin/risk-policy`「风控策略」**(2026-09-21 T41,风控组,**只读总览**):判定 `lib/riskPolicySpec.ts`(纯层;条目由放松判定登记表推出,不手抄;`REFERENCE_ONLY` 小表登记「不算风控关卡」的营销 / 费用类)、展示层数据形状 `lib/riskPolicyTypes.ts`(零依赖叶子,客户端组件只从它取类型)、页面 `admin/risk-policy/page.tsx`(服务端直出)+ `RiskPolicyView.tsx`。不搬任何配置页的编辑入口,「去配置」只是链接。守卫 `test/riskPolicySpec.test.ts` / `test/riskPolicyWiring.test.ts`。
- 表单组件:`admin/config/RewardBudgetForm.tsx`(机制/规则预算,由 `admin/reward-budgets` 页 import)也放在此目录。
- 数据:`Tenant.config`(品牌/庄家优势/币种/`loyalty`/`checkinSchedule`/`risk`/`withdrawal` 等 JSON)
- 接口:`/api/admin/tenant`(读写全部 config)、`/api/admin/tenants/[id]/config`
- 权限:`settings.manage`;菜单 `/admin/config`「系统配置」+ 上述各独立页菜单项

## 15. 合规预留(Geo)— ⚠️ 桩
- `src/middleware.ts`(地理封锁占位)。**KYC 后期做**(2026-09-10 改判,ADR-31),旧模型与集成已删除
- 状态见 `integrations.md`

## 16. 分布式自托管(白标授权部署)— 🚧 未产品化(P1+P2+P3+P3.x+D1–D4 已交付,余 P4 Docker)
- 模型:`OutboxEvent`(业务写捕获 + `prevHash`/`hash` 链)、`InstanceState`、`CentralEvent`(`(instanceId,seq)` 幂等、验链入库、append-only 墓碑)、`CentralAlert`(chain_break/recon_mismatch/flow_gap/license_invalid)、`CentralRecon`(逐单链上核验)、`CentralLicense`(签发/吊销)、`CentralInstance`(活状态)
- 实例侧:`src/lib/reporting.ts`(`installCaptureTriggers` **Postgres 触发器**全表捕获,事务安全/ORM 无关 + 排除/脱敏;`chainPendingBatch` **上报时计哈希链**,advisory lock 防并发分叉,**文本通道**金额不经 JS Number;`markSent`;`snapshotTable`)、`src/lib/license.ts`(Ed25519 离线验签,中心宕机不影响)
- 中心侧:`src/lib/centralIngest.ts`(去重 + **验链**(断链/篡改 → 告警+拒收)+ 幂等入库)、`src/lib/centralRecon.ts`(**链上核真伪** + `probeDepositAddress` 漏报探针)、`src/lib/centralLicense.ts`(签发/吊销/心跳/`centerOverview` 总览聚合;**告警仅状态迁移,纯软不限制**)、`centralAuth.ts`(共享机器鉴权)
- 接口/worker:实例 `/api/internal/{report,snapshot}`(tick:装触发器→本地验签→心跳→计链→推送→ack→purge;snapshot:一次性全表快照回补);中心机器面 `/api/central/{ingest,snapshot,recon,license,heartbeat,overview}`(`REPORT_INGEST_SECRET`);`scripts/{report-worker,gen-license-key,instance-setup}.mjs`。
  **平台后台面已于 2026-09-15 删除**(页 `platform/central` + `CentralClient` + 读侧 `adminCentral.ts` + API `/api/admin/central`):
  license 签发/吊销与实例总览改走上面的 `/api/central/{license,overview}` 直连(共享密钥鉴权),不再经浏览器会话
- 环境:实例 `DEPLOYMENT_MODE=instance`+`CENTER_URL`/`INSTANCE_ID`/`REPORT_INGEST_SECRET`/`LICENSE_KEY`/`CENTRAL_LICENSE_PUBLIC_KEY`+`APP_VERSION`;中心 `CENTRAL_LICENSE_PRIVATE_KEY`+RPC_URL_*;默认部署完全不受影响
- 状态:**P1(捕获/可重建)+ P2(哈希链/链上对账,真实数据实测)+ P3(license/心跳/总览 API)+ P3.x(中心总览/license 签发吊销 API,**平台后台 UI 已于 2026-09-15 删除**)+ D1–D4(A2 路由禁用/快照推送/provisioning/双进程真实联调)完成**;待做:P4 Docker 分发 + update agent、跨租户业务报表/通知聚合
- PRD:`docs/prd/2026-07-05-distributed-self-host.md`(设计定稿;交付状态以 `product-architecture.md` / `CHANGELOG.md` 为准)

## 17. 领域事件流(Analytics events)— analytics/AI 前向兼容地基
- 模型:`AnalyticsEvent`(只追加、带 `version`、租户作用域;payload 金额=最小单位整数字符串)
- **单一事实源:`src/lib/eventTypes.ts`** —— 事件型注册表(每型的档位 tier / 版本 / payload zod / 是否在事务内 emit)。
  **要知道"现在有哪些事件型",看这张表,别看本文档**:这里写数量必然漂,那里改了会让
  `test/eventTypes.test.ts` 的版本快照锁变红,是显式决定。
- 服务:`src/lib/analyticsEvents.ts`(每型一个 helper,接受 tx 或 prisma)
- 三档投递等级:`trigger`(至少一次,有补漏 job)· `telemetry`(可丢)· `critical`(尚无 —— 差异告警未接真实告警通道)。
  `telemetry` 档**不许挂订阅者**(`assertSubscribable` 硬闸);行为埋点类另加 `neverTrigger` 锁死。
- 埋点面(按可靠性分两类):
  - **资金/业务事实**:下注结算、充值入账、发奖、返水计提、VIP、三方钱包、彩票开奖 —— 多数**在业务事务内** emit,事件写不进去那笔钱也不算数
  - **行为轨迹**:登录/登出/注册/打开游戏/提现申请与结局/页面浏览/在线心跳 —— post-commit + `.catch` 吞,按设计允许丢
- 浏览器直写口:`/api/track`(全站唯一一个由浏览器写事件表的口子)。四条硬约束:仅登录玩家 · 租户只认会话 ·
  type 白名单只收两型 · 路径先归一化再白名单(`trackPaths.ts`,含「有意不埋」豁免表)。
- 用途:用户画像/精准营销/AI 建活动/规则预演的历史行为数据源;`bet.settled` 带每游戏结构化结果。
  **已知缺口**:PP 与 cryptogame 只发 `round.settled`(整局),不发 `bet.settled`(逐注)——
  订阅逐注的返水与投注类活动**不覆盖三方游戏**;获客来源与匿名行为尚未采集。
- **读侧(2026-08-02 埋点查询面)**:`analyticsSpec.ts`(**口径层,无 IO**:漏斗六步判据、
  队列成熟度、租户时区日界、时间窗上限、事件型中文名)+ `analyticsQuery.ts`(查询层,
  每个函数以 tenantId 收口)+ `/admin/analytics` 三 Tab + 360 抽屉时间线。
  - **口径为什么单独成层**:这个页面唯一的正确性风险是「数字看起来正常但含义不对」,
    不报错也不告警。抽进纯模块才能把断言写在行为上(与 `cashbackPeriods.ts` 同一模式)。
  - **最容易做错的一条**:漏斗「下过注」必须同时看 `bet.settled` / `bet.placed` / `round.settled` ——
    只看自研的话,**只玩三方的玩家会整批显示为流失**。新增下注来源要回来改 `BET_EVENT_TYPES`,
    `test/analyticsSpec.test.ts` 用「注册表里所有 bet./round. 型都在判据里」钉住。
  - **仍不接 `UserDayStat`**:它只在原始行超 90 天后才写(现在是空表),且按 UTC 日与
    租户时区差 8 小时。接它要先统一日界口径,是后续项。所以本页时间窗上限 = 90 天。
- 与 `OutboxEvent` 的区别:后者是分布式自托管的**原始全表捕获**(哈希链、复制用);本表是**语义领域事件**(analytics/AI 消费)。两者用途不同
- 决策:`decisions.md` ADR-18 + 前向兼容护栏

## 18. 新版玩家前端 /v2(2026-12,租户开关 `playerUiV2`)
> 状态见 `product-architecture.md`(/v2 那一条);设计规则见 `.claude/rules/frontend-aurora.md`「新玩家前端 /v2」节;战役 `docs/campaigns/2026-12-19-new-ui-v2/`(页面写法 `v2-page-pattern.md` · 页面与数据对照 `data-map.md`);第二批 `docs/campaigns/2026-12-24-v2-features/`(二级页写法 `v2-subpage-pattern.md`)。
- 开关:`src/lib/playerUiV2Config.ts`(纯层:`playerUiV2Enabled` 只认 `=== true`、`isPlayerUiV2Path`;根布局 `isBare` 读后者)· 路由闸 `src/app/v2/gate.ts` `requirePlayerUiV2()`(`/v2` 下每个 layout / page 第一句调,开关关 = 404)· 后台入口 `admin/settings/SettingsForm.tsx`(`/api/admin/tenant` 的 `playerUiV2` 键)
- 路由:`src/app/v2/`(`layout.tsx` · 首页 `page.tsx` · `(auth)/{login,register}` · `games/`、`games/[cat]` · `offers/` · `me/` · `funds/` · `report/` · `bets/` · `messages/` · `vip/` · `agency/` · `forgot-password/` · `reset-password/` · `security/` · `addresses/` · `deposit/` · `withdraw/`);首屏数据走服务端 lib,交互走现有接口,首批**不新增接口**(D-661);第二批新增的只有投注记录的只读接口 `GET /api/account/bets`(旧站没有对应的)
- 组件:`src/components/v2/` —— `w2.css`(设计稿转换的全局样式,选择器全在 `.w2` 之下)· `shell/`(外壳 `V2Shell`(含停用横幅)/ 宽屏 `PcFrame` / 余额监听 `useV2LiveBalance.ts` / 在线客服 `V2Support.tsx`(挂旧站同一个 `SupportWidget`、接「联系客服」)/ `shell.css` 撞名护栏)· `common/`(底栏 `Dock`、弹层与登录浮层 `V2Surfaces`、外壳动作 `shellActions.ts`、品牌 `V2Brand`、轮播 `useV2Carousel`;二级页:框架 `V2Subpage` · 统一件 `V2Kit` · 取数 `useV2Data.ts` · 样式 `subpage.css`)· `pages/{home,games,offers,me,auth,funds,report,bets,messages,password,security,vip,agency}/`(页面级组件、纯层 `*View.ts` / `awards.ts` 等与页面级 css)
- 浏览器侧公共件 `src/lib/v2/`(都无 IO,`api.ts` 只用 `fetch`,客户端可引):`actions.ts`(设计稿 `data-action` 公共分派表)· `entries.ts`(已接入的入口 → 页面,唯一映射表,先于 `comingSoon` 查)· `comingSoon.ts`(「暂未开放」唯一映射表)· `api.ts`(现有接口的客户端包装)· `nextPath.ts`(登录后回跳只认 `/v2` 站内路径)· `wide.ts`(手机 / 宽屏断点 1024)· `carousel.ts`(轮播换页)· `loader.ts`(列表取数状态机:旧请求作废、加载更多、失败重试)· `balanceSync.ts`(`wallet:changed` 连发合并成一轮)· `claimFlow.ts`(领返水 / 领佣金的提交流程:锁、不重发、没收到回答时重取数据再说话;React 壳是 `pages/vip/useV2Claim.ts`)。**这个子目录不在文末自动清单里**(清单只列 `src/lib` 顶层文件),新增文件时在这里补一句
- 与旧页共用的显示口径(`src/lib` 顶层纯模块):`walletHistoryView.ts`(交易记录的分类 / 状态词 / 补充信息 / 返水按日合并)· `accountStatsView.ts`(我的数据的周期 / 盈亏写法 / 图表几何)· `listById.ts`(列表拼接)· `vipTierView.ts`(VIP 各等级总奖金与权益说明)· `rebateClaimView.ts`(返水领取卡)· `referralPageView.ts`(推广链接、层级说法、比例表级数、各状态说明)。跟着旧页放的:`(member)/notifications/inboxView.ts`(站内信来源写法、标已读)· `forgot-password/useForgotPassword.ts` · `reset-password/useResetPassword.ts`(找回 / 重设的流程,不含外观)
- 投注记录(T02):`betRecords.ts` = 注单合并查询的**唯一一份**,AI 客服(`supportDataApi.ts`)与玩家页共用,**改它 = 同时改两边**(AI 客服的返回有对方平台在读,不许多出键;小游戏只有玩家页传 `sources` 才查)· `playerBets.ts` = 玩家页的筛选、游戏名、投注内容 · `playerBetView.ts` = 显示口径(客户端可引)。三方注单一次翻到上限时这一页可能是空的,页面据 `scannedTo` 让玩家接着翻,不说「没有记录」
- 重置邮件的链接指哪一版:`lib/passwordReset.ts` `resetPagePath`(只有旧站、新版两档固定地址;请求带来源 `v2` 且本租户开着新版才指新版,其余一律旧站)
- 安全中心(T04):`accountSecurityFlow.ts` = 改密码 / 支付密码 / 两步验证 / 邮箱 / 设备的**流程唯一一份**(校验、提示语、提交锁、关掉即清空),旧站 `account/security/SecurityClient.tsx` 与 `/v2/security` 共用,React 壳是 `src/components/account/useSecurityFlow.ts`(组件卸载即清空)。两边只有请求函数不同:旧站断网时照旧没有提示,新版有一句话,并在会话没了时去登录页。新版的恢复码铺在页面上而不是弹层里(外壳弹层点遮罩就关,而码只给一次)
- 收款地址(T06):`src/components/wallet/addressBook.ts` = 列 / 加 / 删的**唯一数据出入口**(`useAddressBook(send?)`,旧站收款地址页、旧提现表单、`/v2/addresses` 共用,两边只有请求函数不同:旧站 `addressFetch`,新版 `v2/pages/addresses/addressSend.ts`)· `addressBookFlow.ts` = 添加、删除两张表单的流程(提交锁、什么时候清支付密码、重复定位到哪一条、保存按钮能不能点;`submit()` 交回新地址,给就地添加用)· `addressBookPresentation.ts` = 提示语。冷静期只显示服务端给的 `coolingLabel`。本站规则与「设没设支付密码」由 `(member)/wallet/addresses/addressBookProps.ts` 取,新旧两页同一份。旧提现表单就地添加那一段仍是自己的表单,只共用数据层与提交锁(T08);`/v2/withdraw` 的就地添加用 `createAddressForm`
- 充值(T07):`src/components/wallet/depositFlow.ts` = 取通道 / 取地址 / 法币下单 / 重试 / 找在途单 / 轮询 / 查漏掉的到账的**唯一流程**(纯逻辑;地址带轮次,晚到的旧链一律丢弃;下单与重试共用一把提交锁)· `useDeposit.ts` = React 壳 · `depositView.tsx` = 订单八态怎么判(`orderPhase`)、每一态说什么、转错币警告、收款二维码三级降级。旧站 `DepositForm.tsx`(页面与游戏内弹窗)和 `/v2/deposit` 都用它们,两边只有外观与请求函数不同(旧站 `depositFetch`,新版 `v2/pages/deposit/depositSend.ts`)。提交锁本身在 `submitForm.ts`,收款地址的加 / 删也用它。付完款跳回哪一页由 `src/lib/deposits.ts` 的 `depositReturnPath` 在两个固定地址里选,建单时记进订单,重试沿用
- 提款(T08):`src/components/wallet/withdrawFlow.ts` = 取余额 / 取规则 / 提交 / 成败处理的**唯一流程**(纯逻辑;幂等钥匙由它在挂载后生成、每次提交必带,**只有成功才换**,没备好不发请求;成功后等余额回来才解锁)· `useWithdraw.ts` = React 壳 · `withdrawView.ts` = 手续费预估(只调 `computeWithdrawalFee`)、规则一行、共用的话。旧站 `WithdrawForm.tsx`(页面与游戏内弹窗)和 `/v2/withdraw` 都用它们,两边只有外观与请求函数不同(旧站 `withdrawFetch`,新版 `v2/pages/withdraw/withdrawSend.ts`)。没收到答复时新版说「钱可能已经冻结」并列出最近一笔提款,旧站照旧没有提示。成功页只读服务端返回的那张单。改密码后的冷静期由 `(member)/wallet/withdrawCooldown.ts` 判一次,新旧两页各画各的
- 素材:`public/v2/assets/`(设计稿拆出的图,不内联);转换脚本 `scripts/v2-*`
- 守卫:`test/v2*.test.ts`(作用域 `v2Styles` · 禁 antd `v2Imports` · 素材 `v2Assets` · 外壳与撞名清单 `v2Engine` · 各页面)· `test/playerUiV2Config.test.ts`(开关与每个 layout / page 调闸)

<!-- AUTO:inventory:start -->
> 本块由 `docs/docs-check.mjs` 自动生成(prebuild 重生成),**请勿手改**;改了 schema/新增 lib 后运行 `npm run docs:sync`。

**规模**:124 模型 · 53 枚举 · 254 API 路由(`route.ts`)· 648 个 `src/lib` 服务 · 15 个三方适配文件。

**`src/lib` 服务文件**:accountSecurityFlow.ts、accountStatsView.ts、acquisition.ts、acquisitionSpec.ts、adjustLimits.ts、adminAdjust.ts、adminAuditExport.ts、adminAuditFilterSpec.ts、adminAuditList.ts、adminColumnWidths.ts、adminDeniedNotice.ts、adminDepositList.ts、adminGameListSpec.ts、adminHost.ts、adminInboxSpec.ts、adminLlmView.ts、adminMemberFunds.ts、adminMemberLedger.ts、adminPlayerRewards.ts、adminQuerySpec.ts、adminReferralList.ts、adminReports.ts、adminRiskList.ts、adminRoundDetail.ts、adminRoundExport.ts、adminRoundList.ts、adminRoundSpec.ts、adminScope.ts、adminSession.ts、adminSides.ts、adminSiteUrl.ts、adminTableSpec.ts、adminTenantConfig.ts、adminTenantList.ts、adminTransactionList.ts、adminUserBulk.ts、adminUserList.ts、adminUserListSpec.ts、adminWithdrawalList.ts、analyticsArchive.ts、analyticsEvents.ts、analyticsQuery.ts、analyticsSpec.ts、androidModelNames.ts、api.ts、approvalActions.ts、approvalLabels.ts、approvalOutcomeText.ts、approvalPageSpec.ts、approvalSingleOperator.ts、approvalSpec.ts、approvals.ts、approverCount.ts、audit.ts、auditActionLabels.ts、auditDetailSpec.ts、auditTriStateSpec.ts、auth.ts、autoVenueSpec.ts、bannerSpec.ts、banners.ts、betGate.ts、betRecords.ts、betResultSchemas.ts、blockedAddressSpec.ts、blockedWithdrawalAddresses.ts、bonus.ts、bonusGrantSource.ts、broadcastAttribution.ts、buildInfo.ts、campaigns.ts、canonicalJson.ts、captcha.ts、cashback.ts、cashbackPeriods.ts、catalogAudit.ts、catalogAuditSpec.ts、catalogCache.ts、categoryDelete.ts、categoryDeletePlanSpec.ts、categoryKeySpec.ts、categoryKeys.ts、categoryOverrides.ts、centralAuth.ts、centralIngest.ts、centralLicense.ts、centralRecon.ts、centralReconSpec.ts、chainEvidence.ts、chainEvidenceEtherscan.ts、chainEvidenceEtherscanSpec.ts、chainEvidenceEvm.ts、chainEvidenceRateConfig.ts、chainEvidenceShared.ts、chainEvidenceSpec.ts、chainEvidenceTronScan.ts、chainLagSpec.ts、chainScanSpec.ts、checkin.ts、checkinConfig.ts、checkinDays.ts、churnRisk.ts、clientIp.ts、clientIpSpec.ts、configAudit.ts、controlRelaxSpec.ts、controlWeakening.ts、controlWeakeningFeed.ts、cookieSecurity.ts、cronDegraded.ts、cronDegradedOwner.ts、cronSpec.ts、crossTenantSweeps.ts、cryptoBalanceScreen.ts、cryptoBalanceScreenSpec.ts、cryptoRecon.ts、cryptoReconRunsView.ts、cryptoReconRunsViewSpec.ts、cryptoReconSpec.ts、cryptogameHealth.ts、cryptogameOrders.ts、cryptogameRecon.ts、cryptogameSettlement.ts、custody.ts、dashboardHouse.ts、dashboardSpec.ts、dbLoadStats.ts、demoAccountGuard.ts、demoModeConfig.ts、deployLandingSpec.ts、deploymentConfig.ts、deploymentMode.ts、depositAddressIssue.ts、depositMetadata.ts、depositRescan.ts、depositStuck.ts、deposits.ts、detailRetention.ts、dispatchFanOutSpec.ts、docFacts.ts、domainError.ts、ehDemo.ts、ehDemoSpec.ts、ehRefundSpec.ts、elitehubzBetdataSpec.ts、elitehubzClockSkew.ts、elitehubzClockSkewSpec.ts、elitehubzHealth.ts、elitehubzIpWatch.ts、elitehubzIpWatchSpec.ts、elitehubzOrders.ts、elitehubzReconcile.ts、elitehubzReconcileSpec.ts、elitehubzSettlement.ts、emailCodeSpec.ts、emailUnbindSpec.ts、emailVerify.ts、eventFeatureSpec.ts、eventTypes.ts、evmBlockTime.ts、excludedGamesSpec.ts、featuresExport.ts、fggPrototypeCatalog.ts、fiatAlerts.ts、fiatBalanceRecon.ts、fiatBalanceSpec.ts、fiatChannelAdapter.ts、fiatDailySummary.ts、fiatDailySummarySpec.ts、fiatFeeSpec.ts、fiatMismatch.ts、fiatPay.ts、fiatRecon.ts、fiatReconRunsView.ts、fiatReconRunsViewSpec.ts、fiatReconSpec.ts、fuelMonitor.ts、fundedAddresses.ts、fundsGateValues.ts、fundsHold.ts、fundsHoldNoticeSpec.ts、fundsHoldSpec.ts、fundsListSpec.ts、fundsMath.ts、fundsTrace.ts、fundsTraceSpec.ts、gameBrowse.ts、gameBrowseSpec.ts、gameCategories.ts、gameImage.ts、gameLimits.ts、gameNames.ts、gamePlane.ts、gameReport.ts、gameReportCsv.ts、gameReportSpec.ts、gameStateSpec.ts、gameVendors.ts、games.ts、geoGate.ts、geoIpKey.ts、geoTiers.ts、geoip.ts、hdWallet.ts、homeHot.ts、homePage.ts、homePageSpec.ts、identityProof.ts、identitySpec.ts、inflowClaim.ts、inflowClaimRun.ts、ipHealthSpec.ts、jobAreas.ts、launchBackUrlSpec.ts、launchFailureSpec.ts、ledger.ts、ledgerAudit.ts、ledgerAuditDetails.ts、ledgerAuditExceptions.ts、ledgerAuditSpec.ts、ledgerCategorySpec.ts、ledgerNoteSpec.ts、ledgerSpec.ts、license.ts、listById.ts、lockNotice.ts、loginAlert.ts、loginAlertSpec.ts、loginDeviceSpec.ts、lossAccrual.ts、lossAccrualSpec.ts、lottery.ts、lotteryAdminView.ts、lotteryBetStatus.ts、lotteryBetsQuery.ts、lotteryCodes.ts、lotteryConfig.ts、lotteryConfigStore.ts、lotteryDrawActions.ts、lotteryDrawListSpec.ts、lotteryDrawReport.ts、lotteryDrawReportSpec.ts、lotteryExposureSpec.ts、lotteryHedge.ts、lotteryHistory.ts、lotteryHistorySpec.ts、lotteryPlayerPhase.ts、lotteryPlayerSpec.ts、lotteryPostSettle.ts、lotteryPostSettleSpec.ts、lotteryRelaxSpec.ts、lotteryReports.ts、lotteryRescheduleSpec.ts、lotteryRiskSpec.ts、lotteryRuleDoc.ts、lotteryRuleDocSpec.ts、lotteryRuleMarkdown.ts、lotteryRules.ts、lotterySettleBatchSpec.ts、lotteryTheoreticalRtp.ts、lotteryTickSpec.ts、lotteryTodo.ts、lotteryTodoSpec.ts、lotteryValidBet.ts、lotteryVoidApproval.ts、lotteryVoidRequests.ts、lowBalanceSignal.ts、lowBalanceSignalSpec.ts、mailer.ts、manualCredit.ts、manualDeposit.ts、manualDepositRun.ts、manualDepositSpec.ts、memberBadges.ts、memberFundsSpec.ts、memberLedgerCsv.ts、memberLedgerSpec.ts、memberMoneyTotals.ts、merchantWithdrawalRegister.ts、merchantWithdrawalSpec.ts、merchantWithdrawals.ts、minigameAdmin.ts、minigameConfig.ts、minigameView.ts、mockFiat.ts、money.ts、negativeBalanceSpec.ts、netLossSpec.ts、networkSpec.ts、networks.ts、notifications.ts、oneTimeOps.ts、oneTimeOpsSpec.ts、openSkin.ts、openSupport.ts、operatorAlertRecipients.ts、operatorLockAlert.ts、operatorLoginAlert.ts、operatorSecuritySpec.ts、operatorTwoFactorPolicy.ts、opsAlert.ts、opsAlertSpec.ts、orphanSweepSpec.ts、outboundUrl.ts、passwordReset.ts、passwordResetSpec.ts、payoutChainCheck.ts、payoutDisputeSpec.ts、payoutProbe.ts、payoutRetrySpec.ts、payoutStuck.ts、pendingRounds.ts、pendingRoundsSpec.ts、permissionHolders.ts、permissions.ts、platformConfigAudit.ts、platformReports.ts、playerAccessSpec.ts、playerBetView.ts、playerBets.ts、playerLogout.ts、playerNo.ts、playerNoGen.ts、playerNoSpec.ts、playerRewardColumnsSpec.ts、playerRewardCredits.ts、playerRewardsSpec.ts、playerStats.ts、playerStatsPeriods.ts、playerUiV2Config.ts、prisma.ts、profile360.ts、profileConfig.ts、profileEngine.ts、profileMetricDefs.ts、profileMetrics.ts、profileRefresh.ts、profileSnapshot.ts、profileSummary.ts、promoApplicationErrors.ts、promoApplicationExec.ts、promoApplicationSpec.ts、promoApplicationStates.ts、promoApplications.ts、promoBackfill.ts、promoBlocks.ts、promoBoost.ts、promoBoostSpec.ts、promoCapSpec.ts、promoCaps.ts、promoConditionDisclosure.ts、promoCopy.ts、promoDailyWindow.ts、promoDispatch.ts、promoDryRun.ts、promoDryRunGates.ts、promoEventInput.ts、promoExecutor.ts、promoFields.ts、promoFormulas.ts、promoGrantCore.ts、promoGrantSql.ts、promoIdentity.ts、promoInvocationExecutor.ts、promoKinds.ts、promoLifecycle.ts、promoLimitPeriods.ts、promoLimitScope.ts、promoOptIn.ts、promoOptInSpec.ts、promoPlayer.ts、promoPlayerContext.ts、promoPlayerCopy.ts、promoPlayerTerms.ts、promoPriorGrants.ts、promoProgress.ts、promoProgressStore.ts、promoRuleAdmin.ts、promoRuleCache.ts、promoRuleEval.ts、promoRuleStats.ts、promoRules.ts、promoScopeCopy.ts、promoSelection.ts、promoSinceLastSpec.ts、promoSpecDraft.ts、promoSpecDraftService.ts、promoStates.ts、promoStatsSpec.ts、promoSubscribers.ts、promoSweepExecutor.ts、promoSweepSpec.ts、promoWindowDays.ts、promoWithdrawalHolds.ts、promoWithdrawalSpec.ts、provablyFair.ts、providerCapabilities.ts、providerConfigFieldSpec.ts、providerConsole.ts、providerConsoleSpec.ts、providerContractDeviation.ts、providerContractDeviationSpec.ts、providerGames.ts、providerHealthStore.ts、providerInboundReject.ts、providerInboundRejectSpec.ts、providerIntegration.ts、providerIntegrationSpec.ts、providerLimits.ts、providerLimitsSpec.ts、providerProbeSpec.ts、providerPullCursorSpec.ts、providerReconcile.ts、providerRoundGap.ts、providerRoundGapSpec.ts、providerRoundSettled.ts、providerRoundStateSpec.ts、providerRoundTotals.ts、providerRoundVoid.ts、providerRoundsSpec.ts、providerRoundsSql.ts、providerSettlementCore.ts、providerSettlementSpec.ts、providerSignal.ts、providerSignalSpec.ts、providerTokenSpec.ts、providerTxnNet.ts、providerUnsupported.ts、providerUnsupportedSpec.ts、providerVendorSpec.ts、providerVendors.ts、pushVoid.ts、pushVoidRead.ts、pushVoidSpec.ts、rateLimit.ts、rates.ts、rebate.ts、rebateAccrual.ts、rebateClaim.ts、rebateClaimSpec.ts、rebateClaimView.ts、rebateDetailFeed.ts、rebateDetailSpec.ts、rebateLabelSpec.ts、rebateLabels.ts、rebatePlayerView.ts、rebateRulesFormSpec.ts、rebateVenueSpec.ts、recentGames.ts、reconBackfill.ts、reconBackfillSpec.ts、reconBalanceSheet.ts、reconBalanceSheetPage.ts、reconBalanceSheetRead.ts、reconBalanceSheetSpec.ts、reconBalanceSheetViewSpec.ts、reconChannelCapability.ts、reconCircuitBreakActions.ts、reconCircuitBreakSpec.ts、reconCloseReview.ts、reconEvidence.ts、reconEvidenceSpec.ts、reconExceptionAttachments.ts、reconExceptionDeepLinkSpec.ts、reconExceptionEscalate.ts、reconExceptionInflow.ts、reconExceptionInflowSpec.ts、reconExceptionLineUsd.ts、reconExceptionList.ts、reconExceptionMatch.ts、reconExceptionSelfHealSpec.ts、reconExceptionSpec.ts、reconExceptionSupportClaim.ts、reconExceptionSupportClaimSpec.ts、reconExceptions.ts、reconMatchSpec.ts、reconOverview.ts、reconOverviewMetrics.ts、reconOverviewMetricsSpec.ts、reconOverviewSpec.ts、reconRuleRegistry.ts、reconRunsViewSpec.ts、reconSafetyPage.ts、reconSafetyViewSpec.ts、reconSnapshotDisplay.ts、reconSourceList.ts、reconSourceListSpec.ts、reconStatementImport.ts、reconStatementSpec.ts、reconStockBackfill.ts、reconStockBackfillSpec.ts、reconciliationPeriods.ts、recoveryCodeSpec.ts、recoveryCodes.ts、recoveryPathSpec.ts、referralCode.ts、referralCodeGen.ts、referralCodeSpec.ts、referralConfig.ts、referralDaily.ts、referralDailySpec.ts、referralFunnelSpec.ts、referralPageView.ts、referralPlayerLists.ts、referralRateDisplaySpec.ts、referrals.ts、relaxGate.ts、reportTz.ts、reportViews.ts、reportWindow.ts、reporting.ts、retiredMechanisms.ts、rewardBudget.ts、rewardBudgetAdmin.ts、rewardScopes.ts、rewards.ts、risk.ts、riskDedupeSpec.ts、riskDetailSpec.ts、riskEvalSignal.ts、riskEvalSignalSpec.ts、riskHealth.ts、riskHealthSpec.ts、riskPolicySpec.ts、riskPolicyTypes.ts、riskProfile.ts、riskRulesSpec.ts、riskTypeLabels.ts、roundFilterCodes.ts、roundInfoSpec.ts、roundNo.ts、roundNoGen.ts、roundNoLookup.ts、roundNoSpec.ts、roundReversal.ts、roundReversalSpec.ts、scheduler.ts、scoringConfig.ts、scoringEngine.ts、scoringMetrics.ts、scoringPeriods.ts、scoringReferenceDist.ts、scoringSpec.ts、scoringView.ts、secretBox.ts、secretBoxSpec.ts、secretHealth.ts、secretHealthSpec.ts、securityNotice.ts、segmentSpec.ts、serviceHealth.ts、session.ts、sessionCleanup.ts、sgpay.ts、sgpayCallback.ts、sgpayPoll.ts、sgpaySign.ts、sgpaySpec.ts、signerAuth.ts、signerAuthSpec.ts、simulationPrisma.ts、singaporeTime.ts、siteMeta.ts、siteTime.ts、skinSpec.ts、snapshotAgeSpec.ts、solvency.ts、solvencySpec.ts、sound.ts、specConfirm.ts、specFieldMeta.ts、specReadback.ts、splitWithdrawalSpec.ts、stableJson.ts、supportAttrs.ts、supportDataApi.ts、supportDataShape.ts、supportIntegration.ts、sweepByChain.ts、sweepByChainSpec.ts、sweepExceptionSpec.ts、sweepFailures.ts、sweepVerify.ts、sweepVerifySpec.ts、switchOffSpec.ts、systemBalanceRollup.ts、tenant.ts、tenantCache.ts、tenantConfigEffects.ts、tenantCronSpec.ts、tenantDashboard.ts、tenantLaunch.ts、tenantLimitsZod.ts、tenantReports.ts、tenantSaveResult.ts、tenantTime.ts、tenantTimezone.ts、tenantWallTime.ts、tokenRegistry.ts、tokenRegistrySpec.ts、totp.ts、trackPaths.ts、tronDepositIntake.ts、tronDepositSpec.ts、tronRate.ts、tronRead.ts、tronScanRate.ts、turnoverCoef.ts、txRetry.ts、unanchoredCredit.ts、unanchoredCreditDay.ts、unanchoredCreditSpec.ts、uniqueConflictSpec.ts、upstreamCatalog.ts、upstreamCover.ts、vendorImageSpec.ts、venueGroupSpec.ts、venueKeyedConfig.ts、venueMarginFacts.ts、venueMarginSpec.ts、venueOverviewSpec.ts、venueResolveTally.ts、venueSpec.ts、venues.ts、versionedCache.ts、vipConfig.ts、vipPeriods.ts、vipRewardHistory.ts、vipRewards.ts、vipStipendSpec.ts、vipTierView.ts、vipView.ts、vipXp.ts、visit.ts、wagerPlayerView.ts、wagerScopeView.ts、wagerVenueSpec.ts、walletConflict.ts、walletHistoryView.ts、walletRefCell.ts、walletRoundNo.ts、withdrawNotice.ts、withdrawalAddresses.ts、withdrawalConfigSpec.ts、withdrawalCooldownSpec.ts、withdrawalRiskVerdict.ts、withdrawals.ts、withdrawalsConfigShim.ts

**`src/integrations` 文件**:integrations/chainWatcher.ts、integrations/cryptogame/client.ts、integrations/cryptogame/signing.ts、integrations/cryptogame/wallet.ts、integrations/elitehubz/betdata.ts、integrations/elitehubz/catalog.ts、integrations/elitehubz/client.ts、integrations/elitehubz/spec.ts、integrations/elitehubz/vendors.ts、integrations/elitehubz/wallet.ts、integrations/gameAggregator.ts、integrations/launch.ts、integrations/payments.ts、integrations/payoutWatcher.ts、integrations/providerRegistry.ts
<!-- AUTO:inventory:end -->
