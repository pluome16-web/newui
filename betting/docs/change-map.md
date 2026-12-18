# 改动地图(加需求要动哪几层)

目的:接到新需求时,照着走一遍,**别漏层、别改错**。先用 `modules.md` 定位模块,再用本表逐层落地,最后按"连带项"自检。

---

## 一个典型功能的标准配方(垂直切片)
按顺序,缺一层功能就不完整:

| # | 层 | 文件/位置 | 说明 |
|---|---|---|---|
| 1 | 数据模型 | `prisma/schema.prisma` | 加模型/字段/枚举;**改完 →** `npx prisma generate` |
| 2 | 迁移 | betting **和** betting_test | `npx prisma db push`(两个库都要,见下"连带项") |
| 3 | 服务/业务 | `src/lib/<模块>.ts` 或 `src/games/` | 核心逻辑;资金走 `postJournal`,隔离带 `tenantId` |
| 4 | 接口 | `src/app/api/...`(玩家)/ `src/app/api/admin/...`(后台) | 玩家用 `requireUser`;后台用 `adminScope(perm,{tenantOnly})` + `writeAudit` + `jsonOk/handleError` |
| 5 | 后台 UI | `src/app/admin/<页>/page.tsx` + `*Client.tsx` | server 页做权限守卫,client 用 antd |
| 6 | 玩家 UI | `src/app/<页>/page.tsx` + `src/components/*` | Tailwind + `--au-*` 令牌(Aurora Glass);弹窗用 `ui/Modal` |
| 7 | 权限 | `src/lib/permissions.ts` | 新增 perm key + 菜单项(+ 角色模板) |
| 8 | 导航 | 玩家端:`components/aurora/CategoryBar.tsx`(顶栏品类段,长在 `TopBar` 行一内,由租户上架分类生成)/ `MobileTabBar.tsx`(移动 Tab)/ `MemberMenu.tsx#MEMBER_NAV`+`memberRoutes.ts`(个人中心,桌面菜单与移动列表两端同源)/ `promoRoutes.ts#PROMO_TABS`+`PromoNav.tsx`(优惠中心,桌面竖栏与移动横排两端同源,2026-09-11)(**不占标签位的子页登记 `PROMO_SUBPAGES`**,2026-09-12:进 `PROMO_PATHS` 才有底部 Tab 高亮与手机顶栏隐藏;外框的标题/返回箭头走 `promoSubpageOf`,高亮走 `promoTabOf`,两条判定刻意分开);后台:AdminShell 菜单图标 | 新页面要挂入口;**按屏宽形态逐一确认,任一形态入口归零都算删入口** |
| 9 | 文档 | `docs/*` + 本批文档 | 见下"连带项";产品状态进 `product-architecture.md` |
| 10 | 验证 | `betting_test` E2E + `npm run typecheck` + `npm run build` | 资金/隔离类必须 E2E |

> 不是每个需求都动 10 层。纯后台只读报表可能只动 4-5、13;但**资金类功能几乎全动**。

---

## "改了 X,必须连带改 Y"(最易漏)

| 改了 | 必须连带 |
|---|---|
| `prisma/schema.prisma` | ① `npx prisma generate` ② **betting + betting_test 两个库都 `db push`**(漏一个 → 线上或测试报表不存在)③ `docs/data-model.md` |
| 新增枚举值(如 DepositScope) | 后台/接口的 zod `z.enum([...])` 要同步加;前端 Select 选项要加 |
| 新增权限 perm key | `PERMISSIONS` 目录 + 对应 `*_MENUS` 菜单 + 角色模板;**已存在的角色行不会自动获得新权限**(超级管理员锁定角色会动态拥有,见 isolation rule) |
| 新增后台页面路由 | `permissions.ts` 菜单项(平台页挂 `PLATFORM_MENUS` 且地址在 `/platform/*`,租户页挂 `TENANT_MENUS` 且在 `/admin/*`)+ `AdminShell.tsx` 的 `ICONS` 图标(**按去掉侧前缀的页名做键**,两侧共用一个)+ 页面自己的 `pageGuard(key, { side })`(2026-08-13 起判据是目录结构,`TENANT_ONLY_PATHS` 已退役) |
| 新增玩家页面 | **先过这张「会红的连带」清单**(2026-09-12 补:返水明细独立页那一单被这几条逐个红过,而它们当时只有一部分写在这里 —— 每一条都是"漏了不报错、只有守卫会说话"):① **埋点白名单** `src/lib/trackPaths.ts#TRACK_PATHS`(漏登记 = 那页浏览量恒为 0)· ② **地址清单守卫** `test/memberCenter.test.ts` 的 `EXPECTED_URLS` / `PROMO_URLS`(地址是对外资产,租户配的 Banner 存在库里)· ③ **玩家文案不许有字面 markdown 星号**(`test/memberCenter.test.ts`;它**刻意不豁免行尾注释**,所以代码注释里的 `**强调**` 也会红 —— 去掉即可,别去改守卫)· ④ 接口路由总数变了 → `docs:check` 会红,手抄那个分母的文档要跟着改(限流 `29/N`)· ⑤ 客户端组件误引有 IO 的层 → `test/clientBundleSafety.test.ts`(那道守卫是一次生产停机换来的)。<br>挂入口:顶栏品类段 `components/aurora/CategoryBar.tsx` / 移动 Tab `MobileTabBar.tsx` / 个人中心 `MemberMenu.tsx#MEMBER_NAV`+`memberRoutes.ts`(两端同源,注意登录态分区)/ 优惠中心 `promoRoutes.ts#PROMO_TABS`(两端同源;营销类玩家页先问是不是该进这里)(**不占标签位的子页登记 `PROMO_SUBPAGES`**,2026-09-12:进 `PROMO_PATHS` 才有底部 Tab 高亮与手机顶栏隐藏;外框的标题/返回箭头走 `promoSubpageOf`,高亮走 `promoTabOf`,两条判定刻意分开);**按屏宽形态逐一确认入口,任一形态入口归零都算删入口** |
| 新增**一种风控告警 / 提现复核原因**(`RiskFlag.type`) | **只在登记表 `src/lib/riskTypeLabels.ts` 加一行**(代码 → 中文名)。写入口的 `type` 已收窄成登记表的键(`raiseFlag` / `markWithdrawalForReview` / 直接写库处的 `riskFlagType(...)`),不加这一行**编译不过** —— 所以不会再有「页面上显示英文代码」。别在页面里另抄一份名字表(`test/riskTypeLabels.test.ts`「不许有第二份」会红);直接 `prisma.riskFlag.create` 必须写 `type: riskFlagType(...)` |
| 改余额/发奖逻辑 | 走 `postJournal`(postings 和为 0);玩家流水标签 `ledger.ts#ledgerKindLabel` 加 reason |
| **新增一个记账入口**(直接或经不导出的辅助函数调 `postJournal(` 的导出函数) | **登记 `test/fundsEntrances.ts`**:加一行并给八道闸(下注风控 · 大额中奖 · 充值风控 · 提现风控 · 单笔上限 · 原因必填 · 审批闸 · 审计同事务)各自表态 —— 必须过的写明闸长在哪一层(`needs`),不需要的写一句真理由(`none`),应该有而没有的标 `gap` 上报。**不登记 `test/fundsEntrances.test.ts` 反向守卫会点名红。** 新增一个**审批动作**(`APPROVAL_ACTION_KEYS`)同理:`scripts/e2e-approval-wiring-http.ts` 要补它「闸开 / 批准 / 闸关」三态的行为用例,否则 `test/approvalWiring.test.ts` 的覆盖清单守卫红 |
| 新增/改**租户配置驱动的规则**(风控/提现/签到/VIP) | ① `src/lib/<模块>.ts` 的读取函数(如 `riskRules`/`withdrawalConfig`,含默认值常量+兼容旧键)② `/api/admin/tenant` PUT 的 zod schema 加字段 + `cfg.<键>` 持久化 ③ 后台配置表单 ④ **无 schema 变更**(复用 `Tenant.config` JSON)⑤ `docs/data-model.md#租户配置` 表 |
| **新增一道资金闸 / 一个风控规则键**(`configAudit.ts#GATES` 的一项、`RiskRules` 的一个叶子、`TENANT_OVERRIDE_KEYS` 的一个键)(2026-09-19 T13a) | **登记放松方向与有效值取法**(放松判定 `controlWeakening.ts` 的口径,详见 `flows.md`「放松管控判定」):`GATES` 每项**必填 `dir` 与 `eff`**(不填 typecheck 红),风控叶子在 `RISK_LEAVES`(按 `RiskRules` 类型映射,漏一个 typecheck 红),三方资金闸各键在 `PROVIDER_LIMIT_DIRECTIONS`;有效值必须调**取值层**的函数(`fundsGateValues` / `withdrawalConfigSpec` / `riskRulesSpec` / `referralConfig` / `checkinConfig` / `providerLimitsSpec`),**不许在登记表里另抄默认值**;`test/controlWeakening.test.ts` 的方向表要同批加一行(期望方向写在测试里,不从登记表读)。方向拿不准就问:调高 / 调低 / 关 / 开哪个算把闸放松,是产品判断 |
| **新增一道资金闸 / 审批类 / 三方资金闸键**(接上一行)(2026-09-21 T41) | **同批给「风控策略」总览指定归属**:`riskPolicySpec.ROUTES` 补一条「路径 → 流程分组 + 去哪个配置页」(页面地址必须是租户菜单里真有的);总览的条目清单是从登记表推出来的,**不必也不许手抄名单**,但漏了归属会落进「未归类」组、`test/riskPolicySpec.test.ts` 点名红。**「关着 / 已放行」由登记方向推导**(`up` = 有效值不限 · `down` = ≤ 0 · `off` = 假 → 关着;`on` = 真 → 已放行;`any` = 只显示不判);**这项算不算风控关卡**是另一件事:营销发钱开关、费用 / 最低额类要在 `REFERENCE_ONLY` 小表登记才记参考(不判红,测试钉「键必须真在登记表里 · 不许收风控规则 / 审批 / 三方资金闸 / 保护闸」),默认按方向判、不会自动进小表;取值域特殊的项(如负余额阈值 ≤ 0、越负越松)要在 `NO_OFF_STATE` 写明,否则每个值都会被判红;有效值的**单位与 `fmt` 不一致**的项(配置存美元、取值层给分,人工入账上限是先例)要给 `GateSpec` 写 `effFmt`(2026-09-21 T45,取代原来总览里的 `EFF_DISPLAY_FMT` 绕开表;`test/configAuditFmt.test.ts` 对每个美元 / 分类闸做「原值按 `fmt` 展示 = 有效值按 `effFmt ?? fmt` 展示」不变量核对);**路径末段含 `password` / `token` 等词的布尔开关不脱敏**(`fmtValue` 只脱敏非布尔值),字符串 / 数字值仍写 `***` |
| **新增一条提现风控规则(命中转人工,不拒绝)**(2026-09-20 T52 拆单是先例) | ① **判定口径进无 IO 的纯模块**(如 `splitWithdrawalSpec.ts`:哪些状态算 / 窗口 / 阈值 / 夹值上下限)+ 喂真实数据形状的单测;② `risk.ts#evaluateWithdrawalRisk` 里加一条**只读判定**(先判后写:命中进 `hits`,标记 / 告警 / 案件 / 通知由下面统一写),**不进 `assertWithdrawalLimits`**(那是硬挡);③ **类型登记五处**:`riskTypeLabels` 的 `RISK_TYPE_LABELS` + `RISK_CASE_KIND`、`riskDetailSpec`、`RiskRules` 类型与默认值(`riskRulesSpec`,含 `resolveRiskRules` 夹值)、`configAudit.RISK_LEAVES`(**放松方向**,漏登记编译不过)+ `prisma/schema.prisma` 里 `RiskFlag.type` 行内注释(守卫 `riskFlagSchemaComment`);④ **配置面同批**:`PUT /api/admin/tenant` 的 zod 整组声明(不声明被静默剥掉,守卫 `riskRulesZod`)+ `RiskRulesForm` **本地 `interface Rules` 手抄件**同步(漏改不报错、只是不显示);⑤ `withdrawalRiskVerdict` 的 `withdrawal_rules` 中文标签点名新规则;**不新增必须到场项**(接线表不动),规则关着照样「报到并报通过」;⑥ E2E 走提现接口本体(`scripts/e2e-split-withdrawal.ts` 是样板)并登记 `test-rewards.mjs` 与 `dbScriptScopes.ts` |
| 改**待审/订单状态转换**(提现审核等) | 事务内条件 `updateMany({where:{id,status:'PENDING'}})` 抢占防并发(见 ADR-15);approve/reject 都要;防重复提交用唯一约束(`idempotencyKey`) |
| **新增一个自研游戏** | ① `src/games/defs/<code>.ts` 里 `resultSchema` 是**必填**(不写 typecheck 红)—— 字典必须 `.strict()`,且**照 `play()` 真实产出的字段写**,不是照着想当然写 ② `registry.ts` 的 `GAMES` 数组 ③ `test/betResultSchemas.test.ts` 的 `PARAMS` + `COVERAGE` 各补一行(不补的话对拍是空转,守卫会红着提醒)。落库形状 = 产出 + `win`/`multiplier`,由 `storedResultSchemaFor` 派生,**别在 def 里自己加这两个字段** |
| 改**某个游戏的结果字段**(加/删/改名) | 同批改 `resultSchema` —— 引擎落库前会强制校验,**对不上就整局抛错回滚**(研发期有意 fail-loud)。彩票逐注的字典在 `lib/betResultSchemas.ts#LOTTERY_BET_RESULT`,与引擎那道闸是两条独立路径,改彩票 emit 字段要改它 |
| 改**返水的展示面**(比例表的行 / 分组名) | ① **行来源只有一处:后台 `RebateVenue` 表里 `enabled` 的行**(2026-09-07 起;旧的 `gamePlane.rebateRowKeys` / `REBATE_LAYERS` / `planeKeysOfRow` **2026-09-08 已随 T13 删除**,`test/gameVendorLevel.test.ts` ⑩ 钉着不许回来)。装配在纯层 `rebatePlayerView.buildRebateCategories`,消费方 `vipView.ts`;**一级下零 `enabled` 行 → 该一级不出现** ② **费率不许另算一套**:一律 `rebateVenueSpec.venueRateConfig` + `rebate.rebateRateBps`,与计提侧同两个函数 ③ 明细的名字仍是 `rebateLabelSpec.rebateGroupLabel` + `rebateLabels.loadRebateNames`(`api/vip/rewards`),比例表的行名走场馆的 `name` 快照 —— 两处都要能说出同一行的同一个名字 ④ 厂商显示名的唯一落点仍是 `src/app/games/providers.ts`(别处不许写厂商字面量);引用它的 `src/lib/` 文件要在 `test/gameHall.test.ts` 的 `DISPLAY_ONLY` 登记 ⑤ 成员规则在玩家眼里的词在 `rebatePlayerView.PLAYER_RULE_TEXT`,与后台那份(`venueOverviewSpec.RULE_TEXT`)**刻意差一格**,各自写了理由 —— 改词要两处一起看 |
| **新增 / 改 `.claude/rules/*.md` 规则文件,或在玩家端 / 后台新建目录**(2026-09-21 token 优化批 1) | ① 规则文件头部要么写 `paths:`(读到匹配文件才加载),要么进 `.claude/settings.json` 的 `claudeMdExcludes`,要么登记进 `test/contextBudget.test.ts` 的 `ALWAYS_LOADED`(写理由)—— 否则每个会话与子代理启动时都整份加载;② 新建玩家端 / 后台目录要把它加进对应规则的 `paths:`,否则那个目录里的页面读不到设计规则(零报错);③ 改完用 `docs/inventory/audit-2026-09-21-token用量-统计脚本.py` 复测开场基线。守卫 `test/contextBudget.test.ts`。 |
| 改下注结算 | 同步考虑 `recordWagering`(打码)、VIP XP(`xpForBet`/`materializeVipLevel`)、实时返水计提(`accrueRealtimeRebate`,领取制)、返佣、`bet.settled` 事件;**自研 `src/games/engine.ts`、cryptogame `src/integrations/cryptogame/wallet.ts`、EliteHubz `src/integrations/elitehubz/wallet.ts`、六合彩 `src/lib/lottery.ts` 四条链路都要**(旧 `wageredPoints` 定级已退役)。**返水/返佣计提没有任何一条链路直调**(2026-09-05 核过:`accrueRealtimeRebate` 的调用点只有 `promoSubscribers.ts`;勘误 2026-09-17:返佣已改为定时任务 `referral-daily` 从注单表按天汇总,原逐局入口删除 —— 所以新增下注链路时,要确认它的注单进得了共用汇总内核 `rebateAccrual.aggregateDailyTurnover` 的三个注单源)—— 四条链路各自**在下注/派彩事务内 emit** `bet.settled`/`bet.placed`/`round.settled`/`lottery.settled`,计提由订阅者统一做。**在钱包里补一句直调 = 同一注计提两遍** |
| 新增**营业额来源表**(如 `LotteryBet`)| 必须挂进所有「按营业额聚合」的消费方,否则新品类在报表/返水/俸禄里隐形:**结算口径**(WON/LOST 按 settledAt)= 日结返水 `rebateAccrual`、亏损返现 `cashback`、VIP 俸禄 `vipRewards`、报表 `admin/reports`+`platformReports.ts#tenantHealth`(平台「租户对比」页 2026-09-15 已删,函数本体未删,仅剩 `scripts/e2e-lottery-history.ts` 一个消费方)、仪表盘 `admin/page`;**行为口径**(按 createdAt 全量)= 风控频次/穿透 `risk.ts`、推广活跃 `referrals.ts`;并同步 `User.wageredPoints`。新品类玩法码前缀要在 `gameCategories.resolveCategory` 显式归类(否则回退 inhouse 组配错返水)。**例外:`MiniGameRound`(营销小游戏,2026-09-19,ADR-53)刻意不挂营销类消费方**(返水 / 返佣 / 返现 / 俸禄 / 活动 / 打码)—— PO 定小游戏下注全都不计营销;它只挂了经营报表、画像活跃侧、明细归档三处。加新消费方时先问它属于「营销」还是「报表 / 活跃」 |
| **改 / 新增任何下注或流水写入点**(`GameRound` / `ProviderTransaction` / `LotteryBet` 的写入,2026-09-10 战役「注单编号与状态」T03) | **这一处要不要注单号,必须当场表态**(D-124:只有下过注的局才有号):下注处发号(`ensureRoundNo` / `ensureProviderRoundNoForBet`)· 同一局的派彩 / 退款 / 作废 / 补录沿用或补号(`ensureProviderRoundNo`,局内无下注时返回 null 不发)· 纯入账 / 调整不发。**发号排在幂等短路之后、同一个事务之内**;发号失败按本协议翻译(自研 / 六合彩 → 「下注失败,请重试」;cryptogame → 5000;EliteHubz → -1)。然后在 `test/roundNoWiring.test.ts` 的 `POINTS` 加一行(那张表的数量是钉死的,少一处会红)并在 `scripts/e2e-round-no.ts` 补一条真库用例。漏表态的形态是那条链路上的注永远没有号 —— 客服按号查不到,下注本身完全正常 |
| 新增**三方游戏厂商** | ⓪ **三张登记表**(2026-09-04 起,漏一张守卫会叫,报错说得出缺哪张):`providerGames.ts` 加 `*_PROVIDER` 常量 → `lib/providerCapabilities.ts`(前缀 / 派彩形态 / 目录同步函数名,纯表零 import)→ `integrations/providerRegistry.ts`(聚合器 + 目录同步函数本体,server-only)→ `lib/providerIntegrationSpec.ts`(字段清单 / 出站分类)。**`launch.ts` 不用改**,平台游戏码一律 `providerGameCode(XXX_PROVIDER, ext)`,别再加 `xxCode`;① `providerGames.ts` 目录;② 适配器 `src/integrations/<provider>/{client,signing,wallet}.ts` + 无缝钱包路由 `/api/integrations/<provider>/wallet/[action]`;③ 厂商显示名 `src/app/games/providers.ts`(**唯一厂商字面量落点**,`test/gameHall.test.ts` 扫描钉住);④ 厂商厅页 `/games/provider/[provider]`;⑤ 敞口护栏 `gameLimits.overBetLimit`(**每条下注路径都挂**,幂等短路之后校验)—— ⚠️ **一家可以不止一个下注入口**(2026-09-15 T07:EliteHubz 的 `/deduct` 与 `/betnsettle`,后者一次回调下注 + 派彩),逐个登记进 `test/providerLandings.ts` 的 `betFn` / `otherBetFns`,冻结 / 资金保护态 / 停用 / 上限 / 幂等顺序那几条守卫**按入口枚举**;漏登记会被「函数体里发了下注事件就是下注入口」那条反向检查点名;**一回调即完结的下注入口**(下注行本身就是收尾,如 BetNSettle)还要让 `pendingRoundsSpec.closesRound` 认得它的锚,并同改注单页 SQL 的 `hasClosing`(`closingTxRefSqlPattern`)—— 漏了的形态是它的输局在悬单表 / 注单页 / 抽屉 / AI 客服四处永远「待结算」、满阈值挂着「作废退回」(2026-09-18 T08 · D-286);⑥ 对账 recon(参照 `cryptogameRecon.ts`);⑦ 商业结算(`ProviderDailyStatement`/`ProviderSettlement` 两表 + `admin/provider-settlement`);⑧ instance 模式 404 闸(自托管不开三方钱包);⑨ **资金检查两张登记表**(2026-09-15 起,漏登记守卫会叫):`test/providerCreditSteps.ts`(钱包里每个会让玩家余额增加的步骤逐项表态挂不挂作废检查 / 无锚入账阈值检查,局内派彩必须挂作废检查,检查本体是两家共用件 `lib/providerRoundVoid.ts`)· `lib/providerInboundRejectSpec.ts` 的 `INBOUND_REJECT_SINKS`(回调路由进门之前的每条拒绝分支都经 `recordInboundReject` 计数 + 告警)。**厂商是展示维度,不许接进 `gameCategories` 的资金口径解析** |
| 改充值入账 | 奖金触发 = `dispatchDepositCreditedNow` → `promo-executor`(immediate,唯一路径)挂在 credit 之后;别破坏 depositIndex 入事务算定(#171) |
| **新增 / 升档一个活动触发事件型**(2026-09-19,积木台批 4) | ① `eventTypes.ts`:tier 翻到 `trigger` 之前**先有补漏**(顺序反了就是在可丢的地基上盖发钱逻辑);emit 若是 post-commit `.catch` 吞的(注册 / 登录 / 绑定这类「埋点绝不能挡住它」的动作),**不许为了升档把它挪进业务事务**,对价改成 anti-join 补漏② `promoBackfill.ts` 加扫描器并**接进 `emitBackfillSweep`**(`test/eventTypes.test.ts` 逐型钉接线,不是钉函数名)③ 该型还要不要按行为轨迹归档:`archivableDespiteTier`(不表态的话,升档那一刻它就永不归档,事件表无限长而日聚合停更,两件事零报错)④ `promoRules.ts` 的 `TRIGGER_EVENTS_2A` + `EVENT_FIELDS_BY_TRIGGER`(**不许留空条目**)+ 该触发的经济对价(有没有充值上下文 → `wageringBasisMustBeBonus`;要不要强制起点 / 限领次数)⑤ `promoEventInput.ts` 的输入映射与**发放锚** —— 锚的粒度就是「一次触发一份奖金」,周期性的触发(如当日首次登录)**键里必须带日期**⑥ `promoSubscribers.ts` 给 `promo-executor` 加订阅(逐型各钉一条守卫)⑦ 玩家侧三处:`promoKinds` 的品类、`promoPlayer.PLAYER_ACTION_BY_EVENT`(`Record<TriggerEvent,…>` 会逼你表态)、`PromotionsClient` 的图标 / 筛选胶囊 / 行动按钮,以及 `promoPlayerCopy.headline` 与 `promoPlayerTerms` 的改写(落到泛化兜底的话玩家读到的是「字段名 + 等于 + 代号」)⑧ 积木台 `promoBlocks`:触发积木 + 条件归属 + 金额公式可选档 + `graphIssues` 预检(**预检与 zod 必须同判据**,不一致的形态是「右栏显示都齐了、点保存被弹回来」)。**新触发的 emit 源必须真实存在** —— 零 emit 源的触发型等于让运营配得出一条永不触发、零信号的活动 |
| 改**活动能给玩家留下什么义务**(`PromoWithdrawalHold` 的种类 / 判定) | ① 判定口径写在纯层 `promoWithdrawalSpec.ts#holdVerdict` 并补行为断言(**不许在服务层再判一次** —— 两套口径的形态是「玩家页说还差 $10,提现拒绝说还差 $30」)② 落地 `promoWithdrawalHolds.ts#createHoldsInTx`,**与发钱同一个事务**,三个执行器(EVENT / SWEEP ×2 / INVOCATION)各一处③ 拦人只加在 `withdrawals.ts#assertWithdrawalLimits` 这一处④ 积木台 `promoBlocks.ts` 的出款轨道 + `promoRules.ts` 的 `WithdrawalBlockSchema`⑤ 玩家侧 `BonusPanel` 的「出款条件」块 + `/api/account/bonus`⑥ 运营侧:提现审核队列的原因文案、风控页、用户 360 抽屉的解除入口⑦ 清理任务 `promo-holds-sweep` 登记进 `crossTenantSweeps.ts`。**新加一种 `kind` 时,`holdVerdict` 认不出来的种类是「不挡人」** —— 忘了接的形态是漏挡一笔,而不是全站提现被一个谁也说不清的理由拦下 |
| 改**活动发放要不要人工审核 / 申请制**(`spec.review`,2026-09-18 批 3) | ① 判定口径写在纯层:`promoApplicationSpec`(要不要审 / 在途过没过期 / 审核人够不够)与 `promoSweepSpec.sweepCandidateVerdict`(够不够格 + 发多少)——**申请制与定时结算必须用同一个 verdict**,各写一遍的形态是玩家申请到 \$50 而定时结算认为他该拿 \$30② 发钱只有一个实现 `promoGrantCore.grantSweepAward`,定时结算与审批通过后**共用**(本批只统一了周期结算那条;充值 / 投注 / 手动那三份还各是各的,**所以 zod 只放行 sweep 触发** —— 要放开覆盖面必须先统一那三份,两件事同批)③ 申请单 `PromoApplication`(`activeKey` 唯一约束 = 同一期只有一张在途;**玩家不进审批闸**)④ 运营「批准发放」经 `promoApplications.submitApplicationApproval` → 既有统一审批闸,新 actionKey `promo.applicationApprove` + `approvalActions` 执行器⑤ **`approvalSpec.ALWAYS_REQUIRED_ACTIONS`**:这一类不受租户审批总开关影响、人数下限 1、**关闸时在途不取消**⑥ 防锁死 `assertReviewConfigurable` 接在 `promoRuleAdmin` 的**保存 / 新建 / 启用**三处⑦ 积木台 `promoBlocks` 的 `review` / `reviewSelfApply` + `PromoBuilder` 的框 + 确认页 `ConfirmRow` + 底栏 `BarChip` + `specReadback`⑧ 玩家侧:`promoStates` 加 `applicable` / `reviewing` 两档(三处 `Record<PromoState,…>` 会逼你补全)、`promoPlayer` 取申请事实、`PromotionsClient` 两档各一个落点、`promoPlayerTerms` 的「审核通过前不会到账」⑨ 运营侧新页 `/admin/promo-applications`(菜单 + 图标 + 首屏直出 + 末页回退)⑩ `reporting.ts` 的捕获归属。**超时走惰性判定,不许加 cron**(既有决策:定时任务是人必须记得部署的一步,漏了的形态一律静默) |
| 改**提现/出款**逻辑 | 同步 crypto 出款状态机(`payoutStatus` QUEUED→SENT→CONFIRMED / `failPayout` 退款过账);并发资损防线用 FOR UPDATE 行锁 + 复检 / advisory 锁 / 链上探针(`payoutProbe.ts`);**拦提现的判定只许加在 `assertWithdrawalLimits` 一处**(活动出款条件 2026-09-11、新地址冷静期 2026-09-20、收款地址黑名单 2026-09-21 都加在这里;闸序:单笔限额 → 黑名单 → 冷静期 → 日限额);**那个函数的 `family` / `address` 是必填的**(可选 = 缺参即跳过黑名单与冷静期,新写调用点时想清楚是真的没有收款地址才传 null);同步 `docs/flows.md#提现` 与 `.claude/rules/money-and-ledger.md` |
| 改**收款地址簿 / 新地址冷静期**(`withdrawalAddresses.ts` · `withdrawalCooldownSpec.ts`)(2026-09-20 T53) | ① 判定口径写在纯层 `withdrawalCooldownSpec.ts` 并补行为断言,**服务层不许再判一次**(提现闸与地址簿列表两个消费方共用它)② 取数两个函数 `isAddressAcknowledged` / `recordFirstWithdrawalAddress` 也只有一份 —— 后者**结构上不收事务 client**,写地址簿只许发生在路由预检那一次(写进提现事务的话,回滚会把起算时刻抹掉、零报错)③ **`assertWithdrawableTo` 在全仓只有提现路由一个调用点** —— 它现在只判白名单成员资格,别跟着冷静期一起删掉那个调用 ④ 玩家侧 `AddressBookManager` 的「冷静期中」标记与删除确认说明 ⑤ 后台「提现规则」页那一节 ⑥ 改了玩家可见口径 → `docs/knowledge-base-player.md` ⑦ 默认值动了 → `docs/handover-deployment.md` + 发布说明 |
| 新增**一类审批动作**(`approvalSpec.APPROVAL_ACTIONS` 加一项,2026-09-21 T42) | **中文名加进零依赖叶子 `src/lib/approvalLabels.ts`**:注册表条目的 `label` 从它取(不许自己再写一份),审计页「申请事项」也取它 —— 漏了 `tsc` 与 `test/approvalsPageCompliance.test.ts` ③ 都会红并点名那个键;审批页「当前单人操作」条按注册表逐类算,不用另改 |
| 改**收款地址黑名单**(`blockedAddressSpec.ts` · `blockedWithdrawalAddresses.ts` · 表 `BlockedWithdrawalAddress`)(2026-09-21 T51) | ① **地址规范化只有 `blockedAddressSpec.normalizeAddress` 一个函数** —— 地址簿 `normalizeByFamily` 是它的薄包装,黑名单的写入 / 提现闸比对 / 绑定门比对 / 移除都走它,**别在任何地方再写一遍 `ethers.getAddress`**(换个大小写照样提得出去,后台却显示着已拉黑)② 黑名单**只在两处判**:`assertWithdrawalLimits`(闸序排在冷静期**之前**)与 `addAddress`;两条玩家路由里不许出现第二份判定,玩家话术共用 `BLOCKED_ADDRESS_PLAYER_MESSAGE`(不含「黑名单」)③ 新表每条查询带 `tenantId`(写在查询点上),**移除是删行**且留审计(与删行同事务)、不走放松审批 ④ 后台一节 `BlockedAddressesSection.tsx` 在独立页「提现地址黑名单」`/admin/withdrawal-blacklist`(2026-09-22 从「提现规则」页拆出,组件与接口未改),接口 `api/admin/withdrawal-rules/blocked-addresses`(`settings.manage` + 仅租户侧)⑤ 新表无外键:删租户时由共享删除面(`scripts/tenantPurgeScope.ts`,按 DMMF 枚举全部带 `tenantId` 的模型)自动删到,`purge-tenants.ts` 与 E2E 收尾共用,不再手写 ⑥ 玩家可见口径动了 → `docs/knowledge-base-player.md`(话术不透露黑名单) |
| 二次入账/领取/冲正(充值/返水/返佣/退款) | 事务内 `SELECT … FOR UPDATE` 锁订单/账户行 + 复检状态(防并发双入账/双领);幂等返回不重跑副作用 |
| 新增**业务表/字段**(instance 模式会捕获上报) | 若含密钥/临时/基础设施列 → 更新 `src/lib/reporting.ts` 的 `CAPTURE_EXCLUDED_TABLES` / `CAPTURE_REDACT`(否则会上报到中心) |
| 新增 `src/lib/*.ts` 或 prisma model/enum | `npm run docs:sync` 重生成 `data-model.md`/`modules.md` 的 AUTO 清单块(prebuild 自动跑;`docs:check` 会拦漂移) |
| 改**客户评级的口径**(七项/权重/档位线/窗口) | ① 口径全在纯层:公式与档位判定 `scoringSpec.ts`、日历窗口与周期键 `scoringPeriods.ts`,**两者都不许 import 带 `server-only` 的模块**(页面要用它们,客户端边界守卫会红)② 取数 `scoringMetrics.ts` —— **不许改 `profileMetrics.ts` / `profileMetricDefs.ts`**,那两张注册表是旧画像页的渲染源,加一个窗口旧页当场 typecheck 红 ③ GGR 计算式要与 `tenantReports.ts` / `profileMetrics.ts` 一字不差(守卫扫三处)④ `$queryRaw` 的时间边界一律带 `::timestamptz AT TIME ZONE 'UTC'`,少了整整偏 8 小时且零报错 ⑤ 改了评分算法要 bump `scoreVersion` —— 不 bump 的话同一列数字在时间轴上换了含义而无标记 ⑥ 加评分项要同改:`SCORE_KEYS` / 配置 zod / 配置页的输入框与说明 / `componentsOf` ⑦ **不许接进 `segmentSpec` 的圈人白名单**(那是发钱路径,PO 定不接)|
| 新增模块/推进阶段 | `product-architecture.md` 状态 + `marketing.md`/相应文档 + `CHANGELOG.md` |
| **任何会花钱的后台动作**(调大模型、调三方付费接口) | 权限**不能与查看共用一把钥匙**:读结果可以宽(`users.view`),触发花费必须窄(`users.manage`)。与「能封号 ≠ 能发钱」同一条。并且要有缓存或幂等,否则运营连点两次就是付两次 |
| **任何要把数据发给大模型的功能** | ① 上下文**只能**经 `llm/redact.ts` 的 `playerContext`/`txContext` 构建 —— 身份字段在类型上就传不进去(主闸)② 调用**只能**经 `llm/client.ts` 的 `complete()`(唯一出口:红线扫描/限额/流水全挂在它上面)③ 新调用方要在 `llm/usage.ts` 的 `LLM_FEATURES` 加一条(feature 是常量不是自由文本,否则月底分不出哪个功能花的钱)④ 未配置密钥时**必须显式显示「未配置」并给配置入口**,不许静默失灵。红线口径见 `decisions.md` ADR-30 |
| 新增**任何「我方服务器去请求外部地址」的配置项** | 必须过 `outboundUrl.ts` 的 `assertSafeOutboundUrl` —— 租户填什么服务器就请求什么 = SSRF。现有两处:大模型 base URL(**根本不给租户填**,只用注册表常量)、托管 RPC 节点(租户必须能填,所以在写侧堵)|
| **后台任何给运营看的文案** | 不许写 markdown(`**…**`)—— antd 不解析,会原样显示成星号。要强调用 `<Text strong>` / `<b>`;`test/adminDesign.test.ts` 扫描钉住(注释豁免)|
| 任何数据查询 | 必须租户作用域(`user.tenantId` / `adminScope`);跨租户授权只用 `isPlatform` 不用 `isSuper` |

---

## 各类需求的最小改动层(速查)
- **新玩家功能(带后台配置)**:1-10 全套(参考营销模块)。
- **新后台只读视图**:4(GET 接口)+ 5(页)+ 7(perm+菜单)+ 8(图标)。
- **给现有活动加一种玩法**(单轨 PromoRule 路径):3(`promoRules.ts` 的 spec zod 放行新写法)+ **积木目录 `src/lib/promoBlocks.ts`**(加一块积木:轨道 / 字段 / 编译 / 反编译 / 人话)+ 字段元数据 `specFieldMeta.ts` + 5(积木台自动渲染,通常不用改)+ 10 E2E;连带:**激活前必须配规则预算 `promo:{ruleId}`(fail-closed,不配就停发)**。<br>⚠️ **勘误(2026-09-11)**:本行原写「+ `promoTemplates.ts`(模板/字段组)+ `PromoRulesClient.tsx` 向导」—— 模板层与四步向导已随积木台整体删除(PRD `2026-09-11-promo-block-builder` 批 1)。新玩法现在只要在积木目录里加一块,面板与画布自动出现它;`test/promoBlocks.test.ts` 会逼你补上往返与「这条 DSL 路径谁负责」。<br>⚠️ **加一个「条件字段」时连带项比这行原来写的多**(2026-09-18 批 1 逐个撞出来的,按顺序):① `promoFields.CONDITION_FIELDS` ② `specFieldMeta` 的**四张表**(元数据 / 分组 / 可用比较方式 / 选项)③ `promoRuleEval.fieldValue` 接线 ④ 事件字段还要进 `EVENT_FIELDS_BY_TRIGGER` **与 `promoBlocks` 里那份手抄副本**(两份,守卫逐字段比对)⑤ **取值面的四个消费方**(事件执行器 / 周期结算 / 手动发放 / 试算)各接一次 ⑥ `promoPlayerTerms` 的玩家条款(事件字段;`player.*` 不渲染给玩家)⑦ `segmentSpec` 的 `SEGMENT_DIMS` **或** `SEGMENT_EXCLUDED`(站内信圈人,守卫逼你二选一)⑧ `specReadback`(确认页落点,守卫逐 DSL 字段钉)。<br>**是非题字段还多一条**:下拉的值是字符串,`compileCondition` 按 `kind === 'bool'` 转回布尔 —— 不转的话条件**永不命中且零报错**(2026-09-18 在 `event.win` 上查出的真缺陷)。
- **改资金规则**:3(对应 lib)+ 账本副作用自检(`flows.md`)+ 10 E2E(账本相抵)。
- **加/改租户配置规则(风控/提现/签到/VIP)**:lib 读取函数 + `/api/admin/tenant` PUT schema + 后台表单 + `data-model.md#租户配置`;**不动 schema**。
- **新增三方/桩替换**:`src/integrations/*` 适配器 + `.env` 开关 + `integrations.md`。游戏厂商**不走 `GAME_AGGREGATOR` 开关**(它只 gate 目录列表),见上表『新增三方游戏厂商』行。

---

## 提交前自检清单
- [ ] `npm run typecheck` 通过
- [ ] `npm run build` 通过
- [ ] 资金/隔离类:`betting_test` E2E 通过(断言账本相抵 + 租户隔离)
- [ ] schema 改了 → 两个库都 `db push`
- [ ] 权限/菜单/图标/导航/枚举 的连带项都加了
- [ ] 相关文档已回写(`product-architecture.md` 状态、`data-model.md`、`CHANGELOG.md`)

> E2E 脚手架套路(server-only stub + DATABASE_URL 派生 betting_test + 用后清理)见 `flows.md` 各流程与历史脚本;固化版见 `testing.md`(待建)。

## 加一条「密码找回 / 恢复路径」时要动哪几层(2026-08-05)

**先问一句:这条新路径走不走 `applyReset`?** 不走的话它一定会漏其中一步,而漏哪一步都不报错。

| 层 | 动什么 | 漏了会怎样 |
|---|---|---|
| 纯判定 `passwordResetSpec.ts` | `RESET_VIA` 加一项 + 人话标签 | 审计/埋点认不出这条路,漏斗里整条消失 |
| 服务 `passwordReset.ts` | 换令牌的入口;**落地必须调 `applyReset`** | 漏吊销会话 = 接管者还在线;漏落 `passwordResetAt` = 提现冷静期整条失效 |
| 事件 `eventTypes.ts` + `analyticsEvents.ts` | 两型 payload 的 `via` 枚举加一项 | 事件被 zod 拒,埋点静默丢失 |
| 玩家端 `/forgot-password` | 加一个方式页签 | —— |
| 测试 | `test/passwordReset.test.ts` 的枚举对齐会自动红 | 它是这条链上唯一会喊的东西 |

**不要**给新路径单独设一档冷静期:四条统一 24 小时是 2026-08-05 用户第四轮的决定,
配置只有 `withdrawal.resetCooldownHours` 一个值(ADR-36)。

## 加一条「安全通知 / 登录侧判定」时要动哪几层(2026-08-06)

| 层 | 动什么 | 漏了会怎样 |
|---|---|---|
| schema | 新表 + **捕获登记**(`reporting.ts` 的 EXCLUDED/INCLUDED 二选一) | 漏登记 = 默认被捕获,自托管每次登录多一条上报事件,且设备指纹与地理离开租户服务器 |
| 纯判定层 | 口径抽 `*Spec.ts`(无 IO),**含配置解析** | 配置解析写在服务层 = 只能 grep 证明"有人读",证明不了它此刻读的是什么(纪律 ②ˣ) |
| 服务层 | **唯一落点**函数(判定+落库+投递绑在一起) | 多个入口各写一遍,少一步的形态是静默的 |
| 接线 | 每个会话入口都要接,**且顺序要钉** | 顺序反了 = 冷启动种子拿不到本次设备 = 上线当天全站提醒风暴,而两种顺序单测都绿 |
| 配置 | 租户 config + **PUT 的 zod 必须声明每一个键** | **zod 默认剥掉未声明的键** —— 表单提交、接口成功、值被静默丢弃(2026-08-06 实撞三个键) |
| 后台入口 | 配置表单 + 渲染点 | 有代码读、没人能改 = 反向的假配置面 |
| 玩家可见面 | 玩家要能**自己核对**收到的那条通知 | 查不到详情的通知只制造焦虑,不提供行动依据 |
| 保留期 | 清理任务 + `docFacts` 计数同步 | 保留期成了没人执行的承诺;文档数字过期 |
| E2E | **地理/外部数据的前置断言** | 夹具不足时整条维度空转而**全绿**(测试库只有 5 行地理数据) |


## 改**后台操作员账号安全**(锁号 / 陌生设备登录 / 强制两步验证 / 替人重置)要动哪几层(2026-09-20,T36)

| 改了 | 必须连带 |
|---|---|
| 操作员登录接口的失败分支(`admin/auth/login` 两处 · `admin/auth/change-password`) | **三个调用点只调 `failOperatorAttempt`**(`operatorLockAlert.ts`),直接调 `recordOperatorFailure` 会静默丢掉「刚被锁」的审计与通知;`test/operatorSecurityWiring.test.ts` 每个调用点各钉一条 |
| 陌生设备判定(`recordOperatorLogin`) | **判定只在共享的 `loginDeviceSpec`**(与玩家侧同一份),操作员侧不许自己写;必须在 `createAdminSession` **之后**调(冷启动种子读当前会话);平台操作员(`tenantId === null`)在第一次数据库访问之前返回 |
| 「谁收通知」 | 只有 `operatorAlertRecipients` 一份(本人 + 同租户持 `operators.manage` 的在职者,必带 `tenantId`);①② 共用,别在调用点自己查操作员 |
| 强制两步验证的条件 / 放行地址 | 闸只在 `AdminRootLayout` 一处(与强制改密同处,**先改密后绑 2FA**);判定 `mustBindTwoFactor` 只认 `Operator.isSuper` 这一列;放行地址 `adminSides.securityPathOf`;`test/tenantLaunch.test.ts` ⑤ 与 `operatorSecurityWiring` 钉着两侧 layout 不许自己判 |
| 读「操作员是否开了 2FA」的任何一处 | 现有八处:登录闸 · `2fa` 的 GET / setup / enable / disable · 操作员列表接口与页面列 · 强制闸 · 重置接口;**超管不许自己关**(`2fa/disable` 直接拒),换验证器只能由另一位管理员重置 |
| 操作员账号管理的三道闸(同组织 · 非超管不能动超管 · 不能动自己) | 只有 `operatorSecuritySpec.operatorManageVerdict` 一份,`operators/[id]` PATCH 与 `reset-2fa` 共用;界面置灰读 `resetTwoFactorGreyReason`(同一份判定) |
| 新表 / 保留期 | `OperatorLoginEvent` 已登记上报捕获 EXCLUDED;保留期沿用 `login-event-cleanup`(`loginAlert.cleanupLoginEvents` 扩一张表,**不新增定时任务**) |
| E2E | `scripts/e2e-operator-security-http.ts`(聚合器登记;起实例要 `TRUSTED_PROXY=1`,开头有前置断言核对「转发头被信任」与「地理夹具能产出两个不同国家」) |

## 改**返水**要动哪几层(2026-09-07 起按场馆定价)

**先问一句:你要改的是「哪批游戏」,还是「这批游戏返多少」?** 两件事分在两页、两把钥匙,
混着改的形态是「运营 A 建好了场馆,运营 B 没权限定价,那批游戏一分不返而两页都显示正常」。

计提链五步,**顺序承重**(详见 `flows.md`「一笔注怎么算出返水」):
**归属(场馆表)→ 系数 → 排除名单 → 场馆费率 → 日封顶**。
(这里的「场馆费率」指**返水价**。2026-10-05 起场馆行上另有一列 `RebateVenue.feeRateBps`「场馆费率(游戏商收取)」,只给游戏报表估算场馆费,**不在这条计提链上**,PRD `2026-10-05-game-report`。)

| 层 | 动什么 | 漏了会怎样 |
|---|---|---|
| 归属(哪批游戏) | `RebateVenue` / `RebateVenueGame` 表 + 纯层 `venueSpec.venueOf`(优先级 `games > subcat > game > vendor`);后台「场馆」页(`games.manage`)。**删一级分类 / 删自建二级**会连带收场馆行:判定在纯层 `categoryDeletePlanSpec`,执行在 `categoryDelete`(预演 → 带指纹确认 → 同一事务,2026-09-14) | **没有默认行** —— 归不到 = 不计提。加一种成员规则要改 `VENUE_RULES`,`Record<VenueRule,…>` 会**编译期**逼你补玩家/后台两份措辞。**加一块按场馆 key 记价的配置**,只许加进 `venueKeyedConfig.VENUE_KEYED_BLOCKS` —— 同步清孤儿键与删分类都读那一份,手写一份的形态是「行删了、价还挂着」(`turnoverCoef.byVenue` 就这么漏过) |
| 系数(算多少流水) | `turnoverCoef.ts`(存 `{ byVenue, byGame }` 两层:**逐游戏例外 > 该行行价 > 默认 100%**)+ 专用路由 `api/admin/turnover-coef`(`games.manage`,裁决 D-20,PUT 走 `discriminatedUnion('scope')` 判别 venue/game)+ **场馆页那一列与下方「游戏例外」板块**(2026-09-09 从游戏上架页搬来,那一列已改只读) | ① 系数**只乘进费率、不乘进 `turnoverCents`** 的话,玩家「今日已打」与阶梯门槛按打折前走、返水按打折后发,两个数并排矛盾,且冲正按错的基数等比减;② **`coefBpsOf` 收的 `venueKey` 是必填属性且三态**(`string` 走两层 / `null` 未归属 = **0** / `undefined` 没解析出来 = **100%**)——写成 `if (!venueKey) return 0` 把后两档合并,一次数据库抖动就让那一段时间的经验永久不涨;③ **漏传 `venueKey` 恒按 100% 且不报错** —— 改签名后 §5 那一串调用点(返水计提 / `xpForBet` 一族 / 打码快照 / 生效值总览 / 写入路由)要逐个过;④ **平表兼容读不许删** —— 删了存量租户的系数全部静默回落 100%;⑤ 两块写同一个 `turnoverCoef` 键,写入必须在 `updateTenantConfig` 回调里**只改自己那一半**,整块替换会互相打回旧值 |
| 排除名单 | `rebateVenueSpec.isRebateExcluded`;返水那份与**打码那份是两份**(PRD D-7) | 写成「按 0 费率算」= 那注的流水仍把玩家顶进更高一档,一款不返水的游戏反而抬高别的游戏的返水 |
| 费率 | `config.rebate`(`matrix`/`tiers`/`settleMode`)+ `venueRateConfig` → `rebate.rebateRateBps`;后台「返水规则」页(`settings.manage`) | ① **`api/admin/tenant` 的 zod 必须逐键声明**(`REBATE_BLOCK_KEYS` 与 `RebateBlock` 三处一起改)—— zod 默认剥掉未声明的键,不报错;② 展示侧另写一份解析 = 必然漂移的第二事实源 |
| 日封顶 | `config.rebate.dailyCapByLevel` + `dailyCapCentsFor` → `rebate.applyDailyCap`;编辑入口**只在返水规则页页脚**(VIP 等级表那一列已删,D-4/D-10) | 两页都能改的话,VIP 页整包提交 `tiers` 会把返水页刚配的打回去(接口对数组不浅合并) |
| 玩家可见面 | `rebatePlayerView.ts`(三层装配)→ `vipView.ts` → 返水中心 / VIP 页 / 360 抽屉 / AI 客服 | **动了发放规则或展示口径,玩家返水页是必看页面**;后台三面全绿而玩家看到的三句话全错,本仓库已栽过。**次日场馆的「今日已打」是实时汇总**(`rebateAccrual.todayDailyVenueTurnover`,与次日结算共用 `aggregateDailyVenueBuckets`,2026-09-11):读侧**别另写一份汇总**;视图默认不算,要显示的调用方显式要(`?live=1` / `liveTurnover: true`),不算 / 取不到给空、不给 0 |
| 存量 | `scripts/materialize-venues.ts`(可重跑,`--apply` 才写,生产还要 `--yes-production`) | **物化必须排在部署新读侧之前**,顺序反了 = 配过返水的租户一分不发而后台每一页都正常 |

### 改「打码贡献」要动哪几层(2026-09-07 T09 起按场馆;**2026-09-09 起推进读当前配置**)

| 层 | 落点 | 漏了会怎样 |
|---|---|---|
| 取值口径 | `wagerVenueSpec.ts`(纯层,无 IO) | ⚠️ **默认方向与返水相反**:场馆没定过价 = **100%**。写成 0 = 每一笔新奖金永远打不完码,玩家的钱锁死,而后台每一页都正常、账目全对、零报错 |
| 配置块 + 写入 | `config.wager`(`byVenue`/`excluded`)+ 专用路由 `api/admin/wager-rules`(`games.manage`,裁决 D-20) | zod 必须逐键声明(`WAGER_BLOCK_KEYS` 与 `WagerBlock` 三处一起改)—— zod 默认剥掉未声明的键,不报错 |
| 冻结(**停读不停写**) | 5 个点:`promoExecutor` ×2 · `promoSweepExecutor` · `promoInvocationExecutor` · `vipRewards` | 漏一个 = 那条路发出去的奖金变成全游戏 100%,玩家可拿高贡献游戏刷穿。**逐个各钉一条守卫**,合并成「至少有一处」的话删掉其中一个照样绿。⚠️ **2026-09-09 起推进侧不再读这份快照的价目**,但**写入侧一个字都不许停** —— `null` 与非 `null` 的区分本身就靠这一列,停写等于把「活动选了全部游戏」与「跟随配置」两档合并掉 |
| 归属解析 | 4 个下注点各自 `venueOfGame`:`games/engine.ts` · `cryptogame/wallet.ts` · `elitehubz/wallet.ts` · `lottery.ts` | 漏一条通道 = 那条通道的打码恒按 100%,别的正常。`recordWagering` 的 `venueKey` 是**必填属性**,漏传编译不过 |
| **配置解析**(2026-09-09 加) | 同样是那 4 个下注点,各自 `liveWagerConfig(tenant)` → `recordWagering` 的必填属性 `wagerConfig` | 与 `venueKey` 同一条理由:漏传的形态是那条通道的打码贡献恒按 100%,别的通道正常 —— **静默且只在某一类游戏上出现**。⚠️ **必须在打开下注事务之前解析**:`recordWagering` 除奖金行外不发任何查询,一次配置查库失败绝不能回滚一笔真实下注;六合彩要**整轮一次、在所有批事务之外**(它是分批 × 逐(用户 × 玩法)) |
| 推进 | `bonus.recordWagering` → `wagerContribOf`(**逐笔奖金**按 `wagerContribSourceOf` 分三档:`null` 恒 100% / 配置取不到恒 100% + warn / 其余读当前配置) | 🔴 **绝不许把比例提到循环外算一次** —— 一次下注的循环里同时有 `null` 快照与跟随配置两种来源,提出去会把 `null` 那一档吃掉,承诺「全部游戏都算」的奖金开始被排除名单卡住,**不报错**。三档在返回值上一模一样,合并掉就再也分不出「活动承诺」与「故障兜底」 |
| 存量 | 老值仍在 `config.gamePlane.*.wagerBps`;**2026-09-08(T13)起写入口也关了**(`api/admin/tenant` 的 PUT 不再收 `gamePlane`),从此**零写入方、只读** | 它是 `scripts/materialize-venues.ts` 的唯一取值源,而那个脚本对**还没物化过的租户**仍要跑。被谁悄悄改写一次,PRD §3.8 那份「差异为零」的对照报告就开始说谎,且没有任何信号。`test/venuePage.test.ts` ② 扫全 `src/` 钉住零写入方 |
| 玩家可见面 | `gameWagerTag`(游戏页)**必须与推进侧共用 `wagerContribSourceOf`**(经 `wagerContribOf`)。奖金中心的「打码范围」(`wagerScopeViews` / `describeScope`)2026-09-11 PO 定删,**不许回来**(`test/venueNameVendorOnly.test.ts`) | 各写一遍分档的形态是「页面写 50%、进度按 0% 走」,而两处代码单看都对。⚠️ `null` 那一档**不许顺手画当前配置的排除名单** —— 那笔奖金不受它管,画上去等于对玩家说了一句更严的假规则 |

✅ **三个旋钮已全部搬离五层继承链**(2026-09-08 T12/T13 收口):返水 T04 · 打码 T09 ·
成长值 T12(PRD D-3 取消独立比例,改用 `turnoverCoef` 的有效投注系数)。
`xpForBet` 与 `vipXp.vipXpDelta` 的第四个参数(五层定价键)已删,四个下注入口跟着不再为它查库。

⚠️ **但「五层继承链已经不存在」是错的,别这么读**。`gamePlane.ts` 里还留着一支,它有真读者:
**存量物化的取值源**(`rebateSource` / `effectiveKnob` / `rebateKeysOf`)——
`scripts/materialize-venues.ts` 要按五层顺序取「切换前是什么价」。**取错层 = 搬错价**。
`gamePlaneKeys` 本体同样留着(**下注路径上已零调用点**),两个消费方:生效值总览接口 + 那个物化脚本。

⚠️ **勘误(2026-09-09,战役「打码实时读配置」T01/T02)**:本段原写「还留着**两支**」,
第一支是「**v1 打码快照的解析**(`resolveWagerBpsFromScope` + `PlaneKeys` + `WagerScope`),
四个下注入口仍然要 `gamePlaneKeys` 并把它喂进 `recordWagering`」。**那一支已整条删除** ——
PO 拍板「不管老格式」,打码推进改读租户当前配置,四个入口那四次查库跟着一起删掉。

⚠️ **PRD §3.8「各等级等比降价 → 转成系数」那条转换在真实费率表上几乎不成立**(勘误 E-8):
系数乘在流水上、费率再乘一次,**两次向下取整**,实测 30bps→15bps(正好五折)在 667 分的注上旧得 1 分、新得 0 分。
不等比一律退回 `games` 场馆行。**别把它当常用路径写进任何指引。**

## 改**首页**要动哪几层(2026-09-20 亚洲版首页起)

首页现在是**真实数据页**(此前是静态稿)。判定与取数与渲染分三层,别混:

| 想改 | 动这里 | 连带 |
|---|---|---|
| 楼层怎么排 / 展示单位 / 隐藏 / 主推 | `lib/homePageSpec.ts`(`buildHomeFloors`)+ 单测 `test/homePageSpec.test.ts` | 厂商清单与图的解析链在 `app/games/providers.ts#mergeVendorDefs`(与厅内胶囊**同一份合并**,别在首页另算) |
| 未登录首屏说什么 | `lib/homePageSpec.ts`(`guestHeadline`) | 只在手机欢迎卡上显示(勘误 2026-09-20:宫格 / 领优惠 / 待领行 / 上期号码等块整块删除,判定函数不在了,`homePageWiring` 钉着「不许回来」) |
| 首页多取一块数据 | `lib/homePage.ts`(**包进 `block()`**,失败落 warn)+ 契约类型在 `homePageSpec.ts`(客户端安全) | `test/homePageWiring.test.ts` 钉「每块都在 block 里」 |
| 新增运营可配的首页项 | schema 字段 + 后台写口 + 读它的代码**同批** | `test/homePageWiring.test.ts` 按字段各钉一条消费方;权限两侧不合并 |
| 首页样式 | `--au-*` 令牌 + `globals.css` 基元(`.au-vend / .au-halls`) | **首页一个字面色值都不许写**;楼层左竖条吸顶读 `--au-head-h`;改完看手机 390 / 电脑 1280 无横向溢出、顶栏仍吸顶 |
| 厂商厅的站内入口 | 现在**只有** `components/home/HomeVendorCard.tsx` | `test/gameHall.test.ts` 钉「入口只在首页」(手机 / 电脑各一条);要在别处加,先回答会不会与首页列得不一样 |

