# T11 · 人工入账单一入口:上限 + 原因 + 链上哈希 + 状态闸 + 可双人,四条人工路径只剩一套闸

> 战役「风控与审计整改」批 1(资金入口与内控)第三张(T17 · T18 已合)。派单模式:自动。档位 **C**(资金 · 跨服务 / 接口 / 后台页 / 审批层)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.1(PO 2026-09-19 批;开工前问题 D-326 Q1–Q4 已答)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。**
> **依赖已就绪**:T17 已合(`bc351a53`):`writeAudit` 收事务客户端;`creditFiatDeposit` / `confirmCryptoDeposit` / `creditCryptoTransfer` / `reverseDeposit` 各有可选 `audit` 参数(在入账事务内写);结算导入循环已搬到 `src/lib/settlementImport.ts`;被拒 / 转审批的留痕 helper 在 `src/lib/audit.ts`(`writeRejectionAudit` / `writePendingApprovalAudit`)。**本单在这些之上做,不许绕回去**。T18 已合:生产上玩家不再能建模拟法币单。

## 1. 背景

「人工入账」今天有**四套**各写各的闸:后台「确认到账」(法币 / 加密)· 结算导入 · 手工补记 · SGPay 反查。它们是唯一由**人的输入**决定入账金额、且链上 / 通道没有凭据在验的资金入口,而护栏参差:

- 「确认到账」(`src/app/api/admin/deposits/[id]/route.ts`):无上限、无审批闸、原因选填(冲正才必填);法币**不传实到金额**(默认按下单金额入,`deposits.ts` 里 `args.receivedAmount ?? order.requestedAmount`);加密用 `order.txHash ?? manual_<id>` 占位(没有真哈希);状态只拦 `CREDITED` —— **已失败 / 已过期的单能被入账、已冲正的单报 500**。
- 结算导入(`src/lib/settlementImport.ts`):金额取行内 amount,无上限 / 审批 / 原因。
- 手工补记(`src/lib/manualCredit.ts` + 审批动作 `deposit.manualCredit`):原因必填、有审批闸,但上限**没配 = 不限**;哈希只在本租户内判重(`dup` 查询限本租户),跨租户同一哈希能各入一次。
- SGPay 反查:金额取通道实到金额,可对已过期单入账(设计内),但无统一状态闸。
- 风控标记 `manual_credit` 只有手工补记落;中文名「手工补记充值(待复核)」。
- 人工调额报错写「系统配置→基础设置」指路,那一页早已搬走(3 处)。

PRD 定的修法:**一个人工入账入口**,五种来源(含 SGPay 反查)各按 PRD §3.1 表的规则;上限沿用配置键 `deposit.manualCreditMaxUsd`、**没配 = $1,000**;链上哈希全平台只入一次;状态闸;审批闸开时提交后余额不动、批准后入账;四种人工来源入账成功都落 `manual_credit` 待复核标记;路由只许调入口(守卫)。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3.1,细节以 PRD 为准)

1. **人工入账入口**(`src/lib/` 新文件,名字你定,回报里写明):五种来源 —— 法币确认到账 · 加密确认到账 · 结算导入 · 手工补记 · SGPay 反查。规则表(PRD §3.1 原样):
   | 来源 | 金额从哪来 | 上限 | 原因 | 审批闸 | 额外规则 |
   |---|---|---|---|---|---|
   | 法币确认到账 | 运营填的**实到金额**,不填 = 下单金额 | ✅ | 必填 | ✅ | 只许 `CREATED` / `CONFIRMING`;SGPay 单沿用「必须填实到金额」 |
   | 加密确认到账 | 下单金额 | ✅ | 必填 | ✅ | **必须带链上哈希**(不再用 `manual_<id>` 占位);只许 `CREATED` / `CONFIRMING` |
   | 结算导入 | 每行填的金额 | ✅ 逐行 | 必填(整批一个) | ✅ 整批一张审批单 | 批准前一分不入;执行时逐行复检状态与上限,不过的行跳过并在结果里列明,**不中断整批** |
   | 手工补记 | 运营填的金额 | ✅ | 必填 | ✅ | 必须带链上哈希 |
   | SGPay 反查 | 通道返回的实到金额 | ❌ | 不要求 | ❌ | 只许 `CREATED` / `CONFIRMING` / `EXPIRED`;必须留痕 |
2. **单笔上限**:配置键 `deposit.manualCreditMaxUsd` **不改名**,语义改为「人工入账单笔上限」:**没配 = $1,000(100000 分)**、配 `0` = 不限、配正数 = 该值。`manualCreditLimits`(`src/lib/manualCredit.ts`)的「未配 = 不限」改成「未配 = $1,000」,`test/fundsHardening.test.ts:62-64` 那几条断言随之改(`manualCreditLimits(null)` / `{deposit:{}}` 现在应是 $1,000;意图不变:仍钉 0 = 不限、正数 = 该值)。超限拒绝并说清上限是多少、在哪一页改(「资金限额」页,菜单名 `资金限额`,地址 `/admin/limits`)。**上限在执行那一刻读**(走审批的也是),不因走了审批而豁免。
   - 法币单的「本笔入账美元分」**口径只许一份**:把 `creditFiatDeposit` 里由「实到金额 + 币种 + (SGPay 的锁定牌价)」算出 `usdCents` 的那一段抽成一个纯函数(无 IO,单测直接喂),`creditFiatDeposit` 与入口的上限判定**共用它** —— 各算一遍的形态是「上限按 A 口径判、入账按 B 口径入」。合入清单第 6 条:写明哪一半共用。
3. **链上哈希全平台只入一次**(Q2):加密确认到账与手工补记在入账前查「这个哈希是否已在**任何租户**入过账」,已入过 → 拒绝。**查两次**:提交(或闸关时直接执行)时一次;走审批的,**批准后执行时在入账事务的锁内再查一次**(等批的几天里同一哈希可能被别的单用掉;锁用 `pg_advisory_xact_lock(hashtextextended(<哈希键>, 0))`,64 位,见 money-and-ledger「加锁纪律」)。入账函数目前自己开事务:按 T17 给 `audit` 参数的做法给它们加一个**可选**的「入账前在事务内执行的复检」参数(自动路径不传、行为不变)。
   - 这是一条**跨租户查询**:按单个哈希查全平台,**在 `src/lib/crossTenantSweeps.ts` 登记一条**(先例 `deposits.ts` 里 `creditCryptoTransfer` 那条,`:267` 附近),写明理由(同一笔链上资金不许在两个租户各入一次)+ `anchor` 钉到那一句;**不许改 `test/tenantScopeGuard.test.ts` 的放行键**;登记判据 ②「结果会不会只给某一个租户看」—— 这条只返回「用过 / 没用过」,**拒绝文案不许透出别家租户的订单 / 租户信息**(同租户内用过的可以说明是哪一笔)。
   - 不新增唯一约束(`DepositOrder.txHash` 只有普通索引,应用层判重);**需要 schema 改动就停下来报**。
4. **状态闸**:确认到账遇已失败 / 已过期 / 已冲正 / 已入账的单一律拒绝并说明原因(今天前两种能入账、第三种报 500 —— **T17 遗留三项之 (a)**);抛 `DepositError` 子类,不许再走出 500。**这三种拒绝(失败 / 过期 / 冲正)各要有一条 `deposit.credit.rejected` 留痕**(路由现有的 catch 已接上 T17 的 `writeRejectionAudit`,验证它真的记下了)。SGPay 反查遇已入账:**改为拒绝**(T17 遗留 (c):今天返回原成功结果、只多写一条 `.rejected` —— 统一入口后按 PRD 「已入账单拒绝」),并保留留痕。
5. **原因必填**:服务端校验非空(含纯空白),确认到账两种与结算导入(整批一个)与手工补记一致;SGPay 反查不要求。前端「确认到账」原来是一个 `Popconfirm`,现在需要弹窗收集:**原因**(必填)、法币的**实到金额**(选填,留空 = 下单金额,输入框旁回显下单金额)、加密的**链上哈希**(必填)。
6. **审批**:动作 key 仍是 `deposit.manualCredit`(不改名,在途单子可执行)。`label` 改为「人工入账」;payload 加 `source`(如 `fiat_confirm` / `crypto_confirm` / `settlement_import` / `manual`),**旧 payload(无 `source`)一律视为「手工补记」**。审批摘要 `summary` 按来源写出「补多少、给谁、哪笔单 / 哪个哈希、为什么」。结算导入整批一张审批单(payload 带整批行);批准前**不建批次行、不入账一分**,批准后由执行器调入口。执行器**只调入口,不许再抄判定**。`targetId` 的选法(去重口径)你定:要求「同一对象同一动作不能两张在途」不误挡合法的同地址多笔补记(现状 `targetId = toAddress`);若现状的去重会误挡,**停下来报**。
7. **`manual_credit` 风控标记**:四种人工来源入账**成功**都落(今天只有手工补记落,写在 `manualCreditDeposit` 里);把创建挪到入口(与业务同处,走审批的也覆盖)。SGPay 反查**不落**(金额来自通道)。中文名 `src/lib/riskTypeLabels.ts` 的 `manual_credit` 由「手工补记充值(待复核)」改为**「人工入账(待复核)」**(PO 批本 PRD 即批此名);风控告警页 / 提现审核里显示它的地方、以及 `test/riskTypeLabels.test.ts` 等钉着旧名的守卫随之改(意图不变);数同类:`grep -rn "手工补记充值" src test docs --include='*' ` 每一处判「该改 / 该留(历史勘误)」。
8. **路由只许调入口**:`deposits/[id]`(确认到账 · 反查)、`settlements`、`deposits/manual-credit` 三个路由改为只调入口;审批执行器同。**守卫**(新):`src/app/api/admin/**` 里直接调 `creditFiatDeposit` / `confirmCryptoDeposit` / `creditCryptoTransfer` 即红并点名(扫链、SGPay 验签回调、模拟回调不在 `admin` 下,不受影响;`src/lib/` 内自动路径不受影响)。
9. **结算导入**(改 `src/lib/settlementImport.ts`,T17 刚搬出来):
   - 每行受单笔上限;**一行被业务拒绝(超限 / 状态不对 / …)只跳过这一行**,其余照入,不再「一行抛错整个请求 500」;每个被拒的行写 `settlement.credit.rejected` 留痕(带 reference · 原因)。**未预期的异常(数据库故障等)仍中断整批**并保留 T17 的 `settlement.import.failed` 兜底。
   - 返回里逐行结果:已入账 / 未匹配(悬账)/ 已拒绝 + 原因;`ReconciliationClient.tsx` 结算导入弹窗显示这份逐行结果,并加「原因」输入框(必填)。
   - 闸开时:整批一张审批单(见 6),响应告诉运营「已提交审批、等谁批」;批准后执行时逐行复检状态与上限,不过的行跳过并列在审批结果里。
10. **人工调额报错指路改对**(三处同批,PRD §3.1):`src/lib/adminAdjust.ts` 超限报错、`src/app/admin/users/UsersManager.tsx` 调额弹窗的提示、`src/lib/rewardScopes.ts` 的 hint,「系统配置→基础设置」都改指「资金限额」页。`grep -rn "系统配置→基础设置\|系统配置 → 基础设置" src` 逐处判:**指的是调额上限的三处改**,指的是别的东西(如 `tenant.ts:128` 的 ×50 倍数在「基础设置」Tab 里确实存在)的**不改**。
11. **限额页标签**:`src/app/admin/limits/LimitsForm.tsx` 那一格「单笔最高手工补记($)」改名「**人工入账单笔上限($)**」,说明文字改成:留空 = 默认 $1,000、填 0 = 不限、填正数 = 该值;并说明它管四种人工来源(确认到账 · 结算导入 · 手工补记),SGPay 反查不受它管。`src/lib/configAudit.ts:53` 的标签(`deposit.manualCreditMaxUsd` 那行)同步改名(它是配置审计的可读名,不改 key)。
12. **规则文本**:`.claude/rules/money-and-ledger.md`「人工调额」旁补一节「人工入账」,写清:五种来源与各自的闸 · 上限默认 $1,000 · 哈希全平台一次 · 状态闸 · 路由只许调入口(守卫名)· `manual_credit` 标记含义。**这是规则文本,合并前要 PO 过目原文**:你写好后**在回报第 ① 段单列全文**,并在提交说明里注明「规则文本待 PO 过目」;合并由指挥官在 PO 点头后做,你不需要等。
13. **roadmap 一行**(`docs/roadmap.md` 任务池):「加密入账前链上核实(节点查询哈希与金额)」—— D-326 Q2 单独立项,写一行 + 来源(PRD·批1 §10)。只加这一行。

### 明确不做

- **不改记账形状**(`ADJUSTMENT` / 充值分录与今天一致)、不改幂等锚、不改 `postJournal` 调用、不动 schema(**不新增模型,不加字段,不加唯一约束**)。
- **不做**放松管控进审批(T13)、审批语义(T14:按动作的批准权限、重核投票人、终态留痕通知)、资金入口登记表(T12)、六合彩作废(T15)、解绑邮箱(T16)。审批引擎本身(`approvals.ts` / `approvalSpec.ts`)**只加本动作需要的 payload 与摘要**,不改引擎语义。
- 不动冲正(`reverseDeposit` 与冲正路由:冲正不是「入账」,原因必填等规则今天已有)。
- 不动扫链入账 / SGPay 验签回调 / 轮询 / 模拟回调(金额来自链 / 通道,不是人)。
- 不动玩家端、不动 `fly.toml`、不新增页面、不新增权限 key(确认到账仍 `deposits.review`,结算导入仍 `recon.manage`)。
- 不做链上核实(roadmap)。

## 3. 交付物与取证

- 入口新文件 + 抽出的法币入账口径纯函数 + 单测 · `src/lib/manualCredit.ts`(上限默认、标记挪走、并入入口)· `src/lib/deposits.ts`(入账事务内复检参数;法币口径抽取)· `src/lib/settlementImport.ts` · `src/lib/approvalActions.ts`(本动作 payload / 摘要 / 执行)· `src/lib/approvalSpec.ts`(本动作 label)· `src/lib/riskTypeLabels.ts` · `src/lib/configAudit.ts`(一行标签)· `src/lib/crossTenantSweeps.ts`(一条登记)· `src/lib/adminAdjust.ts` · `src/lib/rewardScopes.ts` · 三个路由 · 后台四个页面文件 · 新守卫 · 行为用例(HTTP E2E,先例 `scripts/e2e-audit-same-tx-http.ts` 与 `scripts/e2e-approvals.ts`)· 文档 · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t11/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 |
| 业务流程 → `docs/flows.md` | ✅ | 充值人工入账一段(五种来源 · 闸 · 上限默认 · 哈希全平台一次) |
| 新模块 → `docs/modules.md` | ✅ | 新文件后跑 `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ✅ | 「手工补记」那一行改为「人工入账统一入口」并写清五种来源与上限默认;统一审批闸那一行动作名 `deposit.manualCredit` 的标签同步 |
| 功能清单 → `docs/features.gen.py` `ROWS` + `npm run features` + xlsx | ✅ | 加 / 改一行「人工入账统一入口」,**xlsx 一起提交**,勿手改 xlsx |
| `.claude/rules/money-and-ledger.md` | ✅ | 见做 12(PO 过目) |
| 新 env / 运维动作 → `docs/handover-deployment.md` | ❌ | 无新 env、无运维动作;存量租户上限由「不限」变 $1,000 这件事由指挥官在推远端的发布说明里写 |
| `docs/knowledge-base-player.md` | ❌ | 玩家不可见 |
| `docs/roadmap.md` | ✅ | 只加做 13 那一行 |
| 后台页面 → `docs/operations.md`「后台页面的实机验收」 | ✅ 照做 | 见第 4 节实机 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `5635e3db`,2026-09-19,指挥官核过;行号以函数名为准)

```
$ sed -n 30,47p src/lib/manualCredit.ts                        ← manualCreditLimits:未配 = maxPerTxCents 0n(不限);overManualCreditLimit
$ grep -n "manualCreditMaxUsd" src scripts test | cut -c1-140  ← 消费方:manualCredit.ts · LimitsForm.tsx · tenant/route.ts:414 · configAudit.ts:53 · test/fundsHardening.test.ts:62-74
$ grep -n "手工补记充值" src test docs/*.md | head             ← riskTypeLabels.ts:57 等
$ sed -n 70,105p "src/app/api/admin/deposits/[id]/route.ts"    ← 确认到账:只拦 CREDITED;法币 creditFiatDeposit 不传实到金额;加密 txHash ?? manual_<id>;reason 选填(冲正才必填)
$ grep -n "receivedAmount ?? order.requestedAmount\|args.amount ?? order.requestedAmount" src/lib/deposits.ts
$ grep -n "const dup" -A4 src/lib/manualCredit.ts              ← 补记哈希判重只查本租户(where tenantId)
$ grep -n "deposit.manualCredit\|manualCreditPayload" src/lib/approvalSpec.ts src/lib/approvalActions.ts src/app/api/admin/deposits/manual-credit/route.ts
$ grep -rn "creditFiatDeposit(\|confirmCryptoDeposit(\|creditCryptoTransfer(" src/app/api/admin src/lib | cut -c1-120   ← 现有 admin 路由 / lib 调用点(T17 后)
$ sed -n 260,275p src/lib/crossTenantSweeps.ts                 ← 先例登记格式(anchor 钉到具体那一句)
```

## 4. 完成判据(= PRD §4 相关条目逐条)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- 回报给出新旧 `# tests` 总数(基线 6613)并解释差值。
- 行为用例**走真实路由**(HTTP,`betting_test` 上自建租户 / 玩家 / 订单,用完删净),不是纯函数替身、不是 grep 源码。

### 行为
1. **人工来源 × 规则**(四种人工来源各一条,走真实路由):超上限拒绝并说出上限;原因为空拒绝;加密单无哈希拒绝;同一哈希第二次(**含跨租户**)拒绝且文案不透出别家租户信息;已失败 / 已过期 / 已冲正 / 已入账的单确认到账拒绝(不再 500)且各有 `deposit.credit.rejected` 留痕;闸开时提交后余额不动、审批单存在,批准后入账。
2. **未配上限的租户**:上限为 $1,000;配 `0` = 不限;配正数 = 该值。
3. **法币实到金额**:填 100 而下单 10,000,000 → 入账 100 美元换算值;不填 → 下单金额;SGPay 单不填实到金额 → 拒绝(沿用)。上限判定与入账用同一个纯函数算出的美元分(单测钉共用)。
4. **结算导入**:一批里一行超限 → 该行拒绝、其余照入、结果逐行列明;闸开时整批一张审批单、批准前零入账、零批次行;批准后执行时状态已变的行跳过并列出;整批原因必填。
5. **SGPay 反查**:已过期单可反查入账并有审计;已入账单拒绝;不受上限、不进审批、不落 `manual_credit` 标记。
6. **哈希执行时复检**:走审批的加密确认 / 补记,提交后另一租户先用掉同一哈希,批准执行时被拒(锁内那次复检)。
7. **`manual_credit` 标记**:四种人工来源入账成功各落一条(含走审批执行的);SGPay 反查不落;中文名「人工入账(待复核)」。
8. **在途单子**:旧 payload(无 `source`)的 `deposit.manualCredit` 审批单批准后仍按手工补记执行。
9. **路由直调守卫**:任一 `src/app/api/admin/**` 路由恢复直调三个入账函数 → 红并点名文件。
10. **人工调额报错**三处都指向「资金限额」页(不再出现「系统配置→基础设置」指调额上限的写法)。
11. **隔离与资金**:`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts` 绿,哈希跨租户查询在 `crossTenantSweeps.ts` 登记(带 `anchor`),放行键未改;记账形状不变,`test/adjustLimits.test.ts` · `test/fundsHardening.test.ts` 等既有资金守卫绿(改锚只随新形状改、意图不变,回报 ② 逐条列出,不许删断言)。
12. **权限不变**:确认到账 `deposits.review`、结算导入 `recon.manage`、补记 `deposits.review`;无新 key。

### 实机(后台页,四处都要;在你自己的实例上用 `betting_test` 数据)
- **资金限额页**(`/admin/limits`):新标签与说明;**充值订单页**(`/admin/deposits`)确认到账弹窗(原因 · 实到金额 · 链上哈希输入框、金额回显、原因为空时确认键禁用并说明为什么);**对账页**(`/admin/reconciliation`)结算导入(原因、逐行结果);**风控告警页**里 `manual_credit` 的新名字。
- 每页 **1350 与 1920 两种宽度**各记一份:各列实测宽度、`scroll.x` 数值、行高是否逐行一致(admin-design 判据数字);弹窗在两种宽度下不溢出;控制台零报错(属性类水合告警只有 `next dev` 才打印,在 `next dev` 上看,见 `docs/operations.md`「后台页面的实机验收」末尾勘误表)。截图或 DOM 证据路径写进回报 ②。

### 证伪(≥ 12 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵)
- F1 去掉上限判定 · F2 未配上限改回「不限」 · F3 去掉原因必填 · F4 加密确认接受无哈希 · F5 哈希判重只查本租户(去掉跨租户)· F6 去掉执行时锁内复检 · F7 去掉状态闸(分别拆「已失败」「已过期」「已冲正」各一份,共 3 份)· F8 法币入账忽略实到金额(改回按下单金额)· F9 结算导入某行超限改回整批中断 · F10 闸开时结算导入批准前就入账 · F11 SGPay 反查放行已入账单 · F12 路由恢复直调入账函数(守卫必红)· F13 `manual_credit` 标记只剩手工补记一处 · F14 拿掉 `crossTenantSweeps` 登记(`tenantScopeGuard` 红)
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ)。**「没走到那一行」的不算证伪**(纪律 ②‴):不红时先问用例走到了吗、初始状态下走到与不走到结果一样吗。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新增 / 改动的 E2E 与既有相关 E2E(`e2e-deposit-credit` · `e2e-fiat-sgpay` · `e2e-approvals` · `e2e-audit-same-tx` · `e2e-audit-same-tx-http`)在 `betting_test` 上跑一遍末行 `EXIT=0`。

## 5. 文件触碰面

- 写:入口新文件 · `src/lib/manualCredit.ts` · `src/lib/deposits.ts`(**只动**入账事务内复检参数 + 法币美元分口径抽取)· `src/lib/settlementImport.ts` · `src/lib/approvalActions.ts`(仅 `deposit.manualCredit` 那一个动作)· `src/lib/approvalSpec.ts`(仅该动作 label)· `src/lib/riskTypeLabels.ts` · `src/lib/configAudit.ts`(仅一行标签)· `src/lib/crossTenantSweeps.ts`(仅一条登记)· `src/lib/adminAdjust.ts`(仅指路文案)· `src/lib/rewardScopes.ts`(仅 hint)· `src/app/api/admin/deposits/[id]/route.ts` · `src/app/api/admin/deposits/manual-credit/route.ts` · `src/app/api/admin/settlements/route.ts` · `src/app/admin/deposits/DepositsClient.tsx` · `src/app/admin/deposits/ManualCreditModal.tsx` · `src/app/admin/reconciliation/ReconciliationClient.tsx` · `src/app/admin/limits/LimitsForm.tsx` · `src/app/admin/users/UsersManager.tsx`(仅指路文案)· 风控告警页 / 提现审核里显示 `manual_credit` 名字的地方(若只读 `riskTypeLabels` 则不用动)· `test/` 下新守卫与因形状 / 名字变化而改锚的既有守卫 · E2E 脚本 + 聚合器 / 登记表(`scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts`)· `docs/flows.md` · `docs/product-architecture.md`(仅那两处)· `docs/features.gen.py` + `docs/features.xlsx` · `docs/roadmap.md`(仅一行)· `.claude/rules/money-and-ledger.md`(仅「人工入账」一节)· `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t11/`
- **不碰**:`prisma/` · `src/lib/audit.ts`(T17 已定,只用不改)· `src/lib/approvals.ts`(引擎)· `src/app/api/wallet/` · `src/app/api/integrations/` · `src/lib/mockFiat.ts` · `src/lib/emailVerify.ts` · `src/lib/lottery*.ts` · `.env.example` · `fly.toml` · `docs/CHANGELOG.md` · `docs/handover-deployment.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(资金):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`「人工调额」「账本自洽核对」「加锁纪律」三节。
- 业务拒绝用 `DomainError` 子类,不抛裸 `Error`(裸 `Error` 有基线棘轮锁);审计 / 告警 / 运营可见文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **后台页动手前读 `.claude/rules/admin-design.md`**:弹窗选型(动钱 = Modal 二次确认 + 关键数字回显 + 原因必填)、点不动的按钮悬停说明原因、抽屉 / 弹窗表单回填走 `useIsomorphicLayoutEffect`(`test/adminFormRefill.test.ts`)、每列 `width` 走档位常量、`scroll.x` = 列宽之和。
- **共享库**:`betting_test` 是共用的,造的租户 / 玩家 / 订单 / 审批单用完删掉,清理挂在「跑完」上(不是「跑绿」上,纪律见 change-discipline 共享夹具那行);不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);E2E 起实例用自己的端口,别用 3000。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。
- **守卫红了三不许一必须**(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容措辞让它绿;先判红得对不对。**本单会让既有守卫红**(上限默认值断言、`manual_credit` 旧名、`test/fundsHardening.test.ts:199` 钉「`manual_credit` 写在 `manualCredit.ts`」等):只许随新形状改锚、意图不变(那条要改指到入口新文件,不许删),回报 ② 逐条列出「哪条为什么红得对」。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 7 条要四处后台页实机证据,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与相关 E2E,逐份 `tail` 证伪留档核点名。
- **规则文本(第 2 节做 12)合并前由指挥官给 PO 过目原文**。
- 批 1 关卡验收(G1)会把本单纳入资金类回看范围。
