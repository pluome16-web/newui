# 数据模型清单(Schema 全貌)

源:`prisma/schema.prisma`。**规模计数与完整模型/枚举清单见文末自动生成块**(勿手写计数,已由 `npm run docs:sync` 维护)。改 schema 的红线见 `prisma/CLAUDE.md`,改完必须 `npx prisma generate` 且对 **betting + betting_test 两个库** `db push`。

## 贯穿全表的不变量
- **金额**:一律 `BigInt` 最小单位(USD = 分);禁 `Float`/`Decimal` 表示钱。
- **租户隔离**:几乎所有业务表带 `tenantId`;查询必须租户作用域(见 `.claude/rules/multi-tenant-isolation.md`)。
- **标量引用风格**:较新的表(Deposit*/Notification*/Campaign 等)只存 `tenantId`/`userId` 标量、**不声明 Prisma 关系**(无级联);删除要手动按 `tenantId` 清。较老的表(User/Account/ReferralEarning 等)有关系 + `onDelete: Cascade`。

---

## 租户与用户
| 模型 | 用途 | 关键字段 / 约束 |
|---|---|---|
| `Tenant` | 租户(白标品牌) | `slug` 唯一;`config` JSON(brandName/houseEdgeBps/币种/签到表) |
| `TenantDomain` | Host→租户 白标路由 | `host` 唯一 |
| `User` | 玩家 | `@@unique([tenantId, username])`;`role` `status`;2FA/支付密码;**防爆破**`failedLoginCount`/`lockedUntil`、`paymentFailCount`/`paymentLockedUntil`、`lastTotpStep`(TOTP 防重放);`wageredPoints`(legacy 仅统计,VIP 现用 vipXp)、`vipXp`/`vipLevel`(XP 累计 + 物化等级,只升不降)、`riskBand`/`riskBandAt`(**营销硬闸读的物化风控档**,安全判定仍用 `riskProfile.riskBandOf` 新鲜计算)、`tags`(L3 运营标签)、`lastCheckinAt`/`checkinStreak`;`referralCode` 全局唯一(**2026-09-11 起 10 位数字 + 大写字母,去 0/O/1/I**,口径见 `referralCodeSpec.ts`,建号时由 `referralCodeGen` 生成;schema 上的 `@default(cuid())` 只兜测试夹具 —— `test/referralCode.test.ts` 钉着 `src/` 里每个建号的地方都要显式给;存量换新见 `npm run referralcode:backfill`)、`referredById`;**`playerNo`**(10 位数字玩家编号,全平台唯一、注册时随机分配、永不变 —— `id` 是 25 位 cuid,人抄不动,客服只能按可变的用户名找人;口径见 `playerNoSpec.ts`。⚠️ **可空**:加列时库里已有玩家而随机值做不了 DB 默认值,存量靠 `npm run playerno:backfill`,唯一索引要**人工建一次**,见交接文档);**`username` 一律小写**(登录键,`Admin1` 与 `admin1` 是同一人)、**`displayName` 存玩家输入的原样**(展示写法,两者 2026-08-29 起可能不同);**资金保护态** `fundsHoldReason`/`fundsHoldAt`/`fundsHoldBy`(2026-09-06,PRD elitehubz-production-readiness §3.3)——玩家级的一档**部分冻结**:提现被拒、下注被拒(三方 deduct + 自研游戏 + 六合彩),其余照常。取值 `negative_balance`(余额跌破阈值,**充值抵平后自动解除**)/ `unanchored_credit`(无前置下注的入账超阈,**永不自动解除,只人工**);判定单源 `src/lib/fundsHoldSpec.ts`,阈值取值单源 `src/lib/providerLimitsSpec.effectiveProviderLimits`。⚠️ **三列可空、无默认、不加索引**:存量玩家为 NULL = 无保护态,**这正是要的初值,不需要回填**(与 `playerNo` 不同 —— 那一列的正确值必须逐行生成,所以要跑回填脚本);按 `userId` 查,主键已够 |
| `Session` | 玩家会话 | `tokenHash` 唯一(仅存哈希) |
| `ReferralEarning` | 推广返佣**旧逐局**流水(2026-09-17 起不再产生,只读保留、计入累计;旧行的冲正仍在) | `referrerId`/`refereeId`/`amount`/`basisBps` |
| `ReferralDailyEarning` | 推广返佣**按天**明细(2026-09-17 起):一行 = 推广人 × 下线 × 结算日 × 场馆 × 级;金额为 0 也写并带原因 | `dateKey`/`venueKey`/`level`/`turnoverCents`/`ratePerWanCents`/`baseCents`/`amountCents`/`zeroReason`;`@@unique(tenantId, referrerId, refereeId, dateKey, venueKey, level, currency)` |
| `ReferralMilestoneAward` | 推广里程碑奖励(一次性) | `threshold`/`amountCents`;`@@unique([tenantId,userId,threshold])`(每档只发一次) |

## 后台 RBAC
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `Operator` | 后台操作员 | `tenantId` null=平台;`isSuper`(作用域化);`roleId`;防爆破 `failedLoginCount`/`lockedUntil`/`lastTotpStep` |
| `AdminRole` | 角色 | `@@unique([tenantId, name])`;`permissions: String[]`;锁定角色「超级管理员」见 isolation rule |
| `OperatorSession` | 后台会话(独立于玩家) | `tokenHash` 唯一 |
| `CaptchaChallenge` | 一次性图形验证码挑战(M1) | `id`=cookie 里的 challengeId;`codeHash`=sha256(code+id) 每挑战独立盐;`expiresAt`/`consumedAt`(用后失效,防重放/预计算) |
| `RateWindow` | 跨实例共享限流固定窗口计数(M5) | `@@id([key,windowStart])`;敏感端点(登录/注册/提现)用它,多实例一致,失败开放 |

## 账本(双分录)
| 模型 | 用途 | 不变量 |
|---|---|---|
| `Account` | 余额桶 | `@@unique([tenantId, type, currency, userId])`;`balance` BigInt 缓存 |
| `JournalEntry` | 一次平衡的资金事件 | `type`(枚举);`status`(`JournalStatus` POSTED/REVERSED,冲正状态);`metadata.reason` 区分 ADJUSTMENT 子类 |
| `Posting` | 分录明细 | **同一 entry 的 amount 之和必须为 0** |
| `Transaction` | 出纳层(充值/提现) | 映射到 journalEntry;`status`(含 `PROCESSING`=已审核待链上打款);`idempotencyKey`(提现防重复,`@@unique([tenantId,idempotencyKey])`,NULL 不去重);加密出款 `network`/`toAddress`/`txHash`/`payoutStatus`(NONE/QUEUED/SENT/CONFIRMED/FAILED)/`payoutError`/`payoutClaimedAt`(M2 signer 领取 TTL 锁,防重复签发)+ `@@index([tenantId,payoutStatus])`;`payoutLogRef`(`"<network>:<txHash>:<logIndex>"`,`@@unique` —— 一笔链上 Transfer 至多确认一笔提现的资损防线) |
- `AccountType`:`USER` `HOUSE` `EXTERNAL` `RECEIVABLE` `BONUS`(锁定奖金) `REFERRAL`(返佣待结算) `RAKEBACK`(VIP 返水待结算)
- `JournalType`:`DEPOSIT` `WITHDRAWAL` `BET` `PAYOUT` `ADJUSTMENT`;`JournalStatus`:`POSTED` `REVERSED`(冲正后置 REVERSED)
- `ADJUSTMENT.metadata.reason` 子类:`daily_bonus` `referral_commission` `referral_claim` `referral_milestone` `cashback` `checkin` `bonus_*` `vip_reward`(四件套礼金免打码直入) `rebate`(legacy:领取制前逐笔返水入账,2026-07-13 停写) `rebate_claim`(返水领取到余额) `rakeback`/`rakeback_claim`(legacy:旧返水体系,2026-07-12 退役停写) `admin_adjust` `withdrawal_rejected` `withdrawal_fee`(放行时手续费入 HOUSE)
- 提现 `Transaction.metadata`:`payoutCurrency`/`payoutAmount`/`rate`/`feeCents`/`netCents`;`riskReview=true`(命中风控需人工审核,后台队列显示徽标、放行需 ackRisk);`rejectReason`。
- `RiskFlag`:`type`(可写入的类型见 `src/lib/riskTypeLabels.ts` 的 `RISK_TYPE_LABELS`,那是唯一登记表;2026-09-20 T52 加 `split_withdrawal` 拆单提现,只改了 schema 里 type 行内注释、无 DDL)/`severity`/`status`(OPEN/RESOLVED)/`detail`(触发详情,提现类含 `withdrawalId`)/`lastHitAt`(案件最近一次命中时间,可空无默认值;只有行为型累加时写,空=从未累加过、读侧回落 `createdAt`,事件型永远为空)/`resolvedById`/`resolvedAt`/`resolution`(处置结论)。行为型同一玩家同一类只有一个未结案件(应用层 advisory 锁,库上无唯一约束),事件型每条对应一笔单/一个事件;两类的清单见 PRD `docs/prd/2026-09-18-risk-case-model.md` 的 3.1。
- **庄家优势**存 `tenant.config.houseEdgeBps`(默认 100=1%);内置在自研游戏赔率里(`实际赔率 = 公平赔率 ×(1−houseEdgeBps/10000)`),是平台长期毛利与 VIP 返水的计算基数。

## 租户配置(`Tenant.config` JSON,无独立表)
读写走 `/api/admin/tenant`,各有一个读取函数做"配置→兼容旧键→默认"归一:
| 键 | 含义 | 读取函数 |
|---|---|---|
| `brandName`/`houseEdgeBps` | 品牌名 / 庄家优势 | 直接读 |
| `logoWideId`/`logoMarkId` | 顶栏 Logo 两个槽:长方形给 Web、正方形给移动端(只存 GameImage 的 id) | `tenant.ts#tenantLogoUrls` |
| ~~`fggScheme`~~ | **已退役 2026-09-19**(PRD 2026-09-19-player-skin-switcher):原为租户后台「玩家端配色」三选一。玩家端配色改为只认前台换肤面板,后台入口、接口字段与读侧全部删除;库里已存的值原样留着、**无人读取** | 无 |
| ~~`primaryColor`~~ | **已退役 2026-08-31**:后台「主题色」控件与写入路径已删(它是假配置面,配了不生效)。2026-09-19 起读侧也已删除(随上一行一起退役),库里的旧值**无人读取** | 无 |
| `bigWinMultiplier` | 实时投注流「大奖」倍率阈值(默认 50) | `tenant.ts#tenantBigWinMultiplier` |
| `vip`(`enabled`/`tiers`/`rewards`/`weeklyStipendDay`/`monthlyStipendDay`/`weeklyEnabled`/`monthlyEnabled`/`birthdayMinSetDays`/`rebateClaimMinCents`) | VIP 亚洲模型:XP 等级表(每档含周/月礼金双门槛 `weekly/monthlyXpThresholdCents` + `weekly/monthlyDepositCents`,0=不启用;旧 `weekly/monthlyActiveCents` 2026-09-05 作废不读)、四件套礼金打码、周/月礼金结算日与开关(未配=开)、**返水最低领取门槛(分,默认 $10)** | `vipConfig.ts` |
| `gamePlane`(`default`/`groups`/`games` 三层 Knobs:`xpBps`/`rebate`/`wagerBps`) | **三个旋钮已经一个都不被发放侧读了**。`rebate` 2026-09-07 停读(返水改按场馆)· `wagerBps` 同日随 T09 停读(打码改按场馆)· **`xpBps` 2026-09-08 随 T12 停读**(PRD D-3 取消经验比例这个旋钮,成长值改按 `turnoverCoef` 的有效投注系数算)。存量值留着不删是给 `scripts/materialize-venues.ts` 取值用(**它对还没物化过的租户仍要跑**;2026-09-09 起那是**唯一**的读者 —— v1 打码快照解析那一支已随「打码实时读配置」T01 删除)。**编辑面 2026-09-08 起整个摘掉**,那一页(`/admin/game-plane`,第三次改名后叫「生效值总览」)只剩一张只读表。**同日(T13)写入口也关掉**:那条 PUT 的 zod 与合并分支都删了,这一块从此**零写入方、只读**(`test/venuePage.test.ts` ② 扫全 `src/` 钉住)。**数据本身不清**——「存量几行、谁来清、什么时候清」三问答不上来就不建清理设施(改动策略) | `gamePlane.ts` |
| `rebate`(`enabled`/`mode`/`matrix`/`tiers`/`settleMode`/`dailyCapByLevel`/`excluded`/`venueMarginBps`) | **返水按场馆定价**(2026-09-07,PRD `2026-09-07-rebate-venue-split`):`matrix[场馆key][等级]` 或 `tiers[场馆key][]` 二选一(`mode` 全站一档)、每行各自 `settleMode`(实时/日结)、日封顶按等级(**从 `vip.tiers[].dailyRebateCapCents` 搬来**,PRD D-10)、返水排除名单。`enabled` 未配 = 开,**与 VIP 总开关脱钩**(D-1)。**没有运行时兜底**:场馆没定过价 = 不计提。**`venueMarginBps[场馆key]`**(2026-09-17,PRD `2026-09-17-venue-margin`):场馆利润空间(万分比,平台每收 $1 原始注额扣掉场馆费后期望留下多少),**只存运营填过的非自动行**,留空 = 不存键 = 未填,填 0 存 0;全是自研游戏的行自动取庄家优势、不存。`marginSafetyBps`(安全比例)已于 2026-09-17 删除,超额直接和利润空间比。利润空间只用于返水规则页与返佣设置页的超额提示,**不拦保存、不改计提**;判定口径在 `venueMarginSpec.ts` | `rebateVenueSpec.ts` · `venueMarginSpec.ts` |
| `turnoverCoef`(`{ byVenue: {场馆键: bps}, byGame: {游戏码: bps} }`) | **有效投注系数**(2026-09-07;**2026-09-09 改按场馆行定价**,PRD `turnover-coef-by-venue`):这笔注按百分之几计入流水,默认 10000(=100%)。**两层解析:`byGame` 逐游戏例外 > `byVenue` 该行行价 > 默认 100%**,两层都只存非默认值。返水/打码/成长三方共读同一个底数,**三方均已接**:返水(T03)· 打码(T09)· **成长值(T12,2026-09-08)**。系数 0 = 这款游戏不返水、不推打码、也不涨经验(玩家游戏页显示「本游戏不计成长」);**归不到任何场馆的游戏也按 0 算**(2026-09-09 PO 改判,与返水、打码同向 fail-closed),而「没解析出来」(查库失败)按 100%——**两档不许合并**。<br>⚠️ **没有版本号,判别式靠形状**:`新形状 ⟺ typeof raw.byVenue === 'object' \|\| typeof raw.byGame === 'object'`。平表的值全是数字,所以这两个键在旧数据里要么不存在、要么是数字,**永远不可能是对象**。**旧平表原样读成 `{ byGame: 平表 }`**(语义等价:旧数据本来就全是逐游戏例外),所以**本次改形状零迁移、零回填**。⚠️ 这条兼容读要**长期留着**,有人「清理旧代码」删掉它 = 存量租户配过的系数全部静默回落 100%,而后台看着一切正常。<br>⚠️ **读逐位不变,但写会升级形状**:运营改任一款游戏的系数,该租户配置就被写成新形状;此后代码回滚,旧解析器读不懂嵌套体 → 那个租户的系数**全部回到 100% 且不报错**(已接受,见 CHANGELOG 2026-09-09)。<br>写入走专用路由 `api/admin/turnover-coef`(`games.manage`,裁决 D-20),不走 `api/admin/tenant`;PUT 用 `discriminatedUnion('scope')` 分 venue/game 两支,两块各自只改自己那一半子键 | `turnoverCoef.ts` |
| `wager`(`byVenue`/`excluded`) | **打码贡献按场馆定价**(2026-09-07,PRD §3.4;战役 T09):`byVenue[场馆key] = bps`,**只存例外** —— 缺 key = **100%**(⚠️ 与 `rebate` 方向相反:那边没定价 = 不计提)。`excluded` 是**打码**排除名单(算流水、返水照返、打码不推),与 `rebate.excluded` 是两份。归不到任何场馆的游戏贡献 **0%**(fail-closed,D-11 c)。写入走专用路由 `api/admin/wager-rules`(`games.manage`,裁决 D-20),不走 `api/admin/tenant`。<br>⚠️ **2026-09-09 起这一块是「实时」的**(战役「打码实时读配置」):奖金推进与玩家展示都读**当前**值,改一次**当场**影响所有在途奖金 —— 唯一的例外是活动里选了「全部游戏」的那些(`BonusGrant.wageringGameScope` 为 `null`),它们恒 100%、一个字都不读这一块。**改 `excluded` 的杠杆比改 `byVenue` 大**:调比例是「慢一点」,排除是「这游戏白打」,而玩家侧没有任何提示(PO 知情,不加二次确认) | `wagerVenueSpec.ts` |
| `loyalty`(`referralRateLevels`/`referralRateByCategory`/`referralRateByVenue`/`referralMinDepositCents`/`referralMinTurnoverCents`/`referralTurnoverSince`/`referralMinClaimCents`/`referralMilestones`) | 全民推广按有效投注计佣(2026-09-17):级数 1~3 · 按大类与场馆单独行的比例(存「每 $10,000 返多少分」,页面按百分比填与显示,换算在 `referralDailySpec`)· 有效下线门槛 · 起算时刻(**只由服务端写**)。旧的 `referralLevels`/`referralCommissionBps`/`referralRequireDeposit` 已退役,库里存量值不读(只用于判入口要不要显示) | `referralConfig.ts` / `referralDailySpec.ts` |
| `checkinSchedule` | 签到 7 天金额 | `checkin.ts#checkinSchedule` |
| `risk`(每场景 `enabled`/阈值) | 风控规则(处置办法按场景固定) | `risk.ts#riskRules` |
| `withdrawal`(`autoApprove`/`requirePaymentPassword`/`minUsd`/`maxUsd`/`feePercent`/`feeFixedUsd`/`dailyMaxUsd`/`dailyMaxCount`) | 提现规则 | `withdrawals.ts#withdrawalConfig` |
| `playerUiV2` | 新版玩家前端 `/v2` 开关(2026-12,PRD `2026-12-19-new-ui-v2-integration` §3.4):布尔,**未配 = 关**,只认 `=== true`(字符串 `"true"`、`1`、缺键一律关);关着时 `/v2` 下任何地址 404。后台「系统配置 → 站点基础」开关写入(`/api/admin/tenant` zod `z.boolean().optional()`) | `playerUiV2Config.ts#playerUiV2Enabled`(路由闸 `src/app/v2/gate.ts` 与后台开关回显同一个) |

## 充值
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `DepositOrder` | 充值订单生命周期 | `method`(CRYPTO/FIAT)、`status`、`reconStatus`、`creditedUsdCents`、`creditJournalId`、加密新增 `network`/`tokenContract`/`receivedBaseUnits`/`logIndex`、`@@unique([channel, externalId])`(externalId 幂等:EVM 与人工补记 = `txHash:logIndex`;**TRON 扫链 / 重扫自 2026-09-29(T8i)起 = `txHash#回执下标`**,`logIndex` 写回执 `log` 数组的真实下标,格式刻意与旧键不同;存量旧键 `txHash:0` 单保留,由入账时的按件数抵扣兼容,见 flows.md「TRON 按回执逐笔入账」) |
| `DepositAddress` | 用户固定充值地址(自托管 HD 派生) | `family`(EVM/TRON)、`derivationIndex`、`watchUntil`(活跃监听 TTL,取地址置热;watcher 只扫热地址,RPC 随活跃充值人数而非总用户数;入过账 = 9999 年永久监听;2026-09-13 起续期只延长不缩短,「冷→热」那一次条件更新触发自动补查)、`@@unique([tenantId,userId,family])`、`@@unique([family,address])`、`@@index([family,watchUntil])`;旧 `channel`/`currency` 转可空(legacy) |
| `ChainCursor` | 每(租户,链)扫描游标(watcher 断点续扫;方案 T 每租户用各自 RPC) | `@@id([tenantId,network])`、`lastScannedBlock`(EVM=区块高度 / Tron=ms 时间戳)。2026-09-13 起 EVM 链零热地址时也跟到「链头 − 确认数」 |
| `ChainScanStatus` | 每(租户,链)**最近一次扫描尝试**的结果(绝不写进 `ChainCursor`,否则会盖掉停滞信号) | `@@id([tenantId,network])`、`attemptedAt`、`outcome`(ok/error/no_rpc/not_allowed)、`detail`、`lagSeconds` + `lagMeasuredAt`(2026-09-13,EVM 链扫描成功时落后链头多少秒及测量时刻;报错那轮不写;判定 `chainLagSpec`) |
| `AddressIndexCounter` | 每(租户,家族)派生序号原子分配 | `@@id([tenantId,family])`、`next` |
| `ChainToken` | **平台代币目录**(2026-09-02):每(链,币)一行,只承载两件事 —— 玩家能不能选它充值(`depositEnabled`)、这条链用哪个币出款(`isPayout`)。合约地址与小数位**照抄代码里的链登记表**,这张表改不了它们 | `@@unique([network,symbol])`、`@@unique([network,contract])`;**`isPayout` 每条链至多一行,由裸 SQL 的部分唯一索引 `ChainToken_one_payout_per_network` 保证(`db push` 不建它,见交接文档)**;`verifiedAt`/`verifiedSymbol`/`verifiedDecimals` 是已删除的「登记代币」留下的列,新行永远为空 |
| `SystemState` | 平台级 KV(扫链心跳 `watch:lastTick`、任务循环心跳 `jobs:lastTick`、后台两步验证平台总开关 `operator2fa:enabled`,只有 `'0'` 算关,见 `operatorTwoFactorPolicy.ts`) | `key` 主键、`value`、`updatedAt`(心跳时间,用于判 watcher 是否停) |
| `OutboxEvent` | 分布式自托管:业务写捕获(P1,Postgres 触发器同事务写入) | `seq`(自增,每实例单调序)、`table`/`pk`/`op`(`pk` = 该行**真实主键**:单列取原值,复合主键为 jsonb 数组文本,编码单源 `reporting.ts` 的 `outbox_pk`)、`payload`(脱敏后行 jsonb;**读取走 `payload::text` 文本通道,金额不经 JS Number**)、`schemaVersion`、`status`(pending/sent,ack 后保留);仅 instance 模式装触发器;哈希链列留 P2 |
| `InstanceState` | 分布式自托管:实例身份/状态 KV(license 缓存/上报游标/版本) | `key`/`value`/`updatedAt`;基础设施表,不被捕获 |
| `CentralEvent` | 分布式自托管:中心侧事件存储(P1 ingestion + P2 验链) | `@@id([instanceId, seq])` 幂等去重;`payload` 以 `::jsonb` 原文入库(精度安全);`prevHash`/`hash`(入库前按送达文本验链);**append-only**(删除只是 op=delete 墓碑,中心历史 ⊇ 实例) |
| `CentralAlert` | 中心侧异常告警(P2) | `kind`:chain_break(断链/篡改)/ recon_mismatch(链上对账不符)/ flow_gap(漏报探针);处置人工(偏软管控) |
| `CentralRecon` | 中心侧链上核验 verdict(P2) | `@@id([instanceId, kind, pk])`;kind deposit/payout;verdict ok/mismatch/unverified |
| `CentralSnapshotRow` | 中心侧初始/回补快照基线 | `@@id([instanceId, table, pk])` upsert;payload ::jsonb 文本入库;重建 = 快照基线 + 其后事件 |
| `CentralLicense` | 中心侧 license 签发记录(P3) | `instanceId` 主键;`token`(Ed25519 签名,实例离线可验)、`expiresAt`、`revokedAt`(吊销仅中心侧,经心跳可见);**纯软管控,不自动限制** |
| `CentralInstance` | 中心侧实例活状态(P3) | `lastHeartbeatAt`/`version`/`licenseStatus`(valid/expired/revoked/invalid/missing/unknown);告警仅状态迁移时发 |
| `SettlementBatch` / `SettlementLine` | 对账批次/明细(T5,战役「对账优化」:改只读核对,不再入账) | `matchedOrderId`;`SettlementBatch.operatorId`(可空,上传本批流水的运营;null = 历史批次);`SettlementLine.outcome`(可空,只读核对结果:`MATCHED`/`AMOUNT_MISMATCH`/`AWAITING_CREDIT`/`SUSPENSE`/`DOUBLE_CLAIM`,null = 导入即入账时期的历史行)。**第 ① 段(本次)只加列,判定逻辑与写入服务是第 ② 段** |
- 枚举:`DepositMethod` `DepositOrderStatus` `DepositReconStatus` `SettlementBatchStatus` `DepositNetwork`(TRON/ETHEREUM/ARBITRUM/ARBITRUM_SEPOLIA)
- 托管:租户 xpub(只读公钥)AES-GCM 加密存 `Tenant.config.custody`(私钥不入库);详见 `docs/prd/2026-07-03-crypto-deposit.md`

## 提现地址簿
| 模型 | 用途 | 关键字段 / 约束 |
|---|---|---|
| `WithdrawalAddress` | 玩家保存的提现地址(按链家族) | `family`(EVM/TRON,EVM 地址全 EVM 链通用)、`address`(归一化:EVM checksum / Tron base58)、`label`;`@@unique([tenantId, userId, family, address])`;服务 `withdrawalAddresses.ts`,页面 `(member)/wallet/addresses` |
| `BlockedWithdrawalAddress` | 收款地址黑名单(租户各一份) | `family` / `address`(与上一行**同一套取值、同一个规范化口径**,比对才对得上)、`reason`(**必填**)、`createdById`(操作员 id,刻意不建 FK —— 级联删会让删掉一个离职操作员顺手放行他拉黑过的地址);`@@unique([tenantId, family, address])`;**无到期列、无状态列**:在表里 = 被拉黑,删行 = 移除(PO 定,多一种表达方式就会出现「后台看着它躺在列表里、玩家照样提得出去」);2026-09-20 TS1 先落库,读写在 T51(PRD `2026-09-20-withdrawal-address-controls` §3.2) |

## 游戏
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `GameRound` | 自研游戏局 | 可证明公平 `serverSeed`/`serverSeedHash`/`clientSeed`/`nonce`;`betAmount`/`payoutAmount` |
| `MiniGameRound` | **营销小游戏的局**(幸运转盘 / 猜单双,2026-09-19,ADR-53)。**刻意不写 `GameRound`**:打码 / 返水 / 返佣 / VIP 礼金 / 亏损返现 / 活动提现门槛 / 营销补漏都扫那张表或它发的 `bet.settled`、不按游戏过滤,而小游戏下注「全都不计营销」 | 可证明公平四列(与自研游戏共用玩家 `SeedState`);`params`(下注内容 + `paytableVersion`)/ `result` 各有 `.strict()` 字典;`@@unique([userId, serverSeedHash, nonce])`;钱走账本 `BET`/`PAYOUT`(凭证 `metadata.minigame = true`),注单号来源 `MINIGAME` |
| `SeedState` | 用户当前种子 | `userId` 唯一;`nonce` |
| `ProviderGame` | 三方游戏目录 | `code` 唯一(`pp:*`) |
| `ProviderGameToken` | 启动 token | `token` 唯一;`expiresAt` |
| `ProviderVendor` | **厂牌(聚合商下的真实游戏厂商)的币种能力**(2026-09-05 建表,PRD `2026-09-05-elitehubz-production-readiness` §3.8 C1)。目录同步顺带拉对方 `allproviders` 落进来;上架闸按它判「这个厂牌支不支持本站结算币种」。**平台级表,无 tenantId 是有意的**(厂牌币种是平台与供应商之间的事实,与租户无关);判定口径全在 `src/lib/providerVendorSpec.ts`(纯层,三档:支持 / 不支持 / 判不出来),读写只经 `src/lib/providerVendors.ts` | `@@unique([provider, vendorCode])`(`vendorCode` 与 `ProviderGame.vendorCode` 同一取值域);`supportedCurrencies` Json(**落库前已归一化成大写码数组**,读侧不再各归一次);`seenAt` 最后一次在对方清单里见到它 —— **对方少返回一个厂牌时不删行**(删了就说不出「上次见到是什么时候」)。受不受这道闸管由 `PROVIDER_CAPS[*].vendorCurrencyGate` 登记,不另写名单 |
| `ProviderIntegration` | **游戏供应商接入面**(2026-09-04 建表,PRD `2026-09-03-provider-integration-console` §3.1):三家凭据从服务器 `.env` 搬进平台后台,每家一行,附平台连接开关。**平台级表,无 tenantId 是有意的**(凭据归平台,租户只管上架);判定口径全在 `src/lib/providerIntegrationSpec.ts`(纯层:字段清单 · 必填 · 四态 · 掩码 · **出站分类表**) | `provider` 主键(与 `PROVIDER_CAPS` 键集相等,守卫钉住)、`enabled`(**默认 false**,新部署 fail-closed)、`config` jsonb(密钥项存 `secretBox` 密文)、`disabledReason`(**复用单款停用的四档** `DISABLE_REASONS`,不自造)、`configSource`(`admin` / `env-migrated`)、`lastCheckAt`/`lastCheckOk`/`lastCheckDetail`(测试连接结果)、`updatedAt`/`updatedBy`;**写入口只有一个**(锁内读改写,task-02) |
| `ProviderTransaction` | 无缝钱包流水(幂等) | `@@unique([provider, txRef])`;**`type` 的取值集合以 `src/lib/providerTxnNet.ts` 的 `PROVIDER_TXN_TYPES` 为准**(2026-09-05 起,本行原写「BET/WIN/REFUND」而写侧早已有五、六个值 —— 手抄的副本必然漂,所以这里只留指针);`referenceTxRef`(cryptogame:WIN/ROLLBACK 回指原 BET,刻意不复用 `refundsTxRef`);第二条唯一约束 `@@unique([provider, tenantId, userId, refundsTxRef])`(每 BET 至多一笔 REFUND,封并发双退款);`roundSettleTime`(cryptogame 该局预定结算时刻,**商业结算的归日基准**,UTC+8)+ `@@index([provider, roundSettleTime])`(结算逐日聚合用);`@@index([tenantId, userId, createdAt])`(2026-09-11 返水第二期**换掉**原来的 `(tenantId, userId)`:返水页按玩家取今天的注要带时间一维;新索引完全覆盖旧的,不叠加) |
| `RoundNo` | **注单号登记表**(2026-09-10 建表,战役「注单编号与状态」T03,裁决 D-102 / D-107 / D-124):一笔注单一个 16 位注单号,**三条业务线共用一个号池**。号**不挂在业务表上** —— 三方那张表一行 = 一笔钱不是一局,在它上面挂唯一索引会把同一局的第二行顶回去;给已有表加唯一约束又会被发布流水线的数据库闸整批拦下。口径 `src/lib/roundNoSpec.ts`(纯层),发号只经 `src/lib/roundNo.ts`。**只有下过注的局才有号**(纯入账 / 调整没有);**当前只落库、尚未露出**(露出是 T06–T08,存量补号是 T04) | `no` 主键(16 位纯数字,**存字符串**:随机段允许前导零);`tenantId` + `source`(枚举 `RoundNoSource`:`INHOUSE` / `PROVIDER` / `LOTTERY` / `MINIGAME`)+ `anchorKey`(自研 = `GameRound.id` · 小游戏 = `MiniGameRound.id` · 三方 = `providerRoundKey(...)` · 六合彩 = `LotteryBet.groupId`)三者 `@@unique` = **幂等锚**(对方重投、并发两笔同局派彩都发不出第二个号);`userId` + `@@index([tenantId, userId])`(按玩家查号);**不挂外键**(与 `ProviderTransaction` / `LotteryBet` 同形) |
| `TenantGame` | 每租户游戏上/下架 | `gameCode`/`allowed`/`published`/`imageId`(租户覆盖卡片图)/`homeFeatured`+`homeFeaturedSort`(首页主推,2026-09-20) |
| `GameImage` | 游戏卡片图二进制(存 Postgres,不落磁盘) | `data` Bytes/`mimeType`;替换即新建行,不复用 id → `/api/games/image/[id]` 可强缓存 |
| `GameCatalogImage` | 平台默认卡片图(按 gameCode) | `gameCode` 主键;三层回退见 `src/lib/games.ts` `imageUrlFor` |
| `GameCategory` | 游戏分类(平台级 + 租户私有) | `tenantId` null=平台;`key` 唯一(内置分类稳定标识,惰性 upsert);`label`/`sortOrder` |
| `GameCatalogCategory` | 平台级 游戏→分类 指派 | `gameCode` 主键;`categoryId` onDelete Restrict(被指派的分类不可删);三层解析见 `src/lib/gameCategories.ts` |
- `TenantGame.categoryId`:租户覆盖分类(null=跟随平台;分类被删 SetNull 自动回退)
- **首页运营项(2026-09-20 亚洲版首页)**:`TenantCategoryOverride.homeHidden`(首页不列这个厅;**只管首页**,与同表 `hidden` 整站隐藏是两件事;平台分类与租户自建分类都认)· `TenantGame.homeFeatured/homeFeaturedSort`(排在该厅厂商卡之前;只对已上架游戏有意义)· **`TenantVendorImage`**(租户自传的厂商首页图,**按分类各传各的** `@@unique([tenantId, categoryId, vendorKey])`(2026-09-20 PO 定;此前按厂商全局存,在一个分类传图会串到别的分类),不设厂商 / 分类外键;**厂商图只有租户上传这一档** —— PO 2026-09-20 定平台后台不支持上传,原 `GameVendorOverride.heroImageId`(平台默认图)已删除;「清除」= 删这一行、回到内置封面,不是存空 id)。玩家端 租户自传 → 内置封面(`providers.ts` 的 `art`),只在 `mergeVendorDefs` 一处算
- 枚举:`RoundStatus`、`RoundNoSource`(注单号属于哪条线;用枚举而不用字符串:它在幂等锚里,一个手误的字面值会静默开出一个平行命名空间)

### 游戏方商业结算(平台 ↔ 游戏方的账)
| 模型 | 用途 | 关键字段 / 约束 |
|---|---|---|
| `ProviderDailyStatement` | 对方日对账单**冻结存档** + 我方同日汇总,一日一行 | `@@unique([provider, settleDate])`(settleDate 按 UTC+8 归日);对方侧原样存档不再改(`statementId`/`version`/`frozen`/`raw` 证据链);我方侧**每轮 job 重算**(补推/孤儿退款/晚到回调会落在"已核对完"的那天,首拉定格会产生绿灯骗人);孤儿退款与未归日行单列不混入;`byTenant` 存当日**分租户**明细(GGR/净流水/派彩/注数/孤儿/未归日/超窗回滚,与当日总额同一次遍历产出,所以「各租户之和 = 当日总额」是结构性成立的);**`byTenant = null` 表示该日在本功能上线前存档、拆不到租户**,是缺口不是 0;`diffFlag`(ProviderStatementDiff)+ `@@index([provider, diffFlag])` |
| `ProviderSettlement` | 月度结算单(线下打款留痕) | `@@unique([provider, period])`(period="yyyy-MM");`payableCents`(对方口径应付)与 `ourPayableCents`(我方**独立**复算 = Σ(我方各日 GGR × 该日对方费率) + Σ 超窗回滚分成影响)对照;**两者皆可空,null = 覆盖不全/缺费率「不足以复算」,不是 0** —— 旧口径 Σ 对方日单分成额已废弃(两个数都来自对方,不构成第二信源);`ourAdjustmentCents` 存负数与对方 `adjustments` 同号;`recomputeMeta` 存覆盖天数与逐笔勾对明细;`status`(ProviderSettlementStatus)**只能单向推进** DRAFT→CONFIRMED→PAID,每次标记另写 AuditLog;`voucherRef` 打款凭证号;`tenantAllocSnapshot` 在标 CONFIRMED 时冻结的**分租户成本分摊凭据**(逐租户 GGR/分摊额 + 用了哪几天的哪个费率 + 缺口日 + 缺口日成本 + 舍入差),事后要能独立复算,所以复算不出总额时**拒绝确认**而不是存个空快照 |
- 枚举:`ProviderStatementDiff`(CLEAN/DIFF/UNRESOLVABLE —— UNRESOLVABLE=对方违反"过去日冻结"承诺,留两份证据人工处置)、`ProviderSettlementStatus`(DRAFT/CONFIRMED/PAID)

## 六合彩(香港六合彩,自研彩票)
| 模型 | 用途 | 关键字段 / 约束 |
|---|---|---|
| `LotteryDraw` | 期次(建期→确认赔率→开盘→封盘→录号→审核→结算) | `status`(LotteryDrawStatus);开奖号 `drawNumbers`(6 正码有序)+ `specialNumber`;**`drawDate` = 开奖日期**(`String` `YYYY-MM-DD`,**按彩种所在地香港 UTC+8 的日历日、不是租户时区**;2026-09-12 T21 新增,可空只为存量回填 `scripts/lottery-drawdate-backfill.ts`,不加唯一约束 —— 同一天允许多期;生肖年按它解析,读侧对空值退到该期 `closeAt` 那一天);生肖/五行映射建期时固化快照,售中改配置不影响本期;**`issueSlot`**(`Int @default(0)`,2026-09-24,PRD `2026-09-24-lottery-draw-reschedule` §3.4):期号占位,0 = 占着期号,≥1 = **开盘前作废**(草稿 / 待开盘)后让出期号的期次(同期号最大值 + 1),唯一约束因此是 `@@unique([tenantId, lotteryCode, issue, issueSlot])` —— 同一期号可以重建;开盘后作废的不让出。「修改期次」(官方延期)可改 `drawDate` / `closeAt` / `openAt`(草稿还能改 `issue`),口径见 `docs/flows-lottery.md`;~~**封盘后作废的待确认申请** `voidRequestedBy` / `voidRequestedAt` / `voidReason`~~ —— **2026-09-20(T15)起已停止读写**:封盘后作废并入通用审批引擎,申请就是一张 `lottery.void` 审批单(`ApprovalRequest`,`targetId` = 期次 id),「这一期挂着申请吗」只看**未结的那张单**。**三列本单不删**(留待后续 schema 批删列,已进 `docs/roadmap.md` 任务池),`src/` 里零读写(守卫 `test/lotteryVoidRequest.test.ts` ⑪ 钉着;`voidReason` 这个名字只剩作废分录 metadata 的键,与这一列无关) |
| `LotteryBet` | 注单(复式服务端展开为多张,共享 `groupId`) | `play`/`option`/`oddsMilli`(结算实际取用的赔率毫值快照);`status`(LotteryBetStatus);`@@index([tenantId, drawId, status])` 结算分批;`@@index([tenantId, createdAt])`(2026-10-05,游戏报表按下注日取全租户注单) |
| `LotteryConfig` | 每租户每彩种配置 | `enabled` 总开关;`plays` JSON(每玩法开关/逐项赔率/限额);生肖年 + 五行兜底表 |
| `LotteryHistoryDraw` | **导入的历史开奖**(2026-09-13 战役「六合彩修复」T15,PRD `2026-09-11-lottery-history-and-rules` §3.1.2)—— 新站没有已结算期次时,运营粘贴官方历史号码给玩家页的近期开奖 / 路单用 | `issue`(原样存官方写法)· **`drawDate`**(`String` `YYYY-MM-DD`,**香港 UTC+8 日历日**,与 `LotteryDraw.drawDate` 同形)· `drawNumbers`(6 正码)+ `specialNumber` · **`zodiacYear`**(导入 / 改日期时按**运营配置的年份映射**(`requireYearMapping`,与正式期次同一个来源)算好的快照;那一年没配 → 该行拒导;**快照不回算**,运营之后改年界已导入的行不变,D-222)· `createdBy`/`updatedBy`(后台账号邮箱);`@@unique([tenantId, lotteryCode, issue])` + 按 (租户, 彩种, 开奖日期) 索引。**另开一张表,不进 `LotteryDraw`、不加「导入」状态**:期次表被报表 / 仪表盘 / 营销回填几十处读着,另开一张表才能「只有明确要读它的地方读得到」—— 读者白名单 `test/lotteryHistoryReaders.test.ts`(导入服务 · 后台导入接口 · 玩家近期开奖 · 上报中心登记)。**不进任何资金路径**。「导入之间同一天也拒」在服务层租户锁内判,**刻意不加日期唯一约束**(这条判定 PO 2026-09-13 晚确认保留;留在服务层,将来放开不必改 schema)。无 Prisma 关系字段(同 `LotteryDraw`) |
| `LotteryRuleDoc` | **六合彩玩法规则**(2026-09-13 战役「六合彩修复」T16,PRD `2026-09-11-lottery-history-and-rules` §3.2.2)—— 租户在六合彩配置页「玩法规则」写的 markdown,玩家在六合彩页标题旁点开看 | `content`(markdown 原文,原样存、原样给;**上限 20,000 字**按 Unicode 码点数,判定在纯层 `lotteryRuleDocSpec`)· `updatedBy`(后台账号邮箱);`@@unique([tenantId, lotteryCode])`,每租户每彩种至多一行。**「有没有规则」= 这一行在不在**:清空保存即删行,玩家端入口随之消失(D-163,平台不提供默认文案)。**不进 `LotteryConfig`**(审核 R-1:配置每笔下注整行读两次,规则进去 = 每注白读 20KB);读者白名单 `test/lotteryRuleDocReaders.test.ts`(规则服务 · 后台规则接口 · 玩家规则接口 · 玩家近期开奖接口只问存在性 · 上报中心登记),下注路由 / `lottery.ts` / `lotteryConfig.ts` 读到即红。无 Prisma 关系字段 |
| `LotteryDrawEffect` | **结算后效果的幂等锚**(2026-09-18 建表,战役「六合彩结算吞吐」T06a,PRD `2026-09-17-lottery-settle-throughput` §3.5,裁决 D-292)—— 一期结完后给中奖玩家发中奖信、给大额派彩建风控标记,每人每种效果「恰好一次」:先写锚,锚写成功才发信 / 建标记,**锚与信 / 标记同一个事务**,进程中途退出不丢、重试不重发。**当前只有表结构,读写它的订阅者在 T06b,在那之前没有代码写这张表** | `drawId` · `userId` · `kind`(**字符串不建枚举**,照 `PromoRateBoost.kind` 先例,取值集合归代码常量:`WIN_NOTICE` 中奖信 / `BIG_WIN` 大奖标记);`@@unique([tenantId, drawId, userId, kind])` = 幂等锚(写入走 `createManyAndReturn({ skipDuplicates })`,不许 `create()` + 捕获唯一冲突)+ `@@index([tenantId, drawId])` 按期取。**只存 id,无 Prisma 关系字段**(同 `LotteryBet`:删租户 / 删用户时不级联)。**被上报中心捕获**(域内幂等锚,与 `RebateAccrualLog` 同判据:它挡着的中奖信 / 风控标记都在上报,重建后锚不在就会重发)。行数 ∝ 中奖人数,当前无清理任务 |
- 枚举:`LotteryDrawStatus`(DRAFT/SCHEDULED/OPEN/CLOSED/ENTERED/SETTLING/SETTLED/VOIDED)、`LotteryBetStatus`(PENDING/WON/LOST/DRAWN/CANCELED/VOIDED)

## 营销与奖金
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `Campaign` | 活动(条款+触发) | `trigger`(DEPOSIT/CASHBACK/MANUAL);奖励:`bonusAmountCents`/`matchPercent`/`tiers`/`ladder`/`maxBonusCents`;`wageringMultiplier`/`wageringBasis`;充值 `depositScope`/`rewardMode`/`minDepositCents`;返现 `cashbackPercent`/`cashbackPeriod`/`minLossCents`/`payoutMode`;`budgetCents`/`grantedCents`;`startsAt`/`endsAt` ;**`frozenAt` = 被 L3 接管的时刻,纯审计留痕**(双轨退役后所有非 ENDED 活动均已打戳;`promoRulesV2` 开关已删除,Campaign 整表转历史档案 + 迁移产物规则的预算账本) |
| `BonusGrant` | 每用户奖金实例 | `amountCents`/`wageringRequiredCents`/`wageringProgressCents`/`convertedCents`;`status`;`sourceType`/`sourceRef`;**`@@unique([campaignId, sourceRef])`**(按订单/周期去重);**`wageringGameScope Json?`** —— 发放时冻结的打码范围,**2026-09-09 起停读不停写**:取值链上只判它**是不是 `null`**(`null` = 活动里显式选了「全部游戏」→ 恒 100%、不读租户配置;非 `null` → 跟随租户当前配置),里面的价目从此没有消费方、只当历史记录。⚠️ `null` 还有第二种来源(**发放时漏传**),两者在库里分不开 —— 已进 roadmap 任务池 |
| `Banner` | 首页大厅轮播 Banner(纯租户自配 · 纯图片 · 响应式) | `tenantId`/`ctaHref?`(整图跳转)/四图槽 `imageDeskLightId`(桌面亮,必填)`imageDeskDarkId?`/`imageMobLightId?`/`imageMobDarkId?`(均 GameImage SetNull)/`sortOrder`/`enabled`;玩家端按「屏幕(桌面宽 4:1 / 移动竖 6:5)×昼夜」取图,缺省按回退链;无启用条目回退内置文本帧 |
| `RewardGrant` | **L1 单一幂等出口**(唯一写入点 `src/lib/rewards.ts`,`createMany`+`skipDuplicates`;幂等键生成器 `keys.*`) | `@@unique([tenantId, idempotencyKey])`;`primitive`/`sourceType`/`amountCents`/`currency`;`ruleId`+`ruleVersion`(L3 的 limits.perUser 计数与「按规则列 grant」走 `@@index([tenantId, ruleId, userId, createdAt])`);`budgetKind`/`budgetKey`(未配预算=none 的审计标注);**`riskBandSnapshot` 是顶层列**(CAPTURE_REDACT 只能按列名剥离,嵌套 JSON 路径无效) |
| `PromoRule` | **L3 规则引擎的规则表**(营销发放的唯一来源) | `spec Json`(规则主体,zod 见 A4)+ **`triggerKind` 顶层列**(dispatch 按它过滤,查 Json 走不了索引);`version` 由 `contentHash` 变化**自动**递增(手填会让「改规则忘 bump → 重放被旧键判已发」复活);**`sourceCampaignId`** = 迁移血缘,发放时 `campaignId` 取它,让 M1 共存期新旧两路推导出**同一把** `BonusGrant @@unique(campaignId, sourceRef)` 锚(写 null 则 Postgres 视 NULL 互不相同、约束整个失效 → 双发);`@@unique([tenantId, sourceCampaignId])` 保证重跑迁移不劈叉;**四态** enum(2026-07-24 起:`DRAFT`/`ACTIVE`/`PAUSED`/`ENDED`,转移见 `promoLifecycle.ts`)—— `SHADOW`/`CANARY` 已删除:前者的执行体随双轨退役消失、审批也删了,它变成既不发钱又说不清用途的空转态;后者从未实现执行分支。**四眼审批字段(submittedBy/approvedBy/approversRequired/approvedHash)已删**(研发期决定不走双人复核);`contentHash` 保留 —— 它还承担版本 bump 与发放留痕(`RewardGrant.sourceMeta.ruleContentHash`,对账要能回答"这笔按哪份内容算的") |
| `ProviderRoundPushVoid` | **三方真人局和局退本认定**(2026-10-11 建表,PRD `2026-10-11-live-push-void`):一行 = 一位玩家的一局「派彩正好等于下注」。写进去的那一刻实时几样(打码 / 实时返水 / VIP 经验)经共用冲正件冲掉;日结那几样按 `betAt` 那一天扣 `deductCents`,活动出款流水扣 `betCents` | `@@unique([tenantId, provider, userId, roundKey])`(唯一范围含玩家,与「局号在什么范围内唯一」同口径);`deductCents` 认定时 = `betCents`,之后被取消时减去退回的本金(不低于 0)。**不碰资金流水** |
| `RebateAccrualLog` | 实时返水计提的幂等锚(inbox,#160) | `@@unique([tenantId, anchor])`;锚=业务事实键 `round:{id}`/`pp:{txRef}`/`lottery:{drawId}:{userId}:{play}`,与计提同事务写入(createMany skipDuplicates);直调与 dispatch 两路推导同值,挡重投递/双触发/backfill 重发 |
| `EventDispatch` | L2 投递状态(零游标,#157/ADR-23) | `@@unique([eventId, subscriber])`;emit 同事务 fan-out pending,批 dispatch 扫 `status='pending'`;至少一次,重复由订阅者锚兜;**在 CAPTURE_EXCLUDED_TABLES**(运维态不上报) |
| `RewardBudget` | **机制级 + 规则级预算** | `@@unique([tenantId, scopeKey, currency])`;scopeKey = `mech:*`(静态白名单 rewardScopes.ts)或 `promo:{ruleId}`(规则自有预算,2c C1;唯一构造点 `rewardBudget.ruleBudgetScopeKey`);`grantedCents` = **累计毛发放额(只增不减**,没收/过期不回冲,与 `Campaign.grantedCents` 一致);**无行语义按档分叉**:`mech:*` 无行=无限额,`promo:*` 无行=**拒发(fail-closed)**,显式无限额须建行且 `budgetCents=null` |
| `PromoWithdrawalHold` | **活动给玩家留下的出款义务**(2026-09-11 积木台批 2) | `@@unique([tenantId, grantKey, kind])` —— `grantKey` 就是那笔发放的幂等锚(`promo:{ruleId}:{后缀}`),所以**重放同一笔发放不会多落一行义务**;`kind` 是 String 列而取值集合的事实源在纯层(`promoWithdrawalSpec.HOLD_KINDS`:review/wagering/timeLock);`status`(OPEN/CLEARED/EXPIRED/RELEASED —— 四档**不能合并成一个布尔**:自己满足的、到期的、被运营解除的,事后追责时是三件事);打码档存 `requiredCents`+`countFrom`(从哪一刻起算流水),时间锁档存 `opensAt`,稽核档存 `expiresAt`;解除留 `releasedBy`+`releaseReason`(原因必填,与「驳回提现原因必填」同一判据)。索引 `[tenantId, userId, status]`(每笔提现都要查)+ `[tenantId, ruleId]`(按活动看影响面) |
| `PromoApplication` | **活动发放申请**(2026-09-18 批 3:人工审核 / 申请制) | 「一笔钱算出来了,但要人点过才发」的那张单。`origin`(PLAYER 玩家点「申请领取」/ SYSTEM 定时结算算出名单)· `status` 七档(PENDING / SUBMITTED / APPROVED / REJECTED / CANCELLED / EXPIRED / FAILED,文案单源零依赖叶子 `promoApplicationStates`)。**`@@unique([tenantId, ruleId, activeKey])` 而不是钉 `sourceRef`**:`activeKey` 在途时 = `sourceRef`、落终态置 null —— 「同一活动同一期只有一张在审」与「被拒 / 作废后还能再申请」是靠这一个字段同时成立的,硬钉 `sourceRef` 的话拒一次就永远申请不了了。`amountCents`/`basisCents` 是**快照**(审批人看到多少就发多少);`ruleVersion`/`ruleContentHash` 给审批闸比对内容指纹;`approvalRequestId` 指向那条审批请求 —— **钱不是这张单发的,是那条请求执行的**。发放锚仍是 `keys.promo(ruleId, sourceRef)`,本批**不新建发钱锚**,所以同一期两张单都被批准也只发一笔。索引 `[tenantId, status, createdAt]`(后台队列)+ `[tenantId, userId, status]`(玩家活动页)+ `[tenantId, ruleId, status]`(活动统计数超时作废笔数) |
| `CheckinClaim` | **签到每日领取锚**(阶段 0 已建表) | `@@unique([tenantId, userId, dateKey])`;dateKey 沿用 `checkin.ts` 的服务器 tz 口径以保证阶段 0 行为等价(tz 统一属独立技术债) |
| `PromoShadowHit` | 影子退役后的**留档表**(`promoExecutor`/`promoSweepExecutor` 仍写) | `ruleId`/`ruleVersion`/`amountCents`(不是钱,是"本该发多少")/`eventId`/锚 `anchorCampaignId`+`anchorRef`;`@@unique([eventId, ruleId])`;高频写,捕获归属 EXCLUDED(不上报中心) |
- 枚举:`CampaignTrigger` `CampaignStatus` `DepositScope`(含 EVERY/FIRST_N)`DepositRewardMode` `WageringBasis` `CashbackPeriod` `BonusPayoutMode` `BonusGrantStatus`;`PromoRuleStatus`(DRAFT/ACTIVE/PAUSED/ENDED,四态,见 PromoRule 行)`PromoTriggerKind`(EVENT/INVOCATION/SWEEP)`PromoRuleSource`(OPERATOR/TEMPLATE/MIGRATION/AI)

## VIP / 返水(增长)
| 模型 | 用途 | 关键字段 / 约束 |
|---|---|---|
| `VipReward` | VIP 四件套礼金发放记录(幂等锚) | `type`(VipRewardType)+`periodKey`(LEVEL_UP=等级号 / WEEKLY·MONTHLY=周期起始日 / BIRTHDAY=年);`@@unique([tenantId, userId, type, periodKey])`;免打码→`journalId` 直入,需打码→`grantId` 锁定 BonusGrant |
| `RebateSettlement` | 每(用户,租户时区当日,游戏分组)返水累加器 | `@@unique([tenantId, userId, dateKey, groupKey])`;`turnoverCents`/`rebateCents`(已计提,日上限依据)/`claimedCents`(已领取;可领取 = rebateCents − claimedCents,领取制);既是日上限执行基准,也是返水明细页唯一数据源 |
| `RebateVenue` | **场馆**(2026-09-07 建表,PRD `2026-09-07-rebate-venue-split` §3.2):运营维护的一张表,一行一个场馆,返水/打码/成长三个旋钮各自按场馆定价 —— 替换原来那条「逐游戏 → 自建二级 → 厂商 → 一级 → 默认」的五层运行时继承链。**租户作用域,`tenantId` 非空**(场馆没有平台级,这是与 `GameSubCategory` 的唯一形状差别)。判定口径全在纯层 `src/lib/venueSpec.ts`(无 IO,有行为断言),查库与增删改只经 `src/lib/venues.ts` | `key`(稳定标识,建后不可改 —— 三块配置都按它做键)、`name`(展示名,**同时是快照**:建行那一刻起名,后续同步不覆盖;行被删后历史计提靠 `RebateSettlement.groupName` 快照显示)、`categoryKey`(一级类别的稳定 key,**必填,一行只属于一个一级**;自建一级建时即生成 `t_<id>` 标识,存量已回填)、`rule`(`vendor`/`subcat`/`games`/**`game`**,**取值集合以 `venueSpec.VENUE_RULES` 为准**,照 `ProviderTransaction.type` 的先例不建枚举;`game` = 单游戏自动行,2026-09-08 PRD `platform-game-own-venue`:平台自研游戏每款一行。**运营建不出这一档**,接口的 zod 用的是 `MANUAL_VENUE_RULES`)、`vendorKey?`(`vendorCode ?? provider`;自研与六合彩用伪厂商 `inhouse`)、`gameCode?`(`game` 行专用,存归并后的游戏码;**不进 `RebateVenueGame` 成员表**是有意的 —— 那张表的唯一约束会让「运营手工建的指定游戏行」与「自动的单游戏行」不能并存,而 PRD 3b 要的正是并存 + 优先级)、`subCategoryId?`(**故意不建外键**:二级被删时这一行由服务层随二级一起删 —— `lib/categoryDelete.ts`,同一事务里连同按行记的价与回落行;外键 Cascade 会绕过预演与配置清理,Restrict 又会挡住删二级。2026-09-14 起,推翻了原来的「标已失效、不自动删」)、`enabled`(禁用 = 该行游戏视为未归属)、`autoManaged`(自动行,**运营可禁用、不可手删** —— 删了下次同步又建回来;删一级分类时由系统一并删,2026-09-14)、`feeRateBps?`(**场馆费率**,游戏商按平台输赢收取的比例,万分比,null = 未填;2026-10-05 PRD `2026-10-05-game-report`:**只给「游戏报表」估算场馆费**,不进返水 / 打码 / 任何发放判定,守卫钉着消费方;存在行上而不进 `Tenant.config` 的 `VENUE_KEYED_BLOCKS` —— 随行一起删;⚠️ 与场馆页上的返水「行价」不是一回事);`@@unique([tenantId, key])`、`@@unique([tenantId, vendorKey, categoryKey])`、`@@unique([tenantId, subCategoryId])`、`@@unique([tenantId, gameCode])`(后三条**只约束非空的那一档** —— PG 视 NULL 互不相等,这里正是要的)、`@@index([tenantId, categoryKey])` |
| `RebateVenueGame` | `games` 规则的成员(游戏 → 场馆) | **`@@unique([tenantId, gameCode])`**;`tenantId` 冗余存一份是有意的(与 `GameSubCategoryMember` 同一理由):只靠 `(venueId, gameCode)` 唯一的话同一款游戏能同时进两行,而归属解析只会取到其中一个 —— 取到哪个看运气且不报错。**这条唯一约束就是 PRD §4「成员唯一由数据库保证」那条验收**,不靠应用层校验;六合彩存**归并后的彩种码**(`hk6`,不逐玩法列),归并口径单源 `venueSpec.venueGameKey` |
- 枚举:`VipRewardType`(LEVEL_UP/WEEKLY/MONTHLY/BIRTHDAY)
- ⚠️ **勘误(2026-09-07 A 阶段收口)**:上面这两张表刚建时,此处写的是「场馆表建好了,但此刻没有任何计费代码读它(T01 只交地基)」——**那句话已经过期**。现在**返水这一路真的在读它**:计提按场馆分桶(`rebateAccrual.ts`)、费率按场馆取(`rebateVenueSpec.ts`)、玩家比例表按场馆行渲染(`rebatePlayerView.ts`)。
- ✅ **三个旋钮已全部迁走**(返水 T04 · 打码 T09 · 成长值 T12),**发放侧没有任何一条路径还在读 `config.gamePlane`**(2026-09-08 T13 收口)。⚠️ **但别读成「五层继承已删干净」**:`gamePlane.ts` 还留着**一支**有真读者 —— **存量物化取值源**(`rebateSource` / `effectiveKnob` / `rebateKeysOf`,给 `scripts/materialize-venues.ts`);`gamePlaneKeys` 本体也还在(消费方:生效值总览接口 + 那个脚本,**下注路径上已零调用点**)。⚠️ **勘误(2026-09-09,战役「打码实时读配置」T01/T02)**:原写「还留着**两支**」,另一支是「v1 打码快照解析(`resolveWagerBpsFromScope`,留到最后一笔存量奖金过期;`gamePlaneKeys` 与四个下注入口的 `keys` 传递都是为它而在)」—— PO 拍板「不管老格式」后**整条删除**,四个入口那四次查库一并删掉。状态见 `product-architecture.md`

## 通知 / 风控 / 审计 / 合规
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `Notification` | 站内信 | `audience`(`OPERATORS` 全租户运营 / **`OPERATOR` 指定操作员**(2026-09-20 T14 加,`targetUserId` 放 Operator.id)/ `USERS` 全体玩家 / `USER` 指定玩家);广播不扇出。⚠️ **`OPERATOR` 与 `USER` 共用 `targetUserId` 这一列**(无外键的纯字符串),两侧读取都必须把 audience 一起钉死,少钉一边会串收件箱。schema 注释里那一行受众清单暂未跟着改(本单不动 `prisma/`),留给后续 schema 批 |
| `NotificationRead` | 已读 | `@@unique([notificationId, readerId])`(reader 可为 User 或 Operator) |
| `Announcement` | 公告 | `published`/`pinned` |
| `RiskFlag` | 风控告警 | `type`(见 `riskTypeLabels.ts`)/`severity`/`status`/`lastHitAt`(行为型最近命中) |
| `LoginEvent` | 登录记录(异地 / 新设备提醒的已知集合) | `deviceHash`/`country`/`ip`+`ipMasked`/`notifiedAt`;**`baseline`**(2026-09-19)= 这一行是注册时建的基线、不是一次登录 —— `user.login` 的 anti-join 补漏按它排除(不排除的话每个新注册玩家都会被补出一条登录事件,详见 `flows.md#账户类触发`)。存量行默认 `false`,全在补漏水位线之前,不需要回填 |
| `OperatorLoginEvent` | 后台操作员的登录记录(陌生设备 / 国家提醒的已知集合) | 与 `LoginEvent` **同形的租户侧子集**,每一列的类型与可空性逐字一致 —— 两张表喂给**同一份**判定 `loginDeviceSpec`,不许在操作员侧另写一份。`tenantId` **非空**:本表只装租户侧操作员,平台操作员(`Operator.tenantId` 为 null)不落行,因为平台账号没有租户也没有站内信收件箱(PRD 批 3 §3.2、§10);`operatorId` 挂 `Operator` 外键**级联删**。**不存完整 IP、不存 UA 原文**(完整 IP 已在 `OperatorSession.ip`,操作员侧没有玩家那边「用户列表显示最后登录 IP」的需求);索引 `(operatorId, createdAt)` 供判定、`(tenantId, createdAt)` 供保留期清理。2026-09-20 TS1 先落库,读写在 T36(PRD `2026-09-20-operator-account-security` §3.2) |
| `AuditLog` | 审计(追加) | `tenantId` null=平台;`action`/`targetType`/`targetId` |
- 枚举:`TenantStatus` `Role` `UserStatus` `OperatorStatus` `RiskSeverity` `RiskFlagStatus` `TransactionType` `TransactionStatus`(+PROCESSING) `PayoutStatus`(加密出款执行态;STALLED = 广播前重试耗尽待处理、DISPUTED = 打款存疑·待核实,2026-09-11 payout-disputed)

## 对账差错台(T3 · 战役「对账优化」,2026-09-24;本次只交付表结构,服务层见第②段)
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `ReconException` | 差错单(对不上的每一笔都变成一张有人管的单子) | `source`(`SYSTEM`/`SUPPORT`/`MANUAL`;PRD 的 `player_claim` 不建,玩家申诉入口已撤、改客服代建,D-420/D-440)/`status`(`OPEN`→`CLAIMED`→`CLOSED`/`AUTO_CLEARED`,判断型关闭走 `PENDING_REVIEW`)/`severity`(`CRITICAL`/`NORMAL`)/`dimension`+`kind`(细类,字符串 + 纯层登记表,登记处 `src/lib/reconExceptionSpec.ts`,第②段新建)/`dedupeKey`(`@@unique([tenantId, dedupeKey])`,同一件事只开一张)/`version`(乐观锁,每次迁移 +1)/`unrecoveredMinor`·`unrecoveredUsdCents`(「确认不追回」关闭时写入,正 = 平台多出、负 = 平台损失)/`parkedSince`(不明来款「挂账等待」标记,不改 `status`,满 90 天自动升严重) |
| `ReconExceptionNote` | 差错单时间线(评论 + 系统事件,只追加) | `exceptionId` 是这三张表里**唯一建了外键**的关联列(`onDelete: Restrict`,不级联删)——其余全是可空字符串引用,详见下一段 |
| `ReconMatch` | 配对凭据(系统/人工认定「这几笔外部项 = 这几笔我方项」) | 写入口归 T5,本单只建表、第②段只读它核「已人工配对」关闭原因;`shape`(`ONE_TO_ONE`/`ONE_TO_MANY`/`MANY_TO_ONE`)/`by`(`SYSTEM`/`MANUAL`) |

**`ReconException` 的关联列(订单 `orderId` / 提现 `withdrawalId` / 归集 `sweepId` / 流水行 `settlementLineId` / 凭证 `journalEntryId` / 账户 `accountId` / 链上引用 `chainRef` / 窗口日 `windowDay` / 玩家 `playerId`)一律可空字符串、不建外键** —— 差错单是证据,不许被它指向的那条业务行级联删除带走(业务行被删的那一刻,恰恰是差错单最该留着的时候);`ReconMatch.exceptionId` 同理不建外键。**对账体系任何时候都不写分录**(PO 2026-09-22 定,PRD §4.7)——差错体系文件与 `ledger.ts`/`deposits.ts`/`manualDeposit*.ts`/`withdrawals.ts`/`payout*.ts` 之间有禁 import 守卫(第②段装)。v1 设计里的 `ReconObservation`/`ReconRun`/`ChannelBalanceSnapshot` 已随 T6ab 第①段建表(见下方「数据接入层」一节);`ReconDayClose`/`ReconAdjustmentAfterClose` 仍不在本单范围(日终确认归以后的任务)。规格见 `docs/prd/2026-09-22-reconciliation-system.md` §4.1–§4.4·§4.6·§4.7;任务卡 `docs/campaigns/2026-09-02-对账优化/task-03-差错台底座.md`。

**资金追踪用的三条索引**(2026-09-29,战役「对账优化」T19a,D-597):`ReconException @@index([tenantId, chainRef])` · `@@index([tenantId, playerId])`(资金追踪页按链上哈希 / 按玩家把差错单串进时间线)· `Transaction @@index([tenantId, txHash])`(按出款哈希查提现,此前 `txHash` 无索引)。**只加索引,不加列、不加模型**;`AuditLog` 不加 `targetId` 索引(追踪页的审计摘要按关联单据 id 在时间窗内取,走 `[tenantId, createdAt]`)。读层 `src/lib/fundsTrace.ts`,流程见 `docs/flows-recon.md`「资金追踪」。

### 数据接入层(T6ab 第①段 · 战役「对账优化」,2026-09-25;本次只交付表结构,读写层 `reconEvidence.ts` 与规则登记表见第②段)
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `ReconObservation` | 对方那本账的存证(观测,**只追加**) | `dimension`+`windowDate`(`YYYY-MM-DD`,租户日界)/`sourceKind`(`THIRD_PARTY`/`SAME_SOURCE`/`CHANNEL_API`/`FILE`)/`factKey`(事实键)/`contentHash`(原样数据内容指纹)/`raw`(Json);`@@unique([tenantId, dimension, factKey, contentHash])`——同一事实内容不变不重复写,内容变了写新行、旧行不动(D-475 ①,证据不可变) |
| `ReconRun` | 每维度每窗口一轮核对结论(**只追加,一轮结束一次写入、写完不改**) | `trigger`(`SCHEDULED`/`RECHECK_T1`/`RECHECK_T7`/`MONTH_END`/`BACKFILL`/`MANUAL`/`UPLOAD`)/`consistentCount`·`mismatchCount`·`unresolvableCount`·`pendingCount`/`expectedCount`?·`scannedCount`?(覆盖率=实扫/应扫)/`scanPlan`?(Json,T9b:链上取数范围 = 模式 全扫/选址 · 计划数 · 全集数 · 截掉数 · 各档个数 · 本轮容量及其请求预算/间隔;**只写在 `CHAIN:<网络>` 行、全扫也写**,D01–D04 行恒空、由读侧关联同格最新 `CHAIN` 行;**空 = 未记录**(上线前 / 早退轮次),不许读成 0 或全扫;只存数值,不含任何 key)。**无唯一键**——**当前结论 = 同一 `(tenantId, dimension, windowDate)` 下 `finishedAt` 最新的一行**(`latestRun`,第②段),历史全部留着(`runHistory`)。PO 2026-09-25 D-473 勘误:推翻 v1 原设计"唯一键覆盖写" |
| `ChannelBalanceSnapshot` | 通道余额快照(D06,**只追加**) | `channel`/`snapshotDate`(通道日,由适配器给出;SGPay UTC+8,T10c)/`balanceMinor`(BigInt)/`currency`/`raw`(Json) |
| `ReconSourceHealth` | 数据源最新健康状态(**可覆盖写,不留历史**,照 `ChainScanStatus` 同构) | `@@id([tenantId, sourceKey])`;`sourceKey` 形如 `TRON:THIRD_PARTY`/`sgpay:query`/`sgpay:balance`;`lastAttemptAt`/`lastOkAt`?(从没成功过为空,判"未启用"不给绿)/`outcome`/`detail`?(截断 500 字)/`indexedUpTo`?/`quotaUsed`?/`quotaLimit`? |
| `ReconSourceDaily` | 数据源每日尝试/成功计数(**只追加**,给 7 日成功率判据当原始数据) | `@@id([tenantId, sourceKey, day])`;`attempts`/`successes` |
| `ReconBackfillJob` | 运营发起的历史回补任务(进度与失败原因) | `dimension`/`fromDate`·`toDate`(租户日,含首尾)/`status`(`QUEUED`/`RUNNING`/`DONE`/`FAILED`/`CANCELLED`)/`requestedBy`/`progressDone`·`progressTotal`?/`error`?。「同租户同时只许一个进行中」由 T6c 在应用层校验,不是数据库约束 |

六张表分两组,判据见 `prisma/schema.prisma` 该段落顶部注释:**只追加**(`ReconObservation`/`ReconRun`/`ChannelBalanceSnapshot`/`ReconBackfillJob`)——历史全部留着,绝不覆盖旧行,"当前结论"由读侧取最新一行(不是数据库层面的覆盖写);**可覆盖的运行时状态**(`ReconSourceHealth`/`ReconSourceDaily`)——与 `ChainScanStatus` 同待遇,记"此刻",不留历史。同样**不写分录**,同一条红线。规格见 PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.0.2·§2.0.4;任务卡 `docs/campaigns/2026-09-02-对账优化/task-06ab-数据接入层表结构与读写层.md`。

**链上独立取数的取值约定**(T7a,`src/lib/chainEvidenceSpec.ts`):`dimension` 按链记为 `CHAIN:<DepositNetwork 枚举值>`(如 `CHAIN:TRON`),不按 D01/D02/D03 记——那是 T8 勾对时按地址集合再判的事,取数层只按"这是哪条链"分维度;`sourceKey` 记为 `<DepositNetwork 枚举值>:SAME_SOURCE`(如 `TRON:SAME_SOURCE`),与已有的 `TRON:THIRD_PARTY` 同一拼法(冒号分隔、网络名在前),区分"同源"与"独立供应商"两种取数模式。

### 批量熔断记录(T8a 第①段 · 战役「对账优化」,2026-09-27;本次只交付表结构,判定/建单/运营入口见第②③段)
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `ReconCircuitBreak` | 单维度单窗口一轮**准备新建**的差错单张数超过门槛(PRD §3.9,门槛 100)时的熔断留痕 | `dimension`+`windowDate`(与 `ReconRun` 同口径)/`trigger`(复用 `ReconRunTrigger`)/`candidateCount`(本轮准备新建的张数,复现的不算)/`threshold`(触发时的门槛值,常量以后改了也能追溯当时按多少判)/`status`(`OPEN`→`RELEASED`/`RERUN`)/`decidedBy`?(Operator.id)/`decidedAt`? |

「同一 (`tenantId`, `dimension`, `windowDate`) 同时只能有一条 `OPEN`」由应用层保证(同 `ReconBackfillJob` 先例)——**不加唯一约束**,因为重跑之后仍可能再次熔断,要留得住每一次的历史。**与同族对账表一致,只存 `tenantId`、不接 Prisma 关系**(`ReconObservation`/`ReconRun`/`ReconBackfillJob`/`ReconException` 等同族表都是裸 `tenantId` 标量,没有一张接 `tenant Tenant @relation`)——租户删除时的清理与同族表同一方式:`scripts/e2eCleanup.ts` 的 `purgeTenants`(运维清库 CLI `scripts/purge-tenants.ts` 2026-09-27 起也调它;删除面定义在 `scripts/tenantPurgeScope.ts`,守卫 `test/tenantPurgeScope.test.ts`)按 Prisma DMMF **自动**枚举所有带 `tenantId` 标量列的模型逐一 `deleteMany`,不依赖 Prisma 关系声明,`ReconCircuitBreak` 一落库(`db push` + `generate`)就会被这份自动清单收进去,不需要为它单独改清理代码。规格见 PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.9;任务卡 `docs/campaigns/2026-09-02-对账优化/task-08a-充值勾对与批量熔断.md`。

### 商户出金登记(T10e 第①段 · 战役「对账优化」,2026-09-28;本次只交付表结构,登记接口 / 审批动作 / D06 扣除 / 页面见第②段)
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `MerchantWithdrawalRegistration` | 运营登记一笔「从通道商户余额提走的钱」;**审批通过**后 D06 余额粗核判定时从差额里扣掉,不再为它开 `balance_down` 差错单 | `channel`(与 `ChannelBalanceSnapshot.channel` 同一套命名)/`amountMinor` BigInt(**商户余额实际少掉的数**,> 0,含通道可能另收的出金手续费,**不设手续费字段**,PO D-562)/`currency`(须等于该通道余额快照币种)/`withdrawnAt`(出金时刻,运营填;D06 按 `(前快照.takenAt, 后快照.takenAt]` 归窗)/`externalRef`(通道侧出金单号,必填)/`activeExternalRef`?(占位列)/`note`?/`registeredBy`(Operator.id)·`registeredByLabel`(email 快照)/`approvalRequestId`?(统一审批单 id,裸引用)/`status`(`MerchantWithdrawalRegistrationStatus`:`PENDING`/`CONFIRMED`/`VOID`)/`confirmedAt`? |

- **只追加 + 状态单向**:`PENDING → CONFIRMED | VOID`,金额 / 币种 / 出金时刻 / 单号 / 通道建行后不改,登记错了走「审批驳回后同单号重登」。`CONFIRMED` 的唯一写入口是审批 execute(只翻 `PENDING` 的行);D06 只数 `CONFIRMED`,判定那一刻还没批的不算。「已驳回 / 已过期」**不单独落状态**——行仍是 `PENDING`,页面按审批单状态推导显示。
- **同单号防重**:`activeExternalRef` 是照 `ApprovalRequest.activeDedupeKey` 的**占位列**——`PENDING`/`CONFIRMED` 时 = `externalRef`,翻 `VOID` 时同一个 update 里置 null;`@@unique([tenantId, channel, activeExternalRef])`(PG 视 NULL 互不相等,作废行可任意多)。重登时服务层同一事务里:旧行审批已驳回 / 过期 / 撤回 / 执行失败 → 旧行翻 `VOID`、清占位 → 插新行;旧行仍待批或已生效 → 409。
- **索引** `@@index([tenantId, channel, status, withdrawnAt])`:D06 按窗口取「已生效出金合计」用;登记列表(不筛状态、按出金时刻倒序)也从它的前缀出发,人工低频、行数极小,不另建。
- 与同族对账表一致:**裸 `tenantId`、不接 `Tenant` 关系**(D-505),租户清理走 DMMF 自动枚举(同上段);`approvalRequestId` 不建外键(`ReconException.reviewApprovalId` / `ReconMatch.approvalId` 同一先例)。**不写分录**——登记只影响对账判定。规格见 PRD `docs/prd/2026-09-22-reconciliation-system.md` 维度表 D06「商户出金先登记」;任务卡 `docs/campaigns/2026-09-02-对账优化/task-10e-商户出金登记.md`。

### 准调节表(T15 第①段 · 战役「对账优化」,2026-09-29;本次只交付表结构,应有余额 / 实读 / 调节项 / 判定建单 / 定时任务见第②段,调节页见第③段)
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `ReconBalanceSheet` | 每租户 × 通道 × 窗口日一张余额调节表(PRD §4.8,维度 D22 / D23):我方应有 ± 调节项 ⇔ 对方实有,算到对方余额取数那一刻 | `channelKey`(`crypto:<网络>:<合约>`,合约经 `anchorTokenContract` 归一化 / `fiat:<通道>`,通道 = `ChannelBalanceSnapshot.channel`)/`windowDate`(分组标签,不是截止点)/`cutoffAt`?(对方余额取数时刻:钉块出块时间 / 快照 `takenAt`;对方余额没取到时为空)/`blockNumber`? BigInt(加密)/`unit`(代币符号或币种)/`decimals`?(加密)/`oursMinor`?·`theirsMinor`?·`openingMinor`? BigInt(原始最小单位,取不到为空、不当 0)/`itemsJson`(调节项数组:细类 · 方向 `+`/`-`/`note` · 金额十进制字符串 · 张数 · 金额未知张数 · 本库 id 引用)/`outcome`(`ReconBalanceSheetOutcome`:`BALANCED`/`UNBALANCED`/`UNRESOLVABLE`)/`unresolvedReason`?/`coverageJson`?(加密「准」版对方余额构成:国库全读 + 充值地址段取 D04 应有额,附该轮 D04 覆盖率与覆盖存疑数) |

- **只追加,照 `ReconRun`**:同一 `(tenantId, channelKey, windowDate)` 可有多行(定时轮 / 差错处置后重算 / 重核),当前结论 = `createdAt` 最新一行;无唯一键。索引 `@@index([tenantId, channelKey, windowDate, createdAt])` 同时服务「取当前结论」「逐日列出」「找起算日那一行」。
- **期初口径 C「起算日锚定」(PO D-600)**:`openingMinor` 只在起算日(该通道第一次算得出表的那天)的行上非空,记「期初未解释差额」;此后各天从那一行读回、作为调节项 `opening` 进式,值不再变。法币一律链式,恒空。
- `itemsJson` / `coverageJson` **不含任何 key 与地址**,只存金额(十进制字符串)、计数与本库 id。与同族对账表一致:**裸 `tenantId`、不接 `Tenant` 关系**(D-505),租户清理走 DMMF 自动枚举(同上两段);**不写分录**。偏离任务卡两处:`outcome` 枚举化(三态是建单分叉点,由库约束拼写)、`cutoffAt` 可空(对方余额没取到时截止时刻不存在,不拿计算时刻冒充)。规格见 PRD `docs/prd/2026-09-22-reconciliation-system.md` §4.8;任务卡 `docs/campaigns/2026-09-02-对账优化/task-15-准调节表.md`。

### 差错单私有附件(T33 第①段 · 战役「对账优化」,2026-09-25;本次只交付表结构,服务/接口/页面见第②段)
| 模型 | 用途 | 关键字段 |
|---|---|---|
| `ReconAttachment` | 差错单评论的私有凭证(银行流水/链上截图等) | `noteId` 是**真外键** → `ReconExceptionNote`(`onDelete: Restrict`);`tenantId`/`exceptionId` 为冗余标量(供 `@@index([tenantId, exceptionId])` 直接按单查,不建外键);`sizeBytes Int`(≤5MB)、`sha256`(内容指纹,不用于去重)、`data Bytes`(文件内容) |

**只追加,不许改删;与 `GameImage` 刻意分开**——`GameImage` 是公开读口、强缓存一年的通用图片桶(玩家端首页性能靠它),私有证据不进那张表,读口默认拒绝(登录 + 租户 + 所属单三者都对上才放行)。`ReconExceptionNote.attachments`(原 T4 返修期间留位用的 Json 列,恒 `[]`)已随本段删除,附件归属只以本表的 `noteId` 为准。规格见 PRD `docs/prd/2026-09-25-recon-private-attachments.md` §5;任务卡 `docs/campaigns/2026-09-02-对账优化/task-33-差错单私有附件.md`。

## 领域事件流
- `AnalyticsEvent`:只追加的语义领域事件表(`type`/`version`/`payload`,金额=最小单位整数字符串),analytics/AI 消费,详见 `modules.md` §17。
  `visitId`(2026-08-05 事件仓一期)= **本次访问**标识,一次浏览器会话一个。**null 有两种含义、都不是缺陷**:
  ① 交付日之前的存量行(不回填,回填等于编造);② 异步/系统事件(到账、三方结算、发奖)由后台进程触发,
  不属于任何一次访问。哪些事件型可以带,由 `eventTypes` 的 `visitScoped` 字段说了算。

<!-- AUTO:inventory:start -->
> 本块由 `docs/docs-check.mjs` 自动生成(prebuild 重生成),**请勿手改**;改了 schema/新增 lib 后运行 `npm run docs:sync`。

**规模**:124 模型 · 53 枚举(源:`prisma/schema.prisma`)。

**模型清单**:Account、AcquisitionTouch、AddressIndexCounter、AdminRole、AnalyticsEvent、Announcement、ApprovalRequest、AuditLog、Banner、BlockedWithdrawalAddress、BonusGrant、Campaign、CaptchaChallenge、CentralAlert、CentralEvent、CentralInstance、CentralLicense、CentralRecon、CentralSnapshotRow、ChainCursor、ChainScanStatus、ChainToken、ChannelBalanceSnapshot、CheckinClaim、DepositAddress、DepositOrder、EmailVerifyToken、EventDispatch、GameCatalogCategory、GameCatalogImage、GameCategory、GameImage、GameRound、GameSubCategory、GameSubCategoryMember、GameVendorOverride、GeoIpRange、InstanceState、JournalEntry、LlmTrace、LlmUsage、LlmUsageMonth、LoginEvent、LotteryBet、LotteryConfig、LotteryDraw、LotteryDrawEffect、LotteryHistoryDraw、LotteryRuleDoc、MerchantWithdrawalRegistration、MiniGameRound、Notification、NotificationBatch、NotificationRead、Operator、OperatorLoginEvent、OperatorSession、OutboxEvent、PasswordResetToken、Posting、ProfileSnapshot、ProfileSummary、PromoApplication、PromoCantDo、PromoEnrollment、PromoProgress、PromoProgressEntry、PromoRateBoost、PromoRule、PromoWithdrawalHold、ProviderBetOrder、ProviderDailyStatement、ProviderGame、ProviderGameToken、ProviderIntegration、ProviderNonce、ProviderRoundPushVoid、ProviderSettlement、ProviderTransaction、ProviderVendor、RateWindow、RebateAccrualLog、RebateSettlement、RebateVenue、RebateVenueGame、ReconAttachment、ReconBackfillJob、ReconBalanceSheet、ReconCircuitBreak、ReconException、ReconExceptionNote、ReconMatch、ReconObservation、ReconRun、ReconSourceDaily、ReconSourceHealth、ReferralDailyEarning、ReferralEarning、ReferralMilestoneAward、RewardBudget、RewardGrant、RiskFlag、RoundNo、ScoreReferenceDist、SeedState、Session、SettlementBatch、SettlementLine、SweepRecord、SystemState、Tenant、TenantCategoryOverride、TenantDomain、TenantGame、TenantVendorImage、Transaction、TwoFactorRecoveryCode、User、UserDayStat、UserScore、UserScoreHistory、VipReward、WagerEntry、WithdrawalAddress

**枚举清单**:AccountType、ApprovalStatus、BonusGrantStatus、BonusPayoutMode、CampaignStatus、CampaignTrigger、CashbackPeriod、CustomerTier、DataSufficiency、DepositMethod、DepositNetwork、DepositOrderStatus、DepositReconStatus、DepositRewardMode、DepositScope、JournalType、LotteryBetStatus、LotteryDrawStatus、MerchantWithdrawalRegistrationStatus、OperatorStatus、PayoutStatus、PromoApplicationOrigin、PromoApplicationStatus、PromoRuleSource、PromoRuleStatus、PromoTriggerKind、ProviderDisputeState、ProviderSettlementStatus、ProviderStatementDiff、ReconBackfillStatus、ReconBalanceSheetOutcome、ReconCircuitBreakStatus、ReconExceptionSeverity、ReconExceptionSource、ReconExceptionStatus、ReconMatchBy、ReconMatchShape、ReconRunTrigger、ReconSourceKind、RiskFlagStatus、RiskSeverity、Role、RoundNoSource、RoundStatus、SettlementBatchStatus、SweepRecordStatus、TenantStatus、TransactionStatus、TransactionType、UserStatus、VipRewardType、WagerEntryOutcome、WageringBasis
<!-- AUTO:inventory:end -->

## 数据保留与分区口径(§3.4,2026-08-25 定)

> 五张最重的表此前**没有**保留策略。这里定的是**口径**(删不删、什么时候能动、动的方式),
> 不是实现 —— 分区在当前数据量下没有收益,而它的前提(`db push` → migrations)不可逆,
> 推迟到水位喊了再做(`table-size-watch` 任务,任一表超 20GB 报黄)。

| 表 | 类别 | 口径 | 理由 |
|---|---|---|---|
| `Posting` / `JournalEntry` | **账本类** | **永不删,只分区**。到量后按月分区(`createdAt`),老分区可转冷存储但不许丢 | 资金唯一真相,删一行 = 账不平。审计/对账全部对分录求和 |
| `ProviderTransaction` | **幂等锚类** | **锚行永不删**。体积扛不住时的出路是「瘦身不删行」:宽列(payload 等)挪进归档表,锚行只留 `(provider, txRef)` 判重所需的列 | `(provider, txRef)` 唯一约束是无缝钱包**防重放的记忆** —— 删行 = 超保留期的旧交易号重放会被当新交易接受(资损,静默) |
| `GameRound` | **业务明细类** | **已上归档**(`detail-archive` 每日):终态行超保留期删除。窗口 **90 天**(2026-08-26 用户定,写进玩家公平性弹窗)、保留期 **180 天**(= 2× 窗口,留对账/客诉余量;两数同源 `detailRetention.ts`,守卫钉保留 ≥ 窗口) | 行里的 seed/params 是玩家验证历史局可证明公平的唯一输入,删早了承诺变谎话。所有活跃消费方的时间窗都在保留期内(2026-08-26 逐个盘点);例外记录:`referralFunnel` 的「曾投注过」自此语义收窄为「保留期内投注过」(接受项) |
| `MiniGameRound` | **业务明细类** | 与 `GameRound` 同一个归档任务、同一个 180 天保留期(`detail-archive`) | 账本永不删,报表金额对账本求和 |
| `LotteryBet` | **业务明细类** | 同上,同一个 180 天保留期;**PENDING 行永不删**(超龄未结算 = 卡单证据,归档跳过并报降级) | 两表一个口径,免得客诉时一半查得到一半查不到。开奖号在 `LotteryDraw`(行数极小,不删) |
| `BonusGrant` | **幂等锚类**(2026-08-26 补,原五表清单漏了它) | **锚行永不删**。它随发奖单调增长,是增长最快的表之一,却既不在归档口径里、也没有体积上界 —— 先按幂等锚类定口径(`(campaignId, sourceRef)` 唯一约束是发奖的防重记忆),体积到量后走"瘦身不删行" | 删行 = 旧的发奖锚失效 → 同一活动同一来源可被再发一次(资损,静默)。**已进体积水位**;另 2026-08-26 补了 `[status, expiresAt]` 索引 —— 过期扫描每 10 分钟跨租户全表扫,实测 10255 行挑 70 行走 Seq Scan(35.8ms),加索引后 Index Scan(0.07ms) |
| `Session` / `EmailVerifyToken` / `PasswordResetToken` | **会话与一次性令牌**(2026-08-29 补策略;`EmailVerifyToken` 2026-08-30 起存 **6 位验证码**的 hash 而不是链接令牌,并加了 `kind`(identity/bind 两段)与 `attempts`(试错上限)) | `session-cleanup` 每日跑:会话保留期 = `max(90 天, 各租户最大风控窗口+1)`,令牌 30 天 | ⚠️ **过期行不是垃圾**:多账号风控(`linkedAccounts`)按会话的 IP/UA 找关联账户、客服协助重置看「最近登录」,两者都**不筛 `expiresAt`**。而 `multiAccount.windowDays` 租户可配且无上限 —— 硬编码保留期会把配了长窗口的租户的证据面悄悄削掉,且不报错。玩家的「登录与设备」列表另筛过期(不展示 ≠ 不存在) |
| `TwoFactorRecoveryCode` | **两步验证的备用恢复码**(2026-08-30) | **不清理**:它是长期有效的凭据,不是短命令牌。关闭 2FA 或重新生成时整批删除,随 `User` 级联删除 | 存 `sha256(userId + ':' + 码)`。**已进捕获排除名单** —— 凭据没有任何理由离开租户服务器,即使只有哈希。「这个人开没开 2FA」由 `User.twoFactorEnabled` 承载,那一列照常上报 |
| `AnalyticsEvent` | 行为事件(已有策略) | 已在跑:`analytics-archive` 聚合成 `UserDayStat` 后清理;资金相关事件类型不在清理面里 | 列在这里是因为它也进体积水位 —— 它的清理**已经存在**,水位报黄时先确认清理任务活着 |

三条通用判据:
- **删之前先问「谁把这行当记忆用」**:唯一约束、幂等锚、验证输入 —— 这三类行删了都不报错,
  坏的形态分别是重放被收、重复发放、承诺失效。
- **归档任务上线时必须带「归档前后统计口径一致」的行为用例**(PRD §3.4 验收);
- 水位(`table-size-watch`)是「该做分区决策了」的信号,黄 ≠ 坏 —— 它的处理动作是
  启动评估(migrations 转轨 + 分区方案),不是去删数据。
