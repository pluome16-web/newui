# PRD · 游戏返水改领取制(可领取余额 + 手动领取)

> **状态见 `product-architecture.md` / `CHANGELOG.md`,本文定稿即冻结。**

## 元信息
- 编号/日期:2026-07-13-rebate-claim
- 提出人 / 负责人:用户 / AI
- 状态:已交付(2026-07-13;定稿即冻结)
- 关联模块(见 `modules.md`):增长与忠诚(VIP/返水)、资金与账本、系统配置

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明(怎么接、动了什么) |
|---|---|---|
| `rebateAccrual.ts` 实时/日结返水计提 | **扩展** | 计提逻辑(费率/阶梯/日上限/幂等)原样保留;唯一改动 = 计提结果**不再 `postJournal` 入余额**,只累加 `RebateSettlement.rebateCents` + 发事件 |
| `RebateSettlement`(用户×日×组 累加器) | **扩展** | 加 `claimedCents` 字段;可领取 = Σ(`rebateCents - claimedCents`)。日上限口径(Σ 当日 rebateCents)不变 |
| `referrals.ts#claimReferral` 领取模式 | **复用(模式)** | 领取事务 = 锁 + 复检 + 一条 `postJournal`;防双领并发已过 18 项资损审计,新领取服务照此实现(区别:referral 锁账本余额行,本需求锁 settlement 行,见 §3 规则 R4) |
| 双分录账本 `ledger.ts#postJournal` | 复用 | 领取时一条 `EXTERNAL → USER`(reason `rebate_claim`);计提阶段不再触账本 |
| `AnalyticsEvent`(`rebate.settled` 逐笔事件,ADR-18) | **扩展** | 成为返水明细的唯一数据源(实时逐笔 + 日结逐日,自 VIP 重构起已有历史);payload 补 `groupName` |
| `/api/vip/rewards` 返水明细 | **改数据源** | `rebateDetail` 从账本分录(2026-07-12 刚改)→ `AnalyticsEvent`;字段结构对前端保持一致(at/group/mode/turnover/rebate/rate) |
| 钱包交易记录 `getUserLedgerHistory` + `WalletClient`「VIP/返水」筛选 | 扩展 | reasons 加 `rebate_claim`;存量 `rebate` 分录保留展示(历史);新返水只出现领取记录 —— **这正是本需求目的** |
| `vipConfig.ts` `config.vip.*` | 扩展 | 加 `rebateClaimMinCents`(默认 $10=1000 分)读取函数,沿用"缺省回退默认值"惯例 |
| 后台 VIP 配置 `admin/vip/VipForm.tsx` + `/api/admin/tenant` zod | 扩展 | 加"返水最低领取金额"输入 + zod 校验(≥0 整数分) |
| `/rebate` 返水中心页(`RebateCenter` + `vip/shared.tsx`) | 扩展 | 加三数字卡(累计/可领取/已领取)+ 领取按钮 + 领取记录;明细/筛选/分页组件沿用 |
| VIP 四件套礼金 `vipRewards.ts` / 活动奖金 `bonus.ts` | **不动** | 用户决策:礼金与活动奖励维持现状(免打码直接入余额;需打码走 `BonusGrant`) |
| 旧 rakeback(已退役)/ `AccountType.RAKEBACK` | 不复用 | 本方案是累加器制(方案②),**不**建待结算账户;RAKEBACK 枚举继续闲置 |

## 1. 背景与问题
实时返水每笔投注写 2 条 `Posting`,钱包交易记录被返水微分录淹没;且 `getUserLedgerHistory` 对账户全量 postings 算滚动余额,分录越多每次查钱包历史越慢,增长是永久性的。改为**领取制**:计提只进累加器,账本仅在玩家领取时写一条。

## 2. 目标与非目标
- 目标:
  1. 返水(实时+日结)计提**不再逐笔/逐日入账本**;玩家在返水中心手动领取,满门槛一键到可用余额。
  2. 账本中返水相关分录只剩领取记录(`rebate_claim`),钱包交易记录随之干净。
  3. 返水中心展示 累计返水 / 可领取 / 已领取 三数字 + 领取记录;返水明细(逐笔/筛选/分页)不降级。
  4. 最低领取门槛租户可配,默认 $10。
- **非目标**:
  - 待领取**不过期**、不没收(用户决策 #2)。
  - **不保留**自动入账模式/租户开关(用户决策 #3,单一资金路径)。
  - VIP 四件套礼金、活动奖金发放路径**不动**(用户决策 #4→提案 3)。
  - 不做返水逐游戏维度(仍按分组结算,已有决策)。

## 3. 功能与规则
- 用户故事:玩家打码 → 返水实时累积到「可领取」(返水中心可见增长)→ 满 $10(租户可配)点「领取」→ 一笔入可用余额,钱包交易记录只有这一条。
- 业务规则:
  - **R1 计提**:费率解析(gamePlane 三层)、矩阵/阶梯、per-(user,day) advisory lock 串行日上限 —— 全部不变;去掉计提内的 `postJournal`,`AnalyticsEvents.rebateSettled` 保留并补 `groupName`。日结 `settleDailyRebate` 同理(幂等的"行存在即跳过"不变)。
  - **R1b 事件原子性(复审新增)**:`rebateSettled` emit 从事务后 best-effort **移入计提事务内**(realtime + daily 均传 tx client;`insert` 已接受 `Prisma.TransactionClient`,ADR-18 的 bonus 即事务内 emit 先例)。理由:事件改造后成为明细唯一来源,事务外 emit 失败 → 钱已累进可领取但明细缺行;计提事务本身已是 post-commit best-effort,移入不影响下注。grant=0(日上限截断)不发事件、不进明细,与现状口径一致。
  - **R2 口径**:可领取 = Σ(`rebateCents - claimedCents`)(全部历史天,不过期);累计 = Σ `rebateCents`;已领取 = Σ `claimedCents`。
  - **R3 门槛**:`claimable < rebateClaimMinCents` 时 API 拒绝(400)、按钮禁用并显示「满 $X 可领取」。
  - **R4 领取事务(防双领/防丢增量)**:per-(tenant,user) advisory lock `rebate-claim:{t}:{u}` → 锁内 `SELECT ... FOR UPDATE` 读未领满的 settlement 行 → 复检门槛 → `postJournal` EXTERNAL→USER(reason `rebate_claim`,metadata 含领取总额/涉及行数)→ 逐行 `claimedCents: { increment: 行内快照差额 }`。**必须用 increment 而非 set**:实时计提(持不同的 per-day 锁)可能并发递增 `rebateCents`,set 会把新增量标成已领。
  - **R5 不变量**:任意时刻 `0 ≤ claimedCents ≤ rebateCents`(领取只能领已计提部分;新增量下次再领)。
  - **R6 幂等/重复点击**:advisory lock 串行化;第二个事务锁内复检 claimable=0 → 拒绝,不双付。
- 角色视角:玩家=看三数字/领取/看明细与领取记录;租户运营=配门槛(系统配置·VIP);平台=无新增(报表口径见连带项)。
- 交互要点(Aurora,`--au-*`/`font-mono`/四态):
  - `/rebate` 顶部加「我的返水」玻璃卡:可领取(大号数字)+ 领取按钮(满门槛才可点)+ 累计/已领取两个小数字;领取成功派发 `wallet:changed` + 撒花层(与签到一致)。
  - 「领取记录」并入返水明细区,`au-seg` 加一个「领取记录」标签页(读 `rebate_claim` 分录,复用分页)。

## 4. 验收标准
- [ ] 正常路径:下注→可领取增长(账本无新分录)→满门槛领取→USER +、EXTERNAL -、可领取归零、钱包出现一条领取记录。
- [ ] 门槛:低于门槛 API 400 + 按钮禁用;租户改门槛立即生效;未配置回退 $10。
- [ ] 并发:两个并发领取只成功一笔(锁内复检);领取与实时计提并发时新增量不丢、不被误标已领(R4 increment)。
- [ ] 日上限:计提口径与改造前一致(同日 Σ rebateCents 封顶,截断不顺延)。
- [ ] 明细:实时逐笔(时刻+打码额)/日结按日、分组筛选、分页,与改造前展示等价;领取记录标签页正确。
- [ ] 迁移:存量 settlement 行回填后可领取=0(**不双付**);存量账本 `rebate` 分录仍在钱包/明细历史中可见。
- [ ] 隔离:领取仅动本租户本人账户;明细/汇总双作用域(tenantId+userId)。
- [ ] 资金:领取分录借贷相抵;金额全程 BigInt。

## 5. 影响模块 / 改动点
- [ ] **schema**:`RebateSettlement` + `claimedCents BigInt @default(0)` → generate + **双库 push**;`AnalyticsEvent` 查询路径确认/补索引(明细查询按 tenantId+userId+type+createdAt desc,动手前 grep 现有 @@index 决定是否加)
- [ ] **迁移回填(关键,防双付;三审修订 F6)**:双库执行 `UPDATE "RebateSettlement" SET "claimedCents" = "rebateCents"`(存量已自动入账过)。**回填必须在旧进程停止之后、新进程启动之前**——旧代码在窗口期仍会计提+自动入账(递增 rebateCents),先回填后停服会让窗口期增量再次变成可领取(双付)。单机顺序:构建新版 → **停服** → 双库 push → 双库回填(幂等,可重复)→ 启动新版。自托管实例升级 runbook 同此顺序
- [ ] **服务**:`rebateAccrual.ts` 去掉实时/日结的 `postJournal`(保留 settlement upsert;事件 payload 补 `groupName` 并按 R1b **移入事务内**,groupName 为向后兼容新增字段、不 bump 事件版本);新建 `src/lib/rebateClaim.ts`(`rebateOverview(tenant,userId)` 三数字 + `claimRebate(tenant,userId)` R4 事务);`vipConfig.ts` 加 `rebateClaimMinCents(tenant)`(默认 1000n)
- [ ] **接口**:新 `GET/POST /api/vip/rebate/claim`(GET=三数字+门槛,POST=领取);`/api/vip/rewards` 明细源改 `AnalyticsEvent`(where tenantId+userId+type='rebate.settled' order by **`occurredAt`** desc,现有 `@@index([tenantId, userId, occurredAt])` 可服务,**无需新索引**;老事件无 groupName → 用 `gameCategories` labelOf 回退,groupKey 需 stripMode 去 `rt:`/`dy:` 前缀,同现状);领取记录复用 `getUserLedgerHistory(reasons:['rebate_claim'])`
- [ ] **后台 UI**:`VipForm` 加「返水最低领取金额」;`/api/admin/tenant` vip zod 加 `rebateClaimMinCents`(非负整数分)
- [ ] **玩家 UI**:`RebateCenter` 加「我的返水」卡 + 领取按钮 + 领取成功反馈;`shared.tsx` 明细区加「领取记录」标签
- [ ] 权限:无新增(玩家自助;门槛配置随既有 `settings.manage`)
- [ ] **连带项(消费方已 grep 落定,共 4 处)**:① `wallet/history/route.ts:26` vip 视图 reasons + `'rebate_claim'`;② **`ledger.ts#ledgerKindLabel`(复审补漏)**:加 `rebate_claim → '返水领取'` 标签,否则钱包领取记录显示默认文案;③ `WalletClient.tsx:43` 实时返水聚合逻辑保留(仅服务存量分录);④ `vip/rewards` 本次改。**后台报表经 grep 无 reason=rebate 消费方,无需改**。另:`docs/features.gen.py` ROWS 更新返水行
- [ ] 文档:`flows.md`(返水链路:计提不触账本、领取触账本)、`product-architecture.md`、`data-model.md`(claimedCents)、`marketing.md` 不涉及、`CHANGELOG.md`
- [ ] **E2E 后回滚测试数据**;prod 重建(`rm -rf .next && build && start`)

## 6. 数据 / 隐私 / 合规
无新增敏感数据;领取属玩家自助资金操作,无需支付密码(与旧 rakeback/referral 领取一致——只进不出)。

## 7. 风险与回滚
- **双付(最高风险)**:存量行未回填即上新代码 → 历史返水全部变可领取。以部署顺序(push→回填→上线)+ 验收项防御;回填脚本双库各跑一次并留 count 日志。
- **领取与计提并发丢增量**:R4 用 increment 差额而非 set,配单测/E2E 断言。
- **明细数据源切换**:老 `rebate.settled` 事件无 groupName → labelOf 回退;极老用户若事件早于 VIP 重构则明细缺失(可接受:账本历史分录仍可在钱包查)。改造后新事件在事务内(R1b),明细与可领取原子一致。
- **对账口径时点变化(复审补充)**:EXTERNAL 净头寸中的返水成本从「计提时」推迟到「领取时」;未领取部分是账本外应计(`RebateSettlement` 可查),不体现在对账页 EXTERNAL 头寸中 —— 属预期,`recon` 无 rebate 专属逻辑(已 grep),无需改代码,`flows.md` 说明即可。
- 回滚(三审修订 F7):schema 只增列,可逆;回退到自动入账的完整步骤 = **①先跑一次全量领取脚本**(把所有用户 `rebateCents - claimedCents > 0` 的余额一次性入账并盖上 claimedCents,防止未领取余额被搁浅——切回后领取入口消失)→ ②恢复 `rebateAccrual` 的 postJournal → ③下线领取服务/UI。已领取记录无需处理。

## 8. 测试要点
- 单测:R2 口径纯函数(累计/可领/已领)、门槛判定、R4 差额计算。
- `betting_test` E2E:①计提 N 笔→账本零新分录+可领取=ΣR+**事件行数=N(R1b 事务内)**;②领取→一条分录+borrow/credit 相抵+可领取=0+钱包标签「返水领取」;③门槛拒绝;④并发双领取(Promise.all)只成一笔;⑤领取后再计提→新增量可再领;⑥日上限口径回归(改造前后同输入同结果);⑦回填脚本后存量可领取=0。

## 9. 定稿前自查
- [x] **正确性/资损**:双付(迁移回填)、双领(advisory lock+复检)、丢增量(increment 差额)、门槛绕过(服务端复检)、明细与资金不一致(R1b 事务内 emit)逐个有对策;领取只进不出、无不可逆外部副作用。
- [x] **与既有模块重叠/冲突**:计提/费率/日上限零重造;领取复刻 referral 已审计模式;明细数据源用既有事件流,不新建明细表;与"奖金/礼金"路径明确分界(不动)。
- [x] **改动点连带完整**:reason='rebate' 全部 4 个消费方已 grep 落定(含复审补漏的 `ledgerKindLabel`);后台报表确认无消费方;features ROWS、docs 五处均列;事件 payload 补齐 + 老事件回退 + stripMode。
- [x] **边界/失败/权限/隔离**:0 可领取、低于门槛、并发、跨租户(双作用域)、配置缺省回退 $10 均覆盖。

## 10. 复审记录(2026-07-13 二次审计 + 三次审查)
**二审(核对代码引用):**
- **F1 → R1b(设计缺口)**:事件原为事务外 best-effort,改为明细唯一来源后必须移入计提事务内,否则明细可能缺已计提的行。
- **F2(补漏)**:`ledger.ts#ledgerKindLabel` 需加 `rebate_claim` 标签;报表消费方 grep 落定为零。
- **F3(事实更正)**:AnalyticsEvent 时间字段为 `occurredAt`(非 createdAt);现有索引可服务明细查询,无需新索引。
- **F4(补充)**:对账 EXTERNAL 头寸时点变化属预期,文档说明即可。
- **F5(约定)**:payload 加 `groupName` 为向后兼容新增,不 bump 事件版本。

**三审(攻击流程性断言):**
- **F6(迁移时序缺陷)**:原"push→回填→部署,窗口安全"论证不成立——旧代码窗口期仍计提+自动入账,回填后的增量会二次变成可领取。修正为**停服后回填**(见 §5 迁移步骤)。
- **F7(回滚不完整)**:切回自动入账前必须先全量入账未领取余额,否则被搁浅(领取入口消失)。回滚三步已补(见 §7)。
- **F8(部署形态)**:自托管 instance 的 `reporting.ts` 触发器捕获为列无关(整行 JSON),加列安全;实例升级 runbook 须同 F6 停服回填顺序。
- 三审同时复核并确认无问题:领取与计提/日结的锁交互无死锁环(claim 持 per-user advisory + 行锁,计提持 per-day advisory + 单行,settle 只 create 不 update 存量行);窗口期新建行不在 claim 锁集内属正常(下次可领);EXTERNAL 系统账户借记为既有行为;`RebateSettlement @@index([tenantId,userId])` 可服务三数字聚合;WalletClient 聚合逻辑对 `rebate_claim`(无 mode 字段)自然不聚合、按单行显示。
