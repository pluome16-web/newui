import 'server-only';
import crypto from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';

// Distributed self-host — instance-side capture (PRD 2026-07-05-distributed-self-host, P1).
// Every BUSINESS write is captured into OutboxEvent so a central service can reconstruct
// this instance's state. Capture is done by **Postgres AFTER triggers** (not an ORM hook)
// so it is:
//   - transaction-safe: the OutboxEvent insert is in the SAME transaction → a rolled-back
//     business write also rolls back its event (no phantom events). This was verified to be
//     BROKEN with a Prisma client extension (separate connection) — triggers fix it.
//   - ORM-agnostic: raw SQL writes are captured too.
// Active ONLY when DEPLOYMENT_MODE=instance (installCaptureTriggers is called at instance
// startup); the default/central deployment never installs triggers → zero impact.
//
// Scope = business data. Excluded tables: infrastructure (self-loop/noise) + ephemeral/auth
// (churn, non-business) + derivable state. Secret columns are stripped from the payload —
// auth credentials never leave the instance. Each event's `pk` is the row's REAL primary key
// (whatever its columns are called — see `outbox_pk` below), not an `id` column.

export const CAPTURE_EXCLUDED_TABLES = new Set<string>([
  // infrastructure (would self-loop or is noise)
  'OutboxEvent', 'InstanceState', 'SystemState', 'ChainCursor',
  // 每条链每轮扫描都写一行(约 15 秒一轮 × 启用的链数)——**与 `ChainCursor` 同一性质**:
  // 运行时痕迹,不是业务事实。捕获它等于给一个高频面再加一倍写放大,
  // 而中心拿到的是「某实例某条链上一轮成没成」——那属于实例健康,不属于业务数据,
  // 自托管侧要看它应该看自己的对账页(2026-09-01 盘点 F2 就是给运营看的那一页)。
  'ChainScanStatus',
  // 对账数据接入层的两张运行时状态表(T6ab 第①段,战役「对账优化」,2026-09-25)。
  // **与上面 `ChainScanStatus` 同构、同理由**:记的是数据源"此刻"健不健康这一运行时状态,
  // 不是业务事实——自托管侧要看健康就看自己的对账页,中心侧监管跨租户资金已经有
  // `ReconException` / `ReconRun` 两张事实表兜底(见下方 CAPTURE_INCLUDED_TABLES)。
  // `ReconSourceDaily` 每次尝试都 +1(每次链上扫描/三方查询各写一次),捕获 = 给一个
  // 高频面再加一倍写放大,与 `ProviderNonce` / `EventDispatch` 同一档。
  'ReconSourceHealth', 'ReconSourceDaily',
  // `ReconObservation`(T6ab 第①段):**对方那本账的副本**,与下方 `ProviderBetOrder` 同族
  // 同理由——不是我方发生的事实,量随对账维度的扫描频率走(每个事实一行,如每笔链上交易/
  // 每张 SGPay 订单各一行),捕获 = 每轮核对产生等量上报事件。它与我方数据的差异一旦被
  // 判定为"对不上",会落进 `ReconException`(已被捕获);中心要的是这个结论,不需要原始副本。
  // 可从外部数据源(链上节点/浏览器、SGPay 接口、运营上传的文件)重新拉取,不是"重建不出来"。
  'ReconObservation',
  // 平台维护的代币目录(2026-09-02)。**平台配置,不是租户业务事实** ——
  // 它回答的是「这条链上 USDT 的合约地址是多少」,那是链的事实、全实例共用一份,
  // 上报到中心既没有归属可言(没有 tenantId),也不构成任何业务数据。
  // 自托管实例改了目录属于本实例的运维动作,由本地审计日志留痕(platform.token.upsert)。
  'ChainToken',
  // 游戏供应商接入配置(2026-09-04,PRD provider-integration-console)。**与 `ChainToken` 同一性质**:
  // 平台配置、没有 tenantId、全实例共用一份。而且 `config` 里装的是三家的签名密钥密文 ——
  // 供应商凭据**绝不许离开实例**,REDACT 只能剥顶层列、剥掉 `config` 之后这一行也剩不下什么。
  // 自托管实例改了接入配置属本实例运维动作,由本地审计日志留痕。
  'ProviderIntegration',
  // 厂牌币种清单(2026-09-05,T15)。**与 `ChainToken` / `ProviderIntegration` 同一性质**:
  // 平台配置、没有 tenantId、全实例共用一份。它回答的是「对方的 JILI 支持哪几种币种」——
  // 那是供应商侧的事实,不是任何一家租户的业务数据;中心拿到别家实例的这份副本毫无用处,
  // 而实例自己丢了它,下一轮目录同步就重新拉回来了(不是灾备意义上的「重建不出来」)。
  'ProviderVendor',
  // 归集留痕(2026-09-01 F6 下半)。**这一条是业务事实,不是运行时痕迹** ——
  // 它记的是「钱从哪挪到哪」,自托管实例的运营与平台侧对账都要看。
  // 写入频率也低(每次归集一行,不是每轮一行),没有写放大问题。
  // 所以它**不在**排除名单里,登记进上报中心那一边(见下方 CAPTURE_INCLUDED_TABLES)。
  // 三方回调防重放锚(§3.1,2026-08-25):**一小时就清空的运行时痕迹**,不是业务事实。
  // 每笔三方下注/派彩回调写一行,捕获 = 给高频面再加一倍写放大,而中心拿一堆
  // 已过期的 nonce 毫无用处 —— 重放判定只对「此刻这台库」有意义,重建后从空表开始反而正确。
  'ProviderNonce',
  // L2 投递状态(#157/A3):实例运维态,捕获=自托管每事件放大 2N→2N+订阅者数×N,
  // 且中心用不上别家的投递水位。RebateAccrualLog **不排除**(域内幂等锚,重建后仍需生效)。
  'EventDispatch',
  // 行为埋点的日聚合(地基批 3):**派生数据**,由 AnalyticsEvent 的 telemetry 行压出来。
  // 两条理由:① 它的上游 telemetry 事件本身就是"可丢"档,给一份派生物做灾备重建没有意义;
  // ② 归档 job 一次会 upsert 成千上万行(每人每天一行),捕获 = 一次归档产生等量上报事件。
  // 中心要的是资金事实,不是别家玩家看了几个页面。
  'UserDayStat',
  // 画像每日快照(地基批 4):同理是**派生数据**,由底表(账本/注单/订单)算出来的。
  // 中心真要重算,拿已经上报的底表重算即可,不需要一份派生副本;
  // 而它每天每人一行,捕获 = 每轮刷新产生等量上报事件。
  'ProfileSnapshot',
  // 客户评级(2026-09-14,PRD advanced-scoring):**与 ProfileSnapshot 完全同一性质** ——
  // 三张表全是派生数据,由底表(账本/注单/订单)算出来,而那些底表本来就在上报。
  // 中心真要看客户分层,拿已上报的底表自己算,算得还更准(它手里是全量原始数据)。
  // 逐张的理由:
  // · UserScore —— 每玩家一行、每日 upsert;丢了跑一次批算就重建。
  // · UserScoreHistory —— **每玩家每天一行**,与 UserDayStat 同一个写放大形态:
  //   十万日活 = 每天十万条上报事件,而中心拿一堆派生分数没有监管价值。
  // · ScoreReferenceDist —— 一家租户自己人群的分位快照,换一家就没有意义;
  //   中心不会拿别家的分布给任何人评分。
  // **本功能不接任何发钱路径**(不进营销圈人、不碰 VIP、不参与提现判定),
  // 所以它不产生任何需要跨实例监管的资金事实 —— 这是排除成立的前提,
  // 哪天它开始决定发钱,这三行要回来重新判。
  'UserScore', 'UserScoreHistory', 'ScoreReferenceDist',
  // 密码重置 / 邮箱验证令牌(2026-08-05):**短命的一次性凭据**,不是业务事实。
  // 两条理由:① 它们本来就 30 分钟过期、用完即焚,重建一个已过期的令牌毫无意义;
  // ② 上报一张「凭据表」是白白扩大密钥面 —— 即使只有哈希,也没有任何理由让它离开租户服务器。
  // 重置**发生过**这件事由审计与 `User.passwordResetAt/Via` 承载,那两处照常上报。
  'PasswordResetToken', 'EmailVerifyToken',
  // 两步验证的备用恢复码(2026-08-30):**同上,而且更硬**。它不是"短命的",
  // 是**长期有效的凭据** —— 恰恰因此更没有理由离开租户服务器。
  // 即使只存 sha256,上报一张凭据表也只是白白扩大密钥面;
  // 而中心侧没有任何消费方要读它(「这个人开没开 2FA」由 `User.twoFactorEnabled` 承载,那一列照常上报)。
  'TwoFactorRecoveryCode',
  'CentralEvent', 'CentralAlert', 'CentralRecon', 'CentralLicense', 'CentralInstance', 'CentralSnapshotRow',
  // 游戏方商业结算(2026-07-28):**平台↔游戏方**的对账单与应付分成,平台域数据、无租户维度。
  // 排除的两条理由:① 自托管实例按 A2 约束禁三方游戏,这两张表在实例里恒为空,上报纯噪声;
  // ② 日单每小时被 job 重算重写(我方侧快照随账本变),捕获=按小时的写放大。
  // 中心也用不上别家与游戏方的商务条款。
  'ProviderDailyStatement', 'ProviderSettlement',
  // 三方注单明细(2026-08-03):**对方账的副本**,不是我方发生的事实。
  // 排除的两条理由:① 自托管实例按 A2 约束禁三方游戏,这张表在实例里恒为空;
  // ② 它由每日批量拉取整批写入,捕获 = 一次拉取产生等量上报事件。
  // 中心要的是资金事实(那已在 ProviderTransaction 里),不需要别家玩家押了什么。
  'ProviderBetOrder',
  // 大模型用量流水与月度聚合(LLM 管道批):**派生的运营数据**,中心要的是资金事实。
  // 这两张表记的是"租户自己花了多少 AI 钱",与平台资金无关(密钥与账单都在租户那边);
  // 而明细表逐次调用一行,捕获 = 每次 AI 调用产生一条上报事件。
  'LlmUsage', 'LlmUsageMonth',
  // 游戏挑战活动的进度状态与明细(2026-08-03)。**两条理由**:
  // ① 它们可由已捕获的事件推导(注单/期次都在捕获面内),中心不需要第二份;
  // ② 量 ∝ 投注,捕获 = 每注多一条上报事件。**发放本身仍被 RewardGrant 捕获**,
  // 所以「谁拿了多少钱」的审计链不缺 —— 缺的只是过程明细,那属于实例本地。
  'PromoProgress', 'PromoProgressEntry',
  // 大模型留痕与画像摘要缓存(画像摘要批):同上,派生的运营数据。
  // 留痕逐次调用一行且存全文,捕获 = 把整段对话内容也上报到中心 —— 那既无意义也扩大了面。
  'LlmTrace', 'ProfileSummary',
  // AI 说「做不到」的台账(2026-08-08):**排除**,与上面的留痕同一档。
  // 它逐行存的是**运营亲手打的那句话** —— 而 PRD §3.6 的产品决定是
  // 「明细只租户自见,平台只看一个聚合条数,要看明细得找租户要」。
  // 捕获 = 上报中心 = 平台读得到原文,那正好把这条决定架空了。
  // ⚠️ 勘误:PRD §3.6 末尾那句「新表进捕获清单按既有规则处理」与同节的
  //    「明细只租户自见」是冲突的(既有规则 = 未排除即捕获)。以产品决定为准,故排除。
  'PromoCantDo',
  // ephemeral / auth (high churn, non-business)
  'Session', 'OperatorSession', 'ProviderGameToken',
  // 登录判定留痕(异地/新设备提醒,2026-08-06):**排除**,与上面的 Session 同一档。
  // 三条理由:① 量 ∝ 登录次数,捕获 = 每次登录多一条上报事件;
  // ② 它是**对具体的人做出的判断 + 设备指纹 + 地理**,与画像三列同一性质 ——
  //    租户自己的安全运营数据,没有任何理由离开租户服务器,中心侧也没有代码读它;
  // ③ 中心要的是资金事实,不是别家玩家用什么浏览器登录。
  // **重建后果已想过且安全**:实例回放重建后本表为空 → 已知集合为空 → 走冷启动分支
  // (静默建基线,不提醒),不会因为重建而给全站发一轮提醒。
  'LoginEvent',
  // 后台操作员的登录留痕(2026-09-20,PRD 批 3 §6):**排除**,理由与上面 `LoginEvent` **逐条同源** ——
  // 它是同一族数据(设备指纹 + 地理 + 对具体的人做出的判断),量 ∝ 登录次数,中心侧没有代码读它,
  // 而中心要的是资金事实,不是别家实例的运营在用什么浏览器登录后台。
  // **重建后果同样安全**:回放重建后本表为空 → 已知集合为空 → 走冷启动分支(静默建基线,不提醒)。
  // ⚠️ 选 INCLUDED 的后果是静默的:自托管每次后台登录多一条上报事件,且设备指纹与地理
  //    离开租户服务器 —— `test/capture.test.ts` 只判「二选一」,选错那边它不会红,
  //    所以这条归属由 `test/twoNewTablesSchema.test.ts` 单独钉着。
  'OperatorLoginEvent',
  // 地址派生计数器:**可推导** —— `deposits.resyncAddressIndex` 在撞 (family,address) 唯一约束时
  // 按 DepositAddress 的最大派生下标把它重置,重建库上从 0 起步也不会发出重复地址(DepositAddress 照常上报)。
  // 勘误(2026-09-10):这里原写「复合主键、没有 id 列,主键取不到」—— 捕获已改为按真实主键取值,
  // 那条技术理由不再成立;现在仍排除只靠「可推导」这一条。改不改成上报待 PO 定。
  'AddressIndexCounter',
  // 静态参考数据:IP 段 → 国家(DB-IP Lite)。**必须排除**,两个理由缺一不可:
  // ① 它是公开数据集,对所有租户是同一份,中心不需要一份副本;
  // ② 捕获是行级触发器 —— 一次导入 40 万行 = 40 万条上报事件,直接撑爆实例的 outbox。
  'GeoIpRange',
  // 匿名访客的来源流水(获客采集,2026-08-02):**排除**。两条理由:
  // ① 它是匿名访客的运营数据,中心做的是跨租户资金监管,用不上别家的渠道来源;
  // ② 量与访问成正比 —— 捕获 = 自托管实例每来一个带来源标记的访客就多一条上报事件。
  // **注意 `User` 上物化的 acq* 字段随 User 一起被捕获**(User 本来就在 INCLUDED 里),
  // 那是对的:它是账号的属性,不是访客流水。
  'AcquisitionTouch',
  // 限流固定窗口计数(2026-09-14 PO 定:不上报)。**运行时痕迹,不是业务事实** ——
  // 与 `ChainScanStatus` / `ProviderNonce` 同一性质:登录 / 注册 / 提现这类敏感请求每来一次就写一次,
  // 捕获 = 给高频面再加一倍写放大;中心拿别家实例「某个 IP 这一分钟试了几次」毫无监管价值;
  // 窗口一过就作废,实例回放重建后从空表开始反而正确。
  // 它原来登记在上报那一边(「充值 / 提现 / 结算」那一行),而它与资金无关 —— 登记错了位置。
  // ⚠️ 已知边界:`installCaptureTriggers` 只给**要上报**的表重装触发器,不拆被移出名单的表上的旧触发器。
  // 本条决定时线上没开实例模式、自托管分发(P4)未交付,不存在装过旧触发器的实例,故不补拆除逻辑。
  'RateWindow',
  // prisma bookkeeping
  '_prisma_migrations',
]);

/**
 * **被捕获**的表清单 —— 一份显式登记册,不是运行时过滤器(捕获触发器按「未排除即捕获」
 * 工作,本 Set 不参与该判断)。
 *
 * 为什么需要它(阶段 2a A3,评审 P2-9 连带):新建一张表**默认就被捕获**,漏登记的后果是
 * 自托管每次写放大翻倍、无用数据上中心 —— 而且**没有任何测试会红**,因为捕获发生在数据库
 * 触发器里,业务代码看不见。于是「忘了想这件事」是零成本的,直到线上才发现。
 *
 * `test/capture.test.ts` 断言:schema 里每个 model 必须出现在 EXCLUDED ∪ INCLUDED 中**恰好一次**。
 * 加表不登记 = 单测直接红,逼一次显式决定:这张表要不要上报中心?
 */
export const CAPTURE_INCLUDED_TABLES = new Set<string>([
  // 租户与配置
  'Tenant', 'TenantDomain', 'TenantGame', 'Operator', 'AdminRole', 'AuditLog', 'SeedState',
  // 玩家与账务
  'User', 'Account', 'JournalEntry', 'Posting', 'Transaction', 'WithdrawalAddress',
  // 收款地址黑名单(2026-09-20,PRD 批 5 §3.2):**上报**,照上一行 `WithdrawalAddress` 的先例 ——
  // 它是租户对**链上地址**(公开信息)做的风控处置,低频写(运营手工加/删一行),
  // 而中心做跨租户资金监管时,「这家把哪些收款地址拉黑了」正是要看得到的事实。
  // 它与 LoginEvent 那一族的分界:那边是对**人**的判断 + 设备指纹 + 地理,这边是对**地址**的处置。
  // ⚠️ 同上:`capture.test.ts` 选错集合不会红,归属由 `test/twoNewTablesSchema.test.ts` 钉着。
  'BlockedWithdrawalAddress',
  // 充值 / 提现 / 结算
  'DepositOrder', 'DepositAddress', 'SettlementBatch', 'SettlementLine',
  // 归集留痕(2026-09-01 F6 下半):记「钱从哪挪到哪」,是业务事实;写入频率低(每次归集一行)
  'SweepRecord',
  // 游戏与三方
  // TenantCategoryOverride 与 GameCategory 同族:租户配置、低频写(只在运营改分类显示时落一行),
  // 中心做跨租户监管时要看得到「这家把哪个厅改名/藏了」——藏厅会直接改变该租户的可玩范围。
  // GameVendorOverride(二级分类=厂商的平台级覆盖,2026-08-28)同族同理由:平台配置、
  // 极低频写(只在运营改厂商显示名/排序/隐藏时落一行)。**必须被捕获** —— 它的 `hidden`
  // 只影响二级导航、不影响可玩范围,但显示名会出现在玩家的返水费率表里(vipView 的厂商行),
  // 中心做跨租户监管时要看得到「这家把哪个厂商叫成了什么」。
  'GameRound', 'ProviderGame', 'ProviderTransaction', 'GameCategory', 'GameCatalogCategory',
  // MiniGameRound(营销小游戏的局,2026-09-19):与 GameRound 同族同理由 —— 每注一行的真金业务事实,
  // 只是刻意住在另一张表里(不进营销读方,PRD 2026-09-19-minigames-wheel-chohan §3.1)。
  'MiniGameRound',
  // RoundNo(注单号登记表,2026-09-10 战役「注单编号与状态」T03):**被捕获**,与上一行的
  // GameRound / ProviderTransaction 同族同理由 —— 每注一行的业务事实。量 ∝ 投注,但它与
  // 注单本身同量级(一注一行),不是额外的写放大档;而且**推导不出来**:号是随机的,
  // 自托管实例回放重建后少了它,玩家手里的注单号在重建库上全部查不到(不是落回某个默认值)。
  'RoundNo',
  // GameSubCategory / GameSubCategoryMember(自建二级与它的成员,2026-08-28)同族:
  // 平台或租户的配置、低频写。成员表**必须被捕获** —— 它现在是费率的一层
  //(自建二级 > 厂商),自托管实例回放重建后少了它,那一层会静默落回厂商档。
  'TenantCategoryOverride', 'GameVendorOverride', 'GameSubCategory', 'GameSubCategoryMember',
  // TenantVendorImage(租户自传的厂商横幅图,2026-09-20 亚洲版首页)与上一行的 GameVendorOverride 同族同理由:
  // 租户配置、极低频写(只在运营换厂商图时落一行)。**必须被捕获** —— 玩家端首页厂商卡用哪张图由它决定,
  // 自托管实例回放重建后少了它,首页会静默退回内置封面,而页面看起来完全正常。
  'TenantVendorImage',
  // RebateVenue / RebateVenueGame(场馆表与它的成员,2026-09-07 战役「返水按场馆定价」T01):
  // **与上面那两张同族、同理由,而且更硬** —— 它们不是费率的"一层",它们就是费率的分桶维度本身
  //(返水/打码/成长三个旋钮都按场馆定价)。自托管实例回放重建后少了它们,不是落回某个上层档,
  // 是**每款游戏都变成"未归属"** → 不返水、打码 0%,而这是 fail-closed 的设计、不会报错。
  // 写频率与它们一样低:运营改配置时落一行,外加目录同步自动建厂商行(T02)。
  'RebateVenue', 'RebateVenueGame',
  'GameImage', 'GameCatalogImage', 'Banner',
  // 彩票
  'LotteryDraw', 'LotteryBet', 'LotteryConfig',
  // LotteryHistoryDraw(导入的历史开奖,2026-09-13 战役「六合彩修复」T15):**被捕获**,与 `LotteryDraw` 同性质 ——
  // 租户业务事实(玩家页近期开奖 / 路单的一半数据来源)、低频写(运营导入一批落一批),且**推导不出来**:
  // 号码是运营从官方粘进来的。自托管实例回放重建后少了它,新站玩家页的走势会整片退回空白,零报错。
  // 它不进任何资金路径,所以捕获它不会让中心侧的报表多出钱 —— 那是读者白名单守的事,不是捕获归属。
  'LotteryHistoryDraw',
  // LotteryRuleDoc(玩法规则 markdown 原文,2026-09-13 战役「六合彩修复」T16):**被捕获**,与 `LotteryConfig` 同族 ——
  // 租户写给玩家看的配置、极低频写(运营改一次规则落一行),且**推导不出来**:原文是运营手写的。
  // 自托管实例回放重建后少了它,玩家页的「玩法规则」入口整个消失,零报错。行最大约 20,000 字,写频率低,无写放大顾虑。
  'LotteryRuleDoc',
  // LotteryDrawEffect(结算后效果的幂等锚,2026-09-18 战役「六合彩结算吞吐」T06a):**被捕获**,
  // 判据与 `RebateAccrualLog` 同一条 —— 它是**域内幂等锚**,不是运行时痕迹:它记的是「这一期这个玩家的
  // 中奖信 / 大奖标记已经做过了」,而它挡着的那两样东西(`Notification` / `RiskFlag`)本身都在上报。
  // 自托管实例回放重建后若信在、锚不在,下一次处理这一期(补漏回看、重试)就会把中奖信**再发一遍**、
  // 大奖标记**再建一条** —— 而那正是这张表要消灭的形态,且零报错。所以锚必须与它挡着的东西同去同留。
  // 推导不出来:哪些人已经发过,只能从锚本身知道(从 `Notification` 反推要靠标题文本匹配,不可靠)。
  // 写入量 ∝ 中奖人数(一期里每个中奖玩家一行中奖信锚,派彩过大奖阈值的再多一行),与 `Notification` 同量级,
  // 不是按注单计的写放大档。
  'LotteryDrawEffect',
  // 营销(L1/L3):**PromoRule 属被捕获** —— 它是租户配置、低频写,中心做跨租户监管要看它
  'Campaign', 'PromoRule', 'BonusGrant', 'RewardGrant', 'RewardBudget', 'CheckinClaim',
  'ReferralEarning', 'ReferralDailyEarning', 'ReferralMilestoneAward', 'RebateSettlement', 'RebateAccrualLog', 'VipReward',
  // 打码流水:域内业务事实(退款反转的依据)。**不排除** —— 判据同 RebateAccrualLog:
  // 自托管实例回放重建后,退款仍要退得回打码;排除掉它,重建库上的退款会静默少退。
  'WagerEntry',
  // 和局退本认定(PRD 2026-10-11-live-push-void):决定日结返水 / 推广日结扣多少,是资金口径的事实,与 RebateAccrualLog 同一侧。
  'ProviderRoundPushVoid',
  // 出款条件义务(2026-09-11,积木台批 2)。**属被捕获**:它直接决定玩家能不能把钱提走 ——
  // 自托管实例回放重建后,义务必须还在;丢了就是「重建那天所有在背义务的玩家当场解禁」,
  // 而账目全对、零报错。判据与 `WagerEntry` 同一条。
  'PromoWithdrawalHold',
  // 返水/返佣加成额度(2026-09-12,积木台批 4b)。**属被捕获**:它带着「已用多少」这个
  // 余额,直接决定接下来还要多发多少钱。自托管实例回放重建后丢了它的形态**分两种,都坏**:
  // 整行丢 = 玩家凭空少一笔加成;只丢 `usedCents` = **额度从头再来一遍,等于多发一倍**。
  // 判据与 `PromoWithdrawalHold` 同一条:带余额/义务的行,重建后必须原样还在。
  'PromoRateBoost',
  // 活动报名(2026-09-13,报名制)。**属被捕获**:它是「这个人算不算参加了这条活动」的
  // 唯一事实,而四条发放路径都拿它当闸。自托管实例回放重建后丢了它的形态是
  // **所有报过名的玩家一夜之间全部退回「未参与」,活动对他们当场停发** ——
  // 账目全对、零报错,玩家只会以为活动坏了。行很小、写入极低频(一个人一条活动一行),
  // 没有写放大顾虑。判据与 `PromoWithdrawalHold` 同一条。
  'PromoEnrollment',
  // 活动发放申请(2026-09-18,批 3 人工审核 / 申请制)。**属被捕获**:它是「这笔钱该不该发、
  // 谁批的、为什么没发」的唯一事实,而钱正是照它上面的**金额快照**发出去的。
  // 自托管实例回放重建后丢了它的形态分两种,都坏:在途的单整批消失 = **玩家申请了却再也等不到**
  // (而且他这一期已经过了,重新申请也算不出那一期的钱);已处理的单消失 = 内控证据链断掉,
  // 「谁批准了这笔钱」查不出来。写入低频(一条活动一个人一期一行),没有写放大顾虑。
  // 判据与 `ApprovalRequest` 同一条:内控证据链 + 决定发钱的行。
  'PromoApplication',
  // 风控 / 消息 / 事件流
  'RiskFlag', 'Notification', 'NotificationRead', 'Announcement', 'AnalyticsEvent', 'CaptchaChallenge',
  // 按档群发批次锚(用户画像 B2):低频运营记录,归属跟 Notification 走 —— 效果归因(Next)
  // 要在中心侧对得上"哪一批发给了谁"。
  'NotificationBatch',
  // 审批请求(统一审批闸,2026-08-02):**被捕获**。它是内控证据链 ——
  // 「谁提的、谁批的、批的是哪一份内容」正是中心做跨租户监管要看的东西;
  // 写入频次是人工操作级(每天几十条),不存在写放大。
  'ApprovalRequest',
  // 对账差错台(T3,战役「对账优化」,2026-09-24):**被捕获**,与 `RiskFlag` /
  // `ApprovalRequest` 同族同理由 —— 这三张表记的是「哪笔钱对不上、谁在处理、
  // 怎么了结的」,正是中心做跨租户资金监管要看的核心事实(§4.7 PO 定「对账只展示
  // 最真实的数据」,中心侧同样要看到真实的差错与了结记录,不能只看各租户自报的净额)。
  // 写入频次是对账任务级 + 人工操作级(建单/复现/迁移/配对都是低频事件,不是每请求
  // 一行的运行时痕迹),没有写放大顾虑。`ReconException` 是主表,`ReconExceptionNote`
  // 是它的时间线(同表同待遇 —— 时间线本身就是内控证据的一部分),`ReconMatch` 是
  // 配对凭据(关闭「已人工配对」原因的唯一证据来源,不上报就没法在中心侧复核这类关闭)。
  'ReconException', 'ReconExceptionNote', 'ReconMatch',
  // ReconAttachment(T33 第①段,战役「对账优化」,2026-09-25):**被捕获**,与
  // `ReconExceptionNote` 同族 —— 附件是差错单时间线的一部分,同属内控证据链。行里含
  // 文件内容(`data Bytes`),沿用 `GameImage`(同样含二进制、同样被捕获)的先例,不因为
  // 存的是文件就单独摘出去。**接受的风险**(PRD §10 最后一行):5MB 级附件进上报事件流,
  // 自托管实例侧的发送链路目前没有真实在用的实例实测过这个体积,首个真实自托管实例上线
  // 前要补一次实测。
  'ReconAttachment',
  // 数据接入层的三张事实表(T6ab 第①段,战役「对账优化」,2026-09-25)。判据与上面
  // `ReconException` 那一组完全同一条——中心做跨租户资金监管,要看到"哪笔钱对不上、
  // 了结成什么样"这条链的完整证据,不能只看各租户自报的净额:
  // `ReconRun`——每维度每窗口一轮的核对结论(一致/不一致/无法判定/待处理计数 + 覆盖率)。
  //   **不可从 `ReconException` 反推**——那张表只记异常,"核对过、结果一致"的数量只有这里有,
  //   中心据此才能判断"这家租户的对账是不是真的在跑、跑得干不干净",而不是只看差错单数
  //   (差错单数为 0 既可能是真干净,也可能是核对压根没跑到)。写入频次是"每维度每窗口一轮"
  //   (定时/复核/月末等触发),量级与下方 `ApprovalRequest` 同档,不是逐笔资金事件的写放大。
  //   T9b 加的 `scanPlan` 列(链上取数范围摘要)**有意不进 `CAPTURE_REDACT`**:只存计数与请求
  //   预算 / 间隔数值,不含 key、不含地址、不是对人的判断;中心看覆盖率时正要知道「截掉了几个」。
  // `ChannelBalanceSnapshot`——通道余额快照(D06)。与上方 `SweepRecord` 同族同理由:
  //   记的是"钱在通道里有多少"这一真实财务事实,不可从我方底表推算(余额来自通道自己的
  //   查询接口),写入频率低(按天或按归集节奏拍一次)。
  // `ReconBackfillJob`——运营发起的历史回补任务。与上方 `PromoApplication` 同族同理由:
  //   内控证据链(谁在什么时候要求补哪一段历史、补没补成),写入频次是人工操作级,
  //   不存在写放大。
  // `ReconCircuitBreak`(T8a 第①段,战役「对账优化」,2026-09-27):批量熔断记录。
  //   与同段的 `ReconBackfillJob` 完全同一条理由——记的是「哪个维度哪个窗口熔断了、
  //   运营选择放行还是重跑、谁选的、什么时候」,是内控证据链的一部分,中心侧监管要看到
  //   "这家租户是不是真的有人在处理批量异常",不能只看差错单本身。写入频次是**熔断事件级**
  //   (只在单轮候选超门槛时才写一行,门槛之下永远不写),比 `ReconBackfillJob` 更低频,
  //   不存在写放大。
  'ReconRun', 'ChannelBalanceSnapshot', 'ReconBackfillJob', 'ReconCircuitBreak',
  // `MerchantWithdrawalRegistration`(T10e 第①段,战役「对账优化」,2026-09-28):商户出金登记。
  //   **被捕获**,与 `ChannelBalanceSnapshot` / `ApprovalRequest` 同族同理由——D06 余额粗核
  //   判定时会从差额里扣掉已生效的登记,中心侧只拿到余额快照而拿不到登记,就复核不了
  //   「这家租户的通道余额少掉的那笔,是登记过、审批过的出金,还是真少了」;登记本身
  //   (谁登的、登了多少、对应哪张审批单、何时生效)也是内控证据链的一部分。写入频次是
  //   **人工操作级**(每次从通道提钱登一行 + 审批翻一次状态),不存在写放大。
  'MerchantWithdrawalRegistration',
  // `ReconBalanceSheet`(T15 第①段,战役「对账优化」,2026-09-29):准调节表(每租户 × 通道 × 日一张,只追加)。
  //   **被捕获**,与同段 `ReconRun` / `ReconBackfillJob` 同一条理由——它是「这条钱路账上应有多少、对方实有多少、
  //   差的是哪几笔」的核对结论,**不可从 `ReconException` 反推**(那张只记异常;「调节后平」只有这里有),
  //   中心做跨租户资金监管正要看每家每通道调没调平、差额由哪些调节项解释、哪天起核不了。写入频次是
  //   **每通道每日一轮**(外加差错处置后的重算与运营重核),与 `ReconRun` 同档,不存在写放大。
  //   `itemsJson` / `coverageJson` **有意不进 `CAPTURE_REDACT`**:只存金额、计数与本库 id,不含 key、
  //   不含地址,不是对人的判断(同 `ReconRun.scanPlan` 的处理)。
  'ReconBalanceSheet',
]);

// table → columns stripped before reporting. The trigger removes these keys entirely, so a
// captured payload never contains the secret. Column names are globally unique enough that
// stripping by key on every table is safe (no-op where absent).
export const CAPTURE_REDACT: Record<string, string[]> = {
  // riskBand 与 RewardGrant.riskBandSnapshot 同理由:风控派生画像不得随捕获链
  // 明文上报中心(ADR-21 / compliance.md 的责任博彩红线)。
  // ⚠️ 捕获登记册断言只查**表级**归属,新增**列**不会自动红 —— test/capture.test.ts
  // 里有一条针对本列的显式断言,漏剥会在那里红。
  //
  // 画像三列(valueScore/valueBand/lifecycle,2026-07-29 产品拍板):虽是行为/资金聚合
  // 而非风控派生,但同样是**对具体的人做出的判断** —— 玩家分层是租户的营销资产,
  // 不出租户自己的服务器;中央侧也没有任何代码读它们(要用可从已上报的充提原始数据重算)。
  // 时间戳列(valueBandAt/lifecycleAt)不剥:与 riskBandAt 同口径,纯新鲜度元数据,不含判断。
  // 剥离列表随实例启动 CREATE OR REPLACE 生效,存量自托管实例升级即覆盖,无需手工迁移。
  // **`country` / `lastCountry` 有意不在此列 —— 它们要上报中心**(2026-08-01 产品拍板:
  // 平台需要跨租户的市场分布视角,落点是平台报表的「市场分布」)。
  // 与上面画像三列待遇不同的依据:国籍是这个人**自身的客观属性**,画像档是**我方对这个人
  // 做出的判断**。别照着上面那段理由把它顺手剥掉 —— 剥了平台的市场视角就静默消失,
  // 而中心侧不会报任何错。`test/capture.test.ts` 有一条反向断言钉住这件事。
  // **`playerNo` 同样有意不在此列 —— 它要上报中心**(2026-08-29 用户拍板)。
  // 依据与 `country` 同一条:玩家编号是**标识符**,不是我方做出的判断,而且玩家自己
  // 就看得到、会主动报给客服。中心侧靠它才能在跨实例的工单里定位到具体的人
  // (`User.id` 是 25 位 cuid,人抄不动 —— 那正是当初造这个编号的理由)。
  // 反向断言同样钉在 `test/capture.test.ts`。
  User: ['passwordHash', 'twoFactorSecret', 'paymentPasswordHash', 'riskBand', 'valueScore', 'valueBand', 'lifecycle'],
  Operator: ['passwordHash'],
  // 风控画像派生值:按 riskBand 定向营销属责任博彩红线(见 ADR-21 / compliance.md),
  // 不得随捕获链明文上报中心。注意 REDACT 只能按**顶层列名**剥离(jsonb `-` 不认
  // 嵌套路径),故 RewardGrant 专门把它做成顶层列而非塞进 sourceMeta。
  RewardGrant: ['riskBandSnapshot'],
};

const SECRET_COLUMNS = [...new Set(Object.values(CAPTURE_REDACT).flat())];

export function isInstanceMode(): boolean {
  return process.env.DEPLOYMENT_MODE === 'instance';
}

// --- Primary-key encoding (shared by the trigger AND the snapshot) ------------
// ONE SQL implementation, used by both — two copies would let a snapshot row's pk drift from
// that row's event pk, and the center joins baseline and events on it.
//   single-column PK → that column's text value. An `id` table's pk is the id itself —
//                      byte-identical to before, so events already stored at a center keep
//                      their meaning.
//   composite PK     → jsonb array text of the key columns in PK order, e.g. ["t1", "EVM"].
// The key columns come from the table's own primary-key index, not from a name written here.
// Capture used to read the `id` column on every table, so every captured table whose key is
// called something else (RoundNo.no · GameCatalogImage/GameCatalogCategory.gameCode ·
// RateWindow(key, windowStart) — the last one no longer captured since 2026-09-14) got pk='' on EVERY event: the center folded each such table
// into one row and the snapshot skipped it whole — with zero errors, because the trigger and
// the snapshot both kept "succeeding". `scripts/e2e-capture-pk.ts` proves the behaviour on a
// real (throwaway) database; `test/capture.test.ts` pins the preconditions.
// Returned as lazy statements so callers can run them inside their own transaction.
function pkFunctionStatements(db: PrismaClient) {
  return [
    db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION outbox_pk_cols(tbl regclass) RETURNS text[] LANGUAGE sql STABLE AS $pc$
        SELECT array_agg(a.attname::text ORDER BY k.ord)
        FROM pg_index i
        JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord) ON true
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
        WHERE i.indrelid = tbl AND i.indisprimary
      $pc$;
    `),
    db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION outbox_pk(r jsonb, cols text[]) RETURNS text LANGUAGE sql IMMUTABLE AS $pk$
        SELECT CASE WHEN cardinality(cols) = 1 THEN r->>cols[array_lower(cols, 1)]
                    ELSE (SELECT jsonb_agg(r->c ORDER BY o)::text FROM unnest(cols) WITH ORDINALITY u(c, o))
               END
      $pk$;
    `),
  ];
}

// --- Trigger install / uninstall --------------------------------------------
// Idempotent. Call installCaptureTriggers at instance startup (DEPLOYMENT_MODE=instance).
// Never call it in central mode — that keeps the default deployment trigger-free.
//
// Everything runs in ONE transaction: an instance upgrading from the `id`-only version still has
// triggers created without arguments. Replacing the function first and re-attaching the triggers
// in a second statement would leave a window where those old triggers call the new function with
// no key columns — and every table's pk (id tables included) would be '' until the loop caught up.

export async function installCaptureTriggers(db: PrismaClient): Promise<void> {
  const strip = SECRET_COLUMNS.map((c) => `- '${c}'`).join(' '); // e.g. - 'passwordHash' - '2fa'
  const excludedArray = [...CAPTURE_EXCLUDED_TABLES].map((t) => `'${t}'`).join(', ');

  await db.$transaction([
    ...pkFunctionStatements(db),
    // 1) capture function: writes an OutboxEvent in the SAME transaction as the row change.
    //    TG_ARGV = this table's primary-key columns, passed at CREATE TRIGGER time (step 2).
    //    A delete's payload is just the key columns (for an `id` table: {"id": …}, as before).
    db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION outbox_capture() RETURNS trigger AS $fn$
      DECLARE pk_val text; op_val text; body jsonb; r jsonb;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          op_val := 'delete';
          r := to_jsonb(OLD);
          body := coalesce((SELECT jsonb_object_agg(c, r->c) FROM unnest(TG_ARGV) c), '{}'::jsonb);
        ELSE
          IF TG_OP = 'INSERT' THEN op_val := 'create'; ELSE op_val := 'update'; END IF;
          r := to_jsonb(NEW);
          body := r ${strip};
        END IF;
        pk_val := coalesce(outbox_pk(r, TG_ARGV), '');
        INSERT INTO "OutboxEvent"("table","pk","op","payload","schemaVersion","status","attempts","createdAt")
        VALUES (TG_TABLE_NAME, pk_val, op_val, body, 1, 'pending', 0, now());
        RETURN NULL;
      END;
      $fn$ LANGUAGE plpgsql;
    `),
    // 2) attach the trigger to every business base table, passing that table's REAL primary-key
    //    columns as trigger arguments (read once here, not per row). A captured table without a
    //    primary key cannot be keyed at all — refuse loudly rather than capture it under pk=''.
    db.$executeRawUnsafe(`
      DO $do$
      DECLARE t text; cols text[];
      DECLARE excluded text[] := ARRAY[${excludedArray}];
      BEGIN
        FOR t IN
          SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
            AND NOT (table_name = ANY(excluded))
        LOOP
          cols := outbox_pk_cols(format('%I.%I', 'public', t)::regclass);
          IF cols IS NULL THEN
            RAISE EXCEPTION 'outbox capture: table % has no primary key, so its rows cannot be keyed — give it one or add it to CAPTURE_EXCLUDED_TABLES', t;
          END IF;
          EXECUTE format('DROP TRIGGER IF EXISTS zz_outbox ON %I', t);
          EXECUTE format('CREATE TRIGGER zz_outbox AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION outbox_capture(%s)',
                         t, (SELECT string_agg(quote_literal(c), ', ') FROM unnest(cols) c));
        END LOOP;
      END;
      $do$;
    `),
  ]);
}

export async function uninstallCaptureTriggers(db: PrismaClient): Promise<void> {
  await db.$executeRawUnsafe(`
    DO $do$
    DECLARE t text;
    BEGIN
      FOR t IN SELECT event_object_table FROM information_schema.triggers WHERE trigger_name = 'zz_outbox'
      LOOP EXECUTE format('DROP TRIGGER IF EXISTS zz_outbox ON %I', t); END LOOP;
    END;
    $do$;
  `);
  await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS outbox_capture();`);
}

// --- Numeric precision rule (money red line) ----------------------------------
// to_jsonb(row) stores BigInt columns as EXACT jsonb numerics in Postgres, but reading a
// payload through Prisma's Json type JSON.parses it into a JS number → values > 2^53 are
// silently corrupted (verified: 9007199254740993 → ...992). Therefore amounts NEVER pass
// through JS as parsed JSON: the worker ships `payload::text` strings, the center inserts
// them with a `::jsonb` cast, and all reconciliation/comparison happens SQL-side.

// --- Reconstruction (the "可重建" proof) --------------------------------------
// Test/debug helper only: folds the event stream in JS. Fine for structure/string checks;
// do NOT compare money fields through it (2^53) — use SQL-side comparison instead.
export async function reconstructTable(db: PrismaClient, table: string): Promise<Record<string, unknown>[]> {
  const events = await db.outboxEvent.findMany({
    where: { table, pk: { not: '*' } },
    orderBy: { seq: 'asc' },
    select: { pk: true, op: true, payload: true },
  });
  const state = new Map<string, Record<string, unknown>>();
  for (const e of events) {
    if (e.op === 'delete') state.delete(e.pk);
    else state.set(e.pk, (e.payload ?? {}) as Record<string, unknown>);
  }
  return [...state.values()];
}

function stripSql(table: string): string {
  return (CAPTURE_REDACT[table] ?? []).map((c) => ` - '${c}'`).join('');
}

// Initial full snapshot of a table — the P1 baseline for an instance that already had
// data before connecting to the center. Produced SQL-side (same to_jsonb convention and the
// same `outbox_pk` key encoding as the trigger, so a snapshot row's pk equals that row's event
// pk) and returned as text rows, so numerics stay exact end-to-end.
export async function snapshotTable(db: PrismaClient, table: string): Promise<{ pk: string | null; rowText: string }[]> {
  if (CAPTURE_EXCLUDED_TABLES.has(table)) return [];
  await db.$transaction(pkFunctionStatements(db)); // may run before the report tick ever installed them
  return db.$queryRawUnsafe<{ pk: string | null; rowText: string }[]>(
    `WITH k AS (SELECT outbox_pk_cols('"${table}"'::regclass) AS cols)
     SELECT outbox_pk(to_jsonb(t), k.cols) AS pk, (to_jsonb(t)${stripSql(table)})::text AS "rowText" FROM "${table}" t, k`,
  );
}

// All business base tables (= everything the trigger captures): drives the snapshot
// push so a new business table is snapshotted automatically — same zero-maintenance
// property as capture itself.
export async function listBusinessTables(db: PrismaClient): Promise<string[]> {
  const rows = await db.$queryRaw<{ t: string }[]>`
    SELECT table_name AS t FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `;
  return rows.map((r) => r.t).filter((t) => !CAPTURE_EXCLUDED_TABLES.has(t));
}

// Snapshot rows keyed by pk, for center upsert. The payload shipped onward is the ORIGINAL
// text (precision rule holds). A row without a pk used to be SKIPPED here — which is exactly how
// every captured table whose key isn't called `id` vanished from the baseline (the comment here
// claimed such tables "never reach here", and nothing enforced it). Now it throws: a baseline
// that silently lacks a table is worse than a snapshot push that stops and says which one.
export async function snapshotTableRows(db: PrismaClient, table: string): Promise<{ pk: string; rowText: string }[]> {
  const rows = await snapshotTable(db, table);
  if (rows.some((r) => !r.pk)) {
    throw new Error(`snapshot: table ${table} has rows without a primary-key value — refusing to ship a baseline that silently lacks them`);
  }
  return rows.map((r) => ({ pk: r.pk as string, rowText: r.rowText }));
}

// Retention: purge SENT events older than keepDays, but ALWAYS keep the newest chained
// row — it is the chain head the next chainPendingBatch links from (deleting it would
// restart the chain at genesis and the center would flag a break).
export async function purgeSentOutbox(db: PrismaClient, keepDays = 7): Promise<number> {
  return db.$executeRaw`
    DELETE FROM "OutboxEvent"
    WHERE status = 'sent'
      AND "createdAt" < now() - make_interval(days => ${keepDays})
      AND seq < (SELECT COALESCE(MAX(seq), 0) FROM "OutboxEvent" WHERE hash IS NOT NULL)
  `;
}

// --- Reporting worker helpers ---------------------------------------------------
// payloadText is the raw jsonb text — never parsed into JS numbers (see precision rule).
export interface PendingEvent {
  seq: string; // BigInt as string
  table: string;
  pk: string;
  op: string;
  payloadText: string;
  schemaVersion: number;
  prevHash: string;
  hash: string;
}

// Canonical hash of one event. Computed over the SHIPPED payload text (the center
// re-verifies against the same shipped text — no jsonb round-trip involved).
export function eventHash(e: { seq: string; table: string; pk: string; op: string; schemaVersion: number; payloadText: string; prevHash: string }): string {
  return crypto.createHash('sha256')
    .update(`${e.seq}|${e.table}|${e.pk}|${e.op}|${e.schemaVersion}|${e.payloadText}|${e.prevHash}`)
    .digest('hex');
}

export const CHAIN_GENESIS = 'genesis';

// Fetch pending events and assign the hash chain (P2, tamper-evidence).
// Runs in the single-threaded reporter — NOT in the capture trigger, where concurrent
// transactions would race the chain head (fork) or serialize all business writes.
// Chain order = seq order. seq has HOLES (rollbacks burn ids), so integrity is judged
// by prevHash linkage only. Already-chained rows (a previously failed batch being
// retried) keep their stored values — the chain is assigned exactly once per event.
export async function chainPendingBatch(db: PrismaClient, limit = 200): Promise<PendingEvent[]> {
  // Serialized via a pg advisory xact lock: two concurrent reporters would otherwise
  // read the same head and FORK the chain — and forked values are persisted, so the
  // rejected batch would retry with the same bad chain forever (permanent poison).
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('outbox_chain', 0))`;
    const rows = await tx.$queryRaw<PendingEvent[]>`
      SELECT seq::text AS seq, "table", pk, op, payload::text AS "payloadText",
             "schemaVersion", "prevHash", hash
      FROM "OutboxEvent" WHERE status = 'pending' ORDER BY seq ASC LIMIT ${limit}
    `;
    if (rows.length === 0) return [];
    // Chained rows always form a seq-prefix (we chain in ascending order), so the global
    // last chained hash is the correct head for the first unchained row.
    const headRow = await tx.$queryRaw<{ h: string }[]>`
      SELECT hash AS h FROM "OutboxEvent" WHERE hash IS NOT NULL ORDER BY seq DESC LIMIT 1
    `;
    let head = headRow[0]?.h ?? CHAIN_GENESIS;
    for (const r of rows) {
      if (r.hash) { head = r.hash; continue; } // retry of an already-chained event
      r.prevHash = head;
      r.hash = eventHash(r);
      await tx.$executeRaw`
        UPDATE "OutboxEvent" SET "prevHash" = ${r.prevHash}, hash = ${r.hash}
        WHERE seq = ${BigInt(r.seq)}
      `;
      head = r.hash;
    }
    return rows;
  }, { timeout: 30_000 });
}

// Mark acked events sent (kept for retention/replay, not deleted — PRD §3.1).
export async function markSent(db: PrismaClient, seqs: string[]): Promise<void> {
  if (!seqs.length) return;
  await db.$executeRaw`
    UPDATE "OutboxEvent" SET status = 'sent'
    WHERE seq IN (${Prisma.join(seqs.map((s) => BigInt(s)))})
  `;
}
