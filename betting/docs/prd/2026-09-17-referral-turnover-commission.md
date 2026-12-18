# PRD · 全民推广新计佣 —— 下线有效投注 × 按大类(场馆可单独改)的每万返比例,按天结算

> 勘误(2026-09-17,PO 实机核对后定):运营**填与看到的都改成百分比**(两位小数,与返水规则页同一个填法;玩家页写「1级 有效投注的 0.50%」),推翻原 3B「每 $10,000 返 $X」的**填法与展示**;**存储单位与结算不变**(仍存每 $10,000 返多少分,0.50% 存 5000),换算只在 `referralDailySpec` 的 `pctToPerWan` / `perWanToPct` / `perWanPctLabel`。精度从 0.0001% 收到 0.01%(PO 知情)。

> 状态:**已定稿**(PO 2026-09-17 批准;此前 2026-09-17 PO 要求复审,对照代码补改七处:保存校验只在带推广新键时触发 · 冲正加原注归属日 · 上线时旧订阅者待投递行的一次性清理 · 排除名单与未归属游戏不计佣要在页面上看得到 · 有效判定写明充值字段 · 级数必填 · 金额写美元;`/prd-review` 两轮已过:第一轮 13 条里第 7 · 9 · 11 · 12 条不通过 —— 幂等锚缺币种、结算后退款的留痕通道放不下新计数、三处前后不一、推翻清单漏列 ADR-52 等原文,已改;第二轮只判第 11 条,通过)。定稿即冻结,交付状态只看 `product-architecture.md` / `CHANGELOG.md`。

## 元信息
- 编号/日期:2026-09-17 · 来源:`docs/roadmap.md`「推广返佣改造」第 3 项;ADR-52;评估 `docs/inventory/audit-2026-09-17-返佣-计佣模型.md` §4.2
- 提出人 / 负责人:PO 定排期与口径 / 执行会话
- 定稿日期:2026-09-17(PO 批准,附带定「返水排除名单同时管推广佣金」= 1A)
- 档位:**C 档**(资金规则 + 新增 schema 模型 + 跨 定时任务 / 服务 / 接口 / 后台 / 玩家页 五层)
- **推翻**:
  - `docs/prd/2026-09-11-referral-round-realign.md` 全文(逐局净亏计佣)。其冻结头里「新基数按退款比例冲回」一句与本 PRD §3.3「结算后不追回」相反 —— 本批在冻结头下加勘误行指到本 PRD
  - `docs/decisions.md` ADR-52 结论第 1 条「按场馆的比例」→ 按游戏大类、场馆可单独改;第 3 条「含活动加成」「运营保存配置时校验」「没填的场馆不计佣」→ 加成不进提示、只提示不拦、未填照常计佣;第 5 条「新基数按退款比例冲回」→ 结算前自动扣、结算后不追回。本批在 ADR-52 下追加勘误行(不改原文)
  - `docs/inventory/audit-2026-09-17-返佣-计佣模型.md` §4.2:第 2 条「按退款比例冲回…结算之后才到的退款从下一期扣回」· 第 3 条「按场馆类别配」· 第 4 条「含活动加成」「保存时校验」「没填不计佣」· 第 5 条「首充 ≥ X 且本周期有效投注 ≥ Y,计佣资格与里程碑共用」→ 累计充值 ≥ X 管计佣与里程碑、累计有效投注 ≥ Y 只管里程碑、两者无默认值 · 第 7 条「加成后同样过约束」。本批在各条下加勘误行
  - `docs/roadmap.md` 第 3 项行文(「× 场馆」「保存时校验」「按退款比例冲回」)按本 PRD 改写;第 8 项补「团队业绩档位」;第 9 项补「今日预估佣金」
  - `docs/prd/2026-09-17-venue-margin.md` §-1 第 5 行「没填利润空间的三方场馆,第 3 项上线后不产生推广佣金」→ 照常计佣;§0 活动加成行「第 3 项的佣金校验要把加成算进去」→ 加成不进提示;§-1 第 1 行「推广佣金那一半的校验随第 3 项做」→ 落地为提示(§3.6)。本批在这三行下加勘误行
- 关联模块:推广返佣 `referrals.ts` / `referralConfig.ts` / `referralChain.ts` · 返水日结 `rebateAccrual.ts` · 场馆归属 `venues.ts` / `venueSpec.ts` · 有效投注系数 `turnoverCoef.ts` · 场馆利润空间 `venueMarginSpec.ts` · 活动加成 `promoBoost.ts` · 冲正 `roundReversal.ts` · 失败信号 `cronDegraded.ts` · 租户配置接口 `api/admin/tenant` · 后台 `admin/referral-settings` / `admin/referrals` · 玩家 `(member)/referral` · 报表 `tenantReports.loyaltyCost` · 客服数据 `supportDataApi.queryReferrals`

## -1. 开工前六问

| # | 问什么 | PO 的答复(2026-09-17) |
|---|---|---|
| 1 | **范围** | 整个第 3 项一次合入。**团队业绩档位不进本项**,与级差一起放第 8 项(1B)。今日预估佣金不做,进第 9 项 |
| 2 | **归属** | 比例**按游戏大类配,个别场馆可单独改**;入口在「推广返佣设置」页 |
| 3 | **口径** | 比例写成「**每万有效投注返 X 元**」(3B);按租户时区**按天结算**;结算后才到的退款**不追回**,只提醒运营(5A) |
| 4 | **与既有冲突** | 超出利润空间**只提示不拦**(2A);**未填利润空间的场馆照常计佣**,设置页标出未填数(1A,推翻原「不计佣」);里程碑**已发的不追回**,之后按新门槛数(6A) |
| 5 | **真金** | 有效下线门槛 X(累计充值)与 Y(累计有效投注)**不给默认值,运营必须填**(4);新规则从**运营第一次保存新比例那一刻**起算,之前不计佣(7A) |
| 6 | **存量** | 旧比例不换算、旧待领佣金照领(已定);后台保留**旧规则明细只读页签**、累计总额新旧相加;设置页横幅 + 玩家页一行说明,**不群发站内信**(8A甲);玩家页每天一行、点开看各大类(9A) |

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| 返水日结 `rebateAccrual.aggregateDailyVenueBuckets` | **扩展(抽共用内核)** | 把「按玩家×场馆汇总当天净有效投注」抽成共用内核,入参加「哪些游戏进桶」的过滤器和可选的窗口起点。返水传自己的过滤(不在排除名单 + 已定价的日结场馆),推广传自己的过滤(不在排除名单 + 归得到场馆)。**返水那一路的查询与结果逐位不变** |
| 返水日结调度 `settleDailyRebateAll`(每小时、补 3 天、按租户时区) | 复用做法 | 新任务 `referral-daily` 照同一骨架;日期函数 `rebateDateKey` / `rebatePrevDateKey` / `rebateDayWindowUtc` 直接复用 |
| 有效投注系数 `effectiveTurnoverOf` + 返水排除名单 `isRebateExcluded` | 复用 | 推广的有效投注与返水**同一个口径**,不另建系数与排除名单 |
| 场馆归属 `venueOfGame` · `RebateVenue.categoryKey` | 复用 | 每个场馆恰属一个大类(schema 必填),比例查找 = 场馆单独值 ?? 所属大类值 |
| 待领佣金账户 `REFERRAL` + `accrueClaimable` / `claimReferral` / `getReferralOwed` | 复用 | 钱仍进推广人的待领佣金,领取流程、门槛、欠款抵扣不变 |
| 预算范围 `mech:referral` | 复用 | 日结入账照旧走它 |
| 封顶 `referralLifetimeCapCents` / `referralDailyCapCents` | 复用 | 改在日结时生效;终身已拿 = 旧逐局行 + 新按天行 |
| 活动加成 `activeBoostsForUsers` / `boostedRateBps` / `consumeBoostInTx`(类型 `referral`) | 复用 | 日结时按推广人取加成、按「加成价 − 原价」核销,与返水同形 |
| 场馆利润空间 `venueMarginSpec.rebateOverMargin` | **扩展** | 判定加一个入参「推广各级合计最高」,返水规则页与推广设置页**调同一个函数**(见 §3.6) |
| 冲正 `reverseRoundEffects` | 扩展 | 旧逐局佣金那一样保留(只作用于切换前的旧行);新增「这局那天的佣金已结」留痕(`ReferralReversal` 加原注归属日 `dateKey`),与返水 `lateAfterDailySettle` 同一通道 |
| 里程碑 `effectiveInviteCount` / `applyReferralMilestones` / `sweepReferralMilestones` | 扩展 | 有效邀请改为「累计充值 ≥ X 且累计有效投注 ≥ Y」;日结完顺手对受影响的一级推广人跑一次 |
| 失败信号 `cronDegraded.DEGRADED_OF` / `cronDegradedOwner` / `jobAreas` / `crossTenantSweeps` | 复用 | 新任务照 `rebate-daily` 登记 |
| 按场馆记价清单 `venueKeyedConfig.VENUE_KEYED_BLOCKS` | 扩展 | 加 `['loyalty','referralRateByVenue']`,删场馆时一起清 |
| 删分类计划 `categoryDeletePlanSpec` | 扩展 | 删大类时清 `loyalty.referralRateByCategory[该大类]` |
| 旧逐局计提 `accrueReferralCommission*` / `reaccrue…` / 订阅者 `referral-commission` / `planReferralChain` | **冲突 → 删除** | 本项目「不建双轨」;切换当天起只剩新规则 |
| 缺局补计 `lossAccrual` | 保留,改注释 | 它发出的 `round.settled` 还喂着 `promo-executor` 与缺局监控,不能随返佣删;只改掉「主要为返佣」的注释 |

## 1. 背景与问题
现行返佣按「下线每一局的正净亏 × 比例」计,ADR-52 已判不可用:只数输局、不数赢局,推广人拿到的钱可以超过平台真实赚到的钱。亚洲盘通行做法是按下线**有效投注**给固定比例,比例远低于庄家优势,平台稳赚且推广人好理解。

## 2. 目标与非目标
- **目标**
  1. 佣金 = 下线当天净有效投注 × 该场馆该级的每万返比例,按租户时区次日结算进待领佣金。
  2. 运营按游戏大类配 1~3 级比例,个别场馆可单独改;比例超出利润空间时看得到提示。
  3. 有效下线门槛由运营填:累计充值 X 决定下线能不能给上级产生佣金,也决定里程碑;累计有效投注 Y 只用于里程碑数人。
  4. 结算失败在服务状况页亮黄灯;没发的原因(未达门槛、推广人停用、没配比例、封顶)在明细里逐行看得到。
  5. 上线即停掉旧逐局计佣;旧待领佣金照领,旧明细后台只读保留。
- **非目标(本项不做)**
  - 团队业绩档位、级差、团队报表(第 8 项)
  - 今日预估佣金(第 9 项)
  - 对冲刷佣识别与冻结(第 4 项)
  - 结算后到达的退款追回(5A 定不追)
  - 旧比例换算、旧明细迁移到新表
  - 专业代理(第 10 项)

## 3. 功能与规则

### 3.1 配置项(长在 `tenant.config.loyalty`,推广返佣设置页编辑)

| 键 | 含义 | 取值 | 谁写 |
|---|---|---|---|
| `referralRateLevels` | 发几级 | 1 / 2 / 3 | 运营,**必填**(页面默认选 1;改级数时页面自动把每行补齐或截短到新级数) |
| `referralRateByCategory` | `{ 大类 key: [一级, 二级, 三级] }` | 每项 = 每 $10,000 有效投注返多少**分**(返 $50 存 5000),0~1,000,000,整数 | 运营 |
| `referralRateByVenue` | `{ 场馆 key: [一级, 二级, 三级] }`,有这一行就**整行**盖过大类值 | 同上 | 运营 |
| `referralMinDepositCents` | X:下线累计到账充值 ≥ X 才算有效(0 = 不设门槛) | 0~1e11 | 运营,**必填** |
| `referralMinTurnoverCents` | Y:里程碑数人时,下线累计有效投注 ≥ Y 才算(0 = 不设) | 0~1e11 | 运营,**必填** |
| `referralTurnoverSince` | 新规则起算时刻(ISO) | 服务端写 | **只由服务端在首次成功保存时写入,之后不再改**;请求体里带它一律忽略 |

- **比例查找**:场馆 V、第 L 级 → `referralRateByVenue[V][L-1]`,没有这一行则 `referralRateByCategory[V 的大类][L-1]`,都没有记 0。L > `referralRateLevels` 一律 0。
- **保存校验(DomainError,错误信息点名字段)**。只在本次请求带了五个新键中任一个时触发,按**合并后的** loyalty 判 —— loyalty 块是按键合并的,VIP 等其它页面保存 loyalty 时不带这些键,不许被这道校验拒掉
  - X、Y 任一未填 → 拒绝:「请先填写有效下线门槛:累计充值 / 累计有效投注(可填 0 表示不设门槛)」。
  - 任一数组长度 ≠ `referralRateLevels` → 拒绝(防止「只填了两级、第三级静默为 0」)。
  - 同一场馆 / 同一大类各级之和 > 1,000,000(即 100%)→ 拒绝(沿用旧 zod 的同一道闸)。
  - 大类 key / 场馆 key 不存在于本租户 → 丢弃并写一条审计(照第 2 项 `dropped_auto` 的做法)。
- **起算(7A)**:本次请求带了新键、保存成功、合并后级数与 X/Y 已填、且至少一个比例 > 0、且 `referralTurnoverSince` 为空 → 在同一次行锁写入里把它设为当前时刻,写审计 `tenant.referral_turnover.started`。
- **删除的旧键**:`referralLevels` / `referralCommissionBps` / `referralRequireDeposit` 从表单、zod、读取函数里删除(库里存量值留着不读;登记进 `retiredMechanisms.ts`,中文名「按净亏计佣」「要求下线已充值」)。`referralRequireDeposit` 的作用由 X 接替。

### 3.2 按天结算(新定时任务 `referral-daily`)
- **调度**:每小时一次;逐租户;租户 `referralEnabled` 关或 `referralTurnoverSince` 为空 → 跳过。结算日 = 租户时区的昨天,往前补 3 天;**整天都早于起算时刻的日期不结**;起算当天的窗口从起算时刻开始(旧代码上线即删,起算前的下注不计佣)。
  > 勘误指针(2026-09-17):本条被 `docs/prd/2026-09-17-switch-off-no-backfill.md` 推翻 —— 开关关着的时段切掉不结(按关闭记录,不只看跑的那一刻),往前补的是 3 个开关开着的日子。
- **币种**:与返水日结同口径 —— 注额已按记账币种 `ACCOUNT_CURRENCY`(`money.ts`,当前 USD)最小单位落库,汇总不分币种,入账、行、封顶都记在这一币种上;币种仍写进行的唯一约束与账本幂等键,接第二种记账币种时不必改键。
- **汇总**:调共用内核拿「玩家 × 场馆」当天净有效投注(下注 − 结算前已到的退款,退款按原注那天归日,负数夹 0)。进桶的游戏:不在返水排除名单、归得到场馆。**不看返水是否定价**。这两类不进桶的游戏不产生明细行,所以原因要在设置页上看得到:页面顶部提示「返水排除名单里的 N 款游戏不计推广佣金」「N 款游戏没归属任何场馆,不计返水也不计推广佣金」(未归属数复用场馆页现有口径,不另算);返水规则页排除名单旁同步加一句「排除的游戏同时不计推广佣金」。
- **逐个下线(有一级上级的玩家)**:
  1. **有效判定**:该下线 `DepositOrder` 中 `status = CREDITED` 且 `creditedAt` < 当天结束的 `creditedUsdCents` 合计 ≥ X。按「当天结束」取数,保证同一天重跑结论不变。人工调额不算充值。
  2. **沿推荐链往上**最多 `referralRateLevels` 级(遇环停止,沿用现有 `seen` 守卫)。推荐关系按**结算那一刻**的 `referredById` 取(转线 / 补绑是第 5 项,届时再定历史归属)。
  3. 对每个(推广人, 该下线, 场馆, 级)生成一行:有效投注、比例、原价佣金 = ⌊有效投注 × 比例 / 1,000,000⌋。
  4. **记 0 并写原因**(行照写,金额 0):`not_effective`(下线未达 X)· `referrer_inactive`(推广人非 ACTIVE)· `no_rate`(比例 0)· `capped`(被封顶截到 0)。一级行**无论金额是否为 0 都写**——它是里程碑 Y 的累计来源。
- **逐个推广人 × 结算日一个事务**:
  1. `pg_advisory_xact_lock(hashtextextended('refday:{tenant}:{referrer}:{dateKey}',0))`;锁内查该推广人该日已有行 → 有就整笔跳过。
  2. 取该推广人的活动加成(类型 `referral`),算加成价(`boostedRateBps` 同一公式,按每万返单位)。
  3. 封顶:加 `refcap:` 锁,日封顶按该结算日、终身封顶按「旧 `ReferralEarning` 合计 + 新表合计」;按(级, 下线 id, 场馆 key)排序依次扣剩余额度,原价与加成价各算一遍。
  4. 加成核销:`wantExtra = 加成价合计 − 原价合计` → `consumeBoostInTx`,实得额外 `taken`;按各行加成差额比例分摊,余数给金额最大的那一行(纯函数,有单测)。
  5. 合计 > 0 → `accrueClaimable`(账户 `REFERRAL`,原因 `referral_commission`,币种 `ACCOUNT_CURRENCY`,幂等键 `keys.referralDaily(referrerId, dateKey, currency)`,预算 `mech:referral`,reference = dateKey,journalMeta `{ dateKey }`)。未入账(`granted:false`)→ 抛出回滚整笔、计一次 `itemErrors`,下个小时重试。
  6. `createMany` 写全部行(含 0 金额行)。
- **结算后顺手**:对本轮写过一级行的推广人跑 `applyReferralMilestones`(失败只记 `itemErrors`,不回滚佣金)。

### 3.3 退款与冲正
- **结算前到的退款**:汇总时已扣,不需额外动作。
- **结算后才到的退款(5A)**:不追回。`ReferralReversal` 加必填 `dateKey`(原注归属日,租户时区)—— 现有结构只有逐局锚,而返水那边的 `dateKey` 在返水跳过时(`elitehubz/wallet.ts:1483`、`lottery.ts:1242` 按条件 skip)拿不到,不能借用。五个调用点(`cryptogame/wallet.ts` · `elitehubz/wallet.ts` · `cryptogameRecon.ts` · `pendingRounds.ts` · `lottery.ts`)各自传入,取法与各自算返水 `dateKey` 的那一行相同。`reverseRoundEffects` 里判「这位玩家在该 `dateKey` 已有他作为下线的新按天行」→ 计入 `ReversalOutcome` 新计数 `referralLateAfterDailySettle`。现有 `reversal.anomaly` 载荷是 `.strict()` 且只有三项计数,所以同批:载荷加字段 `referralLateAfterDailySettle`(按事件登记表规矩提版本号)· `noteReversalAnomaly` 的「全为 0 不写」条件把它算进去 · `providerRoundGap` 读取与 `providerRoundGapSpec` 汇总指标加这一项 · 冲正异常面板多一行「推广佣金已结后到的退款」。与返水 `rebateLateAfterDailySettle` 同一通道、各记各的数。
- **上线时旧订阅者留下的待投递行**:`referral-commission` 从注册表删除后,上线前已排队、还没投递的 `EventDispatch` 行会被投递器判「订阅者未注册」反复重试直至 `failed`,服务状况页的失败计数常亮、真故障被埋。处理:新增一次性运维动作(登记进 `oneTimeOpsSpec.ONE_TIME_OPS`,探针 = 该订阅者仍有 pending/processing/failed 行;脚本 `scripts/retire-referral-commission-dispatch.ts` 把这些行标 `done` 并在 `lastError` 写「旧逐局返佣已停用(PRD 2026-09-17-referral-turnover-commission)」);写进 `handover-deployment.md`。这些局都在起算之前,按 7A 本来就不计佣,标完不丢钱。
- **旧逐局佣金那一样保留**:只对 `ReferralEarning` 里切换前的旧行生效(切换后不再产生旧行,这一支自然停用)。收敛条件:旧行所在局都已超过供应商回滚窗口后,可按守卫退休条款 ① 删除——本项不做。

### 3.4 有效下线与里程碑(6A)
- **有效邀请人数** = 该推广人一级下线中,「累计到账充值 ≥ X」且「新按天表一级行有效投注合计 ≥ Y」的人数。Y 只从新规则起算累计。
- `referralTurnoverSince` 为空时不发里程碑(规则调整中)。
- 已发的里程碑奖励不追回;唯一约束 `[tenantId, userId, threshold]` 保证同一档不重发。
- 触发点:`deposit.credited`(现有)+ 按天结算后(§3.2)+ 每日补发扫描(现有)。

### 3.5 活动加成
- 结算时取加成、结算时核销(§3.2 第 2、4 步)。玩家推广页展示的比例带加成标注,口径与结算同一函数。

### 3.6 利润空间提示(2A · 1A)
- `venueMarginSpec` 的超额判定加入参「推广各级合计最高每万返」:`(返水最高 + 推广合计最高) × 打码系数 > 利润空间 × 安全比例` → 超出。单位换算在纯层内按整数做,不走浮点。
  > 勘误(2026-09-17,PO 在 :3000 实机核对后定「甲」):**安全比例已删** —— 配置键 `marginSafetyBps`、接口字段、返水规则页输入框一并去掉,超额判定改为直接和利润空间比:`(返水最高档 + 推广各级合计) × 有效投注系数 > 利润空间`;红标写「返水最高 X 超过利润空间」,不再写「超过上限 Y」。理由:按「× 安全比例」判而标签说「超过利润空间」的话,70%~100% 那一段会说错;PO 选了删比例而不是改标签。存量配置里的旧键没人读,保存返水规则时顺手清掉。
- **推广设置页**:大类行显示「该大类下 K 个场馆超出」;场馆单独设置行显示红色标签「返水最高 A + 推广合计 B 超过上限 C」;页面顶部两条提示:「N 个场馆超出利润空间(名单)」「M 个场馆没填利润空间,无法判断是否超出」。**都不拦保存**。
- **返水规则页**:第 2 项已有的超额标签改为同一判定(把推广合计带进去),文案改为「返水最高 A + 推广合计 B 超过上限 C」。两页调同一个函数,不各算各的。
- 活动加成不计入提示(保存时不知道将来有什么活动),登记为接受的风险。
- 没填利润空间的场馆**照常计佣**。

### 3.7 后台
- **推广返佣设置页**(`/admin/referral-settings`,菜单与权限不变)
  - 顶部横幅(8甲):未起算时「新规则尚未开始:填好有效下线门槛与比例并保存后,从保存那一刻起按下线有效投注计佣。旧的待领佣金玩家仍可领取。」已起算后「新规则于 {租户时区时间} 起生效」。
  - 总开关、级数(1/2/3)。
  - **大类比例表**:每个本租户大类一行(内置 + 自建),列 = 大类名 · 场馆数 · 一~三级「每 $10,000 返 $X」(两位小数)· 超出提示。
  - **场馆单独设置**:列表左上角「添加场馆」(选场馆),每行 = 场馆名 · 所属大类 · 一~三级(占位显示大类值)· 超出提示 · 删除。
  - 有效下线门槛 X / Y(必填,说明「0 表示不设门槛」)、封顶、领取门槛、里程碑(原样保留)。
  - 删除旧的「多级返佣比例」与「要求下线已充值」两个控件。
- **推广返佣页**(`/admin/referrals`)
  - 「推广人汇总」:累计佣金 = 旧逐局 + 新按天。
  - 「佣金明细」(新表):日期 · 推广人 · 下线 · 级 · 大类 / 场馆 · 有效投注 · 每万返 · 佣金 · 未计原因。服务端分页,筛选:日期范围、推广人、只看 0 金额。
  - 「旧规则明细」(只读,原逐局明细表原样):页签名带「旧规则」,页头一句说明「2026-09 之前按净亏逐局计佣的记录,仅供查询」。
    > 勘误(2026-09-17,PO 实机核对查出):「2026-09 之前」写死了日期,而新旧分界是各租户首次合格保存的时刻 —— 页面改为「新规则生效前」(汇总说明同改)。另:返佣设置一个比例都没填就保存时,提示不再说「从现在起计佣」,改说「新规则尚未开始」(与服务端起算条件同一个 `anyRate`)。守卫 ⑯⑰。
  - 「返佣漏斗」:已产生佣金人数 / 累计佣金 = 旧 + 新(新表只数金额 > 0)。
- **服务状况页**:`referral-daily` 一行;「推广返佣按整局净亏计提」文案改为「推广返佣按下线每日有效投注结算」。
- **报表 忠诚度成本**:推广计提 = 旧逐局合计 + 新按天合计;「加权返佣率」改为「平均每万返」,只按新表算(佣金 / 有效投注),旧部分不进比率,列头注明。
- **客服 AI 数据接口** `queryReferrals`:按级汇总改读新表 + 旧表相加。

### 3.8 玩家推广页(`/referral`)
- 规则说明:「好友每天的有效投注 × 每万返比例,次日结算到待领佣金」;列出各大类一~N 级「每 $10,000 有效投注返 $X」(金额走 `formatUsdCents`);有场馆单独比例时折叠列出「以下场馆比例不同」。有活动加成时标「活动加成中」。
- 未起算时一行说明「推广佣金规则调整中,旧的待领佣金可照常领取」,比例表不显示。
- **佣金明细**:每天一行(日期 · 当日佣金),点开看各大类的佣金;只列金额 > 0 的天;翻页走现有列表接口加 `kind=daily`。原「逐局返佣明细」列表从玩家页移除;累计佣金仍含旧的。
- 待领 / 欠款 / 领取 / 里程碑 / 已邀请用户列表:不变。里程碑说明里的「有效邀请」改为「累计充值与累计有效投注都达到门槛的好友」(不写具体数)。

### 3.9 知识库
- `docs/knowledge-base-player.md` §13.2「佣金怎么算」整段改写为按有效投注、次日结算、按大类比例;客服问答「佣金按下线净亏产生」与术语表「净亏损…推广佣金都按它算」两处改掉。遵守顶部约定,不写具体数值。

### 必填四格
- **幂等**:同一推广人同一天结第二次是**错误**的 → 锚 = 锁内「该推广人该日已有行则跳过」+ 表唯一约束 `(tenantId, referrerId, refereeId, dateKey, venueKey, level, currency)` + 账本幂等键 `referralDaily(referrerId, dateKey, currency)`。领取仍是**合法重复**,沿用 `repeatable`,不改。
- **运营入口**:比例、级数、X/Y、封顶都在推广返佣设置页;明细与未计原因在推广返佣页;任务状态在服务状况页。
- **失败信号**:① 结算失败 → `referral-daily` 的 `tenantErrors` / `itemErrors` → 服务状况页黄灯;② 不发钱的每一种原因都在明细行上(`zeroReason`),运营筛「只看 0 金额」看得到;③ 未起算 → 设置页横幅 + 玩家页说明;④ 结算后到的退款 → 冲正异常面板;⑤ 超出利润空间 / 未填利润空间 → 设置页与返水页提示。
- **消费方**:`referralRateLevels` / `ByCategory` / `ByVenue` → 结算内核 + 玩家页比例表 + 两页超额提示;X → 结算有效判定 + 里程碑;Y → 里程碑;`referralTurnoverSince` → 调度跳过判定 + 起算日窗口 + 横幅 + 玩家页状态 + 里程碑开关。

## 4. 验收标准
- [ ] 未起算的租户:结算任务不写任何行;玩家页显示「规则调整中」;旧待领佣金可领。
- [ ] 保存:X 或 Y 为空被拒且点名;数组长度与级数不符被拒;各级和 > 100% 被拒;首次合格保存写入起算时刻与审计,再次保存不改它;请求体伪造起算时刻被忽略。
- [ ] 结算:一下线当天在两个大类各打一笔,一个场馆有单独比例 → 每行比例取值正确、金额向下取整、合计入待领佣金一笔。
- [ ] 起算当天:起算时刻之前的下注不计。
- [ ] 只保存 VIP 等级(请求不带推广新键)时,未填 X/Y 的租户不被拒;请求带了新键但缺级数 / X / Y 时被拒。
- [ ] 返水排除名单里的游戏、未归属场馆的游戏不计佣,设置页两条提示的数与实际一致。
- [ ] 冲正时返水被跳过的路径(无返水计提锚)上,结算后到的退款仍计入「推广佣金已结后到的退款」。
- [ ] 上线后跑一次性动作:旧订阅者待投递行归零,服务状况页失败计数不再增长。
- [ ] 结算前的部分退款按原注那天扣减;结算后到的退款不改金额、冲正异常面板「推广佣金已结后到的退款」计数 +1。
- [ ] 下线累计充值 < X → 各级行金额 0、原因 `not_effective`;推广人停用 → 该级 0、`referrer_inactive`,再上一级照常。
- [ ] 同一推广人同一天:重跑、并发两个任务,只入账一次、行不重复;入账币种为 `ACCOUNT_CURRENCY`。
- [ ] 日封顶 / 终身封顶(终身含旧逐局行)截断顺序符合 §3.2,被截到 0 的行原因 `capped`。
- [ ] 活动加成:加成额度够 / 不够 / 为 0 三种,入账 = 原价 + 实扣额外,各行分摊之和等于入账额。
- [ ] 里程碑:累计充值 ≥ X 且一级行有效投注合计 ≥ Y 才计人;已发档位不重发、不追回。
- [ ] 超额提示:推广设置页与返水规则页对同一场馆给出同一结论;未填利润空间的场馆计佣照常、提示「未填」。
- [ ] 删场馆 / 删大类后对应的单独比例 / 大类比例被清掉。
- [ ] 结算失败(注入异常)→ 服务状况页该任务黄灯,文案点名租户失败 / 单项失败数。
- [ ] 后台三个页签与漏斗、报表、客服接口的累计数 = 旧 + 新。
- [ ] 隔离:所有新查询带租户;A 租户的配置 / 行不影响 B 租户。
- [ ] 资金:每笔入账借贷相抵,走 `REFERRAL` 账户;无浮点参与金额。
- [ ] 权限:设置页保存沿用原权限,无权限的操作员保存被拒。
- [ ] 实机:设置页(横幅、两张表、提示)、推广返佣页四个页签、返水规则页新文案、玩家推广页(规则调整中 / 已起算两态、按天明细展开)各看一遍,零 console 报错。

## 4.5 新增机制清单

| 机制 | 服务产品还是开发过程 | 目标产品里谁用 | 不做会怎样 |
|---|---|---|---|
| 表 `ReferralDailyEarning` | 产品 | 运营看明细与未计原因;玩家看按天佣金;里程碑累计 Y | 按天结算无幂等锚、无明细 |
| 配置 `referralRateLevels` / `ByCategory` / `ByVenue` | 产品 | 租户运营配比例 | 无法按大类 / 场馆给比例(PO 定) |
| 配置 `referralMinDepositCents` / `referralMinTurnoverCents` | 产品 | 租户运营定有效下线 | PO 定不给默认、必须可配 |
| `referralTurnoverSince` | 产品(切换时刻即产品规则 7A) | 调度、玩家页状态、横幅读它;三问:存量 = 每个租户 1 个值 · 谁开 = 运营首次保存时服务端自动写 · 何时 = 首次合格保存 | 起算前后无法区分,起算当天会把保存前的下注算进去 |
| 行字段 `zeroReason` | 产品 | 运营排查「为什么这个下线没给佣金」 | 0 金额行看起来像漏发,只能查代码 |
| 定时任务 `referral-daily` | 产品 | 发佣金本身 | 不发钱 |
| 一次性动作「清旧返佣订阅者待投递行」 | 开发过程 | 三问:存量 = 上线时 `referral-commission` 尚未投递的行(全平台一张表)· 谁开 = 运维照交接文档跑脚本,服务状况页探针提醒 · 何时 = 上线后立即,跑完探针归零 | 失败计数常亮,真投递故障被埋 |
| 冲正异常计数 `referralLateAfterDailySettle`(`reversal.anomaly` 载荷新字段) | 产品 | 运营知道有已结佣金的局被退款 | 结算后的退款无任何信号 |

## 5. 影响模块 / 改动点
- [ ] **数据模型** `prisma/schema.prisma`:新增 `ReferralDailyEarning`(id · tenantId · referrerId · refereeId · dateKey String · venueKey String · venueName String(快照)· categoryKey String · level Int · currency · turnoverCents BigInt · ratePerWanCents Int · baseCents BigInt · amountCents BigInt · zeroReason String? · createdAt;`@@unique([tenantId, referrerId, refereeId, dateKey, venueKey, level, currency])`;`@@index([tenantId, dateKey])` · `@@index([tenantId, referrerId, dateKey])` · `@@index([tenantId, refereeId, level])`)→ generate + **betting 与 betting_test 双库 db push**(纯新增表)
- [ ] **服务**
  - `rebateAccrual.ts`:抽共用内核 `aggregateDailyTurnoverByVenue(tenant, tz, window, { include, userId? })`,`aggregateDailyVenueBuckets` 改为调它;窗口起点可选
  - 新 `referralDailySpec.ts`(纯层,无 server-only):比例查找、行生成与 0 原因、封顶截断顺序、加成分摊、有效判定口径、每万返与 bps 换算
  - 新 `referralDaily.ts`:`settleReferralDailyAll` / 单租户单日结算 / 结算后里程碑
  - `referralConfig.ts`:新增六个读取函数;删 `referralCommissionBps` / `referralLevelsBps` / `referralRequireDeposit`;`referralConfigured` / `referralProgramState` 改按新配置与起算时刻判
  - `referrals.ts`:删 `accrueReferralCommission*` / `reaccrue…`;`effectiveInviteCount` 改口径;`referralLifetimeFor` / 汇总 / 漏斗改为旧 + 新;`reverseReferralForRound` 保留
  - `referralChain.ts`:删 `planReferralChain` / `referralRateBps`,保留仍被用的部分(实现时 grep 消费方)
  - `promoSubscribers.ts`:删订阅者 `referral-commission`
  - `roundReversal.ts`:加结算后留痕
  - `rewards.ts`:`keys.referralDaily(referrerId, dateKey, currency)`
  - `oneTimeOpsSpec.ts` / `oneTimeOps.ts` + 新脚本 `scripts/retire-referral-commission-dispatch.ts`(§3.3);`test/oneTimeOps*` 登记表钉子与 `scripts/e2e-one-time-ops.ts`「跑完探针归零」加这一条
  - `roundReversal.ts` 的 `ReferralReversal` 加 `dateKey`,五个调用点同批传入
  - `eventTypes.ts`(`reversal.anomaly` 载荷加字段、提版本)· `analyticsEvents.ts`(`roundReversalAnomaly` 入参)· `providerRoundGap.ts` / `providerRoundGapSpec.ts`(读取、汇总、面板指标)
  - `venueMarginSpec.ts`:超额判定加推广合计入参
  - `venueKeyedConfig.ts`:加 `['loyalty','referralRateByVenue']`
  - `categoryDeletePlanSpec.ts` 与执行方:删大类时清 `referralRateByCategory[key]`
  - `scheduler.ts` / `cronDegraded.ts` / `cronDegradedOwner.ts` / `jobAreas.ts` / `crossTenantSweeps.ts`:登记 `referral-daily`
  - `lossAccrual.ts` / `lossAccrualSpec.ts`:只改注释
  - `retiredMechanisms.ts`:登记旧口径名
  - `tenantReports.ts`(loyaltyCost)· `supportDataApi.ts`(queryReferrals)· `referralPlayerLists.ts`(按天明细)· `ledger.ts` 流水文案(按天佣金带日期)
- [ ] **接口**
  - `api/admin/tenant`:zod 加五键(`referralTurnoverSince` 不进 zod,服务端写)、删三键;保存校验与起算写入;大类 / 场馆 key 丢弃审计
  - `api/account/referrals` 与 `/list`:加 `ruleState`、`ratesByCategory`、`venueOverrides`、按天明细 `kind=daily`;删 `commissionRatePct` / `levelsPct` 与逐局明细
  - 后台推广返佣列表接口:新明细分页 + 旧明细页签
  - `api/account/profile/route.ts`:仍在读要删的 `referralCommissionBps`,改读新配置(或删掉该字段,实现时看玩家端消费方)
- [ ] **后台 UI**:`admin/referral-settings`(`ReferralSettingsForm.tsx` 重写比例区)· `admin/referrals`(`ReferralsClient.tsx` 四页签)· `admin/rebate-rules/page.tsx` + `RebateRulesClient.tsx`(页面多读推广比例并传给提示;超额文案;排除名单旁说明)· `admin/referral-settings/page.tsx`(读本租户大类、场馆、`venueMarginFacts`、返水配置,传给表单)· `admin/services/ServicesClient.tsx`(文案)
- [ ] **玩家 UI**:`(member)/referral/ReferralClient.tsx` 与 `page.tsx`
- [ ] **权限 / 导航**:无变化(页面沿用现有菜单与权限)
- [ ] **连带**:`test/categoryDeletePlanSpec.test.ts` 按场馆记价清单钉子改为七块;租户配置 zod 键钉子;`test/regressionCoverage.test.ts` 新 E2E 接入聚合器;`test/referralGuards.test.ts` / `test/referralChain.test.ts` / `test/referralProgram.test.ts` 里引用旧键与旧计提的断言按新规则改写(逐条写明原来守什么、现在由谁接住);删旧订阅者后 `test/subscriberAnchors.test.ts` 与 `providerRoundSettledSingleSource` 相关断言按新现实改(不许为变绿改判定,只按「订阅者已删」这一事实改清单)
- [ ] **文档**:`product-architecture.md`(推广返佣状态)· `flows.md`(推广计提链路与账本效果)· `data-model.md` · `modules.md`(docs:sync)· `features.gen.py` → `features.xlsx` · `knowledge-base-player.md` · `handover-deployment.md`(新定时任务)· `CHANGELOG.md` · `roadmap.md` 第 3、8、9 项 · `decisions.md` ADR-52 勘误行 · 推翻清单里各文件的勘误指针

## 6. 数据 / 隐私 / 合规
- 玩家页不展示单个下线的贡献(9A 未选 C);后台明细展示下线账号,沿用现有后台脱敏规则。
- 无新增敏感数据与密钥。

## 7. 风险与回滚
- **资金**:结算写行与入账同一事务;幂等三层(锁内查行、唯一约束、账本键)。最大风险是比例配错多发——靠超额提示与明细可见兜底,不拦(PO 2A)。
- **性能**:每小时逐租户对昨天及前三天做全租户汇总,与返水日结同量级;已结的推广人-日在锁内直接跳过。按「先量再改」执行,不预先优化。
- **回滚**:新表纯新增可保留;代码回滚会让旧逐局计提复活,而切换期间的下注已按新规则结过——**不做代码回滚**,出问题关 `referralEnabled` 止血再修。
  > 勘误指针(2026-09-17):本条被 `docs/prd/2026-09-17-switch-off-no-backfill.md` 推翻 —— 改前关 `referralEnabled` 并不能止血(3 天内重新打开会把关闭期间补结,关卡验收 R-1);该 PRD 之后才成立。

## 8. 测试要点
- **单测**(`referralDailySpec`):比例查找四种组合 · 级数外为 0 · 取整 · 四种 0 原因 · 封顶排序截断(日 / 终身 / 两者同时)· 加成分摊之和守恒 · 每万返 ↔ bps 换算 · 超额判定含推广合计 · 保存校验点名。
- **接线守卫**:结算调共用内核且传推广过滤器;返水调用点的查询条件与改前逐字一致(在同一夹具上比对改前改后结果);`referralTurnoverSince` 不进 zod;两页超额提示调同一函数;`referral-daily` 已登记降级判据与负责人;玩家页不再出现「逐局」明细。
- **E2E**(`betting_test`,新 `scripts/e2e-referral-daily.ts` 接入聚合器):三级链 + 两大类 + 一个场馆单独比例 + 部分退款 + 结算后退款 + 未达 X 的下线 + 停用推广人 + 日封顶 + 活动加成 + 重跑与并发两路 + 里程碑 X/Y + 未起算租户 + 起算当天窗口 + 注入失败黄灯。
- **改造原 E2E**:`e2e-loss-accrual` / `e2e-rewards` / `e2e-rewards-concurrency` / `e2e-elitehubz` / `e2e-promo-wiring` / `e2e-support-types` / `e2e-round-reversal` / `e2e-settle-batch` 里依赖逐局计佣的断言,按新规则改写或删除(逐条在 CHANGELOG 写明原断言守的是什么、现在由哪条接住)。
- 每条新守卫当场证伪。

## 9. 定稿前自查
- [x] 正确性/资损:重跑、并发、部分失败(整笔回滚)、预算未入账、加成额度并发(`consumeBoostInTx` 锁内复检)已走通。
- [x] 与既有重叠:汇总、系数、排除名单、归属、账户、封顶、加成、失败信号全部复用;只新增「按天行」这一张表。
- [x] 连带:§5 已对照真实文件列出(函数名以 `grep` 为准)。
- [x] 边界/隔离:X/Y 为 0、级数 1、未填利润空间、删场馆 / 删大类、跨租户。

## 10. 接受的风险

| 提出的问题 | 为什么不解决 | 什么条件下回来处理 |
|---|---|---|
| 总开关关掉超过 3 天再打开,关闭期间超出补结窗口的日子不再结 | 关开关本来就是止血手段,补 3 天与返水一致 | 运营反馈需要补发时,做一次性补结脚本 |
| 某天结完之后才落库的下注(供应商迟到的注单)不再计佣 | 与返水日结同一取舍;补结会让「已结」失去意义 | 实测迟到注单占比明显时,改为「补差额」 |
| 结算后到达的退款不追回 | PO 5A;三方退款不受玩家控制 | 第 4 项上线后若发现被用于刷佣 |
| 活动加成不进超额提示 | 保存比例时不知道未来活动 | 活动配置页加提示时一并做 |
| 里程碑 Y 只从新规则起算累计 | 旧期间没有按有效投注的累计数据 | 不回来 |
| 玩家页不再显示旧逐局明细 | 两种明细并列会让玩家对不上口径;累计总额仍含旧的 | 客诉出现时,在玩家页加「历史记录」折叠 |
| 0 金额行会让表变大(每个下线 × 玩过的场馆 × 级数 / 天) | 未计原因可见是 PO 定的失败信号要求 | 实测行数成为瓶颈时,把 2、3 级 0 金额行改为不落库 |
| `risk.ts` / `lotteryHedge.ts` 里对冲刷佣说明仍写「净亏」 | 属于第 4 项的判定改造 | 第 4 项 |
| 按天汇总不分币种(只记 `ACCOUNT_CURRENCY`) | 与返水日结同口径;平台当前单一记账币种 | 接第二种记账币种时,汇总内核按币种分组(键已带币种,不必改键) |
| `noteReversalAnomaly` 写入失败被吞掉(现有行为) | 留痕尽力而为,不能反过来影响已落定的冲正;返水那一项同样如此 | 冲正留痕改为可重试时一并处理 |
| 缺局补计 `lossAccrual` 失去最主要的消费方 | 仍有 `promo-executor` 与缺局监控在用 | 第 4 项之后复核是否还值得保留 |

> 勘误指针(2026-09-17):本条被 `docs/prd/2026-09-17-switch-off-no-backfill.md` 推翻 —— 上表「总开关关掉超过 3 天再打开…不再结」一行由那份 §10「关闭超过 62 天」取代:关闭期间的投注一律不结,关之前开着的日子最远往回找 62 天。
