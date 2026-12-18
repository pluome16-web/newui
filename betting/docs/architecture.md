# 架构总览

面向需要理解系统如何工作的人 / Claude。CLAUDE.md 指向这里,细节集中在此。

## 1. 多租户隔离

单部署多品牌白标。租户来源:
- 公开页:`resolveTenant()` 按请求 `Host` 解析(本地回退 `DEFAULT_TENANT_SLUG`)。
- 认证后:权威是会话 `user.tenantId`,不信前端传参。
- 后台:`adminScope` 派生 `tenantFilter`(监管/跨租户,超管放开、租户管理员收敛)与 `accountScope`(本组织资金)。

所有业务表带 `tenantId`,行级隔离。完整规则与自检见 `.claude/rules/multi-tenant-isolation.md`。
关键文件:`src/lib/tenant.ts`、`adminScope.ts`、`auth.ts`、`permissions.ts`。

## 2. 资金与双分录账本

- 金额:BigInt 最小单位,USD 本位;禁浮点(`src/lib/money.ts`)。
- 账本:`Account` + `JournalEntry` + `Posting`,每分录 postings 和为 0;变动只经 `postJournal`;防穿透,冲正用 `allowNegative`(`src/lib/ledger.ts`)。
- 详见 `.claude/rules/money-and-ledger.md`。

## 3. 充值状态机

加密与法币**统一为"确认后到账"**:
1. 创建订单 `createDepositOrder`(pending);加密分配固定地址 `getOrCreateDepositAddress`。
2. 收到到账消息 → `confirmCryptoDeposit` / `creditFiatDeposit`:`USER +` / `EXTERNAL -`,折算 USD 入账。
3. 退款/差错 → `reverseDeposit`:`USER -` / `EXTERNAL +`。
对账/结算批次导入支持 `SettlementBatch` / `SettlementLine`。文件:`src/lib/deposits.ts`。

提现:申请即冻结(`USER −` / `EXTERNAL +`)→ 审核通过/拒绝(可逆),需支付密码;放行时手续费 `EXTERNAL → HOUSE`。**加密链上出款**(方案 T · 平台零私钥):approve→`PROCESSING`+`payoutStatus` QUEUED→SENT→CONFIRMED(`PayoutStatus` 状态机),M2 signer 原子领取(`payoutClaimedAt` TTL)持金库私钥签发,`payoutWatcher` 校验链上 Transfer 后到账,失败全额退款;防双花以 FOR UPDATE 行锁 + 链上探针(`payoutProbe.ts`)。文件:`src/lib/withdrawals.ts`、`src/lib/payoutProbe.ts`、`src/integrations/payoutWatcher.ts`。**资金核心资损审计**(18 处全修)见 `CHANGELOG.md`。

## 4. 可证明公平游戏

- 算法 `HMAC-SHA256(serverSeed, clientSeed:nonce)`,流程:承诺 `sha256(serverSeed)` → 揭示 → 公开复算。
- 自研:Dice / Limbo / Coinflip / Plinko 共用通用引擎 + 双分录结算;六合彩走**独立开奖/结算链路**(`lottery.ts`),不共用 `engine.ts`。**导入的历史开奖**(2026-09-13 T15)另存 `LotteryHistoryDraw`,只喂玩家页近期开奖 / 路单的展示,不进期次表、不进任何报表或资金路径(读者白名单守卫钉着)。**玩法规则**(2026-09-13 T16)另存 `LotteryRuleDoc`(每租户每彩种一篇 markdown),不进 `LotteryConfig`,下注与读配置的路径不读它;markdown 渲染配置全仓一份(`lotteryRuleMarkdown`,不渲染原始 HTML 与图片)。**结算后效果的幂等锚**(2026-09-18 战役「六合彩结算吞吐」T06a)另存 `LotteryDrawEffect`(每期每人每种效果一行:中奖信 / 大奖标记,唯一约束保证恰好一次);当前只有表结构,读写它的订阅者在 T06b。
- 第三方(**cryptogame / EliteHubz 两家**,2026-09-04 起 —— 我方直连的「PP 电子」模拟器整家退役):无缝钱包,cryptogame 走 `src/lib/providerGames.ts`,EliteHubz 适配在 `src/integrations/elitehubz/*`(目录同步 + 五动词钱包回调);launch 按 `game.provider` 派发(`src/integrations/launch.ts`)。均与自研结算链路分开。**Pragmatic Play 这个厂牌仍在供货,但走 EliteHubz 聚合商(厂牌键 `PRGM`),不是直连。**
- 商业结算层(`cryptogameSettlement.ts` + `admin/provider-settlement`):**平台 ↔ 游戏方**的账 —— 与租户拆账、平台向租户计费是**三笔不同的账**;零资金动作,只存档/对照/留凭证。
- 红线见 `src/games/CLAUDE.md`。

- 注单号(2026-09-10,战役「注单编号与状态」T03):三条下注链路(自研 · 三方 · 六合彩)在**各自的下注事务里**调同一个发号函数(`src/lib/roundNo.ts`),号存进独立的登记表 `RoundNo`(号 = 主键,`(租户, 线, 锚)` = 幂等锚),**不挂在业务表上**。三条线共用一个号池,所以客服拿到一个号不必先猜它是哪条线的。当前只落库、尚未露出。

## 5. 游戏上下架(三层)

平台授权 → 租户上架 → 玩家可见。链接路由用共享 `gameHref()`(彩票 `LOTTERY_CODES` → `/lottery/{code}`,provider → `/games/launch/[encoded]`,自研 → `/games/[code]`)。浏览维度有**两把尺子**:玩法分类(`gameCategories`,决定资金口径)与厂商(仅展示,`src/app/games/providers.ts`)。

## 5.5 营销 / 奖金账本

- 模型:`PromoRule`(规则+生命周期)、`RewardGrant`(L1 幂等出口)、`RewardBudget`(机制/规则预算)、`BonusGrant`(每用户锁定奖金+打码进度)、`Campaign`(**只剩历史档案**+迁移产物预算账本;生命周期在 PromoRule);新增 `AccountType.BONUS`。
- 奖金是**锁定余额**:领取 `EXTERNAL → BONUS`(不可提现/不可下注);真金投注通过 `recordWagering`(挂在 `games/engine.ts`、`integrations/cryptogame/wallet.ts`、`integrations/elitehubz/wallet.ts`、`lib/lottery.ts` 的下注事务内)推进打码;达标自动 `BONUS → USER`(超 `maxConvert` 没收),到期/取消没收。全程经 `postJournal`,借贷相抵。(账本后续又增 `AccountType.REFERRAL`(返佣待结算)、`RAKEBACK`(VIP 返水待结算);全量见 `data-model.md`。)
- 触发(2026-07-24 起 = **L3 规则引擎唯一路径**):EVENT(充值,`promoExecutor` immediate 订阅)/ SWEEP(返现,`promoSweepExecutor` 每小时)/ INVOCATION(手动,`grantByRuleInvocation`)。金额公式 percentOf/tiered/ladder/fixed,幂等 `promo:{ruleId}:{锚}`,预算 fail-closed,riskBand=high 引擎级硬闸。Campaign 表仅存历史与迁移产物预算账本。
- 隔离:活动/发放按租户;权限 `marketing.manage`。文件:`src/lib/{promoExecutor,promoSweepExecutor,promoInvocationExecutor,rewards,rewardBudget,bonus}.ts`(`campaigns.ts` 只读档案)。详见 `docs/marketing.md`。

## 6. 通知与公告

平台→租户站内信、租户→用户站内信、租户→全体公告;事务邮件(验证/密码重置/登录提醒)走租户自配 SMTP(`src/lib/mailer.ts`),营销触达方向(邮件模板/短信/推送)未接。
模型 `Notification` / `NotificationRead` / `Announcement`;文件 `src/lib/notifications.ts`。

## 7. 前端

- 玩家端:Tailwind + **Aurora Glass** 设计系统(`.claude/rules/frontend-aurora.md`,规范见 `docs/design-system.md`)。
- 后台:Ant Design 5(左菜单 + 右内容),独立会话。
- 弹窗用 `ui/Modal`(portal);钱包用全局事件 `wallet:open` / `wallet:changed`。

## 8. 分布式自托管 + 中心数据汇聚(白标授权部署)

两种部署模式共存,由 `DEPLOYMENT_MODE` 切换(默认中心化托管,`instance`=租户自托管):
- **实例侧**(`src/lib/reporting.ts`):Postgres AFTER 触发器**全表捕获**业务写(事务安全、ORM 无关、排除基础设施表 + 脱敏密钥列)→ 上报时计**哈希链**(`prevHash`/`hash`,advisory lock 防并发分叉,金额走文本通道不经 JS Number)→ 经 `/api/internal/report` 推中心;`license.ts` Ed25519 离线验签(中心宕机不影响)。
- **中心侧**(`src/lib/central*.ts`):`centralIngest` 去重 + 验链(断链/篡改→告警拒收);`centralRecon` 逐单**链上核真伪** + 漏报探针;`centralLicense` 签发/吊销/心跳/总览聚合;**告警仅软管控——平台不碰租户资金、不自动限制实例**。实例/告警/对账不符展示 + 签发/吊销 license 经 `/api/central/{overview,license}`(`CENTRAL_ADMIN_SECRET` 直连);**平台后台 `/platform/central` 页已于 2026-09-15 删除**,不再有浏览器可视化界面。
- 交付状态见 `product-architecture.md`(本文不维护状态);机制与两模式全貌见 `docs/deployment-modes.md`,原始设计见 `docs/prd/2026-07-05-distributed-self-host.md`。

## 9. 对账差错台(T3,战役「对账优化」)

对不上的每一笔都变成一张有人管、有时限、关不掉假的差错单。模型 `ReconException`(差错单)/`ReconExceptionNote`(时间线,只追加)/`ReconMatch`(配对凭据);服务层文件 `src/lib/reconException*.ts`(第②段新建,本次只交付表结构)。数据接入层(T6ab 第①段)另建六张表:观测存证与结论只追加(`ReconObservation`/`ReconRun`/`ChannelBalanceSnapshot`/`ReconBackfillJob`),数据源健康可覆盖写、照 `ChainScanStatus` 同构(`ReconSourceHealth`/`ReconSourceDaily`);读写层 `reconEvidence.ts` 第②段建。**批量熔断**(T8a 第①段):单维度单窗口一轮准备新建的差错单超门槛(§3.9)时留痕的 `ReconCircuitBreak` 表,判定/建单(第②段)与运营放行/重跑入口(第③段)待后续段交付。**商户出金登记**(T10e 第①段):`MerchantWithdrawalRegistration` 表记运营从通道商户余额提走的钱(只追加、状态单向 `PENDING→CONFIRMED|VOID`),审批通过后 D06 余额粗核从差额里扣掉;登记接口、审批动作、扣除与页面待第②段交付。**准调节表**(T15 第①段):`ReconBalanceSheet` 表每租户 × 通道 × 日存一张「我方应有 ± 调节项 ⇔ 对方实有」的调节结论(只追加、照 `ReconRun`,三态 `BALANCED`/`UNBALANCED`/`UNRESOLVABLE`);计算、建单与定时任务待第②段,调节页待第③段。**对账体系任何时候都不写分录**(PO 2026-09-22 定)——差错体系与账本执行层(`ledger.ts` 等)之间有禁 import 守卫。全貌见 `docs/prd/2026-09-22-reconciliation-system.md`,交付状态见 `product-architecture.md`,模型细节见 `data-model.md`。
