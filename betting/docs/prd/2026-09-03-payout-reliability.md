# PRD · 出款可靠性:失败重试上限 + 手动恢复 + 金库双币监控

> 状态:**v2 待用户审**(2026-09-03;用户三条建议 + Nile 真机两撞整理成稿,自审记录见 §9)。
> 交付状态只看 `product-architecture.md` / `CHANGELOG.md`,不回改本 PRD。

## 元信息
- 编号/日期:2026-09-03 · payout-reliability
- 提出人:PO(三条建议)+ Nile 真机实撞(探针误认领 · 手续费不足悬空)
- 关联模块:出款(payout-signer / internal/payouts / withdrawals / payoutWatcher)、提现审核页、告警

## 聊天中已拍板的方向(执行会话不许重新问)

| # | 决定 | 来源 |
|---|---|---|
| 1 | 失败后间隔重试若干次 —— 但**只对「广播前失败」自动重试**(钱没动,安全);广播后状态不明的单不自动重发(双付线) | 用户建议 1 + 安全边界共识 |
| 2 | 重试耗尽转**明确的「打款失败·待处理」状态** + 运营「重新打款」手动触发(不绕过任何既有闸) | 用户建议 2 |
| 3 | 金库监控**双币**:原生币(手续费)+ 出款币;口径对照**打款中队列的实际需求**,不是固定阈值 | 用户建议 3 + 共识 |
| 4 | 签名器**广播前预检**两种余额,不够就不广播、报具体原因(缺哪种、差多少)回平台落库 | 共识(1/2/3 的信息源) |
| 5 | 「Tron 已广播未进块的超时判死」**本批不做**(与广播前失败不同源),排期 | 上轮方案 3,用户未点名 |

## 0. 关联与复用

| 已有 | 关系 | 说明 |
|---|---|---|
| `release` 回报(签名器广播失败释放) | **扩展** | 加可选 `reason`;平台侧从"无痕释放"变"计次 + 原因落库 + 退避"。旧签名器不带 reason 照常工作(兼容) |
| 领取 TTL / stale reclaim | 复用 | 重试的"间隔"骨架就是它;本批只加退避时刻过滤与次数上限 |
| 出款探针(2026-09-03 刚修的 from+时间维) | 复用 | 手动重新打款走同一套闸,不新开路径 |
| `failPayout`(退款) | 复用 | STALLED 单运营仍可走既有拒绝/退回;本批不动它 |
| `reportCondition` 告警通道 | 复用 | 两条新告警键 |
| 偿付能力每日轮(已查金库**稳定币**余额) | 扩展 | 加查金库**原生币**余额;对照队列需求 |
| `STATUS_TAGS` 注册表 | 扩展 | 新状态档注册,同色同文案 |

## 1. 背景(两次真机实撞)
金库没 TRX 时:签名器广播失败→释放→立刻又被领取→**无限静默循环**,平台侧唯一痕迹是签名器终端;期间旧探针把 faucet 的转账误认领(已修),单据呈现为「链上确认中…」悬死,checkNote 里的诊断话页面不显示。

## 2. 目标与非目标
- 目标:广播前失败有**原因、次数、退避、终点**;终点后运营**看得到、点得动**;金库两种币不足**提前叫**。
- **非目标**:Tron 已广播未进块的判死(决定 5,排期);M1 手动打款路径(无签名器参与,不适用);EVM 广播后未知单的自动重发(永不做 —— 双付线)。

## 3. 功能与规则

### 3.1 schema(纯加法)
- `Transaction` + `payoutAttempts Int @default(0)`(广播前失败次数)、`payoutRetryAt DateTime?`(退避到点前不再被领取)。
- `PayoutStatus` 枚举 + `STALLED`(重试耗尽,待运营处理;**钱未动、未退款** —— 与 FAILED(已退款)语义区分,注释写死)。

### 3.2 协议:release 带原因(兼容扩展)
- 签名器 `report(id, { release: true, reason?: string })`;平台 `releasePayoutClaim` 原子地(以 claimedAt 条件的 updateMany,防并发双计):attempt+1、reason 截断落 `metadata.payoutFailNote`(没带 = 「签名器释放(未说明原因)」)、`payoutRetryAt = now + 15min × attempt`;`attempt ≥ 3` → `payoutStatus = STALLED`(不再入队)。
  > 勘误(2026-09-03 执行当日 PO 调参):退避基数 15min→**5min**、上限 3→**5 次**(约 20 分钟判死)。值在 `payoutRetrySpec.ts` 常量,测试/E2E 由常量驱动。
- 领取查询加 `payoutRetryAt` 过滤(未到点不派)。

### 3.3 签名器预检(Phase 0,广播前 —— 全部安全失败)
- EVM:`getBalance` ≥ estimateGas×gasPrice×1.2(estimate 失败退化 120k 保守值,与归集同口径);`token.balanceOf(金库)` ≥ 应付净额。
- TRON:`getaccount.balance` ≥ fee_limit;`trc20BalanceOf(金库)` ≥ 应付净额。
- 不够 → `release + reason`:「金库 TRX 不足:有 X,需约 Y」/「金库 USDT 不足:有 X,需 Y」—— 具体差额是运营的下手线索。

### 3.4 手动恢复
- 提现审核页(打款中/失败视图)对 STALLED 单:**「重新打款」**(withdrawals.review + 二次确认写明原因与次数;审计留痕)→ attempts=0、retryAt=null、回 QUEUED —— 走全部既有闸(领取原子、探针、确认绑定),**不是强制发**。

### 3.5 告警(双层)
- **即时**:`payout-stalled:<slug>`(warn)—— 存在 STALLED 单即亮;运营重新打款或退款后自动清。判定挂 payoutWatcher 轮(count 查询,便宜)。
- **预警**:偿付每日轮扩 —— 金库原生币余额 < QUEUED 队列笔数 × 单笔手续费上限,或出款币余额 < QUEUED 应付净额合计 → `payout-funds:<slug>`(warn,写清缺哪种差多少)。口径:只算 **QUEUED**(SENT 已广播不再占余额)。

### 3.6 展示(这次悬死的观感就来自这里)
- 打款中列表:状态用 STATUS_TAGS(STALLED 注册新档「打款失败·待处理」红)、失败原因(payoutFailNote)、已试次数、**下次自动重试时刻**(没有它,退避期看起来就是卡死 —— 本次实撞的核心观感);SENT 单显示 checkNote + 停留时长(超 30 分钟警示色)。

## 4. 验收标准
- [ ] 预检:金库缺 TRX/缺 USDT 各造一次 → 不广播、单据带具体差额原因、attempt+1、退避期内不被再领取
- [ ] 3 次耗尽 → STALLED + 告警亮;页面红档 + 原因 + 次数可见
- [ ] 「重新打款」:确认弹窗回显原因;点击后回 QUEUED、审计留痕;补足余额后真广播成功 → SENT → CONFIRMED(Nile 真机)
- [ ] 告警恢复:处理后 payout-stalled 自动清
- [ ] 旧签名器(不带 reason 的 release)照常工作,原因显示「未说明」
- [ ] STALLED 单可走既有退回/退款路径(S11,状态机无死角)
- [ ] 对账页「卡在待打款」异常线不含退避中的单;STALLED 照常在列(S9)
- [ ] 签名器全部四处 release 都带 reason(S10:无 RPC / 无私钥 / 预检不足 / 广播失败)
- [ ] 并发:两轮同时 release 同一单只计一次 attempt(原子条件)
- [ ] EVM 广播后未知单**不会**被本批任何逻辑自动重发(负向断言)
- [ ] 渲染实机:打款中列表新列、STALLED 档、重试时刻(须开浏览器)

## 5. 影响模块 / 改动点
- [ ] schema §3.1 → generate + 双库 db push(枚举追加 + 两列,纯加法)
- [ ] `scripts/payout-signer.mjs`:Phase 0 预检 + release 带 reason
- [ ] `api/internal/payouts`:postSchema 加 reason;`releasePayoutClaim` 计次/退避/STALLED(withdrawals.ts)
- [ ] `claimQueuedPayouts`:retryAt 过滤
- [ ] 新接口:重新打款(admin,withdrawals.review,审计)
- [ ] `payoutWatcher`:payout-stalled 告警判定;checkNote/时长下发
- [ ] 偿付轮:金库原生币查询 + 双币 vs 队列核对 + payout-funds 告警
- [ ] UI:提现审核页打款中视图(新列 + STALLED 档 + 重新打款按钮);`STATUS_TAGS` 注册
- [ ] 纯层:退避/上限判定进 `fundsMath` 或新 spec(单测);E2E 扩 `e2e-payout-flow`(release→计次→STALLED→手动恢复闭环)
- [ ] 文档:product-architecture(roadmap「金库链上余额监控」硬事落地一半 —— 双币监控)、flows、features、CHANGELOG、deploymentConfig(无新 env 预计)

## 6. 风险与回滚
全部改动在「广播前」半场,双付面零触碰(负向验收钉住);schema 纯加法;功能层回滚 = 摘 retryAt 过滤与预检(单据退回旧的无限循环行为,不丢数据)。

## 7. 测试要点
纯层(退避/上限/原子计次判定);E2E 服务层(release 带因→STALLED→恢复);预检逻辑签名器侧属 mjs —— 用源码守卫钉三样(预检在广播前、失败走 release 不走广播、reason 带差额),真机 Nile 验收补行为面。

## 9. 审查记录(起草即自审,S1–S8)

| # | 发现 | 处置 |
|---|---|---|
| S1 | attempt 计次与 release 并发:两轮同时释放同一单会双计 → 退避翻倍、提前 STALLED | updateMany 以 claimedAt 旧值为条件原子计次(验收有并发条款) |
| S2 | 退避期在页面上看起来就是"卡死"(本次实撞的观感根源) | §3.6 必须显示「下次自动重试时刻」,列进验收 |
| S3 | STALLED 告警的恢复条件若挂"本轮新增"会响一次就永远安静 | 挂「存在 STALLED 单」的持续条件,处理后自动清(与 sweep-verify 同口径) |
| S4 | 余额预警只挂每日偿付轮太慢(手续费耗尽是小时级故障) | 双层:预检失败即时计入 STALLED/退避链路(分钟级可见),每日轮做前瞻性核对 —— 即时层不必再造新轮 |
| S5 | 队列需求口径若把 SENT 算进去会虚报缺口 | 只算 QUEUED,写死在 §3.5 |
| S6 | reason 是签名器自报文本 —— 是数据不是指令 | 截断落库、React 转义展示;不参与任何判定 |
| S7 | PayoutStatus 加枚举值:TS 层 switch 穷举与 STATUS_TAGS 有遗漏会静默显示裸枚举名 | typecheck 抓 switch;STATUS_TAGS 注册进改动点 + 验收渲染条款 |
| S8 | M1(人工打款)租户无签名器,attempt 永远 0 —— STALLED 机制对它不生效是**正确的**(它的卡单形态是人没操作,已有 stuckQueued 异常线) | 明写非目标,防止将来有人给 M1 也加自动重试 |
| S9(二审补) | 对账页「卡在待打款超 15 分钟」异常线会把**退避中的单**列为异常 —— 退避是设计内等待,混进异常线就是每单必报的误报,而误报的代价是那一栏没人看 | stuckQueued 判定排除 `payoutRetryAt` 未到期的单(它们的状态由打款中列表的「下次重试」承载);STALLED 照常进异常线 |
| S10(二审补) | 签名器 release 的调用点不止预检与广播失败 —— 「无 RPC」「无 Tron 私钥」两处配置缺失也在 release,不带 reason 的话这两类最该转人工的失败反而没原因 | 执行时数同类:签名器**全部四处** release 都带 reason(无 RPC / 无私钥 / 预检不足 / 广播失败) |
| S11(二审补) | STALLED 单的退款出路要验证:运营不想重试、想直接拒付退款时,既有退回路径必须对 STALLED 状态可用 | 验收加一条:STALLED 单可走既有退回/退款,状态机不留死角 |
| S12(三审补) | **玩家侧口径没定义**:STALLED 是内部状态,玩家钱包页把提现状态映射给玩家看 —— 漏了这档会显示裸枚举名或空白 | 玩家仍显示「处理中」(平台内部重试/人工介入,玩家无需行动);玩家可见状态映射表与 `knowledge-base-player.md` 同批更新(改了玩家可见口径必须动它,Doc Maintenance 既有钩) |
| S13(三审补) | 两条告警的 detail 若只说「有 N 单」,运营分不出「配置缺失」与「余额不足」—— 处置完全不同 | payout-stalled 的 detail 带**最近一条失败原因**原文 |
