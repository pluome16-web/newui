# PRD · 平台计费与分成(租户月度结算单)

## 元信息

- 日期:2026-07-30 · 状态:**待审**(定稿后冻结,进度见 product-architecture / CHANGELOG)
- 来源:roadmap「平台管理增强 · 批 2」;三个商务口径已由用户 2026-07-30 拍板(见 §3.1)
- 判定:复杂需求(跨 schema/服务/接口/UI + 资金规则)→ 按流程 PRD 审后动工

## 0. 关联与复用(防"另起一套")

| 已有的 | 关系 |
|---|---|
| `platformReports.monthlySettlement`(月度可结算 GGR) | **口径唯一来源**:可结算 GGR = HOUSE 账户 BET+PAYOUT+ADJUSTMENT,按账本事件时间 **UTC 归自然月**。计费不重写 SQL,抽出「单租户单月 GGR」共用函数,报表与账单**永远同一把尺子** —— 两处各算一遍是将来对不上的种子 |
| `ProviderSettlement`(游戏方月单,本周刚做) | **同型复用**:状态只前进、PAID 必须凭证号、每次标记写审计、草稿实时可变/出单定格 —— 整个生命周期设计照搬,不发明新范式 |
| `TenantConfigDrawer`(平台侧租户配置抽屉) | 方案配置入口挂这里 —— 配置项长在它所属的对象(租户)上,不另开配置页 |
| `scheduler.ts` | 草稿重算挂既有调度器,一条 job |
| 软管控决定(ADR / 2026-07 用户拍板) | **逾期只告警,绝不自动停服**;处置由运营人工决定 |

## 1. 背景与问题

平台↔租户的商业模式是「固定月费 + GGR 分成 + 保底」,但现在**没有任何系统化的账**:
该向每个租户收多少、收没收到、谁逾期了,全靠场外记忆。商用前必须有这本账。
(注意与两套既有结算区分:`ProviderSettlement` 是平台**付**游戏方的账;本功能是平台**向租户收**的账;
`cryptogameRecon.tenantSplit` 是三方游戏成本的内部拆账。三者对象不同,绝不合并计算。)

## 2. 目标与非目标

**目标**:每租户可配费用方案;每月自动算出草稿账单;运营核对后出单、收款后标记已付;
逾期可见、有告警。全程**零资金动作**(公司间收款线下进行,不碰玩家账本)。

**非目标(本期不做)**:自动扣款/支付集成 · 给租户端展示账单(先只平台侧)· 账单 PDF 导出 ·
方案变更历史表(草稿实时算 + 出单快照已覆盖纠纷场景)· 自动停服(违反软管控)。

## 3. 功能与规则

### 3.1 计费公式(用户已拍板,2026-07-30)

```
应收 = 月费 F + max(分成 S, 保底 M)
分成 S = max(0, 可结算 GGR) × 分成率 bp / 10000    ← GGR 为负按 0 计,不跨月结转
可结算 GGR = monthlySettlement 同口径(UTC 自然月,HOUSE BET+PAYOUT+ADJUSTMENT)
```

- 金额一律 **BigInt 分**;分成率存**基点**(1500 = 15%),不用浮点。
- 保底只兜分成部分;三参数任意为 0 表示该项不收/不设。

### 3.2 方案配置(平台侧,挂在租户对象上)

`tenant.config.billing = { monthlyFeeCents, ggrShareBp, minGuaranteeCents, graceDays, startPeriod }`

- **未配置 = 不计费**:该租户零账单零告警(测试租户天然豁免,呼应「测试期有意不配」的既有共识)。
- `startPeriod`(YYYY-MM):从哪个月起出单,**历史月不补**(测试期数据不追溯)。
- `graceDays`:出单后 N 天未付标逾期,默认 15。
- **方案变更对「草稿」实时生效、对「已出单」无效**(出单时快照全部参数进账单行)——
  与营销规则「ACTIVE 不许改 spec」不同:草稿本来就承诺会变,定格发生在出单那一刻。

### 3.3 账单生命周期(照搬 ProviderSettlement 范式)

```
DRAFT(草稿,每小时随账本重算)
  → ISSUED(运营点「出单」:期次必须已结束;快照方案参数与 GGR,此后不再重算)
  → PAID(运营点「标记已付」:凭证号必填)
逾期 = ISSUED 且 now > issuedAt + graceDays(只标黄 + 告警,不停服)
```

- 状态**只能前进**;每次流转写 `AuditLog`(谁、何时、从什么到什么、凭证号)。
- **不许给进行中的月份出单** —— 出的必须是定型的数(与「未定版月单不许签核」同一条判据)。
- 录错纠错:本期不做 VOID/修订流;真错了走后台备注 + 线下解决(记入非目标,商用后再评)。

### 3.4 草稿生成(调度)

`billing-sweep` job(小时级,挂 `scheduler.ts`):对每个**已配置**租户,
upsert「上月 + 当月」的 DRAFT 行(≥ `startPeriod`;已 ISSUED/PAID 的不覆盖)。
与游戏方月单 sweep 同构:月初几天上月账仍在动(补推/冲正会改旧月账本),草稿要跟着变。

### 3.5 平台侧页面 `/admin/billing`(仅平台,`tenantId === null` 闸)

- 顶部:本月应收合计 / 未收合计 / 逾期数(三个数字)。
- 表:租户 × 期次,列 = GGR、月费、分成、保底、**应收**、状态(草稿/已出单/已付/**逾期**)、凭证号、操作。
- 行操作:出单(二次确认,显示将快照的数)· 标记已付(凭证号必填)。
- 方案配置入口:行内跳 `TenantConfigDrawer` 的「计费方案」段。
- 逾期告警:页面顶部 Alert + `SystemState` 告警行(与既有告警形态一致)。

## 4. 验收标准

- [ ] 配了方案的租户,次月出现 DRAFT 且金额 = 手算的 F + max(S, M);未配的零行。
- [ ] GGR 为负的月份分成为 0,应收 = F + M(配了保底)/ F(没配)。
- [ ] 草稿随账本重算(补一笔 ADJUSTMENT 后草稿变);**出单后再动账本,账单不变**(快照)。
- [ ] 给进行中的月份出单被拒;状态回退被拒;PAID 无凭证号被拒;每次流转有审计行。
- [ ] 方案变更只影响草稿,不影响已出单行。
- [ ] 逾期行标黄 + 顶部告警;**不存在任何自动停服路径**(守卫钉住)。
- [ ] 计费 SQL 与报表 `monthlySettlement` 同源(共用函数,守卫钉「只有一份口径实现」)。
- [ ] 全程零账本分录(E2E 断言 journalEntry 零新增)。

## 5. 影响模块 / 改动点

| 层 | 改动 |
|---|---|
| schema | 新表 `TenantBillingStatement`(tenantId, period, ggrCents, feeCents, shareBp, shareCents, minGuaranteeCents, dueCents, status, issuedAt, paidAt, voucherRef, graceDays, createdAt/updatedAt;`@@unique([tenantId, period])`)。**纯新增表,`db push` 不涉存量 —— 但仍按惯例双库、先核对提示** |
| lib | 新 `src/lib/tenantBilling.ts`:公式纯函数(可单测)+ 草稿 upsert + 出单/标记已付 + 逾期判定;`platformReports.ts` 抽出单租户单月 GGR 共用函数 |
| 调度 | `scheduler.ts` + `billing-sweep`(HOUR) |
| API | `/api/admin/billing`(GET 列表 / POST issue·markPaid,平台闸 + 审计);`tenant` PUT 增 billing 段校验(zod) |
| UI | 新页 `/admin/billing` + 菜单项(平台组);`TenantConfigDrawer` + 计费方案段 |
| 测试 | 单测(公式/负 GGR/保底/快照)+ E2E(betting_test:草稿→出单→已付全流程 + 上述验收逐条)+ 守卫(口径单源/无自动停服/状态只前进)逐条**证伪** |
| 文档 | data-model / modules / product-architecture / features.ROWS / CHANGELOG |

## 6. 数据 / 隐私 / 合规

平台侧商务数据,租户管理员**不可见**(本期);金额 BigInt;审计全程留痕;无玩家数据。

## 7. 风险与回滚

- 新表 + 新页,不触碰任何既有资金路径;回滚 = 摘调度 job + 藏菜单,表留着无副作用。
- 口径风险:若将来报表口径改动而计费忘改 → 已用「共用函数 + 守卫」堵死。

## 8. 测试要点

负 GGR 月 · 三参数各为 0 的组合 · 月初草稿跨月重算 · 出单快照后账本再变 ·
UTC 月界(与报表同一断言样式)· 并发出单(唯一约束 + 状态 CAS)。

## 9. 定稿前自查(4 面)

1. **复用面**:GGR 口径、生命周期范式、配置入口、调度、告警全部挂既有设施,零新范式 ✅
2. **真实代码面**:挂点逐一核过(monthlySettlement:245 / TenantConfigDrawer / scheduler JOBS / tenant.config)✅
3. **口径面**:三个商务口径用户已拍板;UTC 归月与报表一致并明写「租户时区不参与」✅
4. **运营可达面**:方案有配置入口、单据有操作按钮、逾期有告警 —— 无假配置面;
   fail-closed 前置(未配方案不出单)在「配置时」即可见,不会静默 ✅
