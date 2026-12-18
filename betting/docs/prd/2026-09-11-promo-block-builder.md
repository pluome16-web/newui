# PRD · 营销活动积木台(轨道式积木构建器 + AI 摆积木 + 出款条件)

> ↪ **2026-09-30 被取代**:PO 定旧营销引擎整体换成「营销新引擎」、不并行运行,见 `docs/prd/2026-09-30-promo-engine-batch1.md`;本文描述的旧引擎能力随该批删除或被新引擎取代。

> 状态:**待审**。定稿即冻结,交付状态只看 `product-architecture.md` / `CHANGELOG.md`,不回改 PRD。
> 原型定稿件:`docs/prototypes/2026-09-11-promo-block-builder.html`(与本 PRD 同批出,审的时候并排看)。

## 元信息
- 编号/日期:2026-09-11-promo-block-builder
- 提出人 / 负责人:用户(2026-09-11 立项,「推翻重做,拖拽积木,AI 自动配置」)/ AI
- 定稿日期:(待用户审)
- 关联模块:营销活动(L3 规则引擎)· AI 建活动 · 奖金账本与打码 · 提现审核 · 风控告警 · 玩家活动页 `/promotions` · 奖金中心 `/bonus` · 大模型接入层

## 0. 关联与复用(防"另起一套")

| 已有模块 / 规则 | 关系 | 说明(怎么接、动了什么) |
|---|---|---|
| `promoRules.ts` `RuleSpecSchema` / `parseRuleSpec`(`:303`,七道交叉闸 `:312-455`) | **复用(核心)+ 扩展** | **唯一准入闸不变**:积木图编译成的配置仍要过它才能保存。批 2 / 3 / 4 的新维度**加进 DSL**(新字段、新动作、新事件),不在积木层另立校验。经济不变量(充值必打码 ADR-24、投注触发必限次必有起点、`creditCash` 不绑事件、高风险硬闸)一字不动 |
| `specFieldMeta.ts`(零依赖叶子,三个消费方) | **扩展** | 积木面板成为**第四个消费方**:每块积木的字段、标签、选项、提示全部从这里取,不在积木层再写一份。新字段先登记在这里,再有积木 |
| `promoFields.ts` `CONDITION_FIELDS`(13 条)+ `promoRuleEval.ts` 求值器(`:35` 玩家上下文) | **复用 + 扩展** | 引擎已认但向导没露的 7 个玩家字段,批 1 直接做成积木。批 3 新字段:白名单、元数据、求值器三处同批 |
| `promoTemplates.ts`(11 个模板,`build` / `paramsOf`)| **替换 → 删除(批 1)** | 模板层退役。「模板 + 反解」这套双表示被「积木图 ⇄ DSL 无损编译」取代。**已证实的缺陷**(2026-09-11 用 `paramsOf` 实跑):四种模板只要设了目标人群,反解一律返回空,编辑页退化成 JSON |
| `PromoRulesClient.tsx` 四步向导 + 编辑抽屉 + `AiPanel.tsx` 对话面板 | **替换 → 删除(批 1)** | 列表页保留并重排;新建 / 编辑 / AI 三条路统一进积木台。删时 grep 已删机制的名字(向导、模板、四步)不许活在运营文案里 |
| `RuleStatsDrawer.tsx` · `BonusGrants.tsx` · `DryRunCard.tsx` · `PlayerPreviewCard.tsx` · `SpecReadback.tsx` / `specReadback.ts` | **复用(只搬不抄)** | 数据下钻与发放记录原样保留;预演卡与玩家预览卡搬进积木台右栏**常驻**(今天预演藏在第四步最底下、玩家预览只有 AI 那条路有);人话回读作为右栏「这条活动会怎么发钱」的文案源 |
| `promoSpecDraftService.draftSpec`(`:135`)+ `llm/prompts/specDraft.ts`(`SPEC_PROMPT_VERSION = 4`)+ `specConfirm.ts`(stated / unconfirmed) | **复用** | AI 摆积木 = `draftSpec` 产 DSL → 反编译成积木。**模型不认识积木格式**,积木只是 DSL 的投影。确认状态由 `specConfirm` 的判定映射到积木颜色(原话核对到 = 绿,模型补的 = 黄)。提示词若改,`SPEC_PROMPT_VERSION` 必 bump |
| `POST /api/admin/promo-rules`(`createSchema :56`)· `PUT`(`savePromoRuleSpec :131`)· `display`(`updateRuleDisplay :92`)· `transition`(`:286`) | **复用,不加写路径** | 积木台保存走同一条接口;AI 永远到不了 ACTIVE。修一处:`promoRuleAdmin.ts:253` 写死 `source: 'OPERATOR'`,AI 摆出来的要写 `AI`(枚举早就有、从没被写过) |
| `rewardBudget.ts` rule 档 fail-closed(`ruleBudgetScopeKey :56`)+ 激活闸(`promoRuleAdmin.ts:311`) | **复用** | 预算是底栏**必填**积木;不填保存得了草稿、启用不了,与今天一致。语义(累计毛发放额、只增不减、strict)不动 |
| `promoDryRun.ts` + `/dry-run` + `simulationPrisma` | **复用** | 右栏常驻,配置一变就失效上一次结果(与今天 `regen` 清空预演同一口径) |
| `promoLifecycle.ts`(四态七条转移)+ `approvals` 的 `promo.activate` 闸 | **复用** | 状态机、双人复核、指纹作废一字不动。批 1 只加一个**派生**显示态「已到期」(见 D-10) |
| `promoPlayer.ts`(`PROMO_KINDS :31` / `promoKindOf :183`)· `promoPlayerCopy.ts` · `promoPlayerTerms.ts` · `src/app/promotions/PromotionsClient.tsx`(`FILTERS :52`,CTA `:192-220`) | **扩展(批 1)** | 十处按活动类型写死的分支收进一个纯层「显示投影」`promoDisplayProjection.ts`;玩家页与积木台右栏预览**同一份投影**。分类页签从投影派生,不再是常量。`eventTermLines` 这一条已经是通用的,保留 |
| `bonus.ts` `getBonusSummary`(`:553`)· `components/BonusPanel.tsx` · `api/account/bonus` | **扩展(批 2)** | 每笔奖金显示来源活动名(已有)+ **出款条件与剩余量**(新) |
| `withdrawals.ts` `assertWithdrawalLimits`(`:118`,每条创建路径的唯一入口) | **扩展(批 2)** | 打码倍数与时间锁两道**硬挡**长在这里,与密码重置冷静期同址、同「说人话给时间」的写法。不另开闸 |
| `risk.ts` `markWithdrawalForReview`(`:351`)+ `TYPE_LABEL`(`:120`)· `api/wallet/withdraw/route.ts`(`:185-209` 评估后、自动放行前那段)· `WithdrawalsManager.tsx`(`RISK_TYPE_LABEL :52`,风控列 `:226`)· `RiskClient.tsx`(`:252`) | **扩展(批 2)** | 人工稽核**骑在现有链上**:标记 → 拒绝自动放行 → 队列红标 → 放行必须 `ackRisk` → 留 `riskClearedBy`。修三处已知缺陷:`riskType` 单值互相覆盖(加 `reviewReasons[]`)、两张标签表漏类型、风控页跳提现丢 `?id=` |
| `AdminShell.tsx` `TODOS`(`:237`)/ `BADGES`(`:228`) | **复用** | 提现待审核已计所有 PENDING,稽核提现天然在里面;**不加新待办项**(风控告警至今没有角标,本 PRD 不改这条) |
| `eventTypes.ts` `deposit.credited`(v2:`method` / `network` / `depositIndex`)· `round.settled`(`provider` / `game` / `betTotalCents` / `winTotalCents`) | **复用(批 3 / 批 4 的数据源)** | 支付方式与链**载荷里已经有**,批 3 只加条件字段。三方游戏触发的载荷也齐了,批 4 只加订阅与幂等 |
| `venueSpec.ts` `venueOf` + `RebateVenue`(场馆:游戏归属单源) | **复用(批 3)** | 「场馆」积木复用返水 / 打码那套归属判定,fail-closed(未归属 = 不匹配)。不另造一份「游戏分组」 |
| `permissions.ts` `marketing.manage`(`:46`,菜单 `:233`) | **复用** | 不新增权限:能建活动的人才能让 AI 帮他建 |
| `llm/usage.ts` `LLM_FEATURES.campaignDraft` | **复用** | 同一个功能,不加计费项 |
| `retiredMechanisms.ts` 登记表 | **扩展(批 1)** | 「四步向导」「模板」「参数反解」登记为退役机制,守卫扫全仓 |
| `test/adminDesign.test.ts` `:569` 原型存在性守卫 | **扩展(批 1)** | 同款守卫钉本批原型件 + 骨架类定义 |

> 冲突声明:2026-08-09 用户定的「AI 填的每一项运营都要单独点头」与本次「联通后只要点确认」在同一件事上是两种说法。**取舍(D-3,用户 2026-09-11 拍板)**:保留「原话没说的才要点头」这条判据,把点头的载体从清单换成积木 —— 黄块一块一点,绿块不用点。两者不并存。

## 1. 背景与问题

现有 `/admin/promo-rules` 是「11 个模板 + 四步向导 + 一半能改的抽屉 + 一个暂停在半路的 AI 对话面板」。运营用不起来,原因不是缺功能,是**表达方式**:
- 关注点没有顺序:「打码规则」那步塞着「玩家可见」,「活动预算」那步塞着预演和原始 JSON;
- 预演在最后一步最底下,「玩家会看到什么」只有 AI 那条路有;
- 引擎认 13 个条件字段,向导只露 8 个,其余只能手写 JSON,写完模板就认不出;
- 设了目标人群的活动,编辑页一律退化成 JSON(2026-09-11 实跑证实);
- 用户要的维度里,支付方式、厂商 / 分类、时段、出款条件、返水返佣加成**一个都没有**。

用户 2026-09-11 立项:推翻重做成拖拽积木,AI 一句话摆好、运营点确认,并补出款条件与人工稽核的风控提醒。

## 2. 目标与非目标

**目标**
- 一条活动 = 五条轨道上的积木(触发 / 条件 / 任务 / 奖励 / 出款)+ 一条底栏(时间 / 限领 / 预算 / 展示)。运营从左侧面板拖或点「+」放积木,点积木就地填值。
- 右栏常驻四样:这条活动会怎么发钱(人话)· 还缺什么(校验翻译)· 预演(真实数据)· 玩家会看到什么。
- AI:一句话 → 积木摆好 → 黄块逐个点头 → 确认存草稿。AI 产物与手工产物过**同一道门**。
- 积木图 ⇄ DSL **无损**:任何能过 `parseRuleSpec` 的配置都能反编译成积木(含存量与手写 JSON);任何积木图编译出的配置都能过 `parseRuleSpec`。
- 分四批把用户列的维度补齐(§3.3 到 §3.6),每批做完当场实机验收。

**非目标(明确不做)**
- 不做自由连线画布(D-1)。
- 不重写规则格式与执行器(D-2);执行器只随新维度**扩展**。
- 不做活动封面图上传(今天没有图片存储;用户 2026-09-11 同意先不做)。
- 不做 A/B、分组互斥(充值类保持全局互斥、按优先级)、多币种活动、`firstEver` 首玩、玩家自选 / 不参与优惠(A3 单独立项)、转盘 / 红包 / 兑换码(各自 PRD)。
- AI 不落库、不碰 ACTIVE、不生成代码或自由表达式;不做服务端会话状态。
- 不改风控告警的待办角标机制。
- 「原话一致性只覆盖打码 vs 免打码」这条未做项**仍留在 `product-architecture.md` 那张表里**,本 PRD 不解决;黄块只是让运营更容易看见,不是核对。

## 3. 功能与规则

### 3.0 已拍板 + 本 PRD 新定(D-7 起是我定的,审的时候可以否)

| 编号 | 决定 | 来源 |
|---|---|---|
| D-1 | 轨道式,不做自由画布 | 用户 2026-09-11 |
| D-2 | 表达层全新,执行层保留并扩展 | 用户 2026-09-11 |
| D-3 | AI 摆的积木:原话核对到 = 绿,模型补的 = 黄,黄块一块一点;推翻清单式逐项确认的**载体**,不推翻判据 | 用户 2026-09-11 |
| D-4 | 出款条件三项可选(人工稽核 / 打码倍数 / 时间锁),默认全关;人工稽核走现有复核链 + 风控告警;打码与时间锁硬挡并告诉玩家解锁条件 | 用户 2026-09-11 |
| D-5 | 一份 PRD 四批交付,每批实机验收 | 用户 2026-09-11 |
| D-6 | 三方游戏触发纳入批 4 | 用户 2026-09-11 |
| D-7 | **触发单独成轨**,五轨 = 触发 / 条件 / 任务 / 奖励 / 出款;时间 / 限领 / 预算 / 展示做成底栏不做轨(它们恒定各一项,不是「积木」)。此前我说的「五条轨道:谁、做什么、得什么、怎么提、何时与花多少」据此微调 | 本 PRD |
| D-8 | 批 1 奖励轨**恰好一块**,与执行器只读 `actions[0]` 一致;批 4 加「加成」块时才让执行器读全部动作。今天 DSL 允许多动作而只发第一份是既有缺陷,批 1 用 zod 收成 `max(1)` 当场治掉 | 本 PRD |
| D-9 | 原始 JSON 从「唯一逃生口」降为**只读技术信息**,不再可编辑。理由:积木按构造覆盖 DSL 全集,逃生口今天是一半风险的来源(多动作、返现上的限领、六个没入口的条件都从这进) | 本 PRD |
| D-10 | 到期活动**不自动改状态**(ENDED 是终态,自动转会把「延期」变成不可能);列表与积木台显示派生态「已到期」,玩家页本来就不显示 | 本 PRD |
| D-11 | 出款条件的「参与」= **拿到过该活动的奖金**。义务挂在那笔奖金上,不挂在规则上:规则暂停 / 结束不解除已产生的义务;解除入口在用户 360 抽屉(`users.manage`,留审计) | 本 PRD |
| D-12 | 人工稽核义务默认 30 天到期;打码与时间锁义务满足即清,不到期 | 本 PRD |
| D-13 | 出款打码只算真金投注(奖金本来就不能下注,所以「所有投注」= 真金);基数二选一:奖金 / 触发充值 + 奖金 | 本 PRD |
| D-14 | 三方触发按**局**幂等:`promo:{ruleId}:round:{provider}:{roundRef}`;条件字段按整局口径映射 | 本 PRD |
| D-15 | 积木台桌面专用(后台最小宽 1350);窄屏显示一句「请在电脑上配置」 | 本 PRD |
| D-16 | 拖拽用 `@dnd-kit/core` + `@dnd-kit/sortable`(新增两个依赖);每块也能点「+」加,不依赖拖拽 | 本 PRD |
| D-17 | 批 3 的「充值币种」走事件载荷**可选新增**字段 `currency`(additive 不 bump 版本,#162 准则);存量事件缺它 → 条件不匹配,方向是收紧 | 本 PRD |
| D-18 | 周期性预算(每日上限)与总人数 / 总笔数上限按 `RewardGrant` 在锁内聚合判定,不建新的预算行;strict 语义 | 本 PRD |
| D-19 | **提交前二次确认**:「确认并保存」先弹一张「资金要点」卡;出款轨道里**没有「人工稽核」积木时第一行红字写明「本活动参与者的提现不会额外稽核」**,确认键「已知悉,提交」;勾选结果与当时的内容指纹写进审计。详见 §3.9 | 用户 2026-09-11 补 |
| D-20 | **每个动作写日志**:活动全生命周期每一步进 `AuditLog`(含积木级 diff),活动数据抽屉加「操作日志」页签;发放侧日志已有(`RewardGrant` / `BonusGrant`)。详见 §3.9 | 用户 2026-09-11 补(「都和钱有关」)|
| D-21 | 灰色积木**就地写出为什么灰**(一行小字),拖它或点它都弹同一句;不许只靠悬停提示 | 用户 2026-09-11 看原型提出(灰的拖不动、看不出原因)|

### 3.1 批 1 · 积木台(替换向导 + 抽屉 + AI 面板)

**轨道与数量约束**(编译期常量 `LANES`,守卫钉):

| 轨道 | 放什么 | 数量 | 说明 |
|---|---|---|---|
| 触发 | 充值到账 / 每注结算 / 周期结算(日或周,按净亏)/ 运营手动 | 恰好 1 | 换触发 = 面板里不适用的积木当场置灰并写原因 |
| 条件 | 会员:VIP 等级 · 注册天数 · 价值档 · 生命周期 · 连续签到 · 玩家标签 · 国家地区 · 账号状态;财务:本次充值金额 · 第几笔充值;游戏:游戏;投注:本注投注额 · 是否中奖 · 赔付倍数 | 0..n | 多块 = 且。同字段两块允许(`gte` 与 `lte` 组成区间) |
| 任务 | 连赢 N / 连输 N / 活跃 N 天 / 周期累计(金额或次数)/ 里程碑 | 0..1 | 只在「每注结算」触发下可放(DSL 闸 ⑥) |
| 奖励 | 锁定奖金(公式:固定 / 比例封顶 / 分档 / 前 N 笔递减;打码倍数、基数、贡献范围、有效期、最多转真金)· 免打码现金 | 恰好 1 | 现金只在周期结算与手动触发下可放(DSL 闸 ①);充值触发的锁定奖金基数三选一,其余恒按奖金(闸 ⑤ ⑦) |
| 出款 | (批 2 开放)| 0..3 | 批 1 **不渲染**这条轨道,不留假配置面 |
| 底栏 | 起止时间 · 每人限领(次数 + 周期)· 活动预算(**必填**)· 优先级(仅充值触发显示)· 名称 / 说明 / 玩家可见 | 各 1 | 预算不填:能存草稿,启用被激活闸拦(与今天一致) |

**积木五态**(颜色 + 角标,不只靠颜色):灰 = 空槽 · 蓝 = 运营亲手填的 · 绿 = AI 摆的且原话核对到 · 黄 = AI 补的、等运营点头 · 红 = 缺值或校验不过(右栏说原因)。

**交互**
- 左侧面板按轨道分组;拖到对应轨道或点「+」;不适用的积木置灰,**灰块下面直接写一行为什么**(如「只在「每注结算」触发下可用」),拖它或点它都弹同一句(D-21)。理由读 `specFieldMeta` 的 hint 与 DSL 闸的理由,不另写一份。
- 点积木 → 就地弹出编辑卡(antd 表单控件,字段与选项来自 `specFieldMeta`);删除在卡里。
- 轨道内可拖动排序(条件顺序不影响语义,只影响回读顺序)。
- 右栏常驻:① 人话摘要(`specReadback`)② 还缺什么(`parseRuleSpec` 的 issues 翻成人话,一条一行,点一条定位到那块积木)③ 预演(昨天 / 近 7 天,读的是哪个库常驻显示)④ 玩家会看到什么(`promoDisplayProjection`)⑤ 保存草稿 / 启用。
- 生效中的活动打开:五轨只读并带锁图标与一句「暂停并退回草稿才能改发放条件」;底栏的名称 / 说明 / 可见 / 优先级 / 预算仍可改(沿用 `isDisplayEditable`)。**视觉上分成两组**,不靠注释解释。
- 原始 JSON:「技术信息」折叠里只读展示(D-9)。
- 列表页:保留今天的列;状态列增加派生态「已到期」(D-10);工具栏左侧「AI 建活动 / 新建活动」两个入口都进积木台。页头下方一条健康行:近 24 小时因额度不足拦下 N 次(已有)+ 引擎异常 N 次(`promo.exec.anomaly`,今天写了没人读)。

**积木图 ⇄ DSL**(纯层 `promoBlocks.ts`,无 IO)
- `compile(blocks) → spec`、`decompile(spec) → blocks`。守卫:对 15 个单测夹具 + 17 套 E2E 夹具里的每一份 spec,`compile(decompile(s))` 与 `s` 深相等;`specReadback` 那条「DSL 每个字段都有落点」的守卫照抄一条到积木:**每个 DSL 路径都有一块积木或一个底栏项负责**,新加字段不登记就红。
- 反编译不出来的形状(理论上不存在,守卫兜着)→ 整条活动显示一块红色「无法识别」积木 + 只读 JSON,**不允许保存**。

**删除清单**(批 1 同批):`promoTemplates.ts`(含 `TEMPLATES` / `paramsOf` / `TPL_DEFAULTS`)、`PromoRulesClient.tsx` 里的向导与编辑抽屉、`AiPanel.tsx`、`ReadbackPane.tsx`;`test/promoTemplates.test.ts` 的往返断言迁成 `promoBlocks` 的往返断言。`retiredMechanisms.ts` 登记「四步向导 / 模板 / 参数反解」。

### 3.2 批 1 · AI 摆积木

- 入口两处:列表页「AI 建活动」、积木台顶部一行输入框「说一句你想做的活动」。
- 流程:`draftSpec`(既有,≤ 2 轮自修、红线不重试)→ 六种结果:
  - `ok`:`decompile(spec)` 摆上轨道;每块按 `specConfirm` 判定上色:该块**所有**字段都核对到原话 = 绿;任一字段是模型补的 = 黄,并在角标里列出补的是哪几项;`name` / `visible` / 预算走底栏同一规则。
  - `ask`(模型要问):右栏出「AI 要问你」卡,选项按字段元数据渲染,**绝不渲染模型编的选项**(继承 v2 铁律);答完重跑。
  - `cantDo`:右栏一条「做不到:……」,进 `PromoCantDo` 台账(已有);不显示成报错。
  - `redline` / `unusable`:原样把话给运营看。
  - `not-configured`:输入框禁用 + 「去配置大模型」真链接(列表接口已下发 `llmReady`)。
- 黄块点一下变蓝(= 运营确认);编辑过的块变蓝。**没有黄块、没有红块**时「确认并保存草稿」才可点;有黄块时按钮上写着「还有 N 块等你点头」。
- 保存走 `POST /api/admin/promo-rules`,`source = 'AI'`。AI 摆的活动**同样**要过 §3.9 的二次确认;每一轮 AI 调用写一条审计。
- 「用 AI 修改既有活动」保留:`currentSpec` 带给模型,返回后**与当前积木做差**,只有变了的块上色,没变的保持蓝。⚠️ 这条路至今没走过实机,批 1 验收清单里单列。

### 3.3 批 2 · 出款条件 + 人工稽核 + 风控提醒

**模型**:新表 `PromoWithdrawalHold`(租户、玩家、规则、奖金 grant、种类、基数、倍数、解锁时间、状态 OPEN / CLEARED / EXPIRED / RELEASED、建立与清除时间)。发奖金的**同一事务**里按奖励积木旁的出款积木建行(一笔奖金 0..3 行)。

**三种积木**

| 积木 | 语义 | 落点 |
|---|---|---|
| 人工稽核 | 义务期内(默认 30 天,D-12)该玩家每笔提现:`markWithdrawalForReview(id, tenant, 'promo_review', 'MEDIUM')` + `metadata.reviewReasons[]` 追加 `{type:'promo_review', ruleId, ruleName, grantId}` + `RiskFlag`(type `promo_review`,按提现去重,`detail.withdrawalId`)| `api/wallet/withdraw/route.ts` 评估段(`:185-209`)新增 `evaluatePromoHolds`,失败按既有 fail-closed 走 `risk_eval_error` |
| 打码倍数 | 自发放起,玩家投注累计 ≥ 基数 × 倍数(D-13);未达 → **硬挡**,玩家看到「还需打码 $X 才能提现」| `assertWithdrawalLimits`(`withdrawals.ts:118`),与密码重置冷静期同址 |
| 时间锁 | 自发放起 H 小时内不可提;未到 → 硬挡,玩家看到解锁时间(复用 `cooldownMessageWithHours` 的写法)| 同上 |

**运营侧**:提现队列风控列悬停列出**全部**原因(修 `riskType` 单值覆盖);详情抽屉「出款条件」块列每条义务与来源活动;两张标签表(`risk.ts:120`、`WithdrawalsManager.tsx:52`)登记 `promo_review`,并把已漏的 `pass_through` / `risk_eval_error` 一起补上;风控页「去处理提现」带 `?id=`。用户 360 抽屉「出款条件」列表 + 「解除」按钮(`users.manage`,原因必填,写审计,行状态 RELEASED)。

**玩家侧**:奖金中心每笔奖金下方「出款条件」:人工稽核(「提现会人工审核,通常 N 小时内」,措辞不写具体数)/ 还需打码 $X / 解锁时间。文案说入口名不指方位(FP-04)。

**默认与止血**:三块都不放 = 与今天完全一致。规则暂停不解除已有义务(D-11);解除只在 360 抽屉。

### 3.4 批 3 · 新维度(每条 = 白名单 + 元数据 + 求值器 + 积木 + E2E 五处同批)

| 积木 | DSL | 数据源 | 备注 |
|---|---|---|---|
| 支付方式(加密 / 法币)| `event.method` | `deposit.credited.method` | 载荷已有 |
| 充值网络(链)| `event.network` | `deposit.credited.network` | 载荷已有;法币为 null → 不匹配 |
| 充值币种 | `event.currency` | 载荷可选新增(D-17)| 三处入账 emit 点同批补 |
| 厂商 / 分类 / 场馆 | `event.provider` / `event.category` / `event.venue` | `bet.settled.game` 经目录解析;`venue` 经 `venueOf` | 自研 = `inhouse`;未归属 = 不匹配。批 4 三方触发后同一组字段自动可用 |
| 每日时段 / 星期 | `window.daily = {from,to}` · `window.weekdays[]` | 按租户时区(ADR-42)判 `asOf` | 只对事件触发有效;周期结算与手动触发下 zod 拒 |
| 限领按月 | `limits.perUser.period` 加 `month` | `promoLimitPeriods.ts` 加月起点 | 与 `progress.period` 对齐 |
| 每日发放上限 | `budget.dailyCapCents` | 锁内按 `RewardGrant` 当日聚合(D-18)| strict;与终身预算并存,先到先停 |
| 总人数 / 总笔数上限 | `limits.total.users` / `limits.total.grants` | 锁内计数(D-18)| 到顶即停发,列表显示「已满」 |

全部是 additive 字段,老配置照常解析。执行器的 `inWindow` / 限领 / 预算判定各只有一处实现,新字段接在那一处。

### 3.5 批 4 · 新奖励 + 三方游戏触发

- **加成积木**(奖励轨第二块,最多一块):返水加成(该玩家在有效期内返水费率 +X bps,封顶)/ 返佣加成(推荐人在有效期内佣金费率 +X bps,封顶)。落库为 `PromoBoost`(租户、玩家、种类、bps、封顶、到期);`rebate.rebateRateBps` 与 `referralCommission` 各在**费率计算那一处**读它。执行器改为遍历全部动作(D-8),`promoDryRun` / `promoPlayer` 同批。
- **三方触发**:`promo-executor` 增订阅 `round.settled`;条件字段映射:`betUsdCents ← betTotalCents`、`win ← winTotal > betTotal`、`multiplier ← winTotal / betTotal`、`game`、`provider`(载荷)。幂等 D-14。进度类(连赢等)按局计。玩家文案「每注」→「每局」由投影按触发源出。`BET_TRIGGER_SCOPE_NOTE` 那句「只对自研 + 六合彩生效」改写并 grep 全仓。

### 3.6 玩家侧(随批 1 起)

- 纯层 `promoDisplayProjection.ts`:规则 → `{ 分类与页签, 标题, 一句话, 标签串, 参与条件行, 明细表, 进度, 按钮{文案,地址}, 奖励形态, 限领, 出款条件(批 2) }`。分类用穷举 `Record<触发形态, 分类>`,新加触发形态 typecheck 逼你表态(2026-08-01 事故的结构性修法)。
- `/promotions` 页签与卡片只渲染投影;`/bonus` 每笔奖金显示来源活动与出款条件。
- `docs/knowledge-base-player.md` §10 补「游戏挑战」一类(今天已落后代码一档)与「出款条件」一段(不写具体数)。
- 积木台右栏「玩家会看到什么」与玩家页共用同一份投影。

### 3.7 角色

租户运营 `marketing.manage`:建、改、AI 摆、启用(启用可被双人复核拦)。平台不代租户运营。玩家只看。

### 3.8 交互与视觉(以原型件为准)

- 外壳仍是 ProLayout 浅色内容区;积木台画布是**深色**面板(唯一允许自定义样式的区域,判据同 AI 面板那次:antd 拼不出轨道与积木)。骨架类 `.pb-*` 收进 `globals.css`,块头部写原型类名映射表。
- 每条轨道一种强调色,积木左缘一道色条;五态用颜色 + 角标双编码。
- 金额一律 `usdCell` / `fmtUsd` 口径,数字 `tabular-nums`。
- 动效:AI 摆积木时逐块出现,`prefers-reduced-motion` 下直接出现。

### 3.9 提交前二次确认 + 操作日志(用户 2026-09-11 补,「这些都和钱有关」)

**二次确认(D-19)**。点「确认并保存」先弹「资金要点」卡,取消回画布,确认键「已知悉,提交」:
- 第一行:出款轨道有没有「人工稽核」积木。没有 → 红字「本活动参与者的提现不会额外稽核,走平常的自动放行规则」;有 → 写义务期。
  **批 1 时出款轨道尚未开放**,这一行写「本活动没有出款条件,参与者提现走平常规则」;「人工稽核」积木落地那一批起改成具体的一句(落在批 1 还是批 2 见 PRD 送审时的「需要你定」)。
- 其余行:发什么(公式、封顶、打码)· 活动预算 · 每人限领 · 触发与条件一句话 · 玩家可见。全部读自右栏那份人话回读,不另拼。
- 确认结果随保存请求一起提交(`confirm: { ackNoReview, fingerprint }`),服务端核对指纹与当前配置一致才收,写进审计 `promo_rule.submit_confirm`。不新增接口。
- 启用仍走原来的闸(预算、双人复核),不重复弹这张卡。

**操作日志(D-20)**。今天已写审计的动作:新建 / 改配置 / 改展示 / 状态转移 / 手动发放(`promo_rule.create | save | display | transition | invoke_grant`,`e2e-admin-promo-rules` 钉着)。本 PRD 补齐:

| 动作 | 审计 action | metadata 必有 |
|---|---|---|
| AI 摆积木(每一轮调用)| `promo_rule.ai_draft` | 轮次、结果种类(ok / ask / cantDo / redline / unusable)、产物指纹、原话字数(不存原话全文之外的任何玩家数据,本来也没有)|
| 黄块点头 | 不逐块落库;**提交时**把「哪些块是 AI 补的、谁点的头」整批写进 `submit_confirm` | 块清单 |
| 提交(含二次确认)| `promo_rule.submit_confirm` | 有无人工稽核、资金要点快照、指纹、AI 补的块清单 |
| 改配置 | `promo_rule.save`(已有)| **加积木级 diff**:加了 / 删了 / 改了哪块,前后值(由 `promoBlocks.diff` 纯函数算)|
| 改展示 / 预算 / 状态 / 手动发放 | 已有 | 不动 |
| 解除出款义务(批 2)| `promo_hold.release` | 原因、义务 id、玩家 |
| 预演 / 玩家预览 / 校验 | 不写 | 只读、无副作用,写了只会淹掉真动作 |

活动数据抽屉加「操作日志」页签:按 `targetType = promo_rule`、`targetId` 读**已有的**审计读侧 `adminAuditList`,不另写一份查询;每行显示 谁 · 何时 · 干了什么 · 改了哪块。
守卫:`e2e-admin-promo-rules` 对**每个写接口**断言「一次调用恰好一条审计行」,逐接口各一条,不合并成「至少有一条」;`ai-draft` 那条今天为零,是本批要补的第一条。

## 4. 验收标准

**批 1**
- [ ] 15 个单测夹具 + 17 套 E2E 夹具里每一份 spec:`compile(decompile(s))` 深等于 `s`。
- [ ] 存量生产规则(含设了目标人群的)在积木台打开,五轨全部有块、无「无法识别」。
- [ ] 手工把一条活动从空摆到能启用,右栏「还缺什么」逐步清零;不填预算能存草稿、启用被拦并说明。
- [ ] AI 例句「新用户首充送 100%,最高 100 美元,打码 10 倍,7 天有效,每人一次」:绿块 = 原话有的;黄块至少包含起止时间与打码基准;预算红;有黄块时按钮不可点;点完全部黄块后可保存;保存后 `source = AI`。
- [ ] 「用 AI 修改既有活动」走一次实机:只有变了的块上色。
- [ ] 换触发后不适用的面板积木置灰且悬停有原因;任务积木在充值触发下放不进去。
- [ ] 生效中的活动:五轨只读带锁,底栏可改;保存后版本不变。
- [ ] 玩家页:每种触发形态各建一条可见活动,页签、标题、按钮地址与积木台右栏预览逐字一致;投注类活动按钮不指向充值页。
- [ ] 列表:到期活动显示「已到期」;健康行两个数字与来源接口同源。
- [ ] 灰色积木下方有一行原因;拖它或点它弹同一句(D-21)。
- [ ] 「确认并保存」先弹资金要点卡;无人工稽核时第一行红字;取消回画布;确认后审计里有 `submit_confirm` 行,含指纹、勾选、AI 补的块清单;指纹与当前配置不一致时服务端拒收(D-19)。
- [ ] 每个写接口一次调用恰好一条审计行:create / save / display / transition / invoke_grant / ai_draft / submit_confirm,逐接口断言(D-20)。
- [ ] 数据抽屉「操作日志」页签能看到上述动作;改配置那一行能看到积木级 diff。
- [ ] 旧机制名(四步向导 / 模板 / 参数反解 / 原始配置编辑)在后台文案里零命中。
- [ ] 后台实机(`docs/operations.md` 三步)+ `next dev` 零 console 报错;`/promotions` 与 `/bonus` 实机看过。

**批 2**
- [ ] 三种义务各一条 E2E:建行在发奖金同一事务;满足即清;人工稽核 30 天到期;规则暂停不解除。
- [ ] 硬挡从**每一条**创建提现的路径都生效(只在 `assertWithdrawalLimits` 一处,守卫钉调用点数)。
- [ ] 稽核提现:自动放行被拒、队列红标含活动名、放行需 `ackRisk`、风控页有 flag 且链接带 id。
- [ ] 同一笔提现同时命中大额与活动稽核,两条原因都显示。
- [ ] 玩家侧:被挡的提现看到解锁条件;奖金中心显示义务;文案不指方位。
- [ ] 360 抽屉解除:原因必填、写审计、解除后可提。
- [ ] 账本借贷相抵;义务表不影响余额。

**批 3**
- [ ] 每个新条件字段各一条 E2E:声明面 ↔ 执行面,超发与少发两向(照 `e2e-promo-conditions`)。
- [ ] 时段窗口按租户时区判;跨日界(23:00–01:00)与周末各一条。
- [ ] 每日上限:8 路并发抢 5 个名额,strict 下恰好 5 笔。
- [ ] 老配置(无新字段)解析与发放行为不变(回归全绿)。

**批 4**
- [ ] 三方一局结算触发一次且只一次(重投同 roundRef 不再发);多 win 回调同局只算一次。
- [ ] 加成:费率计算处读到 boost,过期即失效;预演与玩家页显示加成。
- [ ] 多动作:两块奖励都发,回读与发放一致(`e2e-promo-readback-truth` 扩)。

**贯穿**
- [ ] 隔离:所有查询带租户;跨租户规则、义务、boost 互不可见。
- [ ] 权限:`marketing.manage` 之外拒;解除义务需 `users.manage`。

## 5. 影响模块 / 改动点(对照 `change-map.md`)

**批 1(无 schema 变更)**
- [ ] 纯层:新 `src/lib/promoBlocks.ts`(轨道常量、积木目录、compile / decompile、五态判定)· 新 `src/lib/promoDisplayProjection.ts` · `promoRules.ts` actions `max(1)` · `specFieldMeta.ts` 补 7 个玩家字段的 options / hint(VIP 等级选项从 VIP 配置读,不写死)
- [ ] 服务:`promoRuleAdmin.ts:253` source 由调用方传;列表接口加派生态与异常计数
- [ ] 接口:`POST /api/admin/promo-rules` 增 `source?: 'AI'`(zod 只放行这一档)与 `confirm?: { ackNoReview, fingerprint, aiGuessed[] }`;`PUT` 同;`ai-draft` 路由补 `writeAudit`;其余不动
- [ ] 审计:`promoBlocks.diff` 纯函数(积木级 diff)进 `save` 的 metadata;`RuleStatsDrawer` 加「操作日志」页签读 `adminAuditList`
- [ ] 后台 UI:`src/app/admin/promo-rules/` 新 `PromoBuilder.tsx`(画布)· `BlockPalette.tsx` · `BlockCard.tsx` · `BuilderRail.tsx`(搬入 DryRunCard / PlayerPreviewCard)· `AiBar.tsx`;`PromoRulesClient.tsx` 瘦成列表;删 `AiPanel.tsx` / `ReadbackPane.tsx` / `promoTemplates.ts`;`globals.css` 加 `.pb-*` 骨架块
- [ ] 玩家 UI:`PromotionsClient.tsx` / `promoPlayer.ts` / `promoPlayerCopy.ts` 改读投影;`BonusPanel` 不动
- [ ] 依赖:`@dnd-kit/core` `@dnd-kit/sortable`
- [ ] 守卫:`test/promoBlocks.test.ts`(往返 + 全路径有落点 + 五态)· `test/adminDesign.test.ts` 加原型存在 + `.pb-*` 定义逐条 · `retiredMechanisms` 登记 · `clientBundleSafety` 自动覆盖新客户端组件
- [ ] 文档:`product-architecture.md` §D 与 §G「暂停时的未做项」表(改载体的那几项标处理)· `modules.md` · `change-map.md`「给现有活动加一种玩法」那行改指积木目录 · `knowledge-base-player.md` §10 · `CHANGELOG.md` · `features.gen.py` ROWS + `npm run features`

**批 2(schema:新表 `PromoWithdrawalHold`;双库 db push;`reporting.ts` 捕获登记)**
- [ ] `promoRules.ts` 新段 `withdrawal: { review?, wagering?, timeLock? }`
- [ ] 执行器三条路发奖金时建义务行(同事务)
- [ ] 新 `src/lib/promoWithdrawalHolds.ts`(建 / 查 / 清 / 解除;打码累计按行为口径四张营业额表)
- [ ] `withdrawals.ts` `assertWithdrawalLimits` 两道硬挡;`api/wallet/withdraw/route.ts` 评估段加稽核;`risk.ts` 标签 + `reviewReasons[]`;`adminWithdrawalList.ts` 行形状;`WithdrawalsManager.tsx` 风控列与抽屉;`RiskClient.tsx` 链接
- [ ] 用户 360 抽屉「出款条件」+ 解除接口(`users.manage`,审计)
- [ ] 玩家:`api/account/bonus` + `BonusPanel` 义务展示;提现页拒绝文案
- [ ] 文档:`flows.md` 提现段 + `.claude/rules/money-and-ledger.md` 提现要点 + `data-model.md` + `incident-runbook.md`(稽核堆积怎么办)

**批 3(无 schema 变更;事件载荷 additive)**
- [ ] `eventTypes.ts` `deposit.credited` 加可选 `currency`;三处入账 emit 点传值
- [ ] `promoFields.ts` / `specFieldMeta.ts` / `promoRuleEval.ts` 加 8 个字段(§3.3)+ 事件归属表 `EVENT_FIELDS_BY_TRIGGER`
- [ ] `promoRules.ts` `window.daily` / `weekdays` / `limits.total` / `budget.dailyCapCents` / period `month`
- [ ] 执行器:`inWindow` 单处;限领与预算锁内判定各加一条;`promoLimitPeriods.ts` 月起点
- [ ] 积木目录与投影各加对应块与文案;E2E 逐字段

**批 4(schema:新表 `PromoBoost`;双库 db push)**
- [ ] `promoRules.ts` 新动作 `boost`,actions `max(2)`;执行器遍历动作
- [ ] `promoSubscribers.ts` 订阅 `round.settled`;`rewards.ts` keys 加 round 锚
- [ ] `rebate.rebateRateBps` / 返佣费率处读 boost;`promoDryRun` / 投影同批
- [ ] `promoScopeCopy.ts` `BET_TRIGGER_SCOPE_NOTE` 改写 + grep

## 6. 数据 / 隐私 / 合规
- AI 路径:上下文构建与出口红线(ADR-30)不动;积木台不把任何玩家数据发给模型(它只发运营那句话)。
- 新表只存 userId 与金额,无身份字段;`PromoWithdrawalHold` / `PromoBoost` 进 `CAPTURE_INCLUDED`(实例上报要能对账)。
- 责任博彩红线:`player.riskBand` 仍不进条件白名单,积木面板里没有它。

## 7. 风险与回滚
- **批 1 最大风险是反编译漏形状**:守卫按夹具全集钉往返;漏网的显示红块不许保存,不会静默改写。回滚 = git revert,无数据迁移。
- **批 2 是真金**:硬挡误配会挡住一批玩家的提现。缓解:默认关、按活动逐条开、义务挂在奖金上可逐个解除、人工稽核不硬挡。新表 additive,回滚只需停读。
- **批 4 三方触发放大发放面**:一局一次、按局幂等;预演先跑近 7 天再启用。
- 删模板层后,`docs/marketing.md` 与 `change-map.md` 里指向向导的话要同批改,否则新人被误导。

## 8. 测试要点
- 单测:`promoBlocks`(往返、全路径落点、五态、数量约束)· `promoDisplayProjection`(每种触发形态一个分类、按钮地址不指错页)· 批 3 每字段求值 · 批 2 `promoWithdrawalHoldsSpec`(纯层:满足 / 到期 / 解除)· 批 4 round 映射。
- E2E(`betting_test`):`e2e-promo-operability` 改走积木台接口;`e2e-promo-spec-draft` 加「黄绿判定 + source=AI」;`e2e-promo-player` 加投影一致;批 3 `e2e-promo-conditions` 扩字段;批 2 新 `e2e-promo-withdrawal-holds`(三义务 + 硬挡在每条路径 + 稽核链 + 解除);批 4 `e2e-promo-provider-trigger`。
- 实机:后台三步 + `next dev` 零报错;`/promotions` `/bonus` 每批必看;批 2 加提现页与提现审核页。

## 9. 定稿前自查
- [ ] 正确性 / 资损:发奖金与建义务同事务;硬挡单入口;稽核 fail-closed;boost 过期即失效;多动作幂等键各自独立。
- [ ] 与既有模块重叠:§0 每个「复用」都真的复用(投影不另写文案、义务不另写打码口径、稽核不另开队列)。
- [ ] 改动点连带:新 DSL 字段 → 白名单 / 元数据 / 求值器 / 积木 / 投影 / E2E 六处;新状态 → 标签表两处。
- [ ] 边界 / 权限 / 隔离:跨租户拒;`users.manage` 才能解除;窄屏不渲染画布。
